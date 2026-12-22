import type { Product } from '../services/api';

function parseMetaSafe(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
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

function isTruthyFlag(val: unknown): boolean {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    const up = val.trim().toUpperCase();
    return up === 'TRUE' || up === '1' || up === 'Y' || up === 'YES';
  }
  return false;
}

/**
 * Way A: 비회원 워크인 일일타석+숏게임 패키지 여부 판별
 * (COMPLEX 상품에 meta_data.allow_guest_package_walkin = true가 설정된 경우)
 */
export function isKioskGuestWalkinPackage(prod?: Product | null): boolean {
  if (!prod) return false;
  if (prod.allow_guest_package_walkin === true) return true;
  const meta = parseMetaSafe(prod.meta_data);
  return isTruthyFlag(meta.allow_guest_package_walkin);
}

const KIOSK_BAY_ALIAS_TOKENS = new Set([
  'BAY',
  'BAT',
  'TEEBOX',
  'TEE_BOX',
  'MAIN',
  'ALL',
  'GENERAL',
  '전체',
  '타석',
]);

function isKioskBayZoneToken(raw: string): boolean {
  const token = raw.trim().toUpperCase();
  if (!token) return false;
  if (KIOSK_BAY_ALIAS_TOKENS.has(token)) return true;
  if (
    token.startsWith('BAY-') ||
    token.startsWith('BAY_') ||
    token.startsWith('BAT-') ||
    token.startsWith('BAT_')
  ) {
    return true;
  }
  return /^(B?\d+F|\d+층|B\d+)$/.test(token);
}

function hasValidLinkedMemberPrice(val: unknown): boolean {
  if (val === undefined || val === null || typeof val === 'boolean') return false;
  if (typeof val === 'string' && val.trim() === '') return false;
  const num = Number(val);
  return Number.isFinite(num) && num >= 0;
}

/**
 * 숏게임(PAR3) 전용 일일권 여부 판별 — 타석 일일권 배정 탭에서 숏게임 단독 일일권을 분리
 */
export function isKioskShortgameDailyOnlyProduct(prod?: Product | null): boolean {
  if (!prod) return false;
  const lt = String(prod.logic_type || '').trim().toUpperCase();
  if (lt === 'PAR3') {
    // Why(P0-6 / DET-08): 1회성 PAR3 워크인 입장권(기간·횟수 미설정 또는 숏게임 워크인 메타 보유)은
    // 일반 상품 구매(ProductShop) 역류를 차단하되, 기간권(days>0)·횟수권(total_count>0) 형태의
    // 파3 정기권/쿠폰은 TIME_SLOT·BALL_DISPENSER 매장 구매 탭 노출을 보존한다.
    const hasPassTerm =
      Number(prod.days || 0) > 0 || Number(prod.total_count || 0) > 0;
    const meta = parseMetaSafe(prod.meta_data);
    const hasWalkinMeta =
      hasValidLinkedMemberPrice(prod.linked_member_price) ||
      hasValidLinkedMemberPrice(meta.linked_member_price) ||
      Boolean(String(prod.shortgame_label || meta.shortgame_label || '').trim());
    return !hasPassTerm || hasWalkinMeta;
  }
  if (lt !== 'DAILY') return false;
  const rules = parseMetaSafe(prod.access_rules || prod.rules_detail);
  // Why(Zero-Regression H-4): 빈 배열([]) 단락으로 후속 키가 누락되거나 allowed_zones의 BAY/층수 토큰이 빠지지 않도록 3개 배열을 모두 병합한다.
  const rawCats: unknown[] = [
    ...(Array.isArray(rules.allowed_categories) ? rules.allowed_categories : []),
    ...(Array.isArray(rules.allowed_scheduler_categories) ? rules.allowed_scheduler_categories : []),
    ...(Array.isArray(rules.allowed_zones) ? rules.allowed_zones : []),
  ];
  const cats = rawCats.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
  const hasBayToken = cats.some(isKioskBayZoneToken);
  if (cats.includes('PAR3') && !hasBayToken) {
    return true;
  }
  const meta = parseMetaSafe(prod.meta_data);
  const hasSgMeta =
    hasValidLinkedMemberPrice(prod.linked_member_price) ||
    hasValidLinkedMemberPrice(meta.linked_member_price) ||
    Boolean(String(prod.shortgame_label || meta.shortgame_label || '').trim());
  return hasSgMeta && !hasBayToken;
}

/**
 * Way A 복합 패키지의 타석 배정 시간(분) 추출 — 부모 duration_min이 0이면 BAY 하위 상품 duration_min 사용
 */
export function resolveKioskWalkinPackageBayDurationMin(
  prod?: Product | null,
  fallbackMin: number = 60
): number {
  if (!prod) return fallbackMin;
  // Why(H-01): 영업 마감 단축 승인 시 KioskApp이 최상위 prod.duration_min = maxUserMin으로 덮어쓰므로,
  // 부모에 양수 duration_min이 명시되어 있으면 bundle_items 원래 시간보다 최우선 존중한다.
  const direct = prod.duration_min ?? prod.durationMin ?? prod.time_min ?? 0;
  if (Number.isFinite(Number(direct)) && Number(direct) > 0) {
    return Math.floor(Number(direct));
  }
  if (isKioskGuestWalkinPackage(prod) && Array.isArray(prod.bundle_items)) {
    for (const bi of prod.bundle_items) {
      const childRules = parseMetaSafe(bi.child_access_rules);
      const rawCats: unknown[] = [
        ...(Array.isArray(childRules.allowed_categories) ? childRules.allowed_categories : []),
        ...(Array.isArray(childRules.allowed_scheduler_categories) ? childRules.allowed_scheduler_categories : []),
        ...(Array.isArray(childRules.allowed_zones) ? childRules.allowed_zones : []),
      ];
      const cats = rawCats.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
      const isPar3Child = cats.includes('PAR3') && !cats.some(isKioskBayZoneToken);
      const childDur = Number(
        (bi as { child_duration_min?: number | null; duration_min?: number | null }).child_duration_min ??
          (bi as { duration_min?: number | null }).duration_min ??
          (childRules.duration_min as number | undefined) ??
          0
      );
      if (!isPar3Child && Number.isFinite(childDur) && childDur > 0) {
        return Math.floor(childDur);
      }
    }
  }
  return fallbackMin;
}

/**
 * [DH-9] Way A 복합 패키지의 BAY 하위 구성품 child_access_rules(층/존/요일/시간대)를 추출합니다.
 */
export function resolveKioskWalkinPackageBayChildRules(
  prod?: Product | null
): Record<string, unknown> | null {
  if (!prod || !isKioskGuestWalkinPackage(prod) || !Array.isArray(prod.bundle_items)) {
    return null;
  }
  for (const bi of prod.bundle_items) {
    const childRules = parseMetaSafe(bi.child_access_rules);
    if (Object.keys(childRules).length === 0) continue;
    const rawCats: unknown[] = [
      ...(Array.isArray(childRules.allowed_categories) ? childRules.allowed_categories : []),
      ...(Array.isArray(childRules.allowed_scheduler_categories) ? childRules.allowed_scheduler_categories : []),
      ...(Array.isArray(childRules.allowed_zones) ? childRules.allowed_zones : []),
    ];
    const cats = rawCats.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
    const isPar3Child = cats.includes('PAR3') && !cats.some(isKioskBayZoneToken);
    if (!isPar3Child) {
      return childRules;
    }
  }
  return null;
}

export interface KioskShortgamePricingInput {
  salePrice: number;
  linkedMemberPrice?: number | null;
  qty: number;
  hasActivePracticePass: boolean;
  memberBenefitMaxQty: number;
  memberBenefitUsedToday?: number;
}

export interface KioskShortgamePricingResult {
  unitPrice: number;
  qty: number;
  grossAmount: number;
  benefitAppliedQty: number;
  regularQty: number;
  memberBenefitDiscount: number;
  finalPayAmount: number;
}

export function computeKioskShortgamePricing(
  input: KioskShortgamePricingInput
): KioskShortgamePricingResult {
  const qty = Math.max(1, Math.min(20, Math.floor(Number(input.qty) || 1)));
  const unitPrice = Math.max(0, Math.floor(Number(input.salePrice) || 0));
  const grossAmount = unitPrice * qty;
  const lmp =
    typeof input.linkedMemberPrice === 'number' &&
    Number.isFinite(input.linkedMemberPrice) &&
    input.linkedMemberPrice >= 0 &&
    input.linkedMemberPrice < unitPrice
      ? Math.floor(input.linkedMemberPrice)
      : null;

  if (!input.hasActivePracticePass || lmp === null) {
    return {
      unitPrice,
      qty,
      grossAmount,
      benefitAppliedQty: 0,
      regularQty: qty,
      memberBenefitDiscount: 0,
      finalPayAmount: grossAmount,
    };
  }

  const rawMaxQ = Number(input.memberBenefitMaxQty);
  const maxQ = Number.isFinite(rawMaxQ) ? Math.floor(rawMaxQ) : 1;
  const used = Math.max(0, Math.floor(Number(input.memberBenefitUsedToday) || 0));
  const benefitAppliedQty =
    maxQ <= 0 ? qty : Math.min(qty, Math.max(0, maxQ - used));
  const memberBenefitDiscount = (unitPrice - lmp) * benefitAppliedQty;

  return {
    unitPrice,
    qty,
    grossAmount,
    benefitAppliedQty,
    regularQty: qty - benefitAppliedQty,
    memberBenefitDiscount,
    finalPayAmount: Math.max(0, grossAmount - memberBenefitDiscount),
  };
}

export interface KioskShortgameOperatingHoursConfig {
  category_name?: string | null;
  is_active?: boolean;
  start_time?: string | null;
  end_time?: string | null;
}

export interface KioskShortgameOperatingHoursResult {
  open: boolean;
  message?: string;
}

const KST_OFFSET_MS = 9 * 3600 * 1000;

function normalizeHhMm(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const colonMatch = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  let hh: number;
  let mm: number;
  if (colonMatch) {
    hh = Number(colonMatch[1]);
    mm = Number(colonMatch[2]);
  } else {
    const compactMatch = /^(\d{2})(\d{2})$/.exec(trimmed);
    if (!compactMatch) return null;
    hh = Number(compactMatch[1]);
    mm = Number(compactMatch[2]);
  }
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || mm < 0 || mm > 59 || hh < 0 || hh > 24) {
    return null;
  }
  if (hh === 24 && mm > 0) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * [HIGH-03] 숏게임(미니파3) 운영시간 Pre-VAN 선검증 (KST 기준).
 * - 백엔드 ShortgameService.assert_shortgame_open_now와 동일 규칙(start_time <= now < end_time)을 적용하여
 *   마감 이후(예: 21:00~) 또는 개장 전(예: ~05:29) 물리 VAN 카드 승인 후 400 거절·망취소 사고를 차단한다.
 */
export function evaluateKioskShortgameOperatingHours(
  config?: KioskShortgameOperatingHoursConfig | null,
  now: Date = new Date()
): KioskShortgameOperatingHoursResult {
  if (!config) return { open: true };
  const catName = String(config.category_name || '숏게임').trim() || '숏게임';
  if (config.is_active === false) {
    return {
      open: false,
      message: `현재 ${catName} 구역은 운영이 중지된 상태입니다. 카운터에 문의해 주세요.`,
    };
  }
  const startStr = String(config.start_time || '').trim();
  const endStr = String(config.end_time || '').trim();
  const startNorm = normalizeHhMm(startStr);
  const rawEndNorm = normalizeHhMm(endStr);
  if (!startNorm || !rawEndNorm) {
    return { open: true };
  }
  const endNorm = rawEndNorm === '00:00' ? '24:00' : rawEndNorm;
  if ((startNorm === '00:00' && (endNorm === '23:59' || endNorm === '24:00')) || startNorm === endNorm) {
    return { open: true };
  }
  // KST(UTC+9) 기준 시·분 산출
  const kstDate = new Date(now.getTime() + KST_OFFSET_MS);
  const curHhMm = `${String(kstDate.getUTCHours()).padStart(2, '0')}:${String(kstDate.getUTCMinutes()).padStart(2, '0')}`;

  const isOvernight = endNorm < startNorm;
  const isOpen = isOvernight
    ? curHhMm >= startNorm || curHhMm < endNorm
    : curHhMm >= startNorm && curHhMm < endNorm;

  if (!isOpen) {
    return {
      open: false,
      message: `현재 시각(${curHhMm})은 ${catName} 운영시간(${startStr}~${endStr}) 외입니다.`,
    };
  }
  return { open: true };
}

/**
 * Way A 패키지 결제 진입 시 기존 non-null 캐시(is_active=true)에 의존해 관리자 휴장 전환을 놓치는
 * 최대 5분 stale 창을 해소하기 위해 항상 최신 getShortgameConfig()를 조회하고,
 * 통신 장애·null 응답 시에만 기존 cachedConfig로 안전 폴백한다.
 */
export async function resolveFreshKioskShortgameConfig<
  T extends KioskShortgameOperatingHoursConfig,
>(
  fetchConfig: () => Promise<T | null | undefined>,
  cachedConfig: T | null
): Promise<{ config: T | null; refreshed: boolean }> {
  try {
    const fresh = await fetchConfig();
    if (fresh && typeof fresh === 'object') {
      const fallbackName = String(cachedConfig?.category_name || '').trim();
      const freshName = String(fresh.category_name || '').trim();
      const normalized =
        fresh.is_active === false && fallbackName && (!freshName || freshName === '파3')
          ? ({ ...fresh, category_name: fallbackName } as T)
          : fresh;
      return { config: normalized, refreshed: true };
    }
  } catch {
    // 네트워크 순단·오프라인 시 기존 캐시 폴백
  }
  return { config: cachedConfig ?? null, refreshed: false };
}
