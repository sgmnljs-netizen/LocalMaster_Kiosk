import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  shouldAllowDashboardCardTap,
  tryAcquireDashboardCardTap,
} from '../MainPage/KioskMainDashboard';

const dashboardSrc = fs.readFileSync(
  path.resolve(__dirname, '../MainPage/KioskMainDashboard.tsx'),
  'utf8'
);
const kioskAppSrc = fs.readFileSync(
  path.resolve(__dirname, '../../KioskApp.tsx'),
  'utf8'
);

describe('W3-1: KioskMainDashboard 배경 비활성(isBackdropInert) 복귀 시 따닥 디바운스 초기화 및 NTP 역행 방어', () => {
  it('1) 활성 상태에서 350ms 이내 연속 탭은 차단하되, NTP 시계 역행(nowMs < lastTapAtMs) 시 영구 잠금 없이 허용한다', () => {
    expect(shouldAllowDashboardCardTap(0, 1000)).toBe(true);
    expect(shouldAllowDashboardCardTap(1000, 1200)).toBe(false);
    expect(shouldAllowDashboardCardTap(1000, 1350)).toBe(true);
    // 시계 역행 방어: lastTapAtMs보다 과거 시각이 들어와도 영구 잠금되지 않아야 한다
    expect(shouldAllowDashboardCardTap(5000, 4000)).toBe(true);
  });

  it('2) isBackdropInert=true 동안에는 모든 카드 탭을 차단하고, 모달 복귀(디바운스 리셋) 직후 350ms 이내 새 메뉴 탭을 허용한다', () => {
    const tapRef = { current: 0 };

    // 회원가입 탭 (t=1000) -> 모달 진입으로 isBackdropInert=true 전환
    expect(tryAcquireDashboardCardTap(tapRef, 1000, false)).toBe(true);
    expect(tapRef.current).toBe(1000);

    // 배경 비활성 상태에서는 프로그래밍/버블링 클릭 차단
    expect(tryAcquireDashboardCardTap(tapRef, 2000, true)).toBe(false);

    // 회원가입 취소로 메인 복귀 시 effect에서 tapRef.current = 0 리셋 후 120ms 만에 회원권/상품 구매 탭
    tapRef.current = 0;
    expect(tryAcquireDashboardCardTap(tapRef, 1120, false)).toBe(true);
    expect(tapRef.current).toBe(1120);

    // 복귀 후 같은 화면에서 100ms 내 실제 따닥 연타는 여전히 차단
    expect(tryAcquireDashboardCardTap(tapRef, 1220, false)).toBe(false);
  });

  it('3) KioskMainDashboard는 isBackdropInert 전환 시 lastCardTapAtRef를 리셋하고 모든 카드 핸들러가 tryAcquireDashboardCardTap을 사용한다', () => {
    expect(dashboardSrc).toContain('isBackdropInert?: boolean');
    expect(dashboardSrc).toContain('lastCardTapAtRef.current = 0');
    expect(dashboardSrc).toContain('[isBackdropInert]');
    const acquireCalls = dashboardSrc.match(/tryAcquireDashboardCardTap\(/g) || [];
    expect(acquireCalls.length).toBeGreaterThanOrEqual(3);
  });

  it('4) KioskApp은 KioskMainDashboard에 모든 메인 상단 오버레이(모달·주차·설정·PIN·배급기·오류·무조작)를 포함한 isBackdropInert를 전달한다', () => {
    const propIdx = kioskAppSrc.indexOf('isBackdropInert={');
    expect(propIdx).toBeGreaterThan(-1);
    const propSlice = kioskAppSrc.slice(propIdx, propIdx + 360);
    expect(propSlice).toContain('isMainBackdropInert');
    expect(propSlice).toContain('isParkingPopupOpen');
    expect(propSlice).toContain('isSettingsOpen');
    expect(propSlice).toContain('isAdminPinOpen');
    expect(propSlice).toContain('showDispenserFlow');
    expect(propSlice).toContain('errorModal.isVisible');
    expect(propSlice).toContain('Boolean(errorMasterCard)');
    expect(propSlice).toContain('inactivityCountdown !== null');
  });
});
