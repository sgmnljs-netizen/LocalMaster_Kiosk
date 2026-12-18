/**
 * [키오스크 KCP VCAT 어댑터]
 */

import {
  BaseVanAdapter,
  KIOSK_VAN_APPROVAL_TIMEOUT_SEC,
  KIOSK_VAN_CANCEL_TIMEOUT_MS,
  KIOSK_VAN_RECOVERY_TIMEOUT_MS,
  formatKstIsoTimestamp,
  isPlaceholderTerminalId,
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

function isAlreadyCancelledVanMessage(msg: string): boolean {
  const normalized = String(msg || '').replace(/\s+/g, '');
  return (
    normalized.includes('기취소') ||
    normalized.includes('이미취소') ||
    normalized.includes('취소된거래') ||
    normalized.includes('취소완료된')
  );
}

/**
 * 🛡️ Why([H-06]): KCP VCAT 데몬/브릿지 버전별 소문자·대문자 응답코드(res_cd/RES_CD/response_code/RESPONSE_CODE)
 * 비대칭 누락으로 정상 승인이 거절 오판되거나 지연 승인·취소 복구가 실패하는 결함을 원천 차단한다.
 */
function isKcpSuccessCode(raw: Record<string, unknown> | null | undefined): boolean {
  if (!raw || typeof raw !== 'object') return false;
  return (
    raw.res_cd === '0000' ||
    raw.RES_CD === '0000' ||
    raw.response_code === '0000' ||
    raw.RESPONSE_CODE === '0000'
  );
}

/**
 * 🛡️ Why([M-12]): /vcat/last-cancel 복구 응답이 현재 망취소 대상 원거래와 일치하는지
 * 클라이언트에서 2차 대조(Fail-Closed)해 타 거래 취소 응답으로 미취소 결제를 성공 오판하는 사고를 차단한다.
 */
function isMatchingRecoveredCancel(
  recData: Record<string, unknown> | null | undefined,
  expected: { orgAuthCode: string; amount: number; terminalId?: string }
): boolean {
  if (!isKcpSuccessCode(recData) || !recData) return false;

  const recCmdRaw = recData.cmd ?? recData.CMD;
  const recCmd = recCmdRaw !== undefined && recCmdRaw !== null ? String(recCmdRaw).trim().toUpperCase() : '';
  if (recCmd === 'APPROVE' || recCmd === 'CASH_APPROVE' || recCmd === 'CASH_CANCEL') {
    return false;
  }

  const recTranRaw = recData.tran_type ?? recData.TRAN_TYPE;
  const recTran = recTranRaw !== undefined && recTranRaw !== null ? String(recTranRaw).trim().toUpperCase() : '';
  if (recTran === 'D1' || recTran === 'D3' || recTran === 'D4' || recTran === 'D5' || recTran === 'D6') {
    return false;
  }

  // Why([AUD-M02] + P1-2 하위호환): Fail-Closed — org_auth_no가 있으면 원승인번호와 반드시 일치해야 하며,
  // 구형 KCP 취소 응답처럼 org_auth_no 없이 auth_no만 에코하는 경우에도 auth_no가 원승인번호와 정확히 일치할 때만 허용한다.
  const recOrgAuthRaw = recData.org_auth_no ?? recData.ORG_AUTH_NO;
  const recOrgAuth = recOrgAuthRaw !== undefined && recOrgAuthRaw !== null ? String(recOrgAuthRaw).trim() : '';
  const recAuthRaw = recData.auth_no ?? recData.auth_code ?? recData.AUTH_NO;
  const recAuth = recAuthRaw !== undefined && recAuthRaw !== null ? String(recAuthRaw).trim() : '';
  if (recOrgAuth) {
    if (recOrgAuth !== expected.orgAuthCode) {
      return false;
    }
  } else if (!recAuth || recAuth !== expected.orgAuthCode) {
    return false;
  }

  const recAmtRaw = recData.amount ?? recData.AMOUNT ?? recData.total_amount ?? recData.TOTAL_AMOUNT;
  const recAmtCleaned =
    recAmtRaw !== undefined && recAmtRaw !== null ? String(recAmtRaw).replace(/,/g, '').trim() : '';
  if (recAmtCleaned !== '' && expected.amount > 0) {
    const parsedAmt = Number(recAmtCleaned);
    if (!Number.isFinite(parsedAmt) || Math.round(parsedAmt) !== Math.round(expected.amount)) {
      return false;
    }
  }

  const expectedTid = String(expected.terminalId || '').trim();
  const recTidRaw = recData.terminal_id ?? recData.TERMINAL_ID ?? recData.cat_id ?? recData.CAT_ID;
  const recTid = recTidRaw !== undefined && recTidRaw !== null ? String(recTidRaw).trim() : '';
  if (
    expectedTid &&
    recTid &&
    !isPlaceholderTerminalId(expectedTid) &&
    !isPlaceholderTerminalId(recTid) &&
    recTid !== expectedTid
  ) {
    return false;
  }

  return true;
}

export class KcpVcatAdapter extends BaseVanAdapter {
  public readonly provider = 'KCP' as const;

  public async checkTerminalHealth(): Promise<TerminalHealthResult> {
    try {
      const res = await fetch(`${this.config.vcatHost}:${this.config.vcatPort}/vcat/status`, {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        return {
          isOnline: true,
          message: 'NHN KCP VCAT 단말기 연결 정상',
          provider: this.provider,
          statusCode: res.status,
        };
      }
      return {
        isOnline: false,
        message: `단말기 응답 없음 (HTTP ${res.status})`,
        provider: this.provider,
        statusCode: res.status,
      };
    } catch {
      return {
        isOnline: false,
        message: 'KCP VCAT 데몬 프로그램이 실행되지 않았습니다.',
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
    const orderNo = params.orderId || `ORD-${Date.now()}`;
    // Why([M-12]): 비동기 결제 대기 중 설정 변경(kiosk-settings-changed)이 발생해도 원거래 복구 URL과
    // 오류 반환 terminal_id가 오염되지 않도록 진입 시점에 host/port/terminalId를 스냅샷 격리한다.
    const reqHost = this.config.vcatHost;
    const reqPort = this.config.vcatPort;
    const effectiveTerminalId = params.terminalId || this.config.terminalId;
    const requestStartTsSec = Math.floor(Date.now() / 1000);

    onStateChange?.('READY');

    try {
      onStateChange?.('WAITING_CARD');

      const vat = params.isTaxFree ? 0 : (params.vatAmount ?? Math.round(params.amount / 11));
      const timeoutSec = params.timeoutSeconds || this.config.timeoutSeconds || KIOSK_VAN_APPROVAL_TIMEOUT_SEC;
      const payload = {
        cmd: 'APPROVE',
        tran_type: 'D1',
        amount: params.amount,
        vat: vat,
        install_month: String(params.installmentMonths || 0).padStart(2, '0'),
        terminal_id: effectiveTerminalId,
        order_no: orderNo,
      };

      onStateChange?.('REQUESTING');

      const res = await fetch(`${reqHost}:${reqPort}/vcat/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(timeoutSec * 1000)]) : signal,
      });

      if (!res.ok) {
        onStateChange?.('ERROR');
        return {
          ...this.createErrorResult('E_NETWORK_ERROR', `KCP VCAT 응답 오류 (HTTP ${res.status})`, params.amount),
          terminal_id: effectiveTerminalId,
        };
      }

      const data = await res.json();

      if (isKcpSuccessCode(data as Record<string, unknown>)) {
        onStateChange?.('APPROVED');
        return {
          success: true,
          auth_code: data.auth_no || data.auth_code || data.AUTH_NO,
          approved_at: data.auth_date || data.AUTH_DATE || formatKstIsoTimestamp(),
          card_no_masked: data.card_no || data.CARD_NO || '****-****-****-****',
          issuer_code: data.issuer_cd || data.ISSUER_CD,
          issuer_name: data.issuer_nm || data.ISSUER_NM || '신용카드',
          acquirer_code: data.acquirer_cd || data.ACQUIRER_CD,
          acquirer_name: data.acquirer_nm || data.ACQUIRER_NM || '신용카드',
          terminal_id: data.terminal_id || data.TERMINAL_ID || effectiveTerminalId,
          merchant_no: data.merchant_no || data.MERCHANT_NO,
          amount: params.amount,
          installment_months: params.installmentMonths || 0,
          van_tr_no: data.van_tr_no || data.tr_no || data.TR_NO,
          raw_response: data,
        };
      } else {
        onStateChange?.('REJECTED');
        return {
          ...this.createErrorResult(
            'E_UNKNOWN',
            data.res_msg || data.error_message || data.RES_MSG || '결제가 거절되었습니다.',
            params.amount,
            data
          ),
          terminal_id: effectiveTerminalId,
        };
      }
    } catch (err: unknown) {
      // 🛡️ Why([H-08] + [AUD-H02]): 취소 Abort/타임아웃 시 브릿지 원장(/vcat/last-approval)을
      // tran_type=D1·terminal_id·min_ts까지 명시해 조회하고, 응답 필드를 클라이언트에서 2차 대조(Fail-Closed)하여
      // 타 고객 직전 승인 오매칭 없이 현재 주문의 지연 승인만 정확히 복구한다.
      try {
        const orderNoParam = encodeURIComponent(orderNo);
        const tidParam = encodeURIComponent(effectiveTerminalId || '');
        const recoveryUrl = `${reqHost}:${reqPort}/vcat/last-approval?order_no=${orderNoParam}&amount=${params.amount}&tran_type=D1&terminal_id=${tidParam}&min_ts=${requestStartTsSec}`;
        const recoveryRes = await fetch(recoveryUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(KIOSK_VAN_RECOVERY_TIMEOUT_MS),
        });
        if (recoveryRes.ok) {
          const recData = await recoveryRes.json();
          if (
            recData &&
            isKcpSuccessCode(recData as Record<string, unknown>) &&
            (recData.auth_no || recData.auth_code || recData.AUTH_NO) &&
            this.isMatchingRecoveredApproval(recData as Record<string, unknown>, {
              orderNo,
              amount: params.amount,
              terminalId: effectiveTerminalId,
              minTimestampSec: requestStartTsSec,
              requireOrderNoEcho: false,
            })
          ) {
            const recoveredAuthNo = String(recData.auth_no || recData.auth_code || recData.AUTH_NO || '');
            onStateChange?.('APPROVED');
            return {
              success: true,
              auth_code: recoveredAuthNo,
              approved_at: recData.auth_date || recData.AUTH_DATE || formatKstIsoTimestamp(),
              card_no_masked: recData.card_no || recData.CARD_NO || '****-****-****-****',
              issuer_code: recData.issuer_cd || recData.ISSUER_CD,
              issuer_name: recData.issuer_nm || recData.ISSUER_NM || '신용카드',
              acquirer_code: recData.acquirer_cd || recData.ACQUIRER_CD,
              acquirer_name: recData.acquirer_nm || recData.ACQUIRER_NM || '신용카드',
              terminal_id: recData.terminal_id || recData.TERMINAL_ID || effectiveTerminalId,
              merchant_no: recData.merchant_no || recData.MERCHANT_NO,
              amount: params.amount,
              installment_months: params.installmentMonths || 0,
              van_tr_no: recData.van_tr_no || recData.tr_no || recData.TR_NO,
              raw_response: recData,
            };
          }
        }
      } catch {
        // 브릿지 복구 조회 실패 시 원래 취소/타임아웃 에러 반환
      }

      if (signal.aborted) {
        onStateChange?.('CANCELLED');
        return {
          ...this.createErrorResult('E_USER_CANCEL', '결제가 취소되었습니다.', params.amount),
          terminal_id: effectiveTerminalId,
        };
      }

      onStateChange?.('ERROR');
      return {
        ...this.createErrorResult(
          'E_TIMEOUT',
          err instanceof Error ? err.message : '단말기 통신 오류가 발생했습니다.',
          params.amount
        ),
        terminal_id: effectiveTerminalId,
      };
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
      const recoveryUrl = `${snapshot.host}:${snapshot.port}/vcat/last-cancel?org_auth_no=${encodeURIComponent(cleanOrgAuth)}&amount=${amount}&terminal_id=${tidParam}`;
      const recoveryRes = await fetch(recoveryUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(KIOSK_VAN_RECOVERY_TIMEOUT_MS),
      });
      if (recoveryRes.ok) {
        const recData = (await recoveryRes.json()) as Record<string, unknown>;
        if (
          isMatchingRecoveredCancel(recData, {
            orgAuthCode: cleanOrgAuth,
            amount,
            terminalId: snapshot.terminalId,
          })
        ) {
          return recData;
        }
      }
    } catch {
      // 브릿지 취소 원장 조회 실패 시 null 반환
    }
    return null;
  }

  public async cancelCardPayment(
    params: CardCancelRequestParams
  ): Promise<CardCancelResult> {
    const reqHost = this.config.vcatHost;
    const reqPort = this.config.vcatPort;
    const effectiveTerminalId = params.terminalId || this.config.terminalId;
    const cancelSnapshot = { host: reqHost, port: reqPort, terminalId: effectiveTerminalId };
    try {
      const vat = params.isTaxFree ? 0 : (params.vat ?? Math.round(params.amount / 11));
      const installment = params.installmentMonths ?? 0;
      const payload = {
        cmd: 'CANCEL',
        tran_type: 'D2',
        amount: params.amount,
        vat,
        installment,
        install_month: String(installment).padStart(2, '0'),
        org_auth_no: params.orgAuthCode,
        org_auth_date: params.orgApprovedDate,
        terminal_id: effectiveTerminalId,
        van_tr_no: params.vanTrNo,
        reason: params.reason || '고객 요청 취소',
      };

      const res = await fetch(`${reqHost}:${reqPort}/vcat/request`, {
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
          error_message: `KCP VCAT 취소 응답 오류 (HTTP ${res.status})`,
        };
      }

      const data = await res.json();
      if (isKcpSuccessCode(data as Record<string, unknown>)) {
        return {
          success: true,
          cancel_auth_code: data.auth_no || data.auth_code || data.AUTH_NO,
          canceled_at: data.auth_date || data.AUTH_DATE || formatKstIsoTimestamp(),
          canceled_amount: params.amount,
          raw_response: data,
        };
      } else {
        const errMsg = data.res_msg || data.error_message || data.RES_MSG || '취소 처리에 실패했습니다.';
        if (isAlreadyCancelledVanMessage(errMsg)) {
          const recCancel = await this.recoverLastCancelFromBridge(
            params.orgAuthCode,
            params.amount,
            cancelSnapshot
          );
          if (recCancel) {
            return {
              success: true,
              cancel_auth_code: String(recCancel.auth_no || recCancel.auth_code || recCancel.AUTH_NO || params.orgAuthCode),
              canceled_at: String(recCancel.auth_date || recCancel.AUTH_DATE || formatKstIsoTimestamp()),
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
      }
    } catch (err: unknown) {
      const recCancel = await this.recoverLastCancelFromBridge(
        params.orgAuthCode,
        params.amount,
        cancelSnapshot
      );
      if (recCancel) {
        return {
          success: true,
          cancel_auth_code: String(recCancel.auth_no || recCancel.auth_code || recCancel.AUTH_NO || params.orgAuthCode),
          canceled_at: String(recCancel.auth_date || recCancel.AUTH_DATE || formatKstIsoTimestamp()),
          canceled_amount: params.amount,
          raw_response: recCancel,
        };
      }
      return {
        success: false,
        canceled_amount: 0,
        canceled_at: formatKstIsoTimestamp(),
        error_code: 'E_TIMEOUT',
        error_message: err instanceof Error ? err.message : '단말기 취소 통신 오류',
      };
    }
  }

  public async requestCashReceipt(
    params: CashReceiptRequestParams,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CashReceiptResult> {
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    const reqHost = this.config.vcatHost;
    const reqPort = this.config.vcatPort;
    const effectiveTerminalId = params.terminalId || this.config.terminalId;
    onStateChange?.('WAITING_CARD');
    try {
      const payload = {
        cmd: 'CASH_APPROVE',
        tran_type: params.receiptType === 'PERSONAL' ? 'D3' : params.receiptType === 'BUSINESS' ? 'D4' : 'D3',
        receipt_type: params.receiptType,
        amount: params.amount,
        vat: params.vatAmount ?? Math.round(params.amount / 11),
        identity_no: params.identityNo ? params.identityNo.replace(/[^0-9]/g, '') : '',
        terminal_id: effectiveTerminalId,
      };

      const res = await fetch(`${reqHost}:${reqPort}/vcat/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout((params.timeoutSeconds || 30) * 1000)]) : signal,
      });

      if (!res.ok) {
        throw new Error(`KCP VCAT 현금영수증 응답 오류 (HTTP ${res.status})`);
      }

      const data = await res.json();
      if (isKcpSuccessCode(data as Record<string, unknown>)) {
        onStateChange?.('APPROVED');
        return {
          success: true,
          auth_code: data.auth_no || data.auth_code || data.AUTH_NO,
          approved_at: data.auth_date || data.AUTH_DATE || formatKstIsoTimestamp(),
          receipt_type: params.receiptType,
          identity_no_masked: maskCashReceiptIdentityFallback(
            data.identity_no_masked || data.IDENTITY_NO_MASKED || data.card_no || data.CARD_NO || data.CARD_BIN,
            params.receiptType
          ),
          amount: params.amount,
          terminal_id: data.terminal_id || data.TERMINAL_ID || effectiveTerminalId,
          van_tr_no: data.van_tr_no || data.tr_no || data.TR_NO,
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
        terminal_id: effectiveTerminalId,
        error_message: data.res_msg || data.error_message || data.RES_MSG || '현금영수증 발행 실패',
        raw_response: data,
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
        terminal_id: effectiveTerminalId,
        error_code: signal.aborted ? 'E_USER_CANCEL' : 'E_TIMEOUT',
        error_message: signal.aborted ? '현금영수증 발행이 취소되었습니다.' : (err instanceof Error ? err.message : '단말기 통신 오류'),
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
    const reqHost = this.config.vcatHost;
    const reqPort = this.config.vcatPort;
    const effectiveTerminalId = params.terminalId || this.config.terminalId;
    const resolvedReceiptType = params.receiptType || 'PERSONAL';
    try {
      const payload = {
        cmd: 'CASH_CANCEL',
        tran_type: resolvedReceiptType === 'BUSINESS' ? 'D6' : 'D5',
        receipt_type: resolvedReceiptType,
        cancel_cd: '1',
        amount: params.amount,
        org_auth_no: params.orgAuthCode,
        org_auth_date: params.orgApprovedDate,
        ...(params.vanTrNo ? { van_tr_no: params.vanTrNo } : {}),
        terminal_id: effectiveTerminalId,
      };

      const res = await fetch(`${reqHost}:${reqPort}/vcat/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : signal,
      });

      if (!res.ok) {
        throw new Error(`KCP VCAT 현금영수증 취소 응답 오류 (HTTP ${res.status})`);
      }

      const data = await res.json();
      if (isKcpSuccessCode(data as Record<string, unknown>)) {
        return {
          success: true,
          auth_code: data.auth_no || data.auth_code || data.AUTH_NO,
          approved_at: data.auth_date || data.AUTH_DATE || formatKstIsoTimestamp(),
          receipt_type: resolvedReceiptType,
          identity_no_masked: maskCashReceiptIdentityFallback(
            data.identity_no_masked || data.IDENTITY_NO_MASKED || data.card_no || data.CARD_NO || data.CARD_BIN,
            resolvedReceiptType
          ),
          amount: params.amount,
          terminal_id: data.terminal_id || data.TERMINAL_ID || effectiveTerminalId,
          van_tr_no: data.van_tr_no || data.tr_no || data.TR_NO,
          raw_response: data,
        };
      }
      return {
        success: false,
        auth_code: '',
        approved_at: formatKstIsoTimestamp(),
        receipt_type: resolvedReceiptType,
        identity_no_masked: '',
        amount: params.amount,
        terminal_id: effectiveTerminalId,
        error_message: data.res_msg || data.error_message || data.RES_MSG || '현금영수증 취소 실패',
        raw_response: data,
      };
    } catch (err: unknown) {
      return {
        success: false,
        auth_code: '',
        approved_at: formatKstIsoTimestamp(),
        receipt_type: resolvedReceiptType,
        identity_no_masked: '',
        amount: params.amount,
        terminal_id: effectiveTerminalId,
        error_code: signal.aborted ? 'E_USER_CANCEL' : 'E_TIMEOUT',
        error_message: signal.aborted ? '현금영수증 취소가 중단되었습니다.' : (err instanceof Error ? err.message : '단말기 통신 오류'),
      };
    } finally {
      if (this.abortController?.signal === signal) {
        this.abortController = null;
      }
    }
  }
}
