import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Gift, RefreshCw, UserCheck } from 'lucide-react';
import {
  api,
  type KioskSelfServiceApplyResult,
  type KioskSelfServiceEligibility,
} from '../services/api';
import { maskDisplayName } from '../utils/masking';
import { resolveSelfServiceAudienceBadge } from '../utils/selfServiceWindow';

interface SelfServiceExtendFlowProps {
  memberNo: string;
  memberName?: string;
  lang?: 'KO' | 'EN';
  onDone: () => void;
  onRefreshBays?: () => Promise<unknown> | void;
  onSubmittingChange?: (submitting: boolean) => void;
  onReauthenticate?: () => void;
}

function addMinutesToHhmm(hhmm: string | null | undefined, addMin: number): string {
  if (!hhmm || !hhmm.includes(':')) return '-';
  const [hStr, mStr] = hhmm.split(':');
  const hh = Number(hStr);
  const mm = Number(mStr);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return '-';
  const shifted = new Date(Date.UTC(2000, 0, 1, hh, mm + addMin));
  return `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}`;
}

export const SelfServiceExtendFlow: React.FC<SelfServiceExtendFlowProps> = ({
  memberNo,
  memberName,
  lang = 'KO',
  onDone,
  onRefreshBays,
  onSubmittingChange,
  onReauthenticate,
}) => {
  const [loading, setLoading] = useState(true);
  const [eligibility, setEligibility] = useState<KioskSelfServiceEligibility | null>(null);
  const [selectedMin, setSelectedMin] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<KioskSelfServiceApplyResult | null>(null);
  const [countdown, setCountdown] = useState(8);

  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const eligibilityReqSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      eligibilityReqSeqRef.current += 1;
      onSubmittingChange?.(false);
    };
  }, [onSubmittingChange]);

  const fetchEligibility = useCallback(
    async (preserveError = false) => {
      // Why(W1-07): 빠른 새로고침 연타 또는 다른 회원 변경(onReauthenticate) 중 지연 도착한
      // 이전 자격 조회 응답이 최신 회원 상태를 역전 덮어쓰지 않도록 시퀀스 토큰으로 격리한다.
      const reqSeq = ++eligibilityReqSeqRef.current;
      setLoading(true);
      if (!preserveError) {
        setSubmitError(null);
      }
      try {
        const data = await api.getSelfServiceEligibility(memberNo);
        if (!mountedRef.current || eligibilityReqSeqRef.current !== reqSeq) return;
        setEligibility(data);
        if (data.eligible && data.selectable_minutes.length > 0) {
          setSelectedMin(data.selectable_minutes[data.selectable_minutes.length - 1]);
        } else {
          setSelectedMin(null);
        }
      } catch (err) {
        console.warn('[SelfServiceExtendFlow] getSelfServiceEligibility failed:', err);
        if (!mountedRef.current || eligibilityReqSeqRef.current !== reqSeq) return;
        setEligibility(null);
        setSelectedMin(null);
        setSubmitError('서비스 시간 연장 자격을 확인하는 중 오류가 발생했습니다. 다시 시도해 주세요.');
      } finally {
        if (mountedRef.current && eligibilityReqSeqRef.current === reqSeq) {
          setLoading(false);
        }
      }
    },
    [memberNo]
  );

  useEffect(() => {
    void fetchEligibility(false);
  }, [fetchEligibility]);

  useEffect(() => {
    if (!result?.success) return;
    setCountdown(8);
    const timer = window.setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [result]);

  useEffect(() => {
    if (result?.success && countdown === 0) {
      onDone();
    }
  }, [result?.success, countdown, onDone]);

  const previewNewEnd = useMemo(() => {
    if (!eligibility?.current_end_hhmm || !selectedMin) return '-';
    return addMinutesToHhmm(eligibility.current_end_hhmm, selectedMin);
  }, [eligibility?.current_end_hhmm, selectedMin]);

  const handleApply = async () => {
    if (submittingRef.current || !eligibility?.eligible || !eligibility.bay_no || !selectedMin) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    onSubmittingChange?.(true);
    setSubmitError(null);
    try {
      const res = await api.applySelfServiceExtension({
        memberNo,
        bayNo: eligibility.bay_no,
        extendMin: selectedMin,
      });
      if (!mountedRef.current) return;
      if (res.success) {
        setResult(res);
        void onRefreshBays?.();
      } else {
        setSubmitError(res.message || '서비스 시간 연장에 실패했습니다.');
        void fetchEligibility(true);
      }
    } catch (err) {
      console.warn('[SelfServiceExtendFlow] applySelfServiceExtension failed:', err);
      if (mountedRef.current) {
        setSubmitError('네트워크 오류로 서비스 시간 연장에 실패했습니다. 다시 시도해 주세요.');
      }
    } finally {
      submittingRef.current = false;
      onSubmittingChange?.(false);
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const maskedName = maskDisplayName(memberName || eligibility?.member_name || '회원');
  const audienceBadgeText = useMemo(
    () =>
      resolveSelfServiceAudienceBadge(
        eligibility?.allowed_ticket_types,
        eligibility?.target_ticket_label,
        lang
      ).targetAudienceBadgeText,
    [eligibility?.allowed_ticket_types, eligibility?.target_ticket_label, lang]
  );

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 940,
        margin: '0 auto',
        flex: 1,
        minHeight: 0,
        padding: '24px 24px 40px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 24,
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: 32,
          padding: '36px 36px 32px',
          border: '1.5px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 16px 40px rgba(15, 36, 29, 0.10)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: 20,
                background: '#F3ECE0',
                border: '1px solid var(--kiosk-accent-border, #DEC08F)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#8A6B38',
              }}
            >
              <Gift size={34} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 32, fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.02em' }}>
                  {lang === 'KO' ? '무료 서비스 시간 연장' : 'Complimentary Time Extension'}
                </div>
                {audienceBadgeText && (
                  <span
                    data-testid="self-service-flow-audience-badge"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 14px',
                      borderRadius: 999,
                      background: 'var(--kiosk-recessed, #EAE6DA)',
                      border: '1px solid #94a3b8',
                      color: 'var(--kiosk-ink, #0F241D)',
                      fontSize: 15,
                      fontWeight: 800,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <UserCheck size={15} strokeWidth={2.6} aria-hidden="true" />
                    <span>{audienceBadgeText}</span>
                  </span>
                )}
              </div>
              <div style={{ fontSize: 18, color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: 4, fontWeight: 600 }}>
                {lang === 'KO'
                  ? `${maskedName} 회원님의 현재 이용 타석을 확인했습니다.`
                  : `Checking active teebox for ${maskedName}.`}
              </div>
            </div>
          </div>
          {!result && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              {onReauthenticate && (
                <button
                  type="button"
                  data-testid="self-service-reauthenticate-btn"
                  onClick={onReauthenticate}
                  disabled={submitting}
                  style={{
                    height: 52,
                    padding: '0 20px',
                    borderRadius: 999,
                    border: '1.5px solid var(--kiosk-border-strong, #CCC6B6)',
                    background: '#ffffff',
                    color: 'var(--kiosk-ink-mid, #2E3A35)',
                    fontSize: 16,
                    fontWeight: 800,
                    whiteSpace: 'nowrap',
                    cursor: submitting ? 'not-allowed' : 'pointer',
                    opacity: submitting ? 0.55 : 1,
                  }}
                >
                  {lang === 'KO' ? '다른 회원으로 변경' : 'Switch Member'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void fetchEligibility(false)}
                disabled={loading || submitting}
                style={{
                  height: 52,
                  padding: '0 20px',
                  borderRadius: 999,
                  border: '1.5px solid var(--kiosk-border-strong, #CCC6B6)',
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  color: 'var(--kiosk-ink-mid, #2E3A35)',
                  fontSize: 17,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: loading ? 'not-allowed' : 'pointer',
                }}
              >
                <RefreshCw size={18} />
                {lang === 'KO' ? '새로고침' : 'Refresh'}
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div style={{ padding: '72px 0', textAlign: 'center', color: 'var(--kiosk-ink-body, #4D5A54)', fontSize: 22, fontWeight: 700 }}>
            {lang === 'KO' ? '이용 중인 타석과 서비스 시간 한도를 확인하고 있습니다...' : 'Checking eligibility...'}
          </div>
        ) : result?.success ? (
          <div style={{ textAlign: 'center', padding: '24px 12px' }}>
            <div
              style={{
                width: 88,
                height: 88,
                borderRadius: 999,
                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                color: 'var(--kiosk-primary, #143B2E)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: 20,
              }}
            >
              <CheckCircle2 size={54} />
            </div>
            <div style={{ fontSize: 34, fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
              {result.bay_no}번 타석 +{result.extended_minutes}분 연장 완료!
            </div>
            <div style={{ fontSize: 22, color: 'var(--kiosk-ink-body, #4D5A54)', marginTop: 12, fontWeight: 700 }}>
              변경 종료 시각:{' '}
              <span style={{ color: 'var(--kiosk-primary, #143B2E)', fontSize: 28, fontWeight: 900 }}>
                {result.new_end_hhmm || previewNewEnd}
              </span>
            </div>
            {result.daily_limit_min > 0 && (
              <div style={{ fontSize: 17, color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: 10 }}>
                오늘 누적 서비스 이용: {result.daily_used_min}분 / {result.daily_limit_min}분
              </div>
            )}
            {!result.hardware_success && (
              <div
                style={{
                  marginTop: 20,
                  padding: '14px 20px',
                  borderRadius: 16,
                  background: 'var(--kiosk-amber-soft, #FAF3E8)',
                  border: '1px solid #D9B477',
                  color: '#824610',
                  fontSize: 17,
                  fontWeight: 700,
                }}
              >
                연장 처리는 완료되었으며, 타석 기기 시간 동기화가 잠시 지연되어 자동 재전송 중입니다.
              </div>
            )}
            <button
              type="button"
              onClick={onDone}
              style={{
                marginTop: 32,
                width: '100%',
                height: 76,
                borderRadius: 999,
                border: 'none',
                background: 'linear-gradient(135deg, var(--kiosk-primary-hi, #1B4B3B) 0%, var(--kiosk-primary, #143B2E) 100%)',
                color: '#ffffff',
                fontSize: 24,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              확인 ({countdown}초 후 처음으로)
            </button>
          </div>
        ) : !eligibility?.eligible ? (
          <div style={{ textAlign: 'center', padding: '36px 16px' }}>
            {submitError && (
              <div
                style={{
                  marginBottom: 18,
                  padding: '14px 18px',
                  borderRadius: 14,
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#b91c1c',
                  fontSize: 17,
                  fontWeight: 700,
                }}
              >
                {submitError}
              </div>
            )}
            <div
              style={{
                width: 80,
                height: 80,
                borderRadius: 999,
                background: '#FEF2F2',
                color: '#B91C1C',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: 18,
              }}
            >
              <AlertCircle size={46} />
            </div>
            <div style={{ fontSize: 28, fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
              {lang === 'KO' ? '현재 서비스 시간을 추가할 수 없습니다' : 'Service Extension Unavailable'}
            </div>
            <div
              data-testid="self-service-ineligible-message"
              style={{
                marginTop: 14,
                fontSize: 21,
                fontWeight: 700,
                color: '#991B1B',
                lineHeight: 1.5,
              }}
            >
              {eligibility?.reason_message || '현재 조건에 맞는 무료 서비스 시간 연장 대상이 아닙니다.'}
            </div>
            {eligibility?.bay_no && (
              <div style={{ marginTop: 16, fontSize: 18, color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 600 }}>
                이용 타석: {eligibility.bay_no}번 · 종료 예정 {eligibility.current_end_hhmm || '-'} (잔여{' '}
                {eligibility.remaining_minutes}분)
              </div>
            )}
            {eligibility &&
              eligibility.reason_code !== 'DISABLED' &&
              eligibility.reason_code !== 'CHANNEL_DISABLED' &&
              (eligibility.today_window_summary || eligibility.operating_schedule_summary) && (
                <div
                  data-testid="self-service-operating-schedule-box"
                  style={{
                    marginTop: 20,
                    padding: '16px 20px',
                    borderRadius: 16,
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '1.5px solid var(--kiosk-border-strong, #CCC6B6)',
                    color: 'var(--kiosk-ink-mid, #2E3A35)',
                    textAlign: 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 16,
                      fontWeight: 800,
                      color: 'var(--kiosk-ink, #0F241D)',
                    }}
                  >
                    <Clock size={18} strokeWidth={2.5} aria-hidden="true" />
                    <span>{lang === 'KO' ? '매장 셀프 서비스 운영시간 안내' : 'Self-Service Operating Hours'}</span>
                  </div>
                  {eligibility.today_window_summary && (
                    <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                      {eligibility.today_window_summary}
                    </div>
                  )}
                  {eligibility.operating_schedule_summary && (
                    <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--kiosk-ink-body, #4D5A54)' }}>
                      {lang === 'KO' ? '전체 운영: ' : 'Schedule: '}
                      {eligibility.operating_schedule_summary}
                    </div>
                  )}
                </div>
              )}
            <button
              type="button"
              onClick={onDone}
              style={{
                marginTop: 36,
                width: '100%',
                height: 74,
                borderRadius: 999,
                border: 'none',
                background: 'linear-gradient(135deg, var(--kiosk-primary-hi, #1B4B3B) 0%, var(--kiosk-primary, #143B2E) 100%)',
                color: '#ffffff',
                fontSize: 23,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              {lang === 'KO' ? '처음 화면으로 돌아가기' : 'Return to Home'}
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            {/* 현재 타석 요약 박스 */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 16,
                background: 'var(--kiosk-canvas, #F5F3EC)',
                borderRadius: 22,
                padding: '22px 24px',
                border: '1.5px solid var(--kiosk-border, #DDD8CA)',
              }}
            >
              <div>
                <div style={{ fontSize: 15, color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>이용 타석</div>
                <div style={{ fontSize: 32, fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginTop: 4 }}>
                  {eligibility.bay_no}번
                </div>
              </div>
              <div>
                <div style={{ fontSize: 15, color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>현재 종료 시각</div>
                <div style={{ fontSize: 32, fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', marginTop: 4 }}>
                  {eligibility.current_end_hhmm || '-'}
                </div>
              </div>
              <div>
                <div style={{ fontSize: 15, color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>오늘 남은 서비스 한도</div>
                <div style={{ fontSize: 32, fontWeight: 900, color: '#8A6B38', marginTop: 4 }}>
                  {eligibility.daily_limit_min > 0
                    ? `${eligibility.daily_remaining_min}분`
                    : `최대 ${eligibility.max_extendable_min}분`}
                </div>
              </div>
            </div>

            {eligibility.cap_reason && (
              <div
                style={{
                  padding: '14px 20px',
                  borderRadius: 16,
                  background: 'var(--kiosk-amber-bg, #FAF0E4)',
                  border: '1px solid var(--kiosk-accent-border, #DEC08F)',
                  color: 'var(--kiosk-amber-ink, #9A5412)',
                  fontSize: 17,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <Clock size={20} />
                <span>{eligibility.cap_reason}</span>
              </div>
            )}

            {/* 선택 시간 칩 */}
            <div>
              <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', marginBottom: 14 }}>
                추가할 무료 서비스 시간을 선택해 주세요
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, eligibility.selectable_minutes.length))}, 1fr)`,
                  gap: 14,
                }}
              >
                {eligibility.selectable_minutes.map((min) => {
                  const active = selectedMin === min;
                  return (
                    <button
                      key={min}
                      type="button"
                      data-testid={`self-service-option-${min}`}
                      disabled={submitting}
                      onClick={() => setSelectedMin(min)}
                      style={{
                        height: 92,
                        borderRadius: 22,
                        border: active ? '3px solid var(--kiosk-primary, #143B2E)' : '1.5px solid var(--kiosk-border, #DDD8CA)',
                        background: active ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#FFFFFF',
                        color: active ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink, #0F241D)',
                        fontSize: 30,
                        fontWeight: 900,
                        cursor: 'pointer',
                        boxShadow: active ? '0 8px 20px rgba(20, 59, 46, 0.16)' : 'none',
                      }}
                    >
                      +{min}분
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 연장 후 종료시각 미리보기 */}
            {selectedMin && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '20px 26px',
                  borderRadius: 20,
                  background: 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
                  color: 'var(--kiosk-surface-soft, #FAF8F2)',
                  border: '1px solid var(--kiosk-accent, #B38E52)',
                }}
              >
                <span style={{ fontSize: 19, fontWeight: 700, color: 'rgba(250, 248, 242, 0.78)' }}>
                  연장 후 예상 종료 시각
                </span>
                <span style={{ fontSize: 30, fontWeight: 900, letterSpacing: '0.02em' }}>
                  {eligibility.current_end_hhmm} →{' '}
                  <span style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }}>{previewNewEnd}</span>
                </span>
              </div>
            )}

            {submitError && (
              <div
                style={{
                  padding: '14px 18px',
                  borderRadius: 14,
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#b91c1c',
                  fontSize: 17,
                  fontWeight: 700,
                }}
              >
                {submitError}
              </div>
            )}

            <button
              type="button"
              data-testid="self-service-confirm-btn"
              disabled={submitting || !selectedMin}
              onClick={() => void handleApply()}
              style={{
                width: '100%',
                height: 82,
                borderRadius: 999,
                border: 'none',
                background: submitting || !selectedMin ? '#94a3b8' : 'linear-gradient(135deg, var(--kiosk-primary-hi, #1B4B3B) 0%, var(--kiosk-primary, #143B2E) 100%)',
                color: '#ffffff',
                fontSize: 26,
                fontWeight: 900,
                cursor: submitting || !selectedMin ? 'not-allowed' : 'pointer',
                boxShadow: '0 12px 28px rgba(20, 59, 46, 0.28)',
              }}
            >
              {submitting
                ? '서비스 시간 적용 중...'
                : selectedMin
                  ? `+${selectedMin}분 무료 서비스 시간 추가하기`
                  : '추가할 시간을 선택해 주세요'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
