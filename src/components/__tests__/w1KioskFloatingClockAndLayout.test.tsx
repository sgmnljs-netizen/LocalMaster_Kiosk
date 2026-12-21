import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AllocationCompleteModal } from '../AllocationCompleteModal';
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
});
