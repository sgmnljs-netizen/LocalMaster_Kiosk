import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  KIOSK_WEBCAM_LIVENESS_MAX_STRIKES,
  resolveKioskWebcamLivenessFallback,
} from '../../components/MemberAuth';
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
});
