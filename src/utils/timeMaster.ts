/**
 * [SSOT] LocalMaster_Kiosk 전용 TimeMaster 클래스
 * - 한국 표준시(KST UTC+9) 날짜 추출 (toISOString UTC 오용 방지)
 * - HH:mm / HHmm 종료시간 파싱 및 자정 경과(+24h) 보정
 * - 백엔드 minutes_left SSOT 기반 잔여시간 산출
 */
export const DEFAULT_BAY_PREPARE_TIME_MIN = 3;
export const INTER_RESERVATION_GAP_MIN = 1;

export interface KioskDisplayTimeParts {
  period: string;
  digits: string;
  full: string;
  hours24: string;
  minutes: string;
  periodTone: 'dawn' | 'am' | 'pm';
}

export interface KioskDisplayTimeRange {
  startText: string;
  endText: string;
  rangeText: string;
  startParts: KioskDisplayTimeParts | null;
  endParts: KioskDisplayTimeParts | null;
  samePeriod: boolean;
}

export class TimeMaster {
  private static serverOffsetMs: number = 0;
  private static readonly KST_UTC_OFFSET_MS: number = 9 * 3600 * 1000;

  /** 백엔드 server_epoch_ms를 기반으로 클라이언트-서버 시계 오차 동기화 */
  static syncServerTime(serverEpochMs?: number | null): void {
    if (typeof serverEpochMs === 'number' && Number.isFinite(serverEpochMs) && serverEpochMs > 0) {
      TimeMaster.serverOffsetMs = serverEpochMs - Date.now();
    }
  }

  /** 서버 보정 현재 시각 (ms) */
  static getSyncedNowMs(): number {
    return Date.now() + TimeMaster.serverOffsetMs;
  }

  /** 호스트 OS 타임존(UTC 등)과 무관하게 KST(UTC+9) 시각 구성요소를 결정론적으로 추출 */
  static getKstParts(d: Date = new Date()): {
    year: number;
    month: string;
    day: string;
    weekday: number;
    hours: string;
    minutes: string;
    seconds: string;
  } {
    const kst = new Date(d.getTime() + TimeMaster.KST_UTC_OFFSET_MS);
    return {
      year: kst.getUTCFullYear(),
      month: String(kst.getUTCMonth() + 1).padStart(2, '0'),
      day: String(kst.getUTCDate()).padStart(2, '0'),
      weekday: kst.getUTCDay(),
      hours: String(kst.getUTCHours()).padStart(2, '0'),
      minutes: String(kst.getUTCMinutes()).padStart(2, '0'),
      seconds: String(kst.getUTCSeconds()).padStart(2, '0'),
    };
  }

  /** KST(UTC+9) 기준 YYYY-MM-DD 날짜 추출 (toISOString UTC -9h 오차 및 비-KST 호스트 오차 방지) */
  static getKstYmd(d: Date = new Date()): string {
    const { year, month, day } = TimeMaster.getKstParts(d);
    return `${year}-${month}-${day}`;
  }

  /** KST(UTC+9) 기준 HHmm 4자리 시각 추출 */
  static getKstHhMm(d: Date = new Date()): string {
    const { hours, minutes } = TimeMaster.getKstParts(d);
    return `${hours}${minutes}`;
  }

  /** Naive ISO/SQLite 문자열(타임존 미포함)을 KST(+09:00)로 안전하게 정규화 파싱 */
  static parseIsoAsKstDate(isoLike: string): Date {
    const trimmed = String(isoLike || '').trim();
    const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(trimmed)
      ? trimmed.replace(/\s+/, 'T')
      : trimmed;
    const hasExplicitTz = normalized.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(normalized);
    if (!hasExplicitTz && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized)) {
      return new Date(`${normalized}+09:00`);
    }
    return new Date(normalized);
  }

  /** 타석 종료시간(ISO 8601 / HH:mm / HHmm) 안전 파싱 및 자정 경과(+24h) 보정 (KST 고정) */
  static parseSessionEnd(endTimeStr?: string | null, now: Date = new Date()): Date | null {
    if (!endTimeStr) return null;
    const trimmed = String(endTimeStr).trim();
    if (!trimmed) return null;

    // 1. ISO 8601 또는 전체 날짜 문자열 우선 파싱 (예: 2026-10-15T20:30:00 -> 20:26 오작동 원천 차단)
    if (trimmed.includes('T') || trimmed.includes('-') || trimmed.length > 5) {
      const d = TimeMaster.parseIsoAsKstDate(trimmed);
      if (!isNaN(d.getTime())) {
        return d;
      }
    }

    // 2. 4자리 HHmm / HH:mm 전용 파서 (호스트 OS 타임존과 무관하게 KST 기준 파싱)
    const cleanTime = trimmed.replace(/[^0-9]/g, '');
    if (cleanTime.length !== 4) return null;
    const endHour = parseInt(cleanTime.substring(0, 2), 10);
    const endMin = parseInt(cleanTime.substring(2, 4), 10);
    if (
      isNaN(endHour) ||
      isNaN(endMin) ||
      endHour < 0 ||
      endHour > 24 ||
      endMin < 0 ||
      endMin > 59 ||
      (endHour === 24 && endMin > 0)
    ) {
      return null;
    }
    const { year, month, day } = TimeMaster.getKstParts(now);
    const hh = String(endHour === 24 ? 0 : endHour).padStart(2, '0');
    const mm = String(endMin).padStart(2, '0');
    const baseMs = Date.parse(`${year}-${month}-${day}T${hh}:${mm}:00+09:00`);
    let endMs = endHour === 24 ? baseMs + 24 * 3600 * 1000 : baseMs;
    // 자정 경과 세션 (예: 23:30 시작 ~ 00:30 종료 시 23시간 과거 산출 방지)
    if (endMs < now.getTime() - 12 * 3600 * 1000) {
      endMs += 24 * 3600 * 1000;
    }
    return new Date(endMs);
  }

  /** 서버 보정 현재 Date 객체 */
  static getSyncedDate(): Date {
    return new Date(TimeMaster.getSyncedNowMs());
  }

  /** 대기시간 잔여 (초) 산출 (prepare_expired_epoch_ms SSOT 최우선, 볼회수/일시정지 시 카운트다운 동결) */
  static getPrepareRemainingSec(
    bay?: { prepare_remaining_sec?: number | null; prepare_expired_epoch_ms?: number | null; is_paused?: boolean } | null
  ): number {
    if (!bay) return 0;
    if (bay.is_paused && typeof bay.prepare_remaining_sec === 'number' && Number.isFinite(bay.prepare_remaining_sec)) {
      return Math.max(0, Math.floor(bay.prepare_remaining_sec));
    }
    if (typeof bay.prepare_expired_epoch_ms === 'number' && Number.isFinite(bay.prepare_expired_epoch_ms) && bay.prepare_expired_epoch_ms > 0) {
      const diffMs = bay.prepare_expired_epoch_ms - TimeMaster.getSyncedNowMs();
      return Math.max(0, Math.ceil(diffMs / 1000));
    }
    const rawSec = bay.prepare_remaining_sec;
    return typeof rawSec === 'number' && Number.isFinite(rawSec) ? Math.max(0, Math.floor(rawSec)) : 0;
  }

  /** 잔여 시간 산출 (실시간 end_epoch_ms 연산 최우선, 볼회수/일시정지 시 카운트다운 동결, Bay 객체 또는 endTime 문자열 모두 지원) */
  static getRemainingMinutes(
    bayOrEndTime?: { minutes_left?: number; end_time?: string | null; end_epoch_ms?: number | null; is_paused?: boolean; duration_min?: number | null } | string | null,
    now?: Date | number,
    endEpochMs?: number | null
  ): number {
    if (!bayOrEndTime && !endEpochMs) return 0;
    const capByDuration = (rem: number): number => {
      const safeRem = Number.isFinite(rem) ? Math.max(0, Math.floor(rem)) : 0;
      if (
        typeof bayOrEndTime === 'object' &&
        bayOrEndTime !== null &&
        typeof bayOrEndTime.duration_min === 'number' &&
        Number.isFinite(bayOrEndTime.duration_min) &&
        bayOrEndTime.duration_min > 0
      ) {
        return Math.min(Math.floor(bayOrEndTime.duration_min), safeRem);
      }
      return safeRem;
    };
    if (
      typeof bayOrEndTime === 'object' &&
      bayOrEndTime !== null &&
      bayOrEndTime.is_paused &&
      typeof bayOrEndTime.minutes_left === 'number' &&
      Number.isFinite(bayOrEndTime.minutes_left)
    ) {
      return capByDuration(Math.max(0, bayOrEndTime.minutes_left));
    }
    const resolvedNowMs =
      now !== undefined
        ? typeof now === 'number'
          ? now
          : now.getTime()
        : TimeMaster.getSyncedNowMs();
    const refNowMs = Number.isFinite(resolvedNowMs) ? resolvedNowMs : TimeMaster.getSyncedNowMs();
    const refDate = new Date(refNowMs);

    if (typeof bayOrEndTime === 'string' || bayOrEndTime === null || bayOrEndTime === undefined) {
      if (typeof endEpochMs === 'number' && Number.isFinite(endEpochMs) && endEpochMs > 0) {
        const diffMs = endEpochMs - refNowMs;
        return Math.max(0, Math.ceil(diffMs / (60 * 1000)));
      }
      if (typeof bayOrEndTime === 'string' && bayOrEndTime) {
        const endDt = TimeMaster.parseSessionEnd(bayOrEndTime, refDate);
        if (endDt) {
          const diffMs = endDt.getTime() - refNowMs;
          return Math.max(0, Math.ceil(diffMs / (60 * 1000)));
        }
      }
      return 0;
    }

    const epoch = endEpochMs ?? bayOrEndTime.end_epoch_ms;
    if (typeof epoch === 'number' && Number.isFinite(epoch) && epoch > 0) {
      const diffMs = epoch - refNowMs;
      return capByDuration(Math.max(0, Math.ceil(diffMs / (60 * 1000))));
    }
    if (bayOrEndTime.end_time) {
      const endDt = TimeMaster.parseSessionEnd(bayOrEndTime.end_time, refDate);
      if (endDt) {
        const diffMs = endDt.getTime() - refNowMs;
        return capByDuration(Math.max(0, Math.ceil(diffMs / (60 * 1000))));
      }
    }
    const rawLeft = bayOrEndTime.minutes_left;
    return capByDuration(typeof rawLeft === 'number' && Number.isFinite(rawLeft) ? Math.max(0, rawLeft) : 0);
  }

  /** 타석 종료 시각 (HH:mm) 안전 포맷팅 (Bay 객체 또는 endTime 문자열 모두 지원) */
  static formatEndTime(
    bayOrEndTime?: { end_time?: string | null; end_epoch_ms?: number | null } | string | null,
    endEpochMs?: number | null
  ): string {
    const epoch =
      endEpochMs ??
      (typeof bayOrEndTime === 'object' && bayOrEndTime !== null ? bayOrEndTime.end_epoch_ms : undefined);

    if (epoch && typeof epoch === 'number') {
      const d = new Date(epoch);
      if (!isNaN(d.getTime())) {
        const { hours, minutes } = TimeMaster.getKstParts(d);
        return `${hours}:${minutes}`;
      }
    }

    const endTimeStr =
      typeof bayOrEndTime === 'string'
        ? bayOrEndTime
        : typeof bayOrEndTime === 'object' && bayOrEndTime !== null
        ? bayOrEndTime.end_time
        : null;

    if (!endTimeStr) return '종료';
    const trimmed = String(endTimeStr).trim();
    if (!trimmed) return '종료';

    if (trimmed.includes('T') || trimmed.includes('-') || trimmed.length > 5) {
      const d = TimeMaster.parseIsoAsKstDate(trimmed);
      if (!isNaN(d.getTime())) {
        const { hours, minutes } = TimeMaster.getKstParts(d);
        return `${hours}:${minutes}`;
      }
    }

    const clean = trimmed.replace(/[^0-9]/g, '');
    if (clean.length === 4) {
      return `${clean.substring(0, 2)}:${clean.substring(2, 4)}`;
    }
    return trimmed;
  }

  /**
   * [SSOT] 타석이 실제로 빈 타석이 되기까지 남은 총 대기 분(minute) 산출
   * - 백엔드 Smart Gap Merge 결과(available_from_epoch_ms / total_wait_minutes)를 최우선 적용
   * - 로컬 폴백 시 현재 세션 잔여시간 + 병합 대기예약 합산시간(waiting_res_total_min) 반환
   */
  static getTotalWaitMinutes(
    bay?: {
      total_wait_minutes?: number | null;
      available_from_epoch_ms?: number | null;
      available_from_time?: string | null;
      waiting_res_total_min?: number | null;
      minutes_left?: number;
      end_time?: string | null;
      end_epoch_ms?: number | null;
      is_paused?: boolean;
      duration_min?: number | null;
      status_info?: Record<string, unknown> | null;
    } | null,
    now?: Date | number
  ): number {
    if (!bay) return 0;
    const refNowMs =
      now !== undefined
        ? typeof now === 'number'
          ? now
          : now.getTime()
        : TimeMaster.getSyncedNowMs();

    if (!bay.is_paused && typeof bay.available_from_epoch_ms === 'number' && bay.available_from_epoch_ms > 0) {
      const diffMs = bay.available_from_epoch_ms - refNowMs;
      return Math.max(0, Math.ceil(diffMs / (60 * 1000)));
    }

    if (typeof bay.total_wait_minutes === 'number' && bay.total_wait_minutes >= 0) {
      return Math.max(0, bay.total_wait_minutes);
    }

    const baseRem =
      typeof bay.status_info?.minutes_left === 'number'
        ? Math.max(0, bay.status_info.minutes_left)
        : TimeMaster.getRemainingMinutes(bay, now);
    const waitingTotal = Number(bay.waiting_res_total_min) || 0;
    return Math.max(0, baseRem + waitingTotal);
  }

  /**
   * [SSOT] 이용 중인 타석의 다음 줄서기/배정 시작 예정 시각 (`HH:mm`) 반환
   * - 백엔드 SSOT next_queue_start_time / next_queue_start_epoch_ms (+1분 구분 텀 포함) 최우선 적용
   * - 폴백 시 빈타석 예정 시각(available_from_time / end + waiting)에 +1분 구분 텀(TIME_SLOT 0분) 반영
   */
  static formatNextQueueStartTime(
    bay?: {
      available_from_time?: string | null;
      available_from_epoch_ms?: number | null;
      inter_gap_min?: number | null;
      next_queue_start_time?: string | null;
      next_queue_start_epoch_ms?: number | null;
      booking_mode?: string | null;
      facility_type?: string | null;
      waiting_res_total_min?: number | null;
      end_time?: string | null;
      end_epoch_ms?: number | null;
    } | null
  ): string {
    if (!bay) return '종료';
    if (bay.next_queue_start_time && String(bay.next_queue_start_time).trim()) {
      return TimeMaster.formatEndTime(bay.next_queue_start_time, bay.next_queue_start_epoch_ms);
    }
    if (typeof bay.next_queue_start_epoch_ms === 'number' && bay.next_queue_start_epoch_ms > 0) {
      return TimeMaster.formatEndTime(null, bay.next_queue_start_epoch_ms);
    }
    const isTimeSlot =
      String(bay.booking_mode || '').toUpperCase() === 'TIME_SLOT' ||
      (Boolean(bay.facility_type) && String(bay.facility_type).toUpperCase() !== 'BAY');
    const gapMin = isTimeSlot
      ? 0
      : (typeof bay.inter_gap_min === 'number' && Number.isFinite(bay.inter_gap_min) && bay.inter_gap_min >= 0
          ? bay.inter_gap_min
          : INTER_RESERVATION_GAP_MIN);
    if (typeof bay.available_from_epoch_ms === 'number' && bay.available_from_epoch_ms > 0) {
      return TimeMaster.formatEndTime(null, bay.available_from_epoch_ms + gapMin * 60 * 1000);
    }
    const availFormatted = TimeMaster.formatAvailableFromTime(bay);
    if (availFormatted && availFormatted !== '종료') {
      const parsed = TimeMaster.parseSessionEnd(availFormatted, TimeMaster.getSyncedDate());
      if (parsed) {
        return TimeMaster.formatEndTime(null, parsed.getTime() + gapMin * 60 * 1000);
      }
    }
    return availFormatted;
  }

  /**
   * [SSOT] 타석이 실제로 빈 타석이 되는 예정 시각 (HH:mm) 포맷팅
   * - 백엔드 Smart Gap Merge 결과(available_from_time / available_from_epoch_ms) 최우선 적용
   * - 로컬 폴백 시 end_epoch_ms + waiting_res_total_min 계산
   */
  static formatAvailableFromTime(
    bay?: {
      available_from_time?: string | null;
      available_from_epoch_ms?: number | null;
      waiting_res_total_min?: number | null;
      end_time?: string | null;
      end_epoch_ms?: number | null;
    } | null
  ): string {
    if (!bay) return '종료';
    if (bay.available_from_time && String(bay.available_from_time).trim()) {
      return TimeMaster.formatEndTime(bay.available_from_time, bay.available_from_epoch_ms);
    }
    if (typeof bay.available_from_epoch_ms === 'number' && bay.available_from_epoch_ms > 0) {
      return TimeMaster.formatEndTime(null, bay.available_from_epoch_ms);
    }
    const waitingTotal = Number(bay.waiting_res_total_min) || 0;
    if (waitingTotal > 0) {
      if (typeof bay.end_epoch_ms === 'number' && bay.end_epoch_ms > 0) {
        return TimeMaster.formatEndTime(null, bay.end_epoch_ms + waitingTotal * 60 * 1000);
      }
      if (bay.end_time) {
        const parsed = TimeMaster.parseSessionEnd(bay.end_time, TimeMaster.getSyncedDate());
        if (parsed) {
          return TimeMaster.formatEndTime(null, parsed.getTime() + waitingTotal * 60 * 1000);
        }
      }
    }
    return TimeMaster.formatEndTime(bay);
  }

  /** 날짜 및 시각 포맷팅 (YYYY.MM.DD HH:mm:ss — KST 고정) */
  static formatKstDateTime(d: Date = new Date(), includeSeconds: boolean = true): string {
    const { year, month, day, hours, minutes, seconds } = TimeMaster.getKstParts(d);
    const ymd = `${year}.${month}.${day}`;
    if (!includeSeconds) {
      return `${ymd} ${hours}:${minutes}`;
    }
    return `${ymd} ${hours}:${minutes}:${seconds}`;
  }

  /**
   * [SSOT] 키오스크 고객 화면 전용 12시간제(오전/오후/새벽) 시각 파트 추출 (KST 고정)
   * - Why: 시니어 회원 가독성 개선과 24시간·심야 매장의 자정 혼선('오전 12:30' vs 정오 오해) 차단을 위해
   *   00:00~04:59는 '새벽'(00시대는 '새벽 0:mm'), 05:00~11:59는 '오전', 12:00~23:59는 '오후'로 표기한다.
   * - 내부 계산·API 전송용 24시간제 메서드(formatEndTime/getKstHhMm 등)는 원형을 보존한다.
   */
  static parseDisplayTimeParts(
    raw?: string | Date | null,
    lang: 'KO' | 'EN' = 'KO'
  ): KioskDisplayTimeParts | null {
    if (raw === null || raw === undefined) return null;

    let hourNum: number | null = null;
    let minNum: number | null = null;

    if (raw instanceof Date) {
      if (Number.isNaN(raw.getTime())) return null;
      const parts = TimeMaster.getKstParts(raw);
      hourNum = parseInt(parts.hours, 10);
      minNum = parseInt(parts.minutes, 10);
    } else {
      const trimmed = String(raw).trim();
      if (!trimmed) return null;

      // 1) ISO / 날짜+시각 포함 문자열만 날짜 파싱 (시간 없는 '2026-12-21'·'12-30'·'a-1' 오파싱 차단)
      if (/^\d{4}[-./]\d{2}[-./]\d{2}[T\s]+\d{1,2}:\d{2}/.test(trimmed)) {
        const normalized = trimmed.replace(/\./g, '-').replace(/\//g, '-');
        const parsed = TimeMaster.parseIsoAsKstDate(normalized);
        if (!Number.isNaN(parsed.getTime())) {
          const parts = TimeMaster.getKstParts(parsed);
          hourNum = parseInt(parts.hours, 10);
          minNum = parseInt(parts.minutes, 10);
        }
      }

      // 2) HH:mm / H:mm / HH:mm:ss / HHmm
      if (hourNum === null || minNum === null) {
        const colonMatch = trimmed.match(/^~?(\d{1,2}):(\d{2})(?::\d{2})?$/);
        if (colonMatch) {
          hourNum = parseInt(colonMatch[1], 10);
          minNum = parseInt(colonMatch[2], 10);
        } else {
          const compactMatch = trimmed.match(/^~?(\d{2})(\d{2})(?:\d{2})?$/);
          if (compactMatch) {
            hourNum = parseInt(compactMatch[1], 10);
            minNum = parseInt(compactMatch[2], 10);
          }
        }
      }
    }

    if (
      hourNum === null ||
      minNum === null ||
      Number.isNaN(hourNum) ||
      Number.isNaN(minNum) ||
      hourNum < 0 ||
      hourNum > 24 ||
      minNum < 0 ||
      minNum > 59 ||
      (hourNum === 24 && minNum > 0)
    ) {
      return null;
    }

    const normalizedHour = hourNum === 24 ? 0 : hourNum;
    const hours24 = String(normalizedHour).padStart(2, '0');
    const minutes = String(minNum).padStart(2, '0');

    if (lang === 'EN') {
      const period = normalizedHour < 12 ? 'AM' : 'PM';
      const hour12 = normalizedHour % 12 === 0 ? 12 : normalizedHour % 12;
      const digits = `${hour12}:${minutes}`;
      const periodTone: 'dawn' | 'am' | 'pm' =
        normalizedHour < 5 ? 'dawn' : normalizedHour < 12 ? 'am' : 'pm';
      return {
        period,
        digits,
        full: `${digits} ${period}`,
        hours24,
        minutes,
        periodTone,
      };
    }

    if (normalizedHour === 0) {
      return {
        period: '새벽',
        digits: `0:${minutes}`,
        full: `새벽 0:${minutes}`,
        hours24,
        minutes,
        periodTone: 'dawn',
      };
    }
    if (normalizedHour <= 4) {
      return {
        period: '새벽',
        digits: `${normalizedHour}:${minutes}`,
        full: `새벽 ${normalizedHour}:${minutes}`,
        hours24,
        minutes,
        periodTone: 'dawn',
      };
    }
    if (normalizedHour < 12) {
      return {
        period: '오전',
        digits: `${normalizedHour}:${minutes}`,
        full: `오전 ${normalizedHour}:${minutes}`,
        hours24,
        minutes,
        periodTone: 'am',
      };
    }
    if (normalizedHour === 12) {
      return {
        period: '오후',
        digits: `12:${minutes}`,
        full: `오후 12:${minutes}`,
        hours24,
        minutes,
        periodTone: 'pm',
      };
    }
    const pmHour = normalizedHour - 12;
    return {
      period: '오후',
      digits: `${pmHour}:${minutes}`,
      full: `오후 ${pmHour}:${minutes}`,
      hours24,
      minutes,
      periodTone: 'pm',
    };
  }

  /** 키오스크 고객 화면용 단일 시각 포맷팅 (예: '16:40' -> '오후 4:40', '00:30' -> '새벽 0:30') */
  static formatDisplayTime(
    raw?: string | Date | null,
    lang: 'KO' | 'EN' = 'KO',
    fallback?: string
  ): string {
    const parts = TimeMaster.parseDisplayTimeParts(raw, lang);
    if (parts) return parts.full;
    if (fallback !== undefined) return fallback;
    if (typeof raw === 'string') return raw.trim();
    return '';
  }

  /**
   * 키오스크 고객 화면용 시간대 구간 포맷팅
   * - 동일 시간대(예: 오후 4:40 ~ 오후 5:40)는 뒤쪽 시간대를 생략해 '오후 4:40 ~ 5:40'으로 압축
   * - 정오·자정 교차 시 양쪽 모두 표기(예: '오전 11:30 ~ 오후 12:30', '오후 11:30 ~ 새벽 0:30')
   */
  static formatDisplayTimeRange(
    startRaw?: string | Date | null,
    endRaw?: string | Date | null,
    lang: 'KO' | 'EN' = 'KO'
  ): KioskDisplayTimeRange {
    const startParts = TimeMaster.parseDisplayTimeParts(startRaw, lang);
    const endParts = TimeMaster.parseDisplayTimeParts(endRaw, lang);
    const fallbackEnd = lang === 'KO' ? '종료시' : 'Until Exit';

    const startText = startParts ? startParts.full : (typeof startRaw === 'string' ? startRaw.trim() : '');
    const endText = endParts
      ? endParts.full
      : (typeof endRaw === 'string' && endRaw.trim() ? endRaw.trim() : fallbackEnd);

    const samePeriod = Boolean(startParts && endParts && startParts.period === endParts.period);

    let rangeText: string;
    if (startParts && endParts) {
      if (samePeriod) {
        rangeText =
          lang === 'EN'
            ? `${startParts.digits} ~ ${endParts.digits} ${endParts.period}`
            : `${startParts.period} ${startParts.digits} ~ ${endParts.digits}`;
      } else {
        rangeText = `${startParts.full} ~ ${endParts.full}`;
      }
    } else if (startText) {
      rangeText = `${startText} ~ ${endText}`;
    } else {
      rangeText = endText;
    }

    return {
      startText,
      endText,
      rangeText,
      startParts,
      endParts,
      samePeriod,
    };
  }

  /** 매장 마감시각까지 남은 분(minute) 산출 (24시간 영업 무제한 보장, 심야 익일 마감 06:00~05:00 및 자정 00:00 마감 정밀 구분 — KST 고정) */
  static getMinutesUntilClose(
    storeCloseTime?: string | null,
    now: Date = TimeMaster.getSyncedDate(),
    options?: { is24h?: boolean; storeOpenTime?: string | null }
  ): number {
    const FULL_DAY_AVAILABLE_MINUTES = 1440;
    if (options?.is24h === true) {
      return FULL_DAY_AVAILABLE_MINUTES;
    }
    const digitsOnly = String(storeCloseTime || '24:00').replace(/[^0-9]/g, '');
    const rawClean = digitsOnly.length === 4 ? digitsOnly : '2400';
    const openDigits = options?.storeOpenTime
      ? String(options.storeOpenTime).replace(/[^0-9]/g, '')
      : '';
    // Why(M-17 & P4-3): evaluateStoreOperatingWindow와 1:1 정합 — is24h===false여도
    // 00:00~23:59/24:00/00:00 및 개점===마감 동일시각(예: 09:00~09:00)은 24시간 영업으로 판정한다.
    if (
      (openDigits === '0000' &&
        (rawClean === '2359' || rawClean === '2400' || rawClean === '0000')) ||
      (openDigits.length === 4 && openDigits === rawClean)
    ) {
      return FULL_DAY_AVAILABLE_MINUTES;
    }
    const cleanClose = rawClean === '0000' ? '2400' : rawClean;
    const parsedH = parseInt(cleanClose.slice(0, 2), 10);
    const parsedM = parseInt(cleanClose.slice(2, 4), 10);
    const isValidClose =
      !isNaN(parsedH) &&
      !isNaN(parsedM) &&
      parsedH >= 0 &&
      parsedH <= 24 &&
      parsedM >= 0 &&
      parsedM <= 59 &&
      !(parsedH === 24 && parsedM > 0);
    const closeH = isValidClose ? parsedH : 24;
    const closeM = isValidClose ? parsedM : 0;

    const MINUTES_PER_HOUR = 60;
    let openTotalMin: number | null = null;
    if (openDigits.length === 4) {
      const oh = parseInt(openDigits.slice(0, 2), 10);
      const om = parseInt(openDigits.slice(2, 4), 10);
      if (!isNaN(oh) && !isNaN(om) && oh >= 0 && oh <= 24 && om >= 0 && om <= 59 && !(oh === 24 && om > 0)) {
        openTotalMin = oh === 24 ? 0 : oh * MINUTES_PER_HOUR + om;
      }
    }
    const closeTotalMin = closeH * MINUTES_PER_HOUR + closeM;

    const { year, month, day, hours, minutes } = TimeMaster.getKstParts(now);
    const nowKstHour = parseInt(hours, 10);
    const nowKstTotalMin = nowKstHour * MINUTES_PER_HOUR + parseInt(minutes, 10);
    // Why(M-17): openTime이 주어진 심야 익일 마감 매장(예: 10:00 ~ 익일 07:00)은 closeH < 6 하드코딩 대신
    // openTotalMin > closeTotalMin 비교로 익일 마감을 정확히 판별한다.
    const isOvernightClose =
      closeH === 24 ||
      (openTotalMin !== null && closeTotalMin < openTotalMin) ||
      (openTotalMin === null && (closeH < 6 || (closeH === 6 && closeM === 0)));
    const isAfterOpenAnchor =
      openTotalMin !== null && closeTotalMin < openTotalMin
        ? nowKstTotalMin >= openTotalMin
        : nowKstHour >= 6;
    const hh = String(closeH === 24 ? 0 : closeH).padStart(2, '0');
    const mm = String(closeM).padStart(2, '0');
    let closeEpochMs = Date.parse(`${year}-${month}-${day}T${hh}:${mm}:00+09:00`);
    if (closeH === 24 || (isOvernightClose && isAfterOpenAnchor && closeEpochMs <= now.getTime())) {
      closeEpochMs += 24 * 3600 * 1000;
    }
    return Math.floor((closeEpochMs - now.getTime()) / 60000);
  }

  /**
   * 매장 당일 운영시간(open_time ~ close_time) 가용 구간 판정 (백엔드 BayFacade.preoccupy_bays & ReservationValidationService 1:1 정합)
   * - 24시간 영업(is24h 또는 00:00~23:59/24:00) 및 심야 익일 마감(예: 06:00~익일 05:00) 완벽 지원
   * - KST(UTC+9) 고정 산술로 비-KST OS 환경 오차 원천 차단
   */
  static evaluateStoreOperatingWindow(
    storeOpenTime?: string | null,
    storeCloseTime?: string | null,
    now: Date = TimeMaster.getSyncedDate(),
    options?: { is24h?: boolean }
  ): StoreOperatingWindowStatus {
    const { hours, minutes } = TimeMaster.getKstParts(now);
    const currentHhmm = `${hours}:${minutes}`;

    if (options?.is24h === true) {
      return {
        isOpen: true,
        phase: 'OPEN',
        currentHhmm,
        rangeLabel: '00:00 ~ 24:00',
      };
    }

    const parsedOpen = parseStoreHhmm(storeOpenTime);
    const parsedClose = parseStoreHhmm(storeCloseTime);
    if (!parsedOpen || !parsedClose) {
      return {
        isOpen: true,
        phase: 'OPEN',
        currentHhmm,
        rangeLabel: '00:00 ~ 24:00',
      };
    }

    const is24hPair =
      (parsedOpen.label === parsedClose.label &&
        (parsedClose.label === '24:00' || parsedClose.label === '00:00')) ||
      (parsedOpen.label === '00:00' &&
        (parsedClose.label === '23:59' ||
          parsedClose.label === '24:00' ||
          parsedClose.label === '00:00'));

    if (is24hPair) {
      return {
        isOpen: true,
        phase: 'OPEN',
        currentHhmm,
        rangeLabel: '00:00 ~ 24:00',
      };
    }

    const MINUTES_PER_HOUR = 60;
    const MINUTES_PER_DAY = 1440;
    const oMin = parsedOpen.hh === 24 ? 0 : parsedOpen.hh * MINUTES_PER_HOUR + parsedOpen.mm;
    const rawCloseMin = parsedClose.hh * MINUTES_PER_HOUR + parsedClose.mm;
    const cMin = rawCloseMin === 0 ? MINUTES_PER_DAY : rawCloseMin;
    const closeDisplay = cMin === MINUTES_PER_DAY ? '24:00' : parsedClose.label;
    const curMin = parseInt(hours, 10) * MINUTES_PER_HOUR + parseInt(minutes, 10);

    if (oMin === cMin) {
      return {
        isOpen: true,
        phase: 'OPEN',
        currentHhmm,
        rangeLabel: '00:00 ~ 24:00',
      };
    }

    if (oMin < cMin) {
      const rangeLabel = `${parsedOpen.label} ~ ${closeDisplay}`;
      if (curMin < oMin) {
        return { isOpen: false, phase: 'BEFORE_OPEN', currentHhmm, rangeLabel };
      }
      if (curMin >= cMin) {
        return { isOpen: false, phase: 'AFTER_CLOSE', currentHhmm, rangeLabel };
      }
      return { isOpen: true, phase: 'OPEN', currentHhmm, rangeLabel };
    }

    const rangeLabel = `${parsedOpen.label} ~ 익일 ${closeDisplay}`;
    if (curMin >= oMin || curMin < cMin) {
      return { isOpen: true, phase: 'OPEN', currentHhmm, rangeLabel };
    }
    return { isOpen: false, phase: 'OVERNIGHT_CLOSED', currentHhmm, rangeLabel };
  }

  /** 매장 운영시간 외 진입 차단 시 사용자 친화적 안내 모달 문구 생성 */
  static buildOperatingHoursBlockMessage(
    windowStatus: StoreOperatingWindowStatus,
    actionLabel: string,
    lang: 'KO' | 'EN' = 'KO'
  ): { title: string; message: string } {
    if (lang !== 'KO') {
      const enRange = windowStatus.rangeLabel.replace('익일 ', 'next day ');
      return {
        title: windowStatus.phase === 'AFTER_CLOSE' ? 'Store Closed for Today' : 'Outside Operating Hours',
        message: `Current time (${windowStatus.currentHhmm}) is outside store operating hours (${enRange}).`,
      };
    }

    const actionWithParticle = appendKoreanObjectParticle(actionLabel);
    if (windowStatus.phase === 'AFTER_CLOSE') {
      return {
        title: '매장 운영시간 종료 안내',
        message: `금일 매장 운영시간(${windowStatus.rangeLabel})이 종료되어 ${actionWithParticle} 진행할 수 없습니다.\n(현재 시각: ${windowStatus.currentHhmm})`,
      };
    }
    if (windowStatus.phase === 'BEFORE_OPEN') {
      return {
        title: '매장 운영시간 안내',
        message: `현재 시각(${windowStatus.currentHhmm})은 매장 오픈 전입니다.\n운영시간(${windowStatus.rangeLabel})에 ${actionWithParticle} 이용해 주세요.`,
      };
    }
    return {
      title: '매장 운영시간 안내',
      message: `현재 시각(${windowStatus.currentHhmm})은 매장 운영시간(${windowStatus.rangeLabel}) 외이므로 ${actionWithParticle} 진행할 수 없습니다.`,
    };
  }

  /**
   * [Boot-Race Guard] getStoreInfo() 완료 전 React 초기값('06:00'~'24:00', is24h=false) 오판 방지용
   * localStorage LM_STORE_INFO 스냅샷 내 실매장 운영시간/24h 정책 안전 해석
   */
  static resolveCachedStoreOperatingPolicy(
    rawStoreInfoJson: string | null | undefined
  ): CachedStoreOperatingPolicy | null {
    if (!rawStoreInfoJson || typeof rawStoreInfoJson !== 'string') {
      return null;
    }
    try {
      const parsed = JSON.parse(rawStoreInfoJson) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
      }
      let metaObj: Record<string, unknown> | null = null;
      if (typeof parsed.meta_data === 'string' && parsed.meta_data.trim()) {
        try {
          const decodedMeta = JSON.parse(parsed.meta_data);
          if (decodedMeta && typeof decodedMeta === 'object' && !Array.isArray(decodedMeta)) {
            metaObj = decodedMeta as Record<string, unknown>;
          }
        } catch {
          metaObj = null;
        }
      } else if (
        parsed.meta_data &&
        typeof parsed.meta_data === 'object' &&
        !Array.isArray(parsed.meta_data)
      ) {
        metaObj = parsed.meta_data as Record<string, unknown>;
      }
      const metaOp =
        metaObj?.operation && typeof metaObj.operation === 'object' && !Array.isArray(metaObj.operation)
          ? (metaObj.operation as Record<string, unknown>)
          : null;

      const is24h = Boolean(parsed.is_24h ?? metaOp?.is_24h);
      const isClosed = Boolean(parsed.is_closed);
      const closedReason =
        typeof parsed.closed_reason === 'string' && parsed.closed_reason.trim()
          ? parsed.closed_reason.trim()
          : null;
      const openTime =
        typeof parsed.open_time === 'string' && parsed.open_time.trim()
          ? parsed.open_time.trim()
          : null;
      const closeTime =
        typeof parsed.close_time === 'string' && parsed.close_time.trim()
          ? parsed.close_time.trim()
          : null;

      if (!is24h && !isClosed && !openTime && !closeTime) {
        return null;
      }
      return { openTime, closeTime, is24h, isClosed, closedReason };
    } catch {
      return null;
    }
  }

  /**
   * [SSOT] 타석 배정(즉시 배정 vs 대기 예약) 시각·이용시간·단축여부 프리뷰 산출
   * - 백엔드 AllocatorService.find_next_available_slot & kiosk.py (total_duration = effective_duration_min + prepare_min) 1:1 정합
   * - 본 단말기 선점 상태(PRE_OCCUPIED)는 빈 타석 즉시 배정(!isBayOccupied)으로 판정하여 오판 원천 차단
   */
  static buildBayAllocationPreview(options: BayAllocationPreviewOptions): BayAllocationPreviewResult {
    return buildBayAllocationPreview(options);
  }
}

export interface CachedStoreOperatingPolicy {
  openTime: string | null;
  closeTime: string | null;
  is24h: boolean;
  isClosed: boolean;
  closedReason: string | null;
}

export interface BayAllocationPreviewProbe extends BayStatusProbe {
  bay_no?: number | string | null;
  floor?: string | number | null;
  floor_no?: number | string | null;
  available_from_time?: string | null;
  available_from_epoch_ms?: number | null;
  inter_gap_min?: number | null;
  next_queue_start_time?: string | null;
  next_queue_start_epoch_ms?: number | null;
  total_wait_minutes?: number | null;
  waiting_res_total_min?: number | null;
  minutes_left?: number;
  end_time?: string | null;
  end_epoch_ms?: number | null;
  is_paused?: boolean;
  duration_min?: number | null;
  max_assignable_min?: number | null;
  next_limit_res_start_time?: string | null;
}

export interface KioskBreakTimeSlot {
  start: string;
  end: string;
}

const MINUTES_PER_HOUR = 60;
const MS_PER_HOUR = 3600000;
const MS_PER_DAY = 86400000;
const KIOSK_KST_OFFSET_MS = 9 * MS_PER_HOUR;

const parseKioskHhmmToMin = (raw?: string | null): number | null => {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const m = s.match(/^([01]\d|2[0-3]):?([0-5]\d)$/);
  if (!m) return null;
  return parseInt(m[1], 10) * MINUTES_PER_HOUR + parseInt(m[2], 10);
};

const formatKioskMinToHhmm = (totalMin: number): string => {
  const norm = ((totalMin % 1440) + 1440) % 1440;
  const hh = String(Math.floor(norm / 60)).padStart(2, '0');
  const mm = String(norm % 60).padStart(2, '0');
  return `${hh}:${mm}`;
};

/**
 * [P1-3 SSOT] Backend/POS와 동일한 break_times[] 정규화 규약:
 * - rawBreakTimes가 배열(빈 배열 [] 포함)로 명시 전달되면 레거시 break_start/break_end 폴백을 차단한다.
 * - rawBreakTimes가 미전달(undefined/null)일 때만 레거시 break_start/break_end 단일 구간으로 폴백한다.
 */
export const normalizeKioskBreakTimes = (
  rawBreakTimes: unknown,
  legacyBreakStart?: string | null,
  legacyBreakEnd?: string | null
): KioskBreakTimeSlot[] => {
  const source: Array<{ start?: string | null; end?: string | null }> = [];
  if (Array.isArray(rawBreakTimes)) {
    for (const item of rawBreakTimes) {
      if (item && typeof item === 'object') {
        const rec = item as { start?: unknown; end?: unknown };
        source.push({
          start: typeof rec.start === 'string' ? rec.start : null,
          end: typeof rec.end === 'string' ? rec.end : null,
        });
      }
    }
  } else if (legacyBreakStart && legacyBreakEnd) {
    source.push({ start: legacyBreakStart, end: legacyBreakEnd });
  }

  const parsed: Array<{ stMin: number; edMin: number; slot: KioskBreakTimeSlot }> = [];
  for (const item of source) {
    const stMin = parseKioskHhmmToMin(item.start);
    const edMin = parseKioskHhmmToMin(item.end);
    if (stMin === null || edMin === null || stMin === edMin) continue;
    parsed.push({
      stMin,
      edMin,
      slot: { start: formatKioskMinToHhmm(stMin), end: formatKioskMinToHhmm(edMin) },
    });
  }
  const sortedParsed = [...parsed].sort((a, b) => a.stMin - b.stMin || a.edMin - b.edMin);
  return sortedParsed.map((p) => p.slot);
};

const expandKioskBreakWindowEpochs = (
  anchorEpochMs: number,
  breakTimes?: KioskBreakTimeSlot[] | null
): Array<[number, number]> => {
  if (!Array.isArray(breakTimes) || breakTimes.length === 0) return [];
  const pairs: Array<[number, number]> = [];
  for (const slot of breakTimes) {
    if (!slot) continue;
    const stMin = parseKioskHhmmToMin(slot.start);
    const edMin = parseKioskHhmmToMin(slot.end);
    if (stMin === null || edMin === null || stMin === edMin) continue;
    pairs.push([stMin, edMin]);
  }
  if (!pairs.length) return [];

  const kstDate = new Date(anchorEpochMs + KIOSK_KST_OFFSET_MS);
  const baseDayUtcMs =
    Date.UTC(kstDate.getUTCFullYear(), kstDate.getUTCMonth(), kstDate.getUTCDate(), 0, 0, 0, 0) -
    KIOSK_KST_OFFSET_MS;

  const raw: Array<[number, number]> = [];
  for (const dayOffset of [-1, 0, 1]) {
    const dayStartMs = baseDayUtcMs + dayOffset * MS_PER_DAY;
    for (const [stMin, edMin] of pairs) {
      const wSt = dayStartMs + stMin * 60 * 1000;
      const wEd = dayStartMs + (edMin > stMin ? edMin : edMin + 1440) * 60 * 1000;
      raw.push([wSt, wEd]);
    }
  }
  const sortedRaw = [...raw].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [wSt, wEd] of sortedRaw) {
    if (merged.length > 0 && wSt <= merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], wEd);
    } else {
      merged.push([wSt, wEd]);
    }
  }
  return merged;
};

/**
 * [P1-3 SSOT] 구간 [startEpochMs, boundEpochMs) 내부에서 실제 겹치는 모든 정기 볼회수 시간의 총합(분, 올림 보정)을 반환합니다.
 */
export const calcKioskBreakOverlapMinutes = (
  startEpochMs: number,
  boundEpochMs: number,
  breakTimes?: KioskBreakTimeSlot[] | null
): number => {
  if (!Number.isFinite(startEpochMs) || !Number.isFinite(boundEpochMs) || boundEpochMs <= startEpochMs) {
    return 0;
  }
  const windows = expandKioskBreakWindowEpochs(startEpochMs, breakTimes);
  if (!windows.length) return 0;
  let overlapMs = 0;
  for (const [wSt, wEd] of windows) {
    if (wEd <= startEpochMs) continue;
    if (wSt >= boundEpochMs) break;
    const ovSt = Math.max(startEpochMs, wSt);
    const ovEd = Math.min(boundEpochMs, wEd);
    if (ovEd > ovSt) {
      overlapMs += ovEd - ovSt;
    }
  }
  return overlapMs > 0 ? Math.ceil(overlapMs / 60000) : 0;
};

/**
 * [P1-3 SSOT] 다회차 정기 볼회수 연쇄 자동 연장을 반영한 종료 에포크(ms)와 총 볼회수 연장(분)을 산출합니다.
 */
export const calcKioskMultiBreakAdjustedEndEpochMs = (
  playStartEpochMs: number,
  durationMin: number,
  breakTimes?: KioskBreakTimeSlot[] | null
): { endEpochMs: number; breakExtensionMin: number } => {
  const safeDur = Math.max(1, Math.floor(durationMin));
  const baseEndMs = playStartEpochMs + safeDur * 60 * 1000;
  let endMs = baseEndMs;
  if (Array.isArray(breakTimes) && breakTimes.length > 0) {
    const windows = expandKioskBreakWindowEpochs(playStartEpochMs, breakTimes);
    for (const [wSt, wEd] of windows) {
      if (wEd <= playStartEpochMs) continue;
      if (wSt >= endMs) break;
      if (wSt <= playStartEpochMs && playStartEpochMs < wEd) {
        endMs += wEd - playStartEpochMs;
      } else {
        endMs += wEd - wSt;
      }
    }
  }
  const breakExtensionMin = Math.max(0, Math.round((endMs - baseEndMs) / 60000));
  return { endEpochMs: endMs, breakExtensionMin };
};

export interface BayAllocationPreviewOptions {
  bay?: BayAllocationPreviewProbe | null;
  bays?: BayAllocationPreviewProbe[];
  bayNoFallback?: number | null;
  bayNos?: number[];
  durationMin?: number | null;
  prepareMin?: number | null;
  storeCloseTime?: string | null;
  storeOpenTime?: string | null;
  isStore24h?: boolean;
  storeBreakTimes?: KioskBreakTimeSlot[] | null;
  lang?: 'KO' | 'EN';
  now?: Date;
}

export interface BayAllocationPreviewResult {
  hasTargetBay: boolean;
  isGroupMode: boolean;
  isWaitlist: boolean;
  modeCode: 'INSTANT' | 'WAITLIST';
  modeBadgeText: string;
  modeActionLabel: string;
  modeSubText: string;
  waitMinutes: number;
  floorLabel: string | null;
  bayDisplayLabel: string;
  bayWithFloorLabel: string;
  startHhmm: string;
  endHhmm: string | null;
  startDisplay: string;
  endDisplay: string | null;
  timeRangeLabel: string;
  requestedDurationMin: number | null;
  effectiveDurationMin: number | null;
  prepareMin: number;
  isTruncated: boolean;
  truncateReason: 'NEXT_RESERVATION' | 'STORE_CLOSE' | null;
  nextLimitResStartTime: string | null;
}

export const formatBayFloorLabel = (
  bay?: { floor?: string | number | null; floor_no?: number | string | null } | null
): string | null => {
  if (!bay) return null;
  const raw = bay.floor ?? bay.floor_no;
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (/^-?\d+$/.test(trimmed)) {
    const num = parseInt(trimmed, 10);
    if (num === 0) return null;
    return num < 0 ? `B${Math.abs(num)}` : `${num}F`;
  }
  return trimmed.toUpperCase();
};

export const buildBayAllocationPreview = (
  options: BayAllocationPreviewOptions
): BayAllocationPreviewResult => {
  const refNow = options.now ?? TimeMaster.getSyncedDate();
  const refNowMs = refNow.getTime();
  const safePrepareMin =
    typeof options.prepareMin === 'number' && Number.isFinite(options.prepareMin) && options.prepareMin >= 0
      ? Math.floor(options.prepareMin)
      : 3;

  const groupBayNos = Array.isArray(options.bayNos)
    ? options.bayNos.filter((n) => typeof n === 'number' && Number.isFinite(n))
    : [];
  const isGroupMode = groupBayNos.length > 1;

  const resolvedBay =
    options.bay ??
    (options.bays && options.bayNoFallback != null
      ? options.bays.find((b) => Number(b.bay_no) === Number(options.bayNoFallback)) ?? null
      : null) ??
    (options.bays && groupBayNos.length > 0
      ? options.bays.find((b) => Number(b.bay_no) === Number(groupBayNos[0])) ?? null
      : null);

  const rawBayNoCandidate =
    resolvedBay?.bay_no !== undefined && resolvedBay?.bay_no !== null
      ? resolvedBay.bay_no
      : options.bayNoFallback ?? (groupBayNos.length > 0 ? groupBayNos[0] : null);
  const parsedNumericBayNo =
    rawBayNoCandidate !== null && String(rawBayNoCandidate).trim() !== ''
      ? Number(rawBayNoCandidate)
      : Number.NaN;
  const resolvedBayNo = Number.isFinite(parsedNumericBayNo) ? parsedNumericBayNo : null;
  const nonNumericBayLabel =
    resolvedBayNo === null && rawBayNoCandidate !== null && String(rawBayNoCandidate).trim() !== ''
      ? String(rawBayNoCandidate).trim()
      : null;

  const hasTargetBay = resolvedBayNo !== null || nonNumericBayLabel !== null || groupBayNos.length > 0;
  const floorLabel = formatBayFloorLabel(resolvedBay);

  const formatSingleBayNo = (n: number | string) => `${String(n).padStart(2, '0')}번 타석`;
  const bayDisplayLabel = isGroupMode
    ? `${groupBayNos.join('·')}번 타석 (${groupBayNos.length}석)`
    : resolvedBayNo !== null
      ? formatSingleBayNo(resolvedBayNo)
      : nonNumericBayLabel !== null
        ? (nonNumericBayLabel.endsWith('타석') ? nonNumericBayLabel : `${nonNumericBayLabel} 타석`)
        : '선택 타석';
  const bayWithFloorLabel = floorLabel ? `${floorLabel} · ${bayDisplayLabel}` : bayDisplayLabel;

  // 대기 예약(연쇄 배정) 여부 판별: PRE_OCCUPIED(본 단말기 선점 빈 타석)는 즉시 배정으로 유지
  let isWaitlist = false;
  let waitMinutes = 0;

  const resolveOccupiedBayStartEpochMs = (
    targetBay: BayAllocationPreviewProbe | null | undefined,
    fallbackWaitMin: number
  ): number => {
    const isTimeSlotTarget =
      Boolean((targetBay as { booking_mode?: string | null } | null | undefined)?.booking_mode) &&
      String((targetBay as { booking_mode?: string | null }).booking_mode).toUpperCase() === 'TIME_SLOT';
    const isNonBay =
      Boolean((targetBay as { facility_type?: string | null } | null | undefined)?.facility_type) &&
      String((targetBay as { facility_type?: string | null }).facility_type).toUpperCase() !== 'BAY';
    const fallbackGapMin =
      isTimeSlotTarget || isNonBay
        ? 0
        : (typeof targetBay?.inter_gap_min === 'number' && Number.isFinite(targetBay.inter_gap_min) && targetBay.inter_gap_min >= 0
            ? targetBay.inter_gap_min
            : INTER_RESERVATION_GAP_MIN);

    if (!targetBay) {
      return refNowMs + (fallbackWaitMin + fallbackGapMin) * 60 * 1000;
    }
    if (
      !targetBay.is_paused &&
      typeof targetBay.next_queue_start_epoch_ms === 'number' &&
      targetBay.next_queue_start_epoch_ms > 0
    ) {
      return Math.max(refNowMs, targetBay.next_queue_start_epoch_ms);
    }
    if (
      !targetBay.is_paused &&
      typeof targetBay.available_from_epoch_ms === 'number' &&
      targetBay.available_from_epoch_ms > 0
    ) {
      return Math.max(refNowMs, targetBay.available_from_epoch_ms + fallbackGapMin * 60 * 1000);
    }
    const queueStartStr = TimeMaster.formatNextQueueStartTime(targetBay);
    const parsedQueueStart =
      queueStartStr && queueStartStr !== '종료'
        ? TimeMaster.parseSessionEnd(queueStartStr, refNow)
        : null;
    if (parsedQueueStart && !Number.isNaN(parsedQueueStart.getTime())) {
      return Math.max(refNowMs, parsedQueueStart.getTime());
    }
    return refNowMs + (fallbackWaitMin + fallbackGapMin) * 60 * 1000;
  };

  let startEpochMs = refNowMs;
  if (isGroupMode && options.bays && options.bays.length > 0) {
    let maxGroupStartMs = refNowMs;
    for (const bNo of groupBayNos) {
      const bObj = options.bays.find((b) => Number(b.bay_no) === Number(bNo));
      if (isBayOccupied(bObj)) {
        isWaitlist = true;
        const bWaitMin = Math.max(1, TimeMaster.getTotalWaitMinutes(bObj, refNow));
        waitMinutes = Math.max(waitMinutes, bWaitMin);
        maxGroupStartMs = Math.max(maxGroupStartMs, resolveOccupiedBayStartEpochMs(bObj, bWaitMin));
      }
    }
    if (isWaitlist) {
      startEpochMs = maxGroupStartMs;
    }
  } else if (isBayOccupied(resolvedBay)) {
    isWaitlist = true;
    waitMinutes = Math.max(1, TimeMaster.getTotalWaitMinutes(resolvedBay, refNow));
    startEpochMs = resolveOccupiedBayStartEpochMs(resolvedBay, waitMinutes);
  }

  const startParts = TimeMaster.getKstParts(new Date(startEpochMs));
  const startHhmm = `${startParts.hours}:${startParts.minutes}`;

  // 이용 시간 및 단축(다음 예약 / 영업 마감) 산출
  const hasDuration =
    typeof options.durationMin === 'number' && Number.isFinite(options.durationMin) && options.durationMin > 0;
  const requestedDurationMin = hasDuration ? Math.floor(options.durationMin as number) : null;
  let effectiveDurationMin = requestedDurationMin;
  let isTruncated = false;
  let truncateReason: 'NEXT_RESERVATION' | 'STORE_CLOSE' | null = null;

  // Why(M-17): max_assignable_min === 0 또는 마감 임박도 0분 단축으로 반영하며,
  // 동반자 그룹 다중타석(isGroupMode)에서는 1번 타석만이 아니라 선택된 전 타석 중 가장 짧은 가용시간(min)을 적용한다.
  let bayMaxMin: number | null = null;
  let nextLimitResStartTime: string | null = null;
  const candidateBaysForLimit: BayAllocationPreviewProbe[] =
    isGroupMode && options.bays && options.bays.length > 0
      ? groupBayNos
          .map((bNo) => options.bays!.find((b) => Number(b.bay_no) === Number(bNo)))
          .filter((b): b is BayAllocationPreviewProbe => Boolean(b))
      : resolvedBay
        ? [resolvedBay]
        : [];
  for (const candBay of candidateBaysForLimit) {
    if (
      typeof candBay.max_assignable_min === 'number' &&
      Number.isFinite(candBay.max_assignable_min) &&
      candBay.max_assignable_min >= 0
    ) {
      const candMin = Math.floor(candBay.max_assignable_min);
      if (bayMaxMin === null || candMin < bayMaxMin) {
        bayMaxMin = candMin;
        nextLimitResStartTime = candBay.next_limit_res_start_time
          ? String(candBay.next_limit_res_start_time)
          : null;
      }
    }
  }

  const isTargetTimeSlotOrNonBay = Boolean(
    resolvedBay && (
      ['TIME_SLOT', 'WALK_IN_TICKET'].includes(
        String((resolvedBay as { booking_mode?: string | null }).booking_mode || '').toUpperCase()
      ) ||
      (
        Boolean((resolvedBay as { facility_type?: string | null }).facility_type) &&
        String((resolvedBay as { facility_type?: string | null }).facility_type).toUpperCase() !== 'BAY'
      )
    )
  );
  const activeBreakTimes =
    !isTargetTimeSlotOrNonBay && Array.isArray(options.storeBreakTimes) ? options.storeBreakTimes : [];

  if (effectiveDurationMin !== null) {
    if (bayMaxMin !== null && bayMaxMin < effectiveDurationMin) {
      effectiveDurationMin = bayMaxMin;
      isTruncated = true;
      truncateReason = 'NEXT_RESERVATION';
    }
    if (options.storeCloseTime && options.isStore24h !== true) {
      const minsUntilClose = TimeMaster.getMinutesUntilClose(
        options.storeCloseTime,
        new Date(startEpochMs),
        { is24h: options.isStore24h, storeOpenTime: options.storeOpenTime }
      );
      const closeBoundEpochMs = startEpochMs + minsUntilClose * 60 * 1000;
      const playStartEpochMs = startEpochMs + safePrepareMin * 60 * 1000;
      const breakOverlapMin =
        activeBreakTimes.length > 0 && closeBoundEpochMs > playStartEpochMs
          ? calcKioskBreakOverlapMinutes(playStartEpochMs, closeBoundEpochMs, activeBreakTimes)
          : 0;
      const closeAvailMin = Math.max(0, minsUntilClose - safePrepareMin - breakOverlapMin);
      if (closeAvailMin >= 0 && closeAvailMin < effectiveDurationMin) {
        effectiveDurationMin = closeAvailMin;
        isTruncated = true;
        truncateReason = 'STORE_CLOSE';
      }
    }
  }

  let endHhmm: string | null = null;
  if (effectiveDurationMin !== null && effectiveDurationMin > 0) {
    const playStartEpochMs = startEpochMs + safePrepareMin * 60 * 1000;
    const { endEpochMs } = calcKioskMultiBreakAdjustedEndEpochMs(
      playStartEpochMs,
      effectiveDurationMin,
      activeBreakTimes
    );
    const endParts = TimeMaster.getKstParts(new Date(endEpochMs));
    endHhmm = `${endParts.hours}:${endParts.minutes}`;
  }

  const lang = options.lang ?? 'KO';
  const startDisplay = TimeMaster.formatDisplayTime(startHhmm, lang, startHhmm);
  const endDisplay = endHhmm ? TimeMaster.formatDisplayTime(endHhmm, lang, endHhmm) : null;

  const timeRangeLabel = endHhmm
    ? TimeMaster.formatDisplayTimeRange(startHhmm, endHhmm, lang).rangeText
    : isWaitlist
      ? (lang === 'EN' ? `Starts at ${startDisplay}` : `${startDisplay} 시작 예정`)
      : (lang === 'EN' ? `Starts immediately (${startDisplay}~)` : `지금 즉시 시작 (${startDisplay}~)`);

  const modeBadgeText = isWaitlist
    ? `⏳ 대기 예약 · 약 ${waitMinutes}분 대기`
    : '⚡ 즉시 배정 · 바로 입장';
  const modeActionLabel = isWaitlist ? '대기 예약' : '즉시 배정';
  const modeSubText = isWaitlist ? '앞 타임 종료 후 자동 시작' : '';

  return {
    hasTargetBay,
    isGroupMode,
    isWaitlist,
    modeCode: isWaitlist ? 'WAITLIST' : 'INSTANT',
    modeBadgeText,
    modeActionLabel,
    modeSubText,
    waitMinutes,
    floorLabel,
    bayDisplayLabel,
    bayWithFloorLabel,
    startHhmm,
    endHhmm,
    startDisplay,
    endDisplay,
    timeRangeLabel,
    requestedDurationMin,
    effectiveDurationMin,
    prepareMin: safePrepareMin,
    isTruncated,
    truncateReason,
    nextLimitResStartTime,
  };
};

export interface StoreOperatingWindowStatus {
  isOpen: boolean;
  phase: 'OPEN' | 'BEFORE_OPEN' | 'AFTER_CLOSE' | 'OVERNIGHT_CLOSED';
  currentHhmm: string;
  rangeLabel: string;
}

const parseStoreHhmm = (
  raw?: string | null
): { hh: number; mm: number; label: string } | null => {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  let hh = NaN;
  let mm = NaN;
  const colonMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (colonMatch) {
    hh = parseInt(colonMatch[1], 10);
    mm = parseInt(colonMatch[2], 10);
  } else if (/^\d{4}$/.test(trimmed)) {
    hh = parseInt(trimmed.slice(0, 2), 10);
    mm = parseInt(trimmed.slice(2, 4), 10);
  } else {
    return null;
  }

  if (
    Number.isNaN(hh) ||
    Number.isNaN(mm) ||
    hh < 0 ||
    hh > 24 ||
    mm < 0 ||
    mm > 59 ||
    (hh === 24 && mm > 0)
  ) {
    return null;
  }
  return {
    hh,
    mm,
    label: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
  };
};

const appendKoreanObjectParticle = (word: string): string => {
  const trimmed = word.trim();
  if (!trimmed) return word;
  const lastCode = trimmed.charCodeAt(trimmed.length - 1);
  if (lastCode >= 0xac00 && lastCode <= 0xd7a3) {
    const hasBatchim = (lastCode - 0xac00) % 28 !== 0;
    return `${trimmed}${hasBatchim ? '을' : '를'}`;
  }
  return `${trimmed}을(를)`;
};

export interface BayStatusProbe {
  status?: string | null;
  status_info?: { code?: string | null } | null;
  is_active?: boolean | null;
}

const resolveProbeStatus = (bay?: BayStatusProbe | null): string => {
  if (!bay) return '';
  const infoCode = typeof bay.status_info?.code === 'string' ? bay.status_info.code.trim().toUpperCase() : '';
  if (infoCode && infoCode !== 'UNKNOWN') return infoCode;
  return String(bay.status || '').trim().toUpperCase();
};

export const isBayAvailable = (bay?: BayStatusProbe | null): boolean => {
  if (!bay || bay.is_active === false) return false;
  const st = resolveProbeStatus(bay);
  return st === 'AVAILABLE' || st === 'OPEN';
};

export const isBayOccupied = (bay?: BayStatusProbe | null): boolean =>
  Boolean(bay && ['OCCUPIED', 'USE', 'IN_USE', 'PREPARE'].includes(resolveProbeStatus(bay)));

export const isBayBlocked = (bay?: BayStatusProbe | null): boolean =>
  Boolean(
    !bay ||
      bay.is_active === false ||
      [
        'UNDER_MAINTENANCE',
        'MAINTENANCE',
        'REPAIR',
        'ERROR',
        'DISABLED',
        'OFFLINE',
        'FAULT',
        'OUT_OF_SERVICE',
        'HOLD',
        'BUFFER',
      ].includes(resolveProbeStatus(bay))
  );

