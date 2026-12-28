import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  STAFF_CALL_REASON_ITEMS,
  resolveStaffCallFabBottomPx,
  resolveStaffCallFabDimensions,
  resolveStaffCallLiveConfirmedText,
  sanitizeKioskStaffCallErrorText,
  shouldApplyStaffCallSubmitOutcome,
} from '../KioskStaffCallFab';
import {
  DEFAULT_KIOSK_SETTINGS,
  getKioskSettings,
  normalizeStaffCallButtonOverride,
  saveKioskSettings,
  pushKioskDeviceSettingsToServer,
  hydrateKioskDeviceSettingsFromServer,
} from '../../stores/kioskSettings';
import { api } from '../../services/api';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => {
    storageMap.set(k, String(v));
  },
  removeItem: (k: string) => {
    storageMap.delete(k);
  },
  clear: () => storageMap.clear(),
};
(globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;

describe('KioskStaffCallFab & staffCallButtonOverride', () => {
  beforeEach(() => {
    storageMap.clear();
    vi.restoreAllMocks();
  });

  it('하단 바·메인 화면 여부에 따라 28px / 168px / 122px 오프셋 및 확대 규격(136/118px)을 반환하고 4종 사유 코드를 제공한다', () => {
    expect(resolveStaffCallFabBottomPx(false, false)).toBe(28);
    expect(resolveStaffCallFabBottomPx(false, true)).toBe(168);
    expect(resolveStaffCallFabBottomPx(true, false)).toBe(122);
    expect(resolveStaffCallFabDimensions(true)).toEqual({
      sizePx: 136,
      iconSizePx: 42,
      fontSizePx: 20,
      gapPx: 6,
      rightPx: 24,
    });
    expect(resolveStaffCallFabDimensions(false)).toEqual({
      sizePx: 118,
      iconSizePx: 36,
      fontSizePx: 18,
      gapPx: 5,
      rightPx: 24,
    });
    expect(STAFF_CALL_REASON_ITEMS.map((item) => item.code)).toEqual([
      'BAY_ERROR',
      'PAYMENT',
      'GUIDE',
      'OTHER',
    ]);
  });

  it('liveUpdate는 ACKED/DTMF_CONFIRMED/ANSWERED만 고객 확인 문구로 변환하고 내부/과금 상태는 무시한다', () => {
    for (const status of ['ACKED', 'DTMF_CONFIRMED', 'ANSWERED']) {
      expect(
        resolveStaffCallLiveConfirmedText(
          { call_request_id: 'sc-1', status },
          'sc-1',
          'KO'
        )
      ).toContain('직원이 호출을 확인했습니다');
    }
    // 타 호출 ID, 빈/누락 ID 및 내부 과금/환급 상태는 절대 노출하지 않음 (Fail-Closed)
    expect(
      resolveStaffCallLiveConfirmedText(
        { call_request_id: 'sc-other', status: 'ACKED' },
        'sc-1',
        'KO'
      )
    ).toBeNull();
    expect(
      resolveStaffCallLiveConfirmedText(
        { status: 'ACKED' },
        'sc-1',
        'KO'
      )
    ).toBeNull();
    expect(
      resolveStaffCallLiveConfirmedText(
        { call_request_id: '   ', status: 'ACKED' },
        'sc-1',
        'KO'
      )
    ).toBeNull();
    for (const internalStatus of ['INSUFFICIENT_CREDITS', 'SYSTEM_FAILED_REFUNDED', 'TIMEOUT_CHECK', 'NO_ANSWER']) {
      expect(
        resolveStaffCallLiveConfirmedText(
          { call_request_id: 'sc-1', status: internalStatus },
          'sc-1',
          'KO'
        )
      ).toBeNull();
    }
  });

  it('에러 메시지에서 크레딧/포인트 등 내부 과금 단어를 마스킹한다', () => {
    expect(
      sanitizeKioskStaffCallErrorText(new Error('서비스 크레딧이 부족합니다.'), 'KO')
    ).not.toContain('크레딧');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('포인트 잔액 부족'), 'KO')
    ).not.toContain('포인트');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('발신번호 070-1234-5678 과금 실패'), 'KO')
    ).not.toContain('070-');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('당직자 010-1234-5678 연결 실패'), 'KO')
    ).not.toContain('010-1234-5678');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('연결 실패 (01012345678)'), 'KO')
    ).not.toContain('01012345678');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('당직자 010-****-5678 부재중'), 'KO')
    ).not.toContain('5678');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('Insufficient credit balance'), 'EN')
    ).toContain('front desk');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('<!DOCTYPE html><html>502</html>'), 'EN')
    ).toContain('front desk');
    expect(
      sanitizeKioskStaffCallErrorText(new Error('45초 후 다시 시도해 주세요.'), 'KO')
    ).toBe('45초 후 다시 시도해 주세요.');
  });

  it('kioskSettings: staffCallButtonOverride 정규화·저장·push·hydrate 계약을 보장한다', async () => {
    expect(DEFAULT_KIOSK_SETTINGS.staffCallButtonOverride).toBe('INHERIT');
    expect(normalizeStaffCallButtonOverride('FORCE_HIDE')).toBe('FORCE_HIDE');
    expect(normalizeStaffCallButtonOverride('hide')).toBe('FORCE_HIDE');
    expect(normalizeStaffCallButtonOverride('invalid', 'INHERIT')).toBe('INHERIT');

    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: mockLocalStorage,
      location: { protocol: 'http:', hostname: '127.0.0.1', port: '5179', origin: 'http://127.0.0.1:5179', search: '' },
      dispatchEvent: () => true,
    };
    try {
      saveKioskSettings({ storeCode: 'S1438', deviceId: 'dev-3', staffCallButtonOverride: 'FORCE_HIDE' });
      expect(getKioskSettings().staffCallButtonOverride).toBe('FORCE_HIDE');

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (init?.method === 'PUT' && url.includes('/device-settings')) {
          const parsed = JSON.parse(String(init.body));
          expect(parsed.staff_call_button_override).toBe('FORCE_HIDE');
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            has_saved_settings: true,
            settings: { staffCallButtonOverride: 'INHERIT' },
          }),
          { status: 200 }
        );
      });

      const pushed = await pushKioskDeviceSettingsToServer(getKioskSettings());
      expect(pushed).toBe(true);
      const hydrated = await hydrateKioskDeviceSettingsFromServer();
      expect(hydrated?.staffCallButtonOverride).toBe('INHERIT');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('api.triggerStaffCall 및 KioskStaffCallFab 소스 계약(비-PII·쿨다운 초기화·KioskMainDashboard 미변경)을 보장한다', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          call_request_id: 'sc-kiosk-1',
          call_mode: 'AUTO_ESCALATE',
          will_dial_phone: true,
          escalate_delay_sec: 10,
          cooldown_sec: 60,
          message: '담당 직원에게 호출을 전달했습니다.',
        }),
        { status: 200 }
      )
    );
    const res = await api.triggerStaffCall({
      store_cd: 'S1438',
      device_id: 'dev-3',
      kiosk_label: '입구 키오스크',
      reason_code: 'BAY_ERROR',
    });
    expect(res.ok).toBe(true);
    expect(res.call_request_id).toBe('sc-kiosk-1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // KioskStaffCallFab 소스 가드: 전화번호/잔액/070/30P 등 내부 PII·과금 미노출 + 쿨다운 후 재오픈 초기화 보장
    const fabSrc = readFileSync(resolve(__dirname, '../KioskStaffCallFab.tsx'), 'utf-8');
    expect(fabSrc).not.toContain('070-7919-3336');
    expect(fabSrc).not.toContain('duty_phone');
    expect(fabSrc).not.toContain('fallback_phone');
    expect(fabSrc).not.toContain('point_balance');
    expect(fabSrc).not.toContain('30P');
    expect(fabSrc).toContain('if (remainingCooldownSec <= 0)');
    expect(fabSrc).toContain('kiosk-staff-call-cooldown-caption');
    expect(fabSrc).toContain('createPortal');
    // H-10 회귀 가드: 비보호 localStorage 제거, 동기 연타 락, !visible 무조건 닫기
    expect(fabSrc).toMatch(/try\s*\{\s*saved\s*=\s*parseFloat\(localStorage\.getItem\('kiosk_zoom_scale'\)/);
    expect(fabSrc).toContain('submittingRef.current');
    expect(fabSrc).toContain('if (!visible && isModalOpen)');
    expect(fabSrc).not.toContain('!visible && isModalOpen && !confirmedMsg');

    const kioskAppSrc = readFileSync(resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    expect(kioskAppSrc).toContain('!completedPurchaseInfo &&');
    expect(kioskAppSrc).toContain('!customMenuNotice &&');
    expect(kioskAppSrc).toContain('inactivityCountdown === null &&');
    // W1-2 / NP-09 회귀 가드: 쿨다운 타이머 자동 종료, 매장 전환 인플라이트 epoch 격리, WS store_cd 테넌트 격리, 미들웨어 장애 화면 호출 연타 락
    expect(shouldApplyStaffCallSubmitOutcome(true, 1, 1, 'S1438', 'S1438')).toBe(true);
    expect(shouldApplyStaffCallSubmitOutcome(false, 1, 1, 'S1438', 'S1438')).toBe(false);
    expect(shouldApplyStaffCallSubmitOutcome(true, 2, 1, 'S1438', 'S1438')).toBe(false);
    expect(shouldApplyStaffCallSubmitOutcome(true, 1, 1, 'S9999', 'S1438')).toBe(false);
    expect(fabSrc).toContain('if (cur >= cooldownUntilMs)');
    expect(fabSrc).toContain('shouldApplyStaffCallSubmitOutcome(');
    expect(fabSrc).toContain('if (submitEpochRef.current === reqEpoch)');
    expect(fabSrc).toContain('#EA580C');
    expect(fabSrc).toContain('3px solid #FFFFFF');
    expect(kioskAppSrc).toContain('payloadStoreCd && activeStoreCd && payloadStoreCd !== activeStoreCd');
    expect(kioskAppSrc).toContain('middlewareStaffCallInFlightRef.current');
    expect(kioskAppSrc).toContain('sanitizeKioskStaffCallErrorText(err, lang)');
  });
});
