import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Check, Printer, ArrowRight, Clock } from 'lucide-react';
import { kioskHardwareBridge } from '../services/hardware/services/HardwareBridgeClient';
import {
  printKioskBayAllocationSlip,
  printKioskShortgameTicketSlip,
  formatKioskHhMm,
} from '../utils/kioskSlipPrinter';
import {
  useKioskSettings,
  normalizeReceiptPrintMode,
  normalizeAllocationSlipPrintMode,
  type KioskAllocationSlipPrintMode,
} from '../stores/kioskSettings';
import { TimeMaster, formatBayFloorLabel } from '../utils/timeMaster';
import { api, type KioskStoreInfo, type KioskShortgameTicket } from '../services/api';
import { Code128BarcodeSvg } from './common/Code128BarcodeSvg';
import { KioskTimeRangeDisplay } from './common/KioskTimeDisplay';
import { KioskLiveClock } from './KioskLiveClock';

interface AllocationCompleteModalProps {
  bayNo: number | string;
  oldBayNo?: number | string;
  floor?: string | number | null;
  durationMin: number;
  startTime?: string;
  endTime?: string;
  resId?: string;
  memberName?: string;
  memberNo?: string;
  productName?: string;
  actionLabel?: string;
  remainInfo?: string;
  payAmount?: number;
  originalAmount?: number;
  discountAmount?: number;
  usedPoints?: number;
  vatYn?: string;
  cardIssuer?: string;
  cardNoMasked?: string;
  terminalId?: string;
  authNo?: string;
  installmentMonths?: number;
  checkinMode?: string;
  noticeMessage?: string;
  issuedShortgameTickets?: KioskShortgameTicket[];
  pauseCountdown?: boolean;
  lang?: 'KO' | 'EN';
  onClose: () => void;
}

export function resolveAllocationDisplayTimeRange(
  startTime?: string | null,
  endTime?: string | null,
  lang: 'KO' | 'EN' = 'KO',
  fallbackNow?: Date
): { startDisplay: string; endDisplay: string } {
  const refNow = fallbackNow ?? TimeMaster.getSyncedDate();
  const fallbackHhMm = TimeMaster.formatKstDateTime(refNow).slice(11, 16);
  const startDisplay = formatKioskHhMm(startTime) || fallbackHhMm;
  const endDisplay = formatKioskHhMm(endTime) || (lang === 'KO' ? '종료시' : 'Until Exit');
  return { startDisplay, endDisplay };
}

export function computeAllocationPrintFinalOk(params: {
  cardReceiptOk: boolean;
  slipOk: boolean;
  targetShortgame: boolean;
  shortgameOk: boolean;
}): boolean {
  // Why: 타석 배정표(slip) 또는 카드 영수증(card)이 성공했더라도 Way A 숏게임 입장권 출력이
  //      요청(targetShortgame=true)되어 실패(shortgameOk=false)한 경우 오류 상태를 은폐해서는 안 된다.
  return params.cardReceiptOk && params.slipOk && (!params.targetShortgame || params.shortgameOk);
}

export function shouldAutoPrintAllocationSlip(
  checkinMode?: AllocationCompleteModalProps['checkinMode'],
  settingsAutoPrintReceipt?: boolean,
  allocationSlipPrintMode: KioskAllocationSlipPrintMode = 'AUTO'
): boolean {
  // Why: 타석 이동(MOVE_BAY)은 결제 변동 없이 방금 선택한 타석으로 즉시 옮기는 동선이라
  // 종이 확인표 자동 출력은 낭비이므로 화면 완료 안내(6초 자동 닫힘)만 표시한다.
  if (settingsAutoPrintReceipt === false) return false;
  if (checkinMode === 'MOVE_BAY') return false;
  // Why: 사용자가 체크인 등에서 명시적으로 요청한 배정표 재출력(REPRINT)은 OFF/ASK 설정과 무관하게 즉시 출력한다.
  if (checkinMode === 'REPRINT') return true;
  return allocationSlipPrintMode === 'AUTO';
}

export const AllocationCompleteModal: React.FC<AllocationCompleteModalProps> = ({
  bayNo,
  oldBayNo,
  floor,
  durationMin,
  startTime,
  endTime,
  resId,
  memberName,
  memberNo,
  productName,
  actionLabel,
  remainInfo,
  payAmount = 0,
  originalAmount,
  discountAmount,
  usedPoints,
  vatYn = 'Y',
  cardIssuer,
  cardNoMasked,
  terminalId,
  authNo,
  installmentMonths = 0,
  checkinMode,
  noticeMessage,
  issuedShortgameTickets,
  pauseCountdown = false,
  lang = 'KO',
  onClose
}) => {
  const { settings } = useKioskSettings();
  const storeName = settings.deviceName || '골포스 스마트 키오스크';
  const isPrinterEnabled = settings.autoPrintReceipt !== false;
  const receiptPrintMode = normalizeReceiptPrintMode(settings.receiptPrintMode, 'ASK');
  const allocationSlipPrintMode = normalizeAllocationSlipPrintMode(settings.allocationSlipPrintMode, 'AUTO');
  const isPaidAllocation = payAmount > 0;
  const hasShortgameTickets = Array.isArray(issuedShortgameTickets) && issuedShortgameTickets.length > 0;
  const shouldAutoPrintSlip = shouldAutoPrintAllocationSlip(checkinMode, settings.autoPrintReceipt, allocationSlipPrintMode);
  const shouldAutoPrintCard = isPrinterEnabled && checkinMode !== 'MOVE_BAY' && isPaidAllocation && receiptPrintMode === 'AUTO';
  const shouldAutoPrintShortgame = isPrinterEnabled && hasShortgameTickets;
  const hasInitialAutoPrintJob = shouldAutoPrintSlip || shouldAutoPrintCard || shouldAutoPrintShortgame;
  const showAskReceiptButton = isPrinterEnabled && checkinMode !== 'MOVE_BAY' && isPaidAllocation && receiptPrintMode === 'ASK';
  const showAskSlipButton =
    isPrinterEnabled && checkinMode !== 'MOVE_BAY' && checkinMode !== 'REPRINT' && allocationSlipPrintMode === 'ASK';
  const [countdown, setCountdown] = useState(() => (showAskReceiptButton || showAskSlipButton ? 8 : 6));
  const [isPrinting, setIsPrinting] = useState<boolean>(hasInitialAutoPrintJob);
  const [isPrintingCardReceipt, setIsPrintingCardReceipt] = useState<boolean>(false);
  const [cardReceiptPrinted, setCardReceiptPrinted] = useState<boolean>(false);
  const [isPrintingSlip, setIsPrintingSlip] = useState<boolean>(false);
  const [slipPrinted, setSlipPrinted] = useState<boolean>(false);
  const [printStatus, setPrintStatus] = useState<string | null>(null);
  const [hasPrintError, setHasPrintError] = useState<boolean>(false);
  const [storeInfo, setStoreInfo] = useState<KioskStoreInfo | null>(null);
  const hasAutoPrintedRef = useRef(false);
  const isPrintingRef = useRef(false);
  const cardReceiptDoneRef = useRef(false);
  const slipDoneRef = useRef(false);
  const shortgameSlipDoneRef = useRef(false);
  const hasClosedRef = useRef(false);

  const triggerCloseOnce = useCallback(() => {
    if (hasClosedRef.current) return;
    hasClosedRef.current = true;
    onClose();
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    api.getStoreInfo().then((info) => {
      if (!cancelled && info) setStoreInfo(info);
    }).catch(console.error);
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePrint = useCallback(async (printOpts?: {
    includeCardReceipt?: boolean;
    includeSlip?: boolean;
    includeShortgameSlip?: boolean;
  }) => {
    if (isPrintingRef.current) return;
    const includeCardReceipt = printOpts?.includeCardReceipt ?? shouldAutoPrintCard;
    const includeSlip = printOpts?.includeSlip ?? shouldAutoPrintSlip;
    const includeShortgameSlip = printOpts?.includeShortgameSlip ?? false;
    const targetCard = includeCardReceipt && payAmount > 0;
    const targetSlip = includeSlip;
    const targetShortgame = includeShortgameSlip && hasShortgameTickets;
    if (!targetCard && !targetSlip && !targetShortgame) return;

    isPrintingRef.current = true;
    setIsPrinting(true);
    setHasPrintError(false);
    setPrintStatus(
      lang === 'KO'
        ? targetCard && !targetSlip
          ? '영수증 출력 중...'
          : targetSlip && !targetCard
            ? '타석 배정표 출력 중...'
            : !targetCard && !targetSlip && targetShortgame
              ? '숏게임 입장권 출력 중...'
              : '출력 중...'
        : 'Printing...'
    );
    try {
      const nowStr = TimeMaster.formatKstDateTime(new Date());
      const startStr = formatKioskHhMm(startTime) || nowStr.slice(11, 16);
      const endStr = formatKioskHhMm(endTime) || endTime;
      const resolvedDiscount = (discountAmount ?? 0) + (usedPoints ?? 0);
      const resolvedUnitPrice = originalAmount ?? (payAmount + resolvedDiscount);
      const isTaxFree = String(vatYn || 'Y').toUpperCase() === 'N';
      const vat = isTaxFree ? 0 : Math.round(payAmount / 11);
      const supply = isTaxFree ? 0 : payAmount - vat;
      const taxFreeAmt = isTaxFree ? payAmount : 0;

      const info = storeInfo || (await api.getStoreInfo().catch(() => null));
      if (info && !storeInfo) setStoreInfo(info);

      const resolvedStoreInfo = {
        store_name: info?.store_nm || storeName,
        biz_no: info?.biz_no || info?.biz_reg_no || '',
        ceo_name: info?.ceo_name || info?.owner_name || '',
        tel: info?.tel || '',
        address: info?.address || '',
      };

      // 이전 시도에서 요청 항목이 모두 성공했었다면 재출력으로 간주하고, 부분 실패 시 미완료 항목만 선별 출력
      // (단, Way A 숏게임 입장권은 이중 발권 방지를 위해 shortgameSlipDoneRef로 독립 1회 출력한다.)
      const allTargetsPreviouslyDone =
        (!targetCard || cardReceiptDoneRef.current) &&
        (!targetSlip || slipDoneRef.current) &&
        (!targetShortgame || shortgameSlipDoneRef.current);
      const shouldPrintCardReceipt = targetCard && (allTargetsPreviouslyDone || !cardReceiptDoneRef.current);
      const shouldPrintSlip = targetSlip && (allTargetsPreviouslyDone || !slipDoneRef.current);
      const shouldPrintShortgame = targetShortgame && !shortgameSlipDoneRef.current;

      let cardReceiptOk = !targetCard || cardReceiptDoneRef.current;
      let failureDetail = '';
      if (shouldPrintCardReceipt) {
        setIsPrintingCardReceipt(true);
        const cardRes = await kioskHardwareBridge.printReceipt({
          sale_id: resId || `ALLOC-${Date.now()}`,
          receipt_no: resId ? `RC-${resId.slice(-6)}` : `RC-${Date.now().toString().slice(-6)}`,
          trade_dt: nowStr,
          bay_no: bayNo,
          bayNo,
          use_minutes: durationMin,
          useMinutes: durationMin,
          start_time: startStr,
          startTime: startStr,
          end_time: endStr,
          endTime: endStr,
          member_name: memberName || '비회원',
          member_no: memberNo,
          client_type: 'KIOSK',
          pay_method: 'CARD',
          store_info: resolvedStoreInfo,
          items: [
            {
              name: productName || `일일타석 [${bayNo}번] (${durationMin}분)`,
              qty: 1,
              unit_price: resolvedUnitPrice,
              amount: payAmount,
              discount_amt: resolvedDiscount,
              is_tax_free: isTaxFree,
            },
          ],
          tax_summary: {
            supply_amt: supply,
            tax_amt: vat,
            tax_free_amt: taxFreeAmt,
            total_amt: resolvedUnitPrice,
            discount_amt: resolvedDiscount,
            pay_amt: payAmount,
          },
          card_info: {
            issuer_name: cardIssuer || '신용카드',
            card_no_masked: cardNoMasked || '신용카드',
            approval_no: authNo || resId || '00000000',
            installment_months: installmentMonths ?? 0,
            terminal_id: terminalId || settings.terminalId || api.getTerminalId(),
          },
          header_message: '[ 신용카드 매출전표 ]',
        });
        cardReceiptOk = Boolean(cardRes?.success);
        cardReceiptDoneRef.current = cardReceiptOk;
        setIsPrintingCardReceipt(false);
        if (cardReceiptOk) {
          setCardReceiptPrinted(true);
        }
        if (!cardReceiptOk && cardRes?.message) {
          failureDetail = cardRes.message;
        }
      }

      let slipOk = !targetSlip || slipDoneRef.current;
      if (shouldPrintSlip) {
        setIsPrintingSlip(true);
        const slipRes = await printKioskBayAllocationSlip({
          bayNo,
          oldBayNo,
          floor,
          resId,
          memberName: memberName || (payAmount > 0 ? '일일타석 고객' : '회원'),
          memberNo,
          productName: productName || (payAmount > 0 ? `일일타석 (${durationMin}분)` : '회원권/쿠폰 타석 이용'),
          actionLabel,
          checkinMode,
          durationMin,
          startTime: startStr,
          endTime,
          remainInfo,
          extraNote: noticeMessage,
          storeInfo: resolvedStoreInfo,
          tradeDt: nowStr,
        });
        slipOk = Boolean(slipRes?.success);
        slipDoneRef.current = slipOk;
        setIsPrintingSlip(false);
        if (slipOk) {
          setSlipPrinted(true);
        }
        if (!slipOk && slipRes?.message && !failureDetail) {
          failureDetail = slipRes.message;
        }
      }

      // Way A(일일타석+숏게임 패키지) 입장권은 배정표 출력 방식(ASK/OFF)과 독립적으로 1회 자동 출력한다.
      let shortgameOk = true;
      if (shouldPrintShortgame && Array.isArray(issuedShortgameTickets)) {
        for (const sgTicket of issuedShortgameTickets) {
          try {
            const sgRes = await printKioskShortgameTicketSlip({
              seqDisplay: sgTicket.ticket_display || `#${String(sgTicket.ticket_no).padStart(3, '0')}`,
              shortgameLabel: sgTicket.shortgame_label || sgTicket.product_name,
              productName: sgTicket.product_name,
              categoryName: sgTicket.zone_name || '숏게임',
              memberName: sgTicket.user_name || memberName || '비회원',
              memberNo: sgTicket.member_no || memberNo || null,
              issuedAt: sgTicket.start_dt,
              expiresAt: sgTicket.expires_at_utc,
              expectedMin: sgTicket.expected_min,
              storeInfo: resolvedStoreInfo,
              tradeDt: nowStr,
            });
            if (sgRes && sgRes.success === false) {
              shortgameOk = false;
              if (!failureDetail && sgRes.message) {
                failureDetail = sgRes.message;
              }
            }
          } catch (sgErr) {
            shortgameOk = false;
            console.warn('[AllocationCompleteModal] shortgame slip print failed:', sgErr);
          }
        }
        if (shortgameOk) {
          shortgameSlipDoneRef.current = true;
        }
      }

      const finalOk = computeAllocationPrintFinalOk({
        cardReceiptOk,
        slipOk,
        targetShortgame,
        shortgameOk,
      });
      setHasPrintError(!finalOk);
      if (finalOk) {
        setPrintStatus(
          lang === 'KO'
            ? targetCard && !targetSlip
              ? '영수증 출력 완료'
              : targetSlip && !targetCard
                ? '배정표 출력 완료'
                : !targetCard && !targetSlip && targetShortgame
                  ? '숏게임 입장권 출력 완료'
                  : '출력 완료'
            : 'Printed'
        );
        const hasPendingAsk =
          (showAskReceiptButton && !cardReceiptDoneRef.current) ||
          (showAskSlipButton && !slipDoneRef.current);
        setCountdown((prev) => Math.max(prev, hasPendingAsk ? 8 : 6));
      } else {
        setPrintStatus(
          failureDetail && failureDetail.includes('용지')
            ? (lang === 'KO' ? '프린터 용지 부족' : 'Paper Out')
            : failureDetail && failureDetail.includes('커버')
              ? (lang === 'KO' ? '프린터 커버 열림' : 'Cover Open')
              : (lang === 'KO' ? '프린터 미연결' : 'Printer Offline')
        );
        // 프린터 출력 실패 시 고객이 화면의 타석 번호를 확인하거나 재출력을 누를 수 있도록 20초로 자동 연장
        setCountdown(20);
      }
    } catch {
      setHasPrintError(true);
      setPrintStatus(lang === 'KO' ? '프린터 미연결' : 'Printer Offline');
      setCountdown(20);
    } finally {
      isPrintingRef.current = false;
      setIsPrintingCardReceipt(false);
      setIsPrintingSlip(false);
      setIsPrinting(false);
    }
  }, [bayNo, oldBayNo, floor, durationMin, startTime, endTime, resId, memberName, memberNo, productName, actionLabel, remainInfo, payAmount, originalAmount, discountAmount, usedPoints, vatYn, cardIssuer, cardNoMasked, terminalId, authNo, installmentMonths, checkinMode, noticeMessage, issuedShortgameTickets, hasShortgameTickets, lang, storeName, storeInfo, settings.terminalId, shouldAutoPrintCard, shouldAutoPrintSlip, showAskReceiptButton, showAskSlipButton]);

  // 마운트 시 자동 인쇄 (배정표·카드 영수증은 각 모드 AUTO일 때만, Way A 숏게임 입장권은 독립 1회 자동 출력)
  useEffect(() => {
    if (hasInitialAutoPrintJob && !hasAutoPrintedRef.current) {
      hasAutoPrintedRef.current = true;
      void handlePrint({
        includeCardReceipt: shouldAutoPrintCard,
        includeSlip: shouldAutoPrintSlip,
        includeShortgameSlip: shouldAutoPrintShortgame,
      });
    } else if (!hasInitialAutoPrintJob) {
      setIsPrinting(false);
    }
  }, [hasInitialAutoPrintJob, handlePrint, shouldAutoPrintCard, shouldAutoPrintSlip, shouldAutoPrintShortgame]);

  // 6초 자동 카운트다운 (인쇄 진행 중이거나 상위 하드웨어 재가동 안내 배너 표출 중에는 대기)
  useEffect(() => {
    if (isPrinting || pauseCountdown) return;
    const timer = setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => clearInterval(timer);
  }, [isPrinting, pauseCountdown]);

  useEffect(() => {
    if (!isPrinting && !pauseCountdown && countdown <= 0) {
      triggerCloseOnce();
    }
  }, [countdown, isPrinting, pauseCountdown, triggerCloseOnce]);

  const { startDisplay, endDisplay } = resolveAllocationDisplayTimeRange(startTime, endTime, lang);

  const isPrinterOffline = !isPrinting && hasPrintError;
  const isWaitlist = checkinMode === 'WAITLIST_ASSIGNED';
  const floorLabel = formatBayFloorLabel({ floor });
  const modeAccent = isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-primary, #143B2E)';
  const modeBadgeBg = isWaitlist ? 'var(--kiosk-amber-bg, #FAF0E4)' : 'var(--kiosk-sage-bg, #E3F2EA)';
  const modeBadgeBorder = isWaitlist ? '#C97D32' : 'var(--kiosk-primary, #143B2E)';
  const modeBadgeTextColor = isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-primary, #143B2E)';
  const modeBadgeLabel = (() => {
    if (checkinMode === 'MOVE_BAY') return lang === 'KO' ? '타석 이동 완료' : 'Relocated';
    if (checkinMode === 'PRE_CHECKIN') return lang === 'KO' ? '사전 체크인' : 'Pre-Checkin';
    if (checkinMode === 'PENDING_WAIT') return lang === 'KO' ? '체크인 대기' : 'Pending';
    if (isWaitlist) return lang === 'KO' ? '대기 예약 완료' : 'Waitlist Booked';
    if (checkinMode === 'REPRINT') return lang === 'KO' ? '배정표 재출력' : 'Reprint';
    return lang === 'KO' ? '즉시 배정 완료' : 'Assigned Now';
  })();
  const titleText = (() => {
    if (checkinMode === 'MOVE_BAY') return lang === 'KO' ? '타석 이동이 완료되었습니다' : 'Bay Relocation Complete';
    if (checkinMode === 'PRE_CHECKIN') return lang === 'KO' ? '사전 체크인 접수 확인표' : 'Pre-Checkin Confirmation Slip';
    if (checkinMode === 'PENDING_WAIT') return lang === 'KO' ? '타석 체크인 대기 확인표' : 'Check-in Waiting Slip';
    if (isWaitlist) return lang === 'KO' ? '타석 대기 예약 확인표' : 'Waitlist Booking Confirmation';
    if (checkinMode === 'REPRINT') return lang === 'KO' ? '골프 타석 배정표 (재출력)' : 'Bay Assignment Ticket (Reprint)';
    return lang === 'KO' ? '골프 타석 배정표' : 'Golf Bay Assignment Ticket';
  })();

  return (
    <div 
      data-testid="allocation-complete-backdrop"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(15, 36, 29, 0.48)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 99995,
        padding: '84px 24px 132px 24px'
      }}
    >
      <div
        data-testid="allocation-complete-live-clock"
        style={{
          position: 'fixed',
          top: '18px',
          right: '36px',
          zIndex: 1,
          pointerEvents: 'none',
        }}
      >
        <KioskLiveClock lang={lang} variant="dark" size="lg" />
      </div>
      {/* Apple HIG 920px 초대형 디지털 배정표 시트 */}
      <div 
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '920px',
          maxHeight: 'calc(var(--kiosk-vh, 100vh) - 216px)',
          overflowY: 'auto',
          background: '#FFFFFF',
          borderRadius: '38px',
          border: '1.5px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 28px 72px rgba(15, 36, 29, 0.24)',
          padding: '44px 42px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          color: 'var(--kiosk-ink, #0F241D)',
          position: 'relative',
          boxSizing: 'border-box',
        }}
      >
        {/* 상단 시맨틱 상태 서클 + 모드 배지 (이모지 제거 · Apple HIG 고대비) */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', marginBottom: '14px' }}>
          <div 
            style={{ 
              width: '92px',
              height: '92px',
              borderRadius: '50%',
              background: isWaitlist ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-sage-bg, #E3F2EA)',
              border: `2.5px solid ${modeBadgeBorder}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: isWaitlist
                ? '0 10px 24px rgba(217, 119, 6, 0.20)'
                : '0 10px 24px rgba(5, 150, 105, 0.18)'
            }}
          >
            {isWaitlist ? (
              <Clock size={46} style={{ color: 'var(--kiosk-amber, #B4691E)', strokeWidth: 2.8 }} />
            ) : (
              <Check size={48} style={{ color: 'var(--kiosk-primary, #143B2E)', strokeWidth: 3 }} />
            )}
          </div>

          <span
            data-testid="allocation-complete-mode-badge"
            style={{
              padding: '7px 20px',
              borderRadius: '999px',
              background: modeBadgeBg,
              border: `1.5px solid ${modeBadgeBorder}`,
              color: modeBadgeTextColor,
              fontSize: '20px',
              fontWeight: 900,
              letterSpacing: '-0.3px',
            }}
          >
            {modeBadgeLabel}
          </span>
        </div>

        {/* 100% 한글 애플 초대형 타이틀 */}
        <h2
          style={{
            fontSize: '46px',
            fontWeight: 900,
            color: isWaitlist ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-ink, #0F241D)',
            margin: '0 0 14px 0',
            letterSpacing: '-1.2px',
            lineHeight: 1.15,
            wordBreak: 'keep-all',
          }}
        >
          {titleText}
        </h2>
        
        {(hasInitialAutoPrintJob ||
          isPrinting ||
          isPrinterOffline ||
          slipPrinted ||
          cardReceiptPrinted ||
          showAskSlipButton ||
          showAskReceiptButton) && (
          <div
            data-testid="allocation-print-status-chip"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '10px',
              background: isPrinting ? '#F0F5F7' : isPrinterOffline ? '#fef2f2' : 'var(--kiosk-canvas, #F5F3EC)',
              border: `1.5px solid ${isPrinting ? '#BDD4E0' : isPrinterOffline ? '#fecdd3' : '#e5e7eb'}`,
              padding: '10px 24px',
              borderRadius: '999px',
              color: isPrinting ? 'var(--kiosk-receipt-blue, #1D4E6B)' : isPrinterOffline ? '#dc2626' : '#374151',
              fontSize: '21px',
              fontWeight: 800,
              marginBottom: isPrinterOffline ? '18px' : (noticeMessage ? '18px' : '28px'),
              letterSpacing: '-0.3px'
            }}
          >
            <Printer size={22} style={{ color: isPrinting ? 'var(--kiosk-primary, #143B2E)' : isPrinterOffline ? '#dc2626' : 'var(--kiosk-primary, #143B2E)' }} />
            <span>
              {(() => {
                if (isPrinting) {
                  if (isPrintingCardReceipt && !isPrintingSlip) {
                    return lang === 'KO' ? '영수증이 자동 출력 중입니다.' : 'Printing receipt...';
                  }
                  if (isPrintingSlip && !isPrintingCardReceipt) {
                    return lang === 'KO' ? '타석 배정표가 자동 출력 중입니다.' : 'Printing confirmation ticket...';
                  }
                  if (shouldAutoPrintCard && shouldAutoPrintSlip) {
                    return lang === 'KO' ? '영수증 및 배정표가 자동 출력 중입니다.' : 'Printing receipt and ticket...';
                  }
                  if (shouldAutoPrintSlip) {
                    return lang === 'KO' ? '타석 배정표가 자동 출력 중입니다.' : 'Printing confirmation ticket...';
                  }
                  if (shouldAutoPrintCard) {
                    return lang === 'KO' ? '영수증이 자동 출력 중입니다.' : 'Printing receipt...';
                  }
                  return lang === 'KO' ? '숏게임 입장권이 자동 출력 중입니다.' : 'Printing shortgame ticket...';
                }
                if (isPrinterOffline && printStatus) {
                  return `${lang === 'KO' ? '인쇄 상태' : 'Print Status'}: ${printStatus}`;
                }
                if (showAskSlipButton && !slipPrinted && showAskReceiptButton && !cardReceiptPrinted) {
                  return lang === 'KO'
                    ? '배정표·영수증 필요 시 아래 버튼을 터치해 주세요'
                    : 'Tap below to print ticket or receipt';
                }
                if (showAskSlipButton && !slipPrinted) {
                  if (cardReceiptPrinted) {
                    return lang === 'KO'
                      ? '영수증이 출력되었습니다 · 배정표 필요 시 아래 [배정표 출력] 터치'
                      : 'Receipt printed · Tap [Print Ticket] below if needed';
                  }
                  if (shouldAutoPrintShortgame && shortgameSlipDoneRef.current) {
                    return lang === 'KO'
                      ? '숏게임 입장권 출력 완료 · 배정표 필요 시 아래 [배정표 출력] 터치'
                      : 'Shortgame ticket printed · Tap [Print Ticket] below if needed';
                  }
                  return lang === 'KO'
                    ? '배정표가 필요하시면 아래 [배정표 출력]을 터치해 주세요'
                    : 'Tap [Print Ticket] below if you need a slip';
                }
                if (showAskReceiptButton && !cardReceiptPrinted) {
                  if (slipPrinted) {
                    return lang === 'KO'
                      ? '타석 배정표가 출력되었습니다 · 영수증 필요 시 아래 [영수증 출력] 터치'
                      : 'Ticket printed · Tap [Print Receipt] below if needed';
                  }
                  return lang === 'KO'
                    ? '영수증이 필요하시면 아래 [영수증 출력]을 터치해 주세요'
                    : 'Tap [Print Receipt] below if you need a receipt';
                }
                if (printStatus) {
                  const statusLabel =
                    lang === 'KO'
                      ? cardReceiptPrinted && slipPrinted
                        ? '영수증·배정표 인쇄 상태'
                        : cardReceiptPrinted
                          ? '영수증 인쇄 상태'
                          : slipPrinted
                            ? '배정표 인쇄 상태'
                            : '인쇄 상태'
                      : 'Print Status';
                  return `${statusLabel}: ${printStatus}`;
                }
                return lang === 'KO' ? '타석 배정 완료' : 'Assigned';
              })()}
            </span>
          </div>
        )}

        {isPrinterOffline && (
          <div
            data-testid="printer-offline-warning"
            style={{
              width: '100%',
              background: '#fff1f2',
              border: '1.5px solid #fecdd3',
              borderRadius: '20px',
              padding: '18px 22px',
              marginBottom: noticeMessage ? '16px' : '24px',
              fontSize: '18px',
              fontWeight: 800,
              color: '#be123c',
              lineHeight: 1.5,
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px',
              boxSizing: 'border-box',
            }}
          >
            <span>
              {lang === 'KO'
                ? '⚠️ 프린터 용지 부족 또는 연결 지연으로 확인표가 출력되지 않았습니다. 타석 배정은 정상 완료되었으니 아래 배정 타석 번호를 확인하신 뒤 바로 입장해 주세요. (종이 확인표가 필요하시면 프런트에 말씀해 주세요.)'
                : '⚠️ Ticket printing was skipped due to paper shortage or printer offline. Your bay is assigned—please check your bay number below and proceed directly (ask the front desk if you need a printed slip).'}
            </span>
            <Code128BarcodeSvg
              value={String(resId || `BAY-${bayNo}`).slice(0, 24)}
              width={260}
              barHeight={52}
              testId="allocation-offline-barcode"
            />
          </div>
        )}

        {noticeMessage && (
          <div
            style={{
              width: '100%',
              background: isWaitlist
                ? 'var(--kiosk-amber-soft, #FAF3E8)'
                : (checkinMode === 'PRE_CHECKIN' || checkinMode === 'PENDING_WAIT' ? '#F0F5F7' : 'var(--kiosk-sage-bg, #E3F2EA)'),
              border: isWaitlist
                ? '2px solid #f59e0b'
                : (checkinMode === 'PRE_CHECKIN' || checkinMode === 'PENDING_WAIT' ? '1.5px solid #BDD4E0' : '1.5px solid var(--kiosk-sage-border-soft, #9CCAB3)'),
              borderRadius: '20px',
              padding: '18px 24px',
              marginBottom: '24px',
              fontSize: '21px',
              fontWeight: 800,
              color: isWaitlist
                ? 'var(--kiosk-amber-ink, #9A5412)'
                : (checkinMode === 'PRE_CHECKIN' || checkinMode === 'PENDING_WAIT' ? 'var(--kiosk-receipt-blue, #1D4E6B)' : 'var(--kiosk-primary, #143B2E)'),
              lineHeight: 1.45,
              boxSizing: 'border-box',
              wordBreak: 'keep-all',
            }}
          >
            {noticeMessage}
          </div>
        )}

        {Array.isArray(issuedShortgameTickets) && issuedShortgameTickets.length > 0 && (
          <div
            style={{
              width: '100%',
              marginBottom: '18px',
              padding: '16px 22px',
              borderRadius: '20px',
              background: 'var(--kiosk-sage-bg, #E3F2EA)',
              border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
              color: 'var(--kiosk-primary, #143B2E)',
              fontSize: '20px',
              fontWeight: 800,
              textAlign: 'center',
            }}
          >
            ⛳ 숏게임 입장권 {issuedShortgameTickets.map((t) => `${t.ticket_display} (${t.shortgame_label})`).join(', ')} 함께 발권 완료
          </div>
        )}

        {/* 한글 데이터 그리드 초대형 티켓 카드 */}
        <div 
          style={{ 
            width: '100%', 
            background: 'var(--kiosk-canvas, #F5F3EC)', 
            borderRadius: '28px', 
            border: '1.5px solid var(--kiosk-border, #DDD8CA)', 
            padding: '28px 32px', 
            display: 'flex', 
            flexDirection: 'column', 
            gap: '20px', 
            marginBottom: '30px',
            boxSizing: 'border-box',
          }}
        >
          {/* 배정 타석 히어로 박스 (원거리 시인성 극대화) */}
          <div
            style={{
              background: '#ffffff',
              borderRadius: '22px',
              border: '1.5px solid var(--kiosk-border, #DDD8CA)',
              padding: '24px 30px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '20px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px' }}>
              <span style={{ fontSize: '22px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700, letterSpacing: '-0.4px' }}>
                {checkinMode === 'MOVE_BAY' ? (lang === 'KO' ? '이동 타석' : 'Relocated Bay') : (lang === 'KO' ? '배정 위치' : 'Assigned Bay')}
              </span>
              {floorLabel && (
                <span
                  style={{
                    padding: '4px 14px',
                    borderRadius: '10px',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '1px solid #e5e7eb',
                    fontSize: '22px',
                    fontWeight: 900,
                    color: 'var(--kiosk-ink, #0F241D)',
                  }}
                >
                  {floorLabel}
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {checkinMode === 'MOVE_BAY' && oldBayNo !== undefined && oldBayNo !== null && (
                <>
                  <span style={{ fontSize: '42px', fontWeight: 800, color: 'var(--kiosk-ink-muted, #6A7570)', textDecoration: 'line-through', fontVariantNumeric: 'tabular-nums' }}>
                    {!isNaN(Number(oldBayNo)) ? `${String(oldBayNo).padStart(2, '0')}번` : String(oldBayNo)}
                  </span>
                  <span style={{ fontSize: '34px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)' }}>➔</span>
                </>
              )}
              <span style={{ fontSize: !isNaN(Number(bayNo)) ? '84px' : '48px', fontWeight: 950, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-2.5px', lineHeight: 0.95, fontVariantNumeric: 'tabular-nums' }}>
                {!isNaN(Number(bayNo)) ? String(bayNo).padStart(2, '0') : String(bayNo)}
              </span>
              {!isNaN(Number(bayNo)) && (
                <span style={{ fontSize: '36px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.8px' }}>
                  {lang === 'KO' ? '번 타석' : ''}
                </span>
              )}
            </div>
          </div>

          {/* 이용 시간 & 이용 시간대 2열 대형 카드 */}
          <div style={{ display: 'grid', gridTemplateColumns: '0.9fr 1.35fr', gap: '18px' }}>
            <div style={{ background: '#ffffff', padding: '24px 20px', borderRadius: '22px', display: 'flex', flexDirection: 'column', gap: '8px', textAlign: 'center', border: '1.5px solid var(--kiosk-border, #DDD8CA)' }}>
              <span style={{ fontSize: '20px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>
                {checkinMode === 'MOVE_BAY' ? (lang === 'KO' ? '보전 잔여 시간' : 'Remaining Time') : (lang === 'KO' ? '이용 시간' : 'Duration')}
              </span>
              <span style={{ fontSize: '44px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-1px', fontVariantNumeric: 'tabular-nums', lineHeight: 1.1 }}>
                {durationMin}{lang === 'KO' ? '분' : ' min'}
              </span>
            </div>

            <div style={{ background: '#ffffff', padding: '24px 18px', borderRadius: '22px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', textAlign: 'center', border: '1.5px solid var(--kiosk-border, #DDD8CA)' }}>
              <span style={{ fontSize: '20px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>
                {isWaitlist
                  ? (lang === 'KO' ? '이용 예정 시간대' : 'Expected Time')
                  : (lang === 'KO' ? '이용 시간대' : 'Time Interval')}
              </span>
              <KioskTimeRangeDisplay
                start={startDisplay}
                end={endDisplay}
                lang={lang}
                digitFontSize={36}
                crossPeriodDigitFontSize={27}
                badgeFontSize={17}
                color={modeAccent}
              />
            </div>
          </div>
        </div>

        {/* 하단 대형 CTA 영역 (유료 영수증 ASK / 배정표 ASK 독립 제어 및 3버튼 균등 그리드 지원) */}
        {(() => {
          const isTripleButtonLayout = showAskSlipButton && showAskReceiptButton;
          const isAskSlipPending = showAskSlipButton && !slipPrinted;
          const isAskReceiptPending = showAskReceiptButton && !cardReceiptPrinted;
          const hasAnyAskButton = showAskSlipButton || showAskReceiptButton;
          const hasAnyAskPending = isAskSlipPending || isAskReceiptPending;
          const btnHeight = isTripleButtonLayout ? '92px' : '96px';
          const btnFontSize = isTripleButtonLayout ? '24px' : (hasAnyAskPending ? '30px' : '27px');
          const btnPadding = isTripleButtonLayout ? '0 14px' : '0 20px';
          return (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isTripleButtonLayout
                  ? 'repeat(3, 1fr)'
                  : hasAnyAskButton
                    ? (hasAnyAskPending ? '1.45fr 1fr' : '1fr 1.35fr')
                    : '1fr',
                gap: isTripleButtonLayout ? '14px' : '16px',
                width: '100%',
              }}
            >
              {showAskSlipButton && (
                <button
                  type="button"
                  data-testid="allocation-print-slip-btn"
                  className={isAskSlipPending && !isPrinting ? 'kiosk-receipt-ask-pulse-btn' : undefined}
                  disabled={isPrinting || slipPrinted}
                  onClick={() =>
                    void handlePrint({
                      includeCardReceipt: false,
                      includeSlip: true,
                      includeShortgameSlip: false,
                    })
                  }
                  style={{
                    width: '100%',
                    height: btnHeight,
                    padding: btnPadding,
                    borderRadius: '999px',
                    background: slipPrinted ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                    color: slipPrinted ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)',
                    border: slipPrinted ? '2px solid var(--kiosk-sage-border, #8FC4AA)' : '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    fontSize: btnFontSize,
                    fontWeight: 900,
                    letterSpacing: '-0.5px',
                    cursor: isPrinting || slipPrinted ? 'default' : 'pointer',
                    opacity: isPrinting ? 0.65 : 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: isTripleButtonLayout ? '8px' : '12px',
                    boxShadow: slipPrinted ? 'none' : '0 8px 20px rgba(15, 23, 42, 0.08)',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                  }}
                >
                  {slipPrinted ? (
                    <Check size={isTripleButtonLayout ? 24 : 28} strokeWidth={3} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                  ) : (
                    <Printer
                      size={isTripleButtonLayout ? 24 : 30}
                      strokeWidth={2.6}
                      style={{ color: isAskSlipPending ? '#ffffff' : 'var(--kiosk-ink, #0F241D)' }}
                    />
                  )}
                  <span>
                    {isPrintingSlip
                      ? (lang === 'KO' ? '배정표 출력 중...' : 'Printing...')
                      : slipPrinted
                        ? (lang === 'KO' ? '배정표 출력 완료' : 'Ticket Printed')
                        : (lang === 'KO' ? '배정표 출력' : 'Print Ticket')}
                  </span>
                </button>
              )}
              {showAskReceiptButton && (
                <button
                  type="button"
                  data-testid="allocation-print-receipt-btn"
                  className={isAskReceiptPending && !isPrinting ? 'kiosk-receipt-ask-pulse-btn' : undefined}
                  disabled={isPrinting || cardReceiptPrinted}
                  onClick={() =>
                    void handlePrint({
                      includeCardReceipt: true,
                      includeSlip: allocationSlipPrintMode === 'AUTO' && !slipDoneRef.current,
                      includeShortgameSlip: false,
                    })
                  }
                  style={{
                    width: '100%',
                    height: btnHeight,
                    padding: btnPadding,
                    borderRadius: '999px',
                    background: cardReceiptPrinted ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                    color: cardReceiptPrinted ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)',
                    border: cardReceiptPrinted ? '2px solid var(--kiosk-sage-border, #8FC4AA)' : '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    fontSize: btnFontSize,
                    fontWeight: 900,
                    letterSpacing: '-0.5px',
                    cursor: isPrinting || cardReceiptPrinted ? 'default' : 'pointer',
                    opacity: isPrinting ? 0.65 : 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: isTripleButtonLayout ? '8px' : '12px',
                    boxShadow: cardReceiptPrinted ? 'none' : '0 8px 20px rgba(15, 23, 42, 0.08)',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                  }}
                >
                  {cardReceiptPrinted ? (
                    <Check size={isTripleButtonLayout ? 24 : 28} strokeWidth={3} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                  ) : (
                    <Printer
                      size={isTripleButtonLayout ? 24 : 30}
                      strokeWidth={2.6}
                      style={{ color: isAskReceiptPending ? '#ffffff' : 'var(--kiosk-ink, #0F241D)' }}
                    />
                  )}
                  <span>
                    {isPrintingCardReceipt
                      ? (lang === 'KO' ? '영수증 출력 중...' : 'Printing...')
                      : cardReceiptPrinted
                        ? (lang === 'KO' ? '영수증 출력 완료' : 'Receipt Printed')
                        : (lang === 'KO' ? '영수증 출력' : 'Print Receipt')}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={triggerCloseOnce}
                style={{
                  width: '100%',
                  height: btnHeight,
                  padding: btnPadding,
                  borderRadius: '999px',
                  background: hasAnyAskPending
                    ? 'var(--kiosk-recessed, #EAE6DA)'
                    : (isWaitlist ? 'var(--kiosk-amber, #B4691E)' : 'var(--kiosk-ink, #0F241D)'),
                  color: hasAnyAskPending ? '#1e293b' : '#ffffff',
                  border: hasAnyAskPending ? '2px solid var(--kiosk-border-strong, #CCC6B6)' : 'none',
                  fontSize: isTripleButtonLayout ? '24px' : (hasAnyAskPending ? '28px' : '32px'),
                  fontWeight: 900,
                  letterSpacing: '-0.6px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: isTripleButtonLayout ? '8px' : '12px',
                  boxShadow: hasAnyAskPending
                    ? 'none'
                    : isWaitlist
                      ? '0 14px 32px rgba(217, 119, 6, 0.28)'
                      : '0 14px 32px rgba(0, 0, 0, 0.22)',
                  whiteSpace: 'nowrap',
                  transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)'
                }}
                onMouseDown={(e) => { e.currentTarget.style.transform = 'scale(0.98)'; e.currentTarget.style.opacity = '0.9'; }}
                onMouseUp={(e) => { e.currentTarget.style.transform = 'scale(1)'; e.currentTarget.style.opacity = '1'; }}
                onMouseLeave={(e) => { e.currentTarget.style.transform = 'scale(1)'; e.currentTarget.style.opacity = '1'; }}
              >
                <span>
                  {lang === 'KO'
                    ? `확인 (${countdown}s)`
                    : `Confirm (${countdown}s)`}
                </span>
                <ArrowRight size={isTripleButtonLayout ? 24 : 28} style={{ color: hasAnyAskPending ? '#1e293b' : '#ffffff' }} />
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
};
