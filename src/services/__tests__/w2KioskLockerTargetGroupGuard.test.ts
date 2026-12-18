import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Locker, Member, Product } from '../api';
import * as LockerExtendMod from '../../components/LockerExtend';

const BASE_LOCKER: Locker = {
  locker_id: 101,
  locker_no: '101',
  display_no: 'A-101',
  group_id: 'ZONE_A',
  status: 'OCCUPIED',
  member_no: 'M001',
  end_dt: '2026-12-31',
};

const BASE_MEMBER: Member = {
  member_no: 'M001',
  member_name: '김키오',
  hp: '010-1111-2222',
  gender: 'M',
  group_id: 10,
};

const makeLockerProd = (overrides: Partial<Product> = {}): Product => ({
  prod_cd: 'LCK_01',
  prod_nm: '라카 1개월 연장',
  prod_type: 'LOCKER',
  standard_price: 30000,
  sale_price: 30000,
  access_rules: { period_type: 'MONTH', period_count: 1 },
  ...overrides,
});

describe('[W2] LockerExtend 대상단체·삭제단체 Pre-VAN 차단 및 유예초과 배지 정확성 검증', () => {
  it('filterVisibleKioskLockerProducts는 삭제된 대상단체(DELETED_GROUP_LOCKED) 및 타 단체 전용(GROUP_MISMATCH) 라카 연장 상품을 숨기고 본인 소속 단체·일반 상품만 노출해야 한다', () => {
    const filterFn = (
      LockerExtendMod as unknown as {
        filterVisibleKioskLockerProducts?: (
          products: Product[],
          selectedLocker: Locker | undefined,
          member: Member | null | undefined
        ) => Product[];
      }
    ).filterVisibleKioskLockerProducts;
    expect(typeof filterFn).toBe('function');

    const products = [
      makeLockerProd({ prod_cd: 'LCK_PUBLIC' }),
      makeLockerProd({
        prod_cd: 'LCK_MY_GROUP',
        is_target_group_exclusive: true,
        target_group_ids: [10],
        target_group_names: ['VIP단체'],
      }),
      makeLockerProd({
        prod_cd: 'LCK_OTHER_GROUP',
        is_target_group_exclusive: true,
        target_group_ids: [99],
        target_group_names: ['타단체'],
      }),
      makeLockerProd({
        prod_cd: 'LCK_DELETED_GROUP',
        is_target_group_exclusive: true,
        has_deleted_target_group: true,
        target_group_ids: [],
      }),
    ];

    const visible = filterFn!(products, BASE_LOCKER, BASE_MEMBER);
    expect(visible.map((p) => p.prod_cd)).toEqual(['LCK_PUBLIC', 'LCK_MY_GROUP']);
  });

  it('resolveLockerDisabledBadgeLabel은 유예기간 초과(is_grace_exceeded) 시 "연장 대기"가 아닌 "카운터 문의"/"Front Desk Only"를 반환해야 한다', () => {
    const badgeFn = (
      LockerExtendMod as unknown as {
        resolveLockerDisabledBadgeLabel?: (isGraceExceeded: boolean, isEn: boolean) => string;
      }
    ).resolveLockerDisabledBadgeLabel;
    expect(typeof badgeFn).toBe('function');

    expect(badgeFn!(true, false)).toBe('카운터 문의');
    expect(badgeFn!(true, true)).toBe('Front Desk Only');
    expect(badgeFn!(false, false)).toBe('연장 대기');
    expect(badgeFn!(false, true)).toBe('Not Open Yet');
  });

  it('LockerExtend.handleExtendClick은 VAN 결제 진입 전 evaluateKioskTargetGroupEligibility로 대상단체·삭제단체 잠금을 선차단해야 한다', () => {
    const srcPath = path.resolve(__dirname, '../../components/LockerExtend.tsx');
    const src = fs.readFileSync(srcPath, 'utf-8');
    const fnStart = src.indexOf('const handleExtendClick = async');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('const resolvedExtendDays', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnSlice = src.slice(fnStart, fnEnd);

    expect(fnSlice).toContain('evaluateKioskTargetGroupEligibility');
  });
});
