import React, { useState, useEffect, useRef } from 'react';
import { QrCode, CheckCircle2, AlertCircle, Calendar, Clock, ArrowRight, RefreshCw, Printer } from 'lucide-react';
import { api } from '../services/api';
import { TimeMaster } from '../utils/timeMaster';
import { KioskTimeRangeDisplay } from './common/KioskTimeDisplay';
import { recordKioskBlackBox } from '../utils/kioskBlackBox';
import { maskDisplayName } from '../utils/masking';

interface CheckinReservationItem {
  res_id: string;
  resource_no: string;
  resource_type?: string;
  res_date: string;
  start_time: string;
  end_time: string;
  duration_min: number;
  status_cd: string;
  payment_status?: string;
  member_no?: string;
  guest_nm?: string;
}

export const ACTIVE_IN_USE_CHECKIN_STATUSES = ['PREPARE', 'USE', 'RUN', 'IN_USE', 'OCCUPIED'] as const;

/**
 * 체크인 조회 응답에서 실제 체크인 대기 사전 예약과 이미 이용 중인 타석 세션을 분리한다.
 * Why: 백엔드 API는 TeeboxMap(타석 이동) 및 멱등 재시도 호환을 위해 PREPARE/USE 행을 유지하나,
 *      체크인 화면에서는 현장 배정 후 이용 중인 타석이 "배정표 재출력" 카드로 떠 혼란·감열지 오출력을 유발하므로 UI 계층에서 분리한다.
 */
export function partitionCheckinReservations<T extends { status_cd?: string | null }>(
  items: ReadonlyArray<T>
): { actionableReservations: T[]; activeSessions: T[] } {
  const actionableReservations: T[] = [];
  const activeSessions: T[] = [];
  for (const res of items) {
    const statusUpper = String(res.status_cd || '').trim().toUpperCase();
    if ((ACTIVE_IN_USE_CHECKIN_STATUSES as ReadonlyArray<string>).includes(statusUpper)) {
      activeSessions.push(res);
    } else {
      actionableReservations.push(res);
    }
  }
  return { actionableReservations, activeSessions };
}

export function shouldCommitCheckinAsyncResult(
  reqSeq: number,
  currentSeq: number,
  mounted: boolean
): boolean {
  return mounted && reqSeq === currentSeq;
}

interface CheckinSelectProps {
  memberNo: string;
  memberName?: string;
  authChannel?: string | null;
  lang?: 'KO' | 'EN';
  onCheckinSuccess: (
    bayNo: number | string,
    resId: string,
    durationMin?: number,
    startTime?: string,
    endTime?: string,
    message?: string,
    checkinMode?: string,
    hardwareSuccess?: boolean
  ) => void;
  onCancel: () => void;
  onReauthenticate?: () => void;
  onSubmittingChange?: (submitting: boolean) => void;
}

export const CheckinSelect: React.FC<CheckinSelectProps> = ({
  memberNo,
  memberName,
  authChannel,
  lang = 'KO',
  onCheckinSuccess,
  onCancel,
  onReauthenticate,
  onSubmittingChange,
}) => {
  const [reservations, setReservations] = useState<CheckinReservationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [processingResId, setProcessingResId] = useState<string | null>(null);
  // [BUG-C09] 동기식 터치 잠금 (React 비동기 setState 이전 연타 방어)
  const verifyingRef = useRef<string | null>(null);
  const loadSeqRef = useRef<number>(0);
  const memberEpochRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const onSubmittingChangeRef = useRef(onSubmittingChange);
  onSubmittingChangeRef.current = onSubmittingChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      memberEpochRef.current += 1;
      onSubmittingChangeRef.current?.(false);
    };
  }, []);

  const loadReservations = async () => {
    const reqSeq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg('');
    try {
      const items = await api.getMemberCheckinReservations(memberNo, authChannel);
      if (!shouldCommitCheckinAsyncResult(reqSeq, loadSeqRef.current, mountedRef.current)) return;
      setReservations(items);
      recordKioskBlackBox('CHECKIN', 'CHECKIN_START', {
        memberNo,
        memberName: memberName || undefined,
        reservationsCount: items.length,
      });
    } catch (err) {
      if (!shouldCommitCheckinAsyncResult(reqSeq, loadSeqRef.current, mountedRef.current)) return;
      console.error('Failed to load checkin reservations:', err);
      setErrorMsg(lang === 'KO' ? '예약 내역을 불러오는데 실패했습니다.' : 'Failed to load reservations.');
    } finally {
      if (shouldCommitCheckinAsyncResult(reqSeq, loadSeqRef.current, mountedRef.current)) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    memberEpochRef.current += 1;
    verifyingRef.current = null;
    setProcessingResId(null);
    onSubmittingChangeRef.current?.(false);
    loadReservations();
  }, [memberNo, authChannel]);

  const formatResTime = (t?: string) => {
    if (!t) return '';
    const clean = t.trim();
    if (/^\d{4}$/.test(clean)) {
      return `${clean.slice(0, 2)}:${clean.slice(2, 4)}`;
    }
    return clean;
  };

  const formatResourceTitle = (res: CheckinReservationItem) => {
    const rType = (res.resource_type || 'BAY').toUpperCase();
    const rawNo = String(res.resource_no || '1').trim();
    const parsedNo = parseInt(rawNo.replace(/[^0-9]/g, ''), 10);
    if (rType === 'PAR3') {
      return lang === 'KO' ? `파3 ${rawNo}` : `Par-3 ${rawNo}`;
    }
    if (rType === 'SCREEN' || rType === 'ROOM') {
      return lang === 'KO' ? `스크린룸 ${rawNo}` : `Room ${rawNo}`;
    }
    if (rType === 'LESSON') {
      return lang === 'KO' ? `레슨 ${ !isNaN(parsedNo) ? `${parsedNo}번 타석` : rawNo }` : `Lesson ${rawNo}`;
    }
    return lang === 'KO'
      ? `${!isNaN(parsedNo) ? parsedNo : rawNo}번 타석`
      : `Bay ${!isNaN(parsedNo) ? parsedNo : rawNo}`;
  };

  const handleVerifyCheckin = async (resId: string) => {
    // [BUG-C09] 동기 잠금으로 더블 클릭/연타 완벽 차단
    if (verifyingRef.current) return;
    // Why: loadSeqRef(새로고침)가 아닌 memberEpochRef(회원 전환/언마운트)와 바인딩해야
    //      체크인 진행 중 목록 새로고침이 발생해도 verifyingRef 잠금이 영구 고착되지 않는다.
    const verifyEpoch = memberEpochRef.current;
    verifyingRef.current = resId;
    setProcessingResId(resId);
    onSubmittingChangeRef.current?.(true);
    setErrorMsg('');
    const targetRes = reservations.find((r) => r.res_id === resId);
    recordKioskBlackBox('CHECKIN', 'CHECKIN_CONFIRM', {
      memberNo,
      resId,
      resourceNo: targetRes?.resource_no,
      resourceType: targetRes?.resource_type || 'BAY',
      startTime: targetRes?.start_time,
    });
    let didSucceed = false;
    try {
      const res = await api.verifyKioskCheckin(memberNo, resId, authChannel);
      if (!shouldCommitCheckinAsyncResult(verifyEpoch, memberEpochRef.current, mountedRef.current)) return;
      if (res.success) {
        // Why(SF-M04): resourceType이 'BAY'가 아닌 파3/룸(PAR3-1 등) 예약 번호에서 숫자를 강제 추출하면 31번 타석으로 오표시되므로 BAY일 때만 숫자 파싱한다.
        const resourceType = String(targetRes?.resource_type || 'BAY').toUpperCase();
        const rawNo = String(targetRes?.resource_no || '1').trim();
        const numericNo = resourceType === 'BAY' ? parseInt(rawNo.replace(/[^0-9]/g, ''), 10) : NaN;
        const resolvedBayNo = res.bay_no || (!isNaN(numericNo) ? numericNo : rawNo) || 1;
        onCheckinSuccess(
          resolvedBayNo,
          resId,
          res.duration_min ?? targetRes?.duration_min,
          formatResTime(res.start_time ?? targetRes?.start_time) || (res.start_time ?? targetRes?.start_time),
          formatResTime(res.end_time ?? targetRes?.end_time) || (res.end_time ?? targetRes?.end_time),
          res.message,
          res.checkin_mode,
          res.hardware_success
        );
        didSucceed = true;
      } else {
        // [BUG-C03] 백엔드 거부(점검 중 409, 미결제 400 등) 시 CHK 상태라도 에러를 삼키지 않고 즉시 표시
        const chkErrMsg = res.message || (lang === 'KO' ? '체크인 승인 처리 중 오류가 발생했습니다.' : 'Checkin failed.');
        setErrorMsg(chkErrMsg);
        api.writeKioskLog('CHECKIN_ERROR', `예약 체크인 거부 (${resId}): ${chkErrMsg}`, memberNo).catch((logErr) => {
          console.warn('[CheckinSelect] Reject log write failed:', logErr);
        });
      }
    } catch (err) {
      if (!shouldCommitCheckinAsyncResult(verifyEpoch, memberEpochRef.current, mountedRef.current)) return;
      console.error('Checkin verify error:', err);
      const netErrMsg = lang === 'KO' ? '체크인 처리 중 서버 통신 에러가 발생했습니다.' : 'Server connection error.';
      setErrorMsg(netErrMsg);
      api.writeKioskLog('CHECKIN_ERROR', `예약 체크인 통신 오류 (${resId}): ${String(err)}`, memberNo).catch((logErr) => {
        console.warn('[CheckinSelect] Network error log write failed:', logErr);
      });
    } finally {
      onSubmittingChangeRef.current?.(false);
      if (!didSucceed && shouldCommitCheckinAsyncResult(verifyEpoch, memberEpochRef.current, mountedRef.current)) {
        verifyingRef.current = null;
        setProcessingResId(null);
      }
    }
  };

  const nowHhMm = TimeMaster.formatKstDateTime(TimeMaster.getSyncedDate()).slice(11, 16);
  const { actionableReservations, activeSessions } = partitionCheckinReservations(reservations);

  const renderActiveSessionInfoBanner = (compact = false) => {
    if (activeSessions.length === 0) return null;
    return (
      <div
        data-testid="checkin-active-session-info"
        style={{
          width: '100%',
          maxWidth: compact ? '100%' : '680px',
          background: 'var(--kiosk-sage-bg, #ECFDF5)',
          border: '2px solid var(--kiosk-sage-border-soft, #A7F3D0)',
          borderRadius: compact ? '18px' : '22px',
          padding: compact ? '14px 20px' : '20px 26px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: compact ? 'flex-start' : 'center',
          gap: compact ? '6px' : '10px',
          marginBottom: compact ? '18px' : 0,
          boxSizing: 'border-box',
        }}
      >
        {activeSessions.map((session) => {
          const endLabel = session.end_time ? formatResTime(session.end_time) : '';
          return (
            <div
              key={session.res_id}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: compact ? 'flex-start' : 'center',
                gap: '10px',
                fontSize: compact ? '19px' : '23px',
                fontWeight: 900,
                color: 'var(--kiosk-primary, #004B3E)',
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: '-0.4px',
                flexWrap: 'wrap',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: '10px',
                  height: '10px',
                  borderRadius: '50%',
                  background: 'var(--kiosk-vacant, #10B981)',
                  flexShrink: 0,
                }}
              />
              <span>
                {lang === 'KO'
                  ? `현재 ${formatResourceTitle(session)} 이용 중${endLabel ? ` · ~${endLabel} 종료` : ''}`
                  : `Currently using ${formatResourceTitle(session)}${endLabel ? ` · until ~${endLabel}` : ''}`}
              </span>
            </div>
          );
        })}
        <span
          style={{
            fontSize: compact ? '15px' : '16px',
            fontWeight: 600,
            color: 'var(--kiosk-ink-sub, #64748B)',
            wordBreak: 'keep-all',
          }}
        >
          {lang === 'KO'
            ? '배정표 재출력이 필요하시면 카운터 직원에게 문의해 주세요.'
            : 'Please ask the front desk if you need a reprinted ticket.'}
        </span>
      </div>
    );
  };

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '32px 24px 110px 24px',
        boxSizing: 'border-box',
        position: 'relative',
        fontFamily: '"Pretendard", -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '940px',
          background: '#FFFFFF',
          borderRadius: '36px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 28px 70px rgba(15, 36, 29, 0.16), 0 4px 16px rgba(15, 36, 29, 0.05)',
          padding: '44px 48px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: '28px',
          maxHeight: 'calc(var(--kiosk-vh, 100vh) - 160px)'
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div
              style={{
                width: '56px',
                height: '56px',
                borderRadius: '50%',
                background: 'var(--kiosk-primary, #143B2E)',
                color: 'var(--kiosk-surface-soft, #FAF8F2)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 6px 16px rgba(15, 36, 29, 0.20)',
                flexShrink: 0
              }}
            >
              <QrCode size={28} />
            </div>
            <div>
              <h2 style={{ fontSize: '30px', fontWeight: 900, margin: 0, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.6px' }}>
                {lang === 'KO' ? '사전 예약 타석 체크인' : 'Reservation Check-in'}
              </h2>
              <p style={{ fontSize: '16px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 600, marginTop: '4px', margin: 0 }}>
                {memberName ? `${maskDisplayName(memberName)} 님의 당일 예약 목록입니다.` : '당일 예약 내역을 확인하고 체크인을 진행해 주세요.'}
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0 }}>
            {onReauthenticate && (
              <button
                type="button"
                data-testid="checkin-reauthenticate-btn"
                disabled={Boolean(processingResId)}
                onClick={() => {
                  if (verifyingRef.current) return;
                  onReauthenticate();
                }}
                style={{
                  height: '48px',
                  padding: '0 20px',
                  borderRadius: '999px',
                  background: '#FFFFFF',
                  border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                  color: 'var(--kiosk-ink, #0F241D)',
                  cursor: processingResId ? 'not-allowed' : 'pointer',
                  opacity: processingResId ? 0.55 : 1,
                  fontSize: '15px',
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                }}
              >
                {lang === 'KO' ? '다른 회원으로 변경' : 'Switch Member'}
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              aria-disabled={loading || Boolean(processingResId)}
              onClick={() => {
                if (verifyingRef.current) return;
                void loadReservations();
              }}
              style={{
                height: '48px',
                padding: '0 22px',
                borderRadius: '999px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                color: 'var(--kiosk-primary, #143B2E)',
                cursor: loading || Boolean(processingResId) ? 'not-allowed' : 'pointer',
                opacity: loading || Boolean(processingResId) ? 0.6 : 1,
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '15px',
                fontWeight: 800,
                flexShrink: 0
              }}
            >
              <RefreshCw size={16} className={loading ? 'spin' : ''} />
              {lang === 'KO' ? '새로고침' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Main Content */}
        <div style={{ flex: 1, overflowY: 'auto', paddingRight: '4px' }}>
          {errorMsg && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '18px',
                padding: '16px 20px',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                marginBottom: '20px'
              }}
            >
              <AlertCircle size={24} color="#dc2626" />
              <span style={{ fontSize: '16px', color: '#b91c1c', fontWeight: 800 }}>{errorMsg}</span>
            </div>
          )}

          {loading ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                minHeight: '300px',
                gap: '16px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                borderRadius: '28px',
                border: '1px solid var(--kiosk-border, #DDD8CA)'
              }}
            >
              <RefreshCw size={42} color="var(--kiosk-primary, #143B2E)" style={{ animation: 'spin 1s linear infinite' }} />
              <span style={{ fontSize: '18px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>
                {lang === 'KO' ? '예약 내역을 조회 중입니다...' : 'Loading reservations...'}
              </span>
            </div>
          ) : actionableReservations.length === 0 ? (
            <div
              data-testid="checkin-empty-state"
              style={{
                minHeight: '420px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                background: 'var(--kiosk-canvas, #F3F6F5)',
                borderRadius: '28px',
                border: '1px solid var(--kiosk-border, #DCE5E2)',
                padding: '56px 40px',
                gap: '20px',
                textAlign: 'center',
                boxSizing: 'border-box',
              }}
            >
              <div
                style={{
                  width: '92px',
                  height: '92px',
                  borderRadius: '50%',
                  background: '#FFFFFF',
                  border: '1px solid var(--kiosk-border, #DCE5E2)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: '0 8px 20px rgba(0, 56, 46, 0.06)',
                }}
              >
                <Calendar size={44} strokeWidth={2.2} color="var(--kiosk-primary, #004B3E)" />
              </div>
              <h3
                data-testid="checkin-empty-headline"
                style={{
                  fontSize: '40px',
                  fontWeight: 900,
                  margin: 0,
                  color: 'var(--kiosk-ink, #0F241D)',
                  letterSpacing: '-1.1px',
                  lineHeight: 1.24,
                  wordBreak: 'keep-all',
                }}
              >
                {lang === 'KO' ? '체크인할 사전 예약 내역이 없습니다.' : 'No pre-booked reservations to check in.'}
              </h3>
              <p
                style={{
                  fontSize: '22px',
                  color: 'var(--kiosk-ink-body, #4D5A54)',
                  fontWeight: 600,
                  margin: 0,
                  lineHeight: 1.45,
                  wordBreak: 'keep-all',
                }}
              >
                {activeSessions.length > 0
                  ? (lang === 'KO'
                      ? '현재 이용 중인 타석이 확인되었습니다. 추가 현장 배정은 [타석 배정] 메뉴를 이용해 주세요.'
                      : 'An active bay session was found. Use [Practice Bay] for additional assignments.')
                  : (lang === 'KO'
                      ? '현장 타석을 이용하시려면 [타석 배정] 메뉴에서 즉시 배정을 진행해 주세요.'
                      : 'Please use [Practice Bay] menu to allocate an available bay immediately.')}
              </p>
              {renderActiveSessionInfoBanner(false)}
              <button
                type="button"
                onClick={onCancel}
                style={{
                  height: '74px',
                  minWidth: '320px',
                  padding: '0 44px',
                  marginTop: '6px',
                  borderRadius: '999px',
                  background: 'var(--kiosk-primary, #004B3E)',
                  color: '#FFFFFF',
                  fontSize: '22px',
                  fontWeight: 900,
                  border: 'none',
                  cursor: 'pointer',
                  boxShadow: '0 10px 24px rgba(0, 56, 46, 0.24)',
                  letterSpacing: '-0.4px',
                }}
              >
                {lang === 'KO' ? '메인 화면으로 돌아가기' : 'Return to Main'}
              </button>
            </div>
          ) : (
            <>
            {renderActiveSessionInfoBanner(true)}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))', gap: '20px' }}>
              {actionableReservations.map((res) => {
                const isProcessing = processingResId === res.res_id;
                const startFormatted = formatResTime(res.start_time) || '00:00';
                const isFutureTime = startFormatted > nowHhMm;

                // [BUG-C06 & SF-M04] 대소문자 무관 정규화로 4단계 상태 명확 구분
                const statusUpper = String(res.status_cd || '').toUpperCase().trim();
                const isActiveSession = ['PREPARE', 'USE', 'RUN', 'IN_USE'].includes(statusUpper);
                const isPreCheckedInWait = statusUpper === 'CHK' && isFutureTime;
                const isReadyToEnter = statusUpper === 'CHK' && !isFutureTime;
                const isTicketPrintState = isActiveSession || isPreCheckedInWait;

                const badgeLabel = isActiveSession
                  ? (lang === 'KO' ? '✓ 입실/이용 중' : '✓ In Use')
                  : isPreCheckedInWait
                    ? (lang === 'KO' ? '✓ 사전 체크인 완료' : '✓ Pre-Checked In')
                    : isReadyToEnter
                      ? (lang === 'KO' ? '● 입실 시작 가능' : '● Ready to Start')
                      : (lang === 'KO' ? '● 체크인 대기' : '● Waiting Check-in');

                const buttonLabel = isActiveSession
                  ? (lang === 'KO' ? '배정표 재출력' : 'Re-print Ticket')
                  : isPreCheckedInWait
                    ? (lang === 'KO' ? '사전체크인 확인표 출력' : 'Print Pre-Checkin Slip')
                    : isReadyToEnter
                      ? (lang === 'KO' ? '체크인 및 타석 입실 시작' : 'Start Session Now')
                      : isFutureTime
                        ? (lang === 'KO' ? '사전 체크인 접수' : 'Pre Check-in')
                        : (lang === 'KO' ? '체크인 및 입실 시작' : 'Complete Check-in');

                const endFormatted = formatResTime(res.end_time) || '종료';
                const isActionTactile = !isTicketPrintState && !isProcessing;

                return (
                  <div
                    key={res.res_id}
                    style={{
                      background: isReadyToEnter ? 'linear-gradient(180deg, var(--kiosk-mint-wash, #F0F7F3) 0%, var(--kiosk-surface-soft, #FAF8F2) 100%)' : 'var(--kiosk-canvas, #F5F3EC)',
                      borderRadius: '26px',
                      border: isReadyToEnter ? '2px solid var(--kiosk-sage-border, #8FC4AA)' : isTicketPrintState ? '2px solid var(--kiosk-border-strong, #CCC6B6)' : '2px solid var(--kiosk-border, #DDD8CA)',
                      padding: '26px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '18px',
                      boxShadow: isReadyToEnter ? '0 10px 26px rgba(20, 59, 46, 0.10)' : '0 8px 24px rgba(15, 36, 29, 0.04)'
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', gap: '12px' }}>
                        <span
                          style={{
                            fontSize: '30px',
                            fontWeight: 900,
                            color: 'var(--kiosk-ink, #0F241D)',
                            letterSpacing: '-0.7px'
                          }}
                        >
                          {formatResourceTitle(res)}
                        </span>
                        <span
                          style={{
                            fontSize: '13px',
                            fontWeight: 800,
                            color: isTicketPrintState ? 'var(--kiosk-primary, #143B2E)' : isReadyToEnter ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-amber-ink, #9A5412)',
                            background: isTicketPrintState
                              ? 'var(--kiosk-sage-bg, #E3F2EA)'
                              : isReadyToEnter
                                ? 'var(--kiosk-sage-bg, #E3F2EA)'
                                : 'var(--kiosk-amber-bg, #FAF0E4)',
                            border: isTicketPrintState
                              ? '1px solid var(--kiosk-sage-border, #8FC4AA)'
                              : isReadyToEnter
                                ? '1px solid var(--kiosk-primary, #143B2E)'
                                : '1px solid var(--kiosk-accent-border, #DEC08F)',
                            padding: '5px 12px',
                            borderRadius: '999px',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                          }}
                        >
                          {badgeLabel}
                        </span>
                      </div>

                      <div
                        style={{
                          background: '#FFFFFF',
                          borderRadius: '20px',
                          border: isReadyToEnter
                            ? '2px solid var(--kiosk-sage-border-soft, #9CCAB3)'
                            : isTicketPrintState
                              ? '2px solid #C5E0D2'
                              : '1px solid var(--kiosk-border, #DDD8CA)',
                          padding: '18px 20px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                          boxShadow: '0 4px 12px rgba(15, 36, 29, 0.03)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                            <Clock size={15} color="var(--kiosk-primary, #143B2E)" />
                            {lang === 'KO' ? '예약 이용 시간' : 'Reserved Time'}
                          </span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '13px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', fontVariantNumeric: 'tabular-nums' }}>
                            <Calendar size={14} color="#8A6B38" />
                            {res.res_date}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'nowrap' }}>
                          <KioskTimeRangeDisplay
                            start={startFormatted}
                            end={endFormatted}
                            lang={lang}
                            digitFontSize={24}
                            crossPeriodDigitFontSize={19}
                            badgeFontSize={12.5}
                            color={isReadyToEnter ? 'var(--kiosk-primary, #143B2E)' : isTicketPrintState ? 'var(--kiosk-vacant, #1A7A55)' : 'var(--kiosk-ink, #0F241D)'}
                          />
                          <span
                            style={{
                              fontSize: '14px',
                              fontWeight: 800,
                              color: 'var(--kiosk-ink, #0F241D)',
                              background: 'var(--kiosk-canvas, #F5F3EC)',
                              border: '1px solid var(--kiosk-border, #DDD8CA)',
                              padding: '4px 11px',
                              borderRadius: '999px',
                              fontVariantNumeric: 'tabular-nums',
                              whiteSpace: 'nowrap',
                              flexShrink: 0,
                            }}
                          >
                            {res.duration_min}분
                          </span>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => handleVerifyCheckin(res.res_id)}
                        disabled={isProcessing}
                        className={
                          isActionTactile
                            ? `decision-tactile-btn kiosk-action-tactile-btn ${isReadyToEnter ? 'decision-btn-emerald' : 'decision-btn-blue'}`
                            : undefined
                        }
                        style={
                          isActionTactile
                            ? {
                                width: '100%',
                                minWidth: 0,
                                height: '72px',
                                padding: '0 24px',
                                fontSize: '20px',
                              }
                            : {
                                width: '100%',
                                height: '66px',
                                borderRadius: '999px',
                                background: isProcessing ? 'var(--kiosk-recessed, #E7E3D9)' : '#FFFFFF',
                                color: isProcessing ? '#78847E' : 'var(--kiosk-ink, #0F241D)',
                                fontSize: '18px',
                                fontWeight: 800,
                                border: isProcessing ? 'none' : '2px solid var(--kiosk-border-strong, #CCC6B6)',
                                cursor: isProcessing ? 'wait' : 'pointer',
                                display: 'flex',
                                justifyContent: 'center',
                                alignItems: 'center',
                                gap: '10px',
                                boxShadow: isProcessing
                                  ? 'none'
                                  : 'inset 0 -3px 0 rgba(15, 36, 29, 0.06), 0 4px 12px rgba(15, 36, 29, 0.05)',
                              }
                        }
                      >
                        {isProcessing ? (
                          <>
                            <RefreshCw size={20} style={{ animation: 'spin 1s linear infinite' }} />
                            {lang === 'KO' ? '체크인 승인 중...' : 'Processing...'}
                          </>
                        ) : isTicketPrintState ? (
                          <>
                            <Printer size={20} color="var(--kiosk-primary, #143B2E)" />
                            {buttonLabel}
                          </>
                        ) : (
                          <>
                            <CheckCircle2 size={22} style={{ position: 'relative', zIndex: 2 }} />
                            <span style={{ position: 'relative', zIndex: 2 }}>{buttonLabel}</span>
                            <ArrowRight size={22} strokeWidth={2.6} className="decision-btn-arrow" style={{ position: 'relative', zIndex: 2 }} />
                          </>
                        )}
                      </button>
                      {isPreCheckedInWait && (
                        <span style={{ fontSize: '13px', color: '#047857', fontWeight: 700, textAlign: 'center' }}>
                          * {lang === 'KO'
                            ? `예약시간(${TimeMaster.formatDisplayTime(startFormatted, 'KO', startFormatted)}) 정각에 타석이 자동 가동됩니다.`
                            : `Bay starts automatically at ${TimeMaster.formatDisplayTime(startFormatted, 'EN', startFormatted)}.`}
                        </span>
                      )}
                      {isActiveSession && (
                        <span style={{ fontSize: '13px', color: '#86868b', fontWeight: 600, textAlign: 'center' }}>
                          * {lang === 'KO' ? '현재 이용 중인 타석의 배정표를 재출력합니다.' : 'Re-print ticket for active bay.'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

