import React, { useState, useEffect } from 'react';
import { Clock } from 'lucide-react';
import { TimeMaster } from '../utils/timeMaster';
import { KioskTimeDisplay } from './common/KioskTimeDisplay';

const KO_WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;
const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface FormattedKioskClock {
  dateLabel: string;
  timeLabel: string;
  hours: string;
  minutes: string;
}

export interface FormattedKioskDisplayClock extends FormattedKioskClock {
  period: string;
  digits: string;
  displayTimeLabel: string;
}

/**
 * TimeMaster 서버 동기화 시각 기준 24시간제(HH:mm) 및 날짜/요일 포맷터 (내부 KST 계약 보존)
 */
export function formatKioskLiveClock(
  date: Date = TimeMaster.getSyncedDate(),
  lang: 'KO' | 'EN' = 'KO'
): FormattedKioskClock {
  const { month, day, weekday: weekdayIdx, hours, minutes } = TimeMaster.getKstParts(date);
  const weekday =
    lang === 'KO' ? KO_WEEKDAYS[weekdayIdx] : EN_WEEKDAYS[weekdayIdx];

  return {
    dateLabel: `${month}.${day} (${weekday})`,
    timeLabel: `${hours}:${minutes}`,
    hours,
    minutes,
  };
}

/**
 * 키오스크 고객 화면용 오전/오후/새벽 실시간 시계 포맷터 (KST 고정)
 */
export function formatKioskLiveClockDisplay(
  date: Date = TimeMaster.getSyncedDate(),
  lang: 'KO' | 'EN' = 'KO'
): FormattedKioskDisplayClock {
  const base = formatKioskLiveClock(date, lang);
  const parts = TimeMaster.parseDisplayTimeParts(date, lang);
  const period = parts?.period ?? '';
  const digits = parts?.digits ?? base.timeLabel;
  const displayTimeLabel = parts?.full ?? base.timeLabel;
  return {
    ...base,
    period,
    digits,
    displayTimeLabel,
  };
}

export interface KioskModalOverlayClockState {
  step: string;
  isPracticeBackdrop: boolean;
  isMainBackdropInert: boolean;
  feedbackCountdown: number | null;
  showCompanionModal: boolean;
  hasCompletedAllocation?: boolean;
}

/**
 * 전역 블러 모달 우상단 플로팅 시계(zIndex 10020) 노출 여부 판정 SSOT
 * - PAYMENT는 자체 우상단 헤더 compact 시계가 렌더링되므로 중복 마운트·타이머 이중 실행 차단
 * - AllocationCompleteModal(zIndex 99995)은 자체 백드롭 내부에서 시계를 직접 렌더링하므로 전역 시계 제외
 * - PracticeSelect 분기 모달은 decision-modal-live-clock을 자체 렌더링하므로 제외
 */
export function shouldShowKioskModalOverlayClock(state: KioskModalOverlayClockState): boolean {
  if (state.hasCompletedAllocation || state.step === 'PAYMENT') {
    return false;
  }
  return Boolean(
    (state.isPracticeBackdrop && state.step !== 'PRACTICE_SELECT' && state.feedbackCountdown === null) ||
      state.showCompanionModal ||
      (state.isMainBackdropInert && (state.step === 'MEMBER_AUTH' || state.step === 'MEMBER_REGISTER'))
  );
}

interface KioskLiveClockProps {
  lang?: 'KO' | 'EN';
  variant?: 'header' | 'dark' | 'compact';
  size?: 'md' | 'lg';
}

export const KioskLiveClock: React.FC<KioskLiveClockProps> = ({
  lang = 'KO',
  variant = 'header',
  size = 'md',
}) => {
  const [now, setNow] = useState<Date>(() => TimeMaster.getSyncedDate());

  useEffect(() => {
    const tick = () => setNow(TimeMaster.getSyncedDate());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const { dateLabel } = formatKioskLiveClockDisplay(now, lang);

  if (variant === 'dark') {
    const isLarge = size === 'lg';
    return (
      <div
        data-testid="kiosk-live-clock-dark"
        data-clock-size={size}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: isLarge ? '13px' : '10px',
          height: isLarge ? '64px' : undefined,
          padding: isLarge ? '0 28px' : '10px 22px',
          borderRadius: '999px',
          background: isLarge ? 'rgba(15, 36, 29, 0.92)' : 'rgba(10, 11, 13, 0.72)',
          backdropFilter: isLarge ? 'blur(18px)' : 'blur(16px)',
          WebkitBackdropFilter: isLarge ? 'blur(18px)' : 'blur(16px)',
          border: isLarge ? '1.5px solid rgba(223, 192, 134, 0.42)' : '1px solid rgba(201, 169, 110, 0.34)',
          boxShadow: isLarge ? '0 12px 30px rgba(10, 22, 18, 0.36)' : '0 8px 24px rgba(0, 0, 0, 0.35)',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          userSelect: 'none',
          boxSizing: 'border-box',
        }}
      >
        <Clock size={isLarge ? 23 : 19} color={isLarge ? 'var(--kiosk-accent-hi, #DFC086)' : 'var(--kiosk-accent-mid, #C9A96E)'} strokeWidth={isLarge ? 2.5 : 2.4} />
        <span
          style={{
            fontSize: isLarge ? '20px' : '16px',
            fontWeight: 700,
            color: isLarge ? 'rgba(255, 255, 255, 0.84)' : 'rgba(255, 255, 255, 0.78)',
            letterSpacing: '-0.2px',
          }}
        >
          {dateLabel}
        </span>
        <span
          style={{
            width: isLarge ? '1.5px' : '1px',
            height: isLarge ? '20px' : '15px',
            background: 'rgba(255, 255, 255, 0.24)',
          }}
        />
        <KioskTimeDisplay
          value={now}
          lang={lang}
          digitFontSize={isLarge ? 35 : 24}
          badgeFontSize={isLarge ? 17 : 13}
          color="#ffffff"
          darkSurface
          gap={isLarge ? 8 : 6}
        />
      </div>
    );
  }

  const isCompact = variant === 'compact';

  return (
    <div
      data-testid="kiosk-live-clock"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: isCompact ? '44px' : '50px',
        padding: isCompact ? '0 16px' : '0 18px',
        gap: '9px',
        borderRadius: '999px',
        background: '#F6F4EE',
        border: '1.5px solid rgba(14, 36, 28, 0.10)',
        boxSizing: 'border-box',
        boxShadow: '0 2px 8px rgba(14, 36, 28, 0.04)',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        userSelect: 'none',
        flexShrink: 0,
      }}
    >
      <Clock size={isCompact ? 17 : 18} color="var(--kiosk-primary, #143B2E)" strokeWidth={2.4} />
      <span
        style={{
          fontSize: isCompact ? '15px' : '16px',
          fontWeight: 800,
          color: 'var(--kiosk-ink-sub-alt, #525E59)',
          letterSpacing: '-0.2px',
        }}
      >
        {dateLabel}
      </span>
      <span
        style={{
          width: '1.5px',
          height: '15px',
          background: 'rgba(14, 36, 28, 0.16)',
        }}
      />
      <KioskTimeDisplay
        value={now}
        lang={lang}
        digitFontSize={isCompact ? 21 : 24}
        badgeFontSize={isCompact ? 12 : 13}
        color="var(--kiosk-ink, #0F241D)"
        gap={5}
      />
    </div>
  );
};
