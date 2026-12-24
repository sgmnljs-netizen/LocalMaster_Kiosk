import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ACTIVE_IN_USE_CHECKIN_STATUSES,
  CheckinSelect,
  partitionCheckinReservations,
} from '../CheckinSelect';

describe('CheckinSelect empty state & active session separation', () => {
  it('separates active in-use statuses from actionable pre-booked reservations (case-insensitive)', () => {
    const items = [
      { res_id: 'R1', status_cd: 'USE' },
      { res_id: 'R2', status_cd: 'prepare' },
      { res_id: 'R3', status_cd: 'RUN' },
      { res_id: 'R4', status_cd: 'in_use' },
      { res_id: 'R5', status_cd: 'OCCUPIED' },
      { res_id: 'R6', status_cd: 'RSV' },
      { res_id: 'R7', status_cd: 'CONFIRMED' },
      { res_id: 'R8', status_cd: 'CHK' },
      { res_id: 'R9', status_cd: 'WAIT' },
    ];

    const { actionableReservations, activeSessions } = partitionCheckinReservations(items);

    expect(ACTIVE_IN_USE_CHECKIN_STATUSES).toEqual(['PREPARE', 'USE', 'RUN', 'IN_USE', 'OCCUPIED']);
    expect(activeSessions.map((r) => r.res_id)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5']);
    expect(actionableReservations.map((r) => r.res_id)).toEqual(['R6', 'R7', 'R8', 'R9']);
  });

  it('renders 40px empty headline and non-interactive active session info banner without reprint button', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../CheckinSelect.tsx'), 'utf-8');

    expect(src).toContain('actionableReservations.length === 0');
    expect(src).toContain('data-testid="checkin-empty-state"');
    expect(src).toContain('data-testid="checkin-empty-headline"');
    expect(src).toContain("fontSize: '40px'");
    expect(src).toContain('체크인할 사전 예약 내역이 없습니다.');
    expect(src).toContain('data-testid="checkin-active-session-info"');
    expect(src).toContain('배정표 재출력이 필요하시면 카운터 직원에게 문의해 주세요.');
    expect(src).toContain('{actionableReservations.map((res) => {');
    expect(src).not.toContain('{reservations.map((res) => {');

    // 빈 상태 분기 내부에 재출력 버튼이 없음을 확인
    const emptyStart = src.indexOf('actionableReservations.length === 0 ? (');
    const emptyEnd = src.indexOf('{renderActiveSessionInfoBanner(true)}', emptyStart);
    expect(emptyStart).toBeGreaterThan(-1);
    expect(emptyEnd).toBeGreaterThan(emptyStart);
    const emptySlice = src.slice(emptyStart, emptyEnd);
    expect(emptySlice).not.toContain('handleVerifyCheckin');
    expect(emptySlice).not.toContain('<Printer');
  });

  it('preserves initial static markup and reauthenticate trigger button', () => {
    const html = renderToStaticMarkup(
      React.createElement(CheckinSelect, {
        memberNo: 'M001',
        memberName: '홍길동',
        lang: 'KO',
        onCheckinSuccess: () => {},
        onCancel: () => {},
        onReauthenticate: () => {},
      })
    );
    expect(html).toContain('data-testid="checkin-reauthenticate-btn"');
    expect(html).toContain('사전 예약 타석 체크인');
  });

  it('keeps TeeboxMap active session compatibility via getMemberCheckinReservations intact', () => {
    const teeboxSrc = fs.readFileSync(path.resolve(__dirname, '../TeeboxMap.tsx'), 'utf-8');
    const apiSrc = fs.readFileSync(path.resolve(__dirname, '../../services/api.ts'), 'utf-8');

    expect(teeboxSrc).toContain('api.getMemberCheckinReservations');
    expect(teeboxSrc).toContain('USE: 1');
    expect(teeboxSrc).toContain('PREPARE: 2');
    expect(apiSrc).toContain("'PREPARE', 'USE'");
  });
});
