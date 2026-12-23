import type { KioskIntroScreenMode, KioskSettings } from '../stores/kioskSettings';

export interface KioskTapReductionPolicyOptions {
  isDemoEnv?: boolean;
  isBarrierFreeActive?: boolean;
  isGroupAllocation?: boolean;
  isDispenserMode?: boolean;
  isPar3Mode?: boolean;
  faceTerminalEnabled?: boolean;
}

export interface KioskTapReductionPolicy {
  /** 유효 대기화면 모드: BANNER(원본 광고 대기화면, 기본) | SKIP(대기화면 생략·메인 상시) */
  introScreenMode: KioskIntroScreenMode;
  /** 안면인식 단말기 고객 접근 시 대기화면(BANNER) 자동 해제(Auto-Wake) 활성화 여부 */
  faceApproachAutoWake: boolean;
  /** 회원 인증 성공 후 "OOO 회원님, 본인이 맞으신가요?" 2차 팝업 필수 여부 (Fail-Closed) */
  requireAuthConfirmModal: boolean;
  /** 보유 이용권이 유효 1건(비단축)일 때 진입 즉시 자동 선선택 여부 */
  autoSelectSingleAsset: boolean;
  /** 전화번호 뒷 8자리 입력 완료 시 자동 회원 조회 활성화 여부 */
  autoSubmitPhone8: boolean;
  /** 전화번호 8자리 자동 조회 디바운스 지연(ms) — 오타 [DEL] 수정 여유 확보 */
  autoSubmitPhoneDelayMs: number;
}

export const PHONE_AUTO_SUBMIT_DELAY_MS = 400;

/**
 * [SSOT] 키오스크 UX 터치 단계 축소 중앙 정책 해석기
 * - 대기화면 기본값은 광고 비즈니스 보존을 위해 원본 BANNER를 유지하며, 안면 단말기 연동 매장은
 *   접근 감지 시 자동 메인 진입(faceApproachAutoWake)으로 첫 터치 1회를 절감한다.
 * - 회원권/일일권 선택 분기창(showDecisionModal)은 비회원 일일권 배정 진입을 위한 필수 화면이므로
 *   옵션화·생략 없이 모든 타석 선택에서 항상 표시한다.
 * - 데모 환경(isDemoEnv): 쇼룸 인트로 보호 및 자동 안면인증 오작동 방지를 위해 BANNER /
 *   faceApproachAutoWake=false / autoSubmitPhone8=false는 유지하되, 본인확인 2차 팝업(requireAuthConfirmModal)은
 *   실매장과 동일하게 일반 단일 퍼널에서 생략하고 민감 퍼널(동반자·파3·배리어프리)에서만 유지한다.
 * - 배리어프리 모드(KS X 9211): 시각/고령/촉각 키패드 사용자 제어권 보장을 위해 자동화 전환을 일괄 해제한다.
 * - 다중 타석(동반자)·파3(평문 번호 슬롯)는 Fail-Closed로 2차 본인확인 팝업을 유지한다.
 * - 볼배급기형(BALL_DISPENSER) 매장도 키오스크 입실 배정 단계에서는 차감이 0건(used_count=0, 실제 배출은 1·2층 배급기
 *   본인 안면인증 시에만 차감)이고 상품구매·라카연장은 후속 화면에 [회원 변경] 버튼이 있으므로 2차 팝업을 생략한다.
 *   (단, 중복 후보·배리어프리는 별도 안전 가드로 확인 팝업을 자동 유지)
 */
export function resolveKioskTapReductionPolicy(
  settings: Pick<KioskSettings, 'introScreenMode' | 'faceApproachAutoWake'> | null | undefined,
  options: KioskTapReductionPolicyOptions = {}
): KioskTapReductionPolicy {
  const isDemoEnv = Boolean(options.isDemoEnv);
  const isBarrierFreeActive = Boolean(options.isBarrierFreeActive);
  const isSensitiveDirectFlow = Boolean(
    options.isGroupAllocation || options.isPar3Mode
  );

  const configuredIntro: KioskIntroScreenMode =
    settings?.introScreenMode === 'SKIP' ? 'SKIP' : 'BANNER';

  const configuredAutoWake = settings?.faceApproachAutoWake !== false;

  if (isDemoEnv) {
    return {
      introScreenMode: 'BANNER',
      faceApproachAutoWake: false,
      requireAuthConfirmModal: isBarrierFreeActive || isSensitiveDirectFlow,
      autoSelectSingleAsset: true,
      autoSubmitPhone8: false,
      autoSubmitPhoneDelayMs: PHONE_AUTO_SUBMIT_DELAY_MS,
    };
  }

  if (isBarrierFreeActive) {
    return {
      introScreenMode: configuredIntro,
      faceApproachAutoWake: false,
      requireAuthConfirmModal: true,
      autoSelectSingleAsset: false,
      autoSubmitPhone8: false,
      autoSubmitPhoneDelayMs: PHONE_AUTO_SUBMIT_DELAY_MS,
    };
  }

  return {
    introScreenMode: configuredIntro,
    faceApproachAutoWake:
      configuredIntro === 'BANNER' &&
      Boolean(options.faceTerminalEnabled) &&
      configuredAutoWake,
    requireAuthConfirmModal: isSensitiveDirectFlow,
    autoSelectSingleAsset: true,
    autoSubmitPhone8: true,
    autoSubmitPhoneDelayMs: PHONE_AUTO_SUBMIT_DELAY_MS,
  };
}

/**
 * [SSOT] 키오스크 메인 화면 미등록 회원 1회 한정 셀프 안면등록 버튼 노출 판정기
 * - 매장/기기 설정(faceSelfEnrollEnabled, 기본값 OFF)이 명시적으로 true이고,
 * - 안면인식 기능이 활성화되어 있으며,
 * - 실매장에서는 키오스크 전용 활성 단말기(role=KIOSK 등)가 실제 연동된 경우에만 노출한다.
 */
export function resolveKioskFaceSelfEnrollAvailable(params: {
  faceSelfEnrollEnabled?: boolean;
  effectiveFaceTerminalEnabled?: boolean;
  hasKioskFaceTerminal?: boolean;
  hasKioskWebcamAi?: boolean;
  isDemoRuntime?: boolean;
}): boolean {
  return (
    params.faceSelfEnrollEnabled === true &&
    params.effectiveFaceTerminalEnabled === true &&
    (Boolean(params.isDemoRuntime) ||
      params.hasKioskFaceTerminal === true ||
      params.hasKioskWebcamAi === true)
  );
}

export interface KioskApproachWakePayload {
  type?: unknown;
  event_type?: unknown;
  role?: unknown;
  device_ip?: unknown;
  detected_type?: unknown;
}

export interface KioskApproachWakeGateState {
  step: string;
  faceApproachAutoWake: boolean;
  faceTerminalEnabled: boolean;
  isDemoRuntime: boolean;
  isNetworkOffline: boolean;
  isMaintenanceMode: boolean;
  isKioskActive: boolean;
  isStoreClosed: boolean;
  isSettingsOpen: boolean;
  isAdminPinOpen: boolean;
  boundFaceIp?: string;
}

/**
 * [SSOT] 키오스크 인증 WS(/ws/kiosk)로 수신된 `kiosk_approach_wake` 신호의 대기화면 자동 해제(Auto-Wake) 판정기
 * - POS PII 이벤트(FACE_VERIFIED 등)는 원천 무시하고 `kiosk_approach_wake`만 수락한다.
 * - 다중 키오스크 호기 격리(boundFaceIp 일치) 및 오프라인/점검/영업종료/설정창 오픈 상태 차단을 단일 규칙으로 강제한다.
 */
export function shouldTriggerKioskApproachWake(
  payload: KioskApproachWakePayload | null | undefined,
  gate: KioskApproachWakeGateState
): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const isWakeEvent =
    payload.type === 'kiosk_approach_wake' ||
    payload.event_type === 'KIOSK_APPROACH_WAKE';
  if (!isWakeEvent) return false;

  if (
    gate.step !== 'INTRO' ||
    !gate.faceApproachAutoWake ||
    !gate.faceTerminalEnabled ||
    gate.isDemoRuntime ||
    gate.isNetworkOffline ||
    gate.isMaintenanceMode ||
    !gate.isKioskActive ||
    gate.isStoreClosed ||
    gate.isSettingsOpen ||
    gate.isAdminPinOpen
  ) {
    return false;
  }

  const boundFaceIp = String(gate.boundFaceIp || '').trim();
  const incomingIp = String(payload.device_ip || '').trim();
  const role = String(payload.role || '').trim().toUpperCase();

  if (boundFaceIp && incomingIp && boundFaceIp !== incomingIp) {
    return false;
  }
  if (!boundFaceIp && role && role !== 'KIOSK') {
    return false;
  }
  return true;
}

export interface KioskWalkinFaceSignal {
  memberNo: string;
  deviceIp?: string;
  role?: string;
  serialNo?: number;
  receivedAtMs: number;
}

export const KIOSK_AUTO_FACE_GLOBAL_SUPPRESS_MS = 15_000;
export const KIOSK_AUTO_FACE_SAME_MEMBER_SUPPRESS_MS = 30_000;

export interface KioskWalkinAutoFaceGateState {
  enabled: boolean;
  hasAuthenticatedMember: boolean;
  isAuthModalOpen: boolean;
  isBusy: boolean;
  hasIssuedTickets: boolean;
  boundFaceIp?: string;
  mountedAtMs: number;
  lastConsumedSerialNo: number;
  suppressedUntilMs: number;
  dismissedMemberNo?: string | null;
  dismissedMemberUntilMs?: number;
  nowMs?: number;
}

/**
 * [SSOT] 파3 줄서기 발권(ShortgameWalkinKiosk) 무터치 자동 안면인식 수락 판정기
 * - 별도 0.12s 롱폴링 없이 기존 백엔드 워처(/ws/kiosk `kiosk_face_detected`) Push를 재활용한다.
 * - 직전 이용자·통행자 오인식을 차단하기 위해 ① 화면 진입 이후(receivedAtMs >= mountedAtMs) 신규 이벤트만 수락,
 *   ② 다중 키오스크 IP(boundFaceIp) 일치 검증, ③ 이미 인증/결제/발권 중 덮어쓰기 차단,
 *   ④ [비회원 전환] 직후 15초 전역·30초 동일회원 재인식 억제 쿨다운을 강제한다.
 */
export function shouldAcceptKioskWalkinAutoFace(
  signal: KioskWalkinFaceSignal | null | undefined,
  gate: KioskWalkinAutoFaceGateState
): boolean {
  if (!signal || typeof signal !== 'object') return false;
  const memberNo = String(signal.memberNo || '').trim();
  if (!memberNo) return false;

  if (
    !gate.enabled ||
    gate.hasAuthenticatedMember ||
    gate.isAuthModalOpen ||
    gate.isBusy ||
    gate.hasIssuedTickets
  ) {
    return false;
  }

  const boundFaceIp = String(gate.boundFaceIp || '').trim();
  const incomingIp = String(signal.deviceIp || '').trim();
  const role = String(signal.role || '').trim().toUpperCase();
  if (boundFaceIp && incomingIp && boundFaceIp !== incomingIp) {
    return false;
  }
  if (!boundFaceIp && role && role !== 'KIOSK') {
    return false;
  }

  if (Number(signal.receivedAtMs || 0) < Number(gate.mountedAtMs || 0)) {
    return false;
  }

  const serialNo = Number(signal.serialNo || 0);
  if (serialNo > 0 && serialNo === Number(gate.lastConsumedSerialNo || 0)) {
    return false;
  }

  const nowMs = typeof gate.nowMs === 'number' ? gate.nowMs : Date.now();
  if (nowMs < Number(gate.suppressedUntilMs || 0)) {
    return false;
  }
  if (
    gate.dismissedMemberNo &&
    String(gate.dismissedMemberNo).trim() === memberNo &&
    nowMs < Number(gate.dismissedMemberUntilMs || 0)
  ) {
    return false;
  }

  return true;
}

export interface KioskProductShopAutoFaceGateState {
  step: string;
  purpose: string | null | undefined;
  enabled: boolean;
  hasAuthenticatedMember: boolean;
  isForegroundBlocked: boolean;
  isStoreClosed: boolean;
  isInFlight: boolean;
  boundFaceIp?: string;
  enteredShopAtMs: number;
  lastConsumedSerialNo: number;
  suppressedUntilMs: number;
  dismissedMemberNo?: string | null;
  dismissedMemberUntilMs?: number;
  nowMs?: number;
}

/**
 * [SSOT] 상품 매대(PRODUCT_SHOP: 일일 타석권 배정·회원권/상품 구매) 무터치 자동 안면인식 수락 판정기
 * - 파3 줄서기 발권과 동일하게 기존 백엔드 워처(/ws/kiosk `kiosk_face_detected`) Push를 재활용한다.
 * - 최초 1인 인증 후 덮어쓰기 차단, 영업종료/상위 모달 차단, 진입 이전 stale 신호 차단,
 *   [비회원으로 전환] 직후 15초 전역·30초 동일회원 재인식 억제 쿨다운을 강제한다.
 */
export function shouldAcceptKioskProductShopAutoFace(
  signal: KioskWalkinFaceSignal | null | undefined,
  gate: KioskProductShopAutoFaceGateState
): boolean {
  if (gate.step !== 'PRODUCT_SHOP') return false;
  if (gate.purpose !== 'ALLOCATE_DAILY' && gate.purpose !== 'PURCHASE_PRODUCT') {
    return false;
  }
  return shouldAcceptKioskWalkinAutoFace(signal, {
    enabled: gate.enabled && !gate.isStoreClosed,
    hasAuthenticatedMember: gate.hasAuthenticatedMember,
    isAuthModalOpen: false,
    isBusy: Boolean(gate.isForegroundBlocked || gate.isInFlight),
    hasIssuedTickets: false,
    boundFaceIp: gate.boundFaceIp,
    mountedAtMs: gate.enteredShopAtMs,
    lastConsumedSerialNo: gate.lastConsumedSerialNo,
    suppressedUntilMs: gate.suppressedUntilMs,
    dismissedMemberNo: gate.dismissedMemberNo,
    dismissedMemberUntilMs: gate.dismissedMemberUntilMs,
    nowMs: gate.nowMs,
  });
}

export interface PaymentPreflightResult {
  ready?: boolean;
  message?: string;
}

export interface PaymentTerminalRouteResult {
  error?: unknown;
  status?: number;
  message?: string;
  terminal_id?: string;
  van_provider?: string;
  vcat_port?: number | string;
}

export type GuardedPaymentPreflightOutcome =
  | { status: 'STALE' }
  | { status: 'BLOCKED'; errorMessage: string }
  | { status: 'PROCEED'; route: PaymentTerminalRouteResult | null };

/**
 * [SSOT] 결제 VAN 기동 직전 프리플라이트 & TID 라우팅 세대 가드 실행기
 * - 비동기 await 완료/예외(catch) 직후마다 isCurrent()를 검증하여 언마운트·취소·재시도로 무효화된 구세대 코루틴의
 *   좀비 VAN 기동 및 신세대 isPayRequested 뮤텍스 파괴를 원천 차단한다.
 */
export async function runGuardedPaymentPreflightAndRoute(params: {
  isCurrent: () => boolean;
  isSubMerchant: boolean;
  verifyBackendReady?: () => Promise<PaymentPreflightResult | null | undefined>;
  resolveTerminalRoute?: () => Promise<PaymentTerminalRouteResult | null | undefined>;
}): Promise<GuardedPaymentPreflightOutcome> {
  const { isCurrent, isSubMerchant, verifyBackendReady, resolveTerminalRoute } = params;

  if (typeof verifyBackendReady === 'function') {
    try {
      const preflight = await verifyBackendReady();
      if (!isCurrent()) {
        return { status: 'STALE' };
      }
      if (preflight && preflight.ready === false) {
        return {
          status: 'BLOCKED',
          errorMessage:
            preflight.message ||
            '현재 매장 서버와 통신이 원활하지 않아 결제를 시작할 수 없습니다. 잠시 후 다시 시도해 주세요.',
        };
      }
    } catch {
      // Pre-flight exception ignored if non-fatal, but must still honor cancellation/unmount
    }
    if (!isCurrent()) {
      return { status: 'STALE' };
    }
  }

  let resolvedRoute: PaymentTerminalRouteResult | null = null;
  if (typeof resolveTerminalRoute === 'function') {
    try {
      const route = await resolveTerminalRoute();
      if (!isCurrent()) {
        return { status: 'STALE' };
      }
      if (!route || route.error || route.status === 422 || (isSubMerchant && !route.terminal_id)) {
        return {
          status: 'BLOCKED',
          errorMessage:
            route?.message ||
            '소속 프로/서브 가맹점 전용 단말기(TID) 라우팅 정보가 설정되지 않았습니다.',
        };
      }
      resolvedRoute = route;
    } catch (routeErr: unknown) {
      if (!isCurrent()) {
        return { status: 'STALE' };
      }
      const errObj = routeErr as { message?: string; response?: { data?: { detail?: string } } } | null;
      return {
        status: 'BLOCKED',
        errorMessage:
          errObj?.response?.data?.detail ||
          errObj?.message ||
          '가맹점 단말기(TID) 라우팅 검증에 실패하여 결제가 차단되었습니다.',
      };
    }
  } else if (isSubMerchant) {
    return {
      status: 'BLOCKED',
      errorMessage: '소속 프로/서브 가맹점 전용 단말기(TID) 라우팅을 확인할 수 없어 결제가 차단되었습니다.',
    };
  }

  if (!isCurrent()) {
    return { status: 'STALE' };
  }
  return { status: 'PROCEED', route: resolvedRoute };
}

export interface Phone8AutoSubmitParams {
  enabled: boolean;
  delayMs: number;
  authMode: string;
  suffix8: string;
  isSearching: boolean;
  isAuthConfirmed: boolean;
  hasDetectedMember: boolean;
  duplicateCandidatesCount: number;
  lastSubmittedRef: { current: string | null };
  canStillSubmit: () => boolean;
  onSubmit: (fullPhone: string) => void;
}

/**
 * [SSOT] 전화번호 뒷 8자리 입력 완료 시 디바운스 자동 조회 스케줄러
 * - 동일 8자리 재발화(중복후보 닫기/미등록 번호 무한 재팝업) 및 수동 버튼 클릭 경합을 lastSubmittedRef와 cleanup으로 차단한다.
 */
export function schedulePhone8AutoSubmit(
  params: Phone8AutoSubmitParams
): { timerId: ReturnType<typeof setTimeout> | null; cancel: () => void } {
  const {
    enabled,
    delayMs,
    authMode,
    suffix8,
    isSearching,
    isAuthConfirmed,
    hasDetectedMember,
    duplicateCandidatesCount,
    lastSubmittedRef,
    canStillSubmit,
    onSubmit,
  } = params;

  if (
    !enabled ||
    authMode !== 'PHONE_KEYPAD' ||
    suffix8.length !== 8 ||
    isSearching ||
    isAuthConfirmed ||
    hasDetectedMember ||
    duplicateCandidatesCount > 0 ||
    lastSubmittedRef.current === suffix8
  ) {
    return { timerId: null, cancel: () => {} };
  }

  let activeTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    activeTimer = null;
    if (!canStillSubmit() || lastSubmittedRef.current === suffix8) {
      return;
    }
    lastSubmittedRef.current = suffix8;
    onSubmit(`010${suffix8}`);
  }, Math.max(0, delayMs));

  return {
    timerId: activeTimer,
    cancel: () => {
      if (activeTimer) {
        clearTimeout(activeTimer);
        activeTimer = null;
      }
    },
  };
}
