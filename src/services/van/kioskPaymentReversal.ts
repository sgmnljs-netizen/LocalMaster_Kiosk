/**
 * [키오스크 VAN 결제 자동 망취소(Auto-Reversal) 및 고아 결제(Ghost Charge) DLQ 보고 모듈]
 * 2-Phase Commit 보상 트랜잭션:
 * 1. 백엔드 타석 배정 실패 시 즉시 단말기 자동 망취소 실행 (동일 원거래 승인번호, 승인일자, TID, 금액 매칭)
 * 2. 0원 결제 / 무료 쿠폰(FREE-) / 전액 포인트(POINT-) / 회원권은 망취소 및 DLQ 대상에서 자동 제외
 * 3. 단말기 망취소 실패(거절 또는 통신 두절) 시 데드레터 큐(PaymentDLQ)로 즉시 긴급 리포트
 */

import { kioskVanClient } from './van_client';
import { extractKstYyyyMmDd } from './adapters/BaseVanAdapter';
import { api } from '../api';
import { PaymentOutboxManager } from '../paymentResilience';
import { normalizeVanProvider, type CardApprovalResult } from './van_types';

export interface ExecuteAutoReversalParams {
  cardApproval: CardApprovalResult | undefined;
  payAmount: number;
  reason: string;
  isTaxFree?: boolean;
  vat?: number;
  terminalId?: string;
  storeCd?: string;
  memberNo?: string | null;
  prodCd?: string | null;
}

export interface AutoReversalResult {
  success: boolean;
  message: string;
  dlqReported?: boolean;
  dlqId?: string;
  reversalAttempted: boolean;
}

export async function executeKioskAutoReversal(
  params: ExecuteAutoReversalParams
): Promise<AutoReversalResult> {
  const { cardApproval, payAmount, reason, isTaxFree = false, vat, terminalId, storeCd, memberNo, prodCd } = params;
  const apprStr = String(cardApproval?.apprNo || cardApproval?.auth_code || '').trim();
  const isCorruptedPayAmt = !Number.isFinite(payAmount) || payAmount < 0;
  const safePayAmt = isCorruptedPayAmt ? 0 : Math.floor(payAmount);
  const hasExplicitCardAmt = cardApproval?.amount !== undefined && cardApproval?.amount !== null;
  const rawCardAmt = hasExplicitCardAmt ? Number(cardApproval?.amount) : NaN;
  const isCorruptedCardAmt = hasExplicitCardAmt && (!Number.isFinite(rawCardAmt) || rawCardAmt < 0);
  const safeCardAmt =
    hasExplicitCardAmt && Number.isFinite(rawCardAmt) && rawCardAmt > 0
      ? Math.floor(rawCardAmt)
      : 0;
  const effectiveAmt = safePayAmt > 0 ? safePayAmt : safeCardAmt;

  // 1. 0원 결제, 무료 쿠폰(FREE-), 전액 포인트(POINT-), 회원권(MEMBERSHIP), 비정상(NaN/음수) 금액은 망취소 대상 아님
  // Why(H-03): payAmount > 0인 실물 카드 결제에서 어댑터/브릿지 응답 이상으로 cardApproval.amount가 0 또는 NaN이어도
  // safePayAmt > 0 기반 effectiveAmt로 자동 망취소를 정상 수행하고, NaN/음수 손상 입력 시에는 WAL을 절대 삭제하지 않고 보존한다.
  const isNonReversibleZeroOrFree =
    !cardApproval ||
    !apprStr ||
    apprStr.startsWith('FREE-') ||
    apprStr.startsWith('POINT-') ||
    apprStr === 'MEMBERSHIP' ||
    effectiveAmt <= 0;
  if (isCorruptedPayAmt || isNonReversibleZeroOrFree) {
    if (apprStr && isNonReversibleZeroOrFree && !isCorruptedPayAmt && !isCorruptedCardAmt) {
      if (storeCd) {
        PaymentOutboxManager.removeByAuthCode(apprStr, storeCd);
      } else {
        PaymentOutboxManager.removeByAuthCode(apprStr);
      }
    }
    return {
      success: false,
      reversalAttempted: false,
      message: '0원 결제 또는 카드 승인 정보가 없어 자동 취소를 생략합니다.',
    };
  }

  // 2. VAN 단말기 망취소 시도 (2-Phase Commit 보상 트랜잭션)
  // Why(H-03 / AUD-H02): 전역 kioskVanClient.currentConfig를 변이하면 50초 대기 중 동시/중첩 호출에서
  // ABA 영구 오염이 발생하므로, cancelCardPayment 파라미터에 원거래 vanProvider/vcatPort를 실어
  // 격리된 어댑터 인스턴스에서 무상태 단발 망취소를 실행한다.
  const effectiveVat = vat !== undefined && Number.isFinite(vat)
    ? Math.max(0, Math.floor(vat))
    : (isTaxFree ? 0 : Math.round(effectiveAmt / 11));
  const effectiveTid = cardApproval.terminal_id || terminalId;
  const originProvider = cardApproval.van_provider ? normalizeVanProvider(cardApproval.van_provider) : undefined;
  const originPort =
    typeof cardApproval.vcat_port === 'number' &&
    Number.isInteger(cardApproval.vcat_port) &&
    cardApproval.vcat_port > 0
      ? cardApproval.vcat_port
      : undefined;
  const releaseActiveWal = PaymentOutboxManager.markWalActive(apprStr, storeCd);
  try {
    const orgDate = extractKstYyyyMmDd(cardApproval.approved_at);
    const cancelRes = await kioskVanClient.cancelCardPayment({
      amount: effectiveAmt,
      orgAuthCode: apprStr,
      orgApprovedDate: orgDate,
      terminalId: effectiveTid,
      vanTrNo: cardApproval.van_tr_no,
      installmentMonths: cardApproval.installment_months || 0,
      isTaxFree,
      vat: effectiveVat,
      reason: `무인 키오스크 장애: ${reason}`,
      ...(originProvider ? { vanProvider: originProvider } : {}),
      ...(originPort ? { vcatPort: originPort } : {}),
    });

    if (cancelRes.success) {
      if (storeCd) {
        PaymentOutboxManager.removeByAuthCode(apprStr, storeCd);
      } else {
        PaymentOutboxManager.removeByAuthCode(apprStr);
      }
      return {
        success: true,
        reversalAttempted: true,
        message: '전산 처리 오류로 카드 결제가 자동 취소(망취소)되었습니다. 카드를 챙겨주세요.',
      };
    } else {
      // 🚨 [고아 결제(Ghost Charge) 긴급 DLQ 보고]
      let dlqId: string | undefined;
      let dlqReported = false;
      try {
        const dlqRes = await api.reportGhostCharge({
          store_cd: storeCd,
          member_no: memberNo || undefined,
          prod_cd: prodCd || undefined,
          terminalId: effectiveTid || 'KIOSK-01',
          deviceType: 'KIOSK',
          authNo: apprStr,
          amount: effectiveAmt,
          cardName: cardApproval.issuer_name || '',
          cardNoMasked: cardApproval.card_no_masked || '',
          vanTrNo: cardApproval.van_tr_no,
          approvedAt: cardApproval.approved_at,
          backendErrorReason: reason,
          reversalErrorReason: cancelRes.error_message || '단말기 미응답/거절',
        });
        dlqReported = Boolean(dlqRes?.success);
        dlqId = dlqRes?.dlq_id;
      } catch (err) {
        console.error('[DLQ] report error:', err);
      }

      return {
        success: false,
        reversalAttempted: true,
        dlqReported,
        dlqId,
        message: `카드 자동 취소 실패 (${cancelRes.error_message || '단말기 미응답'}). 관제 시스템에 긴급 접수되었습니다. 영수증을 지참하여 직원에게 문의하세요.`,
      };
    }
  } catch (err: unknown) {
    // 🚨 [고아 결제(Ghost Charge) 긴급 DLQ 보고: 망취소 통신 예외 발생 시]
    const errMsg = err instanceof Error ? err.message : '단말기 연결 실패';
    let dlqId: string | undefined;
    let dlqReported = false;
    try {
      const dlqRes = await api.reportGhostCharge({
        store_cd: storeCd,
        member_no: memberNo || undefined,
        prod_cd: prodCd || undefined,
        terminalId: effectiveTid || 'KIOSK-01',
        deviceType: 'KIOSK',
        authNo: apprStr,
        amount: effectiveAmt,
        cardName: cardApproval.issuer_name || '',
        cardNoMasked: cardApproval.card_no_masked || '',
        vanTrNo: cardApproval.van_tr_no,
        approvedAt: cardApproval.approved_at,
        backendErrorReason: reason,
        reversalErrorReason: `망취소 통신 오류: ${errMsg}`,
      });
      dlqReported = Boolean(dlqRes?.success);
      dlqId = dlqRes?.dlq_id;
    } catch (dlqErr) {
      console.error('[DLQ] report error:', dlqErr);
    }

    return {
      success: false,
      reversalAttempted: true,
      dlqReported,
      dlqId,
      message: `망취소 통신 오류: ${errMsg}. 관제 시스템에 긴급 접수되었습니다.`,
    };
  } finally {
    releaseActiveWal();
  }
}
