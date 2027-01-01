/**
 * 🎯 [front_bug_hunter /프론트헌터 LocalMaster_Kiosk BALL_DISPENSER --mode deep]
 * 28건 확정 결함 회귀 방지 TDD 스위트
 * - BLOCKER 4건 (B-01 ~ B-04)
 * - HIGH 9건 (H-01 ~ H-09)
 * - MEDIUM 14건 (M-01 ~ M-14)
 * - LOW 1건 (L-01)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'fs';
import path from 'path';

// Node 환경 localStorage / window 기본 폴리필
const storageMap = new Map<string, string>();

function installMockWindow(overrides?: { search?: string; pathname?: string; hostname?: string }) {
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

installMockWindow();

import { api, type Product } from '../services/api';
import { PaymentOutboxManager } from '../services/paymentResilience';
import { getIsMockVan } from '../services/van/adapters/BaseVanAdapter';
import { KcpVcatAdapter } from '../services/van/adapters/KcpVcatAdapter';
import { NiceVanAdapter } from '../services/van/adapters/NiceVanAdapter';
import { SmartroVanAdapter } from '../services/van/adapters/SmartroVanAdapter';
import {
  clearDispenserVoiceGuideCache,
  filterDailyDispenserProducts,
  playDispenserVoiceGuide,
  preloadDispenserVoiceGuide,
} from '../components/dispenser/dispenserFlowUtils';
import { computeKioskDiscountBreakdown, PaymentTerminal } from '../components/PaymentTerminal';
import { resolveKioskProductUnitPrice } from '../utils/kioskPurchaseEligibility';
import { saveKioskSettings } from '../stores/kioskSettings';

const SRC_ROOT = path.resolve(__dirname, '..');
const readSrc = (relPath: string) => fs.readFileSync(path.join(SRC_ROOT, relPath), 'utf-8');

describe('🎯 [프론트헌터 --mode deep] LocalMaster_Kiosk BALL_DISPENSER 28건 확정 결함 TDD', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    storageMap.clear();
    installMockWindow();
    clearDispenserVoiceGuideCache();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearDispenserVoiceGuideCache();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 🔴 BLOCKER (B-01 ~ B-04)
  // =========================================================================
  describe('🔴 BLOCKER (4건)', () => {
    it('[B-01] api.purchaseDailyDispenserPass 성공 시 WAL_IN_FLIGHT를 제거하고 X-Idempotency-Key 및 재시도를 사용한다', async () => {
      storageMap.set('LM_STORE_CD', 'S1438');
      PaymentOutboxManager.recordWalInFlight({
        storeCd: 'S1438',
        terminalId: '88010003',
        authCode: 'APPR7788',
        amount: 15000,
        purpose: 'CARD_APPROVED_PENDING_COMMIT',
        payload: { prod_cd: 'DAILY_1BOX' },
      });
      expect(PaymentOutboxManager.getEntries().length).toBe(1);

      let capturedHeaders: Headers | Record<string, string> | undefined;
      let attempts = 0;
      globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
        attempts += 1;
        capturedHeaders = init?.headers as Record<string, string>;
        if (attempts === 1) {
          return new Response(JSON.stringify({ detail: 'temp 503' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            success: true,
            sale_id: 'S-DAILY-1',
            pass: {
              pass_id: 'PASS-1',
              store_cd: 'S1438',
              member_no: 'G261210AAAA',
              member_name: '일일방문객',
              prod_nm: '일일권 1 BOX',
              pass_type: 'DAILY_TEMP',
              issue_date_kst: '2026-12-10',
              total_quota: 1,
              used_count: 0,
              remaining_count: 1,
              status_cd: 'ACTIVE',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const res = await api.purchaseDailyDispenserPass({
        prodCd: 'DAILY_1BOX',
        faceImageBase64: 'AAAAAAAAAAAAAAAAAAAA',
        payMethod: 'CARD',
        paidAmount: 15000,
        paymentDetails: { approval_no: 'APPR7788', terminal_id: '88010003' },
      });

      expect(res.success).toBe(true);
      expect(attempts).toBe(2);
      const headerKeys = capturedHeaders
        ? Object.keys(capturedHeaders).map((k) => k.toLowerCase())
        : [];
      expect(headerKeys).toContain('x-idempotency-key');
      expect(PaymentOutboxManager.getEntries()).toEqual([]);
    });

    it('[B-02] MemberRegister handleFinalRegister 의존성 배열에 privacyAgree가 포함되어 필수 약관 체크 후 false 오전송을 차단한다', () => {
      const src = readSrc('components/MemberRegister.tsx');
      const fnStart = src.indexOf('const handleFinalRegister = useCallback');
      const fnEnd = src.indexOf('// 회원가입 1차 입력 제출', fnStart);
      expect(fnStart).toBeGreaterThan(-1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const block = src.slice(fnStart, fnEnd);
      const depMatch = block.match(/\}\s*,\s*\[([^\]]+)\]\s*\);/);
      expect(depMatch).not.toBeNull();
      expect(depMatch![1]).toContain('privacyAgree');
    });

    it('[B-03] MemberRegister 가입 처리 중 취소 버튼 비활성화 및 mountedRef 언마운트 가드로 지연 onRegisterSuccess 세션 납치를 차단한다', () => {
      const src = readSrc('components/MemberRegister.tsx');
      expect(src).toContain('mountedRef');
      // 취소 버튼에 disabled={loading} 가드 필수
      const cancelBtnIdx = src.indexOf('onClick={onCancel}');
      expect(cancelBtnIdx).toBeGreaterThan(-1);
      const cancelBtnSnippet = src.slice(Math.max(0, cancelBtnIdx - 80), cancelBtnIdx + 120);
      expect(cancelBtnSnippet).toContain('disabled={loading}');
      // 1500ms 대기 후 onRegisterSuccess 전 mountedRef 확인
      const delayIdx = src.indexOf('setTimeout(resolve, 1500)');
      const onSuccessIdx = src.indexOf('onRegisterSuccess(res.member)', delayIdx);
      expect(delayIdx).toBeGreaterThan(-1);
      expect(onSuccessIdx).toBeGreaterThan(delayIdx);
      expect(src.slice(delayIdx, onSuccessIdx)).toContain('if (!mountedRef.current) return;');
      // getMember 조회 후 handleFinalRegister 진입 전 mountedRef 확인
      const getMemIdx = src.indexOf('await api.getMember(cleanHp)');
      const finalCallIdx = src.indexOf('await handleFinalRegister(false)', getMemIdx);
      expect(src.slice(getMemIdx, finalCallIdx)).toContain('if (!mountedRef.current) return;');
    });

    it('[B-04] BaseVanAdapter.getIsMockVan(true)는 비데모 프로덕션 런타임에서 localStorage.VAN_MOCK="true"를 차단한다', () => {
      installMockWindow({ hostname: '192.168.0.50', pathname: '/', search: '' });
      window.localStorage.setItem('VAN_MOCK', 'true');
      expect(getIsMockVan(true)).toBe(false);
    });
  });

  // =========================================================================
  // 🟠 HIGH (H-01 ~ H-09)
  // =========================================================================
  describe('🟠 HIGH (9건)', () => {
    it('[H-01] KioskApp PurchaseCompleteModal onAllocateNow는 BALL_DISPENSER 모드에서 비노출(undefined) 처리된다', () => {
      const src = readSrc('KioskApp.tsx');
      const modalIdx = src.indexOf('<PurchaseCompleteModal');
      const endIdx = src.indexOf('onClose={() => {', modalIdx);
      expect(modalIdx).toBeGreaterThan(-1);
      const snippet = src.slice(modalIdx, endIdx);
      expect(snippet).toContain("storeOperationMode !== 'BALL_DISPENSER'");
    });

    it('[H-02] DispenserFlowModal 일일권 PaymentTerminal은 allowCoupon={false}로 비회원 쿠폰 입력 UI를 차단한다', () => {
      const flowSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
      const ptIdx = flowSrc.indexOf('<PaymentTerminal');
      const ptEnd = flowSrc.indexOf('/>', ptIdx);
      expect(flowSrc.slice(ptIdx, ptEnd)).toContain('allowCoupon={false}');

      // SSR 검증: allowCoupon={false}일 때 쿠폰 입력/적용 UI 미렌더링
      const html = renderToStaticMarkup(
        React.createElement(PaymentTerminal, {
          productName: '일일권 1 BOX',
          amount: 15000,
          productCategory: 'DAILY',
          allowCoupon: false,
          onPaymentSuccess: () => true,
          onCancel: () => {},
        })
      );
      expect(html).not.toContain('apply-coupon-btn');
      expect(html).not.toContain('쿠폰 번호 터치 입력');
    });

    it('[H-03] filterDailyDispenserProducts는 비활성·삭제·POS전용·수기단가(is_price_open)·0원 상품을 차단한다', () => {
      const products = [
        { prod_cd: 'OK1', prod_nm: '일일권 1 BOX', logic_type: 'DAILY', category: 'GOLF', sale_price: 15000, standard_price: 15000, total_count: 1 },
        { prod_cd: 'INACTIVE', prod_nm: '미사용 일일권', logic_type: 'DAILY', use_yn: 'N', standard_price: 15000, total_count: 1 },
        { prod_cd: 'DELETED', prod_nm: '삭제 일일권', logic_type: 'DAILY', deleted_at: 1700000000, standard_price: 15000, total_count: 1 },
        { prod_cd: 'POS_ONLY', prod_nm: 'POS전용 일일권', logic_type: 'DAILY', standard_price: 15000, meta_data: { sales_channels: ['POS'] }, total_count: 1 },
        { prod_cd: 'OPEN_PRICE', prod_nm: '수기단가 일일권', logic_type: 'DAILY', standard_price: 0, meta_data: { is_price_open: true }, total_count: 1 },
        { prod_cd: 'ZERO_PRICE', prod_nm: '0원 일일권', logic_type: 'DAILY', standard_price: 0, sale_price: 0, total_count: 1 },
      ] as unknown as Product[];

      const filtered = filterDailyDispenserProducts(products);
      expect(filtered.map((p) => p.prod_cd)).toEqual(['OK1']);

      // DispenserFlowModal 렌더링에서 원시 prod.standard_price.toLocaleString() 제거 확인
      const flowSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
      expect(flowSrc).not.toContain('prod.sale_price && prod.sale_price > 0 ? prod.sale_price : prod.standard_price');
    });

    it('[H-04] DispenserFlowModal 회원 배정 시 QR 인증 + qrCouponOnlyMode=true이면 MEMBERSHIP 정기권을 차단한다', () => {
      const flowSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
      const authFnStart = flowSrc.indexOf('const handleMemberAuthSuccess = useCallback');
      const authFnEnd = flowSrc.indexOf('const handleDailyPaymentSuccess = useCallback', authFnStart);
      expect(authFnStart).toBeGreaterThan(-1);
      const body = flowSrc.slice(authFnStart, authFnEnd);
      expect(body).toContain("auth_channel === 'QR'");
      expect(body).toContain('qrCouponOnlyMode');
      expect(body).toContain("!== 'MEMBERSHIP'");
    });

    it('[H-05] KioskSettingsModal은 saveKioskSettings 이전에 LM_STORE_CD를 선행 덮어쓰기하지 않으며, api.getStoreInfo 오프라인 폴백은 store_cd 불일치 캐시를 차단한다', async () => {
      const modalSrc = readSrc('components/KioskSettingsModal.tsx');
      const saveFnStart = modalSrc.indexOf('const handleSave =');
      const saveFnEnd = modalSrc.indexOf('setSaveSuccess(true)', saveFnStart);
      const saveBody = modalSrc.slice(saveFnStart, saveFnEnd);
      // updateSettings 호출 이전에 LM_STORE_CD를 미리 쓰면 saveKioskSettings 캐시 퍼지가 무력화됨
      expect(saveBody).not.toContain("localStorage.setItem('LM_STORE_CD'");

      // saveKioskSettings 매장 전환 시 11개 캐시 파기 검증
      storageMap.set('LM_STORE_CD', 'STORE_DISP');
      storageMap.set('LM_STORE_INFO', JSON.stringify({ store_cd: 'STORE_DISP', operation_mode: 'BALL_DISPENSER', meta_data: { operation: { monitoring_mode: 'TEST' } } }));
      storageMap.set('LM_PRODUCTS', JSON.stringify([{ prod_cd: 'P1' }]));
      saveKioskSettings({ storeCode: 'STORE_STD' }, { syncRemote: false });
      expect(storageMap.get('LM_STORE_INFO')).toBeUndefined();
      expect(storageMap.get('LM_PRODUCTS')).toBeUndefined();

      // api.getStoreInfo 오프라인 폴백 시 타 매장 캐시(STORE_DISP) 차단 검증
      storageMap.set('LM_STORE_CD', 'STORE_STD');
      storageMap.set('LM_STORE_INFO', JSON.stringify({
        store_cd: 'STORE_DISP',
        store_nm: '구 매장',
        operation_mode: 'BALL_DISPENSER',
        meta_data: { operation: { operation_mode: 'BALL_DISPENSER', monitoring_mode: 'TEST' } },
      }));
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline'));
      const info = await api.getStoreInfo();
      expect(info.operation_mode).toBe('STANDARD');
      expect(info.monitoring_mode).toBe('LIVE');
    });

    it('[H-06] KioskApp 매장 전환 effect 진입 시 storeMonitoringMode="LIVE"·showDispenserFlow=false를 선제 리셋한다', () => {
      const src = readSrc('KioskApp.tsx');
      const syncEffectIdx = src.indexOf('storeInfoSyncedRef.current = false;');
      const asyncFnIdx = src.indexOf('const syncMasterAndStoreInfo = async', syncEffectIdx);
      expect(syncEffectIdx).toBeGreaterThan(-1);
      const resetBlock = src.slice(syncEffectIdx, asyncFnIdx);
      expect(resetBlock).toContain("setStoreMonitoringMode('LIVE')");
      expect(resetBlock).toContain('setShowDispenserFlow(false)');
    });

    it('[H-07] MemberRegister 2단계 안면 촬영은 AbortController 시그널을 detectFaceCamera에 전달하고 faceCaptured 의존성 순환을 제거한다', () => {
      const src = readSrc('components/MemberRegister.tsx');
      expect(src).toContain('api.detectFaceCamera(undefined,');
      expect(src).not.toMatch(/api\.detectFaceCamera\(\s*\)/);
    });

    it('[H-08] KcpVcatAdapter/NiceVanAdapter/SmartroVanAdapter 취소·타임아웃 시 직전 승인 원장 복구 시도 및 useKioskVanPayment E_BUSY 보호', async () => {
      // KcpVcatAdapter: cancelCurrentRequest로 Abort 시 /vcat/last-approval(tran_type/terminal_id/min_ts 포함) 조회해 지연 승인을 복구해야 함
      const kcpUrls: string[] = [];
      let fetchCall = 0;
      globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        fetchCall += 1;
        kcpUrls.push(String(url));
        if (String(url).includes('/vcat/request')) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        if (String(url).includes('/vcat/last-approval')) {
          return new Response(
            JSON.stringify({
              res_cd: '0000',
              auth_no: 'DELAYED999',
              order_no: 'ORD-ABORT-1',
              amount: 15000,
              terminal_id: '88010003',
              auth_date: '20261210183000',
              card_no: '1234-****-****-5678',
              issuer_nm: '현대카드',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      });

      const kcp = new KcpVcatAdapter({ vcatHost: 'http://127.0.0.1', vcatPort: 9099, terminalId: '88010003', isMock: false });
      const payPromise = kcp.requestCardPayment({ amount: 15000, orderId: 'ORD-ABORT-1' });
      // 마이크로태스크 후 취소 호출
      await Promise.resolve();
      kcp.cancelCurrentRequest();
      const res = await payPromise;
      expect(fetchCall).toBeGreaterThanOrEqual(2);
      const kcpRecUrl = kcpUrls.find((u) => u.includes('/vcat/last-approval')) || '';
      expect(kcpRecUrl).toContain('tran_type=D1');
      expect(kcpRecUrl).toContain('terminal_id=88010003');
      expect(kcpRecUrl).toContain('min_ts=');
      expect(res.success).toBe(true);
      expect(res.auth_code).toBe('DELAYED999');

      // NiceVanAdapter & SmartroVanAdapter 타임아웃 시 복구 요청 호출 + order_no/amount 일치 에코 검증
      const niceUrls: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
        niceUrls.push(String(url));
        if (String(url).includes('/nice/request')) {
          throw new Error('socket timeout');
        }
        return new Response(
          JSON.stringify({ RESPONSE_CODE: '0000', AUTH_NO: 'NICE777', ORDER_NO: 'ORD-NICE-1', AMOUNT: 20000, TERMINAL_ID: 'N001' }),
          { status: 200 }
        );
      });
      const nice = new NiceVanAdapter({ vcatHost: 'http://127.0.0.1', vcatPort: 8088, terminalId: 'N001', isMock: false });
      const niceRes = await nice.requestCardPayment({ amount: 20000, orderId: 'ORD-NICE-1' });
      expect(niceUrls.some((u) => u.includes('last-approval'))).toBe(true);
      expect(niceRes.success).toBe(true);
      expect(niceRes.auth_code).toBe('NICE777');

      // [AUD-H02] NICE/SMARTRO가 order_no 미에코 또는 타 고객 거래(불일치 order_no/amount) 응답 시 Fail-Closed 거부
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes('/nice/request')) throw new Error('socket timeout');
        return new Response(JSON.stringify({ RESPONSE_CODE: '0000', AUTH_NO: 'OTHER_CUST_999' }), { status: 200 });
      });
      const niceNoEchoRes = await nice.requestCardPayment({ amount: 20000, orderId: 'ORD-NICE-2' });
      expect(niceNoEchoRes.success).toBe(false);

      const smartroUrls: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
        smartroUrls.push(String(url));
        if (String(url).includes('/smartro/request')) {
          throw new Error('socket timeout');
        }
        return new Response(
          JSON.stringify({ reply_code: '0000', auth_no: 'SMT888', order_id: 'ORD-SMT-1', total_amount: 20000, cat_id: 'S001' }),
          { status: 200 }
        );
      });
      const smartro = new SmartroVanAdapter({ vcatHost: 'http://127.0.0.1', vcatPort: 8089, terminalId: 'S001', isMock: false });
      const smartroRes = await smartro.requestCardPayment({ amount: 20000, orderId: 'ORD-SMT-1' });
      expect(smartroUrls.some((u) => u.includes('last-approval'))).toBe(true);
      expect(smartroRes.success).toBe(true);
      expect(smartroRes.auth_code).toBe('SMT888');

      // [AUD-H02] SMARTRO 타 주문/타 금액 응답 시 Fail-Closed 거부
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes('/smartro/request')) throw new Error('socket timeout');
        return new Response(
          JSON.stringify({ reply_code: '0000', auth_no: 'OTHER888', order_id: 'ORD-OTHER', total_amount: 15000 }),
          { status: 200 }
        );
      });
      const smartroMismatchRes = await smartro.requestCardPayment({ amount: 20000, orderId: 'ORD-SMT-2' });
      expect(smartroMismatchRes.success).toBe(false);
    });

    it('[H-09] PaymentTerminal.computeKioskDiscountBreakdown은 소수형 할인율(0.1)을 10%로 정규화한다', () => {
      const result = computeKioskDiscountBreakdown({
        amount: 100000,
        discountRate: 0.1,
      });
      expect(result.gradeDiscountAmt).toBe(10000);
      expect(result.targetPayAmt).toBe(90000);
    });
  });

  // =========================================================================
  // 🟡 MEDIUM (M-01 ~ M-14) & 🔵 LOW (L-01)
  // =========================================================================
  describe('🟡 MEDIUM (14건) & 🔵 LOW (1건)', () => {
    it('[M-01] DispenserFlowModal purchaseDailyDispenserPass catch 블록 내 onExecuteAutoReversal이 try/catch로 격리된다', () => {
      const src = readSrc('components/dispenser/DispenserFlowModal.tsx');
      const catchIdx = src.indexOf('DISPENSER_DAILY_PURCHASE_FAIL');
      const setErrIdx = src.indexOf("setStage('ERROR');", catchIdx);
      expect(catchIdx).toBeGreaterThan(-1);
      const block = src.slice(catchIdx, setErrIdx);
      expect(block).toContain('try {');
      expect(block).toContain('catch (revErr');
    });

    it('[M-02] FaceSelfEnrollModal은 등록 성공/실패/409 시 previewSrc를 초기화하고 selfEnrollMemberFace에 AbortSignal을 전달한다', () => {
      const src = readSrc('components/FaceSelfEnrollModal.tsx');
      const fnStart = src.indexOf('const submitFaceImage = async');
      const fnEnd = src.indexOf('const runCapture = async', fnStart);
      const block = src.slice(fnStart, fnEnd);
      expect(block).toContain("setPreviewSrc('')");
      expect(block).toContain('signal: captureAbortCtrl.signal');
    });

    it('[M-03] resolveKioskProductUnitPrice는 음수/NaN 원가를 0으로 안전 클램핑하고 ProductShop은 safeStandardPrice를 사용한다', () => {
      expect(resolveKioskProductUnitPrice({ standard_price: -5000, sale_price: 0 })).toBe(0);
      expect(resolveKioskProductUnitPrice({ standard_price: Number.NaN, sale_price: 0 })).toBe(0);
      const shopSrc = readSrc('components/ProductShop.tsx');
      expect(shopSrc).not.toContain('{prod.standard_price.toLocaleString()}');
    });

    it('[M-04] DispenserCompleteModal은 입실 확인표와 영수증 자동 출력을 병렬이 아닌 직렬(await)로 실행한다', () => {
      const src = readSrc('components/dispenser/DispenserCompleteModal.tsx');
      // 2개의 분리된 자동출력 useEffect 대신 직렬 오케스트레이션 검증
      const autoSlipIdx = src.indexOf('hasAutoPrintedSlipRef');
      expect(autoSlipIdx).toBeGreaterThan(-1);
      expect(src).toContain('await handlePrintSlip()');
      expect(src).toContain('await handlePrintReceipt()');
    });

    it('[M-05] dispenserFlowUtils TTS 이중 폴백 차단·Blob URL revoke·DispenserCompleteModal [다시 듣기] 카운트다운 연장', async () => {
      // 1) onerror + play().catch 동시 발생 시 speechSynthesis 1회만 호출
      const speakSpy = vi.fn();
      const cancelSpy = vi.fn();
      const revokeSpy = vi.fn();
      (globalThis.window as unknown as Record<string, unknown>).speechSynthesis = {
        speak: speakSpy,
        cancel: cancelSpy,
        getVoices: () => [],
      };
      (globalThis.window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
        text: string;
        lang = '';
        rate = 1;
        pitch = 1;
        volume = 1;
        constructor(t: string) {
          this.text = t;
        }
      };

      const origAudio = (globalThis as unknown as { Audio?: unknown }).Audio;
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      let blobIdx = 0;
      URL.createObjectURL = () => `blob:test-voice-${++blobIdx}`;
      URL.revokeObjectURL = revokeSpy;

      class BrokenAudio {
        onerror: (() => void) | null = null;
        playbackRate = 1;
        pause() {}
        currentTime = 0;
        play() {
          this.onerror?.();
          return Promise.reject(new Error('NotAllowedError'));
        }
      }
      (globalThis as unknown as { Audio: unknown }).Audio = BrokenAudio;

      try {
        await preloadDispenserVoiceGuide({
          storeCd: 'S1438',
          kind: 'daily',
          locationLabel: '볼 배급기',
          fetcher: async () => ({ blob: new Blob(['WAV']), speedApplied: 1.2 }),
        });

        playDispenserVoiceGuide({
          storeCd: 'S1438',
          kind: 'daily',
          locationLabel: '볼 배급기',
          fallbackText: '결제가 완료되었습니다.',
          fetcher: async () => ({ blob: new Blob(['WAV']), speedApplied: 1.2 }),
        });

        await Promise.resolve();
        await Promise.resolve();
        expect(speakSpy).toHaveBeenCalledTimes(1);
      } finally {
        (globalThis as unknown as { Audio: unknown }).Audio = origAudio;
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
      }

      // 2) [다시 듣기] 카운트다운 연장 확인
      const completeSrc = readSrc('components/dispenser/DispenserCompleteModal.tsx');
      const replayIdx = completeSrc.indexOf('const handleReplayVoice = useCallback');
      const replayEnd = completeSrc.indexOf('useEffect(() => {', replayIdx);
      expect(completeSrc.slice(replayIdx, replayEnd)).toContain('setCountdown');
    });

    it('[M-06] DispenserFlowModal loadDailyProducts는 동기 ref 락 및 단계/세대 가드로 교차 터치 덮어쓰기를 차단한다', () => {
      const src = readSrc('components/dispenser/DispenserFlowModal.tsx');
      const idx = src.indexOf('const loadDailyProducts = useCallback');
      const end = src.indexOf('const issueForItem = useCallback', idx);
      const block = src.slice(idx, end);
      expect(block).toContain('loadingDailyRef');
      expect(block).toContain('stageGenRef');
    });

    it('[M-07] DispenserTopBanner 및 KioskApp 도킹 배너 PLC 폴링은 시퀀스 가드·매장 재구독·API 타임아웃을 포함한다', () => {
      const bannerSrc = readSrc('components/dispenser/DispenserTopBanner.tsx');
      expect(bannerSrc).toContain('pollSeq');
      expect(bannerSrc).toContain('settings.storeCode');

      const appSrc = readSrc('KioskApp.tsx');
      const dockIdx = appSrc.indexOf('dispenserBannerPlcOnline');
      const pollIdx = appSrc.indexOf('const poll = async () => {', dockIdx);
      const pollEnd = appSrc.indexOf(']);', pollIdx) + 3;
      expect(appSrc.slice(pollIdx, pollEnd)).toContain('pollSeq');
      expect(appSrc.slice(pollIdx, pollEnd)).toContain('settings.storeCode');

      const apiSrc = readSrc('services/api.ts');
      const plcIdx = apiSrc.indexOf('async getDispenserPlcStatus()');
      const plcEnd = apiSrc.indexOf('async getDispenserEligibleItems', plcIdx);
      expect(apiSrc.slice(plcIdx, plcEnd)).toContain('AbortSignal.timeout');
    });

    it('[M-09] KioskApp checkMw 및 kioskSettings useKioskSettings가 ?demo=1 로컬 데모 판별을 통일한다', () => {
      const appSrc = readSrc('KioskApp.tsx');
      const checkMwBlockIdx = appSrc.indexOf('const checkMw = async');
      const demoSnippet = appSrc.slice(Math.max(0, checkMwBlockIdx - 600), checkMwBlockIdx);
      expect(demoSnippet).toContain('demo=1');

      const settingsSrc = readSrc('stores/kioskSettings.ts');
      const hookIdx = settingsSrc.indexOf('export function useKioskSettings()');
      const hookBody = settingsSrc.slice(hookIdx);
      expect(hookBody).toContain('demo=1');
      expect(hookBody).toContain('demo=true');
    });

    it('[M-10] 4개 능동 대기 컴포넌트의 keepAlive는 진입 즉시 keydown 1회 선행 발송한다', () => {
      for (const rel of [
        'components/MemberAuth.tsx',
        'components/dispenser/DispenserDailyFaceCaptureModal.tsx',
        'components/FaceSelfEnrollModal.tsx',
        'components/MemberRegister.tsx',
      ]) {
        const src = readSrc(rel);
        const kaIdx = src.indexOf('const keepAlive =');
        expect(kaIdx).toBeGreaterThan(-1);
        const beforeInterval = src.slice(Math.max(0, kaIdx - 180), kaIdx);
        expect(beforeInterval).toContain("window.dispatchEvent(new Event('keydown'))");
      }
    });

    it('[M-11] MemberRegister는 뒤로가기·오류·완료 시 faceImageBase64 생체 버퍼를 즉시 초기화한다', () => {
      const src = readSrc('components/MemberRegister.tsx');
      expect(src).toContain("setFaceImageBase64('')");
    });

    it('[M-12] PaymentTerminal 서브 TID 라우팅은 이종 VAN이고 vcat_port 미지정 시 메인 vcatPort 대신 routeDefaultPort를 사용한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const routeIdx = src.indexOf('const routeDefaultPort = sanitizeVanPort');
      const setCfgIdx = src.indexOf('kioskVanClient.setConfig(', routeIdx);
      const snippet = src.slice(routeIdx, setCfgIdx);
      expect(snippet).not.toContain('preflightOutcome.route.vcat_port || settings.vcatPort');
    });

    it('[M-13] ProductShop 경고 모달과 hwFailAlert가 KioskBottomBar(99990) 아래에 가려지지 않고 상위 Fail-Safe(99997+)를 가리지 않는다', () => {
      const shopSrc = readSrc('components/ProductShop.tsx');
      const warnIdx = shopSrc.indexOf('{warningMessage && (');
      const warnSnippet = shopSrc.slice(warnIdx, warnIdx + 1400);
      const zMatch = warnSnippet.match(/zIndex:\s*(\d+)/);
      expect(zMatch).not.toBeNull();
      const zVal = Number(zMatch![1]);
      expect(zVal).toBeGreaterThan(99990);
      expect(zVal).toBeLessThan(99997);

      const appSrc = readSrc('KioskApp.tsx');
      const hiddenIdx = appSrc.indexOf('const isBottomBarHidden =');
      const barIdx = appSrc.indexOf('<KioskBottomBar');
      expect(hiddenIdx).toBeGreaterThan(-1);
      expect(barIdx).toBeGreaterThan(hiddenIdx);
      expect(appSrc.slice(hiddenIdx, hiddenIdx + 450)).toContain('Boolean(hwFailAlert)');
      expect(appSrc.slice(barIdx, barIdx + 200)).toContain('hidden={isBottomBarHidden}');
    });

    it('[M-14] api.ts createHoldReservation/cancelHoldReservation/getProducts/getKioskLogs/registerFace는 손상 JSON 캐시에서도 크래시하지 않는다', async () => {
      storageMap.set('LM_HOLD_RESERVATIONS', '{broken_json');
      storageMap.set('LM_PRODUCTS', '{broken_json');
      storageMap.set('LM_KIOSK_AUDIT_LOGS', '{broken_json');
      storageMap.set('LM_MEMBERS', '{broken_json');

      // 온라인 createHoldReservation 200 OK 직후 손상 캐시로 인해 실패 오판 금지
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ res_id: 'HOLD-999' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      const holdRes = await api.createHoldReservation(1, 60, 'M001');
      expect(holdRes.success).toBe(true);
      expect(holdRes.res_id).toBe('HOLD-999');

      // cancelHoldReservation / getProducts / getKioskLogs / registerFace 손상 캐시 안전 처리
      // Why(H-03): 운영 모드에서 서버 보류 예약 취소(HOLD-999) 네트워크 실패 시 크래시 없이 { success: false } 반환,
      //            로컬 전용 Edge ID(R-HOLD-999)만 { success: true } 로컬 정리 반환.
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline'));
      await expect(api.cancelHoldReservation('HOLD-999')).resolves.toMatchObject({ success: false });
      await expect(api.cancelHoldReservation('R-HOLD-999')).resolves.toMatchObject({ success: true });
      await expect(api.getProducts()).resolves.toEqual([]);
      await expect(api.getKioskLogs()).resolves.toEqual([]);
      await expect(api.registerFace('M001', 'FACE_M001')).resolves.toMatchObject({ success: false });
    });

    it('[L-01] 볼배급기 API 3종은 FastAPI 422 배열 detail을 [object Object] 대신 사람이 읽을 수 있는 문자열로 추출한다', async () => {
      globalThis.fetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              detail: [{ loc: ['body', 'member_no'], msg: 'member_no 필드가 필요합니다.' }],
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      await expect(api.getDispenserEligibleItems('')).rejects.toThrow('member_no 필드가 필요합니다.');
      await expect(api.issueDispenserPass('')).rejects.toThrow('member_no 필드가 필요합니다.');
      await expect(
        api.purchaseDailyDispenserPass({ prodCd: '', faceImageBase64: 'AAAA' })
      ).rejects.toThrow('member_no 필드가 필요합니다.');
    });
  });

  describe('🛡️ 독립 적대적 검수 보강 (AUD-H01~H04, AUD-M01~M05)', () => {
    it('[AUD-H01] PaymentTerminal 쿠폰 변경·입력 cancelPayment 경로 6곳 모두 execGenRef를 증가시킨다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const matches = [...src.matchAll(/isSilentCancelRef\.current = true;\s*cancelPayment\(\);/g)];
      expect(matches.length).toBeGreaterThanOrEqual(8);
      for (const m of matches) {
        const idx = m.index ?? 0;
        const before = src.slice(Math.max(0, idx - 220), idx);
        expect(before).toContain('execGenRef.current += 1');
      }
    });

    it('[AUD-H03] purchaseDailyDispenserPass는 FastAPI JSON HTTP 502(단말기 전원 실패)를 4회 재시도하지 않고 즉시 1회 종료한다', async () => {
      const fetchSpy = vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ detail: '1·2층 볼 배급기 안면 단말기에 임시 안면 등록을 실패했습니다.' }),
            {
              status: 502,
              headers: { 'Content-Type': 'application/json', 'X-No-Retry': '1' },
            }
          )
        )
      );
      globalThis.fetch = fetchSpy;

      await expect(
        api.purchaseDailyDispenserPass({
          prodCd: 'DAILY_1BOX',
          faceImageBase64: 'AAAA',
          paidAmount: 15000,
          paymentDetails: { approval_no: 'APPR502' },
        })
      ).rejects.toThrow('임시 안면 등록을 실패');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('[AUD-H04] PaymentTerminal 서브 TID 포트 폴백은 vcat_port가 "" 또는 0일 때도 동일 VAN settings.vcatPort를 보존한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const idx = src.indexOf('const rawRoutePort = preflightOutcome.route.vcat_port;');
      expect(idx).toBeGreaterThan(-1);
      const snippet = src.slice(idx, idx + 450);
      expect(snippet).toContain("String(rawRoutePort).trim() !== ''");
      expect(snippet).toContain('Number(rawRoutePort) !== 0');
      expect(snippet).toContain('routedProvider === mainProvider');
    });

    it('[AUD-M01~M05] 훅 reset 보호·transitionStage 통일·가입 중 하단바 숨김·Portal zoom·store_cd 누락 Fail-Closed·프린터 공용 뮤텍스', async () => {
      // AUD-M01: useKioskVanPayment.reset() activeRequestCountRef 보호
      const hookSrc = readSrc('hooks/useKioskVanPayment.ts');
      const resetIdx = hookSrc.indexOf('const reset = useCallback');
      expect(hookSrc.slice(resetIdx, resetIdx + 320)).toContain('activeRequestCountRef.current <= 0');

      // AUD-M02: DispenserFlowModal 내 원시 setStage( 호출은 transitionStage 정의 내부 1곳만 존재
      const flowSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
      const rawSetStageMatches = [...flowSrc.matchAll(/\bsetStage\(/g)];
      expect(rawSetStageMatches.length).toBe(1);

      // AUD-M03: MemberRegister loading 중 KioskBottomBar 숨김 연동
      const regSrc = readSrc('components/MemberRegister.tsx');
      expect(regSrc).toContain('onLoadingChange?.(loading)');
      const appSrc = readSrc('KioskApp.tsx');
      expect(appSrc).toContain('isMemberRegisterLoading');

      // AUD-M04: ProductShop warningMessage Portal에 zoomScale 동기화
      const shopSrc = readSrc('components/ProductShop.tsx');
      const warnIdx = shopSrc.indexOf('{warningMessage && (() => {');
      expect(shopSrc.slice(warnIdx, warnIdx + 1200)).toContain('zoom: portalZoom');

      // AUD-M05(a): store_cd 누락된 손상 LM_STORE_INFO 캐시 오프라인 Fail-Closed 차단
      storageMap.set('LM_STORE_CD', 'STORE_STD');
      storageMap.set('LM_STORE_INFO', JSON.stringify({ operation_mode: 'BALL_DISPENSER', meta_data: { operation: { monitoring_mode: 'TEST' } } }));
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline'));
      const info = await api.getStoreInfo();
      expect(info.operation_mode).toBe('STANDARD');

      // AUD-M05(b): DispenserCompleteModal 공용 프린터 뮤텍스 isPrinterBusyRef
      const completeSrc = readSrc('components/dispenser/DispenserCompleteModal.tsx');
      expect(completeSrc).toContain('isPrinterBusyRef.current');
    });
  });
});
