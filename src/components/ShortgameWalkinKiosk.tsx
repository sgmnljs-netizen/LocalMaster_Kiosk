import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  CreditCard,
  Loader2,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Sparkles,
  Ticket,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  api,
  isDemoEnvironment,
  isJungwonDemoPreset,
  type KioskShortgameCatalog,
  type KioskShortgameCatalogProduct,
  type KioskShortgameConfig,
  type KioskShortgameTicket,
  type KioskStoreInfo,
  type Member,
} from '../services/api';
import { MemberAuth } from './MemberAuth';
import {
  useKioskSettings,
  resolveDefaultVanPort,
  resolveEnabledAuthModesForPurpose,
} from '../stores/kioskSettings';
import {
  shouldAcceptKioskWalkinAutoFace,
  type KioskWalkinFaceSignal,
} from '../utils/kioskFlowPolicy';
import { sanitizeVanPort, useKioskVanPayment } from '../hooks/useKioskVanPayment';
import { kioskVanClient } from '../services/van/van_client';
import { normalizeVanProvider, type CardApprovalResult } from '../services/van/van_types';
import { executeKioskAutoReversal } from '../services/van/kioskPaymentReversal';
import { PaymentOutboxManager } from '../services/paymentResilience';
import { printKioskShortgameTicketSlip, formatKioskHhMm } from '../utils/kioskSlipPrinter';
import {
  computeKioskShortgamePricing,
  evaluateKioskShortgameOperatingHours,
  resolveFreshKioskShortgameConfig,
} from '../utils/kioskShortgameUtils';
import {
  evaluateKioskGenderEligibility,
  evaluateKioskRepurchaseCooldown,
  evaluateKioskTargetGroupEligibility,
  extractKioskProductCooldownMin,
  formatKioskTargetGroupBadge,
} from '../utils/kioskPurchaseEligibility';
import { evaluateKioskProductSaleWindow } from '../utils/kioskProductSpecSummary';
import { maskDisplayName, maskHp } from '../utils/masking';
import { TimeMaster } from '../utils/timeMaster';

const AUTO_FACE_GLOBAL_SUPPRESS_MS = 15_000;
const AUTO_FACE_SAME_MEMBER_SUPPRESS_MS = 30_000;

/**
 * 숏게임 워크인 카탈로그 로드 시 선택 상품을 결정한다.
 * - Why(M-01): 비회원 상태에서 일반 상품이 자동 선택된 뒤 prefer_exclusive_products=false 단체 회원으로 인증 전환하면
 *   목록이 [전용, 일반]으로 재정렬되므로, 회원 전환 시에만 최상단(dailyProducts[0]) 전용 상품을 자동 선택한다.
 */
export function resolveShortgameWalkinSelectedProdCd<
  T extends { prod_cd: string; repurchase_cooldown_active?: boolean | null }
>(
  prevProdCd: string | null,
  dailyProducts: ReadonlyArray<T> | null | undefined,
  didMemberChange: boolean
): string | null {
  if (!dailyProducts || dailyProducts.length === 0) return null;
  if (!didMemberChange && prevProdCd) {
    const prevItem = dailyProducts.find((p) => p.prod_cd === prevProdCd);
    if (prevItem && prevItem.repurchase_cooldown_active !== true) {
      return prevProdCd;
    }
  }
  const firstAvailable = dailyProducts.find((p) => p.repurchase_cooldown_active !== true);
  return (firstAvailable ?? dailyProducts[0]).prod_cd;
}

export interface ShortgameWalkinKioskProps {
  initialConfig?: KioskShortgameConfig | null;
  authenticatedMember?: Member | null;
  faceTerminalEnabled?: boolean;
  /** false(기본·실매장): 인증 직후 [예/아니오] 팝업 없이 중앙 인증 HUD + 회원가 즉시 전환 / true(데모·배리어프리): 확인 팝업 유지 */
  requireConfirmModal?: boolean;
  autoSubmitPhone8?: boolean;
  autoSubmitPhoneDelayMs?: number;
  isBarrierFreeActive?: boolean;
  kioskFaceDetectedSignal?: KioskWalkinFaceSignal | null;
  onAuthCenterHud?: (displayName: string, subtitle: string) => void;
  onClearAuthCenterHud?: () => void;
  lang?: 'KO' | 'EN';
  onVanBusyChange?: (busy: boolean) => void;
  onSimulateDemoAutoFace?: () => void;
  onCancel: () => void;
}

const CONGESTION_BADGE: Record<string, { label: string; bg: string; color: string }> = {
  LOW: { label: '여유', bg: 'var(--kiosk-sage-bg, #E3F2EA)', color: 'var(--kiosk-primary, #143B2E)' },
  MEDIUM: { label: '보통', bg: 'var(--kiosk-amber-soft, #FAF3E8)', color: 'var(--kiosk-amber-ink, #9A5412)' },
  HIGH: { label: '혼잡', bg: '#fef2f2', color: '#b91c1c' },
};

export const ShortgameWalkinKiosk: React.FC<ShortgameWalkinKioskProps> = ({
  initialConfig = null,
  authenticatedMember = null,
  faceTerminalEnabled = true,
  requireConfirmModal = false,
  autoSubmitPhone8 = true,
  autoSubmitPhoneDelayMs = 400,
  isBarrierFreeActive = false,
  kioskFaceDetectedSignal = null,
  onAuthCenterHud,
  onClearAuthCenterHud,
  onVanBusyChange,
  onSimulateDemoAutoFace,
  onCancel,
}) => {
  const { settings } = useKioskSettings();
  const vanPayment = useKioskVanPayment();
  const isDemoRuntime = isDemoEnvironment();
  const isJungwonDemo = isJungwonDemoPreset();
  const effectiveRequireConfirmModal = isBarrierFreeActive ? true : requireConfirmModal;
  const effectiveAutoSubmitPhone8 = isDemoRuntime || isBarrierFreeActive ? false : autoSubmitPhone8;

  const [member, setMember] = useState<Member | null>(authenticatedMember);
  const [wasAutoFaceAuth, setWasAutoFaceAuth] = useState(false);
  const [autoFaceSuppressedNotice, setAutoFaceSuppressedNotice] = useState(false);
  const [forcePhoneAuthMode, setForcePhoneAuthMode] = useState(false);
  const [catalog, setCatalog] = useState<KioskShortgameCatalog | null>(null);
  const [storeInfo, setStoreInfo] = useState<KioskStoreInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const [selectedProdCd, setSelectedProdCd] = useState<string | null>(null);
  const [qty, setQty] = useState<number>(1);
  const [isIssuing, setIsIssuing] = useState(false);
  // Why: 카드 승인 후 백엔드 발권 및 자동 망취소가 모두 실패(고아 결제 DLQ 접수)했을 때
  //      재결제 버튼 재터치로 동일 주문 2차 과금이 발생하는 사고를 원천 봉쇄한다.
  const [unreversedChargeLock, setUnreversedChargeLock] = useState(false);
  const [issuedTickets, setIssuedTickets] = useState<KioskShortgameTicket[] | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [completeCountdown, setCompleteCountdown] = useState<number>(10);

  const isSubmittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const catalogSeqRef = useRef(0);
  const prevLoadedMemberNoRef = useRef<string | null | undefined>(undefined);
  const mountedAtMsRef = useRef<number>(Date.now());
  const lastConsumedFaceSerialRef = useRef<number>(0);
  const lastHandledFaceSignalAtRef = useRef<number>(0);
  const autoFaceGenRef = useRef<number>(0);
  const autoFaceInFlightRef = useRef<boolean>(false);
  const suppressAutoFaceUntilRef = useRef<number>(0);
  const dismissedFaceMemberRef = useRef<{ memberNo: string; untilMs: number } | null>(null);
  const suppressNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const memberRef = useRef<Member | null>(member);
  memberRef.current = member;
  const showAuthModalRef = useRef<boolean>(showAuthModal);
  showAuthModalRef.current = showAuthModal;
  const issuedTicketsRef = useRef<KioskShortgameTicket[] | null>(issuedTickets);
  issuedTicketsRef.current = issuedTickets;
  const isBusyRef = useRef<boolean>(false);
  isBusyRef.current = isIssuing || vanPayment.isProcessing;
  const onAuthCenterHudRef = useRef(onAuthCenterHud);
  onAuthCenterHudRef.current = onAuthCenterHud;

  // [DB-7] 서브가맹점 VAN 라우팅 변경 후 본점 기본 VAN 설정으로 100% 원복하는 가드
  const restoreDefaultVanConfig = useCallback(() => {
    const baseProvider = String(settings.providerType || 'KCP');
    const baseDefaultPort = sanitizeVanPort(resolveDefaultVanPort(baseProvider), 9099);
    kioskVanClient.setConfig({
      provider: normalizeVanProvider(baseProvider),
      providerType: baseProvider,
      vcatPort: sanitizeVanPort(settings.vcatPort, baseDefaultPort),
      terminalId: settings.terminalId,
    });
  }, [settings.providerType, settings.vcatPort, settings.terminalId]);

  const restoreDefaultVanConfigRef = useRef(restoreDefaultVanConfig);
  useEffect(() => {
    restoreDefaultVanConfigRef.current = restoreDefaultVanConfig;
  }, [restoreDefaultVanConfig]);

  useEffect(() => {
    isMountedRef.current = true;
    mountedAtMsRef.current = Date.now();
    return () => {
      isMountedRef.current = false;
      autoFaceGenRef.current += 1;
      if (suppressNoticeTimerRef.current) {
        clearTimeout(suppressNoticeTimerRef.current);
        suppressNoticeTimerRef.current = null;
      }
      kioskVanClient.cancelCurrentRequest();
      restoreDefaultVanConfigRef.current();
    };
  }, []);

  // Why: 완료 화면(issuedTickets !== null)이나 단순 카탈로그 조회(loading)까지 onVanBusyChange(true)로 묶으면
  // KioskApp.handleGoHome()의 isCriticalPaymentLocked()에 걸려 [확인 (처음으로)]·10초 자동종료·하단 [처음으로]가
  // 영구 차단(셀프 데드락)되므로, 실제 발권·VAN 결제·서멀 출력 중에만 잠금을 유지한다.
  useEffect(() => {
    const busy = isIssuing || vanPayment.isProcessing || isPrinting;
    onVanBusyChange?.(busy);
    return () => {
      onVanBusyChange?.(false);
    };
  }, [isIssuing, vanPayment.isProcessing, isPrinting, onVanBusyChange]);

  const loadCatalog = useCallback(async (memberNo?: string | null) => {
    const reqSeq = ++catalogSeqRef.current;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [cat, info] = await Promise.all([
        api.getShortgameCatalog(memberNo ?? null),
        api.getStoreInfo().catch((infoErr) => {
          console.warn('[ShortgameWalkinKiosk] getStoreInfo failed:', infoErr);
          return null;
        }),
      ]);
      // [DM-7] 이전 회원/비회원 카탈로그 응답이 최신 요청을 역전 덮어쓰지 않도록 시퀀스 가드 적용
      if (!isMountedRef.current || reqSeq !== catalogSeqRef.current) return;
      setCatalog(cat);
      if (info) setStoreInfo(info);
      if (!cat) {
        setSelectedProdCd(null);
        setErrorMsg('서버와 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.');
        return;
      }
      const normalizedMemberNo = (memberNo || '').trim() || null;
      const didMemberChange =
        prevLoadedMemberNoRef.current !== undefined &&
        prevLoadedMemberNoRef.current !== normalizedMemberNo;
      prevLoadedMemberNoRef.current = normalizedMemberNo;
      setSelectedProdCd((prev) =>
        resolveShortgameWalkinSelectedProdCd(prev, cat.daily_products, didMemberChange)
      );
    } catch (loadErr) {
      console.warn('[ShortgameWalkinKiosk] loadCatalog failed:', loadErr);
      if (isMountedRef.current && reqSeq === catalogSeqRef.current) {
        setErrorMsg('숏게임 발권 정보를 불러오는 중 오류가 발생했습니다.');
      }
    } finally {
      if (isMountedRef.current && reqSeq === catalogSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog(member?.member_no ?? null);
  }, [member?.member_no, loadCatalog]);

  const activeConfig = catalog?.config || initialConfig;
  const categoryName = activeConfig?.category_name || '숏게임';
  const crowd = activeConfig?.crowd_summary;
  const congestion = CONGESTION_BADGE[crowd?.congestion_level || 'LOW'] || CONGESTION_BADGE.LOW;
  const activeOpenStatus = evaluateKioskShortgameOperatingHours(activeConfig, TimeMaster.getSyncedDate());
  const isClosedZone = !activeOpenStatus.open;
  const isAutoFaceReady = Boolean(
    faceTerminalEnabled &&
      settings.authMethods?.FACE !== false &&
      (!isDemoRuntime || isJungwonDemo) &&
      !isBarrierFreeActive &&
      !isClosedZone
  );

  // [무터치 파3 자동 회원가] 기존 백엔드 워처(/ws/kiosk `kiosk_face_detected`) Push 수신 시
  // 별도 버튼 터치·추가 폴링 없이 즉시 회원가/보유 이용권을 적용한다.
  useEffect(() => {
    if (!kioskFaceDetectedSignal) return;
    if (kioskFaceDetectedSignal.receivedAtMs === lastHandledFaceSignalAtRef.current) return;
    if (autoFaceInFlightRef.current) return;

    let boundFaceIp = '';
    try {
      boundFaceIp =
        typeof localStorage !== 'undefined'
          ? (localStorage.getItem('face_terminal_ip') || '').trim()
          : '';
    } catch {
      boundFaceIp = '';
    }

    const accepted = shouldAcceptKioskWalkinAutoFace(kioskFaceDetectedSignal, {
      enabled: isAutoFaceReady,
      hasAuthenticatedMember: Boolean(memberRef.current),
      isAuthModalOpen: showAuthModalRef.current,
      isBusy: isBusyRef.current,
      hasIssuedTickets: issuedTicketsRef.current !== null,
      boundFaceIp,
      mountedAtMs: mountedAtMsRef.current,
      lastConsumedSerialNo: lastConsumedFaceSerialRef.current,
      suppressedUntilMs: suppressAutoFaceUntilRef.current,
      dismissedMemberNo: dismissedFaceMemberRef.current?.memberNo ?? null,
      dismissedMemberUntilMs: dismissedFaceMemberRef.current?.untilMs ?? 0,
    });
    if (!accepted) return;

    lastHandledFaceSignalAtRef.current = kioskFaceDetectedSignal.receivedAtMs;
    if ((kioskFaceDetectedSignal.serialNo || 0) > 0) {
      lastConsumedFaceSerialRef.current = Number(kioskFaceDetectedSignal.serialNo);
    }

    const reqGen = ++autoFaceGenRef.current;
    autoFaceInFlightRef.current = true;
    const targetMemberNo = kioskFaceDetectedSignal.memberNo;

    void (async () => {
      try {
        const resolved = await api.getMember(targetMemberNo);
        if (
          !isMountedRef.current ||
          autoFaceGenRef.current !== reqGen ||
          memberRef.current !== null ||
          showAuthModalRef.current ||
          isBusyRef.current ||
          issuedTicketsRef.current !== null
        ) {
          return;
        }
        if (!resolved || !resolved.member_no) return;
        const resolvedWithChannel: Member = {
          ...resolved,
          auth_channel: resolved.auth_channel || 'FACE',
        };
        setMember(resolvedWithChannel);
        setWasAutoFaceAuth(true);
        setAutoFaceSuppressedNotice(false);
        setErrorMsg(null);
        const maskedName = maskDisplayName(resolvedWithChannel.member_name, '회원');
        onAuthCenterHudRef.current?.(`${maskedName} 님`, '안면인식으로 인증되었습니다');
        void api.writeKioskLog(
          'AUTH_SUCCESS',
          `[파3 무터치 안면인증] ${maskedName} 회원 자동 적용 (${maskHp(resolvedWithChannel.hp)})`,
          resolvedWithChannel.member_no
        );
      } catch (autoErr) {
        // 휴회/정지/미존재/일시 오류는 비회원 결제 흐름을 방해하지 않고 조용히 무시
        console.warn('[ShortgameWalkinKiosk] auto-face lookup skipped:', autoErr);
      } finally {
        autoFaceInFlightRef.current = false;
      }
    })();
  }, [kioskFaceDetectedSignal, isAutoFaceReady]);

  const selectedProduct: KioskShortgameCatalogProduct | null = useMemo(() => {
    if (!catalog?.daily_products?.length) return null;
    return catalog.daily_products.find((p) => p.prod_cd === selectedProdCd) || catalog.daily_products[0];
  }, [catalog, selectedProdCd]);

  useEffect(() => {
    if (selectedProduct && extractKioskProductCooldownMin(selectedProduct) > 0 && qty > 1) {
      setQty(1);
    }
  }, [selectedProduct, qty]);

  const pricing = useMemo(() => {
    if (!selectedProduct) return null;
    return computeKioskShortgamePricing({
      salePrice: selectedProduct.sale_price,
      linkedMemberPrice: selectedProduct.linked_member_price,
      qty,
      hasActivePracticePass: Boolean(member && catalog?.has_active_practice_pass),
      memberBenefitMaxQty: catalog?.member_benefit_max_qty ?? 1,
      memberBenefitUsedToday: catalog?.member_benefit_used_today ?? 0,
    });
  }, [selectedProduct, qty, member, catalog]);

  const printAllTickets = useCallback(
    async (tickets: KioskShortgameTicket[]) => {
      if (!tickets.length) return;
      setIsPrinting(true);
      try {
        const info =
          storeInfo ||
          (await api.getStoreInfo().catch((infoErr) => {
            console.warn('[ShortgameWalkinKiosk] print getStoreInfo failed:', infoErr);
            return null;
          }));
        const resolvedStore = {
          store_name: info?.store_nm || settings.deviceName || 'GOLFOS',
          biz_no: info?.biz_no || info?.biz_reg_no || '',
          ceo_name: info?.ceo_name || info?.owner_name || '',
          tel: info?.tel || '',
          address: info?.address || '',
        };
        const tradeDt = TimeMaster.formatKstDateTime(new Date());
        for (const t of tickets) {
          await printKioskShortgameTicketSlip({
            seqDisplay: t.ticket_display || `#${String(t.ticket_no).padStart(3, '0')}`,
            shortgameLabel: t.shortgame_label || t.product_name,
            productName: t.product_name,
            categoryName: t.zone_name || categoryName,
            memberName: t.user_name || member?.member_name || '비회원',
            memberNo: t.member_no || member?.member_no || null,
            issuedAt: t.start_dt,
            expiresAt: t.expires_at_utc,
            expectedMin: t.expected_min,
            storeInfo: resolvedStore,
            tradeDt,
          });
        }
      } finally {
        if (isMountedRef.current) setIsPrinting(false);
      }
    },
    [storeInfo, settings.deviceName, categoryName, member]
  );

  const handleCompleteClose = useCallback(() => {
    onVanBusyChange?.(false);
    onClearAuthCenterHud?.();
    onCancel();
  }, [onVanBusyChange, onClearAuthCenterHud, onCancel]);

  // [DM-7] 발권 완료 시 카운트다운 초기화 + 재출력(isPrinting) 중 카운트다운 일시정지 + 순수 업데이터 내 onCancel 호출 분리
  useEffect(() => {
    if (issuedTickets) {
      setCompleteCountdown(10);
    }
  }, [issuedTickets]);

  useEffect(() => {
    if (!issuedTickets || isPrinting) return;
    if (completeCountdown <= 0) {
      handleCompleteClose();
      return;
    }
    const timer = window.setTimeout(() => {
      setCompleteCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [issuedTickets, isPrinting, completeCountdown, handleCompleteClose]);

  const handleIssueWithPass = async (memberItemId: number) => {
    if (!member || isSubmittingRef.current) return;
    const initialSgOpen = evaluateKioskShortgameOperatingHours(activeConfig, TimeMaster.getSyncedDate());
    if (!initialSgOpen.open) {
      setErrorMsg(initialSgOpen.message || `현재 ${categoryName} 운영시간이 아닙니다.`);
      return;
    }
    autoFaceGenRef.current += 1;
    isSubmittingRef.current = true;
    setIsIssuing(true);
    setErrorMsg(null);
    try {
      // Why: 화면 체류 중 관리자가 휴장(is_active=false)으로 전환한 직후 0원 발권 시도도 최신 설정 재조회로 선차단한다.
      const { config: latestSgCfg, refreshed: sgCfgRefreshed } = await resolveFreshKioskShortgameConfig(
        () => api.getShortgameConfig(),
        activeConfig
      );
      if (!isMountedRef.current) return;
      if (sgCfgRefreshed && latestSgCfg) {
        setCatalog((prev) => (prev ? { ...prev, config: latestSgCfg } : prev));
      }
      const freshSgOpen = evaluateKioskShortgameOperatingHours(latestSgCfg, TimeMaster.getSyncedDate());
      if (!freshSgOpen.open) {
        setErrorMsg(freshSgOpen.message || `현재 ${categoryName} 운영시간이 아닙니다.`);
        return;
      }
      const idemKey = `KIOSK-SG-PASS-${Date.now()}-${memberItemId}`;
      const res = await api.issueShortgameTicket(
        {
          issue_mode: 'PASS',
          member_no: member.member_no,
          member_item_id: memberItemId,
        },
        idemKey
      );
      if (!isMountedRef.current) return;
      if (res.success && res.committedWithoutBody) {
        setErrorMsg(
          res.message ||
            '이용권 발권이 완료되었습니다. 입장권이 출력되지 않으면 카운터에서 재출력을 요청해 주세요.'
        );
        return;
      }
      if (!res.success || res.tickets.length === 0) {
        setErrorMsg(res.message || '이용권 발권에 실패했습니다.');
        return;
      }
      setIssuedTickets(res.tickets);
      void printAllTickets(res.tickets);
    } catch (err) {
      console.error('[ShortgameWalkinKiosk] 이용권 발권 처리 오류:', err);
      if (isMountedRef.current) setErrorMsg('이용권 발권 처리 중 오류가 발생했습니다.');
    } finally {
      isSubmittingRef.current = false;
      if (isMountedRef.current) setIsIssuing(false);
    }
  };

  const handlePaidCheckout = async () => {
    if (!selectedProduct || !pricing || isSubmittingRef.current || unreversedChargeLock) return;
    // Why(HIGH-03): 숏게임 구역 운영시간 외(예: 05:30~21:00 외) 또는 비활성 구역은 물리 VAN 결제 진입 전에 선차단한다.
    const sgOpenCheck = evaluateKioskShortgameOperatingHours(activeConfig, TimeMaster.getSyncedDate());
    if (!sgOpenCheck.open) {
      setErrorMsg(sgOpenCheck.message || `현재 ${categoryName} 운영시간이 아닙니다.`);
      return;
    }
    // Why(P1-4 / NEW-R2-5): 유휴 키오스크 자정 경과 상태에서 물리 VAN 승인 전 판매기간·시즌 만료를 선검증해
    // 실카드 과금 후 백엔드 400 거절·망취소를 원천 차단한다.
    const saleWin = evaluateKioskProductSaleWindow(
      selectedProduct as Parameters<typeof evaluateKioskProductSaleWindow>[0],
      TimeMaster.getSyncedDate()
    );
    if (!saleWin.sellable) {
      setErrorMsg(saleWin.reason || '현재 판매 기간이 종료되었거나 이용할 수 없는 숏게임 상품입니다.');
      return;
    }
    // Why(W3-A01): 성별 전용 숏게임 상품의 물리 VAN 승인 전 성별 자격을 선검증해 사후 400 유령결제를 차단한다.
    const genderCheck = evaluateKioskGenderEligibility(selectedProduct, {
      isAuthenticated: Boolean(member),
      memberGender: member?.gender,
    });
    if (!genderCheck.allowed) {
      setErrorMsg(genderCheck.message || '선택하신 상품은 성별 제한 상품입니다. 다른 상품을 선택해 주세요.');
      return;
    }
    // Why(NP-09): 숏게임 유료 결제 전 대상 단체 자격·삭제단체 잠금 상품도 VAN 승인 전에 선차단한다.
    const tgCheck = evaluateKioskTargetGroupEligibility(selectedProduct, {
      isAuthenticated: Boolean(member),
      memberGroupId: member?.group_id,
    });
    if (!tgCheck.allowed) {
      setErrorMsg(tgCheck.message || '선택하신 상품은 지정 단체 소속 회원 전용입니다. 다른 상품을 선택해 주세요.');
      return;
    }
    const cdMin = extractKioskProductCooldownMin(selectedProduct);
    if (cdMin > 0) {
      const cdLocal = evaluateKioskRepurchaseCooldown(selectedProduct, {
        isAuthenticated: Boolean(member),
        now: TimeMaster.getSyncedDate(),
      });
      if (!cdLocal.allowed) {
        setErrorMsg(cdLocal.message || '재구매 보류시간 중이거나 회원 인증이 필요합니다.');
        return;
      }
      if (qty > 1) {
        setErrorMsg('재구매 보류시간이 설정된 상품은 1회 1명(1개)만 결제할 수 있습니다.');
        return;
      }
    }
    autoFaceGenRef.current += 1;
    isSubmittingRef.current = true;
    setIsIssuing(true);
    setErrorMsg(null);
    if (cdMin > 0 && typeof api.checkRepurchaseCooldown === 'function') {
      try {
        const liveCd = await api.checkRepurchaseCooldown(member?.member_no, [
          { prod_cd: selectedProduct.prod_cd, qty },
        ]);
        if (!isMountedRef.current) {
          isSubmittingRef.current = false;
          return;
        }
        if (liveCd.blocked) {
          isSubmittingRef.current = false;
          setIsIssuing(false);
          setErrorMsg(liveCd.message || '재구매 보류시간 중입니다. 잠시 후 다시 시도해 주세요.');
          return;
        }
      } catch (err) {
        isSubmittingRef.current = false;
        if (isMountedRef.current) {
          setIsIssuing(false);
          setErrorMsg(err instanceof Error ? err.message : '재구매 보류시간 확인에 실패했습니다.');
        }
        return;
      }
    }

    const payAmt = pricing.finalPayAmount;
    const isTaxFree = String(selectedProduct.vat_yn || 'Y').toUpperCase() === 'N';
    const vatAmt = isTaxFree ? 0 : Math.round(payAmt / 11);
    const taxFreeAmt = isTaxFree ? payAmt : 0;
    const attemptKey = `KIOSK-SG-PAID-${Date.now()}-${selectedProduct.prod_cd}`;

    let cardApproval: CardApprovalResult | undefined;
    let didOverrideVanConfig = false;
    let routedTerminalId: string | null = null;
    let routedProvider = normalizeVanProvider(String(settings.providerType || 'KCP'));
    let routedPort = sanitizeVanPort(
      settings.vcatPort,
      sanitizeVanPort(resolveDefaultVanPort(String(settings.providerType || 'KCP')), 9099)
    );
    let walAuthCode = '';
    const activeStoreCd = api.getStoreCd() || settings.storeCode;
    try {
      // Why(HIGH-03 / Stale Config Guard): 화면 체류 중 우천/적설 휴장(is_active=false) 전환 시
      // 물리 VAN 승인 전에 최신 getShortgameConfig()를 재조회해 실카드 과금·사후 400 망취소를 원천 차단한다.
      const { config: latestSgCfg, refreshed: sgCfgRefreshed } = await resolveFreshKioskShortgameConfig(
        () => api.getShortgameConfig(),
        activeConfig
      );
      if (!isMountedRef.current) return;
      if (sgCfgRefreshed && latestSgCfg) {
        setCatalog((prev) => (prev ? { ...prev, config: latestSgCfg } : prev));
      }
      const freshSgOpenCheck = evaluateKioskShortgameOperatingHours(
        latestSgCfg,
        TimeMaster.getSyncedDate()
      );
      if (!freshSgOpenCheck.open) {
        setErrorMsg(freshSgOpenCheck.message || `현재 ${categoryName} 운영시간이 아닙니다.`);
        return;
      }
      if (payAmt > 0) {
        // [H-1 Layer 0 Pre-Flight Gate] VAN 리더기 활성화 전 백엔드 온라인 가용성 검증
        if (typeof api.verifyBackendReadyForPayment === 'function') {
          const preflight = await api.verifyBackendReadyForPayment();
          if (!isMountedRef.current) return;
          if (preflight && preflight.ready === false) {
            setErrorMsg(
              preflight.message || '전산 서버와 통신이 원활하지 않아 결제를 시작할 수 없습니다.'
            );
            return;
          }
        }

        // [H-1 / DB-7 다중 사업자/서브가맹점 VAN 단말기 라우팅 + 동일 VAN사 포트 폴백 가드]
        const businessMerchantId = (selectedProduct.merchant_id || 'MAIN').trim() || 'MAIN';
        const isSubMerchant = businessMerchantId.toUpperCase() !== 'MAIN';
        const businessUnitType = isSubMerchant ? 'SUB' : 'MAIN';
        if (typeof api.resolveTerminalRoute === 'function') {
          const routeRes = await api.resolveTerminalRoute(
            settings.deviceId,
            businessMerchantId,
            businessUnitType,
            null
          );
          if (!isMountedRef.current) return;
          if (
            !routeRes ||
            routeRes.error ||
            routeRes.status === 422 ||
            routeRes.success === false ||
            (isSubMerchant && !routeRes.terminal_id)
          ) {
            setErrorMsg(
              routeRes?.message || '결제 단말기 가맹점 라우팅 설정 오류로 결제를 진행할 수 없습니다.'
            );
            return;
          }
          if (routeRes.terminal_id) {
            const rawRouteProvider = String(
              routeRes.van_provider || routeRes.provider_type || settings.providerType || 'KCP'
            );
            const normRouteProvider = normalizeVanProvider(rawRouteProvider);
            const normDefaultProvider = normalizeVanProvider(String(settings.providerType || 'KCP'));
            const routeDefaultPort = sanitizeVanPort(resolveDefaultVanPort(rawRouteProvider), 9099);
            const effectivePort = routeRes.vcat_port
              ? sanitizeVanPort(routeRes.vcat_port, routeDefaultPort)
              : normRouteProvider === normDefaultProvider
                ? sanitizeVanPort(settings.vcatPort, routeDefaultPort)
                : routeDefaultPort;
            routedProvider = normRouteProvider;
            routedPort = effectivePort;
            kioskVanClient.setConfig({
              provider: normRouteProvider,
              providerType: rawRouteProvider,
              vcatPort: effectivePort,
              terminalId: routeRes.terminal_id,
            });
            didOverrideVanConfig = true;
            routedTerminalId = routeRes.terminal_id;
          }
        }

        const rawApproval = await vanPayment.startPayment({
          amount: payAmt,
          installmentMonths: 0,
          vatAmount: vatAmt,
          taxFreeAmount: taxFreeAmt,
          isTaxFree,
          terminalId: routedTerminalId || undefined,
        });
        if (!rawApproval.success) {
          if (isMountedRef.current) {
            setErrorMsg(rawApproval.error_message || '카드 결제가 취소되었거나 승인에 실패했습니다.');
          }
          return;
        }
        const normalizedAuthCode = String(rawApproval.auth_code || rawApproval.apprNo || '').trim();
        const committedTerminalId = rawApproval.terminal_id || routedTerminalId || settings.terminalId || '';
        cardApproval = {
          ...rawApproval,
          auth_code: normalizedAuthCode || rawApproval.auth_code,
          apprNo: normalizedAuthCode || rawApproval.apprNo,
          terminal_id: committedTerminalId,
          van_provider: rawApproval.van_provider ?? routedProvider,
          vcat_port: rawApproval.vcat_port ?? routedPort,
        };
        if (normalizedAuthCode) {
          walAuthCode = normalizedAuthCode;
          PaymentOutboxManager.recordWalInFlight({
            storeCd: activeStoreCd,
            terminalId: committedTerminalId,
            authCode: normalizedAuthCode,
            vanTrNo: cardApproval.van_tr_no,
            amount: payAmt,
            purpose: 'SHORTGAME_WALKIN_PAID',
            endpoint: '/v1/kiosk/shortgame/issue',
            payload: {
              member_no: member?.member_no || null,
              prod_cd: selectedProduct.prod_cd,
              product_name: selectedProduct.prod_nm,
              qty: pricing.qty,
              approved_at: cardApproval.approved_at || '',
            },
          });
        }
        // Why(W1-06a): VAN 승인 대기 중 화면 이탈(언마운트) 이후 지연 승인이 도착한 경우
        // 미출력 유령 입장권을 발권·청구하지 않고 원거래 VAN/포트 스냅샷으로 즉시 자동 망취소한다.
        if (!isMountedRef.current) {
          await executeKioskAutoReversal({
            cardApproval,
            payAmount: payAmt,
            reason: '숏게임 결제 중 화면 이탈 후 지연 승인 자동 망취소',
            isTaxFree,
            vat: vatAmt,
            terminalId: committedTerminalId || undefined,
            storeCd: activeStoreCd,
            memberNo: member?.member_no || null,
            prodCd: selectedProduct.prod_cd,
          });
          return;
        }
      }

      const resolvedTerminalId = cardApproval?.terminal_id || routedTerminalId || null;
      const res = await api.issueShortgameTicket(
        {
          issue_mode: 'PAID',
          member_no: member?.member_no || null,
          guest_name: member?.member_name || '비회원',
          prod_cd: selectedProduct.prod_cd,
          qty: pricing.qty,
          payment_method: payAmt > 0 ? 'CARD' : 'FREE',
          amount: payAmt,
          member_benefit_discount: pricing.memberBenefitDiscount,
          approval_no: cardApproval?.auth_code || cardApproval?.apprNo || null,
          approval_dt: cardApproval?.approved_at || null,
          van_tr_no: cardApproval?.van_tr_no || cardApproval?.auth_code || null,
          van_terminal_id: resolvedTerminalId,
          issuer_name: cardApproval?.issuer_name || null,
          acquirer_name: cardApproval?.acquirer_name || null,
          card_no_masked: cardApproval?.card_no_masked || null,
          installment_months: cardApproval?.installment_months ?? 0,
          raw_data: cardApproval?.raw_response || null,
        },
        cardApproval?.van_tr_no || cardApproval?.auth_code || attemptKey
      );

      // [NP09-R1-B2] HTTP 200 백엔드 DB 커밋이 확정되었으나 응답 바디 파싱만 실패한 경우
      // 절대 VAN 자동 망취소를 발동하지 않고(무임 이용 차단) 카운터 재출력 안내로 분기한다.
      if (res.success && res.committedWithoutBody) {
        if (walAuthCode) {
          PaymentOutboxManager.removeByAuthCode(walAuthCode, activeStoreCd);
        }
        if (isMountedRef.current) {
          setErrorMsg(
            res.message ||
              '결제 및 발권이 완료되었습니다. 입장권이 출력되지 않으면 카운터에서 재출력을 요청해 주세요.'
          );
        }
        return;
      }

      // [DB-7] 언마운트(화면 이탈) 상태여도 VAN 기승인 후 서버 발권 실패 시 반드시 자동 망취소를 완료한 뒤 UI 갱신만 스킵한다.
      if (!res.success || res.tickets.length === 0) {
        let cancelNote = '';
        let reversalFailed = false;
        if (cardApproval && payAmt > 0) {
          try {
            const rev = await executeKioskAutoReversal({
              cardApproval,
              payAmount: payAmt,
              reason: res.message || '숏게임 발권 실패',
              isTaxFree,
              vat: vatAmt,
              terminalId: resolvedTerminalId || undefined,
              storeCd: activeStoreCd,
              memberNo: member?.member_no || null,
              prodCd: selectedProduct.prod_cd,
            });
            cancelNote = `\n[자동 망취소] ${rev.message}`;
            if (rev.reversalAttempted && !rev.success) {
              reversalFailed = true;
            }
          } catch (revErr) {
            // Why: 내부 try/catch로 격리하지 않으면 외부 catch 블록으로 전파되어 executeKioskAutoReversal이 2회 중복 실행된다.
            console.error('[ShortgameWalkinKiosk] executeKioskAutoReversal failed:', revErr);
            reversalFailed = true;
            cancelNote = '\n[자동 망취소 실패] 카운터에 승인번호 확인 및 취소를 요청해 주세요.';
          }
        }
        if (isMountedRef.current) {
          if (reversalFailed) {
            setUnreversedChargeLock(true);
          }
          setErrorMsg((res.message || '입장권 발권에 실패했습니다.') + cancelNote);
        }
        return;
      }

      if (walAuthCode) {
        PaymentOutboxManager.removeByAuthCode(walAuthCode, activeStoreCd);
      }

      if (!isMountedRef.current) return;
      setIssuedTickets(res.tickets);
      void printAllTickets(res.tickets);
    } catch (err) {
      console.error('[ShortgameWalkinKiosk] handlePaidCheckout error:', err);
      let cancelNote = '';
      let reversalFailed = false;
      if (cardApproval && payAmt > 0) {
        try {
          const rev = await executeKioskAutoReversal({
            cardApproval,
            payAmount: payAmt,
            reason: err instanceof Error ? err.message : '숏게임 발권 통신 오류',
            isTaxFree,
            vat: vatAmt,
            terminalId: cardApproval.terminal_id || routedTerminalId || undefined,
            storeCd: activeStoreCd,
            memberNo: member?.member_no || null,
            prodCd: selectedProduct.prod_cd,
          });
          cancelNote = `\n[자동 망취소] ${rev.message}`;
          if (rev.reversalAttempted && !rev.success) {
            reversalFailed = true;
          }
        } catch (revErr) {
          console.error('[ShortgameWalkinKiosk] executeKioskAutoReversal failed:', revErr);
          reversalFailed = true;
          cancelNote = '\n[자동 망취소 실패] 카운터에 승인번호 확인 및 취소를 요청해 주세요.';
        }
      }
      if (isMountedRef.current) {
        if (reversalFailed) {
          setUnreversedChargeLock(true);
        }
        setErrorMsg(
          '결제 또는 발권 처리 중 오류가 발생했습니다. 카운터에 문의해 주세요.' + cancelNote
        );
      }
    } finally {
      if (didOverrideVanConfig) {
        restoreDefaultVanConfig();
      }
      isSubmittingRef.current = false;
      vanPayment.reset();
      if (isMountedRef.current) setIsIssuing(false);
    }
  };

  // 발권 완료 영수증/순번표 확인 화면
  if (issuedTickets) {
    return (
      <div
        data-testid="shortgame-walkin-complete"
        style={{
          width: '100%',
          maxWidth: '920px',
          margin: '0 auto',
          padding: '44px 48px',
          background: '#ffffff',
          borderRadius: '40px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 25px 70px rgba(0,0,0,0.16)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '24px',
        }}
      >
        <div
          style={{
            width: '88px',
            height: '88px',
            borderRadius: '999px',
            background: 'var(--kiosk-sage-bg, #E3F2EA)',
            color: 'var(--kiosk-primary, #143B2E)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Check size={48} strokeWidth={3} />
        </div>
        <h2 style={{ fontSize: '36px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
          {categoryName} 입장권이 발권되었습니다
        </h2>
        <p style={{ fontSize: '20px', color: 'var(--kiosk-ink-body, #4D5A54)', margin: 0 }}>
          출력된 입장권을 가지고 {categoryName} 입구로 이동해 주세요. ({completeCountdown}초 후 자동 종료)
        </p>

        <div
          style={{
            width: '100%',
            display: 'grid',
            gridTemplateColumns: issuedTickets.length > 1 ? 'repeat(2, 1fr)' : '1fr',
            gap: '16px',
          }}
        >
          {issuedTickets.map((t) => (
            <div
              key={t.usage_id}
              style={{
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '2px solid #10b981',
                borderRadius: '24px',
                padding: '24px',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: '56px', fontWeight: 950, color: 'var(--kiosk-primary, #143B2E)', letterSpacing: '-1px' }}>
                {t.ticket_display}
              </div>
              <div style={{ fontSize: '24px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', marginTop: '6px' }}>
                {t.shortgame_label}
              </div>
              <div style={{ fontSize: '18px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '6px' }}>
                발권 {TimeMaster.formatDisplayTime(formatKioskHhMm(t.start_dt), 'KO', formatKioskHhMm(t.start_dt))}
                {t.expires_at_utc ? ` · 유효 ~${TimeMaster.formatDisplayTime(formatKioskHhMm(t.expires_at_utc), 'KO', formatKioskHhMm(t.expires_at_utc))}` : ''}
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '16px', width: '100%', marginTop: '8px' }}>
          <button
            type="button"
            disabled={isPrinting}
            onClick={() => void printAllTickets(issuedTickets)}
            style={{
              flex: 1,
              height: '72px',
              borderRadius: '20px',
              border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
              background: '#ffffff',
              fontSize: '22px',
              fontWeight: 800,
              color: 'var(--kiosk-ink, #0F241D)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              cursor: 'pointer',
            }}
          >
            <Printer size={26} />
            {isPrinting ? '출력 중...' : '입장권 재출력'}
          </button>
          <button
            type="button"
            disabled={isPrinting}
            onClick={handleCompleteClose}
            style={{
              flex: 1.5,
              height: '72px',
              borderRadius: '20px',
              border: 'none',
              background: 'var(--kiosk-primary, #143B2E)',
              fontSize: '24px',
              fontWeight: 900,
              color: '#ffffff',
              cursor: isPrinting ? 'not-allowed' : 'pointer',
              opacity: isPrinting ? 0.65 : 1,
            }}
          >
            확인 (처음으로)
          </button>
        </div>
      </div>
    );
  }

  const isBusy = isIssuing || vanPayment.isProcessing || unreversedChargeLock;

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        padding: '16px 0 32px',
        boxSizing: 'border-box',
      }}
    >
    <div
      data-testid="shortgame-walkin-kiosk"
      style={{
        width: '100%',
        maxWidth: '1020px',
        margin: '0 auto',
        padding: '32px 36px',
        background: '#ffffff',
        borderRadius: '36px',
        border: '1px solid var(--kiosk-border, #DDD8CA)',
        boxShadow: '0 24px 64px rgba(0, 0, 0, 0.14)',
        display: 'flex',
        flexDirection: 'column',
        gap: '22px',
        maxHeight: 'calc(var(--kiosk-vh, 100vh) - 160px)',
        overflowY: 'auto',
      }}
    >
      {/* 상단 헤더 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div
            style={{
              width: '56px',
              height: '56px',
              borderRadius: '18px',
              background: 'var(--kiosk-primary, #143B2E)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ticket size={30} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <h2 style={{ fontSize: '30px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
                {categoryName} 입장권 발권
              </h2>
              <span
                style={{
                  padding: '5px 14px',
                  borderRadius: '999px',
                  fontSize: '15px',
                  fontWeight: 800,
                  background: congestion.bg,
                  color: congestion.color,
                }}
              >
                혼잡도 {congestion.label} · 최근 2시간 {crowd?.recent_2h_count ?? 0}명
              </span>
            </div>
            <div style={{ fontSize: '16px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px' }}>
              운영시간 {activeConfig?.start_time || '06:00'} ~ {activeConfig?.end_time || '22:00'} · 선착순 현장 입장
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <button
            type="button"
            onClick={() => {
              if (!isBusy) void loadCatalog(member?.member_no ?? null);
            }}
            disabled={loading || isBusy}
            style={{
              height: '54px',
              padding: '0 18px',
              borderRadius: '16px',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              background: 'var(--kiosk-canvas, #F5F3EC)',
              fontSize: '17px',
              fontWeight: 700,
              color: 'var(--kiosk-ink-mid, #2E3A35)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              cursor: loading || isBusy ? 'not-allowed' : 'pointer',
              opacity: loading || isBusy ? 0.55 : 1,
            }}
          >
            <RefreshCw size={20} />
            새로고침
          </button>
          <button
            type="button"
            onClick={() => {
              if (!isBusy) onCancel();
            }}
            disabled={isBusy}
            style={{
              height: '54px',
              padding: '0 20px',
              borderRadius: '16px',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              background: '#ffffff',
              fontSize: '18px',
              fontWeight: 800,
              color: 'var(--kiosk-ink, #0F241D)',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              cursor: isBusy ? 'not-allowed' : 'pointer',
              opacity: isBusy ? 0.55 : 1,
            }}
          >
            <ArrowLeft size={20} />
            처음으로
          </button>
        </div>
      </div>

      {/* 회원 인증 / 우대가 안내 배너 */}
      <div
        data-testid="shortgame-member-auth-banner"
        style={{
          borderRadius: '22px',
          padding: '18px 24px',
          background: member ? 'var(--kiosk-sage-bg, #E3F2EA)' : isAutoFaceReady && !autoFaceSuppressedNotice ? 'var(--kiosk-mint-wash, #F0F7F3)' : 'var(--kiosk-canvas, #F5F3EC)',
          border: member
            ? '2px solid var(--kiosk-sage-border, #8FC4AA)'
            : isAutoFaceReady && !autoFaceSuppressedNotice
              ? '2px solid var(--kiosk-sage-border, #8FC4AA)'
              : '1px solid var(--kiosk-border, #DDD8CA)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          {member ? (
            <UserCheck size={28} color="var(--kiosk-primary, #143B2E)" />
          ) : isAutoFaceReady && !autoFaceSuppressedNotice ? (
            <Camera size={28} color="var(--kiosk-primary, #143B2E)" />
          ) : (
            <UserCheck size={28} color="var(--kiosk-ink-body, #4D5A54)" />
          )}
          <div>
            {member ? (
              <>
                <div style={{ fontSize: '21px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span>{maskDisplayName(member.member_name)} 회원님 인증 완료</span>
                  {wasAutoFaceAuth && (
                    <span
                      data-testid="shortgame-auto-face-badge"
                      style={{
                        fontSize: '13px',
                        fontWeight: 800,
                        color: 'var(--kiosk-primary, #143B2E)',
                        background: 'var(--kiosk-sage-bg, #E3F2EA)',
                        border: '1px solid var(--kiosk-sage-border, #8FC4AA)',
                        padding: '2px 10px',
                        borderRadius: '999px',
                      }}
                    >
                      안면 자동 인식
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {catalog?.has_active_practice_pass ? (
                    <>
                      <Sparkles size={16} />
                      연습장 유효 회원권 보유 · {categoryName} 회원 우대가 자동 적용
                      {catalog.member_benefit_remaining_today !== null &&
                        catalog.member_benefit_remaining_today !== undefined &&
                        ` (오늘 잔여 ${catalog.member_benefit_remaining_today}매)`}
                    </>
                  ) : (
                    '보유 이용권 0원 발권 또는 일일권 결제가 가능합니다.'
                  )}
                </div>
              </>
            ) : isAutoFaceReady && !autoFaceSuppressedNotice ? (
              <>
                <div
                  data-testid="shortgame-auto-face-hint"
                  style={{ fontSize: '20px', fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)' }}
                >
                  카메라를 바라보시면 회원가가 자동 적용됩니다
                </div>
                <div style={{ fontSize: '15px', color: 'var(--kiosk-primary, #143B2E)', marginTop: '2px' }}>
                  연습장 회원권·{categoryName} 이용권 보유 시 자동 적용 · 비회원도 바로 결제 가능
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: '20px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                  {autoFaceSuppressedNotice
                    ? '비회원으로 전환되었습니다'
                    : `연습장 회원권·${categoryName} 이용권을 보유 중이신가요?`}
                </div>
                <div style={{ fontSize: '15px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px' }}>
                  {autoFaceSuppressedNotice
                    ? '회원 우대가·보유 이용권 적용이 필요하시면 [회원 인증하기]를 눌러 주세요.'
                    : '회원 인증 시 보유 이용권 0원 발권 및 연습장 회원 우대가가 자동 적용됩니다. (비회원도 바로 결제 가능)'}
                </div>
              </>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 }}>
          {member && (
            <button
              type="button"
              data-testid="shortgame-change-member-btn"
              disabled={isBusy}
              onClick={() => {
                if (isBusy) return;
                autoFaceGenRef.current += 1;
                onClearAuthCenterHud?.();
                setForcePhoneAuthMode(true);
                setShowAuthModal(true);
              }}
              style={{
                height: '54px',
                padding: '0 18px',
                borderRadius: '16px',
                border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                background: '#ffffff',
                color: 'var(--kiosk-ink, #0F241D)',
                fontSize: '17px',
                fontWeight: 800,
                cursor: isBusy ? 'not-allowed' : 'pointer',
                opacity: isBusy ? 0.55 : 1,
              }}
            >
              회원 변경
            </button>
          )}
          {isDemoRuntime && isJungwonDemo && !member && isAutoFaceReady && Boolean(onSimulateDemoAutoFace) && (
            <button
              type="button"
              data-testid="shortgame-demo-autoface-btn"
              disabled={isBusy}
              onClick={() => {
                if (isBusy) return;
                suppressAutoFaceUntilRef.current = 0;
                dismissedFaceMemberRef.current = null;
                setAutoFaceSuppressedNotice(false);
                if (suppressNoticeTimerRef.current) {
                  clearTimeout(suppressNoticeTimerRef.current);
                  suppressNoticeTimerRef.current = null;
                }
                onSimulateDemoAutoFace?.();
              }}
              style={{
                height: '54px',
                padding: '0 18px',
                borderRadius: '16px',
                border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                background: 'var(--kiosk-mint-wash, #F0F7F3)',
                color: 'var(--kiosk-primary, #143B2E)',
                fontSize: '17px',
                fontWeight: 800,
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                cursor: isBusy ? 'not-allowed' : 'pointer',
                opacity: isBusy ? 0.55 : 1,
                flexShrink: 0,
              }}
            >
              <Camera size={20} />
              안면인식 체험
            </button>
          )}
          <button
            type="button"
            data-testid={member ? 'shortgame-switch-guest-btn' : 'shortgame-open-auth-btn'}
            disabled={isBusy}
            onClick={() => {
              if (!isBusy) {
                if (member) {
                  // Why: 타인 오인식·비회원 전환 직후 같은 얼굴이 0.5초 만에 재인식되는 루프를 차단한다.
                  autoFaceGenRef.current += 1;
                  const nowMs = Date.now();
                  suppressAutoFaceUntilRef.current = nowMs + AUTO_FACE_GLOBAL_SUPPRESS_MS;
                  dismissedFaceMemberRef.current = {
                    memberNo: member.member_no,
                    untilMs: nowMs + AUTO_FACE_SAME_MEMBER_SUPPRESS_MS,
                  };
                  setMember(null);
                  setWasAutoFaceAuth(false);
                  setAutoFaceSuppressedNotice(true);
                  onClearAuthCenterHud?.();
                  if (suppressNoticeTimerRef.current) {
                    clearTimeout(suppressNoticeTimerRef.current);
                  }
                  suppressNoticeTimerRef.current = setTimeout(() => {
                    if (isMountedRef.current) setAutoFaceSuppressedNotice(false);
                  }, AUTO_FACE_GLOBAL_SUPPRESS_MS);
                } else {
                  autoFaceGenRef.current += 1;
                  setForcePhoneAuthMode(false);
                  setShowAuthModal(true);
                }
              }
            }}
            style={{
              height: '54px',
              padding: '0 22px',
              borderRadius: '16px',
              border: member ? '2px solid var(--kiosk-border-strong, #CCC6B6)' : 'none',
              background: member ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
              color: member ? 'var(--kiosk-ink-mid, #2E3A35)' : '#ffffff',
              fontSize: '18px',
              fontWeight: 800,
              cursor: isBusy ? 'not-allowed' : 'pointer',
              opacity: isBusy ? 0.55 : 1,
              flexShrink: 0,
            }}
          >
            {member ? '비회원 전환' : '회원 인증하기'}
          </button>
        </div>
      </div>

      {isClosedZone && (
        <div
          data-testid="kiosk-shortgame-closed-banner"
          style={{
            borderRadius: '18px',
            padding: '16px 20px',
            background: '#fff1f2',
            border: '2px solid #fda4af',
            color: '#9f1239',
            fontSize: '18px',
            fontWeight: 800,
          }}
        >
          {activeOpenStatus.message || `현재 ${categoryName} 구역은 운영이 중지되었거나 운영시간 외입니다.`}
        </div>
      )}

      {errorMsg && (
        <div
          style={{
            borderRadius: '18px',
            padding: '16px 20px',
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#b91c1c',
            fontSize: '17px',
            fontWeight: 700,
            whiteSpace: 'pre-line',
          }}
        >
          {errorMsg}
        </div>
      )}

      {unreversedChargeLock && (
        <div
          style={{
            borderRadius: '18px',
            padding: '16px 20px',
            background: '#fef2f2',
            border: '2px solid #ef4444',
            color: '#991b1b',
            fontSize: '17px',
            fontWeight: 800,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
          }}
        >
          <span>자동 결제 취소가 완료되지 않아 중복 결제가 잠금되었습니다. 카운터에 문의해 주세요.</span>
          <button
            type="button"
            data-testid="shortgame-unreversed-exit-btn"
            onClick={() => onCancel()}
            style={{
              height: '48px',
              padding: '0 24px',
              borderRadius: '999px',
              border: '1px solid #b91c1c',
              background: '#ffffff',
              color: '#b91c1c',
              fontSize: '16px',
              fontWeight: 800,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            확인 (카운터 문의 후 처음 화면으로)
          </button>
        </div>
      )}

      {loading ? (
        <div style={{ padding: '60px 0', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', fontSize: '20px', fontWeight: 700 }}>
          <Loader2 size={28} className="animate-spin" />
          발권 가능 상품을 불러오는 중...
        </div>
      ) : (
        <>
          {/* 섹션 A: 보유 숏게임 기간권·쿠폰권 0원 발권 */}
          {member && (catalog?.member_passes?.length ?? 0) > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ fontSize: '20px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
                {maskDisplayName(member.member_name)}님 보유 {categoryName} 이용권 (0원 바로 발권)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))', gap: '12px' }}>
                {catalog!.member_passes.map((pass) => (
                  <div
                    key={pass.item_id}
                    style={{
                      borderRadius: '20px',
                      border: '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                      background: 'var(--kiosk-mint-wash, #F0F7F3)',
                      padding: '18px 20px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '20px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)' }}>
                        {pass.product_nm}
                      </div>
                      <div style={{ fontSize: '15px', color: 'var(--kiosk-primary, #143B2E)', marginTop: '4px' }}>
                        {pass.item_type === 'COUNT'
                          ? `잔여 ${pass.rem_count}/${pass.total_count}회`
                          : pass.item_type === 'TIME'
                            ? `잔여 ${pass.rem_count}/${pass.total_count}분`
                            : `기간권 (~${pass.end_dt || ''})`}
                        {pass.unusable_reason ? ` · ${pass.unusable_reason}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!pass.is_usable || isBusy}
                      onClick={() => {
                        if (!isBusy) void handleIssueWithPass(pass.item_id);
                      }}
                      style={{
                        height: '56px',
                        padding: '0 22px',
                        borderRadius: '16px',
                        border: 'none',
                        background: pass.is_usable ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-border-strong, #CCC6B6)',
                        color: '#ffffff',
                        fontSize: '18px',
                        fontWeight: 900,
                        cursor: pass.is_usable ? 'pointer' : 'not-allowed',
                      }}
                    >
                      0원 발권
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 섹션 B: 일일 입장권 유료 발권 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ fontSize: '20px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
              {categoryName} 일일 입장권 선택
            </div>

            {(catalog?.daily_products?.length ?? 0) === 0 ? (
              <div style={{ padding: '36px', borderRadius: '20px', background: 'var(--kiosk-canvas, #F5F3EC)', textAlign: 'center', color: 'var(--kiosk-ink-sub, #5A6862)', fontSize: '18px', fontWeight: 700 }}>
                현재 키오스크에서 발권 가능한 {categoryName} 일일권 상품이 없습니다.
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '14px' }}>
                  {catalog!.daily_products.map((prod) => {
                    const isSelected = selectedProduct?.prod_cd === prod.prod_cd;
                    const hasBenefit =
                      prod.member_benefit_eligible_now &&
                      prod.linked_member_price !== null &&
                      prod.linked_member_price !== undefined;
                    const tgBadge = formatKioskTargetGroupBadge(prod);
                    const cdEval = evaluateKioskRepurchaseCooldown(prod, {
                      isAuthenticated: Boolean(member),
                      now: TimeMaster.getSyncedDate(),
                    });
                    const isProdCdDisabled =
                      Boolean(member) && cdEval.reason === 'COOLDOWN_ACTIVE';
                    return (
                      <button
                        key={prod.prod_cd}
                        type="button"
                        disabled={isBusy || isProdCdDisabled}
                        onClick={() => {
                          if (isBusy || isProdCdDisabled) return;
                          setSelectedProdCd(prod.prod_cd);
                          setQty(1);
                        }}
                        style={{
                          textAlign: 'left',
                          borderRadius: '22px',
                          padding: '20px 22px',
                          border: isSelected ? '3px solid var(--kiosk-primary, #143B2E)' : '2px solid var(--kiosk-border, #DDD8CA)',
                          background: isProdCdDisabled
                            ? '#f1f5f9'
                            : isSelected
                              ? 'var(--kiosk-sage-bg, #E3F2EA)'
                              : '#ffffff',
                          cursor: isBusy || isProdCdDisabled ? 'not-allowed' : 'pointer',
                          opacity: isBusy || isProdCdDisabled ? 0.65 : 1,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '23px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
                            {prod.shortgame_label}
                          </span>
                          <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                            {prod.shortgame_expected_min > 0 ? `권장 ${prod.shortgame_expected_min}분` : '종일 무제한'}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-sub, #5A6862)' }}>{prod.prod_nm}</span>
                          {tgBadge && (
                            <span
                              style={{
                                fontSize: '12px',
                                fontWeight: 800,
                                color: '#4338ca',
                                background: '#eef2ff',
                                border: '1px solid #c7d2fe',
                                padding: '2px 8px',
                                borderRadius: '8px',
                              }}
                            >
                              {tgBadge}
                            </span>
                          )}
                          {isProdCdDisabled && cdEval.badgeLabel && (
                            <span
                              style={{
                                fontSize: '12px',
                                fontWeight: 800,
                                color: '#9a5412',
                                background: '#faf0e4',
                                border: '1px solid #d9b477',
                                padding: '2px 8px',
                                borderRadius: '8px',
                              }}
                            >
                              {cdEval.badgeLabel}
                            </span>
                          )}
                        </div>
                        <div style={{ marginTop: '4px', display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                          {hasBenefit ? (
                            <>
                              <span style={{ fontSize: '16px', color: '#94a3b8', textDecoration: 'line-through' }}>
                                {prod.sale_price.toLocaleString()}원
                              </span>
                              <span style={{ fontSize: '26px', fontWeight: 950, color: 'var(--kiosk-primary, #143B2E)' }}>
                                {prod.linked_member_price!.toLocaleString()}원
                              </span>
                              <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)', background: 'var(--kiosk-sage-bg, #E3F2EA)', padding: '2px 8px', borderRadius: '8px' }}>
                                연습장 회원가
                              </span>
                            </>
                          ) : (
                            <>
                              <span style={{ fontSize: '26px', fontWeight: 950, color: 'var(--kiosk-ink, #0F241D)' }}>
                                {prod.sale_price.toLocaleString()}원
                              </span>
                              {prod.linked_member_price !== null && prod.linked_member_price !== undefined && (
                                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)' }}>
                                  (회원 {prod.linked_member_price.toLocaleString()}원)
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* 하단 인원/수량 + 결제 버튼 바 */}
                {selectedProduct && pricing && (
                  <div
                    style={{
                      marginTop: '8px',
                      borderRadius: '24px',
                      background: 'linear-gradient(155deg, var(--kiosk-primary-hi, #1B4B3B) 0%, var(--kiosk-primary-lo, #102F25) 100%)',
                      border: '1px solid rgba(223, 192, 134, 0.35)',
                      color: '#ffffff',
                      padding: '22px 28px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '18px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      <Users size={24} color="var(--kiosk-accent-hi, #DFC086)" />
                      <span style={{ fontSize: '19px', fontWeight: 800 }}>발권 인원</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', background: 'rgba(255, 255, 255, 0.10)', borderRadius: '14px', padding: '6px 10px' }}>
                        <button
                          type="button"
                          onClick={() => setQty((q) => Math.max(1, q - 1))}
                          disabled={qty <= 1 || isBusy}
                          style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '10px',
                            border: 'none',
                            background: 'rgba(255, 255, 255, 0.16)',
                            color: '#ffffff',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                        >
                          <Minus size={20} />
                        </button>
                        <span style={{ fontSize: '24px', fontWeight: 900, minWidth: '40px', textAlign: 'center' }}>
                          {qty}명
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const maxQty =
                              extractKioskProductCooldownMin(selectedProduct) > 0 ? 1 : 10;
                            setQty((q) => Math.min(maxQty, q + 1));
                          }}
                          disabled={
                            qty >= (extractKioskProductCooldownMin(selectedProduct) > 0 ? 1 : 10) ||
                            isBusy
                          }
                          style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '10px',
                            border: 'none',
                            background: 'rgba(255, 255, 255, 0.16)',
                            color: '#ffffff',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                        >
                          <Plus size={20} />
                        </button>
                      </div>
                    </div>

                    <div style={{ textAlign: 'right', flex: 1, minWidth: '220px' }}>
                      {pricing.memberBenefitDiscount > 0 && (
                        <div style={{ fontSize: '14px', color: 'var(--kiosk-accent-hi, #DFC086)', fontWeight: 700 }}>
                          회원 우대 {pricing.benefitAppliedQty}매 (-{pricing.memberBenefitDiscount.toLocaleString()}원)
                          {pricing.regularQty > 0 ? ` + 동반 일반 ${pricing.regularQty}매` : ''}
                        </div>
                      )}
                      <div style={{ fontSize: '32px', fontWeight: 950, letterSpacing: '-0.5px' }}>
                        {pricing.finalPayAmount.toLocaleString()}원
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isIssuing || vanPayment.isProcessing || unreversedChargeLock}
                      onClick={() => void handlePaidCheckout()}
                      style={{
                        height: '66px',
                        padding: '0 32px',
                        borderRadius: '999px',
                        border: '2px solid rgba(223, 192, 134, 0.65)',
                        background:
                          isIssuing || vanPayment.isProcessing || unreversedChargeLock
                            ? '#94a3b8'
                            : 'linear-gradient(180deg, var(--kiosk-surface-soft, #FAF8F2) 0%, var(--kiosk-surface-warm, #ECE8DE) 100%)',
                        color: isIssuing || vanPayment.isProcessing || unreversedChargeLock ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
                        fontSize: '22px',
                        fontWeight: 900,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        cursor: isIssuing || vanPayment.isProcessing || unreversedChargeLock ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {isIssuing || vanPayment.isProcessing ? (
                        <>
                          <Loader2 size={24} className="animate-spin" />
                          {vanPayment.isProcessing
                            ? `카드 결제 중 (${vanPayment.remainingSeconds}초)`
                            : '발권 처리 중...'}
                        </>
                      ) : (
                        <>
                          <CreditCard size={24} />
                          카드 결제 및 발권
                        </>
                      )}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}

      {/* 회원 인증 오버레이 모달 */}
      {showAuthModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.72)',
            zIndex: 99995,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div style={{ position: 'relative', width: '100%', maxWidth: '820px' }}>
            <button
              type="button"
              onClick={() => setShowAuthModal(false)}
              style={{
                position: 'absolute',
                top: '16px',
                right: '16px',
                zIndex: 10,
                width: '48px',
                height: '48px',
                borderRadius: '999px',
                border: 'none',
                background: 'var(--kiosk-recessed, #EAE6DA)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={24} />
            </button>
            <MemberAuth
              isSubModal={true}
              initialAuthMode={forcePhoneAuthMode ? 'PHONE_KEYPAD' : 'SMART_TAG'}
              forceInitialAuthMode={forcePhoneAuthMode}
              defaultAuthMode={settings.defaultAuthMode}
              requireConfirmModal={effectiveRequireConfirmModal}
              autoSubmitPhone8={effectiveAutoSubmitPhone8}
              autoSubmitPhoneDelayMs={autoSubmitPhoneDelayMs}
              faceTerminalEnabled={faceTerminalEnabled}
              enabledAuthModes={resolveEnabledAuthModesForPurpose(
                settings.authMethods,
                faceTerminalEnabled,
                'BOOK_PAR3'
              )}
              onAuthSuccess={(authed) => {
                autoFaceGenRef.current += 1;
                suppressAutoFaceUntilRef.current = 0;
                dismissedFaceMemberRef.current = null;
                setMember(authed);
                setWasAutoFaceAuth(false);
                setAutoFaceSuppressedNotice(false);
                setShowAuthModal(false);
                setForcePhoneAuthMode(false);
                const maskedName = maskDisplayName(authed.member_name, '회원');
                onAuthCenterHud?.(`${maskedName} 님`, '인증되었습니다');
                void api.writeKioskLog(
                  'AUTH_SUCCESS',
                  `[파3 회원인증] ${maskedName} 회원 인증 성공 (${maskHp(authed.hp)}, ch=${authed.auth_channel || 'STD'})`,
                  authed.member_no
                );
              }}
              onCancel={() => {
                setShowAuthModal(false);
                setForcePhoneAuthMode(false);
              }}
            />
          </div>
        </div>
      )}
    </div>
    </div>
  );
};

export default ShortgameWalkinKiosk;
