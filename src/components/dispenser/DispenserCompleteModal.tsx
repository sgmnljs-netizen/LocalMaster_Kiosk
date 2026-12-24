import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Flag,
  MapPin,
  Printer,
  RefreshCw,
  ScanFace,
  ShoppingBasket,
  Volume2,
} from 'lucide-react';
import { api, type DispenserPassSummary, type KioskStoreInfo } from '../../services/api';
import { kioskHardwareBridge } from '../../services/hardware/services/HardwareBridgeClient';
import {
  useKioskSettings,
  normalizeReceiptPrintMode,
  normalizeDispenserSlipPrintMode,
} from '../../stores/kioskSettings';
import { printKioskDispenserSlip } from '../../utils/kioskSlipPrinter';
import { maskDisplayName } from '../../utils/masking';
import { TimeMaster } from '../../utils/timeMaster';
import {
  appendKoreanParticleRo,
  buildDispenserCompleteSpeechText,
  playDispenserVoiceGuide,
  resolveDispenserLocationLabel,
} from './dispenserFlowUtils';

export interface DispenserReceiptContext {
  saleId?: string;
  productName: string;
  amount: number;
  vatYn?: string;
  apprNo?: string;
  tradeDate?: string;
  cardIssuer?: string;
  cardNoMasked?: string;
  installmentMonths?: number;
  terminalId?: string;
}

interface DispenserCompleteModalProps {
  passInfo: DispenserPassSummary;
  reused?: boolean;
  receiptContext?: DispenserReceiptContext | null;
  dispenserLocationLabel?: string | null;
  isDailyPurchase?: boolean;
  onDone: () => void;
}

const AUTO_CLOSE_SEC = 15;

export const DispenserCompleteModal: React.FC<DispenserCompleteModalProps> = ({
  passInfo,
  reused = false,
  receiptContext = null,
  dispenserLocationLabel = null,
  isDailyPurchase,
  onDone,
}) => {
  const { settings } = useKioskSettings();
  const autoPrintReceipt = settings.autoPrintReceipt ?? true;
  const receiptPrintMode = normalizeReceiptPrintMode(settings.receiptPrintMode, 'ASK');
  const dispenserSlipPrintMode = normalizeDispenserSlipPrintMode(settings.dispenserSlipPrintMode, 'ALL');
  const voiceGuideEnabled = settings.dispenserVoiceGuideEnabled !== false;
  const isDaily = isDailyPurchase ?? (Boolean(receiptContext) || passInfo.pass_type === 'DAILY_TEMP');
  const isUnlimitedQuota = passInfo.total_quota === null || passInfo.total_quota === undefined;
  const safeTotalQuota = isUnlimitedQuota
    ? 0
    : Number.isFinite(Number(passInfo.total_quota))
      ? Math.max(0, Math.floor(Number(passInfo.total_quota)))
      : 0;
  const remainingQuota = (() => {
    if (isUnlimitedQuota) return 0;
    if (passInfo.remaining_count !== null && passInfo.remaining_count !== undefined) {
      const n = Number(passInfo.remaining_count);
      return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : safeTotalQuota;
    }
    const usedNum = Number(passInfo.used_count ?? 0);
    const safeUsed = Number.isFinite(usedNum) ? Math.max(0, Math.floor(usedNum)) : 0;
    return Math.max(0, safeTotalQuota - safeUsed);
  })();
  const locationPhrase = useMemo(
    () => resolveDispenserLocationLabel(dispenserLocationLabel),
    [dispenserLocationLabel]
  );
  const speechText = useMemo(
    () =>
      buildDispenserCompleteSpeechText({
        locationLabel: locationPhrase,
        isDailyPurchase: isDaily,
      }),
    [locationPhrase, isDaily]
  );
  const voiceKind: 'daily' | 'member' = isDaily ? 'daily' : 'member';
  const cancelSpeechRef = useRef<(() => void) | null>(null);
  const [countdown, setCountdown] = useState<number>(AUTO_CLOSE_SEC);
  const [isPrinting, setIsPrinting] = useState<boolean>(false);
  const [receiptPrinted, setReceiptPrinted] = useState<boolean>(false);
  const [printStatus, setPrintStatus] = useState<string | null>(null);
  const [hasPrintError, setHasPrintError] = useState<boolean>(false);
  const [isPrintingSlip, setIsPrintingSlip] = useState<boolean>(false);
  const [slipPrinted, setSlipPrinted] = useState<boolean>(false);
  const [slipPrintStatus, setSlipPrintStatus] = useState<string | null>(null);
  const [hasSlipPrintError, setHasSlipPrintError] = useState<boolean>(false);
  const storeInfoRef = useRef<KioskStoreInfo | null>(null);
  const storeInfoPromiseRef = useRef<Promise<KioskStoreInfo | null> | null>(null);
  const mountedRef = useRef<boolean>(true);
  const isPrintingRef = useRef<boolean>(false);
  const isPrintingSlipRef = useRef<boolean>(false);
  // Why([AUD-M05]): 자동/수동 확인표 출력과 카드 영수증 출력이 동일 WebSerial/브릿지 프린터 포트를 공유하므로
  // 공용 뮤텍스로 상호 배제해 자동 출력 도중 수동 버튼 연타 시 port.open() 경합을 차단한다.
  const isPrinterBusyRef = useRef<boolean>(false);
  const hasAutoPrintedRef = useRef<boolean>(false);
  const hasAutoPrintedSlipRef = useRef<boolean>(false);
  const hasTriggeredDoneRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const getStoreInfoOnce = useCallback(async (): Promise<KioskStoreInfo | null> => {
    if (storeInfoRef.current) return storeInfoRef.current;
    if (!storeInfoPromiseRef.current) {
      storeInfoPromiseRef.current = api
        .getStoreInfo()
        .then((info) => {
          if (info) storeInfoRef.current = info;
          return info;
        })
        .catch(() => null)
        .finally(() => {
          storeInfoPromiseRef.current = null;
        });
    }
    return storeInfoPromiseRef.current;
  }, []);

  const triggerDoneOnce = useCallback(() => {
    if (hasTriggeredDoneRef.current) return;
    hasTriggeredDoneRef.current = true;
    onDone();
  }, [onDone]);

  const handlePrintSlip = useCallback(async () => {
    if (isPrinterBusyRef.current || isPrintingSlipRef.current || !mountedRef.current) return;
    isPrinterBusyRef.current = true;
    isPrintingSlipRef.current = true;
    setIsPrintingSlip(true);
    setHasSlipPrintError(false);
    setSlipPrintStatus('입실 확인표 출력 중...');
    try {
      const info = await getStoreInfoOnce();
      // 모달이 getStoreInfo 대기 중 닫혔다면 다음 손님 화면에서 지연 인쇄가 나가지 않도록 중단
      if (!mountedRef.current) return;

      const res = await printKioskDispenserSlip({
        passId: passInfo.pass_id,
        memberName: passInfo.member_name || (isDaily ? '일일방문객' : '회원'),
        memberNo: passInfo.member_no,
        productName: receiptContext?.productName || passInfo.prod_nm || (isDaily ? '일일 볼배급권' : '정기 이용권'),
        isDaily,
        remainingQuota: isUnlimitedQuota ? null : remainingQuota,
        totalQuota: isUnlimitedQuota ? null : safeTotalQuota,
        locationLabel: locationPhrase,
        tradeDt: receiptContext?.tradeDate || TimeMaster.formatKstDateTime(new Date()),
        storeInfo: {
          store_name: info?.store_nm || settings.deviceName || '골포스 스마트 키오스크',
          biz_no: info?.biz_no || info?.biz_reg_no || '',
          ceo_name: info?.ceo_name || info?.owner_name || '',
          tel: info?.tel || '',
          address: info?.address || '',
        },
      });
      if (!mountedRef.current) return;

      if (res?.success) {
        setSlipPrinted(true);
        setSlipPrintStatus('입실 확인표 출력 완료');
        setHasSlipPrintError(false);
        setCountdown((prev) => Math.max(prev, 6));
      } else {
        const msg = res?.message || '';
        setHasSlipPrintError(true);
        setSlipPrintStatus(
          msg.includes('용지')
            ? '확인표 출력 실패 (프린터 용지 부족)'
            : msg.includes('커버')
              ? '확인표 출력 실패 (프린터 커버 열림)'
              : '확인표 출력 실패 (프린터 미연결)'
        );
        setCountdown((prev) => Math.max(prev, 15));
      }
    } catch {
      if (!mountedRef.current) return;
      setHasSlipPrintError(true);
      setSlipPrintStatus('확인표 출력 실패 (프린터 미연결)');
      setCountdown((prev) => Math.max(prev, 15));
    } finally {
      isPrinterBusyRef.current = false;
      isPrintingSlipRef.current = false;
      if (mountedRef.current) {
        setIsPrintingSlip(false);
      }
    }
  }, [
    getStoreInfoOnce,
    isDaily,
    isUnlimitedQuota,
    locationPhrase,
    passInfo.member_name,
    passInfo.member_no,
    passInfo.pass_id,
    passInfo.prod_nm,
    receiptContext?.productName,
    receiptContext?.tradeDate,
    remainingQuota,
    safeTotalQuota,
    settings.deviceName,
  ]);

  const handlePrintReceipt = useCallback(async () => {
    if (!receiptContext || isPrinterBusyRef.current || isPrintingRef.current || !mountedRef.current) return;
    isPrinterBusyRef.current = true;
    isPrintingRef.current = true;
    setIsPrinting(true);
    setHasPrintError(false);
    setPrintStatus('영수증 출력 중...');
    try {
      const info = await getStoreInfoOnce();
      if (!mountedRef.current) return;

      const totalAmt = Math.max(0, Number(receiptContext.amount || 0));
      const isTaxFree = String(receiptContext.vatYn || 'Y').toUpperCase() === 'N';
      const vat = isTaxFree ? 0 : Math.round(totalAmt / 11);
      const supply = isTaxFree ? 0 : totalAmt - vat;
      const taxFreeAmt = isTaxFree ? totalAmt : 0;
      const safeApprNo = receiptContext.apprNo || `DISP-${Date.now().toString().slice(-6)}`;
      const tradeDtStr = receiptContext.tradeDate || TimeMaster.formatKstDateTime(new Date());
      const quotaSummary = isUnlimitedQuota
        ? '당일 무제한 볼 배급'
        : `볼 배급 ${safeTotalQuota}회 (당일 유효)`;

      const res = await kioskHardwareBridge.printReceipt({
        sale_id: receiptContext.saleId || `SALE-${safeApprNo}`,
        receipt_no: `RC-${safeApprNo.slice(-6)}`,
        trade_dt: tradeDtStr,
        client_type: 'KIOSK',
        member_name: passInfo.member_name || '일일방문객',
        member_no: passInfo.member_no,
        pay_method: totalAmt > 0 ? 'CARD' : 'FREE',
        store_info: {
          store_name: info?.store_nm || settings.deviceName || '골포스 스마트 키오스크',
          biz_no: info?.biz_no || info?.biz_reg_no || '',
          ceo_name: info?.ceo_name || info?.owner_name || '',
          tel: info?.tel || '',
          address: info?.address || '',
        },
        items: [
          {
            name: receiptContext.productName || passInfo.prod_nm || '일일 볼배급권',
            qty: 1,
            unit_price: totalAmt,
            amount: totalAmt,
            discount_amt: 0,
            is_tax_free: isTaxFree,
          },
        ],
        tax_summary: {
          supply_amt: supply,
          tax_amt: vat,
          tax_free_amt: taxFreeAmt,
          total_amt: totalAmt,
          discount_amt: 0,
          pay_amt: totalAmt,
        },
        card_info:
          totalAmt > 0
            ? {
                issuer_name: receiptContext.cardIssuer || '신용카드',
                card_no_masked: receiptContext.cardNoMasked || '신용카드',
                approval_no: safeApprNo,
                installment_months: receiptContext.installmentMonths ?? 0,
                terminal_id: receiptContext.terminalId || settings.terminalId || api.getTerminalId(),
              }
            : undefined,
        footer_message: `${quotaSummary}\n※ ${locationPhrase}에서 얼굴 인증 후 볼 수령\n임시번호: ${passInfo.member_no} (소진 시 안면 자동 파기)`,
      });
      if (!mountedRef.current) return;

      if (res?.success) {
        setReceiptPrinted(true);
        setPrintStatus('영수증 출력 완료');
        setHasPrintError(false);
        setCountdown((prev) => Math.max(prev, 6));
      } else {
        const msg = res?.message || '';
        setHasPrintError(true);
        setPrintStatus(
          msg.includes('용지')
            ? '프린터 용지 부족'
            : msg.includes('커버')
              ? '프린터 커버 열림'
              : '프린터 미연결'
        );
        setCountdown(20);
      }
    } catch {
      if (!mountedRef.current) return;
      setHasPrintError(true);
      setPrintStatus('프린터 미연결');
      setCountdown(20);
    } finally {
      isPrinterBusyRef.current = false;
      isPrintingRef.current = false;
      if (mountedRef.current) {
        setIsPrinting(false);
      }
    }
  }, [getStoreInfoOnce, isUnlimitedQuota, locationPhrase, passInfo.member_name, passInfo.member_no, passInfo.prod_nm, receiptContext, safeTotalQuota, settings.deviceName, settings.terminalId]);

  const handleReplayVoice = useCallback(() => {
    // Why([M-05]): 카운트다운 임박 시 [다시 듣기] 클릭해도 6.6초 아나운서 음성이 모달 종료로 절단되지 않도록 최소 9초 보장
    setCountdown((prev) => Math.max(prev, 9));
    cancelSpeechRef.current?.();
    cancelSpeechRef.current = playDispenserVoiceGuide({
      storeCd: passInfo.store_cd || api.getStoreCd(),
      kind: voiceKind,
      locationLabel: locationPhrase,
      apiUrl: settings.apiUrl,
      fallbackText: speechText,
      fetcher: (k, spd, sig) => api.fetchDispenserVoiceGuideWav(k, spd, sig),
    });
  }, [locationPhrase, passInfo.store_cd, settings.apiUrl, speechText, voiceKind]);

  useEffect(() => {
    if (!voiceGuideEnabled) return;
    cancelSpeechRef.current = playDispenserVoiceGuide({
      storeCd: passInfo.store_cd || api.getStoreCd(),
      kind: voiceKind,
      locationLabel: locationPhrase,
      apiUrl: settings.apiUrl,
      fallbackText: speechText,
      fetcher: (k, spd, sig) => api.fetchDispenserVoiceGuideWav(k, spd, sig),
    });
    return () => {
      cancelSpeechRef.current?.();
      cancelSpeechRef.current = null;
    };
  }, [locationPhrase, passInfo.store_cd, settings.apiUrl, speechText, voiceGuideEnabled, voiceKind]);

  const shouldAutoPrintSlip =
    autoPrintReceipt &&
    (dispenserSlipPrintMode === 'ALL' || (dispenserSlipPrintMode === 'DAILY_ONLY' && isDaily));
  const shouldAutoPrintReceipt = Boolean(
    receiptContext && autoPrintReceipt && receiptPrintMode === 'AUTO'
  );

  // Why([M-04]): 입실 확인표와 카드 영수증 자동 출력이 동시에 활성화된 경우 단일 비동기 시퀀스로 직렬화해
  // WebSerial port.open() 경합 및 출력물 누락을 원천 차단한다 (ReceiptPrinter.tsx 순차 출력 표준).
  useEffect(() => {
    const needSlip = shouldAutoPrintSlip && !hasAutoPrintedSlipRef.current;
    const needReceipt = shouldAutoPrintReceipt && !hasAutoPrintedRef.current;
    if (!needSlip && !needReceipt) return;
    if (needSlip) hasAutoPrintedSlipRef.current = true;
    if (needReceipt) hasAutoPrintedRef.current = true;

    void (async () => {
      if (needSlip) {
        await handlePrintSlip();
      }
      if (needReceipt && mountedRef.current) {
        await handlePrintReceipt();
      }
    })();
  }, [handlePrintReceipt, handlePrintSlip, shouldAutoPrintReceipt, shouldAutoPrintSlip]);

  useEffect(() => {
    // 영수증·확인표 출력 중에는 카운트다운을 일시정지하여 출력 도중 모달 강제 종료를 방지한다.
    if (isPrinting) return;
    if (isPrintingSlip) return;
    const timer = window.setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isPrinting, isPrintingSlip]);

  useEffect(() => {
    if (!isPrinting && !isPrintingSlip && countdown <= 0) {
      triggerDoneOnce();
    }
  }, [countdown, isPrinting, isPrintingSlip, triggerDoneOnce]);

  const quotaAriaLabel = isUnlimitedQuota
    ? '오늘 무제한 이용 가능'
    : `오늘 남은 횟수: ${remainingQuota} / ${safeTotalQuota}회`;

  const rawMemberName = (passInfo.member_name || '').trim();
  const isGenericDailyGuest =
    isDaily && (!rawMemberName || /^(일일방문객|비회원|일일타석 고객|일일 고객|방문 고객)(\s*\([^)]*\))?$/i.test(rawMemberName));
  const greetingHeadline = isGenericDailyGuest
    ? '일일 고객님, 준비되었습니다'
    : `${maskDisplayName(rawMemberName, '회원')} 님, 준비되었습니다`;

  const showReceiptAction = Boolean(receiptContext && autoPrintReceipt && receiptPrintMode !== 'OFF');
  const showManualMemberSlipButton = Boolean(
    !isDaily && !showReceiptAction && autoPrintReceipt && dispenserSlipPrintMode === 'DAILY_ONLY'
  );

  const guideSteps = [
    {
      num: 'STEP 01',
      title: '바구니 올리기',
      desc: '배출구 아래 배치',
      Icon: ShoppingBasket,
    },
    {
      num: 'STEP 02',
      title: '얼굴 인증',
      desc: '화면 [인증] 터치',
      Icon: ScanFace,
    },
    {
      num: 'STEP 03',
      title: '볼 수령 · 자유 타석',
      desc: '자동 배출 후 연습',
      Icon: Flag,
    },
  ] as const;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        background: 'rgba(15, 23, 42, 0.54)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 24px 90px 24px',
        boxSizing: 'border-box',
        zIndex: 9060,
      }}
    >
      <div
        data-testid="dispenser-complete-modal-card"
        style={{
          width: '920px',
          maxWidth: 'calc(var(--kiosk-vw, 100vw) - 48px)',
          overflow: 'hidden',
          borderRadius: '36px',
          border: '1px solid rgba(15, 23, 42, 0.08)',
          backgroundColor: '#ffffff',
          backgroundImage:
            'radial-gradient(ellipse 85% 42% at 50% 0%, rgba(16, 185, 129, 0.09) 0%, rgba(255, 255, 255, 0) 70%)',
          boxShadow: '0 32px 90px rgba(15, 23, 42, 0.28), 0 4px 18px rgba(15, 23, 42, 0.06)',
          animation: 'fadeUp 0.24s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {/* 1. 순백 에디토리얼 헤더 (에메랄드 원포인트 + 우상단 다시 듣기) */}
        <div style={{ padding: '38px 44px 26px 44px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                borderRadius: '999px',
                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                padding: '8px 18px',
                fontSize: '18px',
                fontWeight: 800,
                color: 'var(--kiosk-primary, #143B2E)',
                letterSpacing: '-0.3px',
              }}
            >
              <CheckCircle2 size={20} style={{ color: 'var(--kiosk-primary, #143B2E)', flexShrink: 0 }} />
              {reused
                ? '당일 배급권 확인 완료'
                : isDaily
                  ? '일일권 결제 · 입실 배정 완료'
                  : '입실 배정 완료'}
            </span>

            {voiceGuideEnabled && (
              <button
                type="button"
                data-testid="dispenser-replay-voice-btn"
                onClick={handleReplayVoice}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  borderRadius: '999px',
                  border: '1.5px solid var(--kiosk-border, #DDD8CA)',
                  background: '#ffffff',
                  padding: '10px 18px',
                  fontSize: '17px',
                  fontWeight: 800,
                  color: 'var(--kiosk-ink-mid, #2E3A35)',
                  cursor: 'pointer',
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 2px 6px rgba(15, 23, 42, 0.05)',
                }}
              >
                <Volume2 size={19} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                다시 듣기
              </button>
            )}
          </div>

          <h2
            style={{
              margin: '18px 0 0 0',
              fontSize: '44px',
              fontWeight: 900,
              color: 'var(--kiosk-ink, #0F241D)',
              letterSpacing: '-1.3px',
              lineHeight: 1.18,
              wordBreak: 'keep-all',
            }}
          >
            {greetingHeadline}
          </h2>
        </div>

        {/* 2. 프리미엄 2분할 배정 티켓 요약 바 */}
        <div style={{ padding: '0 44px' }}>
          <div
            aria-label={quotaAriaLabel}
            style={{
              display: 'grid',
              gridTemplateColumns: '1.2fr 1px 0.8fr',
              alignItems: 'center',
              borderRadius: '24px',
              background: 'var(--kiosk-canvas, #F5F3EC)',
              border: '1.5px solid var(--kiosk-border, #DDD8CA)',
            }}
          >
            <div style={{ padding: '22px 28px', minWidth: 0 }}>
              <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', letterSpacing: '-0.2px' }}>
                이용 상품
              </div>
              <div
                style={{
                  marginTop: '4px',
                  fontSize: '28px',
                  fontWeight: 900,
                  color: 'var(--kiosk-ink, #0F241D)',
                  letterSpacing: '-0.7px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {passInfo.prod_nm || '골프 볼 배급권'}
              </div>
              {receiptContext && (
                <div style={{ marginTop: '6px', fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                  {receiptContext.amount.toLocaleString()}원 결제 · 승인 {receiptContext.apprNo || '-'}
                </div>
              )}
            </div>

            <div style={{ width: '1px', height: '64px', background: 'var(--kiosk-border, #DDD8CA)' }} />

            <div style={{ padding: '22px 28px', textAlign: 'right' }}>
              <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', letterSpacing: '-0.2px' }}>
                오늘 남은 횟수
              </div>
              {isUnlimitedQuota ? (
                <div
                  style={{
                    marginTop: '4px',
                    fontSize: '32px',
                    fontWeight: 950,
                    color: 'var(--kiosk-primary, #143B2E)',
                    letterSpacing: '-0.8px',
                  }}
                >
                  무제한
                </div>
              ) : (
                <div
                  style={{
                    marginTop: '2px',
                    display: 'inline-flex',
                    alignItems: 'baseline',
                    gap: '6px',
                  }}
                >
                  <span
                    style={{
                      fontSize: '42px',
                      fontWeight: 950,
                      color: 'var(--kiosk-primary, #143B2E)',
                      letterSpacing: '-1.2px',
                      lineHeight: 1.05,
                    }}
                  >
                    {remainingQuota}
                  </span>
                  <span style={{ fontSize: '22px', fontWeight: 800, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                    / {safeTotalQuota}회
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 3. 다크 라운지 위치 배너 + 3단 가로 아이콘 스텝 카드 (반복 문구 제거 · 1초 스캔) */}
        <div style={{ padding: '22px 44px 0 44px' }}>
          <div
            style={{
              overflow: 'hidden',
              borderRadius: '24px',
              border: '1.5px solid var(--kiosk-border, #DDD8CA)',
              background: '#ffffff',
            }}
          >
            <div
              style={{
                background: 'linear-gradient(135deg, var(--kiosk-ink, #0F241D) 0%, #1e293b 100%)',
                padding: '20px 26px',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
              }}
            >
              <div
                style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '12px',
                  background: 'rgba(16, 185, 129, 0.18)',
                  border: '1px solid rgba(52, 211, 153, 0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <MapPin size={22} style={{ color: '#34d399' }} />
              </div>
              <h3
                style={{
                  margin: 0,
                  fontSize: '26px',
                  fontWeight: 900,
                  color: '#ffffff',
                  letterSpacing: '-0.6px',
                  lineHeight: 1.25,
                  wordBreak: 'keep-all',
                }}
              >
                {appendKoreanParticleRo(locationPhrase)} 이동해 주세요
              </h3>
            </div>

            <div
              style={{
                padding: '24px 20px',
                display: 'grid',
                gridTemplateColumns: '1fr auto 1fr auto 1fr',
                alignItems: 'center',
                gap: '8px',
                background: '#ffffff',
              }}
            >
              {guideSteps.map((step, idx) => {
                const StepIcon = step.Icon;
                return (
                  <React.Fragment key={step.num}>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        textAlign: 'center',
                        padding: '8px 6px',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '12px',
                          fontWeight: 900,
                          color: 'var(--kiosk-primary, #143B2E)',
                          letterSpacing: '0.08em',
                        }}
                      >
                        {step.num}
                      </span>
                      <div
                        style={{
                          marginTop: '10px',
                          width: '52px',
                          height: '52px',
                          borderRadius: '16px',
                          background: 'var(--kiosk-mint-wash, #F0F7F3)',
                          border: '1px solid #dcfce7',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: 'var(--kiosk-primary, #143B2E)',
                        }}
                      >
                        <StepIcon size={26} strokeWidth={2.2} />
                      </div>
                      <div
                        style={{
                          marginTop: '12px',
                          fontSize: '21px',
                          fontWeight: 900,
                          color: 'var(--kiosk-ink, #0F241D)',
                          letterSpacing: '-0.5px',
                          wordBreak: 'keep-all',
                        }}
                      >
                        {step.title}
                      </div>
                      <div
                        style={{
                          marginTop: '4px',
                          fontSize: '15px',
                          fontWeight: 600,
                          color: 'var(--kiosk-ink-sub, #5A6862)',
                          letterSpacing: '-0.2px',
                          wordBreak: 'keep-all',
                        }}
                      >
                        {step.desc}
                      </div>
                    </div>
                    {idx < guideSteps.length - 1 && (
                      <ChevronRight size={22} style={{ color: 'var(--kiosk-border-strong, #CCC6B6)', flexShrink: 0 }} />
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4. 하단 정제된 2색 액션 바 (확인표/영수증 상태 바 + 보조 버튼 + 다크 슬레이트 메인 CTA) */}
        <div style={{ padding: '24px 44px 36px 44px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {slipPrintStatus && (
            <div
              data-testid="dispenser-slip-print-status"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                borderRadius: '14px',
                padding: '10px 16px',
                fontSize: '15.5px',
                fontWeight: 800,
                background: hasSlipPrintError ? '#fef2f2' : 'var(--kiosk-sage-bg, #E3F2EA)',
                border: hasSlipPrintError ? '1px solid #fecaca' : '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                color: hasSlipPrintError ? '#b91c1c' : 'var(--kiosk-primary, #143B2E)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                <Printer size={17} />
                <span>{slipPrintStatus}</span>
              </span>
              {hasSlipPrintError && !showManualMemberSlipButton && (
                <button
                  type="button"
                  data-testid="dispenser-retry-slip-btn"
                  disabled={isPrintingSlip}
                  onClick={() => void handlePrintSlip()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    borderRadius: '10px',
                    border: '1px solid #fca5a5',
                    background: '#ffffff',
                    color: '#b91c1c',
                    padding: '6px 12px',
                    fontSize: '14px',
                    fontWeight: 800,
                    cursor: isPrintingSlip ? 'wait' : 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <RefreshCw size={14} />
                  <span>재출력</span>
                </button>
              )}
            </div>
          )}

          {showReceiptAction && printStatus && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                borderRadius: '14px',
                padding: '10px 16px',
                fontSize: '16px',
                fontWeight: 800,
                background: hasPrintError ? '#fef2f2' : 'var(--kiosk-sage-bg, #E3F2EA)',
                border: hasPrintError ? '1px solid #fecaca' : '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                color: hasPrintError ? '#b91c1c' : 'var(--kiosk-primary, #143B2E)',
              }}
            >
              <Printer size={18} />
              <span>{printStatus}</span>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'stretch', gap: '14px' }}>
            {showManualMemberSlipButton && (
              <button
                type="button"
                data-testid="dispenser-print-slip-btn"
                disabled={isPrintingSlip || isPrinting || slipPrinted}
                onClick={() => void handlePrintSlip()}
                style={{
                  flex: '0 0 280px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                  borderRadius: '20px',
                  border: slipPrinted
                    ? '1.5px solid var(--kiosk-sage-border-soft, #9CCAB3)'
                    : hasSlipPrintError
                      ? '1.5px solid #fca5a5'
                      : '1.5px solid var(--kiosk-border-strong, #CCC6B6)',
                  background: slipPrinted ? 'var(--kiosk-sage-bg, #E3F2EA)' : hasSlipPrintError ? '#fef2f2' : 'var(--kiosk-canvas, #F5F3EC)',
                  padding: '22px 24px',
                  fontSize: '21px',
                  fontWeight: 900,
                  color: slipPrinted ? 'var(--kiosk-primary, #143B2E)' : hasSlipPrintError ? '#b91c1c' : '#1e293b',
                  cursor: isPrintingSlip ? 'wait' : slipPrinted ? 'default' : 'pointer',
                  letterSpacing: '-0.4px',
                  whiteSpace: 'nowrap',
                }}
              >
                {slipPrinted ? <Check size={21} /> : <Printer size={21} />}
                <span>
                  {isPrintingSlip ? '출력 중...' : slipPrinted ? '확인표 출력 완료' : '입실 확인표 출력'}
                </span>
              </button>
            )}

            {showReceiptAction && (() => {
              const isAskPending = receiptPrintMode === 'ASK' && !receiptPrinted && !hasPrintError;
              const isPrintedDone = receiptPrintMode === 'ASK' && receiptPrinted;
              return (
                <button
                  type="button"
                  data-testid="dispenser-print-receipt-btn"
                  className={isAskPending && !isPrinting ? 'kiosk-receipt-ask-pulse-btn' : undefined}
                  disabled={isPrinting || isPrintingSlip || isPrintedDone}
                  onClick={() => void handlePrintReceipt()}
                  style={{
                    flex: '0 0 310px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '10px',
                    borderRadius: '20px',
                    border: isPrintedDone
                      ? '1.5px solid var(--kiosk-sage-border-soft, #9CCAB3)'
                      : hasPrintError
                        ? '1.5px solid #fca5a5'
                        : isAskPending
                          ? '2px solid #0055b3'
                          : '1.5px solid #BDD4E0',
                    background: isPrintedDone
                      ? 'var(--kiosk-sage-bg, #E3F2EA)'
                      : hasPrintError
                        ? '#fef2f2'
                        : isAskPending
                          ? 'linear-gradient(180deg, #0a84ff 0%, var(--kiosk-primary, #143B2E) 52%, #0055b3 100%)'
                          : '#F0F5F7',
                    padding: '22px 26px',
                    fontSize: '23px',
                    fontWeight: 900,
                    color: isPrintedDone
                      ? 'var(--kiosk-primary, #143B2E)'
                      : hasPrintError
                        ? '#b91c1c'
                        : isAskPending
                          ? '#ffffff'
                          : 'var(--kiosk-receipt-blue, #1D4E6B)',
                    cursor: isPrinting ? 'wait' : isPrintedDone ? 'default' : 'pointer',
                    letterSpacing: '-0.4px',
                  }}
                >
                  {isPrintedDone ? (
                    <Check size={23} />
                  ) : receiptPrintMode === 'ASK' ? (
                    <Printer size={23} />
                  ) : (
                    <RefreshCw size={21} />
                  )}
                  {isPrinting ? '출력 중...' : isPrintedDone ? '영수증 출력 완료' : '영수증 출력'}
                </button>
              );
            })()}

            <button
              type="button"
              onClick={triggerDoneOnce}
              style={{
                flex: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '12px',
                borderRadius: '20px',
                border: 'none',
                background: 'var(--kiosk-ink, #0F241D)',
                padding: '22px 32px',
                fontSize: '24px',
                fontWeight: 900,
                color: '#ffffff',
                cursor: 'pointer',
                letterSpacing: '-0.5px',
                boxShadow: '0 12px 28px rgba(15, 23, 42, 0.22)',
              }}
            >
              <span>처음으로 돌아가기</span>
              <span
                style={{
                  borderRadius: '999px',
                  background: 'rgba(255, 255, 255, 0.14)',
                  padding: '4px 12px',
                  fontSize: '18px',
                  fontWeight: 800,
                  color: 'var(--kiosk-border, #DDD8CA)',
                }}
              >
                {countdown}초
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default DispenserCompleteModal;
