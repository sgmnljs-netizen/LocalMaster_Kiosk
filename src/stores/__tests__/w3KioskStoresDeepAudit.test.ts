import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => storageMap.set(k, String(v)),
  removeItem: (k: string) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

const windowTarget = new EventTarget();
Object.defineProperty(globalThis, 'window', {
  value: {
    location: {
      hostname: '127.0.0.1',
      port: '5179',
      origin: 'http://127.0.0.1:5179',
      protocol: 'http:',
    },
    localStorage: mockLocalStorage,
    addEventListener: windowTarget.addEventListener.bind(windowTarget),
    removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
    dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
  },
  configurable: true,
  writable: true,
});

import {
  DEFAULT_PARKING_CONFIG,
  clearKioskAdminSession,
  hydrateKioskDeviceSettingsFromServer,
  pushKioskDeviceSettingsToServer,
  runStoreSwitchBootstrapAndPush,
  saveKioskSettings,
  setKioskAdminSessionToken,
} from '../kioskSettings';
import {
  getKioskHardwareHealth,
  setKioskHardwareHealth,
  setKioskHealthStatus,
  setPrinterStatus,
  type DeviceHealthStatus,
  type KioskPrinterCode,
} from '../useKioskHardwareHealthStore';

describe('[W3-KSK-stores] 설정 저장 위생·매장전환 Push 카운터 복구·하드웨어 프린터코드 정규화 검증', () => {
  beforeEach(() => {
    storageMap.clear();
    clearKioskAdminSession();
    setKioskHardwareHealth({
      vcatStatus: 'ONLINE',
      printerStatus: 'ONLINE',
      printerCode: 'ONLINE',
      printerStatusHex: null,
      paperNearEnd: false,
      lastCheckedAt: null,
      vcatErrorMessage: null,
      printerErrorMessage: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runStoreSwitchBootstrapAndPush는 applyLocalSettings 동기 예외 시에도 activeDeviceSettingsPushCount를 복구해 hydrate 영구 데드락을 방지한다', async () => {
    setKioskAdminSessionToken('tok-store-switch');
    saveKioskSettings({ storeCode: 'S001', apiUrl: 'http://127.0.0.1:8000', deviceKey: 'dk1' });

    const ok = await runStoreSwitchBootstrapAndPush({
      updated: { storeCode: 'S002' },
      apiUrlOverride: 'http://127.0.0.1:8000',
      storeCodeOverride: 'S002',
      applyLocalSettings: () => {
        throw new Error('localStorage unavailable');
      },
    });
    expect(ok).toBe(false);

    // 이후 hydrateKioskDeviceSettingsFromServer가 영구 차단(null)되지 않고 정상 fetch를 수행해야 함
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          has_saved_settings: true,
          settings: { deviceName: '복구된 키오스크' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const hydrated = await hydrateKioskDeviceSettingsFromServer();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(hydrated?.deviceName).toBe('복구된 키오스크');
  });

  it('saveKioskSettings는 위험한 parkingConfig URL(javascript:)·범위초과 수치 및 비정상 menuOverrides/authMethods를 저장 전 즉시 정규화한다', () => {
    const saved = saveKioskSettings({
      parkingConfig: {
        enabled: true,
        url: 'javascript:alert(1)',
        buttonLabel: '   ',
        idleTimeoutSec: -50,
        popupWidthPct: 999,
        popupHeightPct: 5,
      },
      menuOverrides: ['bad-array'] as unknown as Record<string, boolean>,
      authMethods: null as unknown as {
        SMART_TAG: boolean;
        PHONE_KEYPAD: boolean;
        QR_SCAN: boolean;
        FACE: boolean;
      },
    });

    expect(saved.parkingConfig?.url).toBe('');
    expect(saved.parkingConfig?.buttonLabel).toBe(DEFAULT_PARKING_CONFIG.buttonLabel);
    expect(saved.parkingConfig?.idleTimeoutSec).toBe(15);
    expect(saved.parkingConfig?.popupWidthPct).toBe(98);
    expect(saved.parkingConfig?.popupHeightPct).toBe(45);
    expect(Array.isArray(saved.menuOverrides)).toBe(false);
    expect(saved.authMethods?.PHONE_KEYPAD).toBe(true);

    // localStorage에 저장된 직렬화 JSON에도 위험 URL이 남지 않아야 함
    const rawStored = storageMap.get('lm-kiosk-settings') || '';
    expect(rawStored).not.toContain('javascript:');
  });

  it('useKioskHardwareHealthStore는 소문자/비정상 status 및 printerCode 입력 시 일관된 정규화 상태를 유지한다', () => {
    setPrinterStatus('online' as DeviceHealthStatus, null);
    let snap = getKioskHardwareHealth();
    expect(snap.printerStatus).toBe('ONLINE');
    expect(snap.printerCode).toBe('ONLINE');

    setKioskHealthStatus('online' as DeviceHealthStatus, 'online' as DeviceHealthStatus);
    snap = getKioskHardwareHealth();
    expect(snap.vcatStatus).toBe('ONLINE');
    expect(snap.printerStatus).toBe('ONLINE');
    expect(snap.printerCode).toBe('ONLINE');

    setKioskHardwareHealth({ printerCode: 'paper_out' as KioskPrinterCode });
    expect(getKioskHardwareHealth().printerCode).toBe('PAPER_OUT');

    setKioskHardwareHealth({ printerCode: 'UNKNOWN_GARBAGE' as KioskPrinterCode });
    expect(getKioskHardwareHealth().printerCode).toBe('PAPER_OUT');
  });

  it('hydrateKioskDeviceSettingsFromServer는 조회 비행 중 deviceId가 전환된 경우 구 기기 응답을 폐기하고, saveKioskSettings는 빈 apiUrl을 덮어쓰지 않는다', async () => {
    saveKioskSettings({ storeCode: 'S001', deviceId: 'dev-3', deviceName: '1호기', apiUrl: 'http://192.168.0.50:8000' });

    // 빈 apiUrl 또는 비문자열 apiUrl 전달 시 기존 유효 URL 보존
    const kept = saveKioskSettings({ apiUrl: '   ' });
    expect(kept.apiUrl).toBe('http://192.168.0.50:8000');

    let resolveHydrate!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveHydrate = resolve;
        })
    );

    const hydratePromise = hydrateKioskDeviceSettingsFromServer();
    // 비행 중 로컬에서 dev-4로 전환 (syncRemote=false)
    saveKioskSettings({ deviceId: 'dev-4', deviceName: '2호기-신규' }, { syncRemote: false });

    resolveHydrate(
      new Response(
        JSON.stringify({
          has_saved_settings: true,
          settings: { deviceId: 'dev-3', deviceName: '1호기-구응답' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const res = await hydratePromise;
    expect(res).toBeNull();
    expect(JSON.parse(storageMap.get('lm-kiosk-settings') || '{}').deviceId).toBe('dev-4');
    expect(JSON.parse(storageMap.get('lm-kiosk-settings') || '{}').deviceName).toBe('2호기-신규');
  });

  it('pushKioskDeviceSettingsToServer는 비정상 배열 menuOverrides/authMethods를 위생 정규화하고 PUT 요청에 타임아웃 signal을 부착한다', async () => {
    setKioskAdminSessionToken('tok-put-1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 })
    );

    const saved = saveKioskSettings({ storeCode: 'S001', apiUrl: 'http://127.0.0.1:8000' });
    const ok = await pushKioskDeviceSettingsToServer({
      ...saved,
      menuOverrides: ['bad-array'] as unknown as Record<string, boolean>,
      authMethods: ['bad-array'] as unknown as {
        SMART_TAG: boolean;
        PHONE_KEYPAD: boolean;
        QR_SCAN: boolean;
        FACE: boolean;
      },
    });
    expect(ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [, init] = fetchSpy.mock.calls[0];
    expect(init?.signal).toBeDefined();
    const sentBody = JSON.parse(String(init?.body || '{}'));
    expect(Array.isArray(sentBody.menu_overrides)).toBe(false);
    expect(Array.isArray(sentBody.auth_methods)).toBe(false);
    expect(sentBody.auth_methods.PHONE_KEYPAD).toBe(true);
  });
});
