import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  KIOSK_AUTO_FACE_GLOBAL_SUPPRESS_MS,
  KIOSK_AUTO_FACE_SAME_MEMBER_SUPPRESS_MS,
  shouldAcceptKioskProductShopAutoFace,
  type KioskProductShopAutoFaceGateState,
  type KioskWalkinFaceSignal,
} from '../kioskFlowPolicy';
import { ProductShop } from '../../components/ProductShop';

const BASE_NOW = 1_766_500_000_000;

function makeSignal(overrides: Partial<KioskWalkinFaceSignal> = {}): KioskWalkinFaceSignal {
  return {
    memberNo: 'M10001',
    deviceIp: '192.168.0.108',
    role: 'KIOSK',
    serialNo: 101,
    receivedAtMs: BASE_NOW + 1_000,
    ...overrides,
  };
}

function makeGate(
  overrides: Partial<KioskProductShopAutoFaceGateState> = {}
): KioskProductShopAutoFaceGateState {
  return {
    step: 'PRODUCT_SHOP',
    purpose: 'ALLOCATE_DAILY',
    enabled: true,
    hasAuthenticatedMember: false,
    isForegroundBlocked: false,
    isStoreClosed: false,
    isInFlight: false,
    boundFaceIp: '192.168.0.108',
    enteredShopAtMs: BASE_NOW,
    lastConsumedSerialNo: 0,
    suppressedUntilMs: 0,
    dismissedMemberNo: null,
    dismissedMemberUntilMs: 0,
    nowMs: BASE_NOW + 1_000,
    ...overrides,
  };
}

describe('shouldAcceptKioskProductShopAutoFace', () => {
  it('accepts fresh signal on PRODUCT_SHOP for both ALLOCATE_DAILY and PURCHASE_PRODUCT', () => {
    expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ purpose: 'ALLOCATE_DAILY' }))).toBe(true);
    expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ purpose: 'PURCHASE_PRODUCT' }))).toBe(true);
  });

  it('rejects non-PRODUCT_SHOP steps and unrelated purposes', () => {
    for (const step of ['MAIN_DASHBOARD', 'PAYMENT', 'PAR3_ALLOCATION', 'ASSET_SELECT', 'INTRO']) {
      expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ step }))).toBe(false);
    }
    for (const purpose of ['ALLOCATE_MEMBERSHIP', 'EXTEND_LOCKER', 'CHECKIN', 'MOVE_BAY', null, undefined]) {
      expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ purpose }))).toBe(false);
    }
  });

  it('rejects when disabled, already authenticated, foreground blocked, store closed, or in-flight', () => {
    expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ enabled: false }))).toBe(false);
    expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ hasAuthenticatedMember: true }))).toBe(false);
    expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ isForegroundBlocked: true }))).toBe(false);
    expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ isStoreClosed: true }))).toBe(false);
    expect(shouldAcceptKioskProductShopAutoFace(makeSignal(), makeGate({ isInFlight: true }))).toBe(false);
  });

  it('rejects stale pre-entry signal, duplicate serialNo, mismatched boundFaceIp, and non-KIOSK role without binding', () => {
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ receivedAtMs: BASE_NOW - 1 }),
        makeGate({ enteredShopAtMs: BASE_NOW })
      )
    ).toBe(false);
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ serialNo: 55 }),
        makeGate({ lastConsumedSerialNo: 55 })
      )
    ).toBe(false);
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ deviceIp: '192.168.0.199' }),
        makeGate({ boundFaceIp: '192.168.0.108' })
      )
    ).toBe(false);
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ role: 'GATE', deviceIp: '192.168.0.109' }),
        makeGate({ boundFaceIp: '' })
      )
    ).toBe(false);
  });

  it('enforces 15s global cooldown and 30s same-member cooldown after guest switch', () => {
    const dismissedAt = BASE_NOW + 2_000;
    const globalUntil = dismissedAt + KIOSK_AUTO_FACE_GLOBAL_SUPPRESS_MS;
    const sameMemberUntil = dismissedAt + KIOSK_AUTO_FACE_SAME_MEMBER_SUPPRESS_MS;

    // 10s later: blocked for everyone
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ memberNo: 'M99999', receivedAtMs: dismissedAt + 10_000 }),
        makeGate({
          suppressedUntilMs: globalUntil,
          dismissedMemberNo: 'M10001',
          dismissedMemberUntilMs: sameMemberUntil,
          nowMs: dismissedAt + 10_000,
        })
      )
    ).toBe(false);

    // 16s later: another member allowed, same member still blocked
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ memberNo: 'M99999', receivedAtMs: dismissedAt + 16_000 }),
        makeGate({
          suppressedUntilMs: globalUntil,
          dismissedMemberNo: 'M10001',
          dismissedMemberUntilMs: sameMemberUntil,
          nowMs: dismissedAt + 16_000,
        })
      )
    ).toBe(true);
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ memberNo: 'M10001', receivedAtMs: dismissedAt + 16_000 }),
        makeGate({
          suppressedUntilMs: globalUntil,
          dismissedMemberNo: 'M10001',
          dismissedMemberUntilMs: sameMemberUntil,
          nowMs: dismissedAt + 16_000,
        })
      )
    ).toBe(false);

    // 31s later: same member allowed again
    expect(
      shouldAcceptKioskProductShopAutoFace(
        makeSignal({ memberNo: 'M10001', receivedAtMs: dismissedAt + 31_000 }),
        makeGate({
          suppressedUntilMs: globalUntil,
          dismissedMemberNo: 'M10001',
          dismissedMemberUntilMs: sameMemberUntil,
          nowMs: dismissedAt + 31_000,
        })
      )
    ).toBe(true);
  });
});

describe('ProductShop auto-face UI rendering', () => {
  const sampleDailyProducts = [
    {
      prod_cd: 'D60',
      prod_nm: '일일 타석 60분',
      standard_price: 20000,
      sale_price: 20000,
      logic_type: 'DAILY',
      time_min: 60,
    },
  ];
  const sampleRetailProducts = [
    {
      prod_cd: 'P03',
      prod_nm: '1개월 정기 회원권',
      standard_price: 180000,
      sale_price: 180000,
      logic_type: 'MEMBERSHIP',
      days: 30,
    },
  ];

  it('shows switch-guest button and assignable pass banner on authenticated ALLOCATE_DAILY when passes > 0', () => {
    const html = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'ALLOCATE_DAILY',
        memberNo: 'M10001',
        memberName: '이종섭',
        initialProducts: sampleDailyProducts,
        assignablePassCountForBay: 2,
        onSwitchToGuest: () => {},
        onSwitchToMembershipAsset: () => {},
        onReauthenticate: () => {},
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(html).toContain('data-testid="product-shop-reauthenticate-btn"');
    expect(html).toContain('data-testid="product-shop-switch-guest-btn"');
    expect(html).toContain('비회원으로 전환');
    expect(html).toContain('data-testid="product-shop-use-membership-banner"');
    expect(html).toContain('보유 이용권 2건 사용 가능');
    expect(html).toContain('data-testid="product-shop-use-membership-btn"');
    expect(html).toContain('보유 이용권으로 배정');
  });

  it('hides assignable pass banner on ALLOCATE_DAILY when passes === 0', () => {
    const html = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'ALLOCATE_DAILY',
        memberNo: 'M10001',
        memberName: '이종섭',
        initialProducts: sampleDailyProducts,
        assignablePassCountForBay: 0,
        onSwitchToGuest: () => {},
        onSwitchToMembershipAsset: () => {},
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(html).toContain('data-testid="product-shop-switch-guest-btn"');
    expect(html).not.toContain('data-testid="product-shop-use-membership-banner"');
  });

  it('shows switch-guest button but never pass banner on authenticated PURCHASE_PRODUCT', () => {
    const html = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'PURCHASE_PRODUCT',
        memberNo: 'M10001',
        memberName: '이종섭',
        initialProducts: sampleRetailProducts,
        assignablePassCountForBay: 3,
        onSwitchToGuest: () => {},
        onSwitchToMembershipAsset: () => {},
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(html).toContain('data-testid="product-shop-switch-guest-btn"');
    expect(html).not.toContain('data-testid="product-shop-use-membership-banner"');
  });

  it('shows guest auto-face hint only when isAutoFaceActive=true and preserves default subtitle otherwise', () => {
    const activeDailyHtml = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'ALLOCATE_DAILY',
        initialProducts: sampleDailyProducts,
        isAutoFaceActive: true,
        onSwitchToGuest: () => {},
        onSwitchToMembershipAsset: () => {},
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(activeDailyHtml).toContain('data-testid="product-shop-auto-face-hint"');
    expect(activeDailyHtml).not.toContain('data-testid="product-shop-switch-guest-btn"');
    expect(activeDailyHtml).not.toContain('data-testid="product-shop-use-membership-banner"');

    const activePurchaseHtml = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'PURCHASE_PRODUCT',
        initialProducts: sampleRetailProducts,
        isAutoFaceActive: true,
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(activePurchaseHtml).toContain('data-testid="product-shop-auto-face-hint"');
    expect(activePurchaseHtml).toContain('회원 전용 상품·할인가가 자동으로 표시됩니다.');

    const defaultPurchaseHtml = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'PURCHASE_PRODUCT',
        initialProducts: sampleRetailProducts,
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(defaultPurchaseHtml).not.toContain('data-testid="product-shop-auto-face-hint"');
    expect(defaultPurchaseHtml).toContain('회원권·쿠폰은 결제 시 1회 회원 인증이 진행됩니다.');
  });
});

describe('KioskApp and ProductShop source contracts for PRODUCT_SHOP auto-face', () => {
  const kioskAppSrc = readFileSync(resolve(process.cwd(), 'src/KioskApp.tsx'), 'utf8');
  const productShopSrc = readFileSync(resolve(process.cwd(), 'src/components/ProductShop.tsx'), 'utf8');

  it('routes kiosk_face_detected for both PAR3_ALLOCATION and PRODUCT_SHOP and guards async lookup', () => {
    expect(kioskAppSrc).toContain("activeStep !== 'PAR3_ALLOCATION' && activeStep !== 'PRODUCT_SHOP'");
    expect(kioskAppSrc).toContain('setKioskProductShopFaceSignal(faceSignal)');
    expect(kioskAppSrc).toContain('shouldAcceptKioskProductShopAutoFace(');
    expect(kioskAppSrc).toContain('authSessionGenRef.current !== reqAuthGen');
    expect(kioskAppSrc).toContain("showAuthCenterHud(`${maskedName} 님`, '회원 인증 완료 · 회원 혜택 적용')");
    expect(kioskAppSrc).toContain('filterValidAssignableAssets(authMember, selectedBayForProductShop');
    expect(kioskAppSrc).toContain('handleProductShopSwitchToGuest');
    expect(kioskAppSrc).toContain('handleSwitchDailyShopToMembershipAsset');
    expect(kioskAppSrc).toContain('KIOSK_AUTO_FACE_GLOBAL_SUPPRESS_MS');
    expect(kioskAppSrc).toContain('KIOSK_AUTO_FACE_SAME_MEMBER_SUPPRESS_MS');
  });

  it('clears transient detail/cart/warning state when switching back to guest in ProductShop', () => {
    const idx = productShopSrc.indexOf('data-testid="product-shop-switch-guest-btn"');
    expect(idx).toBeGreaterThan(-1);
    const slice = productShopSrc.slice(idx, idx + 350);
    expect(slice).toContain('setDetailProductCd(null)');
    expect(slice).toContain('setCartItems([])');
    expect(slice).toContain('onSwitchToGuest()');
  });
});
