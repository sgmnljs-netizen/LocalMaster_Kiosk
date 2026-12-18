import { afterEach, describe, expect, it, vi } from 'vitest';
import { KcpVcatAdapter } from '../van/adapters/KcpVcatAdapter';

describe('[W1-03] Kiosk KcpVcatAdapter cash receipt cancel metadata parity and abortController cleanup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves BUSINESS and VOLUNTARY receipt_type, van_tr_no, and identity_no_masked on cancelCashReceipt success/error/exception', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          res_cd: '0000',
          auth_no: '77889900',
          auth_date: '2026-12-18T11:30:00+09:00',
          card_no: '123-**-67890',
          van_tr_no: 'KCP-CASH-CNL-01',
          terminal_id: '1004001941',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const adapter = new KcpVcatAdapter({
      provider: 'KCP',
      isMock: false,
      vcatHost: 'http://127.0.0.1',
      vcatPort: 8090,
      terminalId: '1004001941',
    });

    const bizCancel = await adapter.cancelCashReceipt({
      orgAuthCode: '11223344',
      orgApprovedDate: '20261218',
      amount: 55000,
      receiptType: 'BUSINESS',
      vanTrNo: 'ORG-TR-01',
    });
    expect(bizCancel.success).toBe(true);
    expect(bizCancel.receipt_type).toBe('BUSINESS');
    expect(bizCancel.van_tr_no).toBe('KCP-CASH-CNL-01');
    expect(bizCancel.identity_no_masked).toBe('123-**-67890');

    // Rejected response must still preserve VOLUNTARY receipt_type
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          res_cd: '9999',
          res_msg: '거절',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const volReject = await adapter.cancelCashReceipt({
      orgAuthCode: '11223344',
      orgApprovedDate: '20261218',
      amount: 10000,
      receiptType: 'VOLUNTARY',
    });
    expect(volReject.success).toBe(false);
    expect(volReject.receipt_type).toBe('VOLUNTARY');

    // Network exception must still preserve BUSINESS receipt_type
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Connection refused'));
    const bizErr = await adapter.cancelCashReceipt({
      orgAuthCode: '11223344',
      orgApprovedDate: '20261218',
      amount: 55000,
      receiptType: 'BUSINESS',
    });
    expect(bizErr.success).toBe(false);
    expect(bizErr.receipt_type).toBe('BUSINESS');
  });

  it('clears internal abortController after requestCashReceipt and cancelCashReceipt settle', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          res_cd: '0000',
          auth_no: '12345678',
          auth_date: '2026-12-18T11:31:00+09:00',
          IDENTITY_NO_MASKED: '010-****-4612',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const adapter = new KcpVcatAdapter({
      provider: 'KCP',
      isMock: false,
      vcatHost: 'http://127.0.0.1',
      vcatPort: 8090,
      terminalId: '1004001941',
    });

    const issued = await adapter.requestCashReceipt({
      amount: 10000,
      receiptType: 'PERSONAL',
      identityNo: '01032284612',
    });
    expect(issued.success).toBe(true);
    expect(issued.identity_no_masked).toBe('010-****-4612');
    expect((adapter as unknown as { abortController: AbortController | null }).abortController).toBeNull();

    await adapter.cancelCashReceipt({
      orgAuthCode: '12345678',
      orgApprovedDate: '20261218',
      amount: 10000,
      receiptType: 'PERSONAL',
    });
    expect((adapter as unknown as { abortController: AbortController | null }).abortController).toBeNull();
  });
});
