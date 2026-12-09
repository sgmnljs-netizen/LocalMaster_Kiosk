/**
 * 🎯 [front_bug_hunter /프론트헌터 키오스크결제] 23건 확정 결함 회귀 방지 TDD 스위트
 * - BLOCKER 4건 (B-01 ~ B-04)
 * - HIGH 8건 (H-01 ~ H-08)
 * - MEDIUM 9건 (M-01 ~ M-09)
 * - LOW 2건 (L-01 ~ L-02)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

// Node 환경 localStorage / window 기본 폴리필
const storageMap = new Map<string, string>();
let throwOnSetKeys = new Set<string>();
let throwOnGetKeys = new Set<string>();

function installMockStorage() {
  const mockLocalStorage = {
    getItem: (k: string) => {
      if (throwOnGetKeys.has(k) || throwOnGetKeys.has('*')) {
        throw new DOMException('SecurityError: storage blocked', 'SecurityError');
      }
      return storageMap.has(k) ? storageMap.get(k)! : null;
    },
    setItem: (k: string, v: string) => {
      if (throwOnSetKeys.has(k) || throwOnSetKeys.has('*')) {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError');
      }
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
  if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
    const listeners = new Map<string, Set<EventListener>>();
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: mockLocalStorage,
      location: { search: '', pathname: '/', hostname: 'localhost' },
      navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', webdriver: false },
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
  } else {
    ((globalThis as unknown as { window: Record<string, unknown> }).window).localStorage = mockLocalStorage;
  }
}

installMockStorage();

import { api } from '../services/api';
import { computeKioskDiscountBreakdown } from '../components/PaymentTerminal';
import { PaymentOutboxManager, PAYMENT_RESILIENCE_CONFIG } from '../services/paymentResilience';
import { KioskVanClient, sanitizeVcatPort, kioskVanClient, VanAdapterFactory } from '../services/van/van_client';
import { executeKioskAutoReversal } from '../services/van/kioskPaymentReversal';
import { getIsMockVan, normalizeApprovalDtToIso } from '../services/van/adapters/BaseVanAdapter';
import { saveKioskSettings } from '../stores/kioskSettings';

const SRC_ROOT = path.resolve(__dirname, '..');
const readSrc = (relPath: string) => fs.readFileSync(path.join(SRC_ROOT, relPath), 'utf-8');

describe('🎯 [프론트헌터] 키오스크 결제 23건 확정 결함 재현 & 회귀 가드', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    storageMap.clear();
    throwOnSetKeys = new Set();
    throwOnGetKeys = new Set();
    installMockStorage();
    VanAdapterFactory.clearInstances();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    throwOnSetKeys = new Set();
    throwOnGetKeys = new Set();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 🔴 BLOCKER (B-01 ~ B-04)
  // =========================================================================
  describe('🔴 BLOCKER (4건)', () => {
    it('[B-01 / AUD-B01] KioskApp: handlePaymentCancel이 companionTargets를 초기화하고, handlePaymentCompleted 5대 분기가 상호 배타적 else-if 체인으로 Fall-Through를 차단하면서 말미 공통 클린업(loadBays/currentHoldResId)을 실행한다', () => {
      const src = readSrc('KioskApp.tsx');
      const cancelStart = src.indexOf('const handlePaymentCancel = async () => {');
      const cancelEnd = src.indexOf('const handleGoHome = () => {', cancelStart);
      expect(cancelStart).toBeGreaterThan(-1);
      expect(cancelEnd).toBeGreaterThan(cancelStart);
      const cancelBody = src.slice(cancelStart, cancelEnd);
      expect(cancelBody).toContain('setCompanionTargets([])');

      const completedStart = src.indexOf('const handlePaymentCompleted = async');
      const completedEnd = src.indexOf('isAllocatingRef.current = false;', completedStart);
      expect(completedStart).toBeGreaterThan(-1);
      expect(completedEnd).toBeGreaterThan(completedStart);
      const completedBody = src.slice(completedStart, completedEnd);

      // 상호 배타적 else if 체인 확인 (ALLOCATE_DAILY 후 companionTargets Fall-Through 원천 차단)
      expect(completedBody).toContain('} else if (companionTargets.length > 0) {');
      expect(completedBody).toContain('} else if (purpose === \'EXTEND_LOCKER\' && selectedLockerNo && selectedProduct && authMember) {');
      // 말미 공통 클린업(loadBays + currentHoldResId 초기화 + companionTargets 초기화) 도달 가능 확인
      const cleanupIdx = completedBody.indexOf('await loadBays();');
      expect(cleanupIdx).toBeGreaterThan(-1);
      expect(completedBody.slice(cleanupIdx - 400, cleanupIdx + 150)).toContain('setCurrentHoldResId(null)');
      expect(completedBody.slice(cleanupIdx - 400, cleanupIdx + 150)).toContain('setCompanionTargets([])');
    });

    it('[B-02] Par3Allocation: bookPar3Course 대기 중 isBusy(loading)·돌아가기 비활성·언마운트 마운트 가드 및 HOLD 롤백을 보장한다', () => {
      const src = readSrc('components/Par3Allocation.tsx');
      expect(src).toContain('isMountedRef');
      // onVanBusyChange 가 loading 상태도 포함해야 함
      const busyEffectStart = src.indexOf('const isBusy =');
      const busyEffectEnd = src.indexOf('onVanBusyChange?.(isBusy);', busyEffectStart);
      expect(busyEffectStart).toBeGreaterThan(-1);
      expect(src.slice(busyEffectStart, busyEffectEnd)).toContain('loading');

      // bookPar3Course 응답 후 언마운트 시 HOLD 즉시 취소 + VAN 미기동
      const confirmStart = src.indexOf('const handleConfirmBooking = async () => {');
      const confirmEnd = src.indexOf('const runRealCardPayment = async', confirmStart);
      const confirmBody = src.slice(confirmStart, confirmEnd);
      expect(confirmBody).toContain('!isMountedRef.current');
      expect(confirmBody).toContain('cancelHoldReservation(res.res_id)');

      // 상단 돌아가기 버튼 disabled 가드
      const backBtnIdx = src.indexOf('돌아가기');
      const backBtnSlice = src.slice(Math.max(0, backBtnIdx - 900), backBtnIdx);
      expect(backBtnSlice).toContain('disabled={loading');
    });

    it('[B-03] PaymentTerminal: startPayment 완료 직후 execGenRef/isMountedRef 세대 검증을 수행하고 취소·언마운트 지연 승인은 자동 망취소한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const startPayCallIdx = src.indexOf('const res = await startPayment({');
      const nextStepIdx = src.indexOf("setPayStep('PROCESSING');", startPayCallIdx);
      expect(startPayCallIdx).toBeGreaterThan(-1);
      expect(nextStepIdx).toBeGreaterThan(startPayCallIdx);
      const postStartSlice = src.slice(startPayCallIdx, nextStepIdx);
      expect(postStartSlice).toContain('isMountedRef.current');
      expect(postStartSlice).toContain('execGenRef.current !== currentExecGen');
      expect(postStartSlice).toContain('executeKioskAutoReversal');
    });

    it('[B-04] api.ts: DB 커밋 200 OK 직후 localStorage QuotaExceededError/손상 JSON이 발생해도 purchaseProduct·purchaseCart·extendLocker·writeKioskLog가 실패/throw하지 않고 LM_SALES 상한을 유지한다', async () => {
      storageMap.set('LM_KIOSK_BASE_URL', 'http://127.0.0.1:8000/api');
      storageMap.set('LM_LOCKERS', '{broken-json');
      storageMap.set('LM_KIOSK_AUDIT_LOGS', '{broken-json');

      // 1) purchaseProduct: 백엔드 200 OK 후 LM_SALES QuotaExceededError 발생해도 success: true 유지
      throwOnSetKeys = new Set(['LM_SALES', 'LM_MEMBERS', 'LM_KIOSK_AUDIT_LOGS']);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, sale_id: 'SALE_1', message: '구매 완료' }),
      }) as unknown as typeof fetch;

      const prodRes = await api.purchaseProduct('M001', 'P_RETAIL_1', 5000, '12345678', 'TR001');
      expect(prodRes.success).toBe(true);

      // 2) purchaseCart: 백엔드 200 OK 후 LM_SALES QuotaExceededError 발생해도 success: true 유지
      const cartRes = await api.purchaseCart(
        'GUEST',
        [
          {
            prodCd: 'P_R1',
            quantity: 2,
            product: { prod_cd: 'P_R1', prod_nm: '생수', standard_price: 2000, logic_type: 'RETAIL' } as any,
          },
        ],
        4000,
        '23456789',
        'TR002'
      );
      expect(cartRes.success).toBe(true);

      // 3) extendLocker: 웹훅 200 OK 후 LM_LOCKERS 손상 JSON이어도 throw 없이 success: true 유지
      const lockerRes = await api.extendLocker(101, 30, 30000, 'RES_LCK_1');
      expect(lockerRes.success).toBe(true);

      // 4) writeKioskLog: 손상 JSON + QuotaExceededError 시에도 절대 throw하지 않음
      await expect(api.writeKioskLog('PRODUCT_PURCHASE', '테스트 완료', 'M001')).resolves.toBeUndefined();

      // 5) 정상 저장 환경에서 LM_SALES 무한 누적 상한(<= 200건) 확인
      throwOnSetKeys = new Set();
      storageMap.set(
        'LM_SALES',
        JSON.stringify(Array.from({ length: 250 }, (_, i) => ({ sale_id: `OLD_${i}` })))
      );
      await api.purchaseProduct('GUEST', 'P_RETAIL_2', 3000, '34567890', 'TR003');
      const savedSales = JSON.parse(storageMap.get('LM_SALES') || '[]') as unknown[];
      expect(savedSales.length).toBeLessThanOrEqual(200);
    });
  });

  // =========================================================================
  // 🟠 HIGH (H-01 ~ H-08)
  // =========================================================================
  describe('🟠 HIGH (8건)', () => {
    it('[H-01 / AUD-M01] KioskApp & api.ts: 감사 로그(writeKioskLog)에 회원 실명·휴대폰 원문(PII)을 평문으로 기록하지 않고 마스킹한다', () => {
      const kioskSrc = readSrc('KioskApp.tsx');
      const apiSrc = readSrc('services/api.ts');
      expect(kioskSrc).not.toContain('${member.member_name} 회원 인증 성공 (${member.hp}');
      expect(kioskSrc).not.toContain('즉석 회원가입 성공 (${member.member_name}, ${member.hp})');
      expect(kioskSrc).not.toContain('${authMember.member_name} 회원 세션 정상 종료');
      expect(apiSrc).not.toContain('신규 회원 등록 성공 (백엔드): ${cleanName} (${hp})');
      expect(apiSrc).not.toContain('신규 회원 등록 성공 (EdgeDB): ${cleanName} (${hp})');
      expect(apiSrc).not.toContain('안면 정보 단말기 동기화 성공: ${memberName}');
      expect(apiSrc).not.toContain('안면 단말기 등록 실패: ${memberName}');
    });

    it('[H-02] KioskApp: handleLockerPaymentTriggered와 onAllocateNow가 authSessionGenRef 세대 검증 후 화면 전환한다', () => {
      const src = readSrc('KioskApp.tsx');
      const lockerStart = src.indexOf('const handleLockerPaymentTriggered = async');
      const lockerEnd = src.indexOf('const executeAutoReversal = async', lockerStart);
      const lockerBody = src.slice(lockerStart, lockerEnd);
      expect(lockerBody).toContain('authSessionGenRef.current');
      expect(lockerBody).toContain('cancelHoldReservation');

      const allocNowStart = src.indexOf('onAllocateNow={');
      const allocNowEnd = src.indexOf('onClose={() => {', allocNowStart);
      const allocNowBody = src.slice(allocNowStart, allocNowEnd);
      expect(allocNowBody).toContain('authSessionGenRef.current');
    });

    it('[H-03] 서브가맹점(NICE:8088) 승인 건을 메인(KCP:9099) 원복 후 executeKioskAutoReversal 호출해도 원거래 provider/vcatPort로 망취소되고 DispenserFlowModal이 vatYn·사업자·상품메타를 전달한다', async () => {
      // 메인 설정은 KCP:9099로 원복된 상태 시뮬레이션
      kioskVanClient.setConfig({
        provider: 'KCP',
        vcatPort: 9099,
        terminalId: 'MAIN_TID',
        isMock: false,
      });

      const fetchedUrls: string[] = [];
      let capturedTaxAmt: unknown = undefined;
      globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        fetchedUrls.push(String(url));
        if (init?.body) {
          const parsed = JSON.parse(String(init.body));
          capturedTaxAmt = parsed.TAX_AMOUNT ?? parsed.vat;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ RESPONSE_CODE: '0000', res_cd: '0000', AUTH_NO: 'C8765432' }),
        };
      }) as unknown as typeof fetch;

      const rev = await executeKioskAutoReversal({
        cardApproval: {
          success: true,
          auth_code: '87654321',
          approved_at: '2026-12-09T11:00:00+09:00',
          card_no_masked: '9410-****-****-1234',
          issuer_name: '신한카드',
          acquirer_name: '신한카드',
          terminal_id: 'SUB_NICE_TID',
          amount: 15000,
          installment_months: 0,
          van_provider: 'NICE',
          vcat_port: 8088,
        },
        payAmount: 15000,
        reason: '볼배급 등록 실패',
        isTaxFree: true,
        vat: 0,
        prodCd: 'DISP_TAX_FREE',
      });

      expect(rev.success).toBe(true);
      // 반드시 서브가맹점 NICE:8088 엔드포인트로 취소 요청되어야 함 (KCP:9099 오라우팅 차단)
      expect(fetchedUrls.some((u) => u.includes(':8088/nice/request'))).toBe(true);
      expect(capturedTaxAmt).toBe(0);
      // 망취소 실행 중·종료 후에도 전역 싱글톤 설정(KCP:9099)은 단 1회도 변이되지 않아야 함 (AUD-H02 ABA 원천 차단)
      expect(kioskVanClient.getConfig().provider).toBe('KCP');
      expect(kioskVanClient.getConfig().vcatPort).toBe(9099);

      // Par3Allocation.rollbackVanApprovalIfNeeded가 executeKioskAutoReversal로 통합되었는지 확인
      const par3Src = readSrc('components/Par3Allocation.tsx');
      expect(par3Src).toContain('executeKioskAutoReversal({');

      // DispenserFlowModal이 PaymentTerminal에 vatYn·사업자 라우팅 props 전달 및 망취소 오버라이드 전달 확인
      const dispenserSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
      const ptStart = dispenserSrc.indexOf('<PaymentTerminal');
      const ptEnd = dispenserSrc.indexOf('/>', ptStart);
      const ptProps = dispenserSrc.slice(ptStart, ptEnd);
      expect(ptProps).toContain('vatYn=');
      expect(ptProps).toContain('businessUnitType=');
      expect(ptProps).toContain('businessMerchantId=');
      expect(ptProps).toContain('proId=');

      const revCallIdx = dispenserSrc.indexOf('await onExecuteAutoReversal(');
      const revCallSlice = dispenserSrc.slice(revCallIdx, revCallIdx + 350);
      expect(revCallSlice).toContain('vatYn');
      expect(revCallSlice).toContain('prodCd');
    });

    it('[H-04] KioskApp: ProductShop [다른 회원으로 변경] 시 clearSelectedProduct: true로 장바구니(selectedCartItems)를 초기화한다', () => {
      const src = readSrc('KioskApp.tsx');
      expect(src).not.toContain("handleReauthenticate({ returnStep: 'PRODUCT_SHOP' })");
      expect(src).toContain("handleReauthenticate({ returnStep: 'PRODUCT_SHOP', clearSelectedProduct: true })");
    });

    it('[H-05] PaymentTerminal: 정률 쿠폰 benefit_type="PERCENT" 및 소문자 "rate"도 백엔드와 동일하게 정률(%) 할인으로 계산한다', () => {
      const resPercent = computeKioskDiscountBreakdown({
        amount: 50000,
        appliedCoupon: {
          coupon_no: 'CPN-P10',
          coupon_nm: '10% 할인',
          benefit_type: 'PERCENT',
          benefit_val: 10,
        } as any,
      });
      expect(resPercent.couponDiscountAmt).toBe(5000);
      expect(resPercent.targetPayAmt).toBe(45000);

      const resLowerRate = computeKioskDiscountBreakdown({
        amount: 50000,
        appliedCoupon: {
          coupon_no: 'CPN-R10',
          coupon_nm: '10% 할인',
          benefit_type: 'rate',
          benefit_val: 10,
        } as any,
      });
      expect(resLowerRate.couponDiscountAmt).toBe(5000);
      expect(resLowerRate.targetPayAmt).toBe(45000);
    });

    it('[H-06] PaymentTerminal: 2단계(isReadyToPay) 및 승인 처리(isProcessing) 중 바코드 스캐너 쿠폰 스캔을 비활성·차단한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const scanStart = src.indexOf('useHardwareScanner({');
      const scanEnd = src.indexOf('});', scanStart);
      const scanBlock = src.slice(scanStart, scanEnd);
      expect(scanBlock).toContain('!isReadyToPay');
      expect(scanBlock).toContain('!isProcessing');
    });

    it('[H-07] PaymentTerminal & KioskApp: 세로 오버플로우 시 상단 클리핑 방지(justifyContent: flex-start) 및 PAYMENT 하단 패딩 확보', () => {
      const ptSrc = readSrc('components/PaymentTerminal.tsx');
      const rootStart = ptSrc.indexOf('  return (\n    <div');
      expect(rootStart).toBeGreaterThan(-1);
      const rootSlice = ptSrc.slice(rootStart, rootStart + 700);
      expect(rootSlice).toContain("justifyContent: 'flex-start'");
      expect(rootSlice).not.toContain("justifyContent: 'center'");

      const kioskSrc = readSrc('KioskApp.tsx');
      const padStart = kioskSrc.indexOf('className="kiosk-terminal-area-luxury"');
      const padSlice = kioskSrc.slice(padStart, padStart + 500);
      expect(padSlice).not.toContain("step === 'MAIN_DASHBOARD' || step === 'PAYMENT'");
    });

    it('[H-08] ProductShop & KioskApp: 비회원(GUEST) 및 성별 미등록 회원이 성별 전용(target_gender=M/F) 상품 선택 시 Fail-Closed 차단한다', async () => {
      const eligMod = await import('../utils/kioskPurchaseEligibility');
      const evalGender = (eligMod as Record<string, unknown>).evaluateKioskGenderEligibility as
        | ((prod: Record<string, unknown>, opts: { isAuthenticated: boolean; memberGender?: string | null }) => {
            allowed: boolean;
            reason?: string;
          })
        | undefined;
      expect(typeof evalGender).toBe('function');

      const femaleProd = { prod_cd: 'P_F', prod_nm: '여성 전용 일일권', target_gender: 'F', logic_type: 'DAILY' };
      // 1. 비회원 -> AUTH_REQUIRED 차단
      const guestRes = evalGender!(femaleProd, { isAuthenticated: false, memberGender: undefined });
      expect(guestRes.allowed).toBe(false);
      expect(guestRes.reason).toBe('AUTH_REQUIRED');

      // 2. 성별 미등록 회원 -> GENDER_MISSING 차단
      const missingRes = evalGender!(femaleProd, { isAuthenticated: true, memberGender: '' });
      expect(missingRes.allowed).toBe(false);
      expect(missingRes.reason).toBe('GENDER_MISSING');

      // 3. 성별 불일치 회원 -> GENDER_MISMATCH 차단
      const mismatchRes = evalGender!(femaleProd, { isAuthenticated: true, memberGender: 'M' });
      expect(mismatchRes.allowed).toBe(false);
      expect(mismatchRes.reason).toBe('GENDER_MISMATCH');

      // 4. 성별 일치 회원 -> 허용
      const okRes = evalGender!(femaleProd, { isAuthenticated: true, memberGender: 'FEMALE' });
      expect(okRes.allowed).toBe(true);

      // ProductShop과 KioskApp이 실제로 evaluateKioskGenderEligibility를 사용하는지 확인
      expect(readSrc('components/ProductShop.tsx')).toContain('evaluateKioskGenderEligibility');
      const kioskSrc = readSrc('KioskApp.tsx');
      expect(kioskSrc).toContain('evaluateKioskGenderEligibility');
      // [AUD-H03] ALLOCATE_DAILY handleGoBack 복귀 시에도 성별 제한 재검증 수행 확인
      const goBackStart = kioskSrc.indexOf("if (purpose === 'ALLOCATE_DAILY' && (selectedBayNo ?? selectedBayNoRef.current) !== null)");
      const goBackSlice = kioskSrc.slice(goBackStart, goBackStart + 650);
      expect(goBackSlice).toContain('evaluateKioskGenderEligibility(selectedProduct');
    });
  });

  // =========================================================================
  // 🟡 MEDIUM (M-01 ~ M-09)
  // =========================================================================
  describe('🟡 MEDIUM (9건)', () => {
    it('[M-01] PaymentTerminal: 실물 VCAT REQUESTING 단계에서도 카드 삽입 안내와 남은 시간 카운트다운이 함께 표시된다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const reqStart = src.indexOf("{vanState === 'REQUESTING' ? (");
      const reqElse = src.indexOf(') : (', reqStart);
      expect(reqStart).toBeGreaterThan(-1);
      const reqBlock = src.slice(reqStart, reqElse);
      expect(reqBlock).toContain('remainingSeconds');
      expect(reqBlock).toContain('카드를');
    });

    it('[M-02] KioskApp: 무조작 경고 모달(inactivity-warning-modal)의 zIndex가 closingPromptModal(100000)보다 높다', () => {
      const src = readSrc('KioskApp.tsx');
      const warnIdx = src.indexOf('data-testid="inactivity-warning-modal"');
      const warnSlice = src.slice(warnIdx, warnIdx + 400);
      const m = warnSlice.match(/zIndex:\s*(\d+)/);
      expect(m).not.toBeNull();
      expect(Number(m![1])).toBeGreaterThan(100000);
    });

    it('[M-03] PaymentTerminal: 프리플라이트 대기 및 카드 승인 후 2PC 커밋 구간에서 isVanBusy가 유지된다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const busyIdx = src.indexOf("const busy = vanState === 'WAITING_CARD'");
      expect(busyIdx).toBeGreaterThan(-1);
      const busyLine = src.slice(busyIdx, busyIdx + 160);
      expect(busyLine).toContain('isPreflightPending');
    });

    it('[M-04] PaymentTerminal: memberNo 변경 시 기존 appliedCoupon·usedPoints·couponCode·couponError를 초기화하고 쿠폰 조회 실패를 안내한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const effectStart = src.indexOf('// 회원 인증 시 보유 할인쿠폰 목록 실시간 로드');
      const effectEnd = src.indexOf('}, [memberNo]);', effectStart);
      const effectBody = src.slice(effectStart, effectEnd);
      expect(effectBody).toContain('setAppliedCoupon(null)');
      expect(effectBody).toContain('setUsedPoints(0)');
      expect(effectBody).toContain('setCouponCode(\'\')');
      expect(effectBody).toContain('setCouponError(');
    });

    it('[M-05] PaymentTerminal: handleExecutePayment 시작 시 잔류 isSilentCancelRef를 false로 초기화한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const execStart = src.indexOf('const handleExecutePayment = useCallback(');
      const execPrefix = src.slice(execStart, execStart + 420);
      expect(execPrefix).toContain('isSilentCancelRef.current = false');
    });

    it('[M-06 / AUD-H01] PaymentTerminal: PRINT_RECEIPT [이용 완료 (메인으로)] 버튼이 파괴적 onCancel() 대신 onCompleteExit로 안전 탈출한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const btnIdx = src.indexOf('이용 완료 (메인으로)');
      const btnSlice = src.slice(Math.max(0, btnIdx - 1300), btnIdx);
      expect(btnSlice).toContain('hasCompletedRef.current');
      expect(btnSlice).toContain('onCompleteExit');
      expect(btnSlice).not.toContain('onCancel()');
    });

    it('[M-07 / AUD-B02] api.ts & normalizeApprovalDtToIso: FastAPI 422 배열 detail 추출 및 비ISO 승인일시(12/14자리·점/슬래시·8자리) ISO-8601 KST 안전 정규화', async () => {
      // 0) normalizeApprovalDtToIso 경계 검증 (Pydantic v2 1978/2612년 오파싱 및 422 원천 차단)
      expect(normalizeApprovalDtToIso('2026-12-09T11:20:00+09:00')).toBe('2026-12-09T11:20:00+09:00');
      expect(normalizeApprovalDtToIso('261209113045')).toBe('2026-12-09T11:30:45+09:00');
      expect(normalizeApprovalDtToIso('20261209113045')).toBe('2026-12-09T11:30:45+09:00');
      expect(normalizeApprovalDtToIso('2026.12.09 11:30:45')).toBe('2026-12-09T11:30:45+09:00');
      expect(normalizeApprovalDtToIso('26/12/09 11:30:45')).toBe('2026-12-09T11:30:45+09:00');
      expect(normalizeApprovalDtToIso('20261209')).toBeNull();
      expect(normalizeApprovalDtToIso('INVALID_DATE')).toBeNull();

      storageMap.set('LM_KIOSK_BASE_URL', 'http://127.0.0.1:8000/api');

      // 1) 422 배열 detail 파싱
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 422,
        json: async () => ({
          detail: [{ loc: ['body', 'items'], msg: 'List should have at most 50 items after validation', type: 'too_long' }],
        }),
      }) as unknown as typeof fetch;

      const errRes = await api.purchaseCart(
        'GUEST',
        [{ prodCd: 'P1', quantity: 1 }],
        3000,
        '11112222'
      );
      expect(errRes.success).toBe(false);
      expect(errRes.message).toContain('List should have at most 50 items after validation');

      // 2) approval_dt ISO 정규화 전송 확인 (12자리 KCP 포맷 -> ISO-8601 KST 변환)
      const capturedBodies: Array<Record<string, unknown>> = [];
      globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.body) capturedBodies.push(JSON.parse(String(init.body)));
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, sale_id: 'S_OK' }),
        };
      }) as unknown as typeof fetch;

      await api.purchaseProduct('M1', 'P1', 5000, '12345678', 'TR1', undefined, 0, {
        cardApproval: { approved_at: '261209112000' },
      });
      await api.purchaseCart('GUEST', [{ prodCd: 'P1', quantity: 1 }], 5000, '12345678', 'TR2', undefined, 0, {
        cardApproval: { approved_at: '2026.12.09 11:21:00' },
      });

      expect(capturedBodies[0]?.approval_dt).toBe('2026-12-09T11:20:00+09:00');
      expect(capturedBodies[1]?.approval_dt).toBe('2026-12-09T11:21:00+09:00');
    });

    it('[M-08] PaymentOutboxManager: STALE_WAL_MS가 재시도+망취소 최장 소요시간(~100초) 이상으로 설정되어 61초 경과 활성 WAL을 조기 DLQ 오보고/삭제하지 않는다', async () => {
      expect(PAYMENT_RESILIENCE_CONFIG.STALE_WAL_MS).toBeGreaterThanOrEqual(120_000);

      const sixtyOneSecAgo = new Date(Date.now() - 61_000).toISOString();
      storageMap.set(
        PAYMENT_RESILIENCE_CONFIG.OUTBOX_STORAGE_KEY,
        JSON.stringify([
          {
            id: 'WAL_ACTIVE_1',
            kind: 'WAL_IN_FLIGHT',
            createdAt: sixtyOneSecAgo,
            updatedAt: sixtyOneSecAgo,
            retryCount: 0,
            storeCd: 'S001',
            terminalId: 'TID1',
            authCode: '55556666',
            amount: 20000,
            payload: {},
          },
        ])
      );

      const sendDlqFn = vi.fn().mockResolvedValue(true);
      const res = await PaymentOutboxManager.flushPendingDlq(sendDlqFn);
      expect(sendDlqFn).not.toHaveBeenCalled();
      expect(res.flushed).toBe(0);
      expect(PaymentOutboxManager.getEntries()).toHaveLength(1);
    });

    it('[M-09] van_client & BaseVanAdapter & ReceiptPrinter: 엄격 포트 파싱·NICE/SMARTRO 기본포트 준수·dispose 리스너 해제·무방비 localStorage 보호', () => {
      // 1) '8088abc' 부분 파싱 차단
      expect(sanitizeVcatPort('8088abc', 9099)).toBe(9099);
      expect(sanitizeVcatPort('8088', 9099)).toBe(8088);

      // 2) NICE_VAN + 빈 포트 이벤트 시 9099가 아닌 8088로 폴백 & dispose 후 리스너 미호출
      const client = new KioskVanClient({ isMock: true });
      saveKioskSettings({ providerType: 'NICE_VAN', vcatPort: '', terminalId: 'NICE_TID' });
      expect(client.getConfig().provider).toBe('NICE');
      expect(client.getConfig().vcatPort).toBe(8088);

      client.dispose();
      saveKioskSettings({ providerType: 'SMARTRO_VAN', vcatPort: '8089', terminalId: 'SMARTRO_TID' });
      // dispose 이후에는 더 이상 설정 이벤트를 수신하지 않아야 함
      expect(client.getConfig().provider).toBe('NICE');

      // 3) BaseVanAdapter getIsMockVan: localStorage SecurityError 발생 시 throw 없이 안전 반환
      throwOnGetKeys = new Set(['VAN_MOCK']);
      expect(() => getIsMockVan(true)).not.toThrow();

      // 4) ReceiptPrinter: localStorage 직접 접근이 try/catch 헬퍼로 보호됨
      const receiptSrc = readSrc('components/ReceiptPrinter.tsx');
      expect(receiptSrc).not.toContain("receiptData.terminalId || localStorage.getItem('LM_KIOSK_TERMINAL_ID')");
    });
  });

  // =========================================================================
  // 🔵 LOW (L-01 ~ L-02)
  // =========================================================================
  describe('🔵 LOW (2건)', () => {
    it('[L-01] LockerExtend: 회원 라카 조회 useEffect에 비동기 취소(cancelled) 가드가 존재한다', () => {
      const src = readSrc('components/LockerExtend.tsx');
      const effIdx = src.indexOf('}, [memberNo, member]);');
      const effSlice = src.slice(Math.max(0, effIdx - 450), effIdx + 30);
      expect(effSlice).toContain('cancelled');
    });

    it('[L-02] Par3Allocation: 완료 영수증 폴백에서 Math.random() 난수 승인번호 합성을 제거하고 NONVAN- 태그를 사용한다', () => {
      const src = readSrc('components/Par3Allocation.tsx');
      expect(src).not.toContain('APPR_${Math.floor(');
      expect(src).toContain('NONVAN-');
    });
  });
});
