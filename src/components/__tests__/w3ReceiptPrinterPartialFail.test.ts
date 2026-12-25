import { describe, it, expect } from 'vitest';
import {
  resolvePar3FailedDocLabel,
  resolvePar3RetryLabel,
  shouldShowPar3SlipRetryButton,
} from '../ReceiptPrinter';

describe('[W3-KSK-components] ReceiptPrinter partial-failure document label & retry visibility boundaries', () => {
  it('identifies the exact failed document when card receipt succeeds but allocation slip fails', () => {
    expect(
      resolvePar3FailedDocLabel({
        targetCard: true,
        cardReceiptDone: true,
        targetSlip: true,
        slipDone: false,
      })
    ).toBe('라운딩 배정표');

    expect(
      resolvePar3FailedDocLabel({
        targetCard: true,
        cardReceiptDone: false,
        targetSlip: true,
        slipDone: false,
      })
    ).toBe('영수증 및 라운딩 배정표');

    expect(
      resolvePar3FailedDocLabel({
        targetCard: true,
        cardReceiptDone: false,
        targetSlip: false,
        slipDone: false,
      })
    ).toBe('영수증');
  });

  it('respects allocationSlipPrintMode=ASK vs AUTO for retry labels and retry button visibility', () => {
    expect(
      resolvePar3RetryLabel({
        totalAmount: 15000,
        receiptPrintMode: 'ASK',
        includeCardReceipt: false,
        cardReceiptDone: false,
        allocationSlipPrintMode: 'ASK',
      })
    ).toBe('[배정표 출력]');

    expect(
      shouldShowPar3SlipRetryButton({
        autoPrintReceipt: true,
        hasPrintError: true,
        totalAmount: 15000,
        receiptPrintMode: 'ASK',
        slipDone: false,
        allocationSlipPrintMode: 'AUTO',
      })
    ).toBe(true);

    expect(
      shouldShowPar3SlipRetryButton({
        autoPrintReceipt: true,
        hasPrintError: true,
        totalAmount: 15000,
        receiptPrintMode: 'ASK',
        slipDone: false,
        allocationSlipPrintMode: 'ASK',
      })
    ).toBe(false);
  });
});
