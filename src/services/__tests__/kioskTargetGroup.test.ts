import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Product } from '../api';
import { filterDailyDispenserProducts } from '../../components/dispenser/dispenserFlowUtils';
import { filterCompanionDefaultDailyProducts } from '../../components/CompanionSetupModal';
import { filterVisibleKioskLockerProducts } from '../../components/LockerExtend';
import { selectPreferredPar3CourseProduct } from '../../components/Par3Allocation';
import { resolveProductShopDisplayCatalog } from '../../components/ProductShop';
import { resolveShortgameWalkinSelectedProdCd } from '../../components/ShortgameWalkinKiosk';
import {
  applyKioskBucketedTargetGroupCatalogPolicy,
  applyKioskTargetGroupCatalogPolicy,
  evaluateKioskTargetGroupEligibility,
  formatKioskTargetGroupBadge,
  isKioskGuestPurchasableProduct,
  isKioskTargetGroupExclusiveProduct,
  prioritizeKioskTargetGroupProducts,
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

  it('[PreferExclusive] prioritizeKioskTargetGroupProducts는 OFF/ON 무관하게 전용 상품을 최상단 안정 정렬한다', () => {
    const items: Product[] = [
      { prod_cd: 'PUB-1', prod_nm: '일반1', standard_price: 10000, sale_price: 10000, logic_type: 'PERIOD' },
      { prod_cd: 'EX-1', prod_nm: '전용1', standard_price: 8000, sale_price: 8000, logic_type: 'PERIOD', is_target_group_exclusive: true },
      { prod_cd: 'PUB-2', prod_nm: '일반2', standard_price: 12000, sale_price: 12000, logic_type: 'PERIOD' },
      { prod_cd: 'EX-2', prod_nm: '전용2', standard_price: 9000, sale_price: 9000, logic_type: 'PERIOD', is_target_group_exclusive: true },
    ];
    expect(prioritizeKioskTargetGroupProducts(items).map((p) => p.prod_cd)).toEqual([
      'EX-1',
      'EX-2',
      'PUB-1',
      'PUB-2',
    ]);
  });

  it('[PreferExclusive] applyKioskTargetGroupCatalogPolicy는 선택 타석/성별 적격 전용 상품 유무에 따라 단독 노출·폴백을 전환한다', () => {
    const pub1F: Product = { prod_cd: 'DLY-1F-PUB', prod_nm: '1F 일반', standard_price: 15000, sale_price: 15000, logic_type: 'DAILY', duration_min: 60 };
    const pub2F: Product = { prod_cd: 'DLY-2F-PUB', prod_nm: '2F 일반', standard_price: 18000, sale_price: 18000, logic_type: 'DAILY', duration_min: 60 };
    const ex1F: Product = {
      prod_cd: 'DLY-1F-EX',
      prod_nm: '1F 전용',
      standard_price: 10000,
      sale_price: 10000,
      logic_type: 'DAILY',
      duration_min: 60,
      is_target_group_exclusive: true,
      access_rules: { allowed_zones: ['1F'] },
    };

    // 1) 1F 선택 시 적격 전용 존재 -> 일반 숨김
    const res1F = applyKioskTargetGroupCatalogPolicy([pub1F, pub2F, ex1F], {
      preferExclusiveProducts: true,
      isItemEligibleForFallback: (p) => p.prod_cd !== 'DLY-1F-EX' || true,
    });
    expect(res1F.map((p) => p.prod_cd)).toEqual(['DLY-1F-EX']);

    // 2) 2F 선택 시 1F 전용은 비적격 -> 스마트 폴백으로 일반 유지 (단 최상단 정렬 유지)
    const res2F = applyKioskTargetGroupCatalogPolicy([pub1F, pub2F, ex1F], {
      preferExclusiveProducts: true,
      isItemEligibleForFallback: (p) => p.prod_cd !== 'DLY-1F-EX',
    });
    expect(res2F.map((p) => p.prod_cd)).toEqual(['DLY-1F-EX', 'DLY-1F-PUB', 'DLY-2F-PUB']);
  });

  it('[PreferExclusive] applyKioskBucketedTargetGroupCatalogPolicy & resolveProductShopDisplayCatalog는 프로/라카구역/성별 안전 폴백과 빈 탭 은닉을 보장한다', () => {
    const perPub: Product = { prod_cd: 'PER-PUB', prod_nm: '일반정기', standard_price: 150000, sale_price: 150000, logic_type: 'PERIOD', meta_data: { sales_channels: ['KIOSK'] } };
    const perExF: Product = { prod_cd: 'PER-EX-F', prod_nm: '여성전용정기', standard_price: 100000, sale_price: 100000, logic_type: 'PERIOD', target_gender: 'F', is_target_group_exclusive: true, meta_data: { sales_channels: ['KIOSK'] } };
    const cntPub: Product = { prod_cd: 'CNT-PUB', prod_nm: '일반횟수', standard_price: 120000, sale_price: 120000, logic_type: 'COUNT', meta_data: { sales_channels: ['KIOSK'] } };
    const lesAPub: Product = { prod_cd: 'LES-A-PUB', prod_nm: '프로A일반', standard_price: 300000, sale_price: 300000, logic_type: 'LESSON', pro_id: 'PRO_A', meta_data: { sales_channels: ['KIOSK'] } };
    const lesBPub: Product = { prod_cd: 'LES-B-PUB', prod_nm: '프로B일반', standard_price: 300000, sale_price: 300000, logic_type: 'LESSON', pro_id: 'PRO_B', meta_data: { sales_channels: ['KIOSK'] } };
    const lesAEx: Product = { prod_cd: 'LES-A-EX', prod_nm: '프로A전용', standard_price: 200000, sale_price: 200000, logic_type: 'LESSON', pro_id: 'PRO_A', is_target_group_exclusive: true, meta_data: { sales_channels: ['KIOSK'] } };

    // 여성 회원: PER-PUB·LES-A-PUB 억제, CNT-PUB·LES-B-PUB 폴백 유지
    const resF = applyKioskBucketedTargetGroupCatalogPolicy(
      [perPub, cntPub, perExF, lesAPub, lesBPub, lesAEx],
      { preferExclusiveProducts: true, memberGender: 'F' }
    );
    expect(resF.map((p) => p.prod_cd)).toEqual(['PER-EX-F', 'LES-A-EX', 'CNT-PUB', 'LES-B-PUB']);

    // 남성 회원: 여성전용 정기권이 호환되지 않으므로 PER-PUB 폴백 유지!
    const resM = applyKioskBucketedTargetGroupCatalogPolicy(
      [perPub, cntPub, perExF, lesAPub, lesBPub, lesAEx],
      { preferExclusiveProducts: true, memberGender: 'M' }
    );
    expect(resM.map((p) => p.prod_cd)).toContain('PER-PUB');
    expect(resM.map((p) => p.prod_cd)).not.toContain('LES-A-PUB');

    // resolveProductShopDisplayCatalog: 탭 횡단 억제 및 빈 탭 자동 숨김
    const resolved = resolveProductShopDisplayCatalog({
      categories: [
        { category_id: 1, name: '일반정기', sort_order: 1, items: [{ prod_cd: 'PER-PUB' }] },
        { category_id: 2, name: '단체전용', sort_order: 2, items: [{ prod_cd: 'PER-EX-F' }] },
        { category_id: 3, name: '횟수', sort_order: 3, items: [{ prod_cd: 'CNT-PUB' }] },
      ],
      products: [perPub, perExF, cntPub],
      isDailyMode: false,
      nonDailyFilter: () => true,
      groupPreferExclusiveProducts: true,
      memberGender: 'F',
    });
    expect(resolved.displayCategories.map((c) => c.category_id)).toEqual([2, 3]);
  });

  it('[PreferExclusive] filterVisibleKioskLockerProducts는 선택 라카 구역별 전용 단독 노출 및 폴백을 수행한다', () => {
    const lockerPubA: Product = {
      prod_cd: 'L-A-PUB',
      prod_nm: 'A구역 일반 라카',
      standard_price: 50000,
      sale_price: 50000,
      logic_type: 'RENTAL',
      access_rules: { allowed_zones: ['ZONE_A'] },
    };
    const lockerExA: Product = {
      prod_cd: 'L-A-EX',
      prod_nm: 'A구역 전용 라카',
      standard_price: 30000,
      sale_price: 30000,
      logic_type: 'RENTAL',
      access_rules: { allowed_zones: ['ZONE_A'] },
      is_target_group_exclusive: true,
      target_group_ids: [10],
    };
    const lockerPubB: Product = {
      prod_cd: 'L-B-PUB',
      prod_nm: 'B구역 일반 라카',
      standard_price: 50000,
      sale_price: 50000,
      logic_type: 'RENTAL',
      access_rules: { allowed_zones: ['ZONE_B'] },
    };
    const memberOn = {
      member_no: 'M1',
      member_name: '김회원',
      hp: '010',
      email: '',
      member_grade: 'GENERAL',
      group_id: '10',
      group_prefer_exclusive_products: true,
      status_cd: '10',
    };
    const resZoneA = filterVisibleKioskLockerProducts(
      [lockerPubA, lockerExA, lockerPubB],
      { locker_no: 1, status: 'OCCUPIED', group_id: 'ZONE_A' },
      memberOn,
      'M1'
    );
    expect(resZoneA.map((p) => p.prod_cd)).toEqual(['L-A-EX']);

    const resZoneB = filterVisibleKioskLockerProducts(
      [lockerPubA, lockerExA, lockerPubB],
      { locker_no: 2, status: 'OCCUPIED', group_id: 'ZONE_B' },
      memberOn,
      'M1'
    );
    expect(resZoneB.map((p) => p.prod_cd)).toEqual(['L-B-PUB']);

    const memberOff = { ...memberOn, group_prefer_exclusive_products: false };
    const resOff = filterVisibleKioskLockerProducts(
      [lockerPubA, lockerExA, lockerPubB],
      { locker_no: 1, status: 'OCCUPIED', group_id: 'ZONE_A' },
      memberOff,
      'M1'
    );
    expect(resOff.map((p) => p.prod_cd)).toEqual(['L-A-EX', 'L-A-PUB']);
  });

  it('[H-01] filterVisibleKioskLockerProducts는 성별 미등록 회원이 성별 전용 단체 라카 때문에 일반 공용 라카를 잃지 않도록 폴백한다', () => {
    const lockerPubUnisex: Product = {
      prod_cd: 'L-UNI-PUB',
      prod_nm: '공용 일반 라카',
      standard_price: 50000,
      sale_price: 50000,
      logic_type: 'RENTAL',
      target_gender: 'ALL',
      access_rules: { allowed_zones: ['ZONE_A'] },
    };
    const lockerExFemale: Product = {
      prod_cd: 'L-F-EX',
      prod_nm: '여성 전용 단체 라카',
      standard_price: 30000,
      sale_price: 30000,
      logic_type: 'RENTAL',
      target_gender: 'F',
      access_rules: { allowed_zones: ['ZONE_A'], restricted_gender: 'F' },
      is_target_group_exclusive: true,
      target_group_ids: [10],
    };
    const memberNoGender = {
      member_no: 'M-NG',
      member_name: '성별미등록',
      hp: '010',
      email: '',
      member_grade: 'GENERAL',
      group_id: '10',
      group_prefer_exclusive_products: true,
      status_cd: '10',
    };
    const res = filterVisibleKioskLockerProducts(
      [lockerPubUnisex, lockerExFemale],
      { locker_no: 1, status: 'OCCUPIED', group_id: 'ZONE_A' },
      memberNoGender,
      'M-NG'
    );
    expect(res.map((p) => p.prod_cd)).toEqual(['L-F-EX', 'L-UNI-PUB']);
  });

  it('[H-02 / H-03] 품절·즉시이용불가 억제 제외(정기권 야간 구매 유지) 및 COUNT/COMPLEX 시설 버킷 분리 검증', () => {
    const retPub: Product = {
      prod_cd: 'R-PUB',
      prod_nm: '일반 음료',
      standard_price: 3000,
      sale_price: 3000,
      logic_type: 'RETAIL',
      is_stock_managed: true,
      current_stock: 10,
    };
    const retExSoldOut: Product = {
      prod_cd: 'R-EX-SO',
      prod_nm: '전용 골프공',
      standard_price: 20000,
      sale_price: 15000,
      logic_type: 'RETAIL',
      is_stock_managed: true,
      current_stock: 0,
      is_target_group_exclusive: true,
    };
    expect(
      applyKioskBucketedTargetGroupCatalogPolicy([retPub, retExSoldOut], {
        preferExclusiveProducts: true,
        memberGender: 'M',
      }).map((p) => p.prod_cd)
    ).toEqual(['R-EX-SO', 'R-PUB']);

    const dailyPub: Product = {
      prod_cd: 'D-PUB',
      prod_nm: '일반 일일타석',
      standard_price: 20000,
      sale_price: 20000,
      logic_type: 'DAILY',
      is_usable_now: true,
    };
    const dailyExOff: Product = {
      prod_cd: 'D-EX-OFF',
      prod_nm: '전용 주간 일일타석',
      standard_price: 15000,
      sale_price: 15000,
      logic_type: 'DAILY',
      is_usable_now: false,
      is_target_group_exclusive: true,
    };
    expect(
      applyKioskBucketedTargetGroupCatalogPolicy([dailyPub, dailyExOff], {
        preferExclusiveProducts: true,
        memberGender: 'M',
      }).map((p) => p.prod_cd)
    ).toEqual(['D-EX-OFF', 'D-PUB']);

    const perPub: Product = {
      prod_cd: 'P-PUB',
      prod_nm: '일반 주간 정기권',
      standard_price: 200000,
      sale_price: 200000,
      logic_type: 'PERIOD',
      is_usable_now: true,
    };
    const perExNight: Product = {
      prod_cd: 'P-EX-NIGHT',
      prod_nm: '전용 주간 정기권',
      standard_price: 150000,
      sale_price: 150000,
      logic_type: 'PERIOD',
      is_usable_now: false,
      is_target_group_exclusive: true,
    };
    expect(
      applyKioskBucketedTargetGroupCatalogPolicy([perPub, perExNight], {
        preferExclusiveProducts: true,
        memberGender: 'M',
      }).map((p) => p.prod_cd)
    ).toEqual(['P-EX-NIGHT']);

    const cntPar3Pub: Product = {
      prod_cd: 'CNT-PAR3-PUB',
      prod_nm: '파3 10회권',
      standard_price: 100000,
      sale_price: 100000,
      logic_type: 'COUNT',
      access_rules: { allowed_zones: ['PAR3'] },
    };
    const cntBayEx: Product = {
      prod_cd: 'CNT-BAY-EX',
      prod_nm: '타석 전용 10회권',
      standard_price: 90000,
      sale_price: 90000,
      logic_type: 'COUNT',
      access_rules: { allowed_zones: ['BAY'] },
      is_target_group_exclusive: true,
    };
    const cpxPub: Product = {
      prod_cd: 'CPX-PUB',
      prod_nm: '일반 복합회원권',
      standard_price: 300000,
      sale_price: 300000,
      logic_type: 'COMPLEX',
    };
    const cpxWayAEx: Product = {
      prod_cd: 'CPX-WAYA-EX',
      prod_nm: '전용 워크인 패키지',
      standard_price: 30000,
      sale_price: 30000,
      logic_type: 'COMPLEX',
      allow_guest_package_walkin: true,
      is_target_group_exclusive: true,
    };
    expect(
      applyKioskBucketedTargetGroupCatalogPolicy([cntPar3Pub, cntBayEx, cpxPub, cpxWayAEx], {
        preferExclusiveProducts: true,
        memberGender: 'M',
      }).map((p) => p.prod_cd)
    ).toEqual(['CNT-BAY-EX', 'CPX-WAYA-EX', 'CNT-PAR3-PUB', 'CPX-PUB']);
  });

  it('[M-01] resolveShortgameWalkinSelectedProdCd는 회원 인증 전환 시 최상단 전용 상품을 자동 선택한다', () => {
    const daily = [{ prod_cd: 'SG-EXCL' }, { prod_cd: 'SG-REG' }];
    expect(resolveShortgameWalkinSelectedProdCd('SG-REG', daily, true)).toBe('SG-EXCL');
    expect(resolveShortgameWalkinSelectedProdCd('SG-REG', daily, false)).toBe('SG-REG');
    expect(resolveShortgameWalkinSelectedProdCd('MISSING', daily, false)).toBe('SG-EXCL');
    expect(resolveShortgameWalkinSelectedProdCd('SG-REG', [], true)).toBeNull();
  });

  it('[M-02] selectPreferredPar3CourseProduct는 전원 이용권 공용 폴백·전용 최상단 우선·성별 호환을 보장한다', () => {
    const zones = [{ zone_code: 'PAR3_A', zone_name: '파3A' }];
    const exF: Product = {
      prod_cd: 'P3-EX-F',
      prod_nm: '파3A 여성전용',
      standard_price: 10000,
      sale_price: 10000,
      logic_type: 'PAR3',
      target_gender: 'F',
      access_rules: { display_channel: ['KIOSK'], restricted_gender: 'F' },
      is_target_group_exclusive: true,
      target_group_ids: [10],
    };
    const ex1: Product = {
      prod_cd: 'P3-EX-1',
      prod_nm: '파3A 전용1',
      standard_price: 11000,
      sale_price: 11000,
      logic_type: 'PAR3',
      access_rules: { display_channel: ['KIOSK'] },
      is_target_group_exclusive: true,
      target_group_ids: [10],
    };
    const ex2: Product = {
      prod_cd: 'P3-EX-2',
      prod_nm: '파3A 전용2',
      standard_price: 12000,
      sale_price: 12000,
      logic_type: 'PAR3',
      access_rules: { display_channel: ['KIOSK'] },
      is_target_group_exclusive: true,
      target_group_ids: [10],
    };
    const pub: Product = {
      prod_cd: 'P3-PUB',
      prod_nm: '파3A 일반',
      standard_price: 15000,
      sale_price: 15000,
      logic_type: 'PAR3',
      access_rules: { display_channel: ['KIOSK'] },
    };

    // 전원 이용권 사용(unpaidPlayers=0) -> 공용 상품 반환(전용 배지 오노출 차단)
    const allTicket = selectPreferredPar3CourseProduct({
      products: [ex1, ex2, pub],
      zones,
      course: 'PAR3_A',
      players: [{ is_member: true, group_id: 10, gender: 'M', use_ticket_id: 'T1' }],
    });
    expect(allTicket?.prod_cd).toBe('P3-PUB');

    // 다중 전용 상품 -> 최상단 excl[0] 선택
    const multiEx = selectPreferredPar3CourseProduct({
      products: [ex1, ex2, pub],
      zones,
      course: 'PAR3_A',
      players: [{ is_member: true, group_id: 10, gender: 'M' }],
    });
    expect(multiEx?.prod_cd).toBe('P3-EX-1');

    // 남성 회원 -> 여성 전용 파3 비매칭 및 공용 폴백
    const genderFallback = selectPreferredPar3CourseProduct({
      products: [exF, pub],
      zones,
      course: 'PAR3_A',
      players: [{ is_member: true, group_id: 10, gender: 'M' }],
    });
    expect(genderFallback?.prod_cd).toBe('P3-PUB');
  });

  it('[R2-M01] _extractPolicyFacilityScope는 합성 BAY 없이 4개 구역 소스를 독립 수집해 백엔드와 동일 버킷을 유지한다', () => {
    const cntPar3Pub: Product = {
      prod_cd: 'CNT-PAR3-PUB',
      prod_nm: '파3 10회권',
      standard_price: 100000,
      sale_price: 100000,
      logic_type: 'COUNT',
      allowed_zones: ['PAR3'],
    };
    const cntBayPub: Product = {
      prod_cd: 'CNT-BAY-PUB',
      prod_nm: '타석 10회권',
      standard_price: 120000,
      sale_price: 120000,
      logic_type: 'COUNT',
      allowed_zones: ['BAY'],
    };
    // 1) 최상위 allowed_zones=['PAR3'] 단독 전용 상품 -> PAR3 일반만 억제하고 BAY 일반은 유지(BOTH 오분류 방지)
    const cntPar3TopEx: Product = {
      prod_cd: 'CNT-PAR3-EX',
      prod_nm: '전용 파3 10회권',
      standard_price: 80000,
      sale_price: 80000,
      logic_type: 'COUNT',
      allowed_zones: ['PAR3'],
      is_target_group_exclusive: true,
    };
    expect(
      applyKioskBucketedTargetGroupCatalogPolicy([cntPar3Pub, cntBayPub, cntPar3TopEx], {
        preferExclusiveProducts: true,
        memberGender: 'M',
      }).map((p) => p.prod_cd)
    ).toEqual(['CNT-PAR3-EX', 'CNT-BAY-PUB']);

    // 2) access_rules.allowed_scheduler_categories=[] 단락 + allowed_zones=['PAR3']
    const cntPar3EmptyCatsEx: Product = {
      prod_cd: 'CNT-PAR3-EX2',
      prod_nm: '전용 파3 10회권2',
      standard_price: 80000,
      sale_price: 80000,
      logic_type: 'COUNT',
      access_rules: { allowed_scheduler_categories: [], allowed_zones: ['PAR3'] },
      is_target_group_exclusive: true,
    };
    expect(
      applyKioskBucketedTargetGroupCatalogPolicy([cntPar3Pub, cntBayPub, cntPar3EmptyCatsEx], {
        preferExclusiveProducts: true,
        memberGender: 'M',
      }).map((p) => p.prod_cd)
    ).toEqual(['CNT-PAR3-EX2', 'CNT-BAY-PUB']);

    // 3) access_rules.allowed_zones='PAR3' 문자열
    const cntPar3StrEx: Product = {
      prod_cd: 'CNT-PAR3-EX3',
      prod_nm: '전용 파3 10회권3',
      standard_price: 80000,
      sale_price: 80000,
      logic_type: 'COUNT',
      access_rules: { allowed_zones: 'PAR3' },
      is_target_group_exclusive: true,
    };
    expect(
      applyKioskBucketedTargetGroupCatalogPolicy([cntPar3Pub, cntBayPub, cntPar3StrEx], {
        preferExclusiveProducts: true,
        memberGender: 'M',
      }).map((p) => p.prod_cd)
    ).toEqual(['CNT-PAR3-EX3', 'CNT-BAY-PUB']);
  });
});
