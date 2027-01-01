import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const KIOSK_SRC_ROOT = path.resolve(__dirname, '..');

function readKioskSource(relPath: string): string {
  return fs.readFileSync(path.join(KIOSK_SRC_ROOT, relPath), 'utf8');
}

describe('🛡️ Kiosk Full QA Remediation (2027-01-01) — 11 Confirmed Defect Guards', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[HIGH-01] 미취소 고아 결제 경고 확인 버튼은 onUnreversedExit/handleLogoutToHome으로 세션·장바구니를 완전 초기화하고 홈으로 복귀해야 한다', () => {
    const paymentSrc = readKioskSource('components/PaymentTerminal.tsx');
    const appSrc = readKioskSource('KioskApp.tsx');

    // 1. PaymentTerminal은 onUnreversedExit prop을 지원하고 payment-unreversed-exit-btn에서 최우선 호출해야 한다
    expect(paymentSrc).toContain('onUnreversedExit?: () => void;');
    const exitBtnStart = paymentSrc.indexOf('data-testid="payment-unreversed-exit-btn"');
    expect(exitBtnStart).toBeGreaterThan(-1);
    const exitBtnBlock = paymentSrc.slice(exitBtnStart, exitBtnStart + 450);
    expect(exitBtnBlock).toContain('onUnreversedExit');
    expect(exitBtnBlock).toContain('onUnreversedExit()');

    // 2. KioskApp은 PaymentTerminal에 onUnreversedExit={handleLogoutToHome}을 바인딩해야 한다
    expect(appSrc).toContain('onUnreversedExit={handleLogoutToHome}');

    // 3. KioskApp.handlePaymentCancel 자체도 hasUnreversedChargeLock 상태에서 장바구니/인증 유지 복귀를 차단해야 한다
    const cancelFnStart = appSrc.indexOf('const handlePaymentCancel = async () => {');
    expect(cancelFnStart).toBeGreaterThan(-1);
    const cancelFnBlock = appSrc.slice(cancelFnStart, cancelFnStart + 1800);
    expect(cancelFnBlock).toMatch(/if\s*\(\s*hasUnreversedChargeLock\s*\)/);
    expect(cancelFnBlock).toContain('handleLogoutToHome()');
  });

  it('[HIGH-02] resolvePositiveCardAmount는 cardApproval.amount의 NaN/0 값을 우회하지 않고 유효 양수 폴백 금액을 반환해야 한다', async () => {
    const { resolvePositiveCardAmount } = await import('../KioskApp');

    // cardApproval.amount가 NaN 또는 0이면 payResult.amount -> 원가 순으로 폴백
    expect(resolvePositiveCardAmount(Number.NaN, 20000, 25000)).toBe(20000);
    expect(resolvePositiveCardAmount(0, 20000, 25000)).toBe(20000);
    expect(resolvePositiveCardAmount(-500, Number.NaN, 15000)).toBe(15000);
    expect(resolvePositiveCardAmount(18000, 20000, 25000)).toBe(18000);
    expect(resolvePositiveCardAmount(Number.NaN, 0, undefined)).toBe(0);

    // KioskApp 본문의 4개 핵심 결제/망취소 경로가 ?? 직결 대신 resolvePositiveCardAmount를 사용해야 한다
    const appSrc = readKioskSource('KioskApp.tsx');
    expect(appSrc).not.toContain('payResult?.cardApproval?.amount ?? payResult?.amount ?? groupOrigAmt');
    expect(appSrc).not.toContain('payResult?.cardApproval?.amount ?? payResult?.amount ?? companionTargets');
    expect(appSrc).not.toContain('payResult?.cardApproval?.amount ??\n          payResult?.amount ??');
    expect(appSrc).not.toContain('payResult.cardApproval.amount ??\n            payResult.amount ??');
  });

  it('[HIGH-03] PaymentTerminal 지연 VAN 승인(isStaleAfterVan) 자동 망취소는 in-flight 가드 및 실패 시 재결제 차단 락을 적용해야 한다', () => {
    const paymentSrc = readKioskSource('components/PaymentTerminal.tsx');

    // 1. isLateReversalInFlightRef 및 isLateReversalPending 가드 존재
    expect(paymentSrc).toContain('isLateReversalInFlightRef');
    expect(paymentSrc).toContain('isLateReversalPending');

    // 2. isStaleAfterVan 분기에서 fire-and-forget(void executeKioskAutoReversal) 금지, runGuardedStaleAutoReversal 경유 확인
    const staleStart = paymentSrc.indexOf('if (isStaleAfterVan)');
    expect(staleStart).toBeGreaterThan(-1);
    const staleBlock = paymentSrc.slice(staleStart, staleStart + 1800);
    expect(staleBlock).not.toContain('void executeKioskAutoReversal(');
    expect(staleBlock).toContain('await executeKioskAutoReversalStaleGuarded(');
    expect(paymentSrc).toContain('await executeKioskAutoReversal(');
    expect(paymentSrc).toContain('engageUnreversedChargeLock();');
  });

  it('[HIGH-04] ShortgameWalkinKiosk는 자동 망취소 실패 후 unreversedChargeLock으로 재결제 버튼을 영구 잠금하고 홈 탈출 버튼을 제공해야 한다', () => {
    const shortgameSrc = readKioskSource('components/ShortgameWalkinKiosk.tsx');

    expect(shortgameSrc).toContain('unreversedChargeLock');
    expect(shortgameSrc).toContain('setUnreversedChargeLock(true)');
    expect(shortgameSrc).toContain('shortgame-unreversed-exit-btn');

    // handlePaidCheckout 진입 시 unreversedChargeLock 차단 확인
    const checkoutStart = shortgameSrc.indexOf('const handlePaidCheckout = async');
    expect(checkoutStart).toBeGreaterThan(-1);
    const checkoutHeader = shortgameSrc.slice(checkoutStart, checkoutStart + 400);
    expect(checkoutHeader).toContain('unreversedChargeLock');

    // 결제 CTA disabled 조건에 unreversedChargeLock 포함 확인
    expect(shortgameSrc).toMatch(/disabled=\{[^}]*unreversedChargeLock/);
  });

  it('[HIGH-05 & MED-08] localStorage가 SecurityError/QuotaExceededError를 던져도 api.ts 부팅 및 KioskApp/Shortgame 조회가 크래시하지 않아야 한다', async () => {
    const apiSrc = readKioskSource('services/api.ts');
    const appSrc = readKioskSource('KioskApp.tsx');
    const shortgameSrc = readKioskSource('components/ShortgameWalkinKiosk.tsx');

    // 1. api.ts 최상위 STORE_CODE / initializeEdgeDB / isStrictOnlineStoreRuntime / constructor / getStoreCd / getTerminalId에 비방어 localStorage 직접 호출이 없어야 한다
    const storeCodeIdx = apiSrc.indexOf('export const STORE_CODE =');
    expect(storeCodeIdx).toBeGreaterThan(-1);
    expect(apiSrc.slice(storeCodeIdx, storeCodeIdx + 260)).not.toContain('localStorage.getItem(');

    const strictIdx = apiSrc.indexOf('export const isStrictOnlineStoreRuntime');
    expect(strictIdx).toBeGreaterThan(-1);
    expect(apiSrc.slice(strictIdx, strictIdx + 300)).not.toContain('localStorage.getItem(');

    const initEdgeIdx = apiSrc.indexOf('const initializeEdgeDB = () => {');
    const initEdgeEnd = apiSrc.indexOf('initializeEdgeDB();', initEdgeIdx);
    expect(initEdgeIdx).toBeGreaterThan(-1);
    expect(initEdgeEnd).toBeGreaterThan(initEdgeIdx);
    const initEdgeBody = apiSrc.slice(initEdgeIdx, initEdgeEnd);
    expect(initEdgeBody).toContain('try {');

    const getStoreCdIdx = apiSrc.indexOf('public getStoreCd(): string {');
    expect(getStoreCdIdx).toBeGreaterThan(-1);
    expect(apiSrc.slice(getStoreCdIdx, getStoreCdIdx + 300)).not.toContain('localStorage.getItem(');

    const getTerminalIdIdx = apiSrc.indexOf('public getTerminalId(): string {');
    expect(getTerminalIdIdx).toBeGreaterThan(-1);
    expect(apiSrc.slice(getTerminalIdIdx, getTerminalIdIdx + 300)).not.toContain('localStorage.getItem(');

    // 2. KioskApp.tsx의 비방어 localStorage.getItem 제거 및 ShortgameWalkinKiosk.tsx의 try/catch 격리 확인
    expect(appSrc).not.toContain("localStorage.getItem('face_terminal_ip')");
    expect(appSrc).not.toContain("localStorage.getItem('LM_STORE_INFO')");
    const sgFaceIdx = shortgameSrc.indexOf("localStorage.getItem('face_terminal_ip')");
    expect(sgFaceIdx).toBeGreaterThan(-1);
    const sgFaceBlock = shortgameSrc.slice(Math.max(0, sgFaceIdx - 120), sgFaceIdx + 120);
    expect(sgFaceBlock).toContain('try {');
    expect(sgFaceBlock).toContain('catch');

    // 3. 실제 런타임에서 localStorage가 throw해도 api.getStoreCd()/getTerminalId()/isStrictOnlineStoreRuntime() 정상 동작
    const { api, isStrictOnlineStoreRuntime } = await import('../services/api');
    const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          throw new DOMException('Blocked by sandbox', 'SecurityError');
        },
        setItem: () => {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        },
        removeItem: () => {
          throw new DOMException('Blocked by sandbox', 'SecurityError');
        },
      },
    });
    try {
      expect(() => api.getStoreCd()).not.toThrow();
      expect(() => api.getTerminalId()).not.toThrow();
      expect(() => isStrictOnlineStoreRuntime()).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevLocalStorage,
      });
    }
  });

  it('[MED-09] KioskBottomBar는 isCheckinSubmitting이 포함된 단일 isBottomBarHidden 변수를 그대로 전달받아야 한다', () => {
    const appSrc = readKioskSource('KioskApp.tsx');
    const bottomBarIdx = appSrc.indexOf('<KioskBottomBar');
    expect(bottomBarIdx).toBeGreaterThan(-1);
    const bottomBarSnippet = appSrc.slice(bottomBarIdx, bottomBarIdx + 260);
    expect(bottomBarSnippet).toContain('hidden={isBottomBarHidden}');
  });

  it('[MED-11] shouldFallbackToSerialCouponRegistration은 미발견 오류에만 시리얼 등록 폴백을 허용하고 만료·기사용·503·네트워크 오류는 차단해야 한다', async () => {
    const { shouldFallbackToSerialCouponRegistration } = await import('../components/PaymentTerminal');

    // 시리얼 폴백 차단 대상 (확정 거부 또는 서버/네트워크 장애)
    expect(shouldFallbackToSerialCouponRegistration('본인에게 발급된 쿠폰만 사용할 수 있습니다.')).toBe(false);
    expect(shouldFallbackToSerialCouponRegistration('이미 사용된 쿠폰입니다.')).toBe(false);
    expect(shouldFallbackToSerialCouponRegistration('유효기간이 만료된 쿠폰입니다.')).toBe(false);
    expect(shouldFallbackToSerialCouponRegistration('HTTP 503 Service Unavailable')).toBe(false);
    expect(shouldFallbackToSerialCouponRegistration('네트워크 연결이 불안정합니다.')).toBe(false);
    expect(shouldFallbackToSerialCouponRegistration('요청 시간이 초과되었습니다.')).toBe(false);
    expect(shouldFallbackToSerialCouponRegistration('최소 결제 금액 미만입니다.')).toBe(false);

    // 시리얼 폴백 허용 대상 (일반 쿠폰 번호로 존재하지 않을 때 -> 시리얼 코드일 가능성)
    expect(shouldFallbackToSerialCouponRegistration('존재하지 않는 쿠폰입니다.')).toBe(true);
    expect(shouldFallbackToSerialCouponRegistration('쿠폰을 찾을 수 없습니다.')).toBe(true);
    expect(shouldFallbackToSerialCouponRegistration('등록되지 않은 쿠폰 번호입니다.')).toBe(true);
  });

  it('[MED-06] AdminPinModal 5회 실패 잠금은 sessionStorage에 영속화되어 새로고침(메모리 초기화) 후에도 유지되어야 한다', async () => {
    const store = new Map<string, string>();
    const prevSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      const {
        recordAdminPinFailure,
        getPersistedAdminPinLockoutState,
        resetAdminPinLockoutStateForTest,
        clearAdminPinMemoryCacheForTest,
      } = await import('../components/AdminPinModal');

      resetAdminPinLockoutStateForTest();
      const baseNow = 1_800_000_000_000;
      for (let i = 0; i < 5; i += 1) {
        recordAdminPinFailure(baseNow + i * 100);
      }

      // 페이지 리로드 시뮬레이션: 모듈 메모리만 초기화 (sessionStorage 유지)
      clearAdminPinMemoryCacheForTest();
      const restored = getPersistedAdminPinLockoutState(baseNow + 5000);
      expect(restored.failCount).toBe(5);
      expect(restored.lockoutUntil).toBeGreaterThan(baseNow + 5000);

      // 30초 경과 후 자동 해제
      const expired = getPersistedAdminPinLockoutState(baseNow + 35_000);
      expect(expired.failCount).toBe(0);
      expect(expired.lockoutUntil).toBeNull();

      resetAdminPinLockoutStateForTest();
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        value: prevSessionStorage,
      });
    }
  });

  it('[MED-07] 프로덕션 이탈 키 가드는 DevTools(Ctrl+Shift+I/J/C) 및 주소창(Ctrl+L/H/J/F)을 차단하되 배리어프리 F11/F12는 보존해야 한다', () => {
    const appSrc = readKioskSource('KioskApp.tsx');
    const fnStart = appSrc.indexOf('const handleBlockBrowserNavigationKeys =');
    expect(fnStart).toBeGreaterThan(-1);
    const fnBlock = appSrc.slice(fnStart, fnStart + 900);

    expect(fnBlock).toContain("'i'");
    expect(fnBlock).toContain("'j'");
    expect(fnBlock).toContain("'c'");
    expect(fnBlock).toContain("'l'");
    // 배리어프리 물리 키패드(HKP-200D) 음량 조절용 F11/F12는 차단하지 않아야 함
    expect(fnBlock).not.toContain("'f11'");
    expect(fnBlock).not.toContain("'f12'");
  });

  it('[LOW-15] MembershipDetailModal 및 DispenserFlowModal Escape 리스너는 capture 단계와 stopImmediatePropagation으로 중첩 관통을 격리해야 한다', () => {
    const membershipSrc = readKioskSource('components/MembershipDetailModal.tsx');
    const dispenserSrc = readKioskSource('components/dispenser/DispenserFlowModal.tsx');

    const mEscIdx = membershipSrc.indexOf("if (e.key === 'Escape')");
    expect(mEscIdx).toBeGreaterThan(-1);
    const mEscBlock = membershipSrc.slice(mEscIdx, mEscIdx + 360);
    expect(mEscBlock).toContain('e.stopPropagation()');
    expect(mEscBlock).toContain('e.stopImmediatePropagation()');
    expect(mEscBlock).toContain("window.addEventListener('keydown', handleKeyDown, true)");

    const dEscIdx = dispenserSrc.indexOf("if (e.key === 'Escape' && stage === 'CHOICE')");
    expect(dEscIdx).toBeGreaterThan(-1);
    const dEscBlock = dispenserSrc.slice(dEscIdx, dEscIdx + 380);
    expect(dEscBlock).toContain('e.preventDefault()');
    expect(dEscBlock).toContain('e.stopPropagation()');
    expect(dEscBlock).toContain('e.stopImmediatePropagation()');
    expect(dEscBlock).toContain("window.addEventListener('keydown', onKeyDown, true)");
  });

  it('[LOW-17] DispenserFlowModal은 api.purchaseDailyDispenserPass가 success:true·pass 누락 응답 시 이미 커밋된 결제를 오망취소하지 않아야 한다', () => {
    const dispenserSrc = readKioskSource('components/dispenser/DispenserFlowModal.tsx');
    const purchaseIdx = dispenserSrc.indexOf('const res = await api.purchaseDailyDispenserPass(');
    expect(purchaseIdx).toBeGreaterThan(-1);
    const purchaseBlock = dispenserSrc.slice(purchaseIdx, purchaseIdx + 1900);
    // res.success === true 이면서 res.pass가 누락된 경우 catch의 자동 망취소로 빠지지 않고 분기 처리해야 한다
    expect(purchaseBlock).toMatch(/if\s*\(\s*res\.success\s*\)/);
  });

  it('[AUDIT-R2-P1/P3] PaymentTerminal 내부 잠금 부모 동기화, handleUserCancel 가드, 800ms stale 방어, Dispenser 크로스세션 초기화 검증', () => {
    const paymentSrc = readKioskSource('components/PaymentTerminal.tsx');
    const appSrc = readKioskSource('KioskApp.tsx');
    const dispenserSrc = readKioskSource('components/dispenser/DispenserFlowModal.tsx');

    // 1. PaymentTerminal -> 부모 잠금 전파 콜백 및 handleUserCancel 가드
    expect(paymentSrc).toContain('onUnreversedChargeLockChange?: (locked: boolean) => void;');
    expect(appSrc).toContain('onUnreversedChargeLockChange={setHasUnreversedChargeLock}');

    const userCancelIdx = paymentSrc.indexOf('const handleUserCancel = () => {');
    expect(userCancelIdx).toBeGreaterThan(-1);
    const userCancelBlock = paymentSrc.slice(userCancelIdx, userCancelIdx + 650);
    expect(userCancelBlock).toContain('if (isLateReversalInFlightRef.current) return;');
    expect(userCancelBlock).toContain('if (effectiveUnreversedChargeLock && onUnreversedExit)');

    // 2. 800ms 연출 대기 후 stale 분기에도 fire-and-forget 금지 및 runGuardedStaleAutoReversal 경유 확인
    const preCompleteIdx = paymentSrc.indexOf('결제 완료 직전 화면 이탈 감지 자동 망취소');
    expect(preCompleteIdx).toBeGreaterThan(-1);
    const preCompleteBlock = paymentSrc.slice(Math.max(0, preCompleteIdx - 400), preCompleteIdx + 600);
    expect(preCompleteBlock).not.toContain('void executeKioskAutoReversal(');
    expect(preCompleteBlock).toContain('await executeKioskAutoReversalStaleGuarded(');

    // 3. DispenserFlowModal -> onUnreversedExit 전달 및 KioskApp onClose 시 hasUnreversedChargeLock 초기화
    expect(dispenserSrc).toContain('onUnreversedExit={onClose}');
    const dispenserCloseIdx = appSrc.indexOf('onExecuteAutoReversal={executeAutoReversal}');
    expect(dispenserCloseIdx).toBeGreaterThan(-1);
    expect(appSrc.slice(dispenserCloseIdx, dispenserCloseIdx + 300)).toContain('setHasUnreversedChargeLock(false)');
  });

  it('[AUDIT-R2-P4] ShortgameWalkinKiosk 이중 망취소 차단, isBusy 락 통합, 탈출 배너 독립 렌더 및 Dispenser ERROR 재시도 차단 검증', () => {
    const shortgameSrc = readKioskSource('components/ShortgameWalkinKiosk.tsx');
    const dispenserSrc = readKioskSource('components/dispenser/DispenserFlowModal.tsx');

    // 1. ShortgameWalkinKiosk: handlePaidCheckout의 !res.success 분기 executeKioskAutoReversal 내부 try/catch 격리
    const failBranchIdx = shortgameSrc.lastIndexOf('if (!res.success || res.tickets.length === 0)');
    expect(failBranchIdx).toBeGreaterThan(-1);
    const failBranchBlock = shortgameSrc.slice(failBranchIdx, failBranchIdx + 1100);
    expect(failBranchBlock).toContain('try {');
    expect(failBranchBlock).toContain('catch (revErr)');

    // 2. isBusy에 unreversedChargeLock 통합 (비회원 전환·0원 발권 전면 차단) 및 독립 탈출 배너
    expect(shortgameSrc).toContain('const isBusy = isIssuing || vanPayment.isProcessing || unreversedChargeLock;');
    expect(shortgameSrc).toContain('{unreversedChargeLock && (');

    // 3. DispenserFlowModal: blockRetryAfterError로 커밋 완료/망취소 실패 후 [다시 선택] 및 뒤로가기 숨김
    expect(dispenserSrc).toContain('setBlockRetryAfterError(true)');
    expect(dispenserSrc).toContain('{!blockRetryAfterError && (');
  });

  it('[AUDIT-R2-P5/P3-C] AdminPinModal 성공·서버잠금 시 sessionStorage 동기화 및 api.verifyCoupon 5xx 상태 보존 검증', async () => {
    const store = new Map<string, string>();
    const prevSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      const {
        recordAdminPinFailure,
        clearPersistedAdminPinLockout,
        setPersistedAdminPinLockout,
        getPersistedAdminPinLockoutState,
        clearAdminPinMemoryCacheForTest,
        resetAdminPinLockoutStateForTest,
      } = await import('../components/AdminPinModal');

      resetAdminPinLockoutStateForTest();
      const now = 1_800_000_000_000;
      for (let i = 0; i < 4; i += 1) {
        recordAdminPinFailure(now + i * 100);
      }
      // 5번째에 인증 성공 -> clearPersistedAdminPinLockout() 호출 후 메모리 초기화(재오픈)해도 failCount가 0 유지되어야 함
      clearPersistedAdminPinLockout();
      clearAdminPinMemoryCacheForTest();
      expect(getPersistedAdminPinLockoutState(now + 1000)).toEqual({ failCount: 0, lockoutUntil: null });

      // 서버 잠금(res.locked) -> setPersistedAdminPinLockout() 호출 후 리로드(메모리 초기화)해도 잠금 유지
      setPersistedAdminPinLockout(5, now + 60_000);
      clearAdminPinMemoryCacheForTest();
      const serverLocked = getPersistedAdminPinLockoutState(now + 5000);
      expect(serverLocked.failCount).toBe(5);
      expect(serverLocked.lockoutUntil).toBe(now + 60_000);

      resetAdminPinLockoutStateForTest();
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        value: prevSessionStorage,
      });
    }

    const adminPinSrc = readKioskSource('components/AdminPinModal.tsx');
    expect(adminPinSrc).not.toContain('persistedAdminPinLockout.failCount = 5;');
    expect(adminPinSrc).toContain('setPersistedAdminPinLockout(5, until);');
    expect(adminPinSrc).toContain('clearPersistedAdminPinLockout();');

    const apiSrc = readKioskSource('services/api.ts');
    const verifyCouponIdx = apiSrc.indexOf('async verifyCoupon(');
    expect(verifyCouponIdx).toBeGreaterThan(-1);
    expect(apiSrc.slice(verifyCouponIdx, verifyCouponIdx + 700)).toContain('res.status >= 500');
  });
});
