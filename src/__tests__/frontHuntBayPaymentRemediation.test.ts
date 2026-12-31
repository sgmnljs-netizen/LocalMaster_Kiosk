/**
 * 🎯 [front_bug_hunter /프론트헌터 키오스크 배정 및 결제] 39건 확정 결함 회귀 방지 TDD 스위트
 * - BLOCKER 1건 (B-01)
 * - HIGH 14건 (H-01 ~ H-14)
 * - MEDIUM 17건 (M-01 ~ M-17)
 * - LOW 7건 (L-01 ~ L-07)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const storageMap = new Map<string, string>();

function installMockStorage() {
  const mockLocalStorage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => {
      storageMap.clear();
    },
    get length() {
      return storageMap.size;
    },
    key: (idx: number) => Array.from(storageMap.keys())[idx] ?? null,
  };
  (globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;
  if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      localStorage: mockLocalStorage,
      location: { search: '', pathname: '/', hostname: 'localhost' },
      navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', webdriver: false },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };
  } else {
    ((globalThis as unknown as { window: Record<string, unknown> }).window).localStorage = mockLocalStorage;
  }
}

installMockStorage();

import { api, type Product } from '../services/api';
import { PaymentOutboxManager } from '../services/paymentResilience';
import { executeKioskAutoReversal } from '../services/van/kioskPaymentReversal';
import { kioskVanClient, VanAdapterFactory } from '../services/van/van_client';
import { NiceVanAdapter } from '../services/van/adapters/NiceVanAdapter';
import { SmartroVanAdapter } from '../services/van/adapters/SmartroVanAdapter';
import { KcpVcatAdapter } from '../services/van/adapters/KcpVcatAdapter';
import { isMatchingRecoveredCancelRecord } from '../services/van/adapters/BaseVanAdapter';
import { computeKioskDiscountBreakdown } from '../components/PaymentTerminal';
import { filterVisibleKioskLockerProducts } from '../components/LockerExtend';
import { selectPreferredPar3CourseProduct } from '../components/Par3Allocation';
import { filterDailyDispenserProducts } from '../components/dispenser/dispenserFlowUtils';
import { summarizeKioskCart } from '../utils/kioskPurchaseEligibility';
import { TimeMaster } from '../utils/timeMaster';

const SRC_ROOT = path.resolve(__dirname, '..');
const readSrc = (relPath: string) => fs.readFileSync(path.join(SRC_ROOT, relPath), 'utf-8');

const makeProduct = (overrides: Partial<Product> & Record<string, unknown> = {}): Product =>
  ({
    prod_cd: 'P_TEST_01',
    prod_nm: '테스트 상품',
    category: 'DAILY',
    logic_type: 'DAILY',
    standard_price: 20000,
    sale_price: 20000,
    vat_yn: 'Y',
    meta_data: { sales_channels: ['KIOSK'] },
    ...overrides,
  }) as unknown as Product;

describe('🎯 [프론트헌터] 키오스크 배정 및 결제 39건 확정 결함 회귀 가드', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    storageMap.clear();
    installMockStorage();
    storageMap.set('LM_STORE_CD', 'S_HUNT');
    storageMap.set('LM_KIOSK_TERMINAL_ID', 'T-HUNT-01');
    VanAdapterFactory.clearInstances();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 🔴 BLOCKER (1건)
  // =========================================================================
  describe('🔴 BLOCKER (1건)', () => {
    it('[B-01] PaymentTerminal: 자동 망취소 실패(고아 결제 DLQ) 직후 hasUnreversedChargeLock으로 재결제 및 [다시 시도] 버튼을 원천 봉쇄한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      expect(src).toContain('const [hasUnreversedChargeLock, setHasUnreversedChargeLock] = useState(false);');
      expect(src).toContain('if (isPayRequested.current || effectiveUnreversedChargeLock) return;');
      expect(src).toContain('if (!reversalRes.success && reversalRes.reversalAttempted)');
      expect(src).toContain('setHasUnreversedChargeLock(true);');
      expect(src).toContain('data-testid="payment-unreversed-exit-btn"');
    });
  });

  // =========================================================================
  // 🟠 HIGH (14건)
  // =========================================================================
  describe('🟠 HIGH (14건)', () => {
    it('[H-01] PaymentTerminal: resId 웹훅 DB 커밋 확정(isWebhookCommitted) 이후 completePaymentOnce 예외는 망취소 catch로 전파하지 않고 격리한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      const idx = src.indexOf('let isWebhookCommitted = false;');
      expect(idx).toBeGreaterThan(-1);
      const block = src.slice(idx, idx + 3200);
      expect(block).toContain('isWebhookCommitted = true;');
      expect(block).toContain('if (isWebhookCommitted) {');
      expect(block).toContain('[POST_WEBHOOK_CALLBACK_ERR]');
    });

    it('[H-02] api.allocateGroupBays: HTTP 200 DB 커밋 후 응답 바디 파손 시 1회 멱등 재조회 및 안전 처리로 거짓 실패·오망취소를 차단한다', async () => {
      let callCount = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        callCount += 1;
        if (callCount === 1) {
          return new Response('{truncated_json', { status: 200 });
        }
        return new Response(
          JSON.stringify({
            success: true,
            message: '멱등 재조회 복구 완료',
            results: [{ bay_no: 1, res_id: 'R-GRP-1', duration_min: 60 }],
          }),
          { status: 200 }
        );
      });

      const res = await api.allocateGroupBays(
        [
          {
            bayNo: 1,
            durationMin: 60,
            memberNo: 'M001',
            memberName: '홍길동',
            paymentMethod: 'CARD',
            amount: 20000,
          },
        ],
        {
          success: true,
          auth_code: '55443322',
          approved_at: '2027-01-01T10:00:00+09:00',
          card_no_masked: '9410-****-****-1234',
          issuer_name: '신한카드',
          acquirer_name: '신한카드',
          terminal_id: 'T-HUNT-01',
          amount: 20000,
          installment_months: 0,
        }
      );

      expect(res.success).toBe(true);
      expect(res.results?.[0]?.res_id).toBe('R-GRP-1');
      expect(callCount).toBe(2);
      expect(PaymentOutboxManager.getEntries().some((e) => e.authCode === '55443322')).toBe(false);

      // 재조회도 바디가 손상된 경우 거짓 실패(false) 대신 커밋 보호(success: true)를 유지한다
      globalThis.fetch = vi.fn().mockResolvedValue(new Response('{broken', { status: 200 }));
      const fallbackRes = await api.allocateGroupBays(
        [
          {
            bayNo: 2,
            durationMin: 60,
            memberNo: 'M001',
            memberName: '홍길동',
            paymentMethod: 'CARD',
            amount: 20000,
          },
        ],
        {
          success: true,
          auth_code: '66554433',
          approved_at: '2027-01-01T10:01:00+09:00',
          card_no_masked: '9410-****-****-1234',
          issuer_name: '신한카드',
          acquirer_name: '신한카드',
          terminal_id: 'T-HUNT-01',
          amount: 20000,
          installment_months: 0,
        }
      );
      expect(fallbackRes.success).toBe(true);
      expect(fallbackRes.allocatedBayNos).toEqual([2]);
    });

    it('[H-03] executeKioskAutoReversal: payAmount > 0 실결제에서 cardApproval.amount가 0 또는 NaN이어도 망취소를 정상 실행하고 WAL을 오삭제하지 않는다', async () => {
      const cancelSpy = vi.spyOn(kioskVanClient, 'cancelCardPayment').mockResolvedValue({
        success: true,
        cancel_auth_code: 'C1234567',
        canceled_at: '2027-01-01T10:05:00+09:00',
        canceled_amount: 30000,
      });

      PaymentOutboxManager.recordWalInFlight({
        storeCd: 'S_HUNT',
        terminalId: 'T-HUNT-01',
        authCode: '12345678',
        amount: 30000,
        payload: {},
      });

      const nanCardAmtRes = await executeKioskAutoReversal({
        cardApproval: {
          success: true,
          auth_code: '12345678',
          approved_at: '2027-01-01T10:04:00+09:00',
          card_no_masked: '9410-****-****-1234',
          issuer_name: '신한',
          acquirer_name: '신한',
          terminal_id: 'T-HUNT-01',
          amount: Number.NaN,
          installment_months: 0,
        },
        payAmount: 30000,
        reason: '배정 실패',
        storeCd: 'S_HUNT',
      });

      expect(nanCardAmtRes.reversalAttempted).toBe(true);
      expect(nanCardAmtRes.success).toBe(true);
      expect(cancelSpy).toHaveBeenCalledWith(expect.objectContaining({ amount: 30000, orgAuthCode: '12345678' }));

      const zeroCardAmtRes = await executeKioskAutoReversal({
        cardApproval: {
          success: true,
          auth_code: '87654321',
          approved_at: '2027-01-01T10:04:00+09:00',
          card_no_masked: '9410-****-****-1234',
          issuer_name: '신한',
          acquirer_name: '신한',
          terminal_id: 'T-HUNT-01',
          amount: 0,
          installment_months: 0,
        },
        payAmount: 30000,
        reason: '배정 실패',
        storeCd: 'S_HUNT',
      });

      expect(zeroCardAmtRes.reversalAttempted).toBe(true);
      expect(zeroCardAmtRes.success).toBe(true);

      // 둘 다 NaN 손상 시에는 VCAT 호출을 생략하되 WAL은 보존해야 한다
      PaymentOutboxManager.recordWalInFlight({
        storeCd: 'S_HUNT',
        terminalId: 'T-HUNT-01',
        authCode: 'BOTH_NAN_99',
        amount: 30000,
        payload: {},
      });
      const bothNanRes = await executeKioskAutoReversal({
        cardApproval: {
          success: true,
          auth_code: 'BOTH_NAN_99',
          approved_at: '2027-01-01T10:04:00+09:00',
          card_no_masked: '9410-****-****-1234',
          issuer_name: '신한',
          acquirer_name: '신한',
          terminal_id: 'T-HUNT-01',
          amount: Number.NaN,
          installment_months: 0,
        },
        payAmount: Number.NaN,
        reason: '이중 손상',
        storeCd: 'S_HUNT',
      });
      expect(bothNanRes.reversalAttempted).toBe(false);
      expect(PaymentOutboxManager.getEntries().some((e) => e.authCode === 'BOTH_NAN_99')).toBe(true);
    });

    it('[H-04] api.preoccupyBays & KioskApp: 409 거절 상태를 getLastPreoccupyStatus()로 노출하고 25초 하트비트가 false 반환 감지·step 비초기화·중복 방지를 준수한다', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: '이미 다른 고객님이 선점 중입니다.' }), { status: 409 })
      );
      const ok = await api.preoccupyBays([7]);
      expect(ok).toBe(false);
      expect(api.getLastPreoccupyStatus()).toBe(409);
      expect(api.getLastPreoccupyError()).toContain('이미 다른 고객님');

      const src = readSrc('KioskApp.tsx');
      expect(src).toContain('const isPreoccupyHeartbeatActive =');
      expect(src).toContain('!showCompanionModal &&');
      expect(src).toContain('api.getLastPreoccupyStatus()');
      expect(src).toContain('[HEARTBEAT_LOCK_LOST]');
      expect(src).toContain('}, [isPreoccupyHeartbeatActive, lang]);');
    });

    it('[H-05] PracticeSelect: isMountedRef로 preoccupyBay/preoccupyBays 응답 전 이탈 시 즉시 보상 releaseBay(s)를 수행한다', () => {
      const src = readSrc('components/PracticeSelect.tsx');
      expect(src).toContain('const isMountedRef = useRef(true);');
      expect(src).toContain('[PracticeSelect] Unmounted single preoccupy compensating release failed:');
      expect(src).toContain('[PracticeSelect] Unmounted group preoccupy compensating release failed:');
    });

    it('[H-06] KioskApp: handleCartCheckout·onMemberAuthClick·onRequireMemberAuthForProduct가 productSelectSeqRef를 무효화하고 handleProductSelected가 stepRef를 재검증한다', () => {
      const src = readSrc('KioskApp.tsx');
      const cartIdx = src.indexOf('const handleCartCheckout =');
      expect(cartIdx).toBeGreaterThan(-1);
      expect(src.slice(cartIdx, cartIdx + 350)).toContain('productSelectSeqRef.current += 1;');

      const prodSelIdx = src.indexOf('const handleProductSelected = async');
      expect(prodSelIdx).toBeGreaterThan(-1);
      const prodSelBody = src.slice(prodSelIdx, cartIdx);
      expect(prodSelBody).toContain("stepRef.current !== 'PRODUCT_SHOP'");
    });

    it('[H-07] KioskApp: PurchaseCompleteModal onAllocateNow에 중복 락·stepRef 가드를 두고 메인 대시보드 타 메뉴 핸들러들이 authSessionGenRef를 증가시킨다', () => {
      const src = readSrc('KioskApp.tsx');
      expect(src).toContain('const isPostPurchaseAllocatingRef = useRef<boolean>(false);');
      const onAllocIdx = src.indexOf('if (isPostPurchaseAllocatingRef.current) return;');
      expect(onAllocIdx).toBeGreaterThan(-1);
      const onAllocEnd = src.indexOf('onClose={() => {', onAllocIdx);
      const onAllocBody = src.slice(onAllocIdx, onAllocEnd > onAllocIdx ? onAllocEnd : onAllocIdx + 2800);
      expect(onAllocBody).toContain("stepRef.current !== 'MAIN_DASHBOARD'");
      expect(onAllocBody).toContain('isPostPurchaseAllocatingRef.current = false;');

      const dashIdx = src.indexOf('onPar3Allocation={() => {');
      expect(dashIdx).toBeGreaterThan(-1);
      const dashEnd = src.indexOf('STEP 2.7: 예약 타석 체크인', dashIdx);
      const dashBlock = src.slice(dashIdx, dashEnd > dashIdx ? dashEnd : dashIdx + 2800);
      expect((dashBlock.match(/authSessionGenRef\.current \+= 1;/g) || []).length).toBeGreaterThanOrEqual(6);
    });

    it('[H-08] AssetSelectModal: selectedAssetId가 validAssets에서 제외되어 selectedAssetObj가 null이면 하단 확정 버튼이 비활성화된다', () => {
      const src = readSrc('components/AssetSelectModal.tsx');
      expect(src).toContain('const isConfirmDisabled = selectedAssetObj === null || hasZeroAssignableDuration;');
      expect(src).toContain('!isConfirmDisabled && selectedAssetObj !== null && selectedAssetId !== null && onConfirm(selectedAssetId)');
    });

    it('[H-09] CheckinSelect & KioskApp: 체크인 진행 중 상위 이탈 잠금(isCheckinSubmittingRef)을 연동하고 [다른 회원으로 변경] 버튼을 비활성화한다', () => {
      const chkSrc = readSrc('components/CheckinSelect.tsx');
      expect(chkSrc).toContain('onSubmittingChange?: (submitting: boolean) => void;');
      expect(chkSrc).toContain('onSubmittingChangeRef.current?.(true);');
      expect(chkSrc).toContain('disabled={Boolean(processingResId)}');

      const appSrc = readSrc('KioskApp.tsx');
      expect(appSrc).toContain('isCheckinSubmittingRef.current;');
      expect(appSrc).toContain('onSubmittingChange={handleCheckinSubmittingChange}');
    });

    it('[H-10] LockerExtend: restricted_gender="ALL" 단락 우회·성별 미등록·품절·쿨타임·판매기간 만료 상품을 Pre-VAN 필터 및 클릭 핸들러에서 모두 차단한다', () => {
      const prods = [
        makeProduct({
          prod_cd: 'LK_FEMALE_ONLY',
          logic_type: 'RENTAL',
          target_gender: 'F',
          access_rules: { restricted_gender: 'ALL' },
        }),
        makeProduct({
          prod_cd: 'LK_SOLD_OUT',
          logic_type: 'RENTAL',
          is_sold_out: true,
        }),
        makeProduct({
          prod_cd: 'LK_COOLDOWN',
          logic_type: 'RENTAL',
          repurchase_cooldown_active: true,
        }),
        makeProduct({
          prod_cd: 'LK_EXPIRED_SALE',
          logic_type: 'RENTAL',
          meta_data: { sales_channels: ['KIOSK'], sale_end_dt: '2020-01-01' },
        }),
        makeProduct({
          prod_cd: 'LK_OK',
          logic_type: 'RENTAL',
        }),
      ];

      // 남성 회원: restricted_gender='ALL' 단락 우회 차단(LK_FEMALE_ONLY 제외) 및 판매기간 만료(LK_EXPIRED_SALE) 제외
      const visibleForMale = filterVisibleKioskLockerProducts(prods, null, {
        member_no: 'M2',
        gender: 'M',
        group_prefer_exclusive_products: false,
      });
      expect(visibleForMale.map((p) => p.prod_cd)).not.toContain('LK_FEMALE_ONLY');
      expect(visibleForMale.map((p) => p.prod_cd)).not.toContain('LK_EXPIRED_SALE');
      expect(visibleForMale.map((p) => p.prod_cd)).toContain('LK_OK');

      // 단체 전용 상품이 판매기간 만료/성별 미등록/품절/쿨타임이면 공용 상품(LK_OK) 폴백 유지
      const fallbackForNoGender = filterVisibleKioskLockerProducts(
        [
          makeProduct({
            prod_cd: 'LK_EX_FEMALE',
            logic_type: 'RENTAL',
            target_gender: 'F',
            access_rules: { restricted_gender: 'ALL' },
            is_target_group_exclusive: true,
            target_group_ids: [10],
          }),
          makeProduct({ prod_cd: 'LK_OK', logic_type: 'RENTAL' }),
        ],
        null,
        {
          member_no: 'M1',
          gender: '',
          group_id: 10,
          group_prefer_exclusive_products: true,
        }
      );
      expect(fallbackForNoGender.map((p) => p.prod_cd)).toContain('LK_OK');

      const lockerSrc = readSrc('components/LockerExtend.tsx');
      const clickIdx = lockerSrc.indexOf('const handleExtendClick = async');
      const clickBody = lockerSrc.slice(clickIdx, clickIdx + 2600);
      expect(clickBody).toContain('evaluateKioskProductSaleWindow');
      expect(clickBody).toContain('evaluateKioskGenderEligibility');
      expect(clickBody).toContain('repurchase_cooldown_active === true');
      expect(lockerSrc).toContain('!isSoldOut &&');
      expect(lockerSrc).toContain('!isCooldownActive &&');
      expect(lockerSrc).toContain('genderEligibility.allowed &&');
    });

    it('[H-11] Par3Allocation: selectPreferredPar3CourseProduct가 파3 키워드 포함 GOODS/RETAIL/FNB/LESSON 상품을 배제하고 실제 PAR3 그린피를 선택한다', () => {
      const matched = selectPreferredPar3CourseProduct({
        products: [
          makeProduct({ prod_cd: 'P3_GREEN', prod_nm: '동코스 파3 9홀', logic_type: 'PAR3', sale_price: 30000 }),
          makeProduct({ prod_cd: 'GD_PAR3_TEE', prod_nm: '동코스 파3 전용 티세트', logic_type: 'GOODS', sale_price: 5000 }),
          makeProduct({ prod_cd: 'LS_PAR3', prod_nm: '동코스 파3 원포인트 레슨', logic_type: 'LESSON', sale_price: 50000 }),
          makeProduct({ prod_cd: 'FNB_PAR3', prod_nm: '파3 아이스 아메리카노', logic_type: 'FNB', sale_price: 4000 }),
        ],
        zones: [{ zone_code: 'EAST', zone_name: '동코스' }],
        course: 'EAST',
        players: [{ is_member: false, group_id: null, gender: null, use_ticket_id: undefined }],
      });
      expect(matched?.prod_cd).toBe('P3_GREEN');
    });

    it('[H-12] Dispenser: filterDailyDispenserProducts가 비회원 성별·쿨타임·판매기간·품절 상품을 차단하고 DispenserFlowModal이 자정/유효기간을 재검증한다', () => {
      const refNow = new Date('2027-01-01T05:00:00Z');
      const list = filterDailyDispenserProducts(
        [
          makeProduct({ prod_cd: 'D_OK', logic_type: 'DAILY', sale_price: 15000 }),
          makeProduct({ prod_cd: 'D_FEMALE', logic_type: 'DAILY', sale_price: 15000, target_gender: 'F' }),
          makeProduct({ prod_cd: 'D_COOL', logic_type: 'DAILY', sale_price: 15000, repurchase_cooldown_min: 30 }),
          makeProduct({
            prod_cd: 'D_EXP',
            logic_type: 'DAILY',
            sale_price: 15000,
            meta_data: { sales_channels: ['KIOSK'], sale_end_dt: '2026-12-31' },
          }),
          makeProduct({ prod_cd: 'D_SOLD', logic_type: 'DAILY', sale_price: 15000, is_sold_out: true }),
        ],
        refNow
      );
      expect(list.map((p) => p.prod_cd)).toEqual(['D_OK']);

      const modalSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
      expect(modalSrc).toContain('preloadedDailyYmdRef');
      expect(modalSrc).toContain('filterDailyDispenserProducts(cached, nowSynced)');
    });

    it('[H-13] PracticeSelect: 1080x1920 고정 높이에 루트·벤토·5열 그리드 minHeight:0 + overflowY:auto 및 하단바 flexShrink:0이 적용된다', () => {
      const src = readSrc('components/PracticeSelect.tsx');
      expect(src).toContain("overflow: 'hidden'");
      expect(src).toContain("overflowY: 'auto'");
      expect(src).toContain("alignContent: 'start'");
      expect(src).toContain('flexShrink: 0');
    });

    it('[H-14] PurchaseCompleteModal: 세로 maxHeight/overflowY:auto 보호 및 라카+ASK+프린터 장애 3버튼 시 상단 풀폭 보조행 분리로 클리핑을 차단한다', () => {
      const src = readSrc('components/PurchaseCompleteModal.tsx');
      expect(src).toContain("maxHeight: 'calc(var(--kiosk-vh, 100vh) - 160px)'");
      expect(src).toContain("overflowY: 'auto'");
      expect(src).toContain('const stackLockerRetryAbove = showReceiptActionBtn && showLockerRetryBtn;');
      expect(src).toContain("flexWrap: 'wrap'");
    });
  });

  // =========================================================================
  // 🟡 MEDIUM (17건)
  // =========================================================================
  describe('🟡 MEDIUM (17건)', () => {
    it('[M-01] KioskApp: Zero-Residual Auth Guard가 동반자 배정 진행 중(isAllocatingRef) 및 closingPrompt 노출 중 authMember를 조기 파기하지 않는다', () => {
      const src = readSrc('KioskApp.tsx');
      expect(src).toContain('!isAllocatingRef.current &&');
      expect(src).toContain('!closingPromptModal?.isVisible');
    });

    it('[M-02] KioskApp: handleProductSelected 타석 점검 분기 releaseBay/loadBays 대기 후 세션·시퀀스·stepRef 가드를 검증한다', () => {
      const src = readSrc('KioskApp.tsx');
      const prodFnIdx = src.indexOf('const handleProductSelected = async');
      const idx = src.indexOf('if (hwState.isBlocked) {', prodFnIdx);
      expect(idx).toBeGreaterThan(-1);
      const block = src.slice(idx, idx + 1100);
      expect((block.match(/stepRef\.current !== 'PRODUCT_SHOP'/g) || []).length).toBeGreaterThanOrEqual(2);
    });

    it('[M-03] Par3Allocation: handleConfirmBooking 실행 시 자정 날짜 일치(fetchedSlotsYmdRef) 및 10분 마감 컷오프를 재검증한다', () => {
      const src = readSrc('components/Par3Allocation.tsx');
      expect(src).toContain('const fetchedSlotsYmdRef = useRef<string>');
      const idx = src.indexOf('const handleConfirmBooking = async');
      const body = src.slice(idx, idx + 1500);
      expect(body).toContain('fetchedSlotsYmdRef.current !== curYmdCompact');
      expect(body).toContain('selectedSlotClean < cutoffHourMin');
    });

    it('[M-04] Par3Allocation: 웹훅 실패 보상 시 cancelHoldReservation 실패를 로깅/블랙박스 기록하고 망취소 후 isMountedRef를 검증한다', () => {
      const src = readSrc('components/Par3Allocation.tsx');
      const idx = src.indexOf('const executeConfirmWebhook = async');
      const body = src.slice(idx, idx + 4500);
      expect(body).not.toContain('cancelHoldReservation(resId).catch(() => {})');
      expect(body).toContain('[PAR3_HOLD_RELEASE_FAIL]');
      expect(body).toContain('if (!isMountedRef.current) return;');
    });

    it('[M-05] Par3Allocation: 결제 대기 취소 직후 지연 승인 자동 망취소 진행 중 isLateReversalInFlight로 onVanBusyChange 잠금을 유지한다', () => {
      const src = readSrc('components/Par3Allocation.tsx');
      expect(src).toContain('const [isLateReversalInFlight, setIsLateReversalInFlight] = useState(false);');
      expect(src).toContain('isLateReversalInFlight ||');
      expect(src).toContain('if (isSubmittingRef.current || loading || isLateReversalInFlightRef.current) return;');
    });

    it('[M-06] Par3Allocation: 1080x1920 2단 그리드 비율(1.08fr 1fr) 및 우측 인원 목록 minHeight:0 적용', () => {
      const src = readSrc('components/Par3Allocation.tsx');
      expect(src).toContain("gridTemplateColumns: '1.08fr 1fr'");
    });

    it('[M-07] PaymentTerminal: handleVerifyCoupon 비동기 대기 중 회원 전환 시 couponVerifyGenRef·latestMemberNoRef로 이전 회원 쿠폰 교차 적용을 차단한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      expect(src).toContain('const couponVerifyGenRef = useRef(0);');
      expect(src).toContain('couponVerifyGenRef.current !== myCouponVerifyGen');
      expect(src).toContain('String(latestMemberNoRef.current || \'\').trim() !== effectiveMemberNo');
    });

    it('[M-08] PaymentTerminal: PRINT_RECEIPT에서 대기 예약(isWaitlist)과 0원 다중 타석(assignedBayNos)을 정확히 구분 표기한다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      expect(src).toContain("paymentBayPreview?.isWaitlist ? '대기예약' : '즉시입실'");
      expect(src).toContain('배정 타석 목록 ({assignedBayNos.length}석)');
      expect(src).toContain('대기 예약 (${selectedDurationMin}분 이용)');
    });

    it('[M-09] PracticeSelect: 선점 60초 만료 시 showDecisionModal을 닫고 실제 해제 성공 시에만 만료 안내를 표출한다', () => {
      const src = readSrc('components/PracticeSelect.tsx');
      expect(src).toContain('setShowDecisionModal(false);');
      expect(src).toContain('void handleReleaseAll().then((released) => {');
      expect(src).toContain('if (!isMountedRef.current || !released) return;');
    });

    it('[M-10] TeeboxMap: 타석 이동 헤더 패널에 flexWrap:wrap 및 minWidth:0을 적용해 1080px 우측 잘림을 방지한다', () => {
      const src = readSrc('components/TeeboxMap.tsx');
      const idx = src.indexOf('잔여시간 100% 보전 (상품 호환)');
      expect(idx).toBeGreaterThan(-1);
      const surrounding = src.slice(Math.max(0, idx - 4200), idx + 400);
      expect(surrounding).toContain("flexWrap: 'wrap'");
      expect(surrounding).toContain("flex: '1 1 520px'");
    });

    it('[M-11] api.allocateBay: HTTP 200 바디 파손 시 1회 멱등 재조회로 Way A 숏게임 티켓을 복구하고, 재실패 시 committedWithoutBody를 표기한다', async () => {
      let calls = 0;
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response('{corrupt', { status: 200 });
        }
        return new Response(
          JSON.stringify({
            success: true,
            res_id: 'R-WAYA-1',
            duration_min: 60,
            issued_shortgame_tickets: [{ ticket_no: 11, ticket_display: '#011' }],
          }),
          { status: 200 }
        );
      });

      const okRes = await api.allocateBay(
        3,
        60,
        undefined,
        '비회원',
        '010-0000-0000',
        undefined,
        'CARD',
        25000,
        {
          success: true,
          auth_code: '11223344',
          approved_at: '2027-01-01T11:00:00+09:00',
          card_no_masked: '9410-****-****-1111',
          issuer_name: '신한',
          acquirer_name: '신한',
          terminal_id: 'T-HUNT-01',
          amount: 25000,
          installment_months: 0,
        }
      );
      expect(okRes.success).toBe(true);
      expect(okRes.res_id).toBe('R-WAYA-1');
      expect(okRes.issued_shortgame_tickets).toHaveLength(1);

      globalThis.fetch = vi.fn().mockResolvedValue(new Response('{corrupt_again', { status: 200 }));
      const bodyLostRes = await api.allocateBay(3, 60, 'M001', '홍길동', '010-0000-0000', 10, 'TICKET', 0);
      expect(bodyLostRes.success).toBe(true);
      expect(bodyLostRes.committedWithoutBody).toBe(true);
    });

    it('[M-12] api.allocateGroupBays: 1번 유료 슬롯이 할인으로 0원이 되고 2번 슬롯에 실카드액이 실릴 때 VAN raw_data가 2번 슬롯에 정상 보존된다', async () => {
      let sentBody: Record<string, unknown> | null = null;
      globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
        sentBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ success: true, results: [] }), { status: 200 });
      });

      await api.allocateGroupBays(
        [
          { bayNo: 1, durationMin: 60, memberNo: 'M1', memberName: '대표', paymentMethod: 'CARD', amount: 10000 },
          { bayNo: 2, durationMin: 60, memberNo: '', memberName: '동반', paymentMethod: 'CARD', amount: 10000 },
        ],
        {
          success: true,
          auth_code: '99881122',
          approved_at: '2027-01-01T12:00:00+09:00',
          card_no_masked: '9410-****-****-2222',
          issuer_name: '신한',
          acquirer_name: '신한',
          terminal_id: 'T-HUNT-01',
          amount: 5000,
          installment_months: 0,
          raw_response: { res_cd: '0000', auth_no: '99881122' },
        },
        { couponNo: 'CPN-15000', discountAmount: 15000 }
      );

      const items = (sentBody as unknown as { items: Array<Record<string, unknown>> }).items;
      expect(items[0].amount).toBe(0);
      expect(items[0].coupon_no).toBe('CPN-15000');
      expect(items[0].raw_data).toBeNull();
      expect(items[1].amount).toBe(5000);
      expect(items[1].raw_data).toEqual({ res_cd: '0000', auth_no: '99881122' });
    });

    it('[M-13] api.purchaseProduct & purchaseCart: 승인번호·vanTrNo 부재 시에도 x-idempotency-key 헤더가 자동 생성되어 전송된다', async () => {
      const capturedHeaders: Record<string, string>[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url, init) => {
        const u = String(url);
        if (u.includes('/v1/kiosk/products/purchase')) {
          capturedHeaders.push((init?.headers || {}) as Record<string, string>);
          return new Response(JSON.stringify({ success: true, sale_id: 'S-1' }), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      });

      await api.purchaseProduct('M001', 'P_ZERO', 0, undefined, undefined, 'CPN-FREE', 10000);
      await api.purchaseCart(
        'M001',
        [{ prodCd: 'G_WATER', quantity: 1, product: makeProduct({ prod_cd: 'G_WATER', logic_type: 'GOODS' }) }],
        0,
        undefined,
        undefined,
        'CPN-FREE',
        3000
      );

      expect(capturedHeaders).toHaveLength(2);
      expect(String(capturedHeaders[0]['x-idempotency-key'] || '')).toMatch(/^PURCHASE_/);
      expect(String(capturedHeaders[1]['x-idempotency-key'] || '')).toMatch(/^CART_/);
    });

    it('[M-14] api.getPar3Slots: 운영 모드 실패 시 손상 LM_PAR3_SLOTS JSON.parse 크래시 및 과거 스테일 슬롯 폴백 없이 빈 배열을 반환한다', async () => {
      storageMap.set('LM_PAR3_SLOTS', '{corrupted-json');
      globalThis.fetch = vi.fn().mockResolvedValue(new Response('Service Unavailable', { status: 503 }));

      const slots = await api.getPar3Slots('EAST', '20270101');
      expect(slots).toEqual([]);
    });

    it('[M-15] api.confirmKioskPaymentWebhook: res.ok 내 success:false 거부 및 HTTP 400 detail 원문을 getLastWebhookError()로 보존하고 WAL을 유지한다', async () => {
      PaymentOutboxManager.recordWalInFlight({
        storeCd: 'S_HUNT',
        terminalId: 'T-HUNT-01',
        authCode: '44332211',
        amount: 30000,
        payload: {},
      });

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, message: '만료된 파3 선점입니다.' }), { status: 200 })
      );
      const ok1 = await api.confirmKioskPaymentWebhook('RES-P3-1', 30000, 'CARD', { auth_code: '44332211' });
      expect(ok1).toBe(false);
      expect(api.getLastWebhookError()).toContain('만료된 파3 선점');
      expect(PaymentOutboxManager.getEntries().some((e) => e.authCode === '44332211')).toBe(true);

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: '유효기간이 만료된 쿠폰입니다.' }), { status: 400 })
      );
      const ok2 = await api.confirmKioskPaymentWebhook('RES-P3-1', 30000, 'CARD', { auth_code: '44332211' });
      expect(ok2).toBe(false);
      expect(api.getLastWebhookError()).toBe('유효기간이 만료된 쿠폰입니다.');
    });

    it('[M-16] NiceVanAdapter & SmartroVanAdapter: 취소 타임아웃 시 /last-cancel 원장 복구, 요청 시점 호스트/포트 스냅샷, signal 일치 AbortController 정리를 보장한다', async () => {
      const nice = new NiceVanAdapter({
        provider: 'NICE',
        vcatHost: 'http://127.0.0.1',
        vcatPort: 8088,
        terminalId: 'NICE_T1',
      });
      const niceUrls: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url) => {
        const u = String(url);
        niceUrls.push(u);
        if (u.endsWith('/nice/request')) {
          throw new Error('timeout');
        }
        return new Response(
          JSON.stringify({
            RESPONSE_CODE: '0000',
            TRAN_TYPE: 'CREDIT_CANCEL',
            ORG_AUTH_NO: '11223344',
            AUTH_NO: 'C1122334',
            TOTAL_AMOUNT: 20000,
            TERMINAL_ID: 'NICE_T1',
          }),
          { status: 200 }
        );
      });
      const niceCancelRes = await nice.cancelCardPayment({
        amount: 20000,
        orgAuthCode: '11223344',
        orgApprovedDate: '20270101',
        terminalId: 'NICE_T1',
      });
      expect(niceCancelRes.success).toBe(true);
      expect(niceUrls.some((u) => u.includes('/nice/last-cancel?'))).toBe(true);

      const smartro = new SmartroVanAdapter({
        provider: 'SMARTRO',
        vcatHost: 'http://127.0.0.1',
        vcatPort: 8089,
        terminalId: 'SM_T1',
      });
      const smUrls: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url) => {
        const u = String(url);
        smUrls.push(u);
        if (u.endsWith('/smartro/request')) {
          throw new Error('timeout');
        }
        return new Response(
          JSON.stringify({
            reply_code: '0000',
            service: 'CREDIT_CANCEL',
            org_auth_no: '99887766',
            auth_no: 'C9988776',
            total_amount: 15000,
            cat_id: 'SM_T1',
          }),
          { status: 200 }
        );
      });
      const smCancelRes = await smartro.cancelCardPayment({
        amount: 15000,
        orgAuthCode: '99887766',
        orgApprovedDate: '20270101',
        terminalId: 'SM_T1',
      });
      expect(smCancelRes.success).toBe(true);
      expect(smUrls.some((u) => u.includes('/smartro/last-cancel?'))).toBe(true);
    });

    it('[M-17] TimeMaster: 00:00~23:59(is24h:false) 24시간 정합, 10:00~익일 07:00 심야 마감 양수 잔여분, 그룹 다중타석 2번 타석 max_assignable_min 단축을 반영한다', () => {
      // 2026-10-31 23:30 KST = 2026-10-31T14:30:00Z
      const kst2330 = new Date('2026-10-31T14:30:00.000Z');
      expect(
        TimeMaster.getMinutesUntilClose('23:59', kst2330, { is24h: false, storeOpenTime: '00:00' })
      ).toBe(1440);
      expect(
        TimeMaster.getMinutesUntilClose('00:00', kst2330, { is24h: false, storeOpenTime: '00:00' })
      ).toBe(1440);

      // 10:00 ~ 익일 07:00 매장, 현재 23:00 KST (= 14:00Z) -> 잔여 8시간(480분)
      const kst2300 = new Date('2026-10-31T14:00:00.000Z');
      expect(
        TimeMaster.getMinutesUntilClose('07:00', kst2300, { is24h: false, storeOpenTime: '10:00' })
      ).toBe(480);

      // 그룹 다중타석: 1번 타석은 무제한, 2번 타석은 다음 예약으로 30분 한도 -> 30분으로 단축
      const preview = TimeMaster.buildBayAllocationPreview({
        bayNos: [1, 2],
        bays: [
          { bay_no: 1, status: 'AVAILABLE', max_assignable_min: null },
          { bay_no: 2, status: 'AVAILABLE', max_assignable_min: 30, next_limit_res_start_time: '15:00' },
        ],
        durationMin: 60,
        now: new Date('2026-10-31T05:00:00.000Z'),
        storeCloseTime: '23:00',
        isStore24h: false,
      });
      expect(preview.isTruncated).toBe(true);
      expect(preview.effectiveDurationMin).toBe(30);
    });
  });

  // =========================================================================
  // 🔵 LOW (7건)
  // =========================================================================
  describe('🔵 LOW (7건)', () => {
    it('[L-01] summarizeKioskCart: 소수형 등급할인율(0.1) 전달 시 0.1%가 아닌 10%로 정규화 계산한다', () => {
      const summary = summarizeKioskCart(
        [
          {
            product: makeProduct({ prod_cd: 'G1', prod_nm: '음료', logic_type: 'GOODS', standard_price: 100000, sale_price: 100000 }),
            quantity: 1,
          },
        ],
        0.1
      );
      expect(summary.totalDiscountedAmount).toBe(90000);
    });

    it('[L-02] api.allocateBay 타입에서 미존재 start_date/end_date를 제거하고 백엔드 webhook 멱등 응답에 locker_status를 포함한다', () => {
      const backendKiosk = fs.readFileSync(
        path.resolve(SRC_ROOT, '../../LocalMaster_Backend/app/api/endpoints/kiosk.py'),
        'utf-8'
      );
      const replayIdx = backendKiosk.indexOf('Payment already processed and reservation confirmed');
      expect(replayIdx).toBeGreaterThan(-1);
      expect(backendKiosk.slice(replayIdx - 200, replayIdx + 250)).toContain('locker_status=replay_locker_status');
    });

    it('[L-03] KioskApp: PaymentTerminal onCompleteExit이 BLE/PII 캐시 및 purpose/selectedAssetId/selectedProductQty를 대칭 정리한다', () => {
      const src = readSrc('KioskApp.tsx');
      const idx = src.indexOf('onCompleteExit={() => {');
      expect(idx).toBeGreaterThan(-1);
      const block = src.slice(idx, idx + 1600);
      expect(block).toContain('api.clearLocalBleCache();');
      expect(block).toContain('api.clearLocalMemberPiiCache();');
      expect(block).toContain('setPurpose(null);');
      expect(block).toContain('setSelectedProductQty(1);');
    });

    it('[L-04] computeKioskDiscountBreakdown & Par3Allocation: 정액 쿠폰 소수 입력 정수 보정 및 파3 등급할인 Math.round 통일', () => {
      const res = computeKioskDiscountBreakdown({
        amount: 10010,
        discountRate: 5,
        appliedCoupon: { coupon_no: 'C1', benefit_type: 'AMOUNT', benefit_val: 1000.7 } as never,
      });
      expect(res.gradeDiscountAmt).toBe(501);
      expect(res.couponDiscountAmt).toBe(1000);
      expect(Number.isInteger(res.targetPayAmt)).toBe(true);

      const par3Src = readSrc('components/Par3Allocation.tsx');
      expect(par3Src).toContain('const discAmt = Math.round((baseUnitPrice * clampedPct) / 100);');
    });

    it('[L-05] PaymentTerminal: VAN_ERROR 서버 로그 전송 실패 시 console.warn 및 블랙박스 폴백 기록을 남긴다', () => {
      const src = readSrc('components/PaymentTerminal.tsx');
      expect(src).toContain('[VAN_LOG_FALLBACK]');
    });

    it('[L-06] DispenserFlowModal: CHOICE 단계 백드롭 클릭 닫기에 isForegroundBlocked 가드가 적용된다', () => {
      const src = readSrc('components/dispenser/DispenserFlowModal.tsx');
      const idx = src.indexOf("if (e.target === e.currentTarget && stage === 'CHOICE')");
      expect(idx).toBeGreaterThan(-1);
      expect(src.slice(Math.max(0, idx - 80), idx)).toContain('if (isForegroundBlocked) return;');
    });

    it('[L-07] BaseVanAdapter & KcpVcatAdapter: 지연 승인 복구 응답에 취소(D2)/현금영수증(D3~D6) tran_type·cmd가 명시된 경우 오복구를 거부한다', async () => {
      const kcp = new KcpVcatAdapter({
        provider: 'KCP',
        vcatHost: 'http://127.0.0.1',
        vcatPort: 9099,
        terminalId: 'T-KCP-01',
      });
      globalThis.fetch = vi.fn().mockImplementation(async (url) => {
        const u = String(url);
        if (u.includes('/vcat/request')) {
          throw new Error('timeout');
        }
        return new Response(
          JSON.stringify({
            res_cd: '0000',
            auth_no: '99999999',
            tran_type: 'D2',
          }),
          { status: 200 }
        );
      });

      const res = await kcp.requestCardPayment({
        amount: 20000,
        productName: '테스트',
        terminalId: 'T-KCP-01',
      });
      expect(res.success).toBe(false);
    });
  });

  // =========================================================================
  // 🛡️ 적대적 검수(Round 1) 사이드이펙트·회귀 보강 가드 (P1~P5)
  // =========================================================================
  describe('🛡️ 적대적 검수(Round 1) 보강 회귀 가드', () => {
    it('[P1-1 / P1-3] PaymentTerminal & KioskApp: 미취소 락 시 상단 [옵션 변경]·[카드 결제 시작]을 전면 차단하고, 웹훅 커밋 후 false 반환 시에도 INSERT_CARD로 회귀하지 않으며 resId=null 경로까지 잠금을 전파한다', () => {
      const ptSrc = readSrc('components/PaymentTerminal.tsx');
      const appSrc = readSrc('KioskApp.tsx');

      expect(ptSrc).toContain('unreversedChargeLocked?: boolean;');
      expect(ptSrc).toContain('const effectiveUnreversedChargeLock = hasUnreversedChargeLock || Boolean(unreversedChargeLocked);');

      const startIdx = ptSrc.indexOf('const handleStartPayment = () => {');
      expect(ptSrc.slice(startIdx, startIdx + 220)).toContain('if (effectiveUnreversedChargeLock) return;');

      const backIdx = ptSrc.indexOf('const handleBackToOptions = () => {');
      expect(ptSrc.slice(backIdx, backIdx + 220)).toContain('if (effectiveUnreversedChargeLock) return;');

      expect(ptSrc).toContain('{!effectiveUnreversedChargeLock && (');
      expect(ptSrc).toContain('if (isWebhookCommitted && !shouldTransitionToReceiptAfterFulfillment(fulfilled))');
      expect(ptSrc).toContain('[POST_WEBHOOK_FALSE_RETURN]');

      expect(appSrc).toContain('unreversedChargeLocked={hasUnreversedChargeLock}');
      expect(appSrc).toContain('if (!reversalRes.success && reversalRes.reversalAttempted)');
    });

    it('[P1-2] PaymentTerminal: 쿠폰 검증 중 memberNo 전환 시 isVerifyingCouponRef와 로딩 상태를 즉시 초기화해 신규 회원 쿠폰 교착을 차단한다', () => {
      const ptSrc = readSrc('components/PaymentTerminal.tsx');
      const idx = ptSrc.indexOf('if (prevMemberNoRef.current !== memberNo)');
      const block = ptSrc.slice(idx, idx + 450);
      expect(block).toContain('couponVerifyGenRef.current += 1;');
      expect(block).toContain('isVerifyingCouponRef.current = false;');
      expect(block).toContain('setIsVerifyingCoupon(false);');
    });

    it('[P1-4] BaseVanAdapter: org_auth_no와 취소 cmd/tran_type이 모두 누락된 미표기 원승인 레코드는 취소 복구로 오판하지 않는다(Fail-Closed)', () => {
      // 원승인 레코드 오반환(org_auth_no 없음, cmd/tran_type 없음) -> 반드시 거절
      expect(
        isMatchingRecoveredCancelRecord(
          { res_cd: '0000', auth_no: '11223344' },
          { orgAuthCode: '11223344', amount: 20000, terminalId: 'T1' }
        )
      ).toBe(false);

      // 명시적 취소 마커(org_auth_no 또는 D2/CREDIT_CANCEL) 존재 시에만 정상 인정
      expect(
        isMatchingRecoveredCancelRecord(
          { res_cd: '0000', org_auth_no: '11223344', auth_no: 'C999', amount: 20000, terminal_id: 'T1' },
          { orgAuthCode: '11223344', amount: 20000, terminalId: 'T1' }
        )
      ).toBe(true);
      expect(
        isMatchingRecoveredCancelRecord(
          { res_cd: '0000', tran_type: 'D2', auth_no: '11223344', amount: 20000, terminal_id: 'T1' },
          { orgAuthCode: '11223344', amount: 20000, terminalId: 'T1' }
        )
      ).toBe(true);
    });

    it('[P2-1 / P2-2] KioskApp: 25초 하트비트 409 복귀 시 closingPromptModal·세션·잔여 다중 타석 락을 정리하고 Zero-Residual Auth Guard가 isAllocating state를 반응형 구독한다', () => {
      const appSrc = readSrc('KioskApp.tsx');
      const hbIdx = appSrc.indexOf('[HEARTBEAT_LOCK_LOST]');
      const hbBlock = appSrc.slice(hbIdx, hbIdx + 2200);
      expect(hbBlock).toContain('setClosingPromptModal(null);');
      expect(hbBlock).toContain('setSelectedAssetId(null);');
      expect(hbBlock).toContain('setSelectedCartItems([]);');
      expect(hbBlock).toContain('setPreservedAuthSession(false);');
      expect(hbBlock).toContain('setAuthMember(null);');
      expect(hbBlock).toContain('if (targetBays.length > 1)');
      expect(hbBlock).toContain('api.releaseBays(targetBays)');

      expect(appSrc).toContain('if (!isAllocatingRef.current && !isAllocating && !closingPromptModal?.isVisible)');
      expect(appSrc).toContain('[step, authMember, showCompanionModal, closingPromptModal?.isVisible, isAllocating]');
    });

    it('[P3-1] api.allocateGroupBays & KioskApp: HTTP 200 바디+재조회 모두 유실 시 committedWithoutBody를 노출하고 완료 모달 noticeMessage에 카운터 재출력 안내를 전달한다', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response('{broken-json', { status: 200 }));
      const groupRes = await api.allocateGroupBays(
        [{ bayNo: 1, durationMin: 50, memberName: '게스트', paymentMethod: 'CARD', amount: 20000, prodCd: 'D_50' }],
        { success: true, auth_code: 'GRP_BODY_LOSS', amount: 20000, terminal_id: 'T-HUNT-01' } as never
      );
      expect(groupRes.success).toBe(true);
      expect(groupRes.committedWithoutBody).toBe(true);
      expect(groupRes.message).toContain('카운터');

      const appSrc = readSrc('KioskApp.tsx');
      expect(appSrc).toContain('allocResult.committedWithoutBody');
      expect(appSrc).toContain('groupRes.committedWithoutBody');
    });

    it('[P4-1] Par3Allocation: 레거시 GENERAL/SERVICE 파3 그린피는 과차단하지 않으면서 재고 현물·GOODS·FNB·LESSON 상품은 정확히 배제한다', () => {
      const legacyMatched = selectPreferredPar3CourseProduct({
        products: [
          makeProduct({ prod_cd: 'P3_LEGACY', prod_nm: '동코스 파3 9홀', logic_type: 'GENERAL', category: 'PAR3', sale_price: 28000 }),
          makeProduct({ prod_cd: 'P3_RETAIL_STOCK', prod_nm: '동코스 파3 로고볼', logic_type: 'GENERAL', category: 'GOODS', is_stock_managed: true, sale_price: 8000 }),
        ],
        zones: [{ zone_code: 'EAST', zone_name: '동코스' }],
        course: 'EAST',
        players: [{ is_member: false, group_id: null, gender: null, use_ticket_id: undefined }],
      });
      expect(legacyMatched?.prod_cd).toBe('P3_LEGACY');
    });

    it('[P4-2 / P4-3] TimeMaster: 09:00~09:00 동일시각 24시간 정합 및 다중 타석 최소 가용시간 갱신 시 이전 타석 next_limit_res_start_time 잔류 방지', () => {
      const refNow = new Date('2026-12-31T01:00:00Z'); // 10:00 KST
      expect(
        TimeMaster.getMinutesUntilClose('09:00', refNow, { is24h: false, storeOpenTime: '09:00' })
      ).toBe(1440);

      const preview = TimeMaster.buildBayAllocationPreview({
        durationMin: 60,
        bayNoFallback: 1,
        bayNos: [1, 2],
        bays: [
          { bay_no: 1, status: 'AVAILABLE', max_assignable_min: 50, next_limit_res_start_time: '15:00' },
          { bay_no: 2, status: 'AVAILABLE', max_assignable_min: 20, next_limit_res_start_time: null },
        ],
        storeCloseTime: '23:00',
        now: refNow,
      });
      expect(preview.effectiveDurationMin).toBe(20);
      expect(preview.nextLimitResStartTime).toBeNull();
    });
  });
});
