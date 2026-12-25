import type { Bay, Product } from '../services/api';
import { resolveProductRestrictedGender } from './kioskPurchaseEligibility';
import { normalizeFloorZoneToken } from './floorUtils';
import { TimeMaster } from './timeMaster';
import {
  isKioskGuestWalkinPackage,
  resolveKioskWalkinPackageBayChildRules,
  resolveKioskWalkinPackageBayDurationMin,
} from './kioskShortgameUtils';

const FALLBACK_SESSION_MIN = 60;

const CANONICAL_EN_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const CANONICAL_KR_DAYS = ['월', '화', '수', '목', '금', '토', '일'] as const;

const EN_TO_KR_DAY: Record<string, string> = {
  mon: '월',
  tue: '화',
  wed: '수',
  thu: '목',
  fri: '금',
  sat: '토',
  sun: '일',
};

const NUM_TO_EN_DAY: Record<number, string> = {
  1: 'mon',
  2: 'tue',
  3: 'wed',
  4: 'thu',
  5: 'fri',
  6: 'sat',
  7: 'sun',
};

const NUM_TO_KR_DAY: Record<number, string> = {
  1: '월',
  2: '화',
  3: '수',
  4: '목',
  5: '금',
  6: '토',
  7: '일',
};

const JS_WEEKDAY_TO_EN: Record<number, string> = {
  0: 'sun',
  1: 'mon',
  2: 'tue',
  3: 'wed',
  4: 'thu',
  5: 'fri',
  6: 'sat',
};

const FULL_DAY_TIME_VALUES = new Set([
  '00:00 ~ 23:59',
  '00:00 ~ 24:00',
  '00:00-23:59',
  '00:00-24:00',
  '00:00~23:59',
  '00:00~24:00',
  '종일',
  '종일 이용',
  '전 시간',
  '전 시간(종일)',
  '전 시간대',
  '전 시간대 (종일)',
  'all',
]);

const DEFAULT_ZONE_FALLBACK_LABELS: Record<string, string> = {
  PAR3: '파3',
  GOLF_PAR3: '파3',
  SCREEN: '스크린',
  ROOM: '룸타석',
  VIP: 'VIP타석',
};

export interface KioskMemberAssetLike {
  item_name?: string;
  prod_nm?: string;
  product_id?: string;
  prod_cd?: string;
  logic_type?: string;
  pass_type?: string;
  status?: string;
  status_cd?: string;
  expiry_date?: string;
  end_date?: string;
  end_dt?: string;
  total_count?: number;
  rem_count?: number;
  remain_cnt?: number;
  allowed_categories?: string[];
  allowed_zones?: string[];
  is_co_member_view?: boolean;
}

export interface KioskProductSpecContext {
  /** 매장 내 전체 활성 타석 물리 층 목록 (예: ['1F', '2F']) — 전 층 모두 포함 시 층 제한 칩 자동 생략 */
  allStoreFloors?: string[];
  /** 구역/카테고리 코드(대문자) ➔ 현장 표시명 동적 매핑 */
  zoneLabelMap?: Record<string, string>;
  /** 인증된 회원이 동일 계열 활성 정기권을 보유 중인지 여부 (연쇄 연장 안내용) */
  hasActiveMembership?: boolean;
  /** 인증된 회원의 보유 자산 목록 (제공 시 동일 구역·상품코드 매칭으로 정확한 연쇄 연장/단축 판별) */
  memberAssets?: ReadonlyArray<KioskMemberAssetLike>;
  /** 매장 운영 모드 ('STANDARD': 타석 배정형 | 'BALL_DISPENSER': 볼 배급기형 — BOX 단위/배급기 문구 전환) */
  operationMode?: 'STANDARD' | 'BALL_DISPENSER';
  /** KST 기준 시각 오버라이드 (테스트 및 자정 동기화용) */
  now?: Date;
}

export interface KioskBenefitToken {
  icon: string;
  label: string;
  highlight?: string;
  suffix?: string;
}

export interface KioskRestrictionChip {
  key: 'days' | 'time' | 'daily_limit' | 'zone' | 'bundle' | 'exception_duration' | 'notice';
  icon: string;
  label: string;
  tone: 'amber' | 'slate' | 'emerald';
}

export type ResolvedKioskLogicType =
  | 'DAILY'
  | 'COUNT'
  | 'TIME'
  | 'PERIOD'
  | 'LESSON'
  | 'COMPLEX'
  | 'PAR3'
  | 'RETAIL'
  | 'RENTAL';

export interface KioskProductSpecSummary {
  resolvedLogicType: ResolvedKioskLogicType;
  headerTypeBadge: string;
  durationMin: number;
  days: number;
  totalCount: number;
  dailyLimit: number;
  /** 카드 2단 기본 제공량 1줄 토큰 */
  benefitTokens: KioskBenefitToken[];
  /** 예외 제한이 설정된 경우에만 유동적으로 채워지는 스마트 조건 칩 (기본 올패스 상품은 빈 배열 []) */
  restrictionChips: KioskRestrictionChip[];
  /** PaymentTerminal 주문 요약 바 1줄 확인 문구 */
  checkoutSummaryLine: string;
}

export interface DailyPassEligibilityOptions {
  maxAssignableMin?: number | null;
  nextLimitResStartTime?: string | null;
  selectedBay?: Bay | null;
  now?: Date;
  allStoreFloors?: string[];
  zoneLabelMap?: Record<string, string>;
  isStoreClosed?: boolean;
  storeClosedReason?: string | null;
  storeOpenTime?: string | null;
  storeCloseTime?: string | null;
  isStore24h?: boolean;
}

export interface DailyPassEligibilityResult {
  eligible: boolean;
  reasonCode: 'OK' | 'DURATION_EXCEEDED' | 'ZONE_MISMATCH' | 'SCHEDULE_MISMATCH';
  badgeLabel: string | null;
  buttonLabel: string | null;
  modalTitle: string | null;
  modalMessage: string | null;
}

function parseRecord(raw: unknown): Record<string, unknown> {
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

export function checkIfKioskDailyProduct(prod: Product): boolean {
  const logicUpper = String(prod.logic_type || '').trim().toUpperCase();
  if (
    logicUpper === 'PERIOD' ||
    logicUpper === 'COUNT' ||
    logicUpper === 'COUPON' ||
    logicUpper === 'TIME' ||
    logicUpper === 'LESSON' ||
    logicUpper === 'COMPLEX' ||
    logicUpper === 'RENTAL' ||
    logicUpper === 'RETAIL' ||
    logicUpper === 'GOODS' ||
    logicUpper === 'FNB' ||
    logicUpper === 'ITEM' ||
    logicUpper === 'PAR3'
  ) {
    return false;
  }
  if (logicUpper === 'DAILY' || logicUpper === 'DAY' || logicUpper === 'SINGLE' || logicUpper === 'ONEDAY') {
    return true;
  }
  const isFacility = logicUpper === 'FACILITY';
  const cd = String(prod.prod_cd || '');
  const nm = String(prod.prod_nm || '');
  const isDailyCd = cd.startsWith('D') || cd.startsWith('P01') || cd.startsWith('P02');
  const isDailyName = nm.includes('일일') || nm.includes('당일');
  const hasDuration = prod.duration_min != null && prod.duration_min > 0;
  return (isFacility || isDailyCd || isDailyName) && hasDuration;
}

export function resolveKioskProductDurationMin(prod: Product): number {
  if (isKioskGuestWalkinPackage(prod)) {
    return resolveKioskWalkinPackageBayDurationMin(prod, FALLBACK_SESSION_MIN);
  }
  if (prod.duration_min != null && prod.duration_min > 0) return Number(prod.duration_min);
  if (prod.time_min != null && prod.time_min > 0) return Number(prod.time_min);
  const rules = parseRecord(prod.access_rules);
  const detail = parseRecord(prod.rules_detail);
  const jsonDur = Number(
    rules.duration_min ?? rules.default_assign_min ?? rules.assign_min ?? detail.duration_min ?? 0
  );
  if (jsonDur > 0) return jsonDur;
  return FALLBACK_SESSION_MIN;
}

export function normalizeTargetGenderLabel(prod: Product): { code: 'M' | 'F' | 'ALL'; label: string | null } {
  const code = resolveProductRestrictedGender(prod);
  if (code === 'F') {
    return { code: 'F', label: '여성 전용' };
  }
  if (code === 'M') {
    return { code: 'M', label: '남성 전용' };
  }
  return { code: 'ALL', label: null };
}

function isZeroClosedTimeString(raw: string): boolean {
  const normalized = raw.trim().replace(/\s+/g, '');
  return /^0?0:00[~-]0?0:00$/.test(normalized);
}

function isActiveScheduleSlot(slot: unknown): boolean {
  if (!slot) return false;
  if (Array.isArray(slot)) {
    return slot.some((item) => isActiveScheduleSlot(item));
  }
  if (typeof slot === 'object' && !Array.isArray(slot)) {
    const rec = slot as Record<string, unknown>;
    if (rec.enabled === false || rec.active === false || rec.closed === true) {
      return false;
    }
    const s = rec.start ?? rec.start_time;
    const e = rec.end ?? rec.end_time;
    if (s && e && isZeroClosedTimeString(`${String(s)}-${String(e)}`)) {
      return false;
    }
    if (typeof rec.time === 'string') {
      const tNorm = rec.time.trim().toUpperCase();
      if (
        !tNorm ||
        tNorm === 'CLOSED' ||
        tNorm === 'OFF' ||
        tNorm === 'NONE' ||
        tNorm.includes('불가') ||
        tNorm.includes('휴무') ||
        tNorm.includes('차단') ||
        isZeroClosedTimeString(rec.time)
      ) {
        return false;
      }
    }
    return Boolean(s || e || rec.time);
  }
  if (typeof slot === 'string') {
    const t = slot.trim().toUpperCase();
    return (
      Boolean(t) &&
      t !== 'CLOSED' &&
      t !== 'OFF' &&
      t !== 'NONE' &&
      !t.includes('불가') &&
      !t.includes('휴무') &&
      !t.includes('차단') &&
      !isZeroClosedTimeString(t)
    );
  }
  return Boolean(slot);
}

function padHhmmToken(rawToken: string): string {
  const parts = rawToken.trim().split(':');
  if (parts.length !== 2) return rawToken.trim();
  const hh = Number(parts[0]);
  const mm = parts[1];
  if (Number.isNaN(hh)) return rawToken.trim();
  return `${String(hh).padStart(2, '0')}:${mm}`;
}

function extractSlotRangeString(slot: unknown): string | null {
  if (!slot || !isActiveScheduleSlot(slot)) return null;
  if (typeof slot === 'string') {
    const trimmed = slot.trim();
    return trimmed || null;
  }
  if (typeof slot === 'object' && !Array.isArray(slot)) {
    const rec = slot as Record<string, unknown>;
    if (rec.enabled === false || rec.active === false || rec.closed === true) {
      return null;
    }
    const s = rec.start ?? rec.start_time;
    const e = rec.end ?? rec.end_time;
    if (s && e) {
      return `${String(s).trim()}~${String(e).trim()}`;
    }
    if (typeof rec.time === 'string' && rec.time.trim()) {
      return rec.time.trim();
    }
  }
  return null;
}

function normalizeTimeRangeLabel(rawRange: string | null | undefined): string | null {
  if (!rawRange) return null;
  const trimmed = rawRange.trim();
  if (!trimmed) return null;
  if (FULL_DAY_TIME_VALUES.has(trimmed.toLowerCase())) {
    return null;
  }

  const match = trimmed.match(/(\d{1,2}:\d{2})\s*[~-]\s*(\d{1,2}:\d{2})/);
  if (match) {
    const s = padHhmmToken(match[1]);
    const e = padHhmmToken(match[2]);
    const normalized = `${s}~${e}`;
    if (FULL_DAY_TIME_VALUES.has(normalized.toLowerCase())) {
      return null;
    }
    return normalized;
  }
  return trimmed;
}

function isHolidayClosedSetting(holidaySchedule: unknown): boolean {
  if (holidaySchedule === false) return true;
  if (!holidaySchedule) return false;
  if (typeof holidaySchedule === 'string') {
    const u = holidaySchedule.trim().toUpperCase();
    return (
      u === 'CLOSED' ||
      u === 'NONE' ||
      u === 'OFF' ||
      u.includes('불가') ||
      u.includes('휴무') ||
      u.includes('차단') ||
      isZeroClosedTimeString(u)
    );
  }
  if (typeof holidaySchedule === 'object' && !Array.isArray(holidaySchedule)) {
    const rec = holidaySchedule as Record<string, unknown>;
    if (rec.enabled === false || rec.active === false || rec.closed === true) {
      return true;
    }
    const s = rec.start ?? rec.start_time;
    const e = rec.end ?? rec.end_time;
    if (s && e && isZeroClosedTimeString(`${String(s)}-${String(e)}`)) {
      return true;
    }
    if (typeof rec.time === 'string') {
      const tu = rec.time.trim().toUpperCase();
      if (
        tu === 'CLOSED' ||
        tu === 'NONE' ||
        tu === 'OFF' ||
        tu.includes('불가') ||
        tu.includes('휴무') ||
        tu.includes('차단') ||
        isZeroClosedTimeString(rec.time)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isInvalidDayToken(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return true;
  if (trimmed === 'nan' || trimmed === 'null' || trimmed === 'undefined' || trimmed === 'none') {
    return true;
  }
  return /^-?\d+(\.\d+)?$/.test(trimmed);
}

function summarizeDayRestriction(rules: Record<string, unknown>): {
  chipLabel: string | null;
  summaryLabel: string | null;
} {
  const weeklySchedule = rules.weekly_schedule;
  const fallbackDays =
    Array.isArray(rules.days) ||
    (typeof rules.days === 'string' && !isInvalidDayToken(rules.days))
      ? rules.days
      : undefined;
  const allowedDays = rules.allowed_days ?? fallbackDays ?? rules.available_days;
  const holidaySchedule = rules.holiday_schedule;
  const holidayClosed = isHolidayClosedSetting(holidaySchedule);
  const hasExplicitHolidayOpen = Boolean(holidaySchedule && !holidayClosed && extractSlotRangeString(holidaySchedule));

  // 1. weekly_schedule 우선 해석
  if (weeklySchedule && typeof weeklySchedule === 'object' && !Array.isArray(weeklySchedule)) {
    const wsRec = weeklySchedule as Record<string, unknown>;
    const activeEn = Object.entries(wsRec)
      .filter(([, slot]) => isActiveScheduleSlot(slot))
      .map(([day]) => day.toLowerCase().trim());

    const uniqueOrdered = Array.from(new Set(activeEn)).sort((a, b) => {
      const idxA = CANONICAL_EN_DAYS.indexOf(a as (typeof CANONICAL_EN_DAYS)[number]);
      const idxB = CANONICAL_EN_DAYS.indexOf(b as (typeof CANONICAL_EN_DAYS)[number]);
      return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
    });

    if (uniqueOrdered.length >= 7) {
      if (holidayClosed) {
        return { chipLabel: '공휴일 제외', summaryLabel: '공휴일 제외' };
      }
      return { chipLabel: null, summaryLabel: null };
    }
    if (
      uniqueOrdered.length === 5 &&
      ['mon', 'tue', 'wed', 'thu', 'fri'].every((d) => uniqueOrdered.includes(d))
    ) {
      const label = holidayClosed ? '평일 전용(공휴일 제외)' : '평일 전용';
      const summary = holidayClosed ? '평일(월~금·공휴일 제외)' : '평일(월~금)';
      return { chipLabel: label, summaryLabel: summary };
    }
    if (uniqueOrdered.length === 2 && ['sat', 'sun'].every((d) => uniqueOrdered.includes(d))) {
      if (holidayClosed) {
        return { chipLabel: '주말 전용(공휴일 제외)', summaryLabel: '주말(토·일·공휴일 제외)' };
      }
      if (hasExplicitHolidayOpen) {
        return { chipLabel: '주말·공휴일', summaryLabel: '주말(토·일)·공휴일' };
      }
      return { chipLabel: '주말 전용', summaryLabel: '주말(토·일)' };
    }
    if (uniqueOrdered.length > 0) {
      const joined = uniqueOrdered.map((d) => EN_TO_KR_DAY[d] || d).join('·');
      return { chipLabel: `${joined} 전용`, summaryLabel: `${joined}요일` };
    }
  }

  // 2. allowed_days 배열/문자열 해석
  if (Array.isArray(allowedDays) && allowedDays.length > 0) {
    const intSet = new Set<number>();
    const strList: string[] = [];

    for (const d of allowedDays) {
      const asNum = Number(d);
      if (Number.isInteger(asNum) && asNum >= 1 && asNum <= 7) {
        intSet.add(asNum);
        strList.push(NUM_TO_KR_DAY[asNum] || String(d));
      } else {
        strList.push(String(d).toLowerCase().trim());
      }
    }

    const strSet = new Set(strList);
    const hasAll =
      intSet.size === 7 ||
      CANONICAL_EN_DAYS.every((d) => strSet.has(d)) ||
      CANONICAL_KR_DAYS.every((d) => strSet.has(d)) ||
      strSet.has('all') ||
      strSet.has('전체') ||
      strSet.has('매일');

    if (hasAll) {
      if (holidayClosed) {
        return { chipLabel: '공휴일 제외', summaryLabel: '공휴일 제외' };
      }
      return { chipLabel: null, summaryLabel: null };
    }

    const isMonFri =
      (intSet.size === 5 && [1, 2, 3, 4, 5].every((n) => intSet.has(n))) ||
      (strSet.size === 5 && ['mon', 'tue', 'wed', 'thu', 'fri'].every((d) => strSet.has(d))) ||
      (strSet.size === 5 && ['월', '화', '수', '목', '금'].every((d) => strSet.has(d))) ||
      strSet.has('weekday') ||
      strSet.has('weekdays') ||
      strSet.has('평일');

    if (isMonFri) {
      const label = holidayClosed ? '평일 전용(공휴일 제외)' : '평일 전용';
      const summary = holidayClosed ? '평일(월~금·공휴일 제외)' : '평일(월~금)';
      return { chipLabel: label, summaryLabel: summary };
    }

    const hasHolToken = strSet.has('hol') || strSet.has('holiday') || strSet.has('공휴일');
    const nonHolStrSet = new Set(
      strList.filter((d) => d !== 'hol' && d !== 'holiday' && d !== '공휴일')
    );
    const isWeekend =
      (intSet.size === 2 && [6, 7].every((n) => intSet.has(n))) ||
      (nonHolStrSet.size === 2 && ['sat', 'sun'].every((d) => nonHolStrSet.has(d))) ||
      (nonHolStrSet.size === 2 && ['토', '일'].every((d) => nonHolStrSet.has(d))) ||
      strSet.has('weekend') ||
      strSet.has('weekends') ||
      strSet.has('주말');

    if (isWeekend) {
      if (holidayClosed) {
        return { chipLabel: '주말 전용(공휴일 제외)', summaryLabel: '주말(토·일·공휴일 제외)' };
      }
      if (hasExplicitHolidayOpen || hasHolToken) {
        return { chipLabel: '주말·공휴일', summaryLabel: '주말(토·일)·공휴일' };
      }
      return { chipLabel: '주말 전용', summaryLabel: '주말(토·일)' };
    }

    const mappedKr = strList
      .map((s) => EN_TO_KR_DAY[s] || s.replace(/요일$/, ''))
      .filter((s) => s !== 'hol' && s !== 'holiday' && s !== '공휴일' && !isInvalidDayToken(s));
    const orderedKr = Array.from(new Set(mappedKr)).sort((a, b) => {
      const idxA = CANONICAL_KR_DAYS.indexOf(a as (typeof CANONICAL_KR_DAYS)[number]);
      const idxB = CANONICAL_KR_DAYS.indexOf(b as (typeof CANONICAL_KR_DAYS)[number]);
      return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
    });
    if (orderedKr.length > 0 && orderedKr.length < 7) {
      const joined = orderedKr.join('·');
      return { chipLabel: `${joined} 전용`, summaryLabel: `${joined}요일` };
    }
  } else if (typeof allowedDays === 'string' && allowedDays.trim()) {
    const raw = allowedDays.trim();
    const lower = raw.toLowerCase();
    if (isInvalidDayToken(raw)) {
      return holidayClosed
        ? { chipLabel: '공휴일 제외', summaryLabel: '공휴일 제외' }
        : { chipLabel: null, summaryLabel: null };
    }
    if (lower === 'all' || lower === 'everyday' || raw === '전체' || raw.includes('전요일') || raw === '매일') {
      return holidayClosed
        ? { chipLabel: '공휴일 제외', summaryLabel: '공휴일 제외' }
        : { chipLabel: null, summaryLabel: null };
    }
    if (lower === 'weekday' || lower === 'weekdays' || raw === '평일') {
      return {
        chipLabel: holidayClosed ? '평일 전용(공휴일 제외)' : '평일 전용',
        summaryLabel: holidayClosed ? '평일(월~금·공휴일 제외)' : '평일(월~금)',
      };
    }
    if (lower === 'weekend' || lower === 'weekends' || raw === '주말') {
      if (holidayClosed) {
        return { chipLabel: '주말 전용(공휴일 제외)', summaryLabel: '주말(토·일·공휴일 제외)' };
      }
      if (hasExplicitHolidayOpen) {
        return { chipLabel: '주말·공휴일', summaryLabel: '주말(토·일)·공휴일' };
      }
      return { chipLabel: '주말 전용', summaryLabel: '주말(토·일)' };
    }
    return { chipLabel: raw, summaryLabel: raw };
  }

  if (holidayClosed) {
    return { chipLabel: '공휴일 제외', summaryLabel: '공휴일 제외' };
  }

  return { chipLabel: null, summaryLabel: null };
}

function summarizeTimeRestriction(
  rules: Record<string, unknown>,
  metaObj: Record<string, unknown>,
  scheduleNotice?: string | null
): string | null {
  const timeObj = rules.time;
  if (timeObj && typeof timeObj === 'object' && !Array.isArray(timeObj)) {
    const timeRec = timeObj as Record<string, unknown>;
    const s = timeRec.start ?? timeRec.start_time;
    const e = timeRec.end ?? timeRec.end_time;
    if (s && e) {
      const norm = normalizeTimeRangeLabel(`${String(s)}~${String(e)}`);
      if (norm) return norm;
    }
  }

  const timeSlots = rules.time_slots ?? rules.allowed_time_slots;
  if (typeof timeSlots === 'string' && timeSlots.trim()) {
    const norm = normalizeTimeRangeLabel(timeSlots);
    if (norm) return norm;
  } else if (Array.isArray(timeSlots) && timeSlots.length > 0) {
    const slotLabels = timeSlots
      .map((sl) => normalizeTimeRangeLabel(extractSlotRangeString(sl)))
      .filter((v): v is string => Boolean(v));
    if (slotLabels.length > 0) {
      return Array.from(new Set(slotLabels)).join(', ');
    }
  } else if (timeSlots && typeof timeSlots === 'object' && !Array.isArray(timeSlots)) {
    const slotRec = parseRecord(timeSlots);
    const wk = normalizeTimeRangeLabel(extractSlotRangeString(slotRec.weekday));
    const we = normalizeTimeRangeLabel(extractSlotRangeString(slotRec.weekend));
    if (wk && we) {
      return wk === we ? wk : `평일 ${wk} · 주말 ${we}`;
    }
    if (wk || we) return wk || we;
  }

  const availStart = rules.available_start_time ?? rules.start_time;
  const availEnd = rules.available_end_time ?? rules.end_time;
  if (availStart && availEnd) {
    const norm = normalizeTimeRangeLabel(`${String(availStart)}~${String(availEnd)}`);
    if (norm) return norm;
  }

  const weeklySchedule = rules.weekly_schedule;
  if (weeklySchedule && typeof weeklySchedule === 'object' && !Array.isArray(weeklySchedule)) {
    const ranges = Object.values(weeklySchedule as Record<string, unknown>)
      .map((slot) => normalizeTimeRangeLabel(extractSlotRangeString(slot)))
      .filter((v): v is string => Boolean(v));
    if (ranges.length > 0) {
      const uniqueRanges = Array.from(new Set(ranges));
      return uniqueRanges.length === 1 ? uniqueRanges[0] : '요일별 시간상이';
    }
  }

  const descCandidate =
    rules.time_range_desc ??
    rules.usable_time ??
    rules.time_range ??
    rules.schedule_desc ??
    metaObj.usable_time ??
    metaObj.time_range ??
    scheduleNotice;
  if (typeof descCandidate === 'string' && descCandidate.trim()) {
    const norm = normalizeTimeRangeLabel(descCandidate);
    if (norm) return norm;
  }

  return null;
}

function mergeProductZoneLabelMap(
  prod: Product,
  contextMap?: Record<string, string>
): Record<string, string> {
  const merged: Record<string, string> = {};
  if (prod.zone_labels && typeof prod.zone_labels === 'object') {
    for (const [k, v] of Object.entries(prod.zone_labels)) {
      if (k && v) {
        merged[String(k).trim().toUpperCase()] = String(v).trim();
      }
    }
  }
  if (contextMap) {
    for (const [k, v] of Object.entries(contextMap)) {
      if (k && v) {
        merged[String(k).trim().toUpperCase()] = String(v).trim();
      }
    }
  }
  return merged;
}

interface ExceptionScheduleEntry {
  duration_min?: number | string | null;
  daily_limit_count?: number | string | null;
  days?: unknown[];
  start_time?: string | null;
  end_time?: string | null;
}

const KR_TO_EN_DAY: Record<string, string> = {
  월: 'mon',
  화: 'tue',
  수: 'wed',
  목: 'thu',
  금: 'fri',
  토: 'sat',
  일: 'sun',
};

function normalizeExceptionDayTokens(rawDays: unknown): { enDays: string[]; hasHol: boolean } {
  const enSet = new Set<string>();
  let hasHol = false;
  const list = Array.isArray(rawDays)
    ? rawDays
    : typeof rawDays === 'string' && rawDays.trim()
      ? rawDays.split(/[,/\s]+/)
      : [];

  for (const item of list) {
    if (item == null) continue;
    const rawStr = String(item).trim();
    if (!rawStr) continue;
    if (/^\d+$/.test(rawStr)) {
      const asNum = Number(rawStr);
      if (NUM_TO_EN_DAY[asNum]) {
        enSet.add(NUM_TO_EN_DAY[asNum]);
        continue;
      }
      if (asNum === 0) {
        enSet.add('sun');
        continue;
      }
    }
    const token = rawStr.toLowerCase().replace(/요일$/, '');
    if (!token) continue;
    if (token === 'hol' || token === 'holiday' || token === '공휴일') {
      hasHol = true;
    } else if (token === 'all' || token === 'everyday' || token === '전체' || token === '매일') {
      CANONICAL_EN_DAYS.forEach((d) => enSet.add(d));
    } else if (token === 'weekday' || token === 'weekdays' || token === '평일') {
      ['mon', 'tue', 'wed', 'thu', 'fri'].forEach((d) => enSet.add(d));
    } else if (token === 'weekend' || token === 'weekends' || token === '주말') {
      ['sat', 'sun'].forEach((d) => enSet.add(d));
    } else if (CANONICAL_EN_DAYS.includes(token as (typeof CANONICAL_EN_DAYS)[number])) {
      enSet.add(token);
    } else if (KR_TO_EN_DAY[token]) {
      enSet.add(KR_TO_EN_DAY[token]);
    }
  }

  const enDays = Array.from(enSet).sort((a, b) => {
    const idxA = CANONICAL_EN_DAYS.indexOf(a as (typeof CANONICAL_EN_DAYS)[number]);
    const idxB = CANONICAL_EN_DAYS.indexOf(b as (typeof CANONICAL_EN_DAYS)[number]);
    return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
  });

  return { enDays, hasHol };
}

function summarizeExceptionScheduleBonus(
  rules: Record<string, unknown>,
  baseDurationMin: number
): { label: string; isReduction: boolean } | null {
  const exList = Array.isArray(rules.exception_schedule)
    ? (rules.exception_schedule as ExceptionScheduleEntry[])
    : [];
  if (exList.length === 0) return null;

  const diffRules = exList.filter((ex) => {
    const dur = Number(ex?.duration_min ?? 0);
    return Number.isFinite(dur) && dur > 0 && dur !== baseDurationMin;
  });
  if (diffRules.length === 0) return null;

  const hasReduction = diffRules.some((ex) => Number(ex.duration_min) < baseDurationMin);

  if (diffRules.length === 1) {
    const first = diffRules[0];
    const dur = Math.floor(Number(first.duration_min));
    const { enDays, hasHol } = normalizeExceptionDayTokens(first.days);
    const dayParts: string[] = [];
    if (
      enDays.length === 5 &&
      ['mon', 'tue', 'wed', 'thu', 'fri'].every((d) => enDays.includes(d))
    ) {
      dayParts.push('평일');
    } else if (enDays.length === 2 && ['sat', 'sun'].every((d) => enDays.includes(d))) {
      dayParts.push('주말');
    } else if (enDays.length > 0 && enDays.length < 7) {
      dayParts.push(enDays.map((d) => EN_TO_KR_DAY[d] || d).join('·'));
    }
    if (hasHol && enDays.length < 7) {
      dayParts.push('공휴일');
    }
    const dayPrefix = dayParts.length > 0 ? `${dayParts.join('·')} ` : '';
    const normRange = normalizeTimeRangeLabel(
      first.start_time && first.end_time ? `${String(first.start_time)}~${String(first.end_time)}` : null
    );
    return {
      label: `${dayPrefix}${normRange ? `${normRange} ` : ''}${dur}분 배정`.trim(),
      isReduction: dur < baseDurationMin,
    };
  }

  return {
    label: hasReduction ? '시간대별 배정시간 차등' : '시간대별 배정시간 우대',
    isReduction: hasReduction,
  };
}

function summarizeZoneRestriction(
  prod: Product,
  rules: Record<string, unknown>,
  skipZoneSummary: boolean,
  context?: KioskProductSpecContext
): { chipLabel: string | null; summaryLabel: string | null } {
  if (skipZoneSummary) {
    return { chipLabel: null, summaryLabel: null };
  }

  const zoneLabelMap = mergeProductZoneLabelMap(prod, context?.zoneLabelMap);
  const allStoreFloorsUpper = new Set(
    (context?.allStoreFloors ?? [])
      .map((f) => String(f).trim().toUpperCase())
      .filter(Boolean)
  );

  const labels: string[] = [];

  // 1. 물리 층 / 세부 타석 구역 (allowed_zones)
  const rawZones = Array.isArray(rules.allowed_zones) ? rules.allowed_zones : [];
  const cleanedZones = rawZones
    .map((z) => String(z).trim())
    .filter((z) => {
      const u = z.toUpperCase();
      return Boolean(z) && u !== 'ALL' && u !== '전체' && u !== 'BAY' && u !== 'BAT' && u !== 'TEEBOX' && u !== 'GENERAL' && u !== 'MAIN';
    });

  if (cleanedZones.length > 0) {
    const selectedUpperSet = new Set(cleanedZones.map((z) => z.toUpperCase()));
    const coversAllFloors =
      allStoreFloorsUpper.size > 0 &&
      Array.from(allStoreFloorsUpper).every((f) => selectedUpperSet.has(f));

    if (!coversAllFloors) {
      for (const z of cleanedZones) {
        const u = z.toUpperCase();
        const resolved = zoneLabelMap[u] || DEFAULT_ZONE_FALLBACK_LABELS[u] || z;
        if (!labels.includes(resolved)) {
          labels.push(resolved);
        }
      }
    }
  }

  // 2. 특수 스케줄러 카테고리 (파3, 룸, 스크린 등 — 기본값 BAY/BAT/타석 생략)
  const rawCats = Array.isArray(rules.allowed_scheduler_categories)
    ? rules.allowed_scheduler_categories
    : Array.isArray(rules.allowed_categories)
      ? rules.allowed_categories
      : [];

  for (const c of rawCats) {
    const cTrim = String(c).trim();
    const u = cTrim.toUpperCase();
    if (!cTrim || u === 'BAY' || u === 'BAT' || u === 'TEEBOX' || u === 'ALL' || u === 'GENERAL' || u === 'MAIN' || cTrim === '타석') {
      continue;
    }
    const resolved = zoneLabelMap[u] || DEFAULT_ZONE_FALLBACK_LABELS[u] || cTrim;
    if (resolved !== '타석' && !labels.includes(resolved)) {
      labels.push(resolved);
    }
  }

  if (labels.length === 0) {
    return { chipLabel: null, summaryLabel: null };
  }

  if (labels.length === 1) {
    const item = labels[0];
    const withSuffix = item.endsWith('전용') ? item : `${item} 전용`;
    return { chipLabel: withSuffix, summaryLabel: withSuffix };
  }

  if (labels.length <= 2) {
    const joined = `${labels.join('·')} 전용`;
    return { chipLabel: joined, summaryLabel: joined };
  }

  return {
    chipLabel: `${labels[0]} 외 ${labels.length - 1}곳 전용`,
    summaryLabel: `${labels.join('·')} 전용`,
  };
}

/**
 * 키오스크 판매 매대(ProductShop) 및 결제 확인창(PaymentTerminal)에서 공유하는
 * Exception-Only(필요한 조건만 유동적 표출) 상품 스펙·제한 조건 요약 빌더
 */
export function buildKioskProductSpecSummary(
  prod: Product,
  context?: KioskProductSpecContext
): KioskProductSpecSummary {
  const rules = parseRecord(prod.access_rules);
  const detail = parseRecord(prod.rules_detail);
  const metaObj = parseRecord(prod.meta_data);

  const isDaily = checkIfKioskDailyProduct(prod);
  const rawLogic = String(prod.logic_type || '').trim().toUpperCase();
  const toNonNegativeInt = (raw: unknown): number => {
    const num = Number(raw ?? 0);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  };
  const durationMin = resolveKioskProductDurationMin(prod);
  const totalCount = toNonNegativeInt(prod.total_count ?? rules.total_count ?? detail.total_count ?? 0);
  const days = toNonNegativeInt(prod.days ?? rules.days ?? detail.days ?? 0);
  const dailyLimit = toNonNegativeInt(rules.daily_limit_count ?? rules.daily_limit ?? detail.daily_limit ?? 0);

  let resolvedLogicType: ResolvedKioskLogicType = 'PERIOD';
  if (rawLogic === 'RENTAL' || rawLogic === 'LOCKER') {
    resolvedLogicType = 'RENTAL';
  } else if (rawLogic === 'RETAIL' || rawLogic === 'GOODS' || rawLogic === 'FNB' || rawLogic === 'ITEM' || rawLogic === 'PRODUCT') {
    resolvedLogicType = 'RETAIL';
  } else if (rawLogic === 'COMPLEX' || Boolean(metaObj.is_bundle) || (Array.isArray(prod.bundle_summary) && prod.bundle_summary.length > 0)) {
    resolvedLogicType = 'COMPLEX';
  } else if (rawLogic === 'LESSON') {
    resolvedLogicType = 'LESSON';
  } else if (rawLogic === 'TIME') {
    resolvedLogicType = 'TIME';
  } else if (rawLogic === 'PAR3' && totalCount === 0 && days === 0) {
    resolvedLogicType = 'PAR3';
  } else if (isDaily) {
    resolvedLogicType = 'DAILY';
  } else if (rawLogic === 'COUNT' || rawLogic === 'COUPON' || totalCount > 0) {
    resolvedLogicType = 'COUNT';
  } else {
    resolvedLogicType = 'PERIOD';
  }

  const headerTypeBadge =
    resolvedLogicType === 'DAILY'
      ? 'DAILY PASS'
      : resolvedLogicType === 'COUNT'
        ? 'COUNT PASS'
        : resolvedLogicType === 'TIME'
          ? 'TIME PASS'
          : resolvedLogicType === 'LESSON'
            ? 'PRO LESSON'
            : resolvedLogicType === 'COMPLEX'
              ? 'PACKAGE PASS'
              : resolvedLogicType === 'PAR3'
                ? 'PAR3 PASS'
                : resolvedLogicType === 'RETAIL'
                  ? 'STORE ITEM'
                  : resolvedLogicType === 'RENTAL'
                    ? 'LOCKER PASS'
                    : 'VIP MEMBERSHIP';

  const isDispenser = context?.operationMode === 'BALL_DISPENSER';
  const isPar3Product = resolvedLogicType === 'PAR3' || rawLogic === 'PAR3';
  const skipDurationInDispenser =
    isDispenser &&
    !isPar3Product &&
    (resolvedLogicType === 'PERIOD' ||
      resolvedLogicType === 'COUNT' ||
      resolvedLogicType === 'COMPLEX');
  const countUnit = isDispenser ? ' BOX' : '회';

  const skipZoneSummary = resolvedLogicType === 'RENTAL' || resolvedLogicType === 'RETAIL';
  const dayInfo = summarizeDayRestriction(rules);
  const timeLabel = summarizeTimeRestriction(rules, metaObj, prod.schedule_notice);
  const zoneInfo = summarizeZoneRestriction(prod, rules, skipZoneSummary, context);
  const exceptionDurationInfo = skipDurationInDispenser
    ? null
    : summarizeExceptionScheduleBonus(rules, durationMin);
  const genderInfo = normalizeTargetGenderLabel(prod);
  const bundleItems = Array.isArray(prod.bundle_summary)
    ? prod.bundle_summary.map((s) => String(s).trim()).filter(Boolean)
    : [];

  // 1. 유동적 예외 제한 칩(Exception-Only): 기본값(매일·종일·전타석)이면 0개 반환
  const restrictionChips: KioskRestrictionChip[] = [];

  if (bundleItems.length > 0) {
    const bundleText =
      bundleItems.length <= 2
        ? `구성: ${bundleItems.join(' + ')}`
        : `구성: ${bundleItems[0]} + ${bundleItems[1]} 외 ${bundleItems.length - 2}종`;
    restrictionChips.push({
      key: 'bundle',
      icon: '📦',
      label: bundleText,
      tone: 'emerald',
    });
  }

  if (exceptionDurationInfo) {
    restrictionChips.push({
      key: 'exception_duration',
      icon: exceptionDurationInfo.isReduction ? '⏱️' : '✨',
      label: exceptionDurationInfo.label,
      tone: exceptionDurationInfo.isReduction ? 'amber' : 'emerald',
    });
  }

  if (dayInfo.chipLabel) {
    restrictionChips.push({
      key: 'days',
      icon: '📆',
      label: dayInfo.chipLabel,
      tone: 'amber',
    });
  }

  if (timeLabel) {
    restrictionChips.push({
      key: 'time',
      icon: '⏰',
      label: timeLabel,
      tone: 'amber',
    });
  }

  if (
    dailyLimit > 0 &&
    resolvedLogicType !== 'DAILY' &&
    resolvedLogicType !== 'RENTAL' &&
    resolvedLogicType !== 'RETAIL'
  ) {
    restrictionChips.push({
      key: 'daily_limit',
      icon: '🔄',
      label: isDispenser ? `1일 ${dailyLimit} BOX 제한` : `1일 ${dailyLimit}회 제한`,
      tone: 'slate',
    });
  }

  if (zoneInfo.chipLabel) {
    restrictionChips.push({
      key: 'zone',
      icon: '📍',
      label: zoneInfo.chipLabel,
      tone: 'slate',
    });
  }

  // 2. 카드 본체 1열 핵심 제공량 토큰 (허위 '무제한' 제거)
  // Why(HGH-22): 백엔드가 Kiosk Mode 2 상품에 명목 days를 보존 송출하므로,
  // ProductShop 카드와 PaymentTerminal 결제 직전 요약 바에서도 Mode 2 상한 단축 및 Mode 3 마감일을 명시한다.
  const specNow = context?.now ?? new Date();
  const specValidity = extractKioskProductValidityMeta(prod);
  const specFixedEndDt = specValidity.fixedEndDt;
  const specDetail = parseRecord(prod.rules_detail);
  const specPeriodType = String(rules.period_type ?? specDetail.period_type ?? '').trim().toUpperCase();
  const specPeriodCount = Number(rules.period_count ?? specDetail.period_count ?? 0) || 0;
  const specExpectedRange = specFixedEndDt
    ? computeExpectedKioskPassEndDate({
        now: specNow,
        periodType: specPeriodType || undefined,
        periodCount: specPeriodCount,
        days,
        fixedEndDt: specFixedEndDt,
      })
    : null;
  const specHardExpiryPeriodText = (() => {
    if (!specFixedEndDt || !specExpectedRange) return null;
    const dotEnd = specFixedEndDt.replace(/-/g, '.');
    if (
      specPeriodType === 'FIXED' ||
      (specPeriodCount <= 0 && days <= 0)
    ) {
      return `~${dotEnd} 마감`;
    }
    if (specExpectedRange.isCappedByHardExpiry) {
      return `${specExpectedRange.periodLabel} · ~${dotEnd}`;
    }
    return `${specExpectedRange.periodLabel} (최대 ~${dotEnd})`;
  })();
  const benefitTokens: KioskBenefitToken[] = [];
  const hasAnyUsageRestriction = Boolean(dayInfo.chipLabel || timeLabel || dailyLimit > 0 || zoneInfo.chipLabel);

  if (resolvedLogicType === 'TIME') {
    const totalMinutes = totalCount > 0 ? totalCount : durationMin;
    benefitTokens.push({ icon: '⏱️', label: '총 ', highlight: `${totalMinutes}분`, suffix: ' 제공' });
    benefitTokens.push({
      icon: '📅',
      label: specHardExpiryPeriodText || (days > 0 ? `유효기간 ${days}일` : '시간 차감형'),
    });
    benefitTokens.push({ icon: '⛳', label: `1회 ${durationMin}분` });
  } else if (resolvedLogicType === 'COUNT') {
    benefitTokens.push({ icon: '🎫', label: '총 ', highlight: `${totalCount}${countUnit}`, suffix: ' 제공' });
    benefitTokens.push({
      icon: '📅',
      label: specHardExpiryPeriodText || (days > 0 ? `유효기간 ${days}일` : (isDispenser ? '볼 박스 차감형' : '횟수 차감형')),
    });
    if (!skipDurationInDispenser) {
      benefitTokens.push({ icon: '⏱️', label: `1회 ${durationMin}분` });
    }
  } else if (resolvedLogicType === 'LESSON') {
    if (totalCount > 0) {
      benefitTokens.push({ icon: '🎓', label: '레슨 ', highlight: `${totalCount}회` });
    } else if (days > 0) {
      benefitTokens.push({ icon: '🎓', label: '레슨 ', highlight: `${days}일` });
    } else {
      benefitTokens.push({ icon: '🎓', label: '전문 프로 레슨' });
    }
    benefitTokens.push({
      icon: '📅',
      label: specHardExpiryPeriodText || (days > 0 ? `유효기간 ${days}일` : '일정 협의'),
    });
    benefitTokens.push({ icon: '⏱️', label: `회당 ${durationMin}분` });
  } else if (resolvedLogicType === 'COMPLEX') {
    if (specHardExpiryPeriodText) {
      benefitTokens.push({ icon: '📅', label: specHardExpiryPeriodText });
    } else if (days > 0) {
      benefitTokens.push({ icon: '📅', label: '유효기간 ', highlight: `${days}일` });
    }
    if (totalCount > 0) {
      benefitTokens.push({ icon: '🎫', label: '총 ', highlight: `${totalCount}${countUnit}` });
    }
    if (benefitTokens.length === 0) {
      benefitTokens.push({ icon: '📦', label: '복합 멤버십 패키지' });
    }
    if (!skipDurationInDispenser) {
      benefitTokens.push({ icon: '⏱️', label: `1회 ${durationMin}분` });
    }
  } else if (resolvedLogicType === 'PAR3') {
    benefitTokens.push({ icon: '⛳', label: '파3 라운딩 이용권' });
    benefitTokens.push({ icon: '⏱️', label: `회당 ${durationMin}분` });
  } else if (resolvedLogicType === 'RETAIL') {
    benefitTokens.push({ icon: '🛍️', label: '매장 현장 구매 상품' });
  } else if (resolvedLogicType === 'RENTAL') {
    benefitTokens.push({ icon: '🔑', label: '대여기간 ', highlight: `${days > 0 ? days : 30}일` });
    benefitTokens.push({ icon: '📅', label: '기간 연장 전용' });
  } else if (resolvedLogicType === 'DAILY') {
    benefitTokens.push({ icon: '⛳', label: '당일 1회 이용' });
    benefitTokens.push({ icon: '⏱️', label: '', highlight: `${durationMin}분`, suffix: ' 이용' });
  } else {
    // PERIOD (정기 회원권)
    if (specHardExpiryPeriodText) {
      benefitTokens.push({
        icon: '📅',
        label: '',
        highlight: specHardExpiryPeriodText,
      });
    } else {
      benefitTokens.push({
        icon: '📅',
        label: days > 0 ? '유효기간 ' : '정기 ',
        highlight: days > 0 ? `${days}일` : '회원권',
      });
    }
    if (!skipDurationInDispenser) {
      benefitTokens.push({
        icon: '⏱️',
        label: `1회 ${durationMin}분`,
      });
    }
    if (!hasAnyUsageRestriction) {
      benefitTokens.push({
        icon: context?.hasActiveMembership ? '🔗' : '♾️',
        label: context?.hasActiveMembership ? '만료일 이후 연장 가능' : '전일·종일 자유 이용',
      });
    } else if (context?.hasActiveMembership) {
      benefitTokens.push({
        icon: '🔗',
        label: '만료일 이후 연장 가능',
      });
    }
  }

  // 3. PaymentTerminal 결제 직전 1줄 요약 문자열 (기본 스펙 + 실제 설정된 제한 항목만 유동 조합)
  const summaryParts: string[] = [];
  if (resolvedLogicType === 'DAILY') {
    summaryParts.push('당일 1회');
    summaryParts.push(`${durationMin}분 이용`);
  } else if (resolvedLogicType === 'TIME') {
    const totalMinutes = totalCount > 0 ? totalCount : durationMin;
    summaryParts.push(`총 ${totalMinutes}분`);
    if (specHardExpiryPeriodText) summaryParts.push(specHardExpiryPeriodText);
    else if (days > 0) summaryParts.push(`유효기간 ${days}일`);
    summaryParts.push(`1회 ${durationMin}분`);
  } else if (resolvedLogicType === 'COUNT') {
    if (totalCount > 0) summaryParts.push(`총 ${totalCount}${countUnit}`);
    if (specHardExpiryPeriodText) summaryParts.push(specHardExpiryPeriodText);
    else if (days > 0) summaryParts.push(`유효기간 ${days}일`);
    if (!skipDurationInDispenser) summaryParts.push(`1회 ${durationMin}분`);
  } else if (resolvedLogicType === 'LESSON') {
    if (totalCount > 0) summaryParts.push(`레슨 ${totalCount}회`);
    if (specHardExpiryPeriodText) summaryParts.push(specHardExpiryPeriodText);
    else if (days > 0) summaryParts.push(`유효기간 ${days}일`);
    summaryParts.push(`회당 ${durationMin}분`);
  } else if (resolvedLogicType === 'PAR3') {
    summaryParts.push('파3 라운딩');
    summaryParts.push(`회당 ${durationMin}분`);
  } else if (resolvedLogicType === 'RETAIL') {
    summaryParts.push('매장 현장 구매 상품');
  } else if (resolvedLogicType === 'RENTAL') {
    summaryParts.push(`라카 연장`);
    if (days > 0) summaryParts.push(`${days}일`);
  } else if (resolvedLogicType === 'COMPLEX') {
    if (bundleItems.length > 0) {
      summaryParts.push(bundleItems.join(' + '));
    } else {
      summaryParts.push('복합 패키지');
    }
    if (specHardExpiryPeriodText) summaryParts.push(specHardExpiryPeriodText);
    else if (days > 0) summaryParts.push(`유효기간 ${days}일`);
  } else {
    if (specHardExpiryPeriodText) summaryParts.push(specHardExpiryPeriodText);
    else if (days > 0) summaryParts.push(`유효기간 ${days}일`);
    if (!skipDurationInDispenser) summaryParts.push(`1회 ${durationMin}분`);
  }

  if (exceptionDurationInfo) {
    summaryParts.push(exceptionDurationInfo.label);
  }
  if (genderInfo.label) {
    summaryParts.push(genderInfo.label);
  }
  if (dayInfo.summaryLabel) {
    summaryParts.push(dayInfo.summaryLabel);
  }
  if (timeLabel) {
    summaryParts.push(timeLabel);
  }
  if (
    dailyLimit > 0 &&
    resolvedLogicType !== 'DAILY' &&
    resolvedLogicType !== 'RENTAL' &&
    resolvedLogicType !== 'RETAIL'
  ) {
    summaryParts.push(isDispenser ? `1일 ${dailyLimit} BOX 제한` : `1일 ${dailyLimit}회 제한`);
  }
  if (zoneInfo.summaryLabel) {
    summaryParts.push(zoneInfo.summaryLabel);
  }

  return {
    resolvedLogicType,
    headerTypeBadge,
    durationMin,
    days,
    totalCount,
    dailyLimit,
    benefitTokens,
    restrictionChips,
    checkoutSummaryLine: summaryParts.join(' · '),
  };
}

function getKstDayAndHhmm(now: Date): {
  curYmd: string;
  curEn: string;
  curKr: string;
  curHhmm: string;
  isWeekendDay: boolean;
} {
  const kstFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = kstFormatter.formatToParts(now);
  const yearStr = parts.find((p) => p.type === 'year')?.value || '2026';
  const monthStr = (parts.find((p) => p.type === 'month')?.value || '01').padStart(2, '0');
  const dayStr = (parts.find((p) => p.type === 'day')?.value || '01').padStart(2, '0');
  const wkShort = (parts.find((p) => p.type === 'weekday')?.value || '').toLowerCase().slice(0, 3);
  const hourStr = parts.find((p) => p.type === 'hour')?.value || '00';
  const minStr = parts.find((p) => p.type === 'minute')?.value || '00';
  const normalizedHour = hourStr === '24' ? '00' : hourStr.padStart(2, '0');
  const curEn = EN_TO_KR_DAY[wkShort] ? wkShort : JS_WEEKDAY_TO_EN[now.getDay()] || 'mon';
  const curKr = EN_TO_KR_DAY[curEn] || '월';
  return {
    curYmd: `${yearStr}${monthStr}${dayStr}`,
    curEn,
    curKr,
    curHhmm: `${normalizedHour}:${minStr.padStart(2, '0')}`,
    isWeekendDay: curEn === 'sat' || curEn === 'sun',
  };
}

function checkHhmmInSlotRange(curHhmm: string, rawSlot: unknown): { matched: boolean; rangeLabel: string } | null {
  if (rawSlot && typeof rawSlot === 'object' && !Array.isArray(rawSlot)) {
    const rec = rawSlot as Record<string, unknown>;
    if (rec.enabled === false || rec.active === false || rec.closed === true) {
      return { matched: false, rangeLabel: '이용 불가 요일' };
    }
  }
  const extracted = extractSlotRangeString(rawSlot);
  if (!extracted) return null;
  const m = extracted.match(/(\d{1,2}:\d{2})\s*[~-]\s*(\d{1,2}:\d{2})/);
  if (!m) return null;
  const s = padHhmmToken(m[1]);
  const e = padHhmmToken(m[2]);
  const label = `${s}~${e}`;
  if (s === '00:00' && (e === '23:59' || e === '24:00')) {
    return { matched: true, rangeLabel: label };
  }
  const matched = s <= e ? curHhmm >= s && curHhmm <= e : curHhmm >= s || curHhmm <= e;
  return { matched, rangeLabel: label };
}

function checkBayZoneCompatibility(
  prod: Product,
  selectedBay: Bay,
  zoneLabelMap?: Record<string, string>
): { ok: boolean; requiredLabel: string | null } {
  // [DH-9] Way A 패키지는 부모가 아닌 BAY 하위 구성품의 child_access_rules로 타석 층/구역 적격성을 검증한다.
  const bayChildRules = isKioskGuestWalkinPackage(prod) ? resolveKioskWalkinPackageBayChildRules(prod) : null;
  const rules = bayChildRules ?? parseRecord(prod.access_rules);
  const allowedCats = (
    Array.isArray(rules.allowed_scheduler_categories)
      ? rules.allowed_scheduler_categories
      : Array.isArray(rules.allowed_categories)
        ? rules.allowed_categories
        : []
  )
    .map((x: unknown) => String(x || '').trim().toUpperCase())
    .filter(Boolean);

  const allowedZones = (Array.isArray(rules.allowed_zones) ? rules.allowed_zones : [])
    .map((x: unknown) => String(x || '').trim().toUpperCase())
    .filter(Boolean);

  const rawAllowed = [...allowedCats, ...allowedZones];
  if (rawAllowed.length === 0) {
    return { ok: true, requiredLabel: null };
  }

  const labelMap = mergeProductZoneLabelMap(prod, zoneLabelMap);
  const formatRequired = (codes: string[]) => {
    const cleaned = codes.filter((c) => !['ALL', 'GENERAL', 'BAY', 'BAT', 'TEEBOX', 'MAIN', '전체'].includes(c));
    if (cleaned.length === 0) return '지정 구역';
    return cleaned.map((c) => labelMap[c] || DEFAULT_ZONE_FALLBACK_LABELS[c] || c).join('·');
  };

  const bayFloor =
    normalizeFloorZoneToken(selectedBay.floor ?? selectedBay.floor_no) ||
    (selectedBay.floor ? String(selectedBay.floor).trim().toUpperCase() : '');
  const bayZone = String(selectedBay.zone_code || 'BAY').trim().toUpperCase();

  // 1. 물리 층 제한 검증 (ReservationValidationService.validate_access_rules step 0 정합 — B1/B1F/-1 정규화 포함)
  if (bayFloor && allowedZones.length > 0) {
    const floorLikeZones = allowedZones.filter((az) => Boolean(normalizeFloorZoneToken(az)));
    const normalizedAllowedFloors = floorLikeZones.map((az) => normalizeFloorZoneToken(az));
    const hasWildcardZone = allowedZones.some((a) => ['ALL', 'GENERAL', 'BAY', 'BAT', 'TEEBOX', '전체'].includes(a));
    if (floorLikeZones.length > 0 && !hasWildcardZone && !normalizedAllowedFloors.includes(bayFloor)) {
      return { ok: false, requiredLabel: formatRequired(floorLikeZones) };
    }
  }

  // 2. 타석 zone_code 검증 (step 1 정합)
  if (bayZone && !['', 'BAY', 'BAT', 'TEEBOX', 'GENERAL', 'ALL', 'MAIN'].includes(bayZone) && allowedZones.length > 0) {
    const hasWildcardZone = allowedZones.some((a) => ['ALL', 'GENERAL', 'BAY', 'BAT', 'TEEBOX', '전체'].includes(a));
    if (!hasWildcardZone && !allowedZones.includes(bayZone)) {
      return { ok: false, requiredLabel: formatRequired(allowedZones) };
    }
  }

  // 3. 스케줄러 카테고리 검증 (step 2 정합)
  if (allowedCats.length > 0) {
    const targetCat = bayZone || 'BAY';
    const isCatAllowed =
      rawAllowed.includes(targetCat) ||
      rawAllowed.some((a) => a === 'ALL' || a === 'GENERAL' || a === '전체') ||
      (['BAY', 'BAT', 'TEEBOX', 'MAIN'].includes(targetCat) &&
        rawAllowed.some((a) => ['BAY', 'BAT', 'TEEBOX', 'MAIN', '타석'].includes(a)));
    if (!isCatAllowed) {
      return { ok: false, requiredLabel: formatRequired(allowedCats) };
    }
  }

  return { ok: true, requiredLabel: null };
}

/**
 * 일일 타석권 즉시 배정(ALLOCATE_DAILY / SELECT_DAILY_PASS / 동반자 일일권 매칭) 시
 * ① 다음 예약까지 남은 시간 초과, ② 선택 타석 층/구역 불일치, ③ 현재 요일·공휴일·시간대 불일치를 판정합니다.
 * ※ 정기권·쿠폰권 사전 구매(PURCHASE_PRODUCT)에는 호출하지 않으며, 사전 구매는 항상 허용됩니다.
 */
export function evaluateDailyPassEligibility(
  prod: Product,
  options: DailyPassEligibilityOptions = {}
): DailyPassEligibilityResult {
  const durationMin = resolveKioskProductDurationMin(prod);
  const { maxAssignableMin, nextLimitResStartTime, selectedBay, zoneLabelMap } = options;

  // 1순위: 다음 예약까지 남은 최대 배정 가능 시간(maxAssignableMin) 초과 검증 (기존 G05 규약 100% 보존)
  if (typeof maxAssignableMin === 'number' && maxAssignableMin > 0 && durationMin > maxAssignableMin) {
    const nextResLabel = nextLimitResStartTime || '예정';
    return {
      eligible: false,
      reasonCode: 'DURATION_EXCEEDED',
      badgeLabel: `⚠️ 최대 ${maxAssignableMin}분 가능 (초과)`,
      buttonLabel: `다음 예약(${nextResLabel})으로 선택 불가 (최대 ${maxAssignableMin}분)`,
      modalTitle: '이용 시간 초과 상품 안내',
      modalMessage: `선택하신 타석은 다음 예약(${nextResLabel})으로 인해 최대 [${maxAssignableMin}분]까지만 이용 가능합니다.\n\n${durationMin}분 상품을 이용하시려면 우측 상단 [×] 닫기 버튼을 눌러 다른 타석을 선택해 주세요.`,
    };
  }

  // 2순위: 선택한 타석의 물리 층(floor) / 구역(zone_code) 호환성 검증
  if (selectedBay) {
    const zoneCheck = checkBayZoneCompatibility(prod, selectedBay, zoneLabelMap);
    if (!zoneCheck.ok) {
      const reqZone = zoneCheck.requiredLabel || '지정 구역';
      return {
        eligible: false,
        reasonCode: 'ZONE_MISMATCH',
        badgeLabel: `📍 ${reqZone} 전용`,
        buttonLabel: `선택 타석 이용 불가 (${reqZone} 전용)`,
        modalTitle: '타석 구역 제한 상품 안내',
        modalMessage: `선택하신 상품은 [${reqZone} 전용] 상품으로 현재 선택하신 ${selectedBay.bay_no}번 타석에서는 이용할 수 없습니다.\n\n다른 상품을 선택하시거나 타석을 변경해 주세요.`,
      };
    }
  }

  // 3순위: 현재 KST 요일 · 공휴일(today_day_type) · 시간대 적합성 검증
  // [DH-9] Way A 패키지는 BAY 하위 구성품의 child_access_rules(요일·시간대·공휴일)도 함께 평가한다.
  const parentRules = parseRecord(prod.access_rules);
  const bayChildRules = isKioskGuestWalkinPackage(prod) ? resolveKioskWalkinPackageBayChildRules(prod) : null;
  const rules = bayChildRules ? { ...parentRules, ...bayChildRules } : parentRules;
  const metaObj = parseRecord(prod.meta_data);
  const timeSummary = summarizeTimeRestriction(rules, metaObj, prod.schedule_notice);
  const daySummary = summarizeDayRestriction(rules);
  const nowDate = options.now ?? TimeMaster.getSyncedDate();
  const { curYmd, curEn, curKr, curHhmm, isWeekendDay } = getKstDayAndHhmm(nowDate);
  const rawEvalYmd = String(prod.evaluated_ymd || '').replace(/\D/g, '');
  const isSameEvaluatedDay = !rawEvalYmd || rawEvalYmd === curYmd;

  // 3-0. 실시간 매장 휴무일(WS settings_updated / getStoreInfo) 및 매장 영업시간 검증
  const effectiveDayType = String(
    (isSameEvaluatedDay ? prod.today_day_type : null) || (isWeekendDay ? 'WEEKEND' : 'WEEKDAY')
  ).toUpperCase();

  if (options.isStoreClosed === true || effectiveDayType === 'STORE_CLOSED') {
    const reasonText = options.storeClosedReason ? ` (${options.storeClosedReason})` : '';
    return {
      eligible: false,
      reasonCode: 'SCHEDULE_MISMATCH',
      badgeLabel: '⏰ 매장 휴무일',
      buttonLabel: '매장 휴무일로 선택 불가',
      modalTitle: '매장 휴무일 안내',
      modalMessage: `오늘은 매장 휴무일${reasonText}로 일일 타석권을 배정할 수 없습니다.`,
    };
  }

  if (options.isStore24h !== true && options.storeOpenTime && options.storeCloseTime) {
    const normOpen = padHhmmToken(options.storeOpenTime);
    const rawClose = padHhmmToken(options.storeCloseTime);
    const normClose = rawClose === '00:00' && normOpen !== '00:00' ? '24:00' : rawClose;
    const storeHoursCheck = checkHhmmInSlotRange(curHhmm, `${normOpen}-${normClose}`);
    if (storeHoursCheck && !storeHoursCheck.matched) {
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `⏰ 영업시간 외 (${storeHoursCheck.rangeLabel})`,
        buttonLabel: `매장 영업시간 외 (${storeHoursCheck.rangeLabel})`,
        modalTitle: '매장 영업시간 안내',
        modalMessage: `현재 매장 영업시간(${storeHoursCheck.rangeLabel})이 아니므로 일일 타석권을 즉시 배정할 수 없습니다.`,
      };
    }
  }

  // 3-A. 백엔드 실시간 공휴일/시간대 판정이 당일 기준 명시적 불가(false)이고, 커스텀 시각 오버라이드가 없는 경우 우선 반영
  if (prod.is_usable_now === false && !options.now && isSameEvaluatedDay) {
    const reasonDetail = prod.unusable_now_reason || '현재 요일 또는 시간대에는 이용할 수 없는 상품입니다.';
    const compactCondition = timeSummary || daySummary.chipLabel || '시간 제한';
    return {
      eligible: false,
      reasonCode: 'SCHEDULE_MISMATCH',
      badgeLabel: `⏰ 이용 시간 외 (${compactCondition})`,
      buttonLabel: `현재 이용 불가 (${compactCondition})`,
      modalTitle: '이용 가능 요일·시간 안내',
      modalMessage: `${reasonDetail}\n\n현재 즉시 이용 가능한 다른 일일 타석권을 선택해 주세요.`,
    };
  }

  const weeklySchedule = rules.weekly_schedule;
  const allowedDays = rules.allowed_days ?? rules.days ?? rules.available_days;
  const holidaySchedule = rules.holiday_schedule;
  const timeSlots = rules.time_slots ?? rules.allowed_time_slots;
  const timeObj = parseRecord(rules.time);
  const availStart = rules.available_start_time ?? rules.start_time ?? timeObj.start ?? timeObj.start_time;
  const availEnd = rules.available_end_time ?? rules.end_time ?? timeObj.end ?? timeObj.end_time;

  // 공휴일 검증
  if (effectiveDayType === 'PUBLIC_HOLIDAY') {
    if (isHolidayClosedSetting(holidaySchedule)) {
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: '📆 공휴일 이용 불가',
        buttonLabel: '공휴일 이용 불가 상품',
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: '선택하신 상품은 공휴일 이용이 제한된 상품입니다.\n다른 일일 타석권을 선택해 주세요.',
      };
    }
    const holRange = checkHhmmInSlotRange(curHhmm, holidaySchedule);
    if (holRange) {
      if (!holRange.matched) {
        return {
          eligible: false,
          reasonCode: 'SCHEDULE_MISMATCH',
          badgeLabel: `⏰ 이용 시간 외 (${holRange.rangeLabel})`,
          buttonLabel: `현재 이용 불가 (${holRange.rangeLabel})`,
          modalTitle: '이용 가능 요일·시간 안내',
          modalMessage: `선택하신 상품은 공휴일 허용 시간대(${holRange.rangeLabel})에만 이용 가능합니다.\n다른 일일 타석권을 선택해 주세요.`,
        };
      }
      // Why: 공휴일 전용 허용 시간대(holiday_schedule)가 매칭되면 평일 공휴일에도
      // 하단 allowed_days/weekly_schedule(SAT·SUN) 검사로 흘려보내 오차단하지 않도록 즉시 허용 반환한다.
      return {
        eligible: true,
        reasonCode: 'OK',
        badgeLabel: null,
        buttonLabel: null,
        modalTitle: null,
        modalMessage: null,
      };
    }
      // Why(H1): 유효 범위는 상단 if (holRange)에서 이미 반환되므로, 빈 dict({})·미파싱 값은
      // 건너뛰지 않고 반드시 하단 평일 전용/allowedDays/weeklySchedule 공휴일 검증을 거친다.
      if (daySummary.chipLabel?.startsWith('평일 전용')) {
        return {
          eligible: false,
          reasonCode: 'SCHEDULE_MISMATCH',
          badgeLabel: '📆 평일 전용 (공휴일 제외)',
          buttonLabel: '공휴일 선택 불가 (평일 전용)',
          modalTitle: '이용 가능 요일·시간 안내',
          modalMessage: '선택하신 상품은 평일 전용 상품으로 공휴일에는 이용할 수 없습니다.\n다른 일일 타석권을 선택해 주세요.',
        };
      }
      if (Array.isArray(allowedDays) && allowedDays.length > 0) {
        const holCheckTokens = new Set<string>();
        for (const d of allowedDays) {
          const asNum = Number(d);
          if (Number.isInteger(asNum) && NUM_TO_EN_DAY[asNum]) {
            holCheckTokens.add(NUM_TO_EN_DAY[asNum]);
          } else {
            holCheckTokens.add(String(d).toLowerCase().trim().replace(/요일$/, ''));
          }
        }
        const allowsHolidayByTokens =
          holCheckTokens.has('all') ||
          holCheckTokens.has('전체') ||
          holCheckTokens.has('매일') ||
          holCheckTokens.has('hol') ||
          holCheckTokens.has('holiday') ||
          holCheckTokens.has('공휴일') ||
          holCheckTokens.has('weekend') ||
          holCheckTokens.has('weekends') ||
          holCheckTokens.has('주말') ||
          holCheckTokens.has('sat') ||
          holCheckTokens.has('sun') ||
          holCheckTokens.has('토') ||
          holCheckTokens.has('일') ||
          CANONICAL_EN_DAYS.every((d) => holCheckTokens.has(d)) ||
          CANONICAL_KR_DAYS.every((d) => holCheckTokens.has(d));
        if (!allowsHolidayByTokens) {
          return {
            eligible: false,
            reasonCode: 'SCHEDULE_MISMATCH',
            badgeLabel: '📆 공휴일 이용 불가',
            buttonLabel: '공휴일 이용 불가 상품',
            modalTitle: '이용 가능 요일·시간 안내',
            modalMessage: '선택하신 상품은 공휴일 이용이 제한된 상품입니다.\n다른 일일 타석권을 선택해 주세요.',
          };
        }
      } else if (weeklySchedule && typeof weeklySchedule === 'object' && !Array.isArray(weeklySchedule)) {
        const activeKeys = Object.entries(weeklySchedule as Record<string, unknown>)
          .filter(([, v]) => isActiveScheduleSlot(v))
          .map(([k]) => k.toLowerCase().trim());
        const weekdayOnlySet = new Set(['mon', 'tue', 'wed', 'thu', 'fri']);
        if (activeKeys.length > 0 && activeKeys.every((k) => weekdayOnlySet.has(k))) {
          return {
            eligible: false,
            reasonCode: 'SCHEDULE_MISMATCH',
            badgeLabel: '📆 공휴일 이용 불가',
            buttonLabel: '공휴일 이용 불가 상품',
            modalTitle: '이용 가능 요일·시간 안내',
            modalMessage: '선택하신 상품은 공휴일 이용이 제한된 상품입니다.\n다른 일일 타석권을 선택해 주세요.',
          };
        }
      }
  }

  // 허용 요일(allowed_days) 검증
  if (Array.isArray(allowedDays) && allowedDays.length > 0) {
    const adTokens = new Set<string>();
    for (const d of allowedDays) {
      const asNum = Number(d);
      if (Number.isInteger(asNum) && NUM_TO_EN_DAY[asNum]) {
        adTokens.add(NUM_TO_EN_DAY[asNum]);
      } else {
        adTokens.add(String(d).toLowerCase().trim().replace(/요일$/, ''));
      }
    }
    const isAll =
      adTokens.has('all') ||
      adTokens.has('전체') ||
      adTokens.has('매일') ||
      CANONICAL_EN_DAYS.every((d) => adTokens.has(d)) ||
      CANONICAL_KR_DAYS.every((d) => adTokens.has(d));
    const isWkdayOk =
      effectiveDayType === 'WEEKDAY' &&
      !isWeekendDay &&
      (adTokens.has('weekday') || adTokens.has('weekdays') || adTokens.has('평일'));
    const isWkendOk =
      (effectiveDayType === 'WEEKEND' || effectiveDayType === 'PUBLIC_HOLIDAY' || isWeekendDay) &&
      (adTokens.has('weekend') || adTokens.has('weekends') || adTokens.has('주말'));
    const isHolidayOk =
      effectiveDayType === 'PUBLIC_HOLIDAY' &&
      (adTokens.has('hol') ||
        adTokens.has('holiday') ||
        adTokens.has('공휴일') ||
        adTokens.has('weekend') ||
        adTokens.has('weekends') ||
        adTokens.has('주말') ||
        adTokens.has('sat') ||
        adTokens.has('sun') ||
        adTokens.has('토') ||
        adTokens.has('일'));

    const isDayTokenMatch =
      effectiveDayType === 'PUBLIC_HOLIDAY'
        ? false
        : adTokens.has(curEn) || adTokens.has(curKr);
    if (!isAll && !isWkdayOk && !isWkendOk && !isHolidayOk && !isDayTokenMatch) {
      const label = daySummary.chipLabel || '요일 제한';
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `📆 ${label}`,
        buttonLabel: `오늘(${curKr}) 선택 불가 (${label})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품은 [${label}] 상품으로 오늘(${curKr}요일)은 이용할 수 없습니다.\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
  } else if (typeof allowedDays === 'string' && allowedDays.trim()) {
    const lower = allowedDays.trim().toLowerCase();
    if ((lower === 'weekday' || lower === 'weekdays' || lower === '평일') && (effectiveDayType !== 'WEEKDAY' || isWeekendDay)) {
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: '📆 평일 전용',
        buttonLabel: '오늘 선택 불가 (평일 전용)',
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: '선택하신 상품은 [평일 전용] 상품입니다.\n다른 일일 타석권을 선택해 주세요.',
      };
    }
    if ((lower === 'weekend' || lower === 'weekends' || lower === '주말') && !isWeekendDay && effectiveDayType !== 'PUBLIC_HOLIDAY') {
      const label = daySummary.chipLabel || '주말 전용';
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `📆 ${label}`,
        buttonLabel: `오늘 선택 불가 (${label})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품은 [${label}] 상품입니다.\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
  }

  // 주간 스케줄(weekly_schedule) 검증
  if (weeklySchedule && typeof weeklySchedule === 'object' && !Array.isArray(weeklySchedule)) {
    const rawEntries = Object.entries(weeklySchedule as Record<string, unknown>).filter(
      ([, v]) => v !== null && v !== undefined && String(v).trim() !== ''
    );
    const activeEntries = rawEntries.filter(([, v]) => isActiveScheduleSlot(v));
    if (rawEntries.length > 0) {
      const rawMap = new Map(rawEntries.map(([k, v]) => [k.toLowerCase().trim(), v]));
      const wsMap = new Map(activeEntries.map(([k, v]) => [k.toLowerCase().trim(), v]));
      let todaySlot: unknown;
      if (effectiveDayType === 'PUBLIC_HOLIDAY') {
        if (rawMap.has('hol') || rawMap.has('holiday')) {
          todaySlot = wsMap.get('hol') ?? wsMap.get('holiday');
        } else if (isWeekendDay) {
          // Why(H3): 주말 공휴일(예: 토요일 공휴일)에 당일 요일이 명시 휴무/미설정이면 일요일 슬롯으로 폴백하지 않는다.
          todaySlot = wsMap.get(curEn);
        } else {
          todaySlot = wsMap.get('sun') ?? wsMap.get('sat');
        }
      } else {
        todaySlot = wsMap.get(curEn);
      }
      if (!todaySlot) {
        const label = daySummary.chipLabel || '지정 요일 전용';
        return {
          eligible: false,
          reasonCode: 'SCHEDULE_MISMATCH',
          badgeLabel: `📆 ${label}`,
          buttonLabel: `오늘(${curKr}) 선택 불가 (${label})`,
          modalTitle: '이용 가능 요일·시간 안내',
          modalMessage: `선택하신 상품은 [${label}] 상품으로 오늘(${curKr}요일)은 이용할 수 없습니다.\n다른 일일 타석권을 선택해 주세요.`,
        };
      }
      const wsRange = checkHhmmInSlotRange(curHhmm, todaySlot);
      if (wsRange && !wsRange.matched) {
        return {
          eligible: false,
          reasonCode: 'SCHEDULE_MISMATCH',
          badgeLabel: `⏰ 이용 시간 외 (${wsRange.rangeLabel})`,
          buttonLabel: `현재 이용 불가 (${wsRange.rangeLabel})`,
          modalTitle: '이용 가능 요일·시간 안내',
          modalMessage: `선택하신 상품의 오늘 이용 가능 시간대는 [${wsRange.rangeLabel}]입니다. (현재 시각: ${curHhmm})\n다른 일일 타석권을 선택해 주세요.`,
        };
      }
      return {
        eligible: true,
        reasonCode: 'OK',
        badgeLabel: null,
        buttonLabel: null,
        modalTitle: null,
        modalMessage: null,
      };
    }
  }

  // 시간대(time_slots / available_start_time~end_time / time_range_desc) 검증
  if (Array.isArray(timeSlots) && timeSlots.length > 0) {
    if (!isActiveScheduleSlot(timeSlots)) {
      const label = daySummary.chipLabel || '요일 제한';
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `📆 ${label}`,
        buttonLabel: `오늘(${curKr}) 선택 불가 (${label})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품은 오늘(${curKr}요일) 이용할 수 없는 상품입니다.\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
    const checks = timeSlots
      .map((sl) => checkHhmmInSlotRange(curHhmm, sl))
      .filter((c): c is { matched: boolean; rangeLabel: string } => c !== null);
    if (checks.length > 0 && !checks.some((c) => c.matched)) {
      const validLabels = checks.map((c) => c.rangeLabel).filter((l) => l !== '이용 불가 요일');
      const joined = (validLabels.length > 0 ? validLabels : checks.map((c) => c.rangeLabel)).join(', ');
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `⏰ 이용 시간 외 (${joined})`,
        buttonLabel: `현재 이용 불가 (${joined})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품의 이용 가능 시간대는 [${joined}]입니다. (현재 시각: ${curHhmm})\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
  } else if (timeSlots && typeof timeSlots === 'object' && !Array.isArray(timeSlots)) {
    const isWknd = effectiveDayType === 'WEEKEND' || effectiveDayType === 'PUBLIC_HOLIDAY' || isWeekendDay;
    const tsMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(timeSlots as Record<string, unknown>)) {
      // Why: JS에서 String([]) === "" 이므로 문자열일 때만 빈 문자열을 제외하고 빈 배열([]) 명시 휴무 키를 보존한다.
      if (v !== null && v !== undefined && (typeof v !== 'string' || v.trim() !== '')) {
        tsMap.set(k.trim().toLowerCase(), v);
      }
    }
    let targetSlot: unknown;
    if (effectiveDayType === 'PUBLIC_HOLIDAY') {
      targetSlot = tsMap.get('hol') ?? tsMap.get('holiday') ?? tsMap.get('공휴일');
      if (targetSlot === undefined && isWeekendDay) {
        targetSlot = tsMap.get(curEn) ?? tsMap.get(curKr) ?? tsMap.get(`${curKr}요일`);
      }
      if (targetSlot === undefined) {
        targetSlot = tsMap.get('weekend') ?? tsMap.get('주말');
      }
      if (targetSlot === undefined && !isWeekendDay) {
        targetSlot =
          tsMap.get('sun') ??
          tsMap.get('sat') ??
          tsMap.get('일') ??
          tsMap.get('토') ??
          tsMap.get('일요일') ??
          tsMap.get('토요일');
      }
      if (targetSlot === undefined) {
        targetSlot = tsMap.get('all') ?? tsMap.get('전체');
      }
    } else {
      targetSlot = tsMap.get(curEn) ?? tsMap.get(curKr) ?? tsMap.get(`${curKr}요일`);
      if (targetSlot === undefined) {
        targetSlot = isWknd
          ? (tsMap.get('weekend') ?? tsMap.get('주말'))
          : (tsMap.get('weekday') ?? tsMap.get('평일'));
      }
      if (targetSlot === undefined) {
        targetSlot = tsMap.get('all') ?? tsMap.get('전체');
      }
    }
    if (targetSlot !== undefined && !isActiveScheduleSlot(targetSlot)) {
      const label = daySummary.chipLabel || '요일 제한';
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `📆 ${label}`,
        buttonLabel: `오늘(${curKr}) 선택 불가 (${label})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품은 오늘(${curKr}요일) 이용할 수 없는 상품입니다.\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
    if (Array.isArray(targetSlot)) {
      const checks = targetSlot
        .map((sl) => checkHhmmInSlotRange(curHhmm, sl))
        .filter((c): c is { matched: boolean; rangeLabel: string } => c !== null);
      if (checks.length > 0 && !checks.some((c) => c.matched)) {
        const validLabels = checks.map((c) => c.rangeLabel).filter((l) => l !== '이용 불가 요일');
        const joined = (validLabels.length > 0 ? validLabels : checks.map((c) => c.rangeLabel)).join(', ');
        return {
          eligible: false,
          reasonCode: 'SCHEDULE_MISMATCH',
          badgeLabel: `⏰ 이용 시간 외 (${joined})`,
          buttonLabel: `현재 이용 불가 (${joined})`,
          modalTitle: '이용 가능 요일·시간 안내',
          modalMessage: `선택하신 상품의 이용 가능 시간대는 [${joined}]입니다. (현재 시각: ${curHhmm})\n다른 일일 타석권을 선택해 주세요.`,
        };
      }
    } else {
      const chk = checkHhmmInSlotRange(curHhmm, targetSlot);
      if (chk && !chk.matched) {
        return {
          eligible: false,
          reasonCode: 'SCHEDULE_MISMATCH',
          badgeLabel: `⏰ 이용 시간 외 (${chk.rangeLabel})`,
          buttonLabel: `현재 이용 불가 (${chk.rangeLabel})`,
          modalTitle: '이용 가능 요일·시간 안내',
          modalMessage: `선택하신 상품의 이용 가능 시간대는 [${chk.rangeLabel}]입니다. (현재 시각: ${curHhmm})\n다른 일일 타석권을 선택해 주세요.`,
        };
      }
    }
  } else if (typeof timeSlots === 'string' && timeSlots.trim()) {
    if (!isActiveScheduleSlot(timeSlots)) {
      const label = daySummary.chipLabel || '요일 제한';
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `📆 ${label}`,
        buttonLabel: `오늘(${curKr}) 선택 불가 (${label})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품은 오늘(${curKr}요일) 이용할 수 없는 상품입니다.\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
    const chk = checkHhmmInSlotRange(curHhmm, timeSlots);
    if (chk && !chk.matched) {
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `⏰ 이용 시간 외 (${chk.rangeLabel})`,
        buttonLabel: `현재 이용 불가 (${chk.rangeLabel})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품의 이용 가능 시간대는 [${chk.rangeLabel}]입니다. (현재 시각: ${curHhmm})\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
  } else if (availStart && availEnd) {
    const chk = checkHhmmInSlotRange(curHhmm, `${String(availStart)}~${String(availEnd)}`);
    if (chk && !chk.matched) {
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `⏰ 이용 시간 외 (${chk.rangeLabel})`,
        buttonLabel: `현재 이용 불가 (${chk.rangeLabel})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품의 이용 가능 시간대는 [${chk.rangeLabel}]입니다. (현재 시각: ${curHhmm})\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
  } else if (typeof rules.time_range_desc === 'string' && rules.time_range_desc.trim()) {
    const chk = checkHhmmInSlotRange(curHhmm, rules.time_range_desc);
    if (chk && !chk.matched) {
      return {
        eligible: false,
        reasonCode: 'SCHEDULE_MISMATCH',
        badgeLabel: `⏰ 이용 시간 외 (${chk.rangeLabel})`,
        buttonLabel: `현재 이용 불가 (${chk.rangeLabel})`,
        modalTitle: '이용 가능 요일·시간 안내',
        modalMessage: `선택하신 상품의 이용 가능 시간대는 [${chk.rangeLabel}]입니다. (현재 시각: ${curHhmm})\n다른 일일 타석권을 선택해 주세요.`,
      };
    }
  }

  return {
    eligible: true,
    reasonCode: 'OK',
    badgeLabel: null,
    buttonLabel: null,
    modalTitle: null,
    modalMessage: null,
  };
}

// ============================================================================
// 🎫 회원권·이용권 상세 확인 모달 전용 스펙 파싱 엔진
// ============================================================================

export interface KioskProductScheduleRow {
  dayLabel: string;
  timeLabel: string;
  tone: 'default' | 'restricted' | 'closed' | 'holiday';
}

export interface KioskProductExceptionRuleRow {
  whenLabel: string;
  benefitLabel: string;
  isLimitRule?: boolean;
  isDurationRule?: boolean;
  isReduction?: boolean;
  isDefaultBase?: boolean;
}

export interface KioskProductDetailHighlight {
  key: 'period' | 'duration' | 'count' | 'total_time' | 'daily_limit' | 'monthly_limit' | 'dispenser_mode';
  label: string;
  value: string;
  subLabel?: string;
}

export interface KioskProductPolicyItem {
  key:
    | 'zone'
    | 'daily_limit'
    | 'monthly_limit'
    | 'gender'
    | 'holding'
    | 'couple_shared'
    | 'lesson_meta';
  label: string;
  value: string;
  description?: string;
  tone: 'emerald' | 'blue' | 'amber' | 'slate' | 'rose';
}

export interface KioskProductDetailSpec {
  summary: KioskProductSpecSummary;
  isDispenserMode: boolean;
  typeLabel: string;
  accentColor: string;
  heroMetrics: KioskProductDetailHighlight[];
  activationGuide: {
    title: string;
    detail: string;
    isExtension: boolean;
  };
  schedule: {
    isAllDayEveryDay: boolean;
    isLessonAppointment?: boolean;
    headline: string;
    subline?: string;
    badgeLabel: string | null;
    rows: KioskProductScheduleRow[];
  };
  exceptionSectionTitle: string;
  exceptionSectionSubtitle: string | null;
  exceptionSectionTone: 'emerald' | 'blue';
  exceptionRules: KioskProductExceptionRuleRow[];
  bundleItems: string[];
  policyItems: KioskProductPolicyItem[];
  noticeText: string | null;
  includesLockerHint: boolean;
}

/**
 * 회원권·쿠폰·시간권·레슨권·복합권 등 자산 구매 상품 선택 시
 * 대형 상세 확인 모달을 선행 표출할지 판정합니다.
 * - 일일 타석권 즉시 배정(ALLOCATE_DAILY) 및 현물/음료(RETAIL)는 1-Tap 속도를 위해 제외합니다.
 */
export function shouldOpenMembershipDetailModal(params: {
  prod: Product;
  isDailyPurpose: boolean;
  isRetailStoreItem: boolean;
}): boolean {
  const { prod, isDailyPurpose, isRetailStoreItem } = params;
  if (isDailyPurpose || isRetailStoreItem) {
    return false;
  }
  const logicUpper = String(prod.logic_type || '').trim().toUpperCase();
  if (
    logicUpper === 'DAILY' ||
    logicUpper === 'RETAIL' ||
    logicUpper === 'GOODS' ||
    logicUpper === 'FNB' ||
    logicUpper === 'ITEM'
  ) {
    return false;
  }
  return !checkIfKioskDailyProduct(prod);
}

function formatSpacedTimeRange(rawRange: string): string {
  const match = rawRange.match(/(\d{1,2}:\d{2})\s*[~-]\s*(\d{1,2}:\d{2})/);
  if (!match) return rawRange.trim();
  return `${padHhmmToken(match[1])} ~ ${padHhmmToken(match[2])}`;
}

function formatDayGroupLabel(orderedEnDays: string[]): string {
  const unique = Array.from(new Set(orderedEnDays)).sort((a, b) => {
    const idxA = CANONICAL_EN_DAYS.indexOf(a as (typeof CANONICAL_EN_DAYS)[number]);
    const idxB = CANONICAL_EN_DAYS.indexOf(b as (typeof CANONICAL_EN_DAYS)[number]);
    return (idxA === -1 ? 99 : idxA) - (idxB === -1 ? 99 : idxB);
  });

  if (unique.length === 7) return '매일 (월~일)';
  if (
    unique.length === 5 &&
    ['mon', 'tue', 'wed', 'thu', 'fri'].every((d) => unique.includes(d))
  ) {
    return '평일 (월~금)';
  }
  if (unique.length === 2 && ['sat', 'sun'].every((d) => unique.includes(d))) {
    return '주말 (토·일)';
  }
  if (unique.length === 1) {
    const kr = EN_TO_KR_DAY[unique[0]] || unique[0];
    return `${kr}요일`;
  }

  // 3일 이상 연속 구간이면 시작~끝으로 축약 (예: 월~목)
  const indices = unique
    .map((d) => CANONICAL_EN_DAYS.indexOf(d as (typeof CANONICAL_EN_DAYS)[number]))
    .filter((i) => i >= 0);
  const isContiguous =
    indices.length === unique.length &&
    indices.length >= 3 &&
    indices.every((idx, i) => (i === 0 ? true : idx === indices[i - 1] + 1));
  if (isContiguous) {
    const startKr = EN_TO_KR_DAY[unique[0]] || unique[0];
    const endKr = EN_TO_KR_DAY[unique[unique.length - 1]] || unique[unique.length - 1];
    return `${startKr}~${endKr}요일`;
  }
  return unique.map((d) => EN_TO_KR_DAY[d] || d).join('·');
}

function getKstYmdTuple(date: Date): { year: number; month: number; day: number } {
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(safeDate);
  return {
    year: Number(parts.find((p) => p.type === 'year')?.value || '2026'),
    month: Number(parts.find((p) => p.type === 'month')?.value || '01'),
    day: Number(parts.find((p) => p.type === 'day')?.value || '01'),
  };
}

function formatYmdDot(year: number, month: number, day: number): string {
  return `${year}.${String(month).padStart(2, '0')}.${String(day).padStart(2, '0')}`;
}

export function normalizeKioskYmd(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  let y = 0;
  let m = 0;
  let d = 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    [y, m, d] = trimmed.split('-').map(Number);
  } else if (/^\d{8}$/.test(trimmed)) {
    y = Number(trimmed.slice(0, 4));
    m = Number(trimmed.slice(4, 6));
    d = Number(trimmed.slice(6, 8));
  } else {
    return null;
  }
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== m - 1 || utc.getUTCDate() !== d) {
    return null;
  }
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function getKstYmdHyphen(now: Date): string {
  const { year, month, day } = getKstYmdTuple(now);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface KioskProductValidityMeta {
  periodType: string;
  fixedEndDt: string | null;
  saleStartDt: string | null;
  saleEndDt: string | null;
  hasInvalidDate: boolean;
}

export function extractKioskProductValidityMeta(prod: {
  access_rules?: unknown;
  rules_detail?: unknown;
  meta_data?: unknown;
  bundle_items?: unknown[] | null;
}): KioskProductValidityMeta {
  const rules = parseRecord(prod.access_rules);
  const detail = parseRecord(prod.rules_detail);
  const metaObj = parseRecord(prod.meta_data);

  const periodType = String(rules.period_type ?? detail.period_type ?? '').trim().toUpperCase();
  const rawFixed = rules.fixed_end_dt ?? detail.fixed_end_dt;
  const hasRawFixed = rawFixed !== undefined && rawFixed !== null && String(rawFixed).trim() !== '';
  const rawSaleStart = metaObj.sale_start_dt;
  const rawSaleEnd = metaObj.sale_end_dt;

  let fixedEndDt = hasRawFixed ? normalizeKioskYmd(rawFixed) : null;
  let hasCorruptChildFixed = false;
  if (Array.isArray(prod.bundle_items)) {
    for (const bi of prod.bundle_items) {
      const childObj = bi as Record<string, unknown>;
      const cRules = parseRecord(childObj?.child_access_rules ?? childObj?.access_rules);
      const cType = String(cRules.period_type ?? '').trim().toUpperCase();
      const cRawFixed = cRules.fixed_end_dt;
      const cHasRawFixed = cRawFixed !== undefined && cRawFixed !== null && String(cRawFixed).trim() !== '';
      if (cType === 'FIXED' || cHasRawFixed) {
        const cFixed = normalizeKioskYmd(cRawFixed);
        if (!cFixed) {
          hasCorruptChildFixed = true;
        } else if (!fixedEndDt || cFixed < fixedEndDt) {
          fixedEndDt = cFixed;
        }
      }
    }
  }

  const saleStartDt =
    rawSaleStart !== undefined && rawSaleStart !== null && String(rawSaleStart).trim() !== ''
      ? normalizeKioskYmd(rawSaleStart)
      : null;
  const saleEndDt =
    rawSaleEnd !== undefined && rawSaleEnd !== null && String(rawSaleEnd).trim() !== ''
      ? normalizeKioskYmd(rawSaleEnd)
      : null;

  const hasInvalidDate =
    ((periodType === 'FIXED' || hasRawFixed) && !normalizeKioskYmd(rawFixed)) ||
    hasCorruptChildFixed ||
    (rawSaleStart !== undefined && rawSaleStart !== null && String(rawSaleStart).trim() !== '' && !saleStartDt) ||
    (rawSaleEnd !== undefined && rawSaleEnd !== null && String(rawSaleEnd).trim() !== '' && !saleEndDt);

  return { periodType, fixedEndDt, saleStartDt, saleEndDt, hasInvalidDate };
}

export interface KioskSaleWindowEval {
  sellable: boolean;
  reason?: string;
  saleStartDt: string | null;
  saleEndDt: string | null;
  fixedEndDt: string | null;
}

function addKioskDaysToYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map((n) => Number(n));
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function computeKioskInclusiveUnitEndYmd(
  startYmd: string,
  rules: Record<string, unknown>,
  daysRaw?: number | null
): string | null {
  const pType = String(rules.period_type ?? '').trim().toUpperCase();
  const pCount = Number(rules.period_count ?? 0);
  if (pType === 'MONTH' && Number.isFinite(pCount) && pCount > 0) {
    const [y, m, d] = startYmd.split('-').map((n) => Number(n));
    const totalMonths = (m - 1) + Math.floor(pCount);
    const targetYear = y + Math.floor(totalMonths / 12);
    const targetMonth = totalMonths % 12;
    const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(d, lastDay);
    const dt = new Date(Date.UTC(targetYear, targetMonth, clampedDay));
    dt.setUTCDate(dt.getUTCDate() - 1);
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  }
  const safeDays = Number(daysRaw ?? 0);
  if (Number.isFinite(safeDays) && safeDays > 0) {
    return addKioskDaysToYmd(startYmd, Math.max(0, Math.floor(safeDays) - 1));
  }
  return null;
}

function validateKioskPeriodChunksFromStart(params: {
  label: string;
  startYmd: string;
  fixedEndDt: string;
  rules: Record<string, unknown>;
  daysRaw?: number | null;
  totalQty: number;
}): { ok: boolean; reason?: string } {
  const safeQty = Math.max(1, Math.floor(params.totalQty || 1));
  const pType = String(params.rules.period_type ?? '').trim().toUpperCase();
  const pCount = Number(params.rules.period_count ?? 0);
  const safeDays = Number(params.daysRaw ?? 0);
  const isPureFixed =
    pType === 'FIXED' ||
    (!(pType === 'MONTH' && Number.isFinite(pCount) && pCount > 0) &&
      !(pType === 'DAY' && (params.daysRaw === undefined || params.daysRaw === null)) &&
      (!Number.isFinite(safeDays) || safeDays <= 0));

  if (params.startYmd > params.fixedEndDt) {
    return {
      ok: false,
      reason: `'${params.label}'의 이용 시작일(${params.startYmd.replace(/-/g, '.')})이 절대 만료일(${params.fixedEndDt.replace(/-/g, '.')})을 초과하여 구매할 수 없습니다.`,
    };
  }
  if (isPureFixed) {
    if (safeQty > 1) {
      return {
        ok: false,
        reason: `순수 시즌권 '${params.label}'은 1회 1개만 구매할 수 있습니다.`,
      };
    }
    return { ok: true };
  }

  let currStart = params.startYmd;
  for (let i = 0; i < safeQty; i++) {
    if (currStart > params.fixedEndDt) {
      return {
        ok: false,
        reason: `'${params.label}'의 ${i + 1}번째 이용 구간(${currStart.replace(/-/g, '.')})이 절대 만료일(${params.fixedEndDt.replace(/-/g, '.')})을 초과하여 구매할 수 없습니다.`,
      };
    }
    const relEnd = computeKioskInclusiveUnitEndYmd(currStart, params.rules, params.daysRaw) ?? params.fixedEndDt;
    const effEnd = relEnd > params.fixedEndDt ? params.fixedEndDt : relEnd;
    currStart = addKioskDaysToYmd(effEnd, 1);
  }
  return { ok: true };
}

export function evaluateKioskProductSaleWindow(
  prod: {
    prod_nm?: string | null;
    logic_type?: string | null;
    days?: number | null;
    total_count?: number | null;
    count?: number | null;
    access_rules?: unknown;
    rules_detail?: unknown;
    meta_data?: unknown;
    bundle_items?: unknown[] | null;
  },
  now: Date,
  purchaseQty = 1
): KioskSaleWindowEval {
  const { fixedEndDt, saleStartDt, saleEndDt, hasInvalidDate } = extractKioskProductValidityMeta({
    access_rules: prod.access_rules,
    rules_detail: prod.rules_detail,
    meta_data: prod.meta_data,
    bundle_items: Array.isArray(prod.bundle_items) ? prod.bundle_items : undefined,
  });
  if (hasInvalidDate) {
    return {
      sellable: false,
      reason: '상품 판매기간 또는 만료일 설정이 올바르지 않아 구매할 수 없습니다.',
      saleStartDt,
      saleEndDt,
      fixedEndDt,
    };
  }
  // [HGH-02] COMPLEX 번들 내 Mode 2/3 다수량(bi.quantity * purchaseQty) 청크가 오늘 기준 절대 만료일을 초과하면 VAN 전 사전 차단
  if (Array.isArray(prod.bundle_items) && prod.bundle_items.length > 0) {
    const todayYmdForBundle = getKstYmdHyphen(now);
    const safeParentQty = Math.max(1, Math.floor(purchaseQty || 1));
    const periodChildTotals = new Map<
      string,
      { label: string; fixedEndDt: string; rules: Record<string, unknown>; daysRaw?: number | null; totalQty: number }
    >();
    for (const bi of prod.bundle_items) {
      const childObj = bi as Record<string, unknown>;
      const cRules = parseRecord(childObj?.child_access_rules ?? childObj?.access_rules);
      const cFixed = normalizeKioskYmd(cRules.fixed_end_dt);
      if (!cFixed) continue;
      const cName = String(childObj?.prod_nm ?? childObj?.child_prod_nm ?? prod.prod_nm ?? '구성품');
      if (todayYmdForBundle > cFixed) {
        return {
          sellable: false,
          reason: `구성품 '${cName}'의 절대 만료일(${cFixed.replace(/-/g, '.')})이 경과하여 판매가 종료되었습니다.`,
          saleStartDt,
          saleEndDt,
          fixedEndDt: cFixed,
        };
      }
      const cLogic = String(childObj?.logic_type ?? childObj?.child_logic_type ?? '').trim().toUpperCase();
      const rawCCount = childObj?.child_total_count ?? childObj?.total_count;
      const hasCCount = rawCCount !== undefined && rawCCount !== null;
      const cTotalCount = hasCCount ? Number(rawCCount) : Number.NaN;
      const isPeriodChild =
        ['PERIOD', 'MEMBERSHIP', 'PASS'].includes(cLogic) ||
        (cLogic === 'LESSON' && hasCCount && Number.isFinite(cTotalCount) && cTotalCount <= 0);
      if (isPeriodChild) {
        const key = String(childObj?.child_prod_cd ?? cName);
        const rawCDays = childObj?.child_period_days ?? childObj?.period_days ?? childObj?.days;
        const cQty = Math.max(1, Math.floor(Number(childObj?.quantity ?? 1) || 1)) * safeParentQty;
        const prev = periodChildTotals.get(key);
        periodChildTotals.set(key, {
          label: cName,
          fixedEndDt: cFixed,
          rules: cRules,
          daysRaw: rawCDays !== undefined && rawCDays !== null ? Number(rawCDays) : undefined,
          totalQty: (prev?.totalQty || 0) + cQty,
        });
      }
    }
    for (const entry of periodChildTotals.values()) {
      const chunkRes = validateKioskPeriodChunksFromStart({
        label: entry.label,
        startYmd: todayYmdForBundle,
        fixedEndDt: entry.fixedEndDt,
        rules: entry.rules,
        daysRaw: entry.daysRaw,
        totalQty: entry.totalQty,
      });
      if (!chunkRes.ok) {
        return {
          sellable: false,
          reason: chunkRes.reason,
          saleStartDt,
          saleEndDt,
          fixedEndDt: entry.fixedEndDt,
        };
      }
    }
  }
  const todayYmd = getKstYmdHyphen(now);
  const effectiveEnd =
    saleEndDt && fixedEndDt
      ? saleEndDt <= fixedEndDt
        ? saleEndDt
        : fixedEndDt
      : saleEndDt || fixedEndDt;

  if (saleStartDt && effectiveEnd && saleStartDt > effectiveEnd) {
    return {
      sellable: false,
      reason: '상품 판매 기간이 종료되었습니다.',
      saleStartDt,
      saleEndDt,
      fixedEndDt,
    };
  }
  if (saleStartDt && todayYmd < saleStartDt) {
    return {
      sellable: false,
      reason: `${saleStartDt.replace(/-/g, '.')}부터 판매 예정인 상품입니다.`,
      saleStartDt,
      saleEndDt,
      fixedEndDt,
    };
  }
  if (effectiveEnd && todayYmd > effectiveEnd) {
    return {
      sellable: false,
      reason:
        fixedEndDt && todayYmd > fixedEndDt
          ? `시즌 이용 만료일(${fixedEndDt.replace(/-/g, '.')})이 경과하여 판매가 종료되었습니다.`
          : `판매 종료일(${(saleEndDt || effectiveEnd).replace(/-/g, '.')})이 경과한 상품입니다.`,
      saleStartDt,
      saleEndDt,
      fixedEndDt,
    };
  }
  return { sellable: true, saleStartDt, saleEndDt, fixedEndDt };
}

const KIOSK_INACTIVE_ASSET_STATUSES = new Set([
  'EXPIRED',
  'CANCELLED',
  'CANCELED',
  'REFUNDED',
  'CONVERTED',
  'REVOKED',
  'TERMINATED',
  'USED',
  'COMPLETED',
]);

function extractKioskChainingCategoryKeys(params: {
  name?: string | null;
  logicType?: string | null;
  allowedCategories?: unknown;
  allowedZones?: unknown;
}): Set<string> {
  const nm = String(params.name || '').trim().toLowerCase();
  const lt = String(params.logicType || '').trim().toUpperCase();
  if (lt === 'RENTAL' || nm.includes('라카') || nm.includes('락커') || nm.includes('사물함')) {
    return new Set(['LOCKER']);
  }
  const keys = new Set<string>();
  const rawList: string[] = [];
  for (const src of [params.allowedCategories, params.allowedZones]) {
    if (Array.isArray(src)) {
      src.forEach((v) => rawList.push(String(v || '')));
    } else if (typeof src === 'string' && src.trim()) {
      src.split(',').forEach((v) => rawList.push(v));
    }
  }
  for (const raw of rawList) {
    const cu = raw.trim().toUpperCase();
    if (!cu) continue;
    if (['BAY', 'BAT', 'TEEBOX', 'MAIN', 'GENERAL', 'ALL', 'PRACTICE', 'GOLF', '타석', '연습장', '일반타석'].includes(cu)) {
      keys.add('BAY');
    } else if (cu.includes('PAR3') || cu.includes('파3')) {
      keys.add('PAR3');
    } else if (cu.includes('SCREEN') || cu.includes('ROOM') || cu.includes('스크린')) {
      keys.add('SCREEN');
    } else if (cu.includes('FITNESS') || cu.includes('GYM') || cu.includes('헬스') || cu.includes('피트니스')) {
      keys.add('FITNESS');
    } else if (cu.includes('SAUNA') || cu.includes('SPA') || cu.includes('사우나')) {
      keys.add('SAUNA');
    } else if (cu.includes('LOCKER') || cu.includes('라카') || cu.includes('락커')) {
      keys.add('LOCKER');
    } else {
      keys.add(cu);
    }
  }
  if (keys.size === 0) {
    if (nm.includes('파3') || nm.includes('par3')) keys.add('PAR3');
    else if (nm.includes('스크린') || nm.includes('룸')) keys.add('SCREEN');
    else if (nm.includes('헬스') || nm.includes('피트니스')) keys.add('FITNESS');
    else if (nm.includes('사우나')) keys.add('SAUNA');
    else keys.add('BAY');
  }
  return keys;
}

export interface KioskSeasonChainingEval {
  allowed: boolean;
  reason?: string;
  fixedEndDt?: string;
  latestActiveEndDt?: string;
}

function findLatestKioskActivePeriodEndForTarget(
  memberAssets: ReadonlyArray<KioskMemberAssetLike> | undefined,
  todayYmd: string,
  targetName: string | null | undefined,
  targetLogicUpper: string,
  targetRules: Record<string, unknown>,
  targetDetail: Record<string, unknown>,
  targetProdCd?: string | null
): string | null {
  if (!Array.isArray(memberAssets) || memberAssets.length === 0) return null;
  const targetKeys = extractKioskChainingCategoryKeys({
    name: targetName,
    logicType: targetLogicUpper,
    allowedCategories:
      targetRules.allowed_scheduler_categories ??
      targetRules.allowed_categories ??
      targetDetail.allowed_scheduler_categories,
    allowedZones: targetRules.allowed_zones ?? targetDetail.allowed_zones,
  });
  if (targetKeys.has('LOCKER')) return null;
  const targetProdCdU = String(targetProdCd || '').trim().toUpperCase();

  let latest: string | null = null;
  for (const asset of memberAssets) {
    // Why(CP-08b / BLOCKER-2): 배우자 2인 공용 공유권(is_co_member_view=true)은 본인 기간권 체이닝 대상에서 제외한다.
    if (asset.is_co_member_view === true) continue;
    const statusU = String(asset.status || asset.status_cd || '').trim().toUpperCase();
    if (statusU && KIOSK_INACTIVE_ASSET_STATUSES.has(statusU)) continue;
    const assetLogicU = String(asset.logic_type || asset.pass_type || '').trim().toUpperCase();
    const isCountOrTime =
      ['COUNT', 'COUPON', 'TICKET', 'TIME', 'LESSON', 'DAILY', 'RENTAL'].includes(assetLogicU) ||
      (!assetLogicU && (Number(asset.total_count ?? 0) > 0 || Number(asset.rem_count ?? asset.remain_cnt ?? 0) > 0));
    if (isCountOrTime) continue;

    // Why(HGH-21): 백엔드 product_validity.py:1193과 동일하게 동일 상품코드(prod_cd) 우선 매칭 및
    // allowed_zones 전달을 반영해 커스텀 구역 자산의 체이닝 누락을 차단한다.
    const assetRec = asset as Record<string, unknown>;
    const assetProdCdU = String(assetRec.product_id ?? assetRec.prod_cd ?? '').trim().toUpperCase();
    const assetKeys = extractKioskChainingCategoryKeys({
      name: asset.prod_nm || asset.item_name,
      logicType: assetLogicU,
      allowedCategories: asset.allowed_categories,
      allowedZones: assetRec.allowed_zones,
    });
    if (assetKeys.has('LOCKER')) continue;

    const isSameProd = Boolean(targetProdCdU && assetProdCdU && targetProdCdU === assetProdCdU);
    let hasOverlapCat = false;
    for (const k of targetKeys) {
      if (assetKeys.has(k)) {
        hasOverlapCat = true;
        break;
      }
    }
    if (!isSameProd && !hasOverlapCat) continue;

    const assetEndYmd = normalizeKioskYmd(asset.expiry_date || asset.end_date || asset.end_dt);
    if (!assetEndYmd || assetEndYmd < todayYmd) continue;

    if (!latest || assetEndYmd > latest) {
      latest = assetEndYmd;
    }
  }
  return latest;
}

export function evaluateKioskSeasonChainingEligibility(
  prod: {
    prod_cd?: string | null;
    prod_nm?: string | null;
    logic_type?: string | null;
    days?: number | null;
    total_count?: number | null;
    count?: number | null;
    access_rules?: unknown;
    rules_detail?: unknown;
    meta_data?: unknown;
    bundle_items?: unknown[] | null;
  },
  memberAssets: ReadonlyArray<KioskMemberAssetLike> | undefined,
  now: Date,
  purchaseQty = 1
): KioskSeasonChainingEval {
  const { fixedEndDt } = extractKioskProductValidityMeta({
    access_rules: prod.access_rules,
    rules_detail: prod.rules_detail,
    meta_data: prod.meta_data,
    bundle_items: Array.isArray(prod.bundle_items) ? prod.bundle_items : undefined,
  });
  if (!fixedEndDt) return { allowed: true };

  const todayYmd = getKstYmdHyphen(now);
  const safePurchaseQty = Math.max(1, Math.floor(purchaseQty || 1));

  const findLatestActiveEndForTarget = (
    targetName: string | null | undefined,
    targetLogicUpper: string,
    targetRules: Record<string, unknown>,
    targetDetail: Record<string, unknown>,
    targetProdCd?: string | null
  ): string | null =>
    findLatestKioskActivePeriodEndForTarget(
      memberAssets,
      todayYmd,
      targetName,
      targetLogicUpper,
      targetRules,
      targetDetail,
      targetProdCd
    );

  // [HGH-02] COMPLEX 번들 하위 PERIOD 구성품의 체이닝 + 다수량 청크(bi.quantity * purchaseQty) VAN 전 사전 차단
  if (Array.isArray(prod.bundle_items) && prod.bundle_items.length > 0) {
    const childTotals = new Map<
      string,
      { prodCd?: string; label: string; fixedEndDt: string; rules: Record<string, unknown>; daysRaw?: number | null; totalQty: number; logicUpper: string }
    >();
    for (const bi of prod.bundle_items) {
      const childObj = bi as Record<string, unknown>;
      const cRules = parseRecord(childObj?.child_access_rules ?? childObj?.access_rules);
      const cFixed = normalizeKioskYmd(cRules.fixed_end_dt);
      if (!cFixed) continue;
      const cLogic = String(childObj?.logic_type ?? childObj?.child_logic_type ?? '').trim().toUpperCase();
      const rawCCount = childObj?.child_total_count ?? childObj?.total_count;
      const hasCCount = rawCCount !== undefined && rawCCount !== null;
      const cTotalCount = hasCCount ? Number(rawCCount) : Number.NaN;
      const isPeriodChild =
        ['PERIOD', 'MEMBERSHIP', 'PASS'].includes(cLogic) ||
        (cLogic === 'LESSON' && hasCCount && Number.isFinite(cTotalCount) && cTotalCount <= 0);
      if (!isPeriodChild) continue;
      const cName = String(childObj?.prod_nm ?? childObj?.child_prod_nm ?? prod.prod_nm ?? '구성품');
      const cProdCd = childObj?.child_prod_cd ? String(childObj.child_prod_cd) : undefined;
      const key = String(cProdCd ?? cName);
      const rawCDays = childObj?.child_period_days ?? childObj?.period_days ?? childObj?.days;
      const cQty = Math.max(1, Math.floor(Number(childObj?.quantity ?? 1) || 1)) * safePurchaseQty;
      const prev = childTotals.get(key);
      childTotals.set(key, {
        prodCd: cProdCd,
        label: cName,
        fixedEndDt: cFixed,
        rules: cRules,
        daysRaw: rawCDays !== undefined && rawCDays !== null ? Number(rawCDays) : undefined,
        totalQty: (prev?.totalQty || 0) + cQty,
        logicUpper: cLogic,
      });
    }
    for (const entry of childTotals.values()) {
      const latestChildEnd = findLatestActiveEndForTarget(entry.label, entry.logicUpper, entry.rules, {}, entry.prodCd);
      if (latestChildEnd && latestChildEnd >= entry.fixedEndDt) {
        return {
          allowed: false,
          fixedEndDt: entry.fixedEndDt,
          latestActiveEndDt: latestChildEnd,
          reason: `이미 시즌 만료일(${entry.fixedEndDt.replace(/-/g, '.')}) 이후까지 이용 가능한 회원권(~${latestChildEnd.replace(/-/g, '.')})을 보유 중이어서 '${entry.label}'이 포함된 상품을 구매할 수 없습니다.`,
        };
      }
      const chainStart = latestChildEnd ? addKioskDaysToYmd(latestChildEnd, 1) : todayYmd;
      const chunkRes = validateKioskPeriodChunksFromStart({
        label: entry.label,
        startYmd: chainStart,
        fixedEndDt: entry.fixedEndDt,
        rules: entry.rules,
        daysRaw: entry.daysRaw,
        totalQty: entry.totalQty,
      });
      if (!chunkRes.ok) {
        return {
          allowed: false,
          fixedEndDt: entry.fixedEndDt,
          latestActiveEndDt: latestChildEnd || undefined,
          reason: chunkRes.reason,
        };
      }
    }
    return { allowed: true, fixedEndDt };
  }

  const logicUpper = String(prod.logic_type || '').trim().toUpperCase();
  const rawTotalCountObj = prod.total_count ?? prod.count;
  const hasTotalCount = rawTotalCountObj !== undefined && rawTotalCountObj !== null;
  const rawTotalCount = hasTotalCount ? Number(rawTotalCountObj) : Number.NaN;
  const isPeriodLifecycle =
    ['PERIOD', 'MEMBERSHIP', 'PASS'].includes(logicUpper) ||
    (logicUpper === 'LESSON' && hasTotalCount && Number.isFinite(rawTotalCount) && rawTotalCount <= 0);
  if (logicUpper && !isPeriodLifecycle) {
    return { allowed: true, fixedEndDt };
  }

  const rules = parseRecord(prod.access_rules);
  const detail = parseRecord(prod.rules_detail);
  const latestActiveEndDt = findLatestActiveEndForTarget(prod.prod_nm, logicUpper, rules, detail, prod.prod_cd);

  if (latestActiveEndDt && latestActiveEndDt >= fixedEndDt) {
    return {
      allowed: false,
      fixedEndDt,
      latestActiveEndDt,
      reason: `이미 시즌 만료일(${fixedEndDt.replace(/-/g, '.')}) 이후까지 이용 가능한 회원권(~${latestActiveEndDt.replace(/-/g, '.')})을 보유 중이어서 구매할 수 없습니다.`,
    };
  }
  const chainStartYmd = latestActiveEndDt ? addKioskDaysToYmd(latestActiveEndDt, 1) : todayYmd;
  if (safePurchaseQty > 1) {
    const chunkRes = validateKioskPeriodChunksFromStart({
      label: String(prod.prod_nm || '이용권'),
      startYmd: chainStartYmd,
      fixedEndDt,
      rules,
      daysRaw: prod.days,
      totalQty: safePurchaseQty,
    });
    if (!chunkRes.ok) {
      return {
        allowed: false,
        fixedEndDt,
        latestActiveEndDt: latestActiveEndDt || undefined,
        reason: chunkRes.reason,
      };
    }
  }
  return { allowed: true, fixedEndDt, latestActiveEndDt: latestActiveEndDt || undefined };
}

/**
 * 백엔드 `_compute_kiosk_product_end_date` 규약(OPT-1 + FIXED 시즌권)과 동일하게
 * KST 오늘 개시 기준 예상 유효기간(시작일 ~ 만료일)을 산출합니다.
 */
export function computeExpectedKioskPassEndDate(params: {
  now: Date;
  periodType?: string | null;
  periodCount?: number;
  days?: number;
  fixedEndDt?: string | null;
}): {
  startDisplay: string;
  endDisplay: string;
  periodLabel: string;
  isCappedByHardExpiry?: boolean;
  effectiveDays?: number;
  fixedEndDisplay?: string;
} | null {
  const { now, periodType, periodCount = 0, days = 0, fixedEndDt } = params;
  const normalizedType = String(periodType || '').trim().toUpperCase();
  const safePeriodCount = Number.isFinite(periodCount) && periodCount > 0 ? Math.floor(periodCount) : 0;
  const safeDays = Number.isFinite(days) && days > 0 ? Math.floor(days) : 0;
  const normFixed = normalizeKioskYmd(fixedEndDt);
  const fixedEndDisplay = normFixed ? normFixed.replace(/-/g, '.') : undefined;

  const { year, month, day } = getKstYmdTuple(now);
  const startDisplay = formatYmdDot(year, month, day);
  const startUtcMs = Date.UTC(year, month - 1, day);
  const calcInclusiveDays = (endYmd: string): number => {
    const [ey, em, ed] = endYmd.split('-').map(Number);
    const endUtcMs = Date.UTC(ey, em - 1, ed);
    return Math.max(1, Math.round((endUtcMs - startUtcMs) / 86400000) + 1);
  };

  // Mode 3 순수 시즌권 (FIXED 또는 유효기간 0 + fixedEndDt)
  if (normalizedType === 'FIXED' || (normFixed && safePeriodCount <= 0 && safeDays <= 0)) {
    if (!normFixed || !fixedEndDisplay) return null;
    return {
      startDisplay,
      endDisplay: fixedEndDisplay,
      periodLabel: `~${fixedEndDisplay} 마감`,
      isCappedByHardExpiry: false,
      effectiveDays: calcInclusiveDays(normFixed),
      fixedEndDisplay,
    };
  }

  let relEndYmd: string | null = null;
  let nominalLabel = '';
  if (normalizedType === 'MONTH' && safePeriodCount > 0) {
    // relativedelta(months=N) - 1일 (말일 클램핑 포함)
    const zeroBasedMonth = month - 1 + safePeriodCount;
    const targetYear = year + Math.floor(zeroBasedMonth / 12);
    const targetMonth = (zeroBasedMonth % 12) + 1;
    const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
    const clampedDay = Math.min(day, lastDayOfTargetMonth);
    const endUtc = new Date(Date.UTC(targetYear, targetMonth - 1, clampedDay));
    endUtc.setUTCDate(endUtc.getUTCDate() - 1);
    relEndYmd = `${endUtc.getUTCFullYear()}-${String(endUtc.getUTCMonth() + 1).padStart(2, '0')}-${String(endUtc.getUTCDate()).padStart(2, '0')}`;
    nominalLabel = `${safePeriodCount}개월`;
  } else {
    // Why(MED-15): 백엔드 resolve_asset_validity_dates와 동일하게 DAY 단위는 product.period_days(safeDays)를 우선 사용하고
    // safeDays가 0일 때만 잔류 period_count로 폴백해 '45일' 상품이 '1일'로 오표기되는 현상을 차단한다.
    const effectiveDays = safeDays > 0 ? safeDays : (normalizedType === 'DAY' ? safePeriodCount : 0);
    if (effectiveDays <= 0) {
      return null;
    }
    const endUtc = new Date(Date.UTC(year, month - 1, day));
    endUtc.setUTCDate(endUtc.getUTCDate() + Math.max(0, effectiveDays - 1));
    relEndYmd = `${endUtc.getUTCFullYear()}-${String(endUtc.getUTCMonth() + 1).padStart(2, '0')}-${String(endUtc.getUTCDate()).padStart(2, '0')}`;
    nominalLabel = `${effectiveDays}일`;
  }

  // Mode 2 기간 + 절대 만료일 상한 클램프
  if (normFixed && fixedEndDisplay && relEndYmd > normFixed) {
    const cappedDays = calcInclusiveDays(normFixed);
    return {
      startDisplay,
      endDisplay: fixedEndDisplay,
      periodLabel: `${nominalLabel} (실제 ${cappedDays}일)`,
      isCappedByHardExpiry: true,
      effectiveDays: cappedDays,
      fixedEndDisplay,
    };
  }

  return {
    startDisplay,
    endDisplay: relEndYmd.replace(/-/g, '.'),
    periodLabel: nominalLabel,
    isCappedByHardExpiry: false,
    effectiveDays: calcInclusiveDays(relEndYmd),
    fixedEndDisplay,
  };
}

function buildDetailedSchedule(
  rules: Record<string, unknown>,
  metaObj: Record<string, unknown>,
  scheduleNotice: string | null | undefined,
  dayInfo: { chipLabel: string | null; summaryLabel: string | null },
  timeLabel: string | null
): KioskProductDetailSpec['schedule'] {
  const weeklySchedule = rules.weekly_schedule;
  const holidaySchedule = rules.holiday_schedule;
  const holidayClosed = isHolidayClosedSetting(holidaySchedule);
  const holidayRawRange = holidayClosed ? null : extractSlotRangeString(holidaySchedule);
  const holidayNorm = holidayRawRange ? normalizeTimeRangeLabel(holidayRawRange) : null;
  const hasExplicitHolidayOpen = Boolean(holidayRawRange && !holidayClosed);

  // 1. weekly_schedule 기반 요일별 정밀 그룹핑
  if (weeklySchedule && typeof weeklySchedule === 'object' && !Array.isArray(weeklySchedule)) {
    const wsRec = weeklySchedule as Record<string, unknown>;
    const normalizedMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(wsRec)) {
      const keyLower = k.trim().toLowerCase();
      if (CANONICAL_EN_DAYS.includes(keyLower as (typeof CANONICAL_EN_DAYS)[number])) {
        normalizedMap.set(keyLower, v);
      }
    }

    if (normalizedMap.size > 0) {
      type DayState = { code: string; label: string; tone: KioskProductScheduleRow['tone'] };
      const stateByDay = new Map<string, DayState>();
      for (const dayKey of CANONICAL_EN_DAYS) {
        const slot = normalizedMap.get(dayKey);
        if (!isActiveScheduleSlot(slot)) {
          stateByDay.set(dayKey, { code: 'CLOSED', label: '이용 불가', tone: 'closed' });
          continue;
        }
        const extracted = extractSlotRangeString(slot);
        const norm = normalizeTimeRangeLabel(extracted);
        if (!norm) {
          stateByDay.set(dayKey, { code: 'FULL_DAY', label: '종일 이용 가능', tone: 'default' });
        } else {
          stateByDay.set(dayKey, {
            code: `RANGE:${norm}`,
            label: formatSpacedTimeRange(norm),
            tone: 'restricted',
          });
        }
      }

      const allFullDay = CANONICAL_EN_DAYS.every((d) => stateByDay.get(d)?.code === 'FULL_DAY');
      if (allFullDay && !holidayClosed && !holidayNorm) {
        return {
          isAllDayEveryDay: true,
          headline: '전 요일 · 매장 운영시간 내 자유 이용',
          badgeLabel: null,
          rows: [],
        };
      }

      // 동일 시간 상태끼리 요일 그룹핑 (단, 평일 5일 + 주말 2일 경계가 다르면 자연스럽게 분리)
      const groups: Array<{ code: string; state: DayState; days: string[] }> = [];
      for (const dayKey of CANONICAL_EN_DAYS) {
        const st = stateByDay.get(dayKey)!;
        const existing = groups.find((g) => g.code === st.code);
        if (existing) {
          existing.days.push(dayKey);
        } else {
          groups.push({ code: st.code, state: st, days: [dayKey] });
        }
      }

      // 활성 시간대 그룹 먼저, 이용 불가 그룹은 하단으로 배치
      const sortedGroups = [
        ...groups.filter((g) => g.code !== 'CLOSED'),
        ...groups.filter((g) => g.code === 'CLOSED'),
      ];

      const rows: KioskProductScheduleRow[] = sortedGroups.map((g) => ({
        dayLabel: formatDayGroupLabel(g.days),
        timeLabel: g.state.label,
        tone: g.state.tone,
      }));

      // 공휴일 행 추가
      if (holidayClosed) {
        rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' });
      } else if (hasExplicitHolidayOpen) {
        rows.push({
          dayLabel: '공휴일',
          timeLabel: holidayNorm ? formatSpacedTimeRange(holidayNorm) : '종일 이용 가능',
          tone: holidayNorm ? 'holiday' : 'default',
        });
      } else if (dayInfo.chipLabel?.startsWith('평일 전용')) {
        rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가 (평일 기준)', tone: 'closed' });
      }

      const activeCodes = new Set(
        sortedGroups.filter((g) => g.code !== 'CLOSED').map((g) => g.code)
      );
      const badgeLabel =
        activeCodes.size === 0
          ? '이용 제한 안내'
          : activeCodes.size > 1
            ? '요일별 시간 상이'
            : dayInfo.chipLabel || (timeLabel ? '이용 시간 제한' : '공휴일 별도 적용');

      return {
        isAllDayEveryDay: false,
        headline: '요일 및 시간대별 이용 조건이 적용됩니다',
        badgeLabel,
        rows,
      };
    }
  }

  // 2. time_slots 객체({ weekday, weekend }) 지원 (종일·휴무 슬롯 포함 완전 표기)
  const timeSlots = rules.time_slots ?? rules.allowed_time_slots;
  if (timeSlots && typeof timeSlots === 'object' && !Array.isArray(timeSlots)) {
    const slotRec = parseRecord(timeSlots);
    const hasWkKey = slotRec.weekday !== undefined && slotRec.weekday !== null && slotRec.weekday !== '';
    const hasWeKey = slotRec.weekend !== undefined && slotRec.weekend !== null && slotRec.weekend !== '';
    if (hasWkKey || hasWeKey) {
      const resolveSlotRow = (
        dayLabel: string,
        rawSlot: unknown
      ): { row: KioskProductScheduleRow; code: string } => {
        if (!isActiveScheduleSlot(rawSlot)) {
          return { row: { dayLabel, timeLabel: '이용 불가', tone: 'closed' }, code: 'CLOSED' };
        }
        const norm = normalizeTimeRangeLabel(extractSlotRangeString(rawSlot));
        if (!norm) {
          return { row: { dayLabel, timeLabel: '종일 이용 가능', tone: 'default' }, code: 'FULL_DAY' };
        }
        return {
          row: { dayLabel, timeLabel: formatSpacedTimeRange(norm), tone: 'restricted' },
          code: `RANGE:${norm}`,
        };
      };

      const wkRes = hasWkKey ? resolveSlotRow('평일 (월~금)', slotRec.weekday) : null;
      const weRes = hasWeKey ? resolveSlotRow('주말 (토·일)', slotRec.weekend) : null;
      const bothFullDay =
        wkRes?.code === 'FULL_DAY' &&
        weRes?.code === 'FULL_DAY' &&
        !holidayClosed &&
        !holidayNorm;
      if (bothFullDay) {
        return {
          isAllDayEveryDay: true,
          headline: '전 요일 · 매장 운영시간 내 자유 이용',
          badgeLabel: null,
          rows: [],
        };
      }

      const rows: KioskProductScheduleRow[] = [];
      if (wkRes) rows.push(wkRes.row);
      if (weRes) rows.push(weRes.row);
      if (holidayClosed) {
        rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' });
      } else if (hasExplicitHolidayOpen) {
        rows.push({
          dayLabel: '공휴일',
          timeLabel: holidayNorm ? formatSpacedTimeRange(holidayNorm) : '종일 이용 가능',
          tone: holidayNorm ? 'holiday' : 'default',
        });
      }
      const diffWkWe = Boolean(wkRes && weRes && wkRes.code !== weRes.code);
      return {
        isAllDayEveryDay: false,
        headline: '평일·주말 이용 가능 시간이 설정되어 있습니다',
        badgeLabel: diffWkWe ? '요일별 시간 상이' : '이용 시간 제한',
        rows,
      };
    }
  }

  // 3. 일반 allowed_days / timeLabel / holiday_schedule 조합
  const hasAnyScheduleLimit = Boolean(
    dayInfo.chipLabel || timeLabel || holidayClosed || holidayNorm
  );
  if (!hasAnyScheduleLimit) {
    // 메타 텍스트에 별도 시간 범위가 있는지만 마지막 확인
    const fallbackTime = summarizeTimeRestriction(rules, metaObj, scheduleNotice);
    if (!fallbackTime) {
      return {
        isAllDayEveryDay: true,
        headline: '전 요일 · 매장 운영시간 내 자유 이용',
        badgeLabel: null,
        rows: [],
      };
    }
  }

  const rows: KioskProductScheduleRow[] = [];
  const formattedTime = timeLabel ? formatSpacedTimeRange(timeLabel) : '종일 이용 가능';

  if (dayInfo.chipLabel?.startsWith('평일 전용')) {
    rows.push({
      dayLabel: '평일 (월~금)',
      timeLabel: formattedTime,
      tone: timeLabel ? 'restricted' : 'default',
    });
    rows.push({ dayLabel: '주말 (토·일)', timeLabel: '이용 불가', tone: 'closed' });
    if (holidayClosed) {
      rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' });
    } else if (hasExplicitHolidayOpen) {
      rows.push({
        dayLabel: '공휴일',
        timeLabel: holidayNorm ? formatSpacedTimeRange(holidayNorm) : '종일 이용 가능',
        tone: holidayNorm ? 'holiday' : 'default',
      });
    } else {
      rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' });
    }
  } else if (dayInfo.chipLabel?.startsWith('주말')) {
    rows.push({ dayLabel: '평일 (월~금)', timeLabel: '이용 불가', tone: 'closed' });
    rows.push({
      dayLabel: '주말 (토·일)',
      timeLabel: formattedTime,
      tone: timeLabel ? 'restricted' : 'default',
    });
    if (holidayClosed) {
      rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' });
    } else if (hasExplicitHolidayOpen) {
      rows.push({
        dayLabel: '공휴일',
        timeLabel: holidayNorm ? formatSpacedTimeRange(holidayNorm) : '종일 이용 가능',
        tone: holidayNorm ? 'holiday' : 'default',
      });
    } else if (holidayNorm) {
      rows.push({ dayLabel: '공휴일', timeLabel: formatSpacedTimeRange(holidayNorm), tone: 'holiday' });
    }
  } else if (dayInfo.chipLabel && dayInfo.chipLabel !== '공휴일 제외') {
    rows.push({
      dayLabel: dayInfo.summaryLabel || dayInfo.chipLabel,
      timeLabel: formattedTime,
      tone: timeLabel ? 'restricted' : 'default',
    });
    if (holidayClosed) {
      rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' });
    } else if (hasExplicitHolidayOpen) {
      rows.push({
        dayLabel: '공휴일',
        timeLabel: holidayNorm ? formatSpacedTimeRange(holidayNorm) : '종일 이용 가능',
        tone: holidayNorm ? 'holiday' : 'default',
      });
    } else if (holidayNorm) {
      rows.push({ dayLabel: '공휴일', timeLabel: formatSpacedTimeRange(holidayNorm), tone: 'holiday' });
    }
  } else {
    rows.push({
      dayLabel: '매일 (월~일)',
      timeLabel: formattedTime,
      tone: timeLabel ? 'restricted' : 'default',
    });
    if (holidayClosed) {
      rows.push({ dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' });
    } else if (hasExplicitHolidayOpen) {
      rows.push({
        dayLabel: '공휴일',
        timeLabel: holidayNorm ? formatSpacedTimeRange(holidayNorm) : '종일 이용 가능',
        tone: holidayNorm ? 'holiday' : 'default',
      });
    } else if (holidayNorm) {
      rows.push({ dayLabel: '공휴일', timeLabel: formatSpacedTimeRange(holidayNorm), tone: 'holiday' });
    }
  }

  return {
    isAllDayEveryDay: false,
    headline: '요일 및 시간대별 이용 조건이 적용됩니다',
    badgeLabel: dayInfo.chipLabel || (timeLabel ? '이용 시간 제한' : '공휴일 별도 적용'),
    rows,
  };
}

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

function parseHhmmToMinutes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  if (hh === 24 && mm === 0) return MINUTES_PER_DAY;
  if (hh === 23 && mm === 59) return MINUTES_PER_DAY;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * MINUTES_PER_HOUR + mm;
}

function formatMinutesToHhmm(totalMin: number): string {
  const clamped = Math.max(0, Math.min(MINUTES_PER_DAY, Math.floor(totalMin)));
  const hh = Math.floor(clamped / MINUTES_PER_HOUR);
  const mm = clamped % MINUTES_PER_HOUR;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function subtractInterval(
  intervals: Array<[number, number]>,
  cutStart: number,
  cutEnd: number
): Array<[number, number]> {
  const next: Array<[number, number]> = [];
  for (const [s, e] of intervals) {
    if (cutEnd <= s || cutStart >= e) {
      next.push([s, e]);
      continue;
    }
    if (cutStart > s) next.push([s, cutStart]);
    if (cutEnd < e) next.push([cutEnd, e]);
  }
  return next;
}

/**
 * 예외 규칙(exception_schedule)이 덮지 않는 여집합 요일·시간대를 계산해
 * 기본 한도 또는 기본 배정시간이 실제로 언제 적용되는지 명확한 한글 라벨로 산출한다.
 */
function parseSlotToIntervals(rawSlot: unknown): Array<[number, number]> {
  if (!isActiveScheduleSlot(rawSlot)) return [];
  const extracted = extractSlotRangeString(rawSlot);
  const norm = normalizeTimeRangeLabel(extracted);
  if (!norm) {
    return [[0, MINUTES_PER_DAY]];
  }
  const m = norm.match(/^(\d{2}:\d{2})~(\d{2}:\d{2})$/);
  if (!m) {
    return [[0, MINUTES_PER_DAY]];
  }
  const s = parseHhmmToMinutes(m[1]);
  const e = parseHhmmToMinutes(m[2]);
  if (s === null || e === null) return [[0, MINUTES_PER_DAY]];
  if (s === e) return [];
  if (s < e) return [[s, e]];
  // 자정 넘김(예: 22:00~02:00)
  return [
    [s, MINUTES_PER_DAY],
    [0, e],
  ];
}

function buildBaseScheduleIntervals(rules: Record<string, unknown>): Map<string, Array<[number, number]>> {
  const allSlots = [...CANONICAL_EN_DAYS, 'hol'] as const;
  const baseMap = new Map<string, Array<[number, number]>>();
  for (const key of allSlots) {
    baseMap.set(key, [[0, MINUTES_PER_DAY]]);
  }

  const weeklySchedule = rules.weekly_schedule;
  const holidaySchedule = rules.holiday_schedule;
  const holidayClosed = isHolidayClosedSetting(holidaySchedule);
  const hasExplicitHoliday = holidaySchedule !== undefined && holidaySchedule !== null && holidaySchedule !== '';

  if (weeklySchedule && typeof weeklySchedule === 'object' && !Array.isArray(weeklySchedule)) {
    const wsRec = weeklySchedule as Record<string, unknown>;
    const normWs = new Map<string, unknown>();
    for (const [k, v] of Object.entries(wsRec)) {
      const lower = k.trim().toLowerCase();
      if (CANONICAL_EN_DAYS.includes(lower as (typeof CANONICAL_EN_DAYS)[number])) {
        normWs.set(lower, v);
      }
    }
    if (normWs.size > 0) {
      for (const dayKey of CANONICAL_EN_DAYS) {
        baseMap.set(dayKey, parseSlotToIntervals(normWs.get(dayKey)));
      }
      const isWeekendClosed =
        (baseMap.get('sat')?.length ?? 0) === 0 && (baseMap.get('sun')?.length ?? 0) === 0;
      if (holidayClosed) {
        baseMap.set('hol', []);
      } else if (hasExplicitHoliday) {
        baseMap.set('hol', parseSlotToIntervals(holidaySchedule));
      } else if (isWeekendClosed) {
        baseMap.set('hol', []);
      }
      return baseMap;
    }
  }

  // weekly_schedule이 없으면 allowed_days + holiday_schedule 반영
  const rawAllowedDays = rules.allowed_days ?? rules.available_days;
  if (rawAllowedDays !== undefined && rawAllowedDays !== null && rawAllowedDays !== '') {
    const { enDays } = normalizeExceptionDayTokens(rawAllowedDays);
    if (enDays.length > 0 && enDays.length < 7) {
      const allowedSet = new Set(enDays);
      for (const dayKey of CANONICAL_EN_DAYS) {
        if (!allowedSet.has(dayKey)) {
          baseMap.set(dayKey, []);
        }
      }
    }
  }

  const isWeekendClosed =
    (baseMap.get('sat')?.length ?? 0) === 0 && (baseMap.get('sun')?.length ?? 0) === 0;
  if (holidayClosed) {
    baseMap.set('hol', []);
  } else if (hasExplicitHoliday) {
    baseMap.set('hol', parseSlotToIntervals(holidaySchedule));
  } else if (isWeekendClosed) {
    baseMap.set('hol', []);
  }

  return baseMap;
}

/**
 * 예외 규칙(exception_schedule)이 덮지 않는 여집합 요일·시간대를 계산해
 * 기본 한도 또는 기본 배정시간이 실제로 언제 적용되는지 명확한 한글 라벨로 산출한다.
 * - 전체 활성 구간이 예외 규칙으로 100% 덮인 경우에는 `null`을 반환해 유령 기본 행 생성을 차단한다.
 */
function inferDefaultExceptionScopeLabel(
  exList: ExceptionScheduleEntry[],
  mode: 'limit' | 'duration',
  rules: Record<string, unknown>,
  baseValue: number
): string | null {
  const allSlots = [...CANONICAL_EN_DAYS, 'hol'] as const;
  const remaining = buildBaseScheduleIntervals(rules);

  for (const ex of exList) {
    const val = mode === 'limit' ? Number(ex?.daily_limit_count ?? 0) : Number(ex?.duration_min ?? 0);
    if (!Number.isFinite(val) || val <= 0) continue;
    if (baseValue > 0 && Math.floor(val) === baseValue) continue;

    const targetSlots: string[] = [];
    const hasDaysSpec = Array.isArray(ex.days) && ex.days.length > 0;
    if (!hasDaysSpec) {
      targetSlots.push(...allSlots);
    } else {
      const { enDays, hasHol } = normalizeExceptionDayTokens(ex.days);
      targetSlots.push(...enDays);
      if (hasHol) targetSlots.push('hol');
      if (targetSlots.length === 0) {
        return '그 외 기본 시간대';
      }
    }

    const hasStart = Boolean(ex.start_time && String(ex.start_time).trim());
    const hasEnd = Boolean(ex.end_time && String(ex.end_time).trim());
    const parsedStart = hasStart ? parseHhmmToMinutes(ex.start_time) : 0;
    const parsedEnd = hasEnd ? parseHhmmToMinutes(ex.end_time) : MINUTES_PER_DAY;
    if (parsedStart === null || parsedEnd === null || parsedStart === parsedEnd) {
      return '그 외 기본 시간대';
    }

    const cutRanges: Array<[number, number]> =
      parsedStart < parsedEnd
        ? [[parsedStart, parsedEnd]]
        : [
            [parsedStart, MINUTES_PER_DAY],
            [0, parsedEnd],
          ];

    for (const slot of targetSlots) {
      let cur = remaining.get(slot);
      if (!cur || cur.length === 0) continue;
      for (const [cs, ce] of cutRanges) {
        cur = subtractInterval(cur, cs, ce);
      }
      remaining.set(slot, cur);
    }
  }

  // 남은 구간이 있는 요일 수집
  const activeRemaining: Array<{ slot: string; key: string; interval: [number, number] }> = [];
  for (const slot of allSlots) {
    const segs = remaining.get(slot) || [];
    if (segs.length === 0) continue;
    if (segs.length > 1) {
      return '그 외 기본 시간대';
    }
    const [s, e] = segs[0];
    activeRemaining.push({ slot, key: `${s}-${e}`, interval: [s, e] });
  }

  // 전체 활성 구간이 예외 규칙으로 100% 덮이면 기본 한도 적용 구간이 없으므로 null 반환
  if (activeRemaining.length === 0) {
    return null;
  }

  const uniqueIntervals = new Set(activeRemaining.map((x) => x.key));
  if (uniqueIntervals.size !== 1) {
    return '그 외 기본 시간대';
  }

  const [remStart, remEnd] = activeRemaining[0].interval;
  const remEnDays = activeRemaining
    .map((x) => x.slot)
    .filter((s) => s !== 'hol');
  const includesHol = activeRemaining.some((x) => x.slot === 'hol');

  const dayParts: string[] = [];
  if (remEnDays.length > 0) {
    dayParts.push(formatDayGroupLabel(remEnDays));
  }
  if (includesHol) {
    dayParts.push('공휴일');
  }
  const dayLabel = dayParts.length > 0 ? dayParts.join(' · ') : '전 요일';

  let timeLabel = '종일';
  if (remStart === 0 && remEnd < MINUTES_PER_DAY) {
    timeLabel = `${formatMinutesToHhmm(remEnd)} 이전`;
  } else if (remStart > 0 && remEnd === MINUTES_PER_DAY) {
    timeLabel = `${formatMinutesToHhmm(remStart)} 이후`;
  } else if (remStart > 0 && remEnd < MINUTES_PER_DAY) {
    timeLabel = `${formatMinutesToHhmm(remStart)} ~ ${formatMinutesToHhmm(remEnd)}`;
  }

  return `${dayLabel} · ${timeLabel}`;
}

function buildDetailedExceptionRules(
  rules: Record<string, unknown>,
  options: {
    isDispenser: boolean;
    baseDailyLimit: number;
    baseDurationMin: number;
    resolvedLogicType: ResolvedKioskLogicType;
    isPar3Product?: boolean;
  }
): KioskProductExceptionRuleRow[] {
  const { isDispenser, baseDailyLimit, baseDurationMin, resolvedLogicType, isPar3Product = false } = options;
  const exList = Array.isArray(rules.exception_schedule)
    ? (rules.exception_schedule as ExceptionScheduleEntry[])
    : [];
  if (exList.length === 0) return [];

  const showDurationInDispenser =
    isPar3Product || resolvedLogicType === 'LESSON' || resolvedLogicType === 'TIME';
  const rawRows: Array<KioskProductExceptionRuleRow & { sortWeight: number }> = [];
  for (const ex of exList) {
    if (!ex || typeof ex !== 'object') continue;
    const dur = Number(ex.duration_min ?? 0);
    const limitCnt = Number(ex.daily_limit_count ?? 0);
    const rawHasDur = Number.isFinite(dur) && dur > 0 && (!isDispenser || showDurationInDispenser);
    const rawHasLimit = Number.isFinite(limitCnt) && limitCnt > 0;
    // 기본값과 완전히 동일한 예외 설정은 우대/차등 오표기를 막기 위해 필터링
    const hasDur = rawHasDur && !(baseDurationMin > 0 && Math.floor(dur) === baseDurationMin);
    const hasLimit = rawHasLimit && !(baseDailyLimit > 0 && Math.floor(limitCnt) === baseDailyLimit);
    if (!hasDur && !hasLimit) continue;

    const { enDays, hasHol } = normalizeExceptionDayTokens(ex.days);
    const dayParts: string[] = [];
    if (enDays.length > 0) {
      dayParts.push(formatDayGroupLabel(enDays));
    }
    if (hasHol) {
      dayParts.push('공휴일');
    }
    const dayPrefix = dayParts.length > 0 ? dayParts.join(' · ') : '전 요일';

    const rawRange =
      ex.start_time && ex.end_time ? `${String(ex.start_time)}~${String(ex.end_time)}` : null;
    const normRange = normalizeTimeRangeLabel(rawRange);
    const timePart = normRange ? formatSpacedTimeRange(normRange) : '종일';

    const benefitParts: string[] = [];
    if (hasDur) benefitParts.push(`1회 ${Math.floor(dur)}분 배정`);
    if (hasLimit) {
      benefitParts.push(
        isDispenser
          ? `1일 최대 ${Math.floor(limitCnt)} BOX`
          : `1일 ${Math.floor(limitCnt)}회 한도`
      );
    }

    const isLimitReduction =
      hasLimit && baseDailyLimit > 0 && Math.floor(limitCnt) < baseDailyLimit;
    const isDurationReduction =
      hasDur && baseDurationMin > 0 && Math.floor(dur) < baseDurationMin;
    const isWeekdayRule =
      enDays.length > 0 && enDays.every((d) => ['mon', 'tue', 'wed', 'thu', 'fri'].includes(d)) && !hasHol;

    rawRows.push({
      whenLabel: `${dayPrefix} · ${timePart}`,
      benefitLabel: benefitParts.join(' · '),
      isLimitRule: hasLimit && !hasDur,
      isDurationRule: hasDur && !hasLimit,
      isReduction: isLimitReduction || isDurationReduction,
      // 평일 시간대 규칙을 주말·공휴일보다 먼저 배치해 기본(평일 주간) ➔ 평일 야간 ➔ 주말·공휴일 순으로 자연스럽게 읽히도록 정렬
      sortWeight: isWeekdayRule ? 1 : 2,
    });
  }

  const sortedRawRows = [...rawRows].sort((a, b) => a.sortWeight - b.sortWeight);
  const result: KioskProductExceptionRuleRow[] = sortedRawRows.map(({ sortWeight: _sw, ...rest }) => rest);

  // 1) 일일 한도 전용 예외: 기본 한도 적용 시간대를 최상단에 병기해 상단 KPI와 모순 오인 해소
  const allLimitOnly = result.length > 0 && result.every((r) => Boolean(r.isLimitRule));
  if (allLimitOnly && baseDailyLimit > 0) {
    const defaultScope = inferDefaultExceptionScopeLabel(exList, 'limit', rules, baseDailyLimit);
    if (defaultScope) {
      result.unshift({
        whenLabel: `${defaultScope} (기본)`,
        benefitLabel: isDispenser
          ? `1일 최대 ${baseDailyLimit} BOX`
          : `1일 최대 ${baseDailyLimit}회`,
        isLimitRule: true,
        isReduction: false,
        isDefaultBase: true,
      });
    }
  }

  // 2) 배정시간 전용 예외(STANDARD 매장): 기본 배정시간 적용 구간을 함께 안내
  // - 단축 차등(예: 기본 70분 ➔ 피크 60분): 기본(70분)을 최상단에 배치해 상단 70분과 일관화
  // - 우대 보너스(예: 기본 60분 ➔ 조조 90분): 우대(90분)를 위에 두고 기본(60분)을 하단에 보조 표기
  const allDurationOnly = result.length > 0 && result.every((r) => Boolean(r.isDurationRule));
  if (allDurationOnly && baseDurationMin > 0) {
    const hasDurReduction = result.some((r) => Boolean(r.isReduction));
    const defaultScope = inferDefaultExceptionScopeLabel(exList, 'duration', rules, baseDurationMin);
    if (defaultScope) {
      const baseRow: KioskProductExceptionRuleRow = {
        whenLabel: `${defaultScope} (기본)`,
        benefitLabel: `1회 ${baseDurationMin}분 배정`,
        isDurationRule: true,
        isReduction: false,
        isDefaultBase: true,
      };
      if (hasDurReduction) {
        result.unshift(baseRow);
      } else {
        result.push(baseRow);
      }
    }
  }

  return result;
}

function extractProductNoticeText(
  prod: Product,
  rules: Record<string, unknown>,
  metaObj: Record<string, unknown>
): string | null {
  const candidates = [
    prod.schedule_notice,
    metaObj.kiosk_notice,
    metaObj.notice,
    metaObj.description,
    rules.notice,
  ];

  const uniqueTexts: string[] = [];
  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    const trimmed = cand.trim();
    if (!trimmed) continue;
    // 단순 시간대 문자열(예: "06:00~14:00")만 적힌 경우는 상단 시간표와 중복되므로 안내문에서 생략
    if (/^\d{1,2}:\d{2}\s*[~-]\s*\d{1,2}:\d{2}$/.test(trimmed)) continue;
    if (FULL_DAY_TIME_VALUES.has(trimmed.toLowerCase())) continue;
    if (!uniqueTexts.includes(trimmed)) {
      uniqueTexts.push(trimmed);
    }
  }

  return uniqueTexts.length > 0 ? uniqueTexts.join('\n') : null;
}

/**
 * 키오스크 회원권·쿠폰·레슨·복합권 상세 확인 모달용 전체 스펙·시간표·옵션 빌더
 */
export function buildKioskProductDetailSpec(
  prod: Product,
  context?: KioskProductSpecContext & { now?: Date }
): KioskProductDetailSpec {
  const summary = buildKioskProductSpecSummary(prod, context);
  const rules = parseRecord(prod.access_rules);
  const detail = parseRecord(prod.rules_detail);
  const metaObj = parseRecord(prod.meta_data);
  const nowDate = context?.now ?? TimeMaster.getSyncedDate();

  const toPosInt = (raw: unknown): number => {
    const n = Number(raw ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };

  // Why(HGH-4): extractKioskProductValidityMeta 단일 SSOT를 재사용해 Mode 2(기간+상한)도 상세 모달에 정확 반영한다.
  const validityMeta = extractKioskProductValidityMeta(prod);
  const periodType = validityMeta.periodType;
  const periodCount = toPosInt(rules.period_count ?? detail.period_count ?? 0);
  const fixedEndDt = validityMeta.fixedEndDt;
  const saleEndDt = validityMeta.saleEndDt;
  const monthlyLimit = toPosInt(
    rules.monthly_limit_count ?? rules.monthly_limit ?? detail.monthly_limit_count ?? 0
  );
  const groupMax = toPosInt(
    rules.group_max ?? (prod as unknown as Record<string, unknown>).max_capacity ?? 0
  );

  const isDispenserMode = context?.operationMode === 'BALL_DISPENSER';
  const isPar3Product =
    summary.resolvedLogicType === 'PAR3' ||
    String(prod.logic_type || '').trim().toUpperCase() === 'PAR3';
  const countUnit = isDispenserMode ? ' BOX' : '회';

  const typeMetaMap: Record<ResolvedKioskLogicType, { label: string; accent: string }> = {
    PERIOD: { label: '정기 회원권', accent: '#059669' },
    COUNT: { label: isDispenserMode ? '볼 쿠폰 이용권' : '횟수 이용권', accent: '#0071e3' },
    TIME: { label: '시간 정액권', accent: '#0891b2' },
    LESSON: { label: '프로 레슨권', accent: '#7c3aed' },
    COMPLEX: { label: '복합 패키지', accent: '#059669' },
    PAR3: { label: '파3 이용권', accent: '#059669' },
    DAILY: { label: '일일 타석권', accent: '#0071e3' },
    RETAIL: { label: '매장 상품', accent: '#475569' },
    RENTAL: { label: '시설 대여권', accent: '#475569' },
  };
  const { label: typeLabel, accent: accentColor } = isPar3Product
    ? typeMetaMap.PAR3
    : typeMetaMap[summary.resolvedLogicType] || typeMetaMap.PERIOD;

  const expectedRange = computeExpectedKioskPassEndDate({
    now: nowDate,
    periodType,
    periodCount,
    days: summary.days,
    fixedEndDt,
  });

  // 1. 상단 핵심 제공량 KPI 타일 (최대 4개)
  const heroMetrics: KioskProductDetailHighlight[] = [];
  if (summary.resolvedLogicType === 'TIME') {
    const totalMinutes = summary.totalCount > 0 ? summary.totalCount : summary.durationMin;
    heroMetrics.push({
      key: 'total_time',
      label: '총 제공 시간',
      value: `${totalMinutes.toLocaleString()}분`,
      subLabel: totalMinutes >= 60 ? `약 ${(totalMinutes / 60).toFixed(totalMinutes % 60 === 0 ? 0 : 1)}시간` : '시간 차감형',
    });
    if (expectedRange) {
      heroMetrics.push({
        key: 'period',
        label: '유효기간',
        value: expectedRange.periodLabel,
        subLabel:
          periodType === 'MONTH' && periodCount > 0 && summary.days > 0
            ? `달력 기준 (약 ${summary.days}일)`
            : '개시일로부터 적용',
      });
    }
    if (summary.durationMin > 0) {
      heroMetrics.push({
        key: 'duration',
        label: '1회 이용시간',
        value: `${summary.durationMin}분`,
        subLabel: '1회 기본 차감 기준',
      });
    }
  } else if (summary.resolvedLogicType === 'COUNT') {
    if (summary.totalCount > 0) {
      heroMetrics.push({
        key: 'count',
        label: isDispenserMode ? '총 제공 볼 수량' : '총 제공 횟수',
        value: `${summary.totalCount}${countUnit}`,
        subLabel: isDispenserMode ? '1회 배급 시 1 BOX 차감' : '횟수 차감형',
      });
    }
    if (expectedRange) {
      heroMetrics.push({
        key: 'period',
        label: '유효기간',
        value: expectedRange.periodLabel,
        subLabel:
          periodType === 'FIXED'
            ? '시즌 고정 만료일'
            : expectedRange.isCappedByHardExpiry && expectedRange.fixedEndDisplay
              ? `절대 만료일(~${expectedRange.fixedEndDisplay}) 상한 적용`
              : expectedRange.fixedEndDisplay
                ? `최대 ~${expectedRange.fixedEndDisplay} 만료`
                : periodType === 'MONTH' && periodCount > 0
                  ? '달력 월 단위 적용'
                  : '개시일로부터 적용',
      });
    }
    if (!isDispenserMode && summary.durationMin > 0) {
      heroMetrics.push({
        key: 'duration',
        label: '1회 이용시간',
        value: `${summary.durationMin}분`,
        subLabel: '기본 1회 배정',
      });
    } else if (isDispenserMode && summary.dailyLimit > 0) {
      heroMetrics.push({
        key: 'daily_limit',
        label: '1일 볼 배급 한도',
        value: `최대 ${summary.dailyLimit} BOX`,
        subLabel: '일일 볼 배급 기준',
      });
    }
  } else if (summary.resolvedLogicType === 'LESSON') {
    if (summary.totalCount > 0) {
      heroMetrics.push({
        key: 'count',
        label: '레슨 횟수',
        value: `${summary.totalCount}회`,
        subLabel: '프로 레슨 제공',
      });
    }
    if (expectedRange) {
      heroMetrics.push({
        key: 'period',
        label: '유효기간',
        value: expectedRange.periodLabel,
        subLabel:
          periodType === 'FIXED'
            ? '시즌 고정 만료일'
            : expectedRange.isCappedByHardExpiry && expectedRange.fixedEndDisplay
              ? `절대 만료일(~${expectedRange.fixedEndDisplay}) 상한 적용`
              : expectedRange.fixedEndDisplay
                ? `최대 ~${expectedRange.fixedEndDisplay} 만료`
                : '개시일로부터 적용',
      });
    }
    if (summary.durationMin > 0) {
      heroMetrics.push({
        key: 'duration',
        label: '회당 레슨시간',
        value: `${summary.durationMin}분`,
        subLabel: '1회 진행 기준',
      });
    }
  } else {
    // PERIOD / COMPLEX / PAR3
    if (expectedRange) {
      heroMetrics.push({
        key: 'period',
        label: '이용 기간',
        value: expectedRange.periodLabel,
        subLabel:
          periodType === 'FIXED'
            ? saleEndDt
              ? `시즌 고정 만료 (판매 ~${saleEndDt.replace(/-/g, '.')})`
              : '시즌 고정 만료일'
            : expectedRange.isCappedByHardExpiry && expectedRange.fixedEndDisplay
              ? `절대 만료일(~${expectedRange.fixedEndDisplay}) 상한 단축 적용`
              : expectedRange.fixedEndDisplay
                ? `최대 ~${expectedRange.fixedEndDisplay} 만료`
                : periodType === 'MONTH' && periodCount > 0
                  ? '달력 월 기준 정확 산출'
                  : summary.days === 365 || summary.days === 366
                    ? '약 1년 (12개월)'
                    : summary.days >= 30 && summary.days % 30 === 0
                      ? `약 ${Math.round(summary.days / 30)}개월`
                      : '개시일로부터 적용',
      });
    }
    if (summary.totalCount > 0 && summary.resolvedLogicType === 'COMPLEX') {
      heroMetrics.push({
        key: 'count',
        label: isDispenserMode ? '포함 볼 수량' : '포함 횟수',
        value: `${summary.totalCount}${countUnit}`,
        subLabel: '패키지 제공',
      });
    }
    if ((!isDispenserMode || isPar3Product) && summary.durationMin > 0) {
      heroMetrics.push({
        key: 'duration',
        label: '1회 이용시간',
        value: `${summary.durationMin}분`,
        subLabel: isPar3Product ? '1회 라운딩 기준' : '기본 타석 배정',
      });
    }
    if (summary.dailyLimit > 0 && heroMetrics.length < 4) {
      heroMetrics.push({
        key: 'daily_limit',
        label: isDispenserMode ? '1일 볼 배급 한도' : '1일 이용 한도',
        value: isDispenserMode ? `최대 ${summary.dailyLimit} BOX` : `최대 ${summary.dailyLimit}회`,
        subLabel: isDispenserMode ? '일일 볼 배급 기준' : '일일 배정 기준',
      });
    }
    if (monthlyLimit > 0 && heroMetrics.length < 4) {
      heroMetrics.push({
        key: 'monthly_limit',
        label: isDispenserMode ? '월간 볼 배급 한도' : '월간 이용 한도',
        value: isDispenserMode ? `최대 ${monthlyLimit} BOX` : `최대 ${monthlyLimit}회`,
        subLabel: '매월 1일~말일 기준',
      });
    }
    if (isDispenserMode && heroMetrics.length === 1) {
      heroMetrics.push({
        key: 'dispenser_mode',
        label: '이용 방식',
        value: '볼 배급기 이용',
        subLabel: '배급기 인증 후 즉시 출고',
      });
    }
  }

  // 2. 개시일 / 연쇄 연장 안내 (MED-15: 동일 구역 매칭 및 Mode 2 상한 단축 안내 병기)
  const detailTodayYmd = getKstYmdHyphen(nowDate);
  const sameZoneLatestEnd =
    summary.resolvedLogicType === 'PERIOD' && context?.memberAssets !== undefined
      ? findLatestKioskActivePeriodEndForTarget(
          context.memberAssets,
          detailTodayYmd,
          prod.prod_nm,
          summary.resolvedLogicType,
          rules,
          detail,
          prod.prod_cd
        )
      : null;
  const isPeriodExtension =
    summary.resolvedLogicType === 'PERIOD' &&
    (context?.memberAssets !== undefined
      ? Boolean(sameZoneLatestEnd)
      : Boolean(context?.hasActiveMembership));
  const chainedExpectedRange =
    isPeriodExtension && sameZoneLatestEnd && fixedEndDt
      ? (() => {
          const chainedStartYmd = addKioskDaysToYmd(sameZoneLatestEnd, 1);
          if (chainedStartYmd > fixedEndDt) return null;
          return computeExpectedKioskPassEndDate({
            now: new Date(`${chainedStartYmd}T03:00:00Z`),
            periodType,
            periodCount,
            days: summary.days,
            fixedEndDt,
          });
        })()
      : null;
  const effectiveExtCapRange =
    chainedExpectedRange?.isCappedByHardExpiry
      ? chainedExpectedRange
      : expectedRange?.isCappedByHardExpiry
        ? expectedRange
        : null;
  const activationGuide = isPeriodExtension
    ? effectiveExtCapRange && effectiveExtCapRange.fixedEndDisplay
      ? {
          title: `기존 정기권 만료일 익일부터 연장 · 절대 만료일(~${effectiveExtCapRange.fixedEndDisplay}) 상한 적용 (실제 ${effectiveExtCapRange.effectiveDays}일)`,
          detail: sameZoneLatestEnd
            ? `현재 이용 중인 동일 구역 정기권(~${sameZoneLatestEnd.replace(/-/g, '.')}) 만료 다음 날부터 이어지며, 시즌 절대 만료일(~${effectiveExtCapRange.fixedEndDisplay})을 초과할 수 없습니다.`
            : `현재 이용 중인 동일 구역 정기권이 만료된 다음 날부터 이어지며, 시즌 절대 만료일(~${effectiveExtCapRange.fixedEndDisplay})을 초과할 수 없습니다.`,
          isExtension: true,
        }
      : {
          title: '기존 정기권 만료일 익일부터 자동 연장 적용',
          detail:
            '현재 이용 중인 동일 구역 정기권이 만료된 다음 날부터 새 이용기간이 자동으로 이어집니다.',
          isExtension: true,
        }
    : summary.resolvedLogicType === 'LESSON'
      ? {
          title: expectedRange
            ? `결제 즉시 적립 · 예상 유효기간 ${expectedRange.startDisplay} ~ ${expectedRange.endDisplay}`
            : '결제 즉시 회원 계정에 레슨권 자동 적립',
          detail: '적립된 레슨권은 담당 프로와 일정을 협의하여 이용하실 수 있습니다.',
          isExtension: false,
        }
      : {
          title: expectedRange
            ? expectedRange.isCappedByHardExpiry && expectedRange.fixedEndDisplay
              ? `절대 만료일(~${expectedRange.fixedEndDisplay}) 적용 · 오늘 개시 시 실제 ${expectedRange.effectiveDays}일 이용`
              : `오늘 개시 기준 · ${expectedRange.startDisplay} ~ ${expectedRange.endDisplay}`
            : '결제 완료 즉시 회원 계정에 자동 적립',
          detail:
            isPar3Product
              ? '결제 즉시 계정에 적립되며, 파3 코스 예약 및 배정에 바로 이용하실 수 있습니다.'
              : isDispenserMode
                ? '결제 즉시 계정에 적립되며, 이용 가능 시간대에 볼 배급기에서 바로 이용하실 수 있습니다.'
                : '결제 즉시 계정에 적립되며, 이용 가능 시간대에 바로 타석을 배정받으실 수 있습니다.',
          isExtension: false,
        };

  // 3. 요일·공휴일별 상세 이용 시간표
  // Why: schedule_notice에 "카운터에서 등록해 주세요" 같은 일반 안내 문구가 적힌 경우
  // 시간 제한으로 오인되지 않도록 실제 HH:mm~HH:mm 패턴일 때만 시간표 폴백으로 사용한다.
  const dayInfo = summarizeDayRestriction(rules);
  const scheduleNoticeAsTime =
    typeof prod.schedule_notice === 'string' &&
    /\d{1,2}:\d{2}\s*[~-]\s*\d{1,2}:\d{2}/.test(prod.schedule_notice)
      ? prod.schedule_notice
      : null;
  const timeLabel = summarizeTimeRestriction(rules, metaObj, scheduleNoticeAsTime);
  const rawSchedule = buildDetailedSchedule(rules, metaObj, scheduleNoticeAsTime, dayInfo, timeLabel);
  const schedule: KioskProductDetailSpec['schedule'] =
    summary.resolvedLogicType === 'LESSON' && rawSchedule.isAllDayEveryDay
      ? {
          isAllDayEveryDay: true,
          isLessonAppointment: true,
          headline: '담당 프로 레슨 일정에 따라 예약 이용',
          subline: '결제 후 담당 프로 또는 안내 데스크와 레슨 일정을 조율하여 진행합니다.',
          badgeLabel: '예약제 진행',
          rows: [],
        }
      : {
          ...rawSchedule,
          subline: isDispenserMode
            ? '요일 및 시간대 제한 없이 매장 운영시간 중 볼 배급기를 자유롭게 이용하실 수 있습니다.'
            : '요일 및 시간대 제한 없이 매장 운영시간 중 자유롭게 이용하실 수 있습니다.',
        };

  // 4. 시간대별 우대/차등 규칙
  const exceptionRules = buildDetailedExceptionRules(rules, {
    isDispenser: isDispenserMode,
    baseDailyLimit: summary.dailyLimit,
    baseDurationMin: summary.durationMin,
    resolvedLogicType: summary.resolvedLogicType,
    isPar3Product,
  });
  const allLimitOnlyExceptions =
    exceptionRules.length > 0 && exceptionRules.every((r) => Boolean(r.isLimitRule));
  const allDurationOnlyExceptions =
    exceptionRules.length > 0 && exceptionRules.every((r) => Boolean(r.isDurationRule));
  const hasReduction = exceptionRules.some((r) => Boolean(r.isReduction));
  const exceptionSectionTitle =
    isDispenserMode && allLimitOnlyExceptions
      ? '요일 · 시간대별 볼 배급 한도 (BOX)'
      : allLimitOnlyExceptions
        ? '요일 · 시간대별 일일 이용 한도'
        : allDurationOnlyExceptions
          ? hasReduction
            ? '요일 · 시간대별 1회 배정시간'
            : '시간대별 배정시간 우대 혜택'
          : '시간대별 우대 · 차등 적용 규칙';
  const exceptionSectionSubtitle =
    allLimitOnlyExceptions && summary.dailyLimit > 0
      ? isDispenserMode
        ? `기본 1일 최대 ${summary.dailyLimit} BOX이며, 요일·시간대에 따라 아래와 같이 적용됩니다.`
        : `기본 1일 최대 ${summary.dailyLimit}회이며, 요일·시간대에 따라 아래와 같이 적용됩니다.`
      : allDurationOnlyExceptions && summary.durationMin > 0
        ? hasReduction
          ? `기본 1회 ${summary.durationMin}분 배정이며, 요일·시간대에 따라 아래와 같이 적용됩니다.`
          : `기본 1회 ${summary.durationMin}분 배정이며, 아래 우대 시간대에는 추가 시간이 제공됩니다.`
        : null;
  const exceptionSectionTone: 'emerald' | 'blue' = hasReduction ? 'blue' : 'emerald';

  // 상단 Hero KPI의 보조 설명에도 차등 적용 여부를 함께 표기해 상·하단 맥락을 100% 일치시킨다.
  if (allLimitOnlyExceptions && hasReduction) {
    const dailyHero = heroMetrics.find((m) => m.key === 'daily_limit');
    if (dailyHero) {
      dailyHero.subLabel = '기본 기준 · 시간대별 차등';
    }
  }
  if (allDurationOnlyExceptions) {
    const durHero = heroMetrics.find((m) => m.key === 'duration');
    if (durHero) {
      durHero.subLabel = hasReduction ? '기본 기준 · 시간대별 차등' : '기본 기준 · 우대 시간대 연장';
    }
  }

  // 5. 복합 구성품 전체 목록
  const bundleItems = Array.isArray(prod.bundle_summary)
    ? prod.bundle_summary.map((s) => String(s).trim()).filter(Boolean)
    : [];

  // 6. 상세 정책 & 옵션 항목 (설정된 옵션 위주 + 구역 정보는 명확성 확보)
  const policyItems: KioskProductPolicyItem[] = [];
  const skipZoneSummary =
    summary.resolvedLogicType === 'RENTAL' ||
    summary.resolvedLogicType === 'RETAIL' ||
    summary.resolvedLogicType === 'LESSON';
  const zoneInfo = summarizeZoneRestriction(prod, rules, skipZoneSummary, context);

  if (!skipZoneSummary) {
    if (zoneInfo.summaryLabel) {
      policyItems.push({
        key: 'zone',
        label: '이용 가능 구역',
        value: zoneInfo.summaryLabel,
        description: isDispenserMode
          ? '지정된 층·구역 볼 배급기에서 이용 가능합니다.'
          : '지정된 층·구역 타석에서만 배정 가능합니다.',
        tone: 'amber',
      });
    } else {
      policyItems.push({
        key: 'zone',
        label: '이용 가능 구역',
        value: isPar3Product ? '파3 전용 코스 이용' : '매장 전 구역 이용 가능',
        description:
          isPar3Product
            ? '파3 라운딩 전용 코스에서 이용 가능합니다.'
            : isDispenserMode
              ? '층·구역 제한 없이 매장 볼 배급기를 자유롭게 이용합니다.'
              : '층·구역 제한 없이 일반 타석을 자유롭게 이용합니다.',
        tone: 'emerald',
      });
    }
  }

  const hasHeroDailyLimit = heroMetrics.some((m) => m.key === 'daily_limit');
  const hasHeroMonthlyLimit = heroMetrics.some((m) => m.key === 'monthly_limit');

  if (summary.dailyLimit > 0 && !hasHeroDailyLimit) {
    policyItems.push({
      key: 'daily_limit',
      label: isDispenserMode ? '1일 볼 배급 한도' : '1일 이용 한도',
      value: isDispenserMode ? `하루 최대 ${summary.dailyLimit} BOX` : `하루 최대 ${summary.dailyLimit}회`,
      description: isDispenserMode ? '일일 누적 볼 배급 기준입니다.' : '일일 누적 배정 횟수 기준입니다.',
      tone: 'slate',
    });
  }

  if (monthlyLimit > 0 && !hasHeroMonthlyLimit) {
    policyItems.push({
      key: 'monthly_limit',
      label: isDispenserMode ? '월간 볼 배급 한도' : '월간 이용 한도',
      value: isDispenserMode ? `월 최대 ${monthlyLimit} BOX` : `월 최대 ${monthlyLimit}회`,
      description: '매월 1일 ~ 말일(KST) 기준 누적 합산됩니다.',
      tone: 'amber',
    });
  }

  const genderInfo = normalizeTargetGenderLabel(prod);
  if (genderInfo.label) {
    policyItems.push({
      key: 'gender',
      label: '대상 성별 제한',
      value: genderInfo.label,
      description: '회원 정보의 성별과 일치하는 경우에만 구매 가능합니다.',
      tone: genderInfo.code === 'F' ? 'rose' : 'blue',
    });
  }

  const holdingRec = parseRecord(rules.holding_policy ?? detail.holding_policy);
  const holdCount = toPosInt(holdingRec.max_count);
  const holdDays = toPosInt(holdingRec.max_days);
  if (holdCount > 0 || holdDays > 0) {
    const holdParts: string[] = [];
    if (holdCount > 0) holdParts.push(`최대 ${holdCount}회`);
    if (holdDays > 0) holdParts.push(`총 ${holdDays}일`);
    policyItems.push({
      key: 'holding',
      label: '일시정지 (홀딩)',
      value: `${holdParts.join(' · ')} 가능`,
      description: '이용 기간 중 사정에 따라 일시정지 신청이 가능합니다.',
      tone: 'blue',
    });
  }

  if (rules.couple_shared === true || detail.couple_shared === true) {
    policyItems.push({
      key: 'couple_shared',
      label: '2인 공용 (부부·가족)',
      value: '공동 이용자 1인 공유 가능',
      description: isDispenserMode
        ? '일·월 볼 배급 한도(BOX)는 2인 합산 기준으로 적용됩니다.'
        : '일·월 이용 한도는 합산되며 동시 2타석 배정은 제한됩니다.',
      tone: 'emerald',
    });
  }

  // Why: 모바일 앱 예약(mobile_reserve_allow·booking_window_days·booking_cutoff_hours) 및 노쇼 차감(no_show_deduction)은
  // 대부분 매장의 당일 예약·앱 미운영 실정 및 StoreSettings 정책과 괴리될 위험이 있으므로 키오스크 회원권 상세 모달에서 미노출한다.
  if (summary.resolvedLogicType === 'LESSON') {
    const rawLessonType = String(
      rules.lesson_type ?? (prod as unknown as Record<string, unknown>).lesson_type ?? ''
    )
      .trim()
      .toUpperCase();
    const rawProAssign = String(rules.pro_assignment_type ?? '').trim().toUpperCase();
    const proAssignDesc =
      rawProAssign === 'DESIGNATED'
        ? '지정 담당 프로와 레슨이 진행됩니다.'
        : rawProAssign === 'USER_SELECT'
          ? '원하시는 프로를 선택해 예약하실 수 있습니다.'
          : rawProAssign === 'RANDOM'
            ? '일정에 맞춰 프로가 자동 배정됩니다.'
            : undefined;
    const isGroupLesson = rawLessonType.startsWith('GROUP');
    if (rawLessonType || groupMax > 0 || proAssignDesc) {
      policyItems.push({
        key: 'lesson_meta',
        label: '레슨 진행 방식',
        value: isGroupLesson
          ? groupMax > 0
            ? `그룹 레슨 (최대 ${groupMax}명)`
            : '그룹 레슨'
          : '1:1 개인 레슨',
        description: proAssignDesc,
        tone: 'blue',
      });
    }
  }

  const noticeText = extractProductNoticeText(prod, rules, metaObj);
  const fullNameForLockerCheck = `${prod.display_nm || ''} ${prod.prod_nm || ''} ${bundleItems.join(' ')}`;
  const includesLockerHint =
    fullNameForLockerCheck.includes('라카') || fullNameForLockerCheck.includes('락커');

  return {
    summary,
    isDispenserMode,
    typeLabel,
    accentColor,
    heroMetrics,
    activationGuide,
    schedule,
    exceptionSectionTitle,
    exceptionSectionSubtitle,
    exceptionSectionTone,
    exceptionRules,
    bundleItems,
    policyItems,
    noticeText,
    includesLockerHint,
  };
}
