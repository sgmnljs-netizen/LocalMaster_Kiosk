import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Bay } from '../api';

const storageMap = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length(): number {
    return storageMap.size;
  },
  clear: () => storageMap.clear(),
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
  removeItem: (k: string) => {
    storageMap.delete(k);
  },
  setItem: (k: string, v: string) => {
    storageMap.set(k, String(v));
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

describe('키오스크 타석 선점(preoccupy) 빠른 타임아웃·서버지연 안내·타일 로딩 피드백 검증', () => {
  let apiMod: typeof import('../api');
  let TeeboxTileCard: typeof import('../../components/TeeboxTileCard').TeeboxTileCard;
  let allocModalMod: typeof import('../../components/AllocationCompleteModal');
  let kioskAppMod: typeof import('../../KioskApp');

  beforeAll(async () => {
    apiMod = await import('../api');
    const tileMod = await import('../../components/TeeboxTileCard');
    TeeboxTileCard = tileMod.TeeboxTileCard;
    allocModalMod = await import('../../components/AllocationCompleteModal');
    kioskAppMod = await import('../../KioskApp');
  });

  beforeEach(() => {
    storageMap.clear();
    vi.restoreAllMocks();
  });

  it('1. preoccupyBays는 빠른 타임아웃(5초)·1회 재시도(400ms) 상수를 사용하고 네트워크 예외/AbortError 시 서버 지연 문구를 반환한다', async () => {
    expect(apiMod.PREOCCUPY_REQUEST_TIMEOUT_MS).toBe(5000);
    expect(apiMod.PREOCCUPY_RETRY_DELAYS_MS).toEqual([400]);

    const abortErr = new Error('The operation was aborted.');
    abortErr.name = 'AbortError';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(abortErr);

    const ok = await apiMod.api.preoccupyBay(12);
    expect(ok).toBe(false);
    // 초기 1회 + 1회 빠른 재시도 = 총 2회
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    expect(
      apiMod.api.resolvePreoccupyFailureMessage(
        '이미 다른 고객님이 선택 중인 타석입니다.',
        'Already selected by another customer.',
        'KO'
      )
    ).toBe(apiMod.PREOCCUPY_SERVER_DELAY_ERROR_KO);

    // EN 언어 모드 검증
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    const okEn = await apiMod.api.preoccupyBay(12);
    expect(okEn).toBe(false);
    expect(
      apiMod.api.resolvePreoccupyFailureMessage(
        '이미 다른 고객님이 선택 중인 타석입니다.',
        'Already selected by another customer.',
        'EN'
      )
    ).toBe(apiMod.PREOCCUPY_SERVER_DELAY_ERROR_EN);
  });

  it('2. 상세 detail 없는 HTTP 500 응답에서도 타 고객 선점 문구 대신 서버 지연 안내를 반환한다', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({}), { status: 500, headers: { 'Content-Type': 'application/json' } })
    );

    const ok = await apiMod.api.preoccupyBay(12);
    expect(ok).toBe(false);
    expect(
      apiMod.api.resolvePreoccupyFailureMessage(
        '이미 다른 고객님이 선택 중인 타석입니다.',
        'Already selected by another customer.',
        'KO'
      )
    ).toBe(apiMod.PREOCCUPY_SERVER_DELAY_ERROR_KO);
  });

  it('3. TeeboxTileCard는 isLocking=true일 때 KO/EN 로딩 문구를 표시하고 기본 false 상태는 기존 문구를 유지한다', () => {
    const bay: Bay = {
      bay_id: 12,
      bay_no: 12,
      floor_no: 1,
      type: 'RIGHT',
      status: 'AVAILABLE',
      is_active: true,
    };

    const lockingKo = renderToStaticMarkup(
      React.createElement(TeeboxTileCard, {
        bay,
        isSelected: false,
        isLocking: true,
        isMoveMode: true,
        lang: 'KO',
        onSelect: () => {},
      })
    );
    expect(lockingKo).toContain('확인 중...');
    expect(lockingKo).toContain('타석 선점 확인 중...');

    const lockingEn = renderToStaticMarkup(
      React.createElement(TeeboxTileCard, {
        bay,
        isSelected: false,
        isLocking: true,
        isMoveMode: true,
        lang: 'EN',
        onSelect: () => {},
      })
    );
    expect(lockingEn).toContain('Checking...');
    expect(lockingEn).toContain('Reserving...');

    const normalKo = renderToStaticMarkup(
      React.createElement(TeeboxTileCard, {
        bay,
        isSelected: false,
        isLocking: false,
        isMoveMode: true,
        lang: 'KO',
        onSelect: () => {},
      })
    );
    expect(normalKo).toContain('즉시 이동 가능');
    expect(normalKo).not.toContain('타석 선점 확인 중...');
  });

  it('4. TeeboxMap.tsx는 lockingBayNo를 TeeboxTileCard isLocking에 연결하고 기존 preoccupyBay 호출 구문을 보존한다', () => {
    const src = readFileSync(
      resolve(__dirname, '../../components/TeeboxMap.tsx'),
      'utf-8'
    );
    expect(src).toContain('const [lockingBayNo, setLockingBayNo] = useState<number | null>(null);');
    expect(src).toContain('setLockingBayNo(bay.bay_no);');
    expect(src).toContain('setLockingBayNo(null);');
    expect(src).toContain('isLocking={lockingBayNo === bay.bay_no}');
    expect(src).toContain('const success = await api.preoccupyBay(bay.bay_no);');
  });

  it('5. KioskApp·TeeboxMap 뷰포트 스크롤 고정(26타석 하단 잘림 차단) 및 이동 확인 중앙 모달을 보장한다', () => {
    const appSrc = readFileSync(
      resolve(__dirname, '../../KioskApp.tsx'),
      'utf-8'
    );
    const mapAnchor = appSrc.indexOf("{step === 'TEEBOX_MAP' && (");
    expect(mapAnchor).toBeGreaterThan(-1);
    const mapSnippet = appSrc.slice(mapAnchor, mapAnchor + 360);
    expect(mapSnippet).toContain('minHeight: 0');
    expect(mapSnippet).toContain("overflow: 'hidden'");
    expect(mapSnippet).not.toContain("margin: 'auto 0'");

    const teeboxSrc = readFileSync(
      resolve(__dirname, '../../components/TeeboxMap.tsx'),
      'utf-8'
    );
    expect(teeboxSrc).toContain("height: '100%'");
    expect(teeboxSrc).toContain("maxHeight: '100%'");
    expect(teeboxSrc).toContain('overflowY: "auto"');
    expect(teeboxSrc).toContain('data-testid="teebox-move-confirm-modal"');
    expect(teeboxSrc).toContain('data-testid="teebox-move-confirm-btn"');
    expect(teeboxSrc).toContain('data-testid="teebox-move-cancel-btn"');
    expect(teeboxSrc).toContain('selectedBayNoRef.current = null;');
  });

  it('6. MOVE_BAY 완료 모달은 서멀 배정표 자동 출력을 생략하고 화면 안내 문구만 깔끔하게 표시한다', () => {
    expect(allocModalMod.shouldAutoPrintAllocationSlip('MOVE_BAY', true)).toBe(false);
    expect(allocModalMod.shouldAutoPrintAllocationSlip(undefined, true)).toBe(true);
    expect(allocModalMod.shouldAutoPrintAllocationSlip('PRE_CHECKIN', true)).toBe(true);
    expect(allocModalMod.shouldAutoPrintAllocationSlip(undefined, false)).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(allocModalMod.AllocationCompleteModal, {
        checkinMode: 'MOVE_BAY',
        bayNo: 13,
        oldBayNo: 6,
        durationMin: 35,
        lang: 'KO',
        onClose: () => {},
      })
    );
    expect(html).toContain('타석 이동이 완료되었습니다');
    expect(html).toContain('06번');
    expect(html).toContain('>13</span>');
    expect(html).toContain('번 타석');
    expect(html).not.toContain('배정표가 자동 출력');
    expect(html).not.toContain('인쇄 상태');
  });

  it('7. 무조작 경고 모달 노출 중 터치 클릭 관통(Ghost Click-Through) 차단 로직을 검증한다', () => {
    const { INACTIVITY_GHOST_CLICK_GUARD_MS, shouldIgnoreGlobalInactivityEvent } = kioskAppMod;
    expect(INACTIVITY_GHOST_CLICK_GUARD_MS).toBe(300);

    // 모달 미노출 시에는 모든 활동 이벤트가 정상 통과해 타이머를 리셋한다.
    for (const ev of ['touchstart', 'mousemove', 'pointerdown', 'mousedown', 'click', 'keydown']) {
      expect(shouldIgnoreGlobalInactivityEvent(ev, false)).toBe(false);
    }
    // 모달 노출 중에는 터치/포인터/마우스/클릭으로 조기 언마운트하지 않고, keydown만 허용한다.
    for (const ev of ['touchstart', 'mousemove', 'pointerdown', 'mousedown', 'click']) {
      expect(shouldIgnoreGlobalInactivityEvent(ev, true)).toBe(true);
    }
    expect(shouldIgnoreGlobalInactivityEvent('keydown', true)).toBe(false);

    const appSrc = readFileSync(resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    expect(appSrc).toContain('handleGlobalActivity');
    expect(appSrc).toContain("window.addEventListener('click', swallowGhostClick, true);");
    expect(appSrc).toContain("window.removeEventListener('click', swallowGhostClick, true);");
    expect(appSrc).toContain('e.preventDefault();');
    expect(appSrc).toContain('e.stopPropagation();');

    const modalIdx = appSrc.indexOf('data-testid="inactivity-warning-modal"');
    expect(modalIdx).toBeGreaterThan(-1);
    const modalSlice = appSrc.slice(modalIdx, modalIdx + 700);
    expect(modalSlice).toContain('zIndex: 100050');
    expect(modalSlice).toContain('onTouchStart={stopInactivityEventPropagation}');
    expect(modalSlice).toContain('onClick={handleDismissInactivityWarning}');

    const btnIdx = appSrc.indexOf('data-testid="inactivity-continue-btn"');
    expect(btnIdx).toBeGreaterThan(-1);
    const btnSlice = appSrc.slice(btnIdx, btnIdx + 300);
    expect(btnSlice).toContain('onTouchStart={stopInactivityEventPropagation}');
    expect(btnSlice).toContain('onClick={handleDismissInactivityWarning}');
  });

  it('8. Auto-Wake 700ms(수동 해제 300ms) 터치 보호 쉴드·NTP 시계 역행 방어·페이드인 연결을 검증한다', () => {
    const {
      AUTO_WAKE_TOUCH_SHIELD_MS,
      MANUAL_WAKE_TOUCH_SHIELD_MS,
      WAKE_TOUCH_SHIELD_MAX_WINDOW_MS,
      resolveWakeShieldDurationMs,
      isWakeTouchShieldActive,
    } = kioskAppMod;

    expect(AUTO_WAKE_TOUCH_SHIELD_MS).toBe(700);
    expect(MANUAL_WAKE_TOUCH_SHIELD_MS).toBe(300);
    expect(WAKE_TOUCH_SHIELD_MAX_WINDOW_MS).toBe(5000);
    expect(resolveWakeShieldDurationMs('AUTO_WAKE')).toBe(700);
    expect(resolveWakeShieldDurationMs('MANUAL_TAP')).toBe(300);

    const now = 100_000;
    expect(isWakeTouchShieldActive(0, now)).toBe(false);
    expect(isWakeTouchShieldActive(now + 700, now)).toBe(true);
    expect(isWakeTouchShieldActive(now + 1, now)).toBe(true);
    expect(isWakeTouchShieldActive(now, now)).toBe(false);
    expect(isWakeTouchShieldActive(now - 10, now)).toBe(false);
    // NTP 시계 역행으로 잔여 시간이 5000ms 초과 시 영구 입력 잠금 방지
    expect(isWakeTouchShieldActive(now + 5001, now)).toBe(false);

    const appSrc = readFileSync(resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    expect(appSrc).toContain("activateWakeTouchShield('AUTO_WAKE');");
    expect(appSrc).toContain("activateWakeTouchShield('MANUAL_TAP');");
    expect(appSrc).toContain('window.addEventListener(evName, absorbWakeMidAirTap, true)');
    expect(appSrc).toContain('kioskAutoWakeFadeIn 0.35s cubic-bezier(0.16, 1, 0.3, 1)');
    expect(appSrc).toContain("wakeShieldMode !== 'NONE'");
  });
});
