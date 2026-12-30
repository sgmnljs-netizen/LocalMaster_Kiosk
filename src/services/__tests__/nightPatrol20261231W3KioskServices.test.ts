import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PaymentOutboxManager } from '../paymentResilience';
import { NiceVanAdapter } from '../van/adapters/NiceVanAdapter';
import { SmartroVanAdapter } from '../van/adapters/SmartroVanAdapter';

describe('Night Patrol 2026-12-31 W3 Kiosk Services Hardening', () => {
  const memStore = new Map<string, string>();
  const mockLocalStorage: Storage = {
    get length() {
      return memStore.size;
    },
    clear: () => memStore.clear(),
    getItem: (key: string) => memStore.get(key) ?? null,
    key: (idx: number) => Array.from(memStore.keys())[idx] ?? null,
    removeItem: (key: string) => {
      memStore.delete(key);
    },
    setItem: (key: string, value: string) => {
      memStore.set(key, String(value));
    },
  };

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockLocalStorage,
      configurable: true,
      writable: true,
    });
    memStore.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('PaymentOutboxManager drops permanently rejected (400/422) DLQ entries instead of infinite retry loop', async () => {
    PaymentOutboxManager.enqueuePendingDlq({
      storeCd: 'S_TEST',
      terminalId: 'KIOSK-01',
      authCode: 'AUTH400',
      amount: 10000,
      payload: { store_cd: 'S_TEST', auth_no: 'AUTH400', amount: 10000 },
    });
    expect(PaymentOutboxManager.getEntries()).toHaveLength(1);

    const res = await PaymentOutboxManager.flushPendingDlq(async () => ({
      ok: false,
      permanentReject: true,
    }));
    expect(res.flushed).toBe(0);
    expect(res.remaining).toBe(0);
    expect(PaymentOutboxManager.getEntries()).toHaveLength(0);
  });

  it('PaymentOutboxManager applies exponential backoff for transient errors without premature deletion, and drops only after 7d TTL', async () => {
    PaymentOutboxManager.enqueuePendingDlq({
      storeCd: 'S_TEST',
      terminalId: 'KIOSK-01',
      authCode: 'AUTH_TRANSIENT',
      amount: 15000,
      payload: { store_cd: 'S_TEST', auth_no: 'AUTH_TRANSIENT', amount: 15000 },
    });
    const sendFn = vi.fn(async () => ({ ok: false }));
    const r1 = await PaymentOutboxManager.flushPendingDlq(sendFn, { respectBackoff: true });
    expect(r1.remaining).toBe(1);
    expect(sendFn).toHaveBeenCalledTimes(1);

    // Scheduled 15s poll within backoff window MUST be skipped (no 15s spam, no deletion!)
    const r2 = await PaymentOutboxManager.flushPendingDlq(sendFn, { respectBackoff: true });
    expect(r2.remaining).toBe(1);
    expect(sendFn).toHaveBeenCalledTimes(1);

    // Online recovery / explicit immediate flush (default respectBackoff=false) bypasses backoff immediately!
    const rOnline = await PaymentOutboxManager.flushPendingDlq(sendFn);
    expect(rOnline.remaining).toBe(1);
    expect(sendFn).toHaveBeenCalledTimes(2);

    // Entry persists after transient failures (never wiped in 5 minutes!)
    const entries = PaymentOutboxManager.getEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].nextRetryAt).toBeTruthy();

    // When entry exceeds 7-day TTL (604,800,000ms) and nextRetryAt is due, it is finally expired
    const eightDaysAgo = new Date(Date.now() - 691_200_000).toISOString();
    entries[0].createdAt = eightDaysAgo;
    entries[0].nextRetryAt = eightDaysAgo;
    for (const [k] of memStore.entries()) {
      if (k.includes('OUTBOX')) memStore.set(k, JSON.stringify(entries));
    }
    const r3 = await PaymentOutboxManager.flushPendingDlq(sendFn);
    expect(r3.remaining).toBe(0);
  });

  it('NiceVanAdapter forwards vanTrNo, accepts response_code 0000, and preserves BUSINESS receiptType on cash receipt cancel', async () => {
    const adapter = new NiceVanAdapter({
      provider: 'NICE',
      terminalId: 'T_NICE_1',
      vcatHost: 'http://127.0.0.1',
      vcatPort: 8088,
    });

    const sentBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBodies.push(JSON.parse(String(init?.body || '{}')));
      return {
        ok: true,
        json: async () => ({
          response_code: '0000',
          auth_no: 'CXL999',
          auth_date: '20261231',
        }),
      } as unknown as Response;
    });

    const cardCancel = await adapter.cancelCardPayment({
      amount: 20000,
      orgAuthCode: 'ORG123',
      orgApprovedDate: '20261230',
      vanTrNo: 'VAN_TR_777',
      reason: '망취소',
    });
    expect(cardCancel.success).toBe(true);
    expect(sentBodies[0].TR_NO).toBe('VAN_TR_777');
    expect(sentBodies[0].van_tr_no).toBe('VAN_TR_777');
    expect(sentBodies[0].trade_no).toBe('VAN_TR_777');

    const cashCancel = await adapter.cancelCashReceipt({
      amount: 20000,
      orgAuthCode: 'CASH123',
      orgApprovedDate: '20261230',
      receiptType: 'BUSINESS',
      vanTrNo: 'CASH_TR_888',
    });
    expect(cashCancel.success).toBe(true);
    expect(cashCancel.receipt_type).toBe('BUSINESS');
    expect(sentBodies[1].RECEIPT_TYPE).toBe('BUSINESS');
    expect(sentBodies[1].van_tr_no).toBe('CASH_TR_888');
  });

  it('SmartroVanAdapter forwards vanTrNo, accepts response_code 0000, and preserves BUSINESS receiptType on cash receipt cancel', async () => {
    const adapter = new SmartroVanAdapter({
      provider: 'SMARTRO',
      terminalId: 'T_SMT_1',
      vcatHost: 'http://127.0.0.1',
      vcatPort: 8089,
    });

    const sentBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBodies.push(JSON.parse(String(init?.body || '{}')));
      return {
        ok: true,
        json: async () => ({
          response_code: '0000',
          auth_no: 'SMT_CXL',
          auth_date: '20261231',
        }),
      } as unknown as Response;
    });

    const cardCancel = await adapter.cancelCardPayment({
      amount: 30000,
      orgAuthCode: 'ORG456',
      orgApprovedDate: '20261230',
      vanTrNo: 'SMT_TR_999',
      reason: '망취소',
    });
    expect(cardCancel.success).toBe(true);
    expect(sentBodies[0].van_tr_no).toBe('SMT_TR_999');
    expect(sentBodies[0].TR_NO).toBe('SMT_TR_999');

    const cashCancel = await adapter.cancelCashReceipt({
      amount: 30000,
      orgAuthCode: 'CASH456',
      orgApprovedDate: '20261230',
      receiptType: 'BUSINESS',
      vanTrNo: 'SMT_CASH_TR',
    });
    expect(cashCancel.success).toBe(true);
    expect(cashCancel.receipt_type).toBe('BUSINESS');
    expect(sentBodies[1].receipt_type).toBe('BUSINESS');
    expect(sentBodies[1].van_tr_no).toBe('SMT_CASH_TR');
  });
});
