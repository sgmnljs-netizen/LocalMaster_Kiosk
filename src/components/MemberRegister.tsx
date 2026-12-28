import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Check, Delete, ShieldAlert, Sparkles, UserPlus, X, Camera, Zap } from 'lucide-react';
import { api, Member } from '../services/api';
import { VirtualKeyboard } from './VirtualKeyboard';
import {
  KIOSK_WEBCAM_AUTO_CAPTURE_SEC,
  captureWebcamFrameJpegBase64,
  isKioskWebcamBrowserSupported,
  isKioskWebcamPolicy,
  openKioskWebcamStream,
  shouldUseKioskWebcam,
  stopKioskMediaStream,
} from '../utils/kioskWebcamCapture';

interface MemberRegisterProps {
  onRegisterSuccess: (member: Member) => void;
  onCancel: () => void;
  faceTerminalEnabled?: boolean;
  lang?: 'KO' | 'EN' | 'ko' | 'en';
  /** 가입 통신(loading) 진행 여부를 부모로 동기화해 하단 내비게이션 바 강제 이탈을 차단한다. */
  onLoadingChange?: (loading: boolean) => void;
}

const DEFAULT_TERMS = {
  KO: {
    privacy_title: "개인정보 수집 및 이용 동의 (필수)",
    privacy_content: `[1. 수집하는 개인정보 항목]
• 필수항목: 이름, 휴대폰 번호, (안면 등록 시) 안면 템플릿 데이터

[2. 수집 및 이용 목적]
• 무인 타석 배정 및 키오스크 본인 확인
• 예약 및 이용 시간 안내 알림톡(SMS) 발송
• 매장 보안 및 부정 이용 방지

[3. 보유 및 이용 기간]
• 회원 탈퇴 시 또는 최종 이용일로부터 1년간 보관 후 즉시 파기

[4. 동의 거부 권리 및 불이익]
• 귀하는 개인정보 수집 동의를 거부할 권리가 있으나, 필수 항목 미동의 시 무인 회원 가입 및 타석 이용이 제한됩니다.`,
    marketing_title: "혜택 및 마케팅 정보 수신 동의 (선택)",
    marketing_content: `[1. 수집 및 이용 목적]
• 할인 쿠폰, 생일 축하 혜택, 이벤트 프로모션 안내
• 신규 레슨 및 매장 대회 안내

[2. 전송 매체]
• 휴대폰 문자메시지(SMS/LMS) 및 카카오 알림톡

[3. 철회 안내]
• 마이페이지 또는 카운터 직원을 통해 언제든지 수신 동의를 철회하실 수 있습니다.`
  },
  EN: {
    privacy_title: "Privacy Policy Agreement (Required)",
    privacy_content: `[1. Collected Personal Information]
• Required: Name, Mobile Phone Number, Face Data (if enrolled)

[2. Purpose of Collection & Use]
• Bay assignment & Kiosk identity verification
• Notification alerts (SMS/Kakao) for reservations & usage time
• Security and fraud prevention

[3. Retention & Usage Period]
• Retained for 1 year from last visit or until account deletion

[4. Right to Refuse]
• You may refuse consent, but Kiosk membership services will be restricted.`,
    marketing_title: "Marketing & Promotional Alerts (Optional)",
    marketing_content: `[1. Purpose]
• Discount coupons, birthday benefits, tournament promotions

[2. Transmission Channel]
• SMS & Mobile messaging

[3. Opt-out]
• You can withdraw consent at any time via My Page or counter staff.`
  }
};

// 🌐 Pure Utility Helper (컴포넌트 외부 배치하여 불필요한 재생성 방지)
export const DEFAULT_REGISTER_PHONE_PREFIX = '010';

export const formatPhoneNumber = (num: string) => {
  const cleaned = num.replace(/[^0-9]/g, '');
  if (cleaned.length <= 3) return cleaned;
  if (cleaned.length <= 7) return `${cleaned.slice(0, 3)}-${cleaned.slice(3)}`;
  return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 7)}-${cleaned.slice(7, 11)}`;
};

export interface RegisterPhoneInputUpdate {
  nextHp: string;
  nextPresetArmed: boolean;
  autoAbsorbed010: boolean;
}

/**
 * 010- 기본 프리셋 + 습관적 '0','1','0' 입력 자동 흡수 + 011/016 구형 번호 백스페이스 수정 호환 순수 함수
 */
export function applyRegisterPhoneDigit(
  currentHp: string,
  rawDigit: string,
  isPresetArmed: boolean
): RegisterPhoneInputUpdate {
  const clean = String(currentHp || '').replace(/[^0-9]/g, '');
  const digit = String(rawDigit || '').replace(/[^0-9]/g, '').slice(0, 1);
  if (!digit || clean.length >= 11) {
    return { nextHp: clean, nextPresetArmed: isPresetArmed, autoAbsorbed010: false };
  }

  const candidate = clean + digit;
  if (isPresetArmed) {
    // 010 기본 입력 상태에서 고객이 습관적으로 0 -> 1 -> 0 을 연속 입력한 경우 1회만 자동 흡수
    if (clean === '01001' && digit === '0') {
      return {
        nextHp: DEFAULT_REGISTER_PHONE_PREFIX,
        nextPresetArmed: false,
        autoAbsorbed010: true,
      };
    }
    if ((clean === '010' && digit === '0') || (clean === '0100' && digit === '1')) {
      return {
        nextHp: candidate,
        nextPresetArmed: true,
        autoAbsorbed010: false,
      };
    }
  }

  return {
    nextHp: candidate.slice(0, 11),
    nextPresetArmed: false,
    autoAbsorbed010: false,
  };
}

export function applyRegisterPhoneBackspace(
  currentHp: string,
  isPresetArmed: boolean
): { nextHp: string; nextPresetArmed: boolean } {
  const clean = String(currentHp || '').replace(/[^0-9]/g, '');
  const nextHp = clean.slice(0, -1);
  if (nextHp.length < 3) {
    return { nextHp, nextPresetArmed: false };
  }
  if (nextHp === DEFAULT_REGISTER_PHONE_PREFIX) {
    return { nextHp, nextPresetArmed: true };
  }
  return {
    nextHp,
    nextPresetArmed: isPresetArmed && nextHp === '0100',
  };
}

export function validateNameForKeyboardAdvance(
  name: string,
  lang: 'KO' | 'EN' | 'ko' | 'en' = 'KO'
): { ok: boolean; errorMsg?: string; cleanName?: string } {
  const normLang = String(lang || 'KO').toUpperCase();
  const trimmedName = String(name || '').trim();
  if (!trimmedName) {
    return {
      ok: false,
      errorMsg: normLang === 'EN' ? 'Please enter your name first.' : '성함을 먼저 입력해 주세요.',
    };
  }
  if (/[ㄱ-ㅎㅏ-ㅣ]/.test(trimmedName)) {
    return {
      ok: false,
      errorMsg:
        normLang === 'EN'
          ? 'Please complete all Korean characters in your name.'
          : '성함의 글자를 끝까지 완성해 주세요. (예: 홍길동)',
    };
  }
  if (trimmedName.length < 2) {
    return {
      ok: false,
      errorMsg:
        normLang === 'EN'
          ? 'Please enter at least 2 characters for your name.'
          : '성함을 2글자 이상 정확히 입력해 주세요.',
    };
  }
  if (trimmedName.length > 50) {
    return {
      ok: false,
      errorMsg: normLang === 'EN' ? 'Name must be 50 characters or less.' : '성함은 50자 이내로 입력해 주세요.',
    };
  }
  if (!/^[가-힣a-zA-Z\s]+$/.test(trimmedName)) {
    return {
      ok: false,
      errorMsg:
        normLang === 'EN'
          ? 'Name can only contain Korean or English letters.'
          : '성함은 한글 또는 영문으로만 입력해 주세요.',
    };
  }
  return { ok: true, cleanName: trimmedName };
}

export type GuidedSignupStage = 'NAME' | 'HP' | 'TERMS' | 'READY' | 'FACE';

export function resolveGuidedSignupStage(state: {
  isNameValid: boolean;
  isHpValid: boolean;
  privacyAgree: boolean;
  isFaceEnrollStep: boolean;
}): GuidedSignupStage {
  if (state.isFaceEnrollStep) return 'FACE';
  if (!state.isNameValid) return 'NAME';
  if (!state.isHpValid) return 'HP';
  if (!state.privacyAgree) return 'TERMS';
  return 'READY';
}

export interface MemberRegisterFormInputs {
  name: string;
  hp: string;
  privacyAgree: boolean;
  lang?: 'KO' | 'EN' | 'ko' | 'en';
}

export interface MemberRegisterValidationResult {
  isValid: boolean;
  errorMsg?: string;
  cleanName?: string;
  cleanHp?: string;
}

/**
 * 회원가입 완료 토스트 상태 판별 (안면 단말기 등록 경고가 없을 때만 성공 녹색 토스트 표시)
 */
export function resolveSignupToastSuccess(
  member?: { face_enroll_warning?: string | boolean | null } | null
): boolean {
  return !member?.face_enroll_warning;
}

export function isValidKoreanMobileHp(rawHp: string): boolean {
  const cleanHp = String(rawHp || '').replace(/[^0-9]/g, '');
  if (cleanHp.startsWith('010')) {
    return /^010\d{8}$/.test(cleanHp);
  }
  return /^01[16789]\d{7,8}$/.test(cleanHp);
}

export function validateMemberRegisterForm(inputs: MemberRegisterFormInputs): MemberRegisterValidationResult {
  const lang = (inputs.lang || 'KO').toUpperCase();
  const trimmedName = (inputs.name || '').trim();
  if (!trimmedName) {
    return { isValid: false, errorMsg: lang === 'EN' ? 'Please enter your name.' : '이름을 입력해 주세요.' };
  }
  if (trimmedName.length < 2) {
    return { isValid: false, errorMsg: lang === 'EN' ? 'Please enter at least 2 characters for your name.' : '이름을 2글자 이상 정확히 입력해 주세요.' };
  }
  if (trimmedName.length > 50) {
    return { isValid: false, errorMsg: lang === 'EN' ? 'Name must be 50 characters or less.' : '이름은 50자 이내로 입력해 주세요.' };
  }
  if (/[ㄱ-ㅎㅏ-ㅣ]/.test(trimmedName)) {
    return { isValid: false, errorMsg: lang === 'EN' ? 'Please complete all Korean characters in your name.' : '이름에 완성되지 않은 자음/모음이 포함되어 있습니다. 정확히 입력해 주세요.' };
  }
  if (!/^[가-힣a-zA-Z\s]+$/.test(trimmedName)) {
    return { isValid: false, errorMsg: lang === 'EN' ? 'Name can only contain Korean or English letters.' : '이름은 한글 또는 영문으로만 입력해 주세요.' };
  }

  const cleanHp = (inputs.hp || '').replace(/[^0-9]/g, '');
  if (cleanHp.startsWith('010') && cleanHp.length === 10) {
    return {
      isValid: false,
      errorMsg:
        lang === 'EN'
          ? '010 mobile numbers must be 11 digits (010-XXXX-XXXX).'
          : '010 휴대폰 번호는 11자리(010-XXXX-XXXX)로 정확히 입력해 주세요.',
    };
  }
  if (!isValidKoreanMobileHp(cleanHp)) {
    return { isValid: false, errorMsg: lang === 'EN' ? 'Please enter a valid 10-11 digit mobile number.' : '올바른 휴대폰 번호(010 등 10~11자리)를 입력해 주세요.' };
  }

  if (!inputs.privacyAgree) {
    return { isValid: false, errorMsg: lang === 'EN' ? 'Please agree to the required privacy policy.' : '필수 개인정보 수집 및 키오스크 이용약관에 동의해 주세요.' };
  }

  return { isValid: true, cleanName: trimmedName, cleanHp };
}

export const MemberRegister: React.FC<MemberRegisterProps> = ({ 
  onRegisterSuccess, 
  onCancel, 
  faceTerminalEnabled = true,
  lang = 'KO',
  onLoadingChange,
}) => {
  const [name, setName] = useState('');
  const [hp, setHp] = useState(DEFAULT_REGISTER_PHONE_PREFIX);
  const [isPhonePresetArmed, setIsPhonePresetArmed] = useState(true);
  const [phoneAutoAbsorbedHint, setPhoneAutoAbsorbedHint] = useState(false);

  const [privacyAgree, setPrivacyAgree] = useState(false);
  const [marketingAgree, setMarketingAgree] = useState(false);
  const [termsData, setTermsData] = useState<{ privacy_title: string; privacy_content: string; marketing_title: string; marketing_content: string } | null>(null);
  const [modalTerms, setModalTerms] = useState<{ title: string; content: string } | null>(null);
  const [gender, setGender] = useState<'M' | 'F'>('M');
  const [genderTouched, setGenderTouched] = useState(false);

  // 약관 데이터 비동기 로드
  useEffect(() => {
    api.getTerms().then(setTermsData).catch(console.warn);
  }, []);

  // 입력 활성화 포커스 제어 (진입 즉시 성함 자동 포커스 + 한글 가상 키보드 오픈)
  const [activeField, setActiveField] = useState<'NAME' | 'HP' | null>('NAME');
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const phoneAbsorbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 터치 손맛 피드백용 (방금 누른 키 에메랄드 글로우 + 숫자 팝 트리거)
  const [lastPressedKey, setLastPressedKey] = useState<string | null>(null);
  const [hpPopTick, setHpPopTick] = useState<number>(0);
  const keyFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // 안면 등록 관련 단계 상태 및 카운트다운
  const [isFaceEnrollStep, setIsFaceEnrollStep] = useState(false);
  const [faceCapturing, setFaceCapturing] = useState(false);
  const [faceCaptured, setFaceCaptured] = useState(false);
  const [faceCountdown, setFaceCountdown] = useState(25);
  const [faceImageBase64, setFaceImageBase64] = useState('');
  const [kioskWebcamActive, setKioskWebcamActive] = useState(false);

  // 🛡️ 비동기 타이머 & 폴링 해제를 위한 Refs
  const captureCountdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const webcamVideoRef = useRef<HTMLVideoElement | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const webcamSnapFnRef = useRef<(() => void) | null>(null);
  const abortActiveCaptureRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef<boolean>(true);
  const [captureAttemptKey, setCaptureAttemptKey] = useState(0);

  const isFetchingRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const isFaceEnrollStepRef = useRef<boolean>(isFaceEnrollStep);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Why([AUD-M03]): 가입 API 통신/안면등록 대기(loading) 중 KioskBottomBar [처음으로]/[이전] 터치로
  // 가입이 강제 이탈되어 DB 중복 생성(409)으로 이어지는 사고를 차단한다.
  useEffect(() => {
    onLoadingChange?.(loading);
    return () => {
      onLoadingChange?.(false);
    };
  }, [loading, onLoadingChange]);

  useEffect(() => {
    isFaceEnrollStepRef.current = isFaceEnrollStep;
  }, [isFaceEnrollStep]);

  // 🛡️ 실제 안면 카메라 캡처(25초) 또는 가입 통신 중에만 키오스크 전역 비활동 타이머 리셋 방어
  // (안면 캡처 종료 후 단순 대기 중인 isFaceEnrollStep 방치 시에는 전역 90초 초기화가 정상 작동해야 개인정보 노출 방지 가능)
  useEffect(() => {
    if (!faceCapturing && !loading) return;
    // Why([M-10]): 80~90초 유휴 경계에서 진입 시 10초 첫 인터벌 전에 강제 종료되지 않도록 즉시 1회 선행 연장한다.
    window.dispatchEvent(new Event('keydown'));
    const keepAlive = setInterval(() => {
      window.dispatchEvent(new Event('keydown'));
    }, 10000);
    return () => clearInterval(keepAlive);
  }, [faceCapturing, loading]);

  // 안면 재시도 트리거 (AbortController 기반 단일 세션 재기동)
  const triggerFaceCapture = useCallback(() => {
    if (isFetchingRef.current || faceCaptured) return;
    setCaptureAttemptKey((prev) => prev + 1);
  }, [faceCaptured]);

  // Why([H-07]): 3초 자동 촬영 후 흔들림·측면 촬영 시 1단계로 되돌아가지 않고 즉시 재촬영할 수 있도록 허용한다.
  const handleRetakeFaceCapture = useCallback(() => {
    if (loading || isFetchingRef.current) return;
    setFaceCaptured(false);
    setFaceImageBase64('');
    setErrorMsg('');
    setCaptureAttemptKey((prev) => prev + 1);
  }, [loading]);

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
      console.warn('[MemberRegister] webcam video.play failed:', playErr);
    });
  }, [kioskWebcamActive]);

  // 🛡️ 2단계 진입 시 수동 클릭 없이 자동 스캔 진입 & 모달/단계 이탈 시 AbortController 중단 + 단말기 모드 안전 원복
  // Why([H-07]): AbortSignal 전달 및 captureAttemptKey 기반 분기로 faceCaptured 변경 시 중복 cancelFaceCaptureMode 및 좀비 롱폴링을 원천 차단한다.
  useEffect(() => {
    if (!isFaceEnrollStep) {
      if (captureCountdownRef.current) {
        clearInterval(captureCountdownRef.current);
        captureCountdownRef.current = null;
      }
      abortActiveCaptureRef.current = null;
      stopKioskMediaStream(webcamStreamRef.current);
      webcamStreamRef.current = null;
      webcamSnapFnRef.current = null;
      if (webcamVideoRef.current) {
        try {
          webcamVideoRef.current.srcObject = null;
        } catch {
          // ignore
        }
      }
      setKioskWebcamActive(false);
      setFaceCapturing(false);
      setFaceCaptured(false);
      setFaceImageBase64('');
      isFetchingRef.current = false;
      return;
    }

    let cancelled = false;
    let captureStarted = false;
    let captureFinished = false;
    let retrySnapTimer: number | null = null;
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

    const runCapture = async () => {
      if (cancelled || !mountedRef.current || !isFaceEnrollStepRef.current) return;
      isFetchingRef.current = true;
      setFaceCapturing(true);
      setFaceCaptured(false);
      setErrorMsg('');

      // 0) 매장 키오스크 안면 수단(하이크비전 TERMINAL vs USB 웹캠 WEBCAM) 분기
      // Why([H-07]): capabilities 조회 예외 시 isFetchingRef/faceCapturing 영구 고착을 차단한다.
      let faceCap;
      try {
        faceCap = await api.getKioskFaceCapabilities();
      } catch (capErr) {
        if (cancelled || !mountedRef.current || !isFaceEnrollStepRef.current) {
          isFetchingRef.current = false;
          return;
        }
        console.warn('[MemberRegister] getKioskFaceCapabilities failed:', capErr);
        isFetchingRef.current = false;
        setFaceCapturing(false);
        setErrorMsg(
          lang === 'EN'
            ? 'Unable to load face camera settings. Please try again or skip Face ID.'
            : '안면 카메라 설정을 불러오지 못했습니다. 다시 시도하거나 [등록 건너뛰기]를 이용해 주세요.'
        );
        return;
      }
      if (cancelled || !mountedRef.current || !isFaceEnrollStepRef.current) {
        isFetchingRef.current = false;
        return;
      }

      // Why([H-02]): 순수 웹캠 정책(isKioskWebcamPolicy) 매장에서 getUserMedia 미지원 시 하이크비전으로 폴스루하지 않고 즉시 안내한다.
      if (isKioskWebcamPolicy(faceCap)) {
        if (!shouldUseKioskWebcam(faceCap) || !isKioskWebcamBrowserSupported()) {
          isFetchingRef.current = false;
          setFaceCapturing(false);
          setErrorMsg(
            lang === 'EN'
              ? 'USB webcam is not available in this browser context. Please use localhost/HTTPS or skip Face ID.'
              : '현재 브라우저 환경에서는 USB 웹캠을 사용할 수 없습니다. 보안 연결(localhost/HTTPS) 또는 키오스크 앱에서 이용해 주세요.'
          );
          return;
        }

        let stream: MediaStream;
        try {
          stream = await openKioskWebcamStream();
        } catch {
          if (cancelled || !mountedRef.current) return;
          isFetchingRef.current = false;
          setFaceCapturing(false);
          setErrorMsg(
            lang === 'EN'
              ? 'Unable to access USB webcam. Please try again or skip Face ID.'
              : 'USB 웹캠 카메라에 연결할 수 없습니다. 다시 시도하거나 [등록 건너뛰기]를 이용해 주세요.'
          );
          return;
        }
        if (cancelled || !mountedRef.current || !isFaceEnrollStepRef.current) {
          stopKioskMediaStream(stream);
          isFetchingRef.current = false;
          return;
        }

        webcamStreamRef.current = stream;
        setKioskWebcamActive(true);
        setFaceCountdown(KIOSK_WEBCAM_AUTO_CAPTURE_SEC);

        let snapped = false;
        const snapNow = () => {
          if (snapped || cancelled || isSubmittingRef.current || !mountedRef.current || !isFaceEnrollStepRef.current) {
            return;
          }
          const b64 = captureWebcamFrameJpegBase64(webcamVideoRef.current);
          if (!b64) return;
          snapped = true;
          if (captureCountdownRef.current) {
            clearInterval(captureCountdownRef.current);
            captureCountdownRef.current = null;
          }
          stopWebcamLocal();
          isFetchingRef.current = false;
          setFaceCapturing(false);
          setFaceCaptured(true);
          setFaceImageBase64(b64);
          setErrorMsg('');
        };
        webcamSnapFnRef.current = snapNow;

        let secLeft = KIOSK_WEBCAM_AUTO_CAPTURE_SEC;
        if (captureCountdownRef.current) clearInterval(captureCountdownRef.current);
        captureCountdownRef.current = setInterval(() => {
          if (cancelled || snapped) return;
          secLeft -= 1;
          if (secLeft <= 0) {
            setFaceCountdown(0);
            snapNow();
            if (!snapped) {
              // 비디오 프레임 준비 지연 시 0.5초 후 1회 재시도, 그래도 실패 시 안내
              retrySnapTimer = window.setTimeout(() => {
                retrySnapTimer = null;
                if (cancelled || snapped || isSubmittingRef.current) return;
                snapNow();
                if (!snapped) {
                  stopWebcamLocal();
                  isFetchingRef.current = false;
                  setFaceCapturing(false);
                  setErrorMsg(
                    lang === 'EN'
                      ? 'Camera frame was not ready. Please retry.'
                      : '웹캠 영상이 준비되지 않았습니다. [다시 안면 촬영 시도]를 눌러 주세요.'
                  );
                }
              }, 500);
            }
            if (captureCountdownRef.current) {
              clearInterval(captureCountdownRef.current);
              captureCountdownRef.current = null;
            }
            return;
          }
          setFaceCountdown(secLeft);
        }, 1000);
        return;
      }

      // 1) 기존 하이크비전 키오스크 단말기 단일 세션 캡처 경로 (100% 보존)
      captureStarted = true;
      setFaceCountdown(25);

      if (captureCountdownRef.current) clearInterval(captureCountdownRef.current);
      captureCountdownRef.current = setInterval(() => {
        setFaceCountdown(prev => {
          if (prev <= 1) {
            if (captureCountdownRef.current) {
              clearInterval(captureCountdownRef.current);
              captureCountdownRef.current = null;
            }
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      try {
        const result = await api.detectFaceCamera(undefined, captureAbortCtrl.signal, 27000);
        captureFinished = true;
        if (captureCountdownRef.current) {
          clearInterval(captureCountdownRef.current);
          captureCountdownRef.current = null;
        }
        if (cancelled || !mountedRef.current || !isFaceEnrollStepRef.current || result.aborted) return;

        if (result.detected) {
          setFaceCapturing(false);
          setFaceCaptured(true);
          setFaceImageBase64(result.imageBase64);
          setErrorMsg('');
          // CaptureFaceData가 JPEG을 반환한 시점에 단말기는 인증 모드로 복귀했으므로 중복 cancel 생략
        } else {
          setFaceCapturing(false);
          setErrorMsg(
            result.networkError
              ? (lang === 'EN'
                  ? 'Unable to communicate with the face terminal. Please try again or skip Face ID.'
                  : '안면인식 단말기와 통신할 수 없습니다. 잠시 후 다시 시도하거나 [등록 건너뛰기]를 이용해 주세요.')
              : (lang === 'EN'
                  ? 'Face not detected. Please look directly at the camera and try again.'
                  : '단말기 정면에 안면이 감지되지 않았습니다. 카메라를 정면으로 바라보신 후 다시 시도해 주세요.')
          );
          api.cancelFaceCaptureMode().catch(console.warn);
        }
      } catch (err: unknown) {
        captureFinished = true;
        if (captureCountdownRef.current) {
          clearInterval(captureCountdownRef.current);
          captureCountdownRef.current = null;
        }
        if (cancelled || !mountedRef.current || !isFaceEnrollStepRef.current) return;
        console.warn('Face capture exception:', err);
        setFaceCapturing(false);
        setErrorMsg(
          lang === 'EN'
            ? 'Face camera communication error occurred.'
            : '단말기 안면 캡처 통신 예외가 발생했습니다.'
        );
        api.cancelFaceCaptureMode().catch(console.warn);
      } finally {
        if (!cancelled) {
          isFetchingRef.current = false;
        }
      }
    };

    // React 18 StrictMode 0~1ms 이중 마운트 cancel-capture 경합 방어용 40ms 지연 기동
    const startTimer = window.setTimeout(() => {
      void runCapture();
    }, 40);

    const abortCurrentSession = () => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(startTimer);
      captureAbortCtrl.abort();
      isFetchingRef.current = false;
      if (captureCountdownRef.current) {
        clearInterval(captureCountdownRef.current);
        captureCountdownRef.current = null;
      }
      stopWebcamLocal();
      setFaceCapturing(false);
      if (captureStarted && !captureFinished) {
        captureFinished = true;
        api.cancelFaceCaptureMode().catch(console.warn);
      }
    };
    abortActiveCaptureRef.current = abortCurrentSession;

    return () => {
      if (abortActiveCaptureRef.current === abortCurrentSession) {
        abortActiveCaptureRef.current = null;
      }
      abortCurrentSession();
    };
  }, [isFaceEnrollStep, captureAttemptKey, lang]);

  // 휴대폰 번호 입력을 위한 텐키 콤팩트 키패드 클릭 핸들러
  const triggerKeyFlash = (keyId: string) => {
    setLastPressedKey(keyId);
    if (keyFlashTimerRef.current) clearTimeout(keyFlashTimerRef.current);
    keyFlashTimerRef.current = setTimeout(() => {
      setLastPressedKey(null);
      keyFlashTimerRef.current = null;
    }, 180);
  };

  useEffect(() => {
    return () => {
      if (keyFlashTimerRef.current) clearTimeout(keyFlashTimerRef.current);
      if (phoneAbsorbTimerRef.current) clearTimeout(phoneAbsorbTimerRef.current);
    };
  }, []);

  // 진입 즉시 이름 입력칸에 깜빡이는 커서 자동 포커스 (시니어 터치 수고 0회)
  useEffect(() => {
    if (!isFaceEnrollStep && activeField === 'NAME') {
      const raf = window.requestAnimationFrame(() => {
        nameInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [isFaceEnrollStep, activeField]);

  const handleNumClick = (num: string) => {
    setErrorMsg('');
    triggerKeyFlash(num);
    const update = applyRegisterPhoneDigit(hp, num, isPhonePresetArmed);
    setHp(update.nextHp);
    setIsPhonePresetArmed(update.nextPresetArmed);
    setHpPopTick(t => t + 1);

    if (update.autoAbsorbed010) {
      setPhoneAutoAbsorbedHint(true);
      if (phoneAbsorbTimerRef.current) clearTimeout(phoneAbsorbTimerRef.current);
      phoneAbsorbTimerRef.current = setTimeout(() => {
        setPhoneAutoAbsorbedHint(false);
        phoneAbsorbTimerRef.current = null;
      }, 2800);
    } else if (update.nextHp.length > 3) {
      setPhoneAutoAbsorbedHint(false);
    }

    // 11자리 입력이 완료되면 자연스럽게 다음(약관 동의)으로 스포트라이트 바통 터치
    if (update.nextHp.length >= 11) {
      setActiveField(null);
    } else {
      setActiveField('HP');
    }
  };

  const handleBackspace = () => {
    setErrorMsg('');
    setPhoneAutoAbsorbedHint(false);
    setActiveField('HP');
    triggerKeyFlash('BACK');
    const update = applyRegisterPhoneBackspace(hp, isPhonePresetArmed);
    setHp(update.nextHp);
    setIsPhonePresetArmed(update.nextPresetArmed);
    setHpPopTick(t => t + 1);
  };

  const handleClearPhone = () => {
    setErrorMsg('');
    setPhoneAutoAbsorbedHint(false);
    setActiveField('HP');
    triggerKeyFlash('CLR');
    setHp(DEFAULT_REGISTER_PHONE_PREFIX);
    setIsPhonePresetArmed(true);
    setHpPopTick((t) => t + 1);
  };

  // 최종 회원 가입 완료 (useCallback)
  const handleFinalRegister = useCallback(async (faceReg: boolean) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    // Why([H-07]): 웹캠/단말기 스캔 중 [등록 건너뛰기] 선택 시 활성 스트림·카운트다운을 즉시 종료한다.
    abortActiveCaptureRef.current?.();
    setLoading(true);
    setErrorMsg('');
    try {
      const cleanName = name.trim();
      const formattedHp = formatPhoneNumber(hp);
      const faceVectorId = faceReg ? `FACE_${hp.replace(/[^0-9]/g, '')}` : null;
      
      const res = await api.registerMember(cleanName, formattedHp, '', faceReg, faceVectorId, gender, marketingAgree, null, privacyAgree);
      if (!mountedRef.current) return;
      if (res.success && res.member) {
        if (faceReg) {
          // 프런트포스 표준: 실물 안면 단말기 푸시 동기화 등록 (실제 카메라 캡처 이미지 전달)
          const enrollResult = await api.enrollMemberFace(res.member.member_no, cleanName, faceImageBase64 || undefined).catch((err) => ({
            success: false,
            message: err?.message || '안면 단말기 동기화 통신 오류',
          }));
          // Why([M-11]): 안면 전송 완료·실패 직후 브라우저 메모리 생체 버퍼 즉시 파기
          if (mountedRef.current) {
            setFaceImageBase64('');
          }
          if (!mountedRef.current) return;
          if (enrollResult?.success) {
            res.member.face_registered = true;
            res.member.face_vector_id = faceVectorId;
          } else {
            console.warn('[Kiosk] 안면 단말기 동기화 실패 (가입은 정상 완료):', enrollResult?.message);
            res.member.face_registered = false;
            res.member.face_vector_id = null;
            res.member.face_enroll_warning = enrollResult?.message || '안면 단말기 동기화에 실패했습니다. 데스크에서 안면 재등록이 필요합니다.';
            setErrorMsg(
              lang === 'EN'
                ? 'Registration completed, but face terminal sync failed. Please re-register your face at the front desk.'
                : '회원 가입은 완료되었으나 안면 단말기 등록에 실패했습니다. 안내 데스크에서 안면 재등록을 진행해 주세요.'
            );
            await new Promise(resolve => setTimeout(resolve, 1500));
            // Why([B-03]): 1500ms 대기 중 취소·언마운트 시 지연 onRegisterSuccess에 의한 뒷사람 세션 납치 차단
            if (!mountedRef.current) return;
          }
        } else {
          setFaceImageBase64('');
        }
        onRegisterSuccess(res.member);
      } else {
        setFaceImageBase64('');
        setErrorMsg(res.message);
        setIsFaceEnrollStep(false);
      }
    } catch {
      if (!mountedRef.current) return;
      setFaceImageBase64('');
      setErrorMsg(
        lang === 'EN'
          ? 'Server communication error occurred during registration.'
          : '회원가입 요청 처리 중 서버 통신 에러가 발생했습니다.'
      );
      setIsFaceEnrollStep(false);
    } finally {
      isSubmittingRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [name, hp, gender, privacyAgree, marketingAgree, faceImageBase64, onRegisterSuccess, lang]);

  // 회원가입 1차 입력 제출 (중복 번호 선제 검증 후 안면 등록 단계로 진입 - BUG-M08, BUG-R06)
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || loading) return;
    setErrorMsg('');
    setActiveField(null);

    const validation = validateMemberRegisterForm({ name, hp, privacyAgree, lang });
    if (!validation.isValid) {
      setErrorMsg(validation.errorMsg || '');
      return;
    }
    const cleanHp = validation.cleanHp!;

    // 🛡️ BUG-M08 & BUG-R01: 휴대폰 번호 중복/휴면 가입 여부를 1단계에서 선제 검증
    isSubmittingRef.current = true;
    setLoading(true);
    try {
      const existing = await api.getMember(cleanHp);
      if (!mountedRef.current) return;
      if (existing) {
        setErrorMsg(
          lang === 'EN'
            ? 'This phone number is already registered. Please sign in.'
            : '이미 가입된 휴대폰 번호입니다. 회원 인증(로그인)을 이용해 주세요.'
        );
        isSubmittingRef.current = false;
        setLoading(false);
        return;
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const lookupErr = err as {
        status?: number;
        inactive?: boolean;
        duplicate?: boolean;
        networkError?: boolean;
        message?: string;
        response?: { status?: number };
      } | null;
      const status = lookupErr?.status || lookupErr?.response?.status;
      if (status === 403 || lookupErr?.inactive) {
        setErrorMsg(
          lang === 'EN'
            ? 'This phone number belongs to a dormant or restricted account. Please contact the front desk.'
            : '이미 등록된 휴대폰 번호(휴면/탈퇴/이용제한 상태)입니다. 프런트 데스크에 문의해 주세요.'
        );
        isSubmittingRef.current = false;
        setLoading(false);
        return;
      }
      if (status === 409 || lookupErr?.duplicate) {
        setErrorMsg(
          lang === 'EN'
            ? 'This phone number is already registered. Please sign in or contact the front desk.'
            : '이미 등록된 휴대폰 번호입니다. 회원 인증 또는 프런트 데스크에 문의해 주세요.'
        );
        isSubmittingRef.current = false;
        setLoading(false);
        return;
      }
      // Why([H-02] + [AUD-M05]): 미등록(404)은 api.getMember가 null을 반환하므로 catch 진입은 전부 조회 실패이다.
      // 503·401·422·429뿐 아니라 상태코드 없는 런타임/네트워크 예외까지 Fail-Closed로 차단해
      // 중복 확인 없이 2단계(안면 촬영)로 무단 진입하는 사고를 원천 방지한다.
      setErrorMsg(
        status === 401
          ? (lang === 'EN'
              ? 'Kiosk authentication error. Please contact the front desk.'
              : '키오스크 기기 인증 오류가 발생했습니다. 프런트 데스크에 문의해 주세요.')
          : (lookupErr?.message ||
              (lang === 'EN'
                ? 'Unable to verify membership status right now. Please try again.'
                : '서버 통신 상태가 원활하지 않아 중복 확인을 진행할 수 없습니다. 잠시 후 다시 시도해 주세요.'))
      );
      isSubmittingRef.current = false;
      setLoading(false);
      return;
    }
    if (!mountedRef.current) return;
    isSubmittingRef.current = false;
    setLoading(false);

    if (faceTerminalEnabled) {
      setIsFaceEnrollStep(true);
    } else {
      // 안면인식 미사용 시 2단계를 건너뛰고 바로 가입 완료 처리
      await handleFinalRegister(false);
    }
  };

  const isKeyboardOpen = !isFaceEnrollStep && activeField === 'NAME';

  // 실시간 3단계 완성 상태 계산 (프로그레스 바 · 개별 완료 체크 · 바통 터치 스포트라이트 · Shimmer CTA 자동 점등)
  const trimmedName = name.trim();
  const isNameValid =
    trimmedName.length >= 2 &&
    trimmedName.length <= 50 &&
    !/[ㄱ-ㅎㅏ-ㅣ]/.test(trimmedName) &&
    /^[가-힣a-zA-Z\s]+$/.test(trimmedName);
  const cleanHpDigits = hp.replace(/[^0-9]/g, '');
  const isHpValid = isValidKoreanMobileHp(cleanHpDigits);
  const isTermsValid = privacyAgree;
  const completedStepCount = (isNameValid ? 1 : 0) + (isHpValid ? 1 : 0) + (isTermsValid ? 1 : 0);
  const guidedStage = resolveGuidedSignupStage({ isNameValid, isHpValid, privacyAgree, isFaceEnrollStep });
  const isHpTurn = !isFaceEnrollStep && !isKeyboardOpen && !isHpValid && (activeField === 'HP' || isNameValid);
  const isTermsTurn = isNameValid && isHpValid && !privacyAgree;
  const isFormReady = isNameValid && isHpValid && isTermsValid;
  const progressPct = isFaceEnrollStep ? 100 : Math.round((completedStepCount / 3) * 100);

  // 이름 가상 키보드 [입력 완료 · 번호 입력 ›] 클릭 시 미완성 한글/오타 차단 후 자연스럽게 전화번호로 바통 터치
  const handleNameKeyboardSubmit = useCallback((): boolean => {
    const check = validateNameForKeyboardAdvance(name, lang);
    if (!check.ok) {
      setErrorMsg(check.errorMsg || '');
      return false;
    }
    setErrorMsg('');
    return true;
  }, [name, lang]);

  const handleNameKeyboardClose = useCallback(() => {
    setActiveField(isHpValid ? null : 'HP');
  }, [isHpValid]);

  const guidedSubtitle = (() => {
    if (isFaceEnrollStep) {
      return lang === 'EN'
        ? 'Step 2 of 2 · Look at the camera to finish Face ID setup'
        : '마지막 단계 · 카메라를 바라보시면 안면 등록이 바로 완료됩니다';
    }
    if (activeField === 'NAME' || guidedStage === 'NAME') {
      return lang === 'EN'
        ? 'Step 1 · Type your name on the keyboard below, then tap Done.'
        : '① 아래 키보드로 성함을 입력한 뒤 [입력 완료] 버튼을 눌러주세요.';
    }
    if (guidedStage === 'HP') {
      return lang === 'EN'
        ? 'Step 2 · Tap the 8 digits after 010 on the right number pad.'
        : '② 오른쪽 숫자 버튼으로 휴대폰 뒷번호 8자리를 눌러주세요. (010 기본 입력됨)';
    }
    if (guidedStage === 'TERMS') {
      return lang === 'EN'
        ? 'Step 3 · Tap Agree to All Terms on the left to continue.'
        : '③ 왼쪽 [전체 약관 동의] 버튼을 터치하시면 바로 가입할 수 있습니다.';
    }
    return lang === 'EN'
      ? '✨ All set! Tap the green button below to finish.'
      : '✨ 모든 입력이 완료되었습니다! 오른쪽 하단 초록 버튼을 눌러주세요.';
  })();

  const isDefault010PrefixOnly = cleanHpDigits === DEFAULT_REGISTER_PHONE_PREFIX;
  const remainingHpDigits =
    cleanHpDigits.startsWith('010')
      ? Math.max(0, 11 - cleanHpDigits.length)
      : Math.max(0, 10 - cleanHpDigits.length);

  const nextMissingHint = !isNameValid
    ? (lang === 'EN' ? 'Enter Name' : '이름 입력 필요')
    : !isHpValid
      ? (lang === 'EN' ? 'Enter Phone' : '휴대폰 번호 입력 필요')
      : !isTermsValid
        ? (lang === 'EN' ? 'Agree Required' : '필수 약관 동의 필요')
        : null;

  const progressSteps = [
    { key: 'NAME', num: '01', label: lang === 'EN' ? 'Name' : '이름', done: isNameValid },
    { key: 'HP', num: '02', label: lang === 'EN' ? 'Phone' : '휴대폰 번호', done: isHpValid },
    { key: 'TERMS', num: '03', label: lang === 'EN' ? 'Consent' : '약관 동의', done: isTermsValid },
  ];

  return (
    <div
      // Why: mousedown/focus 시점에 키보드가 열리며 레이아웃이 움직일 경우 mouseup/click 타겟이 어긋나
      //      공통 조상 onClick이 방금 연 키보드를 즉시 닫아버리는 경합을 onPointerDown + 상단 앵커 고정으로 원천 차단한다.
      onPointerDown={(e) => {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.closest('input') ||
            target.closest('button') ||
            target.closest('[data-virtual-keyboard]'))
        ) {
          return;
        }
        if (activeField === 'NAME') setActiveField(null);
      }}
      style={{
        width: '1000px',
        maxWidth: '100%',
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-start',
        gap: '16px',
        paddingBottom: '16px',
      }}
    >
      <div
        data-testid="member-register-modal-card"
        style={{
          width: '1000px',
          maxWidth: '100%',
          margin: '0 auto',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: '#FFFFFF',
          backgroundImage:
            'radial-gradient(ellipse 85% 32% at 50% 0%, rgba(20, 59, 46, 0.06) 0%, rgba(255, 255, 255, 0) 68%)',
          borderRadius: '36px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 32px 90px rgba(15, 36, 29, 0.28), 0 4px 18px rgba(15, 36, 29, 0.06)',
          fontFamily: '"Pretendard", -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif',
        }}
      >
        {/* 1. Concept A 헤더 */}
        <div
          style={{
            padding: '32px 42px 22px 42px',
            borderBottom: '1px solid var(--kiosk-recessed, #EAE6DA)',
            display: 'flex',
            flexDirection: 'column',
            gap: '18px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '18px' }}>
              <div
                style={{
                  background: 'linear-gradient(145deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
                  borderRadius: '18px',
                  width: '58px',
                  height: '58px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow:
                    '0 8px 20px rgba(15, 36, 29, 0.24), inset 0 1px 1px rgba(255, 255, 255, 0.25)',
                  flexShrink: 0,
                }}
              >
                <UserPlus size={29} color="var(--kiosk-accent-hi, #DFC086)" strokeWidth={2.4} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <h2
                    style={{
                      fontSize: '36px',
                      fontWeight: 950,
                      color: 'var(--kiosk-ink, #0F241D)',
                      margin: 0,
                      letterSpacing: '-1px',
                      lineHeight: 1.15,
                    }}
                  >
                    {lang === 'EN' ? 'New Member Sign Up' : '신규 회원가입'}
                  </h2>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '15px',
                      fontWeight: 900,
                      color: '#7D5F2E',
                      background: '#F3ECE0',
                      padding: '5px 13px',
                      borderRadius: '999px',
                      border: '1px solid var(--kiosk-accent-border, #DEC08F)',
                      letterSpacing: '-0.2px',
                    }}
                  >
                    <Zap size={14} fill="var(--kiosk-accent, #B38E52)" color="var(--kiosk-accent, #B38E52)" />
                    {lang === 'EN' ? 'Quick 30s' : '30초 간편 가입'}
                  </span>
                </div>
                <p style={{ fontSize: '17px', color: 'var(--kiosk-ink-body, #4D5A54)', margin: '5px 0 0 0', fontWeight: 750, letterSpacing: '-0.2px' }}>
                  {guidedSubtitle}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onCancel}
              disabled={loading}
              className="kiosk-signup-tactile"
              style={{
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                color: 'var(--kiosk-ink, #0F241D)',
                padding: '11px 24px',
                borderRadius: '999px',
                cursor: loading ? 'not-allowed' : 'pointer',
                opacity: loading ? 0.55 : 1,
                fontSize: '16px',
                fontWeight: 800,
                flexShrink: 0,
                boxShadow: '0 2px 6px rgba(15, 36, 29, 0.04)',
              }}
            >
              {lang === 'EN' ? 'Cancel' : '취소'}
            </button>
          </div>

          {/* 3단계 실시간 체크 게이지 바 */}
          <div
            style={{
              background: 'var(--kiosk-canvas, #F5F3EC)',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              borderRadius: '18px',
              padding: '12px 18px',
              display: 'flex',
              flexDirection: 'column',
              gap: '9px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                {progressSteps.map((st, idx) => {
                  const isCurrentStep =
                    !isFaceEnrollStep &&
                    ((st.key === 'NAME' && (activeField === 'NAME' || guidedStage === 'NAME')) ||
                      (st.key === 'HP' && activeField !== 'NAME' && guidedStage === 'HP') ||
                      (st.key === 'TERMS' && activeField !== 'NAME' && guidedStage === 'TERMS'));
                  return (
                    <React.Fragment key={st.key}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isFaceEnrollStep) return;
                          if (st.key === 'NAME') {
                            setActiveField('NAME');
                          } else if (st.key === 'HP') {
                            setActiveField('HP');
                          } else {
                            setActiveField(null);
                          }
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '8px',
                          background: isCurrentStep ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'transparent',
                          border: isCurrentStep ? '2px solid var(--kiosk-sage-border, #8FC4AA)' : '2px solid transparent',
                          borderRadius: '999px',
                          padding: '4px 10px 4px 6px',
                          cursor: isFaceEnrollStep ? 'default' : 'pointer',
                          transition: 'all 0.2s ease',
                        }}
                      >
                        <span
                          key={`${st.key}-${st.done ? 'done' : 'idle'}`}
                          className={st.done ? 'kiosk-signup-check-pop' : undefined}
                          style={{
                            width: '24px',
                            height: '24px',
                            borderRadius: '50%',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '12px',
                            fontWeight: 900,
                            background: st.done ? 'var(--kiosk-primary, #143B2E)' : isCurrentStep ? 'var(--kiosk-vacant, #1A7A55)' : '#FFFFFF',
                            color: st.done || isCurrentStep ? 'var(--kiosk-surface-soft, #FAF8F2)' : 'var(--kiosk-ink-sub, #5A6862)',
                            border: st.done ? '1px solid var(--kiosk-primary, #143B2E)' : isCurrentStep ? '1px solid var(--kiosk-vacant, #1A7A55)' : '2px solid var(--kiosk-border-strong, #CCC6B6)',
                            boxShadow: st.done || isCurrentStep ? '0 3px 10px rgba(20, 59, 46, 0.26)' : 'none',
                            transition: 'all 0.22s ease',
                          }}
                        >
                          {st.done ? <Check size={14} strokeWidth={3.5} /> : st.num}
                        </span>
                        <span
                          style={{
                            fontSize: '15px',
                            fontWeight: st.done || isCurrentStep ? 900 : 700,
                            color: st.done || isCurrentStep ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-sub, #5A6862)',
                            transition: 'color 0.2s ease',
                          }}
                        >
                          {st.label}
                        </span>
                      </button>
                      {idx < progressSteps.length - 1 && (
                        <div
                          style={{
                            width: '22px',
                            height: '2px',
                            borderRadius: '999px',
                            background: st.done ? 'var(--kiosk-vacant, #1A7A55)' : 'var(--kiosk-border, #DDD8CA)',
                            transition: 'background 0.25s ease',
                          }}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>

              <span
                style={{
                  fontSize: '14px',
                  fontWeight: 900,
                  padding: '4px 12px',
                  borderRadius: '999px',
                  background: isFormReady ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#FFFFFF',
                  border: isFormReady ? '1px solid var(--kiosk-sage-border, #8FC4AA)' : '1px solid var(--kiosk-border, #DDD8CA)',
                  color: isFormReady ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-body, #4D5A54)',
                  transition: 'all 0.25s ease',
                }}
              >
                {isFormReady
                  ? (lang === 'EN' ? 'Ready!' : '입력 완료!')
                  : `${completedStepCount} / 3`}
              </span>
            </div>

            <div
              style={{
                width: '100%',
                height: '5px',
                borderRadius: '999px',
                background: 'var(--kiosk-border, #DDD8CA)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${progressPct}%`,
                  height: '100%',
                  borderRadius: '999px',
                  background: 'linear-gradient(90deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-accent, #B38E52) 100%)',
                  boxShadow: progressPct > 0 ? '0 0 8px rgba(179, 142, 82, 0.35)' : 'none',
                  transition: 'width 0.32s cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              />
            </div>
          </div>
        </div>

        {/* 2. 본문 영역 */}
        <div
          style={{
            padding: '26px 42px 34px 42px',
            display: 'flex',
            flexDirection: 'column',
            gap: '20px',
            background: '#ffffff',
          }}
        >
          {/* 에러 배너 */}
          {errorMsg && (
            <div
              style={{
                background: '#fef2f2',
                padding: '14px 18px',
                borderRadius: '16px',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                border: '1px solid #fecaca',
              }}
            >
              <ShieldAlert size={20} color="#dc2626" style={{ flexShrink: 0 }} />
              <span style={{ fontSize: '16px', fontWeight: 800, color: '#b91c1c' }}>{errorMsg}</span>
            </div>
          )}

          {/* 회원가입 폼 및 안면 등록 단계 조건부 렌더링 */}
          {isFaceEnrollStep ? (
            /* 2단계: 다크 스튜디오 안면 등록 뷰파인더 */
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '24px' }}>
              <div style={{ textAlign: 'center' }}>
                <h3 style={{ fontSize: '28px', fontWeight: 950, color: '#0f172a', margin: 0, letterSpacing: '-0.6px' }}>
                  {lang === 'EN' ? 'Face ID Registration' : '페이스 ID 안면 등록'}
                </h3>
                <p style={{ fontSize: '17px', color: '#64748b', margin: '6px 0 0 0', fontWeight: 600 }}>
                  {lang === 'EN'
                    ? 'Look directly at the terminal camera for instant touchless check-in.'
                    : '단말기 카메라 정면을 바라보시면 1초 안면 입실이 자동으로 설정됩니다.'}
                </p>
              </div>

              {/* 다크 스튜디오 뷰파인더 (640 x 400) */}
              <div
                style={{
                  width: '640px',
                  height: '400px',
                  background:
                    'radial-gradient(ellipse 70% 65% at 50% 45%, rgba(16, 185, 129, 0.16) 0%, #0b1220 75%)',
                  borderRadius: '28px',
                  border: `2px solid ${faceCaptured ? '#10b981' : 'rgba(52, 211, 153, 0.42)'}`,
                  position: 'relative',
                  overflow: 'hidden',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: faceCaptured
                    ? '0 0 40px rgba(16, 185, 129, 0.34), inset 0 0 30px rgba(16, 185, 129, 0.14)'
                    : '0 20px 50px rgba(15, 23, 42, 0.32)',
                  transition: 'all 0.3s ease',
                }}
              >
                {/* USB 웹캠 실시간 프리뷰 레이어 (키오스크 WEBCAM 모드 전용) */}
                {kioskWebcamActive && !faceCaptured && (
                  <video
                    ref={webcamVideoRef}
                    autoPlay
                    playsInline
                    muted
                    data-testid="member-register-webcam-video"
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
                {faceCaptured && faceImageBase64 && (
                  <img
                    src={faceImageBase64.startsWith('data:') ? faceImageBase64 : `data:image/jpeg;base64,${faceImageBase64}`}
                    alt="촬영된 안면"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      opacity: 0.45,
                      zIndex: 1,
                    }}
                  />
                )}

                {/* 코너 가이드 브래킷 4곳 */}
                {[
                  { top: '20px', left: '20px', borderTop: '3px solid #34d399', borderLeft: '3px solid #34d399', borderTopLeftRadius: '12px' },
                  { top: '20px', right: '20px', borderTop: '3px solid #34d399', borderRight: '3px solid #34d399', borderTopRightRadius: '12px' },
                  { bottom: '20px', left: '20px', borderBottom: '3px solid #34d399', borderLeft: '3px solid #34d399', borderBottomLeftRadius: '12px' },
                  { bottom: '20px', right: '20px', borderBottom: '3px solid #34d399', borderRight: '3px solid #34d399', borderBottomRightRadius: '12px' },
                ].map((corner, idx) => (
                  <div
                    key={idx}
                    style={{
                      position: 'absolute',
                      width: '32px',
                      height: '32px',
                      opacity: faceCaptured ? 1 : 0.78,
                      ...corner,
                    }}
                  />
                ))}

                {/* 가이드 타원 */}
                <div
                  style={{
                    width: '210px',
                    height: '266px',
                    border: `2px ${faceCaptured ? 'solid #34d399' : 'dashed rgba(110, 231, 183, 0.72)'}`,
                    borderRadius: '50% / 42%',
                    position: 'relative',
                    overflow: 'hidden',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: faceCaptured
                      ? '0 0 28px rgba(16, 185, 129, 0.45)'
                      : 'inset 0 0 24px rgba(16, 185, 129, 0.10)',
                    background: kioskWebcamActive ? 'rgba(15, 23, 42, 0.14)' : 'rgba(15, 23, 42, 0.55)',
                    transition: 'all 0.3s ease',
                    zIndex: 2,
                  }}
                >
                  {faceCapturing ? (
                    <div style={{ fontSize: '18px', color: '#6ee7b7', fontWeight: 800, letterSpacing: '-0.3px', textShadow: '0 2px 8px rgba(0,0,0,0.65)' }}>
                      {kioskWebcamActive
                        ? (lang === 'EN' ? `Capturing in ${faceCountdown}s...` : `${faceCountdown}초 후 촬영...`)
                        : (lang === 'EN' ? 'Scanning...' : '인식 중...')}
                    </div>
                  ) : (
                    <Camera size={50} style={{ color: faceCaptured ? '#34d399' : '#94a3b8' }} />
                  )}

                  {/* 네온 에메랄드 스캔 빔 */}
                  {faceCapturing && (
                    <div
                      style={{
                        position: 'absolute',
                        left: 0,
                        right: 0,
                        height: '3px',
                        background: 'linear-gradient(90deg, transparent 0%, #34d399 50%, transparent 100%)',
                        boxShadow: '0 0 16px 3px rgba(52, 211, 153, 0.85)',
                        animation: 'signupScanBeam 1.9s ease-in-out infinite',
                      }}
                    />
                  )}
                </div>

                <p
                  style={{
                    marginTop: '18px',
                    marginBottom: 0,
                    fontSize: '18px',
                    color: faceCaptured ? '#6ee7b7' : '#e2e8f0',
                    fontWeight: 800,
                    letterSpacing: '-0.2px',
                    position: 'relative',
                    zIndex: 2,
                    textShadow: kioskWebcamActive ? '0 2px 10px rgba(0,0,0,0.8)' : 'none',
                  }}
                >
                  {faceCaptured
                    ? (lang === 'EN' ? 'Face capture successful! Complete your signup.' : '안면 촬영 완료! 아래 버튼을 눌러 가입을 마쳐 주세요.')
                    : (faceCapturing
                        ? (kioskWebcamActive
                            ? (lang === 'EN' ? `Look at the camera (${faceCountdown}s)` : `카메라 정면을 바라봐 주세요 (${faceCountdown}초 후 자동 촬영)`)
                            : (lang === 'EN' ? `Scanning face... Please hold still (${faceCountdown}s)` : `단말기 정면을 응시해 주세요 (${faceCountdown}초)`))
                        : (lang === 'EN' ? 'Please face the camera' : '카메라 정면을 응시해 주세요'))}
                </p>

                {faceCaptured && (
                  <div
                    data-testid="member-register-face-captured-overlay"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      zIndex: 10,
                      background: 'rgba(6, 78, 59, 0.90)',
                      backdropFilter: 'blur(6px)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexDirection: 'column',
                      gap: '14px',
                    }}
                  >
                    <div
                      className="kiosk-signup-check-pop"
                      style={{
                        background: 'linear-gradient(145deg, #34d399 0%, #10b981 100%)',
                        borderRadius: '50%',
                        padding: '18px',
                        boxShadow: '0 0 36px rgba(52, 211, 153, 0.65)',
                      }}
                    >
                      <Check size={50} color="#052e16" strokeWidth={3.5} />
                    </div>
                    <span style={{ fontSize: '26px', fontWeight: 950, color: '#ffffff', letterSpacing: '-0.5px' }}>
                      {lang === 'EN' ? 'Face Capture Completed!' : '안면 촬영 완료!'}
                    </span>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', width: '640px' }}>
                {!faceCaptured ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (kioskWebcamActive && faceCapturing && webcamSnapFnRef.current) {
                        webcamSnapFnRef.current();
                      } else {
                        triggerFaceCapture();
                      }
                    }}
                    disabled={faceCapturing && !kioskWebcamActive}
                    className="kiosk-signup-tactile"
                    style={{
                      height: '68px',
                      fontSize: '20px',
                      fontWeight: 900,
                      borderRadius: '20px',
                      background: kioskWebcamActive && faceCapturing ? '#059669' : '#0f172a',
                      color: '#ffffff',
                      border: 'none',
                      cursor: faceCapturing && !kioskWebcamActive ? 'not-allowed' : 'pointer',
                      opacity: faceCapturing && !kioskWebcamActive ? 0.72 : 1,
                      boxShadow: '0 8px 22px rgba(15, 23, 42, 0.22)',
                    }}
                  >
                    {faceCapturing
                      ? (kioskWebcamActive
                          ? (lang === 'EN' ? `Capture Now (${faceCountdown}s)` : `지금 바로 촬영 (${faceCountdown}초 후 자동)`)
                          : (lang === 'EN' ? `Scanning Face (${faceCountdown}s)...` : `안면 자동 스캔 중 (${faceCountdown}초)...`))
                      : (lang === 'EN' ? 'Retry Face Scan' : '다시 안면 촬영 시도')}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="member-register-retake-face-btn"
                    onClick={handleRetakeFaceCapture}
                    disabled={loading}
                    className="kiosk-signup-tactile"
                    style={{
                      height: '58px',
                      fontSize: '18px',
                      fontWeight: 800,
                      borderRadius: '18px',
                      background: '#ffffff',
                      color: '#0f172a',
                      border: '1px solid #cbd5e1',
                      cursor: loading ? 'not-allowed' : 'pointer',
                      opacity: loading ? 0.6 : 1,
                    }}
                  >
                    {lang === 'EN' ? 'Retake Face Photo' : '다시 촬영하기'}
                  </button>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.25fr', gap: '14px', width: '100%' }}>
                  <button
                    type="button"
                    onClick={() => handleFinalRegister(false)}
                    disabled={loading}
                    className="kiosk-signup-tactile"
                    style={{
                      height: '70px',
                      fontSize: '19px',
                      fontWeight: 800,
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      color: '#334155',
                      borderRadius: '20px',
                      cursor: loading ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {lang === 'EN' ? 'Skip Face ID' : '등록 건너뛰기'}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleFinalRegister(true)}
                    disabled={loading || !faceCaptured}
                    className={faceCaptured && !loading ? 'kiosk-signup-cta-ready' : undefined}
                    style={{
                      height: '70px',
                      fontSize: '20px',
                      fontWeight: 950,
                      background: faceCaptured
                        ? 'linear-gradient(135deg, #10b981 0%, #059669 55%, #047857 100%)'
                        : '#94a3b8',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '20px',
                      cursor: (loading || !faceCaptured) ? 'not-allowed' : 'pointer',
                      opacity: (loading || !faceCaptured) ? 0.55 : 1,
                      boxShadow: faceCaptured ? '0 12px 28px rgba(5, 150, 105, 0.34)' : 'none',
                    }}
                  >
                    {faceCaptured && !loading && <span className="kiosk-signup-cta-shimmer-track" aria-hidden="true" />}
                    {loading
                      ? (lang === 'EN' ? 'Registering...' : '가입 처리 중...')
                      : (lang === 'EN' ? 'Complete with Face ID' : '안면 등록으로 가입 완료')}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => { setIsFaceEnrollStep(false); setFaceCaptured(false); setFaceImageBase64(''); }}
                  style={{
                    fontSize: '16px',
                    color: '#64748b',
                    border: 'none',
                    background: 'transparent',
                    cursor: loading ? 'not-allowed' : 'pointer',
                    opacity: loading ? 0.55 : 1,
                    marginTop: '4px',
                    fontWeight: 700,
                  }}
                >
                  {lang === 'EN' ? '‹ Back to Edit Details' : '‹ 이전 단계(정보 수정)로 돌아가기'}
                </button>
              </div>
            </div>
          ) : (
            /* 1단계: 기본 정보 입력 폼 (2열 · 손맛 터치 이펙트 풀세트) */
            <form onSubmit={handleSubmit} style={{ display: 'grid', gridTemplateColumns: '1.16fr 1fr', gap: '40px' }}>
              {/* 좌측: 이름 / 슬라이딩 성별 / 에메랄드 글로우 약관 동의 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                {/* 이름 입력 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <label style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', letterSpacing: '-0.3px' }}>
                      {lang === 'EN' ? '1. Full Name' : '① 이름 (실명 입력)'}
                    </label>
                    {isNameValid && activeField !== 'NAME' ? (
                      <span
                        className="kiosk-signup-check-pop"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '14px',
                          fontWeight: 900,
                          color: '#059669',
                          background: '#ecfdf5',
                          padding: '3px 10px',
                          borderRadius: '999px',
                          border: '1px solid #a7f3d0',
                        }}
                      >
                        <Check size={13} strokeWidth={3.5} />
                        {lang === 'EN' ? 'OK' : '입력 완료'}
                      </span>
                    ) : isNameValid && activeField === 'NAME' ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontSize: '13px',
                          fontWeight: 900,
                          color: '#ffffff',
                          background: '#059669',
                          padding: '4px 12px',
                          borderRadius: '999px',
                          boxShadow: '0 3px 10px rgba(5, 150, 105, 0.30)',
                        }}
                      >
                        {lang === 'EN' ? 'Tap Done below ↓' : '아래 [입력 완료] 버튼을 눌러주세요 ↓'}
                      </span>
                    ) : activeField === 'NAME' ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          fontSize: '13px',
                          fontWeight: 900,
                          color: '#ffffff',
                          background: '#059669',
                          padding: '4px 11px',
                          borderRadius: '999px',
                          boxShadow: '0 3px 10px rgba(5, 150, 105, 0.28)',
                        }}
                      >
                        {lang === 'EN' ? 'Type below' : '아래 자판으로 입력 중'}
                      </span>
                    ) : null}
                  </div>

                  <div style={{ position: 'relative' }}>
                    <input
                      ref={nameInputRef}
                      data-testid="member-name-input"
                      type="text"
                      inputMode="none"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={50}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setActiveField('NAME');
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveField('NAME');
                      }}
                      onFocus={() => {
                        setActiveField('NAME');
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          if (handleNameKeyboardSubmit()) {
                            handleNameKeyboardClose();
                          }
                        }
                      }}
                      onChange={(e) => {
                        setErrorMsg('');
                        setName(e.target.value.slice(0, 50));
                      }}
                      value={name}
                      placeholder={lang === 'EN' ? 'Touch here to enter your name' : '여기를 터치하여 이름을 입력하세요'}
                      className={!isNameValid ? 'kiosk-signup-input-invite' : undefined}
                      style={{
                        width: '100%',
                        height: '76px',
                        borderRadius: '20px',
                        border:
                          activeField === 'NAME'
                            ? '2px solid #059669'
                            : isNameValid
                              ? '2px solid #10b981'
                              : '1px solid #e2e8f0',
                        background:
                          activeField === 'NAME'
                            ? '#ffffff'
                            : isNameValid
                              ? '#f0fdf4'
                              : '#f8fafc',
                        color: '#0f172a',
                        fontSize: '24px',
                        fontWeight: 800,
                        padding: '0 62px 0 24px',
                        boxShadow:
                          activeField === 'NAME'
                            ? '0 0 0 5px rgba(16, 185, 129, 0.16), 0 8px 20px rgba(15, 23, 42, 0.08)'
                            : 'inset 0 1px 2px rgba(15, 23, 42, 0.03)',
                        cursor: 'pointer',
                        outline: 'none',
                        transition: 'all 0.2s cubic-bezier(0.22, 1, 0.36, 1)',
                        boxSizing: 'border-box',
                      }}
                    />
                    {isNameValid && (
                      <div
                        className="kiosk-signup-check-pop"
                        style={{
                          position: 'absolute',
                          right: '18px',
                          top: '50%',
                          transform: 'translateY(-50%)',
                          width: '32px',
                          height: '32px',
                          borderRadius: '50%',
                          background: '#10b981',
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          boxShadow: '0 4px 12px rgba(16, 185, 129, 0.35)',
                          pointerEvents: 'none',
                        }}
                      >
                        <Check size={18} strokeWidth={3.5} />
                      </div>
                    )}
                  </div>
                </div>

                {/* 성별 선택 (부드러운 슬라이딩 필 세그먼트 컨트롤 · 여성 회원 미선택 누락 방지 힌트 강화) */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <label style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', letterSpacing: '-0.3px' }}>
                      {lang === 'EN' ? 'Gender' : '성별 선택'}
                    </label>
                    {genderTouched ? (
                      <span
                        className="kiosk-signup-check-pop"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '13px',
                          fontWeight: 900,
                      color: gender === 'F' ? '#7D5F2E' : 'var(--kiosk-primary, #143B2E)',
                      background: gender === 'F' ? '#F3ECE0' : 'var(--kiosk-sage-bg, #E3F2EA)',
                      padding: '3px 10px',
                      borderRadius: '999px',
                      border: gender === 'F' ? '1px solid var(--kiosk-accent-border, #DEC08F)' : '1px solid var(--kiosk-sage-border, #8FC4AA)',
                    }}
                  >
                    <Check size={12} strokeWidth={3.5} />
                    {gender === 'F'
                      ? (lang === 'EN' ? 'Female' : '여성 선택됨')
                      : (lang === 'EN' ? 'Male' : '남성 선택됨')}
                  </span>
                ) : (
                  <span
                    style={{
                      fontSize: '13px',
                      fontWeight: 800,
                      color: '#7D5F2E',
                      background: '#F3ECE0',
                      padding: '3px 10px',
                      borderRadius: '999px',
                      border: '1px solid var(--kiosk-accent-border, #DEC08F)',
                    }}
                  >
                    {lang === 'EN' ? 'Tap Female if applicable' : '여성 분은 [여성 ♀]을 눌러주세요'}
                  </span>
                )}
              </div>
              <div
                style={{
                  position: 'relative',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  padding: '6px',
                  borderRadius: '20px',
                  background: 'var(--kiosk-recessed, #E7E3D9)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  height: '74px',
                  boxSizing: 'border-box',
                }}
              >
                {/* 슬라이딩 강조 필 (남: 매트 헤리티지 포레스트 / 여: 샴페인 브론즈) */}
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: '6px',
                    bottom: '6px',
                    left: '6px',
                    width: 'calc(50% - 6px)',
                    borderRadius: '15px',
                    background:
                      gender === 'F'
                        ? 'linear-gradient(135deg, var(--kiosk-accent, #B38E52) 0%, #8A6B38 100%)'
                        : 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
                    boxShadow:
                      gender === 'F'
                        ? '0 6px 18px rgba(138, 107, 56, 0.28)'
                        : '0 6px 18px rgba(15, 36, 29, 0.24)',
                    transform: gender === 'F' ? 'translateX(100%)' : 'translateX(0%)',
                    transition: 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), background 0.24s ease',
                    pointerEvents: 'none',
                  }}
                />
                {([['M', lang === 'EN' ? 'Male ♂' : '남성 ♂'], ['F', lang === 'EN' ? 'Female ♀' : '여성 ♀']] as const).map(([val, label]) => {
                  const isSelected = gender === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      data-testid={`member-gender-${val}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setGender(val);
                        setGenderTouched(true);
                        if (activeField === 'NAME' && isNameValid) {
                          setActiveField(isHpValid ? null : 'HP');
                        }
                      }}
                      className="kiosk-signup-tactile"
                      style={{
                        position: 'relative',
                        zIndex: 1,
                        height: '100%',
                        fontSize: '21px',
                        fontWeight: isSelected ? 950 : 850,
                        borderRadius: '15px',
                        border: 'none',
                        background: 'transparent',
                        color: isSelected ? 'var(--kiosk-surface-soft, #FAF8F2)' : 'var(--kiosk-ink-body, #4D5A54)',
                            cursor: 'pointer',
                            transition: 'color 0.22s ease',
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 약관 동의 그룹 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '2px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <label style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', letterSpacing: '-0.3px' }}>
                      {lang === 'EN' ? '3. Privacy & Terms' : '③ 약관 동의'}
                    </label>
                    {isTermsValid ? (
                      <span
                        className="kiosk-signup-check-pop"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '14px',
                          fontWeight: 900,
                          color: '#059669',
                          background: '#ecfdf5',
                          padding: '3px 10px',
                          borderRadius: '999px',
                          border: '1px solid #a7f3d0',
                        }}
                      >
                        <Check size={13} strokeWidth={3.5} />
                        {lang === 'EN' ? 'Agreed' : '동의 완료'}
                      </span>
                    ) : isTermsTurn ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '13px',
                          fontWeight: 900,
                          color: '#ffffff',
                          background: '#059669',
                          padding: '4px 11px',
                          borderRadius: '999px',
                          boxShadow: '0 3px 10px rgba(5, 150, 105, 0.28)',
                        }}
                      >
                        {lang === 'EN' ? 'Tap below!' : '마지막 단계 · 터치!'}
                      </span>
                    ) : null}
                  </div>
                  {/* ⚡ 1터치 전체 동의 대형 글로우 카드 (이름·번호 완료 시 바통 터치 두근두근 강조) */}
                  <button
                    type="button"
                    data-testid="member-register-all-agree-btn"
                    onClick={() => {
                      if (activeField === 'NAME') setActiveField(null);
                      const nextState = !(privacyAgree && marketingAgree);
                      setPrivacyAgree(nextState);
                      setMarketingAgree(nextState);
                    }}
                    className={`kiosk-signup-tactile${isTermsTurn ? ' kiosk-signup-terms-invite' : ''}`}
                    style={{
                      width: '100%',
                      padding: '16px 20px',
                      borderRadius: '18px',
                      border: (privacyAgree && marketingAgree)
                        ? '2px solid #059669'
                        : isTermsTurn
                          ? '2px solid #059669'
                          : '2px solid #a7f3d0',
                      background: (privacyAgree && marketingAgree)
                        ? 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)'
                        : isTermsTurn
                          ? 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)'
                          : '#f0fdf4',
                      color: (privacyAgree && marketingAgree) || isTermsTurn ? '#065f46' : '#0f172a',
                      fontSize: '18px',
                      fontWeight: 900,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      cursor: 'pointer',
                      boxShadow: isTermsTurn
                        ? '0 10px 24px rgba(5, 150, 105, 0.24)'
                        : (privacyAgree && marketingAgree)
                          ? '0 8px 20px rgba(16, 185, 129, 0.16)'
                          : '0 3px 10px rgba(16, 185, 129, 0.08)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '13px', minWidth: 0 }}>
                      <div
                        key={`all-agree-${privacyAgree && marketingAgree ? 'on' : 'off'}`}
                        className={(privacyAgree && marketingAgree) ? 'kiosk-signup-check-pop' : undefined}
                        style={{
                          width: '28px',
                          height: '28px',
                          borderRadius: '9px',
                          backgroundColor: (privacyAgree && marketingAgree) ? '#059669' : '#ffffff',
                          border: (privacyAgree && marketingAgree) ? 'none' : '2px solid #10b981',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#ffffff',
                          flexShrink: 0,
                          boxShadow: (privacyAgree && marketingAgree)
                            ? '0 4px 10px rgba(5, 150, 105, 0.35)'
                            : 'none',
                        }}
                      >
                        {(privacyAgree && marketingAgree) && <Check size={17} strokeWidth={3.5} />}
                      </div>
                      <span style={{ letterSpacing: '-0.3px', textAlign: 'left' }}>
                        {lang === 'EN'
                          ? '⚡ Agree to All Terms (Required + Optional)'
                          : '⚡ 전체 약관 동의 (필수 + 선택 혜택 알림)'}
                      </span>
                    </div>
                    {isTermsTurn && (
                      <span
                        style={{
                          flexShrink: 0,
                          padding: '5px 12px',
                          borderRadius: '999px',
                          background: '#059669',
                          color: '#ffffff',
                          fontSize: '14px',
                          fontWeight: 900,
                          letterSpacing: '-0.2px',
                          boxShadow: '0 4px 10px rgba(5, 150, 105, 0.3)',
                        }}
                      >
                        {lang === 'EN' ? 'Tap!' : '터치!'}
                      </span>
                    )}
                  </button>

                  {/* [필수] 개인정보 수집 및 이용 동의 */}
                  <div
                    className="kiosk-signup-tactile"
                    style={{
                      padding: '14px 18px',
                      borderRadius: '16px',
                      border: privacyAgree ? '1px solid rgba(16, 185, 129, 0.50)' : '1px solid #e2e8f0',
                      background: privacyAgree ? 'rgba(16, 185, 129, 0.06)' : '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div
                      onClick={() => {
                        if (activeField === 'NAME') setActiveField(null);
                        setPrivacyAgree(!privacyAgree);
                      }}
                      style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', flex: 1 }}
                    >
                      <div
                        key={`priv-${privacyAgree ? 'on' : 'off'}`}
                        className={privacyAgree ? 'kiosk-signup-check-pop' : undefined}
                        style={{
                          width: '24px',
                          height: '24px',
                          borderRadius: '8px',
                          backgroundColor: privacyAgree ? '#059669' : '#ffffff',
                          border: privacyAgree ? 'none' : '2px solid #cbd5e1',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#ffffff',
                          flexShrink: 0,
                        }}
                      >
                        {privacyAgree && <Check size={14} strokeWidth={3.5} />}
                      </div>
                      <span style={{ fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                        {lang === 'EN' ? '[Required] Privacy Policy Agreement' : '[필수] 개인정보 수집 및 이용 동의'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (activeField === 'NAME') setActiveField(null);
                        const fallback = (lang === 'EN' || lang === 'en') ? DEFAULT_TERMS.EN : DEFAULT_TERMS.KO;
                        setModalTerms({
                          title: (lang === 'EN' ? fallback.privacy_title : termsData?.privacy_title) || fallback.privacy_title,
                          content: termsData?.privacy_content || fallback.privacy_content,
                        });
                      }}
                      style={{
                        padding: '5px 12px',
                        borderRadius: '8px',
                        border: '1px solid #e2e8f0',
                        background: '#f8fafc',
                        fontSize: '14px',
                        fontWeight: 700,
                        color: '#64748b',
                        cursor: 'pointer',
                      }}
                    >
                      {lang === 'EN' ? 'Details' : '전문보기'}
                    </button>
                  </div>

                  {/* [선택] 마케팅 수신 동의 */}
                  <div
                    className="kiosk-signup-tactile"
                    style={{
                      padding: '14px 18px',
                      borderRadius: '16px',
                      border: marketingAgree ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid #e2e8f0',
                      background: marketingAgree ? 'rgba(16, 185, 129, 0.05)' : '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div
                      onClick={() => {
                        if (activeField === 'NAME') setActiveField(null);
                        setMarketingAgree(!marketingAgree);
                      }}
                      style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', flex: 1 }}
                    >
                      <div
                        key={`mkt-${marketingAgree ? 'on' : 'off'}`}
                        className={marketingAgree ? 'kiosk-signup-check-pop' : undefined}
                        style={{
                          width: '24px',
                          height: '24px',
                          borderRadius: '8px',
                          backgroundColor: marketingAgree ? '#059669' : '#ffffff',
                          border: marketingAgree ? 'none' : '2px solid #cbd5e1',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#ffffff',
                          flexShrink: 0,
                        }}
                      >
                        {marketingAgree && <Check size={14} strokeWidth={3.5} />}
                      </div>
                      <span style={{ fontSize: '17px', fontWeight: 700, color: '#475569' }}>
                        {lang === 'EN' ? '[Optional] Marketing & Event Notifications' : '[선택] 혜택 및 이벤트 알림(마케팅) 수신'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (activeField === 'NAME') setActiveField(null);
                        const fallback = (lang === 'EN' || lang === 'en') ? DEFAULT_TERMS.EN : DEFAULT_TERMS.KO;
                        setModalTerms({
                          title: (lang === 'EN' ? fallback.marketing_title : termsData?.marketing_title) || fallback.marketing_title,
                          content: termsData?.marketing_content || fallback.marketing_content,
                        });
                      }}
                      style={{
                        padding: '5px 12px',
                        borderRadius: '8px',
                        border: '1px solid #e2e8f0',
                        background: '#f8fafc',
                        fontSize: '14px',
                        fontWeight: 700,
                        color: '#64748b',
                        cursor: 'pointer',
                      }}
                    >
                      {lang === 'EN' ? 'Details' : '전문보기'}
                    </button>
                  </div>
                </div>
              </div>

              {/* 우측: 휴대폰 번호 3-4-4 도트 디스플레이 + 3D 햅틱 키패드(스포트라이트 전용) + Shimmer CTA */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', alignItems: 'center' }}>
                <div
                  data-testid="member-hp-section"
                  style={{
                    width: 'calc(100% + 24px)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '14px',
                    alignItems: 'center',
                    padding: '12px',
                    margin: '-12px -12px -6px -12px',
                    borderRadius: '26px',
                    background: isHpTurn ? 'rgba(236, 253, 245, 0.58)' : 'transparent',
                    border: isHpTurn ? '2px solid #10b981' : '2px solid transparent',
                    transition: 'background 0.24s ease, border-color 0.24s ease, box-shadow 0.24s ease',
                    boxSizing: 'border-box',
                  }}
                  className={isHpTurn ? 'kiosk-signup-hp-spotlight' : undefined}
                >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <label style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', letterSpacing: '-0.3px' }}>
                      {lang === 'EN' ? '2. Mobile Number' : '② 휴대폰 번호 (010 제외 8자리)'}
                    </label>
                    {isHpValid ? (
                      <span
                        className="kiosk-signup-check-pop"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '14px',
                          fontWeight: 900,
                          color: '#059669',
                          background: '#ecfdf5',
                          padding: '3px 10px',
                          borderRadius: '999px',
                          border: '1px solid #a7f3d0',
                          flexShrink: 0,
                        }}
                      >
                        <Check size={13} strokeWidth={3.5} />
                        {lang === 'EN' ? 'OK' : '입력 완료'}
                      </span>
                    ) : isHpTurn ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          fontSize: '13px',
                          fontWeight: 900,
                          color: '#ffffff',
                          background: '#059669',
                          padding: '4px 11px',
                          borderRadius: '999px',
                          boxShadow: '0 3px 10px rgba(5, 150, 105, 0.28)',
                          flexShrink: 0,
                        }}
                      >
                        {lang === 'EN' ? 'Next · Tap digits' : '지금 입력!'}
                      </span>
                    ) : null}
                  </div>

                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveField('HP');
                    }}
                    style={{
                      width: '100%',
                      padding: '14px 18px 11px 18px',
                      background: isHpValid ? '#f0fdf4' : isHpTurn ? '#ffffff' : '#f8fafc',
                      border: isHpValid
                        ? '2px solid #10b981'
                        : isHpTurn
                          ? '2px solid #059669'
                          : '1px solid #e2e8f0',
                      borderRadius: '20px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      boxShadow: isHpValid
                        ? '0 0 0 4px rgba(16, 185, 129, 0.12)'
                        : isHpTurn
                          ? '0 0 0 5px rgba(16, 185, 129, 0.16), 0 8px 18px rgba(15, 23, 42, 0.06)'
                          : 'inset 0 2px 4px rgba(15, 23, 42, 0.03)',
                      transition: 'all 0.2s ease',
                      boxSizing: 'border-box',
                      cursor: 'pointer',
                    }}
                  >
                    <div
                      key={hpPopTick}
                      data-testid="member-hp-display"
                      className={hp ? 'kiosk-signup-digit-pop' : undefined}
                      style={{
                        fontSize: '33px',
                        fontWeight: 950,
                        color: hp ? '#0f172a' : '#94a3b8',
                        letterSpacing: '1.2px',
                        lineHeight: 1.15,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {!hp ? (
                        '010-0000-0000'
                      ) : isDefault010PrefixOnly ? (
                        <>
                          <span style={{ color: '#059669' }}>010-</span>
                          <span style={{ color: '#cbd5e1' }}>0000-0000</span>
                        </>
                      ) : (
                        formatPhoneNumber(hp)
                      )}
                    </div>

                    {/* 3-4-4 실시간 자릿수 도트 인디케이터 */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }} aria-hidden="true">
                      {[0, 1, 2, -1, 3, 4, 5, 6, -2, 7, 8, 9, 10].map((slot) => {
                        if (slot < 0) {
                          return (
                            <span
                              key={`sep-${slot}`}
                              style={{ width: '6px', height: '2px', borderRadius: '999px', background: '#cbd5e1', margin: '0 2px' }}
                            />
                          );
                        }
                        const filled = cleanHpDigits.length > slot;
                        return (
                          <span
                            key={`dot-${slot}`}
                            style={{
                              width: filled ? '8px' : '6px',
                              height: filled ? '8px' : '6px',
                              borderRadius: '50%',
                              background: filled ? '#10b981' : '#cbd5e1',
                              boxShadow: filled ? '0 0 8px rgba(16, 185, 129, 0.65)' : 'none',
                              transition: 'all 0.16s cubic-bezier(0.34, 1.56, 0.64, 1)',
                            }}
                          />
                        );
                      })}
                    </div>

                    {/* 010 기본 입력 / 자동 흡수 / 남은 자릿수 1줄 가이드 */}
                    <div
                      style={{
                        fontSize: '13px',
                        fontWeight: 800,
                        color: phoneAutoAbsorbedHint || isHpValid ? '#047857' : '#64748b',
                        letterSpacing: '-0.2px',
                        minHeight: '16px',
                      }}
                    >
                      {phoneAutoAbsorbedHint
                        ? (lang === 'EN'
                            ? '✓ 010 linked · Keep typing the remaining 8 digits'
                            : '✓ 010 자동 연결됨 · 뒷번호 8자리를 계속 눌러주세요')
                        : isHpValid
                          ? (lang === 'EN' ? '✓ Mobile number ready' : '✓ 번호 입력 완료 · 왼쪽 약관에 동의해 주세요')
                          : isDefault010PrefixOnly
                            ? (lang === 'EN'
                                ? '010 pre-filled · Enter 8 digits (or Backspace for 011/016)'
                                : '010 기본 입력됨 · 뒷번호 8자리만 누르세요 (011 등은 ←)')
                            : (lang === 'EN'
                                ? `${remainingHpDigits} more digit(s) needed`
                                : `앞으로 ${remainingHpDigits}자리 더 눌러주세요`)}
                    </div>
                  </div>
                </div>

                {/* 3D 햅틱 텐키 그리드 (눌림 물리 감각 + 에메랄드 글로우) */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: '10px',
                    width: '100%',
                  }}
                >
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
                    <button
                      type="button"
                      key={n}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNumClick(n);
                      }}
                      className={`kiosk-signup-num-key${lastPressedKey === n ? ' is-pressed' : ''}`}
                      style={{
                        height: '74px',
                        fontSize: '30px',
                        fontWeight: 900,
                        borderRadius: '18px',
                        background: '#ffffff',
                        color: '#0f172a',
                        border: isHpTurn ? '1px solid #a7f3d0' : '1px solid #e2e8f0',
                        boxShadow: isHpTurn
                          ? '0 4px 0 #a7f3d0, 0 6px 14px rgba(16, 185, 129, 0.08)'
                          : '0 4px 0 #e2e8f0, 0 6px 14px rgba(15, 23, 42, 0.05)',
                        cursor: 'pointer',
                      }}
                    >
                      {n}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClearPhone();
                    }}
                    className="kiosk-signup-tactile"
                    style={{
                      height: '74px',
                      fontSize: '17px',
                      fontWeight: 850,
                      color: '#dc2626',
                      borderRadius: '18px',
                      background: '#fef2f2',
                      border: '1px solid #fecaca',
                      boxShadow: '0 4px 0 #fecaca',
                      cursor: 'pointer',
                    }}
                  >
                    {lang === 'EN' ? 'Clear' : '전체 지움'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleNumClick('0');
                    }}
                    className={`kiosk-signup-num-key${lastPressedKey === '0' ? ' is-pressed' : ''}`}
                    style={{
                      height: '74px',
                      fontSize: '30px',
                      fontWeight: 900,
                      borderRadius: '18px',
                      background: '#ffffff',
                      color: '#0f172a',
                      border: isHpTurn ? '1px solid #a7f3d0' : '1px solid #e2e8f0',
                      boxShadow: isHpTurn
                        ? '0 4px 0 #a7f3d0, 0 6px 14px rgba(16, 185, 129, 0.08)'
                        : '0 4px 0 #e2e8f0, 0 6px 14px rgba(15, 23, 42, 0.05)',
                      cursor: 'pointer',
                    }}
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleBackspace();
                    }}
                    className={`kiosk-signup-num-key${lastPressedKey === 'BACK' ? ' is-pressed' : ''}`}
                    style={{
                      height: '74px',
                      borderRadius: '18px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: '#f8fafc',
                      color: '#334155',
                      border: '1px solid #e2e8f0',
                      boxShadow: '0 4px 0 #e2e8f0',
                      cursor: 'pointer',
                    }}
                    aria-label={lang === 'EN' ? 'Backspace' : '지우기'}
                  >
                    <Delete size={26} strokeWidth={2.4} />
                  </button>
                </div>
                </div>

                {/* 최종 CTA 버튼: 미완성 시 정돈된 슬레이트 대기 + 완성 순간 에메랄드 Shimmer & 두근두근 점등! */}
                <button
                  type="submit"
                  data-testid="member-register-submit-btn"
                  disabled={loading}
                  className={isFormReady && !loading ? 'kiosk-signup-cta-ready' : 'kiosk-signup-tactile'}
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: '82px',
                    borderRadius: '22px',
                    fontSize: '23px',
                    fontWeight: 950,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '2px',
                    marginTop: '6px',
                      background: isFormReady
                        ? 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)'
                        : 'linear-gradient(135deg, var(--kiosk-ink-body, #4D5A54) 0%, #3A4641 100%)',
                      color: 'var(--kiosk-surface-soft, #FAF8F2)',
                      border: isFormReady
                        ? '2px solid var(--kiosk-accent, #B38E52)'
                        : '2px solid rgba(148, 163, 184, 0.25)',
                      cursor: loading ? 'not-allowed' : 'pointer',
                      opacity: loading ? 0.72 : 1,
                      boxShadow: isFormReady
                        ? '0 14px 32px rgba(15, 36, 29, 0.34), inset 0 2px 0 rgba(255, 255, 255, 0.20)'
                        : '0 6px 18px rgba(15, 36, 29, 0.16)',
                    transition: 'background 0.3s ease, box-shadow 0.3s ease, border-color 0.3s ease',
                    letterSpacing: '-0.4px',
                  }}
                >
                  {isFormReady && !loading && (
                    <span className="kiosk-signup-cta-shimmer-track" aria-hidden="true" />
                  )}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', position: 'relative', zIndex: 1 }}>
                    <Sparkles size={24} style={{ color: isFormReady ? '#fde68a' : '#94a3b8' }} />
                    {loading
                      ? (lang === 'EN' ? 'Processing...' : '가입 처리 중...')
                      : (faceTerminalEnabled
                          ? (lang === 'EN' ? 'Next Step (Face ID) ›' : '다음 단계 (안면 등록) ›')
                          : (lang === 'EN' ? 'Complete Sign Up ›' : '간편 회원가입 완료 ›'))}
                  </span>
                  {!isFormReady && !loading && nextMissingHint && (
                    <span style={{ fontSize: '13px', fontWeight: 700, color: '#cbd5e1', opacity: 0.9 }}>
                      {nextMissingHint}
                    </span>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {/* 하단 가상 키보드 영역 바인딩 (가입 카드 바로 아래 일체형 도킹 · 이름 전용 3줄 자판 + 하단 초대형 풀폭 완료 버튼) */}
      {isKeyboardOpen && (() => {
        const displayShortName = trimmedName.length > 10 ? `${trimmedName.slice(0, 10)}…` : trimmedName;
        const bottomDoneLabel = isNameValid
          ? isHpValid
            ? (lang === 'EN' ? `Done ("${displayShortName}")` : `"${displayShortName}" 입력 완료`)
            : (lang === 'EN'
                ? `Done ("${displayShortName}") · Enter Phone ›`
                : `"${displayShortName}" 입력 완료 · 휴대폰 번호 입력하기 ›`)
          : (lang === 'EN' ? 'Done · Next Step ›' : '입력 완료 · 다음 단계로 ›');
        const bottomDoneHint = isNameValid
          ? isHpValid
            ? undefined
            : (lang === 'EN' ? 'Tap to move to mobile number entry' : '누르시면 오른쪽 휴대폰 번호 입력으로 바로 이동합니다')
          : (lang === 'EN' ? 'Enter at least 2 characters above' : '위 자판으로 성함을 2글자 이상 입력해 주세요');
        return (
          <VirtualKeyboard
            key={activeField}
            value={name}
            onChange={(val) => {
              setErrorMsg('');
              setName(val.slice(0, 50));
            }}
            onSubmit={handleNameKeyboardSubmit}
            onClose={handleNameKeyboardClose}
            submitPlacement="bottom"
            hideNumberRow={true}
            submitLabel={bottomDoneLabel}
            submitHint={bottomDoneHint}
            submitTone={isNameValid ? 'emerald' : 'dark'}
            anchorSelector='[data-testid="member-name-input"]'
            docked={true}
          />
        );
      })()}

      {/* 약관 전문 열람 팝업 모달 (Why H-05/HIGH-2: KioskBottomBar 99990 위 · 전역 차단/관리자 모달 99998~100050 아래 99995로 계층 고정 + zoomScale 동기화) */}
      {modalTerms && (() => {
        const containerEl = typeof document !== 'undefined' ? (document.querySelector('.kiosk-container') as HTMLElement | null) : null;
        const inlineZoom = containerEl?.style?.zoom ? parseFloat(containerEl.style.zoom) : NaN;
        let savedZoom = 1;
        try {
          if (typeof localStorage !== 'undefined') {
            savedZoom = parseFloat(localStorage.getItem('kiosk_zoom_scale') || '1');
          }
        } catch {
          savedZoom = 1;
        }
        const portalZoom =
          Number.isFinite(inlineZoom) && inlineZoom > 0
            ? inlineZoom
            : Number.isFinite(savedZoom) && savedZoom > 0
              ? savedZoom
              : 1;
        const modalNode = (
          <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zoom: portalZoom,
            zIndex: 99995,
            padding: '24px'
          }}>
            <div style={{
              background: '#ffffff',
              borderRadius: '24px',
              maxWidth: '680px',
              width: '100%',
              maxHeight: '80vh',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 20px 50px rgba(0,0,0,0.3)',
              overflow: 'hidden'
            }}>
              <div style={{ padding: '24px', borderBottom: '1px solid #e5e5ea', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '22px', fontWeight: 900, color: '#1d1d1f', margin: 0 }}>{modalTerms.title}</h3>
                <button
                  type="button"
                  onClick={() => setModalTerms(null)}
                  style={{ padding: '8px', borderRadius: '50%', border: 'none', background: '#f5f5f7', cursor: 'pointer' }}
                >
                  <X size={20} color="#1d1d1f" />
                </button>
              </div>
              <div style={{ padding: '24px', overflowY: 'auto', fontSize: '15px', lineHeight: 1.6, color: '#333336', whiteSpace: 'pre-wrap' }}>
                {modalTerms.content}
              </div>
              <div style={{ padding: '16px 24px', borderTop: '1px solid #e5e5ea', display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  onClick={() => setModalTerms(null)}
                  style={{
                    padding: '12px 28px',
                    borderRadius: '999px',
                    background: '#1d1d1f',
                    color: '#ffffff',
                    fontWeight: 800,
                    fontSize: '16px',
                    border: 'none',
                    cursor: 'pointer'
                  }}
                >
                  {lang === 'EN' ? 'Close' : '확인 및 닫기'}
                </button>
              </div>
            </div>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
      })()}
    </div>
  );
};

export default MemberRegister;

