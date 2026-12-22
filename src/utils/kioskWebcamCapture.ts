import { api, type KioskFaceCapabilities, type KioskStoreMetaData } from '../services/api';

export const KIOSK_WEBCAM_AUTO_CAPTURE_SEC = 3;

/**
 * 매장 정책상 키오스크 안면 수단이 USB 웹캠 AI(WEBCAM)인지 판정한다.
 * - 하이크비전 키오스크 단말기(resolved_kiosk_face_source === 'TERMINAL')에서는 항상 false(기존 단말기 100% 유지).
 * - Why([H-02]): 브라우저 getUserMedia 지원 여부와 분리하여 순수 웹캠 매장이 HTTP/미지원 환경에서
 *   하이크비전 25초 롱폴링(detectFaceCamera)으로 폴스루하는 사고를 원천 차단한다.
 */
export function isKioskWebcamPolicy(faceCap: KioskFaceCapabilities | null | undefined): boolean {
  return Boolean(
    faceCap &&
      faceCap.face_engine_enabled === true &&
      faceCap.resolved_kiosk_face_source === 'WEBCAM'
  );
}

/**
 * 현재 브라우저/Electron 런타임이 USB 웹캠 스트림 API(getUserMedia)를 지원하는지 확인한다.
 */
export function isKioskWebcamBrowserSupported(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

/**
 * 키오스크 안면 캡처/인증 시 USB 웹캠 AI 경로를 즉시 실행할 수 있는지 판정한다.
 */
export function shouldUseKioskWebcam(faceCap: KioskFaceCapabilities | null | undefined): boolean {
  return isKioskWebcamPolicy(faceCap) && isKioskWebcamBrowserSupported();
}

/**
 * [HIGH-04] 매장 meta_data에서 안면인식 기능 활성화 여부(face_terminal_yn)를 백엔드 SSOT와 동일하게 Fail-Closed 판정한다.
 * - Why: 백엔드(face_terminal_service.py)는 integration.face_terminal_yn 미설정 시 False로 취급한다.
 *   비-데모 실매장(예: 안면인식 OFF 신규 매장)에서 undefined ?? true로 오활성화되면 인증 탭 오노출 및 15초 폴링 타임아웃을 유발한다.
 * - 데모 런타임에서는 기존 체험 호환을 위해 미설정 시 true 기본값을 유지한다.
 */
export function resolveKioskFaceTerminalEnabledFromMeta(
  metaObj?: KioskStoreMetaData | { integration?: { face_terminal_yn?: boolean } } | null,
  isDemoRuntime = false,
  expectedStoreCd?: string | null
): boolean {
  let meta: KioskStoreMetaData | { integration?: { face_terminal_yn?: boolean } } | null | undefined = metaObj;
  if (meta === undefined && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem('LM_STORE_INFO');
      if (raw) {
        const parsed = JSON.parse(raw) as {
          store_cd?: string;
          meta_data?: KioskStoreMetaData | string;
        };
        const cleanExpected = String(expectedStoreCd || '').trim();
        const cachedStoreCd = String(parsed.store_cd || '').trim();
        // Why(Cross-Store Fail-Closed): 매장 전환 직후 타 매장 LM_STORE_INFO의 face_terminal_yn=true가
        // 안면인식 OFF 신규 매장으로 누수되지 않도록 store_cd 일치 시에만 캐시를 신뢰한다.
        if (cleanExpected && (!cachedStoreCd || cachedStoreCd !== cleanExpected)) {
          return Boolean(isDemoRuntime);
        }
        meta =
          typeof parsed.meta_data === 'string'
            ? (JSON.parse(parsed.meta_data) as KioskStoreMetaData)
            : parsed.meta_data;
      }
    } catch {
      return Boolean(isDemoRuntime);
    }
  }
  const rawYn = meta?.integration?.face_terminal_yn;
  if (typeof rawYn === 'boolean') return rawYn;
  return Boolean(isDemoRuntime);
}

/**
 * 매장 meta_data에서 키오스크 USB 웹캠 AI 활성화 여부를 동기 판정한다.
 * (api.hasDedicatedKioskFaceTerminal의 FSE-02 계약을 변경하지 않고 셀프 안면등록 노출 판정에만 병렬 결합한다.)
 */
export function hasKioskWebcamCapabilityFromMeta(
  metaObj?: KioskStoreMetaData | null
): boolean {
  let meta: KioskStoreMetaData | null | undefined = metaObj;
  if (!meta && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem('LM_STORE_INFO');
      if (raw) {
        const parsed = JSON.parse(raw) as { meta_data?: KioskStoreMetaData | string };
        meta =
          typeof parsed.meta_data === 'string'
            ? (JSON.parse(parsed.meta_data) as KioskStoreMetaData)
            : parsed.meta_data;
      }
    } catch {
      return false;
    }
  }
  const integ = meta?.integration;
  if (!integ || integ.face_terminal_yn !== true || integ.face_engine_enabled !== true) {
    return false;
  }
  const src = String(integ.kiosk_face_source || 'AUTO').trim().toUpperCase();
  if (src === 'TERMINAL') return false;
  if (src === 'WEBCAM') return true;
  return !api.hasDedicatedKioskFaceTerminal(meta);
}

export async function openKioskWebcamStream(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('이 환경에서는 USB 웹캠 카메라를 사용할 수 없습니다.');
  }
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { width: { ideal: 640 }, height: { ideal: 480 } },
  });
}

export function stopKioskMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // ignore individual track stop errors
      }
    });
  } catch {
    // ignore stream cleanup errors
  }
}

export function captureWebcamFrameJpegBase64(
  video: HTMLVideoElement | null,
  maxWidth = 640,
  quality = 0.88
): string | null {
  // Why([H-01]): HAVE_CURRENT_DATA(2) 미만 상태에서는 검정 빈 프레임이 그려질 수 있으므로 명시 검증한다.
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return null;
  }
  const canvas = document.createElement('canvas');
  const targetW = Math.min(maxWidth, video.videoWidth);
  const targetH = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * targetW));
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetW, targetH);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const cleanB64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  return cleanB64 && cleanB64.length >= 64 ? cleanB64 : null;
}
