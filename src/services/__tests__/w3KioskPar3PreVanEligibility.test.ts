import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Product } from '../api';
import * as par3Mod from '../../components/Par3Allocation';

interface MinimalPar3Player {
  id: string;
  is_member: boolean;
  group_id?: number | null;
  use_ticket_id?: string;
}

const makePar3Product = (overrides: Partial<Product> = {}): Product => ({
  prod_cd: 'PAR3_9H',
  prod_nm: 'Par3 9홀 이용권',
  prod_type: 'PAR3',
  logic_type: 'PAR3',
  standard_price: 30000,
  sale_price: 30000,
  ...overrides,
});

describe('[W3-Review] Par3Allocation 대상단체·삭제단체·판매기간 Pre-VAN 선차단 가드', () => {
  it('evaluatePar3BookingProductEligibility는 삭제단체 잠금·비회원/타단체 포함 유료 파티·판매기간 만료 상품을 VAN 진입 전에 차단한다', () => {
    const evaluator = (par3Mod as Record<string, unknown>).evaluatePar3BookingProductEligibility as
      | ((
          prod: Product | null | undefined,
          players: ReadonlyArray<MinimalPar3Player>,
          nowDate?: Date
        ) => { allowed: boolean; reason?: string; message?: string })
      | undefined;

    expect(typeof evaluator).toBe('function');

    const now = new Date('2026-12-18T12:00:00+09:00');

    // 1) 삭제된 대상단체만 연결된 잠금 상품 -> 전원 회원이어도 차단
    const deletedLocked = makePar3Product({
      prod_cd: 'PAR3_DEL',
      is_target_group_exclusive: true,
      has_deleted_target_group: true,
      target_group_ids: [],
    });
    const rDeleted = evaluator!(
      deletedLocked,
      [{ id: 'LEADER', is_member: true, group_id: 10 }],
      now
    );
    expect(rDeleted.allowed).toBe(false);
    expect(rDeleted.reason).toBe('DELETED_GROUP_LOCKED');

    // 2) VIP(10) 단체 전용 상품에 비회원 동반자가 포함된 유료 파티 -> Pre-VAN 차단
    const vipProd = makePar3Product({
      prod_cd: 'PAR3_VIP',
      is_target_group_exclusive: true,
      target_group_ids: [10],
      target_group_names: ['VIP클럽'],
    });
    const rMixedGuest = evaluator!(
      vipProd,
      [
        { id: 'LEADER', is_member: true, group_id: 10 },
        { id: 'PLAYER_1', is_member: false, group_id: null },
      ],
      now
    );
    expect(rMixedGuest.allowed).toBe(false);
    expect(rMixedGuest.reason).toBe('AUTH_REQUIRED');

    // 3) VIP(10) 단체 전용 상품에 타단체(99) 유료 동반자 -> Pre-VAN 차단
    const rWrongGroup = evaluator!(
      vipProd,
      [
        { id: 'LEADER', is_member: true, group_id: 10 },
        { id: 'PLAYER_1', is_member: true, group_id: 99 },
      ],
      now
    );
    expect(rWrongGroup.allowed).toBe(false);
    expect(rWrongGroup.reason).toBe('GROUP_MISMATCH');

    // 4) 유료 대상 전원 VIP(10) 소속 (타단체 동반자는 보유 이용권 0원 사용) -> 허용
    const rEligible = evaluator!(
      vipProd,
      [
        { id: 'LEADER', is_member: true, group_id: 10 },
        { id: 'PLAYER_1', is_member: true, group_id: 99, use_ticket_id: 'T-100' },
      ],
      now
    );
    expect(rEligible.allowed).toBe(true);

    // 5) 전원 보유 이용권(0원 결제) 파티 -> 단체전용 상품 결제 미발생이므로 허용
    const rAllTickets = evaluator!(
      deletedLocked,
      [{ id: 'LEADER', is_member: true, group_id: 10, use_ticket_id: 'T-200' }],
      now
    );
    expect(rAllTickets.allowed).toBe(true);

    // 6) 판매기간이 종료된 일반 파3 유료 상품 -> Pre-VAN 차단
    const expiredProd = makePar3Product({
      prod_cd: 'PAR3_EXP',
      meta_data: {
        sale_start_dt: '2026-01-01',
        sale_end_dt: '2026-12-01',
      },
    });
    const rExpired = evaluator!(
      expiredProd,
      [{ id: 'LEADER', is_member: false }],
      now
    );
    expect(rExpired.allowed).toBe(false);
    expect(rExpired.reason).toBe('SALE_WINDOW_BLOCKED');
  });

  it('Par3Allocation.handleConfirmBooking은 api.bookPar3Course 호출 전에 evaluatePar3BookingProductEligibility로 Pre-VAN 차단한다', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../components/Par3Allocation.tsx'),
      'utf-8'
    );
    const confirmStart = src.indexOf('const handleConfirmBooking = async');
    const bookCallIdx = src.indexOf('api.bookPar3Course(', confirmStart);
    expect(confirmStart).toBeGreaterThan(-1);
    expect(bookCallIdx).toBeGreaterThan(confirmStart);
    const guardSlice = src.slice(confirmStart, bookCallIdx);
    expect(guardSlice).toContain('evaluatePar3BookingProductEligibility(');
  });
});
