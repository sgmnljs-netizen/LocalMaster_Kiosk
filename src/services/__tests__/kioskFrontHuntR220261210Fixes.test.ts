import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  saveKioskSettings,
  setKioskAdminSessionToken,
  getKioskAdminSessionToken,
  clearKioskAdminSession,
  normalizeApiUrl,
  normalizeApiOrigin,
  pushKioskDeviceSettingsToServer,
  hydrateKioskDeviceSettingsFromServer,
  bootstrapLocalKioskSettings,
  runStoreSwitchBootstrapAndPush,
} from '../../stores/kioskSettings';
import { api } from '../api';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => {
    storageMap.set(k, String(v));
  },
  removeItem: (k: string) => {
    storageMap.delete(k);
  },
  clear: () => {
    storageMap.clear();
  },
};

function setupLoopbackWindow() {
  (globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    location: {
      hostname: '127.0.0.1',
      port: '5179',
      origin: 'http://127.0.0.1:5179',
      search: '',
      pathname: '/kiosk',
      href: 'http://127.0.0.1:5179/kiosk',
    },
    localStorage: mockLocalStorage,
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
}

describe('🎯 FrontHunter Round 2 (2026-12-10) 키오스크 확정 결함 회귀 스위트 (R2-H01~H04, M01~M04, L02)', () => {
  beforeEach(() => {
    storageMap.clear();
    setupLoopbackWindow();
    clearKioskAdminSession();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearKioskAdminSession();
    vi.restoreAllMocks();
  });

  it('[R2-H-04] apiUrl에 /api 접미사가 포함되어도 기기설정 동기화·PIN교환·로컬 부트스트랩이 /api/api/ 이중 접두사 404를 발생시키지 않는다', async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes('/api/v1/kiosk/verify-admin-pin')) {
          return { ok: true, status: 200, json: async () => ({ valid: true, pin_session_token: 'tok-r2' }) };
        }
        if (url.includes('/api/v1/kiosk/device-settings')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ has_saved_settings: true, settings: { min_gap_minutes: 60 } }),
          };
        }
        if (url.includes('/api/v1/kiosk/local-bootstrap')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ store_cd: 'S_R2', device_key: 'DEV-KEY-R2', terminal_id: 'TID-SRV' }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      })
    );

    const saved = saveKioskSettings(
      {
        apiUrl: 'http://192.168.0.10:8000/api/',
        storeCode: 'S_R2',
        deviceId: 'KIOSK-01',
        deviceKey: 'DEV-KEY-OLD',
      },
      { syncRemote: false }
    );
    storageMap.set('LM_STORE_CD', 'S_R2');
    setKioskAdminSessionToken(null, '1234');

    await pushKioskDeviceSettingsToServer(saved);
    await hydrateKioskDeviceSettingsFromServer();
    await bootstrapLocalKioskSettings({
      force: true,
      allowAuthenticatedLan: true,
      apiUrlOverride: 'http://192.168.0.10:8000/api/',
      storeCodeOverride: 'S_R2',
    });

    expect(calledUrls.length).toBeGreaterThanOrEqual(3);
    for (const u of calledUrls) {
      expect(u).not.toContain('/api/api/');
      expect(u).toContain('/api/v1/kiosk/');
    }
  });

  it('[R2-M-03] storeCode 전환 force bootstrap 시 preserveUserHardwareFields=true이면 새 VAN TID/포트/벤더를 구 서버값으로 덮어쓰지 않고 deviceKey만 안전 동기화한다', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          store_cd: 'S_NEW',
          device_key: 'DEV-KEY-NEW-999',
          device_id: 'KIOSK-OLD-SRV',
          device_name: '구서버이름',
          terminal_id: 'TID-STALE-OLD',
          vcat_port: '8090',
          provider_type: 'NICE',
        }),
      })
    );

    saveKioskSettings(
      {
        apiUrl: 'http://127.0.0.1:8000',
        storeCode: 'S_NEW',
        deviceId: 'KIOSK-USER-02',
        deviceName: '신규 2호기',
        terminalId: 'TID-USER-NEW',
        vcatPort: '9099',
        providerType: 'KCP_VCAT',
        deviceKey: '',
      },
      { syncRemote: false }
    );
    setKioskAdminSessionToken('tok-admin-r2', null);

    const booted = await bootstrapLocalKioskSettings({
      force: true,
      allowAuthenticatedLan: true,
      storeCodeOverride: 'S_NEW',
      preserveUserHardwareFields: true,
    } as Parameters<typeof bootstrapLocalKioskSettings>[0]);

    expect(booted?.deviceKey).toBe('DEV-KEY-NEW-999');
    expect(booted?.terminalId).toBe('TID-USER-NEW');
    expect(booted?.vcatPort).toBe('9099');
    expect(booted?.providerType).toBe('KCP_VCAT_VAN');
    expect(booted?.providerType).not.toBe('NICE');
    expect(booted?.deviceId).toBe('KIOSK-USER-02');
    expect(booted?.deviceName).toBe('신규 2호기');
  });

  it('[A2-H01, A2-H03~H05, A2-M01] 동일 타석 release→preoccupy 직렬화, 오프라인 PIN 모달 종료 후 토큰 미부활·hydrate 억제, 비정상 URL 폴백 런타임 검증', async () => {
    // A2-M01: 비정상 http(s):// 문자열·쿼리/해시·중복 /api/api 안전 정규화
    expect(normalizeApiUrl('http://')).toBe('http://127.0.0.1:8000/api');
    expect(normalizeApiUrl('http://192.168.0.10:abc')).toBe('http://127.0.0.1:8000/api');
    expect(normalizeApiOrigin('https://store.example.com/prefix/api/api/?foo=1#bar')).toBe(
      'https://store.example.com/prefix'
    );

    // A2-H01: 동일 타석 releaseBay(7) 진행 중 preoccupyBay(7) 호출 시 반드시 release 완료 후 preoccupy 요청 발행
    const callOrder: string[] = [];
    let releaseResolver: (() => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/bays/release')) {
          callOrder.push('release_start');
          await new Promise<void>((resolve) => {
            releaseResolver = resolve;
          });
          callOrder.push('release_end');
          return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
        }
        if (url.includes('/bays/preoccupy')) {
          callOrder.push('preoccupy_start');
          return { ok: true, status: 200, json: async () => ({ status: 'ok', bay_nos: [7] }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      })
    );
    storageMap.set('LM_STORE_CD', 'S_R2');
    const relPromise = api.releaseBay(7);
    await Promise.resolve();
    const prePromise = api.preoccupyBay(7);
    await Promise.resolve();
    expect(callOrder).toEqual(['release_start']);
    releaseResolver?.();
    await Promise.all([relPromise, prePromise]);
    expect(callOrder).toEqual(['release_start', 'release_end', 'preoccupy_start']);

    // A2-H03/H04/H05: 오프라인 PIN으로 매장 전환 sync 시작 후 600ms clearKioskAdminSession이 실행돼도
    // 1) 진행 중 hydrate는 억제되고, 2) PUT에는 교환된 토큰이 정상 전달되며, 3) 완료 후 전역 토큰은 부활하지 않는다.
    let putAuthHeader: string | undefined;
    let verifyResolver: (() => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/v1/kiosk/verify-admin-pin')) {
          await new Promise<void>((resolve) => {
            verifyResolver = resolve;
          });
          return { ok: true, status: 200, json: async () => ({ valid: true, pin_session_token: 'exchanged-tok-r2' }) };
        }
        if (url.includes('/api/v1/kiosk/local-bootstrap')) {
          return { ok: true, status: 200, json: async () => ({ store_cd: 'S_NEW', device_key: 'DK-NEW' }) };
        }
        if (url.includes('/api/v1/kiosk/device-settings') && init?.method === 'PUT') {
          const hdrs = (init?.headers || {}) as Record<string, string>;
          putAuthHeader = hdrs['X-Kiosk-Admin-Token'];
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => ({ has_saved_settings: true, settings: { terminalId: 'OLD' } }) };
      })
    );
    setKioskAdminSessionToken(null, '1234');
    const syncPromise = runStoreSwitchBootstrapAndPush({
      updated: { storeCode: 'S_NEW', apiUrl: 'http://127.0.0.1:8000', terminalId: 'TID-NEW' },
      apiUrlOverride: 'http://127.0.0.1:8000',
      storeCodeOverride: 'S_NEW',
      applyLocalSettings: () => {
        saveKioskSettings({ storeCode: 'S_NEW', apiUrl: 'http://127.0.0.1:8000', terminalId: 'TID-NEW' }, { syncRemote: false });
      },
    });
    // 모달 600ms 닫힘으로 전역 세션이 먼저 소거되고 동시에 KioskApp hydrate가 시도되는 상황 시뮬레이션
    clearKioskAdminSession();
    const suppressedHydrate = await hydrateKioskDeviceSettingsFromServer();
    expect(suppressedHydrate).toBeNull();
    verifyResolver?.();
    const syncOk = await syncPromise;
    expect(syncOk).toBe(true);
    expect(putAuthHeader).toBe('exchanged-tok-r2');
    // A2-H04: 모달 종료 후 지연 응답이 전역 kioskAdminSessionToken을 부활시키면 안 된다
    expect(getKioskAdminSessionToken()).toBeNull();
  });

  it('[R2-H-01, R2-H-02, R2-H-03, R2-M-01, R2-M-02, R2-M-04, R2-L-02] 결제취소 직렬화·가입 성별검증·999999 제거·폴링/미니타석 가드·errorMasterCard 모달화·세션토큰 보존·로컬스토리지 가드 계약 검증', () => {
    const readSrc = (rel: string) =>
      fs.readFileSync(path.resolve(process.cwd(), 'src', rel), 'utf-8');

    const appSrc = readSrc('KioskApp.tsx');
    const paySrc = readSrc('components/PaymentTerminal.tsx');
    const memberAuthSrc = readSrc('components/MemberAuth.tsx');
    const faceEnrollSrc = readSrc('components/FaceSelfEnrollModal.tsx');
    const par3Src = readSrc('components/Par3Allocation.tsx');
    const receiptSrc = readSrc('components/ReceiptPrinter.tsx');
    const maintSrc = readSrc('components/MaintenanceOverlay.tsx');
    const settingsModalSrc = readSrc('components/KioskSettingsModal.tsx');
    const settingsStoreSrc = readSrc('stores/kioskSettings.ts');

    // R2-H-01 / A2-H02: handlePaymentCancel 동기 락·stepRef 선행 이탈(동기 해제) + handleUserCancel isPayRequested 초기화
    expect(appSrc).toContain('isCancellingPaymentRef');
    const cancelStart = appSrc.indexOf('const handlePaymentCancel = async () => {');
    const cancelEnd = appSrc.indexOf('const handleGoHome =', cancelStart);
    const cancelSlice = appSrc.slice(cancelStart, cancelEnd);
    const stepSwitchIdx = cancelSlice.indexOf("setStep('PRODUCT_SHOP')");
    const unlockIdx = cancelSlice.indexOf('isCancellingPaymentRef.current = false;');
    const releaseAwaitIdx = cancelSlice.indexOf('api.releaseBay(');
    expect(stepSwitchIdx).toBeGreaterThan(0);
    expect(unlockIdx).toBeGreaterThan(stepSwitchIdx);
    expect(releaseAwaitIdx).toBeGreaterThan(unlockIdx);
    const userCancelStart = paySrc.indexOf('const handleUserCancel = () => {');
    const userCancelSlice = paySrc.slice(userCancelStart, userCancelStart + 320);
    expect(userCancelSlice).toContain('isPayRequested.current = false;');

    // R2-H-02 / A2-M03: ALLOCATE_DAILY handleRegisterSuccess 성별 제한 검증 + writeKioskLog 세대 가드
    const regStart = appSrc.indexOf('const handleRegisterSuccess = async');
    const regPurchaseStart = appSrc.indexOf("if (purpose === 'PURCHASE_PRODUCT')", regStart);
    const regDailySlice = appSrc.slice(regStart, regPurchaseStart);
    expect(regDailySlice).toContain('evaluateKioskGenderEligibility');
    expect(regDailySlice).toContain('if (authSessionGenRef.current !== reqAuthGen) return;');

    // R2-H-03 / A2-M06 / A2-L01: 999999 제거 → 99996 + FaceSelfEnrollModal Portal + MaintenanceOverlay 99997
    expect(memberAuthSrc).not.toContain('zIndex: 999999');
    expect(faceEnrollSrc).not.toContain('zIndex: 999999');
    expect(par3Src).not.toContain('zIndex: 999999');
    expect(receiptSrc).not.toContain('zIndex: 999999');
    expect(memberAuthSrc).toContain('zIndex: 99996');
    expect(faceEnrollSrc).toContain('createPortal');
    expect(faceEnrollSrc).toContain('zIndex: 99996');
    expect(par3Src).toContain('zIndex: 99996');
    expect(receiptSrc).toContain('zIndex: 99996');
    expect(maintSrc).toContain('zIndex: 99997');

    // R2-H-04: normalizeApiOrigin 헬퍼 존재 및 KioskSettingsModal 저장 정규화
    expect(settingsStoreSrc).toContain('export function normalizeApiOrigin');
    expect(settingsModalSrc).toContain('normalizeApiOrigin(');

    // R2-M-01 / A2-M02: handleMiniBayClick 이탈 가드·loadBays 롤백 & 10초 폴링 cancelled 가드
    const miniStart = appSrc.indexOf('const handleMiniBayClick = async');
    const miniEnd = appSrc.indexOf('const handlePaymentCancel =', miniStart);
    const miniSlice = appSrc.slice(miniStart, miniEnd);
    expect(miniSlice).toContain("stepRef.current !== 'MAIN_DASHBOARD'");
    expect(miniSlice).toContain('api.releaseBay(bayNo)');
    expect(miniSlice).toContain('.finally(() => {\n              void loadBays();');
    expect(appSrc).toContain('let isStorePollingCancelled = false;');

    // R2-M-02: errorMasterCard fixed 오버레이 전환(1080x1920 클리핑 방지)
    const errCardIdx = appSrc.indexOf('{errorMasterCard && (');
    const errCardSlice = appSrc.slice(errCardIdx, errCardIdx + 450);
    expect(errCardSlice).toContain("position: 'fixed'");
    expect(errCardSlice).toContain('zIndex: 9999');

    // R2-M-03 / A2-H03~H05 / A2-M04: bootstrapPromise 자기 참조 해제 + runStoreSwitchBootstrapAndPush 순차 동기화
    expect(settingsStoreSrc).toContain('if (bootstrapPromise === activePromise)');
    expect(settingsModalSrc).toContain('runStoreSwitchBootstrapAndPush(');
    expect(settingsModalSrc).toContain('updateSettings(updated, { syncRemote: false, newAdminPin: newPinValue });');

    // R2-M-04 / A2-M05: handleControlKioskApp try/finally 통합 + res.success 시에만 세션 소거 + 푸터 상태 배너
    expect(settingsModalSrc).toContain('const handleControlKioskApp = async');
    expect(settingsModalSrc).toContain('if (res.success) {\n        clearKioskAdminSession();');
    expect(settingsModalSrc).toContain('data-testid="settings-footer-app-control-status"');

    // R2-L-02: 마운트 localStorage.removeItem('kiosk_zoom_scale') try/catch 보호
    const zoomEffectIdx = appSrc.indexOf("localStorage.removeItem('kiosk_zoom_scale')");
    const zoomSlice = appSrc.slice(Math.max(0, zoomEffectIdx - 120), zoomEffectIdx + 120);
    expect(zoomSlice).toContain('try {');
  });
});
