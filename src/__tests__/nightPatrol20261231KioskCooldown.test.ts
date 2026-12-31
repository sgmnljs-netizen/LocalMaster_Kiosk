import { describe, it, expect } from 'vitest';
import {
  selectPreferredPar3CourseProduct,
  evaluatePar3BookingProductEligibility,
} from '../components/Par3Allocation';
import { resolveShortgameWalkinSelectedProdCd } from '../components/ShortgameWalkinKiosk';
import { evaluateKioskRepurchaseCooldown } from '../utils/kioskPurchaseEligibility';
import type { Product } from '../types';

function makePar3Prod(overrides: Partial<Product> & Record<string, unknown>): Product {
  return {
    prod_cd: 'PAR3_GEN',
    prod_nm: '파3 9홀 일반권',
    logic_type: 'PAR3',
    sale_price: 20000,
    is_kiosk_visible: true,
    use_yn: 'Y',
    ...overrides,
  } as unknown as Product;
}

describe('Night Patrol 2026-12-31 Kiosk 쿨타임 우회 차단 · Par3 동반자/폴백 · 숏게임 선택', () => {
  it('evaluateKioskRepurchaseCooldown은 비회원이 쿨타임 상품 결제 복귀 시 AUTH_REQUIRED로 차단한다', () => {
    const cdProd = makePar3Prod({
      prod_cd: 'DAILY_CD',
      prod_nm: '쿨타임 일일권',
      logic_type: 'DAILY',
      repurchase_cooldown_min: 120,
    });
    const res = evaluateKioskRepurchaseCooldown(cdProd, {
      isAuthenticated: false,
      now: new Date('2026-12-31T01:00:00+09:00'),
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('AUTH_REQUIRED');
  });

  it('selectPreferredPar3CourseProduct는 전용 파3 상품이 쿨타임/품절/시간외이면 구매 가능한 공용 정가 파3 상품으로 폴백한다', () => {
    const exclCooldown = makePar3Prod({
      prod_cd: 'PAR3_EXCL_CD',
      prod_nm: '파3 9홀 단체전용',
      target_group_ids: [10],
      repurchase_cooldown_min: 120,
      repurchase_cooldown_active: true,
    });
    const normalAvailable = makePar3Prod({
      prod_cd: 'PAR3_NORMAL',
      prod_nm: '파3 9홀 일반권',
      sale_price: 25000,
    });
    const selected = selectPreferredPar3CourseProduct({
      products: [exclCooldown, normalAvailable],
      zones: [{ zone_code: 'PAR3', zone_name: '파3' }],
      course: 'PAR3',
      players: [{ is_member: true, group_id: 10, gender: 'M', member_no: 'M001' }],
      catalogLeaderMemberNo: 'M001',
    });
    expect(selected?.prod_cd).toBe('PAR3_NORMAL');

    // 품절·이용시간외 전용 상품도 동일하게 공용 폴백
    const exclSoldOut = makePar3Prod({
      prod_cd: 'PAR3_EXCL_SO',
      prod_nm: '파3 9홀 단체전용',
      target_group_ids: [10],
      is_sold_out: true,
    });
    const selected2 = selectPreferredPar3CourseProduct({
      products: [exclSoldOut, normalAvailable],
      zones: [{ zone_code: 'PAR3', zone_name: '파3' }],
      course: 'PAR3',
      players: [{ is_member: true, group_id: 10, gender: 'M', member_no: 'M001' }],
      catalogLeaderMemberNo: 'M001',
    });
    expect(selected2?.prod_cd).toBe('PAR3_NORMAL');
  });

  it('evaluatePar3BookingProductEligibility: 대표자가 이용권을 쓰고 동반자(다른 회원)가 결제 시 대표자 쿨타임으로 오차단하지 않는다', () => {
    const prod = makePar3Prod({
      prod_cd: 'PAR3_CD',
      prod_nm: '파3 9홀 쿨타임',
      repurchase_cooldown_min: 120,
      repurchase_cooldown_active: true, // 대표자 M001 기준 쿨타임 활성
      repurchase_cooldown_until_label: '16:00',
    });
    const players = [
      { is_member: true, group_id: 10, use_ticket_id: 'TKT-1', member_no: 'M001' },
      { is_member: true, group_id: 10, member_no: 'M002' },
    ];
    // 동반자 M002 결제 → 대표자 M001 쿨타임으로 로컬 오차단 금지 (실시간 Pre-VAN API 위임)
    const companionRes = evaluatePar3BookingProductEligibility(
      prod,
      players,
      new Date('2026-12-31T01:00:00+09:00'),
      'M001'
    );
    expect(companionRes.allowed).toBe(true);

    // 반대로 대표자 본인이 결제 시에는 정상 차단
    const leaderRes = evaluatePar3BookingProductEligibility(
      prod,
      [{ is_member: true, group_id: 10, member_no: 'M001' }],
      new Date('2026-12-31T01:00:00+09:00'),
      'M001'
    );
    expect(leaderRes.allowed).toBe(false);
    expect(leaderRes.reason).toBe('COOLDOWN_ACTIVE');
  });

  it('resolveShortgameWalkinSelectedProdCd는 최상단 전용 상품이 쿨타임 활성일 때 쿨타임 미활성 일반 상품을 우선 자동 선택한다', () => {
    const list = [
      { prod_cd: 'SG_EXCL_CD', repurchase_cooldown_active: true },
      { prod_cd: 'SG_NORMAL', repurchase_cooldown_active: false },
    ];
    expect(resolveShortgameWalkinSelectedProdCd('SG_NORMAL', list, true)).toBe('SG_NORMAL');
    expect(resolveShortgameWalkinSelectedProdCd('SG_EXCL_CD', list, false)).toBe('SG_NORMAL');
  });

  it('다인 유료 결제(unpaid > 1) · 비회원 · 동반자 쿨타임 시 쿨타임 설정 파3 전용 상품을 공용 정가 파3 상품으로 일괄 폴백한다', () => {
    const exclCooldown = makePar3Prod({
      prod_cd: 'PAR3_EXCL_CD',
      prod_nm: '파3 9홀 단체전용',
      target_group_ids: [10],
      repurchase_cooldown_min: 120,
      repurchase_cooldown_active: false,
    });
    const exclNoCooldown = makePar3Prod({
      prod_cd: 'PAR3_EXCL_NO_CD',
      prod_nm: '파3 9홀 단체전용 무제한',
      target_group_ids: [10],
      repurchase_cooldown_min: 0,
    });
    const normalAvailable = makePar3Prod({
      prod_cd: 'PAR3_NORMAL',
      prod_nm: '파3 9홀 일반권',
      sale_price: 25000,
    });
    const zones = [{ zone_code: 'PAR3', zone_name: '파3' }];

    // 1) 다인 유료 결제(2명) + 쿨타임 전용 -> 공용 정가 PAR3_NORMAL 자동 폴백
    const multiFallback = selectPreferredPar3CourseProduct({
      products: [exclCooldown, normalAvailable],
      zones,
      course: 'PAR3',
      players: [
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M001' },
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M002' },
      ],
      catalogLeaderMemberNo: 'M001',
    });
    expect(multiFallback?.prod_cd).toBe('PAR3_NORMAL');

    // 2) 다인 유료 결제(2명) + 쿨타임 미설정 전용 -> 기존대로 전용 상품 유지
    const multiNoCd = selectPreferredPar3CourseProduct({
      products: [exclNoCooldown, normalAvailable],
      zones,
      course: 'PAR3',
      players: [
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M001' },
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M002' },
      ],
      catalogLeaderMemberNo: 'M001',
    });
    expect(multiNoCd?.prod_cd).toBe('PAR3_EXCL_NO_CD');

    // 3) 동반자 1명 단독 결제 + cooldownBlockedProdCds 포함 -> 공용 정가 PAR3_NORMAL 자동 폴백
    const companionFallback = selectPreferredPar3CourseProduct({
      products: [exclCooldown, normalAvailable],
      zones,
      course: 'PAR3',
      players: [
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M001', use_ticket_id: 'TKT-1' },
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M002' },
      ],
      catalogLeaderMemberNo: 'M001',
      cooldownBlockedProdCds: ['PAR3_EXCL_CD'],
    });
    expect(companionFallback?.prod_cd).toBe('PAR3_NORMAL');

    // 4) 비회원 1명 결제 + 쿨타임 설정 파3 -> 공용 정가 PAR3_NORMAL 자동 폴백
    const guestCooldown = makePar3Prod({
      prod_cd: 'PAR3_GEN_CD',
      prod_nm: '파3 9홀 쿨타임 일반',
      repurchase_cooldown_min: 120,
    });
    const guestFallback = selectPreferredPar3CourseProduct({
      products: [guestCooldown, normalAvailable],
      zones,
      course: 'PAR3',
      players: [{ is_member: false, group_id: null, gender: null }],
    });
    expect(guestFallback?.prod_cd).toBe('PAR3_NORMAL');

    // 5) 공용 일반 대체 상품이 없는 매장 + 다인 유료 결제 -> Pre-VAN COOLDOWN_ACTIVE 차단
    const onlyCdSelected = selectPreferredPar3CourseProduct({
      products: [exclCooldown],
      zones,
      course: 'PAR3',
      players: [
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M001' },
        { is_member: true, group_id: 10, gender: 'M', member_no: 'M002' },
      ],
      catalogLeaderMemberNo: 'M001',
    });
    expect(onlyCdSelected?.prod_cd).toBe('PAR3_EXCL_CD');
    const blocked = evaluatePar3BookingProductEligibility(
      onlyCdSelected,
      [
        { is_member: true, group_id: 10, member_no: 'M001' },
        { is_member: true, group_id: 10, member_no: 'M002' },
      ],
      new Date('2026-12-31T01:00:00+09:00'),
      'M001'
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('COOLDOWN_ACTIVE');

    // 6) 동반자 단독 결제 시 cooldownBlockedProdCds에 포함되면 evaluatePar3BookingProductEligibility 차단
    const compBlocked = evaluatePar3BookingProductEligibility(
      exclCooldown,
      [
        { is_member: true, group_id: 10, use_ticket_id: 'TKT-1', member_no: 'M001' },
        { is_member: true, group_id: 10, member_no: 'M002' },
      ],
      new Date('2026-12-31T01:00:00+09:00'),
      'M001',
      ['PAR3_EXCL_CD']
    );
    expect(compBlocked.allowed).toBe(false);
    expect(compBlocked.reason).toBe('COOLDOWN_ACTIVE');
  });
});
