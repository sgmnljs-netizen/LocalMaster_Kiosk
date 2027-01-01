import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateKioskCouponEligibility,
  shouldBlockKioskWalletCouponSelection,
} from '../PaymentTerminal';
import type { KioskCouponItem } from '../../services/api';

describe('Step 4 Kiosk PaymentTerminal Coupon Race, Validity & Cross-Customer Guards', () => {
  const baseCoupon: KioskCouponItem = {
    coupon_no: 'CPN-K-001',
    coupon_nm: '타석 5,000원 할인',
    benefit_type: 'FIX',
    benefit_val: 5000,
    min_order_amt: 20000,
    status_cd: 'UNUSED',
    valid_from: '20260101',
    valid_to: '20271231',
    target_categories: ['DAILY'],
  };

  it('rejects expired, future-dated, and already-used/revoked coupons before VAN approval', () => {
    const expired = evaluateKioskCouponEligibility(
      { ...baseCoupon, valid_to: '20270101' },
      { amount: 30000, assignedBayNo: 1, productCategory: 'DAILY', todayYmd: '20270102' }
    );
    expect(expired.eligible).toBe(false);
    expect(expired.reason).toContain('만료');

    const notYetStarted = evaluateKioskCouponEligibility(
      { ...baseCoupon, valid_from: '20270110' },
      { amount: 30000, assignedBayNo: 1, productCategory: 'DAILY', todayYmd: '20270102' }
    );
    expect(notYetStarted.eligible).toBe(false);
    expect(notYetStarted.reason).toContain('시작');

    const used = evaluateKioskCouponEligibility(
      { ...baseCoupon, status_cd: 'USED' },
      { amount: 30000, assignedBayNo: 1, productCategory: 'DAILY', todayYmd: '20270102' }
    );
    expect(used.eligible).toBe(false);

    const valid = evaluateKioskCouponEligibility(baseCoupon, {
      amount: 30000,
      assignedBayNo: 1,
      productCategory: 'DAILY',
      todayYmd: '20270102',
    });
    expect(valid.eligible).toBe(true);
  });

  it('blocks wallet coupon selection while VAN approval (isProcessing), ready-to-pay, or verification is in progress', () => {
    expect(
      shouldBlockKioskWalletCouponSelection({
        isProcessing: true,
        isReadyToPay: false,
        isVerifyingCoupon: false,
      })
    ).toBe(true);
    expect(
      shouldBlockKioskWalletCouponSelection({
        isProcessing: false,
        isReadyToPay: true,
        isVerifyingCoupon: false,
      })
    ).toBe(true);
    expect(
      shouldBlockKioskWalletCouponSelection({
        isProcessing: false,
        isReadyToPay: false,
        isVerifyingCoupon: true,
      })
    ).toBe(true);
    expect(
      shouldBlockKioskWalletCouponSelection({
        isProcessing: false,
        isReadyToPay: false,
        isVerifyingCoupon: false,
      })
    ).toBe(false);
  });

  it('PaymentTerminal guards handleSelectMemberCoupon and serial-refresh setMemberCoupons against cross-customer stale race', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../PaymentTerminal.tsx'),
      'utf-8'
    );
    // 1) handleSelectMemberCoupon must guard via shouldBlockKioskWalletCouponSelection
    const selectIdx = src.indexOf('const handleSelectMemberCoupon =');
    expect(selectIdx).toBeGreaterThan(-1);
    const selectSlice = src.slice(selectIdx, selectIdx + 450);
    expect(selectSlice).toContain('shouldBlockKioskWalletCouponSelection');

    // 2) serial coupon post-registration getMemberCoupons().then(...) must verify mount, generation & memberNo
    const refreshIdx = src.indexOf('api.getMemberCoupons(effectiveMemberNo).then(');
    expect(refreshIdx).toBeGreaterThan(-1);
    const refreshSlice = src.slice(refreshIdx, refreshIdx + 420);
    expect(refreshSlice).toContain('isMountedRef.current');
    expect(refreshSlice).toContain('couponVerifyGenRef.current !== myCouponVerifyGen');
    expect(refreshSlice).toContain('latestMemberNoRef.current');
  });
});
