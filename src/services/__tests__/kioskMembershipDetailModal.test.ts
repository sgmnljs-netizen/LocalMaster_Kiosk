import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Product } from '../api';
import {
  buildKioskProductDetailSpec,
  buildKioskProductSpecSummary,
  computeExpectedKioskPassEndDate,
  shouldOpenMembershipDetailModal,
} from '../../utils/kioskProductSpecSummary';
import { MembershipDetailModal } from '../../components/MembershipDetailModal';
import { ProductShop } from '../../components/ProductShop';

describe('Kiosk Membership Detail Modal & Detailed Spec Engine', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  it('DET-01: shouldOpenMembershipDetailModal은 회원권·쿠폰·시간·레슨·복합권에만 true를 반환하고 일일권·현물은 false를 유지한다', () => {
    const periodProd: Product = {
      prod_cd: 'MEM_01',
      prod_nm: '정기권 3개월',
      logic_type: 'PERIOD',
      days: 90,
      standard_price: 440000,
      sale_price: 440000,
    };
    const countProd: Product = {
      prod_cd: 'CPN_30',
      prod_nm: '쿠폰 볼 30 BOX',
      logic_type: 'COUNT',
      total_count: 30,
      days: 90,
      standard_price: 210000,
      sale_price: 210000,
    };
    const dailyProd: Product = {
      prod_cd: 'D_60',
      prod_nm: '일일 타석권 60분',
      logic_type: 'DAILY',
      duration_min: 60,
      standard_price: 20000,
      sale_price: 20000,
    };
    const retailProd: Product = {
      prod_cd: 'G_01',
      prod_nm: '양피 골프장갑',
      logic_type: 'RETAIL',
      standard_price: 25000,
      sale_price: 25000,
    };

    expect(
      shouldOpenMembershipDetailModal({
        prod: periodProd,
        isDailyPurpose: false,
        isRetailStoreItem: false,
      })
    ).toBe(true);
    expect(
      shouldOpenMembershipDetailModal({
        prod: countProd,
        isDailyPurpose: false,
        isRetailStoreItem: false,
      })
    ).toBe(true);
    // 일일권 즉시 배정 흐름 및 DAILY 상품은 1-Tap 유지
    expect(
      shouldOpenMembershipDetailModal({
        prod: dailyProd,
        isDailyPurpose: true,
        isRetailStoreItem: false,
      })
    ).toBe(false);
    expect(
      shouldOpenMembershipDetailModal({
        prod: dailyProd,
        isDailyPurpose: false,
        isRetailStoreItem: false,
      })
    ).toBe(false);
    // 현물 상품은 장바구니 즉시 담기 유지
    expect(
      shouldOpenMembershipDetailModal({
        prod: retailProd,
        isDailyPurpose: false,
        isRetailStoreItem: true,
      })
    ).toBe(false);
  });

  it('DET-02: 요일별 시간 상이 모닝회원권(00:00-00:00 공휴일 제외 포함)의 시간표를 평일·주말·공휴일로 정확히 그룹핑하고 달력 월 만료일을 계산한다', () => {
    const morningPass: Product = {
      prod_cd: 'MEM_MORNING_3M',
      prod_nm: '모닝회원 3개월 (라카포함)',
      logic_type: 'PERIOD',
      days: 90,
      duration_min: 60,
      standard_price: 360000,
      sale_price: 330000,
      access_rules: {
        period_type: 'MONTH',
        period_count: 3,
        daily_limit_count: 4,
        allowed_zones: ['1F', '2F'],
        weekly_schedule: {
          MON: '06:00-14:00',
          TUE: '06:00-14:00',
          WED: '06:00-14:00',
          THU: '06:00-14:00',
          FRI: '06:00-14:00',
          SAT: '06:00-11:00',
          SUN: '06:00-11:00',
        },
        holiday_schedule: '00:00-00:00',
      },
    };

    const nowKst = new Date('2026-12-11T09:00:00+09:00');
    const detail = buildKioskProductDetailSpec(morningPass, {
      allStoreFloors: ['1F', '2F', '3F'],
      now: nowKst,
    });

    expect(detail.schedule.isAllDayEveryDay).toBe(false);
    expect(detail.schedule.badgeLabel).toBe('요일별 시간 상이');
    expect(detail.schedule.rows).toEqual([
      { dayLabel: '평일 (월~금)', timeLabel: '06:00 ~ 14:00', tone: 'restricted' },
      { dayLabel: '주말 (토·일)', timeLabel: '06:00 ~ 11:00', tone: 'restricted' },
      { dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' },
    ]);

    expect(detail.heroMetrics.map((m) => `${m.label}:${m.value}`)).toEqual([
      '이용 기간:3개월',
      '1회 이용시간:60분',
      '1일 이용 한도:최대 4회',
    ]);
    // Hero에 이미 올라간 1일 이용 한도는 policyItems에 중복 노출되지 않아야 함
    expect(detail.policyItems.some((p) => p.key === 'daily_limit')).toBe(false);
    expect(detail.policyItems.find((p) => p.key === 'zone')?.value).toBe('1F·2F 전용');
    expect(detail.includesLockerHint).toBe(true);
    expect(detail.activationGuide.title).toContain('2026.12.11 ~ 2027.03.10');

    // 말일 클램핑 검증 (1월 31일 + 1개월 - 1일 = 2월 27일)
    const jan31End = computeExpectedKioskPassEndDate({
      now: new Date('2026-01-31T10:00:00+09:00'),
      periodType: 'MONTH',
      periodCount: 1,
    });
    expect(jan31End).toEqual({
      startDisplay: '2026.01.31',
      endDisplay: '2026.02.27',
      periodLabel: '1개월',
      effectiveDays: 28,
      isCappedByHardExpiry: false,
      fixedEndDisplay: undefined,
    });
  });

  it('DET-03: weekly_schedule 내 00:00-00:00 비활성 슬롯은 시간 범위로 오파싱되지 않고 이용 불가 요일로 분리된다', () => {
    const weekdayOnlyZeroSatSun: Product = {
      prod_cd: 'MEM_WK_ZERO',
      prod_nm: '평일 모닝권',
      logic_type: 'PERIOD',
      days: 30,
      duration_min: 60,
      standard_price: 150000,
      sale_price: 150000,
      access_rules: {
        weekly_schedule: {
          MON: '06:00-13:00',
          TUE: '06:00-13:00',
          WED: '06:00-13:00',
          THU: '06:00-13:00',
          FRI: '06:00-13:00',
          SAT: '00:00-00:00',
          SUN: '00:00-00:00',
        },
        holiday_schedule: '00:00-00:00',
      },
    };

    const summary = buildKioskProductSpecSummary(weekdayOnlyZeroSatSun);
    expect(summary.restrictionChips.map((c) => c.label)).toEqual([
      '평일 전용(공휴일 제외)',
      '06:00~13:00',
    ]);

    const detail = buildKioskProductDetailSpec(weekdayOnlyZeroSatSun);
    expect(detail.schedule.rows).toEqual([
      { dayLabel: '평일 (월~금)', timeLabel: '06:00 ~ 13:00', tone: 'restricted' },
      { dayLabel: '주말 (토·일)', timeLabel: '이용 불가', tone: 'closed' },
      { dayLabel: '공휴일', timeLabel: '이용 불가', tone: 'closed' },
    ]);
  });

  it('DET-04: 보유 정기권 연쇄 연장 안내, 월 한도, 홀딩, 2인 공용, 예외 우대 및 복합 구성품이 누락 없이 파싱·렌더링되며 모바일 예약·노쇼 정책은 노출하지 않는다', () => {
    const fullOptionPkg: Product = {
      prod_cd: 'PKG_FULL_01',
      prod_nm: '프리미엄 부부 패키지 6개월',
      logic_type: 'COMPLEX',
      days: 180,
      duration_min: 60,
      standard_price: 1200000,
      sale_price: 990000,
      bundle_summary: ['정기 타석권 6개월', '프로 레슨 10회', '프리미엄 라카 6개월'],
      schedule_notice: '결제 후 카운터에서 가족 공동이용자 등록을 진행해 주세요.',
      access_rules: {
        daily_limit_count: 2,
        monthly_limit_count: 25,
        couple_shared: true,
        mobile_reserve_allow: true,
        booking_window_days: 7,
        booking_cutoff_hours: 2,
        no_show_deduction: 1,
        holding_policy: { max_count: 2, max_days: 30 },
        exception_schedule: [
          {
            days: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
            start_time: '06:00',
            end_time: '11:00',
            duration_min: 90,
          },
          {
            days: ['SAT', 'SUN', 'HOL'],
            start_time: '06:00',
            end_time: '23:59',
            daily_limit_count: 1,
          },
        ],
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(MembershipDetailModal, {
        product: fullOptionPkg,
        displayName: fullOptionPkg.prod_nm,
        customBadge: 'BEST',
        standardPrice: 1200000,
        finalPrice: 990000,
        hasAnyDiscount: true,
        hasGradeDiscount: false,
        discountRate: 0,
        memberNo: 'M1001',
        memberGender: 'M',
        allStoreFloors: ['1F', '2F'],
        hasActiveMembership: false,
        nowOverride: new Date('2026-12-11T10:00:00+09:00'),
        onConfirmCheckout: () => {},
        onClose: () => {},
      })
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('z-index:99995');
    expect(html).toContain('data-testid="membership-detail-schedule-allday"');
    expect(html).toContain('전 요일 · 매장 운영시간 내 자유 이용');
    expect(html).toContain('data-testid="membership-detail-exception-rules"');
    expect(html).toContain('평일 (월~금) · 06:00 ~ 11:00');
    expect(html).toContain('1회 90분 배정');
    expect(html).toContain('주말 (토·일) · 공휴일 · 06:00 ~ 23:59');
    expect(html).toContain('1일 1회 한도');
    expect(html).toContain('data-testid="membership-detail-bundle-items"');
    expect(html).toContain('정기 타석권 6개월');
    expect(html).toContain('프로 레슨 10회');
    expect(html).toContain('프리미엄 라카 6개월');
    expect(html).toContain('월간 이용 한도');
    expect(html).toContain('최대 25회');
    expect(html).toContain('최대 2회 · 총 30일 가능');
    expect(html).toContain('공동 이용자 1인 공유 가능');
    // 모바일 예약(당일/사전) 및 노쇼 정책은 키오스크 오표기 방지를 위해 미노출 유지
    expect(html).not.toContain('모바일 앱 예약');
    expect(html).not.toContain('사전 예약 가능 기간');
    expect(html).not.toContain('예약 마감 기준');
    expect(html).not.toContain('노쇼(미방문) 정책');
    expect(html).toContain('가족 공동이용자 등록을 진행해 주세요.');
    expect(html).toContain('990,000원');
    expect(html).toContain('위 조건 확인 및 결제 진행');

    // 기존 정기권 보유 회원이 정기권 열람 시 자동 연장 문구 검증
    const periodDetail = buildKioskProductDetailSpec(
      {
        prod_cd: 'MEM_1M',
        prod_nm: '정기권 1개월',
        logic_type: 'PERIOD',
        days: 30,
        duration_min: 60,
        standard_price: 160000,
        sale_price: 160000,
      },
      { hasActiveMembership: true }
    );
    expect(periodDetail.activationGuide.isExtension).toBe(true);
    expect(periodDetail.activationGuide.title).toContain('기존 정기권 만료일 익일부터 자동 연장');
  });

  it('DET-05: 비회원 열람 시 인증 후 결제 CTA를 노출하고, 성별 불일치 인증 회원은 차단 배너와 비활성 CTA를 표시한다', () => {
    const femaleOnlyPass: Product = {
      prod_cd: 'MEM_FEMALE_3M',
      prod_nm: '여성 전용 3개월권',
      logic_type: 'PERIOD',
      days: 90,
      duration_min: 60,
      standard_price: 300000,
      sale_price: 300000,
      target_gender: 'FEMALE',
    };

    // 1) 비회원: 조건 열람은 100% 개방되고 하단 CTA가 회원 인증 후 결제로 안내됨
    const guestHtml = renderToStaticMarkup(
      React.createElement(MembershipDetailModal, {
        product: femaleOnlyPass,
        displayName: femaleOnlyPass.prod_nm,
        standardPrice: 300000,
        finalPrice: 300000,
        hasAnyDiscount: false,
        hasGradeDiscount: false,
        discountRate: 0,
        onConfirmCheckout: () => {},
        onClose: () => {},
      })
    );
    expect(guestHtml).toContain('결제 시 회원 인증 필요');
    expect(guestHtml).toContain('위 조건 확인 · 회원 인증 후 결제');
    expect(guestHtml).not.toContain('data-testid="membership-detail-gender-blocked"');

    // 2) 남성 인증 회원: 상세 확인은 가능하나 성별 제한 경고 배너와 버튼 disabled 처리
    const maleBlockedHtml = renderToStaticMarkup(
      React.createElement(MembershipDetailModal, {
        product: femaleOnlyPass,
        displayName: femaleOnlyPass.prod_nm,
        standardPrice: 300000,
        finalPrice: 300000,
        hasAnyDiscount: false,
        hasGradeDiscount: false,
        discountRate: 0,
        memberNo: 'M_MALE_01',
        memberGender: 'M',
        onConfirmCheckout: () => {},
        onClose: () => {},
      })
    );
    expect(maleBlockedHtml).toContain('data-testid="membership-detail-gender-blocked"');
    expect(maleBlockedHtml).toContain('구매 제한 상품입니다');
    expect(maleBlockedHtml).toMatch(/data-testid="membership-detail-confirm-btn"[^>]*disabled/);
  });

  it('DET-06: BALL_DISPENSER(볼 배급기형) 매장에서는 일일/시간대별 한도와 볼 쿠폰 수량을 BOX 단위로 가이드하고 불필요한 1회 60분·앱예약불가 노이즈를 제거한다', () => {
    const dispenserPeriod12M: Product = {
      prod_cd: 'MEM_12M_DISP',
      prod_nm: '정기권 12개월 (라카포함)',
      logic_type: 'PERIOD',
      days: 365,
      duration_min: 60,
      standard_price: 1500000,
      sale_price: 1500000,
      access_rules: {
        daily_limit_count: 4,
        allowed_zones: ['1F', '2F'],
        mobile_reserve_allow: false,
        exception_schedule: [
          {
            days: ['SAT', 'SUN', 'HOL'],
            start_time: '00:00',
            end_time: '23:59',
            daily_limit_count: 3,
          },
          {
            days: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
            start_time: '17:00',
            end_time: '23:59',
            daily_limit_count: 3,
          },
        ],
      },
    };

    const summary = buildKioskProductSpecSummary(dispenserPeriod12M, {
      allStoreFloors: ['1F', '2F', '3F'],
      operationMode: 'BALL_DISPENSER',
    });
    expect(summary.restrictionChips.map((c) => c.label)).toContain('1일 4 BOX 제한');
    expect(summary.checkoutSummaryLine).toBe('유효기간 365일 · 1일 4 BOX 제한 · 1F·2F 전용');

    const detail = buildKioskProductDetailSpec(dispenserPeriod12M, {
      allStoreFloors: ['1F', '2F', '3F'],
      operationMode: 'BALL_DISPENSER',
    });
    expect(detail.heroMetrics.map((m) => `${m.label}:${m.value}`)).toEqual([
      '이용 기간:365일',
      '1일 볼 배급 한도:최대 4 BOX',
    ]);
    expect(detail.exceptionSectionTitle).toBe('요일 · 시간대별 볼 배급 한도 (BOX)');
    expect(detail.exceptionSectionTone).toBe('blue');
    expect(detail.exceptionRules.map((r) => `${r.whenLabel} => ${r.benefitLabel}`)).toEqual([
      '평일 (월~금) · 17:00 이전 (기본) => 1일 최대 4 BOX',
      '평일 (월~금) · 17:00 ~ 23:59 => 1일 최대 3 BOX',
      '주말 (토·일) · 공휴일 · 종일 => 1일 최대 3 BOX',
    ]);
    // 모바일 예약·노쇼 항목은 전 매장 유형에서 미노출 유지
    expect(detail.policyItems.some((p) => p.label.includes('모바일') || p.label.includes('예약'))).toBe(false);

    const html = renderToStaticMarkup(
      React.createElement(MembershipDetailModal, {
        product: dispenserPeriod12M,
        displayName: dispenserPeriod12M.prod_nm,
        standardPrice: 1500000,
        finalPrice: 1500000,
        hasAnyDiscount: false,
        hasGradeDiscount: false,
        discountRate: 0,
        allStoreFloors: ['1F', '2F', '3F'],
        operationMode: 'BALL_DISPENSER',
        onConfirmCheckout: () => {},
        onClose: () => {},
      })
    );
    expect(html).toContain('1일 볼 배급 한도');
    expect(html).toContain('최대 4 BOX');
    expect(html).toContain('평일 (월~금) · 17:00 이전 (기본)');
    expect(html).toContain('1일 최대 4 BOX');
    expect(html).toContain('1일 최대 3 BOX');
    expect(html).toContain('볼 배급기에서 이용 가능합니다.');
    expect(html).not.toContain('1회 이용시간');
    expect(html).not.toContain('현장 배정 전용 (앱 예약 불가)');

    // 볼 쿠폰 30 BOX (COUNT) 검증
    const ballCoupon30: Product = {
      prod_cd: 'CPN_BALL_30',
      prod_nm: '쿠폰 볼 30 BOX (3개월)',
      logic_type: 'COUNT',
      total_count: 30,
      days: 90,
      duration_min: 60,
      standard_price: 210000,
      sale_price: 210000,
    };
    const couponDetail = buildKioskProductDetailSpec(ballCoupon30, {
      operationMode: 'BALL_DISPENSER',
    });
    expect(couponDetail.typeLabel).toBe('볼 쿠폰 이용권');
    expect(couponDetail.heroMetrics.map((m) => `${m.label}:${m.value}`)).toEqual([
      '총 제공 볼 수량:30 BOX',
      '유효기간:90일',
    ]);
  });

  it('DET-07: STANDARD 일반 타석 가맹점의 배정시간 차등(단축/우대) 여집합·레슨 예약제·파3·365일 표기가 정확히 렌더링된다', () => {
    // 1) 배정시간 차등 단축 (기본 70분 ➔ 평일 18시 이후·주말 60분)
    const diffDurPass: Product = {
      prod_cd: 'STD_DUR_DIFF',
      prod_nm: '정기권 12개월 (70분)',
      logic_type: 'PERIOD',
      days: 365,
      duration_min: 70,
      standard_price: 1500000,
      sale_price: 1500000,
      access_rules: {
        daily_limit_count: 1,
        exception_schedule: [
          { days: ['SAT', 'SUN', 'HOL'], start_time: '00:00', end_time: '23:59', duration_min: 60 },
          { days: ['MON', 'TUE', 'WED', 'THU', 'FRI'], start_time: '18:00', end_time: '23:59', duration_min: 60 },
        ],
      },
    };
    const diffDetail = buildKioskProductDetailSpec(diffDurPass, { operationMode: 'STANDARD' });
    expect(diffDetail.heroMetrics.find((m) => m.key === 'period')?.subLabel).toBe('약 1년 (12개월)');
    expect(diffDetail.heroMetrics.find((m) => m.key === 'duration')?.subLabel).toBe('기본 기준 · 시간대별 차등');
    expect(diffDetail.exceptionSectionTitle).toBe('요일 · 시간대별 1회 배정시간');
    expect(diffDetail.exceptionSectionTone).toBe('blue');
    expect(diffDetail.exceptionRules.map((r) => `${r.whenLabel} => ${r.benefitLabel}`)).toEqual([
      '평일 (월~금) · 18:00 이전 (기본) => 1회 70분 배정',
      '평일 (월~금) · 18:00 ~ 23:59 => 1회 60분 배정',
      '주말 (토·일) · 공휴일 · 종일 => 1회 60분 배정',
    ]);

    // 2) 배정시간 우대 보너스 (기본 60분 ➔ 평일 오전 90분)
    const bonusDurPass: Product = {
      prod_cd: 'STD_DUR_BONUS',
      prod_nm: '올패스 3개월',
      logic_type: 'PERIOD',
      days: 90,
      duration_min: 60,
      standard_price: 450000,
      sale_price: 450000,
      access_rules: {
        exception_schedule: [
          { days: ['MON', 'TUE', 'WED', 'THU', 'FRI'], start_time: '06:00', end_time: '14:00', duration_min: 90 },
        ],
      },
    };
    const bonusDetail = buildKioskProductDetailSpec(bonusDurPass, { operationMode: 'STANDARD' });
    expect(bonusDetail.exceptionSectionTitle).toBe('시간대별 배정시간 우대 혜택');
    expect(bonusDetail.exceptionSectionTone).toBe('emerald');
    expect(bonusDetail.exceptionRules.map((r) => `${r.whenLabel} => ${r.benefitLabel}`)).toEqual([
      '평일 (월~금) · 06:00 ~ 14:00 => 1회 90분 배정',
      '그 외 기본 시간대 (기본) => 1회 60분 배정',
    ]);

    // 3) 프로 레슨권 예약제 배너 & pro_assignment_type
    const lessonPass: Product = {
      prod_cd: 'STD_LES_10',
      prod_nm: '프로 1:1 레슨 10회',
      logic_type: 'LESSON',
      days: 90,
      total_count: 10,
      duration_min: 30,
      standard_price: 500000,
      sale_price: 450000,
      access_rules: {
        lesson_type: '1_ON_1',
        pro_assignment_type: 'DESIGNATED',
      },
    };
    const lessonDetail = buildKioskProductDetailSpec(lessonPass, { operationMode: 'STANDARD' });
    expect(lessonDetail.schedule.isLessonAppointment).toBe(true);
    expect(lessonDetail.schedule.headline).toBe('담당 프로 레슨 일정에 따라 예약 이용');
    expect(lessonDetail.policyItems.find((p) => p.key === 'lesson_meta')?.description).toBe(
      '지정 담당 프로와 레슨이 진행됩니다.'
    );

    // 4) 파3 이용권 전용 문구
    const par3Pass: Product = {
      prod_cd: 'STD_PAR3_01',
      prod_nm: '파3 정기권 1개월',
      logic_type: 'PAR3',
      days: 30,
      duration_min: 60,
      standard_price: 200000,
      sale_price: 200000,
    };
    const par3Detail = buildKioskProductDetailSpec(par3Pass, { operationMode: 'STANDARD' });
    expect(par3Detail.policyItems.find((p) => p.key === 'zone')?.value).toBe('파3 전용 코스 이용');
    expect(par3Detail.activationGuide.detail).toContain('파3 코스');
  });

  it('DET-08: [HIGH-01/MEDIUM-04] 배정시간 단축 예외는 우대 대신 차등(amber) 칩으로 표기되고 HOL→공휴일 정규화 및 BALL_DISPENSER PAR3/COMPLEX 정합성이 유지된다', () => {
    // 1) STANDARD 배정시간 단축 (기본 70분 ➔ 평일 야간·주말 60분): 에메랄드 우대 금지, amber 차등 표기
    const reducedStdPass: Product = {
      prod_cd: 'STD_REDUCE_01',
      prod_nm: '정기권 6개월 (70분)',
      logic_type: 'PERIOD',
      days: 180,
      duration_min: 70,
      standard_price: 900000,
      sale_price: 840000,
      access_rules: {
        exception_schedule: [
          { days: ['SAT', 'SUN', 'HOL'], start_time: '00:00', end_time: '23:59', duration_min: 60 },
          { days: ['MON', 'TUE', 'WED', 'THU', 'FRI'], start_time: '18:00', end_time: '23:59', duration_min: 60 },
        ],
      },
    };
    const reducedSummary = buildKioskProductSpecSummary(reducedStdPass, { operationMode: 'STANDARD' });
    const exChip = reducedSummary.restrictionChips.find((c) => c.key === 'exception_duration');
    expect(exChip?.tone).toBe('amber');
    expect(exChip?.label).toBe('시간대별 배정시간 차등');
    expect(reducedSummary.checkoutSummaryLine).toContain('시간대별 배정시간 차등');
    expect(reducedSummary.checkoutSummaryLine).not.toContain('우대');

    // 2) 단일 예외에 'HOL' 포함 + 단축 시 '공휴일' 정규화 및 '⏱️' 아이콘 (영문 'hol'·'✨' 금지)
    const singleHolReduce: Product = {
      prod_cd: 'STD_HOL_REDUCE',
      prod_nm: '정기권 3개월',
      logic_type: 'PERIOD',
      days: 90,
      duration_min: 70,
      standard_price: 450000,
      sale_price: 450000,
      access_rules: {
        exception_schedule: [
          { days: ['SAT', 'SUN', 'HOL'], start_time: '12:00', end_time: '18:00', duration_min: 60 },
        ],
      },
    };
    const holSummary = buildKioskProductSpecSummary(singleHolReduce, { operationMode: 'STANDARD' });
    const holChip = holSummary.restrictionChips.find((c) => c.key === 'exception_duration');
    expect(holChip?.tone).toBe('amber');
    expect(holChip?.icon).toBe('⏱️');
    expect(holChip?.label).toContain('공휴일');
    expect(holChip?.label.toLowerCase()).not.toContain('hol');
    expect(holChip?.label).not.toContain('✨');

    // 3) BALL_DISPENSER 비시간권(PERIOD)은 duration_min 예외 칩·결제요약 문구 미노출
    const dispenserWithDurEx: Product = {
      prod_cd: 'DISP_NO_DUR',
      prod_nm: '볼 정기권 3개월',
      logic_type: 'PERIOD',
      days: 90,
      duration_min: 60,
      standard_price: 400000,
      sale_price: 400000,
      access_rules: {
        daily_limit_count: 4,
        exception_schedule: [
          { days: ['MON', 'TUE', 'WED', 'THU', 'FRI'], start_time: '06:00', end_time: '12:00', duration_min: 90 },
        ],
      },
    };
    const dispSummary = buildKioskProductSpecSummary(dispenserWithDurEx, { operationMode: 'BALL_DISPENSER' });
    expect(dispSummary.restrictionChips.some((c) => c.key === 'exception_duration')).toBe(false);
    expect(dispSummary.checkoutSummaryLine).not.toContain('90분');

    // 4) BALL_DISPENSER 내 PAR3 정기권은 1회 60분 3곳 일치 + ProductShop 카드에서 PAR3/COMPLEX 유형 라벨 정확 표출
    const par3InDispenser: Product = {
      prod_cd: 'DISP_PAR3_1M',
      prod_nm: '파3 정기권 1개월',
      logic_type: 'PAR3',
      days: 30,
      duration_min: 60,
      standard_price: 200000,
      sale_price: 200000,
      sales_channel: 'ALL',
      is_active: true,
    };
    const complexPass: Product = {
      prod_cd: 'DISP_COMPLEX_3M',
      prod_nm: '프리미엄 복합 패키지',
      logic_type: 'COMPLEX',
      days: 90,
      duration_min: 60,
      standard_price: 600000,
      sale_price: 550000,
      sales_channel: 'ALL',
      is_active: true,
    };
    const par3DispSummary = buildKioskProductSpecSummary(par3InDispenser, { operationMode: 'BALL_DISPENSER' });
    expect(par3DispSummary.checkoutSummaryLine).toContain('1회 60분');
    const par3DispDetail = buildKioskProductDetailSpec(par3InDispenser, { operationMode: 'BALL_DISPENSER' });
    expect(par3DispDetail.heroMetrics.some((m) => m.key === 'duration' && m.value === '60분')).toBe(true);

    const shopHtml = renderToStaticMarkup(
      React.createElement(ProductShop, {
        purposeType: 'PURCHASE_PRODUCT',
        operationMode: 'BALL_DISPENSER',
        initialProducts: [par3InDispenser, complexPass],
        onProductSelected: () => {},
        onCancel: () => {},
      })
    );
    expect(shopHtml).toContain('파3 이용권');
    expect(shopHtml).toContain('복합 패키지');
    expect(shopHtml).toContain('1회 60분');
  });

  it('DET-09: [HIGH-02] 여집합 경계값(자정 넘김·100% 덮임·휴무 교집합·기본값 동일 필터·혼합 단축·한글/숫자 요일)을 오표기 없이 산출한다', () => {
    // 1) 자정 넘김(22:00-02:00) 차감 ➔ 여집합은 02:00 ~ 22:00
    const overnightPass: Product = {
      prod_cd: 'EX_OVERNIGHT',
      prod_nm: '심야 단축 정기권',
      logic_type: 'PERIOD',
      days: 30,
      duration_min: 70,
      standard_price: 200000,
      sale_price: 200000,
      access_rules: {
        exception_schedule: [
          {
            days: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN', 'HOL'],
            start_time: '22:00',
            end_time: '02:00',
            duration_min: 60,
          },
        ],
      },
    };
    const overnightDetail = buildKioskProductDetailSpec(overnightPass);
    expect(overnightDetail.exceptionRules[0]?.whenLabel).toContain('02:00 ~ 22:00 (기본)');
    expect(overnightDetail.exceptionRules[0]?.whenLabel).not.toContain('종일');
    // [NEW-M01] 전 7일 + HOL 단일 규칙은 '공휴일'로 오축약되지 않고 시간대만 표기되어야 함
    const overnightSummary = buildKioskProductSpecSummary(overnightPass);
    const overnightChip = overnightSummary.restrictionChips.find((c) => c.key === 'exception_duration');
    expect(overnightChip?.label).toBe('22:00~02:00 60분 배정');
    expect(overnightChip?.label).not.toContain('공휴일');

    // 2) 전 요일·전 시간대 100% 덮임 시 유령 기본 행 미생성
    const fullyCoveredPass: Product = {
      prod_cd: 'EX_FULL_COVER',
      prod_nm: '전시간 차등 정기권',
      logic_type: 'PERIOD',
      days: 30,
      duration_min: 70,
      standard_price: 200000,
      sale_price: 200000,
      access_rules: {
        exception_schedule: [
          { days: ['MON', 'TUE', 'WED', 'THU', 'FRI'], start_time: '00:00', end_time: '23:59', duration_min: 60 },
          { days: ['SAT', 'SUN', 'HOL'], start_time: '00:00', end_time: '23:59', duration_min: 50 },
        ],
      },
    };
    const coveredDetail = buildKioskProductDetailSpec(fullyCoveredPass);
    expect(coveredDetail.exceptionRules.some((r) => r.isDefaultBase)).toBe(false);
    expect(coveredDetail.exceptionRules).toHaveLength(2);

    // 3) weekly_schedule 주말·공휴일 휴무 교집합 ➔ 기본 행에 주말·공휴일 미포함
    const weekdayClosedWeekendPass: Product = {
      prod_cd: 'EX_WK_INTERSECT',
      prod_nm: '평일 전용 볼 정기권',
      logic_type: 'PERIOD',
      days: 30,
      standard_price: 180000,
      sale_price: 180000,
      access_rules: {
        daily_limit_count: 4,
        weekly_schedule: {
          MON: '06:00-23:00',
          TUE: '06:00-23:00',
          WED: '06:00-23:00',
          THU: '06:00-23:00',
          FRI: '06:00-23:00',
          SAT: '00:00-00:00',
          SUN: '00:00-00:00',
        },
        holiday_schedule: '00:00-00:00',
        exception_schedule: [
          { days: ['월', '화', '수', '목', '금'], start_time: '17:00', end_time: '23:00', daily_limit_count: 3 },
        ],
      },
    };
    const wkIntersectDetail = buildKioskProductDetailSpec(weekdayClosedWeekendPass, {
      operationMode: 'BALL_DISPENSER',
    });
    expect(wkIntersectDetail.exceptionRules[0]?.whenLabel).toBe('평일 (월~금) · 06:00 ~ 17:00 (기본)');
    expect(wkIntersectDetail.exceptionRules[1]?.whenLabel).toBe('평일 (월~금) · 17:00 ~ 23:00');

    // 4) 기본값과 동일한 예외 행은 필터링 + 혼합(시간 증가 + 한도 단축) 시 blue 톤 & isReduction=true + 숫자 요일 정규화
    const mixedAndNoopPass: Product = {
      prod_cd: 'EX_MIXED_NOOP',
      prod_nm: '혼합 예외 정기권',
      logic_type: 'PERIOD',
      days: 90,
      duration_min: 60,
      standard_price: 400000,
      sale_price: 400000,
      access_rules: {
        daily_limit_count: 3,
        exception_schedule: [
          // 기본값과 완전 동일 (필터링되어야 함)
          { days: ['MON'], start_time: '06:00', end_time: '12:00', duration_min: 60, daily_limit_count: 3 },
          // 시간은 우대(80분)이지만 1일 한도는 단축(1회) + 숫자 요일 [6, 0]
          { days: [6, 0], start_time: '10:00', end_time: '18:00', duration_min: 80, daily_limit_count: 1 },
        ],
      },
    };
    const mixedDetail = buildKioskProductDetailSpec(mixedAndNoopPass, { operationMode: 'STANDARD' });
    expect(mixedDetail.exceptionRules).toHaveLength(1);
    expect(mixedDetail.exceptionRules[0]?.whenLabel).toBe('주말 (토·일) · 10:00 ~ 18:00');
    expect(mixedDetail.exceptionRules[0]?.isReduction).toBe(true);
    expect(mixedDetail.exceptionSectionTone).toBe('blue');
  });

  it('DET-10: [MEDIUM-01] 0:00-0:00 휴무, Invalid Date 방어, time_slots 객체, 평일전용+공휴일 종일, 전체 휴무 스케줄을 안전하게 처리한다', () => {
    // 1) Invalid Date 방어 (RangeError/NaN 크래시 없이 유효한 KST 오늘 날짜로 안전 폴백)
    const fallbackRange = computeExpectedKioskPassEndDate({
      now: new Date('invalid-date'),
      periodType: 'MONTH',
      periodCount: 1,
    });
    expect(fallbackRange).not.toBeNull();
    expect(fallbackRange?.startDisplay).toMatch(/^\d{4}\.\d{2}\.\d{2}$/);
    expect(fallbackRange?.endDisplay).toMatch(/^\d{4}\.\d{2}\.\d{2}$/);
    expect(fallbackRange?.startDisplay).not.toContain('NaN');

    // 2) time_slots 객체 (평일 제한 + 주말 0:00-0:00 휴무)
    const timeSlotsClosedWeekend: Product = {
      prod_cd: 'TS_CLOSED_WKND',
      prod_nm: '타임슬롯 평일권',
      logic_type: 'PERIOD',
      days: 30,
      standard_price: 150000,
      sale_price: 150000,
      access_rules: {
        time_slots: { weekday: '06:00-14:00', weekend: '0:00-0:00' },
      },
    };
    const tsClosedDetail = buildKioskProductDetailSpec(timeSlotsClosedWeekend);
    expect(tsClosedDetail.schedule.rows).toEqual([
      { dayLabel: '평일 (월~금)', timeLabel: '06:00 ~ 14:00', tone: 'restricted' },
      { dayLabel: '주말 (토·일)', timeLabel: '이용 불가', tone: 'closed' },
    ]);

    // 3) time_slots 객체 (평일 제한 + 주말 종일)
    const timeSlotsAllDayWeekend: Product = {
      prod_cd: 'TS_ALLDAY_WKND',
      prod_nm: '평일 오전 + 주말 종일권',
      logic_type: 'PERIOD',
      days: 30,
      standard_price: 220000,
      sale_price: 220000,
      access_rules: {
        time_slots: { weekday: '06:00-14:00', weekend: '00:00-23:59' },
      },
    };
    const tsAllDayDetail = buildKioskProductDetailSpec(timeSlotsAllDayWeekend);
    expect(tsAllDayDetail.schedule.rows).toEqual([
      { dayLabel: '평일 (월~금)', timeLabel: '06:00 ~ 14:00', tone: 'restricted' },
      { dayLabel: '주말 (토·일)', timeLabel: '종일 이용 가능', tone: 'default' },
    ]);

    // 4) allowed_days 평일 전용 + 명시적 공휴일 종일 허용
    const weekdayPlusHolidayOpen: Product = {
      prod_cd: 'WK_PLUS_HOL',
      prod_nm: '평일·공휴일 이용권',
      logic_type: 'PERIOD',
      days: 30,
      standard_price: 200000,
      sale_price: 200000,
      access_rules: {
        allowed_days: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
        holiday_schedule: '00:00-23:59',
      },
    };
    const wkHolDetail = buildKioskProductDetailSpec(weekdayPlusHolidayOpen);
    expect(wkHolDetail.schedule.rows).toEqual([
      { dayLabel: '평일 (월~금)', timeLabel: '종일 이용 가능', tone: 'default' },
      { dayLabel: '주말 (토·일)', timeLabel: '이용 불가', tone: 'closed' },
      { dayLabel: '공휴일', timeLabel: '종일 이용 가능', tone: 'default' },
    ]);

    // 5) weekly_schedule 전 요일 0:00-0:00 휴무 시 자유이용 오표기 금지
    const allClosedWeekly: Product = {
      prod_cd: 'WK_ALL_CLOSED',
      prod_nm: '일시 중단 회원권',
      logic_type: 'PERIOD',
      days: 30,
      standard_price: 100000,
      sale_price: 100000,
      access_rules: {
        weekly_schedule: {
          MON: '0:00-0:00',
          TUE: '0:00-0:00',
          WED: '0:00-0:00',
          THU: '0:00-0:00',
          FRI: '0:00-0:00',
          SAT: '0:00-0:00',
          SUN: '0:00-0:00',
        },
        holiday_schedule: '0:00-0:00',
      },
    };
    const closedDetail = buildKioskProductDetailSpec(allClosedWeekly);
    expect(closedDetail.schedule.isAllDayEveryDay).toBe(false);
    expect(closedDetail.schedule.badgeLabel).toBe('이용 제한 안내');
    expect(closedDetail.schedule.rows.every((r) => r.tone === 'closed')).toBe(true);
  });

  it('DET-11: [HIGH-03/04, MEDIUM-02/03] 4열 Hero KPI 압축 레이아웃과 ESC 포그라운드 차단·연타 락·QR 할인율·display_nm 계약이 유지된다', () => {
    // 1) 4열 Hero KPI (COMPLEX: 이용기간 + 포함횟수 + 1회이용시간 + 1일한도) ➔ 25px 압축·ellipsis·maxHeight:100%
    const fourHeroComplexPass: Product = {
      prod_cd: 'COMPLEX_4HERO',
      prod_nm: '프리미엄 4종 패키지 6개월',
      logic_type: 'COMPLEX',
      total_count: 20,
      days: 180,
      duration_min: 60,
      standard_price: 900000,
      sale_price: 840000,
      access_rules: { daily_limit_count: 2 },
    };
    const html4 = renderToStaticMarkup(
      React.createElement(MembershipDetailModal, {
        product: fourHeroComplexPass,
        displayName: fourHeroComplexPass.prod_nm,
        standardPrice: 900000,
        finalPrice: 840000,
        hasAnyDiscount: true,
        hasGradeDiscount: false,
        discountRate: 0,
        isForegroundBlocked: true,
        onConfirmCheckout: () => {},
        onClose: () => {},
      })
    );
    expect(html4).toContain('repeat(4, minmax(0, 1fr))');
    expect(html4).toContain('font-size:25px');
    expect(html4).toContain('text-overflow:ellipsis');
    expect(html4).toContain('max-height:100%');

    // 2) 소스 레벨 계약 검증 (ESC 포그라운드 차단, 동기 연타 락, zoom MutationObserver, 채널 가드, QR 할인율·display_nm 통일)
    const srcRoot = path.resolve(__dirname, '../..');
    const modalSrc = fs.readFileSync(path.join(srcRoot, 'components/MembershipDetailModal.tsx'), 'utf8');
    const shopSrc = fs.readFileSync(path.join(srcRoot, 'components/ProductShop.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(srcRoot, 'KioskApp.tsx'), 'utf8');

    expect(modalSrc).toContain('if (typeof window === \'undefined\' || isForegroundBlocked) return;');
    expect(modalSrc).toContain('isSubmittingRef.current');
    expect(modalSrc).toContain('MutationObserver');

    expect(shopSrc).toContain('isForegroundBlocked={Boolean(isForegroundBlocked || warningMessage)}');
    expect(shopSrc).toContain('allProducts.find((p) => p.prod_cd === detailProductCd && nonDailyFilter(p))');
    expect(shopSrc).toContain('if (!isKioskChannelProduct(prod))');

    // KioskApp: 두 ProductShop 호출부 + PaymentTerminal + 단건 구매 계산 모두 QR 쿠폰전용 0% 가드 적용
    const qrGuardMatches = appSrc.match(/authMember\?\.auth_channel === 'QR' && settings\.qrCouponOnlyMode !== false/g) || [];
    expect(qrGuardMatches.length).toBeGreaterThanOrEqual(5);
    expect(appSrc).toContain('selectedProduct.meta_data?.display_nm || selectedProduct.display_nm || selectedProduct.prod_nm');
    expect(appSrc).toContain('line.product.meta_data?.display_nm || line.product.display_nm || line.product.prod_nm');
  });
});
