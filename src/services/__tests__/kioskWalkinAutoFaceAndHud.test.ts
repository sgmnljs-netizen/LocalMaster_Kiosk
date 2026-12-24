import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  shouldAcceptKioskWalkinAutoFace,
  type KioskWalkinAutoFaceGateState,
  type KioskWalkinFaceSignal,
} from '../../utils/kioskFlowPolicy';

const SRC_ROOT = path.resolve(__dirname, '../..');
const readSrc = (rel: string) => fs.readFileSync(path.join(SRC_ROOT, rel), 'utf-8');

describe('파3 줄서기(ShortgameWalkinKiosk) 무터치 자동 안면인식 & 2차 확인 팝업 제거·중앙 HUD 통일', () => {
  const baseGate: KioskWalkinAutoFaceGateState = {
    enabled: true,
    hasAuthenticatedMember: false,
    isAuthModalOpen: false,
    isBusy: false,
    hasIssuedTickets: false,
    boundFaceIp: '192.168.0.108',
    mountedAtMs: 1_000_000,
    lastConsumedSerialNo: 0,
    suppressedUntilMs: 0,
    dismissedMemberNo: null,
    dismissedMemberUntilMs: 0,
    nowMs: 1_005_000,
  };

  const freshSignal: KioskWalkinFaceSignal = {
    memberNo: 'M20260001',
    deviceIp: '192.168.0.108',
    role: 'KIOSK',
    serialNo: 77,
    receivedAtMs: 1_004_500,
  };

  it('SW-AF-01: 파3 진입 이후 도착한 동일 키오스크 단말기의 신규 회원 안면 신호를 수락한다', () => {
    expect(shouldAcceptKioskWalkinAutoFace(freshSignal, baseGate)).toBe(true);
  });

  it('SW-AF-02: 진입 이전(receivedAtMs < mountedAtMs) 잔여 이벤트·중복 시리얼·타 단말기 IP는 차단한다', () => {
    expect(
      shouldAcceptKioskWalkinAutoFace(
        { ...freshSignal, receivedAtMs: 999_999 },
        baseGate
      )
    ).toBe(false);
    expect(
      shouldAcceptKioskWalkinAutoFace(freshSignal, {
        ...baseGate,
        lastConsumedSerialNo: 77,
      })
    ).toBe(false);
    expect(
      shouldAcceptKioskWalkinAutoFace(
        { ...freshSignal, deviceIp: '192.168.0.16' },
        baseGate
      )
    ).toBe(false);
    expect(
      shouldAcceptKioskWalkinAutoFace(
        { ...freshSignal, role: 'POS' },
        { ...baseGate, boundFaceIp: '' }
      )
    ).toBe(false);
  });

  it('SW-AF-03: 이미 인증된 회원·모달 오픈·결제/발권 진행 중·발권 완료·비활성 상태에서는 덮어쓰기를 차단한다', () => {
    expect(
      shouldAcceptKioskWalkinAutoFace(freshSignal, { ...baseGate, enabled: false })
    ).toBe(false);
    expect(
      shouldAcceptKioskWalkinAutoFace(freshSignal, { ...baseGate, hasAuthenticatedMember: true })
    ).toBe(false);
    expect(
      shouldAcceptKioskWalkinAutoFace(freshSignal, { ...baseGate, isAuthModalOpen: true })
    ).toBe(false);
    expect(
      shouldAcceptKioskWalkinAutoFace(freshSignal, { ...baseGate, isBusy: true })
    ).toBe(false);
    expect(
      shouldAcceptKioskWalkinAutoFace(freshSignal, { ...baseGate, hasIssuedTickets: true })
    ).toBe(false);
  });

  it('SW-AF-04: [비회원 전환] 직후 15초 전역 억제 및 30초 동일회원 재인식 억제 쿨다운을 강제한다', () => {
    // 15초 전역 억제 중에는 타 회원도 차단
    expect(
      shouldAcceptKioskWalkinAutoFace(
        { ...freshSignal, memberNo: 'M_OTHER', serialNo: 78 },
        { ...baseGate, suppressedUntilMs: 1_015_000, nowMs: 1_010_000 }
      )
    ).toBe(false);

    // 15초 경과 후 타 회원은 허용되지만, 직전 해제한 동일 회원은 30초까지 계속 차단
    expect(
      shouldAcceptKioskWalkinAutoFace(
        { ...freshSignal, memberNo: 'M_OTHER', serialNo: 79 },
        {
          ...baseGate,
          suppressedUntilMs: 1_015_000,
          dismissedMemberNo: 'M20260001',
          dismissedMemberUntilMs: 1_030_000,
          nowMs: 1_020_000,
        }
      )
    ).toBe(true);
    expect(
      shouldAcceptKioskWalkinAutoFace(
        { ...freshSignal, memberNo: 'M20260001', serialNo: 80 },
        {
          ...baseGate,
          suppressedUntilMs: 1_015_000,
          dismissedMemberNo: 'M20260001',
          dismissedMemberUntilMs: 1_030_000,
          nowMs: 1_020_000,
        }
      )
    ).toBe(false);

    // 30초 경과 후에는 동일 회원도 다시 허용
    expect(
      shouldAcceptKioskWalkinAutoFace(
        { ...freshSignal, memberNo: 'M20260001', serialNo: 81 },
        {
          ...baseGate,
          suppressedUntilMs: 1_015_000,
          dismissedMemberNo: 'M20260001',
          dismissedMemberUntilMs: 1_030_000,
          nowMs: 1_031_000,
        }
      )
    ).toBe(true);
  });

  it('SW-AF-05: ShortgameWalkinKiosk·KioskApp·Par3Allocation이 팝업 제거·중앙 HUD·TR-11 Fail-Closed 계약을 동시에 충족한다', () => {
    const sgSrc = readSrc('components/ShortgameWalkinKiosk.tsx');
    const par3Src = readSrc('components/Par3Allocation.tsx');
    const appSrc = readSrc('KioskApp.tsx');

    // 1) ShortgameWalkinKiosk: 동적 requireConfirmModal(배리어프리만 Fail-Closed 유지 · 데모 오버라이드 영구 금지), autoSubmitPhone8, 중앙 HUD, 무터치 자동인식
    expect(sgSrc).toContain('shouldAcceptKioskWalkinAutoFace');
    expect(sgSrc).toContain('requireConfirmModal={effectiveRequireConfirmModal}');
    expect(sgSrc).toContain('autoSubmitPhone8={effectiveAutoSubmitPhone8}');
    expect(sgSrc).toContain('isBarrierFreeActive ? true : requireConfirmModal');
    expect(sgSrc).not.toContain('isDemoRuntime || isBarrierFreeActive ? true : requireConfirmModal');
    expect(sgSrc).toContain("onAuthCenterHudRef.current?.(`${maskedName} 님`, '안면인식으로 인증되었습니다')");
    expect(sgSrc).toContain("onAuthCenterHud?.(`${maskedName} 님`, '인증되었습니다')");
    expect(sgSrc).toContain('shortgame-change-member-btn');
    expect(sgSrc).toContain('shortgame-switch-guest-btn');

    // 2) KioskApp: PAR3_ALLOCATION · PRODUCT_SHOP 화면에서만 kiosk_face_detected 전달 + authCenterHud PAR3_ALLOCATION 허용
    expect(appSrc).toContain("data.type === 'kiosk_face_detected'");
    expect(appSrc).toContain("activeStep !== 'PAR3_ALLOCATION' && activeStep !== 'PRODUCT_SHOP'");
    expect(appSrc).toContain("(!authMember && step !== 'PAR3_ALLOCATION')");
    expect(appSrc).toContain("onAuthCenterHud={showAuthCenterHud}");

    // 3) Par3Allocation: 레거시 티타임 예약은 TR-11 계약(하드코딩 false 금지)을 보존하면서 ShortgameWalkinKiosk로만 전달
    expect(par3Src).not.toContain('requireConfirmModal={false}');
    expect(par3Src).toContain('kioskFaceDetectedSignal={kioskFaceDetectedSignal}');
  });

  it('SW-AF-06: ShortgameWalkinKiosk 완료 화면(issuedTickets)에서 onVanBusyChange 영구 잠금 데드락을 차단한다', () => {
    const sgSrc = readSrc('components/ShortgameWalkinKiosk.tsx');

    // 완료 상태(issuedTickets !== null)와 카탈로그 로딩(loading)은 VAN 결제 잠금에 포함하지 않음
    expect(sgSrc).toContain('const busy = isIssuing || vanPayment.isProcessing || isPrinting;');
    expect(sgSrc).not.toContain('isPrinting || issuedTickets !== null');

    // 완료 화면 종료 핸들러가 잠금 해제 후 onCancel 호출하며 버튼·카운트다운 양쪽에 연결됨
    expect(sgSrc).toContain('const handleCompleteClose = useCallback(() => {');
    expect(sgSrc).toContain('if (completeCountdown <= 0) {\n      handleCompleteClose();');
    expect(sgSrc).toContain('onClick={handleCompleteClose}');
  });

  it('SW-AF-07: 중원 데모 프리셋(isJungwonDemo)에서만 무터치 안면인식 배너·체험 버튼이 활성화되고 일반 데모는 차단 유지한다', () => {
    const sgSrc = readSrc('components/ShortgameWalkinKiosk.tsx');
    const par3Src = readSrc('components/Par3Allocation.tsx');
    const appSrc = readSrc('KioskApp.tsx');

    // ShortgameWalkinKiosk: 일반 데모 차단 유지 + 중원 데모 허용 + 재체험 버튼 격리
    expect(sgSrc).toContain('(!isDemoRuntime || isJungwonDemo)');
    expect(sgSrc).toContain(
      'isDemoRuntime && isJungwonDemo && !member && isAutoFaceReady && Boolean(onSimulateDemoAutoFace)'
    );
    expect(sgSrc).toContain('data-testid="shortgame-demo-autoface-btn"');

    // Par3Allocation 전달 계약
    expect(par3Src).toContain('onSimulateDemoAutoFace={onSimulateDemoAutoFace}');

    // KioskApp: PRODUCT_SHOP·PAR3_ALLOCATION 중원 데모 격리 및 1.5초 시뮬레이션 (+ 4ee57cd FACE/배리어프리 대칭 게이트 보존)
    expect(appSrc).toContain('if (!isDemoRuntime || !isJungwonDemo || !effectiveFaceTerminalEnabled) return;');
    expect(appSrc).toContain('(!isDemoRuntime || isJungwonDemo) &&');
    expect(appSrc).toContain("settings.authMethods?.FACE !== false &&");
    expect(appSrc).toContain('!isBarrierFreeActive,');
  });
});
