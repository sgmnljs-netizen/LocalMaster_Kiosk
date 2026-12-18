import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

describe('[W1-06a] ShortgameWalkinKiosk unmount late-approval auto-reversal, WAL tracking, and sub-merchant VAN snapshot', () => {
  it('ShortgameWalkinKiosk snapshots routed van_provider/vcat_port, records WAL, and auto-reverses delayed approvals arriving after unmount', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../components/ShortgameWalkinKiosk.tsx'),
      'utf-8'
    );

    expect(src).toContain('PaymentOutboxManager');
    expect(src).toContain('PaymentOutboxManager.recordWalInFlight(');
    expect(src).toContain('PaymentOutboxManager.removeByAuthCode(');

    const checkoutStart = src.indexOf('const handlePaidCheckout = async');
    expect(checkoutStart).toBeGreaterThan(-1);
    const checkoutSlice = src.slice(checkoutStart);

    // Must attach routedProvider/routedPort to cardApproval for isolated reversal
    expect(checkoutSlice).toContain('van_provider: rawApproval.van_provider ?? routedProvider');
    expect(checkoutSlice).toContain('vcat_port: rawApproval.vcat_port ?? routedPort');

    // After startPayment succeeds, must check !isMountedRef.current BEFORE calling issueShortgameTicket
    const startPayIdx = checkoutSlice.indexOf('vanPayment.startPayment(');
    const issueIdx = checkoutSlice.indexOf('api.issueShortgameTicket(', startPayIdx);
    expect(startPayIdx).toBeGreaterThan(-1);
    expect(issueIdx).toBeGreaterThan(startPayIdx);
    const betweenSlice = checkoutSlice.slice(startPayIdx, issueIdx);
    expect(betweenSlice).toContain('if (!isMountedRef.current)');
    expect(betweenSlice).toContain('executeKioskAutoReversal(');
  });
});
