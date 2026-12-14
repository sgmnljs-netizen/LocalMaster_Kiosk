import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  FaceSelfEnrollModal,
  canStartSelfEnrollCapture,
  evaluateMemberFaceSelfEnrollEligibility,
  formatSelfEnrollPhoneDisplay,
  normalizeSelfEnrollKeypadDigits,
  resolveSelfEnrollBlockNotice,
  resolveSelfEnrollConsentGuideState,
} from '../FaceSelfEnrollModal';
import { resolveKioskFaceSelfEnrollAvailable } from '../../utils/kioskFlowPolicy';
import {
  DEFAULT_KIOSK_SETTINGS,
  getKioskSettings,
  hydrateKioskDeviceSettingsFromServer,
  normalizeFaceSelfEnrollPlacement,
  saveKioskSettings,
} from '../../stores/kioskSettings';
import { api } from '../../services/api';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => storageMap.set(k, String(v)),
  removeItem: (k: string) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  writable: true,
});

if (typeof window === 'undefined') {
  Object.defineProperty(globalThis, 'window', {
    value: {
      localStorage: mockLocalStorage,
      location: { protocol: 'http:', hostname: '127.0.0.1', port: '5179', origin: 'http://127.0.0.1:5179', search: '', pathname: '/' },
      dispatchEvent: vi.fn(),
    },
    writable: true,
  });
}

describe('키오스크 안면 미등록 회원 1회 한정 셀프 안면등록 규약 검증', () => {
  beforeEach(() => {
    storageMap.clear();
    vi.restoreAllMocks();
  });

  it('FSE-01: 기기설정 faceSelfEnrollEnabled(기본 OFF) 및 faceSelfEnrollPlacement(기본 MAIN_GRID)가 저장·서버 하이드레이트 시 양방향 정합을 유지한다', async () => {
    expect(DEFAULT_KIOSK_SETTINGS.faceSelfEnrollEnabled).toBe(false);
    expect(DEFAULT_KIOSK_SETTINGS.faceSelfEnrollPlacement).toBe('MAIN_GRID');
    expect(getKioskSettings().faceSelfEnrollEnabled).toBe(false);
    expect(getKioskSettings().faceSelfEnrollPlacement).toBe('MAIN_GRID');
    expect(normalizeFaceSelfEnrollPlacement('invalid_val')).toBe('MAIN_GRID');
    expect(normalizeFaceSelfEnrollPlacement('bottom_row')).toBe('BOTTOM_ROW');
    expect(normalizeFaceSelfEnrollPlacement('top_banner')).toBe('TOP_BANNER');

    saveKioskSettings(
      { faceSelfEnrollEnabled: true, faceSelfEnrollPlacement: 'TOP_BANNER' },
      { syncRemote: false }
    );
    expect(getKioskSettings().faceSelfEnrollEnabled).toBe(true);
    expect(getKioskSettings().faceSelfEnrollPlacement).toBe('TOP_BANNER');

    saveKioskSettings(
      { faceSelfEnrollEnabled: true, faceSelfEnrollPlacement: 'BOTTOM_ROW' },
      { syncRemote: false }
    );
    expect(getKioskSettings().faceSelfEnrollEnabled).toBe(true);
    expect(getKioskSettings().faceSelfEnrollPlacement).toBe('BOTTOM_ROW');

    storageMap.set('LM_STORE_CD', 'S_TEST');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          has_saved_settings: true,
          settings: {
            face_self_enroll_enabled: false,
            face_self_enroll_placement: 'MAIN_GRID',
          },
        }),
      })
    );
    await hydrateKioskDeviceSettingsFromServer();
    expect(getKioskSettings().faceSelfEnrollEnabled).toBe(false);
    expect(getKioskSettings().faceSelfEnrollPlacement).toBe('MAIN_GRID');
  });

  it('FSE-02: 노출 판정기(resolveKioskFaceSelfEnrollAvailable)와 단말기 판별(hasDedicatedKioskFaceTerminal)이 POS 전용 매장을 차단한다', () => {
    expect(
      resolveKioskFaceSelfEnrollAvailable({
        faceSelfEnrollEnabled: false,
        effectiveFaceTerminalEnabled: true,
        hasKioskFaceTerminal: true,
        isDemoRuntime: false,
      })
    ).toBe(false);

    expect(
      resolveKioskFaceSelfEnrollAvailable({
        faceSelfEnrollEnabled: true,
        effectiveFaceTerminalEnabled: true,
        hasKioskFaceTerminal: false,
        isDemoRuntime: false,
      })
    ).toBe(false);

    expect(
      resolveKioskFaceSelfEnrollAvailable({
        faceSelfEnrollEnabled: true,
        effectiveFaceTerminalEnabled: true,
        hasKioskFaceTerminal: true,
        isDemoRuntime: false,
      })
    ).toBe(true);

    // POS 전용 단말기만 존재하는 매장 -> false
    expect(
      api.hasDedicatedKioskFaceTerminal({
        integration: {
          face_terminal_yn: true,
          face_terminals: [{ id: 'pos-1', name: '카운터 포스', role: 'POS', ip: '192.168.0.10', is_active: true }],
        },
      })
    ).toBe(false);

    // 비활성 KIOSK 단말기만 존재 -> false
    expect(
      api.hasDedicatedKioskFaceTerminal({
        integration: {
          face_terminal_yn: true,
          face_terminals: [{ id: 'kiosk-1', name: '입구 키오스크', role: 'KIOSK', ip: '192.168.0.20', is_active: false }],
        },
      })
    ).toBe(false);

    // 활성 KIOSK 단말기 존재 -> true
    expect(
      api.hasDedicatedKioskFaceTerminal({
        integration: {
          face_terminal_yn: true,
          face_terminals: [
            { id: 'pos-1', name: '카운터 포스', role: 'POS', ip: '192.168.0.10', is_active: true },
            { id: 'kiosk-1', name: '1층 키오스크', role: 'KIOSK', ip: '192.168.0.20', is_active: true },
          ],
        },
      })
    ).toBe(true);

    // face_terminal_yn=false -> 단말기 목록이 있어도 false
    expect(
      api.hasDedicatedKioskFaceTerminal({
        integration: {
          face_terminal_yn: false,
          face_terminals: [{ id: 'kiosk-1', role: 'KIOSK', ip: '192.168.0.20', is_active: true }],
        },
      })
    ).toBe(false);

    // 레거시 단일 face_terminal_ip만 존재하는 매장(백엔드 SSOT상 role='POS') -> false
    expect(
      api.hasDedicatedKioskFaceTerminal({
        integration: {
          face_terminal_yn: true,
          face_terminal_ip: '192.168.0.10',
        },
      })
    ).toBe(false);
  });

  it('FSE-03: 기등록·동기화대기·비활성 회원 자격 판정 및 PIPA 동의 가드를 엄격 검증한다', () => {
    expect(evaluateMemberFaceSelfEnrollEligibility({ face_registered: false, face_enroll_pending: false, use_yn: 'Y' })).toBe('ELIGIBLE');
    expect(evaluateMemberFaceSelfEnrollEligibility({ face_registered: true, face_enroll_pending: false, use_yn: 'Y' })).toBe('ALREADY_REGISTERED');
    expect(evaluateMemberFaceSelfEnrollEligibility({ face_registered: false, face_enroll_pending: true, use_yn: 'Y' })).toBe('PENDING_SYNC');
    expect(evaluateMemberFaceSelfEnrollEligibility({ face_registered: false, face_enroll_pending: false, use_yn: 'N' })).toBe('INACTIVE');

    expect(
      canStartSelfEnrollCapture({
        member: { face_registered: false, face_enroll_pending: false, use_yn: 'Y' },
        consentAgreed: false,
        isSubmitting: false,
      })
    ).toBe(false);
    expect(
      canStartSelfEnrollCapture({
        member: { face_registered: false, face_enroll_pending: false, use_yn: 'Y' },
        consentAgreed: true,
        isSubmitting: false,
      })
    ).toBe(true);
    expect(
      canStartSelfEnrollCapture({
        member: { face_registered: true, face_enroll_pending: false, use_yn: 'Y' },
        consentAgreed: true,
        isSubmitting: false,
      })
    ).toBe(false);

    expect(resolveSelfEnrollBlockNotice('ALREADY_REGISTERED').hint).toContain('프런트 데스크');
    expect(resolveSelfEnrollBlockNotice('PENDING_SYNC').title).toContain('동기화 대기');
  });

  it('FSE-04: 010- 고정 키패드 습관적 010 선입력 자동 흡수 및 8자리 포맷 정규화를 보장한다', () => {
    let digits = '';
    for (const ch of ['0', '1', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']) {
      digits = normalizeSelfEnrollKeypadDigits(digits, ch);
    }
    expect(digits).toBe('12345678');
    expect(formatSelfEnrollPhoneDisplay(digits)).toBe('1234-5678');
  });

  it('FSE-05: selfEnrollMemberFace는 미동의 400 차단, 409 기등록 코드 파싱, 비데모 통신장애 시 가짜 성공 폴백 없이 Fail-Closed(503) 반환한다', async () => {
    const noConsent = await api.selfEnrollMemberFace({
      memberNo: 'M1001',
      faceImageBase64: 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB',
      biometricConsentAgreed: false,
    });
    expect(noConsent.success).toBe(false);
    expect(noConsent.code).toBe('BIOMETRIC_CONSENT_REQUIRED');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({
          detail: {
            code: 'FACE_ALREADY_REGISTERED',
            message: '이미 안면이 등록된 회원입니다.',
          },
        }),
      })
    );
    const conflictRes = await api.selfEnrollMemberFace({
      memberNo: 'M1001',
      faceImageBase64: 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB',
      biometricConsentAgreed: true,
    });
    expect(conflictRes.success).toBe(false);
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.code).toBe('FACE_ALREADY_REGISTERED');

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network down')));
    const netFailRes = await api.selfEnrollMemberFace({
      memberNo: 'M1001',
      faceImageBase64: 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB',
      biometricConsentAgreed: true,
    });
    expect(netFailRes.success).toBe(false);
    expect(netFailRes.status).toBe(503);
    expect(netFailRes.code).toBe('NETWORK_ERROR');
  });

  it('FSE-06: detectFaceCamera는 외부 Abort와 HTTP 500/네트워크 오류를 구분 반환해 영구 프리징과 Dead Catch를 차단한다', async () => {
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const abortedRes = await api.detectFaceCamera('192.168.0.20', abortCtrl.signal);
    expect(abortedRes.detected).toBe(false);
    expect(abortedRes.aborted).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ detail: 'internal error' }),
      })
    );
    const errRes = await api.detectFaceCamera('192.168.0.20');
    expect(errRes.detected).toBe(false);
    expect(errRes.networkError).toBe(true);
  });

  it('FSE-07: PHONE_INPUT 모달은 780px 세로형 황금 비율·3단계 진행 표시줄·116px Zero-Wobble 키패드 트레이를 렌더링한다', () => {
    const html = renderToStaticMarkup(
      React.createElement(FaceSelfEnrollModal, {
        lang: 'KO',
        onComplete: () => {},
        onCancel: () => {},
      })
    );
    expect(html).toContain('data-stage="PHONE_INPUT"');
    expect(html).toContain('max-width:780px');
    expect(html).toContain('data-testid="face-self-enroll-step-rail"');
    expect(html).toContain('번호 조회');
    expect(html).toContain('본인 확인');
    expect(html).toContain('안면 촬영');
    expect(html).toContain('data-testid="face-self-enroll-keypad-tray"');
    expect(html).toContain('height:116px');
    expect(html).toContain('0 / 8');
    expect(html).toContain('뒷 8자리를 입력하면 자동 조회됩니다');
  });

  it('FSE-08: Stage 2 생체정보 동의 가이드는 미동의(두근두근 유도) -> 미동의 클릭 넛지 -> 동의 완료(CTA 릴레이)로 정확히 전이된다', () => {
    const idleKo = resolveSelfEnrollConsentGuideState({
      consentAgreed: false,
      consentNudgeActive: false,
      lang: 'KO',
    });
    expect(idleKo.showTermsInvitePulse).toBe(true);
    expect(idleKo.showCtaReadyPulse).toBe(false);
    expect(idleKo.checkboxBadgeText).toBe('여기를 터치!');
    expect(idleKo.ctaLabel).toContain('먼저 터치');

    const nudgedKo = resolveSelfEnrollConsentGuideState({
      consentAgreed: false,
      consentNudgeActive: true,
      lang: 'KO',
    });
    expect(nudgedKo.showTermsInvitePulse).toBe(true);
    expect(nudgedKo.showCtaReadyPulse).toBe(false);
    expect(nudgedKo.guideBannerText).toContain('초록색 동의 버튼');

    const agreedKo = resolveSelfEnrollConsentGuideState({
      consentAgreed: true,
      consentNudgeActive: false,
      lang: 'KO',
    });
    expect(agreedKo.showTermsInvitePulse).toBe(false);
    expect(agreedKo.showCtaReadyPulse).toBe(true);
    expect(agreedKo.checkboxBadgeText).toBe('동의 완료');
    expect(agreedKo.ctaLabel).toBe('안면 촬영 시작');

    const agreedEn = resolveSelfEnrollConsentGuideState({
      consentAgreed: true,
      consentNudgeActive: false,
      lang: 'EN',
    });
    expect(agreedEn.showCtaReadyPulse).toBe(true);
    expect(agreedEn.ctaLabel).toBe('Start Face Capture');
  });
});
