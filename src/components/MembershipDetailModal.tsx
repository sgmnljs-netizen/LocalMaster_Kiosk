import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  Award,
  CalendarCheck2,
  CalendarRange,
  ChevronLeft,
  Clock,
  Info,
  MapPin,
  Package,
  PauseCircle,
  RefreshCw,
  Repeat,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { MemberAsset, Product } from '../services/api';
import {
  buildKioskProductDetailSpec,
  evaluateKioskProductSaleWindow,
  evaluateKioskSeasonChainingEligibility,
  normalizeTargetGenderLabel,
  type KioskProductPolicyItem,
} from '../utils/kioskProductSpecSummary';
import { TimeMaster } from '../utils/timeMaster';
import {
  evaluateKioskGenderEligibility,
  evaluateKioskRepurchaseCooldown,
  requiresMemberAuthForKioskProduct,
} from '../utils/kioskPurchaseEligibility';

export interface MembershipDetailModalProps {
  product: Product;
  displayName: string;
  customBadge?: string | null;
  standardPrice: number;
  finalPrice: number;
  hasAnyDiscount: boolean;
  hasGradeDiscount: boolean;
  discountRate: number;
  gradeName?: string;
  memberNo?: string;
  memberGender?: string;
  allStoreFloors?: string[];
  zoneLabelMap?: Record<string, string>;
  hasActiveMembership?: boolean;
  memberAssets?: MemberAsset[];
  operationMode?: 'STANDARD' | 'BALL_DISPENSER';
  isForegroundBlocked?: boolean;
  nowOverride?: Date;
  onConfirmCheckout: () => void;
  onClose: () => void;
}

function resolvePortalZoomScale(): number {
  if (typeof document === 'undefined') return 1;
  const containerEl = document.querySelector('.kiosk-container') as HTMLElement | null;
  const inlineZoom = containerEl?.style?.zoom ? parseFloat(containerEl.style.zoom) : NaN;
  if (Number.isFinite(inlineZoom) && inlineZoom > 0) {
    return inlineZoom;
  }
  try {
    const savedZoom = parseFloat(localStorage.getItem('kiosk_zoom_scale') || '1');
    if (Number.isFinite(savedZoom) && savedZoom > 0) {
      return savedZoom;
    }
  } catch {
    // ignore storage errors
  }
  return 1;
}

function resolveHeaderHaloTint(accentColor: string): string {
  switch (accentColor) {
    case 'var(--kiosk-receipt-blue, #1D4E6B)':
    case '#0071e3':
      return 'rgba(29, 78, 107, 0.08)';
    case '#8A6B38':
    case '#0891b2':
      return 'rgba(179, 142, 82, 0.10)';
    case '#453C7A':
    case '#7c3aed':
      return 'rgba(69, 60, 122, 0.08)';
    default:
      return 'rgba(20, 59, 46, 0.08)';
  }
}

function renderPolicyIcon(item: KioskProductPolicyItem): React.ReactNode {
  const paletteMap: Record<
    KioskProductPolicyItem['tone'],
    { bg: string; color: string; border: string }
  > = {
    emerald: { bg: '#ecfdf5', color: '#059669', border: '#a7f3d0' },
    blue: { bg: '#eff6ff', color: '#0071e3', border: '#bfdbfe' },
    amber: { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
    rose: { bg: '#fdf2f8', color: '#db2777', border: '#fbcfe8' },
    slate: { bg: '#f1f5f9', color: '#334155', border: '#cbd5e1' },
  };
  const palette = paletteMap[item.tone];

  let iconNode: React.ReactNode;
  switch (item.key) {
    case 'zone':
      iconNode = <MapPin size={20} strokeWidth={2.5} />;
      break;
    case 'daily_limit':
      iconNode = <Repeat size={20} strokeWidth={2.5} />;
      break;
    case 'monthly_limit':
      iconNode = <CalendarRange size={20} strokeWidth={2.5} />;
      break;
    case 'gender':
      iconNode = <ShieldCheck size={20} strokeWidth={2.5} />;
      break;
    case 'holding':
      iconNode = <PauseCircle size={20} strokeWidth={2.5} />;
      break;
    case 'couple_shared':
      iconNode = <Users size={20} strokeWidth={2.5} />;
      break;
    case 'lesson_meta':
      iconNode = <Award size={20} strokeWidth={2.5} />;
      break;
    default:
      iconNode = <Info size={20} strokeWidth={2.5} />;
      break;
  }

  return (
    <div
      style={{
        width: '44px',
        height: '44px',
        borderRadius: '14px',
        background: palette.bg,
        border: `1px solid ${palette.border}`,
        color: palette.color,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {iconNode}
    </div>
  );
}

export const MembershipDetailModal: React.FC<MembershipDetailModalProps> = ({
  product,
  displayName,
  customBadge,
  standardPrice,
  finalPrice,
  hasAnyDiscount,
  hasGradeDiscount,
  discountRate,
  gradeName,
  memberNo,
  memberGender,
  allStoreFloors,
  zoneLabelMap,
  hasActiveMembership = false,
  memberAssets,
  operationMode = 'STANDARD',
  isForegroundBlocked = false,
  nowOverride,
  onConfirmCheckout,
  onClose,
}) => {
  const detail = buildKioskProductDetailSpec(product, {
    allStoreFloors,
    zoneLabelMap,
    hasActiveMembership,
    memberAssets,
    operationMode,
    now: nowOverride,
  });

  const genderInfo = normalizeTargetGenderLabel(product);
  const needsAuthOnProceed = !memberNo && requiresMemberAuthForKioskProduct(product);
  const genderEligibility = evaluateKioskGenderEligibility(product, {
    isAuthenticated: Boolean(memberNo),
    memberGender,
  });
  // 인증 완료 상태에서 성별 불일치/성별 미등록이면 결제 차단 (비회원은 인증 단계로 안내)
  const isBlockedByGender =
    Boolean(memberNo) && !genderEligibility.allowed && genderEligibility.reason !== 'AUTH_REQUIRED';
  const effectiveNow = nowOverride ?? TimeMaster.getSyncedDate();
  const saleWindowEval = evaluateKioskProductSaleWindow(product, effectiveNow);
  const seasonChainingEval = memberNo
    ? evaluateKioskSeasonChainingEligibility(product, memberAssets, effectiveNow)
    : { allowed: true };
  const cooldownEval = evaluateKioskRepurchaseCooldown(product, {
    isAuthenticated: Boolean(memberNo),
    now: effectiveNow,
  });
  const isBlockedByCooldown =
    Boolean(memberNo) && cooldownEval.reason === 'COOLDOWN_ACTIVE';
  const seasonOrSaleBlockReason = !saleWindowEval.sellable
    ? saleWindowEval.reason || '현재 판매 기간이 아닌 상품입니다.'
    : !seasonChainingEval.allowed
      ? seasonChainingEval.reason || '이미 시즌 만료일 이후까지 이용권을 보유 중입니다.'
      : isBlockedByCooldown
        ? cooldownEval.message || '재구매 보류시간 중입니다. 잠시 후 다시 이용해 주세요.'
        : null;
  const isCheckoutBlocked = isBlockedByGender || Boolean(seasonOrSaleBlockReason);

  // 동기 연타(Double-Tap) 중복 결제 진입 방지 락
  const isSubmittingRef = useRef(false);
  useEffect(() => {
    isSubmittingRef.current = false;
  }, [product.prod_cd]);

  const handleConfirmClick = () => {
    if (isCheckoutBlocked || isForegroundBlocked || isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    onConfirmCheckout();
  };

  useEffect(() => {
    // Why(HIGH-03): 관리자 PIN·설정·오류·점검·오프라인·무조작 경고 등 상위 오버레이 활성화 시 Escape 관통 닫힘 차단
    if (typeof window === 'undefined' || isForegroundBlocked) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose, isForegroundBlocked]);

  // Why(MEDIUM-03): 관리자 설정창에서 zoomScale 변경 또는 창 리사이즈 시 Portal 모달 배율을 실시간 동기화한다.
  const [portalZoom, setPortalZoom] = useState<number>(() => resolvePortalZoomScale());
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const syncZoom = () => {
      const nextZoom = resolvePortalZoomScale();
      setPortalZoom((prev) => (prev === nextZoom ? prev : nextZoom));
    };
    syncZoom();
    const containerEl = document.querySelector('.kiosk-container');
    let observer: MutationObserver | null = null;
    if (containerEl && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(syncZoom);
      observer.observe(containerEl, { attributes: true, attributeFilter: ['style'] });
    }
    window.addEventListener('storage', syncZoom);
    window.addEventListener('resize', syncZoom);
    return () => {
      observer?.disconnect();
      window.removeEventListener('storage', syncZoom);
      window.removeEventListener('resize', syncZoom);
    };
  }, []);
  const haloTint = resolveHeaderHaloTint(detail.accentColor);
  const safeStandardPrice = Number.isFinite(standardPrice) ? Math.max(0, standardPrice) : 0;
  const safeFinalPrice = Number.isFinite(finalPrice) ? Math.max(0, finalPrice) : 0;

  const modalContent = (
    <div
      data-testid="membership-detail-backdrop"
      className="kiosk-detail-backdrop-enter"
      onClick={(e) => {
        if (isForegroundBlocked) return;
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zoom: portalZoom,
        zIndex: 99995,
        backgroundColor: 'rgba(15, 36, 29, 0.46)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '32px 44px',
        boxSizing: 'border-box',
        fontFamily: '"Pretendard", -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif',
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="membership-detail-modal-title"
        data-testid="membership-detail-modal"
        data-product-cd={product.prod_cd}
        className="kiosk-detail-sheet-enter"
        style={{
          width: '100%',
          maxWidth: '940px',
          maxHeight: '100%',
          borderRadius: '38px',
          background: `radial-gradient(ellipse 88% 26% at 50% 0%, ${haloTint}, transparent 70%), #FFFFFF`,
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 32px 84px rgba(15, 36, 29, 0.24), 0 6px 20px rgba(15, 36, 29, 0.06)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        {/* [Zone 1: 상단 고정 에디토리얼 헤더] */}
        <div
          style={{
            padding: '32px 38px 22px 38px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '20px',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0, flex: 1 }}>
            {/* 상단 유형 캡슐 & 변별 배지 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '5px 14px',
                  borderRadius: '999px',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  boxShadow: '0 2px 6px rgba(15, 23, 42, 0.04)',
                }}
              >
                <span
                  style={{
                    width: '9px',
                    height: '9px',
                    borderRadius: '50%',
                    background: detail.accentColor,
                    flexShrink: 0,
                  }}
                />
                <span style={{ fontSize: '15px', fontWeight: 900, color: '#334155', letterSpacing: '-0.2px' }}>
                  {detail.typeLabel}
                </span>
              </span>

              {genderInfo.label && (
                <span
                  style={{
                    padding: '5px 13px',
                    borderRadius: '999px',
                    fontSize: '14px',
                    fontWeight: 900,
                    background: genderInfo.code === 'F' ? '#fdf2f8' : '#eff6ff',
                    color: genderInfo.code === 'F' ? '#db2777' : '#1d4ed8',
                    border: genderInfo.code === 'F' ? '1px solid #fbcfe8' : '1px solid #bfdbfe',
                  }}
                >
                  {genderInfo.label}
                </span>
              )}

              {customBadge && (
                <span
                  style={{
                    padding: '5px 13px',
                    borderRadius: '999px',
                    fontSize: '14px',
                    fontWeight: 900,
                    background: '#ecfdf5',
                    color: '#047857',
                    border: '1px solid #a7f3d0',
                  }}
                >
                  {customBadge}
                </span>
              )}

              {needsAuthOnProceed && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '5px 13px',
                    borderRadius: '999px',
                    fontSize: '14px',
                    fontWeight: 800,
                    background: '#f1f5f9',
                    color: '#475569',
                    border: '1px solid #cbd5e1',
                  }}
                >
                  <UserCheck size={14} strokeWidth={2.6} />
                  <span>결제 시 회원 인증 필요</span>
                </span>
              )}
            </div>

            {/* 대형 상품명 */}
            <h2
              id="membership-detail-modal-title"
              style={{
                margin: 0,
                fontSize: '38px',
                fontWeight: 950,
                color: '#0f172a',
                letterSpacing: '-1.1px',
                lineHeight: 1.18,
                wordBreak: 'keep-all',
              }}
            >
              {displayName}
            </h2>

            {/* 개시일 · 연장 적용 1줄 요약 바 */}
            <div
              data-testid="membership-detail-activation-guide"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                alignSelf: 'flex-start',
                padding: '7px 14px',
                borderRadius: '12px',
                background: detail.activationGuide.isExtension ? '#ecfdf5' : '#f8fafc',
                border: detail.activationGuide.isExtension
                  ? '1px solid #a7f3d0'
                  : '1px solid #e2e8f0',
                color: detail.activationGuide.isExtension ? '#047857' : '#334155',
                fontSize: '16px',
                fontWeight: 800,
                letterSpacing: '-0.2px',
              }}
            >
              {detail.activationGuide.isExtension ? (
                <RefreshCw size={16} strokeWidth={2.6} style={{ flexShrink: 0 }} />
              ) : (
                <CalendarCheck2 size={17} strokeWidth={2.5} color="#059669" style={{ flexShrink: 0 }} />
              )}
              <span>{detail.activationGuide.title}</span>
            </div>
          </div>

          {/* 우측 60px 애플 볼드 원형 닫기 버튼 */}
          <button
            type="button"
            aria-label="상세 안내 닫기"
            data-testid="membership-detail-x-btn"
            onClick={onClose}
            className="kiosk-signup-tactile"
            style={{
              width: '60px',
              height: '60px',
              borderRadius: '50%',
              background: '#f1f5f9',
              border: '2px solid #cbd5e1',
              color: '#334155',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 12px rgba(15, 23, 42, 0.06)',
              flexShrink: 0,
            }}
          >
            <X size={28} strokeWidth={2.6} />
          </button>
        </div>

        {/* [Zone 2: 중앙 스크롤 본문 — 핵심 KPI · 요일/시간표 · 우대 · 구성품 · 상세 옵션] */}
        <div
          className="kiosk-ultra-scrollbar"
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '2px 38px 26px 38px',
            display: 'flex',
            flexDirection: 'column',
            gap: '20px',
          }}
        >
          {/* ① 핵심 제공량 KPI 스트립 (Zero-Boxy 세로 헤어라인 분할 · 4열 시 적응형 콤팩트 폰트) */}
          {detail.heroMetrics.length > 0 && (() => {
            const isCompactHeroGrid = detail.heroMetrics.length >= 4;
            return (
              <div
                data-testid="membership-detail-hero-metrics"
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '24px',
                  padding: isCompactHeroGrid ? '18px 4px' : '20px 6px',
                  display: 'grid',
                  gridTemplateColumns: `repeat(${detail.heroMetrics.length}, minmax(0, 1fr))`,
                }}
              >
                {detail.heroMetrics.map((metric, idx) => (
                  <div
                    key={metric.key}
                    style={{
                      padding: isCompactHeroGrid ? '4px 12px' : '4px 20px',
                      borderLeft: idx > 0 ? '1px solid #e2e8f0' : 'none',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: isCompactHeroGrid ? '14px' : '14px',
                        fontWeight: 800,
                        color: '#64748b',
                        letterSpacing: '-0.2px',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {metric.label}
                    </span>
                    <span
                      style={{
                        fontSize: isCompactHeroGrid ? '25px' : '31px',
                        fontWeight: 950,
                        color: idx === 0 ? detail.accentColor : '#0f172a',
                        letterSpacing: isCompactHeroGrid ? '-0.7px' : '-0.9px',
                        lineHeight: 1.12,
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {metric.value}
                    </span>
                    {metric.subLabel && (
                      <span
                        style={{
                          fontSize: isCompactHeroGrid ? '13px' : '13px',
                          fontWeight: 700,
                          color: '#64748b',
                          lineHeight: 1.3,
                          wordBreak: 'keep-all',
                        }}
                      >
                        {metric.subLabel}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            );
          })()}

          {/* ② 이용 가능 요일 · 시간표 섹션 */}
          {detail.schedule.isAllDayEveryDay ? (() => {
            const isLessonAppt = Boolean(detail.schedule.isLessonAppointment);
            return (
              <div
                data-testid="membership-detail-schedule-allday"
                style={{
                  background: isLessonAppt
                    ? 'linear-gradient(180deg, #f5f3ff 0%, #faf8ff 100%)'
                    : 'linear-gradient(180deg, #f0fdf4 0%, #f7fef9 100%)',
                  border: isLessonAppt ? '2px solid #ddd6fe' : '2px solid #bbf7d0',
                  borderRadius: '22px',
                  padding: '18px 24px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '16px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
                  <div
                    style={{
                      width: '46px',
                      height: '46px',
                      borderRadius: '15px',
                      background: isLessonAppt ? '#ede9fe' : '#dcfce7',
                      border: isLessonAppt ? '1px solid #c4b5fd' : '1px solid #86efac',
                      color: isLessonAppt ? '#7c3aed' : '#059669',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <CalendarCheck2 size={24} strokeWidth={2.5} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: '19px',
                        fontWeight: 900,
                        color: isLessonAppt ? '#5b21b6' : '#065f46',
                        letterSpacing: '-0.4px',
                      }}
                    >
                      {detail.schedule.headline}
                    </span>
                    <span
                      style={{
                        fontSize: '14px',
                        fontWeight: 700,
                        color: isLessonAppt ? '#6d28d9' : '#047857',
                      }}
                    >
                      {detail.schedule.subline ||
                        '요일 및 시간대 제한 없이 매장 운영시간 중 자유롭게 이용하실 수 있습니다.'}
                    </span>
                  </div>
                </div>
                <span
                  style={{
                    padding: '6px 14px',
                    borderRadius: '999px',
                    background: '#ffffff',
                    border: isLessonAppt ? '1px solid #c4b5fd' : '1px solid #86efac',
                    color: isLessonAppt ? '#6d28d9' : '#047857',
                    fontSize: '14px',
                    fontWeight: 900,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  {detail.schedule.badgeLabel || '시간 제한 없음'}
                </span>
              </div>
            );
          })() : (
            <div
              data-testid="membership-detail-schedule-table"
              style={{
                background: 'linear-gradient(180deg, #fffbeb 0%, #fffdf5 100%)',
                border: '2px solid #fcd34d',
                borderRadius: '24px',
                padding: '20px 24px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div
                    style={{
                      width: '38px',
                      height: '38px',
                      borderRadius: '12px',
                      background: '#fef3c7',
                      border: '1px solid #fcd34d',
                      color: '#b45309',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Clock size={20} strokeWidth={2.6} />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
                    <h3 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#92400e', letterSpacing: '-0.4px' }}>
                      이용 가능 요일 · 시간표
                    </h3>
                    <span style={{ fontSize: '14px', fontWeight: 700, color: '#b45309' }}>
                      {detail.isDispenserMode
                        ? '아래 허용된 요일과 시간대에 한해 볼 배급 이용이 가능합니다.'
                        : '아래 허용된 요일과 시간대에 한해 타석 배정이 가능합니다.'}
                    </span>
                  </div>
                </div>
                {detail.schedule.badgeLabel && (
                  <span
                    style={{
                      padding: '6px 14px',
                      borderRadius: '999px',
                      background: '#ffffff',
                      border: '2px solid #f59e0b',
                      color: '#b45309',
                      fontSize: '14px',
                      fontWeight: 900,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    {detail.schedule.badgeLabel}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                {detail.schedule.rows.map((row, rowIdx) => {
                  const isClosed = row.tone === 'closed';
                  const isFullDay = row.tone === 'default';
                  const dotColor = isClosed
                    ? '#ef4444'
                    : isFullDay
                      ? '#059669'
                      : row.tone === 'holiday'
                        ? '#d97706'
                        : '#f59e0b';
                  return (
                    <div
                      key={`${row.dayLabel}-${rowIdx}`}
                      data-testid={`membership-schedule-row-${rowIdx}`}
                      style={{
                        background: '#ffffff',
                        borderRadius: '16px',
                        padding: '14px 20px',
                        border: isClosed ? '1px solid #fecaca' : '1px solid #fde68a',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '16px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                        <span
                          style={{
                            width: '9px',
                            height: '9px',
                            borderRadius: '50%',
                            background: dotColor,
                            flexShrink: 0,
                          }}
                        />
                        <span
                          style={{
                            fontSize: '19px',
                            fontWeight: 900,
                            color: isClosed ? '#64748b' : '#0f172a',
                            letterSpacing: '-0.4px',
                          }}
                        >
                          {row.dayLabel}
                        </span>
                      </div>

                      {isClosed ? (
                        <span
                          style={{
                            padding: '5px 14px',
                            borderRadius: '999px',
                            background: '#fef2f2',
                            border: '1px solid #fecaca',
                            color: '#dc2626',
                            fontSize: '16px',
                            fontWeight: 900,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {row.timeLabel}
                        </span>
                      ) : isFullDay ? (
                        <span
                          style={{
                            fontSize: '19px',
                            fontWeight: 900,
                            color: '#059669',
                            letterSpacing: '-0.3px',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {row.timeLabel}
                        </span>
                      ) : (
                        <span
                          style={{
                            fontSize: '23px',
                            fontWeight: 950,
                            color: '#0f172a',
                            letterSpacing: '-0.6px',
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {row.timeLabel}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ③ 시간대별 우대 · 차등 배정/볼배급 한도 규칙 (exception_schedule) */}
          {detail.exceptionRules.length > 0 && (() => {
            const isBlueLimitTone = detail.exceptionSectionTone === 'blue';
            const cardBg = isBlueLimitTone ? '#eff6ff' : '#ecfdf5';
            const cardBorder = isBlueLimitTone ? '2px solid #bfdbfe' : '2px solid #a7f3d0';
            const rowBorder = isBlueLimitTone ? '1px solid #bfdbfe' : '1px solid #a7f3d0';
            const titleColor = isBlueLimitTone ? '#1e3a8a' : '#065f46';
            const accentIconColor = isBlueLimitTone ? '#0071e3' : '#059669';
            const pillBg = isBlueLimitTone ? '#dbeafe' : '#ecfdf5';
            const pillColor = isBlueLimitTone ? '#1d4ed8' : '#047857';
            return (
              <div
                data-testid="membership-detail-exception-rules"
                style={{
                  background: cardBg,
                  border: cardBorder,
                  borderRadius: '22px',
                  padding: '18px 24px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
                    {isBlueLimitTone ? (
                      <Repeat size={19} strokeWidth={2.6} color={accentIconColor} />
                    ) : (
                      <Zap size={19} strokeWidth={2.6} color={accentIconColor} />
                    )}
                    <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 900, color: titleColor, letterSpacing: '-0.3px' }}>
                      {detail.exceptionSectionTitle}
                    </h3>
                  </div>
                  {detail.exceptionSectionSubtitle && (
                    <span style={{ fontSize: '14px', fontWeight: 700, color: isBlueLimitTone ? '#1d4ed8' : '#047857', paddingLeft: '28px' }}>
                      {detail.exceptionSectionSubtitle}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {detail.exceptionRules.map((rule, rIdx) => {
                    const isBaseRow = Boolean(rule.isDefaultBase);
                    // 차등 단축(blue)일 때는 기본 행이 더 유리하므로 에메랄드 강조, 우대 보너스(emerald)일 때는 기본 행을 차분한 슬레이트로 대비
                    const thisRowBorder = isBaseRow
                      ? isBlueLimitTone
                        ? '2px solid #86efac'
                        : '1px solid #cbd5e1'
                      : rowBorder;
                    const thisPillBg = isBaseRow
                      ? isBlueLimitTone
                        ? '#dcfce7'
                        : '#f1f5f9'
                      : pillBg;
                    const thisPillColor = isBaseRow
                      ? isBlueLimitTone
                        ? '#047857'
                        : '#475569'
                      : pillColor;
                    const dotColor = isBaseRow
                      ? isBlueLimitTone
                        ? '#059669'
                        : '#94a3b8'
                      : isBlueLimitTone
                        ? '#3b82f6'
                        : '#059669';
                    return (
                      <div
                        key={rIdx}
                        style={{
                          background: '#ffffff',
                          border: thisRowBorder,
                          borderRadius: '14px',
                          padding: '13px 18px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '14px',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                          <span
                            style={{
                              width: '8px',
                              height: '8px',
                              borderRadius: '50%',
                              background: dotColor,
                              flexShrink: 0,
                            }}
                          />
                          <span
                            style={{
                              fontSize: '17px',
                              fontWeight: isBaseRow ? 900 : 800,
                              color: isBaseRow ? '#0f172a' : '#334155',
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {rule.whenLabel}
                          </span>
                        </div>
                        <span
                          style={{
                            padding: '5px 14px',
                            borderRadius: '999px',
                            background: thisPillBg,
                            color: thisPillColor,
                            fontSize: '16px',
                            fontWeight: 900,
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {rule.benefitLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* ④ 복합 패키지 포함 구성품 전체 목록 */}
          {detail.bundleItems.length > 0 && (
            <div
              data-testid="membership-detail-bundle-items"
              style={{
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: '22px',
                padding: '18px 24px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
                  <Package size={20} strokeWidth={2.5} color="#059669" />
                  <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 900, color: '#0f172a', letterSpacing: '-0.3px' }}>
                    패키지 포함 구성품
                  </h3>
                </div>
                <span style={{ fontSize: '14px', fontWeight: 800, color: '#059669' }}>
                  총 {detail.bundleItems.length}종 포함
                </span>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    detail.bundleItems.length === 3
                      ? 'repeat(3, minmax(0, 1fr))'
                      : detail.bundleItems.length >= 2
                        ? 'repeat(2, minmax(0, 1fr))'
                        : '1fr',
                  gap: '10px',
                }}
              >
                {detail.bundleItems.map((bundleName, bIdx) => {
                  const shouldSpanBundleFull =
                    detail.bundleItems.length > 3 &&
                    detail.bundleItems.length % 2 === 1 &&
                    bIdx === detail.bundleItems.length - 1;
                  return (
                    <div
                      key={`${bundleName}-${bIdx}`}
                      style={{
                        gridColumn: shouldSpanBundleFull ? '1 / -1' : undefined,
                        background: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '14px',
                        padding: '12px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                      }}
                    >
                    <span
                      style={{
                        width: '28px',
                        height: '28px',
                        borderRadius: '50%',
                        background: '#ecfdf5',
                        color: '#059669',
                        fontSize: '13px',
                        fontWeight: 900,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {String(bIdx + 1).padStart(2, '0')}
                    </span>
                    <span style={{ fontSize: '17px', fontWeight: 800, color: '#0f172a', wordBreak: 'keep-all' }}>
                      {bundleName}
                    </span>
                  </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ⑤ 세부 이용 옵션 & 정책 그리드 */}
          {detail.policyItems.length > 0 && (
            <div data-testid="membership-detail-policy-grid" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <span style={{ fontSize: '15px', fontWeight: 900, color: '#64748b', letterSpacing: '-0.2px', paddingLeft: '4px' }}>
                세부 이용 옵션 및 조건
              </span>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: detail.policyItems.length === 1 ? '1fr' : 'repeat(2, minmax(0, 1fr))',
                  gap: '12px',
                }}
              >
                {detail.policyItems.map((item, idx) => {
                  const shouldSpanFull =
                    detail.policyItems.length > 1 &&
                    detail.policyItems.length % 2 === 1 &&
                    idx === detail.policyItems.length - 1;
                  return (
                    <div
                      key={item.key}
                      data-testid={`membership-policy-${item.key}`}
                      style={{
                        gridColumn: shouldSpanFull ? '1 / -1' : undefined,
                        background: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '18px',
                        padding: '16px 20px',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '14px',
                        boxShadow: '0 2px 8px rgba(15, 23, 42, 0.03)',
                      }}
                    >
                      {renderPolicyIcon(item)}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0, flex: 1 }}>
                        <span style={{ fontSize: '14px', fontWeight: 800, color: '#64748b' }}>
                          {item.label}
                        </span>
                        <span
                          style={{
                            fontSize: '19px',
                            fontWeight: 900,
                            color: '#0f172a',
                            letterSpacing: '-0.4px',
                            lineHeight: 1.25,
                            wordBreak: 'keep-all',
                          }}
                        >
                          {item.value}
                        </span>
                        {item.description && (
                          <span style={{ fontSize: '14px', fontWeight: 600, color: '#64748b', lineHeight: 1.4, marginTop: '2px' }}>
                            {item.description}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ⑥ 매장 관리자 안내사항 (schedule_notice / description) */}
          {detail.noticeText && (
            <div
              data-testid="membership-detail-notice"
              style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderLeft: `4px solid ${detail.accentColor}`,
                borderRadius: '16px',
                padding: '16px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '7px', color: '#334155' }}>
                <Info size={17} strokeWidth={2.5} color={detail.accentColor} />
                <span style={{ fontSize: '15px', fontWeight: 900 }}>매장 안내사항</span>
              </div>
              <p
                style={{
                  margin: 0,
                  fontSize: '16px',
                  fontWeight: 700,
                  color: '#334155',
                  lineHeight: 1.55,
                  whiteSpace: 'pre-line',
                  wordBreak: 'keep-all',
                }}
              >
                {detail.noticeText}
              </p>
            </div>
          )}

          {/* ⑦ 성별 제한 차단 경고 (인증 회원 성별 불일치 시) */}
          {isBlockedByGender && (
            <div
              data-testid="membership-detail-gender-blocked"
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '18px',
                padding: '16px 20px',
                display: 'flex',
                alignItems: 'center',
                gap: '14px',
              }}
            >
              <div
                style={{
                  width: '44px',
                  height: '44px',
                  borderRadius: '50%',
                  background: '#fee2e2',
                  color: '#dc2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <ShieldAlert size={24} strokeWidth={2.5} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                <span style={{ fontSize: '17px', fontWeight: 900, color: '#991b1b' }}>
                  구매 제한 안내
                </span>
                <span style={{ fontSize: '15px', fontWeight: 700, color: '#b91c1c', lineHeight: 1.45 }}>
                  {genderEligibility.message || '선택하신 상품은 대상 성별 조건에 맞지 않아 구매하실 수 없습니다.'}
                </span>
              </div>
            </div>
          )}

          {/* ⑧ 공통 결제 · 이용 안내 스트립 */}
          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '16px',
              padding: '14px 18px',
              fontSize: '14px',
              fontWeight: 600,
              color: '#475569',
              lineHeight: 1.6,
              display: 'flex',
              flexDirection: 'column',
              gap: '3px',
            }}
          >
            <span>• {detail.activationGuide.detail}</span>
            {detail.includesLockerHint &&
              !(detail.noticeText && (detail.noticeText.includes('라카') || detail.noticeText.includes('락커'))) && (
                <span>• 라카 포함 상품의 라카 번호 배정은 결제 완료 후 안내 데스크에서 도와드립니다.</span>
              )}
            <span>• 무인 키오스크는 신용카드 결제 전용이며, 5만 원 이상 결제 시 다음 단계에서 할부 개월 선택이 가능합니다.</span>
          </div>
        </div>

        {/* [Zone 3: 하단 고정 결제 액션 독] */}
        <div
          style={{
            flexShrink: 0,
            background: '#ffffff',
            borderTop: '1px solid #e2e8f0',
            padding: '20px 38px 26px 38px',
            boxShadow: '0 -10px 28px rgba(15, 23, 42, 0.04)',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          }}
        >
          {/* 최종 결제 예정 금액 바 */}
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '16px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
              <span style={{ fontSize: '16px', fontWeight: 800, color: '#64748b' }}>
                최종 결제 예정 금액
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {hasAnyDiscount && (
                  <span
                    style={{
                      padding: '3px 10px',
                      borderRadius: '999px',
                      background: '#dcfce7',
                      color: '#047857',
                      fontSize: '13px',
                      fontWeight: 900,
                    }}
                  >
                    {hasGradeDiscount ? `${gradeName || 'VIP'} ${discountRate}% 할인 적용` : '할인가 적용'}
                  </span>
                )}
                {needsAuthOnProceed && (
                  <span style={{ fontSize: '14px', fontWeight: 700, color: '#475569' }}>
                    결제 진행 시 1회 회원 인증 후 쿠폰·포인트·등급 할인이 적용됩니다.
                  </span>
                )}
                {cooldownEval.cooldownMin > 0 && !isBlockedByCooldown && (
                  <span
                    style={{
                      padding: '3px 10px',
                      borderRadius: '999px',
                      background: '#faf0e4',
                      border: '1px solid #d9b477',
                      color: '#9a5412',
                      fontSize: '13px',
                      fontWeight: 800,
                    }}
                  >
                    ⏳ 구매 후 {cooldownEval.cooldownMin}분간 동일 상품 재구매 보류
                  </span>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexShrink: 0 }}>
              {hasAnyDiscount && safeStandardPrice > safeFinalPrice && (
                <span
                  style={{
                    fontSize: '19px',
                    fontWeight: 700,
                    color: '#94a3b8',
                    textDecoration: 'line-through',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {safeStandardPrice.toLocaleString()}원
                </span>
              )}
              <span
                data-testid="membership-detail-final-price"
                style={{
                  fontSize: '40px',
                  fontWeight: 950,
                  color: hasAnyDiscount ? '#059669' : '#0f172a',
                  letterSpacing: '-1.2px',
                  lineHeight: 1.05,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {safeFinalPrice.toLocaleString()}원
              </span>
            </div>
          </div>

          {seasonOrSaleBlockReason && (
            <div
              role="alert"
              data-testid="membership-detail-season-block-banner"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '14px 18px',
                marginBottom: '12px',
                borderRadius: '16px',
                background: '#fff1f2',
                border: '2px solid #fda4af',
                color: '#be123c',
                fontSize: '16px',
                fontWeight: 800,
                lineHeight: 1.4,
              }}
            >
              <ShieldAlert size={22} strokeWidth={2.4} style={{ flexShrink: 0 }} />
              <span>{seasonOrSaleBlockReason}</span>
            </div>
          )}

          {/* 듀얼 대형 터치 버튼 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <button
              type="button"
              data-testid="membership-detail-close-btn"
              onClick={onClose}
              className="kiosk-signup-tactile"
              style={{
                flex: '0 0 244px',
                height: '80px',
                borderRadius: '22px',
                background: '#f1f5f9',
                border: '2px solid #cbd5e1',
                color: '#334155',
                fontSize: '20px',
                fontWeight: 900,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                whiteSpace: 'nowrap',
              }}
            >
              <ChevronLeft size={23} strokeWidth={2.8} />
              <span>다른 상품 보기</span>
            </button>

            <button
              type="button"
              data-testid="membership-detail-confirm-btn"
              disabled={isCheckoutBlocked}
              onClick={handleConfirmClick}
              className={
                isCheckoutBlocked
                  ? undefined
                  : 'decision-tactile-btn decision-btn-emerald kiosk-action-tactile-btn'
              }
              style={
                isCheckoutBlocked
                  ? {
                      flex: 1,
                      height: '80px',
                      borderRadius: '22px',
                      background: '#e2e8f0',
                      border: '2px solid #cbd5e1',
                      color: '#64748b',
                      fontSize: '22px',
                      fontWeight: 900,
                      cursor: 'not-allowed',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '10px',
                    }
                  : {
                      flex: 1,
                      height: '80px',
                      minHeight: '80px',
                      borderRadius: '22px',
                      fontSize: '24px',
                      fontWeight: 900,
                      gap: '10px',
                      padding: '0 28px',
                    }
              }
            >
              <span style={{ position: 'relative', zIndex: 2, whiteSpace: 'nowrap' }}>
                {isBlockedByGender
                  ? '구매 제한 상품입니다'
                  : seasonOrSaleBlockReason
                    ? '구매할 수 없는 상품입니다'
                    : needsAuthOnProceed
                      ? '위 조건 확인 · 회원 인증 후 결제'
                      : '위 조건 확인 및 결제 진행'}
              </span>
              {!isCheckoutBlocked && (
                <ArrowRight
                  size={25}
                  strokeWidth={3}
                  className="decision-btn-arrow"
                  aria-hidden="true"
                  style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
