import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'fs';
import path from 'path';
import {
  resolveKioskTapReductionPolicy,
  shouldTriggerKioskApproachWake,
  runGuardedPaymentPreflightAndRoute,
  schedulePhone8AutoSubmit,
  PHONE_AUTO_SUBMIT_DELAY_MS,
} from '../../utils/kioskFlowPolicy';
import {
  DEFAULT_KIOSK_SETTINGS,
  getKioskSettings,
  hydrateKioskDeviceSettingsFromServer,
  normalizeIntroScreenMode,
  normalizeReceiptPrintMode,
  normalizeAllocationSlipPrintMode,
  pushKioskDeviceSettingsToServer,
  resolveEffectiveAuthMode,
  saveKioskSettings,
} from '../../stores/kioskSettings';
import { api } from '../api';
import { kioskEscPosPrinter } from '../printer/escpos_printer';
import {
  AllocationCompleteModal,
  computeAllocationPrintFinalOk,
  shouldAutoPrintAllocationSlip,
} from '../../components/AllocationCompleteModal';
import { PurchaseCompleteModal } from '../../components/PurchaseCompleteModal';
import { DispenserCompleteModal } from '../../components/dispenser/DispenserCompleteModal';
import { ReceiptPrinter } from '../../components/ReceiptPrinter';
import { AssetSelectModal, resolveDefaultSelectedAssetId } from '../../components/AssetSelectModal';
import { IntroScreen } from '../../components/IntroScreen';
import { MemberAuth } from '../../components/MemberAuth';
import { PaymentTerminal } from '../../components/PaymentTerminal';
import { CheckinSelect } from '../../components/CheckinSelect';
import { TeeboxMap } from '../../components/TeeboxMap';
import { LockerExtend } from '../../components/LockerExtend';
import { ProductShop } from '../../components/ProductShop';
import KioskMainDashboard from '../../components/MainPage/KioskMainDashboard';
import type { Bay, Member } from '../api';

const sampleBay: Bay = {
  bay_no: 7,
  bay_name: '7번 타석',
  store_cd: 'S0001',
  floor: '1F',
  floor_no: 1,
  zone_code: 'BAY',
  status: 'AVAILABLE',
  is_active: true,
};

const sampleWaitBay: Bay = {
  ...sampleBay,
  status: 'OCCUPIED',
  minutes_left: 18,
  can_chain_book: true,
};

const sampleMember: Member = {
  member_no: 'M001',
  member_name: '이정섭',
  hp: '010-1234-5678',
  email: '',
  member_grade: 'VIP',
  status_cd: 'ACTIVE',
  auth_channel: 'FACE',
  assets: [
    {
      member_item_id: '101',
      item_name: '3개월 전일 연습권',
      logic_type: 'PERIOD',
      duration_min: 90,
      remain_days: 60,
      allowed_categories: ['BAY'],
    },
  ],
};

describe('⚡ 키오스크 터치 단계 축소 패키지(REQ-1 ~ REQ-6) 통합 단위·계약 검증', () => {
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => storageMap.set(k, String(v)),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear(),
  };

  beforeEach(() => {
    storageMap.clear();
    vi.stubGlobal('__APP_VERSION__', 'test-1.0.0');
    vi.stubGlobal('localStorage', mockLocalStorage);
    vi.stubGlobal('window', {
      location: { hostname: '127.0.0.1', port: '5179', origin: 'http://127.0.0.1:5179', protocol: 'http:', search: '', pathname: '/' },
      localStorage: mockLocalStorage,
      dispatchEvent: () => true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('1. 중앙 정책 해석기 (resolveKioskTapReductionPolicy)', () => {
    it('TR-01: 일반 운영 기본값은 BANNER + 안면 Auto-Wake(단말기 연동 시) + 확인모달 생략 + 단일권 선선택 + 8자리 400ms 자동조회이며 분기창 생략 옵션은 존재하지 않는다', () => {
      const policyWithFace = resolveKioskTapReductionPolicy(DEFAULT_KIOSK_SETTINGS, {
        faceTerminalEnabled: true,
      });
      expect(policyWithFace).toEqual({
        introScreenMode: 'BANNER',
        faceApproachAutoWake: true,
        requireAuthConfirmModal: false,
        autoSelectSingleAsset: true,
        autoSubmitPhone8: true,
        autoSubmitPhoneDelayMs: PHONE_AUTO_SUBMIT_DELAY_MS,
      });
      expect(PHONE_AUTO_SUBMIT_DELAY_MS).toBe(400);

      // 안면 단말기 미도입 매장은 Auto-Wake 자동 비활성화
      const policyNoFace = resolveKioskTapReductionPolicy(DEFAULT_KIOSK_SETTINGS, {
        faceTerminalEnabled: false,
      });
      expect(policyNoFace.faceApproachAutoWake).toBe(false);

      // SKIP 모드에서는 대기화면 자체가 없으므로 Auto-Wake 비활성화
      const policySkip = resolveKioskTapReductionPolicy(
        { introScreenMode: 'SKIP', faceApproachAutoWake: true },
        { faceTerminalEnabled: true }
      );
      expect(policySkip.introScreenMode).toBe('SKIP');
      expect(policySkip.faceApproachAutoWake).toBe(false);
    });

    it('TR-02: 데모 환경(isDemoEnv=true)은 쇼룸 인트로·수동조회를 보호하되 본인확인 팝업 정책은 실매장과 동일하게 일반 단일 퍼널에서 생략하고 민감 퍼널에서만 유지한다', () => {
      const policy = resolveKioskTapReductionPolicy(
        { introScreenMode: 'SKIP', faceApproachAutoWake: true },
        { isDemoEnv: true, faceTerminalEnabled: true }
      );
      expect(policy.introScreenMode).toBe('BANNER');
      expect(policy.faceApproachAutoWake).toBe(false);
      expect(policy.requireAuthConfirmModal).toBe(false);
      expect(policy.autoSubmitPhone8).toBe(false);

      expect(
        resolveKioskTapReductionPolicy(DEFAULT_KIOSK_SETTINGS, {
          isDemoEnv: true,
          isGroupAllocation: true,
        }).requireAuthConfirmModal
      ).toBe(true);
    });

    it('TR-03: 배리어프리(isBarrierFreeActive=true)는 자동 전환 및 Auto-Wake를 해제하고 SKIP 설정만 존중한다', () => {
      const skipPolicy = resolveKioskTapReductionPolicy(
        { introScreenMode: 'SKIP', faceApproachAutoWake: true },
        { isBarrierFreeActive: true, faceTerminalEnabled: true }
      );
      expect(skipPolicy.introScreenMode).toBe('SKIP');
      expect(skipPolicy.faceApproachAutoWake).toBe(false);
      expect(skipPolicy.requireAuthConfirmModal).toBe(true);
      expect(skipPolicy.autoSelectSingleAsset).toBe(false);
      expect(skipPolicy.autoSubmitPhone8).toBe(false);

      const bannerPolicy = resolveKioskTapReductionPolicy(
        { introScreenMode: 'BANNER', faceApproachAutoWake: true },
        { isBarrierFreeActive: true, faceTerminalEnabled: true }
      );
      expect(bannerPolicy.introScreenMode).toBe('BANNER');
      expect(bannerPolicy.faceApproachAutoWake).toBe(false);
    });

    it('TR-04: 동반자 다중배정·파3 민감 직결 퍼널은 Fail-Closed로 2차 본인확인 팝업을 유지하고, 볼배급기형(무차감 Valid 개방)은 2차 팝업을 생략한다', () => {
      expect(
        resolveKioskTapReductionPolicy(DEFAULT_KIOSK_SETTINGS, { isGroupAllocation: true }).requireAuthConfirmModal
      ).toBe(true);
      expect(
        resolveKioskTapReductionPolicy(DEFAULT_KIOSK_SETTINGS, { isDispenserMode: true }).requireAuthConfirmModal
      ).toBe(false);
      expect(
        resolveKioskTapReductionPolicy(DEFAULT_KIOSK_SETTINGS, { isPar3Mode: true }).requireAuthConfirmModal
      ).toBe(true);
    });
  });

  describe('2. 설정 스토어 정규화 및 재인증 강제 모드 (kioskSettings)', () => {
    it('TR-05: normalizeIntroScreenMode는 BANNER/SKIP 외 레거시·비정상 입력을 BANNER로 폴백하고, faceApproachAutoWake 설정 영속화가 정상 동작한다', () => {
      expect(normalizeIntroScreenMode('BANNER')).toBe('BANNER');
      expect(normalizeIntroScreenMode(' skip ')).toBe('SKIP');
      expect(normalizeIntroScreenMode('QUICK_ACTIONS')).toBe('BANNER');
      expect(normalizeIntroScreenMode('INVALID_MODE')).toBe('BANNER');
      expect(normalizeIntroScreenMode(undefined)).toBe('BANNER');

      saveKioskSettings(
        { introScreenMode: 'SKIP', faceApproachAutoWake: false },
        { syncRemote: false }
      );
      const saved = getKioskSettings();
      expect(saved.introScreenMode).toBe('SKIP');
      expect(saved.faceApproachAutoWake).toBe(false);

      // 회원권/일일권 선택 분기창은 필수 화면이므로 설정 모달 및 PracticeSelect에서 생략 옵션이 완전히 제거되어 있어야 한다
      const settingsModalSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/KioskSettingsModal.tsx'),
        'utf-8'
      );
      const practiceSelectSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/PracticeSelect.tsx'),
        'utf-8'
      );
      expect(settingsModalSrc).not.toContain('toggle-skip-decision-modal');
      expect(settingsModalSrc).not.toContain('skipDecisionModal');
      expect(practiceSelectSrc).not.toContain('skipDecisionModal');
    });

    it('TR-06: resolveEffectiveAuthMode는 forceRequestedMode=true 시 preferredAuthMode보다 요청 수단(PHONE_KEYPAD)을 최우선한다', () => {
      const enabled = ['FACE', 'SMART_TAG', 'PHONE_KEYPAD'] as const;
      // 일반 진입: 점주 우선(FACE)이 요청(PHONE_KEYPAD)보다 우선
      expect(resolveEffectiveAuthMode('PHONE_KEYPAD', 'FACE', [...enabled], false)).toBe('FACE');
      // [다른 회원으로 변경] 재인증 진입: 요청(PHONE_KEYPAD)을 최우선 강제
      expect(resolveEffectiveAuthMode('PHONE_KEYPAD', 'FACE', [...enabled], true)).toBe('PHONE_KEYPAD');
      // 단, 비활성화된 수단은 강제 불가 -> 활성 수단으로 폴백
      expect(resolveEffectiveAuthMode('PHONE_KEYPAD', 'FACE', ['FACE', 'SMART_TAG'], true)).toBe('FACE');
    });
  });

  describe('3. 원본 광고 대기화면(Auto-Wake 힌트) & SKIP 지점 배지 (IntroScreen · KioskMainDashboard)', () => {
    it('TR-07: IntroScreen은 원본 풀스크린 광고 대기화면을 유지하고, faceApproachAutoWake=true일 때만 자동 해제 안내 힌트를 표출한다', () => {
      const wakeHtml = renderToStaticMarkup(
        React.createElement(IntroScreen, {
          onStart: () => {},
          storeName: '골포스 강남점',
          bays: [sampleBay],
          faceApproachAutoWake: true,
        })
      );
      expect(wakeHtml).toContain('화면을 터치하여 시작하세요');
      expect(wakeHtml).toContain('data-testid="intro-auto-wake-hint"');
      expect(wakeHtml).not.toContain('data-testid="intro-quick-actions-panel"');

      const manualHtml = renderToStaticMarkup(
        React.createElement(IntroScreen, {
          onStart: () => {},
          storeName: '골포스 강남점',
          bays: [sampleBay],
          faceApproachAutoWake: false,
        })
      );
      expect(manualHtml).toContain('화면을 터치하여 시작하세요');
      expect(manualHtml).not.toContain('data-testid="intro-auto-wake-hint"');
      expect(manualHtml).not.toContain('data-testid="intro-quick-actions-panel"');
    });

    it('TR-08: KioskMainDashboard는 SKIP 모드(showStoreBadge=true, onReturnToIntro=undefined)에서 비클릭 지점 배지를 유지한다', () => {
      const html = renderToStaticMarkup(
        React.createElement(KioskMainDashboard, {
          lang: 'KO',
          bays: [sampleBay],
          storeName: '골포스 서초점',
          showStoreBadge: true,
          onReturnToIntro: undefined,
          onPracticeTeebox: () => {},
          onPar3Allocation: () => {},
          onPurchaseMembership: () => {},
          onMoveBay: () => {},
          onLockerExtend: () => {},
          onSignUp: () => {},
        })
      );
      expect(html).toContain('서초점');
      expect(html).not.toContain('대기화면으로 돌아가기');
    });
  });

  describe('4. 단일 이용권 자동 선선택 안전 가드 (resolveDefaultSelectedAssetId)', () => {
    it('TR-09: 영업 마감 단축 임박 타석 또는 비정수 ID에서는 자동 선택하지 않는다', () => {
      // 영업 마감 30분 전(23:30) 90분 이용권 -> 단축 경고 필요하므로 null
      const nearCloseNow = new Date(2026, 10, 14, 23, 30, 0);
      expect(
        resolveDefaultSelectedAssetId(sampleMember, sampleBay, {
          autoSelectSingleAsset: true,
          prepareMin: 2,
          storeOpenTime: '06:00',
          storeCloseTime: '24:00',
          isStore24h: false,
          now: nearCloseNow,
          todayDigits: '20261114',
        })
      ).toBeNull();

      // 24시간 매장은 동일 시각에도 정상 자동 선선택
      expect(
        resolveDefaultSelectedAssetId(sampleMember, sampleBay, {
          autoSelectSingleAsset: true,
          prepareMin: 2,
          storeOpenTime: '06:00',
          storeCloseTime: '24:00',
          isStore24h: true,
          now: nearCloseNow,
          todayDigits: '20261114',
        })
      ).toBe(101);

      // 비정수 ID는 NaN 방지를 위해 null 반환
      const nonNumericMember: Member = {
        ...sampleMember,
        assets: [{ ...sampleMember.assets![0], member_item_id: 'PASS-ABC' }],
      };
      expect(
        resolveDefaultSelectedAssetId(nonNumericMember, sampleBay, {
          autoSelectSingleAsset: true,
          todayDigits: '20261114',
        })
      ).toBeNull();
    });
  });

  describe('5. 인증 단축·Fail-Closed 및 일일권 직행 버튼 (MemberAuth)', () => {
    it('TR-10: MemberAuth는 onSwitchToDaily 전달 시 즉시/대기 문맥에 맞는 일일권 결제 버튼을 렌더링한다', () => {
      const instantHtml = renderToStaticMarkup(
        React.createElement(MemberAuth, {
          initialAuthMode: 'PHONE_KEYPAD',
          forceInitialAuthMode: true,
          requireConfirmModal: false,
          selectedBayNo: 7,
          selectedBay: sampleBay,
          bays: [sampleBay],
          onAuthSuccess: () => {},
          onCancel: () => {},
          onSwitchToDaily: () => {},
        })
      );
      expect(instantHtml).toContain('data-testid="member-auth-switch-daily-btn"');
      expect(instantHtml).toContain('비회원 · 일일권 바로 결제');

      const waitHtml = renderToStaticMarkup(
        React.createElement(MemberAuth, {
          initialAuthMode: 'PHONE_KEYPAD',
          forceInitialAuthMode: true,
          requireConfirmModal: false,
          selectedBayNo: 7,
          selectedBay: sampleWaitBay,
          bays: [sampleWaitBay],
          onAuthSuccess: () => {},
          onCancel: () => {},
          onSwitchToDaily: () => {},
        })
      );
      expect(waitHtml).toContain('비회원 · 일일권 대기 결제');
    });

    it('TR-11: 외부 민감 호출부(DispenserFlowModal · Par3Allocation)는 requireConfirmModal 기본값(true Fail-Closed)을 훼손하지 않는다', () => {
      const memberAuthSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/MemberAuth.tsx'),
        'utf-8'
      );
      const dispenserSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/dispenser/DispenserFlowModal.tsx'),
        'utf-8'
      );
      const par3Src = fs.readFileSync(
        path.resolve(__dirname, '../../components/Par3Allocation.tsx'),
        'utf-8'
      );

      expect(memberAuthSrc).toContain('requireConfirmModal = true');
      expect(memberAuthSrc).toContain('lastAutoSubmittedPhoneRef.current = effectiveSuffix8');
      expect(memberAuthSrc).toContain('schedulePhone8AutoSubmit(');
      expect(dispenserSrc).not.toContain('requireConfirmModal={false}');
      expect(par3Src).not.toContain('requireConfirmModal={false}');
    });
  });

  describe('6. 비회원 소액 Express 결제 UI & 6개 후속 화면 재인증 탈출구 대칭성', () => {
    it('TR-12: PaymentTerminal은 비회원 5만원 미만 결제 시 Express 컴팩트 뷰를 렌더링하고, 5만원 이상 또는 회원 결제 시 풀 그리드를 유지한다', () => {
      const guestSmallHtml = renderToStaticMarkup(
        React.createElement(PaymentTerminal, {
          productName: '연습타석 일일 60분',
          amount: 20000,
          assignedBayNo: 7,
          onPaymentSuccess: () => {},
          onCancel: () => {},
          onRequestMemberAuth: () => {},
        })
      );
      expect(guestSmallHtml).toContain('data-testid="payment-express-compact-grid"');
      expect(guestSmallHtml).toContain('data-testid="payment-member-auth-btn"');
      expect(guestSmallHtml).toContain('data-testid="start-card-payment-btn"');
      expect(guestSmallHtml).not.toContain('data-testid="installment-selector-panel"');

      const guestLargeHtml = renderToStaticMarkup(
        React.createElement(PaymentTerminal, {
          productName: '연습타석 일일 종일권',
          amount: 60000,
          assignedBayNo: 7,
          onPaymentSuccess: () => {},
          onCancel: () => {},
        })
      );
      expect(guestLargeHtml).toContain('data-testid="payment-full-options-grid"');
      expect(guestLargeHtml).toContain('data-testid="installment-selector-panel"');

      const memberSmallHtml = renderToStaticMarkup(
        React.createElement(PaymentTerminal, {
          productName: '연습타석 일일 60분',
          amount: 20000,
          assignedBayNo: 7,
          memberNo: 'M001',
          memberName: '이정섭',
          onPaymentSuccess: () => {},
          onCancel: () => {},
          onReauthenticate: () => {},
        })
      );
      expect(memberSmallHtml).toContain('data-testid="payment-full-options-grid"');
      expect(memberSmallHtml).toContain('data-testid="payment-reauthenticate-btn"');

      const paymentSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/PaymentTerminal.tsx'),
        'utf-8'
      );
      expect(paymentSrc).toContain('execGenRef');
      expect(paymentSrc).toContain('isMountedRef');
      expect(paymentSrc).not.toContain('autoStartSimpleCardPayment');
    });

    it('TR-13: 본인확인 팝업 생략(안 A) 후속 6개 화면 모두에 [다른 회원으로 변경]/[회원 변경] 재인증 탈출구가 대칭 배치된다', () => {
      const assetHtml = renderToStaticMarkup(
        React.createElement(AssetSelectModal, {
          authMember: sampleMember,
          selectedBayNo: 7,
          bays: [sampleBay],
          lang: 'KO',
          selectedAssetId: 101,
          onSelectAsset: () => {},
          onConfirm: () => {},
          onCancel: () => {},
          onSwitchToDaily: () => {},
          onChangeBay: () => {},
          onReauthenticate: () => {},
        })
      );
      expect(assetHtml).toContain('data-testid="asset-reauthenticate-btn"');

      const checkinHtml = renderToStaticMarkup(
        React.createElement(CheckinSelect, {
          memberNo: 'M001',
          memberName: '이정섭',
          lang: 'KO',
          onCheckinSuccess: () => {},
          onCancel: () => {},
          onReauthenticate: () => {},
        })
      );
      expect(checkinHtml).toContain('data-testid="checkin-reauthenticate-btn"');

      const teeboxHtml = renderToStaticMarkup(
        React.createElement(TeeboxMap, {
          memberNo: 'M001',
          memberName: '이정섭',
          isMoveMode: true,
          lang: 'KO',
          bays: [sampleBay],
          onBaySelected: () => {},
          onCancel: () => {},
          onRefreshBays: () => {},
          onReauthenticate: () => {},
        })
      );
      expect(teeboxHtml).toContain('data-testid="teebox-map-reauthenticate-btn"');

      const lockerHtml = renderToStaticMarkup(
        React.createElement(LockerExtend, {
          memberNo: 'M001',
          memberName: '이정섭',
          lang: 'KO',
          onLockerPaymentTriggered: () => {},
          onCancel: () => {},
          onReauthenticate: () => {},
        })
      );
      expect(lockerHtml).toContain('data-testid="locker-reauthenticate-btn"');

      const shopHtml = renderToStaticMarkup(
        React.createElement(ProductShop, {
          memberNo: 'M001',
          memberName: '이정섭',
          purposeType: 'PURCHASE_PRODUCT',
          onProductSelected: () => {},
          onCancel: () => {},
          onReauthenticate: () => {},
        })
      );
      expect(shopHtml).toContain('data-testid="product-shop-reauthenticate-btn"');
    });
  });

  describe('7. 결제 영수증 선택 출력 (ASK 기본 / AUTO / OFF — 배정표·라카확인증은 기본 자동 출력)', () => {
    it('TR-14: normalizeReceiptPrintMode 정규화 및 설정 영속화가 정상 동작한다', () => {
      expect(DEFAULT_KIOSK_SETTINGS.receiptPrintMode).toBe('ASK');
      expect(normalizeReceiptPrintMode('ask')).toBe('ASK');
      expect(normalizeReceiptPrintMode(' AUTO ')).toBe('AUTO');
      expect(normalizeReceiptPrintMode('off')).toBe('OFF');
      expect(normalizeReceiptPrintMode('UNKNOWN')).toBe('ASK');

      saveKioskSettings({ receiptPrintMode: 'OFF' }, { syncRemote: false });
      expect(getKioskSettings().receiptPrintMode).toBe('OFF');
    });

    it('TR-15: AllocationCompleteModal은 ASK 유료 결제 시에만 [영수증 출력] 버튼을 표출하고, 0원 회원권·AUTO·OFF에서는 단일 확인 버튼을 유지한다', () => {
      saveKioskSettings({ receiptPrintMode: 'ASK' }, { syncRemote: false });
      const paidAskHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          floor: '1F',
          durationMin: 60,
          payAmount: 20000,
          onClose: () => {},
        })
      );
      expect(paidAskHtml).toContain('data-testid="allocation-print-receipt-btn"');
      expect(paidAskHtml).toContain('영수증 출력');

      const freeAskHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          floor: '1F',
          durationMin: 60,
          payAmount: 0,
          onClose: () => {},
        })
      );
      expect(freeAskHtml).not.toContain('data-testid="allocation-print-receipt-btn"');

      saveKioskSettings({ receiptPrintMode: 'AUTO' }, { syncRemote: false });
      const paidAutoHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          floor: '1F',
          durationMin: 60,
          payAmount: 20000,
          onClose: () => {},
        })
      );
      expect(paidAutoHtml).not.toContain('data-testid="allocation-print-receipt-btn"');

      saveKioskSettings({ receiptPrintMode: 'OFF' }, { syncRemote: false });
      const paidOffHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          floor: '1F',
          durationMin: 60,
          payAmount: 20000,
          onClose: () => {},
        })
      );
      expect(paidOffHtml).not.toContain('data-testid="allocation-print-receipt-btn"');
    });

    it('TR-16: PurchaseCompleteModal · DispenserCompleteModal · ReceiptPrinter가 ASK/AUTO/OFF 및 autoPrintReceipt=false별로 영수증 버튼을 대칭 분기한다', () => {
      saveKioskSettings({ receiptPrintMode: 'ASK', autoPrintReceipt: true }, { syncRemote: false });
      const purchaseAskHtml = renderToStaticMarkup(
        React.createElement(PurchaseCompleteModal, {
          purchaseInfo: {
            memberName: '홍길동',
            productName: '1개월 정기권',
            amount: 180000,
            apprNo: '12345678',
            tradeDate: '2026-12-03 15:00:00',
            purchaseType: 'MEMBERSHIP',
          },
          onClose: () => {},
        })
      );
      expect(purchaseAskHtml).toContain('data-testid="purchase-print-receipt-btn"');
      expect(purchaseAskHtml).toContain('영수증 출력');

      const dispenserAskHtml = renderToStaticMarkup(
        React.createElement(DispenserCompleteModal, {
          passInfo: {
            pass_id: 1,
            member_no: 'M001',
            member_name: '홍길동',
            prod_nm: '일일 볼배급권',
            issue_date_kst: '2026-12-03',
            status_cd: 'ACTIVE',
            total_quota: 2,
            used_count: 0,
            remaining_count: 2,
            is_unlimited: false,
            is_daily_temp: true,
          },
          receiptContext: {
            productName: '일일 볼배급권',
            amount: 20000,
            apprNo: '12345678',
          },
          onDone: () => {},
        })
      );
      expect(dispenserAskHtml).toContain('data-testid="dispenser-print-receipt-btn"');

      saveKioskSettings({ receiptPrintMode: 'OFF', autoPrintReceipt: true }, { syncRemote: false });
      const purchaseOffHtml = renderToStaticMarkup(
        React.createElement(PurchaseCompleteModal, {
          purchaseInfo: {
            memberName: '홍길동',
            productName: '1개월 정기권',
            amount: 180000,
            apprNo: '12345678',
            tradeDate: '2026-12-03 15:00:00',
            purchaseType: 'MEMBERSHIP',
          },
          onClose: () => {},
        })
      );
      expect(purchaseOffHtml).not.toContain('data-testid="purchase-print-receipt-btn"');

      const dispenserOffHtml = renderToStaticMarkup(
        React.createElement(DispenserCompleteModal, {
          passInfo: {
            pass_id: 1,
            member_no: 'M001',
            member_name: '홍길동',
            prod_nm: '일일 볼배급권',
            issue_date_kst: '2026-12-03',
            status_cd: 'ACTIVE',
            total_quota: 2,
            used_count: 0,
            remaining_count: 2,
            is_unlimited: false,
            is_daily_temp: true,
          },
          receiptContext: {
            productName: '일일 볼배급권',
            amount: 20000,
            apprNo: '12345678',
          },
          onDone: () => {},
        })
      );
      expect(dispenserOffHtml).not.toContain('data-testid="dispenser-print-receipt-btn"');

      // autoPrintReceipt=false(프린터 미사용) 시 거짓 출력 문구 및 영수증 버튼 일괄 차단
      saveKioskSettings({ receiptPrintMode: 'ASK', autoPrintReceipt: false }, { syncRemote: false });
      const purchasePrinterDisabledHtml = renderToStaticMarkup(
        React.createElement(PurchaseCompleteModal, {
          purchaseInfo: {
            memberName: '홍길동',
            productName: '1개월 정기권',
            amount: 180000,
            apprNo: '12345678',
            tradeDate: '2026-12-03 15:00:00',
            purchaseType: 'MEMBERSHIP',
          },
          onClose: () => {},
        })
      );
      expect(purchasePrinterDisabledHtml).toContain('프린터 미사용 설정');
      expect(purchasePrinterDisabledHtml).not.toContain('data-testid="purchase-print-receipt-btn"');

      const receiptPrinterDisabledHtml = renderToStaticMarkup(
        React.createElement(ReceiptPrinter, {
          receiptData: {
            branchNm: '골포스 서초점',
            bizNo: '123-45-67890',
            tel: '02-0000-0000',
            address: '서울 서초구',
            tradeDate: '2026-12-03 15:00:00',
            apprNo: '12345678',
            prodNm: '파3 9홀',
            partySize: 2,
            totalAmount: 40000,
            resId: 'PAR3-1',
          },
          onClose: () => {},
        })
      );
      expect(receiptPrinterDisabledHtml).toContain('파3 라운딩 결제가 완료되었습니다!');
      expect(receiptPrinterDisabledHtml).not.toContain('data-testid="par3-print-receipt-btn"');

      const dispenserModalSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/dispenser/DispenserCompleteModal.tsx'),
        'utf-8'
      );
      expect(dispenserModalSrc).toContain('if (isPrinting) return;');
      expect(dispenserModalSrc).toContain('setCountdown(20)');
      expect(dispenserModalSrc).toContain('triggerDoneOnce');
    });
  });

  describe('8. 핵심 런타임 행위 검증 (Auto-Wake /ws/kiosk · 좀비 VAN 가드 · 8자리 타이머 · 레거시 하이드레이트)', () => {
    it('TR-17: shouldTriggerKioskApproachWake는 POS PII 이벤트를 차단하고 호기 IP·영업종료·오프라인 가드를 강제한다', () => {
      const baseGate = {
        step: 'INTRO',
        faceApproachAutoWake: true,
        faceTerminalEnabled: true,
        isDemoRuntime: false,
        isNetworkOffline: false,
        isMaintenanceMode: false,
        isKioskActive: true,
        isStoreClosed: false,
        isSettingsOpen: false,
        isAdminPinOpen: false,
        boundFaceIp: '192.168.0.135',
      };

      // 정상 kiosk_approach_wake + 일치하는 IP ➔ 통과
      expect(
        shouldTriggerKioskApproachWake(
          { type: 'kiosk_approach_wake', role: 'KIOSK', device_ip: '192.168.0.135', detected_type: 'MEMBER' },
          baseGate
        )
      ).toBe(true);

      // POS PII 이벤트(FACE_VERIFIED) ➔ 절대 무시
      expect(
        shouldTriggerKioskApproachWake(
          { event_type: 'FACE_VERIFIED', device_ip: '192.168.0.135' },
          baseGate
        )
      ).toBe(false);

      // 타 호기 안면 단말기 IP 접근 ➔ 격리 차단
      expect(
        shouldTriggerKioskApproachWake(
          { type: 'kiosk_approach_wake', role: 'KIOSK', device_ip: '192.168.0.136' },
          baseGate
        )
      ).toBe(false);

      // 영업 종료 / 오프라인 / 점검 / 설정창 오픈 / INTRO 아님 ➔ 모두 차단
      expect(
        shouldTriggerKioskApproachWake({ type: 'kiosk_approach_wake', device_ip: '192.168.0.135' }, { ...baseGate, isStoreClosed: true })
      ).toBe(false);
      expect(
        shouldTriggerKioskApproachWake({ type: 'kiosk_approach_wake', device_ip: '192.168.0.135' }, { ...baseGate, isNetworkOffline: true })
      ).toBe(false);
      expect(
        shouldTriggerKioskApproachWake({ type: 'kiosk_approach_wake', device_ip: '192.168.0.135' }, { ...baseGate, step: 'PAYMENT' })
      ).toBe(false);

      // KioskApp.tsx가 POS PII WS(/v1/face-terminal/ws/events)를 직접 구독하지 않음을 보장
      const kioskAppSrc = fs.readFileSync(
        path.resolve(__dirname, '../../KioskApp.tsx'),
        'utf-8'
      );
      expect(kioskAppSrc).not.toContain('/v1/face-terminal/ws/events/');
      expect(kioskAppSrc).toContain('shouldTriggerKioskApproachWake');
    });

    it('TR-18: api.connectBayWebSocket(/ws/kiosk)는 동일 매장 kiosk_approach_wake를 전달하고 타 매장 신호는 격리한다', () => {
      const createdSockets: Array<{
        url: string;
        readyState: number;
        onmessage: ((ev: { data: string }) => void) | null;
        onopen: (() => void) | null;
        onclose: (() => void) | null;
        onerror: (() => void) | null;
        close: ReturnType<typeof vi.fn>;
        send: ReturnType<typeof vi.fn>;
      }> = [];

      class FakeWebSocket {
        static OPEN = 1;
        url: string;
        readyState = 1;
        onmessage: ((ev: { data: string }) => void) | null = null;
        onopen: (() => void) | null = null;
        onclose: (() => void) | null = null;
        onerror: (() => void) | null = null;
        close = vi.fn();
        send = vi.fn();
        constructor(url: string) {
          this.url = url;
          createdSockets.push(this);
        }
      }

      const originalWs = globalThis.WebSocket;
      (globalThis as unknown as { WebSocket: typeof FakeWebSocket }).WebSocket = FakeWebSocket;
      try {
        saveKioskSettings({ storeCode: 'H01-SE-001', apiUrl: 'http://127.0.0.1:8000/api' }, { syncRemote: false });
        const received: unknown[] = [];
        const cleanup = api.connectBayWebSocket(
          () => {},
          (msg) => received.push(msg)
        );
        try {
          expect(createdSockets.length).toBeGreaterThanOrEqual(1);
          const sock = createdSockets[createdSockets.length - 1];
          expect(sock.url).toContain('/ws/kiosk?');

          // 타 매장 이벤트는 차단
          sock.onmessage?.({
            data: JSON.stringify({
              type: 'kiosk_approach_wake',
              store_cd: 'OTHER_STORE',
              device_ip: '192.168.0.135',
            }),
          });
          expect(received).toHaveLength(0);

          // 동일 매장 이벤트는 정상 수신
          sock.onmessage?.({
            data: JSON.stringify({
              type: 'kiosk_approach_wake',
              event_type: 'KIOSK_APPROACH_WAKE',
              store_cd: 'H01-SE-001',
              role: 'KIOSK',
              device_ip: '192.168.0.135',
              detected_type: 'MEMBER',
            }),
          });
          expect(received).toHaveLength(1);
          expect((received[0] as { type?: string }).type).toBe('kiosk_approach_wake');
        } finally {
          cleanup();
        }
      } finally {
        (globalThis as unknown as { WebSocket: typeof originalWs }).WebSocket = originalWs;
      }
    });

    it('TR-19: runGuardedPaymentPreflightAndRoute는 프리플라이트 reject 중 취소·언마운트 발생 시 좀비 VAN 폴스루를 차단한다', async () => {
      let rejectPreflight!: (err: Error) => void;
      const preflightPromise = new Promise<never>((_resolve, reject) => {
        rejectPreflight = reject;
      });
      const resolveRouteSpy = vi.fn();

      let currentGen = 1;
      const outcomePromise = runGuardedPaymentPreflightAndRoute({
        isCurrent: () => currentGen === 1,
        isSubMerchant: false,
        verifyBackendReady: () => preflightPromise,
        resolveTerminalRoute: resolveRouteSpy,
      });

      // 대기 중 사용자가 [이전 단계]를 눌러 세대 증가 후 프리플라이트가 reject됨
      currentGen = 2;
      rejectPreflight(new Error('network timeout'));

      const outcome = await outcomePromise;
      expect(outcome).toEqual({ status: 'STALE' });
      expect(resolveRouteSpy).not.toHaveBeenCalled();
    });

    it('TR-20: 구세대 지연 응답 및 routeErr reject는 STALE을 반환하여 신세대 뮤텍스와 상태를 오염시키지 않는다', async () => {
      let resolveGen1Preflight!: (val: { ready: boolean }) => void;
      const gen1Preflight = new Promise<{ ready: boolean }>((resolve) => {
        resolveGen1Preflight = resolve;
      });

      let rejectGen2Route!: (err: Error) => void;
      const gen2Route = new Promise<never>((_resolve, reject) => {
        rejectGen2Route = reject;
      });

      let activeGen = 1;
      let isPayRequested = true;

      const gen1Task = runGuardedPaymentPreflightAndRoute({
        isCurrent: () => activeGen === 1,
        isSubMerchant: false,
        verifyBackendReady: () => gen1Preflight,
      }).then((res) => {
        if (res.status === 'BLOCKED') isPayRequested = false;
        return res;
      });

      // 취소 후 신세대(gen=2) 시작
      activeGen = 2;
      isPayRequested = true;
      const gen2Task = runGuardedPaymentPreflightAndRoute({
        isCurrent: () => activeGen === 2,
        isSubMerchant: false,
        resolveTerminalRoute: () => gen2Route,
      }).then((res) => {
        if (res.status === 'BLOCKED') isPayRequested = false;
        return res;
      });

      // gen1이 뒤늦게 완료되어도 STALE 반환, gen2의 isPayRequested=true를 절대 건드리지 않음
      resolveGen1Preflight({ ready: true });
      expect(await gen1Task).toEqual({ status: 'STALE' });
      expect(isPayRequested).toBe(true);

      // gen2도 취소(gen=3)된 뒤 route reject가 와도 STALE 반환하여 신세대 락/오류 상태 무오염
      activeGen = 3;
      rejectGen2Route(new Error('route failed'));
      expect(await gen2Task).toEqual({ status: 'STALE' });
      expect(isPayRequested).toBe(true);
    });

    it('TR-21: schedulePhone8AutoSubmit은 400ms 지연 발화·오타 수정 취소·중복후보 무한루프 차단·수동 취소를 보장한다', () => {
      vi.useFakeTimers();
      try {
        const submitted: string[] = [];
        const lastSubmittedRef = { current: '' };

        // 1) 400ms 전 오타 수정으로 cleanup(cancel) 시 발화하지 않음
        const first = schedulePhone8AutoSubmit({
          enabled: true,
          delayMs: PHONE_AUTO_SUBMIT_DELAY_MS,
          authMode: 'PHONE_KEYPAD',
          suffix8: '12345678',
          isSearching: false,
          isAuthConfirmed: false,
          hasDetectedMember: false,
          duplicateCandidatesCount: 0,
          lastSubmittedRef,
          canStillSubmit: () => true,
          onSubmit: (hp) => submitted.push(hp),
        });
        vi.advanceTimersByTime(250);
        first.cancel();
        vi.advanceTimersByTime(300);
        expect(submitted).toEqual([]);

        // 2) 400ms 경과 시 1회 정확히 발화 및 lastSubmittedRef 기록
        schedulePhone8AutoSubmit({
          enabled: true,
          delayMs: PHONE_AUTO_SUBMIT_DELAY_MS,
          authMode: 'PHONE_KEYPAD',
          suffix8: '12345678',
          isSearching: false,
          isAuthConfirmed: false,
          hasDetectedMember: false,
          duplicateCandidatesCount: 0,
          lastSubmittedRef,
          canStillSubmit: () => true,
          onSubmit: (hp) => submitted.push(hp),
        });
        vi.advanceTimersByTime(400);
        expect(submitted).toEqual(['01012345678']);
        expect(lastSubmittedRef.current).toBe('12345678');

        // 3) 중복후보 닫기 후 동일 번호 재렌더 시 무한 재팝업 차단
        const duplicateRetry = schedulePhone8AutoSubmit({
          enabled: true,
          delayMs: PHONE_AUTO_SUBMIT_DELAY_MS,
          authMode: 'PHONE_KEYPAD',
          suffix8: '12345678',
          isSearching: false,
          isAuthConfirmed: false,
          hasDetectedMember: false,
          duplicateCandidatesCount: 0,
          lastSubmittedRef,
          canStillSubmit: () => true,
          onSubmit: (hp) => submitted.push(hp),
        });
        expect(duplicateRetry.timerId).toBeNull();
        vi.advanceTimersByTime(500);
        expect(submitted).toEqual(['01012345678']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('TR-22: hydrateKioskDeviceSettingsFromServer는 구형 DB의 QUICK_ACTIONS를 로컬 SKIP 대신 BANNER로 정규화한다', async () => {
      saveKioskSettings({ introScreenMode: 'SKIP', storeCode: 'H01-SE-001', apiUrl: 'http://127.0.0.1:8000/api' }, { syncRemote: false });
      expect(getKioskSettings().introScreenMode).toBe('SKIP');

      const originalFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          has_saved_settings: true,
          settings: {
            introScreenMode: 'QUICK_ACTIONS',
            receiptPrintMode: 'ASK',
            faceApproachAutoWake: true,
          },
        }),
      }) as unknown as typeof fetch;

      try {
        const hydrated = await hydrateKioskDeviceSettingsFromServer();
        expect(hydrated?.introScreenMode).toBe('BANNER');
        expect(getKioskSettings().introScreenMode).toBe('BANNER');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('TR-23: [옵션 A] api.scanFace는 matched_via_lookback 메타를 전파하고 MemberAuth는 requireConfirmModal 정책에 따라 일반 퍼널 직행·민감 퍼널 팝업을 유지한다', async () => {
      const originalFetch = globalThis.fetch;
      const getMemberSpy = vi.spyOn(api, 'getMember').mockResolvedValue({ ...sampleMember });

      try {
        // 1) Lookback 매칭 응답 ➔ face_matched_via_lookback: true 메타 보존
        globalThis.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            success: true,
            member_id: 'M001',
            message: 'ok',
            matched_via_lookback: true,
          }),
        }) as unknown as typeof fetch;

        const lbMember = await api.scanFace('192.168.0.135');
        expect(lbMember?.member_no).toBe('M001');
        expect(lbMember?.face_matched_via_lookback).toBe(true);

        // 2) 실시간 신규 촬영 응답 ➔ face_matched_via_lookback 미부여
        globalThis.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            success: true,
            member_id: 'M001',
            message: 'ok',
            matched_via_lookback: false,
          }),
        }) as unknown as typeof fetch;

        const liveMember = await api.scanFace('192.168.0.135');
        expect(liveMember?.member_no).toBe('M001');
        expect(liveMember?.face_matched_via_lookback).toBeUndefined();

        // MemberAuth completeAuth는 requireConfirmModal=false인 일반 타석배정에서 Lookback 중복 2차 팝업을 강제하지 않고 직행
        const memberAuthSrc = fs.readFileSync(
          path.resolve(__dirname, '../../components/MemberAuth.tsx'),
          'utf-8'
        );
        expect(memberAuthSrc).not.toContain('Boolean(resolved.face_matched_via_lookback)');
        expect(memberAuthSrc).toContain('requireConfirmModal || Boolean(options?.forceConfirmModal)');
        expect(memberAuthSrc).toContain('if (effectiveSuffix8.length >= 8) return;');
      } finally {
        getMemberSpy.mockRestore();
        globalThis.fetch = originalFetch;
      }
    });

    it('TR-24: [DEFECT-02/03/04] ReceiptPrinter 0원 파3 배정표 문구 정합·StrictMode 안전 종료·ASK 라카 재출력 분기를 보장한다', () => {
      saveKioskSettings({ receiptPrintMode: 'ASK', autoPrintReceipt: true }, { syncRemote: false });

      // ReceiptPrinter 0원(이용권 전액) + autoPrintReceipt=true/false 문구 및 triggerCloseOnce 분리 검증
      const receiptSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/ReceiptPrinter.tsx'),
        'utf-8'
      );
      expect(receiptSrc).toContain('예약 완료 및 라운딩 배정표 발행!');
      expect(receiptSrc).toContain('triggerCloseOnce');
      expect(receiptSrc).not.toContain('clearInterval(timer);\n          onClose();');

      const purchaseSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/PurchaseCompleteModal.tsx'),
        'utf-8'
      );
      expect(purchaseSrc).toContain('triggerCloseOnce');
      expect(purchaseSrc).not.toContain('clearInterval(timer);\n          onClose();');
      expect(purchaseSrc).toContain("(receiptPrintMode === 'ASK' && !lockerSlipDoneRef.current)");

      const kioskSettingsModalSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/KioskSettingsModal.tsx'),
        'utf-8'
      );
      expect(kioskSettingsModalSrc).toContain('}, [isOpen]);');

      const kioskAppSrc = fs.readFileSync(
        path.resolve(__dirname, '../../KioskApp.tsx'),
        'utf-8'
      );
      expect(kioskAppSrc).toContain('[settings.storeCode, settings.apiUrl, settings.terminalId, settings.deviceKey]');
    });

    it('TR-25: [DEFECT-05] escpos_printer 폴백 경로는 0원 POINT/FREE 결제에서 가짜 신용카드 매출전표 대신 결제 영수증을 생성한다', () => {
      const pointBuf = kioskEscPosPrinter.buildReceiptBuffer({
        storeName: '골포스 서초점',
        receiptNo: 'RC-POINT-1',
        tradeDate: '2026-12-03 22:00:00',
        payAmount: 0,
        payMethod: 'POINT',
        itemName: '1개월 정기권',
        approvalNo: 'POINT-12345678',
      });
      const pointText = new TextDecoder().decode(pointBuf);
      expect(pointText).toContain('[ 결제 영수증 (고객용) ]');
      expect(pointText).toContain('포인트 결제');
      expect(pointText).not.toContain('[ 신용카드 매출전표');
      expect(pointText).not.toContain('신용카드 (****)');

      const freeBuf = kioskEscPosPrinter.buildReceiptBuffer({
        storeName: '골포스 서초점',
        receiptNo: 'RC-FREE-1',
        tradeDate: '2026-12-03 22:00:00',
        payAmount: 0,
        payMethod: 'FREE',
        itemName: '일일 볼배급권',
      });
      const freeText = new TextDecoder().decode(freeBuf);
      expect(freeText).toContain('[ 결제 영수증 (고객용) ]');
      expect(freeText).toContain('무료 / 쿠폰 결제');
      expect(freeText).not.toContain('[ 신용카드 매출전표');
    });

    it('TR-26: [W3][A-1/A-2] PurchaseCompleteModal onAllocateNow 단회·카운트다운 경합 가드 및 Par3 ASK 배정표 재출력 분기를 보장한다', async () => {
      const { resolvePar3RetryLabel, shouldShowPar3SlipRetryButton } = await import(
        '../../components/ReceiptPrinter'
      );

      // 1) Par3 ASK 유료 모드에서 초기 배정표 실패(cardReceiptPrinted=false, slipDone=false) 시 배정표 재출력 버튼 노출 및 안내 문구 일치
      expect(
        shouldShowPar3SlipRetryButton({
          autoPrintReceipt: true,
          hasPrintError: true,
          totalAmount: 35000,
          receiptPrintMode: 'ASK',
          slipDone: false,
        })
      ).toBe(true);
      expect(
        resolvePar3RetryLabel({
          totalAmount: 35000,
          receiptPrintMode: 'ASK',
          includeCardReceipt: false,
          cardReceiptDone: false,
        })
      ).toBe('[배정표 재출력]');

      // 2) Par3 ASK 모드에서 사용자가 [영수증 출력] 클릭 후 카드 영수증 출력 실패 시 안내 문구는 실제 버튼 문구 '[영수증 출력]'과 일치
      expect(
        resolvePar3RetryLabel({
          totalAmount: 35000,
          receiptPrintMode: 'ASK',
          includeCardReceipt: true,
          cardReceiptDone: false,
        })
      ).toBe('[영수증 출력]');

      // 3) Par3 AUTO 유료 모드에서는 기존대로 '[영수증 재출력]' 유지 및 별도 배정표 재출력 중복 버튼 미노출
      expect(
        resolvePar3RetryLabel({
          totalAmount: 35000,
          receiptPrintMode: 'AUTO',
          includeCardReceipt: true,
          cardReceiptDone: false,
        })
      ).toBe('[영수증 재출력]');
      expect(
        shouldShowPar3SlipRetryButton({
          autoPrintReceipt: true,
          hasPrintError: true,
          totalAmount: 35000,
          receiptPrintMode: 'AUTO',
          slipDone: false,
        })
      ).toBe(false);

      // 4) PurchaseCompleteModal onAllocateNow가 hasClosedRef 공유 triggerAllocateOnce로 보호되어 카운트다운 종료·연타 경합 차단
      const purchaseSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/PurchaseCompleteModal.tsx'),
        'utf-8'
      );
      expect(purchaseSrc).toContain('const triggerAllocateOnce = useCallback(');
      expect(purchaseSrc).toContain('onClick={triggerAllocateOnce}');
      expect(purchaseSrc).not.toContain('onClick={onAllocateNow}');
    });

    it('TR-27: allocationSlipPrintMode(AUTO/ASK/OFF) 스토어 정규화·동기화 및 AllocationCompleteModal·ReceiptPrinter·KioskSettingsModal 무간섭 분기를 검증한다', async () => {
      // 1) 스토어 정규화 & 기본값
      expect(DEFAULT_KIOSK_SETTINGS.allocationSlipPrintMode).toBe('AUTO');
      expect(normalizeAllocationSlipPrintMode('auto')).toBe('AUTO');
      expect(normalizeAllocationSlipPrintMode(' ask ')).toBe('ASK');
      expect(normalizeAllocationSlipPrintMode('OFF')).toBe('OFF');
      expect(normalizeAllocationSlipPrintMode('DAILY_ONLY')).toBe('AUTO');
      expect(normalizeAllocationSlipPrintMode(undefined)).toBe('AUTO');

      saveKioskSettings(
        {
          storeCode: 'H01-SE-001',
          apiUrl: 'http://127.0.0.1:8000/api',
          allocationSlipPrintMode: 'OFF',
        },
        { syncRemote: false }
      );
      expect(getKioskSettings().allocationSlipPrintMode).toBe('OFF');

      // push/hydrate 라운드트립 확인
      const originalFetch = globalThis.fetch;
      let capturedPutBody: Record<string, unknown> | null = null;
      globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
        if (init?.method === 'PUT' && typeof init.body === 'string') {
          capturedPutBody = JSON.parse(init.body) as Record<string, unknown>;
          return { ok: true, json: async () => ({}) };
        }
        return {
          ok: true,
          json: async () => ({
            has_saved_settings: true,
            settings: { allocationSlipPrintMode: 'ASK' },
          }),
        };
      }) as unknown as typeof fetch;
      try {
        const pushOk = await pushKioskDeviceSettingsToServer(getKioskSettings());
        expect(pushOk).toBe(true);
        expect(capturedPutBody?.allocation_slip_print_mode).toBe('OFF');

        const hydrated = await hydrateKioskDeviceSettingsFromServer();
        expect(hydrated?.allocationSlipPrintMode).toBe('ASK');
        expect(getKioskSettings().allocationSlipPrintMode).toBe('ASK');
      } finally {
        globalThis.fetch = originalFetch;
      }

      // 2) shouldAutoPrintAllocationSlip 전 조합 검증
      expect(shouldAutoPrintAllocationSlip(undefined, true, 'AUTO')).toBe(true);
      expect(shouldAutoPrintAllocationSlip('PRE_CHECKIN', true, 'AUTO')).toBe(true);
      expect(shouldAutoPrintAllocationSlip('WAITLIST_ASSIGNED', true, 'AUTO')).toBe(true);
      expect(shouldAutoPrintAllocationSlip(undefined, true, 'ASK')).toBe(false);
      expect(shouldAutoPrintAllocationSlip('PRE_CHECKIN', true, 'ASK')).toBe(false);
      expect(shouldAutoPrintAllocationSlip(undefined, true, 'OFF')).toBe(false);
      expect(shouldAutoPrintAllocationSlip('WAITLIST_ASSIGNED', true, 'OFF')).toBe(false);
      // REPRINT는 ASK/OFF에서도 자동 출력, MOVE_BAY는 항상 미출력, autoPrintReceipt=false는 항상 미출력
      expect(shouldAutoPrintAllocationSlip('REPRINT', true, 'ASK')).toBe(true);
      expect(shouldAutoPrintAllocationSlip('REPRINT', true, 'OFF')).toBe(true);
      expect(shouldAutoPrintAllocationSlip('REPRINT', false, 'AUTO')).toBe(false);
      expect(shouldAutoPrintAllocationSlip('MOVE_BAY', true, 'AUTO')).toBe(false);
      expect(shouldAutoPrintAllocationSlip('MOVE_BAY', true, 'ASK')).toBe(false);
      expect(shouldAutoPrintAllocationSlip(undefined, false, 'AUTO')).toBe(false);

      // 3) AllocationCompleteModal SSR 렌더 조합 (AUTO / ASK / OFF × 영수증 AUTO / ASK / OFF)
      saveKioskSettings(
        { autoPrintReceipt: true, allocationSlipPrintMode: 'ASK', receiptPrintMode: 'ASK' },
        { syncRemote: false }
      );
      const paidDualAskHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          floor: '1F',
          durationMin: 60,
          payAmount: 20000,
          onClose: () => {},
        })
      );
      expect(paidDualAskHtml).toContain('data-testid="allocation-print-slip-btn"');
      expect(paidDualAskHtml).toContain('배정표 출력');
      expect(paidDualAskHtml).toContain('data-testid="allocation-print-receipt-btn"');
      expect(paidDualAskHtml).toContain('grid-template-columns:repeat(3, 1fr)');
      expect(paidDualAskHtml).toContain('배정표·영수증 필요 시 아래 버튼을 터치해 주세요');

      // 무료 배정 + 배정표 ASK: 배정표 버튼만 노출, 영수증 버튼 미노출
      const freeAskSlipHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          floor: '1F',
          durationMin: 60,
          payAmount: 0,
          onClose: () => {},
        })
      );
      expect(freeAskSlipHtml).toContain('data-testid="allocation-print-slip-btn"');
      expect(freeAskSlipHtml).not.toContain('data-testid="allocation-print-receipt-btn"');

      // MOVE_BAY + ASK / REPRINT + ASK: 버튼 미노출
      const moveBayAskHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 13,
          oldBayNo: 6,
          durationMin: 35,
          checkinMode: 'MOVE_BAY',
          onClose: () => {},
        })
      );
      expect(moveBayAskHtml).not.toContain('data-testid="allocation-print-slip-btn"');
      expect(moveBayAskHtml).not.toContain('data-testid="allocation-print-status-chip"');

      const reprintAskHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          durationMin: 60,
          checkinMode: 'REPRINT',
          onClose: () => {},
        })
      );
      expect(reprintAskHtml).not.toContain('data-testid="allocation-print-slip-btn"');
      expect(reprintAskHtml).toContain('타석 배정표가 자동 출력 중입니다.');

      // 배정표 OFF + 영수증 OFF: 버튼 및 상단 인쇄 상태 칩 모두 숨김
      saveKioskSettings(
        { autoPrintReceipt: true, allocationSlipPrintMode: 'OFF', receiptPrintMode: 'OFF' },
        { syncRemote: false }
      );
      const paidDualOffHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          durationMin: 60,
          payAmount: 20000,
          onClose: () => {},
        })
      );
      expect(paidDualOffHtml).not.toContain('data-testid="allocation-print-slip-btn"');
      expect(paidDualOffHtml).not.toContain('data-testid="allocation-print-receipt-btn"');
      expect(paidDualOffHtml).not.toContain('data-testid="allocation-print-status-chip"');

      // REPRINT + OFF: 상단 상태 칩과 함께 자동 출력 유지
      const reprintOffHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          durationMin: 60,
          checkinMode: 'REPRINT',
          onClose: () => {},
        })
      );
      expect(reprintOffHtml).toContain('data-testid="allocation-print-status-chip"');
      expect(reprintOffHtml).toContain('타석 배정표가 자동 출력 중입니다.');

      // 배정표 OFF + 영수증 AUTO: 영수증만 자동 출력 중 표시
      saveKioskSettings(
        { autoPrintReceipt: true, allocationSlipPrintMode: 'OFF', receiptPrintMode: 'AUTO' },
        { syncRemote: false }
      );
      const slipOffCardAutoHtml = renderToStaticMarkup(
        React.createElement(AllocationCompleteModal, {
          bayNo: 7,
          durationMin: 60,
          payAmount: 20000,
          onClose: () => {},
        })
      );
      expect(slipOffCardAutoHtml).toContain('영수증이 자동 출력 중입니다.');
      expect(slipOffCardAutoHtml).not.toContain('data-testid="allocation-print-slip-btn"');

      // 4) ReceiptPrinter (파3) SSR 렌더 검증 + shouldShowPar3SlipRetryButton
      const { resolvePar3RetryLabel, shouldShowPar3SlipRetryButton } = await import(
        '../../components/ReceiptPrinter'
      );
      expect(
        shouldShowPar3SlipRetryButton({
          autoPrintReceipt: true,
          hasPrintError: true,
          totalAmount: 35000,
          receiptPrintMode: 'OFF',
          slipDone: false,
          allocationSlipPrintMode: 'ASK',
        })
      ).toBe(false);
      expect(
        shouldShowPar3SlipRetryButton({
          autoPrintReceipt: true,
          hasPrintError: true,
          totalAmount: 35000,
          receiptPrintMode: 'OFF',
          slipDone: false,
          allocationSlipPrintMode: 'OFF',
        })
      ).toBe(false);
      expect(
        resolvePar3RetryLabel({
          totalAmount: 35000,
          receiptPrintMode: 'OFF',
          includeCardReceipt: false,
          cardReceiptDone: false,
          allocationSlipPrintMode: 'ASK',
        })
      ).toBe('[배정표 출력]');
      // 영수증 AUTO + 배정표 ASK 조합에서 배정표 단독 출력 실패 시에도 '[배정표 출력]' 안내 우선
      expect(
        resolvePar3RetryLabel({
          totalAmount: 35000,
          receiptPrintMode: 'AUTO',
          includeCardReceipt: false,
          cardReceiptDone: true,
          allocationSlipPrintMode: 'ASK',
        })
      ).toBe('[배정표 출력]');

      const samplePar3 = {
        branchNm: '골포스 서초점',
        bizNo: '123-45-67890',
        tel: '02-0000-0000',
        address: '서울 서초구',
        tradeDate: '2026-12-25 10:00:00',
        apprNo: '12345678',
        prodNm: '파3 9홀',
        partySize: 2,
        totalAmount: 40000,
        resId: 'PAR3-27',
      };

      saveKioskSettings(
        { autoPrintReceipt: true, allocationSlipPrintMode: 'ASK', receiptPrintMode: 'ASK' },
        { syncRemote: false }
      );
      const par3DualAskHtml = renderToStaticMarkup(
        React.createElement(ReceiptPrinter, { receiptData: samplePar3, onClose: () => {} })
      );
      expect(par3DualAskHtml).toContain('data-testid="par3-print-slip-btn"');
      expect(par3DualAskHtml).toContain('data-testid="par3-print-receipt-btn"');
      expect(par3DualAskHtml).toContain('파3 라운딩 결제가 완료되었습니다!');
      expect(par3DualAskHtml).toContain('배정표 또는 영수증이 필요하시면 아래 버튼을 눌러주세요.');

      saveKioskSettings(
        { autoPrintReceipt: true, allocationSlipPrintMode: 'OFF', receiptPrintMode: 'OFF' },
        { syncRemote: false }
      );
      const par3DualOffHtml = renderToStaticMarkup(
        React.createElement(ReceiptPrinter, { receiptData: samplePar3, onClose: () => {} })
      );
      expect(par3DualOffHtml).not.toContain('data-testid="par3-print-slip-btn"');
      expect(par3DualOffHtml).not.toContain('data-testid="par3-print-receipt-btn"');
      expect(par3DualOffHtml).toContain('data-testid="receipt-printer-barcode"');
      expect(par3DualOffHtml).toContain('아래 바코드 및 예약 내역을 확인해 주세요.');

      // 5) 소스 구조 계약: Way A 독립 ref, [영수증 출력] 교차오염 차단, 5-Tap STANDARD 전용 UI
      const allocSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/AllocationCompleteModal.tsx'),
        'utf-8'
      );
      expect(allocSrc).toContain('shortgameSlipDoneRef');
      expect(allocSrc).toContain("includeSlip: allocationSlipPrintMode === 'AUTO' && !slipDoneRef.current");
      expect(allocSrc).toContain('includeShortgameSlip: false');

      const receiptSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/ReceiptPrinter.tsx'),
        'utf-8'
      );
      expect(receiptSrc).toContain("includeSlip: allocationSlipPrintMode === 'AUTO' && !slipDoneRef.current");
      expect(receiptSrc).toContain('data-testid="par3-print-slip-btn"');

      const settingsModalSrc = fs.readFileSync(
        path.resolve(__dirname, '../../components/KioskSettingsModal.tsx'),
        'utf-8'
      );
      expect(settingsModalSrc).toContain("operationMode !== 'BALL_DISPENSER'");
      expect(settingsModalSrc).toContain('allocation-slip-mode-');
      expect(settingsModalSrc).toContain('allocationSlipPrintMode: formAllocationSlipPrintMode');

      // 6) Way A 숏게임 입장권 출력 실패 은폐 차단: 타석 배정표·카드 영수증이 성공했더라도 shortgameOk=false면 실패 판정
      expect(
        computeAllocationPrintFinalOk({
          cardReceiptOk: true,
          slipOk: true,
          targetShortgame: true,
          shortgameOk: false,
        })
      ).toBe(false);
      expect(
        computeAllocationPrintFinalOk({
          cardReceiptOk: true,
          slipOk: true,
          targetShortgame: false,
          shortgameOk: false,
        })
      ).toBe(true);
      expect(
        computeAllocationPrintFinalOk({
          cardReceiptOk: true,
          slipOk: true,
          targetShortgame: true,
          shortgameOk: true,
        })
      ).toBe(true);
      expect(allocSrc).toContain('computeAllocationPrintFinalOk(');
    });
  });
});
