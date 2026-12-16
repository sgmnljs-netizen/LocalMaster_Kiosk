import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MemberAuth } from '../MemberAuth';

const kioskRoot = path.resolve(__dirname, '../../..');
const memberAuthSrc = fs.readFileSync(path.join(kioskRoot, 'src/components/MemberAuth.tsx'), 'utf-8');
const kioskAppSrc = fs.readFileSync(path.join(kioskRoot, 'src/KioskApp.tsx'), 'utf-8');
const designCssSrc = fs.readFileSync(path.join(kioskRoot, 'src/styles/kiosk_design_system.css'), 'utf-8');

describe('MemberAuth 4대 탭 UX · 디자인 고도화 및 블러 배경 정합성 회귀 가드', () => {
  it('MAV-01: 1~4종 가변 탭 바 — 단일 수단 동일 높이 스트립, 2~4종 0.00px 슬라이딩 필 및 880px 4탭 nowrap 압축', () => {
    // 1) 단일 수단(1종): 동일 높이 상태 스트립(88px / isSubModal 78px), 탭 바 미렌더
    const singleHtml = renderToStaticMarkup(
      React.createElement(MemberAuth, {
        enabledAuthModes: ['PHONE_KEYPAD'],
        initialAuthMode: 'PHONE_KEYPAD',
        forceInitialAuthMode: true,
        faceTerminalEnabled: false,
        onAuthSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(singleHtml).toContain('data-testid="member-auth-modal-card"');
    expect(singleHtml).toContain('data-testid="member-auth-single-mode-strip"');
    expect(singleHtml).toContain('height:88px');
    expect(singleHtml).not.toContain('data-testid="member-auth-tab-bar"');

    const singleSubModalHtml = renderToStaticMarkup(
      React.createElement(MemberAuth, {
        enabledAuthModes: ['PHONE_KEYPAD'],
        initialAuthMode: 'PHONE_KEYPAD',
        forceInitialAuthMode: true,
        faceTerminalEnabled: false,
        isSubModal: true,
        onAuthSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(singleSubModalHtml).toContain('data-testid="member-auth-single-mode-strip"');
    expect(singleSubModalHtml).toContain('height:78px');

    // 2) 4종 탭(기본 1000px 및 isSubModal 880px): 0.00px gap:0 이너 트랙 + auth-tab-slider + nowrap 압축
    const fourTabSubModalHtml = renderToStaticMarkup(
      React.createElement(MemberAuth, {
        enabledAuthModes: ['SMART_TAG', 'PHONE_KEYPAD', 'QR_SCAN', 'FACE'],
        initialAuthMode: 'PHONE_KEYPAD',
        forceInitialAuthMode: true,
        faceTerminalEnabled: true,
        isSubModal: true,
        onAuthSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(fourTabSubModalHtml).toContain('data-testid="member-auth-tab-bar"');
    expect(fourTabSubModalHtml).toContain('class="auth-tab-slider"');
    expect(fourTabSubModalHtml).toContain('grid-template-columns:repeat(4, 1fr)');
    expect(fourTabSubModalHtml).toContain('gap:0');
    expect(fourTabSubModalHtml).toContain('white-space:nowrap');
    expect(fourTabSubModalHtml).toContain('font-size:16px');
    expect(fourTabSubModalHtml).toContain('translateX(100%)');
    expect(fourTabSubModalHtml).not.toContain('data-testid="member-auth-single-mode-strip"');
  });

  it('MAV-02: PHONE_KEYPAD — 4-4 8도트 트레일, 3D 햅틱 숫자키(kiosk-signup-num-key), 시맨틱 C/DEL 및 조회 중 경합 차단', () => {
    const keypadHtml = renderToStaticMarkup(
      React.createElement(MemberAuth, {
        enabledAuthModes: ['PHONE_KEYPAD', 'FACE'],
        initialAuthMode: 'PHONE_KEYPAD',
        forceInitialAuthMode: true,
        faceTerminalEnabled: true,
        onAuthSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(keypadHtml).toContain('data-testid="member-auth-phone-display"');
    expect(keypadHtml).toContain('data-testid="member-auth-phone-dots"');
    expect(keypadHtml).toContain('kiosk-signup-num-key');
    expect(keypadHtml).toContain('auth-keypad-clear-key');
    expect(keypadHtml).toContain('auth-keypad-del-key');
    expect(keypadHtml).not.toContain('keypad-num-btn');

    // 조회 중/인증 확정 후 키패드·제출 버튼 경합 차단 및 autoSubmitPhone8 Shimmer 깜빡임 배제 가드 (H-04, M-05)
    expect(memberAuthSrc).toContain('disabled={isSearching || isAuthConfirmed}');
    expect(memberAuthSrc).toContain('disabled={isSearching || isAuthConfirmed || !isPhoneReadyToSubmit}');
    expect(memberAuthSrc).toContain('isPhoneReadyToSubmit && !isSearching && !isAuthConfirmed && !autoSubmitPhone8');
    expect(memberAuthSrc).toContain('if (isAuthConfirmed || isSearching) return;');
    expect(memberAuthSrc).toContain('if (effectiveSuffix8.length >= 8) return;');
    expect(designCssSrc).toContain('.kiosk-signup-num-key:not(:disabled):active');
  });

  it('MAV-03: FACE 탭 — GPU 에메랄드 스캔 빔(auth-face-scan-beam) 적용, 구형 인디고 빔 제거, 0ms BUG-M06 무지연 보존', () => {
    const faceHtml = renderToStaticMarkup(
      React.createElement(MemberAuth, {
        enabledAuthModes: ['PHONE_KEYPAD', 'FACE'],
        initialAuthMode: 'FACE',
        forceInitialAuthMode: true,
        faceTerminalEnabled: true,
        onAuthSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    // SSR 초기 대기 상태: 우상단 상태 칩 + 4코너 브래킷 + 다크 뷰파인더 + 재시도 tactile 버튼
    expect(faceHtml).toContain('대기 중');
    expect(faceHtml).toContain('정면을 응시해 주세요');
    expect(faceHtml).toContain('kiosk-signup-tactile');
    expect(faceHtml).not.toContain('face-scanner');
    // 스캔 활성 시 GPU transform 에메랄드 빔 + 코너 브래킷 호흡 적용, 구형 인디고 빔 제거
    expect(memberAuthSrc).toContain('<div className="auth-face-scan-beam" aria-hidden="true" />');
    expect(memberAuthSrc).toContain("faceScanning && !faceMatchResult ? 'auth-face-bracket-active' : undefined");
    expect(memberAuthSrc).not.toContain("animation: 'face-scanner");
    expect(memberAuthSrc).not.toContain('animation: "face-scanner');
    // BUG-M06 0ms 즉시 확정 가드 보존 및 requireConfirmModal 기준 분기 (일반 타석배정 Lookback 직행)
    expect(memberAuthSrc).toContain('requireConfirmModal\n                    ? \'본인 확인 창으로 이동합니다...\'');
  });

  it('MAV-04: SMART_TAG(BLE 2중 파동·Zero-Emoji·NFC 배제) 및 QR_SCAN(레이저 스캔 빔) 렌더링 검증', () => {
    const bleHtml = renderToStaticMarkup(
      React.createElement(MemberAuth, {
        enabledAuthModes: ['SMART_TAG', 'PHONE_KEYPAD'],
        initialAuthMode: 'SMART_TAG',
        forceInitialAuthMode: true,
        faceTerminalEnabled: false,
        onAuthSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(bleHtml).toContain('auth-ble-wave-ring');
    expect(bleHtml).toContain('auth-ble-wave-ring-delayed');
    expect(bleHtml).not.toContain('💡');
    expect(bleHtml).not.toContain('NFC');

    const qrHtml = renderToStaticMarkup(
      React.createElement(MemberAuth, {
        enabledAuthModes: ['QR_SCAN', 'PHONE_KEYPAD'],
        initialAuthMode: 'QR_SCAN',
        forceInitialAuthMode: true,
        faceTerminalEnabled: false,
        onAuthSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(qrHtml).toContain('auth-qr-scan-beam');
  });

  it('MAV-05: prefers-reduced-motion 전수 제어 및 duplicateCandidates 손맛·zIndex 99996 계약 보존', () => {
    const reducedMotionStart = designCssSrc.lastIndexOf('@media (prefers-reduced-motion: reduce)');
    expect(reducedMotionStart).toBeGreaterThan(-1);
    const reducedMotionBlock = designCssSrc.slice(reducedMotionStart);

    for (const selector of [
      '.auth-face-scan-beam',
      '.auth-face-bracket-active',
      '.auth-ble-wave-ring',
      '.auth-qr-scan-beam',
      '.auth-tab-slider',
      '.kiosk-signup-num-key',
    ]) {
      expect(reducedMotionBlock).toContain(selector);
    }

    expect(memberAuthSrc).toContain('zIndex: 99996');
    expect(memberAuthSrc).not.toContain('zIndex: 999999');
  });

  it('MAV-06: KioskApp isPracticeBackdrop↔isMainShellBackdrop 최외곽 상호 배타 분리 및 레이아웃·시계 중복 차단 (B-01, M-04, L-02)', () => {
    expect(kioskAppSrc).toContain('const isPracticeBackdrop =');
    expect(kioskAppSrc).toContain('const isMainShellBackdrop =\n    !isPracticeBackdrop &&\n    (step === \'MAIN_DASHBOARD\' ||');
    expect(kioskAppSrc).toContain("((step === 'MEMBER_REGISTER' || step === 'MEMBER_AUTH') &&\n        purpose !== 'PURCHASE_PRODUCT')");
    expect(kioskAppSrc).toContain('!isPracticeBackdrop && (!isMainShellBackdrop ||');
    expect(kioskAppSrc).toContain('const isMainBackdropInert = isMainShellBackdrop && step !== \'MAIN_DASHBOARD\';');
    expect(kioskAppSrc).toContain('flex: isMainShellBackdrop ? 1 : undefined');
    expect(kioskAppSrc).toContain("height: isMainShellBackdrop ? 'auto' : '1920px'");
    expect(kioskAppSrc).toContain('aria-hidden={isMainBackdropInert || undefined}');
    expect(kioskAppSrc).toContain("pointerEvents: isMainBackdropInert ? 'none' : undefined");
  });
});
