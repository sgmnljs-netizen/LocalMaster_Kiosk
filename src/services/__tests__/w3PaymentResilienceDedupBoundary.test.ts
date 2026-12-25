import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  PAYMENT_RESILIENCE_CONFIG,
  PaymentOutboxManager,
  isRetryableHttpStatus,
} from '../paymentResilience';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('[W3-KSK-services] PaymentOutboxManager promoted-WAL DLQ dedup & retry status boundaries', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('deduplicates a stale WAL promoted in-place to PENDING_DLQ when enqueuePendingDlq is subsequently called', async () => {
    const walId = PaymentOutboxManager.recordWalInFlight({
      storeCd: 'S001',
      terminalId: 'T01',
      authCode: 'APPR777',
      amount: 20000,
      purpose: 'BAY_ASSIGN',
      payload: { issuer_name: '신한카드' },
    });

    // 강제로 STALE_WAL_MS 초과 시각으로 백데이트
    const rawEntries = PaymentOutboxManager.getEntries();
    rawEntries[0].createdAt = new Date(
      Date.now() - PAYMENT_RESILIENCE_CONFIG.STALE_WAL_MS - 5000
    ).toISOString();
    localStorage.setItem(PAYMENT_RESILIENCE_CONFIG.OUTBOX_STORAGE_KEY, JSON.stringify(rawEntries));

    // flushPendingDlq 실패 -> WAL_S001_APPR777이 in-place로 kind='PENDING_DLQ' 승격
    const flushRes = await PaymentOutboxManager.flushPendingDlq(async () => false);
    expect(flushRes.flushed).toBe(0);
    const afterFlush = PaymentOutboxManager.getEntries();
    expect(afterFlush).toHaveLength(1);
    expect(afterFlush[0].id).toBe(walId);
    expect(afterFlush[0].kind).toBe('PENDING_DLQ');

    // 후속 경로가 동일 (storeCd, authCode, amount)로 enqueuePendingDlq 호출 시 중복 없이 1건으로 원자적 치환되어야 함
    const dlqId = PaymentOutboxManager.enqueuePendingDlq({
      storeCd: 'S001',
      terminalId: 'T01',
      authCode: 'APPR777',
      amount: 20000,
      payload: { store_cd: 'S001', auth_no: 'APPR777', amount: 20000 },
    });

    const afterEnqueue = PaymentOutboxManager.getEntries();
    expect(afterEnqueue).toHaveLength(1);
    expect(afterEnqueue[0].id).toBe(dlqId);
    expect(afterEnqueue[0].kind).toBe('PENDING_DLQ');
  });

  it('isolates active WAL ref-counts by storeCd and classifies retryable vs non-retryable HTTP status codes', () => {
    const releaseS1 = PaymentOutboxManager.markWalActive('AUTH99', 'S001');
    expect(PaymentOutboxManager.isWalActive('AUTH99', 'S001')).toBe(true);
    expect(PaymentOutboxManager.isWalActive('AUTH99', 'S002')).toBe(false);
    releaseS1();
    expect(PaymentOutboxManager.isWalActive('AUTH99', 'S001')).toBe(false);

    expect(isRetryableHttpStatus(408)).toBe(true);
    expect(isRetryableHttpStatus(429)).toBe(true);
    expect(isRetryableHttpStatus(502)).toBe(true);
    expect(isRetryableHttpStatus(400)).toBe(false);
    expect(isRetryableHttpStatus(409)).toBe(false);
    expect(isRetryableHttpStatus(422)).toBe(false);
  });
});
