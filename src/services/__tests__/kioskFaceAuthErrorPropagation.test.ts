import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api, resolveDevTestFaceAutoQuery, type Member } from '../api';
import { resolveFaceScanErrorAction } from '../../components/MemberAuth';
import { TimeMaster } from '../../utils/timeMaster';

describe('Kiosk Face Auth Error Propagation & Future Scheduled Pause Fallback', () => {
  const originalFetch = globalThis.fetch;
  const originalLocalStorage = globalThis.localStorage;
  let memStorage: Record<string, string> = {};

  beforeEach(() => {
    vi.restoreAllMocks();
    memStorage = {};
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (k: string) => (k in memStorage ? memStorage[k] : null),
        setItem: (k: string, v: string) => {
          memStorage[k] = String(v);
        },
        removeItem: (k: string) => {
          delete memStorage[k];
        },
        clear: () => {
          memStorage = {};
        },
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: originalLocalStorage,
    });
    vi.restoreAllMocks();
  });

  it('api.scanFace는 단말기 인식 성공 후 getMember가 403(휴회/이용제한)을 반환하면 null로 삼키지 않고 403 에러와 detail을 그대로 전파한다', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        member_id: '1105063662',
      }),
    } as Response);

    const err403 = Object.assign(
      new Error('현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.'),
      {
        status: 403,
        inactive: true,
        detail: '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.',
      }
    );
    vi.spyOn(api, 'getMember').mockRejectedValueOnce(err403);

    await expect(api.scanFace('192.168.0.19')).rejects.toMatchObject({
      status: 403,
      inactive: true,
      detail: expect.stringContaining('휴면 또는 이용 제한'),
    });
  });

  it('api.scanFace는 getMember가 400/409/503 오류를 반환하면 null로 삼키지 않고 에러를 재전파한다', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, member_id: 'M_BAD' }),
    } as Response);
    vi.spyOn(api, 'getMember').mockRejectedValueOnce(
      Object.assign(new Error('잘못된 조회 형식입니다.'), { status: 400 })
    );
    await expect(api.scanFace('192.168.0.19')).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('잘못된 조회 형식'),
    });

    const candidates = [
      { member_no: 'M1', member_name: '김가족1', masked_name: '김*1', hp: '010-****-1111' },
      { member_no: 'M2', member_name: '김가족2', masked_name: '김*2', hp: '010-****-1111' },
    ];
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, member_id: 'M1' }),
    } as Response);
    vi.spyOn(api, 'getMember').mockRejectedValueOnce(
      Object.assign(new Error('동일 번호 회원'), { status: 409, duplicate: true, candidates })
    );

    await expect(api.scanFace('192.168.0.19')).rejects.toMatchObject({
      status: 409,
      duplicate: true,
      candidates,
    });

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, member_id: 'M1' }),
    } as Response);
    vi.spyOn(api, 'getMember').mockRejectedValueOnce(
      Object.assign(new Error('서버 응답 지연'), { status: 503, networkError: true })
    );

    await expect(api.scanFace('192.168.0.19')).rejects.toMatchObject({
      status: 503,
      networkError: true,
    });
  });

  it('api.scanFace는 getMember 호출 중 externalSignal이 abort된 경우 에러 재전파 대신 null을 우선 반환한다', async () => {
    const externalController = new AbortController();
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, member_id: '1105063662' }),
    } as Response);
    vi.spyOn(api, 'getMember').mockImplementationOnce(async () => {
      externalController.abort();
      throw Object.assign(new Error('휴회 회원'), { status: 403, inactive: true });
    });

    const result = await api.scanFace('192.168.0.19', externalController.signal);
    expect(result).toBeNull();
  });

  it('api.scanFace는 단말기 scan-identity 자체 네트워크 오류 시에는 기존대로 null을 반환한다', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error('Failed to fetch'));
    const result = await api.scanFace('192.168.0.19');
    expect(result).toBeNull();
  });

  it('EdgeDB 오프라인 폴백은 미래 휴회예약 회원은 허용하고, 당일·무효·비표준 휴회일은 Fail-Closed 403으로 차단한다', async () => {
    vi.spyOn(api, 'checkConnection').mockResolvedValue(false);
    const todayYmd = TimeMaster.getKstYmd(TimeMaster.getSyncedDate());

    const edgeMembers = [
      {
        member_no: 'M_FUT_OBJ',
        member_name: '박미래객체',
        hp: '010-1000-0001',
        status_cd: '20',
        use_yn: 'Y',
        meta_data: { pause_start_dt: '2099-12-11', pause_end_dt: '2099-12-31' },
      },
      {
        member_no: 'M_FUT_STR',
        member_name: '박미래문자열',
        hp: '010-1000-0002',
        status_cd: '20',
        use_yn: 'Y',
        meta_data: JSON.stringify(JSON.stringify({ pause_start_dt: '2099-12-11' })),
      },
      {
        member_no: 'M_TODAY_PAUSE',
        member_name: '김당일휴회',
        hp: '010-1000-0003',
        status_cd: '20',
        use_yn: 'Y',
        meta_data: { pause_start_dt: todayYmd, pause_end_dt: '2099-12-31' },
      },
      {
        member_no: 'M_BAD_DATE',
        member_name: '최무효달력',
        hp: '010-1000-0004',
        status_cd: '20',
        use_yn: 'Y',
        meta_data: { pause_start_dt: '2026-99-99' },
      },
      {
        member_no: 'M_NONPAD_DATE',
        member_name: '이비표준날짜',
        hp: '010-1000-0005',
        status_cd: '20',
        use_yn: 'Y',
        meta_data: { pause_start_dt: '2099-1-21T10:00:00' },
      },
      {
        member_no: 'M_MISSING_DATE',
        member_name: '정미기재',
        hp: '010-1000-0006',
        status_cd: '20',
        use_yn: 'Y',
        meta_data: {},
      },
    ];
    localStorage.setItem('LM_MEMBERS', JSON.stringify(edgeMembers));

    const futureObj = await api.getMember('M_FUT_OBJ');
    expect(futureObj?.member_no).toBe('M_FUT_OBJ');

    const futureStr = await api.getMember('M_FUT_STR');
    expect(futureStr?.member_no).toBe('M_FUT_STR');

    for (const blockedNo of ['M_TODAY_PAUSE', 'M_BAD_DATE', 'M_NONPAD_DATE', 'M_MISSING_DATE']) {
      await expect(api.getMember(blockedNo)).rejects.toMatchObject({
        status: 403,
        inactive: true,
      });
    }
  });

  it('MemberAuth resolveFaceScanErrorAction은 403/400/409/503과 하드웨어 미분류 오류를 정확히 분기한다', () => {
    const res403 = resolveFaceScanErrorAction(
      Object.assign(new Error('현재 휴회 상태입니다.'), { status: 403, inactive: true })
    );
    expect(res403.errorMsg).toBe('현재 휴회 상태입니다.');
    expect(res403.hardwareTimeout).toBeUndefined();
    expect(res403.duplicateCandidates).toBeUndefined();

    const sampleCandidates = [
      { member_no: 'M1', member_name: '홍길동1', hp: '010-1111-2222' },
      { member_no: 'M2', member_name: '홍길동2', hp: '010-1111-2222' },
    ] as Member[];
    const res409Candidates = resolveFaceScanErrorAction(
      Object.assign(new Error('동일 번호 회원'), {
        status: 409,
        duplicate: true,
        candidates: sampleCandidates,
      })
    );
    expect(res409Candidates.duplicateCandidates).toEqual(sampleCandidates);
    expect(res409Candidates.errorMsg).toBe('');
    expect(res409Candidates.hardwareTimeout).toBeUndefined();

    const res409NoCandidates = resolveFaceScanErrorAction(
      Object.assign(new Error('동일 번호 회원 복수 존재'), { status: 409, duplicate: true })
    );
    expect(res409NoCandidates.errorMsg).toBe('동일 번호 회원 복수 존재');
    expect(res409NoCandidates.hardwareTimeout).toBeUndefined();

    const res400 = resolveFaceScanErrorAction(
      Object.assign(new Error('유효하지 않은 회원 식별자'), { status: 400 })
    );
    expect(res400.errorMsg).toBe('유효하지 않은 회원 식별자');
    expect(res400.hardwareTimeout).toBeUndefined();

    const res503 = resolveFaceScanErrorAction(
      Object.assign(new Error('서버 응답 지연'), { status: 503, networkError: true })
    );
    expect(res503.errorMsg).toBe('서버 응답 지연');
    expect(res503.hardwareTimeout).toBeUndefined();

    const resUnknown = resolveFaceScanErrorAction(new Error('Socket hang up'));
    expect(resUnknown.errorMsg).toBe('안면인식 장치 응답 지연이 발생했습니다.');
    expect(resUnknown.hardwareTimeout?.code).toBe('ERR_HARDWARE_TIMEOUT');
  });

  it('resolveDevTestFaceAutoQuery는 운영(PROD)·데모·Vitest 테스트 런타임에서는 Fail-Closed로 null을 반환하고, 로컬 DEV 명시 설정 시에만 쿼리를 반환한다', () => {
    expect(
      resolveDevTestFaceAutoQuery({
        isProd: true,
        mode: 'production',
        isDemo: false,
        envQuery: 'L2601281419',
        storageQuery: 'L2601281419',
      })
    ).toBeNull();

    expect(
      resolveDevTestFaceAutoQuery({
        isProd: false,
        mode: 'development',
        isDemo: true,
        envQuery: 'L2601281419',
      })
    ).toBeNull();

    expect(
      resolveDevTestFaceAutoQuery({
        isProd: false,
        mode: 'test',
        isDemo: false,
        envQuery: 'L2601281419',
      })
    ).toBeNull();

    expect(
      resolveDevTestFaceAutoQuery({
        isProd: false,
        mode: 'development',
        isDemo: false,
        envQuery: 'off',
        storageQuery: null,
      })
    ).toBeNull();

    expect(
      resolveDevTestFaceAutoQuery({
        isProd: false,
        mode: 'development',
        isDemo: false,
        envQuery: 'L2601281419',
        storageQuery: null,
      })
    ).toBe('L2601281419');
  });
});
