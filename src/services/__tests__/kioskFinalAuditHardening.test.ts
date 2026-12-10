import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'fs';
import path from 'path';
import { PracticeSelect } from '../../components/PracticeSelect';
import { PaymentTerminal } from '../../components/PaymentTerminal';
import { buildMaskedName } from '../../components/MemberAuth';
import type { Bay } from '../../services/api';

const storageMap = new Map<string, string>();
if (typeof (globalThis as unknown as { localStorage?: unknown }).localStorage === 'undefined') {
  (globalThis as unknown as { localStorage: Record<string, unknown> }).localStorage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => storageMap.set(k, String(v)),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear(),
  };
}

const sampleBays: Bay[] = [
  {
    bay_no: 1,
    floor: '1F',
    floor_no: 1,
    status: 'AVAILABLE',
    is_active: true,
    hardware_status: 'NORMAL',
  } as Bay,
];

describe('[Final Deep Audit] DEFECT-01 ~ DEFECT-07 & LOW-02/03 회귀 방어 검증', () => {
  const kioskAppSrc = fs.readFileSync(
    path.resolve(__dirname, '../../KioskApp.tsx'),
    'utf-8'
  );
  const memberAuthSrc = fs.readFileSync(
    path.resolve(__dirname, '../../components/MemberAuth.tsx'),
    'utf-8'
  );
  const productShopSrc = fs.readFileSync(
    path.resolve(__dirname, '../../components/ProductShop.tsx'),
    'utf-8'
  );
  const par3Src = fs.readFileSync(
    path.resolve(__dirname, '../../components/Par3Allocation.tsx'),
    'utf-8'
  );

  it('DEFECT-01: closingPromptModal 4중 방어(zIndex 100000 · 하단바 숨김 · handleGoBack 정리 · Stale Closure 세대/타석 검증 · 미처리 승인 자동 망취소)를 유지한다', () => {
    // Layer 1: zIndex 100000 & KioskBottomBar 숨김
    expect(kioskAppSrc).toContain('data-testid="closing-prompt-modal"');
    expect(kioskAppSrc).toContain("position: 'fixed', inset: 0, zIndex: 100000");
    expect(kioskAppSrc).toContain('isVanBusy ||');
    expect(kioskAppSrc).toContain('paymentRetryStatus.active ||');
    expect(kioskAppSrc).toContain('Boolean(closingPromptModal?.isVisible)');
    expect(kioskAppSrc).toContain("(isMiddlewareOffline && storeOperationMode !== 'BALL_DISPENSER')");

    // Layer 2: handleGoBack PRODUCT_SHOP / ASSET_SELECT 진입 시 모달 파기 & 세대 증가
    const productShopBackIdx = kioskAppSrc.indexOf("} else if (step === 'PRODUCT_SHOP') {");
    const assetSelectBackIdx = kioskAppSrc.indexOf("} else if (step === 'ASSET_SELECT') {", productShopBackIdx);
    const paymentBackIdx = kioskAppSrc.indexOf("} else if (step === 'PAYMENT') {", assetSelectBackIdx);
    const productShopBackSlice = kioskAppSrc.slice(productShopBackIdx, assetSelectBackIdx);
    const assetSelectBackSlice = kioskAppSrc.slice(assetSelectBackIdx, paymentBackIdx);

    expect(productShopBackSlice).toContain('setClosingPromptModal(null);');
    expect(productShopBackSlice).toContain('authSessionGenRef.current += 1;');
    expect(assetSelectBackSlice).toContain('setClosingPromptModal(null);');
    expect(assetSelectBackSlice).toContain('authSessionGenRef.current += 1;');

    // Layer 3: 4개 closingPromptModal 생성부 모두 promptAuthGen 세대 캡처 & 확인 시 검증
    const promptAuthGenMatches = kioskAppSrc.match(/const promptAuthGen = authSessionGenRef\.current;/g) || [];
    expect(promptAuthGenMatches.length).toBeGreaterThanOrEqual(4);
    const promptGuardMatches = kioskAppSrc.match(/authSessionGenRef\.current !== promptAuthGen/g) || [];
    expect(promptGuardMatches.length).toBeGreaterThanOrEqual(4);

    // Layer 4: handlePaymentCompleted 말미 미처리 승인 건 Fail-Closed 자동 망취소
    expect(kioskAppSrc).toContain('[PAYMENT_ORPHAN_GUARD]');
    const orphanGuardIdx = kioskAppSrc.indexOf('if (!hasCustomModal) {');
    const orphanSlice = kioskAppSrc.slice(orphanGuardIdx, orphanGuardIdx + 1350);
    expect(orphanSlice).toContain('await executeAutoReversal(');
    expect(orphanSlice).toContain('return false;');
  });

  it('DEFECT-02: MemberAuth.onAuthError는 수동 부분 초기화 대신 resetKioskSessionState(MAIN_DASHBOARD)를 원자 호출한다', () => {
    const authErrorIdx = kioskAppSrc.indexOf('onAuthError={(code, detail) => {');
    expect(authErrorIdx).toBeGreaterThan(0);
    const authErrorSlice = kioskAppSrc.slice(authErrorIdx, authErrorIdx + 450);
    expect(authErrorSlice).toContain("resetKioskSessionState('MAIN_DASHBOARD');");
    const resetPos = authErrorSlice.indexOf("resetKioskSessionState('MAIN_DASHBOARD');");
    const errorCardPos = authErrorSlice.indexOf('setErrorMasterCard({');
    expect(resetPos).toBeLessThan(errorCardPos);
  });

  it('DEFECT-04: PracticeSelect 세션 유지 배너(마스킹 이름 + [세션 종료])·15초 단축 타이머·복귀 시 자동 선선택 억제를 보장한다', () => {
    const htmlWithSession = renderToStaticMarkup(
      React.createElement(PracticeSelect, {
        bays: sampleBays,
        lang: 'KO',
        activeMemberDisplayName: '홍*동',
        onClearActiveSession: vi.fn(),
        onBaySelected: vi.fn(),
        onCancel: vi.fn(),
        onRefreshBays: vi.fn(),
      })
    );
    expect(htmlWithSession).toContain('data-testid="practice-active-session-banner"');
    expect(htmlWithSession).toContain('홍*동 님 · 다른 타석을 선택해 주세요');
    expect(htmlWithSession).toContain('15초 무조작 자동 종료');
    expect(htmlWithSession).toContain('data-testid="practice-clear-session-btn"');
    expect(htmlWithSession).not.toContain('홍길동');

    const htmlWithoutSession = renderToStaticMarkup(
      React.createElement(PracticeSelect, {
        bays: sampleBays,
        lang: 'KO',
        activeMemberDisplayName: null,
        onBaySelected: vi.fn(),
        onCancel: vi.fn(),
        onRefreshBays: vi.fn(),
      })
    );
    expect(htmlWithoutSession).not.toContain('data-testid="practice-active-session-banner"');

    // KioskApp 15초 단축 타이머 & onChangeBay 복귀 자동 선선택 억제 검증
    expect(kioskAppSrc).toContain('hasActivePreservedPracticeSession\n          ? 15000');
    expect(kioskAppSrc).toContain('autoSelectSingleAsset: false,');
  });

  it('DEFECT-05: PaymentTerminal 인증 헤더는 평문 ({memberNo})·실명을 노출하지 않으며 MemberAuth는 maskDisplayName으로 일원화된다', () => {
    const html = renderToStaticMarkup(
      React.createElement(PaymentTerminal, {
        productName: '일일 타석권 60분',
        amount: 20000,
        memberNo: 'M998877',
        memberName: '홍길동',
        onPaymentSuccess: vi.fn(),
        onCancel: vi.fn(),
      })
    );
    expect(html).toContain('홍*동 님');
    expect(html).not.toContain('홍길동');
    expect(html).not.toContain('(M998877)');

    expect(buildMaskedName('홍길동')).toBe('홍*동');
    expect(buildMaskedName('')).toBe('');
    expect(memberAuthSrc).toContain("maskDisplayName(detectedMember.masked_name || detectedMember.member_name, '회원')");
    expect(memberAuthSrc).not.toContain('|| detectedMember.member_name]');
  });

  it('DEFECT-06: handleAssetSelected는 hwState.isBlocked 비동기 해제/조회 이전에 isAllocatingRef 뮤텍스를 선점한다', () => {
    const fnIdx = kioskAppSrc.indexOf('const handleAssetSelected = async');
    expect(fnIdx).toBeGreaterThan(0);
    const fnSlice = kioskAppSrc.slice(fnIdx, fnIdx + 1200);
    const lockPos = fnSlice.indexOf('isAllocatingRef.current = true;');
    const hwPos = fnSlice.indexOf('evaluateBayHardwareState(targetCheckBay)');
    expect(lockPos).toBeGreaterThan(0);
    expect(hwPos).toBeGreaterThan(lockPos);
  });

  it('LOW-02 / LOW-03: ProductShop 일일권 빈 상태 전용 문구 및 Par3Allocation 마크다운 별표 제거를 확인한다', () => {
    expect(productShopSrc).toContain('현재 선택 가능한 일일 타석권 상품이 없습니다.');
    expect(par3Src).not.toContain('**결제 예정 요금이 ₩0**');
    expect(par3Src).toContain('>결제 예정 요금이 ₩0</strong>');
  });
});
