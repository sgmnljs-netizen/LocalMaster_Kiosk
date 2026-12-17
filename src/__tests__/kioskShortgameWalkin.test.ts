import { describe, expect, it } from 'vitest';
import {
  computeKioskShortgamePricing,
  isKioskGuestWalkinPackage,
  isKioskShortgameDailyOnlyProduct,
  resolveKioskWalkinPackageBayDurationMin,
} from '../utils/kioskShortgameUtils';
import { buildKioskShortgameTicketSlipPayload } from '../utils/kioskSlipPrinter';
import { KioskEscPosPrinterService } from '../services/printer/escpos_printer';
import { evaluateDailyPassEligibility, resolveKioskProductDurationMin } from '../utils/kioskProductSpecSummary';
import type { Product } from '../services/api';

describe('Kiosk Shortgame Walk-in, Way-A Guest Package & Thermal Ticket', () => {
  it('detects Way-A guest walkin package and extracts BAY child duration_min', () => {
    const wayAPkg: Product = {
      prod_cd: 'PKG-WALKIN-1',
      prod_nm: '일일타석 60분 + 숏게임 9홀 패키지',
      standard_price: 25000,
      sale_price: 22000,
      logic_type: 'COMPLEX',
      duration_min: 0,
      allow_guest_package_walkin: true,
      meta_data: { allow_guest_package_walkin: true },
      bundle_items: [
        {
          child_prod_cd: 'DAY-60',
          prod_nm: '일일타석 60분',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 60,
          child_access_rules: { allowed_categories: ['BAY'] },
        },
        {
          child_prod_cd: 'SG-9H',
          prod_nm: '숏게임 9홀',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 90,
          child_access_rules: { allowed_categories: ['PAR3'] },
        },
      ],
    };

    expect(isKioskGuestWalkinPackage(wayAPkg)).toBe(true);
    expect(isKioskShortgameDailyOnlyProduct(wayAPkg)).toBe(false);
    expect(resolveKioskWalkinPackageBayDurationMin(wayAPkg, 45)).toBe(60);

    const regularComplex: Product = {
      prod_cd: 'PKG-REG-1',
      prod_nm: '정기권 + 라카 패키지',
      standard_price: 300000,
      logic_type: 'COMPLEX',
      meta_data: {},
    };
    expect(isKioskGuestWalkinPackage(regularComplex)).toBe(false);
  });

  it('distinguishes standalone shortgame PAR3 daily tickets from bay daily tickets', () => {
    const sgDaily: Product = {
      prod_cd: 'SG-9H',
      prod_nm: '숏게임 9홀 일일권',
      standard_price: 13000,
      sale_price: 13000,
      logic_type: 'DAILY',
      linked_member_price: 6000,
      shortgame_label: '9홀',
      access_rules: { allowed_categories: ['PAR3'] },
    };
    const bayDaily: Product = {
      prod_cd: 'DAY-60',
      prod_nm: '일일타석 60분',
      standard_price: 18000,
      logic_type: 'DAILY',
      access_rules: { allowed_categories: ['BAY'] },
    };

    expect(isKioskShortgameDailyOnlyProduct(sgDaily)).toBe(true);
    expect(isKioskShortgameDailyOnlyProduct(bayDaily)).toBe(false);
  });

  it('computes multi-qty Kiosk shortgame checkout pricing (1st member benefit + companion regular)', () => {
    const res = computeKioskShortgamePricing({
      salePrice: 13000,
      linkedMemberPrice: 6000,
      qty: 3,
      hasActivePracticePass: true,
      memberBenefitMaxQty: 1,
      memberBenefitUsedToday: 0,
    });
    expect(res.grossAmount).toBe(39000);
    expect(res.benefitAppliedQty).toBe(1);
    expect(res.regularQty).toBe(2);
    expect(res.memberBenefitDiscount).toBe(7000);
    expect(res.finalPayAmount).toBe(32000);

    // Guest pays regular price
    const guestRes = computeKioskShortgamePricing({
      salePrice: 13000,
      linkedMemberPrice: 6000,
      qty: 2,
      hasActivePracticePass: false,
      memberBenefitMaxQty: 1,
      memberBenefitUsedToday: 0,
    });
    expect(guestRes.memberBenefitDiscount).toBe(0);
    expect(guestRes.finalPayAmount).toBe(26000);
  });

  it('builds ESC/POS thermal buffer for shortgame walkin ticket slip with large sequence badge', () => {
    const payload = buildKioskShortgameTicketSlipPayload({
      seqDisplay: '#014',
      shortgameLabel: '9홀',
      productName: '숏게임 9홀 일일권',
      categoryName: '숏게임',
      memberName: '김철수',
      memberNo: 'M001',
      issuedAt: '2026-12-16T09:15:00+09:00',
      expiresAt: '2026-12-16T13:15:00+09:00',
      expectedMin: 60,
      storeInfo: {
        store_name: '중원골프연습장',
        biz_no: '123-45-67890',
        ceo_name: '홍길동',
        tel: '031-000-0000',
        address: '경기도 성남시',
      },
      tradeDt: '2026-12-16 09:15:00',
    });

    expect(payload.pay_method).toBe('SHORTGAME_SLIP');
    expect(payload.slip_meta?.is_shortgame_ticket).toBe(true);
    expect(payload.slip_meta?.seq_display).toBe('#014');

    const printer = new KioskEscPosPrinterService(80);
    const bytes = printer.buildReceiptBuffer({
      storeName: payload.store_info.store_name,
      receiptNo: payload.receipt_no,
      tradeDate: payload.trade_dt,
      memberName: payload.member_name,
      payMethod: payload.pay_method,
      payAmount: 0,
      footerMessage: payload.footer_message,
      slipMeta: payload.slip_meta || undefined,
    });
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).toContain('[ 숏게임 입 장 권 ]');
    expect(decoded).toContain('#014');
    expect(decoded).toContain('9홀');
    expect(decoded).toContain('김철수');
  });

  it('[B-8] resolveKioskProductDurationMin & evaluateDailyPassEligibility respect 90-min Way-A BAY child duration', () => {
    const wayA90Pkg: Product = {
      prod_cd: 'PKG-WALKIN-90',
      prod_nm: '일일 90분 + 숏게임 9홀',
      standard_price: 30000,
      sale_price: 28000,
      logic_type: 'COMPLEX',
      duration_min: 0,
      allow_guest_package_walkin: true,
      meta_data: { allow_guest_package_walkin: true },
      bundle_items: [
        {
          child_prod_cd: 'DAY-90',
          prod_nm: '일일타석 90분',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 90,
          child_access_rules: { allowed_scheduler_categories: ['BAY'] },
        },
        {
          child_prod_cd: 'SG-9H',
          prod_nm: '숏게임 9홀',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 60,
          child_access_rules: { allowed_scheduler_categories: ['PAR3'] },
        },
      ],
    };

    expect(resolveKioskProductDurationMin(wayA90Pkg)).toBe(90);
    const elig = evaluateDailyPassEligibility(wayA90Pkg, { maxAssignableMin: 60 });
    expect(elig.eligible).toBe(false);
    expect(elig.reasonCode).toBe('DURATION_EXCEEDED');
  });

  it('[DH-9] evaluateDailyPassEligibility enforces Way-A bay_child floor/zone and time-window rules', () => {
    const wayAFloor1Morning: Product = {
      prod_cd: 'PKG-WALKIN-1F-AM',
      prod_nm: '1층 오전 90분 + 파3 9홀',
      standard_price: 28000,
      sale_price: 25000,
      logic_type: 'COMPLEX',
      duration_min: 0,
      allow_guest_package_walkin: true,
      meta_data: { allow_guest_package_walkin: true },
      access_rules: {},
      bundle_items: [
        {
          child_prod_cd: 'DAY-1F-AM',
          prod_nm: '1층 오전 90분',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 90,
          child_access_rules: {
            allowed_scheduler_categories: ['BAY'],
            allowed_zones: ['1F'],
            available_start_time: '06:00',
            available_end_time: '12:00',
          },
        },
        {
          child_prod_cd: 'SG-9H',
          prod_nm: '숏게임 9홀',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 60,
          child_access_rules: { allowed_scheduler_categories: ['PAR3'] },
        },
      ],
    };

    // 2F 타석 선택 시 bay_child 1F 전용 구역 위반으로 사전 차단
    const wrongFloor = evaluateDailyPassEligibility(wayAFloor1Morning, {
      selectedBay: { bay_no: 201, floor: '2F', zone_code: 'BAY', status: 'AVAILABLE' } as Parameters<
        typeof evaluateDailyPassEligibility
      >[1]['selectedBay'],
      now: new Date('2026-12-16T01:00:00Z'), // 10:00 KST
    });
    expect(wrongFloor.eligible).toBe(false);
    expect(wrongFloor.reasonCode).toBe('ZONE_MISMATCH');

    // 1F 타석이지만 오후 15:00 KST -> bay_child 오전 시간대 위반으로 사전 차단
    const wrongTime = evaluateDailyPassEligibility(wayAFloor1Morning, {
      selectedBay: { bay_no: 101, floor: '1F', zone_code: 'BAY', status: 'AVAILABLE' } as Parameters<
        typeof evaluateDailyPassEligibility
      >[1]['selectedBay'],
      now: new Date('2026-12-16T06:00:00Z'), // 15:00 KST
    });
    expect(wrongTime.eligible).toBe(false);
    expect(wrongTime.reasonCode).toBe('SCHEDULE_MISMATCH');

    // 1F 타석 + 오전 10:00 KST -> 정상 통과
    const valid = evaluateDailyPassEligibility(wayAFloor1Morning, {
      selectedBay: { bay_no: 101, floor: '1F', zone_code: 'BAY', status: 'AVAILABLE' } as Parameters<
        typeof evaluateDailyPassEligibility
      >[1]['selectedBay'],
      now: new Date('2026-12-16T01:00:00Z'), // 10:00 KST
    });
    expect(valid.eligible).toBe(true);
  });

  it('[Zero-Regression H-4] does not misclassify normal BAY daily products with empty linked_member_price, empty array short-circuit, or floor/BAY aliases', () => {
    // 1) 빈 문자열 linked_member_price는 오탐 금지
    const emptyLmpBay: Product = {
      prod_cd: 'DAY-EMPTY-LMP',
      prod_nm: '일반 일일권',
      standard_price: 15000,
      logic_type: 'DAILY',
      access_rules: {},
      meta_data: { linked_member_price: '' },
    };
    expect(isKioskShortgameDailyOnlyProduct(emptyLmpBay)).toBe(false);

    // 2) allowed_categories: ['PAR3'] + allowed_zones: ['BAY'] 공용 상품은 PAR3 전용이 아님
    const mergedBayPar3: Product = {
      prod_cd: 'DAY-MERGED',
      prod_nm: '타석+파3 공용 일일권',
      standard_price: 20000,
      logic_type: 'DAILY',
      access_rules: { allowed_categories: ['PAR3'], allowed_zones: ['BAY'] },
    };
    expect(isKioskShortgameDailyOnlyProduct(mergedBayPar3)).toBe(false);

    // 3) allowed_categories: [] + allowed_zones: ['PAR3'] 빈 배열 단락 없이 PAR3 정상 탐지
    const emptyCatArrPar3: Product = {
      prod_cd: 'SG-ARR',
      prod_nm: '파3 9홀',
      standard_price: 13000,
      logic_type: 'DAILY',
      access_rules: { allowed_categories: [], allowed_zones: ['PAR3'] },
    };
    expect(isKioskShortgameDailyOnlyProduct(emptyCatArrPar3)).toBe(true);

    // 4) 층수/별칭(1F, BAT) + PAR3 공용 일일권은 PAR3 전용으로 오탐 금지
    const floor1Par3: Product = {
      prod_cd: 'DAY-1F-PAR3',
      prod_nm: '1층 타석+파3',
      standard_price: 22000,
      logic_type: 'DAILY',
      access_rules: { allowed_zones: ['1F', 'PAR3'] },
    };
    const batPar3: Product = {
      prod_cd: 'DAY-BAT-PAR3',
      prod_nm: '타석+파3',
      standard_price: 22000,
      logic_type: 'DAILY',
      access_rules: { allowed_zones: ['BAT', 'PAR3'] },
    };
    expect(isKioskShortgameDailyOnlyProduct(floor1Par3)).toBe(false);
    expect(isKioskShortgameDailyOnlyProduct(batPar3)).toBe(false);

    // 5) logic_type='PAR3': 1회성/워크인 입장권은 차단하되, 기간권(days>0)·횟수권(total_count>0) 파3 정기권은 ProductShop 노출 보존
    const par3WalkinSingle: Product = {
      prod_cd: 'PAR3-SINGLE',
      prod_nm: '파3 1회 입장권',
      standard_price: 15000,
      logic_type: 'PAR3',
    };
    const par3WalkinMeta: Product = {
      prod_cd: 'PAR3-WALKIN-META',
      prod_nm: '숏게임 9홀',
      standard_price: 13000,
      logic_type: 'PAR3',
      days: 1,
      meta_data: { shortgame_label: '9홀', linked_member_price: 6000 },
    };
    const par3MonthlyPass: Product = {
      prod_cd: 'PAR3-PASS-1M',
      prod_nm: '파3 정기권 1개월',
      standard_price: 200000,
      logic_type: 'PAR3',
      days: 30,
      duration_min: 60,
    };
    expect(isKioskShortgameDailyOnlyProduct(par3WalkinSingle)).toBe(true);
    expect(isKioskShortgameDailyOnlyProduct(par3WalkinMeta)).toBe(true);
    expect(isKioskShortgameDailyOnlyProduct(par3MonthlyPass)).toBe(false);
  });

  it('[Zero-Regression L-4] does not treat string "false" is_shortgame_ticket as a shortgame thermal ticket', () => {
    const printer = new KioskEscPosPrinterService(80);
    const bytes = printer.buildReceiptBuffer({
      storeName: '일반연습장',
      receiptNo: 'R-NORMAL-1',
      tradeDate: '2026-12-16 10:00:00',
      memberName: '홍길동',
      payMethod: 'CARD',
      payAmount: 18000,
      slipMeta: { is_shortgame_ticket: 'false' as unknown as boolean },
    });
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded).not.toContain('[ 숏게임 입 장 권 ]');
  });
});
