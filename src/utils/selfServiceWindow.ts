import { TimeMaster } from './timeMaster';

export const MINUTES_PER_HOUR = 60;
const FULL_DAY_MINUTES = 24 * MINUTES_PER_HOUR;

export interface SelfServiceTimeSlotMeta {
  start_time: string;
  end_time: string;
  max_minutes: number;
}

export interface KioskTodaySelfServiceSummary {
  evaluated_date?: string | null;
  day_type?: string | null;
  today_slots?: SelfServiceTimeSlotMeta[] | null;
  weekday_slots?: SelfServiceTimeSlotMeta[] | null;
  holiday_slots?: SelfServiceTimeSlotMeta[] | null;
  daily_member_max_minutes?: number | null;
  allowed_ticket_types?: string[] | null;
  target_ticket_label?: string | null;
  is_store_closed?: boolean;
  is_24h?: boolean;
  is_overnight?: boolean;
  today_summary_label?: string | null;
  schedule_hint_label?: string | null;
}

export interface KioskSelfServiceWindowMeta {
  todaySummary?: KioskTodaySelfServiceSummary | null;
  weekdaySlots?: SelfServiceTimeSlotMeta[] | null;
  holidaySlots?: SelfServiceTimeSlotMeta[] | null;
  dailyMemberMaxMinutes?: number | null;
  allowedTicketTypes?: string[] | null;
  targetTicketLabel?: string | null;
  is24h?: boolean;
  isOvernight?: boolean;
}

export type KioskSelfServiceWindowStatus =
  | 'ACTIVE'
  | 'UPCOMING'
  | 'ENDED_FOR_TODAY'
  | 'NOT_OPERATING_TODAY'
  | 'STORE_CLOSED'
  | 'UNKNOWN';

export interface KioskSelfServiceBadgeState {
  status: KioskSelfServiceWindowStatus;
  isMutedGray: boolean;
  statusPillText: string;
  windowLineText: string;
  canShortCircuitBlock: boolean;
  shortCircuitToastMessage: string | null;
  scheduleHintText: string | null;
  isPeriodOnly: boolean;
  targetAudienceBadgeText: string | null;
}

export function parseHhmmToMinutes(raw: string | null | undefined, allow2400 = true): number | null {
  const text = String(raw || '').trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(text) || /^(\d{2})(\d{2})$/.exec(text);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  if (hh === 24 && mm === 0) {
    return allow2400 ? FULL_DAY_MINUTES : null;
  }
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * MINUTES_PER_HOUR + mm;
}

export function isOvernightStoreHours(
  openTime?: string | null,
  closeTime?: string | null,
  is24h?: boolean,
  isClosed?: boolean
): boolean {
  if (is24h || isClosed) return false;
  const openMin = parseHhmmToMinutes(openTime || '06:00', false);
  const rawCloseMin = parseHhmmToMinutes(closeTime || '24:00', true);
  if (openMin === null || rawCloseMin === null) return false;
  const closeMin = rawCloseMin === 0 ? FULL_DAY_MINUTES : rawCloseMin;
  return closeMin < openMin;
}

export function parseSelfServiceSlots(raw: unknown): SelfServiceTimeSlotMeta[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SelfServiceTimeSlotMeta[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const start_time = String(rec.start_time || '').trim();
    const end_time = String(rec.end_time || '').trim();
    const max_minutes = Number(rec.max_minutes ?? 0);
    const st = parseHhmmToMinutes(start_time, false);
    const ed = parseHhmmToMinutes(end_time, true);
    if (st === null || ed === null || st >= ed) continue;
    out.push({
      start_time,
      end_time,
      max_minutes: Number.isFinite(max_minutes) && max_minutes > 0 ? Math.floor(max_minutes) : 0,
    });
  }
  return [...out].sort((a, b) => {
    const sa = parseHhmmToMinutes(a.start_time, false) ?? 0;
    const sb = parseHhmmToMinutes(b.start_time, false) ?? 0;
    return sa - sb;
  });
}

export function isAllDaySelfServiceSlots(slots: ReadonlyArray<SelfServiceTimeSlotMeta>): boolean {
  return slots.some((slot) => {
    const st = parseHhmmToMinutes(slot.start_time, false);
    const ed = parseHhmmToMinutes(slot.end_time, true);
    return st !== null && ed !== null && st <= 0 && ed >= FULL_DAY_MINUTES;
  });
}

export function formatSelfServiceSlotsCompact(
  slots: ReadonlyArray<SelfServiceTimeSlotMeta> | null | undefined,
  lang: 'KO' | 'EN' = 'KO',
  maxVisible = 2
): string | null {
  if (!slots || slots.length === 0) return null;
  if (isAllDaySelfServiceSlots(slots)) {
    return lang === 'KO' ? '종일 제공' : 'All Day';
  }
  const ranges = slots
    .filter((s) => s.start_time && s.end_time)
    .map((s) => `${s.start_time}~${s.end_time}`);
  if (ranges.length === 0) return null;
  if (ranges.length <= maxVisible) {
    return ranges.join(', ');
  }
  const extraCount = ranges.length - maxVisible;
  return lang === 'KO'
    ? `${ranges.slice(0, maxVisible).join(', ')} 외 ${extraCount}건`
    : `${ranges.slice(0, maxVisible).join(', ')} +${extraCount}`;
}

export function formatSelfServiceLimitSuffix(
  dailyMemberMaxMinutes: number | null | undefined,
  slots: ReadonlyArray<SelfServiceTimeSlotMeta> | null | undefined,
  lang: 'KO' | 'EN' = 'KO'
): string | null {
  if (typeof dailyMemberMaxMinutes === 'number' && Number.isFinite(dailyMemberMaxMinutes) && dailyMemberMaxMinutes > 0) {
    const val = Math.floor(dailyMemberMaxMinutes);
    return lang === 'KO' ? `최대 ${val}분` : `Max ${val}m`;
  }
  // Why: daily_member_max_minutes === 0은 1일 무제한이므로 '최대 0분' 오표기를 방지하고 슬롯 1회 상한으로 표기한다.
  if (slots && slots.length > 0) {
    const slotMax = slots.reduce((acc, s) => (s.max_minutes > acc ? s.max_minutes : acc), 0);
    if (slotMax > 0) {
      return lang === 'KO' ? `회당 최대 ${slotMax}분` : `Up to ${slotMax}m`;
    }
  }
  return null;
}

export function buildSelfServiceScheduleHint(
  weekdaySlots: ReadonlyArray<SelfServiceTimeSlotMeta> | null | undefined,
  holidaySlots: ReadonlyArray<SelfServiceTimeSlotMeta> | null | undefined,
  lang: 'KO' | 'EN' = 'KO'
): string | null {
  const wStr = formatSelfServiceSlotsCompact(weekdaySlots, lang);
  const hStr = formatSelfServiceSlotsCompact(holidaySlots, lang);
  if (!wStr && !hStr) return null;
  if (wStr && hStr) {
    if (wStr === hStr) {
      if (lang === 'KO') {
        return wStr === '종일 제공' ? '매일 종일 제공' : `매일 ${wStr}`;
      }
      return wStr === 'All Day' ? 'All Day Daily' : `Daily ${wStr}`;
    }
    return lang === 'KO' ? `평일 ${wStr} / 주말·공휴일 ${hStr}` : `Wkday ${wStr} / Wkend ${hStr}`;
  }
  if (wStr) {
    return lang === 'KO' ? `평일 ${wStr} (주말·공휴일 미운영)` : `Weekdays ${wStr}`;
  }
  return lang === 'KO' ? `주말·공휴일 ${hStr} (평일 미운영)` : `Weekends ${hStr}`;
}

export function getKstCompactDate(date: Date = TimeMaster.getSyncedDate()): string {
  const parts = TimeMaster.getKstParts(date);
  return `${parts.year}${parts.month}${parts.day}`;
}

export function getKstYesterdayCompactDate(date: Date = TimeMaster.getSyncedDate()): string {
  return getKstCompactDate(new Date(date.getTime() - 24 * 3600 * 1000));
}

const VALID_SELF_SERVICE_TICKET_TYPES = new Set(['PERIOD', 'COUNT', 'TIME', 'DAILY', 'GUEST']);

const SINGLE_TICKET_AUDIENCE_MAP: Record<string, { ko: string; en: string }> = {
  PERIOD: { ko: '기간회원 전용', en: 'MEMBERSHIP ONLY' },
  COUNT: { ko: '쿠폰회원 전용', en: 'COUPON ONLY' },
  TIME: { ko: '시간권 전용', en: 'TIME PASS ONLY' },
  DAILY: { ko: '일일권 전용', en: 'DAY PASS ONLY' },
  GUEST: { ko: '비회원 전용', en: 'GUEST ONLY' },
};

export function parseAllowedTicketTypes(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const tok = String(item || '').trim().toUpperCase();
    if (!tok || !VALID_SELF_SERVICE_TICKET_TYPES.has(tok) || seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out.length > 0 ? out : null;
}

export function resolveSelfServiceAudienceBadge(
  allowedTicketTypes: ReadonlyArray<string> | null | undefined,
  serverLabel: string | null | undefined,
  lang: 'KO' | 'EN' = 'KO'
): { isPeriodOnly: boolean; targetAudienceBadgeText: string | null } {
  const normalized = parseAllowedTicketTypes(allowedTicketTypes);
  if (normalized !== null) {
    if (normalized.length === 1) {
      const only = normalized[0];
      const matched = SINGLE_TICKET_AUDIENCE_MAP[only];
      return {
        isPeriodOnly: only === 'PERIOD',
        targetAudienceBadgeText: matched ? (lang === 'KO' ? matched.ko : matched.en) : null,
      };
    }
    // Why: 다중 허용 유형(length >= 2)일 때는 구 캐시/부분 응답의 stale serverLabel이 누출되지 않도록 즉시 차단한다.
    return { isPeriodOnly: false, targetAudienceBadgeText: null };
  }

  const trimmedServerLabel = typeof serverLabel === 'string' && serverLabel.trim() ? serverLabel.trim() : null;
  if (!trimmedServerLabel) {
    return { isPeriodOnly: false, targetAudienceBadgeText: null };
  }
  for (const [code, labels] of Object.entries(SINGLE_TICKET_AUDIENCE_MAP)) {
    if (trimmedServerLabel === labels.ko || trimmedServerLabel.toUpperCase() === labels.en) {
      return {
        isPeriodOnly: code === 'PERIOD',
        targetAudienceBadgeText: lang === 'KO' ? labels.ko : labels.en,
      };
    }
  }
  return {
    isPeriodOnly: false,
    targetAudienceBadgeText: lang === 'KO' ? trimmedServerLabel : null,
  };
}

export function extractKioskSelfServiceWindowMeta(params: {
  todaySelfService?: KioskTodaySelfServiceSummary | null;
  parsedMeta?: Record<string, unknown> | null;
  openTime?: string | null;
  closeTime?: string | null;
  is24h?: boolean;
  isClosed?: boolean;
}): KioskSelfServiceWindowMeta | null {
  const { todaySelfService, parsedMeta, openTime, closeTime, is24h, isClosed } = params;
  const op =
    parsedMeta?.operation && typeof parsedMeta.operation === 'object' && !Array.isArray(parsedMeta.operation)
      ? (parsedMeta.operation as Record<string, unknown>)
      : null;
  const sseCfg =
    op?.self_service_extension &&
    typeof op.self_service_extension === 'object' &&
    !Array.isArray(op.self_service_extension)
      ? (op.self_service_extension as Record<string, unknown>)
      : null;
  const metaTodayRaw =
    parsedMeta?.today_self_service &&
    typeof parsedMeta.today_self_service === 'object' &&
    !Array.isArray(parsedMeta.today_self_service)
      ? (parsedMeta.today_self_service as KioskTodaySelfServiceSummary)
      : null;
  const summary = todaySelfService ?? metaTodayRaw ?? null;

  const weekdaySlots = parseSelfServiceSlots(summary?.weekday_slots ?? sseCfg?.weekday_slots);
  const holidaySlots = parseSelfServiceSlots(summary?.holiday_slots ?? sseCfg?.holiday_slots);
  const rawDaily = summary?.daily_member_max_minutes ?? sseCfg?.daily_member_max_minutes;
  const dailyMemberMaxMinutes =
    typeof rawDaily === 'number' && Number.isFinite(rawDaily) && rawDaily >= 0 ? Math.floor(rawDaily) : null;
  const sseAllowedTicketTypes = parseAllowedTicketTypes(sseCfg?.allowed_ticket_types);
  const summaryAllowedTicketTypes = parseAllowedTicketTypes(summary?.allowed_ticket_types);
  // Why: meta.allowedTicketTypes는 hasFreshServerSummary가 false(구일자)일 때 폴백으로 쓰이므로
  //      최신 sseCfg 설정을 우선 보관하고, 신선한 당일 summary는 evaluate 단계에서 최우선 적용한다.
  const allowedTicketTypes = sseAllowedTicketTypes ?? summaryAllowedTicketTypes;
  const targetTicketLabel =
    !sseAllowedTicketTypes &&
    typeof summary?.target_ticket_label === 'string' &&
    summary.target_ticket_label.trim()
      ? summary.target_ticket_label.trim()
      : null;

  if (!summary && !weekdaySlots && !holidaySlots && !allowedTicketTypes) {
    return null;
  }

  const normalizedSummary: KioskTodaySelfServiceSummary | null = summary
    ? {
        ...summary,
        today_slots: parseSelfServiceSlots(summary.today_slots),
        weekday_slots: parseSelfServiceSlots(summary.weekday_slots),
        holiday_slots: parseSelfServiceSlots(summary.holiday_slots),
        allowed_ticket_types: parseAllowedTicketTypes(summary.allowed_ticket_types),
      }
    : null;

  return {
    todaySummary: normalizedSummary,
    weekdaySlots,
    holidaySlots,
    dailyMemberMaxMinutes,
    allowedTicketTypes,
    targetTicketLabel,
    is24h: Boolean(normalizedSummary?.is_24h ?? is24h),
    isOvernight: Boolean(
      normalizedSummary?.is_overnight ?? isOvernightStoreHours(openTime, closeTime, is24h, isClosed)
    ),
  };
}

/**
 * 키오스크 메인 대시보드 셀프 서비스 연장 카드의 운영시간 뱃지·회색 전환·확정 종료 헛걸음 차단 상태를 판별합니다.
 * - 확정 차단(canShortCircuitBlock)은 5대 조건(신선한 evaluated_date · !휴무 · !24h · !심야익일마감 ·
 *   미운영일 또는 종료시각+1분 경과)을 모두 충족할 때만 true를 반환하며, 그 외 모든 불확실 케이스는 Fail-Open한다.
 */
export function evaluateKioskSelfServiceBadgeState(
  meta: KioskSelfServiceWindowMeta | null | undefined,
  options?: {
    nowDate?: Date;
    isStoreClosed?: boolean;
    lang?: 'KO' | 'EN';
  }
): KioskSelfServiceBadgeState {
  const lang = options?.lang ?? 'KO';
  const nowDate = options?.nowDate ?? TimeMaster.getSyncedDate();
  const kst = TimeMaster.getKstParts(nowDate);
  const todayKstCompact = `${kst.year}${kst.month}${kst.day}`;
  const nowKstMin = Number(kst.hours) * MINUTES_PER_HOUR + Number(kst.minutes);
  const isLocalWeekend = kst.weekday === 0 || kst.weekday === 6;

  const summary = meta?.todaySummary ?? null;
  const yesterdayKstCompact = getKstYesterdayCompactDate(nowDate);
  const isEarlyMorningKst = nowKstMin < 6 * MINUTES_PER_HOUR;
  // Why(HIGH-01): 심야 익일 마감(예: 06:00~02:00) 매장의 새벽 00:00~05:59 구간은 백엔드가 전일 영업일
  // evaluated_date를 정상 반환하므로, 어제 일자 + is_overnight=true 요약을 신선한 서버 평가로 인정한다.
  const isValidOvernightPrevSummary = Boolean(
    summary &&
      summary.is_overnight === true &&
      isEarlyMorningKst &&
      typeof summary.evaluated_date === 'string' &&
      summary.evaluated_date === yesterdayKstCompact
  );
  const hasFreshServerSummary = Boolean(
    summary &&
      typeof summary.evaluated_date === 'string' &&
      (summary.evaluated_date === todayKstCompact || isValidOvernightPrevSummary) &&
      Array.isArray(summary.today_slots)
  );

  const effectiveStoreClosed = Boolean(options?.isStoreClosed || (hasFreshServerSummary && summary?.is_store_closed));
  const effectiveIs24h = Boolean(hasFreshServerSummary ? summary?.is_24h : meta?.is24h);
  const effectiveIsOvernight = Boolean(hasFreshServerSummary ? summary?.is_overnight : meta?.isOvernight);

  const weekdaySlots = (hasFreshServerSummary ? summary?.weekday_slots : null) ?? meta?.weekdaySlots ?? null;
  const holidaySlots = (hasFreshServerSummary ? summary?.holiday_slots : null) ?? meta?.holidaySlots ?? null;
  const dailyMax = (hasFreshServerSummary ? summary?.daily_member_max_minutes : null) ?? meta?.dailyMemberMaxMinutes ?? null;
  const allowedTicketTypes =
    (hasFreshServerSummary ? parseAllowedTicketTypes(summary?.allowed_ticket_types) : null) ??
    meta?.allowedTicketTypes ??
    null;
  const effectiveServerLabel =
    (hasFreshServerSummary ? summary?.target_ticket_label : null) ??
    meta?.targetTicketLabel ??
    null;
  const audience = resolveSelfServiceAudienceBadge(allowedTicketTypes, effectiveServerLabel, lang);
  const scheduleHintText =
    (lang === 'KO' && summary?.schedule_hint_label ? summary.schedule_hint_label : null) ??
    buildSelfServiceScheduleHint(weekdaySlots, holidaySlots, lang);

  if (effectiveStoreClosed) {
    // Why: 휴무일은 기존 guardStoreOperatingHours 휴무 안내 모달이 전담하므로 canShortCircuitBlock을 false로 위임한다.
    return {
      status: 'STORE_CLOSED',
      isMutedGray: true,
      statusPillText: lang === 'KO' ? '오늘 휴무' : 'CLOSED',
      windowLineText:
        lang === 'KO'
          ? scheduleHintText
            ? `오늘 휴무 · ${scheduleHintText}`
            : '오늘 매장 휴무일입니다'
          : 'Store closed today',
      canShortCircuitBlock: false,
      shortCircuitToastMessage: null,
      scheduleHintText,
      ...audience,
    };
  }

  let todaySlots: SelfServiceTimeSlotMeta[] | null = null;
  if (hasFreshServerSummary && Array.isArray(summary?.today_slots)) {
    todaySlots = summary.today_slots;
  } else if (weekdaySlots !== null || holidaySlots !== null) {
    todaySlots = isLocalWeekend ? (holidaySlots ?? []) : (weekdaySlots ?? []);
  }

  if (todaySlots === null) {
    return {
      status: 'UNKNOWN',
      isMutedGray: false,
      statusPillText: lang === 'KO' ? '무료 혜택' : 'FREE BONUS',
      windowLineText:
        lang === 'KO'
          ? '이용 중인 타석에 무료 추가 서비스 시간을 간편하게 연장합니다.'
          : 'Add complimentary extra practice time to your active teebox.',
      canShortCircuitBlock: false,
      shortCircuitToastMessage: null,
      scheduleHintText,
      ...audience,
    };
  }

  const canApplyStrictShortCircuit =
    hasFreshServerSummary && !effectiveStoreClosed && !effectiveIs24h && !effectiveIsOvernight;

  if (todaySlots.length === 0) {
    const toastMsg =
      lang === 'KO'
        ? scheduleHintText
          ? `오늘은 셀프 서비스 시간 연장 미운영일입니다. (${scheduleHintText})`
          : '오늘은 셀프 서비스 시간 연장 미운영일입니다.'
        : scheduleHintText
          ? `Self-service time extension is not available today. (${scheduleHintText})`
          : 'Self-service time extension is not available today.';

    return {
      status: 'NOT_OPERATING_TODAY',
      isMutedGray: true,
      statusPillText: lang === 'KO' ? '오늘 미운영' : 'NOT TODAY',
      windowLineText:
        lang === 'KO'
          ? scheduleHintText
            ? `오늘 미운영 · ${scheduleHintText}`
            : '오늘 셀프 서비스 연장 미운영일'
          : scheduleHintText
            ? `Not today · ${scheduleHintText}`
            : 'Unavailable today',
      canShortCircuitBlock: canApplyStrictShortCircuit,
      shortCircuitToastMessage: canApplyStrictShortCircuit ? toastMsg : null,
      scheduleHintText,
      ...audience,
    };
  }

  const parsedBounds: Array<{ st: number; ed: number; slot: SelfServiceTimeSlotMeta }> = [];
  for (const slot of todaySlots) {
    const st = parseHhmmToMinutes(slot.start_time, false);
    const ed = parseHhmmToMinutes(slot.end_time, true);
    if (st !== null && ed !== null && st < ed) {
      parsedBounds.push({ st, ed, slot });
    }
  }
  if (parsedBounds.length === 0) {
    return {
      status: 'UNKNOWN',
      isMutedGray: false,
      statusPillText: lang === 'KO' ? '무료 혜택' : 'FREE BONUS',
      windowLineText:
        lang === 'KO'
          ? '이용 중인 타석에 무료 추가 서비스 시간을 간편하게 연장합니다.'
          : 'Add complimentary extra practice time to your active teebox.',
      canShortCircuitBlock: false,
      shortCircuitToastMessage: null,
      scheduleHintText,
      ...audience,
    };
  }

  const allDay = isAllDaySelfServiceSlots(todaySlots);
  const compact = formatSelfServiceSlotsCompact(todaySlots, lang) || '';
  const limitSuffix = formatSelfServiceLimitSuffix(dailyMax, todaySlots, lang);
  const todayLabel =
    lang === 'KO'
      ? limitSuffix
        ? `오늘 ${compact} · ${limitSuffix}`
        : `오늘 ${compact}`
      : limitSuffix
        ? `Today ${compact} · ${limitSuffix}`
        : `Today ${compact}`;

  const isInsideSlot = parsedBounds.some((b) => nowKstMin >= b.st && nowKstMin < b.ed);
  if (isInsideSlot || allDay) {
    return {
      status: 'ACTIVE',
      isMutedGray: false,
      statusPillText: allDay
        ? lang === 'KO'
          ? '종일 운영'
          : 'ALL DAY'
        : lang === 'KO'
          ? '운영 중'
          : 'OPEN NOW',
      windowLineText: todayLabel,
      canShortCircuitBlock: false,
      shortCircuitToastMessage: null,
      scheduleHintText,
      ...audience,
    };
  }

  const hasUpcomingSlot = parsedBounds.some((b) => nowKstMin < b.st);
  if (hasUpcomingSlot) {
    return {
      status: 'UPCOMING',
      isMutedGray: false,
      statusPillText: lang === 'KO' ? '운영 예정' : 'UPCOMING',
      windowLineText: todayLabel,
      canShortCircuitBlock: false,
      shortCircuitToastMessage: null,
      scheduleHintText,
      ...audience,
    };
  }

  const lastSlotEnd = parsedBounds.reduce((mx, b) => (b.ed > mx ? b.ed : mx), 0);
  // Why: 백엔드 1분 미만 시계 오차 및 경계(17:00:00) 오차단을 막기 위해 종료 후 1분 경과(nowMin >= lastEnd + 1)부터 확정 차단한다.
  const canBlockEnded =
    canApplyStrictShortCircuit && lastSlotEnd < FULL_DAY_MINUTES && nowKstMin >= lastSlotEnd + 1;
  const endedToastMsg =
    lang === 'KO'
      ? `오늘 셀프 서비스 시간 연장 운영이 종료되었습니다. (오늘 운영: ${compact})`
      : `Self-service time extension has ended for today. (Today: ${compact})`;

  return {
    status: 'ENDED_FOR_TODAY',
    isMutedGray: true,
    statusPillText: lang === 'KO' ? '운영 종료' : 'ENDED',
    windowLineText:
      lang === 'KO' ? `오늘 운영 종료 (${compact})` : `Ended today (${compact})`,
    canShortCircuitBlock: canBlockEnded,
    shortCircuitToastMessage: canBlockEnded ? endedToastMsg : null,
    scheduleHintText,
    ...audience,
  };
}
