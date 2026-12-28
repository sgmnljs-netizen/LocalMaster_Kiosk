import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BellRing, CheckCircle2, CreditCard, HelpCircle, MessageSquare, Wrench, X } from 'lucide-react';
import { api } from '../services/api';

export type KioskStaffCallReasonCode = 'BAY_ERROR' | 'PAYMENT' | 'GUIDE' | 'OTHER';

export interface KioskStaffCallLiveUpdate {
  call_request_id?: string;
  status?: string;
  message?: string;
  acked_by?: string;
}

interface KioskStaffCallFabProps {
  lang: 'KO' | 'EN';
  storeCode: string;
  deviceId: string;
  kioskLabel: string;
  visible: boolean;
  isBottomBarVisible: boolean;
  isMainDashboard?: boolean;
  cooldownSec: number;
  liveUpdate?: KioskStaffCallLiveUpdate | null;
}

export const STAFF_CALL_REASON_ITEMS: Array<{
  code: KioskStaffCallReasonCode;
  labelKo: string;
  labelEn: string;
  descKo: string;
  Icon: React.ElementType;
}> = [
  { code: 'BAY_ERROR', labelKo: '타석 오류', labelEn: 'Bay Error', descKo: '장비·센서·전원 문제', Icon: Wrench },
  { code: 'PAYMENT', labelKo: '결제 문의', labelEn: 'Payment', descKo: '카드·영수증·이용권', Icon: CreditCard },
  { code: 'GUIDE', labelKo: '이용 안내', labelEn: 'Guide', descKo: '예약·배정·처음 이용', Icon: HelpCircle },
  { code: 'OTHER', labelKo: '기타 문의', labelEn: 'Other', descKo: '직원 도움이 필요합니다', Icon: MessageSquare },
];

export function resolveStaffCallFabBottomPx(
  isBottomBarVisible: boolean,
  isMainDashboard: boolean = false,
  hasBottomActionDock: boolean = false,
  dockClearancePx?: number
): number {
  if (hasBottomActionDock) {
    const baseDockOffset = isBottomBarVisible ? 250 : 168;
    if (typeof dockClearancePx === 'number' && Number.isFinite(dockClearancePx) && dockClearancePx > baseDockOffset) {
      return Math.ceil(dockClearancePx);
    }
    return baseDockOffset;
  }
  if (isBottomBarVisible) return 122;
  if (isMainDashboard) return 168;
  return 28;
}

export function detectKioskStaffCallDomOverlays(
  doc: Document | null | undefined,
  zoomScale: number = 1
): {
  isKeyboardOpen: boolean;
  hasExternalModal: boolean;
  hasBottomActionDock: boolean;
  dockClearancePx: number;
} {
  if (!doc) {
    return {
      isKeyboardOpen: false,
      hasExternalModal: false,
      hasBottomActionDock: false,
      dockClearancePx: 0,
    };
  }
  const isKeyboardOpen = Boolean(
    doc.querySelector('[data-testid="virtual-keyboard"], .virtual-keyboard')
  );
  const hasExternalModal = Boolean(
    doc.querySelector(
      '[role="dialog"][aria-modal="true"]:not([data-testid="kiosk-staff-call-modal"]), [data-testid="decision-modal-live-clock"]'
    )
  );
  const dockEl = doc.querySelector('[data-testid="retail-cart-dock"]') as HTMLElement | null;
  const hasBottomActionDock = Boolean(dockEl);
  let dockClearancePx = 0;
  if (
    dockEl &&
    typeof dockEl.getBoundingClientRect === 'function' &&
    typeof window !== 'undefined' &&
    Number.isFinite(window.innerHeight) &&
    window.innerHeight > 0
  ) {
    const rect = dockEl.getBoundingClientRect();
    if (rect.height > 0 && Number.isFinite(rect.top)) {
      const safeZoom = Number.isFinite(zoomScale) && zoomScale > 0 ? zoomScale : 1;
      dockClearancePx = Math.max(0, Math.ceil((window.innerHeight - rect.top) / safeZoom) + 16);
    }
  }
  return { isKeyboardOpen, hasExternalModal, hasBottomActionDock, dockClearancePx };
}

export function resolveStaffCallFabDimensions(isMainDashboard: boolean): {
  sizePx: number;
  iconSizePx: number;
  fontSizePx: number;
  gapPx: number;
  rightPx: number;
} {
  if (isMainDashboard) {
    return { sizePx: 136, iconSizePx: 42, fontSizePx: 20, gapPx: 6, rightPx: 24 };
  }
  return { sizePx: 118, iconSizePx: 36, fontSizePx: 18, gapPx: 5, rightPx: 24 };
}

export function resolveStaffCallLiveConfirmedText(
  liveUpdate: KioskStaffCallLiveUpdate | null | undefined,
  activeCallId: string | null,
  lang: 'KO' | 'EN'
): string | null {
  if (!liveUpdate || !activeCallId) return null;
  const incomingId =
    typeof liveUpdate.call_request_id === 'string' ? liveUpdate.call_request_id.trim() : '';
  if (!incomingId || incomingId !== activeCallId) return null;
  const st = String(liveUpdate.status || '').toUpperCase();
  if (st === 'ACKED' || st === 'DTMF_CONFIRMED' || st === 'ANSWERED') {
    return lang === 'KO'
      ? '직원이 호출을 확인했습니다. 곧 도와드리겠습니다!'
      : 'Staff acknowledged your call and will assist you shortly!';
  }
  return null;
}

const SENSITIVE_KIOSK_STAFF_CALL_ERR_RE =
  /크레딧|포인트|잔액|과금|전화번호|휴대폰|\b0(?:70|1[016789]|2|[3-6]\d)-?(?:\d{3,4}|\*{2,4})-?\d{4}\b|\b070-\d|\b(?:credit|credits|point|points|balance|billing|charged|refund|phone|mobile|bearer|token)\b|<!doctype|<html/i;

export function shouldApplyStaffCallSubmitOutcome(
  mounted: boolean,
  currentEpoch: number,
  requestEpoch: number,
  currentStoreCode: string,
  requestStoreCode: string
): boolean {
  return (
    mounted &&
    currentEpoch === requestEpoch &&
    currentStoreCode.trim() === requestStoreCode.trim()
  );
}

export function sanitizeKioskStaffCallErrorText(err: unknown, lang: 'KO' | 'EN'): string {
  const msg =
    err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message.trim()
      : '';
  if (msg && !SENSITIVE_KIOSK_STAFF_CALL_ERR_RE.test(msg)) {
    return msg;
  }
  return lang === 'KO'
    ? '호출 전송이 지연되고 있습니다. 잠시 후 다시 시도하거나 카운터에 문의해 주세요.'
    : 'Unable to reach staff right now. Please visit the front desk.';
}

export const KioskStaffCallFab: React.FC<KioskStaffCallFabProps> = ({
  lang,
  storeCode,
  deviceId,
  kioskLabel,
  visible,
  isBottomBarVisible,
  isMainDashboard = false,
  cooldownSec,
  liveUpdate,
}) => {
  const [isMounted, setIsMounted] = useState(false);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [hasExternalModal, setHasExternalModal] = useState(false);
  const [hasBottomActionDock, setHasBottomActionDock] = useState(false);
  const [dockClearancePx, setDockClearancePx] = useState(0);
  const zoomScaleRef = useRef<number>(1);
  zoomScaleRef.current = zoomScale;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedReason, setSelectedReason] = useState<KioskStaffCallReasonCode>('BAY_ERROR');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const submitEpochRef = useRef(0);
  const storeCodeRef = useRef(storeCode);
  storeCodeRef.current = storeCode;
  const [activeCallId, setActiveCallId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [confirmedMsg, setConfirmedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submitEpochRef.current += 1;
    };
  }, []);

  // 매장 변경 시 이전 매장의 인플라이트 호출·상태·쿨다운 잔존 차단
  useEffect(() => {
    submitEpochRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
    setActiveCallId(null);
    setStatusMsg(null);
    setConfirmedMsg(null);
    setErrorMsg(null);
    setCooldownUntilMs(0);
    setIsModalOpen(false);
  }, [storeCode]);

  useEffect(() => {
    setIsMounted(true);
    const syncZoom = () => {
      if (typeof document === 'undefined') return;
      const container = document.querySelector('.kiosk-container') as HTMLElement | null;
      const inlineZoom = container?.style?.zoom ? parseFloat(container.style.zoom) : NaN;
      let saved = NaN;
      try {
        saved = parseFloat(localStorage.getItem('kiosk_zoom_scale') || '1');
      } catch {
        saved = NaN;
      }
      const nextZoom =
        Number.isFinite(inlineZoom) && inlineZoom > 0
          ? inlineZoom
          : Number.isFinite(saved) && saved > 0
            ? saved
            : 1;
      setZoomScale(nextZoom);
    };
    syncZoom();

    let styleObserver: MutationObserver | null = null;
    const container = typeof document !== 'undefined' ? document.querySelector('.kiosk-container') : null;
    if (container && typeof MutationObserver !== 'undefined') {
      styleObserver = new MutationObserver(syncZoom);
      styleObserver.observe(container, { attributes: true, attributeFilter: ['style'] });
    }
    window.addEventListener('storage', syncZoom);
    return () => {
      styleObserver?.disconnect();
      window.removeEventListener('storage', syncZoom);
    };
  }, []);

  // Why: INTRO·PAYMENT 등 FAB 비노출 구간에서는 document.body subtree MutationObserver를 분리해
  // 불필요한 DOM 순회 부하를 차단하고, 노출 구간에서만 1프레임 스로틀로 가상키보드·외부 모달·하단 도크를 감지한다.
  useEffect(() => {
    if (!visible || typeof document === 'undefined') {
      setIsKeyboardOpen(false);
      setHasExternalModal(false);
      setHasBottomActionDock(false);
      setDockClearancePx(0);
      return;
    }
    let rafId: number | null = null;
    const syncDomOverlays = () => {
      rafId = null;
      const detected = detectKioskStaffCallDomOverlays(document, zoomScaleRef.current);
      setIsKeyboardOpen(detected.isKeyboardOpen);
      setHasExternalModal(detected.hasExternalModal);
      setHasBottomActionDock(detected.hasBottomActionDock);
      setDockClearancePx(detected.dockClearancePx);
    };
    const scheduleSync = () => {
      if (rafId !== null) return;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(syncDomOverlays);
      } else {
        syncDomOverlays();
      }
    };
    syncDomOverlays();

    let bodyObserver: MutationObserver | null = null;
    if (document.body && typeof MutationObserver !== 'undefined') {
      bodyObserver = new MutationObserver(scheduleSync);
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('resize', scheduleSync);
    return () => {
      bodyObserver?.disconnect();
      window.removeEventListener('resize', scheduleSync);
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [visible, zoomScale]);

  useEffect(() => {
    if (!visible && isModalOpen) {
      setIsModalOpen(false);
      setErrorMsg(null);
    } else if ((hasExternalModal || isKeyboardOpen) && isModalOpen) {
      setIsModalOpen(false);
      setErrorMsg(null);
    }
  }, [visible, hasExternalModal, isKeyboardOpen, isModalOpen]);

  useEffect(() => {
    if (cooldownUntilMs <= Date.now()) return;
    const timer = window.setInterval(() => {
      const cur = Date.now();
      setNowMs(cur);
      if (cur >= cooldownUntilMs) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntilMs]);

  useEffect(() => {
    const confirmedText = resolveStaffCallLiveConfirmedText(liveUpdate, activeCallId, lang);
    if (confirmedText) {
      setConfirmedMsg(confirmedText);
      setStatusMsg(null);
      setErrorMsg(null);
    }
  }, [liveUpdate, activeCallId, lang]);

  const remainingCooldownSec = Math.max(0, Math.ceil((cooldownUntilMs - nowMs) / 1000));

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setErrorMsg(null);
  };

  const handleSubmit = async () => {
    if (submittingRef.current || submitting || remainingCooldownSec > 0) return;
    const reqEpoch = submitEpochRef.current;
    const reqStoreCode = storeCode;
    submittingRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await api.triggerStaffCall({
        store_cd: reqStoreCode,
        device_id: deviceId || 'DEFAULT',
        kiosk_label: kioskLabel || '키오스크',
        reason_code: selectedReason,
      });
      if (
        !shouldApplyStaffCallSubmitOutcome(
          mountedRef.current,
          submitEpochRef.current,
          reqEpoch,
          storeCodeRef.current,
          reqStoreCode
        )
      ) {
        return;
      }
      setActiveCallId(res.call_request_id);
      setConfirmedMsg(null);
      setStatusMsg(
        lang === 'KO'
          ? '담당 직원에게 호출을 전달했습니다. 잠시만 기다려 주세요.'
          : 'Staff has been notified. Please wait a moment.'
      );
      const fallbackCd = Number.isFinite(cooldownSec) && cooldownSec > 0 ? cooldownSec : 0;
      const rawCd = Number(res.cooldown_sec);
      const cd = Math.max(30, Number.isFinite(rawCd) && rawCd > 0 ? rawCd : fallbackCd);
      setCooldownUntilMs(Date.now() + cd * 1000);
      setNowMs(Date.now());
    } catch (err: unknown) {
      if (
        !shouldApplyStaffCallSubmitOutcome(
          mountedRef.current,
          submitEpochRef.current,
          reqEpoch,
          storeCodeRef.current,
          reqStoreCode
        )
      ) {
        return;
      }
      setErrorMsg(sanitizeKioskStaffCallErrorText(err, lang));
    } finally {
      if (submitEpochRef.current === reqEpoch) {
        submittingRef.current = false;
        if (mountedRef.current) {
          setSubmitting(false);
        }
      }
    }
  };

  if (!isMounted || typeof document === 'undefined') return null;

  const showFab = visible && !isKeyboardOpen && !hasExternalModal;
  const bottomOffsetPx = resolveStaffCallFabBottomPx(
    isBottomBarVisible,
    isMainDashboard,
    hasBottomActionDock,
    dockClearancePx
  );
  const dims = resolveStaffCallFabDimensions(isMainDashboard);

  const content = (
    <>
      {showFab && (
        <button
          type="button"
          data-testid="kiosk-staff-call-fab"
          aria-label={lang === 'KO' ? '직원 호출' : 'Call Staff'}
          onClick={() => {
            if (remainingCooldownSec <= 0) {
              setStatusMsg(null);
              setConfirmedMsg(null);
              setActiveCallId(null);
            }
            setErrorMsg(null);
            setIsModalOpen(true);
          }}
          style={{
            position: 'fixed',
            right: `${dims.rightPx}px`,
            bottom: `${bottomOffsetPx}px`,
            width: `${dims.sizePx}px`,
            height: `${dims.sizePx}px`,
            borderRadius: '999px',
            zoom: zoomScale,
            zIndex: 99985,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: `${dims.gapPx}px`,
            background: 'linear-gradient(155deg, #F97316 0%, #EA580C 52%, #C2410C 100%)',
            border: '3px solid #FFFFFF',
            color: '#FFFFFF',
            boxShadow: '0 12px 28px rgba(194, 65, 12, 0.42), 0 0 0 2px rgba(234, 88, 12, 0.35)',
            cursor: 'pointer',
            userSelect: 'none',
            WebkitTapHighlightColor: 'transparent',
            transition: 'bottom 0.18s ease',
          }}
        >
          <BellRing size={dims.iconSizePx} strokeWidth={2.5} style={{ color: '#FFFFFF' }} />
          <span style={{ fontSize: `${dims.fontSizePx}px`, fontWeight: 900, letterSpacing: '-0.3px', lineHeight: 1 }}>
            {lang === 'KO' ? '직원호출' : 'Staff'}
          </span>
        </button>
      )}

      {isModalOpen && (
        <div
          data-testid="kiosk-staff-call-modal"
          role="dialog"
          aria-modal="true"
          aria-label={lang === 'KO' ? '직원 호출 사유 선택' : 'Call Staff'}
          onClick={handleCloseModal}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99996,
            zoom: zoomScale,
            background: 'rgba(10, 22, 18, 0.56)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '28px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '620px',
              background: '#FFFFFF',
              borderRadius: '34px',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              boxShadow: '0 28px 72px rgba(10, 26, 20, 0.34)',
              padding: '38px 34px 34px',
              color: 'var(--kiosk-ink, #0F241D)',
              position: 'relative',
            }}
          >
            <button
              type="button"
              onClick={handleCloseModal}
              aria-label={lang === 'KO' ? '닫기' : 'Close'}
              style={{
                position: 'absolute',
                top: '22px',
                right: '22px',
                width: '48px',
                height: '48px',
                borderRadius: '999px',
                border: '1px solid rgba(14, 36, 28, 0.12)',
                background: 'var(--kiosk-surface-tint, #F4F2EC)',
                color: 'var(--kiosk-ink, #0F241D)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={24} />
            </button>

            <div style={{ textAlign: 'center', marginBottom: '26px' }}>
              <div
                style={{
                  width: '68px',
                  height: '68px',
                  borderRadius: '999px',
                  background: 'var(--kiosk-sage-bg, #E3F2EA)',
                  border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                  color: 'var(--kiosk-primary, #143B2E)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 14px',
                }}
              >
                {confirmedMsg ? <CheckCircle2 size={34} /> : <BellRing size={32} />}
              </div>
              <h3 style={{ fontSize: '30px', fontWeight: 900, margin: '0 0 8px', letterSpacing: '-0.6px' }}>
                {lang === 'KO' ? '직원 호출' : 'Call Staff'}
              </h3>
              <p style={{ fontSize: '18px', fontWeight: 600, color: 'var(--kiosk-ink-body, #4D5A54)', margin: 0 }}>
                {confirmedMsg
                  ? confirmedMsg
                  : statusMsg
                    ? statusMsg
                    : lang === 'KO'
                      ? '도움이 필요한 사유를 선택하고 호출하기를 눌러 주세요.'
                      : 'Select a reason and tap Call Staff.'}
              </p>
            </div>

            {!confirmedMsg && !statusMsg && (
              <>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '14px',
                    marginBottom: '24px',
                  }}
                >
                  {STAFF_CALL_REASON_ITEMS.map(({ code, labelKo, labelEn, descKo, Icon }) => {
                    const active = selectedReason === code;
                    return (
                      <button
                        key={code}
                        type="button"
                        data-testid={`staff-call-reason-${code.toLowerCase()}`}
                        onClick={() => setSelectedReason(code)}
                        style={{
                          padding: '20px 18px',
                          borderRadius: '22px',
                          border: active
                            ? '2px solid var(--kiosk-primary, #143B2E)'
                            : '1px solid rgba(14, 36, 28, 0.14)',
                          background: active ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#FFFFFF',
                          color: 'var(--kiosk-ink, #0F241D)',
                          textAlign: 'left',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '14px',
                          cursor: 'pointer',
                        }}
                      >
                        <div
                          style={{
                            width: '48px',
                            height: '48px',
                            borderRadius: '14px',
                            background: active ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-surface-tint, #F4F2EC)',
                            color: active ? '#FAF8F2' : 'var(--kiosk-primary, #143B2E)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <Icon size={24} />
                        </div>
                        <div>
                          <div style={{ fontSize: '20px', fontWeight: 900, letterSpacing: '-0.3px' }}>
                            {lang === 'KO' ? labelKo : labelEn}
                          </div>
                          {lang === 'KO' && (
                            <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--kiosk-ink-sub-alt, #525E59)', marginTop: '2px' }}>
                              {descKo}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {errorMsg && (
                  <div
                    style={{
                      marginBottom: '16px',
                      padding: '12px 16px',
                      borderRadius: '14px',
                      background: '#FEF2F2',
                      border: '1px solid #FECACA',
                      color: '#991B1B',
                      fontSize: '15px',
                      fontWeight: 700,
                      textAlign: 'center',
                    }}
                  >
                    {errorMsg}
                  </div>
                )}

                <button
                  type="button"
                  data-testid="kiosk-staff-call-submit-btn"
                  disabled={submitting || remainingCooldownSec > 0}
                  onClick={() => void handleSubmit()}
                  style={{
                    width: '100%',
                    height: '72px',
                    borderRadius: '999px',
                    border: 'none',
                    background:
                      submitting || remainingCooldownSec > 0
                        ? '#94A3B8'
                        : 'linear-gradient(155deg, var(--kiosk-primary-hi, #1B4B3B) 0%, var(--kiosk-primary-lo, #102F25) 100%)',
                    color: '#FAF8F2',
                    fontSize: '22px',
                    fontWeight: 900,
                    letterSpacing: '-0.3px',
                    cursor: submitting || remainingCooldownSec > 0 ? 'not-allowed' : 'pointer',
                    boxShadow: '0 12px 26px rgba(15, 36, 29, 0.24)',
                  }}
                >
                  {submitting
                    ? lang === 'KO'
                      ? '호출 전송 중...'
                      : 'Sending...'
                    : remainingCooldownSec > 0
                      ? lang === 'KO'
                        ? `${remainingCooldownSec}초 후 다시 호출 가능`
                        : `Retry in ${remainingCooldownSec}s`
                      : lang === 'KO'
                        ? '직원 호출하기'
                        : 'Call Staff Now'}
                </button>
              </>
            )}

            {(confirmedMsg || statusMsg) && (
              <>
                {remainingCooldownSec > 0 && (
                  <div
                    data-testid="kiosk-staff-call-cooldown-caption"
                    style={{
                      marginBottom: '12px',
                      textAlign: 'center',
                      fontSize: '15px',
                      fontWeight: 700,
                      color: 'var(--kiosk-ink-sub-alt, #525E59)',
                    }}
                  >
                    {lang === 'KO'
                      ? `${remainingCooldownSec}초 후 재호출 가능`
                      : `You can call again in ${remainingCooldownSec}s`}
                  </div>
                )}
                <button
                  type="button"
                  data-testid="kiosk-staff-call-done-btn"
                  onClick={handleCloseModal}
                  style={{
                    width: '100%',
                    height: '66px',
                    borderRadius: '999px',
                    border: 'none',
                    background: 'var(--kiosk-primary, #143B2E)',
                    color: '#FAF8F2',
                    fontSize: '21px',
                    fontWeight: 900,
                    cursor: 'pointer',
                  }}
                >
                  {lang === 'KO' ? '확인' : 'OK'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );

  return createPortal(content, document.body);
};

export default KioskStaffCallFab;
