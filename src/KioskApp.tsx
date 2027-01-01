import React, { Suspense, useEffect, useState, useRef, useCallback } from 'react';
import { 
  AlertCircle, ArrowLeftRight, Calendar, CheckCircle2, Compass, CreditCard, Clock,
  KeyRound, MapPin, RefreshCw, ShieldAlert, UserCheck, UserPlus
} from 'lucide-react';
import { IntroScreen } from './components/IntroScreen';
import { MemberAuth } from './components/MemberAuth';
import { MemberRegister, resolveSignupToastSuccess } from './components/MemberRegister';
import { FaceSelfEnrollModal } from './components/FaceSelfEnrollModal';
import { TeeboxMap } from './components/TeeboxMap';
import { ProductShop } from './components/ProductShop';
import { LockerExtend } from './components/LockerExtend';
import { PaymentTerminal } from './components/PaymentTerminal';
import { Par3Allocation } from './components/Par3Allocation';
import { TopTeeboxDashboard } from './components/TopTeeboxDashboard';
import { KioskLiveClock, shouldShowKioskModalOverlayClock } from './components/KioskLiveClock';
import { PracticeSelect } from './components/PracticeSelect';
import {
  INTER_RESERVATION_GAP_MIN,
  TimeMaster,
  calcKioskBreakOverlapMinutes,
  type KioskBreakTimeSlot,
} from './utils/timeMaster';
import { CompanionSetupModal, CompanionTargetItem } from './components/CompanionSetupModal';
import { ErrorMessageModal, ErrorModalData } from './components/ErrorMessageModal';
import { CheckinSelect } from './components/CheckinSelect';
import { AllocationCompleteModal } from './components/AllocationCompleteModal';
import { AssetSelectModal, filterValidAssignableAssets, isNonAssignableKioskAssetStatus, resolveDefaultSelectedAssetId } from './components/AssetSelectModal';
import { PurchaseCompleteModal, CompletedPurchaseInfo } from './components/PurchaseCompleteModal';
import { api, getCachedStoreOperationMode, isDemoEnvironment as checkIsDemoEnvironment, isJungwonDemoPreset, Member, Product, Bay, type KioskMenuConfig, type StoreOperationMode, type KioskShortgameConfig, type KioskShortgameTicket } from './services/api';
import {
  evaluateKioskShortgameOperatingHours,
  isKioskGuestWalkinPackage,
  resolveFreshKioskShortgameConfig,
  resolveKioskWalkinPackageBayDurationMin,
} from './utils/kioskShortgameUtils';
const DispenserFlowModal = React.lazy(() => import('./components/dispenser/DispenserFlowModal'));
const DispenserTopBanner = React.lazy(() => import('./components/dispenser/DispenserTopBanner'));
import {
  extractDispenserLocationLabelFromMeta,
  isStoreTestMonitoringMode,
  preloadDispenserVoiceGuide,
} from './components/dispenser/dispenserFlowUtils';
import type { CardApprovalResult } from './services/van/van_types';
import { kioskVanClient } from './services/van/van_client';
import { executeKioskAutoReversal } from './services/van/kioskPaymentReversal';
import { runKioskPowerNetworkCheckin } from './services/hardware/kioskPowerCheckin';
import KioskMainDashboard, { FaceSelfEnrollTopNoticeBoard } from './components/MainPage/KioskMainDashboard';
import { SelfServiceExtendFlow } from './components/SelfServiceExtendFlow';
import {
  evaluateKioskSelfServiceBadgeState,
  extractKioskSelfServiceWindowMeta,
  getKstCompactDate,
  type KioskSelfServiceWindowMeta,
} from './utils/selfServiceWindow';
import { KioskBottomBar } from './components/KioskBottomBar';
import { KioskStaffCallFab, sanitizeKioskStaffCallErrorText, type KioskStaffCallLiveUpdate } from './components/KioskStaffCallFab';
import type { KioskStaffCallAvailability } from './services/api';
import {
  useKioskSettings,
  canonicalizeKioskMenuId,
  isKioskMenuEnabled,
  hydrateKioskDeviceSettingsFromServer,
  bootstrapLocalKioskSettings,
  getKioskSettings,
  saveKioskSettings,
  isQrDisallowedForPurpose,
  resolveEnabledAuthModesForPurpose,
  resolveEffectiveParkingConfig,
  normalizeFaceSelfEnrollPlacement,
  normalizeKioskUiTheme,
  parseDemoParentThemeMessage,
  resolveEffectiveKioskUiTheme,
  applyKioskUiThemeToDom,
  DEFAULT_PARKING_CONFIG,
  type KioskParkingConfig,
  type KioskUiTheme,
} from './stores/kioskSettings';
import {
  KIOSK_AUTO_FACE_GLOBAL_SUPPRESS_MS,
  KIOSK_AUTO_FACE_SAME_MEMBER_SUPPRESS_MS,
  resolveKioskFaceSelfEnrollAvailable,
  resolveKioskTapReductionPolicy,
  shouldAcceptKioskProductShopAutoFace,
  shouldTriggerKioskApproachWake,
  type KioskApproachWakeGateState,
  type KioskWalkinFaceSignal,
} from './utils/kioskFlowPolicy';
import {
  hasKioskWebcamCapabilityFromMeta,
  resolveKioskFaceTerminalEnabledFromMeta,
} from './utils/kioskWebcamCapture';
import {
  extractBayNumberOrderFromMeta,
  normalizeBayNumberOrder,
  type BayNumberOrder,
} from './utils/floorUtils';
import { useHiddenAdminTrigger } from './hooks/useHiddenAdminTrigger';
import { AdminPinModal } from './components/AdminPinModal';
import { KioskSettingsModal } from './components/KioskSettingsModal';
import { MaintenanceOverlay } from './components/MaintenanceOverlay';
import { ParkingPopupModal } from './components/ParkingPopupModal';
import { useKioskHardwareHeartbeat } from './hooks/useKioskHardwareHeartbeat';
import { recordKioskBlackBox } from './utils/kioskBlackBox';
import {
  subscribePaymentRetryStatus,
  type PaymentRetryStatus,
} from './services/paymentResilience';
import {
  canAllocatePracticeBayImmediately,
  clampKioskProductOrderQty,
  evaluateKioskGenderEligibility,
  evaluateKioskRepurchaseCooldown,
  evaluateKioskTargetGroupEligibility,
  extractKioskProductCooldownMin,
  extractProductAllowedCategories,
  isKioskGuestPurchasableProduct,
  isKioskRetailStoreProduct,
  isKioskTargetGroupExclusiveProduct,
  normalizeKioskDiscountRatePercent,
  requiresMemberAuthForKioskProduct,
  resolveKioskProductUnitPrice,
  resolveLockerExtendDays,
  summarizeKioskCart,
  type KioskCartLine,
} from './utils/kioskPurchaseEligibility';
import {
  buildKioskProductSpecSummary,
  evaluateDailyPassEligibility,
  evaluateKioskProductSaleWindow,
  evaluateKioskSeasonChainingEligibility,
  resolveKioskProductDurationMin,
} from './utils/kioskProductSpecSummary';
import {
  evaluateBayHardwareState,
  isBayOwnedWithActiveSession,
  isBayTrulyAvailableForKiosk,
  runWithAllocationMutex,
} from './utils/bayStatusGuard';
import { formatKioskHhMm } from './utils/kioskSlipPrinter';
import { maskDisplayName, maskHp } from './utils/masking';

/**
 * Why: VAN 브릿지 이상 응답으로 cardApproval.amount가 NaN 또는 0으로 내려올 때
 *      `??` 연산자는 폴백하지 못해 executeAutoReversal(NaN -> 망취소/DLQ 생략) 또는
 *      0원/NaN원 영수증·전산 등록 사고를 유발한다. 유한 양수(> 0)만 채택해 순차 폴백한다.
 */
export function resolvePositiveCardAmount(...candidates: Array<number | null | undefined>): number {
  for (const raw of candidates) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw;
    }
  }
  return 0;
}

function safeReadKioskStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

type KioskStep = 
  | 'INTRO' 
  | 'MAIN_DASHBOARD' 
  | 'MEMBER_AUTH' 
  | 'MEMBER_REGISTER'
  | 'FACE_SELF_ENROLL'
  | 'PRACTICE_SELECT'
  | 'CHECKIN_SELECT'
  | 'TEEBOX_MAP' 
  | 'PRODUCT_SHOP' 
  | 'LOCKER_EXTEND'
  | 'PAR3_ALLOCATION'
  | 'PAYMENT'
  | 'ASSET_SELECT'
  | 'SELF_SERVICE_EXTEND';

type KioskPurpose = 
  | 'ALLOCATE_DAILY'       // 일일 타석 배정
  | 'ALLOCATE_MEMBERSHIP'  // 회원권 타석 배정
  | 'PURCHASE_PRODUCT'     // 회원권/일일권 구매
  | 'EXTEND_LOCKER'        // 라카 대여 및 연장
  | 'MOVE_BAY'             // 사용 중인 타석 변경
  | 'BOOK_PAR3'            // 파3 연습 라운딩 예약
  | 'CHECKIN_RESERVATION'  // 사전 예약 타석 체크인
  | 'SELF_SERVICE_EXTEND'; // 무료 셀프 서비스 시간 연장

// 🌐 글로벌 다국어 번역 딕셔너리 (i18n)
const TRANSLATIONS = {
  KO: {
    welcome: '원하시는 서비스를 선택해 주세요',
    subWelcome: '터치 한 번으로 빠르게 회원인증 및 타석을 배정받으실 수 있습니다.',
    recommend: '가장 빠른 예약',
    practiceTeebox: '타석 배정',
    practiceTeeboxSub: '보유 중인 회원 이용권(기간제/횟수제) 또는 일일 타석권을 배정받아 연습을 시작합니다.',
    par3Course: '파3 코스배정',
    par3CourseSub: '천연 잔디 파3 연습 라운딩 코스를 간편하게 예약하고 배정받습니다.',
    purchaseMembership: '회원권 구매',
    purchaseMembershipSub: '1개월/3개월 종일 회원권 등 정기 회원권을 신규 결제 구매합니다.',
    moveBay: '타석이동',
    moveBaySub: '현재 이용 중인 타석의 위치를 다른 비어있는 빈 타석으로 변경합니다.',
    lockerExtend: '라카연장',
    lockerExtendSub: '이용 중인 라카의 만료 일정을 즉시 카드 결제하여 연장하거나 신규 사물함을 대여합니다.',
    signUp: '회원가입',
    signUpSub: '아직 회원이 아니신가요? 간편하게 신규 즉석 회원가입 후 혜택을 받아보세요.',
    exit: '종료',
    prev: '돌아가기',
    confirm: '선택 완료',
    popular: '최우선',
    guestAllowed: '비회원 가능',
    shortcut: '바로가기'
  },
  EN: {
    welcome: 'Please select a service',
    subWelcome: 'Quickly authenticate and assign your teebox with a single touch.',
    recommend: 'FASTEST BOOKING',
    practiceTeebox: 'Practice Teebox',
    practiceTeeboxSub: 'Assign your teebox instantly using active membership Pass or Daily ticket.',
    par3Course: 'Par-3 Course Booking',
    par3CourseSub: 'Quickly reserve and get assigned for natural grass Par-3 practice roundings.',
    purchaseMembership: 'Purchase Pass',
    purchaseMembershipSub: 'Purchase 1-month or 3-month full-day club memberships.',
    moveBay: 'Change Teebox',
    moveBaySub: 'Move your current active teebox to another vacant teebox space.',
    lockerExtend: 'Locker Extend',
    lockerExtendSub: 'Extend your locker expiration date or rent a new storage locker.',
    signUp: 'Sign Up',
    signUpSub: 'Not a member yet? Register easily on site to enjoy exclusive club benefits.',
    exit: 'Exit',
    prev: 'Back',
    confirm: 'Confirm',
    popular: 'POPULAR',
    guestAllowed: 'GUEST OK',
    shortcut: 'GO'
  }
};

const DEFAULT_SESSION_MIN = 60;

export const INACTIVITY_GHOST_CLICK_GUARD_MS = 300;
export const AUTO_WAKE_TOUCH_SHIELD_MS = 700;
export const MANUAL_WAKE_TOUCH_SHIELD_MS = 300;
export const WAKE_TOUCH_SHIELD_MAX_WINDOW_MS = 5000;

export function resolveWakeShieldDurationMs(source: 'AUTO_WAKE' | 'MANUAL_TAP'): number {
  return source === 'AUTO_WAKE' ? AUTO_WAKE_TOUCH_SHIELD_MS : MANUAL_WAKE_TOUCH_SHIELD_MS;
}

export function isWakeTouchShieldActive(
  shieldUntilMs: number,
  nowMs: number = Date.now()
): boolean {
  // Why: NTP 시계 역행 시 영구 입력 잠금을 방지하기 위해 잔여 시간이 0 < remaining <= 5000ms인 구간만 활성 판정한다.
  if (!Number.isFinite(shieldUntilMs) || shieldUntilMs <= 0) return false;
  const remaining = shieldUntilMs - nowMs;
  return remaining > 0 && remaining <= WAKE_TOUCH_SHIELD_MAX_WINDOW_MS;
}

export function shouldIgnoreGlobalInactivityEvent(
  eventType: string,
  isWarningOpen: boolean
): boolean {
  // Why: 무조작 경고 모달 노출 중 touchstart/mousemove/pointerdown/mousedown/click으로
  //      전역 리스너가 모달을 조기 언마운트하면 손가락을 떼는 순간 합성 click이 뒷배경 메뉴를 관통한다.
  if (!isWarningOpen) return false;
  return (
    eventType === 'touchstart' ||
    eventType === 'mousemove' ||
    eventType === 'pointerdown' ||
    eventType === 'mousedown' ||
    eventType === 'click'
  );
}

export interface KioskAppProps {
  isBarrierFreeActive?: boolean;
}

export default function KioskApp({ isBarrierFreeActive = false }: KioskAppProps = {}) {
  const { settings } = useKioskSettings();
  const [previewUiTheme, setPreviewUiTheme] = useState<KioskUiTheme | null>(null);
  const [demoParentUiTheme, setDemoParentUiTheme] = useState<KioskUiTheme | null>(null);
  const effectiveUiTheme: KioskUiTheme =
    previewUiTheme ?? demoParentUiTheme ?? resolveEffectiveKioskUiTheme(settings.uiTheme);
  useEffect(() => {
    applyKioskUiThemeToDom(effectiveUiTheme);
  }, [effectiveUiTheme]);
  const [isAdminPinOpen, setIsAdminPinOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isMemberRegisterLoading, setIsMemberRegisterLoading] = useState(false);
  const [isParkingPopupOpen, setIsParkingPopupOpen] = useState(false);
  const [serverParkingConfig, setServerParkingConfig] = useState<KioskParkingConfig>(DEFAULT_PARKING_CONFIG);
  const { handleTap: handleHiddenTap } = useHiddenAdminTrigger(5, 3000);

  // 🚦 키오스크 하드웨어 실시간 헬스체크 (30초 주기 하트비트)
  useKioskHardwareHeartbeat();

  const handleSecretTrigger = () => {
    setIsAdminPinOpen(true);
  };

  const isDemoRuntime = checkIsDemoEnvironment();
  useEffect(() => {
    if (!isDemoRuntime || typeof window === 'undefined') return;
    const handleDemoThemeMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const payload = event.data as { type?: unknown; theme?: unknown } | null;
      if (!payload || typeof payload !== 'object' || payload.type !== 'GOLFOS_DEMO_SET_THEME') {
        return;
      }
      if (!parseDemoParentThemeMessage(payload.theme)) return;
      const nextTheme = normalizeKioskUiTheme(payload.theme, 'CLASSIC');
      setDemoParentUiTheme(nextTheme);
      applyKioskUiThemeToDom(nextTheme);
    };
    window.addEventListener('message', handleDemoThemeMessage);
    return () => window.removeEventListener('message', handleDemoThemeMessage);
  }, [isDemoRuntime]);
  const isJungwonDemo = isJungwonDemoPreset();
  const isJungwonDemoParkingForced =
    isJungwonDemo &&
    typeof window !== 'undefined' &&
    ['1', 'true'].includes(
      (new URLSearchParams(window.location.search).get('parking') || '').trim().toLowerCase()
    );
  const jungwonDemoParkingConfig = {
    enabled: true,
    url: 'https://golfos.co.kr',
    buttonLabel: '무료 주차 등록',
    idleTimeoutSec: 60,
    popupWidthPct: 86,
    popupHeightPct: 72,
  };
  const [step, setStep] = useState<KioskStep>(() =>
    resolveKioskTapReductionPolicy(getKioskSettings(), { isDemoEnv: isDemoRuntime, isBarrierFreeActive }).introScreenMode === 'SKIP'
      ? 'MAIN_DASHBOARD'
      : 'INTRO'
  );
  const stepRef = useRef<KioskStep>(step);
  stepRef.current = step;
  const [purpose, setPurpose] = useState<KioskPurpose | null>(null);
  const lang: 'KO' | 'EN' = 'KO';
  const [initialAuthMode, setInitialAuthMode] = useState<'SMART_TAG' | 'FACE' | 'PHONE_KEYPAD'>('SMART_TAG');
  const [forceInitialAuthMode, setForceInitialAuthMode] = useState<boolean>(false);
  const [faceTerminalEnabled, setFaceTerminalEnabled] = useState<boolean>(() =>
    resolveKioskFaceTerminalEnabledFromMeta(undefined, isDemoRuntime, settings.storeCode)
  );
  const [hasKioskFaceTerminal, setHasKioskFaceTerminal] = useState<boolean>(() =>
    isDemoRuntime ? true : api.hasDedicatedKioskFaceTerminal()
  );
  const [hasKioskWebcamAi, setHasKioskWebcamAi] = useState<boolean>(() =>
    isDemoRuntime ? false : hasKioskWebcamCapabilityFromMeta()
  );
  const effectiveFaceTerminalEnabled = faceTerminalEnabled && settings.authMethods?.FACE !== false;
  const isFaceSelfEnrollAvailable = resolveKioskFaceSelfEnrollAvailable({
    faceSelfEnrollEnabled: settings.faceSelfEnrollEnabled,
    effectiveFaceTerminalEnabled,
    hasKioskFaceTerminal,
    hasKioskWebcamAi,
    isDemoRuntime,
  });

  // 🔍 키오스크 화면 배율은 100%(1.0)로 고정 (고객 오터치로 인한 화면 축소/확대 오염 원천 차단)
  const zoomScale = 1.0;
  useEffect(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('kiosk_zoom_scale');
      }
    } catch {
      // ignore restricted storage error (R2-L-02)
    }
  }, []);

  // 이중 클릭 및 중복 API 호출·비동기 인증 TOCTOU 방어 락 Ref + Zero-Residual Auth Guard 반응형 State
  const isAllocatingRef = useRef(false);
  const [isAllocating, setIsAllocating] = useState(false);
  // Why(P1-3): resId=null 주력 5대 결제 경로에서 자동 망취소 실패(DLQ 접수) 발생 시 PaymentTerminal 재결제를 동기 봉쇄한다.
  const [hasUnreversedChargeLock, setHasUnreversedChargeLock] = useState(false);
  const miniBayLockingRef = useRef(false);
  const isCancellingPaymentRef = useRef(false);
  const authSessionGenRef = useRef(0);
  const productSelectSeqRef = useRef(0);

  // 🛡️ [Layer 2 & 4] 결제 승인 후 백엔드 전송 재시도 대기 상태 및 미전송 Outbox 자동 동기화
  const [paymentRetryStatus, setPaymentRetryStatus] = useState<PaymentRetryStatus>({
    active: false,
    attempt: 0,
    maxAttempts: 3,
    label: '',
  });

  useEffect(() => {
    const unsubscribe = subscribePaymentRetryStatus((status) => {
      setPaymentRetryStatus(status);
    });
    const flushOutboxImmediate = () => {
      if (typeof api.flushPendingPaymentOutbox === 'function') {
        void api.flushPendingPaymentOutbox({ respectBackoff: false }).catch((err) => {
          console.warn('[KioskApp] Immediate outbox flush skipped:', err);
        });
      }
    };
    const flushOutboxScheduled = () => {
      if (typeof api.flushPendingPaymentOutbox === 'function') {
        void api.flushPendingPaymentOutbox({ respectBackoff: true }).catch((err) => {
          console.warn('[KioskApp] Scheduled outbox flush skipped:', err);
        });
      }
    };
    flushOutboxImmediate();
    window.addEventListener('online', flushOutboxImmediate);
    const intervalId = window.setInterval(flushOutboxScheduled, 15000);
    return () => {
      unsubscribe();
      window.removeEventListener('online', flushOutboxImmediate);
      window.clearInterval(intervalId);
    };
  }, []);

  // 세션 정보
  const [authMember, setAuthMember] = useState<Member | null>(null);
  const [selectedBayNo, setSelectedBayNo] = useState<number | null>(null);
  const [selectedBayNos, setSelectedBayNos] = useState<number[]>([]);
  const [companionTargets, setCompanionTargets] = useState<CompanionTargetItem[]>([]);
  const [showCompanionModal, setShowCompanionModal] = useState<boolean>(false);
  const [selectedLockerNo, setSelectedLockerNo] = useState<number | string | null>(null);
  const [selectedLockerDisplayNo, setSelectedLockerDisplayNo] = useState<string | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [selectedProductQty, setSelectedProductQty] = useState<number>(1);
  const [selectedCartItems, setSelectedCartItems] = useState<KioskCartLine<Product>[]>([]);
  const [productShopActiveTabId, setProductShopActiveTabId] = useState<number | null>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<number | null>(null);
  const [currentHoldResId, setCurrentHoldResId] = useState<string | null>(null);
  const [checkinResId, setCheckinResId] = useState<string | null>(null);
  const [selectedZoneIds, setSelectedZoneIds] = useState<(string | number)[]>([]);

  // [P0-17] Stale closure 방어용 최신 참조 Ref
  const selectedBayNoRef = useRef<number | null>(null);
  const selectedBayNosRef = useRef<number[]>([]);
  const currentHoldResIdRef = useRef<string | null>(null);
  const authReturnStepRef = useRef<'PRODUCT_SHOP' | 'PAYMENT' | null>(null);
  useEffect(() => { selectedBayNoRef.current = selectedBayNo; }, [selectedBayNo]);
  useEffect(() => { selectedBayNosRef.current = selectedBayNos; }, [selectedBayNos]);
  useEffect(() => { currentHoldResIdRef.current = currentHoldResId; }, [currentHoldResId]);
  useEffect(() => {
    if (!selectedProduct) {
      setSelectedProductQty(1);
    }
  }, [selectedProduct]);

  // UI 상태
  const [justAllocatedBayNo, setJustAllocatedBayNo] = useState<number | null>(null);
  const [feedbackCountdown, setFeedbackCountdown] = useState<number | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const cancelFeedbackCountdown = () => {
    if (feedbackTimerRef.current) {
      clearInterval(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    setFeedbackCountdown(null);
    setJustAllocatedBayNo(null);
  };
  const [toast, setToast] = useState<{ message: string; success: boolean } | null>(null);
  const [authCenterHud, setAuthCenterHud] = useState<{ displayName: string; subtitle: string; shownAt: number } | null>(null);
  const [kioskWalkinFaceSignal, setKioskWalkinFaceSignal] = useState<KioskWalkinFaceSignal | null>(null);
  const [kioskProductShopFaceSignal, setKioskProductShopFaceSignal] = useState<KioskWalkinFaceSignal | null>(null);
  const authMemberRef = useRef<Member | null>(authMember);
  authMemberRef.current = authMember;
  const purposeRef = useRef<KioskPurpose | null>(purpose);
  purposeRef.current = purpose;
  const productShopEnteredAtMsRef = useRef<number>(0);
  const productShopLastHandledFaceAtRef = useRef<number>(0);
  const productShopLastConsumedFaceSerialRef = useRef<number>(0);
  const productShopSuppressAutoFaceUntilRef = useRef<number>(0);
  const productShopDismissedFaceMemberRef = useRef<{ memberNo: string; untilMs: number } | null>(null);
  const productShopAutoFaceInFlightRef = useRef<boolean>(false);
  const isProductShopForegroundBlockedRef = useRef<boolean>(false);
  const [errorMasterCard, setErrorMasterCard] = useState<{ code: string; detail: string; traceId: string } | null>(null);
  const [errorModal, setErrorModal] = useState<ErrorModalData>({ isVisible: false, message: '' });
  const [storeName, setStoreName] = useState<string>('SGM Golf Academy');
  const [storeOpenTime, setStoreOpenTime] = useState<string>('06:00');
  const [storeCloseTime, setStoreCloseTime] = useState<string>('24:00');
  const [storeBreakTimes, setStoreBreakTimes] = useState<KioskBreakTimeSlot[]>([]);
  const [isStore24h, setIsStore24h] = useState<boolean>(false);
  const [isStoreClosed, setIsStoreClosed] = useState<boolean>(false);
  const [storeClosedReason, setStoreClosedReason] = useState<string | null>(null);
  const [storePrepareMin, setStorePrepareMin] = useState<number>(3);
  const [storeOperationMode, setStoreOperationMode] = useState<StoreOperationMode>(() => getCachedStoreOperationMode());
  const [storeMonitoringMode, setStoreMonitoringMode] = useState<'LIVE' | 'TEST'>('LIVE');
  const [storeDispenserLocationLabel, setStoreDispenserLocationLabel] = useState<string | null>(null);
  const [showDispenserFlow, setShowDispenserFlow] = useState<boolean>(false);
  const [dispenserBannerPlcOnline, setDispenserBannerPlcOnline] = useState<boolean | null>(null);
  const [staffCallAvailability, setStaffCallAvailability] = useState<KioskStaffCallAvailability | null>(null);
  const [staffCallLiveUpdate, setStaffCallLiveUpdate] = useState<KioskStaffCallLiveUpdate | null>(null);
  const prevStaffCallStoreRef = useRef<string>(settings.storeCode);
  const middlewareStaffCallInFlightRef = useRef<boolean>(false);
  const [checkinPolicy, setCheckinPolicy] = useState<string>('CHECKIN_REQUIRED');
  const tapPolicy = resolveKioskTapReductionPolicy(settings, {
    isDemoEnv: isDemoRuntime,
    isBarrierFreeActive,
    isGroupAllocation: selectedBayNos.length > 0,
    isDispenserMode: storeOperationMode === 'BALL_DISPENSER',
    faceTerminalEnabled: effectiveFaceTerminalEnabled,
  });
  const effectiveMenuOverrides =
    isDemoRuntime && !isJungwonDemo
      ? { ...settings.menuOverrides, CHECKIN: false, PAR3: false }
      : settings.menuOverrides;

  // 서버 비동기 hydrate로 SKIP 모드가 적용된 경우 INTRO 상태에서만 안전하게 MAIN_DASHBOARD로 전환 (사용 중 화면 강제 초기화 차단)
  useEffect(() => {
    if (tapPolicy.introScreenMode === 'SKIP' && step === 'INTRO') {
      setStep('MAIN_DASHBOARD');
    }
  }, [tapPolicy.introScreenMode, step]);
  const [bayNumberOrder, setBayNumberOrder] = useState<BayNumberOrder>(() =>
    normalizeBayNumberOrder(settings.bayNumberOrder)
  );
  const [selfServiceExtendEnabled, setSelfServiceExtendEnabled] = useState<boolean>(false);
  const [selfServiceWindowMeta, setSelfServiceWindowMeta] = useState<KioskSelfServiceWindowMeta | null>(null);
  const lastSelfServiceRefreshAttemptAtRef = useRef<number>(0);
  const [isSelfServiceSubmitting, setIsSelfServiceSubmitting] = useState<boolean>(false);
  const isSelfServiceSubmittingRef = useRef<boolean>(false);
  const handleSelfServiceSubmittingChange = useCallback((submitting: boolean) => {
    isSelfServiceSubmittingRef.current = submitting;
    setIsSelfServiceSubmitting(submitting);
  }, []);
  // Why(H-09): 체크인 확정 API(verifyKioskCheckin) 진행 중 상위 이탈 잠금·무조작 타이머·바텀바 보호를 동기화한다.
  const [isCheckinSubmitting, setIsCheckinSubmitting] = useState<boolean>(false);
  const isCheckinSubmittingRef = useRef<boolean>(false);
  const handleCheckinSubmittingChange = useCallback((submitting: boolean) => {
    isCheckinSubmittingRef.current = submitting;
    setIsCheckinSubmitting(submitting);
  }, []);
  // Why(H-07): PurchaseCompleteModal [바로 타석 배정] 비동기 재조회 연타/이중 진입을 동기 차단한다.
  const isPostPurchaseAllocatingRef = useRef<boolean>(false);

  const parseStoreMetaSafe = useCallback((raw: unknown): Record<string, unknown> | null => {
    if (!raw) return null;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const parsed = JSON.parse(trimmed) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
    return null;
  }, []);

  // 자정(KST) 일자 롤오버 및 심야 영업 전환 시 당일 공휴일·셀프 서비스 연장·영업시간 정책을 자동 재동기화
  // Why(HIGH-01/MEDIUM-04): 선제 일일 래치 대신 5분 쿨다운 + 서버 evaluated_date === todayCompact 확인 시에만
  // 완료 처리하여 심야 00:00→02:01 전환 및 일시 오프라인 복구 후에도 누락 없이 재동기화한다.
  useEffect(() => {
    if (!selfServiceExtendEnabled || isDemoRuntime) return;
    let cancelled = false;
    const ROLLOVER_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
    const checkDateRollover = async () => {
      const todayCompact = getKstCompactDate();
      const evaluated = selfServiceWindowMeta?.todaySummary?.evaluated_date || '';
      if (evaluated && evaluated === todayCompact) {
        return;
      }
      const nowMs = Date.now();
      if (nowMs - lastSelfServiceRefreshAttemptAtRef.current < ROLLOVER_RETRY_COOLDOWN_MS) {
        return;
      }
      lastSelfServiceRefreshAttemptAtRef.current = nowMs;
      try {
        const info = await api.getStoreInfo();
        if (cancelled) return;
        let parsedMetaObj: Record<string, unknown> | null = null;
        try {
          parsedMetaObj = parseStoreMetaSafe(info.meta_data);
        } catch {
          parsedMetaObj = null;
        }
        if (info.open_time) setStoreOpenTime(info.open_time);
        if (info.close_time) setStoreCloseTime(info.close_time);
        if (Array.isArray(info.break_times)) setStoreBreakTimes(info.break_times);
        setIsStore24h(Boolean(info.is_24h));
        setIsStoreClosed(Boolean(info.is_closed));
        setStoreClosedReason(info.closed_reason ?? null);
        syncedStorePolicyRef.current = {
          openTime: info.open_time || '06:00',
          closeTime: info.close_time || '24:00',
          is24h: Boolean(info.is_24h),
          isClosed: Boolean(info.is_closed),
          closedReason: info.closed_reason ?? null,
        };
        const opObj =
          parsedMetaObj?.operation &&
          typeof parsedMetaObj.operation === 'object' &&
          !Array.isArray(parsedMetaObj.operation)
            ? (parsedMetaObj.operation as Record<string, unknown>)
            : null;
        const sseCfg =
          opObj?.self_service_extension &&
          typeof opObj.self_service_extension === 'object' &&
          !Array.isArray(opObj.self_service_extension)
            ? (opObj.self_service_extension as Record<string, unknown>)
            : null;
        if (sseCfg !== null) {
          const isSseOn = Boolean(sseCfg.enabled === true && sseCfg.allow_kiosk !== false);
          setSelfServiceExtendEnabled(isSseOn);
          if (!isSseOn) {
            setSelfServiceWindowMeta(null);
            return;
          }
        }
        setSelfServiceWindowMeta(
          extractKioskSelfServiceWindowMeta({
            todaySelfService: info.today_self_service ?? null,
            parsedMeta: parsedMetaObj,
            openTime: info.open_time,
            closeTime: info.close_time,
            is24h: info.is_24h,
            isClosed: info.is_closed,
          })
        );
      } catch {
        // 자정 갱신 실패 시 5분 후 재시도 (Fail-Open 로컬 폴백 유지)
      }
    };
    const timerId = window.setInterval(() => {
      void checkDateRollover();
    }, 60000);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [selfServiceExtendEnabled, isDemoRuntime, selfServiceWindowMeta?.todaySummary?.evaluated_date, parseStoreMetaSafe]);
  const [hwFailAlert, setHwFailAlert] = useState<{ bayNo: number; resId: string } | null>(null);
  const [hwFailCountdown, setHwFailCountdown] = useState<number>(10);

  useEffect(() => {
    if (!hwFailAlert) return;
    setHwFailCountdown(10);
    const timer = setInterval(() => {
      setHwFailCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          setHwFailAlert(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [hwFailAlert]);
  const [closingPromptModal, setClosingPromptModal] = useState<{
    isVisible: boolean;
    maxMin: number;
    closeTime: string;
    title?: string;
    reason?: string;
    message?: string;
    noticeText?: string;
    onConfirm: () => void;
    onCancel: () => void;
  } | null>(null);
  const [completedAllocationInfo, setCompletedAllocationInfo] = useState<{
    bayNo: number | string;
    oldBayNo?: number | string;
    floor?: string | number | null;
    durationMin: number;
    startTime?: string;
    endTime?: string;
    resId?: string;
    memberName?: string;
    memberNo?: string;
    productName?: string;
    actionLabel?: string;
    remainInfo?: string;
    payAmount?: number;
    originalAmount?: number;
    discountAmount?: number;
    usedPoints?: number;
    cardIssuer?: string;
    cardNoMasked?: string;
    terminalId?: string;
    authNo?: string;
    installmentMonths?: number;
    vatYn?: string;
    checkinMode?: string;
    noticeMessage?: string;
    issuedShortgameTickets?: KioskShortgameTicket[];
  } | null>(null);
  const [completedPurchaseInfo, setCompletedPurchaseInfo] = useState<CompletedPurchaseInfo | null>(null);
  const completedAllocationInfoRef = useRef(completedAllocationInfo);
  completedAllocationInfoRef.current = completedAllocationInfo;
  const [inactivityCountdown, setInactivityCountdown] = useState<number | null>(null);
  const inactivityCountdownRef = useRef<number | null>(null);
  inactivityCountdownRef.current = inactivityCountdown;
  const resetInactivityTimerRef = useRef<(() => void) | null>(null);
  const inactivityGhostClickUntilRef = useRef<number>(0);

  const stopInactivityEventPropagation = useCallback((e: React.SyntheticEvent) => {
    e.stopPropagation();
  }, []);

  const handleDismissInactivityWarning = useCallback((e?: React.SyntheticEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    inactivityGhostClickUntilRef.current = Date.now() + INACTIVITY_GHOST_CLICK_GUARD_MS;
    setInactivityCountdown(null);
    inactivityCountdownRef.current = null;
    resetInactivityTimerRef.current?.();
  }, []);

  const [wakeShieldMode, setWakeShieldMode] = useState<'NONE' | 'AUTO_WAKE' | 'MANUAL_TAP'>('NONE');
  const wakeShieldUntilRef = useRef<number>(0);
  const wakeShieldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearWakeTouchShield = useCallback(() => {
    if (wakeShieldTimerRef.current) {
      clearTimeout(wakeShieldTimerRef.current);
      wakeShieldTimerRef.current = null;
    }
    wakeShieldUntilRef.current = 0;
    setWakeShieldMode('NONE');
  }, []);

  const activateWakeTouchShield = useCallback((source: 'AUTO_WAKE' | 'MANUAL_TAP') => {
    if (wakeShieldTimerRef.current) {
      clearTimeout(wakeShieldTimerRef.current);
      wakeShieldTimerRef.current = null;
    }
    const durationMs = resolveWakeShieldDurationMs(source);
    wakeShieldUntilRef.current = Date.now() + durationMs;
    setWakeShieldMode(source);
    wakeShieldTimerRef.current = setTimeout(() => {
      wakeShieldUntilRef.current = 0;
      wakeShieldTimerRef.current = null;
      setWakeShieldMode('NONE');
    }, durationMs);
  }, []);

  // Why: Auto-Wake 직후 700ms(수동 터치 해제 직후 300ms) 동안 React 마운트·페인트 이전 0ms 시점부터
  //      캡처 단계에서 오터치(다가가며 대기화면 풀려다 뻗은 손)를 무소음 흡수해 엉뚱한 메뉴 진입을 차단한다.
  useEffect(() => {
    const absorbWakeMidAirTap = (ev: Event) => {
      if (
        stepRef.current === 'MAIN_DASHBOARD' &&
        isWakeTouchShieldActive(wakeShieldUntilRef.current)
      ) {
        ev.preventDefault();
        ev.stopPropagation();
        if ('stopImmediatePropagation' in ev && typeof ev.stopImmediatePropagation === 'function') {
          ev.stopImmediatePropagation();
        }
      }
    };
    const shieldEvents = ['touchstart', 'pointerdown', 'mousedown', 'click'];
    shieldEvents.forEach((evName) => window.addEventListener(evName, absorbWakeMidAirTap, true));
    return () => {
      shieldEvents.forEach((evName) => window.removeEventListener(evName, absorbWakeMidAirTap, true));
      if (wakeShieldTimerRef.current) {
        clearTimeout(wakeShieldTimerRef.current);
        wakeShieldTimerRef.current = null;
      }
    };
  }, []);
  const keepAuthAfterPurchaseRef = useRef(false);
  const [hasPreservedAuthSession, setHasPreservedAuthSession] = useState(false);
  const setPreservedAuthSession = useCallback((active: boolean) => {
    keepAuthAfterPurchaseRef.current = active;
    setHasPreservedAuthSession(active);
  }, []);

  // 미들웨어 헬스체크 및 키오스크 설정 로드
  const [isMiddlewareOffline, setIsMiddlewareOffline] = useState(false);
  const [isNetworkOffline, setIsNetworkOffline] = useState(false);
  const [isRetryingNetwork, setIsRetryingNetwork] = useState(false);
  const [networkRetryFeedback, setNetworkRetryFeedback] = useState<{
    message: string;
    type: 'checking' | 'error' | 'success';
  } | null>(null);
  const [isKioskActive, setIsKioskActive] = useState(true);
  const isProductShopForegroundBlocked =
    isSettingsOpen ||
    isAdminPinOpen ||
    errorModal.isVisible ||
    Boolean(errorMasterCard) ||
    inactivityCountdown !== null ||
    settings.isMaintenanceMode ||
    !isKioskActive ||
    isNetworkOffline ||
    paymentRetryStatus.active ||
    isParkingPopupOpen ||
    (isMiddlewareOffline && storeOperationMode !== 'BALL_DISPENSER') ||
    Boolean(closingPromptModal?.isVisible) ||
    Boolean(hwFailAlert);
  isProductShopForegroundBlockedRef.current = isProductShopForegroundBlocked;
  const [inactiveNotice, setInactiveNotice] = useState<string>('');
  const [kioskMenuConfigs, setKioskMenuConfigs] = useState<KioskMenuConfig[]>([]);
  const [shortgameConfig, setShortgameConfig] = useState<KioskShortgameConfig | null>(null);
  const [customMenuNotice, setCustomMenuNotice] = useState<{ title: string; desc: string } | null>(null);

  const effectiveKioskMenuConfigs = React.useMemo(() => {
    if (!shortgameConfig?.is_walk_in_mode || !shortgameConfig.category_name) {
      return kioskMenuConfigs;
    }
    const sgLabel = `${shortgameConfig.category_name} 발권`;
    const sgDesc = `${shortgameConfig.category_name} 현장 줄서기 입장권을 간편하게 발권합니다.`;
    if (!kioskMenuConfigs || kioskMenuConfigs.length === 0) {
      return kioskMenuConfigs;
    }
    return kioskMenuConfigs.map((m) =>
      canonicalizeKioskMenuId(m.menu_id) === 'PAR3'
        ? {
            ...m,
            menu_name: m.menu_name && !m.menu_name.includes('파3') ? m.menu_name : sgLabel,
            description: m.description && !m.description.includes('파3') ? m.description : sgDesc,
          }
        : m
    );
  }, [kioskMenuConfigs, shortgameConfig]);

  // ⚡ [안면인식 접근 시 대기화면 자동 해제 (Auto-Wake)]
  // - POS PII WS(/v1/face-terminal/ws/events)를 구독하지 않고, 기존 키오스크 전용 인증 WS(/ws/kiosk)
  //   onMessage 콜백이 최신 게이트 상태(step/Auto-Wake/영업중/호기 격리)를 stale closure 없이 평가하도록 ref 동기화.
  const autoWakeGateRef = useRef<Omit<KioskApproachWakeGateState, 'boundFaceIp'>>({
    step,
    faceApproachAutoWake: tapPolicy.faceApproachAutoWake,
    faceTerminalEnabled: effectiveFaceTerminalEnabled,
    isDemoRuntime,
    isNetworkOffline,
    isMaintenanceMode: settings.isMaintenanceMode,
    isKioskActive,
    isStoreClosed,
    isSettingsOpen,
    isAdminPinOpen,
  });
  autoWakeGateRef.current = {
    step,
    faceApproachAutoWake: tapPolicy.faceApproachAutoWake,
    faceTerminalEnabled: effectiveFaceTerminalEnabled,
    isDemoRuntime,
    isNetworkOffline,
    isMaintenanceMode: settings.isMaintenanceMode,
    isKioskActive,
    isStoreClosed,
    isSettingsOpen,
    isAdminPinOpen,
  };

  useEffect(() => {
    const isDemoEnvironment = 
      import.meta.env.VITE_DEMO_MODE === 'true' ||
      (typeof window !== 'undefined' && (
        window.location.search.includes('demo=true') ||
        window.location.search.includes('demo=1') ||
        window.location.pathname.includes('/demo/') ||
        window.location.hostname.endsWith('segnet.co.kr') ||
        window.location.hostname.endsWith('golfos.co.kr')
      ));

    // Why(R2-M-01): 매장코드/API URL 전환 직후 이전 매장의 비동기 폴링 응답이 새 매장 상태를 역덮어쓰지 않도록 취소 플래그·시퀀스 가드 적용
    let isStorePollingCancelled = false;
    let checkMwSeq = 0;
    let loadSettingsSeq = 0;

    const checkMw = async () => {
      if (isStorePollingCancelled) return;
      if (isDemoEnvironment) {
        setIsMiddlewareOffline(false);
        setIsNetworkOffline(false);
        return;
      }
      const seq = ++checkMwSeq;
      const [status, isConnected] = await Promise.all([
        api.getMiddlewareStatus(),
        api.checkConnection(),
      ]);
      if (isStorePollingCancelled || seq !== checkMwSeq) return;
      // Why(HIGH-1): 네트워크/백엔드 단절 중에는 network-offline-modal(재시도/자동복구)이 우선해야 하므로
      //              미들웨어 오프라인 플래그는 백엔드 연결 정상 상태에서만 활성화한다.
      setIsMiddlewareOffline(isConnected ? !status.online : false);
      setIsNetworkOffline(!isConnected);
      if (!isConnected) {
        recordKioskBlackBox('API_ERROR', '[NETWORK_OFFLINE] checkConnection 통신 실패 감지');
      }
    };

    // F05: 재기동(Reboot) 시 잔여 선점 락 자동 해제 및 로컬 상태 정리
    setSelectedBayNo(null);
    setSelectedBayNos([]);
    selectedBayNoRef.current = null;
    selectedBayNosRef.current = [];
    api.releaseOrphanedLocks().catch(() => {});

    const handleWindowOnline = () => {
      setIsNetworkOffline(false);
      setIsMiddlewareOffline(false);
      recordKioskBlackBox('HW_STATUS', '[NETWORK_ONLINE] 네트워크 통신 복구 감지');
      api.writeKioskLog('NETWORK_ONLINE', '네트워크 통신 정상 복구 - 키오스크 정상 운영 재개').catch(() => {});
      if (!getKioskSettings().deviceKey) {
        void bootstrapLocalKioskSettings();
      }
      void hydrateKioskDeviceSettingsFromServer();
      loadBays();
    };
    const handleWindowOffline = () => {
      setIsNetworkOffline(true);
      recordKioskBlackBox('API_ERROR', '[NETWORK_OFFLINE] 인터넷/서버 네트워크 단절 감지');
      api.writeKioskLog('NETWORK_OFFLINE', '인터넷/공유기 네트워크 단절 감지 - Fail-Safe 잠금 전환').catch(() => {});
    };

    // [H-1] 프로덕션 터치스크린 0.5초 롱프레스 우클릭(contextmenu) 및 브라우저 새로고침/뒤로가기 단축키 원천 차단
    const handleBlockContextMenu = (e: MouseEvent) => {
      if (!import.meta.env.DEV) {
        e.preventDefault();
      }
    };
    const handleBlockBrowserNavigationKeys = (e: KeyboardEvent) => {
      if (import.meta.env.DEV) return;
      const keyLower = (e.key || '').toLowerCase();
      const ctrlOrCmd = e.ctrlKey || e.metaKey;
      // 엔지니어 비상 하드 리로드(Ctrl+Shift+R)만 예외 허용
      // Why: F11/F12는 배리어프리 물리 키패드(HKP-200D) 음량 제어 키로 예약되어 차단 목록에서 의도적 제외한다.
      if (ctrlOrCmd && e.shiftKey && keyLower === 'r') return;
      if (
        keyLower === 'f5' ||
        keyLower === 'browserback' ||
        keyLower === 'browserforward' ||
        (e.altKey && (keyLower === 'arrowleft' || keyLower === 'arrowright' || keyLower === 'home')) ||
        (ctrlOrCmd && e.shiftKey && ['i', 'j', 'c'].includes(keyLower)) ||
        (ctrlOrCmd && ['r', 'n', 't', 'w', 'p', 's', 'u', 'l', 'h', 'j', 'f'].includes(keyLower))
      ) {
        e.preventDefault();
      }
    };

    window.addEventListener('online', handleWindowOnline);
    window.addEventListener('offline', handleWindowOffline);
    window.addEventListener('contextmenu', handleBlockContextMenu);
    window.addEventListener('keydown', handleBlockBrowserNavigationKeys);

    const loadSettings = async () => {
      if (isStorePollingCancelled) return;
      const seq = ++loadSettingsSeq;
      try {
        if (!isDemoEnvironment) {
          if (!getKioskSettings().deviceKey) {
            await bootstrapLocalKioskSettings();
          }
          if (isStorePollingCancelled || seq !== loadSettingsSeq) return;
          void hydrateKioskDeviceSettingsFromServer();
        }
        const kioskConfig = await api.getKioskSystemSettings();
        if (isStorePollingCancelled || seq !== loadSettingsSeq) return;
        if (kioskConfig) {
          if (Array.isArray(kioskConfig.menu_zone_mappings)) {
            const nextMappings = kioskConfig.menu_zone_mappings;
            setKioskMenuConfigs(prev => {
              const nextStr = JSON.stringify(nextMappings);
              const prevStr = JSON.stringify(prev);
              return nextStr !== prevStr ? nextMappings : prev;
            });
          }
          setIsKioskActive(kioskConfig.is_active ?? true);
          setInactiveNotice(kioskConfig.inactive_notice || '');
          if (kioskConfig.parking && typeof kioskConfig.parking === 'object') {
            const nextParking = resolveEffectiveParkingConfig(null, kioskConfig.parking);
            setServerParkingConfig((prev) =>
              JSON.stringify(prev) !== JSON.stringify(nextParking) ? nextParking : prev
            );
          }
        }
      } catch (err) {
        console.error('Failed to fetch kiosk menu configs:', err);
      }
    };

    checkMw();
    loadSettings();
    const interval = setInterval(() => {
      checkMw();
      loadSettings();
    }, 10000); // 10초 주기 Polling 및 어드민 설정 실시간 동기화
    return () => {
      isStorePollingCancelled = true;
      window.removeEventListener('online', handleWindowOnline);
      window.removeEventListener('offline', handleWindowOffline);
      window.removeEventListener('contextmenu', handleBlockContextMenu);
      window.removeEventListener('keydown', handleBlockBrowserNavigationKeys);
      clearInterval(interval);
    };
  }, [settings.storeCode, settings.apiUrl]);

  useEffect(() => {
    recordKioskBlackBox(
      'STEP',
      `화면 이동: ${step}${purpose ? ` (목적: ${purpose})` : ''}`,
      selectedBayNo ? { bayNo: selectedBayNo } : null
    );
  }, [step, purpose, selectedBayNo]);

  const showErrorModal = (
    message: string, 
    title?: string, 
    isHw: boolean = false, 
    errorCode?: string | number,
    onCloseCallback?: () => void,
    onRetryCallback?: () => void
  ) => {
    const resolvedTitle = title || (isHw ? '타석 기기 가동 확인 필요' : '타석 배정 오류');
    api.writeKioskLog(
      isHw ? 'HW_START_ERROR' : 'UI_ERROR_MODAL',
      `[${resolvedTitle}] ${message}${errorCode ? ` (Code: ${errorCode})` : ''}`,
      authMember?.member_no
    ).catch(() => {});

    setErrorModal({
      isVisible: true,
      title: resolvedTitle,
      message,
      errorCode,
      isHardwareFail: isHw,
      onCloseCallback,
      onRetryCallback
    });
  };

  // 실시간 타석 데이터 상태
  const [bays, setBays] = useState<Bay[]>([]);
  const allStoreFloors = React.useMemo(() => {
    const floorSet = new Set<string>();
    for (const b of bays) {
      const fl = b.floor
        ? String(b.floor).trim().toUpperCase()
        : b.floor_no
          ? `${b.floor_no}F`
          : '';
      if (fl) floorSet.add(fl);
    }
    return Array.from(floorSet);
  }, [bays]);
  const hasActivePeriodMembership = React.useMemo(() => {
    if (!authMember?.assets) return false;
    return authMember.assets.some((a) => {
      if (a.is_assignable === false || isNonAssignableKioskAssetStatus(a)) return false;
      const lt = String(a.logic_type || 'PERIOD').toUpperCase();
      return (lt === 'PERIOD' || lt === 'MEMBERSHIP') && (a.remain_days === undefined || a.remain_days >= 0);
    });
  }, [authMember]);
  const [zoneLabelMap, setZoneLabelMap] = useState<Record<string, string>>({});
  const [photoUrl, setPhotoUrl] = useState<string | undefined>(undefined);
  const [logoUrl, setLogoUrl] = useState<string | undefined>(undefined);
  const storeInfoSyncedRef = useRef<boolean>(false);
  const syncedStorePolicyRef = useRef<{
    openTime: string;
    closeTime: string;
    is24h: boolean;
    isClosed: boolean;
    closedReason: string | null;
  } | null>(null);

  const loadBaysSeqRef = useRef<number>(0);
  const syncMasterSeqRef = useRef<number>(0);
  const isLockerHoldingRef = useRef<boolean>(false);

  const loadBays = async () => {
    const seq = ++loadBaysSeqRef.current;
    try {
      const data = await api.getBays();
      // Why(M-03): 느린 5초 폴링 응답이 최신 WS/배정 직후 타석 상태를 역덮어쓰기하지 않도록 최신 시퀀스만 반영
      if (seq !== loadBaysSeqRef.current) return true;
      setBays(data);
      return true;
    } catch {
      console.error('Failed to load bays');
      return false;
    }
  };

  // 0. 가맹점 상호명 및 동적 체크인 정책 로드 + WebSocket 실시간 채널 연결
  useEffect(() => {
    storeInfoSyncedRef.current = false;
    syncedStorePolicyRef.current = null;
    // Why([H-06] / Zero-Regression L-3): 매장 전환 직후 getStoreInfo()/getShortgameConfig() 지연·실패 시
    // 구 매장의 TEST·BALL_DISPENSER·faceTerminalEnabled·shortgameConfig 상태가 누수되지 않도록 선제 리셋한다.
    setStoreMonitoringMode('LIVE');
    setStoreDispenserLocationLabel(null);
    setSelfServiceExtendEnabled(false);
    setSelfServiceWindowMeta(null);
    setShortgameConfig(null);
    setFaceTerminalEnabled(
      resolveKioskFaceTerminalEnabledFromMeta(undefined, isDemoRuntime, settings.storeCode)
    );
    lastSelfServiceRefreshAttemptAtRef.current = 0;
    setShowDispenserFlow(false);
    setAuthCenterHud(null);
    setStoreOperationMode(getCachedStoreOperationMode());
    const syncMasterAndStoreInfo = async () => {
      const seq = ++syncMasterSeqRef.current;
      try {
        const isOnlineNow = await api.checkConnection();
        const [masterData, info, sgCfg, staffCallAvail] = await Promise.all([
          api.getKioskMasterData(),
          api.getStoreInfo(),
          isOnlineNow ? api.getShortgameConfig().catch(() => null) : Promise.resolve(null),
          isOnlineNow ? api.getStaffCallAvailability(settings.deviceId).catch(() => null) : Promise.resolve(null),
        ]);
        if (seq !== syncMasterSeqRef.current) return;
        if (sgCfg !== null) {
          setShortgameConfig(sgCfg);
        }
        if (staffCallAvail !== null) {
          setStaffCallAvailability(staffCallAvail);
        }
        if (Array.isArray(masterData?.zones) && masterData.zones.length > 0) {
          const nextZoneMap: Record<string, string> = {};
          for (const z of masterData.zones) {
            if (z?.zone_code && z?.zone_name) {
              nextZoneMap[String(z.zone_code).trim().toUpperCase()] = String(z.zone_name).trim();
            }
          }
          setZoneLabelMap(nextZoneMap);
        }
        setStoreName(info.store_nm);
        if (info.open_time) {
          setStoreOpenTime(info.open_time);
        }
        if (info.close_time) {
          setStoreCloseTime(info.close_time);
        }
        if (Array.isArray(info.break_times)) {
          setStoreBreakTimes(info.break_times);
        }
        setIsStore24h(Boolean(info.is_24h));
        setIsStoreClosed(Boolean(info.is_closed));
        setStoreClosedReason(info.closed_reason ?? null);
        if (typeof info.prepare_time_min === 'number' && Number.isFinite(info.prepare_time_min) && info.prepare_time_min >= 0) {
          setStorePrepareMin(Math.floor(info.prepare_time_min));
        }
        setCheckinPolicy(info.checkin_policy);
        const resolvedOpMode: StoreOperationMode =
          info.operation_mode === 'BALL_DISPENSER' ? 'BALL_DISPENSER' : 'STANDARD';
        setStoreOperationMode(resolvedOpMode);
        const resolvedMonitoringMode: 'LIVE' | 'TEST' =
          info.monitoring_mode === 'TEST' || isStoreTestMonitoringMode(info.meta_data) ? 'TEST' : 'LIVE';
        setStoreMonitoringMode(resolvedMonitoringMode);
        // Why([B-04]): LIVE 운영 매장 동기화 시 사무실 QA 중 잔류한 localStorage.VAN_MOCK 키를 즉시 정리한다.
        if (resolvedMonitoringMode === 'LIVE' && !isDemoRuntime && import.meta.env.PROD) {
          try {
            localStorage.removeItem('VAN_MOCK');
          } catch {
            // ignore storage errors
          }
          kioskVanClient.setConfig({ isMock: false });
        }
        const resolvedDispenserLabel =
          info.dispenser_location_label ?? extractDispenserLocationLabelFromMeta(info.meta_data) ?? null;
        setStoreDispenserLocationLabel(resolvedDispenserLabel);
        if (resolvedOpMode === 'BALL_DISPENSER' && getKioskSettings().dispenserVoiceGuideEnabled !== false) {
          const effStoreCd = info.store_cd || api.getStoreCd();
          const currentApiUrl = getKioskSettings().apiUrl;
          void preloadDispenserVoiceGuide({
            storeCd: effStoreCd,
            kind: 'daily',
            locationLabel: resolvedDispenserLabel,
            apiUrl: currentApiUrl,
            fetcher: (k, spd, sig) => api.fetchDispenserVoiceGuideWav(k, spd, sig),
          });
          void preloadDispenserVoiceGuide({
            storeCd: effStoreCd,
            kind: 'member',
            locationLabel: resolvedDispenserLabel,
            apiUrl: currentApiUrl,
            fetcher: (k, spd, sig) => api.fetchDispenserVoiceGuideWav(k, spd, sig),
          });
        }
        setLogoUrl(info.logo_url);
        setPhotoUrl(info.photo_url);

        if (info.meta_data || info.bay_number_order || info.today_self_service) {
          try {
            const parsedMetaObj = parseStoreMetaSafe(info.meta_data);
            const meta = parsedMetaObj as {
              integration?: { face_terminal_yn?: boolean };
              operation?: { self_service_extension?: { enabled?: boolean; allow_kiosk?: boolean } };
            } | null;
            const faceYn = resolveKioskFaceTerminalEnabledFromMeta(parsedMetaObj, isDemoRuntime);
            setFaceTerminalEnabled(faceYn);
            setHasKioskFaceTerminal(isDemoRuntime ? true : api.hasDedicatedKioskFaceTerminal(parsedMetaObj));
            setHasKioskWebcamAi(isDemoRuntime ? false : hasKioskWebcamCapabilityFromMeta(parsedMetaObj));
            if (parsedMetaObj) {
              api.resolveKioskFaceTerminalIp(parsedMetaObj);
            }
            const resolvedBayOrder = info.bay_number_order ?? extractBayNumberOrderFromMeta(parsedMetaObj) ?? 'ASC';
            setBayNumberOrder(resolvedBayOrder);
            const sseCfg = meta?.operation?.self_service_extension;
            const isSseOn = Boolean(sseCfg && sseCfg.enabled === true && sseCfg.allow_kiosk !== false);
            setSelfServiceExtendEnabled(isSseOn);
            setSelfServiceWindowMeta(
              isSseOn
                ? extractKioskSelfServiceWindowMeta({
                    todaySelfService: info.today_self_service ?? null,
                    parsedMeta: parsedMetaObj,
                    openTime: info.open_time,
                    closeTime: info.close_time,
                    is24h: info.is_24h,
                    isClosed: info.is_closed,
                  })
                : null
            );
            lastSelfServiceRefreshAttemptAtRef.current = 0;
            if (getKioskSettings().bayNumberOrder !== resolvedBayOrder) {
              saveKioskSettings({ bayNumberOrder: resolvedBayOrder }, { syncRemote: false });
            }
          } catch {
            setFaceTerminalEnabled(isDemoRuntime);
            setHasKioskFaceTerminal(isDemoRuntime);
            setSelfServiceExtendEnabled(false);
            setSelfServiceWindowMeta(null);
            if (info.bay_number_order) {
              setBayNumberOrder(info.bay_number_order);
            }
          }
        } else {
          setFaceTerminalEnabled(isDemoRuntime);
          setHasKioskFaceTerminal(isDemoRuntime);
          setSelfServiceExtendEnabled(false);
          setSelfServiceWindowMeta(null);
        }
        syncedStorePolicyRef.current = {
          openTime: info.open_time || '06:00',
          closeTime: info.close_time || '24:00',
          is24h: Boolean(info.is_24h),
          isClosed: Boolean(info.is_closed),
          closedReason: info.closed_reason ?? null,
        };
        if (isOnlineNow) {
          storeInfoSyncedRef.current = true;
          if (!isDemoRuntime) {
            void runKioskPowerNetworkCheckin();
          }
        }
      } catch (err) {
        console.warn('Failed to sync kiosk master and store info:', err);
      }
    };
    syncMasterAndStoreInfo();
    loadBays();

    let wsBayDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleWsLoadBays = () => {
      if (wsBayDebounceTimer) clearTimeout(wsBayDebounceTimer);
      wsBayDebounceTimer = setTimeout(() => {
        wsBayDebounceTimer = null;
        loadBays();
      }, 250);
    };

    // [Phase 2: WS-2] WebSocket 실시간 수신 연결
    // bay_updated 이벤트를 받으면 폴링 없이 즉시 setBays 및 loadBays 실행
    const wsCleanup = api.connectBayWebSocket(
      (updatedBay) => {
        // 단일 타석 온라인 업데이트 — 전체 재조회 없이 O(n) 부분 갱신 + loadBays 확정 갱신
        setBays(prev => prev.map(b => b.bay_no === updatedBay.bay_no ? { ...b, ...updatedBay } : b));
        scheduleWsLoadBays();
      },
      (msg) => {
        const data = msg as Record<string, unknown>;
        if (data.type === 'kiosk_approach_wake' || data.event_type === 'KIOSK_APPROACH_WAKE') {
          const boundFaceIp = (safeReadKioskStorage('face_terminal_ip') || '').trim();
          if (
            shouldTriggerKioskApproachWake(data, {
              ...autoWakeGateRef.current,
              boundFaceIp,
            })
          ) {
            const incomingIp = String(data.device_ip || '').trim();
            const detectedType = String(data.detected_type || 'VISITOR');
            api.writeKioskLog(
              'KIOSK_START',
              `안면인식 단말기 고객 접근 자동 해제 (Auto-Wake, type=${detectedType}, ip=${incomingIp || '-'})`
            );
            activateWakeTouchShield('AUTO_WAKE');
            stepRef.current = 'MAIN_DASHBOARD';
            setStep('MAIN_DASHBOARD');
          }
          return;
        }
        if (data.type === 'kiosk_face_detected' || data.event_type === 'KIOSK_FACE_DETECTED') {
          // Why: 파3 줄서기 발권(PAR3_ALLOCATION) 및 상품 매대(PRODUCT_SHOP)에 머무는 동안에만
          // 워처 안면인식 Push를 전달해 다른 화면의 회원 상태 오염·불필요한 리렌더를 원천 차단한다.
          const activeStep = stepRef.current;
          if (activeStep !== 'PAR3_ALLOCATION' && activeStep !== 'PRODUCT_SHOP') {
            return;
          }
          const detectedMemberNo = String(data.member_no || '').trim();
          if (!detectedMemberNo) {
            return;
          }
          const faceSignal: KioskWalkinFaceSignal = {
            memberNo: detectedMemberNo,
            deviceIp: String(data.device_ip || '').trim(),
            role: String(data.role || 'KIOSK').trim(),
            serialNo: Number(data.serial_no || 0) || 0,
            receivedAtMs: Date.now(),
          };
          if (activeStep === 'PAR3_ALLOCATION') {
            setKioskWalkinFaceSignal(faceSignal);
          } else {
            setKioskProductShopFaceSignal(faceSignal);
          }
          return;
        }
        if (data.type === 'kiosk_staff_call_update') {
          const payloadStoreCd = typeof data.store_cd === 'string' ? data.store_cd.trim() : '';
          const activeStoreCd = String(settings.storeCode || '').trim();
          if (payloadStoreCd && activeStoreCd && payloadStoreCd !== activeStoreCd) {
            return;
          }
          if (!data.pos_only) {
            setStaffCallLiveUpdate({
              call_request_id: typeof data.call_request_id === 'string' ? data.call_request_id : undefined,
              status: typeof data.status === 'string' ? data.status : undefined,
              message: typeof data.message === 'string' ? data.message : undefined,
              acked_by: typeof data.acked_by === 'string' ? data.acked_by : undefined,
            });
          }
          return;
        }
        if (data.type === 'middleware_offline') {
          console.warn('[WS-Kiosk] 미들웨어 오프라인 신호 수신');
        }
        // [H-3] 비동기 SeatTransferWorker / 타석 제어 POWER_ON 지연 신호 수신 시 현재 완료 안내 중인 대상 타석이면 즉시 안내 배너 점등
        if (data.type === 'hardware_alert' && data.level !== 'WARNING') {
          const activeAlloc = completedAllocationInfoRef.current;
          const alertBayNo = Number(data.bay_no ?? 0);
          const alertResId = String(data.res_id || '');
          if (
            activeAlloc &&
            ((alertBayNo > 0 && Number(activeAlloc.bayNo) === alertBayNo) ||
              (!alertBayNo && alertResId && activeAlloc.resId && String(activeAlloc.resId) === alertResId))
          ) {
            setHwFailAlert({
              bayNo: alertBayNo > 0 ? alertBayNo : Number(activeAlloc.bayNo),
              resId: alertResId || String(activeAlloc.resId || ''),
            });
          }
        }
        const eventTypeStr = String(data.type || '');
        const isCatalogSyncEvent = ['catalog_update', 'display_category_update', 'product_updated'].includes(eventTypeStr);
        if (['bay_release', 'bay_update', 'bay_updated', 'bay_status_updated', 'bay_preoccupy', 'bay_created', 'bay_deleted', 'global_pause', 'checkin_complete', 'checkin_status', 'reservation_update', 'settings_updated', 'master_updated', 'store_updated', 'product_updated'].includes(eventTypeStr)) {
          scheduleWsLoadBays();
        }
        if (isCatalogSyncEvent || ['settings_updated', 'global_pause', 'master_updated', 'store_updated'].includes(eventTypeStr)) {
          syncMasterAndStoreInfo();
        }
        if (isCatalogSyncEvent && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('lm-kiosk-catalog-updated', { detail: { type: eventTypeStr } }));
        }
      }
    );

    // [M-1 성능 최적화] 5초 폴링은 경량 실시간 타석 조회(loadBays)만 단독 수행하고,
    // 무거운 전체 마스터(회원·상품·라카 localStorage 직렬화)는 초기 부팅 + 5분 저주파 주기 + WS 정책 이벤트로 분리
    // (단, 아침 부팅 시 백엔드 지연 기동으로 초기 동기화가 미완료된 경우 온라인 복구 즉시 1회 자동 동기화)
    const bayInterval = setInterval(() => {
      loadBays();
      if (!storeInfoSyncedRef.current) {
        syncMasterAndStoreInfo();
      }
    }, 5000);
    const masterSyncInterval = setInterval(() => {
      syncMasterAndStoreInfo();
    }, 300000);
    const handleOnlineResync = () => {
      syncMasterAndStoreInfo();
    };
    window.addEventListener('online', handleOnlineResync);

    return () => {
      if (wsBayDebounceTimer) clearTimeout(wsBayDebounceTimer);
      wsCleanup();
      clearInterval(bayInterval);
      clearInterval(masterSyncInterval);
      window.removeEventListener('online', handleOnlineResync);
    };
  }, [settings.storeCode, settings.apiUrl, settings.terminalId, settings.deviceKey]);

  // 0-0. 기기ID / 오버라이드 변경 시 직원호출 비-PII 가용성 즉시 재조회 (매장 전환 시 이전 매장 가용성 Fail-Closed 초기화)
  useEffect(() => {
    if (prevStaffCallStoreRef.current !== settings.storeCode) {
      prevStaffCallStoreRef.current = settings.storeCode;
      setStaffCallAvailability(null);
      setStaffCallLiveUpdate(null);
    }
    if (isDemoRuntime) {
      setStaffCallAvailability(null);
      return;
    }
    let cancelled = false;
    void api
      .getStaffCallAvailability(settings.deviceId)
      .then((res) => {
        if (!cancelled && res !== null) {
          setStaffCallAvailability(res);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [settings.storeCode, settings.deviceId, settings.staffCallButtonOverride, isDemoRuntime]);

  // 0-1. 화면 전환 시 (특히 타석 배치도 진입 시) 최신 타석 데이터 즉시 강제 갱신
  useEffect(() => {
    if (step === 'TEEBOX_MAP' || step === 'MAIN_DASHBOARD' || step === 'PRACTICE_SELECT') {
      loadBays();
    }
  }, [step]);

  // 1. 토스트 알림 타이머 자동 제거
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(null), 3000);
      return () => clearTimeout(t);
    }
  }, [toast]);

  // 1-1. 회원 인증 완료 전용 모니터 중앙 HUD (1.7초 노출 + 다음 터치 시 200ms 유예 후 즉시 조기 소멸)
  useEffect(() => {
    if (!authCenterHud) return;
    if (
      (!authMember && step !== 'PAR3_ALLOCATION') ||
      errorMasterCard ||
      errorModal.isVisible ||
      isNetworkOffline ||
      paymentRetryStatus.active ||
      isSettingsOpen ||
      isAdminPinOpen ||
      inactivityCountdown !== null
    ) {
      setAuthCenterHud(null);
      return;
    }
    const hideTimer = setTimeout(() => setAuthCenterHud(null), 1700);
    const handlePointerDismiss = () => {
      if (Date.now() - authCenterHud.shownAt >= 200) {
        setAuthCenterHud(null);
      }
    };
    window.addEventListener('pointerdown', handlePointerDismiss, true);
    return () => {
      clearTimeout(hideTimer);
      window.removeEventListener('pointerdown', handlePointerDismiss, true);
    };
  }, [
    authCenterHud,
    authMember,
    step,
    errorMasterCard,
    errorModal.isVisible,
    isNetworkOffline,
    paymentRetryStatus.active,
    isSettingsOpen,
    isAdminPinOpen,
    inactivityCountdown,
  ]);

  useEffect(() => {
    if (step !== 'PAR3_ALLOCATION') {
      setKioskWalkinFaceSignal(null);
    }
  }, [step]);

  // [중원 데모 프리셋 전용] 실매장 /ws/kiosk `kiosk_face_detected` 무터치 자동인식 흐름을
  // 파3 줄서기(PAR3_ALLOCATION)·상품 매대(PRODUCT_SHOP) 진입 1.5초 후 1회 시뮬레이션한다.
  useEffect(() => {
    if (!isDemoRuntime || !isJungwonDemo || !effectiveFaceTerminalEnabled) return;
    if (step !== 'PAR3_ALLOCATION' && step !== 'PRODUCT_SHOP') return;
    if (step === 'PRODUCT_SHOP' && authMemberRef.current) return;
    const timer = window.setTimeout(() => {
      const nowMs = Date.now();
      const demoSignal: KioskWalkinFaceSignal = {
        memberNo: 'M001',
        deviceIp: '',
        role: 'KIOSK',
        serialNo: nowMs,
        receivedAtMs: nowMs,
      };
      if (stepRef.current === 'PAR3_ALLOCATION') {
        setKioskWalkinFaceSignal(demoSignal);
      } else if (stepRef.current === 'PRODUCT_SHOP') {
        setKioskProductShopFaceSignal(demoSignal);
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [step, isDemoRuntime, isJungwonDemo, effectiveFaceTerminalEnabled]);

  const showToast = (message: string, success = true) => {
    setToast({ message, success });
  };

  const showAuthCenterHud = (displayName: string, subtitle: string) => {
    setAuthCenterHud({ displayName, subtitle, shownAt: Date.now() });
  };

  // 🔄 [Self-Healing] 네트워크 단절(isNetworkOffline) 상태일 때 3초 주기로 백그라운드 헬스체크 및 무인 자동 복구
  useEffect(() => {
    if (!isNetworkOffline) {
      setNetworkRetryFeedback(null);
      return;
    }

    let recoveryCloseTimer: ReturnType<typeof setTimeout> | null = null;
    const autoRecoveryTimer = setInterval(async () => {
      if (isRetryingNetwork) return;

      const conn = await api.checkConnection();
      if (conn) {
        recordKioskBlackBox('HW_STATUS', '[NETWORK_AUTO_RECOVERED] 백그라운드 3초 헬스체크로 네트워크 자동 복구 완료');
        setNetworkRetryFeedback({
          message: lang === 'KO' ? '✅ 네트워크 연결이 자동 복구되었습니다! 화면으로 복귀합니다.' : '✅ Connection restored automatically! Returning...',
          type: 'success',
        });
        if (recoveryCloseTimer) clearTimeout(recoveryCloseTimer);
        recoveryCloseTimer = setTimeout(() => {
          setIsNetworkOffline(false);
          setIsMiddlewareOffline(false);
          setNetworkRetryFeedback(null);
          showToast(lang === 'KO' ? '네트워크 연결이 복구되었습니다.' : 'Connection restored.', true);
          loadBays();
        }, 600);
      }
    }, 3000);

    return () => {
      clearInterval(autoRecoveryTimer);
      if (recoveryCloseTimer) clearTimeout(recoveryCloseTimer);
    };
  }, [isNetworkOffline, isRetryingNetwork, lang]);

  // 📡 수동 네트워크 연결 재시도 핸들러 (버튼 로딩 피드백 및 인라인 상태 표시)
  const handleManualNetworkRetry = async () => {
    if (isRetryingNetwork) return;
    setIsRetryingNetwork(true);
    setNetworkRetryFeedback({
      message: lang === 'KO' ? '🔄 서버 및 인터넷 연결 상태를 확인하고 있습니다 (최대 2.5초)...' : '🔄 Checking server and internet connection (up to 2.5s)...',
      type: 'checking',
    });
    recordKioskBlackBox('HW_STATUS', '[NETWORK_RETRY_START] 수동 연결 재시도 시작');

    try {
      const conn = await api.checkConnection();
      if (conn) {
        setNetworkRetryFeedback({
          message: lang === 'KO' ? '✅ 네트워크 연결이 복구되었습니다! 화면으로 복귀합니다.' : '✅ Connection restored! Returning...',
          type: 'success',
        });
        recordKioskBlackBox('HW_STATUS', '[NETWORK_RETRY_SUCCESS] 연결 재시도 성공 - 정상 복귀');
        showToast(lang === 'KO' ? '네트워크 연결이 복구되었습니다.' : 'Connection restored.', true);
        setTimeout(() => {
          setIsNetworkOffline(false);
          setIsMiddlewareOffline(false);
          setNetworkRetryFeedback(null);
          setIsRetryingNetwork(false);
          loadBays();
        }, 600);
      } else {
        setNetworkRetryFeedback({
          message: lang === 'KO' ? '⚠️ 아직 서버와 통신할 수 없습니다. 랜선/공유기 연결을 확인한 뒤 다시 시도해 주세요.' : '⚠️ Network still unreachable. Please check cable or router and try again.',
          type: 'error',
        });
        recordKioskBlackBox('API_ERROR', '[NETWORK_RETRY_FAIL] 연결 재시도 실패');
        showToast(lang === 'KO' ? '아직 네트워크 연결이 복구되지 않았습니다.' : 'Network still unreachable.', false);
        setIsRetryingNetwork(false);
      }
    } catch {
      setNetworkRetryFeedback({
        message: lang === 'KO' ? '⚠️ 연결 확인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' : '⚠️ Error checking connection. Please try again.',
        type: 'error',
      });
      setIsRetryingNetwork(false);
    }
  };

  // 회원 로그아웃 및 세션 원자적 초기화 (INTRO 또는 MAIN_DASHBOARD 복귀 시 100% 대칭 클린업 보장)
  const resetKioskSessionState = (targetStep: 'INTRO' | 'MAIN_DASHBOARD') => {
    authSessionGenRef.current += 1;
    productSelectSeqRef.current += 1;
    api.clearLocalBleCache();
    api.clearLocalMemberPiiCache();
    if (authMember) {
      api.writeKioskLog('SESSION_CLOSE', `${maskDisplayName(authMember.member_name)} 회원 세션 정상 종료`, authMember.member_no);
    }
    const holdId = currentHoldResId || currentHoldResIdRef.current;
    if (holdId) {
      api.cancelHoldReservation(holdId).catch(console.error);
      setCurrentHoldResId(null);
      currentHoldResIdRef.current = null;
    }
    setCheckinResId(null);
    // 선점된 타석이 있다면 해제 (메모리 누수 및 좀비 선점 방지)
    const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
    if (bayToRelease !== null) {
      api.releaseBay(bayToRelease).catch(console.error);
    }
    const baysToRelease = selectedBayNos.length > 0 ? selectedBayNos : selectedBayNosRef.current;
    if (baysToRelease.length > 0) {
      api.releaseBays(baysToRelease).catch(console.error);
    }
    selectedBayNoRef.current = null;
    selectedBayNosRef.current = [];
    authReturnStepRef.current = null;
    keepAuthAfterPurchaseRef.current = false;
    setHasPreservedAuthSession(false);
    isVanBusyRef.current = false;
    cancelFeedbackCountdown();
    setAuthMember(null);
    setSelectedBayNo(null);
    setSelectedBayNos([]);
    setCompanionTargets([]);
    setShowCompanionModal(false);
    setSelectedLockerNo(null);
    setSelectedLockerDisplayNo(null);
    setSelectedProduct(null);
    setSelectedProductQty(1);
    setSelectedCartItems([]);
    setProductShopActiveTabId(null);
    setSelectedAssetId(null);
    setCompletedAllocationInfo(null);
    setCompletedPurchaseInfo(null);
    setInactivityCountdown(null);
    clearWakeTouchShield();
    setSelectedZoneIds([]);
    setIsAdminPinOpen(false);
    setIsSettingsOpen(false);
    setIsParkingPopupOpen(false);
    setShowDispenserFlow(false);
    setAuthCenterHud(null);
    setKioskWalkinFaceSignal(null);
    setKioskProductShopFaceSignal(null);
    productShopSuppressAutoFaceUntilRef.current = 0;
    productShopDismissedFaceMemberRef.current = null;
    productShopAutoFaceInFlightRef.current = false;
    setCustomMenuNotice(null);
    setErrorModal(prev => ({ ...prev, isVisible: false }));
    setHwFailAlert(null);
    setPurpose(null);
    setErrorMasterCard(null);
    setClosingPromptModal(null);
    setInitialAuthMode('SMART_TAG');
    setForceInitialAuthMode(false);
    isVanBusyRef.current = false;
    setIsVanBusy(false);
    isSelfServiceSubmittingRef.current = false;
    setIsSelfServiceSubmitting(false);
    isCheckinSubmittingRef.current = false;
    setIsCheckinSubmitting(false);
    isPostPurchaseAllocatingRef.current = false;
    setHasUnreversedChargeLock(false);
    setStep(targetStep);
  };

  const [isVanBusy, setIsVanBusy] = useState(false);
  const isVanBusyRef = useRef(false);
  const paymentRetryActiveRef = useRef(false);
  paymentRetryActiveRef.current = paymentRetryStatus.active;

  const setVanBusyState = useCallback((busy: boolean) => {
    isVanBusyRef.current = busy;
    setIsVanBusy(busy);
  }, []);

  const isCriticalPaymentLocked = () =>
    isVanBusyRef.current ||
    isAllocatingRef.current ||
    paymentRetryActiveRef.current ||
    isSelfServiceSubmittingRef.current ||
    isCheckinSubmittingRef.current;

  const handleLogout = () => {
    if (isCriticalPaymentLocked()) {
      showToast(
        lang === 'KO'
          ? '카드 결제 또는 타석 배정 처리 진행 중에는 종료할 수 없습니다.'
          : 'Cannot exit while payment or allocation is in progress.',
        false
      );
      return;
    }
    resetKioskSessionState(tapPolicy.introScreenMode === 'SKIP' ? 'MAIN_DASHBOARD' : 'INTRO');
  };

  const handleLogoutRef = useRef(handleLogout);
  handleLogoutRef.current = handleLogout;
  const isAdminPinOpenRef = useRef(isAdminPinOpen);
  isAdminPinOpenRef.current = isAdminPinOpen;
  const isSettingsOpenRef = useRef(isSettingsOpen);
  isSettingsOpenRef.current = isSettingsOpen;
  const isParkingPopupOpenRef = useRef(isParkingPopupOpen);
  isParkingPopupOpenRef.current = isParkingPopupOpen;
  const completedPurchaseInfoRef = useRef(completedPurchaseInfo);
  completedPurchaseInfoRef.current = completedPurchaseInfo;

  // 2. 무인기기 비활성 세션 아웃 (40초간 조작이 없으면 자동으로 복귀, 결제/파3/가입/볼배급은 90초 보호, 다른 타석 변경 세션 유지는 15초 단축)
  const hasActivePreservedPracticeSession =
    step === 'PRACTICE_SELECT' && hasPreservedAuthSession && Boolean(authMember);

  useEffect(() => {
    setInactivityCountdown(prev => (prev !== null ? null : prev));
    if (step === 'INTRO') return;
    if (
      tapPolicy.introScreenMode === 'SKIP' &&
      step === 'MAIN_DASHBOARD' &&
      !showDispenserFlow &&
      !errorMasterCard &&
      !customMenuNotice
    ) {
      return;
    }

    const timeoutMs =
      step === 'PAYMENT' ||
      step === 'PAR3_ALLOCATION' ||
      step === 'MEMBER_REGISTER' ||
      step === 'FACE_SELF_ENROLL' ||
      showDispenserFlow
        ? 90000
        : hasActivePreservedPracticeSession
          ? 15000
          : 40000;
    const warningLeadMs = hasActivePreservedPracticeSession ? 5000 : 10000;
    const warningStartSeconds = Math.max(1, Math.round(warningLeadMs / 1000));
    let warningTimeout = setTimeout(() => {}, 0);
    let sessionTimeout = setTimeout(() => {}, 0);
    let countdownInterval: ReturnType<typeof setInterval> | null = null;

    const clearAllTimers = () => {
      clearTimeout(warningTimeout);
      clearTimeout(sessionTimeout);
      if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
      }
    };

    const resetTimer = () => {
      clearAllTimers();
      setInactivityCountdown(prev => (prev !== null ? null : prev));

      warningTimeout = setTimeout(() => {
        if (
          isAllocatingRef.current ||
          isVanBusyRef.current ||
          isSelfServiceSubmittingRef.current ||
          isCheckinSubmittingRef.current ||
          paymentRetryActiveRef.current ||
          isAdminPinOpenRef.current ||
          isSettingsOpenRef.current ||
          isParkingPopupOpenRef.current ||
          completedAllocationInfoRef.current !== null ||
          completedPurchaseInfoRef.current !== null
        ) {
          resetTimer();
          return;
        }
        setInactivityCountdown(warningStartSeconds);
        countdownInterval = setInterval(() => {
          setInactivityCountdown(prev => (prev !== null && prev > 1 ? prev - 1 : prev));
        }, 1000);
      }, Math.max(0, timeoutMs - warningLeadMs));

      sessionTimeout = setTimeout(() => {
        if (
          isAllocatingRef.current ||
          isVanBusyRef.current ||
          isSelfServiceSubmittingRef.current ||
          isCheckinSubmittingRef.current ||
          paymentRetryActiveRef.current ||
          isAdminPinOpenRef.current ||
          isSettingsOpenRef.current ||
          isParkingPopupOpenRef.current ||
          completedAllocationInfoRef.current !== null ||
          completedPurchaseInfoRef.current !== null
        ) {
          resetTimer();
          return;
        }
        clearAllTimers();
        setInactivityCountdown(null);
        handleLogoutRef.current();
        showToast(
          lang === 'KO'
            ? (tapPolicy.introScreenMode === 'SKIP'
                ? '일정 시간 조작이 없어 처음 화면으로 복귀합니다.'
                : '일정 시간 조작이 없어 광고 화면으로 복귀합니다.')
            : 'Session timeout. Returning to home screen.',
          false
        );
      }, timeoutMs);
    };

    resetInactivityTimerRef.current = resetTimer;
    resetTimer();

    const handleGlobalActivity = (ev: Event) => {
      if (shouldIgnoreGlobalInactivityEvent(ev.type, inactivityCountdownRef.current !== null)) {
        return;
      }
      resetTimer();
    };
    const swallowGhostClick = (ev: MouseEvent) => {
      if (Date.now() < inactivityGhostClickUntilRef.current) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
      }
    };
    const events = ['click', 'mousemove', 'touchstart', 'keydown'];
    events.forEach(ev => window.addEventListener(ev, handleGlobalActivity));
    window.addEventListener('click', swallowGhostClick, true);
    return () => {
      resetInactivityTimerRef.current = null;
      events.forEach(ev => window.removeEventListener(ev, handleGlobalActivity));
      window.removeEventListener('click', swallowGhostClick, true);
      clearAllTimers();
    };
  }, [step, lang, tapPolicy.introScreenMode, showDispenserFlow, errorMasterCard, customMenuNotice, hasActivePreservedPracticeSession]);

  // 2-1. 비-결제 구간 VAN Busy 안전 복원 및 선점 타석 25초 주기 Heartbeat 연장
  // Why(H-04): (1) step 변경마다 25초 타이머가 0초로 초기화되는 문제를 막기 위해 boolean 활성 상태만 의존성으로 두고
  // (2) CompanionSetupModal 오픈 중에는 모달 자체 30초 하트비트와 중복 송신을 방지하며
  // (3) preoccupyBays()의 boolean false 반환(HTTP 409/403/400/422 락 상실)을 감지해 VAN 결제 전 즉시 안전 복귀한다.
  useEffect(() => {
    if (step !== 'PAYMENT' && step !== 'PAR3_ALLOCATION' && !showDispenserFlow) {
      setVanBusyState(false);
    }
  }, [step, showDispenserFlow, setVanBusyState]);

  const isPreoccupyHeartbeatActive =
    !showCompanionModal &&
    (step === 'PRACTICE_SELECT' ||
      step === 'MEMBER_AUTH' ||
      step === 'PAYMENT' ||
      step === 'MEMBER_REGISTER' ||
      step === 'PRODUCT_SHOP' ||
      step === 'ASSET_SELECT');

  useEffect(() => {
    if (!isPreoccupyHeartbeatActive) {
      return;
    }
    let cancelled = false;
    const heartbeatInterval = setInterval(() => {
      const multiBays = selectedBayNosRef.current;
      const singleBay = selectedBayNoRef.current;
      const targetBays =
        multiBays.length > 0
          ? multiBays
          : singleBay !== null
          ? [singleBay]
          : [];
      if (targetBays.length === 0) return;

      const hbAuthGen = authSessionGenRef.current;
      void api
        .preoccupyBays(targetBays)
        .then((ok) => {
          if (cancelled || ok) return;
          const failStatus =
            typeof api.getLastPreoccupyStatus === 'function' ? api.getLastPreoccupyStatus() : null;
          const failDetail =
            typeof api.getLastPreoccupyError === 'function' ? api.getLastPreoccupyError() : null;
          console.warn(
            `[KioskApp] Preoccupy heartbeat returned false (bays=${targetBays.join(',')}, status=${failStatus ?? 'ERR'}): ${failDetail || 'no-detail'}`
          );
          recordKioskBlackBox(
            'ALLOCATION',
            `[HEARTBEAT_LOCK_LOST] 선점 하트비트 실패 (bays=${targetBays.join(',')}, status=${failStatus ?? 'ERR'})`,
            failDetail || undefined
          );
          // 하드 거절(409 선점 탈취/점검 전환, 403/400/422)이고 VAN·배정 처리 중이 아닐 때만 즉시 안전 복귀
          const isHardRejection =
            failStatus === 409 || failStatus === 403 || failStatus === 400 || failStatus === 422;
          if (
            isHardRejection &&
            authSessionGenRef.current === hbAuthGen &&
            !isCriticalPaymentLocked()
          ) {
            const lostMsg =
              typeof api.resolvePreoccupyFailureMessage === 'function'
                ? api.resolvePreoccupyFailureMessage(
                    '선택하신 타석의 선점 상태가 해제되었거나 점검 상태로 전환되었습니다. 타석을 다시 선택해 주세요.',
                    'Your selected teebox reservation lock was lost. Please select a teebox again.',
                    lang
                  )
                : '선택하신 타석의 선점 상태가 해제되었습니다. 타석을 다시 선택해 주세요.';
            setSelectedBayNo(null);
            selectedBayNoRef.current = null;
            setSelectedBayNos([]);
            selectedBayNosRef.current = [];
            setCompanionTargets([]);
            setSelectedProduct(null);
            setSelectedAssetId(null);
            setSelectedCartItems([]);
            setClosingPromptModal(null);
            setCurrentHoldResId(null);
            currentHoldResIdRef.current = null;
            authReturnStepRef.current = null;
            setPreservedAuthSession(false);
            setAuthMember(null);
            // Why(P2-1): 동반자 다중 타석 중 일부만 타인에게 선점 탈취되어 409가 발생한 경우
            // 본인 단말기가 아직 점유 중인 잔여 타석 락을 즉시 해제해 최대 3분 유령 선점을 방지한다(백엔드가 terminal_id 소유권 검증).
            if (targetBays.length > 1) {
              void api.releaseBays(targetBays).catch((relErr) => {
                console.warn('[KioskApp] Heartbeat 409 partial multi-bay release failed:', relErr);
              });
            }
            setStep('PRACTICE_SELECT');
            void loadBays();
            showErrorModal(lostMsg, '타석 선점 만료 안내');
          }
        })
        .catch((hbErr: unknown) => {
          if (cancelled) return;
          console.warn('[KioskApp] Preoccupy heartbeat exception:', hbErr);
          recordKioskBlackBox(
            'ALLOCATION',
            `[HEARTBEAT_ERR] 선점 하트비트 예외 (bays=${targetBays.join(',')})`,
            hbErr instanceof Error ? hbErr.message : String(hbErr)
          );
        });
    }, 25000);
    return () => {
      cancelled = true;
      clearInterval(heartbeatInterval);
    };
  }, [isPreoccupyHeartbeatActive, lang]);

  // 🔒 [Zero-Residual Ephemeral Auth Guard]
  // 공용 무인 키오스크에서 앞 고객의 인증 세션(authMember)이 메인/대기/타석선택 화면에 잔류하여
  // 뒷사람이 오배정·결제하는 사고를 원천 차단 (일회성 트랜잭션 모달 이탈 시 즉시 자동 파기)
  // Why(M-01): 동반자 0원 회원권 배정 진행 중(isAllocatingRef)이나 마감 단축 확인 모달(closingPromptModal) 노출 중에는
  // authMember를 조기 파기하지 않아 취소 시 setPreservedAuthSession(true) 세션 유지 계약을 보존한다.
  useEffect(() => {
    if (!authMember) return;
    if (step === 'INTRO' || step === 'MAIN_DASHBOARD') {
      setAuthMember(null);
      return;
    }
    if (step === 'PRACTICE_SELECT' && !showCompanionModal && !keepAuthAfterPurchaseRef.current) {
      if (!isAllocatingRef.current && !isAllocating && !closingPromptModal?.isVisible) {
        setAuthMember(null);
      }
    }
  }, [step, authMember, showCompanionModal, closingPromptModal?.isVisible, isAllocating]);

  // 행위 완료 후 메인화면(MAIN_DASHBOARD)으로 세션 초기화 복귀
  const handleLogoutToHome = () => {
    resetKioskSessionState('MAIN_DASHBOARD');
  };

  // 매장 휴무일 및 당일 운영시간(open_time ~ close_time) 통합 사전 진입 가드
  const guardStoreOperatingHours = (actionLabel: string): boolean => {
    const policy =
      storeInfoSyncedRef.current && syncedStorePolicyRef.current
        ? syncedStorePolicyRef.current
        : TimeMaster.resolveCachedStoreOperatingPolicy(safeReadKioskStorage('LM_STORE_INFO'));
    if (!policy) {
      return true;
    }

    if (policy.isClosed) {
      const actionWithParticle =
        actionLabel.endsWith('배정') || actionLabel.endsWith('이동') || actionLabel.endsWith('체크인')
          ? `${actionLabel}을`
          : `${actionLabel}을(를)`;
      showErrorModal(
        policy.closedReason
          ? `오늘은 매장 휴무일(${policy.closedReason})로 ${actionWithParticle} 진행할 수 없습니다.`
          : `오늘은 매장 휴무일로 ${actionWithParticle} 진행할 수 없습니다.`,
        '매장 휴무일 안내'
      );
      return false;
    }

    const opWindow = TimeMaster.evaluateStoreOperatingWindow(
      policy.openTime ?? storeOpenTime,
      policy.closeTime ?? storeCloseTime,
      TimeMaster.getSyncedDate(),
      { is24h: policy.is24h }
    );
    if (!opWindow.isOpen) {
      const blockNotice = TimeMaster.buildOperatingHoursBlockMessage(opWindow, actionLabel, lang);
      showErrorModal(blockNotice.message, blockNotice.title);
      return false;
    }
    return true;
  };

  // 실시간 미니 모니터 타석 클릭 단축키
  const handleMiniBayClick = async (bayNo: number) => {
    if (miniBayLockingRef.current) {
      return;
    }
    if (!guardStoreOperatingHours('타석 배정')) {
      return;
    }
    const miniTargetBay = bays.find(b => Number(b.bay_no) === Number(bayNo));
    if (miniTargetBay && !isBayTrulyAvailableForKiosk(miniTargetBay)) {
      const hwState = evaluateBayHardwareState(miniTargetBay);
      showToast(
        hwState.isBallEmpty
          ? `${bayNo}번 타석은 볼 공급 부족 상태로 선택할 수 없습니다.`
          : hwState.isBlocked
            ? `${bayNo}번 타석은 기기 점검 중으로 선택할 수 없습니다.`
            : '현재 즉시 배정할 수 없는 타석입니다.',
        false
      );
      return;
    }
    miniBayLockingRef.current = true;
    const reqAuthGen = authSessionGenRef.current;
    showToast(lang === 'KO' ? `${bayNo}번 타석 선점 시도 중...` : `Securing teebox ${bayNo}...`);
    try {
      const success = await api.preoccupyBay(bayNo);
      if (success) {
        // Why(R2-M-01/A2-M02): 선점 대기 중 사용자가 다른 메뉴·설정/PIN 모달로 이동했거나 세션이 변경된 경우
        //                      화면 납치를 차단하고 락을 즉시 반환한 뒤 타석 현황을 재동기화한다.
        if (
          stepRef.current !== 'MAIN_DASHBOARD' ||
          authSessionGenRef.current !== reqAuthGen ||
          isSettingsOpenRef.current ||
          isAdminPinOpenRef.current
        ) {
          void api.releaseBay(bayNo)
            .catch((err) => {
              console.warn('[KioskApp] Stale mini-bay rollback releaseBay failed:', err);
            })
            .finally(() => {
              void loadBays();
            });
          return;
        }
        setSelectedBayNo(bayNo);
        selectedBayNoRef.current = bayNo;
        void loadBays();
        // 타석이 선점된 상태로 연습타석 배정 방식(회원권/일일권) 분기 모달로 직행
        setStep('PRACTICE_SELECT');
      } else {
        showToast(
          api.resolvePreoccupyFailureMessage(
            '이미 다른 고객님께서 선택 중이거나 예약 불가능한 타석입니다.',
            'Failed to secure teebox.',
            lang
          ),
          false
        );
      }
    } catch {
      showToast(
        api.resolvePreoccupyFailureMessage(
          '타석 선점 처리 중 오류가 발생했습니다.',
          'Failed to preoccupy teebox.',
          lang
        ),
        false
      );
    } finally {
      miniBayLockingRef.current = false;
    }
  };

  // 결제 취소 핸들러 (HOLD 예약 취소 + 선점 타석 릴리즈 + 상태 롤백)
  const handlePaymentCancel = async () => {
    // Why(R2-H-01/A2-H02): 동일 PAYMENT 화면의 50ms 연타는 stepRef !== 'PAYMENT' 및 동기 락으로 즉시 차단하되,
    //                      동기 step 이탈 완료 즉시 isCancellingPaymentRef를 해제해 후속 신규 결제 세션의 취소가 무음 드롭되지 않게 한다.
    if (stepRef.current !== 'PAYMENT' || isCancellingPaymentRef.current) return;
    isCancellingPaymentRef.current = true;
    let holdId: string | null = null;
    let bayToRelease: number | null = null;
    let baysToRelease: number[] = [];
    try {
      // Why: 미취소 고아 결제(hasUnreversedChargeLock) 상태에서 복귀 시 장바구니·회원인증 세션이 잔류한 채
      //      매대/라카 화면으로 돌아가 동일 주문 2차 과금이 발생하는 사고를 차단하기 위해 무조건 홈으로 완전 초기화한다.
      if (hasUnreversedChargeLock) {
        handleLogoutToHome();
        return;
      }
      holdId = currentHoldResId || currentHoldResIdRef.current;
      bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
      baysToRelease = selectedBayNos.length > 0 ? [...selectedBayNos] : [...selectedBayNosRef.current];

      setCurrentHoldResId(null);
      currentHoldResIdRef.current = null;
      setSelectedBayNo(null);
      selectedBayNoRef.current = null;
      setSelectedBayNos([]);
      selectedBayNosRef.current = [];
      setSelectedLockerNo(null);
      setSelectedLockerDisplayNo(null);
      setSelectedProduct(null);
      setSelectedProductQty(1);
      setCompanionTargets([]);
      setSelectedAssetId(null);
      setCheckinResId(null);
      setHasUnreversedChargeLock(false);
      setClosingPromptModal(null);
      authReturnStepRef.current = null;

      if (purpose === 'PURCHASE_PRODUCT') {
        // Why: 결제 확인 화면에서 [이전 단계] 복귀 시 담아둔 장바구니 품목과 직전 탭(기타 상품)을 보존해
        // 수량 수정/추가 후 재결제할 수 있게 한다 (홈 복귀·타임아웃·결제 완료 시에만 초기화).
        stepRef.current = 'PRODUCT_SHOP';
        setStep('PRODUCT_SHOP');
      } else if (purpose === 'EXTEND_LOCKER') {
        setSelectedCartItems([]);
        setProductShopActiveTabId(null);
        stepRef.current = 'LOCKER_EXTEND';
        setStep('LOCKER_EXTEND');
      } else {
        setSelectedCartItems([]);
        setProductShopActiveTabId(null);
        keepAuthAfterPurchaseRef.current = false;
        setHasPreservedAuthSession(false);
        setAuthMember(null);
        stepRef.current = 'PRACTICE_SELECT';
        setStep('PRACTICE_SELECT');
      }
    } finally {
      isCancellingPaymentRef.current = false;
    }

    const releaseTasks: Promise<unknown>[] = [];
    if (holdId) {
      releaseTasks.push(api.cancelHoldReservation(holdId).catch(console.error));
    }
    if (bayToRelease !== null) {
      releaseTasks.push(api.releaseBay(bayToRelease).catch(console.error));
    }
    if (baysToRelease.length > 0) {
      releaseTasks.push(api.releaseBays(baysToRelease).catch(console.error));
    }
    if (releaseTasks.length > 0) {
      await Promise.allSettled(releaseTasks);
      void loadBays();
    }
  };

  // 메인 대시보드로 복귀 (세부 프로세스 중단 및 가상 락 정리)
  const handleGoHome = () => {
    if (isCriticalPaymentLocked()) {
      showToast(
        lang === 'KO'
          ? '카드 결제 또는 타석 배정 처리 진행 중에는 화면을 이동할 수 없습니다.'
          : 'Cannot leave screen while payment or allocation is in progress.',
        false
      );
      return;
    }
    resetKioskSessionState('MAIN_DASHBOARD');
  };

  // 직전 화면 단계로 복귀 핸들러
  const handleGoBack = () => {
    if (isCriticalPaymentLocked()) {
      showToast(
        lang === 'KO'
          ? '카드 결제 또는 타석 배정 처리 진행 중에는 이전 화면으로 이동할 수 없습니다.'
          : 'Cannot go back while payment or allocation is in progress.',
        false
      );
      return;
    }
    if (step === 'MEMBER_AUTH') {
      authSessionGenRef.current += 1;
      setForceInitialAuthMode(false);
      // 🛡️ BUG-P05 / AUD-H03: 일일 타석권 상품 매대(PRODUCT_SHOP) 또는 결제창(PAYMENT)에서 [👤 회원 인증하고 혜택 받기]를 눌러 진입한 경우,
      // [이전 단계로] 터치 시 타석 선점 락을 해제하지 않고 복귀하되, 성별 전용 상품은 비회원/부적격 상태에서 PAYMENT 진입을 차단(PRODUCT_SHOP 회수)
      if (purpose === 'ALLOCATE_DAILY' && (selectedBayNo ?? selectedBayNoRef.current) !== null) {
        if (authReturnStepRef.current === 'PAYMENT' && selectedProduct) {
          authReturnStepRef.current = null;
          const canReturnToDailyPayment =
            evaluateKioskGenderEligibility(selectedProduct, {
              isAuthenticated: Boolean(authMember),
              memberGender: authMember?.gender,
            }).allowed &&
            evaluateKioskTargetGroupEligibility(selectedProduct, {
              isAuthenticated: Boolean(authMember),
              memberGroupId: authMember?.group_id,
            }).allowed &&
            evaluateKioskRepurchaseCooldown(selectedProduct, {
              isAuthenticated: Boolean(authMember),
              now: TimeMaster.getSyncedDate(),
            }).allowed;
          if (canReturnToDailyPayment) {
            setStep('PAYMENT');
            return;
          }
          setSelectedProduct(null);
          setStep('PRODUCT_SHOP');
          return;
        }
        authReturnStepRef.current = null;
        setStep('PRODUCT_SHOP');
        return;
      }
      if (
        purpose === 'PURCHASE_PRODUCT' &&
        (authReturnStepRef.current === 'PRODUCT_SHOP' || authReturnStepRef.current === 'PAYMENT')
      ) {
        const canReturnToPaymentAsGuest =
          selectedCartItems.length > 0
            ? !summarizeKioskCart(selectedCartItems).requiresMemberAuth
            : Boolean(selectedProduct && isKioskGuestPurchasableProduct(selectedProduct));
        if (
          authReturnStepRef.current === 'PAYMENT' &&
          canReturnToPaymentAsGuest
        ) {
          authReturnStepRef.current = null;
          setStep('PAYMENT');
          return;
        }
        authReturnStepRef.current = null;
        if (selectedCartItems.length === 0) {
          setSelectedProduct(null);
        }
        setStep('PRODUCT_SHOP');
        return;
      }
      if (purpose === 'ALLOCATE_MEMBERSHIP' || purpose === 'ALLOCATE_DAILY') {
        const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
        if (bayToRelease !== null) {
          api.releaseBay(bayToRelease).catch(console.error);
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
        }
        const baysToRelease = selectedBayNos.length > 0 ? selectedBayNos : selectedBayNosRef.current;
        if (baysToRelease.length > 0) {
          api.releaseBays(baysToRelease).catch(console.error);
          setSelectedBayNos([]);
          selectedBayNosRef.current = [];
        }
        setStep('PRACTICE_SELECT');
        return;
      }
      handleGoHome();
    } else if (step === 'FACE_SELF_ENROLL') {
      resetKioskSessionState('MAIN_DASHBOARD');
    } else if (step === 'MEMBER_REGISTER') {
      if (
        purpose === 'PURCHASE_PRODUCT' ||
        purpose === 'EXTEND_LOCKER' ||
        purpose === 'MOVE_BAY' ||
        purpose === 'CHECKIN_RESERVATION' ||
        purpose === 'SELF_SERVICE_EXTEND' ||
        ((purpose === 'ALLOCATE_MEMBERSHIP' || purpose === 'ALLOCATE_DAILY') && ((selectedBayNo ?? selectedBayNoRef.current) !== null || selectedBayNos.length > 0))
      ) {
        setStep('MEMBER_AUTH');
        return;
      }
      handleGoHome();
    } else if (step === 'PRODUCT_SHOP') {
      if (purpose === 'ALLOCATE_DAILY') {
        authSessionGenRef.current += 1;
        setClosingPromptModal(null);
        const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
        if (bayToRelease !== null) {
          api.releaseBay(bayToRelease).catch(console.error);
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
        }
        authReturnStepRef.current = null;
        setPreservedAuthSession(false);
        setAuthMember(null);
        setStep('PRACTICE_SELECT');
        return;
      }
      handleGoHome();
    } else if (step === 'ASSET_SELECT') {
      authSessionGenRef.current += 1;
      setClosingPromptModal(null);
      setPreservedAuthSession(false);
      setSelectedAssetId(null);
      setAuthMember(null);
      const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
      if (bayToRelease !== null) {
        api.releaseBay(bayToRelease).catch(console.error);
        setSelectedBayNo(null);
        selectedBayNoRef.current = null;
      }
      setStep('PRACTICE_SELECT');
    } else if (step === 'PAYMENT') {
      void handlePaymentCancel();
    } else if (
      step === 'PRACTICE_SELECT' ||
      step === 'PAR3_ALLOCATION' ||
      step === 'LOCKER_EXTEND' ||
      step === 'TEEBOX_MAP' ||
      step === 'CHECKIN_SELECT'
    ) {
      handleGoHome();
    } else {
      handleGoHome();
    }
  };

  const handleStartKiosk = () => {
    api.writeKioskLog('KIOSK_START', '키오스크 스크린 터치 시작');
    activateWakeTouchShield('MANUAL_TAP');
    stepRef.current = 'MAIN_DASHBOARD';
    setStep('MAIN_DASHBOARD');
  };

  // ⚡ [메인 대시보드 공용] 연습 타석 배정 진입 핸들러
  const handlePracticeTeeboxAction = () => {
    if (!guardStoreOperatingHours('타석 배정')) {
      return;
    }
    // Why(H-07): 메인 대시보드에서 타 메뉴 진입 시 진행 중인 구매 완료 후 회원 재조회(onAllocateNow) 세션을 즉시 무효화한다.
    authSessionGenRef.current += 1;
    if (storeOperationMode === 'BALL_DISPENSER') {
      setStep('MAIN_DASHBOARD');
      setShowDispenserFlow(true);
      return;
    }
    setStep('PRACTICE_SELECT');
  };

  // ⚡ [메인 대시보드 공용] 예약 타석 체크인 진입 핸들러
  const handleCheckinAction = () => {
    authSessionGenRef.current += 1;
    setPurpose('CHECKIN_RESERVATION');
    setInitialAuthMode('SMART_TAG');
    setForceInitialAuthMode(false);
    if (authMember) {
      setStep('CHECKIN_SELECT');
    } else {
      setStep('MEMBER_AUTH');
    }
  };

  // 🔄 [안 A 탈출구] 본인확인 팝업 생략 모드에서 오인식·타인 인식 시 즉시 재인증(전화번호 키패드 강제 우선) 전환
  const handleReauthenticate = (options?: {
    preserveBayLock?: boolean;
    returnStep?: 'PRODUCT_SHOP' | 'PAYMENT' | null;
    cancelHold?: boolean;
    clearSelectedProduct?: boolean;
    clearSelectedLocker?: boolean;
  }) => {
    if (isCriticalPaymentLocked()) {
      showToast(
        lang === 'KO'
          ? '카드 결제 또는 타석 배정 처리 진행 중에는 회원을 변경할 수 없습니다.'
          : 'Cannot switch member while payment or allocation is in progress.',
        false
      );
      return;
    }
    authSessionGenRef.current += 1;
    api.clearLocalBleCache();
    setClosingPromptModal(null);
    setAuthCenterHud(null);
    setKioskProductShopFaceSignal(null);
    setPreservedAuthSession(false);
    setAuthMember(null);
    setSelectedAssetId(null);
    if (options?.cancelHold) {
      const holdId = currentHoldResId || currentHoldResIdRef.current;
      if (holdId) {
        api.cancelHoldReservation(holdId).catch(console.error);
        setCurrentHoldResId(null);
        currentHoldResIdRef.current = null;
      }
    }
    if (options?.clearSelectedLocker) {
      setSelectedLockerNo(null);
      setSelectedLockerDisplayNo(null);
    }
    if (options?.clearSelectedProduct) {
      setSelectedProduct(null);
      setSelectedProductQty(1);
      setSelectedCartItems([]);
      setProductShopActiveTabId(null);
    }
    if (options?.preserveBayLock === false) {
      const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
      if (bayToRelease !== null) {
        api.releaseBay(bayToRelease).catch(console.error);
        setSelectedBayNo(null);
        selectedBayNoRef.current = null;
      }
    }
    if (options?.returnStep !== undefined) {
      authReturnStepRef.current = options.returnStep;
    }
    setInitialAuthMode('PHONE_KEYPAD');
    setForceInitialAuthMode(true);
    setStep('MEMBER_AUTH');
  };

  // 상품 매대(PRODUCT_SHOP) 진입/이탈 시 무터치 안면인식 기준 시각·시그널 초기화
  useEffect(() => {
    if (step === 'PRODUCT_SHOP') {
      productShopEnteredAtMsRef.current = Date.now();
      productShopLastHandledFaceAtRef.current = 0;
      productShopLastConsumedFaceSerialRef.current = 0;
      setKioskProductShopFaceSignal(null);
    } else {
      productShopAutoFaceInFlightRef.current = false;
      setKioskProductShopFaceSignal(null);
    }
  }, [step]);

  // [무터치 상품매대 자동 회원인증] 일일 타석권(ALLOCATE_DAILY) · 회원권/상품 구매(PURCHASE_PRODUCT)에서
  // 기존 백엔드 워처(/ws/kiosk `kiosk_face_detected`) Push 수신 시 최초 1인 한정 즉시 회원 혜택을 적용한다.
  useEffect(() => {
    if (!kioskProductShopFaceSignal) return;
    if (kioskProductShopFaceSignal.receivedAtMs === productShopLastHandledFaceAtRef.current) return;
    if (productShopAutoFaceInFlightRef.current) return;

    const boundFaceIp = (safeReadKioskStorage('face_terminal_ip') || '').trim();

    const accepted = shouldAcceptKioskProductShopAutoFace(kioskProductShopFaceSignal, {
      step,
      purpose,
      enabled:
        effectiveFaceTerminalEnabled &&
        settings.authMethods?.FACE !== false &&
        (!isDemoRuntime || isJungwonDemo) &&
        !isBarrierFreeActive,
      hasAuthenticatedMember: Boolean(authMemberRef.current),
      isForegroundBlocked: isProductShopForegroundBlocked,
      isStoreClosed,
      isInFlight: productShopAutoFaceInFlightRef.current,
      boundFaceIp,
      enteredShopAtMs: productShopEnteredAtMsRef.current,
      lastConsumedSerialNo: productShopLastConsumedFaceSerialRef.current,
      suppressedUntilMs: productShopSuppressAutoFaceUntilRef.current,
      dismissedMemberNo: productShopDismissedFaceMemberRef.current?.memberNo ?? null,
      dismissedMemberUntilMs: productShopDismissedFaceMemberRef.current?.untilMs ?? 0,
    });
    if (!accepted) return;

    productShopLastHandledFaceAtRef.current = kioskProductShopFaceSignal.receivedAtMs;
    if ((kioskProductShopFaceSignal.serialNo || 0) > 0) {
      productShopLastConsumedFaceSerialRef.current = Number(kioskProductShopFaceSignal.serialNo);
    }

    const reqAuthGen = authSessionGenRef.current;
    const targetPurpose = purpose;
    const targetMemberNo = kioskProductShopFaceSignal.memberNo;
    productShopAutoFaceInFlightRef.current = true;

    void (async () => {
      try {
        const resolved = await api.getMember(targetMemberNo);
        if (
          authSessionGenRef.current !== reqAuthGen ||
          stepRef.current !== 'PRODUCT_SHOP' ||
          purposeRef.current !== targetPurpose ||
          authMemberRef.current !== null ||
          isProductShopForegroundBlockedRef.current ||
          !resolved ||
          !resolved.member_no
        ) {
          return;
        }
        const resolvedWithChannel: Member = {
          ...resolved,
          auth_channel: resolved.auth_channel || 'FACE',
        };
        setAuthMember(resolvedWithChannel);
        const maskedName = maskDisplayName(resolvedWithChannel.member_name, '회원');
        showAuthCenterHud(`${maskedName} 님`, '회원 인증 완료 · 회원 혜택 적용');
        void api.writeKioskLog(
          'AUTH_SUCCESS',
          `[상품매대 무터치 안면인증] ${maskedName} 회원 자동 적용 (${maskHp(resolvedWithChannel.hp)}, purpose=${targetPurpose})`,
          resolvedWithChannel.member_no
        );
      } catch (autoErr) {
        // 휴회/정지/미존재/일시 오류는 비회원 결제 흐름을 방해하지 않고 조용히 무시
        console.warn('[KioskApp] product-shop auto-face lookup skipped:', autoErr);
      } finally {
        productShopAutoFaceInFlightRef.current = false;
      }
    })();
  }, [
    kioskProductShopFaceSignal,
    step,
    purpose,
    authMember,
    effectiveFaceTerminalEnabled,
    isDemoRuntime,
    isJungwonDemo,
    isProductShopForegroundBlocked,
    isStoreClosed,
  ]);

  const handleProductShopSwitchToGuest = () => {
    if (isCriticalPaymentLocked()) {
      showToast(
        lang === 'KO'
          ? '카드 결제 또는 타석 배정 처리 진행 중에는 비회원으로 전환할 수 없습니다.'
          : 'Cannot switch to guest while payment or allocation is in progress.',
        false
      );
      return;
    }
    authSessionGenRef.current += 1;
    const prevMemberNo = authMemberRef.current?.member_no || null;
    const nowMs = Date.now();
    productShopSuppressAutoFaceUntilRef.current = nowMs + KIOSK_AUTO_FACE_GLOBAL_SUPPRESS_MS;
    productShopDismissedFaceMemberRef.current = prevMemberNo
      ? { memberNo: prevMemberNo, untilMs: nowMs + KIOSK_AUTO_FACE_SAME_MEMBER_SUPPRESS_MS }
      : null;
    api.clearLocalBleCache();
    setAuthCenterHud(null);
    setPreservedAuthSession(false);
    setAuthMember(null);
    setSelectedAssetId(null);
    setSelectedProduct(null);
    setSelectedProductQty(1);
    setSelectedCartItems([]);
    setProductShopActiveTabId(null);
    setKioskProductShopFaceSignal(null);
    showToast('비회원 모드로 전환되었습니다.', true);
  };

  const handleSwitchDailyShopToMembershipAsset = () => {
    if (!authMember || selectedBayNo === null || isCriticalPaymentLocked()) {
      return;
    }
    const targetBay = bays.find((b) => Number(b.bay_no) === Number(selectedBayNo)) || null;
    if (!targetBay) return;
    if (
      typeof targetBay.max_assignable_min === 'number' &&
      Number.isFinite(targetBay.max_assignable_min) &&
      targetBay.max_assignable_min <= 0
    ) {
      return;
    }
    const validAssets = filterValidAssignableAssets(authMember, targetBay, {
      qrCouponOnlyMode: settings.qrCouponOnlyMode,
    });
    if (validAssets.length === 0) return;
    setSelectedProduct(null);
    setSelectedProductQty(1);
    setSelectedCartItems([]);
    setClosingPromptModal(null);
    setPurpose('ALLOCATE_MEMBERSHIP');
    setSelectedAssetId(
      resolveDefaultSelectedAssetId(authMember, targetBay, {
        qrCouponOnlyMode: settings.qrCouponOnlyMode,
        autoSelectSingleAsset: tapPolicy.autoSelectSingleAsset,
        prepareMin: storePrepareMin,
        storeCloseTime,
        storeOpenTime,
        isStore24h,
        storeBreakTimes,
      })
    );
    setStep('ASSET_SELECT');
  };

  // --------------------------------------------------------------------------
  // ⚡ 세부 기능 라우팅 및 검증 엔진 (ErrorMaster-First 진단 탑재)
  // --------------------------------------------------------------------------

  // 1. 회원인증 성공 시 핸들러
  const handleAuthSuccess = async (member: Member) => {
    const myAuthGen = authSessionGenRef.current;
    setForceInitialAuthMode(false);
    // 🛡️ [QR Purpose Guard] 라카 연장·회원권/일일권 구매 퍼널에서는 QR 인증 진입을 원천 차단 (이중 방어)
    if (member.auth_channel === 'QR' && isQrDisallowedForPurpose(purpose)) {
      const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
      if (bayToRelease !== null) {
        api.releaseBay(bayToRelease).catch(console.error);
        setSelectedBayNo(null);
        selectedBayNoRef.current = null;
      }
      setAuthMember(null);
      showErrorModal(
        '라카 이용·회원권/일일권 구매 메뉴에서는 QR 인증을 사용할 수 없습니다. [AI 안면인식], [앱 스마트 체크인] 또는 [전화번호] 인증을 이용해 주세요.',
        'QR 인증 제한 메뉴 안내'
      );
      if (purpose === 'ALLOCATE_DAILY') {
        setStep('PRACTICE_SELECT');
      } else {
        setStep('MAIN_DASHBOARD');
      }
      return;
    }

    setAuthMember(member);
    const authLockerInfo = member.locker_info;
    const isAuthLockerOverdue = Boolean(
      authLockerInfo &&
      (authLockerInfo.is_overdue ||
        String(authLockerInfo.status || '').toUpperCase() === 'EXPIRED' ||
        (Array.isArray(authLockerInfo.overdue_lockers) && authLockerInfo.overdue_lockers.length > 0))
    );
    if (isAuthLockerOverdue && authLockerInfo) {
      const overdueCount = Array.isArray(authLockerInfo.overdue_lockers) && authLockerInfo.overdue_lockers.length > 0
        ? authLockerInfo.overdue_lockers.length
        : 1;
      const overdueLockerLabel = String(authLockerInfo.locker_no || authLockerInfo.display_no || '').trim();
      const overdueDaysVal = Number(authLockerInfo.overdue_days || 0);
      const extraSuffix = overdueCount > 1 ? (lang === 'KO' ? ` 외 ${overdueCount - 1}건` : ` (+${overdueCount - 1})`) : '';
      showToast(
        lang === 'KO'
          ? `⚠️ ${maskDisplayName(member.member_name)} 님, 라카 #${overdueLockerLabel}${extraSuffix} 미수(${overdueDaysVal > 0 ? `+${overdueDaysVal}일` : '만료'}) 상태입니다. 연장 또는 카운터 문의해 주세요.`
          : `⚠️ ${maskDisplayName(member.member_name, 'Member')}, Locker #${overdueLockerLabel}${extraSuffix} is overdue. Please renew or contact desk.`
      );
    } else {
      const maskedName = maskDisplayName(member.member_name, lang === 'KO' ? '회원' : 'Member');
      showAuthCenterHud(
        lang === 'KO' ? `${maskedName} 님` : maskedName,
        lang === 'KO' ? '인증되었습니다' : 'Verified'
      );
    }
    
    // 감사 로그 적재 (H-01: 실명·휴대폰 원문 PII 마스킹)
    await api.writeKioskLog('AUTH_SUCCESS', `${maskDisplayName(member.member_name)} 회원 인증 성공 (${maskHp(member.hp)}, ch=${member.auth_channel || 'STD'})`, member.member_no);
    if (authSessionGenRef.current !== myAuthGen) {
      return;
    }

    // 회원인증의 목적에 따라 다음 단계로 지능형 라우팅
    if (purpose === 'ALLOCATE_MEMBERSHIP') {
      const isQrCouponOnly = member.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false;
      // [P1-1 / H-11] 회원권 타석 배정 검증:
      // assets 배열이 존재하면 hasValidAsset 단일 판정으로 전환완료(CONVERTED)·해지·만료 자산이
      // 구형 요약 필드(member.expiry_date / remain_days)로 우회 통과하지 않도록 차단한다.
      const hasExplicitAssets = Array.isArray(member.assets) && member.assets.length > 0;
      const hasValidDays =
        !isQrCouponOnly &&
        !hasExplicitAssets &&
        Boolean(member.expiry_date && member.remain_days !== undefined && member.remain_days >= 0);
      const hasValidAsset = Boolean(
        hasExplicitAssets && member.assets!.some(a => {
          if (a.is_assignable === false || isNonAssignableKioskAssetStatus(a)) return false;
          const logicType = (a.logic_type || '').toUpperCase();
          if (logicType === 'PERIOD' || logicType === 'MEMBERSHIP') {
            if (isQrCouponOnly) return false;
            return (a.remain_days === undefined || a.remain_days >= 0) && (member.remain_days === undefined || member.remain_days >= 0);
          }
          return (
            (a.rem_count !== undefined && a.rem_count > 0) ||
            (a.remain_cnt !== undefined && a.remain_cnt > 0) ||
            (a.remain_min !== undefined && a.remain_min > 0) ||
            (a.remain_days !== undefined && a.remain_days > 0)
          );
        })
      );

      const hasPreselectedBay = (selectedBayNo ?? selectedBayNoRef.current) !== null || selectedBayNos.length > 0 || selectedBayNosRef.current.length > 0;

      if (!hasValidDays && !hasValidAsset && !hasPreselectedBay) {
        // [ErrorMaster-First 예시] 타석 미선택 상태에서 회원권 만료 또는 QR 정기권 차단 안내
        const trace = `TR-${Math.floor(100000 + Math.random() * 900000)}`;
        const hasRestrictedPeriodOnly = isQrCouponOnly && (member.qr_restricted_period_count || 0) > 0;
        await api.writeKioskLog(
          'AUTH_ERROR',
          hasRestrictedPeriodOnly
            ? `QR 인증 정기권 노출 차단 안내 (Trace ID: ${trace})`
            : `회원권 만료 제약 차단 (Trace ID: ${trace})`,
          member.member_no
        );
        if (authSessionGenRef.current !== myAuthGen) {
          return;
        }
        
        setErrorMasterCard({
          code: hasRestrictedPeriodOnly ? 'ERR_QR_COUPON_ONLY' : 'ERR_MEMBERSHIP_EXPIRED',
          detail: hasRestrictedPeriodOnly
            ? 'QR 인증은 쿠폰(횟수권·시간권) 전용입니다. 본인 전용 일반 정기권은 [AI 안면인식] 또는 [앱 스마트 체크인]을 이용해 주세요.'
            : (lang === 'KO' 
                ? '고객님의 회원권 기간이 만료되었거나 보유하신 유효 이용권이 없습니다.' 
                : 'Your membership pass has expired or you do not have any valid teebox tickets.'),
          traceId: trace
        });
        setAuthMember(null); // [Security Patch] 에러 발생 시 강제 세션 파기
        setStep('MAIN_DASHBOARD');
      } else {
        // 🛡️ BUG-M07: 타석을 선점한 상태에서 이용권이 만료/부재하더라도 락과 회원 세션(할인/포인트)을 유지한 채
        // ASSET_SELECT ('💳 일일 타석권 결제로 전환' 버튼 탑재) 또는 CompanionSetupModal로 진입 허용
        if (selectedBayNos.length > 0) {
          setShowCompanionModal(true);
          setStep('PRACTICE_SELECT');
        } else {
          const activeTargetBayNo = selectedBayNo ?? selectedBayNoRef.current;
          const targetBayForAuto =
            activeTargetBayNo !== null
              ? bays.find((b) => Number(b.bay_no) === Number(activeTargetBayNo))
              : undefined;
          setSelectedAssetId(
            resolveDefaultSelectedAssetId(member, targetBayForAuto, {
              qrCouponOnlyMode: settings.qrCouponOnlyMode,
              autoSelectSingleAsset: tapPolicy.autoSelectSingleAsset,
              prepareMin: storePrepareMin,
              storeCloseTime,
              storeOpenTime,
              isStore24h,
              storeBreakTimes,
            })
          );
          setStep('ASSET_SELECT');
        }
      }
    } else if (purpose === 'ALLOCATE_DAILY') {
      if (authReturnStepRef.current === 'PAYMENT' && selectedProduct) {
        authReturnStepRef.current = null;
        // 🛡️ [H-08] 성별 제한 상품 결제창 내 회원 변경 시 새 회원의 성별 적합성 Fail-Closed 재검증
        const genderCheck = evaluateKioskGenderEligibility(selectedProduct, {
          isAuthenticated: true,
          memberGender: member.gender,
        });
        if (!genderCheck.allowed) {
          setSelectedProduct(null);
          setStep('PRODUCT_SHOP');
          showErrorModal(
            genderCheck.message || '선택하신 상품은 성별 제한 상품입니다. 다른 상품을 선택해 주세요.',
            '성별 제한 상품 안내'
          );
          return;
        }
        // Why(W3-A02): 결제창 내 회원 변경 시 단체 전용 상품의 소속 단체 자격을 Fail-Closed 재검증한다.
        const tgCheck = evaluateKioskTargetGroupEligibility(selectedProduct, {
          isAuthenticated: true,
          memberGroupId: member.group_id,
        });
        if (!tgCheck.allowed) {
          setSelectedProduct(null);
          setStep('PRODUCT_SHOP');
          showErrorModal(
            tgCheck.message || '선택하신 상품은 지정 단체 소속 회원 전용입니다. 다른 상품을 선택해 주세요.',
            '단체 전용 상품 안내'
          );
          return;
        }
        if (extractKioskProductCooldownMin(selectedProduct) > 0 && typeof api.checkRepurchaseCooldown === 'function') {
          try {
            const liveCd = await api.checkRepurchaseCooldown(member.member_no, [
              { prod_cd: selectedProduct.prod_cd, qty: 1 },
            ]);
            if (authSessionGenRef.current !== myAuthGen) return;
            if (liveCd.blocked) {
              setSelectedProduct(null);
              setStep('PRODUCT_SHOP');
              showErrorModal(
                liveCd.message || `'${selectedProduct.prod_nm}'은(는) 재구매 보류시간 중입니다.`,
                '재구매 보류시간 안내'
              );
              return;
            }
          } catch (cdErr) {
            if (authSessionGenRef.current !== myAuthGen) return;
            setSelectedProduct(null);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              cdErr instanceof Error ? cdErr.message : '재구매 보류시간 확인에 실패했습니다.',
              '재구매 보류시간 안내'
            );
            return;
          }
        }
        setStep('PAYMENT');
      } else {
        authReturnStepRef.current = null;
        setStep('PRODUCT_SHOP');
      }
    } else if (purpose === 'PURCHASE_PRODUCT') {
      if (authReturnStepRef.current === 'PAYMENT' && (selectedProduct || selectedCartItems.length > 0)) {
        authReturnStepRef.current = null;
        const myAuthGenForPurchase = authSessionGenRef.current;
        const singleQtyForCheck = Math.max(
          1,
          Math.min(99, Math.floor(Number(selectedProductQty) || 1))
        );
        const linesToCheck =
          selectedCartItems.length > 0
            ? selectedCartItems.map((l) => ({ product: l.product, qty: l.quantity || 1 }))
            : selectedProduct
              ? [{ product: selectedProduct, qty: singleQtyForCheck }]
              : [];
        const memberAssetsForCheck = Array.isArray(member.assets) ? member.assets : [];
        const cooldownQtyByCd = new Map<string, { product: Product; qty: number }>();
        for (const { product: pCheck, qty: pQty } of linesToCheck) {
          const genderCheck = evaluateKioskGenderEligibility(pCheck, {
            isAuthenticated: true,
            memberGender: member.gender,
          });
          if (!genderCheck.allowed) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              genderCheck.message || `선택하신 상품(${pCheck.prod_nm})은 성별 제한 상품입니다. 다른 상품을 선택해 주세요.`,
              '성별 제한 상품 안내'
            );
            return;
          }
          const tgCheck = evaluateKioskTargetGroupEligibility(pCheck, {
            isAuthenticated: true,
            memberGroupId: member.group_id,
          });
          if (!tgCheck.allowed) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              tgCheck.message || `선택하신 상품(${pCheck.prod_nm})은 지정 단체 소속 회원 전용입니다. 다른 상품을 선택해 주세요.`,
              '단체 전용 상품 안내'
            );
            return;
          }
          // Why(BLOCKER-2 / HGH-02): 비회원 상품 선택 → 회원 인증 직행 시에도 판매기간 이탈 및 기존 장기권 체이닝·번들 다수량 청크 역전을
          //                          VAN 실승인 전에 선제 차단해야 사후 400 강제 망취소 사고를 원천 봉쇄할 수 있다.
          const nowForSeasonCheck = TimeMaster.getSyncedDate();
          const saleWindowCheck = evaluateKioskProductSaleWindow(pCheck, nowForSeasonCheck, pQty);
          if (!saleWindowCheck.sellable) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              saleWindowCheck.reason || `선택하신 상품(${pCheck.prod_nm})은 현재 판매 기간이 아닙니다.`,
              '판매 기간 안내'
            );
            return;
          }
          const seasonChainCheck = evaluateKioskSeasonChainingEligibility(pCheck, memberAssetsForCheck, nowForSeasonCheck, pQty);
          if (!seasonChainCheck.allowed) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              seasonChainCheck.reason || `선택하신 시즌권(${pCheck.prod_nm})은 이미 보유 중인 이용권 기간과 겹쳐 구매할 수 없습니다.`,
              '시즌권 구매 불가 안내'
            );
            return;
          }
          if (extractKioskProductCooldownMin(pCheck) > 0) {
            const prev = cooldownQtyByCd.get(pCheck.prod_cd);
            cooldownQtyByCd.set(pCheck.prod_cd, {
              product: pCheck,
              qty: (prev?.qty || 0) + pQty,
            });
          }
        }
        if (cooldownQtyByCd.size > 0) {
          for (const entry of cooldownQtyByCd.values()) {
            if (entry.qty > 1) {
              setSelectedProduct(null);
              setSelectedCartItems([]);
              setStep('PRODUCT_SHOP');
              showErrorModal(
                '재구매 보류시간이 설정된 상품은 1회 1개만 구매할 수 있습니다.',
                '재구매 보류시간 안내'
              );
              return;
            }
          }
          if (typeof api.checkRepurchaseCooldown === 'function') {
            try {
              const liveCd = await api.checkRepurchaseCooldown(
                member.member_no,
                Array.from(cooldownQtyByCd.values()).map((e) => ({
                  prod_cd: e.product.prod_cd,
                  qty: e.qty,
                }))
              );
              if (authSessionGenRef.current !== myAuthGenForPurchase) return;
              if (liveCd.blocked) {
                const firstProdNm = cooldownQtyByCd.values().next().value?.product.prod_nm || '상품';
                setSelectedProduct(null);
                setSelectedCartItems([]);
                setStep('PRODUCT_SHOP');
                showErrorModal(
                  liveCd.message || `'${firstProdNm}'은(는) 재구매 보류시간 중입니다.`,
                  '재구매 보류시간 안내'
                );
                return;
              }
            } catch (cdErr) {
              if (authSessionGenRef.current !== myAuthGenForPurchase) return;
              setSelectedProduct(null);
              setSelectedCartItems([]);
              setStep('PRODUCT_SHOP');
              showErrorModal(
                cdErr instanceof Error ? cdErr.message : '재구매 보류시간 확인에 실패했습니다.',
                '재구매 보류시간 안내'
              );
              return;
            }
          }
        }
        setStep('PAYMENT');
      } else {
        authReturnStepRef.current = null;
        setStep('PRODUCT_SHOP');
      }
    } else if (purpose === 'EXTEND_LOCKER') {
      setStep('LOCKER_EXTEND');
    } else if (purpose === 'MOVE_BAY') {
      setStep('TEEBOX_MAP');
    } else if (purpose === 'CHECKIN_RESERVATION') {
      setStep('CHECKIN_SELECT');
    } else if (purpose === 'SELF_SERVICE_EXTEND') {
      setStep('SELF_SERVICE_EXTEND');
    } else {
      setStep('MAIN_DASHBOARD');
    }
  };

  // 6. 즉석 신규 회원가입 성공 시 핸들러
  const handleRegisterSuccess = async (member: Member) => {
    const reqAuthGen = authSessionGenRef.current;
    const activeBayNo = selectedBayNo ?? selectedBayNoRef.current;
    const warnSuffix = member?.face_enroll_warning
      ? ` (${member.face_enroll_warning})`
      : '';

    // 감사 로그 적재 (H-01: 실명·휴대폰 원문 PII 마스킹)
    await api.writeKioskLog('REGISTER_SUCCESS', `즉석 회원가입 성공 (${maskDisplayName(member.member_name)}, ${maskHp(member.hp)})`, member.member_no);

    // Why(A2-M03): 감사 로그 적재 대기 중 이탈/타임아웃으로 세션 세대가 바뀌었으면 구 클로저 화면 납치·authMember 누수를 차단한다.
    if (authSessionGenRef.current !== reqAuthGen) return;

    // 🛡️ BUG-M12: 타석을 이미 선점한 뒤 [30초 신규 회원가입]을 진행한 경우, 선점 락을 해제하지 않고
    // 가입된 회원 세션(등급 할인/포인트 적립)을 유지한 채 일일 타석권 결제(PAYMENT 또는 PRODUCT_SHOP)로 즉시 연결
    if (activeBayNo !== null && (purpose === 'ALLOCATE_MEMBERSHIP' || purpose === 'ALLOCATE_DAILY')) {
      setAuthMember(member);
      setPurpose('ALLOCATE_DAILY');
      if (authReturnStepRef.current === 'PAYMENT' && selectedProduct) {
        authReturnStepRef.current = null;
        // Why(R2-H-02/A2-L02): 비회원이 성별 제한 일일권 선택 후 신규 회원가입으로 복귀할 때도 성별 자격을 토스트보다 먼저 재검증한다.
        const genderCheck = evaluateKioskGenderEligibility(selectedProduct, {
          isAuthenticated: true,
          memberGender: member.gender,
        });
        if (!genderCheck.allowed) {
          setSelectedProduct(null);
          setStep('PRODUCT_SHOP');
          showToast(
            lang === 'KO'
              ? `${maskDisplayName(member.member_name)} 님 가입이 완료되었습니다! 이용 가능한 일일권을 선택해 주세요.${warnSuffix}`
              : `Welcome ${maskDisplayName(member.member_name, 'Member')}! Please select an eligible daily pass.${warnSuffix}`,
            resolveSignupToastSuccess(member)
          );
          showErrorModal(
            genderCheck.message || `선택하신 상품(${selectedProduct.prod_nm})은 성별 제한 상품입니다. 다른 상품을 선택해 주세요.`,
            '성별 제한 상품 안내'
          );
          return;
        }
        const tgCheck = evaluateKioskTargetGroupEligibility(selectedProduct, {
          isAuthenticated: true,
          memberGroupId: member.group_id,
        });
        if (!tgCheck.allowed) {
          setSelectedProduct(null);
          setStep('PRODUCT_SHOP');
          showToast(
            lang === 'KO'
              ? `${maskDisplayName(member.member_name)} 님 가입이 완료되었습니다! 이용 가능한 일일권을 선택해 주세요.${warnSuffix}`
              : `Welcome ${maskDisplayName(member.member_name, 'Member')}! Please select an eligible daily pass.${warnSuffix}`,
            resolveSignupToastSuccess(member)
          );
          showErrorModal(
            tgCheck.message || `선택하신 상품(${selectedProduct.prod_nm})은 지정 단체 소속 회원 전용입니다. 다른 상품을 선택해 주세요.`,
            '단체 전용 상품 안내'
          );
          return;
        }
        showToast(
          lang === 'KO'
            ? `${maskDisplayName(member.member_name)} 님 가입이 완료되었습니다! 선택하신 ${activeBayNo}번 타석 일일권 결제로 이동합니다.${warnSuffix}`
            : `Welcome ${maskDisplayName(member.member_name, 'Member')}! Proceeding to Bay ${activeBayNo} Daily Pass.${warnSuffix}`,
          resolveSignupToastSuccess(member)
        );
        setStep('PAYMENT');
      } else {
        authReturnStepRef.current = null;
        showToast(
          lang === 'KO'
            ? `${maskDisplayName(member.member_name)} 님 가입이 완료되었습니다! 선택하신 ${activeBayNo}번 타석 일일권을 선택해 주세요.${warnSuffix}`
            : `Welcome ${maskDisplayName(member.member_name, 'Member')}! Please choose a Daily Pass for Bay ${activeBayNo}.${warnSuffix}`,
          resolveSignupToastSuccess(member)
        );
        setStep('PRODUCT_SHOP');
      }
      return;
    }

    // 🛡️ BUG-S05: [회원권/상품 구매] (PURCHASE_PRODUCT) 퍼널에서 [30초 신규 회원가입]을 완료한 경우,
    // 세션을 파기하지 않고 선택한 상품이 있으면 성별 검증 후 결제창으로 직행, 없으면 상품 매대(PRODUCT_SHOP)로 복귀
    if (purpose === 'PURCHASE_PRODUCT') {
      setAuthMember(member);
      showToast(
        lang === 'KO'
          ? `${maskDisplayName(member.member_name)} 님 가입이 완료되었습니다! 회원권 및 상품 구매 화면으로 이동합니다.${warnSuffix}`
          : `Welcome ${maskDisplayName(member.member_name, 'Member')}! Proceeding to Membership Shop.${warnSuffix}`,
        resolveSignupToastSuccess(member)
      );
      if (authReturnStepRef.current === 'PAYMENT' && (selectedProduct || selectedCartItems.length > 0)) {
        authReturnStepRef.current = null;
        const myAuthGenForPurchase = authSessionGenRef.current;
        const singleQtyForCheck = Math.max(
          1,
          Math.min(99, Math.floor(Number(selectedProductQty) || 1))
        );
        const linesToCheck =
          selectedCartItems.length > 0
            ? selectedCartItems.map((l) => ({ product: l.product, qty: l.quantity || 1 }))
            : selectedProduct
              ? [{ product: selectedProduct, qty: singleQtyForCheck }]
              : [];
        const memberAssetsForCheck = Array.isArray(member.assets) ? member.assets : [];
        const cooldownQtyByCd = new Map<string, { product: Product; qty: number }>();
        for (const { product: pCheck, qty: pQty } of linesToCheck) {
          const genderCheck = evaluateKioskGenderEligibility(pCheck, {
            isAuthenticated: true,
            memberGender: member.gender,
          });
          if (!genderCheck.allowed) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              genderCheck.message || `선택하신 상품(${pCheck.prod_nm})은 성별 제한 상품입니다. 다른 상품을 선택해 주세요.`,
              '성별 제한 상품 안내'
            );
            return;
          }
          const tgCheck = evaluateKioskTargetGroupEligibility(pCheck, {
            isAuthenticated: true,
            memberGroupId: member.group_id,
          });
          if (!tgCheck.allowed) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              tgCheck.message || `선택하신 상품(${pCheck.prod_nm})은 지정 단체 소속 회원 전용입니다. 다른 상품을 선택해 주세요.`,
              '단체 전용 상품 안내'
            );
            return;
          }
          // Why(BLOCKER-2 / HGH-02): 비회원 상품 선택 → 회원 인증 직행 시에도 판매기간 이탈 및 기존 장기권 체이닝·번들 다수량 청크 역전을
          //                          VAN 실승인 전에 선제 차단해야 사후 400 강제 망취소 사고를 원천 봉쇄할 수 있다.
          const nowForSeasonCheck = TimeMaster.getSyncedDate();
          const saleWindowCheck = evaluateKioskProductSaleWindow(pCheck, nowForSeasonCheck, pQty);
          if (!saleWindowCheck.sellable) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              saleWindowCheck.reason || `선택하신 상품(${pCheck.prod_nm})은 현재 판매 기간이 아닙니다.`,
              '판매 기간 안내'
            );
            return;
          }
          const seasonChainCheck = evaluateKioskSeasonChainingEligibility(pCheck, memberAssetsForCheck, nowForSeasonCheck, pQty);
          if (!seasonChainCheck.allowed) {
            setSelectedProduct(null);
            setSelectedCartItems([]);
            setStep('PRODUCT_SHOP');
            showErrorModal(
              seasonChainCheck.reason || `선택하신 시즌권(${pCheck.prod_nm})은 이미 보유 중인 이용권 기간과 겹쳐 구매할 수 없습니다.`,
              '시즌권 구매 불가 안내'
            );
            return;
          }
          if (extractKioskProductCooldownMin(pCheck) > 0) {
            const prev = cooldownQtyByCd.get(pCheck.prod_cd);
            cooldownQtyByCd.set(pCheck.prod_cd, {
              product: pCheck,
              qty: (prev?.qty || 0) + pQty,
            });
          }
        }
        if (cooldownQtyByCd.size > 0) {
          for (const entry of cooldownQtyByCd.values()) {
            if (entry.qty > 1) {
              setSelectedProduct(null);
              setSelectedCartItems([]);
              setStep('PRODUCT_SHOP');
              showErrorModal(
                '재구매 보류시간이 설정된 상품은 1회 1개만 구매할 수 있습니다.',
                '재구매 보류시간 안내'
              );
              return;
            }
          }
          if (typeof api.checkRepurchaseCooldown === 'function') {
            try {
              const liveCd = await api.checkRepurchaseCooldown(
                member.member_no,
                Array.from(cooldownQtyByCd.values()).map((e) => ({
                  prod_cd: e.product.prod_cd,
                  qty: e.qty,
                }))
              );
              if (authSessionGenRef.current !== myAuthGenForPurchase) return;
              if (liveCd.blocked) {
                const firstProdNm = cooldownQtyByCd.values().next().value?.product.prod_nm || '상품';
                setSelectedProduct(null);
                setSelectedCartItems([]);
                setStep('PRODUCT_SHOP');
                showErrorModal(
                  liveCd.message || `'${firstProdNm}'은(는) 재구매 보류시간 중입니다.`,
                  '재구매 보류시간 안내'
                );
                return;
              }
            } catch (cdErr) {
              if (authSessionGenRef.current !== myAuthGenForPurchase) return;
              setSelectedProduct(null);
              setSelectedCartItems([]);
              setStep('PRODUCT_SHOP');
              showErrorModal(
                cdErr instanceof Error ? cdErr.message : '재구매 보류시간 확인에 실패했습니다.',
                '재구매 보류시간 안내'
              );
              return;
            }
          }
        }
        setStep('PAYMENT');
      } else {
        authReturnStepRef.current = null;
        setStep('PRODUCT_SHOP');
      }
      return;
    }

    const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
    if (bayToRelease !== null) {
      api.releaseBay(bayToRelease).catch(console.error);
      setSelectedBayNo(null);
      selectedBayNoRef.current = null;
    }
    const baysToRelease = selectedBayNos.length > 0 ? selectedBayNos : selectedBayNosRef.current;
    if (baysToRelease.length > 0) {
      api.releaseBays(baysToRelease).catch(console.error);
      setSelectedBayNos([]);
      selectedBayNosRef.current = [];
    }
    // 홈 화면에서 단독 회원가입한 경우 공용 단말기 보호를 위해 세션을 유지하지 않고 홈으로 복귀
    setAuthMember(null); 
    setPurpose(null);
    showToast(
      lang === 'KO'
        ? `${maskDisplayName(member.member_name)} 님, 환영합니다! 신규 회원가입이 완료되었습니다.${warnSuffix}`
        : `Welcome ${maskDisplayName(member.member_name, 'Member')}! Registration successful.${warnSuffix}`,
      resolveSignupToastSuccess(member)
    );
    setStep('MAIN_DASHBOARD');
  };



  // 2. 타석 맵에서 타석 선택 완료
  const handleBaySelected = async (bayNo: number, sourceBayNo?: number) => {
    setSelectedBayNo(bayNo);

    if (purpose === 'ALLOCATE_MEMBERSHIP' && authMember) {
      // 회원권 타석 배정은 이용권 선택 화면으로 유도 (유효 단일 비단축 이용권 시 정책에 따라 자동 선선택)
      const targetBayForAuto = bays.find((b) => Number(b.bay_no) === Number(bayNo));
      setSelectedAssetId(
        resolveDefaultSelectedAssetId(authMember, targetBayForAuto, {
          qrCouponOnlyMode: settings.qrCouponOnlyMode,
          autoSelectSingleAsset: tapPolicy.autoSelectSingleAsset,
          prepareMin: storePrepareMin,
          storeCloseTime,
          storeOpenTime,
          isStore24h,
          storeBreakTimes,
        })
      );
      setStep('ASSET_SELECT');
      return true;
    } else if (purpose === 'ALLOCATE_DAILY') {
      // 일일권은 먼저 타석을 선택한 뒤, 60분/90분 결제 단계로 진입
      setStep('PRODUCT_SHOP');
      return true;
    } else if (purpose === 'MOVE_BAY' && authMember) {
      if (isAllocatingRef.current) return false;
      isAllocatingRef.current = true;
      setIsAllocating(true);
      // 타석 이동 완료 처리
      try {
        const effMemberNo = authMember.member_no;
        const effMemberName = (authMember.member_name || '').trim();
        const isPracticeCandidateBay = (b: Bay) => {
          if (Number(b.bay_no) >= 1000) return false;
          const zoneStr = String(b.zone || b.zone_name || '').toUpperCase();
          if (zoneStr.includes('PAR3') || zoneStr.includes('SCREEN') || zoneStr.includes('ROOM') || zoneStr.includes('파3') || zoneStr.includes('스크린')) return false;
          return true;
        };
        const targetCheckBay = bays.find(b => Number(b.bay_no) === Number(bayNo));
        if (targetCheckBay) {
          const targetHw = evaluateBayHardwareState(targetCheckBay);
          if (targetHw.isBlocked) {
            await api.releaseBay(bayNo).catch((err) => {
              console.warn('[MoveBay] Blocked bay release failed:', err);
            });
            setSelectedBayNo(null);
            selectedBayNoRef.current = null;
            await loadBays();
            showErrorModal(
              targetHw.isBallEmpty
                ? `${bayNo}번 타석이 볼 공급 부족 상태로 전환되어 이동할 수 없습니다. 다른 타석을 선택해 주세요.`
                : `${bayNo}번 타석이 기기 점검/오류 상태로 전환되어 이동할 수 없습니다. 다른 타석을 선택해 주세요.`
            );
            return false;
          }
        }
        const activeCurrentBay = bays.find(
          b => isPracticeCandidateBay(b) && isBayOwnedWithActiveSession(b, effMemberNo, effMemberName)
        );
        const nextReservedCurrentBay = !activeCurrentBay
          ? bays.find(b => {
              if (!isPracticeCandidateBay(b)) return false;
              const nextCheckinSt = String(b.next_res_checkin_status || '').toUpperCase();
              if (!['CHK', 'RSV', 'CONFIRMED', 'QUEUE', 'QUEUED', 'WAIT', 'REQ', 'COMPLETED', 'PENDING', 'REQUESTED'].includes(nextCheckinSt)) return false;
              const nextMemNo = String(b.next_res_member_no || '').trim();
              if (nextMemNo !== '') {
                return Boolean(effMemberNo && nextMemNo === String(effMemberNo).trim());
              }
              const nextResName = String(b.next_res_name || '').trim();
              return effMemberName !== '' && nextResName === effMemberName;
            })
          : undefined;
        const currentBay = activeCurrentBay || nextReservedCurrentBay;
        const resolvedSourceBayNo = sourceBayNo ?? currentBay?.bay_no;
        const res = await api.moveBay(authMember.member_no, bayNo, resolvedSourceBayNo, authMember.auth_channel);
        if (res.success) {
          const resolvedOldBayNo = res.old_bay_no ?? resolvedSourceBayNo;
          const resolvedMoveResId = res.res_id || currentBay?.res_id || '';
          // 감사 로그 적재
          await api.writeKioskLog('BAY_MOVE', `타석 이동 성공 (${resolvedOldBayNo ?? '?'}번 -> ${bayNo}번 타석으로 이동)`, authMember.member_no);
          await loadBays();
          if (res.hardware_success === false) {
            api.writeKioskLog(
              'HW_START_ERROR',
              `[타석 기기 자동 재가동] ${bayNo}번 타석 셀프 이동 후 초기 기동 지연 (res_id=${resolvedMoveResId})`,
              authMember.member_no
            ).catch(() => {});
            setHwFailAlert({ bayNo, resId: resolvedMoveResId });
          }
          showToast(res.message);
          const movedMemberName = authMember.member_name;
          const movedMemberNo = authMember.member_no;
          const targetBayObj = bays.find(b => Number(b.bay_no) === Number(bayNo));
          const fallbackRemMin = activeCurrentBay
            ? TimeMaster.getRemainingMinutes(activeCurrentBay)
            : Number(nextReservedCurrentBay?.next_res_duration_min || currentBay?.duration_min || 0);
          const remainMin = (res.remain_min ?? fallbackRemMin) || DEFAULT_SESSION_MIN;
          const formatMoveTimeStr = (raw?: string | null): string | undefined => {
            if (!raw) return undefined;
            const s = String(raw).trim();
            if (/^\d{4}$/.test(s)) return `${s.slice(0, 2)}:${s.slice(2, 4)}`;
            return s;
          };
          setAuthMember(null);
          setPurpose(null);
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          setCompletedAllocationInfo({
            bayNo: bayNo,
            oldBayNo: resolvedOldBayNo,
            floor: targetBayObj?.floor ?? targetBayObj?.floor_no ?? null,
            durationMin: remainMin,
            startTime: formatMoveTimeStr(res.start_time || currentBay?.start_time),
            endTime: formatMoveTimeStr(res.end_time || currentBay?.end_time),
            resId: resolvedMoveResId || undefined,
            memberName: movedMemberName,
            memberNo: movedMemberNo,
            productName: `${resolvedOldBayNo ?? '?'}번 → ${bayNo}번 타석 이동`,
            actionLabel: '타석 이동',
            payAmount: 0,
            checkinMode: 'MOVE_BAY',
            noticeMessage: res.auto_checked_in
              ? '빈 타석으로 이동하여 현재 시간부터 즉시 이용(준비)이 시작되었습니다.'
              : res.message
          });
          setStep('MAIN_DASHBOARD');
          return true;
        } else {
          await api.releaseBay(bayNo).catch((err) => {
            console.warn('[MoveBay] Failed move release error:', err);
          });
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          await loadBays();
          showErrorModal(res.message || '타석 이동을 진행할 수 없습니다.');
          return false;
        }
      } catch (err: unknown) {
        await api.releaseBay(bayNo).catch((relErr) => {
          console.warn('[MoveBay] Catch release error:', relErr);
        });
        setSelectedBayNo(null);
        selectedBayNoRef.current = null;
        await loadBays();
        const errMessage = err instanceof Error && err.message ? err.message : '';
        showErrorModal(errMessage || (lang === 'KO' ? '타석 이동 처리 중 오류가 발생했습니다.' : 'Failed to move teebox.'));
        return false;
      } finally {
        isAllocatingRef.current = false;
        setIsAllocating(false);
      }
    }
    return false;
  };

  // 2.5 선택한 이용권으로 타석 배정 최종 승인 처리
  const handleAssetSelected = async (memberItemId: number, overrideDurationMin?: number, acceptClosingTruncate?: boolean) => {
    if (isAllocatingRef.current) return;
    if (selectedBayNo !== null && authMember) {
      isAllocatingRef.current = true;
      setIsAllocating(true);
      try {
        const targetCheckBay = bays.find(b => Number(b.bay_no) === Number(selectedBayNo));
        if (targetCheckBay) {
          const hwState = evaluateBayHardwareState(targetCheckBay);
          if (hwState.isBlocked) {
            setClosingPromptModal(null);
            setSelectedAssetId(null);
            await api.releaseBay(selectedBayNo).catch(() => {});
            setSelectedBayNo(null);
            selectedBayNoRef.current = null;
            await loadBays();
            showErrorModal(
              hwState.isBallEmpty
                ? `선택하신 ${selectedBayNo}번 타석이 볼 공급 부족 상태로 전환되어 배정할 수 없습니다. 다른 타석을 선택해 주세요.`
                : `선택하신 ${selectedBayNo}번 타석이 기기 점검/오류 상태로 전환되어 배정할 수 없습니다. 다른 타석을 선택해 주세요.`
            );
            setStep('PRACTICE_SELECT');
            return;
          }
        }
        const targetAsset = (authMember.assets || []).find(a => String(a.member_item_id) === String(memberItemId));
        const passDuration = overrideDurationMin ?? (targetAsset?.duration_min ?? DEFAULT_SESSION_MIN);
        const res = await api.allocateBay(
          selectedBayNo, passDuration, authMember.member_no,
          undefined, undefined, memberItemId,
          'TICKET', 0,
          undefined, undefined, undefined,
          { acceptClosingTruncate, authChannel: authMember.auth_channel }
        );
        if (res.success) {
          const confirmedMemberName = authMember.member_name;
          const confirmedMemberNo = authMember.member_no;
          const effectiveDur = res.duration_min ?? passDuration;
          const targetBayObj = bays.find(b => Number(b.bay_no) === Number(selectedBayNo));
          const assetProductName = targetAsset?.item_name || targetAsset?.prod_nm || '회원 이용권';
          const rawRemCnt = targetAsset?.rem_count ?? targetAsset?.remain_cnt;
          const rawExpiry = targetAsset?.end_date || targetAsset?.expiry_date || authMember.expiry_date;
          const remainParts: string[] = [];
          if (typeof rawRemCnt === 'number' && rawRemCnt > 0) {
            remainParts.push(`잔여 ${Math.max(0, rawRemCnt - 1)}회`);
          }
          if (rawExpiry) {
            remainParts.push(`만료: ${String(rawExpiry).slice(0, 10)}`);
          }
          const remainInfoStr = remainParts.join(' / ');

          await api.writeKioskLog('BAY_ALLOCATE_MEMBERSHIP', `회원권 타석배정 완료 (${selectedBayNo}번 타석, 이용권 ID: ${memberItemId}, ${effectiveDur}분)`, authMember.member_no);
          await loadBays();
          if (res.hardware_success === false) {
            recordKioskBlackBox('HW_STATUS', `[HW_START_ERROR] ${selectedBayNo}번 타석 배정 후 기동 지연`, `res_id=${res.res_id || ''}`);
            api.writeKioskLog('HW_START_ERROR', `[타석 기기 자동 재가동] ${selectedBayNo}번 타석 배정 완료 후 초기 기동 지연 (res_id=${res.res_id || ''})`, authMember.member_no).catch(() => {});
            setHwFailAlert({ bayNo: selectedBayNo, resId: res.res_id || '' });
          }
          
          const allocatedBayNo = selectedBayNo;
          // 🔒 [1차 방어막] 배정 성공 직후 로그인 세션 및 선점 타석 상태 즉시 완전 파기 (뒷사람 무단 사용 및 유령 선택 원천 차단 - 0.001초 즉시 파기)
          setAuthMember(null);
          setSelectedAssetId(null);
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          
          const resolvedStartStr = res.start_time || res.startTime;
          const formattedStartStr = formatKioskHhMm(resolvedStartStr);
          setStep('PRACTICE_SELECT');
          setCompletedAllocationInfo({
            bayNo: allocatedBayNo,
            floor: targetBayObj?.floor ?? targetBayObj?.floor_no ?? null,
            durationMin: effectiveDur,
            startTime: resolvedStartStr,
            endTime: res.end_time || res.endTime,
            resId: res.res_id,
            memberName: confirmedMemberName,
            memberNo: confirmedMemberNo,
            productName: assetProductName,
            actionLabel: res.is_chained ? '회원권 대기 예약' : '회원권 타석 배정',
            checkinMode: res.is_chained ? 'WAITLIST_ASSIGNED' : undefined,
            noticeMessage: res.is_chained
              ? `현재 이용 중인 타석의 [대기 예약]이 완료되었습니다. 앞 세션 종료 후 [${TimeMaster.formatDisplayTime(formattedStartStr, lang, '예정 시각') || '예정 시각'}]부터 입장해 주세요.`
              : undefined,
            remainInfo: remainInfoStr || undefined,
            payAmount: 0
          });
        } else {
          // ⏰ [영업 마감 및 다음 예약 단축 승낙 룰 (SSOT)]: 10분 이상 잔여 시 단축 배정 확인 모달 표출
          if (res.closingPrompt && res.closingPrompt.max_available_min >= 10) {
            const prompt = res.closingPrompt;
            const isNextResLimit = prompt.reason === 'NEXT_RESERVATION_LIMIT';
            const promptAuthGen = authSessionGenRef.current;
            const promptBayNo = selectedBayNo;
            setClosingPromptModal({
              isVisible: true,
              maxMin: prompt.max_available_min,
              closeTime: prompt.close_time,
              reason: prompt.reason,
              title: isNextResLimit ? '⚠️ 다음 예약 이용시간 안내' : '⏰ 영업 마감 이용시간 안내',
              message: prompt.message,
              noticeText: isNextResLimit
                ? '※ 이용권 1회가 정상 차감되며, 단축된 잔여 시간에 대한 부분 환불은 불가합니다. 원치 않으시면 취소 후 다른 타석을 선택해 주세요.'
                : '※ 이용권 1회가 정상 차감되며, 단축된 잔여 시간에 대한 부분 환불은 불가합니다.',
              onConfirm: async () => {
                setClosingPromptModal(null);
                if (
                  authSessionGenRef.current !== promptAuthGen ||
                  selectedBayNoRef.current !== promptBayNo
                ) {
                  return;
                }
                await handleAssetSelected(memberItemId, prompt.max_available_min, true);
              },
              onCancel: () => {
                setClosingPromptModal(null);
                if (isNextResLimit) {
                  setSelectedAssetId(null);
                  const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
                  if (bayToRelease !== null) {
                    api.releaseBay(bayToRelease).catch(console.error);
                    setSelectedBayNo(null);
                    selectedBayNoRef.current = null;
                  }
                  setPreservedAuthSession(true);
                  setStep('PRACTICE_SELECT');
                }
              }
            });
            return;
          }
          showErrorModal(res.message || '회원 이용권 타석 배정에 실패했습니다.');
        }
      } catch (err: unknown) {
        const errMessage = err instanceof Error && err.message ? err.message : '';
        showErrorModal(errMessage || (lang === 'KO' ? '타석 배정 처리 중 시스템 오류가 발생했습니다.' : 'Failed to allocate teebox.'));
      } finally {
        isAllocatingRef.current = false;
        setIsAllocating(false);
      }
    }
  };

  // 2.5. 연습타석배정 화면에서 타석 및 배정 목적(회원권/일일권) 선택 완료 핸들러
  const handlePracticeSelectConfirm = async (bayNo: number, purposeType: 'ALLOCATE_MEMBERSHIP' | 'ALLOCATE_DAILY') => {
    setSelectedBayNo(bayNo);
    selectedBayNoRef.current = bayNo;
    setPurpose(purposeType);

    if (purposeType === 'ALLOCATE_MEMBERSHIP') {
      // 🛡️ BUG-S07 & BUG-M4 & DEFECT-04: 회원권 구매 완료 직후(selectedAssetId 지정)는 프리선택 유지,
      // [다른 타석 선택] 복귀(selectedAssetId === null)는 이탈 고객 오차감 방지를 위해 자동 선선택 비활성화
      if (keepAuthAfterPurchaseRef.current && authMember) {
        setPreservedAuthSession(false);
        if (selectedAssetId === null) {
          const targetBayForAuto = bays.find((b) => Number(b.bay_no) === Number(bayNo));
          setSelectedAssetId(
            resolveDefaultSelectedAssetId(authMember, targetBayForAuto, {
              qrCouponOnlyMode: settings.qrCouponOnlyMode,
              autoSelectSingleAsset: false,
              prepareMin: storePrepareMin,
              storeCloseTime,
              storeOpenTime,
              isStore24h,
              storeBreakTimes,
            })
          );
        }
        setStep('ASSET_SELECT');
        return;
      }
      setInitialAuthMode('FACE');
      setForceInitialAuthMode(false);
      // 🔒 [2차 방어막] 단일 타석 선택 시 이전 비정상 잔존 세션이 있더라도 100% 강제 파기 후 신규 안면인식 유도
      setAuthMember(null);
      setStep('MEMBER_AUTH');
    } else if (purposeType === 'ALLOCATE_DAILY') {
      setPreservedAuthSession(false);
      setAuthMember(null);
      setStep('PRODUCT_SHOP');
    }
  };

  // 2.6. 동반자 다중 타석 선택 완료 핸들러
  const handleGroupBaySelected = (bayNos: number[]) => {
    setSelectedBayNos(bayNos);
    selectedBayNosRef.current = bayNos;
    setPurpose('ALLOCATE_MEMBERSHIP');
    if (keepAuthAfterPurchaseRef.current && authMember) {
      setPreservedAuthSession(false);
      setShowCompanionModal(true);
    } else {
      setPreservedAuthSession(false);
      setAuthMember(null);
      setInitialAuthMode('FACE');
      setForceInitialAuthMode(false);
      setStep('MEMBER_AUTH');
    }
  };

  // 2.7. 동반자 배정 설정 완료 및 일괄 배정/결제 승인
  const handleCompanionConfirm = async (targets: CompanionTargetItem[], acceptClosingTruncate: boolean = false) => {
    setShowCompanionModal(false);
    for (const t of targets) {
      const bObj = bays.find(b => Number(b.bay_no) === Number(t.bayNo));
      if (bObj) {
        const hwState = evaluateBayHardwareState(bObj);
        if (hwState.isBlocked) {
          const baysToRelease = targets.map(item => item.bayNo);
          if (baysToRelease.length > 0) {
            api.releaseBays(baysToRelease).catch(console.error);
          }
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          setSelectedBayNos([]);
          selectedBayNosRef.current = [];
          setCompanionTargets([]);
          showErrorModal(
            hwState.isBallEmpty
              ? `동반자 선택 타석(${t.bayNo}번)이 볼 공급 부족 상태로 전환되어 배정할 수 없습니다. 다른 타석을 선택해 주세요.`
              : `동반자 선택 타석(${t.bayNo}번)이 기기 점검/오류 상태로 전환되어 배정할 수 없습니다. 다른 타석을 선택해 주세요.`
          );
          setStep('PRACTICE_SELECT');
          return;
        }
      }
    }
    const totalPrice = targets.reduce((sum, t) => sum + t.price, 0);

    if (totalPrice === 0) {
      // 모두 회원권 차감인 경우 즉시 다중 배정 수행 (isAllocatingRef 뮤텍스로 더블탭 중복 배정 및 화면 이탈 방지)
      await runWithAllocationMutex(isAllocatingRef, async () => {
        setIsAllocating(true);
        showToast(lang === 'KO' ? '동반자 타석 일괄 배정을 진행 중입니다...' : 'Allocating group teeboxes...');
        try {
          const groupRes = await api.allocateGroupBays(
            targets.map(t => ({
              bayNo: t.bayNo,
              durationMin: t.durationMin ?? DEFAULT_SESSION_MIN,
              memberNo: t.memberNo,
              memberName: t.memberName,
              hp: t.hp,
              memberItemId: t.memberItemId,
              paymentMethod: 'TICKET',
              amount: 0
            })),
            undefined,
            { acceptClosingTruncate, authChannel: authMember?.auth_channel }
          );
          if (!groupRes.success) {
            if (groupRes.closingPrompt && groupRes.closingPrompt.max_available_min >= 10) {
              const prompt = groupRes.closingPrompt;
              const isNextResLimit = prompt.reason === 'NEXT_RESERVATION_LIMIT';
              const promptAuthGen = authSessionGenRef.current;
              const promptBayKey = targets.map(t => t.bayNo).sort((a, b) => a - b).join(',');
              setClosingPromptModal({
                isVisible: true,
                maxMin: prompt.max_available_min,
                closeTime: prompt.close_time,
                reason: prompt.reason,
                title: isNextResLimit ? '⚠️ 다음 예약 이용시간 안내' : '⏰ 영업 마감 이용시간 안내',
                message: prompt.message,
                noticeText: '※ 동반자 이용권이 정상 차감되며, 단축된 잔여 시간에 대한 부분 환불은 불가합니다.',
                onConfirm: async () => {
                  setClosingPromptModal(null);
                  const liveBayKey = [...selectedBayNosRef.current].sort((a, b) => a - b).join(',');
                  if (authSessionGenRef.current !== promptAuthGen || liveBayKey !== promptBayKey) {
                    return;
                  }
                  const truncatedTargets = targets.map(t => ({ ...t, durationMin: prompt.max_available_min }));
                  await handleCompanionConfirm(truncatedTargets, true);
                },
                onCancel: () => {
                  setClosingPromptModal(null);
                  const baysToRelease = targets.map(t => t.bayNo);
                  if (baysToRelease.length > 0) {
                    api.releaseBays(baysToRelease).catch(console.error);
                  }
                  setSelectedBayNo(null);
                  selectedBayNoRef.current = null;
                  setSelectedBayNos([]);
                  selectedBayNosRef.current = [];
                  setCompanionTargets([]);
                  setPreservedAuthSession(true);
                  setStep('PRACTICE_SELECT');
                }
              });
              return;
            }
            const baysToRelease = targets.map(t => t.bayNo);
            if (baysToRelease.length > 0) {
              api.releaseBays(baysToRelease).catch(console.error);
            }
            setAuthMember(null);
            setSelectedBayNo(null);
            selectedBayNoRef.current = null;
            setSelectedBayNos([]);
            selectedBayNosRef.current = [];
            setCompanionTargets([]);
            showErrorModal(groupRes.message || '동반자 타석 배정에 실패했습니다.');
            return;
          }
          const firstRes = groupRes.results?.[0] || {};
          const leaderName = authMember?.member_name || targets[0]?.memberName || '회원';
          const leaderNo = authMember?.member_no || targets[0]?.memberNo;
          await loadBays();
          const failedHwRow = (groupRes.results || []).find(
            (r: { hardware_success?: boolean; bay_no?: number; res_id?: string }) => r.hardware_success === false
          );
          if (failedHwRow) {
            api.writeKioskLog('HW_START_ERROR', `[타석 기기 자동 재가동] 동반자 배정 완료 후 초기 기동 지연 (bay=${failedHwRow.bay_no ?? targets[0]?.bayNo}, res_id=${failedHwRow.res_id || ''})`, leaderNo).catch(() => {});
            setHwFailAlert({ bayNo: failedHwRow.bay_no ?? targets[0]?.bayNo, resId: failedHwRow.res_id || '' });
          }
          showToast(lang === 'KO' ? '동반자 타석 배정이 모두 완료되었습니다!' : 'Group teebox allocation completed!');
          setAuthMember(null);
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          setSelectedBayNos([]);
          selectedBayNosRef.current = [];
          setCompanionTargets([]);
          setStep('PRACTICE_SELECT');
          setCompletedAllocationInfo({
            bayNo: targets.length > 1 ? targets.map(t => t.bayNo).join(', ') : targets[0].bayNo,
            durationMin: firstRes.duration_min ?? targets[0].durationMin ?? DEFAULT_SESSION_MIN,
            startTime: firstRes.start_time || firstRes.startTime,
            endTime: firstRes.end_time || firstRes.endTime,
            resId: firstRes.res_id,
            memberName: `${leaderName} 외 ${targets.length - 1}명 (${targets.map(t => t.bayNo).join(', ')}번)`,
            memberNo: leaderNo,
            productName: `동반자 ${targets.length}석 회원권 배정`,
            actionLabel: '동반자 그룹 배정',
            noticeMessage: groupRes.committedWithoutBody
              ? (groupRes.message || '동반자 타석 배정은 정상 완료되었으나 영수증 상세 정보 조회가 지연되었습니다. 영수증이 필요하시면 카운터에서 재출력해 주세요.')
              : undefined,
            payAmount: 0
          });
        } catch (err: unknown) {
          const baysToRelease = targets.map(t => t.bayNo);
          if (baysToRelease.length > 0) {
            api.releaseBays(baysToRelease).catch(console.error);
          }
          setAuthMember(null);
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          setSelectedBayNos([]);
          selectedBayNosRef.current = [];
          setCompanionTargets([]);
          const errMsg = err instanceof Error ? err.message : '';
          showErrorModal(errMsg || (lang === 'KO' ? '동반자 타석 배정 처리 중 오류가 발생했습니다.' : 'Group allocation failed.'));
        } finally {
          setIsAllocating(false);
        }
      });
    } else {
      // [BUG-09 FIX] 동반자 유료 결제 포함 시에도 결제 진입 전 중간 빈타석 한도 및 영업 마감시간 사전 점검 수행
      if (!acceptClosingTruncate) {
        for (const t of targets) {
          const bObj = bays.find(b => b.bay_no === t.bayNo);
          const tDur = t.durationMin ?? DEFAULT_SESSION_MIN;
          if (
            bObj &&
            typeof bObj.max_assignable_min === 'number' &&
            bObj.max_assignable_min > 0 &&
            tDur > bObj.max_assignable_min
          ) {
            const limitMin = bObj.max_assignable_min;
            const nextStartStr = bObj.next_limit_res_start_time || '예정';
            // Why(W1-04): 선점 락 유령 점유 방지 — 이용시간 초과로 동반자 결제 진입이 거절되면 선점된 전 타석 락을 즉시 해제하고 타석 선택으로 복귀한다.
            const baysToRelease = targets.map(item => item.bayNo);
            if (baysToRelease.length > 0) {
              api.releaseBays(baysToRelease).catch(console.error);
            }
            setSelectedBayNo(null);
            selectedBayNoRef.current = null;
            setSelectedBayNos([]);
            selectedBayNosRef.current = [];
            setCompanionTargets([]);
            setPreservedAuthSession(true);
            showErrorModal(
              `선택하신 ${t.bayNo}번 타석은 다음 예약(${nextStartStr})으로 인해 최대 [${limitMin}분]까지만 이용 가능합니다.\n\n동반자 일일권 초과 결제를 방지하기 위해 다른 타석을 선택해 주세요.`,
              '이용 가능 시간 초과 안내'
            );
            setStep('PRACTICE_SELECT');
            return;
          }
        }

        const now = TimeMaster.getSyncedDate();
        const diffMin = TimeMaster.getMinutesUntilClose(storeCloseTime, now, {
          is24h: isStore24h,
          storeOpenTime,
        });
        const PAYMENT_BUFFER_MIN = 2;
        const maxWaitOffsetMin = targets.reduce((maxW, t) => {
          const bObj = bays.find(b => b.bay_no === t.bayNo);
          if (bObj && (bObj.status === 'OCCUPIED' || bObj.status === 'PREPARE')) {
            const w = TimeMaster.getTotalWaitMinutes(bObj, now);
            const isSlot =
              ['TIME_SLOT', 'WALK_IN_TICKET'].includes(String(bObj.booking_mode || '').toUpperCase()) ||
              (Boolean(bObj.facility_type) && String(bObj.facility_type).toUpperCase() !== 'BAY');
            const gap = isSlot ? 0 : (typeof bObj.inter_gap_min === 'number' ? bObj.inter_gap_min : INTER_RESERVATION_GAP_MIN);
            return Math.max(maxW, w + (w > 0 ? gap : 0));
          }
          return maxW;
        }, 0);
        const hasContinuousBay = targets.some((t) => {
          const bObj = bays.find(b => b.bay_no === t.bayNo);
          return !bObj || (
            !['TIME_SLOT', 'WALK_IN_TICKET'].includes(String(bObj.booking_mode || '').toUpperCase()) &&
            (!bObj.facility_type || String(bObj.facility_type).toUpperCase() === 'BAY')
          );
        });
        const prepareMin = hasContinuousBay ? storePrepareMin : 0;
        const reqDuration = Math.max(...targets.map(t => t.durationMin ?? DEFAULT_SESSION_MIN));
        const compPlayStartMs = now.getTime() + (maxWaitOffsetMin + prepareMin) * 60 * 1000;
        const compCloseBoundMs = now.getTime() + diffMin * 60 * 1000;
        const compBreakOverlapMin =
          !isStore24h && hasContinuousBay && storeBreakTimes.length > 0 && compCloseBoundMs > compPlayStartMs
            ? calcKioskBreakOverlapMinutes(compPlayStartMs, compCloseBoundMs, storeBreakTimes)
            : 0;
        const maxUserMin = Math.max(
          0,
          diffMin - (maxWaitOffsetMin + prepareMin + compBreakOverlapMin + PAYMENT_BUFFER_MIN)
        );

        if (diffMin < reqDuration + maxWaitOffsetMin + prepareMin + compBreakOverlapMin) {
          if (maxUserMin < 10) {
            // Why(W1-04): 마감 임박(10분 미만)으로 동반자 일일권 결제가 거절될 때도 선점된 다중 타석 락을 즉시 해제해 유령 잠금을 차단한다.
            const baysToRelease = targets.map(item => item.bayNo);
            if (baysToRelease.length > 0) {
              api.releaseBays(baysToRelease).catch(console.error);
            }
            setSelectedBayNo(null);
            selectedBayNoRef.current = null;
            setSelectedBayNos([]);
            selectedBayNosRef.current = [];
            setCompanionTargets([]);
            setPreservedAuthSession(true);
            showErrorModal(`영업 마감시간(${storeCloseTime}) 임박(최소 이용시간 10분 미만)으로 동반자 일일권 결제를 진행할 수 없습니다.`);
            setStep('PRACTICE_SELECT');
            return;
          }
          const promptAuthGen = authSessionGenRef.current;
          const promptBayKey = targets.map(t => t.bayNo).sort((a, b) => a - b).join(',');
          setClosingPromptModal({
            isVisible: true,
            maxMin: maxUserMin,
            closeTime: storeCloseTime,
            message: `영업 마감시각(${storeCloseTime})까지 이용 가능한 최대 시간은 [${maxUserMin}분]입니다.\n\n${maxUserMin}분으로 단축하여 동반자 결제 및 배정을 진행하시겠습니까?`,
            noticeText: '※ 결제 금액은 정상 요금으로 결제되며, 단축된 잔여 시간에 대한 부분 환불은 불가합니다.',
            onConfirm: () => {
              setClosingPromptModal(null);
              const liveBayKey = [...selectedBayNosRef.current].sort((a, b) => a - b).join(',');
              if (authSessionGenRef.current !== promptAuthGen || liveBayKey !== promptBayKey) {
                return;
              }
              const truncatedTargets = targets.map(t => ({
                ...t,
                durationMin: Math.min(t.durationMin ?? DEFAULT_SESSION_MIN, maxUserMin)
              }));
              handleCompanionConfirm(truncatedTargets, true);
            },
            onCancel: () => {
              setClosingPromptModal(null);
              const baysToRelease = targets.map(t => t.bayNo);
              if (baysToRelease.length > 0) {
                api.releaseBays(baysToRelease).catch(console.error);
              }
              setSelectedBayNo(null);
              selectedBayNoRef.current = null;
              setSelectedBayNos([]);
              selectedBayNosRef.current = [];
              setCompanionTargets([]);
              setPreservedAuthSession(true);
              setStep('PRACTICE_SELECT');
            }
          });
          return;
        }
      }

      // 일일권 결제가 포함된 경우 결제 단말기 퍼널로 전이
      const firstPaidTarget = targets.find((t) => t.price > 0);
      setCompanionTargets(targets);
      setSelectedProduct({
        prod_cd: firstPaidTarget?.prodCd || 'PROD_GROUP',
        prod_nm: `동반자 ${targets.length}개 타석 일괄 결제`,
        standard_price: totalPrice,
        logic_type: 'DAILY',
        duration_min: (firstPaidTarget?.durationMin ?? targets[0]?.durationMin) ?? DEFAULT_SESSION_MIN,
        vat_yn: firstPaidTarget?.vatYn || 'Y',
        business_unit_type: firstPaidTarget?.businessUnitType || 'MAIN',
        business_merchant_id: firstPaidTarget?.businessMerchantId || 'MAIN',
        pro_id: firstPaidTarget?.proId,
      });
      setStep('PAYMENT');
    }
  };

  // 3. 상품 매대에서 구매 상품 선택 완료
  const handleProductSelected = async (prod: Product, requestedQty: number = 1) => {
    const selectSeq = ++productSelectSeqRef.current;
    const reqAuthGen = authSessionGenRef.current;
    const isRetailSingleItem = purpose === 'PURCHASE_PRODUCT' && isKioskRetailStoreProduct(prod);
    const resolvedQty = isRetailSingleItem
      ? clampKioskProductOrderQty(prod, requestedQty)
      : 1;
    if (isRetailSingleItem && resolvedQty <= 0) {
      showErrorModal('현재 품절(재고 소진)된 상품입니다. 다른 상품을 선택해 주세요.', '품절 안내');
      return;
    }
    // 🛡️ [HGH-23]: 단건 상품(일일권·이용권·현물·복합권) 결제 진입 전 판매기간·절대만료일·청크 VAN 사전 차단
    const saleWindowCheck = evaluateKioskProductSaleWindow(
      prod,
      TimeMaster.getSyncedDate(),
      resolvedQty
    );
    if (!saleWindowCheck.sellable) {
      showErrorModal(
        saleWindowCheck.reason || '현재 판매 기간이 아니거나 만료된 상품입니다. 다른 상품을 선택해 주세요.',
        '판매 기간 안내'
      );
      return;
    }
    // 🛡️ [BUG-S03 / H-08]: 성별 전용 상품 결제 진입 전 Fail-Closed 선제 검증 (비회원 및 성별 미등록 회원 우회 차단)
    const genderCheck = evaluateKioskGenderEligibility(prod, {
      isAuthenticated: Boolean(authMember),
      memberGender: authMember?.gender,
    });
    if (!genderCheck.allowed) {
      if (genderCheck.reason === 'AUTH_REQUIRED') {
        setSelectedCartItems([]);
        setSelectedProduct(prod);
        setSelectedProductQty(resolvedQty);
        authReturnStepRef.current = 'PAYMENT';
        setInitialAuthMode(purpose === 'PURCHASE_PRODUCT' ? 'FACE' : 'SMART_TAG');
        setForceInitialAuthMode(false);
        setStep('MEMBER_AUTH');
        return;
      }
      showErrorModal(
        genderCheck.message || '선택하신 상품은 성별 제한 상품입니다. 다른 상품을 선택해 주세요.',
        '성별 제한 상품 안내'
      );
      return;
    }
    // Why(W1-05): 단건 상품(일일권·회원권·현물) 결제 진입 전 대상 단체 자격·삭제단체 잠금 여부를
    // 실물 VAN 승인 전에 Fail-Closed 선제 검증해 타 단체/비회원 403 사후 망취소를 원천 차단한다.
    const targetGroupCheck = evaluateKioskTargetGroupEligibility(prod, {
      isAuthenticated: Boolean(authMember),
      memberGroupId: authMember?.group_id,
    });
    if (!targetGroupCheck.allowed) {
      if (targetGroupCheck.reason === 'AUTH_REQUIRED') {
        setSelectedCartItems([]);
        setSelectedProduct(prod);
        setSelectedProductQty(resolvedQty);
        authReturnStepRef.current = 'PAYMENT';
        setInitialAuthMode(purpose === 'PURCHASE_PRODUCT' ? 'FACE' : 'SMART_TAG');
        setForceInitialAuthMode(false);
        setStep('MEMBER_AUTH');
        return;
      }
      showErrorModal(
        targetGroupCheck.message || '선택하신 상품은 지정 단체 소속 회원 전용입니다. 다른 상품을 선택해 주세요.',
        '단체 전용 상품 안내'
      );
      return;
    }
    // [Repurchase Cooldown Guard] VAN 결제창 진입 전 동일 상품 쿨타임·수량 1개 제한·회원 인증 선검증
    const prodCooldownMin = extractKioskProductCooldownMin(prod);
    if (prodCooldownMin > 0) {
      const localCdCheck = evaluateKioskRepurchaseCooldown(prod, {
        isAuthenticated: Boolean(authMember),
        now: TimeMaster.getSyncedDate(),
      });
      if (!localCdCheck.allowed) {
        if (localCdCheck.reason === 'AUTH_REQUIRED') {
          setSelectedCartItems([]);
          setSelectedProduct(prod);
          setSelectedProductQty(1);
          authReturnStepRef.current = 'PAYMENT';
          setInitialAuthMode(purpose === 'PURCHASE_PRODUCT' ? 'FACE' : 'SMART_TAG');
          setForceInitialAuthMode(false);
          setStep('MEMBER_AUTH');
          return;
        }
        showErrorModal(
          localCdCheck.message || '재구매 보류시간 중입니다. 잠시 후 다시 이용해 주세요.',
          '재구매 보류시간 안내'
        );
        return;
      }
      if (resolvedQty > 1) {
        showErrorModal(
          '재구매 보류시간이 설정된 상품은 1회 1개만 구매할 수 있습니다.',
          '재구매 보류시간 안내'
        );
        return;
      }
      if (typeof api.checkRepurchaseCooldown === 'function') {
        const cdAuthGen = authSessionGenRef.current;
        try {
          const liveCd = await api.checkRepurchaseCooldown(authMember?.member_no, [
            { prod_cd: prod.prod_cd, qty: resolvedQty },
          ]);
          if (
            productSelectSeqRef.current !== selectSeq ||
            authSessionGenRef.current !== cdAuthGen ||
            stepRef.current !== 'PRODUCT_SHOP'
          ) {
            return;
          }
          if (liveCd.blocked) {
            showErrorModal(
              liveCd.message || `'${prod.prod_nm}'은(는) 재구매 보류시간 중입니다.`,
              '재구매 보류시간 안내'
            );
            return;
          }
        } catch (cdErr) {
          if (
            productSelectSeqRef.current !== selectSeq ||
            authSessionGenRef.current !== cdAuthGen ||
            stepRef.current !== 'PRODUCT_SHOP'
          ) {
            return;
          }
          showErrorModal(
            cdErr instanceof Error ? cdErr.message : '재구매 보류시간 확인에 실패했습니다.',
            '재구매 보류시간 안내'
          );
          return;
        }
      }
    }

    if (purpose === 'ALLOCATE_DAILY' && selectedBayNo) {
      // ⏰ [일일권 결제 전 중간 빈타석 한도 및 마감시간 사전 점검 (SSOT)]
      const now = TimeMaster.getSyncedDate();
      const diffMin = TimeMaster.getMinutesUntilClose(storeCloseTime, now, {
        is24h: isStore24h,
        storeOpenTime,
      });

      // [P0-07 & P2-2] 대기 타석 잔여시간(waitMin) 및 종료 시각 계산: TimeMaster SSOT 파서 사용
      const selectedBay = bays.find(b => b.bay_no === selectedBayNo);
      if (selectedBay) {
        const hwState = evaluateBayHardwareState(selectedBay);
        if (hwState.isBlocked) {
          await api.releaseBay(selectedBayNo).catch((relErr) => {
            console.warn('[KioskApp] Blocked bay release failed:', relErr);
          });
          // Why(M-02): releaseBay/loadBays 대기 중 홈 이탈 또는 타 메뉴 전환 시 화면 강제 덮어쓰기·뒤늦은 에러 모달을 차단한다.
          if (
            productSelectSeqRef.current !== selectSeq ||
            authSessionGenRef.current !== reqAuthGen ||
            stepRef.current !== 'PRODUCT_SHOP'
          ) {
            return;
          }
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          await loadBays();
          if (
            productSelectSeqRef.current !== selectSeq ||
            authSessionGenRef.current !== reqAuthGen ||
            stepRef.current !== 'PRODUCT_SHOP'
          ) {
            return;
          }
          showErrorModal(
            hwState.isBallEmpty
              ? `선택하신 ${selectedBayNo}번 타석이 볼 공급 부족 상태로 전환되어 결제를 진행할 수 없습니다. 다른 타석을 선택해 주세요.`
              : `선택하신 ${selectedBayNo}번 타석이 기기 점검/오류 상태로 전환되어 결제를 진행할 수 없습니다. 다른 타석을 선택해 주세요.`
          );
          setStep('PRACTICE_SELECT');
          return;
        }
      }
      const prodDuration = resolveKioskWalkinPackageBayDurationMin(
        prod,
        Number(
          prod.duration_min ??
            prod.time_min ??
            prod.access_rules?.duration_min ??
            prod.rules_detail?.duration_min ??
            DEFAULT_SESSION_MIN
        )
      );

      // 1) 중간 빈타석(또는 뒤 예약)으로 인한 최대 가용 시간(max_assignable_min) 초과 사전 차단 (일일권 초과 결제 원천 방어)
      if (
        selectedBay &&
        typeof selectedBay.max_assignable_min === 'number' &&
        selectedBay.max_assignable_min > 0 &&
        prodDuration > selectedBay.max_assignable_min
      ) {
        const limitMin = selectedBay.max_assignable_min;
        const nextStartStr = selectedBay.next_limit_res_start_time || '예정';
        showErrorModal(
          `선택하신 타석은 다음 예약(${nextStartStr})으로 인해 최대 [${limitMin}분]까지만 이용 가능합니다.\n\n${limitMin}분 이하 일일권을 선택하시거나, 다른 타석을 선택해 주세요.`,
          '이용 가능 시간 초과 안내'
        );
        return;
      }

      // 1-2) 일일 타석권 구역(층/카테고리) 및 요일·공휴일·시간대·매장휴무/영업시간 적합성 VAN 결제 진입 전 선제 방어
      const dailyEligibility = evaluateDailyPassEligibility(prod, {
        maxAssignableMin: selectedBay?.max_assignable_min,
        nextLimitResStartTime: selectedBay?.next_limit_res_start_time,
        selectedBay: selectedBay || null,
        allStoreFloors,
        zoneLabelMap,
        isStoreClosed,
        storeClosedReason,
        storeOpenTime,
        storeCloseTime,
        isStore24h,
      });
      if (!dailyEligibility.eligible) {
        showErrorModal(
          dailyEligibility.modalMessage || '현재 선택하신 조건으로는 이용할 수 없는 일일 타석권입니다.',
          dailyEligibility.modalTitle || '상품 이용 제한 안내'
        );
        return;
      }

      // 1-2b) [HIGH-03] Way A(타석+파3 워크인 패키지)는 숏게임 운영시간·활성 여부도 VAN 결제 진입 전 선검증
      // Why: 기존 캐시(is_active=true)가 non-null일 때도 우천/적설 휴장 전환을 즉시 반영하기 위해 항상 최신 설정을 재조회하고,
      //      비동기 응답 대기 중 타 상품 선택·타석 변경·세션 전환 시 늦게 도착한 응답이 현재 화면을 오염시키지 않도록 시퀀스·타석 가드를 적용한다.
      let latestWayASgCfg: KioskShortgameConfig | null = shortgameConfig;
      if (isKioskGuestWalkinPackage(prod)) {
        const sgAuthGen = authSessionGenRef.current;
        const initialBayNo = selectedBayNo;
        const { config: freshSgCfg, refreshed } = await resolveFreshKioskShortgameConfig(
          () => api.getShortgameConfig(),
          shortgameConfig
        );
        if (
          productSelectSeqRef.current !== selectSeq ||
          authSessionGenRef.current !== sgAuthGen ||
          selectedBayNoRef.current !== initialBayNo ||
          stepRef.current !== 'PRODUCT_SHOP'
        ) {
          return;
        }
        latestWayASgCfg = freshSgCfg;
        if (refreshed && freshSgCfg) {
          setShortgameConfig(freshSgCfg);
        }
        const sgOpen = evaluateKioskShortgameOperatingHours(freshSgCfg, TimeMaster.getSyncedDate());
        if (!sgOpen.open) {
          showErrorModal(
            sgOpen.message || '현재 숏게임 운영시간 외로 패키지 상품을 결제할 수 없습니다.',
            '숏게임 운영시간 외 안내'
          );
          return;
        }
      }

      let waitMin = 0;
      let currentEndTime = '';
      if (selectedBay && (selectedBay.status === 'OCCUPIED' || selectedBay.status === 'PREPARE')) {
        waitMin = TimeMaster.getTotalWaitMinutes(selectedBay, now);
        currentEndTime = TimeMaster.formatAvailableFromTime(selectedBay);
      }

      const isSelectedTimeSlot = Boolean(
        selectedBay && (
          ['TIME_SLOT', 'WALK_IN_TICKET'].includes(String(selectedBay.booking_mode || '').toUpperCase()) ||
          (Boolean(selectedBay.facility_type) && String(selectedBay.facility_type).toUpperCase() !== 'BAY')
        )
      );
      const interGapMin =
        waitMin > 0 && !isSelectedTimeSlot
          ? (typeof selectedBay?.inter_gap_min === 'number' ? selectedBay.inter_gap_min : INTER_RESERVATION_GAP_MIN)
          : 0;

      // 결제 소요 버퍼: 카드 투입 및 통신에 약 1~2분 소요되므로 백엔드 409 및 망취소 방어를 위해 2분 버퍼 확보
      const PAYMENT_BUFFER_MIN = 2;
      const prepareMin = isSelectedTimeSlot ? 0 : storePrepareMin;
      const dailyPlayStartMs = now.getTime() + (waitMin + interGapMin + prepareMin) * 60 * 1000;
      const dailyCloseBoundMs = now.getTime() + diffMin * 60 * 1000;
      const dailyBreakOverlapMin =
        !isStore24h && !isSelectedTimeSlot && storeBreakTimes.length > 0 && dailyCloseBoundMs > dailyPlayStartMs
          ? calcKioskBreakOverlapMinutes(dailyPlayStartMs, dailyCloseBoundMs, storeBreakTimes)
          : 0;
      const totalOffsetMin = waitMin + interGapMin + prepareMin + dailyBreakOverlapMin + PAYMENT_BUFFER_MIN;
      const maxUserMin = Math.max(0, diffMin - totalOffsetMin);

      if (diffMin < prodDuration + waitMin + interGapMin + prepareMin + dailyBreakOverlapMin) {
        if (maxUserMin < 10) {
          showErrorModal(`영업 마감시간(${TimeMaster.formatDisplayTime(storeCloseTime, lang, storeCloseTime)}) 임박(최소 이용시간 10분 미만)으로 일일권을 구매하여 배정할 수 없습니다.`);
          return;
        }
        const waitNotice = currentEndTime ? ` (앞사람 종료: ${TimeMaster.formatDisplayTime(currentEndTime, lang, currentEndTime)})` : '';
        const promptAuthGen = authSessionGenRef.current;
        const promptBayNo = selectedBayNo;
        setClosingPromptModal({
          isVisible: true,
          maxMin: maxUserMin,
          closeTime: storeCloseTime,
          reason: 'STORE_CLOSING_LIMIT',
          title: '⏰ 영업 마감 이용시간 안내',
          message: `영업 마감시각(${TimeMaster.formatDisplayTime(storeCloseTime, lang, storeCloseTime)})${waitNotice}까지 이용 가능한 시간은 [${maxUserMin}분]입니다.\n\n${maxUserMin}분으로 단축하여 결제 및 배정을 진행하시겠습니까?`,
          noticeText: '※ 결제 금액은 정상 요금으로 결제되며, 단축된 잔여 시간에 대한 부분 환불은 불가합니다.',
          onConfirm: () => {
            setClosingPromptModal(null);
            if (
              authSessionGenRef.current !== promptAuthGen ||
              selectedBayNoRef.current !== promptBayNo
            ) {
              return;
            }
            if (isKioskGuestWalkinPackage(prod)) {
              const postPromptSgOpen = evaluateKioskShortgameOperatingHours(
                latestWayASgCfg,
                TimeMaster.getSyncedDate()
              );
              if (!postPromptSgOpen.open) {
                showErrorModal(
                  postPromptSgOpen.message || '현재 숏게임 운영시간 외로 패키지 상품을 결제할 수 없습니다.',
                  '숏게임 운영시간 외 안내'
                );
                return;
              }
            }
            setSelectedProduct({
              ...prod,
              duration_min: maxUserMin
            });
            setStep('PAYMENT');
          },
          onCancel: () => {
            setClosingPromptModal(null);
          }
        });
        return;
      }
    } else if (isKioskGuestWalkinPackage(prod)) {
      // Why: ALLOCATE_DAILY 외 경로에서 Way A 패키지가 선택돼도 항상 최신 숏게임 활성/운영시간을 Pre-VAN 선검증한다.
      const sgAuthGen = authSessionGenRef.current;
      const { config: freshSgCfg, refreshed } = await resolveFreshKioskShortgameConfig(
        () => api.getShortgameConfig(),
        shortgameConfig
      );
      if (
        productSelectSeqRef.current !== selectSeq ||
        authSessionGenRef.current !== sgAuthGen ||
        stepRef.current !== 'PRODUCT_SHOP'
      ) {
        return;
      }
      if (refreshed && freshSgCfg) {
        setShortgameConfig(freshSgCfg);
      }
      const sgOpen = evaluateKioskShortgameOperatingHours(freshSgCfg, TimeMaster.getSyncedDate());
      if (!sgOpen.open) {
        showErrorModal(
          sgOpen.message || '현재 숏게임 운영시간 외로 패키지 상품을 결제할 수 없습니다.',
          '숏게임 운영시간 외 안내'
        );
        return;
      }
    }

    if (
      productSelectSeqRef.current !== selectSeq ||
      authSessionGenRef.current !== reqAuthGen ||
      stepRef.current !== 'PRODUCT_SHOP'
    ) {
      return;
    }

    // 비회원(GUEST)이 회원권·쿠폰 등 자산 귀속 상품을 선택한 경우, 상품 선택을 보존한 채 1회 회원 인증으로 직행
    setSelectedCartItems([]);
    if (purpose === 'PURCHASE_PRODUCT' && !authMember && requiresMemberAuthForKioskProduct(prod)) {
      setSelectedProduct(prod);
      setSelectedProductQty(resolvedQty);
      authReturnStepRef.current = 'PAYMENT';
      setInitialAuthMode('FACE');
      setForceInitialAuthMode(false);
      setStep('MEMBER_AUTH');
      return;
    }

    setSelectedProduct(prod);
    setSelectedProductQty(resolvedQty);
    setStep('PAYMENT');
  };

  // 3-B. 일반 현물/음료 장바구니 결제 진입 핸들러
  const handleCartCheckout = (rawItems: KioskCartLine<Product>[]) => {
    // Why(H-06): 진행 중이던 단건 상품 비동기 선택(쿨타임/Way A 조회)이 장바구니 결제창을 덮어쓰지 못하도록 시퀀스를 즉시 무효화한다.
    productSelectSeqRef.current += 1;
    const validItems = rawItems
      .map((line) => ({
        product: line.product,
        quantity: clampKioskProductOrderQty(line.product, line.quantity),
      }))
      .filter((line) => line.quantity > 0 && isKioskRetailStoreProduct(line.product));

    if (validItems.length === 0) {
      showErrorModal('장바구니에 결제 가능한 상품이 없습니다.', '장바구니 안내');
      return;
    }

    let cartRequiresGenderAuth = false;
    let cartRequiresTargetGroupAuth = false;
    const nowForCartWindow = TimeMaster.getSyncedDate();
    for (const line of validItems) {
      // 🛡️ [HGH-23]: 현물/음료 장바구니 결제 진입 전 판매기간 만료·예정 상품 VAN 승인 사전 차단
      const cartSaleWindow = evaluateKioskProductSaleWindow(
        line.product,
        nowForCartWindow,
        line.quantity
      );
      if (!cartSaleWindow.sellable) {
        showErrorModal(
          cartSaleWindow.reason || `장바구니의 [${line.product.prod_nm}] 상품은 현재 판매 기간이 아닙니다.`,
          '판매 기간 안내'
        );
        return;
      }
      const genderCheck = evaluateKioskGenderEligibility(line.product, {
        isAuthenticated: Boolean(authMember),
        memberGender: authMember?.gender,
      });
      if (!genderCheck.allowed) {
        if (genderCheck.reason === 'AUTH_REQUIRED') {
          cartRequiresGenderAuth = true;
        } else {
          showErrorModal(
            genderCheck.message || `장바구니의 [${line.product.prod_nm}] 상품은 성별 제한 상품입니다.`,
            '성별 제한 상품 안내'
          );
          return;
        }
      }
      const targetGroupCheck = evaluateKioskTargetGroupEligibility(line.product, {
        isAuthenticated: Boolean(authMember),
        memberGroupId: authMember?.group_id,
      });
      if (!targetGroupCheck.allowed) {
        if (targetGroupCheck.reason === 'AUTH_REQUIRED') {
          cartRequiresTargetGroupAuth = true;
        } else {
          showErrorModal(
            targetGroupCheck.message || `장바구니의 [${line.product.prod_nm}] 상품은 지정 단체 전용 상품입니다.`,
            '단체 전용 상품 안내'
          );
          return;
        }
      }
    }

    const summary = summarizeKioskCart(validItems);
    setSelectedCartItems(validItems);
    setSelectedProduct(validItems[0].product);
    setSelectedProductQty(validItems[0].quantity);

    if (!authMember && (summary.requiresMemberAuth || cartRequiresGenderAuth || cartRequiresTargetGroupAuth)) {
      authReturnStepRef.current = 'PAYMENT';
      setInitialAuthMode('FACE');
      setForceInitialAuthMode(false);
      setStep('MEMBER_AUTH');
      return;
    }
    setStep('PAYMENT');
  };

  // 4. 라카 연장/대여 상품 선택 및 결제 트리거
  const handleLockerPaymentTriggered = async (
    lockerNo: number,
    prod: Product,
    extendDays: number,
    displayLockerNo?: number | string
  ) => {
    // Why(H-02): 50ms 연타로 복수 holdLockerExtension POST가 발송되어 선행 HOLD가 고아 잠금으로 누수되는 사고를 차단한다.
    if (isLockerHoldingRef.current) return;
    isLockerHoldingRef.current = true;
    try {
    // Why(SF-H03): 알파뉴메릭 라카("VIP-A") 등 locker_id가 없는 라카 선택 시 targetLockerId=0이 falsy로 평가되어
    // 회원의 첫 번째 라카(locker_info)로 오연장되는 교차 결제 사고를 차단한다.
    const hasExplicitDisplayNo = Boolean(String(displayLockerNo ?? '').trim());
    const targetLockerId =
      lockerNo ||
      (hasExplicitDisplayNo
        ? 0
        : (authMember?.locker_info?.locker_id || Number(authMember?.locker_info?.locker_no) || 0));
    const resolvedDisplayNo = String(displayLockerNo || targetLockerId || authMember?.locker_info?.locker_no || '').trim();
    setSelectedLockerNo(targetLockerId || resolvedDisplayNo);
    setSelectedLockerDisplayNo(resolvedDisplayNo || null);
    setSelectedProduct({ ...prod, days: extendDays || prod.days });
    setSelectedBayNo(null);
    setSelectedBayNos([]);
    setPurpose('EXTEND_LOCKER');
    // [BUG-01 FIX] HOLD 예약(ReservationMaster.pay_amt)에는 등급할인 차감 전 상품 기준가(rawLockerPrice)를 저장하여
    // PaymentTerminal에서 쿠폰/포인트 복합 사용 시 백엔드 웹훅에서 등급할인이 이중 차감(400 Mismatch)되는 현상을 원천 차단
    const safeSalePrice = Number(prod.sale_price ?? 0);
    const safeStdPrice = Number(prod.standard_price ?? 0);
    const rawLockerPrice =
      Number.isFinite(safeSalePrice) && safeSalePrice > 0
        ? safeSalePrice
        : (Number.isFinite(safeStdPrice) ? safeStdPrice : 0);
    const reqAuthGen = authSessionGenRef.current;
    try {
      const holdRes = await api.holdLockerExtension(
        targetLockerId,
        rawLockerPrice,
        prod.prod_cd,
        authMember?.member_no,
        resolvedDisplayNo || targetLockerId
      );
      const heldResId = holdRes?.resId || holdRes?.res_id;
      // 🛡️ [H-02 FIX] HOLD 통신 중 세션 종료/홈 복귀/타임아웃이 발생했으면 즉시 HOLD를 취소하고 PAYMENT 재오픈 차단
      if (authSessionGenRef.current !== reqAuthGen) {
        if (heldResId) {
          api.cancelHoldReservation(heldResId).catch((cancelErr) => {
            console.warn('[Locker Hold] Stale session hold cancel failed:', cancelErr);
          });
        }
        return;
      }
      if (!holdRes?.success || !heldResId) {
        showErrorModal(holdRes?.message || '라카 연장 예약 생성에 실패했습니다. 직원을 호출해 주세요.');
        return;
      }
      setCurrentHoldResId(heldResId);
      currentHoldResIdRef.current = heldResId;
      setStep('PAYMENT');
    } catch (e: unknown) {
      if (authSessionGenRef.current !== reqAuthGen) return;
      console.warn('Locker hold failed:', e);
      const errMessage = e instanceof Error && e.message ? e.message : '';
      showErrorModal(errMessage || '라카 연장 예약 생성 중 통신 오류가 발생했습니다.');
      return;
    }
    } finally {
      isLockerHoldingRef.current = false;
    }
  };

  // 5. 결제 및 배정 완전 성공 (영수증 출력 후 메인 복귀)
  const executeAutoReversal = async (
    cardApproval: CardApprovalResult | undefined,
    payAmount: number,
    reason: string,
    overrideMeta?: { vatYn?: string | null; prodCd?: string | null }
  ): Promise<{ success: boolean; message: string }> => {
    const isMultiCart = purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2;
    const isTaxFree =
      overrideMeta?.vatYn !== undefined && overrideMeta?.vatYn !== null
        ? String(overrideMeta.vatYn).trim().toUpperCase() === 'N'
        : isMultiCart
          ? summarizeKioskCart(selectedCartItems).vatYn === 'N'
          : selectedProduct?.vat_yn === 'N';
    const effectiveProdCd =
      overrideMeta?.prodCd ||
      (isMultiCart
        ? selectedCartItems[0]?.product?.prod_cd || selectedProduct?.prod_cd || null
        : selectedProduct?.prod_cd || null);
    const reversalRes = await executeKioskAutoReversal({
      cardApproval,
      payAmount,
      reason,
      isTaxFree,
      vat: isTaxFree ? 0 : Math.round((payAmount || cardApproval?.amount || 0) / 11),
      terminalId: cardApproval?.terminal_id || settings.terminalId,
      storeCd: api.getStoreCd(),
      memberNo: authMember?.member_no || null,
      prodCd: effectiveProdCd,
    });
    if (!reversalRes.success && reversalRes.reversalAttempted) {
      setHasUnreversedChargeLock(true);
    }
    return reversalRes;
  };

  const handlePaymentCompleted = async (payResult?: { 
    apprNo: string; 
    tradeDate: string; 
    amount: number; 
    usedPoints?: number;
    discountAmount?: number;
    couponNo?: string;
    couponDiscount?: number;
    installmentMonths?: number;
    cardApproval?: CardApprovalResult 
  }): Promise<boolean> => {
    if (isAllocatingRef.current) return false;
    isAllocatingRef.current = true;
    setIsAllocating(true);
    
    let hasCustomModal = false;
    try {
      // [BUG-1 FIX] 일일권 배정: allocateBay + processPaymentWebhook 이중 호출 제거
      // 통합 API(POST /api/v1/kiosk/allocate-bay)로 단일 처리 (CoreEngine 2회 호출 방지)
      if (purpose === 'ALLOCATE_DAILY' && selectedBayNo && selectedProduct) {
        hasCustomModal = true;
        const effectiveDailyBasePrice =
          selectedProduct.sale_price !== undefined && selectedProduct.sale_price !== null && selectedProduct.sale_price > 0
            ? selectedProduct.sale_price
            : selectedProduct.standard_price;
        const normDailyDiscRate = normalizeKioskDiscountRatePercent(authMember?.discount_rate);
        const fallbackDailyPaid =
          normDailyDiscRate > 0
            ? Math.max(0, effectiveDailyBasePrice - Math.round(effectiveDailyBasePrice * (normDailyDiscRate / 100)))
            : effectiveDailyBasePrice;
        const actualPaidAmount = payResult?.cardApproval
          ? resolvePositiveCardAmount(payResult.cardApproval.amount, payResult.amount, fallbackDailyPaid)
          : (typeof payResult?.amount === 'number' && Number.isFinite(payResult.amount) ? Math.max(0, payResult.amount) : fallbackDailyPaid);
        try {
          const finalDuration = resolveKioskWalkinPackageBayDurationMin(selectedProduct, DEFAULT_SESSION_MIN);
          const couponDiscount = payResult?.couponDiscount || 0;
          const gradeDiscount = Math.max(0, (payResult?.discountAmount || 0) - couponDiscount);
          const allocResult = await api.allocateBay(
            selectedBayNo,
            finalDuration,
            authMember?.member_no,
            authMember?.member_name || '비회원',
            authMember?.hp || '010-0000-0000',
            undefined,       // member_item_id — 일일권은 null
            'CARD',          // [BUG-3 FIX] payment_method 명시
            actualPaidAmount, // [SSOT] 등급 할인 및 쿠폰 할인 반영 실제 결제 금액 전달
            payResult?.cardApproval,          // [VAN Financial Integration] 승인 메타데이터 전달
            payResult?.couponNo,              // [COUPON] 적용 쿠폰 번호
            couponDiscount,                   // [COUPON] 쿠폰 할인액 (중복 차감 방지)
            {
              usedPoints: payResult?.usedPoints || 0,
              gradeDiscountAmount: gradeDiscount,
              prodCd: selectedProduct.prod_cd,
              acceptClosingTruncate: true,
              authChannel: authMember?.auth_channel,
            }
          );
          if (allocResult) {
            if (!allocResult.success) {
              hasCustomModal = false;
              // 🚨 2-Phase Commit 보상 트랜잭션 (자동 망취소)
              let cancelInfo = '';
              if (payResult?.cardApproval) {
                const cancelRes = await executeAutoReversal(payResult.cardApproval, actualPaidAmount, allocResult.message || '타석 배정 실패');
                cancelInfo = `\n\n[결제 취소 결과] ${cancelRes.message}`;
              }
              showErrorModal(
                (allocResult.message || '일일권 타석 배정에 실패했습니다. 카운터 직원을 호출해 주세요.') + cancelInfo,
                '타석 배정 실패 및 결제 취소',
                false,
                undefined,
                () => handleLogoutToHome()
              );
              return false;
            } else {
              if (allocResult.hardware_success === false) {
                recordKioskBlackBox('HW_STATUS', `[HW_START_ERROR] ${selectedBayNo}번 타석 일일권 배정 후 기동 지연`, `res_id=${allocResult.res_id || ''}`);
                api.writeKioskLog('HW_START_ERROR', `[타석 기기 자동 재가동] ${selectedBayNo}번 타석 일일권 결제 완료 후 초기 기동 지연 (res_id=${allocResult.res_id || ''})`, authMember?.member_no).catch(() => {});
                setHwFailAlert({ bayNo: selectedBayNo, resId: allocResult.res_id || '' });
              }
              
              const allocatedBayNo = selectedBayNo;
              const confirmedMemberName = authMember?.member_name || '비회원';
              const confirmedMemberNo = authMember?.member_no;
              const targetBayObj = bays.find(b => Number(b.bay_no) === Number(selectedBayNo));
              const resolvedDailyProdName = selectedProduct.meta_data?.display_nm || selectedProduct.prod_nm || '일일 타석권';
              // 🔒 [1차 방어막] 카드 결제 배정 성공 직후 세션 및 선점 타석 상태 즉시 완전 파기
              setAuthMember(null);
              setSelectedAssetId(null);
              setSelectedBayNo(null);
              selectedBayNoRef.current = null;
              
              const resolvedDailyStartStr = allocResult.start_time || allocResult.startTime;
              const formattedDailyStartStr = formatKioskHhMm(resolvedDailyStartStr);
              setStep('PRACTICE_SELECT');
              setCompletedAllocationInfo({
                bayNo: allocatedBayNo,
                floor: targetBayObj?.floor ?? targetBayObj?.floor_no ?? null,
                durationMin: allocResult.duration_min ?? finalDuration,
                startTime: resolvedDailyStartStr,
                endTime: allocResult.end_time || allocResult.endTime,
                resId: allocResult.res_id,
                memberName: confirmedMemberName,
                memberNo: confirmedMemberNo,
                productName: resolvedDailyProdName,
                actionLabel: allocResult.is_chained ? '일일권 대기 예약' : '일일권 타석 배정',
                checkinMode: allocResult.is_chained ? 'WAITLIST_ASSIGNED' : undefined,
                noticeMessage: allocResult.is_chained
                  ? `현재 이용 중인 타석의 [대기 예약] 결제가 완료되었습니다. 앞 세션 종료 후 [${TimeMaster.formatDisplayTime(formattedDailyStartStr, lang, '예정 시각') || '예정 시각'}]부터 입장해 주세요.${allocResult.committedWithoutBody ? ' (영수증·입장권 상세 조회가 지연되어 필요 시 카운터에서 재출력해 주세요.)' : ''}`
                  : allocResult.committedWithoutBody
                    ? (allocResult.message || '결제 및 타석 배정은 정상 완료되었으나 영수증 상세 정보 조회가 지연되었습니다. 영수증이나 입장권이 필요하시면 카운터에서 재출력해 주세요.')
                    : undefined,
                payAmount: actualPaidAmount,
                originalAmount: effectiveDailyBasePrice,
                discountAmount: payResult?.discountAmount ?? (gradeDiscount + couponDiscount),
                usedPoints: payResult?.usedPoints || 0,
                cardIssuer: payResult?.cardApproval?.issuer_name,
                cardNoMasked: payResult?.cardApproval?.card_no_masked,
                terminalId: payResult?.cardApproval?.terminal_id,
                authNo: payResult?.apprNo || payResult?.cardApproval?.auth_code,
                installmentMonths: payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
                vatYn: selectedProduct.vat_yn || 'Y',
                issuedShortgameTickets: allocResult.issued_shortgame_tickets,
              });
            }
          }
        } catch (err: unknown) {
          console.error('[BUG-1 FIX] 일일권 타석 배정 실패:', err);
          hasCustomModal = false;
          const errMessage = err instanceof Error && err.message ? err.message : '';
          // 🚨 2-Phase Commit 보상 트랜잭션 (자동 망취소)
          let cancelInfo = '';
          if (payResult?.cardApproval) {
            const cancelRes = await executeAutoReversal(payResult.cardApproval, actualPaidAmount, errMessage || '통신 오류');
            cancelInfo = `\n\n[결제 취소 결과] ${cancelRes.message}`;
          }
          showErrorModal(
            (errMessage || '타석 배정 중 오류가 발생했습니다. 직원에게 문의해주세요.') + cancelInfo,
            '타석 배정 오류 및 결제 취소',
            false,
            undefined,
            () => handleLogoutToHome()
          );
          return false;
        }
      } else if (companionTargets.length > 0) {
        // 🛡️ [B-01 / AUD-B01 FIX] 5대 결제 목적 분기를 상호 배타적 else-if 체인으로 연결해
        // 단일 일일권 후 동반자 Fall-Through를 차단하면서도 말미 공통 클린업(loadBays/currentHoldResId 초기화)을 100% 보존한다.
        hasCustomModal = true;
        try {
          const groupCouponDiscount = payResult?.couponDiscount || 0;
          const groupGradeDiscount = Math.max(0, (payResult?.discountAmount || 0) - groupCouponDiscount);
          const groupRes = await api.allocateGroupBays(
            companionTargets.map(t => ({
              bayNo: t.bayNo,
              durationMin: t.durationMin ?? DEFAULT_SESSION_MIN,
              memberNo: t.memberNo,
              memberName: t.memberName,
              hp: t.hp,
              memberItemId: t.price > 0 ? undefined : t.memberItemId,
              paymentMethod: t.price > 0 ? 'CARD' : 'TICKET',
              amount: t.price,
              prodCd: t.price > 0 ? t.prodCd : undefined,
              isTargetGroupExclusive: Boolean(t.isTargetGroupExclusive),
            })),
            payResult?.cardApproval,
            {
              acceptClosingTruncate: true,
              couponNo: payResult?.couponNo,
              discountAmount: groupCouponDiscount,
              usedPoints: payResult?.usedPoints || 0,
              gradeDiscountAmount: groupGradeDiscount,
              authChannel: authMember?.auth_channel,
              leaderMemberNo: authMember?.member_no || null,
            }
          );
          if (!groupRes.success) {
            throw new Error(groupRes.message || '동반자 타석 배정 실패');
          }
          const firstRes = groupRes.results?.[0] || {};
          const leaderName = authMember?.member_name || companionTargets[0]?.memberName || '회원';
          const leaderNo = authMember?.member_no || companionTargets[0]?.memberNo;
          const groupOrigAmt = companionTargets.reduce((sum, c) => sum + (c.price || 0), 0);
          const groupPaidAmt = payResult?.cardApproval
            ? resolvePositiveCardAmount(payResult.cardApproval.amount, payResult.amount, groupOrigAmt)
            : (typeof payResult?.amount === 'number' && Number.isFinite(payResult.amount) ? Math.max(0, payResult.amount) : groupOrigAmt);
          const allocatedSummary = `${leaderName} 외 ${companionTargets.length - 1}명 (${companionTargets.map(t => t.bayNo).join(', ')}번)`;
          const firstBayNo = companionTargets.length > 1 ? companionTargets.map(t => t.bayNo).join(', ') : companionTargets[0].bayNo;
          const firstDuration = firstRes.duration_min ?? companionTargets[0].durationMin ?? DEFAULT_SESSION_MIN;
          const failedHwRow = (groupRes.results || []).find(
          (r: { hardware_success?: boolean; bay_no?: number; res_id?: string }) => r.hardware_success === false
        );
          if (failedHwRow) {
            api.writeKioskLog('HW_START_ERROR', `[타석 기기 자동 재가동] 동반자 유료 배정 완료 후 초기 기동 지연 (bay=${failedHwRow.bay_no ?? companionTargets[0]?.bayNo}, res_id=${failedHwRow.res_id || ''})`, leaderNo).catch(() => {});
            setHwFailAlert({ bayNo: failedHwRow.bay_no ?? companionTargets[0]?.bayNo, resId: failedHwRow.res_id || '' });
          }

          setCompanionTargets([]);
          setAuthMember(null);
          setSelectedAssetId(null);
          setSelectedBayNo(null);
          selectedBayNoRef.current = null;
          setSelectedBayNos([]);
          selectedBayNosRef.current = [];
          setStep('PRACTICE_SELECT');
          showToast(lang === 'KO' ? '동반자 타석 결제 및 배정이 완료되었습니다!' : 'Group allocation & payment completed!');
          setCompletedAllocationInfo({
            bayNo: firstBayNo,
            durationMin: firstDuration,
            startTime: firstRes.start_time || firstRes.startTime,
            endTime: firstRes.end_time || firstRes.endTime,
            resId: firstRes.res_id,
            memberName: allocatedSummary,
            memberNo: leaderNo,
            productName: selectedProduct?.prod_nm || `동반자 ${companionTargets.length}개 타석 일괄 결제`,
            actionLabel: '동반자 그룹 배정',
            noticeMessage: groupRes.committedWithoutBody
              ? (groupRes.message || '동반자 결제 및 타석 배정은 정상 완료되었으나 영수증 상세 정보 조회가 지연되었습니다. 영수증이 필요하시면 카운터에서 재출력해 주세요.')
              : undefined,
            payAmount: groupPaidAmt,
            originalAmount: groupOrigAmt,
            discountAmount: payResult?.discountAmount ?? (groupGradeDiscount + groupCouponDiscount),
            usedPoints: payResult?.usedPoints || 0,
            cardIssuer: payResult?.cardApproval?.issuer_name,
            cardNoMasked: payResult?.cardApproval?.card_no_masked,
            terminalId: payResult?.cardApproval?.terminal_id,
            authNo: payResult?.apprNo || payResult?.cardApproval?.auth_code,
            installmentMonths: payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
            vatYn: selectedProduct?.vat_yn || 'Y',
          });
        } catch (err: unknown) {
          console.error('동반자 결제 후 배정 실패:', err);
          hasCustomModal = false;
          const errMessage = err instanceof Error && err.message ? err.message : '';
          // 🚨 [P1-13] 통합 카드 결제 자동 망취소: 실제 카드 승인 금액 최우선 사용
          let cancelInfo = '';
          if (payResult?.cardApproval) {
            const actualPaidAmt = resolvePositiveCardAmount(
              payResult.cardApproval.amount,
              payResult.amount,
              companionTargets.reduce((sum, c) => sum + (c.price || 0), 0)
            );
            const cancelRes = await executeAutoReversal(payResult.cardApproval, actualPaidAmt, errMessage || '동반자 배정 오류');
            cancelInfo = `\n\n[결제 취소 결과] ${cancelRes.message}`;
          }
          showErrorModal(
            (errMessage || '동반자 타석 배정 처리 중 오류가 발생했습니다.') + cancelInfo,
            '동반자 배정 실패 및 결제 취소',
            false,
            undefined,
            () => handleLogoutToHome()
          );
          return false;
        }
      } else if (
        purpose === 'PURCHASE_PRODUCT' &&
        selectedCartItems.length >= 2 &&
        (authMember || !summarizeKioskCart(selectedCartItems).requiresMemberAuth)
      ) {
        // 일반 현물/음료 장바구니 다품목 결제 성공인 경우 (2종 이상)
        hasCustomModal = true;
        const cartSummary = summarizeKioskCart(
          selectedCartItems,
          normalizeKioskDiscountRatePercent(authMember?.discount_rate)
        );
        const buyerMemberNo = authMember?.member_no || 'GUEST';
        const buyerMemberName = authMember?.member_name || '비회원 고객';
        const actualCartPaid = payResult?.cardApproval
          ? resolvePositiveCardAmount(payResult.cardApproval.amount, payResult.amount, cartSummary.totalDiscountedAmount)
          : (typeof payResult?.amount === 'number' && Number.isFinite(payResult.amount)
              ? Math.max(0, payResult.amount)
              : cartSummary.totalDiscountedAmount);
        try {
          const gradeOnlyDisc = authMember
            ? Math.max(0, (payResult?.discountAmount || 0) - (payResult?.couponDiscount || 0))
            : 0;
          const res = await api.purchaseCart(
            buyerMemberNo,
            selectedCartItems.map((line) => ({
              prodCd: line.product.prod_cd,
              product: line.product,
              quantity: line.quantity,
            })),
            actualCartPaid,
            payResult?.apprNo,
            payResult?.cardApproval?.van_tr_no,
            payResult?.couponNo,
            payResult?.couponDiscount || 0,
            {
              usedPoints: authMember ? (payResult?.usedPoints || 0) : 0,
              gradeDiscountAmount: gradeOnlyDisc,
              installmentMonths: payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
              cardApproval: payResult?.cardApproval,
            }
          );
          if (res && res.success === false) {
            throw new Error(res.message || '장바구니 전산 등록에 실패했습니다.');
          }
          // Why(B-04): DB 커밋 성공 직후 부가 감사 로그 실패가 catch 블록 망취소를 역발동하지 않도록 격리
          await api.writeKioskLog(
            'PRODUCT_PURCHASE',
            `장바구니 구매 완료 (${cartSummary.summaryProductName}, 총 ${cartSummary.totalQty}개, 결제금액: ${actualCartPaid.toLocaleString()}원)`,
            buyerMemberNo
          ).catch((logErr) => {
            console.warn('[Kiosk Cart] Post-commit audit log failed:', logErr);
          });
          setCompletedPurchaseInfo({
            memberNo: buyerMemberNo,
            memberName: buyerMemberName,
            memberHp: authMember?.hp,
            itemId: null,
            productName: cartSummary.summaryProductName,
            quantity: cartSummary.totalQty,
            amount: actualCartPaid,
            originalAmount: cartSummary.totalBaseAmount,
            discountAmount: payResult?.discountAmount ?? (gradeOnlyDisc + (payResult?.couponDiscount || 0)),
            usedPoints: authMember ? (payResult?.usedPoints || 0) : 0,
            apprNo: payResult?.apprNo || '',
            tradeDate: payResult?.tradeDate || TimeMaster.formatKstDateTime(new Date()),
            purchaseType: 'PRODUCT',
            logicType: 'RETAIL',
            cartItems: selectedCartItems.map((line) => ({
              name: line.product.meta_data?.display_nm || line.product.display_nm || line.product.prod_nm,
              quantity: line.quantity,
              unitPrice: resolveKioskProductUnitPrice(line.product),
              vatYn: line.product.vat_yn || 'Y',
            })),
            cardIssuer: payResult?.cardApproval?.issuer_name,
            cardNoMasked: payResult?.cardApproval?.card_no_masked,
            terminalId: payResult?.cardApproval?.terminal_id,
            installmentMonths: payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
            vatYn: cartSummary.vatYn,
          });
          setSelectedCartItems([]);
          setProductShopActiveTabId(null);
          setSelectedProduct(null);
          setSelectedProductQty(1);
          setAuthMember(null);
          setStep('MAIN_DASHBOARD');
        } catch (err: unknown) {
          console.error('장바구니 구매 등록 실패:', err);
          hasCustomModal = false;
          const errMessage = err instanceof Error && err.message ? err.message : '';
          let cancelInfo = '';
          if (payResult?.cardApproval) {
            const cancelRes = await executeAutoReversal(payResult.cardApproval, actualCartPaid, errMessage || '장바구니 구매 등록 실패');
            cancelInfo = `\n\n[결제 취소 결과] ${cancelRes.message}`;
          }
          showErrorModal(
            (errMessage || '장바구니 전산 등록 중 오류가 발생했습니다.') + cancelInfo,
            '상품 구매 실패 및 결제 취소',
            false,
            undefined,
            () => handleLogoutToHome()
          );
          return false;
        }
      } else if (
        purpose === 'PURCHASE_PRODUCT' &&
        selectedProduct &&
        (authMember || isKioskGuestPurchasableProduct(selectedProduct))
      ) {
        // 일반 회원권/쿠폰/현물 단건 구매 성공인 경우 (현물 RETAIL은 비회원 GUEST 결제 지원)
        hasCustomModal = true;
        const isRetailPurchase = isKioskRetailStoreProduct(selectedProduct);
        const purchaseQty = isRetailPurchase
          ? Math.max(1, Math.min(99, Math.floor(Number(selectedProductQty) || 1)))
          : 1;
        const buyerMemberNo = authMember?.member_no || 'GUEST';
        const buyerMemberName = authMember?.member_name || '비회원 고객';
        const effectiveUnitPrice =
          selectedProduct.sale_price !== undefined && selectedProduct.sale_price !== null && selectedProduct.sale_price > 0
            ? selectedProduct.sale_price
            : selectedProduct.standard_price;
        const effectiveProductBasePrice = effectiveUnitPrice * purchaseQty;
        const normProductDiscRate =
          authMember?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false
            ? 0
            : normalizeKioskDiscountRatePercent(authMember?.discount_rate);
        const fallbackProductPaid =
          normProductDiscRate > 0
            ? Math.max(0, effectiveProductBasePrice - Math.round(effectiveProductBasePrice * (normProductDiscRate / 100)))
            : effectiveProductBasePrice;
        const actualProductPaid = payResult?.cardApproval
          ? resolvePositiveCardAmount(payResult.cardApproval.amount, payResult.amount, fallbackProductPaid)
          : (typeof payResult?.amount === 'number' && Number.isFinite(payResult.amount) ? Math.max(0, payResult.amount) : fallbackProductPaid);
        try {
          const gradeOnlyDisc = authMember
            ? Math.max(0, (payResult?.discountAmount || 0) - (payResult?.couponDiscount || 0))
            : 0;
          const res = await api.purchaseProduct(
            buyerMemberNo,
            selectedProduct.prod_cd,
            actualProductPaid,
            payResult?.apprNo,
            payResult?.cardApproval?.van_tr_no,
            payResult?.couponNo,
            payResult?.couponDiscount || 0,
            {
              usedPoints: authMember ? (payResult?.usedPoints || 0) : 0,
              gradeDiscountAmount: gradeOnlyDisc,
              quantity: purchaseQty,
              installmentMonths: payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
              cardApproval: payResult?.cardApproval,
            }
          );
          if (res && res.success === false) {
            throw new Error(res.message || '상품 전산 등록에 실패했습니다.');
          }
          // 🛡️ BUG-S08 / B-04: 키오스크 감사 로그 적재 (커밋 후 로그 실패가 카드 망취소를 유발하지 않도록 격리)
          await api.writeKioskLog(
            'PRODUCT_PURCHASE',
            `회원권/상품 구매 완료 (${selectedProduct.prod_nm}${purchaseQty > 1 ? ` x${purchaseQty}` : ''}, 결제금액: ${actualProductPaid.toLocaleString()}원)`,
            buyerMemberNo
          ).catch((logErr) => {
            console.warn('[Kiosk Purchase] Post-commit audit log failed:', logErr);
          });
          const resolvedDays = selectedProduct.days ?? selectedProduct.access_rules?.days ?? selectedProduct.rules_detail?.days;
          const resolvedTotalCount = selectedProduct.total_count ?? selectedProduct.access_rules?.total_count ?? selectedProduct.rules_detail?.total_count;
          setCompletedPurchaseInfo({
            memberNo: buyerMemberNo,
            memberName: buyerMemberName,
            memberHp: authMember?.hp,
            itemId: res?.item_id ?? null,
            productName: selectedProduct.meta_data?.display_nm || selectedProduct.display_nm || selectedProduct.prod_nm,
            quantity: purchaseQty,
            unitPrice: effectiveUnitPrice,
            amount: actualProductPaid,
            originalAmount: effectiveProductBasePrice,
            discountAmount: payResult?.discountAmount ?? (gradeOnlyDisc + (payResult?.couponDiscount || 0)),
            usedPoints: authMember ? (payResult?.usedPoints || 0) : 0,
            apprNo: payResult?.apprNo || '',
            tradeDate: payResult?.tradeDate || TimeMaster.formatKstDateTime(new Date()),
            purchaseType: isRetailPurchase ? 'PRODUCT' : 'MEMBERSHIP',
            startDate: res?.start_date,
            endDate: res?.end_date ?? null,
            days: resolvedDays,
            totalCount: resolvedTotalCount,
            logicType: selectedProduct.logic_type,
            allowedCategories: extractProductAllowedCategories(selectedProduct),
            bundleSummary: selectedProduct.bundle_summary || null,
            cardIssuer: payResult?.cardApproval?.issuer_name,
            cardNoMasked: payResult?.cardApproval?.card_no_masked,
            terminalId: payResult?.cardApproval?.terminal_id,
            installmentMonths: payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
            vatYn: selectedProduct.vat_yn || 'Y',
          });
          setSelectedCartItems([]);
          setProductShopActiveTabId(null);
          setSelectedProductQty(1);
          setAuthMember(null);
          setStep('MAIN_DASHBOARD');
        } catch (err: unknown) {
          console.error('회원권/상품 구매 등록 실패:', err);
          hasCustomModal = false;
          const errMessage = err instanceof Error && err.message ? err.message : '';
          let cancelInfo = '';
          if (payResult?.cardApproval) {
            const cancelRes = await executeAutoReversal(payResult.cardApproval, actualProductPaid, errMessage || '상품 구매 등록 실패');
            cancelInfo = `\n\n[결제 취소 결과] ${cancelRes.message}`;
          }
          showErrorModal(
            (errMessage || '상품 전산 등록 중 오류가 발생했습니다.') + cancelInfo,
            '상품 구매 실패 및 결제 취소',
            false,
            undefined,
            () => handleLogoutToHome()
          );
          return false;
        }
      } else if (purpose === 'EXTEND_LOCKER' && selectedLockerNo && selectedProduct && authMember) {
        // 라카 연장/대여 결제 완료 시점에 반영
        hasCustomModal = true;
        const safeLockerSalePrice = Number(selectedProduct.sale_price ?? 0);
        const safeLockerStdPrice = Number(selectedProduct.standard_price ?? 0);
        const effectiveLockerBasePrice =
          Number.isFinite(safeLockerSalePrice) && safeLockerSalePrice > 0
            ? safeLockerSalePrice
            : (Number.isFinite(safeLockerStdPrice) ? safeLockerStdPrice : 0);
        // Why(SF-H08): LockerExtend/PaymentTerminal과 동일하게 QR 쿠폰 전용 0% 할인 및 소수 할인율(0.1->10%) 정규화를 강제하고
        // payResult.discountAmount === 0일 때 defaultGradeDisc로 오폴백하지 않도록 nullish coalescing(??)을 사용한다.
        const isQrLockerRestricted =
          authMember.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false;
        const rawLockerDiscRate = isQrLockerRestricted ? 0 : Number(authMember?.discount_rate ?? 0);
        const normLockerDiscRate = Number.isFinite(rawLockerDiscRate)
          ? (rawLockerDiscRate > 0 && rawLockerDiscRate < 1 ? rawLockerDiscRate * 100 : rawLockerDiscRate)
          : 0;
        const defaultGradeDisc =
          normLockerDiscRate > 0
            ? Math.round(effectiveLockerBasePrice * (normLockerDiscRate / 100))
            : 0;
        const fallbackLockerPaid = Math.max(0, effectiveLockerBasePrice - defaultGradeDisc - (payResult?.couponDiscount || 0) - (payResult?.usedPoints || 0));
        const actualLockerPaid = payResult?.cardApproval
          ? resolvePositiveCardAmount(payResult.cardApproval.amount, payResult.amount, fallbackLockerPaid)
          : (typeof payResult?.amount === 'number' && Number.isFinite(payResult.amount) ? Math.max(0, payResult.amount) : fallbackLockerPaid);
        try {
          const resolvedLockerDays = resolveLockerExtendDays(selectedProduct);
          const lockerGradeOnlyDisc = Math.max(0, (payResult?.discountAmount ?? defaultGradeDisc) - (payResult?.couponDiscount || 0));
          const res = await api.extendLocker(
            selectedLockerNo, 
            resolvedLockerDays, 
            actualLockerPaid,
            currentHoldResId || undefined,
            payResult?.couponNo,
            payResult?.couponDiscount || 0,
            payResult?.usedPoints || 0,
            lockerGradeOnlyDisc,
            {
              ...(payResult?.cardApproval || {}),
              prodCd: selectedProduct.prod_cd,
              apprNo: payResult?.apprNo,
            }
          );
          if (res && res.success === false) {
            throw new Error(res.message || '라카 연장 전산 등록에 실패했습니다.');
          }
          const finalLockerLabel = res?.locker_no || selectedLockerDisplayNo || selectedLockerNo || authMember?.locker_info?.locker_no;
          setCompletedPurchaseInfo({
            memberName: authMember.member_name,
            memberNo: authMember.member_no,
            memberHp: authMember.hp,
            lockerNo: finalLockerLabel,
            productName: `${finalLockerLabel}번 개인 사물함 (라카 ${resolvedLockerDays}일 대여)`,
            days: resolvedLockerDays,
            amount: actualLockerPaid,
            originalAmount: effectiveLockerBasePrice,
            discountAmount: payResult?.discountAmount ?? (lockerGradeOnlyDisc + (payResult?.couponDiscount || 0)),
            usedPoints: payResult?.usedPoints || 0,
            apprNo: payResult?.apprNo || '',
            tradeDate: payResult?.tradeDate || TimeMaster.formatKstDateTime(new Date()),
            purchaseType: 'LOCKER',
            startDate: res?.start_date,
            endDate: res?.end_date,
            cardIssuer: payResult?.cardApproval?.issuer_name,
            cardNoMasked: payResult?.cardApproval?.card_no_masked,
            terminalId: payResult?.cardApproval?.terminal_id,
            installmentMonths: payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
            vatYn: selectedProduct.vat_yn || 'Y',
          });
          setAuthMember(null);
          setStep('MAIN_DASHBOARD');
        } catch (err: unknown) {
          console.error('라카 연장 등록 실패:', err);
          hasCustomModal = false;
          const errMessage = err instanceof Error && err.message ? err.message : '';
          const holdToCancel = currentHoldResId || currentHoldResIdRef.current;
          if (holdToCancel) {
            await api.cancelHoldReservation(holdToCancel).catch(console.error);
            setCurrentHoldResId(null);
            currentHoldResIdRef.current = null;
          }
          let cancelInfo = '';
          if (payResult?.cardApproval) {
            const cancelRes = await executeAutoReversal(payResult.cardApproval, actualLockerPaid, errMessage || '라카 연장 등록 실패');
            cancelInfo = `\n\n[결제 취소 결과] ${cancelRes.message}`;
          }
          showErrorModal(
            (errMessage || '라카 연장 전산 등록 중 오류가 발생했습니다.') + cancelInfo,
            '라카 연장 실패 및 결제 취소',
            false,
            undefined,
            () => handleLogoutToHome()
          );
          return false;
        }
      }

      // 🛡️ [DEFECT-01 Layer 4] 어떤 배정·구매·연장 분기도 실행되지 않은 비정상 승인 건은 유령 과금을 원천 차단(자동 망취소)
      const orphanFallbackAmt =
        selectedCartItems.length >= 2
          ? summarizeKioskCart(selectedCartItems, normalizeKioskDiscountRatePercent(authMember?.discount_rate)).totalDiscountedAmount
          : selectedProduct
            ? resolveKioskProductUnitPrice(selectedProduct) * (isKioskRetailStoreProduct(selectedProduct) ? Math.max(1, Math.min(99, Math.floor(Number(selectedProductQty) || 1))) : 1)
            : undefined;
      if (!hasCustomModal) {
        let cancelInfo = '';
        if (payResult?.cardApproval) {
          const reversalAmount = resolvePositiveCardAmount(
            payResult.cardApproval.amount,
            payResult.amount,
            orphanFallbackAmt,
            selectedProduct?.sale_price,
            selectedProduct?.standard_price
          );
          const cancelRes = await executeAutoReversal(
            payResult.cardApproval,
            reversalAmount,
            `미처리 결제 세션 감지 (purpose=${String(purpose)}, bay=${String(selectedBayNo)})`
          );
          cancelInfo = `\n\n[결제 취소 결과] ${cancelRes.message}`;
        }
        recordKioskBlackBox(
          'API_ERROR',
          '[PAYMENT_ORPHAN_GUARD] 처리 대상 타석/상품 세션 누락으로 승인 건 Fail-Closed 차단 및 자동 망취소 수행',
          `purpose=${String(purpose)}, bay=${String(selectedBayNo)}, prod=${selectedProduct?.prod_cd || 'none'}`
        );
        showErrorModal(
          (lang === 'KO'
            ? '선택하신 타석 또는 상품 세션이 만료되어 배정·결제를 완료할 수 없습니다. 처음부터 다시 진행해 주세요.'
            : 'Session expired before fulfillment. Please start again from the home screen.') + cancelInfo,
          '결제 처리 오류 및 자동 취소',
          false,
          undefined,
          () => handleLogoutToHome()
        );
        return false;
      }

      // 성공적으로 배정/결제된 변수 초기화 (중복 release 락 해제 및 후속 세션 라카/상품/동반자 잔상 오염 방지)
      showToast('모든 처리가 안전하게 완료되었습니다. 이용권을 챙겨주세요!');
      setSelectedBayNo(null);
      setSelectedBayNos([]);
      selectedBayNoRef.current = null;
      selectedBayNosRef.current = [];
      setCompanionTargets([]);
      setSelectedLockerNo(null);
      setSelectedLockerDisplayNo(null);
      setSelectedProduct(null);
      setSelectedProductQty(1);

      // 최신 타석 상태 재조회
      await loadBays();

      setCurrentHoldResId(null);
      currentHoldResIdRef.current = null;
      return true;
    } finally {
      isAllocatingRef.current = false;
      setIsAllocating(false);
    }
  };

  const selectedBayForProductShop =
    selectedBayNo !== null
      ? bays.find((b) => Number(b.bay_no) === Number(selectedBayNo)) || null
      : null;
  const assignablePassCountForSelectedBay = React.useMemo(() => {
    if (
      step !== 'PRODUCT_SHOP' ||
      purpose !== 'ALLOCATE_DAILY' ||
      !authMember ||
      !selectedBayForProductShop
    ) {
      return 0;
    }
    if (
      typeof selectedBayForProductShop.max_assignable_min === 'number' &&
      Number.isFinite(selectedBayForProductShop.max_assignable_min) &&
      selectedBayForProductShop.max_assignable_min <= 0
    ) {
      return 0;
    }
    return filterValidAssignableAssets(authMember, selectedBayForProductShop, {
      qrCouponOnlyMode: settings.qrCouponOnlyMode,
    }).length;
  }, [step, purpose, authMember, selectedBayForProductShop, settings.qrCouponOnlyMode]);

  const effectiveJungwonDemoParking = isJungwonDemoParkingForced
    ? jungwonDemoParkingConfig
    : resolveEffectiveParkingConfig(settings.parkingConfig, serverParkingConfig);
  const effectiveParkingForTopBanner = isDemoRuntime
    ? (isJungwonDemo ? effectiveJungwonDemoParking : DEFAULT_PARKING_CONFIG)
    : resolveEffectiveParkingConfig(settings.parkingConfig, serverParkingConfig);
  // Why: 타석 배정 퍼널(연습타석배정/일일권/회원권) 또는 배정 완료/카운트다운 모달 진행 중에는
  // PracticeSelect가 배경을 소유하므로 !isPracticeBackdrop을 최외곽 조건으로 강제해
  // 체크인 완료(MAIN_DASHBOARD + completedAllocationInfo) 시 전광판·시계 이중 마운트를 원천 차단한다.
  const isPracticeBackdrop =
    step === 'PRACTICE_SELECT' ||
    (completedAllocationInfo !== null && step !== 'TEEBOX_MAP') ||
    (feedbackCountdown !== null && step !== 'TEEBOX_MAP') ||
    (((purpose as string) === 'ALLOCATE_MEMBERSHIP' || (purpose as string) === 'ALLOCATE_DAILY') &&
      (step === 'MEMBER_AUTH' || step === 'MEMBER_REGISTER' || step === 'ASSET_SELECT' || step === 'PRODUCT_SHOP'));
  const isMainShellBackdrop =
    !isPracticeBackdrop &&
    (step === 'MAIN_DASHBOARD' ||
      ((step === 'MEMBER_REGISTER' || step === 'MEMBER_AUTH') &&
        purpose !== 'PURCHASE_PRODUCT'));
  const isMainBackdropInert = isMainShellBackdrop && step !== 'MAIN_DASHBOARD';
  // Why: 타석 배정·인증·이용권·일일권 블러 모달이 배경 시계를 덮을 때만 우측 상단 고정 다크 글래스 시계를 노출한다.
  // PAYMENT는 자체 상단 compact 시계로 단일 표시하고, AllocationCompleteModal(zIndex 99995)·PracticeSelect는 자체 백드롭 내부에서 표시해 중복·매몰을 차단한다.
  const showModalOverlayClock = shouldShowKioskModalOverlayClock({
    step,
    isPracticeBackdrop,
    isMainBackdropInert,
    feedbackCountdown,
    showCompanionModal,
    hasCompletedAllocation: completedAllocationInfo !== null,
  });
  const showDockedFaceTopBanner = Boolean(
    isMainShellBackdrop &&
      completedAllocationInfo === null &&
      feedbackCountdown === null &&
      (storeOperationMode === 'BALL_DISPENSER' || settings.topDashboardMode === 'HIDDEN') &&
      isFaceSelfEnrollAvailable &&
      normalizeFaceSelfEnrollPlacement(settings.faceSelfEnrollPlacement, 'MAIN_GRID') === 'TOP_BANNER'
  );

  // BALL_DISPENSER 모드에서 최상단 도킹 안면등록 공지 보드가 DispenserTopBanner를 대체할 때도 1·2층 배급기 상태를 30초 주기로 유지
  useEffect(() => {
    if (!showDockedFaceTopBanner || storeOperationMode !== 'BALL_DISPENSER') {
      return;
    }
    let active = true;
    let pollSeq = 0;
    const poll = async () => {
      const mySeq = ++pollSeq;
      try {
        const st = await api.getDispenserPlcStatus();
        if (active && mySeq === pollSeq) setDispenserBannerPlcOnline(st.online);
      } catch {
        if (active && mySeq === pollSeq) setDispenserBannerPlcOnline(false);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [showDockedFaceTopBanner, storeOperationMode, settings.storeCode, settings.apiUrl]);

  return (
    <div className="kiosk-container" style={{ zoom: zoomScale }}>
      {/* 전역 상단 Dynamic Island 토스트 팝업 (하단 내비게이션 바 충돌 차단 + 터치 통과) */}
      {toast && (
        <div
          data-testid="kiosk-global-toast"
          role={toast.success ? 'status' : 'alert'}
          aria-live={toast.success ? 'polite' : 'assertive'}
          aria-atomic="true"
          className={`kiosk-toast ${toast.success ? '' : 'error'}`}
        >
          <span className="kiosk-toast-icon" aria-hidden="true">
            {toast.success ? (
              <CheckCircle2 size={20} strokeWidth={2.6} />
            ) : (
              <AlertCircle size={20} strokeWidth={2.6} />
            )}
          </span>
          <span>{toast.message}</span>
        </div>
      )}

      {/* 회원 인증 완료 전용 모니터 중앙 HUD (27인치 시야 골든존 · 터치 통과 · 1.7초 자동 소멸) */}
      {authCenterHud &&
        (Boolean(authMember) || step === 'PAR3_ALLOCATION') &&
        !errorMasterCard &&
        !errorModal.isVisible &&
        !isNetworkOffline &&
        !paymentRetryStatus.active &&
        !isSettingsOpen &&
        !isAdminPinOpen &&
        inactivityCountdown === null && (
        <div
          data-testid="kiosk-auth-center-hud"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="kiosk-auth-center-hud"
        >
          <span className="kiosk-auth-center-hud-icon" aria-hidden="true">
            <CheckCircle2 size={36} strokeWidth={2.6} />
          </span>
          <div className="kiosk-auth-center-hud-body">
            <span className="kiosk-auth-center-hud-name">{authCenterHud.displayName}</span>
            <span className="kiosk-auth-center-hud-sub">{authCenterHud.subtitle}</span>
          </div>
        </div>
      )}

      {/* 🛡️ [Layer 2] 결제 승인 후 백엔드 매출/배정 전송 재시도 대기 오버레이 */}
      {paymentRetryStatus.active && (
        <div
          data-testid="payment-retry-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100000,
            background: 'rgba(15, 36, 29, 0.56)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              background: '#FFFFFF',
              borderRadius: '32px',
              padding: '40px 36px',
              maxWidth: '540px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 32px 80px rgba(15, 36, 29, 0.34)',
              border: '2px solid var(--kiosk-accent, #B38E52)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '16px',
            }}
          >
            <div
              style={{
                width: '72px',
                height: '72px',
                borderRadius: '50%',
                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                color: 'var(--kiosk-primary, #143B2E)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: '1px solid var(--kiosk-sage-border, #8FC4AA)',
              }}
            >
              <RefreshCw size={36} className="animate-spin" />
            </div>
            <h3 style={{ fontSize: '25px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.5px' }}>
              카드 승인 완료 · 전산 등록 중입니다
            </h3>
            <p style={{ fontSize: '17px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 600, margin: 0, lineHeight: 1.55 }}>
              일시적인 네트워크 지연으로 서버 재연결을 시도하고 있습니다.
              <br />
              <strong style={{ color: 'var(--kiosk-ink, #0F241D)' }}>절대 자리를 뜨거나 카드를 다시 긁지 마시고 잠시만 기다려 주세요.</strong>
            </p>
            <div
              style={{
                marginTop: '6px',
                padding: '10px 20px',
                borderRadius: '999px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                color: 'var(--kiosk-primary, #143B2E)',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                fontSize: '15px',
                fontWeight: 800,
              }}
            >
              {paymentRetryStatus.label || '전산 등록'} 자동 재시도 중 ({paymentRetryStatus.attempt}/{paymentRetryStatus.maxAttempts})
            </div>
          </div>
        </div>
      )}

      {/* [Fix-5] 하드웨어 가동 지연 — 백그라운드 자동 재가동 안내 및 10초 자동 닫힘 */}
      {hwFailAlert && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 10050,
          background: 'rgba(0,0,0,0.85)',
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 24
        }}>
          <ShieldAlert size={72} color="var(--kiosk-accent-hi, #DFC086)" />
          <h2 style={{ color: 'var(--kiosk-surface-soft, #FAF8F2)', fontSize: 28, fontWeight: 800, textAlign: 'center' }}>
            {hwFailAlert.bayNo}번 타석 기기 전원 자동 연결 중
          </h2>
          <p style={{ color: '#F3DFB8', fontSize: 18, textAlign: 'center', maxWidth: 520, lineHeight: 1.6 }}>
            결제 및 타석 배정은 정상 완료되었습니다.<br />
            타석 기기 전원 신호를 자동 재전송 중이오니 타석으로 이동해 주세요.<br />
            <span style={{ color: '#E8B8A4', fontSize: 15 }}>(타석 도착 후에도 화면이 켜지지 않으면 카운터에 문의해 주세요)</span>
          </p>
          <p style={{ color: '#A5ADA9', fontSize: 14 }}>예약번호: {hwFailAlert.resId}</p>
          <button
            onClick={() => { setHwFailAlert(null); }}
            style={{
              marginTop: 12, padding: '16px 48px',
              background: 'var(--kiosk-surface-soft, #FAF8F2)', color: 'var(--kiosk-primary, #143B2E)',
              border: 'none', borderRadius: 999,
              fontSize: 20, fontWeight: 800, cursor: 'pointer'
            }}
          >
            확인 ({hwFailCountdown}초 후 자동 닫힘)
          </button>
        </div>
      )}

      {/* 🔒 좌측 상단 5회 연속 탭 히든 관리자 진입 구역 (고객 비노출) */}
      <div
        onClick={() => handleHiddenTap(handleSecretTrigger)}
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '120px',
          height: '120px',
          zIndex: 140,
          cursor: 'default',
        }}
        title="Admin Zone"
      />

      {/* 🚧 임시 점검 모드 오버레이 */}
      <MaintenanceOverlay
        isVisible={settings.isMaintenanceMode || !isKioskActive}
        noticeMessage={inactiveNotice}
        onHiddenTap={() => handleHiddenTap(handleSecretTrigger)}
      />

      {/* 🔒 관리자 PIN 모달 */}
      <AdminPinModal
        isOpen={isAdminPinOpen}
        onClose={() => setIsAdminPinOpen(false)}
        onSuccess={() => {
          setIsAdminPinOpen(false);
          setIsSettingsOpen(true);
        }}
      />

      {/* ⚙️ 키오스크 환경설정 모달 */}
      <KioskSettingsModal
        isOpen={isSettingsOpen}
        onClose={() => {
          setPreviewUiTheme(null);
          setIsSettingsOpen(false);
        }}
        onPreviewUiTheme={setPreviewUiTheme}
        kioskMenuConfigs={effectiveKioskMenuConfigs}
        checkinPolicy={checkinPolicy}
        faceTerminalEnabled={faceTerminalEnabled}
        hasKioskFaceTerminal={hasKioskFaceTerminal}
        hasKioskWebcamAi={hasKioskWebcamAi}
        operationMode={storeOperationMode}
        dispenserLocationLabel={storeDispenserLocationLabel}
        selfServiceExtendEnabled={
          selfServiceExtendEnabled && storeOperationMode !== 'BALL_DISPENSER'
        }
        shortgameWalkInCategoryName={
          shortgameConfig?.is_walk_in_mode ? shortgameConfig.category_name : null
        }
      />

      {/* 🚗 공식 외부 주차할인 웹 팝업 모달 (설정 ON 시 메인 버튼으로 호출) */}
      <ParkingPopupModal
        isOpen={isParkingPopupOpen}
        config={isJungwonDemo ? effectiveJungwonDemoParking : resolveEffectiveParkingConfig(settings.parkingConfig, serverParkingConfig)}
        onClose={() => setIsParkingPopupOpen(false)}
      />

      {/* A. 인트로 광고 화면 단계 */}
      {step === 'INTRO' && (
        <IntroScreen
          onStart={handleStartKiosk}
          storeName={storeName}
          bays={bays}
          photoUrl={photoUrl}
          logoUrl={logoUrl}
          faceApproachAutoWake={tapPolicy.faceApproachAutoWake}
        />
      )}

      {/* B. 본격 조작 화면 템플릿 */}
      {step !== 'INTRO' && (
        <>
          {/* step === 'MAIN_DASHBOARD' (및 비-타석/비-상품경유 MEMBER_AUTH·MEMBER_REGISTER 블러 배경)일 때 상단 종합 현황판 노출 */}
          {isMainShellBackdrop && (
            <div
              aria-hidden={isMainBackdropInert || undefined}
              style={{
                width: '100%',
                flexShrink: 0,
                pointerEvents: isMainBackdropInert ? 'none' : undefined,
              }}
            >
              {showDockedFaceTopBanner ? (
                <FaceSelfEnrollTopNoticeBoard
                  lang={lang}
                  docked={true}
                  storeLabel={storeName}
                  uiTheme={effectiveUiTheme}
                  onReturnToIntro={tapPolicy.introScreenMode !== 'SKIP' ? () => handleLogout() : undefined}
                  compact={Boolean(
                    (effectiveParkingForTopBanner?.enabled && effectiveParkingForTopBanner?.url) ||
                      selfServiceExtendEnabled
                  )}
                  dispenserInfo={
                    storeOperationMode === 'BALL_DISPENSER'
                      ? {
                          openTime: storeOpenTime,
                          closeTime: storeCloseTime,
                          is24h: isStore24h,
                          plcOnline: dispenserBannerPlcOnline,
                        }
                      : undefined
                  }
                  onStartEnroll={() => {
                    setPurpose(null);
                    setAuthMember(null);
                    setStep('FACE_SELF_ENROLL');
                  }}
                />
              ) : storeOperationMode === 'BALL_DISPENSER' ? (
                <Suspense fallback={null}>
                  <DispenserTopBanner
                    lang={lang}
                    openTime={storeOpenTime}
                    closeTime={storeCloseTime}
                    is24h={isStore24h}
                    dispenserLocationLabel={storeDispenserLocationLabel}
                  />
                </Suspense>
              ) : (
                <TopTeeboxDashboard bays={bays} onBayClick={handleMiniBayClick} lang={lang} bayNumberOrder={bayNumberOrder} />
              )}
            </div>
          )}

          {/* 메인 기능 터미널 구역 (메인 대시보드/블러 배경일 때는 가변 flex, 나머지 단계일 때는 1920px 전체화면으로 가변 확장) */}
          <div 
            className="kiosk-terminal-area-luxury" 
            style={{ 
              flex: isMainShellBackdrop ? 1 : undefined,
              height: isMainShellBackdrop ? 'auto' : '1920px', 
              padding: isMainShellBackdrop
                ? showDockedFaceTopBanner
                  ? '14px 30px 26px 30px'
                  : '22px 30px 26px 30px'
                : step === 'PAYMENT'
                  ? '22px 30px 120px 30px'
                  : (step === 'PRACTICE_SELECT' || step === 'TEEBOX_MAP' || (step === 'PRODUCT_SHOP' && purpose !== 'ALLOCATE_DAILY'))
                    ? '12px 14px 104px 14px'
                    : '30px 30px 130px 30px',
              transition: 'height 0.3s cubic-bezier(0.25, 1, 0.5, 1)'
            }}
          >
            
            {/* 최상단 지점 및 세션 네비게이션 헤더 (PracticeSelect 활성 또는 메인 상단 보드·도킹 배너 노출 시 시계 중복 차단) */}
            {!isPracticeBackdrop && (!isMainShellBackdrop || (settings.topDashboardMode === 'HIDDEN' && !showDockedFaceTopBanner && storeOperationMode !== 'BALL_DISPENSER')) && (
              <div
                aria-hidden={isMainBackdropInert || undefined}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '12px',
                  pointerEvents: isMainBackdropInert ? 'none' : undefined,
                }}
              >
                {isMainShellBackdrop ? (
                  <div
                    style={{
                      cursor: tapPolicy.introScreenMode !== 'SKIP' ? 'pointer' : 'default',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 18px',
                      borderRadius: '999px',
                      background: '#FFFFFF',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      boxShadow: '0 2px 8px rgba(15, 36, 29, 0.05)',
                    }}
                    onClick={tapPolicy.introScreenMode !== 'SKIP' ? () => handleLogout() : undefined}
                    title={tapPolicy.introScreenMode !== 'SKIP' ? '대기화면으로 돌아가기' : undefined}
                  >
                    <MapPin size={16} strokeWidth={2.5} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                    <span style={{ fontSize: '18px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.3px' }}>
                      {storeName.replace(/^골포스\s*/, '').replace(/^로컬마스터\s*/, '').trim() || '골프 아카데미'}
                    </span>
                  </div>
                ) : (
                  <div />
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <KioskLiveClock lang={lang} variant="compact" />
                </div>
              </div>
            )}

            {/* 이용 제한 안내 카드 (Why R2-M-02: 인라인 삽입 시 1080x1920 하단 CTA가 클리핑되므로 SSOT zIndex:9999 중앙 오버레이로 렌더링) */}
            {errorMasterCard && (
              <div
                data-testid="error-master-card-overlay"
                style={{
                  position: 'fixed',
                  inset: 0,
                  zIndex: 99995,
                  backgroundColor: 'rgba(15, 36, 29, 0.50)',
                  backdropFilter: 'blur(6px)',
                  WebkitBackdropFilter: 'blur(6px)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '32px',
                }}
              >
                <div
                  role="alert"
                  style={{
                    width: '100%',
                    maxWidth: '680px',
                    background: '#FFFFFF',
                    border: '2px solid #E5B4AE',
                    padding: '32px 34px',
                    borderRadius: '28px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '16px',
                    boxShadow: '0 24px 60px rgba(15, 36, 29, 0.25)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', color: '#B42318' }}>
                    <ShieldAlert size={32} strokeWidth={2.4} />
                    <h3 style={{ fontSize: '23px', fontWeight: 900, margin: 0, color: '#B42318', letterSpacing: '-0.02em' }}>
                      이용 제한 안내
                    </h3>
                  </div>

                  <p style={{ fontSize: '19px', color: 'var(--kiosk-ink, #0F241D)', fontWeight: 700, lineHeight: 1.55, margin: 0 }}>
                    {errorMasterCard.detail}
                  </p>

                  <div
                    style={{
                      borderTop: '1px solid var(--kiosk-recessed, #EAE6DA)',
                      paddingTop: '12px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: '13px',
                      color: 'var(--kiosk-ink-sub, #5A6862)',
                      fontFamily: 'monospace'
                    }}
                  >
                    <span>참조코드: {errorMasterCard.code}</span>
                    <span>문의번호: {errorMasterCard.traceId}</span>
                  </div>

                  <button
                    type="button"
                    style={{
                      height: '58px',
                      fontSize: '18px',
                      fontWeight: 800,
                      marginTop: '6px',
                      borderRadius: '999px',
                      background: 'var(--kiosk-primary, #143B2E)',
                      color: 'var(--kiosk-surface-soft, #FAF8F2)',
                      border: 'none',
                      cursor: 'pointer'
                    }}
                    onClick={() => setErrorMasterCard(null)}
                  >
                    확인 및 닫기
                  </button>
                </div>
              </div>
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 1: 메인 메뉴 대시보드 (2026 Premium Bento Box)
                ---------------------------------------------------------------- */}
            {isMainShellBackdrop && completedAllocationInfo === null && feedbackCountdown === null && (
              <div
                aria-hidden={isMainBackdropInert || undefined}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  flex: 1,
                  width: '100%',
                  minHeight: 0,
                  pointerEvents: isMainBackdropInert ? 'none' : undefined,
                  animation:
                    wakeShieldMode === 'AUTO_WAKE'
                      ? 'kioskAutoWakeFadeIn 0.35s cubic-bezier(0.16, 1, 0.3, 1)'
                      : undefined,
                }}
              >
                <KioskMainDashboard 
                lang={lang}
                uiTheme={effectiveUiTheme}
                bays={bays}
                storeName={storeName}
                showStoreBadge={
                  showDockedFaceTopBanner
                    ? false
                    : storeOperationMode === 'BALL_DISPENSER'
                      ? true
                      : settings.topDashboardMode !== 'HIDDEN'
                }
                topDashboardHidden={settings.topDashboardMode === 'HIDDEN'}
                topNoticeDockedInShell={showDockedFaceTopBanner}
                isBackdropInert={
                  isMainBackdropInert ||
                  isParkingPopupOpen ||
                  isSettingsOpen ||
                  isAdminPinOpen ||
                  showDispenserFlow ||
                  errorModal.isVisible ||
                  Boolean(errorMasterCard) ||
                  inactivityCountdown !== null ||
                  wakeShieldMode !== 'NONE'
                }
                onReturnToIntro={
                  !showDockedFaceTopBanner &&
                  (storeOperationMode === 'BALL_DISPENSER' || settings.topDashboardMode !== 'HIDDEN') &&
                  tapPolicy.introScreenMode !== 'SKIP'
                    ? () => handleLogout()
                    : undefined
                }
                kioskMenuConfigs={effectiveKioskMenuConfigs}
                operationMode={storeOperationMode}
                dispenserLocationLabel={storeDispenserLocationLabel}
                parkingConfig={
                  isDemoRuntime
                    ? (isJungwonDemo ? effectiveJungwonDemoParking : DEFAULT_PARKING_CONFIG)
                    : resolveEffectiveParkingConfig(settings.parkingConfig, serverParkingConfig)
                }
                onOpenParking={() => setIsParkingPopupOpen(true)}
                faceSelfEnrollEnabled={isFaceSelfEnrollAvailable}
                faceSelfEnrollPlacement={settings.faceSelfEnrollPlacement}
                onOpenFaceSelfEnroll={() => {
                  setPurpose(null);
                  setAuthMember(null);
                  setStep('FACE_SELF_ENROLL');
                }}
                selfServiceExtendEnabled={
                  selfServiceExtendEnabled && storeOperationMode !== 'BALL_DISPENSER'
                }
                selfServiceWindowMeta={selfServiceWindowMeta}
                isStoreClosed={isStoreClosed}
                onSelfServiceExtend={() => {
                  if (!guardStoreOperatingHours('서비스 시간 연장')) {
                    return;
                  }
                  const badgeState = evaluateKioskSelfServiceBadgeState(selfServiceWindowMeta, {
                    isStoreClosed,
                    lang,
                  });
                  if (badgeState.canShortCircuitBlock && badgeState.shortCircuitToastMessage) {
                    showToast(badgeState.shortCircuitToastMessage, false);
                    return;
                  }
                  setPurpose('SELF_SERVICE_EXTEND');
                  setInitialAuthMode('FACE');
                  setForceInitialAuthMode(false);
                  if (authMember) {
                    setStep('SELF_SERVICE_EXTEND');
                  } else {
                    setStep('MEMBER_AUTH');
                  }
                }}
                menuOverrides={effectiveMenuOverrides}
                shortgameWalkInCategoryName={
                  shortgameConfig?.is_walk_in_mode ? shortgameConfig.category_name : null
                }
                onPracticeTeebox={handlePracticeTeeboxAction}
                onPar3Allocation={() => {
                  if (!guardStoreOperatingHours('파3 배정')) {
                    return;
                  }
                  authSessionGenRef.current += 1;
                  setPurpose('BOOK_PAR3');
                  setStep('PAR3_ALLOCATION');
                }}
                onPurchaseMembership={() => {
                  // 비회원도 상품 매대(회원권·쿠폰·기타)를 먼저 둘러보고, 현물(RETAIL)은 즉시 결제 / 회원권·쿠폰은 선택 시 1회 인증
                  authSessionGenRef.current += 1;
                  setPurpose('PURCHASE_PRODUCT');
                  authReturnStepRef.current = null;
                  setSelectedProduct(null);
                  setStep('PRODUCT_SHOP');
                }}
                onMoveBay={() => {
                  if (!guardStoreOperatingHours('타석 이동')) {
                    return;
                  }
                  authSessionGenRef.current += 1;
                  setPurpose('MOVE_BAY');
                  setInitialAuthMode('FACE');
                  setForceInitialAuthMode(false);
                  if (authMember) {
                    setStep('TEEBOX_MAP');
                  } else {
                    setStep('MEMBER_AUTH');
                  }
                }}
                onLockerExtend={() => {
                  authSessionGenRef.current += 1;
                  setPurpose('EXTEND_LOCKER');
                  setInitialAuthMode('FACE');
                  setForceInitialAuthMode(false);
                  if (authMember) {
                    setStep('LOCKER_EXTEND');
                  } else {
                    setStep('MEMBER_AUTH');
                  }
                }}
                onSignUp={() => {
                  authSessionGenRef.current += 1;
                  setPurpose(null);
                  setAuthMember(null);
                  setStep('MEMBER_REGISTER');
                }}
                onCheckin={(!isDemoRuntime || isJungwonDemo) && checkinPolicy !== 'DISABLED' ? handleCheckinAction : undefined}
                onMenuClick={(menuId, zoneIds) => {
                  authSessionGenRef.current += 1;
                  const zIds = zoneIds || [];
                  setSelectedZoneIds(zIds);
                  const canonId = canonicalizeKioskMenuId(menuId);
                  const builtinIds = ['ALLOCATE_DAILY', 'CHECKIN', 'PAR3', 'PURCHASE_PRODUCT', 'LOCKER', 'MOVE_BAY', 'SIGNUP'];
                  if (!builtinIds.includes(canonId)) {
                    const customMenu = kioskMenuConfigs.find((m) => canonicalizeKioskMenuId(m.menu_id) === canonId);
                    if (customMenu) {
                      if (zIds.length > 0) {
                        if (!guardStoreOperatingHours('타석 배정')) {
                          return;
                        }
                        setPurpose('ALLOCATE_DAILY');
                        setStep('PRACTICE_SELECT');
                      } else {
                        setCustomMenuNotice({
                          title: customMenu.menu_name || '서비스 안내',
                          desc: customMenu.description || '선택하신 서비스에 대한 안내입니다.'
                        });
                      }
                    }
                  }
                }}
              />
              </div>
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 2.7: 예약 타석 체크인 (CheckinSelect & Route Guard)
                ---------------------------------------------------------------- */}
            {step === 'CHECKIN_SELECT' && authMember && (
              checkinPolicy === 'DISABLED' ? (
                <div style={{ padding: '40px', textAlign: 'center', color: '#fff' }}>
                  <h3>{lang === 'KO' ? '본 매장은 현재 체크인 메뉴를 사용하지 않습니다.' : 'Check-in is currently disabled in this store.'}</h3>
                  <button onClick={handleGoHome} style={{ padding: '12px 24px', borderRadius: '8px', background: '#10b981', border: 'none', color: '#fff', marginTop: '20px', cursor: 'pointer' }}>
                    {lang === 'KO' ? '메인 화면으로' : 'Return Main'}
                  </button>
                </div>
              ) : (
                <CheckinSelect
                  memberNo={authMember.member_no}
                  memberName={authMember.member_name}
                  authChannel={authMember.auth_channel}
                  lang={lang}
                  onCheckinSuccess={(
                    bayNo: number | string,
                    resId: string,
                    durationMin?: number,
                    startTime?: string,
                    endTime?: string,
                    message?: string,
                    checkinMode?: string,
                    hardwareSuccess?: boolean
                  ) => {
                    const bayNoText = String(bayNo ?? '').trim();
                    const numericBay =
                      typeof bayNo === 'number'
                        ? bayNo
                        : (/^\d+$/.test(bayNoText) ? Number(bayNoText) : null);
                    const targetBayObj =
                      numericBay !== null ? bays.find(b => Number(b.bay_no) === Number(numericBay)) : undefined;
                    if (hardwareSuccess === false) {
                      api.writeKioskLog('HW_START_ERROR', `[타석 기기 자동 재가동] ${bayNoText || '1'}번 타석 체크인 완료 후 초기 기동 지연 (res_id=${resId})`, authMember?.member_no).catch((logErr) => {
                        console.warn('[Checkin] HW_START_ERROR log write failed:', logErr);
                      });
                      if (numericBay !== null) {
                        setHwFailAlert({ bayNo: numericBay, resId });
                      }
                    }
                    setSelectedBayNo(null);
                    selectedBayNoRef.current = null;
                    setCheckinResId(null);
                    setPurpose('CHECKIN_RESERVATION');
                    showToast(message || (lang === 'KO' ? `${bayNo}번 타석 체크인이 완료되었습니다.` : `Bay ${bayNo} check-in completed.`));
                    setCompletedAllocationInfo({
                      bayNo: bayNo,
                      floor: targetBayObj?.floor ?? targetBayObj?.floor_no ?? null,
                      durationMin: durationMin ?? DEFAULT_SESSION_MIN,
                      startTime,
                      endTime,
                      resId: resId,
                      memberName: authMember?.member_name || '회원',
                      memberNo: authMember?.member_no,
                      productName: checkinMode === 'REPRINT' ? '사전예약 타석 배정표 (재출력)' : '사전예약 타석 체크인',
                      actionLabel: checkinMode === 'REPRINT' ? '배정표 재출력' : '사전예약 체크인',
                      payAmount: 0,
                      checkinMode,
                      noticeMessage: message
                    });
                    setAuthMember(null);
                    setStep('MAIN_DASHBOARD');
                  }}
                  onReauthenticate={() => handleReauthenticate({ returnStep: null })}
                  onSubmittingChange={handleCheckinSubmittingChange}
                  onCancel={handleGoHome}
                />
              )
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 2: 회원인증 (안면 / 폰번호 / QR 스캔) - 크리스탈 라이트 블러 3px 모달 오버레이 (SSOT 규약)
                ---------------------------------------------------------------- */}
            {step === 'MEMBER_AUTH' && (
              <div
                style={{
                  position: 'fixed',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  backgroundColor: 'rgba(15, 36, 29, 0.42)',
                  backdropFilter: 'blur(4px)',
                  WebkitBackdropFilter: 'blur(4px)',
                  zIndex: 9000,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'flex-start',
                  boxSizing: 'border-box',
                }}
              >
                <MemberAuth
                  initialAuthMode={initialAuthMode}
                  forceInitialAuthMode={forceInitialAuthMode}
                  requireConfirmModal={tapPolicy.requireAuthConfirmModal}
                  autoSubmitPhone8={tapPolicy.autoSubmitPhone8}
                  autoSubmitPhoneDelayMs={tapPolicy.autoSubmitPhoneDelayMs}
                  faceTerminalEnabled={effectiveFaceTerminalEnabled}
                  enabledAuthModes={resolveEnabledAuthModesForPurpose(
                    settings.authMethods,
                    effectiveFaceTerminalEnabled,
                    purpose
                  )}
                  disallowQrScan={isQrDisallowedForPurpose(purpose)}
                  selectedBayNo={
                    (purpose as string) === 'ALLOCATE_MEMBERSHIP' || (purpose as string) === 'ALLOCATE_DAILY'
                      ? selectedBayNo
                      : null
                  }
                  selectedBayNos={
                    (purpose as string) === 'ALLOCATE_MEMBERSHIP' || (purpose as string) === 'ALLOCATE_DAILY'
                      ? selectedBayNos
                      : undefined
                  }
                  selectedBay={
                    ((purpose as string) === 'ALLOCATE_MEMBERSHIP' || (purpose as string) === 'ALLOCATE_DAILY') &&
                    selectedBayNo !== null
                      ? bays.find((b) => Number(b.bay_no) === Number(selectedBayNo)) || null
                      : null
                  }
                  bays={
                    (purpose as string) === 'ALLOCATE_MEMBERSHIP' || (purpose as string) === 'ALLOCATE_DAILY'
                      ? bays
                      : undefined
                  }
                  prepareMin={storePrepareMin}
                  storeCloseTime={storeCloseTime}
                  storeOpenTime={storeOpenTime}
                  isStore24h={isStore24h}
                  storeBreakTimes={storeBreakTimes}
                  onAuthSuccess={handleAuthSuccess}
                  onSwitchToDaily={
                    purpose === 'ALLOCATE_MEMBERSHIP' &&
                    selectedBayNo !== null &&
                    selectedBayNos.length === 0
                      ? () => {
                          authSessionGenRef.current += 1;
                          setForceInitialAuthMode(false);
                          setPreservedAuthSession(false);
                          setAuthMember(null);
                          setPurpose('ALLOCATE_DAILY');
                          setStep('PRODUCT_SHOP');
                        }
                      : undefined
                  }
                  onCancel={
                    (purpose as string) === 'ALLOCATE_MEMBERSHIP' ||
                    (purpose as string) === 'ALLOCATE_DAILY' ||
                    (purpose as string) === 'PURCHASE_PRODUCT'
                      ? handleGoBack
                      : handleGoHome
                  }
                  onSignUpClick={
                    purpose === 'CHECKIN_RESERVATION' || purpose === 'MOVE_BAY' || purpose === 'EXTEND_LOCKER'
                      ? undefined
                      : () => setStep('MEMBER_REGISTER')
                  }
                  onAuthError={(code, detail) => {
                    // 🛡️ [DEFECT-02] 인증 오류 이탈 시 authReturnStepRef·selectedProduct 등 모든 잔류 상태를 원자적 초기화
                    const trace = `TR-${Math.floor(100000 + Math.random() * 900000)}`;
                    resetKioskSessionState('MAIN_DASHBOARD');
                    setErrorMasterCard({
                      code,
                      detail,
                      traceId: trace
                    });
                    api.writeKioskLog('AUTH_ERROR', `${detail} (Trace ID: ${trace})`);
                  }}
                />
              </div>
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 2.5: 신규 즉석 회원가입 (한글 오토마타 가상키보드 연동)
                ---------------------------------------------------------------- */}
            {step === 'MEMBER_REGISTER' && (
              <div style={{ 
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: 'rgba(15, 36, 29, 0.46)',
                backdropFilter: 'blur(6px)',
                WebkitBackdropFilter: 'blur(6px)',
                zIndex: 9000,
                display: 'flex', 
                alignItems: 'flex-start', 
                justifyContent: 'center', 
                overflowY: 'auto',
                padding: 'clamp(24px, 10vh, 180px) 20px 108px 20px'
              }}>
                <MemberRegister
                  onRegisterSuccess={handleRegisterSuccess}
                  onCancel={handleGoBack}
                  faceTerminalEnabled={effectiveFaceTerminalEnabled}
                  lang={lang}
                  onLoadingChange={setIsMemberRegisterLoading}
                />
              </div>
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 2.6: 안면 미등록 기존 회원 1회 한정 셀프 안면등록
                ---------------------------------------------------------------- */}
            {step === 'FACE_SELF_ENROLL' && (() => {
              const partnerSignUpMenu = kioskMenuConfigs.find(
                (m) => canonicalizeKioskMenuId(m.menu_id) === 'SIGNUP'
              );
              const isSignUpAllowed = isKioskMenuEnabled(
                'SIGNUP',
                effectiveMenuOverrides,
                partnerSignUpMenu ? partnerSignUpMenu.is_active !== false : true
              );
              return (
                <div
                  style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: 'rgba(15, 36, 29, 0.56)',
                    backdropFilter: 'blur(6px)',
                    WebkitBackdropFilter: 'blur(6px)',
                    zIndex: 9000,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '32px 24px',
                  }}
                >
                  <FaceSelfEnrollModal
                    lang={lang}
                    onComplete={({ queued }) => {
                      resetKioskSessionState('MAIN_DASHBOARD');
                      showToast(
                        lang === 'KO'
                          ? queued
                            ? '안면 촬영이 접수되었습니다. 단말기 연결 복구 시 자동 반영됩니다.'
                            : '안면 등록이 완료되었습니다. 다음 방문부터 얼굴 인식을 이용해 보세요.'
                          : queued
                            ? 'Face capture queued for terminal sync.'
                            : 'Face registration completed.',
                        true
                      );
                    }}
                    onCancel={() => resetKioskSessionState('MAIN_DASHBOARD')}
                    onGoToSignUp={
                      isSignUpAllowed
                        ? () => {
                            setPurpose(null);
                            setAuthMember(null);
                            setStep('MEMBER_REGISTER');
                          }
                        : undefined
                    }
                  />
                </div>
              );
            })()}

            {/* ----------------------------------------------------------------
                📥 STEP 2.7: 연습타석배정 (실시간 현황판 + 층별 상세 그리드 및 분기)
                - 배정 퍼널 진행 중 및 배정 완료 5초 확인 동안 100% 배경에 상시 유지
                ---------------------------------------------------------------- */}
            {isPracticeBackdrop && (
              <PracticeSelect
                bays={bays}
                lang={lang}
                bayNumberOrder={bayNumberOrder}
                initialSelectedBayNo={selectedBayNo}
                externalSelectedBayNos={selectedBayNos}
                isParentFlowConfirmed={step !== 'PRACTICE_SELECT'}
                activeMemberDisplayName={
                  step === 'PRACTICE_SELECT' && hasPreservedAuthSession && authMember
                    ? maskDisplayName(authMember.member_name)
                    : null
                }
                onClearActiveSession={() => {
                  authSessionGenRef.current += 1;
                  setPreservedAuthSession(false);
                  setAuthMember(null);
                  setSelectedAssetId(null);
                  showToast(
                    lang === 'KO'
                      ? '이전 회원 세션이 종료되었습니다.'
                      : 'Previous member session cleared.',
                    true
                  );
                }}
                justAllocatedBayNo={justAllocatedBayNo}
                feedbackCountdown={feedbackCountdown}
                onCancelCountdown={cancelFeedbackCountdown}
                onBaySelected={handlePracticeSelectConfirm}
                onGroupBaySelected={handleGroupBaySelected}
                onCancel={handleGoHome}
                onRefreshBays={loadBays}
                selectedZoneIds={selectedZoneIds}
              />
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 2.8: 동반자 다중 타석 설정 팝업 모달
                ---------------------------------------------------------------- */}
            {showCompanionModal && authMember && (
              <CompanionSetupModal
                selectedBayNos={selectedBayNos}
                bays={bays}
                leaderMember={authMember}
                lang={lang}
                selectedDurationMin={resolveKioskWalkinPackageBayDurationMin(selectedProduct, DEFAULT_SESSION_MIN)}
                onConfirm={handleCompanionConfirm}
                onCancel={() => {
                  authSessionGenRef.current += 1;
                  setClosingPromptModal(null);
                  setShowCompanionModal(false);
                  setPreservedAuthSession(false);
                  setAuthMember(null);
                  setCompanionTargets([]);
                  api.releaseBays(selectedBayNos).catch(console.error);
                  setSelectedBayNos([]);
                  selectedBayNosRef.current = [];
                }}
              />
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 3: 타석 배치 맵 (선점 락 연동)
                ---------------------------------------------------------------- */}
            {step === 'SELF_SERVICE_EXTEND' && authMember && (
              <SelfServiceExtendFlow
                memberNo={authMember.member_no}
                memberName={authMember.member_name}
                lang={lang}
                onDone={handleGoHome}
                onRefreshBays={loadBays}
                onSubmittingChange={handleSelfServiceSubmittingChange}
                onReauthenticate={() => handleReauthenticate({ returnStep: null, preserveBayLock: false })}
              />
            )}

            {step === 'TEEBOX_MAP' && (
              <div style={{
                flex: 1,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-start',
                alignItems: 'center',
                width: '100%',
                overflow: 'hidden',
              }}>
                <TeeboxMap
                  memberNo={authMember?.member_no}
                  memberName={authMember?.member_name}
                  authChannel={authMember?.auth_channel}
                  isMoveMode={purpose === 'MOVE_BAY'}
                  lang={lang}
                  bayNumberOrder={bayNumberOrder}
                  justAllocatedBayNo={justAllocatedBayNo}
                  feedbackCountdown={feedbackCountdown}
                  onCancelCountdown={cancelFeedbackCountdown}
                  onBaySelected={handleBaySelected}
                  onReauthenticate={authMember ? () => handleReauthenticate({ returnStep: 'PRODUCT_SHOP', clearSelectedProduct: true }) : undefined}
                  onCancel={handleGoHome}
                  onGoPractice={() => {
                    setPreservedAuthSession(false);
                    setAuthMember(null);
                    setPurpose('ALLOCATE_DAILY');
                    setStep('PRACTICE_SELECT');
                  }}
                  bays={bays}
                  onRefreshBays={loadBays}
                  selectedZoneIds={selectedZoneIds}
                />
              </div>
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 4: 회원권 / 일일권 상품 매대 (일일권 배정 시 모달 오버레이로 렌더링)
                ---------------------------------------------------------------- */}
            {step === 'PRODUCT_SHOP' && (
              purpose === 'ALLOCATE_DAILY' ? (
                <div style={{
                  position: 'fixed',
                  top: 0, left: 0, right: 0, bottom: 0,
                  backgroundColor: 'rgba(15, 36, 29, 0.42)',
                  backdropFilter: 'blur(4px)',
                  WebkitBackdropFilter: 'blur(4px)',
                  zIndex: 9000,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '84px 24px 124px 24px',
                  boxSizing: 'border-box',
                }}>
                  <div style={{
                    maxWidth: '980px',
                    width: '100%',
                    maxHeight: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                  }}>
                    <ProductShop
                      memberNo={authMember?.member_no}
                      memberName={authMember?.member_name}
                      memberGender={authMember?.gender}
                      groupPreferExclusiveProducts={Boolean(authMember?.group_prefer_exclusive_products)}
                      discountRate={
                        authMember?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false
                          ? 0
                          : normalizeKioskDiscountRatePercent(authMember?.discount_rate)
                      }
                      gradeName={authMember?.member_grade || authMember?.grade_cd}
                      purposeType={purpose as 'ALLOCATE_DAILY' | 'PURCHASE_PRODUCT'}
                      maxAssignableMin={bays.find(b => b.bay_no === selectedBayNo)?.max_assignable_min}
                      nextLimitResStartTime={bays.find(b => b.bay_no === selectedBayNo)?.next_limit_res_start_time}
                      selectedBay={bays.find(b => b.bay_no === selectedBayNo) || null}
                      prepareMin={storePrepareMin}
                      allStoreFloors={allStoreFloors}
                      zoneLabelMap={zoneLabelMap}
                      hasActiveMembership={hasActivePeriodMembership}
                      memberAssets={authMember?.assets}
                      operationMode={storeOperationMode}
                      isForegroundBlocked={isProductShopForegroundBlocked}
                      isAutoFaceActive={
                        effectiveFaceTerminalEnabled &&
                        settings.authMethods?.FACE !== false &&
                        (!isDemoRuntime || isJungwonDemo) &&
                        !isBarrierFreeActive &&
                        !isStoreClosed
                      }
                      isStoreClosed={isStoreClosed}
                      storeClosedReason={storeClosedReason}
                      storeOpenTime={storeOpenTime}
                      storeCloseTime={storeCloseTime}
                      isStore24h={isStore24h}
                      storeBreakTimes={storeBreakTimes}
                      onMemberAuthClick={!authMember ? () => {
                        productSelectSeqRef.current += 1;
                        authReturnStepRef.current = 'PRODUCT_SHOP';
                        setInitialAuthMode('SMART_TAG');
                        setForceInitialAuthMode(false);
                        setStep('MEMBER_AUTH');
                      } : undefined}
                      onRequireMemberAuthForProduct={(prod) => {
                        productSelectSeqRef.current += 1;
                        setSelectedCartItems([]);
                        setSelectedProduct(prod);
                        setSelectedProductQty(1);
                        authReturnStepRef.current = 'PAYMENT';
                        setInitialAuthMode('SMART_TAG');
                        setForceInitialAuthMode(false);
                        setStep('MEMBER_AUTH');
                      }}
                      onReauthenticate={authMember ? () => handleReauthenticate({ returnStep: 'PRODUCT_SHOP', clearSelectedProduct: true }) : undefined}
                      onSwitchToGuest={authMember ? handleProductShopSwitchToGuest : undefined}
                      assignablePassCountForBay={assignablePassCountForSelectedBay}
                      onSwitchToMembershipAsset={
                        assignablePassCountForSelectedBay > 0 ? handleSwitchDailyShopToMembershipAsset : undefined
                      }
                      onProductSelected={handleProductSelected}
                      onCancel={() => {
                        authSessionGenRef.current += 1;
                        setClosingPromptModal(null);
                        const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
                        if (bayToRelease !== null) {
                          api.releaseBay(bayToRelease).catch(console.error);
                          setSelectedBayNo(null);
                          selectedBayNoRef.current = null;
                        }
                        authReturnStepRef.current = null;
                        setPreservedAuthSession(false);
                        setAuthMember(null);
                        setStep('PRACTICE_SELECT');
                      }}
                    />
                  </div>
                </div>
              ) : (
                <ProductShop
                  memberNo={authMember?.member_no}
                  memberName={authMember?.member_name}
                  memberGender={authMember?.gender}
                  groupPreferExclusiveProducts={Boolean(authMember?.group_prefer_exclusive_products)}
                  discountRate={
                    authMember?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false
                      ? 0
                      : normalizeKioskDiscountRatePercent(authMember?.discount_rate)
                  }
                  gradeName={authMember?.member_grade || authMember?.grade_cd}
                  purposeType={purpose as 'ALLOCATE_DAILY' | 'PURCHASE_PRODUCT'}
                  maxAssignableMin={bays.find(b => b.bay_no === selectedBayNo)?.max_assignable_min}
                  nextLimitResStartTime={bays.find(b => b.bay_no === selectedBayNo)?.next_limit_res_start_time}
                  selectedBay={bays.find(b => b.bay_no === selectedBayNo) || null}
                  allStoreFloors={allStoreFloors}
                  zoneLabelMap={zoneLabelMap}
                  hasActiveMembership={hasActivePeriodMembership}
                  memberAssets={authMember?.assets}
                  operationMode={storeOperationMode}
                  isForegroundBlocked={isProductShopForegroundBlocked}
                  isAutoFaceActive={
                    effectiveFaceTerminalEnabled &&
                    settings.authMethods?.FACE !== false &&
                    (!isDemoRuntime || isJungwonDemo) &&
                    !isBarrierFreeActive &&
                    !isStoreClosed
                  }
                  isStoreClosed={isStoreClosed}
                  storeClosedReason={storeClosedReason}
                  storeOpenTime={storeOpenTime}
                  storeCloseTime={storeCloseTime}
                  isStore24h={isStore24h}
                  storeBreakTimes={storeBreakTimes}
                  initialCartItems={selectedCartItems}
                  onCartChange={setSelectedCartItems}
                  initialActiveTabId={productShopActiveTabId}
                  onActiveTabChange={setProductShopActiveTabId}
                  onCartCheckout={handleCartCheckout}
                  onMemberAuthClick={
                    !authMember
                      ? () => {
                          productSelectSeqRef.current += 1;
                          authReturnStepRef.current = 'PRODUCT_SHOP';
                          setInitialAuthMode('FACE');
                          setForceInitialAuthMode(false);
                          setStep('MEMBER_AUTH');
                        }
                      : undefined
                  }
                  onRequireMemberAuthForProduct={(prod, requestedQty = 1) => {
                    productSelectSeqRef.current += 1;
                    const safeQty = isKioskRetailStoreProduct(prod)
                      ? Math.max(1, clampKioskProductOrderQty(prod, requestedQty))
                      : 1;
                    // Why: 비현물(회원권·레슨권 등) 단건 인증 진입 시 기존 현물 장바구니를 비워
                    // 인증 복귀 후 타 사업자 TID로 장바구니가 오결제되거나 성별 검증이 우회되는 교차 오염을 차단한다.
                    setSelectedCartItems([]);
                    setSelectedProduct(prod);
                    setSelectedProductQty(safeQty);
                    authReturnStepRef.current = 'PAYMENT';
                    setInitialAuthMode('FACE');
                    setForceInitialAuthMode(false);
                    setStep('MEMBER_AUTH');
                  }}
                  onReauthenticate={authMember ? () => handleReauthenticate({ returnStep: 'PRODUCT_SHOP', clearSelectedProduct: true }) : undefined}
                  onSwitchToGuest={authMember ? handleProductShopSwitchToGuest : undefined}
                  onProductSelected={handleProductSelected}
                  onCancel={handleGoHome}
                />
              )
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 5: 라카 조회 및 연장/구매
                ---------------------------------------------------------------- */}
            {step === 'LOCKER_EXTEND' && authMember && (
              <div style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                width: '100%',
                margin: 'auto 0'
              }}>
                <LockerExtend
                  memberNo={authMember.member_no}
                  memberName={authMember.member_name}
                  member={authMember}
                  discountRate={
                    authMember.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false
                      ? 0
                      : (authMember.discount_rate || 0)
                  }
                  lang={lang}
                  onLockerPaymentTriggered={handleLockerPaymentTriggered}
                  onReauthenticate={() => handleReauthenticate({ returnStep: null })}
                  onCancel={handleGoHome}
                />
              </div>
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 5.5: 파3 골프 라운딩 배정 및 예약
                ---------------------------------------------------------------- */}
            {step === 'PAR3_ALLOCATION' && (
              <Par3Allocation
                memberNo={authMember?.member_no}
                memberName={authMember?.member_name}
                authenticatedMember={authMember}
                faceTerminalEnabled={effectiveFaceTerminalEnabled}
                requireConfirmModal={tapPolicy.requireAuthConfirmModal}
                autoSubmitPhone8={tapPolicy.autoSubmitPhone8}
                autoSubmitPhoneDelayMs={tapPolicy.autoSubmitPhoneDelayMs}
                isBarrierFreeActive={isBarrierFreeActive}
                kioskFaceDetectedSignal={kioskWalkinFaceSignal}
                onAuthCenterHud={showAuthCenterHud}
                onClearAuthCenterHud={() => setAuthCenterHud(null)}
                onSimulateDemoAutoFace={
                  isDemoRuntime && isJungwonDemo
                    ? () => {
                        const nowMs = Date.now();
                        setKioskWalkinFaceSignal({
                          memberNo: 'M001',
                          deviceIp: '',
                          role: 'KIOSK',
                          serialNo: nowMs,
                          receivedAtMs: nowMs,
                        });
                      }
                    : undefined
                }
                selectedZoneIds={selectedZoneIds}
                lang={lang}
                onVanBusyChange={setVanBusyState}
                onBookingSelected={(prod) => {
                  setSelectedProduct(prod);
                  setStep('PAYMENT');
                }}
                onCancel={handleGoHome}
              />
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 6: 가상 결제 단말기 & 영수증 인출 (풀스크린 Bento Grid 레이아웃)
                ---------------------------------------------------------------- */}
            {step === 'PAYMENT' && (
              <PaymentTerminal
                productName={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? summarizeKioskCart(selectedCartItems).summaryProductName
                    : selectedProduct
                      ? (selectedProduct.meta_data?.display_nm || selectedProduct.display_nm || selectedProduct.prod_nm)
                      : ((purpose as string) === 'ALLOCATE_MEMBERSHIP'
                        ? '회원권 타석 배정'
                        : ((purpose as string) === 'CHECKIN_RESERVATION'
                          ? '사전 예약 타석 체크인'
                          : '라카 연장 대여'))
                }
                productSpecSummary={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? summarizeKioskCart(selectedCartItems).specSummaryLine
                    : selectedProduct
                      ? buildKioskProductSpecSummary(selectedProduct, {
                          allStoreFloors,
                          zoneLabelMap,
                          hasActiveMembership: hasActivePeriodMembership,
                          operationMode: storeOperationMode,
                        }).checkoutSummaryLine
                      : undefined
                }
                amount={(() => {
                  if (purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2) {
                    return summarizeKioskCart(selectedCartItems).totalBaseAmount;
                  }
                  if (!selectedProduct) return 0;
                  const unitPrice = resolveKioskProductUnitPrice(selectedProduct);
                  const qty =
                    purpose === 'PURCHASE_PRODUCT' && isKioskRetailStoreProduct(selectedProduct)
                      ? Math.max(1, Math.min(99, Math.floor(Number(selectedProductQty) || 1)))
                      : 1;
                  return unitPrice * qty;
                })()}
                quantity={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? summarizeKioskCart(selectedCartItems).totalQty
                    : purpose === 'PURCHASE_PRODUCT' && selectedProduct && isKioskRetailStoreProduct(selectedProduct)
                      ? Math.max(1, Math.min(99, Math.floor(Number(selectedProductQty) || 1)))
                      : 1
                }
                unitPrice={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? undefined
                    : selectedProduct
                      ? resolveKioskProductUnitPrice(selectedProduct)
                      : undefined
                }
                cartItems={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? selectedCartItems.map((line) => ({
                        prodCd: line.product.prod_cd,
                        name: line.product.meta_data?.display_nm || line.product.display_nm || line.product.prod_nm,
                        quantity: line.quantity,
                        unitPrice: resolveKioskProductUnitPrice(line.product),
                      }))
                    : undefined
                }
                assignedBayNo={selectedBayNo}
                assignedBayNos={selectedBayNos}
                selectedBay={
                  selectedBayNo !== null
                    ? bays.find((b) => Number(b.bay_no) === Number(selectedBayNo)) || null
                    : null
                }
                bays={bays}
                selectedDurationMin={
                  selectedProduct ? resolveKioskProductDurationMin(selectedProduct) : null
                }
                prepareMin={storePrepareMin}
                storeCloseTime={storeCloseTime}
                storeOpenTime={storeOpenTime}
                isStore24h={isStore24h}
                storeBreakTimes={storeBreakTimes}
                assignedLockerNo={selectedLockerDisplayNo || selectedLockerNo}
                resId={purpose === 'EXTEND_LOCKER' ? null : (currentHoldResId || checkinResId)}
                memberName={authMember?.member_name}
                memberNo={authMember?.member_no}
                memberPoint={
                  authMember?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false
                    ? 0
                    : (authMember?.total_point || 0)
                }
                discountRate={(() => {
                  const baseRate =
                    authMember?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false
                      ? 0
                      : normalizeKioskDiscountRatePercent(authMember?.discount_rate);
                  if (baseRate <= 0) return 0;
                  if (purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2) {
                    const cartEligible = summarizeKioskCart(selectedCartItems, baseRate).eligibleGradeBase;
                    return cartEligible > 0 ? baseRate : 0;
                  }
                  if (companionTargets.length > 0) {
                    const compEligible = companionTargets
                      .filter(
                        t =>
                          !t.isTargetGroupExclusive &&
                          Boolean(t.memberNo && authMember?.member_no && t.memberNo === authMember.member_no)
                      )
                      .reduce((sum, t) => sum + (t.price || 0), 0);
                    return compEligible > 0 ? baseRate : 0;
                  }
                  if (selectedProduct && isKioskTargetGroupExclusiveProduct(selectedProduct)) {
                    return 0;
                  }
                  return baseRate;
                })()}
                discountableAmount={(() => {
                  if (purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2) {
                    return summarizeKioskCart(selectedCartItems).eligibleGradeBase;
                  }
                  if (companionTargets.length > 0) {
                    return companionTargets
                      .filter(
                        t =>
                          !t.isTargetGroupExclusive &&
                          Boolean(t.memberNo && authMember?.member_no && t.memberNo === authMember.member_no)
                      )
                      .reduce((sum, t) => sum + (t.price || 0), 0);
                  }
                  if (selectedProduct && isKioskTargetGroupExclusiveProduct(selectedProduct)) {
                    return 0;
                  }
                  return undefined;
                })()}
                productCategory={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? (selectedCartItems[0]?.product?.logic_type || selectedCartItems[0]?.product?.category)
                    : (selectedProduct?.logic_type || selectedProduct?.category)
                }
                gradeName={authMember?.member_grade || authMember?.grade_cd}
                proId={(() => {
                  const anchorProd =
                    purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                      ? selectedCartItems[0]?.product
                      : selectedProduct;
                  return anchorProd?.pro_id !== undefined && anchorProd?.pro_id !== null && anchorProd?.pro_id !== ''
                    ? String(anchorProd.pro_id)
                    : null;
                })()}
                onVanBusyChange={setVanBusyState}
                vatYn={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? summarizeKioskCart(selectedCartItems).vatYn
                    : selectedProduct?.vat_yn
                }
                businessUnitType={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? selectedCartItems[0]?.product?.business_unit_type
                    : selectedProduct?.business_unit_type
                }
                businessMerchantId={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? selectedCartItems[0]?.product?.business_merchant_id
                    : selectedProduct?.business_merchant_id
                }
                productCode={
                  purpose === 'PURCHASE_PRODUCT' && selectedCartItems.length >= 2
                    ? selectedCartItems[0]?.product?.prod_cd
                    : selectedProduct?.prod_cd
                }
                onPaymentSuccess={handlePaymentCompleted}
                onCancel={handlePaymentCancel}
                onUnreversedExit={handleLogoutToHome}
                onUnreversedChargeLockChange={setHasUnreversedChargeLock}
                unreversedChargeLocked={hasUnreversedChargeLock}
                onCompleteExit={() => {
                  // Why(AUD-H01, B-01 & L-03): 백엔드 2PC 완료 전(isAllocatingRef.current) 조기 이탈을 차단하고,
                  // 완료 이후 PRINT_RECEIPT [이용 완료 (메인으로)] 폴백 탈출은 방금 확정된 락을 파괴하지 않으면서
                  // resetKioskSessionState와 대칭으로 세션·BLE/PII 로컬 캐시 및 상품·라카 상태를 완전 초기화한다.
                  if (isAllocatingRef.current) return;
                  authSessionGenRef.current += 1;
                  productSelectSeqRef.current += 1;
                  api.clearLocalBleCache();
                  api.clearLocalMemberPiiCache();
                  setHasUnreversedChargeLock(false);
                  setCurrentHoldResId(null);
                  currentHoldResIdRef.current = null;
                  setCheckinResId(null);
                  setSelectedBayNo(null);
                  selectedBayNoRef.current = null;
                  setSelectedBayNos([]);
                  selectedBayNosRef.current = [];
                  setCompanionTargets([]);
                  setShowCompanionModal(false);
                  setSelectedLockerNo(null);
                  setSelectedLockerDisplayNo(null);
                  setSelectedProduct(null);
                  setSelectedProductQty(1);
                  setSelectedCartItems([]);
                  setProductShopActiveTabId(null);
                  setSelectedAssetId(null);
                  authReturnStepRef.current = null;
                  keepAuthAfterPurchaseRef.current = false;
                  setHasPreservedAuthSession(false);
                  setClosingPromptModal(null);
                  setPurpose(null);
                  setAuthMember(null);
                  setStep('MAIN_DASHBOARD');
                }}
                onReauthenticate={
                  authMember && companionTargets.length === 0 && purpose !== 'BOOK_PAR3'
                    ? (
                        purpose === 'ALLOCATE_DAILY'
                          ? () =>
                              handleReauthenticate(
                                selectedProduct && isKioskTargetGroupExclusiveProduct(selectedProduct)
                                  ? { returnStep: 'PRODUCT_SHOP', clearSelectedProduct: true }
                                  : { returnStep: 'PAYMENT' }
                              )
                          : purpose === 'EXTEND_LOCKER'
                            ? () => handleReauthenticate({
                                returnStep: null,
                                cancelHold: true,
                                clearSelectedLocker: true,
                                clearSelectedProduct: true,
                              })
                            : purpose === 'PURCHASE_PRODUCT'
                              ? () => handleReauthenticate({
                                  returnStep: 'PRODUCT_SHOP',
                                  clearSelectedProduct: true,
                                })
                              : undefined
                      )
                    : undefined
                }
                onRequestMemberAuth={
                  (purpose === 'ALLOCATE_DAILY' || purpose === 'PURCHASE_PRODUCT') && !authMember
                    ? () => {
                        authReturnStepRef.current = 'PAYMENT';
                        setInitialAuthMode(purpose === 'PURCHASE_PRODUCT' ? 'FACE' : 'SMART_TAG');
                        setForceInitialAuthMode(false);
                        setStep('MEMBER_AUTH');
                      }
                    : undefined
                }
              />
            )}

            {/* ----------------------------------------------------------------
                📥 STEP 7: 보유 회원권 및 이용권 선택 (Asset Select - 940px Apple Bento 대형 모달)
                ---------------------------------------------------------------- */}
            {step === 'ASSET_SELECT' && authMember && (
              <AssetSelectModal
                authMember={authMember}
                selectedBayNo={selectedBayNo}
                bays={bays}
                lang={lang}
                bayNumberOrder={bayNumberOrder}
                selectedZoneIds={selectedZoneIds}
                selectedAssetId={selectedAssetId}
                prepareMin={storePrepareMin}
                storeCloseTime={storeCloseTime}
                storeOpenTime={storeOpenTime}
                isStore24h={isStore24h}
                storeBreakTimes={storeBreakTimes}
                onSelectAsset={(assetId) => {
                  if (isAllocatingRef.current) return;
                  setSelectedAssetId(assetId);
                }}
                onConfirm={(assetId) => handleAssetSelected(assetId)}
                onReauthenticate={() => {
                  if (isAllocatingRef.current) return;
                  handleReauthenticate({ returnStep: null });
                }}
                onCancel={() => {
                  if (isAllocatingRef.current) return;
                  authSessionGenRef.current += 1;
                  setClosingPromptModal(null);
                  setSelectedAssetId(null);
                  setPreservedAuthSession(false);
                  setAuthMember(null);
                  const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
                  if (bayToRelease !== null) {
                    api.releaseBay(bayToRelease).catch(console.error);
                    setSelectedBayNo(null);
                    selectedBayNoRef.current = null;
                  }
                  setStep('PRACTICE_SELECT');
                }}
                onSwitchToDaily={() => {
                  if (isAllocatingRef.current) return;
                  setSelectedAssetId(null);
                  setClosingPromptModal(null);
                  setPreservedAuthSession(false);
                  if (authMember?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false) {
                    // 🛡️ QR 공유 인증 상태에서 일일권 결제로 전환 시 본회원 개인 혜택(포인트·쿠폰·등급할인) 노출 차단
                    setAuthMember(null);
                  }
                  setPurpose('ALLOCATE_DAILY');
                  setStep('PRODUCT_SHOP');
                }}
                onChangeBay={() => {
                  if (isAllocatingRef.current) return;
                  setClosingPromptModal(null);
                  setSelectedAssetId(null);
                  const bayToRelease = selectedBayNo ?? selectedBayNoRef.current;
                  if (bayToRelease !== null) {
                    api.releaseBay(bayToRelease).catch(console.error);
                    setSelectedBayNo(null);
                    selectedBayNoRef.current = null;
                  }
                  setPreservedAuthSession(true);
                  setStep('PRACTICE_SELECT');
                }}
              />
            )}
          </div>
        </>
      )}

      {/* 시각적 에러 메시지 팝업 모달 */}
      <ErrorMessageModal
        data={errorModal}
        onClose={() => setErrorModal((prev) => ({ ...prev, isVisible: false }))}
      />

      {/* 🛑 네트워크(인터넷/서버) 단절 대형 차단 모달 (Fail-Safe) */}
      {isNetworkOffline && (
        <div
          data-testid="network-offline-modal"
          style={{
            position: 'fixed',
            top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.58)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            zIndex: 100000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '40px',
          }}
        >
          {/* 🔒 Why([H-01]): 네트워크 단절/잘못된 apiUrl 장애 화면에서도 현장 기사·점주가 5-Tap으로 AdminPinModal(100005)에 진입해 복구할 수 있도록 보장 */}
          <button
            type="button"
            data-testid="network-offline-admin-zone"
            onClick={() => handleHiddenTap(handleSecretTrigger)}
            aria-label="Admin Unlock Zone"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '120px',
              height: '120px',
              opacity: 0,
              zIndex: 100001,
              cursor: 'default',
              border: 'none',
              background: 'transparent',
            }}
          />
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '36px',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              padding: '48px 44px',
              maxWidth: '640px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 32px 80px rgba(15, 36, 29, 0.28)',
              color: 'var(--kiosk-ink, #0F241D)',
            }}
          >
            <div style={{ width: '76px', height: '76px', borderRadius: '50%', background: 'var(--kiosk-amber-bg, #FAF0E4)', border: '1px solid var(--kiosk-accent-border, #DEC08F)', color: 'var(--kiosk-amber, #B4691E)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 18px' }}>
              <ShieldAlert size={40} strokeWidth={2.2} />
            </div>
            <h2 style={{ fontSize: '30px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '14px', letterSpacing: '-0.6px' }}>
              {lang === 'KO' ? '네트워크 연결 장애 · 카운터 문의' : 'Network Connection Error · Please Contact Counter'}
            </h2>
            <p style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 600, lineHeight: '1.6', marginBottom: '24px' }}>
              {lang === 'KO' ? (
                <>
                  서버 및 인터넷 통신 연결이 일시적으로 원활하지 않습니다.<br />
                  이중 결제 및 예약 오류를 방지하기 위해 키오스크 운영을 일시 중단합니다.<br />
                  <strong style={{ color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800 }}>카운터(안내 데스크) 직원에게 문의해 주세요.</strong>
                </>
              ) : (
                <>
                  Temporary network disconnection to the server.<br />
                  Kiosk operations are paused to prevent double-billing.<br />
                  <strong style={{ color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800 }}>Please contact the front desk staff.</strong>
                </>
              )}
            </p>

            {/* 실시간 상태 피드백 인라인 배너 */}
            {networkRetryFeedback && (
              <div
                data-testid="network-feedback-banner"
                style={{
                  padding: '14px 20px',
                  borderRadius: '16px',
                  marginBottom: '24px',
                  fontSize: '15px',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  backgroundColor:
                    networkRetryFeedback.type === 'checking'
                      ? '#E6F0F5'
                      : networkRetryFeedback.type === 'success'
                      ? 'var(--kiosk-sage-bg, #E3F2EA)'
                      : '#FEF2F2',
                  color:
                    networkRetryFeedback.type === 'checking'
                      ? 'var(--kiosk-receipt-blue, #1D4E6B)'
                      : networkRetryFeedback.type === 'success'
                      ? 'var(--kiosk-primary, #143B2E)'
                      : '#B42318',
                  border: `1px solid ${
                    networkRetryFeedback.type === 'checking'
                      ? '#B8D4E3'
                      : networkRetryFeedback.type === 'success'
                      ? 'var(--kiosk-sage-border, #8FC4AA)'
                      : '#FECACA'
                  }`,
                }}
              >
                <span>{networkRetryFeedback.message}</span>
              </div>
            )}

            <div style={{ display: 'flex', gap: '16px', justifyContent: 'center' }}>
              <button
                type="button"
                data-testid="network-retry-button"
                disabled={isRetryingNetwork}
                onClick={handleManualNetworkRetry}
                style={{
                  height: '64px',
                  padding: '0 44px',
                  borderRadius: '999px',
                  backgroundColor: isRetryingNetwork ? '#8A9691' : 'var(--kiosk-primary, #143B2E)',
                  color: 'var(--kiosk-surface-soft, #FAF8F2)',
                  fontWeight: 900,
                  fontSize: '19px',
                  border: 'none',
                  cursor: isRetryingNetwork ? 'not-allowed' : 'pointer',
                  boxShadow: '0 10px 24px rgba(15, 36, 29, 0.22)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '10px',
                  transition: 'background-color 0.2s, opacity 0.2s',
                  opacity: isRetryingNetwork ? 0.8 : 1,
                }}
              >
                {isRetryingNetwork && (
                  <span
                    style={{
                      display: 'inline-block',
                      width: '20px',
                      height: '20px',
                      border: '3px solid rgba(255,255,255,0.3)',
                      borderTopColor: '#ffffff',
                      borderRadius: '50%',
                      animation: 'spin 1s linear infinite',
                    }}
                  />
                )}
                {isRetryingNetwork
                  ? (lang === 'KO' ? '연결 확인 중...' : 'Checking...')
                  : (lang === 'KO' ? '연결 재시도' : 'Retry')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 🛑 미들웨어 장애 점검 대형 차단 모달 (POS 표준 — BALL_DISPENSER 무타석 매장 및 네트워크 단절 모달 우선 시 제외) */}
      {!isNetworkOffline && isMiddlewareOffline && storeOperationMode !== 'BALL_DISPENSER' && (
        <div
          style={{
            position: 'fixed',
            top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.58)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            zIndex: 99998,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '40px',
          }}
        >
          {/* 🔒 Why([H-01]): 미들웨어 장애 차단 화면에서도 5-Tap으로 AdminPinModal(100005) 진입 복구 보장 */}
          <button
            type="button"
            data-testid="middleware-offline-admin-zone"
            onClick={() => handleHiddenTap(handleSecretTrigger)}
            aria-label="Admin Unlock Zone"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '120px',
              height: '120px',
              opacity: 0,
              zIndex: 99999,
              cursor: 'default',
              border: 'none',
              background: 'transparent',
            }}
          />
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '36px',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              padding: '48px 44px',
              maxWidth: '640px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 32px 80px rgba(15, 36, 29, 0.28)',
              color: 'var(--kiosk-ink, #0F241D)',
            }}
          >
            <div style={{ width: '76px', height: '76px', borderRadius: '50%', background: 'var(--kiosk-amber-bg, #FAF0E4)', border: '1px solid var(--kiosk-accent-border, #DEC08F)', color: 'var(--kiosk-amber, #B4691E)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 18px' }}>
              <ShieldAlert size={40} strokeWidth={2.2} />
            </div>
            <h2 style={{ fontSize: '30px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '14px', letterSpacing: '-0.6px' }}>
              타석 장비 미들웨어 점검 중
            </h2>
            <p style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 600, lineHeight: '1.6', marginBottom: '32px' }}>
              현재 센서 기기 제어 서버(미들웨어) 점검 및 통신 확인 중입니다.<br />
              안전한 영업을 위해 키오스크 배정이 일시 차단되었습니다.<br />
              <strong style={{ color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800 }}>안내 데스크 직원에게 문의해 주세요.</strong>
            </p>
            <div style={{ display: 'flex', gap: '16px', justifyContent: 'center' }}>
              <button
                type="button"
                onClick={async () => {
                  if (middlewareStaffCallInFlightRef.current) return;
                  middlewareStaffCallInFlightRef.current = true;
                  api.writeKioskLog('STAFF_CALL', '미들웨어 점검 장애 화면에서 직원을 호출함');
                  try {
                    const res = await api.triggerStaffCall({
                      store_cd: settings.storeCode,
                      device_id: settings.deviceId || 'DEFAULT',
                      kiosk_label: settings.deviceName || '키오스크',
                      reason_code: 'BAY_ERROR',
                    });
                    showToast(res.message || '담당 직원에게 호출을 전달했습니다. 잠시만 기다려 주세요.', true);
                  } catch (err: unknown) {
                    const errStatus =
                      err && typeof err === 'object' && 'status' in err
                        ? Number((err as { status?: unknown }).status)
                        : 0;
                    const errMsg =
                      err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
                        ? (err as { message: string }).message
                        : '';
                    if (errStatus === 429 && errMsg) {
                      showToast(sanitizeKioskStaffCallErrorText(err, lang), false);
                    } else {
                      showToast('안내 데스크로 직원 호출 알림이 전송되었습니다.', true);
                    }
                  } finally {
                    middlewareStaffCallInFlightRef.current = false;
                  }
                }}
                style={{
                  height: '64px',
                  padding: '0 44px',
                  borderRadius: '999px',
                  backgroundColor: 'var(--kiosk-primary, #143B2E)',
                  color: 'var(--kiosk-surface-soft, #FAF8F2)',
                  fontWeight: 900,
                  fontSize: '19px',
                  border: 'none',
                  cursor: 'pointer',
                  boxShadow: '0 10px 24px rgba(15, 36, 29, 0.22)',
                }}
              >
                직원 호출
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 🕒 배정·예약 블러 모달 활성 시 우측 상단 현재 시각 고정 플로팅 (zIndex 10020: 전역 알림/장애 아래) */}
      {showModalOverlayClock && (
        <div
          data-testid="modal-overlay-live-clock"
          style={{
            position: 'fixed',
            top: '18px',
            right: '36px',
            zIndex: 10020,
            pointerEvents: 'none',
          }}
        >
          <KioskLiveClock lang={lang} variant="dark" size="lg" />
        </div>
      )}

      {/* 🟢 타석 배정 완료 안내 팝업 (5초 자동 카운트다운 & 닫기 ➔ 기존 타석 선택 화면 제자리에서 5초 활성화 확인) */}
      {completedAllocationInfo && (
        <AllocationCompleteModal
          {...completedAllocationInfo}
          pauseCountdown={Boolean(hwFailAlert)}
          lang={lang}
          onClose={() => {
            // 🔒 [3차 방어막] 배정 완료 모달이 닫히면 (외부 클릭 등 강제 종료 시도 포함) 즉시 키오스크 세션 완전 파기 (Race Condition 차단)
            if (feedbackTimerRef.current) {
              clearInterval(feedbackTimerRef.current);
              feedbackTimerRef.current = null;
            }
            setCompletedAllocationInfo(null);
            setFeedbackCountdown(null);
            setJustAllocatedBayNo(null);
            handleLogoutToHome();
          }}
        />
      )}

      {/* 🟢 회원권/라카/상품 구매 완료 안내 팝업 (10초 자동 카운트다운 & 닫기 시 메인 복귀) */}
      {completedPurchaseInfo && (
        <PurchaseCompleteModal
          purchaseInfo={completedPurchaseInfo}
          lang={lang}
          onAllocateNow={
            storeOperationMode !== 'BALL_DISPENSER' &&
            canAllocatePracticeBayImmediately(
              completedPurchaseInfo,
              TimeMaster.getKstYmd(TimeMaster.getSyncedDate())
            )
              ? async () => {
                  if (isPostPurchaseAllocatingRef.current) return;
                  isPostPurchaseAllocatingRef.current = true;
                  const reqAuthGen = authSessionGenRef.current;
                  const targetMemberNo = completedPurchaseInfo.memberNo!;
                  const purchasedItemNum =
                    completedPurchaseInfo.itemId !== undefined && completedPurchaseInfo.itemId !== null
                      ? Number(completedPurchaseInfo.itemId)
                      : NaN;
                  setCompletedPurchaseInfo(null);
                  setSelectedProduct(null);
                  setSelectedLockerNo(null);
                  setSelectedLockerDisplayNo(null);
                  try {
                    const refreshedMember = await api.getMember(targetMemberNo);
                    // 🛡️ [H-02 & H-07 FIX] 비동기 회원 재조회 중 세션 종료/타 메뉴 전환 시 이전 회원 세션 강제 주입·화면 납치 차단
                    if (
                      authSessionGenRef.current !== reqAuthGen ||
                      stepRef.current !== 'MAIN_DASHBOARD'
                    ) {
                      return;
                    }
                    if (refreshedMember) {
                      setAuthMember(refreshedMember);
                      setPreservedAuthSession(true);
                      if (
                        Number.isFinite(purchasedItemNum) &&
                        refreshedMember.assets?.some(
                          a => Number(a.member_item_id) === purchasedItemNum && a.is_assignable !== false
                        )
                      ) {
                        setSelectedAssetId(purchasedItemNum);
                      } else {
                        setSelectedAssetId(null);
                      }
                    }
                    setPurpose('ALLOCATE_MEMBERSHIP');
                    setStep('PRACTICE_SELECT');
                  } catch (err) {
                    if (
                      authSessionGenRef.current !== reqAuthGen ||
                      stepRef.current !== 'MAIN_DASHBOARD'
                    ) {
                      return;
                    }
                    console.warn('Failed to refresh member after purchase:', err);
                    setPurpose('ALLOCATE_MEMBERSHIP');
                    setStep('PRACTICE_SELECT');
                  } finally {
                    isPostPurchaseAllocatingRef.current = false;
                  }
                }
              : undefined
          }
          onClose={() => {
            setCompletedPurchaseInfo(null);
            handleLogoutToHome();
          }}
        />
      )}

      {/* 📢 신규 커스텀 메뉴 서비스 안내 팝업 모달 */}
      {customMenuNotice && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(0, 0, 0, 0.58)', backdropFilter: 'blur(6px)',
          WebkitBackdropFilter: 'blur(6px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px'
        }}>
          <div style={{
            background: '#FFFFFF', borderRadius: '36px', padding: '44px 40px', maxWidth: '540px', width: '100%',
            textAlign: 'center', boxShadow: '0 32px 80px rgba(15, 36, 29, 0.28)',
            border: '1px solid var(--kiosk-border, #DDD8CA)'
          }}>
            <div style={{ width: '72px', height: '72px', borderRadius: '50%', background: '#F3ECE0', border: '1px solid var(--kiosk-accent-border, #DEC08F)', color: '#8A6B38', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 18px' }}>
              <Clock size={34} strokeWidth={2.2} />
            </div>
            <h3 style={{ fontSize: '28px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '16px', letterSpacing: '-0.6px' }}>
              {customMenuNotice.title}
            </h3>
            <p style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', lineHeight: 1.6, marginBottom: '32px', fontWeight: 600 }}>
              {customMenuNotice.desc}
            </p>
            <button
              type="button"
              onClick={() => setCustomMenuNotice(null)}
              style={{
                width: '100%', height: '64px', borderRadius: '999px', background: 'var(--kiosk-primary, #143B2E)', color: 'var(--kiosk-surface-soft, #FAF8F2)',
                fontSize: '19px', fontWeight: 800, border: 'none', cursor: 'pointer', boxShadow: '0 10px 24px rgba(15, 36, 29, 0.22)'
              }}
            >
              확인 및 닫기
            </button>
          </div>
        </div>
      )}

      {/* ⏰ 영업 마감시간 임박 단축 배정 승낙 모달 (SSOT) */}
      {closingPromptModal && closingPromptModal.isVisible && (
        <div
          data-testid="closing-prompt-modal"
          style={{
            position: 'fixed', inset: 0, zIndex: 100000,
            background: 'rgba(0, 0, 0, 0.58)', backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px'
          }}
        >
          <div style={{
            background: '#FFFFFF', borderRadius: '36px', padding: '44px 40px', maxWidth: '560px', width: '100%',
            textAlign: 'center', boxShadow: '0 32px 80px rgba(15, 36, 29, 0.28)',
            border: '1px solid var(--kiosk-border, #DDD8CA)'
          }}>
            <div style={{
              width: '76px', height: '76px', borderRadius: '50%', background: 'var(--kiosk-amber-bg, #FAF0E4)',
              color: 'var(--kiosk-amber, #B4691E)', display: 'flex', alignItems: 'center', justifyContent: 'center',
              margin: '0 auto 20px', border: '1px solid var(--kiosk-accent-border, #DEC08F)'
            }}>
              <Clock style={{ width: '36px', height: '36px' }} />
            </div>
            <h3 style={{ fontSize: '28px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '14px', letterSpacing: '-0.6px' }}>
              {closingPromptModal.title || (closingPromptModal.reason === 'NEXT_RESERVATION_LIMIT' ? '다음 예약 이용시간 안내' : '영업 마감 이용시간 안내')}
            </h3>
            <p style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', lineHeight: 1.6, marginBottom: '20px', fontWeight: 600, whiteSpace: 'pre-line' }}>
              {closingPromptModal.message || `영업 마감시각(${closingPromptModal.closeTime})까지 이용 가능한 시간은 [${closingPromptModal.maxMin}분]입니다.\n\n${closingPromptModal.maxMin}분으로 단축하여 배정을 진행하시겠습니까?`}
            </p>
            {closingPromptModal.noticeText && (
              <div style={{
                padding: '14px 18px', background: 'var(--kiosk-canvas, #F5F3EC)', borderRadius: '16px',
                marginBottom: '28px', fontSize: '14px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700,
                border: '1px solid var(--kiosk-border, #DDD8CA)', textAlign: 'center'
              }}>
                {closingPromptModal.noticeText}
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
              <button
                type="button"
                onClick={closingPromptModal.onCancel}
                style={{
                  height: '62px', borderRadius: '999px', background: 'var(--kiosk-canvas, #F5F3EC)', color: 'var(--kiosk-ink, #0F241D)',
                  fontSize: '18px', fontWeight: 800, border: '1px solid var(--kiosk-border-strong, #CCC6B6)', cursor: 'pointer'
                }}
              >
                {closingPromptModal.reason === 'NEXT_RESERVATION_LIMIT' ? '취소 (다른 타석 선택)' : '취소'}
              </button>
              <button
                type="button"
                onClick={closingPromptModal.onConfirm}
                style={{
                  height: '62px', borderRadius: '999px', background: 'var(--kiosk-primary, #143B2E)', color: 'var(--kiosk-surface-soft, #FAF8F2)',
                  fontSize: '18px', fontWeight: 900, border: 'none', cursor: 'pointer',
                  boxShadow: '0 10px 24px rgba(15, 36, 29, 0.22)'
                }}
              >
                {closingPromptModal.maxMin}분으로 배정 진행
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ⏳ 무조작 초기화 10초 전 사전 카운트다운 알림창 (화면 어디든 터치 시 즉시 연장) */}
      {inactivityCountdown !== null && step !== 'INTRO' && (
        <div
          data-testid="inactivity-warning-modal"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 100050,
            background: 'rgba(0, 0, 0, 0.55)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            cursor: 'pointer'
          }}
          onTouchStart={stopInactivityEventPropagation}
          onPointerDown={stopInactivityEventPropagation}
          onMouseDown={stopInactivityEventPropagation}
          onClick={handleDismissInactivityWarning}
        >
          <div
            style={{
              background: '#FFFFFF',
              borderRadius: '36px',
              padding: '44px 40px',
              maxWidth: '480px',
              width: '100%',
              textAlign: 'center',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              boxShadow: '0 32px 80px rgba(15, 36, 29, 0.28)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '18px'
            }}
          >
            <div
              style={{
                width: '84px',
                height: '84px',
                borderRadius: '50%',
                background: 'var(--kiosk-amber-bg, #FAF0E4)',
                border: '2px solid var(--kiosk-accent-border, #DEC08F)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '36px',
                fontWeight: 950,
                color: 'var(--kiosk-amber-ink, #9A5412)',
                letterSpacing: '-1px',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {inactivityCountdown}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <h3 style={{ fontSize: '26px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.6px' }}>
                {lang === 'KO' ? `${inactivityCountdown}초 후 처음 화면으로 돌아갑니다` : `Returning to home in ${inactivityCountdown}s`}
              </h3>
              <p style={{ fontSize: '16px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 600, margin: 0, lineHeight: 1.5 }}>
                {lang === 'KO'
                  ? '계속 이용하시려면 화면을 터치해 주세요.'
                  : 'Touch anywhere on the screen to continue.'}
              </p>
            </div>
            <button
              type="button"
              data-testid="inactivity-continue-btn"
              onTouchStart={stopInactivityEventPropagation}
              onPointerDown={stopInactivityEventPropagation}
              onMouseDown={stopInactivityEventPropagation}
              onClick={handleDismissInactivityWarning}
              style={{
                width: '100%',
                height: '64px',
                marginTop: '6px',
                borderRadius: '999px',
                background: 'var(--kiosk-primary, #143B2E)',
                color: 'var(--kiosk-surface-soft, #FAF8F2)',
                fontSize: '19px',
                fontWeight: 800,
                border: 'none',
                cursor: 'pointer',
                boxShadow: '0 10px 24px rgba(15, 36, 29, 0.22)'
              }}
            >
              {lang === 'KO' ? '계속 이용하기' : 'Continue Session'}
            </button>
          </div>
        </div>
      )}

      {showDispenserFlow && (
        <Suspense fallback={null}>
          <DispenserFlowModal
            faceTerminalEnabled={effectiveFaceTerminalEnabled}
            dispenserLocationLabel={storeDispenserLocationLabel}
            isTestStoreMode={storeMonitoringMode === 'TEST'}
            requireConfirmModal={tapPolicy.requireAuthConfirmModal}
            autoSubmitPhone8={tapPolicy.autoSubmitPhone8}
            autoSubmitPhoneDelayMs={tapPolicy.autoSubmitPhoneDelayMs}
            enabledAuthModes={resolveEnabledAuthModesForPurpose(
              settings.authMethods,
              effectiveFaceTerminalEnabled,
              'ALLOCATE_MEMBERSHIP'
            )}
            defaultAuthMode={settings.defaultAuthMode}
            storeOpenTime={storeOpenTime}
            storeCloseTime={storeCloseTime}
            isStore24h={isStore24h}
            isForegroundBlocked={
              isSettingsOpen ||
              isAdminPinOpen ||
              errorModal.isVisible ||
              Boolean(errorMasterCard) ||
              inactivityCountdown !== null ||
              settings.isMaintenanceMode ||
              !isKioskActive ||
              isNetworkOffline ||
              paymentRetryStatus.active ||
              isParkingPopupOpen ||
              Boolean(closingPromptModal?.isVisible) ||
              Boolean(hwFailAlert)
            }
            onVanBusyChange={setVanBusyState}
            onExecuteAutoReversal={executeAutoReversal}
            onClose={() => {
              setHasUnreversedChargeLock(false);
              setVanBusyState(false);
              setShowDispenserFlow(false);
            }}
          />
        </Suspense>
      )}

      {/* 🟢 하단 전역 내비게이션 바 (처음으로 / 이전) + 독립 원형 직원호출 플로팅 버튼 */}
      {(() => {
        const isBottomBarHidden =
          isVanBusy ||
          isMemberRegisterLoading ||
          isSelfServiceSubmitting ||
          isCheckinSubmitting ||
          paymentRetryStatus.active ||
          Boolean(closingPromptModal?.isVisible) ||
          Boolean(hwFailAlert) ||
          Boolean(completedAllocationInfo) ||
          Boolean(errorMasterCard) ||
          (isMiddlewareOffline && storeOperationMode !== 'BALL_DISPENSER');
        const isBottomBarVisible = step !== 'INTRO' && step !== 'MAIN_DASHBOARD' && !isBottomBarHidden;
        const isStaffCallFabVisible =
          Boolean(staffCallAvailability?.enabled) &&
          settings.staffCallButtonOverride !== 'FORCE_HIDE' &&
          staffCallAvailability?.staff_call_button_override !== 'FORCE_HIDE' &&
          step !== 'INTRO' &&
          step !== 'PAYMENT' &&
          step !== 'FACE_SELF_ENROLL' &&
          step !== 'ASSET_SELECT' &&
          !(step === 'PRODUCT_SHOP' && purpose === 'ALLOCATE_DAILY') &&
          !showCompanionModal &&
          feedbackCountdown === null &&
          !isVanBusy &&
          !isSettingsOpen &&
          !isAdminPinOpen &&
          !isParkingPopupOpen &&
          !settings.isMaintenanceMode &&
          isKioskActive &&
          !(isMiddlewareOffline && storeOperationMode !== 'BALL_DISPENSER') &&
          !isNetworkOffline &&
          !completedAllocationInfo &&
          !completedPurchaseInfo &&
          !customMenuNotice &&
          inactivityCountdown === null &&
          !errorMasterCard &&
          !closingPromptModal?.isVisible &&
          !hwFailAlert &&
          !showDispenserFlow &&
          !errorModal.isVisible;

        return (
          <>
            <KioskBottomBar
              lang={lang}
              step={step}
              hidden={isBottomBarHidden}
              onGoHome={handleGoHome}
              onGoBack={handleGoBack}
            />
            <KioskStaffCallFab
              lang={lang}
              storeCode={settings.storeCode}
              deviceId={settings.deviceId || 'DEFAULT'}
              kioskLabel={settings.deviceName || '키오스크'}
              visible={isStaffCallFabVisible}
              isBottomBarVisible={isBottomBarVisible}
              isMainDashboard={step === 'MAIN_DASHBOARD'}
              cooldownSec={staffCallAvailability?.cooldown_sec ?? 60}
              liveUpdate={staffCallLiveUpdate}
            />
          </>
        );
      })()}
    </div>
  );
}
