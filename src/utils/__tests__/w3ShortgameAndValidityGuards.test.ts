import { describe, expect, it } from 'vitest';
import type { Product } from '../../services/api';
import {
  computeKioskShortgamePricing,
  resolveKioskWalkinPackageBayChildRules,
} from '../kioskShortgameUtils';
import {
  evaluateKioskProductSaleWindow,
  evaluateKioskSeasonChainingEligibility,
} from '../kioskProductSpecSummary';

describe('Wave 3 Kiosk Shortgame & Option 2 Validity Guards', () => {
  it('guards NaN memberBenefitMaxQty in computeKioskShortgamePricing (no NaN finalPayAmount)', () => {
    const res = computeKioskShortgamePricing({
      salePrice: 15000,
      linkedMemberPrice: 8000,
      qty: 2,
      hasActivePracticePass: true,
      memberBenefitMaxQty: Number.NaN,
      memberBenefitUsedToday: 0,
    });
    expect(Number.isFinite(res.finalPayAmount)).toBe(true);
    expect(res.benefitAppliedQty).toBe(1);
    expect(res.memberBenefitDiscount).toBe(7000);
    expect(res.finalPayAmount).toBe(23000);
  });

  it('recognizes floor/bay alias tokens (1F, TEEBOX) alongside PAR3 in Way A bay child rules', () => {
    const prod = {
      prod_cd: 'PKG_WAY_A',
      prod_nm: '타석+파3 패키지',
      logic_type: 'COMPLEX',
      allow_guest_package_walkin: true,
      bundle_items: [
        {
          child_prod_cd: 'PAR3_ONLY',
          child_access_rules: { allowed_zones: ['PAR3'] },
        },
        {
          child_prod_cd: 'BAY_1F',
          child_access_rules: { allowed_zones: ['1F', 'PAR3'], duration_min: 60 },
        },
      ],
    } as unknown as Product;
    const rules = resolveKioskWalkinPackageBayChildRules(prod);
    expect(rules).not.toBeNull();
    expect(rules?.duration_min).toBe(60);
  });

  it('enforces Option 2 hard-expiry chunk blocking for unlimited LESSON (total_count=0) standalone and inside COMPLEX', () => {
    const now = new Date('2026-12-20T03:00:00Z');
    const bundleEval = evaluateKioskProductSaleWindow(
      {
        prod_nm: '겨울 무제한 레슨 패키지',
        logic_type: 'COMPLEX',
        bundle_items: [
          {
            child_prod_cd: 'UNLIM_LESSON',
            child_prod_nm: '시즌 무제한 레슨',
            child_logic_type: 'LESSON',
            child_total_count: 0,
            child_period_days: 0,
            quantity: 2,
            child_access_rules: { period_type: 'FIXED', fixed_end_dt: '2026-12-31' },
          },
        ],
      },
      now,
      1
    );
    expect(bundleEval.sellable).toBe(false);

    const chainingEval = evaluateKioskSeasonChainingEligibility(
      {
        prod_cd: 'UNLIM_LESSON',
        prod_nm: '시즌 무제한 레슨',
        logic_type: 'LESSON',
        total_count: 0,
        days: 0,
        access_rules: { period_type: 'FIXED', fixed_end_dt: '2026-12-31' },
      },
      [],
      now,
      2
    );
    expect(chainingEval.allowed).toBe(false);

    // [NP-09 HIGH-01] child_total_count 미전달(undefined) 또는 횟수제(>0) 시즌 레슨권은 무제한 레슨권으로 오차단 금지
    const omittedCountBundleEval = evaluateKioskProductSaleWindow(
      {
        prod_nm: '겨울 레슨 10회 패키지',
        logic_type: 'COMPLEX',
        bundle_items: [
          {
            child_prod_cd: 'CNT_LESSON_10',
            child_prod_nm: '시즌 레슨 10회',
            child_logic_type: 'LESSON',
            child_period_days: 0,
            quantity: 2,
            child_access_rules: { period_type: 'FIXED', fixed_end_dt: '2026-12-31' },
          },
        ],
      },
      now,
      1
    );
    expect(omittedCountBundleEval.sellable).toBe(true);

    const omittedCountChainingEval = evaluateKioskSeasonChainingEligibility(
      {
        prod_cd: 'CNT_LESSON_10',
        prod_nm: '시즌 레슨 10회',
        logic_type: 'LESSON',
        days: 0,
        access_rules: { period_type: 'FIXED', fixed_end_dt: '2026-12-31' },
      },
      [],
      now,
      2
    );
    expect(omittedCountChainingEval.allowed).toBe(true);
  });
});
