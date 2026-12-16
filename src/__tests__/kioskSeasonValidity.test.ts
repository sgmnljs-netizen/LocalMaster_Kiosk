import { describe, expect, it } from 'vitest';
import {
  buildKioskProductDetailSpec,
  buildKioskProductSpecSummary,
  computeExpectedKioskPassEndDate,
  evaluateKioskProductSaleWindow,
  evaluateKioskSeasonChainingEligibility,
} from '../utils/kioskProductSpecSummary';
import { reconcileKioskCartWithProducts } from '../utils/kioskPurchaseEligibility';

describe('키오스크 시즌권 고정 만료일 · 판매기간 · 체이닝 사전차단 회귀 검증', () => {
  const now = new Date('2026-12-15T05:00:00Z'); // 2026-12-15 14:00 KST

  it('computeExpectedKioskPassEndDate는 FIXED 상품에 마감 라벨(~YYYY.MM.DD 마감)을 산출한다', () => {
    const res = computeExpectedKioskPassEndDate({
      now,
      periodType: 'FIXED',
      fixedEndDt: '2027-02-28',
      days: 76,
    });
    expect(res).toEqual({
      startDisplay: '2026.12.15',
      endDisplay: '2027.02.28',
      periodLabel: '~2027.02.28 마감',
      effectiveDays: 76,
      isCappedByHardExpiry: false,
      fixedEndDisplay: '2027.02.28',
    });
  });

  it('evaluateKioskProductSaleWindow는 판매예정/종료/시즌만료를 정확히 판정한다', () => {
    const prod = {
      access_rules: { period_type: 'FIXED', fixed_end_dt: '2027-02-28' },
      meta_data: { sale_start_dt: '2026-12-10', sale_end_dt: '2027-01-31' },
    };
    expect(evaluateKioskProductSaleWindow(prod, new Date('2026-12-09T03:00:00Z')).sellable).toBe(false);
    expect(evaluateKioskProductSaleWindow(prod, now).sellable).toBe(true);
    expect(evaluateKioskProductSaleWindow(prod, new Date('2027-02-01T03:00:00Z')).sellable).toBe(false);
  });

  it('회원이 동일 구역 PERIOD를 시즌 만료일 이상 보유 중이면 VAN 전 사전 차단한다', () => {
    const seasonProd = {
      prod_nm: '동계 시즌권',
      logic_type: 'PERIOD',
      access_rules: { period_type: 'FIXED', fixed_end_dt: '2027-02-28', allowed_zones: ['BAY'] },
    };
    // 동일 구역 기존권이 2027-03-05까지 -> 차단
    const blocked = evaluateKioskSeasonChainingEligibility(
      seasonProd,
      [{ item_name: '타석 3개월권', logic_type: 'PERIOD', status: 'ACTIVE', end_dt: '2027-03-05' }],
      now
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain('2027.02.28');

    // 기존권이 2027-01-15까지 -> 체이닝 가능(허용)
    const allowed = evaluateKioskSeasonChainingEligibility(
      seasonProd,
      [{ item_name: '타석 1개월권', logic_type: 'PERIOD', status: 'ACTIVE', end_dt: '2027-01-15' }],
      now
    );
    expect(allowed.allowed).toBe(true);

    // 라카 대여권(2027-12-31까지)은 격리되어 차단하지 않음
    const lockerIgnored = evaluateKioskSeasonChainingEligibility(
      seasonProd,
      [{ item_name: '개인 라카', logic_type: 'RENTAL', status: 'ACTIVE', end_dt: '2027-12-31' }],
      now
    );
    expect(lockerIgnored.allowed).toBe(true);

    // BLOCKER-2 부수결함: 배우자 2인 공용 공유권(is_co_member_view=true)은 본인 체이닝 차단 대상에서 제외
    const coMemberIgnored = evaluateKioskSeasonChainingEligibility(
      seasonProd,
      [
        {
          item_name: '타석 1년 부부공용권',
          logic_type: 'PERIOD',
          status: 'ACTIVE',
          end_dt: '2027-12-31',
          is_co_member_view: true,
        },
      ],
      now
    );
    expect(coMemberIgnored.allowed).toBe(true);
  });

  it('buildKioskProductDetailSpec은 FIXED 상품의 시즌 마감 표기를 렌더링 데이터에 반영한다', () => {
    const detail = buildKioskProductDetailSpec(
      {
        prod_cd: 'SSN-01',
        prod_nm: '동계 시즌권',
        standard_price: 300000,
        sale_price: 250000,
        logic_type: 'PERIOD',
        days: 76,
        duration_min: 60,
        access_rules: { period_type: 'FIXED', fixed_end_dt: '2027-02-28', allowed_zones: ['BAY'] },
        meta_data: { sale_end_dt: '2027-01-31' },
      },
      { now }
    );
    const periodMetric = detail.heroMetrics.find((m) => m.key === 'period');
    expect(periodMetric?.value).toBe('~2027.02.28 마감');
    expect(periodMetric?.subLabel).toContain('2027.01.31');
  });

  it('[HGH-02] COMPLEX 번들 내 Mode 2 다수량(bi.quantity=2) 기간권이 절대 만료일을 초과하면 VAN 승인 전 사전 차단한다', () => {
    const bundleProd = {
      prod_nm: '동계 특가 2개월 묶음 패키지',
      logic_type: 'COMPLEX',
      bundle_items: [
        {
          child_prod_cd: 'MEM_W_30',
          prod_nm: '동계 30일권',
          logic_type: 'PERIOD',
          quantity: 2,
          child_period_days: 30,
          child_access_rules: { period_type: 'DAY', fixed_end_dt: '2027-03-31', allowed_zones: ['BAY'] },
        },
      ],
    };
    expect(evaluateKioskProductSaleWindow(bundleProd, new Date('2026-11-15T05:00:00Z')).sellable).toBe(true);
    const marchBlocked = evaluateKioskProductSaleWindow(bundleProd, new Date('2027-03-15T05:00:00Z'));
    expect(marchBlocked.sellable).toBe(false);
    expect(marchBlocked.reason).toContain('2번째 이용 구간');
    const chainBlocked = evaluateKioskSeasonChainingEligibility(bundleProd, [], new Date('2027-03-15T05:00:00Z'));
    expect(chainBlocked.allowed).toBe(false);
  });

  it('[Wave 3 HGH-22/23] buildKioskProductSpecSummary는 Mode 2 단축·Mode 3 마감일을 카드/결제요약에 반영하고, reconcileKioskCartWithProducts는 판매종료 현물을 제거한다', () => {
    const mode2CappedProd = {
      prod_cd: 'M2_30D_CAP',
      prod_nm: '동계 특가 30일권',
      logic_type: 'PERIOD',
      days: 30,
      duration_min: 60,
      access_rules: { period_type: 'DAY', fixed_end_dt: '2027-03-31', allowed_zones: ['BAY'] },
    };
    const specCapped = buildKioskProductSpecSummary(mode2CappedProd, {
      now: new Date('2027-03-22T03:00:00Z'), // 2027-03-22 KST -> 10일 단축
    });
    expect(specCapped.checkoutSummaryLine).toContain('실제 10일');
    expect(specCapped.checkoutSummaryLine).toContain('~2027.03.31');
    expect(specCapped.benefitTokens.some((t) => (t.highlight || t.label).includes('실제 10일'))).toBe(true);

    const mode3Prod = {
      prod_cd: 'M3_FIXED',
      prod_nm: '순수 시즌권',
      logic_type: 'PERIOD',
      days: 75,
      duration_min: 60,
      access_rules: { period_type: 'FIXED', fixed_end_dt: '2027-02-28', allowed_zones: ['BAY'] },
    };
    const specM3 = buildKioskProductSpecSummary(mode3Prod, { now });
    expect(specM3.checkoutSummaryLine).toContain('~2027.02.28 마감');

    // HGH-23: 판매종료된 현물 장바구니 항목 자동 제거
    const expiredRetail = {
      prod_cd: 'RET_EXP',
      prod_nm: '시즌 음료',
      logic_type: 'RETAIL',
      use_yn: 'Y',
      sale_price: 5000,
      is_stock_managed: false,
      meta_data: { sales_channels: ['KIOSK'], sale_end_dt: '2026-12-15' },
    };
    const activeRetail = {
      prod_cd: 'RET_LIVE',
      prod_nm: '상시 음료',
      logic_type: 'RETAIL',
      use_yn: 'Y',
      sale_price: 4000,
      is_stock_managed: false,
      meta_data: { sales_channels: ['KIOSK'] },
    };
    const reconciled = reconcileKioskCartWithProducts(
      [
        { product: expiredRetail, quantity: 1 },
        { product: activeRetail, quantity: 1 },
      ],
      [expiredRetail, activeRetail],
      new Date('2026-12-16T03:00:00Z')
    );
    expect(reconciled.map((l) => l.product.prod_cd)).toEqual(['RET_LIVE']);
  });

  it('[Wave 2-B MED-15] DAY 단위 잔류 period_count=1 방어(safeDays 우선) 및 동일 구역 체이닝·Mode 2 상한 단축 안내 병기', () => {
    const now = new Date('2027-03-20T03:00:00Z');
    // DAY 단위 + 잔류 period_count=1이더라도 days=45를 우선 산출 (Backend 일치)
    const dayRange = computeExpectedKioskPassEndDate({
      now: new Date('2027-01-01T03:00:00Z'),
      periodType: 'DAY',
      periodCount: 1,
      days: 45,
      fixedEndDt: null,
    });
    expect(dayRange?.periodLabel).toBe('45일');
    expect(dayRange?.effectiveDays).toBe(45);

    // 타 구역(PAR3) 정기권만 보유 시 BAY 상품 상세에서 "자동 연장" 오표기 금지 + Mode 2 상한 단축 유지
    const bayMode2: any = {
      prod_cd: 'BAY_M2',
      prod_nm: '타석 30일권',
      logic_type: 'PERIOD',
      days: 30,
      duration_min: 60,
      access_rules: { period_type: 'DAY', fixed_end_dt: '2027-03-31', allowed_zones: ['BAY'] },
    };
    const otherZoneDetail = buildKioskProductDetailSpec(bayMode2, {
      now,
      hasActiveMembership: true,
      memberAssets: [
        {
          prod_nm: '파3 1개월권',
          logic_type: 'PERIOD',
          status: 'ACTIVE',
          expiry_date: '2027-04-30',
          allowed_categories: ['PAR3'],
        },
      ],
    });
    expect(otherZoneDetail.activationGuide.isExtension).toBe(false);
    expect(otherZoneDetail.activationGuide.title).toContain('절대 만료일(~2027.03.31)');

    // 동일 구역(BAY) 정기권 보유 + Mode 2 상한 단축 구간이면 연장과 상한 단축을 함께 표기
    const sameZoneDetail = buildKioskProductDetailSpec(bayMode2, {
      now: new Date('2027-02-15T03:00:00Z'),
      hasActiveMembership: true,
      memberAssets: [
        {
          prod_nm: '타석 1개월권',
          logic_type: 'PERIOD',
          status: 'ACTIVE',
          expiry_date: '2027-03-20',
          allowed_zones: ['BAY'],
        },
      ],
    });
    expect(sameZoneDetail.activationGuide.isExtension).toBe(true);
    expect(sameZoneDetail.activationGuide.title).toContain('절대 만료일(~2027.03.31)');
    expect(sameZoneDetail.activationGuide.title).toContain('실제 11일');
  });
});
