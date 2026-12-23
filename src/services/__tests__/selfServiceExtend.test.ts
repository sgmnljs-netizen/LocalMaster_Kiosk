import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'fs';
import path from 'path';
import KioskMainDashboard, { insertSelfServiceExtendIntoSubMenus } from '../../components/MainPage/KioskMainDashboard';
import { SelfServiceExtendFlow } from '../../components/SelfServiceExtendFlow';
import { isQrDisallowedForPurpose } from '../../stores/kioskSettings';
import {
  evaluateKioskSelfServiceBadgeState,
  extractKioskSelfServiceWindowMeta,
  parseAllowedTicketTypes,
  resolveSelfServiceAudienceBadge,
  type KioskSelfServiceWindowMeta,
} from '../../utils/selfServiceWindow';
import type { KioskMenuConfig } from '../api';

const BASE_MENUS: KioskMenuConfig[] = [
  { menu_id: 'PURCHASE_PRODUCT', menu_name: '회원권 구매', description: '', zone_ids: [], is_active: true, sort_order: 3, icon_type: 'SHOP' },
  { menu_id: 'MOVE_BAY', menu_name: '타석이동', description: '', zone_ids: [], is_active: true, sort_order: 5, icon_type: 'REPEAT' },
];

describe('Kiosk 셀프 서비스 시간 연장 메뉴 & QR 가드 & 재인증 버튼(T-B11)', () => {
  it('enabled=true일 때 MOVE_BAY 바로 뒤에 SELF_SERVICE_EXTEND 카드를 삽입한다', () => {
    const result = insertSelfServiceExtendIntoSubMenus(BASE_MENUS, true, 'KO');
    expect(result.map((m) => m.menu_id)).toEqual([
      'PURCHASE_PRODUCT',
      'MOVE_BAY',
      'SELF_SERVICE_EXTEND',
    ]);
    expect(result[2].menu_name).toBe('서비스 시간 연장');
  });

  it('enabled=false일 때 SELF_SERVICE_EXTEND 카드를 노출하지 않는다', () => {
    const result = insertSelfServiceExtendIntoSubMenus(BASE_MENUS, false, 'KO');
    expect(result.some((m) => m.menu_id === 'SELF_SERVICE_EXTEND')).toBe(false);
  });

  it('SELF_SERVICE_EXTEND 목적은 종이 쿠폰 QR 인증을 차단한다', () => {
    expect(isQrDisallowedForPurpose('SELF_SERVICE_EXTEND')).toBe(true);
  });

  it('[T-B11] SelfServiceExtendFlow는 onReauthenticate 전달 시 [다른 회원으로 변경] 버튼을 노출한다', () => {
    const htmlWithBtn = renderToStaticMarkup(
      React.createElement(SelfServiceExtendFlow, {
        memberNo: 'M001',
        memberName: '이정섭',
        lang: 'KO',
        onDone: vi.fn(),
        onReauthenticate: vi.fn(),
      })
    );
    expect(htmlWithBtn).toContain('data-testid="self-service-reauthenticate-btn"');
    expect(htmlWithBtn).toContain('다른 회원으로 변경');

    const htmlEn = renderToStaticMarkup(
      React.createElement(SelfServiceExtendFlow, {
        memberNo: 'M001',
        memberName: '이정섭',
        lang: 'EN',
        onDone: vi.fn(),
        onReauthenticate: vi.fn(),
      })
    );
    expect(htmlEn).toContain('Switch Member');

    const htmlWithoutBtn = renderToStaticMarkup(
      React.createElement(SelfServiceExtendFlow, {
        memberNo: 'M001',
        memberName: '이정섭',
        lang: 'KO',
        onDone: vi.fn(),
      })
    );
    expect(htmlWithoutBtn).not.toContain('self-service-reauthenticate-btn');
  });

  it('[T-B11] KioskApp.tsx가 SelfServiceExtendFlow에 onReauthenticate 콜백을 연결한다', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    const idx = appSrc.indexOf('<SelfServiceExtendFlow');
    expect(idx).toBeGreaterThan(-1);
    const block = appSrc.slice(idx, idx + 450);
    expect(block).toContain('onReauthenticate=');
    expect(block).toContain('handleReauthenticate');
  });
});

function makeKstDate(isoKst: string): Date {
  return new Date(isoKst);
}

describe('Kiosk 셀프 서비스 운영시간 뱃지 · 회색 전환 · 확정 종료 헛걸음 차단(5대 Fail-Open)', () => {
  const baseDaytimeMeta: KioskSelfServiceWindowMeta = {
    todaySummary: {
      evaluated_date: '20261216',
      day_type: 'WEEKDAY',
      today_slots: [{ start_time: '10:00', end_time: '17:00', max_minutes: 30 }],
      weekday_slots: [{ start_time: '10:00', end_time: '17:00', max_minutes: 30 }],
      holiday_slots: [],
      daily_member_max_minutes: 30,
      is_store_closed: false,
      is_24h: false,
      is_overnight: false,
      today_summary_label: '오늘 10:00~17:00 · 최대 30분',
      schedule_hint_label: '평일 10:00~17:00 (주말·공휴일 미운영)',
    },
    weekdaySlots: [{ start_time: '10:00', end_time: '17:00', max_minutes: 30 }],
    holidaySlots: [],
    dailyMemberMaxMinutes: 30,
    is24h: false,
    isOvernight: false,
  };

  it('10:00~17:00 기준 09:30(UPCOMING·미차단), 14:00(ACTIVE), 17:00(회색·1분유예), 17:01(회색·확정차단)', () => {
    const at0930 = evaluateKioskSelfServiceBadgeState(baseDaytimeMeta, {
      nowDate: makeKstDate('2026-12-16T09:30:00+09:00'),
    });
    expect(at0930.status).toBe('UPCOMING');
    expect(at0930.isMutedGray).toBe(false);
    expect(at0930.canShortCircuitBlock).toBe(false);
    expect(at0930.windowLineText).toBe('오늘 10:00~17:00 · 최대 30분');

    const at1400 = evaluateKioskSelfServiceBadgeState(baseDaytimeMeta, {
      nowDate: makeKstDate('2026-12-16T14:00:00+09:00'),
    });
    expect(at1400.status).toBe('ACTIVE');
    expect(at1400.isMutedGray).toBe(false);
    expect(at1400.canShortCircuitBlock).toBe(false);
    expect(at1400.statusPillText).toBe('운영 중');

    const at1700 = evaluateKioskSelfServiceBadgeState(baseDaytimeMeta, {
      nowDate: makeKstDate('2026-12-16T17:00:00+09:00'),
    });
    expect(at1700.status).toBe('ENDED_FOR_TODAY');
    expect(at1700.isMutedGray).toBe(true);
    // 1분 시계 오차 안전 버퍼: 17:00 정각은 시각적 회색 전환만 적용하고 Fail-Open 유지
    expect(at1700.canShortCircuitBlock).toBe(false);

    const at1701 = evaluateKioskSelfServiceBadgeState(baseDaytimeMeta, {
      nowDate: makeKstDate('2026-12-16T17:01:00+09:00'),
    });
    expect(at1701.status).toBe('ENDED_FOR_TODAY');
    expect(at1701.isMutedGray).toBe(true);
    expect(at1701.canShortCircuitBlock).toBe(true);
    expect(at1701.shortCircuitToastMessage).toContain('10:00~17:00');
  });

  it('다중 슬롯(10:00~16:00, 18:00~21:00) 사이 17:30은 UPCOMING으로 회색·차단하지 않는다', () => {
    const multiSlotMeta: KioskSelfServiceWindowMeta = {
      ...baseDaytimeMeta,
      todaySummary: {
        ...baseDaytimeMeta.todaySummary!,
        today_slots: [
          { start_time: '10:00', end_time: '16:00', max_minutes: 30 },
          { start_time: '18:00', end_time: '21:00', max_minutes: 20 },
        ],
      },
    };
    const at1730 = evaluateKioskSelfServiceBadgeState(multiSlotMeta, {
      nowDate: makeKstDate('2026-12-16T17:30:00+09:00'),
    });
    expect(at1730.status).toBe('UPCOMING');
    expect(at1730.isMutedGray).toBe(false);
    expect(at1730.canShortCircuitBlock).toBe(false);
    expect(at1730.windowLineText).toContain('10:00~16:00, 18:00~21:00');
  });

  it('종일형(00:00~24:00) 및 daily_max=0(무제한)은 23:55에도 ACTIVE이고 최대 0분으로 표기하지 않는다', () => {
    const allDayMeta: KioskSelfServiceWindowMeta = {
      todaySummary: {
        evaluated_date: '20261216',
        day_type: 'WEEKDAY',
        today_slots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
        weekday_slots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
        holiday_slots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
        daily_member_max_minutes: 0,
        is_store_closed: false,
        is_24h: false,
        is_overnight: false,
      },
    };
    const at2355 = evaluateKioskSelfServiceBadgeState(allDayMeta, {
      nowDate: makeKstDate('2026-12-16T23:55:00+09:00'),
    });
    expect(at2355.status).toBe('ACTIVE');
    expect(at2355.isMutedGray).toBe(false);
    expect(at2355.canShortCircuitBlock).toBe(false);
    expect(at2355.statusPillText).toBe('종일 운영');
    expect(at2355.windowLineText).toBe('오늘 종일 제공 · 회당 최대 30분');
    expect(at2355.windowLineText).not.toContain('최대 0분');
  });

  it('오늘 미운영일(today_slots=[])은 회색 + 확정 차단, 단 24h·심야·휴무·구일자·구백엔드는 모두 Fail-Open', () => {
    const closedDayMeta: KioskSelfServiceWindowMeta = {
      ...baseDaytimeMeta,
      todaySummary: {
        ...baseDaytimeMeta.todaySummary!,
        day_type: 'PUBLIC_HOLIDAY',
        today_slots: [],
      },
    };
    const holidayRes = evaluateKioskSelfServiceBadgeState(closedDayMeta, {
      nowDate: makeKstDate('2026-12-16T14:00:00+09:00'),
    });
    expect(holidayRes.status).toBe('NOT_OPERATING_TODAY');
    expect(holidayRes.isMutedGray).toBe(true);
    expect(holidayRes.canShortCircuitBlock).toBe(true);

    // 휴무일: 기존 guardStoreOperatingHours 휴무 모달에 위임
    const storeClosedRes = evaluateKioskSelfServiceBadgeState(baseDaytimeMeta, {
      nowDate: makeKstDate('2026-12-16T17:30:00+09:00'),
      isStoreClosed: true,
    });
    expect(storeClosedRes.status).toBe('STORE_CLOSED');
    expect(storeClosedRes.isMutedGray).toBe(true);
    expect(storeClosedRes.canShortCircuitBlock).toBe(false);

    // 24시간 / 심야 / 어제 evaluated_date / null(구 백엔드) 모두 Fail-Open
    const is24hRes = evaluateKioskSelfServiceBadgeState(
      { ...baseDaytimeMeta, todaySummary: { ...baseDaytimeMeta.todaySummary!, is_24h: true } },
      { nowDate: makeKstDate('2026-12-16T17:30:00+09:00') }
    );
    expect(is24hRes.canShortCircuitBlock).toBe(false);

    const overnightRes = evaluateKioskSelfServiceBadgeState(
      { ...baseDaytimeMeta, todaySummary: { ...baseDaytimeMeta.todaySummary!, is_overnight: true } },
      { nowDate: makeKstDate('2026-12-16T17:30:00+09:00') }
    );
    expect(overnightRes.canShortCircuitBlock).toBe(false);

    const staleDateRes = evaluateKioskSelfServiceBadgeState(baseDaytimeMeta, {
      nowDate: makeKstDate('2026-12-17T17:30:00+09:00'),
    });
    expect(staleDateRes.canShortCircuitBlock).toBe(false);

    const legacyNullRes = evaluateKioskSelfServiceBadgeState(null, {
      nowDate: makeKstDate('2026-12-16T17:30:00+09:00'),
    });
    expect(legacyNullRes.status).toBe('UNKNOWN');
    expect(legacyNullRes.isMutedGray).toBe(false);
    expect(legacyNullRes.canShortCircuitBlock).toBe(false);
  });

  it('extractKioskSelfServiceWindowMeta가 심야 영업시간(06:00~02:00)과 슬롯 메타를 안전 추출한다', () => {
    const extracted = extractKioskSelfServiceWindowMeta({
      todaySelfService: null,
      parsedMeta: {
        operation: {
          self_service_extension: {
            enabled: true,
            weekday_slots: [{ start_time: '10:00', end_time: '17:00', max_minutes: 30 }],
            holiday_slots: [],
            daily_member_max_minutes: 30,
          },
        },
      },
      openTime: '06:00',
      closeTime: '02:00',
      is24h: false,
      isClosed: false,
    });
    expect(extracted?.isOvernight).toBe(true);
    expect(extracted?.weekdaySlots).toHaveLength(1);
    expect(extracted?.holidaySlots).toEqual([]);
  });

  it('[HIGH-01] 심야 익일 마감(06:00~02:00) 월요일 00:30에 서버가 반환한 전일(일요일) 요약을 정상 인정한다', () => {
    const overnightSundayMeta: KioskSelfServiceWindowMeta = {
      todaySummary: {
        evaluated_date: '20261213', // 일요일 영업일
        day_type: 'WEEKEND',
        today_slots: [{ start_time: '00:00', end_time: '02:00', max_minutes: 30 }],
        weekday_slots: [],
        holiday_slots: [{ start_time: '00:00', end_time: '02:00', max_minutes: 30 }],
        daily_member_max_minutes: 30,
        is_store_closed: false,
        is_24h: false,
        is_overnight: true,
      },
      weekdaySlots: [],
      holidaySlots: [{ start_time: '00:00', end_time: '02:00', max_minutes: 30 }],
      dailyMemberMaxMinutes: 30,
      is24h: false,
      isOvernight: true,
    };
    // 월요일 00:30 KST — 어제(20261213) 일요일 심야 영업 진행 중 → 오늘 미운영 오표출 없이 ACTIVE!
    const mon0030 = evaluateKioskSelfServiceBadgeState(overnightSundayMeta, {
      nowDate: makeKstDate('2026-12-14T00:30:00+09:00'),
    });
    expect(mon0030.status).toBe('ACTIVE');
    expect(mon0030.isMutedGray).toBe(false);
    expect(mon0030.canShortCircuitBlock).toBe(false);
    expect(mon0030.windowLineText).toBe('오늘 00:00~02:00 · 최대 30분');
  });

  it('KioskMainDashboard가 SELF_SERVICE_EXTEND 카드에 고대비 운영시간 뱃지 및 회색 전환을 렌더링한다', () => {
    const noop = vi.fn();
    const htmlActive = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        lang: 'KO',
        bays: [],
        storeName: '테스트매장',
        onPracticeTeebox: noop,
        onPar3Allocation: noop,
        onPurchaseMembership: noop,
        onMoveBay: noop,
        onLockerExtend: noop,
        onSignUp: noop,
        selfServiceExtendEnabled: true,
        onSelfServiceExtend: noop,
        selfServiceWindowMeta: {
          todaySummary: {
            evaluated_date: '20991231',
            day_type: 'WEEKDAY',
            today_slots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
            weekday_slots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
            holiday_slots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
            daily_member_max_minutes: 30,
          },
          weekdaySlots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
          holidaySlots: [{ start_time: '00:00', end_time: '24:00', max_minutes: 30 }],
          dailyMemberMaxMinutes: 30,
        },
      })
    );
    expect(htmlActive).toContain('data-testid="kiosk-self-service-extend-card"');
    expect(htmlActive).toContain('data-testid="kiosk-self-service-window-badge"');
    expect(htmlActive).toContain('오늘 종일 제공 · 최대 30분');
    expect(htmlActive).toContain('종일 운영');

    const htmlGray = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        lang: 'KO',
        bays: [],
        storeName: '테스트매장',
        onPracticeTeebox: noop,
        onPar3Allocation: noop,
        onPurchaseMembership: noop,
        onMoveBay: noop,
        onLockerExtend: noop,
        onSignUp: noop,
        selfServiceExtendEnabled: true,
        onSelfServiceExtend: noop,
        selfServiceWindowMeta: {
          weekdaySlots: [],
          holidaySlots: [],
          dailyMemberMaxMinutes: 30,
        },
      })
    );
    expect(htmlGray).toContain('오늘 미운영');
    expect(htmlGray).toContain('운영시간 확인');
  });

  it('allowed_ticket_types=["PERIOD"] 단독 정책일 때 대시보드 카드에 "기간회원 전용" 뱃지를 표시하고 다중 허용 시 숨긴다', () => {
    const extractedFromOp = extractKioskSelfServiceWindowMeta({
      todaySelfService: null,
      parsedMeta: {
        operation: {
          self_service_extension: {
            enabled: true,
            weekday_slots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
            holiday_slots: [],
            daily_member_max_minutes: 30,
            allowed_ticket_types: ['period'],
          },
        },
      },
      openTime: '05:30',
      closeTime: '21:00',
    });
    expect(extractedFromOp?.allowedTicketTypes).toEqual(['PERIOD']);

    const badgePeriodOnlyKo = evaluateKioskSelfServiceBadgeState(extractedFromOp, {
      nowDate: makeKstDate('2026-12-23T13:00:00+09:00'),
      lang: 'KO',
    });
    expect(badgePeriodOnlyKo.isPeriodOnly).toBe(true);
    expect(badgePeriodOnlyKo.targetAudienceBadgeText).toBe('기간회원 전용');

    const badgePeriodOnlyEn = evaluateKioskSelfServiceBadgeState(extractedFromOp, {
      nowDate: makeKstDate('2026-12-23T13:00:00+09:00'),
      lang: 'EN',
    });
    expect(badgePeriodOnlyEn.isPeriodOnly).toBe(true);
    expect(badgePeriodOnlyEn.targetAudienceBadgeText).toBe('MEMBERSHIP ONLY');

    const badgeMulti = evaluateKioskSelfServiceBadgeState(
      {
        ...baseDaytimeMeta,
        allowedTicketTypes: ['PERIOD', 'COUNT'],
      },
      { nowDate: makeKstDate('2026-12-16T14:00:00+09:00') }
    );
    expect(badgeMulti.isPeriodOnly).toBe(false);
    expect(badgeMulti.targetAudienceBadgeText).toBeNull();

    const noop = vi.fn();
    const htmlPeriodOnly = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        lang: 'KO',
        bays: [],
        storeName: '중원골프연습장',
        onPracticeTeebox: noop,
        onPar3Allocation: noop,
        onPurchaseMembership: noop,
        onMoveBay: noop,
        onLockerExtend: noop,
        onSignUp: noop,
        selfServiceExtendEnabled: true,
        onSelfServiceExtend: noop,
        selfServiceWindowMeta: {
          todaySummary: {
            evaluated_date: '20991231',
            day_type: 'WEEKDAY',
            today_slots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
            weekday_slots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
            holiday_slots: [],
            daily_member_max_minutes: 30,
            allowed_ticket_types: ['PERIOD'],
            target_ticket_label: '기간회원 전용',
          },
          weekdaySlots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
          holidaySlots: [],
          dailyMemberMaxMinutes: 30,
          allowedTicketTypes: ['PERIOD'],
          targetTicketLabel: '기간회원 전용',
        },
      })
    );
    expect(htmlPeriodOnly).toContain('data-testid="kiosk-self-service-audience-badge"');
    expect(htmlPeriodOnly).toContain('기간회원 전용');

    const htmlMulti = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        lang: 'KO',
        bays: [],
        storeName: '테스트매장',
        onPracticeTeebox: noop,
        onPar3Allocation: noop,
        onPurchaseMembership: noop,
        onMoveBay: noop,
        onLockerExtend: noop,
        onSignUp: noop,
        selfServiceExtendEnabled: true,
        onSelfServiceExtend: noop,
        selfServiceWindowMeta: {
          ...baseDaytimeMeta,
          allowedTicketTypes: ['PERIOD', 'COUNT'],
        },
      })
    );
    expect(htmlMulti).not.toContain('data-testid="kiosk-self-service-audience-badge"');
  });

  it('[Audit Round 1 회귀 K1~K6b] 다중 허용 stale serverLabel 차단 · 빈 배열 폴백 · 5종 화이트리스트 · 구일자 summary 격리', () => {
    // K1: 다중 허용(['PERIOD', 'COUNT'])이면 stale serverLabel='기간회원 전용'이 있더라도 null 반환
    expect(resolveSelfServiceAudienceBadge(['PERIOD', 'COUNT'], '기간회원 전용', 'KO')).toEqual({
      isPeriodOnly: false,
      targetAudienceBadgeText: null,
    });

    // K2: 빈 배열([])은 parseAllowedTicketTypes가 null 반환 -> serverLabel 폴백 KO/EN 일관 매핑
    expect(parseAllowedTicketTypes([])).toBeNull();
    expect(resolveSelfServiceAudienceBadge([], '기간회원 전용', 'KO')).toEqual({
      isPeriodOnly: true,
      targetAudienceBadgeText: '기간회원 전용',
    });
    expect(resolveSelfServiceAudienceBadge([], '기간회원 전용', 'EN')).toEqual({
      isPeriodOnly: true,
      targetAudienceBadgeText: 'MEMBERSHIP ONLY',
    });
    expect(resolveSelfServiceAudienceBadge([], '쿠폰회원 전용', 'EN')).toEqual({
      isPeriodOnly: false,
      targetAudienceBadgeText: 'COUPON ONLY',
    });

    // K3: 미인정 토큰은 5종 화이트리스트에서 필터링되어 ['PERIOD', 'UNKNOWN_FOO'] -> PERIOD 단독 인정
    expect(parseAllowedTicketTypes(['period', 'UNKNOWN_FOO', 'PERIOD'])).toEqual(['PERIOD']);
    expect(resolveSelfServiceAudienceBadge(['PERIOD', 'UNKNOWN_FOO'], null, 'EN')).toEqual({
      isPeriodOnly: true,
      targetAudienceBadgeText: 'MEMBERSHIP ONLY',
    });

    // K4b / K6b: summary.allowed_ticket_types=[]여도 sseCfg.allowed_ticket_types=['PERIOD'] 폴백 보존
    const extractedEmptySummary = extractKioskSelfServiceWindowMeta({
      todaySelfService: {
        evaluated_date: '20261223',
        day_type: 'WEEKDAY',
        today_slots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
        allowed_ticket_types: [],
        target_ticket_label: null,
      },
      parsedMeta: {
        operation: {
          self_service_extension: {
            enabled: true,
            weekday_slots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
            holiday_slots: [],
            allowed_ticket_types: ['PERIOD'],
          },
        },
      },
    });
    expect(extractedEmptySummary?.allowedTicketTypes).toEqual(['PERIOD']);
    const evalEmptySummary = evaluateKioskSelfServiceBadgeState(extractedEmptySummary, {
      nowDate: makeKstDate('2026-12-23T13:00:00+09:00'),
      lang: 'KO',
    });
    expect(evalEmptySummary.isPeriodOnly).toBe(true);
    expect(evalEmptySummary.targetAudienceBadgeText).toBe('기간회원 전용');

    // K5b: 구일자 todaySummary(evaluated_date='20261222', PERIOD)가 최신 meta(PERIOD+COUNT)를 덮어쓰지 않음
    const staleSummaryMeta = extractKioskSelfServiceWindowMeta({
      todaySelfService: {
        evaluated_date: '20261222',
        day_type: 'WEEKDAY',
        today_slots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
        allowed_ticket_types: ['PERIOD'],
        target_ticket_label: '기간회원 전용',
      },
      parsedMeta: {
        operation: {
          self_service_extension: {
            enabled: true,
            weekday_slots: [{ start_time: '09:00', end_time: '16:00', max_minutes: 30 }],
            holiday_slots: [],
            allowed_ticket_types: ['PERIOD', 'COUNT'],
          },
        },
      },
    });
    const evalStale = evaluateKioskSelfServiceBadgeState(staleSummaryMeta, {
      nowDate: makeKstDate('2026-12-23T13:00:00+09:00'),
      lang: 'KO',
    });
    expect(evalStale.isPeriodOnly).toBe(false);
    expect(evalStale.targetAudienceBadgeText).toBeNull();
  });

  it('[Audit Round 1 LOW-6] SelfServiceExtendFlow 헤더가 resolveSelfServiceAudienceBadge SSOT를 공유한다', () => {
    const flowSrc = fs.readFileSync(path.resolve(__dirname, '../../components/SelfServiceExtendFlow.tsx'), 'utf-8');
    expect(flowSrc).toContain('resolveSelfServiceAudienceBadge');
    expect(flowSrc).not.toContain("target_ticket_label === '기간회원 전용'");
  });
});
