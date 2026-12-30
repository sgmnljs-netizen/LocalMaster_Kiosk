import { describe, it, expect } from 'vitest';
import { applyKioskBucketedTargetGroupCatalogPolicy } from '../utils/kioskPurchaseEligibility';
import { filterVisibleKioskLockerProducts } from '../components/LockerExtend';
import type { Product, Member } from '../types';

describe('Night Patrol 2026-12-31 Kiosk 전용상품 버킷(PAR3 정기·Way A·라카 폴백) 보강', () => {
  it('1회성 PAR3 워크인 전용 상품은 PAR3 정기/횟수권(total_count>0/days>0) 일반 상품을 억제하지 않는다', () => {
    const items = [
      {
        prod_cd: 'PAR3_WALKIN_EXCL',
        prod_nm: '단체전용 파3 1회권',
        logic_type: 'PAR3',
        days: 0,
        total_count: 0,
        target_group_ids: [10],
      },
      {
        prod_cd: 'PAR3_10PASS_NORMAL',
        prod_nm: '일반 파3 10회권',
        logic_type: 'PAR3',
        days: 90,
        total_count: 10,
      },
      {
        prod_cd: 'PAR3_WALKIN_NORMAL',
        prod_nm: '일반 파3 1회권',
        logic_type: 'PAR3',
        days: 0,
        total_count: 0,
      },
    ];
    const result = applyKioskBucketedTargetGroupCatalogPolicy(items, {
      preferExclusiveProducts: true,
      memberGender: 'M',
    });
    const codes = result.map((r) => r.prod_cd);
    expect(codes).toContain('PAR3_WALKIN_EXCL');
    expect(codes).toContain('PAR3_10PASS_NORMAL');
    expect(codes).not.toContain('PAR3_WALKIN_NORMAL');
  });

  it('Way A 워크인 전용 패키지는 일반 DAILY 타석 일일권을 억제하지 않는다', () => {
    const items = [
      {
        prod_cd: 'WAY_A_EXCL',
        prod_nm: '단체전용 타석+파3 패키지',
        logic_type: 'COMPLEX',
        allow_guest_package_walkin: true,
        target_group_ids: [10],
      },
      {
        prod_cd: 'DAILY_BAY_NORMAL',
        prod_nm: '일반 60분 일일 타석권',
        logic_type: 'DAILY',
        allowed_zones: ['BAY'],
      },
    ];
    const result = applyKioskBucketedTargetGroupCatalogPolicy(items, {
      preferExclusiveProducts: true,
      memberGender: 'M',
      isItemEligibleForFallback: () => true,
    });
    expect(result.map((r) => r.prod_cd)).toEqual(['WAY_A_EXCL', 'DAILY_BAY_NORMAL']);
  });

  it('filterVisibleKioskLockerProducts는 쿨타임 활성 또는 is_sold_out 전용 라카 상품 시 일반 라카 상품을 폴백 노출한다', () => {
    const exclCooldown = {
      prod_cd: 'LKR_EXCL_CD',
      prod_nm: '단체전용 라카 1개월',
      logic_type: 'RENTAL',
      use_yn: 'Y',
      is_kiosk_visible: true,
      target_group_ids: [10],
      repurchase_cooldown_min: 120,
      repurchase_cooldown_active: true,
    } as unknown as Product;
    const normalLocker = {
      prod_cd: 'LKR_NORMAL',
      prod_nm: '일반 라카 1개월',
      logic_type: 'RENTAL',
      use_yn: 'Y',
      is_kiosk_visible: true,
    } as unknown as Product;
    const member = {
      member_no: 'M001',
      group_id: 10,
      group_prefer_exclusive_products: true,
      gender: 'M',
    } as unknown as Member;

    const visible = filterVisibleKioskLockerProducts(
      [exclCooldown, normalLocker],
      undefined,
      member,
      'M001'
    );
    expect(visible.map((p) => p.prod_cd)).toEqual(['LKR_EXCL_CD', 'LKR_NORMAL']);

    const exclSoldOut = {
      ...exclCooldown,
      prod_cd: 'LKR_EXCL_SO',
      repurchase_cooldown_active: false,
      is_sold_out: true,
    } as unknown as Product;
    const visibleSoldOut = filterVisibleKioskLockerProducts(
      [exclSoldOut, normalLocker],
      undefined,
      member,
      'M001'
    );
    expect(visibleSoldOut.map((p) => p.prod_cd)).toEqual(['LKR_EXCL_SO', 'LKR_NORMAL']);
  });
});
