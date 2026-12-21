import React from 'react';
import { TimeMaster, type KioskDisplayTimeParts } from '../../utils/timeMaster';

export interface KioskTimePeriodToneStyle {
  bg: string;
  color: string;
  border: string;
}

/**
 * [SSOT] 키오스크 오전/오후/새벽 3색 시맨틱 배지 토큰
 * - Why: 시니어 회원의 즉각적 시간대 인지 + 24시간 매장 새벽(0시)/오전 혼동 원천 분리
 * - 즉시 배정(에메랄드 #059669)과 겹치지 않도록 오전=스카이, 오후=웜오렌지, 새벽=인디고로 분리하고
 *   연노란 대기 카드(#fffbeb) 위에서도 경계가 유지되도록 소프트 테두리를 포함한다.
 */
export const KIOSK_TIME_PERIOD_TONES: Record<
  'light' | 'dark',
  Record<KioskDisplayTimeParts['periodTone'], KioskTimePeriodToneStyle>
> = {
  light: {
    am: { bg: '#e0f2fe', color: '#0369a1', border: '#bae6fd' },
    pm: { bg: '#ffedd5', color: '#c2410c', border: '#fed7aa' },
    dawn: { bg: '#e0e7ff', color: '#4338ca', border: '#c7d2fe' },
  },
  dark: {
    am: { bg: 'rgba(56, 189, 248, 0.22)', color: '#7dd3fc', border: 'rgba(125, 211, 252, 0.42)' },
    pm: { bg: 'rgba(251, 146, 60, 0.24)', color: '#fdba74', border: 'rgba(253, 186, 116, 0.42)' },
    dawn: { bg: 'rgba(129, 140, 248, 0.26)', color: '#c7d2fe', border: 'rgba(199, 210, 254, 0.44)' },
  },
};

export function getKioskTimePeriodTone(
  tone: KioskDisplayTimeParts['periodTone'],
  darkSurface: boolean = false
): KioskTimePeriodToneStyle {
  return KIOSK_TIME_PERIOD_TONES[darkSurface ? 'dark' : 'light'][tone];
}

interface PeriodBadgeProps {
  parts: KioskDisplayTimeParts;
  fontSize: number;
  darkSurface?: boolean;
  muted?: boolean;
}

const PeriodBadge: React.FC<PeriodBadgeProps> = ({
  parts,
  fontSize,
  darkSurface = false,
  muted = false,
}) => {
  const tone = muted
    ? { bg: '#e5e7eb', color: '#9ca3af', border: '#d1d5db' }
    : getKioskTimePeriodTone(parts.periodTone, darkSurface);
  const padY = fontSize >= 15 ? 3 : 2;
  const padX = fontSize >= 15 ? 8 : fontSize >= 13 ? 6 : 5;

  return (
    <span
      data-period-tone={parts.periodTone}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: `${fontSize}px`,
        fontWeight: 900,
        lineHeight: 1.05,
        letterSpacing: '-0.3px',
        padding: `${padY}px ${padX}px`,
        borderRadius: fontSize >= 15 ? '8px' : '6px',
        backgroundColor: tone.bg,
        color: tone.color,
        border: `1px solid ${tone.border}`,
        whiteSpace: 'nowrap',
        flexShrink: 0,
        verticalAlign: 'middle',
      }}
    >
      {parts.period}
    </span>
  );
};

export interface KioskTimeDisplayProps {
  value?: string | Date | null;
  lang?: 'KO' | 'EN';
  prefix?: string;
  suffix?: string;
  digitFontSize?: number;
  badgeFontSize?: number;
  suffixFontSize?: number;
  fontWeight?: number;
  color?: string;
  darkSurface?: boolean;
  muted?: boolean;
  fallback?: string;
  gap?: number;
  testId?: string;
}

/**
 * 키오스크 단일 시각 3색 배지 컴포넌트 (예: [오후] 6:43, [새벽] ~0:30, [오전] 9:20 입장 예정)
 */
export const KioskTimeDisplay: React.FC<KioskTimeDisplayProps> = ({
  value,
  lang = 'KO',
  prefix = '',
  suffix = '',
  digitFontSize = 22,
  badgeFontSize,
  suffixFontSize,
  fontWeight = 900,
  color = '#0f172a',
  darkSurface = false,
  muted = false,
  fallback,
  gap,
  testId,
}) => {
  const parts = TimeMaster.parseDisplayTimeParts(value, lang);
  const resolvedBadgeSize = badgeFontSize ?? Math.max(11, Math.min(18, Math.round(digitFontSize * 0.56)));
  const resolvedGap = gap ?? (digitFontSize >= 28 ? 6 : 4);

  if (!parts) {
    const text = fallback !== undefined ? fallback : (typeof value === 'string' ? value.trim() : '');
    return (
      <span
        data-testid={testId}
        style={{
          fontSize: `${digitFontSize}px`,
          fontWeight,
          color,
          lineHeight: 1.1,
          letterSpacing: '-0.5px',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
        }}
      >
        {text}
        {suffix}
      </span>
    );
  }

  const accessibleLabel = `${prefix}${parts.full}${suffix}`;

  return (
    <span
      data-testid={testId}
      aria-label={accessibleLabel}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: `${resolvedGap}px`,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        lineHeight: 1.05,
        color,
      }}
    >
      {lang === 'KO' && (
        <PeriodBadge
          parts={parts}
          fontSize={resolvedBadgeSize}
          darkSurface={darkSurface}
          muted={muted}
        />
      )}
      <span
        style={{
          fontSize: `${digitFontSize}px`,
          fontWeight,
          color,
          letterSpacing: digitFontSize >= 28 ? '-0.8px' : '-0.5px',
          lineHeight: 1.05,
        }}
      >
        {prefix}
        {parts.digits}
      </span>
      {lang === 'EN' && (
        <PeriodBadge
          parts={parts}
          fontSize={Math.max(10.5, resolvedBadgeSize - 0.5)}
          darkSurface={darkSurface}
          muted={muted}
        />
      )}
      {suffix && (
        <span
          style={{
            fontSize: `${suffixFontSize ?? digitFontSize}px`,
            fontWeight,
            color,
            letterSpacing: '-0.5px',
            lineHeight: 1.05,
          }}
        >
          {suffix}
        </span>
      )}
    </span>
  );
};

export interface KioskTimeRangeDisplayProps {
  start?: string | Date | null;
  end?: string | Date | null;
  lang?: 'KO' | 'EN';
  digitFontSize?: number;
  crossPeriodDigitFontSize?: number;
  badgeFontSize?: number;
  fontWeight?: number;
  color?: string;
  darkSurface?: boolean;
  prefixLabel?: string;
  ariaLabel?: string;
  testId?: string;
}

/**
 * 키오스크 시간대 구간 3색 배지 컴포넌트
 * - 동일 시간대: [오후] 6:43 ~ 7:45 (배지 1회로 폭 절약)
 * - 정오·자정 교차: [오전] 11:30 ~ [오후] 12:30 (자동 폰트 축소로 1줄 nowrap 보장)
 */
export const KioskTimeRangeDisplay: React.FC<KioskTimeRangeDisplayProps> = ({
  start,
  end,
  lang = 'KO',
  digitFontSize = 24,
  crossPeriodDigitFontSize,
  badgeFontSize,
  fontWeight = 900,
  color = '#059669',
  darkSurface = false,
  prefixLabel,
  ariaLabel,
  testId,
}) => {
  const formatted = TimeMaster.formatDisplayTimeRange(start, end, lang);
  const { startParts, endParts, samePeriod, rangeText, endText } = formatted;
  const isCross = Boolean(startParts && endParts && !samePeriod);
  const activeDigitSize = isCross
    ? (crossPeriodDigitFontSize ?? Math.max(16, Math.round(digitFontSize * 0.82)))
    : digitFontSize;
  const activeBadgeSize =
    badgeFontSize ?? Math.max(11, Math.min(17, Math.round(activeDigitSize * 0.54)));
  const gapPx = activeDigitSize >= 28 ? 6 : 4;
  const accessibleLabel = ariaLabel ?? (prefixLabel ? `${prefixLabel} ${rangeText}` : rangeText);

  if (!startParts) {
    return (
      <span
        data-testid={testId}
        aria-label={accessibleLabel}
        style={{
          fontSize: `${activeDigitSize}px`,
          fontWeight,
          color,
          letterSpacing: '-0.6px',
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap',
          lineHeight: 1.05,
        }}
      >
        {accessibleLabel}
      </span>
    );
  }

  return (
    <span
      data-testid={testId}
      aria-label={accessibleLabel}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: `${gapPx}px`,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        lineHeight: 1.05,
        color,
      }}
    >
      {prefixLabel && (
        <span
          style={{
            fontSize: `${Math.max(13, Math.round(activeDigitSize * 0.62))}px`,
            fontWeight: 800,
            color: darkSurface ? 'rgba(255,255,255,0.82)' : '#475569',
            marginRight: '2px',
          }}
        >
          {prefixLabel}
        </span>
      )}

      {endParts && samePeriod ? (
        lang === 'KO' ? (
          <>
            <PeriodBadge parts={startParts} fontSize={activeBadgeSize} darkSurface={darkSurface} />
            <span
              style={{
                fontSize: `${activeDigitSize}px`,
                fontWeight,
                color,
                letterSpacing: activeDigitSize >= 28 ? '-0.8px' : '-0.5px',
              }}
            >
              {startParts.digits} ~ {endParts.digits}
            </span>
          </>
        ) : (
          <>
            <span
              style={{
                fontSize: `${activeDigitSize}px`,
                fontWeight,
                color,
                letterSpacing: activeDigitSize >= 28 ? '-0.8px' : '-0.5px',
              }}
            >
              {startParts.digits} ~ {endParts.digits}
            </span>
            <PeriodBadge
              parts={endParts}
              fontSize={Math.max(10.5, activeBadgeSize - 0.5)}
              darkSurface={darkSurface}
            />
          </>
        )
      ) : endParts ? (
        <>
          {lang === 'KO' && (
            <PeriodBadge parts={startParts} fontSize={activeBadgeSize} darkSurface={darkSurface} />
          )}
          <span
            style={{
              fontSize: `${activeDigitSize}px`,
              fontWeight,
              color,
              letterSpacing: activeDigitSize >= 28 ? '-0.8px' : '-0.5px',
            }}
          >
            {startParts.digits}
          </span>
          {lang === 'EN' && (
            <PeriodBadge
              parts={startParts}
              fontSize={Math.max(10.5, activeBadgeSize - 0.5)}
              darkSurface={darkSurface}
            />
          )}
          <span
            style={{
              fontSize: `${Math.round(activeDigitSize * 0.85)}px`,
              fontWeight: 800,
              opacity: 0.72,
            }}
          >
            ~
          </span>
          {lang === 'KO' && (
            <PeriodBadge parts={endParts} fontSize={activeBadgeSize} darkSurface={darkSurface} />
          )}
          <span
            style={{
              fontSize: `${activeDigitSize}px`,
              fontWeight,
              color,
              letterSpacing: activeDigitSize >= 28 ? '-0.8px' : '-0.5px',
            }}
          >
            {endParts.digits}
          </span>
          {lang === 'EN' && (
            <PeriodBadge
              parts={endParts}
              fontSize={Math.max(10.5, activeBadgeSize - 0.5)}
              darkSurface={darkSurface}
            />
          )}
        </>
      ) : (
        <>
          {lang === 'KO' && (
            <PeriodBadge parts={startParts} fontSize={activeBadgeSize} darkSurface={darkSurface} />
          )}
          <span
            style={{
              fontSize: `${activeDigitSize}px`,
              fontWeight,
              color,
              letterSpacing: activeDigitSize >= 28 ? '-0.8px' : '-0.5px',
            }}
          >
            {startParts.digits}
          </span>
          {lang === 'EN' && (
            <PeriodBadge
              parts={startParts}
              fontSize={Math.max(10.5, activeBadgeSize - 0.5)}
              darkSurface={darkSurface}
            />
          )}
          <span
            style={{
              fontSize: `${Math.round(activeDigitSize * 0.85)}px`,
              fontWeight: 800,
              color,
            }}
          >
            ~ {endText}
          </span>
        </>
      )}
    </span>
  );
};
