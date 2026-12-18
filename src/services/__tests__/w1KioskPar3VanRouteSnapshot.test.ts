import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

describe('[W1-06b] Par3Allocation heterogeneous sub-merchant port fallback and VAN snapshot on auto-reversal', () => {
  it('avoids cross-provider main vcatPort fallback and snapshots van_provider/vcat_port onto approval for late/webhook reversal', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../components/Par3Allocation.tsx'),
      'utf-8'
    );

    const payStart = src.indexOf('const runRealCardPayment = async');
    const rollbackStart = src.indexOf('const rollbackVanApprovalIfNeeded = async', payStart);
    expect(payStart).toBeGreaterThan(-1);
    expect(rollbackStart).toBeGreaterThan(payStart);
    const paySlice = src.slice(payStart, rollbackStart);

    // Must not blindly fallback to settings.vcatPort across heterogeneous VAN providers
    expect(paySlice).not.toContain('sanitizeVanPort(routeRes.vcat_port || settings.vcatPort');
    expect(paySlice).toContain('routedProvider === mainProvider');

    // Must attach routedProvider and routedPort onto late-approval & confirm webhook vanResult
    const lateStart = paySlice.indexOf('rollbackVanApprovalIfNeeded(');
    expect(lateStart).toBeGreaterThan(-1);
    const lateBlock = paySlice.slice(lateStart, lateStart + 650);
    expect(lateBlock).toContain('van_provider: approval.van_provider ?? routedProvider');
    expect(lateBlock).toContain('vcat_port: approval.vcat_port ?? routedPort');

    const confirmStart = paySlice.indexOf('await executeConfirmWebhook(\n        resId');
    expect(confirmStart).toBeGreaterThan(-1);
    const confirmBlock = paySlice.slice(confirmStart, confirmStart + 550);
    expect(confirmBlock).toContain('van_provider: approval.van_provider ?? routedProvider');
    expect(confirmBlock).toContain('vcat_port: approval.vcat_port ?? routedPort');
  });
});
