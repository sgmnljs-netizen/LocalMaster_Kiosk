import React, { useRef } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  BookmarkCheck,
  Calendar,
  CarFront,
  Compass,
  Flag,
  Grid,
  KeyRound,
  MapPin,
  Play,
  ScanFace,
  ShoppingBag,
  Target,
  UserCheck,
  UserPlus,
  Zap,
} from 'lucide-react';
import {
  useKioskSettings,
  canonicalizeKioskMenuId,
  isKioskMenuEnabled,
  isSafeParkingHttpUrl,
  normalizeFaceSelfEnrollPlacement,
  DEFAULT_PARKING_BUTTON_LABEL,
  type KioskFaceSelfEnrollPlacement,
  type KioskMenuVisibilityMap,
  type KioskParkingConfig,
} from '../../stores/kioskSettings';
import type { Bay, KioskMenuConfig } from '../../services/api';
import { isBayTrulyAvailableForKiosk } from '../../utils/bayStatusGuard';

const TRANSLATIONS = {
  KO: {
    welcome: '원하시는 서비스를 선택해 주세요',
    subWelcome: '터치 한 번으로 빠르게 회원인증 및 타석을 배정받으실 수 있습니다.',
    recommend: '가장 빠른 예약',
    practiceTeebox: '연습타석 배정',
    practiceTeeboxSub: '원하시는 타석을 직접 선택하거나 자동 배정받습니다.',
    par3Course: '파3 코스 배정',
    par3CourseSub: '천연 잔디 파3 연습 라운딩 코스를 간편하게 예약하고 배정받습니다.',
    purchaseMembership: '회원권/상품 구매',
    purchaseMembershipSub: '정기 회원권 및 횟수권 상품을 신규 구매합니다.',
    moveBay: '타석 이동',
    moveBaySub: '이용 중인 타석을 다른 빈 타석으로 이동 변경합니다.',
    lockerExtend: '라카 연장',
    lockerExtendSub: '이용 중인 개인 사물함(라카)의 만료 기간을 즉시 연장 결제합니다.',
    signUp: '회원가입',
    signUpSub: '휴대폰 번호 인증으로 손쉽게 신규 회원 등록합니다.',
  },
  EN: {
    welcome: 'Please select a service',
    subWelcome: 'Quickly authenticate and assign your teebox with a single touch.',
    recommend: 'FASTEST BOOKING',
    practiceTeebox: 'Practice Teebox',
    practiceTeeboxSub: 'Assign your teebox instantly using active membership pass or daily ticket.',
    par3Course: 'Par-3 Course Booking',
    par3CourseSub: 'Quickly reserve and get assigned for natural grass Par-3 practice roundings.',
    purchaseMembership: 'Purchase Pass',
    purchaseMembershipSub: 'Purchase 1-month or 3-month full-day club memberships.',
    moveBay: 'Change Teebox',
    moveBaySub: 'Move your current active teebox to another vacant teebox space.',
    lockerExtend: 'Locker Extend',
    lockerExtendSub: 'Extend your locker expiration date immediately with card payment.',
    signUp: 'Sign Up',
    signUpSub: 'Not a member yet? Register easily on site to enjoy exclusive club benefits.',
  },
};

const ICON_MAP: Record<string, React.ElementType> = {
  TARGET: Target,
  PAR3: Flag,
  SHOP: ShoppingBag,
  LOCKER: KeyRound,
  REPEAT: ArrowLeftRight,
  USER_PLUS: UserPlus,
  SCAN_FACE: ScanFace,
  COMPASS: Compass,
  CALENDAR: Calendar,
  GRID: Grid,
};

export function insertFaceSelfEnrollIntoSubMenus(
  subMenus: ReadonlyArray<KioskMenuConfig>,
  includeInMainGrid: boolean,
  lang: 'KO' | 'EN' = 'KO'
): KioskMenuConfig[] {
  const cleaned = subMenus.filter((m) => canonicalizeKioskMenuId(m.menu_id) !== 'FACE_SELF_ENROLL');
  if (!includeInMainGrid) {
    return cleaned;
  }
  const faceMenu: KioskMenuConfig = {
    menu_id: 'FACE_SELF_ENROLL',
    menu_name: lang === 'KO' ? '안면 등록' : 'Face Register',
    description:
      lang === 'KO'
        ? '안면 미등록 회원이 휴대폰 조회로 최초 1회 셀프 등록합니다.'
        : 'First-time self face registration for unregistered members.',
    zone_ids: [],
    is_active: true,
    sort_order: 2.5,
    icon_type: 'SCAN_FACE',
  };
  // Why: 오픈·도입 초기 집중 등록 기간에는 [회원권/상품 구매] 좌측 바로 옆에 배치해
  //      일반 매장(3->4개)은 완벽한 2x2 대칭, 파3 매장(4->5개)은 파3 풀폭 아래 좌측 1순위로 고정한다.
  const purchaseIdx = cleaned.findIndex(
    (m) => canonicalizeKioskMenuId(m.menu_id) === 'PURCHASE_PRODUCT'
  );
  if (purchaseIdx >= 0) {
    return [...cleaned.slice(0, purchaseIdx), faceMenu, ...cleaned.slice(purchaseIdx)];
  }
  const par3Idx = cleaned.findIndex((m) => canonicalizeKioskMenuId(m.menu_id) === 'PAR3');
  if (par3Idx === 0) {
    return [cleaned[0], faceMenu, ...cleaned.slice(1)];
  }
  return [faceMenu, ...cleaned];
}

interface KioskMainDashboardProps {
  lang: 'KO' | 'EN';
  bays?: Bay[];
  storeName?: string;
  showStoreBadge?: boolean;
  onReturnToIntro?: () => void;
  onPracticeTeebox: () => void;
  onCheckin?: () => void;
  onPar3Allocation: () => void;
  onPurchaseMembership: () => void;
  onMoveBay: () => void;
  onLockerExtend: () => void;
  onSignUp: () => void;
  kioskMenuConfigs?: KioskMenuConfig[];
  menuOverrides?: KioskMenuVisibilityMap;
  operationMode?: 'STANDARD' | 'BALL_DISPENSER';
  parkingConfig?: KioskParkingConfig | null;
  onOpenParking?: () => void;
  faceSelfEnrollEnabled?: boolean;
  faceSelfEnrollPlacement?: KioskFaceSelfEnrollPlacement;
  onOpenFaceSelfEnroll?: () => void;
  onMenuClick?: (menuId: string, zoneIds: (string | number)[]) => void;
}

export function sortKioskDashboardMenus(menus: ReadonlyArray<KioskMenuConfig>): KioskMenuConfig[] {
  return [...menus].sort((a, b) => {
    const orderA = typeof a.sort_order === 'number' && Number.isFinite(a.sort_order) ? a.sort_order : 99;
    const orderB = typeof b.sort_order === 'number' && Number.isFinite(b.sort_order) ? b.sort_order : 99;
    return orderA - orderB;
  });
}

export function shouldAllowDashboardCardTap(
  lastTapAtMs: number,
  nowMs: number = Date.now(),
  cooldownMs: number = 350
): boolean {
  if (!Number.isFinite(lastTapAtMs) || lastTapAtMs <= 0) return true;
  return nowMs - lastTapAtMs >= cooldownMs;
}

export interface KioskDashboardLayoutMetrics {
  isDenseSubGrid: boolean;
  isUltraDenseLayout: boolean;
  outerGapPx: number;
  bentoGapPx: number;
  heroMinHeightPx: number;
  wideCardMinHeightPx: number;
  subCardMinHeightPx: number;
  signupMinHeightPx: number;
  parkingMinHeightPx: number;
}

/**
 * Why(BUG-07): 1080×1920 세로 고정(overflow:hidden) 3층 전광판 하단 가용 높이(~1,254px) 안에서
 * 주차할인 배너 ON 또는 5개+ 서브메뉴 구성 시 하단 회원가입/주차 배너가 화면 밖으로 잘리는 결함을 차단한다.
 */
export function resolveKioskDashboardLayoutMetrics(params: {
  subMenuCount: number;
  hasParkingBanner: boolean;
  isDispenserMode: boolean;
}): KioskDashboardLayoutMetrics {
  const { subMenuCount, hasParkingBanner, isDispenserMode } = params;
  const isUltraDenseLayout =
    subMenuCount >= 5 || (subMenuCount >= 4 && hasParkingBanner);
  const isDenseSubGrid =
    isUltraDenseLayout ||
    subMenuCount >= 4 ||
    (subMenuCount >= 3 && hasParkingBanner);

  if (isDispenserMode) {
    return {
      isDenseSubGrid,
      isUltraDenseLayout,
      outerGapPx: hasParkingBanner ? 16 : 26,
      bentoGapPx: hasParkingBanner ? 16 : 24,
      heroMinHeightPx: hasParkingBanner ? 276 : 320,
      wideCardMinHeightPx: hasParkingBanner ? 184 : 220,
      subCardMinHeightPx: hasParkingBanner ? 240 : 292,
      signupMinHeightPx: hasParkingBanner ? 102 : 118,
      parkingMinHeightPx: 96,
    };
  }

  if (isUltraDenseLayout) {
    return {
      isDenseSubGrid: true,
      isUltraDenseLayout: true,
      outerGapPx: 12,
      bentoGapPx: 12,
      heroMinHeightPx: 236,
      wideCardMinHeightPx: 156,
      subCardMinHeightPx: subMenuCount >= 5 ? 184 : 202,
      signupMinHeightPx: 96,
      parkingMinHeightPx: 90,
    };
  }

  if (isDenseSubGrid) {
    return {
      isDenseSubGrid: true,
      isUltraDenseLayout: false,
      outerGapPx: hasParkingBanner ? 14 : 20,
      bentoGapPx: hasParkingBanner ? 14 : 20,
      heroMinHeightPx: hasParkingBanner ? 256 : 292,
      wideCardMinHeightPx: hasParkingBanner ? 172 : 202,
      subCardMinHeightPx: hasParkingBanner ? 216 : 244,
      signupMinHeightPx: hasParkingBanner ? 102 : 118,
      parkingMinHeightPx: 94,
    };
  }

  return {
    isDenseSubGrid: false,
    isUltraDenseLayout: false,
    outerGapPx: 22,
    bentoGapPx: 22,
    heroMinHeightPx: 324,
    wideCardMinHeightPx: 202,
    subCardMinHeightPx: 272,
    signupMinHeightPx: 118,
    parkingMinHeightPx: 108,
  };
}

export default function KioskMainDashboard({
  lang,
  bays,
  storeName,
  showStoreBadge,
  onReturnToIntro,
  onPracticeTeebox,
  onCheckin,
  onPar3Allocation,
  onPurchaseMembership,
  onMoveBay,
  onLockerExtend,
  onSignUp,
  kioskMenuConfigs,
  menuOverrides,
  operationMode = 'STANDARD',
  parkingConfig,
  onOpenParking,
  faceSelfEnrollEnabled = false,
  faceSelfEnrollPlacement,
  onOpenFaceSelfEnroll,
  onMenuClick,
}: KioskMainDashboardProps) {
  const t = TRANSLATIONS[lang];
  const { settings } = useKioskSettings();
  const baseOverrides = menuOverrides ?? settings.menuOverrides;
  // [BALL_DISPENSER 플러그인] 무타석 볼배급 매장에서는 타석 전용 메뉴(이동·파3·체크인) 자동 은닉
  const effectiveOverrides: KioskMenuVisibilityMap | undefined =
    operationMode === 'BALL_DISPENSER'
      ? { ...(baseOverrides ?? {}), MOVE_BAY: false, CHANGE_BAY: false, PAR3: false, CHECKIN: false }
      : baseOverrides;
  const lastCardTapAtRef = useRef<number>(0);

  const cleanStoreLabel = (storeName || '')
    .replace(/^골포스\s*/, '')
    .replace(/^로컬마스터\s*/, '')
    .trim();

  const practiceBays = (bays || []).filter((bay) => {
    const zCode = String(bay.zone_code || bay.zoneCode || '').toUpperCase();
    return zCode !== 'PAR3';
  });
  const liveAvailableCount = practiceBays.filter(isBayTrulyAvailableForKiosk).length;

  // 기본 6대 표준 메뉴 폴백 리스트
  const defaultMenus = [
    { menu_id: 'ALLOCATE_DAILY', menu_name: t.practiceTeebox, description: t.practiceTeeboxSub, zone_ids: [], is_active: true, sort_order: 1, icon_type: 'TARGET' },
    { menu_id: 'PAR3', menu_name: t.par3Course, description: t.par3CourseSub, zone_ids: [], is_active: true, sort_order: 2, icon_type: 'PAR3' },
    { menu_id: 'PURCHASE_PRODUCT', menu_name: t.purchaseMembership, description: t.purchaseMembershipSub, zone_ids: [], is_active: true, sort_order: 3, icon_type: 'SHOP' },
    { menu_id: 'LOCKER', menu_name: t.lockerExtend, description: t.lockerExtendSub, zone_ids: [], is_active: true, sort_order: 4, icon_type: 'LOCKER' },
    { menu_id: 'MOVE_BAY', menu_name: t.moveBay, description: t.moveBaySub, zone_ids: [], is_active: true, sort_order: 5, icon_type: 'REPEAT' },
    { menu_id: 'SIGNUP', menu_name: t.signUp, description: t.signUpSub, zone_ids: [], is_active: true, sort_order: 6, icon_type: 'USER_PLUS' },
  ];

  // 활성화된 메뉴 목록 동적 필터링 및 정렬 (파트너센터 설정 + 기기별 로컬 오버라이드 결합)
  const rawMenus: KioskMenuConfig[] = kioskMenuConfigs && kioskMenuConfigs.length > 0 ? kioskMenuConfigs : defaultMenus;
  const activeMenus = sortKioskDashboardMenus(
    rawMenus.filter((m) => isKioskMenuEnabled(m.menu_id, effectiveOverrides, m.is_active !== false))
  );

  const effectiveOnCheckin =
    onCheckin && isKioskMenuEnabled('CHECKIN', effectiveOverrides, true)
      ? onCheckin
      : undefined;

  // 메뉴 클릭 핸들러 (350ms 따닥 디바운스 + 통합 onMenuClick/레거시 핸들러 하이브리드 지원)
  const handleCardClick = (menuId: string, zoneIds: (string | number)[] = []) => {
    const nowMs = Date.now();
    if (!shouldAllowDashboardCardTap(lastCardTapAtRef.current, nowMs)) {
      return;
    }
    lastCardTapAtRef.current = nowMs;
    const canonId = canonicalizeKioskMenuId(menuId);
    if (canonId === 'FACE_SELF_ENROLL') {
      onOpenFaceSelfEnroll?.();
      return;
    }
    if (onMenuClick) {
      onMenuClick(canonId, zoneIds);
    }
    if (canonId === 'ALLOCATE_DAILY' || canonId === 'SCREEN_ROOM') onPracticeTeebox();
    else if (canonId === 'CHECKIN') effectiveOnCheckin?.();
    else if (canonId === 'PAR3') onPar3Allocation();
    else if (canonId === 'PURCHASE_PRODUCT') onPurchaseMembership();
    else if (canonId === 'MOVE_BAY') onMoveBay();
    else if (canonId === 'LOCKER') onLockerExtend();
    else if (canonId === 'SIGNUP') onSignUp();
  };

  // 연습타석(ALLOCATE_DAILY) 및 회원가입(SIGNUP) 메뉴 분리 (별칭 정규화 + CHECKIN 중복 렌더링 방어 포함)
  const heroMenu = activeMenus.find((m) => canonicalizeKioskMenuId(m.menu_id) === 'ALLOCATE_DAILY');
  const signupMenu = activeMenus.find((m) => canonicalizeKioskMenuId(m.menu_id) === 'SIGNUP');
  const effectiveFaceSelfEnrollPlacement = normalizeFaceSelfEnrollPlacement(
    faceSelfEnrollPlacement ?? settings.faceSelfEnrollPlacement,
    'MAIN_GRID'
  );
  const hasFaceSelfEnroll = Boolean(faceSelfEnrollEnabled && onOpenFaceSelfEnroll);
  const showFaceSelfEnrollInMainGrid =
    hasFaceSelfEnroll && effectiveFaceSelfEnrollPlacement === 'MAIN_GRID';
  const showFaceSelfEnrollInBottomRow =
    hasFaceSelfEnroll && effectiveFaceSelfEnrollPlacement === 'BOTTOM_ROW';
  const baseGridSubMenus = activeMenus.filter((m) => {
    const canonId = canonicalizeKioskMenuId(m.menu_id);
    return (
      canonId !== 'ALLOCATE_DAILY' &&
      canonId !== 'SIGNUP' &&
      canonId !== 'FACE_SELF_ENROLL' &&
      !(effectiveOnCheckin && canonId === 'CHECKIN')
    );
  });
  const gridSubMenus = insertFaceSelfEnrollIntoSubMenus(
    baseGridSubMenus,
    showFaceSelfEnrollInMainGrid,
    lang
  );

  // 서브 메뉴별 전용 3D 스쿼클 테마 컬러 · 시맨틱 경량 택타일 CTA · 액션 문구 매핑 (Zero-Emoji)
  const getSubMenuTheme = (menuId: string) => {
    const memberOnlyBadge = {
      BadgeIcon: UserCheck,
      badgeText: lang === 'KO' ? '회원전용' : 'MEMBER ONLY',
      badgeColor: '#334155',
      badgeBg: '#f8fafc',
      badgeBorder: '1px solid #cbd5e1',
    };

    switch (canonicalizeKioskMenuId(menuId)) {
      case 'PAR3':
        return {
          iconBg: 'linear-gradient(145deg, #059669 0%, #047857 100%)',
          iconColor: '#ffffff',
          border: '1px solid rgba(52, 211, 153, 0.45)',
          wideBg: 'linear-gradient(145deg, #059669 0%, #047857 50%, #064e3b 100%)',
          wideBorder: '1.5px solid rgba(52, 211, 153, 0.45)',
          BadgeIcon: Flag,
          badgeText: lang === 'KO' ? 'BEST 야외 코스' : 'PAR-3 COURSE',
          badgeColor: '#ffffff',
          badgeBg: 'rgba(255, 255, 255, 0.18)',
          badgeBorder: '1px solid rgba(255, 255, 255, 0.35)',
          ctaBg: 'linear-gradient(180deg, #ffffff 0%, #f0fdf4 100%)',
          ctaBorder: '1px solid rgba(167, 243, 208, 0.85)',
          ctaColor: '#064e3b',
          ctaShadow:
            'inset 0 2px 0 rgba(255, 255, 255, 0.95), inset 0 -3.5px 0 rgba(16, 185, 129, 0.28), 0 8px 18px rgba(2, 44, 34, 0.22)',
          actionLabel: lang === 'KO' ? '파3 배정하기' : 'Book Par 3',
        };
      case 'FACE_SELF_ENROLL':
        return {
          iconBg: 'linear-gradient(145deg, #ecfdf5 0%, #d1fae5 100%)',
          iconColor: '#059669',
          border: '1px solid rgba(5, 150, 105, 0.3)',
          wideBg: 'radial-gradient(circle at 92% 24%, rgba(16, 185, 129, 0.1) 0%, rgba(16, 185, 129, 0.02) 45%, transparent 70%), #ffffff',
          wideBorder: '1.5px solid #a7f3d0',
          BadgeIcon: ScanFace,
          badgeText: lang === 'KO' ? '최초 1회' : '1ST TIME',
          badgeColor: '#047857',
          badgeBg: 'rgba(16, 185, 129, 0.1)',
          badgeBorder: '1px solid rgba(16, 185, 129, 0.28)',
          ctaBg: 'linear-gradient(180deg, #ecfdf5 0%, #d1fae5 100%)',
          ctaBorder: '1.5px solid #6ee7b7',
          ctaColor: '#065f46',
          ctaShadow:
            'inset 0 1.5px 0 rgba(255, 255, 255, 0.95), inset 0 -3px 0 rgba(5, 150, 105, 0.18), 0 4px 10px rgba(5, 150, 105, 0.08)',
          actionLabel: lang === 'KO' ? '안면 등록하기' : 'Register Face',
        };
      case 'PURCHASE_PRODUCT':
      case 'PRODUCTS':
      case 'MEMBERSHIP':
        return {
          iconBg: 'linear-gradient(145deg, #dbeafe 0%, #bfdbfe 100%)',
          iconColor: '#0071e3',
          border: '1px solid rgba(0, 113, 227, 0.24)',
          wideBg: 'radial-gradient(circle at 92% 24%, rgba(0, 113, 227, 0.08) 0%, rgba(0, 113, 227, 0.015) 45%, transparent 70%), #ffffff',
          wideBorder: '1.5px solid #dbe4f0',
          ...memberOnlyBadge,
          ctaBg: 'linear-gradient(180deg, #eff6ff 0%, #dbeafe 100%)',
          ctaBorder: '1.5px solid #93c5fd',
          ctaColor: '#0058b9',
          ctaShadow:
            'inset 0 1.5px 0 rgba(255, 255, 255, 0.95), inset 0 -3px 0 rgba(0, 113, 227, 0.18), 0 4px 10px rgba(0, 113, 227, 0.08)',
          actionLabel: lang === 'KO' ? '상품 구매하기' : 'Purchase Pass',
        };
      case 'LOCKER':
        return {
          iconBg: 'linear-gradient(145deg, #fef3c7 0%, #fde68a 100%)',
          iconColor: '#d97706',
          border: '1px solid rgba(217, 119, 6, 0.28)',
          wideBg: 'radial-gradient(circle at 92% 24%, rgba(217, 119, 6, 0.08) 0%, rgba(217, 119, 6, 0.015) 45%, transparent 70%), #ffffff',
          wideBorder: '1.5px solid #f1e3c6',
          ...memberOnlyBadge,
          ctaBg: 'linear-gradient(180deg, #fffbeb 0%, #fef3c7 100%)',
          ctaBorder: '1.5px solid #fcd34d',
          ctaColor: '#b45309',
          ctaShadow:
            'inset 0 1.5px 0 rgba(255, 255, 255, 0.95), inset 0 -3px 0 rgba(217, 119, 6, 0.18), 0 4px 10px rgba(217, 119, 6, 0.08)',
          actionLabel: lang === 'KO' ? '라카 연장하기' : 'Extend Locker',
        };
      case 'MOVE_BAY':
      case 'CHANGE_BAY':
        return {
          iconBg: 'linear-gradient(145deg, #cffafe 0%, #a5f3fc 100%)',
          iconColor: '#0891b2',
          border: '1px solid rgba(8, 145, 178, 0.26)',
          wideBg: 'radial-gradient(circle at 92% 24%, rgba(8, 145, 178, 0.08) 0%, rgba(8, 145, 178, 0.015) 45%, transparent 70%), #ffffff',
          wideBorder: '1.5px solid #cde8ee',
          ...memberOnlyBadge,
          ctaBg: 'linear-gradient(180deg, #ecfeff 0%, #cffafe 100%)',
          ctaBorder: '1.5px solid #67e8f9',
          ctaColor: '#0e7490',
          ctaShadow:
            'inset 0 1.5px 0 rgba(255, 255, 255, 0.95), inset 0 -3px 0 rgba(8, 145, 178, 0.18), 0 4px 10px rgba(8, 145, 178, 0.08)',
          actionLabel: lang === 'KO' ? '타석 이동하기' : 'Change Teebox',
        };
      default:
        return {
          iconBg: 'linear-gradient(145deg, #f1f5f9 0%, #e2e8f0 100%)',
          iconColor: '#334155',
          border: '1px solid rgba(100, 116, 139, 0.24)',
          wideBg: 'radial-gradient(circle at 92% 24%, rgba(100, 116, 139, 0.07) 0%, rgba(100, 116, 139, 0.015) 45%, transparent 70%), #ffffff',
          wideBorder: '1.5px solid #e2e8f0',
          BadgeIcon: Compass,
          badgeText: lang === 'KO' ? '맞춤 서비스' : 'CUSTOM',
          badgeColor: '#334155',
          badgeBg: '#f8fafc',
          badgeBorder: '1px solid #cbd5e1',
          ctaBg: 'linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)',
          ctaBorder: '1.5px solid #cbd5e1',
          ctaColor: '#1e293b',
          ctaShadow:
            'inset 0 1.5px 0 rgba(255, 255, 255, 0.95), inset 0 -3px 0 rgba(71, 85, 105, 0.14), 0 4px 10px rgba(15, 23, 42, 0.06)',
          actionLabel: lang === 'KO' ? '서비스 이용하기' : 'Select Service',
        };
    }
  };

  const isDispenserMode = operationMode === 'BALL_DISPENSER';
  const hasParkingBanner = Boolean(
    onOpenParking && parkingConfig?.enabled && isSafeParkingHttpUrl(parkingConfig.url)
  );
  const layoutMetrics = resolveKioskDashboardLayoutMetrics({
    subMenuCount: gridSubMenus.length,
    hasParkingBanner,
    isDispenserMode,
  });
  const { isDenseSubGrid, isUltraDenseLayout } = layoutMetrics;
  const hasPar3SubMenu = gridSubMenus.some((m) => canonicalizeKioskMenuId(m.menu_id) === 'PAR3');
  const showSubSectionDivider = Boolean((effectiveOnCheckin || heroMenu) && !hasPar3SubMenu);
  const subWelcomeText = isDispenserMode
    ? lang === 'KO'
      ? '터치 한 번으로 빠르게 입실 배정 및 일일권을 이용하실 수 있습니다.'
      : 'Quickly check in or buy a daily pass with a single touch.'
    : t.subWelcome;
  const heroBadgeLabel = isDispenserMode
    ? lang === 'KO'
      ? '빠른 입실'
      : 'FAST CHECK-IN'
    : lang === 'KO'
      ? '빠른 타석 배정'
      : 'FAST ASSIGN';
  const heroTitleText = isDispenserMode
    ? lang === 'KO'
      ? '입실 배정'
      : 'Check-In'
    : heroMenu?.menu_name || t.practiceTeebox;
  const heroTitleSubText = isDispenserMode
    ? lang === 'KO'
      ? '(회원 배정 / 일일권 구매)'
      : '(Member / Daily Pass)'
    : null;
  const heroDescText = isDispenserMode
    ? lang === 'KO'
      ? '배정 완료 후 1·2층 볼 배급기 안면인식으로 바로 연습을 시작합니다.'
      : 'After check-in, scan your face at the 1F/2F ball dispenser to start.'
    : heroMenu?.description || t.practiceTeeboxSub;
  const heroActionText = isDispenserMode
    ? lang === 'KO'
      ? '입실 배정하기'
      : 'Start Check-In'
    : lang === 'KO'
      ? '타석 배정하기'
      : 'Allocate Teebox';

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: `${layoutMetrics.outerGapPx}px`,
        justifyContent: 'flex-start',
        width: '100%',
        flex: 1,
        padding: isUltraDenseLayout
          ? '10px 10px 8px 10px'
          : isDispenserMode
            ? '24px 10px 14px 10px'
            : hasParkingBanner
              ? '12px 10px 10px 10px'
              : '18px 10px 12px 10px',
      }}
    >
      {/* 헤더 섹션: 지점 Eyebrow 중앙 통합(전광판 노출 시) + ClearType 대형 타이틀 */}
      <div
        className="animate-fade-up"
        style={{
          textAlign: 'center',
          margin: '0 0 2px 0',
          animationDelay: '0.1s',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '10px',
        }}
      >
        {cleanStoreLabel && (showStoreBadge ?? Boolean(onReturnToIntro)) && (
          onReturnToIntro ? (
            <button
              type="button"
              onClick={onReturnToIntro}
              title={lang === 'KO' ? '대기화면으로 돌아가기' : 'Return to Intro'}
              style={{
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '7px 18px',
                borderRadius: '999px',
                background: '#ffffff',
                border: '1px solid #e2e8f0',
                boxShadow: '0 4px 12px rgba(15, 23, 42, 0.05), inset 0 1px 0 #ffffff',
                color: '#0f172a',
                fontSize: '16px',
                fontWeight: 800,
                letterSpacing: '-0.3px',
              }}
            >
              <MapPin size={16} strokeWidth={2.6} style={{ color: '#059669', flexShrink: 0 }} />
              <span>{cleanStoreLabel}</span>
            </button>
          ) : (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '7px 18px',
                borderRadius: '999px',
                background: '#ffffff',
                border: '1px solid #e2e8f0',
                boxShadow: '0 4px 12px rgba(15, 23, 42, 0.05), inset 0 1px 0 #ffffff',
                color: '#0f172a',
                fontSize: '16px',
                fontWeight: 800,
                letterSpacing: '-0.3px',
              }}
            >
              <MapPin size={16} strokeWidth={2.6} style={{ color: '#059669', flexShrink: 0 }} />
              <span>{cleanStoreLabel}</span>
            </div>
          )
        )}
        <h2 style={{ fontSize: '44px', fontWeight: 900, color: '#0f172a', margin: 0, letterSpacing: '-1.1px', lineHeight: 1.18, wordBreak: 'keep-all' }}>
          {t.welcome}
        </h2>
        <p style={{ fontSize: '21px', color: '#475569', fontWeight: 600, letterSpacing: '-0.3px', margin: 0, wordBreak: 'keep-all' }}>
          {subWelcomeText}
        </p>
      </div>

      {/* 🍱 2026 High-Visibility Kiosk Bento Box Grid */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: `${layoutMetrics.bentoGapPx}px`,
          width: '100%',
          maxWidth: '1040px',
          flex: 1,
          justifyContent: 'flex-start',
        }}
      >

        {/* Row 1: 2대 메인 히어로 (좌측: 예약 타석 체크인 / 우측: 1순위 연습타석 배정) */}
        {(effectiveOnCheckin || heroMenu) && (
          <div
            className="animate-fade-up"
            style={{
              animationDelay: '0.2s',
              display: 'grid',
              gridTemplateColumns: (effectiveOnCheckin && heroMenu) ? '1fr 1fr' : '1fr',
              gap: '20px',
            }}
          >
            {/* 📌 좌측: 예약 타석 체크인 (딥 포레스트 에메랄드 글래스 + 크리스탈 화이트 3D CTA) */}
            {effectiveOnCheckin && (
              <div
                onClick={() => handleCardClick('CHECKIN')}
                style={{
                  minHeight: `${layoutMetrics.heroMinHeightPx}px`,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  background:
                    'radial-gradient(circle at 88% 18%, rgba(52, 211, 153, 0.24) 0%, rgba(16, 185, 129, 0.04) 44%, transparent 66%), linear-gradient(145deg, #065f46 0%, #022c22 100%)',
                  borderRadius: '30px',
                  padding: isUltraDenseLayout ? '14px 24px' : '28px 32px',
                  border: '1.5px solid rgba(52, 211, 153, 0.48)',
                  boxShadow: '0 18px 38px rgba(2, 44, 34, 0.28), inset 0 1px 1.5px rgba(255, 255, 255, 0.28)',
                  cursor: 'pointer',
                  position: 'relative',
                  overflow: 'hidden',
                  transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                }}
                className="apple-card-hover shop-tactile-card"
              >
                <BookmarkCheck
                  size={120}
                  strokeWidth={1.3}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    right: '26px',
                    top: '44px',
                    color: 'rgba(167, 243, 208, 0.08)',
                    pointerEvents: 'none',
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', position: 'relative', zIndex: 1 }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '7px',
                      fontSize: '16px',
                      fontWeight: 800,
                      background: 'rgba(16, 185, 129, 0.24)',
                      color: '#a7f3d0',
                      padding: '7px 15px',
                      borderRadius: '999px',
                      letterSpacing: '-0.2px',
                      border: '1px solid rgba(52, 211, 153, 0.42)',
                    }}
                  >
                    <BookmarkCheck size={16} strokeWidth={2.5} aria-hidden="true" />
                    <span>{lang === 'KO' ? '모바일 예약 회원' : 'MOBILE BOOKING'}</span>
                  </span>
                  <div style={{ width: isUltraDenseLayout ? '40px' : '50px', height: isUltraDenseLayout ? '40px' : '50px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255, 255, 255, 0.14)', borderRadius: '50%', border: '1px solid rgba(255, 255, 255, 0.22)' }}>
                    <Play size={isUltraDenseLayout ? 18 : 22} fill="#ffffff" strokeWidth={0} style={{ color: '#ffffff', marginLeft: '2px' }} />
                  </div>
                </div>

                <div style={{ position: 'relative', zIndex: 1 }}>
                  <h3 style={{ fontSize: isUltraDenseLayout ? '32px' : '40px', fontWeight: 900, color: '#ffffff', margin: isUltraDenseLayout ? '0 0 4px 0' : '0 0 8px 0', letterSpacing: '-0.9px', lineHeight: 1.15 }}>
                    {lang === 'KO' ? '예약 타석 체크인' : 'Reservation Check-in'}
                  </h3>
                  <p
                    style={{
                      fontSize: isUltraDenseLayout ? '16.5px' : '20px',
                      color: '#d1fae5',
                      margin: isUltraDenseLayout ? '0 0 10px 0' : '0 0 22px 0',
                      lineHeight: isUltraDenseLayout ? 1.35 : 1.4,
                      fontWeight: 600,
                      letterSpacing: '-0.4px',
                      wordBreak: 'keep-all',
                      ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                    }}
                  >
                    {lang === 'KO' ? '회원권으로 모바일 예약하신 분은 체크인이 필요합니다.' : 'Check-in required for mobile app reservations.'}
                  </p>

                  {/* 3D 크리스탈 스노우 필 CTA */}
                  <div
                    className="decision-tactile-btn dashboard-hero-tactile-btn dashboard-hero-snow-btn"
                    style={{
                      '--decision-sheen-delay': '0.8s',
                      ...(isUltraDenseLayout ? { height: '54px', fontSize: '20px' } : {}),
                    } as React.CSSProperties}
                  >
                    <span style={{ position: 'relative', zIndex: 2 }}>
                      {lang === 'KO' ? '체크인 시작하기' : 'Start Check-in'}
                    </span>
                    <ArrowRight
                      size={24}
                      strokeWidth={3}
                      className="decision-btn-arrow"
                      aria-hidden="true"
                      style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* 🎯 우측(또는 단독 플래그십): 1순위 메인! 연습타석 배정 (미드나잇 에메랄드 글래스 + 3D 에메랄드 주얼 CTA) */}
            {heroMenu && (
              <div
                onClick={() => handleCardClick(heroMenu.menu_id, heroMenu.zone_ids || [])}
                style={{
                  minHeight: `${layoutMetrics.heroMinHeightPx}px`,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  background:
                    'radial-gradient(circle at 86% 18%, rgba(16, 185, 129, 0.24) 0%, rgba(16, 185, 129, 0.05) 40%, transparent 64%), linear-gradient(145deg, #1e2428 0%, #111417 100%)',
                  borderRadius: '30px',
                  padding: isUltraDenseLayout ? '14px 24px' : '28px 32px',
                  border: '1.5px solid rgba(52, 211, 153, 0.26)',
                  boxShadow: '0 18px 40px rgba(15, 23, 42, 0.24), inset 0 1px 1.5px rgba(255, 255, 255, 0.24)',
                  cursor: 'pointer',
                  position: 'relative',
                  overflow: 'hidden',
                  transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                }}
                className="apple-card-hover shop-tactile-card"
              >
                <Target
                  size={128}
                  strokeWidth={1.25}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    right: '28px',
                    top: '42px',
                    color: 'rgba(52, 211, 153, 0.08)',
                    pointerEvents: 'none',
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', position: 'relative', zIndex: 1 }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '7px',
                      fontSize: '16px',
                      fontWeight: 800,
                      background: 'rgba(16, 185, 129, 0.16)',
                      color: '#a7f3d0',
                      padding: '7px 15px',
                      borderRadius: '999px',
                      letterSpacing: '-0.2px',
                      border: '1px solid rgba(52, 211, 153, 0.36)',
                    }}
                  >
                    <Zap size={15} strokeWidth={2.6} fill="#34d399" style={{ color: '#34d399' }} aria-hidden="true" />
                    <span>{heroBadgeLabel}</span>
                  </span>
                  {practiceBays.length > 0 ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '16px',
                        fontWeight: 800,
                        color: liveAvailableCount > 0 ? '#ecfdf5' : '#fef3c7',
                        background: 'rgba(255, 255, 255, 0.09)',
                        padding: '7px 16px',
                        borderRadius: '999px',
                        border: liveAvailableCount > 0
                          ? '1px solid rgba(52, 211, 153, 0.38)'
                          : '1px solid rgba(251, 191, 36, 0.38)',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span
                        style={{
                          width: '8px',
                          height: '8px',
                          borderRadius: '50%',
                          background: liveAvailableCount > 0 ? '#10b981' : '#f59e0b',
                          boxShadow: liveAvailableCount > 0 ? '0 0 8px rgba(16, 185, 129, 0.8)' : 'none',
                        }}
                      />
                      <span>
                        {lang === 'KO'
                          ? (liveAvailableCount > 0 ? `즉시 이용 ${liveAvailableCount}석` : '대기 예약 가능')
                          : (liveAvailableCount > 0 ? `${liveAvailableCount} Available Now` : 'Waitlist Open')}
                      </span>
                    </span>
                  ) : (
                    <div style={{ width: isUltraDenseLayout ? '40px' : '50px', height: isUltraDenseLayout ? '40px' : '50px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255, 255, 255, 0.12)', borderRadius: '50%', border: '1px solid rgba(255, 255, 255, 0.2)' }}>
                      <Target size={isUltraDenseLayout ? 22 : 26} strokeWidth={2.4} style={{ color: '#6ee7b7' }} />
                    </div>
                  )}
                </div>

                <div style={{ position: 'relative', zIndex: 1 }}>
                  <h3
                    style={{
                      fontSize: isUltraDenseLayout ? '32px' : '40px',
                      fontWeight: 900,
                      color: '#ffffff',
                      margin: isUltraDenseLayout ? '0 0 4px 0' : '0 0 8px 0',
                      letterSpacing: '-0.9px',
                      lineHeight: 1.15,
                      display: 'flex',
                      alignItems: 'baseline',
                      flexWrap: 'wrap',
                      gap: '12px',
                    }}
                  >
                    <span>{heroTitleText}</span>
                    {heroTitleSubText && (
                      <span
                        style={{
                          fontSize: isUltraDenseLayout ? '22px' : '26px',
                          fontWeight: 800,
                          color: '#a7f3d0',
                          letterSpacing: '-0.5px',
                        }}
                      >
                        {heroTitleSubText}
                      </span>
                    )}
                  </h3>
                  <p
                    style={{
                      fontSize: isUltraDenseLayout ? '16.5px' : '20px',
                      color: '#cbd5e1',
                      margin: isUltraDenseLayout ? '0 0 10px 0' : '0 0 22px 0',
                      lineHeight: isUltraDenseLayout ? 1.35 : 1.4,
                      fontWeight: 600,
                      letterSpacing: '-0.4px',
                      wordBreak: 'keep-all',
                      ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                    }}
                  >
                    {heroDescText}
                  </p>

                  {/* 🌟 1순위 시그니처 3D 에메랄드 주얼 택타일 CTA */}
                  <div
                    className="decision-tactile-btn decision-btn-emerald dashboard-hero-tactile-btn"
                    style={{
                      '--decision-sheen-delay': '0s',
                      ...(isUltraDenseLayout ? { height: '54px', fontSize: '20px' } : {}),
                    } as React.CSSProperties}
                  >
                    <span style={{ position: 'relative', zIndex: 2 }}>
                      {heroActionText}
                    </span>
                    <ArrowRight
                      size={24}
                      strokeWidth={3}
                      className="decision-btn-arrow"
                      aria-hidden="true"
                      style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Row 2: 서브 카드 (항상 2열 대형 유지 · 홀수 개일 때 1순위 카드 풀폭 와이드 1+2 벤토) */}
        {gridSubMenus.length > 0 && (
          <div
            className="animate-fade-up"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: isUltraDenseLayout ? '10px' : isDenseSubGrid ? '14px' : '18px',
              marginTop: isDispenserMode
                ? '12px'
                : showSubSectionDivider
                  ? isUltraDenseLayout
                    ? '6px'
                    : isDenseSubGrid
                      ? '10px'
                      : '34px'
                  : isUltraDenseLayout
                    ? '4px'
                    : '12px',
              animationDelay: '0.3s',
            }}
          >
            {/* 메인 서비스 vs 부가·회원 서비스 섹션 구분 헤어라인 (파3 포함 시 의미 충돌 방지를 위해 자동 숨김) */}
            {showSubSectionDivider && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '16px',
                  padding: '0 6px',
                }}
              >
                <div style={{ flex: 1, height: '1px', background: 'linear-gradient(90deg, transparent 0%, #cbd5e1 100%)' }} />
                <span
                  style={{
                    fontSize: '15px',
                    fontWeight: 800,
                    color: '#64748b',
                    letterSpacing: '0.02em',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {lang === 'KO' ? '회원 · 부가 서비스' : 'MEMBER & ADDITIONAL SERVICES'}
                </span>
                <div style={{ flex: 1, height: '1px', background: 'linear-gradient(90deg, #cbd5e1 0%, transparent 100%)' }} />
              </div>
            )}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: gridSubMenus.length === 1 ? '1fr' : '1fr 1fr',
                gap: isUltraDenseLayout ? '12px' : hasParkingBanner && isDenseSubGrid ? '14px' : '20px',
              }}
            >
            {gridSubMenus.map((menu, index: number) => {
              const IconComp = ICON_MAP[menu.icon_type || ''] || Target;
              const theme = getSubMenuTheme(menu.menu_id);
              const BadgeIcon = theme.BadgeIcon;
              const isPar3 = canonicalizeKioskMenuId(menu.menu_id) === 'PAR3';
              const isFaceSelfEnrollCard = canonicalizeKioskMenuId(menu.menu_id) === 'FACE_SELF_ENROLL';
              const isWideCard =
                gridSubMenus.length === 1 || (gridSubMenus.length % 2 === 1 && index === 0);

              if (isWideCard) {
                return (
                  <div
                    key={menu.menu_id || index}
                    data-testid={isFaceSelfEnrollCard ? 'kiosk-face-self-enroll-btn' : undefined}
                    onClick={() => handleCardClick(menu.menu_id, menu.zone_ids || [])}
                    style={{
                      gridColumn: '1 / -1',
                      minHeight: `${layoutMetrics.wideCardMinHeightPx}px`,
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: isUltraDenseLayout ? '20px' : '28px',
                      padding: isUltraDenseLayout ? '12px 24px' : hasParkingBanner ? '20px 28px' : '26px 32px',
                      background: isPar3
                        ? 'linear-gradient(145deg, #059669 0%, #047857 50%, #064e3b 100%)'
                        : theme.wideBg || '#ffffff',
                      borderRadius: '28px',
                      border: isPar3
                        ? '1.5px solid rgba(52, 211, 153, 0.45)'
                        : theme.wideBorder || '1.5px solid #e2e8f0',
                      boxShadow: isPar3
                        ? '0 14px 32px rgba(6, 78, 59, 0.22), inset 0 1px 1.5px rgba(255, 255, 255, 0.3)'
                        : '0 12px 28px rgba(15, 23, 42, 0.06), inset 0 1px 0 #ffffff',
                      cursor: 'pointer',
                      position: 'relative',
                      overflow: 'hidden',
                      transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                    }}
                    className="apple-card-hover shop-tactile-card"
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '24px', minWidth: 0, flex: 1 }}>
                      {/* 68x68px 대형 3D 스쿼클 아이콘 타일 (UltraDense 시 52x52px 압축) */}
                      <div
                        style={{
                          width: isUltraDenseLayout ? '52px' : '68px',
                          height: isUltraDenseLayout ? '52px' : '68px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: isPar3 ? 'rgba(255, 255, 255, 0.18)' : theme.iconBg,
                          borderRadius: isUltraDenseLayout ? '16px' : '20px',
                          border: isPar3 ? '1px solid rgba(255, 255, 255, 0.35)' : theme.border,
                          boxShadow: isPar3
                            ? '0 3px 8px rgba(0, 0, 0, 0.1), inset 0 1px 1px rgba(255, 255, 255, 0.4)'
                            : '0 6px 14px rgba(15, 23, 42, 0.07), inset 0 1px 1px rgba(255, 255, 255, 0.85)',
                          flexShrink: 0,
                        }}
                      >
                        <IconComp size={isUltraDenseLayout ? 26 : 34} strokeWidth={2.4} style={{ color: isPar3 ? '#ffffff' : theme.iconColor }} />
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: isUltraDenseLayout ? '4px' : '8px', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                          <h3
                            style={{
                              fontSize: isUltraDenseLayout ? '27px' : '34px',
                              fontWeight: 900,
                              color: isPar3 ? '#ffffff' : '#0f172a',
                              margin: 0,
                              letterSpacing: '-0.8px',
                              lineHeight: 1.18,
                              wordBreak: 'keep-all',
                            }}
                          >
                            {menu.menu_name}
                          </h3>
                          {theme.badgeText && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                fontSize: isUltraDenseLayout ? '13.5px' : '15px',
                                fontWeight: 800,
                                color: theme.badgeColor,
                                background: theme.badgeBg,
                                padding: isUltraDenseLayout ? '4px 11px' : '5px 14px',
                                borderRadius: '999px',
                                letterSpacing: '-0.2px',
                                border: theme.badgeBorder || (isPar3 ? '1px solid rgba(255, 255, 255, 0.35)' : theme.border),
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <BadgeIcon size={13} strokeWidth={2.6} aria-hidden="true" />
                              <span>{theme.badgeText}</span>
                            </span>
                          )}
                        </div>
                        <p
                          style={{
                            fontSize: isUltraDenseLayout ? '16px' : '19.5px',
                            color: isPar3 ? '#d1fae5' : '#475569',
                            fontWeight: 600,
                            lineHeight: isUltraDenseLayout ? 1.35 : 1.45,
                            margin: 0,
                            letterSpacing: '-0.3px',
                            wordBreak: 'keep-all',
                            ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                          }}
                        >
                          {menu.description}
                        </p>
                      </div>
                    </div>

                    {/* 가로형 와이드 3D 택타일 CTA */}
                    <div
                      className="dashboard-sub-cta"
                      style={{
                        width: 'auto',
                        minWidth: isUltraDenseLayout ? '210px' : '244px',
                        height: isUltraDenseLayout ? '52px' : '66px',
                        padding: isUltraDenseLayout ? '0 22px' : '0 30px',
                        fontSize: isUltraDenseLayout ? '18.5px' : '21px',
                        flexShrink: 0,
                        background: theme.ctaBg,
                        color: theme.ctaColor,
                        border: theme.ctaBorder,
                        boxShadow: theme.ctaShadow,
                      }}
                    >
                      <span>{theme.actionLabel}</span>
                      <ArrowRight size={22} strokeWidth={2.8} className="decision-btn-arrow" aria-hidden="true" />
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={menu.menu_id || index}
                  data-testid={isFaceSelfEnrollCard ? 'kiosk-face-self-enroll-btn' : undefined}
                  onClick={() => handleCardClick(menu.menu_id, menu.zone_ids || [])}
                  style={{
                    minWidth: 0,
                    minHeight: `${layoutMetrics.subCardMinHeightPx}px`,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    padding: isUltraDenseLayout ? '11px 18px' : isDenseSubGrid ? '16px 22px' : '28px 30px',
                    background: isPar3
                      ? 'linear-gradient(145deg, #059669 0%, #047857 50%, #064e3b 100%)'
                      : isFaceSelfEnrollCard
                        ? 'radial-gradient(circle at 92% 18%, rgba(16, 185, 129, 0.08) 0%, rgba(16, 185, 129, 0.015) 48%, transparent 72%), #ffffff'
                        : '#ffffff',
                    borderRadius: '28px',
                    border: isPar3
                      ? '1.5px solid rgba(52, 211, 153, 0.45)'
                      : isFaceSelfEnrollCard
                        ? '1.5px solid #a7f3d0'
                        : '1.5px solid #e2e8f0',
                    boxShadow: isPar3
                      ? '0 14px 32px rgba(6, 78, 59, 0.22), inset 0 1px 1.5px rgba(255, 255, 255, 0.3)'
                      : isFaceSelfEnrollCard
                        ? '0 10px 26px rgba(5, 150, 105, 0.08), inset 0 1px 0 #ffffff'
                        : '0 10px 26px rgba(15, 23, 42, 0.055), inset 0 1px 0 #ffffff',
                    cursor: 'pointer',
                    transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                  }}
                  className="apple-card-hover shop-tactile-card"
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    {/* 3D 스쿼클 아이콘 타일 (UltraDense 44px · Dense 52px · 기본 60px) */}
                    <div
                      style={{
                        width: isUltraDenseLayout ? '44px' : isDenseSubGrid ? '52px' : '60px',
                        height: isUltraDenseLayout ? '44px' : isDenseSubGrid ? '52px' : '60px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: isPar3 ? 'rgba(255, 255, 255, 0.18)' : theme.iconBg,
                        borderRadius: isUltraDenseLayout ? '14px' : isDenseSubGrid ? '16px' : '18px',
                        border: isPar3 ? '1px solid rgba(255, 255, 255, 0.35)' : theme.border,
                        boxShadow: isPar3
                          ? '0 3px 8px rgba(0, 0, 0, 0.1), inset 0 1px 1px rgba(255, 255, 255, 0.4)'
                          : '0 4px 10px rgba(15, 23, 42, 0.06), inset 0 1px 1px rgba(255, 255, 255, 0.8)',
                      }}
                    >
                      <IconComp size={isUltraDenseLayout ? 24 : isDenseSubGrid ? 27 : 30} strokeWidth={2.4} style={{ color: isPar3 ? '#ffffff' : theme.iconColor }} />
                    </div>

                    {theme.badgeText && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontSize: isUltraDenseLayout ? '13.5px' : '15px',
                          fontWeight: 800,
                          color: theme.badgeColor,
                          background: theme.badgeBg,
                          padding: isUltraDenseLayout ? '4px 11px' : '6px 14px',
                          borderRadius: '999px',
                          letterSpacing: '-0.2px',
                          border: theme.badgeBorder || (isPar3 ? '1px solid rgba(255, 255, 255, 0.35)' : theme.border),
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <BadgeIcon size={13} strokeWidth={2.6} aria-hidden="true" />
                        <span>{theme.badgeText}</span>
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', flex: 1, marginTop: isUltraDenseLayout ? '6px' : isDenseSubGrid ? '12px' : '16px', minWidth: 0 }}>
                    <h3
                      style={{
                        fontSize: isUltraDenseLayout ? '26px' : isDenseSubGrid ? '30px' : '34px',
                        fontWeight: 900,
                        color: isPar3 ? '#ffffff' : '#0f172a',
                        margin: isUltraDenseLayout ? '0 0 4px 0' : isDenseSubGrid ? '0 0 6px 0' : '0 0 8px 0',
                        letterSpacing: '-0.7px',
                        lineHeight: 1.18,
                        wordBreak: 'keep-all',
                      }}
                    >
                      {menu.menu_name}
                    </h3>
                    <p
                      style={{
                        fontSize: isUltraDenseLayout ? '15.5px' : isDenseSubGrid ? '17.5px' : '19px',
                        color: isPar3 ? '#d1fae5' : '#475569',
                        fontWeight: 600,
                        lineHeight: isUltraDenseLayout ? 1.35 : 1.45,
                        margin: isUltraDenseLayout ? '0 0 8px 0' : isDenseSubGrid ? '0 0 14px 0' : '0 0 20px 0',
                        letterSpacing: '-0.3px',
                        wordBreak: 'keep-all',
                        ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                      }}
                    >
                      {menu.description}
                    </p>

                    {/* 시맨틱 경량 3D 택타일 액션 버튼 (메뉴별 고유 컬러 립 + ArrowRight 넛지) */}
                    <div
                      className="dashboard-sub-cta"
                      style={{
                        marginTop: 'auto',
                        ...(isUltraDenseLayout
                          ? { height: '46px', fontSize: '18px' }
                          : isDenseSubGrid
                            ? { height: '52px', fontSize: '19px' }
                            : {}),
                        background: theme.ctaBg,
                        color: theme.ctaColor,
                        border: theme.ctaBorder,
                        boxShadow: theme.ctaShadow,
                      }}
                    >
                      <span>{theme.actionLabel}</span>
                      <ArrowRight size={20} strokeWidth={2.8} className="decision-btn-arrow" aria-hidden="true" />
                    </div>
                  </div>
                </div>
              );
            })}
            </div>
          </div>
        )}

        {/* Row 3: 하단 독립형 신규 회원가입 & (BOTTOM_ROW 선택 시) 셀프 안면등록 배너 */}
        {(signupMenu || showFaceSelfEnrollInBottomRow) && (() => {
          const isSplitRow3 = Boolean(signupMenu && showFaceSelfEnrollInBottomRow);
          const handleFaceSelfEnrollTap = () => {
            if (!onOpenFaceSelfEnroll) return;
            const nowMs = Date.now();
            if (!shouldAllowDashboardCardTap(lastCardTapAtRef.current, nowMs)) {
              return;
            }
            lastCardTapAtRef.current = nowMs;
            onOpenFaceSelfEnroll();
          };

          const faceSelfEnrollCard = showFaceSelfEnrollInBottomRow ? (
            <div
              data-testid="kiosk-face-self-enroll-btn"
              className="animate-fade-up apple-card-hover shop-tactile-card"
              onClick={handleFaceSelfEnrollTap}
              style={{
                animationDelay: '0.42s',
                marginTop: isSplitRow3 ? 0 : 'auto',
                minHeight: `${layoutMetrics.signupMinHeightPx}px`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: isSplitRow3 ? '14px' : '20px',
                padding: isSplitRow3
                  ? isUltraDenseLayout || hasParkingBanner
                    ? '12px 18px'
                    : '16px 22px'
                  : isUltraDenseLayout || hasParkingBanner
                    ? '14px 26px'
                    : '18px 30px',
                background: '#ffffff',
                borderRadius: '28px',
                border: '1.5px solid #a7f3d0',
                boxShadow: '0 10px 26px rgba(5, 150, 105, 0.08), inset 0 1px 0 #ffffff',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: isSplitRow3 ? '12px' : '18px', flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    width: isSplitRow3 ? '52px' : '62px',
                    height: isSplitRow3 ? '52px' : '62px',
                    borderRadius: '18px',
                    background: 'linear-gradient(145deg, #ecfdf5 0%, #d1fae5 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: '1px solid rgba(5, 150, 105, 0.28)',
                    boxShadow: '0 4px 10px rgba(5, 150, 105, 0.1)',
                    flexShrink: 0,
                  }}
                >
                  <ScanFace size={isSplitRow3 ? 26 : 30} strokeWidth={2.4} style={{ color: '#059669' }} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: isSplitRow3 ? 'nowrap' : 'wrap', minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: isSplitRow3 ? '22px' : '28px',
                        fontWeight: 900,
                        color: '#0f172a',
                        letterSpacing: '-0.6px',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {lang === 'KO' ? '안면 등록' : 'Face Register'}
                    </span>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        fontSize: isSplitRow3 ? '12.5px' : '13.5px',
                        fontWeight: 800,
                        color: '#047857',
                        background: 'rgba(16, 185, 129, 0.1)',
                        padding: isSplitRow3 ? '2px 8px' : '3px 10px',
                        borderRadius: '999px',
                        border: '1px solid rgba(16, 185, 129, 0.28)',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {lang === 'KO' ? '최초 1회' : '1st Time'}
                    </span>
                  </div>
                  <p
                    style={{
                      fontSize: isSplitRow3 ? '15.5px' : '18px',
                      color: '#475569',
                      fontWeight: 600,
                      margin: 0,
                      wordBreak: 'keep-all',
                      ...(isSplitRow3 ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                    }}
                  >
                    {lang === 'KO'
                      ? isSplitRow3
                        ? '미등록 회원 셀프 촬영'
                        : '안면 미등록 기존 회원이 휴대폰 번호 조회 후 최초 1회 셀프 등록합니다.'
                      : 'First-time self face registration for existing members.'}
                  </p>
                </div>
              </div>

              <div
                className="dashboard-sub-cta"
                style={{
                  width: 'auto',
                  background: 'linear-gradient(180deg, #ecfdf5 0%, #d1fae5 100%)',
                  color: '#065f46',
                  border: '1.5px solid #6ee7b7',
                  boxShadow:
                    'inset 0 1.5px 0 rgba(255, 255, 255, 0.95), inset 0 -3px 0 rgba(5, 150, 105, 0.18), 0 4px 10px rgba(5, 150, 105, 0.08)',
                  minWidth: isSplitRow3 ? '106px' : '180px',
                  padding: isSplitRow3 ? '0 16px' : '0 24px',
                  fontSize: isSplitRow3 ? '18px' : '20px',
                  flexShrink: 0,
                }}
              >
                <span>{lang === 'KO' ? (isSplitRow3 ? '등록' : '안면 등록하기') : 'Register'}</span>
                <ArrowRight size={19} strokeWidth={2.8} className="decision-btn-arrow" aria-hidden="true" />
              </div>
            </div>
          ) : null;

          const signupCard = signupMenu ? (
            <div
              className="animate-fade-up apple-card-hover shop-tactile-card"
              onClick={() => handleCardClick(signupMenu.menu_id, signupMenu.zone_ids || [])}
              style={{
                animationDelay: '0.4s',
                marginTop: isSplitRow3 ? 0 : 'auto',
                minHeight: `${layoutMetrics.signupMinHeightPx}px`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: isSplitRow3 ? '14px' : '20px',
                padding: isSplitRow3
                  ? isUltraDenseLayout || hasParkingBanner
                    ? '12px 18px'
                    : '16px 22px'
                  : isUltraDenseLayout || hasParkingBanner
                    ? '14px 26px'
                    : '18px 30px',
                background: '#ffffff',
                borderRadius: '28px',
                border: '1.5px solid #e2e8f0',
                boxShadow: '0 10px 26px rgba(15, 23, 42, 0.055), inset 0 1px 0 #ffffff',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: isSplitRow3 ? '12px' : '18px', flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    width: isSplitRow3 ? '52px' : '62px',
                    height: isSplitRow3 ? '52px' : '62px',
                    borderRadius: '18px',
                    background: 'linear-gradient(145deg, #eff6ff 0%, #dbeafe 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: '1px solid rgba(0, 113, 227, 0.22)',
                    boxShadow: '0 4px 10px rgba(0, 113, 227, 0.08)',
                    flexShrink: 0,
                  }}
                >
                  <UserPlus size={isSplitRow3 ? 26 : 30} strokeWidth={2.4} style={{ color: '#0071e3' }} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: isSplitRow3 ? 'nowrap' : 'wrap', minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: isSplitRow3 ? '22px' : '28px',
                        fontWeight: 900,
                        color: '#0f172a',
                        letterSpacing: '-0.6px',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {lang === 'KO' ? (signupMenu.menu_name || '신규 회원가입') : 'New Member Sign Up'}
                    </span>
                    {!isSplitRow3 && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontSize: '15px',
                          fontWeight: 800,
                          color: '#0071e3',
                          background: 'rgba(0, 113, 227, 0.08)',
                          padding: '4px 12px',
                          borderRadius: '999px',
                          border: '1px solid rgba(0, 113, 227, 0.22)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <Zap size={13} strokeWidth={2.6} fill="#0071e3" aria-hidden="true" />
                        <span>{lang === 'KO' ? '3초 간편등록' : 'Quick Join'}</span>
                      </span>
                    )}
                  </div>
                  <p
                    style={{
                      fontSize: isSplitRow3 ? '15.5px' : '18px',
                      color: '#475569',
                      fontWeight: 600,
                      margin: 0,
                      wordBreak: 'keep-all',
                      ...(isSplitRow3 ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                    }}
                  >
                    {lang === 'KO'
                      ? isSplitRow3
                        ? '휴대폰 번호 3초 간편 가입'
                        : (signupMenu.description || '휴대폰 번호 인증으로 손쉽게 신규 회원 등록합니다.')
                      : 'Register in 3 seconds to assign your teebox.'}
                  </p>
                </div>
              </div>

              <div
                className="decision-tactile-btn dashboard-signup-cta"
                style={{
                  '--decision-sheen-delay': '1.6s',
                  ...(isSplitRow3 ? { minWidth: '106px', padding: '0 16px', fontSize: '18px' } : {}),
                } as React.CSSProperties}
              >
                <span style={{ position: 'relative', zIndex: 2 }}>
                  {lang === 'KO' ? (isSplitRow3 ? '가입' : '회원가입 시작하기') : 'Sign Up'}
                </span>
                <ArrowRight
                  size={isSplitRow3 ? 19 : 20}
                  strokeWidth={2.8}
                  className="decision-btn-arrow"
                  aria-hidden="true"
                  style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                />
              </div>
            </div>
          ) : null;

          if (isSplitRow3) {
            return (
              <div
                data-testid="kiosk-row3-split-grid"
                style={{
                  marginTop: 'auto',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '18px',
                }}
              >
                {signupCard}
                {faceSelfEnrollCard}
              </div>
            );
          }

          return signupCard || faceSelfEnrollCard;
        })()}

        {/* Row 4: 공식 옵션 — 외부 주차할인 웹 팝업 등록 배너 (매장/기기 설정 ON + 유효 URL일 때만 노출) */}
        {hasParkingBanner && parkingConfig && onOpenParking && (
          <div
            data-testid="kiosk-parking-btn"
            className="animate-fade-up apple-card-hover shop-tactile-card"
            onClick={() => {
              const nowMs = Date.now();
              if (!shouldAllowDashboardCardTap(lastCardTapAtRef.current, nowMs)) {
                return;
              }
              lastCardTapAtRef.current = nowMs;
              onOpenParking();
            }}
            style={{
              animationDelay: '0.45s',
              minHeight: `${layoutMetrics.parkingMinHeightPx}px`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '20px',
              padding: isUltraDenseLayout || isDenseSubGrid ? '12px 26px' : '16px 30px',
              background: '#ffffff',
              borderRadius: '28px',
              border: '1.5px solid #cbd5e1',
              boxShadow: '0 10px 26px rgba(15, 23, 42, 0.055), inset 0 1px 0 #ffffff',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '18px', minWidth: 0 }}>
              <div
                style={{
                  width: '58px',
                  height: '58px',
                  borderRadius: '18px',
                  background: 'linear-gradient(145deg, #ecfdf5 0%, #d1fae5 100%)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: '1px solid rgba(5, 150, 105, 0.28)',
                  boxShadow: '0 4px 10px rgba(5, 150, 105, 0.08)',
                  flexShrink: 0,
                }}
              >
                <CarFront size={28} strokeWidth={2.4} style={{ color: '#059669' }} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px' }}>
                  <span style={{ fontSize: '26px', fontWeight: 900, color: '#0f172a', letterSpacing: '-0.6px' }}>
                    {lang === 'KO' ? (parkingConfig.buttonLabel || DEFAULT_PARKING_BUTTON_LABEL) : 'Parking Discount'}
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '14px',
                      fontWeight: 800,
                      color: '#047857',
                      background: 'rgba(16, 185, 129, 0.1)',
                      padding: '4px 12px',
                      borderRadius: '999px',
                      border: '1px solid rgba(16, 185, 129, 0.28)',
                    }}
                  >
                    <span>{lang === 'KO' ? '차량번호 할인 등록' : 'Self Registration'}</span>
                  </span>
                </div>
                <p style={{ fontSize: '17px', color: '#475569', fontWeight: 600, margin: 0, wordBreak: 'keep-all' }}>
                  {lang === 'KO'
                    ? '별도 로그인 없이 차량번호를 직접 입력해 주차 할인을 적용합니다.'
                    : 'Enter your license plate number directly to apply parking validation.'}
                </p>
              </div>
            </div>

            <div
              className="dashboard-sub-cta"
              style={{
                background: 'linear-gradient(180deg, #ecfdf5 0%, #d1fae5 100%)',
                color: '#065f46',
                border: '1.5px solid #6ee7b7',
                boxShadow:
                  'inset 0 1.5px 0 rgba(255, 255, 255, 0.95), inset 0 -3px 0 rgba(5, 150, 105, 0.18), 0 4px 10px rgba(5, 150, 105, 0.08)',
                minWidth: '170px',
                flexShrink: 0,
              }}
            >
              <span>{lang === 'KO' ? '주차권 입력' : 'Open'}</span>
              <ArrowRight size={20} strokeWidth={2.8} className="decision-btn-arrow" aria-hidden="true" />
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
