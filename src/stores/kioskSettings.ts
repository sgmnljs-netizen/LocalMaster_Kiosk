import { useState, useEffect } from 'react';
import {
  normalizeBayNumberOrder,
  type BayNumberOrder,
} from '../utils/floorUtils';

export { normalizeBayNumberOrder, type BayNumberOrder };

export type KioskAuthModeKey = 'SMART_TAG' | 'PHONE_KEYPAD' | 'QR_SCAN' | 'FACE';
export type KioskTopDashboardMode = 'AUTO' | 'COMPACT_1ROW' | 'HIDDEN';
export type KioskIntroScreenMode = 'BANNER' | 'SKIP';
export type KioskReceiptPrintMode = 'ASK' | 'AUTO' | 'OFF';
export type KioskAllocationSlipPrintMode = 'AUTO' | 'ASK' | 'OFF';
export type KioskDispenserSlipPrintMode = 'ALL' | 'DAILY_ONLY' | 'OFF';
export type KioskFaceSelfEnrollPlacement = 'TOP_BANNER' | 'MAIN_GRID' | 'BOTTOM_ROW';
export type KioskUiTheme = 'CLASSIC' | 'LUXURY_V2';
export type KioskStaffCallButtonOverride = 'INHERIT' | 'FORCE_HIDE';

export function normalizeStaffCallButtonOverride(
  raw: unknown,
  fallback: KioskStaffCallButtonOverride = 'INHERIT'
): KioskStaffCallButtonOverride {
  const safeFallback: KioskStaffCallButtonOverride = fallback === 'FORCE_HIDE' ? 'FORCE_HIDE' : 'INHERIT';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase();
  if (upper === 'FORCE_HIDE' || upper === 'HIDE') return 'FORCE_HIDE';
  if (upper === 'INHERIT' || upper === 'DEFAULT' || upper === 'SHOW') return 'INHERIT';
  return safeFallback;
}

export function normalizeKioskUiTheme(
  raw: unknown,
  fallback: KioskUiTheme = 'CLASSIC'
): KioskUiTheme {
  const safeFallback: KioskUiTheme = fallback === 'LUXURY_V2' ? 'LUXURY_V2' : 'CLASSIC';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase();
  if (upper === 'LUXURY' || upper === 'LUXURY_V2' || upper === 'V2' || upper === 'FOREST') {
    return 'LUXURY_V2';
  }
  if (upper === 'CLASSIC' || upper === 'DEFAULT' || upper === 'V1' || upper === 'WHITE') {
    return 'CLASSIC';
  }
  return safeFallback;
}

/**
 * 데모 iframe 부모 브릿지(GOLFOS_DEMO_SET_THEME) 전용 엄격 파서.
 * 알 수 없는/비문자열 theme 페이로드가 활성 LUXURY_V2 테마를 CLASSIC으로 오초기화하지 않도록 null을 반환한다.
 */
export function parseDemoParentThemeMessage(raw: unknown): KioskUiTheme | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  if (upper === 'LUXURY' || upper === 'LUXURY_V2' || upper === 'V2' || upper === 'FOREST') {
    return 'LUXURY_V2';
  }
  if (upper === 'CLASSIC' || upper === 'DEFAULT' || upper === 'V1' || upper === 'WHITE') {
    return 'CLASSIC';
  }
  return null;
}

export function resolveEffectiveKioskUiTheme(savedTheme?: KioskUiTheme): KioskUiTheme {
  if (typeof window !== 'undefined' && window.location) {
    try {
      const themeParam = new URLSearchParams(window.location.search).get('theme');
      if (themeParam) {
        const upper = themeParam.trim().toUpperCase();
        if (upper === 'LUXURY' || upper === 'LUXURY_V2' || upper === 'V2' || upper === 'FOREST') {
          return 'LUXURY_V2';
        }
        if (upper === 'CLASSIC' || upper === 'DEFAULT' || upper === 'V1' || upper === 'WHITE') {
          return 'CLASSIC';
        }
      }
    } catch {
      // ignore invalid URL search string
    }
  }
  return normalizeKioskUiTheme(savedTheme, 'CLASSIC');
}

export function applyKioskUiThemeToDom(theme: KioskUiTheme): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.kioskTheme = normalizeKioskUiTheme(theme, 'CLASSIC');
  }
}

export interface KioskAuthMethodsConfig {
  SMART_TAG: boolean;
  PHONE_KEYPAD: boolean;
  QR_SCAN: boolean;
  FACE: boolean;
}

export type KioskMenuVisibilityMap = Record<string, boolean>;

export interface KioskParkingConfig {
  enabled: boolean;
  url: string;
  buttonLabel: string;
  idleTimeoutSec: number;
  popupWidthPct: number;
  popupHeightPct: number;
}

export const DEFAULT_PARKING_BUTTON_LABEL = '주차 등록';
export const DEFAULT_PARKING_IDLE_TIMEOUT_SEC = 60;
export const DEFAULT_PARKING_WIDTH_PCT = 86;
export const DEFAULT_PARKING_HEIGHT_PCT = 72;

export const DEFAULT_PARKING_CONFIG: KioskParkingConfig = {
  enabled: false,
  url: '',
  buttonLabel: DEFAULT_PARKING_BUTTON_LABEL,
  idleTimeoutSec: DEFAULT_PARKING_IDLE_TIMEOUT_SEC,
  popupWidthPct: DEFAULT_PARKING_WIDTH_PCT,
  popupHeightPct: DEFAULT_PARKING_HEIGHT_PCT,
};

export function isSafeParkingHttpUrl(raw?: string | null): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function sanitizeKioskParkingConfig(
  raw: unknown,
  fallback: KioskParkingConfig = DEFAULT_PARKING_CONFIG
): KioskParkingConfig {
  const safeFallback: KioskParkingConfig = {
    enabled: Boolean(fallback?.enabled),
    url: isSafeParkingHttpUrl(fallback?.url) ? String(fallback.url).trim() : '',
    buttonLabel: (String(fallback?.buttonLabel ?? '').trim() || DEFAULT_PARKING_BUTTON_LABEL).slice(0, 20),
    idleTimeoutSec: Number.isFinite(fallback?.idleTimeoutSec)
      ? Math.max(15, Math.min(300, Math.round(fallback.idleTimeoutSec)))
      : DEFAULT_PARKING_IDLE_TIMEOUT_SEC,
    popupWidthPct: Number.isFinite(fallback?.popupWidthPct)
      ? Math.max(50, Math.min(98, Math.round(fallback.popupWidthPct)))
      : DEFAULT_PARKING_WIDTH_PCT,
    popupHeightPct: Number.isFinite(fallback?.popupHeightPct)
      ? Math.max(45, Math.min(92, Math.round(fallback.popupHeightPct)))
      : DEFAULT_PARKING_HEIGHT_PCT,
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return safeFallback;
  }
  const src = raw as Record<string, unknown>;
  const rawUrl = typeof src.url === 'string' ? src.url.trim() : '';
  const cleanUrl = rawUrl === '' ? '' : isSafeParkingHttpUrl(rawUrl) ? rawUrl.slice(0, 500) : safeFallback.url;
  const rawLabel = src.buttonLabel ?? src.button_label;
  const cleanLabel =
    typeof rawLabel === 'string' && rawLabel.trim()
      ? rawLabel.trim().slice(0, 20)
      : safeFallback.buttonLabel;
  const rawIdle = Number(src.idleTimeoutSec ?? src.idle_timeout_sec);
  const cleanIdle = Number.isFinite(rawIdle)
    ? Math.max(15, Math.min(300, Math.round(rawIdle)))
    : safeFallback.idleTimeoutSec;
  const rawW = Number(src.popupWidthPct ?? src.popup_width_pct);
  const cleanW = Number.isFinite(rawW)
    ? Math.max(50, Math.min(98, Math.round(rawW)))
    : safeFallback.popupWidthPct;
  const rawH = Number(src.popupHeightPct ?? src.popup_height_pct);
  const cleanH = Number.isFinite(rawH)
    ? Math.max(45, Math.min(92, Math.round(rawH)))
    : safeFallback.popupHeightPct;

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : safeFallback.enabled,
    url: cleanUrl,
    buttonLabel: cleanLabel,
    idleTimeoutSec: cleanIdle,
    popupWidthPct: cleanW,
    popupHeightPct: cleanH,
  };
}

export function resolveEffectiveParkingConfig(
  deviceParking?: KioskParkingConfig | null,
  serverParking?: unknown
): KioskParkingConfig {
  const serverClean = sanitizeKioskParkingConfig(serverParking, DEFAULT_PARKING_CONFIG);
  if (!deviceParking) {
    return serverClean;
  }
  const devClean = sanitizeKioskParkingConfig(deviceParking, DEFAULT_PARKING_CONFIG);
  if (devClean.enabled || devClean.url) {
    return {
      ...serverClean,
      ...devClean,
      url: devClean.url || serverClean.url,
    };
  }
  return serverClean;
}

export interface KioskSettings {
  deviceId: string;
  deviceName: string;
  terminalId: string;
  vcatPort: string;
  providerType: string;
  apiUrl: string;
  storeCode: string;
  deviceKey: string;
  adminPin: string;
  adminPinDigest?: string;
  hasCustomAdminPin?: boolean;
  isMaintenanceMode: boolean;
  autoPrintReceipt?: boolean;
  /** 기기별 메뉴 On/Off 로컬 오버라이드 (미지정 키는 파트너센터 설정 준수) */
  menuOverrides?: KioskMenuVisibilityMap;
  /** 기기별 회원인증 수단(4종) 활성화 여부 */
  authMethods?: KioskAuthMethodsConfig;
  /** 기기별 회원인증 진입 시 기본 시작 탭 */
  defaultAuthMode?: KioskAuthModeKey;
  /** 중간 빈타석 표시 기준 시간(분): 대기시간 제외 순수 이용 가능 시간 기준 (표준 기본값: 60분) */
  minGapMinutes?: number;
  /** 메인 화면 상단 실시간 타석 현황판 표시 모드: AUTO(타석수 감지 자동 1~2줄 대형화), COMPACT_1ROW(1줄 고정), HIDDEN(메인 화면만 숨김 · 타석 배정 시 항상 표시) */
  topDashboardMode?: KioskTopDashboardMode;
  /** QR 인증 시 개인 전용 정기권(PERIOD/MEMBERSHIP)·포인트·등급할인 노출 차단 여부 (기본값: true = 쿠폰/횟수권 전용) */
  qrCouponOnlyMode?: boolean;
  /** 키오스크 메인 화면에서 안면 미등록 회원의 1회 한정 셀프 안면등록 허용 여부 (기본값: false = OFF) */
  faceSelfEnrollEnabled?: boolean;
  /** 셀프 안면등록 버튼 노출 위치: MAIN_GRID(상단 메인 회원권 구매 좌측, 기본) | BOTTOM_ROW(하단 회원가입 옆) */
  faceSelfEnrollPlacement?: KioskFaceSelfEnrollPlacement;
  /** 각 층 타석 번호 가로(좌↔우) 배열 방향: ASC(1→11 정방향, 기본) | DESC(11→1 역방향, 매장 SSOT 연동) */
  bayNumberOrder?: BayNumberOrder;
  /** 외부 주차할인 웹 팝업 공식 연동 설정 (기본 OFF) */
  parkingConfig?: KioskParkingConfig;
  /** 대기화면(IntroScreen) 동작 모드: BANNER(원본 광고 대기화면, 기본) | SKIP(대기화면 생략·메인 상시) */
  introScreenMode?: KioskIntroScreenMode;
  /** 안면인식 단말기 고객 접근 시 대기화면 자동 해제(Auto-Wake) 여부 (기본 true) */
  faceApproachAutoWake?: boolean;
  /** 결제 영수증(카드 매출전표) 출력 방식: ASK(완료 화면 선택 출력, 기본) | AUTO(자동 출력) | OFF(미출력) */
  receiptPrintMode?: KioskReceiptPrintMode;
  /** 타석·파3 배정표 출력 방식(STANDARD 전용): AUTO(자동 출력, 기본) | ASK(완료 화면 선택 출력) | OFF(미출력). 라카 확인증·숏게임 입장권·REPRINT·MOVE_BAY는 독립 규약 유지 */
  allocationSlipPrintMode?: KioskAllocationSlipPrintMode;
  /** 볼 배급기(BALL_DISPENSER) 모드 입실/일일권 결제 완료 시 내장 한국어 음성 안내 자동 재생 여부 (기본값: true) */
  dispenserVoiceGuideEnabled?: boolean;
  /** 볼 배급기(BALL_DISPENSER) 입실 확인표(4.6~5.0cm 에코) 출력 방식: ALL(회원·일일권 모두 자동, 기본) | DAILY_ONLY(일일권만 자동·회원은 선택 출력) | OFF(미출력) */
  dispenserSlipPrintMode?: KioskDispenserSlipPrintMode;
  /** 키오스크 화면 디자인 테마: CLASSIC(기존 화이트·에메랄드·차콜 기본) | LUXURY_V2(Warm Architectural Luxury v2.2) */
  uiTheme?: KioskUiTheme;
  /** 메인 화면 중단 서브 메뉴 사용자 지정 표시 순서 (canonical menu_id 배열, 빈 배열 시 기본 sort_order 유지) */
  subMenuOrder?: string[];
  /** 이 호기 전용 직원호출 플로팅 버튼 노출 오버라이드: INHERIT(매장 설정 따름, 기본) | FORCE_HIDE(이 호기에서만 숨김) */
  staffCallButtonOverride?: KioskStaffCallButtonOverride;
}

export const DEFAULT_AUTH_METHODS: KioskAuthMethodsConfig = {
  SMART_TAG: true,
  PHONE_KEYPAD: true,
  QR_SCAN: true,
  FACE: true,
};

const VALID_KIOSK_AUTH_MODES: readonly KioskAuthModeKey[] = [
  'SMART_TAG',
  'PHONE_KEYPAD',
  'QR_SCAN',
  'FACE',
];

const VALID_TOP_DASHBOARD_MODES: readonly KioskTopDashboardMode[] = [
  'AUTO',
  'COMPACT_1ROW',
  'HIDDEN',
];

const VALID_INTRO_SCREEN_MODES: readonly KioskIntroScreenMode[] = [
  'BANNER',
  'SKIP',
];

const VALID_RECEIPT_PRINT_MODES: readonly KioskReceiptPrintMode[] = [
  'ASK',
  'AUTO',
  'OFF',
];

const VALID_ALLOCATION_SLIP_PRINT_MODES: readonly KioskAllocationSlipPrintMode[] = [
  'AUTO',
  'ASK',
  'OFF',
];

const VALID_DISPENSER_SLIP_PRINT_MODES: readonly KioskDispenserSlipPrintMode[] = [
  'ALL',
  'DAILY_ONLY',
  'OFF',
];

const VALID_FACE_SELF_ENROLL_PLACEMENTS: readonly KioskFaceSelfEnrollPlacement[] = [
  'TOP_BANNER',
  'MAIN_GRID',
  'BOTTOM_ROW',
];

export function normalizeFaceSelfEnrollPlacement(
  raw: unknown,
  fallback: KioskFaceSelfEnrollPlacement = 'MAIN_GRID'
): KioskFaceSelfEnrollPlacement {
  const safeFallback = VALID_FACE_SELF_ENROLL_PLACEMENTS.includes(fallback)
    ? fallback
    : 'MAIN_GRID';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase() as KioskFaceSelfEnrollPlacement;
  return VALID_FACE_SELF_ENROLL_PLACEMENTS.includes(upper) ? upper : safeFallback;
}

export function normalizeIntroScreenMode(
  raw: unknown,
  fallback: KioskIntroScreenMode = 'BANNER'
): KioskIntroScreenMode {
  const safeFallback = VALID_INTRO_SCREEN_MODES.includes(fallback) ? fallback : 'BANNER';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase() as KioskIntroScreenMode;
  return VALID_INTRO_SCREEN_MODES.includes(upper) ? upper : safeFallback;
}

export function normalizeReceiptPrintMode(
  raw: unknown,
  fallback: KioskReceiptPrintMode = 'ASK'
): KioskReceiptPrintMode {
  const safeFallback = VALID_RECEIPT_PRINT_MODES.includes(fallback) ? fallback : 'ASK';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase() as KioskReceiptPrintMode;
  return VALID_RECEIPT_PRINT_MODES.includes(upper) ? upper : safeFallback;
}

export function normalizeAllocationSlipPrintMode(
  raw: unknown,
  fallback: KioskAllocationSlipPrintMode = 'AUTO'
): KioskAllocationSlipPrintMode {
  const safeFallback = VALID_ALLOCATION_SLIP_PRINT_MODES.includes(fallback) ? fallback : 'AUTO';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase() as KioskAllocationSlipPrintMode;
  return VALID_ALLOCATION_SLIP_PRINT_MODES.includes(upper) ? upper : safeFallback;
}

export function normalizeDispenserSlipPrintMode(
  raw: unknown,
  fallback: KioskDispenserSlipPrintMode = 'ALL'
): KioskDispenserSlipPrintMode {
  const safeFallback = VALID_DISPENSER_SLIP_PRINT_MODES.includes(fallback) ? fallback : 'ALL';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase() as KioskDispenserSlipPrintMode;
  return VALID_DISPENSER_SLIP_PRINT_MODES.includes(upper) ? upper : safeFallback;
}

export function normalizeDefaultAuthMode(
  raw: unknown,
  fallback: KioskAuthModeKey = 'SMART_TAG'
): KioskAuthModeKey {
  const safeFallback = VALID_KIOSK_AUTH_MODES.includes(fallback) ? fallback : 'SMART_TAG';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase() as KioskAuthModeKey;
  return VALID_KIOSK_AUTH_MODES.includes(upper) ? upper : safeFallback;
}

export function normalizeTopDashboardMode(
  raw: unknown,
  fallback: KioskTopDashboardMode = 'AUTO'
): KioskTopDashboardMode {
  const safeFallback = VALID_TOP_DASHBOARD_MODES.includes(fallback) ? fallback : 'AUTO';
  if (typeof raw !== 'string') return safeFallback;
  const upper = raw.trim().toUpperCase() as KioskTopDashboardMode;
  return VALID_TOP_DASHBOARD_MODES.includes(upper) ? upper : safeFallback;
}

export function canonicalizeKioskMenuId(menuId: string): string {
  const upper = String(menuId || '').trim().toUpperCase();
  if (upper === 'ALLOCATION' || upper === 'ALLOCATE_MEMBERSHIP') return 'ALLOCATE_DAILY';
  if (upper === 'BOOK_PAR3' || upper === 'PAR3_ALLOCATION') return 'PAR3';
  if (upper === 'MEMBERSHIP' || upper === 'PRODUCTS') return 'PURCHASE_PRODUCT';
  if (upper === 'EXTEND_LOCKER' || upper === 'LOCKER_EXTEND') return 'LOCKER';
  if (upper === 'CHANGE_BAY') return 'MOVE_BAY';
  if (upper === 'REGISTER' || upper === 'REGISTER_MEMBER') return 'SIGNUP';
  if (upper === 'CHECKIN_RESERVATION') return 'CHECKIN';
  return upper;
}

export function isKioskMenuEnabled(
  menuId: string,
  overrides?: KioskMenuVisibilityMap,
  partnerActive: boolean = true
): boolean {
  if (overrides) {
    const rawKey = String(menuId || '').trim();
    const canonicalKey = canonicalizeKioskMenuId(rawKey);
    if (typeof overrides[rawKey] === 'boolean') {
      return overrides[rawKey];
    }
    if (typeof overrides[canonicalKey] === 'boolean') {
      return overrides[canonicalKey];
    }
    for (const [k, v] of Object.entries(overrides)) {
      if (typeof v === 'boolean' && canonicalizeKioskMenuId(k) === canonicalKey) {
        return v;
      }
    }
  }
  return partnerActive;
}

const FIXED_NON_SUBMENU_IDS = new Set(['ALLOCATE_DAILY', 'CHECKIN', 'SIGNUP']);
const MAX_SUB_MENU_ORDER_ITEMS = 20;

export function sanitizeKioskSubMenuOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 64) continue;
    const canonical = canonicalizeKioskMenuId(trimmed);
    if (!canonical || FIXED_NON_SUBMENU_IDS.has(canonical) || seen.has(canonical)) continue;
    seen.add(canonical);
    result.push(canonical);
    if (result.length >= MAX_SUB_MENU_ORDER_ITEMS) break;
  }
  return result;
}

export function applyKioskSubMenuOrder<T extends { menu_id: string }>(
  menus: ReadonlyArray<T>,
  customOrder?: ReadonlyArray<string>
): T[] {
  const sanitized = sanitizeKioskSubMenuOrder(customOrder);
  if (sanitized.length === 0) {
    return [...menus];
  }
  const rank = new Map<string, number>();
  sanitized.forEach((id, idx) => rank.set(id, idx));
  return menus
    .map((menu, originalIndex) => {
      const canonical = canonicalizeKioskMenuId(menu.menu_id);
      const orderRank = rank.has(canonical) ? (rank.get(canonical) as number) : Number.MAX_SAFE_INTEGER;
      return { menu, originalIndex, orderRank };
    })
    .sort((a, b) => (a.orderRank !== b.orderRank ? a.orderRank - b.orderRank : a.originalIndex - b.originalIndex))
    .map((entry) => entry.menu);
}

export function resolveEnabledAuthModes(
  authMethods?: Partial<KioskAuthMethodsConfig>,
  faceTerminalEnabled: boolean = true
): KioskAuthModeKey[] {
  const merged: KioskAuthMethodsConfig = {
    ...DEFAULT_AUTH_METHODS,
    ...(authMethods || {}),
  };
  const ordered: KioskAuthModeKey[] = ['SMART_TAG', 'PHONE_KEYPAD', 'QR_SCAN', 'FACE'];
  const enabled = ordered.filter((mode) => {
    if (mode === 'FACE') {
      return merged.FACE !== false && faceTerminalEnabled !== false;
    }
    return merged[mode] !== false;
  });
  return enabled.length > 0 ? enabled : ['PHONE_KEYPAD'];
}

export const QR_DISALLOWED_KIOSK_PURPOSES = new Set([
  'EXTEND_LOCKER',
  'LOCKER_EXTEND',
  'LOCKER',
  'PURCHASE_PRODUCT',
  'ALLOCATE_DAILY',
  'SELF_SERVICE_EXTEND',
]);

export function isQrDisallowedForPurpose(purpose?: string | null): boolean {
  if (!purpose) return false;
  return QR_DISALLOWED_KIOSK_PURPOSES.has(String(purpose).trim().toUpperCase());
}

export function resolveEnabledAuthModesForPurpose(
  authMethods?: Partial<KioskAuthMethodsConfig>,
  faceTerminalEnabled: boolean = true,
  purpose?: string | null
): KioskAuthModeKey[] {
  const base = resolveEnabledAuthModes(authMethods, faceTerminalEnabled);
  if (!isQrDisallowedForPurpose(purpose)) {
    return base;
  }
  const withoutQr = base.filter((m) => m !== 'QR_SCAN');
  if (withoutQr.length > 0) {
    return withoutQr;
  }
  return faceTerminalEnabled !== false ? ['SMART_TAG', 'FACE'] : ['SMART_TAG'];
}

export function resolveEffectiveAuthMode(
  requestedMode: KioskAuthModeKey | undefined,
  defaultAuthMode: KioskAuthModeKey | undefined,
  enabledModes: KioskAuthModeKey[],
  forceRequestedMode: boolean = false
): KioskAuthModeKey {
  const safeEnabled: KioskAuthModeKey[] = enabledModes.length > 0 ? enabledModes : ['PHONE_KEYPAD'];
  if (forceRequestedMode && requestedMode && safeEnabled.includes(requestedMode)) {
    return requestedMode;
  }
  if (defaultAuthMode && safeEnabled.includes(defaultAuthMode)) {
    return defaultAuthMode;
  }
  if (requestedMode && safeEnabled.includes(requestedMode)) {
    return requestedMode;
  }
  return safeEnabled[0];
}

export const KIOSK_DEVICE_OPTIONS = [
  { id: 'dev-3', name: '입구 무인 키오스크 1호기', terminalId: '88010003', vcatPort: '9099', providerType: 'KCP_VAN' },
  { id: 'dev-4', name: '2층 무인 키오스크 2호기', terminalId: '88010004', vcatPort: '9099', providerType: 'KCP_VAN' },
  { id: 'dev-5', name: '야외 연습장 키오스크 3호기', terminalId: '88010005', vcatPort: '8089', providerType: 'SMARTRO_VAN' },
  { id: 'custom', name: '⚙️ 직접 입력 (커스텀 설정)', terminalId: '', vcatPort: '9099', providerType: 'KCP_VAN' },
];

export const DEFAULT_KIOSK_SETTINGS: KioskSettings = {
  deviceId: 'dev-3',
  deviceName: '입구 무인 키오스크 1호기',
  terminalId: '88010003',
  vcatPort: '9099',
  providerType: 'KCP_VAN',
  apiUrl: 'http://127.0.0.1:8000',
  storeCode: 'H01-SE-001',
  deviceKey: '',
  adminPin: '',
  isMaintenanceMode: false,
  menuOverrides: {},
  authMethods: { ...DEFAULT_AUTH_METHODS },
  defaultAuthMode: 'SMART_TAG',
  minGapMinutes: 60,
  topDashboardMode: 'AUTO',
  qrCouponOnlyMode: true,
  faceSelfEnrollEnabled: false,
  faceSelfEnrollPlacement: 'MAIN_GRID',
  bayNumberOrder: 'ASC',
  parkingConfig: { ...DEFAULT_PARKING_CONFIG },
  introScreenMode: 'BANNER',
  faceApproachAutoWake: true,
  receiptPrintMode: 'ASK',
  allocationSlipPrintMode: 'AUTO',
  dispenserVoiceGuideEnabled: true,
  dispenserSlipPrintMode: 'ALL',
  uiTheme: 'CLASSIC',
  subMenuOrder: [],
  staffCallButtonOverride: 'INHERIT',
};

const STORAGE_KEY = 'lm-kiosk-settings';

export function getDefaultApiUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    const protocol = window.location.protocol;
    const isHttp = protocol === 'http:' || protocol === 'https:';
    const hostname = window.location.hostname;
    if (isHttp && hostname && hostname !== 'localhost' && hostname !== '127.0.0.1') {
      return `${protocol}//${hostname}:8000`;
    }
  }
  return 'http://127.0.0.1:8000';
}

export function normalizeApiUrl(rawUrl?: string): string {
  const raw = (rawUrl || '').trim();
  let normalizedOriginPath = '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/(\/api)+$/i, '');
        normalizedOriginPath = `${parsed.origin}${cleanPath}`;
      }
    } catch {
      // Why(A2-M01): 'http://', 잘못된 포트('http://host:abc'), 공백 포함 문자열 등
      //              유효하지 않은 URL은 무조건 안전 기본값으로 폴백한다.
      normalizedOriginPath = '';
    }
  }
  if (!normalizedOriginPath) {
    const fallbackRaw = getDefaultApiUrl().trim().replace(/\/+$/, '');
    try {
      const parsedFallback = new URL(fallbackRaw);
      const cleanFallbackPath = parsedFallback.pathname.replace(/\/+$/, '').replace(/(\/api)+$/i, '');
      normalizedOriginPath = `${parsedFallback.origin}${cleanFallbackPath}`;
    } catch {
      normalizedOriginPath = 'http://127.0.0.1:8000';
    }
  }
  return `${normalizedOriginPath}/api`;
}

/**
 * Why(R2-H-04): 설정 UI에 '/api' 접미사를 포함해 입력해도 '/api/api/v1/kiosk/...' 404가 나지 않도록
 *               오리진(+선택적 리버스프록시 경로, '/api'·쿼리·해시 제거)으로 일원화한다.
 */
export function normalizeApiOrigin(rawUrl?: string): string {
  return normalizeApiUrl(rawUrl).replace(/\/api$/i, '');
}

function cloneDefaultKioskSettings(overrides?: Partial<KioskSettings>): KioskSettings {
  return {
    ...DEFAULT_KIOSK_SETTINGS,
    menuOverrides: {},
    authMethods: { ...DEFAULT_AUTH_METHODS },
    subMenuOrder: [],
    ...overrides,
  };
}

export function sanitizeMinGapMinutes(
  raw: unknown,
  fallback = DEFAULT_KIOSK_SETTINGS.minGapMinutes ?? 60
): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback) && fallback >= 10
      ? Math.min(1440, Math.floor(fallback))
      : 60;
  const parsed =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw.trim())
        : Number.NaN;
  if (Number.isFinite(parsed) && parsed >= 10) {
    return Math.min(1440, Math.floor(parsed));
  }
  return safeFallback;
}

export function getKioskSettings(): KioskSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return cloneDefaultKioskSettings();
    }
    const defaultApi = getDefaultApiUrl();
    const raw = localStorage.getItem(STORAGE_KEY);
    const fallbackStoreCd = localStorage.getItem('LM_STORE_CD') || DEFAULT_KIOSK_SETTINGS.storeCode;
    if (!raw) {
      return cloneDefaultKioskSettings({
        apiUrl: defaultApi,
        storeCode: fallbackStoreCd,
      });
    }
    const parsedRaw: unknown = JSON.parse(raw);
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      return cloneDefaultKioskSettings({
        apiUrl: defaultApi,
        storeCode: fallbackStoreCd,
      });
    }
    const parsed = parsedRaw as Partial<KioskSettings> & Record<string, unknown>;
    const parsedApi = String(parsed.apiUrl || defaultApi).trim().replace(/\/+$/, '');
    const isLocalhostTarget = parsedApi.includes('127.0.0.1') || parsedApi.includes('localhost');
    const isRemoteClient = typeof window !== 'undefined' && window.location && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';
    const effectiveApi = isLocalhostTarget && isRemoteClient ? defaultApi : parsedApi;
    const legacyPlainPin = typeof parsed.adminPin === 'string' && /^\d{4}$/.test(parsed.adminPin.trim())
      ? parsed.adminPin.trim()
      : '';
    const resolvedDigest = typeof parsed.adminPinDigest === 'string' && /^[0-9a-f]{64}$/i.test(parsed.adminPinDigest)
      ? parsed.adminPinDigest.toLowerCase()
      : (legacyPlainPin ? computeOwnerPinDigest(legacyPlainPin) : undefined);
    const safeMenuOverrides =
      parsed.menuOverrides && typeof parsed.menuOverrides === 'object' && !Array.isArray(parsed.menuOverrides)
        ? parsed.menuOverrides
        : {};
    const safeAuthMethods =
      parsed.authMethods && typeof parsed.authMethods === 'object' && !Array.isArray(parsed.authMethods)
        ? parsed.authMethods
        : {};
    return {
      ...DEFAULT_KIOSK_SETTINGS,
      ...parsed,
      adminPin: '',
      adminPinDigest: resolvedDigest,
      hasCustomAdminPin:
        typeof parsed.hasCustomAdminPin === 'boolean' ? parsed.hasCustomAdminPin : undefined,
      isMaintenanceMode:
        typeof parsed.isMaintenanceMode === 'boolean' ? parsed.isMaintenanceMode : false,
      storeCode: typeof parsed.storeCode === 'string' && parsed.storeCode ? parsed.storeCode : fallbackStoreCd,
      apiUrl: effectiveApi,
      menuOverrides: safeMenuOverrides,
      authMethods: {
        ...DEFAULT_AUTH_METHODS,
        ...safeAuthMethods,
      },
      defaultAuthMode: normalizeDefaultAuthMode(
        parsed.defaultAuthMode,
        DEFAULT_KIOSK_SETTINGS.defaultAuthMode
      ),
      minGapMinutes: sanitizeMinGapMinutes(parsed.minGapMinutes),
      topDashboardMode: normalizeTopDashboardMode(
        parsed.topDashboardMode,
        DEFAULT_KIOSK_SETTINGS.topDashboardMode
      ),
      qrCouponOnlyMode:
        typeof parsed.qrCouponOnlyMode === 'boolean'
          ? parsed.qrCouponOnlyMode
          : DEFAULT_KIOSK_SETTINGS.qrCouponOnlyMode ?? true,
      faceSelfEnrollEnabled:
        typeof parsed.faceSelfEnrollEnabled === 'boolean'
          ? parsed.faceSelfEnrollEnabled
          : typeof parsed.face_self_enroll_enabled === 'boolean'
            ? parsed.face_self_enroll_enabled
            : DEFAULT_KIOSK_SETTINGS.faceSelfEnrollEnabled ?? false,
      faceSelfEnrollPlacement: normalizeFaceSelfEnrollPlacement(
        parsed.faceSelfEnrollPlacement ?? parsed.face_self_enroll_placement,
        DEFAULT_KIOSK_SETTINGS.faceSelfEnrollPlacement ?? 'MAIN_GRID'
      ),
      bayNumberOrder: normalizeBayNumberOrder(
        parsed.bayNumberOrder,
        DEFAULT_KIOSK_SETTINGS.bayNumberOrder ?? 'ASC'
      ),
      parkingConfig: sanitizeKioskParkingConfig(
        parsed.parkingConfig ?? parsed.parking_config,
        DEFAULT_PARKING_CONFIG
      ),
      introScreenMode: normalizeIntroScreenMode(
        parsed.introScreenMode ?? parsed.intro_screen_mode,
        DEFAULT_KIOSK_SETTINGS.introScreenMode ?? 'BANNER'
      ),
      faceApproachAutoWake:
        typeof parsed.faceApproachAutoWake === 'boolean'
          ? parsed.faceApproachAutoWake
          : typeof parsed.face_approach_auto_wake === 'boolean'
            ? parsed.face_approach_auto_wake
            : DEFAULT_KIOSK_SETTINGS.faceApproachAutoWake ?? true,
      receiptPrintMode: normalizeReceiptPrintMode(
        parsed.receiptPrintMode ?? parsed.receipt_print_mode,
        DEFAULT_KIOSK_SETTINGS.receiptPrintMode ?? 'ASK'
      ),
      allocationSlipPrintMode: normalizeAllocationSlipPrintMode(
        parsed.allocationSlipPrintMode ?? parsed.allocation_slip_print_mode,
        DEFAULT_KIOSK_SETTINGS.allocationSlipPrintMode ?? 'AUTO'
      ),
      dispenserVoiceGuideEnabled:
        typeof parsed.dispenserVoiceGuideEnabled === 'boolean'
          ? parsed.dispenserVoiceGuideEnabled
          : typeof parsed.dispenser_voice_guide_enabled === 'boolean'
            ? parsed.dispenser_voice_guide_enabled
            : DEFAULT_KIOSK_SETTINGS.dispenserVoiceGuideEnabled ?? true,
      dispenserSlipPrintMode: normalizeDispenserSlipPrintMode(
        parsed.dispenserSlipPrintMode ?? parsed.dispenser_slip_print_mode,
        DEFAULT_KIOSK_SETTINGS.dispenserSlipPrintMode ?? 'ALL'
      ),
      uiTheme: normalizeKioskUiTheme(
        parsed.uiTheme ?? parsed.ui_theme,
        DEFAULT_KIOSK_SETTINGS.uiTheme ?? 'CLASSIC'
      ),
      subMenuOrder: sanitizeKioskSubMenuOrder(parsed.subMenuOrder ?? parsed.sub_menu_order),
      staffCallButtonOverride: normalizeStaffCallButtonOverride(
        parsed.staffCallButtonOverride ?? parsed.staff_call_button_override,
        DEFAULT_KIOSK_SETTINGS.staffCallButtonOverride ?? 'INHERIT'
      ),
    };
  } catch {
    return cloneDefaultKioskSettings();
  }
}

export function normalizeVanProviderType(raw?: string): string {
  const upper = String(raw || '').trim().toUpperCase();
  if (!upper) return 'KCP_VAN';
  if (upper === 'KCP' || upper === 'NHN_KCP') return 'KCP_VAN';
  if (upper === 'KOCES') return 'KOCES_VAN';
  if (upper === 'NICE') return 'NICE_VAN';
  if (upper === 'SMARTRO') return 'SMARTRO_VAN';
  return upper.endsWith('_VAN') ? upper : `${upper}_VAN`;
}

export function resolveVanStatusEndpointPath(providerType?: string): string {
  const norm = normalizeVanProviderType(providerType);
  if (norm === 'NICE_VAN') return '/nice/status';
  if (norm === 'SMARTRO_VAN') return '/smartro/status';
  return '/vcat/status';
}

export function resolveDefaultVanPort(providerType?: string): string {
  const norm = normalizeVanProviderType(providerType);
  if (norm === 'NICE_VAN') return '8088';
  if (norm === 'SMARTRO_VAN') return '8089';
  return '9099';
}

/**
 * 비보안 컨텍스트(LAN HTTP `http://192.168.x.x`)에서도 `crypto.subtle` 없이 동기 동작하는 순수 SHA-256 다이제스트
 */
export function sha256Hex(ascii: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const bytes = new TextEncoder().encode(ascii);
  const bitLen = bytes.length * 8;
  const totalBytes = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(totalBytes);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(totalBytes - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalBytes - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const W = new Uint32Array(64);

  for (let offset = 0; offset < totalBytes; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, W[i - 15]) ^ rotr(18, W[i - 15]) ^ (W[i - 15] >>> 3);
      const s1 = rotr(17, W[i - 2]) ^ rotr(19, W[i - 2]) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

// 오프라인 점주/엔지니어 비상 복구용 솔트 다이제스트 (localStorage 및 번들 내 평문 PIN 노출 원천 차단)
const OFFLINE_INITIAL_DEFAULT_PIN_DIGEST = '55e313ea8b2eca6b73031c35ca5750514de6fdb89b1c819e2d382b6f448c56e0';
const OFFLINE_ENGINEER_PIN_SALT = 'GOLFOS_KIOSK_ENG_V1:';
const OFFLINE_ENGINEER_PIN_DIGEST = 'c52376307bee86b7419358cd5dd77834f44b188c02bf493ea680352bf6252cec';

export function computeOwnerPinDigest(pin: string): string {
  return sha256Hex(`GOLFOS_KIOSK_OWN_V1:${String(pin || '').trim()}`);
}

export function verifyOfflineAdminOrEngineerPin(
  inputPin: string,
  localSavedPinOrDigest?: string,
  hasCustomAdminPin?: boolean,
  localOwnerPinDigest?: string
): { valid: boolean; role?: 'OWNER' | 'ENGINEER' } {
  const clean = String(inputPin || '').trim();
  if (!/^\d{4}$/.test(clean)) return { valid: false };

  const inputOwnerDigest = computeOwnerPinDigest(clean);
  let effectiveOwnerDigest = OFFLINE_INITIAL_DEFAULT_PIN_DIGEST;
  if (localOwnerPinDigest && /^[0-9a-f]{64}$/i.test(localOwnerPinDigest)) {
    effectiveOwnerDigest = localOwnerPinDigest.toLowerCase();
  } else if (localSavedPinOrDigest && /^[0-9a-f]{64}$/i.test(localSavedPinOrDigest)) {
    effectiveOwnerDigest = localSavedPinOrDigest.toLowerCase();
  } else if (localSavedPinOrDigest && /^\d{4}$/.test(localSavedPinOrDigest)) {
    effectiveOwnerDigest = computeOwnerPinDigest(localSavedPinOrDigest);
  }

  // 서버에서 이미 커스텀 PIN 설정 사실이 동기화되었는데 로컬 다이제스트가 초기값인 경우 더미 통과 차단
  const allowLocalOwnerMatch = !(
    hasCustomAdminPin === true && effectiveOwnerDigest === OFFLINE_INITIAL_DEFAULT_PIN_DIGEST
  );
  if (allowLocalOwnerMatch && inputOwnerDigest === effectiveOwnerDigest) {
    return { valid: true, role: 'OWNER' };
  }

  if (sha256Hex(`${OFFLINE_ENGINEER_PIN_SALT}${clean}`) === OFFLINE_ENGINEER_PIN_DIGEST) {
    return { valid: true, role: 'ENGINEER' };
  }

  return { valid: false };
}

// 인메모리 관리자 세션 토큰 (절대 localStorage에 영구 기록하지 않음)
let kioskAdminSessionToken: string | null = null;
let pendingOfflineVerifiedPin: string | null = null;
// Why(A2-H05): 설정 저장(PUT push 또는 매장 전환 bootstrap→push) 진행 중
//              백그라운드 hydrate(GET)가 방금 저장한 설정을 구 서버 값으로 덮어쓰는 레이스를 차단한다.
let activeDeviceSettingsPushCount = 0;
let deviceSettingsPushEpoch = 0;

export function setKioskAdminSessionToken(token: string | null, offlinePinFallback?: string | null): void {
  kioskAdminSessionToken = typeof token === 'string' && token.trim() ? token.trim() : null;
  pendingOfflineVerifiedPin =
    typeof offlinePinFallback === 'string' && /^\d{4}$/.test(offlinePinFallback.trim())
      ? offlinePinFallback.trim()
      : null;
}

export function getKioskAdminSessionToken(): string | null {
  return kioskAdminSessionToken;
}

export function clearKioskAdminSession(): void {
  kioskAdminSessionToken = null;
  pendingOfflineVerifiedPin = null;
}

export interface SaveKioskSettingsOptions {
  syncRemote?: boolean;
  /** 새 관리자 PIN 4자리를 명시적으로 변경할 때만 전달 (미전달 시 서버 기존 PIN 보존) */
  newAdminPin?: string;
}

function createSettingsFetchTimeoutSignal(ms = 8000): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
}

export function saveKioskSettings(
  settings: Partial<KioskSettings>,
  options?: SaveKioskSettingsOptions
): KioskSettings {
  const current = getKioskSettings();
  const explicitNewPin =
    options?.newAdminPin && /^\d{4}$/.test(options.newAdminPin.trim())
      ? options.newAdminPin.trim()
      : undefined;
  const incomingPlainPin =
    explicitNewPin ??
    (settings.adminPin && /^\d{4}$/.test(settings.adminPin.trim())
      ? settings.adminPin.trim()
      : undefined);
  const resolvedDigest = incomingPlainPin
    ? computeOwnerPinDigest(incomingPlainPin)
    : (settings.adminPinDigest ?? current.adminPinDigest);
  const normalizedStoreCode =
    settings.storeCode !== undefined
      ? String(settings.storeCode).trim()
      : String(current.storeCode || '').trim();
  const safeIncomingMenuOverrides =
    settings.menuOverrides &&
    typeof settings.menuOverrides === 'object' &&
    !Array.isArray(settings.menuOverrides)
      ? settings.menuOverrides
      : current.menuOverrides &&
          typeof current.menuOverrides === 'object' &&
          !Array.isArray(current.menuOverrides)
        ? current.menuOverrides
        : {};
  const safeIncomingAuthMethods =
    settings.authMethods &&
    typeof settings.authMethods === 'object' &&
    !Array.isArray(settings.authMethods)
      ? settings.authMethods
      : undefined;
  const safeCurrentAuthMethods =
    current.authMethods &&
    typeof current.authMethods === 'object' &&
    !Array.isArray(current.authMethods)
      ? current.authMethods
      : {};
  const safeCurrentApiUrl =
    typeof current.apiUrl === 'string' && current.apiUrl.trim()
      ? current.apiUrl.trim().replace(/\/+$/, '')
      : DEFAULT_KIOSK_SETTINGS.apiUrl;
  const safeIncomingApiUrl =
    typeof settings.apiUrl === 'string' && settings.apiUrl.trim()
      ? settings.apiUrl.trim().replace(/\/+$/, '')
      : safeCurrentApiUrl;
  const next: KioskSettings = {
    ...current,
    ...settings,
    storeCode: normalizedStoreCode,
    providerType: normalizeVanProviderType(settings.providerType ?? current.providerType),
    adminPin: '',
    adminPinDigest: resolvedDigest,
    hasCustomAdminPin:
      incomingPlainPin !== undefined
        ? computeOwnerPinDigest(incomingPlainPin) !== OFFLINE_INITIAL_DEFAULT_PIN_DIGEST
        : (settings.hasCustomAdminPin ?? current.hasCustomAdminPin),
    apiUrl: safeIncomingApiUrl,
    menuOverrides: safeIncomingMenuOverrides,
    authMethods: {
      ...DEFAULT_AUTH_METHODS,
      ...safeCurrentAuthMethods,
      ...(safeIncomingAuthMethods || {}),
    },
    parkingConfig: sanitizeKioskParkingConfig(
      settings.parkingConfig ?? current.parkingConfig,
      current.parkingConfig ?? DEFAULT_PARKING_CONFIG
    ),
    defaultAuthMode: normalizeDefaultAuthMode(
      settings.defaultAuthMode ?? current.defaultAuthMode,
      current.defaultAuthMode ?? DEFAULT_KIOSK_SETTINGS.defaultAuthMode
    ),
    minGapMinutes:
      settings.minGapMinutes !== undefined
        ? sanitizeMinGapMinutes(settings.minGapMinutes, current.minGapMinutes)
        : sanitizeMinGapMinutes(current.minGapMinutes),
    topDashboardMode: normalizeTopDashboardMode(
      settings.topDashboardMode ?? current.topDashboardMode,
      current.topDashboardMode ?? DEFAULT_KIOSK_SETTINGS.topDashboardMode
    ),
    isMaintenanceMode:
      typeof (settings.isMaintenanceMode ?? current.isMaintenanceMode) === 'boolean'
        ? Boolean(settings.isMaintenanceMode ?? current.isMaintenanceMode)
        : false,
    qrCouponOnlyMode:
      typeof (settings.qrCouponOnlyMode ?? current.qrCouponOnlyMode) === 'boolean'
        ? Boolean(settings.qrCouponOnlyMode ?? current.qrCouponOnlyMode)
        : true,
    faceSelfEnrollEnabled:
      typeof (settings.faceSelfEnrollEnabled ?? current.faceSelfEnrollEnabled) === 'boolean'
        ? Boolean(settings.faceSelfEnrollEnabled ?? current.faceSelfEnrollEnabled)
        : false,
    faceSelfEnrollPlacement: normalizeFaceSelfEnrollPlacement(
      settings.faceSelfEnrollPlacement ?? current.faceSelfEnrollPlacement,
      current.faceSelfEnrollPlacement ?? DEFAULT_KIOSK_SETTINGS.faceSelfEnrollPlacement ?? 'MAIN_GRID'
    ),
    bayNumberOrder: normalizeBayNumberOrder(
      settings.bayNumberOrder ?? current.bayNumberOrder,
      current.bayNumberOrder ?? DEFAULT_KIOSK_SETTINGS.bayNumberOrder ?? 'ASC'
    ),
    introScreenMode: normalizeIntroScreenMode(
      settings.introScreenMode ?? current.introScreenMode,
      current.introScreenMode ?? DEFAULT_KIOSK_SETTINGS.introScreenMode ?? 'BANNER'
    ),
    faceApproachAutoWake:
      typeof (settings.faceApproachAutoWake ?? current.faceApproachAutoWake) === 'boolean'
        ? Boolean(settings.faceApproachAutoWake ?? current.faceApproachAutoWake)
        : true,
    receiptPrintMode: normalizeReceiptPrintMode(
      settings.receiptPrintMode ?? current.receiptPrintMode,
      current.receiptPrintMode ?? DEFAULT_KIOSK_SETTINGS.receiptPrintMode ?? 'ASK'
    ),
    allocationSlipPrintMode: normalizeAllocationSlipPrintMode(
      settings.allocationSlipPrintMode ?? current.allocationSlipPrintMode,
      current.allocationSlipPrintMode ?? DEFAULT_KIOSK_SETTINGS.allocationSlipPrintMode ?? 'AUTO'
    ),
    dispenserVoiceGuideEnabled:
      typeof (settings.dispenserVoiceGuideEnabled ?? current.dispenserVoiceGuideEnabled) === 'boolean'
        ? Boolean(settings.dispenserVoiceGuideEnabled ?? current.dispenserVoiceGuideEnabled)
        : true,
    dispenserSlipPrintMode: normalizeDispenserSlipPrintMode(
      settings.dispenserSlipPrintMode ?? current.dispenserSlipPrintMode,
      current.dispenserSlipPrintMode ?? DEFAULT_KIOSK_SETTINGS.dispenserSlipPrintMode ?? 'ALL'
    ),
    uiTheme: normalizeKioskUiTheme(
      settings.uiTheme ?? current.uiTheme,
      current.uiTheme ?? DEFAULT_KIOSK_SETTINGS.uiTheme ?? 'CLASSIC'
    ),
    staffCallButtonOverride: normalizeStaffCallButtonOverride(
      settings.staffCallButtonOverride ?? current.staffCallButtonOverride,
      current.staffCallButtonOverride ?? DEFAULT_KIOSK_SETTINGS.staffCallButtonOverride ?? 'INHERIT'
    ),
  };
  if (typeof localStorage !== 'undefined') {
    try {
      const prevLmStore = (localStorage.getItem('LM_STORE_CD') || '').trim();
      const hadSettingsEntry = localStorage.getItem(STORAGE_KEY) !== null;
      const previousPersistedStore = (prevLmStore || (hadSettingsEntry ? current.storeCode : '')).trim();
      if (previousPersistedStore && next.storeCode && previousPersistedStore !== next.storeCode) {
        for (const cacheKey of [
          'LM_STORE_INFO',
          'LM_BAYS',
          'LM_LOCKERS',
          'LM_PRODUCTS',
          'LM_MEMBERS',
          'LM_PAR3_SLOTS',
          'LM_ZONES',
          'LM_KIOSK_ZONES',
          'LM_HOLD_RESERVATIONS',
          'LM_RESERVATIONS',
          'face_terminal_ip',
        ]) {
          localStorage.removeItem(cacheKey);
        }
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      if (next.storeCode) {
        localStorage.setItem('LM_STORE_CD', next.storeCode);
      }
      if (next.terminalId) {
        localStorage.setItem('LM_KIOSK_TERMINAL_ID', next.terminalId);
      }
    } catch {
      // ignore storage quota or sandbox restrictions
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('kiosk-settings-changed'));
  }

  if (options?.syncRemote) {
    void pushKioskDeviceSettingsToServer(next, explicitNewPin);
  }

  return next;
}

export async function pushKioskDeviceSettingsToServer(
  settings: KioskSettings,
  newAdminPin?: string,
  explicitSessionToken?: string | null,
  explicitOfflinePin?: string | null
): Promise<boolean> {
  // 모달 닫힘(clearKioskAdminSession)보다 먼저 동기적으로 세션 토큰·오프라인 PIN 스냅샷 캡처
  let sessionToken = explicitSessionToken || kioskAdminSessionToken;
  const capturedOfflinePin = explicitOfflinePin ?? pendingOfflineVerifiedPin;
  if (typeof window === 'undefined') return false;
  activeDeviceSettingsPushCount += 1;
  deviceSettingsPushEpoch += 1;
  try {
    const baseUrl = normalizeApiOrigin(settings.apiUrl || getDefaultApiUrl());
    const storeCd = (settings.storeCode || localStorage.getItem('LM_STORE_CD') || '').trim();
    if (!storeCd) return false;

    // 오프라인(잘못된 apiUrl) 상태에서 PIN 인증 후 새 apiUrl로 수정 저장하는 현장 시나리오 자동 토큰 교환
    if (!sessionToken && capturedOfflinePin) {
      try {
        const verifyRes = await fetch(`${baseUrl}/api/v1/kiosk/verify-admin-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            store_cd: storeCd,
            device_id: settings.deviceId,
            pin: capturedOfflinePin,
          }),
          signal: AbortSignal.timeout(2500),
        });
        if (verifyRes.ok) {
          const verifyData = await verifyRes.json();
          if (verifyData?.valid && verifyData?.pin_session_token) {
            sessionToken = String(verifyData.pin_session_token);
            if (pendingOfflineVerifiedPin === capturedOfflinePin && pendingOfflineVerifiedPin !== null) {
              kioskAdminSessionToken = sessionToken;
              pendingOfflineVerifiedPin = null;
            }
          }
        }
      } catch {
        // 무시 후 deviceKey 등 폴백 헤더 시도
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (sessionToken) {
      headers['X-Kiosk-Admin-Token'] = sessionToken;
    }
    if (settings.deviceKey) {
      headers['X-Device-Key'] = settings.deviceKey;
    }

    const safeMenuOverrides =
      settings.menuOverrides &&
      typeof settings.menuOverrides === 'object' &&
      !Array.isArray(settings.menuOverrides)
        ? settings.menuOverrides
        : {};
    const safeAuthMethods =
      settings.authMethods &&
      typeof settings.authMethods === 'object' &&
      !Array.isArray(settings.authMethods)
        ? { ...DEFAULT_AUTH_METHODS, ...settings.authMethods }
        : { ...DEFAULT_AUTH_METHODS };
    const payloadBody: Record<string, unknown> = {
      store_cd: storeCd,
      device_id: settings.deviceId,
      device_name: settings.deviceName,
      terminal_id: settings.terminalId,
      vcat_port: settings.vcatPort,
      provider_type: normalizeVanProviderType(settings.providerType),
      is_maintenance_mode: settings.isMaintenanceMode,
      menu_overrides: safeMenuOverrides,
      auth_methods: safeAuthMethods,
      default_auth_mode: settings.defaultAuthMode || 'SMART_TAG',
      min_gap_minutes: settings.minGapMinutes ?? 60,
      top_dashboard_mode: settings.topDashboardMode || 'AUTO',
      qr_coupon_only_mode: settings.qrCouponOnlyMode !== false,
      face_self_enroll_enabled: settings.faceSelfEnrollEnabled === true,
      face_self_enroll_placement: normalizeFaceSelfEnrollPlacement(
        settings.faceSelfEnrollPlacement,
        'MAIN_GRID'
      ),
      intro_screen_mode: normalizeIntroScreenMode(settings.introScreenMode, 'BANNER'),
      face_approach_auto_wake: settings.faceApproachAutoWake !== false,
      receipt_print_mode: normalizeReceiptPrintMode(settings.receiptPrintMode, 'ASK'),
      allocation_slip_print_mode: normalizeAllocationSlipPrintMode(settings.allocationSlipPrintMode, 'AUTO'),
      dispenser_voice_guide_enabled: settings.dispenserVoiceGuideEnabled !== false,
      dispenser_slip_print_mode: normalizeDispenserSlipPrintMode(settings.dispenserSlipPrintMode, 'ALL'),
      ui_theme: normalizeKioskUiTheme(settings.uiTheme, 'CLASSIC'),
      sub_menu_order: sanitizeKioskSubMenuOrder(settings.subMenuOrder),
      staff_call_button_override: normalizeStaffCallButtonOverride(
        settings.staffCallButtonOverride,
        'INHERIT'
      ),
      parking_config: sanitizeKioskParkingConfig(settings.parkingConfig, DEFAULT_PARKING_CONFIG),
    };
    if (newAdminPin && /^\d{4}$/.test(newAdminPin)) {
      payloadBody.admin_pin = newAdminPin;
    }

    const putSignal = createSettingsFetchTimeoutSignal(8000);
    const res = await fetch(`${baseUrl}/api/v1/kiosk/device-settings`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(payloadBody),
      ...(putSignal ? { signal: putSignal } : {}),
    });
    return res.ok;
  } catch (err) {
    console.warn('[kioskSettings] Failed to push device settings to server:', err);
    return false;
  } finally {
    activeDeviceSettingsPushCount = Math.max(0, activeDeviceSettingsPushCount - 1);
  }
}

export async function hydrateKioskDeviceSettingsFromServer(): Promise<KioskSettings | null> {
  if (typeof window === 'undefined') return null;
  if (activeDeviceSettingsPushCount > 0) return null;
  const startPushEpoch = deviceSettingsPushEpoch;
  try {
    const current = getKioskSettings();
    const baseUrl = normalizeApiOrigin(
      window.location.port === '8000'
        ? window.location.origin
        : current.apiUrl || getDefaultApiUrl()
    );
    const storeCd = (localStorage.getItem('LM_STORE_CD') || current.storeCode || '').trim();
    if (!storeCd) return null;

    const reqHeaders: Record<string, string> = { 'x-store-cd': storeCd };
    const cleanDevKey = (current.deviceKey || '').trim();
    if (cleanDevKey) {
      reqHeaders['X-Device-Key'] = cleanDevKey;
    }
    const getSignal = createSettingsFetchTimeoutSignal(8000);
    const res = await fetch(
      `${baseUrl}/api/v1/kiosk/device-settings?store_cd=${encodeURIComponent(storeCd)}&device_id=${encodeURIComponent(current.deviceId || '')}`,
      { headers: reqHeaders, ...(getSignal ? { signal: getSignal } : {}) }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (activeDeviceSettingsPushCount > 0 || deviceSettingsPushEpoch !== startPushEpoch) {
      return null;
    }
    const latestSettings = getKioskSettings();
    let latestStoredStoreCd = '';
    try {
      latestStoredStoreCd = localStorage.getItem('LM_STORE_CD') || '';
    } catch {
      latestStoredStoreCd = '';
    }
    const latestStoreCd = (latestStoredStoreCd || latestSettings.storeCode || '').trim();
    const latestBaseUrl = normalizeApiOrigin(
      window.location.port === '8000'
        ? window.location.origin
        : latestSettings.apiUrl || getDefaultApiUrl()
    );
    if (
      (latestStoreCd && latestStoreCd !== storeCd) ||
      latestBaseUrl !== baseUrl ||
      (latestSettings.deviceId || '') !== (current.deviceId || '')
    ) {
      return null;
    }
    if (!data?.has_saved_settings || !data?.settings || typeof data.settings !== 'object') {
      return null;
    }
    const srv = data.settings;
    const patch: Partial<KioskSettings> = {};
    if (srv.deviceId) patch.deviceId = srv.deviceId;
    if (srv.deviceName) patch.deviceName = srv.deviceName;
    if (srv.terminalId) patch.terminalId = srv.terminalId;
    if (srv.vcatPort) patch.vcatPort = String(srv.vcatPort);
    if (srv.providerType) patch.providerType = normalizeVanProviderType(srv.providerType);
    if (typeof srv.hasCustomAdminPin === 'boolean') {
      patch.hasCustomAdminPin = srv.hasCustomAdminPin;
    }
    if (srv.adminPin && /^\d{4}$/.test(String(srv.adminPin))) {
      patch.adminPin = String(srv.adminPin);
    }
    if (typeof srv.isMaintenanceMode === 'boolean') patch.isMaintenanceMode = srv.isMaintenanceMode;
    if (srv.menuOverrides && typeof srv.menuOverrides === 'object' && !Array.isArray(srv.menuOverrides)) {
      patch.menuOverrides = srv.menuOverrides;
    }
    if (srv.authMethods && typeof srv.authMethods === 'object' && !Array.isArray(srv.authMethods)) {
      patch.authMethods = {
        ...DEFAULT_AUTH_METHODS,
        ...srv.authMethods,
      };
    }
    if (srv.defaultAuthMode) {
      patch.defaultAuthMode = normalizeDefaultAuthMode(srv.defaultAuthMode, current.defaultAuthMode);
    }
    if (srv.minGapMinutes !== undefined && srv.minGapMinutes !== null) {
      patch.minGapMinutes = sanitizeMinGapMinutes(srv.minGapMinutes, current.minGapMinutes);
    }
    if (srv.topDashboardMode) {
      patch.topDashboardMode = normalizeTopDashboardMode(srv.topDashboardMode, current.topDashboardMode);
    }
    if (typeof srv.qrCouponOnlyMode === 'boolean') {
      patch.qrCouponOnlyMode = srv.qrCouponOnlyMode;
    } else if (typeof srv.qr_coupon_only_mode === 'boolean') {
      patch.qrCouponOnlyMode = srv.qr_coupon_only_mode;
    }
    if (typeof srv.faceSelfEnrollEnabled === 'boolean') {
      patch.faceSelfEnrollEnabled = srv.faceSelfEnrollEnabled;
    } else if (typeof srv.face_self_enroll_enabled === 'boolean') {
      patch.faceSelfEnrollEnabled = srv.face_self_enroll_enabled;
    }
    const rawFacePlacement = srv.faceSelfEnrollPlacement ?? srv.face_self_enroll_placement;
    if (typeof rawFacePlacement === 'string' && rawFacePlacement.trim()) {
      patch.faceSelfEnrollPlacement = normalizeFaceSelfEnrollPlacement(
        rawFacePlacement,
        current.faceSelfEnrollPlacement ?? 'MAIN_GRID'
      );
    }
    const rawBayOrder = srv.bayNumberOrder ?? srv.bay_number_order;
    if (typeof rawBayOrder === 'string' && rawBayOrder.trim()) {
      patch.bayNumberOrder = normalizeBayNumberOrder(rawBayOrder, current.bayNumberOrder);
    }
    const rawParking = srv.parkingConfig ?? srv.parking_config;
    if (rawParking && typeof rawParking === 'object' && !Array.isArray(rawParking)) {
      patch.parkingConfig = sanitizeKioskParkingConfig(rawParking, current.parkingConfig ?? DEFAULT_PARKING_CONFIG);
    }
    const rawIntroMode = srv.introScreenMode ?? srv.intro_screen_mode;
    if (typeof rawIntroMode === 'string' && rawIntroMode.trim()) {
      const upperIntro = rawIntroMode.trim().toUpperCase();
      // Why: 구형 DB에 폐기된 QUICK_ACTIONS 값이 잔존하는 경우 로컬 SKIP 유지 대신 표준 BANNER로 안전 정규화한다.
      patch.introScreenMode =
        upperIntro === 'QUICK_ACTIONS'
          ? 'BANNER'
          : normalizeIntroScreenMode(rawIntroMode, current.introScreenMode);
    }
    if (typeof srv.faceApproachAutoWake === 'boolean') {
      patch.faceApproachAutoWake = srv.faceApproachAutoWake;
    } else if (typeof srv.face_approach_auto_wake === 'boolean') {
      patch.faceApproachAutoWake = srv.face_approach_auto_wake;
    }
    const rawReceiptMode = srv.receiptPrintMode ?? srv.receipt_print_mode;
    if (typeof rawReceiptMode === 'string' && rawReceiptMode.trim()) {
      patch.receiptPrintMode = normalizeReceiptPrintMode(rawReceiptMode, current.receiptPrintMode);
    }
    const rawAllocationSlipMode = srv.allocationSlipPrintMode ?? srv.allocation_slip_print_mode;
    if (typeof rawAllocationSlipMode === 'string' && rawAllocationSlipMode.trim()) {
      patch.allocationSlipPrintMode = normalizeAllocationSlipPrintMode(
        rawAllocationSlipMode,
        current.allocationSlipPrintMode
      );
    }
    if (typeof srv.dispenserVoiceGuideEnabled === 'boolean') {
      patch.dispenserVoiceGuideEnabled = srv.dispenserVoiceGuideEnabled;
    } else if (typeof srv.dispenser_voice_guide_enabled === 'boolean') {
      patch.dispenserVoiceGuideEnabled = srv.dispenser_voice_guide_enabled;
    }
    const rawDispenserSlipMode = srv.dispenserSlipPrintMode ?? srv.dispenser_slip_print_mode;
    if (typeof rawDispenserSlipMode === 'string' && rawDispenserSlipMode.trim()) {
      patch.dispenserSlipPrintMode = normalizeDispenserSlipPrintMode(
        rawDispenserSlipMode,
        current.dispenserSlipPrintMode
      );
    }
    const rawUiTheme = srv.uiTheme ?? srv.ui_theme;
    if (typeof rawUiTheme === 'string' && rawUiTheme.trim()) {
      patch.uiTheme = normalizeKioskUiTheme(rawUiTheme, current.uiTheme ?? 'CLASSIC');
    }
    const rawSubMenuOrder = srv.subMenuOrder ?? srv.sub_menu_order;
    if (Array.isArray(rawSubMenuOrder)) {
      patch.subMenuOrder = sanitizeKioskSubMenuOrder(rawSubMenuOrder);
    }
    const rawStaffCallOverride = srv.staffCallButtonOverride ?? srv.staff_call_button_override;
    if (typeof rawStaffCallOverride === 'string' && rawStaffCallOverride.trim()) {
      patch.staffCallButtonOverride = normalizeStaffCallButtonOverride(
        rawStaffCallOverride,
        current.staffCallButtonOverride ?? 'INHERIT'
      );
    }

    // 실제 변경된 필드가 없을 때는 saveKioskSettings(및 kiosk-settings-changed 이벤트) 발화를 생략해 10초 폴링 리렌더 폭주 방지
    const hasMeaningfulDiff = (Object.keys(patch) as Array<keyof KioskSettings>).some((key) => {
      if (key === 'adminPin') {
        return Boolean(patch.adminPin) && computeOwnerPinDigest(String(patch.adminPin)) !== latestSettings.adminPinDigest;
      }
      return JSON.stringify(patch[key]) !== JSON.stringify(latestSettings[key]);
    });
    if (!hasMeaningfulDiff) {
      return latestSettings;
    }

    return saveKioskSettings(patch, { syncRemote: false });
  } catch {
    return null;
  }
}

let bootstrapPromise: Promise<KioskSettings | null> | null = null;

export interface BootstrapKioskOptions {
  /** 기존 설정 유무와 무관하게 서버 최신 부트스트랩 강제 실행 */
  force?: boolean;
  /** 관리자/엔지니어 PIN 인증 세션 토큰(X-Kiosk-Admin-Token) 또는 오프라인 검증 PIN 보유 시 2-Tier 사설 LAN에서도 실행 허용 */
  allowAuthenticatedLan?: boolean;
  /** 설정창에서 입력 중인 새 API 서버 주소를 우선 지정하여 부트스트랩 수행 */
  apiUrlOverride?: string;
  /** 명시적 대상 매장코드 우선 지정 (401 자가치유 / 매장 전환 시 타 매장 폴백 차단) */
  storeCodeOverride?: string;
  /** Why(R2-M-03): 설정 저장 직후 강제 부트스트랩 시 사용자가 입력한 VAN TID/포트/벤더·기기명 보존 */
  preserveUserHardwareFields?: boolean;
  /** Why(A2-H03/H04): 모달 종료 600ms 타이머 이후에도 안전하게 순차 push에 전달할 스냅샷 토큰·오프라인 PIN */
  capturedSessionToken?: string | null;
  capturedOfflinePin?: string | null;
  onSessionTokenAcquired?: (token: string) => void;
}

export async function bootstrapLocalKioskSettings(
  options?: BootstrapKioskOptions
): Promise<KioskSettings | null> {
  if (typeof window === 'undefined') return null;
  const host = window.location?.hostname || '';
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  let sessionToken = options?.capturedSessionToken || getKioskAdminSessionToken();
  const capturedOfflinePin = options?.capturedOfflinePin ?? pendingOfflineVerifiedPin;
  const canAttemptLanBootstrap = Boolean(
    options?.allowAuthenticatedLan && (sessionToken || capturedOfflinePin)
  );

  if (!isLoopback && !canAttemptLanBootstrap) return null;

  const current = getKioskSettings();
  const devUrlStoreCd =
    import.meta.env.DEV && isLoopback
      ? (new URLSearchParams(window.location.search).get('store_cd') || '').trim()
      : '';
  const hasExplicitSettings = Boolean(localStorage.getItem(STORAGE_KEY) && current.deviceKey);
  if (hasExplicitSettings && !options?.force && (!devUrlStoreCd || devUrlStoreCd === current.storeCode)) {
    return current;
  }

  if (bootstrapPromise && !options?.force && !devUrlStoreCd) {
    return bootstrapPromise;
  }

  let activePromise: Promise<KioskSettings | null> | null = null;
  activePromise = (async () => {
    try {
      const explicitOverride = (options?.apiUrlOverride || '').trim();
      const baseUrl = normalizeApiOrigin(
        explicitOverride
          ? explicitOverride
          : window.location?.port === '8000'
            ? window.location.origin
            : current.apiUrl || getDefaultApiUrl()
      );
      const explicitStoreOverride = (options?.storeCodeOverride || '').trim();
      const targetPreferredStore = explicitStoreOverride || devUrlStoreCd;
      if (targetPreferredStore) {
        localStorage.removeItem('LM_STORE_INFO');
        localStorage.setItem('LM_STORE_CD', targetPreferredStore);
      }
      const existingStoreCd = targetPreferredStore || localStorage.getItem('LM_STORE_CD') || current.storeCode || '';
      // 강제 부트스트랩(2-Tier 초기 셋업 등) 시 기본 데모 코드('H01-SE-001')는 서버 자동 매장 탐색을 막지 않도록 제외
      const effectiveQueryStoreCd =
        !targetPreferredStore && options?.force && existingStoreCd === DEFAULT_KIOSK_SETTINGS.storeCode
          ? ''
          : existingStoreCd;
      const query = effectiveQueryStoreCd ? `?store_cd=${encodeURIComponent(effectiveQueryStoreCd)}` : '';

      // 초기 잘못된 apiUrl로 인해 오프라인 폴백으로 PIN 인증한 직후 새 2-Tier 서버 주소로 부트스트랩할 때 세션 토큰 자동 교환
      if (!sessionToken && capturedOfflinePin && options?.allowAuthenticatedLan) {
        try {
          const verifyRes = await fetch(`${baseUrl}/api/v1/kiosk/verify-admin-pin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              store_cd: effectiveQueryStoreCd || DEFAULT_KIOSK_SETTINGS.storeCode,
              device_id: current.deviceId,
              pin: capturedOfflinePin,
            }),
            signal: AbortSignal.timeout(2500),
          });
          if (verifyRes.ok) {
            const verifyData = await verifyRes.json();
            if (verifyData?.valid && verifyData?.pin_session_token) {
              sessionToken = String(verifyData.pin_session_token);
              options?.onSessionTokenAcquired?.(sessionToken);
              // Why(A2-H04): 모달 종료(clearKioskAdminSession)로 pendingOfflineVerifiedPin이 이미 null이 된 뒤
              //              지연 응답이 도착해도 전역 kioskAdminSessionToken을 부활시키지 않는다.
              if (pendingOfflineVerifiedPin === capturedOfflinePin && pendingOfflineVerifiedPin !== null) {
                kioskAdminSessionToken = sessionToken;
                pendingOfflineVerifiedPin = null;
              }
            }
          }
        } catch {
          // 무시 후 루프백인 경우 무인증 부트스트랩 시도
        }
      }

      if (!isLoopback && !(options?.allowAuthenticatedLan && sessionToken)) {
        return null;
      }

      const headers: Record<string, string> = {};
      if (sessionToken) {
        headers['X-Kiosk-Admin-Token'] = sessionToken;
      }

      const bootstrapSignal = createSettingsFetchTimeoutSignal(8000);
      const res = await fetch(`${baseUrl}/api/v1/kiosk/local-bootstrap${query}`, {
        headers,
        ...(bootstrapSignal ? { signal: bootstrapSignal } : {}),
      });
      if (!res.ok) return null;

      const data = await res.json();
      if (!data?.store_cd) return null;

      const latestLocal = getKioskSettings();
      const preserveHw = options?.preserveUserHardwareFields === true;
      return saveKioskSettings(
        {
          apiUrl: baseUrl,
          storeCode: data.store_cd || effectiveQueryStoreCd || current.storeCode,
          deviceKey: data.device_key || current.deviceKey,
          deviceId: preserveHw && latestLocal.deviceId ? latestLocal.deviceId : data.device_id || current.deviceId,
          deviceName: preserveHw && latestLocal.deviceName ? latestLocal.deviceName : data.device_name || current.deviceName,
          terminalId: preserveHw && latestLocal.terminalId ? latestLocal.terminalId : data.terminal_id || current.terminalId,
          vcatPort: preserveHw && latestLocal.vcatPort ? latestLocal.vcatPort : data.vcat_port || current.vcatPort,
          providerType: preserveHw && latestLocal.providerType ? latestLocal.providerType : data.provider_type || current.providerType,
          ...(typeof (data.bay_number_order ?? data.bayNumberOrder) === 'string'
            ? {
                bayNumberOrder: normalizeBayNumberOrder(
                  data.bay_number_order ?? data.bayNumberOrder,
                  current.bayNumberOrder
                ),
              }
            : {}),
        },
        { syncRemote: false }
      );
    } catch {
      return null;
    } finally {
      if (bootstrapPromise === activePromise) {
        bootstrapPromise = null;
      }
    }
  })();

  bootstrapPromise = activePromise;
  return activePromise;
}

/**
 * Why(A2-H03/H04/H05/R2-M03): 매장코드 전환 저장 시
 * 1) 모달 600ms 닫힘(clearKioskAdminSession) 전에 토큰·오프라인 PIN을 동기 캡처하고,
 * 2) 전체 bootstrap→push 구간 동안 activeDeviceSettingsPushCount를 점유해 KioskApp hydrate 롤백을 차단하며,
 * 3) 사용자가 입력한 VAN TID/포트/벤더를 보존한 채 새 deviceKey를 확보한 뒤 서버로 순차 push한다.
 */
export function runStoreSwitchBootstrapAndPush(params: {
  updated: Partial<KioskSettings>;
  apiUrlOverride: string;
  storeCodeOverride: string;
  newAdminPin?: string;
  applyLocalSettings: () => void;
}): Promise<boolean> {
  const capturedToken = kioskAdminSessionToken;
  const capturedOfflinePin = pendingOfflineVerifiedPin;
  activeDeviceSettingsPushCount += 1;
  deviceSettingsPushEpoch += 1;
  try {
    params.applyLocalSettings();
  } catch (applyErr) {
    activeDeviceSettingsPushCount = Math.max(0, activeDeviceSettingsPushCount - 1);
    console.warn('[kioskSettings] applyLocalSettings threw during store switch:', applyErr);
    return Promise.resolve(false);
  }

  return (async () => {
    try {
      let acquiredToken: string | null = capturedToken;
      const booted = await bootstrapLocalKioskSettings({
        force: true,
        allowAuthenticatedLan: true,
        apiUrlOverride: params.apiUrlOverride,
        storeCodeOverride: params.storeCodeOverride,
        preserveUserHardwareFields: true,
        capturedSessionToken: capturedToken,
        capturedOfflinePin,
        onSessionTokenAcquired: (tok) => {
          acquiredToken = tok;
        },
      });
      const mergedSettings: KioskSettings = {
        ...getKioskSettings(),
        ...params.updated,
        deviceKey: booted?.deviceKey || params.updated.deviceKey || '',
      };
      return await pushKioskDeviceSettingsToServer(
        mergedSettings,
        params.newAdminPin,
        acquiredToken || capturedToken,
        capturedOfflinePin
      );
    } catch (err) {
      console.warn('[kioskSettings] Sequential store switch sync failed:', err);
      return false;
    } finally {
      activeDeviceSettingsPushCount = Math.max(0, activeDeviceSettingsPushCount - 1);
    }
  })();
}

export function useKioskSettings() {
  const [settings, setSettings] = useState<KioskSettings>(() => getKioskSettings());

  useEffect(() => {
    const handleUpdate = () => {
      setSettings(getKioskSettings());
    };
    window.addEventListener('kiosk-settings-changed', handleUpdate);
    handleUpdate();
    const isDemoHost =
      import.meta.env.VITE_DEMO_MODE === 'true' ||
      window.location.search.includes('demo=true') ||
      window.location.search.includes('demo=1') ||
      window.location.pathname.includes('/demo/') ||
      window.location.hostname.endsWith('segnet.co.kr') ||
      window.location.hostname.endsWith('golfos.co.kr');
    if (!isDemoHost) {
      void bootstrapLocalKioskSettings();
    }
    return () => window.removeEventListener('kiosk-settings-changed', handleUpdate);
  }, []);

  const updateSettings = (newSettings: Partial<KioskSettings>, options?: SaveKioskSettingsOptions) => {
    const updated = saveKioskSettings(newSettings, options);
    setSettings(updated);
  };

  return { settings, updateSettings };
}
