import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarRange, Check, Clock, Compass, KeyRound, ShieldAlert } from 'lucide-react';
import { api, Locker, Member, Product } from '../services/api';
import { TimeMaster } from '../utils/timeMaster';
import { maskDisplayName } from '../utils/masking';
import {
  applyKioskTargetGroupCatalogPolicy,
  evaluateKioskGenderEligibility,
  evaluateKioskTargetGroupEligibility,
  evaluateLockerRenewalWindow,
  formatKioskTargetGroupBadge,
  isKioskLockerExtensionProduct,
  isKioskTargetGroupExclusiveProduct,
  resolveLockerExtendDays,
} from '../utils/kioskPurchaseEligibility';
import { evaluateKioskProductSaleWindow } from '../utils/kioskProductSpecSummary';

interface LockerExtendProps {
  member?: Member | null;
  memberNo: string;
  memberName: string;
  discountRate?: number;
  lang?: 'KO' | 'EN';
  onLockerPaymentTriggered: (lockerNo: number, prod: Product, extendDays: number, displayLockerNo?: string) => Promise<void> | void;
  onCancel: () => void;
  onReauthenticate?: () => void;
}

const formatYmdDisplay = (raw?: string | null): string => {
  const cleaned = String(raw || '').trim();
  if (/^\d{8}$/.test(cleaned)) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 6)}-${cleaned.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(cleaned)) {
    return cleaned.slice(0, 10);
  }
  return cleaned || '-';
};

const parseLocalYmd = (raw?: string | null): Date | null => {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (digits.length < 8) return null;
  const y = Number(digits.slice(0, 4));
  const m = Number(digits.slice(4, 6)) - 1;
  const d = Number(digits.slice(6, 8));
  const dt = new Date(y, m, d, 0, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

/**
 * Python relativedelta(months=N) / dayjs.add(N, 'month')와 100% 동일한 월말 클램프 달력 월 가산.
 * (예: 2026-01-31 + 1개월 = 2026-02-28, 2026-10-31 + 1개월 = 2026-11-30)
 */
const addCalendarMonthsLocal = (baseDate: Date, months: number): Date => {
  const totalMonths = baseDate.getFullYear() * 12 + baseDate.getMonth() + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(baseDate.getDate(), lastDayOfTargetMonth);
  return new Date(targetYear, targetMonth, clampedDay, 0, 0, 0, 0);
};

const normalizeGenderCode = (val?: string | null): 'M' | 'F' | '' => {
  const v = String(val || '').trim().toUpperCase();
  if (v === 'M' || v === 'MALE' || v === '남' || v === '남성' || v === '남자') return 'M';
  if (v === 'F' || v === 'FEMALE' || v === '여' || v === '여성' || v === '여자') return 'F';
  return '';
};

interface LockerProductJsonMeta {
  restricted_gender?: string;
  display_nm?: string;
  short_nm?: string;
  [key: string]: unknown;
}

const parseProductJsonSafe = (raw: unknown): LockerProductJsonMeta => {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as LockerProductJsonMeta;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
};

/**
 * A안 전 채널 단일 소급 산식 SSOT (Backend LockerService.compute_retroactive_extension_end_date와 동일):
 * - MONTH 단위 상품은 달력 월 가산(말일 클램프)
 * - DAY/일수 상품은 일수 가산
 */
export const computeProjectedLockerEndYmd = (
  lockerEndDt: string | null | undefined,
  prod: Product | null | undefined,
  extendDays: number,
  todayDate: Date
): { currentYmd: string; nextYmd: string } => {
  const currentYmd = formatYmdDisplay(lockerEndDt);
  const parsedEnd = parseLocalYmd(lockerEndDt);
  const rules = parseProductJsonSafe(prod?.access_rules);
  const periodType = String(rules.period_type || '').trim().toUpperCase();
  const rawPeriodCount = Number(rules.period_count ?? 0);
  const periodCount = Number.isFinite(rawPeriodCount) && rawPeriodCount > 0 ? Math.floor(rawPeriodCount) : 0;

  let targetDate: Date;
  if (periodType === 'MONTH' && periodCount > 0) {
    if (parsedEnd) {
      targetDate = addCalendarMonthsLocal(parsedEnd, periodCount);
    } else {
      targetDate = addCalendarMonthsLocal(todayDate, periodCount);
      targetDate.setDate(targetDate.getDate() - 1);
    }
  } else if (parsedEnd) {
    targetDate = new Date(parsedEnd.getTime());
    targetDate.setDate(targetDate.getDate() + extendDays);
  } else {
    targetDate = new Date(todayDate.getTime());
    targetDate.setDate(targetDate.getDate() + Math.max(0, extendDays - 1));
  }

  return {
    currentYmd,
    nextYmd: TimeMaster.getKstYmd(targetDate),
  };
};

export function filterVisibleKioskLockerProducts(
  products: Product[],
  selectedLocker: Locker | undefined,
  member: Member | null | undefined,
  memberNo?: string
): Product[] {
  const isAuthenticated = Boolean(member?.member_no || memberNo);
  const memberGroupId = member?.group_id ?? null;
  const nowDate = TimeMaster.getSyncedDate();
  const isLockerProductPurchasable = (prod: Product): boolean => {
    const ext = prod as Product & {
      is_sold_out?: boolean | null;
      repurchase_cooldown_active?: boolean | null;
    };
    if (ext.is_sold_out === true || ext.repurchase_cooldown_active === true) {
      return false;
    }
    if (
      prod.is_stock_managed === true &&
      prod.current_stock !== undefined &&
      prod.current_stock !== null &&
      Number(prod.current_stock) <= 0
    ) {
      return false;
    }
    if (!evaluateKioskProductSaleWindow(prod, nowDate).sellable) {
      return false;
    }
    return evaluateKioskGenderEligibility(prod, {
      isAuthenticated,
      memberGender: member?.gender,
    }).allowed;
  };

  const filtered = products.filter((prod) => {
    const rulesObj = parseProductJsonSafe(prod.access_rules);
    const allowedZones = rulesObj.allowed_zones;
    if (Array.isArray(allowedZones) && allowedZones.length > 0 && selectedLocker?.group_id) {
      const normalizedAllowed = allowedZones.map((z) => String(z).trim().toUpperCase());
      const lockerGroup = String(selectedLocker.group_id).trim().toUpperCase();
      if (!normalizedAllowed.includes(lockerGroup)) {
        return false;
      }
    }
    const memberGender = normalizeGenderCode(member?.gender);
    // Why(H-10): restricted_gender='ALL'(DB 기본값) 단락 평가로 prod.target_gender('F'/'M') 제한이 우회되는 것을 차단하고,
    // 판매기간 만료/미개시 상품은 ProductShop과 동일하게 목록에서 제외한다.
    // 성별 미등록·품절·재구매 쿨타임 상품은 단체 전용 폴백(isItemEligibleForFallback) 및 비활성 카드/Pre-VAN 안내를 위해 목록은 유지한다.
    const prodGender =
      normalizeGenderCode(rulesObj.restricted_gender) || normalizeGenderCode(prod.target_gender);
    if (memberGender && prodGender && memberGender !== prodGender) {
      return false;
    }
    if (!evaluateKioskProductSaleWindow(prod, nowDate).sellable) {
      return false;
    }
    const groupCheck = evaluateKioskTargetGroupEligibility(prod, {
      isAuthenticated,
      memberGroupId,
    });
    if (!groupCheck.allowed) {
      return false;
    }
    return true;
  });
  return applyKioskTargetGroupCatalogPolicy(filtered, {
    preferExclusiveProducts: Boolean(member?.group_prefer_exclusive_products),
    isItemEligibleForFallback: isLockerProductPurchasable,
  });
}

export function resolveLockerDisabledBadgeLabel(isGraceExceeded: boolean, isEn: boolean): string {
  if (isGraceExceeded) {
    return isEn ? 'Front Desk Only' : '카운터 문의';
  }
  return isEn ? 'Not Open Yet' : '연장 대기';
}

const getLockerKey = (locker: Locker): string => {
  const idPart = locker.locker_id;
  const noPart = locker.display_no || locker.locker_no;
  return idPart !== undefined && idPart !== null ? `ID:${idPart}:NO:${noPart}` : `NO:${noPart}`;
};

export const LockerExtend: React.FC<LockerExtendProps> = ({
  member,
  memberNo,
  memberName,
  discountRate,
  lang = 'KO',
  onLockerPaymentTriggered,
  onCancel,
  onReauthenticate
}) => {
  const isEn = lang === 'EN';
  const [myLockers, setMyLockers] = useState<Locker[]>([]);
  const [lockerProducts, setLockerProducts] = useState<Product[]>([]);
  const [selectedLockerKey, setSelectedLockerKey] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const isSubmittingRef = useRef(false);

  // Why(SF-H08): 백엔드/캐시에서 소수(0.1) 형태로 전달되는 등급 할인율을 백분율(10%)로 정규화해 결제 단말과 100% 일치시킨다.
  const rawDiscount = Number(discountRate ?? member?.discount_rate ?? 0);
  const effDiscountRate = Number.isFinite(rawDiscount)
    ? (rawDiscount > 0 && rawDiscount < 1 ? rawDiscount * 100 : rawDiscount)
    : 0;

  const loadLockerData = async (isCancelled?: () => boolean) => {
    setLoading(true);
    try {
      const effMemberNo = member?.member_no || memberNo;
      // 1. 내 라카 찾기 (회원번호로 조회)
      let foundLockers = await api.getMemberLockers(effMemberNo);
      if (isCancelled?.()) return;
      const memberLockerInfo = member?.locker_info;

      // 🛡️ [BUG-L02 FIX] 온라인 상태에서는 백엔드(/v1/kiosk/members/{member_no}/lockers)가 유예기간 경과 여부를 검증한 단일 진실 공급원(SSOT)이므로,
      // 오프라인 폴백 모드(!api.isOnline)일 때만 member.locker_info 캐시를 사용하고 상태값 및 알파뉴메릭 번호를 안전하게 보존한다.
      if ((!foundLockers || foundLockers.length === 0) && !api.isOnline && memberLockerInfo) {
        const rawStatus = String(memberLockerInfo.status || 'IN_USE').toUpperCase();
        const rawDisplayNo = String(memberLockerInfo.locker_no ?? memberLockerInfo.locker_id ?? '').trim();
        const numericDigits = rawDisplayNo.replace(/[^0-9]/g, '');
        const parsedId = Number(memberLockerInfo.locker_id || numericDigits || 0);
        if (rawDisplayNo && ['OCCUPIED', 'EXPIRED', 'IN_USE'].includes(rawStatus)) {
          foundLockers = [
            {
              locker_id: parsedId > 0 ? parsedId : undefined,
              locker_no: rawDisplayNo,
              display_no: rawDisplayNo,
              group_id: memberLockerInfo.group_id,
              zone_name: memberLockerInfo.zone_name,
              status: rawStatus === 'EXPIRED' ? 'EXPIRED' : 'OCCUPIED',
              member_no: effMemberNo,
              member_name: member?.member_name || memberName,
              end_dt: memberLockerInfo.end_dt || memberLockerInfo.expiry_date || '',
              overdue_days: typeof memberLockerInfo.overdue_days === 'number' ? memberLockerInfo.overdue_days : undefined,
              overdue_fee: typeof memberLockerInfo.overdue_fee === 'number' ? memberLockerInfo.overdue_fee : undefined,
              is_overdue: Boolean(memberLockerInfo.is_overdue || rawStatus === 'EXPIRED'),
              is_grace_exceeded: Boolean(memberLockerInfo.is_grace_exceeded),
            }
          ];
        } else {
          foundLockers = [];
        }
      }
      if (isCancelled?.()) return;
      setMyLockers(foundLockers);

      if (foundLockers.length > 0) {
        setSelectedLockerKey(getLockerKey(foundLockers[0]));
      } else {
        setSelectedLockerKey(null);
      }

      // 2. 라카 연장 전용 상품 목록 로드 (인증 회원 소속 단체 전용 상품 포함 + KIOSK 판매채널 검증)
      const allProds = await api.getProducts(effMemberNo);
      if (isCancelled?.()) return;
      const lockerProds = allProds.filter((p) => isKioskLockerExtensionProduct(p));
      setLockerProducts(lockerProds);

    } catch {
      if (isCancelled?.()) return;
      setErrorMsg(isEn ? 'Failed to load locker data.' : '라카 데이터를 불러오는 데 실패했습니다.');
    } finally {
      if (!isCancelled?.()) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    loadLockerData(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [memberNo, member]);

  const selectedLockerObj: Locker | undefined =
    myLockers.find(l => getLockerKey(l) === selectedLockerKey) || myLockers[0];

  // 🛡️ [BUG-L04 + W2 FIX] 선택된 라카의 구역(group_id)·회원 성별·대상단체/삭제단체 잠금에 맞지 않는 상품은 사전 필터링해 결제 후 망취소 방지
  const visibleLockerProducts = filterVisibleKioskLockerProducts(
    lockerProducts,
    selectedLockerObj,
    member,
    memberNo
  );

  const todayKstYmd = TimeMaster.getKstYmd(new Date());
  const todayDate = parseLocalYmd(todayKstYmd) || new Date();
  todayDate.setHours(0, 0, 0, 0);

  const selectedLockerParsedEnd = parseLocalYmd(selectedLockerObj?.end_dt);
  const selectedLockerDiffDays = selectedLockerParsedEnd
    ? Math.round((selectedLockerParsedEnd.getTime() - todayDate.getTime()) / 86400000)
    : null;

  const computeProjectedEndYmd = (
    locker: Locker | undefined,
    prod: Product | undefined,
    extendDays: number
  ): { currentYmd: string; nextYmd: string } =>
    computeProjectedLockerEndYmd(locker?.end_dt, prod, extendDays, todayDate);

  // 연장 실행 트리거 (한 번에 1개의 상품만 연장, 동기 Ref 가드로 연타 차단)
  const handleExtendClick = async (prod: Product) => {
    if (isSubmittingRef.current) return;
    setErrorMsg('');

    if (myLockers.length === 0) {
      setErrorMsg(
        isEn
          ? 'No active locker available for extension. Please contact the front desk.'
          : '연장할 수 있는 라카가 없습니다. 신규 대여는 데스크로 문의해주세요.'
      );
      return;
    }

    const selectedObj = selectedLockerObj;
    if (!selectedObj) {
      setErrorMsg(isEn ? 'Please select a locker to extend.' : '연장할 라카를 선택해주세요.');
      return;
    }

    if (selectedObj.is_grace_exceeded) {
      setErrorMsg(
        isEn
          ? 'This overdue locker has exceeded the self-renewal grace period. Please contact the front desk for settlement or extension.'
          : '유예기간이 경과한 미수(연체) 라카입니다. 안내 데스크(카운터)에서 연장 또는 반납 정산을 진행해 주세요.'
      );
      return;
    }

    // 🛡️ [W2 & H-10] 판매기간·성별·품절·쿨타임·대상단체 Pre-VAN 선차단 가드
    const extProd = prod as Product & {
      is_sold_out?: boolean | null;
      repurchase_cooldown_active?: boolean | null;
    };
    if (
      extProd.is_sold_out === true ||
      (prod.is_stock_managed === true &&
        prod.current_stock !== undefined &&
        prod.current_stock !== null &&
        Number(prod.current_stock) <= 0)
    ) {
      setErrorMsg(
        isEn
          ? 'This locker extension plan is currently sold out.'
          : '현재 품절된 라카 연장 상품입니다. 다른 상품을 선택해 주세요.'
      );
      return;
    }
    if (extProd.repurchase_cooldown_active === true) {
      setErrorMsg(
        isEn
          ? 'This plan is currently in repurchase cooldown.'
          : '재구매 보류시간 중인 상품입니다. 잠시 후 다시 이용해 주세요.'
      );
      return;
    }
    const saleWindowCheck = evaluateKioskProductSaleWindow(prod, TimeMaster.getSyncedDate());
    if (!saleWindowCheck.sellable) {
      setErrorMsg(
        saleWindowCheck.reason ||
          (isEn
            ? 'This locker extension plan is outside its sale period.'
            : '현재 판매 기간이 아니거나 만료된 라카 연장 상품입니다.')
      );
      return;
    }
    const genderEligibility = evaluateKioskGenderEligibility(prod, {
      isAuthenticated: Boolean(member?.member_no || memberNo),
      memberGender: member?.gender,
    });
    if (!genderEligibility.allowed) {
      setErrorMsg(
        genderEligibility.message ||
          (isEn
            ? 'This locker extension plan has gender restrictions.'
            : '성별 제한 조건에 맞지 않아 결제할 수 없는 라카 연장 상품입니다.')
      );
      return;
    }

    const groupEligibility = evaluateKioskTargetGroupEligibility(prod, {
      isAuthenticated: Boolean(member?.member_no || memberNo),
      memberGroupId: member?.group_id ?? null,
    });
    if (!groupEligibility.allowed) {
      setErrorMsg(
        groupEligibility.message ||
          (isEn
            ? 'This locker extension plan is restricted to an eligible member group.'
            : '해당 라카 연장 상품은 지정 단체 전용 상품으로 결제할 수 없습니다.')
      );
      return;
    }

    // 🛡️ [P1-3-B] 어드민 연장 가능 기간(renewal_available_days) 사전 가드
    const renewalEval = evaluateLockerRenewalWindow(prod, selectedLockerDiffDays, lang);
    if (!renewalEval.canRenewNow) {
      setErrorMsg(
        renewalEval.reasonMessage ||
          (isEn
            ? 'This locker is not yet within the renewal window.'
            : '아직 연장 가능한 기간이 아닙니다.')
      );
      return;
    }

    // 🛡️ [BUG-L01 FIX] 다중 라카 보유 시 member.locker_info(첫 번째 라카)가 아닌 사용자가 선택한 라카(selectedObj)를 최우선 참조
    const displayLockerNo = String(
      selectedObj.display_no ||
      selectedObj.locker_no ||
      selectedObj.locker_id ||
      ''
    ).trim();

    const numericDigits = displayLockerNo.replace(/[^0-9]/g, '');
    const targetLockerId =
      Number(selectedObj.locker_id) ||
      Number(selectedObj.locker_no) ||
      (numericDigits ? Number(numericDigits) : 0);

    if (!targetLockerId && !displayLockerNo) {
      setErrorMsg(isEn ? 'Please select a locker to extend.' : '연장할 라카를 선택해주세요.');
      return;
    }

    const resolvedExtendDays = resolveLockerExtendDays(prod);
    isSubmittingRef.current = true;
    try {
      await onLockerPaymentTriggered(targetLockerId, prod, resolvedExtendDays, displayLockerNo || String(targetLockerId));
    } finally {
      isSubmittingRef.current = false;
    }
  };

  return (
    <div 
      style={{
        width: '1000px',
        maxWidth: '100%',
        maxHeight: 'calc(var(--kiosk-vh, 100vh) - 160px)',
        overflowY: 'auto',
        boxSizing: 'border-box',
        margin: '0 auto',
        padding: '52px 56px',
        display: 'flex',
        flexDirection: 'column',
        gap: '32px',
        background: '#FFFFFF',
        borderRadius: '32px',
        boxShadow: '0 24px 48px rgba(15, 36, 29, 0.10)',
        border: '1px solid var(--kiosk-border, #DDD8CA)',
        fontFamily: '"Pretendard", -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif'
      }}
    >
      {/* 헤더 영역 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '18px' }}>
          <div style={{ 
            background: 'var(--kiosk-primary, #143B2E)', 
            borderRadius: '50%', 
            width: '60px', height: '60px', 
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: '0 4px 14px rgba(15, 36, 29, 0.25)'
          }}>
            <KeyRound size={30} color="var(--kiosk-accent-hi, #DFC086)" strokeWidth={2.5} />
          </div>
          <div>
            <h2 style={{ fontSize: '36px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.5px' }}>
              {isEn ? 'Locker Extension' : '개인 사물함 연장'}
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px', flexWrap: 'wrap' }}>
              <p style={{ fontSize: '21px', color: '#4b5563', margin: 0, fontWeight: 600 }}>
                <strong style={{ color: '#111827' }}>{maskDisplayName(memberName)}</strong> {isEn ? '— Active Lockers' : '님의 이용 중인 라카'}
              </p>
              {onReauthenticate && (
                <button
                  type="button"
                  data-testid="locker-reauthenticate-btn"
                  onClick={onReauthenticate}
                  style={{
                    height: '38px',
                    padding: '0 14px',
                    borderRadius: '999px',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    color: 'var(--kiosk-ink-mid, #2E3A35)',
                    fontSize: '14px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {isEn ? 'Switch Member' : '다른 회원으로 변경'}
                </button>
              )}
            </div>
          </div>
        </div>

        <button 
          onClick={onCancel}
          style={{
            background: 'var(--kiosk-canvas, #F5F3EC)',
            border: 'none',
            color: 'var(--kiosk-ink, #0F241D)',
            padding: '14px 28px',
            borderRadius: '20px',
            cursor: 'pointer',
            fontSize: '17px',
            fontWeight: 700,
            transition: 'all 0.2s ease',
            boxShadow: '0 2px 8px rgba(0,0,0,0.04)'
          }}
          onMouseOver={(e) => e.currentTarget.style.background = '#e8e8ed'}
          onMouseOut={(e) => e.currentTarget.style.background = 'var(--kiosk-canvas, #F5F3EC)'}
        >
          {isEn ? 'Go Back' : '이전으로 돌아가기'}
        </button>
      </div>

      {/* 안내 메시지 */}
      <div style={{ 
        background: 'var(--kiosk-mint-wash, #F0F7F3)', 
        padding: '24px 28px', 
        borderRadius: '18px', 
        border: '1px solid #C5E0D2',
        display: 'flex',
        alignItems: 'center',
        gap: '16px'
      }}>
        <div style={{ width: '5px', height: '100%', minHeight: '40px', background: 'var(--kiosk-primary, #143B2E)', borderRadius: '3px' }}></div>
        <p style={{ fontSize: '20px', color: 'var(--kiosk-ink, #0F241D)', margin: 0, lineHeight: 1.6, fontWeight: 600 }}>
          {isEn ? (
            <>
              <strong style={{ color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800 }}>Notice: </strong>Only <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>period extensions</strong> for currently assigned lockers are available at the kiosk. <br/>
              <span style={{ color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700 }}>(For new locker assignments or relocation, please visit the <strong style={{ color: 'var(--kiosk-primary, #143B2E)', textDecoration: 'underline' }}>front desk</strong>.)</span>
            </>
          ) : (
            <>
              <strong style={{ color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800 }}>안내: </strong>키오스크에서는 기존 이용 중인 라카의 <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>기간 연장</strong>만 가능합니다. <br/>
              <span style={{ color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700 }}>(신규 라카 배정 및 자리 이동은 <strong style={{ color: 'var(--kiosk-primary, #143B2E)', textDecoration: 'underline' }}>안내 데스크</strong>를 이용해 주세요.)</span>
            </>
          )}
        </p>
      </div>

      {/* 에러 */}
      {errorMsg && (
        <div style={{ background: '#fff0f0', padding: '16px 20px', borderRadius: '16px', display: 'flex', alignItems: 'center', gap: '12px', border: '1px solid #ffc2c2' }}>
          <ShieldAlert size={22} color="#ff3b30" />
          <span style={{ fontSize: '16px', fontWeight: 600, color: '#ff3b30' }}>{errorMsg}</span>
        </div>
      )}

      {/* 로딩 및 메인 콘텐츠 */}
      {loading ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '360px', fontSize: '19px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600 }}>
          {isEn ? 'Loading locker information...' : '라카 정보를 불러오는 중입니다...'}
        </div>
      ) : myLockers.length === 0 ? (
        /* 🛡️ 라카 미보유 회원 전용 Full-Width Empty State 안내 뷰 */
        <div style={{
          padding: '64px 40px',
          borderRadius: '24px',
          background: 'var(--kiosk-surface-soft, #FAF8F2)',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          gap: '24px'
        }}>
          <div style={{
            width: '96px',
            height: '96px',
            borderRadius: '50%',
            background: 'rgba(255, 159, 10, 0.12)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: '2px solid rgba(255, 159, 10, 0.25)',
            boxShadow: '0 8px 24px rgba(255, 159, 10, 0.15)'
          }}>
            <KeyRound size={48} color="#ea580c" strokeWidth={2.4} />
          </div>

          <div>
            <h3 style={{ fontSize: '32px', fontWeight: 900, color: '#111827', margin: '0 0 16px 0', letterSpacing: '-0.5px' }}>
              {isEn ? 'No Active Lockers Assigned' : '현재 이용 중인 개인 라카가 없습니다'}
            </h3>
            <p style={{ fontSize: '23px', color: '#1f2937', lineHeight: 1.75, margin: 0, fontWeight: 600, maxWidth: '720px' }}>
              {isEn ? (
                <>
                  <strong style={{ color: '#111827', fontWeight: 800 }}>{maskDisplayName(memberName, 'Member')}</strong> does not have an active locker at this store.<br/>
                  The kiosk only supports <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>period extensions</strong> for currently assigned lockers.<br/>
                  To register a new locker or select a spot, please visit the <strong style={{ color: '#ea580c', textDecoration: 'underline' }}>front desk</strong>.
                </>
              ) : (
                <>
                  <strong style={{ color: '#111827', fontWeight: 800 }}>{maskDisplayName(memberName)}</strong> 회원님은 현재 매장에 등록된 개인 라카가 없습니다.<br/>
                  무인 키오스크에서는 기존 이용 중인 라카의 <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>기간 연장만</strong> 지원하오니,<br/>
                  신규 라카 배정 및 위치 선택은 <strong style={{ color: '#ea580c', textDecoration: 'underline' }}>안내 데스크(카운터)</strong>를 이용해 주시기 바랍니다.
                </>
              )}
            </p>
          </div>

          <div style={{ marginTop: '12px' }}>
            <button
              onClick={onCancel}
              style={{
                background: 'var(--kiosk-primary, #143B2E)',
                color: 'var(--kiosk-surface-soft, #FAF8F2)',
                border: 'none',
                padding: '20px 48px',
                borderRadius: '999px',
                fontSize: '22px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '12px',
                boxShadow: '0 8px 24px rgba(15, 36, 29, 0.22)',
                transition: 'all 0.2s ease'
              }}
              onMouseOver={(e) => e.currentTarget.style.transform = 'translateY(-2px)'}
              onMouseOut={(e) => e.currentTarget.style.transform = 'none'}
            >
              <Compass size={22} />
              <span>{isEn ? 'Return to Main Dashboard' : '메인 화면으로 돌아가기'}</span>
            </button>
          </div>
        </div>
      ) : (
        /* 라카 보유 회원용 2열 Bento Grid */
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.25fr)', gap: '24px' }}>
          
          {/* 좌측: 사물함 현황 */}
          <div style={{ 
            padding: '32px', 
            borderRadius: '24px', 
            background: 'var(--kiosk-surface-soft, #FAF8F2)',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.02)',
            display: 'flex',
            flexDirection: 'column',
            minHeight: '440px'
          }}>
            <h4 style={{ fontSize: '22px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: '0 0 24px 0', letterSpacing: '-0.3px' }}>
              {isEn ? 'My Lockers' : '이용 중인 라카'}
            </h4>
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {myLockers.map(locker => {
                const lockerKey = getLockerKey(locker);
                const isSelected = selectedLockerKey === lockerKey;
                const parsedEnd = parseLocalYmd(locker.end_dt);
                const diffDays = parsedEnd
                  ? Math.round((parsedEnd.getTime() - todayDate.getTime()) / 86400000)
                  : null;
                const isExpired = locker.status === 'EXPIRED' || (diffDays !== null && diffDays < 0);
                const formattedEndDt = formatYmdDisplay(locker.end_dt);
                const badgeLabel = String(locker.display_no || locker.locker_no);
                const zoneLabel = locker.zone_name || locker.group_id;

                return (
                  <div 
                    key={lockerKey}
                    data-testid={`locker-item-${badgeLabel}`}
                    onClick={() => {
                      setSelectedLockerKey(lockerKey);
                      setErrorMsg('');
                    }}
                    style={{
                      padding: '22px 24px',
                      borderRadius: '22px',
                      background: '#ffffff',
                      border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border, #DDD8CA)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      boxShadow: isSelected ? '0 8px 24px rgba(0, 113, 227, 0.16)' : '0 2px 8px rgba(0,0,0,0.04)',
                      transition: 'all 0.25s cubic-bezier(0.2, 0.8, 0.2, 1)',
                      transform: isSelected ? 'translateY(-2px)' : 'none'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '18px' }}>
                      <div style={{
                        minWidth: '74px',
                        height: '74px',
                        padding: '0 12px',
                        borderRadius: '20px',
                        background: isSelected ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-canvas, #F5F3EC)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: badgeLabel.length > 3 ? '22px' : '34px',
                        fontWeight: 900,
                        letterSpacing: '-1px',
                        color: isSelected ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
                        transition: 'all 0.2s ease',
                        boxShadow: isSelected ? '0 6px 16px rgba(0, 113, 227, 0.3)' : 'none'
                      }}>
                        {badgeLabel}
                      </div>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '17px', color: '#4b5563', fontWeight: 700, whiteSpace: 'nowrap' }}>
                            {isEn ? 'Expires' : '만료일'}
                          </span>
                          {zoneLabel && (
                            <span style={{
                              fontSize: '15px',
                              fontWeight: 700,
                              color: 'var(--kiosk-primary, #143B2E)',
                              background: 'rgba(0, 113, 227, 0.08)',
                              padding: '3px 10px',
                              borderRadius: '6px',
                              whiteSpace: 'nowrap',
                            }}>
                              {zoneLabel}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '21px', fontWeight: 900, color: isExpired ? '#ff3b30' : 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{formattedEndDt}</span>
                          {isExpired ? (
                            <span style={{ fontSize: '15px', padding: '4px 10px', background: '#fff0f0', color: '#ff3b30', borderRadius: '6px', fontWeight: 800 }}>
                              {(() => {
                                const od = typeof locker.overdue_days === 'number' && locker.overdue_days > 0
                                  ? locker.overdue_days
                                  : (diffDays !== null && diffDays < 0 ? Math.abs(diffDays) : 0);
                                if (isEn) {
                                  return od > 0 ? `Overdue +${od}d` : 'Overdue';
                                }
                                return od > 0 ? `미수(연체중) +${od}일` : '미수(연체중)';
                              })()}
                            </span>
                          ) : diffDays !== null ? (
                            <span style={{
                              fontSize: '15px',
                              padding: '4px 10px',
                              background: diffDays <= 7 ? '#fff7ed' : 'var(--kiosk-mint-wash, #F0F7F3)',
                              color: diffDays <= 7 ? '#ea580c' : '#16a34a',
                              borderRadius: '6px',
                              fontWeight: 700
                            }}>
                              {diffDays === 0 ? (isEn ? 'D-Day' : '오늘 만료') : `D-${diffDays}`}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    {isSelected ? (
                      <div style={{ background: 'var(--kiosk-primary, #143B2E)', borderRadius: '50%', padding: '6px' }}>
                         <Check size={20} color="#ffffff" strokeWidth={3} />
                      </div>
                    ) : (
                      <div style={{ width: '30px', height: '30px', borderRadius: '50%', border: '2px solid var(--kiosk-border, #DDD8CA)' }}></div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 우측: 연장 상품 매대 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', minWidth: 0 }}>
            <h4 style={{ fontSize: '22px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.3px' }}>
              {isEn ? 'Select Extension Plan' : '연장 상품 선택'}
            </h4>

            {selectedLockerObj?.is_grace_exceeded && (
              <div
                data-testid="locker-grace-exceeded-banner"
                style={{
                  padding: '18px 20px',
                  borderRadius: '18px',
                  background: '#fff1f2',
                  border: '2px solid #fda4af',
                  color: '#9f1239',
                  fontSize: '16px',
                  fontWeight: 700,
                  lineHeight: 1.5,
                }}
              >
                {isEn
                  ? '⚠️ This locker is overdue beyond the self-renewal grace period. Please visit the front desk to extend or settle.'
                  : '⚠️ 유예기간이 경과한 미수(연체) 라카입니다. 수동 반납 전까지 계속 점유 중이며, 안내 데스크(카운터)에서 연장 또는 반납 정산을 진행해 주세요.'}
              </div>
            )}
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
              {visibleLockerProducts.length > 0 ? visibleLockerProducts.map(prod => {
                const renewalWindow = evaluateLockerRenewalWindow(prod, selectedLockerDiffDays, lang);
                const extProd = prod as Product & {
                  is_sold_out?: boolean | null;
                  repurchase_cooldown_active?: boolean | null;
                };
                const isSoldOut =
                  extProd.is_sold_out === true ||
                  (prod.is_stock_managed === true &&
                    prod.current_stock !== undefined &&
                    prod.current_stock !== null &&
                    Number(prod.current_stock) <= 0);
                const isCooldownActive = extProd.repurchase_cooldown_active === true;
                const genderEligibility = evaluateKioskGenderEligibility(prod, {
                  isAuthenticated: Boolean(member?.member_no || memberNo),
                  memberGender: member?.gender,
                });
                const saleWindow = evaluateKioskProductSaleWindow(prod, TimeMaster.getSyncedDate());
                const canExtend =
                  myLockers.length > 0 &&
                  renewalWindow.canRenewNow &&
                  !selectedLockerObj?.is_grace_exceeded &&
                  !isSoldOut &&
                  !isCooldownActive &&
                  genderEligibility.allowed &&
                  saleWindow.sellable;
                const disabledBadgeLabel = selectedLockerObj?.is_grace_exceeded
                  ? resolveLockerDisabledBadgeLabel(true, isEn)
                  : isSoldOut
                    ? (isEn ? 'Sold Out' : '품절')
                    : isCooldownActive
                      ? (isEn ? 'Cooldown' : '재구매 대기')
                      : !genderEligibility.allowed
                        ? (isEn ? 'Gender Restricted' : '성별 제한')
                        : !saleWindow.sellable
                          ? (isEn ? 'Sale Closed' : '판매 종료')
                          : resolveLockerDisabledBadgeLabel(false, isEn);
                const extendDays = resolveLockerExtendDays(prod);
                const stdPrice = Number(prod.standard_price ?? 0);
                const safeStdPrice = Number.isFinite(stdPrice) ? stdPrice : 0;
                const salePrice = Number(prod.sale_price ?? 0);
                const effectivePrice =
                  Number.isFinite(salePrice) && salePrice > 0
                    ? salePrice
                    : safeStdPrice;
                const isTargetGroupExclusive = isKioskTargetGroupExclusiveProduct(prod);
                const targetGroupBadge = formatKioskTargetGroupBadge(prod);
                const prodDiscountRate = isTargetGroupExclusive ? 0 : effDiscountRate;
                const finalPrice =
                  prodDiscountRate > 0
                    ? Math.max(0, effectivePrice - Math.round(effectivePrice * (prodDiscountRate / 100)))
                    : effectivePrice;
                const hasSaleDiscount = safeStdPrice > finalPrice;
                const projected = myLockers.length > 0 ? computeProjectedEndYmd(selectedLockerObj, prod, extendDays) : null;
                
                return (
                  <div
                    key={prod.prod_cd}
                    data-testid="locker-prod-card"
                    data-disabled={canExtend ? 'false' : 'true'}
                    className={`locker-product-card${canExtend ? ' shop-tactile-card' : ''}`}
                    onClick={() => handleExtendClick(prod)}
                    style={{
                      padding: '22px 24px',
                      borderRadius: '24px',
                      background: '#ffffff',
                      border: canExtend ? '1px solid #dbeafe' : '1px solid var(--kiosk-border, #DDD8CA)',
                      cursor: canExtend ? 'pointer' : 'not-allowed',
                      opacity: canExtend ? 1 : 0.65,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '14px',
                      boxShadow: canExtend ? '0 8px 22px rgba(0, 113, 227, 0.08)' : '0 4px 16px rgba(0,0,0,0.03)',
                      transition: 'all 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)',
                      boxSizing: 'border-box',
                      maxWidth: '100%',
                    }}
                    onMouseOver={(e) => {
                      if (canExtend) {
                        e.currentTarget.style.transform = 'translateY(-2px)';
                        e.currentTarget.style.boxShadow = '0 12px 24px rgba(0,113,227,0.14)';
                        e.currentTarget.style.borderColor = 'var(--kiosk-primary, #143B2E)';
                      }
                    }}
                    onMouseOut={(e) => {
                      if (canExtend) {
                        e.currentTarget.style.transform = 'translateY(0)';
                        e.currentTarget.style.boxShadow = '0 8px 22px rgba(0, 113, 227, 0.08)';
                        e.currentTarget.style.borderColor = '#dbeafe';
                      }
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
                      <div style={{ background: canExtend ? '#F0F5F7' : 'var(--kiosk-canvas, #F5F3EC)', padding: '12px', borderRadius: '16px', flexShrink: 0 }}>
                        <CalendarRange size={28} color={canExtend ? 'var(--kiosk-primary, #143B2E)' : '#9ca3af'} strokeWidth={2} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                          <h4 style={{ fontSize: '22px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0, wordBreak: 'keep-all' }}>
                            {prod.display_nm || parseProductJsonSafe(prod.meta_data).display_nm || parseProductJsonSafe(prod.meta_data).short_nm || prod.prod_nm}
                          </h4>
                          {targetGroupBadge && (
                            <span
                              data-testid="locker-target-group-badge"
                              style={{
                                fontSize: '13px',
                                fontWeight: 900,
                                padding: '2px 10px',
                                borderRadius: '999px',
                                background: '#eef2ff',
                                color: '#4338ca',
                                border: '1px solid #c7d2fe',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {targetGroupBadge}
                            </span>
                          )}
                        </div>
                        <p style={{ fontSize: '17px', color: '#4b5563', margin: 0, fontWeight: 600 }}>
                          {isEn
                            ? `Extend ${extendDays} days${prodDiscountRate > 0 ? ` (${prodDiscountRate}% grade discount)` : ''}`
                            : `사물함 ${extendDays}일 연장${prodDiscountRate > 0 ? ` (${prodDiscountRate}% 등급할인 적용)` : ''}`}
                        </p>
                        {renewalWindow.badgeText ? (
                          <p
                            data-testid="locker-renewal-window-badge"
                            style={{
                              fontSize: '15px',
                              color: '#ea580c',
                              background: '#fff7ed',
                              border: '1px solid #fed7aa',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '4px 10px',
                              borderRadius: '8px',
                              margin: '8px 0 0 0',
                              fontWeight: 800,
                            }}
                          >
                            <Clock size={14} />
                            <span>{renewalWindow.badgeText}</span>
                          </p>
                        ) : projected ? (
                          <p style={{ fontSize: '15px', color: 'var(--kiosk-primary, #143B2E)', margin: '6px 0 0 0', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                            {isEn ? 'New Expiry: ' : '연장 후 만료예정일: '}
                            <span style={{ whiteSpace: 'nowrap' }}>{projected.currentYmd} → {projected.nextYmd}</span>
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '10px', flexShrink: 0 }}>
                      {hasSaleDiscount && (
                        <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-muted, #6A7570)', textDecoration: 'line-through', fontWeight: 600 }}>
                          {safeStdPrice.toLocaleString()}{isEn ? ' KRW' : '원'}
                        </span>
                      )}
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '2px' }}>
                        <span style={{ fontSize: '36px', fontWeight: 900, color: hasSaleDiscount ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)', letterSpacing: '-1.5px', fontVariantNumeric: 'tabular-nums' }}>
                          {finalPrice.toLocaleString()}
                        </span>
                        <span style={{ fontSize: '20px', fontWeight: 700, color: 'var(--kiosk-ink-muted, #6A7570)', marginLeft: '3px' }}>
                          {isEn ? 'KRW' : '원'}
                        </span>
                      </div>
                      {canExtend ? (
                        <span className="decision-tactile-btn decision-btn-blue locker-tactile-cta">
                          <span style={{ position: 'relative', zIndex: 2 }}>
                            {isEn ? 'Extend & Pay' : '연장 결제'}
                          </span>
                          <ArrowRight size={17} strokeWidth={2.6} className="decision-btn-arrow" style={{ position: 'relative', zIndex: 2 }} />
                        </span>
                      ) : (
                        <span
                          style={{
                            height: '40px',
                            padding: '0 16px',
                            borderRadius: '999px',
                            background: 'var(--kiosk-recessed, #EAE6DA)',
                            color: 'var(--kiosk-ink-sub, #5A6862)',
                            fontSize: '14px',
                            fontWeight: 800,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {disabledBadgeLabel}
                        </span>
                      )}
                    </div>
                  </div>
                );
              }) : (
                <div style={{
                  padding: '48px 24px',
                  borderRadius: '24px',
                  background: 'var(--kiosk-surface-soft, #FAF8F2)',
                  border: '1px dashed var(--kiosk-border-strong, #CCC6B6)',
                  textAlign: 'center',
                  color: 'var(--kiosk-ink-muted, #6A7570)',
                  fontSize: '17px',
                  fontWeight: 600
                }}>
                  {isEn
                    ? 'No locker extension plans are currently available. Please contact the front desk.'
                    : '현재 등록된 라카 연장 상품이 없습니다. 안내 데스크로 문의해 주세요.'}
                </div>
              )}
            </div>

          </div>

        </div>
      )}
    </div>
  );
};
