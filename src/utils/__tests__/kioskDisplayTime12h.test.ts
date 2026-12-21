import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TimeMaster, buildBayAllocationPreview } from '../timeMaster';
import { formatKioskLiveClockDisplay, KioskLiveClock } from '../../components/KioskLiveClock';
import { AllocationCompleteModal } from '../../components/AllocationCompleteModal';
import { KioskTimeDisplay, KioskTimeRangeDisplay } from '../../components/common/KioskTimeDisplay';

describe('키오스크 고객 화면 오전/오후/새벽(12시간제 컴팩트) SSOT 포맷터 검증', () => {
  it('시간대별(새벽 0시·새벽 1~4시·오전·정오·오후·24:00) KO/EN 포맷을 정확히 변환한다', () => {
    expect(TimeMaster.formatDisplayTime('00:00', 'KO')).toBe('새벽 0:00');
    expect(TimeMaster.formatDisplayTime('00:30', 'KO')).toBe('새벽 0:30');
    expect(TimeMaster.formatDisplayTime('24:00', 'KO')).toBe('새벽 0:00');
    expect(TimeMaster.formatDisplayTime('04:59', 'KO')).toBe('새벽 4:59');
    expect(TimeMaster.formatDisplayTime('05:00', 'KO')).toBe('오전 5:00');
    expect(TimeMaster.formatDisplayTime('09:20', 'KO')).toBe('오전 9:20');
    expect(TimeMaster.formatDisplayTime('12:00', 'KO')).toBe('오후 12:00');
    expect(TimeMaster.formatDisplayTime('16:40', 'KO')).toBe('오후 4:40');
    expect(TimeMaster.formatDisplayTime('23:45', 'KO')).toBe('오후 11:45');
    expect(TimeMaster.formatDisplayTime('1735', 'KO')).toBe('오후 5:35');
    expect(TimeMaster.formatDisplayTime('2026-11-15T05:00:00Z', 'KO')).toBe('오후 2:00');

    expect(TimeMaster.formatDisplayTime('00:30', 'EN')).toBe('12:30 AM');
    expect(TimeMaster.formatDisplayTime('09:20', 'EN')).toBe('9:20 AM');
    expect(TimeMaster.formatDisplayTime('12:00', 'EN')).toBe('12:00 PM');
    expect(TimeMaster.formatDisplayTime('16:40', 'EN')).toBe('4:40 PM');
  });

  it('구간 포맷은 동일 시간대 뒤 생략 및 정오·자정 교차 시 양쪽 표기를 강제한다', () => {
    expect(TimeMaster.formatDisplayTimeRange('16:40', '17:40', 'KO').rangeText).toBe('오후 4:40 ~ 5:40');
    expect(TimeMaster.formatDisplayTimeRange('11:30', '12:30', 'KO').rangeText).toBe('오전 11:30 ~ 오후 12:30');
    expect(TimeMaster.formatDisplayTimeRange('23:30', '00:30', 'KO').rangeText).toBe('오후 11:30 ~ 새벽 0:30');
    expect(TimeMaster.formatDisplayTimeRange('16:40', undefined, 'KO').rangeText).toBe('오후 4:40 ~ 종료시');

    expect(TimeMaster.formatDisplayTimeRange('16:40', '17:40', 'EN').rangeText).toBe('4:40 ~ 5:40 PM');
    expect(TimeMaster.formatDisplayTimeRange('11:30', '12:30', 'EN').rangeText).toBe('11:30 AM ~ 12:30 PM');
  });

  it('KioskLiveClock 및 AllocationCompleteModal 렌더링에 오전/오후 컴팩트 표기가 반영된다', () => {
    const sampleAfternoon = new Date('2026-12-21T16:40:00+09:00');
    const displayClock = formatKioskLiveClockDisplay(sampleAfternoon, 'KO');
    expect(displayClock.period).toBe('오후');
    expect(displayClock.digits).toBe('4:40');
    expect(displayClock.displayTimeLabel).toBe('오후 4:40');

    const clockHtml = renderToStaticMarkup(React.createElement(KioskLiveClock, { lang: 'KO' }));
    expect(clockHtml).toContain('kiosk-live-clock');

    const modalHtml = renderToStaticMarkup(
      React.createElement(AllocationCompleteModal, {
        bayNo: 4,
        floor: 1,
        durationMin: 60,
        startTime: '23:30',
        endTime: '00:30',
        onClose: () => {},
      })
    );
    expect(modalHtml).toContain('오후 11:30 ~ 새벽 0:30');
    expect(modalHtml).toContain('data-period-tone="pm"');
    expect(modalHtml).toContain('data-period-tone="dawn"');
  });

  it('KioskTimeDisplay / KioskTimeRangeDisplay는 오전(스카이)·오후(웜오렌지)·새벽(인디고) 3색 배지와 교차 축소 폰트를 적용한다', () => {
    const amHtml = renderToStaticMarkup(React.createElement(KioskTimeDisplay, { value: '09:20', lang: 'KO' }));
    const pmHtml = renderToStaticMarkup(React.createElement(KioskTimeDisplay, { value: '18:45', lang: 'KO' }));
    const dawnHtml = renderToStaticMarkup(React.createElement(KioskTimeDisplay, { value: '00:30', lang: 'KO' }));
    expect(amHtml).toContain('data-period-tone="am"');
    expect(amHtml).toContain('#0369a1');
    expect(pmHtml).toContain('data-period-tone="pm"');
    expect(pmHtml).toContain('#c2410c');
    expect(dawnHtml).toContain('data-period-tone="dawn"');
    expect(dawnHtml).toContain('#4338ca');

    const crossHtml = renderToStaticMarkup(
      React.createElement(KioskTimeRangeDisplay, {
        start: '11:30',
        end: '12:30',
        lang: 'KO',
        digitFontSize: 36,
        crossPeriodDigitFontSize: 27,
      })
    );
    expect(crossHtml).toContain('aria-label="오전 11:30 ~ 오후 12:30"');
    expect(crossHtml).toContain('data-period-tone="am"');
    expect(crossHtml).toContain('data-period-tone="pm"');
    expect(crossHtml).toContain('font-size:27px');
  });

  it('시각 정보가 없는 날짜/대시 문자열을 임의 시각으로 오파싱하지 않고 null을 반환한다', () => {
    expect(TimeMaster.parseDisplayTimeParts('12-30', 'KO')).toBeNull();
    expect(TimeMaster.parseDisplayTimeParts('a-1', 'KO')).toBeNull();
    expect(TimeMaster.parseDisplayTimeParts('2026-12-21', 'KO')).toBeNull();
    expect(TimeMaster.parseDisplayTimeParts('2026.12.21', 'KO')).toBeNull();
    expect(TimeMaster.parseDisplayTimeParts('--:--', 'KO')).toBeNull();
    expect(TimeMaster.formatDisplayTime('2026-12-21', 'KO', '예정 시각')).toBe('예정 시각');

    // 날짜+시각이 명시된 문자열은 계속 정상 파싱
    expect(TimeMaster.formatDisplayTime('2026-12-21 16:40:00', 'KO')).toBe('오후 4:40');
    expect(TimeMaster.formatDisplayTime('2026.12.21 09:05', 'KO')).toBe('오전 9:05');
    expect(TimeMaster.formatDisplayTime('2026/12/21 00:15', 'KO')).toBe('새벽 0:15');
  });

  it('buildBayAllocationPreview는 endHhmm 미정(duration 없음) 상태에서도 EN 로케일 문구를 정확히 반환한다', () => {
    const fixedNow = new Date('2026-12-21T16:40:00+09:00');
    const instantEn = buildBayAllocationPreview({
      bayNoFallback: 3,
      bays: [{ bay_no: 3, status: 'AVAILABLE' }],
      now: fixedNow,
      lang: 'EN',
    });
    expect(instantEn.endHhmm).toBeNull();
    expect(instantEn.timeRangeLabel).toBe('Starts immediately (4:40 PM~)');

    const waitEn = buildBayAllocationPreview({
      bayNoFallback: 3,
      bays: [{ bay_no: 3, status: 'OCCUPIED', minutes_left: 20, next_queue_start_epoch_ms: fixedNow.getTime() + 20 * 60 * 1000 }],
      now: fixedNow,
      lang: 'EN',
    });
    expect(waitEn.endHhmm).toBeNull();
    expect(waitEn.timeRangeLabel).toBe('Starts at 5:00 PM');
  });
});
