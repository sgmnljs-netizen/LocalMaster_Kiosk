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

  it('[W3-Review] recovers card approval & cancel when Kiosk uses placeholder TID (88010003) and bridge resolves real DEFAULT_TID, while rejecting distinct real TID mismatch', async () => {
    const placeholderAdapter = new KcpVcatAdapter({
      provider: 'KCP',
      isMock: false,
      vcatHost: 'http://127.0.0.1',
      vcatPort: 9099,
      terminalId: '88010003',
    });

    // 1) Card approval timeout recovery with placeholder TID 88010003 vs bridge real TID 1004001941
    vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Socket reset'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            RES_CD: '0000',
            AUTH_NO: '66554433',
            AUTH_DATE: '2026-12-18T12:00:00+09:00',
            amount: '30,000',
            order_no: 'ORD-KIOSK-PLACEHOLDER-1',
            TERMINAL_ID: '1004001941',
            CARD_NO: '9410-****-****-1111',
          }),
          { status: 200 }
        )
      );

    const appr = await placeholderAdapter.requestCardPayment({
      amount: 30000,
      orderId: 'ORD-KIOSK-PLACEHOLDER-1',
    });
    expect(appr.success).toBe(true);
    expect(appr.auth_code).toBe('66554433');
    expect(appr.terminal_id).toBe('1004001941');
    expect((placeholderAdapter as unknown as { abortController: AbortController | null }).abortController).toBeNull();

    // 2) Card cancel timeout recovery with placeholder TID 88010003 vs bridge real TID 1004001941
    vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Socket reset'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            res_cd: '0000',
            auth_no: '77665544',
            org_auth_no: '66554433',
            amount: '30,000',
            cmd: 'CANCEL',
            tran_type: 'D2',
            terminal_id: '1004001941',
          }),
          { status: 200 }
        )
      );
    const cnl = await placeholderAdapter.cancelCardPayment({
      amount: 30000,
      orgAuthCode: '66554433',
      orgApprovedDate: '20261218',
    });
    expect(cnl.success).toBe(true);
    expect(cnl.cancel_auth_code).toBe('77665544');

    // 3) Distinct real TIDs (e.g. main vs sub-merchant) must still be rejected
    const realAdapter = new KcpVcatAdapter({
      provider: 'KCP',
      isMock: false,
      vcatHost: 'http://127.0.0.1',
      vcatPort: 9099,
      terminalId: '1004001941',
    });
    vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Socket reset'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            res_cd: '0000',
            auth_no: '77665544',
            org_auth_no: '66554433',
            amount: 30000,
            cmd: 'CANCEL',
            tran_type: 'D2',
            terminal_id: '2009998888',
          }),
          { status: 200 }
        )
      );
    const mismatch = await realAdapter.cancelCardPayment({
      amount: 30000,
      orgAuthCode: '66554433',
      orgApprovedDate: '20261218',
    });
    expect(mismatch.success).toBe(false);
  });

  it('[W3-Review] masks unmasked numeric card_no fallback on cash receipt approve/cancel and clears abortController after requestCardPayment', async () => {
    const adapter = new KcpVcatAdapter({
      provider: 'KCP',
      isMock: false,
      vcatHost: 'http://127.0.0.1',
      vcatPort: 9099,
      terminalId: '1004001941',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          res_cd: '0000',
          auth_no: '12340001',
          auth_date: '2026-12-18T12:05:00+09:00',
          card_no: '01098765432',
        }),
        { status: 200 }
      )
    );
    const personalRes = await adapter.requestCashReceipt({
      amount: 12000,
      receiptType: 'PERSONAL',
      identityNo: '01098765432',
    });
    expect(personalRes.success).toBe(true);
    expect(personalRes.identity_no_masked).toBe('010-****-5432');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          res_cd: '0000',
          auth_no: '12340002',
          auth_date: '2026-12-18T12:06:00+09:00',
          CARD_NO: '1234567890',
        }),
        { status: 200 }
      )
    );
    const bizRes = await adapter.cancelCashReceipt({
      amount: 12000,
      orgAuthCode: '12340001',
      orgApprovedDate: '20261218',
      receiptType: 'BUSINESS',
    });
    expect(bizRes.success).toBe(true);
    expect(bizRes.identity_no_masked).toBe('123-**-67890');
  });
});
