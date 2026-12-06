import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storageMap = new Map<string, string>();
let throwOnGetItem: Error | null = null;
let throwOnSetItem: Error | null = null;
const mockLocalStorage = {
  getItem: vi.fn((key: string): string | null => {
    if (throwOnGetItem) {
      throw throwOnGetItem;
    }
    return storageMap.has(key) ? storageMap.get(key)! : null;
  }),
  setItem: vi.fn((key: string, value: string): void => {
    if (throwOnSetItem) {
      throw throwOnSetItem;
    }
    storageMap.set(key, String(value));
  }),
  removeItem: vi.fn((key: string): void => {
    storageMap.delete(key);
  }),
  clear: vi.fn((): void => {
    storageMap.clear();
  }),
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
      pathname: '/',
      search: '',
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
  api,
  applyGlobalPauseToBaySnapshot,
  normalizeIntroBannersForStorageCompare,
  setBaysStorageIfChanged,
  setJsonStorageIfChanged,
  setLocalStorageIfChanged,
  setStoreInfoStorageIfChanged,
  stripPresignedUrlQuery,
  type Bay,
} from '../api';

function makeBay(overrides: Partial<Bay> = {}): Bay {
  return {
    bay_no: 1,
    floor: '1F',
    floor_no: 1,
    status: 'AVAILABLE',
    is_active: true,
    server_epoch_ms: 1796440000000,
    ...overrides,
  };
}

describe('kioskStorageWriteGuard (SSD LevelDB 쓰기 증폭 방지 가드)', () => {
  beforeEach(() => {
    storageMap.clear();
    throwOnGetItem = null;
    throwOnSetItem = null;
    vi.clearAllMocks();
  });

  afterEach(() => {
    throwOnGetItem = null;
    throwOnSetItem = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('setLocalStorageIfChanged는 동일 문자열 재저장 시 localStorage.setItem을 스킵한다', () => {
    expect(setLocalStorageIfChanged('face_terminal_ip', '192.168.1.104')).toBe(true);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(1);

    expect(setLocalStorageIfChanged('face_terminal_ip', '192.168.1.104')).toBe(false);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(1);

    expect(setLocalStorageIfChanged('face_terminal_ip', '192.168.1.249')).toBe(true);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(2);
  });

  it('setJsonStorageIfChanged는 undefined 직렬화 결과를 저장하지 않고 캐시 오염을 차단한다 (P1-A)', () => {
    expect(setJsonStorageIfChanged('LM_STORE_INFO', undefined)).toBe(false);
    expect(mockLocalStorage.setItem).not.toHaveBeenCalled();
    expect(storageMap.has('LM_STORE_INFO')).toBe(false);
  });

  it('QuotaExceededError 발생 시 이중 쓰기 없이 경고 로깅 후 안전 반환하며 getBays 라이브 응답을 보존한다 (P1-B)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const quotaErr = new DOMException('Quota exceeded', 'QuotaExceededError');

    // 기존 저장 후 다른 값 저장 시 QuotaExceededError 발생 -> 단 1회 시도 후 false 반환
    setBaysStorageIfChanged([makeBay({ bay_no: 1, status: 'AVAILABLE' })]);
    mockLocalStorage.setItem.mockClear();
    throwOnSetItem = quotaErr;

    expect(setBaysStorageIfChanged([makeBay({ bay_no: 1, status: 'OCCUPIED' })])).toBe(false);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();

    // getBays 라이브 호출 중 QuotaExceededError가 발생해도 오프라인 폴백 크래시 없이 서버 응답을 그대로 반환
    storageMap.set('LM_STORE_CD', 'S1091');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/store?')) {
        return {
          ok: true,
          clone: () => ({ json: async () => ({ store_cd: 'S1091', store_nm: 'CS골프클럽' }) }),
          json: async () => ({ store_cd: 'S1091', store_nm: 'CS골프클럽' }),
        } as unknown as Response;
      }
      if (url.includes('/bays/')) {
        return {
          ok: true,
          json: async () => [makeBay({ bay_no: 7, status: 'OCCUPIED', current_user_name: '김골퍼' })],
        } as unknown as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const liveBays = await api.getBays();
    expect(liveBays).toHaveLength(1);
    expect(liveBays[0].bay_no).toBe(7);
    expect(liveBays[0].status).toBe('OCCUPIED');
  });

  it('동일 키에 서로 다른 normalizer를 전달해도 캐시 오비교가 발생하지 않는다 (P1-C)', () => {
    const normA = (v: { a: number; b: number }) => ({ a: v.a });
    const normB = (v: { a: number; b: number }) => ({ a: v.a, b: v.b });

    expect(setJsonStorageIfChanged('TEST_KEY', { a: 1, b: 10 }, normA)).toBe(true);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(1);

    // normA로는 b 변경이 무시되지만, normB로 호출하면 b 변경을 정확히 감지해 저장해야 함
    expect(setJsonStorageIfChanged('TEST_KEY', { a: 1, b: 20 }, normB)).toBe(true);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(2);
  });

  it('setBaysStorageIfChanged는 휘발성 시각 필드만 변하면 스킵하되 prepare_expired_epoch_ms===0 및 일시정지 경계는 보존한다 (P1-D)', () => {
    const t0 = 1796440000000;
    const baysV1 = [
      makeBay({ bay_no: 1, status: 'AVAILABLE', server_epoch_ms: t0 }),
      makeBay({
        bay_no: 2,
        status: 'PREPARE',
        is_paused: false,
        prepare_expired_epoch_ms: t0 + 300_000,
        prepare_remaining_sec: 295,
        server_epoch_ms: t0,
      }),
      makeBay({
        bay_no: 3,
        status: 'OCCUPIED',
        is_paused: false,
        end_epoch_ms: t0 + 3600_000,
        minutes_left: 60,
        elapsed_min: 0,
        available_from_epoch_ms: t0 + 3600_000,
        total_wait_minutes: 60,
        server_epoch_ms: t0,
      }),
    ];

    expect(setBaysStorageIfChanged(baysV1)).toBe(true);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(1);

    // 5초/1분 뒤 폴링: epoch 기준이 존재하고 비일시정지인 휘발성 필드만 변경 -> 쓰기 0회
    const baysV2 = [
      makeBay({ bay_no: 1, status: 'AVAILABLE', server_epoch_ms: t0 + 60_000 }),
      makeBay({
        bay_no: 2,
        status: 'PREPARE',
        is_paused: false,
        prepare_expired_epoch_ms: t0 + 300_000,
        prepare_remaining_sec: 235,
        server_epoch_ms: t0 + 60_000,
      }),
      makeBay({
        bay_no: 3,
        status: 'OCCUPIED',
        is_paused: false,
        end_epoch_ms: t0 + 3600_000,
        minutes_left: 59,
        elapsed_min: 1,
        available_from_epoch_ms: t0 + 3600_000,
        total_wait_minutes: 59,
        server_epoch_ms: t0 + 60_000,
      }),
    ];
    expect(setBaysStorageIfChanged(baysV2)).toBe(false);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(1);

    // prepare_expired_epoch_ms === 0 경계에서는 TimeMaster가 prepare_remaining_sec를 사용하므로 변경 시 저장해야 함
    const bayZeroEpoch1 = [
      makeBay({ bay_no: 4, status: 'PREPARE', is_paused: false, prepare_expired_epoch_ms: 0, prepare_remaining_sec: 120 }),
    ];
    expect(setBaysStorageIfChanged(bayZeroEpoch1)).toBe(true);
    const bayZeroEpoch2 = [
      makeBay({ bay_no: 4, status: 'PREPARE', is_paused: false, prepare_expired_epoch_ms: 0, prepare_remaining_sec: 115 }),
    ];
    expect(setBaysStorageIfChanged(bayZeroEpoch2)).toBe(true);
  });

  it('stripPresignedUrlQuery 및 LM_STORE_INFO/배너 가드는 S3 서명 쿼리 초단위 변경 시 쓰기를 스킵한다 (P2-A/B)', () => {
    expect(
      stripPresignedUrlQuery(
        'https://kr1-api-object-storage.nhncloudservice.com/bucket/logo.png?X-Amz-Date=20261205T040000Z&X-Amz-Signature=aaa111&v=2'
      )
    ).toBe('https://kr1-api-object-storage.nhncloudservice.com/bucket/logo.png?v=2');

    const storeV1 = {
      store_cd: 'S1091',
      store_nm: 'CS골프클럽',
      logo_url: 'https://s3.example.com/s1091/logo.png?X-Amz-Date=20261205T040000Z&X-Amz-Signature=sig1',
      photo_url: 'https://s3.example.com/s1091/photo.jpg?X-Amz-Date=20261205T040000Z&X-Amz-Signature=sig1',
    };
    const storeV2 = {
      ...storeV1,
      logo_url: 'https://s3.example.com/s1091/logo.png?X-Amz-Date=20261205T040005Z&X-Amz-Signature=sig2',
      photo_url: 'https://s3.example.com/s1091/photo.jpg?X-Amz-Date=20261205T040005Z&X-Amz-Signature=sig2',
    };

    expect(setStoreInfoStorageIfChanged(storeV1)).toBe(true);
    expect(setStoreInfoStorageIfChanged(storeV2)).toBe(false);
    expect(mockLocalStorage.setItem).toHaveBeenCalledTimes(1);

    const b1 = [{ type: 'image', url: 'https://s3.example.com/b1.jpg?X-Amz-Signature=s1', title: '이벤트' }];
    const b2 = [{ type: 'image', url: 'https://s3.example.com/b1.jpg?X-Amz-Signature=s2', title: '이벤트' }];
    expect(setJsonStorageIfChanged('LM_KIOSK_INTRO_BANNERS_S1091', b1, normalizeIntroBannersForStorageCompare)).toBe(true);
    expect(setJsonStorageIfChanged('LM_KIOSK_INTRO_BANNERS_S1091', b2, normalizeIntroBannersForStorageCompare)).toBe(false);
  });

  it('이종 스키마(PublicStoreInfoResponse vs KioskStoreInfoResponse) + Presigned URL 폴링 시 핑퐁 쓰기가 0회다 (P2-A/P5-A)', async () => {
    storageMap.set('LM_STORE_CD', 'S1091');
    let seq = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      seq += 1;
      const url = String(input);
      const sig = `X-Amz-Date=20261205T04000${seq}Z&X-Amz-Signature=sig${seq}`;
      if (url.includes('/store?')) {
        // PublicStoreInfoResponse (extra fields like hq_cd, lat, lng, status_cd)
        const pub = {
          store_cd: 'S1091',
          store_nm: 'CS골프클럽',
          hq_cd: null,
          app_code: '2480',
          status_cd: 'OPEN',
          logo_url: `https://s3.example.com/s1091/logo.png?${sig}`,
        };
        return { ok: true, clone: () => ({ json: async () => pub }), json: async () => pub } as unknown as Response;
      }
      if (url.includes('/v1/kiosk/store-info')) {
        // KioskStoreInfoResponse (different schema without hq_cd/status_cd)
        return {
          ok: true,
          json: async () => ({
            store_cd: 'S1091',
            store_nm: 'CS골프클럽',
            open_time: '06:00',
            close_time: '21:50',
            is_24h: false,
            prepare_time_min: 5,
            logo_url: `https://s3.example.com/s1091/logo.png?${sig}`,
          }),
        } as unknown as Response;
      }
      if (url.includes('/bays/')) {
        return {
          ok: true,
          json: async () => [makeBay({ bay_no: 1, status: 'AVAILABLE', server_epoch_ms: 1796440000000 + seq * 5000 })],
        } as unknown as Response;
      }
      if (url.includes('/v1/kiosk/master')) {
        return {
          ok: true,
          json: async () => ({
            store_info: {
              store_cd: 'S1091',
              store_nm: 'CS골프클럽',
              open_time: '06:00',
              close_time: '21:50',
              is_24h: false,
              prepare_time_min: 5,
              logo_url: `https://s3.example.com/s1091/logo.png?${sig}`,
            },
            zones: [{ zone_code: 'BAY', zone_name: '타석' }],
            bays: [makeBay({ bay_no: 1, status: 'AVAILABLE', server_epoch_ms: 1796440000000 + seq * 5000 })],
            lockers: [{ id: 1, locker_no: '1', status: 'AVAILABLE' }],
            products: [{ prod_cd: 'P1', prod_nm: '일일권', price: 18000, is_kiosk_visible: true }],
            members: [],
            par3_slots: [],
          }),
        } as unknown as Response;
      }
      if (url.includes('/v1/kiosk/products')) {
        return {
          ok: true,
          json: async () => [{ prod_cd: 'P1', prod_nm: '일일권', price: 18000, is_kiosk_visible: true }],
        } as unknown as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    // 초기 동기화 1사이클
    await api.getStoreInfo();
    await api.getKioskMasterData();
    await api.getBays();
    await api.getProducts();

    // 이후 반복 폴링(checkConnection + getBays + getStoreInfo + getKioskMasterData + getProducts) 동안
    // 이종 스키마 핑퐁 및 Presigned URL 변경에도 localStorage.setItem 추가 호출 0회여야 함
    mockLocalStorage.setItem.mockClear();
    await api.checkConnection();
    await api.getBays();
    await api.getStoreInfo();
    await api.getKioskMasterData();
    await api.getProducts();
    await api.getBays();
    expect(mockLocalStorage.setItem).not.toHaveBeenCalled();
  });

  it('applyGlobalPauseToBaySnapshot은 일시정지 전환 순간 epoch 기준 현재 잔여분·준비초를 동결해 과거값 역전을 차단한다 (R2)', () => {
    const startMs = 1796440000000;
    // 14:00에 60분 배정되어 LM_BAYS에 최초 minutes_left=60이 저장된 타석
    const occBay = makeBay({
      bay_no: 1,
      status: 'OCCUPIED',
      is_paused: false,
      duration_min: 60,
      minutes_left: 60,
      end_epoch_ms: startMs + 60 * 60_000,
    });
    const prepBay = makeBay({
      bay_no: 2,
      status: 'PREPARE',
      is_paused: false,
      prepare_expired_epoch_ms: startMs + 300_000,
      prepare_remaining_sec: 300,
    });

    // 40분 경과 시점(실제 잔여 20분)에 global_pause 수신 -> 60분 역전 없이 20분으로 동결
    const frozenOcc = applyGlobalPauseToBaySnapshot(occBay, true, startMs + 40 * 60_000);
    expect(frozenOcc.is_paused).toBe(true);
    expect(frozenOcc.minutes_left).toBe(20);

    // 2분 경과 시점(실제 준비 잔여 180초)에 global_pause 수신 -> 180초로 동결
    const frozenPrep = applyGlobalPauseToBaySnapshot(prepBay, true, startMs + 120_000);
    expect(frozenPrep.is_paused).toBe(true);
    expect(frozenPrep.prepare_remaining_sec).toBe(180);

    // 이미 일시정지된 타석에 중복 global_pause 수신 시 동결값(20분) 보존
    const rePaused = applyGlobalPauseToBaySnapshot(frozenOcc, true, startMs + 50 * 60_000);
    expect(rePaused.minutes_left).toBe(20);
  });

  it('[W3-4 P2] localStorage.getItem이 SecurityError를 던져도 setLocalStorageIfChanged/setJsonStorageIfChanged가 예외 없이 false를 반환한다', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    throwOnGetItem = new DOMException('Access is denied for this document', 'SecurityError');

    expect(() => setLocalStorageIfChanged('face_terminal_ip', '192.168.1.104')).not.toThrow();
    expect(setLocalStorageIfChanged('face_terminal_ip', '192.168.1.104')).toBe(false);

    expect(() => setJsonStorageIfChanged('LM_BAYS', [makeBay({ bay_no: 1 })])).not.toThrow();
    expect(setJsonStorageIfChanged('LM_BAYS', [makeBay({ bay_no: 1 })])).toBe(false);
    expect(warnSpy).toHaveBeenCalled();
  });
});
