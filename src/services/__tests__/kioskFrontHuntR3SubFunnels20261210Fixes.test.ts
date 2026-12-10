import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const readSrc = (rel: string) =>
  fs.readFileSync(path.resolve(process.cwd(), 'src', rel), 'utf-8');

describe('🎯 FrontHunter Round 3 (2026-12-10) 8대 서브 퍼널 심층 결함 회귀 스위트 (SF-H01~H08, SF-M01~M08)', () => {
  it('[SF-H01, SF-H02, SF-M01, SF-M02] Par3Allocation: 취소 후 지연승인 시퀀스 차단·QR 동반자 할인 0%·코스 슬롯 시퀀스·TIME 시간권 표기 검증', () => {
    const src = readSrc('components/Par3Allocation.tsx');

    // SF-H01: paymentAttemptSeqRef로 취소/실패/언마운트 이후 지연 승인 웹훅 진입 차단 + 망취소 롤백
    expect(src).toContain('paymentAttemptSeqRef');
    const cancelIdx = src.indexOf('const handleCancelInsertWait = () => {');
    const cancelSlice = src.slice(cancelIdx, cancelIdx + 320);
    expect(cancelSlice).toContain('paymentAttemptSeqRef.current += 1;');
    const zeroWaitIdx = src.indexOf('if (amount === 0) {');
    const zeroWaitSlice = src.slice(zeroWaitIdx, zeroWaitIdx + 550);
    expect(zeroWaitSlice).toContain('!isMountedRef.current || paymentAttemptSeqRef.current !== attemptSeq');

    // SF-H02: addMemberSlot QR 쿠폰전용 등급할인 0% 강제
    const addSlotIdx = src.indexOf('const addMemberSlot = (');
    const addSlotSlice = src.slice(addSlotIdx, addSlotIdx + 700);
    expect(addSlotSlice).toContain("member.auth_channel === 'QR'");
    expect(addSlotSlice).toContain('isQrRestricted ? 0 :');

    // SF-M01: fetchSlots 코스 전환 시퀀스 가드
    expect(src).toContain('fetchSlotsSeqRef');

    // SF-M02: TICKET_SELECT TIME 시간권 잔여분 표기 분기
    const ticketSelectIdx = src.indexOf('getAssignableAssets(selectedMemberForTicket.member');
    const ticketSelectSlice = src.slice(ticketSelectIdx, ticketSelectIdx + 2200);
    expect(ticketSelectSlice).toContain("logicType === 'TIME'");
    expect(ticketSelectSlice).toContain('잔여 시간:');
  });

  it('[SF-H03, SF-H08] LockerExtend & KioskApp: 알파뉴메릭 라카 타 라카 오연장 차단·소수할인율/null가·QR할인 정합·오버플로 방어 검증', () => {
    const lockerSrc = readSrc('components/LockerExtend.tsx');
    const appSrc = readSrc('KioskApp.tsx');

    // SF-H03: displayLockerNo가 명시된 경우 authMember.locker_info 첫 번째 라카로 폴백 차단
    const lockHandlerIdx = appSrc.indexOf('const handleLockerPaymentTriggered = async');
    const lockHandlerSlice = appSrc.slice(lockHandlerIdx, lockHandlerIdx + 800);
    expect(lockHandlerSlice).toContain('const hasExplicitDisplayNo = Boolean(String(displayLockerNo ?? \'\').trim());');

    // SF-H08: standard_price 안전 숫자 변환 + 소수 할인율 정규화 + QR 할인 차단 + overflowY 방어
    expect(lockerSrc).toContain('Number(prod.standard_price ?? 0)');
    expect(lockerSrc).toContain('rawDiscount > 0 && rawDiscount < 1 ? rawDiscount * 100 : rawDiscount');
    expect(lockerSrc).toContain("overflowY: 'auto'");
    const lockerMountIdx = appSrc.indexOf('<LockerExtend');
    const lockerMountSlice = appSrc.slice(lockerMountIdx, lockerMountIdx + 400);
    expect(lockerMountSlice).toContain("authMember.auth_channel === 'QR'");
  });

  it('[SF-H04, SF-H05, SF-M03] TeeboxMap: 선점 통신 중 언마운트 보상 해제·실패 시 isConfirmedRef 복구·bays deps 분리 검증', () => {
    const src = readSrc('components/TeeboxMap.tsx');

    // SF-H04: isMountedRef로 preoccupyBay 응답 시 언마운트 완료면 즉시 releaseBay 보상 해제
    expect(src).toContain('isMountedRef');
    const preIdx = src.indexOf('const success = await api.preoccupyBay(bay.bay_no);');
    const preSlice = src.slice(preIdx, preIdx + 420);
    expect(preSlice).toContain('if (!isMountedRef.current)');
    expect(preSlice).toContain('api.releaseBay(bay.bay_no)');

    // SF-H05: onBaySelected가 false/미전환 종료해도 마운트 유지 시 isConfirmedRef 해제
    const confirmIdx = src.indexOf('const handleConfirm = useCallback');
    const confirmSlice = src.slice(confirmIdx, confirmIdx + 950);
    expect(confirmSlice).toContain('isConfirmedRef.current = false;');
    expect(confirmSlice).toContain('finally');

    // SF-M03: fallbackMoveBay useEffect deps에서 bays 제거 (baysRef 사용)
    const fallbackIdx = src.indexOf('const [fallbackMoveBay, setFallbackMoveBay]');
    const fallbackEnd = src.indexOf('const activeOwnedBay =', fallbackIdx);
    const fallbackSlice = src.slice(fallbackIdx, fallbackEnd);
    expect(fallbackSlice).not.toContain(', bays]);');
    expect(fallbackSlice).toContain('baysRef.current');
  });

  it('[SF-H06, SF-H07, SF-M05] CompanionSetupModal: 상품 로드 전 결제 차단·연타 락·TID 메타 전파·시간권/기간권 중복차감 방어·검색 시퀀스·하단바 패딩 검증', () => {
    const src = readSrc('components/CompanionSetupModal.tsx');

    // SF-H06: productsLoaded + isSubmittingRef + dailyBusinessMeta 보존
    expect(src).toContain('productsLoaded');
    expect(src).toContain('isSubmittingRef');
    expect(src).toContain('dailyBusinessMeta');
    expect(src).toContain('businessUnitType: dailyBusinessMeta.businessUnitType');

    // SF-H07 + CP-03: matchedDur 일치 적용 + handleConfirmAll → validateCompanionTicketUsage 위임 + MEMBERSHIP_PERIOD / TIME / 2인 공용 동시 배정 차단 검증
    expect(src).toContain('dailyDurationMin');
    const confirmAllIdx = src.indexOf('const handleConfirmAll = () => {');
    const confirmAllEnd = src.indexOf('onConfirm(targets);', confirmAllIdx);
    const confirmAllSlice = src.slice(confirmAllIdx, confirmAllEnd);
    expect(confirmAllSlice).toContain('validateCompanionTicketUsage(targets, allKnownAssets)');
    const validatorIdx = src.indexOf('export const validateCompanionTicketUsage =');
    const validatorEnd = src.indexOf('export const filterCompanionAssignableAssets =', validatorIdx);
    const validatorSlice = src.slice(validatorIdx, validatorEnd);
    expect(validatorSlice).toContain("'MEMBERSHIP_PERIOD'");
    expect(validatorSlice).toContain("logicType === 'TIME'");
    expect(validatorSlice).toContain('is_couple_shared');

    // SF-M05: 검색 시퀀스/슬롯 일치 가드 + 하단바 회피 paddingBottom
    expect(src).toContain('searchSeqRef');
    expect(src).toContain('paddingBottom: \'116px\'');
  });

  it('[SF-M04, SF-M06, SF-M07, SF-M08] CheckinSelect·Dispenser·AssetSelect·FaceSelfEnroll 잔여 엣지 가드 검증', () => {
    const checkinSrc = readSrc('components/CheckinSelect.tsx');
    const dispFaceSrc = readSrc('components/dispenser/DispenserDailyFaceCaptureModal.tsx');
    const dispFlowSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
    const assetSrc = readSrc('components/AssetSelectModal.tsx');
    const faceEnrollSrc = readSrc('components/FaceSelfEnrollModal.tsx');

    // SF-M04: PAR3-1 → 31 오파싱 차단 + TimeMaster.getSyncedDate() + status_cd.toUpperCase() + 새로고침 disabled
    expect(checkinSrc).toContain('TimeMaster.formatKstDateTime(TimeMaster.getSyncedDate())');
    expect(checkinSrc).toContain("String(res.status_cd || '').toUpperCase()");
    expect(checkinSrc).toContain('disabled={loading}');
    expect(checkinSrc).toContain("resourceType === 'BAY'");

    // SF-M06: DispenserDailyFaceCaptureModal AbortController 전달 + DispenserFlowModal !capturedFaceB64 시 자동 망취소
    expect(dispFaceSrc).toContain('new AbortController()');
    expect(dispFaceSrc).toContain('captureAbortCtrl.signal');
    const missingDataIdx = dispFlowSrc.indexOf('if (!selectedDailyProduct || !capturedFaceB64)');
    const missingDataSlice = dispFlowSrc.slice(missingDataIdx, missingDataIdx + 900);
    expect(missingDataSlice).toContain('onExecuteAutoReversal(');

    // SF-M07: AssetSelectModal QR 세션 시 unassignableReasons에서 개인 정기권 필터링 + Number() 일원화
    const reasonsIdx = assetSrc.indexOf('const unassignableReasons =');
    const reasonsSlice = assetSrc.slice(reasonsIdx, reasonsIdx + 320);
    expect(reasonsSlice).toContain('isQrCouponOnly');
    expect(assetSrc).not.toContain('parseInt(asset.member_item_id, 10)');

    // SF-M08: FaceSelfEnrollModal submitFaceImage 내부 catch로 ENROLLING 영구 고착·카메라 에러 오분류 차단
    const submitIdx = faceEnrollSrc.indexOf('const submitFaceImage = async');
    const submitEnd = faceEnrollSrc.indexOf('const runCapture = async', submitIdx);
    const submitSlice = faceEnrollSrc.slice(submitIdx, submitEnd);
    expect(submitSlice).toContain('} catch (submitErr');
    expect(submitSlice).toContain("setCapturePhase('FAILED')");
  });

  it('[R3-Audit] 독립 적대적 검수 10건 마감 가드 (TeeboxMap 무회귀·EXTEND_LOCKER QR 0%/??·Par3 망취소 알림·Companion dailyMetaRef·Dispenser 락)', () => {
    const teeboxSrc = readSrc('components/TeeboxMap.tsx');
    const appSrc = readSrc('KioskApp.tsx');
    const par3Src = readSrc('components/Par3Allocation.tsx');
    const compSrc = readSrc('components/CompanionSetupModal.tsx');
    const dispFlowSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');

    // #1, #4: TeeboxMap 300ms 타이머 리셋 제거 + finally 내 selectedBayNoRef.current = null 정리
    expect(teeboxSrc).not.toContain('confirmResetTimerRef');
    const confirmIdx = teeboxSrc.indexOf('const handleConfirm = useCallback');
    const confirmSlice = teeboxSrc.slice(confirmIdx, confirmIdx + 750);
    expect(confirmSlice).toContain('selectedBayNoRef.current = null;');

    // #2: KioskApp EXTEND_LOCKER 분기 QR 0% + 소수 정규화 + ?? nullish 연산
    const extendIdx = appSrc.indexOf("else if (purpose === 'EXTEND_LOCKER' && selectedLockerNo");
    const extendSlice = appSrc.slice(extendIdx, extendIdx + 2000);
    expect(extendSlice).toContain('isQrLockerRestricted');
    expect(extendSlice).toContain('payResult?.discountAmount ?? defaultGradeDisc');

    // #3: Par3 지연승인 망취소 실패 시 사용자 경고 표출 및 try/catch 격리
    const lateIdx = par3Src.indexOf('PAR3_CANCELLED_LATE_APPROVAL_REVERSAL');
    const lateSlice = par3Src.slice(lateIdx, lateIdx + 1800);
    expect(lateSlice).toContain('rollbackSucceeded = await rollbackVanApprovalIfNeeded(');
    expect(lateSlice).toContain('자동 취소에 실패하여 긴급 환불 접수되었습니다');

    // #5, #9: CompanionSetupModal dailyMetaRef + pass_type 폴백
    expect(compSrc).toContain('dailyMetaRef.current');
    expect(compSrc).toContain('matchedAsset.logic_type || matchedAsset.pass_type');

    // #6: DispenserFlowModal dailyPaymentSubmittingRef 선점 후 데이터 유실 망취소
    const handlerIdx = dispFlowSrc.indexOf('const handleDailyPaymentSuccess = useCallback');
    const lockSetIdx = dispFlowSrc.indexOf('dailyPaymentSubmittingRef.current = true;', handlerIdx);
    const missingIdx = dispFlowSrc.indexOf('if (!selectedDailyProduct || !capturedFaceB64)', handlerIdx);
    expect(lockSetIdx).toBeGreaterThan(handlerIdx);
    expect(lockSetIdx).toBeLessThan(missingIdx);
  });
});
