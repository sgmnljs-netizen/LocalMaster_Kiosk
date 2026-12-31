/**
 * [키오스크 SMARTRO 단말기 어댑터]
 */

import {
  BaseVanAdapter,
  KIOSK_VAN_APPROVAL_TIMEOUT_SEC,
  KIOSK_VAN_CANCEL_TIMEOUT_MS,
  KIOSK_VAN_RECOVERY_TIMEOUT_MS,
  formatKstIsoTimestamp,
  isAlreadyCancelledVanMessage,
  isMatchingRecoveredCancelRecord,
  maskCashReceiptIdentityFallback,
} from './BaseVanAdapter';
import type {
  VanPaymentState,
  CardPaymentRequestParams,
  CardApprovalResult,
  CardCancelRequestParams,
  CardCancelResult,
  CashReceiptRequestParams,
  CashReceiptCancelParams,
  CashReceiptResult,
  TerminalHealthResult,
} from '../van_types';

export class SmartroVanAdapter extends BaseVanAdapter {
  public readonly provider = 'SMARTRO' as const;

  public async checkTerminalHealth(): Promise<TerminalHealthResult> {
    try {
      const res = await fetch(`${this.config.vcatHost}:${this.config.vcatPort || 8089}/smartro/status`, {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        return {
          isOnline: true,
          message: 'SMARTRO 단말기 데몬 연결 정상',
          provider: this.provider,
          statusCode: res.status,
        };
      }
      return {
        isOnline: false,
        message: `SMARTRO 단말기 응답 없음 (HTTP ${res.status})`,
        provider: this.provider,
        statusCode: res.status,
      };
    } catch {
      return {
        isOnline: false,
        message: 'SMARTRO 단말기 데몬 프로그램이 실행되지 않았습니다.',
        provider: this.provider,
      };
    }
  }

  public async requestCardPayment(
    params: CardPaymentRequestParams,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CardApprovalResult> {
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    const reqHost = this.config.vcatHost;
    const reqPort = this.config.vcatPort || 8089;
    const effectiveTerminalId = params.terminalId || this.config.terminalId;
    const orderNo = params.orderId || `ORD-${Date.now()}`;
    const requestStartTsSec = Math.floor(Date.now() / 1000);

    onStateChange?.('READY');

    try {
      onStateChange?.('WAITING_CARD');

      const vat = params.isTaxFree ? 0 : (params.vatAmount ?? Math.round(params.amount / 11));
      const timeoutSec = params.timeoutSeconds || this.config.timeoutSeconds || KIOSK_VAN_APPROVAL_TIMEOUT_SEC;
      const payload = {
        service: 'CREDIT_APPROVAL',
        total_amount: params.amount,
        tax: vat,
        installment: String(params.installmentMonths || 0).padStart(2, '0'),
        cat_id: effectiveTerminalId,
        order_id: orderNo,
      };

      onStateChange?.('REQUESTING');

      const res = await fetch(`${reqHost}:${reqPort}/smartro/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(timeoutSec * 1000)]) : signal,
      });

      if (!res.ok) {
        onStateChange?.('ERROR');
        return this.createErrorResult(
          'E_NETWORK_ERROR',
          `SMARTRO 응답 오류 (HTTP ${res.status})`,
          params.amount,
          undefined,
          effectiveTerminalId
        );
      }

      const data = await res.json();

      if (data.reply_code === '0000' || data.res_cd === '0000' || data.response_code === '0000') {
        onStateChange?.('APPROVED');
        return {
          success: true,
          auth_code: data.auth_no || data.approval_no || data.auth_code,
          approved_at: data.auth_date || data.trans_date || formatKstIsoTimestamp(),
          card_no_masked: data.card_no || '****-****-****-****',
          issuer_code: data.issuer_code || data.card_code,
          issuer_name: data.issuer_name || data.card_name || '신용카드',
          acquirer_code: data.acquirer_code || data.purchase_code,
          acquirer_name: data.acquirer_name || data.purchase_name || '신용카드',
          terminal_id: data.cat_id || effectiveTerminalId,
          merchant_no: data.merchant_no,
          amount: params.amount,
          installment_months: params.installmentMonths || 0,
          van_tr_no: data.trade_no || data.van_tr_no,
          raw_response: data,
        };
      } else {
        onStateChange?.('REJECTED');
        return this.createErrorResult(
          'E_UNKNOWN',
          data.reply_msg || data.error_message || 'SMARTRO 결제가 거절되었습니다.',
          params.amount,
          data,
          effectiveTerminalId
        );
      }
    } catch (err: unknown) {
      // 🛡️ Why([H-08] + [AUD-H02]): SMARTRO 타임아웃·취소 Abort 시 직전 승인 원장을 조회하되,
      // 서드파티 데몬이 쿼리를 무시하고 타 고객 거래를 응답할 위험을 차단하기 위해
      // 응답 내 order_no·amount·terminal_id 정확 일치 에코(requireOrderNoEcho: true)를 Fail-Closed 강제한다.
      try {
        const recoveryUrl = `${reqHost}:${reqPort}/smartro/last-approval?order_no=${encodeURIComponent(orderNo)}&amount=${params.amount}&terminal_id=${encodeURIComponent(effectiveTerminalId || '')}&min_ts=${requestStartTsSec}`;
        const recoveryRes = await fetch(recoveryUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(KIOSK_VAN_RECOVERY_TIMEOUT_MS),
        });
        if (recoveryRes.ok) {
          const recData = await recoveryRes.json();
          const recAuth = String(recData?.auth_no || recData?.approval_no || recData?.auth_code || '').trim();
          if (
            recData &&
            (recData.reply_code === '0000' || recData.res_cd === '0000' || recData.response_code === '0000') &&
            recAuth &&
            this.isMatchingRecoveredApproval(recData as Record<string, unknown>, {
              orderNo,
              amount: params.amount,
              terminalId: effectiveTerminalId,
              minTimestampSec: requestStartTsSec,
              requireOrderNoEcho: true,
            })
          ) {
            onStateChange?.('APPROVED');
            return {
              success: true,
              auth_code: recAuth,
              approved_at: recData.auth_date || recData.trans_date || formatKstIsoTimestamp(),
              card_no_masked: recData.card_no || '****-****-****-****',
              issuer_code: recData.issuer_code || recData.card_code,
              issuer_name: recData.issuer_name || recData.card_name || '신용카드',
              acquirer_code: recData.acquirer_code || recData.purchase_code,
              acquirer_name: recData.acquirer_name || recData.purchase_name || '신용카드',
              terminal_id: recData.cat_id || effectiveTerminalId,
              merchant_no: recData.merchant_no,
              amount: params.amount,
              installment_months: params.installmentMonths || 0,
              van_tr_no: recData.trade_no || recData.van_tr_no,
              raw_response: recData,
            };
          }
        }
      } catch (recErr) {
        console.warn('[SmartroVanAdapter] /smartro/last-approval recovery lookup skipped:', recErr);
      }
      if (signal.aborted) {
        onStateChange?.('CANCELLED');
        return this.createErrorResult('E_USER_CANCEL', '결제가 취소되었습니다.', params.amount, undefined, effectiveTerminalId);
      }
      onStateChange?.('ERROR');
      return this.createErrorResult(
        'E_TIMEOUT',
        err instanceof Error ? err.message : 'SMARTRO 단말기 통신 오류',
        params.amount,
        undefined,
        effectiveTerminalId
      );
    } finally {
      if (this.abortController?.signal === signal) {
        this.abortController = null;
      }
    }
  }

  private async recoverLastCancelFromBridge(
    orgAuthCode: string,
    amount: number,
    snapshot: { host: string; port: number; terminalId?: string }
  ): Promise<Record<string, unknown> | null> {
    const cleanOrgAuth = String(orgAuthCode || '').trim();
    if (!cleanOrgAuth) return null;
    try {
      const tidParam = encodeURIComponent(snapshot.terminalId || '');
      const recoveryUrl = `${snapshot.host}:${snapshot.port}/smartro/last-cancel?org_auth_no=${encodeURIComponent(cleanOrgAuth)}&amount=${amount}&terminal_id=${tidParam}`;
      const recoveryRes = await fetch(recoveryUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(KIOSK_VAN_RECOVERY_TIMEOUT_MS),
      });
      if (recoveryRes.ok) {
        const recData = (await recoveryRes.json()) as Record<string, unknown>;
        if (
          isMatchingRecoveredCancelRecord(recData, {
            orgAuthCode: cleanOrgAuth,
            amount,
            terminalId: snapshot.terminalId,
          })
        ) {
          return recData;
        }
      }
    } catch (recErr) {
      console.warn('[SmartroVanAdapter] /smartro/last-cancel recovery lookup skipped:', recErr);
    }
    return null;
  }

  public async cancelCardPayment(
    params: CardCancelRequestParams
  ): Promise<CardCancelResult> {
    const reqHost = this.config.vcatHost;
    const reqPort = this.config.vcatPort || 8089;
    const effectiveTerminalId = params.terminalId || this.config.terminalId;
    const cancelSnapshot = { host: reqHost, port: reqPort, terminalId: effectiveTerminalId };
    try {
      const vat = params.isTaxFree ? 0 : (params.vat ?? Math.round(params.amount / 11));
      const installment = params.installmentMonths ?? 0;
      const payload: Record<string, unknown> = {
        service: 'CREDIT_CANCEL',
        total_amount: params.amount,
        tax: vat,
        vat,
        installment,
        org_auth_no: params.orgAuthCode,
        org_auth_date: params.orgApprovedDate,
        cat_id: effectiveTerminalId,
        cancel_reason: params.reason || '고객 요청 취소',
      };
      if (params.vanTrNo) {
        payload.TR_NO = params.vanTrNo;
        payload.van_tr_no = params.vanTrNo;
        payload.trade_no = params.vanTrNo;
      }

      const res = await fetch(`${reqHost}:${reqPort}/smartro/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(KIOSK_VAN_CANCEL_TIMEOUT_MS),
      });

      if (!res.ok) {
        return {
          success: false,
          canceled_amount: 0,
          canceled_at: formatKstIsoTimestamp(),
          error_code: 'E_NETWORK_ERROR',
          error_message: `SMARTRO 취소 응답 오류 (HTTP ${res.status})`,
        };
      }

      const data = await res.json();
      if (data.reply_code === '0000' || data.res_cd === '0000' || data.response_code === '0000') {
        return {
          success: true,
          cancel_auth_code: data.auth_no || data.approval_no,
          canceled_at: data.auth_date || formatKstIsoTimestamp(),
          canceled_amount: params.amount,
          raw_response: data,
        };
      }
      const errMsg = data.reply_msg || 'SMARTRO 취소 실패';
      if (isAlreadyCancelledVanMessage(errMsg)) {
        const recCancel = await this.recoverLastCancelFromBridge(params.orgAuthCode, params.amount, cancelSnapshot);
        if (recCancel) {
          return {
            success: true,
            cancel_auth_code: String(recCancel.auth_no || recCancel.approval_no || params.orgAuthCode),
            canceled_at: String(recCancel.auth_date || recCancel.trans_date || formatKstIsoTimestamp()),
            canceled_amount: params.amount,
            raw_response: recCancel,
          };
        }
      }
      return {
        success: false,
        canceled_amount: 0,
        canceled_at: formatKstIsoTimestamp(),
        error_code: 'E_UNKNOWN',
        error_message: errMsg,
        raw_response: data,
      };
    } catch (err: unknown) {
      const recCancel = await this.recoverLastCancelFromBridge(params.orgAuthCode, params.amount, cancelSnapshot);
      if (recCancel) {
        return {
          success: true,
          cancel_auth_code: String(recCancel.auth_no || recCancel.approval_no || params.orgAuthCode),
          canceled_at: String(recCancel.auth_date || recCancel.trans_date || formatKstIsoTimestamp()),
          canceled_amount: params.amount,
          raw_response: recCancel,
        };
      }
      return {
        success: false,
        canceled_amount: 0,
        canceled_at: formatKstIsoTimestamp(),
        error_code: 'E_TIMEOUT',
        error_message: err instanceof Error ? err.message : 'SMARTRO 단말기 통신 오류',
      };
    }
  }

  public async requestCashReceipt(
    params: CashReceiptRequestParams,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CashReceiptResult> {
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    onStateChange?.('WAITING_CARD');
    try {
      const payload = {
        service: 'CASH_APPROVAL',
        receipt_type: params.receiptType,
        total_amount: params.amount,
        identity_no: params.identityNo,
        cat_id: params.terminalId || this.config.terminalId,
      };

      const res = await fetch(`${this.config.vcatHost}:${this.config.vcatPort || 8089}/smartro/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout((params.timeoutSeconds || 30) * 1000)]) : signal,
      });

      if (!res.ok) {
        throw new Error(`SMARTRO 현금영수증 응답 오류 (HTTP ${res.status})`);
      }

      const data = await res.json();
      if (data.reply_code === '0000' || data.res_cd === '0000' || data.response_code === '0000') {
        onStateChange?.('APPROVED');
        return {
          success: true,
          auth_code: data.auth_no || data.approval_no,
          approved_at: data.auth_date || formatKstIsoTimestamp(),
          receipt_type: params.receiptType,
          identity_no_masked: maskCashReceiptIdentityFallback(
            data.identity_no_masked ?? data.IDENTITY_NO_MASKED ?? data.card_no ?? data.CARD_NO,
            params.receiptType
          ),
          amount: params.amount,
          terminal_id: data.cat_id || this.config.terminalId,
          raw_response: data,
        };
      }
      onStateChange?.('REJECTED');
      return {
        success: false,
        auth_code: '',
        approved_at: formatKstIsoTimestamp(),
        receipt_type: params.receiptType,
        identity_no_masked: '',
        amount: params.amount,
        terminal_id: this.config.terminalId,
        error_message: data.reply_msg || data.res_msg || 'SMARTRO 현금영수증 발행 실패',
      };
    } catch (err: unknown) {
      if (signal.aborted) {
        onStateChange?.('CANCELLED');
      } else {
        onStateChange?.('ERROR');
      }
      return {
        success: false,
        auth_code: '',
        approved_at: formatKstIsoTimestamp(),
        receipt_type: params.receiptType,
        identity_no_masked: '',
        amount: params.amount,
        terminal_id: this.config.terminalId,
        error_code: signal.aborted ? 'E_USER_CANCEL' : 'E_TIMEOUT',
        error_message: signal.aborted ? '현금영수증 발행이 취소되었습니다.' : (err instanceof Error ? err.message : 'SMARTRO 단말기 통신 오류'),
      };
    } finally {
      if (this.abortController?.signal === signal) {
        this.abortController = null;
      }
    }
  }

  public async cancelCashReceipt(
    params: CashReceiptCancelParams
  ): Promise<CashReceiptResult> {
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    const effectiveReceiptType = params.receiptType || 'PERSONAL';
    try {
      const payload: Record<string, unknown> = {
        service: 'CASH_CANCEL',
        receipt_type: effectiveReceiptType,
        total_amount: params.amount,
        org_auth_no: params.orgAuthCode,
        org_auth_date: params.orgApprovedDate,
        cat_id: params.terminalId || this.config.terminalId,
      };
      if (params.vanTrNo) {
        payload.TR_NO = params.vanTrNo;
        payload.van_tr_no = params.vanTrNo;
        payload.trade_no = params.vanTrNo;
      }

      const res = await fetch(`${this.config.vcatHost}:${this.config.vcatPort || 8089}/smartro/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : signal,
      });

      if (!res.ok) {
        throw new Error(`SMARTRO 현금영수증 취소 응답 오류 (HTTP ${res.status})`);
      }

      const data = await res.json();
      if (data.reply_code === '0000' || data.res_cd === '0000' || data.response_code === '0000') {
        return {
          success: true,
          auth_code: data.auth_no || data.approval_no,
          approved_at: data.auth_date || formatKstIsoTimestamp(),
          receipt_type: effectiveReceiptType,
          identity_no_masked: '010-****-****',
          amount: params.amount,
          terminal_id: data.cat_id || this.config.terminalId,
          raw_response: data,
        };
      }
      return {
        success: false,
        auth_code: '',
        approved_at: formatKstIsoTimestamp(),
        receipt_type: effectiveReceiptType,
        identity_no_masked: '',
        amount: params.amount,
        terminal_id: this.config.terminalId,
        error_message: data.reply_msg || data.res_msg || 'SMARTRO 현금영수증 취소 실패',
      };
    } catch (err: unknown) {
      return {
        success: false,
        auth_code: '',
        approved_at: formatKstIsoTimestamp(),
        receipt_type: effectiveReceiptType,
        identity_no_masked: '',
        amount: params.amount,
        terminal_id: this.config.terminalId,
        error_code: signal.aborted ? 'E_USER_CANCEL' : 'E_TIMEOUT',
        error_message: signal.aborted ? '현금영수증 취소가 중단되었습니다.' : (err instanceof Error ? err.message : 'SMARTRO 단말기 통신 오류'),
      };
    } finally {
      if (this.abortController?.signal === signal) {
        this.abortController = null;
      }
    }
  }
}
