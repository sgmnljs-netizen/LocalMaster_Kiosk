import React from 'react';
import { Check, X, AlertTriangle, CreditCard, ShieldAlert, ArrowRight } from 'lucide-react';
import { Member, MemberAsset, Bay, isPeriodMembershipAsset } from '../services/api';
import { useKioskSettings } from '../stores/kioskSettings';
import { TimeMaster, type KioskBreakTimeSlot } from '../utils/timeMaster';
import { maskDisplayName } from '../utils/masking';
import { formatKioskCoupleBadge } from '../utils/couplePassBadge';
import { parseNullableFloorNumber, type BayNumberOrder } from '../utils/floorUtils';
import { normalizeYmdDigits } from '../utils/kioskPurchaseEligibility';
import { KioskTimeRangeDisplay } from './common/KioskTimeDisplay';

const DEFAULT_SESSION_MIN = 60;

const COUNT_BASED_LOGIC_TYPES = new Set([
  'COUNT',
  'COUPON',
  'TICKET',
  'DAILY',
  'ONE_DAY',
  'ONEDAY',
  'SINGLE',
  'PASS',
]);

const PERIOD_BASED_LOGIC_TYPES = new Set([
  'PERIOD',
  'MEMBERSHIP',
  'MEMBERSHIP_PERIOD',
]);

function isLessonAsset(asset: MemberAsset): boolean {
  const logicType = String(asset.logic_type || '').trim().toUpperCase();
  const passType = String(asset.pass_type || '').trim().toUpperCase();
  return logicType === 'LESSON' || passType === 'LESSON';
}

function isTimeBasedAsset(asset: MemberAsset): boolean {
  const logicType = String(asset.logic_type || '').trim().toUpperCase();
  const passType = String(asset.pass_type || '').trim().toUpperCase();
  return logicType === 'TIME' || passType === 'TIME';
}

function isCountBasedAsset(asset: MemberAsset): boolean {
  if (isTimeBasedAsset(asset) || isLessonAsset(asset)) return false;
  const logicType = String(asset.logic_type || 'PERIOD').trim().toUpperCase();
  const passType = String(asset.pass_type || '').trim().toUpperCase();
  if (COUNT_BASED_LOGIC_TYPES.has(logicType) || COUNT_BASED_LOGIC_TYPES.has(passType)) {
    return true;
  }
  return !PERIOD_BASED_LOGIC_TYPES.has(logicType) && (asset.total_count ?? 0) > 0;
}

function isExhaustedCountOrTimeAsset(asset: MemberAsset): boolean {
  if (isTimeBasedAsset(asset)) {
    const remMin = asset.remain_min ?? asset.remain_cnt ?? asset.rem_count ?? 0;
    return remMin <= 0;
  }
  if (isCountBasedAsset(asset)) {
    const cnt = asset.remain_cnt ?? asset.rem_count ?? 0;
    return cnt <= 0;
  }
  return false;
}

export interface AssetSelectModalProps {
  authMember: Member;
  selectedBayNo: number | null;
  bays: Bay[];
  lang?: 'KO' | 'EN';
  bayNumberOrder?: BayNumberOrder;
  selectedZoneIds?: Array<string | number>;
  selectedAssetId: number | null;
  prepareMin?: number;
  storeCloseTime?: string | null;
  storeOpenTime?: string | null;
  isStore24h?: boolean;
  storeBreakTimes?: KioskBreakTimeSlot[] | null;
  now?: Date;
  onSelectAsset: (memberItemId: number) => void;
  onConfirm: (memberItemId: number) => void;
  onCancel: () => void;
  onSwitchToDaily: () => void;
  onChangeBay: () => void;
  onReauthenticate?: () => void;
}

export function evaluateAssetFloorMismatchReason(
  asset: MemberAsset,
  rawFloor?: number | string | null
): string | null {
  const targetFloorNo = parseNullableFloorNumber(rawFloor);
  if (targetFloorNo === null || !Array.isArray(asset.allowed_floors) || asset.allowed_floors.length === 0) {
    return null;
  }
  const allowedFloorNums = asset.allowed_floors
    .map((f) => parseNullableFloorNumber(f))
    .filter((n): n is number => n !== null);
  if (allowedFloorNums.length > 0 && !allowedFloorNums.includes(targetFloorNo)) {
    const formattedFloors = allowedFloorNums.map((f) => (f < 0 ? `B${Math.abs(f)}` : String(f)));
    return `${formattedFloors.join('·')}층 전용 이용권입니다.`;
  }
  return null;
}

export function isZoneCompatibleWithAllowedCategories(
  targetZoneCode?: string | null,
  allowedCategories?: string[] | null
): boolean {
  if (!allowedCategories || allowedCategories.length === 0) return true;
  const allowedSet = new Set(
    allowedCategories
      .map((c) => String(c || '').trim().toUpperCase())
      .filter(Boolean)
  );
  if (allowedSet.size === 0 || allowedSet.has('ALL')) return true;
  const normTarget = String(targetZoneCode || 'BAY').trim().toUpperCase() || 'BAY';
  if (allowedSet.has(normTarget)) return true;
  if (
    (normTarget === 'BAY' || normTarget === 'BAT') &&
    (allowedSet.has('BAY') || allowedSet.has('BAT'))
  ) {
    return true;
  }
  return false;
}

const KIOSK_NON_ASSIGNABLE_STATUSES = new Set([
  'PAUSED',
  'HOLD',
  'SUSPENDED',
  'EXPIRED',
  'CANCEL',
  'CANCELED',
  'CANCELLED',
  'CNL',
  'REFUND',
  'REFUNDED',
  'CONVERTED',
  'REVOKED',
  'EXHAUSTED',
  'INACTIVE',
  'STOP',
  'CLOSED',
]);

export function isNonAssignableKioskAssetStatus(
  asset: Pick<MemberAsset, 'status' | 'status_cd'> | null | undefined
): boolean {
  const statusUpper = String(asset?.status || asset?.status_cd || '')
    .trim()
    .toUpperCase();
  return Boolean(statusUpper && KIOSK_NON_ASSIGNABLE_STATUSES.has(statusUpper));
}

/**
 * [SSOT] 선택한 타석 및 인증 채널(QR 쿠폰 전용 모드 포함) 기준 유효 배정 가능 이용권 필터링
 * - AssetSelectModal, KioskApp, MemberAuth(본인 확인 프리뷰)에서 100% 동일 규약 공유
 */
export function filterValidAssignableAssets(
  authMember: Pick<Member, 'assets' | 'auth_channel'> | null | undefined,
  currentBayObj?: Partial<Pick<Bay, 'zone_code' | 'floor_no' | 'floor'>> | null,
  options?: { qrCouponOnlyMode?: boolean; todayDigits?: string }
): MemberAsset[] {
  if (!authMember || !Array.isArray(authMember.assets)) return [];
  const isQrCouponOnly =
    authMember.auth_channel === 'QR' && options?.qrCouponOnlyMode !== false;
  const targetZoneCode = currentBayObj?.zone_code?.toUpperCase() || 'BAY';
  const rawFloor = currentBayObj?.floor_no ?? currentBayObj?.floor;
  const todayDigits =
    options?.todayDigits ??
    normalizeYmdDigits(TimeMaster.getKstYmd(TimeMaster.getSyncedDate()));

  return authMember.assets.filter((asset) => {
    if (isQrCouponOnly && isPeriodMembershipAsset(asset)) return false;
    if (asset.is_assignable === false) return false;
    if (isNonAssignableKioskAssetStatus(asset)) return false;
    // 프로 레슨 이용권(LESSON)은 키오스크 무인 연습타석 셀프 배정 목록에서 제외하여 오차감 방지
    if (isLessonAsset(asset)) return false;
    const startDigits = normalizeYmdDigits(asset.start_date);
    if (todayDigits && startDigits && startDigits > todayDigits) return false;
    // 횟수권·일일권(DAILY/TICKET/COUNT/COUPON 등) 및 시간권(TIME) 잔여 0 이하 소진분 제외 (MemberAssetService 1:1 정합)
    if (isExhaustedCountOrTimeAsset(asset)) return false;
    if (asset.remain_days !== undefined && asset.remain_days !== null && asset.remain_days < 0) {
      return false;
    }
    if (evaluateAssetFloorMismatchReason(asset, rawFloor) !== null) return false;
    return isZoneCompatibleWithAllowedCategories(targetZoneCode, asset.allowed_categories);
  });
}

/**
 * [SSOT] 보유 이용권 진입 초기 선택값 규칙 (안 A 단일 이용권 1-Tap 확정 + 단축/0분 안전 차단)
 * - 유효 이용권이 정확히 1건이고, 타석 가용시간이 0분 이하이거나 다음 예약/영업 마감으로 단축되지 않을 때만 자동 선선택한다.
 * - 다수 보유(2건 이상)·0건·단축 배정·배리어프리 모드(autoSelectSingleAsset=false)는 null(미선택)로 시작해 의도적 확인을 유도한다.
 */
export function resolveDefaultSelectedAssetId(
  authMember: Pick<Member, 'assets' | 'auth_channel'> | null | undefined,
  currentBayObj?: Partial<Bay> | null,
  options?: {
    qrCouponOnlyMode?: boolean;
    todayDigits?: string;
    autoSelectSingleAsset?: boolean;
    prepareMin?: number;
    storeCloseTime?: string | null;
    storeOpenTime?: string | null;
    isStore24h?: boolean;
    storeBreakTimes?: KioskBreakTimeSlot[] | null;
    now?: Date;
  }
): number | null {
  if (options?.autoSelectSingleAsset === false) return null;
  const validAssets = filterValidAssignableAssets(authMember, currentBayObj, options);
  if (validAssets.length !== 1) return null;

  const onlyAsset = validAssets[0];
  const rawIdStr = String(onlyAsset.member_item_id ?? '').trim();
  if (!/^\d+$/.test(rawIdStr)) return null;
  const parsedId = Number(rawIdStr);
  if (!Number.isSafeInteger(parsedId) || parsedId <= 0) return null;

  const bayMaxMin = currentBayObj?.max_assignable_min;
  if (typeof bayMaxMin === 'number' && Number.isFinite(bayMaxMin)) {
    if (bayMaxMin <= 0) return null;
    const assetDurationMin = onlyAsset.duration_min ?? DEFAULT_SESSION_MIN;
    if (assetDurationMin > bayMaxMin) return null;
  }

  if (currentBayObj && (options?.storeCloseTime || options?.isStore24h !== undefined)) {
    const assetDurationMin = onlyAsset.duration_min ?? DEFAULT_SESSION_MIN;
    const preview = TimeMaster.buildBayAllocationPreview({
      bay: currentBayObj as Bay,
      durationMin: assetDurationMin,
      prepareMin: options?.prepareMin,
      storeCloseTime: options?.storeCloseTime,
      storeOpenTime: options?.storeOpenTime,
      isStore24h: options?.isStore24h,
      storeBreakTimes: options?.storeBreakTimes,
      now: options?.now,
    });
    if (preview.isTruncated) return null;
  }

  return parsedId;
}

export const AssetSelectModal: React.FC<AssetSelectModalProps> = ({
  authMember,
  selectedBayNo,
  bays,
  lang = 'KO',
  bayNumberOrder,
  selectedZoneIds,
  selectedAssetId,
  prepareMin,
  storeCloseTime,
  storeOpenTime,
  isStore24h,
  storeBreakTimes,
  now,
  onSelectAsset,
  onConfirm,
  onCancel,
  onSwitchToDaily,
  onChangeBay,
  onReauthenticate
}) => {
  const { settings } = useKioskSettings();
  const isQrCouponOnly = authMember.auth_channel === 'QR' && settings.qrCouponOnlyMode !== false;
  const currentBayObj = bays.find(b => b.bay_no === selectedBayNo);
  const rawFloor = currentBayObj?.floor_no ?? currentBayObj?.floor;
  const bayMaxMin = currentBayObj?.max_assignable_min;
  const nextResStartStr = TimeMaster.formatDisplayTime(
    currentBayObj?.next_limit_res_start_time,
    lang,
    '예정'
  );

  const refNow = now ?? TimeMaster.getSyncedDate();
  const todayDigits = normalizeYmdDigits(TimeMaster.getKstYmd(refNow));

  const getFloorMismatchReason = (asset: MemberAsset): string | null =>
    evaluateAssetFloorMismatchReason(asset, rawFloor);

  // 1. 유효 배정 가능 이용권 필터링 (SSOT logic_type / access_rules / 미래 개시일 / QR 쿠폰 전용 이중 방어)
  const validAssets = filterValidAssignableAssets(authMember, currentBayObj, {
    qrCouponOnlyMode: settings.qrCouponOnlyMode,
    todayDigits,
  });

  // 배정 불가(제약 위반 및 층 불일치) 이용권 목록 (레슨권 LESSON, 종결/비배정 상태, 기소진 0회 일일/횟수권, QR 쿠폰 전용 모드 시 개인 정기권 제외)
  const disabledAssets = (authMember.assets || []).flatMap(asset => {
    if (isLessonAsset(asset)) {
      return [];
    }
    if (isQrCouponOnly && isPeriodMembershipAsset(asset)) {
      return [];
    }
    if (isNonAssignableKioskAssetStatus(asset)) {
      const stU = String(asset.status || asset.status_cd || '').trim().toUpperCase();
      // 휴회/일시정지(PAUSED/HOLD/SUSPENDED)만 사유가 있을 때 안내 카드로 표시하고,
      // 전환완료(CONVERTED)·환불·취소·만료·소진 등 종결 자산은 키오스크 선택 목록에서 완전 제외한다.
      if (
        (stU === 'PAUSED' || stU === 'HOLD' || stU === 'SUSPENDED') &&
        asset.is_assignable === false &&
        Boolean(asset.unassignable_reason)
      ) {
        return [asset];
      }
      return [];
    }
    if (asset.is_assignable === false && Boolean(asset.unassignable_reason)) {
      return [asset];
    }
    if (isExhaustedCountOrTimeAsset(asset)) {
      return [];
    }
    const floorReason = getFloorMismatchReason(asset);
    if (floorReason) {
      return [{ ...asset, unassignable_reason: floorReason }];
    }
    return [];
  });

  // 현재 선택된 이용권 객체
  const selectedAssetObj =
    selectedAssetId !== null
      ? validAssets.find((a) => Number(a.member_item_id) === selectedAssetId) || null
      : null;
  const selectedAssetName = selectedAssetObj
    ? (selectedAssetObj.prod_nm || selectedAssetObj.item_name)
    : null;
  const selectedAssetMin = selectedAssetObj ? (selectedAssetObj.duration_min ?? DEFAULT_SESSION_MIN) : DEFAULT_SESSION_MIN;

  // 타석 배정 시간 & 즉시/대기 요약 프리뷰 (선택 이용권 시간 동적 반영)
  const finalPreview = TimeMaster.buildBayAllocationPreview({
    bay: currentBayObj,
    bays,
    bayNoFallback: selectedBayNo,
    durationMin: selectedAssetObj ? selectedAssetMin : null,
    prepareMin,
    storeCloseTime,
    storeOpenTime,
    isStore24h,
    storeBreakTimes,
    now: refNow,
    lang,
  });

  const bayShortLabel = selectedBayNo !== null ? `${String(selectedBayNo).padStart(2, '0')}번 타석` : '선택 타석';
  const isBayZeroAssignable =
    typeof bayMaxMin === 'number' && Number.isFinite(bayMaxMin) && bayMaxMin <= 0;
  const hasZeroAssignableDuration =
    selectedAssetObj !== null &&
    finalPreview.isTruncated &&
    finalPreview.effectiveDurationMin !== null &&
    finalPreview.effectiveDurationMin <= 0;
  // Why(H-08): 선택 타석 변경·재조회로 selectedAssetId가 validAssets에서 탈락해 selectedAssetObj가 null이 된 경우
  // 스테일 member_item_id가 그대로 제출되지 않도록 selectedAssetObj 존재를 확정 버튼 활성화 필수 조건으로 강제한다.
  const isConfirmDisabled = selectedAssetObj === null || hasZeroAssignableDuration;
  const showInlineDailySwitchBar =
    validAssets.length > 0 &&
    selectedBayNo !== null &&
    !isBayZeroAssignable &&
    !hasZeroAssignableDuration;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        backgroundColor: 'rgba(15, 36, 29, 0.54)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        zIndex: 9000,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '84px 24px 124px 24px',
        boxSizing: 'border-box'
      }}
    >
      {/* 애플 미니멀 화이트 시트 (1008px 초대형 고시인성 · 화면 정중앙 골든존 단일 집중) */}
      <div 
        style={{
          width: '1008px',
          maxWidth: '96%',
          flex: '0 1 auto',
          minHeight: 0,
          maxHeight: '100%',
          overflowY: 'auto',
          background: '#FFFFFF',
          borderRadius: '38px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 32px 80px rgba(15, 36, 29, 0.28)',
          padding: '34px 36px',
          display: 'flex',
          flexDirection: 'column',
          gap: '18px',
          color: 'var(--kiosk-ink, #0F241D)',
          position: 'relative',
          boxSizing: 'border-box'
        }}
      >
        {/* 상단 헤더: 직관적 초대형 타이틀 + 1줄 요약 컨텍스트 + 58px 닫기 버튼 */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', width: '100%' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', flex: 1 }}>
            <h2
              data-testid="asset-step-guide-banner"
              style={{
                fontSize: '46px',
                fontWeight: 900,
                color: 'var(--kiosk-ink, #0F241D)',
                letterSpacing: '-1.2px',
                lineHeight: 1.12,
                margin: 0,
              }}
            >
              {lang === 'KO' ? '사용할 보유 이용권을 선택하세요' : 'Select Your Pass'}
            </h2>

            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <span
                style={{
                  padding: '5px 14px',
                  borderRadius: '999px',
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  fontSize: '18px',
                  fontWeight: 800,
                  color: 'var(--kiosk-ink-body, #4D5A54)',
                  whiteSpace: 'nowrap',
                }}
              >
                {lang === 'KO' ? '보유 이용권 선택' : 'Pass Selection'}
              </span>
              <span style={{ fontSize: '26px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
                {maskDisplayName(authMember.member_name)} 님
              </span>
              {onReauthenticate && (
                <button
                  type="button"
                  data-testid="asset-reauthenticate-btn"
                  onClick={onReauthenticate}
                  style={{
                    height: '40px',
                    padding: '0 16px',
                    borderRadius: '999px',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontSize: '15px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {lang === 'KO' ? '다른 회원으로 변경' : 'Switch Member'}
                </button>
              )}
              {selectedBayNo !== null && (
                <>
                  <span style={{ fontSize: '24px', color: 'var(--kiosk-border-strong, #CCC6B6)', fontWeight: 700 }}>·</span>
                  <span style={{ fontSize: '26px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', fontVariantNumeric: 'tabular-nums' }}>
                    {finalPreview.floorLabel ? `${finalPreview.floorLabel} · ` : ''}{selectedBayNo}번 타석
                  </span>
                  <span
                    data-testid="asset-allocation-mode-badge"
                    style={{
                      padding: '6px 16px',
                      borderRadius: '999px',
                      background: finalPreview.isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)',
                      color: 'var(--kiosk-surface-soft, #FAF8F2)',
                      fontSize: '20px',
                      fontWeight: 900,
                      letterSpacing: '-0.3px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {finalPreview.isWaitlist
                      ? `대기 예약 · 약 ${finalPreview.waitMinutes}분 대기`
                      : '즉시 배정'}
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            aria-label="닫기"
            onClick={onCancel}
            style={{
              width: '58px',
              height: '58px',
              borderRadius: '50%',
              background: '#f5f5f7',
              border: '1px solid #e5e5ea',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: '#1d1d1f',
              transition: 'all 0.15s ease',
              flexShrink: 0
            }}
            onMouseDown={(e) => { e.currentTarget.style.transform = 'scale(0.92)'; e.currentTarget.style.background = '#e5e5ea'; }}
            onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.background = '#f5f5f7'; }}
            onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.background = '#f5f5f7'; }}
          >
            <X size={30} strokeWidth={2.5} />
          </button>
        </div>

        {/* 연쇄 배정 / 다음 예약 시간 제약 안내 바 */}
        {currentBayObj && typeof currentBayObj.max_assignable_min === 'number' && Number.isFinite(currentBayObj.max_assignable_min) && currentBayObj.max_assignable_min >= 0 && (
          <div 
            style={{
              background: '#fffbeb',
              border: '2px solid #f59e0b',
              borderRadius: '18px',
              padding: '14px 20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '14px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <AlertTriangle size={24} style={{ color: '#d97706', flexShrink: 0 }} />
              <span style={{ fontSize: '20px', fontWeight: 800, color: '#b45309', lineHeight: 1.35 }}>
                {currentBayObj.max_assignable_min > 0
                  ? `다음 예약(${TimeMaster.formatDisplayTime(currentBayObj.next_limit_res_start_time, lang, '예정')}) 전까지 최대 [${currentBayObj.max_assignable_min}분] 이용 가능`
                  : `다음 예약(${TimeMaster.formatDisplayTime(currentBayObj.next_limit_res_start_time, lang, '예정')}) 임박 — 즉시 이용 불가(타석 변경 필요)`}
              </span>
            </div>
            <button
              type="button"
              onClick={onChangeBay}
              style={{
                padding: '10px 20px',
                borderRadius: '999px',
                background: '#d97706',
                color: '#ffffff',
                border: 'none',
                fontSize: '18px',
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              다른 타석 선택
            </button>
          </div>
        )}

        {/* 보유 이용권 1.6:1 황금 직사각형 카드 그리드 (1장 480x296 / 다중 2열 458x286 · 미선택 시 시차 글로우/유리광택 어포던스) */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '18px',
            maxHeight: '520px',
            overflowY: 'auto',
            padding: '14px 16px 18px 16px',
            margin: '0 -16px',
            boxSizing: 'border-box',
          }}
        >
          {validAssets.length === 0 ? (
            <div 
              style={{
                width: '100%',
                padding: '40px 24px',
                textAlign: 'center',
                color: '#86868b',
                fontSize: '19px',
                fontWeight: 700,
                border: '2px dashed #dadce0',
                borderRadius: '24px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '20px',
                background: '#fafafc',
                boxSizing: 'border-box',
              }}
            >
              <CreditCard size={48} strokeWidth={1.8} style={{ color: '#cbd5e1' }} />
              {(() => {
                const qrRestrictedPeriodCount =
                  authMember.qr_restricted_period_count ||
                  (isQrCouponOnly
                    ? (authMember.assets || []).filter(
                        a =>
                          !isLessonAsset(a) &&
                          a.is_assignable !== false &&
                          !isNonAssignableKioskAssetStatus(a) &&
                          isPeriodMembershipAsset(a)
                      ).length
                    : 0);
                return (
                  <>
                    <div>
                      {isQrCouponOnly && qrRestrictedPeriodCount > 0
                        ? '사용 가능한 쿠폰(횟수권·시간권)이 없습니다.'
                        : (lang === 'KO'
                            ? '해당 타석에서 사용할 수 있는 이용권이 없습니다.'
                            : 'No active pass items found for this zone.')}
                    </div>
                    {isQrCouponOnly && qrRestrictedPeriodCount > 0 && (
                      <div
                        data-testid="qr-period-pass-restricted-banner"
                        style={{
                          fontSize: '15px',
                          color: '#92400e',
                          background: '#fffbeb',
                          border: '2px solid #fcd34d',
                          padding: '14px 20px',
                          borderRadius: '16px',
                          textAlign: 'left',
                          width: '100%',
                          boxSizing: 'border-box',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '12px',
                          lineHeight: 1.5,
                        }}
                      >
                        <ShieldAlert size={24} style={{ color: '#d97706', flexShrink: 0 }} />
                        <div>
                          <strong>QR 인증은 쿠폰(횟수권·시간권) 전용입니다.</strong><br />
                          본인 전용 일반 정기권({qrRestrictedPeriodCount}건)은 <strong>[AI 안면인식]</strong> 또는 <strong>[앱 스마트 체크인]</strong>으로 인증해 주세요.
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
              {(() => {
                // Why(SF-M07): QR 쿠폰 전용 인증 시 개인 정기권은 상단 전용 안내 배너로 통합 안내하므로 unassignableReasons에서 중복/노출을 제외한다.
                const unassignableReasons = (authMember.assets || [])
                  .filter(a => !(isQrCouponOnly && isPeriodMembershipAsset(a)) && !isLessonAsset(a) && a.is_assignable === false && a.unassignable_reason)
                  .map(a => `• ${a.prod_nm || a.item_name}: ${a.unassignable_reason}`);
                if (unassignableReasons.length === 0) return null;
                return (
                  <div style={{ fontSize: '15px', color: '#dc2626', background: '#fef2f2', padding: '12px 18px', borderRadius: '14px', textAlign: 'left', width: '100%', boxSizing: 'border-box' }}>
                    {unassignableReasons.map((r, idx) => (
                      <div key={idx} style={{ marginBottom: '4px' }}>{r}</div>
                    ))}
                  </div>
                );
              })()}
              <button
                type="button"
                data-testid="asset-empty-switch-daily-btn"
                onClick={onSwitchToDaily}
                style={{
                  padding: '18px 38px',
                  borderRadius: '999px',
                  background: '#059669',
                  color: '#ffffff',
                  fontSize: '19px',
                  fontWeight: 800,
                  border: 'none',
                  cursor: 'pointer',
                  boxShadow: '0 6px 18px rgba(5, 150, 105, 0.28)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px'
                }}
              >
                <CreditCard size={22} />
                <span>{lang === 'KO' ? '💳 일일 타석권 결제로 전환' : 'Switch to Daily Pass Payment'}</span>
              </button>
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    validAssets.length === 1 ? 'minmax(0, 480px)' : 'repeat(2, minmax(0, 1fr))',
                  justifyContent: 'center',
                  gap: '20px',
                  width: '100%',
                }}
              >
              {validAssets.map((asset, assetIdx) => {
                const parsedItemId = Number(asset.member_item_id);
                const isAssetSelected = selectedAssetId === parsedItemId;
                const assetDurationMin = asset.duration_min ?? DEFAULT_SESSION_MIN;
                const isExceedingBayLimit = typeof bayMaxMin === 'number' && bayMaxMin > 0 && assetDurationMin > bayMaxMin;
                const logicType = (asset.logic_type || 'PERIOD').toUpperCase();
                const remCount = asset.remain_cnt ?? asset.rem_count ?? 0;
                const totalCount = asset.total_count ?? 0;
                const remMin = asset.remain_min ?? asset.remain_cnt ?? asset.rem_count ?? 0;
                const remainDays = asset.remain_days;
                const daysLabel = (asset.available_days_label || (lang === 'KO' ? '매일 이용' : 'Everyday')).replace(' 이용', '');
                const timeLabel = (asset.available_time_label || (lang === 'KO' ? '전 시간(종일)' : 'All Day'))
                  .replace('(종일)', '')
                  .replace('전 시간', '종일');
                const dailyLimit = asset.daily_limit_count;
                const startStr = asset.start_date || asset.start_dt;
                const expiryStr = asset.expiry_date || asset.end_date || asset.end_dt || authMember.expiry_date || '~';
                const fullValidityText = startStr ? `${startStr} ~ ${expiryStr}` : `~ ${expiryStr}`;

                const passMeta = (() => {
                  if (isTimeBasedAsset(asset)) return { label: '시간 이용권', accent: '#453C7A' };
                  if (logicType === 'DAILY' || logicType === 'ONE_DAY' || logicType === 'ONEDAY' || logicType === 'SINGLE') {
                    return { label: '일일 이용권', accent: 'var(--kiosk-receipt-blue, #1D4E6B)' };
                  }
                  if (isCountBasedAsset(asset)) return { label: '회수 이용권', accent: '#8A6B38' };
                  return { label: '정기 회원권', accent: 'var(--kiosk-primary, #143B2E)' };
                })();

                const remainingText = (() => {
                  if (isTimeBasedAsset(asset)) return `잔여 ${remMin}분`;
                  if (isCountBasedAsset(asset)) {
                    return `잔여 ${remCount}회${totalCount > 0 ? ` / ${totalCount}회` : ''}`;
                  }
                  if (remainDays !== undefined && remainDays !== null) {
                    return `잔여 ${remainDays}일`;
                  }
                  return null;
                })();

                const cardPreview = TimeMaster.buildBayAllocationPreview({
                  bay: currentBayObj,
                  bays,
                  bayNoFallback: selectedBayNo,
                  durationMin: assetDurationMin,
                  prepareMin,
                  storeCloseTime,
                  storeOpenTime,
                  isStore24h,
                  storeBreakTimes,
                  now: refNow,
                  lang,
                });

                const shouldPulseHint = validAssets.length > 0 && selectedAssetId === null;
                const pulseClassName = shouldPulseHint
                  ? (finalPreview.isWaitlist ? 'asset-card-pulse-hint-amber' : 'asset-card-pulse-hint')
                  : undefined;

                return (
                  <div
                    key={asset.member_item_id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isAssetSelected}
                    className={pulseClassName}
                    onClick={() => onSelectAsset(parsedItemId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectAsset(parsedItemId);
                      }
                    }}
                    style={{
                      minHeight: validAssets.length === 1 ? '296px' : '286px',
                      borderRadius: '26px',
                      cursor: 'pointer',
                      ...(!shouldPulseHint
                        ? {
                            border: isAssetSelected
                              ? (finalPreview.isWaitlist ? '3px solid var(--kiosk-amber, #B4691E)' : '3px solid var(--kiosk-primary, #143B2E)')
                              : '2px solid var(--kiosk-border, #DDD8CA)',
                            background: isAssetSelected
                              ? (finalPreview.isWaitlist ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-mint-wash, #F0F7F3)')
                              : 'var(--kiosk-surface-soft, #FAF8F2)',
                            boxShadow: isAssetSelected
                              ? (finalPreview.isWaitlist
                                  ? '0 0 0 4px rgba(180, 105, 30, 0.18), 0 16px 34px rgba(180, 105, 30, 0.20)'
                                  : '0 0 0 4px rgba(20, 59, 46, 0.16), 0 16px 34px rgba(15, 36, 29, 0.20)')
                              : '0 2px 8px rgba(15, 36, 29, 0.03)',
                            opacity: isAssetSelected ? 1 : 0.78,
                          }
                        : ({
                            '--card-stagger': `${(assetIdx % 6) * 0.28}s`,
                          } as React.CSSProperties)),
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '12px',
                      padding: '22px 24px',
                      boxSizing: 'border-box',
                      transition: 'background-color 0.2s ease, border-color 0.2s ease, opacity 0.2s ease, transform 0.15s ease, box-shadow 0.2s ease',
                    }}
                    onMouseDown={(e) => { e.currentTarget.style.transform = 'scale(0.985)'; }}
                    onMouseUp={(e) => { e.currentTarget.style.transform = ''; }}
                    onMouseLeave={(e) => { e.currentTarget.style.transform = ''; }}
                  >
                    {/* 1단: 정형화된 유형 라벨 + 우측 선택 상태 캡슐 */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                        <span
                          style={{
                            width: '9px',
                            height: '9px',
                            borderRadius: '50%',
                            background: isAssetSelected
                              ? (finalPreview.isWaitlist ? '#d97706' : '#059669')
                              : passMeta.accent,
                            flexShrink: 0,
                          }}
                        />
                        <span style={{ fontSize: '15px', fontWeight: 800, color: '#6e6e73', letterSpacing: '-0.2px' }}>
                          {passMeta.label}
                        </span>
                        {formatKioskCoupleBadge(asset, lang) && (
                          <span
                            data-testid={`kiosk-asset-couple-badge-${asset.member_item_id || asset.id}`}
                            style={{
                              padding: '3px 10px',
                              borderRadius: '999px',
                              background: '#eef2ff',
                              border: '1px solid #c7d2fe',
                              color: '#4338ca',
                              fontSize: '13px',
                              fontWeight: 900,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {formatKioskCoupleBadge(asset, lang)}
                          </span>
                        )}
                      </div>

                      {isAssetSelected ? (
                        <span
                          style={{
                            padding: '7px 16px',
                            borderRadius: '999px',
                            background: finalPreview.isWaitlist ? '#d97706' : '#059669',
                            color: '#ffffff',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            fontSize: '18px',
                            fontWeight: 900,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <Check size={18} strokeWidth={3.2} />
                          <span>{lang === 'KO' ? '선택됨' : 'Selected'}</span>
                        </span>
                      ) : (
                        <span
                          style={{
                            padding: '7px 16px',
                            borderRadius: '999px',
                            border: shouldPulseHint
                              ? (finalPreview.isWaitlist ? '2px solid #f59e0b' : '2px solid #10b981')
                              : '2px solid #d1d5db',
                            background: shouldPulseHint
                              ? (finalPreview.isWaitlist ? '#fef3c7' : '#d1fae5')
                              : '#ffffff',
                            color: shouldPulseHint
                              ? (finalPreview.isWaitlist ? '#92400e' : '#065f46')
                              : '#6e6e73',
                            boxShadow: shouldPulseHint
                              ? (finalPreview.isWaitlist
                                  ? '0 3px 10px rgba(217, 119, 6, 0.16)'
                                  : '0 3px 10px rgba(5, 150, 105, 0.16)')
                              : 'none',
                            fontSize: '18px',
                            fontWeight: 900,
                            whiteSpace: 'nowrap',
                            transition: 'background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease',
                          }}
                        >
                          {lang === 'KO' ? '터치 선택' : 'Select'}
                        </span>
                      )}
                    </div>

                    {/* 2단: 대형 상품명 + 잔여 가치·1회 배정시간 KPI */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div
                        style={{
                          fontSize: '30px',
                          fontWeight: 900,
                          color: '#1d1d1f',
                          letterSpacing: '-0.7px',
                          lineHeight: 1.2,
                          wordBreak: 'keep-all',
                        }}
                      >
                        {asset.prod_nm || asset.item_name}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
                        {remainingText && (
                          <span
                            style={{
                              fontSize: '25px',
                              fontWeight: 900,
                              color: finalPreview.isWaitlist ? '#b45309' : '#059669',
                              fontVariantNumeric: 'tabular-nums',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {remainingText}
                          </span>
                        )}
                        {remainingText && (
                          <span style={{ fontSize: '22px', color: '#d1d5db', fontWeight: 700 }}>·</span>
                        )}
                        <span
                          style={{
                            fontSize: '23px',
                            fontWeight: 800,
                            color: '#1d1d1f',
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          1회 {assetDurationMin}분
                        </span>
                      </div>

                      {isExceedingBayLimit && (
                        <div
                          style={{
                            fontSize: '14px',
                            fontWeight: 800,
                            color: '#b45309',
                            background: '#fef3c7',
                            border: '1px solid #fcd34d',
                            padding: '4px 10px',
                            borderRadius: '8px',
                            width: 'fit-content',
                          }}
                        >
                          최대 {bayMaxMin}분 가능 (다음예약 {nextResStartStr})
                        </div>
                      )}
                    </div>

                    {/* 3단: 정형화 수직 2단 스노우 푸터 — 상(요일·유효기간 풀폭 무잘림) · 하(예상 이용 시간 강조) */}
                    <div
                      style={{
                        background: isAssetSelected ? '#ffffff' : '#f5f5f7',
                        borderRadius: '16px',
                        padding: '12px 14px',
                        border: '1px solid #e5e7eb',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                      }}
                    >
                      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <div style={{ fontSize: '15px', fontWeight: 700, color: '#374151', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {daysLabel} · {timeLabel}
                          {typeof dailyLimit === 'number' && dailyLimit > 0 ? ` · 1일 ${dailyLimit}회` : ''}
                        </div>
                        <div
                          style={{
                            fontSize: '15px',
                            fontWeight: 800,
                            color: '#334155',
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          유효기간 {fullValidityText}
                        </div>
                      </div>

                      {selectedBayNo !== null && cardPreview.endHhmm && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                            paddingTop: '10px',
                            borderTop: '1px solid #e5e7eb',
                          }}
                        >
                          <span style={{ fontSize: '14px', fontWeight: 800, color: '#64748b', whiteSpace: 'nowrap' }}>
                            {cardPreview.isWaitlist ? '대기 예상 시간' : '예상 이용 시간'}
                          </span>
                          <KioskTimeRangeDisplay
                            start={cardPreview.startHhmm}
                            end={cardPreview.endHhmm}
                            lang={lang}
                            digitFontSize={20}
                            crossPeriodDigitFontSize={17}
                            badgeFontSize={12}
                            color={cardPreview.isWaitlist ? '#b45309' : '#059669'}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              </div>

              {/* 제약 위반으로 현재 배정 불가한 이용권 안내 카드 (1장 보유 시에도 전체 폭 균형 유지) */}
              {disabledAssets.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
                  {disabledAssets.map((asset) => (
                    <div
                      key={`disabled-${asset.member_item_id}`}
                      style={{
                        width: '100%',
                        borderRadius: '22px',
                        border: '1px dashed #cbd5e1',
                        background: '#f5f5f7',
                        opacity: 0.78,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '16px',
                        padding: '18px 24px',
                        boxSizing: 'border-box',
                      }}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <span style={{ fontSize: '24px', fontWeight: 800, color: '#4b5563' }}>
                          {asset.prod_nm || asset.item_name}
                        </span>
                        <span style={{ fontSize: '17px', fontWeight: 800, color: '#dc2626' }}>
                          {asset.unassignable_reason}
                        </span>
                      </div>
                      <span style={{ fontSize: '17px', fontWeight: 800, color: '#dc2626', background: '#fef2f2', border: '1px solid #fecaca', padding: '6px 14px', borderRadius: '999px', whiteSpace: 'nowrap' }}>
                        현재 선택 불가
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {/* [보유 이용권 보유 회원 1-Tap 일일권 전환 보조 바] — 안면 자동인식 직후에도 회원 혜택 유지 상태로 일일권 결제 전환 */}
        {showInlineDailySwitchBar && (
          <button
            type="button"
            data-testid="asset-switch-daily-bar"
            className="asset-daily-switch-bar"
            onClick={onSwitchToDaily}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0, flex: 1 }}>
              <span className="asset-daily-switch-icon" aria-hidden="true">
                <CreditCard size={22} strokeWidth={2.4} />
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                <span
                  style={{
                    fontSize: '19px',
                    fontWeight: 800,
                    color: '#1d1d1f',
                    letterSpacing: '-0.4px',
                    lineHeight: 1.22,
                    wordBreak: 'keep-all',
                  }}
                >
                  {lang === 'KO'
                    ? '보유 이용권 대신 일일 타석권으로 결제하시겠어요?'
                    : 'Prefer to pay for a daily pass instead?'}
                </span>
                <span
                  style={{
                    fontSize: '15px',
                    fontWeight: 700,
                    color: '#475569',
                    letterSpacing: '-0.2px',
                    lineHeight: 1.25,
                    wordBreak: 'keep-all',
                  }}
                >
                  {isQrCouponOnly
                    ? (lang === 'KO'
                        ? '비회원 일일 타석권 결제 화면으로 전환합니다'
                        : 'Switch to guest daily pass checkout')
                    : finalPreview.isWaitlist
                      ? (lang === 'KO'
                          ? '회원 정보·포인트를 유지해 선택한 타석 대기를 바로 결제합니다'
                          : 'Keep member benefits and pay for waitlist on this bay')
                      : (lang === 'KO'
                          ? '회원 정보·포인트를 유지해 선택한 타석을 바로 배정합니다'
                          : 'Keep member benefits and allocate this bay immediately')}
                </span>
              </span>
            </span>
            <span className="asset-daily-switch-pill">
              <span>
                {finalPreview.isWaitlist
                  ? (lang === 'KO' ? '일일권 대기 결제' : 'Daily Waitlist Pay')
                  : (lang === 'KO' ? '일일권으로 결제' : 'Pay Daily Pass')}
              </span>
              <ArrowRight size={18} strokeWidth={2.8} className="asset-daily-switch-arrow" aria-hidden="true" />
            </span>
          </button>
        )}

        {/* [최종 배정 확인 서머리 독] — 카드 선택 시 시맨틱 틴트로 시선을 하단 확정 버튼으로 연결 */}
        {selectedBayNo !== null && validAssets.length > 0 && (
          <div
            data-testid="asset-final-confirmation-dock"
            style={{
              borderRadius: '26px',
              background: finalPreview.isWaitlist
                ? 'var(--kiosk-amber-soft, #FAF3E8)'
                : (selectedAssetObj ? 'var(--kiosk-mint-wash, #F0F7F3)' : 'var(--kiosk-canvas, #F5F3EC)'),
              border: finalPreview.isWaitlist
                ? '2px solid #C97D32'
                : (selectedAssetObj ? '2px solid var(--kiosk-sage-border, #8FC4AA)' : '2px solid var(--kiosk-border, #DDD8CA)'),
              padding: '20px 26px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
              transition: 'background-color 200ms ease, border-color 200ms ease',
            }}
          >
            {(finalPreview.isWaitlist || (selectedAssetObj && finalPreview.isTruncated)) && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                {finalPreview.isWaitlist && (
                  <span style={{ fontSize: '20px', fontWeight: 900, color: '#b45309' }}>
                    대기 예약 · 약 {finalPreview.waitMinutes}분 대기 후 {finalPreview.startDisplay} 시작
                  </span>
                )}
                {selectedAssetObj && finalPreview.isTruncated && (
                  <span style={{ fontSize: '18px', fontWeight: 800, color: '#b45309' }}>
                    {finalPreview.truncateReason === 'NEXT_RESERVATION' ? '다음 예약' : '영업 마감'} 일정으로 최대 {finalPreview.effectiveDurationMin}분 단축
                  </span>
                )}
              </div>
            )}

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '20px',
                background: '#ffffff',
                borderRadius: '20px',
                padding: '20px 26px',
                border: finalPreview.isWaitlist
                  ? '2px solid #fde68a'
                  : (selectedAssetObj ? '2px solid #a7f3d0' : '2px solid #e5e7eb'),
                transition: 'border-color 200ms ease',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: '17px', fontWeight: 700, color: '#6e6e73' }}>배정 타석</span>
                <span style={{ fontSize: '44px', fontWeight: 900, color: '#1d1d1f', letterSpacing: '-1px', fontVariantNumeric: 'tabular-nums', lineHeight: 1.05 }}>
                  {finalPreview.floorLabel ? `${finalPreview.floorLabel} · ` : ''}{bayShortLabel}
                </span>
              </div>

              <div style={{ width: '1px', height: '58px', background: '#e5e7eb', flexShrink: 0 }} />

              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', textAlign: 'right', gap: '4px' }}>
                <span style={{ fontSize: '17px', fontWeight: 700, color: '#6e6e73' }}>
                  {finalPreview.isWaitlist ? '대기 이용 시간' : '이용 시간'}
                </span>
                {selectedAssetObj && finalPreview.endHhmm ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
                    <KioskTimeRangeDisplay
                      testId="asset-final-time-range"
                      start={finalPreview.startHhmm}
                      end={finalPreview.endHhmm}
                      lang={lang}
                      digitFontSize={42}
                      crossPeriodDigitFontSize={33}
                      badgeFontSize={19}
                      color={finalPreview.isWaitlist ? '#b45309' : '#059669'}
                    />
                    <span style={{ fontSize: '20px', fontWeight: 800, color: '#4b5563', whiteSpace: 'nowrap' }}>
                      ({finalPreview.effectiveDurationMin}분{finalPreview.prepareMin > 0 ? ` + 준비 ${finalPreview.prepareMin}분` : ''})
                    </span>
                  </div>
                ) : (
                  <span style={{ fontSize: '28px', fontWeight: 800, color: '#86868b' }}>
                    이용권 선택 시 시간 표시
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 하단 초대형 액션 버튼 영역 (108px · 외곽 헤일로 링 잘림 방지를 위한 안전 패딩 확보) */}
        <div
          style={{
            display: 'flex',
            gap: '16px',
            marginTop: '2px',
            padding: '10px 8px 8px 4px',
            marginLeft: '-4px',
            marginRight: '-4px',
            width: 'calc(100% + 8px)',
            boxSizing: 'border-box',
          }}
        >
          <button 
            type="button"
            onClick={onCancel}
            style={{
              flex: 0.58,
              height: '108px',
              borderRadius: '999px',
              background: 'var(--kiosk-canvas, #F5F3EC)',
              color: 'var(--kiosk-ink, #0F241D)',
              border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
              fontSize: '28px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'background-color 0.15s ease, transform 0.15s ease',
            }}
            onMouseDown={(e) => { e.currentTarget.style.transform = 'scale(0.97)'; e.currentTarget.style.background = '#e5e5ea'; }}
            onMouseUp={(e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.background = '#f5f5f7'; }}
            onMouseLeave={(e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.background = '#f5f5f7'; }}
          >
            {lang === 'KO' ? '취소' : 'Cancel'}
          </button>

          <button 
            key={selectedAssetId !== null ? `cta-ready-${selectedAssetId}` : 'cta-idle'}
            type="button"
            data-testid="asset-confirm-cta-btn"
            disabled={isConfirmDisabled}
            onClick={() => !isConfirmDisabled && selectedAssetObj !== null && selectedAssetId !== null && onConfirm(selectedAssetId)}
            className={
              !isConfirmDisabled
                ? `asset-cta-btn ${finalPreview.isWaitlist ? 'asset-cta-ready-amber' : 'asset-cta-ready'}`
                : 'asset-cta-btn'
            }
            style={{
              flex: 2.65,
              height: '108px',
              borderRadius: '999px',
              ...(isConfirmDisabled
                ? {
                    background: '#f1f5f9',
                    border: '1px solid #e2e8f0',
                    boxShadow: 'none',
                  }
                : {
                    border: 'none',
                  }),
              color: !isConfirmDisabled ? '#ffffff' : '#64748b',
              fontSize: '30px',
              fontWeight: 900,
              letterSpacing: '-0.8px',
              cursor: !isConfirmDisabled ? 'pointer' : 'not-allowed',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '0 24px',
            }}
          >
            {!isConfirmDisabled && (
              <span className="asset-cta-sheen-clip" aria-hidden="true" />
            )}
            <span
              style={{
                position: 'relative',
                zIndex: 2,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '12px',
                maxWidth: '100%',
              }}
            >
              <span
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minWidth: 0,
                  overflow: 'hidden',
                }}
              >
                <span
                  style={{
                    fontSize: !selectedAssetName
                      ? '30px'
                      : lang === 'EN'
                        ? (finalPreview.timeRangeLabel.length > 16 ? '22px' : '25px')
                        : finalPreview.timeRangeLabel.length > 17
                          ? '32px'
                          : '38px',
                    letterSpacing: '-1px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    lineHeight: 1.12,
                  }}
                >
                  {hasZeroAssignableDuration
                    ? (lang === 'KO' ? '이용 가능 시간 부족 (타석 변경 필요)' : 'Insufficient Time Left — Change Bay')
                    : selectedAssetName
                      ? (lang === 'KO'
                          ? (selectedBayNo !== null && finalPreview.endHhmm
                              ? `${bayShortLabel} · ${finalPreview.timeRangeLabel} ${finalPreview.modeActionLabel}`
                              : `${selectedAssetName} (${selectedAssetMin}분) ${finalPreview.modeActionLabel}`)
                          : `${finalPreview.modeCode} · ${bayShortLabel} · ${finalPreview.timeRangeLabel}`)
                      : (lang === 'KO' ? '위 보유 이용권을 눌러주세요' : 'Please tap a pass card above first')}
                </span>
              </span>
              {!isConfirmDisabled && (
                <ArrowRight
                  size={36}
                  strokeWidth={3}
                  className="asset-cta-arrow"
                  aria-hidden="true"
                  style={{ flexShrink: 0 }}
                />
              )}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
