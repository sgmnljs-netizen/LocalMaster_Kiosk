import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SETTINGS_MODAL_PATH = path.resolve(__dirname, '../../components/KioskSettingsModal.tsx');

describe('[W2] KioskSettingsModal 음성테스트 정리 및 비동기 Ref 뮤텍스·세션 세대 가드', () => {
  const readSource = () => fs.readFileSync(SETTINGS_MODAL_PATH, 'utf-8');

  it('모달 닫기(isOpen 변경) 및 언마운트 클린업에서 활성 TTS 테스트 음성(cancelTestVoiceRef)을 반드시 중단해야 한다', () => {
    const src = readSource();
    const matches = src.match(/cancelTestVoiceRef\.current\?\.\(\)/g) || [];
    // 재생 직전 1회 + 언마운트 클린업 1회 + isOpen 전환 클린업 1회 이상
    expect(matches.length).toBeGreaterThanOrEqual(3);
  });

  it('handlePingVcat은 동기 ref 뮤텍스·AbortController 취소 및 isMountedRef/openSessionIdRef 세션 세대 가드를 적용해야 한다', () => {
    const src = readSource();
    const start = src.indexOf('const handlePingVcat = async');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('const handleCheckPrinterHealth', start);
    expect(end).toBeGreaterThan(start);
    const slice = src.slice(start, end);

    expect(slice).toContain('pingInFlightRef');
    expect(slice).toContain('openSessionIdRef');
    expect(slice).toContain('isMountedRef');
  });

  it('handleControlKioskApp은 동기 ref 뮤텍스(appControlInFlightRef)와 세션/마운트 가드로 재실행·종료 연타를 차단해야 한다', () => {
    const src = readSource();
    const start = src.indexOf('const handleControlKioskApp = async');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('return (', start);
    expect(end).toBeGreaterThan(start);
    const slice = src.slice(start, end);

    expect(slice).toContain('appControlInFlightRef');
    expect(slice).toContain('isMountedRef');
    expect(slice).toContain('openSessionIdRef');
  });

  it('서버 기기정보 자동 불러오기(bootstrapLocalKioskSettings)는 동기 ref 뮤텍스(bootstrapInFlightRef) 및 세션 세대 가드로 stale 폼 덮어쓰기를 차단해야 한다', () => {
    const src = readSource();
    const start = src.indexOf('data-testid="settings-auto-bootstrap-btn"');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf('서버 기기정보 자동 불러오기', start);
    expect(end).toBeGreaterThan(start);
    const slice = src.slice(start, end);

    expect(slice).toContain('bootstrapInFlightRef');
    expect(slice).toContain('openSessionIdRef');
    expect(slice).toContain('isMountedRef');
  });
});
