/**
 * 키오스크 상품 구매 완료 직후 [🎯 구매한 회원권으로 바로 타석 배정받기] CTA 노출 자격 판별 유틸리티
 * - [H-5] 파3/레슨/물품/라카 전용 상품 및 미래 개시일(startDate > todayKstYmd) 연장 기간권 구매 시
 *   고객이 오인하여 즉시 배정 버튼을 눌렀다가 배정 불가(400)를 겪지 않도록 사전 필터링합니다.
 */

export interface ImmediateBayAllocationCheckInput {
  purchaseType?: 'MEMBERSHIP' | 'LOCKER' | 'PRODUCT' | string;
  memberNo?: string | null;
  itemId?: string | number | null;
  logicType?: string | null;
  productName?: string | null;
  startDate?: string | null;
  allowedCategories?: string[] | null;
  bundleSummary?: string[] | null;
}

const NON_PRACTICE_BAY_LOGIC_TYPES = new Set([
  'GOODS',
  'RETAIL',
  'FNB',
  'F&B',
  'PRODUCT',
  'ITEM',
  'GENERAL',
  'SERVICE',
  'LESSON',
  'PAR3',
  'LOCKER',
  'RENTAL',
]);

const NON_PRACTICE_ONLY_CATEGORIES = new Set([
  'PAR3',
  'SCREEN',
  'ROOM',
  'LOCKER',
  'LESSON',
]);

export function normalizeYmdDigits(raw?: string | null): string {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  return digits.length >= 8 ? digits.slice(0, 8) : '';
}

export function extractProductAllowedCategories(product?: {
  prod_nm?: string | null;
  logic_type?: string | null;
  access_rules?: Record<string, unknown> | null;
  rules_detail?: Record<string, unknown> | null;
} | null): string[] {
  if (!product) return [];
  const rules = product.access_rules || product.rules_detail || {};
  const rawCats =
    rules.allowed_scheduler_categories ||
    rules.allowed_categories ||
    rules.allowed_zones;

  if (Array.isArray(rawCats) && rawCats.length > 0) {
    return rawCats
      .map((c) => String(c || '').trim().toUpperCase())
      .filter(Boolean);
  }

  const nameUpper = String(product.prod_nm || '').toUpperCase();
  const logicUpper = String(product.logic_type || '').toUpperCase();
  if (nameUpper.includes('PAR3') || nameUpper.includes('파3') || logicUpper === 'PAR3') {
    return ['PAR3'];
  }
  return ['BAY'];
}

export function canAllocatePracticeBayImmediately(
  purchaseInfo: ImmediateBayAllocationCheckInput | null | undefined,
  todayKstYmd: string
): boolean {
  if (!purchaseInfo) return false;
  if (purchaseInfo.purchaseType !== 'MEMBERSHIP') return false;
  if (!purchaseInfo.memberNo || String(purchaseInfo.memberNo).trim() === '') return false;

  const logicUpper = String(purchaseInfo.logicType || '').trim().toUpperCase();
  if (NON_PRACTICE_BAY_LOGIC_TYPES.has(logicUpper)) {
    return false;
  }

  if (logicUpper === 'COMPLEX') {
    if (purchaseInfo.itemId === null) {
      return false;
    }
    if (Array.isArray(purchaseInfo.bundleSummary) && purchaseInfo.bundleSummary.length > 0) {
      const hasPracticeChild = purchaseInfo.bundleSummary.some((label) => {
        const u = String(label || '').toUpperCase();
        return !u.includes('라카') && !u.includes('락커') && !u.includes('PAR3') && !u.includes('파3');
      });
      if (!hasPracticeChild) {
        return false;
      }
    }
  }

  const prodNameUpper = String(purchaseInfo.productName || '').toUpperCase();
  if (
    prodNameUpper.includes('파3') ||
    prodNameUpper.includes('PAR3') ||
    prodNameUpper.includes('라카') ||
    prodNameUpper.includes('락커')
  ) {
    return false;
  }

  if (Array.isArray(purchaseInfo.allowedCategories) && purchaseInfo.allowedCategories.length > 0) {
    const normalizedCats = purchaseInfo.allowedCategories
      .map((c) => String(c || '').trim().toUpperCase())
      .filter(Boolean);
    const hasPracticeZone = normalizedCats.some((cat) => !NON_PRACTICE_ONLY_CATEGORIES.has(cat));
    if (!hasPracticeZone) {
      return false;
    }
  }

  const todayDigits = normalizeYmdDigits(todayKstYmd);
  const startDigits = normalizeYmdDigits(purchaseInfo.startDate);
  if (todayDigits && startDigits && startDigits > todayDigits) {
    return false;
  }

  return true;
}

function parseJsonObjectSafe(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeChannelTokens(rawChannels: unknown): string[] | null {
  if (rawChannels === undefined || rawChannels === null) return null;
  if (Array.isArray(rawChannels)) {
    return rawChannels
      .map((c) => String(c ?? '').trim().toUpperCase())
      .filter(Boolean);
  }
  if (typeof rawChannels === 'string') {
    const trimmed = rawChannels.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed
            .map((c) => String(c ?? '').trim().toUpperCase())
            .filter(Boolean);
        }
      } catch {
        // fallback to comma split
      }
    }
    return trimmed
      .split(',')
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
  }
  return null;
}

/**
 * [P0-1 / P0-3] 키오스크 채널 노출·구매 허용 상품 여부 방어 판정 (오프라인 캐시 및 폴백 공통 가드)
 * 1) deleted_at !== 0 또는 use_yn === 'N' 이면 즉시 차단
 * 2) meta_data.sales_channels 명시 시 'KIOSK' 포함 여부 최우선 판정
 * 3) meta_data.sales_channels 미존재 시 access_rules.display_channel(또는 sales_channels) 확인
 * 4) Admin UI 전용 메타키(pos_button, short_nm, is_price_open)만 있고 sales_channels가 누락된 경우
 *    Admin UI 기본값(['POS'])과 동일하게 키오스크 미노출(false) 처리
 */
export function isKioskChannelProduct(
  prod?: {
    use_yn?: string | null;
    deleted_at?: number | null;
    logic_type?: string | null;
    group_status?: string | null;
    is_stock_managed?: boolean | null;
    is_bundle?: boolean | null;
    current_stock?: number | null;
    meta_data?: Record<string, unknown> | string | null;
    access_rules?: Record<string, unknown> | string | null;
    rules_detail?: Record<string, unknown> | string | null;
  } | null
): boolean {
  if (!prod) return false;
  if (prod.deleted_at !== undefined && prod.deleted_at !== null && Number(prod.deleted_at) !== 0) {
    return false;
  }
  if (prod.use_yn && String(prod.use_yn).trim().toUpperCase() === 'N') {
    return false;
  }

  const meta = parseJsonObjectSafe(prod.meta_data);
  const rules = parseJsonObjectSafe(prod.access_rules);
  const rulesDetail = parseJsonObjectSafe(prod.rules_detail);

  // [OPT-3] 자유가격(카운터 수기 단가 입력) 상품 및 품절 상품은 무인 키오스크 판매 차단
  if (meta.is_price_open === true) {
    return false;
  }
  if (prod.is_stock_managed === true && !prod.is_bundle && Number(prod.current_stock ?? 0) <= 0) {
    return false;
  }

  // [OPT-2] 모집 마감/종료된 그룹레슨 상품 차단
  if (String(prod.logic_type || '').trim().toUpperCase() === 'LESSON') {
    const gStatus = String(prod.group_status || meta.group_status || '').trim().toUpperCase();
    if (['CLOSED', 'CANCELLED', 'CANCELED', 'COMPLETED', 'FINISHED'].includes(gStatus)) {
      return false;
    }
  }

  if ('sales_channels' in meta) {
    const metaChannels = normalizeChannelTokens(meta.sales_channels);
    if (metaChannels !== null) {
      return metaChannels.includes('KIOSK');
    }
  }

  for (const src of [rules, rulesDetail]) {
    if ('display_channel' in src || 'sales_channels' in src) {
      const rawRc = 'display_channel' in src ? src.display_channel : src.sales_channels;
      const ruleChannels = normalizeChannelTokens(rawRc);
      if (ruleChannels !== null) {
        return ruleChannels.includes('KIOSK');
      }
    }
  }

  if ('pos_button' in meta || 'short_nm' in meta || 'is_price_open' in meta) {
    return false;
  }

  return true;
}

const NON_LOCKER_RENTAL_SUB_TYPES = new Set(['PARKING', 'STORAGE', 'DEPOSIT']);

/**
 * [P1-3-A] 키오스크 [개인 사물함 연장] 전용 상품 여부 판별
 * - KIOSK 판매채널 및 활성 상태(`isKioskChannelProduct`) 통과 필수
 * - 어드민 대여 구분(`meta_data.sub_type`)이 주차권(`PARKING`), 기타보관함(`STORAGE`), 보증금(`DEPOSIT`)이거나
 *   `meta_data.is_deposit === true`인 항목은 `logic_type === 'RENTAL'`이어도 100% 배제
 * - `sub_type` 미지정 레거시 상품 중 상품명에 '주차'/'parking'이 포함되고 라카 키워드가 없는 주차권 상품 배제
 * - 기존 정상 사물함 상품(`sub_type === 'LOCKER'` 또는 미지정 `RENTAL`/`LOCKER`/`LC*`/`RNT*`/장기 `FACILITY`)은 100% 허용
 */
export function isKioskLockerExtensionProduct(
  prod?: {
    prod_cd?: string | null;
    prod_nm?: string | null;
    logic_type?: string | null;
    days?: number | null;
    use_yn?: string | null;
    deleted_at?: number | null;
    group_status?: string | null;
    is_stock_managed?: boolean | null;
    is_bundle?: boolean | null;
    current_stock?: number | null;
    sale_price?: number | null;
    standard_price?: number | null;
    total_count?: number | null;
    meta_data?: Record<string, unknown> | string | null;
    access_rules?: Record<string, unknown> | string | null;
    rules_detail?: Record<string, unknown> | string | null;
  } | null
): boolean {
  if (!prod || !isKioskChannelProduct(prod)) return false;

  const meta = parseJsonObjectSafe(prod.meta_data);
  if (meta.is_deposit === true) {
    return false;
  }

  const effPrice = Number(
    prod.sale_price !== undefined && prod.sale_price !== null
      ? prod.sale_price
      : (prod.standard_price ?? 0)
  );
  if (
    Number(meta.deposit_amount ?? 0) > 0 &&
    effPrice === 0 &&
    (prod.days ?? 0) <= 0 &&
    (prod.total_count ?? 0) <= 0
  ) {
    return false;
  }

  const subType = String(meta.sub_type || '').trim().toUpperCase();
  if (subType && NON_LOCKER_RENTAL_SUB_TYPES.has(subType)) {
    return false;
  }

  const nm = String(prod.prod_nm || '').toLowerCase();
  const cd = String(prod.prod_cd || '').trim().toUpperCase();
  const lt = String(prod.logic_type || '').trim().toUpperCase();
  const hasLockerKeyword = nm.includes('라카') || nm.includes('락커') || nm.includes('사물함');

  if (!subType && (nm.includes('주차') || nm.includes('parking')) && !hasLockerKeyword) {
    return false;
  }
  if (cd.endsWith('-DEP') || (nm.includes('보증금') && (prod.days ?? 0) <= 0)) {
    return false;
  }

  if (subType === 'LOCKER' || lt === 'RENTAL' || lt === 'LOCKER') {
    return true;
  }
  if (hasLockerKeyword || cd.startsWith('LC') || cd.startsWith('RNT')) {
    return true;
  }
  const resolvedDays = resolveLockerExtendDays(prod);
  if (
    lt === 'FACILITY' &&
    resolvedDays > 0 &&
    !nm.includes('일일') &&
    !nm.includes('당일') &&
    !nm.includes('타석') &&
    !nm.includes('par3') &&
    !nm.includes('파3')
  ) {
    return true;
  }
  return false;
}

/**
 * [P1-3-C] 라카 연장 상품의 유효 연장 일수(days) 산출
 * - `prod.days > 0` 최우선 적용
 * - 미지정(`0`/`null`) 시 `access_rules.period_count` 및 `period_type`(`MONTH` = count * 30, `DAY` = count) 폴백
 * - 모두 없으면 기본 30일 반환
 */
export function resolveLockerExtendDays(
  prod?: {
    days?: number | null;
    access_rules?: Record<string, unknown> | string | null;
    rules_detail?: Record<string, unknown> | string | null;
  } | null
): number {
  const directDays = Number(prod?.days ?? 0);
  if (Number.isFinite(directDays) && directDays > 0) {
    return Math.round(directDays);
  }
  const rules = parseJsonObjectSafe(prod?.access_rules);
  const rulesDetail = parseJsonObjectSafe(prod?.rules_detail);
  const rawCount = Number(rules.period_count ?? rulesDetail.period_count ?? 0);
  if (Number.isFinite(rawCount) && rawCount > 0) {
    const pType = String(rules.period_type || rulesDetail.period_type || 'DAY')
      .trim()
      .toUpperCase();
    return pType === 'MONTH' ? Math.round(rawCount) * 30 : Math.round(rawCount);
  }
  return 30;
}

export interface LockerRenewalWindowEvaluation {
  canRenewNow: boolean;
  renewalAvailableDays: number | null;
  badgeText: string | null;
  reasonMessage: string | null;
}

/**
 * [P1-3-B] 라카 사전 연장 가능 기간(`access_rules.renewal_available_days`) 평가
 * - 백엔드 `LockerService.validate_extension_eligibility`와 동일한 산식:
 *   `lockerRemainDays >= 0 && renewalAvailableDays > 0 && lockerRemainDays > renewalAvailableDays` 일 때만 연장 제한
 * - 이미 만료된 라카(`lockerRemainDays < 0`)이거나 `renewal_available_days` 미설정(`<= 0`) 시 즉시 연장 허용
 */
export function evaluateLockerRenewalWindow(
  prod?: {
    access_rules?: Record<string, unknown> | string | null;
    rules_detail?: Record<string, unknown> | string | null;
  } | null,
  lockerRemainDays?: number | null,
  lang: 'KO' | 'EN' | string = 'KO'
): LockerRenewalWindowEvaluation {
  const rules = parseJsonObjectSafe(prod?.access_rules);
  const rulesDetail = parseJsonObjectSafe(prod?.rules_detail);
  const rawLimit = rules.renewal_available_days ?? rulesDetail.renewal_available_days;
  const parsedLimit = rawLimit !== undefined && rawLimit !== null && String(rawLimit).trim() !== ''
    ? Number(rawLimit)
    : 0;
  const renewalDays = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : 0;

  if (
    renewalDays > 0 &&
    lockerRemainDays !== undefined &&
    lockerRemainDays !== null &&
    Number.isFinite(lockerRemainDays) &&
    lockerRemainDays >= 0 &&
    lockerRemainDays > renewalDays
  ) {
    const isEn = String(lang || 'KO').trim().toUpperCase() === 'EN';
    return {
      canRenewNow: false,
      renewalAvailableDays: renewalDays,
      badgeText: isEn
        ? `Renewable within D-${renewalDays} (Current D-${lockerRemainDays})`
        : `만료 ${renewalDays}일 전부터 연장 가능 (현재 D-${lockerRemainDays})`,
      reasonMessage: isEn
        ? `Not yet eligible for renewal. You can extend within ${renewalDays} days before expiry. (Remaining: ${lockerRemainDays} days)`
        : `아직 연장 가능한 기간이 아닙니다. 만료 ${renewalDays}일 전부터 연장하실 수 있습니다. (잔여: ${lockerRemainDays}일)`,
    };
  }

  return {
    canRenewNow: true,
    renewalAvailableDays: renewalDays > 0 ? renewalDays : null,
    badgeText: null,
    reasonMessage: null,
  };
}

/**
 * 키오스크 상품 매대(PURCHASE_PRODUCT)에서 비회원(GUEST) 바로 결제가 허용되는 현물·일반 상품 판별.
 * - 백엔드 `GUEST_ALLOWED_KIOSK_PURCHASE_LOGIC_TYPES`와 1:1 대칭:
 *   RETAIL / GOODS / FNB / F&B / ITEM / GENERAL(비번들 · 비성별제한)만 비회원 구매 허용.
 * - 회원권(PERIOD/MEMBERSHIP)·쿠폰(COUNT/COUPON/TICKET)·시간권(TIME)·레슨(LESSON)·복합권(COMPLEX)·
 *   일일권(DAILY)·라카(RENTAL) 및 성별 제한·번들·미분류 상품은 Fail-Closed로 회원 인증을 강제한다.
 */
const GUEST_PURCHASABLE_PRODUCT_LOGIC_TYPES = new Set([
  'RETAIL',
  'GOODS',
  'FNB',
  'F&B',
  'ITEM',
  'GENERAL',
]);

export function resolveProductRestrictedGender(
  prod?: {
    target_gender?: string | null;
    access_rules?: Record<string, unknown> | string | null;
    rules_detail?: Record<string, unknown> | string | null;
  } | null
): 'M' | 'F' | 'ALL' {
  if (!prod) return 'ALL';
  const rules = parseJsonObjectSafe(prod.access_rules);
  const rulesDetail = parseJsonObjectSafe(prod.rules_detail);
  // Why(H1): 백엔드 DB Product.target_gender 기본값이 truthy 문자열 'ALL'이므로
  //          '||' 단락 대신 target_gender와 access_rules/rules_detail.restricted_gender를 각각 독립 검사한다.
  const candidates = [
    prod.target_gender,
    rules.restricted_gender,
    rules.target_gender,
    rulesDetail.restricted_gender,
    rulesDetail.target_gender,
  ];
  for (const rawCandidate of candidates) {
    const token = String(rawCandidate || '').trim().toUpperCase();
    if (!token || token === 'ALL') continue;
    if (token === 'F' || token === 'FEMALE' || token === '여' || token === '여성' || token === '여자') {
      return 'F';
    }
    if (token === 'M' || token === 'MALE' || token === '남' || token === '남성' || token === '남자') {
      return 'M';
    }
  }
  return 'ALL';
}

export interface KioskGenderEligibilityResult {
  allowed: boolean;
  requiredGender: 'M' | 'F' | 'ALL';
  reason?: 'AUTH_REQUIRED' | 'GENDER_MISSING' | 'GENDER_MISMATCH';
  message?: string;
}

/**
 * [H-08] 성별 전용 상품(target_gender='M'/'F') 구매 자격 Fail-Closed 판정.
 * - 비회원(isAuthenticated=false) 및 성별 미등록 회원이 성별 전용 일일권·현물·회원권을 우회 구매하지 못하도록 차단한다.
 */
export function evaluateKioskGenderEligibility(
  prod?: Parameters<typeof resolveProductRestrictedGender>[0],
  opts?: {
    isAuthenticated: boolean;
    memberGender?: string | null;
  }
): KioskGenderEligibilityResult {
  const requiredGender = resolveProductRestrictedGender(prod);
  if (requiredGender !== 'M' && requiredGender !== 'F') {
    return { allowed: true, requiredGender: 'ALL' };
  }
  const reqLabel = requiredGender === 'F' ? '여성' : '남성';
  if (!opts?.isAuthenticated) {
    return {
      allowed: false,
      requiredGender,
      reason: 'AUTH_REQUIRED',
      message: `선택하신 상품은 [${reqLabel} 회원 전용] 상품입니다.\n회원 인증 후 이용해 주세요.`,
    };
  }
  const rawMemGender = String(opts.memberGender || '').trim().toUpperCase();
  const normalizedMemGender =
    rawMemGender === 'MALE' || rawMemGender === '남' || rawMemGender === '남성' || rawMemGender === '남자'
      ? 'M'
      : rawMemGender === 'FEMALE' || rawMemGender === '여' || rawMemGender === '여성' || rawMemGender === '여자'
        ? 'F'
        : rawMemGender;
  if (normalizedMemGender !== 'M' && normalizedMemGender !== 'F') {
    return {
      allowed: false,
      requiredGender,
      reason: 'GENDER_MISSING',
      message: `선택하신 상품은 [${reqLabel} 회원 전용] 상품입니다.\n카운터에서 회원 성별 정보를 등록한 후 이용해 주세요.`,
    };
  }
  if (normalizedMemGender !== requiredGender) {
    return {
      allowed: false,
      requiredGender,
      reason: 'GENDER_MISMATCH',
      message: `선택하신 상품은 [${reqLabel} 회원 전용] 상품입니다.\n다른 상품을 선택해 주세요.`,
    };
  }
  return { allowed: true, requiredGender };
}

export function isKioskRetailStoreProduct(
  prod?: {
    logic_type?: string | null;
    is_bundle?: boolean | null;
    bundle_summary?: unknown[] | null;
  } | null
): boolean {
  if (!prod) return false;
  const logicUpper = String(prod.logic_type || '').trim().toUpperCase();
  if (!GUEST_PURCHASABLE_PRODUCT_LOGIC_TYPES.has(logicUpper)) {
    return false;
  }
  if (prod.is_bundle === true) {
    return false;
  }
  if (Array.isArray(prod.bundle_summary) && prod.bundle_summary.length > 0) {
    return false;
  }
  return true;
}

export interface KioskTargetGroupProductLike {
  is_target_group_exclusive?: boolean | null;
  has_deleted_target_group?: boolean | null;
  target_group_ids?: readonly number[] | null;
  target_group_names?: readonly string[] | null;
  meta_data?: Record<string, unknown> | string | null;
}

export function isKioskTargetGroupExclusiveProduct(
  prod?: KioskTargetGroupProductLike | null
): boolean {
  if (!prod) return false;
  if (prod.is_target_group_exclusive === true) return true;
  if (prod.has_deleted_target_group === true) return true;
  if (Array.isArray(prod.target_group_ids) && prod.target_group_ids.length > 0) return true;
  if (Array.isArray(prod.target_group_names) && prod.target_group_names.length > 0) return true;
  let metaObj: Record<string, unknown> | null = null;
  if (prod.meta_data && typeof prod.meta_data === 'object' && !Array.isArray(prod.meta_data)) {
    metaObj = prod.meta_data;
  } else if (typeof prod.meta_data === 'string' && prod.meta_data.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(prod.meta_data);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metaObj = parsed as Record<string, unknown>;
      }
    } catch {
      metaObj = null;
    }
  }
  if (metaObj) {
    const rawUids = metaObj.target_group_uids;
    if (Array.isArray(rawUids) && rawUids.some((u) => typeof u === 'string' && u.trim().length > 0)) {
      return true;
    }
  }
  return false;
}

/**
 * [W3-A02] 키오스크 회원 변경·신규가입·이전단계 복귀 시 선택된 대상 단체 전용 상품의 구매 자격을 Fail-Closed 선검증한다.
 */
export function evaluateKioskTargetGroupEligibility(
  prod: KioskTargetGroupProductLike | null | undefined,
  opts: {
    isAuthenticated: boolean;
    memberGroupId?: number | string | null;
  }
): {
  allowed: boolean;
  reason?: 'AUTH_REQUIRED' | 'DELETED_GROUP_LOCKED' | 'GROUP_MISMATCH';
  message?: string;
} {
  if (!prod || !isKioskTargetGroupExclusiveProduct(prod)) {
    return { allowed: true };
  }
  const allowedIds = Array.isArray(prod.target_group_ids)
    ? prod.target_group_ids
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    : [];
  // Why(W1-05): 삭제된 단체만 연결되어 활성 대상 단체가 0건인 잠금 상품은 비회원에게 불필요한 로그인을
  // 유도하지 않도록 인증 여부와 무관하게 즉시 DELETED_GROUP_LOCKED로 Fail-Closed 차단한다.
  if (allowedIds.length === 0) {
    return {
      allowed: false,
      reason: 'DELETED_GROUP_LOCKED',
      message: '소속 단체 자격이 확인되지 않아 해당 단체 전용 상품을 이용할 수 없습니다. 다른 상품을 선택해 주세요.',
    };
  }
  if (!opts.isAuthenticated) {
    return {
      allowed: false,
      reason: 'AUTH_REQUIRED',
      message: '선택하신 상품은 지정 단체 전용 상품입니다. 해당 단체 소속 회원 인증 후 이용해 주세요.',
    };
  }
  const memberGid = Number(opts.memberGroupId);
  if (!Number.isInteger(memberGid) || memberGid <= 0 || !allowedIds.includes(memberGid)) {
    const groupLabel =
      Array.isArray(prod.target_group_names) && prod.target_group_names.length > 0
        ? `[${prod.target_group_names.join(', ')}] `
        : '';
    return {
      allowed: false,
      reason: 'GROUP_MISMATCH',
      message: `선택하신 상품은 ${groupLabel}단체 소속 회원 전용입니다. 다른 상품을 선택해 주세요.`,
    };
  }
  return { allowed: true };
}

/**
 * [W3-A04] Par3 화면 내 대표자 인증 완료 시에도 최신 대표자 member_no를 추출해 단체 전용 상품 재조회를 트리거한다.
 */
export function resolveEffectivePar3LeaderMemberNo(
  propMemberNo: string | null | undefined,
  players: ReadonlyArray<{ id: string; is_member?: boolean; member_no?: string | null }>
): string | undefined {
  // Why(NP-09): 화면 내에서 초기 대표자(propMemberNo)를 삭제하고 타 회원으로 교체한 경우에도
  // players 목록이 존재하면 현재 LEADER 슬롯 기준으로 상품 카탈로그를 재조회한다.
  if (players.length > 0) {
    const leader = players.find((p) => p.id === 'LEADER' && p.is_member);
    const fromPlayer = String(leader?.member_no || '').trim();
    return fromPlayer || undefined;
  }
  const fromProp = String(propMemberNo || '').trim();
  return fromProp || undefined;
}

export function formatKioskTargetGroupBadge(
  prod?: KioskTargetGroupProductLike | null
): string | null {
  if (!isKioskTargetGroupExclusiveProduct(prod)) return null;
  const names = Array.isArray(prod?.target_group_names)
    ? prod.target_group_names
        .map((n) => String(n || '').trim())
        .filter((n) => n.length > 0)
    : [];
  if (names.length === 1) return `🏢 ${names[0]} 전용`;
  if (names.length > 1) return `🏢 ${names[0]} 외 ${names.length - 1}`;
  return '🏢 단체 전용';
}

export function isKioskGuestPurchasableProduct(
  prod?: {
    logic_type?: string | null;
    is_bundle?: boolean | null;
    bundle_summary?: unknown[] | null;
    target_gender?: string | null;
    is_target_group_exclusive?: boolean | null;
    target_group_ids?: readonly number[] | null;
    target_group_names?: readonly string[] | null;
    meta_data?: Record<string, unknown> | string | null;
    access_rules?: Record<string, unknown> | string | null;
    rules_detail?: Record<string, unknown> | string | null;
  } | null
): boolean {
  if (!isKioskRetailStoreProduct(prod)) {
    return false;
  }
  if (resolveProductRestrictedGender(prod) !== 'ALL') {
    return false;
  }
  if (isKioskTargetGroupExclusiveProduct(prod)) {
    return false;
  }
  return true;
}

export function resolveKioskProductMaxOrderQty(
  prod?: {
    logic_type?: string | null;
    is_bundle?: boolean | null;
    bundle_summary?: unknown[] | null;
    is_stock_managed?: boolean | null;
    current_stock?: number | null;
  } | null
): number {
  if (!prod) return 1;
  if (!isKioskRetailStoreProduct(prod)) {
    return 1;
  }
  if (prod.is_stock_managed === true) {
    const stock =
      typeof prod.current_stock === 'number' && Number.isFinite(prod.current_stock)
        ? Math.floor(prod.current_stock)
        : 0;
    return Math.max(0, Math.min(99, stock));
  }
  return 99;
}

export function clampKioskProductOrderQty(
  prod?: Parameters<typeof resolveKioskProductMaxOrderQty>[0],
  requestedQty: number = 1
): number {
  const maxQty = resolveKioskProductMaxOrderQty(prod);
  if (maxQty <= 0) return 0;
  const parsed = Math.floor(Number(requestedQty));
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(maxQty, parsed);
}

export function resolveKioskProductImageUrl(
  prod?: {
    image_url?: string | null;
    meta_data?: Record<string, unknown> | null;
  } | null,
  apiBaseUrl?: string | null
): string | null {
  if (!prod) return null;
  let raw = typeof prod.image_url === 'string' ? prod.image_url.trim() : '';
  const meta = prod.meta_data && typeof prod.meta_data === 'object' ? prod.meta_data : null;
  if (!raw && meta) {
    const rawImages = meta.images;
    if (Array.isArray(rawImages)) {
      for (const candidate of rawImages) {
        if (typeof candidate === 'string' && candidate.trim()) {
          raw = candidate.trim();
          break;
        }
      }
    }
    if (!raw && typeof meta.image_url === 'string' && meta.image_url.trim()) {
      raw = meta.image_url.trim();
    }
    if (!raw && typeof meta.thumbnail_url === 'string' && meta.thumbnail_url.trim()) {
      raw = meta.thumbnail_url.trim();
    }
  }
  if (!raw) return null;
  if (
    raw.startsWith('http://') ||
    raw.startsWith('https://') ||
    raw.startsWith('data:') ||
    raw.startsWith('./') ||
    raw.startsWith('../') ||
    raw.startsWith('/demo-products/')
  ) {
    return raw;
  }
  if (raw.startsWith('/static/') && apiBaseUrl) {
    const cleanOrigin = apiBaseUrl.replace(/\/api\/?$/, '').replace(/\/+$/, '');
    if (cleanOrigin) {
      return `${cleanOrigin}${raw}`;
    }
  }
  return raw;
}

export function resolveKioskRetailSubCategoryLabel(
  prod?: {
    logic_type?: string | null;
    meta_data?: Record<string, unknown> | null;
  } | null
): { label: string; kind: 'FNB' | 'GOODS' } {
  const lt = String(prod?.logic_type || '').trim().toUpperCase();
  const sub = String(prod?.meta_data?.sub_type || '').trim().toUpperCase();
  if (lt === 'FNB' || lt === 'F&B' || sub === 'FNB' || sub === 'F&B') {
    return { label: '음료 · 간식', kind: 'FNB' };
  }
  return { label: '프로샵 용품', kind: 'GOODS' };
}

export function requiresMemberAuthForKioskProduct(
  prod?: Parameters<typeof isKioskGuestPurchasableProduct>[0]
): boolean {
  return !isKioskGuestPurchasableProduct(prod);
}

export interface AutoFallbackDisplayCategory<T> {
  category_id: number;
  name: string;
  sort_order: number;
  items: T[];
}

/**
 * 데모 모드 또는 어드민 POS 판매 탭(display_category)이 0건인 초기 미설정 매장에서만 사용하는
 * `logic_type` 기반 자동 유형별 상단 탭 폴백 빌더.
 * - Why: 실매장에 POS 판매 탭이 1개 이상 설정된 경우에는 점주가 의도적으로 미배치한 상품을
 *        임의 노출하지 않기 위해 이 폴백을 호출하지 않는다.
 */
export function buildAutoFallbackKioskDisplayCategories<
  T extends { prod_cd?: string; logic_type?: string | null }
>(products: ReadonlyArray<T>): Array<AutoFallbackDisplayCategory<T>> {
  const buckets: Array<{ id: number; name: string; order: number; items: T[] }> = [
    { id: -101, name: '회원권', order: 1, items: [] },
    { id: -102, name: '쿠폰 · 횟수권', order: 2, items: [] },
    { id: -103, name: '레슨권', order: 3, items: [] },
    { id: -104, name: '기타 상품', order: 4, items: [] },
  ];

  for (const prod of products) {
    const lt = String(prod.logic_type || '').trim().toUpperCase();
    if (lt === 'COUNT' || lt === 'COUPON' || lt === 'TICKET' || lt === 'TIME') {
      buckets[1].items.push(prod);
    } else if (lt === 'LESSON') {
      buckets[2].items.push(prod);
    } else if (
      GUEST_PURCHASABLE_PRODUCT_LOGIC_TYPES.has(lt) ||
      lt === 'SERVICE' ||
      lt === 'PRODUCT'
    ) {
      buckets[3].items.push(prod);
    } else {
      buckets[0].items.push(prod);
    }
  }

  return buckets
    .filter((b) => b.items.length > 0)
    .map((b) => ({
      category_id: b.id,
      name: b.name,
      sort_order: b.order,
      items: b.items,
    }));
}

export interface KioskCartProductLike {
  prod_cd: string;
  prod_nm: string;
  standard_price: number;
  sale_price?: number;
  logic_type?: string | null;
  is_bundle?: boolean | null;
  bundle_summary?: unknown[] | null;
  target_gender?: string | null;
  is_target_group_exclusive?: boolean | null;
  target_group_ids?: readonly number[] | null;
  target_group_names?: readonly string[] | null;
  access_rules?: Record<string, unknown> | string | null;
  rules_detail?: Record<string, unknown> | string | null;
  is_stock_managed?: boolean | null;
  current_stock?: number | null;
  vat_yn?: string | null;
  business_unit_type?: string | null;
  business_merchant_id?: string | null;
  pro_id?: string | number | null;
  meta_data?: Record<string, unknown> | null;
}

export interface KioskCartLine<T extends KioskCartProductLike = KioskCartProductLike> {
  product: T;
  quantity: number;
}

export function getKioskProductMerchantKey(
  prod?: {
    business_unit_type?: string | null;
    business_merchant_id?: string | null;
    pro_id?: string | number | null;
  } | null
): string {
  const unit = String(prod?.business_unit_type || 'MAIN').trim().toUpperCase() || 'MAIN';
  const merchant = String(prod?.business_merchant_id || 'MAIN').trim().toUpperCase() || 'MAIN';
  const pro =
    prod?.pro_id !== undefined && prod?.pro_id !== null && String(prod.pro_id).trim() !== ''
      ? String(prod.pro_id).trim()
      : '';
  return `${unit}::${merchant}::${pro}`;
}

export function getKioskProductVatKey(
  prod?: {
    vat_yn?: string | null;
  } | null
): 'Y' | 'N' {
  return String(prod?.vat_yn || 'Y').trim().toUpperCase() === 'N' ? 'N' : 'Y';
}

/**
 * [H-09 SSOT] 백엔드/캐시에서 소수형(0.1 = 10%) 또는 백분율(10 = 10%)로 전달되는 등급 할인율을
 * 일관된 백분율(0~100)로 정규화하여 LockerExtend·ProductShop·PaymentTerminal·KioskApp 금액을 100% 일치시킨다.
 */
export function normalizeKioskDiscountRatePercent(raw?: number | string | null): number {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const pct = n < 1 ? n * 100 : n;
  return Math.min(100, Math.max(0, pct));
}

export function resolveKioskProductUnitPrice(prod: {
  standard_price?: number | null;
  sale_price?: number | null;
}): number {
  const sale = Number(prod.sale_price ?? 0);
  if (Number.isFinite(sale) && sale > 0) return sale;
  const std = Number(prod.standard_price ?? 0);
  return Number.isFinite(std) && std > 0 ? std : 0;
}

export function canAddProductToKioskCart<T extends KioskCartProductLike>(
  cart: ReadonlyArray<KioskCartLine<T>>,
  prod: T
): {
  allowed: boolean;
  reason?: 'NOT_RETAIL' | 'SOLD_OUT' | 'MAX_STOCK' | 'MERCHANT_MISMATCH' | 'VAT_MISMATCH';
  message?: string;
} {
  if (!isKioskRetailStoreProduct(prod)) {
    return {
      allowed: false,
      reason: 'NOT_RETAIL',
      message: '장바구니에는 일반 현물·음료 상품만 담을 수 있습니다.',
    };
  }
  const maxQty = resolveKioskProductMaxOrderQty(prod);
  if (maxQty <= 0) {
    return {
      allowed: false,
      reason: 'SOLD_OUT',
      message: '현재 품절(재고 소진)된 상품입니다.',
    };
  }
  const existing = cart.find((line) => line.product.prod_cd === prod.prod_cd);
  const nextQty = (existing?.quantity || 0) + 1;
  if (nextQty > maxQty) {
    return {
      allowed: false,
      reason: 'MAX_STOCK',
      message: `현재 재고 한도(최대 ${maxQty}개)까지 이미 담겨 있습니다.`,
    };
  }
  if (cart.length > 0) {
    const anchorKey = getKioskProductMerchantKey(cart[0].product);
    const candidateKey = getKioskProductMerchantKey(prod);
    if (anchorKey !== candidateKey) {
      return {
        allowed: false,
        reason: 'MERCHANT_MISMATCH',
        message: '결제 단말기(사업자)가 다른 상품은 장바구니에 함께 담을 수 없습니다.\n별도로 결제해 주세요.',
      };
    }
    // Why: VAN 승인·자동 망취소 전문이 단일 isTaxFree/vat 기준이므로 과세·면세 혼입을 원천 차단한다.
    const anchorVat = getKioskProductVatKey(cart[0].product);
    const candidateVat = getKioskProductVatKey(prod);
    if (anchorVat !== candidateVat) {
      return {
        allowed: false,
        reason: 'VAT_MISMATCH',
        message: '과세 상품과 면세 상품은 장바구니에 함께 담을 수 없습니다.\n별도로 결제해 주세요.',
      };
    }
  }
  return { allowed: true };
}

/**
 * 품목별 할인 정밀 안분 (불변식: ∀i, 0 <= disc[i] <= gross[i] && Σ disc[i] == min(totalDiscount, Σ gross))
 */
export function allocateKioskCartDiscounts(
  grossAmounts: ReadonlyArray<number>,
  totalDiscount: number
): number[] {
  const safeGross = grossAmounts.map((g) => Math.max(0, Math.floor(Number(g) || 0)));
  const origTotal = safeGross.reduce((acc, v) => acc + v, 0);
  const targetDisc = Math.min(Math.max(0, Math.floor(Number(totalDiscount) || 0)), origTotal);
  if (safeGross.length === 0 || targetDisc <= 0 || origTotal <= 0) {
    return safeGross.map(() => 0);
  }
  const discs = safeGross.map((gross) =>
    Math.min(gross, Math.round(targetDisc * (gross / origTotal)))
  );
  let residual = targetDisc - discs.reduce((acc, v) => acc + v, 0);
  if (residual > 0) {
    for (let i = discs.length - 1; i >= 0 && residual > 0; i -= 1) {
      const room = safeGross[i] - discs[i];
      if (room <= 0) continue;
      const add = Math.min(residual, room);
      discs[i] += add;
      residual -= add;
    }
  } else if (residual < 0) {
    let excess = -residual;
    for (let i = discs.length - 1; i >= 0 && excess > 0; i -= 1) {
      if (discs[i] <= 0) continue;
      const sub = Math.min(excess, discs[i]);
      discs[i] -= sub;
      excess -= sub;
    }
  }
  return discs;
}

/**
 * 결제창/회원인증에서 상점으로 복귀해 최신 카탈로그가 재조회되었을 때
 * 보존된 장바구니 품목의 가격·재고·채널·판매활성·사업자·과세구분을 최신 스냅샷으로 재동기화한다.
 */
function isCartMetaWithinKstSaleWindow(
  meta: Record<string, unknown> | null | undefined,
  now: Date = new Date()
): boolean {
  if (!meta || typeof meta !== 'object') return true;
  const kstParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = kstParts.find((p) => p.type === 'year')?.value || '1970';
  const m = kstParts.find((p) => p.type === 'month')?.value || '01';
  const d = kstParts.find((p) => p.type === 'day')?.value || '01';
  const todayKst = `${y}-${m}-${d}`;

  const normYmd = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const t = raw.trim();
    if (!t) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
    return 'INVALID';
  };
  const s = normYmd(meta.sale_start_dt);
  const e = normYmd(meta.sale_end_dt);
  if (s === 'INVALID' || e === 'INVALID') return false;
  if (s && e && s > e) return false;
  if (s && todayKst < s) return false;
  if (e && todayKst > e) return false;
  return true;
}

export function reconcileKioskCartWithProducts<
  T extends KioskCartProductLike & {
    use_yn?: string | null;
    access_rules?: Record<string, unknown> | null;
    sales_channels?: string[] | null;
  },
>(
  cart: ReadonlyArray<KioskCartLine<T>>,
  latestProducts: ReadonlyArray<T>,
  now?: Date
): KioskCartLine<T>[] {
  if (cart.length === 0) return [];
  const latestByCode = new Map<string, T>();
  for (const prod of latestProducts) {
    if (prod?.prod_cd) latestByCode.set(prod.prod_cd, prod);
  }
  const reconciled: KioskCartLine<T>[] = [];
  let anchorMerchant: string | null = null;
  let anchorVat: 'Y' | 'N' | null = null;

  for (const line of cart) {
    const fresh = latestByCode.get(line.product.prod_cd);
    if (!fresh) continue;
    if (String(fresh.use_yn ?? 'Y').trim().toUpperCase() === 'N') continue;
    if (!isKioskChannelProduct(fresh)) continue;
    if (!isKioskRetailStoreProduct(fresh)) continue;
    // Why(HGH-23): 자정 경과 등으로 판매기간이 종료/예정된 현물 상품은 장바구니 재동기화 시 즉시 제거한다.
    if (!isCartMetaWithinKstSaleWindow(fresh.meta_data as Record<string, unknown> | undefined, now)) continue;
    if (fresh.meta_data && fresh.meta_data.is_price_open === true) continue;
    const maxQty = resolveKioskProductMaxOrderQty(fresh);
    if (maxQty <= 0) continue;
    const merchantKey = getKioskProductMerchantKey(fresh);
    const vatKey = getKioskProductVatKey(fresh);
    if (anchorMerchant === null) {
      anchorMerchant = merchantKey;
      anchorVat = vatKey;
    } else if (merchantKey !== anchorMerchant || vatKey !== anchorVat) {
      continue;
    }
    const safeQty = Math.max(1, Math.min(maxQty, Math.floor(Number(line.quantity) || 1)));
    reconciled.push({ product: fresh, quantity: safeQty });
  }
  return reconciled;
}

export function summarizeKioskCart<T extends KioskCartProductLike>(
  cart: ReadonlyArray<KioskCartLine<T>>,
  discountRate: number = 0
): {
  totalQty: number;
  totalBaseAmount: number;
  eligibleGradeBase: number;
  totalDiscountedAmount: number;
  requiresMemberAuth: boolean;
  summaryProductName: string;
  vatYn: 'Y' | 'N';
  specSummaryLine: string;
} {
  if (cart.length === 0) {
    return {
      totalQty: 0,
      totalBaseAmount: 0,
      eligibleGradeBase: 0,
      totalDiscountedAmount: 0,
      requiresMemberAuth: false,
      summaryProductName: '',
      vatYn: 'Y',
      specSummaryLine: '',
    };
  }
  let totalQty = 0;
  let totalBaseAmount = 0;
  let eligibleGradeBase = 0;
  let requiresMemberAuth = false;
  let allTaxFree = true;
  const parts: string[] = [];

  for (const line of cart) {
    const qty = Math.max(1, Math.min(99, Math.floor(Number(line.quantity) || 1)));
    const unit = resolveKioskProductUnitPrice(line.product);
    const lineAmt = unit * qty;
    totalQty += qty;
    totalBaseAmount += lineAmt;
    if (!isKioskTargetGroupExclusiveProduct(line.product)) {
      eligibleGradeBase += lineAmt;
    }
    if (requiresMemberAuthForKioskProduct(line.product)) {
      requiresMemberAuth = true;
    }
    if (String(line.product.vat_yn || 'Y').trim().toUpperCase() !== 'N') {
      allTaxFree = false;
    }
    const nm =
      (line.product.meta_data && typeof line.product.meta_data.display_nm === 'string'
        ? line.product.meta_data.display_nm
        : '') || line.product.prod_nm;
    parts.push(`${nm} ×${qty}`);
  }

  const safeRate =
    typeof discountRate === 'number' && Number.isFinite(discountRate)
      ? Math.min(100, Math.max(0, discountRate))
      : 0;
  // Why(TargetGroup SSOT): 단체 전용 상품은 백엔드 purchase_kiosk_cart와 동일하게 등급할인 대상 합산에서 제외한다.
  const gradeDisc = safeRate > 0 && eligibleGradeBase > 0 ? Math.round(eligibleGradeBase * (safeRate / 100)) : 0;
  const totalDiscountedAmount = Math.max(0, totalBaseAmount - gradeDisc);

  const first = cart[0].product;
  const firstNm =
    (first.meta_data && typeof first.meta_data.display_nm === 'string'
      ? first.meta_data.display_nm
      : '') || first.prod_nm;
  const summaryProductName =
    cart.length === 1 ? firstNm : `${firstNm} 외 ${cart.length - 1}건`;

  return {
    totalQty,
    totalBaseAmount,
    eligibleGradeBase,
    totalDiscountedAmount,
    requiresMemberAuth,
    summaryProductName,
    vatYn: allTaxFree ? 'N' : 'Y',
    specSummaryLine: `${parts.join(' · ')} · 결제 후 카운터 수령`,
  };
}

// -----------------------------------------------------------------------------
// 단체 전용 상품 최상단 안정 정렬 및 버킷/컨텍스트별 스마트 폴백 정책 SSOT
// -----------------------------------------------------------------------------

export type KioskExclusivePolicyProductLike = KioskTargetGroupProductLike & {
  logic_type?: string | null;
  target_gender?: string | null;
  pro_id?: string | number | null;
  designated_pro_id?: string | number | null;
  allowed_zones?: readonly string[] | string | null;
  access_rules?: Record<string, unknown> | string | null;
  rules_detail?: Record<string, unknown> | string | null;
  is_sold_out?: boolean | null;
  is_stock_managed?: boolean | null;
  current_stock?: number | null;
  is_usable_now?: boolean | null;
  allow_guest_package_walkin?: boolean | null;
  days?: number | null;
  total_count?: number | null;
};

/**
 * 단체 전용 상품을 기존 내부 순서를 보존(Stable Sort)한 채 최상단으로 정렬한다.
 */
export function prioritizeKioskTargetGroupProducts<T extends KioskTargetGroupProductLike>(
  items: readonly T[]
): T[] {
  if (!items.length) return [];
  const exclusive: T[] = [];
  const regular: T[] = [];
  for (const item of items) {
    if (isKioskTargetGroupExclusiveProduct(item)) {
      exclusive.push(item);
    } else {
      regular.push(item);
    }
  }
  return [...exclusive, ...regular];
}

/**
 * 단일 컨텍스트(일일타석 선택 타석 기준 / 라카 선택 구역 기준 등)에서
 * - 항상(OFF 포함) 단체 전용 상품을 최상단 정렬하고,
 * - preferExclusiveProducts === true 이며 적격 전용 상품이 1건 이상일 때만 일반 상품을 숨긴다.
 * - 적격 전용 상품이 0건이면 스마트 폴백으로 일반 상품을 유지한다.
 */
export function applyKioskTargetGroupCatalogPolicy<T extends KioskTargetGroupProductLike>(
  items: readonly T[],
  opts: {
    preferExclusiveProducts: boolean;
    isItemEligibleForFallback?: (item: T) => boolean;
  }
): T[] {
  const ordered = prioritizeKioskTargetGroupProducts(items);
  if (!opts.preferExclusiveProducts) return ordered;

  const isEligible = opts.isItemEligibleForFallback ?? (() => true);
  const hasEligibleExclusive = ordered.some(
    (item) => isKioskTargetGroupExclusiveProduct(item) && isEligible(item)
  );
  if (!hasEligibleExclusive) {
    return ordered;
  }
  return ordered.filter((item) => isKioskTargetGroupExclusiveProduct(item));
}

function _extractBucketProId(prod: KioskExclusivePolicyProductLike): string {
  const rules = parseJsonObjectSafe(prod.access_rules ?? prod.rules_detail);
  const meta = parseJsonObjectSafe(prod.meta_data);
  const candidates = [
    prod.designated_pro_id,
    prod.pro_id,
    rules.designated_pro_id,
    rules.pro_id,
    meta.designated_pro_id,
    meta.pro_id,
  ];
  for (const c of candidates) {
    const clean = String(c ?? '').trim();
    if (clean) return clean;
  }
  return '__ANY__';
}

function _extractBucketRentalZones(prod: KioskExclusivePolicyProductLike): Set<string> {
  const rules = parseJsonObjectSafe(prod.access_rules ?? prod.rules_detail);
  const raw = rules.allowed_zones ?? prod.allowed_zones;
  const tokens: string[] = [];
  if (typeof raw === 'string') {
    tokens.push(...raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  } else if (Array.isArray(raw)) {
    tokens.push(...raw.map((s) => String(s ?? '').trim().toUpperCase()).filter(Boolean));
  }
  if (tokens.length === 0 || tokens.includes('ALL')) {
    return new Set();
  }
  return new Set(tokens);
}

const _FACILITY_BAY_ALIAS_TOKENS = new Set([
  'BAY',
  'BAT',
  'TEEBOX',
  'TEE_BOX',
  'MAIN',
  'ALL',
  'GENERAL',
  'PRACTICE',
  'DRIVING',
  '전체',
  '타석',
]);

function _isBucketWayAWalkinPackage(prod: KioskExclusivePolicyProductLike): boolean {
  const meta = parseJsonObjectSafe(prod.meta_data);
  const candidates = [prod.allow_guest_package_walkin, meta.allow_guest_package_walkin];
  for (const c of candidates) {
    if (c === true) return true;
    if (typeof c === 'string') {
      const up = c.trim().toUpperCase();
      if (up === 'TRUE' || up === '1' || up === 'Y' || up === 'YES') return true;
    }
  }
  return false;
}

function _isProductSoldOutForSuppression(prod: KioskExclusivePolicyProductLike): boolean {
  if (prod.is_sold_out === true) return true;
  if (
    prod.is_stock_managed === true &&
    prod.current_stock !== undefined &&
    prod.current_stock !== null &&
    Number.isFinite(Number(prod.current_stock)) &&
    Number(prod.current_stock) <= 0
  ) {
    return true;
  }
  return false;
}

function _collectFacilityTokens(raw: unknown, out: string[]): void {
  if (typeof raw === 'string') {
    out.push(...raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  } else if (Array.isArray(raw)) {
    out.push(...raw.map((s) => String(s ?? '').trim().toUpperCase()).filter(Boolean));
  }
}

function _extractPolicyFacilityScope(prod: KioskExclusivePolicyProductLike): string {
  if (_isBucketWayAWalkinPackage(prod)) return 'WAY_A_PKG';
  const lt = String(prod.logic_type || '').trim().toUpperCase();
  const rules = parseJsonObjectSafe(prod.access_rules ?? prod.rules_detail);
  // Why(R2-M01): extractProductAllowedCategories는 || 단락 평가 및 합성 기본값 ['BAY'] 반환으로
  // 최상위 allowed_zones=['PAR3'] 단독 상품이 'BOTH'로 오분류되므로 백엔드와 동일하게 4개 소스를 독립 순회한다.
  const tokens: string[] = [];
  _collectFacilityTokens(rules.allowed_scheduler_categories, tokens);
  _collectFacilityTokens(rules.allowed_categories, tokens);
  _collectFacilityTokens(rules.allowed_zones, tokens);
  _collectFacilityTokens(prod.allowed_zones, tokens);

  let hasPar3 = lt === 'PAR3';
  let hasBay = false;
  for (const tok of tokens) {
    if (!tok) continue;
    if (tok === 'PAR3' || tok === 'GOLF_PAR3' || tok.startsWith('PAR3-') || tok.startsWith('PAR3_')) {
      hasPar3 = true;
    } else if (
      _FACILITY_BAY_ALIAS_TOKENS.has(tok) ||
      tok.startsWith('BAY-') ||
      tok.startsWith('BAY_') ||
      tok.startsWith('BAT-') ||
      tok.startsWith('BAT_') ||
      /^(B?\d+F|\d+층|B\d+)$/.test(tok)
    ) {
      hasBay = true;
    }
  }
  if (hasPar3 && hasBay) return 'BOTH';
  if (hasPar3) return 'PAR3';
  return 'BAY';
}

function _isPar3MultiUsePass(prod: KioskExclusivePolicyProductLike): boolean {
  const days = Number(prod.days ?? 0);
  const totalCnt = Number(prod.total_count ?? 0);
  return (Number.isFinite(days) && days > 0) || (Number.isFinite(totalCnt) && totalCnt > 0);
}

function _extractPolicyBucketKey(prod: KioskExclusivePolicyProductLike): string {
  const lt = String(prod.logic_type || '').trim().toUpperCase();
  if (lt === 'LESSON') return `LESSON:${_extractBucketProId(prod)}`;
  if (lt === 'PAR3') return _isPar3MultiUsePass(prod) ? 'PAR3_PASS:PAR3' : 'DAILY:PAR3';
  if (lt === 'DAILY') return `DAILY:${_extractPolicyFacilityScope(prod)}`;
  if (lt === 'PERIOD' || lt === 'COUNT' || lt === 'TIME' || lt === 'COMPLEX') {
    return `${lt}:${_extractPolicyFacilityScope(prod)}`;
  }
  return lt || 'OTHER';
}

/**
 * 비일일권(PURCHASE_PRODUCT) 탭/카탈로그용 버킷별(유형 · 시설 · 프로ID · 라카구역 · 성별 호환 · 품절/즉시이용) 정책 함수.
 * - crossTabPool이 전달되면 여러 전시 탭 횡단 집계로 억제 버킷을 판정한다.
 * - 품절(전 유형 공통) 및 즉시이용권(DAILY/PAR3/Way A)의 is_usable_now===false는 억제 트리거에서 제외한다.
 */
export function applyKioskBucketedTargetGroupCatalogPolicy<T extends KioskExclusivePolicyProductLike>(
  items: readonly T[],
  opts: {
    preferExclusiveProducts: boolean;
    memberGender?: string | null;
    crossTabPool?: readonly KioskExclusivePolicyProductLike[];
    isItemEligibleForFallback?: (item: T) => boolean;
  }
): T[] {
  const ordered = prioritizeKioskTargetGroupProducts(items);
  if (!opts.preferExclusiveProducts) return ordered;

  const pool = opts.crossTabPool ?? ordered;
  const suppressedBuckets = new Set<string>();
  let coversAllRentalZones = false;
  const exclusiveRentalZones = new Set<string>();

  for (const cand of pool) {
    if (!isKioskTargetGroupExclusiveProduct(cand)) continue;
    const genderCheck = evaluateKioskGenderEligibility(cand, {
      isAuthenticated: true,
      memberGender: opts.memberGender,
    });
    if (!genderCheck.allowed) continue;
    if (_isProductSoldOutForSuppression(cand)) continue;
    // Why(Cooldown): 재구매 보류시간(쿨타임) 중인 전용 상품은 최상단 비활성 유지 + 일반 정가 상품 폴백 노출 보장
    if ((cand as { repurchase_cooldown_active?: boolean | null }).repurchase_cooldown_active === true) continue;

    if (opts.isItemEligibleForFallback && !opts.isItemEligibleForFallback(cand as T)) {
      continue;
    }

    const lt = String(cand.logic_type || '').trim().toUpperCase();
    if ((lt === 'DAILY' || lt === 'PAR3' || _isBucketWayAWalkinPackage(cand)) && cand.is_usable_now === false) {
      continue;
    }
    if (lt === 'RENTAL') {
      const zSet = _extractBucketRentalZones(cand);
      if (zSet.size === 0) {
        coversAllRentalZones = true;
      } else {
        zSet.forEach((z) => exclusiveRentalZones.add(z));
      }
      continue;
    }
    suppressedBuckets.add(_extractPolicyBucketKey(cand));
  }

  if (suppressedBuckets.size === 0 && !coversAllRentalZones && exclusiveRentalZones.size === 0) {
    return ordered;
  }

  return ordered.filter((item) => {
    if (isKioskTargetGroupExclusiveProduct(item)) return true;
    const lt = String(item.logic_type || '').trim().toUpperCase();
    if (lt === 'RENTAL') {
      if (coversAllRentalZones) return false;
      if (exclusiveRentalZones.size === 0) return true;
      const itemZones = _extractBucketRentalZones(item);
      if (itemZones.size === 0) return true;
      for (const z of itemZones) {
        if (!exclusiveRentalZones.has(z)) return true;
      }
      return false;
    }
    return !suppressedBuckets.has(_extractPolicyBucketKey(item));
  });
}

export interface KioskRepurchaseCooldownProductLike {
  prod_cd?: string | null;
  prod_nm?: string | null;
  repurchase_cooldown_min?: number | null;
  repurchase_cooldown_active?: boolean | null;
  repurchase_cooldown_until?: string | null;
  repurchase_cooldown_until_label?: string | null;
  repurchase_cooldown_remaining_min?: number | null;
  repurchase_cooldown_reason?: string | null;
  meta_data?: Record<string, unknown> | null;
}

export function extractKioskProductCooldownMin(
  prod: KioskRepurchaseCooldownProductLike | null | undefined
): number {
  if (!prod) return 0;
  const direct = Number(prod.repurchase_cooldown_min);
  if (Number.isInteger(direct) && direct > 0) return direct;
  const rawMeta = prod.meta_data && typeof prod.meta_data === 'object' ? prod.meta_data : {};
  const metaVal = Number(rawMeta.repurchase_cooldown_min);
  if (Number.isInteger(metaVal) && metaVal > 0) return metaVal;
  return 0;
}

export function formatKioskCooldownDurationLabel(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    return `${minutes / 60}시간`;
  }
  return `${minutes}분`;
}

export function evaluateKioskRepurchaseCooldown(
  prod: KioskRepurchaseCooldownProductLike | null | undefined,
  opts: { isAuthenticated: boolean; now?: Date }
): {
  allowed: boolean;
  cooldownMin: number;
  reason?: 'AUTH_REQUIRED' | 'COOLDOWN_ACTIVE';
  badgeLabel?: string;
  message?: string;
} {
  const cooldownMin = extractKioskProductCooldownMin(prod);
  if (cooldownMin <= 0) {
    return { allowed: true, cooldownMin: 0 };
  }
  if (!opts.isAuthenticated) {
    return {
      allowed: false,
      cooldownMin,
      reason: 'AUTH_REQUIRED',
      badgeLabel: `⏳ 재구매 ${formatKioskCooldownDurationLabel(cooldownMin)} 제한 · 회원 전용`,
      message: '재구매 보류시간이 설정된 상품은 회원 인증 후 구매할 수 있습니다.',
    };
  }
  if (prod?.repurchase_cooldown_active === true) {
    // 클라이언트 시계 기준 해제 시각이 이미 경과했다면 서버 실시간 재검증으로 위임
    if (prod.repurchase_cooldown_until) {
      const untilMs = Date.parse(prod.repurchase_cooldown_until);
      const nowMs = (opts.now ?? new Date()).getTime();
      if (Number.isFinite(untilMs) && nowMs >= untilMs) {
        return { allowed: true, cooldownMin };
      }
    }
    const label = prod.repurchase_cooldown_until_label || '';
    const remMin = Number(prod.repurchase_cooldown_remaining_min || 0);
    const badgeLabel = label
      ? remMin > 0
        ? `⏳ ${label} 이후 재구매 가능 (${remMin}분 남음)`
        : `⏳ ${label} 이후 재구매 가능`
      : `⏳ 재구매 보류 중`;
    return {
      allowed: false,
      cooldownMin,
      reason: 'COOLDOWN_ACTIVE',
      badgeLabel,
      message:
        prod.repurchase_cooldown_reason ||
        `재구매 보류시간(${formatKioskCooldownDurationLabel(cooldownMin)}) 중입니다. 잠시 후 다시 시도해 주세요.`,
    };
  }
  return { allowed: true, cooldownMin };
}




