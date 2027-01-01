import React, { useCallback, useEffect, useRef, useState } from 'react';
import { maskDisplayName } from '../../utils/masking';
import { TimeMaster } from '../../utils/timeMaster';
import { formatKioskCoupleBadge } from '../../utils/couplePassBadge';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CreditCard,
  Loader2,
  MapPin,
  Ticket,
  UserCheck,
  X,
} from 'lucide-react';
import {
  api,
  type DispenserEligibleItem,
  type DispenserPassSummary,
  type Member,
  type Product,
} from '../../services/api';
import type { CardApprovalResult } from '../../services/van/van_types';
import { PaymentOutboxManager } from '../../services/paymentResilience';
import { getKioskSettings } from '../../stores/kioskSettings';
import { MemberAuth, type AuthMode } from '../MemberAuth';
import { PaymentTerminal } from '../PaymentTerminal';
import { DispenserDailyFaceCaptureModal } from './DispenserDailyFaceCaptureModal';
import { DispenserCompleteModal, type DispenserReceiptContext } from './DispenserCompleteModal';
import {
  buildDispenserPaymentDetails,
  filterDailyDispenserProducts,
  resolveDailyBasketCount,
  resolveDailyProductPrice,
  resolveDispenserLocationLabel,
} from './dispenserFlowUtils';

export interface DispenserFlowModalProps {
  faceTerminalEnabled: boolean;
  dispenserLocationLabel?: string | null;
  /** true: StoreInfo.meta_data.operation.monitoring_mode === 'TEST'(사무실 사전세팅 격리 매장) 전용 — LIVE 전환 시 자동 false */
  isTestStoreMode?: boolean;
  /** false(기본·T-B01 현행 유지): 현장 1-Tap 입실 UX를 위해 인증 직후 본인확인 팝업 생략 (다중 동명이인/중복 후보만 MemberAuth 선택 목록 노출) */
  requireConfirmModal?: boolean;
  autoSubmitPhone8?: boolean;
  autoSubmitPhoneDelayMs?: number;
  enabledAuthModes?: AuthMode[];
  defaultAuthMode?: AuthMode;
  storeOpenTime?: string | null;
  storeCloseTime?: string | null;
  isStore24h?: boolean;
  /** true: KioskSettingsModal·AdminPinModal·ErrorModal·무조작 경고 등 상위 오버레이 활성 시 배경 Escape 닫힘 차단 (M-06) */
  isForegroundBlocked?: boolean;
  onVanBusyChange?: (busy: boolean) => void;
  onExecuteAutoReversal: (
    cardApproval: CardApprovalResult | undefined,
    amount: number,
    reason: string,
    overrideMeta?: { vatYn?: string | null; prodCd?: string | null }
  ) => Promise<{ success: boolean; message: string }>;
  onClose: () => void;
}

type FlowStage =
  | 'CHOICE'
  | 'MEMBER_AUTH'
  | 'ASSET_SELECT'
  | 'DAILY_PRODUCT_SELECT'
  | 'DAILY_FACE_CAPTURE'
  | 'DAILY_PAYMENT'
  | 'PROCESSING'
  | 'COMPLETE'
  | 'ERROR';

export const DispenserFlowModal: React.FC<DispenserFlowModalProps> = ({
  faceTerminalEnabled,
  dispenserLocationLabel = null,
  isTestStoreMode = false,
  requireConfirmModal = false,
  autoSubmitPhone8 = true,
  autoSubmitPhoneDelayMs = 400,
  enabledAuthModes,
  defaultAuthMode,
  storeOpenTime,
  storeCloseTime,
  isStore24h,
  isForegroundBlocked = false,
  onVanBusyChange,
  onExecuteAutoReversal,
  onClose,
}) => {
  const locationPhrase = resolveDispenserLocationLabel(dispenserLocationLabel);
  const [stage, setStage] = useState<FlowStage>('CHOICE');
  const [authMember, setAuthMember] = useState<Member | null>(null);
  const [eligibleItems, setEligibleItems] = useState<DispenserEligibleItem[]>([]);
  const [dailyProducts, setDailyProducts] = useState<Product[]>([]);
  const [selectedDailyProduct, setSelectedDailyProduct] = useState<Product | null>(null);
  const [capturedFaceB64, setCapturedFaceB64] = useState<string>('');
  const [completedPass, setCompletedPass] = useState<DispenserPassSummary | null>(null);
  const [completedReceipt, setCompletedReceipt] = useState<DispenserReceiptContext | null>(null);
  const [isReusedPass, setIsReusedPass] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>('');
  // Why: 백엔드 커밋 완료(success:true, pass 누락) 또는 자동 망취소 실패 후 ERROR 화면에서
  //      [다시 선택]/[←] 재결제로 2차 과금이 발생하는 사고를 원천 차단한다.
  const [blockRetryAfterError, setBlockRetryAfterError] = useState<boolean>(false);
  const [loadingText, setLoadingText] = useState<string>('처리 중입니다...');

  const preloadDailyPromiseRef = useRef<Promise<Product[]> | null>(null);
  const preloadedDailyProductsRef = useRef<Product[] | null>(null);
  const preloadedDailyYmdRef = useRef<string>('');
  const mountedRef = useRef<boolean>(true);
  const stageRef = useRef<FlowStage>('CHOICE');
  const issuingItemRef = useRef<boolean>(false);
  const loadingDailyRef = useRef<boolean>(false);
  const stageGenRef = useRef<number>(0);
  const dailyPaymentSubmittingRef = useRef<boolean>(false);

  const transitionStage = useCallback((next: FlowStage) => {
    stageGenRef.current += 1;
    stageRef.current = next;
    setStage(next);
  }, []);

  const clearDailyBiometricState = useCallback(() => {
    setCapturedFaceB64('');
    setSelectedDailyProduct(null);
  }, []);

  const resetToChoice = useCallback(() => {
    clearDailyBiometricState();
    setAuthMember(null);
    setEligibleItems([]);
    setErrorMessage('');
    transitionStage('CHOICE');
  }, [clearDailyBiometricState, transitionStage]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onVanBusyChange?.(false);
    };
  }, [onVanBusyChange]);

  // 🛡️ [DEFECT-03] 볼배급 일일권 카드 결제 승인 후 등록·망취소(PROCESSING) 및 완료 영수증 출력(COMPLETE) 중 전역 무조작 타이머 강제 종료 차단
  useEffect(() => {
    if (!onVanBusyChange) return;
    if (stage === 'PROCESSING' || stage === 'COMPLETE') {
      onVanBusyChange(true);
    } else if (stage !== 'DAILY_PAYMENT') {
      onVanBusyChange(false);
    }
  }, [stage, onVanBusyChange]);

  const fetchFilteredDailyProducts = useCallback(async (): Promise<Product[]> => {
    const allProducts = await api.getProducts();
    return filterDailyDispenserProducts(allProducts);
  }, []);

  // 2분할 모달이 열리자마자 일일권 상품 목록 백그라운드 프리로드 -> [일일권 구매] 클릭 시 0ms 즉시 표시
  useEffect(() => {
    let active = true;
    const req = fetchFilteredDailyProducts()
      .then((list) => {
        if (active) {
          preloadedDailyProductsRef.current = list;
          preloadedDailyYmdRef.current = TimeMaster.getKstYmd(TimeMaster.getSyncedDate());
        }
        return list;
      })
      .catch(() => {
        preloadDailyPromiseRef.current = null;
        return [] as Product[];
      });
    preloadDailyPromiseRef.current = req;
    return () => {
      active = false;
    };
  }, [fetchFilteredDailyProducts]);

  const loadDailyProducts = useCallback(async () => {
    if (loadingDailyRef.current) return;
    clearDailyBiometricState();
    const nowSynced = TimeMaster.getSyncedDate();
    const todayYmd = TimeMaster.getKstYmd(nowSynced);
    const cached = preloadedDailyProductsRef.current;
    // Why(H-12): 자정 경과 또는 판매기간 만료 시 프리로드 캐시를 그대로 재사용하지 않고 당일 기준 재평가·재조회한다.
    if (cached && cached.length > 0 && preloadedDailyYmdRef.current === todayYmd) {
      const stillValid = filterDailyDispenserProducts(cached, nowSynced);
      if (stillValid.length > 0) {
        preloadedDailyProductsRef.current = stillValid;
        setDailyProducts(stillValid);
        transitionStage('DAILY_PRODUCT_SELECT');
        return;
      }
      preloadedDailyProductsRef.current = null;
    }

    loadingDailyRef.current = true;
    setLoadingText('일일권 상품을 불러오는 중입니다...');
    transitionStage('PROCESSING');
    const myGen = stageGenRef.current;
    try {
      const inflight = preloadDailyPromiseRef.current;
      let filtered = inflight ? await inflight : await fetchFilteredDailyProducts();
      if (filtered.length === 0 && inflight) {
        filtered = await fetchFilteredDailyProducts();
      }
      if (!mountedRef.current || stageGenRef.current !== myGen) return;
      if (filtered.length === 0) {
        void api.writeKioskLog('DISPENSER_DAILY_LOAD_EMPTY', '일일권 상품 목록 0건 (등록된 일일권 없음)');
        setErrorMessage('현재 키오스크에 등록된 일일권 상품이 없습니다. 카운터에 문의해 주세요.');
        transitionStage('ERROR');
        return;
      }
      preloadedDailyProductsRef.current = filtered;
      preloadedDailyYmdRef.current = TimeMaster.getKstYmd(TimeMaster.getSyncedDate());
      setDailyProducts(filtered);
      transitionStage('DAILY_PRODUCT_SELECT');
    } catch (err) {
      if (!mountedRef.current || stageGenRef.current !== myGen) return;
      const msg = err instanceof Error ? err.message : '일일권 상품 목록을 불러오지 못했습니다.';
      void api.writeKioskLog('DISPENSER_DAILY_LOAD_FAIL', `일일권 상품 목록 조회 실패: ${msg}`);
      setErrorMessage(msg);
      transitionStage('ERROR');
    } finally {
      loadingDailyRef.current = false;
    }
  }, [clearDailyBiometricState, fetchFilteredDailyProducts, transitionStage]);

  const issueForItem = useCallback(async (memberNo: string, itemId?: number) => {
    if (issuingItemRef.current) return;
    issuingItemRef.current = true;
    setLoadingText(`${locationPhrase} 입실 배정을 진행하고 있습니다...`);
    transitionStage('PROCESSING');
    const myGen = stageGenRef.current;
    try {
      const res = await api.issueDispenserPass(memberNo, itemId);
      if (!mountedRef.current || stageGenRef.current !== myGen) return;
      if (res.pass) {
        setCompletedPass(res.pass);
        setCompletedReceipt(null);
        setIsReusedPass(Boolean(res.reused));
        transitionStage('COMPLETE');
      } else {
        void api.writeKioskLog('DISPENSER_ISSUE_EMPTY', `배급권 응답 데이터 누락 (item_id=${itemId ?? '-'})`, memberNo);
        setErrorMessage('배급권 응답 데이터가 비어 있습니다. 카운터에 문의해 주세요.');
        transitionStage('ERROR');
      }
    } catch (err) {
      if (!mountedRef.current || stageGenRef.current !== myGen) return;
      const msg = err instanceof Error ? err.message : '볼 배급권 발급에 실패했습니다.';
      void api.writeKioskLog('DISPENSER_ISSUE_FAIL', `회원권 입실 배정 실패 (item_id=${itemId ?? '-'}): ${msg}`, memberNo);
      setErrorMessage(msg);
      transitionStage('ERROR');
    } finally {
      issuingItemRef.current = false;
    }
  }, [locationPhrase, transitionStage]);

  const handleMemberAuthSuccess = useCallback(
    async (member: Member) => {
      // Why([B-01]): 현재 단계가 MEMBER_AUTH가 아니면(이미 [돌아가기] 후 일일권 등 타 단계 진입)
      // 지연 도착한 이전 회원의 인증 콜백을 즉시 무시해 타인 계정 배급권 오발급·화면 납치를 차단한다.
      if (!mountedRef.current || stageRef.current !== 'MEMBER_AUTH' || issuingItemRef.current) return;
      setAuthMember(member);
      setLoadingText('보유 중인 골프 이용권을 확인하고 있습니다...');
      transitionStage('PROCESSING');
      const myGen = stageGenRef.current;
      try {
        const res = await api.getDispenserEligibleItems(member.member_no);
        if (!mountedRef.current || stageGenRef.current !== myGen) return;
        // Why([H-04]): qrCouponOnlyMode=true 매장에서는 QR 인증 시 개인 정기권(MEMBERSHIP)을 차단하고 쿠폰/횟수권만 허용한다.
        const isQrCouponOnly =
          member.auth_channel === 'QR' && getKioskSettings().qrCouponOnlyMode !== false;
        const filteredItems = isQrCouponOnly
          ? res.items.filter((it) => String(it.pass_type || '').trim().toUpperCase() !== 'MEMBERSHIP')
          : res.items;
        const blockedByQrPolicy = isQrCouponOnly && res.items.length > 0 && filteredItems.length === 0;
        if (filteredItems.length === 0) {
          void api.writeKioskLog(
            blockedByQrPolicy ? 'DISPENSER_QR_PERIOD_BLOCKED' : 'DISPENSER_NO_ELIGIBLE_ITEM',
            blockedByQrPolicy
              ? 'QR 인증 개인 정기권 배급 차단 (qrCouponOnlyMode)'
              : '볼 배급 적격 이용권 없음',
            member.member_no
          );
          setErrorMessage(
            blockedByQrPolicy
              ? 'QR 인증은 쿠폰(횟수권) 전용입니다.\n본인 전용 일반 정기권은 [AI 안면인식] 또는 [전화번호]로 인증해 주세요.'
              : `${locationPhrase}에 사용할 수 있는 유효한 골프 이용권이 없습니다.\n(기간 만료·휴회·잔여 소진 또는 이용 불가 구역 전용권)`
          );
          transitionStage('ERROR');
          return;
        }
        if (filteredItems.length === 1) {
          await issueForItem(member.member_no, filteredItems[0].item_id);
          return;
        }
        setEligibleItems(filteredItems);
        transitionStage('ASSET_SELECT');
      } catch (err) {
        if (!mountedRef.current || stageGenRef.current !== myGen) return;
        const msg = err instanceof Error ? err.message : '이용권 조회 중 오류가 발생했습니다.';
        void api.writeKioskLog('DISPENSER_ELIGIBLE_FAIL', `적격 이용권 조회 실패: ${msg}`, member.member_no);
        setErrorMessage(msg);
        transitionStage('ERROR');
      }
    },
    [issueForItem, locationPhrase, transitionStage]
  );

  const handleDailyPaymentSuccess = useCallback(
    async (payResult?: {
      apprNo: string;
      tradeDate: string;
      amount: number;
      installmentMonths?: number;
      cardApproval?: CardApprovalResult;
    }) => {
      if (dailyPaymentSubmittingRef.current) return false;
      dailyPaymentSubmittingRef.current = true;
      const activeWalAuthCode = String(
        payResult?.apprNo || payResult?.cardApproval?.auth_code || payResult?.cardApproval?.apprNo || ''
      ).trim();
      const releaseActiveWal = activeWalAuthCode
        ? PaymentOutboxManager.markWalActive(activeWalAuthCode, api.getStoreCd())
        : () => {};
      try {
      if (!selectedDailyProduct || !capturedFaceB64) {
        // Why(SF-M06): VAN 카드 승인 완료 직후 상품/안면 버퍼가 비정상 유실된 경우에도 미매칭 결제를 남기지 않도록
        // dailyPaymentSubmittingRef 뮤텍스 및 예외 격리 하에서 자동 망취소·감사 로그를 즉시 완료한다.
        let reversalSuffix = '';
        if (payResult?.cardApproval) {
          onVanBusyChange?.(true);
          const apprCode =
            payResult.apprNo ||
            payResult.cardApproval.auth_code ||
            payResult.cardApproval.apprNo ||
            '-';
          const revAmt = payResult.amount || payResult.cardApproval.amount || 0;
          try {
            const rev = await onExecuteAutoReversal(
              payResult.cardApproval,
              revAmt,
              '일일권 상품/안면 데이터 유실 자동 망취소',
              {
                vatYn: selectedDailyProduct?.vat_yn,
                prodCd: selectedDailyProduct?.prod_cd,
              }
            );
            void api.writeKioskLog(
              rev.success ? 'DISPENSER_AUTO_REVERSAL_OK' : 'DISPENSER_AUTO_REVERSAL_FAIL',
              `자동 망취소 ${rev.success ? '성공' : '실패'} (appr=${apprCode}, amt=${revAmt}): ${rev.message} | 원인=일일권 상품/안면 데이터 유실`,
              'DAILY_GUEST'
            );
            reversalSuffix = `\n\n[자동 결제 취소] ${rev.message}`;
          } catch (revErr) {
            const revErrMsg = revErr instanceof Error ? revErr.message : '자동 결제 취소 처리 중 오류가 발생했습니다.';
            void api.writeKioskLog(
              'DISPENSER_AUTO_REVERSAL_FAIL',
              `자동 망취소 예외 (appr=${apprCode}, amt=${revAmt}): ${revErrMsg} | 원인=일일권 상품/안면 데이터 유실`,
              'DAILY_GUEST'
            );
            reversalSuffix = `\n\n[자동 결제 취소 실패] ${revErrMsg}`;
          }
        }
        if (!mountedRef.current) return false;
        setErrorMessage(`일일권 정보 또는 안면 촬영 데이터가 유실되었습니다.${reversalSuffix}`);
        transitionStage('ERROR');
        return false;
      }
      const productSnapshot = selectedDailyProduct;
      const faceSnapshot = capturedFaceB64;
      const price = resolveDailyProductPrice(productSnapshot);
      const rawCardAmt = payResult?.cardApproval?.amount;
      const rawPayAmt = payResult?.amount;
      const actualPaid = payResult?.cardApproval
        ? (typeof rawCardAmt === 'number' && Number.isFinite(rawCardAmt) && rawCardAmt > 0
            ? rawCardAmt
            : typeof rawPayAmt === 'number' && Number.isFinite(rawPayAmt) && rawPayAmt > 0
              ? rawPayAmt
              : price)
        : (typeof rawPayAmt === 'number' && Number.isFinite(rawPayAmt) ? Math.max(0, rawPayAmt) : price);

      onVanBusyChange?.(true);
      setLoadingText(`결제 확인 및 ${locationPhrase} 임시 안면 등록 중입니다...`);
      transitionStage('PROCESSING');

      try {
        const paymentDetails = buildDispenserPaymentDetails(payResult);
        const res = await api.purchaseDailyDispenserPass({
          prodCd: productSnapshot.prod_cd,
          faceImageBase64: faceSnapshot,
          payMethod: actualPaid > 0 ? 'CARD' : 'FREE',
          paidAmount: actualPaid,
          paymentDetails,
        });
        if (res.pass) {
          const settledApprNo = String(
            payResult?.apprNo ||
              payResult?.cardApproval?.auth_code ||
              payResult?.cardApproval?.apprNo ||
              ''
          ).trim();
          if (settledApprNo) {
            PaymentOutboxManager.removeByAuthCode(settledApprNo, api.getStoreCd());
          }
          if (!mountedRef.current) return true;
          // 결제 및 임시 안면 전송 완료 즉시 브라우저 메모리의 생체 이미지 버퍼 파기
          setCapturedFaceB64('');
          setCompletedPass(res.pass);
          setCompletedReceipt({
            saleId: res.sale_id,
            productName: productSnapshot.prod_nm,
            amount: actualPaid,
            vatYn: productSnapshot.vat_yn,
            apprNo:
              payResult?.apprNo ||
              payResult?.cardApproval?.auth_code ||
              payResult?.cardApproval?.apprNo ||
              '',
            tradeDate: payResult?.tradeDate || '',
            cardIssuer: payResult?.cardApproval?.issuer_name || '신용카드',
            cardNoMasked: payResult?.cardApproval?.card_no_masked || '',
            installmentMonths:
              payResult?.installmentMonths ?? payResult?.cardApproval?.installment_months ?? 0,
            terminalId: payResult?.cardApproval?.terminal_id || '',
          });
          setIsReusedPass(false);
          transitionStage('COMPLETE');
          return true;
        }
        if (res.success) {
          // Why: 백엔드가 이미 결제를 커밋(success:true)하고 WAL을 정리했으나 응답에서 pass 상세가 누락된 경우,
          //      자동 망취소를 역발동하면 백엔드 커밋과 VAN 취소 불일치가 발생하므로 망취소 없이 카운터 안내로 전환한다.
          const settledApprNo = String(
            payResult?.apprNo ||
              payResult?.cardApproval?.auth_code ||
              payResult?.cardApproval?.apprNo ||
              ''
          ).trim();
          if (settledApprNo) {
            PaymentOutboxManager.removeByAuthCode(settledApprNo, api.getStoreCd());
          }
          if (!mountedRef.current) return true;
          setCapturedFaceB64('');
          setBlockRetryAfterError(true);
          setErrorMessage(
            res.message ||
              '결제는 정상 완료되었으나 배급권 상세 조회가 지연되었습니다. 카운터에서 이용권 확인을 요청해 주세요.'
          );
          transitionStage('ERROR');
          return false;
        }
        throw new Error(res.message || '일일권 배급권 생성 응답이 올바르지 않습니다.');
      } catch (err) {
        const baseErr =
          err instanceof Error ? err.message : '일일권 배급권 등록 중 오류가 발생했습니다.';
        const apprCode =
          payResult?.apprNo ||
          payResult?.cardApproval?.auth_code ||
          payResult?.cardApproval?.apprNo ||
          '-';
        void api.writeKioskLog(
          'DISPENSER_DAILY_PURCHASE_FAIL',
          `일일권 등록/안면전송 실패 (prod=${productSnapshot.prod_cd}, amt=${actualPaid}, appr=${apprCode}): ${baseErr}`,
          'DAILY_GUEST'
        );
        let reversalSuffix = '';
        let reversalFailed = false;
        if (payResult?.cardApproval) {
          // Why([M-01]): 모달 언마운트 여부와 무관하게 카드 승인 자동 망취소는 끝까지 완료하되,
          // 예외가 발생해도 catch로 격리해 PROCESSING 영구 고착·onVanBusyChange(true) 잠금 및 생체 버퍼 잔류를 차단한다.
          // [H-03] 볼배급 일일권의 면세(vat_yn='N') 및 상품코드(prod_cd) 메타를 명시 전달해 오취소를 차단한다.
          try {
            const rev = await onExecuteAutoReversal(
              payResult.cardApproval,
              actualPaid,
              baseErr,
              {
                vatYn: productSnapshot.vat_yn,
                prodCd: productSnapshot.prod_cd,
              }
            );
            void api.writeKioskLog(
              rev.success ? 'DISPENSER_AUTO_REVERSAL_OK' : 'DISPENSER_AUTO_REVERSAL_FAIL',
              `자동 망취소 ${rev.success ? '성공' : '실패'} (appr=${apprCode}, amt=${actualPaid}): ${rev.message} | 원인=${baseErr}`,
              'DAILY_GUEST'
            );
            reversalSuffix = `\n\n[자동 결제 취소] ${rev.message}`;
            if (!rev.success) {
              reversalFailed = true;
            }
          } catch (revErr) {
            const revErrMsg =
              revErr instanceof Error ? revErr.message : '자동 결제 취소 처리 중 오류가 발생했습니다.';
            void api.writeKioskLog(
              'DISPENSER_AUTO_REVERSAL_FAIL',
              `자동 망취소 예외 (appr=${apprCode}, amt=${actualPaid}): ${revErrMsg} | 원인=${baseErr}`,
              'DAILY_GUEST'
            );
            reversalFailed = true;
            reversalSuffix = `\n\n[자동 결제 취소 실패] ${revErrMsg}`;
          }
        }
        if (!mountedRef.current) return false;
        setCapturedFaceB64('');
        if (reversalFailed) {
          setBlockRetryAfterError(true);
        }
        setErrorMessage(`${baseErr}${reversalSuffix}`);
        transitionStage('ERROR');
        return false;
      }
      } finally {
        releaseActiveWal();
        dailyPaymentSubmittingRef.current = false;
      }
    },
    [capturedFaceB64, locationPhrase, onExecuteAutoReversal, onVanBusyChange, selectedDailyProduct, transitionStage]
  );

  const handleDailyFaceCaptured = useCallback((b64: string) => {
    setCapturedFaceB64(b64);
    transitionStage('DAILY_PAYMENT');
  }, [transitionStage]);

  const handleDailyFaceCancel = useCallback(() => {
    setCapturedFaceB64('');
    transitionStage('DAILY_PRODUCT_SELECT');
  }, [transitionStage]);

  // ESC key support in dev/kiosk admin debug (M-06: 상위 오버레이 활성 시 배경 모달 Escape 관통 닫힘 차단)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isForegroundBlocked) return;
      if (e.key === 'Escape' && stage === 'CHOICE') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, stage, isForegroundBlocked]);

  if (stage === 'MEMBER_AUTH') {
    return (
      <div
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.38)',
          backdropFilter: 'blur(3px)',
          WebkitBackdropFilter: 'blur(3px)',
          zIndex: 9000,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'flex-start',
          boxSizing: 'border-box',
        }}
      >
        <MemberAuth
          initialAuthMode={defaultAuthMode || (faceTerminalEnabled ? 'FACE' : 'PHONE_KEYPAD')}
          faceTerminalEnabled={faceTerminalEnabled}
          enabledAuthModes={enabledAuthModes}
          defaultAuthMode={defaultAuthMode}
          requireConfirmModal={requireConfirmModal}
          autoSubmitPhone8={autoSubmitPhone8}
          autoSubmitPhoneDelayMs={autoSubmitPhoneDelayMs}
          storeOpenTime={storeOpenTime}
          storeCloseTime={storeCloseTime}
          isStore24h={isStore24h}
          onAuthSuccess={(m) => {
            void handleMemberAuthSuccess(m);
          }}
          onCancel={() => transitionStage('CHOICE')}
        />
      </div>
    );
  }

  if (stage === 'DAILY_FACE_CAPTURE' && selectedDailyProduct) {
    const unitPrice = resolveDailyProductPrice(selectedDailyProduct);
    return (
      <DispenserDailyFaceCaptureModal
        productName={selectedDailyProduct.prod_nm}
        basketCount={resolveDailyBasketCount(selectedDailyProduct)}
        price={unitPrice}
        dispenserLocationLabel={dispenserLocationLabel}
        isTestStoreMode={isTestStoreMode}
        onCaptured={handleDailyFaceCaptured}
        onCancel={handleDailyFaceCancel}
      />
    );
  }

  if (stage === 'DAILY_PAYMENT' && selectedDailyProduct) {
    const unitPrice = resolveDailyProductPrice(selectedDailyProduct);
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          width: '100%',
          height: '100%',
          backgroundColor: 'var(--kiosk-canvas, #F5F3EC)',
          zIndex: 9000,
          display: 'flex',
          flexDirection: 'column',
          overflowY: 'auto',
          boxSizing: 'border-box',
        }}
      >
        <PaymentTerminal
          productName={selectedDailyProduct.prod_nm}
          productCode={selectedDailyProduct.prod_cd}
          productSpecSummary={`볼 배급 ${resolveDailyBasketCount(selectedDailyProduct)}회 (당일 유효)`}
          amount={unitPrice}
          productCategory="DAILY"
          allowCoupon={false}
          vatYn={selectedDailyProduct.vat_yn}
          businessUnitType={selectedDailyProduct.business_unit_type}
          businessMerchantId={selectedDailyProduct.business_merchant_id}
          proId={
            selectedDailyProduct.pro_id !== undefined &&
            selectedDailyProduct.pro_id !== null &&
            String(selectedDailyProduct.pro_id).trim() !== ''
              ? String(selectedDailyProduct.pro_id)
              : null
          }
          storeOpenTime={storeOpenTime}
          storeCloseTime={storeCloseTime}
          isStore24h={isStore24h}
          onVanBusyChange={onVanBusyChange}
          onPaymentSuccess={(payRes) => {
            return handleDailyPaymentSuccess(payRes);
          }}
          onCancel={() => {
            onVanBusyChange?.(false);
            setCapturedFaceB64('');
            transitionStage('DAILY_PRODUCT_SELECT');
          }}
          onUnreversedExit={onClose}
          onCompleteExit={onClose}
        />
      </div>
    );
  }

  if (stage === 'COMPLETE' && completedPass) {
    return (
      <DispenserCompleteModal
        passInfo={completedPass}
        reused={isReusedPass}
        receiptContext={completedReceipt}
        dispenserLocationLabel={dispenserLocationLabel}
        isDailyPurchase={Boolean(completedReceipt) || completedPass.pass_type === 'DAILY_TEMP'}
        onDone={onClose}
      />
    );
  }

  const headerBadgeText =
    stage === 'CHOICE'
      ? '자유타석 입실 배정'
      : stage === 'ASSET_SELECT'
        ? '보유 이용권 선택'
        : stage === 'DAILY_PRODUCT_SELECT'
          ? '비회원 일일권 상품 선택'
          : stage === 'PROCESSING'
            ? '입실 배정 처리 중'
            : '입실 배정 안내';

  const headerTitleText =
    stage === 'CHOICE'
      ? '이용 방식을 선택해 주세요'
      : stage === 'ASSET_SELECT'
        ? `${maskDisplayName(authMember?.member_name, '회원')}님, 사용하실 이용권을 선택해 주세요`
        : stage === 'DAILY_PRODUCT_SELECT'
          ? '구매하실 일일권을 선택해 주세요'
          : stage === 'PROCESSING'
            ? '잠시만 기다려 주세요'
            : '확인이 필요합니다';

  const headerSubText =
    stage === 'CHOICE'
      ? `회원권 배정 또는 비회원 일일권 구매 후 ${locationPhrase}에서 바로 이용합니다.`
      : stage === 'ASSET_SELECT'
        ? `선택하신 이용권으로 오늘 ${locationPhrase} 이용 권한을 즉시 열어드립니다.`
        : stage === 'DAILY_PRODUCT_SELECT'
          ? `결제 후 ${locationPhrase}에서 얼굴을 인증하면 볼이 자동 배출됩니다.`
          : '';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        background: 'rgba(15, 23, 42, 0.44)',
        backdropFilter: 'blur(4px)',
        WebkitBackdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px 24px 100px 24px',
        boxSizing: 'border-box',
        zIndex: 9000,
      }}
      onClick={(e) => {
        if (isForegroundBlocked) return;
        if (e.target === e.currentTarget && stage === 'CHOICE') {
          onClose();
        }
      }}
    >
      <div
        style={{
          width: '960px',
          maxWidth: 'calc(var(--kiosk-vw, 100vw) - 48px)',
          maxHeight: 'calc(var(--kiosk-vh, 100vh) - 140px)',
          overflowY: 'auto',
          backgroundColor: '#ffffff',
          padding: '44px 44px',
          display: 'flex',
          flexDirection: 'column',
          gap: '28px',
          position: 'relative',
          borderRadius: '40px',
          boxShadow: '0 30px 90px rgba(0, 0, 0, 0.28)',
          boxSizing: 'border-box',
          animation: 'fadeUp 0.24s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {/* 좌측 상단 뒤로가기 버튼 (하위 단계 진입 시 — 결제 커밋/미취소 잠금 오류 시 숨김) */}
        {stage !== 'CHOICE' && stage !== 'PROCESSING' && !(stage === 'ERROR' && blockRetryAfterError) && (
          <button
            type="button"
            onClick={resetToChoice}
            aria-label="뒤로"
            style={{
              position: 'absolute',
              top: '28px',
              left: '28px',
              width: '60px',
              height: '60px',
              borderRadius: '50%',
              background: 'var(--kiosk-recessed, #EAE6DA)',
              border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
              color: 'var(--kiosk-ink-mid, #2E3A35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.08)',
              zIndex: 10,
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            <ArrowLeft size={28} strokeWidth={2.6} />
          </button>
        )}

        {/* 우측 상단 60px 원형 [×] 닫기 버튼 */}
        {stage !== 'PROCESSING' && (
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            style={{
              position: 'absolute',
              top: '28px',
              right: '28px',
              width: '60px',
              height: '60px',
              borderRadius: '50%',
              background: 'var(--kiosk-recessed, #EAE6DA)',
              border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
              color: 'var(--kiosk-ink-mid, #2E3A35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.08)',
              zIndex: 10,
              WebkitTapHighlightColor: 'transparent',
            }}
          >
            <X size={30} strokeWidth={2.6} />
          </button>
        )}

        {/* 모달 상단 헤더 (GOLFOS 표준 초대형 고대비) */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: '12px',
            padding: '0 56px',
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              padding: '8px 22px',
              borderRadius: '999px',
              background: stage === 'ERROR' ? '#fee2e2' : 'var(--kiosk-sage-bg, #E3F2EA)',
              border: stage === 'ERROR' ? '2px solid #ef4444' : '2px solid #10b981',
              color: stage === 'ERROR' ? '#991b1b' : 'var(--kiosk-primary, #143B2E)',
              fontSize: '20px',
              fontWeight: 900,
              letterSpacing: '-0.3px',
              whiteSpace: 'nowrap',
            }}
          >
            <span>{headerBadgeText}</span>
          </div>
          <h2
            style={{
              fontSize: '42px',
              fontWeight: 900,
              color: 'var(--kiosk-ink, #0F241D)',
              letterSpacing: '-1.1px',
              lineHeight: 1.18,
              margin: 0,
              wordBreak: 'keep-all',
            }}
          >
            {headerTitleText}
          </h2>
          {headerSubText && (
            <p
              style={{
                fontSize: '20px',
                color: '#4b5563',
                fontWeight: 700,
                margin: 0,
                wordBreak: 'keep-all',
                lineHeight: 1.4,
              }}
            >
              {headerSubText}
            </p>
          )}
        </div>

        {/* STAGE 1: 회원 배정 vs 일일권 구매 2분할 선택 (PracticeSelect 표준 3D 택타일 카드) */}
        {stage === 'CHOICE' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '22px' }}>
            {/* 좌측: 기존 회원 입실 배정 */}
            <div
              role="button"
              tabIndex={0}
              className="decision-choice-card decision-card-emerald"
              onClick={() => transitionStage('MEMBER_AUTH')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') transitionStage('MEMBER_AUTH');
              }}
              style={{
                padding: '34px 28px 28px 28px',
                borderRadius: '32px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'space-between',
                textAlign: 'center',
                gap: '20px',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px' }}>
                <span
                  style={{
                    fontSize: '16px',
                    fontWeight: 800,
                    padding: '6px 16px',
                    borderRadius: '999px',
                    backgroundColor: 'var(--kiosk-sage-bg, #E3F2EA)',
                    color: 'var(--kiosk-primary, #143B2E)',
                    letterSpacing: '-0.2px',
                  }}
                >
                  정기권 · 쿠폰 회원
                </span>
                <div
                  style={{
                    padding: '10px',
                    borderRadius: '50%',
                    background: 'rgba(16, 185, 129, 0.14)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <div
                    style={{
                      background: 'linear-gradient(145deg, #10b981 0%, var(--kiosk-primary, #143B2E) 100%)',
                      padding: '22px',
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 10px 24px rgba(5, 150, 105, 0.28)',
                    }}
                  >
                    <UserCheck size={42} strokeWidth={2.4} style={{ color: '#ffffff' }} />
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <span
                  style={{
                    fontSize: '34px',
                    fontWeight: 900,
                    color: 'var(--kiosk-ink, #0F241D)',
                    letterSpacing: '-0.9px',
                    lineHeight: 1.2,
                    wordBreak: 'keep-all',
                  }}
                >
                  회원 입실 배정
                </span>
                <span
                  style={{
                    fontSize: '19px',
                    color: '#515154',
                    fontWeight: 700,
                    lineHeight: 1.45,
                    whiteSpace: 'pre-line',
                    wordBreak: 'keep-all',
                  }}
                >
                  {`안면인식 또는 휴대폰 번호로 인증 후\n${locationPhrase} 즉시 이용`}
                </span>
              </div>

              <div
                className="decision-tactile-btn decision-btn-emerald"
                style={{ '--decision-sheen-delay': '0s' } as React.CSSProperties}
              >
                <span style={{ position: 'relative', zIndex: 2 }}>회원권으로 배정</span>
                <ArrowRight
                  size={26}
                  strokeWidth={3}
                  className="decision-btn-arrow"
                  aria-hidden="true"
                  style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                />
              </div>
            </div>

            {/* 우측: 비회원 일일권 구매 */}
            <div
              role="button"
              tabIndex={0}
              className="decision-choice-card decision-card-blue"
              onClick={() => {
                void loadDailyProducts();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  void loadDailyProducts();
                }
              }}
              style={{
                padding: '34px 28px 28px 28px',
                borderRadius: '32px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'space-between',
                textAlign: 'center',
                gap: '20px',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px' }}>
                <span
                  style={{
                    fontSize: '16px',
                    fontWeight: 800,
                    padding: '6px 16px',
                    borderRadius: '999px',
                    backgroundColor: '#dbeafe',
                    color: '#0058b9',
                    letterSpacing: '-0.2px',
                  }}
                >
                  비회원 · 당일 방문
                </span>
                <div
                  style={{
                    padding: '10px',
                    borderRadius: '50%',
                    background: 'rgba(0, 113, 227, 0.14)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <div
                    style={{
                      background: 'linear-gradient(145deg, #1a8cff 0%, var(--kiosk-primary, #143B2E) 100%)',
                      padding: '22px',
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 10px 24px rgba(0, 113, 227, 0.28)',
                    }}
                  >
                    <CreditCard size={42} strokeWidth={2.4} style={{ color: '#ffffff' }} />
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <span
                  style={{
                    fontSize: '34px',
                    fontWeight: 900,
                    color: 'var(--kiosk-ink, #0F241D)',
                    letterSpacing: '-0.9px',
                    lineHeight: 1.2,
                    wordBreak: 'keep-all',
                  }}
                >
                  일일권 구매
                </span>
                <span
                  style={{
                    fontSize: '19px',
                    color: '#515154',
                    fontWeight: 700,
                    lineHeight: 1.45,
                    whiteSpace: 'pre-line',
                    wordBreak: 'keep-all',
                  }}
                >
                  {`1초 임시 안면 촬영 후 카드 결제하면\n${locationPhrase} 바로 이용`}
                </span>
              </div>

              <div
                className="decision-tactile-btn decision-btn-blue"
                style={{ '--decision-sheen-delay': '0.9s' } as React.CSSProperties}
              >
                <span style={{ position: 'relative', zIndex: 2 }}>일일권 구매하기</span>
                <ArrowRight
                  size={26}
                  strokeWidth={3}
                  className="decision-btn-arrow"
                  aria-hidden="true"
                  style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                />
              </div>
            </div>
          </div>
        )}

        {/* STAGE 2: 보유 회원권 복수 선택 */}
        {stage === 'ASSET_SELECT' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {eligibleItems.map((item) => (
              <button
                key={item.item_id}
                type="button"
                onClick={() => {
                  if (authMember) {
                    void issueForItem(authMember.member_no, item.item_id);
                  }
                }}
                style={{
                  display: 'flex',
                  width: '100%',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '20px',
                  borderRadius: '26px',
                  border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                  background: 'linear-gradient(180deg, #ffffff 0%, var(--kiosk-canvas, #F5F3EC) 100%)',
                  padding: '24px 28px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  boxShadow: '0 6px 18px rgba(15, 23, 42, 0.06)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '18px', minWidth: 0 }}>
                  <div
                    style={{
                      width: '60px',
                      height: '60px',
                      borderRadius: '18px',
                      background: 'var(--kiosk-sage-bg, #E3F2EA)',
                      border: '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                      color: 'var(--kiosk-primary, #143B2E)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Ticket size={30} strokeWidth={2.4} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '10px',
                        fontSize: '26px',
                        fontWeight: 900,
                        color: 'var(--kiosk-ink, #0F241D)',
                        letterSpacing: '-0.6px',
                        lineHeight: 1.2,
                      }}
                    >
                      <span>{item.prod_nm}</span>
                      {formatKioskCoupleBadge(item) && (
                        <span
                          style={{
                            padding: '4px 12px',
                            borderRadius: '999px',
                            background: '#eef2ff',
                            border: '2px solid #c7d2fe',
                            color: '#4338ca',
                            fontSize: '15px',
                            fontWeight: 900,
                            letterSpacing: '-0.2px',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatKioskCoupleBadge(item)}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        marginTop: '6px',
                        fontSize: '18px',
                        fontWeight: 700,
                        color: 'var(--kiosk-ink-body, #4D5A54)',
                      }}
                    >
                      {item.pass_type === 'COUNT'
                        ? `잔여 ${item.rem_count}회`
                        : item.end_dt
                          ? `만료일 ${item.end_dt}`
                          : '기간 정기권'}
                    </div>
                  </div>
                </div>
                <span
                  style={{
                    borderRadius: '16px',
                    background: 'linear-gradient(145deg, #10b981 0%, var(--kiosk-primary, #143B2E) 100%)',
                    padding: '14px 22px',
                    fontSize: '19px',
                    fontWeight: 900,
                    color: '#ffffff',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  {item.computed_quota === null
                    ? '오늘 무제한'
                    : `오늘 최대 ${item.computed_quota}회`}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* STAGE 3: 일일권 상품 선택 */}
        {stage === 'DAILY_PRODUCT_SELECT' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
            {dailyProducts.map((prod) => {
              const price = resolveDailyProductPrice(prod);
              const baskets = resolveDailyBasketCount(prod);
              return (
                <button
                  key={prod.prod_cd}
                  type="button"
                  onClick={() => {
                    setCapturedFaceB64('');
                    setSelectedDailyProduct(prod);
                    transitionStage('DAILY_FACE_CAPTURE');
                  }}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: '20px',
                    borderRadius: '28px',
                    border: '2px solid #bae6fd',
                    background: 'linear-gradient(180deg, #ffffff 0%, #f0f9ff 100%)',
                    padding: '28px 28px',
                    textAlign: 'left',
                    cursor: 'pointer',
                    boxShadow: '0 10px 24px rgba(2, 132, 199, 0.08)',
                  }}
                >
                  <div>
                    <span
                      style={{
                        display: 'inline-block',
                        borderRadius: '999px',
                        background: '#dbeafe',
                        padding: '6px 14px',
                        fontSize: '15px',
                        fontWeight: 900,
                        color: '#0369a1',
                      }}
                    >
                      볼 {baskets}회 배급 · 당일 유효
                    </span>
                    <div
                      style={{
                        marginTop: '12px',
                        fontSize: '26px',
                        fontWeight: 900,
                        color: 'var(--kiosk-ink, #0F241D)',
                        letterSpacing: '-0.6px',
                        lineHeight: 1.25,
                        wordBreak: 'keep-all',
                      }}
                    >
                      {prod.prod_nm}
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingTop: '14px',
                      borderTop: '1px solid #e0f2fe',
                    }}
                  >
                    <span
                      style={{
                        fontSize: '32px',
                        fontWeight: 950,
                        color: 'var(--kiosk-primary, #143B2E)',
                        letterSpacing: '-0.8px',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {price.toLocaleString()}원
                    </span>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        borderRadius: '14px',
                        background: 'var(--kiosk-primary, #143B2E)',
                        color: '#ffffff',
                        padding: '10px 18px',
                        fontSize: '17px',
                        fontWeight: 900,
                      }}
                    >
                      선택 <ArrowRight size={18} strokeWidth={3} />
                    </span>
                  </div>
                </button>
              );
            })}
            </div>

            {/* 결제 전 3단계 이용 동선 안내 배너 (범용 SSOT 위치 문구 자동 바인딩) */}
            <div
              data-testid="dispenser-daily-usage-guide"
              style={{
                borderRadius: '24px',
                border: '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                background: 'linear-gradient(135deg, var(--kiosk-sage-bg, #E3F2EA) 0%, var(--kiosk-mint-wash, #F0F7F3) 100%)',
                padding: '20px 24px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr auto 1fr auto 1.35fr',
                  alignItems: 'center',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span
                    style={{
                      width: '34px',
                      height: '34px',
                      borderRadius: '12px',
                      background: '#ffffff',
                      border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                      color: 'var(--kiosk-primary, #143B2E)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Camera size={18} strokeWidth={2.4} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '12px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)' }}>STEP 1</div>
                    <div style={{ fontSize: '16px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', whiteSpace: 'nowrap' }}>
                      1초 얼굴 촬영
                    </div>
                  </div>
                </div>
                <ArrowRight size={18} strokeWidth={2.6} style={{ color: '#10b981', flexShrink: 0 }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span
                    style={{
                      width: '34px',
                      height: '34px',
                      borderRadius: '12px',
                      background: '#ffffff',
                      border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                      color: 'var(--kiosk-primary, #143B2E)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <CreditCard size={18} strokeWidth={2.4} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '12px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)' }}>STEP 2</div>
                    <div style={{ fontSize: '16px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', whiteSpace: 'nowrap' }}>
                      카드 결제
                    </div>
                  </div>
                </div>
                <ArrowRight size={18} strokeWidth={2.6} style={{ color: '#10b981', flexShrink: 0 }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span
                    style={{
                      width: '34px',
                      height: '34px',
                      borderRadius: '12px',
                      background: 'var(--kiosk-primary, #143B2E)',
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <MapPin size={18} strokeWidth={2.5} />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '12px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)' }}>STEP 3 · 볼 수령</div>
                    <div style={{ fontSize: '16px', fontWeight: 950, color: 'var(--kiosk-primary, #143B2E)', wordBreak: 'keep-all', lineHeight: 1.25 }}>
                      {locationPhrase}에서 얼굴 인증
                    </div>
                  </div>
                </div>
              </div>
              <div
                style={{
                  borderTop: '1px solid #bbf7d0',
                  paddingTop: '10px',
                  fontSize: '16px',
                  fontWeight: 800,
                  color: 'var(--kiosk-primary, #143B2E)',
                  lineHeight: 1.4,
                  wordBreak: 'keep-all',
                }}
              >
                ※ 결제 완료 후 <strong>{locationPhrase}</strong>에 바구니를 놓고 얼굴을 비추시면 볼이 자동 배출됩니다. (당일 영업 종료 후 얼굴 정보 자동 삭제)
              </div>
            </div>
          </div>
        )}

        {/* STAGE 4: 처리 중 로딩 */}
        {stage === 'PROCESSING' && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '54px 20px',
              textAlign: 'center',
              gap: '22px',
            }}
          >
            <Loader2
              size={64}
              strokeWidth={2.5}
              style={{ color: 'var(--kiosk-primary, #143B2E)', animation: 'spin 1s linear infinite' }}
            />
            <p
              style={{
                fontSize: '24px',
                fontWeight: 900,
                color: '#1e293b',
                margin: 0,
                letterSpacing: '-0.5px',
              }}
            >
              {loadingText}
            </p>
          </div>
        )}

        {/* STAGE 5: 오류 안내 */}
        {stage === 'ERROR' && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              padding: '20px 12px 8px 12px',
              textAlign: 'center',
              gap: '24px',
            }}
          >
            <div
              style={{
                width: '84px',
                height: '84px',
                borderRadius: '50%',
                background: '#fee2e2',
                color: '#dc2626',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <AlertCircle size={46} strokeWidth={2.4} />
            </div>
            <p
              style={{
                margin: 0,
                whiteSpace: 'pre-line',
                fontSize: '22px',
                fontWeight: 800,
                lineHeight: 1.5,
                color: '#1e293b',
                wordBreak: 'keep-all',
              }}
            >
              {errorMessage}
            </p>
            <div style={{ display: 'flex', gap: '16px', width: '100%', maxWidth: '520px', marginTop: '8px' }}>
              {!blockRetryAfterError && (
                <button
                  type="button"
                  onClick={resetToChoice}
                  style={{
                    flex: 1,
                    borderRadius: '20px',
                    border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    background: '#ffffff',
                    padding: '20px 24px',
                    fontSize: '21px',
                    fontWeight: 900,
                    color: 'var(--kiosk-ink-mid, #2E3A35)',
                    cursor: 'pointer',
                  }}
                >
                  다시 선택
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                style={{
                  flex: 1.3,
                  borderRadius: '20px',
                  border: 'none',
                  background: 'var(--kiosk-ink, #0F241D)',
                  padding: '20px 24px',
                  fontSize: '21px',
                  fontWeight: 900,
                  color: '#ffffff',
                  cursor: 'pointer',
                }}
              >
                확인 및 처음으로
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default DispenserFlowModal;
