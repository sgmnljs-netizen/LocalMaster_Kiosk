import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Check, CheckCircle2, Printer, ArrowRight, CreditCard, Calendar, User, ShoppingBag, ShieldCheck, RefreshCw } from 'lucide-react';
import { TimeMaster } from '../utils/timeMaster';
import { kioskHardwareBridge } from '../services/hardware/services/HardwareBridgeClient';
import { printKioskLockerSlip } from '../utils/kioskSlipPrinter';
import { maskDisplayName, maskHp } from '../utils/masking';
import { useKioskSettings, normalizeReceiptPrintMode } from '../stores/kioskSettings';
import { api, type KioskStoreInfo } from '../services/api';
import { allocateKioskCartDiscounts } from '../utils/kioskPurchaseEligibility';

export interface CompletedPurchaseInfo {
  memberNo?: string;
  memberName: string;
  memberHp?: string;
  itemId?: string | number | null;
  productName: string;
  quantity?: number;
  unitPrice?: number;
  cartItems?: Array<{ name: string; quantity: number; unitPrice: number; vatYn?: string }>;
  amount: number;
  originalAmount?: number;
  discountAmount?: number;
  usedPoints?: number;
  apprNo: string;
  tradeDate: string;
  startDate?: string;
  endDate?: string | null;
  days?: number;
  totalCount?: number;
  logicType?: string;
  allowedCategories?: string[];
  bundleSummary?: string[] | null;
  purchaseType?: 'MEMBERSHIP' | 'LOCKER' | 'PRODUCT';
  lockerNo?: number | string;
  cardIssuer?: string;
  cardNoMasked?: string;
  terminalId?: string;
  installmentMonths?: number;
  vatYn?: string;
}

interface PurchaseCompleteModalProps {
  purchaseInfo: CompletedPurchaseInfo;
  originalAmount?: number;
  discountAmount?: number;
  usedPoints?: number;
  startDate?: string;
  endDate?: string;
  vatYn?: string;
  lang?: 'KO' | 'EN';
  onAllocateNow?: () => void;
  onClose: () => void;
}

export const PurchaseCompleteModal: React.FC<PurchaseCompleteModalProps> = ({
  purchaseInfo,
  originalAmount: propOriginalAmount,
  discountAmount: propDiscountAmount,
  usedPoints: propUsedPoints,
  startDate: propStartDate,
  endDate: propEndDate,
  vatYn: propVatYn,
  lang = 'KO',
  onAllocateNow,
  onClose
}) => {
  const { settings } = useKioskSettings();
  const storeName = settings.deviceName || '골포스 스마트 키오스크';
  const autoPrintReceipt = settings.autoPrintReceipt ?? true;
  const receiptPrintMode = normalizeReceiptPrintMode(settings.receiptPrintMode, 'ASK');
  const isLockerPurchase = purchaseInfo?.purchaseType === 'LOCKER';
  const isRetailProductPurchase =
    purchaseInfo?.purchaseType === 'PRODUCT' ||
    ['RETAIL', 'GOODS', 'FNB', 'F&B', 'ITEM', 'GENERAL'].includes(
      String(purchaseInfo?.logicType || '').trim().toUpperCase()
    );
  const isGuestBuyer =
    !purchaseInfo?.memberNo ||
    String(purchaseInfo.memberNo).trim().toUpperCase() === 'GUEST' ||
    purchaseInfo.memberName === '비회원 고객';
  const resolvedDisplayQty = Math.max(1, Math.floor(Number(purchaseInfo?.quantity || 1) || 1));
  const hasInitialAutoPrintJob = autoPrintReceipt && (isLockerPurchase || receiptPrintMode === 'AUTO');
  const [countdown, setCountdown] = useState(10);
  const [isPrinting, setIsPrinting] = useState(hasInitialAutoPrintJob);
  const [isPrintingReceipt, setIsPrintingReceipt] = useState(false);
  const [receiptPrinted, setReceiptPrinted] = useState(false);
  const [lockerSlipDone, setLockerSlipDone] = useState(false);
  const [printStatus, setPrintStatus] = useState<string | null>(null);
  const [hasPrintError, setHasPrintError] = useState(false);
  const [storeInfo, setStoreInfo] = useState<KioskStoreInfo | null>(null);
  const hasAutoPrintedRef = useRef(false);
  const isPrintingRef = useRef(false);
  const receiptDoneRef = useRef(false);
  const lockerSlipDoneRef = useRef(false);
  const hasClosedRef = useRef(false);

  const triggerCloseOnce = useCallback(() => {
    if (hasClosedRef.current) return;
    hasClosedRef.current = true;
    onClose();
  }, [onClose]);

  const triggerAllocateOnce = useCallback(() => {
    if (hasClosedRef.current || !onAllocateNow) return;
    hasClosedRef.current = true;
    onAllocateNow();
  }, [onAllocateNow]);

  // 오늘 날짜 및 유효기간 계산 (TimeMaster SSOT 적용 — 무기한 횟수권은 30일 강제 합성 금지)
  const ONE_DAY_MS = 86400000;
  const todayStr = TimeMaster.getKstYmd(new Date());
  const startDate = propStartDate || purchaseInfo.startDate || todayStr;
  const rawEndDate = propEndDate ?? purchaseInfo.endDate;
  const isUnlimitedCountOrLesson =
    (['COUNT', 'COUPON', 'LESSON'].includes(String(purchaseInfo.logicType || '').toUpperCase()) ||
      (purchaseInfo.totalCount !== undefined && purchaseInfo.totalCount > 0)) &&
    (!purchaseInfo.days || purchaseInfo.days <= 0);
  const computedFallbackEnd =
    purchaseInfo.days && purchaseInfo.days > 0
      ? TimeMaster.getKstYmd(new Date(Date.now() + (purchaseInfo.days - 1) * ONE_DAY_MS))
      : isUnlimitedCountOrLesson
        ? null
        : TimeMaster.getKstYmd(new Date(Date.now() + 30 * ONE_DAY_MS));
  const endDate = rawEndDate || computedFallbackEnd;
  const countBadgeSuffix =
    purchaseInfo.totalCount && purchaseInfo.totalCount > 0 ? ` (총 ${purchaseInfo.totalCount}회)` : '';
  const periodDisplayStr = endDate
    ? `${startDate} ~ ${endDate}${countBadgeSuffix}`
    : `${startDate} ~ 무기한${countBadgeSuffix || ' (횟수 소진 시까지)'}`;

  useEffect(() => {
    api.getStoreInfo().then((info) => {
      if (info) setStoreInfo(info);
    }).catch(console.error);
  }, []);

  const handlePrint = useCallback(async (printOpts?: { includeReceipt?: boolean; includeLockerSlip?: boolean }) => {
    if (isPrintingRef.current) return;
    isPrintingRef.current = true;
    setIsPrinting(true);
    setHasPrintError(false);
    const includeReceipt = printOpts?.includeReceipt ?? true;
    const includeLockerSlip = printOpts?.includeLockerSlip ?? isLockerPurchase;
    setIsPrintingReceipt(includeReceipt);
    setPrintStatus(lang === 'KO' ? '출력 중...' : 'Printing...');
    try {
      const safeApprNo = purchaseInfo?.apprNo || `NONVAN-${Date.now().toString().slice(-6)}`;
      const resolvedQty = Math.max(1, Math.floor(Number(purchaseInfo?.quantity || 1) || 1));
      const totalAmt = purchaseInfo?.amount || 0;
      const resolvedDiscount =
        (propDiscountAmount ?? purchaseInfo?.discountAmount ?? 0) +
        (propUsedPoints ?? purchaseInfo?.usedPoints ?? 0);
      const resolvedOriginalTotal =
        propOriginalAmount ?? purchaseInfo?.originalAmount ?? (totalAmt + resolvedDiscount);
      const resolvedUnitPrice =
        purchaseInfo?.unitPrice ??
        (resolvedQty > 1 ? Math.round(resolvedOriginalTotal / resolvedQty) : resolvedOriginalTotal);
      const isTaxFree = String(propVatYn || purchaseInfo?.vatYn || 'Y').toUpperCase() === 'N';
      const vat = isTaxFree ? 0 : Math.round(totalAmt / 11);
      const supply = isTaxFree ? 0 : totalAmt - vat;
      const taxFreeAmt = isTaxFree ? totalAmt : 0;

      const info = storeInfo || (await api.getStoreInfo().catch(() => null));
      if (info && !storeInfo) setStoreInfo(info);

      const resolvedStoreInfo = {
        store_name: info?.store_nm || storeName,
        biz_no: info?.biz_no || info?.biz_reg_no || '',
        ceo_name: info?.ceo_name || info?.owner_name || '',
        tel: info?.tel || '',
        address: info?.address || '',
      };

      const tradeDtStr = purchaseInfo?.tradeDate || TimeMaster.formatKstDateTime(new Date());
      const targetReceipt = includeReceipt;
      const targetLockerSlip = isLockerPurchase && includeLockerSlip;
      const allTargetsDone =
        (!targetReceipt || receiptDoneRef.current) && (!targetLockerSlip || lockerSlipDoneRef.current);
      const shouldPrintReceipt = targetReceipt && (allTargetsDone || !receiptDoneRef.current);
      const shouldPrintLockerSlip = targetLockerSlip && (allTargetsDone || !lockerSlipDoneRef.current);

      let receiptOk = !targetReceipt || receiptDoneRef.current;
      let errDetail = '';
      if (shouldPrintReceipt) {
        const hasCartLines = Array.isArray(purchaseInfo?.cartItems) && purchaseInfo.cartItems.length >= 2;
        const receiptItems = hasCartLines
          ? (() => {
              const lines = purchaseInfo.cartItems!;
              const grossList = lines.map((line) => {
                const qtyVal = Math.max(1, Math.floor(Number(line.quantity) || 1));
                return line.unitPrice * qtyVal;
              });
              const allocatedDiscs = allocateKioskCartDiscounts(grossList, resolvedDiscount);
              return lines.map((line, idx) => {
                const qtyVal = Math.max(1, Math.floor(Number(line.quantity) || 1));
                const gross = grossList[idx];
                const lineDisc = allocatedDiscs[idx] ?? 0;
                return {
                  name: line.name,
                  qty: qtyVal,
                  unit_price: line.unitPrice,
                  amount: Math.max(0, gross - lineDisc),
                  discount_amt: lineDisc,
                  is_tax_free: String(line.vatYn || 'Y').toUpperCase() === 'N',
                };
              });
            })()
          : [
              {
                name: purchaseInfo?.productName || '이용권',
                qty: resolvedQty,
                unit_price: resolvedUnitPrice,
                amount: totalAmt,
                discount_amt: resolvedDiscount,
                is_tax_free: isTaxFree,
              },
            ];
        const res = await kioskHardwareBridge.printReceipt({
          sale_id: `SALE-${safeApprNo}`,
          receipt_no: `RC-${safeApprNo.slice(-6)}`,
          trade_dt: tradeDtStr,
          client_type: 'KIOSK',
          member_name: isGuestBuyer ? '비회원 고객' : (purchaseInfo?.memberName || '비회원'),
          member_no: isGuestBuyer ? undefined : purchaseInfo?.memberNo,
          pay_method: totalAmt > 0 ? 'CARD' : 'POINT',
          store_info: resolvedStoreInfo,
          items: receiptItems,
          tax_summary: {
            supply_amt: supply,
            tax_amt: vat,
            tax_free_amt: taxFreeAmt,
            total_amt: resolvedOriginalTotal,
            discount_amt: resolvedDiscount,
            pay_amt: totalAmt,
          },
          card_info: totalAmt > 0 ? {
            issuer_name: purchaseInfo?.cardIssuer || '신용카드',
            card_no_masked: purchaseInfo?.cardNoMasked || '신용카드',
            approval_no: safeApprNo,
            installment_months: purchaseInfo?.installmentMonths ?? 0,
            terminal_id: purchaseInfo?.terminalId || settings.terminalId || api.getTerminalId(),
          } : undefined,
          footer_message: isRetailProductPurchase
            ? '영수증을 지참해 카운터에서 상품을 수령해 주세요.\n키오스크 결제가 완료되었습니다.'
            : `유효기간: ${periodDisplayStr}\n키오스크 결제가 완료되었습니다.`,
        });
        receiptOk = Boolean(res?.success);
        receiptDoneRef.current = receiptOk;
        if (receiptOk) {
          setReceiptPrinted(true);
        }
        if (!receiptOk && res?.message) {
          errDetail = res.message;
        }
      }

      let lockerSlipOk = !targetLockerSlip || lockerSlipDoneRef.current;
      if (shouldPrintLockerSlip) {
        const extractedLockerNo =
          purchaseInfo.lockerNo ||
          (purchaseInfo.productName ? purchaseInfo.productName.replace(/[^0-9]/g, '') : '') ||
          '-';
        const lockerRes = await printKioskLockerSlip({
          lockerNo: extractedLockerNo,
          memberName: purchaseInfo.memberName,
          memberNo: purchaseInfo.memberNo,
          productName: purchaseInfo.productName,
          actionLabel: '라카 대여/연장',
          startDate,
          endDate: endDate || undefined,
          days: purchaseInfo.days,
          storeInfo: resolvedStoreInfo,
          tradeDt: tradeDtStr,
        });
        lockerSlipOk = Boolean(lockerRes?.success);
        lockerSlipDoneRef.current = lockerSlipOk;
        setLockerSlipDone(lockerSlipOk);
        if (!lockerSlipOk && lockerRes?.message && !errDetail) {
          errDetail = lockerRes.message;
        }
      }

      const finalOk = receiptOk && lockerSlipOk;
      setHasPrintError(!finalOk);
      if (finalOk) {
        setPrintStatus(lang === 'KO' ? '출력 완료' : 'Printed');
        setCountdown((prev) => Math.max(prev, 10));
      } else {
        setPrintStatus(
          errDetail && errDetail.includes('용지')
            ? (lang === 'KO' ? '프린터 용지 부족' : 'Paper Out')
            : errDetail && errDetail.includes('커버')
              ? (lang === 'KO' ? '프린터 커버 열림' : 'Cover Open')
              : (lang === 'KO' ? '프린터 미연결' : 'Printer Offline')
        );
        setCountdown(20);
      }
    } catch {
      setHasPrintError(true);
      setPrintStatus(lang === 'KO' ? '프린터 미연결' : 'Printer Offline');
      setCountdown(20);
    } finally {
      isPrintingRef.current = false;
      setIsPrinting(false);
      setIsPrintingReceipt(false);
    }
  }, [purchaseInfo, propOriginalAmount, propDiscountAmount, propUsedPoints, propVatYn, storeName, storeInfo, settings.terminalId, lang, periodDisplayStr, startDate, endDate, isLockerPurchase]);

  useEffect(() => {
    if (hasInitialAutoPrintJob && !hasAutoPrintedRef.current) {
      hasAutoPrintedRef.current = true;
      void handlePrint({
        includeReceipt: receiptPrintMode === 'AUTO',
        includeLockerSlip: isLockerPurchase,
      });
    } else if (!hasInitialAutoPrintJob) {
      setIsPrinting(false);
    }
  }, [hasInitialAutoPrintJob, handlePrint, receiptPrintMode, isLockerPurchase]);

  useEffect(() => {
    if (isPrinting) return;
    // 10초 카운트다운 타이머 (인쇄 중에는 대기, 실패 시 20초 — React 18 StrictMode 안전을 위해 updater 내부 onClose 호출 금지)
    const timer = setInterval(() => {
      setCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);

    return () => {
      clearInterval(timer);
    };
  }, [isPrinting]);

  useEffect(() => {
    if (!isPrinting && countdown <= 0) {
      triggerCloseOnce();
    }
  }, [countdown, isPrinting, triggerCloseOnce]);

  const isPrinterOffline = !isPrinting && (hasPrintError || printStatus === '프린터 미연결' || printStatus === 'Printer Offline' || printStatus === '프린터 용지 부족' || printStatus === 'Paper Out');

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(15, 36, 29, 0.56)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 99999,
        padding: '24px'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '680px',
          maxHeight: 'calc(var(--kiosk-vh, 100vh) - 160px)',
          overflowY: 'auto',
          overflowX: 'hidden',
          boxSizing: 'border-box',
          background: '#FFFFFF',
          borderRadius: '32px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 25px 60px rgba(15, 36, 29, 0.26)',
          padding: '40px 36px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          color: 'var(--kiosk-ink, #0F241D)',
          position: 'relative',
        }}
      >
        {/* 상단 체크 및 프린팅 성공 아이콘 */}
        <div style={{ marginBottom: '20px' }}>
          <div
            style={{
              width: '80px',
              height: '80px',
              borderRadius: '50%',
              background: 'var(--kiosk-sage-bg, #E3F2EA)',
              border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 6px 20px rgba(20, 59, 46, 0.20)'
            }}
          >
            <CheckCircle2 size={48} style={{ color: 'var(--kiosk-primary, #143B2E)', strokeWidth: 2.5 }} />
          </div>
        </div>

        {/* 타이틀 헤더 */}
        <h2 style={{ fontSize: '32px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '8px', letterSpacing: '-1px' }}>
          {lang === 'KO' ? '결제 및 등록이 완료되었습니다!' : 'Payment & Purchase Completed!'}
        </h2>

        {/* 영수증 인출 상태 안내 */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            background: isPrinting ? '#F0F5F7' : isPrinterOffline ? '#fef2f2' : 'var(--kiosk-mint-wash, #F0F7F3)',
            border: `1px solid ${isPrinting ? '#BDD4E0' : isPrinterOffline ? '#fecdd3' : '#bbf7d0'}`,
            padding: '10px 20px',
            borderRadius: '20px',
            color: isPrinting ? 'var(--kiosk-receipt-blue, #1D4E6B)' : isPrinterOffline ? '#dc2626' : '#15803d',
            fontSize: '15px',
            fontWeight: 700,
            marginBottom: '28px'
          }}
        >
          <Printer size={20} className={isPrinting ? 'animate-bounce' : ''} />
          <span>
            {!autoPrintReceipt
              ? (lang === 'KO' ? '결제가 완료되었습니다. (프린터 미사용 설정)' : 'Payment completed.')
              : isPrinting
                ? (lang === 'KO'
                    ? (isPrintingReceipt ? '영수증이 인출기에서 인쇄 중입니다...' : '라카 확인증이 인쇄 중입니다...')
                    : 'Printing...')
                : isPrinterOffline
                  ? `${lang === 'KO' ? '영수증 인쇄 상태' : 'Print Status'}: ${printStatus}`
                  : receiptPrintMode === 'OFF'
                    ? (lang === 'KO'
                        ? (isLockerPurchase ? '라카 확인증이 출력되었습니다.' : '결제가 완료되었습니다. (영수증 미출력 설정)')
                        : 'Payment completed.')
                    : receiptPrintMode === 'ASK' && !receiptPrinted
                      ? (lang === 'KO'
                          ? (isLockerPurchase
                              ? '라카 확인증이 출력되었습니다 · 영수증 필요 시 아래 [영수증 출력] 터치'
                              : '결제가 완료되었습니다 · 영수증이 필요하시면 아래 [영수증 출력]을 눌러주세요')
                          : 'Tap [Print Receipt] below if you need a receipt.')
                      : (lang === 'KO' ? '영수증 출력이 완료되었습니다. 영수증을 챙겨주세요!' : 'Receipt printed successfully!')}
          </span>
        </div>

        {/* 구매 및 결제 세부 명세 카드 */}
        <div
          style={{
            width: '100%',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            borderRadius: '24px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            padding: '24px 28px',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            marginBottom: '24px',
            textAlign: 'left'
          }}
        >
          {/* 구매 상품 헤더 */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderBottom: '1px solid var(--kiosk-border, #DDD8CA)',
              paddingBottom: '14px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <ShoppingBag size={20} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
              <span style={{ fontSize: '16px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 600 }}>구매 상품</span>
            </div>
            <span style={{ fontSize: '20px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', textAlign: 'right' }}>
              {purchaseInfo.productName}
              {resolvedDisplayQty > 1 && !(purchaseInfo.cartItems && purchaseInfo.cartItems.length >= 2) && (
                <span style={{ color: 'var(--kiosk-primary, #143B2E)', marginLeft: '6px' }}>
                  × {resolvedDisplayQty}개
                </span>
              )}
              {purchaseInfo.cartItems && purchaseInfo.cartItems.length >= 2 && (
                <span style={{ color: 'var(--kiosk-primary, #143B2E)', marginLeft: '6px', fontSize: '16px' }}>
                  (총 {resolvedDisplayQty}개)
                </span>
              )}
            </span>
          </div>

          {purchaseInfo.cartItems && purchaseInfo.cartItems.length >= 2 && (
            <div
              data-testid="purchase-complete-cart-lines"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                padding: '10px 12px',
                borderRadius: '14px',
                background: '#ffffff',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                fontSize: '14px',
                maxHeight: '220px',
                overflowY: 'auto',
              }}
            >
              {purchaseInfo.cartItems.map((line, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <span style={{ color: 'var(--kiosk-ink-mid, #2E3A35)', fontWeight: 700 }}>
                    {line.name} <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>× {line.quantity}</strong>
                  </span>
                  <span style={{ color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                    {(line.unitPrice * line.quantity).toLocaleString()}원
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* 구매 상세 항목 목록 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '15px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                <User size={16} />
                <span>{isGuestBuyer ? '구매 고객' : '구매 회원'}</span>
              </div>
              <span style={{ fontWeight: 800, color: '#1e293b' }}>
                {isGuestBuyer
                  ? '비회원 고객'
                  : `${maskDisplayName(purchaseInfo.memberName)} 님 ${purchaseInfo.memberHp ? `(${maskHp(purchaseInfo.memberHp)})` : ''}`.trim()}
              </span>
            </div>

            {!isRetailProductPurchase && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                  <Calendar size={16} />
                  <span>유효 기간</span>
                </div>
                <span style={{ fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)' }}>
                  {periodDisplayStr}
                </span>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                <CreditCard size={16} />
                <span>결제 수단 / 승인번호</span>
              </div>
              <span style={{ fontWeight: 700, color: 'var(--kiosk-ink-mid, #2E3A35)' }}>
                {purchaseInfo?.cardIssuer || (purchaseInfo?.amount > 0 ? '신용카드 IC' : '포인트/쿠폰 결제')} ({purchaseInfo?.apprNo || '승인완료'})
              </span>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: 'var(--kiosk-ink-sub, #5A6862)' }}>결제 일시</span>
              <span style={{ fontWeight: 600, color: 'var(--kiosk-ink-sub, #5A6862)', fontSize: '14px', fontVariantNumeric: 'tabular-nums' }}>
                {(() => {
                  const raw = String(purchaseInfo.tradeDate || '').trim();
                  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2}:\d{2})/);
                  return isoMatch ? `${isoMatch[1]}.${isoMatch[2]}.${isoMatch[3]} ${isoMatch[4]}` : raw;
                })()}
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                borderTop: '1px dashed var(--kiosk-border-strong, #CCC6B6)',
                paddingTop: '12px',
                marginTop: '4px'
              }}
            >
              <span style={{ fontSize: '17px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>총 결제 금액</span>
              <span style={{ fontSize: '26px', fontWeight: 950, color: 'var(--kiosk-primary, #143B2E)' }}>
                {purchaseInfo.amount.toLocaleString()} <span style={{ fontSize: '18px', fontWeight: 800 }}>원</span>
              </span>
            </div>
          </div>
        </div>

        {/* 이어서 바로 타석 배정받기 CTA 버튼 (회원권/횟수권 구매 시 제공) */}
        {onAllocateNow && purchaseInfo.purchaseType === 'MEMBERSHIP' && (
          <button
            type="button"
            data-testid="purchase-allocate-now-btn"
            onClick={triggerAllocateOnce}
            style={{
              width: '100%',
              height: '62px',
              marginBottom: '12px',
              borderRadius: '999px',
              background: 'var(--kiosk-primary, #143B2E)',
              color: 'var(--kiosk-surface-soft, #FAF8F2)',
              border: '1px solid var(--kiosk-accent, #B38E52)',
              fontSize: '19px',
              fontWeight: 900,
              letterSpacing: '-0.5px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              boxShadow: '0 8px 20px rgba(15, 36, 29, 0.25)',
              transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)'
            }}
          >
            <span>{lang === 'KO' ? '🎯 구매한 회원권으로 바로 타석 배정받기' : '🎯 Allocate Teebox Now with New Pass'}</span>
            <ArrowRight size={20} style={{ color: '#ffffff' }} />
          </button>
        )}

        {/* 버튼 영역: 선택 출력(ASK) 미출력 시 [영수증 출력]을 에메랄드 두근두근 메인 버튼(1.45:1)으로 강조 */}
        {/* Why(H-14): 라카 구매 + ASK 영수증 + 프린터 장애 3버튼 동시 노출 시 680px 가로 1행 오버플로우를 막기 위해 보조 재출력 버튼을 상단 풀폭 행으로 분리한다. */}
        {(() => {
          const isAskReceiptPending =
            autoPrintReceipt && receiptPrintMode === 'ASK' && !receiptPrinted;
          const showReceiptActionBtn = autoPrintReceipt && receiptPrintMode !== 'OFF';
          const showLockerRetryBtn =
            autoPrintReceipt &&
            isLockerPurchase &&
            isPrinterOffline &&
            (receiptPrintMode === 'OFF' ||
              ((receiptPrintMode === 'ASK' && !lockerSlipDoneRef.current) && !lockerSlipDone));
          const stackLockerRetryAbove = showReceiptActionBtn && showLockerRetryBtn;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
              {stackLockerRetryAbove && (
                <button
                  type="button"
                  data-testid="purchase-retry-locker-slip-btn"
                  onClick={() =>
                    void handlePrint({
                      includeReceipt: false,
                      includeLockerSlip: true,
                    })
                  }
                  disabled={isPrinting}
                  style={{
                    width: '100%',
                    height: '64px',
                    padding: '0 20px',
                    borderRadius: '999px',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    color: 'var(--kiosk-ink, #0F241D)',
                    border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    fontSize: '18px',
                    fontWeight: 800,
                    cursor: isPrinting ? 'default' : 'pointer',
                    opacity: isPrinting ? 0.55 : 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Printer size={20} style={{ color: 'var(--kiosk-ink, #0F241D)' }} />
                  <span>{lang === 'KO' ? '라카 확인증 재출력' : 'Reprint Locker Slip'}</span>
                </button>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', width: '100%' }}>
                {showReceiptActionBtn && (
                  <button
                    type="button"
                    data-testid="purchase-print-receipt-btn"
                    className={isAskReceiptPending && !isPrinting ? 'kiosk-receipt-ask-pulse-btn' : undefined}
                    onClick={() =>
                      void handlePrint({
                        includeReceipt: true,
                        includeLockerSlip: isLockerPurchase && !lockerSlipDoneRef.current,
                      })
                    }
                    disabled={isPrinting || (receiptPrintMode === 'ASK' && receiptPrinted)}
                    style={{
                      flex: isAskReceiptPending ? '1.45 1 220px' : '1 1 200px',
                      minWidth: 0,
                      height: '76px',
                      padding: '0 20px',
                      borderRadius: '999px',
                      background: receiptPrintMode === 'ASK' && receiptPrinted ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-canvas, #F5F3EC)',
                      color: receiptPrintMode === 'ASK' && receiptPrinted ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)',
                      border:
                        receiptPrintMode === 'ASK' && receiptPrinted
                          ? '2px solid var(--kiosk-sage-border, #8FC4AA)'
                          : '2px solid var(--kiosk-border-strong, #CCC6B6)',
                      fontSize: isAskReceiptPending ? '22px' : '18px',
                      fontWeight: 900,
                      letterSpacing: '-0.4px',
                      cursor: isPrinting || (receiptPrintMode === 'ASK' && receiptPrinted) ? 'default' : 'pointer',
                      opacity: isPrinting ? 0.55 : 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '10px',
                      transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {receiptPrintMode === 'ASK' && receiptPrinted ? (
                      <Check size={22} strokeWidth={2.8} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                    ) : (
                      <Printer
                        size={isAskReceiptPending ? 24 : 20}
                        strokeWidth={isAskReceiptPending ? 2.6 : 2.2}
                        style={{ color: isAskReceiptPending ? '#ffffff' : 'var(--kiosk-ink, #0F241D)' }}
                      />
                    )}
                    <span>
                      {receiptPrintMode === 'ASK'
                        ? receiptPrinted
                          ? (lang === 'KO' ? '영수증 출력 완료' : 'Printed')
                          : (lang === 'KO' ? '영수증 출력' : 'Print Receipt')
                        : (lang === 'KO' ? '영수증 재출력' : 'Reprint')}
                    </span>
                  </button>
                )}
                {showLockerRetryBtn && !stackLockerRetryAbove && (
                  <button
                    type="button"
                    data-testid="purchase-retry-locker-slip-btn"
                    onClick={() =>
                      void handlePrint({
                        includeReceipt: false,
                        includeLockerSlip: true,
                      })
                    }
                    disabled={isPrinting}
                    style={{
                      flex: '1 1 200px',
                      minWidth: 0,
                      height: '76px',
                      padding: '0 20px',
                      borderRadius: '999px',
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      color: 'var(--kiosk-ink, #0F241D)',
                      border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                      fontSize: '18px',
                      fontWeight: 800,
                      cursor: isPrinting ? 'default' : 'pointer',
                      opacity: isPrinting ? 0.55 : 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <Printer size={20} style={{ color: 'var(--kiosk-ink, #0F241D)' }} />
                    <span>{lang === 'KO' ? '라카 확인증 재출력' : 'Reprint Locker Slip'}</span>
                  </button>
                )}

                <button
                  onClick={triggerCloseOnce}
                  style={{
                    flex: isAskReceiptPending ? '1 1 180px' : '2 1 200px',
                    minWidth: 0,
                    height: '76px',
                    padding: '0 20px',
                    borderRadius: '999px',
                    background: isAskReceiptPending ? 'var(--kiosk-recessed, #EAE6DA)' : 'var(--kiosk-ink, #0F241D)',
                    color: isAskReceiptPending ? '#1e293b' : '#ffffff',
                    border: isAskReceiptPending ? '2px solid var(--kiosk-border-strong, #CCC6B6)' : 'none',
                    fontSize: '20px',
                    fontWeight: 800,
                    letterSpacing: '-0.5px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '10px',
                    boxShadow: isAskReceiptPending ? 'none' : '0 10px 25px rgba(0, 0, 0, 0.18)',
                    transition: 'all 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
                    whiteSpace: 'nowrap',
                  }}
                  onMouseDown={(e) => {
                    e.currentTarget.style.transform = 'scale(0.97)';
                  }}
                  onMouseUp={(e) => {
                    e.currentTarget.style.transform = 'scale(1)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.transform = 'scale(1)';
                  }}
                  onTouchCancel={(e) => {
                    e.currentTarget.style.transform = 'scale(1)';
                  }}
                >
                  <span>{lang === 'KO' ? `확인 (${countdown}s)` : `Confirm (${countdown}s)`}</span>
                  <ArrowRight size={22} style={{ color: isAskReceiptPending ? '#1e293b' : '#ffffff' }} />
                </button>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
};
