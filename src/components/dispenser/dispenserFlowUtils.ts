import type { Product } from '../../services/api';
import type { CardApprovalResult } from '../../services/van/van_types';

export const DEFAULT_DISPENSER_LOCATION_LABEL = '볼 배급기';
export const MAX_DISPENSER_LOCATION_LABEL_LEN = 40;

export interface DailyPaymentResultInput {
  apprNo: string;
  tradeDate: string;
  amount: number;
  installmentMonths?: number;
  cardApproval?: CardApprovalResult;
}

/**
 * 매장별 볼 배급기 위치 안내 문구 정제 (최대 40자, 다중 공백 정리).
 */
export function sanitizeDispenserLocationLabel(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_DISPENSER_LOCATION_LABEL_LEN);
}

/**
 * StoreInfo.meta_data(JSON 문자열 또는 객체)에서 dispenser.location_label 안전 추출.
 */
export function extractDispenserLocationLabelFromMeta(meta: unknown): string | undefined {
  if (!meta) return undefined;
  let parsed: Record<string, unknown> | null = null;
  if (typeof meta === 'string') {
    try {
      const obj = JSON.parse(meta);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      return undefined;
    }
  } else if (typeof meta === 'object' && !Array.isArray(meta)) {
    parsed = meta as Record<string, unknown>;
  }
  const disp = parsed?.dispenser;
  if (!disp || typeof disp !== 'object' || Array.isArray(disp)) return undefined;
  const clean = sanitizeDispenserLocationLabel((disp as Record<string, unknown>).location_label);
  return clean || undefined;
}

/**
 * StoreInfo.meta_data(JSON 문자열 또는 객체)에서 관제 격리 모드(operation.monitoring_mode === 'TEST') 판별.
 * Fail-Closed: 명시적 'TEST' 이외(LIVE·미설정·파싱 실패)는 무조건 false를 반환하여 운영 매장 노출을 원천 차단한다.
 */
export function isStoreTestMonitoringMode(meta: unknown): boolean {
  if (!meta) return false;
  let parsed: Record<string, unknown> | null = null;
  if (typeof meta === 'string') {
    try {
      const obj = JSON.parse(meta);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      return false;
    }
  } else if (typeof meta === 'object' && !Array.isArray(meta)) {
    parsed = meta as Record<string, unknown>;
  }
  const op = parsed?.operation;
  if (!op || typeof op !== 'object' || Array.isArray(op)) return false;
  return String((op as Record<string, unknown>).monitoring_mode || '').trim().toUpperCase() === 'TEST';
}

/**
 * 화면·영수증·음성 안내용 자연스러운 배급기 위치 문구 생성 (Zero-Hardcoding).
 * - 미설정 시 범용 기본값 '볼 배급기'
 * - '1·2층 끝'처럼 '배급기'가 빠진 위치명 입력 시 자동으로 '1·2층 끝 볼 배급기'로 보완
 * - '1·2층 끝에 위치한 볼 배급기'처럼 '배급기'가 이미 포함된 경우 중복 없이 그대로 사용
 */
export function resolveDispenserLocationLabel(raw?: unknown): string {
  const clean = sanitizeDispenserLocationLabel(raw);
  if (!clean) return DEFAULT_DISPENSER_LOCATION_LABEL;
  if (clean.includes('배급기')) return clean;
  return `${clean} ${DEFAULT_DISPENSER_LOCATION_LABEL}`;
}

/**
 * 한국어 조사 '로 / 으로' 자동 결합 (받침 없거나 ㄹ 받침이면 '로', 그 외 '으로').
 */
export function appendKoreanParticleRo(phrase: string): string {
  const trimmed = phrase.trim();
  if (!trimmed) return '볼 배급기로';
  const lastCode = trimmed.charCodeAt(trimmed.length - 1);
  if (lastCode >= 0xac00 && lastCode <= 0xd7a3) {
    const jongseong = (lastCode - 0xac00) % 28;
    return jongseong === 0 || jongseong === 8 ? `${trimmed}로` : `${trimmed}으로`;
  }
  return `${trimmed}로`;
}

/**
 * 입실 배정 / 일일권 결제 완료 화면용 한국어 음성 안내 문구 생성.
 */
export function buildDispenserCompleteSpeechText(opts: {
  locationLabel?: string | null;
  isDailyPurchase?: boolean;
}): string {
  const locationPhrase = resolveDispenserLocationLabel(opts.locationLabel);
  if (opts.isDailyPurchase) {
    return `결제가 완료되었습니다. ${locationPhrase}에서 얼굴을 인증하고 볼을 받아 이용해 주세요.`;
  }
  return `입실 배정이 완료되었습니다. ${locationPhrase}에서 얼굴을 인증하고 볼을 받아 이용해 주세요.`;
}

/**
 * 브라우저/Electron 내장 Web Speech API(speechSynthesis) 지원 여부 확인.
 */
export function isBrowserSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

/**
 * 내장 한국어 음성 안내 1회 재생 (오프라인 100% 동작 · 미지원/예외 시 무음 안전 폴백).
 * 반환된 cleanup 함수를 언마운트 시 호출하면 잔여 발화를 즉시 중단합니다.
 */
export function speakDispenserGuidance(text: string): () => void {
  if (!text || !text.trim() || !isBrowserSpeechSynthesisSupported()) {
    return () => {};
  }
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new window.SpeechSynthesisUtterance(text.trim());
    utterance.lang = 'ko-KR';
    utterance.rate = 0.96;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    const koVoice =
      voices.find((v) => v.lang?.toLowerCase() === 'ko-kr' && v.localService) ||
      voices.find((v) => v.lang?.toLowerCase().startsWith('ko'));
    if (koVoice) {
      utterance.voice = koVoice;
    }

    synth.speak(utterance);
    return () => {
      try {
        synth.cancel();
      } catch {
        // ignore cancel errors on teardown
      }
    };
  } catch {
    return () => {};
  }
}

/**
 * 키오스크 볼 배급 일일권(DAILY) 상품 필터링 (Zero-Hardcoding: logic_type 또는 category 기준).
 */
export function filterDailyDispenserProducts(allProducts: Product[]): Product[] {
  return allProducts.filter((p) => {
    const lt = String(p.logic_type || '').trim().toUpperCase();
    const cat = String(p.category || '').trim().toUpperCase();
    return lt === 'DAILY' || cat.includes('DAILY') || cat.includes('일일');
  });
}

/**
 * 일일권 실결제 단가 계산 (sale_price > 0 우선, 미설정/0원이면 standard_price 폴백, 음수 0 클램핑).
 */
export function resolveDailyProductPrice(prod: Pick<Product, 'sale_price' | 'standard_price'>): number {
  const sale = Number(prod.sale_price ?? 0);
  if (Number.isFinite(sale) && sale > 0) return sale;
  const std = Number(prod.standard_price ?? 0);
  return Number.isFinite(std) && std > 0 ? std : 0;
}

/**
 * 일일권 바구니 횟수 정규화 (최소 1회 보장).
 */
export function resolveDailyBasketCount(prod: Pick<Product, 'total_count'>): number {
  const raw = Number(prod.total_count || 1);
  if (!Number.isFinite(raw) || raw < 1) return 1;
  return Math.floor(raw);
}

/**
 * VAN 승인 결과로부터 백엔드 `v1/dispenser/purchase-daily`용 payment_details 생성.
 */
export function buildDispenserPaymentDetails(payResult?: DailyPaymentResultInput): Record<string, unknown> {
  return {
    approval_no:
      payResult?.apprNo ||
      payResult?.cardApproval?.auth_code ||
      payResult?.cardApproval?.apprNo ||
      '',
    trade_date: payResult?.tradeDate || '',
    installment_months:
      payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
    van_tr_no: payResult?.cardApproval?.van_tr_no || '',
    card_no_masked: payResult?.cardApproval?.card_no_masked || '',
    issuer_name: payResult?.cardApproval?.issuer_name || '',
    acquirer_name: payResult?.cardApproval?.acquirer_name || '',
    terminal_id: payResult?.cardApproval?.terminal_id || '',
    merchant_no: payResult?.cardApproval?.merchant_no || '',
  };
}
