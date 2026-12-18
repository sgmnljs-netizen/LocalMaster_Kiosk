import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { evaluateKioskTargetGroupEligibility } from '../../utils/kioskPurchaseEligibility';

describe('[W1-05] Kiosk Pre-VAN target-group eligibility guard in handleProductSelected & handleCartCheckout', () => {
  it('evaluateKioskTargetGroupEligibility distinguishes DELETED_GROUP_LOCKED, AUTH_REQUIRED, and GROUP_MISMATCH', () => {
    const activeGroupProd = {
      is_target_group_exclusive: true,
      target_group_ids: [10],
      target_group_names: ['VIP골프단'],
    };
    const deletedOnlyProd = {
      is_target_group_exclusive: true,
      has_deleted_target_group: true,
      target_group_ids: [],
      target_group_names: [],
    };

    const guestDeleted = evaluateKioskTargetGroupEligibility(deletedOnlyProd, {
      isAuthenticated: false,
    }) as { allowed: boolean; reason?: string };
    expect(guestDeleted.allowed).toBe(false);
    expect(guestDeleted.reason).toBe('DELETED_GROUP_LOCKED');

    const guestActive = evaluateKioskTargetGroupEligibility(activeGroupProd, {
      isAuthenticated: false,
    }) as { allowed: boolean; reason?: string };
    expect(guestActive.allowed).toBe(false);
    expect(guestActive.reason).toBe('AUTH_REQUIRED');

    const wrongMember = evaluateKioskTargetGroupEligibility(activeGroupProd, {
      isAuthenticated: true,
      memberGroupId: 99,
    }) as { allowed: boolean; reason?: string };
    expect(wrongMember.allowed).toBe(false);
    expect(wrongMember.reason).toBe('GROUP_MISMATCH');

    const rightMember = evaluateKioskTargetGroupEligibility(activeGroupProd, {
      isAuthenticated: true,
      memberGroupId: 10,
    }) as { allowed: boolean; reason?: string };
    expect(rightMember.allowed).toBe(true);
  });

  it('KioskApp handleProductSelected and handleCartCheckout enforce evaluateKioskTargetGroupEligibility before entering PAYMENT', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');

    const prodStart = appSrc.indexOf('const handleProductSelected = async');
    const cartStart = appSrc.indexOf('const handleCartCheckout = (', prodStart);
    const lockerStart = appSrc.indexOf('const handleLockerPaymentTriggered = async', cartStart);
    expect(prodStart).toBeGreaterThan(-1);
    expect(cartStart).toBeGreaterThan(prodStart);
    expect(lockerStart).toBeGreaterThan(cartStart);

    const prodSlice = appSrc.slice(prodStart, cartStart);
    expect(prodSlice).toContain('evaluateKioskTargetGroupEligibility(prod');
    expect(prodSlice).toContain("reason === 'AUTH_REQUIRED'");

    const cartSlice = appSrc.slice(cartStart, lockerStart);
    expect(cartSlice).toContain('evaluateKioskTargetGroupEligibility(line.product');
    expect(cartSlice).toContain("reason === 'AUTH_REQUIRED'");
  });
});
