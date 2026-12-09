import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  allocateKioskCartDiscounts,
  buildAutoFallbackKioskDisplayCategories,
  canAddProductToKioskCart,
  canAllocatePracticeBayImmediately,
  clampKioskProductOrderQty,
  evaluateLockerRenewalWindow,
  extractProductAllowedCategories,
  isKioskChannelProduct,
  isKioskGuestPurchasableProduct,
  isKioskLockerExtensionProduct,
  isKioskRetailStoreProduct,
  reconcileKioskCartWithProducts,
  requiresMemberAuthForKioskProduct,
  resolveKioskProductImageUrl,
  resolveKioskProductMaxOrderQty,
  resolveLockerExtendDays,
  resolveProductRestrictedGender,
  summarizeKioskCart,
} from '../kioskPurchaseEligibility';
import { normalizeTargetGenderLabel } from '../kioskProductSpecSummary';
import { ProductShop, resolveProductShopDisplayCatalog } from '../../components/ProductShop';
import { PurchaseCompleteModal } from '../../components/PurchaseCompleteModal';
import { api } from '../../services/api';
import { kioskEscPosPrinter } from '../../services/printer/escpos_printer';

describe('isKioskChannelProduct (P0 sales_channels & display_channel SSOT)', () => {
  it('blocks soft-deleted or inactive products', () => {
    expect(isKioskChannelProduct(null)).toBe(false);
    expect(
      isKioskChannelProduct({
        use_yn: 'Y',
        deleted_at: 1710000000,
        meta_data: { sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(false);
    expect(
      isKioskChannelProduct({
        use_yn: 'N',
        deleted_at: 0,
        meta_data: { sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(false);
  });

  it('respects meta_data.sales_channels array and comma-separated string', () => {
    expect(
      isKioskChannelProduct({
        meta_data: { sales_channels: ['POS', 'MOBILE'] },
      })
    ).toBe(false);
    expect(
      isKioskChannelProduct({
        meta_data: '{"sales_channels": "POS, MOBILE"}',
      })
    ).toBe(false);
    expect(
      isKioskChannelProduct({
        meta_data: { sales_channels: ['POS', 'KIOSK'] },
        access_rules: { display_channel: ['POS'] },
      })
    ).toBe(true);
  });

  it('falls back to access_rules.display_channel when meta_data.sales_channels is absent', () => {
    expect(
      isKioskChannelProduct({
        meta_data: {},
        access_rules: { display_channel: ['POS'] },
      })
    ).toBe(false);
    expect(
      isKioskChannelProduct({
        meta_data: {},
        access_rules: { display_channel: ['POS', 'KIOSK'] },
      })
    ).toBe(true);
  });

  it('treats Admin UI metadata without sales_channels as POS-only (matching Admin UI default)', () => {
    expect(
      isKioskChannelProduct({
        meta_data: { pos_button: { color: '#3b82f6' }, short_nm: '쿠폰10회' },
        access_rules: {},
      })
    ).toBe(false);
  });

  it('allows plain test/legacy products with no channel metadata', () => {
    expect(isKioskChannelProduct({ use_yn: 'Y' })).toBe(true);
  });

  it('blocks open-price (is_price_open=true), out-of-stock (is_stock_managed), and closed group lessons (OPT-2 / OPT-3)', () => {
    expect(
      isKioskChannelProduct({
        use_yn: 'Y',
        meta_data: { sales_channels: ['POS', 'KIOSK'], is_price_open: true },
      })
    ).toBe(false);

    expect(
      isKioskChannelProduct({
        use_yn: 'Y',
        is_stock_managed: true,
        is_bundle: false,
        current_stock: 0,
        meta_data: { sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(false);

    expect(
      isKioskChannelProduct({
        use_yn: 'Y',
        logic_type: 'LESSON',
        group_status: 'CLOSED',
        meta_data: { sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(false);
  });
});

describe('canAllocatePracticeBayImmediately', () => {
  it('allows active practice bay membership starting today', () => {
    expect(
      canAllocatePracticeBayImmediately(
        {
          purchaseType: 'MEMBERSHIP',
          memberNo: 'M001',
          logicType: 'PERIOD',
          productName: '타석 정기권 1개월',
          startDate: '2026-11-05',
          allowedCategories: extractProductAllowedCategories({
            prod_nm: '타석 정기권 1개월',
            logic_type: 'PERIOD',
            access_rules: { allowed_zones: ['ZONE_1F'] },
          }),
        },
        '20261105'
      )
    ).toBe(true);
  });

  it('allows COMPLEX bundle containing practice bay asset and blocks locker-only or retail/future-dated items (BUG-M5)', () => {
    expect(
      canAllocatePracticeBayImmediately(
        {
          purchaseType: 'MEMBERSHIP',
          memberNo: 'M001',
          itemId: 101,
          logicType: 'COMPLEX',
          productName: 'VIP 타석+레슨 패키지',
          startDate: '2026-11-05',
          bundleSummary: ['타석 3개월권', '개인레슨 10회'],
        },
        '20261105'
      )
    ).toBe(true);

    expect(
      canAllocatePracticeBayImmediately(
        {
          purchaseType: 'MEMBERSHIP',
          memberNo: 'M001',
          itemId: null,
          logicType: 'COMPLEX',
          productName: '물품 패키지',
          startDate: '2026-11-05',
        },
        '20261105'
      )
    ).toBe(false);

    expect(
      canAllocatePracticeBayImmediately(
        {
          purchaseType: 'MEMBERSHIP',
          memberNo: 'M001',
          logicType: 'PERIOD',
          productName: '타석 정기권 1개월 (연장)',
          startDate: '2026-12-01',
        },
        '20261105'
      )
    ).toBe(false);
  });
});

describe('P1-3 Kiosk Locker Extension Eligibility & Early Renewal Window', () => {
  it('excludes PARKING, STORAGE, DEPOSIT, and is_deposit RENTAL products while preserving legacy LOCKER products', () => {
    expect(
      isKioskLockerExtensionProduct({
        prod_cd: 'RNT-LOCKER-1M',
        prod_nm: '라카 1개월',
        logic_type: 'RENTAL',
        meta_data: null,
      })
    ).toBe(true);

    expect(
      isKioskLockerExtensionProduct({
        prod_cd: 'RNT-LOCKER-3M',
        prod_nm: '사물함 3개월',
        logic_type: 'RENTAL',
        meta_data: { sub_type: 'LOCKER', sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(true);

    expect(
      isKioskLockerExtensionProduct({
        prod_cd: 'RNT-PARK-1M',
        prod_nm: '정기 주차권 1개월',
        logic_type: 'RENTAL',
        meta_data: { sub_type: 'PARKING', sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(false);

    expect(
      isKioskLockerExtensionProduct({
        prod_cd: 'RNT-STOR-1M',
        prod_nm: '골프백 보관함 1개월',
        logic_type: 'RENTAL',
        meta_data: { sub_type: 'STORAGE', sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(false);

    expect(
      isKioskLockerExtensionProduct({
        prod_cd: 'RNT-DEP-01',
        prod_nm: '라카 보증금',
        logic_type: 'RENTAL',
        meta_data: { is_deposit: true, sales_channels: ['POS', 'KIOSK'] },
      })
    ).toBe(false);

    expect(
      isKioskLockerExtensionProduct({
        prod_cd: 'RNT-LEGACY-PARK',
        prod_nm: '월 정기주차 등록권',
        logic_type: 'RENTAL',
        meta_data: null,
      })
    ).toBe(false);
  });

  it('resolves locker extension days from days or access_rules.period_count/period_type fallback', () => {
    expect(resolveLockerExtendDays({ days: 90 })).toBe(90);
    expect(
      resolveLockerExtendDays({
        days: null,
        access_rules: { period_type: 'MONTH', period_count: 3 },
      })
    ).toBe(90);
    expect(
      resolveLockerExtendDays({
        days: 0,
        access_rules: '{"period_type":"DAY","period_count":45}',
      })
    ).toBe(45);
    expect(resolveLockerExtendDays({})).toBe(30);
  });

  it('evaluates early renewal window (access_rules.renewal_available_days) for active and expired lockers', () => {
    const prodWith15DayWindow = {
      prod_cd: 'LC-1M',
      prod_nm: '라카 1개월 연장',
      access_rules: { renewal_available_days: 15 },
    };

    // D-25 (> 15): blocked with badge and reason message
    const d25 = evaluateLockerRenewalWindow(prodWith15DayWindow, 25, 'ko');
    expect(d25.canRenewNow).toBe(false);
    expect(d25.renewalAvailableDays).toBe(15);
    expect(d25.badgeText).toContain('만료 15일 전부터 연장 가능');
    expect(d25.reasonMessage).toContain('잔여: 25일');

    // D-5 (<= 15): allowed
    const d5 = evaluateLockerRenewalWindow(prodWith15DayWindow, 5, 'ko');
    expect(d5.canRenewNow).toBe(true);
    expect(d5.renewalAvailableDays).toBe(15);
    expect(d5.badgeText).toBeNull();

    // Expired in grace period (D-(-2)): allowed
    const expiredGrace = evaluateLockerRenewalWindow(prodWith15DayWindow, -2, 'ko');
    expect(expiredGrace.canRenewNow).toBe(true);
  });

  it('classifies guest-purchasable RETAIL items vs member-auth-required asset items strictly', () => {
    expect(isKioskGuestPurchasableProduct({ logic_type: 'RETAIL' })).toBe(true);
    expect(isKioskGuestPurchasableProduct({ logic_type: 'GOODS' })).toBe(true);
    expect(isKioskGuestPurchasableProduct({ logic_type: 'FNB' })).toBe(true);
    expect(requiresMemberAuthForKioskProduct({ logic_type: 'RETAIL' })).toBe(false);

    // 회원 자산·번들·성별 제한 상품은 Fail-Closed로 회원 인증 강제
    for (const prod of [
      { logic_type: 'PERIOD' },
      { logic_type: 'MEMBERSHIP' },
      { logic_type: 'COUNT' },
      { logic_type: 'TIME' },
      { logic_type: 'LESSON' },
      { logic_type: 'COMPLEX' },
      { logic_type: 'DAILY' },
      { logic_type: 'RENTAL' },
      { logic_type: 'RETAIL', is_bundle: true },
      { logic_type: 'RETAIL', target_gender: 'F' },
      { logic_type: 'RETAIL', access_rules: { restricted_gender: 'MALE' } },
      // H1 회귀 가드: DB 기본값 target_gender='ALL'(truthy)과 access_rules.restricted_gender 동시 존재 시 단락 방지
      { logic_type: 'RETAIL', target_gender: 'ALL', access_rules: { restricted_gender: 'FEMALE' } },
      { logic_type: 'RETAIL', target_gender: 'ALL', rules_detail: { restricted_gender: 'M' } },
    ]) {
      expect(isKioskGuestPurchasableProduct(prod)).toBe(false);
      expect(requiresMemberAuthForKioskProduct(prod)).toBe(true);
    }

    expect(
      resolveProductRestrictedGender({
        target_gender: 'ALL',
        access_rules: { restricted_gender: 'FEMALE' },
      })
    ).toBe('F');
    expect(
      normalizeTargetGenderLabel({
        prod_cd: 'G_FEMALE',
        prod_nm: '여성용 장갑',
        standard_price: 25000,
        logic_type: 'RETAIL',
        target_gender: 'ALL',
        access_rules: { restricted_gender: 'FEMALE' },
      }).code
    ).toBe('F');
  });

  it('prevents unplaced product leak when real store POS display_categories exist but have 0 non-daily tabs (H2)', () => {
    const dailyProd = { prod_cd: 'D01', prod_nm: '일일 타석 60분', standard_price: 20000, logic_type: 'DAILY' };
    const unplacedMembership = { prod_cd: 'P03', prod_nm: '미배치 회원권', standard_price: 180000, logic_type: 'MEMBERSHIP' };
    const unplacedRetail = { prod_cd: 'G01', prod_nm: '미배치 골프장갑', standard_price: 25000, logic_type: 'RETAIL' };
    const nonDailyFilter = (p: { logic_type?: string }) =>
      String(p.logic_type || '').toUpperCase() !== 'DAILY' &&
      String(p.logic_type || '').toUpperCase() !== 'RENTAL';

    // 실매장: 일일타석 탭만 KIOSK ON (categories.length === 1) -> 미배치 회원권/장갑 노출 금지
    const realStoreRes = resolveProductShopDisplayCatalog({
      categories: [{ category_id: 10, name: '일일타석', sort_order: 1, items: [dailyProd] }],
      products: [dailyProd, unplacedMembership, unplacedRetail],
      isDailyMode: false,
      nonDailyFilter,
    });
    expect(realStoreRes.hasServerDisplayCategories).toBe(true);
    expect(realStoreRes.displayCategories).toHaveLength(0);

    // 데모/미설정 매장: categories === [] -> logic_type 기반 자동 유형 탭 생성
    const demoRes = resolveProductShopDisplayCatalog({
      categories: [],
      products: [dailyProd, unplacedMembership, unplacedRetail],
      isDailyMode: false,
      nonDailyFilter,
    });
    expect(demoRes.hasServerDisplayCategories).toBe(false);
    expect(demoRes.displayCategories.map((c) => c.name)).toEqual(['회원권', '기타 상품']);
  });

  it('builds auto-fallback display category tabs cleanly by logic_type for demo/unconfigured stores', () => {
    const cats = buildAutoFallbackKioskDisplayCategories([
      { prod_cd: 'P03', logic_type: 'MEMBERSHIP' },
      { prod_cd: 'C01', logic_type: 'COUNT' },
      { prod_cd: 'C02', logic_type: 'TIME' },
      { prod_cd: 'G01', logic_type: 'RETAIL' },
    ]);
    expect(cats.map((c) => c.name)).toEqual(['회원권', '쿠폰 · 횟수권', '기타 상품']);
    expect(cats[0].items.map((i) => i.prod_cd)).toEqual(['P03']);
    expect(cats[1].items.map((i) => i.prod_cd)).toEqual(['C01', 'C02']);
    expect(cats[2].items.map((i) => i.prod_cd)).toEqual(['G01']);
  });

  it('renders guest vs member badges in ProductShop and hides validity period for guest RETAIL in PurchaseCompleteModal', () => {
    const shopHtml = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'PURCHASE_PRODUCT',
        initialProducts: [
          { prod_cd: 'P03', prod_nm: '1개월 정기 회원권', standard_price: 180000, sale_price: 180000, logic_type: 'MEMBERSHIP', days: 30 },
          { prod_cd: 'G01', prod_nm: '프리미엄 양피 골프장갑', standard_price: 25000, sale_price: 25000, logic_type: 'RETAIL' },
        ],
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(shopHtml).toContain('회원권 · 쿠폰 · 상품 구매');
    expect(shopHtml).toContain('비회원 구매 가능');
    expect(shopHtml).toContain('회원 인증 필요');
    expect(shopHtml).toContain('선택 및 결제');
    // 2열 슬림 카드 검증: 영문 장식 제거, data-card-variant="pass-slim", 버튼 내 가격 중복 제거
    expect(shopHtml).toContain('data-card-variant="pass-slim"');
    expect(shopHtml).not.toContain('VIP MEMBERSHIP');
    expect(shopHtml).not.toContain('180,000원 선택 및 결제');
    expect(shopHtml).toContain('180,000원');

    const completeHtml = renderToStaticMarkup(
      React.createElement(PurchaseCompleteModal, {
        purchaseInfo: {
          memberNo: 'GUEST',
          memberName: '비회원 고객',
          productName: '프리미엄 양피 골프장갑',
          amount: 25000,
          apprNo: '12345678',
          tradeDate: '2026-12-08 14:20:00',
          purchaseType: 'PRODUCT',
          logicType: 'RETAIL',
        },
        onClose: () => {},
      })
    );
    expect(completeHtml).toContain('비회원 고객');
    expect(completeHtml).not.toContain('비*원');
    expect(completeHtml).not.toContain('유효 기간');
  });

  it('forwards optional member_no query param in api.verifyCoupon for server-side ownership pre-check (H3)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        coupon_no: 'CPN-MEM-001',
        coupon_nm: '회원 전용 할인',
        benefit_type: 'FIX',
        benefit_val: 3000,
      }),
    } as Response);

    try {
      await api.verifyCoupon('CPN-MEM-001', 'GUEST');
      expect(String(fetchSpy.mock.calls[0]?.[0] || '')).toMatch(
        /\/api\/marketing\/coupons\/verify\/CPN-MEM-001\?member_no=GUEST$/
      );

      await api.verifyCoupon('CPN-MEM-001', 'M1001');
      expect(String(fetchSpy.mock.calls[1]?.[0] || '')).toMatch(
        /\/api\/marketing\/coupons\/verify\/CPN-MEM-001\?member_no=M1001$/
      );

      await api.verifyCoupon('CPN-MEM-001');
      expect(String(fetchSpy.mock.calls[2]?.[0] || '')).toMatch(
        /\/api\/marketing\/coupons\/verify\/CPN-MEM-001$/
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('resolves retail product images, stock quantity clamps, visual store cards, and multi-quantity completion modal', () => {
    expect(
      resolveKioskProductImageUrl(
        { meta_data: { images: ['/static/offline_sync_queue/products/ball.jpg'] } },
        'http://localhost:8000/api'
      )
    ).toBe('http://localhost:8000/static/offline_sync_queue/products/ball.jpg');
    expect(resolveKioskProductImageUrl({ image_url: './demo-products/golfballs.jpg' }, 'http://localhost:8000/api')).toBe(
      './demo-products/golfballs.jpg'
    );
    expect(resolveKioskProductImageUrl({ meta_data: {} })).toBeNull();

    expect(isKioskRetailStoreProduct({ logic_type: 'FNB' })).toBe(true);
    expect(isKioskRetailStoreProduct({ logic_type: 'RETAIL', target_gender: 'F' })).toBe(true);
    expect(isKioskRetailStoreProduct({ logic_type: 'MEMBERSHIP' })).toBe(false);

    expect(resolveKioskProductMaxOrderQty({ logic_type: 'RETAIL', is_stock_managed: true, current_stock: 3 })).toBe(3);
    expect(resolveKioskProductMaxOrderQty({ logic_type: 'RETAIL', is_stock_managed: true, current_stock: 0 })).toBe(0);
    expect(resolveKioskProductMaxOrderQty({ logic_type: 'MEMBERSHIP' })).toBe(1);
    expect(clampKioskProductOrderQty({ logic_type: 'RETAIL', is_stock_managed: true, current_stock: 3 }, 10)).toBe(3);
    expect(clampKioskProductOrderQty({ logic_type: 'RETAIL', is_stock_managed: true, current_stock: 0 }, 1)).toBe(0);

    const retailShopHtml = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'PURCHASE_PRODUCT',
        initialProducts: [
          {
            prod_cd: 'G02',
            prod_nm: '프로 투어 골프공 (1슬리브)',
            standard_price: 18000,
            sale_price: 18000,
            logic_type: 'RETAIL',
            image_url: './demo-products/golfballs.jpg',
            is_stock_managed: true,
            current_stock: 3,
          },
          {
            prod_cd: 'G03',
            prod_nm: '아이스 아메리카노',
            standard_price: 4500,
            sale_price: 4500,
            logic_type: 'FNB',
            image_url: './demo-products/americano.jpg',
          },
        ],
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(retailShopHtml).toContain('data-card-variant="retail-store"');
    expect(retailShopHtml).toContain('data-testid="retail-store-4col-grid"');
    expect(retailShopHtml).toContain('data-testid="retail-cart-dock"');
    expect(retailShopHtml).toContain('./demo-products/golfballs.jpg');
    expect(retailShopHtml).toContain('품절 임박 · 3개');
    expect(retailShopHtml).toContain('판매가');
    expect(retailShopHtml).toContain('qty-inc-G02');
    expect(retailShopHtml).not.toContain('이용요금');
    expect(retailShopHtml).toContain('카운터에서 수령');

    // 회원권 탭(비현물 전용)에서는 하단 장바구니 도크가 노출되지 않음
    const membershipOnlyHtml = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'PURCHASE_PRODUCT',
        initialProducts: [
          { prod_cd: 'P03', prod_nm: '1개월 정기 회원권', standard_price: 180000, sale_price: 180000, logic_type: 'MEMBERSHIP', days: 30 },
        ],
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(membershipOnlyHtml).not.toContain('data-testid="retail-cart-dock"');

    // 장바구니 헬퍼: 사업자(TID) 혼입 · 재고 한도 차단 및 요약 검증
    const prodBalls = {
      prod_cd: 'G02',
      prod_nm: '프로 투어 골프공 (1슬리브)',
      standard_price: 18000,
      sale_price: 18000,
      logic_type: 'RETAIL',
      is_stock_managed: true,
      current_stock: 2,
      business_merchant_id: 'MAIN',
    };
    const prodCoffee = {
      prod_cd: 'G03',
      prod_nm: '아이스 아메리카노',
      standard_price: 4500,
      sale_price: 4500,
      logic_type: 'FNB',
      business_merchant_id: 'MAIN',
    };
    const prodSubMerchant = {
      prod_cd: 'G_SUB',
      prod_nm: '별도사업자 라떼',
      standard_price: 5000,
      sale_price: 5000,
      logic_type: 'FNB',
      business_merchant_id: 'SUB_CAFE',
    };
    expect(canAddProductToKioskCart([{ product: prodBalls, quantity: 2 }], prodBalls).reason).toBe('MAX_STOCK');
    expect(canAddProductToKioskCart([{ product: prodBalls, quantity: 1 }], prodSubMerchant).reason).toBe('MERCHANT_MISMATCH');
    expect(canAddProductToKioskCart([{ product: prodBalls, quantity: 1 }], prodCoffee).allowed).toBe(true);

    const summary = summarizeKioskCart([
      { product: prodBalls, quantity: 2 },
      { product: prodCoffee, quantity: 1 },
    ]);
    expect(summary.totalQty).toBe(3);
    expect(summary.totalBaseAmount).toBe(40500);
    expect(summary.summaryProductName).toBe('프로 투어 골프공 (1슬리브) 외 1건');
    expect(summary.requiresMemberAuth).toBe(false);

    // 장바구니 다품목 완료 모달 렌더링 검증
    const multiCartCompleteHtml = renderToStaticMarkup(
      React.createElement(PurchaseCompleteModal, {
        purchaseInfo: {
          memberNo: 'GUEST',
          memberName: '비회원 고객',
          productName: '프로 투어 골프공 (1슬리브) 외 1건',
          quantity: 3,
          amount: 40500,
          originalAmount: 40500,
          apprNo: '99887766',
          tradeDate: '2026-12-08 16:35:00',
          purchaseType: 'PRODUCT',
          logicType: 'RETAIL',
          cartItems: [
            { name: '프로 투어 골프공 (1슬리브)', quantity: 2, unitPrice: 18000 },
            { name: '아이스 아메리카노', quantity: 1, unitPrice: 4500 },
          ],
        },
        onClose: () => {},
      })
    );
    expect(multiCartCompleteHtml).toContain('data-testid="purchase-complete-cart-lines"');
    expect(multiCartCompleteHtml).toContain('(총 3개)');
    expect(multiCartCompleteHtml).toContain('아이스 아메리카노');
    expect(multiCartCompleteHtml).toContain('kiosk-receipt-ask-pulse-btn');
    expect(multiCartCompleteHtml).toContain('2026.12.08 16:35:00');
    expect(multiCartCompleteHtml).not.toContain('유효 기간');

    // ISO 타임존 포함 tradeDate도 가독성 포맷(YYYY.MM.DD HH:mm:ss)으로 표시
    const isoDateCompleteHtml = renderToStaticMarkup(
      React.createElement(PurchaseCompleteModal, {
        purchaseInfo: {
          memberNo: 'GUEST',
          memberName: '비회원 고객',
          productName: '스포츠 이온음료 (500ml)',
          quantity: 2,
          unitPrice: 2500,
          amount: 5000,
          originalAmount: 5000,
          apprNo: '89906855',
          tradeDate: '2026-12-08T18:57:59+09:00',
          purchaseType: 'PRODUCT',
          logicType: 'FNB',
        },
        onClose: () => {},
      })
    );
    expect(isoDateCompleteHtml).toContain('2026.12.08 18:57:59');
    expect(isoDateCompleteHtml).not.toContain('T18:57:59+09:00');

    const multiQtyCompleteHtml = renderToStaticMarkup(
      React.createElement(PurchaseCompleteModal, {
        purchaseInfo: {
          memberNo: 'GUEST',
          memberName: '비회원 고객',
          productName: '프로 투어 골프공 (1슬리브)',
          quantity: 2,
          unitPrice: 18000,
          amount: 36000,
          originalAmount: 36000,
          apprNo: '87654321',
          tradeDate: '2026-12-08 16:20:00',
          purchaseType: 'PRODUCT',
          logicType: 'RETAIL',
        },
        onClose: () => {},
      })
    );
    expect(multiQtyCompleteHtml).toContain('× 2개');
    expect(multiQtyCompleteHtml).toContain('36,000');
    expect(multiQtyCompleteHtml).not.toContain('유효 기간');
  });

  it('[Audit B1/H2/H3/M1/M2/L1] 과세·면세 혼입 차단, 극단 할인 안분 상한, 장바구니 재동기화, KioskApp 교차오염 가드 및 ESC/POS 다품목 인쇄를 검증한다', () => {
    // 1) [H2] 과세('Y') + 면세('N') 장바구니 혼입 차단
    const taxableProd = {
      prod_cd: 'G_TAX',
      prod_nm: '과세 골프공',
      standard_price: 10000,
      sale_price: 10000,
      logic_type: 'RETAIL',
      vat_yn: 'Y',
      business_merchant_id: 'MAIN',
      meta_data: { sales_channels: ['POS', 'KIOSK'] },
    };
    const taxFreeProd = {
      prod_cd: 'G_FREE',
      prod_nm: '면세 생수',
      standard_price: 2000,
      sale_price: 2000,
      logic_type: 'RETAIL',
      vat_yn: 'N',
      business_merchant_id: 'MAIN',
      meta_data: { sales_channels: ['POS', 'KIOSK'] },
    };
    const vatRes = canAddProductToKioskCart([{ product: taxableProd, quantity: 1 }], taxFreeProd);
    expect(vatRes.allowed).toBe(false);
    expect(vatRes.reason).toBe('VAT_MISMATCH');

    // 2) [M1] 극단 반올림 할인 안분 ([1000, 1000, 1], totalDiscount=2000) -> 0 <= d[i] <= g[i] && sum == 2000
    const discs = allocateKioskCartDiscounts([1000, 1000, 1], 2000);
    expect(discs.reduce((a, b) => a + b, 0)).toBe(2000);
    expect(discs[0]).toBeLessThanOrEqual(1000);
    expect(discs[1]).toBeLessThanOrEqual(1000);
    expect(discs[2]).toBeLessThanOrEqual(1);
    expect(discs.every((d) => d >= 0)).toBe(true);

    // 3) [M2] 상점 복귀 시 최신 카탈로그 기준 장바구니 재동기화 (가격갱신·재고클램핑·판매중지/채널해제/과세변경 제거)
    const oldCart = [
      { product: { ...taxableProd, sale_price: 10000, is_stock_managed: true, current_stock: 10 }, quantity: 5 },
      { product: { ...taxableProd, prod_cd: 'G_STOP', prod_nm: '중단상품' }, quantity: 1 },
      { product: { ...taxableProd, prod_cd: 'G_DRIFT', prod_nm: '면세변경상품' }, quantity: 1 },
    ];
    const latestCatalog = [
      { ...taxableProd, sale_price: 12000, is_stock_managed: true, current_stock: 2, use_yn: 'Y' },
      { ...taxableProd, prod_cd: 'G_STOP', prod_nm: '중단상품', use_yn: 'N' },
      { ...taxableProd, prod_cd: 'G_DRIFT', prod_nm: '면세변경상품', vat_yn: 'N', use_yn: 'Y' },
    ];
    const synced = reconcileKioskCartWithProducts(oldCart, latestCatalog);
    expect(synced).toHaveLength(1);
    expect(synced[0].product.prod_cd).toBe('G_TAX');
    expect(synced[0].product.sale_price).toBe(12000);
    expect(synced[0].quantity).toBe(2);

    // 4) [B1/H2/H3] KioskApp 핵심 가드 계약 회귀 검증
    const kioskAppSrc = readFileSync(resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    // B1: onRequireMemberAuthForProduct 진입 시 selectedCartItems 즉시 초기화
    const reqAuthStart = kioskAppSrc.indexOf('onRequireMemberAuthForProduct=');
    const reqAuthBlock = kioskAppSrc.slice(
      reqAuthStart,
      kioskAppSrc.indexOf('onReauthenticate={authMember ?', reqAuthStart)
    );
    expect(reqAuthBlock).toContain('setSelectedCartItems([])');
    // H3: MEMBER_AUTH 이전 단계 복귀 시 selectedCartItems 전체의 requiresMemberAuth 검증
    expect(kioskAppSrc).toContain('!summarizeKioskCart(selectedCartItems).requiresMemberAuth');
    // H2: executeAutoReversal이 다품목 장바구니 vatYn 참조
    const revStart = kioskAppSrc.indexOf('const executeAutoReversal = async');
    const reversalBlock = kioskAppSrc.slice(
      revStart,
      kioskAppSrc.indexOf('const handlePaymentCompleted = async', revStart)
    );
    expect(reversalBlock).toContain('summarizeKioskCart(selectedCartItems).vatYn');

    // 5) [L1] ESC/POS 폴백 프린터 다품목 수량(x2)·면세금액 출력 검증
    const buf = kioskEscPosPrinter.buildReceiptBuffer({
      storeName: '테스트골프',
      receiptNo: 'RC-001',
      tradeDate: '2026-12-08 18:45:00',
      payAmount: 40500,
      supplyAmt: 0,
      vatAmt: 0,
      taxFreeAmt: 40500,
      items: [
        { name: 'GolfBall', qty: 2, amount: 36000 },
        { name: 'Coffee', qty: 1, amount: 4500 },
      ],
    });
    const asciiText = Buffer.from(buf).toString('latin1');
    expect(asciiText).toContain('GolfBall x2');
    expect(asciiText).toContain('Coffee x1');
    expect(asciiText).toContain('36,000');
  });
});
