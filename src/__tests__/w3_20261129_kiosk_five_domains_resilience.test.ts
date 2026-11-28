import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyVirtualKeyAction,
  assembleHangul,
  computeVirtualKeyboardTop,
} from '../components/VirtualKeyboard';
import { sanitizeHiddenAdminTriggerConfig } from '../hooks/useHiddenAdminTrigger';
import {
  resetKioskPowerCheckinState,
  runKioskPowerNetworkCheckin,
} from '../services/hardware/kioskPowerCheckin';
import {
  DEFAULT_PARKING_CONFIG,
  isSafeParkingHttpUrl,
  resolveEffectiveParkingConfig,
  sanitizeKioskParkingConfig,
  saveKioskSettings,
} from '../stores/kioskSettings';
import { encodeCode128B, normalizeCode128Text } from '../utils/code128Barcode';
import { checkIfKioskDailyProduct } from '../utils/kioskProductSpecSummary';
import type { Product } from '../services/api';

describe('[Wave 3 Kiosk 5-Domain Deep Audit & Resilience (20261129)]', () => {
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => storageMap.set(k, String(v)),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear(),
  };

  beforeEach(() => {
    storageMap.clear();
    resetKioskPowerCheckinState();
    vi.stubGlobal('localStorage', mockLocalStorage);
    vi.stubGlobal('window', {
      location: {
        hostname: '127.0.0.1',
        port: '5179',
        origin: 'http://127.0.0.1:5179',
        protocol: 'http:',
      },
      navigator: {
        userAgent: 'Mozilla/5.0',
        platform: 'MacIntel',
        webdriver: true,
      },
      localStorage: mockLocalStorage,
      dispatchEvent: () => true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('1. [W3-KSK-components] VirtualKeyboard 입력 액션·배치 좌표·한글 겹받침 연음 분해를 정확히 처리한다', () => {
    expect(
      applyVirtualKeyAction('010', { type: 'CHAR', text: '-12a34' }, { mode: 'NUMERIC', maxLength: 6 })
    ).toBe('010123');
    expect(
      applyVirtualKeyAction('vip', { type: 'TOKEN', text: '_pass' }, { mode: 'COUPON_CODE' })
    ).toBe('VIP_PASS');
    expect(applyVirtualKeyAction('ABC', { type: 'BACKSPACE' }, { mode: 'ASCII_TEXT' })).toBe('AB');
    expect(applyVirtualKeyAction('ABC', { type: 'CLEAR' }, { mode: 'ASCII_TEXT' })).toBe('');

    expect(
      computeVirtualKeyboardTop({ anchorBottomPx: 1500, viewportHeightPx: 1920 })
    ).toBe(1514);

    // 겹받침 + 모음 연음('닭' + 'ㅏ' -> '달가') 및 영문 혼입 조합
    expect(assembleHangul(['ㄷ', 'ㅏ', 'ㄹ', 'ㄱ', 'ㅏ'])).toBe('달가');
    expect(assembleHangul(['ㄱ', 'ㅗ', 'ㄹ', 'ㅍ', 'ㅡ', 'A'])).toBe('골프A');
  });

  it('2. [W3-KSK-utils] Code128B 체크섬·제어문자 필터링 및 일일권 판별 경계를 보장한다', () => {
    expect(normalizeCode128Text('  한글제외\x00BAY-07  ')).toBe('BAY-07');
    expect(normalizeCode128Text('한글만', '   ')).toBe('GOLFOS');

    const encoded = encodeCode128B('BAY-01', 4);
    // Quiet zone은 최소 10모듈로 강제 보호
    expect(encoded.bars[0].x).toBe(10);
    expect(encoded.symbolValues[0]).toBe(104);
    expect(encoded.symbolValues[encoded.symbolValues.length - 1]).toBe(106);

    expect(checkIfKioskDailyProduct({ logic_type: 'PERIOD' } as Product)).toBe(false);
    expect(checkIfKioskDailyProduct({ logic_type: 'PAR3' } as Product)).toBe(false);
    expect(checkIfKioskDailyProduct({ logic_type: 'DAILY' } as Product)).toBe(true);
  });

  it('3. [W3-KSK-stores & hooks] 주차 웹팝업 URL 스킴 방어·클램핑·기기 오버라이드 및 관리자 탭 경계를 검증한다', () => {
    expect(isSafeParkingHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeParkingHttpUrl('https://parking.example.com/discount')).toBe(true);

    const sanitized = sanitizeKioskParkingConfig({
      enabled: true,
      url: 'javascript:evil()',
      button_label: '   무료주차 사전등록 버튼 길이초과 테스트 문자열   ',
      idle_timeout_sec: 3,
      popup_width_pct: 120,
      popup_height_pct: 10,
    });
    expect(sanitized.url).toBe('');
    expect(sanitized.buttonLabel.length).toBeLessThanOrEqual(20);
    expect(sanitized.idleTimeoutSec).toBe(15);
    expect(sanitized.popupWidthPct).toBe(98);
    expect(sanitized.popupHeightPct).toBe(45);

    const merged = resolveEffectiveParkingConfig(DEFAULT_PARKING_CONFIG, {
      enabled: true,
      url: 'https://park.golfos.co.kr',
    });
    expect(merged.enabled).toBe(true);
    expect(merged.url).toBe('https://park.golfos.co.kr');

    expect(sanitizeHiddenAdminTriggerConfig(null, undefined)).toEqual({
      safeRequiredTaps: 5,
      safeTimeoutMs: 3000,
    });
  });

  it('4. [W3-KSK-services] runKioskPowerNetworkCheckin은 register-power-key 실패 시 재시도 잠금을 남기지 않고 성공 시 중복 호출을 차단한다', async () => {
    saveKioskSettings({ storeCode: 'S0777', deviceId: 'KSK_01', terminalId: 'TID_777' });

    let regOk = false;
    const fetchSpy = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return {
          ok: true,
          json: async () => ({
            network: { mac_address: 'AA:BB:CC:DD:EE:01', lan_ip: '192.168.0.77' },
            power_key_configured: false,
          }),
        };
      }
      if (url.includes('/v1/terminals/wol-checkin')) {
        return {
          ok: true,
          json: async () => ({ success: true, power_control_key: 'PWR_KEY_777' }),
        };
      }
      if (url.endsWith('/api/v1/system/register-power-key')) {
        return { ok: regOk, json: async () => ({ ok: regOk }) };
      }
      return { ok: false, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchSpy);

    // 1차 시도: register-power-key 실패(ok=false) -> false 반환 및 재시도 허용
    const first = await runKioskPowerNetworkCheckin({ bridgeOrigin: 'http://127.0.0.1:18080' });
    expect(first).toBe(false);

    // 2차 시도: register-power-key 성공(ok=true) -> true 반환 및 동일 지점 중복 차단
    regOk = true;
    const second = await runKioskPowerNetworkCheckin({ bridgeOrigin: 'http://127.0.0.1:18080' });
    expect(second).toBe(true);

    const callCountAfterSecond = fetchSpy.mock.calls.length;
    const thirdDuplicate = await runKioskPowerNetworkCheckin({ bridgeOrigin: 'http://127.0.0.1:18080' });
    expect(thirdDuplicate).toBe(false);
    expect(fetchSpy.mock.calls.length).toBe(callCountAfterSecond);
  });
});
