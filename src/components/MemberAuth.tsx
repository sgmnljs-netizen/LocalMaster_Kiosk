import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Camera, User, X, Check, ArrowRight, Smartphone, QrCode, Delete, Hash, CreditCard, Wifi } from 'lucide-react';
import { api, isDemoEnvironment, Member, Bay } from '../services/api';
import { useHardwareScanner } from '../services/hardware/hooks/useHardwareScanner';
import {
  useKioskSettings,
  resolveEnabledAuthModes,
  resolveEffectiveAuthMode,
  isKioskMenuEnabled,
} from '../stores/kioskSettings';
import { TimeMaster, type KioskBreakTimeSlot } from '../utils/timeMaster';
import { KioskTimeDisplay } from './common/KioskTimeDisplay';
import { schedulePhone8AutoSubmit } from '../utils/kioskFlowPolicy';
import { maskDisplayName, maskName } from '../utils/masking';
import { isKioskWebcamBrowserSupported, isKioskWebcamPolicy } from '../utils/kioskWebcamCapture';

export type AuthMode = 'SMART_TAG' | 'PHONE_KEYPAD' | 'QR_SCAN' | 'FACE';

type MemberLookupEnvelope = Partial<Member> & {
  candidates?: Member[];
  duplicate?: boolean;
  error?: string;
};

interface LmNfcTagEventDetail {
  member_no?: string;
  token_or_uid?: string;
  tag_uid?: string;
  query?: string;
  hp?: string;
  rssi?: number;
  auth_type?: 'BLE' | 'NFC' | 'QR';
}

declare global {
  interface Window {
    __LM_TRIGGER_SMART_AUTH__?: (
      tokenOrUid: string,
      rssi?: number,
      authType?: 'BLE' | 'NFC' | 'QR'
    ) => Promise<void>;
  }
}

// [H-4] MemberAuth 언마운트 후 즉시 재진입 시에도 앞사람 BLE 시퀀스를 재소비하지 않도록 모듈 레벨 기억
let _lastGlobalHandledBleSeq = 0;

const AUTH_MODE_SHORT_LABELS: Record<AuthMode, string> = {
  SMART_TAG: '앱 스마트 체크인',
  PHONE_KEYPAD: '전화번호',
  QR_SCAN: 'QR 스캔',
  FACE: '안면 인식',
};

export function buildMaskedName(name?: string | null): string {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return '';
  return maskName(trimmed);
}

export interface FaceScanResolutionGuardInput {
  aborted: boolean;
  isCurrentController: boolean;
  isMounted: boolean;
  hasDetectedMember: boolean;
  hasDuplicateCandidates: boolean;
  isAuthConfirmed: boolean;
}

export function shouldAcceptFaceScanResolution(input: FaceScanResolutionGuardInput): boolean {
  return (
    !input.aborted &&
    input.isCurrentController &&
    input.isMounted &&
    !input.hasDetectedMember &&
    !input.hasDuplicateCandidates &&
    !input.isAuthConfirmed
  );
}

export interface FaceScanErrorAction {
  errorMsg: string;
  duplicateCandidates?: Member[];
  hardwareTimeout?: {
    code: 'ERR_HARDWARE_TIMEOUT';
    message: string;
  };
}

export function resolveFaceScanErrorAction(err: unknown): FaceScanErrorAction {
  const lookupErr = err as {
    status?: number;
    inactive?: boolean;
    duplicate?: boolean;
    networkError?: boolean;
    message?: string;
    detail?: string;
    candidates?: Member[];
    response?: { status?: number; data?: { detail?: string; candidates?: Member[] } };
  } | null;
  const status = lookupErr?.response?.status || lookupErr?.status;
  const detail = String(lookupErr?.response?.data?.detail || lookupErr?.detail || lookupErr?.message || '');
  const candidates = lookupErr?.candidates || lookupErr?.response?.data?.candidates;

  if (status === 403 || lookupErr?.inactive) {
    return {
      errorMsg:
        detail || '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.',
    };
  }
  if (Array.isArray(candidates) && candidates.length > 0) {
    return {
      errorMsg: '',
      duplicateCandidates: candidates,
    };
  }
  if (status === 409 || lookupErr?.duplicate) {
    return {
      errorMsg: detail || '동일한 번호를 사용하는 회원이 여러 명 있습니다. 프런트 데스크에 문의해 주세요.',
    };
  }
  if (status === 401) {
    return {
      errorMsg: detail || '키오스크 기기 인증(X-Device-Key)이 유효하지 않습니다. 카운터에 문의해 주세요.',
    };
  }
  if (status === 422 || status === 429) {
    return {
      errorMsg:
        detail ||
        (status === 429
          ? '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'
          : '안면인식 요청 형식이 올바르지 않습니다. 프런트 데스크에 문의해 주세요.'),
    };
  }
  if (status === 400) {
    return {
      errorMsg: detail || '유효하지 않은 회원 정보입니다. 프런트 데스크에 문의해 주세요.',
    };
  }
  if (status === 503 || (typeof status === 'number' && status >= 500) || lookupErr?.networkError) {
    return {
      errorMsg: detail || '서버와 일시적으로 통신할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    };
  }
  return {
    errorMsg: '안면인식 장치 응답 지연이 발생했습니다.',
    hardwareTimeout: {
      code: 'ERR_HARDWARE_TIMEOUT',
      message: '안면인식 스캔 모듈로부터 데이터를 수신하는 데 실패했습니다. 응답 타임아웃.',
    },
  };
}

export interface SmartTagTriggerGuardInput {
  isSearching: boolean;
  hasDetectedMember: boolean;
  hasDuplicateCandidates: boolean;
  isAuthConfirmed: boolean;
}

export function shouldAcceptSmartTagTrigger(input: SmartTagTriggerGuardInput): boolean {
  return (
    !input.isSearching &&
    !input.hasDetectedMember &&
    !input.hasDuplicateCandidates &&
    !input.isAuthConfirmed
  );
}

export interface BlePollDetectionGuardInput extends SmartTagTriggerGuardInput {
  cancelled: boolean;
  detected?: boolean;
  token?: unknown;
  seq?: unknown;
  lastHandledSeq: number;
}

export function shouldAcceptBlePollDetection(input: BlePollDetectionGuardInput): boolean {
  return (
    !input.cancelled &&
    Boolean(input.detected) &&
    Boolean(input.token) &&
    typeof input.seq === 'number' &&
    input.seq > input.lastHandledSeq &&
    shouldAcceptSmartTagTrigger(input)
  );
}

export function resolveBleClearOptionsForDismiss(
  bleTokenRef: { current: string | null },
  cooldownSec: number = 10
): { token: string; cooldownSec: number } | null {
  const bleToken = bleTokenRef.current;
  bleTokenRef.current = null;
  if (!bleToken) return null;
  return { token: bleToken, cooldownSec };
}

export function confirmDetectedMemberOnce<T>(
  lockRef: { current: boolean },
  target: T | null,
  onConfirm: (member: T) => void
): boolean {
  if (!target || lockRef.current) {
    return false;
  }
  lockRef.current = true;
  onConfirm(target);
  return true;
}

interface MemberAuthProps {
  initialAuthMode?: AuthMode;
  forceInitialAuthMode?: boolean;
  faceTerminalEnabled?: boolean;
  enabledAuthModes?: AuthMode[];
  defaultAuthMode?: AuthMode;
  disallowQrScan?: boolean;
  isSubModal?: boolean;
  /** true(기본 Fail-Closed): "OOO 회원님, 본인이 맞으신가요?" 2차 팝업 유지 / false: 다음 화면 직행 */
  requireConfirmModal?: boolean;
  /** true: 전화번호 뒷 8자리 입력 완료 시 디바운스 후 자동 조회 */
  autoSubmitPhone8?: boolean;
  autoSubmitPhoneDelayMs?: number;
  selectedBayNo?: number | null;
  selectedBayNos?: number[];
  selectedBay?: Bay | null;
  bays?: Bay[];
  prepareMin?: number;
  storeCloseTime?: string | null;
  storeOpenTime?: string | null;
  isStore24h?: boolean;
  storeBreakTimes?: KioskBreakTimeSlot[] | null;
  now?: Date;
  onAuthSuccess: (member: Member) => void;
  onCancel: () => void;
  onSignUpClick?: () => void;
  onSwitchToDaily?: () => void;
  onAuthError?: (code: string, detail: string) => void;
}

export const KIOSK_WEBCAM_LIVENESS_MAX_STRIKES = 3;

export interface KioskWebcamLivenessFallbackResult {
  shouldFallback: boolean;
  message: string;
}

/**
 * [SSOT] 키오스크 일반 웹캠 패시브 위변조 차단(MiniFASNet) 연속 실패 폴백 판정 (순수 함수).
 * - 3회 연속 차단 시 실제 회원 역광/안경 오거절로 인한 매장 마비를 막기 위해
 *   ERR_HARDWARE_TIMEOUT 대신 휴대폰 번호/스마트체크인 폴백 안내를 표출한다.
 */
export function resolveKioskWebcamLivenessFallback(
  spoofStreak: number
): KioskWebcamLivenessFallbackResult {
  if (spoofStreak >= KIOSK_WEBCAM_LIVENESS_MAX_STRIKES) {
    return {
      shouldFallback: true,
      message:
        '사진·화면 위변조가 감지되었거나 조명이 어둡습니다. 휴대폰 번호 또는 스마트 체크인으로 인증해 주세요.',
    };
  }
  return {
    shouldFallback: false,
    message: `사진·화면이 아닌 실제 얼굴을 정면으로 비춰 주세요 (${spoofStreak}/${KIOSK_WEBCAM_LIVENESS_MAX_STRIKES})`,
  };
}

export const MemberAuth: React.FC<MemberAuthProps> = ({ 
  initialAuthMode = 'SMART_TAG', 
  forceInitialAuthMode = false,
  faceTerminalEnabled = true,
  enabledAuthModes,
  defaultAuthMode,
  disallowQrScan = false,
  isSubModal = false,
  requireConfirmModal = true,
  autoSubmitPhone8 = false,
  autoSubmitPhoneDelayMs = 400,
  selectedBayNo,
  selectedBayNos,
  selectedBay,
  bays,
  prepareMin,
  storeCloseTime,
  storeOpenTime,
  isStore24h,
  storeBreakTimes,
  now,
  onAuthSuccess, 
  onCancel, 
  onSignUpClick,
  onSwitchToDaily,
  onAuthError
}) => {
  const { settings } = useKioskSettings();
  const isDemoMode = isDemoEnvironment();
  const baseAuthModes: AuthMode[] = isDemoMode
    ? ['FACE']
    : enabledAuthModes && enabledAuthModes.length > 0
      ? enabledAuthModes
      : resolveEnabledAuthModes(settings.authMethods, faceTerminalEnabled);
  const filteredAuthModes: AuthMode[] = isDemoMode
    ? ['FACE']
    : disallowQrScan
      ? baseAuthModes.filter((m) => m !== 'QR_SCAN')
      : baseAuthModes;
  const activeAuthModes: AuthMode[] =
    filteredAuthModes.length > 0
      ? filteredAuthModes
      : (faceTerminalEnabled !== false ? ['SMART_TAG', 'FACE'] : ['SMART_TAG']);

  const effectiveInitialMode: AuthMode = isDemoMode
    ? 'FACE'
    : resolveEffectiveAuthMode(
        initialAuthMode,
        defaultAuthMode ?? settings.defaultAuthMode,
        activeAuthModes,
        forceInitialAuthMode
      );

  const [rawAuthMode, setAuthMode] = useState<AuthMode>(effectiveInitialMode);
  const authMode: AuthMode = activeAuthModes.includes(rawAuthMode) ? rawAuthMode : effectiveInitialMode;
  const isSignUpAllowed = Boolean(onSignUpClick) && isKioskMenuEnabled('SIGNUP', settings.menuOverrides, true);

  const [errorMsg, setErrorMsg] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [isAuthConfirmed, setIsAuthConfirmed] = useState(false);
  const [phoneDigits, setPhoneDigits] = useState('');
  const [lastPressedKey, setLastPressedKey] = useState<string | null>(null);
  const [keypadPopTick, setKeypadPopTick] = useState<number>(0);
  
  // 1초 본인 확인 팝업용 회원 감지 상태 (3번 방어책)
  const [detectedMember, setDetectedMember] = useState<Member | null>(null);
  // 동일 휴대폰 번호(가족 공용 등) 다중 회원 후보 선택 모달 상태 (BUG-M02)
  const [duplicateCandidates, setDuplicateCandidates] = useState<Member[]>([]);
  
  // 안면 인식 관련 추가 상태
  const [faceScanning, setFaceScanning] = useState(false);
  const [faceMatchResult, setFaceMatchResult] = useState<Member | null>(null);
  const [faceCountdown, setFaceCountdown] = useState<number>(15);
  const [kioskWebcamActive, setKioskWebcamActive] = useState<boolean>(false);
  const [webcamHintMsg, setWebcamHintMsg] = useState<string>('');
  const [livenessFallbackSuggested, setLivenessFallbackSuggested] = useState<boolean>(false);

  // 🛡️ 비동기 타이머 및 네트워크 중단 제어용 refs
  const faceScanTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const faceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const webcamPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const webcamVideoRef = useRef<HTMLVideoElement | null>(null);
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const livenessStrikeRef = useRef<number>(0);

  const stopWebcamStream = useCallback(() => {
    if (webcamPollTimerRef.current) {
      clearInterval(webcamPollTimerRef.current);
      webcamPollTimerRef.current = null;
    }
    const stream = webcamStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore stop error
        }
      });
      webcamStreamRef.current = null;
    }
    if (webcamVideoRef.current) {
      try {
        webcamVideoRef.current.srcObject = null;
      } catch {
        // ignore detach error
      }
    }
    setKioskWebcamActive(false);
  }, []);
  const authTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSubmitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAutoSubmittedPhoneRef = useRef<string | null>(null);
  const faceAbortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const authConfirmedRef = useRef<boolean>(false);
  const isSearchingRef = useRef<boolean>(false);
  const detectedMemberRef = useRef<Member | null>(null);
  const duplicateCandidatesCountRef = useRef<number>(0);
  isSearchingRef.current = isSearching;
  detectedMemberRef.current = detectedMember;
  duplicateCandidatesCountRef.current = duplicateCandidates.length;

  // 키오스크 ↔ 로컬 하드웨어 브릿지 NFC/BLE 시퀀스 및 WebSocket 연결 ref
  const nfcBleWsRef = useRef<WebSocket | null>(null);
  const lastHandledBleSeqRef = useRef<number>(_lastGlobalHandledBleSeq);
  const lastDetectedBleTokenRef = useRef<string | null>(null);
  const onAuthErrorRef = useRef(onAuthError);
  onAuthErrorRef.current = onAuthError;
  const onAuthSuccessRef = useRef(onAuthSuccess);
  onAuthSuccessRef.current = onAuthSuccess;

  // 단일 인증 완료 헬퍼 (4개 채널 경로 통합 · requireConfirmModal=false 시 2차 팝업 없이 즉시 직행 + BLE 10초 대칭 쿨다운)
  // Why(옵션 A): 일반 단일 타석배정·라카·구매 퍼널은 후속 화면(ASSET_SELECT 등)이 성명·이용권·[다른 회원으로 변경]·확정 버튼을
  //              제공하므로 1.5초 단축 Lookback 매칭에서도 중복 2차 팝업을 생략하고, 파3·동반자·배리어프리(requireConfirmModal=true)에서만 팝업을 유지한다.
  const completeAuth = useCallback(
    (
      resolved: Member,
      authType?: 'BLE' | 'NFC' | 'QR' | 'FACE',
      options?: { forceConfirmModal?: boolean }
    ) => {
      // Why([B-01]): 비동기 회원 조회 응답이 [돌아가기]/언마운트 직후 도착할 때 지연 onAuthSuccess 호출로
      // 후속 고객 화면(일일권 구매 등)을 납치하고 앞 회원의 배급권을 오발급하는 사고를 원천 차단한다.
      if (!isMountedRef.current) return;
      if (!resolved.masked_name && resolved.member_name) {
        resolved.masked_name = buildMaskedName(resolved.member_name);
      }
      if (authType === 'QR' && !resolved.auth_channel) {
        resolved.auth_channel = 'QR';
      }
      if (authType !== 'BLE') {
        lastDetectedBleTokenRef.current = null;
      }

      const mustRequireConfirm =
        requireConfirmModal || Boolean(options?.forceConfirmModal);

      if (!mustRequireConfirm) {
        if (autoSubmitTimerRef.current) {
          clearTimeout(autoSubmitTimerRef.current);
          autoSubmitTimerRef.current = null;
        }
        if (faceAbortControllerRef.current) {
          faceAbortControllerRef.current.abort();
          faceAbortControllerRef.current = null;
        }
        stopWebcamStream();
        const clearOpts = resolveBleClearOptionsForDismiss(lastDetectedBleTokenRef, 10);
        if (clearOpts) {
          api.clearLocalBleCache(clearOpts);
        }
        detectedMemberRef.current = null;
        setDetectedMember(null);
        setFaceScanning(false);
        const accepted = confirmDetectedMemberOnce(authConfirmedRef, resolved, (m) => {
          setIsAuthConfirmed(true);
          onAuthSuccessRef.current(m);
        });
        if (!accepted) return;
        return;
      }

      detectedMemberRef.current = resolved;
      setDetectedMember(resolved);
    },
    [requireConfirmModal]
  );

  // [H-4] 인증 화면 언마운트(뒤로가기/홈/인증완료) 시 BLE 유래 활성 토큰이 남아 있으면 10초 재발화 억제
  useEffect(() => {
    isMountedRef.current = true;
    authConfirmedRef.current = false;
    setIsAuthConfirmed(false);
    return () => {
      isMountedRef.current = false;
      if (autoSubmitTimerRef.current) {
        clearTimeout(autoSubmitTimerRef.current);
        autoSubmitTimerRef.current = null;
      }
      if (keyFlashTimerRef.current) {
        clearTimeout(keyFlashTimerRef.current);
        keyFlashTimerRef.current = null;
      }
      const clearOpts = resolveBleClearOptionsForDismiss(lastDetectedBleTokenRef, 10);
      if (clearOpts) {
        api.clearLocalBleCache(clearOpts);
      }
    };
  }, []);

  // 🛡️ 안면 스캔 또는 서버 검색 등 능동 하드웨어/네트워크 진행 중에만 전역 비활동(Inactivity) 타이머 리셋 방어
  // (수동 입력 대기 모달인 detectedMember / duplicateCandidates 방치 시에는 전역 40초 초기화가 정상 작동해야 타인 계정 오인증 차단 가능)
  useEffect(() => {
    if (!faceScanning && !isSearching) return;
    // Why([M-10]): 80~90초 유휴 경계에서 BLE 태그/자동검색 진입 시 10초 첫 인터벌 전에 강제 종료되지 않도록 즉시 1회 선행 연장한다.
    window.dispatchEvent(new Event('keydown'));
    const keepAlive = setInterval(() => {
      window.dispatchEvent(new Event('keydown'));
    }, 10000);
    return () => clearInterval(keepAlive);
  }, [faceScanning, isSearching]);

  // 🛡️ 본인 확인 팝업(detectedMember) 무응답 방치 시 20초 후 자동 파기 + BLE 유래 토큰 한정 10초 재발화 억제 (C-2 계정 탈취 방어)
  useEffect(() => {
    if (!detectedMember) return;
    const dismissTimer = setTimeout(() => {
      const clearOpts = resolveBleClearOptionsForDismiss(lastDetectedBleTokenRef, 10);
      setDetectedMember(null);
      setPhoneDigits('');
      if (clearOpts) {
        api.clearLocalBleCache(clearOpts);
      }
    }, 20000);
    return () => clearTimeout(dismissTimer);
  }, [detectedMember]);

  // 스마트 태그 (NFC/BLE/QR) 감지 시 회원 수신 처리 (3번 본인 확인 팝업 유도)
  const handleSmartTagDetected = useCallback(async (
    tokenOrUid: string,
    fallbackMember?: Member,
    rssi?: number,
    authType?: 'BLE' | 'NFC' | 'QR'
  ) => {
    if (
      !shouldAcceptSmartTagTrigger({
        isSearching: isSearchingRef.current,
        hasDetectedMember: detectedMemberRef.current !== null,
        hasDuplicateCandidates: duplicateCandidatesCountRef.current > 0,
        isAuthConfirmed: authConfirmedRef.current,
      })
    ) {
      return;
    }
    // 교차 채널 충돌 방어: 스마트태그/QR/전화번호 조회 진입 시 진행 중이던 안면 스캔 즉시 중단
    if (faceAbortControllerRef.current) {
      faceAbortControllerRef.current.abort();
      faceAbortControllerRef.current = null;
    }
    if (faceTimerRef.current) {
      clearInterval(faceTimerRef.current);
      faceTimerRef.current = null;
    }
    stopWebcamStream();
    setFaceScanning(false);

    isSearchingRef.current = true;
    setIsSearching(true);
    setErrorMsg('');
    setDuplicateCandidates([]);
    try {
      const cleanToken = tokenOrUid.trim();
      const normalizedQuery = /^[0-9]{8}$/.test(cleanToken) ? `010${cleanToken}` : cleanToken;
      const isDirectKeypadPhone = /^[0-9]{8,11}$/.test(cleanToken) && !authType;
      const rawMember: Member | Member[] | MemberLookupEnvelope | null =
        !isDirectKeypadPhone && typeof api.authenticateSmartTag === 'function'
          ? await api.authenticateSmartTag(normalizedQuery, rssi, authType)
          : await api.getMember(normalizedQuery);
      if (!isMountedRef.current) return;
      const lookupObj = (!Array.isArray(rawMember) ? rawMember : null) as MemberLookupEnvelope | null;
      if (Array.isArray(rawMember) && rawMember.length > 1) {
        lastDetectedBleTokenRef.current = null;
        setDuplicateCandidates(rawMember);
      } else if (lookupObj?.candidates && Array.isArray(lookupObj.candidates) && lookupObj.candidates.length > 0) {
        lastDetectedBleTokenRef.current = null;
        setDuplicateCandidates(lookupObj.candidates);
      } else if (lookupObj?.duplicate || lookupObj?.error === 'DUPLICATE_PHONE') {
        lastDetectedBleTokenRef.current = null;
        setPhoneDigits('');
        setErrorMsg('동일한 번호를 사용하는 회원이 여러 명 있습니다. 프런트 데스크에 문의해 주세요.');
      } else if (rawMember) {
        const resolved = (Array.isArray(rawMember) ? rawMember[0] : rawMember) as Member;
        completeAuth(resolved, authType);
      } else if (fallbackMember) {
        completeAuth(fallbackMember, authType);
      } else {
        lastDetectedBleTokenRef.current = null;
        setErrorMsg('등록되지 않은 모바일 회원이거나 스마트 체크인 신호를 찾을 수 없습니다.');
      }
    } catch (err: unknown) {
      if (!isMountedRef.current) return;
      lastDetectedBleTokenRef.current = null;
      const lookupErr = err as {
        status?: number;
        inactive?: boolean;
        duplicate?: boolean;
        message?: string;
        candidates?: Member[];
        response?: { status?: number; data?: { detail?: string; candidates?: Member[] } };
      } | null;
      const status = lookupErr?.response?.status || lookupErr?.status;
      const detail = String(lookupErr?.response?.data?.detail || lookupErr?.message || '');
      const candidates = lookupErr?.candidates || lookupErr?.response?.data?.candidates;
      if (status === 403 || lookupErr?.inactive) {
        setErrorMsg(detail || '현재 휴면 또는 이용 제한(일시정지/탈퇴) 상태인 회원입니다. 프런트 데스크에 문의해 주세요.');
      } else if (Array.isArray(candidates) && candidates.length > 0) {
        setDuplicateCandidates(candidates);
        setErrorMsg('');
      } else if (status === 409 || lookupErr?.duplicate || detail.includes('DUPLICATE') || detail.includes('중복') || detail.includes('여러 명')) {
        setPhoneDigits('');
        lastAutoSubmittedPhoneRef.current = null;
        setErrorMsg(detail || '동일한 번호를 사용하는 회원이 여러 명 있습니다. 본인 계정을 선택해 주세요.');
      } else if (status === 400 || status === 401 || status === 422 || status === 429) {
        setErrorMsg(
          detail ||
            (status === 401
              ? '키오스크 기기 인증(X-Device-Key)이 유효하지 않습니다. 카운터에 문의해 주세요.'
              : '유효하지 않은 인증 정보입니다.')
        );
      } else if (fallbackMember) {
        completeAuth(fallbackMember, authType);
      } else {
        setErrorMsg('스마트 인증 처리 중 서버 통신 에러가 발생했습니다.');
      }
    } finally {
      isSearchingRef.current = false;
      if (isMountedRef.current) {
        setIsSearching(false);
      }
    }
  }, [completeAuth]);

  const isSmartTagEnabled = activeAuthModes.includes('SMART_TAG');
  const isQrScanEnabled = !disallowQrScan && activeAuthModes.includes('QR_SCAN');

  // 🛡️ E2E 테스트 및 외부 하드웨어 브릿지용 전역 헬퍼 및 이벤트 리스너 (BUG-M05)
  useEffect(() => {
    window.__LM_TRIGGER_SMART_AUTH__ = async (
      tokenOrUid: string,
      rssi?: number,
      authType?: 'BLE' | 'NFC' | 'QR'
    ) => {
      if (authType === 'QR' && !isQrScanEnabled) return;
      await handleSmartTagDetected(tokenOrUid, undefined, rssi, authType);
    };
    const handleCustomTagEvent = (e: Event) => {
      const detail = (e as CustomEvent<LmNfcTagEventDetail>).detail;
      const authType = detail?.auth_type;
      if (authType === 'QR') {
        if (!isQrScanEnabled) return;
      } else if (!isSmartTagEnabled) {
        return;
      }
      const target =
        detail?.member_no ||
        detail?.token_or_uid ||
        detail?.tag_uid ||
        detail?.query ||
        detail?.hp;
      const rssi = typeof detail?.rssi === 'number' ? detail.rssi : undefined;
      if (target) {
        handleSmartTagDetected(String(target), undefined, rssi, authType);
      }
    };
    window.addEventListener('lm-nfc-tag', handleCustomTagEvent);
    return () => {
      delete window.__LM_TRIGGER_SMART_AUTH__;
      window.removeEventListener('lm-nfc-tag', handleCustomTagEvent);
    };
  }, [handleSmartTagDetected, isSmartTagEnabled, isQrScanEnabled]);

  // 🛡️ 바코드/QR 하드웨어 스캐너 전역 자동 감지 (QR_SCAN 활성 및 목적 허용 시에만 동작, 모달/검색/라카/상품구매 중 차단)
  useHardwareScanner({
    onScan: (scanned) => {
      console.log(`[MemberAuth] Hardware QR/Barcode scanned (redacted, len=${scanned.length})`);
      handleSmartTagDetected(scanned, undefined, undefined, 'QR');
    },
    enabled:
      isQrScanEnabled &&
      !isSearching &&
      !isAuthConfirmed &&
      !detectedMember &&
      !faceMatchResult &&
      duplicateCandidates.length === 0,
  });

  // 📡 로컬 하드웨어 브릿지(:18080/api/v1/ble/poll) WinRT BLE 근접 태그 실시간 감지 폴링
  useEffect(() => {
    const canPollBle =
      !isDemoEnvironment() &&
      isSmartTagEnabled &&
      !isSearching &&
      !isAuthConfirmed &&
      !detectedMember &&
      !faceMatchResult &&
      duplicateCandidates.length === 0;
    if (!canPollBle) return;

    let cancelled = false;
    const pollBleBridge = async () => {
      try {
        const res = await fetch(
          `${api.getLocalBleBridgeUrl()}/api/v1/ble/poll?since_seq=${lastHandledBleSeqRef.current}`,
          {
            method: 'GET',
            signal: AbortSignal.timeout(800),
          }
        );
        if (!res.ok || cancelled) return;
        const data = await res.json();
        // 브릿지 데몬 재시작으로 seq가 낮아진 경우 기준 시퀀스 자동 리셋
        if (typeof data?.seq === 'number' && data.seq < lastHandledBleSeqRef.current) {
          lastHandledBleSeqRef.current = 0;
          _lastGlobalHandledBleSeq = 0;
        }
        if (
          shouldAcceptBlePollDetection({
            cancelled,
            detected: data?.detected,
            token: data?.token,
            seq: data?.seq,
            lastHandledSeq: lastHandledBleSeqRef.current,
            isSearching: isSearchingRef.current,
            hasDetectedMember: detectedMemberRef.current !== null,
            hasDuplicateCandidates: duplicateCandidatesCountRef.current > 0,
            isAuthConfirmed: authConfirmedRef.current,
          })
        ) {
          const detectedToken = String(data.token);
          lastHandledBleSeqRef.current = data.seq;
          _lastGlobalHandledBleSeq = data.seq;
          lastDetectedBleTokenRef.current = detectedToken;
          api.clearLocalBleCache({ token: detectedToken, cooldownSec: 3 });
          const rssiVal = typeof data.rssi === 'number' ? data.rssi : undefined;
          handleSmartTagDetected(detectedToken, undefined, rssiVal, 'BLE');
        }
      } catch {
        // 로컬 브릿지 미구동/타임아웃 시 조용히 무시
      }
    };

    void pollBleBridge();
    const timer = setInterval(pollBleBridge, 600);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    isSmartTagEnabled,
    isSearching,
    isAuthConfirmed,
    detectedMember,
    faceMatchResult,
    duplicateCandidates.length,
    handleSmartTagDetected,
  ]);

  // 🛡️ [방안 B: 010- 상시 고정 + 뒷 8자리 입력 & 습관적 010 입력 자동 흡수]
  const extractPhoneSuffix8 = (raw: string): string => {
    const digitsOnly = raw.replace(/[^0-9]/g, '');
    if (digitsOnly.startsWith('010')) {
      return digitsOnly.slice(3, 11);
    }
    return digitsOnly.slice(0, 8);
  };

  const effectiveSuffix8 = extractPhoneSuffix8(phoneDigits);
  const isPhoneReadyToSubmit = effectiveSuffix8.length === 8;

  // 키패드 터치 글로우 플래시 (언마운트·탭전환 시 타이머 정리)
  const triggerKeypadFlash = (keyId: string) => {
    setLastPressedKey(keyId);
    if (keyFlashTimerRef.current) clearTimeout(keyFlashTimerRef.current);
    keyFlashTimerRef.current = setTimeout(() => {
      setLastPressedKey(null);
      keyFlashTimerRef.current = null;
    }, 180);
  };

  // 전화번호 키패드 입력 제어 핸들러 (실제 8자리 미만 번호 수정 시에만 자동조회 시도 이력 초기화 -> 중복후보/9번째 오입력 무한 루프 차단)
  const handleKeypadDigit = (digit: string) => {
    if (isAuthConfirmed || isSearching) return;
    if (effectiveSuffix8.length >= 8) return;
    triggerKeypadFlash(digit);
    setKeypadPopTick((t) => t + 1);
    lastAutoSubmittedPhoneRef.current = null;
    setPhoneDigits((prev) => {
      const currSuffix = extractPhoneSuffix8(prev);
      if (currSuffix.length >= 8) return currSuffix;
      const next = currSuffix + digit;
      // 고객이 화면의 '010-' 고정 표시를 보지 못하고 습관적으로 '0','1','0'을 먼저 친 경우 자동 흡수
      if (next === '010') {
        return '';
      }
      return next;
    });
    setErrorMsg('');
  };

  const handleKeypadClear = () => {
    if (isAuthConfirmed || isSearching) return;
    triggerKeypadFlash('C');
    setKeypadPopTick((t) => t + 1);
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    lastAutoSubmittedPhoneRef.current = null;
    setPhoneDigits('');
    setErrorMsg('');
  };

  const handleKeypadBackspace = () => {
    if (isAuthConfirmed || isSearching) return;
    triggerKeypadFlash('DEL');
    setKeypadPopTick((t) => t + 1);
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    lastAutoSubmittedPhoneRef.current = null;
    setPhoneDigits((prev) => extractPhoneSuffix8(prev).slice(0, -1));
    setErrorMsg('');
  };

  const handleKeypadSubmit = async () => {
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    if (effectiveSuffix8.length < 8) {
      setErrorMsg('휴대폰 번호 뒷 8자리(010 제외)를 모두 입력해 주세요.');
      return;
    }
    lastAutoSubmittedPhoneRef.current = effectiveSuffix8;
    await handleSmartTagDetected(`010${effectiveSuffix8}`);
  };

  // ⚡ 전화번호 뒷 8자리 입력 완료 시 디바운스(기본 400ms) 후 자동 조회 (중복후보 닫기·거절·수동 클릭 경합 원천 차단)
  useEffect(() => {
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    const scheduled = schedulePhone8AutoSubmit({
      enabled: autoSubmitPhone8,
      delayMs: autoSubmitPhoneDelayMs,
      authMode,
      suffix8: effectiveSuffix8,
      isSearching,
      isAuthConfirmed: isAuthConfirmed || authConfirmedRef.current,
      hasDetectedMember: detectedMember !== null,
      duplicateCandidatesCount: duplicateCandidates.length,
      lastSubmittedRef: lastAutoSubmittedPhoneRef,
      canStillSubmit: () =>
        isMountedRef.current &&
        !authConfirmedRef.current &&
        !isSearchingRef.current &&
        detectedMemberRef.current === null &&
        duplicateCandidatesCountRef.current === 0,
      onSubmit: (fullPhone) => {
        autoSubmitTimerRef.current = null;
        void handleSmartTagDetected(fullPhone);
      },
    });
    autoSubmitTimerRef.current = scheduled.timerId;

    return () => {
      scheduled.cancel();
      autoSubmitTimerRef.current = null;
    };
  }, [
    autoSubmitPhone8,
    autoSubmitPhoneDelayMs,
    authMode,
    effectiveSuffix8,
    isSearching,
    isAuthConfirmed,
    detectedMember,
    duplicateCandidates.length,
    handleSmartTagDetected,
  ]);

  const formatHpDisplay = (raw: string) => {
    const suffix = extractPhoneSuffix8(raw);
    if (!suffix) {
      return '010-';
    }
    if (suffix.length <= 4) {
      return `010-${suffix}`;
    }
    return `010-${suffix.slice(0, 4)}-${suffix.slice(4, 8)}`;
  };

  // 안면 인식 트리거 (15초 대기 타이머 & 백엔드 안면 식별 API 동기 연동)
  const triggerFaceScan = useCallback(async () => {
    setFaceScanning(true);
    setFaceMatchResult(null);
    setErrorMsg('');
    setFaceCountdown(15);
    setWebcamHintMsg('');
    setLivenessFallbackSuggested(false);
    livenessStrikeRef.current = 0;

    if (faceScanTimeoutRef.current) clearTimeout(faceScanTimeoutRef.current);
    if (faceTimerRef.current) clearInterval(faceTimerRef.current);
    stopWebcamStream();
    if (faceAbortControllerRef.current) {
      faceAbortControllerRef.current.abort();
    }
    const newController = new AbortController();
    faceAbortControllerRef.current = newController;

    // 15초 카운트다운 타이머 구동
    faceTimerRef.current = setInterval(() => {
      setFaceCountdown(prev => {
        if (prev <= 1) {
          if (faceTimerRef.current) {
            clearInterval(faceTimerRef.current);
            faceTimerRef.current = null;
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    try {
      // 0) 매장 키오스크 안면 수단 실시간 확인 (30초 TTL 캐시, KioskApp 무수정 호환)
      const faceCap = await api.getKioskFaceCapabilities();
      if (newController.signal.aborted || !isMountedRef.current) {
        return;
      }

      // Why([H-02]): 순수 웹캠 정책 매장에서 getUserMedia 미지원 시 하이크비전 단말기로 폴스루하지 않는다.
      if (isKioskWebcamPolicy(faceCap)) {
        if (!isKioskWebcamBrowserSupported()) {
          if (faceTimerRef.current) {
            clearInterval(faceTimerRef.current);
            faceTimerRef.current = null;
          }
          setFaceScanning(false);
          setLivenessFallbackSuggested(true);
          setErrorMsg('현재 브라우저 환경에서는 USB 웹캠 카메라를 사용할 수 없습니다. 휴대폰 번호 또는 스마트 체크인으로 인증해 주세요.');
          return;
        }
        const sessionId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `kiosk-wc-${Date.now()}`;
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { width: { ideal: 640 }, height: { ideal: 480 } },
          });
        } catch {
          if (faceTimerRef.current) {
            clearInterval(faceTimerRef.current);
            faceTimerRef.current = null;
          }
          setFaceScanning(false);
          setLivenessFallbackSuggested(true);
          setErrorMsg('웹캠 카메라에 연결할 수 없습니다. 휴대폰 번호 또는 스마트 체크인으로 인증해 주세요.');
          return;
        }

        if (newController.signal.aborted || !isMountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        webcamStreamRef.current = stream;
        setKioskWebcamActive(true);
        // video 엘리먼트가 마운트된 뒤 스트림 바인딩
        setTimeout(() => {
          if (webcamVideoRef.current && webcamStreamRef.current === stream) {
            webcamVideoRef.current.srcObject = stream;
            void webcamVideoRef.current.play().catch((playErr) => {
              console.warn('[Kiosk MemberAuth] webcam video.play aborted/failed:', playErr);
            });
          }
        }, 0);

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        let frameInFlight = false;

        // 15초 하드 타임아웃
        faceScanTimeoutRef.current = setTimeout(() => {
          if (newController.signal.aborted || !isMountedRef.current) return;
          stopWebcamStream();
          setFaceScanning(false);
          setErrorMsg('시간 내에 안면을 인식하지 못했습니다. 다시 시도하거나 휴대폰 번호로 인증해 주세요.');
        }, 15000);

        webcamPollTimerRef.current = setInterval(async () => {
          if (frameInFlight || newController.signal.aborted || !isMountedRef.current) return;
          const vid = webcamVideoRef.current;
          if (!vid || !vid.videoWidth || !vid.videoHeight || !ctx) return;
          frameInFlight = true;
          let lookupAfterConfirm = false;
          try {
            canvas.width = Math.min(640, vid.videoWidth);
            canvas.height = Math.round((vid.videoHeight / vid.videoWidth) * canvas.width);
            ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
            const b64 = canvas.toDataURL('image/jpeg', 0.82).split(',')[1] || '';
            if (!b64) return;

            const res = await api.identifyWebcamFrame({
              imageBase64: b64,
              clientSessionId: sessionId,
              signal: newController.signal,
            });
            if (newController.signal.aborted || !isMountedRef.current) return;

            if (res.liveness_rejected) {
              livenessStrikeRef.current += 1;
              const fb = resolveKioskWebcamLivenessFallback(livenessStrikeRef.current);
              setWebcamHintMsg(fb.message);
              if (fb.shouldFallback) {
                if (faceScanTimeoutRef.current) clearTimeout(faceScanTimeoutRef.current);
                if (faceTimerRef.current) {
                  clearInterval(faceTimerRef.current);
                  faceTimerRef.current = null;
                }
                stopWebcamStream();
                setFaceScanning(false);
                setLivenessFallbackSuggested(true);
                setErrorMsg(fb.message);
              }
              return;
            }

            if (res.vote_confirmed && res.member_no) {
              if (faceScanTimeoutRef.current) clearTimeout(faceScanTimeoutRef.current);
              if (faceTimerRef.current) {
                clearInterval(faceTimerRef.current);
                faceTimerRef.current = null;
              }
              stopWebcamStream();
              lookupAfterConfirm = true;
              const member = await api.getMember(res.member_no);
              const canApply = shouldAcceptFaceScanResolution({
                aborted: newController.signal.aborted,
                isCurrentController: faceAbortControllerRef.current === newController,
                isMounted: isMountedRef.current,
                hasDetectedMember: detectedMemberRef.current !== null,
                hasDuplicateCandidates: duplicateCandidatesCountRef.current > 0,
                isAuthConfirmed: authConfirmedRef.current,
              });
              if (!canApply) return;
              if (member) {
                setFaceMatchResult(null);
                setFaceScanning(false);
                completeAuth(member, 'FACE');
              } else {
                setFaceScanning(false);
                setErrorMsg('등록된 회원 정보를 찾을 수 없습니다. 휴대폰 번호로 인증해 주세요.');
              }
            } else if (res.matched) {
              livenessStrikeRef.current = 0;
              setWebcamHintMsg('얼굴 확인 중입니다. 잠시만 정면을 유지해 주세요...');
            } else if (res.detected) {
              livenessStrikeRef.current = 0;
              setWebcamHintMsg(res.message || '정면을 바라봐 주세요.');
            }
          } catch (wcErr: unknown) {
            if (newController.signal.aborted || !isMountedRef.current) return;
            const errStatus = (wcErr as { status?: number })?.status;
            if (errStatus === 403 || errStatus === 409) {
              if (faceScanTimeoutRef.current) clearTimeout(faceScanTimeoutRef.current);
              if (faceTimerRef.current) {
                clearInterval(faceTimerRef.current);
                faceTimerRef.current = null;
              }
              stopWebcamStream();
              setFaceScanning(false);
              const action = resolveFaceScanErrorAction(wcErr);
              if (action.duplicateCandidates && action.duplicateCandidates.length > 0) {
                setDuplicateCandidates(action.duplicateCandidates);
              }
              setErrorMsg(action.errorMsg);
            } else if (errStatus === 400 || (typeof errStatus === 'number' && errStatus >= 500) || lookupAfterConfirm) {
              if (faceScanTimeoutRef.current) clearTimeout(faceScanTimeoutRef.current);
              if (faceTimerRef.current) {
                clearInterval(faceTimerRef.current);
                faceTimerRef.current = null;
              }
              stopWebcamStream();
              setFaceScanning(false);
              setLivenessFallbackSuggested(true);
              const detail = (wcErr as { detail?: string; message?: string })?.detail || (wcErr as { message?: string })?.message;
              setErrorMsg(
                detail ||
                  (lookupAfterConfirm
                    ? '회원 정보 조회 중 통신 오류가 발생했습니다. 휴대폰 번호로 인증해 주세요.'
                    : '로컬 AI 안면인식 서버와 통신할 수 없습니다. 휴대폰 번호로 인증해 주세요.')
              );
            }
          } finally {
            frameInFlight = false;
          }
        }, 320);
        return;
      }

      const member = await api.scanFace(undefined, newController.signal);

      const canApply = shouldAcceptFaceScanResolution({
        aborted: newController.signal.aborted,
        isCurrentController: faceAbortControllerRef.current === newController,
        isMounted: isMountedRef.current,
        hasDetectedMember: detectedMemberRef.current !== null,
        hasDuplicateCandidates: duplicateCandidatesCountRef.current > 0,
        isAuthConfirmed: authConfirmedRef.current,
      });

      if (!canApply) {
        return;
      }

      if (faceTimerRef.current) {
        clearInterval(faceTimerRef.current);
        faceTimerRef.current = null;
      }

      if (member) {
        // 🛡️ BUG-M06 & 즉시 반응 최적화(0ms): 단일 completeAuth로 즉시 처리 (requireConfirmModal 정책 준수 — 일반 타석배정은 Lookback도 직행, 민감 퍼널은 2차 팝업 유지)
        setFaceMatchResult(null);
        setFaceScanning(false);
        completeAuth(member, 'FACE');
      } else {
        setErrorMsg('등록된 안면 정보가 없습니다. 다른 인증 수단(전화번호·스마트태그 등)을 이용해 주세요.');
        setFaceScanning(false);
      }
    } catch (err: unknown) {
      const canApplyErr = shouldAcceptFaceScanResolution({
        aborted: newController.signal.aborted,
        isCurrentController: faceAbortControllerRef.current === newController,
        isMounted: isMountedRef.current,
        hasDetectedMember: detectedMemberRef.current !== null,
        hasDuplicateCandidates: duplicateCandidatesCountRef.current > 0,
        isAuthConfirmed: authConfirmedRef.current,
      });
      if (!canApplyErr) {
        return;
      }
      if (faceTimerRef.current) {
        clearInterval(faceTimerRef.current);
        faceTimerRef.current = null;
      }
      setFaceScanning(false);
      const action = resolveFaceScanErrorAction(err);
      if (action.duplicateCandidates && action.duplicateCandidates.length > 0) {
        setDuplicateCandidates(action.duplicateCandidates);
      }
      setErrorMsg(action.errorMsg);
      if (action.hardwareTimeout && onAuthErrorRef.current) {
        onAuthErrorRef.current(action.hardwareTimeout.code, action.hardwareTimeout.message);
      }
    }
  }, [completeAuth]);

  // 🛡️ 컴포넌트 언마운트 시 또는 authMode 전환 시 타이머 전면 클린업
  useEffect(() => {
    if (faceScanTimeoutRef.current) clearTimeout(faceScanTimeoutRef.current);
    if (faceTimerRef.current) clearInterval(faceTimerRef.current);
    if (authTimeoutRef.current) clearTimeout(authTimeoutRef.current);
    if (keyFlashTimerRef.current) {
      clearTimeout(keyFlashTimerRef.current);
      keyFlashTimerRef.current = null;
    }
    setLastPressedKey(null);

    if (authMode === 'FACE') {
      triggerFaceScan();
    } else {
      if (faceAbortControllerRef.current) {
        faceAbortControllerRef.current.abort();
        faceAbortControllerRef.current = null;
      }
      stopWebcamStream();
      setFaceScanning(false);
      setFaceMatchResult(null);
    }

    return () => {
      if (faceScanTimeoutRef.current) clearTimeout(faceScanTimeoutRef.current);
      stopWebcamStream();
      if (faceTimerRef.current) clearInterval(faceTimerRef.current);
      if (authTimeoutRef.current) clearTimeout(authTimeoutRef.current);
      if (keyFlashTimerRef.current) {
        clearTimeout(keyFlashTimerRef.current);
        keyFlashTimerRef.current = null;
      }
      if (faceAbortControllerRef.current) {
        faceAbortControllerRef.current.abort();
        faceAbortControllerRef.current = null;
      }
    };
  }, [authMode, triggerFaceScan]);

  // 📡 SMART_TAG 탭 이탈 시 잔여 리소스 안전 정리 (NFC/BLE 이벤트는 전역 lm-nfc-tag 및 하드웨어 스캐너로 수신)
  useEffect(() => {
    if (authMode !== 'SMART_TAG') {
      nfcBleWsRef.current?.close();
      nfcBleWsRef.current = null;
    }
    return () => {
      nfcBleWsRef.current?.close();
      nfcBleWsRef.current = null;
    };
  }, [authMode]);

  const resolvedTargetBay =
    selectedBay ??
    (bays && selectedBayNo !== undefined && selectedBayNo !== null
      ? bays.find((b) => Number(b.bay_no) === Number(selectedBayNo)) ?? null
      : null) ??
    (bays && selectedBayNos && selectedBayNos.length > 0
      ? bays.find((b) => Number(b.bay_no) === Number(selectedBayNos[0])) ?? null
      : null);

  const authAllocationPreview = TimeMaster.buildBayAllocationPreview({
    bay: resolvedTargetBay,
    bays,
    bayNoFallback: selectedBayNo,
    bayNos: selectedBayNos,
    durationMin: null,
    prepareMin,
    storeCloseTime,
    storeOpenTime,
    isStore24h,
    storeBreakTimes,
    now,
  });

  const handleSwitchToDailyClick = () => {
    if (!onSwitchToDaily || authConfirmedRef.current || isAuthConfirmed) return;
    authConfirmedRef.current = true;
    setIsAuthConfirmed(true);
    if (autoSubmitTimerRef.current) {
      clearTimeout(autoSubmitTimerRef.current);
      autoSubmitTimerRef.current = null;
    }
    if (faceAbortControllerRef.current) {
      faceAbortControllerRef.current.abort();
      faceAbortControllerRef.current = null;
    }
    stopWebcamStream();
    const clearOpts = resolveBleClearOptionsForDismiss(lastDetectedBleTokenRef, 10);
    if (clearOpts) {
      api.clearLocalBleCache(clearOpts);
    }
    onSwitchToDaily();
  };

  const orderedActiveModes = (['SMART_TAG', 'PHONE_KEYPAD', 'QR_SCAN', 'FACE'] as const).filter((m) =>
    activeAuthModes.includes(m)
  );
  const activeTabIndex = Math.max(0, orderedActiveModes.indexOf(authMode));
  const is4Tabs = orderedActiveModes.length >= 4;

  return (
    <div
      style={{
        width: '100%',
        flex: isSubModal ? undefined : 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: isSubModal ? 'flex-start' : 'flex-start',
        paddingTop: isSubModal
          ? '20px'
          : (authAllocationPreview.hasTargetBay ? (onSwitchToDaily ? '84px' : '96px') : '160px'),
        paddingBottom: 0,
        boxSizing: 'border-box',
      }}
    >
    <div 
      className="premium-glass-card" 
      data-testid="member-auth-modal-card"
      style={{
        width: isSubModal ? '880px' : '1000px',
        maxWidth: 'calc(100% - 32px)',
        height: isSubModal ? 'auto' : undefined,
        minHeight: isSubModal ? 'auto' : (authAllocationPreview.hasTargetBay ? '1260px' : '1040px'),
        boxSizing: 'border-box',
        margin: '0 auto',
        padding: isSubModal ? '34px 36px' : '38px 44px',
        background:
          'radial-gradient(ellipse 85% 28% at 50% 0%, rgba(20, 59, 46, 0.06) 0%, rgba(255, 255, 255, 0) 68%), #FFFFFF',
        borderRadius: '36px',
        border: '1px solid var(--kiosk-border, #DDD8CA)',
        boxShadow: '0 28px 80px rgba(15, 36, 29, 0.24), 0 4px 18px rgba(15, 36, 29, 0.06)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: '18px',
      }}
    >
      {/* 상단 타이틀 바 (Concept A 매트 포레스트 원형 아이콘 배지 + 36px 타이틀 + 우측 돌아가기 캡슐) */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <div
              style={{
                width: '56px',
                height: '56px',
                borderRadius: '50%',
                background: 'var(--kiosk-primary, #143B2E)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 8px 20px rgba(15, 36, 29, 0.20)',
              }}
            >
              <User size={28} strokeWidth={2.5} style={{ color: 'var(--kiosk-surface-soft, #FAF8F2)' }} />
            </div>
            <div
              style={{
                position: 'absolute',
                top: 2,
                right: 2,
                width: '14px',
                height: '14px',
                borderRadius: '50%',
                background: 'var(--kiosk-accent-hi, #DFC086)',
                border: '2px solid #FFFFFF',
              }}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
              <h2 style={{ fontSize: isSubModal ? '30px' : '36px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.8px', lineHeight: 1.15 }}>
                회원 본인 인증
              </h2>
            </div>
            <span style={{ fontSize: '16px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', letterSpacing: '-0.2px' }}>
              {isDemoMode
                ? '카메라 정면을 응시하시면 AI 안면인식으로 1초 만에 자동 인증됩니다'
                : `원하시는 인증 수단을 선택해 주세요 (${activeAuthModes.map((m) => AUTH_MODE_SHORT_LABELS[m]).join(' · ')})`}
            </span>
          </div>
        </div>
        <button 
          onClick={onCancel}
          disabled={isAuthConfirmed}
          className="kiosk-signup-tactile"
          style={{
            height: '52px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            color: 'var(--kiosk-primary, #143B2E)',
            padding: '0 24px',
            borderRadius: '999px',
            cursor: 'pointer',
            fontSize: '18px',
            fontWeight: 800,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            flexShrink: 0,
            boxShadow: '0 2px 6px rgba(15, 36, 29, 0.05)',
          }}
        >
          <X size={20} strokeWidth={2.6} />
          돌아가기
        </button>
      </div>

      {/* 🎫 [타석 배정 컨텍스트 티켓 바] — 회원인증 단계에서 몇 번 타석·즉시/대기·시작 예정 시각을 초대형으로 상시 표출 (탭 전환 0.00px 고정) */}
      {authAllocationPreview.hasTargetBay && (
        <div
          data-testid="member-auth-allocation-banner"
          style={{
            borderRadius: '26px',
            padding: '20px 28px',
            background: authAllocationPreview.isWaitlist ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-mint-wash, #F0F7F3)',
            border: authAllocationPreview.isWaitlist ? '2px solid #C97D32' : '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '20px',
            boxShadow: '0 8px 24px rgba(15, 36, 29, 0.05)',
            boxSizing: 'border-box',
          }}
        >
          {/* 좌측: 즉시배정 vs 대기예약 시맨틱 캡슐 + 타석번호 대형 표기 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px', minWidth: 0, flex: 1 }}>
            <span
              style={{
                padding: '9px 18px',
                borderRadius: '999px',
                background: authAllocationPreview.isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)',
                color: 'var(--kiosk-surface-soft, #FAF8F2)',
                fontSize: '20px',
                fontWeight: 900,
                letterSpacing: '-0.3px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {authAllocationPreview.isWaitlist
                ? `대기 예약 · 약 ${authAllocationPreview.waitMinutes}분 대기`
                : '즉시 배정'}
            </span>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
              <span
                style={{
                  fontSize: '38px',
                  fontWeight: 900,
                  color: 'var(--kiosk-ink, #0F241D)',
                  letterSpacing: '-1px',
                  lineHeight: 1.05,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {authAllocationPreview.bayWithFloorLabel}
              </span>
              {authAllocationPreview.modeSubText && (
                <span
                  style={{
                    fontSize: '16px',
                    fontWeight: 700,
                    color: authAllocationPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-ink-body, #4D5A54)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {authAllocationPreview.modeSubText}
                </span>
              )}
            </div>
          </div>

          {/* 우측: 시작 시각 & 제약 사항 */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', textAlign: 'right', gap: '4px', flexShrink: 0 }}>
            <KioskTimeDisplay
              value={authAllocationPreview.startHhmm}
              lang="KO"
              suffix={authAllocationPreview.isWaitlist ? ' 대기 시작' : ' 즉시 시작'}
              digitFontSize={26}
              badgeFontSize={14}
              color={authAllocationPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)'}
              gap={5}
            />
            {resolvedTargetBay && typeof resolvedTargetBay.max_assignable_min === 'number' && Number.isFinite(resolvedTargetBay.max_assignable_min) && resolvedTargetBay.max_assignable_min >= 0 && (
              <span style={{ fontSize: '17px', fontWeight: 700, color: 'var(--kiosk-amber-ink, #9A5412)', whiteSpace: 'nowrap' }}>
                {resolvedTargetBay.max_assignable_min > 0
                  ? `다음 예약(${TimeMaster.formatDisplayTime(resolvedTargetBay.next_limit_res_start_time, 'KO', '예정')}) 전 최대 ${resolvedTargetBay.max_assignable_min}분`
                  : `다음 예약(${TimeMaster.formatDisplayTime(resolvedTargetBay.next_limit_res_start_time, 'KO', '예정')}) 임박 · 이용 불가`}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 💳 [비회원 일일권 즉시 전환 배너] 회원권 배정 인증 화면으로 진입한 경우에도 선점 락을 유지한 채 일일권 결제로 1-Tap 전환 */}
      {authAllocationPreview.hasTargetBay && onSwitchToDaily && (
        <button
          type="button"
          data-testid="member-auth-switch-daily-btn"
          disabled={isAuthConfirmed}
          onClick={handleSwitchToDailyClick}
          className="decision-tactile-btn decision-btn-blue kiosk-action-tactile-btn"
          style={{
            width: '100%',
            height: '76px',
            borderRadius: '22px',
            padding: '0 28px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            cursor: isAuthConfirmed ? 'not-allowed' : 'pointer',
            boxSizing: 'border-box',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '12px', position: 'relative', zIndex: 2 }}>
            <CreditCard size={26} strokeWidth={2.6} />
            <span style={{ fontSize: '23px', fontWeight: 900, letterSpacing: '-0.5px' }}>
              {authAllocationPreview.isWaitlist
                ? '비회원 · 일일권 대기 결제'
                : '비회원 · 일일권 바로 결제'}
            </span>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', position: 'relative', zIndex: 2, fontSize: '18px', fontWeight: 800, opacity: 0.94 }}>
            <span>회원 인증 없이 카드 결제</span>
            <ArrowRight size={22} strokeWidth={3} className="decision-btn-arrow" />
          </span>
        </button>
      )}

      {/* 인증 모드 전환 탭 (1~4종 동적 슬라이딩 필 · gap:0 0.00px 정밀 정렬 · 단일 수단 동일 높이 유지) */}
      {orderedActiveModes.length <= 1 ? (
        <div
          data-testid="member-auth-single-mode-strip"
          style={{
            height: isSubModal ? '78px' : '88px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            padding: '0 24px',
            borderRadius: '22px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '12px',
            boxSizing: 'border-box',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '10px',
              padding: '10px 22px',
              borderRadius: '999px',
              background: 'var(--kiosk-primary, #143B2E)',
              color: 'var(--kiosk-surface-soft, #FAF8F2)',
              fontSize: isSubModal ? '19px' : '21px',
              fontWeight: 850,
              letterSpacing: '-0.3px',
              boxShadow: '0 6px 16px rgba(15, 36, 29, 0.18)',
            }}
          >
            {authMode === 'SMART_TAG' && <Smartphone size={22} strokeWidth={2.5} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />}
            {authMode === 'PHONE_KEYPAD' && <Hash size={22} strokeWidth={2.5} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />}
            {authMode === 'QR_SCAN' && <QrCode size={22} strokeWidth={2.5} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />}
            {authMode === 'FACE' && <Camera size={22} strokeWidth={2.5} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />}
            <span>
              {authMode === 'SMART_TAG'
                ? '앱 스마트 체크인'
                : authMode === 'PHONE_KEYPAD'
                  ? '전화번호 입력'
                  : authMode === 'QR_SCAN'
                    ? '출입 QR 스캔'
                    : '안면 인식'}
            </span>
          </span>
        </div>
      ) : (
        <div
          data-testid="member-auth-tab-bar"
          style={{
            background: 'var(--kiosk-recessed, #E7E3D9)',
            padding: '8px',
            borderRadius: '22px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            isolation: 'isolate',
            boxSizing: 'border-box',
          }}
        >
          <div
            style={{
              position: 'relative',
              display: 'grid',
              gridTemplateColumns: `repeat(${orderedActiveModes.length}, 1fr)`,
              gap: 0,
            }}
          >
            {/* 0.00px 정밀 슬라이딩 매트 헤리티지 포레스트 필 */}
            <div
              aria-hidden="true"
              className="auth-tab-slider"
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: 0,
                width: `calc(100% / ${orderedActiveModes.length})`,
                transform: `translateX(${activeTabIndex * 100}%)`,
                borderRadius: '16px',
                background: 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
                boxShadow: '0 8px 20px rgba(15, 36, 29, 0.24)',
                pointerEvents: 'none',
                zIndex: 1,
              }}
            />

            {orderedActiveModes.map((mode) => {
              const isSelected = authMode === mode;
              const iconSize = is4Tabs ? (isSubModal ? 18 : 20) : (isSubModal ? 22 : 25);
              const tabLabel =
                mode === 'SMART_TAG'
                  ? '앱 스마트 체크인'
                  : mode === 'PHONE_KEYPAD'
                    ? '전화번호 입력'
                    : mode === 'QR_SCAN'
                      ? '출입 QR 스캔'
                      : '안면 인식';
              const TabIcon =
                mode === 'SMART_TAG'
                  ? Smartphone
                  : mode === 'PHONE_KEYPAD'
                    ? Hash
                    : mode === 'QR_SCAN'
                      ? QrCode
                      : Camera;
              return (
                <button
                  key={mode}
                  type="button"
                  className="kiosk-signup-tactile"
                  onClick={() => { setAuthMode(mode); setErrorMsg(''); }}
                  style={{
                    position: 'relative',
                    zIndex: 2,
                    height: isSubModal ? '62px' : '72px',
                    padding: is4Tabs ? '0 8px' : '0 14px',
                    fontSize: is4Tabs ? (isSubModal ? '16px' : '19px') : (isSubModal ? '19px' : '22px'),
                    fontWeight: isSelected ? 900 : 800,
                    borderRadius: '16px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: is4Tabs ? '6px' : '10px',
                    border: 'none',
                    cursor: 'pointer',
                    transition: 'color 0.2s ease',
                    color: isSelected ? 'var(--kiosk-surface-soft, #FAF8F2)' : 'var(--kiosk-ink-body, #4D5A54)',
                    background: 'transparent',
                    letterSpacing: '-0.4px',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                  }}
                >
                  <TabIcon
                    size={iconSize}
                    strokeWidth={2.5}
                    style={{ color: isSelected ? 'var(--kiosk-accent-hi, #DFC086)' : 'var(--kiosk-ink-sub, #5A6862)', flexShrink: 0 }}
                  />
                  <span>{tabLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 탭 콘텐츠 영역 (750px 고정 워크스페이스로 탭 전환 시 높낮이 요동 원천 차단) */}
      <div style={{ 
        display: 'flex', 
        flexDirection: 'column', 
        alignItems: 'center', 
        width: '100%',
        height: isSubModal ? 'auto' : '750px',
        minHeight: isSubModal ? 'auto' : '750px',
        position: 'relative',
      }}>
        {/* 에러 메세지 (20px 고시인성 경고 배너, 레이아웃 시프트 방지용 절대 배치 오버레이) */}
        {errorMsg && (
          <div 
            className="neon-border-red"
            style={{ 
              position: 'absolute',
              top: '-24px',
              left: '20px',
              right: '20px',
              zIndex: 30,
              background: '#fef2f2', 
              border: '2px solid #ef4444',
              padding: '14px 22px', 
              borderRadius: '18px', 
              textAlign: 'center',
              color: '#b91c1c',
              fontSize: '20px',
              fontWeight: 800,
              letterSpacing: '-0.3px',
              lineHeight: 1.4,
              wordBreak: 'keep-all',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              boxShadow: '0 12px 28px rgba(180, 35, 24, 0.20)',
            }}
          >
            <AlertTriangle size={24} strokeWidth={2.4} style={{ flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* 0. 안면 인식 가상 카메라 패널 (카드 가로폭 100% 일체형 웰 + 스페이스 블랙 뷰포트) */}
        {authMode === 'FACE' && (
        <div
          style={{
            width: '100%',
            height: isSubModal ? 'auto' : '750px',
            minHeight: isSubModal ? 'auto' : '750px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            borderRadius: '28px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            padding: '28px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            alignItems: 'center',
            boxSizing: 'border-box',
          }}
        >
          {/* 스캐너 메인 뷰 (옵시디언 다크 스튜디오 뷰파인더 + 보태니컬 에메랄드 스캔 빔) */}
          <div 
            className="premium-glass-card"
            style={{
              width: '100%',
              height: isSubModal ? '380px' : '560px',
              background: 'radial-gradient(circle at 50% 45%, #161E1A 0%, #0A0B0D 100%)',
              borderRadius: '24px',
              border: `2px solid ${faceMatchResult ? '#22C58B' : 'rgba(179, 142, 82, 0.35)'}`,
              position: 'relative',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: faceMatchResult 
                ? '0 0 40px rgba(16, 185, 129, 0.25), inset 0 0 80px rgba(16, 185, 129, 0.12)' 
                : '0 16px 40px rgba(15, 23, 42, 0.25)',
              transition: 'all 0.3s cubic-bezier(0.2, 0.8, 0.2, 1)'
            }}
          >
            {/* USB 웹캠 AI 실시간 프리뷰 레이어 (키오스크 WEBCAM 모드 전용) */}
            {kioskWebcamActive && (
              <video
                ref={webcamVideoRef}
                autoPlay
                playsInline
                muted
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  transform: 'scaleX(-1)',
                  opacity: 0.9,
                  zIndex: 1,
                }}
              />
            )}

            {/* 상단 우측 실시간 스캔 상태 & 카운트다운 칩 */}
            <div
              style={{
                position: 'absolute',
                top: '22px',
                right: '24px',
                zIndex: 4,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '7px 14px',
                borderRadius: '999px',
                background: faceScanning && !faceMatchResult ? 'rgba(16, 185, 129, 0.16)' : 'rgba(255, 255, 255, 0.08)',
                border: faceScanning && !faceMatchResult ? '1px solid rgba(52, 211, 153, 0.45)' : '1px solid rgba(255, 255, 255, 0.14)',
                color: faceScanning && !faceMatchResult ? '#6ee7b7' : '#cbd5e1',
                fontSize: '15px',
                fontWeight: 800,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  background: faceScanning && !faceMatchResult ? '#34d399' : '#94a3b8',
                  boxShadow: faceScanning && !faceMatchResult ? '0 0 10px #34d399' : 'none',
                }}
              />
              <span>
                {faceScanning && !faceMatchResult ? `스캔 중 · ${faceCountdown}초` : '대기 중'}
              </span>
            </div>

            {/* 4개의 코너 가이드 마커 (에메랄드 호흡 브래킷) */}
            {[
              { top: '28px', left: '28px', borderTop: '4px solid', borderLeft: '4px solid' },
              { top: '28px', right: '28px', borderTop: '4px solid', borderRight: '4px solid' },
              { bottom: '28px', left: '28px', borderBottom: '4px solid', borderLeft: '4px solid' },
              { bottom: '28px', right: '28px', borderBottom: '4px solid', borderRight: '4px solid' }
            ].map((pos, idx) => (
              <div 
                key={idx}
                className={faceScanning && !faceMatchResult ? 'auth-face-bracket-active' : undefined}
                style={{
                  position: 'absolute',
                  width: '52px',
                  height: '52px',
                  borderColor: '#34d399',
                  borderRadius: '12px',
                  opacity: faceScanning && !faceMatchResult ? 0.92 : 0.45,
                  transition: 'all 0.3s ease',
                  ...pos
                }}
              />
            ))}

            {/* 정중앙 스캔 가이드 & 카메라 아이콘 */}
            <div 
              style={{
                width: isSubModal ? '190px' : '230px',
                height: isSubModal ? '190px' : '230px',
                border: `2px dashed ${faceMatchResult ? 'transparent' : 'rgba(52, 211, 153, 0.55)'}`,
                borderRadius: '50%',
                position: 'relative',
                overflow: 'hidden',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'rgba(16, 185, 129, 0.07)',
                boxShadow: faceScanning && !faceMatchResult ? '0 0 28px rgba(16, 185, 129, 0.18)' : 'none',
                transition: 'all 0.3s ease',
                zIndex: 2,
              }}
            >
              <Camera 
                size={80} 
                style={{ 
                  color: faceMatchResult ? '#10b981' : (faceScanning ? '#34d399' : '#94a3b8'),
                  transition: 'all 0.3s ease',
                  opacity: faceMatchResult ? 0 : 1
                }} 
              />
              
              {/* GPU 가속 에메랄드 스캔 빔 */}
              {faceScanning && !faceMatchResult && (
                <div className="auth-face-scan-beam" aria-hidden="true" />
              )}
            </div>
            
            <p style={{ 
              fontSize: isSubModal ? '22px' : '28px', 
              color: faceMatchResult ? '#34d399' : '#f8fafc', 
              fontWeight: 800,
              letterSpacing: '-0.3px',
              zIndex: 2,
              margin: '26px 0 0 0'
            }}>
              {faceScanning && !faceMatchResult
                ? (webcamHintMsg || `${kioskWebcamActive ? '카메라' : '단말기'} 정면을 응시해 주세요 (${faceCountdown}초)`)
                : '정면을 응시해 주세요'}
            </p>
            {livenessFallbackSuggested && !faceScanning && (
              <button
                type="button"
                onClick={() => {
                  setLivenessFallbackSuggested(false);
                  setErrorMsg('');
                  setAuthMode('PHONE_KEYPAD');
                }}
                style={{
                  marginTop: '18px',
                  padding: '14px 26px',
                  borderRadius: '14px',
                  background: '#10b981',
                  color: '#ffffff',
                  fontSize: '20px',
                  fontWeight: 800,
                  border: 'none',
                  cursor: 'pointer',
                  zIndex: 5,
                }}
              >
                휴대폰 번호로 인증하기
              </button>
            )}

            {/* 매칭 결과 축하 레이어 (방어적 분기 · 0ms BUG-M06 즉시 완료 원칙 불변) */}
            {faceMatchResult && (
              <div 
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  background: 'radial-gradient(circle, rgba(16, 185, 129, 0.2) 0%, rgba(4, 5, 7, 0.96) 85%)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexDirection: 'column',
                  gap: '16px',
                  zIndex: 10,
                  animation: 'scaleIn 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)'
                }}
              >
                <div style={{
                  width: '110px',
                  height: '110px',
                  background: '#10b981',
                  borderRadius: '50%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: '0 0 40px rgba(16, 185, 129, 0.5)'
                }}>
                  <Check size={56} strokeWidth={3} color="#ffffff" />
                </div>
                <h3 style={{ fontSize: '34px', fontWeight: 900, color: '#ffffff', margin: '4px 0 0 0' }}>
                  안면 매칭 성공!
                </h3>
                <p style={{ fontSize: '24px', color: '#34d399', fontWeight: 800, margin: 0 }}>
                  {faceMatchResult.masked_name || buildMaskedName(faceMatchResult.member_name)} 회원
                </p>
                <p style={{ fontSize: '18px', color: '#cbd5e1', fontWeight: 600, margin: 0 }}>
                  {requireConfirmModal
                    ? '본인 확인 창으로 이동합니다...'
                    : '인증 완료! 다음 화면으로 이동합니다...'}
                </p>
              </div>
            )}
          </div>

          {/* 재시도 버튼 (스페이스 블랙 솔리드 버튼) */}
          {!faceScanning && !faceMatchResult && (
            <button
              type="button"
              onClick={triggerFaceScan}
              className="kiosk-btn kiosk-btn-primary kiosk-signup-tactile"
              style={{
                width: '100%',
                height: '76px',
                borderRadius: '20px',
                fontSize: '24px',
                fontWeight: 800,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '12px',
                background: 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
                color: 'var(--kiosk-surface-soft, #FAF8F2)',
                border: 'none',
                boxShadow: '0 10px 24px rgba(15, 36, 29, 0.24)',
                cursor: 'pointer',
                letterSpacing: '-0.4px'
              }}
            >
              <Camera size={28} strokeWidth={2.5} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />
              다시 안면인식 시도
            </button>
          )}
        </div>
      )}

      {/* 1. 스마트폰 NFC / BLE 비접촉 태그 패널 (Concept A 매트 포레스트 & 웜 스톤 벤토) */}
      {authMode === 'SMART_TAG' && (
        <div 
          style={{
            width: '100%',
            height: isSubModal ? 'auto' : '750px',
            minHeight: isSubModal ? 'auto' : '750px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            borderRadius: '28px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            position: 'relative',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '32px',
            padding: '38px 34px',
            boxSizing: 'border-box',
          }}
        >
          {/* 매트 포레스트 원형 배지 (140x140px) + 2중 무선 BLE 파동 링 */}
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '140px', height: '140px' }}>
            <span className="auth-ble-wave-ring" aria-hidden="true" />
            <span className="auth-ble-wave-ring auth-ble-wave-ring-delayed" aria-hidden="true" />
            <div 
              style={{
                position: 'relative',
                zIndex: 2,
                width: '140px',
                height: '140px',
                borderRadius: '50%',
                background: 'linear-gradient(145deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
                border: '4px solid rgba(223, 192, 134, 0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 16px 36px rgba(15, 36, 29, 0.28)',
              }}
            >
              <Smartphone size={64} strokeWidth={2.3} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />
            </div>
          </div>

          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '24px', width: '100%' }}>
            <h3 style={{ fontSize: isSubModal ? '26px' : '32px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.6px', margin: 0, lineHeight: 1.3, wordBreak: 'keep-all' }}>
              골포스 앱에서 <span style={{ color: 'var(--kiosk-primary, #143B2E)' }}>[스마트 체크인]</span>을 눌러주세요
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', width: '100%' }}>
              <div style={{ background: '#FFFFFF', padding: '26px 28px', minHeight: '170px', borderRadius: '22px', border: '1px solid var(--kiosk-border, #DDD8CA)', textAlign: 'left', boxShadow: '0 6px 18px rgba(15, 36, 29, 0.04)', display: 'flex', flexDirection: 'column', gap: '10px', justifyContent: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ background: '#26302C', color: 'var(--kiosk-surface-soft, #FAF8F2)', fontSize: '14px', fontWeight: 800, padding: '5px 12px', borderRadius: '999px' }}>STEP 1</span>
                  <span style={{ fontSize: '21px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>골포스 앱 실행</span>
                </div>
                <div style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, lineHeight: 1.5, wordBreak: 'keep-all' }}>
                  스마트폰에서 <b style={{ color: 'var(--kiosk-ink, #0F241D)' }}>골포스(GOLFOS) 앱</b>을 실행해 주세요.
                </div>
              </div>
              <div style={{ background: '#FFFFFF', padding: '26px 28px', minHeight: '170px', borderRadius: '22px', border: '2px solid var(--kiosk-sage-border-soft, #9CCAB3)', textAlign: 'left', boxShadow: '0 6px 18px rgba(20, 59, 46, 0.06)', display: 'flex', flexDirection: 'column', gap: '10px', justifyContent: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ background: 'var(--kiosk-primary, #143B2E)', color: 'var(--kiosk-surface-soft, #FAF8F2)', fontSize: '14px', fontWeight: 800, padding: '5px 12px', borderRadius: '999px' }}>STEP 2</span>
                  <span style={{ fontSize: '21px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>[스마트 체크인] 터치</span>
                </div>
                <div style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, lineHeight: 1.5, wordBreak: 'keep-all' }}>
                  홈 화면의 <b style={{ color: 'var(--kiosk-primary, #143B2E)' }}>[스마트 체크인]</b> 버튼을 누르면 즉시 자동 인증됩니다.
                </div>
              </div>
            </div>

            <div style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '9px',
              padding: '12px 24px',
              background: '#FFFFFF',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              borderRadius: '999px',
              color: 'var(--kiosk-ink-body, #4D5A54)',
              fontSize: '16px',
              fontWeight: 700,
              margin: '0 auto',
              boxShadow: '0 2px 8px rgba(15, 36, 29, 0.03)',
            }}>
              <Wifi size={18} strokeWidth={2.5} style={{ color: 'var(--kiosk-primary, #143B2E)', flexShrink: 0 }} aria-hidden="true" />
              <span>키오스크 기기에 스마트폰을 대지 않아도 무선으로 안전하게 자동 인식됩니다.</span>
            </div>
          </div>
        </div>
      )}

      {/* 2. 전화번호 직접 입력 텐키 키패드 패널 (Concept A 웜 스톤 웰 + 웜 화이트 햅틱 키) */}
      {authMode === 'PHONE_KEYPAD' && (
        <div 
          style={{
            width: '100%',
            height: isSubModal ? 'auto' : '750px',
            minHeight: isSubModal ? 'auto' : '750px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            borderRadius: '28px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            padding: '28px 32px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            alignItems: 'center',
            boxSizing: 'border-box',
          }}
        >
          {/* 휴대폰 번호 디스플레이 창 */}
          <div
            data-testid="member-auth-phone-display"
            style={{
              width: '100%',
              height: '100px',
              background: isPhoneReadyToSubmit ? 'var(--kiosk-mint-wash, #F0F7F3)' : '#FFFFFF',
              borderRadius: '22px',
              border: isPhoneReadyToSubmit ? '2px solid var(--kiosk-vacant, #1A7A55)' : '2px solid var(--kiosk-primary, #143B2E)',
              padding: '0 26px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '16px',
              boxShadow: isPhoneReadyToSubmit
                ? '0 0 0 4px rgba(26, 122, 85, 0.14)'
                : '0 4px 14px rgba(15, 36, 29, 0.05)',
              transition: 'background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'nowrap' }}>
                <span style={{ fontSize: isSubModal ? '19px' : '21px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 800, whiteSpace: 'nowrap' }}>
                  휴대폰 번호 (010 제외 8자리)
                </span>
                {isPhoneReadyToSubmit && (
                  <span
                    className="kiosk-signup-check-pop"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      background: 'var(--kiosk-sage-bg, #E3F2EA)',
                      color: 'var(--kiosk-primary, #143B2E)',
                      fontSize: '14px',
                      fontWeight: 900,
                      padding: '4px 10px',
                      borderRadius: '999px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <Check size={13} strokeWidth={3.5} />
                    조회 가능
                  </span>
                )}
              </div>
              {/* 4-4 실시간 8자리 진행 도트 */}
              <div
                data-testid="member-auth-phone-dots"
                style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                aria-hidden="true"
              >
                {[0, 1, 2, 3, -1, 4, 5, 6, 7].map((slot) => {
                  if (slot < 0) {
                    return (
                      <span
                        key="sep"
                        style={{ width: '8px', height: '2px', borderRadius: '999px', background: 'var(--kiosk-border-strong, #CCC6B6)', margin: '0 2px' }}
                      />
                    );
                  }
                  const filled = effectiveSuffix8.length > slot;
                  return (
                    <span
                      key={slot}
                      style={{
                        width: filled ? '9px' : '7px',
                        height: filled ? '9px' : '7px',
                        borderRadius: '50%',
                        background: filled ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-border-strong, #CCC6B6)',
                        boxShadow: filled ? '0 0 8px rgba(20, 59, 46, 0.35)' : 'none',
                        transition: 'all 0.16s cubic-bezier(0.34, 1.56, 0.64, 1)',
                      }}
                    />
                  );
                })}
              </div>
            </div>
            <span
              key={keypadPopTick}
              className={effectiveSuffix8 ? 'kiosk-signup-digit-pop' : undefined}
              style={{
                fontSize: isSubModal ? '36px' : '42px',
                fontWeight: 900,
                color: 'var(--kiosk-ink, #0F241D)',
                letterSpacing: '1.8px',
                fontVariantNumeric: 'tabular-nums',
                lineHeight: 1,
                display: 'inline-flex',
                alignItems: 'center',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {effectiveSuffix8 ? (
                formatHpDisplay(phoneDigits)
              ) : (
                <>
                  <span>010-</span>
                  <span style={{ fontSize: isSubModal ? '22px' : '26px', color: '#8A9691', letterSpacing: '-0.3px', marginLeft: '6px' }}>
                    뒷 8자리 입력
                  </span>
                </>
              )}
            </span>
          </div>

          {/* 3x4 3D 햅틱 텐키 키패드 (Concept A 웜 화이트 키) */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '14px',
            width: '100%'
          }}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'DEL'].map((k) => {
              const isClearKey = k === 'C';
              const isDelKey = k === 'DEL';
              const isPressed = lastPressedKey === k;
              const keyClass = isClearKey
                ? `kiosk-signup-tactile auth-keypad-clear-key${isPressed ? ' is-pressed' : ''}`
                : isDelKey
                  ? `kiosk-signup-tactile auth-keypad-del-key${isPressed ? ' is-pressed' : ''}`
                  : `kiosk-signup-num-key${isPressed ? ' is-pressed' : ''}`;
              return (
                <button
                  key={k}
                  type="button"
                  disabled={isSearching || isAuthConfirmed}
                  className={keyClass}
                  onClick={() => {
                    if (isClearKey) handleKeypadClear();
                    else if (isDelKey) handleKeypadBackspace();
                    else handleKeypadDigit(k);
                  }}
                  style={{
                    height: '98px',
                    fontSize: isClearKey || isDelKey ? '24px' : '36px',
                    fontWeight: 850,
                    borderRadius: '22px',
                    border: isClearKey ? '2px solid #E5B4AE' : isDelKey ? '2px solid var(--kiosk-border-strong, #CCC6B6)' : '2px solid var(--kiosk-border, #DDD8CA)',
                    background: isClearKey ? '#FEF2F2' : isDelKey ? 'var(--kiosk-recessed, #EAE6DA)' : '#FFFFFF',
                    color: isClearKey ? '#B42318' : isDelKey ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-ink, #0F241D)',
                    cursor: isSearching || isAuthConfirmed ? 'not-allowed' : 'pointer',
                    opacity: isSearching || isAuthConfirmed ? 0.65 : 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: isClearKey
                      ? '0 4px 0 #E5B4AE'
                      : isDelKey
                        ? '0 4px 0 var(--kiosk-border-strong, #CCC6B6)'
                        : '0 4px 0 var(--kiosk-border, #DDD8CA), 0 6px 14px rgba(15, 36, 29, 0.05)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {isDelKey ? <Delete size={32} strokeWidth={2.5} /> : isClearKey ? '전체지움' : k}
                </button>
              );
            })}
          </div>

          {/* 회원 조회 확인 버튼 */}
          {(() => {
            const showReadyCtaHighlight =
              isPhoneReadyToSubmit && !isSearching && !isAuthConfirmed && !autoSubmitPhone8;
            return (
              <button
                type="button"
                onClick={handleKeypadSubmit}
                disabled={isSearching || isAuthConfirmed || !isPhoneReadyToSubmit}
                className={showReadyCtaHighlight ? 'kiosk-signup-tactile' : undefined}
                style={{
                  position: 'relative',
                  overflow: 'hidden',
                  width: '100%',
                  height: '84px',
                  borderRadius: '22px',
                  background: isPhoneReadyToSubmit
                    ? 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)'
                    : 'var(--kiosk-border-strong, #CCC6B6)',
                  color: 'var(--kiosk-surface-soft, #FAF8F2)',
                  fontSize: '26px',
                  fontWeight: 900,
                  border: isPhoneReadyToSubmit ? '2px solid rgba(223, 192, 134, 0.55)' : 'none',
                  cursor: isPhoneReadyToSubmit && !isSearching && !isAuthConfirmed ? 'pointer' : 'not-allowed',
                  boxShadow: isPhoneReadyToSubmit
                    ? '0 12px 28px rgba(15, 36, 29, 0.28), inset 0 2px 0 rgba(255, 255, 255, 0.20)'
                    : 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                  letterSpacing: '-0.4px',
                  transition: 'background 0.22s ease, box-shadow 0.22s ease',
                }}
              >
                {showReadyCtaHighlight && (
                  <span className="kiosk-signup-cta-shimmer-track" aria-hidden="true" />
                )}
                <span style={{ position: 'relative', zIndex: 1 }}>
                  {isSearching ? '조회 중...' : '회원 조회하기'}
                </span>
              </button>
            );
          })()}
        </div>
      )}

      {/* 3. 모바일 출입 QR / 바코드 스캐너 패널 */}
      {authMode === 'QR_SCAN' && (
        <div 
          style={{
            width: '100%',
            height: isSubModal ? 'auto' : '750px',
            minHeight: isSubModal ? 'auto' : '750px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            borderRadius: '28px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            padding: '38px 34px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '30px',
            position: 'relative',
            overflow: 'hidden',
            boxSizing: 'border-box',
          }}
        >
          {/* 스캐너 가이드 프레임 (220x220px · 4코너 브래킷 + GPU 상하 레이저 스캔 빔) */}
          <div style={{
            width: '220px',
            height: '220px',
            borderRadius: '28px',
            border: '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#FFFFFF',
            boxShadow: '0 14px 32px rgba(15, 36, 29, 0.10)',
            position: 'relative',
            overflow: 'hidden',
          }}>
            {[
              { top: '14px', left: '14px', borderTop: '4px solid var(--kiosk-primary, #143B2E)', borderLeft: '4px solid var(--kiosk-primary, #143B2E)', borderTopLeftRadius: '10px' },
              { top: '14px', right: '14px', borderTop: '4px solid var(--kiosk-primary, #143B2E)', borderRight: '4px solid var(--kiosk-primary, #143B2E)', borderTopRightRadius: '10px' },
              { bottom: '14px', left: '14px', borderBottom: '4px solid var(--kiosk-primary, #143B2E)', borderLeft: '4px solid var(--kiosk-primary, #143B2E)', borderBottomLeftRadius: '10px' },
              { bottom: '14px', right: '14px', borderBottom: '4px solid var(--kiosk-primary, #143B2E)', borderRight: '4px solid var(--kiosk-primary, #143B2E)', borderBottomRightRadius: '10px' },
            ].map((pos, idx) => (
              <span
                key={idx}
                aria-hidden="true"
                style={{ position: 'absolute', width: '26px', height: '26px', ...pos }}
              />
            ))}
            <QrCode size={108} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
            <div className="auth-qr-scan-beam" aria-hidden="true" />
          </div>

          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '720px', alignItems: 'center' }}>
            <h3 style={{ fontSize: isSubModal ? '26px' : '32px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.6px' }}>
              모바일 출입 QR을 하단 스캐너에 비춰주세요
            </h3>
            <p style={{ fontSize: '20px', color: 'var(--kiosk-ink-body, #4D5A54)', margin: 0, fontWeight: 700, lineHeight: 1.5, wordBreak: 'keep-all' }}>
              골포스 회원 전용 앱의 <b style={{ color: 'var(--kiosk-primary, #143B2E)' }}>[출입용 QR 티켓]</b> 또는 카카오톡 알림톡 QR을 키오스크 하단 바코드 리더기에 인식시켜 주세요.
            </p>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 20px',
                borderRadius: '999px',
                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                color: 'var(--kiosk-primary, #143B2E)',
                fontSize: '16px',
                fontWeight: 800,
              }}
            >
              <QrCode size={18} strokeWidth={2.5} aria-hidden="true" />
              <span>하단 바코드·QR 리더기 스캔 대기 중</span>
            </span>
          </div>
        </div>
      )}
      </div>

      {/* 동일 휴대폰 번호(가족 공용 등) 다중 회원 후보 선택 팝업 (BUG-M02) */}
      {duplicateCandidates.length > 0 && !detectedMember && createPortal(
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            width: '100%',
            height: '100%',
            background: 'rgba(15, 36, 29, 0.50)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 99996,
            margin: 0,
            padding: 0
          }}
        >
          <div
            style={{
              width: '700px',
              maxWidth: '94vw',
              padding: '40px 38px',
              borderRadius: '32px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '22px',
              background: '#FFFFFF',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              boxShadow: '0 25px 60px rgba(15, 36, 29, 0.25)',
              animation: 'scaleIn 0.25s cubic-bezier(0.16, 1, 0.3, 1)'
            }}
          >
            {authAllocationPreview.hasTargetBay && (
              <div
                style={{
                  padding: '8px 18px',
                  borderRadius: '999px',
                  background: authAllocationPreview.isWaitlist ? 'var(--kiosk-amber-bg, #FAF0E4)' : 'var(--kiosk-sage-bg, #E3F2EA)',
                  border: authAllocationPreview.isWaitlist ? '2px solid #C97D32' : '2px solid var(--kiosk-sage-border, #8FC4AA)',
                  color: authAllocationPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)',
                  fontSize: '17px',
                  fontWeight: 900,
                }}
              >
                {authAllocationPreview.modeBadgeText} · {authAllocationPreview.bayWithFloorLabel}
              </div>
            )}

            <div>
              <h3 style={{ fontSize: '32px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '8px', letterSpacing: '-0.6px' }}>
                이용하실 회원님을 선택해 주세요
              </h3>
              <p style={{ fontSize: '20px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, margin: 0 }}>
                동일 번호로 등록된 가족/다중 회원이 확인되었습니다.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%', maxHeight: '360px', overflowY: 'auto' }}>
              {duplicateCandidates.map((cand) => (
                <button
                  key={cand.member_no}
                  type="button"
                  className="kiosk-signup-tactile"
                  onClick={() => {
                    duplicateCandidatesCountRef.current = 0;
                    setDuplicateCandidates([]);
                    handleSmartTagDetected(cand.member_no, cand);
                  }}
                  style={{
                    width: '100%',
                    padding: '22px 26px',
                    borderRadius: '18px',
                    border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    cursor: 'pointer',
                    fontSize: '24px',
                    fontWeight: 800,
                    color: 'var(--kiosk-ink, #0F241D)',
                    boxShadow: '0 4px 12px rgba(15, 36, 29, 0.04)',
                  }}
                >
                  <span>
                    <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>[{cand.masked_name || buildMaskedName(cand.member_name)}]</strong> 회원님
                  </span>
                  <span style={{ fontSize: '18px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700 }}>
                    회원번호 {cand.member_no}
                  </span>
                </button>
              ))}
            </div>

            <button
              type="button"
              className="kiosk-signup-tactile"
              onClick={() => setDuplicateCandidates([])}
              style={{
                width: '100%',
                height: '68px',
                borderRadius: '999px',
                fontSize: '21px',
                fontWeight: 800,
                background: 'var(--kiosk-recessed, #EAE6DA)',
                color: 'var(--kiosk-ink, #0F241D)',
                border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                cursor: 'pointer'
              }}
            >
              닫기
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* 3번 방어선: 1초 회원 이름 확인 + 배정 타석·시작 시각 프리뷰 팝업 모달 (920px Apple HIG 대형 다이얼로그) */}
      {detectedMember && createPortal(
        (() => {
          const detectedPreview = TimeMaster.buildBayAllocationPreview({
            bay: resolvedTargetBay,
            bays,
            bayNoFallback: selectedBayNo,
            bayNos: selectedBayNos,
            durationMin: null,
            prepareMin,
            storeCloseTime,
            storeOpenTime,
            isStore24h,
            storeBreakTimes,
            now,
          });

          return (
            <div 
              style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                width: '100%',
                height: '100%',
                background: 'rgba(15, 36, 29, 0.54)',
                backdropFilter: 'blur(6px)',
                WebkitBackdropFilter: 'blur(6px)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 99996,
                margin: 0,
                padding: '24px',
                boxSizing: 'border-box',
              }}
            >
              <div 
                style={{
                  width: '920px',
                  maxWidth: '94vw',
                  padding: '48px 44px',
                  borderRadius: '36px',
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '28px',
                  background: '#FFFFFF',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  boxShadow: '0 32px 72px rgba(15, 36, 29, 0.26)',
                  animation: 'scaleIn 0.28s cubic-bezier(0.16, 1, 0.3, 1)',
                  boxSizing: 'border-box',
                }}
              >
                <div>
                  <h3 style={{ fontSize: '56px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '10px', letterSpacing: '-1.2px', lineHeight: 1.1 }}>
                    <span style={{ color: 'var(--kiosk-primary, #143B2E)', fontWeight: 900 }}>
                      [{maskDisplayName(detectedMember.masked_name || detectedMember.member_name, '회원')}]
                    </span> 회원님
                  </h3>
                  <p style={{ fontSize: '32px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 800, margin: 0, letterSpacing: '-0.5px' }}>
                    본인이 맞으신가요?
                  </p>
                </div>

                {/* 배정 타석 & 시작 시각 프리뷰 */}
                {detectedPreview.hasTargetBay && (
                  <div
                    data-testid="detected-member-allocation-preview"
                    style={{
                      width: '100%',
                      borderRadius: '26px',
                      background: detectedPreview.isWaitlist ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-mint-wash, #F0F7F3)',
                      border: detectedPreview.isWaitlist ? '2px solid #C97D32' : '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                      padding: '22px 26px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '16px',
                      boxSizing: 'border-box',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                      <span
                        style={{
                          padding: '8px 22px',
                          borderRadius: '999px',
                          background: detectedPreview.isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)',
                          color: 'var(--kiosk-surface-soft, #FAF8F2)',
                          fontSize: '22px',
                          fontWeight: 900,
                          letterSpacing: '-0.3px',
                        }}
                      >
                        {detectedPreview.isWaitlist
                          ? `대기 예약 · 약 ${detectedPreview.waitMinutes}분 대기`
                          : '즉시 배정'}
                      </span>
                      {detectedPreview.isWaitlist && (
                        <span style={{ fontSize: '20px', fontWeight: 800, color: 'var(--kiosk-amber-ink, #9A5412)' }}>
                          앞 타임 종료 후 대기 입장
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        background: '#FFFFFF',
                        borderRadius: '20px',
                        padding: '22px 28px',
                        border: detectedPreview.isWaitlist ? '2px solid var(--kiosk-accent-border, #DEC08F)' : '2px solid #C5E0D2',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '20px',
                      }}
                    >
                      <div style={{ textAlign: 'left' }}>
                        <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', marginBottom: '4px' }}>배정 타석</div>
                        <div style={{ fontSize: '48px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-1px', lineHeight: 1.05, fontVariantNumeric: 'tabular-nums' }}>
                          {detectedPreview.bayWithFloorLabel}
                        </div>
                      </div>

                      <div style={{ width: '1px', height: '64px', background: 'var(--kiosk-border, #DDD8CA)', flexShrink: 0 }} />

                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', marginBottom: '4px' }}>
                          {detectedPreview.isWaitlist ? '대기 시작' : '시작 시간'}
                        </div>
                        <div
                          style={{
                            color: detectedPreview.isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)',
                            letterSpacing: '-0.8px',
                            lineHeight: 1.05,
                            fontVariantNumeric: 'tabular-nums',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <span style={{ fontSize: '46px', fontWeight: 900 }}>
                            {detectedPreview.startHhmm}
                          </span>
                          <span style={{ fontSize: '28px', fontWeight: 900, marginLeft: '10px' }}>
                            {detectedPreview.isWaitlist ? '대기 시작' : '즉시 시작'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr', gap: '18px', width: '100%', marginTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => {
                      const clearOpts = resolveBleClearOptionsForDismiss(lastDetectedBleTokenRef, 10);
                      if (clearOpts) {
                        api.clearLocalBleCache(clearOpts);
                      }
                      setDetectedMember(null);
                    }}
                    style={{
                      height: '96px',
                      borderRadius: '999px',
                      fontSize: '28px',
                      fontWeight: 800,
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      color: 'var(--kiosk-ink, #0F241D)',
                      border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease'
                    }}
                    onMouseDown={(e) => { e.currentTarget.style.transform = 'translateY(1px)'; }}
                    onMouseUp={(e) => { e.currentTarget.style.transform = 'none'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.transform = 'none'; }}
                    onPointerCancel={(e) => { e.currentTarget.style.transform = 'none'; }}
                  >
                    아니오
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const target = detectedMember;
                      const clearOpts = resolveBleClearOptionsForDismiss(lastDetectedBleTokenRef, 10);
                      if (clearOpts) {
                        api.clearLocalBleCache(clearOpts);
                      }
                      detectedMemberRef.current = null;
                      setDetectedMember(null);
                      confirmDetectedMemberOnce(authConfirmedRef, target, onAuthSuccess);
                    }}
                    className={`decision-tactile-btn kiosk-confirm-tactile-btn ${detectedPreview.isWaitlist ? 'decision-btn-amber' : 'decision-btn-emerald'}`}
                  >
                    <Check size={30} strokeWidth={3} style={{ position: 'relative', zIndex: 2 }} />
                    <span style={{ position: 'relative', zIndex: 2 }}>예, 맞습니다!</span>
                    <ArrowRight size={28} strokeWidth={2.6} className="decision-btn-arrow" style={{ position: 'relative', zIndex: 2 }} />
                  </button>
                </div>
              </div>
            </div>
          );
        })(),
        document.body
      )}

      {/* 신규 즉석 회원가입 유도 영역 (메인화면 배너와 통일된 고시인성 솔리드 바) */}
      {isSignUpAllowed && onSignUpClick && (
        <div 
          style={{ 
            padding: '22px 28px', 
            borderRadius: '22px', 
            display: 'flex', 
            justifyContent: 'space-between', 
            alignItems: 'center',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            background: 'var(--kiosk-canvas, #F5F3EC)',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
            <span style={{ fontSize: '21px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.4px' }}>
              아직 등록된 회원이 아니신가요?
            </span>
            <p style={{ fontSize: '16px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700, margin: 0 }}>
              현장에서 30초 만에 간편 가입하고 즉시 이용하실 수 있습니다.
            </p>
          </div>
          <button
            onClick={onSignUpClick}
            className="kiosk-btn kiosk-btn-success"
            style={{ 
              height: '58px', 
              fontSize: '19px', 
              fontWeight: 800, 
              padding: '0 28px', 
              borderRadius: '999px',
              background: 'var(--kiosk-primary, #143B2E)',
              color: 'var(--kiosk-surface-soft, #FAF8F2)',
              border: '1px solid var(--kiosk-accent, #B38E52)',
              boxShadow: '0 6px 16px rgba(15, 36, 29, 0.22)',
              cursor: 'pointer',
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <span>30초 신규 회원가입</span>
            <ArrowRight size={20} strokeWidth={2.6} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />
          </button>
        </div>
      )}
    </div>
    </div>
  );
};
