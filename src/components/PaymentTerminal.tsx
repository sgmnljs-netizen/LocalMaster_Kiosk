import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ArrowRight, CreditCard, Printer, ShieldAlert, ShieldCheck, RefreshCw, Ticket, CheckCircle2, UserCheck, X, ArrowLeft } from 'lucide-react';
import { api, type Bay, type KioskCouponItem } from '../services/api';
import { recordKioskBlackBox } from '../utils/kioskBlackBox';
import { useKioskSettings, resolveDefaultVanPort } from '../stores/kioskSettings';
import { maskDisplayName } from '../utils/masking';
import { useKioskVanPayment, sanitizeVanPort } from '../hooks/useKioskVanPayment';
import { kioskVanClient } from '../services/van/van_client';
import { executeKioskAutoReversal } from '../services/van/kioskPaymentReversal';
import { KIOSK_VAN_APPROVAL_TIMEOUT_SEC } from '../services/van/adapters/BaseVanAdapter';
import { normalizeVanProvider, type CardApprovalResult } from '../services/van/van_types';
import { useHardwareScanner } from '../services/hardware/hooks/useHardwareScanner';
import { VirtualKeyboard } from './VirtualKeyboard';
import { Code128BarcodeSvg } from './common/Code128BarcodeSvg';
import { KioskTimeRangeDisplay } from './common/KioskTimeDisplay';


import { TimeMaster, type KioskBreakTimeSlot } from '../utils/timeMaster';
import { runGuardedPaymentPreflightAndRoute } from '../utils/kioskFlowPolicy';
import { normalizeKioskDiscountRatePercent } from '../utils/kioskPurchaseEligibility';
import {
  PaymentOutboxManager,
  subscribePaymentRetryStatus,
  type PaymentRetryStatus,
} from '../services/paymentResilience';

export const MIN_INSTALLMENT_AMOUNT = 50000;
export const INSTALLMENT_MONTH_OPTIONS = [0, 2, 3, 4, 5, 6, 12] as const;

/**
 * [H-05] 백엔드 kiosk.py (b_type.upper() in ("RATE", "PERCENT"))와 100% 대칭되는 정률 쿠폰 판별 헬퍼
 */
export function isPercentKioskCoupon(coupon?: KioskCouponItem | null): boolean {
  if (!coupon) return false;
  const benefitType = String(coupon.benefit_type || '').trim().toUpperCase();
  const couponType = String(coupon.coupon_type || '').trim().toUpperCase();
  return (
    benefitType === 'RATE' ||
    benefitType === 'PERCENT' ||
    couponType === 'RATE' ||
    couponType === 'PERCENT'
  );
}

export function computeKioskDiscountBreakdown(params: {
  amount: number;
  discountableAmount?: number;
  discountRate?: number;
  appliedCoupon?: KioskCouponItem | null;
}): { gradeDiscountAmt: number; couponDiscountAmt: number; targetPayAmt: number } {
  const safeAmount = Number.isFinite(params.amount) ? Math.max(0, params.amount) : 0;
  const rawBase =
    params.discountableAmount !== undefined && Number.isFinite(params.discountableAmount)
      ? Math.min(safeAmount, Math.max(0, params.discountableAmount))
      : safeAmount;
  const safeRate = normalizeKioskDiscountRatePercent(params.discountRate);
  const gradeDiscountAmt = safeRate > 0 ? Math.min(rawBase, Math.max(0, Math.round(rawBase * (safeRate / 100)))) : 0;

  const coupon = params.appliedCoupon ?? null;
  const isPercentCoupon = isPercentKioskCoupon(coupon);
  const rawBenefitVal = coupon
    ? Number(coupon.benefit_val ?? (isPercentCoupon ? coupon.discount_rate : coupon.discount_amount) ?? 0)
    : 0;
  const safeBenefitVal = Number.isFinite(rawBenefitVal) ? Math.max(0, rawBenefitVal) : 0;
  const rawMaxCap = coupon && coupon.max_discount_amt ? Number(coupon.max_discount_amt) : 0;
  const maxCap = Number.isFinite(rawMaxCap) && rawMaxCap > 0 ? rawMaxCap : safeAmount;

  const remainingAfterGrade = Math.max(0, safeAmount - gradeDiscountAmt);
  const couponDiscountAmt = coupon
    ? isPercentCoupon
      ? Math.min(
          remainingAfterGrade,
          Math.max(0, Math.round(safeAmount * (Math.min(100, safeBenefitVal) / 100))),
          maxCap
        )
      : Math.min(Math.floor(safeBenefitVal), remainingAfterGrade)
    : 0;

  const targetPayAmt = Math.max(0, safeAmount - gradeDiscountAmt - couponDiscountAmt);
  return { gradeDiscountAmt, couponDiscountAmt, targetPayAmt };
}

export function shouldTransitionToReceiptAfterFulfillment(result: void | boolean): boolean {
  return result !== false;
}

export function shouldBlockKioskWalletCouponSelection(state: {
  isProcessing: boolean;
  isReadyToPay: boolean;
  isVerifyingCoupon: boolean;
}): boolean {
  return state.isProcessing || state.isReadyToPay || state.isVerifyingCoupon;
}

/**
 * 키오스크 쿠폰 적격성(상태·유효기간·최소주문금액·적용 카테고리) 단일 순수 판별기.
 * Why: 지갑 선택과 바코드/시리얼 입력 양 경로가 동일 기준을 공유해 만료·미도래·기사용 쿠폰이
 *      VAN 카드 승인 후 백엔드 400 망취소로 이어지는 사고를 사전 차단한다.
 */
export function evaluateKioskCouponEligibility(
  coupon: KioskCouponItem | null | undefined,
  ctx: {
    amount: number;
    assignedBayNo?: number | null;
    assignedBayNos?: number[] | null;
    assignedLockerNo?: string | number | null;
    productCategory?: string | null;
    todayYmd?: string;
  }
): { eligible: boolean; reason: string } {
  if (!coupon) return { eligible: false, reason: '유효하지 않은 쿠폰입니다.' };

  const statusUpper = String(coupon.status_cd || 'UNUSED').trim().toUpperCase();
  if (statusUpper && statusUpper !== 'UNUSED' && statusUpper !== 'AVAILABLE') {
    return { eligible: false, reason: '이미 사용되었거나 사용할 수 없는 쿠폰입니다.' };
  }

  const todayYmd = (ctx.todayYmd || TimeMaster.getKstYmd()).replace(/[^0-9]/g, '').slice(0, 8);
  const normValidTo = String(coupon.valid_to || '').replace(/[^0-9]/g, '').slice(0, 8);
  if (normValidTo.length === 8 && todayYmd.length === 8 && normValidTo < todayYmd) {
    return { eligible: false, reason: '유효기간이 만료된 쿠폰입니다.' };
  }
  const normValidFrom = String(coupon.valid_from || '').replace(/[^0-9]/g, '').slice(0, 8);
  if (normValidFrom.length === 8 && todayYmd.length === 8 && normValidFrom > todayYmd) {
    return {
      eligible: false,
      reason: `아직 사용 시작일(${coupon.valid_from}) 이전인 쿠폰입니다.`,
    };
  }

  if (coupon.min_order_amt && ctx.amount < coupon.min_order_amt) {
    return {
      eligible: false,
      reason: `최소 주문 금액(${Number(coupon.min_order_amt).toLocaleString()}원) 이상일 때만 사용 가능합니다.`,
    };
  }

  if (coupon.target_categories && Array.isArray(coupon.target_categories) && coupon.target_categories.length > 0) {
    const isBayAllocation = Boolean(ctx.assignedBayNo) || Boolean(ctx.assignedBayNos && ctx.assignedBayNos.length > 0);
    const normProdCat = String(ctx.productCategory || '').toUpperCase();
    const allowedCategories = ctx.assignedLockerNo
      ? ['LOCKER', 'RENTAL', 'ALL']
      : (isBayAllocation || normProdCat === 'DAILY' || normProdCat === 'DAY'
          ? ['DAILY', 'BAY', 'PASS', 'ALL']
          : (normProdCat === 'PERIOD' || normProdCat === 'MEMBERSHIP')
            ? ['PERIOD', 'MEMBERSHIP', 'PASS', 'BAY', 'ALL']
            : (normProdCat === 'COUNT' || normProdCat === 'COUPON')
              ? ['COUNT', 'COUPON', 'TICKET', 'PASS', 'BAY', 'ALL']
              : normProdCat === 'LESSON'
                ? ['LESSON', 'ALL']
                : ['GOODS', 'FNB', 'F&B', 'RETAIL', 'PRODUCT', 'ITEM', 'GENERAL'].includes(normProdCat)
                  ? ['GOODS', 'FNB', 'F&B', 'RETAIL', 'PRODUCT', 'ITEM', 'GENERAL', 'ALL']
                  : ['PERIOD', 'COUNT', 'PASS', 'BAY', 'LESSON', 'GOODS', 'ALL']);

    const isMatched = coupon.target_categories.some((cat: string) =>
      allowedCategories.includes(String(cat).toUpperCase())
    );
    if (!isMatched) {
      const catLabels: Record<string, string> = {
        PERIOD: '정액(회원)권',
        COUNT: '쿠폰(횟수)권',
        DAILY: '일일권',
        LESSON: '레슨',
        LOCKER: '라카',
        GOODS: '매장상품',
        BAY: '타석전체',
      };
      const targetLabels = coupon.target_categories.map((c: string) => catLabels[c] || c).join(', ');
      return {
        eligible: false,
        reason: `해당 쿠폰은 [${targetLabels}] 전용 쿠폰입니다.`,
      };
    }
  }
  return { eligible: true, reason: '' };
}

/**
 * Why: verifyCoupon 실패가 만료·기사용·소유자 불일치·최소금액 미달·5xx/네트워크 장애 등
 *      확정 거부/서버 오류일 때 시리얼 쿠폰 등록(POST)으로 무분별 폴백하면 불필요한 변경 요청이 발생하고
 *      원래의 정확한 안내 사유가 시리얼 조회 실패 문구로 덮어씌워진다.
 *      오직 '존재하지 않는 / 찾을 수 없는' 쿠폰 미발견 응답에 한해 시리얼 자동 등록 폴백을 허용한다.
 */
export function shouldFallbackToSerialCouponRegistration(errorMessage: string): boolean {
  const msg = String(errorMessage || '').trim();
  if (!msg) return false;
  const hardRejectPatterns = [
    '본인에게 발급된 쿠폰',
    '이미 사용',
    '사용 완료',
    '사용된 쿠폰',
    '만료',
    '기간이 지난',
    '최소',
    '대상 상품',
    '사용 불가',
    '중복 사용',
    '권한',
    '네트워크',
    '통신',
    '시간 초과',
    '시간이 초과',
    'timeout',
    'abort',
    'failed to fetch',
    '500',
    '502',
    '503',
    '504',
    'service unavailable',
    '서버 오류',
    '일시적',
  ];
  const lower = msg.toLowerCase();
  if (hardRejectPatterns.some((p) => lower.includes(p.toLowerCase()))) {
    return false;
  }
  const notFoundPatterns = ['존재하지 않', '찾을 수 없', '등록되지 않', '유효하지 않은 쿠폰', 'not found', '404'];
  return notFoundPatterns.some((p) => lower.includes(p));
}

interface PaymentTerminalProps {
  productName: string;
  productCode?: string | null;
  productSpecSummary?: string;
  amount: number;
  quantity?: number;
  unitPrice?: number;
  cartItems?: Array<{ prodCd: string; name: string; quantity: number; unitPrice: number }>;
  discountableAmount?: number;
  productCategory?: string;
  assignedBayNo?: number | null;
  assignedBayNos?: number[];
  selectedBay?: Bay | null;
  bays?: Bay[];
  selectedDurationMin?: number | null;
  prepareMin?: number;
  storeCloseTime?: string | null;
  storeOpenTime?: string | null;
  isStore24h?: boolean;
  storeBreakTimes?: KioskBreakTimeSlot[] | null;
  now?: Date;
  assignedLockerNo?: number | string | null;
  resId?: string | null;
  memberName?: string;
  memberNo?: string;
  memberPoint?: number;
  discountRate?: number;
  gradeName?: string;
  vatYn?: string;
  businessUnitType?: string;
  businessMerchantId?: string;
  proId?: string | null;
  /** false: 볼배급 비회원 일일권 등 쿠폰 미지원 결제에서 쿠폰 입력·스캔 UI를 Fail-Closed 차단 ([H-02]) */
  allowCoupon?: boolean;
  onVanBusyChange?: (busy: boolean) => void;
  onRequestMemberAuth?: () => void;
  onReauthenticate?: () => void;
  onPaymentSuccess: (payResult?: { 
    apprNo: string; 
    tradeDate: string; 
    amount: number; 
    usedPoints?: number; 
    discountAmount?: number; 
    couponNo?: string;
    couponDiscount?: number;
    installmentMonths?: number;
    cardApproval?: CardApprovalResult 
  }) => void | boolean | Promise<void | boolean>;
  onCancel: () => void;
  /** 미취소 고아 결제 경고 버튼 전용: 전체 세션·장바구니를 즉시 초기화하고 홈으로 복귀 */
  onUnreversedExit?: () => void;
  /** PaymentTerminal 내부(웹훅/지연승인) 망취소 실패 락 상태를 부모로 동기화해 하단바/취소 우회를 차단 */
  onUnreversedChargeLockChange?: (locked: boolean) => void;
  /** 완료 후 미언마운트 시 파괴적 취소(releaseBay/cancelHold) 없이 메인으로 복귀하는 안전 탈출 콜백 */
  onCompleteExit?: () => void;
  /** 부모 2PC(resId=null)에서 자동 망취소 실패(DLQ 접수) 발생 시 동일 주문 재과금 차단 플래그 */
  unreversedChargeLocked?: boolean;
}

type PaymentSuccessPayload = Parameters<PaymentTerminalProps['onPaymentSuccess']>[0];

export const PaymentTerminal: React.FC<PaymentTerminalProps> = ({
  productName,
  productCode = null,
  productSpecSummary,
  amount,
  quantity = 1,
  unitPrice,
  cartItems,
  discountableAmount,
  productCategory,
  assignedBayNo,
  assignedBayNos,
  selectedBay,
  bays,
  selectedDurationMin,
  prepareMin,
  storeCloseTime,
  storeOpenTime,
  isStore24h,
  storeBreakTimes,
  now,
  assignedLockerNo,
  resId,
  memberName,
  memberNo,
  memberPoint = 0,
  discountRate = 0,
  gradeName,
  vatYn = 'Y',
  businessUnitType = 'MAIN',
  businessMerchantId = 'MAIN',
  proId = null,
  allowCoupon = true,
  onVanBusyChange,
  onRequestMemberAuth,
  onReauthenticate,
  onPaymentSuccess,
  onCancel,
  onUnreversedExit,
  onUnreversedChargeLockChange,
  onCompleteExit,
  unreversedChargeLocked = false
}) => {
  const { settings } = useKioskSettings();
  const { state: vanState, isProcessing, remainingSeconds, error: vanError, startPayment, cancelPayment } = useKioskVanPayment();

  const [usedPoints, setUsedPoints] = useState<number>(0);
  const [installmentMonths, setInstallmentMonths] = useState<number>(0);
  const [activeTerminalId, setActiveTerminalId] = useState<string>(settings.terminalId || '88010003');
  const [payStep, setPayStep] = useState<'INSERT_CARD' | 'PROCESSING' | 'PRINT_RECEIPT'>('INSERT_CARD');
  const [appNo, setAppNo] = useState('');
  const [receiptDate, setReceiptDate] = useState('');
  const [cardIssuer, setCardIssuer] = useState('');
  const [maskedCard, setMaskedCard] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  // Why(B-01 & P1-3): 자동 망취소 실패(고아 결제 DLQ 접수) 직후 [다시 시도]/[옵션 변경] 재터치로 동일 주문이 2차 과금되는 사고를
  // resId 웹훅 경로(hasUnreversedChargeLock)와 부모 2PC 경로(unreversedChargeLocked) 모두에서 원천 봉쇄한다.
  const [hasUnreversedChargeLock, setHasUnreversedChargeLock] = useState(false);
  const [isLateReversalPending, setIsLateReversalPending] = useState(false);
  const effectiveUnreversedChargeLock = hasUnreversedChargeLock || Boolean(unreversedChargeLocked);
  const engageUnreversedChargeLock = useCallback(() => {
    setHasUnreversedChargeLock(true);
    onUnreversedChargeLockChange?.(true);
  }, [onUnreversedChargeLockChange]);

  const executeKioskAutoReversalStaleGuarded = useCallback(
    async (params: {
      cardApproval: CardApprovalResult;
      payAmount: number;
      reason: string;
      isTaxFree: boolean;
      vat: number;
      terminalId: string;
      authCode: string;
      failNoticePrefix: string;
    }) => {
      isLateReversalInFlightRef.current = true;
      if (isMountedRef.current) setIsLateReversalPending(true);
      try {
        const rev = await executeKioskAutoReversal({
          cardApproval: params.cardApproval,
          payAmount: params.payAmount,
          reason: params.reason,
          isTaxFree: params.isTaxFree,
          vat: params.vat,
          terminalId: params.terminalId,
          storeCd: api.getStoreCd(),
          memberNo: memberNo || null,
          prodCd: productCode || productName,
        });
        if (isMountedRef.current && rev.reversalAttempted && !rev.success) {
          if (isPayRequested.current) {
            execGenRef.current += 1;
            isSilentCancelRef.current = true;
            cancelPayment();
            isPayRequested.current = false;
          }
          engageUnreversedChargeLock();
          setHasUnreversedChargeLock(true);
          setIsReadyToPay(true);
          setErrorMsg(
            `${params.failNoticePrefix} 자동 망취소에 실패하여 카운터 긴급 환불로 접수되었습니다. (승인번호: ${params.authCode}) 재결제하지 마시고 카운터에 문의해 주세요.`
          );
        }
      } catch (revErr) {
        console.error('[PaymentTerminal] Stale VAN approval auto-reversal error:', revErr);
        if (isMountedRef.current) {
          if (isPayRequested.current) {
            execGenRef.current += 1;
            isSilentCancelRef.current = true;
            cancelPayment();
            isPayRequested.current = false;
          }
          engageUnreversedChargeLock();
          setHasUnreversedChargeLock(true);
          setIsReadyToPay(true);
          setErrorMsg(
            `${params.failNoticePrefix} 자동 망취소 중 오류가 발생했습니다. (승인번호: ${params.authCode}) 재결제하지 마시고 카운터에 문의해 주세요.`
          );
        }
      } finally {
        isLateReversalInFlightRef.current = false;
        if (isMountedRef.current) setIsLateReversalPending(false);
      }
    },
    [memberNo, productCode, productName, cancelPayment, engageUnreversedChargeLock]
  );
  const [isPreflightPending, setIsPreflightPending] = useState(false);
  // 🛡️ 2단계 결제 확인: 진입 즉시 단말기를 깨우지 않고 할인·포인트·할부(5만원 이상) 확인 후 [카드 결제 시작] 터치 시 단말기 활성화
  const [isReadyToPay, setIsReadyToPay] = useState<boolean>(false);
  const [webhookRetryStatus, setWebhookRetryStatus] = useState<PaymentRetryStatus>({
    active: false,
    attempt: 0,
    maxAttempts: 3,
    label: '',
  });
  const isPayRequested = useRef(false);
  const isLateReversalInFlightRef = useRef(false);
  const isSilentCancelRef = useRef(false);
  const hasCompletedRef = useRef(false);
  const isMountedRef = useRef(true);
  const execGenRef = useRef(0);
  const lastPayResultRef = useRef<PaymentSuccessPayload>(undefined);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      execGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    return subscribePaymentRetryStatus((st) => setWebhookRetryStatus(st));
  }, []);

  // [BUG-07 FIX / H-03] 언마운트 시 서브 가맹점/프로 TID 오버라이드를 메인 매장 기본 설정(제조사 기본 포트 준수)으로 즉시 원복
  useEffect(() => {
    setActiveTerminalId(settings.terminalId || '88010003');
    return () => {
      const defaultPort = sanitizeVanPort(resolveDefaultVanPort(settings.providerType), 9099);
      kioskVanClient.setConfig({
        provider: normalizeVanProvider(settings.providerType),
        terminalId: settings.terminalId || '88010003',
        vcatPort: sanitizeVanPort(settings.vcatPort, defaultPort),
      });
    };
  }, [settings.terminalId, settings.vcatPort, settings.providerType]);

  useEffect(() => {
    const busy = vanState === 'WAITING_CARD' || vanState === 'REQUESTING' || payStep === 'PROCESSING' || isPreflightPending || isLateReversalPending;
    onVanBusyChange?.(busy);
    if (!busy) {
      return () => {
        onVanBusyChange?.(false);
      };
    }
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      onVanBusyChange?.(false);
    };
  }, [vanState, payStep, isPreflightPending, isLateReversalPending, onVanBusyChange]);

  const completePaymentOnce = useCallback(async (payload: PaymentSuccessPayload): Promise<boolean> => {
    lastPayResultRef.current = payload;
    if (hasCompletedRef.current) return true;
    hasCompletedRef.current = true;
    try {
      const result = await Promise.resolve(onPaymentSuccess(payload));
      if (!shouldTransitionToReceiptAfterFulfillment(result)) {
        hasCompletedRef.current = false;
        return false;
      }
      return true;
    } catch (err) {
      hasCompletedRef.current = false;
      throw err;
    }
  }, [onPaymentSuccess]);

  // 🎟️ 쿠폰 관련 상태 (보유 쿠폰 목록 자동 조회 + 수기 번호 입력 + 터치 화상키보드)
  const [couponCode, setCouponCode] = useState('');
  const [isCouponKeyboardOpen, setIsCouponKeyboardOpen] = useState(false);
  const [appliedCoupon, setAppliedCoupon] = useState<KioskCouponItem | null>(null);
  const [couponError, setCouponError] = useState('');
  const [isVerifyingCoupon, setIsVerifyingCoupon] = useState(false);
  const isVerifyingCouponRef = useRef(false);
  const [memberCoupons, setMemberCoupons] = useState<KioskCouponItem[]>([]);
  const [isLoadingMemberCoupons, setIsLoadingMemberCoupons] = useState(false);

  const prevMemberNoRef = useRef<string | undefined>(memberNo);
  const latestMemberNoRef = useRef<string | undefined>(memberNo);
  latestMemberNoRef.current = memberNo;
  const couponVerifyGenRef = useRef(0);

  // 회원 인증 시 보유 할인쿠폰 목록 실시간 로드
  // Why(M-04 / M-07): 동일 PaymentTerminal 인스턴스에서 memberNo가 변경되면 진행 중인 쿠폰 검증 세대를 즉시 무효화하고
  // 이전 회원의 쿠폰·포인트 선택 상태를 초기화하여 타인 귀속 쿠폰 교차 적용을 원천 차단한다.
  useEffect(() => {
    let cancelled = false;
    if (prevMemberNoRef.current !== memberNo) {
      prevMemberNoRef.current = memberNo;
      couponVerifyGenRef.current += 1;
      // Why(P1-2): 이전 회원의 쿠폰 검증 도중 memberNo가 전환되면 세대 불일치로 기존 finally가 스킵되므로
      // 진행 중 락과 로딩 상태를 즉시 초기화해 신규 회원의 쿠폰 조회·바코드 인식이 영구 교착되지 않게 한다.
      isVerifyingCouponRef.current = false;
      setIsVerifyingCoupon(false);
      setAppliedCoupon(null);
      setUsedPoints(0);
      setCouponCode('');
      setCouponError('');
    }
    if (!memberNo) {
      setMemberCoupons([]);
      return;
    }
    setIsLoadingMemberCoupons(true);
    api.getMemberCoupons(memberNo)
      .then((list) => {
        if (!cancelled) {
          setMemberCoupons(Array.isArray(list) ? list : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMemberCoupons([]);
          setCouponError('보유 쿠폰 목록을 불러오지 못했습니다. 쿠폰 번호를 직접 입력해 주세요.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingMemberCoupons(false);
      });
    return () => {
      cancelled = true;
    };
  }, [memberNo]);

  // 쿠폰 사용 가능 여부(상태·유효기간·최소 주문 금액·대상 카테고리) 판별 헬퍼
  const checkCouponEligibility = useCallback(
    (coupon: KioskCouponItem | null | undefined): { eligible: boolean; reason: string } =>
      evaluateKioskCouponEligibility(coupon, {
        amount,
        assignedBayNo,
        assignedBayNos,
        assignedLockerNo,
        productCategory,
      }),
    [amount, assignedBayNo, assignedBayNos, assignedLockerNo, productCategory]
  );

  // 보유 쿠폰 목록에서 원터치 선택 핸들러
  const handleSelectMemberCoupon = (coupon: KioskCouponItem) => {
    // Why(Step4): VAN 승인 진행(isProcessing)·카드 대기(isReadyToPay)·쿠폰 검증 중 지갑 쿠폰 터치 시
    // 진행 중 카드 승인 금액과 적용 쿠폰이 엇갈리는 레이스 및 무단 취소 호출을 원천 차단한다.
    if (
      shouldBlockKioskWalletCouponSelection({
        isProcessing,
        isReadyToPay,
        isVerifyingCoupon: isVerifyingCouponRef.current,
      })
    ) {
      return;
    }
    const check = checkCouponEligibility(coupon);
    if (!check.eligible) {
      setCouponError(check.reason);
      return;
    }
    setAppliedCoupon(coupon);
    setCouponCode('');
    setCouponError('');
    setIsCouponKeyboardOpen(false);
    if (isPayRequested.current) {
      execGenRef.current += 1;
      isSilentCancelRef.current = true;
      cancelPayment();
      isPayRequested.current = false;
    }
    setErrorMsg('');
    setIsReadyToPay(false);
  };

  // 등급 할인 및 쿠폰 할인 실시간 산출 (BUG-02: 동반자 그룹배정 시 회원 본인 슬롯 금액 기준 할인 + 음수/NaN 역전 차단)
  const { gradeDiscountAmt, couponDiscountAmt, targetPayAmt } = computeKioskDiscountBreakdown({
    amount,
    discountableAmount,
    discountRate,
    appliedCoupon,
  });

  const POINT_USE_UNIT = 1000;
  const safeMemberPoint = Number.isFinite(Number(memberPoint)) ? Math.max(0, Number(memberPoint)) : 0;
  const maxUsablePoints = Math.floor(Math.min(safeMemberPoint, targetPayAmt) / POINT_USE_UNIT) * POINT_USE_UNIT;
  const clampedUsedPoints = Math.floor(Math.min(Math.max(0, Number.isFinite(usedPoints) ? usedPoints : 0), maxUsablePoints) / POINT_USE_UNIT) * POINT_USE_UNIT;
  const finalCardAmt = Math.max(0, targetPayAmt - clampedUsedPoints);
  const canSelectInstallment = finalCardAmt >= MIN_INSTALLMENT_AMOUNT;
  const effectiveInstallmentMonths = canSelectInstallment ? installmentMonths : 0;

  // [BUG-04 FIX] 쿠폰 적용 등으로 결제 대상 금액(targetPayAmt)이 줄어든 경우 기선택 포인트(1,000P 단위) 및 할부 개월수가 초과/유지되지 않도록 즉시 보정
  useEffect(() => {
    if (usedPoints > maxUsablePoints) {
      setUsedPoints(maxUsablePoints);
    }
    if (installmentMonths !== 0 && !canSelectInstallment) {
      setInstallmentMonths(0);
    }
  }, [maxUsablePoints, usedPoints, installmentMonths, canSelectInstallment]);

  // 🎟️ 쿠폰 검증 핸들러
  const handleVerifyCoupon = async (codeToVerify?: string) => {
    if (!allowCoupon) return;
    // Why(H-06 & M-04): 2단계 단말기 대기(isReadyToPay), VAN 승인 처리(isProcessing), 또는 동시 쿠폰 검증(isVerifyingCouponRef) 중
    // 연타/바코드 스캐너 재진입으로 시리얼 쿠폰 중복 등록 및 상태 역전이 발생하는 경합을 원천 차단한다.
    if (isReadyToPay || isProcessing || isVerifyingCouponRef.current) {
      return;
    }
    const targetCode = (codeToVerify || couponCode).trim();
    if (!targetCode) {
      setCouponError('쿠폰 번호를 입력해 주세요.');
      return;
    }
    isVerifyingCouponRef.current = true;
    const myCouponVerifyGen = ++couponVerifyGenRef.current;
    const effectiveMemberNo = String(memberNo || '').trim();
    setCouponError('');
    setIsVerifyingCoupon(true);
    try {
      const isAuthenticatedMember = Boolean(effectiveMemberNo) && effectiveMemberNo.toUpperCase() !== 'GUEST';
      let coupon: KioskCouponItem | undefined;
      try {
        coupon = await api.verifyCoupon(targetCode, isAuthenticatedMember ? effectiveMemberNo : 'GUEST');
      } catch (verifyErr: unknown) {
        const verifyMsg = verifyErr instanceof Error ? verifyErr.message : '유효하지 않은 쿠폰입니다.';
        // Why: 소유자 불일치·이미 사용·만료·최소금액 미달·5xx/네트워크 장애 등 확정 거부/서버 오류는
        //      시리얼 쿠폰 등록(registerSerialCoupon) POST로 폴백하지 않고 원 에러를 그대로 표출한다.
        if (!shouldFallbackToSerialCouponRegistration(verifyMsg)) {
          throw verifyErr;
        }
        // 🎯 일반 쿠폰 미발견 시에만 시리얼 쿠폰 자동 등록 시도
        if (isAuthenticatedMember) {
          try {
            const serialRes = await api.registerSerialCoupon(targetCode, effectiveMemberNo);
            if (serialRes.success || serialRes.coupon_no) {
              coupon = serialRes;
              if (typeof api.getMemberCoupons === 'function') {
                api.getMemberCoupons(effectiveMemberNo).then((list) => {
                  if (
                    !isMountedRef.current ||
                    couponVerifyGenRef.current !== myCouponVerifyGen ||
                    String(latestMemberNoRef.current || '').trim() !== effectiveMemberNo
                  ) {
                    return;
                  }
                  if (Array.isArray(list)) setMemberCoupons(list);
                }).catch((refreshErr: unknown) => {
                  recordKioskBlackBox(
                    'API_ERROR',
                    '[COUPON_REFRESH_WARN] 시리얼 쿠폰 등록 후 보유 쿠폰 목록 갱신 실패',
                    refreshErr instanceof Error ? refreshErr.message : String(refreshErr)
                  );
                });
              }
            }
          } catch (serialErr: unknown) {
            const serialMsg = serialErr instanceof Error ? serialErr.message : '';
            throw new Error(serialMsg || verifyMsg);
          }
        } else {
          if (!targetCode.startsWith('CPN-')) {
            throw new Error('시리얼 쿠폰은 회원 전용입니다. 회원 로그인 후 이용해 주세요.');
          }
          throw verifyErr;
        }
      }

      if (
        !isMountedRef.current ||
        couponVerifyGenRef.current !== myCouponVerifyGen ||
        String(latestMemberNoRef.current || '').trim() !== effectiveMemberNo
      ) {
        return;
      }

      if (!coupon) {
        throw new Error('유효하지 않은 쿠폰입니다.');
      }

      // Why(H3 Defense-in-Depth): 서버 verify_coupon(member_no) 사전 검증에 더해,
      // 목/로컬 응답에 member_no가 포함된 경우에도 소유자 불일치를 VAN 승인 전에 이중 차단한다.
      const couponOwnerNo = String(
        (coupon as { member_no?: string | null }).member_no || ''
      ).trim();
      if (couponOwnerNo) {
        if (!isAuthenticatedMember) {
          throw new Error('본인에게 발급된 쿠폰은 회원 인증 후에만 사용할 수 있습니다.');
        }
        if (couponOwnerNo !== effectiveMemberNo) {
          throw new Error('본인에게 발급된 쿠폰만 사용할 수 있습니다.');
        }
      }

      const eligibility = checkCouponEligibility(coupon);
      if (!eligibility.eligible) {
        throw new Error(eligibility.reason);
      }
      if (
        !isMountedRef.current ||
        couponVerifyGenRef.current !== myCouponVerifyGen ||
        String(latestMemberNoRef.current || '').trim() !== effectiveMemberNo
      ) {
        return;
      }
      setAppliedCoupon(coupon);
      setCouponCode('');
      setCouponError('');
      setIsCouponKeyboardOpen(false);
      // 이미 단말기 결제 대기 중이었던 경우 기존 승인 요청을 취소하고 변경된 금액으로 재요청 준비
      if (isPayRequested.current) {
        execGenRef.current += 1;
        isSilentCancelRef.current = true;
        cancelPayment();
        isPayRequested.current = false;
      }
      setErrorMsg('');
      setIsReadyToPay(false);
    } catch (err: unknown) {
      if (
        !isMountedRef.current ||
        couponVerifyGenRef.current !== myCouponVerifyGen ||
        String(latestMemberNoRef.current || '').trim() !== effectiveMemberNo
      ) {
        return;
      }
      setAppliedCoupon(null);
      setCouponError(err instanceof Error && err.message ? err.message : '유효하지 않거나 이미 사용된 쿠폰입니다.');
    } finally {
      if (couponVerifyGenRef.current === myCouponVerifyGen) {
        isVerifyingCouponRef.current = false;
        if (isMountedRef.current) {
          setIsVerifyingCoupon(false);
        }
      }
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponError('');
    setIsCouponKeyboardOpen(false);
    if (isPayRequested.current) {
      execGenRef.current += 1;
      isSilentCancelRef.current = true;
      cancelPayment();
      isPayRequested.current = false;
    }
    setErrorMsg('');
    setIsReadyToPay(false);
  };

  // 📟 통합 하드웨어 바코드 스캐너 훅 (USB HID 및 브릿지 데몬)
  useHardwareScanner({
    onScan: (scannedCode) => {
      if (!allowCoupon || !scannedCode || isReadyToPay || isProcessing || isVerifyingCouponRef.current) return;
      setCouponCode(scannedCode);
      handleVerifyCoupon(scannedCode);
    },
    enabled: allowCoupon && payStep === 'INSERT_CARD' && !isReadyToPay && !isProcessing && !isVerifyingCoupon,
  });

  // 포인트 전액 사용 퀵 핸들러 (1,000P 단위 고정 절사)
  const handleUseAllPoints = () => {
    setUsedPoints(maxUsablePoints);
  };

  // 포인트 퀵 칩 가산 핸들러 (1,000P 단위 고정 절사)
  const handleAddPoints = (addAmt: number) => {
    const rawNext = Math.min(usedPoints + addAmt, maxUsablePoints);
    const rounded = Math.floor(rawNext / POINT_USE_UNIT) * POINT_USE_UNIT;
    setUsedPoints(rounded);
  };

  // 결제 실행 핸들러
  const handleExecutePayment = useCallback(async (actualPayAmt: number, ptsUsed: number, instMonths: number = 0) => {
    if (isPayRequested.current || effectiveUnreversedChargeLock) return;
    if (isLateReversalInFlightRef.current) return;
    isPayRequested.current = true;
    // Why(M-05): 직전 프리플라이트 취소/옵션 변경 시 소비되지 않고 잔류한 무음 취소 플래그를 새 결제 진입 시 반드시 초기화한다.
    isSilentCancelRef.current = false;
    const currentExecGen = ++execGenRef.current;

    const totalDiscount = gradeDiscountAmt + couponDiscountAmt;
    const effectiveInst = actualPayAmt >= MIN_INSTALLMENT_AMOUNT ? instMonths : 0;

    if (actualPayAmt === 0) {
      // Why(B-01): 0원 결제(전액 포인트/100% 쿠폰)도 백엔드 이행 완료 전 PRINT_RECEIPT로 조기 전환하면
      //            처리 중/실패 상태에서 완료 영수증 표출 및 조기 이탈(onCompleteExit) 사고가 발생하므로 PROCESSING으로 대기한다.
      setPayStep('PROCESSING');
      const generatedTradeDate = TimeMaster.formatKstDateTime(TimeMaster.getSyncedDate());
      const generatedAppNo = ptsUsed > 0 && !appliedCoupon
        ? `POINT-${String(Math.floor(10000000 + Math.random() * 90000000))}`
        : `FREE-${String(Math.floor(10000000 + Math.random() * 90000000))}`;
      setReceiptDate(generatedTradeDate);
      setAppNo(generatedAppNo);
      setCardIssuer(appliedCoupon ? '할인쿠폰 감면 결제' : '포인트 전액 결제');
      setMaskedCard(appliedCoupon ? '100% 할인 적용' : '100% 포인트 차감');
      try {
        const fulfilled = await completePaymentOnce({ 
          apprNo: generatedAppNo, 
          tradeDate: generatedTradeDate, 
          amount: 0,
          usedPoints: ptsUsed,
          discountAmount: totalDiscount,
          couponNo: appliedCoupon?.coupon_no,
          couponDiscount: couponDiscountAmt,
          installmentMonths: 0
        });
        if (!isMountedRef.current) return;
        if (shouldTransitionToReceiptAfterFulfillment(fulfilled)) {
          setPayStep('PRINT_RECEIPT');
        } else {
          isPayRequested.current = false;
          setIsReadyToPay(false);
          setPayStep('INSERT_CARD');
        }
      } catch (err: unknown) {
        if (!isMountedRef.current) return;
        isPayRequested.current = false;
        setIsReadyToPay(false);
        setPayStep('INSERT_CARD');
        setErrorMsg(
          err instanceof Error && err.message
            ? err.message
            : '결제 처리 중 오류가 발생했습니다. 다시 시도해 주세요.'
        );
      }
      return;
    }

    setPayStep('INSERT_CARD');
    setErrorMsg('');

    // 🛡️ [Layer 1: Pre-Flight Gate & Sub-Merchant TID Routing — 세대 토큰 좀비 방어]
    const unitUpper = String(businessUnitType || 'MAIN').toUpperCase();
    const isSubMerchant =
      ['PRO', 'SUB', 'LESSON', 'FNB'].includes(unitUpper) ||
      (Boolean(businessMerchantId) && businessMerchantId !== 'MAIN') ||
      Boolean(proId);
    let effectiveTerminalId = activeTerminalId || settings.terminalId;

    setIsPreflightPending(true);
    let preflightOutcome: Awaited<ReturnType<typeof runGuardedPaymentPreflightAndRoute>>;
    try {
      preflightOutcome = await runGuardedPaymentPreflightAndRoute({
        isCurrent: () => isMountedRef.current && execGenRef.current === currentExecGen,
        isSubMerchant,
        verifyBackendReady:
          typeof api.verifyBackendReadyForPayment === 'function'
            ? () => api.verifyBackendReadyForPayment()
            : undefined,
        resolveTerminalRoute:
          typeof api.resolveTerminalRoute === 'function'
            ? () =>
                api.resolveTerminalRoute(
                  settings.deviceId,
                  businessMerchantId || 'MAIN',
                  businessUnitType || 'MAIN',
                  proId || null
                )
            : undefined,
      });
    } finally {
      if (isMountedRef.current && execGenRef.current === currentExecGen) {
        setIsPreflightPending(false);
      }
    }

    if (preflightOutcome.status === 'STALE') {
      // Why: 취소/재시도 핸들러가 이미 직전 세대의 isPayRequested 락을 해제했으므로,
      // 구세대 코루틴이 isPayRequested.current = false를 덮어쓰면 신세대 VAN 결제의 중복 방지 뮤텍스가 파괴된다.
      return;
    }
    if (preflightOutcome.status === 'BLOCKED') {
      setErrorMsg(preflightOutcome.errorMessage);
      setPayStep('INSERT_CARD');
      isPayRequested.current = false;
      return;
    }
    let routedProvider = normalizeVanProvider(settings.providerType);
    let routedPort = sanitizeVanPort(
      settings.vcatPort,
      sanitizeVanPort(resolveDefaultVanPort(settings.providerType), 9099)
    );
    if (preflightOutcome.route?.terminal_id) {
      effectiveTerminalId = preflightOutcome.route.terminal_id;
      setActiveTerminalId(preflightOutcome.route.terminal_id);
      const routeProviderRaw = String(preflightOutcome.route.van_provider || settings.providerType || 'KCP');
      routedProvider = normalizeVanProvider(routeProviderRaw);
      const routeDefaultPort = sanitizeVanPort(resolveDefaultVanPort(routeProviderRaw), 9099);
      const mainProvider = normalizeVanProvider(settings.providerType);
      // Why([M-12] + [AUD-H04]): 서브 TID가 이종 VAN(예: 메인 KCP 9099 -> 서브 SMARTRO)이고 vcat_port 미지정 시
      // 메인 매장 포트로 오폴백하지 않고 해당 VAN 제조사 기본 포트(routeDefaultPort)를 사용하되,
      // 동일 VAN에서 vcat_port가 "" 또는 0으로 내려온 일반 커스텀 포트 매장은 settings.vcatPort 폴백을 유지한다.
      const rawRoutePort = preflightOutcome.route.vcat_port;
      const hasExplicitRoutePort =
        rawRoutePort !== undefined &&
        rawRoutePort !== null &&
        String(rawRoutePort).trim() !== '' &&
        Number(rawRoutePort) !== 0;
      const fallbackPortCandidate = hasExplicitRoutePort
        ? rawRoutePort
        : routedProvider === mainProvider
          ? settings.vcatPort
          : undefined;
      routedPort = sanitizeVanPort(fallbackPortCandidate, routeDefaultPort);
      kioskVanClient.setConfig({
        provider: routedProvider,
        providerType: String(preflightOutcome.route.van_provider || settings.providerType || ''),
        vcatPort: routedPort,
        terminalId: preflightOutcome.route.terminal_id,
      });
    }

    const isTaxFree = String(vatYn || 'Y').toUpperCase() === 'N';
    const vatAmt = isTaxFree ? 0 : Math.round(actualPayAmt / 11);
    const res = await startPayment({
      amount: actualPayAmt,
      productName,
      customerName: memberName,
      timeoutSeconds: KIOSK_VAN_APPROVAL_TIMEOUT_SEC,
      vatAmount: vatAmt,
      taxFreeAmount: isTaxFree ? actualPayAmt : 0,
      isTaxFree,
      terminalId: effectiveTerminalId || undefined,
      installmentMonths: effectiveInst,
    });

    // 🛡️ [B-03 / AUD-H01 FIX] startPayment 완료 직후 세대(execGenRef) 및 마운트(isMountedRef) 검증
    // 취소·옵션 변경·회원 변경·언마운트 이후 지연 VAN 승인(/vcat/last-approval 복구 포함)이 도착한 경우
    // 구세션 완료 콜백을 강행하지 않고 즉시 자동 망취소(실패 시 DLQ 보고)하여 고아 과금을 원천 차단한다.
    const normalizedAuthCode = String(res.auth_code || res.apprNo || '').trim();
    const isStaleAfterVan = !isMountedRef.current || execGenRef.current !== currentExecGen;
    if (isStaleAfterVan) {
      if (res.success && normalizedAuthCode && actualPayAmt > 0) {
        const staleTid = res.terminal_id || effectiveTerminalId || settings.terminalId || '';
        const staleApproval: CardApprovalResult = {
          ...res,
          auth_code: normalizedAuthCode,
          apprNo: normalizedAuthCode,
          terminal_id: staleTid,
          van_provider: res.van_provider ?? routedProvider,
          vcat_port: res.vcat_port ?? routedPort,
          installment_months: res.installment_months ?? effectiveInst,
        };
        PaymentOutboxManager.recordWalInFlight({
          storeCd: api.getStoreCd(),
          terminalId: staleTid,
          authCode: normalizedAuthCode,
          vanTrNo: res.van_tr_no,
          amount: actualPayAmt,
          purpose: 'STALE_APPROVAL_AUTO_REVERSAL',
          payload: {
            res_id: resId || null,
            member_no: memberNo || null,
            prod_cd: productCode || null,
            product_name: productName,
            approved_at: res.approved_at || '',
          },
        });
        await executeKioskAutoReversalStaleGuarded({
          cardApproval: staleApproval,
          payAmount: actualPayAmt,
          reason: '결제 취소·옵션 변경 또는 화면 이탈 이후 지연 승인 감지 자동 망취소',
          isTaxFree,
          vat: vatAmt,
          terminalId: staleTid,
          authCode: normalizedAuthCode,
          failNoticePrefix: '지연 승인된 카드 결제의',
        });
      }
      return;
    }

    if (res.success) {
      const committedTerminalId = res.terminal_id || effectiveTerminalId || settings.terminalId || '';
      const committedApproval: CardApprovalResult = {
        ...res,
        auth_code: normalizedAuthCode || res.auth_code,
        apprNo: normalizedAuthCode || res.apprNo,
        terminal_id: committedTerminalId,
        van_provider: res.van_provider ?? routedProvider,
        vcat_port: res.vcat_port ?? routedPort,
        installment_months: res.installment_months ?? effectiveInst,
      };
      // 🛡️ [Layer 4: WAL 선기록] 실물 카드 승인이 떨어지는 즉시 로컬 Outbox에 원거래 WAL 기록
      // 정전/강제종료(장비 OFF)가 800ms 대기 또는 백엔드 전산 등록 도중 발생하더라도 재기동 시 유실 없이 추적 가능
      if (normalizedAuthCode && actualPayAmt > 0) {
        PaymentOutboxManager.recordWalInFlight({
          storeCd: api.getStoreCd(),
          terminalId: committedTerminalId,
          authCode: normalizedAuthCode,
          vanTrNo: res.van_tr_no,
          amount: actualPayAmt,
          purpose: resId ? 'WEBHOOK_CONFIRM' : 'CARD_APPROVED_PENDING_COMMIT',
          endpoint: resId ? '/v1/kiosk/payment-webhook' : undefined,
          payload: {
            res_id: resId || null,
            member_no: memberNo || null,
            prod_cd: productCode || null,
            product_name: productName,
            issuer_name: res.issuer_name || '',
            card_no_masked: res.card_no_masked || '',
            approved_at: res.approved_at || '',
          },
        });
      }

      setAppNo(normalizedAuthCode || res.auth_code);
      setReceiptDate(res.approved_at);
      setCardIssuer(res.issuer_name || '신용카드');
      setMaskedCard(res.card_no_masked || '9410-****-****-****');
      setPayStep('PROCESSING');

      let isWebhookCommitted = false;
      try {
        if (resId) {
          const webhookRes = await api.processPaymentWebhook(resId, actualPayAmt, 'CARD', {
            ...committedApproval,
            couponNo: appliedCoupon?.coupon_no,
            couponDiscount: couponDiscountAmt,
            usedPoints: ptsUsed,
            gradeDiscountAmount: gradeDiscountAmt,
          });
          if (!webhookRes.success) {
            throw new Error(webhookRes.message);
          }
          isWebhookCommitted = true;
          PaymentOutboxManager.removeByAuthCode(normalizedAuthCode || res.auth_code, api.getStoreCd());
        } else {
          await new Promise((resolve) => setTimeout(resolve, 800));
          // 🛡️ [AUD-H01 FIX] 800ms 연출 대기 중 언마운트·세대 전환 시 완료 콜백 대신 즉시 자동 망취소 (in-flight 가드 + 실패 잠금 통일)
          if (!isMountedRef.current || execGenRef.current !== currentExecGen) {
            if (normalizedAuthCode && actualPayAmt > 0) {
              await executeKioskAutoReversalStaleGuarded({
                cardApproval: committedApproval,
                payAmount: actualPayAmt,
                reason: '결제 완료 직전 화면 이탈 감지 자동 망취소',
                isTaxFree,
                vat: vatAmt,
                terminalId: committedTerminalId,
                authCode: normalizedAuthCode,
                failNoticePrefix: '결제 이탈 직전 승인 건의',
              });
            }
            return;
          }
        }
        // Why(M-03, AUD-H01, B-01 & H-01): 부모 2PC 콜백 완료를 await하되,
        // resId 웹훅이 이미 DB 커밋된 이후(isWebhookCommitted)의 UI/후처리 예외는 절대 망취소 catch로 전파하지 않는다.
        let fulfilled = true;
        if (isWebhookCommitted) {
          try {
            fulfilled = await completePaymentOnce({
              apprNo: normalizedAuthCode || res.auth_code,
              tradeDate: res.approved_at,
              amount: actualPayAmt,
              usedPoints: ptsUsed,
              discountAmount: totalDiscount,
              couponNo: appliedCoupon?.coupon_no,
              couponDiscount: couponDiscountAmt,
              installmentMonths: res.installment_months ?? effectiveInst,
              cardApproval: committedApproval,
            });
          } catch (postCommitErr: unknown) {
            const msg = postCommitErr instanceof Error ? postCommitErr.message : String(postCommitErr);
            console.error('[PaymentTerminal] Post-webhook callback error (reversal skipped — already committed):', postCommitErr);
            recordKioskBlackBox('API_ERROR', '[POST_WEBHOOK_CALLBACK_ERR] 웹훅 확정 후 후처리 예외(망취소 차단)', msg);
            fulfilled = true;
          }
        } else {
          fulfilled = await completePaymentOnce({ 
            apprNo: normalizedAuthCode || res.auth_code, 
            tradeDate: res.approved_at, 
            amount: actualPayAmt, 
            usedPoints: ptsUsed,
            discountAmount: totalDiscount,
            couponNo: appliedCoupon?.coupon_no,
            couponDiscount: couponDiscountAmt,
            installmentMonths: res.installment_months ?? effectiveInst,
            cardApproval: committedApproval,
          });
        }
        if (isMountedRef.current) {
          // Why(P1-3): resId 웹훅이 이미 DB 커밋(isWebhookCommitted===true)된 뒤 부모 콜백이 false를 반환해도
          // INSERT_CARD로 복귀해 카드 2차 결제가 열리지 않도록 PRINT_RECEIPT로 강제 종결하고 블랙박스에 기록한다.
          if (isWebhookCommitted && !shouldTransitionToReceiptAfterFulfillment(fulfilled)) {
            recordKioskBlackBox(
              'API_ERROR',
              '[POST_WEBHOOK_FALSE_RETURN] 웹훅 커밋 이후 부모 콜백 false 반환(재결제 차단·완료 화면 전환)',
              `resId=${String(resId)}, apprNo=${normalizedAuthCode || res.auth_code}`
            );
            setPayStep('PRINT_RECEIPT');
          } else if (shouldTransitionToReceiptAfterFulfillment(fulfilled)) {
            setPayStep('PRINT_RECEIPT');
          } else {
            isPayRequested.current = false;
            setIsReadyToPay(false);
            setPayStep('INSERT_CARD');
          }
        }
      } catch (err: unknown) {
        const backendReason = err instanceof Error && err.message ? err.message : 'Webhook failed';
        // 🚨 [AUD-H02 FIX] 2-Phase Commit 보상 트랜잭션을 원거래 VAN/포트 격리 executeKioskAutoReversal로 단일 통합
        const reversalRes = await executeKioskAutoReversal({
          cardApproval: committedApproval,
          payAmount: actualPayAmt,
          reason: backendReason,
          isTaxFree,
          vat: vatAmt,
          terminalId: committedTerminalId,
          storeCd: api.getStoreCd(),
          memberNo: memberNo || null,
          prodCd: productCode || productName,
        });
        if (!isMountedRef.current) return;
        if (!reversalRes.success && reversalRes.reversalAttempted) {
          // Why(B-01): 자동 망취소 실패(DLQ 긴급 환불 접수) 시 동일 주문 재결제(이중 과금)를 원천 봉쇄하고 부모와 동기화한다.
          engageUnreversedChargeLock();
          setHasUnreversedChargeLock(true);
        }
        setErrorMsg(
          reversalRes.success
            ? '타석 배정 처리 실패로 카드 결제가 자동 취소(망취소)되었습니다. 카드를 회수해 주세요.'
            : '카드 승인은 완료되었으나 단말기 자동 취소에 실패하여 긴급 환불 접수되었습니다. 승인 영수증 지참 후 프런트에 문의해 주세요.'
        );
        setPayStep('INSERT_CARD');
        isPayRequested.current = false;
      }
    } else {
      setPayStep('INSERT_CARD');
      const errCode = res.errorCode || res.error_code;
      if (errCode === 'E_USER_CANCEL' || isSilentCancelRef.current) {
        isSilentCancelRef.current = false;
        setErrorMsg('');
      } else {
        const vanErrMsg = res.error_message || '결제가 승인되지 않았습니다. 카드를 다시 확인해 주세요.';
        setErrorMsg(vanErrMsg);
        api.writeKioskLog(
          'VAN_ERROR',
          `카드 단말기 승인 실패 (${errCode || 'ERR'}): ${vanErrMsg}`,
          memberNo || undefined
        ).catch((logErr: unknown) => {
          console.warn('[PaymentTerminal] VAN_ERROR log write failed:', logErr);
          recordKioskBlackBox(
            'PAYMENT',
            `[VAN_LOG_FALLBACK] ${errCode || 'ERR'}: ${vanErrMsg}`,
            logErr instanceof Error ? logErr.message : String(logErr)
          );
        });
      }
      isPayRequested.current = false;
    }
  }, [productName, productCode, memberName, memberNo, resId, gradeDiscountAmt, couponDiscountAmt, appliedCoupon, vatYn, businessUnitType, businessMerchantId, proId, settings, activeTerminalId, startPayment, completePaymentOnce, effectiveUnreversedChargeLock]);

  const handleStartPayment = () => {
    if (effectiveUnreversedChargeLock) return;
    if (isLateReversalInFlightRef.current) return;
    setIsReadyToPay(true);
    handleExecutePayment(finalCardAmt, clampedUsedPoints, effectiveInstallmentMonths);
  };

  const handleBackToOptions = () => {
    if (effectiveUnreversedChargeLock) return;
    execGenRef.current += 1;
    setIsPreflightPending(false);
    if (isPayRequested.current) {
      isSilentCancelRef.current = true;
      cancelPayment();
      isPayRequested.current = false;
    }
    setErrorMsg('');
    setIsReadyToPay(false);
  };

  // Why: 지연 승인 망취소 진행 중에는 언마운트 이탈을 차단하고,
  //      미취소 고아 결제 잠금 상태에서는 장바구니·회원인증 유지 복귀(onCancel) 대신 무조건 홈 초기화(onUnreversedExit)로 라우팅한다.
  const handleUserCancel = () => {
    if (isLateReversalInFlightRef.current) return;
    execGenRef.current += 1;
    setIsPreflightPending(false);
    isPayRequested.current = false;
    isSilentCancelRef.current = true;
    cancelPayment();
    if (effectiveUnreversedChargeLock && onUnreversedExit) {
      onUnreversedExit();
      return;
    }
    onCancel();
  };

  const isCompactGuestSmallPayment = !memberNo && !canSelectInstallment && finalCardAmt > 0;

  const hasBayTarget =
    (assignedBayNos && assignedBayNos.length > 0) ||
    (assignedBayNo !== undefined && assignedBayNo !== null);
  const paymentBayPreview = hasBayTarget
    ? TimeMaster.buildBayAllocationPreview({
        bay: selectedBay,
        bays,
        bayNoFallback: assignedBayNo,
        bayNos: assignedBayNos,
        durationMin: selectedDurationMin ?? null,
        prepareMin,
        storeCloseTime,
        storeOpenTime,
        isStore24h,
        storeBreakTimes,
        now,
      })
    : null;

  return (
    <div 
      style={{
        width: '100%',
        height: '100%',
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-start',
        fontFamily: '"SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        color: 'var(--kiosk-ink, #0F241D)',
        boxSizing: 'border-box',
        overflowY: 'auto',
        position: 'relative',
        padding: '20px 0 120px 0'
      }}
    >
      {/* =========================================================================
          [1단계] 결제 옵션 확인 (애플 미니멀 중앙 플로팅 시트 - 960px 확장 & 1.25x 스케일업 뷰)
         ========================================================================= */}
      {payStep === 'INSERT_CARD' && !isReadyToPay && (
        <div
          style={{
            width: '100%',
            maxWidth: '960px',
            margin: 'auto 0',
            background: '#ffffff',
            borderRadius: '40px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            boxShadow: '0 28px 70px rgba(0, 0, 0, 0.09), 0 4px 18px rgba(0, 0, 0, 0.04)',
            padding: '44px 48px',
            display: 'flex',
            flexDirection: 'column',
            gap: '24px',
            boxSizing: 'border-box',
            position: 'relative'
          }}
        >
          {/* 상단 타이틀 & 캡슐 네비게이션 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexShrink: 0
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '18px' }}>
              <div
                style={{
                  width: '58px',
                  height: '58px',
                  borderRadius: '50%',
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <CreditCard size={28} color="var(--kiosk-ink, #0F241D)" />
              </div>
              <div>
                <h1
                  style={{
                    fontSize: '34px',
                    fontWeight: 900,
                    color: 'var(--kiosk-ink, #0F241D)',
                    margin: 0,
                    letterSpacing: '-0.6px'
                  }}
                >
                  결제 금액 확인
                </h1>
                <p
                  style={{
                    fontSize: '17px',
                    color: 'var(--kiosk-ink-muted, #6A7570)',
                    fontWeight: 600,
                    margin: '4px 0 0 0'
                  }}
                >
                  주문 내역과 결제 옵션을 확인해 주세요.
                </p>
              </div>
            </div>

            {!isProcessing && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={handleUserCancel}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    height: '56px',
                    padding: '0 26px',
                    borderRadius: '999px',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontSize: '18px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <ArrowLeft size={20} strokeWidth={2.4} />
                  이전 단계
                </button>
                <button
                  type="button"
                  aria-label="취소"
                  onClick={handleUserCancel}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '56px',
                    height: '56px',
                    borderRadius: '50%',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    color: 'var(--kiosk-ink, #0F241D)',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <X size={26} strokeWidth={2.4} />
                </button>
              </div>
            )}
          </div>

          {/* 에러 배너 */}
          {errorMsg && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '18px',
                padding: '16px 22px',
                color: '#b91c1c',
                fontSize: '17px',
                fontWeight: 800,
                display: 'flex',
                alignItems: 'center',
                gap: '12px'
              }}
            >
              <ShieldAlert size={22} color="#b91c1c" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* 주문 정보 요약 바 — 타석 배정 결제 시 AssetSelectModal 동일 2열 Double-Check 티켓 + 상품·금액 바 */}
          {paymentBayPreview ? (
            <div
              style={{
                background: paymentBayPreview.isWaitlist ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-mint-wash, #F0F7F3)',
                borderRadius: '26px',
                border: paymentBayPreview.isWaitlist ? '2px solid #f59e0b' : '2px solid #10b981',
                padding: '18px 22px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                boxSizing: 'border-box',
              }}
            >
              {/* 상단: 순백 2열 배정 타석 & 이용 예정 시간 티켓 */}
              <div
                style={{
                  background: '#ffffff',
                  borderRadius: '18px',
                  padding: '18px 24px',
                  border: paymentBayPreview.isWaitlist ? '2px solid var(--kiosk-accent-border, #DEC08F)' : '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '20px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)' }}>배정 타석</span>
                    <span
                      data-testid="payment-allocation-mode-badge"
                      style={{
                        fontSize: '14px',
                        fontWeight: 900,
                        color: '#ffffff',
                        background: paymentBayPreview.isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)',
                        padding: '3px 11px',
                        borderRadius: '999px',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {paymentBayPreview.modeBadgeText}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: assignedBayNos && assignedBayNos.length > 1 ? '26px' : '38px',
                      fontWeight: 950,
                      color: 'var(--kiosk-ink, #0F241D)',
                      letterSpacing: '-1px',
                      lineHeight: 1.15,
                      fontVariantNumeric: 'tabular-nums',
                      whiteSpace: assignedBayNos && assignedBayNos.length > 1 ? 'normal' : 'nowrap',
                      wordBreak: 'keep-all',
                    }}
                  >
                    {(assignedBayNos && assignedBayNos.length > 1)
                      ? `${assignedBayNos.join(', ')}번 타석 (${assignedBayNos.length}석)`
                      : paymentBayPreview.bayWithFloorLabel}
                  </div>
                </div>

                <div style={{ width: '1px', height: '60px', background: '#e5e7eb', flexShrink: 0 }} />

                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center', textAlign: 'right', gap: '6px', minWidth: 0 }}>
                  {paymentBayPreview.endHhmm ? (
                    <KioskTimeRangeDisplay
                      start={paymentBayPreview.startHhmm}
                      end={paymentBayPreview.endHhmm}
                      lang="KO"
                      ariaLabel={`이용 예정 ${paymentBayPreview.timeRangeLabel}`}
                      digitFontSize={38}
                      crossPeriodDigitFontSize={28}
                      badgeFontSize={17}
                      fontWeight={950}
                      color={paymentBayPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)'}
                    />
                  ) : (
                    <div
                      style={{
                        fontSize: '34px',
                        fontWeight: 950,
                        color: paymentBayPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)',
                        letterSpacing: '-0.8px',
                        lineHeight: 1.05,
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {paymentBayPreview.timeRangeLabel}
                    </div>
                  )}
                  {paymentBayPreview.effectiveDurationMin && (
                    <span style={{ fontSize: '17px', fontWeight: 800, color: '#4b5563', whiteSpace: 'nowrap' }}>
                      ({paymentBayPreview.effectiveDurationMin}분
                      {paymentBayPreview.prepareMin > 0 ? ` + 준비 ${paymentBayPreview.prepareMin}분` : ''})
                    </span>
                  )}
                </div>
              </div>

              {/* 하단: 선택 상품명 + 기준 금액 */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '16px',
                  padding: '2px 6px',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '25px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.5px' }}>
                    {productName}
                  </div>
                  <div
                    data-testid="payment-product-spec-summary"
                    style={{
                      fontSize: '16px',
                      color: productSpecSummary ? 'var(--kiosk-ink-mid, #2E3A35)' : 'var(--kiosk-ink-sub, #5A6862)',
                      fontWeight: 700,
                      marginTop: '3px',
                      lineHeight: 1.35,
                    }}
                  >
                    {(() => {
                      const sanitizedSpec = productSpecSummary
                        ? (paymentBayPreview.isWaitlist
                            ? productSpecSummary.replace(/당일\s*1회\s*즉시\s*배정/g, '당일 1회 대기 예약').replace(/즉시\s*배정/g, '대기 예약')
                            : productSpecSummary)
                        : '';
                      if (assignedBayNos && assignedBayNos.length > 0) {
                        return `동반자 그룹 (${assignedBayNos.length}석)${sanitizedSpec ? ` · ${sanitizedSpec}` : ''}`;
                      }
                      return sanitizedSpec || `${paymentBayPreview.modeActionLabel} · 타석 이용권`;
                    })()}
                  </div>
                </div>

                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                    기준 금액
                  </div>
                  <div style={{ fontSize: '32px', fontWeight: 950, color: 'var(--kiosk-ink, #0F241D)', marginTop: '2px', letterSpacing: '-0.8px', fontVariantNumeric: 'tabular-nums' }}>
                    {amount.toLocaleString()} <span style={{ fontSize: '20px', fontWeight: 700 }}>원</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div
              data-testid="payment-order-summary-card"
              style={{
                background: 'linear-gradient(135deg, var(--kiosk-sage-bg, #E3F2EA) 0%, #ffffff 55%, var(--kiosk-mint-wash, #F0F7F3) 100%)',
                borderRadius: '24px',
                border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                boxShadow: '0 10px 26px rgba(5, 150, 105, 0.10), inset 0 1px 0 #ffffff',
                padding: '22px 28px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '20px',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '18px', minWidth: 0 }}>
                {(() => {
                  const isMultiCart = Array.isArray(cartItems) && cartItems.length >= 2;
                  const safeQty = isMultiCart
                    ? cartItems.reduce((sum, line) => sum + Math.max(1, line.quantity), 0)
                    : Math.max(1, Math.floor(Number(quantity) || 1));
                  const normProdCat = String(productCategory || '').trim().toUpperCase();
                  const isRetailItem = isMultiCart || ['RETAIL', 'GOODS', 'FNB', 'F&B', 'PRODUCT', 'ITEM', 'GENERAL'].includes(normProdCat);
                  const resolvedUnitPrice =
                    typeof unitPrice === 'number' && Number.isFinite(unitPrice) && unitPrice > 0
                      ? unitPrice
                      : Math.round(amount / safeQty);
                  return (
                    <>
                      <span
                        style={{
                          background: 'linear-gradient(135deg, var(--kiosk-primary, #143B2E) 0%, var(--kiosk-primary, #143B2E) 100%)',
                          color: '#ffffff',
                          fontSize: '17px',
                          fontWeight: 900,
                          padding: '11px 18px',
                          borderRadius: '14px',
                          letterSpacing: '-0.3px',
                          boxShadow: '0 6px 14px rgba(5, 150, 105, 0.24)',
                          flexShrink: 0,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {(assignedLockerNo !== undefined && assignedLockerNo !== null)
                          ? `${assignedLockerNo}호 라카`
                          : isMultiCart
                            ? `장바구니 ${safeQty}개`
                            : isRetailItem
                              ? (safeQty > 1 ? `상품 ×${safeQty}` : '일반 상품')
                              : '이용권'}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '30px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.6px', display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                          <span>{productName}</span>
                          {!isMultiCart && safeQty > 1 && (
                            <span
                              data-testid="payment-quantity-badge"
                              style={{ fontSize: '21px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', fontVariantNumeric: 'tabular-nums' }}
                            >
                              × {safeQty}개
                            </span>
                          )}
                        </div>
                        <div
                          data-testid="payment-product-spec-summary"
                          style={{
                            fontSize: '16px',
                            color: 'var(--kiosk-ink-mid, #2E3A35)',
                            fontWeight: 700,
                            marginTop: '4px',
                            lineHeight: 1.4,
                          }}
                        >
                          {isMultiCart
                            ? (productSpecSummary || cartItems.map((i) => `${i.name} ×${i.quantity}`).join(' · '))
                            : isRetailItem
                              ? (safeQty > 1
                                  ? `단가 ${resolvedUnitPrice.toLocaleString()}원 × ${safeQty}개 · 결제 후 카운터 수령`
                                  : '매장 현장 구매 상품 · 결제 후 카운터 수령')
                              : (productSpecSummary || '정규 이용권')}
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>

              <div
                style={{
                  textAlign: 'right',
                  flexShrink: 0,
                  paddingLeft: '24px',
                  borderLeft: '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                }}
              >
                <div style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)' }}>
                  주문 금액
                </div>
                <div style={{ fontSize: '38px', fontWeight: 950, color: 'var(--kiosk-primary, #143B2E)', marginTop: '2px', letterSpacing: '-0.9px', fontVariantNumeric: 'tabular-nums', lineHeight: 1.08 }}>
                  {amount.toLocaleString()} <span style={{ fontSize: '22px', fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)' }}>원</span>
                </div>
              </div>
            </div>
          )}

          {/* 회원 인증 & 포인트 (인라인 컴팩트 바) */}
          <div
            style={{
              background: 'var(--kiosk-canvas, #F5F3EC)',
              borderRadius: '24px',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              padding: '22px 26px',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
              boxSizing: 'border-box'
            }}
          >
            {!memberNo ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                  <div
                    style={{
                      width: '50px',
                      height: '50px',
                      borderRadius: '50%',
                      background: '#ffffff',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--kiosk-ink, #0F241D)',
                      flexShrink: 0
                    }}
                  >
                    <UserCheck size={24} />
                  </div>
                  <div>
                    <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                      회원 정보 및 혜택 조회
                    </div>
                    <div style={{ fontSize: '16px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600 }}>
                      회원으로 이용하시려면 인증을 진행해 주세요.
                    </div>
                  </div>
                </div>

                {onRequestMemberAuth && (
                  <button
                    type="button"
                    data-testid="payment-member-auth-btn"
                    disabled={isProcessing}
                    onClick={() => {
                      execGenRef.current += 1;
                      if (isPayRequested.current) {
                        isSilentCancelRef.current = true;
                        cancelPayment();
                        isPayRequested.current = false;
                      }
                      onRequestMemberAuth();
                    }}
                    style={{
                      height: '56px',
                      padding: '0 28px',
                      borderRadius: '999px',
                      background: 'var(--kiosk-ink, #0F241D)',
                      border: 'none',
                      color: '#ffffff',
                      fontSize: '18px',
                      fontWeight: 800,
                      cursor: isProcessing ? 'not-allowed' : 'pointer',
                      opacity: isProcessing ? 0.5 : 1,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      boxShadow: '0 4px 14px rgba(0,0,0,0.12)',
                      flexShrink: 0,
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <UserCheck size={22} />
                    <span>회원 인증 / 로그인</span>
                  </button>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <span style={{ fontSize: '22px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
                      {maskDisplayName(memberName, '회원')} 님
                    </span>
                    <span
                      style={{
                        fontSize: '14px',
                        fontWeight: 800,
                        color: 'var(--kiosk-primary, #143B2E)',
                        background: 'var(--kiosk-sage-bg, #E3F2EA)',
                        border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                        padding: '4px 12px',
                        borderRadius: '999px'
                      }}
                    >
                      인증 완료
                    </span>
                    {onReauthenticate && (
                      <button
                        type="button"
                        data-testid="payment-reauthenticate-btn"
                        disabled={isProcessing}
                        onClick={() => {
                          execGenRef.current += 1;
                          if (isPayRequested.current) {
                            isSilentCancelRef.current = true;
                            cancelPayment();
                            isPayRequested.current = false;
                          }
                          onReauthenticate();
                        }}
                        style={{
                          height: '36px',
                          padding: '0 14px',
                          borderRadius: '999px',
                          background: '#ffffff',
                          border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                          color: 'var(--kiosk-ink-mid, #2E3A35)',
                          fontSize: '14px',
                          fontWeight: 800,
                          cursor: isProcessing ? 'not-allowed' : 'pointer',
                          opacity: isProcessing ? 0.5 : 1,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        회원 변경
                      </button>
                    )}
                  </div>
                  {discountRate > 0 && (
                    <span style={{ fontSize: '16px', fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)' }}>
                      ✨ 등급할인 {discountRate}% (-{gradeDiscountAmt.toLocaleString()}원)
                    </span>
                  )}
                </div>

                {/* 포인트 바 */}
                <div
                  style={{
                    background: '#ffffff',
                    borderRadius: '18px',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    padding: '16px 22px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '18px'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
                    <div>
                      <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 700 }}>보유 포인트</span>
                      <div style={{ fontSize: '22px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginTop: '2px' }}>
                        {safeMemberPoint.toLocaleString()} P
                      </div>
                    </div>
                    <div style={{ width: '1px', height: '30px', background: 'var(--kiosk-border, #DDD8CA)' }} />
                    <div>
                      <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 700 }}>사용 포인트 (1,000P 단위)</span>
                      <div style={{ fontSize: '22px', fontWeight: 900, color: clampedUsedPoints > 0 ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-muted, #6A7570)', marginTop: '2px' }}>
                        -{clampedUsedPoints.toLocaleString()} P
                      </div>
                    </div>
                  </div>

                  {safeMemberPoint >= POINT_USE_UNIT && targetPayAmt >= POINT_USE_UNIT ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <button
                        type="button"
                        data-testid="use-all-points-btn"
                        onClick={handleUseAllPoints}
                        style={{
                          height: '48px',
                          padding: '0 20px',
                          borderRadius: '999px',
                          background: 'var(--kiosk-ink, #0F241D)',
                          color: '#ffffff',
                          fontSize: '16px',
                          fontWeight: 800,
                          border: 'none',
                          cursor: 'pointer'
                        }}
                      >
                        전액 사용
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddPoints(1000)}
                        style={{ height: '48px', padding: '0 14px', borderRadius: '999px', background: 'var(--kiosk-canvas, #F5F3EC)', border: '1px solid var(--kiosk-border-strong, #CCC6B6)', fontWeight: 700, fontSize: '15px', cursor: 'pointer' }}
                      >
                        +1천
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddPoints(5000)}
                        style={{ height: '48px', padding: '0 14px', borderRadius: '999px', background: 'var(--kiosk-canvas, #F5F3EC)', border: '1px solid var(--kiosk-border-strong, #CCC6B6)', fontWeight: 700, fontSize: '15px', cursor: 'pointer' }}
                      >
                        +5천
                      </button>
                      <button
                        type="button"
                        onClick={() => setUsedPoints(0)}
                        style={{ height: '48px', padding: '0 14px', borderRadius: '999px', background: '#ffffff', border: '1px solid #fecaca', color: '#ff3b30', fontWeight: 700, fontSize: '15px', cursor: 'pointer' }}
                      >
                        초기화
                      </button>
                    </div>
                  ) : memberPoint > 0 ? (
                    <span
                      style={{
                        fontSize: '14px',
                        fontWeight: 700,
                        color: 'var(--kiosk-ink-muted, #6A7570)',
                        background: 'var(--kiosk-canvas, #F5F3EC)',
                        border: '1px solid var(--kiosk-border, #DDD8CA)',
                        padding: '6px 14px',
                        borderRadius: '999px'
                      }}
                    >
                      1,000 P 이상부터 1,000 P 단위로 사용 가능
                    </span>
                  ) : null}
                </div>
              </div>
            )}
          </div>

          {/* 쿠폰 & 할부 그리드 (비회원 5만원 미만 Express 또는 allowCoupon=false 시 불필요 패널 생략) */}
          {(allowCoupon || !isCompactGuestSmallPayment) && (
          <div
            data-testid={isCompactGuestSmallPayment ? 'payment-express-compact-grid' : 'payment-full-options-grid'}
            style={{
              display: 'grid',
              gridTemplateColumns: !allowCoupon || isCompactGuestSmallPayment ? '1fr' : '1fr 1fr',
              gap: '20px',
            }}
          >
            {/* 할인 쿠폰 */}
            {allowCoupon && (
            <div
              style={{
                background: 'var(--kiosk-canvas, #F5F3EC)',
                borderRadius: '24px',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                padding: isCompactGuestSmallPayment ? '18px 22px' : '22px 24px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: '12px',
                boxSizing: 'border-box'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Ticket size={22} color="var(--kiosk-ink, #0F241D)" />
                  <span>할인 쿠폰</span>
                </div>
                {memberNo ? (
                  <span
                    data-testid="member-coupon-count-badge"
                    style={{
                      fontSize: '14px',
                      fontWeight: 800,
                      color: memberCoupons.length > 0 ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-muted, #6A7570)',
                      background: memberCoupons.length > 0 ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                      border: `1px solid ${memberCoupons.length > 0 ? 'var(--kiosk-sage-border-soft, #9CCAB3)' : 'var(--kiosk-border, #DDD8CA)'}`,
                      padding: '4px 12px',
                      borderRadius: '999px'
                    }}
                  >
                    {isLoadingMemberCoupons ? '쿠폰 조회 중...' : `보유 쿠폰 ${memberCoupons.length}장`}
                  </span>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {isCompactGuestSmallPayment && (
                      <span
                        style={{
                          fontSize: '14px',
                          fontWeight: 800,
                          color: 'var(--kiosk-ink-mid, #2E3A35)',
                          background: '#ffffff',
                          border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          padding: '4px 12px',
                          borderRadius: '999px',
                        }}
                      >
                        일시불 결제
                      </span>
                    )}
                    <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600 }}>
                      바코드 스캔 / 입력
                    </span>
                  </div>
                )}
              </div>

              {appliedCoupon ? (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    background: '#ffffff',
                    padding: '16px 20px',
                    borderRadius: '16px',
                    border: '2px solid var(--kiosk-primary, #143B2E)'
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1, paddingRight: '12px' }}>
                    <div style={{ fontSize: '17px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {appliedCoupon.coupon_nm || appliedCoupon.coupon_name || '할인 쿠폰'}
                    </div>
                    <div style={{ fontSize: '15px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800, marginTop: '3px' }}>
                      -{couponDiscountAmt.toLocaleString()}원 할인 적용됨
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="remove-coupon-btn"
                    onClick={handleRemoveCoupon}
                    style={{
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      color: '#ff3b30',
                      borderRadius: '999px',
                      height: '44px',
                      padding: '0 18px',
                      fontSize: '15px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0
                    }}
                  >
                    취소 ✕
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {/* 🎟️ 회원 보유 쿠폰 1-Touch 선택 리스트 */}
                  {memberNo && memberCoupons.length > 0 && (
                    <div
                      data-testid="member-coupon-list"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        maxHeight: '148px',
                        overflowY: 'auto',
                        paddingRight: '2px'
                      }}
                    >
                      {memberCoupons.map((cpn) => {
                        const cpnNo = cpn.coupon_no || cpn.code || '';
                        const cpnName = cpn.coupon_nm || cpn.coupon_name || '할인 쿠폰';
                        const isRate = isPercentKioskCoupon(cpn);
                        const val = Number(cpn.benefit_val ?? (isRate ? cpn.discount_rate : cpn.discount_amount) ?? 0);
                        const benefitText = isRate ? `${val}% 할인` : `${val.toLocaleString()}원 할인`;
                        const elig = checkCouponEligibility(cpn);
                        return (
                          <button
                            key={cpnNo}
                            type="button"
                            data-testid={`select-member-coupon-${cpnNo}`}
                            disabled={!elig.eligible}
                            onClick={() => handleSelectMemberCoupon(cpn)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '12px 16px',
                              borderRadius: '14px',
                              background: '#ffffff',
                              border: elig.eligible ? '2px solid var(--kiosk-border-strong, #CCC6B6)' : '1px solid var(--kiosk-border, #DDD8CA)',
                              opacity: elig.eligible ? 1 : 0.55,
                              cursor: elig.eligible ? 'pointer' : 'not-allowed',
                              textAlign: 'left',
                              transition: 'all 0.15s ease'
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1, paddingRight: '10px' }}>
                              <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {cpnName}
                              </div>
                              <div style={{ fontSize: '14px', fontWeight: 700, color: elig.eligible ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-muted, #6A7570)', marginTop: '2px' }}>
                                {elig.eligible ? benefitText : `${benefitText} · ${elig.reason}`}
                              </div>
                            </div>
                            <span
                              style={{
                                height: '36px',
                                padding: '0 14px',
                                borderRadius: '999px',
                                background: elig.eligible ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-border, #DDD8CA)',
                                color: elig.eligible ? '#ffffff' : 'var(--kiosk-ink-muted, #6A7570)',
                                fontSize: '14px',
                                fontWeight: 800,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                              }}
                            >
                              {elig.eligible ? '선택' : '불가'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <input
                        type="text"
                        inputMode="none"
                        autoComplete="off"
                        spellCheck={false}
                        data-testid="coupon-code-input"
                        value={couponCode}
                        onClick={() => setIsCouponKeyboardOpen(true)}
                        onFocus={() => {
                          setIsCouponKeyboardOpen(true);
                          if (isPayRequested.current && (vanState === 'WAITING_CARD' || vanState === 'READY')) {
                            execGenRef.current += 1;
                            isSilentCancelRef.current = true;
                            cancelPayment();
                            isPayRequested.current = false;
                            setIsReadyToPay(false);
                            setErrorMsg('');
                          }
                        }}
                        onChange={(e) => {
                          setCouponCode(e.target.value.toUpperCase());
                          if (isPayRequested.current && (vanState === 'WAITING_CARD' || vanState === 'READY')) {
                            execGenRef.current += 1;
                            isSilentCancelRef.current = true;
                            cancelPayment();
                            isPayRequested.current = false;
                            setIsReadyToPay(false);
                            setErrorMsg('');
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            setIsCouponKeyboardOpen(false);
                            void handleVerifyCoupon();
                          }
                        }}
                        placeholder="쿠폰 번호 터치 입력 또는 바코드 스캔"
                        style={{
                          flex: 1,
                          height: '56px',
                          padding: '0 18px',
                          borderRadius: '14px',
                          border: isCouponKeyboardOpen ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          fontSize: '17px',
                          fontWeight: 700,
                          outline: 'none',
                          background: '#ffffff',
                          color: 'var(--kiosk-ink, #0F241D)'
                        }}
                      />
                      <button
                        type="button"
                        data-testid="apply-coupon-btn"
                        onClick={() => {
                          setIsCouponKeyboardOpen(false);
                          void handleVerifyCoupon();
                        }}
                        disabled={isVerifyingCoupon || !couponCode.trim()}
                        style={{
                          padding: '0 24px',
                          height: '56px',
                          borderRadius: '14px',
                          background: couponCode.trim() ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-border, #DDD8CA)',
                          color: couponCode.trim() ? '#ffffff' : '#8e8e93',
                          fontSize: '17px',
                          fontWeight: 800,
                          border: 'none',
                          cursor: couponCode.trim() ? 'pointer' : 'default',
                          flexShrink: 0
                        }}
                      >
                        {isVerifyingCoupon ? '확인 중' : '적용'}
                      </button>
                    </div>
                    {isCouponKeyboardOpen && (
                      <div style={{ marginTop: '12px' }}>
                        <VirtualKeyboard
                          mode="COUPON_CODE"
                          uppercase={true}
                          compact={true}
                          docked={true}
                          label="쿠폰 번호"
                          maxLength={32}
                          value={couponCode}
                          onChange={(val) => {
                            setCouponCode(val);
                            if (isPayRequested.current && (vanState === 'WAITING_CARD' || vanState === 'READY')) {
                              execGenRef.current += 1;
                              isSilentCancelRef.current = true;
                              cancelPayment();
                              isPayRequested.current = false;
                              setIsReadyToPay(false);
                              setErrorMsg('');
                            }
                          }}
                          onClose={() => setIsCouponKeyboardOpen(false)}
                        />
                      </div>
                    )}
                    {couponError && (
                      <div style={{ fontSize: '14px', color: '#ff3b30', fontWeight: 700, marginTop: '8px' }}>
                        ⚠️ {couponError}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
            )}

            {/* 신용카드 할부 (비회원 5만원 미만 Express 뷰에서는 1줄 캡슐로 축약 완료) */}
            {!isCompactGuestSmallPayment && (
            <div
              data-testid={canSelectInstallment ? 'installment-selector-panel' : undefined}
              style={{
                background: 'var(--kiosk-canvas, #F5F3EC)',
                borderRadius: '24px',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                padding: '22px 24px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-start',
                gap: '16px',
                boxSizing: 'border-box'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <CreditCard size={22} color="var(--kiosk-ink, #0F241D)" />
                  <span>신용카드 할부</span>
                </div>
                <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600 }}>
                  5만원 이상 선택 가능
                </span>
              </div>

              {canSelectInstallment ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
                  {INSTALLMENT_MONTH_OPTIONS.map((months) => {
                    const isSelected = effectiveInstallmentMonths === months;
                    const label = months === 0 ? '일시불' : `${months}개월`;
                    return (
                      <button
                        key={months}
                        type="button"
                        data-testid={`installment-option-${months}`}
                        onClick={() => setInstallmentMonths(months)}
                        style={{
                          height: '54px',
                          borderRadius: '14px',
                          border: isSelected ? '2px solid var(--kiosk-ink, #0F241D)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          background: isSelected ? 'var(--kiosk-ink, #0F241D)' : '#ffffff',
                          color: isSelected ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
                          fontSize: '17px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div
                  style={{
                    height: '56px',
                    background: '#ffffff',
                    borderRadius: '14px',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    padding: '0 18px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between'
                  }}
                >
                  <span style={{ fontSize: '17px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                    일시불 결제
                  </span>
                  <span style={{ fontSize: '15px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600 }}>
                    (50,000원 이상 시 할부 가능)
                  </span>
                </div>
              )}
            </div>
            )}
          </div>
          )}

          {/* 정산 내역 및 최종 결제 독 */}
          <div
            style={{
              borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
              paddingTop: '22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '18px'
            }}
          >
            {/* 금액 요약 바 (등급할인 0원 시 3열 동적 최적화, 등급할인 활성 시 4열) */}
            <div
              data-testid="payment-summary-breakdown-grid"
              style={{
                display: 'grid',
                gridTemplateColumns: gradeDiscountAmt > 0 ? 'repeat(4, 1fr)' : 'repeat(3, 1fr)',
                gap: '12px'
              }}
            >
              <div style={{ background: 'var(--kiosk-canvas, #F5F3EC)', borderRadius: '16px', padding: '16px 22px', border: '1px solid var(--kiosk-border, #DDD8CA)' }}>
                <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-muted, #6A7570)' }}>정상 금액</div>
                <div style={{ fontSize: '22px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginTop: '4px' }}>
                  {amount.toLocaleString()} 원
                </div>
              </div>

              {gradeDiscountAmt > 0 && (
                <div style={{ background: 'var(--kiosk-canvas, #F5F3EC)', borderRadius: '16px', padding: '16px 22px', border: '1px solid var(--kiosk-border, #DDD8CA)' }}>
                  <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-muted, #6A7570)' }}>등급 할인</div>
                  <div style={{ fontSize: '22px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', marginTop: '4px' }}>
                    - {gradeDiscountAmt.toLocaleString()} 원
                  </div>
                </div>
              )}

              <div style={{ background: 'var(--kiosk-canvas, #F5F3EC)', borderRadius: '16px', padding: '16px 22px', border: '1px solid var(--kiosk-border, #DDD8CA)' }}>
                <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-muted, #6A7570)' }}>쿠폰 할인</div>
                <div style={{ fontSize: '22px', fontWeight: 900, color: couponDiscountAmt > 0 ? 'var(--kiosk-primary, #143B2E)' : '#8e8e93', marginTop: '4px' }}>
                  - {couponDiscountAmt.toLocaleString()} 원
                </div>
              </div>

              <div style={{ background: 'var(--kiosk-canvas, #F5F3EC)', borderRadius: '16px', padding: '16px 22px', border: '1px solid var(--kiosk-border, #DDD8CA)' }}>
                <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-muted, #6A7570)' }}>포인트 사용</div>
                <div style={{ fontSize: '22px', fontWeight: 900, color: clampedUsedPoints > 0 ? 'var(--kiosk-primary, #143B2E)' : '#8e8e93', marginTop: '4px' }}>
                  - {clampedUsedPoints.toLocaleString()} P
                </div>
              </div>
            </div>

            {/* 결제 최종 바 */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingTop: '6px'
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '17px', fontWeight: 800, color: 'var(--kiosk-ink-muted, #6A7570)' }}>
                    최종 결제 금액
                  </span>
                  <span
                    style={{
                      fontSize: '15px',
                      fontWeight: 800,
                      color: 'var(--kiosk-ink, #0F241D)',
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      padding: '4px 12px',
                      borderRadius: '999px'
                    }}
                  >
                    {finalCardAmt === 0
                      ? '0원 승인'
                      : effectiveInstallmentMonths > 0
                        ? `${effectiveInstallmentMonths}개월 할부`
                        : '일시불'}
                  </span>
                </div>
                <div style={{ fontSize: '54px', fontWeight: 950, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-1.5px', lineHeight: 1.1, marginTop: '4px' }}>
                  {finalCardAmt.toLocaleString()} <span style={{ fontSize: '28px', fontWeight: 800 }}>원</span>
                </div>
              </div>

              <button
                type="button"
                data-testid="start-card-payment-btn"
                onClick={handleStartPayment}
                className={`decision-tactile-btn payment-tactile-btn ${
                  finalCardAmt === 0
                    ? 'decision-btn-emerald'
                    : paymentBayPreview?.isWaitlist
                      ? 'decision-btn-amber'
                      : 'decision-btn-blue'
                }`}
                style={{ '--decision-sheen-delay': '0.3s' } as React.CSSProperties}
              >
                <span
                  style={{
                    position: 'relative',
                    zIndex: 2,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '3px',
                  }}
                >
                  {paymentBayPreview && (
                    <span
                      style={{
                        fontSize: '15px',
                        fontWeight: 800,
                        opacity: 0.94,
                        letterSpacing: '-0.2px',
                        lineHeight: 1.15,
                        whiteSpace: 'nowrap',
                        maxWidth: '460px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {(assignedBayNos && assignedBayNos.length > 1)
                        ? `${assignedBayNos.join(', ')}번 타석 (${assignedBayNos.length}석)`
                        : paymentBayPreview.bayWithFloorLabel}
                      {paymentBayPreview.timeRangeLabel ? ` · ${paymentBayPreview.timeRangeLabel}` : ''}
                    </span>
                  )}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', fontSize: '24px', fontWeight: 900, lineHeight: 1.15 }}>
                    {finalCardAmt === 0 ? (
                      <>
                        <CheckCircle2 size={25} />
                        <span>0원 결제 완료하기</span>
                      </>
                    ) : (
                      <>
                        <CreditCard size={25} />
                        <span>{finalCardAmt.toLocaleString()}원 카드 결제 시작</span>
                      </>
                    )}
                  </span>
                </span>
                <ArrowRight
                  size={27}
                  strokeWidth={3}
                  className="decision-btn-arrow"
                  aria-hidden="true"
                  style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          [2단계] 단말기 연동 및 IC 카드 투입 몰입 화면 (940px 확장 뷰)
         ========================================================================= */}
      {payStep === 'INSERT_CARD' && isReadyToPay && (
        <div
          style={{
            width: '100%',
            maxWidth: '940px',
            margin: 'auto 0',
            background: '#ffffff',
            borderRadius: '36px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            boxShadow: '0 28px 70px rgba(0, 0, 0, 0.09), 0 4px 18px rgba(0, 0, 0, 0.04)',
            padding: '44px 48px',
            display: 'flex',
            flexDirection: 'column',
            gap: '24px',
            boxSizing: 'border-box'
          }}
        >
          {/* 상단 타이틀 & 캡슐 네비게이션 */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <div
                style={{
                  width: '52px',
                  height: '52px',
                  borderRadius: '50%',
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <CreditCard size={26} color="var(--kiosk-ink, #0F241D)" />
              </div>
              <div>
                <h1 style={{ fontSize: '28px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.5px' }}>
                  신용카드 단말기 결제 대기
                </h1>
                <p style={{ fontSize: '15px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600, margin: '3px 0 0 0' }}>
                  단말기 투입구에 카드를 끝까지 꽂아주세요.
                </p>
              </div>
            </div>

            {!isProcessing && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                {!effectiveUnreversedChargeLock && (
                  <button
                    type="button"
                    onClick={handleBackToOptions}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      height: '50px',
                      padding: '0 22px',
                      borderRadius: '999px',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      color: 'var(--kiosk-ink, #0F241D)',
                      fontSize: '16px',
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    <ArrowLeft size={17} />
                    옵션 변경
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleUserCancel}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    height: '50px',
                    padding: '0 20px',
                    borderRadius: '999px',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    color: 'var(--kiosk-ink-muted, #6A7570)',
                    fontSize: '16px',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  <X size={17} />
                  취소
                </button>
              </div>
            )}
          </div>

          {/* 승인 요청 요약 바 */}
          <div
            style={{
              background: 'var(--kiosk-canvas, #F5F3EC)',
              borderRadius: '22px',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              padding: '22px 28px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}
          >
            <div>
              <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-ink-muted, #6A7570)' }}>
                결제 상품
              </span>
              <div style={{ fontSize: '24px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginTop: '3px' }}>
                {productName}
                {(assignedBayNos && assignedBayNos.length > 1)
                  ? ` (${assignedBayNos.join(', ')}번 타석 · ${assignedBayNos.length}석)`
                  : (paymentBayPreview
                      ? ` (${paymentBayPreview.bayWithFloorLabel})`
                      : assignedBayNo
                        ? ` (${assignedBayNo}번 타석)`
                        : assignedLockerNo
                          ? ` (라카 ${assignedLockerNo}호)`
                          : '')}
              </div>
              {paymentBayPreview?.endHhmm && (
                <div style={{ marginTop: '6px' }}>
                  <KioskTimeRangeDisplay
                    start={paymentBayPreview.startHhmm}
                    end={paymentBayPreview.endHhmm}
                    lang="KO"
                    prefixLabel={paymentBayPreview.isWaitlist ? '대기 이용 예정' : '이용 예정'}
                    digitFontSize={16}
                    crossPeriodDigitFontSize={14}
                    badgeFontSize={11}
                    fontWeight={800}
                    color={paymentBayPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)'}
                  />
                </div>
              )}
            </div>

            <div style={{ textAlign: 'right' }}>
              <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-ink-muted, #6A7570)' }}>
                승인 요청 금액 ({effectiveInstallmentMonths > 0 ? `${effectiveInstallmentMonths}개월 할부` : '일시불'})
              </span>
              <div style={{ fontSize: '32px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginTop: '2px', letterSpacing: '-0.5px' }}>
                {finalCardAmt.toLocaleString()} <span style={{ fontSize: '20px', fontWeight: 700 }}>원</span>
              </div>
            </div>
          </div>

          {/* 카드 투입 애니메이션 박스 */}
          <div
            className="card-terminal-wrap"
            style={{
              background: 'var(--kiosk-ink, #0F241D)',
              borderRadius: '28px',
              padding: '40px 36px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '24px',
              color: '#ffffff',
              boxSizing: 'border-box'
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px' }}>
              <div
                style={{
                  width: '300px',
                  height: '18px',
                  background: '#050507',
                  borderRadius: '6px',
                  border: '2px solid rgba(255,255,255,0.2)'
                }}
              />
              <div className="animate-card-slide" style={{ position: 'relative' }}>
                <div
                  style={{
                    width: '160px',
                    height: '240px',
                    borderRadius: '18px',
                    background: 'linear-gradient(135deg, #2c2c2e 0%, #1c1c1e 100%)',
                    border: '2px solid rgba(255,255,255,0.2)',
                    padding: '18px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxShadow: '0 18px 45px rgba(0,0,0,0.6)'
                  }}
                >
                  <div
                    style={{
                      width: '40px',
                      height: '30px',
                      background: '#fbbf24',
                      borderRadius: '6px'
                    }}
                  />
                  <div style={{ color: '#ffffff', fontWeight: 900, fontSize: '14px', letterSpacing: '1px' }}>
                    IC CARD
                  </div>
                </div>
              </div>
            </div>

            <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {vanState === 'REQUESTING' ? (
                <>
                  <div style={{ fontSize: '40px', fontWeight: 900, color: '#34c759', letterSpacing: '-1px' }}>
                    {remainingSeconds > 0 ? `남은 시간 ${remainingSeconds}초` : '단말기 응답 확인 중...'}
                  </div>
                  <div style={{ fontSize: '26px', fontWeight: 900, color: '#ffffff' }}>
                    단말기 투입구에 카드를 끝까지 꽂아주세요
                  </div>
                  <div style={{ fontSize: '18px', color: '#fbbf24', fontWeight: 800 }}>
                    금융사 승인 처리 중에는 카드를 절대 뽑지 마세요!
                  </div>
                </>
              ) : (
                <>
                  <div style={{ fontSize: '44px', fontWeight: 900, color: '#34c759', letterSpacing: '-1px' }}>
                    남은 시간 {remainingSeconds}초
                  </div>
                  <div style={{ fontSize: '26px', fontWeight: 900, color: '#ffffff' }}>
                    단말기 투입구에 카드를 끝까지 꽂아주세요
                  </div>
                  <div style={{ fontSize: '15px', color: '#a1a1a6', fontWeight: 600 }}>
                    IC칩이 앞면(위)을 향하도록 리더기에 삽입해 주십시오.
                  </div>
                </>
              )}
            </div>

            {errorMsg && (
              <div
                style={{
                  width: '100%',
                  maxWidth: '620px',
                  background: 'rgba(239, 68, 68, 0.18)',
                  border: '2px solid #ef4444',
                  borderRadius: '18px',
                  padding: '16px 20px',
                  color: '#fca5a5',
                  fontSize: '15px',
                  fontWeight: 800,
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px'
                }}
              >
                <div>⚠️ {errorMsg}</div>
                <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
                  {effectiveUnreversedChargeLock ? (
                    <button
                      type="button"
                      data-testid="payment-unreversed-exit-btn"
                      onClick={() => {
                        if (onUnreversedExit) {
                          onUnreversedExit();
                        } else {
                          onCancel();
                        }
                      }}
                      style={{
                        height: '46px',
                        padding: '0 28px',
                        borderRadius: '999px',
                        background: '#ffffff',
                        color: 'var(--kiosk-ink, #0F241D)',
                        fontSize: '15px',
                        fontWeight: 800,
                        border: 'none',
                        cursor: 'pointer'
                      }}
                    >
                      확인 (카운터 문의 후 처음 화면으로)
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid="payment-retry-btn"
                        onClick={() => {
                          setIsReadyToPay(true);
                          handleExecutePayment(finalCardAmt, clampedUsedPoints, effectiveInstallmentMonths);
                        }}
                        style={{
                          height: '46px',
                          padding: '0 24px',
                          borderRadius: '999px',
                          background: '#ffffff',
                          color: 'var(--kiosk-ink, #0F241D)',
                          fontSize: '15px',
                          fontWeight: 800,
                          border: 'none',
                          cursor: 'pointer'
                        }}
                      >
                        다시 시도
                      </button>
                      <button
                        type="button"
                        onClick={handleBackToOptions}
                        style={{
                          height: '46px',
                          padding: '0 24px',
                          borderRadius: '999px',
                          background: 'rgba(255,255,255,0.15)',
                          color: '#ffffff',
                          fontSize: '15px',
                          fontWeight: 800,
                          border: '1px solid rgba(255,255,255,0.25)',
                          cursor: 'pointer'
                        }}
                      >
                        옵션 변경
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =========================================================================
          [승인 처리 중]
         ========================================================================= */}
      {payStep === 'PROCESSING' && (
        <div
          style={{
            width: '100%',
            maxWidth: '620px',
            background: '#ffffff',
            borderRadius: '32px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            boxShadow: '0 25px 60px rgba(0, 0, 0, 0.08)',
            padding: '48px 40px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '24px',
            boxSizing: 'border-box'
          }}
        >
          <div 
            style={{
              width: '80px',
              height: '80px',
              border: '6px solid var(--kiosk-border, #DDD8CA)',
              borderTopColor: 'var(--kiosk-ink, #0F241D)',
              borderRadius: '50%',
              animation: 'spin 1s linear infinite'
            }}
          />
          <div style={{ textAlign: 'center' }}>
            <h2 style={{ fontSize: '26px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: '0 0 8px 0' }}>
              {webhookRetryStatus.active
                ? `결제 완료 확인 및 전산 등록 중입니다... (재시도 ${webhookRetryStatus.attempt}/${webhookRetryStatus.maxAttempts})`
                : '신용카드 결제 승인 확인 및 전산 등록 중입니다'}
            </h2>
            <p style={{ fontSize: '16px', color: webhookRetryStatus.active ? 'var(--kiosk-primary, #143B2E)' : '#ff3b30', fontWeight: 800, margin: 0 }}>
              {webhookRetryStatus.active
                ? '일시적 네트워크 지연으로 서버 재연결을 시도하고 있습니다. 잠시만 기다려 주세요.'
                : '전산 등록을 진행하고 있습니다. 잠시만 기다려 주세요!'}
            </p>
          </div>
        </div>
      )}

      {/* =========================================================================
          [3단계] 영수증 출력
         ========================================================================= */}
      {payStep === 'PRINT_RECEIPT' && (
        <div
          style={{
            width: '100%',
            maxWidth: '680px',
            background: '#ffffff',
            borderRadius: '32px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            boxShadow: '0 25px 60px rgba(0, 0, 0, 0.08)',
            padding: '36px 40px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '24px',
            boxSizing: 'border-box'
          }}
        >
          {/* 인쇄 영수증 / 배정표 */}
          <div className="receipt-paper" style={{ boxShadow: '0 15px 35px rgba(0, 0, 0, 0.12)' }}>
            {amount > 0 ? (
              <>
                <div style={{ textAlign: 'center', borderBottom: '1px dashed #000', paddingBottom: '14px', marginBottom: '14px' }}>
                  <h3 style={{ fontSize: '22px', fontWeight: 900, letterSpacing: '-0.5px' }}>
                    ⛳ {settings.deviceName || 'GOLFOS'}
                  </h3>
                  <p style={{ fontSize: '12px', color: '#555', marginTop: '4px' }}>지점코드: {settings.storeCode || api.getStoreCd()}</p>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>단말기번호:</span>
                    <strong>{lastPayResultRef.current?.cardApproval?.terminal_id || activeTerminalId || settings.terminalId || api.getTerminalId()}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>거래일시:</span>
                    <strong>{receiptDate}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>구매상품:</span>
                    <strong>{productName}</strong>
                  </div>

                  {(assignedBayNos && assignedBayNos.length > 0) ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', border: '1px solid #000', padding: '8px', margin: '6px 0', background: 'var(--kiosk-canvas, #F5F3EC)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>배정 타석 목록 ({assignedBayNos.length}석):</span>
                        <strong style={{ fontSize: '16px', color: 'var(--kiosk-primary, #143B2E)' }}>{assignedBayNos.join(', ')}번 타석</strong>
                      </div>
                      <span style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)' }}>* 동반자별 입실 티켓 및 출입 바코드가 아래에 각각 인출됩니다.</span>
                    </div>
                  ) : (assignedBayNo !== undefined && assignedBayNo !== null && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', border: '1px solid #000', padding: '6px', margin: '6px 0', background: 'var(--kiosk-canvas, #F5F3EC)' }}>
                      <span>배정 타석:</span>
                      <strong style={{ fontSize: '16px' }}>
                        {assignedBayNo}번 타석 ({paymentBayPreview?.isWaitlist ? '대기예약' : '즉시입실'})
                      </strong>
                    </div>
                  ))}

                  {assignedLockerNo !== undefined && assignedLockerNo !== null && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', border: '1px solid #000', padding: '6px', margin: '6px 0', background: 'var(--kiosk-canvas, #F5F3EC)' }}>
                      <span>대여 라카:</span>
                      <strong style={{ fontSize: '16px' }}>{assignedLockerNo}번 개인 사물함</strong>
                    </div>
                  )}

                  {(() => {
                    const receiptPaidAmt = lastPayResultRef.current?.amount ?? finalCardAmt;
                    const isTaxFree = String(vatYn || 'Y').toUpperCase() === 'N';
                    const supplyAmount = isTaxFree ? receiptPaidAmt : Math.round(receiptPaidAmt / 1.1);
                    const vatAmount = isTaxFree ? 0 : receiptPaidAmt - supplyAmount;
                    return (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed #000', paddingTop: '10px', marginTop: '4px' }}>
                          <span>{isTaxFree ? '면세공급가:' : '판매금액:'}</span>
                          <span>{supplyAmount.toLocaleString()} 원</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>부 가 세:</span>
                          <span>{vatAmount.toLocaleString()} 원</span>
                        </div>
                      </>
                    );
                  })()}
                  {gradeDiscountAmt > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--kiosk-primary, #143B2E)' }}>
                      <span>등급할인:</span>
                      <span>-{gradeDiscountAmt.toLocaleString()} 원</span>
                    </div>
                  )}
                  {couponDiscountAmt > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#6d28d9' }}>
                      <span>쿠폰할인:</span>
                      <span>-{couponDiscountAmt.toLocaleString()} 원</span>
                    </div>
                  )}
                  {(lastPayResultRef.current?.usedPoints ?? usedPoints) > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#0284c7' }}>
                      <span>포인트사용:</span>
                      <span>-{(lastPayResultRef.current?.usedPoints ?? usedPoints).toLocaleString()} P</span>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '15px', fontWeight: 800, borderTop: '1px solid #000', borderBottom: '1px solid #000', padding: '6px 0' }}>
                    <span>실결제금액:</span>
                    <span>{(lastPayResultRef.current?.amount ?? finalCardAmt).toLocaleString()} 원</span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '4px' }}>
                    <span>결제수단:</span>
                    <span>{cardIssuer || '신용카드 (IC)'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>카드번호:</span>
                    <span>{maskedCard || '9410-12**-****-****'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>승인번호:</span>
                    <strong style={{ fontSize: '14px' }}>{appNo}</strong>
                  </div>
                </div>

                <div style={{ textAlign: 'center', borderTop: '1px dashed #000', paddingTop: '14px', marginTop: '14px', fontSize: '12px', color: '#444' }}>
                  <p>이용권 유효기간 내에만 타석 사용이 보장됩니다.</p>
                  <p style={{ marginTop: '4px', fontWeight: 700 }}>이용해 주셔서 대단히 감사합니다.</p>
                </div>
              </>
            ) : (
              <>
                <div style={{ textAlign: 'center', borderBottom: '2px solid #000', paddingBottom: '14px', marginBottom: '14px' }}>
                  <h3 style={{ fontSize: '24px', fontWeight: 900, letterSpacing: '1px', color: '#111' }}>
                    {(assignedBayNos && assignedBayNos.length > 0) || (assignedBayNo !== undefined && assignedBayNo !== null)
                      ? '🎫 타석 배정표'
                      : assignedLockerNo !== undefined && assignedLockerNo !== null
                        ? '🔐 라카 확인증'
                        : '🧾 이용 완료 확인증'}
                  </h3>
                  <p style={{ fontSize: '13px', marginTop: '4px', color: '#666' }}>
                    {settings.deviceName || 'GOLFOS'}
                  </p>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '14px' }}>
                  <div 
                    style={{ 
                      border: '2px solid #000', 
                      borderRadius: '8px',
                      padding: '16px', 
                      margin: '6px 0', 
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px'
                    }}
                  >
                    {assignedBayNos && assignedBayNos.length > 0 ? (
                      <>
                        <span style={{ fontSize: '14px', color: '#555', fontWeight: 600 }}>
                          배정 타석 목록 ({assignedBayNos.length}석)
                        </span>
                        <strong style={{ fontSize: '28px', color: '#000', fontWeight: 900 }}>
                          {assignedBayNos.join(', ')}번 타석
                        </strong>
                        <span style={{ fontSize: '13px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800, background: '#e6f4ea', padding: '2px 8px', borderRadius: '12px', alignSelf: 'center', marginTop: '4px' }}>
                          {paymentBayPreview?.isWaitlist
                            ? (selectedDurationMin && selectedDurationMin > 0
                                ? `대기 예약 (${selectedDurationMin}분 이용)`
                                : '대기 예약')
                            : (selectedDurationMin && selectedDurationMin > 0
                                ? `즉시 입실 (${selectedDurationMin}분 이용)`
                                : '즉시 입실')}
                        </span>
                      </>
                    ) : assignedBayNo !== undefined && assignedBayNo !== null ? (
                      <>
                        <span style={{ fontSize: '14px', color: '#555', fontWeight: 600 }}>배정 타석</span>
                        <strong style={{ fontSize: '32px', color: '#000', fontWeight: 900 }}>
                          {assignedBayNo}번 타석
                        </strong>
                        <span style={{ fontSize: '13px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800, background: '#e6f4ea', padding: '2px 8px', borderRadius: '12px', alignSelf: 'center', marginTop: '4px' }}>
                          {paymentBayPreview?.isWaitlist
                            ? (selectedDurationMin && selectedDurationMin > 0
                                ? `대기 예약 (${selectedDurationMin}분 이용)`
                                : '대기 예약')
                            : (selectedDurationMin && selectedDurationMin > 0
                                ? `즉시 입실 (${selectedDurationMin}분 이용)`
                                : '즉시 입실')}
                        </span>
                      </>
                    ) : assignedLockerNo !== undefined && assignedLockerNo !== null ? (
                      <>
                        <span style={{ fontSize: '14px', color: '#555', fontWeight: 600 }}>대여 라카</span>
                        <strong style={{ fontSize: '32px', color: '#000', fontWeight: 900 }}>
                          {assignedLockerNo}번 라카
                        </strong>
                      </>
                    ) : (
                      <>
                        <span style={{ fontSize: '14px', color: '#555', fontWeight: 600 }}>처리 항목</span>
                        <strong style={{ fontSize: '22px', color: '#000', fontWeight: 900 }}>
                          {productName}
                        </strong>
                      </>
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dashed #ccc', paddingBottom: '8px', marginTop: '8px' }}>
                    <span style={{ color: '#555' }}>이용회원:</span>
                    <strong style={{ fontSize: '15px' }}>{maskDisplayName(memberName, '회원')} 님</strong>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dashed #ccc', paddingBottom: '8px' }}>
                    <span style={{ color: '#555' }}>배정일시:</span>
                    <strong>{receiptDate}</strong>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px dashed #ccc', paddingBottom: '8px' }}>
                    <span style={{ color: '#555' }}>차감 이용권:</span>
                    <strong>{productName}</strong>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: '8px' }}>
                    <span style={{ color: '#555' }}>처리결과:</span>
                    <strong style={{ color: '#10b981', fontWeight: 800 }}>이용권 1회 차감 완료 (자동승인)</strong>
                  </div>
                </div>

                <div style={{ textAlign: 'center', borderTop: '2px solid #000', paddingTop: '14px', marginTop: '14px', fontSize: '12px', color: '#444' }}>
                  <p>배정된 타석의 시간이 종료되면 자동으로 정지됩니다.</p>
                  <p style={{ marginTop: '4px', fontWeight: 700 }}>이용해 주셔서 대단히 감사합니다.</p>
                </div>
              </>
            )}

            {/* 게이트 출입용 표준 Code128B 스캔 바코드 */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', borderTop: '1px dashed #000', paddingTop: '14px', marginTop: '14px' }}>
              <span style={{ fontSize: '10px', color: '#666', letterSpacing: '1px', fontWeight: 700 }}>GATE ENTRY BARCODE</span>
              <Code128BarcodeSvg
                value={String(resId || appNo || '00000000')}
                width={220}
                barHeight={48}
                labelText={`*${String(resId || appNo || '00000000').slice(0, 20)}*`}
                testId="payment-gate-barcode"
              />
              <p style={{ fontSize: '9px', color: '#888', textAlign: 'center', marginTop: '2px', lineHeight: '1.4' }}>
                게이트 센서 스캐너에 본 바코드를<br />가볍게 스캔 터치해 주세요.
              </p>
            </div>
          </div>

          <button 
            onClick={() => {
              // Why(M-06 / AUD-H01): 이미 완료 콜백이 실행된 상태에서 미언마운트된 경우,
              // 파괴적 취소(onCancel -> releaseBay/cancelHold)가 아닌 완료 전용 탈출구(onCompleteExit)로 안전 복귀한다.
              if (hasCompletedRef.current) {
                if (onCompleteExit) {
                  onCompleteExit();
                } else {
                  setPayStep('INSERT_CARD');
                }
                return;
              }
              void completePaymentOnce(lastPayResultRef.current || { apprNo: appNo, tradeDate: receiptDate, amount: finalCardAmt, usedPoints, discountAmount: gradeDiscountAmt + couponDiscountAmt, couponNo: appliedCoupon?.coupon_no, couponDiscount: couponDiscountAmt });
            }}
            style={{
              width: '100%',
              maxWidth: '440px',
              height: '64px',
              borderRadius: '999px',
              background: 'var(--kiosk-ink, #0F241D)',
              border: 'none',
              color: '#ffffff',
              fontSize: '20px',
              fontWeight: 800,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.15)',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
          >
            <CheckCircle2 size={22} />
            <span>이용 완료 (메인으로)</span>
          </button>
        </div>
      )}

      {/* 회전 로딩용 CSS 인젝트 */}
      <style>{`
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
};
