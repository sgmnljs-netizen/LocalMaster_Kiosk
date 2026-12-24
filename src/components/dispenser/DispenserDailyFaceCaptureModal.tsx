import React, { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { api, isDemoEnvironment, type KioskWebcamIdentifyResponse } from '../../services/api';
import { resolveDispenserLocationLabel } from './dispenserFlowUtils';
import {
  KIOSK_WEBCAM_AUTO_CAPTURE_SEC,
  captureWebcamFrameJpegBase64,
  isKioskWebcamBrowserSupported,
  isKioskWebcamPolicy,
  openKioskWebcamStream,
  shouldUseKioskWebcam,
  stopKioskMediaStream,
} from '../../utils/kioskWebcamCapture';

/**
 * Why([H-02]): 볼배급기 일일권(비회원) 웹캠 촬영 시 카드 결제 진입 전
 * 실제 얼굴 검출·품질·위변조 게이트를 통과했는지 순수 판정한다.
 * (미등록 게스트이므로 matched=false는 정상이며, detected && !quality_rejected && !liveness_rejected만 요구한다.)
 */
export function evaluateDispenserWebcamFaceCheck(
  res: Pick<
    KioskWebcamIdentifyResponse,
    'detected' | 'quality_rejected' | 'liveness_rejected' | 'busy' | 'message'
  >
): { ok: boolean; reason?: string } {
  if (res.busy) {
    return {
      ok: false,
      reason: res.message || '안면 인식 엔진이 잠시 혼잡합니다. [다시 촬영]을 눌러 주세요.',
    };
  }
  if (res.liveness_rejected) {
    return {
      ok: false,
      reason: res.message || '사진·화면 촬영으로 의심되어 거부되었습니다. 카메라 정면에서 직접 촬영해 주세요.',
    };
  }
  if (res.quality_rejected) {
    return {
      ok: false,
      reason: res.message || '얼굴이 흐리거나 너무 멀리 있습니다. 카메라 정면 가까이서 다시 촬영해 주세요.',
    };
  }
  if (!res.detected) {
    return {
      ok: false,
      reason: res.message || '얼굴이 인식되지 않았습니다. 카메라 정면을 바라보고 다시 촬영해 주세요.',
    };
  }
  return { ok: true };
}

interface DispenserDailyFaceCaptureModalProps {
  productName: string;
  basketCount: number;
  price: number;
  dispenserLocationLabel?: string | null;
  /** true: monitoring_mode==='TEST'(사무실 사전세팅 격리 매장) 전용 임시 촬영 건너뛰기 허용 (LIVE 시 완전 비노출) */
  isTestStoreMode?: boolean;
  onCaptured: (faceImageBase64: string) => void;
  onCancel: () => void;
}

const MAX_CAPTURE_WAIT_SEC = 25;
const DEMO_PLACEHOLDER_FACE_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

export const DispenserDailyFaceCaptureModal: React.FC<DispenserDailyFaceCaptureModalProps> = ({
  productName,
  basketCount,
  price,
  dispenserLocationLabel,
  isTestStoreMode = false,
  onCaptured,
  onCancel,
}) => {
  const locationPhrase = resolveDispenserLocationLabel(dispenserLocationLabel);
  const [status, setStatus] = useState<'PREPARING' | 'SCANNING' | 'VALIDATING' | 'CAPTURED' | 'TIMEOUT'>('PREPARING');
  const [remainingSec, setRemainingSec] = useState<number>(MAX_CAPTURE_WAIT_SEC);
  const [previewSrc, setPreviewSrc] = useState<string>('');
  const [attemptKey, setAttemptKey] = useState<number>(0);
  const [errorDetail, setErrorDetail] = useState<string>('');
  const [kioskWebcamActive, setKioskWebcamActive] = useState<boolean>(false);

  const onCapturedRef = useRef(onCaptured);
  const skipCancelFnRef = useRef<(() => void) | null>(null);
  const skipProceedTimerRef = useRef<number | null>(null);
  const webcamVideoRef = useRef<HTMLVideoElement | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const webcamSnapFnRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    onCapturedRef.current = onCaptured;
  }, [onCaptured]);

  // Why([H-01]): setTimeout(0) 대신 DOM 커밋 이후 useEffect에서 결정론적으로 <video>.srcObject와 play()를 바인딩한다.
  useEffect(() => {
    if (!kioskWebcamActive) return;
    const video = webcamVideoRef.current;
    const stream = webcamStreamRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    void video.play().catch((playErr) => {
      console.warn('[DispenserDailyFaceCaptureModal] webcam video.play failed:', playErr);
    });
  }, [kioskWebcamActive]);

  // 캡처 대기(25초)·품질 검증 중 키오스크 전역 비활동 초기화 타이머 방지 (MemberRegister 표준)
  useEffect(() => {
    if (status !== 'PREPARING' && status !== 'SCANNING' && status !== 'VALIDATING') return;
    // Why([M-10]): 진입 즉시 1회 선행 발송으로 유휴 경계 조기 종료 방지
    window.dispatchEvent(new Event('keydown'));
    const keepAlive = window.setInterval(() => {
      window.dispatchEvent(new Event('keydown'));
    }, 10000);
    return () => window.clearInterval(keepAlive);
  }, [status]);

  useEffect(() => {
    // Why([H-01]): 공유 cancelledRef 대신 effect-local boolean으로 격리하여 재시도 시 이전 스트림/타이머 교차 오염을 차단한다.
    let effectCancelled = false;
    setStatus('PREPARING');
    setRemainingSec(MAX_CAPTURE_WAIT_SEC);
    setPreviewSrc('');
    setErrorDetail('');

    let startTimer: number | null = null;
    let countdownTimer: number | null = null;
    let retrySnapTimer: number | null = null;
    let proceedTimer: number | null = null;
    let captureStarted = false;
    let captureFinished = false;
    // Why(SF-M06): 모달 닫기/재시도 시 진행 중인 Long-polling HTTP 요청을 즉시 중단(Abort)해 좀비 연결 고갈을 차단한다.
    const captureAbortCtrl = new AbortController();

    const stopWebcamLocal = () => {
      webcamSnapFnRef.current = null;
      if (retrySnapTimer !== null) {
        window.clearTimeout(retrySnapTimer);
        retrySnapTimer = null;
      }
      stopKioskMediaStream(webcamStreamRef.current);
      webcamStreamRef.current = null;
      if (webcamVideoRef.current) {
        try {
          webcamVideoRef.current.srcObject = null;
        } catch {
          // ignore
        }
      }
      setKioskWebcamActive(false);
    };

    const cancelCurrentSession = () => {
      if (effectCancelled) return;
      effectCancelled = true;
      captureAbortCtrl.abort();
      if (startTimer !== null) {
        window.clearTimeout(startTimer);
        startTimer = null;
      }
      if (countdownTimer !== null) {
        window.clearInterval(countdownTimer);
        countdownTimer = null;
      }
      if (retrySnapTimer !== null) {
        window.clearTimeout(retrySnapTimer);
        retrySnapTimer = null;
      }
      if (proceedTimer !== null) {
        window.clearTimeout(proceedTimer);
        proceedTimer = null;
      }
      stopWebcamLocal();
      // Why([H-02]): 하이크비전 단말기 캡처가 실제로 시작된 경우에만 cancelFaceCaptureMode를 호출한다.
      if (captureStarted && !captureFinished && !isDemoEnvironment()) {
        captureFinished = true;
        api.cancelFaceCaptureMode().catch((cancelErr) => {
          console.warn('[DispenserFaceCapture] Cleanup cancelFaceCaptureMode failed:', cancelErr);
        });
      }
    };
    skipCancelFnRef.current = cancelCurrentSession;

    const runCapture = async () => {
      if (effectCancelled) return;

      if (isDemoEnvironment()) {
        setStatus('SCANNING');
        proceedTimer = window.setTimeout(() => {
          if (effectCancelled) return;
          setStatus('CAPTURED');
          setPreviewSrc(`data:image/png;base64,${DEMO_PLACEHOLDER_FACE_B64}`);
          proceedTimer = window.setTimeout(() => {
            if (!effectCancelled) {
              onCapturedRef.current(DEMO_PLACEHOLDER_FACE_B64);
            }
          }, 700);
        }, 900);
        return;
      }

      // 0) 키오스크 안면 수단(하이크비전 TERMINAL vs USB 웹캠 WEBCAM) 분기
      // Why([H-07]): capabilities 조회 예외 시 PREPARING 영구 고착을 차단한다.
      let faceCap;
      try {
        faceCap = await api.getKioskFaceCapabilities();
      } catch (capErr) {
        if (effectCancelled) return;
        console.warn('[DispenserFaceCapture] getKioskFaceCapabilities failed:', capErr);
        setErrorDetail('안면 카메라 설정을 불러오지 못했습니다. 다시 시도하거나 카운터에 문의해 주세요.');
        setStatus('TIMEOUT');
        return;
      }
      if (effectCancelled) return;

      // Why([H-02]): 순수 웹캠 정책 매장에서 getUserMedia 미지원 시 하이크비전으로 폴스루하지 않는다.
      if (isKioskWebcamPolicy(faceCap)) {
        if (!shouldUseKioskWebcam(faceCap) || !isKioskWebcamBrowserSupported()) {
          setErrorDetail('현재 브라우저 환경에서는 USB 웹캠을 사용할 수 없습니다. 키오스크 전용 앱 또는 카운터에 문의해 주세요.');
          setStatus('TIMEOUT');
          return;
        }

        let stream: MediaStream;
        try {
          stream = await openKioskWebcamStream();
        } catch {
          if (effectCancelled) return;
          setErrorDetail('USB 웹캠 카메라에 연결할 수 없습니다. 다시 시도하거나 카운터에 문의해 주세요.');
          setStatus('TIMEOUT');
          return;
        }
        if (effectCancelled) {
          stopKioskMediaStream(stream);
          return;
        }

        webcamStreamRef.current = stream;
        setKioskWebcamActive(true);
        setStatus('SCANNING');
        setRemainingSec(KIOSK_WEBCAM_AUTO_CAPTURE_SEC);

        let snapped = false;
        const snapNow = () => {
          if (snapped || effectCancelled) return;
          const cleanB64 = captureWebcamFrameJpegBase64(webcamVideoRef.current);
          if (!cleanB64) return;
          snapped = true;
          if (countdownTimer !== null) {
            window.clearInterval(countdownTimer);
            countdownTimer = null;
          }
          stopWebcamLocal();
          setPreviewSrc(`data:image/jpeg;base64,${cleanB64}`);
          setStatus('VALIDATING');

          // Why([H-02]): 무검증 프레임을 그대로 결제 단계로 넘기면 카드 승인 후 단말기/엔진 등록 실패로
          // VAN 망취소(유령 결제)가 유발되므로, 결제 진입 전 AI 엔진으로 얼굴 검출·품질·위변조를 사전 검증한다.
          const sessionId =
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : `kiosk-daily-${Date.now()}`;
          void api
            .identifyWebcamFrame({
              imageBase64: cleanB64,
              clientSessionId: sessionId,
              signal: captureAbortCtrl.signal,
            })
            .then((checkRes) => {
              if (effectCancelled) return;
              const verdict = evaluateDispenserWebcamFaceCheck(checkRes);
              if (!verdict.ok) {
                void api.writeKioskLog(
                  'DISPENSER_FACE_CAPTURE_FAIL',
                  `일일권 웹캠 사전검증 실패 (prod=${productName}, attempt=${attemptKey + 1}): ${verdict.reason}`,
                  'DAILY_GUEST'
                );
                setPreviewSrc('');
                setErrorDetail(verdict.reason || '얼굴이 선명하게 인식되지 않았습니다. 정면을 바라보고 다시 촬영해 주세요.');
                setStatus('TIMEOUT');
                return;
              }
              setStatus('CAPTURED');
              proceedTimer = window.setTimeout(() => {
                if (!effectCancelled) {
                  onCapturedRef.current(cleanB64);
                }
              }, 300);
            })
            .catch((err: unknown) => {
              if (effectCancelled) return;
              const errMsg =
                err instanceof Error && err.message
                  ? err.message
                  : '안면 인식 서버 확인 중 오류가 발생했습니다. 다시 시도하거나 카운터에 문의해 주세요.';
              void api.writeKioskLog(
                'DISPENSER_FACE_CAPTURE_FAIL',
                `일일권 웹캠 사전검증 통신 오류 (prod=${productName}, attempt=${attemptKey + 1}): ${errMsg}`,
                'DAILY_GUEST'
              );
              setPreviewSrc('');
              setErrorDetail(errMsg);
              setStatus('TIMEOUT');
            });
        };
        webcamSnapFnRef.current = snapNow;

        let secLeft = KIOSK_WEBCAM_AUTO_CAPTURE_SEC;
        countdownTimer = window.setInterval(() => {
          if (effectCancelled || snapped) return;
          secLeft -= 1;
          if (secLeft <= 0) {
            setRemainingSec(0);
            snapNow();
            if (!snapped) {
              retrySnapTimer = window.setTimeout(() => {
                retrySnapTimer = null;
                if (effectCancelled || snapped) return;
                snapNow();
                if (!snapped) {
                  stopWebcamLocal();
                  setErrorDetail('웹캠 영상이 준비되지 않았습니다. 아래 [다시 촬영] 버튼을 눌러 주세요.');
                  setStatus('TIMEOUT');
                }
              }, 500);
            }
            if (countdownTimer !== null) {
              window.clearInterval(countdownTimer);
              countdownTimer = null;
            }
            return;
          }
          setRemainingSec(secLeft);
        }, 1000);
        return;
      }

      // MemberRegister 표준: 단말기 안면 캡처 단일 세션 Long-polling 대기 수신 (최대 25초, Trap 7 이중 호출·StrictMode cancel 충돌 원천 방어)
      captureStarted = true;
      setStatus('SCANNING');
      setRemainingSec(MAX_CAPTURE_WAIT_SEC);

      countdownTimer = window.setInterval(() => {
        setRemainingSec((prev) => {
          if (prev <= 1) {
            if (countdownTimer !== null) {
              window.clearInterval(countdownTimer);
              countdownTimer = null;
            }
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      try {
        const res = await api.detectFaceCamera(
          undefined,
          captureAbortCtrl.signal,
          (MAX_CAPTURE_WAIT_SEC + 2) * 1000
        );
        captureFinished = true;
        if (countdownTimer !== null) {
          window.clearInterval(countdownTimer);
          countdownTimer = null;
        }
        if (effectCancelled || res.aborted) return;

        if (res.detected && res.imageBase64) {
          const cleanB64 = res.imageBase64.includes(',')
            ? res.imageBase64.split(',')[1]
            : res.imageBase64;
          setPreviewSrc(`data:image/jpeg;base64,${cleanB64}`);
          setStatus('CAPTURED');
          // CaptureFaceData가 JPEG을 반환한 시점에 단말기는 이미 일반 모드로 복귀했으므로 중복 cancel-capture 생략
          proceedTimer = window.setTimeout(() => {
            if (!effectCancelled) {
              onCapturedRef.current(cleanB64);
            }
          }, 300);
          return;
        }

        void api.writeKioskLog(
          'DISPENSER_FACE_CAPTURE_FAIL',
          res.networkError
            ? `일일권 선촬영 단말기 통신/설정 오류 (prod=${productName}, attempt=${attemptKey + 1})`
            : `일일권 선촬영 안면 미검출/타임아웃 (prod=${productName}, attempt=${attemptKey + 1})`,
          'DAILY_GUEST'
        );
        setErrorDetail(
          res.networkError
            ? '안면인식 단말기와 통신할 수 없습니다. 잠시 후 다시 시도하거나 카운터에 문의해 주세요.'
            : '얼굴이 감지되지 않았습니다. 단말기 카메라 정면에 서서 다시 시도해 주세요.'
        );
        setStatus('TIMEOUT');
        api.cancelFaceCaptureMode().catch((cancelErr) => {
          console.warn('[DispenserFaceCapture] Timeout cancelFaceCaptureMode failed:', cancelErr);
        });
      } catch (err) {
        captureFinished = true;
        if (countdownTimer !== null) {
          window.clearInterval(countdownTimer);
          countdownTimer = null;
        }
        if (effectCancelled) return;
        const msg =
          err instanceof Error
            ? `단말기 안면 촬영 통신 오류: ${err.message}`
            : '단말기 안면 촬영 통신 오류가 발생했습니다.';
        void api.writeKioskLog(
          'DISPENSER_FACE_CAPTURE_FAIL',
          `일일권 선촬영 통신 예외 (prod=${productName}, attempt=${attemptKey + 1}): ${msg}`,
          'DAILY_GUEST'
        );
        setErrorDetail(msg);
        setStatus('TIMEOUT');
        api.cancelFaceCaptureMode().catch((cancelErr) => {
          console.warn('[DispenserFaceCapture] Error cancelFaceCaptureMode failed:', cancelErr);
        });
      }
    };

    // React.StrictMode 개발 이중 마운트(0~1ms 언마운트) 시 물리 단말기 cancel-capture 경합 원천 차단
    startTimer = window.setTimeout(() => {
      void runCapture();
    }, 40);

    return () => {
      if (skipCancelFnRef.current === cancelCurrentSession) {
        skipCancelFnRef.current = null;
      }
      if (skipProceedTimerRef.current) {
        window.clearTimeout(skipProceedTimerRef.current);
        skipProceedTimerRef.current = null;
      }
      cancelCurrentSession();
    };
  }, [attemptKey]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        background: 'rgba(15, 23, 42, 0.54)',
        backdropFilter: 'blur(5px)',
        WebkitBackdropFilter: 'blur(5px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 24px 90px 24px',
        boxSizing: 'border-box',
        zIndex: 9050,
      }}
    >
      <div
        style={{
          width: '940px',
          maxWidth: 'calc(var(--kiosk-vw, 100vw) - 48px)',
          overflow: 'hidden',
          borderRadius: '40px',
          border: '1.5px solid var(--kiosk-border, #DDD8CA)',
          backgroundColor: '#ffffff',
          boxShadow: '0 30px 90px rgba(0, 0, 0, 0.3)',
          animation: 'fadeUp 0.24s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1.5px solid var(--kiosk-border, #DDD8CA)',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            padding: '32px 40px',
            gap: '20px',
          }}
        >
          <div>
            <span
              style={{
                display: 'inline-block',
                padding: '7px 18px',
                borderRadius: '999px',
                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                border: '1.5px solid #34d399',
                fontSize: '20px',
                fontWeight: 900,
                color: 'var(--kiosk-primary, #143B2E)',
              }}
            >
              결제 전 1단계 · 일일권 임시 안면 촬영
            </span>
            <h2
              style={{
                margin: '12px 0 0 0',
                fontSize: '36px',
                fontWeight: 950,
                color: 'var(--kiosk-ink, #0F241D)',
                letterSpacing: '-0.9px',
                lineHeight: 1.2,
              }}
            >
              {productName} ({basketCount}회 · {price.toLocaleString()}원)
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="취소"
            style={{
              width: '64px',
              height: '64px',
              borderRadius: '50%',
              border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
              background: '#ffffff',
              color: 'var(--kiosk-ink-mid, #2E3A35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <X size={32} strokeWidth={2.6} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '44px 44px 40px 44px',
            textAlign: 'center',
            gap: '30px',
          }}
        >
          <div
            style={{
              position: 'relative',
              width: '300px',
              height: '300px',
              borderRadius: '50%',
              border: `6px solid ${status === 'TIMEOUT' ? '#f59e0b' : '#10b981'}`,
              background: status === 'TIMEOUT' ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-mint-wash, #F0F7F3)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              boxShadow:
                status === 'TIMEOUT'
                  ? 'inset 0 4px 16px rgba(217, 119, 6, 0.1), 0 14px 36px rgba(245, 158, 11, 0.2)'
                  : 'inset 0 4px 16px rgba(15, 23, 42, 0.06), 0 14px 36px rgba(16, 185, 129, 0.22)',
            }}
          >
            {previewSrc ? (
              <img
                src={previewSrc}
                alt="촬영된 안면"
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : kioskWebcamActive ? (
              <>
                <video
                  ref={webcamVideoRef}
                  autoPlay
                  playsInline
                  muted
                  data-testid="dispenser-daily-webcam-video"
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                    transform: 'scaleX(-1)',
                  }}
                />
                {status === 'SCANNING' && (
                  <span
                    style={{
                      position: 'absolute',
                      bottom: '16px',
                      display: 'inline-block',
                      padding: '6px 18px',
                      borderRadius: '999px',
                      background: 'rgba(5, 150, 105, 0.92)',
                      color: '#ffffff',
                      fontSize: '22px',
                      fontWeight: 950,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {remainingSec}초
                  </span>
                )}
              </>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '14px',
                  padding: '20px',
                }}
              >
                <Camera
                  size={104}
                  strokeWidth={2}
                  style={{ color: status === 'TIMEOUT' ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)' }}
                />
                {status === 'SCANNING' && (
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '8px 22px',
                      borderRadius: '999px',
                      background: 'var(--kiosk-primary, #143B2E)',
                      color: '#ffffff',
                      fontSize: '28px',
                      fontWeight: 950,
                      fontVariantNumeric: 'tabular-nums',
                      letterSpacing: '-0.5px',
                    }}
                  >
                    {remainingSec}초
                  </span>
                )}
              </div>
            )}
            {status === 'CAPTURED' && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'rgba(5, 150, 105, 0.36)',
                }}
              >
                <CheckCircle2 size={96} style={{ color: '#ffffff' }} />
              </div>
            )}
          </div>

          {/* 초대형 핵심 안내 문구 (키오스크 원거리 고가독성) */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
            <h3
              style={{
                margin: 0,
                fontSize: '40px',
                fontWeight: 950,
                color: status === 'TIMEOUT' ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-ink, #0F241D)',
                letterSpacing: '-1px',
                lineHeight: 1.2,
                wordBreak: 'keep-all',
              }}
            >
              {status === 'PREPARING'
                ? '카메라를 준비하고 있습니다...'
                : status === 'VALIDATING'
                  ? '촬영된 얼굴을 확인하고 있습니다...'
                  : status === 'CAPTURED'
                    ? '촬영 완료! 결제 화면으로 이동합니다'
                    : status === 'TIMEOUT'
                      ? '얼굴이 인식되지 않았습니다'
                      : kioskWebcamActive
                        ? '카메라 정면을 바라봐 주세요'
                        : '단말기 카메라 정면을 바라봐 주세요'}
            </h3>
            <p
              style={{
                margin: 0,
                fontSize: '24px',
                fontWeight: 800,
                color: 'var(--kiosk-ink-body, #4D5A54)',
                letterSpacing: '-0.4px',
                wordBreak: 'keep-all',
              }}
            >
              {status === 'TIMEOUT'
                ? '아래 [다시 촬영] 버튼을 눌러 정면에서 다시 찍어 주세요.'
                : status === 'VALIDATING' || status === 'CAPTURED'
                  ? '잠시만 기다려 주세요.'
                  : kioskWebcamActive
                    ? `${remainingSec}초 후 자동 촬영됩니다.`
                    : '얼굴이 인식되면 1초 만에 자동 촬영됩니다.'}
            </p>
            {status === 'SCANNING' && kioskWebcamActive && (
              <button
                type="button"
                data-testid="dispenser-daily-snap-now-btn"
                onClick={() => webcamSnapFnRef.current?.()}
                style={{
                  marginTop: '8px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '10px',
                  borderRadius: '999px',
                  border: 'none',
                  background: 'var(--kiosk-primary, #143B2E)',
                  color: '#ffffff',
                  padding: '14px 32px',
                  fontSize: '22px',
                  fontWeight: 900,
                  cursor: 'pointer',
                  boxShadow: '0 8px 20px rgba(5, 150, 105, 0.3)',
                }}
              >
                <Camera size={22} />
                지금 바로 촬영
              </button>
            )}
          </div>

          <div
            style={{
              width: '100%',
              borderRadius: '28px',
              border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
              background: 'var(--kiosk-sage-bg, #E3F2EA)',
              padding: '26px 32px',
              textAlign: 'left',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <p style={{ margin: 0, fontSize: '25px', fontWeight: 950, color: 'var(--kiosk-primary, #143B2E)', letterSpacing: '-0.5px' }}>
              왜 결제 전에 얼굴을 먼저 촬영하나요?
            </p>
            <p
              style={{
                margin: 0,
                fontSize: '22px',
                fontWeight: 800,
                lineHeight: 1.5,
                color: 'var(--kiosk-primary, #143B2E)',
                wordBreak: 'keep-all',
              }}
            >
              {locationPhrase}에서 얼굴 인증만으로 볼을 바로 받으실 수 있습니다.
              <br />
              촬영된 얼굴은 오늘 영업 종료(자정) 후 자동 삭제됩니다.
            </p>
          </div>

          {status === 'TIMEOUT' && (
            <div
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '20px',
                borderRadius: '26px',
                border: '2px solid #f59e0b',
                background: 'var(--kiosk-amber-soft, #FAF3E8)',
                padding: '22px 28px',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', textAlign: 'left', color: '#824610' }}>
                <ShieldAlert size={34} style={{ color: 'var(--kiosk-amber, #B4691E)', flexShrink: 0 }} />
                <span style={{ fontSize: '22px', fontWeight: 800, lineHeight: 1.4, wordBreak: 'keep-all' }}>
                  {errorDetail || '카메라 정면에 서서 다시 시도해 주세요.'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setAttemptKey((prev) => prev + 1)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '10px',
                  borderRadius: '18px',
                  border: 'none',
                  background: 'var(--kiosk-amber, #B4691E)',
                  padding: '18px 28px',
                  fontSize: '23px',
                  fontWeight: 950,
                  color: '#ffffff',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <RefreshCw size={22} />
                다시 촬영
              </button>
            </div>
          )}

          {isTestStoreMode && status !== 'CAPTURED' && (
            <div
              data-testid="dispenser-test-skip-face-panel"
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
                borderRadius: '22px',
                border: '2px dashed #f59e0b',
                background: 'var(--kiosk-amber-soft, #FAF3E8)',
                padding: '16px 22px',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ textAlign: 'left', minWidth: 0 }}>
                <div style={{ fontSize: '15px', fontWeight: 950, color: 'var(--kiosk-amber-ink, #9A5412)' }}>
                  TEST 사전세팅 모드 전용 (LIVE 개통 시 자동 비노출)
                </div>
                <div style={{ fontSize: '15px', fontWeight: 700, color: '#78350f', marginTop: '2px', wordBreak: 'keep-all' }}>
                  실물 안면단말기 미연결 환경에서 결제·완료 화면을 점검할 수 있습니다.
                </div>
              </div>
              <button
                type="button"
                data-testid="dispenser-test-skip-face-btn"
                onClick={() => {
                  if (!isTestStoreMode) return;
                  // Why([H-02]): 현재 활성 캡처 세션(웹캠 스트림 정지 + 하이크비전 활성 시에만 cancel)을 안전 종료한다.
                  skipCancelFnRef.current?.();
                  setPreviewSrc(`data:image/png;base64,${DEMO_PLACEHOLDER_FACE_B64}`);
                  setStatus('CAPTURED');
                  skipProceedTimerRef.current = window.setTimeout(() => {
                    onCapturedRef.current(DEMO_PLACEHOLDER_FACE_B64);
                  }, 250);
                }}
                style={{
                  borderRadius: '16px',
                  border: 'none',
                  background: 'var(--kiosk-amber, #B4691E)',
                  color: '#ffffff',
                  padding: '14px 22px',
                  fontSize: '19px',
                  fontWeight: 950,
                  cursor: 'pointer',
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                }}
              >
                임시 촬영 건너뛰기 →
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onCancel}
            style={{
              width: '100%',
              borderRadius: '24px',
              border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
              background: '#ffffff',
              padding: '24px 28px',
              fontSize: '26px',
              fontWeight: 950,
              color: 'var(--kiosk-ink-mid, #2E3A35)',
              cursor: 'pointer',
            }}
          >
            이전으로
          </button>
        </div>
      </div>
    </div>
  );
};

export default DispenserDailyFaceCaptureModal;
