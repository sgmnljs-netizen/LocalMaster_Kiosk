/**
 * LocalMaster Kiosk PII Security Masking Utilities
 */

/**
 * 이름 마스킹 (예: "홍길동" -> "홍*동", "김철" -> "김*")
 */
export const maskName = (name?: string | null): string => {
  if (!name) return '비회원';
  const trimmed = name.trim();
  if (!trimmed) return '비회원';
  const chars = Array.from(trimmed);
  if (chars.length === 1) return chars[0];
  if (chars.length === 2) return `${chars[0]}*`;
  // 장문 이름(외국인·괄호 접미사 등)도 과도한 '*********' 대신 최대 '***' 3자로 깔끔하게 마스킹
  const starCount = Math.min(chars.length - 2, 3);
  return `${chars[0]}${'*'.repeat(starCount)}${chars[chars.length - 1]}`;
};

const GENERIC_NON_PII_DISPLAY_NAME_RE =
  /^(비회원|회원|고객|일일방문객|일일타석 고객|일일 고객|방문 고객|동반자 회원|동반자\s*\d+|비회원\s*\d+|Guest(\s*\d+)?|Member|Customer)(\s*\([A-Z0-9_-]{1,12}\))?$/i;

/**
 * 공용 키오스크 화면 표시용 이름 마스킹 (멱등 · 비회원/동반자 플레이스홀더 보존)
 * - 실명("홍길동" -> "홍*동", "김철" -> "김*", "남궁민수" -> "남**수")은 화면 노출을 차단하고,
 *   "비회원"·"동반자 1"·"일일방문객" 등 비식별 라벨이나 이미 마스킹된 값은 그대로 유지한다.
 * - 종이 배정표 출력 및 백엔드 API 페이로드에는 사용하지 않고 화면 UI 전용으로만 적용한다.
 */
export const maskDisplayName = (name?: string | null, fallback = '회원'): string => {
  if (!name) return fallback;
  const trimmed = name.trim();
  if (!trimmed) return fallback;
  if (trimmed.includes('*') || GENERIC_NON_PII_DISPLAY_NAME_RE.test(trimmed)) {
    return trimmed;
  }
  return maskName(trimmed);
};

/**
 * 휴대폰 번호 마스킹 (예: "010-1234-5678" -> "010-****-5678")
 */
export const maskHp = (hp?: string | null): string => {
  if (!hp || !hp.trim()) return '010-****-****';
  const trimmed = hp.trim();
  // [W2 Guard] 백엔드에서 이미 마스킹되어 전달된 번호(010-****-5678 / ***-5678 등) 멱등 보존
  if (/^\d{2,4}-\*{3,4}-\d{4}$/.test(trimmed) || /^\*{3}-\d{4}$/.test(trimmed)) {
    return trimmed;
  }
  let clean = trimmed.replace(/[^0-9]/g, '');
  if (clean.startsWith('8201') && (clean.length === 12 || clean.length === 13)) {
    clean = clean.slice(2);
  } else if (clean.startsWith('821') && (clean.length === 11 || clean.length === 12)) {
    clean = `0${clean.slice(2)}`;
  }
  if (clean.startsWith('02') && clean.length === 9) {
    return `02-***-${clean.slice(5)}`;
  }
  if (clean.startsWith('02') && clean.length === 10) {
    return `02-****-${clean.slice(6)}`;
  }
  if (clean.length === 12) {
    return `${clean.slice(0, 4)}-****-${clean.slice(8)}`;
  }
  if (clean.length === 11) {
    return `${clean.slice(0, 3)}-****-${clean.slice(7)}`;
  }
  if (clean.length === 10) {
    return `${clean.slice(0, 3)}-***-${clean.slice(6)}`;
  }
  // 8자리 대표번호(15xx/16xx/18xx)는 매장 안내 번호 호환을 위해 원문 유지
  if (clean.length === 8 && /^(15|16|18)\d{6}$/.test(clean)) {
    return hp;
  }
  // 비표준 장문/국제 번호(9자리 이상) 및 일반 7~8자리 가입자 번호는 Fail-Closed 마스킹
  if (clean.length >= 9) {
    return `${clean.slice(0, 3)}-****-${clean.slice(-4)}`;
  }
  if (clean.length >= 7) {
    return `***-${clean.slice(-4)}`;
  }
  return hp;
};
