import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  BookmarkCheck,
  Calendar,
  CarFront,
  Clock,
  Compass,
  Flag,
  Gift,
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
  resolveEffectiveKioskUiTheme,
  applyKioskSubMenuOrder,
  DEFAULT_PARKING_BUTTON_LABEL,
  type KioskFaceSelfEnrollPlacement,
  type KioskMenuVisibilityMap,
  type KioskParkingConfig,
  type KioskUiTheme,
} from '../../stores/kioskSettings';
import type { Bay, KioskMenuConfig } from '../../services/api';
import { isBayTrulyAvailableForKiosk } from '../../utils/bayStatusGuard';
import {
  evaluateKioskSelfServiceBadgeState,
  type KioskSelfServiceWindowMeta,
} from '../../utils/selfServiceWindow';
import { KioskLiveClock } from '../KioskLiveClock';
import { resolveDispenserLocationLabel } from '../dispenser/dispenserFlowUtils';

const TRANSLATIONS = {
  KO: {
    welcome: '원하시는 서비스를 선택해 주세요',
    subWelcome: '터치 한 번으로 빠르게 회원인증 및 타석을 배정받으실 수 있습니다.',
    recommend: '가장 빠른 예약',
    practiceTeebox: '타석 배정',
    practiceTeeboxSub: '원하시는 타석을 직접 선택하거나 자동 배정받습니다.',
    par3Course: '파3 코스 배정',
    par3CourseSub: '천연 잔디 파3 연습 라운딩 코스를 간편하게 예약하고 배정받습니다.',
    purchaseMembership: '회원권/상품 구매',
    purchaseMembershipSub: '회원권·횟수권 및 매장 상품을 간편하게 구매합니다.',
    moveBay: '타석 이동',
    moveBaySub: '이용 중인 타석을 다른 빈 타석으로 이동 변경합니다.',
    lockerExtend: '라카 연장',
    lockerExtendSub: '이용 중인 개인 사물함(라카)의 만료 기간을 즉시 연장 결제합니다.',
    signUp: '회원가입',
    signUpSub: '처음 방문하셨나요? 이름과 휴대폰 번호로 바로 가입하세요.',
  },
  EN: {
    welcome: 'Please select a service',
    subWelcome: 'Quickly authenticate and assign your teebox with a single touch.',
    recommend: 'FASTEST BOOKING',
    practiceTeebox: 'Practice Teebox',
    practiceTeeboxSub: 'Assign your teebox instantly using active membership pass or daily ticket.',
    par3Course: 'Par-3 Course Booking',
    par3CourseSub: 'Quickly reserve and get assigned for natural grass Par-3 practice roundings.',
    purchaseMembership: 'Passes & Store',
    purchaseMembershipSub: 'Purchase memberships, passes, and store items.',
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
  GIFT: Gift,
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
        ? '휴대폰 번호 조회로 최초 1회 셀프 등록합니다.'
        : 'Look up your phone number to register your face once.',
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

export function insertSelfServiceExtendIntoSubMenus(
  subMenus: ReadonlyArray<KioskMenuConfig>,
  enabled: boolean,
  lang: 'KO' | 'EN' = 'KO'
): KioskMenuConfig[] {
  const cleaned = subMenus.filter(
    (m) => canonicalizeKioskMenuId(m.menu_id) !== 'SELF_SERVICE_EXTEND'
  );
  if (!enabled) {
    return cleaned;
  }
  const selfServiceMenu: KioskMenuConfig = {
    menu_id: 'SELF_SERVICE_EXTEND',
    menu_name: lang === 'KO' ? '서비스 시간 연장' : 'Free Time Extend',
    description:
      lang === 'KO'
        ? '이용 중인 타석에 무료 추가 서비스 시간을 간편하게 연장합니다.'
        : 'Add complimentary extra practice time to your active teebox.',
    zone_ids: [],
    is_active: true,
    sort_order: 5.5,
    icon_type: 'GIFT',
  };
  const moveIdx = cleaned.findIndex(
    (m) => canonicalizeKioskMenuId(m.menu_id) === 'MOVE_BAY'
  );
  if (moveIdx >= 0) {
    return [...cleaned.slice(0, moveIdx + 1), selfServiceMenu, ...cleaned.slice(moveIdx + 1)];
  }
  return [...cleaned, selfServiceMenu];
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
  shortgameWalkInCategoryName?: string | null;
  operationMode?: 'STANDARD' | 'BALL_DISPENSER';
  dispenserLocationLabel?: string | null;
  parkingConfig?: KioskParkingConfig | null;
  onOpenParking?: () => void;
  faceSelfEnrollEnabled?: boolean;
  faceSelfEnrollPlacement?: KioskFaceSelfEnrollPlacement;
  onOpenFaceSelfEnroll?: () => void;
  selfServiceExtendEnabled?: boolean;
  selfServiceWindowMeta?: KioskSelfServiceWindowMeta | null;
  isStoreClosed?: boolean;
  onSelfServiceExtend?: () => void;
  onMenuClick?: (menuId: string, zoneIds: (string | number)[]) => void;
  /** true: 상단 타석 현황판이 비표시(HIDDEN)되어 전체 가용 높이(~1,816px)를 여유 중앙 배치로 활용할 수 있는 상태 */
  topDashboardHidden?: boolean;
  /** true: KioskApp 최상단(y=0) 도킹 슬롯에 FaceSelfEnrollTopNoticeBoard가 이미 렌더링되어 내부 중복 렌더를 생략 */
  topNoticeDockedInShell?: boolean;
  /** true: MEMBER_REGISTER/MEMBER_AUTH 등 모달 오버레이가 전면에 떠 있어 대시보드가 비활성 배경 상태 */
  isBackdropInert?: boolean;
  /** 화면 디자인 테마 (미전달 시 설정 및 URL ?theme= 자동 해석) */
  uiTheme?: KioskUiTheme;
  /** 메인 화면 중단 서브 메뉴 사용자 지정 순서 (미전달 시 settings.subMenuOrder 사용) */
  subMenuOrder?: string[];
}

export interface FaceSelfEnrollDispenserInfo {
  openTime?: string;
  closeTime?: string;
  is24h?: boolean;
  plcOnline?: boolean | null;
}

export interface FaceSelfEnrollTopNoticeBoardProps {
  lang: 'KO' | 'EN';
  docked?: boolean;
  storeLabel?: string;
  onReturnToIntro?: () => void;
  compact?: boolean;
  dispenserInfo?: FaceSelfEnrollDispenserInfo;
  uiTheme?: KioskUiTheme;
  onStartEnroll: () => void;
}

/**
 * 골프 클럽 포레스트 그린·차콜 세계관과 조화되는 웜 샴페인 골드 최상단 도킹 공지 보드
 * (오픈·도입 초기 2주 집중형 — 기존 미등록 회원 안내 문구 52px 초대형 강조 + Zero-Emoji)
 */
export const FaceSelfEnrollTopNoticeBoard: React.FC<FaceSelfEnrollTopNoticeBoardProps> = ({
  lang,
  docked = false,
  storeLabel,
  onReturnToIntro,
  compact = false,
  dispenserInfo,
  uiTheme,
  onStartEnroll,
}) => {
  const { settings } = useKioskSettings();
  const isClassicTheme = (uiTheme ?? resolveEffectiveKioskUiTheme(settings.uiTheme)) === 'CLASSIC';
  const cleanLabel = (storeLabel || '')
    .replace(/^골포스\s*/, '')
    .replace(/^로컬마스터\s*/, '')
    .trim();

  const dispenserHoursLabel = dispenserInfo
    ? dispenserInfo.is24h
      ? lang === 'KO'
        ? '24시간 운영'
        : 'Open 24H'
      : `${dispenserInfo.openTime || '06:00'} ~ ${dispenserInfo.closeTime || '23:00'}`
    : null;
  const dispenserPlcHealthy = dispenserInfo ? dispenserInfo.plcOnline !== false : true;
  const dispenserDotColor =
    dispenserInfo?.plcOnline === null || dispenserInfo?.plcOnline === undefined
      ? '#78847E'
      : dispenserPlcHealthy
        ? 'var(--kiosk-vacant, #1A7A55)'
        : 'var(--kiosk-amber, #B4691E)';
  const dispenserStatusLabel =
    dispenserInfo?.plcOnline === null || dispenserInfo?.plcOnline === undefined
      ? lang === 'KO'
        ? '배급기 상태 확인 중'
        : 'Checking Dispenser'
      : dispenserPlcHealthy
        ? lang === 'KO'
          ? '1·2층 배급기 정상'
          : '1F·2F Dispenser Ready'
        : lang === 'KO'
          ? '배급기 점검 중'
          : 'Dispenser Check';

  return (
    <section
      data-testid="kiosk-face-self-enroll-btn"
      data-placement="TOP_BANNER"
      data-docked={docked ? 'true' : 'false'}
      aria-label={lang === 'KO' ? '기존 회원 안면인식 등록 공지' : 'Face Recognition Registration Notice'}
      className={docked ? undefined : 'animate-fade-up apple-card-hover shop-tactile-card'}
      onClick={onStartEnroll}
      style={{
        width: '100%',
        ...(docked
          ? {
              borderRadius: '0 0 42px 42px',
              padding: compact ? '22px 36px 28px 36px' : '28px 42px 38px 42px',
              borderBottom: isClassicTheme ? '2.5px solid #d97706' : '2.5px solid var(--kiosk-accent, #B38E52)',
            }
          : {
              maxWidth: '1040px',
              borderRadius: '32px',
              padding: compact ? '24px 30px 22px 30px' : '32px 38px 30px 38px',
              border: isClassicTheme ? '2px solid #d97706' : '2px solid var(--kiosk-accent, #B38E52)',
              animationDelay: '0.05s',
            }),
        background: isClassicTheme
          ? 'radial-gradient(circle at 90% 10%, rgba(217, 119, 6, 0.14) 0%, rgba(251, 191, 36, 0.06) 44%, transparent 72%), linear-gradient(180deg, #fffdf7 0%, #fef7e0 60%, #fdecc2 100%)'
          : 'radial-gradient(circle at 90% 10%, rgba(179, 142, 82, 0.16) 0%, rgba(223, 192, 134, 0.06) 44%, transparent 72%), linear-gradient(180deg, var(--kiosk-surface-soft, #FAF8F2) 0%, #F4EFE3 60%, #EDE5D4 100%)',
        boxShadow: '0 18px 40px rgba(15, 36, 29, 0.10), inset 0 -1px 0 rgba(255, 255, 255, 0.72)',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? '18px' : '26px',
        flexShrink: 0,
        boxSizing: 'border-box',
        userSelect: 'none',
      }}
    >
      {/* 도킹 모드 전용 1단 유틸리티 바: 지점 배지 + 공지 태그 + 실시간 시계 통합 */}
      {docked && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            paddingBottom: compact ? '14px' : '20px',
            borderBottom: '1px solid rgba(179, 142, 82, 0.24)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
            <div
              onClick={(e) => {
                if (!onReturnToIntro) return;
                e.stopPropagation();
                onReturnToIntro();
              }}
              title={onReturnToIntro ? (lang === 'KO' ? '대기화면으로 돌아가기' : 'Return to Intro') : undefined}
              style={{
                cursor: onReturnToIntro ? 'pointer' : 'default',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 20px',
                borderRadius: '999px',
                background: '#FFFFFF',
                border: '1px solid rgba(179, 142, 82, 0.34)',
                boxShadow: '0 2px 8px rgba(15, 36, 29, 0.06)',
                flexShrink: 0,
              }}
            >
              <MapPin size={17} strokeWidth={2.5} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
              <span style={{ fontSize: '18px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.3px' }}>
                {cleanLabel || 'GOLF CLUB'}
              </span>
            </div>
            <span
              aria-hidden="true"
              style={{
                width: '1px',
                height: '18px',
                background: 'rgba(179, 142, 82, 0.28)',
                flexShrink: 0,
              }}
            />
            {dispenserInfo ? (
              <div
                data-testid="face-top-banner-dispenser-meta"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '12px',
                  minWidth: 0,
                  flexWrap: 'nowrap',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '16.5px',
                    fontWeight: 700,
                    color: 'var(--kiosk-ink-body, #4D5A54)',
                    fontVariantNumeric: 'tabular-nums',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Clock size={15} strokeWidth={2.3} style={{ color: '#8A6B38', flexShrink: 0 }} />
                  <span>{dispenserHoursLabel}</span>
                </span>
                <span
                  aria-hidden="true"
                  style={{
                    width: '1px',
                    height: '14px',
                    background: 'rgba(179, 142, 82, 0.26)',
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '7px',
                    padding: '5px 13px',
                    borderRadius: '999px',
                    background: dispenserPlcHealthy ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-amber-bg, #FAF0E4)',
                    border: dispenserPlcHealthy ? '1px solid var(--kiosk-sage-border, #8FC4AA)' : '1px solid #D9A066',
                    fontSize: '15.5px',
                    fontWeight: 800,
                    color: dispenserPlcHealthy ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-amber-ink, #9A5412)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: dispenserDotColor,
                      flexShrink: 0,
                    }}
                  />
                  <span>{dispenserStatusLabel}</span>
                </span>
              </div>
            ) : (
              <span
                style={{
                  fontSize: '17.5px',
                  fontWeight: 800,
                  color: '#8A6B38',
                  letterSpacing: '-0.2px',
                  whiteSpace: 'nowrap',
                }}
              >
                {lang === 'KO' ? '안면인식 도입 집중 안내' : 'FACE RECOGNITION NOTICE'}
              </span>
            )}
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            style={{ flexShrink: 0 }}
          >
            <KioskLiveClock lang={lang} variant="compact" />
          </div>
        </div>
      )}

      {/* 2단: 초대형 58px 핵심 안내 문구 + 우측 브론즈 골드 Face ID 심볼 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '24px',
          minWidth: 0,
          padding: compact ? '2px 0' : '6px 0',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: compact ? '10px' : '14px' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: compact ? '6px 16px' : '8px 20px',
                borderRadius: '999px',
                background: 'var(--kiosk-primary, #143B2E)',
                color: 'var(--kiosk-surface-soft, #FAF8F2)',
                fontSize: compact ? '16px' : '18px',
                fontWeight: 900,
                letterSpacing: '-0.2px',
                boxShadow: '0 4px 12px rgba(20, 59, 46, 0.22)',
                whiteSpace: 'nowrap',
              }}
            >
              {lang === 'KO' ? '기존 미등록 회원 필독' : 'EXISTING MEMBERS'}
            </span>
            <span
              style={{
                fontSize: compact ? '17px' : '19px',
                fontWeight: 800,
                color: '#8A6B38',
                letterSpacing: '-0.2px',
                whiteSpace: 'nowrap',
              }}
            >
              {lang === 'KO' ? '최초 1회 · 3초 간편 등록' : 'FIRST-TIME ONLY · 3 SEC'}
            </span>
          </div>

          <div
            style={{
              fontSize: compact ? '27px' : '34px',
              fontWeight: 800,
              color: 'var(--kiosk-ink-body, #4D5A54)',
              letterSpacing: '-0.9px',
              lineHeight: 1.24,
              wordBreak: 'keep-all',
            }}
          >
            {lang === 'KO' ? '기존 회원님은 이용 전 먼저' : 'Existing Members: Before Playing,'}
          </div>

          <h3
            style={{
              fontSize: compact ? '48px' : '58px',
              fontWeight: 900,
              color: 'var(--kiosk-ink, #0F241D)',
              margin: '6px 0 0 0',
              letterSpacing: '-2px',
              lineHeight: 1.12,
              wordBreak: 'keep-all',
            }}
          >
            {lang === 'KO' ? (
              <>
                <span style={{ color: '#8A6B38' }}>안면인식 등록</span>
                <span>을 진행해 주세요</span>
              </>
            ) : (
              <>
                <span style={{ color: '#8A6B38' }}>Register Your Face</span>
                <span> First</span>
              </>
            )}
          </h3>

          <p
            style={{
              fontSize: compact ? '18.5px' : '21.5px',
              fontWeight: 600,
              color: 'var(--kiosk-ink-sub, #5A6862)',
              margin: compact ? '10px 0 0 0' : '14px 0 0 0',
              letterSpacing: '-0.35px',
              lineHeight: 1.42,
              wordBreak: 'keep-all',
            }}
          >
            {lang === 'KO'
              ? '휴대폰 번호 조회 후 카메라 정면 3초 촬영이면 완료! 다음부터 얼굴로 바로 배정됩니다.'
              : 'Look up your phone number and scan your face in 3 seconds for instant check-ins.'}
          </p>
        </div>

        <div
          style={{
            width: compact ? '84px' : '104px',
            height: compact ? '84px' : '104px',
            borderRadius: '28px',
            background: '#FFFFFF',
            border: '2px solid rgba(179, 142, 82, 0.45)',
            boxShadow: '0 12px 28px rgba(15, 36, 29, 0.10), inset 0 1px 0 #FFFFFF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <ScanFace size={compact ? 44 : 56} strokeWidth={2.05} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
        </div>
      </div>

      {/* 3단: 박스 없는 1px 브론즈 헤어라인 3단계 요약 */}
      <div
        style={{
          paddingTop: compact ? '14px' : '20px',
          paddingBottom: compact ? '0px' : '4px',
          borderTop: '1px solid rgba(179, 142, 82, 0.28)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
        }}
      >
        {(lang === 'KO'
          ? [
              { no: '01', label: '휴대폰 번호 조회' },
              { no: '02', label: '카메라 정면 3초 촬영' },
              { no: '03', label: '등록 완료 · 얼굴로 바로 이용' },
            ]
          : [
              { no: '01', label: 'Phone Lookup' },
              { no: '02', label: '3-Sec Face Scan' },
              { no: '03', label: 'Done · Instant Face Auth' },
            ]
        ).map((item, idx, arr) => (
          <React.Fragment key={item.no}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', minWidth: 0 }}>
              <span
                style={{
                  fontSize: compact ? '16px' : '18px',
                  fontWeight: 900,
                  color: '#8A6B38',
                  fontVariantNumeric: 'tabular-nums',
                  letterSpacing: '0.02em',
                  flexShrink: 0,
                }}
              >
                {item.no}
              </span>
              <span
                style={{
                  fontSize: compact ? '17.5px' : '20px',
                  fontWeight: 700,
                  color: 'var(--kiosk-ink, #0F241D)',
                  letterSpacing: '-0.35px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {item.label}
              </span>
            </div>
            {idx < arr.length - 1 && (
              <span
                aria-hidden="true"
                style={{
                  width: '1px',
                  height: '20px',
                  background: 'rgba(179, 142, 82, 0.28)',
                  flexShrink: 0,
                }}
              />
            )}
          </React.Fragment>
        ))}
      </div>

      {/* 4단: 매트 헤리티지 포레스트 + 샴페인 골드 포인트 풀폭 CTA */}
      <div
        style={{
          width: '100%',
          height: compact ? '76px' : '92px',
          padding: '0 32px',
          borderRadius: '999px',
          background: isClassicTheme
            ? 'linear-gradient(180deg, #27272a 0%, #18181b 100%)'
            : 'linear-gradient(180deg, var(--kiosk-primary-hi, #1B4B3B) 0%, var(--kiosk-primary, #143B2E) 100%)',
          color: 'var(--kiosk-surface-soft, #FAF8F2)',
          border: isClassicTheme ? '1.5px solid #18181b' : '1.5px solid #0F2B21',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 12px 26px rgba(15, 36, 29, 0.22)',
          fontSize: compact ? '24px' : '28px',
          fontWeight: 800,
          letterSpacing: '-0.6px',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '14px',
        }}
      >
        <span>{lang === 'KO' ? '지금 안면 등록하기' : 'Register Your Face Now'}</span>
        <ArrowRight
          size={compact ? 25 : 29}
          strokeWidth={2.8}
          className="decision-btn-arrow"
          aria-hidden="true"
          style={{ color: 'var(--kiosk-accent-hi, #DFC086)', flexShrink: 0 }}
        />
      </div>
    </section>
  );
};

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
  if (nowMs < lastTapAtMs) return true;
  return nowMs - lastTapAtMs >= cooldownMs;
}

/**
 * 대시보드 카드 탭 디바운스 획득 헬퍼.
 * - 배경 비활성(isBackdropInert) 상태에서는 모든 카드 탭을 차단한다.
 * - 정상 활성 상태에서는 350ms 따닥 연타를 차단하고 허용 시 타임스탬프를 갱신한다.
 */
export function tryAcquireDashboardCardTap(
  lastTapAtRef: { current: number },
  nowMs: number = Date.now(),
  isBackdropInert: boolean = false,
  cooldownMs: number = 350
): boolean {
  if (isBackdropInert) return false;
  if (!shouldAllowDashboardCardTap(lastTapAtRef.current, nowMs, cooldownMs)) {
    return false;
  }
  lastTapAtRef.current = nowMs;
  return true;
}

export interface KioskDashboardLayoutMetrics {
  isDenseSubGrid: boolean;
  isUltraDenseLayout: boolean;
  isSpaciousCentered: boolean;
  outerGapPx: number;
  bentoGapPx: number;
  subGridGapPx: number;
  heroMinHeightPx: number;
  wideCardMinHeightPx: number;
  subCardMinHeightPx: number;
  signupMinHeightPx: number;
  parkingMinHeightPx: number;
}

/**
 * Why(BUG-07 & HIDDEN 중앙 여유화):
 * - 상단 타석 현황판 표시 시(가용 ~1,254px)에는 주차 배너 ON 또는 5개+ 서브메뉴 시 밀집 압축으로 하단 잘림을 차단한다.
 * - 상단 타석 현황판 없음(HIDDEN) + 일반(STANDARD) 모드(가용 ~1,816px)에서는 불필요한 UltraDense 압축을 풀고
 *   상하 간격을 넓혀 27인치 세로 키오스크의 터치 골든 존(화면 중앙~중하단)에 균형 배치한다(BALL_DISPENSER 모드는 원형 유지).
 */
export function resolveEffectiveFaceSelfEnrollPlacement(
  placement: KioskFaceSelfEnrollPlacement,
  topDashboardHidden: boolean,
  isDispenserMode: boolean
): KioskFaceSelfEnrollPlacement {
  // Why: 최상단 공지 강조(TOP_BANNER)는 일반(STANDARD) 모드에서는 상단 타석 현황판과 수직 공간을 공유하므로
  //      현황판이 숨겨진(topDashboardHidden=true) 경우에만 노출하고, 무타석 BALL_DISPENSER 모드에서는
  //      DispenserTopBanner와 최상단 도킹 슬롯을 상황에 따라 1:1 교체(오픈 초기 2~4주 집중 등록 ↔ 안정기 이용안내 복귀)할 수 있으므로 허용한다.
  if (placement === 'TOP_BANNER' && !topDashboardHidden && !isDispenserMode) {
    return 'MAIN_GRID';
  }
  return placement;
}

export function resolveKioskDashboardLayoutMetrics(params: {
  subMenuCount: number;
  hasParkingBanner: boolean;
  isDispenserMode: boolean;
  topDashboardHidden?: boolean;
  hasTopNoticeBanner?: boolean;
}): KioskDashboardLayoutMetrics {
  const {
    subMenuCount,
    hasParkingBanner,
    isDispenserMode,
    topDashboardHidden = false,
    hasTopNoticeBanner = false,
  } = params;

  if (isDispenserMode) {
    const isUltraDenseLayout =
      subMenuCount >= 5 || (subMenuCount >= 4 && hasParkingBanner);
    const isDenseSubGrid =
      isUltraDenseLayout ||
      subMenuCount >= 4 ||
      (subMenuCount >= 3 && hasParkingBanner);
    return {
      isDenseSubGrid,
      isUltraDenseLayout,
      isSpaciousCentered: false,
      outerGapPx: hasParkingBanner ? 16 : 26,
      bentoGapPx: hasParkingBanner ? 16 : 24,
      subGridGapPx: hasParkingBanner && isDenseSubGrid ? 14 : 20,
      heroMinHeightPx: hasParkingBanner ? 276 : 320,
      wideCardMinHeightPx: hasParkingBanner ? 184 : 220,
      subCardMinHeightPx: hasParkingBanner ? 240 : 292,
      signupMinHeightPx: hasParkingBanner ? 102 : 118,
      parkingMinHeightPx: 96,
    };
  }

  if (topDashboardHidden) {
    if (hasTopNoticeBanner) {
      if (subMenuCount >= 5 && hasParkingBanner) {
        return {
          isDenseSubGrid: true,
          isUltraDenseLayout: true,
          isSpaciousCentered: false,
          outerGapPx: 10,
          bentoGapPx: 10,
          subGridGapPx: 10,
          heroMinHeightPx: 204,
          wideCardMinHeightPx: 118,
          subCardMinHeightPx: 152,
          signupMinHeightPx: 90,
          parkingMinHeightPx: 84,
        };
      }
      if (subMenuCount >= 5 || (subMenuCount >= 4 && hasParkingBanner)) {
        return {
          isDenseSubGrid: true,
          isUltraDenseLayout: false,
          isSpaciousCentered: false,
          outerGapPx: 14,
          bentoGapPx: 12,
          subGridGapPx: 12,
          heroMinHeightPx: 232,
          wideCardMinHeightPx: 146,
          subCardMinHeightPx: 178,
          signupMinHeightPx: 96,
          parkingMinHeightPx: 88,
        };
      }
      return {
        isDenseSubGrid: false,
        isUltraDenseLayout: false,
        isSpaciousCentered: true,
        outerGapPx: 22,
        bentoGapPx: 18,
        subGridGapPx: 20,
        heroMinHeightPx: 282,
        wideCardMinHeightPx: 186,
        subCardMinHeightPx: 228,
        signupMinHeightPx: 112,
        parkingMinHeightPx: 94,
      };
    }
    const isMaxStack = subMenuCount >= 5 && hasParkingBanner;
    const isFiveSubs = subMenuCount >= 5;
    if (isMaxStack) {
      return {
        isDenseSubGrid: false,
        isUltraDenseLayout: false,
        isSpaciousCentered: true,
        outerGapPx: 28,
        bentoGapPx: 22,
        subGridGapPx: 22,
        heroMinHeightPx: 304,
        wideCardMinHeightPx: 196,
        subCardMinHeightPx: 238,
        signupMinHeightPx: 118,
        parkingMinHeightPx: 108,
      };
    }
    if (isFiveSubs) {
      return {
        isDenseSubGrid: false,
        isUltraDenseLayout: false,
        isSpaciousCentered: true,
        outerGapPx: 36,
        bentoGapPx: 26,
        subGridGapPx: 24,
        heroMinHeightPx: 320,
        wideCardMinHeightPx: 206,
        subCardMinHeightPx: 256,
        signupMinHeightPx: 122,
        parkingMinHeightPx: 108,
      };
    }
    return {
      isDenseSubGrid: false,
      isUltraDenseLayout: false,
      isSpaciousCentered: true,
      outerGapPx: hasParkingBanner ? 34 : 40,
      bentoGapPx: hasParkingBanner ? 24 : 28,
      subGridGapPx: hasParkingBanner ? 22 : 26,
      heroMinHeightPx: hasParkingBanner ? 320 : 336,
      wideCardMinHeightPx: hasParkingBanner ? 204 : 214,
      subCardMinHeightPx: hasParkingBanner ? 256 : 272,
      signupMinHeightPx: hasParkingBanner ? 118 : 124,
      parkingMinHeightPx: 112,
    };
  }

  const isUltraDenseLayout =
    subMenuCount >= 5 || (subMenuCount >= 4 && hasParkingBanner);
  const isDenseSubGrid =
    isUltraDenseLayout ||
    subMenuCount >= 4 ||
    (subMenuCount >= 3 && hasParkingBanner);

  if (isUltraDenseLayout) {
    return {
      isDenseSubGrid: true,
      isUltraDenseLayout: true,
      isSpaciousCentered: false,
      outerGapPx: 12,
      bentoGapPx: 12,
      subGridGapPx: 12,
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
      isSpaciousCentered: false,
      outerGapPx: hasParkingBanner ? 14 : 20,
      bentoGapPx: hasParkingBanner ? 14 : 20,
      subGridGapPx: hasParkingBanner ? 14 : 20,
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
    isSpaciousCentered: false,
    outerGapPx: 22,
    bentoGapPx: 22,
    subGridGapPx: 20,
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
  shortgameWalkInCategoryName = null,
  operationMode = 'STANDARD',
  dispenserLocationLabel = null,
  parkingConfig,
  onOpenParking,
  faceSelfEnrollEnabled = false,
  faceSelfEnrollPlacement,
  onOpenFaceSelfEnroll,
  selfServiceExtendEnabled = false,
  selfServiceWindowMeta = null,
  isStoreClosed = false,
  onSelfServiceExtend,
  onMenuClick,
  topDashboardHidden = false,
  topNoticeDockedInShell = false,
  isBackdropInert = false,
  uiTheme,
  subMenuOrder,
}: KioskMainDashboardProps) {
  const t = TRANSLATIONS[lang];
  const { settings } = useKioskSettings();
  const effectiveUiTheme: KioskUiTheme = uiTheme ?? resolveEffectiveKioskUiTheme(settings.uiTheme);
  const isClassicTheme = effectiveUiTheme === 'CLASSIC';
  const baseOverrides = menuOverrides ?? settings.menuOverrides;
  // [BALL_DISPENSER 플러그인] 무타석 볼배급 매장에서는 타석 전용 메뉴(이동·파3·체크인) 자동 은닉
  const effectiveOverrides: KioskMenuVisibilityMap | undefined =
    operationMode === 'BALL_DISPENSER'
      ? { ...(baseOverrides ?? {}), MOVE_BAY: false, CHANGE_BAY: false, PAR3: false, CHECKIN: false, SELF_SERVICE_EXTEND: false }
      : baseOverrides;
  const lastCardTapAtRef = useRef<number>(0);
  const [selfServiceClockTick, setSelfServiceClockTick] = useState<number>(0);

  // Why(W3-1): KioskApp이 MEMBER_REGISTER/MEMBER_AUTH 모달 뒤에서 KioskMainDashboard를
  // 언마운트 없이 배경(isBackdropInert=true)으로 유지하므로, 모달 진입·취소 복귀 시
  // 이전 메뉴 탭의 350ms 따닥 디바운스 타임스탬프를 초기화해 복귀 직후 새 메뉴 탭이 씹히지 않도록 한다.
  useEffect(() => {
    lastCardTapAtRef.current = 0;
  }, [isBackdropInert]);

  useEffect(() => {
    if (!selfServiceExtendEnabled) return;
    const timer = window.setInterval(() => {
      setSelfServiceClockTick((prev) => prev + 1);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [selfServiceExtendEnabled]);

  const selfServiceBadge = useMemo(
    () =>
      evaluateKioskSelfServiceBadgeState(selfServiceWindowMeta, {
        isStoreClosed,
        lang,
      }),
    [selfServiceWindowMeta, isStoreClosed, lang, selfServiceClockTick]
  );

  const cleanStoreLabel = (storeName || '')
    .replace(/^골포스\s*/, '')
    .replace(/^로컬마스터\s*/, '')
    .trim();

  const practiceBays = (bays || []).filter((bay) => {
    const zCode = String(bay.zone_code || bay.zoneCode || '').toUpperCase();
    return zCode !== 'PAR3';
  });
  const liveAvailableCount = practiceBays.filter(isBayTrulyAvailableForKiosk).length;

  // 기본 6대 표준 메뉴 폴백 리스트 (WALK_IN_TICKET 매장명 우선 반영)
  const par3FallbackName =
    shortgameWalkInCategoryName && lang === 'KO'
      ? `${shortgameWalkInCategoryName} 발권`
      : t.par3Course;
  const par3FallbackDesc =
    shortgameWalkInCategoryName && lang === 'KO'
      ? `${shortgameWalkInCategoryName} 현장 줄서기 입장권을 간편하게 발권합니다.`
      : t.par3CourseSub;
  const defaultMenus = [
    { menu_id: 'ALLOCATE_DAILY', menu_name: t.practiceTeebox, description: t.practiceTeeboxSub, zone_ids: [], is_active: true, sort_order: 1, icon_type: 'TARGET' },
    { menu_id: 'PAR3', menu_name: par3FallbackName, description: par3FallbackDesc, zone_ids: [], is_active: true, sort_order: 2, icon_type: 'PAR3' },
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
    if (!tryAcquireDashboardCardTap(lastCardTapAtRef, Date.now(), isBackdropInert)) {
      return;
    }
    const canonId = canonicalizeKioskMenuId(menuId);
    if (canonId === 'FACE_SELF_ENROLL') {
      onOpenFaceSelfEnroll?.();
      return;
    }
    if (canonId === 'SELF_SERVICE_EXTEND') {
      onSelfServiceExtend?.();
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
  const isDispenserMode = operationMode === 'BALL_DISPENSER';
  const heroMenu = activeMenus.find((m) => canonicalizeKioskMenuId(m.menu_id) === 'ALLOCATE_DAILY');
  const signupMenu = activeMenus.find((m) => canonicalizeKioskMenuId(m.menu_id) === 'SIGNUP');
  const requestedFaceSelfEnrollPlacement = normalizeFaceSelfEnrollPlacement(
    faceSelfEnrollPlacement ?? settings.faceSelfEnrollPlacement,
    'MAIN_GRID'
  );
  const effectiveFaceSelfEnrollPlacement = resolveEffectiveFaceSelfEnrollPlacement(
    requestedFaceSelfEnrollPlacement,
    topDashboardHidden,
    isDispenserMode
  );
  const hasFaceSelfEnroll = Boolean(faceSelfEnrollEnabled && onOpenFaceSelfEnroll);
  const showFaceSelfEnrollInTopBanner =
    hasFaceSelfEnroll && effectiveFaceSelfEnrollPlacement === 'TOP_BANNER';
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
  const gridSubMenusWithFace = insertFaceSelfEnrollIntoSubMenus(
    baseGridSubMenus,
    showFaceSelfEnrollInMainGrid,
    lang
  );
  const showSelfServiceExtend = Boolean(
    selfServiceExtendEnabled &&
      !isDispenserMode &&
      onSelfServiceExtend &&
      isKioskMenuEnabled('SELF_SERVICE_EXTEND', effectiveOverrides, true)
  );
  const gridSubMenusWithSelfService = insertSelfServiceExtendIntoSubMenus(
    gridSubMenusWithFace,
    showSelfServiceExtend,
    lang
  );
  const gridSubMenus = applyKioskSubMenuOrder(
    gridSubMenusWithSelfService,
    subMenuOrder ?? settings.subMenuOrder
  );

  // 서브 메뉴별 전용 3D 스쿼클 테마 컬러 · 시맨틱 경량 택타일 CTA · 액션 문구 매핑 (Zero-Emoji)
  const getSubMenuTheme = (menuId: string, isWideCard: boolean = false) => {
    const memberOnlyBadge = {
      BadgeIcon: UserCheck,
      badgeText: lang === 'KO' ? '회원전용' : 'MEMBER ONLY',
      badgeColor: 'var(--kiosk-ink-sub-alt, #525E59)',
      badgeBg: 'var(--kiosk-surface-chip, #F2EFE7)',
      badgeBorder: '1px solid rgba(14, 36, 28, 0.12)',
    };

    const neutralActionCta = {
      ctaBg: 'var(--kiosk-surface-tint, #F4F2EC)',
      ctaBorder: '1.5px solid rgba(14, 36, 28, 0.14)',
      ctaColor: 'var(--kiosk-ink, #0F241D)',
      ctaShadow: '0 2px 6px rgba(14, 36, 28, 0.05)',
    };

    switch (canonicalizeKioskMenuId(menuId)) {
      case 'PAR3':
        if (isClassicTheme && isWideCard) {
          return {
            iconBg: 'linear-gradient(145deg, #059669 0%, #047857 100%)',
            iconColor: '#ffffff',
            border: '1px solid rgba(5, 150, 105, 0.35)',
            wideBg: 'linear-gradient(145deg, #059669 0%, #047857 50%, #064e3b 100%)',
            wideBorder: '1.5px solid rgba(52, 211, 153, 0.45)',
            BadgeIcon: Flag,
            badgeText: lang === 'KO' ? '야외 코스' : 'PAR-3 COURSE',
            badgeColor: '#ecfdf5',
            badgeBg: 'rgba(255, 255, 255, 0.16)',
            badgeBorder: '1px solid rgba(255, 255, 255, 0.35)',
            ctaBg: 'linear-gradient(180deg, #ffffff 0%, #f0fdf4 100%)',
            ctaBorder: '1.5px solid rgba(255, 255, 255, 0.90)',
            ctaColor: '#065f46',
            ctaShadow: '0 8px 18px rgba(2, 44, 34, 0.22)',
            actionLabel: lang === 'KO' ? '파3 배정하기' : 'Book Par 3',
          };
        }
        if (isClassicTheme && !isWideCard) {
          return {
            iconBg: 'linear-gradient(145deg, #059669 0%, #047857 100%)',
            iconColor: '#ffffff',
            border: '1px solid rgba(5, 150, 105, 0.30)',
            wideBg: '#FFFFFF',
            wideBorder: '1.5px solid #6ee7b7',
            BadgeIcon: Flag,
            badgeText: lang === 'KO' ? '야외 코스' : 'PAR-3 COURSE',
            badgeColor: '#047857',
            badgeBg: '#ecfdf5',
            badgeBorder: '1px solid #6ee7b7',
            ctaBg: 'linear-gradient(180deg, #ecfdf5 0%, #d1fae5 100%)',
            ctaBorder: '1.5px solid #6ee7b7',
            ctaColor: '#065f46',
            ctaShadow: '0 4px 10px rgba(5, 150, 105, 0.10)',
            actionLabel: lang === 'KO' ? '파3 배정하기' : 'Book Par 3',
          };
        }
        return {
          iconBg: 'var(--kiosk-sage-bg, #E3F2EA)',
          iconColor: 'var(--kiosk-primary, #143B2E)',
          border: '1px solid var(--kiosk-sage-border, #8FC4AA)',
          wideBg: '#FFFFFF',
          wideBorder: '1.5px solid rgba(20, 59, 46, 0.28)',
          BadgeIcon: Flag,
          badgeText: lang === 'KO' ? '야외 코스' : 'PAR-3 COURSE',
          badgeColor: 'var(--kiosk-vacant-ink, #135B3F)',
          badgeBg: 'var(--kiosk-sage-bg, #E3F2EA)',
          badgeBorder: '1px solid var(--kiosk-sage-border, #8FC4AA)',
          ctaBg: 'var(--kiosk-primary, #143B2E)',
          ctaBorder: '1.5px solid var(--kiosk-primary, #143B2E)',
          ctaColor: '#FFFFFF',
          ctaShadow: '0 8px 18px rgba(14, 36, 28, 0.18)',
          actionLabel: lang === 'KO' ? '파3 배정하기' : 'Book Par 3',
        };
      case 'FACE_SELF_ENROLL':
        return {
          iconBg: isClassicTheme ? 'linear-gradient(145deg, #ecfdf5 0%, #d1fae5 100%)' : 'var(--kiosk-sage-bg, #E3F2EA)',
          iconColor: isClassicTheme ? '#059669' : 'var(--kiosk-primary, #143B2E)',
          border: isClassicTheme ? '1px solid rgba(5, 150, 105, 0.28)' : '1px solid var(--kiosk-sage-border, #8FC4AA)',
          wideBg: '#FFFFFF',
          wideBorder: isClassicTheme ? '1.5px solid #a7f3d0' : '1.5px solid var(--kiosk-sage-border, #8FC4AA)',
          BadgeIcon: ScanFace,
          badgeText: lang === 'KO' ? '최초 1회' : '1ST TIME',
          badgeColor: isClassicTheme ? '#047857' : 'var(--kiosk-vacant-ink, #135B3F)',
          badgeBg: 'var(--kiosk-sage-bg, #E3F2EA)',
          badgeBorder: isClassicTheme ? '1px solid #6ee7b7' : '1px solid var(--kiosk-sage-border, #8FC4AA)',
          ...(isClassicTheme
            ? {
                ctaBg: 'linear-gradient(180deg, #ecfdf5 0%, #d1fae5 100%)',
                ctaBorder: '1.5px solid #6ee7b7',
                ctaColor: '#065f46',
                ctaShadow: '0 4px 10px rgba(5, 150, 105, 0.08)',
              }
            : neutralActionCta),
          actionLabel: lang === 'KO' ? '안면 등록하기' : 'Register Face',
        };
      case 'SELF_SERVICE_EXTEND':
        if (selfServiceBadge.isMutedGray) {
          return {
            iconBg: '#EAE7DE',
            iconColor: 'var(--kiosk-ink-muted-alt, #76807B)',
            border: '1px solid rgba(14, 36, 28, 0.10)',
            wideBg: '#F6F4EE',
            wideBorder: '1.5px solid rgba(14, 36, 28, 0.10)',
            BadgeIcon: Clock,
            badgeText: selfServiceBadge.statusPillText,
            badgeColor: '#66706B',
            badgeBg: 'var(--kiosk-recessed, #E7E3D9)',
            badgeBorder: '1px solid rgba(14, 36, 28, 0.12)',
            ctaBg: '#EAE7DE',
            ctaBorder: '1.5px solid rgba(14, 36, 28, 0.12)',
            ctaColor: '#66706B',
            ctaShadow: 'none',
            actionLabel: lang === 'KO' ? '운영시간 확인' : 'Check Hours',
          };
        }
        return {
          iconBg: 'var(--kiosk-accent-bg, #F5EEE1)',
          iconColor: '#8C6932',
          border: '1px solid rgba(179, 142, 82, 0.48)',
          wideBg: '#FFFFFF',
          wideBorder: '1.5px solid rgba(179, 142, 82, 0.42)',
          BadgeIcon: selfServiceBadge.status === 'UNKNOWN' ? Gift : Clock,
          badgeText: selfServiceBadge.statusPillText,
          badgeColor: 'var(--kiosk-accent-ink, #7D5D2B)',
          badgeBg: 'var(--kiosk-accent-bg, #F5EEE1)',
          badgeBorder: '1px solid rgba(179, 142, 82, 0.48)',
          ...neutralActionCta,
          actionLabel: lang === 'KO' ? '서비스 연장하기' : 'Extend Free',
        };
      case 'PURCHASE_PRODUCT':
      case 'PRODUCTS':
      case 'MEMBERSHIP':
        return {
          iconBg: isClassicTheme ? 'linear-gradient(145deg, #ffe4e6 0%, #fecdd3 100%)' : 'var(--kiosk-surface-chip, #F2EFE7)',
          iconColor: isClassicTheme ? '#e11d48' : 'var(--kiosk-primary, #143B2E)',
          border: isClassicTheme ? '1px solid rgba(225, 29, 72, 0.16)' : '1px solid rgba(14, 36, 28, 0.08)',
          wideBg: '#FFFFFF',
          wideBorder: isClassicTheme ? '1.5px solid #fecdd3' : '1.5px solid rgba(14, 36, 28, 0.10)',
          BadgeIcon: ShoppingBag,
          badgeText: lang === 'KO' ? '회원 · 비회원' : 'MEMBER & GUEST',
          badgeColor: isClassicTheme ? '#be123c' : 'var(--kiosk-vacant-ink, #135B3F)',
          badgeBg: isClassicTheme ? '#fff1f2' : 'var(--kiosk-sage-bg, #E3F2EA)',
          badgeBorder: isClassicTheme ? '1px solid #fecdd3' : '1px solid var(--kiosk-sage-border, #8FC4AA)',
          ...(isClassicTheme
            ? {
                ctaBg: 'linear-gradient(180deg, #fff1f2 0%, #ffe4e6 100%)',
                ctaBorder: '1.5px solid #fecdd3',
                ctaColor: '#be123c',
                ctaShadow: '0 2px 6px rgba(225, 29, 72, 0.08)',
              }
            : neutralActionCta),
          actionLabel: lang === 'KO' ? '상품 구매하기' : 'Shop & Passes',
        };
      case 'LOCKER':
        return {
          iconBg: isClassicTheme ? 'linear-gradient(145deg, #dbeafe 0%, #bfdbfe 100%)' : 'var(--kiosk-surface-chip, #F2EFE7)',
          iconColor: isClassicTheme ? '#2563eb' : 'var(--kiosk-primary, #143B2E)',
          border: isClassicTheme ? '1px solid rgba(37, 99, 235, 0.16)' : '1px solid rgba(14, 36, 28, 0.08)',
          wideBg: '#FFFFFF',
          wideBorder: isClassicTheme ? '1.5px solid #bfdbfe' : '1.5px solid rgba(14, 36, 28, 0.10)',
          ...memberOnlyBadge,
          ...(isClassicTheme
            ? {
                ctaBg: 'linear-gradient(180deg, #eff6ff 0%, #dbeafe 100%)',
                ctaBorder: '1.5px solid #bfdbfe',
                ctaColor: '#1d4ed8',
                ctaShadow: '0 2px 6px rgba(37, 99, 235, 0.08)',
              }
            : neutralActionCta),
          actionLabel: lang === 'KO' ? '라카 연장하기' : 'Extend Locker',
        };
      case 'MOVE_BAY':
      case 'CHANGE_BAY':
        return {
          iconBg: isClassicTheme ? 'linear-gradient(145deg, #fef3c7 0%, #fde68a 100%)' : 'var(--kiosk-surface-chip, #F2EFE7)',
          iconColor: isClassicTheme ? '#d97706' : 'var(--kiosk-primary, #143B2E)',
          border: isClassicTheme ? '1px solid rgba(217, 119, 6, 0.18)' : '1px solid rgba(14, 36, 28, 0.08)',
          wideBg: '#FFFFFF',
          wideBorder: isClassicTheme ? '1.5px solid #fde68a' : '1.5px solid rgba(14, 36, 28, 0.10)',
          ...memberOnlyBadge,
          ...(isClassicTheme
            ? {
                ctaBg: 'linear-gradient(180deg, #fffbeb 0%, #fef3c7 100%)',
                ctaBorder: '1.5px solid #fcd34d',
                ctaColor: '#b45309',
                ctaShadow: '0 2px 6px rgba(217, 119, 6, 0.08)',
              }
            : neutralActionCta),
          actionLabel: lang === 'KO' ? '타석 이동하기' : 'Change Teebox',
        };
      default:
        return {
          iconBg: 'var(--kiosk-surface-chip, #F2EFE7)',
          iconColor: 'var(--kiosk-primary, #143B2E)',
          border: '1px solid rgba(14, 36, 28, 0.08)',
          wideBg: '#FFFFFF',
          wideBorder: '1.5px solid rgba(14, 36, 28, 0.10)',
          BadgeIcon: Compass,
          badgeText: lang === 'KO' ? '맞춤 서비스' : 'CUSTOM',
          badgeColor: 'var(--kiosk-ink-sub-alt, #525E59)',
          badgeBg: 'var(--kiosk-surface-chip, #F2EFE7)',
          badgeBorder: '1px solid rgba(14, 36, 28, 0.12)',
          ...neutralActionCta,
          actionLabel: lang === 'KO' ? '서비스 이용하기' : 'Select Service',
        };
    }
  };

  const hasParkingBanner = Boolean(
    onOpenParking && parkingConfig?.enabled && isSafeParkingHttpUrl(parkingConfig.url)
  );
  const layoutMetrics = resolveKioskDashboardLayoutMetrics({
    subMenuCount: gridSubMenus.length,
    hasParkingBanner,
    isDispenserMode,
    topDashboardHidden,
    hasTopNoticeBanner: showFaceSelfEnrollInTopBanner,
  });
  const { isDenseSubGrid, isUltraDenseLayout, isSpaciousCentered } = layoutMetrics;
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
      ? `배정 완료 후 ${resolveDispenserLocationLabel(dispenserLocationLabel)} 안면인식으로 바로 연습을 시작합니다.`
      : 'After check-in, scan your face at the ball dispenser to start.'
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
      data-layout-mode={
        isSpaciousCentered
          ? 'spacious-centered'
          : isUltraDenseLayout
            ? 'ultra-dense'
            : isDenseSubGrid
              ? 'dense'
              : 'standard'
      }
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: `${layoutMetrics.outerGapPx}px`,
        justifyContent: isSpaciousCentered ? 'center' : 'flex-start',
        width: '100%',
        flex: 1,
        padding: isSpaciousCentered
          ? showFaceSelfEnrollInTopBanner
            ? '12px 10px 20px 10px'
            : gridSubMenus.length >= 5 && hasParkingBanner
              ? '24px 10px 18px 10px'
              : '56px 10px 28px 10px'
          : isUltraDenseLayout
            ? '10px 10px 8px 10px'
            : isDispenserMode
              ? '24px 10px 14px 10px'
              : hasParkingBanner
                ? '12px 10px 10px 10px'
                : '18px 10px 12px 10px',
      }}
    >
      {/* 📣 오픈 초기 집중형 최상단 웜 샴페인 골드 공지 보드 (KioskApp 상단 도킹 미적용 단독 렌더 시 표시) */}
      {showFaceSelfEnrollInTopBanner && !topNoticeDockedInShell && (
        <FaceSelfEnrollTopNoticeBoard
          lang={lang}
          docked={false}
          storeLabel={storeName}
          onReturnToIntro={onReturnToIntro}
          compact={hasParkingBanner}
          uiTheme={effectiveUiTheme}
          onStartEnroll={() => handleCardClick('FACE_SELF_ENROLL')}
        />
      )}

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
              <MapPin size={16} strokeWidth={2.6} style={{ color: 'var(--kiosk-primary, #143B2E)', flexShrink: 0 }} />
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
                background: '#FFFFFF',
                border: '1.5px solid rgba(14, 36, 28, 0.10)',
                boxShadow: '0 4px 12px rgba(14, 36, 28, 0.05)',
                color: 'var(--kiosk-ink, #0F241D)',
                fontSize: '16px',
                fontWeight: 800,
                letterSpacing: '-0.3px',
              }}
            >
              <MapPin size={16} strokeWidth={2.6} style={{ color: 'var(--kiosk-primary, #143B2E)', flexShrink: 0 }} />
              <span>{cleanStoreLabel}</span>
            </div>
          )
        )}
        <h2 style={{ fontSize: '46px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-1.1px', lineHeight: 1.18, wordBreak: 'keep-all' }}>
          {t.welcome}
        </h2>
        <p style={{ fontSize: '21px', color: 'var(--kiosk-ink-sub-alt, #525E59)', fontWeight: 600, letterSpacing: '-0.3px', margin: 0, wordBreak: 'keep-all' }}>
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
          flex: isSpaciousCentered ? '0 0 auto' : 1,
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
              gap: `${layoutMetrics.subGridGapPx}px`,
            }}
          >
            {/* 좌측: 예약 타석 체크인 (Concept A 순백 건축 카드 + 딥 포레스트 CTA) */}
            {effectiveOnCheckin && (
              <div
                onClick={() => handleCardClick('CHECKIN')}
                style={{
                  minHeight: `${layoutMetrics.heroMinHeightPx}px`,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  background: isClassicTheme
                    ? 'radial-gradient(circle at 88% 18%, rgba(52, 211, 153, 0.24) 0%, rgba(16, 185, 129, 0.04) 44%, transparent 66%), linear-gradient(145deg, #065f46 0%, #022c22 100%)'
                    : '#FFFFFF',
                  borderRadius: '30px',
                  padding: isUltraDenseLayout ? '16px 26px' : '28px 32px',
                  border: isClassicTheme
                    ? '1.5px solid rgba(52, 211, 153, 0.35)'
                    : '1.5px solid rgba(14, 36, 28, 0.11)',
                  boxShadow: isClassicTheme
                    ? '0 18px 40px rgba(2, 44, 34, 0.28)'
                    : '0 12px 30px rgba(14, 36, 28, 0.06)',
                  cursor: 'pointer',
                  position: 'relative',
                  overflow: 'hidden',
                  transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                }}
                className="apple-card-hover shop-tactile-card"
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', position: 'relative', zIndex: 1 }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '7px',
                      fontSize: '17px',
                      fontWeight: 800,
                      background: isClassicTheme ? 'rgba(255, 255, 255, 0.14)' : 'var(--kiosk-surface-tint, #F4F2EC)',
                      color: isClassicTheme ? '#ecfdf5' : 'var(--kiosk-ink-sub-alt, #525E59)',
                      padding: '8px 16px',
                      borderRadius: '999px',
                      letterSpacing: '-0.2px',
                      border: isClassicTheme ? '1px solid rgba(255, 255, 255, 0.28)' : '1px solid rgba(14, 36, 28, 0.09)',
                    }}
                  >
                    <BookmarkCheck size={16} strokeWidth={2.5} aria-hidden="true" />
                    <span>{lang === 'KO' ? '사전 예약 고객' : 'MOBILE BOOKING'}</span>
                  </span>
                  <div style={{ width: isUltraDenseLayout ? '44px' : '52px', height: isUltraDenseLayout ? '44px' : '52px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: isClassicTheme ? 'rgba(255, 255, 255, 0.14)' : 'var(--kiosk-surface-tint, #F4F2EC)', borderRadius: '16px', border: isClassicTheme ? '1px solid rgba(255, 255, 255, 0.24)' : '1px solid rgba(14, 36, 28, 0.08)' }}>
                    <Play size={isUltraDenseLayout ? 18 : 22} fill={isClassicTheme ? '#ffffff' : 'var(--kiosk-primary, #143B2E)'} strokeWidth={0} style={{ color: isClassicTheme ? '#ffffff' : 'var(--kiosk-primary, #143B2E)', marginLeft: '2px' }} />
                  </div>
                </div>

                <div style={{ position: 'relative', zIndex: 1 }}>
                  <h3 style={{ fontSize: isUltraDenseLayout ? '34px' : '42px', fontWeight: 900, color: isClassicTheme ? '#FFFFFF' : 'var(--kiosk-ink, #0F241D)', margin: isUltraDenseLayout ? '0 0 4px 0' : '0 0 8px 0', letterSpacing: '-0.9px', lineHeight: 1.15 }}>
                    {lang === 'KO' ? '예약 타석 체크인' : 'Reservation Check-in'}
                  </h3>
                  <p
                    style={{
                      fontSize: isUltraDenseLayout ? '17px' : '21px',
                      color: isClassicTheme ? 'rgba(236, 253, 245, 0.88)' : 'var(--kiosk-ink-sub-alt, #525E59)',
                      margin: isUltraDenseLayout ? '0 0 12px 0' : '0 0 22px 0',
                      lineHeight: 1.38,
                      fontWeight: 500,
                      letterSpacing: '-0.3px',
                      wordBreak: 'keep-all',
                      ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                    }}
                  >
                    {lang === 'KO' ? '사전 예약하신 타석에 빠르게 체크인합니다.' : 'Check-in required for mobile app reservations.'}
                  </p>

                  <div
                    className="decision-tactile-btn dashboard-hero-tactile-btn dashboard-hero-snow-btn"
                    style={{
                      '--decision-sheen-delay': '0.8s',
                      ...(isUltraDenseLayout ? { height: '54px', fontSize: '21px' } : {}),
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

            {/* 우측(또는 단독 플래그십): 1순위 연습타석 배정 (Concept A Matte Heritage Forest + Warm Ivory CTA) */}
            {heroMenu && (
              <div
                onClick={() => handleCardClick(heroMenu.menu_id, heroMenu.zone_ids || [])}
                style={{
                  minHeight: `${layoutMetrics.heroMinHeightPx}px`,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  background: isClassicTheme
                    ? 'radial-gradient(circle at 86% 18%, rgba(16, 185, 129, 0.24) 0%, rgba(16, 185, 129, 0.05) 40%, transparent 64%), linear-gradient(145deg, #1e2428 0%, #111417 100%)'
                    : 'linear-gradient(155deg, var(--kiosk-primary-hi, #1B4B3B) 0%, var(--kiosk-primary-lo, #102F25) 100%)',
                  borderRadius: '30px',
                  padding: isUltraDenseLayout ? '16px 26px' : '28px 32px',
                  border: isClassicTheme
                    ? '1.5px solid rgba(52, 211, 153, 0.30)'
                    : '1.5px solid rgba(223, 192, 134, 0.36)',
                  boxShadow: '0 18px 40px rgba(14, 36, 28, 0.20)',
                  cursor: 'pointer',
                  position: 'relative',
                  overflow: 'hidden',
                  transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                }}
                className="apple-card-hover shop-tactile-card"
              >
                <Target
                  size={128}
                  strokeWidth={1.2}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    right: '24px',
                    top: '42px',
                    color: 'rgba(223, 192, 134, 0.08)',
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
                      background: isClassicTheme ? 'rgba(16, 185, 129, 0.16)' : 'rgba(223, 192, 134, 0.18)',
                      color: isClassicTheme ? '#6ee7b7' : '#F2DEC0',
                      padding: '8px 16px',
                      borderRadius: '999px',
                      letterSpacing: '-0.2px',
                      border: isClassicTheme ? '1px solid rgba(52, 211, 153, 0.42)' : '1px solid rgba(223, 192, 134, 0.45)',
                    }}
                  >
                    <Zap size={15} strokeWidth={2.6} fill={isClassicTheme ? '#34d399' : 'var(--kiosk-accent-hi, #DFC086)'} style={{ color: isClassicTheme ? '#34d399' : 'var(--kiosk-accent-hi, #DFC086)' }} aria-hidden="true" />
                    <span>{heroBadgeLabel}</span>
                  </span>
                  {practiceBays.length > 0 ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '17px',
                        fontWeight: 800,
                        color: liveAvailableCount > 0 ? 'var(--kiosk-canvas, #F5F3EC)' : '#F4DCB0',
                        background: 'rgba(255, 255, 255, 0.10)',
                        padding: '8px 16px',
                        borderRadius: '999px',
                        border: liveAvailableCount > 0
                          ? '1px solid rgba(111, 224, 179, 0.36)'
                          : '1px solid rgba(223, 192, 134, 0.42)',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span
                        style={{
                          width: '8px',
                          height: '8px',
                          borderRadius: '50%',
                          background: liveAvailableCount > 0 ? '#6FE0B3' : 'var(--kiosk-accent-hi, #DFC086)',
                        }}
                      />
                      <span>
                        {lang === 'KO'
                          ? (liveAvailableCount > 0 ? `즉시 이용 ${liveAvailableCount}석` : '대기 예약 가능')
                          : (liveAvailableCount > 0 ? `${liveAvailableCount} Available Now` : 'Waitlist Open')}
                      </span>
                    </span>
                  ) : (
                    <div style={{ width: isUltraDenseLayout ? '44px' : '52px', height: isUltraDenseLayout ? '44px' : '52px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255, 255, 255, 0.12)', borderRadius: '16px', border: '1px solid rgba(223, 192, 134, 0.28)' }}>
                      <Target size={isUltraDenseLayout ? 22 : 26} strokeWidth={2.4} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />
                    </div>
                  )}
                </div>

                <div style={{ position: 'relative', zIndex: 1 }}>
                  <h3
                    style={{
                      fontSize: isUltraDenseLayout ? '34px' : '44px',
                      fontWeight: 900,
                      color: '#FFFFFF',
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
                          color: '#E2C58E',
                          letterSpacing: '-0.5px',
                        }}
                      >
                        {heroTitleSubText}
                      </span>
                    )}
                  </h3>
                  <p
                    style={{
                      fontSize: isUltraDenseLayout ? '17px' : '21px',
                      color: 'rgba(240, 245, 242, 0.86)',
                      margin: isUltraDenseLayout ? '0 0 12px 0' : '0 0 22px 0',
                      lineHeight: 1.38,
                      fontWeight: 500,
                      letterSpacing: '-0.3px',
                      wordBreak: 'keep-all',
                      ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                    }}
                  >
                    {heroDescText}
                  </p>

                  <div
                    className="decision-tactile-btn decision-btn-emerald dashboard-hero-tactile-btn"
                    style={{
                      '--decision-sheen-delay': '0s',
                      ...(isUltraDenseLayout ? { height: '54px', fontSize: '21px' } : {}),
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
              gap: isSpaciousCentered ? `${layoutMetrics.subGridGapPx}px` : isUltraDenseLayout ? '10px' : isDenseSubGrid ? '14px' : '18px',
              marginTop: isDispenserMode
                ? '12px'
                : isSpaciousCentered
                  ? showSubSectionDivider
                    ? '12px'
                    : '0px'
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
                gap: `${layoutMetrics.subGridGapPx}px`,
              }}
            >
            {gridSubMenus.map((menu, index: number) => {
              const IconComp = ICON_MAP[menu.icon_type || ''] || Target;
              const isPar3 = canonicalizeKioskMenuId(menu.menu_id) === 'PAR3';
              const isFaceSelfEnrollCard = canonicalizeKioskMenuId(menu.menu_id) === 'FACE_SELF_ENROLL';
              const isSelfServiceCard = canonicalizeKioskMenuId(menu.menu_id) === 'SELF_SERVICE_EXTEND';
              const isWideCard =
                gridSubMenus.length === 1 || (gridSubMenus.length % 2 === 1 && index === 0);
              const theme = getSubMenuTheme(menu.menu_id, isWideCard);
              const BadgeIcon = theme.BadgeIcon;

              if (isWideCard) {
                return (
                  <div
                    key={menu.menu_id || index}
                    data-testid={
                      isFaceSelfEnrollCard
                        ? 'kiosk-face-self-enroll-btn'
                        : isSelfServiceCard
                          ? 'kiosk-self-service-extend-card'
                          : undefined
                    }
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
                      background: theme.wideBg || '#FFFFFF',
                      borderRadius: '26px',
                      border: theme.wideBorder || '1.5px solid rgba(14, 36, 28, 0.10)',
                      boxShadow: '0 10px 26px rgba(14, 36, 28, 0.055)',
                      cursor: 'pointer',
                      position: 'relative',
                      overflow: 'hidden',
                      transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                    }}
                    className="apple-card-hover shop-tactile-card"
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '24px', minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          width: isUltraDenseLayout ? '56px' : '70px',
                          height: isUltraDenseLayout ? '56px' : '70px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: theme.iconBg,
                          borderRadius: isUltraDenseLayout ? '16px' : '20px',
                          border: theme.border,
                          flexShrink: 0,
                        }}
                      >
                        <IconComp size={isUltraDenseLayout ? 28 : 34} strokeWidth={2.2} style={{ color: theme.iconColor }} />
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: isUltraDenseLayout ? '4px' : '8px', minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                          <h3
                            style={{
                              fontSize: isUltraDenseLayout ? '28px' : '35px',
                              fontWeight: 900,
                              color: isClassicTheme && isPar3 ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
                              margin: 0,
                              letterSpacing: '-0.8px',
                              lineHeight: 1.18,
                              wordBreak: 'keep-all',
                              ...(isFaceSelfEnrollCard
                                ? { display: 'inline-flex', alignItems: 'baseline', flexWrap: 'wrap', gap: isUltraDenseLayout ? '6px' : '10px' }
                                : {}),
                            }}
                          >
                            <span>{menu.menu_name}</span>
                            {isFaceSelfEnrollCard && (
                              <span
                                style={{
                                  fontSize: isUltraDenseLayout ? '15px' : '19px',
                                  fontWeight: 700,
                                  color: '#047857',
                                  letterSpacing: '-0.4px',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {lang === 'KO' ? '(기존 미등록 회원)' : '(Existing Members)'}
                              </span>
                            )}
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
                          {isSelfServiceCard && selfServiceBadge.targetAudienceBadgeText && (
                            <span
                              data-testid="kiosk-self-service-audience-badge"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                fontSize: isUltraDenseLayout ? '13.5px' : '15px',
                                fontWeight: 800,
                                color: '#0f172a',
                                background: '#f1f5f9',
                                padding: isUltraDenseLayout ? '4px 11px' : '5px 14px',
                                borderRadius: '999px',
                                letterSpacing: '-0.2px',
                                border: '1px solid #94a3b8',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              <UserCheck size={13} strokeWidth={2.6} aria-hidden="true" />
                              <span>{selfServiceBadge.targetAudienceBadgeText}</span>
                            </span>
                          )}
                        </div>
                        {isSelfServiceCard ? (
                          <div
                            data-testid="kiosk-self-service-window-badge"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '7px',
                              alignSelf: 'flex-start',
                              maxWidth: '100%',
                              padding: isUltraDenseLayout ? '2px 10px' : '4px 12px',
                              borderRadius: '10px',
                              background: selfServiceBadge.isMutedGray ? 'var(--kiosk-recessed, #E7E3D9)' : 'var(--kiosk-accent-bg, #F5EEE1)',
                              border: selfServiceBadge.isMutedGray ? '1px solid var(--kiosk-border-strong, #CCC6B6)' : '1px solid rgba(179, 142, 82, 0.45)',
                              color: selfServiceBadge.isMutedGray ? 'var(--kiosk-ink-sub-alt, #525E59)' : 'var(--kiosk-accent-ink, #7D5D2B)',
                              fontSize: isUltraDenseLayout ? '15px' : '18.5px',
                              fontWeight: 800,
                              lineHeight: isUltraDenseLayout ? 1.3 : 1.35,
                              letterSpacing: '-0.3px',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                            }}
                          >
                            <Clock
                              size={isUltraDenseLayout ? 14 : 17}
                              strokeWidth={2.6}
                              style={{ flexShrink: 0 }}
                              aria-hidden="true"
                            />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {selfServiceBadge.windowLineText}
                            </span>
                          </div>
                        ) : (
                          <p
                            style={{
                              fontSize: isUltraDenseLayout ? '16.5px' : '20px',
                              color: isClassicTheme && isPar3 ? 'rgba(236, 253, 245, 0.90)' : 'var(--kiosk-ink-sub-alt, #525E59)',
                              fontWeight: 500,
                              lineHeight: isUltraDenseLayout ? 1.35 : 1.45,
                              margin: 0,
                              letterSpacing: '-0.25px',
                              wordBreak: 'keep-all',
                              ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                            }}
                          >
                            {menu.description}
                          </p>
                        )}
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
                  data-testid={
                    isFaceSelfEnrollCard
                      ? 'kiosk-face-self-enroll-btn'
                      : isSelfServiceCard
                        ? 'kiosk-self-service-extend-card'
                        : undefined
                  }
                  onClick={() => handleCardClick(menu.menu_id, menu.zone_ids || [])}
                  style={{
                    minWidth: 0,
                    minHeight: `${layoutMetrics.subCardMinHeightPx}px`,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    padding: isUltraDenseLayout ? '11px 18px' : isDenseSubGrid ? '16px 22px' : '28px 30px',
                    background: isSelfServiceCard && selfServiceBadge.isMutedGray ? '#F6F4EE' : '#FFFFFF',
                    borderRadius: '26px',
                    border: isPar3
                      ? '1.5px solid rgba(20, 59, 46, 0.28)'
                      : isFaceSelfEnrollCard
                        ? '1.5px solid var(--kiosk-sage-border, #8FC4AA)'
                        : isSelfServiceCard
                          ? selfServiceBadge.isMutedGray
                            ? '1.5px solid rgba(14, 36, 28, 0.10)'
                            : '1.5px solid rgba(179, 142, 82, 0.45)'
                          : '1.5px solid rgba(14, 36, 28, 0.10)',
                    borderBottom: '3.5px solid rgba(14, 36, 28, 0.10)',
                    boxShadow: '0 10px 24px rgba(14, 36, 28, 0.055)',
                    cursor: 'pointer',
                    transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                  }}
                  className="apple-card-hover shop-tactile-card"
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <div
                      style={{
                        width: isUltraDenseLayout ? '46px' : isDenseSubGrid ? '54px' : '62px',
                        height: isUltraDenseLayout ? '46px' : isDenseSubGrid ? '54px' : '62px',
                        flexShrink: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: theme.iconBg,
                        borderRadius: isUltraDenseLayout ? '14px' : isDenseSubGrid ? '16px' : '18px',
                        border: theme.border,
                      }}
                    >
                      <IconComp size={isUltraDenseLayout ? 24 : isDenseSubGrid ? 27 : 30} strokeWidth={2.2} style={{ color: theme.iconColor }} />
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap' }}>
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
                      {isSelfServiceCard && selfServiceBadge.targetAudienceBadgeText && (
                        <span
                          data-testid="kiosk-self-service-audience-badge"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            fontSize: isUltraDenseLayout ? '13px' : '14.5px',
                            fontWeight: 800,
                            color: '#0f172a',
                            background: '#f1f5f9',
                            padding: isUltraDenseLayout ? '4px 10px' : '6px 12px',
                            borderRadius: '999px',
                            letterSpacing: '-0.2px',
                            border: '1px solid #94a3b8',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <UserCheck size={13} strokeWidth={2.6} aria-hidden="true" />
                          <span>{selfServiceBadge.targetAudienceBadgeText}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', flex: 1, marginTop: isUltraDenseLayout ? '6px' : isDenseSubGrid ? '12px' : '16px', minWidth: 0 }}>
                    <h3
                      style={{
                        fontSize: isUltraDenseLayout ? '27px' : isDenseSubGrid ? '31px' : '34px',
                        fontWeight: 900,
                        color: 'var(--kiosk-ink, #0F241D)',
                        margin: isUltraDenseLayout ? '0 0 4px 0' : isDenseSubGrid ? '0 0 6px 0' : '0 0 8px 0',
                        letterSpacing: '-0.7px',
                        lineHeight: 1.18,
                        wordBreak: 'keep-all',
                        ...(isFaceSelfEnrollCard
                          ? { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: isUltraDenseLayout ? '5px' : '8px' }
                          : {}),
                      }}
                    >
                      <span>{menu.menu_name}</span>
                      {isFaceSelfEnrollCard && (
                        <span
                          style={{
                            fontSize: isUltraDenseLayout ? '14.5px' : isDenseSubGrid ? '16.5px' : '18.5px',
                            fontWeight: 700,
                            color: '#047857',
                            letterSpacing: '-0.4px',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {lang === 'KO' ? '(기존 미등록 회원)' : '(Existing Members)'}
                        </span>
                      )}
                    </h3>
                    {isSelfServiceCard ? (
                      <div
                        data-testid="kiosk-self-service-window-badge"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          alignSelf: 'flex-start',
                          maxWidth: '100%',
                          padding: isUltraDenseLayout ? '0px 8px' : isDenseSubGrid ? '3px 10px' : '5px 12px',
                          borderRadius: '10px',
                          background: selfServiceBadge.isMutedGray ? 'var(--kiosk-recessed, #E7E3D9)' : 'var(--kiosk-accent-bg, #F5EEE1)',
                          border: selfServiceBadge.isMutedGray ? '1px solid var(--kiosk-border-strong, #CCC6B6)' : '1px solid rgba(179, 142, 82, 0.45)',
                          color: selfServiceBadge.isMutedGray ? 'var(--kiosk-ink-sub-alt, #525E59)' : 'var(--kiosk-accent-ink, #7D5D2B)',
                          fontSize: isUltraDenseLayout ? '14.5px' : isDenseSubGrid ? '16.5px' : '18px',
                          fontWeight: 800,
                          lineHeight: isUltraDenseLayout ? 1.18 : 1.35,
                          margin: isUltraDenseLayout ? '0 0 8px 0' : isDenseSubGrid ? '0 0 14px 0' : '0 0 20px 0',
                          letterSpacing: '-0.3px',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                        }}
                      >
                        <Clock
                          size={isUltraDenseLayout ? 13 : isDenseSubGrid ? 15 : 16}
                          strokeWidth={2.6}
                          style={{ flexShrink: 0 }}
                          aria-hidden="true"
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {selfServiceBadge.windowLineText}
                        </span>
                      </div>
                    ) : (
                      <p
                        style={{
                          fontSize: isUltraDenseLayout ? '16px' : isDenseSubGrid ? '18px' : '20px',
                          color: 'var(--kiosk-ink-sub-alt, #525E59)',
                          fontWeight: 500,
                          lineHeight: isUltraDenseLayout ? 1.35 : 1.45,
                          margin: isUltraDenseLayout ? '0 0 8px 0' : isDenseSubGrid ? '0 0 12px 0' : '0 0 18px 0',
                          letterSpacing: '-0.25px',
                          wordBreak: 'keep-all',
                          ...(isUltraDenseLayout ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                        }}
                      >
                        {menu.description}
                      </p>
                    )}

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
            if (!tryAcquireDashboardCardTap(lastCardTapAtRef, Date.now(), isBackdropInert)) {
              return;
            }
            onOpenFaceSelfEnroll();
          };

          const faceSelfEnrollCard = showFaceSelfEnrollInBottomRow ? (
            <div
              data-testid="kiosk-face-self-enroll-btn"
              className="animate-fade-up apple-card-hover shop-tactile-card"
              onClick={handleFaceSelfEnrollTap}
              style={{
                animationDelay: '0.42s',
                marginTop: isSplitRow3 ? 0 : (isSpaciousCentered ? '6px' : 'auto'),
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
                    {!isSplitRow3 && (
                      <span
                        style={{
                          fontSize: '16.5px',
                          fontWeight: 700,
                          color: '#047857',
                          letterSpacing: '-0.4px',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        {lang === 'KO' ? '(기존 미등록 회원)' : '(Existing Members)'}
                      </span>
                    )}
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
                        ? '(기존 미등록 회원) 셀프 촬영'
                        : '휴대폰 번호 조회로 최초 1회 셀프 등록합니다.'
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
                marginTop: isSplitRow3 ? 0 : (isSpaciousCentered ? '6px' : 'auto'),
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
                background: '#FFFFFF',
                borderRadius: '26px',
                border: '1.5px solid rgba(179, 142, 82, 0.48)',
                boxShadow: '0 10px 26px rgba(14, 36, 28, 0.055)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: isSplitRow3 ? '12px' : '18px', flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    width: isSplitRow3 ? '52px' : '64px',
                    height: isSplitRow3 ? '52px' : '64px',
                    borderRadius: '18px',
                    background: 'var(--kiosk-accent-bg, #F5EEE1)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: '1px solid rgba(179, 142, 82, 0.45)',
                    flexShrink: 0,
                  }}
                >
                  <UserPlus size={isSplitRow3 ? 26 : 30} strokeWidth={2.2} style={{ color: '#8C6932' }} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: isSplitRow3 ? 'nowrap' : 'wrap', minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: isSplitRow3 ? '23px' : '30px',
                        fontWeight: 900,
                        color: 'var(--kiosk-ink, #0F241D)',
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
                          color: 'var(--kiosk-accent-ink, #7D5D2B)',
                          background: 'var(--kiosk-accent-bg, #F5EEE1)',
                          padding: '4px 12px',
                          borderRadius: '999px',
                          border: '1px solid rgba(179, 142, 82, 0.45)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <Zap size={13} strokeWidth={2.6} fill="var(--kiosk-accent, #B38E52)" style={{ color: 'var(--kiosk-accent, #B38E52)' }} aria-hidden="true" />
                        <span>{lang === 'KO' ? '30초 간편가입' : 'Quick Join'}</span>
                      </span>
                    )}
                  </div>
                  <p
                    style={{
                      fontSize: isSplitRow3 ? '15.5px' : '19px',
                      color: 'var(--kiosk-ink-sub-alt, #525E59)',
                      fontWeight: 600,
                      margin: 0,
                      wordBreak: 'keep-all',
                      ...(isSplitRow3 ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                    }}
                  >
                    {lang === 'KO'
                      ? isSplitRow3
                        ? '이름·번호로 30초 간편 가입'
                        : ((!signupMenu.description || signupMenu.description === '휴대폰 번호 인증으로 손쉽게 신규 회원 등록합니다.')
                            ? '처음 방문하셨나요? 이름과 휴대폰 번호로 바로 가입하세요.'
                            : signupMenu.description)
                      : 'Register in 30 seconds with your name and mobile number.'}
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
                  marginTop: isSpaciousCentered ? '6px' : 'auto',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: isSpaciousCentered ? `${layoutMetrics.subGridGapPx}px` : '18px',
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
              if (!tryAcquireDashboardCardTap(lastCardTapAtRef, Date.now(), isBackdropInert)) {
                return;
              }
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
              background: 'var(--kiosk-recessed, #EAE6DA)',
              borderRadius: '22px',
              border: '1.5px solid rgba(14, 36, 28, 0.11)',
              boxShadow: 'none',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '18px', minWidth: 0 }}>
              <div
                style={{
                  width: '56px',
                  height: '56px',
                  borderRadius: '16px',
                  background: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: '1px solid rgba(14, 36, 28, 0.08)',
                  flexShrink: 0,
                }}
              >
                <CarFront size={28} strokeWidth={2.2} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '3px' }}>
                  <span style={{ fontSize: '26px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.6px' }}>
                    {lang === 'KO' ? (parkingConfig.buttonLabel || DEFAULT_PARKING_BUTTON_LABEL) : 'Parking Discount'}
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '14px',
                      fontWeight: 800,
                      color: 'var(--kiosk-ink-sub-alt, #525E59)',
                      background: 'rgba(255, 255, 255, 0.72)',
                      padding: '4px 12px',
                      borderRadius: '999px',
                      border: '1px solid rgba(14, 36, 28, 0.10)',
                    }}
                  >
                    <span>{lang === 'KO' ? '차량번호 할인 등록' : 'Self Registration'}</span>
                  </span>
                </div>
                <p style={{ fontSize: '17px', color: 'var(--kiosk-ink-sub-alt, #525E59)', fontWeight: 600, margin: 0, wordBreak: 'keep-all' }}>
                  {lang === 'KO'
                    ? '별도 로그인 없이 차량번호를 직접 입력해 주차 할인을 적용합니다.'
                    : 'Enter your license plate number directly to apply parking validation.'}
                </p>
              </div>
            </div>

            <div
              className="dashboard-sub-cta"
              style={{
                width: 'auto',
                background: '#FFFFFF',
                color: 'var(--kiosk-ink, #0F241D)',
                border: '1.5px solid rgba(14, 36, 28, 0.16)',
                boxShadow: '0 2px 6px rgba(14, 36, 28, 0.05)',
                minWidth: '170px',
                padding: '0 24px',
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
