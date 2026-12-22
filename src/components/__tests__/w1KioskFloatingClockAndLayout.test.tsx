import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AllocationCompleteModal } from '../AllocationCompleteModal';
import { AssetSelectModal } from '../AssetSelectModal';
import { DailyPassCardFooter } from '../ProductShop';
import { shouldShowKioskModalOverlayClock } from '../KioskLiveClock';

describe('Wave 1: 키오스크 플로팅 모달 현재 시각 계층·중복·충돌 방어', () => {
  it('PAYMENT 전체화면 및 AllocationCompleteModal에서는 전역 modal-overlay-live-clock을 중복/매몰 마운트하지 않는다', () => {
    // PAYMENT는 우상단 헤더 compact 시계가 이미 표시되므로 전역 다크 플로팅 시계 OFF
    expect(
      shouldShowKioskModalOverlayClock({
        step: 'PAYMENT',
        isPracticeBackdrop: false,
        isMainBackdropInert: false,
        feedbackCountdown: null,
        showCompanionModal: false,
      })
    ).toBe(false);

    // PracticeSelect 자체는 decision-modal-live-clock을 직접 렌더하므로 전역 시계 OFF
    expect(
      shouldShowKioskModalOverlayClock({
        step: 'PRACTICE_SELECT',
        isPracticeBackdrop: true,
        isMainBackdropInert: false,
        feedbackCountdown: null,
        showCompanionModal: false,
      })
    ).toBe(false);

    // 타석 선택 후 이용권/일일권 블러 모달에서는 전역 다크 플로팅 시계 ON
    expect(
      shouldShowKioskModalOverlayClock({
        step: 'ASSET_SELECT',
        isPracticeBackdrop: true,
        isMainBackdropInert: false,
        feedbackCountdown: null,
        showCompanionModal: false,
      })
    ).toBe(true);

    // 동반자 모달 및 메인 배경 위 회원인증/회원가입 모달에서는 ON
    expect(
      shouldShowKioskModalOverlayClock({
        step: 'MAIN_DASHBOARD',
        isPracticeBackdrop: false,
        isMainBackdropInert: false,
        feedbackCountdown: null,
        showCompanionModal: true,
      })
    ).toBe(true);

    expect(
      shouldShowKioskModalOverlayClock({
        step: 'MEMBER_AUTH',
        isPracticeBackdrop: false,
        isMainBackdropInert: true,
        feedbackCountdown: null,
        showCompanionModal: false,
      })
    ).toBe(true);

    // 완료 모달 활성(completedAllocationInfo !== null) 시 전역 10020 시계는 매몰되므로 OFF (완료 모달 자체 시계 사용)
    expect(
      shouldShowKioskModalOverlayClock({
        step: 'ASSET_SELECT',
        isPracticeBackdrop: true,
        isMainBackdropInert: false,
        feedbackCountdown: null,
        showCompanionModal: false,
        hasCompletedAllocation: true,
      })
    ).toBe(false);
  });

  it('AllocationCompleteModal은 자체 zIndex 99995 백드롭 내부에 다크 글래스 현재 시각 시계를 직접 렌더링한다', () => {
    const html = renderToStaticMarkup(
      React.createElement(AllocationCompleteModal, {
        bayNo: 7,
        floor: 1,
        durationMin: 60,
        startTime: '16:40',
        endTime: '17:40',
        lang: 'KO',
        onClose: () => {},
      })
    );
    expect(html).toContain('data-testid="allocation-complete-live-clock"');
    expect(html).toContain('data-testid="kiosk-live-clock-dark"');
    expect(html).toContain('padding:84px 24px 132px 24px');
  });

  it('ProductShop 일일권 카드 푸터는 고액 요금(100,000원)·교차 시간대에서도 2단 수직 레이아웃과 whiteSpace nowrap을 유지한다', () => {
    const html = renderToStaticMarkup(
      React.createElement(DailyPassCardFooter, {
        priceFormatted: '100,000',
        hasAnyDiscount: true,
        hasGradeDiscount: true,
        safeStandardPrice: 120000,
        safeDiscountRate: 17,
        gradeName: 'VIP',
        startHhmm: '11:30',
        endHhmm: '12:30',
        isWaitlist: false,
        effectiveDurationMin: 60,
        prepareMin: 3,
      })
    );
    expect(html).toContain('flex-direction:column');
    expect(html).toContain('white-space:nowrap');
    expect(html).toContain('100,000원');
    expect(html).toContain('오전 11:30 ~ 오후 12:30');
    expect(html).toContain('60분 · 준비 3분');
  });

  it('AssetSelectModal 영문(EN) 교차 시간대 확인 CTA는 1008px 시트 폭 내 무잘림 축약 라벨과 축소 폰트를 사용한다', () => {
    const html = renderToStaticMarkup(
      React.createElement(AssetSelectModal, {
        authMember: {
          member_no: 'M001',
          member_name: 'Kim Golf',
          hp: '010-1234-5678',
          assets: [
            {
              member_item_id: '101',
              item_name: 'Morning Pass',
              logic_type: 'PERIOD',
              duration_min: 60,
              start_date: '2026-12-01',
              expiry_date: '2026-12-31',
              remain_days: 10,
              is_assignable: true,
              allowed_categories: ['BAY'],
            },
          ],
        },
        selectedBayNo: 108,
        bays: [
          {
            bay_no: 108,
            bay_name: '108번 타석',
            store_cd: 'H01-SE-001',
            floor: '2F',
            zone_code: 'BAY',
            status: 'OCCUPIED',
            minutes_left: 10,
            next_queue_start_epoch_ms: new Date('2026-12-21T11:30:00+09:00').getTime(),
          },
        ],
        lang: 'EN',
        selectedAssetId: 101,
        prepareMin: 0,
        now: new Date('2026-12-21T11:20:00+09:00'),
        onSelectAsset: () => {},
        onConfirm: () => {},
        onCancel: () => {},
      })
    ).replace(/<!--.*?-->/g, '');
    expect(html).toContain('WAITLIST · 108번 타석 · 11:30 AM ~ 12:30 PM');
    expect(html).not.toContain('Confirm WAITLIST [');
    expect(html).toContain('font-size:22px');
    // 상단 미니 도트 현황판 제거 후 단일 모달 정중앙 골든존 배치 확인
    expect(html).not.toContain('data-testid="kiosk-bay-dot-minimap"');
  });

  it('AssetSelectModal 국문(KO) 일반 시간대(15자) 확정 CTA는 38px 초대형으로 유지되고 교차 시간대(18자+)만 32px로 축소된다', () => {
    const baseMember = {
      member_no: 'M001',
      member_name: '이준섭',
      hp: '010-1234-5678',
      assets: [
        {
          member_item_id: '101',
          item_name: '프리미엄 6개월',
          logic_type: 'PERIOD',
          duration_min: 60,
          start_date: '2026-10-19',
          expiry_date: '2027-04-22',
          remain_days: 122,
          is_assignable: true,
          allowed_categories: ['BAY'],
        },
      ],
    };
    const baseBay = [
      {
        bay_no: 3,
        bay_name: '3번 타석',
        store_cd: 'H01-SE-001',
        floor: '1F',
        zone_code: 'BAY',
        status: 'AVAILABLE',
      },
    ];
    const samePeriodHtml = renderToStaticMarkup(
      React.createElement(AssetSelectModal, {
        authMember: baseMember,
        selectedBayNo: 3,
        bays: baseBay,
        lang: 'KO',
        selectedAssetId: 101,
        prepareMin: 2,
        now: new Date('2026-12-22T09:58:00+09:00'),
        onSelectAsset: () => {},
        onConfirm: () => {},
        onCancel: () => {},
      })
    ).replace(/<!--.*?-->/g, '');
    expect(samePeriodHtml).toContain('03번 타석 · 오전 9:58 ~ 11:00 즉시 배정');
    expect(samePeriodHtml).toContain('font-size:38px');
    expect(samePeriodHtml).toContain('font-size:42px');

    const crossPeriodHtml = renderToStaticMarkup(
      React.createElement(AssetSelectModal, {
        authMember: baseMember,
        selectedBayNo: 3,
        bays: baseBay,
        lang: 'KO',
        selectedAssetId: 101,
        prepareMin: 2,
        now: new Date('2026-12-22T11:30:00+09:00'),
        onSelectAsset: () => {},
        onConfirm: () => {},
        onCancel: () => {},
      })
    ).replace(/<!--.*?-->/g, '');
    expect(crossPeriodHtml).toContain('03번 타석 · 오전 11:30 ~ 오후 12:32 즉시 배정');
    expect(crossPeriodHtml).toContain('font-size:32px');
  });
});
