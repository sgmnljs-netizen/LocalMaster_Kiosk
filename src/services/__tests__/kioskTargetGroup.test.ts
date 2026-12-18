import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Product } from '../api';
import { filterDailyDispenserProducts } from '../../components/dispenser/dispenserFlowUtils';
import { filterCompanionDefaultDailyProducts } from '../../components/CompanionSetupModal';
import {
  evaluateKioskTargetGroupEligibility,
  formatKioskTargetGroupBadge,
  isKioskGuestPurchasableProduct,
  isKioskTargetGroupExclusiveProduct,
  requiresMemberAuthForKioskProduct,
  resolveEffectivePar3LeaderMemberNo,
  summarizeKioskCart,
} from '../../utils/kioskPurchaseEligibility';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
}

describe('[TargetGroup] Kiosk 단체 전용 상품 캐시 격리·노출·등급할인 제외', () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    vi.spyOn(api, 'checkConnection').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = originalFetch;
  });

  it('단체 전용 현물(RETAIL) 상품도 비회원 구매를 차단하고 배지를 생성한다', () => {
    const exclusiveRetail: Product = {
      prod_cd: 'RET-ET-1',
      prod_nm: '에너테크 전용 골프공',
      standard_price: 20000,
      sale_price: 15000,
      logic_type: 'RETAIL',
      is_target_group_exclusive: true,
      target_group_ids: [10],
      target_group_names: ['에너테크'],
    };

    expect(isKioskTargetGroupExclusiveProduct(exclusiveRetail)).toBe(true);
    expect(isKioskGuestPurchasableProduct(exclusiveRetail)).toBe(false);
    expect(requiresMemberAuthForKioskProduct(exclusiveRetail)).toBe(true);
    expect(formatKioskTargetGroupBadge(exclusiveRetail)).toBe('🏢 에너테크 전용');

    const multiGroup: Product = {
      ...exclusiveRetail,
      target_group_ids: [10, 20],
      target_group_names: ['에너테크', '시니어'],
    };
    expect(formatKioskTargetGroupBadge(multiGroup)).toBe('🏢 에너테크 외 1');
  });

  it('summarizeKioskCart 혼합 장바구니에서 단체 전용 상품은 등급할인(%) 대상 금액(eligibleGradeBase)에서 제외한다', () => {
    const publicItem: Product = {
      prod_cd: 'PUB-1',
      prod_nm: '일반 음료',
      standard_price: 10000,
      sale_price: 10000,
      logic_type: 'RETAIL',
      vat_yn: 'Y',
      is_target_group_exclusive: false,
    };
    const groupItem: Product = {
      prod_cd: 'GRP-1',
      prod_nm: '에너테크 전용 볼',
      standard_price: 20000,
      sale_price: 20000,
      logic_type: 'RETAIL',
      vat_yn: 'Y',
      is_target_group_exclusive: true,
      target_group_ids: [10],
      target_group_names: ['에너테크'],
    };

    // VIP 10% 등급할인: 일반 10,000원만 할인(1,000원), 단체 전용 20,000원은 0원 할인 -> 총 29,000원
    const summary = summarizeKioskCart(
      [
        { product: publicItem, quantity: 1 },
        { product: groupItem, quantity: 1 },
      ],
      10
    );
    expect(summary.totalBaseAmount).toBe(30000);
    expect(summary.eligibleGradeBase).toBe(10000);
    expect(summary.totalDiscountedAmount).toBe(29000);
    expect(summary.requiresMemberAuth).toBe(true);
  });

  it('api.getProducts(memberNo)는 member_no 쿼리를 전달하되 공용 LM_PRODUCTS 캐시에 절대 덮어쓰지 않고, 오프라인 폴백에서도 단체 전용 상품을 차단한다', async () => {
    const publicProd = {
      prod_cd: 'PUB-001',
      prod_nm: '일반 기간권',
      standard_price: 100000,
      sale_price: 100000,
      logic_type: 'PERIOD',
      meta_data: { sales_channels: ['KIOSK'] },
    };
    const exclusiveProd = {
      prod_cd: 'GRP-001',
      prod_nm: '에너테크 1년권',
      standard_price: 500000,
      sale_price: 450000,
      logic_type: 'PERIOD',
      is_target_group_exclusive: true,
      target_group_ids: [10],
      target_group_names: ['에너테크'],
      meta_data: { sales_channels: ['KIOSK'], target_group_uids: ['uid-10'] },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes('member_no=M100') ? [publicProd, exclusiveProd] : [publicProd];
      return {
        ok: true,
        json: async () => body,
      } as Response;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 1) 비회원 공개 조회 -> 공용 캐시 LM_PRODUCTS에 저장됨
    const pubList = await api.getProducts();
    expect(pubList.map((p) => p.prod_cd)).toEqual(['PUB-001']);
    expect(JSON.parse(localStorage.getItem('LM_PRODUCTS') || '[]')).toHaveLength(1);

    // 2) 회원 인증 조회 -> 단체 전용 상품 포함 반환, 그러나 LM_PRODUCTS에는 절대 저장 안 됨!
    const memList = await api.getProducts('M100');
    expect(memList.map((p) => p.prod_cd)).toEqual(['PUB-001', 'GRP-001']);
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining('member_no=M100'),
      expect.any(Object)
    );
    const cachedAfterAuth = JSON.parse(localStorage.getItem('LM_PRODUCTS') || '[]') as Product[];
    expect(cachedAfterAuth.map((p) => p.prod_cd)).toEqual(['PUB-001']);

    // 3) 만약 오염된 캐시가 오프라인에 남아있더라도 Fail-Closed 필터링
    localStorage.setItem('LM_PRODUCTS', JSON.stringify([publicProd, exclusiveProd]));
    vi.spyOn(api, 'checkConnection').mockResolvedValue(false);
    const offlineList = await api.getProducts();
    expect(offlineList.map((p) => p.prod_cd)).toEqual(['PUB-001']);
  });

  it('[P1-1] filterDailyDispenserProducts는 비회원 일일 볼배급기 목록에서 대상 단체 전용 상품을 제외한다', () => {
    const pubDaily: Product = {
      prod_cd: 'BD-PUB',
      prod_nm: '일반 일일 볼배급권',
      standard_price: 15000,
      sale_price: 15000,
      logic_type: 'DAILY',
      vat_yn: 'Y',
      is_target_group_exclusive: false,
      meta_data: { sales_channels: ['POS', 'KIOSK'] },
    };
    const seniorDaily: Product = {
      prod_cd: 'BD-SEN',
      prod_nm: '시니어 일일 볼배급권',
      standard_price: 10000,
      sale_price: 10000,
      logic_type: 'DAILY',
      vat_yn: 'Y',
      is_target_group_exclusive: true,
      target_group_ids: [30],
      target_group_names: ['시니어'],
      meta_data: { sales_channels: ['POS', 'KIOSK'], target_group_uids: ['uid-30'] },
    };
    const filtered = filterDailyDispenserProducts([pubDaily, seniorDaily]);
    expect(filtered.map((p) => p.prod_cd)).toEqual(['BD-PUB']);
  });

  it('[W3-A02] evaluateKioskTargetGroupEligibility는 비회원·타단체·삭제단체 잠금 상품 복귀를 Fail-Closed 차단한다', () => {
    const groupDaily: Product = {
      prod_cd: 'DLY-ET',
      prod_nm: '에너테크 일일권',
      standard_price: 20000,
      sale_price: 15000,
      logic_type: 'DAILY',
      is_target_group_exclusive: true,
      target_group_ids: [10],
      target_group_names: ['에너테크'],
    };
    const deletedOnlyDaily: Product = {
      prod_cd: 'DLY-DEL',
      prod_nm: '삭제단체 일일권',
      standard_price: 20000,
      sale_price: 15000,
      logic_type: 'DAILY',
      is_target_group_exclusive: true,
      has_deleted_target_group: true,
      target_group_ids: [],
    };
    expect(evaluateKioskTargetGroupEligibility(groupDaily, { isAuthenticated: false }).allowed).toBe(false);
    expect(evaluateKioskTargetGroupEligibility(groupDaily, { isAuthenticated: true, memberGroupId: 99 }).allowed).toBe(false);
    expect(evaluateKioskTargetGroupEligibility(groupDaily, { isAuthenticated: true, memberGroupId: null }).allowed).toBe(false);
    expect(evaluateKioskTargetGroupEligibility(groupDaily, { isAuthenticated: true, memberGroupId: 10 }).allowed).toBe(true);
    expect(evaluateKioskTargetGroupEligibility(deletedOnlyDaily, { isAuthenticated: true, memberGroupId: 10 }).allowed).toBe(false);
  });

  it('[W3-A03] api.allocateGroupBays는 단체 전용 슬롯에 grade_discount_amount를 0원으로 고정하고 대표자 비전용 슬롯에 우선 배분한다', async () => {
    let sentBody: { items?: Array<{ bay_no: number; grade_discount_amount: number; amount: number }> } = {};
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        json: async () => ({
          success: true,
          results: [
            { success: true, bay_no: 1, duration_min: 60 },
            { success: true, bay_no: 2, duration_min: 60 },
          ],
        }),
      } as Response;
    }) as unknown as typeof fetch;

    const res = await api.allocateGroupBays(
      [
        {
          bayNo: 1,
          durationMin: 60,
          memberNo: 'M_COMP',
          memberName: '단체동반자',
          paymentMethod: 'CARD',
          amount: 20000,
          prodCd: 'DLY-ET',
          isTargetGroupExclusive: true,
        },
        {
          bayNo: 2,
          durationMin: 60,
          memberNo: 'M_LEADER',
          memberName: 'VIP대표자',
          paymentMethod: 'CARD',
          amount: 20000,
          prodCd: 'DLY-PUB',
          isTargetGroupExclusive: false,
        },
      ],
      { auth_code: 'APPR99' },
      { gradeDiscountAmount: 2000, leaderMemberNo: 'M_LEADER' }
    );
    expect(res.success).toBe(true);
    expect(sentBody.items?.[0].bay_no).toBe(1);
    expect(sentBody.items?.[0].grade_discount_amount).toBe(0);
    expect(sentBody.items?.[0].amount).toBe(20000);
    expect(sentBody.items?.[1].bay_no).toBe(2);
    expect(sentBody.items?.[1].grade_discount_amount).toBe(2000);
    expect(sentBody.items?.[1].amount).toBe(18000);
  });

  it('[W3-A04 / NP-09] resolveEffectivePar3LeaderMemberNo는 화면 내 대표자 인증·교체 시 최신 LEADER의 member_no를 우선 추출한다', () => {
    expect(resolveEffectivePar3LeaderMemberNo(undefined, [])).toBeUndefined();
    expect(resolveEffectivePar3LeaderMemberNo('M_PROP_1', [])).toBe('M_PROP_1');
    expect(
      resolveEffectivePar3LeaderMemberNo(undefined, [
        { id: 'LEADER', is_member: true, member_no: 'M_INNER_1' },
      ])
    ).toBe('M_INNER_1');
    // 초기 로그인 대표자(M_PROP_1)를 삭제 후 M_INNER_2로 교체하면 players 기준 M_INNER_2 반환
    expect(
      resolveEffectivePar3LeaderMemberNo('M_PROP_1', [
        { id: 'LEADER', is_member: true, member_no: 'M_INNER_2' },
      ])
    ).toBe('M_INNER_2');
    // 대표자를 비회원 게스트로 교체한 경우 M_PROP_1 잔상 대신 undefined 반환
    expect(
      resolveEffectivePar3LeaderMemberNo('M_PROP_1', [
        { id: 'LEADER', is_member: false, member_no: undefined },
      ])
    ).toBeUndefined();
  });

  it('[B-02] filterCompanionDefaultDailyProducts는 동반자 기본 일일권 후보에서 대상단체 전용·숏게임 단독 일일권을 제외한다', () => {
    const pubDaily: Product = {
      prod_cd: 'BAY-D60',
      prod_nm: '일반 60분 일일권',
      standard_price: 15000,
      sale_price: 15000,
      logic_type: 'DAILY',
      duration_min: 60,
      meta_data: { sales_channels: ['POS', 'KIOSK'] },
    };
    const seniorDaily: Product = {
      prod_cd: 'BAY-SEN60',
      prod_nm: '시니어 전용 60분 일일권',
      standard_price: 10000,
      sale_price: 10000,
      logic_type: 'DAILY',
      duration_min: 60,
      is_target_group_exclusive: true,
      target_group_ids: [10],
      target_group_names: ['시니어'],
      meta_data: { sales_channels: ['POS', 'KIOSK'], target_group_uids: ['uid-10'] },
    };
    const sgDaily: Product = {
      prod_cd: 'SG-9H',
      prod_nm: '숏게임 9홀',
      standard_price: 13000,
      sale_price: 13000,
      logic_type: 'DAILY',
      access_rules: { allowed_scheduler_categories: ['PAR3'] },
      meta_data: { sales_channels: ['POS', 'KIOSK'], shortgame_label: '9홀' },
    };
    const filtered = filterCompanionDefaultDailyProducts([pubDaily, seniorDaily, sgDaily]);
    expect(filtered.map((p) => p.prod_cd)).toEqual(['BAY-D60']);
  });
});
