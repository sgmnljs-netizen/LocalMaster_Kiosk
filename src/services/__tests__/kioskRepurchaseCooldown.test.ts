import { describe, expect, it } from 'vitest';
import {
  applyKioskBucketedTargetGroupCatalogPolicy,
  evaluateKioskRepurchaseCooldown,
  extractKioskProductCooldownMin,
} from '../../utils/kioskPurchaseEligibility';
import { filterCompanionDefaultDailyProducts } from '../../components/CompanionSetupModal';
import { evaluatePar3BookingProductEligibility } from '../../components/Par3Allocation';
import type { Product } from '../api';

describe('Kiosk 재구매 보류시간(쿨타임) 자격 판정 · 폴백 · 동반자 필터', () => {
  it('extractKioskProductCooldownMin은 최상위 필드 및 meta_data 양쪽에서 양의 정수만 추출한다', () => {
    expect(extractKioskProductCooldownMin({ repurchase_cooldown_min: 120 })).toBe(120);
    expect(extractKioskProductCooldownMin({ meta_data: { repurchase_cooldown_min: 60 } })).toBe(60);
    expect(extractKioskProductCooldownMin({ meta_data: { repurchase_cooldown_min: 0 } })).toBe(0);
    expect(extractKioskProductCooldownMin({})).toBe(0);
  });

  it('evaluateKioskRepurchaseCooldown은 비회원/쿨타임 활성/해제 경과를 정확히 판정한다', () => {
    const prod = {
      prod_cd: 'DLY_CD',
      prod_nm: '단체 일일권',
      repurchase_cooldown_min: 120,
      repurchase_cooldown_active: true,
      repurchase_cooldown_until: '2026-12-30T16:30:00+09:00',
      repurchase_cooldown_until_label: '16:30',
      repurchase_cooldown_remaining_min: 45,
      repurchase_cooldown_reason: "'단체 일일권'은(는) 재구매 보류시간 중입니다.",
    };

    const guestRes = evaluateKioskRepurchaseCooldown(prod, { isAuthenticated: false });
    expect(guestRes.allowed).toBe(false);
    expect(guestRes.reason).toBe('AUTH_REQUIRED');

    const activeRes = evaluateKioskRepurchaseCooldown(prod, {
      isAuthenticated: true,
      now: new Date('2026-12-30T15:45:00+09:00'),
    });
    expect(activeRes.allowed).toBe(false);
    expect(activeRes.reason).toBe('COOLDOWN_ACTIVE');
    expect(activeRes.badgeLabel).toContain('16:30');
    expect(activeRes.badgeLabel).toContain('45분 남음');

    const expiredRes = evaluateKioskRepurchaseCooldown(prod, {
      isAuthenticated: true,
      now: new Date('2026-12-30T16:30:01+09:00'),
    });
    expect(expiredRes.allowed).toBe(true);
  });

  it('prefer_exclusive_products=true일 때 쿨타임 중인 전용 상품은 최상단 유지 + 일반 정가 상품 폴백 노출', () => {
    const items = [
      {
        prod_cd: 'REG_01',
        prod_nm: '일반 일일권',
        logic_type: 'DAILY',
        is_target_group_exclusive: false,
      },
      {
        prod_cd: 'EXCL_CD',
        prod_nm: '단체 일일권(쿨타임)',
        logic_type: 'DAILY',
        is_target_group_exclusive: true,
        repurchase_cooldown_active: true,
      },
    ];
    const result = applyKioskBucketedTargetGroupCatalogPolicy(items, {
      preferExclusiveProducts: true,
      memberGender: 'MALE',
    });
    expect(result.map((r) => r.prod_cd)).toEqual(['EXCL_CD', 'REG_01']);
  });

  it('filterCompanionDefaultDailyProducts는 쿨타임 설정 일일권을 비회원 동반자 기본 후보에서 제외한다', () => {
    const pubDaily: Product = {
      prod_cd: 'PUB_DLY',
      prod_nm: '공용 일일권',
      standard_price: 15000,
      sale_price: 15000,
      logic_type: 'DAILY',
      meta_data: { sales_channels: ['POS', 'KIOSK'] },
    };
    const cdDaily: Product = {
      prod_cd: 'CD_DLY',
      prod_nm: '쿨타임 일일권',
      standard_price: 10000,
      sale_price: 10000,
      logic_type: 'DAILY',
      repurchase_cooldown_min: 120,
      meta_data: { sales_channels: ['POS', 'KIOSK'], repurchase_cooldown_min: 120 },
    };
    expect(filterCompanionDefaultDailyProducts([pubDaily, cdDaily]).map((p) => p.prod_cd)).toEqual([
      'PUB_DLY',
    ]);
  });

  it('[B-03] evaluatePar3BookingProductEligibility는 전원 티켓 사용(unpaidPlayers.length===0) + 쿨타임 파3 상품에서도 크래시 없이 허용한다', () => {
    const par3CdProd: Product = {
      prod_cd: 'PAR3_CD',
      prod_nm: '파3 단체 할인',
      standard_price: 20000,
      sale_price: 15000,
      logic_type: 'PAR3',
      repurchase_cooldown_min: 120,
      meta_data: { repurchase_cooldown_min: 120 },
    };
    const res = evaluatePar3BookingProductEligibility(
      par3CdProd,
      [{ is_member: true, group_id: 1, use_ticket_id: 999 }],
      new Date('2026-12-30T15:00:00+09:00')
    );
    expect(res).toEqual({ allowed: true });
  });
});
