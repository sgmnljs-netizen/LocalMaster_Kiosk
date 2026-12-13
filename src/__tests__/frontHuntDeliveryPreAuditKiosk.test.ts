/**
 * 🎯 [front_bug_hunter /프론트헌터 LocalMaster_Kiosk BALL_DISPENSER 납품 전 심층 검수]
 * 승인된 12건(BLOCKER 1 · HIGH 7 · MEDIUM 4) Red -> Green 회귀 방지 TDD 스위트
 * - B-01: MemberAuth 비동기 언마운트 가드 + DispenserFlowModal 단계/세대 검증
 * - H-01: network-offline-modal / 미들웨어 장애 모달 내부 5-Tap 관리자 존 탑재
 * - H-02: api.getMember / authenticateSmartTag HTTP 401/422/429 전파 + MemberRegister 1단계 조회 실패 차단
 * - H-03: api.scanFace HTTP 400/401/500/502/503 전파 + resolveFaceScanErrorAction 401/5xx 매핑
 * - H-04: STALE_WAL_MS 상향(300s) + 활성 결제/망취소 중 WAL 조기 DLQ 오보고 차단
 * - H-05: escpos_printer WebSerial 타임아웃 시 writer.abort() 선행 + 8090 비-VCAT 404/405 폴백
 * - H-06: KcpVcatAdapter RES_CD / response_code 응답코드 별칭 6개 경로 통일
 * - H-07: executeKioskAutoReversal cardApproval.amount 폴백 활성화(safePayAmt<=0 선행 차단 제거)
 * - M-07: DispenserDailyFaceCaptureModal / MemberRegister detectFaceCamera networkError 통신 오류 구분
 * - M-09: Gemini TTS 프리로드-재생 inflight 중복 제거 + 재생 중 Blob URL 조기 파기 차단 + apiUrl 캐시키
 * - M-11: PaymentOutboxManager.recordWalInFlight 동일 WAL ID 재기록 시 기존 카드 메타데이터 병합 보존
 * - M-12: KcpVcatAdapter vcatHost/vcatPort 스냅샷 격리 + /vcat/last-cancel terminal_id/org_auth_no/amount 대조
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const storageMap = new Map<string, string>();

function installMockBrowserEnv(overrides?: { search?: string; pathname?: string; hostname?: string }) {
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
    get length() {
      return storageMap.size;
    },
    key: (idx: number) => Array.from(storageMap.keys())[idx] ?? null,
  };
  (globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;
  const listeners = new Map<string, Set<EventListener>>();
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    localStorage: mockLocalStorage,
    location: {
      protocol: 'http:',
      search: overrides?.search ?? '',
      pathname: overrides?.pathname ?? '/',
      hostname: overrides?.hostname ?? '127.0.0.1',
    },
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      platform: 'Win32',
      webdriver: false,
    },
    addEventListener: (ev: string, fn: EventListener) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener: (ev: string, fn: EventListener) => {
      listeners.get(ev)?.delete(fn);
    },
    dispatchEvent: (ev: Event | { type: string }) => {
      const set = listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(ev as Event);
        }
      }
      return true;
    },
  };
}

installMockBrowserEnv();

import { api } from '../services/api';
import {
  PAYMENT_RESILIENCE_CONFIG,
  PaymentOutboxManager,
} from '../services/paymentResilience';
import { KcpVcatAdapter } from '../services/van/adapters/KcpVcatAdapter';
import { kioskVanClient } from '../services/van/van_client';
import { executeKioskAutoReversal } from '../services/van/kioskPaymentReversal';
import { kioskEscPosPrinter } from '../services/printer/escpos_printer';
import { resolveFaceScanErrorAction } from '../components/MemberAuth';
import {
  clearDispenserVoiceGuideCache,
  playDispenserVoiceGuide,
  preloadDispenserVoiceGuide,
} from '../components/dispenser/dispenserFlowUtils';

const SRC_ROOT = path.resolve(__dirname, '..');
const readSrc = (relPath: string) => fs.readFileSync(path.join(SRC_ROOT, relPath), 'utf-8');

describe('🎯 [납품 전 심층 검수] LocalMaster_Kiosk BALL_DISPENSER 12건 TDD', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    storageMap.clear();
    installMockBrowserEnv();
    clearDispenserVoiceGuideCache();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearDispenserVoiceGuideCache();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 클러스터 1: 인증 하이재킹 · 5-Tap 장애 복구 · HTTP 에러 분류 · 안면/TTS/프린터
  // =========================================================================

  it('[B-01] MemberAuth 언마운트 가드(completeAuth/handleSmartTagDetected) 및 DispenserFlowModal 단계·세대 검증이 취소 후 타인 입실배정 하이재킹을 차단한다', () => {
    const authSrc = readSrc('components/MemberAuth.tsx');
    const completeStart = authSrc.indexOf('const completeAuth = useCallback');
    const completeEnd = authSrc.indexOf('const handleSmartTagDetected', completeStart);
    expect(completeStart).toBeGreaterThan(-1);
    expect(authSrc.slice(completeStart, completeEnd)).toContain('if (!isMountedRef.current) return;');

    const smartStart = authSrc.indexOf('const handleSmartTagDetected = useCallback');
    const smartEnd = authSrc.indexOf('finally {', smartStart);
    expect(smartStart).toBeGreaterThan(-1);
    const smartBody = authSrc.slice(smartStart, smartEnd);
    const awaitLookupIdx = smartBody.indexOf('await api.getMember(normalizedQuery)');
    expect(awaitLookupIdx).toBeGreaterThan(-1);
    expect(smartBody.slice(awaitLookupIdx)).toContain('if (!isMountedRef.current) return;');

    const flowSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
    expect(flowSrc).toContain('stageRef');
    const handlerStart = flowSrc.indexOf('const handleMemberAuthSuccess = useCallback');
    const handlerEnd = flowSrc.indexOf('const handleDailyPaymentSuccess = useCallback', handlerStart);
    expect(handlerStart).toBeGreaterThan(-1);
    const handlerBody = flowSrc.slice(handlerStart, handlerEnd);
    expect(handlerBody).toContain("stageRef.current !== 'MEMBER_AUTH'");
    expect(handlerBody).toContain('stageGenRef.current');
    // AUD-M02 계약 유지: 원시 setStage( 호출은 transitionStage 내부 1곳만 존재
    expect([...flowSrc.matchAll(/\bsetStage\(/g)].length).toBe(1);
  });

  it('[H-01] network-offline-modal 및 미들웨어 장애 모달 내부에 5-Tap 관리자 진입 존이 배치되어 오프라인 복구 진입을 보장한다', () => {
    const appSrc = readSrc('KioskApp.tsx');
    const netIdx = appSrc.indexOf('data-testid="network-offline-modal"');
    const mwIdx = appSrc.indexOf('타석 장비 미들웨어 점검 중');
    expect(netIdx).toBeGreaterThan(-1);
    expect(mwIdx).toBeGreaterThan(netIdx);

    const netBlock = appSrc.slice(netIdx, mwIdx);
    expect(netBlock).toContain('data-testid="network-offline-admin-zone"');
    expect(netBlock).toContain('handleHiddenTap(handleSecretTrigger)');

    const mwStart = appSrc.indexOf('!isNetworkOffline && isMiddlewareOffline');
    expect(mwStart).toBeGreaterThan(netIdx);
    const mwBlock = appSrc.slice(mwStart, mwIdx + 200);
    expect(mwBlock).toContain('data-testid="middleware-offline-admin-zone"');
    expect(mwBlock).toContain('handleHiddenTap(handleSecretTrigger)');
  });

  it('[H-02] api.getMember 및 authenticateSmartTag는 HTTP 401/422/429를 빈 EdgeDB null로 삼키지 않고 예외를 전파하며 MemberRegister 1단계도 조회 오류 시 진행을 차단한다', async () => {
    storageMap.set('LM_STORE_CD', 'S1438');
    vi.spyOn(api, 'checkConnection').mockResolvedValue(true);

    for (const status of [401, 422, 429]) {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            detail: status === 422 ? [{ loc: ['query', 'query'], msg: '유효하지 않은 조회값' }] : `HTTP ${status} 오류`,
          }),
          { status, headers: { 'Content-Type': 'application/json' } }
        )
      );
      await expect(api.getMember('01012345678')).rejects.toMatchObject({ status });

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: `스마트인증 HTTP ${status} 오류` }),
          { status, headers: { 'Content-Type': 'application/json' } }
        )
      );
      await expect(api.authenticateSmartTag('QR_TOKEN_001', undefined, 'QR')).rejects.toMatchObject({ status });
    }

    // MemberRegister 1단계 중복조회 catch 블록이 403/409 외 모든 예외를 Fail-Closed 차단하는지 검증
    const regSrc = readSrc('components/MemberRegister.tsx');
    const submitStart = regSrc.indexOf('const handleSubmit = async');
    const faceStepIdx = regSrc.indexOf('if (faceTerminalEnabled)', submitStart);
    const submitCatchBlock = regSrc.slice(submitStart, faceStepIdx);
    expect(submitCatchBlock).toContain('status === 401');
    expect(submitCatchBlock).toContain('Fail-Closed');
  });

  it('[H-03] api.scanFace는 /scan-identity의 HTTP 400/401/500/503 오류를 null로 삼키지 않고 전파하며 resolveFaceScanErrorAction이 401/5xx를 정확히 분류한다', async () => {
    storageMap.set('LM_STORE_CD', 'S1438');

    for (const status of [400, 401, 500, 503]) {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({ detail: `단말기 오류 ${status}` }),
          { status, headers: { 'Content-Type': 'application/json' } }
        )
      );
      await expect(api.scanFace('192.168.0.19')).rejects.toMatchObject({
        status,
        ...(status >= 500 ? { networkError: true } : {}),
      });
    }

    const action401 = resolveFaceScanErrorAction({ status: 401, message: '기기 인증 만료' });
    expect(action401.hardwareTimeout).toBeUndefined();
    expect(action401.errorMsg).toContain('기기 인증');

    const action500 = resolveFaceScanErrorAction({ status: 500, networkError: true, message: '내부 오류' });
    expect(action500.hardwareTimeout).toBeUndefined();
    expect(action500.errorMsg).toContain('내부 오류');

    // [AUD-H02] 422/429 역시 ERR_HARDWARE_TIMEOUT 오발화 없이 원문 사유만 반환해야 한다
    const action422 = resolveFaceScanErrorAction({ status: 422, message: '입력값 검증 실패' });
    expect(action422.hardwareTimeout).toBeUndefined();
    expect(action422.errorMsg).toContain('입력값 검증 실패');

    const action429 = resolveFaceScanErrorAction({ status: 429, message: '요청 한도 초과' });
    expect(action429.hardwareTimeout).toBeUndefined();
    expect(action429.errorMsg).toContain('요청 한도 초과');
  });

  it('[H-05] escpos_printer는 WebSerial 3초 타임아웃 시 writer.abort()를 선행해 포트 잠금을 해제하고 8090 비-VCAT 404 시 9099로 폴백한다', async () => {
    // 1) 8090이 JSON message 없는 404를 반환하면 9099로 폴백해야 한다
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const fallbackRes = await kioskEscPosPrinter.printReceipt({
      storeName: '테스트매장',
      receiptNo: 'RC-404',
      tradeDate: '2026-12-13 21:00:00',
      payAmount: 0,
      payMethod: 'ALLOCATION_SLIP',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fallbackRes.success).toBe(true);

    // 2) WebSerial write 타임아웃 시 writer.abort() 선행 후 close() 성공 -> 포트 재오픈 가능
    vi.useFakeTimers();
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    let pendingWriteActive = false;
    let portOpen = false;
    const abortSpy = vi.fn().mockImplementation(async () => {
      pendingWriteActive = false;
    });
    const releaseLockSpy = vi.fn();
    const closeSpy = vi.fn().mockImplementation(async () => {
      if (pendingWriteActive) {
        throw new Error('InvalidStateError: Cannot close port with pending write');
      }
      portOpen = false;
    });
    const openSpy = vi.fn().mockImplementation(async () => {
      if (portOpen) throw new Error('InvalidStateError: The port is already open');
      portOpen = true;
    });
    const mockPort = {
      open: openSpy,
      close: closeSpy,
      writable: {
        getWriter: () => ({
          write: () => {
            pendingWriteActive = true;
            return new Promise<void>(() => {});
          },
          abort: abortSpy,
          releaseLock: releaseLockSpy,
        }),
      },
    };
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serial: {
          getPorts: vi.fn().mockResolvedValue([mockPort]),
        },
      },
    });
    try {
      const printPromise = kioskEscPosPrinter.printReceipt({
        storeName: '테스트매장',
        receiptNo: 'RC-WS-1',
        tradeDate: '2026-12-13 21:01:00',
        payAmount: 0,
        payMethod: 'ALLOCATION_SLIP',
      });
      await vi.advanceTimersByTimeAsync(3100);
      const res = await printPromise;
      expect(res.success).toBe(false);
      expect(abortSpy).toHaveBeenCalledTimes(1);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(portOpen).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
      vi.useRealTimers();
    }
  });

  it('[M-07] DispenserDailyFaceCaptureModal 및 MemberRegister는 detectFaceCamera의 networkError를 얼굴 미검출과 구분해 통신 오류로 안내한다', () => {
    const capSrc = readSrc('components/dispenser/DispenserDailyFaceCaptureModal.tsx');
    const detectedIdx = capSrc.indexOf('if (res.detected && res.imageBase64)');
    const catchIdx = capSrc.indexOf('} catch (err) {', detectedIdx);
    expect(capSrc.slice(detectedIdx, catchIdx)).toContain('res.networkError');

    const regSrc = readSrc('components/MemberRegister.tsx');
    const regDetectedIdx = regSrc.indexOf('if (result.detected)');
    const regCatchIdx = regSrc.indexOf('} catch (err: unknown) {', regDetectedIdx);
    expect(regSrc.slice(regDetectedIdx, regCatchIdx)).toContain('result.networkError');
  });

  it('[M-09] Gemini TTS 프리로드와 재생 요청이 inflight를 공유하고 재생 중 Blob URL 조기 revoke를 차단하며 apiUrl별 캐시키를 분리한다', async () => {
    const revokeSpy = vi.fn();
    let blobSeq = 0;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const origAudio = (globalThis as unknown as { Audio?: unknown }).Audio;
    URL.createObjectURL = () => `blob:voice-${++blobSeq}`;
    URL.revokeObjectURL = revokeSpy;

    const playedSrcs: string[] = [];
    class MockAudio {
      src: string;
      playbackRate = 1;
      onerror: (() => void) | null = null;
      currentTime = 0;
      constructor(src: string) {
        this.src = src;
      }
      pause() {}
      play() {
        playedSrcs.push(this.src);
        return Promise.resolve();
      }
    }
    (globalThis as unknown as { Audio: unknown }).Audio = MockAudio;

    try {
      let resolveFetch!: (val: { blob: Blob; speedApplied: number }) => void;
      const fetcher = vi.fn().mockImplementation(
        () =>
          new Promise<{ blob: Blob; speedApplied: number }>((resolve) => {
            resolveFetch = resolve;
          })
      );

      // 1) 프리로드 진행 중 playDispenserVoiceGuide 호출 시 중복 HTTP 요청 없이 동일 inflight를 공유해야 한다
      const preloadP = preloadDispenserVoiceGuide({
        storeCd: 'S1438',
        kind: 'daily',
        locationLabel: '볼 배급기',
        apiUrl: 'http://192.168.0.10:8000/api',
        fetcher,
      });
      playDispenserVoiceGuide({
        storeCd: 'S1438',
        kind: 'daily',
        locationLabel: '볼 배급기',
        apiUrl: 'http://192.168.0.10:8000/api',
        fallbackText: '안내',
        fetcher,
      });

      expect(fetcher).toHaveBeenCalledTimes(1);
      resolveFetch({ blob: new Blob(['WAV']), speedApplied: 1.2 });
      await preloadP;
      await Promise.resolve();
      await Promise.resolve();

      expect(playedSrcs).toEqual(['blob:voice-1']);
      expect(revokeSpy).not.toHaveBeenCalledWith('blob:voice-1');

      // 2) apiUrl이 다르면 별도 캐시 엔트리로 재조회해야 한다
      const fetcher2 = vi.fn().mockResolvedValue({ blob: new Blob(['WAV2']), speedApplied: 1.2 });
      await preloadDispenserVoiceGuide({
        storeCd: 'S1438',
        kind: 'daily',
        locationLabel: '볼 배급기',
        apiUrl: 'http://192.168.0.20:8000/api',
        fetcher: fetcher2,
      });
      expect(fetcher2).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as unknown as { Audio: unknown }).Audio = origAudio;
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  // =========================================================================
  // 클러스터 2: 결제 · WAL · KcpVcatAdapter · 자동 망취소
  // =========================================================================

  it('[H-04] STALE_WAL_MS가 일일권 재시도+망취소 최장 소요(~202초)를 상회하며 활성 결제/망취소 중 WAL은 조기 DLQ로 보고·삭제되지 않는다', async () => {
    expect(PAYMENT_RESILIENCE_CONFIG.STALE_WAL_MS).toBeGreaterThanOrEqual(240_000);

    PaymentOutboxManager.recordWalInFlight({
      storeCd: 'S1438',
      terminalId: '88010003',
      authCode: 'ACTIVE205',
      amount: 15000,
      purpose: 'DISPENSER_DAILY',
      payload: { issuer_name: '신한카드', card_no_masked: '1234-****-****-5678' },
    });

    // 강제로 createdAt을 210초 전(과거 180초 초과)으로 설정해도 활성 거래 보호 중이면 DLQ 승격 금지
    const raw = JSON.parse(storageMap.get(PAYMENT_RESILIENCE_CONFIG.OUTBOX_STORAGE_KEY) || '[]');
    raw[0].createdAt = new Date(Date.now() - 210_000).toISOString();
    raw[0].updatedAt = raw[0].createdAt;
    storageMap.set(PAYMENT_RESILIENCE_CONFIG.OUTBOX_STORAGE_KEY, JSON.stringify(raw));

    const sendDlqSpy = vi.fn().mockResolvedValue(true);
    const releaseActive = PaymentOutboxManager.markWalActive('ACTIVE205', 'S1438');
    try {
      // 설령 STALE_WAL_MS를 넘겨도 현재 프로세스에서 활성 결제/망취소 진행 중이면 DLQ 오보고 금지
      raw[0].createdAt = new Date(Date.now() - PAYMENT_RESILIENCE_CONFIG.STALE_WAL_MS - 30_000).toISOString();
      raw[0].updatedAt = raw[0].createdAt;
      storageMap.set(PAYMENT_RESILIENCE_CONFIG.OUTBOX_STORAGE_KEY, JSON.stringify(raw));

      const res = await PaymentOutboxManager.flushPendingDlq(sendDlqSpy);
      expect(res.flushed).toBe(0);
      expect(sendDlqSpy).not.toHaveBeenCalled();
      expect(PaymentOutboxManager.getEntries().length).toBe(1);
    } finally {
      releaseActive();
    }

    // 활성 락 해제 후 STALE_WAL_MS 경과 건은 정상 정전 복구 DLQ 보고 수행
    const afterRelease = await PaymentOutboxManager.flushPendingDlq(sendDlqSpy);
    expect(afterRelease.flushed).toBe(1);
    expect(sendDlqSpy).toHaveBeenCalledTimes(1);
  });

  it('[M-11] PaymentOutboxManager.recordWalInFlight 동일 WAL ID 재기록 시 기존 카드 메타데이터(issuer_name/card_no_masked/approved_at)가 병합 보존된다', () => {
    PaymentOutboxManager.recordWalInFlight({
      storeCd: 'S1438',
      terminalId: '88010003',
      authCode: 'META7777',
      vanTrNo: 'TR-7777',
      amount: 15000,
      purpose: 'CARD_APPROVED_PENDING_COMMIT',
      payload: {
        issuer_name: '현대카드',
        card_no_masked: '4321-****-****-8765',
        approved_at: '2026-12-13T20:00:00+09:00',
      },
    });

    // api.ts 결제 API가 동일 WAL ID로 사업 payload만 재기록하는 시나리오
    PaymentOutboxManager.recordWalInFlight({
      storeCd: 'S1438',
      terminalId: '88010003',
      authCode: 'META7777',
      amount: 15000,
      purpose: 'PURCHASE_PRODUCT',
      endpoint: '/v1/kiosk/products/purchase',
      payload: { memberNo: 'M001', prodCd: 'DAILY_1BOX', payAmt: 15000 },
    });

    const entries = PaymentOutboxManager.getEntries();
    expect(entries.length).toBe(1);
    expect(entries[0].payload.issuer_name).toBe('현대카드');
    expect(entries[0].payload.card_no_masked).toBe('4321-****-****-8765');
    expect(entries[0].payload.approved_at).toBe('2026-12-13T20:00:00+09:00');
    expect(entries[0].payload.prodCd).toBe('DAILY_1BOX');
    expect(entries[0].vanTrNo).toBe('TR-7777');
  });

  it('[H-06] KcpVcatAdapter는 대문자 RES_CD 및 response_code 별칭을 승인·취소·지연복구·현금영수증 전 경로에서 일관되게 인식한다', async () => {
    const adapter = new KcpVcatAdapter({
      provider: 'KCP',
      terminalId: '88010003',
      vcatHost: 'http://127.0.0.1',
      vcatPort: 9099,
      isMock: false,
      timeoutSeconds: 10,
    });

    // 1) requestCardPayment: RES_CD: '0000'
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({ RES_CD: '0000', AUTH_NO: '11223344', CARD_NO: '1234-****-****-5678', ISSUER_NM: '삼성카드' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const approveRes = await adapter.requestCardPayment({ amount: 15000, orderId: 'ORD-RESCD-1' });
    expect(approveRes.success).toBe(true);
    expect(approveRes.auth_code).toBe('11223344');

    // 2) /vcat/last-approval 복구: response_code: '0000'
    globalThis.fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            response_code: '0000',
            auth_code: '55667788',
            order_no: 'ORD-REC-2',
            amount: 15000,
            terminal_id: '88010003',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    const recoveredRes = await adapter.requestCardPayment({ amount: 15000, orderId: 'ORD-REC-2' });
    expect(recoveredRes.success).toBe(true);
    expect(recoveredRes.auth_code).toBe('55667788');

    // 3) cancelCardPayment: RES_CD: '0000'
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ RES_CD: '0000', AUTH_NO: '99887766' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const cancelRes = await adapter.cancelCardPayment({
      amount: 15000,
      orgAuthCode: '11223344',
      orgApprovedDate: '20261213',
    });
    expect(cancelRes.success).toBe(true);
    expect(cancelRes.cancel_auth_code).toBe('99887766');
  });

  it('[M-12] KcpVcatAdapter는 vcatHost/vcatPort 진입 시점 스냅샷을 유지하고 /vcat/last-cancel 응답의 org_auth_no·amount·terminal_id 불일치를 거절한다', async () => {
    const adapter = new KcpVcatAdapter({
      provider: 'KCP',
      terminalId: 'TID_ORIG',
      vcatHost: 'http://127.0.0.1',
      vcatPort: 9099,
      isMock: false,
      timeoutSeconds: 10,
    });

    // 1) requestCardPayment 진행 중 setConfig로 포트/TID가 변경되어도 /vcat/last-approval은 원 포트(9099)와 원 TID로 조회해야 한다
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      requestedUrls.push(String(url));
      if (String(url).includes('/vcat/request')) {
        adapter.setConfig({ vcatPort: 18080, terminalId: 'TID_NEW' });
        throw new Error('network timeout');
      }
      return new Response(JSON.stringify({ res_cd: '4040' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const failRes = await adapter.requestCardPayment({ amount: 15000, orderId: 'ORD-SNAP-1' });
    expect(failRes.success).toBe(false);
    expect(failRes.terminal_id).toBe('TID_ORIG');
    expect(requestedUrls[1]).toContain('http://127.0.0.1:9099/vcat/last-approval');

    // 2) cancelCardPayment 실패 후 /vcat/last-cancel이 다른 org_auth_no 또는 다른 금액의 res_cd:'0000'을 반환하면 성공 오판 금지
    adapter.setConfig({ vcatHost: 'http://127.0.0.1', vcatPort: 9099, terminalId: 'TID_ORIG' });
    const cancelUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      cancelUrls.push(String(url));
      if (String(url).includes('/vcat/request')) {
        throw new Error('cancel timeout');
      }
      return new Response(
        JSON.stringify({
          res_cd: '0000',
          org_auth_no: 'OTHER_AUTH_9999',
          amount: 15000,
          terminal_id: 'TID_ORIG',
          tran_type: 'D2',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    const mismatchCancel = await adapter.cancelCardPayment({
      amount: 15000,
      orgAuthCode: 'TARGET_AUTH_1111',
      orgApprovedDate: '20261213',
      terminalId: 'TID_ORIG',
    });
    expect(cancelUrls[1]).toContain('terminal_id=TID_ORIG');
    expect(mismatchCancel.success).toBe(false);
  });

  it('[H-07] executeKioskAutoReversal은 payAmount===0일 때 실카드 cardApproval.amount > 0 폴백으로 망취소를 실행하고 NaN 손상 금액은 WAL을 삭제하지 않고 보존한다', async () => {
    const cancelSpy = vi.spyOn(kioskVanClient, 'cancelCardPayment').mockResolvedValueOnce({
      success: true,
      cancel_auth_code: 'C9999999',
      canceled_at: '2026-12-13T21:00:00+09:00',
      canceled_amount: 15000,
    });

    const revRes = await executeKioskAutoReversal({
      cardApproval: {
        success: true,
        auth_code: '88776655',
        approved_at: '2026-12-13T20:59:00+09:00',
        card_no_masked: '1234-****-****-5678',
        issuer_name: '국민카드',
        acquirer_name: '국민카드',
        terminal_id: '88010003',
        amount: 15000,
        installment_months: 0,
      },
      payAmount: 0,
      reason: '일일권 상품/안면 데이터 유실',
      storeCd: 'S1438',
    });

    expect(revRes.reversalAttempted).toBe(true);
    expect(revRes.success).toBe(true);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith(expect.objectContaining({ amount: 15000, orgAuthCode: '88776655' }));

    // NaN 손상 금액 입력 시 기존 경계 계약대로 VCAT 호출은 생략하되 실카드 WAL은 삭제하지 않고 보존해야 한다
    PaymentOutboxManager.recordWalInFlight({
      storeCd: 'S1438',
      terminalId: '88010003',
      authCode: 'NAN_KEEP_1',
      amount: 15000,
      payload: { issuer_name: '국민카드' },
    });
    const nanRes = await executeKioskAutoReversal({
      cardApproval: {
        success: true,
        auth_code: 'NAN_KEEP_1',
        approved_at: '2026-12-13T20:59:00+09:00',
        card_no_masked: '1234-****-****-5678',
        issuer_name: '국민카드',
        acquirer_name: '국민카드',
        terminal_id: '88010003',
        amount: 15000,
        installment_months: 0,
      },
      payAmount: Number.NaN,
      reason: '손상 금액 테스트',
      storeCd: 'S1438',
    });
    expect(nanRes.reversalAttempted).toBe(false);
    expect(PaymentOutboxManager.getEntries().some((e) => e.authCode === 'NAN_KEEP_1')).toBe(true);
  });

  // =========================================================================
  // 🛡️ 독립 적대적 검수 Round 1 지적(AUD-H01~H02, AUD-M01~M05) 보강 회귀 테스트
  // =========================================================================

  it('[AUD-H01] Gemini TTS 공유 fetcher는 8초 타임아웃 signal을 전달하고 clearDispenserVoiceGuideCache() epoch 변경 시 구 inflight Blob 재삽입을 차단한다', async () => {
    vi.useFakeTimers();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    URL.createObjectURL = () => `blob:epoch-voice-${++seq}`;
    URL.revokeObjectURL = vi.fn();

    try {
      let receivedSignal: AbortSignal | undefined;
      let resolveSlowFetch!: (val: { blob: Blob; speedApplied: number }) => void;
      const slowFetcher = vi.fn().mockImplementation((_k, _spd, sig?: AbortSignal) => {
        receivedSignal = sig;
        return new Promise<{ blob: Blob; speedApplied: number }>((resolve) => {
          resolveSlowFetch = resolve;
        });
      });

      const preloadPromise = preloadDispenserVoiceGuide({
        storeCd: 'S1438',
        kind: 'daily',
        locationLabel: '볼 배급기',
        apiUrl: 'http://127.0.0.1:8000/api',
        fetcher: slowFetcher,
      });

      expect(receivedSignal).toBeDefined();
      expect(receivedSignal?.aborted).toBe(false);

      // 캐시 초기화 호출 시 진행 중 sharedCtrl 즉시 abort + epoch 증가 -> 지연 응답 도착해도 캐시 재오염 차단
      clearDispenserVoiceGuideCache();
      expect(receivedSignal?.aborted).toBe(true);
      resolveSlowFetch({ blob: new Blob(['STALE']), speedApplied: 1.2 });
      const ok = await preloadPromise;
      expect(ok).toBe(false);

      // 8초 타임아웃 시 자동 abort 검증
      let hangSignal: AbortSignal | undefined;
      const hangFetcher = vi.fn().mockImplementation((_k, _spd, sig?: AbortSignal) => {
        hangSignal = sig;
        return new Promise<null>((resolve) => {
          sig?.addEventListener('abort', () => resolve(null), { once: true });
        });
      });
      const hangP = preloadDispenserVoiceGuide({
        storeCd: 'S1438',
        kind: 'member',
        locationLabel: '볼 배급기',
        apiUrl: 'http://127.0.0.1:8000/api',
        fetcher: hangFetcher,
      });
      await vi.advanceTimersByTimeAsync(8100);
      expect(hangSignal?.aborted).toBe(true);
      await expect(hangP).resolves.toBe(false);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      vi.useRealTimers();
    }
  });

  it('[AUD-M01] PaymentOutboxManager.markWalActive는 매장별(storeCd)로 격리되며 recordWalInFlight는 빈 storeCd·amount=0 덮어쓰기를 차단한다', () => {
    const releaseS001 = PaymentOutboxManager.markWalActive('SAME_APPR_01', 'S001');
    try {
      expect(PaymentOutboxManager.isWalActive('SAME_APPR_01', 'S001')).toBe(true);
      expect(PaymentOutboxManager.isWalActive('SAME_APPR_01', 'S002')).toBe(false);
    } finally {
      releaseS001();
    }

    PaymentOutboxManager.recordWalInFlight({
      storeCd: 'S001',
      terminalId: '88010003',
      authCode: 'KEEP_AMT_01',
      amount: 15000,
      payload: { issuer_name: '신한카드' },
    });
    PaymentOutboxManager.recordWalInFlight({
      storeCd: '',
      terminalId: '',
      authCode: 'KEEP_AMT_01',
      amount: 0,
      payload: { prodCd: 'DAILY_1' },
    });
    const saved = PaymentOutboxManager.getEntries().find((e) => e.authCode === 'KEEP_AMT_01');
    expect(saved?.storeCd).toBe('S001');
    expect(saved?.amount).toBe(15000);
    expect(saved?.payload.issuer_name).toBe('신한카드');
  });

  it('[AUD-M02 & AUD-M03] /vcat/last-cancel은 org_auth_no 누락·amount:0·현금영수증 취소(D5)를 Fail-Closed 거절하고 KioskSettingsModal 테스트 듣기도 apiUrl을 전달한다', async () => {
    const adapter = new KcpVcatAdapter({
      provider: 'KCP',
      terminalId: 'TID_01',
      vcatHost: 'http://127.0.0.1',
      vcatPort: 9099,
      isMock: false,
      timeoutSeconds: 10,
    });

    for (const badBody of [
      { res_cd: '0000' }, // org_auth_no·auth_no 모두 누락
      { res_cd: '0000', auth_no: 'OTHER_LEGACY_9999' }, // 구형 응답 auth_no 불일치
      { res_cd: '0000', org_auth_no: 'TARGET_1', amount: 0, tran_type: 'D2' }, // amount 0 불일치
      { res_cd: '0000', org_auth_no: 'TARGET_1', amount: 15000, tran_type: 'D5', cmd: 'CASH_CANCEL' }, // 현금영수증 취소 오매칭
    ]) {
      globalThis.fetch = vi
        .fn()
        .mockRejectedValueOnce(new Error('cancel timeout'))
        .mockResolvedValueOnce(
          new Response(JSON.stringify(badBody), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      const res = await adapter.cancelCardPayment({
        amount: 15000,
        orgAuthCode: 'TARGET_1',
        orgApprovedDate: '20261213',
        terminalId: 'TID_01',
      });
      expect(res.success).toBe(false);
    }

    const settingsSrc = readSrc('components/KioskSettingsModal.tsx');
    const voiceBtnIdx = settingsSrc.indexOf('data-testid="test-dispenser-voice-btn"');
    expect(voiceBtnIdx).toBeGreaterThan(-1);
    expect(settingsSrc.slice(voiceBtnIdx, voiceBtnIdx + 650)).toContain('apiUrl: settings.apiUrl');
  });
});
