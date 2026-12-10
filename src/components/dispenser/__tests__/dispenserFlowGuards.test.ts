import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'fs';
import path from 'path';
import type { Product } from '../../../services/api';
import {
  appendKoreanParticleRo,
  buildDispenserCompleteSpeechText,
  buildDispenserPaymentDetails,
  clearDispenserVoiceGuideCache,
  computeDispenserVoicePlaybackRate,
  DISPENSER_VOICE_SPEED,
  extractDispenserLocationLabelFromMeta,
  filterDailyDispenserProducts,
  isStoreTestMonitoringMode,
  parseDispenserVoiceSpeedHeader,
  preloadDispenserVoiceGuide,
  resolveDailyBasketCount,
  resolveDailyProductPrice,
  resolveDispenserLocationLabel,
} from '../dispenserFlowUtils';
import { DispenserFlowModal } from '../DispenserFlowModal';
import { DispenserCompleteModal } from '../DispenserCompleteModal';
import { DispenserDailyFaceCaptureModal } from '../DispenserDailyFaceCaptureModal';
import { normalizeDispenserSlipPrintMode, saveKioskSettings } from '../../../stores/kioskSettings';
import { buildKioskDispenserSlipPayload } from '../../../utils/kioskSlipPrinter';
import { kioskEscPosPrinter } from '../../../services/printer/escpos_printer';

const storageMap = new Map<string, string>();
(globalThis as unknown as { localStorage: Record<string, unknown> }).localStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => storageMap.set(k, String(v)),
  removeItem: (k: string) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};

describe('[W3][P0-1] 키오스크 볼 배급기 플로우(DispenserFlowModal) 안전 가드 및 순수 로직 검증', () => {
  it('DP-01: 일일권 상품 필터링은 DAILY 로직타입과 일일 카테고리만 추출하고 정기권/락카/레슨을 제외한다', () => {
    const products = [
      { prod_cd: 'P1', prod_nm: '1일 볼 2바구니', logic_type: 'DAILY', category: 'GOLF', sale_price: 15000, standard_price: 18000, total_count: 2 },
      { prod_cd: 'P2', prod_nm: '당일 방문 일일권', logic_type: 'COUNT', category: '일일방문', sale_price: 0, standard_price: 20000, total_count: 3 },
      { prod_cd: 'P3', prod_nm: '3개월 정기권', logic_type: 'PERIOD', category: 'MEMBERSHIP', sale_price: 300000, standard_price: 300000, total_count: 0 },
      { prod_cd: 'P4', prod_nm: '락카 1개월', logic_type: 'LOCKER', category: 'FACILITY', sale_price: 30000, standard_price: 30000, total_count: 0 },
    ] as unknown as Product[];

    const filtered = filterDailyDispenserProducts(products);
    expect(filtered.map((p) => p.prod_cd)).toEqual(['P1', 'P2']);
  });

  it('DP-02: 일일권 단가 및 바구니 횟수 계산은 0원/음수/NaN 경계값에서도 안전하게 폴백한다', () => {
    expect(resolveDailyProductPrice({ sale_price: 15000, standard_price: 18000 })).toBe(15000);
    expect(resolveDailyProductPrice({ sale_price: 0, standard_price: 18000 })).toBe(18000);
    expect(resolveDailyProductPrice({ sale_price: -5000, standard_price: -1000 })).toBe(0);
    expect(resolveDailyBasketCount({ total_count: 3 })).toBe(3);
    expect(resolveDailyBasketCount({ total_count: 0 })).toBe(1);
    expect(resolveDailyBasketCount({ total_count: -4 })).toBe(1);
    expect(resolveDailyBasketCount({ total_count: undefined })).toBe(1);
  });

  it('DP-03: VAN 결제 상세 빌더는 apprNo 누락 시 cardApproval.auth_code/apprNo 순으로 폴백한다', () => {
    const details = buildDispenserPaymentDetails({
      apprNo: '',
      tradeDate: '20261125',
      amount: 15000,
      cardApproval: {
        success: true,
        auth_code: '98765432',
        van_tr_no: 'TR-001',
        card_no_masked: '4579-73**-****-1234',
        issuer_name: '신한카드',
        acquirer_name: '신한카드',
        terminal_id: 'CAT01',
        merchant_no: 'M001',
        installment_months: 0,
      },
    });
    expect(details.approval_no).toBe('98765432');
    expect(details.van_tr_no).toBe('TR-001');
    expect(details.issuer_name).toBe('신한카드');
    expect(details.installment_months).toBe(0);
  });

  it('DP-04: DispenserFlowModal과 DispenserCompleteModal이 기본 2분할 선택 및 완료 안내 UI를 정상 SSR 렌더링한다', () => {
    const flowHtml = renderToStaticMarkup(
      React.createElement(DispenserFlowModal, {
        faceTerminalEnabled: true,
        onExecuteAutoReversal: async () => ({ success: true, message: 'ok' }),
        onClose: () => {},
      })
    );
    expect(flowHtml).toContain('회원 입실 배정');
    expect(flowHtml).toContain('일일권 구매');

    const completeHtml = renderToStaticMarkup(
      React.createElement(DispenserCompleteModal, {
        passInfo: {
          pass_id: 'pass-1',
          store_cd: 'JG001',
          member_no: 'G261125ABCD',
          member_name: '일일방문객(ABCD)',
          prod_nm: '1일 볼 2바구니',
          pass_type: 'DAILY_TEMP',
          issue_date_kst: '2026-11-25',
          total_quota: 2,
          used_count: 0,
          remaining_count: 2,
          status_cd: 'ACTIVE',
        },
        receiptContext: {
          saleId: 'sale-1',
          productName: '1일 볼 2바구니',
          amount: 15000,
          apprNo: '12345678',
        },
        onDone: () => {},
      })
    );
    expect(completeHtml).toContain('입실 배정 완료');
    expect(completeHtml).toContain('일일 고객님, 준비되었습니다');
    expect(completeHtml).not.toContain('일****');
    expect(completeHtml).toContain('오늘 남은 횟수: 2 / 2회');
    expect(completeHtml).toContain('영수증 출력');
  });

  it('DP-05: DispenserFlowModal은 더블서밋 락·생체이미지 메모리 초기화·언마운트 가드·언마운트 무관 자동 망취소 불변식을 유지한다', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../DispenserFlowModal.tsx'),
      'utf-8'
    );
    expect(src).toContain('dailyPaymentSubmittingRef.current');
    expect(src).toContain('issuingItemRef.current');
    expect(src).toContain('mountedRef.current');
    expect(src).toContain('clearDailyBiometricState');
    // 자동 망취소(onExecuteAutoReversal) 호출은 mountedRef 반환보다 먼저 수행되어야 함
    const reversalIdx = src.indexOf('await onExecuteAutoReversal(');
    const catchMountedIdx = src.indexOf('if (!mountedRef.current) return false;', reversalIdx);
    expect(reversalIdx).toBeGreaterThan(0);
    expect(catchMountedIdx).toBeGreaterThan(reversalIdx);
  });

  it('DP-06: [DEFECT-03] DispenserFlowModal이 onVanBusyChange를 PaymentTerminal·PROCESSING·COMPLETE에 연동하고 KioskApp 90초/BUSY 보호를 유지한다', () => {
    const dispenserSrc = fs.readFileSync(
      path.resolve(__dirname, '../DispenserFlowModal.tsx'),
      'utf-8'
    );
    const appSrc = fs.readFileSync(
      path.resolve(__dirname, '../../../KioskApp.tsx'),
      'utf-8'
    );

    expect(dispenserSrc).toContain('onVanBusyChange?: (busy: boolean) => void;');
    expect(dispenserSrc).toContain('onVanBusyChange={onVanBusyChange}');
    expect(dispenserSrc).toContain("if (stage === 'PROCESSING' || stage === 'COMPLETE')");
    expect(dispenserSrc).toContain('onVanBusyChange?.(false);');

    expect(appSrc).toContain('showDispenserFlow\n        ? 90000');
    expect(appSrc).toContain("if (step !== 'PAYMENT' && step !== 'PAR3_ALLOCATION' && !showDispenserFlow)");
    expect(appSrc).toContain('onVanBusyChange={setVanBusyState}');
  });

  it('DP-07: 매장별 볼 배급기 위치 안내 문구(location_label) 정규화·조사 결합·음성 안내 문구 생성이 범용 Zero-Hardcoding으로 동작한다', () => {
    expect(resolveDispenserLocationLabel(undefined)).toBe('볼 배급기');
    expect(resolveDispenserLocationLabel('   ')).toBe('볼 배급기');
    expect(resolveDispenserLocationLabel('1·2층 끝')).toBe('1·2층 끝 볼 배급기');
    expect(resolveDispenserLocationLabel('  1·2층   끝에 위치한 볼 배급기  ')).toBe(
      '1·2층 끝에 위치한 볼 배급기'
    );
    expect(
      extractDispenserLocationLabelFromMeta(
        JSON.stringify({ dispenser: { location_label: '1·2층 끝에 위치한 볼 배급기' } })
      )
    ).toBe('1·2층 끝에 위치한 볼 배급기');
    expect(extractDispenserLocationLabelFromMeta({ dispenser: { location_label: '  ' } })).toBeUndefined();
    expect(extractDispenserLocationLabelFromMeta('not-json')).toBeUndefined();

    expect(appendKoreanParticleRo('볼 배급기')).toBe('볼 배급기로');
    expect(appendKoreanParticleRo('1·2층 끝')).toBe('1·2층 끝으로');
    expect(appendKoreanParticleRo('중앙 홀')).toBe('중앙 홀로');

    expect(
      buildDispenserCompleteSpeechText({
        locationLabel: '1·2층 끝에 위치한 볼 배급기',
        isDailyPurchase: true,
      })
    ).toBe(
      '결제가 완료되었습니다. 1·2층 끝에 위치한 볼 배급기에서 얼굴을 인증하고 볼을 받아 이용해 주세요.'
    );
    expect(
      buildDispenserCompleteSpeechText({
        locationLabel: null,
        isDailyPurchase: false,
      })
    ).toBe('입실 배정이 완료되었습니다. 볼 배급기에서 얼굴을 인증하고 볼을 받아 이용해 주세요.');
  });

  it('DP-08: DispenserCompleteModal이 기본 범용 문구와 매장 커스텀 위치 문구를 동적 렌더링하며, DispenserFlowModal에 결제 전 3단계 동선 배너를 포함한다', () => {
    const basePass = {
      pass_id: 'pass-2',
      store_cd: 'S1438',
      member_no: 'G261210ABCD',
      member_name: '일일방문객',
      prod_nm: '일일권 1 BOX',
      pass_type: 'DAILY_TEMP' as const,
      issue_date_kst: '2026-12-10',
      total_quota: 1,
      used_count: 0,
      remaining_count: 1,
      status_cd: 'ACTIVE' as const,
    };

    const defaultHtml = renderToStaticMarkup(
      React.createElement(DispenserCompleteModal, {
        passInfo: basePass,
        onDone: () => {},
      })
    );
    expect(defaultHtml).toContain('볼 배급기로 이동해 주세요');
    expect(defaultHtml).not.toContain('1·2층');

    const customHtml = renderToStaticMarkup(
      React.createElement(DispenserCompleteModal, {
        passInfo: basePass,
        dispenserLocationLabel: '1·2층 끝에 위치한 볼 배급기',
        isDailyPurchase: true,
        onDone: () => {},
      })
    );
    expect(customHtml).toContain('일일권 결제 · 입실 배정 완료');
    expect(customHtml).toContain('1·2층 끝에 위치한 볼 배급기로 이동해 주세요');
    expect(customHtml).toContain('바구니 올리기');
    expect(customHtml).toContain('얼굴 인증');
    expect(customHtml).toContain('볼 수령 · 자유 타석');

    const flowSrc = fs.readFileSync(path.resolve(__dirname, '../DispenserFlowModal.tsx'), 'utf-8');
    expect(flowSrc).toContain('data-testid="dispenser-daily-usage-guide"');
    expect(flowSrc).not.toContain('1·2층 볼 배급기');
  });

  it('DP-09: [Fail-Closed] monitoring_mode==="TEST" 사전세팅 격리 매장에서만 임시 안면 촬영 건너뛰기 버튼이 노출되며 LIVE/미설정 매장에는 완전 차단된다', () => {
    expect(isStoreTestMonitoringMode({ operation: { monitoring_mode: 'TEST' } })).toBe(true);
    expect(isStoreTestMonitoringMode(JSON.stringify({ operation: { monitoring_mode: 'test' } }))).toBe(true);
    expect(isStoreTestMonitoringMode({ operation: { monitoring_mode: 'LIVE' } })).toBe(false);
    expect(isStoreTestMonitoringMode({ operation: {} })).toBe(false);
    expect(isStoreTestMonitoringMode(undefined)).toBe(false);
    expect(isStoreTestMonitoringMode('invalid-json')).toBe(false);

    const liveHtml = renderToStaticMarkup(
      React.createElement(DispenserDailyFaceCaptureModal, {
        productName: '일일권 1 BOX',
        basketCount: 1,
        price: 10000,
        isTestStoreMode: false,
        onCaptured: () => {},
        onCancel: () => {},
      })
    );
    expect(liveHtml).not.toContain('dispenser-test-skip-face-btn');
    expect(liveHtml).not.toContain('임시 촬영 건너뛰기');

    const defaultHtml = renderToStaticMarkup(
      React.createElement(DispenserDailyFaceCaptureModal, {
        productName: '일일권 1 BOX',
        basketCount: 1,
        price: 10000,
        onCaptured: () => {},
        onCancel: () => {},
      })
    );
    expect(defaultHtml).not.toContain('dispenser-test-skip-face-btn');

    const testHtml = renderToStaticMarkup(
      React.createElement(DispenserDailyFaceCaptureModal, {
        productName: '일일권 1 BOX',
        basketCount: 1,
        price: 10000,
        isTestStoreMode: true,
        onCaptured: () => {},
        onCancel: () => {},
      })
    );
    expect(testHtml).toContain('dispenser-test-skip-face-btn');
    expect(testHtml).toContain('TEST 사전세팅 모드 전용');
    expect(testHtml).toContain('임시 촬영 건너뛰기');
  });

  it('DP-10: 아나운서급 TTS 음원 프리로드(1.2x)가 매장·위치별 캐시를 중복 호출 없이 1회만 요청한다', async () => {
    clearDispenserVoiceGuideCache();
    expect(DISPENSER_VOICE_SPEED).toBe(1.2);

    let fetchCount = 0;
    const fakeFetcher = async (_kind: 'daily' | 'member', speed?: number) => {
      fetchCount += 1;
      expect(speed).toBe(1.2);
      return { blob: new Blob(['RIFF_TEST_WAV'], { type: 'audio/wav' }), speedApplied: 1.2 };
    };

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => 'blob:test-dispenser-wav-1';
    URL.revokeObjectURL = () => {};
    try {
      const ok1 = await preloadDispenserVoiceGuide({
        storeCd: 'S1438',
        kind: 'daily',
        locationLabel: '1·2층 끝에 위치한 볼 배급기',
        fetcher: fakeFetcher,
      });
      const ok2 = await preloadDispenserVoiceGuide({
        storeCd: 'S1438',
        kind: 'daily',
        locationLabel: '1·2층 끝에 위치한 볼 배급기',
        fetcher: fakeFetcher,
      });
      expect(ok1).toBe(true);
      expect(ok2).toBe(true);
      expect(fetchCount).toBe(1);
    } finally {
      clearDispenserVoiceGuideCache();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('DP-11: [이중 배속 차단] CORS 등으로 X-TTS-Speed-Applied 헤더가 누락되어도 이중 가속이 발생하지 않고, 명시적 1.00 응답에서만 1.20x 보정하며 DispenserFlowModal은 본인확인 팝업을 생략한다', () => {
    expect(parseDispenserVoiceSpeedHeader(null, 1.2)).toBe(1.2);
    expect(parseDispenserVoiceSpeedHeader('', 1.2)).toBe(1.2);
    expect(parseDispenserVoiceSpeedHeader('1.20', 1.2)).toBe(1.2);
    expect(parseDispenserVoiceSpeedHeader('1.00', 1.2)).toBe(1.0);

    expect(computeDispenserVoicePlaybackRate(1.2, 1.2)).toBe(1.0);
    expect(computeDispenserVoicePlaybackRate(1.0, 1.2)).toBe(1.2);
    expect(computeDispenserVoicePlaybackRate(NaN, 1.2)).toBe(1.0);
    expect(computeDispenserVoicePlaybackRate(0, 1.2)).toBe(1.0);

    const flowSrc = fs.readFileSync(path.resolve(__dirname, '../DispenserFlowModal.tsx'), 'utf-8');
    expect(flowSrc).toContain('requireConfirmModal = false');
    expect(flowSrc).toContain('requireConfirmModal={requireConfirmModal}');
    expect(flowSrc).toContain('autoSubmitPhone8={autoSubmitPhone8}');
  });

  it('DP-12: [4.6cm 에코 확인표] 볼 배급 확인표 3단 설정 정규화, 바코드 제외 에코 페이로드/ESC-POS 버퍼, 완료 모달 선택·자동 분기 검증', () => {
    expect(normalizeDispenserSlipPrintMode(undefined)).toBe('ALL');
    expect(normalizeDispenserSlipPrintMode('daily_only')).toBe('DAILY_ONLY');
    expect(normalizeDispenserSlipPrintMode('off')).toBe('OFF');
    expect(normalizeDispenserSlipPrintMode('INVALID')).toBe('ALL');

    const storeInfo = {
      store_name: '중계골프연습장',
      biz_no: '123-45-67890',
      ceo_name: '대표',
      tel: '02-000-0000',
      address: '서울 노원구',
    };

    // 1) 정기권 회원 에코 확인표 페이로드 & ESC/POS 버퍼 (바코드 제외)
    const memberPayload = buildKioskDispenserSlipPayload({
      passId: 'p-member-1',
      memberName: '홍길동',
      memberNo: 'M1001',
      productName: '정기권 1개월',
      isDaily: false,
      remainingQuota: 4,
      totalQuota: 4,
      locationLabel: '1·2층 끝에 위치한 볼 배급기',
      storeInfo,
      tradeDt: '2026-12-10 14:35:00',
    });
    expect(memberPayload.pay_method).toBe('ALLOCATION_SLIP');
    expect(memberPayload.barcode_text).toBe('');
    expect(memberPayload.slip_meta?.is_dispenser_slip).toBe(true);
    expect(memberPayload.slip_meta?.is_daily_dispenser).toBe(false);
    expect(memberPayload.slip_meta?.badge_text).toBe('오늘 4 / 4회 가능');
    expect(memberPayload.slip_meta?.location_label).toBe('1·2층 끝에 위치한 볼 배급기');

    const memberBuf = kioskEscPosPrinter.buildReceiptBuffer({
      storeName: memberPayload.store_info.store_name,
      receiptNo: memberPayload.receipt_no,
      tradeDate: memberPayload.trade_dt,
      memberName: memberPayload.member_name,
      memberNo: memberPayload.member_no,
      payMethod: memberPayload.pay_method,
      slipMeta: memberPayload.slip_meta || undefined,
      barcodeText: memberPayload.barcode_text,
      payAmount: 0,
    });
    const memberEscText = new TextDecoder().decode(memberBuf);
    expect(memberEscText).toContain('[ 볼 배 급 입 실 확 인 표 ]');
    expect(memberEscText).toContain('오늘 4 / 4회 가능');
    expect(memberEscText).toContain('위치: 1·2층 끝에 위치한 볼 배급기');
    expect(memberEscText).not.toContain('[게이트출입]');
    // 17칸 히어로는 2x2 확대(0x1d 0x21 0x11) 적용
    const hasDoubleSize = (buf: Uint8Array) =>
      buf.some((b, i) => b === 0x1d && buf[i + 1] === 0x21 && buf[i + 2] === 0x11);
    expect(hasDoubleSize(memberBuf)).toBe(true);

    // H-01: 21칸 초과 긴 일일권 문구(30칸)는 2x2(0x11) 대신 1x2(0x01)로 안전 축소해 42칸 줄바꿈 파손 차단
    const wideDailyPayload = buildKioskDispenserSlipPayload({
      passId: 'p-daily-wide',
      memberName: '일일방문객',
      memberNo: 'G261210W123',
      productName: '일일 볼배급권 프리미엄',
      isDaily: true,
      remainingQuota: Number.NaN,
      totalQuota: Number.NaN,
      locationLabel: '1·2층 끝\n[C][Q] 볼 배급기',
      storeInfo,
      tradeDt: '2026-12-10 14:35:00',
    });
    expect(wideDailyPayload.slip_meta?.badge_text).toBe('일일 볼배급권 프리미엄 (0/0회)');
    expect(wideDailyPayload.slip_meta?.location_label).not.toContain('\n');
    expect(wideDailyPayload.slip_meta?.location_label).not.toContain('[C]');
    const wideDailyBuf = kioskEscPosPrinter.buildReceiptBuffer({
      storeName: wideDailyPayload.store_info.store_name,
      receiptNo: wideDailyPayload.receipt_no,
      tradeDate: wideDailyPayload.trade_dt,
      memberName: wideDailyPayload.member_name,
      memberNo: wideDailyPayload.member_no,
      payMethod: wideDailyPayload.pay_method,
      slipMeta: wideDailyPayload.slip_meta || undefined,
      barcodeText: 'SHOULD_BE_IGNORED',
      payAmount: 0,
    });
    expect(hasDoubleSize(wideDailyBuf)).toBe(false);
    expect(new TextDecoder().decode(wideDailyBuf)).not.toContain('[게이트출입]');

    // H-03 / M-02 / L-01: DispenserCompleteModal mountedRef 가드 및 중복 조회/버튼 방지 확인
    const completeModalSrc = fs.readFileSync(
      path.resolve(__dirname, '../DispenserCompleteModal.tsx'),
      'utf-8'
    );
    expect(completeModalSrc).toContain('if (!mountedRef.current) return;');
    expect(completeModalSrc).toContain('storeInfoPromiseRef');
    expect(completeModalSrc).toContain('hasSlipPrintError && !showManualMemberSlipButton');

    // 2) 일일권 비회원 에코 확인표 페이로드 & ESC/POS 버퍼 (임시번호 안내 포함, 바코드 제외)
    const dailyPayload = buildKioskDispenserSlipPayload({
      passId: 'p-daily-1',
      memberName: '일일방문객(A1B2)',
      memberNo: 'G261210A1B2',
      productName: '일일권 1 BOX',
      isDaily: true,
      remainingQuota: 1,
      totalQuota: 1,
      locationLabel: '1·2층 끝에 위치한 볼 배급기',
      storeInfo,
      tradeDt: '2026-12-10 14:35:00',
    });
    expect(dailyPayload.member_name).toBe('일일방문객');
    expect(dailyPayload.slip_meta?.is_daily_dispenser).toBe(true);
    expect(dailyPayload.slip_meta?.badge_text).toBe('일일권 1 BOX (1/1회)');
    expect(dailyPayload.slip_meta?.extra_note).toContain('임시번호');
    expect(dailyPayload.barcode_text).toBe('');

    // 3) DispenserCompleteModal SSR: DAILY_ONLY 모드에서 회원은 선택 버튼 노출, ALL/OFF에서는 미노출
    const memberPass = {
      pass_id: 'pass-m1',
      store_cd: 'S1438',
      member_no: 'M1001',
      member_name: '홍길동',
      prod_nm: '정기권 1개월',
      pass_type: 'MEMBERSHIP' as const,
      issue_date_kst: '2026-12-10',
      total_quota: 4,
      used_count: 0,
      remaining_count: 4,
      status_cd: 'ACTIVE' as const,
    };
    const globalObj = globalThis as unknown as {
      window?: {
        localStorage: Record<string, unknown>;
        location: { protocol: string; hostname: string; pathname: string };
        addEventListener: () => void;
        removeEventListener: () => void;
        dispatchEvent: () => boolean;
      };
    };
    const prevWindow = globalObj.window;
    globalObj.window = {
      localStorage: (globalThis as unknown as { localStorage: Record<string, unknown> }).localStorage,
      location: { protocol: 'http:', hostname: 'localhost', pathname: '/' },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };
    try {
      saveKioskSettings({ dispenserSlipPrintMode: 'DAILY_ONLY' }, { syncRemote: false });
      const dailyOnlyMemberHtml = renderToStaticMarkup(
        React.createElement(DispenserCompleteModal, {
          passInfo: memberPass,
          isDailyPurchase: false,
          onDone: () => {},
        })
      );
      expect(dailyOnlyMemberHtml).toContain('data-testid="dispenser-print-slip-btn"');
      expect(dailyOnlyMemberHtml).toContain('입실 확인표 출력');

      saveKioskSettings({ dispenserSlipPrintMode: 'ALL' }, { syncRemote: false });
      const allModeMemberHtml = renderToStaticMarkup(
        React.createElement(DispenserCompleteModal, {
          passInfo: memberPass,
          isDailyPurchase: false,
          onDone: () => {},
        })
      );
      expect(allModeMemberHtml).not.toContain('data-testid="dispenser-print-slip-btn"');

      saveKioskSettings({ dispenserSlipPrintMode: 'OFF' }, { syncRemote: false });
      const offModeMemberHtml = renderToStaticMarkup(
        React.createElement(DispenserCompleteModal, {
          passInfo: memberPass,
          isDailyPurchase: false,
          onDone: () => {},
        })
      );
      expect(offModeMemberHtml).not.toContain('data-testid="dispenser-print-slip-btn"');
    } finally {
      saveKioskSettings({ dispenserSlipPrintMode: 'ALL' }, { syncRemote: false });
      if (prevWindow === undefined) {
        delete globalObj.window;
      } else {
        globalObj.window = prevWindow;
      }
    }
  });
});
