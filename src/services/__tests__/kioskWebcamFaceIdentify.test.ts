import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  KIOSK_WEBCAM_LIVENESS_MAX_STRIKES,
  resolveKioskWebcamLivenessFallback,
} from '../../components/MemberAuth';
import { resolveKioskFaceSelfEnrollAvailable } from '../../utils/kioskFlowPolicy';
import {
  captureWebcamFrameJpegBase64,
  hasKioskWebcamCapabilityFromMeta,
  isKioskWebcamPolicy,
  shouldUseKioskWebcam,
} from '../../utils/kioskWebcamCapture';
import { evaluateDispenserWebcamFaceCheck } from '../../components/dispenser/DispenserDailyFaceCaptureModal';
import { api } from '../api';

describe('Kiosk Webcam AI Face Identification, Liveness Fallback & Electron Hardening', () => {
  it('MiniFASNet 위변조 1~2회 감지 시 재응시 안내, 3회 연속 차단 시 휴대폰/스마트체크인 폴백을 유도한다', () => {
    const r1 = resolveKioskWebcamLivenessFallback(1);
    expect(r1.shouldFallback).toBe(false);
    expect(r1.message).toContain(`1/${KIOSK_WEBCAM_LIVENESS_MAX_STRIKES}`);

    const r2 = resolveKioskWebcamLivenessFallback(2);
    expect(r2.shouldFallback).toBe(false);

    const r3 = resolveKioskWebcamLivenessFallback(3);
    expect(r3.shouldFallback).toBe(true);
    expect(r3.message).toContain('휴대폰 번호');
  });

  it('hasDedicatedKioskFaceTerminal(FSE-02 계약)는 순수 웹캠 AI 매장에서 여전히 false를 유지한다', () => {
    const pureWebcamMeta = {
      integration: {
        face_terminal_yn: true,
        face_engine_enabled: true,
        kiosk_face_source: 'AUTO' as const,
        face_terminals: [],
      },
    };
    expect(api.hasDedicatedKioskFaceTerminal(pureWebcamMeta)).toBe(false);
    // 순수 웹캠 AI 매장은 hasKioskWebcamCapabilityFromMeta=true로 셀프 안면등록 노출 가능
    expect(hasKioskWebcamCapabilityFromMeta(pureWebcamMeta)).toBe(true);
    expect(
      resolveKioskFaceSelfEnrollAvailable({
        faceSelfEnrollEnabled: true,
        effectiveFaceTerminalEnabled: true,
        hasKioskFaceTerminal: false,
        hasKioskWebcamAi: true,
        isDemoRuntime: false,
      })
    ).toBe(true);

    // 혼용 매장(키오스크 하이크비전 + AUTO)에서는 웹캠이 아닌 하이크비전 경로 유지
    const hybridHikvisionKioskMeta = {
      integration: {
        face_terminal_yn: true,
        face_engine_enabled: true,
        kiosk_face_source: 'AUTO' as const,
        face_terminals: [
          { id: 'k1', name: '키오스크', role: 'KIOSK', ip: '192.168.45.16', is_active: true },
        ],
      },
    };
    expect(api.hasDedicatedKioskFaceTerminal(hybridHikvisionKioskMeta)).toBe(true);
    expect(hasKioskWebcamCapabilityFromMeta(hybridHikvisionKioskMeta)).toBe(false);

    // 키오스크 하이크비전 보유 매장이어도 명시적 WEBCAM 선택 시 웹캠 경로 전환
    const forcedWebcamMeta = {
      integration: {
        ...hybridHikvisionKioskMeta.integration,
        kiosk_face_source: 'WEBCAM' as const,
      },
    };
    expect(hasKioskWebcamCapabilityFromMeta(forcedWebcamMeta)).toBe(true);

    // 회원가입·셀프안면등록·일일권임시안면 3대 모달이 모두 shouldUseKioskWebcam 분기를 사용
    for (const rel of [
      '../../components/MemberRegister.tsx',
      '../../components/FaceSelfEnrollModal.tsx',
      '../../components/dispenser/DispenserDailyFaceCaptureModal.tsx',
    ]) {
      const src = readFileSync(resolve(__dirname, rel), 'utf-8');
      expect(src).toContain('shouldUseKioskWebcam');
      expect(src).toContain('api.getKioskFaceCapabilities');
      expect(src).toContain('api.detectFaceCamera');
    }
  });

  it('Kiosk Electron main.cjs는 media 권한에 신뢰 오리진(엄격 IPv4/빈 URL Fail-Closed) 검증과 video-only(audio 차단) 가드를 강제한다', async () => {
    const mainCjs = readFileSync(resolve(__dirname, '../../../electron/main.cjs'), 'utf-8');
    expect(mainCjs).toContain('function isPrivateOrCgnatIpv4');
    expect(mainCjs).toContain('function isTrustedKioskPermissionOrigin');
    expect(mainCjs).toContain("t === 'video'");
    expect(mainCjs).toContain("details.mediaType === 'video'");

    const startIdx = mainCjs.indexOf('function isPrivateOrCgnatIpv4');
    const endIdx = mainCjs.indexOf('function configureKioskHardwarePermissions');
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const fnSrc = `${mainCjs.slice(startIdx, endIdx)}\nreturn isTrustedKioskPermissionOrigin;`;
    const isTrusted = new Function(fnSrc)() as (rawUrl: unknown) => boolean;

    // Fail-Closed: 빈 URL 및 공격자 도메인 위장 차단
    expect(isTrusted('')).toBe(false);
    expect(isTrusted(null)).toBe(false);
    expect(isTrusted(undefined)).toBe(false);
    expect(isTrusted('https://192.168.evil.com')).toBe(false);
    expect(isTrusted('https://10.attacker.net/kiosk')).toBe(false);
    expect(isTrusted('http://192.168.999.1:5179')).toBe(false);
    expect(isTrusted('https://evil.example.com')).toBe(false);

    // 정상 사설 LAN / Tailscale / 로컬 / 공식 도메인 허용
    expect(isTrusted('http://192.168.45.10:5179')).toBe(true);
    expect(isTrusted('http://10.0.0.5:5179')).toBe(true);
    expect(isTrusted('http://172.16.0.5:5179')).toBe(true);
    expect(isTrusted('http://100.64.0.19:5179')).toBe(true);
    expect(isTrusted('http://127.0.0.1:5179')).toBe(true);
    expect(isTrusted('https://app.segnet.co.kr')).toBe(true);
    expect(isTrusted('file:///C:/GolfOS/kiosk/index.html')).toBe(true);
  });

  it('[H-01/H-02] 정책(isKioskWebcamPolicy)과 브라우저 지원을 분리하고, readyState<2 프레임 및 미검증 일일권 게스트 촬영을 차단한다', () => {
    // 1) WEBCAM 정책 매장은 getUserMedia가 없더라도 isKioskWebcamPolicy=true를 유지(하이크비전 폴스루 차단)
    const webcamPolicyCap = {
      enabled: true,
      has_kiosk_terminal: false,
      face_engine_enabled: true,
      face_engine_online: true,
      kiosk_face_source: 'AUTO' as const,
      resolved_kiosk_face_source: 'WEBCAM' as const,
      face_liveness_level: 'NORMAL' as const,
    };
    const terminalPolicyCap = {
      ...webcamPolicyCap,
      has_kiosk_terminal: true,
      resolved_kiosk_face_source: 'TERMINAL' as const,
    };
    expect(isKioskWebcamPolicy(webcamPolicyCap)).toBe(true);
    expect(isKioskWebcamPolicy(terminalPolicyCap)).toBe(false);
    // jsdom 기본 환경(getUserMedia 미정의)에서는 shouldUseKioskWebcam=false로 안전 분리
    expect(shouldUseKioskWebcam(webcamPolicyCap)).toBe(false);

    // 2) readyState < HAVE_CURRENT_DATA(2)인 미준비 비디오는 검정 프레임 캡처를 거부
    const unreadyVideo = { readyState: 1, videoWidth: 640, videoHeight: 480 } as unknown as HTMLVideoElement;
    expect(captureWebcamFrameJpegBase64(unreadyVideo)).toBeNull();

    // 3) 볼배급기 일일권 비회원(matched=false) 사전검증: 얼굴 검출 + 품질/위변조 통과 시에만 결제 진입 허용
    expect(
      evaluateDispenserWebcamFaceCheck({
        detected: true,
        quality_rejected: false,
        liveness_rejected: false,
        busy: false,
        message: '등록되지 않은 얼굴입니다.',
      }).ok
    ).toBe(true);
    expect(
      evaluateDispenserWebcamFaceCheck({
        detected: false,
        quality_rejected: false,
        liveness_rejected: false,
        busy: false,
        message: '',
      }).ok
    ).toBe(false);
    expect(
      evaluateDispenserWebcamFaceCheck({
        detected: true,
        quality_rejected: true,
        liveness_rejected: false,
        busy: false,
        message: '조도가 낮습니다.',
      }).ok
    ).toBe(false);
    expect(
      evaluateDispenserWebcamFaceCheck({
        detected: true,
        quality_rejected: false,
        liveness_rejected: true,
        busy: false,
        message: '위변조 의심',
      }).ok
    ).toBe(false);
  });

  it('[H-01/H-02/H-07/M-05] 키오스크 3대 웹캠 모달은 effect-local 취소·결정론적 video 바인딩·정책 분리·재촬영·오버레이 zIndex를 보장한다', () => {
    const mrSrc = readFileSync(resolve(__dirname, '../../components/MemberRegister.tsx'), 'utf-8');
    const fseSrc = readFileSync(resolve(__dirname, '../../components/FaceSelfEnrollModal.tsx'), 'utf-8');
    const ddfSrc = readFileSync(
      resolve(__dirname, '../../components/dispenser/DispenserDailyFaceCaptureModal.tsx'),
      'utf-8'
    );

    for (const src of [mrSrc, fseSrc, ddfSrc]) {
      expect(src).toContain('isKioskWebcamPolicy');
      expect(src).toContain('if (!kioskWebcamActive) return;');
      expect(src).not.toContain('captureCancelledRef');
      expect(src).not.toContain('cancelledRef.current = false');
    }

    // MemberRegister: zIndex: 10 완료 오버레이 & 다시 촬영하기 버튼
    expect(mrSrc).toContain('member-register-face-captured-overlay');
    expect(mrSrc).toContain('zIndex: 10');
    expect(mrSrc).toContain('member-register-retake-face-btn');

    // DispenserDailyFaceCaptureModal: 결제 전 AI 얼굴 사전검증 + TEST skip 세션 격리 종료
    expect(ddfSrc).toContain('.identifyWebcamFrame(');
    expect(ddfSrc).toContain('evaluateDispenserWebcamFaceCheck');
    expect(ddfSrc).toContain('skipCancelFnRef.current?.()');
  });
});
