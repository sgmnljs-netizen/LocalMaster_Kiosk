/**
 * [키오스크 다중 VAN 어댑터 추상 베이스 클래스]
 */

import type {
  IVanTerminalAdapter,
  VanConfig,
  VanProviderType,
  VanPaymentState,
  VanErrorCode,
  CardPaymentRequestParams,
  CardApprovalResult,
  CardCancelRequestParams,
  CardCancelResult,
  CashReceiptRequestParams,
  CashReceiptCancelParams,
  CashReceiptResult,
  TerminalHealthResult,
} from '../van_types';

import { TimeMaster } from '../../../utils/timeMaster';

export const KIOSK_VAN_APPROVAL_TIMEOUT_SEC = 60;
export const KIOSK_VAN_CANCEL_TIMEOUT_MS = 50000;
export const KIOSK_VAN_RECOVERY_TIMEOUT_MS = 2500;

const PLACEHOLDER_TERMINAL_IDS = new Set([
  '88010001',
  '88010002',
  '88010003',
  '88010004',
  '88010005',
  'TEST_TID',
  'POS-01',
  'KIOSK-01',
  'DEFAULT',
  'MAIN',
]);

/**
 * Why(W3-Review): vcat_bridge.py(resolve_effective_vcat_tid)가 키오스크 기본 플레이스홀더 TID('88010003' 등)를
 * 실매장 DEFAULT_TID로 치환해 원장에 기록하므로, 복구 응답 2차 대조 시 플레이스홀더 불일치로 정상 복구를 오거절하지 않도록 판별한다.
 */
export function isAlreadyCancelledVanMessage(msg?: string | null): boolean {
  const clean = String(msg || '').trim();
  if (!clean) return false;
  return /기취소|이미\s*취소|취소\s*완료|중복\s*취소|already\s*cancel/i.test(clean);
}

/**
 * Why(M-16): KCP/NICE/SMARTRO 취소 원장(/last-cancel) 복구 응답이 현재 망취소 대상 원거래와
 * 일치하는지 클라이언트에서 Fail-Closed 2차 대조하는 공용 검증기.
 */
export function isMatchingRecoveredCancelRecord(
  recData: Record<string, unknown> | null | undefined,
  expected: { orgAuthCode: string; amount: number; terminalId?: string }
): boolean {
  if (!recData || typeof recData !== 'object') return false;
  const okCode =
    recData.res_cd === '0000' ||
    recData.RES_CD === '0000' ||
    recData.response_code === '0000' ||
    recData.RESPONSE_CODE === '0000' ||
    recData.reply_code === '0000';
  if (!okCode) return false;

  const recCmdRaw = recData.cmd ?? recData.CMD ?? recData.service ?? recData.SERVICE;
  const recCmd = recCmdRaw !== undefined && recCmdRaw !== null ? String(recCmdRaw).trim().toUpperCase() : '';
  if (
    recCmd === 'APPROVE' ||
    recCmd === 'CREDIT_APPROVE' ||
    recCmd === 'CREDIT_APPROVAL' ||
    recCmd === 'CASH_APPROVE' ||
    recCmd === 'CASH_APPROVAL' ||
    recCmd === 'CASH_CANCEL'
  ) {
    return false;
  }

  const recTranRaw = recData.tran_type ?? recData.TRAN_TYPE;
  const recTran = recTranRaw !== undefined && recTranRaw !== null ? String(recTranRaw).trim().toUpperCase() : '';
  if (
    recTran === 'D1' ||
    recTran === 'D3' ||
    recTran === 'D4' ||
    recTran === 'D5' ||
    recTran === 'D6' ||
    recTran === 'CREDIT_APPROVE' ||
    recTran === 'CASH_APPROVE' ||
    recTran === 'CASH_CANCEL'
  ) {
    return false;
  }

  const recOrgAuthRaw = recData.org_auth_no ?? recData.ORG_AUTH_NO;
  const recOrgAuth = recOrgAuthRaw !== undefined && recOrgAuthRaw !== null ? String(recOrgAuthRaw).trim() : '';
  const recAuthRaw = recData.auth_no ?? recData.auth_code ?? recData.AUTH_NO ?? recData.approval_no;
  const recAuth = recAuthRaw !== undefined && recAuthRaw !== null ? String(recAuthRaw).trim() : '';
  // Why(P1-4): 서드파티 브릿지가 /last-cancel에서 cmd/tran_type/org_auth_no 없는 원승인 레코드를 오반환하는 Fail-Open을 차단하기 위해
  // 명시적 취소 마커(org_auth_no 또는 취소 cmd/tran_type) 중 최소 1개 이상이 존재할 때만 취소 완료 원장으로 인정한다.
  const hasExplicitCancelMarker =
    Boolean(recOrgAuth) ||
    recCmd === 'D2' ||
    recCmd === 'CANCEL' ||
    recCmd === 'CREDIT_CANCEL' ||
    recTran === 'D2' ||
    recTran === 'CANCEL' ||
    recTran === 'CREDIT_CANCEL';
  if (!hasExplicitCancelMarker) {
    return false;
  }
  if (recOrgAuth) {
    if (recOrgAuth !== expected.orgAuthCode) {
      return false;
    }
  } else if (!recAuth || recAuth !== expected.orgAuthCode) {
    return false;
  }

  const recAmtRaw = recData.amount ?? recData.AMOUNT ?? recData.total_amount ?? recData.TOTAL_AMOUNT;
  const recAmtCleaned =
    recAmtRaw !== undefined && recAmtRaw !== null ? String(recAmtRaw).replace(/,/g, '').trim() : '';
  if (recAmtCleaned !== '' && expected.amount > 0) {
    const parsedAmt = Number(recAmtCleaned);
    if (!Number.isFinite(parsedAmt) || Math.round(parsedAmt) !== Math.round(expected.amount)) {
      return false;
    }
  }

  const expectedTid = String(expected.terminalId || '').trim();
  const recTidRaw = recData.terminal_id ?? recData.TERMINAL_ID ?? recData.cat_id ?? recData.CAT_ID;
  const recTid = recTidRaw !== undefined && recTidRaw !== null ? String(recTidRaw).trim() : '';
  if (
    expectedTid &&
    recTid &&
    !isPlaceholderTerminalId(expectedTid) &&
    !isPlaceholderTerminalId(recTid) &&
    recTid !== expectedTid
  ) {
    return false;
  }

  return true;
}

export function isPlaceholderTerminalId(tid?: string | null): boolean {
  const clean = String(tid || '').trim().toUpperCase();
  return !clean || PLACEHOLDER_TERMINAL_IDS.has(clean);
}

/**
 * Why(W3-Review): 비표준 VCAT 데몬이 현금영수증 응답 card_no/CARD_NO에 평문 휴대폰·사업자번호를
 * 반환하더라도 원문 PII가 저장·노출되지 않도록 마스킹한다.
 */
export function maskCashReceiptIdentityFallback(
  rawVal: unknown,
  receiptType?: 'PERSONAL' | 'BUSINESS' | 'VOLUNTARY'
): string {
  const val = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : '';
  if (!val) return '010-****-****';
  if (val.includes('*')) return val;
  const digits = val.replace(/\D/g, '');
  if (!digits) return '010-****-****';
  if (receiptType === 'BUSINESS' && digits.length === 10) {
    return `${digits.slice(0, 3)}-**-${digits.slice(5)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-***-${digits.slice(-4)}`;
  }
  if (digits.length >= 8) {
    return `${digits.slice(0, 4)}${'*'.repeat(digits.length - 8)}${digits.slice(-4)}`;
  }
  return '*'.repeat(digits.length);
}

export const isKioskDemoRuntime = (): boolean => {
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

const KST_UTC_OFFSET_MS = 9 * 3600 * 1000;

export const formatKstIsoTimestamp = (d: Date = TimeMaster.getSyncedDate()): string => {
  const kst = new Date(d.getTime() + KST_UTC_OFFSET_MS);
  const yyyy = kst.getUTCFullYear();
  const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kst.getUTCDate()).padStart(2, '0');
  const hh = String(kst.getUTCHours()).padStart(2, '0');
  const mi = String(kst.getUTCMinutes()).padStart(2, '0');
  const ss = String(kst.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}+09:00`;
};

/**
 * [SSOT] 원거래 승인일시(ISO 8601 UTC/KST, 12자리 YYMMDDHHmmss, 8자리 YYYYMMDD 등)를
 * KST 기준 8자리 `YYYYMMDD` 문자열로 안전하게 정규화합니다.
 */
export const extractKstYyyyMmDd = (approvedAt?: string | null): string => {
  const syncedKst = new Date(TimeMaster.getSyncedNowMs() + KST_UTC_OFFSET_MS);
  const fallbackYmd = `${syncedKst.getUTCFullYear()}${String(syncedKst.getUTCMonth() + 1).padStart(2, '0')}${String(syncedKst.getUTCDate()).padStart(2, '0')}`;
  if (!approvedAt) return fallbackYmd;
  const raw = String(approvedAt).trim();
  if (!raw) return fallbackYmd;

  // 1. 타임존 포함 ISO 8601 (예: 2026-10-30T15:30:00.000Z -> KST 20261031)
  if (raw.includes('T') && (raw.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(raw))) {
    const parsed = new Date(raw);
    if (!isNaN(parsed.getTime())) {
      const kst = new Date(parsed.getTime() + KST_UTC_OFFSET_MS);
      return `${kst.getUTCFullYear()}${String(kst.getUTCMonth() + 1).padStart(2, '0')}${String(kst.getUTCDate()).padStart(2, '0')}`;
    }
  }

  // 2. 타임존 미포함 YYYY-MM-DD / YYYY.MM.DD 로컬 문자열
  const localMatch = raw.match(/^(\d{4})[-./](\d{2})[-./](\d{2})/);
  if (localMatch) {
    return `${localMatch[1]}${localMatch[2]}${localMatch[3]}`;
  }

  // 3. 숫자형 VCAT 응답 (14자리 YYYYMMDDHHmmss, 8자리 YYYYMMDD, 12자리 YYMMDDHHmmss, 6자리 YYMMDD)
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 8 && (digits.startsWith('19') || digits.startsWith('20'))) {
    return digits.slice(0, 8);
  }
  if (digits.length >= 6) {
    return `20${digits.slice(0, 6)}`;
  }

  return fallbackYmd;
};

/**
 * [AUD-B02 FIX] 다양한 VAN 승인일시 포맷(ISO 8601, 14자리 YYYYMMDDHHmmss, 12자리 YYMMDDHHmmss,
 * 점/슬래시 구분 문자열)을 백엔드 FastAPI Pydantic v2 `Optional[datetime]`과 100% 호환되는
 * ISO-8601 KST 문자열(`YYYY-MM-DDTHH:mm:ss+09:00`)로 정규화합니다.
 * - 파싱 불가하거나 시간 정보가 없는 8자리 일자만 온 경우 `null`을 반환해 백엔드 서버 시각(now_kst)으로 안전 폴백하며,
 *   Pydantic의 숫자 Unix-timestamp 오파싱(1978/2612년 오염) 및 HTTP 422 ➔ 망취소 사고를 원천 차단합니다.
 */
export const normalizeApprovalDtToIso = (raw?: string | null): string | null => {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const isValidParts = (y: number, m: number, d: number, hh: number, mi: number, ss: number): boolean => {
    if (y < 2000 || y > 2100) return false;
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    if (hh < 0 || hh > 23 || mi < 0 || mi > 59 || ss < 0 || ss > 59) return false;
    const probe = new Date(Date.UTC(y, m - 1, d));
    return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
  };
  const pad2 = (n: number) => String(n).padStart(2, '0');

  // 1. ISO-8601 (타임존 포함 또는 미포함)
  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/
  );
  if (isoMatch) {
    const [, ys, ms, ds, hs, mis, ss, tz] = isoMatch;
    if (!isValidParts(Number(ys), Number(ms), Number(ds), Number(hs), Number(mis), Number(ss))) {
      return null;
    }
    const normTz = tz ? (tz === 'Z' ? 'Z' : tz.includes(':') ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`) : '+09:00';
    return `${ys}-${ms}-${ds}T${hs}:${mis}:${ss}${normTz}`;
  }

  // 2. 점/슬래시/하이픈 구분 포맷 (YYYY.MM.DD HH:mm:ss 또는 YY/MM/DD HH:mm:ss)
  const sepMatch = trimmed.match(/^(\d{2}|\d{4})[./-](\d{2})[./-](\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (sepMatch) {
    const y = sepMatch[1].length === 2 ? 2000 + Number(sepMatch[1]) : Number(sepMatch[1]);
    const m = Number(sepMatch[2]);
    const d = Number(sepMatch[3]);
    const hh = Number(sepMatch[4]);
    const mi = Number(sepMatch[5]);
    const ss = Number(sepMatch[6] ?? '0');
    if (!isValidParts(y, m, d, hh, mi, ss)) return null;
    return `${y}-${pad2(m)}-${pad2(d)}T${pad2(hh)}:${pad2(mi)}:${pad2(ss)}+09:00`;
  }

  // 3. 순수 숫자형 VCAT 포맷 (14자리 YYYYMMDDHHmmss / 12자리 YYMMDDHHmmss)
  if (/^\d{14}$/.test(trimmed)) {
    const y = Number(trimmed.slice(0, 4));
    const m = Number(trimmed.slice(4, 6));
    const d = Number(trimmed.slice(6, 8));
    const hh = Number(trimmed.slice(8, 10));
    const mi = Number(trimmed.slice(10, 12));
    const ss = Number(trimmed.slice(12, 14));
    if (!isValidParts(y, m, d, hh, mi, ss)) return null;
    return `${y}-${pad2(m)}-${pad2(d)}T${pad2(hh)}:${pad2(mi)}:${pad2(ss)}+09:00`;
  }
  if (/^\d{12}$/.test(trimmed)) {
    const y = 2000 + Number(trimmed.slice(0, 2));
    const m = Number(trimmed.slice(2, 4));
    const d = Number(trimmed.slice(4, 6));
    const hh = Number(trimmed.slice(6, 8));
    const mi = Number(trimmed.slice(8, 10));
    const ss = Number(trimmed.slice(10, 12));
    if (!isValidParts(y, m, d, hh, mi, ss)) return null;
    return `${y}-${pad2(m)}-${pad2(d)}T${pad2(hh)}:${pad2(mi)}:${pad2(ss)}+09:00`;
  }

  return null;
};

export const getIsMockVan = (forceProdCheck?: boolean): boolean => {
  if (typeof window === 'undefined') return false;
  const isProd = forceProdCheck ?? Boolean(import.meta.env.PROD);
  // Why([B-04]): 사무실 QA/사전세팅 중 잔류한 localStorage.VAN_MOCK 또는 VITE_VAN_MOCK가
  // 실운영(PROD & 비데모) 매장에서 실물 카드 결제를 무상 Mock으로 우회하는 사고를 Fail-Closed로 원천 차단한다.
  if (isProd && !isKioskDemoRuntime()) {
    return false;
  }
  let stored: string | null = null;
  try {
    stored = window.localStorage ? window.localStorage.getItem('VAN_MOCK') : null;
  } catch {
    stored = null;
  }
  if (stored !== null) return stored === 'true';
  if (import.meta.env.VITE_VAN_MOCK === 'true') return true;
  const nav = window.navigator;
  const isRealWindows = Boolean(
    nav &&
    typeof nav.userAgent === 'string' &&
    nav.userAgent.includes('Windows') &&
    typeof nav.platform === 'string' &&
    nav.platform.startsWith('Win') &&
    !nav.webdriver
  );
  return !isRealWindows;
};

export const DEFAULT_VAN_CONFIG: VanConfig = {
  provider: 'KCP',
  vcatHost: 'http://127.0.0.1',
  vcatPort: 9099,
  terminalId: '88010003',
  isMock: getIsMockVan(),
  timeoutSeconds: KIOSK_VAN_APPROVAL_TIMEOUT_SEC,
};

export abstract class BaseVanAdapter implements IVanTerminalAdapter {
  public abstract readonly provider: VanProviderType;
  protected config: VanConfig;
  protected abortController: AbortController | null = null;

  constructor(customConfig?: Partial<VanConfig>) {
    this.config = { ...DEFAULT_VAN_CONFIG, ...customConfig };
  }

  public setConfig(newConfig: Partial<VanConfig>): void {
    this.config = { ...this.config, ...newConfig };
  }

  public getConfig(): VanConfig {
    return { ...this.config };
  }

  public cancelCurrentRequest(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  public async checkHealth(): Promise<boolean> {
    const res = await this.checkTerminalHealth();
    return res.isOnline;
  }

  /**
   * 🛡️ Why([AUD-H02]): 타임아웃·취소 Abort 후 `/last-approval` 복구 응답을 수용하기 전
   * 클라이언트 측에서 주문번호·결제금액·TID·승인시각 신선도를 Fail-Closed 검증해
   * 타 고객의 직전 승인 건 오매칭(무전 이용 또는 타인 정상 결제 자동 망취소)을 원천 차단한다.
   */
  protected isMatchingRecoveredApproval(
    recData: Record<string, unknown> | null | undefined,
    expected: {
      orderNo: string;
      amount: number;
      terminalId?: string;
      minTimestampSec?: number;
      requireOrderNoEcho?: boolean;
    }
  ): boolean {
    if (!recData || typeof recData !== 'object') return false;
    // Why(L-07): 복구 응답에 cmd/tran_type/service가 명시된 경우 취소(D2)·현금영수증(D3~D6) 전문이
    // 카드 승인으로 오복구되지 않도록 차단한다(필드 미포함 레거시 브릿지 호환성 유지).
    const recCmdRaw = recData.cmd ?? recData.CMD ?? recData.service ?? recData.SERVICE;
    const recCmd = recCmdRaw !== undefined && recCmdRaw !== null ? String(recCmdRaw).trim().toUpperCase() : '';
    if (
      recCmd === 'CANCEL' ||
      recCmd === 'CREDIT_CANCEL' ||
      recCmd === 'CASH_APPROVE' ||
      recCmd === 'CASH_APPROVAL' ||
      recCmd === 'CASH_CANCEL'
    ) {
      return false;
    }
    const recTranRaw = recData.tran_type ?? recData.TRAN_TYPE;
    const recTran = recTranRaw !== undefined && recTranRaw !== null ? String(recTranRaw).trim().toUpperCase() : '';
    if (
      recTran === 'D2' ||
      recTran === 'D3' ||
      recTran === 'D4' ||
      recTran === 'D5' ||
      recTran === 'D6' ||
      recTran === 'CREDIT_CANCEL' ||
      recTran === 'CASH_APPROVE' ||
      recTran === 'CASH_CANCEL'
    ) {
      return false;
    }

    const recOrderRaw = recData.order_no ?? recData.ORDER_NO ?? recData.order_id ?? recData.ORDER_ID;
    const recOrder = recOrderRaw !== undefined && recOrderRaw !== null ? String(recOrderRaw).trim() : '';
    if (recOrder) {
      if (recOrder !== expected.orderNo) return false;
    } else if (expected.requireOrderNoEcho) {
      return false;
    }

    const recAmtRaw =
      recData.amount ?? recData.AMOUNT ?? recData.total_amount ?? recData.TOTAL_AMOUNT ?? recData.pay_amt;
    const recAmtCleaned =
      recAmtRaw !== undefined && recAmtRaw !== null ? String(recAmtRaw).replace(/,/g, '').trim() : '';
    if (recAmtCleaned !== '') {
      const parsedAmt = Number(recAmtCleaned);
      if (!Number.isFinite(parsedAmt) || Math.round(parsedAmt) !== Math.round(expected.amount)) {
        return false;
      }
    } else if (expected.requireOrderNoEcho) {
      return false;
    }

    const expectedTid = String(expected.terminalId || '').trim();
    const recTidRaw = recData.terminal_id ?? recData.TERMINAL_ID ?? recData.cat_id ?? recData.CAT_ID;
    const recTid = recTidRaw !== undefined && recTidRaw !== null ? String(recTidRaw).trim() : '';
    if (
      expectedTid &&
      recTid &&
      !isPlaceholderTerminalId(expectedTid) &&
      !isPlaceholderTerminalId(recTid) &&
      recTid !== expectedTid
    ) {
      return false;
    }

    if (expected.minTimestampSec && expected.minTimestampSec > 0) {
      const savedTsRaw = Number(recData.saved_ts ?? recData.SAVED_TS ?? 0);
      const savedTsSec = savedTsRaw > 1e12 ? savedTsRaw / 1000 : savedTsRaw;
      if (Number.isFinite(savedTsSec) && savedTsSec > 0 && savedTsSec < expected.minTimestampSec - 5) {
        return false;
      }
    }
    return true;
  }

  public abstract checkTerminalHealth(): Promise<TerminalHealthResult>;

  public abstract requestCardPayment(
    params: CardPaymentRequestParams,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CardApprovalResult>;

  public abstract cancelCardPayment(params: CardCancelRequestParams): Promise<CardCancelResult>;

  public abstract requestCashReceipt(
    params: CashReceiptRequestParams,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CashReceiptResult>;

  public async issueCashReceiptAuto(
    amount: number,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CashReceiptResult> {
    return this.requestCashReceipt(
      {
        amount,
        receiptType: 'PERSONAL',
        identityNo: '0100001234',
        timeoutSeconds: 15,
      },
      onStateChange
    );
  }

  public abstract cancelCashReceipt(params: CashReceiptCancelParams): Promise<CashReceiptResult>;

  protected createErrorResult(
    code: VanErrorCode,
    message: string,
    amount: number,
    raw?: Record<string, unknown>,
    terminalIdOverride?: string
  ): CardApprovalResult {
    return {
      success: false,
      auth_code: '',
      approved_at: formatKstIsoTimestamp(),
      card_no_masked: '',
      issuer_name: '',
      acquirer_name: '',
      terminal_id: terminalIdOverride || this.config.terminalId,
      amount,
      installment_months: 0,
      error_code: code,
      error_message: message,
      raw_response: raw,
    };
  }

  protected delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
