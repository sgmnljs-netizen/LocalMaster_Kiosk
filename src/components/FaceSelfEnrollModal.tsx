import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  Delete,
  RefreshCw,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { api, isDemoEnvironment, type Member } from '../services/api';
import { PHONE_AUTO_SUBMIT_DELAY_MS } from '../utils/kioskFlowPolicy';
import { maskDisplayName, maskHp } from '../utils/masking';
import {
  KIOSK_WEBCAM_AUTO_CAPTURE_SEC,
  captureWebcamFrameJpegBase64,
  isKioskWebcamBrowserSupported,
  isKioskWebcamPolicy,
  openKioskWebcamStream,
  shouldUseKioskWebcam,
  stopKioskMediaStream,
} from '../utils/kioskWebcamCapture';

export type FaceSelfEnrollEligibility =
  | 'ELIGIBLE'
  | 'ALREADY_REGISTERED'
  | 'PENDING_SYNC'
  | 'INACTIVE';

export interface SelfEnrollBlockNotice {
  title: string;
  description: string;
  hint: string;
}

/**
 * [SSOT] 키오스크 미등록 회원 1회 한정 셀프 안면등록 자격 판정 (순수 함수)
 * - 기등록(face_registered) 또는 오프라인 대기(face_enroll_pending) 회원은 카메라 기동 전 즉시 차단한다.
 */
export function evaluateMemberFaceSelfEnrollEligibility(
  member: Pick<Member, 'face_registered' | 'face_enroll_pending' | 'use_yn'> | null | undefined
): FaceSelfEnrollEligibility {
  if (!member || member.use_yn === 'N') {
    return 'INACTIVE';
  }
  if (member.face_registered === true) {
    return 'ALREADY_REGISTERED';
  }
  if (member.face_enroll_pending === true) {
    return 'PENDING_SYNC';
  }
  return 'ELIGIBLE';
}

export function canStartSelfEnrollCapture(params: {
  member: Pick<Member, 'face_registered' | 'face_enroll_pending' | 'use_yn'> | null | undefined;
  consentAgreed: boolean;
  isSubmitting: boolean;
}): boolean {
  return (
    evaluateMemberFaceSelfEnrollEligibility(params.member) === 'ELIGIBLE' &&
    params.consentAgreed === true &&
    !params.isSubmitting
  );
}

/**
 * 010- 고정 표시창 기준 뒷 8자리 키패드 입력 정규화.
 * 고객이 습관적으로 '0','1','0'을 선입력한 경우 자동 흡수한다.
 */
export function normalizeSelfEnrollKeypadDigits(currentDigits: string, digit: string): string {
  const cleanCurrent = (currentDigits || '').replace(/[^0-9]/g, '').slice(0, 8);
  const cleanDigit = (digit || '').replace(/[^0-9]/g, '').slice(0, 1);
  if (!cleanDigit || cleanCurrent.length >= 8) {
    return cleanCurrent;
  }
  const next = cleanCurrent + cleanDigit;
  if (next === '010') {
    return '';
  }
  return next.slice(0, 8);
}

export function formatSelfEnrollPhoneDisplay(suffix8: string): string {
  const clean = (suffix8 || '').replace(/[^0-9]/g, '').slice(0, 8);
  if (clean.length <= 4) {
    return clean;
  }
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

export interface SelfEnrollConsentGuideCopy {
  guideBannerText: string;
  checkboxBadgeText: string;
  ctaLabel: string;
  showTermsInvitePulse: boolean;
  showCtaReadyPulse: boolean;
}

/**
 * [SSOT] 기존회원 셀프 안면등록 Stage 2(본인 확인 · PIPA 생체정보 동의) 2-Step 시선 유도 상태 계산 (순수 함수)
 * - 미동의: 동의 버튼 두근두근 펄스 + [여기를 터치!] 배지 + 하단 버튼에 선행 동의 안내 문구
 * - 동의 완료: 동의 펄스 정지 + [동의 완료] 배지 + 하단 [안면 촬영 시작] CTA 펄스 릴레이
 */
export function resolveSelfEnrollConsentGuideState(params: {
  consentAgreed: boolean;
  consentNudgeActive: boolean;
  lang: 'KO' | 'EN';
}): SelfEnrollConsentGuideCopy {
  const { consentAgreed, consentNudgeActive, lang } = params;
  if (consentAgreed) {
    return {
      guideBannerText:
        lang === 'EN'
          ? 'Consent confirmed — tap Start Face Capture below.'
          : '동의 완료! 이제 아래 [안면 촬영 시작] 버튼을 눌러주세요.',
      checkboxBadgeText: lang === 'EN' ? 'Agreed' : '동의 완료',
      ctaLabel: lang === 'EN' ? 'Start Face Capture' : '안면 촬영 시작',
      showTermsInvitePulse: false,
      showCtaReadyPulse: true,
    };
  }
  return {
    guideBannerText: consentNudgeActive
      ? lang === 'EN'
        ? 'Please tap the green consent box below first to start capture!'
        : '먼저 아래 초록색 동의 버튼을 터치하셔야 촬영을 시작할 수 있습니다!'
      : lang === 'EN'
        ? 'Step 2 · Tap the green box below to agree, then start capture.'
        : '먼저 아래 초록색 버튼을 터치해 동의해 주세요',
    checkboxBadgeText: lang === 'EN' ? 'Tap here!' : '여기를 터치!',
    ctaLabel:
      lang === 'EN'
        ? 'Tap Consent Above First'
        : '위 동의 버튼을 먼저 터치해 주세요',
    showTermsInvitePulse: true,
    showCtaReadyPulse: false,
  };
}

export function resolveSelfEnrollBlockNotice(
  reason: 'ALREADY_REGISTERED' | 'PENDING_SYNC'
): SelfEnrollBlockNotice {
  if (reason === 'PENDING_SYNC') {
    return {
      title: '안면 등록이 동기화 대기 중입니다',
      description:
        '이미 안면 촬영이 접수되어 단말기 동기화를 기다리고 있습니다. 잠시 후 다시 이용해 주세요.',
      hint: '장시간 인식이 되지 않으면 프런트 데스크에 문의해 주세요.',
    };
  }
  return {
    title: '이미 안면이 등록된 회원입니다',
    description:
      '보안 정책상 키오스크에서는 기존 안면 정보를 변경·재등록할 수 없습니다.',
    hint: '안면 변경 및 재등록은 프런트 데스크 또는 골포스 앱(마이페이지 > 안면 등록)을 이용해 주세요.',
  };
}

interface FaceSelfEnrollModalProps {
  lang: 'KO' | 'EN';
  onComplete: (info: { queued: boolean }) => void;
  onCancel: () => void;
  onGoToSignUp?: () => void;
}

type EnrollStage =
  | 'PHONE_INPUT'
  | 'BLOCKED_EXISTING'
  | 'CONFIRM_CONSENT'
  | 'CAPTURING'
  | 'RESULT';

type CapturePhase = 'PREPARING' | 'SCANNING' | 'ENROLLING' | 'FAILED';

const MAX_CAPTURE_WAIT_SEC = 25;
const RESULT_AUTO_CLOSE_SEC = 6;
const DEMO_PLACEHOLDER_FACE_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

export const FaceSelfEnrollModal: React.FC<FaceSelfEnrollModalProps> = ({
  lang,
  onComplete,
  onCancel,
  onGoToSignUp,
}) => {
  const [stage, setStage] = useState<EnrollStage>('PHONE_INPUT');
  const [phoneDigits, setPhoneDigits] = useState<string>('');
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [showSignUpShortcut, setShowSignUpShortcut] = useState<boolean>(false);
  const [duplicateCandidates, setDuplicateCandidates] = useState<Member[] | null>(null);

  const [targetMember, setTargetMember] = useState<Member | null>(null);
  const [blockReason, setBlockReason] = useState<'ALREADY_REGISTERED' | 'PENDING_SYNC'>(
    'ALREADY_REGISTERED'
  );
  const [consentAgreed, setConsentAgreed] = useState<boolean>(false);
  const [consentNudgeActive, setConsentNudgeActive] = useState<boolean>(false);
  const [consentNudgeTick, setConsentNudgeTick] = useState<number>(0);

  const [capturePhase, setCapturePhase] = useState<CapturePhase>('PREPARING');
  const [remainingSec, setRemainingSec] = useState<number>(MAX_CAPTURE_WAIT_SEC);
  const [previewSrc, setPreviewSrc] = useState<string>('');
  const [captureAttemptKey, setCaptureAttemptKey] = useState<number>(0);
  const [captureError, setCaptureError] = useState<string>('');
  const [kioskWebcamActive, setKioskWebcamActive] = useState<boolean>(false);

  const [resultInfo, setResultInfo] = useState<{
    queued: boolean;
    message: string;
  } | null>(null);
  const [resultCountdown, setResultCountdown] = useState<number>(RESULT_AUTO_CLOSE_SEC);

  const autoSubmitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const consentNudgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAutoSubmittedRef = useRef<string | null>(null);
  const lookupSeqRef = useRef<number>(0);
  const isSubmittingRef = useRef<boolean>(false);
  const webcamVideoRef = useRef<HTMLVideoElement | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const webcamSnapFnRef = useRef<(() => void) | null>(null);
  const hasClosedRef = useRef<boolean>(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const resultQueuedRef = useRef<boolean>(false);
  resultQueuedRef.current = Boolean(resultInfo?.queued);

  const triggerCompleteOnce = useCallback(() => {
    if (hasClosedRef.current) return;
    hasClosedRef.current = true;
    onCompleteRef.current({ queued: resultQueuedRef.current });
  }, []);

  // 능동 통신/촬영 진행 중에만 키오스크 전역 유휴 타이머 연장 (remainingSec===0 또는 사용자 대기 화면에서는 미발송)
  // Why: 숫자 remainingSec를 deps에 직접 넣으면 1초마다 10초 인터벌이 리셋되므로 boolean 파생값으로 고정한다.
  const hasScanCountdown = remainingSec > 0;
  useEffect(() => {
    const isActiveWork =
      isSearching ||
      (stage === 'CAPTURING' &&
        (capturePhase === 'PREPARING' ||
          (capturePhase === 'SCANNING' && hasScanCountdown) ||
          capturePhase === 'ENROLLING'));
    if (!isActiveWork) return;
    // Why([M-10]): 80~90초 유휴 경계에서 자동조회·촬영 진입 시 10초 첫 인터벌 전에 강제 종료되지 않도록 즉시 1회 선행 연장한다.
    window.dispatchEvent(new Event('keydown'));
    const keepAlive = window.setInterval(() => {
      window.dispatchEvent(new Event('keydown'));
    }, 10000);
    return () => window.clearInterval(keepAlive);
  }, [isSearching, stage, capturePhase, hasScanCountdown]);

  const clearConsentNudge = useCallback(() => {
    if (consentNudgeTimerRef.current) {
      clearTimeout(consentNudgeTimerRef.current);
      consentNudgeTimerRef.current = null;
    }
    setConsentNudgeActive(false);
  }, []);

  const triggerConsentNudge = useCallback(() => {
    if (consentNudgeTimerRef.current) {
      clearTimeout(consentNudgeTimerRef.current);
      consentNudgeTimerRef.current = null;
    }
    setConsentNudgeActive(true);
    setConsentNudgeTick((prev) => prev + 1);
    consentNudgeTimerRef.current = setTimeout(() => {
      consentNudgeTimerRef.current = null;
      setConsentNudgeActive(false);
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (consentNudgeTimerRef.current) {
        clearTimeout(consentNudgeTimerRef.current);
        consentNudgeTimerRef.current = null;
      }
    };
  }, []);

  const applyResolvedMember = useCallback((member: Member) => {
    setTargetMember(member);
    setDuplicateCandidates(null);
    setErrorMsg('');
    setShowSignUpShortcut(false);
    setConsentAgreed(false);
    clearConsentNudge();

    const eligibility = evaluateMemberFaceSelfEnrollEligibility(member);
    if (eligibility === 'ALREADY_REGISTERED') {
      setBlockReason('ALREADY_REGISTERED');
      setStage('BLOCKED_EXISTING');
      return;
    }
    if (eligibility === 'PENDING_SYNC') {
      setBlockReason('PENDING_SYNC');
      setStage('BLOCKED_EXISTING');
      return;
    }
    if (eligibility === 'INACTIVE') {
      setErrorMsg(
        '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.'
      );
      setTargetMember(null);
      setStage('PHONE_INPUT');
      return;
    }
    setStage('CONFIRM_CONSENT');
  }, []);

  const executeMemberLookup = useCallback(
    async (rawQuery: string) => {
      const cleanQuery = rawQuery.trim();
      if (!cleanQuery) return;
      const mySeq = ++lookupSeqRef.current;
      setIsSearching(true);
      setErrorMsg('');
      setShowSignUpShortcut(false);
      try {
        const found = await api.getMember(cleanQuery);
        if (lookupSeqRef.current !== mySeq) return;
        if (!found) {
          setErrorMsg(
            lang === 'EN'
              ? 'No member found with this phone number.'
              : '등록된 회원 정보를 찾을 수 없습니다. 번호를 확인하거나 신규 회원가입을 진행해 주세요.'
          );
          setShowSignUpShortcut(true);
          return;
        }
        applyResolvedMember(found);
      } catch (err: unknown) {
        if (lookupSeqRef.current !== mySeq) return;
        const lookupErr = err as {
          status?: number;
          inactive?: boolean;
          duplicate?: boolean;
          networkError?: boolean;
          message?: string;
          candidates?: Member[];
        } | null;
        if (lookupErr?.duplicate && Array.isArray(lookupErr.candidates) && lookupErr.candidates.length > 0) {
          setDuplicateCandidates(lookupErr.candidates);
          setErrorMsg('');
          return;
        }
        if (lookupErr?.status === 403 || lookupErr?.inactive) {
          setErrorMsg(
            lookupErr.message ||
              '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.'
          );
          return;
        }
        if (lookupErr?.status === 503 || lookupErr?.networkError) {
          setErrorMsg(
            lookupErr.message ||
              '서버와 통신이 원활하지 않습니다. 잠시 후 다시 시도하거나 프런트 데스크에 문의해 주세요.'
          );
          return;
        }
        setErrorMsg(
          lookupErr?.message || '회원 조회 중 오류가 발생했습니다. 휴대폰 번호 8자리를 확인해 주세요.'
        );
      } finally {
        if (lookupSeqRef.current === mySeq) {
          setIsSearching(false);
        }
      }
    },
    [applyResolvedMember, lang]
  );

  // 뒷 8자리 입력 완료 시 400ms 디바운스 자동 조회 (MemberAuth 표준)
  useEffect(() => {
    if (stage !== 'PHONE_INPUT' || duplicateCandidates) return;
    if (phoneDigits.length !== 8) return;
    if (lastAutoSubmittedRef.current === phoneDigits) return;

    autoSubmitTimerRef.current = setTimeout(() => {
      autoSubmitTimerRef.current = null;
      lastAutoSubmittedRef.current = phoneDigits;
      void executeMemberLookup(`010${phoneDigits}`);
    }, PHONE_AUTO_SUBMIT_DELAY_MS);

    return () => {
      if (autoSubmitTimerRef.current) {
        clearTimeout(autoSubmitTimerRef.current);
        autoSubmitTimerRef.current = null;
      }
    };
  }, [phoneDigits, stage, duplicateCandidates, executeMemberLookup]);

  const handleDigitPress = (digit: string) => {
    if (isSearching || phoneDigits.length >= 8) return;
    lastAutoSubmittedRef.current = null;
    setErrorMsg('');
    setShowSignUpShortcut(false);
    setPhoneDigits((prev) => normalizeSelfEnrollKeypadDigits(prev, digit));
  };

  const handleBackspace = () => {
    if (isSearching) return;
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    lastAutoSubmittedRef.current = null;
    setErrorMsg('');
    setShowSignUpShortcut(false);
    setPhoneDigits((prev) => prev.slice(0, -1));
  };

  const handleClearDigits = () => {
    if (isSearching) return;
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    lastAutoSubmittedRef.current = null;
    setErrorMsg('');
    setShowSignUpShortcut(false);
    setPhoneDigits('');
  };

  const handleManualLookup = () => {
    if (isSearching) return;
    if (phoneDigits.length < 8) {
      setErrorMsg('휴대폰 번호 뒷 8자리를 모두 입력해 주세요.');
      return;
    }
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    lastAutoSubmittedRef.current = phoneDigits;
    void executeMemberLookup(`010${phoneDigits}`);
  };

  const handleResetToPhoneInput = () => {
    lookupSeqRef.current += 1;
    setTargetMember(null);
    setDuplicateCandidates(null);
    setConsentAgreed(false);
    clearConsentNudge();
    setErrorMsg('');
    setShowSignUpShortcut(false);
    setPreviewSrc('');
    setCaptureError('');
    setPhoneDigits('');
    lastAutoSubmittedRef.current = null;
    setStage('PHONE_INPUT');
  };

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
      console.warn('[FaceSelfEnrollModal] webcam video.play failed:', playErr);
    });
  }, [kioskWebcamActive]);

  // CAPTURING 단계: 단말기 단일 세션 캡처 (Trap 7 준수: start-capture 생략, detect-face 25s 단독 롱폴링)
  useEffect(() => {
    if (stage !== 'CAPTURING' || !targetMember) return;

    // Why([H-01]): 공유 ref 대신 effect-local boolean으로 격리하여 재시도 시 이전 getUserMedia/타이머가 새 스트림을 덮어쓰는 릭을 차단한다.
    let effectCancelled = false;
    isSubmittingRef.current = false;
    setCapturePhase('PREPARING');
    setRemainingSec(MAX_CAPTURE_WAIT_SEC);
    setPreviewSrc('');
    setCaptureError('');

    let startTimer: number | null = null;
    let countdownTimer: number | null = null;
    let retrySnapTimer: number | null = null;
    let demoTimer: number | null = null;
    let captureStarted = false;
    let captureFinished = false;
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

    const submitFaceImage = async (cleanB64: string) => {
      if (effectCancelled || isSubmittingRef.current) return;
      isSubmittingRef.current = true;
      setCapturePhase('ENROLLING');
      try {
        const res = await api.selfEnrollMemberFace({
          memberNo: targetMember.member_no,
          faceImageBase64: cleanB64,
          biometricConsentAgreed: true,
          signal: captureAbortCtrl.signal,
        });
        if (effectCancelled) return;

        if (res.success) {
          // Why([M-02]): 등록 성공 직후 생체 Base64 미리보기 버퍼 즉시 파기
          setPreviewSrc('');
          setResultInfo({
            queued: res.queued_for_sync,
            message: res.message,
          });
          setResultCountdown(RESULT_AUTO_CLOSE_SEC);
          setStage('RESULT');
          return;
        }

        if (
          res.status === 409 ||
          res.code === 'FACE_ALREADY_REGISTERED' ||
          res.code === 'FACE_ENROLL_PENDING' ||
          res.code === 'FACE_ENROLL_IN_PROGRESS'
        ) {
          setPreviewSrc('');
          setBlockReason(
            res.code === 'FACE_ENROLL_PENDING' || res.code === 'FACE_ENROLL_IN_PROGRESS'
              ? 'PENDING_SYNC'
              : 'ALREADY_REGISTERED'
          );
          setStage('BLOCKED_EXISTING');
          return;
        }

        setPreviewSrc('');
        setCaptureError(
          res.message || '안면 등록에 실패했습니다. 카메라 정면을 바라보고 다시 촬영해 주세요.'
        );
        setCapturePhase('FAILED');
      } catch (submitErr: unknown) {
        // Why(SF-M08/[M-02]): selfEnrollMemberFace 예기치 못한 예외가 runCapture 카메라 catch로 전파되거나 ENROLLING 상태에 영구 고착되지 않도록 격리하며 생체 미리보기도 즉시 파기한다.
        if (!effectCancelled) {
          setPreviewSrc('');
          setCaptureError(
            submitErr instanceof Error && submitErr.message
              ? submitErr.message
              : '안면 등록 처리 중 오류가 발생했습니다. 다시 시도해 주세요.'
          );
          setCapturePhase('FAILED');
        }
      } finally {
        isSubmittingRef.current = false;
      }
    };

    const runCapture = async () => {
      if (effectCancelled) return;

      if (isDemoEnvironment()) {
        setCapturePhase('SCANNING');
        demoTimer = window.setTimeout(() => {
          if (effectCancelled) return;
          setPreviewSrc(`data:image/png;base64,${DEMO_PLACEHOLDER_FACE_B64}`);
          void submitFaceImage(DEMO_PLACEHOLDER_FACE_B64);
        }, 900);
        return;
      }

      // 0) 키오스크 안면 수단(하이크비전 TERMINAL vs USB 웹캠 WEBCAM) 분기
      // Why([H-07]): capabilities 조회 예외 시 PREPARING 상태 영구 고착을 차단한다.
      let faceCap;
      try {
        faceCap = await api.getKioskFaceCapabilities();
      } catch (capErr) {
        if (effectCancelled) return;
        console.warn('[FaceSelfEnrollModal] getKioskFaceCapabilities failed:', capErr);
        setCaptureError('안면 카메라 설정을 확인하지 못했습니다. 다시 시도하거나 프런트 데스크에 문의해 주세요.');
        setCapturePhase('FAILED');
        return;
      }
      if (effectCancelled) return;

      // Why([H-02]): 순수 웹캠 정책 매장에서 getUserMedia 미지원 시 하이크비전으로 폴스루하지 않는다.
      if (isKioskWebcamPolicy(faceCap)) {
        if (!shouldUseKioskWebcam(faceCap) || !isKioskWebcamBrowserSupported()) {
          setCaptureError('현재 브라우저 환경에서는 USB 웹캠 카메라를 사용할 수 없습니다. 키오스크 전용 앱 또는 프런트 데스크를 이용해 주세요.');
          setCapturePhase('FAILED');
          return;
        }

        let stream: MediaStream;
        try {
          stream = await openKioskWebcamStream();
        } catch {
          if (effectCancelled) return;
          setCaptureError('USB 웹캠 카메라에 연결할 수 없습니다. 다시 시도하거나 프런트 데스크에 문의해 주세요.');
          setCapturePhase('FAILED');
          return;
        }
        if (effectCancelled) {
          stopKioskMediaStream(stream);
          return;
        }

        webcamStreamRef.current = stream;
        setKioskWebcamActive(true);
        setCapturePhase('SCANNING');
        setRemainingSec(KIOSK_WEBCAM_AUTO_CAPTURE_SEC);

        let snapped = false;
        const snapNow = () => {
          if (snapped || effectCancelled) return;
          const cleanB64 = captureWebcamFrameJpegBase64(webcamVideoRef.current);
          if (!cleanB64) return;
          snapped = true;
          if (countdownTimer) {
            window.clearInterval(countdownTimer);
            countdownTimer = null;
          }
          stopWebcamLocal();
          setPreviewSrc(`data:image/jpeg;base64,${cleanB64}`);
          void submitFaceImage(cleanB64);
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
                  setCaptureError('웹캠 영상이 준비되지 않았습니다. 다시 촬영해 주세요.');
                  setCapturePhase('FAILED');
                }
              }, 500);
            }
            if (countdownTimer) {
              window.clearInterval(countdownTimer);
              countdownTimer = null;
            }
            return;
          }
          setRemainingSec(secLeft);
        }, 1000);
        return;
      }

      captureStarted = true;
      setCapturePhase('SCANNING');
      setRemainingSec(MAX_CAPTURE_WAIT_SEC);

      countdownTimer = window.setInterval(() => {
        setRemainingSec((prev) => {
          if (prev <= 1) {
            if (countdownTimer) window.clearInterval(countdownTimer);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      try {
        const detectRes = await api.detectFaceCamera(undefined, captureAbortCtrl.signal, (MAX_CAPTURE_WAIT_SEC + 2) * 1000);
        captureFinished = true;
        if (countdownTimer) window.clearInterval(countdownTimer);
        if (effectCancelled || detectRes.aborted) return;

        if (detectRes.detected && detectRes.imageBase64) {
          const cleanB64 = detectRes.imageBase64.includes(',')
            ? detectRes.imageBase64.split(',')[1]
            : detectRes.imageBase64;
          setPreviewSrc(`data:image/jpeg;base64,${cleanB64}`);
          // CaptureFaceData가 JPEG을 반환한 시점에 단말기는 이미 인증 모드로 복귀했으므로 cancel-capture 생략
          await submitFaceImage(cleanB64);
          return;
        }

        setCaptureError(
          detectRes.networkError
            ? '안면인식 단말기 통신 오류가 발생했습니다. 다시 시도하거나 프런트 데스크에 문의해 주세요.'
            : '얼굴이 감지되지 않았습니다. 단말기 카메라 정면에 서서 다시 시도해 주세요.'
        );
        setCapturePhase('FAILED');
        api.cancelFaceCaptureMode().catch((err) => {
          console.warn('[FaceSelfEnrollModal] cancelFaceCaptureMode failed after no-face detect:', err);
        });
      } catch {
        captureFinished = true;
        if (countdownTimer) window.clearInterval(countdownTimer);
        if (effectCancelled) return;
        setCaptureError('안면인식 단말기 통신 오류가 발생했습니다. 다시 시도하거나 프런트 데스크에 문의해 주세요.');
        setCapturePhase('FAILED');
        api.cancelFaceCaptureMode().catch((err) => {
          console.warn('[FaceSelfEnrollModal] cancelFaceCaptureMode failed after detect error:', err);
        });
      }
    };

    // React 18 StrictMode double-mount cancel 경합 방지용 40ms 지연 기동 (DispenserDailyFaceCaptureModal 표준)
    startTimer = window.setTimeout(() => {
      void runCapture();
    }, 40);

    return () => {
      effectCancelled = true;
      captureAbortCtrl.abort();
      if (startTimer) window.clearTimeout(startTimer);
      if (countdownTimer) window.clearInterval(countdownTimer);
      if (retrySnapTimer !== null) window.clearTimeout(retrySnapTimer);
      if (demoTimer) window.clearTimeout(demoTimer);
      stopWebcamLocal();
      if (captureStarted && !captureFinished && !isDemoEnvironment()) {
        api.cancelFaceCaptureMode().catch((err) => {
          console.warn('[FaceSelfEnrollModal] cancelFaceCaptureMode failed on cleanup:', err);
        });
      }
    };
  }, [stage, targetMember, captureAttemptKey]);

  // RESULT 단계 6초 자동 닫힘 카운트다운 (StrictMode 안전 분리)
  useEffect(() => {
    if (stage !== 'RESULT') return;
    if (resultCountdown <= 0) {
      triggerCompleteOnce();
      return;
    }
    const timer = window.setTimeout(() => {
      setResultCountdown((prev) => prev - 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [stage, resultCountdown, triggerCompleteOnce]);

  const isEnrollInFlight = stage === 'CAPTURING' && capturePhase === 'ENROLLING';

  const handleCloseAction = () => {
    if (isEnrollInFlight || isSubmittingRef.current) {
      return;
    }
    if (stage === 'RESULT') {
      triggerCompleteOnce();
      return;
    }
    onCancel();
  };

  const blockNotice = resolveSelfEnrollBlockNotice(blockReason);
  const keypadRows = [
    ['1', '2', '3'],
    ['4', '5', '6'],
    ['7', '8', '9'],
  ];

  const isPhoneInputStage = stage === 'PHONE_INPUT';
  const activeWizardStep =
    stage === 'PHONE_INPUT'
      ? 1
      : stage === 'CONFIRM_CONSENT'
        ? 2
        : stage === 'CAPTURING'
          ? 3
          : 0;
  const isPhoneComplete = phoneDigits.length === 8;

  return (
    <div
      data-testid="face-self-enroll-modal"
      data-stage={stage}
      style={{
        width: '100%',
        maxWidth: isPhoneInputStage ? '780px' : '920px',
        backgroundColor: '#FFFFFF',
        borderRadius: '38px',
        padding: isPhoneInputStage ? '38px 40px 36px 40px' : '44px 48px',
        boxShadow: '0 32px 88px rgba(15, 36, 29, 0.30), inset 0 1px 0 #FFFFFF',
        border: '1.5px solid var(--kiosk-border, #DDD8CA)',
        display: 'flex',
        flexDirection: 'column',
        gap: isPhoneInputStage ? '22px' : '24px',
        position: 'relative',
      }}
    >
      {/* 헤더 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', minWidth: 0 }}>
          <div
            style={{
              width: '60px',
              height: '60px',
              borderRadius: '20px',
              background: 'linear-gradient(145deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
              border: '1.5px solid var(--kiosk-accent, #B38E52)',
              boxShadow: '0 8px 20px rgba(15, 36, 29, 0.22)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <ScanFace size={31} strokeWidth={2.2} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h2
                style={{
                  fontSize: '32px',
                  fontWeight: 900,
                  color: 'var(--kiosk-ink, #0F241D)',
                  margin: 0,
                  letterSpacing: '-0.8px',
                }}
              >
                {lang === 'EN' ? 'Self Face Registration' : '안면인식 셀프 등록'}
              </h2>
              <span
                style={{
                  fontSize: '14.5px',
                  fontWeight: 800,
                  color: '#7D5F2E',
                  background: '#F3ECE0',
                  border: '1px solid var(--kiosk-accent-border, #DEC08F)',
                  padding: '4px 12px',
                  borderRadius: '999px',
                  whiteSpace: 'nowrap',
                }}
              >
                {lang === 'EN' ? 'Existing Members · 1st Time' : '기존 미등록 회원 · 최초 1회'}
              </span>
            </div>
            <p style={{ fontSize: '17px', color: '#475569', fontWeight: 600, margin: '4px 0 0 0' }}>
              {lang === 'EN'
                ? 'Look up your phone number to register your face once.'
                : '휴대폰 번호로 본인을 확인하고 안면을 최초 1회 등록합니다.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="face-self-enroll-close-btn"
          disabled={isEnrollInFlight}
          onClick={handleCloseAction}
          aria-label="닫기"
          style={{
            width: '54px',
            height: '54px',
            borderRadius: '999px',
            background: '#f8fafc',
            border: '1.5px solid #e2e8f0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: isEnrollInFlight ? 'not-allowed' : 'pointer',
            opacity: isEnrollInFlight ? 0.45 : 1,
            color: '#334155',
            flexShrink: 0,
          }}
        >
          <X size={26} strokeWidth={2.6} />
        </button>
      </div>

      {/* 미니멀 3단계 진행 표시줄 (번호 조회 · 본인 확인 · 안면 촬영) */}
      {activeWizardStep > 0 && (
        <div
          data-testid="face-self-enroll-step-rail"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '8px',
            padding: '8px',
            borderRadius: '18px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
          }}
        >
          {(lang === 'EN'
            ? [
                { step: 1, no: '01', label: 'Phone Lookup' },
                { step: 2, no: '02', label: 'Verify & Consent' },
                { step: 3, no: '03', label: 'Face Scan' },
              ]
            : [
                { step: 1, no: '01', label: '번호 조회' },
                { step: 2, no: '02', label: '본인 확인' },
                { step: 3, no: '03', label: '안면 촬영' },
              ]
          ).map((item) => {
            const isCurrent = activeWizardStep === item.step;
            const isDone = activeWizardStep > item.step;
            return (
              <div
                key={item.no}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  padding: '9px 12px',
                  borderRadius: '12px',
                  background: isCurrent ? '#ffffff' : 'transparent',
                  border: isCurrent ? '1px solid #cbd5e1' : '1px solid transparent',
                  boxShadow: isCurrent ? '0 3px 8px rgba(15, 23, 42, 0.06)' : 'none',
                }}
              >
                <span
                  style={{
                    width: '24px',
                    height: '24px',
                    borderRadius: '999px',
                    background: isCurrent ? '#064e3b' : isDone ? '#059669' : '#e2e8f0',
                    color: isCurrent || isDone ? '#ffffff' : '#64748b',
                    fontSize: '12px',
                    fontWeight: 900,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontVariantNumeric: 'tabular-nums',
                    flexShrink: 0,
                  }}
                >
                  {isDone ? <Check size={14} strokeWidth={3} /> : item.no}
                </span>
                <span
                  style={{
                    fontSize: '15.5px',
                    fontWeight: isCurrent ? 800 : 700,
                    color: isCurrent ? '#0f172a' : isDone ? '#047857' : '#94a3b8',
                    letterSpacing: '-0.2px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.label}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Stage 1: 휴대폰 번호 뒷 8자리 조회 */}
      {stage === 'PHONE_INPUT' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* 010- 고정 대형 디스플레이 (높이 124px · 52px 등폭 숫자 + 자릿수 카운터) */}
          <div
            style={{
              height: '124px',
              borderRadius: '26px',
              background: isPhoneComplete
                ? 'linear-gradient(180deg, #f0fdf4 0%, #ffffff 100%)'
                : '#ffffff',
              border: isPhoneComplete
                ? '2.5px solid #059669'
                : phoneDigits.length > 0
                  ? '2.5px solid #1e293b'
                  : '2px solid #cbd5e1',
              boxShadow:
                phoneDigits.length > 0
                  ? '0 8px 24px rgba(15, 23, 42, 0.06), inset 0 2px 4px rgba(15, 23, 42, 0.02)'
                  : 'inset 0 2px 6px rgba(15, 23, 42, 0.03)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              padding: '14px 26px 16px 26px',
              gap: '6px',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: '14.5px', fontWeight: 700, color: '#64748b', letterSpacing: '-0.2px' }}>
                {lang === 'EN' ? 'Mobile Number (Last 8 Digits)' : '휴대폰 번호 (010 제외 뒷 8자리)'}
              </span>
              <span
                style={{
                  fontSize: '13.5px',
                  fontWeight: 800,
                  fontVariantNumeric: 'tabular-nums',
                  color: isPhoneComplete ? '#047857' : '#64748b',
                  background: isPhoneComplete ? '#d1fae5' : '#f1f5f9',
                  padding: '3px 11px',
                  borderRadius: '999px',
                }}
              >
                {isPhoneComplete
                  ? lang === 'EN'
                    ? 'Ready (8/8)'
                    : '입력 완료 · 8/8'
                  : `${phoneDigits.length} / 8`}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}>
              <span
                style={{
                  fontSize: '46px',
                  fontWeight: 800,
                  color: '#64748b',
                  fontVariantNumeric: 'tabular-nums',
                  lineHeight: 1,
                }}
              >
                010 -
              </span>
              <span
                data-testid="face-self-enroll-phone-display"
                style={{
                  fontSize: '50px',
                  fontWeight: 900,
                  color: phoneDigits.length > 0 ? '#0f172a' : '#cbd5e1',
                  fontVariantNumeric: 'tabular-nums',
                  letterSpacing: '2.5px',
                  minWidth: '286px',
                  textAlign: 'left',
                  lineHeight: 1,
                }}
              >
                {phoneDigits.length > 0 ? formatSelfEnrollPhoneDisplay(phoneDigits) : '0000-0000'}
              </span>
            </div>
          </div>

          {errorMsg && (
            <div
              data-testid="face-self-enroll-error"
              style={{
                padding: '16px 20px',
                borderRadius: '18px',
                background: '#fff1f2',
                border: '1.5px solid #fecdd3',
                color: '#be123c',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '14px',
                fontSize: '18px',
                fontWeight: 700,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <AlertCircle size={24} style={{ flexShrink: 0 }} />
                <span>{errorMsg}</span>
              </div>
              {showSignUpShortcut && onGoToSignUp && (
                <button
                  type="button"
                  onClick={onGoToSignUp}
                  style={{
                    height: '52px',
                    padding: '0 20px',
                    borderRadius: '999px',
                    background: '#0071e3',
                    color: '#ffffff',
                    border: 'none',
                    fontSize: '17px',
                    fontWeight: 800,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '8px',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  <UserPlus size={18} />
                  <span>신규 회원가입</span>
                </button>
              )}
            </div>
          )}

          {/* 리세스드 트레이 + 황금 비율(1.8:1) Zero-Wobble 3×4 택타일 키패드 */}
          <div
            data-testid="face-self-enroll-keypad-tray"
            style={{
              padding: '16px',
              borderRadius: '28px',
              background: '#EDEAE1',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: '14px',
            }}
          >
            {keypadRows.flat().map((d) => (
              <button
                key={d}
                type="button"
                data-testid={`face-enroll-key-${d}`}
                disabled={isSearching}
                onClick={() => handleDigitPress(d)}
                style={{
                  height: '116px',
                  borderRadius: '22px',
                  background: 'linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)',
                  border: '1px solid rgba(203, 213, 225, 0.92)',
                  fontSize: '44px',
                  fontWeight: 800,
                  color: '#0f172a',
                  cursor: 'pointer',
                  fontVariantNumeric: 'tabular-nums',
                  transform: 'none',
                  boxShadow:
                    'inset 0 1.5px 0 #ffffff, inset 0 -3.5px 0 rgba(15, 23, 42, 0.06), 0 4px 10px rgba(15, 23, 42, 0.05)',
                }}
              >
                {d}
              </button>
            ))}
            <button
              type="button"
              disabled={isSearching}
              onClick={handleClearDigits}
              style={{
                height: '116px',
                borderRadius: '22px',
                background: '#fff1f2',
                border: '1px solid #fecdd3',
                fontSize: '23px',
                fontWeight: 800,
                color: '#be123c',
                cursor: 'pointer',
                transform: 'none',
                boxShadow:
                  'inset 0 1.5px 0 rgba(255, 255, 255, 0.8), inset 0 -3px 0 rgba(190, 18, 60, 0.08), 0 3px 8px rgba(190, 18, 60, 0.04)',
              }}
            >
              전체삭제
            </button>
            <button
              type="button"
              data-testid="face-enroll-key-0"
              disabled={isSearching}
              onClick={() => handleDigitPress('0')}
              style={{
                height: '116px',
                borderRadius: '22px',
                background: 'linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)',
                border: '1px solid rgba(203, 213, 225, 0.92)',
                fontSize: '44px',
                fontWeight: 800,
                color: '#0f172a',
                cursor: 'pointer',
                fontVariantNumeric: 'tabular-nums',
                transform: 'none',
                boxShadow:
                  'inset 0 1.5px 0 #ffffff, inset 0 -3.5px 0 rgba(15, 23, 42, 0.06), 0 4px 10px rgba(15, 23, 42, 0.05)',
              }}
            >
              0
            </button>
            <button
              type="button"
              disabled={isSearching}
              onClick={handleBackspace}
              aria-label="한 글자 지우기"
              style={{
                height: '116px',
                borderRadius: '22px',
                background: '#e2e8f0',
                border: '1px solid #cbd5e1',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#1e293b',
                cursor: 'pointer',
                transform: 'none',
                boxShadow:
                  'inset 0 1.5px 0 rgba(255, 255, 255, 0.65), inset 0 -3px 0 rgba(15, 23, 42, 0.08), 0 3px 8px rgba(15, 23, 42, 0.04)',
              }}
            >
              <Delete size={36} strokeWidth={2.4} />
            </button>
          </div>

          <button
            type="button"
            data-testid="face-self-enroll-lookup-btn"
            disabled={isSearching || !isPhoneComplete}
            onClick={handleManualLookup}
            style={{
              height: '88px',
              borderRadius: '999px',
              border: isPhoneComplete && !isSearching ? '1px solid var(--kiosk-accent, #B38E52)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
              background:
                isPhoneComplete && !isSearching
                  ? 'linear-gradient(180deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)'
                  : 'var(--kiosk-recessed, #E7E3D9)',
              color: isPhoneComplete && !isSearching ? 'var(--kiosk-surface-soft, #FAF8F2)' : 'var(--kiosk-ink-sub, #5A6862)',
              fontSize: isPhoneComplete || isSearching ? '26px' : '21px',
              fontWeight: 800,
              cursor: isPhoneComplete && !isSearching ? 'pointer' : 'not-allowed',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '12px',
              letterSpacing: '-0.4px',
              boxShadow:
                isPhoneComplete && !isSearching
                  ? 'inset 0 1.5px 0 rgba(255, 255, 255, 0.16), 0 14px 30px rgba(15, 36, 29, 0.28)'
                  : 'none',
            }}
          >
            <span>
              {isSearching
                ? '회원 조회 중...'
                : isPhoneComplete
                  ? '회원 조회하기'
                  : phoneDigits.length === 0
                    ? '뒷 8자리를 입력하면 자동 조회됩니다'
                    : `남은 ${8 - phoneDigits.length}자리를 입력해 주세요`}
            </span>
            {isPhoneComplete && !isSearching && (
              <ArrowRight size={25} strokeWidth={2.8} style={{ color: '#fcd34d' }} />
            )}
          </button>

          {/* 가족 공용 번호 다중 후보 선택 오버레이 (Why A2-L01: 부모 zIndex:9000 스택 탈출 및 전역 차단/점검 99997+ 아래 99996 정렬) */}
          {duplicateCandidates && duplicateCandidates.length > 0 && (() => {
            let portalZoom = 1;
            try {
              const containerEl = typeof document !== 'undefined' ? (document.querySelector('.kiosk-container') as HTMLElement | null) : null;
              const inlineZoom = containerEl?.style?.zoom ? parseFloat(containerEl.style.zoom) : NaN;
              const savedZoom = typeof localStorage !== 'undefined' ? parseFloat(localStorage.getItem('kiosk_zoom_scale') || '1') : 1;
              portalZoom =
                Number.isFinite(inlineZoom) && inlineZoom > 0
                  ? inlineZoom
                  : Number.isFinite(savedZoom) && savedZoom > 0
                    ? savedZoom
                    : 1;
            } catch {
              portalZoom = 1;
            }
            const dupNode = (
              <div
                data-testid="face-self-enroll-duplicate-modal"
                style={{
                  position: 'fixed',
                  inset: 0,
                  backgroundColor: 'rgba(15, 23, 42, 0.55)',
                  backdropFilter: 'blur(8px)',
                  zoom: portalZoom,
                  zIndex: 99996,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '32px',
                }}
              >
                <div
                  style={{
                    width: '100%',
                    maxWidth: '700px',
                    backgroundColor: '#ffffff',
                    borderRadius: '34px',
                    padding: '36px 40px',
                    boxShadow: '0 24px 60px rgba(0, 0, 0, 0.28)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '20px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ fontSize: '28px', fontWeight: 900, color: '#0f172a', margin: 0 }}>
                      본인 계정을 선택해 주세요
                    </h3>
                    <button
                      type="button"
                      onClick={() => setDuplicateCandidates(null)}
                      style={{
                        width: '48px',
                        height: '48px',
                        borderRadius: '999px',
                        background: '#f1f5f9',
                        border: 'none',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={24} />
                    </button>
                  </div>
                  <p style={{ fontSize: '18px', color: '#475569', margin: 0, fontWeight: 600 }}>
                    동일한 휴대폰 번호로 등록된 회원이 여러 명 있습니다.
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {duplicateCandidates.map((cand) => (
                      <button
                        key={cand.member_no}
                        type="button"
                        onClick={() => {
                          setDuplicateCandidates(null);
                          void executeMemberLookup(cand.member_no);
                        }}
                        style={{
                          minHeight: '84px',
                          padding: '16px 24px',
                          borderRadius: '22px',
                          background: '#f8fafc',
                          border: '2px solid #cbd5e1',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                          <UserCheck size={28} style={{ color: '#059669' }} />
                          <div>
                            <div style={{ fontSize: '24px', fontWeight: 900, color: '#0f172a' }}>
                              {maskDisplayName(cand.masked_name || cand.member_name)} 회원님
                            </div>
                            <div style={{ fontSize: '17px', color: '#64748b', fontWeight: 600 }}>
                              {maskHp(cand.hp)}
                            </div>
                          </div>
                        </div>
                        <ArrowRight size={24} style={{ color: '#059669' }} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
            return typeof document !== 'undefined' ? createPortal(dupNode, document.body) : dupNode;
          })()}
        </div>
      )}

      {/* Stage 1-B: 이미 등록된 / 대기 중인 회원 선제 차단 */}
      {stage === 'BLOCKED_EXISTING' && (
        <div
          data-testid="face-self-enroll-blocked-view"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: '22px',
            padding: '24px 12px 8px',
          }}
        >
          <div
            style={{
              width: '104px',
              height: '104px',
              borderRadius: '999px',
              background: '#fffbeb',
              border: '2px solid #fcd34d',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ShieldAlert size={52} strokeWidth={2.2} style={{ color: '#d97706' }} />
          </div>

          {targetMember && (
            <div
              style={{
                fontSize: '22px',
                fontWeight: 800,
                color: '#334155',
                background: '#f8fafc',
                border: '1.5px solid #e2e8f0',
                padding: '10px 24px',
                borderRadius: '999px',
              }}
            >
              {maskDisplayName(targetMember.masked_name || targetMember.member_name)} 회원님 ({maskHp(targetMember.hp)})
            </div>
          )}

          <h3 style={{ fontSize: '34px', fontWeight: 900, color: '#0f172a', margin: 0 }}>
            {blockNotice.title}
          </h3>
          <p
            style={{
              fontSize: '21px',
              color: '#334155',
              fontWeight: 600,
              lineHeight: 1.5,
              margin: 0,
              maxWidth: '720px',
              wordBreak: 'keep-all',
            }}
          >
            {blockNotice.description}
          </p>
          <div
            style={{
              width: '100%',
              padding: '20px 24px',
              borderRadius: '22px',
              background: '#f8fafc',
              border: '1.5px solid #cbd5e1',
              fontSize: '19px',
              fontWeight: 700,
              color: '#0f172a',
              wordBreak: 'keep-all',
            }}
          >
            {blockNotice.hint}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', width: '100%', marginTop: '8px' }}>
            <button
              type="button"
              onClick={handleResetToPhoneInput}
              style={{
                height: '82px',
                borderRadius: '999px',
                background: '#f1f5f9',
                border: '1.5px solid #cbd5e1',
                color: '#1e293b',
                fontSize: '22px',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              다른 번호 조회
            </button>
            <button
              type="button"
              onClick={onCancel}
              style={{
                height: '82px',
                borderRadius: '999px',
                background: '#0f172a',
                border: 'none',
                color: '#ffffff',
                fontSize: '22px',
                fontWeight: 900,
                cursor: 'pointer',
              }}
            >
              처음으로 돌아가기
            </button>
          </div>
        </div>
      )}

      {/* Stage 2: 본인 확인 및 PIPA 민감정보(생체정보) 2-Step 시선 유도 필수 동의 */}
      {stage === 'CONFIRM_CONSENT' && targetMember && (() => {
        const consentGuide = resolveSelfEnrollConsentGuideState({
          consentAgreed,
          consentNudgeActive,
          lang,
        });
        const canStartCapture = canStartSelfEnrollCapture({
          member: targetMember,
          consentAgreed,
          isSubmitting: isSubmittingRef.current,
        });
        return (
          <div
            data-testid="face-self-enroll-consent-view"
            style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}
          >
            {/* 본인 정보 확인 카드 (컴팩트 정리) */}
            <div
              style={{
                padding: '18px 24px',
                borderRadius: '24px',
                background: 'linear-gradient(135deg, #f8fafc 0%, #f0fdf4 100%)',
                border: '1.5px solid #86efac',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <div
                  style={{
                    width: '56px',
                    height: '56px',
                    borderRadius: '999px',
                    background: '#059669',
                    color: '#ffffff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <UserCheck size={28} />
                </div>
                <div>
                  <div style={{ fontSize: '28px', fontWeight: 900, color: '#0f172a', lineHeight: 1.15 }}>
                    {maskDisplayName(targetMember.masked_name || targetMember.member_name)} 회원님
                  </div>
                  <div style={{ fontSize: '18px', fontWeight: 700, color: '#475569', marginTop: '2px' }}>
                    {maskHp(targetMember.hp)}
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: '15px',
                  fontWeight: 800,
                  color: '#047857',
                  background: '#ffffff',
                  border: '1.5px solid #6ee7b7',
                  padding: '7px 14px',
                  borderRadius: '999px',
                  whiteSpace: 'nowrap',
                }}
              >
                안면 미등록 회원
              </span>
            </div>

            {/* 1회 한정 경고 (1줄 컴팩트 칩) */}
            <div
              style={{
                padding: '12px 18px',
                borderRadius: '16px',
                background: '#fffbeb',
                border: '1.5px solid #fde68a',
                color: '#92400e',
                fontSize: '16px',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                wordBreak: 'keep-all',
              }}
            >
              <ShieldAlert size={20} style={{ flexShrink: 0, color: '#d97706' }} />
              <span>
                본인 계정이 맞는지 확인해 주세요. 안면 등록은 최초 1회만 가능하며, 등록 이후 키오스크에서 변경할 수 없습니다.
              </span>
            </div>

            {/* PIPA 민감정보(생체정보) 고지 박스 (법정 4항목 100% 보존 · 가독성 압축) */}
            <div
              style={{
                padding: '16px 22px',
                borderRadius: '20px',
                background: '#f8fafc',
                border: '1.5px solid #e2e8f0',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                fontSize: '15.5px',
                color: '#334155',
                lineHeight: 1.48,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '17px', fontWeight: 900, color: '#0f172a', marginBottom: '2px' }}>
                <ShieldCheck size={20} style={{ color: '#059669' }} />
                <span>민감정보(안면 생체정보) 수집·이용 안내</span>
              </div>
              <div>• <strong>수집 항목</strong>: 안면 촬영 이미지 및 안면 인식 특징 정보</div>
              <div>• <strong>이용 목적</strong>: 무인 키오스크 본인확인, 타석 배정, 매장 출입 및 볼 배급 인증</div>
              <div>• <strong>보유 및 파기</strong>: 회원 탈퇴 또는 안면 등록 해제 요청 시 즉시 영구 파기</div>
              <div>• <strong>동의 거부 권리</strong>: 동의를 거부할 수 있으며, 미등록 시에도 휴대폰 번호·모바일 앱으로 정상 이용 가능합니다.</div>
            </div>

            {/* 2-Step 시선 유도 가이드 배너 */}
            <div
              data-testid="face-self-enroll-consent-guide"
              style={{
                padding: '11px 18px',
                borderRadius: '14px',
                background: consentAgreed
                  ? '#ecfdf5'
                  : consentNudgeActive
                    ? '#fef2f2'
                    : '#f0fdf4',
                border: consentAgreed
                  ? '1.5px solid #6ee7b7'
                  : consentNudgeActive
                    ? '2px solid #f87171'
                    : '1.5px solid #a7f3d0',
                color: consentAgreed
                  ? '#065f46'
                  : consentNudgeActive
                    ? '#b91c1c'
                    : '#047857',
                fontSize: '17.5px',
                fontWeight: 900,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                letterSpacing: '-0.3px',
                transition: 'all 0.2s ease',
              }}
            >
              {consentAgreed ? (
                <CheckCircle2 size={20} strokeWidth={2.6} style={{ flexShrink: 0, color: '#059669' }} />
              ) : (
                <AlertCircle
                  size={20}
                  strokeWidth={2.6}
                  style={{ flexShrink: 0, color: consentNudgeActive ? '#dc2626' : '#059669' }}
                />
              )}
              <span>{consentGuide.guideBannerText}</span>
            </div>

            {/* 1-Tap 필수 동의 체크 버튼 (두근두근 시선 유도 + 미동의 클릭 시 흔들림 강조) */}
            <button
              key={`consent-btn-${consentNudgeTick}`}
              type="button"
              data-testid="face-self-enroll-consent-checkbox"
              aria-pressed={consentAgreed}
              onClick={() => {
                setConsentAgreed((prev) => {
                  const next = !prev;
                  if (next) clearConsentNudge();
                  return next;
                });
              }}
              className={`kiosk-signup-tactile${
                consentGuide.showTermsInvitePulse ? ' kiosk-signup-terms-invite' : ''
              }${consentNudgeActive && !consentAgreed ? ' kiosk-consent-nudge-shake' : ''}`}
              style={{
                minHeight: '92px',
                padding: '18px 24px',
                borderRadius: '24px',
                background: consentAgreed
                  ? '#ecfdf5'
                  : consentNudgeActive
                    ? 'linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%)'
                    : 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)',
                border: consentAgreed
                  ? '2.5px solid #10b981'
                  : consentNudgeActive
                    ? '3px solid #ef4444'
                    : '2.5px solid #059669',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
                cursor: 'pointer',
                textAlign: 'left',
                boxShadow: consentAgreed
                  ? '0 6px 18px rgba(16, 185, 129, 0.14)'
                  : consentNudgeActive
                    ? '0 12px 28px rgba(239, 68, 68, 0.24)'
                    : '0 12px 28px rgba(5, 150, 105, 0.24)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px', minWidth: 0 }}>
                <div
                  key={`self-enroll-check-${consentAgreed ? 'on' : 'off'}`}
                  className={consentAgreed ? 'kiosk-signup-check-pop' : undefined}
                  style={{
                    width: '38px',
                    height: '38px',
                    borderRadius: '11px',
                    background: consentAgreed ? '#059669' : '#ffffff',
                    border: consentAgreed
                      ? '2px solid #059669'
                      : consentNudgeActive
                        ? '2.5px solid #ef4444'
                        : '2.5px solid #059669',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#ffffff',
                    flexShrink: 0,
                    boxShadow: consentAgreed ? '0 4px 12px rgba(5, 150, 105, 0.35)' : 'none',
                  }}
                >
                  {consentAgreed && <Check size={24} strokeWidth={3.4} />}
                </div>
                <span
                  style={{
                    fontSize: '21px',
                    fontWeight: 900,
                    color: consentAgreed ? '#065f46' : consentNudgeActive ? '#991b1b' : '#064e3b',
                    letterSpacing: '-0.4px',
                    wordBreak: 'keep-all',
                  }}
                >
                  [필수] 본인 확인 및 안면 생체정보 수집·이용에 동의합니다.
                </span>
              </div>
              <span
                data-testid="face-self-enroll-consent-badge"
                style={{
                  flexShrink: 0,
                  padding: '8px 16px',
                  borderRadius: '999px',
                  background: consentAgreed
                    ? '#d1fae5'
                    : consentNudgeActive
                      ? '#dc2626'
                      : '#059669',
                  color: consentAgreed ? '#065f46' : '#ffffff',
                  border: consentAgreed ? '1.5px solid #6ee7b7' : 'none',
                  fontSize: '16px',
                  fontWeight: 900,
                  whiteSpace: 'nowrap',
                  boxShadow: consentAgreed ? 'none' : '0 4px 12px rgba(5, 150, 105, 0.32)',
                }}
              >
                {consentAgreed ? `✓ ${consentGuide.checkboxBadgeText}` : consentGuide.checkboxBadgeText}
              </span>
            </button>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.7fr', gap: '16px', marginTop: '2px' }}>
              <button
                type="button"
                onClick={handleResetToPhoneInput}
                style={{
                  height: '84px',
                  borderRadius: '999px',
                  background: '#f1f5f9',
                  border: '1.5px solid #cbd5e1',
                  color: '#334155',
                  fontSize: '22px',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                다른 번호 입력
              </button>
              <button
                type="button"
                data-testid="face-self-enroll-start-capture-btn"
                aria-disabled={!canStartCapture}
                disabled={isSubmittingRef.current}
                onClick={() => {
                  if (!canStartCapture) {
                    if (!consentAgreed) {
                      triggerConsentNudge();
                    }
                    return;
                  }
                  clearConsentNudge();
                  setStage('CAPTURING');
                }}
                className={
                  consentGuide.showCtaReadyPulse && canStartCapture
                    ? 'kiosk-signup-tactile kiosk-signup-cta-ready'
                    : undefined
                }
                style={{
                  height: '84px',
                  borderRadius: '999px',
                  border: canStartCapture ? 'none' : '1.5px solid #cbd5e1',
                  background: canStartCapture
                    ? 'linear-gradient(135deg, #059669 0%, #047857 100%)'
                    : '#e2e8f0',
                  color: canStartCapture ? '#ffffff' : '#475569',
                  fontSize: canStartCapture ? '25px' : '21px',
                  fontWeight: 900,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                  position: 'relative',
                  letterSpacing: '-0.3px',
                  boxShadow: canStartCapture ? '0 14px 32px rgba(5, 150, 105, 0.34)' : 'none',
                }}
              >
                {consentGuide.showCtaReadyPulse && canStartCapture && (
                  <span className="kiosk-signup-cta-shimmer-track" aria-hidden="true" />
                )}
                {canStartCapture ? (
                  <>
                    <Camera size={26} />
                    <span>{consentGuide.ctaLabel}</span>
                    <ArrowRight size={24} strokeWidth={2.8} style={{ color: '#fde68a' }} />
                  </>
                ) : (
                  <span>{consentGuide.ctaLabel}</span>
                )}
              </button>
            </div>
          </div>
        );
      })()}

      {/* Stage 3: 단말기 안면 촬영 및 등록 */}
      {stage === 'CAPTURING' && targetMember && (
        <div
          data-testid="face-self-enroll-capturing-view"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '22px',
            padding: '12px 0',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '640px',
              height: '400px',
              borderRadius: '32px',
              background: 'radial-gradient(circle at 50% 45%, #161E1A 0%, #0A0B0D 100%)',
              border:
                capturePhase === 'FAILED'
                  ? '3px solid #D92D20'
                  : capturePhase === 'ENROLLING'
                    ? '3px solid #22C58B'
                    : '3px solid var(--kiosk-accent, #B38E52)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
              overflow: 'hidden',
              gap: '16px',
            }}
          >
            {previewSrc ? (
              <img
                src={previewSrc}
                alt="안면 촬영 미리보기"
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <>
                {kioskWebcamActive && (
                  <video
                    ref={webcamVideoRef}
                    autoPlay
                    playsInline
                    muted
                    data-testid="face-self-enroll-webcam-video"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      transform: 'scaleX(-1)',
                      opacity: 0.92,
                      zIndex: 1,
                    }}
                  />
                )}
                <div
                  style={{
                    width: '210px',
                    height: '260px',
                    borderRadius: '50%',
                    border:
                      capturePhase === 'FAILED'
                        ? '4px dashed #fb7185'
                        : '4px dashed rgba(56, 189, 248, 0.85)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    position: 'relative',
                    zIndex: 2,
                  }}
                >
                  {!kioskWebcamActive && (
                    <ScanFace
                      size={88}
                      strokeWidth={1.8}
                      style={{ color: capturePhase === 'FAILED' ? '#fb7185' : '#38bdf8' }}
                    />
                  )}
                </div>
                {capturePhase === 'SCANNING' && (
                  <div
                    style={{
                      position: 'absolute',
                      top: '20px',
                      right: '24px',
                      zIndex: 3,
                      background: 'rgba(15, 23, 42, 0.8)',
                      color: '#38bdf8',
                      border: '1px solid rgba(56, 189, 248, 0.45)',
                      padding: '8px 18px',
                      borderRadius: '999px',
                      fontSize: '20px',
                      fontWeight: 900,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {kioskWebcamActive ? `${remainingSec}초 후 자동 촬영` : `${remainingSec}초`}
                  </div>
                )}
              </>
            )}
          </div>

          <div style={{ textAlign: 'center' }}>
            <h3 style={{ fontSize: '28px', fontWeight: 900, color: '#0f172a', margin: '0 0 8px 0' }}>
              {capturePhase === 'PREPARING' && '안면 카메라를 준비하고 있습니다...'}
              {capturePhase === 'SCANNING' && (kioskWebcamActive ? '카메라 정면을 바라봐 주세요' : '안면인식 단말기 카메라 정면을 바라봐 주세요')}
              {capturePhase === 'ENROLLING' && '안면 정보를 안전하게 등록하고 있습니다...'}
              {capturePhase === 'FAILED' && '안면 촬영·등록에 실패했습니다'}
            </h3>
            <p style={{ fontSize: '19px', color: capturePhase === 'FAILED' ? '#be123c' : '#475569', fontWeight: 600, margin: 0 }}>
              {capturePhase === 'FAILED'
                ? captureError
                : '모자·마스크를 벗고 카메라 중앙에 얼굴을 맞춰 주세요.'}
            </p>
          </div>

          <div style={{ display: 'flex', gap: '16px', width: '100%' }}>
            {capturePhase === 'SCANNING' && kioskWebcamActive && (
              <button
                type="button"
                data-testid="face-self-enroll-snap-now-btn"
                onClick={() => webcamSnapFnRef.current?.()}
                style={{
                  flex: 1.4,
                  height: '82px',
                  borderRadius: '999px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #059669 0%, #047857 100%)',
                  color: '#ffffff',
                  fontSize: '23px',
                  fontWeight: 900,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                }}
              >
                <Camera size={24} />
                <span>지금 바로 촬영</span>
              </button>
            )}
            {capturePhase === 'FAILED' && (
              <button
                type="button"
                data-testid="face-self-enroll-retry-btn"
                onClick={() => setCaptureAttemptKey((prev) => prev + 1)}
                style={{
                  flex: 1.4,
                  height: '82px',
                  borderRadius: '999px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #059669 0%, #047857 100%)',
                  color: '#ffffff',
                  fontSize: '23px',
                  fontWeight: 900,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                }}
              >
                <RefreshCw size={24} />
                <span>다시 촬영하기</span>
              </button>
            )}
            <button
              type="button"
              disabled={capturePhase === 'ENROLLING'}
              onClick={handleCloseAction}
              style={{
                flex: 1,
                height: '82px',
                borderRadius: '999px',
                background: '#f1f5f9',
                border: '1.5px solid #cbd5e1',
                color: '#334155',
                fontSize: '22px',
                fontWeight: 800,
                cursor: capturePhase === 'ENROLLING' ? 'not-allowed' : 'pointer',
              }}
            >
              취소하고 나가기
            </button>
          </div>
        </div>
      )}

      {/* Stage 4: 등록 완료 & 6초 자동 초기화 */}
      {stage === 'RESULT' && resultInfo && (
        <div
          data-testid="face-self-enroll-result-view"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: '22px',
            padding: '24px 12px 8px',
          }}
        >
          <div
            style={{
              width: '108px',
              height: '108px',
              borderRadius: '999px',
              background: resultInfo.queued ? '#eff6ff' : '#ecfdf5',
              border: resultInfo.queued ? '2.5px solid #93c5fd' : '2.5px solid #6ee7b7',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <CheckCircle2
              size={56}
              strokeWidth={2.4}
              style={{ color: resultInfo.queued ? '#2563eb' : '#059669' }}
            />
          </div>

          {targetMember && (
            <div
              style={{
                fontSize: '22px',
                fontWeight: 800,
                color: '#065f46',
                background: '#ecfdf5',
                border: '1.5px solid #a7f3d0',
                padding: '10px 26px',
                borderRadius: '999px',
              }}
            >
              {maskDisplayName(targetMember.masked_name || targetMember.member_name)} 회원님
            </div>
          )}

          <h3 style={{ fontSize: '36px', fontWeight: 900, color: '#0f172a', margin: 0 }}>
            {resultInfo.queued ? '안면 촬영이 접수되었습니다' : '안면 등록이 완료되었습니다'}
          </h3>
          <p
            style={{
              fontSize: '21px',
              color: '#334155',
              fontWeight: 600,
              lineHeight: 1.5,
              margin: 0,
              maxWidth: '700px',
              wordBreak: 'keep-all',
            }}
          >
            {resultInfo.message}
          </p>

          <button
            type="button"
            data-testid="face-self-enroll-done-btn"
            onClick={triggerCompleteOnce}
            style={{
              width: '100%',
              maxWidth: '460px',
              height: '86px',
              marginTop: '8px',
              borderRadius: '999px',
              border: 'none',
              background: 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
              color: 'var(--kiosk-surface-soft, #FAF8F2)',
              fontSize: '25px',
              fontWeight: 900,
              cursor: 'pointer',
              boxShadow: '0 12px 28px rgba(15, 36, 29, 0.28)',
            }}
          >
            확인 ({resultCountdown}초)
          </button>
        </div>
      )}
    </div>
  );
};
