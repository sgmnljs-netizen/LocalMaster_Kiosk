import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Calendar, User, Users, Clock, ArrowLeft, ArrowRight, CreditCard, Check, HelpCircle, CreditCard as CardIcon, Loader2, RefreshCw, X, Plus, Ticket, UserCheck, UserPlus } from 'lucide-react';
import { api, isDemoEnvironment, Par3Slot, Product, KioskZone, Member, MemberAsset, KioskCompanionItem, isPeriodMembershipAsset, type KioskShortgameConfig } from '../services/api';
import { ShortgameWalkinKiosk } from './ShortgameWalkinKiosk';
import { ReceiptPrinter, ReceiptData } from './ReceiptPrinter';
import { MemberAuth } from './MemberAuth';
import { maskDisplayName, maskHp } from '../utils/masking';
import { TimeMaster } from '../utils/timeMaster';
import { recordKioskBlackBox } from '../utils/kioskBlackBox';
import { KioskTimeDisplay } from './common/KioskTimeDisplay';
import { kioskVanClient } from '../services/van/van_client';
import { executeKioskAutoReversal } from '../services/van/kioskPaymentReversal';
import { normalizeVanProvider, type CardApprovalResult } from '../services/van/van_types';
import { KIOSK_VAN_APPROVAL_TIMEOUT_SEC } from '../services/van/adapters/BaseVanAdapter';
import { PaymentOutboxManager } from '../services/paymentResilience';
import { useKioskSettings, resolveEnabledAuthModesForPurpose, resolveDefaultVanPort } from '../stores/kioskSettings';
import { sanitizeVanPort } from '../hooks/useKioskVanPayment';
import {
  evaluateKioskGenderEligibility,
  evaluateKioskRepurchaseCooldown,
  evaluateKioskTargetGroupEligibility,
  extractKioskProductCooldownMin,
  formatKioskTargetGroupBadge,
  isKioskChannelProduct,
  isKioskTargetGroupExclusiveProduct,
  resolveEffectivePar3LeaderMemberNo,
} from '../utils/kioskPurchaseEligibility';
import { evaluateKioskProductSaleWindow } from '../utils/kioskProductSpecSummary';
import type { KioskWalkinFaceSignal } from '../utils/kioskFlowPolicy';
import { isNonAssignableKioskAssetStatus } from './AssetSelectModal';

interface Par3AllocationProps {
  memberNo?: string;
  memberName?: string;
  authenticatedMember?: Member | null;
  faceTerminalEnabled?: boolean;
  requireConfirmModal?: boolean;
  autoSubmitPhone8?: boolean;
  autoSubmitPhoneDelayMs?: number;
  isBarrierFreeActive?: boolean;
  kioskFaceDetectedSignal?: KioskWalkinFaceSignal | null;
  onAuthCenterHud?: (displayName: string, subtitle: string) => void;
  onClearAuthCenterHud?: () => void;
  selectedZoneIds?: (string | number)[];
  lang?: 'KO' | 'EN';
  onVanBusyChange?: (busy: boolean) => void;
  onBookingSelected?: (prod: Product) => void;
  onSimulateDemoAutoFace?: () => void;
  onCancel: () => void;
}

type PaymentState = 'IDLE' | 'INSERT_WAIT' | 'READING' | 'DISPATCHING' | 'DONE';
type ModalState = 'NONE' | 'MEMBER_AUTH_MODAL' | 'ADD_MEMBER_PHONE' | 'ADD_GUEST_PHONE' | 'TICKET_SELECT';

const MIN_INSTALLMENT_AMOUNT = 50000;
const INSTALLMENT_MONTH_OPTIONS = [0, 2, 3, 4, 5, 6, 12] as const;

interface PlayerSlot {
  id: string; // unique key
  member_no?: string;
  guest_nm: string;
  hp_no: string;
  is_member: boolean;
  group_id?: number | null;
  gender?: string | null;
  discount_rate?: number;
  use_ticket_id?: string;
  use_ticket_name?: string;
  ticket_allowed_categories?: string[];
}

export function selectPreferredPar3CourseProduct(params: {
  products: ReadonlyArray<Product>;
  zones: ReadonlyArray<Pick<KioskZone, 'zone_code' | 'zone_name'>>;
  course: string;
  players: ReadonlyArray<
    Pick<PlayerSlot, 'is_member' | 'group_id' | 'gender' | 'use_ticket_id'> & { member_no?: string | null }
  >;
  catalogLeaderMemberNo?: string | null;
  cooldownBlockedProdCds?: ReadonlySet<string> | ReadonlyArray<string> | null;
}): Product | null {
  const { products, zones, course, players, catalogLeaderMemberNo, cooldownBlockedProdCds } = params;
  const blockedCooldownSet = cooldownBlockedProdCds ? new Set(cooldownBlockedProdCds) : null;
  const selectedZoneName = zones.find((z) => z.zone_code === course)?.zone_name || course;
  // Why(H-11 & P4-1): 명확한 비-그린피 권종(정기·횟수·라카·현물·F&B·레슨·복합) 및 재고/매점 카테고리는
  // 파3 그린피 매칭에서 배제하되, 레거시 매장이 파3 라운드 그린피를 GENERAL/SERVICE 등으로 등록한 케이스는 과차단하지 않는다.
  const NON_PAR3_ROUND_LOGIC_TYPES = new Set([
    'COUNT',
    'PERIOD',
    'MEMBERSHIP',
    'RENTAL',
    'LOCKER',
    'GOODS',
    'RETAIL',
    'FNB',
    'F&B',
    'LESSON',
    'COMPLEX',
  ]);
  const NON_PAR3_RETAIL_CATEGORIES = new Set([
    'GOODS',
    'RETAIL',
    'FNB',
    'F&B',
    'STORE',
    'SHOP',
    'DRINK',
    'FOOD',
    'LESSON',
  ]);
  const isExcludedNonPar3Product = (p: Product): boolean => {
    const logicUpper = String(p.logic_type || '').trim().toUpperCase();
    if (logicUpper === 'PAR3') return false;
    if (logicUpper && NON_PAR3_ROUND_LOGIC_TYPES.has(logicUpper)) return true;
    if (p.is_stock_managed === true) return true;
    const catUpper = String(p.category || '').trim().toUpperCase();
    if (catUpper && NON_PAR3_RETAIL_CATEGORIES.has(catUpper)) return true;
    return false;
  };
  const par3Products = products.filter(
    (p) => {
      if (!isKioskChannelProduct(p)) return false;
      if (isExcludedNonPar3Product(p)) return false;
      const logicUpper = String(p.logic_type || '').trim().toUpperCase();
      return (
        logicUpper === 'PAR3' ||
        p.prod_nm.includes('Par3') ||
        p.prod_nm.includes('파3') ||
        p.prod_nm.includes('PAR3')
      );
    }
  );
  if (par3Products.length === 0) return null;

  const isSingleRoundPar3Product = (p: Product): boolean => {
    if (isExcludedNonPar3Product(p)) {
      return false;
    }
    if ((p.total_count ?? 0) > 1 || (p.days ?? 0) > 1) {
      return false;
    }
    return true;
  };

  // Why(H-2 / P1-11 / M-02): 결제 대상이 0명(전원 이용권 사용)이거나 비회원·타단체·성별 비호환 동반자가 포함된 파티는
  // 단체 전용 상품 대신 공용 파3 상품을 우선 매칭해 전용 배지 오노출 및 403 거절 UX를 예방한다.
  const unpaidPlayers = players.filter((p) => !p.use_ticket_id);
  const eligibleForAllUnpaid = par3Products.filter((prod) => {
    if (!isKioskTargetGroupExclusiveProduct(prod)) return true;
    if (unpaidPlayers.length === 0) return false;
    const reqIds = Array.isArray(prod.target_group_ids)
      ? prod.target_group_ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
      : [];
    if (reqIds.length === 0) return false;
    return unpaidPlayers.every(
      (p) =>
        p.is_member &&
        p.group_id != null &&
        reqIds.includes(p.group_id) &&
        evaluateKioskGenderEligibility(prod, {
          isAuthenticated: true,
          memberGender: p.gender,
        }).allowed
    );
  });
  const eligiblePar3Products =
    eligibleForAllUnpaid.length > 0 ? eligibleForAllUnpaid : par3Products;

  // Why(PreferExclusive / M-02 / Cooldown Fallback): /kiosk/products가 단체 전용 상품을 최상단 정렬하므로
  // 구매 가능한 전용 상품(품절·이용시간외·유료결제자 쿨타임 아님)을 우선 선택하고,
  // 전용 상품이 쿨타임/품절/시간외로 구매 불가할 때는 구매 가능한 공용 정가 파3 상품으로 폴백한다.
  const isUnpaidSingleDifferentCompanion = (() => {
    if (unpaidPlayers.length !== 1 || !catalogLeaderMemberNo) return false;
    const p0No = String(unpaidPlayers[0].member_no || '').trim();
    const leaderNo = String(catalogLeaderMemberNo || '').trim();
    return Boolean(p0No && leaderNo && p0No !== leaderNo);
  })();
  const isPar3ProductUnavailable = (p: Product): boolean => {
    const ext = p as Product & {
      is_sold_out?: boolean | null;
      is_usable_now?: boolean | null;
      repurchase_cooldown_active?: boolean | null;
    };
    if (ext.is_sold_out === true) return true;
    if (
      p.is_stock_managed === true &&
      p.current_stock !== undefined &&
      p.current_stock !== null &&
      Number(p.current_stock) <= 0
    ) {
      return true;
    }
    if (ext.is_usable_now === false) return true;
    const hasCooldown = extractKioskProductCooldownMin(p) > 0;
    if (hasCooldown) {
      // Why(Par3 Multi-Player Cooldown Policy): 다인 유료 결제(unpaid > 1), 비회원, 또는 유료 결제자 중
      // 1명이라도 쿨타임에 해당하면 해당 전용/할인 파3 상품 대신 공용 정가 파3 상품으로 일괄 폴백한다.
      if (unpaidPlayers.length > 1) return true;
      if (unpaidPlayers.length === 1 && !unpaidPlayers[0].is_member) return true;
      if (blockedCooldownSet?.has(p.prod_cd)) return true;
      if (!isUnpaidSingleDifferentCompanion && ext.repurchase_cooldown_active === true) return true;
    } else if (!isUnpaidSingleDifferentCompanion && ext.repurchase_cooldown_active === true) {
      return true;
    }
    return false;
  };
  const pickPreferred = (list: Product[]): Product => {
    const excl = list.filter(isKioskTargetGroupExclusiveProduct);
    const availExcl = excl.filter((p) => !isPar3ProductUnavailable(p));
    if (availExcl.length > 0) return availExcl[0];
    const normal = list.filter((p) => !isKioskTargetGroupExclusiveProduct(p));
    const availNormal = normal.filter((p) => !isPar3ProductUnavailable(p));
    if (availNormal.length > 0) return availNormal[availNormal.length - 1];
    if (excl.length > 0) return excl[0];
    return list[list.length - 1];
  };

  const matchedCourseProducts = eligiblePar3Products.filter(
    (p) =>
      (selectedZoneName && p.prod_nm.includes(selectedZoneName)) ||
      (course && p.prod_nm.includes(course))
  );
  const singleMatched = matchedCourseProducts.filter(isSingleRoundPar3Product);
  if (singleMatched.length > 0) {
    return pickPreferred(singleMatched);
  }
  const singleAnyPar3 = eligiblePar3Products.filter(isSingleRoundPar3Product);
  if (singleAnyPar3.length > 0) {
    return pickPreferred(singleAnyPar3);
  }
  if (matchedCourseProducts.length > 0) {
    return pickPreferred(matchedCourseProducts);
  }
  return pickPreferred(eligiblePar3Products);
}

/**
 * Why(W3-Review): getMatchedCourseProduct()는 매장에 단체 전용/삭제단체 잠금 파3 상품만 존재할 때
 * 비적격 상품으로 폴백할 수 있으므로, bookPar3Course HOLD 생성 및 실물 VAN 결제 진입 직전에
 * 유료 결제 대상 인원 전원의 대상단체·삭제단체·판매기간 자격을 Fail-Closed 선검증한다.
 */
export function evaluatePar3BookingProductEligibility(
  matchedProd: Product | null | undefined,
  players: ReadonlyArray<
    Pick<PlayerSlot, 'is_member' | 'group_id' | 'use_ticket_id'> & { member_no?: string | null }
  >,
  nowDate: Date = TimeMaster.getSyncedDate(),
  catalogLeaderMemberNo?: string | null,
  cooldownBlockedProdCds?: ReadonlySet<string> | ReadonlyArray<string> | null
): {
  allowed: boolean;
  reason?: 'SALE_WINDOW_BLOCKED' | 'AUTH_REQUIRED' | 'DELETED_GROUP_LOCKED' | 'GROUP_MISMATCH' | 'COOLDOWN_ACTIVE';
  message?: string;
} {
  if (!matchedProd) return { allowed: true };
  const unpaidPlayers = players.filter((p) => !p.use_ticket_id);
  if (unpaidPlayers.length === 0) {
    return { allowed: true };
  }

  const saleWin = evaluateKioskProductSaleWindow(
    matchedProd as Parameters<typeof evaluateKioskProductSaleWindow>[0],
    nowDate
  );
  if (!saleWin.sellable) {
    return {
      allowed: false,
      reason: 'SALE_WINDOW_BLOCKED',
      message: saleWin.reason || '현재 판매 기간이 아니거나 만료된 파3 상품입니다. 카운터에 문의해 주세요.',
    };
  }

  if (isKioskTargetGroupExclusiveProduct(matchedProd)) {
    for (const p of unpaidPlayers) {
      const tg = evaluateKioskTargetGroupEligibility(matchedProd, {
        isAuthenticated: Boolean(p.is_member),
        memberGroupId: p.group_id ?? null,
      });
      if (!tg.allowed) {
        return {
          allowed: false,
          reason: tg.reason,
          message:
            tg.message ||
            '선택하신 파3 상품은 지정 단체 소속 회원 전용입니다. 비회원/타단체 동반자가 포함된 경우 카운터에 문의해 주세요.',
        };
      }
    }
  }

  if (extractKioskProductCooldownMin(matchedProd) > 0) {
    if (unpaidPlayers.length > 1) {
      return {
        allowed: false,
        reason: 'COOLDOWN_ACTIVE',
        message: '재구매 보류시간이 설정된 파3 상품은 1회 1명(1개)만 결제할 수 있습니다.',
      };
    }
    const p0 = unpaidPlayers[0];
    const p0No = String(p0.member_no || '').trim();
    const leaderNo = String(catalogLeaderMemberNo || '').trim();
    const isDifferentCompanionPayer = Boolean(p0.is_member && p0No && leaderNo && p0No !== leaderNo);
    const blockedCooldownSet = cooldownBlockedProdCds ? new Set(cooldownBlockedProdCds) : null;
    if (blockedCooldownSet?.has(matchedProd.prod_cd)) {
      return {
        allowed: false,
        reason: 'COOLDOWN_ACTIVE',
        message: '재구매 보류시간 중입니다. 잠시 후 다시 이용해 주세요.',
      };
    }
    // Why(Par3 Companion Cooldown): 카탈로그의 repurchase_cooldown_active는 대표자(leader) 기준이므로,
    // 대표자는 이용권을 쓰고 동반자(다른 회원)가 단독 결제할 때는 대표자 쿨타임으로 오차단하지 않고
    // 직후 api.checkRepurchaseCooldown(p0.member_no) 실시간 Pre-VAN 검사에 위임한다.
    const cd = evaluateKioskRepurchaseCooldown(
      isDifferentCompanionPayer
        ? { ...matchedProd, repurchase_cooldown_active: false }
        : matchedProd,
      {
        isAuthenticated: Boolean(p0.is_member),
        now: nowDate,
      }
    );
    if (!cd.allowed) {
      return {
        allowed: false,
        reason: cd.reason === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'COOLDOWN_ACTIVE',
        message: cd.message || '재구매 보류시간 중입니다. 잠시 후 다시 이용해 주세요.',
      };
    }
  }

  return { allowed: true };
}

export const Par3Allocation: React.FC<Par3AllocationProps> = ({
  memberNo,
  memberName,
  authenticatedMember,
  faceTerminalEnabled = true,
  requireConfirmModal,
  autoSubmitPhone8,
  autoSubmitPhoneDelayMs,
  isBarrierFreeActive = false,
  kioskFaceDetectedSignal = null,
  onAuthCenterHud,
  onClearAuthCenterHud,
  selectedZoneIds = [],
  lang = 'KO',
  onVanBusyChange,
  onSimulateDemoAutoFace,
  onCancel
}) => {
  const { settings } = useKioskSettings();
  const [zones, setZones] = useState<KioskZone[]>([]);
  const [walkInConfig, setWalkInConfig] = useState<KioskShortgameConfig | null>(null);
  const [walkInChecked, setWalkInChecked] = useState(false);
  const [course, setCourse] = useState<string>(''); // zone_code 매핑
  const [slots, setSlots] = useState<Par3Slot[]>([]);
  const [selectedSlot, setSelectedSlot] = useState<Par3Slot | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [unpaidCooldownBlockedProdCds, setUnpaidCooldownBlockedProdCds] = useState<string[]>([]);
  const [storeInfo, setStoreInfo] = useState<{ store_nm: string; address: string; tel: string } | null>(null);

  // 배정 인원 동적 목록 (최대 4인)
  const [players, setPlayers] = useState<PlayerSlot[]>([]);
  
  // 모달 및 서브 다이어로그 제어
  const [modalState, setModalState] = useState<ModalState>('NONE');
  const [modalPhone, setModalPhone] = useState('');
  const [modalError, setModalError] = useState('');
  
  // 이용권 선택 시 임시 타겟 회원 데이터
  const [selectedMemberForTicket, setSelectedMemberForTicket] = useState<{ member: Member; isLeader: boolean } | null>(null);

  // 결제 시뮬레이션 상태
  const [paymentState, setPaymentState] = useState<PaymentState>('IDLE');
  const [createdReceipt, setCreatedReceipt] = useState<ReceiptData | null>(null);
  const [authProgress, setAuthProgress] = useState(0);
  const [installmentMonths, setInstallmentMonths] = useState<number>(0);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  // Why(M-05): 결제 대기 취소 직후 지연 도착한 VAN 승인을 자동 망취소(최대 50초)하는 동안
  // 단말기·화면 이탈 잠금(onVanBusyChange)과 재예약 차단을 유지한다.
  const [isLateReversalInFlight, setIsLateReversalInFlight] = useState(false);
  const isLateReversalInFlightRef = useRef(false);

  // 동기식 중복 터치(Double-Tap) 방어, 시퀀스 격리 및 마운트 생존 추적 Ref
  const isSubmittingRef = useRef(false);
  const isPhoneSubmittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const paymentAttemptSeqRef = useRef(0);
  const fetchSlotsSeqRef = useRef(0);
  const fetchedSlotsYmdRef = useRef<string>('');

  // 스크롤 컨테이너 참조용 Ref
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // 0. 활성화된 구역(Zone) 목록 및 상품, 상점 정보 로드
  const [categoryUuid, setCategoryUuid] = useState<string>(''); // 실제 백엔드 카테고리 UUID 저장

  // [BUG-P3-04 & B-02 & M-05 FIX] 예약 선점(loading)·자체 VAN 결제·지연승인 자동 망취소·완료 영수증 표출 중 KioskApp 전역 Idle Timer 동작 차단
  useEffect(() => {
    const isBusy =
      loading ||
      isLateReversalInFlight ||
      paymentState === 'INSERT_WAIT' ||
      paymentState === 'READING' ||
      paymentState === 'DISPATCHING' ||
      paymentState === 'DONE' ||
      createdReceipt !== null;
    onVanBusyChange?.(isBusy);
    return () => {
      onVanBusyChange?.(false);
    };
  }, [loading, isLateReversalInFlight, paymentState, createdReceipt, onVanBusyChange]);

  const effectiveLeaderMemberNo = useMemo(
    () => resolveEffectivePar3LeaderMemberNo(memberNo, players),
    [memberNo, players]
  );

  useEffect(() => {
    let cancelled = false;
    const initData = async () => {
      try {
        const [kioskZones, info, sgConfig] = await Promise.all([
          api.getKioskZones(),
          api.getStoreInfo(),
          api.getShortgameConfig().catch(() => null),
        ]);
        if (cancelled) return;
        if (sgConfig?.is_walk_in_mode || (sgConfig?.is_active === false && sgConfig?.booking_mode === 'WALK_IN_TICKET')) {
          setWalkInConfig(sgConfig);
          return;
        }
        
        setStoreInfo(info);

        // 1. 관리자 구역 매칭(selectedZoneIds) 우선 적용 + 파3 전용 코스 구역 필터링
        const mappedZones = selectedZoneIds.length > 0
          ? kioskZones.filter(z =>
              selectedZoneIds.some(zid => String(zid).toUpperCase() === z.zone_code.toUpperCase())
            )
          : [];

        const par3Zones = kioskZones.filter(z => 
          z.zone_name.includes('Par3') || 
          z.zone_name.includes('PAR3') || 
          z.zone_code.toUpperCase().includes('PAR3') ||
          z.zone_code === 'EAST' || 
          z.zone_code === 'WEST' || 
          z.zone_code === 'COMPLEX'
        );
        const displayZones = mappedZones.length > 0 ? mappedZones : (par3Zones.length > 0 ? par3Zones : kioskZones);
        
        const mainCategory =
          mappedZones[0] ||
          kioskZones.find(z => z.zone_code.toUpperCase() === 'PAR3') ||
          displayZones[0];
        setCategoryUuid(mainCategory ? mainCategory.zone_code : '');
        
        setZones(displayZones);
        if (displayZones.length > 0) {
          setCourse(displayZones[0].zone_code);
        }
      } catch (err) {
        console.error('[Par3Allocation] 초기 설정 조회 실패:', err);
        if (!cancelled) {
          setErrorMsg('초기 설정 정보를 불러오는 데 실패했습니다.');
        }
      } finally {
        if (!cancelled) {
          setWalkInChecked(true);
        }
      }
    };
    initData();
    return () => {
      cancelled = true;
    };
  }, [selectedZoneIds]);

  // Why(W3-A04 / NP-09): 비로그인 진입 후 대표자 인증 또는 화면 내 대표자 교체 시에도
  // 코스·슬롯 상태를 유지한 채 단체 전용 Par3 상품을 재조회하며, walk-in 판별 완료 전 불필요 호출을 방지한다.
  const isWalkInMode = Boolean(walkInConfig?.is_walk_in_mode);
  useEffect(() => {
    if (!walkInChecked || isWalkInMode) return;
    let cancelled = false;
    const loadPar3Products = async () => {
      try {
        const kioskProducts = await api.getProducts(effectiveLeaderMemberNo);
        if (!cancelled) {
          setProducts(kioskProducts);
        }
      } catch (err) {
        console.error('[Par3Allocation] 파3 상품 목록 조회 실패:', effectiveLeaderMemberNo, err);
      }
    };
    void loadPar3Products();
    return () => {
      cancelled = true;
    };
  }, [effectiveLeaderMemberNo, walkInChecked, isWalkInMode]);

  // Why(Par3 Companion Cooldown Fallback): 대표자는 이용권을 쓰고 동반자(다른 회원)가 단독 결제하는 경우
  // 카탈로그의 repurchase_cooldown_active는 대표자 기준이므로, 동반자의 쿨타임 상품 목록을 1회 선조회해
  // 공용 정가 파3 상품으로 자동 폴백한다(쿨타임 파3 상품이 0건이면 Zero-Network Fast-Path).
  useEffect(() => {
    const unpaid = players.filter((p) => !p.use_ticket_id);
    const p0 = unpaid.length === 1 ? unpaid[0] : null;
    const p0No = String(p0?.member_no || '').trim();
    const leaderNo = String(effectiveLeaderMemberNo || '').trim();
    const shouldCheckCompanion = Boolean(
      p0 && p0.is_member && p0No && leaderNo && p0No !== leaderNo && typeof api.checkRepurchaseCooldown === 'function'
    );
    const par3CooldownProdCds = products
      .filter(
        (p) =>
          isKioskChannelProduct(p) &&
          (p.prod_nm.includes('Par3') ||
            p.prod_nm.includes('파3') ||
            p.prod_nm.includes('PAR3') ||
            String(p.logic_type || '').toUpperCase() === 'PAR3') &&
          extractKioskProductCooldownMin(p) > 0
      )
      .map((p) => p.prod_cd);

    if (!shouldCheckCompanion || par3CooldownProdCds.length === 0) {
      setUnpaidCooldownBlockedProdCds((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    let cancelled = false;
    const checkCompanionCooldown = async () => {
      try {
        const res = await api.checkRepurchaseCooldown(
          p0No,
          par3CooldownProdCds.map((prod_cd) => ({ prod_cd, qty: 1 }))
        );
        if (cancelled) return;
        const violated = (res?.violations || []).map((v) => v.prod_cd).filter(Boolean);
        const nextBlocked =
          violated.length > 0 ? violated : res?.blocked ? par3CooldownProdCds : [];
        const nextSorted = Array.from(new Set(nextBlocked)).sort();
        setUnpaidCooldownBlockedProdCds((prev) => {
          if (prev.length === nextSorted.length && prev.every((v, i) => v === nextSorted[i])) {
            return prev;
          }
          return nextSorted;
        });
      } catch (err) {
        console.warn('[Par3Allocation] 동반자 쿨타임 사전 조회 실패:', err);
      }
    };
    void checkCompanionCooldown();
    return () => {
      cancelled = true;
    };
  }, [players, products, effectiveLeaderMemberNo]);

  const getTodayStr = () => {
    return TimeMaster.getKstYmd(TimeMaster.getSyncedDate()).replace(/-/g, '');
  };

  // 1. 슬롯 데이터 불러오기 (SF-M01 & M-03: 코스 전환 시 지연 응답 역전 차단 + 조회 기준일 KST 스냅샷 보존)
  const fetchSlots = useCallback(async () => {
    const targetZone = course || categoryUuid;
    if (!targetZone) return;
    const reqSeq = ++fetchSlotsSeqRef.current;
    const reqYmd = getTodayStr();
    try {
      const res = await api.getPar3Slots(targetZone, reqYmd);
      if (!isMountedRef.current || fetchSlotsSeqRef.current !== reqSeq) return;
      fetchedSlotsYmdRef.current = reqYmd;
      setSlots(res);
      setSelectedSlot(null); // 코스 전환 시 이전 선택 초기화
    } catch {
      if (!isMountedRef.current || fetchSlotsSeqRef.current !== reqSeq) return;
      setErrorMsg('시간 슬롯 정보를 불러오는 데 실패했습니다.');
    }
  }, [categoryUuid, course]);

  useEffect(() => {
    fetchSlots();
  }, [fetchSlots]);

  // [BUG-P3-06] 코스(course) 전환 시 특정 코스 전용 이용권이 새 코스와 호환되지 않으면 자동 해제
  useEffect(() => {
    if (!course) return;
    const curZoneUpper = course.toUpperCase();
    setPlayers(prev =>
      prev.map(p => {
        if (!p.use_ticket_id || !p.ticket_allowed_categories || p.ticket_allowed_categories.length === 0) {
          return p;
        }
        const allowedUpper = p.ticket_allowed_categories.map(c => String(c).toUpperCase());
        const isCompatible =
          allowedUpper.includes('PAR3') ||
          allowedUpper.includes('ALL') ||
          allowedUpper.includes('FACILITY') ||
          allowedUpper.includes('GOLF_PAR3') ||
          allowedUpper.includes(curZoneUpper);
        if (!isCompatible) {
          return {
            ...p,
            use_ticket_id: undefined,
            use_ticket_name: undefined,
            ticket_allowed_categories: undefined,
          };
        }
        return p;
      })
    );
  }, [course]);

  // 2. 예약 가능 최초 슬롯으로 자동 스크롤 포커싱
  useEffect(() => {
    if (slots.length > 0 && scrollContainerRef.current) {
      const container = scrollContainerRef.current;
      const firstAvailableButton = container.querySelector('button:not([disabled])') as HTMLButtonElement;
      if (firstAvailableButton) {
        firstAvailableButton.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }, [slots]);

  // 선점된 파3 예약 ID 추적 (결제 취소/거절 시 즉시 락 해제용)
  const currentHoldResIdRef = useRef<string | null>(null);

  const restoreDefaultVanConfig = useCallback(() => {
    const defaultPort = sanitizeVanPort(resolveDefaultVanPort(settings.providerType), 9099);
    kioskVanClient.setConfig({
      provider: normalizeVanProvider(settings.providerType),
      providerType: settings.providerType || 'KCP',
      terminalId: settings.terminalId || '88010003',
      vcatPort: sanitizeVanPort(settings.vcatPort, defaultPort),
    });
  }, [settings.terminalId, settings.vcatPort, settings.providerType]);

  // 언마운트 시 미완료 보류(HOLD) 예약 해제, VAN 단말기 요청 취소 및 기본 단말기(TID) 설정 원복 클린업
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      paymentAttemptSeqRef.current += 1;
      if (currentHoldResIdRef.current) {
        api.cancelHoldReservation(currentHoldResIdRef.current).catch((cancelErr) => {
          console.warn('[Par3] Unmount hold cancel failed:', cancelErr);
        });
        currentHoldResIdRef.current = null;
      }
      kioskVanClient.cancelCurrentRequest();
      restoreDefaultVanConfig();
    };
  }, [restoreDefaultVanConfig]);

  const getAssignableAssets = useCallback((m?: Member | null, isReplacingLeader = false): MemberAsset[] => {
    const usedCounts = new Map<string, number>();
    players.forEach((p, idx) => {
      if (isReplacingLeader && idx === 0) return;
      if (p.use_ticket_id) {
        usedCounts.set(p.use_ticket_id, (usedCounts.get(p.use_ticket_id) || 0) + 1);
      }
    });

    const curZoneUpper = (course || 'PAR3').toUpperCase();
    const isQrRestricted = m?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false;

    return (m?.assets || []).filter((a) => {
      if (isQrRestricted && isPeriodMembershipAsset(a)) return false;
      if (a.is_assignable === false || isNonAssignableKioskAssetStatus(a)) return false;
      if (typeof a.remain_days === 'number' && a.remain_days < 0) return false;

      // [BUG-P3-02] 파3 이용 가능 카테고리 필터링 (일반 타석 전용 BAY 이용권 오노출 차단)
      if (Array.isArray(a.allowed_categories) && a.allowed_categories.length > 0) {
        const allowedUpper = a.allowed_categories.map(c => String(c).toUpperCase());
        const itemNmUpper = (a.item_name || '').toUpperCase();
        const isNamePar3 = itemNmUpper.includes('PAR3') || itemNmUpper.includes('파3');
        const isAllowedForPar3 =
          allowedUpper.includes('PAR3') ||
          allowedUpper.includes('ALL') ||
          allowedUpper.includes('FACILITY') ||
          allowedUpper.includes('GOLF_PAR3') ||
          allowedUpper.includes(curZoneUpper) ||
          isNamePar3;
        if (!isAllowedForPar3) return false;
      }

      const logicType = (a.logic_type || a.pass_type || '').toUpperCase();
      const alreadyUsed = usedCounts.get(a.member_item_id) || 0;

      if (logicType === 'PERIOD' || logicType === 'MEMBERSHIP') {
        return alreadyUsed === 0;
      }

      const rawRem = a.rem_count ?? a.remain_cnt;
      if (rawRem === null || rawRem === undefined) {
        return alreadyUsed === 0;
      }
      return rawRem - alreadyUsed > 0;
    });
  }, [players, course, settings.qrCouponOnlyMode]);

  // 3. 대표자 마운트 세팅
  useEffect(() => {
    let cancelled = false;
    const setupLeader = async () => {
      // 로그인 회원인 경우 대표자로 즉시 자동 추가
      if (memberNo && memberName) {
        setLoading(true);
        try {
          // 🛡️ QR 쿠폰 전용 인증으로 진입한 경우 api.getMember()로 재조회하면 필터링된 일반 정기권이 복원될 수 있으므로
          // KioskApp에서 전달한 인증 완료 회원 객체(authenticatedMember)를 그대로 신뢰 사용
          const detail =
            authenticatedMember &&
            authenticatedMember.member_no === memberNo &&
            authenticatedMember.auth_channel === 'QR'
              ? authenticatedMember
              : await api.getMember(memberNo);
          if (cancelled) return;
          const isLeaderQrRestricted =
            detail?.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false;
          const leaderSlot: PlayerSlot = {
            id: 'LEADER',
            member_no: memberNo,
            guest_nm: memberName,
            hp_no: detail?.hp || '',
            is_member: true,
            group_id: Number(detail?.group_id ?? authenticatedMember?.group_id) || null,
            gender: detail?.gender ?? authenticatedMember?.gender ?? null,
            discount_rate: isLeaderQrRestricted ? 0 : (detail?.discount_rate || 0),
            use_ticket_id: undefined,
            use_ticket_name: undefined
          };
          setPlayers(prev => (prev.length === 0 ? [leaderSlot] : [leaderSlot, ...prev.slice(1)]));
          
          // 만약 사용 가능한 이용권이 존재하면, 즉석에서 대표자 이용권 자동 매칭 팝업 작동 유도
          const assignable = getAssignableAssets(detail, true);
          if (detail && assignable.length > 0) {
            setSelectedMemberForTicket({ member: { ...detail, assets: assignable }, isLeader: true });
            setModalState('TICKET_SELECT');
          }
        } catch (err) {
          console.error('[Par3Allocation] 대표자 회원 상세 조회 실패 — 인증 세션 정보로 폴백:', memberNo, err);
          if (cancelled) return;
          const fallbackSlot: PlayerSlot = {
            id: 'LEADER',
            member_no: memberNo,
            guest_nm: memberName,
            hp_no: authenticatedMember?.hp || '',
            is_member: true,
            group_id: Number(authenticatedMember?.group_id) || null,
            gender: authenticatedMember?.gender ?? null,
            discount_rate: 0
          };
          setPlayers(prev => (prev.length === 0 ? [fallbackSlot] : [fallbackSlot, ...prev.slice(1)]));
        } finally {
          if (!cancelled) setLoading(false);
        }
      } else {
        // 비회원 대표자 대기
        setPlayers([]);
      }
    };
    setupLeader();
    return () => {
      cancelled = true;
    };
  }, [memberNo, memberName, authenticatedMember, settings.qrCouponOnlyMode]);

  // 휴대폰 번호 포맷팅 (010-1234-5678)
  const formatHp = (num: string) => {
    const cleaned = num.replace(/[^0-9]/g, '');
    if (cleaned.length <= 3) return cleaned;
    if (cleaned.length <= 7) return `${cleaned.slice(0, 3)}-${cleaned.slice(3)}`;
    return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 7)}-${cleaned.slice(7, 11)}`;
  };

  // 모달 텐키 클릭 핸들러
  const handleModalPhoneClick = (num: string) => {
    setModalError('');
    if (modalPhone.length >= 11) return;
    setModalPhone(prev => prev + num);
  };

  const handleModalPhoneBackspace = () => {
    setModalError('');
    setModalPhone(prev => prev.slice(0, -1));
  };

  // 4. 인원 추가 모달 서브밋
  const handlePhoneModalSubmit = async () => {
    if (isPhoneSubmittingRef.current || loading) return;
    if (modalPhone.length < 10) {
      setModalError('올바른 연락처 번호를 입력해 주세요.');
      return;
    }
    
    const formatted = formatHp(modalPhone);
    
    // 이미 등록된 연락처 중복 체크
    const isDup = players.some(p => p.hp_no.replace(/[^0-9]/g, '') === modalPhone);
    if (isDup) {
      setModalError('이미 배정 목록에 추가된 연락처입니다.');
      return;
    }

    if (modalState === 'ADD_GUEST_PHONE') {
      // 4-1. 비회원 동반자 추가
      const newIdx = players.length + 1;
      const companionName = newIdx === 1 ? '대표자' : `동반자${newIdx - 1}`;
      
      const newGuestSlot: PlayerSlot = {
        id: `PLAYER_${Date.now()}`,
        guest_nm: companionName,
        hp_no: formatted,
        is_member: false
      };
      
      setPlayers(prev => [...prev, newGuestSlot]);
      closeModal();
    } 
    else if (modalState === 'ADD_MEMBER_PHONE') {
      // 4-2. 회원 동반자 추가 (검색)
      isPhoneSubmittingRef.current = true;
      setLoading(true);
      setModalError('');
      try {
        const member = await api.getMember(formatted);
        if (member) {
          const memberHpClean = (member.hp || '').replace(/[^0-9]/g, '');
          if (players.some(p => (memberHpClean && (p.hp_no || '').replace(/[^0-9]/g, '') === memberHpClean) || (p.member_no && p.member_no === member.member_no))) {
            setModalError('이미 배정 목록에 등록된 회원입니다.');
            return;
          }
          // 회원 조회 성공
          const isLeaderSlot = players.length === 0;
          const assignable = getAssignableAssets(member, isLeaderSlot);
          if (assignable.length > 0) {
            // 사용 가능한 이용권이 있는 경우 ➔ 이용권 선택 팝업 오픈
            setSelectedMemberForTicket({ member: { ...member, assets: assignable }, isLeader: isLeaderSlot });
            setModalState('TICKET_SELECT');
          } else {
            // 이용권이 없으면 ➔ 바로 추가
            addMemberSlot(member, isLeaderSlot);
          }
        } else {
          setModalError('등록된 회원 정보를 찾을 수 없습니다. 번호를 확인해 주세요.');
        }
      } catch (err: unknown) {
        const lookupErr = err as {
          inactive?: boolean;
          duplicate?: boolean;
          status?: number;
          message?: string;
        } | null;
        if (lookupErr?.inactive || lookupErr?.status === 403 || lookupErr?.duplicate || lookupErr?.status === 409) {
          setModalError(lookupErr?.message || '동일 번호 중복 또는 이용 제한 회원입니다.');
        } else {
          setModalError('회원 조회 중 서버 통신 에러가 발생했습니다.');
        }
      } finally {
        isPhoneSubmittingRef.current = false;
        setLoading(false);
      }
    }
  };

  // 4-3. 3종 통합 회원 인증(MemberAuth) 성공 처리 핸들러 (BUG-M09: 하이픈 유무 무관 숫자 정규화 대조)
  const handleMemberAuthSuccess = useCallback((member: Member) => {
    const memberHpClean = (member.hp || '').replace(/[^0-9]/g, '');
    if (
      players.some(
        p =>
          (memberHpClean && (p.hp_no || '').replace(/[^0-9]/g, '') === memberHpClean) ||
          (p.member_no && p.member_no === member.member_no)
      )
    ) {
      setErrorMsg('이미 배정 목록에 등록된 회원입니다.');
      setModalState('NONE');
      return;
    }

    const isLeaderSlot = players.length === 0;
    const assignable = getAssignableAssets(member, isLeaderSlot);

    if (assignable.length > 0) {
      // 사용 가능한 이용권이 있는 경우 ➔ 이용권 선택 팝업 오픈
      setSelectedMemberForTicket({ member: { ...member, assets: assignable }, isLeader: isLeaderSlot });
      setModalState('TICKET_SELECT');
    } else {
      // 이용권이 없으면 ➔ 바로 추가
      addMemberSlot(member, isLeaderSlot);
      setModalState('NONE');
    }
  }, [players, getAssignableAssets]);

  const addMemberSlot = (member: Member, isLeader: boolean, ticket?: MemberAsset) => {
    const slotId = isLeader ? 'LEADER' : `PLAYER_${Date.now()}`;
    const displayName = member.member_name;
    // Why(SF-H02): setupLeader와 동일하게 QR 쿠폰 전용 인증 동반자는 본인 확인 없이 회원 등급할인이 적용되지 않도록 0% 강제
    const isQrRestricted = member.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false;

    const newSlot: PlayerSlot = {
      id: slotId,
      member_no: member.member_no,
      guest_nm: displayName,
      hp_no: formatHp(member.hp),
      is_member: true,
      group_id: Number(member.group_id) || null,
      gender: member.gender ?? null,
      discount_rate: isQrRestricted ? 0 : (member.discount_rate || 0),
      use_ticket_id: ticket?.member_item_id,
      use_ticket_name: ticket?.item_name,
      ticket_allowed_categories: ticket?.allowed_categories
    };

    if (isLeader) {
      setPlayers(prev => (prev.length === 0 ? [newSlot] : [newSlot, ...prev.filter(p => p.id !== 'LEADER' && p.member_no !== member.member_no)]));
    } else {
      setPlayers(prev => [...prev, newSlot]);
    }
    closeModal();
  };

  const closeModal = () => {
    setModalState('NONE');
    setModalPhone('');
    setModalError('');
    setSelectedMemberForTicket(null);
  };

  // 슬롯 인원 삭제
  const handleRemovePlayer = (id: string) => {
    setPlayers(prev => prev.filter(p => p.id !== id));
  };

  // 선택된 코스에 매칭되는 파3 상품 엔티티 조회 (단가, prod_cd, vat_yn, 단말기 라우팅용)
  const getMatchedCourseProduct = useCallback((): Product | null => {
    return selectPreferredPar3CourseProduct({
      products,
      zones,
      course,
      players,
      catalogLeaderMemberNo: effectiveLeaderMemberNo,
      cooldownBlockedProdCds: unpaidCooldownBlockedProdCds,
    });
  }, [zones, course, products, players, effectiveLeaderMemberNo, unpaidCooldownBlockedProdCds]);

  const matchedCourseProduct = getMatchedCourseProduct();
  const isMatchedCourseTargetGroupExclusive = isKioskTargetGroupExclusiveProduct(matchedCourseProduct);
  const matchedCourseTargetGroupBadge = formatKioskTargetGroupBadge(matchedCourseProduct);

  // 인당 코스 일반 기준 요금 산출
  const getCoursePriceLabel = () => {
    const matchedProd = matchedCourseProduct;
    if (matchedProd) {
      const price = (matchedProd.sale_price && matchedProd.sale_price > 0)
        ? matchedProd.sale_price
        : (matchedProd.standard_price || 0);
      if (price > 0) return price;
    }

    // 백엔드 상품 미등록 시 폴백 로직
    const isComplex =
      course.toLowerCase().includes('complex') ||
      (selectedSlot?.course_nm || '').includes('복합') ||
      (selectedSlot?.course_nm || '').includes('18');
    return isComplex ? 45000 : 30000;
  };

  // [BUG-P3-03 & H-2] 개별 플레이어 결제 요금 계산 (이용권 사용 시 0원, 단체 전용 상품은 등급할인 0원, 일반 상품만 회원 등급 할인 반영)
  const calculatePlayerPrice = (p: PlayerSlot, baseUnitPrice: number): number => {
    if (p.use_ticket_id) return 0;
    if (isMatchedCourseTargetGroupExclusive) return baseUnitPrice;
    if (p.is_member && p.discount_rate && p.discount_rate > 0) {
      const rawRate = Number(p.discount_rate);
      const ratePct = rawRate > 0 && rawRate < 1 ? rawRate * 100 : rawRate;
      const clampedPct = Math.min(100, Math.max(0, ratePct));
      // Why(L-04): PaymentTerminal·LockerExtend·summarizeKioskCart와 동일하게 Math.round로 1원 반올림 기준을 통일한다.
      const discAmt = Math.round((baseUnitPrice * clampedPct) / 100);
      return Math.max(0, baseUnitPrice - discAmt);
    }
    return baseUnitPrice;
  };

  // 최종 결제 금액 연산 (이용권 사용자는 요금 ₩0, 회원 등급 할인 반영)
  const calculateTotalAmount = () => {
    const unitPrice = getCoursePriceLabel();
    let sum = 0;
    players.forEach(p => {
      sum += calculatePlayerPrice(p, unitPrice);
    });
    return sum;
  };

  const calculateTotalGradeDiscount = () => {
    const unitPrice = getCoursePriceLabel();
    let discSum = 0;
    players.forEach(p => {
      if (!p.use_ticket_id) {
        discSum += Math.max(0, unitPrice - calculatePlayerPrice(p, unitPrice));
      }
    });
    return discSum;
  };

  const currentTotalAmount = calculateTotalAmount();

  useEffect(() => {
    if (currentTotalAmount < MIN_INSTALLMENT_AMOUNT && installmentMonths !== 0) {
      setInstallmentMonths(0);
    }
  }, [currentTotalAmount, installmentMonths]);

  // 파3 예약 최종 확정 및 결제창 전환
  const handleConfirmBooking = async () => {
    if (isSubmittingRef.current || loading || isLateReversalInFlightRef.current) return;
    if (!selectedSlot) {
      setErrorMsg('원하시는 티오프 시간대를 선택해 주세요.');
      return;
    }
    // Why(M-03): 슬롯 선택 후 지체되어 자정이 경과했거나 이동 준비시간(10분) 컷오프를 지난 경우
    // 익일 동시각 오예약·임박 선점 실패를 막기 위해 최신 KST 시각 기준으로 즉시 재검증한다.
    const PAR3_PREP_CUTOFF_MS = 600_000;
    const nowConfirmDate = TimeMaster.getSyncedDate();
    const curYmdCompact = TimeMaster.getKstYmd(nowConfirmDate).replace(/-/g, '');
    if (fetchedSlotsYmdRef.current && fetchedSlotsYmdRef.current !== curYmdCompact) {
      setErrorMsg('날짜가 변경되어 예약 시간표를 새로고침했습니다. 원하시는 시간대를 다시 선택해 주세요.');
      void fetchSlots();
      return;
    }
    const todayYmdHyphen = TimeMaster.getKstYmd(nowConfirmDate);
    const cutoffNowDate = new Date(nowConfirmDate.getTime() + PAR3_PREP_CUTOFF_MS);
    const cutoffYmdHyphen = TimeMaster.getKstYmd(cutoffNowDate);
    const cutoffHourMin =
      cutoffYmdHyphen > todayYmdHyphen ? '2400' : TimeMaster.getKstHhMm(cutoffNowDate);
    const selectedSlotClean = String(selectedSlot.time || '').replace(':', '');
    if (selectedSlotClean && selectedSlotClean < cutoffHourMin) {
      setSelectedSlot(null);
      setErrorMsg('선택하신 티오프 시간은 이동 준비시간(10분) 마감으로 예약할 수 없습니다. 다음 시간대를 선택해 주세요.');
      void fetchSlots();
      return;
    }
    if (players.length === 0) {
      setErrorMsg('최소 1명 이상의 대표자(또는 동반자)를 배정 인원 목록에 추가해 주세요.');
      return;
    }

    const totalAmount = calculateTotalAmount();
    const matchedProd = getMatchedCourseProduct();
    const par3Eligibility = evaluatePar3BookingProductEligibility(
      matchedProd,
      players,
      TimeMaster.getSyncedDate(),
      effectiveLeaderMemberNo,
      unpaidCooldownBlockedProdCds
    );
    if (!par3Eligibility.allowed) {
      setErrorMsg(
        par3Eligibility.message ||
          '선택하신 파3 상품은 현재 이용 자격이 충족되지 않아 결제를 진행할 수 없습니다.'
      );
      return;
    }

    isSubmittingRef.current = true;
    setLoading(true);
    setErrorMsg('');

    // 백엔드 preoccupy 페이로드 포맷 빌드
    const leaderSlot = players[0];
    const companionsSlots = players.slice(1);

    const leaderPayload: KioskCompanionItem = {
      member_no: leaderSlot.member_no || undefined,
      guest_nm: leaderSlot.guest_nm,
      hp_no: leaderSlot.hp_no,
      is_member: leaderSlot.is_member,
      use_ticket_id: leaderSlot.use_ticket_id || undefined
    };

    const companionsPayload: KioskCompanionItem[] = companionsSlots.map(c => ({
      member_no: c.member_no || undefined,
      guest_nm: c.guest_nm,
      hp_no: c.hp_no,
      is_member: c.is_member,
      use_ticket_id: c.use_ticket_id || undefined
    }));

    try {
      const unpaidForCd = players.filter((p) => !p.use_ticket_id);
      if (
        matchedProd &&
        extractKioskProductCooldownMin(matchedProd) > 0 &&
        unpaidForCd.length === 1 &&
        typeof api.checkRepurchaseCooldown === 'function'
      ) {
        const liveCd = await api.checkRepurchaseCooldown(unpaidForCd[0].member_no, [
          { prod_cd: matchedProd.prod_cd, qty: 1 },
        ]);
        if (!isMountedRef.current) return;
        if (liveCd.blocked) {
          const violatedCds = (liveCd.violations || []).map((v) => v.prod_cd).filter(Boolean);
          const toAdd = violatedCds.length > 0 ? violatedCds : [matchedProd.prod_cd];
          setUnpaidCooldownBlockedProdCds((prev) => Array.from(new Set([...prev, ...toAdd])).sort());
          setErrorMsg(
            liveCd.message || '재구매 보류시간 중입니다. 일반 상품 또는 잠시 후 다시 시도해 주세요.'
          );
          setLoading(false);
          return;
        }
      }
      const targetZone = course || categoryUuid;
      const res = await api.bookPar3Course(
        targetZone,
        getTodayStr(),
        selectedSlot.time,
        totalAmount,
        leaderPayload,
        companionsPayload,
        matchedProd?.prod_cd
      );

      if (res.success && res.res_id) {
        // 🛡️ [B-02 FIX] bookPar3Course 응답 대기 중 화면이 언마운트되었으면 즉시 HOLD 예약을 해제하고 VAN 기동을 차단한다.
        if (!isMountedRef.current) {
          await api.cancelHoldReservation(res.res_id).catch((cancelErr) => {
            console.warn('[Par3] Unmounted hold release failed:', cancelErr);
          });
          return;
        }
        currentHoldResIdRef.current = res.res_id;
        // 예약 선점 성공 -> 서버가 확정 산출한 pay_amt(res.price)가 있으면 최우선 사용하여 실물 VAN 단말기 승인 진입
        const serverValidatedAmt = typeof res.price === 'number' && res.price >= 0 ? res.price : totalAmount;
        await runRealCardPayment(res.res_id, serverValidatedAmt);
      } else {
        if (!isMountedRef.current) return;
        setErrorMsg(res.message);
        setLoading(false);
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setErrorMsg(
        err instanceof Error && err.message
          ? err.message
          : '예약 처리 중 오류가 발생했습니다.'
      );
      setLoading(false);
    } finally {
      isSubmittingRef.current = false;
    }
  };

  // 3단계 실물 VAN 카드 결제 승인 연동
  const runRealCardPayment = async (resId: string, amount: number) => {
    const attemptSeq = ++paymentAttemptSeqRef.current;
    const matchedProd = getMatchedCourseProduct();
    const prodCd = matchedProd?.prod_cd;
    const isTaxFree = matchedProd?.vat_yn === 'N';
    const vat = isTaxFree ? 0 : Math.round(amount / 11);

    // 만약 전원 이용권 사용 등으로 최종 결제금액이 ₩0 이라면 카드 리더기 연출 생략하고 즉시 승인!
    // (await 체인을 유지하여 확정 웹훅 완료 전까지 isSubmittingRef 잠금이 해제되지 않도록 방어)
    if (amount === 0) {
      setPaymentState('DISPATCHING');
      setAuthProgress(50);
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq) {
        await api.cancelHoldReservation(resId).catch((cancelErr) => {
          console.warn('[Par3] Zero-amount stale attempt hold release failed:', cancelErr);
        });
        if (currentHoldResIdRef.current === resId) {
          currentHoldResIdRef.current = null;
        }
        return;
      }
      setAuthProgress(100);
      const hasTicketPlayer = players.some((p) => Boolean(p.use_ticket_id));
      const zeroPayMethod = hasTicketPlayer ? 'MEMBERSHIP_TICKET' : 'COUPON';
      await executeConfirmWebhook(resId, 0, zeroPayMethod, undefined, {
        prodCd,
        gradeDiscountAmount: calculateTotalGradeDiscount(),
      });
      return;
    }

    setPaymentState('INSERT_WAIT');
    setAuthProgress(20);

    try {
      // [Layer 1 Pre-Flight Gate] VAN 리더기 활성화 전 백엔드 온라인 가용성 검증
      if (typeof api.verifyBackendReadyForPayment === 'function') {
        const preflight = await api.verifyBackendReadyForPayment();
        if (!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq) {
          await api.cancelHoldReservation(resId).catch((cancelErr) => {
            console.warn('[Par3] Preflight stale hold release failed:', cancelErr);
          });
          if (currentHoldResIdRef.current === resId) {
            currentHoldResIdRef.current = null;
          }
          return;
        }
        if (preflight && preflight.ready === false) {
          await api.cancelHoldReservation(resId).catch((cancelErr) => {
            console.warn('[Par3] Preflight failed hold release error:', cancelErr);
          });
          currentHoldResIdRef.current = null;
          fetchSlots();
          setErrorMsg(preflight.message || '전산 서버와 통신이 원활하지 않아 결제를 시작할 수 없습니다.');
          resetPaymentState();
          return;
        }
      }

      // [C-4] 다중 사업자/서브가맹점 단말기 라우팅(resolveTerminalRoute) 정합 인자 전달 및 422 Fail-Fast 차단
      let routedTerminalId: string | undefined = undefined;
      const mainProvider = normalizeVanProvider(settings.providerType);
      let routedProvider = mainProvider;
      let routedPort = sanitizeVanPort(
        settings.vcatPort,
        sanitizeVanPort(resolveDefaultVanPort(settings.providerType), 9099)
      );
      const businessUnitType = matchedProd?.business_unit_type || 'MAIN';
      const businessMerchantId = matchedProd?.business_merchant_id || 'MAIN';
      const proIdStr = matchedProd?.pro_id ? String(matchedProd.pro_id) : null;
      const isSubMerchant =
        ['PRO', 'SUB', 'LESSON', 'FNB'].includes(String(businessUnitType).toUpperCase()) ||
        (Boolean(businessMerchantId) && businessMerchantId !== 'MAIN') ||
        Boolean(proIdStr);

      if (typeof api.resolveTerminalRoute === 'function') {
        const routeRes = await api.resolveTerminalRoute(
          settings.deviceId,
          businessMerchantId,
          businessUnitType,
          proIdStr
        );
        if (!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq) {
          await api.cancelHoldReservation(resId).catch((cancelErr) => {
            console.warn('[Par3] Route stale hold release failed:', cancelErr);
          });
          if (currentHoldResIdRef.current === resId) {
            currentHoldResIdRef.current = null;
          }
          return;
        }
        if (
          !routeRes ||
          routeRes.error ||
          routeRes.status === 422 ||
          routeRes.success === false ||
          (isSubMerchant && !routeRes.terminal_id)
        ) {
          await api.cancelHoldReservation(resId).catch((cancelErr) => {
            console.warn('[Par3] Route invalid hold release failed:', cancelErr);
          });
          currentHoldResIdRef.current = null;
          fetchSlots();
          setErrorMsg(routeRes?.message || '결제 단말기 가맹점 라우팅 설정 오류로 결제를 진행할 수 없습니다.');
          resetPaymentState();
          return;
        }
        if (routeRes.terminal_id) {
          routedTerminalId = routeRes.terminal_id;
          const rawRouteProvider = String(routeRes.van_provider || routeRes.provider_type || settings.providerType || 'KCP');
          routedProvider = normalizeVanProvider(rawRouteProvider);
          const routeDefaultPort = sanitizeVanPort(resolveDefaultVanPort(rawRouteProvider), 9099);
          // Why(W1-06b / AUD-H04 대칭): 이종 서브 VAN에서 vcat_port 미지정 시 메인 매장 포트로 오폴백하지 않고
          // 해당 VAN 기본 포트(routeDefaultPort)를 사용하며, 스냅샷(routedProvider/routedPort)을 망취소에도 전달한다.
          const rawRoutePort = routeRes.vcat_port;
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
            providerType: rawRouteProvider,
            vcatPort: routedPort,
            terminalId: routeRes.terminal_id,
          });
        }
      }

      const effectiveInstallmentMonths = amount >= MIN_INSTALLMENT_AMOUNT ? installmentMonths : 0;

      const approval = await kioskVanClient.requestCardPayment(
        {
          amount,
          vatAmount: vat,
          taxFreeAmount: isTaxFree ? amount : 0,
          isTaxFree,
          installmentMonths: effectiveInstallmentMonths,
          terminalId: routedTerminalId,
          timeoutSeconds: KIOSK_VAN_APPROVAL_TIMEOUT_SEC,
        },
        (vanState) => {
          if (!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq) return;
          if (vanState === 'READY' || vanState === 'WAITING_CARD') {
            setPaymentState('INSERT_WAIT');
            setAuthProgress(20);
          } else if (vanState === 'REQUESTING') {
            setPaymentState('READING');
            setAuthProgress(60);
          } else if (vanState === 'APPROVED') {
            setPaymentState('DISPATCHING');
            setAuthProgress(90);
          }
        }
      );

      if (!approval.success) {
        await api.cancelHoldReservation(resId).catch((cancelErr) => {
          console.warn('[Par3] Declined payment hold release failed:', cancelErr);
        });
        if (currentHoldResIdRef.current === resId) {
          currentHoldResIdRef.current = null;
        }
        if (!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq) return;
        fetchSlots();
        setErrorMsg(approval.error_message || '카드 결제가 거절되었습니다.');
        resetPaymentState();
        return;
      }

      // Why(SF-H01): 고객 취소(handleCancelInsertWait)/실패모의/언마운트 이후 지연 도착한 VAN 승인은
      // 이미 해제된 HOLD(resId)로 웹훅 확정하지 않고 즉시 자동 망취소(rollbackVanApprovalIfNeeded)를 수행하며,
      // 화면 마운트 상태에서 망취소 실패/예외 발생 시 이중 과금 방지를 위해 환불 안내 경고를 명시 표출한다.
      if (!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq) {
        const lateAuthCode = String(approval.auth_code || approval.apprNo || '').trim();
        const isUnmounted = !isMountedRef.current;
        let rollbackSucceeded: boolean | null = null;
        if (lateAuthCode && amount > 0) {
          const lateTid = approval.terminal_id || routedTerminalId || settings.terminalId || '';
          isLateReversalInFlightRef.current = true;
          if (isMountedRef.current) {
            setIsLateReversalInFlight(true);
            onVanBusyChange?.(true);
          }
          PaymentOutboxManager.recordWalInFlight({
            storeCd: api.getStoreCd(),
            terminalId: lateTid,
            authCode: lateAuthCode,
            vanTrNo: approval.van_tr_no,
            amount,
            purpose: isUnmounted ? 'PAR3_UNMOUNT_AUTO_REVERSAL' : 'PAR3_CANCELLED_LATE_APPROVAL_REVERSAL',
            payload: {
              res_id: resId,
              member_no: players[0]?.member_no || memberNo || null,
              prod_cd: prodCd || `PAR3_${course || 'COURSE'}`,
              approved_at: approval.approved_at || '',
            },
          });
          try {
            rollbackSucceeded = await rollbackVanApprovalIfNeeded(
              resId,
              amount,
              {
                ...approval,
                auth_code: lateAuthCode,
                apprNo: lateAuthCode,
                terminal_id: lateTid,
                van_provider: approval.van_provider ?? routedProvider,
                vcat_port: approval.vcat_port ?? routedPort,
                prodCd,
              },
              isUnmounted ? '화면 이탈 후 지연 승인 자동 망취소' : '결제 취소 후 지연 승인 자동 망취소'
            );
          } catch (rollbackErr) {
            console.error('[Par3] Late approval rollback threw:', rollbackErr);
            rollbackSucceeded = false;
          } finally {
            isLateReversalInFlightRef.current = false;
            if (isMountedRef.current) setIsLateReversalInFlight(false);
            else onVanBusyChange?.(false);
          }
        }
        await api.cancelHoldReservation(resId).catch((cancelErr) => {
          console.warn('[Par3] Late approval stale hold release failed:', cancelErr);
        });
        if (currentHoldResIdRef.current === resId) {
          currentHoldResIdRef.current = null;
        }
        if (isMountedRef.current && lateAuthCode && amount > 0) {
          setErrorMsg(
            rollbackSucceeded === true
              ? '결제 취소 직후 승인된 카드 결제가 자동으로 취소 처리되었습니다.'
              : '결제 취소 직후 카드 승인이 지연 완료되었으나 자동 취소에 실패하여 긴급 환불 접수되었습니다. 승인 영수증 지참 후 프런트에 문의해 주세요.'
          );
        }
        return;
      }

      if (approval.auth_code && amount > 0) {
        PaymentOutboxManager.recordWalInFlight({
          storeCd: api.getStoreCd(),
          terminalId: approval.terminal_id || routedTerminalId || settings.terminalId || '',
          authCode: approval.auth_code,
          vanTrNo: approval.van_tr_no,
          amount,
          purpose: 'WEBHOOK_CONFIRM',
          endpoint: '/v1/kiosk/payment-webhook',
          payload: {
            res_id: resId,
            member_no: players[0]?.member_no || memberNo || null,
            product_name: matchedProd?.prod_nm || `Par3 ${course || 'COURSE'}`,
            issuer_name: approval.issuer_name || '',
            card_no_masked: approval.card_no_masked || '',
            approved_at: approval.approved_at || '',
          },
        });
      }

      setAuthProgress(100);
      const committedPar3Tid = approval.terminal_id || routedTerminalId || settings.terminalId || '';
      await executeConfirmWebhook(
        resId,
        amount,
        approval.auth_code,
        approval.card_no_masked,
        {
          ...approval,
          terminal_id: committedPar3Tid,
          van_provider: approval.van_provider ?? routedProvider,
          vcat_port: approval.vcat_port ?? routedPort,
          prodCd,
          gradeDiscountAmount: calculateTotalGradeDiscount(),
        }
      );
    } catch (err: unknown) {
      await api.cancelHoldReservation(resId).catch((cancelErr) => {
        console.warn('[Par3] Payment error hold release failed:', cancelErr);
      });
      if (currentHoldResIdRef.current === resId) {
        currentHoldResIdRef.current = null;
      }
      if (!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq) return;
      fetchSlots();
      const errMsg = err instanceof Error ? err.message : '단말기 통신 오류가 발생했습니다.';
      setErrorMsg(`[결제 실패]: ${errMsg}`);
      resetPaymentState();
    }
  };

  const rollbackVanApprovalIfNeeded = async (
    resId: string,
    amount: number,
    vanResult?: (Partial<CardApprovalResult> & { prodCd?: string }) | null,
    reason?: string
  ): Promise<boolean | null> => {
    const authCodeStr = String(vanResult?.apprNo || vanResult?.auth_code || '').trim();
    if (
      !vanResult ||
      amount <= 0 ||
      !authCodeStr ||
      authCodeStr.startsWith('FREE-') ||
      authCodeStr.startsWith('POINT-') ||
      authCodeStr.startsWith('MEMBERSHIP') ||
      (vanResult.amount !== undefined && vanResult.amount <= 0)
    ) {
      if (authCodeStr) {
        PaymentOutboxManager.removeByAuthCode(authCodeStr, api.getStoreCd());
      }
      return null;
    }
    const matchedProd = getMatchedCourseProduct();
    const isTaxFree = matchedProd?.vat_yn === 'N';
    const cancelAmt = vanResult.amount || amount;
    const cancelVat = isTaxFree ? 0 : Math.round(cancelAmt / 11);
    const resolvedProdCd = vanResult.prodCd || matchedProd?.prod_cd || `PAR3_${course || 'COURSE'}`;
    // 🛡️ [AUD-H02 FIX] 언마운트 restoreDefaultVanConfig() 이후에도 원거래 van_provider/vcat_port/terminal_id로
    // 무상태 격리 망취소 및 DLQ 백업을 수행하도록 executeKioskAutoReversal 단일 엔진으로 통합
    const normalizedApproval: CardApprovalResult = {
      success: true,
      auth_code: authCodeStr,
      apprNo: authCodeStr,
      approved_at: vanResult.approved_at || '',
      card_no_masked: vanResult.card_no_masked || '',
      issuer_name: vanResult.issuer_name || '',
      acquirer_name: vanResult.acquirer_name || '',
      terminal_id: vanResult.terminal_id || settings.terminalId || '',
      amount: cancelAmt,
      installment_months: vanResult.installment_months || 0,
      van_tr_no: vanResult.van_tr_no,
      van_provider: vanResult.van_provider,
      vcat_port: vanResult.vcat_port,
    };
    const rev = await executeKioskAutoReversal({
      cardApproval: normalizedApproval,
      payAmount: cancelAmt,
      reason: reason || `Par3 webhook failed (resId=${resId})`,
      isTaxFree,
      vat: cancelVat,
      terminalId: normalizedApproval.terminal_id,
      storeCd: api.getStoreCd(),
      memberNo: players[0]?.member_no || memberNo || null,
      prodCd: resolvedProdCd,
    });
    return rev.reversalAttempted ? rev.success : null;
  };

  const executeConfirmWebhook = async (
    resId: string,
    amount: number,
    authNo?: string,
    cardMasked?: string,
    vanResult?: Partial<CardApprovalResult> & {
      prodCd?: string;
      gradeDiscountAmount?: number;
      usedPoints?: number;
    },
    usedPoints: number = 0
  ) => {
    try {
      const matchedProd = getMatchedCourseProduct();
      const webhookOptions = {
        ...(vanResult || {}),
        prodCd: vanResult?.prodCd || matchedProd?.prod_cd,
        gradeDiscountAmount: vanResult?.gradeDiscountAmount ?? calculateTotalGradeDiscount(),
        usedPoints: vanResult?.usedPoints ?? usedPoints ?? 0,
      };
      const parseConfirmResult = (
        rawRes: boolean | { success?: boolean; message?: string }
      ): { ok: boolean; message?: string } => {
        if (typeof rawRes === 'boolean') return { ok: rawRes };
        return { ok: Boolean(rawRes?.success), message: rawRes?.message };
      };
      const confirmRes = await api.confirmKioskPaymentWebhook(
        resId,
        amount,
        amount === 0 ? 'TICKET' : 'CARD',
        webhookOptions
      );
      const parsedConfirm = parseConfirmResult(confirmRes);
      const isSuccess = parsedConfirm.ok;

      if (isSuccess) {
        if (authNo && amount > 0) {
          PaymentOutboxManager.removeByAuthCode(authNo, api.getStoreCd());
        }
        currentHoldResIdRef.current = null;
        const selectedZoneName = zones.find(z => z.zone_code === course)?.zone_name || course;
        const formattedDate = TimeMaster.formatKstDateTime(TimeMaster.getSyncedDate());
        // Why(L-02 / SSOT): Math.random() 난수 승인번호 합성을 금지하고 비카드 식별 태그(NONVAN-)만 사용
        const validApprNo = authNo || (amount === 0 ? 'MEMBERSHIP_TICKET' : `NONVAN-${resId}`);

        // [BUG-P3-06] 영수증 DTO 주입 (하드코딩 주소/전화번호 제거, api.getStoreInfo 동적 데이터 사용)
        setCreatedReceipt({
          branchNm: storeInfo?.store_nm || 'GOLFOS',
          address: storeInfo?.address || '',
          tel: storeInfo?.tel || '',
          tradeDate: formattedDate,
          apprNo: validApprNo,
          cardNo: cardMasked,
          cardIssuer: vanResult?.issuer_name,
          terminalId: vanResult?.terminal_id,
          installmentMonths: vanResult?.installment_months ?? 0,
          prodNm: `Par3 ${selectedZoneName} 코스 [${selectedSlot?.time}]`,
          partySize: players.length,
          totalAmount: amount,
          resId: resId,
          vatYn: matchedProd?.vat_yn || (selectedSlot as { vat_yn?: string } | null)?.vat_yn,
        });

        setPaymentState('DONE');
      } else {
        const apiWebhookDetail =
          typeof api.getLastWebhookError === 'function' ? api.getLastWebhookError() : null;
        const confirmErrMessage = parsedConfirm.message || apiWebhookDetail || 'Par3 webhook returned false';
        const rollbackSucceeded = await rollbackVanApprovalIfNeeded(resId, amount, vanResult, confirmErrMessage);
        try {
          const holdCancelRes = await api.cancelHoldReservation(resId);
          if (holdCancelRes && holdCancelRes.success === false) {
            console.warn('[Par3] Post-webhook failure hold cancel returned false:', holdCancelRes.message);
            recordKioskBlackBox('API_ERROR', `[PAR3_HOLD_RELEASE_FAIL] res_id=${resId}`, holdCancelRes.message);
          }
        } catch (cancelErr: unknown) {
          console.warn('[Par3] Post-webhook failure hold cancel threw:', cancelErr);
          recordKioskBlackBox(
            'API_ERROR',
            `[PAR3_HOLD_RELEASE_ERR] res_id=${resId}`,
            cancelErr instanceof Error ? cancelErr.message : String(cancelErr)
          );
        }
        currentHoldResIdRef.current = null;
        if (!isMountedRef.current) return;
        fetchSlots();
        const detailSuffix = apiWebhookDetail ? ` (${apiWebhookDetail})` : '';
        setErrorMsg(
          rollbackSucceeded === false
            ? '카드 승인은 완료되었으나 단말기 자동 취소에 실패하여 긴급 환불 접수되었습니다. 승인 영수증 지참 후 프런트에 문의해 주세요.'
            : `결제 웹훅 승인 처리에 실패하여 카드 승인이 자동 취소되었습니다.${detailSuffix}`
        );
        resetPaymentState();
      }
    } catch (err: unknown) {
      const errMessage = err instanceof Error && err.message ? err.message : 'Par3 webhook exception';
      const rollbackSucceeded = await rollbackVanApprovalIfNeeded(resId, amount, vanResult, errMessage);
      try {
        const holdCancelRes = await api.cancelHoldReservation(resId);
        if (holdCancelRes && holdCancelRes.success === false) {
          console.warn('[Par3] Webhook exception hold cancel returned false:', holdCancelRes.message);
          recordKioskBlackBox('API_ERROR', `[PAR3_HOLD_RELEASE_FAIL] res_id=${resId}`, holdCancelRes.message);
        }
      } catch (cancelErr: unknown) {
        console.warn('[Par3] Webhook exception hold cancel threw:', cancelErr);
        recordKioskBlackBox(
          'API_ERROR',
          `[PAR3_HOLD_RELEASE_ERR] res_id=${resId}`,
          cancelErr instanceof Error ? cancelErr.message : String(cancelErr)
        );
      }
      currentHoldResIdRef.current = null;
      if (!isMountedRef.current) return;
      fetchSlots();
      setErrorMsg(
        rollbackSucceeded === false
          ? '카드 승인은 완료되었으나 단말기 자동 취소에 실패하여 긴급 환불 접수되었습니다. 승인 영수증 지참 후 프런트에 문의해 주세요.'
          : '결제 서버 통신 중 오류가 발생하여 카드 승인이 자동 취소되었습니다.'
      );
      resetPaymentState();
    }
  };

  const resetPaymentState = () => {
    restoreDefaultVanConfig();
    setPaymentState('IDLE');
    setCreatedReceipt(null);
    setLoading(false);
  };

  // 모의 결제 실패 강제 트리거 (QA용) 및 단말기 요청 즉시 중단
  const handleSimulateFail = (reason: string) => {
    paymentAttemptSeqRef.current += 1;
    kioskVanClient.cancelCurrentRequest();
    if (currentHoldResIdRef.current) {
      api.cancelHoldReservation(currentHoldResIdRef.current).catch((cancelErr) => {
        console.warn('[Par3] Simulate fail hold release failed:', cancelErr);
      });
      currentHoldResIdRef.current = null;
      fetchSlots();
    }
    setErrorMsg(`[결제 실패 모의]: ${reason}`);
    resetPaymentState();
  };

  // 고객 직접 결제 대기 취소 (INSERT_WAIT 단계)
  const handleCancelInsertWait = () => {
    paymentAttemptSeqRef.current += 1;
    kioskVanClient.cancelCurrentRequest();
    if (currentHoldResIdRef.current) {
      api.cancelHoldReservation(currentHoldResIdRef.current).catch((cancelErr) => {
        console.warn('[Par3] Cancel wait hold release failed:', cancelErr);
      });
      currentHoldResIdRef.current = null;
      fetchSlots();
    }
    resetPaymentState();
  };

  // 영수증 인쇄 완료 후 최종 메인화면 이전 처리 (결제/인쇄 완료되었으므로 VAN 잠금 즉시 해제 후 메인 복귀)
  const handleReceiptClose = () => {
    onVanBusyChange?.(false);
    resetPaymentState();
    onCancel();
  };

  // [Shortgame WALK_IN_TICKET] 줄서기 입장권 발권 모드일 때(휴장 안내 포함) 전용 키오스크 발권 화면 렌더
  if (walkInConfig?.is_walk_in_mode || (walkInConfig?.is_active === false && walkInConfig?.booking_mode === 'WALK_IN_TICKET')) {
    return (
      <ShortgameWalkinKiosk
        initialConfig={walkInConfig}
        authenticatedMember={authenticatedMember}
        faceTerminalEnabled={faceTerminalEnabled}
        requireConfirmModal={requireConfirmModal}
        autoSubmitPhone8={autoSubmitPhone8}
        autoSubmitPhoneDelayMs={autoSubmitPhoneDelayMs}
        isBarrierFreeActive={isBarrierFreeActive}
        kioskFaceDetectedSignal={kioskFaceDetectedSignal}
        onAuthCenterHud={onAuthCenterHud}
        onClearAuthCenterHud={onClearAuthCenterHud}
        lang={lang}
        onVanBusyChange={onVanBusyChange}
        onSimulateDemoAutoFace={onSimulateDemoAutoFace}
        onCancel={onCancel}
      />
    );
  }

  return (
    <div 
      className="kiosk-ultra-container" 
      data-layout="fixed"
      style={{
        width: '100%',
        flex: 1,
        minHeight: 0,
        maxHeight: '1920px', 
        boxSizing: 'border-box',
        padding: '30px 48px 140px 48px',
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
        background: 'linear-gradient(135deg, #f8f9fa 0%, #ffffff 100%)',
        color: 'var(--kiosk-ink, #0F241D)',
        overflow: 'hidden', 
        position: 'relative'
      }}
    >
      {/* 상단 타이틀 영역 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: '80px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{
            background: 'var(--kiosk-canvas, #F5F3EC)',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            padding: '12px',
            borderRadius: '18px'
          }}>
            <Calendar size={34} style={{ color: 'var(--kiosk-ink, #0F241D)' }} />
          </div>
          <div>
            <h2 style={{ fontSize: '30px', fontWeight: 900, letterSpacing: '-1px', color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>파3 미니 라운딩 실시간 배정</h2>
            <p style={{ fontSize: '15px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600, marginTop: '4px', margin: 0 }}>
              이용하실 코스와 티오프 타임을 선택하고 예약자 정보를 기입해 주십시오.
            </p>
          </div>
        </div>
        <button 
          type="button"
          disabled={loading || paymentState !== 'IDLE'}
          onClick={onCancel}
          style={{
            background: 'var(--kiosk-canvas, #F5F3EC)',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            color: 'var(--kiosk-ink, #0F241D)',
            padding: '10px 24px',
            fontSize: '16px',
            fontWeight: 800,
            borderRadius: '999px',
            cursor: loading || paymentState !== 'IDLE' ? 'not-allowed' : 'pointer',
            opacity: loading || paymentState !== 'IDLE' ? 0.5 : 1,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: '0 2px 8px rgba(0,0,0,0.02)'
          }}
        >
          <ArrowLeft size={18} />
          돌아가기
        </button>
      </div>

      {/* 에러 메시지 */}
      {errorMsg && (
        <div 
          style={{ 
            background: '#fff2f2',
            border: '1px solid #ffb3b3',
            padding: '16px 20px', 
            borderRadius: '14px', 
            fontSize: '16px', 
            color: '#d12424', 
            fontWeight: 800,
            flexShrink: 0
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* 2단 수직 레이아웃 (Why M-06: 1080x1920 우측 인원/버튼 영역 협소·밀림 방지를 위해 1.08fr:1fr 및 내부 minHeight:0 적용) */}
      <div 
        style={{ 
          display: 'grid', 
          gridTemplateColumns: '1.08fr 1fr', 
          gap: '22px', 
          flex: 1, 
          minHeight: '0',
          overflow: 'hidden',
          flexShrink: 1
        }}
      >
        {/* 좌측 Column: 1. 예약 시간대 선택 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', height: '100%', minHeight: '0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '18px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '0.5px' }}>1. 예약 시간대 선택</span>
            <span style={{ fontSize: '13px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 700 }}>※ 이동 준비시간(10분) 이내 마감</span>
          </div>
          <div 
            ref={scrollContainerRef}
            className="kiosk-ultra-scrollbar"
            style={{ 
              flex: 1, 
              minHeight: '0',
              overflowY: 'auto', 
              border: '1px solid var(--kiosk-border, #DDD8CA)', 
              borderRadius: '24px', 
              background: '#ffffff',
              padding: '20px',
              display: 'grid',
              gridTemplateColumns: 'repeat(2, 1fr)',
              gap: '12px',
              alignContent: 'start'
            }}
          >
            {(() => {
              const PAR3_PREP_CUTOFF_MS = 600_000;
              const kstNow = TimeMaster.getSyncedDate();
              const todayYmd = TimeMaster.getKstYmd(kstNow);
              const curHourMin = TimeMaster.getKstHhMm(kstNow);
              
              // 준비시간 Cutoff (10분 이내) 계산 (프론트 2중 방어 - KST 서버 동기화 시각 및 심야 23:50~23:59 롤오버 방어)
              const cutoffNow = new Date(TimeMaster.getSyncedNowMs() + PAR3_PREP_CUTOFF_MS);
              const cutoffYmd = TimeMaster.getKstYmd(cutoffNow);
              const cutoffHourMin =
                cutoffYmd > todayYmd
                  ? '2400'
                  : TimeMaster.getKstHhMm(cutoffNow);

              // 현재시각 이전 과거 시각만 필터링하고, 준비시간(10분 이내) 슬롯은 목록에 표시하되 마감 처리
              const displayedSlots = slots.filter(s => {
                const slotTimeClean = s.time.replace(':', '');
                return slotTimeClean >= curHourMin;
              });

              if (displayedSlots.length === 0) {
                return (
                  <div style={{ gridColumn: 'span 2', padding: '100px 10px', textAlign: 'center', color: 'var(--kiosk-ink-muted, #6A7570)', fontSize: '18px', fontWeight: 600 }}>
                    예약 가능한 시간대가 없습니다.
                  </div>
                );
              }

              return displayedSlots.map(s => {
                const isSelected = selectedSlot?.slot_id === s.slot_id;
                const slotTimeClean = s.time.replace(':', '');
                const isImminentClosed = slotTimeClean < cutoffHourMin;
                const isReserved = s.status !== 'AVAILABLE' || isImminentClosed;
                
                const btnBg = isSelected 
                  ? 'var(--kiosk-ink, #0F241D)' 
                  : (isReserved 
                    ? 'var(--kiosk-canvas, #F5F3EC)' 
                    : '#ffffff');
                const textCol = isSelected 
                  ? '#ffffff' 
                  : (isReserved ? '#c8c8cd' : 'var(--kiosk-ink, #0F241D)');
                const borderCol = isSelected
                  ? 'var(--kiosk-ink, #0F241D)'
                  : (isReserved ? 'transparent' : 'var(--kiosk-border, #DDD8CA)');

                return (
                  <button
                    key={s.slot_id}
                    disabled={isReserved}
                    onClick={() => setSelectedSlot(s)}
                    style={{
                      height: '76px',
                      borderRadius: '14px',
                      border: `2px solid ${borderCol}`,
                      background: btnBg,
                      color: textCol,
                      fontSize: '18px',
                      fontWeight: 800,
                      cursor: isReserved ? 'not-allowed' : 'pointer',
                      opacity: isReserved ? 0.8 : 1,
                      transition: 'all 0.15s cubic-bezier(0.25, 0.8, 0.25, 1)',
                      boxShadow: isSelected 
                        ? '0 8px 18px rgba(0, 0, 0, 0.15)' 
                        : (isReserved ? 'none' : '0 2px 6px rgba(0,0,0,0.02)'),
                      transform: isSelected ? 'translateY(-2px)' : 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      whiteSpace: 'nowrap',
                      padding: '0 8px',
                    }}
                  >
                    <KioskTimeDisplay
                      value={s.time}
                      lang="KO"
                      suffix={isReserved ? ' (마감)' : ''}
                      digitFontSize={18}
                      badgeFontSize={11}
                      suffixFontSize={14}
                      fontWeight={800}
                      color={textCol}
                      darkSurface={isSelected}
                      muted={isReserved}
                      fallback={s.time}
                      gap={4}
                    />
                  </button>
                );
              });
            })()}
          </div>
        </div>

        {/* 우측 Column: 코스 선택, 동반자 배정 목록 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', height: '100%', minHeight: '0', overflowY: 'auto' }} className="kiosk-ultra-scrollbar">
          
          {/* 2. 코스 선택 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <span style={{ fontSize: '16px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '0.5px' }}>2. 코스 선택</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px' }}>
              {zones.map(z => {
                const isActive = course === z.zone_code;
                return (
                  <button
                    key={z.zone_code}
                    onClick={() => setCourse(z.zone_code)}
                    style={{
                      height: '84px',
                      borderRadius: '16px',
                      border: `2px solid ${isActive ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-border, #DDD8CA)'}`,
                      background: isActive ? 'var(--kiosk-ink, #0F241D)' : '#ffffff',
                      color: isActive ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
                      fontSize: '18px',
                      fontWeight: 900,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      transition: 'all 0.15s ease',
                      boxShadow: isActive ? '0 8px 20px rgba(0, 0, 0, 0.12)' : 'none'
                    }}
                  >
                    <span>{z.zone_name}</span>
                    {isActive && <Check size={18} style={{ color: '#34c759' }} />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* As-Built 4인 배정 인원 동적 목록 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', flex: 1, minHeight: '0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '16px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '0.5px' }}>
                3. 배정 인원 목록 (최대 4인)
              </span>
              <span style={{ fontSize: '14px', color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800 }}>
                {players.length} / 4 명
              </span>
            </div>

            <div 
              style={{
                flex: 1,
                minHeight: 0,
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                borderRadius: '20px',
                background: '#ffffff',
                padding: '16px',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                overflowY: 'auto'
              }}
              className="kiosk-ultra-scrollbar"
            >
              {players.length === 0 ? (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '30px 0' }}>
                  <HelpCircle size={28} style={{ color: 'var(--kiosk-ink-muted, #6A7570)' }} />
                  <span style={{ fontSize: '15px', color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800 }}>배정 목록이 비어 있습니다.</span>
                  <p style={{ fontSize: '13px', color: 'var(--kiosk-ink-muted, #6A7570)', margin: 0, textAlign: 'center', lineHeight: 1.4, fontWeight: 600 }}>
                    하단의 단추를 누르면 대표자 및 동반자가 추가됩니다.
                  </p>
                </div>
              ) : (
                players.map((p, idx) => (
                  <div 
                    key={p.id}
                    style={{
                      padding: '14px 20px',
                      borderRadius: '14px',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      background: idx === 0 ? 'var(--kiosk-canvas, #F5F3EC)' : '#ffffff',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      position: 'relative'
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{
                          fontSize: '11px',
                          fontWeight: 900,
                          padding: '2px 8px',
                          borderRadius: '999px',
                          background: p.is_member ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-border, #DDD8CA)',
                          color: p.is_member ? '#ffffff' : '#515154'
                        }}>
                          {idx === 0 ? '대표' : '동반'} | {p.is_member ? '회원' : '비회원'}
                        </span>
                        <span style={{ fontSize: '16px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                          {maskDisplayName(p.guest_nm, '비회원')}
                        </span>
                        {p.hp_no && (
                          <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', fontFamily: 'monospace' }}>
                            ({maskHp(p.hp_no)})
                          </span>
                        )}
                      </div>
                      
                      {/* 쿠폰/이용권 사용 배지 */}
                      {p.use_ticket_id && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--kiosk-primary, #143B2E)', marginTop: '2px' }}>
                          <Ticket size={12} />
                          <span style={{ fontSize: '12px', fontWeight: 800 }}>
                            {p.use_ticket_name} 사용 (결제액 면제)
                          </span>
                        </div>
                      )}

                      {/* 단체 전용 상품 안내 배지 (등급할인 제외) */}
                      {!p.use_ticket_id && isMatchedCourseTargetGroupExclusive && matchedCourseTargetGroupBadge && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#4338ca', marginTop: '2px' }}>
                          <span style={{ fontSize: '12px', fontWeight: 800 }}>
                            {matchedCourseTargetGroupBadge} (₩{calculatePlayerPrice(p, getCoursePriceLabel()).toLocaleString()} · 등급할인 제외)
                          </span>
                        </div>
                      )}

                      {/* 회원 등급 할인 배지 */}
                      {!p.use_ticket_id && !isMatchedCourseTargetGroupExclusive && p.is_member && (p.discount_rate || 0) > 0 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--kiosk-primary, #143B2E)', marginTop: '2px' }}>
                          <UserCheck size={12} />
                          <span style={{ fontSize: '12px', fontWeight: 800 }}>
                            회원 등급 {p.discount_rate! < 1 ? Math.round(p.discount_rate! * 100) : p.discount_rate}% 할인 적용 (₩{calculatePlayerPrice(p, getCoursePriceLabel()).toLocaleString()})
                          </span>
                        </div>
                      )}
                    </div>

                    {/* 대표자 및 동반자 개별 삭제 허용 (오입력 수정 지원) */}
                    <button
                      onClick={() => handleRemovePlayer(p.id)}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: '#ff3b30',
                        cursor: 'pointer',
                        padding: '6px',
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                      title="제거"
                    >
                      <X size={20} />
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* 인원 추가 버튼 (4명 미만일 때만 활성화 - 택타일 카드 계층) */}
            {players.length < 4 && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', flexShrink: 0 }}>
                {/* 1. 대표/동반 회원 인증 CTA (Primary) */}
                <button
                  onClick={() => {
                    setModalState('MEMBER_AUTH_MODAL');
                    setModalPhone('');
                  }}
                  style={{
                    height: '78px',
                    borderRadius: '20px',
                    border: 'none',
                    background: 'linear-gradient(180deg, #2c2c2e 0%, var(--kiosk-ink, #0F241D) 100%)',
                    color: '#ffffff',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '4px',
                    padding: '8px 14px',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 -4px 0 rgba(0, 0, 0, 0.45), 0 8px 18px rgba(0, 0, 0, 0.16)',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <UserCheck size={18} style={{ color: '#34d399' }} />
                    <span style={{ fontSize: '17px', fontWeight: 900, letterSpacing: '-0.3px', color: '#ffffff', whiteSpace: 'nowrap' }}>
                      {players.length === 0 ? '대표 회원 인증' : '회원 동반자 추가'}
                    </span>
                  </div>
                  <span style={{ fontSize: '12px', color: 'var(--kiosk-border-strong, #CCC6B6)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                    회원 혜택 · 이용권 사용
                  </span>
                </button>
                
                {/* 2. 대표/동반 비회원 추가 CTA (Secondary) */}
                <button
                  onClick={() => {
                    setModalState('ADD_GUEST_PHONE');
                    setModalPhone('');
                  }}
                  style={{
                    height: '78px',
                    borderRadius: '20px',
                    border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    background: '#ffffff',
                    color: 'var(--kiosk-ink, #0F241D)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '4px',
                    padding: '8px 14px',
                    boxShadow: 'inset 0 -3px 0 rgba(15, 23, 42, 0.06), 0 4px 12px rgba(15, 23, 42, 0.05)',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <UserPlus size={18} style={{ color: 'var(--kiosk-ink, #0F241D)' }} />
                    <span style={{ fontSize: '17px', fontWeight: 900, letterSpacing: '-0.3px', color: 'var(--kiosk-ink, #0F241D)', whiteSpace: 'nowrap' }}>
                      {players.length === 0 ? '대표 비회원 추가' : '비회원 동반자 추가'}
                    </span>
                  </div>
                  <span style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700, whiteSpace: 'nowrap' }}>
                    일일권 · 현장 즉시 결제
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 최종 요금 및 결제 패널 */}
      <div 
        style={{
          padding: '20px 36px',
          borderRadius: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          background: '#ffffff',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 8px 30px rgba(0,0,0,0.04)',
          minHeight: '130px',
          flexShrink: 0,
          boxSizing: 'border-box'
        }}
      >
        {currentTotalAmount >= MIN_INSTALLMENT_AMOUNT && (
          <div
            data-testid="par3-installment-selector-panel"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              padding: '10px 16px',
              background: 'var(--kiosk-canvas, #F5F3EC)',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              borderRadius: '14px',
              flexWrap: 'wrap'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '14px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <CreditCard size={16} color="var(--kiosk-ink, #0F241D)" />
                할부 개월 선택
              </span>
              <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)', background: 'var(--kiosk-sage-bg, #E3F2EA)', padding: '2px 8px', borderRadius: '999px' }}>
                5만원 이상 할부 가능
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              {INSTALLMENT_MONTH_OPTIONS.map((months) => {
                const isSelected = installmentMonths === months;
                return (
                  <button
                    key={months}
                    type="button"
                    data-testid={`par3-installment-option-${months}`}
                    onClick={() => setInstallmentMonths(months)}
                    style={{
                      padding: '6px 14px',
                      borderRadius: '999px',
                      border: isSelected ? '2px solid var(--kiosk-ink, #0F241D)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background: isSelected ? 'var(--kiosk-ink, #0F241D)' : '#ffffff',
                      color: isSelected ? '#ffffff' : '#515154',
                      fontSize: '13px',
                      fontWeight: isSelected ? 900 : 700,
                      cursor: 'pointer'
                    }}
                  >
                    {months === 0 ? '일시불' : `${months}개월`}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {(() => {
          const isBookingDisabled = loading || !selectedSlot || players.length === 0;
          const selectedCourseName = zones.find((z) => z.zone_code === course)?.zone_name || course;
          return (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '20px' }}>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  flex: 1,
                  minWidth: '0',
                  background: '#ffffff',
                  border: selectedSlot ? '2px solid #BDD4E0' : '1px solid #e5e7eb',
                  borderRadius: '18px',
                  padding: '12px 18px',
                  boxShadow: selectedSlot ? '0 4px 14px rgba(0, 113, 227, 0.06)' : 'none',
                }}
              >
                <span
                  style={{
                    fontSize: '13px',
                    color: 'var(--kiosk-ink-sub, #5A6862)',
                    fontWeight: 800,
                    letterSpacing: '0.2px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  최종 선택 내역 ({selectedCourseName})
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', fontSize: '24px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {selectedSlot ? (
                      <KioskTimeDisplay
                        value={selectedSlot.time}
                        lang="KO"
                        suffix=" 티오프"
                        digitFontSize={24}
                        badgeFontSize={13}
                        color="var(--kiosk-ink, #0F241D)"
                        fallback={selectedSlot.time}
                        gap={5}
                      />
                    ) : (
                      '시간대 미선택'
                    )}{' '}
                    <span style={{ color: 'var(--kiosk-border-strong, #CCC6B6)', margin: '0 6px' }}>|</span>{' '}
                    <span style={{ color: players.length > 0 ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-sub, #5A6862)' }}>총 {players.length}명</span>
                  </span>
                  {selectedSlot && players.length === 0 && (
                    <span style={{ fontSize: '14px', color: '#ff3b30', background: '#fff2f2', padding: '4px 10px', borderRadius: '8px', fontWeight: 800, whiteSpace: 'nowrap' }}>
                      안내: 이용자 추가 필요
                    </span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '24px', flexShrink: 0 }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                  <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>
                    총 결제 금액{calculateTotalGradeDiscount() > 0 ? ` (회원할인 -₩${calculateTotalGradeDiscount().toLocaleString()})` : ''}
                    {currentTotalAmount >= MIN_INSTALLMENT_AMOUNT ? ` · ${installmentMonths === 0 ? '일시불' : `${installmentMonths}개월 할부`}` : ''}
                  </span>
                  <span style={{
                    fontSize: '34px',
                    fontWeight: 900,
                    color: 'var(--kiosk-ink, #0F241D)',
                    letterSpacing: '-1px',
                    fontVariantNumeric: 'tabular-nums',
                  }}>
                    ₩{currentTotalAmount.toLocaleString()}
                  </span>
                </div>

                <button
                  onClick={handleConfirmBooking}
                  disabled={isBookingDisabled}
                  className={
                    isBookingDisabled
                      ? undefined
                      : `decision-tactile-btn kiosk-action-tactile-btn ${currentTotalAmount > 0 ? 'decision-btn-blue' : 'decision-btn-emerald'}`
                  }
                  style={
                    isBookingDisabled
                      ? {
                          height: '74px',
                          fontSize: '21px',
                          fontWeight: 900,
                          padding: '0 40px',
                          borderRadius: '999px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          background: 'var(--kiosk-border, #DDD8CA)',
                          color: 'var(--kiosk-ink-muted, #6A7570)',
                          border: 'none',
                          cursor: 'not-allowed',
                          flexShrink: 0,
                        }
                      : {
                          height: '74px',
                          padding: '0 40px',
                          fontSize: '21px',
                          flexShrink: 0,
                        }
                  }
                >
                  {currentTotalAmount === 0 ? (
                    <Check size={22} strokeWidth={2.8} style={{ position: 'relative', zIndex: 2 }} />
                  ) : (
                    <CreditCard size={22} style={{ position: 'relative', zIndex: 2 }} />
                  )}
                  <span style={{ position: 'relative', zIndex: 2 }}>
                    {loading ? '예약 중...' : '선점 및 결제'}
                  </span>
                  {!isBookingDisabled && (
                    <ArrowRight size={22} strokeWidth={2.6} className="decision-btn-arrow" style={{ position: 'relative', zIndex: 2 }} />
                  )}
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      {/* 3종 통합 회원 인증 (안면 인식 / QR / 전화번호) 오버레이 모달 */}
      {modalState === 'MEMBER_AUTH_MODAL' && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(6px)',
            zIndex: 99995,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            boxSizing: 'border-box'
          }}
          onClick={closeModal}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', display: 'flex', justifyContent: 'center' }}>
            <MemberAuth
              isSubModal={true}
              initialAuthMode="SMART_TAG"
              faceTerminalEnabled={faceTerminalEnabled}
              enabledAuthModes={resolveEnabledAuthModesForPurpose(
                settings.authMethods,
                faceTerminalEnabled,
                'BOOK_PAR3'
              )}
              onAuthSuccess={handleMemberAuthSuccess}
              onCancel={closeModal}
            />
          </div>
        </div>
      )}

      {/* 비회원 추가 텐키패드 오버레이 모달 */}
      {(modalState === 'ADD_MEMBER_PHONE' || modalState === 'ADD_GUEST_PHONE') && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(6px)',
            zIndex: 99995,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
          onClick={closeModal}
        >
          <div 
            style={{
              width: '460px',
              background: '#ffffff',
              borderRadius: '28px',
              padding: '32px',
              display: 'flex',
              flexDirection: 'column',
              gap: '24px',
              color: 'var(--kiosk-ink, #0F241D)',
              boxShadow: '0 24px 80px rgba(0,0,0,0.5)',
              border: '1px solid rgba(255,255,255,0.4)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h4 style={{ fontSize: '22px', fontWeight: 900, margin: 0, letterSpacing: '-0.5px' }}>
                {modalState === 'ADD_MEMBER_PHONE' ? '회원 전화번호 입력' : '비회원 연락처 입력'}
              </h4>
              <button 
                onClick={closeModal} 
                onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(1px)'; }}
                onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; }}
                onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; }}
                onPointerCancel={(e) => { e.currentTarget.style.transform = 'none'; }}
                style={{ background: 'var(--kiosk-canvas, #F5F3EC)', border: 'none', color: 'var(--kiosk-ink-muted, #6A7570)', cursor: 'pointer', width: '36px', height: '36px', borderRadius: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'transform 0.1s ease' }}
              >
                <X size={20} />
              </button>
            </div>

            {/* 에러 문구 */}
            {modalError && (
              <span style={{ fontSize: '14px', color: '#ff3b30', fontWeight: 800, textAlign: 'center', marginTop: '-12px' }}>
                ⚠️ {modalError}
              </span>
            )}

            {/* 번호 표시창 */}
            <div 
              style={{
                height: '76px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                borderRadius: '16px',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '32px',
                fontWeight: 900,
                color: modalPhone ? 'var(--kiosk-ink, #0F241D)' : '#d1d1d6',
                fontFamily: 'monospace',
                letterSpacing: '2px'
              }}
            >
              {modalPhone ? formatHp(modalPhone) : '010-0000-0000'}
            </div>

            {/* 텐키패드 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', height: 'auto', gridAutoRows: '64px' }}>
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(n => (
                <button
                  type="button"
                  key={n}
                  onClick={() => handleModalPhoneClick(n)}
                  onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(1px)'; }}
                  onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; }}
                  onPointerCancel={(e) => { e.currentTarget.style.transform = 'none'; }}
                  style={{ 
                    fontSize: '24px', fontWeight: 700, borderRadius: '16px', background: '#ffffff', 
                    border: '2px solid rgba(0,0,0,0.06)', color: 'var(--kiosk-ink, #0F241D)', cursor: 'pointer',
                    boxShadow: '0 4px 10px rgba(0,0,0,0.03)',
                    transition: 'transform 0.1s cubic-bezier(0.4, 0, 0.2, 1)'
                  }}
                  className="kiosk-keypad-btn"
                >
                  {n}
                </button>
              ))}
              <button 
                type="button" 
                onClick={() => setModalPhone('')} 
                onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(1px)'; }}
                onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; }}
                onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; }}
                onPointerCancel={(e) => { e.currentTarget.style.transform = 'none'; }}
                style={{ 
                  fontSize: '16px', fontWeight: 800, color: '#ff3b30', borderRadius: '16px', 
                  background: 'rgba(255, 59, 48, 0.05)', border: '2px solid rgba(255, 59, 48, 0.1)', cursor: 'pointer',
                  transition: 'transform 0.1s cubic-bezier(0.4, 0, 0.2, 1)'
                }}
              >
                지움
              </button>
              <button 
                type="button" 
                onClick={() => handleModalPhoneClick('0')} 
                onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(1px)'; }}
                onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; }}
                onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; }}
                onPointerCancel={(e) => { e.currentTarget.style.transform = 'none'; }}
                style={{ 
                  fontSize: '24px', fontWeight: 700, borderRadius: '16px', background: '#ffffff', 
                  border: '2px solid rgba(0,0,0,0.06)', color: 'var(--kiosk-ink, #0F241D)', cursor: 'pointer',
                  boxShadow: '0 4px 10px rgba(0,0,0,0.03)',
                  transition: 'transform 0.1s cubic-bezier(0.4, 0, 0.2, 1)'
                }}
              >
                0
              </button>
              <button 
                type="button" 
                onClick={handleModalPhoneBackspace} 
                onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(1px)'; }}
                onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; }}
                onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; }}
                onPointerCancel={(e) => { e.currentTarget.style.transform = 'none'; }}
                style={{ 
                  fontSize: '22px', fontWeight: 'bold', borderRadius: '16px', background: 'rgba(0,0,0,0.03)', 
                  border: '2px solid rgba(0,0,0,0.05)', color: 'var(--kiosk-ink, #0F241D)', cursor: 'pointer',
                  transition: 'transform 0.1s cubic-bezier(0.4, 0, 0.2, 1)'
                }}
              >
                ←
              </button>
            </div>

            <button
              onClick={handlePhoneModalSubmit}
              disabled={loading}
              style={{
                height: '64px',
                borderRadius: '999px',
                background: loading ? 'var(--kiosk-border, #DDD8CA)' : 'var(--kiosk-ink, #0F241D)',
                color: loading ? 'var(--kiosk-ink-muted, #6A7570)' : '#ffffff',
                border: 'none',
                fontSize: '19px',
                fontWeight: 900,
                cursor: loading ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: loading ? 'none' : '0 8px 24px rgba(0, 0, 0, 0.16)',
                transition: 'all 0.15s ease',
                marginTop: '4px'
              }}
            >
              {loading ? '검색 중...' : '입력 완료'}
            </button>
          </div>
        </div>
      )}

      {/* 이용권 선택 모달 팝업 */}
      {modalState === 'TICKET_SELECT' && selectedMemberForTicket && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(6px)',
            zIndex: 99995,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
          onClick={closeModal}
        >
          <div 
            style={{
              width: '480px',
              background: '#ffffff',
              borderRadius: '28px',
              padding: '32px',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
              color: 'var(--kiosk-ink, #0F241D)',
              boxShadow: '0 20px 60px rgba(0,0,0,0.4)',
              border: '1px solid var(--kiosk-border, #DDD8CA)'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h4 style={{ fontSize: '20px', fontWeight: 900, margin: 0 }}>
                🎟️ 사용 가능한 이용권 선택
              </h4>
              <button onClick={closeModal} style={{ background: 'none', border: 'none', color: 'var(--kiosk-ink-muted, #6A7570)', cursor: 'pointer' }}>
                <X size={20} />
              </button>
            </div>

            <p style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', margin: 0, lineHeight: 1.4 }}>
              <strong>{maskDisplayName(selectedMemberForTicket.member.member_name)}</strong> 회원이 보유한 이용권(회원권) 목록입니다. 사용하실 이용권을 터치 선택하면 해당 인원의 <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>결제 예정 요금이 ₩0</strong> 면제 처리됩니다.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '240px', overflowY: 'auto' }} className="kiosk-ultra-scrollbar">
              {getAssignableAssets(selectedMemberForTicket.member, selectedMemberForTicket.isLeader).map(ticket => {
                const logicType = (ticket.logic_type || ticket.pass_type || '').toUpperCase();
                const isPeriod = logicType === 'PERIOD' || logicType === 'MEMBERSHIP' || logicType === 'MEMBERSHIP_PERIOD';
                const isTime = logicType === 'TIME';
                const expDate = ticket.expiry_date || ticket.end_date || ticket.end_dt || '';
                const remCount = ticket.rem_count ?? ticket.remain_cnt ?? 0;
                const remMin = ticket.remain_min ?? ticket.remain_cnt ?? ticket.rem_count ?? 0;
                return (
                  <button
                    key={ticket.member_item_id}
                    onClick={() => addMemberSlot(selectedMemberForTicket.member, selectedMemberForTicket.isLeader, ticket)}
                    style={{
                      padding: '16px 20px',
                      borderRadius: '16px',
                      border: '2px solid var(--kiosk-ink, #0F241D)',
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      color: 'var(--kiosk-ink, #0F241D)',
                      textAlign: 'left',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <span style={{ fontSize: '16px', fontWeight: 800 }}>{ticket.item_name}</span>
                      <span style={{ fontSize: '13px', color: 'var(--kiosk-ink-muted, #6A7570)' }}>
                        {isPeriod
                          ? `유효기간: ${expDate ? `~${expDate}` : '기간권 (일일 무제한)'}`
                          : isTime
                            ? `잔여 시간: ${remMin}분`
                            : `잔여 횟수: ${remCount}회`}
                      </span>
                    </div>
                    <Ticket size={24} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                  </button>
                );
              })}
            </div>

            {/* 일반 결제 옵션 제공 */}
            <button
              onClick={() => addMemberSlot(selectedMemberForTicket.member, selectedMemberForTicket.isLeader, undefined)}
              style={{
                height: '56px',
                borderRadius: '999px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                color: '#515154',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                fontSize: '16px',
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              이용권 사용 안 함 (일반 카드 결제 추가)
            </button>
          </div>
        </div>
      )}

      {/* 3단계 고도화된 가상 카드 승인 모달 */}
      {paymentState !== 'IDLE' && paymentState !== 'DONE' && (
        <div 
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(7, 9, 14, 0.85)',
            backdropFilter: 'blur(6px)',
            zIndex: 99996,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fff'
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div 
            style={{
              width: '460px',
              background: '#ffffff',
              borderRadius: '28px',
              padding: '40px',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '24px',
              color: 'var(--kiosk-ink, #0F241D)',
              boxShadow: '0 30px 80px rgba(0,0,0,0.5)',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              position: 'relative'
            }}
          >
            {/* 가상 QA 에러 모의 버튼 (데모 쇼룸 및 로컬 개발 환경 전용 격리 노출) */}
            {(isDemoEnvironment() || import.meta.env.DEV) && (
              <div style={{ position: 'absolute', top: '16px', right: '16px', display: 'flex', gap: '8px' }}>
                <button
                  onClick={() => handleSimulateFail('한도초과 에러')}
                  style={{ fontSize: '11px', background: '#ffebeb', border: '1px solid #ffb3b3', color: '#d12424', padding: '4px 8px', borderRadius: '6px', cursor: 'pointer' }}
                >
                  한도초과 모의
                </button>
                <button
                  onClick={() => handleSimulateFail('칩 인식 실패')}
                  style={{ fontSize: '11px', background: 'var(--kiosk-canvas, #F5F3EC)', border: '1px solid var(--kiosk-border-strong, #CCC6B6)', color: 'var(--kiosk-ink, #0F241D)', padding: '4px 8px', borderRadius: '6px', cursor: 'pointer' }}
                >
                  리더기 에러 모의
                </button>
              </div>
            )}

            {/* 메인 아이콘 */}
            <div style={{
              width: '90px',
              height: '90px',
              borderRadius: '50%',
              background: 'var(--kiosk-canvas, #F5F3EC)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: '2px solid var(--kiosk-border, #DDD8CA)'
            }}>
              {paymentState === 'INSERT_WAIT' ? (
                <CardIcon size={42} className="animate-bounce" style={{ color: 'var(--kiosk-ink, #0F241D)' }} />
              ) : (
                <RefreshCw size={42} className="animate-spin" style={{ color: 'var(--kiosk-ink, #0F241D)' }} />
              )}
            </div>

            <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <h4 style={{ fontSize: '24px', fontWeight: 900, margin: 0 }}>
                {paymentState === 'INSERT_WAIT' && '신용카드를 투입해 주십시오'}
                {paymentState === 'READING' && 'IC 칩 정보를 읽는 중...'}
                {paymentState === 'DISPATCHING' && '거래 승인을 요청하고 있습니다'}
              </h4>
              <p style={{ fontSize: '15px', color: 'var(--kiosk-ink-muted, #6A7570)', margin: 0, fontWeight: 500 }}>
                {paymentState === 'INSERT_WAIT' && '단말기 입구에 카드를 끝까지 밀어 넣어 주세요.'}
                {paymentState === 'READING' && '카드 승인이 완료될 때까지 카드를 절대 빼지 마세요.'}
                {paymentState === 'DISPATCHING' && '승인 처리 및 예약 생성 웹훅을 동기화하고 있습니다.'}
              </p>
            </div>

            {/* 프로그레스 게이지 */}
            <div style={{ width: '100%', height: '8px', background: 'var(--kiosk-canvas, #F5F3EC)', borderRadius: '4px', overflow: 'hidden' }}>
              <div 
                style={{ 
                  width: `${authProgress}%`, 
                  height: '100%', 
                  background: 'var(--kiosk-ink, #0F241D)', 
                  transition: 'width 0.5s ease-in-out',
                  borderRadius: '4px'
                }} 
              />
            </div>

            <div style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600 }}>
              결제 요청 금액 : <span style={{ color: 'var(--kiosk-ink, #0F241D)', fontWeight: 900 }}>₩{calculateTotalAmount().toLocaleString()}</span>
            </div>

            {paymentState === 'INSERT_WAIT' && (
              <button
                onClick={handleCancelInsertWait}
                style={{
                  width: '100%',
                  padding: '14px 16px',
                  borderRadius: '999px',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  color: 'var(--kiosk-ink, #0F241D)',
                  fontSize: '15px',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                결제 취소
              </button>
            )}
          </div>
        </div>
      )}

      {/* 영수증 롤아웃 프린터 컴포넌트 마운트 */}
      {paymentState === 'DONE' && createdReceipt && (
        <ReceiptPrinter 
          receiptData={createdReceipt}
          onClose={handleReceiptClose}
        />
      )}

      {/* 초슬림 스크롤바 인젝트 스타일 */}
      <style>{`
        .kiosk-ultra-scrollbar::-webkit-scrollbar {
          width: 8px;
        }
        .kiosk-ultra-scrollbar::-webkit-scrollbar-track {
          background: var(--kiosk-canvas, #F5F3EC);
          border-radius: 10px;
        }
        .kiosk-ultra-scrollbar::-webkit-scrollbar-thumb {
          background: #c8c8cd;
          border-radius: 10px;
          border: 2px solid #ffffff;
        }
        .kiosk-ultra-scrollbar::-webkit-scrollbar-thumb:hover {
          background: var(--kiosk-ink-muted, #6A7570);
        }
        
        .keypad-btn:active {
          background: var(--kiosk-border-strong, #CCC6B6) !important;
          transform: scale(0.95);
        }
        
        .animate-bounce {
          animation: bounce 1s infinite;
        }
        .animate-spin {
          animation: spin 1.5s linear infinite;
        }
        @keyframes bounce {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-10px); }
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
};
