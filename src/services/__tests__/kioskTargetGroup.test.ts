import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Product } from '../api';
import { filterDailyDispenserProducts } from '../../components/dispenser/dispenserFlowUtils';
import {
  formatKioskTargetGroupBadge,
  isKioskGuestPurchasableProduct,
  isKioskTargetGroupExclusiveProduct,
  requiresMemberAuthForKioskProduct,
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
});
