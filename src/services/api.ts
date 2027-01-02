/**
 * ⛳ LocalMaster Kiosk API Client & Hybrid Edge DB Engine
 * 
 * - 실제 백엔드 API 서버와 연동하여 실시간 통신을 처리합니다.
 * - 서버가 다운되거나 오프라인 상태일 때, LocalStorage 기반의 "Edge DB 엔진"이 
 *   자동으로 개입하여 무중단 영업(결제, 타석 선점, 배정)을 보장합니다.
 */

import {
  TimeMaster,
  normalizeKioskBreakTimes,
  type KioskBreakTimeSlot,
} from '../utils/timeMaster';
import type { KioskTodaySelfServiceSummary } from '../utils/selfServiceWindow';
import {
  parseNullableFloorNumber,
  normalizeFloorZoneToken,
  extractBayNumberOrderFromMeta,
  normalizeBayNumberOrder,
  type BayNumberOrder,
} from '../utils/floorUtils';
import {
  isKioskChannelProduct,
  isKioskTargetGroupExclusiveProduct,
} from '../utils/kioskPurchaseEligibility';
import { maskDisplayName, maskHp } from '../utils/masking';
import { normalizeApprovalDtToIso } from './van/adapters/BaseVanAdapter';
import type { CardApprovalResult } from './van/van_types';
import {
  getKioskSettings,
  saveKioskSettings,
  normalizeApiUrl,
  hydrateKioskDeviceSettingsFromServer,
  bootstrapLocalKioskSettings,
} from '../stores/kioskSettings';
import {
  recordKioskBlackBox,
  getFormattedKioskBlackBoxText,
  type KioskBlackBoxCategory,
} from '../utils/kioskBlackBox';
import {
  buildAttemptIdempotencyKey,
  fetchWithPaymentRetry,
  PaymentOutboxManager,
  PAYMENT_RESILIENCE_CONFIG,
  getDlqRetryDelaysMs,
} from './paymentResilience';

const MAX_LOCAL_SALES_CACHE = 200;

function safeReadLocalJsonArray<T = unknown>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch (err) {
    console.warn(`[Kiosk LocalCache] Failed to read ${key}:`, err);
    return [];
  }
}

function safeWriteLocalJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[Kiosk LocalCache] Failed to write ${key}:`, err);
  }
}

/**
 * [M-07] FastAPI 422 Pydantic 배열 detail([{ loc, msg }]) 및 문자열/객체 detail을 안전하게 추출
 */
export function extractFastApiErrorMessage(errData: unknown, fallback: string): string {
  if (!errData || typeof errData !== 'object') return fallback;
  const obj = errData as { detail?: unknown; message?: unknown };
  if (typeof obj.detail === 'string' && obj.detail.trim()) {
    return obj.detail;
  }
  if (Array.isArray(obj.detail) && obj.detail.length > 0) {
    const msgs = obj.detail
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (entry && typeof entry === 'object') {
          const item = entry as { msg?: unknown; message?: unknown };
          return String(item.msg || item.message || '').trim();
        }
        return '';
      })
      .filter(Boolean);
    if (msgs.length > 0) {
      return msgs.join(' / ');
    }
  }
  if (obj.detail && typeof obj.detail === 'object') {
    const detailObj = obj.detail as { message?: unknown };
    if (typeof detailObj.message === 'string' && detailObj.message.trim()) {
      return detailObj.message;
    }
  }
  if (typeof obj.message === 'string' && obj.message.trim()) {
    return obj.message;
  }
  return fallback;
}

export interface KioskStaffCallAvailability {
  enabled: boolean;
  call_mode: string;
  cooldown_sec: number;
  staff_call_button_override: 'INHERIT' | 'FORCE_HIDE';
  effective_visible: boolean;
  reasons: Array<{ code: string; label: string }>;
}

export interface KioskStaffCallTriggerResponse {
  ok: boolean;
  call_request_id: string;
  call_mode: string;
  will_dial_phone: boolean;
  escalate_delay_sec: number;
  cooldown_sec: number;
  message: string;
}

const _safeReadStorage = (key: string): string | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
};

const _safeWriteStorage = (key: string, value: string): boolean => {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

const _safeRemoveStorage = (key: string): void => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore storage sandbox errors
  }
};

// 기본 백엔드 주소 및 가맹점 코드 (동적 헬퍼 폴백용)
const BASE_URL = normalizeApiUrl(import.meta.env.VITE_BASE_URL);
export const STORE_CODE =
  getKioskSettings().storeCode ||
  (typeof window !== 'undefined' ? _safeReadStorage('LM_STORE_CD') : null) ||
  import.meta.env.VITE_STORE_CODE ||
  'H01-SE-001';

// WebSocket 베이스 URL (BASE_URL에서 동적 생성 — localhost 하드코딩 제거)
const _baseHost = BASE_URL.replace(/\/api$/, '').replace(/^http:\/\//, 'ws://').replace(/^https:\/\//, 'wss://');
export const WS_BASE_URL = _baseHost;

export interface MemberAsset {
  id?: number | string;
  member_item_id: string;
  item_name: string;
  prod_nm?: string;
  rem_count?: number;
  remain_cnt?: number;
  total_count?: number;
  remain_min?: number;
  start_date?: string;
  start_dt?: string;
  expiry_date?: string;
  end_date?: string;
  end_dt?: string;
  days?: number;
  remain_days?: number;
  duration_min?: number;
  available_days_label?: string;
  available_time_label?: string;
  daily_limit_count?: number;
  logic_type?: string;
  pass_type?: string;
  status_cd?: string;
  status?: string;
  allowed_categories?: string[];
  allowed_floors?: number[];
  is_assignable?: boolean;
  unassignable_reason?: string;
  is_couple_shared?: boolean;
  is_co_member_view?: boolean;
  owner_member_name?: string | null;
  co_member_name?: string | null;
}

export interface KioskCompanionItem {
  member_no?: string;
  guest_nm?: string;
  hp_no: string;
  is_member: boolean;
  use_ticket_id?: string;
}

export interface Member {
  member_no: string;
  member_name: string;
  masked_name?: string;
  hp: string;
  email: string;
  member_grade: string;
  group_id?: number | string | null;
  group_nm?: string | null;
  group_prefer_exclusive_products?: boolean;
  status_cd: string;
  gender?: string;
  recent_product_nm?: string | null;
  item_name?: string | null;
  expiry_date?: string | null;
  remain_days?: number;
  locker_no?: number | null;
  locker_expiry_date?: string | null;
  locker_info?: {
    locker_id?: number;
    locker_no?: number | string;
    display_no?: number | string;
    group_id?: string;
    zone_name?: string | null;
    end_dt?: string | null;
    expiry_date?: string | null;
    status?: string;
    overdue_days?: number;
    overdue_fee?: number;
    is_overdue?: boolean;
    is_grace_exceeded?: boolean;
    overdue_lockers?: Array<{
      locker_id?: number;
      locker_no?: number | string;
      group_id?: string;
      zone_name?: string | null;
      end_dt?: string | null;
      overdue_days?: number;
      overdue_fee?: number;
      is_grace_exceeded?: boolean;
    }>;
    [key: string]: unknown;
  } | null;
  assets?: MemberAsset[];
  has_active_practice_pass?: boolean;
  face_registered?: boolean;
  face_enroll_pending?: boolean;
  face_vector_id?: string | null;
  face_enroll_warning?: string;
  store_cd?: string;
  total_point?: number;
  discount_rate?: number;
  point_rate?: number;
  grade_cd?: string;
  use_yn?: string;
  deleted_at?: number | string | null;
  auth_channel?: 'QR' | 'FACE' | 'SMART_TAG' | 'PHONE_KEYPAD' | 'BLE' | 'NFC' | string | null;
  qr_restricted_period_count?: number;
  /** 클라이언트 전용 힌트: 2.5초 Lookback 과거 안면 이벤트로 매칭된 경우 본인확인 2차 팝업 Fail-Closed 강제 */
  face_matched_via_lookback?: boolean;
}

export function isPeriodMembershipAsset(asset: MemberAsset): boolean {
  const lu = String(asset.logic_type || asset.pass_type || '').trim().toUpperCase();
  if (lu === 'COUNT' || lu === 'COUPON' || lu === 'TICKET' || lu === 'TIME') {
    return false;
  }
  if (lu === 'PERIOD' || lu === 'MEMBERSHIP') {
    return true;
  }
  const totalCnt = Number(asset.total_count ?? 0);
  const remCnt = Number(asset.rem_count ?? asset.remain_cnt ?? 0);
  if (totalCnt > 0 || remCnt > 0) {
    return false;
  }
  return true;
}

export function applyQrCouponOnlyMemberFilter(
  member: Member,
  authChannelOrMode: boolean | string = true,
  maybeQrCouponOnlyMode?: boolean
): Member {
  let effectiveChannel = 'QR';
  let qrCouponOnlyMode = true;
  if (typeof authChannelOrMode === 'string') {
    effectiveChannel = authChannelOrMode.trim().toUpperCase() || 'QR';
    if (effectiveChannel !== 'QR') {
      return {
        ...member,
        auth_channel: effectiveChannel,
      };
    }
    qrCouponOnlyMode = maybeQrCouponOnlyMode ?? true;
  } else if (typeof authChannelOrMode === 'boolean') {
    qrCouponOnlyMode = authChannelOrMode;
  }

  if (!qrCouponOnlyMode) {
    return {
      ...member,
      auth_channel: effectiveChannel,
    };
  }
  const origAssets = Array.isArray(member.assets) ? member.assets : [];
  let restrictedCount = Number(member.qr_restricted_period_count || 0);
  const couponAssets: MemberAsset[] = [];
  for (const a of origAssets) {
    if (isPeriodMembershipAsset(a)) {
      restrictedCount += 1;
    } else {
      couponAssets.push(a);
    }
  }
  return {
    ...member,
    assets: couponAssets,
    total_point: 0,
    discount_rate: 0,
    locker_info: null,
    locker_no: null,
    auth_channel: effectiveChannel,
    qr_restricted_period_count: restrictedCount,
  };
}

export interface KioskZone {
  zone_code: string;
  zone_name: string;
}

export interface Par3Slot {
  slot_id: string;
  time: string; // HH:MM
  course_nm: string;
  status: 'AVAILABLE' | 'RESERVED' | 'BLOCKED';
  current_party_size?: number;
}

export interface BayStatusInfo {
  code?: string;
  is_transferable?: boolean;
  [key: string]: unknown;
}

export interface Bay {
  bay_id: number;
  bay_no: number;
  floor_no: number;
  floor?: string; // 백엔드 실제 데이터 필드 (e.g. '1F', '2F')
  zone?: string | null;
  zone_name?: string | null;
  zone_code?: string; // 타석 소속 구역 (e.g. 'BAY', 'PAR3')
  zoneCode?: string;
  category_id?: string | number | null;
  type: 'RIGHT' | 'LEFT'; // 우타, 좌타
  status:
    | 'AVAILABLE'
    | 'PRE_OCCUPIED'
    | 'OCCUPIED'
    | 'PREPARE'
    | 'USE'
    | 'UNDER_MAINTENANCE'
    | 'MAINTENANCE'
    | 'REPAIR'
    | 'ERROR'
    | 'DISABLED'
    | 'OFFLINE'
    | 'FAULT'
    | 'OUT_OF_SERVICE'
    | 'HOLD'
    | 'BUFFER'
    | 'RESERVED'
    | string;
  is_active?: boolean;
  member_no?: string | null;
  current_member_no?: string | null;
  member_name?: string | null;
  current_user_name?: string | null;
  current_user_hp?: string | null;
  res_id?: string | null;
  start_time?: string | null;
  end_time?: string | null; // HHmm or ISO
  minutes_left?: number;
  duration_min?: number | null;
  elapsed_min?: number | null;
  prepare_remaining_sec?: number | null;
  server_epoch_ms?: number | null;
  start_epoch_ms?: number | null;
  end_epoch_ms?: number | null;
  prepare_expired_epoch_ms?: number | null;
  lock_terminal_id?: string | null;
  lock_expired_at?: string | null;
  status_info?: BayStatusInfo | null;
  facility_type?: string | null;
  booking_mode?: string | null;
  bay_name?: string;
  simulator_type?: string;
  handedness?: string;
  is_lesson_only?: boolean;
  screen_spec?: string;
  allow_companion?: boolean;
  max_occupancy?: number;
  config_json?: string;
  next_res_start_time?: string | null;
  next_res_end_time?: string | null;
  next_res_duration_min?: number | null;
  next_res_member_no?: string | null;
  next_res_name?: string | null;
  next_res_checkin_status?: string | null;
  is_paused?: boolean;
  is_global_paused?: boolean;
  pause_type?: string;
  waiting_count?: number;
  waiting_res_count?: number;
  waiting_res_total_min?: number;
  total_wait_minutes?: number;
  available_from_time?: string | null;
  available_from_epoch_ms?: number | null;
  inter_gap_min?: number;
  next_queue_start_time?: string | null;
  next_queue_start_epoch_ms?: number | null;
  max_assignable_min?: number | null;
  next_limit_res_start_time?: string | null;
  prepare_time_min?: number;
  has_hardware_control?: boolean;
  hardware_status?: string;
  has_error?: boolean | null;
  error_code?: string | number | null;
  error_msg?: string | null;
  error_short_label?: string | null;
  error_action_hint?: string | null;
  ball_box_detected?: boolean | null;
  ball_box_status?: string | null;
}

export interface Locker {
  locker_id?: number;
  locker_no: number | string;
  display_no?: number | string;
  group_id?: string;
  zone_name?: string | null;
  floor_no?: number;
  status: 'AVAILABLE' | 'OCCUPIED' | 'EXPIRED' | 'BROKEN' | string;
  member_no?: string | null;
  member_name?: string | null;
  start_dt?: string | null;
  end_dt?: string | null; // YYYY-MM-DD or YYYYMMDD
  overdue_days?: number;
  overdue_fee?: number;
  is_overdue?: boolean;
  is_grace_exceeded?: boolean;
}

export interface ProductRulesSpec {
  duration_min?: number;
  days?: number;
  total_count?: number;
  restricted_gender?: string;
  [key: string]: unknown;
}

export interface GroupAllocationItemResult {
  bay_no?: number;
  duration_min?: number;
  start_time?: string;
  startTime?: string;
  end_time?: string;
  endTime?: string;
  res_id?: string;
  hardware_success?: boolean;
  success?: boolean;
  message?: string;
  [key: string]: unknown;
}

export interface Product {
  prod_cd: string;
  prod_nm: string;
  standard_price: number;
  sale_price?: number;
  logic_type: 'MEMBERSHIP' | 'PERIOD' | 'COUNT' | 'DAILY' | 'LESSON' | 'RETAIL' | 'FACILITY' | 'RENTAL' | string;
  category?: string;
  duration_min?: number;
  durationMin?: number;
  time_min?: number;
  days?: number;
  total_count?: number;
  res_id?: string;
  vat_yn?: string;
  tax_rate?: number;
  business_unit_type?: string;
  business_merchant_id?: string;
  pro_id?: string | number;
  target_gender?: string | null;
  is_target_group_exclusive?: boolean;
  target_group_ids?: number[];
  target_group_names?: string[];
  repurchase_cooldown_min?: number | null;
  repurchase_cooldown_active?: boolean;
  repurchase_cooldown_until?: string | null;
  repurchase_cooldown_until_label?: string | null;
  repurchase_cooldown_remaining_min?: number | null;
  repurchase_cooldown_reason?: string | null;
  access_rules?: ProductRulesSpec | null;
  rules_detail?: ProductRulesSpec | null;
  badge?: string | null;
  display_nm?: string | null;
  schedule_notice?: string | null;
  bundle_summary?: string[] | null;
  bundle_items?: Array<{
    child_prod_cd: string;
    prod_nm?: string | null;
    logic_type?: string | null;
    quantity: number;
    child_period_days?: number | null;
    child_duration_min?: number | null;
    child_access_rules?: ProductRulesSpec | Record<string, unknown> | null;
  }> | null;
  linked_member_price?: number | null;
  shortgame_label?: string | null;
  shortgame_expected_min?: number | null;
  allow_guest_package_walkin?: boolean;
  zone_labels?: Record<string, string> | null;
  evaluated_ymd?: string | null;
  today_day_type?: 'WEEKDAY' | 'WEEKEND' | 'PUBLIC_HOLIDAY' | 'STORE_CLOSED' | string | null;
  is_usable_now?: boolean;
  unusable_now_reason?: string | null;
  image_url?: string | null;
  is_stock_managed?: boolean;
  current_stock?: number | null;
  meta_data?: {
    display_nm?: string;
    badge?: string;
    badges?: string[];
    sub_type?: 'GOODS' | 'FNB' | string;
    images?: string[];
    image_url?: string;
    thumbnail_url?: string;
    pos_button?: {
      badge?: string;
      color?: string;
    };
    [key: string]: unknown;
  } | null;
}

export interface KioskStoreMetaData {
  integration?: {
    face_terminal_yn?: boolean;
    face_engine_enabled?: boolean;
    kiosk_face_source?: 'AUTO' | 'TERMINAL' | 'WEBCAM';
    face_liveness_level?: 'OFF' | 'NORMAL' | 'STRICT';
    face_terminals?: Array<{
      id?: string;
      name?: string;
      ip?: string;
      role?: string;
      device_type?: string;
      is_active?: boolean;
      [key: string]: unknown;
    }>;
    active_ips?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface KioskFaceCapabilities {
  enabled: boolean;
  has_kiosk_terminal: boolean;
  face_engine_enabled: boolean;
  face_engine_online: boolean;
  kiosk_face_source: 'AUTO' | 'TERMINAL' | 'WEBCAM';
  resolved_kiosk_face_source: 'TERMINAL' | 'WEBCAM';
  face_liveness_level: 'OFF' | 'NORMAL' | 'STRICT';
}

export interface KioskWebcamIdentifyResponse {
  detected: boolean;
  matched: boolean;
  vote_confirmed: boolean;
  liveness_rejected: boolean;
  quality_rejected: boolean;
  busy?: boolean;
  member_no?: string | null;
  member_name?: string | null;
  similarity: number;
  margin: number;
  vote_streak: number;
  required_votes: number;
  message: string;
}

export interface KioskMenuConfig {
  menu_id: string;
  menu_name?: string;
  description?: string;
  zone_ids?: (string | number)[];
  is_active?: boolean;
  sort_order?: number;
  icon_type?: string;
}

export interface KioskServerParkingConfig {
  enabled?: boolean;
  url?: string;
  button_label?: string;
  idle_timeout_sec?: number;
  popup_width_pct?: number;
  popup_height_pct?: number;
}

export interface KioskSystemSettingsResponse {
  is_active?: boolean;
  inactive_notice?: string;
  menu_zone_mappings?: KioskMenuConfig[];
  parking?: KioskServerParkingConfig;
  [key: string]: unknown;
}

export interface KioskDisplayCategory {
  category_id: number;
  name: string;
  sort_order: number;
  products?: Product[];
  items: Product[];
  [key: string]: unknown;
}

export interface KioskCouponItem {
  coupon_no: string;
  code?: string;
  policy_id?: string;
  coupon_name?: string;
  coupon_nm?: string;
  coupon_type?: 'PERCENT' | 'FIXED' | string;
  benefit_type?: 'RATE' | 'FIX' | string;
  benefit_val?: number;
  discount_rate?: number;
  discount_amount?: number;
  min_order_amt?: number;
  max_discount_amt?: number;
  target_categories?: string[];
  status?: string;
  status_cd?: string;
  valid_until?: string;
  valid_to?: string;
  valid_from?: string;
  success?: boolean;
  message?: string;
}

export interface KioskTerminalInfo {
  device_id: string;
  device_name: string;
  device_type: string;
  van_provider: string;
  terminal_id: string;
  vcat_port: number;
  [key: string]: unknown;
}

export interface KioskAuditLogItem {
  timestamp?: string;
  action?: string;
  detail?: string;
  memberNo?: string;
  traceId?: string;
  errorType?: string;
  [key: string]: unknown;
}

export type StoreOperationMode = 'STANDARD' | 'BALL_DISPENSER';

/**
 * 콜드 부트·오프라인 시작 시 서버 응답 대기 동안 STANDARD 모드로 깜빡이는 현상을 방지하기 위해
 * localStorage('LM_STORE_INFO')에 캐싱된 직전 운영 모드를 동기적으로 복원합니다.
 */
export function getCachedStoreOperationMode(): StoreOperationMode {
  if (typeof window === 'undefined') return 'STANDARD';
  try {
    const raw = localStorage.getItem('LM_STORE_INFO');
    if (!raw) return 'STANDARD';
    const parsed = JSON.parse(raw) as {
      store_cd?: unknown;
      operation_mode?: unknown;
      meta_data?: { operation?: { operation_mode?: unknown } } | string | null;
    };
    // Why: 동일 PC에서 매장 코드를 전환한 직후 이전 매장의 BALL_DISPENSER 캐시가 STANDARD 매장에
    //      0.3초라도 누수되지 않도록 현재 활성 store_cd와 캐시 store_cd가 다르면 즉시 STANDARD로 폴백한다.
    const urlStoreCd = (new URLSearchParams(window.location.search).get('store_cd') || '').trim();
    const activeStoreCd = urlStoreCd || (localStorage.getItem('LM_STORE_CD') || getKioskSettings().storeCode || '').trim();
    const cachedStoreCd = typeof parsed.store_cd === 'string' ? parsed.store_cd.trim() : '';
    if (activeStoreCd && cachedStoreCd && cachedStoreCd !== activeStoreCd) {
      return 'STANDARD';
    }
    const metaObj =
      typeof parsed.meta_data === 'string'
        ? (JSON.parse(parsed.meta_data) as { operation?: { operation_mode?: unknown } })
        : parsed.meta_data;
    const rawMode = parsed.operation_mode ?? metaObj?.operation?.operation_mode ?? 'STANDARD';
    return String(rawMode).trim().toUpperCase() === 'BALL_DISPENSER' ? 'BALL_DISPENSER' : 'STANDARD';
  } catch {
    return 'STANDARD';
  }
}

export interface DispenserEligibleItem {
  item_id: number;
  prod_cd: string | null;
  prod_nm: string;
  sub_type: string;
  pass_type: 'MEMBERSHIP' | 'COUNT' | 'DAILY_TEMP' | string;
  start_dt?: string | null;
  end_dt?: string | null;
  rem_count: number;
  total_count: number;
  daily_limit_count?: number | null;
  computed_quota: number | null;
  is_couple_shared?: boolean;
  is_co_member_view?: boolean;
  owner_member_name?: string | null;
  co_member_name?: string | null;
}

export interface DispenserPassSummary {
  pass_id: string;
  store_cd: string;
  member_no: string;
  member_name?: string | null;
  item_id?: number | null;
  prod_cd?: string | null;
  prod_nm?: string | null;
  pass_type: 'MEMBERSHIP' | 'COUNT' | 'DAILY_TEMP' | string;
  issue_date_kst: string;
  total_quota: number | null;
  used_count: number;
  remaining_count: number | null;
  status_cd: string;
  issued_channel?: string | null;
  sale_log_id?: string | null;
  last_dispensed_at?: string | null;
  created_at?: string | null;
}

export interface DispenserActionResponse {
  success: boolean;
  message: string;
  reused?: boolean;
  temp_member_no?: string;
  sale_id?: string;
  pass?: DispenserPassSummary;
  error?: string;
}

export interface KioskStoreInfo {
  store_cd?: string;
  store_nm: string;
  checkin_policy: string;
  address: string;
  tel: string;
  tel_no?: string;
  biz_no: string;
  biz_reg_no?: string;
  business_no?: string;
  ceo_name: string;
  owner_nm?: string;
  owner_name?: string;
  ceo_nm?: string;
  open_time?: string;
  close_time: string;
  is_24h?: boolean;
  is_closed?: boolean;
  closed_reason?: string | null;
  break_start?: string | null;
  break_end?: string | null;
  break_times?: KioskBreakTimeSlot[];
  prepare_time_min?: number;
  logo_url?: string;
  photo_url?: string;
  bay_number_order?: BayNumberOrder;
  operation_mode?: StoreOperationMode;
  monitoring_mode?: 'LIVE' | 'TEST';
  dispenser_location_label?: string;
  meta_data?: KioskStoreMetaData | string | null;
  today_self_service?: KioskTodaySelfServiceSummary | null;
}

export interface KioskCheckinReservation {
  res_id: string;
  resource_no: string;
  resource_type?: string;
  facility_type?: string;
  category_id?: string | number | null;
  bay_no?: number | string;
  res_date: string;
  start_time: string;
  end_time: string;
  duration_min: number;
  status_cd: string;
  payment_status?: string;
  member_no?: string;
  guest_nm?: string;
}

interface EdgeHoldReservation {
  res_id: string;
  parent_res_id?: string;
  bay_no: number;
  duration_min: number;
  member_no?: string | null;
  guest_nm?: string | null;
  hp_no?: string | null;
  status_cd?: string;
}

interface EdgeSaleRecord {
  sale_id: string;
  sale_dt: string;
  total_amt: number;
  pay_amt: number;
  pay_method: string;
  items: string;
  status: string;
}

export interface KioskMasterResponse {
  store_info?: {
    store_cd: string;
    store_nm: string;
    checkin_policy: string;
    address?: string;
    tel?: string;
    biz_no?: string;
    business_no?: string;
    ceo_name?: string;
    owner_nm?: string;
    close_time?: string;
    meta_data?: KioskStoreMetaData | string | null;
  };
  zones?: KioskZone[];
  bays?: Bay[];
  lockers?: Locker[];
  products?: Product[];
  par3_slots?: Par3Slot[];
  members?: Member[];
  display_categories?: KioskDisplayCategory[];
  config?: KioskSystemSettingsResponse | Record<string, unknown> | null;
}

// --------------------------------------------------------------------------
// 💾 40개 데모 기본 타석 (1F:20, 2F:20) 공통 생성 헬퍼 함수
// --------------------------------------------------------------------------
export const generateDefault40Bays = (): Bay[] => {
  return Array.from({ length: 40 }, (_, i) => {
    const bayNo = i + 1;
    const floorNo = bayNo <= 20 ? 1 : 2;
    const floorStr = `${floorNo}F`;
    const zoneCode = floorNo === 1 ? 'BAY' : 'BAY_2F';
    const isLefty = [2, 10, 18, 22, 30, 38].includes(bayNo);
    const isPrivate = [1, 20, 21, 40].includes(bayNo);
    
    // 데모 시연 가독성: 1F·2F 40타석 전체를 깔끔한 미배정(AVAILABLE) 상태로 시작
    // (방문자가 직접 타석을 배정한 뒤 즉시 사용중 전환 및 타석 이동까지 깔끔하게 체험 가능)
    let bayTypeName = '(오픈형)';
    if (isPrivate) bayTypeName = '(프라이빗룸)';
    else if (isLefty) bayTypeName = '(좌타겸용)';

    return {
      bay_id: bayNo,
      bay_no: bayNo,
      floor_no: floorNo,
      floor: floorStr,
      zone_code: zoneCode,
      type: isLefty ? 'LEFT' : 'RIGHT',
      status: 'AVAILABLE',
      current_user_name: null,
      current_user_hp: null,
      minutes_left: undefined,
      end_time: null,
      bay_name: `${bayNo}번 타석 ${bayTypeName}`,
    };
  });
};

export const DEFAULT_40_ZONES = [
  { zone_cd: 'BAY', zone_code: 'BAY', zone_name: '1F 메인 아카데미 (1~20번)', floor_no: 1 },
  { zone_cd: 'BAY_2F', zone_code: 'BAY_2F', zone_name: '2F 프리미엄 스튜디오 (21~40번)', floor_no: 2 },
  { zone_cd: 'PAR3', zone_code: 'PAR3', zone_name: '천연잔디 PAR3 코스', floor_no: 1 },
];

// 하위 호환 별칭 (기존 참조 보호)
export const generateDefault50Bays = generateDefault40Bays;
export const DEFAULT_50_ZONES = DEFAULT_40_ZONES;

export const JUNGWON_52_ZONES = [
  { zone_cd: 'bay', zone_code: 'bay', zone_name: '1F 연습타석 (1~26번)', floor_no: 1 },
  { zone_cd: 'bay_2f', zone_code: 'bay_2f', zone_name: '2F 연습타석 (27~52번)', floor_no: 2 },
  { zone_cd: 'PAR3', zone_code: 'PAR3', zone_name: '미니파3', floor_no: 0 },
];

export const generateJungwon52Bays = (): Bay[] => {
  const nowMs = Date.now();
  const occupiedMinutes: Record<number, number> = {
    3: 24,
    7: 42,
    11: 18,
    15: 55,
    21: 31,
    29: 27,
    34: 48,
    41: 15,
    46: 36,
  };
  const maintenanceSet = new Set([19, 44]);
  const pad2 = (n: number) => String(n).padStart(2, '0');

  return Array.from({ length: 52 }, (_, i) => {
    const bayNo = i + 1;
    const floorNo = bayNo <= 26 ? 1 : 2;
    const floorStr = `${floorNo}F`;
    const isBoth = bayNo === 26 || bayNo === 52;
    const bayTypeName = isBoth ? '(좌우겸용)' : '(오픈형)';
    const minLeft = occupiedMinutes[bayNo];

    if (typeof minLeft === 'number') {
      const endDate = new Date(nowMs + minLeft * 60000);
      const endHm = `${pad2(endDate.getHours())}:${pad2(endDate.getMinutes())}`;
      return {
        bay_id: bayNo,
        bay_no: bayNo,
        floor_no: floorNo,
        floor: floorStr,
        zone_code: 'bay',
        type: isBoth ? 'LEFT' : 'RIGHT',
        handedness: isBoth ? 'BOTH' : 'RIGHT',
        simulator_type: 'Zoomtech2005',
        status: 'OCCUPIED',
        current_user_name: '김*프',
        current_user_hp: null,
        minutes_left: minLeft,
        end_time: endHm,
        end_epoch_ms: endDate.getTime(),
        waiting_count: bayNo === 7 || bayNo === 34 ? 1 : 0,
        bay_name: `${bayNo}번 타석 ${bayTypeName}`,
      };
    }

    if (maintenanceSet.has(bayNo)) {
      return {
        bay_id: bayNo,
        bay_no: bayNo,
        floor_no: floorNo,
        floor: floorStr,
        zone_code: 'bay',
        type: isBoth ? 'LEFT' : 'RIGHT',
        handedness: isBoth ? 'BOTH' : 'RIGHT',
        simulator_type: 'Zoomtech2005',
        status: 'MAINTENANCE',
        current_user_name: null,
        current_user_hp: null,
        minutes_left: undefined,
        end_time: null,
        bay_name: `${bayNo}번 타석 ${bayTypeName}`,
      };
    }

    return {
      bay_id: bayNo,
      bay_no: bayNo,
      floor_no: floorNo,
      floor: floorStr,
      zone_code: 'bay',
      type: isBoth ? 'LEFT' : 'RIGHT',
      handedness: isBoth ? 'BOTH' : 'RIGHT',
      simulator_type: 'Zoomtech2005',
      status: 'AVAILABLE',
      current_user_name: null,
      current_user_hp: null,
      minutes_left: undefined,
      end_time: null,
      bay_name: `${bayNo}번 타석 ${bayTypeName}`,
    };
  });
};

export const LM_SCHEMA_VERSION = 'v20261030_prod_clean_v5';

export const isDemoEnvironment = (): boolean => {
  if (typeof window === 'undefined') return false;
  const search = window.location?.search || '';
  const pathname = window.location?.pathname || '';
  const hostname = window.location?.hostname || '';
  return (
    import.meta.env.VITE_DEMO_MODE === 'true' ||
    search.includes('demo=true') ||
    search.includes('demo=1') ||
    pathname.includes('/demo/') ||
    hostname.endsWith('segnet.co.kr') ||
    hostname.endsWith('golfos.co.kr')
  );
};

export const isJungwonDemoPreset = (): boolean => {
  if (!isDemoEnvironment() || typeof window === 'undefined') return false;
  const preset = new URLSearchParams(window.location.search || '').get('preset');
  return (preset || '').trim().toLowerCase() === 'jungwon';
};

export const isStrictOnlineStoreRuntime = (forceProdCheck?: boolean): boolean => {
  const isForcedStrict = _safeReadStorage('LM_FORCE_STRICT_ONLINE') === 'true';
  return Boolean(((forceProdCheck ?? import.meta.env.PROD) || isForcedStrict) && !isDemoEnvironment());
};

/**
 * 로컬 개발/테스트 모드 전용 안면인식 자동 매칭 쿼리 리졸버 (Fail-Closed)
 * - Why: 실운영 프로덕션 빌드(PROD)·웹 데모·Vitest 테스트 런타임에서는 절대 동작하지 않도록
 *        컴파일/런타임 이중 차단하고, 로컬 개발(.env VITE_TEST_FACE_AUTO_QUERY 또는 localStorage)
 *        명시 설정 시에만 실제 백엔드 회원 조회로 안면 스캔을 시뮬레이션한다.
 */
export const resolveDevTestFaceAutoQuery = (options?: {
  isProd?: boolean;
  mode?: string;
  isDemo?: boolean;
  envQuery?: string;
  storageQuery?: string | null;
}): string | null => {
  const isProd = options?.isProd ?? Boolean(import.meta.env.PROD);
  const mode = options?.mode ?? String(import.meta.env.MODE || '');
  const isDemo = options?.isDemo ?? isDemoEnvironment();
  if (isProd || isDemo || mode === 'test') {
    return null;
  }
  const rawEnv =
    options?.envQuery !== undefined
      ? options.envQuery
      : String(import.meta.env.VITE_TEST_FACE_AUTO_QUERY || '');
  let rawStorage = options?.storageQuery;
  if (rawStorage === undefined && typeof window !== 'undefined') {
    try {
      rawStorage = window.localStorage?.getItem('LM_TEST_FACE_AUTO_QUERY') ?? null;
    } catch {
      rawStorage = null;
    }
  }
  const candidate = String(rawStorage || rawEnv || '').trim();
  if (!candidate || candidate.toLowerCase() === 'false' || candidate.toLowerCase() === 'off') {
    return null;
  }
  return candidate;
};

// --------------------------------------------------------------------------
// 💾 Edge DB Initializer (LocalStorage 기반 가상 DB — 데모 시드는 명시적 데모 모드에서만 적재)
// --------------------------------------------------------------------------

export function safeParseStorageArray<T = unknown>(key: string): T[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function safeParseStorageObject<T extends object = Record<string, unknown>>(key: string): T {
  if (typeof localStorage === 'undefined') return {} as T;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {} as T;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as T)
      : ({} as T);
  } catch {
    return {} as T;
  }
}

/**
 * 🛡️ [SSD 보호] Chromium/Electron LevelDB 쓰기 증폭 방지용 변경 감지 스토리지 유틸
 * - localStorage.getItem()은 렌더러 메모리 읽기(디스크 I/O 0)이나 setItem()은 매 호출마다
 *   Mojo IPC ➔ LevelDB WAL + compaction/fsync를 유발합니다.
 * - 직렬화 결과가 동일하면 setItem()을 건너뛰고, QuotaExceededError 등 스토리지 예외를
 *   안전하게 격리(로깅 후 false 반환)하여 라이브 API 응답 파기를 방지합니다.
 */
const NORMALIZED_STORAGE_CACHE_MAX_ENTRIES = 16;
const _normalizedStorageCompareCache = new Map<
  string,
  { raw: string; normalized: string; normalizer: (val: unknown) => unknown }
>();

const PRESIGNED_URL_VOLATILE_PARAMS = [
  'x-amz-algorithm',
  'x-amz-credential',
  'x-amz-date',
  'x-amz-expires',
  'x-amz-signedheaders',
  'x-amz-signature',
  'x-amz-security-token',
  'signature',
  'expires',
  'awsaccesskeyid',
];

export function stripPresignedUrlQuery(value: unknown): unknown {
  if (typeof value !== 'string' || !value.includes('?')) {
    return value;
  }
  try {
    const parsed = new URL(value, 'http://local.invalid');
    let stripped = false;
    for (const paramKey of Array.from(parsed.searchParams.keys())) {
      if (PRESIGNED_URL_VOLATILE_PARAMS.includes(paramKey.toLowerCase())) {
        parsed.searchParams.delete(paramKey);
        stripped = true;
      }
    }
    if (!stripped) return value;
    const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value);
    const search = parsed.searchParams.toString();
    const suffix = `${parsed.pathname}${search ? `?${search}` : ''}${parsed.hash}`;
    return isAbsolute ? `${parsed.origin}${suffix}` : suffix;
  } catch {
    return value;
  }
}

function setNormalizedCompareCache(
  key: string,
  entry: { raw: string; normalized: string; normalizer: (val: unknown) => unknown }
): void {
  if (_normalizedStorageCompareCache.has(key)) {
    _normalizedStorageCompareCache.delete(key);
  } else if (_normalizedStorageCompareCache.size >= NORMALIZED_STORAGE_CACHE_MAX_ENTRIES) {
    const oldestKey = _normalizedStorageCompareCache.keys().next().value;
    if (oldestKey !== undefined) {
      _normalizedStorageCompareCache.delete(oldestKey);
    }
  }
  _normalizedStorageCompareCache.set(key, entry);
}

function safeGetLocalStorageItem(key: string): string | null | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.warn(`[StorageGuard] localStorage.getItem('${key}') failed:`, err);
    return undefined;
  }
}

function safeSetLocalStorageItem(key: string, value: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`[StorageGuard] localStorage.setItem('${key}') failed:`, err);
    return false;
  }
}

export function setLocalStorageIfChanged(key: string, nextValue: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  if (typeof nextValue !== 'string') return false;
  const existing = safeGetLocalStorageItem(key);
  if (existing === undefined || existing === nextValue) {
    return false;
  }
  const written = safeSetLocalStorageItem(key, nextValue);
  if (written) {
    _normalizedStorageCompareCache.delete(key);
  }
  return written;
}

export function normalizeBaysForStorageCompare(bays: Bay[]): unknown[] {
  return bays.map((bay) => {
    const cloned: Record<string, unknown> = { ...bay };
    delete cloned.server_epoch_ms;
    const hasPrepareEpoch =
      typeof bay.prepare_expired_epoch_ms === 'number' &&
      Number.isFinite(bay.prepare_expired_epoch_ms) &&
      bay.prepare_expired_epoch_ms > 0;
    if (!bay.is_paused && hasPrepareEpoch) {
      delete cloned.prepare_remaining_sec;
    }
    const hasEndEpoch =
      typeof bay.end_epoch_ms === 'number' &&
      Number.isFinite(bay.end_epoch_ms) &&
      bay.end_epoch_ms > 0;
    if (!bay.is_paused && hasEndEpoch) {
      delete cloned.minutes_left;
      delete cloned.elapsed_min;
    }
    const hasAvailEpoch =
      typeof bay.available_from_epoch_ms === 'number' &&
      Number.isFinite(bay.available_from_epoch_ms) &&
      bay.available_from_epoch_ms > 0;
    if (!bay.is_paused && hasAvailEpoch) {
      delete cloned.total_wait_minutes;
    }
    return cloned;
  });
}

export function normalizeStoreInfoForStorageCompare(info: Record<string, unknown>): Record<string, unknown> {
  const cloned: Record<string, unknown> = { ...info };
  delete cloned.server_epoch_ms;
  delete cloned.server_time;
  for (const urlField of ['logo_url', 'photo_url', 'banner_url']) {
    if (urlField in cloned) {
      cloned[urlField] = stripPresignedUrlQuery(cloned[urlField]);
    }
  }
  return cloned;
}

export function normalizeIntroBannersForStorageCompare(
  banners: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  return banners.map((item) => ({
    ...item,
    ...(typeof item.url === 'string' ? { url: stripPresignedUrlQuery(item.url) } : {}),
    ...(typeof item.image_url === 'string' ? { image_url: stripPresignedUrlQuery(item.image_url) } : {}),
  }));
}

function normalizeKioskProductsForCache(prods: Array<Product & Record<string, unknown>>): Product[] {
  return prods
    .filter((p) => isKioskChannelProduct(p))
    .map((p) => {
      const restrictedGender =
        p.access_rules && typeof p.access_rules.restricted_gender === 'string'
          ? p.access_rules.restricted_gender
          : undefined;
      return {
        ...p,
        vat_yn: p.vat_yn,
        tax_rate: p.tax_rate,
        business_unit_type: p.business_unit_type,
        business_merchant_id: p.business_merchant_id,
        pro_id: p.pro_id,
        total_count: p.total_count,
        target_gender: p.target_gender || restrictedGender || 'ALL',
        access_rules: p.access_rules,
      };
    });
}

export function setJsonStorageIfChanged<T>(
  key: string,
  value: T,
  normalizeForCompare?: (val: T) => unknown
): boolean {
  if (typeof localStorage === 'undefined') return false;
  let nextRaw: string | undefined;
  try {
    nextRaw = JSON.stringify(value);
  } catch (err) {
    console.warn(`[StorageGuard] JSON.stringify('${key}') failed:`, err);
    return false;
  }
  if (typeof nextRaw !== 'string') {
    return false;
  }
  const existingRaw = safeGetLocalStorageItem(key);
  if (existingRaw === undefined || existingRaw === nextRaw) {
    return false;
  }

  let nextNorm: string | undefined;
  if (normalizeForCompare) {
    try {
      const normStr = JSON.stringify(normalizeForCompare(value));
      if (typeof normStr === 'string') {
        nextNorm = normStr;
      }
    } catch {
      nextNorm = undefined;
    }
  }

  if (normalizeForCompare && nextNorm !== undefined && existingRaw !== null) {
    let isEquivalent = false;
    try {
      const cached = _normalizedStorageCompareCache.get(key);
      let prevNorm: string | undefined;
      if (cached && cached.raw === existingRaw && cached.normalizer === normalizeForCompare) {
        prevNorm = cached.normalized;
      } else {
        const parsedExisting = JSON.parse(existingRaw) as T;
        if (
          parsedExisting !== null &&
          typeof parsedExisting === 'object' &&
          Array.isArray(value) === Array.isArray(parsedExisting)
        ) {
          const computedPrev = JSON.stringify(normalizeForCompare(parsedExisting));
          if (typeof computedPrev === 'string') {
            prevNorm = computedPrev;
            setNormalizedCompareCache(key, {
              raw: existingRaw,
              normalized: prevNorm,
              normalizer: normalizeForCompare as (val: unknown) => unknown,
            });
          }
        }
      }
      isEquivalent = prevNorm !== undefined && prevNorm === nextNorm;
    } catch {
      // 기존 캐시가 손상된 JSON이면 정상 값으로 복구 덮어쓰기
      isEquivalent = false;
    }
    if (isEquivalent) {
      return false;
    }
  }

  const written = safeSetLocalStorageItem(key, nextRaw);
  if (written) {
    if (normalizeForCompare && nextNorm !== undefined) {
      setNormalizedCompareCache(key, {
        raw: nextRaw,
        normalized: nextNorm,
        normalizer: normalizeForCompare as (val: unknown) => unknown,
      });
    } else {
      _normalizedStorageCompareCache.delete(key);
    }
  }
  return written;
}

export function setBaysStorageIfChanged(bays: Bay[]): boolean {
  return setJsonStorageIfChanged('LM_BAYS', bays, normalizeBaysForStorageCompare);
}

export function setStoreInfoStorageIfChanged(info: Record<string, unknown>): boolean {
  return setJsonStorageIfChanged('LM_STORE_INFO', info, normalizeStoreInfoForStorageCompare);
}

/**
 * 🛡️ [R2 방어] global_pause 일시정지 전환 시 LM_BAYS 캐시의 최초 minutes_left/prepare_remaining_sec가
 * 그대로 동결되어 잔여시간이 과거값으로 역전 점프하는 회귀를 막기 위해, is_paused=true 설정 직전에
 * epoch 기반 현재 잔여시간을 산출해 스냅샷 동결합니다.
 */
export function applyGlobalPauseToBaySnapshot(bay: Bay, pausedFlag: boolean, now?: Date | number): Bay {
  const isActive = ['OCCUPIED', 'PREPARE', 'USE'].includes(bay.status);
  const shouldFreezeNow = pausedFlag && isActive && !bay.is_paused;
  const frozenMinutesLeft =
    shouldFreezeNow && (bay.end_epoch_ms || bay.end_time)
      ? TimeMaster.getRemainingMinutes(bay, now)
      : bay.minutes_left;
  const hasPrepareEpoch =
    typeof bay.prepare_expired_epoch_ms === 'number' &&
    Number.isFinite(bay.prepare_expired_epoch_ms) &&
    bay.prepare_expired_epoch_ms > 0;
  let frozenPrepareSec = bay.prepare_remaining_sec;
  if (shouldFreezeNow && bay.status === 'PREPARE' && hasPrepareEpoch) {
    if (now !== undefined) {
      const refNowMs = typeof now === 'number' ? now : now.getTime();
      frozenPrepareSec = Math.max(0, Math.ceil((bay.prepare_expired_epoch_ms! - refNowMs) / 1000));
    } else {
      frozenPrepareSec = TimeMaster.getPrepareRemainingSec(bay);
    }
  }
  return {
    ...bay,
    minutes_left: frozenMinutesLeft,
    prepare_remaining_sec: frozenPrepareSec,
    is_paused: pausedFlag ? (isActive ? true : Boolean(bay.is_paused)) : false,
    is_global_paused: pausedFlag,
    pause_type: pausedFlag ? 'GLOBAL' : undefined,
  };
}

const initializeEdgeDB = () => {
  if (typeof localStorage === 'undefined') return;
  try {
  // [P0-02] 구버전 스키마 감지 시 설정값(lm-kiosk-settings, LM_KIOSK_TERMINAL_ID, kiosk_zoom_scale, LM_KIOSK_AUDIT_LOGS)은 보존하고 캐시 키만 제거
  const currentVersion = _safeReadStorage('LM_SCHEMA_VERSION');
  const existingBays = safeParseStorageArray<Bay>('LM_BAYS');
  
  if (currentVersion !== LM_SCHEMA_VERSION) {
    console.warn(`[Auto-Heal] 구버전 캐시 감지 (${currentVersion} -> ${LM_SCHEMA_VERSION}). 캐시 데이터 키 선택 초기화를 실행합니다.`);
    ['LM_BAYS', 'LM_PRODUCTS', 'LM_LOCKERS', 'LM_TERMS', 'LM_MEMBERS', 'LM_ZONES'].forEach(key => _safeRemoveStorage(key));
    _safeWriteStorage('LM_SCHEMA_VERSION', LM_SCHEMA_VERSION);
  }

  if (isDemoEnvironment()) {
    const DEMO_SEED_VER = 'v20261224_demo40_v5';
    const targetDemoPreset = isJungwonDemoPreset() ? 'jungwon' : 'default';
    const needsDemoRefresh =
      localStorage.getItem('LM_DEMO_SEED_VER') !== DEMO_SEED_VER ||
      localStorage.getItem('LM_DEMO_PRESET') !== targetDemoPreset;
    if (needsDemoRefresh) {
      ['LM_STORE_INFO', 'LM_BAYS', 'LM_PRODUCTS', 'LM_LOCKERS', 'LM_MEMBERS', 'LM_ZONES'].forEach(key => localStorage.removeItem(key));
      localStorage.setItem('LM_DEMO_SEED_VER', DEMO_SEED_VER);
      localStorage.setItem('LM_DEMO_PRESET', targetDemoPreset);
    }

    // 1. 데모 전용 가맹점 정보 (jungwon 프리셋 지원)
    if (!localStorage.getItem('LM_STORE_INFO') || localStorage.getItem('LM_STORE_INFO') === '{}') {
      if (targetDemoPreset === 'jungwon') {
        localStorage.setItem('LM_STORE_INFO', JSON.stringify({
          store_cd: 'S2899',
          store_nm: '중원골프연습장',
          biz_no: '303-81-32899',
          business_no: '303-81-32899',
          ceo_name: '류지원',
          owner_nm: '류지원',
          address: '충청북도 충주시 국원대로 300(금릉동)',
          tel: '043-856-0755',
          phone_no: '043-856-0755',
          open_time: '05:30',
          close_time: '21:00',
          is_24h: true,
          is_closed: false,
          prepare_time_min: 1,
          checkin_policy: 'IMMEDIATE_AUTO_START',
          operation_mode: 'STANDARD',
          today_self_service: {
            enabled: true,
            is_open_now: true,
            open_time: '05:30',
            close_time: '21:00',
            allowed_ticket_types: ['PERIOD', 'COUNT'],
          },
          meta_data: {
            integration: { face_terminal_yn: true },
            operation: {
              is_24h: true,
              open_time: '05:30',
              close_time: '21:00',
              default_usage_min: 100,
              self_service_extension: { enabled: true, allow_kiosk: true },
            },
          },
        }));
      } else {
        const activeStoreCd = getKioskSettings().storeCode || STORE_CODE;
        localStorage.setItem('LM_STORE_INFO', JSON.stringify({
          store_cd: activeStoreCd,
          store_nm: '골포스 강남 1호점 (체험관)',
          biz_no: '721-81-04039',
          business_no: '721-81-04039',
          ceo_name: '대표이사',
          address: '서울특별시 강남구 테헤란로 123',
          tel: '1566-8705',
          close_time: '23:59',
          is_24h: true,
          checkin_policy: 'DISABLED',
          meta_data: { integration: { face_terminal_yn: true } }
        }));
      }
    }

    // 2. 데모 전용 구역 정보 (ZONES: 기본 1F~2F / 중원 1F~2F + 미니파3)
    if (!localStorage.getItem('LM_ZONES') || localStorage.getItem('LM_ZONES') === '[]') {
      localStorage.setItem(
        'LM_ZONES',
        JSON.stringify(
          targetDemoPreset === 'jungwon'
            ? JUNGWON_52_ZONES
            : DEFAULT_40_ZONES.filter((z) => z.zone_code !== 'PAR3')
        )
      );
    }

    // 3. 데모 전용 타석 목록 (캐시가 비어있을 때만 시드 생성)
    const demoExistingBays = safeParseStorageArray<Bay>('LM_BAYS');
    if (demoExistingBays.length === 0) {
      localStorage.setItem(
        'LM_BAYS',
        JSON.stringify(
          targetDemoPreset === 'jungwon'
            ? generateJungwon52Bays()
            : generateDefault40Bays()
        )
      );
    }

    // 4. 데모 전용 상품 목록 (PRODUCTS: 일일권 + 정기권 + 쿠폰 + 기타 현물 + 라카 연장 전용 상품)
    const demoSeedProducts: Product[] = [
      { prod_cd: 'D01', prod_nm: '일일 타석 60분', standard_price: 20000, sale_price: 20000, logic_type: 'DAILY', duration_min: 60 },
      { prod_cd: 'D02', prod_nm: '일일 타석 90분', standard_price: 28000, sale_price: 28000, logic_type: 'DAILY', duration_min: 90 },
      { prod_cd: 'D03', prod_nm: '일일 타석 120분', standard_price: 35000, sale_price: 35000, logic_type: 'DAILY', duration_min: 120 },
      { prod_cd: 'P03', prod_nm: '1개월 정기 회원권', standard_price: 180000, sale_price: 180000, logic_type: 'MEMBERSHIP', days: 30 },
      { prod_cd: 'P04', prod_nm: '3개월 정기 회원권', standard_price: 480000, sale_price: 450000, logic_type: 'MEMBERSHIP', days: 90 },
      { prod_cd: 'C01', prod_nm: '10회 타석 쿠폰권', standard_price: 160000, sale_price: 150000, logic_type: 'COUNT', total_count: 10, duration_min: 60 },
      { prod_cd: 'C02', prod_nm: '20회 타석 쿠폰권', standard_price: 300000, sale_price: 280000, logic_type: 'COUNT', total_count: 20, duration_min: 60 },
      {
        prod_cd: 'G01',
        prod_nm: '프리미엄 양피 골프장갑',
        standard_price: 25000,
        sale_price: 25000,
        logic_type: 'RETAIL',
        image_url: './demo-products/golf_glove.jpg',
        is_stock_managed: true,
        current_stock: 12,
        meta_data: { sales_channels: ['POS', 'KIOSK'], sub_type: 'GOODS', badges: ['인기'], images: ['./demo-products/golf_glove.jpg'] },
      },
      {
        prod_cd: 'G02',
        prod_nm: '프로 투어 골프공 (1슬리브)',
        standard_price: 18000,
        sale_price: 18000,
        logic_type: 'RETAIL',
        image_url: './demo-products/golfballs.jpg',
        is_stock_managed: true,
        current_stock: 3,
        meta_data: { sales_channels: ['POS', 'KIOSK'], sub_type: 'GOODS', images: ['./demo-products/golfballs.jpg'] },
      },
      {
        prod_cd: 'G03',
        prod_nm: '아이스 아메리카노',
        standard_price: 4500,
        sale_price: 4500,
        logic_type: 'FNB',
        image_url: './demo-products/americano.jpg',
        is_stock_managed: false,
        meta_data: { sales_channels: ['POS', 'KIOSK'], sub_type: 'FNB', badges: ['BEST'], images: ['./demo-products/americano.jpg'] },
      },
      {
        prod_cd: 'G04',
        prod_nm: '스포츠 이온음료 (500ml)',
        standard_price: 2500,
        sale_price: 2500,
        logic_type: 'FNB',
        image_url: './demo-products/sports_drink.jpg',
        is_stock_managed: true,
        current_stock: 20,
        meta_data: { sales_channels: ['POS', 'KIOSK'], sub_type: 'FNB', images: ['./demo-products/sports_drink.jpg'] },
      },
      { prod_cd: 'RNT-LOCKER-1M', prod_nm: '라카 1개월 연장', standard_price: 20000, sale_price: 20000, logic_type: 'RENTAL', days: 30 },
      { prod_cd: 'RNT-LOCKER-3M', prod_nm: '라카 3개월 연장', standard_price: 60000, sale_price: 55000, logic_type: 'RENTAL', days: 90 },
    ];
    const existingProducts = safeParseStorageArray<Product>('LM_PRODUCTS');
    if (existingProducts.length === 0) {
      localStorage.setItem('LM_PRODUCTS', JSON.stringify(demoSeedProducts));
    } else {
      const seedByCode = new Map(demoSeedProducts.map((p) => [p.prod_cd, p]));
      const existingCodes = new Set(existingProducts.map((p) => p.prod_cd));
      const isDefaultDemoCatalog = existingCodes.has('P03') && existingCodes.has('D01');
      if (isDefaultDemoCatalog) {
        let changed = false;
        const upgradedProducts = existingProducts.map((p) => {
          const seed = seedByCode.get(p.prod_cd);
          if (!seed) return p;
          const needsImageUpgrade = Boolean(seed.image_url && !p.image_url);
          const needsStockUpgrade = Boolean(seed.is_stock_managed && p.is_stock_managed === undefined);
          const needsSubTypeUpgrade = Boolean(seed.meta_data?.sub_type && !p.meta_data?.sub_type);
          if (!needsImageUpgrade && !needsStockUpgrade && !needsSubTypeUpgrade) return p;
          changed = true;
          return {
            ...p,
            ...(needsImageUpgrade ? { image_url: seed.image_url } : {}),
            ...(needsStockUpgrade ? { is_stock_managed: seed.is_stock_managed, current_stock: seed.current_stock } : {}),
            meta_data: {
              ...(seed.meta_data || {}),
              ...(p.meta_data || {}),
            },
          };
        });
        const missingDemoItems = demoSeedProducts.filter((p) => !existingCodes.has(p.prod_cd));
        if (changed || missingDemoItems.length > 0) {
          localStorage.setItem('LM_PRODUCTS', JSON.stringify([...upgradedProducts, ...missingDemoItems]));
        }
      }
    }

    // 5. 데모 전용 회원 목록 (MEMBERS)
    const existingMembers = safeParseStorageArray<Member>('LM_MEMBERS');
    if (existingMembers.length === 0) {
      localStorage.setItem('LM_MEMBERS', JSON.stringify([
        {
          member_no: 'M001',
          member_name: '홍길동',
          hp: '010-1234-5678',
          member_grade: '일반',
          grade_cd: 'GENERAL',
          status_cd: 'ACTIVE',
          total_point: 5000,
          discount_rate: 0.0,
          assets: [
            {
              id: 1001,
              member_item_id: '1001',
              item_name: '30회 타석 이용권 (60분)',
              prod_cd: 'P03',
              prod_nm: '30회 타석 이용권 (60분)',
              logic_type: 'COUNT',
              pass_type: 'TICKET',
              total_count: 30,
              rem_count: 14,
              remain_cnt: 14,
              duration_min: 60,
              end_date: '2026-12-31',
              end_dt: '2026-12-31',
              expiry_date: '2026-12-31',
              status: 'ACTIVE',
              status_cd: 'ACTIVE',
              is_assignable: true,
            },
          ],
        },
        { member_no: 'M002', member_name: '이골프', hp: '010-9988-7766', member_grade: '우수', grade_cd: 'GOLD', status_cd: 'ACTIVE', total_point: 12000, discount_rate: 5.0 },
        { member_no: 'M003', member_name: '박프로', hp: '010-5544-3322', member_grade: 'VIP', grade_cd: 'VIP', status_cd: 'ACTIVE', total_point: 35000, discount_rate: 10.0 },
      ]));
    }

    // 6. 데모 전용 라카 목록 (홍길동 M001 보유 라카 포함 -> '라카 연장' 즉시 체험 가능)
    const existingLockers = safeParseStorageArray<Locker>('LM_LOCKERS');
    if (existingLockers.length === 0) {
      const expireDt = new Date(Date.now() + 7 * 86_400_000);
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const endDtStr = `${expireDt.getFullYear()}-${pad2(expireDt.getMonth() + 1)}-${pad2(expireDt.getDate())}`;
      localStorage.setItem('LM_LOCKERS', JSON.stringify([
        {
          locker_id: 1012,
          locker_no: 'A-12',
          display_no: 'A-12',
          group_id: 'G01',
          zone_name: '1층 로비 프리미엄존',
          floor_no: 1,
          status: 'OCCUPIED',
          member_no: 'M001',
          member_name: '홍길동',
          start_dt: '2026-10-20',
          end_dt: endDtStr,
        },
        {
          locker_id: 1024,
          locker_no: 'B-04',
          display_no: 'B-04',
          group_id: 'G02',
          zone_name: '2층 VIP 라운지존',
          floor_no: 2,
          status: 'OCCUPIED',
          member_no: 'M002',
          member_name: '이골프',
          start_dt: '2026-10-01',
          end_dt: endDtStr,
        },
      ]));
    }
  } else {
    if (!localStorage.getItem('LM_BAYS')) localStorage.setItem('LM_BAYS', JSON.stringify([]));
    if (!localStorage.getItem('LM_ZONES')) localStorage.setItem('LM_ZONES', JSON.stringify([]));
    if (!localStorage.getItem('LM_PRODUCTS')) localStorage.setItem('LM_PRODUCTS', JSON.stringify([]));
    if (!localStorage.getItem('LM_MEMBERS')) localStorage.setItem('LM_MEMBERS', JSON.stringify([]));
  }

  if (!_safeReadStorage('LM_LOCKERS')) _safeWriteStorage('LM_LOCKERS', JSON.stringify([]));
  if (!_safeReadStorage('LM_SALES')) _safeWriteStorage('LM_SALES', JSON.stringify([]));
  if (!_safeReadStorage('LM_PAR3_SLOTS')) _safeWriteStorage('LM_PAR3_SLOTS', JSON.stringify([]));
  _safeWriteStorage('LM_KIOSK_EDGEDB_INIT', 'true');
  console.log('⛳ LocalMaster Kiosk: Edge DB Ready.');
  } catch (err) {
    console.warn('[EdgeDB] initializeEdgeDB skipped due to storage restriction:', err);
  }
};

// 즉시 초기화 실행
initializeEdgeDB();

// --------------------------------------------------------------------------
// 🔗 Hybrid API Client Implementation
// --------------------------------------------------------------------------

/**
 * 콘솔 로그 PII·인증토큰 평문 유출 차단 마스킹 유틸 (H-06)
 */
export function maskAuthQueryForLog(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '(empty)';
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 7 && digits.length <= 12 && /^[\d-\s+]+$/.test(s)) {
    return `PHONE(***${digits.slice(-2)},len=${digits.length})`;
  }
  const prefixMatch = s.match(/^([A-Za-z_-]{2,14})[:-]/);
  const prefix = prefixMatch ? prefixMatch[1].toUpperCase() : 'TOKEN';
  return `${prefix}(redacted,len=${s.length})`;
}

const MIDDLEWARE_URL = import.meta.env.VITE_MIDDLEWARE_URL || _safeReadStorage('LM_MIDDLEWARE_URL') || 'http://127.0.0.1:5001';
const KIOSK_WS_KEY = import.meta.env.VITE_KIOSK_WS_KEY || _safeReadStorage('LM_KIOSK_WS_KEY') || 'kiosk-ws-key-2025';
const MIDDLEWARE_API_KEY_CLIENT = import.meta.env.VITE_MIDDLEWARE_API_KEY || _safeReadStorage('LM_MIDDLEWARE_API_KEY') || 'secret-key-changeme';

export const PREOCCUPY_REQUEST_TIMEOUT_MS = 5000;
export const PREOCCUPY_RETRY_DELAYS_MS: readonly number[] = [400];
export const PREOCCUPY_SERVER_DELAY_ERROR_KO =
  '서버 응답이 지연되고 있습니다. 잠시 후 다시 선택해 주세요.';
export const PREOCCUPY_SERVER_DELAY_ERROR_EN =
  'Server response is delayed. Please tap the teebox again shortly.';

export function computeKioskWsReconnectDelayMs(
  closeCode: number,
  auth1008RetryCount: number
): number {
  if (closeCode === 1008) {
    const safeExp = Math.max(0, Math.min(4, Math.floor(auth1008RetryCount)));
    return Math.min(60000, 30000 * Math.pow(2, safeExp));
  }
  return 3000;
}

class HybridAPIClient {
  private terminalId: string;
  public isOnline: boolean = true;
  private ws: WebSocket | null = null;
  private wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wsPingTimer: ReturnType<typeof setInterval> | null = null;
  private ws1008RetryCount: number = 0;
  private wsOnlineListener: (() => void) | null = null;
  private bayUpdateListeners: Array<(data: Bay) => void> = [];
  private wsMessageListeners: Array<(msg: unknown) => void> = [];
  private mwConsecutiveFailureCount: number = 0;
  private pendingBayReleasePromises: Map<number, Promise<void>> = new Map();

  private clearWsPingTimer(): void {
    if (this.wsPingTimer) {
      clearInterval(this.wsPingTimer);
      this.wsPingTimer = null;
    }
  }

  constructor() {
    const settings = getKioskSettings();
    let tid = settings?.terminalId || _safeReadStorage('LM_KIOSK_TERMINAL_ID');
    if (!tid) {
      tid = `T-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;
      _safeWriteStorage('LM_KIOSK_TERMINAL_ID', tid);
    }
    this.terminalId = tid;
  }

  public getBaseUrl(): string {
    const settings = getKioskSettings();
    if (settings?.apiUrl) {
      return normalizeApiUrl(settings.apiUrl);
    }
    return normalizeApiUrl(import.meta.env.VITE_BASE_URL);
  }

  public getWsBaseUrl(): string {
    return this.getBaseUrl()
      .replace(/\/api$/, '')
      .replace(/^http:\/\//, 'ws://')
      .replace(/^https:\/\//, 'wss://');
  }

  public getStoreCd(): string {
    const settings = getKioskSettings();
    return (
      settings?.storeCode ||
      (typeof window !== 'undefined' ? _safeReadStorage('LM_STORE_CD') : null) ||
      import.meta.env.VITE_STORE_CODE ||
      STORE_CODE
    );
  }

  public getTerminalId(): string {
    const settings = getKioskSettings();
    return (
      settings?.terminalId ||
      (typeof window !== 'undefined' ? _safeReadStorage('LM_KIOSK_TERMINAL_ID') : null) ||
      this.terminalId
    );
  }

  /**
   * 🔌 키오스크 단말기 목록 조회 (/v1/kiosk/terminals)
   */
  async getKioskTerminals(): Promise<KioskTerminalInfo[]> {
    try {
      const storeCd = this.getStoreCd();
      const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/terminals?store_cd=${encodeURIComponent(storeCd)}`, {
        headers: this.getSecureHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        return (Array.isArray(data) ? data : data?.items || []) as KioskTerminalInfo[];
      }
    } catch (err) {
      console.warn('[Kiosk Terminals] Failed to load terminal list:', err);
    }
    return [];
  }

  /**
   * 🔀 다중 사업자(PG/VAN) 단말기 라우팅 해석 (/v1/kiosk/terminals/resolve)
   */
  async resolveTerminalRoute(
    deviceId: string,
    merchantId?: string,
    businessUnitType?: string,
    proId?: string | null
  ): Promise<{
    terminal_id: string;
    provider_type?: string;
    van_provider?: string;
    vcat_port?: number | string;
    merchant_id?: string;
    success?: boolean;
    error?: boolean;
    status?: number;
    message?: string;
    [key: string]: unknown;
  }> {
    const settings = getKioskSettings();
    const isSubUnit =
      ['PRO', 'SUB', 'LESSON', 'FNB'].includes(String(businessUnitType || '').toUpperCase()) ||
      (Boolean(merchantId) && merchantId !== 'MAIN') ||
      Boolean(proId);
    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/terminals/resolve`, {
        method: 'POST',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          store_cd: this.getStoreCd(),
          device_id: deviceId || settings.deviceId,
          merchant_id: merchantId || null,
          business_merchant_id: merchantId || null,
          business_unit_type: businessUnitType || null,
          pro_id: proId || null,
        }),
      });
      if (res.ok) {
        return await res.json();
      }
      if (res.status === 422 || (!res.ok && isSubUnit)) {
        const errData = await res.json().catch(() => ({}));
        return {
          terminal_id: '',
          error: true,
          status: res.status,
          message:
            (typeof errData?.detail === 'string' ? errData.detail : errData?.detail?.message) ||
            errData?.message ||
            '단말기 라우팅 설정 오류',
        };
      }
    } catch (err) {
      console.warn('[Terminal Resolve] Failed to resolve terminal route:', err);
      if (isSubUnit) {
        return {
          terminal_id: '',
          error: true,
          status: 503,
          message: '정산 단말기 라우팅 서버 통신 오류로 결제가 차단되었습니다. 잠시 후 다시 시도해 주세요.',
        };
      }
    }
    return {
      terminal_id: this.getTerminalId(),
      provider_type: settings.providerType,
      vcat_port: settings.vcatPort,
      merchant_id: merchantId,
    };
  }

  /**
   * 🔐 키오스크 관리자 / 세그넷 엔지니어 PIN 서버 검증 (/v1/kiosk/verify-admin-pin)
   * - 온라인 응답 시 서버 검증 결과(valid, role, pin_session_token)를 권위 있게 적용
   * - 백엔드 미연결/네트워크 타임아웃 시에만 `offline: true`를 반환하여 오프라인 현장 복구 폴백 허용
   */
  async verifyAdminPin(pin: string): Promise<{
    valid: boolean;
    role?: 'OWNER' | 'ENGINEER' | string | null;
    pin_session_token?: string | null;
    has_custom_admin_pin?: boolean;
    message?: string;
    offline?: boolean;
    locked?: boolean;
  }> {
    const settings = getKioskSettings();
    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/verify-admin-pin`, {
        method: 'POST',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          store_cd: this.getStoreCd(),
          device_id: settings.deviceId,
          pin,
        }),
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        return await res.json();
      }
      if (res.status === 404 || res.status >= 500) {
        // 구버전 엣지 백엔드이거나 백엔드 장애 상태일 때 현장 복구 폴백 허용
        return { valid: false, offline: true };
      }
      const errBody = await res.json().catch(() => ({}));
      return {
        valid: false,
        locked: res.status === 429,
        message: extractFastApiErrorMessage(errBody, '관리자 PIN 검증에 실패했습니다.'),
      };
    } catch {
      return { valid: false, offline: true };
    }
  }

  /**
   * 📱 스마트 태그 (NFC / BLE / QR UID) 회원 인증 (/v1/kiosk/smart-auth)
   */
  async authenticateSmartTag(
    tagUid: string,
    rssi?: number,
    authType?: 'BLE' | 'NFC' | 'QR'
  ): Promise<Member | null> {
    const upper = tagUid.trim().toUpperCase();
    const resolvedAuthType =
      authType ||
      (upper.startsWith('QR') || upper.startsWith('GOLFOS_QR') || upper.startsWith('GOLFOS-QR')
        ? 'QR'
        : upper.startsWith('GOLFOS_MEMBER')
          ? 'BLE'
          : 'NFC');
    const kioskCfg = getKioskSettings();
    const qrCouponOnly = kioskCfg.qrCouponOnlyMode !== false;

    const strictOnline = isStrictOnlineStoreRuntime();
    const isConnected = strictOnline ? true : await this.checkConnection();
    if (!isConnected) {
      const offlineMem = await this.getMember(tagUid);
      if (!offlineMem) return null;
      return resolvedAuthType === 'QR'
        ? applyQrCouponOnlyMemberFilter(offlineMem, qrCouponOnly)
        : offlineMem;
    }
    let httpErr: Error | null = null;
    try {
      const payload: Record<string, unknown> = {
        store_cd: this.getStoreCd(),
        auth_type: resolvedAuthType,
        token_or_uid: tagUid,
        tag_uid: tagUid,
        token: tagUid,
        device_id: kioskCfg.deviceId || undefined,
      };
      if (typeof rssi === 'number' && !Number.isNaN(rssi)) {
        payload.rssi = rssi;
      }
      const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/smart-auth`, {
        method: 'POST',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        if (!data) {
          return null;
        }
        if (data.member_no || data.member) {
          const resolved = (data.member || data) as Member;
          if (Array.isArray(resolved.assets)) {
            resolved.assets = resolved.assets.map((a: MemberAsset) => ({
              ...a,
              rem_count: a.rem_count ?? a.remain_cnt,
              remain_cnt: a.remain_cnt ?? a.rem_count,
              pass_type: a.pass_type || a.logic_type || 'PERIOD',
            }));
          } else {
            resolved.assets = data.has_active_pass ? [{
              member_item_id: String(data.active_item_id || '1'),
              item_name: data.active_pass_name || '유효 이용권',
              logic_type: data.logic_type || 'PERIOD',
              pass_type: data.logic_type || 'PERIOD',
              rem_count: data.rem_count ?? 999,
              remain_cnt: data.rem_count ?? 999,
              remain_days: data.remain_days ?? 30,
              is_assignable: true,
            }] : [];
          }
          return resolvedAuthType === 'QR'
            ? applyQrCouponOnlyMemberFilter(resolved, qrCouponOnly)
            : resolved;
        }
        return null;
      } else if (res.status === 409) {
        const errData = await res.json().catch(() => ({ detail: '동일한 번호 회원이 여러 명 존재합니다. 휴대폰 번호 전체(11자리)를 입력해 주세요.' }));
        const msg = typeof errData.detail === 'string'
          ? errData.detail
          : (errData.detail?.message || '동일한 번호 회원이 여러 명 존재합니다. 휴대폰 번호 전체(11자리)를 입력해 주세요.');
        httpErr = Object.assign(new Error(msg), {
          duplicate: true,
          status: 409,
          message: msg,
          code: errData.code || errData.detail?.code,
          candidates: errData.candidates || errData.detail?.candidates,
        });
      } else if (res.status === 403) {
        const errData = await res.json().catch(() => ({ detail: '현재 휴면 또는 이용 제한 상태인 회원입니다. 프런트 데스크에 문의해 주세요.' }));
        const msg = typeof errData.detail === 'string'
          ? errData.detail
          : '현재 휴면 또는 이용 제한 상태인 회원입니다. 프런트 데스크에 문의해 주세요.';
        httpErr = Object.assign(new Error(msg), {
          inactive: true,
          status: 403,
          message: msg,
        });
      } else if (res.status === 400) {
        const errData = await res.json().catch(() => ({ detail: '스마트 태그 신호가 약하거나 유효하지 않습니다.' }));
        const msg = typeof errData.detail === 'string' ? errData.detail : '스마트 태그 신호가 약하거나 유효하지 않습니다.';
        httpErr = Object.assign(new Error(msg), {
          status: 400,
          message: msg,
        });
      } else if (res.status === 404) {
        return null;
      } else if (res.status === 401 || res.status === 422 || res.status === 429) {
        const errData = await res.json().catch(() => ({}));
        const fallbackMsg =
          res.status === 401
            ? '키오스크 기기 인증(X-Device-Key)이 유효하지 않습니다. 카운터에 문의해 주세요.'
            : res.status === 429
              ? '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'
              : '인증 요청 형식이 올바르지 않습니다.';
        const msg = extractFastApiErrorMessage(errData, fallbackMsg);
        httpErr = Object.assign(new Error(msg), {
          status: res.status,
          authError: res.status === 401,
          message: msg,
        });
      } else if (strictOnline && res.status >= 500) {
        httpErr = Object.assign(new Error('서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.'), {
          status: 503,
          networkError: true,
          message: '서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.',
        });
      } else if (!isDemoEnvironment() && res.status >= 400) {
        const errData = await res.json().catch(() => ({}));
        const msg = extractFastApiErrorMessage(errData, `스마트 인증 처리 중 오류가 발생했습니다. (HTTP ${res.status})`);
        httpErr = Object.assign(new Error(msg), {
          status: res.status,
          networkError: res.status >= 500,
          message: msg,
        });
      }
    } catch (err) {
      console.warn('[SmartAuth] Failed to authenticate smart tag via /v1/kiosk/smart-auth:', err);
      if (strictOnline) {
        httpErr = Object.assign(new Error('서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.'), {
          status: 503,
          networkError: true,
          message: '서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.',
        });
      }
    }
    if (httpErr) {
      throw httpErr;
    }
    const fallbackMem = await this.getMember(tagUid);
    if (!fallbackMem) return null;
    return resolvedAuthType === 'QR'
      ? applyQrCouponOnlyMemberFilter(fallbackMem, qrCouponOnly)
      : fallbackMem;
  }

  /**
   * 🔄 백엔드 /api/v1/kiosk/master 마스터 데이터 연동 및 실시간 상태 바인딩
   */
  async getKioskMasterData(): Promise<KioskMasterResponse> {
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    const storeCd = this.getStoreCd();

    if (isConnected) {
      try {
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/master?store_cd=${encodeURIComponent(storeCd)}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          const masterData: KioskMasterResponse = await res.json();

          // Edge DB 캐시 실시간 바인딩 & 저장 (변경 감지 가드로 무변경 SSD LevelDB 쓰기 차단)
          if (masterData.bays) {
            if (masterData.bays.length > 0 && masterData.bays[0].server_epoch_ms) {
              TimeMaster.syncServerTime(masterData.bays[0].server_epoch_ms);
            }
            setBaysStorageIfChanged(masterData.bays);
          }
          if (masterData.lockers) setJsonStorageIfChanged('LM_LOCKERS', masterData.lockers);
          if (masterData.products) {
            setJsonStorageIfChanged(
              'LM_PRODUCTS',
              normalizeKioskProductsForCache(masterData.products as Array<Product & Record<string, unknown>>)
            );
          }
          if (masterData.members) setJsonStorageIfChanged('LM_MEMBERS', masterData.members);
          if (masterData.par3_slots) setJsonStorageIfChanged('LM_PAR3_SLOTS', masterData.par3_slots);
          if (masterData.store_info) {
            setStoreInfoStorageIfChanged(masterData.store_info as Record<string, unknown>);
          }
          if (masterData.zones) setJsonStorageIfChanged('LM_ZONES', masterData.zones);

          return masterData;
        }
      } catch (err) {
        console.error('[Master API] 백엔드 마스터 수신 실패, 오프라인 Edge DB로 전환:', err);
      }
    }

    const cachedBays = safeParseStorageArray<Bay>('LM_BAYS');
    const baysToReturn = cachedBays.length > 0
      ? cachedBays
      : (isDemoEnvironment() ? (isJungwonDemoPreset() ? generateJungwon52Bays() : generateDefault40Bays()) : []);

    const cachedZones = safeParseStorageArray<KioskZone>('LM_ZONES');
    const zonesToReturn = cachedZones.length > 0
      ? cachedZones
      : (isDemoEnvironment() ? (isJungwonDemoPreset() ? JUNGWON_52_ZONES : DEFAULT_40_ZONES.filter((z) => z.zone_code !== 'PAR3')) : []);

    return {
      store_info: safeParseStorageObject<NonNullable<KioskMasterResponse['store_info']>>('LM_STORE_INFO'),
      zones: zonesToReturn,
      bays: baysToReturn,
      lockers: safeParseStorageArray<Locker>('LM_LOCKERS'),
      products: safeParseStorageArray<Product>('LM_PRODUCTS'),
      members: safeParseStorageArray<Member>('LM_MEMBERS'),
      par3_slots: safeParseStorageArray<Par3Slot>('LM_PAR3_SLOTS')
    };
  }


  /**
   * 범용 GET 요청 헬퍼 (백엔드 API 호출용)
   */
  async get<T = any>(endpoint: string): Promise<{ data: T }> {
    const baseUrl = this.getBaseUrl();
    const cleanUrl = endpoint.startsWith('http') ? endpoint : `${baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const res = await fetch(cleanUrl, {
      method: 'GET',
      headers: this.getSecureHeaders({
        'Content-Type': 'application/json',
      }),
    });
    if (!res.ok) {
      throw new Error(`HTTP Error ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();
    return { data };
  }

  // 미들웨어 통합 제어 센터 헬스체크
  async getMiddlewareStatus(): Promise<{ online: boolean; status: string }> {
    if (isDemoEnvironment()) {
      this.mwConsecutiveFailureCount = 0;
      return { online: true, status: 'ONLINE' };
    }

    try {
      const storeCd = this.getStoreCd();
      const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/middleware/status?store_cd=${encodeURIComponent(storeCd)}`, {
        headers: this.getSecureHeaders()
      });
      if (res.ok) {
        this.mwConsecutiveFailureCount = 0;
        return await res.json();
      }
      // Why(M-01/HIGH-1): 4xx(인증/설정 오류)는 하드웨어 미들웨어 장애와 분리하고,
      //                   5xx 서버 오류만 연속 3회 이상 누적 시 오프라인 안전 차단으로 전환한다.
      if (res.status >= 500) {
        this.mwConsecutiveFailureCount += 1;
        if (this.mwConsecutiveFailureCount >= 3) {
          return { online: false, status: 'OFFLINE_ERROR' };
        }
      } else {
        console.warn(`[Kiosk Middleware] Non-5xx status ignored for offline lock: HTTP ${res.status}`);
      }
      return { online: true, status: 'ONLINE' };
    } catch {
      this.mwConsecutiveFailureCount += 1;
      if (this.mwConsecutiveFailureCount >= 3) {
        return { online: false, status: 'OFFLINE_ERROR' };
      }
      return { online: true, status: 'ONLINE' };
    }
  }

  // =========================================================================
  // [Phase 2: WS-2] WebSocket 실시간 연결 관리
  // 배정 완료/해제 이벤트를 폴링 없이 즉시 수신합니다.
  // 연결 실패 시 15초 후 자동 재연결 (Exponential Backoff).
  // =========================================================================
  connectBayWebSocket(onBayUpdate: (data: Bay) => void, onMessage?: (msg: unknown) => void): () => void {
    this.bayUpdateListeners.push(onBayUpdate);
    if (onMessage) {
      this.wsMessageListeners.push(onMessage);
    }
    
    // 데모 쇼룸 환경에서는 원격 소켓 연결을 스킵하여 CORS 및 불필요한 재연결 에러 차단
    if (isDemoEnvironment()) {
      return () => {
        this.bayUpdateListeners = this.bayUpdateListeners.filter(l => l !== onBayUpdate);
        if (onMessage) {
          this.wsMessageListeners = this.wsMessageListeners.filter(l => l !== onMessage);
        }
      };
    }
    
    const buildWsUrl = () => {
      const devKey = (getKioskSettings()?.deviceKey || '').trim();
      const baseWsUrl = `${this.getWsBaseUrl()}/ws/kiosk?store_cd=${encodeURIComponent(this.getStoreCd())}&terminal_id=${encodeURIComponent(this.getTerminalId())}&api_key=${encodeURIComponent(KIOSK_WS_KEY)}`;
      return devKey ? `${baseWsUrl}&device_key=${encodeURIComponent(devKey)}` : baseWsUrl;
    };

    const connect = () => {
      const wsUrl = buildWsUrl();
      if (this.ws) {
        if (this.ws.readyState <= WebSocket.OPEN && this.ws.url === wsUrl) return;
        // Why(NP-09 & Step3-Kiosk-WS): CLOSING(2)/CONNECTING(0) 구 소켓의 onopen·onmessage·onclose·onerror를
        // 모두 분리해야 신규 소켓 수립 직후 구 소켓의 지연 콜백이 wsPingTimer·리스너를 파괴/오염하지 않는다.
        const staleWs = this.ws;
        this.ws = null;
        this.clearWsPingTimer();
        staleWs.onopen = null;
        staleWs.onmessage = null;
        staleWs.onclose = null;
        staleWs.onerror = null;
        if (staleWs.readyState <= WebSocket.OPEN) {
          staleWs.close();
        }
      }
      
      try {
        const socket = new WebSocket(wsUrl);
        this.ws = socket;

        socket.onopen = () => {
          if (this.ws !== socket) return;
          console.log('[WS-Kiosk] 연결 수립:', wsUrl);
          this.ws1008RetryCount = 0;
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('kiosk-ws-connected'));
          }
          if (this.wsReconnectTimer) {
            clearTimeout(this.wsReconnectTimer);
            this.wsReconnectTimer = null;
          }
          // [Reconnection Refresh Guard] 소켓 재연결 수립 즉시 최신 타석 상태 강제 재동기화
          this.getBays().then(bays => {
            if (this.ws !== socket) return;
            bays.forEach(bay => {
              this.bayUpdateListeners.forEach(listener => listener(bay));
            });
          }).catch(err => {
            console.error('[WS-Kiosk] 재연결 타석 동기화 실패:', err);
          });
          // Ping 유지 (30초마다 — 이전 재연결 사이클의 타이머를 먼저 해제하여 영구 중복 누수 차단)
          this.clearWsPingTimer();
          this.wsPingTimer = setInterval(() => {
            if (this.ws === socket && socket.readyState === WebSocket.OPEN) {
              socket.send('PING');
            } else {
              this.clearWsPingTimer();
            }
          }, 30000);
        };

        socket.onmessage = (evt) => {
          if (this.ws !== socket) return;
          try {
            const data = JSON.parse(evt.data) as Record<string, unknown>;
            const bayObjCandidate =
              data.bay && typeof data.bay === 'object' ? (data.bay as Record<string, unknown>) : null;
            const incomingStoreCd = String(data.store_cd || bayObjCandidate?.store_cd || '').trim();
            const activeStoreCd = this.getStoreCd();
            if (incomingStoreCd && activeStoreCd && incomingStoreCd !== activeStoreCd) {
              return;
            }
            this.wsMessageListeners.forEach(listener => listener(data));

            const eventType = String(data.type || data.event || '');
            const bayObj = bayObjCandidate || data;
            const bayNo = (bayObj.bay_no as number) || (data.bay_no as number);

            if (['bay_updated', 'bay_update', 'bay_status_updated', 'bay_preoccupy'].includes(eventType)) {
              // Edge DB LocalStorage 즉시 동기화
              const bays = safeParseStorageArray<Bay>('LM_BAYS');
              const idx = bays.findIndex(b => Number(b.bay_no) === Number(bayNo));
              if (idx !== -1) {
                const isChainedEvent = data.action === 'CHAINED_RESERVED' || data.is_chained === true || bayObj.is_chained === true;
                if (isChainedEvent) {
                  bays[idx] = {
                    ...bays[idx],
                    status: bays[idx].status === 'PRE_OCCUPIED' ? 'OCCUPIED' : bays[idx].status,
                    next_res_start_time: (data.start_time as string) || (bayObj.start_time as string) || bays[idx].next_res_start_time,
                    next_res_name: (data.next_user_name as string) || (bayObj.next_user_name as string) || bays[idx].next_res_name,
                    next_res_checkin_status: 'COMPLETED',
                    waiting_count: (bays[idx].waiting_count || 0) + 1,
                    lock_terminal_id: null,
                    lock_expired_at: null,
                  };
                } else {
                  const newStatus = (bayObj.status as string) || (data.status as string) || (eventType === 'bay_preoccupy' ? 'PRE_OCCUPIED' : bays[idx].status);
                  const nextDur = (bayObj.duration_min as number) ?? (data.duration_min as number) ?? bays[idx].duration_min;
                  const nextPaused = typeof bayObj.is_paused === 'boolean'
                    ? bayObj.is_paused
                    : (typeof data.is_paused === 'boolean' ? data.is_paused : (newStatus === 'AVAILABLE' ? false : bays[idx].is_paused));
                  const nextErrorCode =
                    typeof bayObj.error_code === 'string' || typeof bayObj.error_code === 'number'
                      ? bayObj.error_code
                      : typeof data.error_code === 'string' || typeof data.error_code === 'number'
                        ? data.error_code
                        : bays[idx].error_code;
                  const incomingStatusInfo =
                    (bayObj.status_info as BayStatusInfo | null | undefined) ??
                    (data.status_info as BayStatusInfo | null | undefined);
                  const prevStatusCode = bays[idx].status_info?.code
                    ? String(bays[idx].status_info?.code).trim().toUpperCase()
                    : '';
                  const nextStatusInfo =
                    incomingStatusInfo !== undefined
                      ? incomingStatusInfo
                      : prevStatusCode && prevStatusCode === String(newStatus).trim().toUpperCase()
                        ? bays[idx].status_info
                        : undefined;
                  const nextIsActive =
                    typeof bayObj.is_active === 'boolean'
                      ? bayObj.is_active
                      : typeof data.is_active === 'boolean'
                        ? data.is_active
                        : bays[idx].is_active;
                  const nextHasHwControl =
                    typeof bayObj.has_hardware_control === 'boolean'
                      ? bayObj.has_hardware_control
                      : typeof data.has_hardware_control === 'boolean'
                        ? data.has_hardware_control
                        : bays[idx].has_hardware_control;
                  bays[idx] = {
                    ...bays[idx],
                    status: newStatus,
                    status_info: nextStatusInfo,
                    is_active: nextIsActive,
                    has_hardware_control: nextHasHwControl,
                    member_no: (bayObj.member_no as string) ?? (data.member_no as string) ?? (newStatus === 'AVAILABLE' ? null : bays[idx].member_no),
                    current_user_name: (bayObj.member_name as string) || (bayObj.user_name as string) || (data.user_name as string) || (newStatus === 'AVAILABLE' ? null : bays[idx].current_user_name),
                    end_time: (bayObj.end_time as string) || (data.end_time as string) || (newStatus === 'AVAILABLE' ? null : bays[idx].end_time),
                    end_epoch_ms: (bayObj.end_epoch_ms as number) ?? (data.end_epoch_ms as number) ?? (newStatus === 'AVAILABLE' ? null : bays[idx].end_epoch_ms),
                    server_epoch_ms: (data.server_epoch_ms as number) || (bayObj.server_epoch_ms as number) || Date.now(),
                    prepare_expired_epoch_ms: (bayObj.prepare_expired_epoch_ms as number) ?? (data.prepare_expired_epoch_ms as number) ?? (newStatus !== 'PREPARE' ? null : bays[idx].prepare_expired_epoch_ms),
                    duration_min: newStatus === 'AVAILABLE' ? null : nextDur,
                    minutes_left: (bayObj.minutes_left as number) ?? (newStatus === 'AVAILABLE' ? 0 : (nextDur ?? bays[idx].minutes_left)),
                    is_paused: nextPaused,
                    lock_terminal_id: (data.terminal_id as string) || (bayObj.lock_terminal_id as string) || (newStatus === 'AVAILABLE' ? null : bays[idx].lock_terminal_id),
                    hardware_status: (bayObj.hardware_status as string) ?? (data.hardware_status as string) ?? bays[idx].hardware_status,
                    config_json: (bayObj.config_json as string) ?? (data.config_json as string) ?? bays[idx].config_json,
                    ball_box_detected: (bayObj.ball_box_detected as boolean) ?? (data.ball_box_detected as boolean) ?? bays[idx].ball_box_detected,
                    ball_box_status: (bayObj.ball_box_status as string) ?? (data.ball_box_status as string) ?? bays[idx].ball_box_status,
                    error_code: nextErrorCode,
                    error_msg: (bayObj.error_msg as string) ?? (data.error_msg as string) ?? bays[idx].error_msg,
                    error_short_label: (bayObj.error_short_label as string) ?? (data.error_short_label as string) ?? bays[idx].error_short_label,
                    error_action_hint: (bayObj.error_action_hint as string) ?? (data.error_action_hint as string) ?? bays[idx].error_action_hint,
                  };
                }
                setBaysStorageIfChanged(bays);
                this.bayUpdateListeners.forEach(listener => listener(bays[idx]));
              }
            }

            // global_pause: 전체 볼회수 일시정지/해제 동기화
            if (eventType === 'global_pause') {
              const pausedFlag = Boolean(data.is_paused ?? data.paused);
              const bays = safeParseStorageArray<Bay>('LM_BAYS');
              let changed = false;
              for (let i = 0; i < bays.length; i++) {
                bays[i] = applyGlobalPauseToBaySnapshot(bays[i], pausedFlag);
                this.bayUpdateListeners.forEach(listener => listener(bays[i]));
                changed = true;
              }
              if (changed) setBaysStorageIfChanged(bays);
            }

            // bay_release: 종료된 타석 AVAILABLE 복원 (선점 해제 시 실제 이용 중인 타석 덮어쓰기 방어)
            if (eventType === 'bay_release') {
              const bays = safeParseStorageArray<Bay>('LM_BAYS');
              const bayNos = (data.bay_nos as number[]) || (data.bay_no ? [data.bay_no as number] : []);
              let changed = false;
              for (const bNo of bayNos) {
                const idx = bays.findIndex(b => Number(b.bay_no) === Number(bNo));
                if (idx !== -1) {
                  const hasActiveSession = ['OCCUPIED', 'PREPARE', 'USE'].includes(bays[idx].status) && Boolean(bays[idx].current_user_name || bays[idx].end_time);
                  if (data.terminal_id && hasActiveSession) {
                    bays[idx].lock_terminal_id = null;
                    bays[idx].lock_expired_at = null;
                  } else {
                    bays[idx].status = 'AVAILABLE';
                    bays[idx].member_no = null;
                    bays[idx].current_user_name = null;
                    bays[idx].end_time = null;
                    bays[idx].end_epoch_ms = undefined;
                    bays[idx].prepare_expired_epoch_ms = null;
                    bays[idx].minutes_left = undefined;
                    bays[idx].is_paused = false;
                    bays[idx].lock_terminal_id = null;
                    bays[idx].lock_expired_at = null;
                  }
                  this.bayUpdateListeners.forEach(listener => listener(bays[idx]));
                  changed = true;
                }
              }
              if (changed) setBaysStorageIfChanged(bays);
            }

            // SMART_CHECKIN_DETECTED / nfc_tag / ble_tag: 실시간 NFC/BLE 리더기 및 스마트 체크인 푸시 이벤트 전달
            if (
              eventType === 'SMART_CHECKIN_DETECTED' ||
              eventType === 'nfc_tag' ||
              eventType === 'ble_tag' ||
              eventType === 'smart_auth'
            ) {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('lm-nfc-tag', { detail: data }));
              }
            }
          } catch (e) {
            console.warn('[WS-Kiosk] 메시지 파싱 실패:', e);
          }
        };

        socket.onclose = (evt) => {
          // Why(NP-09): 이미 교체된 구 소켓의 지연 onclose는 신규 소켓 Ping·재연결 상태를 건드리지 않는다.
          if (this.ws !== socket) {
            return;
          }
          this.clearWsPingTimer();
          this.ws = null;
          // Why: 엣지 부팅·초기 동기화 직후 일시적 인증 경합(1008)으로 소켓이 영구 단절되면
          // 키오스크 재부팅 전까지 실시간 타석·카탈로그 갱신이 마비되므로 저주파 백오프(30s→60s)로 자동 복구한다.
          if (this.bayUpdateListeners.length > 0) {
            const delayMs = computeKioskWsReconnectDelayMs(evt.code, this.ws1008RetryCount);
            if (evt.code === 1008) {
              this.ws1008RetryCount += 1;
            }
            console.warn(
              `[WS-Kiosk] 연결 해제됨 (code=${evt.code}). ${Math.round(delayMs / 1000)}초 후 자동 재연결 시도...`
            );
            if (this.wsReconnectTimer) {
              clearTimeout(this.wsReconnectTimer);
            }
            this.wsReconnectTimer = setTimeout(connect, delayMs);
          }
        };

        socket.onerror = () => {
          // 새로고침이나 네트워크 재연결 시 자연스러운 이벤트이므로 콘솔 빨간 에러 노이즈 억제
        };
      } catch (e) {
        if (this.bayUpdateListeners.length > 0) {
          if (this.wsReconnectTimer) {
            clearTimeout(this.wsReconnectTimer);
          }
          this.wsReconnectTimer = setTimeout(connect, 3000);
        }
      }
    };

    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function' &&
      !this.wsOnlineListener
    ) {
      this.wsOnlineListener = () => {
        if (this.bayUpdateListeners.length > 0 && (!this.ws || this.ws.readyState > WebSocket.OPEN)) {
          this.ws1008RetryCount = 0;
          if (this.wsReconnectTimer) {
            clearTimeout(this.wsReconnectTimer);
            this.wsReconnectTimer = null;
          }
          connect();
        }
      };
      window.addEventListener('online', this.wsOnlineListener);
    }

    connect();

    // Cleanup 함수 반환 (전역 소켓 보존 및 구독 리스너만 해제)
    return () => {
      this.bayUpdateListeners = this.bayUpdateListeners.filter(l => l !== onBayUpdate);
      if (onMessage) {
        this.wsMessageListeners = this.wsMessageListeners.filter(l => l !== onMessage);
      }
      if (this.bayUpdateListeners.length === 0) {
        this.clearWsPingTimer();
        this.ws1008RetryCount = 0;
        if (
          this.wsOnlineListener &&
          typeof window !== 'undefined' &&
          typeof window.removeEventListener === 'function'
        ) {
          window.removeEventListener('online', this.wsOnlineListener);
          this.wsOnlineListener = null;
        }
        if (this.wsReconnectTimer) {
          clearTimeout(this.wsReconnectTimer);
          this.wsReconnectTimer = null;
        }
        if (this.ws) {
          this.ws.onopen = null;
          this.ws.onmessage = null;
          this.ws.onclose = null;
          this.ws.onerror = null;
          this.ws.close();
          this.ws = null;
        }
      }
    };
  }

  // =========================================================================
  // [Phase 2: MW-1] Edge DB 오프라인 모드 전용 — 미들웨어 직접 HTTP 호출
  // 백엔드 서버가 다운된 상태에서도 타석 하드웨어를 가동합니다.
  // =========================================================================
  async activateMiddlewareDirect(bayNo: number, durationMin: number, memberName: string = '손님'): Promise<boolean> {
    const safeBayNo = Math.floor(Number(bayNo));
    const safeDurationMin = Number.isFinite(Number(durationMin)) ? Math.max(0, Math.floor(Number(durationMin))) : 0;
    if (!Number.isFinite(safeBayNo) || safeBayNo <= 0 || safeDurationMin <= 0) {
      return false;
    }
    if (isDemoEnvironment()) {
      return true;
    }

    const endTime = new Date();
    endTime.setMinutes(endTime.getMinutes() + safeDurationMin);
    const endTimeStr = `${String(endTime.getHours()).padStart(2, '0')}:${String(endTime.getMinutes()).padStart(2, '0')}`;

    try {
      const response = await fetch(`${MIDDLEWARE_URL}/api/seat/${encodeURIComponent(String(safeBayNo))}/assign`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'X-API-Key': MIDDLEWARE_API_KEY_CLIENT
        },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          priority: 5,
          time: safeDurationMin,
          balls: 0,
          member_name: memberName,
          memberName: memberName,
          user_name: memberName,
          userName: memberName,
          product_name: `일일 타석권 ${safeDurationMin}분`,
          productName: `일일 타석권 ${safeDurationMin}분`,
          end_time: endTimeStr,
          endTime: endTimeStr
        })
      });
      
      if (response.ok) {
        console.log(`[MW-Direct] Bay ${bayNo} 미들웨어 직접 가동 성공`);
        return true;
      }
      console.warn(`[MW-Direct] Bay ${bayNo} 미들웨어 응답 오류: ${response.status}`);
      return false;
    } catch (err) {
      console.error(`[MW-Direct] Bay ${bayNo} 미들웨어 연결 실패:`, err);
      return false;
    }
  }

  private generateKioskTraceId(): string {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `kiosk-${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
      }
    } catch {
      // Fallback to random hex
    }
    return `kiosk-${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
  }

  // [Security Layer 2] 단말기 시큐어 헤더 공통 생성기
  // Why: Fetch Headers는 대소문자 다른 동일 키('x-store-cd' + 'X-Store-CD')를 쉼표로 병합("S_001, S_001")하므로
  //      additionalHeaders를 소문자 키 기준으로 병합해 중복 헤더 오염(401)을 원천 차단한다.
  getSecureHeaders(additionalHeaders: Record<string, string> = {}): Record<string, string> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const settings = getKioskSettings();
    const traceId =
      additionalHeaders['x-trace-id'] ||
      additionalHeaders['X-Trace-ID'] ||
      this.generateKioskTraceId();
    const caller =
      additionalHeaders['x-caller'] ||
      additionalHeaders['X-Caller'] ||
      'KIOSK';
    const baseHeaders: Record<string, string> = {
      'x-store-cd': this.getStoreCd(),
      'x-terminal-id': this.getTerminalId(),
      'x-device-id': settings?.deviceId || 'dev-3',
      ...(settings?.deviceKey ? { 'x-device-key': settings.deviceKey } : {}),
      'x-kiosk-min-gap': String(settings?.minGapMinutes ?? 60),
      'x-timestamp': timestamp,
      'x-trace-id': traceId,
      'x-caller': caller,
    };
    const merged: Record<string, string> = { ...baseHeaders };
    for (const [k, v] of Object.entries(additionalHeaders)) {
      const lower = k.toLowerCase();
      if (lower in merged) {
        delete merged[lower];
      }
      merged[k] = v;
    }
    return merged;
  }

  // 네트워크 헬스 체크 및 미설정 기기 최초 가맹점(store_cd) 자동 프로비저닝 (설정 완료 지점 코드 덮어쓰기 원천 차단)
  async checkConnection(): Promise<boolean> {
    if (isDemoEnvironment()) {
      this.isOnline = true;
      return true;
    }

    try {
      const persistedLmStore =
        typeof localStorage !== 'undefined' ? (localStorage.getItem('LM_STORE_CD') || '').trim() : '';
      const rawSettingsJson =
        typeof localStorage !== 'undefined' ? localStorage.getItem('lm-kiosk-settings') : null;
      const currentResolvedStore = this.getStoreCd();
      const hasExplicitStore =
        Boolean(persistedLmStore) ||
        (Boolean(rawSettingsJson) && Boolean(currentResolvedStore) && currentResolvedStore !== 'H01-SE-001');
      const targetUrl = hasExplicitStore
        ? `${this.getBaseUrl()}/store?store_cd=${encodeURIComponent(currentResolvedStore)}`
        : `${this.getBaseUrl()}/store`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(targetUrl, {
        method: 'GET',
        headers: hasExplicitStore
          ? this.getSecureHeaders()
          : {
              'x-terminal-id': this.getTerminalId(),
            },
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (res.ok) {
        this.isOnline = true;
        try {
          const data = (await res.clone().json()) as Record<string, unknown>;
          const serverStoreCd = typeof data?.store_cd === 'string' ? data.store_cd.trim() : '';
          if (serverStoreCd) {
            if (!hasExplicitStore) {
              setLocalStorageIfChanged('LM_STORE_CD', serverStoreCd);
              setStoreInfoStorageIfChanged(data);
              saveKioskSettings({ storeCode: serverStoreCd }, { syncRemote: false });
              void hydrateKioskDeviceSettingsFromServer();
            } else if (serverStoreCd === currentResolvedStore) {
              // Why: checkConnection()(/api/store)은 5~10초마다 호출되므로 이미 LM_STORE_INFO 캐시가
              // 채워진 경우 이종 스키마(PublicStoreInfoResponse)로 KioskStoreInfoResponse를 덮어쓰는 핑퐁을 방지
              const cachedStore = safeParseStorageObject<Record<string, unknown>>('LM_STORE_INFO');
              if (!cachedStore.store_cd || cachedStore.store_cd !== serverStoreCd) {
                setStoreInfoStorageIfChanged(data);
              }
            }
          }
        } catch {
          // ignore json parse error
        }
        return true;
      }
      this.isOnline = false;
      return false;
    } catch {
      this.isOnline = false;
      return false;
    }
  }

  /**
   * 🛡️ [Layer 1: Pre-Flight Gate]
   * 실물 카드 결제 단말기를 깨우기 직전 백엔드 서버와 통신 가능한지 검증합니다.
   * 일시적 패킷 유실에 대비해 짧은 간격으로 최대 2회 확인하며,
   * 서버가 완전 단절된 상태라면 카드를 긁기 전에 결제를 사전 차단합니다.
   */
  async verifyBackendReadyForPayment(): Promise<{ ready: boolean; message?: string }> {
    if (isDemoEnvironment()) {
      return { ready: true };
    }
    const storeCd = this.getStoreCd();
    for (let i = 0; i < 2; i++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        PAYMENT_RESILIENCE_CONFIG.PREFLIGHT_TIMEOUT_MS
      );
      try {
        const res = await fetch(`${this.getBaseUrl()}/store?store_cd=${encodeURIComponent(storeCd)}`, {
          method: 'GET',
          headers: this.getSecureHeaders(),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (res.ok) {
          this.isOnline = true;
          return { ready: true };
        }
      } catch {
        clearTimeout(timeoutId);
      }
      if (i === 0) {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    this.isOnline = false;
    return {
      ready: false,
      message: '현재 매장 서버와 통신이 원활하지 않아 결제를 시작할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    };
  }

  // 가맹점 상호명 및 동적 체크인 정책 종합 정보 조회 (Local Fallback 포함)
  async getStoreInfo(): Promise<KioskStoreInfo> {
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    if (isConnected) {
      try {
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/store-info?store_cd=${encodeURIComponent(this.getStoreCd())}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          const data = await res.json();
          setStoreInfoStorageIfChanged(data as Record<string, unknown>);
          if (data.meta_data) {
            this.resolveKioskFaceTerminalIp(data.meta_data);
          }
          const resolvedTel = data.phone_no || data.tel || data.tel_no || '02-450-4500';
          const resolvedCeo = data.owner_nm || data.owner_name || data.ceo_name || data.ceo_nm || '';
          const resolvedBizNo = data.biz_no || data.biz_reg_no || data.business_no || '';
          const parsedMetaRaw =
            typeof data.meta_data === 'string'
              ? (() => {
                  try {
                    return JSON.parse(data.meta_data) as unknown;
                  } catch {
                    return {};
                  }
                })()
              : data.meta_data;
          const parsedMeta: Record<string, unknown> =
            parsedMetaRaw && typeof parsedMetaRaw === 'object' && !Array.isArray(parsedMetaRaw)
              ? (parsedMetaRaw as Record<string, unknown>)
              : {};
          const todayOp =
            parsedMeta.today_operation && typeof parsedMeta.today_operation === 'object' && !Array.isArray(parsedMeta.today_operation)
              ? (parsedMeta.today_operation as Record<string, unknown>)
              : {};
          const baseOp =
            parsedMeta.operation && typeof parsedMeta.operation === 'object' && !Array.isArray(parsedMeta.operation)
              ? (parsedMeta.operation as Record<string, unknown>)
              : {};
          const explicitTopOrder =
            typeof (data.bay_number_order ?? data.bayNumberOrder) === 'string' &&
            String(data.bay_number_order ?? data.bayNumberOrder).trim()
              ? normalizeBayNumberOrder(data.bay_number_order ?? data.bayNumberOrder)
              : undefined;
          const resolvedBayOrder =
            explicitTopOrder ?? extractBayNumberOrderFromMeta(parsedMeta) ?? undefined;
          if (resolvedBayOrder && getKioskSettings().bayNumberOrder !== resolvedBayOrder) {
            saveKioskSettings({ bayNumberOrder: resolvedBayOrder }, { syncRemote: false });
          }
          const resolvedOpenTime = String(data.open_time || todayOp.open_time || baseOp.open_time || '06:00');
          const resolvedCloseTime = String(data.close_time || todayOp.close_time || baseOp.close_time || '23:00');
          const resolvedIs24h = Boolean(
            data.is_24h ?? todayOp.is_24h ?? baseOp.is_24h ?? (resolvedOpenTime === '00:00' && resolvedCloseTime === '23:59')
          );
          const resolvedIsClosed = Boolean(data.is_closed ?? todayOp.is_closed ?? false);
          const resolvedClosedReason = (data.closed_reason ?? todayOp.closed_reason ?? null) as string | null;
          const resolvedPrepareMin =
            typeof data.prepare_time_min === 'number' && Number.isFinite(data.prepare_time_min) && data.prepare_time_min >= 0
              ? Math.floor(data.prepare_time_min)
              : 3;
          return {
            store_cd: data.store_cd || this.getStoreCd(),
            store_nm: data.store_nm || 'SGM Golf Academy',
            checkin_policy: data.checkin_policy || 'CHECKIN_REQUIRED',
            address: data.address || '서울특별시 광진구 워커힐로 177',
            tel: resolvedTel,
            tel_no: resolvedTel,
            biz_no: resolvedBizNo,
            biz_reg_no: data.biz_reg_no || resolvedBizNo || undefined,
            business_no: data.business_no || resolvedBizNo || undefined,
            ceo_name: resolvedCeo,
            owner_nm: resolvedCeo,
            owner_name: data.owner_name || resolvedCeo || undefined,
            ceo_nm: resolvedCeo,
            open_time: resolvedOpenTime,
            close_time: resolvedCloseTime,
            is_24h: resolvedIs24h,
            is_closed: resolvedIsClosed,
            closed_reason: resolvedClosedReason,
            break_start: (data.break_start ?? todayOp.break_start ?? baseOp.break_start ?? null) as string | null,
            break_end: (data.break_end ?? todayOp.break_end ?? baseOp.break_end ?? null) as string | null,
            break_times: normalizeKioskBreakTimes(
              Array.isArray(data.break_times)
                ? data.break_times
                : (Array.isArray(todayOp.break_times) ? todayOp.break_times : baseOp.break_times),
              (data.break_start ?? todayOp.break_start ?? baseOp.break_start ?? null) as string | null,
              (data.break_end ?? todayOp.break_end ?? baseOp.break_end ?? null) as string | null
            ),
            prepare_time_min: resolvedPrepareMin,
            logo_url: data.logo_url || undefined,
            photo_url: data.photo_url || undefined,
            bay_number_order: resolvedBayOrder,
            operation_mode:
              String(data.operation_mode || baseOp.operation_mode || 'STANDARD').trim().toUpperCase() === 'BALL_DISPENSER'
                ? 'BALL_DISPENSER'
                : 'STANDARD',
            monitoring_mode:
              String(baseOp.monitoring_mode || 'LIVE').trim().toUpperCase() === 'TEST'
                ? 'TEST'
                : 'LIVE',
            dispenser_location_label:
              typeof (parsedMeta.dispenser as { location_label?: unknown } | undefined)?.location_label === 'string' &&
              String((parsedMeta.dispenser as { location_label?: string }).location_label).trim()
                ? String((parsedMeta.dispenser as { location_label?: string }).location_label).trim().slice(0, 40)
                : undefined,
            meta_data: data.meta_data,
            today_self_service: (data.today_self_service ?? parsedMeta.today_self_service ?? null) as KioskTodaySelfServiceSummary | null,
          };
        }
      } catch (err) {
        console.warn('Backend getStoreInfo failed, using local cache:', err);
      }
    }
    // Offline Fallback
    const activeStoreCd = this.getStoreCd();
    const rawCached = safeParseStorageObject('LM_STORE_INFO') as {
      store_cd?: string;
      phone_no?: string;
      tel?: string;
      tel_no?: string;
      owner_nm?: string;
      owner_name?: string;
      ceo_name?: string;
      ceo_nm?: string;
      biz_no?: string;
      biz_reg_no?: string;
      business_no?: string;
      store_nm?: string;
      checkin_policy?: string;
      address?: string;
      open_time?: string;
      close_time?: string;
      is_24h?: boolean;
      is_closed?: boolean;
      closed_reason?: string | null;
      break_start?: string | null;
      break_end?: string | null;
      break_times?: KioskBreakTimeSlot[];
      prepare_time_min?: number;
      logo_url?: string;
      photo_url?: string;
      bay_number_order?: string;
      bayNumberOrder?: string;
      operation_mode?: string;
      meta_data?: Record<string, unknown>;
      today_self_service?: KioskTodaySelfServiceSummary | null;
    };
    // Why([H-05] + [AUD-M05]): 매장 전환 직후 오프라인 폴백 시 타 매장 또는 store_cd 누락 손상 LM_STORE_INFO의
    // BALL_DISPENSER/TEST 누수를 Fail-Closed 차단한다.
    const cachedStoreCd = String(rawCached.store_cd || '').trim();
    const cached =
      !isJungwonDemoPreset() &&
      activeStoreCd &&
      (!cachedStoreCd || cachedStoreCd !== String(activeStoreCd).trim())
        ? ({} as typeof rawCached)
        : rawCached;
    const fallbackTel = cached.phone_no || cached.tel || cached.tel_no || '1566-8705';
    const fallbackCeo = cached.owner_nm || cached.owner_name || cached.ceo_name || cached.ceo_nm || '대표이사';
    const fallbackBizNo = cached.biz_no || cached.biz_reg_no || cached.business_no || '721-81-04039';
    const cachedOpenTime = cached.open_time || '06:00';
    const cachedCloseTime = cached.close_time || '23:00';
    const cachedBayOrder =
      (typeof (cached.bay_number_order ?? cached.bayNumberOrder) === 'string' &&
      String(cached.bay_number_order ?? cached.bayNumberOrder).trim()
        ? normalizeBayNumberOrder(cached.bay_number_order ?? cached.bayNumberOrder)
        : undefined) ?? extractBayNumberOrderFromMeta(cached.meta_data);
    return {
      store_cd: cached.store_cd || this.getStoreCd(),
      store_nm: cached.store_nm || '골포스 강남 1호점 (체험관)',
      checkin_policy: cached.checkin_policy || 'CHECKIN_REQUIRED',
      address: cached.address || '서울특별시 강남구 테헤란로 123',
      tel: fallbackTel,
      tel_no: fallbackTel,
      biz_no: fallbackBizNo,
      biz_reg_no: cached.biz_reg_no || fallbackBizNo,
      business_no: cached.business_no || fallbackBizNo,
      ceo_name: fallbackCeo,
      owner_nm: fallbackCeo,
      owner_name: cached.owner_name || fallbackCeo,
      ceo_nm: fallbackCeo,
      open_time: cachedOpenTime,
      close_time: cachedCloseTime,
      is_24h: Boolean(cached.is_24h ?? (cachedOpenTime === '00:00' && cachedCloseTime === '23:59')),
      is_closed: Boolean(cached.is_closed ?? false),
      closed_reason: cached.closed_reason ?? null,
      break_start: cached.break_start ?? null,
      break_end: cached.break_end ?? null,
      break_times: normalizeKioskBreakTimes(
        Array.isArray(cached.break_times)
          ? cached.break_times
          : (cached.meta_data && typeof cached.meta_data === 'object'
              ? (cached.meta_data as { operation?: { break_times?: unknown } }).operation?.break_times
              : undefined),
        cached.break_start ?? null,
        cached.break_end ?? null
      ),
      prepare_time_min:
        typeof cached.prepare_time_min === 'number' && Number.isFinite(cached.prepare_time_min) && cached.prepare_time_min >= 0
          ? Math.floor(cached.prepare_time_min)
          : 3,
      logo_url: cached.logo_url || undefined,
      photo_url: cached.photo_url || undefined,
      bay_number_order: cachedBayOrder,
      operation_mode:
        String(
          cached.operation_mode ||
            (cached.meta_data && typeof cached.meta_data === 'object'
              ? (cached.meta_data as { operation?: { operation_mode?: string } }).operation?.operation_mode
              : '') ||
            'STANDARD'
        )
          .trim()
          .toUpperCase() === 'BALL_DISPENSER'
          ? 'BALL_DISPENSER'
          : 'STANDARD',
      monitoring_mode:
        cached.meta_data &&
        typeof cached.meta_data === 'object' &&
        String((cached.meta_data as { operation?: { monitoring_mode?: unknown } }).operation?.monitoring_mode || 'LIVE')
          .trim()
          .toUpperCase() === 'TEST'
          ? 'TEST'
          : 'LIVE',
      dispenser_location_label:
        cached.meta_data && typeof cached.meta_data === 'object'
          ? (() => {
              const rawLbl = (cached.meta_data as { dispenser?: { location_label?: unknown } }).dispenser?.location_label;
              return typeof rawLbl === 'string' && rawLbl.trim() ? rawLbl.trim().slice(0, 40) : undefined;
            })()
          : undefined,
      meta_data: cached.meta_data || { integration: { face_terminal_yn: true } },
      today_self_service: cached.today_self_service ?? null,
    };
  }

  // 동적 키오스크 시스템 설정 (메뉴 On/Off 및 구역 매칭) 조회
  async getKioskSystemSettings(): Promise<KioskSystemSettingsResponse | null> {
    if (isDemoEnvironment()) return null;
    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/config?store_cd=${encodeURIComponent(this.getStoreCd())}`, {
        headers: this.getSecureHeaders()
      });
      if (res.ok) {
        const data = (await res.json()) as KioskSystemSettingsResponse | null;
        return data || null;
      }
    } catch (err) {
      console.warn('Failed to fetch kiosk system settings:', err);
    }
    return null;
  }

  async getStoreName(): Promise<string> {
    const info = await this.getStoreInfo();
    return info.store_nm;
  }

  async getCheckinPolicy(): Promise<string> {
    const info = await this.getStoreInfo();
    return info.checkin_policy;
  }

  // 공용 단말기 세션 종료 시 운영 모드 잔류 회원 PII 캐시 소거 (H-07)
  clearLocalMemberPiiCache(): void {
    if (isDemoEnvironment()) return;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('LM_MEMBERS');
      }
    } catch {
      // ignore storage access errors
    }
  }

  // 1. 회원 조회 (QR 또는 휴대폰 번호)
  async getMember(query: string): Promise<Member | null> {
    const strictOnline = isStrictOnlineStoreRuntime();
    const isConnected = isDemoEnvironment() ? false : (strictOnline ? true : await this.checkConnection());
    console.log(`[LM_KIOSK] Auth Query: "${maskAuthQueryForLog(query)}". Network Connection: ${isConnected ? 'ONLINE' : 'OFFLINE(EdgeDB)'}`);
    
    // Normalize QR/NFC/BLE prefix if present (e.g. GOLFOS_MEMBER_M260501 / GOLFOS-QR:M260501:A7K9M2 / QR-M260501 -> M260501)
    const rawTrimmed = query.trim();
    const seededQrMatch = rawTrimmed.match(/^(?:GOLFOS[-_]?QR|QR):(.+):([A-Za-z0-9]{4,16})$/i);
    const normalizedQuery = seededQrMatch
      ? seededQrMatch[1].trim()
      : rawTrimmed
          .replace(/^(GOLFOS[-_]?MEMBER[-_:]?|GOLFOS[-_]?QR[-_:]?|QR[-_:]|MEMBER[-_:]|NFC[-_:]|UID[-_:])/i, '')
          .trim();
    const searchTarget = normalizedQuery || rawTrimmed;

    if (isConnected) {
      let duplicateErr: Error | null = null;
      try {
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/member?store_cd=${encodeURIComponent(this.getStoreCd())}&query=${encodeURIComponent(searchTarget)}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          const member = await res.json();
          if (member) {
            // Why(H-07): 공용 키오스크 운영 환경에서는 비마스킹 고객 PII(성명·전화번호)를 localStorage['LM_MEMBERS']에 영구 누적하지 않는다.
            if (isDemoEnvironment()) {
              try {
                const cached = safeReadLocalJsonArray<Member>('LM_MEMBERS');
                const idx = cached.findIndex(m => m.member_no === member.member_no);
                if (idx >= 0) cached[idx] = { ...cached[idx], ...member };
                else cached.push(member);
                safeWriteLocalJson('LM_MEMBERS', cached);
              } catch {
                // ignore cache write error
              }
            }
            return member as Member;
          }
          return null;
        } else if (res.status === 409) {
          const errData = await res.json().catch(() => ({ detail: '동일한 번호를 사용하는 회원이 2명 이상 존재합니다. 본인 계정을 선택해 주세요.' }));
          const msg = typeof errData.detail === 'string'
            ? errData.detail
            : (errData.detail?.message || '동일한 번호를 사용하는 회원이 2명 이상 존재합니다. 본인 계정을 선택해 주세요.');
          duplicateErr = Object.assign(new Error(msg), {
            duplicate: true,
            status: 409,
            message: msg,
            code: errData.code || errData.detail?.code,
            candidates: errData.candidates || errData.detail?.candidates,
          });
        } else if (res.status === 403) {
          const errData = await res.json().catch(() => ({ detail: '현재 휴면 또는 이용 제한 상태인 회원입니다. 프런트 데스크에 문의해 주세요.' }));
          const msg = typeof errData.detail === 'string'
            ? errData.detail
            : '현재 휴면 또는 이용 제한 상태인 회원입니다. 프런트 데스크에 문의해 주세요.';
          duplicateErr = Object.assign(new Error(msg), {
            inactive: true,
            status: 403,
            message: msg,
          });
        } else if (res.status === 400) {
          const errData = await res.json().catch(() => ({ detail: '휴대폰 번호 뒷 8자리(010 제외) 또는 전체 11자리를 입력해 주세요.' }));
          const msg = typeof errData.detail === 'string'
            ? errData.detail
            : (errData.detail?.message || '휴대폰 번호 뒷 8자리(010 제외) 또는 전체 11자리를 입력해 주세요.');
          duplicateErr = Object.assign(new Error(msg), {
            status: 400,
            message: msg,
          });
        } else if (res.status === 404) {
          return null;
        } else if (res.status === 401 || res.status === 422 || res.status === 429) {
          // Why([H-02]): 기기키 불일치(401)·입력 검증(422)·레이트 리밋(429)을 빈 EdgeDB(LM_MEMBERS=[]) 폴백으로
          // 넘기면 정회원이 "미등록 회원"으로 오분류되므로 명시적 상태코드 예외로 전파한다.
          const errData = await res.json().catch(() => ({}));
          const fallbackMsg =
            res.status === 401
              ? '키오스크 기기 인증(X-Device-Key)이 유효하지 않습니다. 카운터에 문의해 주세요.'
              : res.status === 429
                ? '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'
                : '회원 조회 입력값이 올바르지 않습니다.';
          const msg = extractFastApiErrorMessage(errData, fallbackMsg);
          duplicateErr = Object.assign(new Error(msg), {
            status: res.status,
            authError: res.status === 401,
            message: msg,
          });
        } else if (res.status >= 500) {
          // Why(K5/H-07): 비데모 온라인 조회에서 백엔드 5xx를 빈 LM_MEMBERS로 폴백하면
          //               서버 장애(503)가 "등록되지 않은 회원"으로 오안내되므로 즉시 통신 오류로 전파한다.
          duplicateErr = Object.assign(new Error('서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.'), {
            status: 503,
            networkError: true,
            message: '서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.',
          });
        } else if (!isDemoEnvironment() && res.status >= 400) {
          const errData = await res.json().catch(() => ({}));
          const msg = extractFastApiErrorMessage(errData, `회원 조회 중 오류가 발생했습니다. (HTTP ${res.status})`);
          duplicateErr = Object.assign(new Error(msg), {
            status: res.status,
            message: msg,
          });
        }
      } catch (err) {
        console.error('Backend member query failed. Falling back to EdgeDB:', err);
        if (strictOnline) {
          duplicateErr = Object.assign(new Error('서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.'), {
            status: 503,
            networkError: true,
            message: '서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.',
          });
        }
      }
      if (duplicateErr) {
        throw duplicateErr;
      }
    }

    // Edge DB 모드
    const members = safeReadLocalJsonArray<Member>('LM_MEMBERS');
    const cleanSearch = searchTarget.replace(/[^0-9]/g, '');
    const parseValidYmd8 = (raw: unknown): string | null => {
      if (typeof raw !== 'string') return null;
      const text = raw.trim();
      if (!text) return null;
      let ymd8: string | null = null;
      const sepMatch = text.match(/^(\d{4})[-./](\d{2})[-./](\d{2})(?:$|[T\s])/);
      if (sepMatch) {
        ymd8 = `${sepMatch[1]}${sepMatch[2]}${sepMatch[3]}`;
      } else if (/^\d{8}$/.test(text)) {
        ymd8 = text;
      } else {
        return null;
      }
      const y = Number(ymd8.slice(0, 4));
      const m = Number(ymd8.slice(4, 6));
      const d = Number(ymd8.slice(6, 8));
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
        return null;
      }
      return ymd8;
    };
    const isFutureScheduledPauseMember = (m: Member): boolean => {
      const st = String(m.status_cd || '').trim().toUpperCase();
      if (st !== '20' && st !== 'PAUSED' && st !== 'PAUSE') return false;
      const mRecord = m as Member & { meta_data?: unknown; pause_start_dt?: unknown };
      let rawPs: unknown = mRecord.pause_start_dt;
      if (!rawPs && mRecord.meta_data) {
        let cur: unknown = mRecord.meta_data;
        for (let depth = 0; depth < 3; depth += 1) {
          if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
            rawPs = (cur as Record<string, unknown>).pause_start_dt;
            break;
          }
          if (typeof cur === 'string') {
            try {
              cur = JSON.parse(cur);
              continue;
            } catch {
              break;
            }
          }
          break;
        }
      }
      const ps8 = parseValidYmd8(rawPs);
      if (!ps8) return false;
      const today8 = TimeMaster.getKstYmd(TimeMaster.getSyncedDate()).replace(/-/g, '');
      return today8 < ps8;
    };
    const isMemberActive = (m: Member): boolean =>
      (!m.status_cd || m.status_cd === '10' || m.status_cd === 'ACTIVE' || isFutureScheduledPauseMember(m)) &&
      m.use_yn !== 'N' &&
      !m.deleted_at;

    // 1순위: 회원번호 정확 일치 (영숫자/숫자 회원번호 최우선 — 활성 회원 우선, 비활성 회원만 매칭 시 403 차단)
    const activeExactNo = members.find(
      m => isMemberActive(m) && m.member_no.toUpperCase() === searchTarget.toUpperCase()
    );
    if (activeExactNo) return activeExactNo;

    const inactiveExactNo = members.find(
      m => !isMemberActive(m) && m.member_no.toUpperCase() === searchTarget.toUpperCase()
    );
    if (inactiveExactNo) {
      const msg = '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.';
      throw Object.assign(new Error(msg), { inactive: true, status: 403, message: msg });
    }

    // 순수 숫자 검색 시 최소 8자리(010 제외 8자리 또는 01X 포함 10~11자리) 강제 — 4~7자리 도용 원천 차단
    if (/^[0-9-]+$/.test(searchTarget.trim())) {
      const isValidFullPhone = cleanSearch.startsWith('01') && cleanSearch.length >= 10 && cleanSearch.length <= 11;
      const isValidSuffix8 = !cleanSearch.startsWith('01') && cleanSearch.length === 8;
      if (!isValidFullPhone && !isValidSuffix8) {
        const msg = '타인 회원권 도용 방지를 위해 휴대폰 번호는 최소 8자리(010 제외) 이상 입력해 주세요.';
        throw Object.assign(new Error(msg), { status: 400, message: msg });
      }

      const matchPhone = (m: Member): boolean => {
        const mHp = (m.hp || '').replace(/[^0-9]/g, '');
        if (!mHp) return false;
        return isValidFullPhone ? mHp === cleanSearch : mHp.endsWith(cleanSearch);
      };

      const activeHpMatches = members.filter(m => isMemberActive(m) && matchPhone(m));

      if (activeHpMatches.length > 1) {
        const maskCandidateHp = (rawHp?: string): string => {
          const digits = String(rawHp || '').replace(/[^0-9]/g, '');
          if (digits.length >= 10) {
            return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
          }
          if (digits.length >= 4) {
            return `***-****-${digits.slice(-4)}`;
          }
          return '***-****-****';
        };
        const msg = `동일한 번호를 사용하는 회원이 ${activeHpMatches.length}명 있습니다. 본인 계정을 선택해 주세요.`;
        throw Object.assign(new Error(msg), {
          duplicate: true,
          status: 409,
          message: msg,
          code: 'DUPLICATE_EXACT_PHONE',
          candidates: activeHpMatches.map(m => ({
            member_no: m.member_no,
            member_name: m.member_name,
            masked_name: m.masked_name,
            hp: maskCandidateHp(m.hp),
            grade_cd: m.grade_cd || m.member_grade || 'GENERAL',
          })),
        });
      }
      if (activeHpMatches.length === 1) {
        return activeHpMatches[0];
      }

      const inactiveHpMatches = members.filter(m => !isMemberActive(m) && matchPhone(m));
      if (inactiveHpMatches.length > 0) {
        const msg = '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.';
        throw Object.assign(new Error(msg), { inactive: true, status: 403, message: msg });
      }
      return null;
    }

    if (searchTarget.trim().length < 2) {
      const msg = '회원 조회는 최소 2글자 이상 성함 또는 휴대폰 뒷 8자리를 입력해 주세요.';
      throw Object.assign(new Error(msg), { status: 400, message: msg });
    }

    const found = members.find(m => isMemberActive(m) && m.member_name === searchTarget);

    return found || null;
  }

  async getMemberByHp(hp: string): Promise<Member | null> {
    return this.getMember(hp);
  }

  // 1-B. 약관 정보 조회 (개인정보 및 마케팅 약관 — 매장 커스텀 미설정 시 빈 문자열을 반환하여 다국어 4조항 DEFAULT_TERMS 적용)
  async getTerms(): Promise<{ privacy_title: string; privacy_content: string; marketing_title: string; marketing_content: string }> {
    const defaultTitles = {
      privacy_title: "개인정보 수집 및 이용 약관",
      privacy_content: "",
      marketing_title: "마케팅 정보 수신 동의 (선택)",
      marketing_content: ""
    };

    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/public/stores/${encodeURIComponent(this.getStoreCd())}/terms`, {
        headers: this.getSecureHeaders()
      });
      if (res.ok) {
        const data = await res.json();
        return {
          privacy_title: defaultTitles.privacy_title,
          privacy_content: (data?.privacy || data?.privacy_content || "").trim(),
          marketing_title: defaultTitles.marketing_title,
          marketing_content: (data?.marketing || data?.marketing_content || "").trim()
        };
      }
    } catch {
      // Offline fallback -> MemberRegister DEFAULT_TERMS[lang]
    }
    return defaultTitles;
  }

  // 2. 타석 목록 및 상태 조회
  async getBays(): Promise<Bay[]> {
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    
    if (isConnected) {
      try {
        const res = await fetch(`${this.getBaseUrl()}/bays/`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          const rawBays = (await res.json()) as Bay[];
          const bayList: Bay[] = rawBays.map(b => {
            const parsedFloor = parseNullableFloorNumber(b.floor_no ?? b.floor) ?? 1;
            const resolvedFloor = b.floor
              ? (normalizeFloorZoneToken(b.floor) || String(b.floor))
              : normalizeFloorZoneToken(parsedFloor);
            return {
              ...b,
              floor_no: parsedFloor,
              ...(resolvedFloor ? { floor: resolvedFloor } : {})
            };
          });
          if (bayList && bayList.length > 0 && bayList[0].server_epoch_ms) {
            TimeMaster.syncServerTime(bayList[0].server_epoch_ms);
          }
          if (Array.isArray(bayList) && bayList.length > 0) {
            setBaysStorageIfChanged(bayList);
          }
          return bayList;
        }
      } catch (err) {
        console.error('Backend getBays failed. Falling back to EdgeDB:', err);
      }
    }

    let bays = safeReadLocalJsonArray<Bay>('LM_BAYS');
    if (!Array.isArray(bays) || bays.length === 0) {
      bays = isDemoEnvironment() ? generateDefault40Bays() : [];
    }
    const now = new Date();
    
    const updatedBays = bays.map(bay => {
      if (bay.status === 'OCCUPIED' && bay.end_time) {
        const endDt = TimeMaster.parseSessionEnd(bay.end_time, now);
        if (endDt && endDt <= now) {
          return {
            ...bay,
            status: 'AVAILABLE',
            current_user_name: null,
            current_user_hp: null,
            end_time: null,
            minutes_left: undefined
          } as Bay;
        } else {
          return {
            ...bay,
            minutes_left: TimeMaster.getRemainingMinutes(bay, now)
          };
        }
      }
      return bay;
    });

    setBaysStorageIfChanged(updatedBays);
    return updatedBays;
  }

  // 3. 타석 선점 (Pre-emption) - 단일 및 다중 타석 지원
  private lastPreoccupyError: string | null = null;
  private lastPreoccupyStatus: number | null = null;
  private lastWebhookError: string | null = null;

  getLastPreoccupyError(): string | null {
    return this.lastPreoccupyError;
  }

  getLastPreoccupyStatus(): number | null {
    return this.lastPreoccupyStatus;
  }

  getLastWebhookError(): string | null {
    return this.lastWebhookError;
  }

  consumeLastPreoccupyError(): string | null {
    const msg = this.lastPreoccupyError;
    this.lastPreoccupyError = null;
    return msg;
  }

  /**
   * 타석 선점(preoccupyBay / preoccupyBays) 실패 시 백엔드 HTTP 409/400/403/422 detail 원문을 우선 반환하고,
   * 일반적인 타 단말기 선점 경합('이미 다른 고객님이 선택 중인 타석입니다.')이나 무응답 시에만 화면별 기본 안내문을 반환합니다.
   */
  resolvePreoccupyFailureMessage(
    fallbackKo: string,
    fallbackEn: string,
    lang: 'KO' | 'EN' = 'KO'
  ): string {
    const serverReason = this.consumeLastPreoccupyError();
    if (serverReason) {
      const normalized = serverReason.trim();
      if (normalized === PREOCCUPY_SERVER_DELAY_ERROR_KO) {
        return lang === 'KO'
          ? PREOCCUPY_SERVER_DELAY_ERROR_KO
          : PREOCCUPY_SERVER_DELAY_ERROR_EN;
      }
      const isGenericConflict =
        normalized === '이미 다른 고객님이 선택 중인 타석입니다.' ||
        normalized === '이미 다른 고객님께서 선택 중인 타석입니다.';
      if (!isGenericConflict) {
        return normalized;
      }
    }
    return lang === 'KO' ? fallbackKo : fallbackEn;
  }

  private extractPreoccupyErrorDetail(payload: unknown): string | null {
    if (!payload || typeof payload !== 'object') return null;
    const rec = payload as Record<string, unknown>;
    if (typeof rec.detail === 'string' && rec.detail.trim()) {
      return rec.detail.trim();
    }
    if (Array.isArray(rec.detail) && rec.detail.length > 0) {
      const first = rec.detail[0];
      if (typeof first === 'string' && first.trim()) return first.trim();
      if (first && typeof first === 'object') {
        const msg = (first as Record<string, unknown>).msg;
        if (typeof msg === 'string' && msg.trim()) return msg.trim();
      }
    }
    if (rec.detail && typeof rec.detail === 'object') {
      const detailObj = rec.detail as Record<string, unknown>;
      for (const key of ['message', 'detail', 'reason']) {
        const val = detailObj[key];
        if (typeof val === 'string' && val.trim()) return val.trim();
      }
    }
    if (rec.error && typeof rec.error === 'object') {
      const errObj = rec.error as Record<string, unknown>;
      for (const key of ['message', 'detail', 'reason']) {
        const val = errObj[key];
        if (typeof val === 'string' && val.trim()) return val.trim();
      }
    }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return rec.message.trim();
    }
    return null;
  }

  async preoccupyBay(bayNo: number): Promise<boolean> {
    return this.preoccupyBays([bayNo]);
  }

  async preoccupyBays(bayNos: number[]): Promise<boolean> {
    this.lastPreoccupyError = null;
    this.lastPreoccupyStatus = null;
    if (!bayNos || bayNos.length === 0) return false;
    // Why(A2-H01): 결제 취소 직후 동일 타석을 즉시 재선택할 때 선행 releaseBays 요청이
    //              후행 preoccupyBays 뒤에 도착해 신규 선점 락을 해제하는 레이스를 차단한다.
    const pendingReleases = Array.from(
      new Set(
        bayNos
          .map((bNo) => this.pendingBayReleasePromises.get(Number(bNo)))
          .filter((p): p is Promise<void> => Boolean(p))
      )
    );
    if (pendingReleases.length > 0) {
      await Promise.allSettled(pendingReleases);
    }
    const isConnected = !isDemoEnvironment();
    const storeCd = this.getStoreCd();
    const terminalId = this.getTerminalId();
    
    if (isConnected) {
      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/bays/preoccupy`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              bay_nos: bayNos,
              terminal_id: terminalId,
              ttl_minutes: 3
            })
          },
          {
            label: '타석 선점 요청',
            timeoutMs: PREOCCUPY_REQUEST_TIMEOUT_MS,
            retryDelaysMs: PREOCCUPY_RETRY_DELAYS_MS,
            idempotencyKey: buildAttemptIdempotencyKey(`PREOCCUPY_${storeCd}_${terminalId}_${bayNos.join('-')}`),
          }
        );
        if (res.ok) {
          this.lastPreoccupyError = null;
          this.lastPreoccupyStatus = null;
          try {
            const cachedBays = JSON.parse(localStorage.getItem('LM_BAYS') || '[]') as Bay[];
            if (Array.isArray(cachedBays) && cachedBays.length > 0) {
              const lockExpIso = new Date(Date.now() + 180_000).toISOString();
              bayNos.forEach(bNo => {
                const cIdx = cachedBays.findIndex(item => item.bay_no === bNo);
                if (cIdx !== -1 && (cachedBays[cIdx].status === 'AVAILABLE' || cachedBays[cIdx].status === 'PRE_OCCUPIED')) {
                  cachedBays[cIdx].status = 'PRE_OCCUPIED';
                  cachedBays[cIdx].lock_terminal_id = terminalId;
                  cachedBays[cIdx].lock_expired_at = lockExpIso;
                }
              });
              localStorage.setItem('LM_BAYS', JSON.stringify(cachedBays));
            }
          } catch {
            // ignore cache sync error
          }
          return true;
        }
        this.lastPreoccupyStatus = res.status;
        try {
          const errPayload: unknown = await res.json();
          this.lastPreoccupyError = this.extractPreoccupyErrorDetail(errPayload);
        } catch {
          this.lastPreoccupyError = null;
        }
        if (res.status >= 500 && !this.lastPreoccupyError) {
          this.lastPreoccupyError = PREOCCUPY_SERVER_DELAY_ERROR_KO;
        }
        if (res.status === 409 || res.status === 400 || res.status === 422 || res.status === 403 || res.status === 401) {
          console.warn(`[Preoccupy] 서버에서 타석 선점 거절 (HTTP ${res.status}): ${this.lastPreoccupyError || 'no-detail'}`);
          return false;
        }
        if (!isDemoEnvironment()) {
          return false;
        }
      } catch (err) {
        console.error('Backend preoccupy failed. Falling back to EdgeDB:', err);
        this.lastPreoccupyError = PREOCCUPY_SERVER_DELAY_ERROR_KO;
        if (!isDemoEnvironment()) {
          return false;
        }
      }
    }

    if (!isDemoEnvironment()) {
      return false;
    }

    // Edge DB 모드 (데모 환경 전용)
    const bays = JSON.parse(localStorage.getItem('LM_BAYS') || '[]') as Bay[];
    let allAvailable = true;
    const now = new Date();
    for (const bayNo of bayNos) {
      const b = bays.find(item => item.bay_no === bayNo);
      if (!b) {
        allAvailable = false;
        break;
      }
      const isMine = b.lock_terminal_id === this.getTerminalId();
      const isExpired = Boolean(b.lock_expired_at && new Date(b.lock_expired_at) < now);
      const isAvailable = b.status === 'AVAILABLE' || (b.status === 'PRE_OCCUPIED' && (isMine || isExpired));
      if (!isAvailable) {
        allAvailable = false;
        break;
      }
    }

    if (allAvailable) {
      const expires = new Date();
      expires.setMinutes(expires.getMinutes() + 3);
      
      bayNos.forEach(bayNo => {
        const idx = bays.findIndex(b => b.bay_no === bayNo);
        if (idx !== -1) {
          bays[idx].status = 'PRE_OCCUPIED';
          bays[idx].lock_terminal_id = this.getTerminalId();
          bays[idx].lock_expired_at = expires.toISOString();
        }
      });
      
      localStorage.setItem('LM_BAYS', JSON.stringify(bays));
      return true;
    }
    
    return false;
  }

  // 4. 타석 선점 해제 (Release) - 단일 및 다중 타석 지원
  async releaseBay(bayNo: number): Promise<void> {
    return this.releaseBays([bayNo]);
  }

  // 5. 키오스크 전용 예약 타석 체크인 API
  async getMemberCheckinReservations(
    memberNo: string,
    authChannel?: string | null
  ): Promise<KioskCheckinReservation[]> {
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    if (isConnected) {
      try {
        const cfg = getKioskSettings();
        const extraParams = [
          authChannel ? `&auth_channel=${encodeURIComponent(authChannel)}` : '',
          cfg.deviceId ? `&device_id=${encodeURIComponent(cfg.deviceId)}` : '',
        ].join('');
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/checkin/reservations?store_cd=${encodeURIComponent(this.getStoreCd())}&member_no=${encodeURIComponent(memberNo)}${extraParams}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          return (await res.json()) as KioskCheckinReservation[];
        }
      } catch (err) {
        console.warn('Backend getMemberCheckinReservations failed, fallback to local storage:', err);
      }
    }
    // Local Fallback [BUG-C10: 당일 날짜, 종료 시각 미만료, HOLD 제외 필터링 — KST 동기화 기준]
    const syncedNow = TimeMaster.getSyncedDate();
    const todayStr = TimeMaster.getKstYmd(syncedNow).replace(/-/g, '');
    const nowHhMm = TimeMaster.getKstHhMm(syncedNow).replace(/:/g, '');
    const allowedStatuses = ['RSV', 'CONFIRMED', 'WAIT', 'REQ', 'QUEUE', 'QUEUED', 'CHK', 'PREPARE', 'USE'];
    let reservations: KioskCheckinReservation[] = [];
    try {
      const parsed = JSON.parse(localStorage.getItem('LM_RESERVATIONS') || '[]');
      if (Array.isArray(parsed)) reservations = parsed as KioskCheckinReservation[];
    } catch {
      reservations = [];
    }
    return reservations.filter(r => {
      if (r.member_no !== memberNo) return false;
      if (!allowedStatuses.includes(r.status_cd)) return false;
      if (r.resource_type === 'LOCKER') return false;
      if (r.res_date && String(r.res_date).replace(/-/g, '') !== todayStr) return false;
      if (r.end_time) {
        const cleanEnd = String(r.end_time).replace(/:/g, '');
        const cleanStart = String(r.start_time || '').replace(/:/g, '');
        if (cleanEnd > cleanStart && cleanEnd <= nowHhMm) return false;
      }
      return true;
    });
  }

  async verifyKioskCheckin(
    memberNo: string,
    resId?: string,
    authChannel?: string | null
  ): Promise<{
    success: boolean;
    message: string;
    checkin_mode?: string;
    resource_type?: string;
    bay_no?: number;
    duration_min?: number;
    start_time?: string;
    end_time?: string;
    hardware_success?: boolean;
  }> {
    const storeCd = this.getStoreCd();
    const cfg = getKioskSettings();
    const isConnected = !isDemoEnvironment() ? true : await this.checkConnection();
    if (isConnected) {
      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/checkin/verify`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              store_cd: storeCd,
              member_no: memberNo,
              ...(resId ? { res_id: resId } : {}),
              ...(authChannel ? { auth_channel: authChannel } : {}),
              ...(cfg.deviceId ? { device_id: cfg.deviceId } : {}),
            }),
          },
          {
            label: '사전 예약 체크인 승인',
            idempotencyKey: buildAttemptIdempotencyKey(`CHECKIN_${storeCd}_${memberNo}_${resId || 'TODAY'}`),
          }
        );
        if (res.ok) {
          return await res.json();
        } else {
          const errData = await res.json().catch(() => ({ detail: `체크인 승인 처리 중 오류가 발생했습니다. (HTTP ${res.status})` }));
          const errMsg = typeof errData.detail === 'string'
            ? errData.detail
            : (errData.detail?.message || errData.message || '체크인 승인 처리 중 오류가 발생했습니다.');
          return {
            success: false,
            message: errMsg
          };
        }
      } catch (err) {
        console.warn('Backend verifyKioskCheckin failed, fallback to local:', err);
        if (!isDemoEnvironment()) {
          return {
            success: false,
            message: '서버 통신 오류로 체크인 처리에 실패했습니다.'
          };
        }
      }
    }

    if (!isDemoEnvironment()) {
      return {
        success: false,
        message: '서버 통신 오류로 체크인 처리에 실패했습니다.'
      };
    }

    // Local Fallback (데모 환경 전용)
    const reservations = JSON.parse(localStorage.getItem('LM_RESERVATIONS') || '[]') as KioskCheckinReservation[];
    const target = reservations.find(r => r.member_no === memberNo && (!resId || r.res_id === resId) && r.status_cd !== 'HOLD');
    if (target) {
      target.status_cd = 'CHK';
      localStorage.setItem('LM_RESERVATIONS', JSON.stringify(reservations));
      const bayNo = parseInt(String(target.resource_no || '1'), 10) || 1;
      return {
        success: true,
        checkin_mode: 'IMMEDIATE_START',
        resource_type: target.resource_type || 'BAY',
        message: `${bayNo}번 타석 체크인이 완료되었습니다.`,
        bay_no: bayNo,
        duration_min: target.duration_min,
        start_time: target.start_time,
        end_time: target.end_time,
      };
    }
    return { success: false, message: '당일 체크인 가능한 타석 예약 내역이 없습니다.' };
  }

  async releaseBays(bayNos: number[]): Promise<void> {
    if (!bayNos || bayNos.length === 0) return;
    const uniqueBayNos = Array.from(new Set(bayNos.map((n) => Number(n)).filter((n) => Number.isFinite(n))));
    if (uniqueBayNos.length === 0) return;
    const isConnected = !isDemoEnvironment();
    const storeCd = this.getStoreCd();
    const terminalId = this.getTerminalId();

    const releaseWork: Promise<void> = (async () => {
      if (isConnected) {
        try {
          await fetchWithPaymentRetry(
            `${this.getBaseUrl()}/bays/release`,
            {
              method: 'POST',
              headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({
                bay_nos: uniqueBayNos,
                terminal_id: terminalId
              })
            },
            {
              label: '타석 선점 해제',
              idempotencyKey: buildAttemptIdempotencyKey(`RELEASE_${storeCd}_${terminalId}_${uniqueBayNos.join('-')}`),
            }
          );
        } catch (err) {
          console.error('Backend release failed:', err);
        }
      }

      // 로컬 캐시(LM_BAYS) 및 Edge DB의 본인 선점 락도 즉시 해제 동기화 (H-01: 캐시 오류 격리)
      try {
        const bays = safeReadLocalJsonArray<Bay>('LM_BAYS');
        uniqueBayNos.forEach(bayNo => {
          const targetIdx = bays.findIndex(b => b.bay_no === bayNo);
          if (targetIdx !== -1 && bays[targetIdx].status === 'PRE_OCCUPIED' && bays[targetIdx].lock_terminal_id === terminalId) {
            bays[targetIdx].status = 'AVAILABLE';
            bays[targetIdx].lock_terminal_id = null;
            bays[targetIdx].lock_expired_at = null;
          }
        });
        safeWriteLocalJson('LM_BAYS', bays);
      } catch (cacheErr) {
        console.warn('[releaseBays] local cache sync skipped:', cacheErr);
      }
    })();

    uniqueBayNos.forEach((bNo) => {
      this.pendingBayReleasePromises.set(bNo, releaseWork);
    });
    try {
      await releaseWork;
    } finally {
      uniqueBayNos.forEach((bNo) => {
        if (this.pendingBayReleasePromises.get(bNo) === releaseWork) {
          this.pendingBayReleasePromises.delete(bNo);
        }
      });
    }
  }

  /**
   * [F05 좀비 선점 락 자동 정리]
   * 키오스크 비정상 종료(Crash/Reboot) 후 재기동 시 이전 세션에서 본인 터미널이 점유했던
   * 고아 선점 락(Orphaned Lock)을 감지하여 안전하게 해제합니다.
   */
  async releaseOrphanedLocks(targetTerminalId?: string): Promise<number[]> {
    const terminalId = targetTerminalId || this.getTerminalId();
    const isConnected = await this.checkConnection();

    // 1. Edge DB (localStorage) 모드 검사 및 정리
    const releasedSet = new Set<number>();
    try {
      const bays = JSON.parse(localStorage.getItem('LM_BAYS') || '[]') as Bay[];
      bays.forEach((b) => {
        if (b.status === 'PRE_OCCUPIED' && b.lock_terminal_id === terminalId) {
          b.status = 'AVAILABLE';
          b.lock_terminal_id = null;
          b.lock_expired_at = null;
          releasedSet.add(b.bay_no);
        }
      });
      if (releasedSet.size > 0) {
        localStorage.setItem('LM_BAYS', JSON.stringify(bays));
      }
    } catch {
      // safe fallback
    }

    // 2. Why(M-03): 정전·비정상 종료로 로컬 LM_BAYS가 비었거나 구버전이어도 서버가 보유한
    //    본인 terminal_id 유령 선점 타석을 합집합 조회해 3분 TTL 고아 잠금을 즉시 회수한다.
    if (isConnected) {
      try {
        const probeCtrl = new AbortController();
        const probeTimer = setTimeout(() => probeCtrl.abort(), 3000);
        try {
          const baysRes = await fetch(
            `${this.getBaseUrl()}/bays/?store_cd=${encodeURIComponent(this.getStoreCd())}`,
            {
              method: 'GET',
              headers: this.getSecureHeaders(),
              signal: probeCtrl.signal,
            }
          );
          if (baysRes.ok) {
            const serverBays = await baysRes.json().catch(() => null);
            if (Array.isArray(serverBays)) {
              for (const b of serverBays as Bay[]) {
                if (
                  b &&
                  b.status === 'PRE_OCCUPIED' &&
                  String(b.lock_terminal_id || '').trim() === terminalId &&
                  typeof b.bay_no === 'number'
                ) {
                  releasedSet.add(b.bay_no);
                }
              }
            }
          }
        } finally {
          clearTimeout(probeTimer);
        }
      } catch {
        // 서버 사전 조회 실패 시 로컬 수집분으로 안전 폴백
      }
    }

    const releasedNos = Array.from(releasedSet);

    // 3. 서버 연결 상태인 경우 서버 선점 해제 API 호출
    if (isConnected && releasedNos.length > 0) {
      try {
        await fetch(`${this.getBaseUrl()}/bays/release`, {
          method: 'POST',
          headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            bay_nos: releasedNos,
            terminal_id: terminalId,
            force: true,
          }),
        });
      } catch (err) {
        console.warn('[Auto-Heal] Failed to release orphaned locks to server:', err);
      }
    }

    return releasedNos;
  }

  // 쿠폰 실시간 검증 API (memberNo 전달 시 서버 측 쿠폰 소유자 사전 검증 활성화 — GUEST 포함)
  async verifyCoupon(couponNo: string, memberNo?: string): Promise<KioskCouponItem> {
    const cleanBase = this.getBaseUrl().replace(/\/api$/, '');
    const cleanMemberNo = String(memberNo || '').trim();
    const queryStr = cleanMemberNo ? `?member_no=${encodeURIComponent(cleanMemberNo)}` : '';
    const res = await fetch(`${cleanBase}/api/marketing/coupons/verify/${encodeURIComponent(couponNo)}${queryStr}`, {
      headers: this.getSecureHeaders({ 'Content-Type': 'application/json' })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const fallbackMsg =
        res.status >= 500
          ? `쿠폰 조회 서버 오류 (HTTP ${res.status}). 잠시 후 다시 시도해 주세요.`
          : '존재하지 않거나 유효하지 않은 쿠폰입니다.';
      throw new Error(extractFastApiErrorMessage(err, fallbackMsg));
    }
    return res.json();
  }

  // 시리얼 쿠폰 등록 및 지갑 적재 API
  async registerSerialCoupon(serialCode: string, memberNo: string): Promise<KioskCouponItem> {
    const cleanBase = this.getBaseUrl().replace(/\/api$/, '');
    const res = await fetch(`${cleanBase}/api/marketing/coupons/register-serial`, {
      method: 'POST',
      headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        serial_code: serialCode.trim(),
        member_no: memberNo
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(extractFastApiErrorMessage(err, '시리얼 쿠폰 등록에 실패했습니다.'));
    }
    return res.json();
  }

  // 회원 보유 유효 할인쿠폰 목록 조회 API
  async getMemberCoupons(memberNo: string): Promise<KioskCouponItem[]> {
    if (!memberNo || !memberNo.trim()) return [];
    try {
      const cleanBase = this.getBaseUrl().replace(/\/api$/, '');
      const storeCd = this.getStoreCd();
      const res = await fetch(
        `${cleanBase}/api/marketing/coupons/${encodeURIComponent(memberNo.trim())}?store_cd=${encodeURIComponent(storeCd)}`,
        {
          headers: this.getSecureHeaders({ 'Content-Type': 'application/json' })
        }
      );
      if (!res.ok) return [];
      const data = await res.json();
      if (!Array.isArray(data)) return [];
      return (data as KioskCouponItem[]).filter((c) => {
        const st = String(c.status_cd || '').toUpperCase();
        return !st || st === 'UNUSED' || st === 'ACTIVE' || st === '10';
      });
    } catch (err) {
      recordKioskBlackBox(
        'API_ERROR',
        '[COUPON_LIST_WARN] 회원 보유 쿠폰 목록 조회 실패',
        err instanceof Error ? err.message : String(err)
      );
      return [];
    }
  }

  // 5. 타석 최종 배정 완료 — 통합 API 단일 호출 (/v1/kiosk/allocate-bay)
  async allocateBay(
    bayNo: number, 
    durationMin: number, 
    memberNo?: string, 
    guestName?: string, 
    hpNo?: string,
    memberItemId?: number | string,
    paymentMethod: 'TICKET' | 'CARD' = 'TICKET',
    amount: number = 0,
    paymentApproval?: Partial<CardApprovalResult>,
    couponNo?: string,
    discountAmount?: number,
    extraOrUsedPoints?: {
      usedPoints?: number;
      gradeDiscountAmount?: number;
      prodCd?: string;
      acceptClosingTruncate?: boolean;
      authChannel?: string | null;
    } | number,
    gradeDiscountAmount?: number,
    prodCd?: string,
    acceptClosingTruncate?: boolean
  ): Promise<{ 
    success: boolean; 
    res_id?: string; 
    duration_min?: number;
    message: string; 
    hardware_success?: boolean; 
    start_time?: string; 
    startTime?: string;
    end_time?: string; 
    endTime?: string;
    is_chained?: boolean;
    committedWithoutBody?: boolean;
    issued_shortgame_tickets?: KioskShortgameTicket[];
    closingPrompt?: {
      code: string;
      reason?: string;
      max_available_min: number;
      total_gap_min?: number;
      prepare_min?: number;
      close_time: string;
      message: string;
    };
  }> {
    const todayStr = TimeMaster.getKstYmd(TimeMaster.getSyncedDate()).replace(/-/g, '');
    const storeCd = this.getStoreCd();
    const extraOptions = typeof extraOrUsedPoints === 'object' && extraOrUsedPoints !== null
      ? extraOrUsedPoints
      : {
          usedPoints: typeof extraOrUsedPoints === 'number' ? extraOrUsedPoints : 0,
          gradeDiscountAmount: gradeDiscountAmount ?? 0,
          prodCd: prodCd,
          acceptClosingTruncate: acceptClosingTruncate,
        };

    // 프로덕션 환경에서는 0원 회원권(TICKET) 배정이든 실물 결제/쿠폰/포인트 건이든
    // checkConnection() 1회 순단으로 인해 본 요청이 스킵되거나 가짜 EdgeDB 배정으로 빠지는 것을 원천 차단하고,
    // 무조건 fetchWithPaymentRetry로 실서버에 4회 시도합니다.
    const isConnected = !isDemoEnvironment();

    if (isConnected) {
      const effectiveBayAuthCode = paymentApproval?.auth_code || paymentApproval?.apprNo || null;
      const isRealBayCardWal =
        (amount ?? 0) > 0 &&
        Boolean(effectiveBayAuthCode) &&
        !String(effectiveBayAuthCode).startsWith('FREE-') &&
        !String(effectiveBayAuthCode).startsWith('POINT-') &&
        effectiveBayAuthCode !== 'MEMBERSHIP';
      const walId = isRealBayCardWal && effectiveBayAuthCode
        ? PaymentOutboxManager.recordWalInFlight({
            storeCd,
            terminalId: paymentApproval?.terminal_id || this.getTerminalId(),
            authCode: effectiveBayAuthCode,
            vanTrNo: paymentApproval?.van_tr_no,
            amount: amount ?? 0,
            purpose: 'ALLOCATE_BAY',
            endpoint: '/v1/kiosk/allocate-bay',
            payload: { bayNo, durationMin, memberNo, amount },
          })
        : null;
      try {
        const parsedItemId = memberItemId !== undefined && memberItemId !== null ? Number(memberItemId) : null;
        const idempotencyKey =
          paymentApproval?.van_tr_no ||
          effectiveBayAuthCode ||
          buildAttemptIdempotencyKey(`ALLOC_${storeCd}_${bayNo}_${memberNo || 'GUEST'}_${parsedItemId ?? 'DAILY'}_${amount ?? 0}`);
        const allocUrl = `${this.getBaseUrl()}/v1/kiosk/allocate-bay?store_cd=${encodeURIComponent(storeCd)}`;
        const allocBody = JSON.stringify({
          bay_no: bayNo,
          duration_min: durationMin,
          member_no: memberNo || null,
          guest_name: guestName || null,
          hp_no: hpNo || null,
          member_item_id: isNaN(parsedItemId as number) ? null : parsedItemId,
          payment_method: paymentMethod,
          terminal_id: this.getTerminalId(),
          van_terminal_id: paymentApproval?.terminal_id || this.getTerminalId(),
          amount: amount,
          prod_cd: extraOptions?.prodCd || null,
          coupon_no: couponNo || null,
          discount_amount: discountAmount || 0,
          used_points: extraOptions?.usedPoints ?? 0,
          grade_discount_amount: extraOptions?.gradeDiscountAmount ?? 0,
          ...(extraOptions?.acceptClosingTruncate !== undefined ? { accept_closing_truncate: extraOptions.acceptClosingTruncate } : {}),
          ...(extraOptions?.authChannel
            ? {
                auth_channel: extraOptions.authChannel,
                ...(getKioskSettings().deviceId ? { device_id: getKioskSettings().deviceId } : {}),
              }
            : {}),
          approval_no: effectiveBayAuthCode,
          issuer_name: paymentApproval?.issuer_name || null,
          acquirer_name: paymentApproval?.acquirer_name || null,
          card_no_masked: paymentApproval?.card_no_masked || null,
          installment_months: paymentApproval?.installment_months ?? 0,
          van_tr_no: paymentApproval?.van_tr_no || effectiveBayAuthCode,
          raw_data: paymentApproval?.raw_response || null,
        });
        const res = await fetchWithPaymentRetry(
          allocUrl,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: allocBody,
          },
          {
            label: '타석 배정 및 매출 등록',
            idempotencyKey,
          }
        );

        if (res.ok) {
          // Why(W3-KSK-WAL + NP09-R1 + M-11): HTTP 200 백엔드 DB 커밋 직후 응답 바디 스트림 단절 시
          // res.json() 예외로 자동 망취소가 발동되지 않도록 보호하되, Way A 숏게임 입장권·res_id 유실을 막기 위해
          // 동일 idempotencyKey로 1회 멱등 재조회를 수행하고 여전히 바디 파손 시 committedWithoutBody를 표기한다.
          type AllocResponseShape = {
            success?: boolean;
            message?: string;
            duration_min?: number;
            is_chained?: boolean;
            start_time?: string;
            end_time?: string;
            hardware_success?: boolean;
            issued_shortgame_tickets?: unknown;
            res_id?: string;
            sale_id?: string;
          };
          let parsedData = (await res.json().catch(() => null)) as AllocResponseShape | null;
          let committedWithoutBody = false;
          if (parsedData === null) {
            try {
              const replayRes = await fetch(allocUrl, {
                method: 'POST',
                headers: this.getSecureHeaders({
                  'Content-Type': 'application/json',
                  'x-idempotency-key': idempotencyKey,
                }),
                body: allocBody,
                signal: AbortSignal.timeout(5000),
              });
              if (replayRes.ok) {
                parsedData = (await replayRes.json().catch(() => null)) as AllocResponseShape | null;
              }
            } catch (replayErr) {
              console.warn('[allocateBay] Post-commit idempotent body replay failed:', replayErr);
            }
            if (parsedData === null) {
              committedWithoutBody = true;
            }
          }
          const data: AllocResponseShape = parsedData ?? {};
          if (data.success === false) {
            return {
              success: false,
              message: data.message || '타석 배정 처리 실패',
            };
          }
          PaymentOutboxManager.removeEntry(walId);
          PaymentOutboxManager.removeByAuthCode(effectiveBayAuthCode, storeCd);
          const effDuration = data.duration_min ?? durationMin;
          // Why(H-01): 백엔드 HTTP 200 커밋 성공 직후 로컬 캐시 손상/QuotaExceeded 예외가 바깥 catch로 전파되면
          //            정상 확정 배정을 실패로 오판해 VAN 자동 망취소를 발동하는 치명적 사고가 발생하므로 격리한다.
          try {
            const bays = safeReadLocalJsonArray<Bay>('LM_BAYS');
            const targetIdx = bays.findIndex(b => b.bay_no === bayNo);
            if (targetIdx !== -1) {
              if (data.is_chained) {
                if (bays[targetIdx].status === 'PRE_OCCUPIED') {
                  bays[targetIdx].status = 'OCCUPIED';
                }
                bays[targetIdx].next_res_start_time = data.start_time || bays[targetIdx].next_res_start_time;
                bays[targetIdx].next_res_name = guestName || memberNo || '손님';
                bays[targetIdx].next_res_checkin_status = 'COMPLETED';
                bays[targetIdx].lock_terminal_id = null;
                bays[targetIdx].lock_expired_at = null;
              } else {
                const end = new Date();
                end.setMinutes(end.getMinutes() + effDuration);
                const end_time = data.end_time || `${String(end.getHours()).padStart(2, '0')}${String(end.getMinutes()).padStart(2, '0')}`;
                bays[targetIdx].status = 'OCCUPIED';
                bays[targetIdx].member_no = memberNo || null;
                bays[targetIdx].current_user_name = guestName || memberNo || '손님';
                bays[targetIdx].end_time = end_time;
                bays[targetIdx].duration_min = effDuration;
                bays[targetIdx].minutes_left = effDuration;
                bays[targetIdx].lock_terminal_id = null;
                bays[targetIdx].lock_expired_at = null;
              }
              safeWriteLocalJson('LM_BAYS', bays);
            }
          } catch (cacheErr) {
            console.warn('[allocateBay] post-commit local cache sync skipped:', cacheErr);
          }
          return { 
            success: true, 
            res_id: data.res_id, 
            duration_min: effDuration,
            message:
              data.message ||
              (committedWithoutBody
                ? '타석 배정이 완료되었습니다. 패키지 입장권이 출력되지 않은 경우 카운터에서 재출력해 주세요.'
                : '타석 배정이 완료되었습니다.'),
            hardware_success: data.hardware_success,
            start_time: data.start_time,
            end_time: data.end_time,
            is_chained: data.is_chained,
            ...(committedWithoutBody ? { committedWithoutBody: true } : {}),
            issued_shortgame_tickets: Array.isArray(data.issued_shortgame_tickets)
              ? (data.issued_shortgame_tickets as KioskShortgameTicket[])
              : [],
          };
        } else {
          const errData = await res.json().catch(() => ({ detail: `HTTP ${res.status} 오류가 발생했습니다.` }));
          let errMsg: string = '';
          let closingPromptData = undefined;

          if (typeof errData.detail === 'string') {
            try {
              const parsed = JSON.parse(errData.detail);
              if (parsed && parsed.code === 'CLOSING_TRUNCATE_PROMPT') {
                closingPromptData = parsed;
                errMsg = parsed.message;
              }
            } catch {
              // 일반 문자열 detail
            }
          } else if (errData.detail && typeof errData.detail === 'object') {
            if (errData.detail.code === 'CLOSING_TRUNCATE_PROMPT') {
              closingPromptData = errData.detail;
              errMsg = errData.detail.message;
            } else {
              errMsg = String(errData.detail.message || errData.detail.detail || JSON.stringify(errData.detail));
            }
          }
          
          if (!errMsg) {
            errMsg = String(errData.detail || errData.message || `타석 배정에 실패했습니다. (코드: ${res.status})`);
          }

          return { 
            success: false, 
            message: errMsg,
            closingPrompt: closingPromptData
          };
        }
      } catch (err) {
        console.error('[BUG-1 FIX] 통합 배정 API 호출 실패:', err);
        if (!isDemoEnvironment()) {
          return {
            success: false,
            message: '서버 통신 오류로 타석 배정에 실패했습니다.'
          };
        }
      }
    }

    if (!isDemoEnvironment()) {
      return {
        success: false,
        message: '서버 통신 오류로 타석 배정에 실패했습니다.'
      };
    }

    // Edge DB 모드 (데모 환경 전용 offline fallback)
    const bays = JSON.parse(localStorage.getItem('LM_BAYS') || '[]') as Bay[];
    const targetIdx = bays.findIndex(b => b.bay_no === bayNo);
    
    if (targetIdx !== -1) {
      // 선점 락 소유권 검증 (타 단말기 선점 타석 직접 배정 차단)
      const targetBay = bays[targetIdx];
      const now = new Date();
      if (
        targetBay.status === 'PRE_OCCUPIED' &&
        targetBay.lock_terminal_id &&
        targetBay.lock_terminal_id !== this.getTerminalId() &&
        (!targetBay.lock_expired_at || new Date(targetBay.lock_expired_at) >= now)
      ) {
        return {
          success: false,
          message: '다른 키오스크 단말기에서 선점하여 결제 진행 중인 타석입니다.',
        };
      }
      const end = new Date();
      end.setMinutes(end.getMinutes() + durationMin);
      const end_time = `${String(end.getHours()).padStart(2, '0')}${String(end.getMinutes()).padStart(2, '0')}`;

      bays[targetIdx].status = 'OCCUPIED';
      bays[targetIdx].current_user_name = guestName || (memberNo ? (await this.getMember(memberNo))?.member_name : 'Guest');
      bays[targetIdx].current_user_hp = hpNo || null;
      bays[targetIdx].end_time = end_time;
      bays[targetIdx].minutes_left = durationMin;
      bays[targetIdx].lock_terminal_id = null;
      bays[targetIdx].lock_expired_at = null;

      localStorage.setItem('LM_BAYS', JSON.stringify(bays));
      
      if (paymentMethod === 'CARD' && !memberNo) {
        const sales = JSON.parse(localStorage.getItem('LM_SALES') || '[]') as unknown[];
        sales.push({
          sale_id: `S-${Date.now()}`,
          sale_dt: todayStr,
          total_amt: amount || 20000,
          pay_amt: amount || 20000,
          pay_method: 'CARD',
          items: `일일 타석권 ${durationMin}분 배정`,
          status: 'COMPLETED'
        });
        localStorage.setItem('LM_SALES', JSON.stringify(sales));
      }

      const mwSuccess = await this.activateMiddlewareDirect(
        bayNo, 
        durationMin, 
        guestName || memberNo || '손님'
      );
      if (!mwSuccess) {
        console.warn(`[MW-Direct] Bay ${bayNo} 미들웨어 가동 실패 — 직원에게 문의 필요`);
      }

      return {
        success: true,
        res_id: `R-${Math.random().toString(36).substring(2, 9).toUpperCase()}`,
        message: mwSuccess
          ? '타석 배정이 완료되었습니다. (Edge DB 저장)'
          : '타석 배정이 완료되었으나 기기 가동에 실패했습니다. 직원에게 문의해주세요.'
      };
    }

    return { success: false, message: '타석 상태 변경 실패' };
  }

  // 5-B. 다중 동반자 타석 배정 (CLOSING_TRUNCATE_PROMPT 및 acceptClosingTruncate 지원)
  async allocateGroupBays(
    targets: Array<{
      bayNo: number;
      durationMin: number;
      memberNo?: string;
      memberName?: string;
      hp?: string;
      memberItemId?: number | string;
      paymentMethod?: 'TICKET' | 'CARD';
      amount?: number;
      prodCd?: string;
      isTargetGroupExclusive?: boolean;
    }>,
    paymentApproval?: Partial<CardApprovalResult>,
    options?: {
      acceptClosingTruncate?: boolean;
      couponNo?: string;
      discountAmount?: number;
      usedPoints?: number;
      gradeDiscountAmount?: number;
      authChannel?: string | null;
      leaderMemberNo?: string | null;
    }
  ): Promise<{
    success: boolean;
    message: string;
    results?: GroupAllocationItemResult[];
    allocatedBayNos?: number[];
    committedWithoutBody?: boolean;
    closingPrompt?: {
      code: string;
      reason?: string;
      max_available_min: number;
      total_gap_min?: number;
      prepare_min?: number;
      close_time: string;
      message: string;
    };
  }> {
    const isConnected = !isDemoEnvironment() ? true : await this.checkConnection();
    const storeCd = this.getStoreCd();

    if (isConnected) {
      const effectiveGroupAuthCode = paymentApproval?.auth_code || paymentApproval?.apprNo || null;
      let firstPaidItemAssigned = false;
      let remCouponDisc = options?.discountAmount ?? 0;
      let remGradeDisc = options?.gradeDiscountAmount ?? 0;
      let remUsedPoints = options?.usedPoints ?? 0;

      // Why(W3-A03): 단체 전용 상품 슬롯에 회원 등급 할인(grade_discount_amount > 0)이 탐욕 배분되면
      // 백엔드 allocate-group-bays가 HTTP 400으로 거절해 VAN 실과금 후 망취소가 발생하므로,
      // 비전용 유료 슬롯(대표자 본인 우선 → 기타 비전용)에만 등급 할인을 선배분한다.
      const slotGradeDiscs = targets.map(() => 0);
      const leaderNo = String(options?.leaderMemberNo || '').trim();
      const gradeEligibleIndices: number[] = [];
      targets.forEach((t, idx) => {
        const origAmt = t.amount ?? 0;
        const pMethod = t.paymentMethod || (origAmt > 0 ? 'CARD' : 'TICKET');
        if (pMethod !== 'TICKET' && origAmt > 0 && !t.isTargetGroupExclusive) {
          gradeEligibleIndices.push(idx);
        }
      });
      const prioritizedGradeIndices = leaderNo
        ? [
            ...gradeEligibleIndices.filter((i) => String(targets[i].memberNo || '').trim() === leaderNo),
            ...gradeEligibleIndices.filter((i) => String(targets[i].memberNo || '').trim() !== leaderNo),
          ]
        : gradeEligibleIndices;
      for (const idx of prioritizedGradeIndices) {
        if (remGradeDisc <= 0) break;
        const cap = Math.max(0, targets[idx].amount ?? 0);
        const take = Math.min(cap, remGradeDisc);
        slotGradeDiscs[idx] = take;
        remGradeDisc -= take;
      }

      let firstCardItemAssigned = false;
      const items = targets.map((t, idx) => {
        const origSlotAmt = t.amount ?? 0;
        const pMethod = t.paymentMethod || (origSlotAmt > 0 ? 'CARD' : 'TICKET');
        const isPaidSlot = pMethod !== 'TICKET' && origSlotAmt > 0;
        const isFirstPaid = !firstPaidItemAssigned && isPaidSlot;
        if (isFirstPaid) {
          firstPaidItemAssigned = true;
        }

        const slotGradeDisc = isPaidSlot ? slotGradeDiscs[idx] : 0;
        let slotCouponDisc = 0;
        let slotUsedPts = 0;
        let netSlotCardAmt = origSlotAmt - slotGradeDisc;

        if (isPaidSlot) {
          slotCouponDisc = Math.min(netSlotCardAmt, remCouponDisc);
          remCouponDisc -= slotCouponDisc;
          netSlotCardAmt -= slotCouponDisc;

          slotUsedPts = Math.min(netSlotCardAmt, remUsedPoints);
          remUsedPoints -= slotUsedPts;
          netSlotCardAmt -= slotUsedPts;
        }

        const hasCardApproval = isPaidSlot && netSlotCardAmt > 0;
        // Why(M-12): 첫 유료 슬롯이 할인/포인트로 0원(hasCardApproval=false)이 되고 2번 이후 슬롯에 실카드액이 실릴 때
        // VAN 원문(raw_data)이 전 슬롯에서 누락되지 않도록 최초 실카드 슬롯에 부착한다.
        const isFirstCardApprovalSlot = !firstCardItemAssigned && hasCardApproval;
        if (isFirstCardApprovalSlot) {
          firstCardItemAssigned = true;
        }

        return {
          bay_no: t.bayNo,
          duration_min: t.durationMin,
          member_no: t.memberNo || '',
          guest_name: t.memberName || `동반고객${idx + 1}`,
          hp_no: t.hp || null,
          member_item_id: t.memberItemId ?? null,
          payment_method: pMethod,
          prod_cd: t.prodCd || null,
          amount: netSlotCardAmt,
          discount_amount: slotCouponDisc,
          grade_discount_amount: slotGradeDisc,
          used_points: slotUsedPts,
          coupon_no: isFirstPaid ? (options?.couponNo || null) : null,
          approval_no: hasCardApproval ? effectiveGroupAuthCode : null,
          van_tr_no: hasCardApproval ? (paymentApproval?.van_tr_no || effectiveGroupAuthCode) : null,
          issuer_name: hasCardApproval ? (paymentApproval?.issuer_name || null) : null,
          acquirer_name: hasCardApproval ? (paymentApproval?.acquirer_name || null) : null,
          card_no_masked: hasCardApproval ? (paymentApproval?.card_no_masked || null) : null,
          installment_months: hasCardApproval ? (paymentApproval?.installment_months ?? 0) : 0,
          raw_data: isFirstCardApprovalSlot ? (paymentApproval?.raw_response || null) : null,
          terminal_id: paymentApproval?.terminal_id || this.getTerminalId(),
          van_terminal_id: paymentApproval?.terminal_id || this.getTerminalId(),
          accept_closing_truncate: Boolean(options?.acceptClosingTruncate),
        };
      });

      const totalCardAmount = items.reduce((sum, item) => sum + (item.amount ?? 0), 0);
      const leaderMemberNo = targets[0]?.memberNo || '';
      const isRealGroupCardWal =
        totalCardAmount > 0 &&
        Boolean(effectiveGroupAuthCode) &&
        !String(effectiveGroupAuthCode).startsWith('FREE-') &&
        !String(effectiveGroupAuthCode).startsWith('POINT-') &&
        effectiveGroupAuthCode !== 'MEMBERSHIP';
      const groupWalId = isRealGroupCardWal && effectiveGroupAuthCode
        ? PaymentOutboxManager.recordWalInFlight({
            storeCd,
            terminalId: paymentApproval?.terminal_id || this.getTerminalId(),
            authCode: effectiveGroupAuthCode,
            vanTrNo: paymentApproval?.van_tr_no,
            amount: totalCardAmount,
            purpose: 'ALLOCATE_GROUP',
            endpoint: '/v1/kiosk/allocate-group',
            payload: { leaderMemberNo, totalCardAmount, bayNos: targets.map((t) => t.bayNo) },
          })
        : null;

      const groupIdemKey =
        paymentApproval?.van_tr_no ||
        effectiveGroupAuthCode ||
        buildAttemptIdempotencyKey(`GRP_${storeCd}_${leaderMemberNo || 'GUEST'}_${targets.map((t) => t.bayNo).join('-')}`);
      const groupUrl = `${this.getBaseUrl()}/v1/kiosk/allocate-group?store_cd=${encodeURIComponent(storeCd)}`;
      const groupBody = JSON.stringify({
        store_cd: storeCd,
        leader_member_no: leaderMemberNo,
        master_member_no: leaderMemberNo,
        member_no: leaderMemberNo,
        total_card_amount: totalCardAmount,
        approval_no: effectiveGroupAuthCode,
        van_tr_no: paymentApproval?.van_tr_no || effectiveGroupAuthCode,
        terminal_id: paymentApproval?.terminal_id || this.getTerminalId(),
        van_terminal_id: paymentApproval?.terminal_id || this.getTerminalId(),
        used_points: options?.usedPoints ?? 0,
        coupon_no: options?.couponNo || null,
        discount_amount: options?.discountAmount ?? 0,
        grade_discount_amount: options?.gradeDiscountAmount ?? 0,
        accept_closing_truncate: Boolean(options?.acceptClosingTruncate),
        ...(options?.authChannel
          ? {
              auth_channel: options.authChannel,
              ...(getKioskSettings().deviceId ? { device_id: getKioskSettings().deviceId } : {}),
            }
          : {}),
        items,
        slots: items,
        targets: items,
      });

      try {
        const res = await fetchWithPaymentRetry(
          groupUrl,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: groupBody,
          },
          {
            label: '동반자 그룹 타석 배정',
            idempotencyKey: groupIdemKey,
          }
        );

        if (res.ok) {
          // Why(H-02): HTTP 200 DB 커밋 직후 응답 바디 스트림 절단/손상 시 res.json() 예외로
          // 거짓 실패·2PC 오망취소가 발동되지 않도록 안전 파싱 + 1회 멱등 재조회로 보호한다.
          type GroupAllocResponseShape = {
            success?: boolean;
            message?: string;
            results?: Array<{
              bay_no?: number;
              res_id?: string;
              duration_min?: number;
              start_time?: string;
              end_time?: string;
              startTime?: string;
              endTime?: string;
              hardware_success?: boolean;
            }>;
          };
          let parsedGroup = (await res.json().catch(() => null)) as GroupAllocResponseShape | null;
          if (parsedGroup === null) {
            try {
              const replayRes = await fetch(groupUrl, {
                method: 'POST',
                headers: this.getSecureHeaders({
                  'Content-Type': 'application/json',
                  'x-idempotency-key': groupIdemKey,
                }),
                body: groupBody,
                signal: AbortSignal.timeout(5000),
              });
              if (replayRes.ok) {
                parsedGroup = (await replayRes.json().catch(() => null)) as GroupAllocResponseShape | null;
              }
            } catch (replayErr) {
              console.warn('[allocateGroupBays] Post-commit idempotent body replay failed:', replayErr);
            }
          }
          const data: GroupAllocResponseShape = parsedGroup ?? {};
          const isCommittedWithoutBody = parsedGroup === null;
          if (data.success !== false) {
            PaymentOutboxManager.removeEntry(groupWalId);
            PaymentOutboxManager.removeByAuthCode(effectiveGroupAuthCode, storeCd);
            return {
              success: true,
              message:
                data.message ||
                (isCommittedWithoutBody
                  ? '동반자 결제 및 타석 배정은 정상 완료되었으나 영수증 상세 정보 조회가 지연되었습니다. 영수증이 필요하시면 카운터에서 재출력해 주세요.'
                  : '동반자 타석 배정이 완료되었습니다.'),
              results: Array.isArray(data.results) ? data.results : [],
              allocatedBayNos: targets.map((t) => t.bayNo),
              committedWithoutBody: isCommittedWithoutBody,
            };
          }
          return {
            success: false,
            message: data.message || '동반자 타석 배정에 실패했습니다.',
            allocatedBayNos: [],
          };
        } else {
          const errData = await res.json().catch(() => ({}));
          const detailObj = errData?.detail;
          let parsedClosingPrompt: {
            code: string;
            reason?: string;
            max_available_min: number;
            total_gap_min?: number;
            prepare_min?: number;
            close_time: string;
            message: string;
          } | undefined = undefined;
          if (res.status === 409 && detailObj) {
            if (typeof detailObj === 'string') {
              try {
                const parsed = JSON.parse(detailObj);
                if (parsed && parsed.code === 'CLOSING_TRUNCATE_PROMPT') {
                  parsedClosingPrompt = parsed;
                }
              } catch {
                // ignore JSON parse error
              }
            } else if (typeof detailObj === 'object' && detailObj.code === 'CLOSING_TRUNCATE_PROMPT') {
              parsedClosingPrompt = detailObj;
            }
          }
          if (parsedClosingPrompt) {
            return {
              success: false,
              message: parsedClosingPrompt.message || '영업 마감시간 임박 안내',
              allocatedBayNos: [],
              closingPrompt: parsedClosingPrompt,
            };
          }
          if (!isDemoEnvironment()) {
            const errMsg =
              (typeof detailObj === 'string' ? detailObj : detailObj?.message) ||
              errData?.message ||
              '동반자 타석 배정에 실패했습니다.';
            return {
              success: false,
              message: errMsg,
              allocatedBayNos: [],
            };
          }
        }
      } catch (err) {
        console.warn('[allocateGroupBays] /v1/kiosk/allocate-group failed, checking fallback:', err);
        if (!isDemoEnvironment()) {
          return {
            success: false,
            message: err instanceof Error ? err.message : '동반자 타석 배정 중 서버 통신 오류가 발생했습니다.',
            allocatedBayNos: [],
          };
        }
      }
    }

    if (!isDemoEnvironment()) {
      return {
        success: false,
        message: '동반자 타석 배정 중 서버 통신 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
        allocatedBayNos: [],
      };
    }

    const results: GroupAllocationItemResult[] = [];
    const allocatedBayNos: number[] = [];
    let firstPaidAssigned = false;

    for (const t of targets) {
      const pMethod = t.paymentMethod || ((t.amount ?? 0) > 0 ? 'CARD' : 'TICKET');
      const isFirstPaid = !firstPaidAssigned && pMethod === 'CARD' && (t.amount ?? 0) > 0;
      if (isFirstPaid) {
        firstPaidAssigned = true;
      }

      const res = await this.allocateBay(
        t.bayNo,
        t.durationMin,
        t.memberNo,
        t.memberName,
        t.hp,
        t.memberItemId,
        pMethod,
        t.amount ?? 0,
        paymentApproval,
        isFirstPaid ? options?.couponNo : undefined,
        isFirstPaid ? options?.discountAmount : 0,
        {
          usedPoints: isFirstPaid ? (options?.usedPoints ?? 0) : 0,
          gradeDiscountAmount: isFirstPaid ? (options?.gradeDiscountAmount ?? 0) : 0,
          prodCd: t.prodCd,
          acceptClosingTruncate: options?.acceptClosingTruncate,
          authChannel: options?.authChannel,
        }
      );

      if (!res.success) {
        for (const bNo of allocatedBayNos) {
          await this.releaseBay(bNo).catch(() => {});
        }
        return {
          success: false,
          message: res.message || `${t.bayNo}번 동반자 타석 배정에 실패했습니다.`,
          allocatedBayNos,
          closingPrompt: res.closingPrompt,
        };
      }

      allocatedBayNos.push(t.bayNo);
      results.push(res);
    }

    return {
      success: true,
      message: '동반자 타석 배정이 완료되었습니다.',
      results,
      allocatedBayNos,
    };
  }

  // 로컬 하드웨어 브릿지(:18080) 베이스 URL 단일 SSOT (스마트로/코세스 등 타 VAN 포트와 분리)
  getLocalBleBridgeUrl(): string {
    const customUrl = _safeReadStorage('LM_HW_BRIDGE_URL');
    if (customUrl && customUrl.trim()) {
      return customUrl.trim().replace(/\/+$/, '');
    }
    return 'http://127.0.0.1:18080';
  }

  // 로컬 하드웨어 브릿지(:18080) BLE 근접 감지 캐시 즉시 초기화 + 앞사람 잔류 신호 재발화 억제
  clearLocalBleCache(options?: { token?: string; cooldownSec?: number }): void {
    if (isDemoEnvironment()) return;
    const payload: Record<string, unknown> = {};
    if (options?.token && options.token.trim()) {
      payload.token = options.token.trim();
    }
    if (typeof options?.cooldownSec === 'number' && Number.isFinite(options.cooldownSec)) {
      payload.cooldown_sec = options.cooldownSec;
    }
    const hasBody = Object.keys(payload).length > 0;
    fetch(`${this.getLocalBleBridgeUrl()}/api/v1/ble/clear`, {
      method: 'POST',
      ...(hasBody
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }
        : {}),
      signal: AbortSignal.timeout(500),
    }).catch(() => undefined);
  }

  // 로컬 하드웨어 브릿지(:18080) 키오스크 프로그램 종료(EXIT) / 재실행(RESTART) 제어 (관리자 설정 전용)
  async controlKioskApp(action: 'EXIT' | 'RESTART'): Promise<{
    success: boolean;
    action: string;
    message: string;
    bridgeHandled: boolean;
  }> {
    try {
      const resp = await fetch(`${this.getLocalBleBridgeUrl()}/api/v1/system/kiosk-app-control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
        signal: AbortSignal.timeout(2500),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data?.success) {
          if (action === 'EXIT' && typeof window !== 'undefined' && typeof window.close === 'function') {
            window.setTimeout(() => {
              try {
                window.close();
              } catch {
                // ignore browser popup restriction
              }
            }, 150);
          }
          return {
            success: true,
            action,
            message:
              data.message ||
              (action === 'EXIT'
                ? '키오스크 프로그램을 종료하고 바탕화면으로 이동합니다.'
                : '키오스크 프로그램을 재실행합니다.'),
            bridgeHandled: true,
          };
        }
      }
    } catch {
      // 브릿지 오프라인 시 브라우저 레벨 Fallback 진행
    }

    if (action === 'RESTART') {
      if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
        window.setTimeout(() => {
          window.location.reload();
        }, 150);
      }
      return {
        success: true,
        action,
        message: '화면을 새로고침하여 키오스크를 재실행합니다.',
        bridgeHandled: false,
      };
    }

    if (typeof window !== 'undefined' && typeof window.close === 'function') {
      try {
        window.close();
      } catch {
        // ignore
      }
    }
    return {
      success: false,
      action,
      message: '로컬 브릿지(:18080) 연결을 확인할 수 없어 브라우저 종료만 요청했습니다.',
      bridgeHandled: false,
    };
  }

  // 6. 타석 이동 (사용 중인 타석 변경 — POST /v1/kiosk/bays/move)
  async moveBay(
    memberNo: string,
    targetBayNo: number,
    oldBayNo?: number,
    authChannel?: string | null
  ): Promise<{
    success: boolean;
    message: string;
    res_id?: string;
    hardware_success?: boolean;
    old_bay_no?: number;
    new_bay_no?: number;
    remain_min?: number;
    start_time?: string;
    end_time?: string;
    status_cd?: string;
    auto_checked_in?: boolean;
  }> {
    try {
      const storeCd = this.getStoreCd();
      const res = await fetchWithPaymentRetry(
        `${this.getBaseUrl()}/v1/kiosk/bays/move`,
        {
          method: 'POST',
          headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            store_cd: storeCd,
            member_no: memberNo,
            old_bay_no: oldBayNo ?? null,
            new_bay_no: targetBayNo,
            terminal_id: this.getTerminalId(),
            ...(authChannel
              ? {
                  auth_channel: authChannel,
                  ...(getKioskSettings().deviceId ? { device_id: getKioskSettings().deviceId } : {}),
                }
              : {}),
          }),
        },
        {
          label: '셀프 타석 이동',
          idempotencyKey: buildAttemptIdempotencyKey(`MOVE_${storeCd}_${memberNo}_${oldBayNo ?? 'AUTO'}_${targetBayNo}`),
        }
      );

      if (res.ok) {
        const data = await res.json();
        return {
          success: data.success !== false,
          message: data.message || `타석이 ${targetBayNo}번으로 성공적으로 변경되었습니다.`,
          res_id: data.res_id,
          hardware_success: data.hardware_success !== false,
          old_bay_no: data.old_bay_no,
          new_bay_no: data.new_bay_no ?? targetBayNo,
          remain_min: data.remain_min,
          start_time: data.start_time,
          end_time: data.end_time,
          status_cd: data.status_cd,
          auto_checked_in: Boolean(data.auto_checked_in),
        };
      } else {
        const errData = await res.json().catch(() => ({ detail: `타석 이동에 실패했습니다. (HTTP ${res.status})` }));
        const errMsg = typeof errData.detail === 'string'
          ? errData.detail
          : (errData.detail?.message || errData.message || '타석 이동을 진행할 수 없습니다.');
        return { success: false, message: errMsg };
      }
    } catch (err) {
      console.error('Online moveBay failed:', err);
      return {
        success: false,
        message: err instanceof Error ? err.message : '서버 통신 오류로 타석 이동에 실패했습니다.'
      };
    }
  }

  // 7. 상품 목록 가져오기 (memberNo 전달 시 해당 회원의 소속 단체 전용 상품 포함 — 공용 LM_PRODUCTS 캐시 오염 절대 차단)
  async getProducts(memberNo?: string | null): Promise<Product[]> {
    const cleanMemberNo = typeof memberNo === 'string' ? memberNo.trim() : '';
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    if (isConnected) {
      try {
        const qs = new URLSearchParams({ store_cd: this.getStoreCd() });
        if (cleanMemberNo) {
          qs.set('member_no', cleanMemberNo);
        }
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/products?${qs.toString()}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          const prods = await res.json();
          if (Array.isArray(prods)) {
            const normalizedProds = normalizeKioskProductsForCache(
              prods as Array<Product & Record<string, unknown>>
            );
            // Why(TargetGroup Cache Isolation): 회원 인증 카탈로그에는 단체 전용 상품이 포함되므로
            // 공용 localStorage('LM_PRODUCTS')에는 비회원 공개 카탈로그만 기록한다.
            if (!cleanMemberNo) {
              setJsonStorageIfChanged('LM_PRODUCTS', normalizedProds);
            }
            return normalizedProds;
          }
        }
      } catch (err) {
        console.error('Failed to fetch kiosk products catalog:', err);
      }
    }
    const cachedRaw = safeReadLocalJsonArray<Product>('LM_PRODUCTS');
    // 오프라인 공용 캐시에서 회원 종속 런타임 쿨타임 상태를 제거해 직전 회원 오염을 차단한다.
    return cachedRaw
      .filter((p) => isKioskChannelProduct(p) && !isKioskTargetGroupExclusiveProduct(p))
      .map((p) => ({
        ...p,
        repurchase_cooldown_active: false,
        repurchase_cooldown_until: null,
        repurchase_cooldown_until_label: null,
        repurchase_cooldown_remaining_min: null,
        repurchase_cooldown_reason: null,
      }));
  }

  // 7-1. Pre-VAN 재구매 보류시간(쿨타임) 실시간 서버 점검 (네트워크 단절 시 Fail-Closed)
  async checkRepurchaseCooldown(
    memberNo: string | null | undefined,
    items: Array<{ prod_cd: string; qty: number }>
  ): Promise<{
    blocked: boolean;
    requires_member: boolean;
    message?: string | null;
    violations: Array<{
      prod_cd: string;
      prod_nm: string;
      cooldown_min: number;
      violation_type: string;
      qty: number;
      cooldown_until_label?: string | null;
      remaining_min?: number | null;
      message: string;
    }>;
  }> {
    const storeCd = this.getStoreCd();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    let res: Response;
    try {
      res = await fetch(
        `${this.getBaseUrl()}/v1/kiosk/products/cooldown-check?store_cd=${encodeURIComponent(storeCd)}`,
        {
          method: 'POST',
          headers: {
            ...this.getSecureHeaders(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            store_cd: storeCd,
            member_no: memberNo && memberNo.trim() ? memberNo.trim() : null,
            items,
          }),
          signal: controller.signal,
        }
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(
        extractFastApiErrorMessage(errData, '재구매 보류시간 확인에 실패했습니다. 잠시 후 다시 시도해 주세요.')
      );
    }
    return (await res.json()) as {
      blocked: boolean;
      requires_member: boolean;
      message?: string | null;
      violations: Array<{
        prod_cd: string;
        prod_nm: string;
        cooldown_min: number;
        violation_type: string;
        qty: number;
        cooldown_until_label?: string | null;
        remaining_min?: number | null;
        message: string;
      }>;
    };
  }

  // 8. 신규 회원권/일일권 구매 처리
  async purchaseProduct(
    memberNo: string, 
    prodCd: string, 
    payAmt: number,
    apprNo?: string,
    vanTrNo?: string,
    couponNo?: string,
    discountAmount?: number,
    extraOrUsedPoints?: {
      usedPoints?: number;
      gradeDiscountAmount?: number;
      quantity?: number;
      terminalId?: string;
      cardNoMasked?: string;
      issuerName?: string;
      acquirerName?: string;
      installmentMonths?: number;
      rawData?: string;
      cardApproval?: Partial<CardApprovalResult>;
    } | number,
    gradeDiscountAmount?: number,
    cardApprovalArg?: Partial<CardApprovalResult>
  ): Promise<{ success: boolean; message: string; sale_id?: string; item_id?: number; start_date?: string; end_date?: string }> {
    let targetProd: Product | undefined;
    try {
      const products = await this.getProducts(memberNo);
      targetProd = products.find(p => p.prod_cd === prodCd);
    } catch {
      // ignore getProducts transient error when submitting already-approved payment
    }

    if (!targetProd && isDemoEnvironment()) {
      return { success: false, message: '상품 정보를 찾을 수 없습니다.' };
    }
    const effectiveTargetProd: Product = targetProd || ({
      prod_cd: prodCd,
      prod_nm: prodCd,
      standard_price: payAmt,
      sale_price: payAmt,
      logic_type: 'MEMBERSHIP',
    } as Product);

    const storeCd = this.getStoreCd();
    const extraPaymentInfo = typeof extraOrUsedPoints === 'object' && extraOrUsedPoints !== null
      ? extraOrUsedPoints
      : {
          usedPoints: typeof extraOrUsedPoints === 'number' ? extraOrUsedPoints : 0,
          gradeDiscountAmount: gradeDiscountAmount ?? 0,
          cardApproval: cardApprovalArg,
        };
    const cardApp = extraPaymentInfo?.cardApproval;
    const isConnected = !isDemoEnvironment();

    if (isConnected) {
      const effectiveApprNo = apprNo || cardApp?.auth_code || cardApp?.apprNo || null;
      const effectiveVanTrNo = vanTrNo || cardApp?.van_tr_no || effectiveApprNo || null;
      const isRealPurchaseCardWal =
        payAmt > 0 &&
        Boolean(effectiveApprNo) &&
        !String(effectiveApprNo).startsWith('FREE-') &&
        !String(effectiveApprNo).startsWith('POINT-') &&
        effectiveApprNo !== 'MEMBERSHIP';
      const purchaseQty = Math.max(
        1,
        Math.min(99, Math.floor(Number(extraPaymentInfo?.quantity ?? 1) || 1))
      );
      const walId = isRealPurchaseCardWal && effectiveApprNo
        ? PaymentOutboxManager.recordWalInFlight({
            storeCd,
            terminalId: extraPaymentInfo?.terminalId || cardApp?.terminal_id || this.getTerminalId(),
            authCode: effectiveApprNo,
            vanTrNo: effectiveVanTrNo || undefined,
            amount: payAmt,
            purpose: 'PURCHASE_PRODUCT',
            endpoint: '/v1/kiosk/products/purchase',
            payload: { memberNo, prodCd, payAmt, quantity: purchaseQty },
          })
        : null;
      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/products/purchase?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              member_no: memberNo,
              prod_cd: prodCd,
              pay_amt: payAmt,
              pay_method: 'CARD',
              store_cd: storeCd,
              quantity: purchaseQty,
              appr_no: effectiveApprNo,
              approval_no: effectiveApprNo,
              approval_dt: normalizeApprovalDtToIso(cardApp?.approved_at),
              van_tr_no: effectiveVanTrNo,
              coupon_no: couponNo || null,
              discount_amount: discountAmount || 0,
              used_points: extraPaymentInfo?.usedPoints ?? 0,
              grade_discount_amount: extraPaymentInfo?.gradeDiscountAmount ?? 0,
              terminal_id: extraPaymentInfo?.terminalId || cardApp?.terminal_id || this.getTerminalId(),
              card_no_masked: extraPaymentInfo?.cardNoMasked || cardApp?.card_no_masked || null,
              issuer_name: extraPaymentInfo?.issuerName || cardApp?.issuer_name || null,
              acquirer_name: extraPaymentInfo?.acquirerName || cardApp?.acquirer_name || null,
              installment_months: extraPaymentInfo?.installmentMonths ?? cardApp?.installment_months ?? 0,
              raw_data: extraPaymentInfo?.rawData || cardApp?.raw_response || null,
            }),
          },
          {
            label: '회원권 및 상품 구매 전산 등록',
            idempotencyKey:
              effectiveVanTrNo ||
              effectiveApprNo ||
              buildAttemptIdempotencyKey(`PURCHASE_${storeCd}_${memberNo || 'GUEST'}_${prodCd}_${payAmt}`),
          }
        );
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            success?: boolean;
            message?: string;
            sale_id?: string;
            item_id?: number;
            start_date?: string;
            end_date?: string;
          };
          if (data?.success === false) {
            return {
              success: false,
              message: data.message || '상품 구매 처리 실패',
            };
          }
          PaymentOutboxManager.removeEntry(walId);
          PaymentOutboxManager.removeByAuthCode(effectiveApprNo, storeCd);
          // Why(B-04): 백엔드 DB 커밋이 이미 확정된 직후 로컬 캐시(LM_SALES/LM_MEMBERS) 동기화 오류가
          // 예외로 전파되어 정상 결제 건이 자동 망취소되는 사고를 원천 차단한다.
          try {
            this.syncLocalMemberProduct(memberNo, effectiveTargetProd, payAmt, purchaseQty);
          } catch (cacheErr) {
            console.warn('[Kiosk Purchase] Post-commit local cache sync skipped:', cacheErr);
          }
          return {
            success: true,
            sale_id: data.sale_id,
            item_id: data.item_id,
            start_date: data.start_date,
            end_date: data.end_date,
            message: data.message || `${effectiveTargetProd.prod_nm} 구매 및 결제가 완료되었습니다.`
          };
        } else {
          const errData = await res.json().catch(() => ({ detail: '상품 구매 처리 실패' }));
          const errMsg = extractFastApiErrorMessage(errData, '상품 구매 처리 실패');
          return {
            success: false,
            message: errMsg
          };
        }
      } catch (err) {
        console.error('[Kiosk Purchase] 백엔드 구매 API 실패:', err);
        return {
          success: false,
          message: err instanceof Error ? err.message : '상품 구매 처리 실패'
        };
      }
    }

    // [Demo Mode Offline Fallback Only]
    const demoQty = Math.max(
      1,
      Math.min(
        99,
        Math.floor(
          Number(
            (typeof extraOrUsedPoints === 'object' && extraOrUsedPoints !== null
              ? extraOrUsedPoints.quantity
              : 1) ?? 1
          ) || 1
        )
      )
    );
    this.syncLocalMemberProduct(memberNo, effectiveTargetProd, payAmt, demoQty);
    return {
      success: true,
      message:
        demoQty > 1
          ? `${effectiveTargetProd.prod_nm} ${demoQty}개 구매 및 결제가 완료되었습니다.`
          : `${effectiveTargetProd.prod_nm} 구매 및 결제가 완료되었습니다.`,
    };
  }

  // 8-B. 일반 현물/음료 장바구니 다품목 일괄 구매 처리
  async purchaseCart(
    memberNo: string,
    cartItems: Array<{ prodCd: string; product?: Product; quantity: number }>,
    payAmt: number,
    apprNo?: string,
    vanTrNo?: string,
    couponNo?: string,
    discountAmount?: number,
    extraInfo?: {
      usedPoints?: number;
      gradeDiscountAmount?: number;
      terminalId?: string;
      cardNoMasked?: string;
      issuerName?: string;
      acquirerName?: string;
      installmentMonths?: number;
      rawData?: string;
      cardApproval?: Partial<CardApprovalResult>;
    }
  ): Promise<{ success: boolean; message: string; sale_id?: string }> {
    const normalizedItems = cartItems
      .map((item) => ({
        prod_cd: item.prodCd,
        quantity: Math.max(1, Math.min(99, Math.floor(Number(item.quantity) || 1))),
        product: item.product,
      }))
      .filter((item) => Boolean(item.prod_cd));

    if (normalizedItems.length === 0) {
      return { success: false, message: '장바구니에 담긴 상품이 없습니다.' };
    }

    const storeCd = this.getStoreCd();
    const cardApp = extraInfo?.cardApproval;
    const isConnected = !isDemoEnvironment();

    if (isConnected) {
      const effectiveApprNo = apprNo || cardApp?.auth_code || cardApp?.apprNo || null;
      const effectiveVanTrNo = vanTrNo || cardApp?.van_tr_no || effectiveApprNo || null;
      const isRealCartCardWal =
        payAmt > 0 &&
        Boolean(effectiveApprNo) &&
        !String(effectiveApprNo).startsWith('FREE-') &&
        !String(effectiveApprNo).startsWith('POINT-') &&
        effectiveApprNo !== 'MEMBERSHIP';
      const walId =
        isRealCartCardWal && effectiveApprNo
          ? PaymentOutboxManager.recordWalInFlight({
              storeCd,
              terminalId: extraInfo?.terminalId || cardApp?.terminal_id || this.getTerminalId(),
              authCode: effectiveApprNo,
              vanTrNo: effectiveVanTrNo || undefined,
              amount: payAmt,
              purpose: 'PURCHASE_PRODUCT',
              endpoint: '/v1/kiosk/products/purchase-cart',
              payload: {
                memberNo,
                items: normalizedItems.map((i) => ({ prod_cd: i.prod_cd, quantity: i.quantity })),
                payAmt,
              },
            })
          : null;
      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/products/purchase-cart?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              member_no: memberNo,
              items: normalizedItems.map((i) => ({ prod_cd: i.prod_cd, quantity: i.quantity })),
              pay_amt: payAmt,
              pay_method: 'CARD',
              store_cd: storeCd,
              appr_no: effectiveApprNo,
              approval_no: effectiveApprNo,
              approval_dt: normalizeApprovalDtToIso(cardApp?.approved_at),
              van_tr_no: effectiveVanTrNo,
              coupon_no: couponNo || null,
              discount_amount: discountAmount || 0,
              used_points: extraInfo?.usedPoints ?? 0,
              grade_discount_amount: extraInfo?.gradeDiscountAmount ?? 0,
              terminal_id: extraInfo?.terminalId || cardApp?.terminal_id || this.getTerminalId(),
              card_no_masked: extraInfo?.cardNoMasked || cardApp?.card_no_masked || null,
              issuer_name: extraInfo?.issuerName || cardApp?.issuer_name || null,
              acquirer_name: extraInfo?.acquirerName || cardApp?.acquirer_name || null,
              installment_months: extraInfo?.installmentMonths ?? cardApp?.installment_months ?? 0,
              raw_data: extraInfo?.rawData || cardApp?.raw_response || null,
            }),
          },
          {
            label: '장바구니 상품 구매 전산 등록',
            idempotencyKey:
              effectiveVanTrNo ||
              effectiveApprNo ||
              buildAttemptIdempotencyKey(
                `CART_${storeCd}_${memberNo || 'GUEST'}_${normalizedItems.map((i) => `${i.prod_cd}x${i.quantity}`).join('_')}_${payAmt}`
              ),
          }
        );
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            success?: boolean;
            message?: string;
            sale_id?: string;
          };
          if (data?.success === false) {
            return {
              success: false,
              message: data.message || '장바구니 결제 처리 실패',
            };
          }
          PaymentOutboxManager.removeEntry(walId);
          PaymentOutboxManager.removeByAuthCode(effectiveApprNo, storeCd);
          // Why(B-04): 백엔드 DB 커밋 확정 후 로컬 캐시 오류가 망취소를 유발하지 않도록 격리
          try {
            for (const item of normalizedItems) {
              if (item.product) {
                this.syncLocalMemberProduct(memberNo, item.product, 0, item.quantity);
              }
            }
          } catch (cacheErr) {
            console.warn('[Kiosk Cart Purchase] Post-commit local cache sync skipped:', cacheErr);
          }
          return {
            success: true,
            sale_id: data.sale_id,
            message: data.message || '장바구니 상품 구매 및 결제가 완료되었습니다.',
          };
        }
        const errData = await res.json().catch(() => ({ detail: '장바구니 결제 처리 실패' }));
        const errMsg = extractFastApiErrorMessage(errData, '장바구니 결제 처리 실패');
        return { success: false, message: errMsg };
      } catch (err) {
        console.error('[Kiosk Cart Purchase] 백엔드 장바구니 API 실패:', err);
        return {
          success: false,
          message: err instanceof Error ? err.message : '장바구니 결제 처리 실패',
        };
      }
    }

    // [Demo Mode Offline Fallback Only]
    for (const item of normalizedItems) {
      const target = item.product || ({ prod_cd: item.prod_cd, prod_nm: item.prod_cd, standard_price: 0, logic_type: 'RETAIL' } as Product);
      this.syncLocalMemberProduct(memberNo, target, 0, item.quantity);
    }
    const summaryNm =
      normalizedItems.length === 1
        ? normalizedItems[0].product?.prod_nm || normalizedItems[0].prod_cd
        : `${normalizedItems[0].product?.prod_nm || normalizedItems[0].prod_cd} 외 ${normalizedItems.length - 1}건`;
    return {
      success: true,
      message: `${summaryNm} 구매 및 결제가 완료되었습니다.`,
    };
  }

  private syncLocalMemberProduct(memberNo: string, targetProd: Product, payAmt: number, quantity: number = 1) {
    const cleanMemberNo = String(memberNo || '').trim();
    const syncedToday = TimeMaster.getSyncedDate();
    const safeQty = Math.max(1, Math.min(99, Math.floor(Number(quantity) || 1)));

    // 데모/로컬 재고 관리 현물 상품은 구매 수량만큼 로컬 재고 즉시 반영
    if (targetProd.is_stock_managed) {
      try {
        const cachedProds = JSON.parse(localStorage.getItem('LM_PRODUCTS') || '[]') as Product[];
        let stockChanged = false;
        const nextProds = cachedProds.map((p) => {
          if (p.prod_cd !== targetProd.prod_cd || !p.is_stock_managed) return p;
          const prevStock = typeof p.current_stock === 'number' ? p.current_stock : 0;
          stockChanged = true;
          return { ...p, current_stock: Math.max(0, prevStock - safeQty) };
        });
        if (stockChanged) {
          localStorage.setItem('LM_PRODUCTS', JSON.stringify(nextProds));
        }
      } catch {
        // ignore local demo stock cache error
      }
    }

    // 비회원(GUEST) 현물 구매 시 LM_MEMBERS에 가짜 회원을 생성하지 않고 매출 원장(LM_SALES)만 적재
    if (!cleanMemberNo || cleanMemberNo.toUpperCase() === 'GUEST') {
      const sales = safeReadLocalJsonArray<unknown>('LM_SALES');
      sales.push({
        sale_id: `S-${Date.now()}`,
        sale_dt: TimeMaster.getKstYmd(syncedToday).replace(/-/g, ''),
        total_amt: payAmt,
        pay_amt: payAmt,
        pay_method: 'CARD',
        items: safeQty > 1 ? `${targetProd.prod_nm} x${safeQty}` : targetProd.prod_nm,
        qty: safeQty,
        status: 'COMPLETED',
      });
      const trimmedSales = sales.length > MAX_LOCAL_SALES_CACHE ? sales.slice(-MAX_LOCAL_SALES_CACHE) : sales;
      safeWriteLocalJson('LM_SALES', trimmedSales);
      return;
    }

    if (isDemoEnvironment()) {
      const members = safeReadLocalJsonArray<Member>('LM_MEMBERS');
      let mIdx = members.findIndex(m => m.member_no === cleanMemberNo);

      if (mIdx === -1) {
        const newMember: Member = {
          member_no: cleanMemberNo,
          member_name: '김골프',
          hp: '010-1234-5678',
          email: '',
          member_grade: '일반',
          grade_cd: 'GENERAL',
          status_cd: 'ACTIVE',
          total_point: 0,
          discount_rate: 0
        };
        members.push(newMember);
        mIdx = members.length - 1;
      }

      if (mIdx !== -1) {
        members[mIdx].recent_product_nm = targetProd.prod_nm;
        
        if (targetProd.days) {
          const exp = new Date(syncedToday.getTime());
          exp.setDate(exp.getDate() + targetProd.days);
          members[mIdx].expiry_date = TimeMaster.getKstYmd(exp);
          members[mIdx].remain_days = targetProd.days;
        }
        safeWriteLocalJson('LM_MEMBERS', members);
      }
    }

    const sales = safeReadLocalJsonArray<unknown>('LM_SALES');
    sales.push({
      sale_id: `S-${Date.now()}`,
      sale_dt: TimeMaster.getKstYmd(syncedToday).replace(/-/g, ''),
      total_amt: payAmt,
      pay_amt: payAmt,
      pay_method: 'CARD',
      items: targetProd.prod_nm,
      status: 'COMPLETED'
    });
    const trimmedSales = sales.length > MAX_LOCAL_SALES_CACHE ? sales.slice(-MAX_LOCAL_SALES_CACHE) : sales;
    safeWriteLocalJson('LM_SALES', trimmedSales);
  }

  // 9. 라카 목록 가져오기 (로컬 캐시/데모 폴백 전용 — 온라인 회원 조회는 getMemberLockers 사용, M-02 미존재 404 경로 제거)
  async getLockers(): Promise<Locker[]> {
    return safeReadLocalJsonArray<Locker>('LM_LOCKERS');
  }
  
  // 9-1. 특정 회원의 라카 가져오기
  async getMemberLockers(memberNo: string): Promise<Locker[]> {
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    if (isConnected) {
      try {
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/members/${encodeURIComponent(memberNo)}/lockers?store_cd=${encodeURIComponent(this.getStoreCd())}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          return await res.json() as Locker[];
        }
      } catch (err) {
        console.error('Failed to fetch member lockers from backend:', err);
      }
    }
    const all = await this.getLockers();
    return all.filter(l => l.member_no === memberNo && (l.status === 'OCCUPIED' || l.status === 'EXPIRED'));
  }


  // 9.1 라카 연장 홀드 API (백엔드 HOLD 예약 생성)
  async holdLockerExtension(
    lockerId: number | string,
    amount: number,
    prodCd: string,
    memberNo?: string,
    lockerNo?: number | string,
    terminalId?: string
  ): Promise<{ success: boolean; res_id: string; resId: string; message: string }> {
    const isConnected = !isDemoEnvironment();
    const storeCd = this.getStoreCd();
    const numericLockerId = Number(lockerId);
    const payloadLockerId = !Number.isNaN(numericLockerId) && numericLockerId > 0 ? numericLockerId : 0;
    if (isConnected || !isDemoEnvironment()) {
      try {
        const payloadBody: Record<string, unknown> = {
          locker_id: payloadLockerId,
          locker_no: lockerNo ?? lockerId,
          member_no: memberNo || undefined,
          amount,
          prod_cd: prodCd,
        };
        if (terminalId) {
          payloadBody.terminal_id = terminalId;
        }
        const effTerminal = terminalId || this.getTerminalId();
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/lockers/extend/hold?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({
              'Content-Type': 'application/json',
              'x-terminal-id': effTerminal,
            }),
            body: JSON.stringify(payloadBody)
          },
          {
            label: '라카 연장 대기 등록',
            idempotencyKey: buildAttemptIdempotencyKey(`LOCKER_HOLD_${storeCd}_${effTerminal}_${payloadLockerId || lockerId}_${prodCd}`),
          }
        );
        if (res.ok) {
          const data = await res.json();
          const rId = data.res_id || data.resId || '';
          return {
            success: data.success !== false && Boolean(rId),
            res_id: rId,
            resId: rId,
            message: data.message || '라카 연장 대기 완료'
          };
        } else {
          const errData = await res.json().catch(() => ({ detail: '라카 연장 예약 생성 실패' }));
          const errMsg = extractFastApiErrorMessage(errData, '라카 연장 예약 생성 실패');
          return { success: false, res_id: '', resId: '', message: errMsg };
        }
      } catch (err) {
        console.error('[Locker Hold API] 백엔드 HOLD 생성 실패:', err);
        return {
          success: false,
          res_id: '',
          resId: '',
          message: err instanceof Error ? err.message : '라카 연장 예약 생성 중 통신 오류가 발생했습니다.'
        };
      }
    }
    if (!isDemoEnvironment()) {
      return {
        success: false,
        res_id: '',
        resId: '',
        message: '서버 통신 오류로 라카 연장 예약 생성에 실패했습니다.'
      };
    }
    const resId = `RES_LOCKER_${Date.now()}_${lockerId}`;
    return { success: true, res_id: resId, resId, message: '오프라인 라카 연장 대기 완료' };
  }

  // 10. 라카 연장 처리
  async extendLocker(
    lockerNo: number | string, 
    extendDays: number, 
    payAmt: number,
    resId?: string,
    couponNo?: string,
    couponDiscount?: number,
    extraOrUsedPoints?: {
      usedPoints?: number;
      gradeDiscountAmount?: number;
      prodCd?: string;
      apprNo?: string;
      memberNo?: string;
      member_no?: string;
      cardApproval?: Partial<CardApprovalResult>;
    } | number,
    gradeDiscountAmount?: number,
    cardApprovalArg?: Partial<CardApprovalResult> & {
      prodCd?: string;
      apprNo?: string;
      memberNo?: string;
      member_no?: string;
    }
  ): Promise<{ success: boolean; message: string; start_date?: string; end_date?: string; locker_no?: string; locker_status?: string }> {
    if (!resId) {
      return { success: false, message: '라카 연장 예약 번호(resId)가 누락되었습니다.' };
    }

    const extraPaymentInfo = typeof extraOrUsedPoints === 'object' && extraOrUsedPoints !== null
      ? extraOrUsedPoints
      : {
          usedPoints: typeof extraOrUsedPoints === 'number' ? extraOrUsedPoints : 0,
          gradeDiscountAmount: gradeDiscountAmount ?? 0,
          prodCd: cardApprovalArg?.prodCd,
          apprNo: cardApprovalArg?.apprNo,
          cardApproval: cardApprovalArg,
        };

    const isConnected = !isDemoEnvironment();
    let backendStartDate: string | undefined;
    let backendEndDate: string | undefined;
    let backendLockerNo: string | undefined;
    let backendLockerStatus: string | undefined;

    if (isConnected || !isDemoEnvironment()) {
      const cardApp = extraPaymentInfo?.cardApproval;
      const effectiveApprNo = cardApp?.auth_code || cardApp?.apprNo || extraPaymentInfo?.apprNo || null;
      const isRealLockerCardWal =
        payAmt > 0 &&
        Boolean(effectiveApprNo) &&
        !String(effectiveApprNo).startsWith('FREE-') &&
        !String(effectiveApprNo).startsWith('POINT-') &&
        effectiveApprNo !== 'MEMBERSHIP';
      const lockerWalId = isRealLockerCardWal && effectiveApprNo
        ? PaymentOutboxManager.recordWalInFlight({
            storeCd: this.getStoreCd(),
            terminalId: cardApp?.terminal_id || this.getTerminalId(),
            authCode: effectiveApprNo,
            vanTrNo: cardApp?.van_tr_no,
            amount: payAmt,
            purpose: 'EXTEND_LOCKER',
            endpoint: '/v1/kiosk/payment-webhook',
            payload: { resId, lockerNo, extendDays, payAmt },
          })
        : null;
      try {
        const resolvedLockerPayMethod =
          payAmt === 0
            ? ((extraPaymentInfo?.usedPoints ?? 0) > 0 ? 'POINT' : 'COUPON')
            : 'CARD';
        const webhookRes = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/payment-webhook?store_cd=${encodeURIComponent(this.getStoreCd())}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              res_id: resId,
              amount: payAmt,
              payment_method: resolvedLockerPayMethod,
              terminal_id: cardApp?.terminal_id || this.getTerminalId(),
              coupon_no: couponNo || null,
              coupon_discount: couponDiscount || 0,
              used_points: extraPaymentInfo?.usedPoints ?? 0,
              grade_discount_amount: extraPaymentInfo?.gradeDiscountAmount ?? 0,
              prod_cd: extraPaymentInfo?.prodCd || null,
              approval_no: effectiveApprNo,
              van_tr_no: cardApp?.van_tr_no || effectiveApprNo || null,
              card_no_masked: cardApp?.card_no_masked || null,
              issuer_name: cardApp?.issuer_name || null,
              acquirer_name: cardApp?.acquirer_name || null,
              installment_months: cardApp?.installment_months ?? 0,
              raw_data: cardApp?.raw_response || null,
            }),
          },
          {
            label: '라카 연장 결제 확정',
            idempotencyKey: cardApp?.van_tr_no || effectiveApprNo || resId,
          }
        );
        if (!webhookRes.ok) {
          const errData = await webhookRes.json().catch(() => ({ detail: `라카 연장 결제 확정 실패 (HTTP ${webhookRes.status})` }));
          const errMsg = extractFastApiErrorMessage(errData, '라카 연장 결제 확정에 실패했습니다.');
          return { success: false, message: errMsg };
        }
        const webhookData = await webhookRes.json().catch(() => ({}));
        if (webhookData && webhookData.success === false) {
          return { success: false, message: webhookData.message || '라카 연장 처리에 실패했습니다.' };
        }
        PaymentOutboxManager.removeEntry(lockerWalId);
        PaymentOutboxManager.removeByAuthCode(effectiveApprNo || undefined, this.getStoreCd());
        backendStartDate = webhookData?.start_date || webhookData?.start_dt;
        backendEndDate = webhookData?.end_date || webhookData?.end_dt;
        backendLockerNo = webhookData?.locker_no ? String(webhookData.locker_no) : undefined;
        backendLockerStatus = webhookData?.locker_status ? String(webhookData.locker_status) : undefined;
      } catch (err) {
        console.error('[Locker Webhook] 백엔드 웹훅 전송 실패:', err);
        return {
          success: false,
          message: err instanceof Error ? err.message : '라카 연장 결제 처리 중 서버 통신 오류가 발생했습니다.'
        };
      }
    }

    const memberNo =
      (typeof extraOrUsedPoints === 'object' && extraOrUsedPoints !== null
        ? extraOrUsedPoints.memberNo || extraOrUsedPoints.member_no
        : undefined) ||
      cardApprovalArg?.memberNo ||
      cardApprovalArg?.member_no;

    const todayKstYmd = TimeMaster.getKstYmd(new Date());
    const parseYmdLocal = (ymd: string): Date | null => {
      const cleaned = (ymd || '').replace(/[^0-9]/g, '');
      if (cleaned.length !== 8) return null;
      const y = Number(cleaned.slice(0, 4));
      const m = Number(cleaned.slice(4, 6)) - 1;
      const d = Number(cleaned.slice(6, 8));
      const dt = new Date(y, m, d, 0, 0, 0, 0);
      return Number.isNaN(dt.getTime()) ? null : dt;
    };
    const todayDate = parseYmdLocal(todayKstYmd) || new Date();
    todayDate.setHours(0, 0, 0, 0);

    // Why(B-04): 온라인 웹훅이 이미 DB 커밋을 완료한 직후 손상된 LM_LOCKERS/LM_MEMBERS/LM_SALES 파싱·용량 오류로
    // 예외가 전파되어 정상 연장된 라카 결제가 자동 망취소되는 사고를 원천 차단한다.
    let computedStartYmd = todayKstYmd;
    let computedEndYmd = backendEndDate || '';
    let resolvedLockerNo = backendLockerNo || String(lockerNo);
    const lockers = safeReadLocalJsonArray<Locker>('LM_LOCKERS');
    const lockerNoStr = String(lockerNo).trim();
    const lockerNoNum = Number(lockerNoStr);
    let lIdx = lockers.findIndex(l => {
      if (String(l.locker_no).trim() === lockerNoStr || String(l.locker_id ?? '').trim() === lockerNoStr) {
        return true;
      }
      if (!Number.isNaN(lockerNoNum) && lockerNoNum > 0) {
        return Number(l.locker_no) === lockerNoNum || Number(l.locker_id) === lockerNoNum;
      }
      return false;
    });

    if (lIdx === -1) {
      lockers.push({
        locker_id: !Number.isNaN(lockerNoNum) && lockerNoNum > 0 ? lockerNoNum : undefined,
        locker_no: backendLockerNo || lockerNo,
        status: 'OCCUPIED',
        end_dt: '',
        member_no: memberNo || 'GUEST'
      });
      lIdx = lockers.length - 1;
    }

    if (lIdx !== -1) {
      const rawEnd = (lockers[lIdx].end_dt || '').trim();
      const parsedEnd = parseYmdLocal(rawEnd);

      const calcStartDate = new Date(todayDate);
      const calcEndDate = new Date(todayDate);
      if (parsedEnd) {
        // A안 소급 기산 통일: 기존 만료일이 존재하면 만료 여부와 무관하게 기존 만료일 익일부터 연속 연장
        calcStartDate.setTime(parsedEnd.getTime());
        calcStartDate.setDate(calcStartDate.getDate() + 1);
        calcEndDate.setTime(parsedEnd.getTime());
        calcEndDate.setDate(calcEndDate.getDate() + extendDays);
      } else {
        // 기존 만료일 결손 시 신규 기준: 당일 포함 N일 (today + max(0, extendDays - 1))
        calcEndDate.setDate(calcEndDate.getDate() + Math.max(0, extendDays - 1));
      }

      computedStartYmd = TimeMaster.getKstYmd(calcStartDate);
      computedEndYmd = TimeMaster.getKstYmd(calcEndDate);

      const finalEndYmd = backendEndDate || computedEndYmd;
      const parsedFinalEnd = parseYmdLocal(finalEndYmd);
      const computedStatus =
        backendLockerStatus ||
        (parsedFinalEnd && parsedFinalEnd.getTime() < todayDate.getTime() ? 'EXPIRED' : 'OCCUPIED');

      lockers[lIdx].status = computedStatus;
      lockers[lIdx].end_dt = finalEndYmd;
      resolvedLockerNo = backendLockerNo || String(lockers[lIdx].locker_no || lockerNo);
      safeWriteLocalJson('LM_LOCKERS', lockers);

      const targetMemberNo = lockers[lIdx].member_no || memberNo;
      if (targetMemberNo && isDemoEnvironment()) {
        const members = safeReadLocalJsonArray<Member>('LM_MEMBERS');
        const mIdx = members.findIndex(m => m.member_no === targetMemberNo);
        if (mIdx !== -1) {
          members[mIdx].locker_expiry_date = lockers[lIdx].end_dt;
          safeWriteLocalJson('LM_MEMBERS', members);
        }
      }

      const sales = safeReadLocalJsonArray<unknown>('LM_SALES');
      sales.push({
        sale_id: `S-${Date.now()}`,
        sale_dt: todayKstYmd.replace(/-/g, ''),
        total_amt: payAmt,
        pay_amt: payAmt,
        pay_method: 'CARD',
        items: `라카 ${backendLockerNo || lockerNo}번 연장 ${extendDays}일`,
        status: 'COMPLETED'
      });
      const trimmedSales = sales.length > MAX_LOCAL_SALES_CACHE ? sales.slice(-MAX_LOCAL_SALES_CACHE) : sales;
      safeWriteLocalJson('LM_SALES', trimmedSales);
    }

    await this.writeKioskLog('LOCKER_EXTEND', `라카 ${backendLockerNo || lockerNo}번 ${extendDays}일 연장 완료`, memberNo || undefined).catch((logErr) => {
      console.warn('[Locker Extend] Post-commit audit log failed:', logErr);
    });

    return {
      success: true,
      start_date: backendStartDate || computedStartYmd,
      end_date: backendEndDate || computedEndYmd || undefined,
      locker_no: resolvedLockerNo,
      locker_status: backendLockerStatus,
      message: `라카 ${backendLockerNo || lockerNo}번 연장 결제가 완료되었습니다.`
    };
  }

  private _lastErrorReportMap: Map<string, number> = new Map();

  private _resolveBlackBoxCategory(action: string): KioskBlackBoxCategory {
    if (action.startsWith('STEP_')) return 'STEP';
    if (action.startsWith('AUTH_') || action.startsWith('FACE_') || action.includes('REGISTER')) return 'AUTH';
    if (action.startsWith('BAY_MOVE')) return 'MOVE';
    if (action.startsWith('BAY_ALLOCATE') || action.startsWith('PAR3_')) return 'ALLOCATION';
    if (action.startsWith('CHECKIN_')) return 'CHECKIN';
    if (action.startsWith('LOCKER_')) return 'LOCKER';
    if (action.startsWith('PRODUCT_')) return 'PURCHASE';
    if (action.startsWith('PAYMENT_') || action === 'VAN_ERROR') return 'PAYMENT';
    if (action.startsWith('HW_')) return 'HW_STATUS';
    if (action === 'STAFF_CALL') return 'STAFF_CALL';
    if (action === 'UI_ERROR_MODAL' || action === 'RUNTIME_CRASH') return 'UI_ERROR';
    if (action.endsWith('_ERROR') || action.endsWith('_FAIL')) return 'API_ERROR';
    return 'AUDIT';
  }

  /**
   * 키오스크 에러·하드웨어 단절·직원 호출 시에만 직전 15건의 블랙박스 동선과 함께
   * 백엔드 `POST /api/system-logs/client-error`로 비동기(Fire-and-Forget) 보고합니다.
   * (평시 네트워크/CPU 부하 0%, 3초 중복 쿨다운 및 3초 타임아웃 적용)
   */
  reportKioskErrorToServer(params: {
    action: string;
    detail: string;
    memberNo?: string;
    traceId?: string;
    errorType?:
      | 'KIOSK_CLIENT_ERROR'
      | 'KIOSK_HW_ERROR'
      | 'KIOSK_HW_WARN'
      | 'KIOSK_HW_RECOVERED'
      | 'KIOSK_STAFF_CALL'
      | 'NETWORK_OFFLINE';
    stack?: string;
    extraContext?: Record<string, unknown>;
  }): void {
    try {
      const dedupeKey = `${params.action}:${params.detail.slice(0, 120)}`;
      const nowMs = Date.now();
      const prevMs = this._lastErrorReportMap.get(dedupeKey) || 0;
      if (nowMs - prevMs < 3000) {
        return;
      }
      if (this._lastErrorReportMap.size > 100) {
        this._lastErrorReportMap.clear();
      }
      this._lastErrorReportMap.set(dedupeKey, nowMs);

      const storeCd = this.getStoreCd();
      const terminalId = this.getTerminalId() || 'KIOSK-01';
      const blackboxText = getFormattedKioskBlackBoxText(15);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);

      fetch(`${this.getBaseUrl()}/system-logs/client-error`, {
        method: 'POST',
        headers: this.getSecureHeaders({
          'Content-Type': 'application/json',
          'x-store-cd': storeCd,
          'x-kiosk-ws-key': KIOSK_WS_KEY,
        }),
        body: JSON.stringify({
          store_cd: storeCd.slice(0, 20),
          terminal_id: terminalId.slice(0, 100),
          error_type: params.errorType || 'KIOSK_CLIENT_ERROR',
          action_type: params.action.slice(0, 100),
          trace_id: (params.traceId || '').slice(0, 64) || undefined,
          message: `[KIOSK:${terminalId}] [${params.action}] ${params.detail}`.slice(0, 950),
          stack: params.stack ? params.stack.slice(0, 4500) : undefined,
          url: typeof window !== 'undefined' ? window.location.pathname || '/kiosk' : '/kiosk',
          user_agent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 450) : 'GOLFOS-KIOSK',
          timestamp: new Date().toISOString(),
          blackbox_logs: blackboxText.slice(0, 14000),
          extra_context: {
            member_no: params.memberNo || 'GUEST',
            device_name: getKioskSettings().deviceName || terminalId,
            ...(params.extraContext || {}),
          },
        }),
        signal: controller.signal,
      })
        .catch(() => {
          // 백엔드 오프라인 시 키오스크 UI에 일절 영향을 주지 않도록 무소음 처리
        })
        .finally(() => {
          clearTimeout(timer);
        });
    } catch {
      // 무소음 방어
    }
  }

  // 11. 무인 기기 시스템 감사 로그 (Kiosk System Audit Log) 기록
  async writeKioskLog(
    action: string,
    detail: string,
    memberNo?: string,
    extraContext?: Record<string, unknown>
  ): Promise<void> {
    const logId = `L-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const traceId = `TR-${Math.floor(100000 + Math.random() * 900000)}`;
    const now = new Date();
    const terminalId = this.getTerminalId();

    // Why(B-04): 감사 로그 localStorage 파싱·용량 예외가 결제 확정 후 흐름을 절대 중단시키지 않도록 완전 격리
    const logs = safeReadLocalJsonArray<unknown>('LM_KIOSK_AUDIT_LOGS');
    logs.push({
      log_id: logId,
      timestamp: now.toISOString(),
      action_type: action,
      detail: detail,
      member_no: memberNo || 'GUEST',
      terminal_id: terminalId,
      trace_id: traceId
    });
    // 최근 500개만 관리 (오버헤드 방지)
    const trimmedLogs = logs.length > 500 ? logs.slice(-500) : logs;
    safeWriteLocalJson('LM_KIOSK_AUDIT_LOGS', trimmedLogs);
    console.log(`[LM_KIOSK_AUDIT_LOG] [${action}] ${detail} (Trace ID: ${logId})`);

    const category = this._resolveBlackBoxCategory(action);
    const extraHwCode = typeof extraContext?.hw_code === 'string' ? extraContext.hw_code.toUpperCase() : '';
    const isHwOffline =
      action.startsWith('HW_HEARTBEAT_') &&
      (detail.includes('-> OFFLINE') ||
        detail.includes('상태 유지 재보고') ||
        extraHwCode === 'PAPER_OUT' ||
        extraHwCode === 'COVER_OPEN' ||
        extraHwCode === 'OFFLINE');
    const isHwWarn = action === 'HW_HEARTBEAT_PRINTER_NEAR_END' || action === 'KIOSK_HW_WARN';
    const isHwRecovered =
      (action.startsWith('HW_HEARTBEAT_') && detail.includes('-> ONLINE')) ||
      action === 'HW_HEARTBEAT_PRINTER_RECOVERED' ||
      action === 'HW_HEARTBEAT_VCAT_RECOVERED';
    const isHwAction = isHwOffline || action === 'HW_START_ERROR' || action === 'VAN_ERROR' || action === 'KIOSK_HW_ERROR';
    const isStaffCall = action === 'STAFF_CALL';
    const isNetworkOffline = action === 'NETWORK_OFFLINE' || action.startsWith('NETWORK_OFFLINE');
    const isErrorAction =
      isHwAction ||
      isHwWarn ||
      isStaffCall ||
      isNetworkOffline ||
      action.endsWith('_ERROR') ||
      action.endsWith('_FAIL') ||
      action === 'UI_ERROR_MODAL' ||
      action === 'RUNTIME_CRASH';

    recordKioskBlackBox(
      category,
      `[${action}] ${detail}`,
      memberNo ? { memberNo, terminalId } : { terminalId },
      isErrorAction ? { appCode: action, appMessage: detail, traceId } : undefined
    );

    if (isErrorAction || isHwRecovered) {
      const errorType = isStaffCall
        ? 'KIOSK_STAFF_CALL'
        : isHwRecovered
        ? 'KIOSK_HW_RECOVERED'
        : isHwWarn
        ? 'KIOSK_HW_WARN'
        : isHwAction
        ? 'KIOSK_HW_ERROR'
        : isNetworkOffline
        ? 'NETWORK_OFFLINE'
        : 'KIOSK_CLIENT_ERROR';
      this.reportKioskErrorToServer({
        action,
        detail,
        memberNo,
        traceId,
        errorType,
        extraContext,
      });
    }
  }

  // 감사 로그 전체 조회
  async getKioskLogs(): Promise<KioskAuditLogItem[]> {
    return safeReadLocalJsonArray<KioskAuditLogItem>('LM_KIOSK_AUDIT_LOGS');
  }

  // 12. 키오스크 신규 회원 가입 (30초 즉석 회원가입)
  async registerMember(
    name: string, 
    hp: string, 
    email: string,
    faceRegistered: boolean = false,
    faceVectorId: string | null = null,
    gender: 'M' | 'F' = 'M',
    marketingAgree: boolean = false,
    referrerHp: string | null = null,
    privacyAgree: boolean = true
  ): Promise<{ success: boolean; member?: Member; message: string }> {
    if (!privacyAgree) {
      return { success: false, message: '필수 개인정보 수집 및 키오스크 이용약관에 동의해 주세요.' };
    }
    const isDemo = isDemoEnvironment();
    const isConnected = !isDemo ? true : await this.checkConnection();
    const storeCd = this.getStoreCd();
    const cleanName = name.trim();

    if (isConnected) {
      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/member?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              member_name: cleanName,
              hp: hp,
              email: email,
              store_cd: storeCd,
              gender: gender,
              face_auth_yn: faceRegistered ? 'Y' : 'N',
              privacy_agree_yn: privacyAgree ? 'Y' : 'N',
              marketing_agree_yn: marketingAgree ? 'Y' : 'N',
              referrer_hp: referrerHp || undefined
            })
          },
          { label: '신규 회원가입 등록' }
        );
        if (res.ok) {
          const created = await res.json();
          created.face_registered = Boolean(created.face_registered);
          created.face_vector_id = faceVectorId;
          created.store_cd = storeCd;
          // Why(H-07/MEDIUM-2): 공용 키오스크 운영 모드에서는 신규 가입 회원의 평문 PII를 localStorage['LM_MEMBERS']에 영속하지 않는다.
          if (isDemoEnvironment()) {
            const members = safeReadLocalJsonArray<Member>('LM_MEMBERS');
            const existingIdx = members.findIndex(m => m.member_no === created.member_no);
            if (existingIdx >= 0) members[existingIdx] = created;
            else members.push(created);
            safeWriteLocalJson('LM_MEMBERS', members);
          }
          await this.writeKioskLog('MEMBER_REGISTER', `신규 회원 등록 성공 (백엔드): ${maskDisplayName(cleanName)} (${maskHp(hp)})`, created.member_no);
          return { success: true, member: created, message: '회원가입이 성공적으로 완료되었습니다.' };
        } else {
          const errData = await res.json().catch(() => ({ detail: '회원 등록 중 에러가 발생했습니다.' }));
          const errMsg = extractFastApiErrorMessage(errData, '회원 등록 실패');
          return { success: false, message: errMsg };
        }
      } catch (err) {
        console.error('Backend registration failed:', err);
        return { success: false, message: '서버 통신 오류로 회원가입에 실패했습니다. 잠시 후 다시 시도해 주세요.' };
      }
    }

    // EdgeDB 데모 모드 폴백
    try {
      const members = JSON.parse(localStorage.getItem('LM_MEMBERS') || '[]') as Member[];
      const cleanHp = hp.replace(/[^0-9]/g, '');
      const dup = members.find(m => m.hp && m.hp.replace(/[^0-9]/g, '') === cleanHp);
      if (dup) {
        if ((dup.status_cd && dup.status_cd !== '10' && dup.status_cd !== 'ACTIVE') || dup.use_yn === 'N' || dup.deleted_at) {
          return { success: false, message: '이미 등록된 휴대폰 번호(휴면/탈퇴/이용제한 상태)입니다. 프런트 데스크에 문의해 주세요.' };
        }
        return { success: false, message: '이미 등록된 휴대폰 번호입니다.' };
      }
      const newMember: Member = {
        member_no: `M${Date.now().toString().slice(-6)}`,
        member_name: cleanName,
        hp,
        email: email || '',
        gender,
        member_grade: 'GENERAL',
        grade_cd: 'GENERAL',
        status_cd: 'ACTIVE',
        face_registered: faceRegistered,
        face_vector_id: faceVectorId,
        assets: [],
        total_point: 0
      };
      members.push(newMember);
      safeWriteLocalJson('LM_MEMBERS', members);
      await this.writeKioskLog('MEMBER_REGISTER', `신규 회원 등록 성공 (EdgeDB): ${maskDisplayName(cleanName)} (${maskHp(hp)})`, newMember.member_no);
      return { success: true, member: newMember, message: '회원가입이 성공적으로 완료되었습니다.' };
    } catch {
      return { success: false, message: '서버 통신 오류로 회원가입에 실패했습니다.' };
    }
  }

  /**
   * 매장 메타데이터(integration.face_terminals)에 키오스크 전용 활성 안면단말기가 실제로 존재하는지 엄격 판정합니다.
   * - POS 전용 단말기만 있는 매장에서 키오스크 셀프 안면등록 버튼이 오노출되어 카운터 카메라가 켜지는 사고를 차단합니다.
   * - 백엔드(face_terminal_service.py)는 레거시 단일 face_terminal_ip를 role='POS'로 정의하므로,
   *   반드시 face_terminals 배열 내 role/device_type/name/id가 KIOSK(키오스크)인 활성 단말기가 1대 이상일 때만 true를 반환합니다.
   */
  hasDedicatedKioskFaceTerminal(metaData?: unknown): boolean {
    try {
      let rawMeta = metaData;
      if (!rawMeta) {
        const cachedStore = JSON.parse(localStorage.getItem('LM_STORE_INFO') || '{}') as { meta_data?: unknown };
        rawMeta = cachedStore?.meta_data;
      }
      const meta = (typeof rawMeta === 'string' ? JSON.parse(rawMeta) : rawMeta) as KioskStoreMetaData | null | undefined;
      const integration = meta?.integration;
      if (!integration || integration.face_terminal_yn !== true) {
        return false;
      }
      if (Array.isArray(integration.face_terminals) && integration.face_terminals.length > 0) {
        return integration.face_terminals.some((t) => {
          if (!t || t.is_active === false || typeof t.ip !== 'string' || t.ip.trim().length === 0) {
            return false;
          }
          const role = String(t.role || t.device_type || '').toUpperCase();
          const name = String(t.name || '').toLowerCase();
          const id = String(t.id || '').toLowerCase();
          return role === 'KIOSK' || name.includes('키오스크') || name.includes('kiosk') || id.includes('kiosk');
        });
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * 매장 메타데이터(integration.face_terminals)에서 무인키오스크 전용 안면인식 단말기 IP를 우선 해석합니다.
   * 멀티 단말기 환경(포스용 + 키오스크용)에서 포스 단말기(active_ips[0])로 잘못 라우팅되는 문제를 원천 차단합니다.
   */
  resolveKioskFaceTerminalIp(metaData?: unknown): string {
    try {
      let rawMeta = metaData;
      if (!rawMeta) {
        const cachedStore = JSON.parse(localStorage.getItem('LM_STORE_INFO') || '{}') as { meta_data?: unknown };
        rawMeta = cachedStore?.meta_data;
      }
      const meta = (typeof rawMeta === 'string' ? JSON.parse(rawMeta) : rawMeta) as KioskStoreMetaData | null | undefined;
      const integration = meta?.integration;
      if (integration && Array.isArray(integration.face_terminals)) {
        const activeTerminals = integration.face_terminals.filter(
          (t) => Boolean(t && t.is_active !== false && typeof t.ip === 'string' && t.ip.trim().length > 0)
        );
        const kioskTerminal = activeTerminals.find((t) => {
          const role = String(t.role || t.device_type || '').toUpperCase();
          const name = String(t.name || '').toLowerCase();
          const id = String(t.id || '').toLowerCase();
          return role === 'KIOSK' || name.includes('키오스크') || name.includes('kiosk') || id.includes('kiosk');
        });
        if (kioskTerminal) {
          const resolvedIp = String(kioskTerminal.ip).trim();
          setLocalStorageIfChanged('face_terminal_ip', resolvedIp);
          return resolvedIp;
        }
        // Why(M-04): 키오스크 단말이 비활성/누락일 때 카운터 POS 전용 단말로 오라우팅되는 사고 차단
        const nonPosFallback = activeTerminals.find((t) => {
          const role = String(t.role || t.device_type || '').toUpperCase();
          const name = String(t.name || '').toLowerCase();
          const id = String(t.id || '').toLowerCase();
          const isExplicitPos =
            role === 'POS' ||
            role === 'COUNTER' ||
            role === 'FRONT' ||
            role === 'ADMIN' ||
            name.includes('포스') ||
            name.includes('프론트') ||
            name.includes('카운터') ||
            name.includes('pos') ||
            id.includes('pos');
          return !isExplicitPos;
        });
        if (nonPosFallback) {
          const fallbackIp = String(nonPosFallback.ip).trim();
          setLocalStorageIfChanged('face_terminal_ip', fallbackIp);
          return fallbackIp;
        }
        if (activeTerminals.length > 0) {
          return '';
        }
      }
      if (integration?.face_terminal_ip && String(integration.face_terminal_ip).trim()) {
        const singleIp = String(integration.face_terminal_ip).trim();
        setLocalStorageIfChanged('face_terminal_ip', singleIp);
        return singleIp;
      }
    } catch {
      // ignore parse errors
    }
    try {
      return typeof localStorage !== 'undefined' ? (localStorage.getItem('face_terminal_ip') || '').trim() : '';
    } catch {
      return '';
    }
  }

  // 13. 안면인식 스캔 API (실시간 백엔드 단말기 API GET /v1/face-terminal/scan-identity 연동)
  private activeFaceScanController: AbortController | null = null;
  private faceCapCache: { storeCd: string; fetchedAt: number; data: KioskFaceCapabilities } | null = null;

  /**
   * 키오스크 안면인식 수단(하이크비전 TERMINAL vs 로컬 AI WEBCAM) 및 Liveness 민감도를
   * GET /v1/face-terminal/enabled에서 30초 TTL 캐시로 실시간 조회한다 (KioskApp 재부팅 불필요).
   */
  async getKioskFaceCapabilities(forceRefresh = false): Promise<KioskFaceCapabilities> {
    const storeCd = this.getStoreCd();
    const fallbackFromCache = (): KioskFaceCapabilities => {
      try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('LM_STORE_INFO') : null;
        if (raw) {
          const parsed = JSON.parse(raw) as { meta_data?: KioskStoreMetaData | string };
          const meta: KioskStoreMetaData =
            typeof parsed.meta_data === 'string' ? JSON.parse(parsed.meta_data) : (parsed.meta_data || {});
          const integ = meta.integration || {};
          const hasKiosk = this.hasDedicatedKioskFaceTerminal(meta);
          const aiEnabled = integ.face_engine_enabled === true;
          const src = (integ.kiosk_face_source || 'AUTO') as 'AUTO' | 'TERMINAL' | 'WEBCAM';
          const resolved: 'TERMINAL' | 'WEBCAM' =
            src === 'WEBCAM'
              ? (aiEnabled ? 'WEBCAM' : 'TERMINAL')
              : src === 'TERMINAL'
                ? 'TERMINAL'
                : (hasKiosk ? 'TERMINAL' : (aiEnabled ? 'WEBCAM' : 'TERMINAL'));
          return {
            enabled: Boolean(integ.face_terminal_yn && (hasKiosk || aiEnabled)),
            has_kiosk_terminal: hasKiosk,
            face_engine_enabled: aiEnabled,
            face_engine_online: aiEnabled,
            kiosk_face_source: src,
            resolved_kiosk_face_source: resolved,
            face_liveness_level: (integ.face_liveness_level || 'NORMAL') as 'OFF' | 'NORMAL' | 'STRICT',
          };
        }
      } catch {
        // ignore parse fallback errors
      }
      return {
        enabled: true,
        has_kiosk_terminal: true,
        face_engine_enabled: false,
        face_engine_online: false,
        kiosk_face_source: 'AUTO',
        resolved_kiosk_face_source: 'TERMINAL',
        face_liveness_level: 'NORMAL',
      };
    };

    if (isDemoEnvironment() || !storeCd) {
      return fallbackFromCache();
    }

    const now = Date.now();
    if (!forceRefresh && this.faceCapCache && this.faceCapCache.storeCd === storeCd && now - this.faceCapCache.fetchedAt < 30_000) {
      return this.faceCapCache.data;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${this.getBaseUrl()}/v1/face-terminal/enabled?store_cd=${encodeURIComponent(storeCd)}`, {
        method: 'GET',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const d = await res.json();
        const cap: KioskFaceCapabilities = {
          enabled: Boolean(d.enabled),
          has_kiosk_terminal: Boolean(d.has_kiosk_terminal),
          face_engine_enabled: Boolean(d.face_engine_enabled),
          face_engine_online: Boolean(d.face_engine_online),
          kiosk_face_source: (d.kiosk_face_source || 'AUTO') as 'AUTO' | 'TERMINAL' | 'WEBCAM',
          resolved_kiosk_face_source: (d.resolved_kiosk_face_source || 'TERMINAL') as 'TERMINAL' | 'WEBCAM',
          face_liveness_level: (d.face_liveness_level || 'NORMAL') as 'OFF' | 'NORMAL' | 'STRICT',
        };
        this.faceCapCache = { storeCd, fetchedAt: now, data: cap };
        return cap;
      }
    } catch {
      // 오프라인/타임아웃 시 캐시 폴백
    }
    return fallbackFromCache();
  }

  /**
   * 키오스크 USB 웹캠 프레임 1장을 로컬 AI 엔진(/v1/face-terminal/identify-webcam)으로 전송한다.
   */
  async identifyWebcamFrame(params: {
    imageBase64: string;
    clientSessionId: string;
    signal?: AbortSignal;
  }): Promise<KioskWebcamIdentifyResponse> {
    const storeCd = this.getStoreCd();
    let deviceId = 'kiosk-webcam';
    try {
      if (typeof localStorage !== 'undefined') {
        deviceId =
          localStorage.getItem('kiosk_device_id') ||
          localStorage.getItem('device_id') ||
          'kiosk-webcam';
      }
    } catch {
      deviceId = 'kiosk-webcam';
    }
    const res = await fetch(`${this.getBaseUrl()}/v1/face-terminal/identify-webcam`, {
      method: 'POST',
      headers: this.getSecureHeaders({
        'Content-Type': 'application/json',
        'X-Store-CD': storeCd,
      }),
      body: JSON.stringify({
        store_cd: storeCd,
        image_base64: params.imageBase64,
        device_id: deviceId,
        client_session_id: params.clientSessionId,
        channel: 'KIOSK',
        min_face_size_px: 75,
        required_votes: 2,
      }),
      signal: params.signal,
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const msg = extractFastApiErrorMessage(errData, '안면 식별 중 오류가 발생했습니다.');
      throw Object.assign(new Error(msg), {
        status: res.status,
        detail: msg,
        message: msg,
        inactive: res.status === 403,
        networkError: res.status >= 500,
      });
    }
    return (await res.json()) as KioskWebcamIdentifyResponse;
  }

  async scanFace(deviceIp?: string, externalSignal?: AbortSignal): Promise<Member | null> {
    if (externalSignal?.aborted) {
      return null;
    }

    // Why: 웹 데모(/demo)에서는 물리 안면 단말기가 없으므로 1.2초 AI 스캔 연출 후 체험 회원(홍길동 M001)으로 즉시 시뮬레이션 인증
    if (isDemoEnvironment()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1200);
        if (externalSignal) {
          externalSignal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        }
      });
      if (externalSignal?.aborted) {
        return null;
      }
      const demoMembers = safeParseStorageArray<Member>('LM_MEMBERS');
      const hong = demoMembers.find((m) => m.member_no === 'M001') || demoMembers[0];
      return (
        hong || {
          member_no: 'M001',
          member_name: '홍길동',
          hp: '010-1234-5678',
          member_grade: '일반',
          grade_cd: 'GENERAL',
          status_cd: 'ACTIVE',
          total_point: 5000,
          discount_rate: 0,
        }
      );
    }

    // 로컬 개발/테스트 모드 전용: .env.development.local(VITE_TEST_FACE_AUTO_QUERY) 설정 시 실물 단말기 없이 0.7초 스캔 후 실제 백엔드 회원 조회로 자동 인식
    // Why: 컴파일 타임 !import.meta.env.PROD 가드로 프로덕션 번들에서 호출부 전체를 데드코드 제거(Tree-Shake)한다.
    if (!import.meta.env.PROD) {
      const devTestAutoQuery = resolveDevTestFaceAutoQuery();
      if (devTestAutoQuery) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 700);
          if (externalSignal) {
            externalSignal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
          }
        });
        if (externalSignal?.aborted) {
          return null;
        }
        console.log(`[Kiosk Face Auth · TEST] 로컬 테스트모드 자동 안면인식 실행 (query=${maskAuthQueryForLog(devTestAutoQuery)})`);
        const matched = await this.getMember(devTestAutoQuery);
        if (externalSignal?.aborted) {
          return null;
        }
        if (matched) {
          return matched;
        }
      }
    }

    const ip = deviceIp || this.resolveKioskFaceTerminalIp();
    const storeCd = this.getStoreCd();

    // 동시 중복 호출 시 선행 인플라이트 안면 스캔을 즉시 중단하여 중복 이벤트 소비/레이스 차단
    if (this.activeFaceScanController) {
      this.activeFaceScanController.abort();
      this.activeFaceScanController = null;
    }

    const controller = new AbortController();
    this.activeFaceScanController = controller;
    const onExternalAbort = () => controller.abort();
    const timeoutId = setTimeout(() => controller.abort(), 15000); // 15초 타임아웃

    // 외부 취소 시그널 이벤트 리스너 바인딩 (내부 15초 타임아웃과 동시 동작하도록 controller.signal 단일 전달)
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/face-terminal/scan-identity?ip=${encodeURIComponent(ip)}&store_cd=${encodeURIComponent(storeCd)}&role=KIOSK`, {
        method: 'GET',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
        signal: controller.signal
      });

      if (res.ok && !controller.signal.aborted && !externalSignal?.aborted) {
        const data = await res.json();
        if (controller.signal.aborted || externalSignal?.aborted) {
          return null;
        }
        if (data && data.success && data.member_id && data.member_id !== 'UNREGISTERED_FACE') {
          const matchedViaLookback = data.matched_via_lookback === true;
          console.log(
            `[Kiosk Face Auth] 안면 식별 성공: member_id=${data.member_id}, lookback=${matchedViaLookback}`
          );
          const member = await this.getMember(data.member_id);
          if (controller.signal.aborted || externalSignal?.aborted) {
            return null;
          }
          if (member && matchedViaLookback) {
            return { ...member, face_matched_via_lookback: true };
          }
          return member;
        }
      } else if (!res.ok && !controller.signal.aborted && !externalSignal?.aborted) {
        // Why([H-03]): /scan-identity의 HTTP 400/401/500/502/503 오류를 null로 삼키면 MemberAuth가
        // "등록된 안면 정보가 없습니다"로 오안내하므로 서버 사유와 상태코드를 전파한다.
        const errData = await res.json().catch(() => ({}));
        const fallbackMsg =
          res.status === 401
            ? '키오스크 기기 인증(X-Device-Key)이 유효하지 않습니다. 카운터에 문의해 주세요.'
            : res.status >= 500
              ? '안면인식 서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.'
              : '안면인식 단말기 설정 또는 요청을 확인해 주세요.';
        const msg = extractFastApiErrorMessage(errData, fallbackMsg);
        throw Object.assign(new Error(msg), {
          status: res.status,
          detail: msg,
          message: msg,
          networkError: res.status >= 500,
        });
      }
    } catch (err: unknown) {
      // 외부 취소 또는 15초 타임아웃이 이미 발동한 상태에서는 어떤 예외도 전파하지 않고 기존 계약대로 null 반환
      if (controller.signal.aborted || externalSignal?.aborted) {
        return null;
      }
      // 안면 식별(scan-identity) HTTP 오류 및 식별 성공 직후 getMember()의 상태/조회 제한 오류는
      // 삼키지 않고 호출자(MemberAuth.tsx)로 재전파하여 정확한 안내 문구를 표출한다.
      const errObj = err as {
        status?: number;
        inactive?: boolean;
        duplicate?: boolean;
        networkError?: boolean;
      } | null;
      const errStatus = errObj?.status;
      if (
        errStatus === 403 ||
        errStatus === 400 ||
        errStatus === 401 ||
        errStatus === 409 ||
        errStatus === 422 ||
        errStatus === 429 ||
        (typeof errStatus === 'number' && errStatus >= 500) ||
        errObj?.inactive ||
        errObj?.duplicate ||
        errObj?.networkError
      ) {
        console.warn('[Kiosk Face Auth] 안면 식별/회원 상태 조회 제한 오류:', err);
        throw err;
      }
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'AbortError') {
        console.log('[Kiosk Face Auth] 안면 스캔 비동기 작업이 취소되었습니다.');
      } else {
        console.warn('[Kiosk Face Auth] 백엔드 안면 단말기 통신 지연/오류:', err);
      }
    } finally {
      clearTimeout(timeoutId);
      if (this.activeFaceScanController === controller) {
        this.activeFaceScanController = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
    return null;
  }

  // 13.1. 프런트포스 표준: 안면 단말기 원격 캡처 수집 모드 시작 (출입 멘트 일시정지)
  async startFaceCaptureMode(deviceIp?: string): Promise<boolean> {
    const ip = deviceIp || this.resolveKioskFaceTerminalIp();
    const storeCd = this.getStoreCd();
    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/face-terminal/start-capture?ip=${encodeURIComponent(ip)}&store_cd=${encodeURIComponent(storeCd)}&role=KIOSK`, {
        method: 'POST',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' })
      });
      return res.ok;
    } catch (err) {
      console.warn('[Kiosk Face Auth] start-capture 통신 오류 (모사 폴백 가능):', err);
      return false;
    }
  }

  // 13.2. 프런트포스 표준: 단말기 카메라 정면 안면 감지 롱폴링 (이미지 base64 포함 반환)
  async detectFaceCamera(
    deviceIp?: string,
    externalSignal?: AbortSignal,
    timeoutMs: number = 27000
  ): Promise<{ detected: boolean; imageBase64: string; networkError?: boolean; aborted?: boolean }> {
    const ip = deviceIp || this.resolveKioskFaceTerminalIp();
    const storeCd = this.getStoreCd();
    if (externalSignal?.aborted) {
      return { detected: false, imageBase64: '', aborted: true };
    }
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, Math.max(1000, timeoutMs));
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      const res = await fetch(
        `${this.getBaseUrl()}/v1/face-terminal/detect-face?ip=${encodeURIComponent(ip)}&store_cd=${encodeURIComponent(storeCd)}&role=KIOSK`,
        {
          method: 'GET',
          headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
          signal: controller.signal,
        }
      );
      if (res.ok) {
        const data = await res.json();
        const hasFace = data && (data.has_face === true || data.face_detected === true);
        return { detected: hasFace, imageBase64: data?.image_base64 || '' };
      }
      return { detected: false, imageBase64: '', networkError: true };
    } catch (err) {
      if (externalSignal?.aborted && !timedOut) {
        return { detected: false, imageBase64: '', aborted: true };
      }
      console.warn('[Kiosk Face Auth] detect-face 통신 오류:', err);
      return { detected: false, imageBase64: '', networkError: true };
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  // 13.3. 프런트포스 표준: 안면 단말기 출입 인증 모드 즉시 원복
  async cancelFaceCaptureMode(deviceIp?: string): Promise<boolean> {
    const ip = deviceIp || this.resolveKioskFaceTerminalIp();
    const storeCd = this.getStoreCd();
    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/face-terminal/cancel-capture?ip=${encodeURIComponent(ip)}&store_cd=${encodeURIComponent(storeCd)}&role=KIOSK`, {
        method: 'POST',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' })
      });
      return res.ok;
    } catch (err) {
      console.warn('[Kiosk Face Auth] cancel-capture 통신 오류:', err);
      return false;
    }
  }

  // 13.4. 프런트포스 표준: 회원 안면 데이터 단말기 동기화 푸시 등록
  async enrollMemberFace(memberNo: string, memberName: string, faceImageBase64?: string, deviceIp?: string): Promise<{ success: boolean; message: string }> {
    const ip = deviceIp || this.resolveKioskFaceTerminalIp();
    const storeCd = this.getStoreCd();

    if (isDemoEnvironment()) {
      return this.registerFace(memberNo, `FACE_${memberNo}`);
    }

    const cleanB64 = (faceImageBase64 || '').trim();
    if (!cleanB64 || cleanB64 === 'MOCK_FACE_BASE64_DATA') {
      return { success: false, message: '유효한 안면 촬영 이미지가 없어 단말기 등록을 건너뛰었습니다.' };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/face-terminal/enroll`, {
        method: 'POST',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
        signal: controller.signal,
        body: JSON.stringify({
          member_id: memberNo,
          member_name: memberName.trim(),
          face_image_base64: cleanB64,
          device_ip: ip,
          store_cd: storeCd
        })
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data && data.success === false) {
          return { success: false, message: data.message || '안면인식 단말기 등록에 실패했습니다.' };
        }
        await this.registerFace(memberNo, `FACE_${memberNo}`).catch((regErr) => {
          console.warn('[Kiosk Face Auth] Local face cache sync skipped:', regErr);
        });
        await this.writeKioskLog('FACE_ENROLL', `안면 정보 단말기 동기화 성공: ${maskDisplayName(memberName)} (${memberNo})`, memberNo);
        return { success: true, message: data.message || '안면 등록 동기화 완료' };
      } else {
        const errData = await res.json().catch(() => ({}));
        const errMsg = extractFastApiErrorMessage(errData, '안면인식 단말기 등록에 실패했습니다.');
        await this.writeKioskLog('FACE_ENROLL_FAIL', `안면 단말기 등록 실패: ${maskDisplayName(memberName)} (${memberNo}) - ${errMsg}`, memberNo);
        return { success: false, message: errMsg };
      }
    } catch (err) {
      console.warn('[Kiosk Face Auth] 백엔드 enroll 단말기 동기화 오류:', err);
      // Why(W3-KSK-FaceEnroll): 운영 환경에서는 this.isOnline 값과 무관하게 로컬 데모 registerFace()로 폴백하지 않고 Fail-Closed 처리한다.
      if (!isDemoEnvironment()) {
        return { success: false, message: '안면인식 단말기 통신 지연으로 안면 등록에 실패했습니다.' };
      }
    } finally {
      clearTimeout(timeoutId);
    }
    return this.registerFace(memberNo, `FACE_${memberNo}`);
  }

  // 13.5. 키오스크 안면 미등록 회원 1회 한정 셀프 안면등록 (POST /v1/kiosk/face-enroll)
  // Why: 기존 /face-terminal/enroll은 POS 재촬영용이라 기등록 회원을 덮어쓰며, 오프라인 시 가짜 로컬 성공 폴백을 타므로
  //      셀프 등록은 전용 API에서 기등록/대기 409 및 설정 OFF 403을 백엔드 강제하고 Fail-Closed 처리한다.
  async selfEnrollMemberFace(params: {
    memberNo: string;
    faceImageBase64: string;
    biometricConsentAgreed: boolean;
    deviceIp?: string;
    signal?: AbortSignal;
  }): Promise<{
    success: boolean;
    face_registered: boolean;
    queued_for_sync: boolean;
    status?: number;
    code?: string;
    message: string;
  }> {
    const cleanMemberNo = (params.memberNo || '').trim();
    const cleanB64 = (params.faceImageBase64 || '').trim();
    if (!params.biometricConsentAgreed) {
      return {
        success: false,
        face_registered: false,
        queued_for_sync: false,
        status: 400,
        code: 'BIOMETRIC_CONSENT_REQUIRED',
        message: '안면 생체정보 수집·이용에 동의해 주셔야 등록할 수 있습니다.',
      };
    }

    if (isDemoEnvironment()) {
      const members = safeReadLocalJsonArray<Member>('LM_MEMBERS');
      const idx = members.findIndex((m) => m.member_no === cleanMemberNo);
      if (idx !== -1 && members[idx].face_registered) {
        return {
          success: false,
          face_registered: true,
          queued_for_sync: false,
          status: 409,
          code: 'FACE_ALREADY_REGISTERED',
          message: '이미 안면이 등록된 회원입니다. 변경·재등록은 프런트 데스크 또는 골포스 앱을 이용해 주세요.',
        };
      }
      if (idx !== -1) {
        members[idx].face_registered = true;
        members[idx].face_vector_id = `FACE_${cleanMemberNo}`;
        safeWriteLocalJson('LM_MEMBERS', members);
      }
      return {
        success: true,
        face_registered: true,
        queued_for_sync: false,
        status: 200,
        code: 'ENROLLED',
        message: '안면 등록이 완료되었습니다. 다음 방문부터 얼굴 인식으로 빠르게 이용하실 수 있습니다.',
      };
    }

    if (!cleanMemberNo || !cleanB64 || cleanB64 === 'MOCK_FACE_BASE64_DATA') {
      return {
        success: false,
        face_registered: false,
        queued_for_sync: false,
        status: 400,
        code: 'INVALID_FACE_IMAGE',
        message: '유효한 안면 촬영 이미지가 없습니다. 다시 촬영해 주세요.',
      };
    }

    const ip = params.deviceIp || this.resolveKioskFaceTerminalIp();
    const storeCd = this.getStoreCd();
    const kioskCfg = getKioskSettings();
    try {
      const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/face-enroll`, {
        method: 'POST',
        headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
        signal: params.signal,
        body: JSON.stringify({
          store_cd: storeCd,
          member_no: cleanMemberNo,
          face_image_base64: cleanB64,
          biometric_consent_agreed: true,
          device_id: kioskCfg.deviceId || undefined,
          device_ip: ip || undefined,
        }),
      });
      const data = await res.json().catch(() => ({} as Record<string, unknown>));
      if (res.ok) {
        const ok = Boolean(data?.success);
        const queued = Boolean(data?.queued_for_sync);
        const registered = Boolean(data?.face_registered);
        if (ok) {
          if (registered) {
            await this.registerFace(cleanMemberNo, `FACE_${cleanMemberNo}`).catch(() => {});
          }
          await this.writeKioskLog(
            'KIOSK_SELF_FACE_ENROLL',
            `키오스크 셀프 안면등록 완료 (member=${cleanMemberNo}, queued=${queued})`,
            cleanMemberNo
          );
        }
        return {
          success: ok,
          face_registered: registered,
          queued_for_sync: queued,
          status: res.status,
          code: typeof data?.code === 'string' ? data.code : ok ? 'ENROLLED' : 'FACE_ENROLL_FAILED',
          message:
            typeof data?.message === 'string' && data.message
              ? data.message
              : ok
                ? '안면 등록이 완료되었습니다.'
                : '안면 등록에 실패했습니다. 다시 촬영해 주세요.',
        };
      }

      const rawDetail = data?.detail;
      const detailObj =
        rawDetail && typeof rawDetail === 'object' ? (rawDetail as Record<string, unknown>) : null;
      const errCode =
        (typeof detailObj?.code === 'string' && detailObj.code) ||
        (typeof data?.code === 'string' && data.code) ||
        (res.status === 409 ? 'FACE_ALREADY_REGISTERED' : res.status === 403 ? 'FORBIDDEN' : 'FACE_ENROLL_ERROR');
      const errMsg =
        (typeof detailObj?.message === 'string' && detailObj.message) ||
        (typeof rawDetail === 'string' && rawDetail) ||
        (typeof data?.message === 'string' && data.message) ||
        '안면 등록을 처리할 수 없습니다. 프런트 데스크에 문의해 주세요.';
      await this.writeKioskLog(
        'KIOSK_SELF_FACE_ENROLL_FAIL',
        `키오스크 셀프 안면등록 거절/실패 (member=${cleanMemberNo}, status=${res.status}, code=${errCode})`,
        cleanMemberNo
      );
      return {
        success: false,
        face_registered: errCode === 'FACE_ALREADY_REGISTERED',
        queued_for_sync: errCode === 'FACE_ENROLL_PENDING',
        status: res.status,
        code: errCode,
        message: errMsg,
      };
    } catch (err) {
      console.warn('[Kiosk Self Face Enroll] 통신 오류:', err);
      return {
        success: false,
        face_registered: false,
        queued_for_sync: false,
        status: 503,
        code: 'NETWORK_ERROR',
        message: '서버 또는 안면인식 단말기와 통신할 수 없습니다. 잠시 후 다시 시도하거나 프런트 데스크에 문의해 주세요.',
      };
    }
  }

  // 14. 안면 정보 등록 API
  async registerFace(memberNo: string, faceVectorId: string): Promise<{ success: boolean; message: string }> {
    const members = safeReadLocalJsonArray<Member>('LM_MEMBERS');
    const idx = members.findIndex(m => m.member_no === memberNo);

    if (idx !== -1) {
      members[idx].face_registered = true;
      members[idx].face_vector_id = faceVectorId;
      safeWriteLocalJson('LM_MEMBERS', members);
      
      await this.writeKioskLog('FACE_REGISTER', `안면 정보 등록 완료 (벡터ID: ${faceVectorId})`, memberNo);
      return { success: true, message: '안면 정보가 성공적으로 등록되었습니다.' };
    }

    return { success: false, message: '회원을 찾을 수 없습니다.' };
  }

  // 14.5. 지점의 파3 구역(Zone) 목록 조회 API
  async getKioskZones(): Promise<KioskZone[]> {
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    const storeCd = this.getStoreCd();
    if (isConnected) {
      try {
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/zones?store_cd=${encodeURIComponent(storeCd)}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          const zones = await res.json() as KioskZone[];
          if (zones && zones.length > 0) {
            setJsonStorageIfChanged('LM_KIOSK_ZONES', zones);
            return zones;
          }
        }
      } catch (err) {
        console.error('Backend getKioskZones failed. Falling back to default:', err);
      }
    }
    // 오프라인 폴백: 캐시 또는 기본 EAST/WEST 구역 리턴
    const cached = localStorage.getItem('LM_KIOSK_ZONES');
    if (cached) {
      try {
        const parsed = JSON.parse(cached) as KioskZone[];
        if (parsed && parsed.length > 0) return parsed;
      } catch {
        // ignore cache parse error
      }
    }
    return [
      { zone_code: 'EAST', zone_name: '동코스 Par3 (9홀)' },
      { zone_code: 'WEST', zone_name: '서코스 Par3 (9홀)' },
      { zone_code: 'COMPLEX', zone_name: '복합코스 Par3 (18홀)' }
    ];
  }

  // 15. 파3 티오프 시간 슬롯 조회 API
  async getPar3Slots(zoneCode: string, date: string): Promise<Par3Slot[]> {
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    const storeCd = this.getStoreCd();
    if (isConnected) {
      try {
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/facilities/slots?store_cd=${encodeURIComponent(storeCd)}&zone_code=${encodeURIComponent(zoneCode)}&date=${encodeURIComponent(date)}`, {
          headers: this.getSecureHeaders()
        });
        if (res.ok) {
          return await res.json() as Par3Slot[];
        }
      } catch (err) {
        console.error('Backend getPar3Slots failed. Falling back to EdgeDB:', err);
      }
    }

    // Why(M-14): 운영 환경 통신 실패 시 손상/과거 날짜 LM_PAR3_SLOTS 폴백 진입 및 미보호 JSON.parse 크래시를 원천 차단한다.
    if (!isDemoEnvironment()) {
      return [];
    }

    // Edge DB 모드 (데모 환경 전용 — 안전 파싱 및 날짜 필터 적용)
    const normalizedReqDate = String(date || '').replace(/[^0-9]/g, '');
    const allSlots = safeReadLocalJsonArray<Par3Slot & { res_date?: string; date?: string }>('LM_PAR3_SLOTS');
    return allSlots.filter((s) => {
      const slotDate = String(s.res_date || s.date || '').replace(/[^0-9]/g, '');
      if (normalizedReqDate && slotDate && slotDate !== normalizedReqDate) {
        return false;
      }
      return (
        s.course_nm === zoneCode ||
        (zoneCode === 'EAST' && s.course_nm === 'EAST') ||
        (zoneCode === 'WEST' && s.course_nm === 'WEST') ||
        (zoneCode === 'COMPLEX' && s.course_nm === 'COMPLEX')
      );
    });
  }

  // 16. 파3 코스 예약 처리 API
  async bookPar3Course(
    zoneCode: string,
    resDate: string,
    timeStr: string,
    amount: number,
    leader: KioskCompanionItem,
    companions: KioskCompanionItem[],
    prodCd?: string
  ): Promise<{ success: boolean; message: string; res_id?: string; price?: number }> {
    const isConnected = !isDemoEnvironment() ? true : await this.checkConnection();
    const storeCd = this.getStoreCd();
    if (isConnected) {
      try {
        const cleanTime = timeStr.replace(':', '');
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/facilities/preoccupy?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({
              'Content-Type': 'application/json',
            }),
            body: JSON.stringify({
              zone_code: zoneCode,
              res_date: resDate,
              slot_time: cleanTime,
              amount: amount,
              prod_cd: prodCd || undefined,
              leader: leader,
              companions: companions
            })
          },
          {
            label: '파3 슬롯 선점',
            idempotencyKey: buildAttemptIdempotencyKey(`PAR3_${storeCd}_${zoneCode}_${resDate}_${cleanTime}_${leader.member_no || leader.hp_no || 'GUEST'}`),
          }
        );
        if (res.ok) {
          const data = await res.json();
          return {
            success: data.success,
            message: data.message,
            res_id: data.res_id,
            price: data.price
          };
        } else {
          const data = await res.json().catch(() => ({ detail: '예약 선점에 실패했습니다.' }));
          return { success: false, message: extractFastApiErrorMessage(data, '예약 선점에 실패했습니다.') };
        }
      } catch (err) {
        console.error('Backend preoccupy failed. Falling back to EdgeDB:', err);
        if (!isDemoEnvironment()) {
          return { success: false, message: '서버 통신 오류로 파3 예약 선점에 실패했습니다.' };
        }
      }
    }

    if (!isDemoEnvironment()) {
      return { success: false, message: '서버 통신 오류로 파3 예약 선점에 실패했습니다.' };
    }

    // Edge DB 모드
    const slots = JSON.parse(localStorage.getItem('LM_PAR3_SLOTS') || '[]') as Par3Slot[];
    const idx = slots.findIndex(s => s.course_nm === zoneCode && s.time === timeStr);
    const partySize = 1 + companions.length;

    if (idx !== -1 && slots[idx].status === 'AVAILABLE') {
      slots[idx].status = 'RESERVED';
      slots[idx].current_party_size = partySize;
      localStorage.setItem('LM_PAR3_SLOTS', JSON.stringify(slots));

      const bookingId = `R-HOLD-P3-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;

      const holds = JSON.parse(localStorage.getItem('LM_HOLD_RESERVATIONS') || '[]') as EdgeHoldReservation[];
      // 1. 대표자 Hold 추가
      holds.push({
        res_id: bookingId,
        bay_no: 999,
        duration_min: 60,
        member_no: leader.member_no || null,
        guest_nm: leader.guest_nm || "GUEST",
        hp_no: leader.hp_no
      });
      // 2. 동반자 Hold들 추가
      companions.forEach((c, cIdx) => {
        holds.push({
          res_id: `${bookingId}_M${cIdx + 1}`,
          parent_res_id: bookingId,
          bay_no: 999,
          duration_min: 60,
          member_no: c.member_no || null,
          guest_nm: c.guest_nm || `동반자${cIdx + 1}`,
          hp_no: c.hp_no
        });
      });
      localStorage.setItem('LM_HOLD_RESERVATIONS', JSON.stringify(holds));

      await this.writeKioskLog('PAR3_RESERVATION', `파3 코스 예약 완료 (${zoneCode} 코스, ${timeStr}, ${partySize}명)`, leader.member_no || undefined);

      return {
        success: true,
        message: '파3 예약 선점이 완료되었습니다. 결제 단계로 이동합니다.',
        res_id: bookingId,
        price: amount
      };
    }

    return { success: false, message: '이미 예약되었거나 선택할 수 없는 시간대입니다.' };
  }

  // 결제 승인 후 웹훅 (결제 완료 통보 및 예약 확정 처리)
  async confirmKioskPaymentWebhook(
    resId: string,
    amount: number,
    paymentMethod: string,
    vanApproval?: Partial<CardApprovalResult> & {
      usedPoints?: number;
      couponNo?: string;
      couponDiscount?: number;
      gradeDiscountAmount?: number;
      prodCd?: string;
      authCode?: string;
      vanTrNo?: string;
      cardNoMasked?: string;
      issuerName?: string;
      acquirerName?: string;
      terminalId?: string;
    }
  ): Promise<boolean> {
    this.lastWebhookError = null;
    const isConnected = !isDemoEnvironment() ? true : await this.checkConnection();
    const storeCd = this.getStoreCd();
    const resolvedAuthCode = vanApproval?.auth_code || vanApproval?.apprNo || vanApproval?.authCode || null;
    const resolvedVanTrNo = vanApproval?.van_tr_no || vanApproval?.vanTrNo || resolvedAuthCode;
    const resolvedCardMasked = vanApproval?.card_no_masked || vanApproval?.cardNoMasked || null;
    const resolvedIssuerName = vanApproval?.issuer_name || vanApproval?.issuerName || null;
    const resolvedAcquirerName = vanApproval?.acquirer_name || vanApproval?.acquirerName || null;
    const resolvedTerminalId = vanApproval?.terminal_id || vanApproval?.terminalId || this.getTerminalId();
    const isRealCardApproval =
      amount > 0 &&
      Boolean(resolvedAuthCode) &&
      !String(resolvedAuthCode).startsWith('MEMBERSHIP') &&
      !String(resolvedAuthCode).startsWith('FREE-') &&
      !String(resolvedAuthCode).startsWith('POINT-');

    if (isConnected) {
      const walId =
        isRealCardApproval && resolvedAuthCode
          ? PaymentOutboxManager.recordWalInFlight({
              storeCd,
              terminalId: resolvedTerminalId,
              authCode: String(resolvedAuthCode),
              vanTrNo: resolvedVanTrNo ? String(resolvedVanTrNo) : undefined,
              amount,
              purpose: 'PAR3_WEBHOOK',
              endpoint: '/v1/kiosk/payment-webhook',
              payload: { resId, amount, paymentMethod, prodCd: vanApproval?.prodCd },
            })
          : null;

      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/payment-webhook?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({
              'Content-Type': 'application/json',
            }),
            body: JSON.stringify({
              status: 'success',
              payment_method: paymentMethod,
              amount: amount,
              res_id: resId,
              terminal_id: resolvedTerminalId,
              coupon_no: vanApproval?.couponNo || null,
              coupon_discount: vanApproval?.couponDiscount ?? 0,
              used_points: vanApproval?.usedPoints ?? 0,
              grade_discount_amount: vanApproval?.gradeDiscountAmount ?? 0,
              prod_cd: vanApproval?.prodCd || null,
              approval_no: resolvedAuthCode,
              van_tr_no: resolvedVanTrNo,
              card_no_masked: resolvedCardMasked,
              issuer_name: resolvedIssuerName,
              acquirer_name: resolvedAcquirerName,
              installment_months: vanApproval?.installment_months ?? 0,
              raw_data: vanApproval?.raw_response || null,
            }),
          },
          {
            label: '파3 예약 확정 웹훅',
            idempotencyKey: resolvedVanTrNo ? String(resolvedVanTrNo) : `WEBHOOK_${storeCd}_${resId}`,
          }
        );
        if (res.ok) {
          // Why(M-15): HTTP 200 응답에서도 data.success === false인 경우 WAL을 삭제하지 않고 거절 사유를 보존한다.
          const data = (await res.json().catch(() => null)) as {
            success?: boolean;
            message?: string;
            detail?: unknown;
          } | null;
          if (data && data.success === false) {
            this.lastWebhookError = extractFastApiErrorMessage(data, '결제 웹훅 승인 처리에 실패했습니다.');
            return false;
          }
          this.lastWebhookError = null;
          PaymentOutboxManager.removeEntry(walId);
          PaymentOutboxManager.removeByAuthCode(resolvedAuthCode ? String(resolvedAuthCode) : null, storeCd);
          return true;
        }
        const errData = await res.json().catch(() => null);
        this.lastWebhookError = extractFastApiErrorMessage(
          errData,
          `결제 웹훅 처리에 실패했습니다 (HTTP ${res.status}).`
        );
        if (!isDemoEnvironment()) {
          return false;
        }
      } catch (err) {
        console.warn('Backend payment webhook failed:', err);
        this.lastWebhookError =
          err instanceof Error && err.message ? err.message : '결제 웹훅 통신 오류가 발생했습니다.';
        if (!isDemoEnvironment()) {
          return false;
        }
      }
    }

    if (!isDemoEnvironment()) {
      return false;
    }

    // Offline / Fallback
    const holds = JSON.parse(localStorage.getItem('LM_HOLD_RESERVATIONS') || '[]') as EdgeHoldReservation[];
    const idx = holds.findIndex(r => r.res_id === resId);
    if (idx !== -1) {
      holds[idx].status_cd = 'RSV';
      localStorage.setItem('LM_HOLD_RESERVATIONS', JSON.stringify(holds));
      await this.writeKioskLog('PAYMENT_OFFLINE', `오프라인 파3 결제 모의 승인 (${resId}, ₩${amount})`, undefined);
      return true;
    }
    return false;
  }

  // 17. 결제용 대기 상태(HOLD) 예약 생성 API
  async createHoldReservation(
    bayNo: number, 
    durationMin: number, 
    memberNo?: string, 
    guestName?: string, 
    hpNo?: string
  ): Promise<{ success: boolean; res_id?: string; message: string }> {
    const isDemo = isDemoEnvironment();
    const isConnected = !isDemo ? true : await this.checkConnection();
    const storeCd = this.getStoreCd();

    if (isConnected) {
      try {
        const createRes = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/hold-reservation?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 
              'Content-Type': 'application/json',
              'x-store-cd': storeCd
            }),
            body: JSON.stringify({
              bay_no: bayNo,
              duration_min: durationMin,
              member_no: memberNo || null,
              guest_name: guestName || null,
              hp_no: hpNo || null
            })
          },
          { label: '타석 보류 예약 생성' }
        );
        
        if (createRes.ok) {
          const createData = await createRes.json();
          // [Edge DB Mirroring] 온라인 HOLD 성공 시에도 Edge DB 캐시에 저장 (스토리지 손상/용량초과가 온라인 성공을 실패로 오판하지 않도록 격리)
          const holds = safeReadLocalJsonArray<EdgeHoldReservation>('LM_HOLD_RESERVATIONS');
          holds.push({
            res_id: createData.res_id,
            bay_no: bayNo,
            duration_min: durationMin,
            member_no: memberNo || null,
            guest_nm: guestName || null,
            hp_no: hpNo || null
          });
          safeWriteLocalJson('LM_HOLD_RESERVATIONS', holds);
          return { success: true, res_id: createData.res_id, message: 'HOLD 예약이 생성되었습니다.' };
        } else {
          const errData = await createRes.json().catch(() => ({ detail: `타석 보류 예약 생성 실패 (HTTP ${createRes.status})` }));
          const errMsg = typeof errData.detail === 'string'
            ? errData.detail
            : (errData.detail?.message || errData.message || '타석 보류 예약 생성 실패');
          return { success: false, message: errMsg };
        }
      } catch (err) {
        console.error('Backend createHoldReservation failed:', err);
        if (!isDemo) {
          return {
            success: false,
            message: err instanceof Error ? err.message : '서버 통신 오류로 타석 보류 예약 생성에 실패했습니다.'
          };
        }
      }
    }

    // Edge DB 데모 모드 폴백
    const bays = safeReadLocalJsonArray<Bay>('LM_BAYS');
    const targetIdx = bays.findIndex(b => b.bay_no === bayNo);
    if (targetIdx !== -1) {
      const resId = `R-HOLD-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;
      
      const holds = safeReadLocalJsonArray<EdgeHoldReservation>('LM_HOLD_RESERVATIONS');
      holds.push({
        res_id: resId,
        bay_no: bayNo,
        duration_min: durationMin,
        member_no: memberNo || null,
        guest_nm: guestName || null,
        hp_no: hpNo || null
      });
      safeWriteLocalJson('LM_HOLD_RESERVATIONS', holds);

      return {
        success: true,
        res_id: resId,
        message: 'HOLD 예약이 생성되었습니다. (Edge DB)'
      };
    }
    return { success: false, message: '타석 보류 예약 생성 실패' };
  }

  // 18. 결제 취소 시 보류 상태(HOLD) 예약 해제/삭제 API
  async cancelHoldReservation(resId: string): Promise<{ success: boolean; message: string }> {
    const trimmedResId = String(resId || '').trim();
    if (!trimmedResId) {
      return { success: false, message: '유효하지 않은 예약 ID입니다.' };
    }
    const isDemo = isDemoEnvironment();
    const isConnected = !isDemo ? true : await this.checkConnection();
    const storeCd = this.getStoreCd();

    if (isConnected && !trimmedResId.startsWith('R-HOLD-')) {
      let failureMessage = '보류 예약 취소에 실패했습니다.';
      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/reservations/${encodeURIComponent(trimmedResId)}/cancel`,
          {
            method: 'PATCH',
            headers: this.getSecureHeaders({ 
              'Content-Type': 'application/json',
              'x-store-cd': storeCd
            }),
            body: JSON.stringify({ memo: 'Kiosk Cancel' })
          },
          { label: '보류 예약 취소' }
        );
        if (res.ok) {
          const holds = safeReadLocalJsonArray<EdgeHoldReservation>('LM_HOLD_RESERVATIONS');
          const filtered = holds.filter((h) => h.res_id !== trimmedResId);
          safeWriteLocalJson('LM_HOLD_RESERVATIONS', filtered);
          return { success: true, message: '보류 예약이 취소되었습니다.' };
        }
        const errData = await res.json().catch(() => null);
        failureMessage = extractFastApiErrorMessage(errData, `보류 예약 취소 실패 (HTTP ${res.status})`);
      } catch (err) {
        console.error('Backend cancelHoldReservation failed:', err);
        failureMessage = err instanceof Error && err.message ? err.message : '보류 예약 취소 중 통신 오류가 발생했습니다.';
      }
      // 로컬 보류 예약 미러는 안전 정리하되, 운영 모드 서버 실패를 success:true로 은폐하지 않는다 (Why: H-03)
      const holds = safeReadLocalJsonArray<EdgeHoldReservation>('LM_HOLD_RESERVATIONS');
      const filtered = holds.filter((h) => h.res_id !== trimmedResId);
      safeWriteLocalJson('LM_HOLD_RESERVATIONS', filtered);
      if (!isDemo) {
        return { success: false, message: failureMessage };
      }
      return { success: true, message: '보류 예약 취소 완료 (Edge DB)' };
    }

    // 로컬 전용 Edge DB 보류 예약(R-HOLD-*) 또는 데모 오프라인 정리
    const holds = safeReadLocalJsonArray<EdgeHoldReservation>('LM_HOLD_RESERVATIONS');
    const filtered = holds.filter((h) => h.res_id !== trimmedResId);
    safeWriteLocalJson('LM_HOLD_RESERVATIONS', filtered);
    return { success: true, message: '보류 예약 취소 완료 (Edge DB)' };
  }

  // 19. 결제 승인 완료 알림 웹훅 API 호출
  async processPaymentWebhook(
    resId: string,
    amount: number,
    paymentMethod: string = "CARD",
    options?: Partial<CardApprovalResult> & {
      couponNo?: string;
      couponDiscount?: number;
      usedPoints?: number;
      gradeDiscountAmount?: number;
      prodCd?: string;
    }
  ): Promise<{ success: boolean; message: string }> {
    const isConnected = !isDemoEnvironment() && !resId.startsWith('R-HOLD-') ? true : await this.checkConnection();
    const storeCd = this.getStoreCd();
    const resolvedAuthCode = String(options?.apprNo || options?.auth_code || '').trim() || null;
    const resolvedTerminalId = options?.terminal_id || this.getTerminalId();
    const isRealWebhookWal =
      amount > 0 &&
      Boolean(resolvedAuthCode) &&
      !String(resolvedAuthCode).startsWith('FREE-') &&
      !String(resolvedAuthCode).startsWith('POINT-') &&
      resolvedAuthCode !== 'MEMBERSHIP';

    if (isConnected && !resId.startsWith('R-HOLD-')) {
      const walId =
        isRealWebhookWal && resolvedAuthCode
          ? PaymentOutboxManager.recordWalInFlight({
              storeCd,
              terminalId: resolvedTerminalId,
              authCode: resolvedAuthCode,
              vanTrNo: options?.van_tr_no,
              amount,
              purpose: 'PAYMENT_WEBHOOK',
              endpoint: '/v1/kiosk/payment-webhook',
              payload: { resId, amount, paymentMethod, prodCd: options?.prodCd },
            })
          : null;

      try {
        const res = await fetchWithPaymentRetry(
          `${this.getBaseUrl()}/v1/kiosk/payment-webhook?store_cd=${encodeURIComponent(storeCd)}`,
          {
            method: 'POST',
            headers: this.getSecureHeaders({ 
              'Content-Type': 'application/json',
              'x-store-cd': storeCd
            }),
            body: JSON.stringify({
              res_id: resId,
              amount: amount,
              payment_method: paymentMethod,
              terminal_id: resolvedTerminalId,
              coupon_no: options?.couponNo || null,
              coupon_discount: options?.couponDiscount ?? 0,
              used_points: options?.usedPoints ?? 0,
              grade_discount_amount: options?.gradeDiscountAmount ?? 0,
              prod_cd: options?.prodCd || null,
              approval_no: resolvedAuthCode,
              van_tr_no: options?.van_tr_no || resolvedAuthCode || null,
              card_no_masked: options?.card_no_masked || null,
              issuer_name: options?.issuer_name || null,
              acquirer_name: options?.acquirer_name || null,
              installment_months: options?.installment_months ?? 0,
              raw_data: options?.raw_response || null,
            }),
          },
          {
            label: '결제 웹훅 확정',
            idempotencyKey: options?.van_tr_no || resolvedAuthCode || resId,
          }
        );
        if (res.ok) {
          const data = await res.json();
          if (data.success !== false) {
            PaymentOutboxManager.removeEntry(walId);
            PaymentOutboxManager.removeByAuthCode(resolvedAuthCode, storeCd);
          }
          // 백엔드 처리 성공 시 Edge DB HOLD 캐시 정제 (H-01: 캐시 손상/QuotaExceeded가 커밋 성공을 오판·망취소하지 않도록 격리)
          try {
            const holds = safeReadLocalJsonArray<EdgeHoldReservation>('LM_HOLD_RESERVATIONS');
            const filtered = holds.filter((h) => h.res_id !== resId);
            safeWriteLocalJson('LM_HOLD_RESERVATIONS', filtered);
          } catch (cacheErr) {
            console.warn('[processPaymentWebhook] post-commit hold cache cleanup skipped:', cacheErr);
          }
          return { success: data.success !== false, message: data.message || '결제 및 배정이 확정되었습니다.' };
        } else {
          const errData = await res.json().catch(() => ({ detail: `결제 확정 웹훅 처리 실패 (HTTP ${res.status})` }));
          const errMsg = typeof errData.detail === 'string'
            ? errData.detail
            : (errData.detail?.message || errData.detail?.detail || errData.message || '결제 확정 처리에 실패했습니다.');
          if (!isDemoEnvironment()) {
            return { success: false, message: errMsg };
          }
        }
      } catch (err) {
        console.error('Backend payment-webhook failed. Falling back to EdgeDB:', err);
        if (!isDemoEnvironment()) {
          return {
            success: false,
            message: err instanceof Error ? err.message : '결제 확정 중 서버 통신 오류가 발생했습니다.'
          };
        }
      }
    }

    // Edge DB 모드: 결제 성공 시 실제 배정(allocateBay)으로 위임 처리 및 타석 가동
    const holds = JSON.parse(localStorage.getItem('LM_HOLD_RESERVATIONS') || '[]') as EdgeHoldReservation[];
    const holdData = holds.find((h) => h.res_id === resId);
    
    if (holdData) {
      const bays = JSON.parse(localStorage.getItem('LM_BAYS') || '[]') as Bay[];
      const targetIdx = bays.findIndex(b => b.bay_no === holdData.bay_no);
      if (targetIdx !== -1) {
        const endDt = new Date();
        endDt.setMinutes(endDt.getMinutes() + holdData.duration_min);
        const endTimeStr = `${String(endDt.getHours()).padStart(2, '0')}${String(endDt.getMinutes()).padStart(2, '0')}`;
        
        bays[targetIdx].status = 'OCCUPIED';
        bays[targetIdx].current_user_name = holdData.guest_nm || (holdData.member_no ? '회원' : 'Guest');
        bays[targetIdx].current_user_hp = holdData.hp_no || null;
        bays[targetIdx].end_time = endTimeStr;
        bays[targetIdx].minutes_left = holdData.duration_min;
        bays[targetIdx].lock_terminal_id = null;
        bays[targetIdx].lock_expired_at = null;
        localStorage.setItem('LM_BAYS', JSON.stringify(bays));
      }
      
      // 매출 기록(LM_SALES) 추가 (심야 00:00~08:59 KST 전일 UTC 오기록 방지)
      const sales = JSON.parse(localStorage.getItem('LM_SALES') || '[]') as EdgeSaleRecord[];
      const todayStr = TimeMaster.getKstYmd(TimeMaster.getSyncedDate()).replace(/-/g, '');
      sales.push({
        sale_id: `S-${Date.now()}`,
        sale_dt: todayStr,
        total_amt: amount,
        pay_amt: amount,
        pay_method: paymentMethod,
        items: `일일 타석권 ${holdData.duration_min}분 배정`,
        status: 'COMPLETED'
      });
      localStorage.setItem('LM_SALES', JSON.stringify(sales));
      
      // 로컬 보류 목록에서 클린업
      const filtered = holds.filter((h) => h.res_id !== resId);
      localStorage.setItem('LM_HOLD_RESERVATIONS', JSON.stringify(filtered));
      
      return { success: true, message: '결제 승인 및 오프라인 타석 배정 완료' };
    }
    
    return { success: false, message: '보류 예약 정보를 찾을 수 없습니다. (Edge DB)' };
  }

  // 18. 키오스크 전용 전시 카테고리 로드 API (memberNo 전달 시 해당 회원의 소속 단체 전용 상품 자동 노출)
  async getKioskDisplayCategories(memberNo?: string | null): Promise<KioskDisplayCategory[]> {
    const cleanMemberNo = typeof memberNo === 'string' ? memberNo.trim() : '';
    const isConnected = !isDemoEnvironment() && (await this.checkConnection());
    const storeCd = this.getStoreCd();
    if (isConnected) {
      try {
        const qs = new URLSearchParams({ store_cd: storeCd });
        if (cleanMemberNo) {
          qs.set('member_no', cleanMemberNo);
        }
        const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/display-categories?${qs.toString()}`, {
          headers: this.getSecureHeaders(),
        });
        if (res.ok) {
          const categories = await res.json();
          if (Array.isArray(categories)) {
            return (categories as Array<KioskDisplayCategory & Record<string, unknown>>).map((cat) => {
              const rawItems = (
                Array.isArray(cat.products)
                  ? cat.products
                  : Array.isArray(cat.items)
                    ? cat.items
                    : []
              ) as Array<Product & Record<string, unknown>>;
              const normalized: Product[] = rawItems
                .filter((p) => isKioskChannelProduct(p))
                .map((p) => {
                  const restrictedGender =
                    p.access_rules && typeof p.access_rules.restricted_gender === 'string'
                      ? p.access_rules.restricted_gender
                      : undefined;
                  const countVal = typeof p.count_val === 'number' ? p.count_val : 0;
                  return {
                    ...p,
                    vat_yn: p.vat_yn || 'Y',
                    tax_rate: p.tax_rate ?? 0.1,
                    business_unit_type: p.business_unit_type || 'STORE',
                    business_merchant_id: p.business_merchant_id || undefined,
                    pro_id: p.pro_id || undefined,
                    total_count: p.total_count ?? countVal,
                    target_gender: p.target_gender || restrictedGender || 'ALL',
                    access_rules: p.access_rules || null,
                  };
                });
              return {
                ...cat,
                products: normalized,
                items: normalized,
              };
            });
          }
          return [];
        }
      } catch (err) {
        console.error('Failed to fetch kiosk display categories:', err);
      }
    }
    return []; // EdgeDB Fallback 시 빈 리스트
  }

  async getDisplayCategories(memberNo?: string | null): Promise<KioskDisplayCategory[]> {
    return this.getKioskDisplayCategories(memberNo);
  }

  // 19. 고아 결제(Ghost Charge) 긴급 DLQ 보고 API
  async reportGhostCharge(params: {
    store_cd?: string;
    storeCd?: string;
    member_no?: string;
    memberNo?: string;
    prod_cd?: string;
    prodCd?: string;
    terminalId?: string;
    terminal_id?: string;
    deviceType?: string;
    authNo?: string;
    auth_no?: string;
    auth_code?: string;
    amount: number;
    cardName?: string;
    issuer_name?: string;
    cardNoMasked?: string;
    card_no_masked?: string;
    vanTrNo?: string;
    van_tr_no?: string;
    approvedAt?: string;
    backendErrorReason?: string;
    error_reason?: string;
    reversalErrorReason?: string;
    reversal_error_reason?: string;
    rawApprovalData?: string;
    [key: string]: unknown;
  }): Promise<{ success: boolean; dlq_id?: string; message?: string }> {
    const storeCd = params.store_cd || params.storeCd || this.getStoreCd();
    const terminalId = params.terminalId || params.terminal_id || this.getTerminalId() || 'KIOSK-01';
    const authNo = params.authNo || params.auth_no || params.auth_code || '';
    const resolvedMemberNo = params.member_no || params.memberNo;
    const resolvedProdCd = params.prod_cd || params.prodCd;
    const fallbackRawContext =
      !params.rawApprovalData && (resolvedMemberNo || resolvedProdCd)
        ? JSON.stringify({
            ...(resolvedMemberNo ? { member_no: resolvedMemberNo } : {}),
            ...(resolvedProdCd ? { prod_cd: resolvedProdCd } : {}),
          })
        : undefined;
    const dlqPayload: Record<string, unknown> = {
      store_cd: storeCd,
      terminal_id: terminalId,
      device_type: params.deviceType || 'KIOSK',
      auth_no: authNo,
      amount: params.amount,
      card_name: params.cardName || params.issuer_name || '',
      card_no_masked: params.cardNoMasked || params.card_no_masked || '',
      van_tr_no: params.vanTrNo || params.van_tr_no,
      approved_at: params.approvedAt,
      backend_error_reason: params.backendErrorReason || params.error_reason || '미기재',
      reversal_error_reason: params.reversalErrorReason || params.reversal_error_reason || '미기재',
      raw_approval_data: params.rawApprovalData ?? fallbackRawContext,
    };
    try {
      const res = await fetchWithPaymentRetry(
        `${this.getBaseUrl()}/sales/dlq/report-ghost-charge`,
        {
          method: 'POST',
          headers: this.getSecureHeaders({
            'Content-Type': 'application/json',
            'x-store-cd': storeCd,
          }),
          body: JSON.stringify(dlqPayload),
        },
        {
          label: '유령 결제(DLQ) 비상 보고',
          retryDelaysMs: getDlqRetryDelaysMs(),
          idempotencyKey: (typeof dlqPayload.van_tr_no === 'string' ? dlqPayload.van_tr_no : '') || authNo || undefined,
        }
      );
      if (res.ok) {
        PaymentOutboxManager.removeByAuthCode(authNo, storeCd);
        return await res.json();
      }
    } catch (err) {
      console.error('[DLQ] Failed to report ghost charge to backend:', err);
    }

    // 🛡️ [Layer 4: Persistent DLQ Outbox]
    // 인터넷/서버 완전 단절로 DLQ 보고조차 실패한 경우 로컬 Outbox에 영구 보관 후 네트워크 복구 시 자동 전송
    PaymentOutboxManager.enqueuePendingDlq({
      storeCd,
      terminalId,
      authCode: authNo,
      vanTrNo: typeof dlqPayload.van_tr_no === 'string' ? dlqPayload.van_tr_no : undefined,
      amount: params.amount,
      payload: dlqPayload,
    });
    return { success: false, message: 'DLQ 보고 실패 (로컬 Outbox에 안전 백업됨)' };
  }

  /**
   * 🔄 네트워크 복구 시 로컬 Outbox에 적재된 미전송 DLQ 데이터를 백엔드로 자동 재전송합니다.
   */
  async flushPendingPaymentOutbox(options?: { respectBackoff?: boolean }): Promise<{ flushed: number; remaining: number }> {
    return PaymentOutboxManager.flushPendingDlq(async (dlqPayload) => {
      const rawStoreCd = typeof dlqPayload.store_cd === 'string' ? dlqPayload.store_cd : '';
      const storeCd = rawStoreCd || this.getStoreCd();
      const idemKey = String(
        dlqPayload.van_tr_no ||
          dlqPayload.auth_no ||
          `${storeCd}_${dlqPayload.approved_at || ''}_${dlqPayload.amount || 0}`
      ).trim();
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10_000);
      try {
        const res = await fetch(`${this.getBaseUrl()}/sales/dlq/report-ghost-charge`, {
          method: 'POST',
          headers: this.getSecureHeaders({
            'Content-Type': 'application/json',
            'x-store-cd': storeCd,
            ...(idemKey ? { 'X-Idempotency-Key': `dlq_${idemKey}` } : {}),
          }),
          signal: controller.signal,
          body: JSON.stringify(dlqPayload),
        });
        if (res.ok) return { ok: true };
        if (res.status === 400 || res.status === 422) {
          return { ok: false, permanentReject: true };
        }
        return { ok: false };
      } finally {
        clearTimeout(timeoutId);
      }
    }, options);
  }

  // ── [BALL_DISPENSER 플러그인] 볼 배급기 전용 키오스크 API ───────────────────

  /**
   * 로컬 루프백 키오스크에서 매장 전환 등으로 구 매장 X-Device-Key가 잔류해 401이 반환된 경우
   * 현재 매장의 최신 DeviceKey를 /local-bootstrap으로 1회 자가치유 갱신 후 재시도한다.
   * (클라우드·외부망에서는 절대 재시도/우회하지 않음)
   */
  private async fetchDispenserWithDeviceKeyRecovery(
    url: string,
    storeCd: string,
    buildInit: () => RequestInit,
    timeoutMs: number = PAYMENT_RESILIENCE_CONFIG.FETCH_TIMEOUT_MS
  ): Promise<Response> {
    const runAttempt = async (): Promise<Response> => {
      const init = buildInit();
      if (init.signal) {
        return fetch(url, init);
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        return await fetch(url, { ...init, signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
    };
    const res = await runAttempt();
    if (res.status !== 401 || typeof window === 'undefined') {
      return res;
    }
    const host = window.location?.hostname || '';
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (!isLoopback) {
      return res;
    }
    const refreshed = await bootstrapLocalKioskSettings({
      force: true,
      storeCodeOverride: storeCd,
    });
    if (!refreshed?.deviceKey) {
      return res;
    }
    return runAttempt();
  }

  async getDispenserPlcStatus(): Promise<{
    online: boolean;
    port?: string | null;
    transport?: string | null;
    error?: string | null;
  }> {
    const storeCd = this.getStoreCd();
    try {
      const res = await this.fetchDispenserWithDeviceKeyRecovery(
        `${this.getBaseUrl()}/v1/dispenser/plc-status?store_cd=${encodeURIComponent(storeCd)}`,
        storeCd,
        () => ({
          method: 'GET',
          headers: this.getSecureHeaders(),
          signal:
            typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(5000)
              : undefined,
        })
      );
      if (!res.ok) {
        return { online: false, error: `HTTP ${res.status}` };
      }
      const data = (await res.json().catch(() => ({}))) as {
        online?: boolean;
        port?: string | null;
        transport?: string | null;
        error?: string | null;
      };
      return {
        online: Boolean(data.online),
        port: data.port ?? null,
        transport: data.transport ?? null,
        error: data.error ?? null,
      };
    } catch {
      return { online: false, error: 'NETWORK_ERROR' };
    }
  }

  async getDispenserEligibleItems(memberNo: string): Promise<{
    member_no: string;
    member_name?: string | null;
    items: DispenserEligibleItem[];
  }> {
    const storeCd = this.getStoreCd();
    const res = await this.fetchDispenserWithDeviceKeyRecovery(
      `${this.getBaseUrl()}/v1/dispenser/eligible-items?store_cd=${encodeURIComponent(storeCd)}&member_no=${encodeURIComponent(memberNo)}`,
      storeCd,
      () => ({
        method: 'GET',
        headers: this.getSecureHeaders(),
      })
    );
    const data = (await res.json().catch(() => ({}))) as {
      member_no?: string;
      member_name?: string | null;
      items?: DispenserEligibleItem[];
      detail?: unknown;
    };
    if (!res.ok) {
      throw new Error(extractFastApiErrorMessage(data, '이용 가능한 골프 이용권 조회에 실패했습니다.'));
    }
    return {
      member_no: data.member_no || memberNo,
      member_name: data.member_name ?? null,
      items: Array.isArray(data.items) ? data.items : [],
    };
  }

  async issueDispenserPass(memberNo: string, itemId?: number): Promise<DispenserActionResponse> {
    const storeCd = this.getStoreCd();
    // Why(H-04): 401 재부트스트랩 재시도·네트워크 순단 시 이중 토출/차감 차단 및 무한 대기 방어
    const idempotencyKey = buildAttemptIdempotencyKey('dispenser_issue');
    const res = await this.fetchDispenserWithDeviceKeyRecovery(
      `${this.getBaseUrl()}/v1/dispenser/issue`,
      storeCd,
      () => ({
        method: 'POST',
        headers: this.getSecureHeaders({
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        }),
        body: JSON.stringify({
          store_cd: storeCd,
          member_no: memberNo,
          item_id: itemId ?? null,
          channel: 'KIOSK',
        }),
      })
    );
    const data = (await res.json().catch(() => ({}))) as DispenserActionResponse & { detail?: unknown };
    if (!res.ok || !data.success) {
      throw new Error(extractFastApiErrorMessage(data, '입실 배정 발급에 실패했습니다.'));
    }
    return data;
  }

  async purchaseDailyDispenserPass(params: {
    prodCd: string;
    faceImageBase64: string;
    payMethod?: string;
    paidAmount?: number;
    paymentDetails?: Record<string, unknown>;
    buyerName?: string;
  }): Promise<DispenserActionResponse> {
    const storeCd = this.getStoreCd();
    const rawApprNo = String(
      params.paymentDetails?.approval_no ||
        params.paymentDetails?.appr_no ||
        params.paymentDetails?.auth_code ||
        ''
    ).trim();
    const idempotencyKey = rawApprNo
      ? `DISP_DAILY_${storeCd}_${rawApprNo}`
      : buildAttemptIdempotencyKey(`DISP_DAILY_${storeCd}_${params.prodCd}`);
    const url = `${this.getBaseUrl()}/v1/dispenser/purchase-daily`;
    const bodyStr = JSON.stringify({
      store_cd: storeCd,
      prod_cd: params.prodCd,
      face_image_base64: params.faceImageBase64,
      pay_method: params.payMethod || 'CARD',
      paid_amount: params.paidAmount,
      payment_details: params.paymentDetails,
      buyer_name: params.buyerName,
      channel: 'KIOSK',
    });
    const runPost = () =>
      fetchWithPaymentRetry(
        url,
        {
          method: 'POST',
          headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
          body: bodyStr,
        },
        {
          label: '볼배급 일일권 등록',
          idempotencyKey,
          // Why([AUD-H03]): 1·2층 안면 단말기 병렬 등록 지연을 감안해 35초 타임아웃으로 IdempotencyMiddleware 409 오충돌을 방지하고,
          // 백엔드 FastAPI가 JSON detail로 반환하는 502(단말기 전원 등록 실패 결정적 비즈니스 오류)는 4회 재시도 폭주 없이 즉시 망취소 처리한다.
          timeoutMs: 35000,
          shouldRetryResponse: (response) => {
            if (typeof response.headers?.get === 'function' && response.headers.get('x-no-retry') === '1') {
              return false;
            }
            const ct =
              typeof response.headers?.get === 'function'
                ? (response.headers.get('content-type') || '').toLowerCase()
                : '';
            if (response.status === 502 && ct.includes('application/json')) {
              return false;
            }
            return true;
          },
        }
      );

    const releaseActiveWal = rawApprNo
      ? PaymentOutboxManager.markWalActive(rawApprNo, storeCd)
      : () => {};
    try {
      let res = await runPost();
      if (res.status === 401 && typeof window !== 'undefined') {
        const host = window.location?.hostname || '';
        const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
        if (isLoopback) {
          const refreshed = await bootstrapLocalKioskSettings({
            force: true,
            storeCodeOverride: storeCd,
          });
          if (refreshed?.deviceKey) {
            res = await runPost();
          }
        }
      }
      const data = (await res.json().catch(() => ({}))) as DispenserActionResponse & { detail?: unknown };
      if (!res.ok || !data.success) {
        throw new Error(extractFastApiErrorMessage(data, '일일권 배정 및 임시 안면 등록에 실패했습니다.'));
      }
      // Why([B-01]): PaymentTerminal이 VAN 승인 직후 적재한 WAL_IN_FLIGHT를 백엔드 커밋 확정 즉시 제거해
      // 3분 후 재기동/복구 시 정상 일일권 결제가 가짜 고아 과금(DLQ)으로 오보고되는 사고를 원천 차단한다.
      if (rawApprNo) {
        PaymentOutboxManager.removeByAuthCode(rawApprNo, storeCd);
      }
      return data;
    } finally {
      releaseActiveWal();
    }
  }

  async fetchDispenserVoiceGuideWav(
    kind: 'daily' | 'member',
    speed = 1.2,
    signal?: AbortSignal
  ): Promise<{ blob: Blob; speedApplied: number } | null> {
    if (isDemoEnvironment()) return null;
    const timeoutCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const onExternalAbort = () => timeoutCtrl?.abort();
    if (signal && timeoutCtrl) {
      if (signal.aborted) return null;
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timeoutId = timeoutCtrl ? setTimeout(() => timeoutCtrl.abort(), 8000) : null;
    try {
      const storeCd = this.getStoreCd();
      const clampedSpeed = Math.max(0.8, Math.min(1.6, Number(speed) || 1.2));
      const url = `${this.getBaseUrl()}/v1/dispenser/voice-guide?store_cd=${encodeURIComponent(storeCd)}&kind=${encodeURIComponent(kind)}&speed=${clampedSpeed.toFixed(2)}`;
      const res = await this.fetchDispenserWithDeviceKeyRecovery(url, storeCd, () => ({
        method: 'GET',
        headers: this.getSecureHeaders(),
        signal: timeoutCtrl?.signal ?? signal,
      }));
      if (res.status !== 200) return null;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('audio')) return null;
      const blob = await res.blob();
      if (!blob || blob.size < 100) return null;
      // Fail-Safe: 크로스오리진/프록시 환경에서 커스텀 헤더가 숨겨졌을 때 이중 배속(1.3x * 1.3x = 1.69x)을 원천 차단하기 위해
      // 헤더 누락 시 요청 배속(clampedSpeed)이 이미 적용된 것으로 간주하고, 서버가 명시적으로 "1.00"을 보낸 경우에만 클라이언트 보정 수행.
      const rawHeader = res.headers.get('X-TTS-Speed-Applied');
      const parsedSpeed = rawHeader !== null && rawHeader.trim() !== '' ? Number(rawHeader) : NaN;
      const speedApplied = Number.isFinite(parsedSpeed) && parsedSpeed > 0 ? parsedSpeed : clampedSpeed;
      return { blob, speedApplied };
    } catch {
      return null;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }

  async getSelfServiceEligibility(
    memberNo: string,
    bayNo?: number
  ): Promise<KioskSelfServiceEligibility> {
    if (isJungwonDemoPreset()) {
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const bays = safeParseStorageArray<Bay>('LM_BAYS');
      const activeBay =
        (typeof bayNo === 'number' && bayNo > 0
          ? bays.find((b) => Number(b.bay_no) === bayNo && ['OCCUPIED', 'USE', 'PREPARE'].includes(String(b.status).toUpperCase()))
          : undefined) ||
        bays.find(
          (b) =>
            ['OCCUPIED', 'USE', 'PREPARE'].includes(String(b.status).toUpperCase()) &&
            (String(b.member_no || '') === String(memberNo) || String(b.current_member_no || '') === String(memberNo))
        );

      if (activeBay) {
        const endEpochMs =
          typeof activeBay.end_epoch_ms === 'number' && Number.isFinite(activeBay.end_epoch_ms)
            ? activeBay.end_epoch_ms
            : Date.now() + Math.max(10, Number(activeBay.minutes_left || 30)) * 60000;
        const endDt = new Date(endEpochMs);
        const endHhmm = activeBay.end_time && /^\d{2}:\d{2}$/.test(activeBay.end_time)
          ? activeBay.end_time
          : `${pad2(endDt.getHours())}:${pad2(endDt.getMinutes())}`;
        const remainMin = Math.max(1, Math.round((endEpochMs - Date.now()) / 60000));
        return {
          enabled: true,
          channel_allowed: true,
          eligible: true,
          bay_no: activeBay.bay_no,
          zone_code: activeBay.zone_code || 'bay',
          zone_name: `${activeBay.floor_no || 1}F 연습타석`,
          member_no: memberNo,
          bay_status: activeBay.status,
          current_end_hhmm: endHhmm,
          current_end_epoch_ms: endEpochMs,
          remaining_minutes: remainMin,
          slot_max_minutes: 30,
          daily_limit_min: 30,
          daily_used_min: 0,
          daily_remaining_min: 30,
          session_used_min: 0,
          max_extendable_min: 30,
          selectable_minutes: [10, 20, 30],
          trigger_mode: 'BEFORE_END',
          trigger_minutes: 20,
          allow_split: true,
          step_minutes: 10,
          today_window_summary: '오늘 운영 05:30 ~ 21:00',
        };
      }

      return {
        enabled: true,
        channel_allowed: true,
        eligible: false,
        reason_code: 'NO_ACTIVE_SESSION',
        reason_message: '현재 이용 중인 타석이 없습니다. 타석 배정 후 무료 연장하실 수 있습니다.',
        remaining_minutes: 0,
        slot_max_minutes: 0,
        daily_limit_min: 30,
        daily_used_min: 0,
        daily_remaining_min: 30,
        session_used_min: 0,
        max_extendable_min: 0,
        selectable_minutes: [],
        trigger_mode: 'BEFORE_END',
        trigger_minutes: 20,
        allow_split: true,
        step_minutes: 10,
        today_window_summary: '오늘 운영 05:30 ~ 21:00',
      };
    }
    const storeCd = this.getStoreCd();
    const params = new URLSearchParams({
      store_cd: storeCd,
      member_no: memberNo,
      terminal_id: this.getTerminalId(),
    });
    if (typeof bayNo === 'number' && bayNo > 0) {
      params.set('bay_no', String(bayNo));
    }
    try {
      const res = await fetchWithPaymentRetry(
        `${this.getBaseUrl()}/v1/kiosk/self-service-extension/eligibility?${params.toString()}`,
        {
          method: 'GET',
          headers: this.getSecureHeaders(),
        },
        {
          label: '셀프 서비스 연장 가능 여부 조회',
          idempotencyKey: buildAttemptIdempotencyKey(`SELF_SVC_ELIG_${storeCd}_${memberNo}`),
        }
      );
      if (res.ok) {
        return (await res.json()) as KioskSelfServiceEligibility;
      }
      const errData = await res.json().catch(() => ({ detail: `조회 실패 (HTTP ${res.status})` }));
      const errMsg =
        typeof errData.detail === 'string'
          ? errData.detail
          : errData.detail?.message || errData.message || '서비스 시간 연장 가능 여부를 확인할 수 없습니다.';
      return {
        enabled: false,
        channel_allowed: false,
        eligible: false,
        reason_code: 'REQUEST_FAILED',
        reason_message: errMsg,
        remaining_minutes: 0,
        slot_max_minutes: 0,
        daily_limit_min: 0,
        daily_used_min: 0,
        daily_remaining_min: 0,
        session_used_min: 0,
        max_extendable_min: 0,
        selectable_minutes: [],
        trigger_mode: 'BEFORE_END',
        trigger_minutes: 20,
        allow_split: true,
        step_minutes: 10,
      };
    } catch (err) {
      console.error('getSelfServiceEligibility failed:', err);
      return {
        enabled: false,
        channel_allowed: false,
        eligible: false,
        reason_code: 'NETWORK_ERROR',
        reason_message: '네트워크 통신 지연으로 연장 가능 여부를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.',
        remaining_minutes: 0,
        slot_max_minutes: 0,
        daily_limit_min: 0,
        daily_used_min: 0,
        daily_remaining_min: 0,
        session_used_min: 0,
        max_extendable_min: 0,
        selectable_minutes: [],
        trigger_mode: 'BEFORE_END',
        trigger_minutes: 20,
        allow_split: true,
        step_minutes: 10,
      };
    }
  }

  async applySelfServiceExtension(params: {
    memberNo: string;
    bayNo: number;
    extendMin: number;
  }): Promise<KioskSelfServiceApplyResult> {
    if (isJungwonDemoPreset()) {
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const bays = safeParseStorageArray<Bay>('LM_BAYS');
      const target = bays.find((b) => Number(b.bay_no) === Number(params.bayNo));
      const baseEpochMs =
        target && typeof target.end_epoch_ms === 'number' && Number.isFinite(target.end_epoch_ms)
          ? target.end_epoch_ms
          : Date.now() + 30 * 60000;
      const prevDt = new Date(baseEpochMs);
      const prevHhmm = `${pad2(prevDt.getHours())}:${pad2(prevDt.getMinutes())}`;
      const newEpochMs = baseEpochMs + params.extendMin * 60000;
      const newDt = new Date(newEpochMs);
      const newHhmm = `${pad2(newDt.getHours())}:${pad2(newDt.getMinutes())}`;
      if (target) {
        const updatedBays = bays.map((b) =>
          Number(b.bay_no) === Number(params.bayNo)
            ? {
                ...b,
                end_epoch_ms: newEpochMs,
                end_time: newHhmm,
                minutes_left: Math.max(1, Math.round((newEpochMs - Date.now()) / 60000)),
              }
            : b
        );
        setBaysStorageIfChanged(updatedBays);
      }
      return {
        success: true,
        message: `${params.bayNo}번 타석 +${params.extendMin}분 연장 완료`,
        bay_no: params.bayNo,
        extended_minutes: params.extendMin,
        previous_end_hhmm: prevHhmm,
        new_end_hhmm: newHhmm,
        new_end_epoch_ms: newEpochMs,
        total_self_service_minutes: params.extendMin,
        daily_used_min: params.extendMin,
        daily_limit_min: 30,
        hardware_success: true,
      };
    }
    const storeCd = this.getStoreCd();
    try {
      const res = await fetchWithPaymentRetry(
        `${this.getBaseUrl()}/v1/kiosk/self-service-extension/apply`,
        {
          method: 'POST',
          headers: this.getSecureHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            store_cd: storeCd,
            member_no: params.memberNo,
            bay_no: params.bayNo,
            extend_min: params.extendMin,
            terminal_id: this.getTerminalId(),
            extension_type: 'SELF_SERVICE',
          }),
        },
        {
          label: '셀프 서비스 시간 연장',
          idempotencyKey: buildAttemptIdempotencyKey(
            `SELF_SVC_APPLY_${storeCd}_${params.memberNo}_${params.bayNo}_${params.extendMin}`
          ),
        }
      );
      if (res.ok) {
        return (await res.json()) as KioskSelfServiceApplyResult;
      }
      const errData = await res.json().catch(() => ({ detail: `연장 실패 (HTTP ${res.status})` }));
      const errMsg =
        typeof errData.detail === 'string'
          ? errData.detail
          : errData.detail?.message || errData.message || '서비스 시간 연장을 처리할 수 없습니다.';
      return {
        success: false,
        message: errMsg,
        bay_no: params.bayNo,
        extended_minutes: 0,
        total_self_service_minutes: 0,
        daily_used_min: 0,
        daily_limit_min: 0,
        hardware_success: false,
      };
    } catch (err) {
      console.error('applySelfServiceExtension failed:', err);
      return {
        success: false,
        message: '네트워크 오류로 서비스 시간 연장에 실패했습니다. 다시 시도해 주세요.',
        bay_no: params.bayNo,
        extended_minutes: 0,
        total_self_service_minutes: 0,
        daily_used_min: 0,
        daily_limit_min: 0,
        hardware_success: false,
      };
    }
  }

  /**
   * 키오스크 직원호출 기능 가용성 조회 (비-PII 전용)
   */
  async getStaffCallAvailability(deviceId?: string): Promise<KioskStaffCallAvailability | null> {
    if (isDemoEnvironment()) return null;
    try {
      const storeCd = this.getStoreCd();
      if (!storeCd) return null;
      const devId = (deviceId || getKioskSettings().deviceId || '').trim();
      const query = new URLSearchParams({ store_cd: storeCd });
      if (devId) query.set('device_id', devId);
      const res = await fetch(
        `${this.getBaseUrl()}/v1/kiosk/staff-call/availability?${query.toString()}`,
        {
          method: 'GET',
          headers: this.getSecureHeaders(),
        }
      );
      if (!res.ok) return null;
      return (await res.json()) as KioskStaffCallAvailability;
    } catch (err) {
      console.warn('[getStaffCallAvailability] failed:', err);
      return null;
    }
  }

  /**
   * 키오스크 고객 직원호출 요청 (POS 실시간 알림 + 매장 설정에 따른 자동 TTS 전화 발신)
   */
  async triggerStaffCall(params: {
    store_cd?: string;
    device_id?: string;
    kiosk_label?: string;
    reason_code: 'BAY_ERROR' | 'PAYMENT' | 'GUIDE' | 'OTHER';
  }): Promise<KioskStaffCallTriggerResponse> {
    const storeCd = (params.store_cd || this.getStoreCd() || '').trim();
    const res = await fetch(`${this.getBaseUrl()}/v1/kiosk/staff-call`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.getSecureHeaders(),
      },
      body: JSON.stringify({
        store_cd: storeCd,
        device_id: (params.device_id || getKioskSettings().deviceId || 'DEFAULT').trim(),
        kiosk_label: (params.kiosk_label || getKioskSettings().deviceName || '키오스크').trim(),
        reason_code: params.reason_code,
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      const errMsg = extractFastApiErrorMessage(errData, '호출 전송에 실패했습니다.');
      const error = new Error(errMsg) as Error & { status?: number };
      error.status = res.status;
      throw error;
    }
    return (await res.json()) as KioskStaffCallTriggerResponse;
  }

  /**
   * 숏게임(파3) 현장 줄서기 발권 설정 조회
   */
  async getShortgameConfig(): Promise<KioskShortgameConfig | null> {
    if (isJungwonDemoPreset()) {
      return {
        store_cd: 'S2899',
        category_id: 'PAR3',
        category_name: '미니파3',
        booking_mode: 'WALK_IN_TICKET',
        is_walk_in_mode: true,
        is_active: true,
        start_time: '05:30',
        end_time: '21:00',
        walk_in_ticket_config: {
          mobile_issue_enabled: false,
          member_benefit_max_qty: 1,
          default_stay_warn_min: 80,
          auto_expire_hours: 3,
          settlement_mode: 'PREPAID_FIXED',
        },
        crowd_summary: {
          today_total_count: 14,
          active_running_count: 3,
          recent_1h_count: 4,
          recent_2h_count: 7,
          congestion_level: 'LOW',
        },
      };
    }
    if (isDemoEnvironment()) return null;
    try {
      const storeCd = this.getStoreCd();
      const res = await fetch(
        `${this.getBaseUrl()}/v1/kiosk/shortgame/config?store_cd=${encodeURIComponent(storeCd)}`,
        {
          method: 'GET',
          headers: this.getSecureHeaders(),
        }
      );
      if (!res.ok) return null;
      return (await res.json()) as KioskShortgameConfig;
    } catch (err) {
      console.warn('[getShortgameConfig] failed:', err);
      return null;
    }
  }

  /**
   * 숏게임(파3) 키오스크 카탈로그 및 회원 우대가/보유 이용권 조회
   */
  async getShortgameCatalog(memberNo?: string | null): Promise<KioskShortgameCatalog | null> {
    if (isJungwonDemoPreset()) {
      const cfg = await this.getShortgameConfig();
      if (!cfg) return null;
      return {
        config: cfg,
        member_no: memberNo ?? null,
        has_active_practice_pass: Boolean(memberNo),
        member_benefit_max_qty: 1,
        member_benefit_used_today: 0,
        member_benefit_remaining_today: 1,
        daily_products: [
          {
            prod_cd: 'PAR3_1R',
            prod_nm: '미니파3 1회 입장권',
            shortgame_label: '9홀 · 1회',
            logic_type: 'DAILY',
            standard_price: 15000,
            sale_price: 15000,
            linked_member_price: 10000,
            effective_unit_price: memberNo ? 10000 : 15000,
            member_benefit_discount: memberNo ? 5000 : 0,
            member_benefit_eligible_now: Boolean(memberNo),
            shortgame_expected_min: 80,
            vat_yn: 'Y',
            merchant_id: 'MAIN',
            allow_guest_package_walkin: true,
          },
          {
            prod_cd: 'PAR3_2R',
            prod_nm: '미니파3 2회 입장권',
            shortgame_label: '18홀 · 2회',
            logic_type: 'DAILY',
            standard_price: 25000,
            sale_price: 25000,
            linked_member_price: 18000,
            effective_unit_price: memberNo ? 18000 : 25000,
            member_benefit_discount: memberNo ? 7000 : 0,
            member_benefit_eligible_now: Boolean(memberNo),
            shortgame_expected_min: 140,
            vat_yn: 'Y',
            merchant_id: 'MAIN',
            allow_guest_package_walkin: true,
          },
        ],
        pass_products: [],
        package_products: [],
        member_passes: [],
      };
    }
    if (isDemoEnvironment()) return null;
    try {
      const storeCd = this.getStoreCd();
      const qs = new URLSearchParams({ store_cd: storeCd });
      if (memberNo) qs.set('member_no', memberNo);
      const res = await fetch(
        `${this.getBaseUrl()}/v1/kiosk/shortgame/catalog?${qs.toString()}`,
        {
          method: 'GET',
          headers: this.getSecureHeaders(),
        }
      );
      if (!res.ok) return null;
      return (await res.json()) as KioskShortgameCatalog;
    } catch (err) {
      console.warn('[getShortgameCatalog] failed:', err);
      return null;
    }
  }

  /**
   * 숏게임(파3) 키오스크 발권 (PASS 0원 이용권 발권 또는 PAID VAN 카드 결제 발권)
   */
  async issueShortgameTicket(
    payload: KioskShortgameIssuePayload,
    idempotencyKey?: string
  ): Promise<KioskShortgameIssueResponse> {
    const storeCd = this.getStoreCd();
    const isPaidCard = payload.issue_mode === 'PAID' && (payload.amount ?? 0) > 0 && Boolean(payload.approval_no);
    const walId = isPaidCard && payload.approval_no
      ? PaymentOutboxManager.recordWalInFlight({
          storeCd,
          terminalId: payload.van_terminal_id || this.getTerminalId(),
          authCode: payload.approval_no,
          vanTrNo: payload.van_tr_no || payload.approval_no,
          amount: payload.amount ?? 0,
          purpose: 'SHORTGAME_TICKET',
          endpoint: '/v1/kiosk/shortgame/issue',
          payload: { prodCd: payload.prod_cd, qty: payload.qty, memberNo: payload.member_no },
        })
      : null;

    try {
      const effIdemKey =
        idempotencyKey ||
        payload.van_tr_no ||
        payload.approval_no ||
        buildAttemptIdempotencyKey(
          `SG_${storeCd}_${payload.issue_mode}_${payload.member_no || 'GUEST'}_${payload.member_item_id || payload.prod_cd || 'X'}`
        );
      const res = await fetchWithPaymentRetry(
        `${this.getBaseUrl()}/v1/kiosk/shortgame/issue`,
        {
          method: 'POST',
          headers: this.getSecureHeaders({
            'Content-Type': 'application/json',
            'X-Idempotency-Key': effIdemKey,
          }),
          body: JSON.stringify({
            ...payload,
            approval_dt: payload.approval_dt ? normalizeApprovalDtToIso(payload.approval_dt) : null,
            store_cd: storeCd,
            terminal_id: payload.terminal_id || this.getTerminalId(),
            van_terminal_id: payload.van_terminal_id || this.getTerminalId(),
          }),
        },
        {
          label: '숏게임 입장권 발권',
          idempotencyKey: effIdemKey,
        }
      );

      if (res.ok) {
        let parsed: Partial<KioskShortgameIssueResponse> | null = null;
        try {
          parsed = (await res.json()) as Partial<KioskShortgameIssueResponse>;
        } catch {
          parsed = null;
        }
        // Why(NP09-R1-B2): HTTP 200 커밋 직후 응답 바디가 잘렸을 때 tickets=[]로 반환하면 호출자가
        // VAN 자동 망취소를 발동해 무임 이용이 발생한다. 동일 X-Idempotency-Key로 1회 멱등 재조회해
        // tickets를 복구하고, 재조회까지 바디 파싱 실패 시 committedWithoutBody=true로 망취소를 차단한다.
        if (parsed === null) {
          try {
            const replayRes = await fetchWithPaymentRetry(
              `${this.getBaseUrl()}/v1/kiosk/shortgame/issue`,
              {
                method: 'POST',
                headers: this.getSecureHeaders({
                  'Content-Type': 'application/json',
                  'X-Idempotency-Key': effIdemKey,
                }),
                body: JSON.stringify({
                  ...payload,
                  approval_dt: payload.approval_dt ? normalizeApprovalDtToIso(payload.approval_dt) : null,
                  store_cd: storeCd,
                  terminal_id: payload.terminal_id || this.getTerminalId(),
                  van_terminal_id: payload.van_terminal_id || this.getTerminalId(),
                }),
              },
              {
                label: '숏게임 발권 결과 재확인',
                idempotencyKey: effIdemKey,
              }
            );
            if (replayRes.ok) {
              parsed = (await replayRes.json().catch(() => null)) as Partial<KioskShortgameIssueResponse> | null;
            }
          } catch {
            parsed = null;
          }
        }
        if (parsed === null) {
          PaymentOutboxManager.removeEntry(walId);
          if (payload.approval_no) {
            PaymentOutboxManager.removeByAuthCode(payload.approval_no, storeCd);
          }
          return {
            success: true,
            committedWithoutBody: true,
            replayed: false,
            sale_log_id: null,
            tickets: [],
            message: '결제 및 발권이 완료되었습니다. 입장권이 출력되지 않으면 카운터에서 재출력을 요청해 주세요.',
          };
        }
        const isOk = parsed.success !== false;
        if (isOk) {
          PaymentOutboxManager.removeEntry(walId);
          if (payload.approval_no) {
            PaymentOutboxManager.removeByAuthCode(payload.approval_no, storeCd);
          }
        }
        return {
          success: isOk,
          replayed: Boolean(parsed.replayed),
          sale_log_id: parsed.sale_log_id ?? null,
          tickets: Array.isArray(parsed.tickets) ? parsed.tickets : [],
          ...(isOk ? {} : { message: parsed.message || '숏게임 발권 처리 실패' }),
        };
      }

      const errData = await res.json().catch(() => ({ detail: `발권 실패 (HTTP ${res.status})` }));
      return {
        success: false,
        replayed: false,
        tickets: [],
        message: extractFastApiErrorMessage(errData, `숏게임 발권 실패 (HTTP ${res.status})`),
      };
    } catch (err) {
      console.error('[issueShortgameTicket] failed:', err);
      return {
        success: false,
        replayed: false,
        tickets: [],
        message: '네트워크 오류로 숏게임 발권에 실패했습니다.',
      };
    }
  }
}

export interface KioskShortgameConfig {
  store_cd: string;
  category_id: string;
  category_name: string;
  booking_mode: 'CONTINUOUS' | 'TIME_SLOT' | 'WALK_IN_TICKET';
  is_walk_in_mode: boolean;
  is_active: boolean;
  start_time: string;
  end_time: string;
  walk_in_ticket_config: {
    mobile_issue_enabled: boolean;
    member_benefit_max_qty: number;
    default_stay_warn_min: number;
    auto_expire_hours: number;
    settlement_mode: 'PREPAID_FIXED' | 'POSTPAID_CHECKOUT';
  };
  crowd_summary: {
    today_total_count: number;
    active_running_count: number;
    recent_1h_count: number;
    recent_2h_count: number;
    congestion_level: 'LOW' | 'MEDIUM' | 'HIGH';
  };
}

export interface KioskShortgameTicket {
  usage_id: string;
  store_cd?: string;
  ticket_no: number;
  seq_band: 'S' | 'M';
  ticket_display: string;
  ticket_code: string;
  issue_date?: string;
  status_cd: 'RUN' | 'FIN' | 'CANCEL';
  access_channel?: string;
  member_no?: string | null;
  user_name: string;
  product_cd?: string | null;
  product_name: string;
  shortgame_label: string;
  zone_code?: string;
  zone_name?: string;
  expected_min: number;
  start_dt?: string | null;
  expires_at_utc?: string | null;
  remaining_sec?: number;
  member_benefit_applied?: boolean;
  member_benefit_discount?: number;
  paid_amount?: number;
}

export interface KioskShortgameCatalogProduct {
  prod_cd: string;
  prod_nm: string;
  shortgame_label: string;
  logic_type: string;
  standard_price: number;
  sale_price: number;
  linked_member_price?: number | null;
  effective_unit_price: number;
  member_benefit_discount: number;
  member_benefit_eligible_now: boolean;
  shortgame_expected_min: number;
  vat_yn: string;
  merchant_id: string;
  allow_guest_package_walkin: boolean;
  is_target_group_exclusive?: boolean;
  has_deleted_target_group?: boolean;
  target_group_ids?: number[];
  target_group_names?: string[];
  repurchase_cooldown_min?: number | null;
  repurchase_cooldown_active?: boolean;
  repurchase_cooldown_until?: string | null;
  repurchase_cooldown_until_label?: string | null;
  repurchase_cooldown_remaining_min?: number | null;
  repurchase_cooldown_reason?: string | null;
  target_gender?: string | null;
  access_rules?: Record<string, unknown> | null;
}

export interface KioskShortgameMemberPass {
  item_id: number;
  product_id: string;
  product_nm: string;
  shortgame_label: string;
  item_type: 'COUNT' | 'PERIOD' | 'TIME';
  rem_count: number;
  total_count: number;
  start_dt?: string | null;
  end_dt?: string | null;
  is_usable: boolean;
  unusable_reason?: string | null;
  is_co_member_view?: boolean;
}

export interface KioskShortgameCatalog {
  config: KioskShortgameConfig;
  member_no?: string | null;
  has_active_practice_pass: boolean;
  member_benefit_max_qty: number;
  member_benefit_used_today: number;
  member_benefit_remaining_today?: number | null;
  daily_products: KioskShortgameCatalogProduct[];
  pass_products: KioskShortgameCatalogProduct[];
  package_products: KioskShortgameCatalogProduct[];
  member_passes: KioskShortgameMemberPass[];
}

export interface KioskShortgameIssuePayload {
  issue_mode: 'PASS' | 'PAID';
  member_no?: string | null;
  guest_name?: string | null;
  member_item_id?: number | null;
  prod_cd?: string | null;
  qty?: number;
  payment_method?: string;
  amount?: number;
  used_points?: number;
  member_benefit_discount?: number;
  grade_discount_amount?: number;
  coupon_discount_amount?: number;
  coupon_no?: string | null;
  terminal_id?: string | null;
  van_terminal_id?: string | null;
  approval_no?: string | null;
  approval_dt?: string | null;
  van_tr_no?: string | null;
  issuer_name?: string | null;
  acquirer_name?: string | null;
  card_no_masked?: string | null;
  installment_months?: number;
  raw_data?: unknown;
}

export interface KioskShortgameIssueResponse {
  success: boolean;
  committedWithoutBody?: boolean;
  replayed?: boolean;
  sale_log_id?: string | null;
  tickets: KioskShortgameTicket[];
  message?: string;
}

export interface KioskSelfServiceEligibility {
  enabled: boolean;
  channel_allowed: boolean;
  eligible: boolean;
  reason_code?: string | null;
  reason_message?: string | null;
  bay_no?: number | null;
  zone_code?: string | null;
  zone_name?: string | null;
  member_no?: string | null;
  member_name?: string | null;
  res_id?: string | null;
  usage_id?: string | null;
  bay_status?: string | null;
  current_end_time?: string | null;
  current_end_hhmm?: string | null;
  current_end_epoch_ms?: number | null;
  remaining_minutes: number;
  slot_max_minutes: number;
  slot_window_label?: string | null;
  daily_limit_min: number;
  daily_used_min: number;
  daily_remaining_min: number;
  session_used_min: number;
  max_extendable_min: number;
  selectable_minutes: number[];
  cap_reason?: string | null;
  trigger_mode: string;
  trigger_minutes: number;
  trigger_available_in_min?: number | null;
  allow_split: boolean;
  step_minutes: number;
  today_window_summary?: string | null;
  operating_schedule_summary?: string | null;
  allowed_ticket_types?: string[];
  target_ticket_label?: string | null;
}

export interface KioskSelfServiceApplyResult {
  success: boolean;
  message: string;
  bay_no: number;
  extended_minutes: number;
  previous_end_time?: string | null;
  previous_end_hhmm?: string | null;
  new_end_time?: string | null;
  new_end_hhmm?: string | null;
  new_end_epoch_ms?: number | null;
  total_self_service_minutes: number;
  daily_used_min: number;
  daily_limit_min: number;
  hardware_success: boolean;
  event_id?: string | null;
}

export const api = new HybridAPIClient();
