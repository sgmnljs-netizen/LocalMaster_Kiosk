import type { Product } from '../../services/api';
import type { CardApprovalResult } from '../../services/van/van_types';
import { TimeMaster } from '../../utils/timeMaster';
import {
  evaluateKioskGenderEligibility,
  extractKioskProductCooldownMin,
  isKioskChannelProduct,
  isKioskTargetGroupExclusiveProduct,
} from '../../utils/kioskPurchaseEligibility';
import { evaluateKioskProductSaleWindow } from '../../utils/kioskProductSpecSummary';

export const DEFAULT_DISPENSER_LOCATION_LABEL = '볼 배급기';
export const MAX_DISPENSER_LOCATION_LABEL_LEN = 40;
export const DISPENSER_VOICE_SPEED = 1.2;

/**
 * 서버 응답 헤더(X-TTS-Speed-Applied) 파싱 헬퍼.
 * 헤더가 CORS/프록시 등으로 누락된 경우 이중 배속 사고를 막기 위해 요청 배속(requestedSpeed)을 기본 적용한다.
 */
export function parseDispenserVoiceSpeedHeader(
  rawHeader: string | null | undefined,
  requestedSpeed = DISPENSER_VOICE_SPEED
): number {
  const parsed = rawHeader !== null && rawHeader !== undefined && rawHeader.trim() !== '' ? Number(rawHeader) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : requestedSpeed;
}

/**
 * HTMLAudioElement playbackRate 보정치 계산.
 * 서버가 명시적으로 targetSpeed보다 낮은 배속(예: ffmpeg 미설치 Windows 1.00)을 반환한 경우에만 상대 비율을 적용한다.
 */
export function computeDispenserVoicePlaybackRate(
  speedApplied: number,
  targetSpeed = DISPENSER_VOICE_SPEED
): number {
  if (!Number.isFinite(speedApplied) || speedApplied <= 0) return 1.0;
  if (speedApplied < targetSpeed - 0.05) {
    return Math.min(1.5, Math.max(1.0, Number((targetSpeed / speedApplied).toFixed(2))));
  }
  return 1.0;
}

export type DispenserVoiceGuideKind = 'daily' | 'member';
export type DispenserVoiceGuideFetcher = (
  kind: DispenserVoiceGuideKind,
  speed?: number,
  signal?: AbortSignal
) => Promise<{ blob: Blob; speedApplied: number } | null>;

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
    utterance.rate = 1.15;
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

interface CachedVoiceEntry {
  blobUrl: string;
  speedApplied: number;
}

const MAX_VOICE_CACHE_ENTRIES = 16;
const VOICE_FETCH_TIMEOUT_MS = 8000;
const dispenserVoiceBlobCache = new Map<string, CachedVoiceEntry>();
const dispenserVoiceInflight = new Map<string, Promise<CachedVoiceEntry | null>>();
const dispenserVoiceInflightControllers = new Set<AbortController>();
let voiceCacheEpoch = 0;

export function clearDispenserVoiceGuideCache(): void {
  voiceCacheEpoch += 1;
  for (const ctrl of dispenserVoiceInflightControllers) {
    try {
      ctrl.abort();
    } catch {
      // ignore abort errors
    }
  }
  dispenserVoiceInflightControllers.clear();
  for (const entry of dispenserVoiceBlobCache.values()) {
    try {
      URL.revokeObjectURL(entry.blobUrl);
    } catch {
      // ignore revoke errors
    }
  }
  dispenserVoiceBlobCache.clear();
  dispenserVoiceInflight.clear();
}

function buildVoiceCacheKey(
  storeCd: string,
  kind: DispenserVoiceGuideKind,
  locationLabel?: string | null,
  apiUrl?: string | null
): string {
  const phrase = resolveDispenserLocationLabel(locationLabel);
  const cleanApiUrl = String(apiUrl || '').trim().replace(/\/+$/, '');
  return `${cleanApiUrl}|${(storeCd || '').trim()}|${kind}|${phrase}|${DISPENSER_VOICE_SPEED.toFixed(2)}`;
}

function awaitWithAbortSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve(null);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(null);
      }
    );
  });
}

async function fetchAndCacheVoiceEntry(
  cacheKey: string,
  kind: DispenserVoiceGuideKind,
  fetcher: DispenserVoiceGuideFetcher,
  signal?: AbortSignal
): Promise<CachedVoiceEntry | null> {
  const cached = dispenserVoiceBlobCache.get(cacheKey);
  if (cached) return cached;

  // Why([M-09] + [AUD-H01]): 프리로드(!signal)와 재생(signal)이 동일 cacheKey의 단일 inflight 요청을 공유해
  // 중복 HTTP 호출 및 재생 중인 기존 Blob URL의 조기 URL.revokeObjectURL 파기 레이스를 차단하되,
  // 공유 요청 자체에도 8초 타임아웃 AbortController와 voiceCacheEpoch 세대 가드를 결합해
  // 응답 행(hang) 시 좀비 Promise 고착 및 clearDispenserVoiceGuideCache() 이후 구 Blob 재삽입을 원천 차단한다.
  let sharedPromise = dispenserVoiceInflight.get(cacheKey);
  if (!sharedPromise) {
    const startEpoch = voiceCacheEpoch;
    const sharedCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (sharedCtrl) {
      dispenserVoiceInflightControllers.add(sharedCtrl);
    }
    const timeoutId = sharedCtrl
      ? setTimeout(() => {
          sharedCtrl.abort();
        }, VOICE_FETCH_TIMEOUT_MS)
      : null;

    sharedPromise = (async (): Promise<CachedVoiceEntry | null> => {
      try {
        const result = await fetcher(kind, DISPENSER_VOICE_SPEED, sharedCtrl?.signal);
        if (
          voiceCacheEpoch !== startEpoch ||
          sharedCtrl?.signal.aborted ||
          !result ||
          !result.blob ||
          typeof URL === 'undefined' ||
          typeof URL.createObjectURL !== 'function'
        ) {
          return null;
        }
        const alreadyCached = dispenserVoiceBlobCache.get(cacheKey);
        if (alreadyCached) {
          return alreadyCached;
        }
        const blobUrl = URL.createObjectURL(result.blob);
        if (voiceCacheEpoch !== startEpoch) {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // ignore revoke errors
          }
          return null;
        }
        const entry: CachedVoiceEntry = { blobUrl, speedApplied: result.speedApplied };
        if (dispenserVoiceBlobCache.size >= MAX_VOICE_CACHE_ENTRIES) {
          const oldestKey = dispenserVoiceBlobCache.keys().next().value;
          if (oldestKey && oldestKey !== cacheKey) {
            const oldEntry = dispenserVoiceBlobCache.get(oldestKey);
            if (oldEntry) {
              try {
                URL.revokeObjectURL(oldEntry.blobUrl);
              } catch {
                // ignore
              }
            }
            dispenserVoiceBlobCache.delete(oldestKey);
          }
        }
        const racedSameKey = dispenserVoiceBlobCache.get(cacheKey);
        if (racedSameKey) {
          if (racedSameKey.blobUrl !== blobUrl) {
            try {
              URL.revokeObjectURL(blobUrl);
            } catch {
              // ignore revoke errors
            }
          }
          return racedSameKey;
        }
        dispenserVoiceBlobCache.set(cacheKey, entry);
        return entry;
      } catch {
        return null;
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
        if (sharedCtrl) dispenserVoiceInflightControllers.delete(sharedCtrl);
        if (dispenserVoiceInflight.get(cacheKey) === sharedPromise) {
          dispenserVoiceInflight.delete(cacheKey);
        }
      }
    })();
    dispenserVoiceInflight.set(cacheKey, sharedPromise);
  }
  return awaitWithAbortSignal(sharedPromise, signal);
}

/**
 * 키오스크 부팅 시 아나운서급 WAV 음원(일일권/회원권)을 백그라운드 프리로드해 완료 시 0.01초 즉시 재생 보장.
 */
export function preloadDispenserVoiceGuide(opts: {
  storeCd: string;
  kind: DispenserVoiceGuideKind;
  locationLabel?: string | null;
  apiUrl?: string | null;
  fetcher: DispenserVoiceGuideFetcher;
}): Promise<boolean> {
  const key = buildVoiceCacheKey(opts.storeCd, opts.kind, opts.locationLabel, opts.apiUrl);
  return fetchAndCacheVoiceEntry(key, opts.kind, opts.fetcher).then((entry) => Boolean(entry));
}

/**
 * 아나운서급 Gemini 3.8 Flash TTS WAV(1.2x) 우선 재생 + 미가용/오프라인 시 브라우저 내장 음성 Fail-Open 폴백.
 */
export function playDispenserVoiceGuide(opts: {
  storeCd: string;
  kind: DispenserVoiceGuideKind;
  locationLabel?: string | null;
  apiUrl?: string | null;
  fallbackText: string;
  fetcher: DispenserVoiceGuideFetcher;
}): () => void {
  if (typeof window === 'undefined') return () => {};

  let cancelled = false;
  let activeAudio: HTMLAudioElement | null = null;
  let cancelFallback: (() => void) | null = null;
  const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;

  const stopAll = () => {
    cancelled = true;
    try {
      abortCtrl?.abort();
    } catch {
      // ignore
    }
    if (activeAudio) {
      try {
        activeAudio.pause();
        activeAudio.currentTime = 0;
      } catch {
        // ignore
      }
      activeAudio = null;
    }
    cancelFallback?.();
    cancelFallback = null;
  };

  let fallbackFired = false;
  const triggerFallback = () => {
    if (cancelled || fallbackFired) return;
    fallbackFired = true;
    cancelFallback = speakDispenserGuidance(opts.fallbackText);
  };

  const playEntry = (entry: CachedVoiceEntry) => {
    if (cancelled || typeof Audio === 'undefined') {
      if (!cancelled) triggerFallback();
      return;
    }
    try {
      const audio = new Audio(entry.blobUrl);
      activeAudio = audio;
      // 서버에 ffmpeg가 없어 명시적으로 1.0x 원본으로 내려온 경우에만 브라우저 피치 보존 배속으로 상대 보정 (이중 가속 방지)
      const playbackRate = computeDispenserVoicePlaybackRate(entry.speedApplied, DISPENSER_VOICE_SPEED);
      if (playbackRate > 1.01) {
        audio.playbackRate = playbackRate;
        if ('preservesPitch' in audio) {
          (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
        }
      }
      audio.onerror = () => {
        if (activeAudio === audio) activeAudio = null;
        triggerFallback();
      };
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          if (activeAudio === audio) activeAudio = null;
          triggerFallback();
        });
      }
    } catch {
      triggerFallback();
    }
  };

  const key = buildVoiceCacheKey(opts.storeCd, opts.kind, opts.locationLabel, opts.apiUrl);
  const cached = dispenserVoiceBlobCache.get(key);
  if (cached) {
    playEntry(cached);
    return stopAll;
  }

  void fetchAndCacheVoiceEntry(key, opts.kind, opts.fetcher, abortCtrl?.signal).then((entry) => {
    if (cancelled) return;
    if (entry) {
      playEntry(entry);
    } else {
      triggerFallback();
    }
  });

  return stopAll;
}

/**
 * 키오스크 볼 배급 일일권(DAILY) 상품 필터링 (Zero-Hardcoding: logic_type/category + KIOSK 채널·활성·수기단가·양수 단가·비회원 자격 가드).
 */
export function filterDailyDispenserProducts(
  allProducts: Product[],
  nowDate: Date = TimeMaster.getSyncedDate()
): Product[] {
  return allProducts.filter((p) => {
    const lt = String(p.logic_type || '').trim().toUpperCase();
    const cat = String(p.category || '').trim().toUpperCase();
    const isDaily = lt === 'DAILY' || cat.includes('DAILY') || cat.includes('일일');
    if (!isDaily) return false;
    if (!isKioskChannelProduct(p)) return false;
    // Why(P1-1 / NEW-5 / H-12): 비회원 일일 볼배급기 결제 경로에 단체 전용·성별 전용·재구매 쿨타임·판매기간 이탈·품절 상품이
    // 노출되어 얼굴 촬영 및 실물 VAN 승인 후 백엔드 400/403 거절·망취소로 이어지는 사고를 원천 차단한다.
    if (isKioskTargetGroupExclusiveProduct(p)) return false;
    const ext = p as Product & {
      is_sold_out?: boolean | null;
      repurchase_cooldown_active?: boolean | null;
    };
    if (ext.is_sold_out === true || ext.repurchase_cooldown_active === true) return false;
    if (
      p.is_stock_managed === true &&
      p.current_stock !== undefined &&
      p.current_stock !== null &&
      Number(p.current_stock) <= 0
    ) {
      return false;
    }
    if (extractKioskProductCooldownMin(p) > 0) return false;
    if (!evaluateKioskGenderEligibility(p, { isAuthenticated: false }).allowed) return false;
    if (!evaluateKioskProductSaleWindow(p, nowDate).sellable) return false;
    return resolveDailyProductPrice(p) > 0;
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
