import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ArrowLeftRight, ArrowRight, Check, Compass, Home, ShieldAlert, Timer } from 'lucide-react';
import { api, Bay, Member } from '../services/api';
import { TeeboxTileCard } from './TeeboxTileCard';
import { TimeMaster } from '../utils/timeMaster';
import { maskDisplayName } from '../utils/masking';
import {
  BLOCKED_BAY_STATUSES,
  evaluateBayHardwareState,
  isBayOwnedWithActiveSession,
  isBayTrulyAvailableForKiosk,
  resolveCanonicalBayStatus,
  resolveKioskSimulatorBadgeLabel,
} from '../utils/bayStatusGuard';
import {
  sortBaysByNumber,
  formatFloorDisplayLabel,
  parseNullableFloorNumber,
  normalizeBayNumberOrder,
  type BayNumberOrder,
} from '../utils/floorUtils';
import { useKioskSettings } from '../stores/kioskSettings';

interface TeeboxMapProps {
  member?: Member | null;
  memberNo?: string;
  memberName?: string;
  authChannel?: string | null;
  isMoveMode?: boolean; // 타석 이동 모드 여부
  lang?: 'KO' | 'EN';
  bayNumberOrder?: BayNumberOrder;
  justAllocatedBayNo?: number | null;
  feedbackCountdown?: number | null;
  onCancelCountdown?: () => void;
  onBaySelected: (bayNo: number, sourceBayNo?: number) => Promise<boolean | void> | boolean | void;
  onCancel: () => void;
  onGoPractice?: () => void;
  onReauthenticate?: () => void;
  bays: Bay[];
  onRefreshBays: () => void;
  selectedZoneIds?: (string | number)[];
}

// 🛡️ 시각 표시 KST 오전/오후/새벽 친절 정규화 헬퍼 (ISO UTC 원시 문자열 및 비-KST 호스트 타임존 오차 방어)
const formatEndTime = (timeStr?: string | null): string => {
  if (!timeStr || !String(timeStr).trim()) return '';
  const hhmm = /^\d{2}:\d{2}:\d{2}$/.test(timeStr)
    ? timeStr.slice(0, 5)
    : TimeMaster.formatEndTime(timeStr);
  return TimeMaster.formatDisplayTime(hhmm, 'KO', hhmm);
};

// 🛡️ [W3P2] 선점 타석 해제 네트워크/만료 에러 시에도 로컬 선택 상태를 반드시 정화하는 안전 래퍼
export const safeReleaseSelectedBay = async (
  bayNo: number | null,
  releaseFn: (targetBayNo: number) => Promise<unknown>,
  onCleaned?: () => void
): Promise<boolean> => {
  if (bayNo === null || !Number.isFinite(bayNo) || bayNo <= 0) {
    return false;
  }
  try {
    await releaseFn(bayNo);
    return true;
  } catch (err) {
    console.warn(`[TeeboxMap] releaseBay(${bayNo}) fallback cleanup after error:`, err);
    return false;
  } finally {
    onCleaned?.();
  }
};

export const TeeboxMap: React.FC<TeeboxMapProps> = ({
  member,
  memberNo,
  memberName,
  authChannel,
  isMoveMode = false,
  lang = 'KO',
  bayNumberOrder,
  justAllocatedBayNo = null,
  feedbackCountdown = null,
  onCancelCountdown,
  onBaySelected,
  onCancel,
  onGoPractice,
  onReauthenticate,
  bays,
  onRefreshBays,
  selectedZoneIds = []
}) => {
  const { settings } = useKioskSettings();
  const effectiveBayOrder = normalizeBayNumberOrder(bayNumberOrder ?? settings.bayNumberOrder);
  const [activeFloor, setActiveFloor] = useState<number>(1);
  const [selectedBayNo, setSelectedBayNo] = useState<number | null>(null);
  const [preoccupyLoading, setPreoccupyLoading] = useState(false);
  const [lockingBayNo, setLockingBayNo] = useState<number | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [countdown, setCountdown] = useState<number>(60); // 선점 락 카운트다운 (1분)
  const hasAutoFocusedFloorRef = useRef(false);
  const isLockingRef = useRef(false);
  const isMountedRef = useRef(true);
  const baysRef = useRef(bays);
  baysRef.current = bays;

  const effMemberNo = member?.member_no || memberNo;
  const effMemberName = (member?.member_name || memberName || '').trim();
  const effAuthChannel = member?.auth_channel || authChannel;

  const [fallbackMoveBay, setFallbackMoveBay] = useState<Bay | null>(null);

  useEffect(() => {
    if (!isMoveMode || !effMemberNo) {
      setFallbackMoveBay(null);
      return;
    }
    let mounted = true;
    api.getMemberCheckinReservations(effMemberNo, effAuthChannel).then((resList) => {
      if (!mounted || !Array.isArray(resList)) return;
      const statusPriority: Record<string, number> = {
        USE: 1,
        OCCUPIED: 1,
        IN_USE: 1,
        PREPARE: 2,
        CHK: 3,
        QUEUE: 3,
        QUEUED: 3,
        WAIT: 3,
        RSV: 4,
        CONFIRMED: 4,
        RESERVED: 4,
        REQ: 5,
      };
      const practiceReservations = resList
        .filter((r) => {
          const st = String(r.status_cd || '').toUpperCase();
          if (!(st in statusPriority)) return false;
          if (['HOLD', 'UNPAID'].includes(String(r.payment_status || '').toUpperCase())) return false;
          const facType = String(r.facility_type || r.resource_type || 'BAY').toUpperCase();
          if (facType !== 'BAY') return false;
          const catId = String(r.category_id || '').toUpperCase();
          if (['PAR3', 'SCREEN', 'ROOM'].includes(catId)) return false;
          const bNo = Number(r.bay_no ?? r.resource_no ?? 0);
          return bNo > 0 && bNo < 1000;
        })
        .sort((a, b) => {
          const pa = statusPriority[String(a.status_cd || '').toUpperCase()] ?? 99;
          const pb = statusPriority[String(b.status_cd || '').toUpperCase()] ?? 99;
          return pa - pb;
        });

      const activeRes = practiceReservations[0];
      const activeResBayNo = Number(activeRes?.bay_no ?? activeRes?.resource_no ?? 0);
      if (activeRes && activeResBayNo > 0) {
        const matchedBay = baysRef.current.find(b => Number(b.bay_no) === activeResBayNo);
        const isPhysicallyOwnedByMe = isBayOwnedWithActiveSession(matchedBay, effMemberNo, effMemberName);

        if (isPhysicallyOwnedByMe && matchedBay) {
          setFallbackMoveBay(matchedBay);
        } else {
          // [BUG-V03] CHK/RSV 예약 회원의 타석이 현재 AVAILABLE이거나 앞사람(타인)이 이용 중일 때
          // 물리 타석의 상태/잔여시간으로 오염되지 않도록 예약 원장 기준 가상 타석 정보 합성
          const resStatus = String(activeRes.status_cd || 'CHK').toUpperCase();
          const fallbackMin = Number(matchedBay?.minutes_left ?? 0);
          const durMin = Number(activeRes.duration_min ?? fallbackMin) || fallbackMin;
          setFallbackMoveBay({
            bay_id: matchedBay?.bay_id ?? activeResBayNo,
            bay_no: activeResBayNo,
            floor_no: matchedBay?.floor_no || 1,
            type: matchedBay?.type ?? 'RIGHT',
            status: resStatus,
            current_member_no: effMemberNo,
            current_user_name: effMemberName,
            member_name: effMemberName,
            minutes_left: durMin,
            duration_min: durMin,
            start_time: activeRes.start_time || '',
            end_time: activeRes.end_time || '',
            res_id: activeRes.res_id,
          });
        }
      } else {
        setFallbackMoveBay(null);
      }
    }).catch((err) => {
      console.warn('[TeeboxMap] Move mode reservation lookup failed:', err);
    });
    return () => {
      mounted = false;
    };
  }, [isMoveMode, effMemberNo, effMemberName, effAuthChannel]);

  // [BUG-V01] 이동 모드 시 현재 회원이 점유/예약 중인 타석 정밀 검색
  // 1순위: 본인 member_no(또는 member_no 미존재 시 성명)로 실제 가동 중인 타석 (고장/점검 전환 활성 세션 포함, 동명이인 타인 member_no 절대 배제)
  const activeOwnedBay = isMoveMode
    ? (bays.find(b => isBayOwnedWithActiveSession(b, effMemberNo, effMemberName)) ?? null)
    : null;

  // 2순위: 차기 예약(next_res)으로 대기 중인 타석 (앞사람 타석 잔여시간 오염 방지를 위해 CHK 가상 상태로 래핑)
  const nextReservedOwnedBay = isMoveMode && !activeOwnedBay && !fallbackMoveBay
    ? (() => {
        const found = bays.find(b => {
          const nextCheckinSt = String(b.next_res_checkin_status || '').toUpperCase();
          if (!['CHK', 'RSV', 'CONFIRMED', 'QUEUE', 'QUEUED', 'WAIT', 'REQ', 'COMPLETED', 'PENDING', 'REQUESTED'].includes(nextCheckinSt)) return false;
          const nextMemNo = String(b.next_res_member_no || '').trim();
          if (nextMemNo !== '') {
            return Boolean(effMemberNo && nextMemNo === String(effMemberNo).trim());
          }
          const nextResName = String(b.next_res_name || '').trim();
          return effMemberName !== '' && nextResName === effMemberName;
        });
        if (!found) return null;
        const fallbackMin = Number(found.minutes_left ?? 0);
        const durMin = Number(found.next_res_duration_min ?? fallbackMin) || fallbackMin;
        const virtualBay: Bay = {
          ...found,
          status: 'CHK',
          status_info: { code: 'CHK', is_transferable: true },
          current_member_no: effMemberNo,
          current_user_name: effMemberName,
          member_name: effMemberName,
          minutes_left: durMin,
          duration_min: durMin,
          end_time: found.next_res_end_time || '',
          end_epoch_ms: undefined,
        };
        return virtualBay;
      })()
    : null;

  const currentBay = isMoveMode ? (activeOwnedBay || fallbackMoveBay || nextReservedOwnedBay) : null;

  const isLessonOnlyBay = useCallback((bay: Bay): boolean => {
    return Boolean(
      bay.is_lesson_only ||
      (bay.config_json ? (() => { try { return Boolean(JSON.parse(bay.config_json).is_lesson_only); } catch { return false; } })() : false)
    );
  }, []);

  // minutes_left 정밀 파싱 및 end_time/epoch SSOT fallback 계산
  const calculateRemMin = useCallback((bay: Bay | null | undefined): number => {
    if (!bay) return 0;
    const st = resolveCanonicalBayStatus(bay);
    if (['CHK', 'RSV', 'CONFIRMED', 'RESERVED', 'QUEUE', 'QUEUED', 'WAIT', 'REQ'].includes(st)) {
      const explicitMin = Number(bay.duration_min || bay.minutes_left || 0);
      if (explicitMin > 0) return explicitMin;
    }
    return TimeMaster.getRemainingMinutes(bay);
  }, []);

  const currentBayStatus = resolveCanonicalBayStatus(currentBay);
  const isReservedNotStarted = ['CHK', 'RSV', 'CONFIRMED', 'RESERVED', 'QUEUE', 'QUEUED', 'WAIT', 'REQ'].includes(currentBayStatus);
  const currentRemMin = calculateRemMin(currentBay);
  const isGlobalPaused = Boolean(
    bays.some(b => Boolean(b.is_global_paused) || String(b.pause_type || '').toUpperCase() === 'GLOBAL')
  );
  const isTimeRestricted = Boolean(
    isMoveMode &&
    currentBay &&
    !isReservedNotStarted &&
    (currentBay.status_info?.is_transferable === false || currentRemMin < 5)
  );
  const hasNoActiveBay = isMoveMode && !currentBay;

  // 컴포넌트 마운트 시 최신 타석 정보 강제 갱신
  useEffect(() => {
    onRefreshBays();
  }, [onRefreshBays]);

  // 선점 수동 해제 (네트워크 일시 장애나 만료 404 발생 시에도 선택 고착 방지)
  const handleRelease = useCallback(async () => {
    if (selectedBayNo !== null) {
      await safeReleaseSelectedBay(
        selectedBayNo,
        (no) => api.releaseBay(no),
        () => {
          setSelectedBayNo(null);
          onRefreshBays();
        }
      );
    }
  }, [selectedBayNo, onRefreshBays]);

  const isConfirmedRef = useRef(false);
  const selectedBayNoRef = useRef<number | null>(selectedBayNo);

  useEffect(() => {
    selectedBayNoRef.current = selectedBayNo;
  }, [selectedBayNo]);

  // 선점 락 제한시간 1초 간격 갱신 (state updater 내부 부작용 제거)
  useEffect(() => {
    if (selectedBayNo === null || isConfirmedRef.current) return;
    
    setCountdown(60);
    const timer = setInterval(() => {
      setCountdown(prev => {
        if (isConfirmedRef.current) {
          clearInterval(timer);
          return prev;
        }
        return prev <= 1 ? 0 : prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [selectedBayNo]);

  useEffect(() => {
    if (countdown > 0 || selectedBayNo === null || isConfirmedRef.current) return;
    void handleRelease();
    setErrorMsg(lang === 'KO' ? '선점 유효 시간이 초과되어 타석 선택이 자동 취소되었습니다.' : 'Pre-occupation lock expired.');
    setCountdown(60);
  }, [countdown, selectedBayNo, handleRelease, lang]);

  // 컴포넌트 실제 언마운트 시에만 미확정 선점 타석 자동 해제 Cleanup Guard
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (selectedBayNoRef.current !== null && !isConfirmedRef.current) {
        api.releaseBay(selectedBayNoRef.current).catch(err => console.error('TeeboxMap cleanup release failed:', err));
      }
    };
  }, []);

  // 타석 터치 - 원자적 선점(Pre-emption) 락 시도 (useCallback 가딩)
  const handleBayTouch = useCallback(async (bay: Bay) => {
    if (isLockingRef.current || preoccupyLoading) return;
    if (isTimeRestricted || hasNoActiveBay || isGlobalPaused) return;

    // [BUG-V04] 본인 현재/예정 타석 선택 차단
    if (isMoveMode && currentBay && Number(bay.bay_no) === Number(currentBay.bay_no)) {
      setErrorMsg(lang === 'KO' ? '현재 배정되어 있는 본인 타석으로는 이동할 수 없습니다.' : 'Cannot move to your current teebox.');
      return;
    }

    // [BUG-V04] 레슨 전용 타석 일반 선택 차단
    if (isLessonOnlyBay(bay)) {
      setErrorMsg(lang === 'KO' ? '레슨 전용 타석으로는 일반 셀프 이동 및 배정을 할 수 없습니다.' : 'Lesson-only teebox cannot be selected.');
      return;
    }

    const hwState = evaluateBayHardwareState(bay);
    if (hwState.isBlocked) {
      setErrorMsg(
        hwState.isBallEmpty
          ? (lang === 'KO' ? `${bay.bay_no}번 타석은 볼 공급 부족(볼박스 비었음) 상태로 이동 및 배정할 수 없습니다.` : 'Cannot select teebox due to ball shortage.')
          : (lang === 'KO' ? `${bay.bay_no}번 타석은 기기 점검/오류 상태로 이동 및 배정할 수 없습니다.` : 'Cannot select teebox under maintenance.')
      );
      return;
    }

    const canonicalStatus = resolveCanonicalBayStatus(bay);
    const isBlocked =
      hwState.isStatusBlocked ||
      bay.is_paused === true ||
      bay.is_global_paused === true;
    if (isBlocked) return;
    if (['OCCUPIED', 'USE', 'IN_USE', 'PREPARE'].includes(canonicalStatus)) {
      if (isMoveMode) {
        setErrorMsg(lang === 'KO' ? '이용 중인 타석으로는 즉시 이동할 수 없습니다. 빈 타석을 선택해 주세요.' : 'Cannot move to an occupied teebox. Please select an available teebox.');
      }
      return;
    }
    if (canonicalStatus === 'PRE_OCCUPIED' && bay.lock_terminal_id !== api.getTerminalId()) {
      setErrorMsg(lang === 'KO' ? '이미 다른 고객님께서 선택 중인 타석입니다.' : 'Teebox selected by another user.');
      return;
    }

    isLockingRef.current = true;
    try {
      // 동일 타석 재터치 시 선택 해제
      if (selectedBayNo === bay.bay_no) {
        await handleRelease();
        return;
      }

      // 기존에 선택했던 타석이 있었다면 안전 해제 (만료/일시 장애 시에도 신규 타석 선점 진행 보장)
      if (selectedBayNo !== null) {
        await safeReleaseSelectedBay(selectedBayNo, (no) => api.releaseBay(no));
        setSelectedBayNo(null);
        if (!isMountedRef.current) return;
      }

      isConfirmedRef.current = false;
      setErrorMsg('');
      setPreoccupyLoading(true);
      setLockingBayNo(bay.bay_no);

      try {
        const success = await api.preoccupyBay(bay.bay_no);
        // Why(SF-H04): preoccupyBay 통신 중 화면이 언마운트되면 cleanup 시점엔 selectedBayNoRef가 null이었으므로
        // 3분 유령 PRE_OCCUPIED 잠금을 남기지 않도록 응답 직후 즉시 보상 해제(releaseBay)를 호출한다.
        if (!isMountedRef.current) {
          if (success) {
            void api.releaseBay(bay.bay_no).catch((err) => {
              console.warn('[TeeboxMap] Unmount preoccupy rollback failed:', err);
            });
          }
          return;
        }
        if (success) {
          setSelectedBayNo(bay.bay_no);
        } else {
          setErrorMsg(
            api.resolvePreoccupyFailureMessage(
              '이미 다른 고객님이 선택 중인 타석입니다. 다른 타석을 선택해 주세요.',
              'This teebox is already being selected by another customer. Please choose another teebox.',
              lang
            )
          );
        }
      } catch {
        if (!isMountedRef.current) return;
        setErrorMsg(
          api.resolvePreoccupyFailureMessage(
            '이미 다른 고객님이 선택 중인 타석입니다. 다른 타석을 선택해 주세요.',
            'This teebox is already being selected by another customer. Please choose another teebox.',
            lang
          )
        );
      } finally {
        if (isMountedRef.current) {
          setPreoccupyLoading(false);
          setLockingBayNo(null);
          onRefreshBays(); // 즉시 상태 갱신
        }
      }
    } finally {
      isLockingRef.current = false;
    }
  }, [isTimeRestricted, hasNoActiveBay, isGlobalPaused, isMoveMode, currentBay, preoccupyLoading, selectedBayNo, onRefreshBays, lang, handleRelease]);

  // 배정 최종 확인 버튼 클릭 (useCallback 가딩)
  const handleConfirm = useCallback(async () => {
    if (selectedBayNo !== null && !isConfirmedRef.current && !isLockingRef.current && !isConfirming) {
      isConfirmedRef.current = true;
      setIsConfirming(true);
      let confirmed = false;
      try {
        const result = await onBaySelected(selectedBayNo, currentBay?.bay_no);
        confirmed = result !== false;
      } finally {
        // Why(SF-H05): onBaySelected가 false/예외로 미전환 종료 시 isConfirmedRef와 로컬 선점 선택을 즉시 해제해
        // 재시도 불가 고착 및 이미 해제된 타석의 이중 releaseBay를 차단한다. 성공(confirmed=true) 시 확정 상태 유지 + 로컬 선택 정리로
        // 완료 모달 뒤 언마운트/타이머 경로에서 방금 이동 완료된 타석을 releaseBay하는 회귀를 원천 차단한다.
        selectedBayNoRef.current = null;
        if (isMountedRef.current) {
          setSelectedBayNo(null);
          setIsConfirming(false);
        }
        if (!confirmed) {
          isConfirmedRef.current = false;
        }
      }
    }
  }, [selectedBayNo, onBaySelected, currentBay?.bay_no, isConfirming]);

  const getBayFloorNo = (b: Bay): number => parseNullableFloorNumber(b.floor_no ?? b.floor) ?? 1;

  // 🔄 [구역 카테고리 동적 격리] 명시적 매칭 구역(selectedZoneIds)이 있으면 최우선 반영(ROOM 등 포함), 미지정 시 기본 연습타석(PAR3/ROOM 제외) 표출 및 매장 타석 가로 배열 방향(ASC/DESC) 정렬
  const isBayInVisibleZone = (b: Bay): boolean => {
    const zCode = String(b.zone_code || b.zoneCode || '');
    if (zCode.toUpperCase() === 'PAR3') return false;
    if (selectedZoneIds && selectedZoneIds.length > 0) {
      return selectedZoneIds.some(zid =>
        String(zid).toUpperCase() === zCode.toUpperCase() ||
        String(zid).toUpperCase() === String(b.category_id || '').toUpperCase()
      );
    }
    if (zCode.toUpperCase() === 'ROOM') return false;
    return true;
  };

  const floorBays = sortBaysByNumber(
    bays.filter(b => isBayInVisibleZone(b) && getBayFloorNo(b) === activeFloor),
    effectiveBayOrder
  );

  const availableFloors = Array.from(
    new Set(
      bays
        .filter(isBayInVisibleZone)
        .map(b => getBayFloorNo(b))
    )
  ).sort((a, b) => a - b);
  const floorTabs = availableFloors.length > 0 ? availableFloors : [1];

  // [BUG-V07] 현재 이용 중인 타석 층으로 초기 탭 자동 포커싱 및 유효 층 동기화
  useEffect(() => {
    const currentFloor = currentBay ? getBayFloorNo(currentBay) : null;
    if (isMoveMode && currentFloor && !hasAutoFocusedFloorRef.current) {
      if (floorTabs.includes(currentFloor)) {
        setActiveFloor(currentFloor);
        hasAutoFocusedFloorRef.current = true;
        return;
      }
    }
    if (floorTabs.length > 0 && !floorTabs.includes(activeFloor)) {
      setActiveFloor(floorTabs[0]);
    }
  }, [isMoveMode, currentBay, floorTabs, activeFloor]);

  return (
    <div 
      onClickCapture={() => {
        if (feedbackCountdown !== null && onCancelCountdown) {
          onCancelCountdown();
        }
      }}
      style={{
        width: '100%',
        maxWidth: '100%',
        height: '100%',
        maxHeight: '100%',
        minHeight: 0,
        margin: '0 auto',
        padding: '20px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        background: '#FFFFFF',
        borderRadius: '26px',
        border: '1px solid var(--kiosk-border, #DDD8CA)',
        boxShadow: '0 24px 60px rgba(15, 36, 29, 0.12)',
        color: 'var(--kiosk-ink, #0F241D)',
        boxSizing: 'border-box',
        overflow: 'hidden',
      }}
    >
      {/* 타석 맵 헤더 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div
            style={{
              width: '58px',
              height: '58px',
              borderRadius: '20px',
              background: 'var(--kiosk-primary, #143B2E)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 14px rgba(15, 36, 29, 0.25)'
            }}
          >
            {isMoveMode ? (
              <ArrowLeftRight size={30} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} strokeWidth={2.5} />
            ) : (
              <Compass size={30} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} strokeWidth={2.5} />
            )}
          </div>
          <div>
            <h2 style={{ fontSize: '36px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.8px' }}>
              {isMoveMode ? (lang === 'KO' ? '타석 이동' : 'Move Teebox') : (lang === 'KO' ? '이용하실 타석 선택' : 'Select Practice Teebox')}
            </h2>
            {memberName && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px', flexWrap: 'wrap' }}>
                <p style={{ fontSize: '21px', color: '#4b5563', margin: 0, fontWeight: 600 }}>
                  <strong style={{ color: '#111827', fontWeight: 800 }}>{maskDisplayName(memberName)}</strong> {isMoveMode ? (lang === 'KO' ? '님의 이용 중인 타석' : '— Active Teebox') : '님'}
                </p>
                {onReauthenticate && (
                  <button
                    type="button"
                    data-testid="teebox-map-reauthenticate-btn"
                    onClick={onReauthenticate}
                    style={{
                      height: '38px',
                      padding: '0 14px',
                      borderRadius: '999px',
                      background: 'var(--kiosk-canvas, #F5F3EC)',
                      border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                      color: 'var(--kiosk-ink-mid, #2E3A35)',
                      fontSize: '14px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {lang === 'KO' ? '다른 회원으로 변경' : 'Switch Member'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 우측 컨트롤 (미보유 시 돌아가기 버튼, 정상 시 층별 탭 전환 스위치) */}
        {isMoveMode && hasNoActiveBay ? (
          <button
            onClick={onCancel}
            style={{
              background: 'var(--kiosk-canvas, #F5F3EC)',
              border: 'none',
              color: 'var(--kiosk-ink, #0F241D)',
              padding: '14px 28px',
              borderRadius: '20px',
              cursor: 'pointer',
              fontSize: '17px',
              fontWeight: 700,
              transition: 'all 0.2s ease',
              boxShadow: '0 2px 8px rgba(0,0,0,0.04)'
            }}
            onMouseOver={(e) => e.currentTarget.style.background = '#e8e8ed'}
            onMouseOut={(e) => e.currentTarget.style.background = 'var(--kiosk-canvas, #F5F3EC)'}
          >
            {lang === 'KO' ? '이전으로 돌아가기' : 'Go Back'}
          </button>
        ) : (
          <div
            style={{
              display: 'flex',
              padding: '6px',
              borderRadius: '20px',
              background: 'var(--kiosk-recessed-deep, #E6E2D6)',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              gap: '8px',
              boxShadow: 'inset 0 2px 4px rgba(15, 36, 29, 0.05)',
            }}
          >
            {floorTabs.map(f => {
              const isFloorActive = activeFloor === f;

              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setActiveFloor(f)}
                  style={{
                    height: '56px',
                    minWidth: '124px',
                    padding: '0 24px',
                    fontSize: '22px',
                    fontWeight: 900,
                    borderRadius: '14px',
                    border: isFloorActive ? '2px solid var(--kiosk-primary, #143B2E)' : '2px solid transparent',
                    cursor: 'pointer',
                    color: isFloorActive ? 'var(--kiosk-surface-soft, #FAF8F2)' : 'var(--kiosk-ink-body, #4D5A54)',
                    background: isFloorActive
                      ? 'linear-gradient(145deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)'
                      : 'transparent',
                    boxShadow: isFloorActive
                      ? '0 8px 20px rgba(15, 36, 29, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
                      : 'none',
                    transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '10px',
                    whiteSpace: 'nowrap',
                    letterSpacing: '-0.3px',
                  }}
                >
                  {isFloorActive && (
                    <span
                      style={{
                        width: '10px',
                        height: '10px',
                        borderRadius: '50%',
                        backgroundColor: 'var(--kiosk-accent-hi, #DFC086)',
                        boxShadow: '0 0 8px rgba(223, 192, 134, 0.7)',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span>{formatFloorDisplayLabel(f)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 🛡️ 타석 미보유 회원 전용 Full-Width Empty State 안내 뷰 */}
      {isMoveMode && hasNoActiveBay ? (
        <div style={{
          padding: '64px 40px',
          borderRadius: '24px',
          background: 'var(--kiosk-surface-soft, #FAF8F2)',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          gap: '24px',
          minHeight: '440px'
        }}>
          <div style={{
            width: '96px',
            height: '96px',
            borderRadius: '50%',
            background: 'rgba(234, 88, 12, 0.1)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: '2px solid rgba(234, 88, 12, 0.25)',
            boxShadow: '0 8px 24px rgba(234, 88, 12, 0.15)'
          }}>
            <ArrowLeftRight size={48} color="#ea580c" strokeWidth={2.4} />
          </div>

          <div>
            <h3 style={{ fontSize: '32px', fontWeight: 900, color: '#111827', margin: '0 0 16px 0', letterSpacing: '-0.5px' }}>
              {lang === 'KO' ? '현재 이용 중인 타석이 없습니다' : 'No Active Teebox Found'}
            </h3>
            <p style={{ fontSize: '23px', color: '#1f2937', lineHeight: 1.75, margin: 0, fontWeight: 600, maxWidth: '720px' }}>
              {lang === 'KO' ? (
                <>
                  <strong style={{ color: '#111827', fontWeight: 800 }}>{maskDisplayName(memberName, '고객')}</strong> 회원님 명의로 점유 중인 타석을 찾을 수 없습니다.<br/>
                  무인 키오스크의 <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>[타석 이동]</strong>은 현재 연습 중인 타석의 위치를 변경하는 메뉴입니다.<br/>
                  새로운 타석을 배정받으시려면 <strong style={{ color: 'var(--kiosk-primary, #143B2E)', textDecoration: 'underline' }}>[타석 배정]</strong> 메뉴를 이용해 주세요.
                </>
              ) : (
                <>
                  <strong style={{ color: '#111827', fontWeight: 800 }}>{maskDisplayName(memberName, 'Customer')}</strong> does not have an active teebox at this store.<br/>
                  <strong style={{ color: 'var(--kiosk-primary, #143B2E)' }}>[Move Teebox]</strong> is only for changing your currently occupied practice spot.<br/>
                  To get a new teebox, please use the <strong style={{ color: 'var(--kiosk-primary, #143B2E)', textDecoration: 'underline' }}>[Practice Teebox]</strong> menu.
                </>
              )}
            </p>
          </div>

          <div style={{ display: 'flex', gap: '16px', marginTop: '12px' }}>
            {onGoPractice && (
              <button
                onClick={onGoPractice}
                style={{
                  background: 'var(--kiosk-primary, #143B2E)',
                  color: '#ffffff',
                  border: 'none',
                  padding: '20px 44px',
                  borderRadius: '999px',
                  fontSize: '22px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '12px',
                  boxShadow: '0 8px 24px rgba(5, 150, 105, 0.25)',
                  transition: 'all 0.2s ease'
                }}
                onMouseOver={(e) => e.currentTarget.style.transform = 'translateY(-2px)'}
                onMouseOut={(e) => e.currentTarget.style.transform = 'none'}
              >
                <Compass size={22} />
                <span>{lang === 'KO' ? '타석 배정하기' : 'Assign Practice Teebox'}</span>
              </button>
            )}
            <button
              onClick={onCancel}
              style={{
                background: 'var(--kiosk-ink, #0F241D)',
                color: '#ffffff',
                border: 'none',
                padding: '20px 44px',
                borderRadius: '999px',
                fontSize: '22px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '12px',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
                transition: 'all 0.2s ease'
              }}
              onMouseOver={(e) => e.currentTarget.style.transform = 'translateY(-2px)'}
              onMouseOut={(e) => e.currentTarget.style.transform = 'none'}
            >
              <Home size={22} />
              <span>{lang === 'KO' ? '메인 화면으로 돌아가기' : 'Return to Main Dashboard'}</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* 매장 전체 볼회수(일시정지) 배너 — 타석 이동·신규 배정 모드 모두 노출 (SF-M03) */}
          {isGlobalPaused && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                borderRadius: '20px',
                padding: '20px 24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexShrink: 0
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                <div style={{ width: '48px', height: '48px', borderRadius: '14px', background: '#fee2e2', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <ShieldAlert size={26} style={{ color: '#dc2626' }} />
                </div>
                <div>
                  <h3 style={{ fontSize: '19px', fontWeight: 900, color: '#991b1b', margin: 0 }}>
                    ⏸️ 매장 볼회수(전체 일시정지) 중 타석 {isMoveMode ? '이동' : '배정'} 제한
                  </h3>
                  <p style={{ fontSize: '14px', color: '#b91c1c', margin: '4px 0 0 0', fontWeight: 600 }}>
                    현재 매장 볼회수(전체 일시정지)가 진행 중입니다. 볼회수 종료 후 타석 {isMoveMode ? '이동' : '배정'}을 이용해 주세요.
                  </p>
                </div>
              </div>
              <button
                onClick={onCancel}
                style={{
                  padding: '12px 22px',
                  borderRadius: '999px',
                  background: 'var(--kiosk-ink, #0F241D)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '14px',
                  cursor: 'pointer'
                }}
              >
                메인으로 복귀
              </button>
            </div>
          )}

          {/* 타석 이동(MOVE_BAY) 전용 오버레이 헤더 패널 */}
          {isMoveMode && !isGlobalPaused && (
            <>
              {isTimeRestricted ? (
                <div
                  style={{
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    borderRadius: '20px',
                    padding: '20px 24px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexShrink: 0
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                    <div style={{ width: '48px', height: '48px', borderRadius: '14px', background: '#fee2e2', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <ShieldAlert size={26} style={{ color: '#dc2626' }} />
                    </div>
                    <div>
                      <h3 style={{ fontSize: '19px', fontWeight: 900, color: '#991b1b', margin: 0 }}>
                        ⏱️ 타석 이동 불가 (잔여시간 5분 미만)
                      </h3>
                      <p style={{ fontSize: '14px', color: '#b91c1c', margin: '4px 0 0 0', fontWeight: 600 }}>
                        현재 이용 중인 <strong>{currentBay?.bay_no}번 타석</strong>의 남은 시간이 5분 미만(<strong>{currentRemMin}분 남음</strong>)이므로 자리 이동이 제한됩니다.
                      </p>
                    </div>
                  </div>
                  <span
                    style={{
                      fontSize: '13px',
                      fontWeight: 800,
                      color: '#dc2626',
                      background: '#ffffff',
                      border: '1px solid #fecaca',
                      padding: '8px 16px',
                      borderRadius: '999px'
                    }}
                  >
                    이용 종료 임박
                  </span>
                </div>
              ) : (
                <div
                  style={{
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    borderRadius: '24px',
                    padding: '20px 24px',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px 20px',
                    boxShadow: '0 4px 16px rgba(0,0,0,0.04)',
                    flexShrink: 0,
                    overflow: 'hidden'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flex: '1 1 520px', minWidth: 0 }}>
                    <div
                      style={{
                        background: '#ffffff',
                        width: '60px',
                        height: '60px',
                        borderRadius: '20px',
                        border: '1px solid var(--kiosk-border, #DDD8CA)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.05)',
                        flexShrink: 0
                      }}
                    >
                      <ArrowLeftRight size={30} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: '14px',
                            fontWeight: 800,
                            background: isReservedNotStarted ? 'var(--kiosk-amber-bg, #FAF0E4)' : 'var(--kiosk-sage-bg, #E3F2EA)',
                            color: isReservedNotStarted ? '#824610' : 'var(--kiosk-primary, #143B2E)',
                            padding: '4px 12px',
                            borderRadius: '999px',
                            whiteSpace: 'nowrap',
                            flexShrink: 0
                          }}
                        >
                          {isReservedNotStarted ? '사전체크인/예약 대기 중' : '현재 이용 중'}
                        </span>
                        <h3 style={{ fontSize: '26px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.5px', whiteSpace: 'nowrap', flexShrink: 0 }}>
                          {currentBay?.bay_no}번 타석
                        </h3>
                        {selectedBayNo !== null && (
                          <>
                            <span style={{ fontSize: '20px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 900, flexShrink: 0 }}>➔</span>
                            <span
                              style={{
                                fontSize: '14px',
                                fontWeight: 800,
                                background: 'var(--kiosk-ink, #0F241D)',
                                color: '#ffffff',
                                padding: '4px 12px',
                                borderRadius: '999px',
                                whiteSpace: 'nowrap',
                                flexShrink: 0
                              }}
                            >
                              이동 대상
                            </span>
                            <h3 style={{ fontSize: '26px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', margin: 0, letterSpacing: '-0.5px', whiteSpace: 'nowrap', flexShrink: 0 }}>
                              {selectedBayNo}번 타석
                            </h3>
                          </>
                        )}
                      </div>
                      <p style={{ fontSize: '16px', color: '#374151', margin: '6px 0 0 0', fontWeight: 600, wordBreak: 'keep-all' }}>
                        회원명: <strong style={{ color: '#111827', fontWeight: 800 }}>{maskDisplayName(memberName)}</strong> | {isReservedNotStarted ? '예정 이용 시간: ' : '이용 잔여 시간: '}
                        <strong style={{ color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800 }}>{currentRemMin}분</strong> {currentBay?.end_time ? `(${formatEndTime(currentBay.end_time)} 종료)` : ''}
                      </p>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flex: '0 1 auto', minWidth: 0, marginLeft: 'auto' }}>
                    <div style={{ fontSize: '16px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800 }}>잔여시간 100% 보전 (상품 호환)</div>
                    <div style={{ fontSize: '15px', color: (preoccupyLoading && lockingBayNo !== null) ? 'var(--kiosk-primary, #143B2E)' : (selectedBayNo !== null ? 'var(--kiosk-ink, #0F241D)' : '#6b7280'), marginTop: '4px', fontWeight: ((preoccupyLoading && lockingBayNo !== null) || selectedBayNo !== null) ? 700 : 600, wordBreak: 'keep-all' }}>
                      {preoccupyLoading && lockingBayNo !== null
                        ? (lang === 'KO'
                          ? `${lockingBayNo}번 타석 선점 상태를 확인하고 있습니다...`
                          : `Checking availability for Teebox ${lockingBayNo}...`)
                        : selectedBayNo !== null
                        ? `하단 [${isMoveMode ? '타석 이동 확정' : '선택 완료'}] 버튼을 누르면 즉시 이동됩니다.`
                        : '이동을 원하시는 빈 타석 카드를 선택해 주세요.'}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

      {/* ⏱ 5초 배정 완료 확인 안내 피드백 바 */}
      {feedbackCountdown !== undefined && feedbackCountdown !== null && (
        <div style={{
          width: '100%',
          background: 'var(--kiosk-sage-bg, #E3F2EA)',
          borderRadius: '18px',
          padding: '16px 24px',
          border: '2px solid var(--kiosk-sage-border-soft, #9CCAB3)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          color: 'var(--kiosk-primary, #143B2E)',
          flexShrink: 0
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span style={{ fontSize: '20px' }}>✨</span>
            <div>
              <span style={{ fontSize: '17px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', display: 'block' }}>
                {lang === 'KO' ? `${justAllocatedBayNo}번 타석 배정이 성공적으로 완료되었습니다!` : `Bay ${justAllocatedBayNo} Allocation Confirmed!`}
              </span>
              <span style={{ fontSize: '13px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 600 }}>
                {lang === 'KO' ? '타석 타일에서 이용 중 상태를 확인하세요.' : 'Check active status on the tile below.'}
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <span style={{ fontSize: '16px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)' }}>
              ⏱ {feedbackCountdown}초 후 메인으로
            </span>
            <button
              onClick={onCancel}
              style={{
                padding: '9px 18px',
                borderRadius: '999px',
                background: 'var(--kiosk-ink, #0F241D)',
                color: '#ffffff',
                border: 'none',
                fontWeight: 800,
                fontSize: '13px',
                cursor: 'pointer'
              }}
            >
              {lang === 'KO' ? '지금 메인으로' : 'Go Home Now'}
            </button>
          </div>
        </div>
      )}

      {/* 에러 또는 주의 알림 */}
      {errorMsg && (
        <div
          style={{
            background: '#fef2f2',
            border: '1px solid #fecaca',
            padding: '12px 18px',
            borderRadius: '14px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexShrink: 0
          }}
        >
          <ShieldAlert size={20} style={{ color: '#dc2626' }} />
          <span style={{ fontSize: '15px', fontWeight: 700, color: '#991b1b' }}>{errorMsg}</span>
        </div>
      )}

      {/* 상태 안내 범례 및 층별 장비 스펙 통합 바 */}
      <div 
        style={{ 
          display: 'flex', 
          justifyContent: 'space-between', 
          alignItems: 'center',
          background: 'var(--kiosk-canvas, #F5F3EC)', 
          padding: '14px 20px', 
          borderRadius: '16px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          flexShrink: 0
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
            <div style={{ width: '14px', height: '14px', borderRadius: '4px', backgroundColor: '#ffffff', border: '2px solid rgba(0,0,0,0.15)' }} />
            <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-ink, #0F241D)' }}>이용 가능</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
            <div style={{ width: '14px', height: '14px', borderRadius: '4px', backgroundColor: '#f4f4f6', border: '1px solid #d1d5db' }} />
            <span style={{ fontSize: '14px', fontWeight: 700, color: '#515154' }}>이용 중 (잔여시간)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
            <div style={{ width: '14px', height: '14px', borderRadius: '4px', backgroundColor: 'var(--kiosk-sage-bg, #E3F2EA)', border: '2px solid var(--kiosk-primary, #143B2E)' }} />
            <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)' }}>현재 내 타석</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
            <div style={{ width: '14px', height: '14px', borderRadius: '4px', backgroundColor: 'var(--kiosk-primary, #143B2E)', border: '2px solid #10b981' }} />
            <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)' }}>선택 완료</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
            <div style={{ width: '14px', height: '14px', borderRadius: '4px', backgroundColor: '#fee2e2', border: '1px solid #fecaca' }} />
            <span style={{ fontSize: '14px', fontWeight: 700, color: '#991b1b' }}>점검/고장</span>
          </div>
        </div>

        <span style={{ fontSize: '13px', color: 'var(--kiosk-ink-muted, #6A7570)', fontWeight: 600 }}>
          ⛳ 층별 장비 스펙:{' '}
          <strong style={{ color: 'var(--kiosk-ink, #0F241D)', fontWeight: 800 }}>
            {(() => {
              const floorLabel = formatFloorDisplayLabel(activeFloor);
              if (!floorBays || floorBays.length === 0) return `${floorLabel} 타석 정보 없음`;
              const minBay = Math.min(...floorBays.map((b) => b.bay_no));
              const maxBay = Math.max(...floorBays.map((b) => b.bay_no));
              const availCnt = floorBays.filter((b) => isBayTrulyAvailableForKiosk(b)).length;
              const sims = Array.from(
                new Set(
                  floorBays
                    .map((b) => {
                      const st = b.simulator_type || (b.config_json ? (() => { try { return JSON.parse(b.config_json).simulator_type; } catch { return null; } })() : null);
                      const label = resolveKioskSimulatorBadgeLabel(st);
                      return label === 'VX' ? 'Kakao VX' : label;
                    })
                    .filter(Boolean)
                )
              );
              const simLabel = sims.length > 0 ? sims.join(' / ') : '타석 센서';
              const bayRangeText = effectiveBayOrder === 'DESC' ? `${maxBay}~${minBay}번` : `${minBay}~${maxBay}번`;
              return `${floorLabel} ${simLabel} (${bayRangeText} · 빈 타석 ${availCnt}석)`;
            })()}
          </strong>
        </span>
      </div>


      {/* 실시간 타석 배치도 그리드 (TeeboxTileCard SSOT 100% 통합) */}
      <div 
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(5, 1fr)",
          gap: "10px",
          background: 'var(--kiosk-recessed, #EDEAE1)',
          padding: "10px",
          borderRadius: "18px",
          border: "1px solid var(--kiosk-border, #DDD8CA)",
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          alignContent: "start",
          WebkitOverflowScrolling: "touch"
        }}
      >
        {floorBays.length === 0 ? (
          <div style={{ gridColumn: "span 5", display: "flex", justifyContent: "center", alignItems: "center", height: "240px", color: "#9ca3af", fontSize: "18px", fontWeight: 700 }}>
            {lang === "KO" ? `${formatFloorDisplayLabel(activeFloor)}에 가용한 타석 정보가 없습니다.` : `No teebox information available on floor ${formatFloorDisplayLabel(activeFloor)}.`}
          </div>
        ) : (
          floorBays.map((bay) => {
            const isSelected = selectedBayNo === bay.bay_no;
            const isCurrentMyBay = Boolean(isMoveMode && currentBay && Number(currentBay.bay_no) === Number(bay.bay_no));

            return (
              <TeeboxTileCard
                key={bay.bay_no}
                bay={bay}
                isSelected={isSelected}
                isCurrentMyBay={isCurrentMyBay}
                isMoveMode={isMoveMode}
                isLocking={lockingBayNo === bay.bay_no}
                lang={lang}
                onSelect={(bayNo) => {
                  const target = floorBays.find((b) => b.bay_no === bayNo);
                  if (target) handleBayTouch(target);
                }}
              />
            );
          })
        )}
      </div>

      {/* 하단 최종 조작 액션 바 */}
      <div 
        style={{ 
          display: 'flex', 
          justifyContent: 'space-between', 
          alignItems: 'center', 
          borderTop: '1px solid var(--kiosk-border, #DDD8CA)', 
          paddingTop: '20px',
          flexShrink: 0
        }}
      >
        <div>
          {isMoveMode && currentBay && selectedBayNo !== null ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <div
                style={{
                  background: '#ffffff',
                  border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                  borderRadius: '22px',
                  padding: '14px 26px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '22px',
                  boxShadow: '0 8px 22px rgba(5, 150, 105, 0.10)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <span style={{ fontSize: '13px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>이전 타석</span>
                  <span style={{ fontSize: '28px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', fontVariantNumeric: 'tabular-nums' }}>{currentBay.bay_no}번</span>
                </div>
                <ArrowLeftRight size={26} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <span style={{ fontSize: '13px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 800 }}>이동할 타석</span>
                  <span style={{ fontSize: '28px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', fontVariantNumeric: 'tabular-nums' }}>{selectedBayNo}번</span>
                </div>
                <div style={{ width: '1px', height: '40px', background: 'var(--kiosk-border, #DDD8CA)', margin: '0 4px' }} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                  <span style={{ fontSize: '18px', color: 'var(--kiosk-ink, #0F241D)', fontWeight: 900, fontVariantNumeric: 'tabular-nums' }}>
                    남은 {currentRemMin}분 100% 보전
                  </span>
                  <span style={{ fontSize: '14px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                    {currentBay.end_time ? `${formatEndTime(currentBay.end_time)} 종료 · ` : ''}선점 락: {countdown}초 남음
                  </span>
                </div>
              </div>
            </div>
          ) : selectedBayNo !== null ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div
                style={{
                  background: '#ffffff',
                  border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                  padding: '14px 24px',
                  borderRadius: '18px',
                  fontSize: '19px',
                  fontWeight: 800,
                  color: 'var(--kiosk-ink, #0F241D)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  boxShadow: '0 6px 18px rgba(5, 150, 105, 0.10)',
                }}
              >
                <Check size={22} strokeWidth={3} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                <span>
                  선택된 타석: <strong style={{ color: 'var(--kiosk-primary, #143B2E)', fontSize: '26px', fontVariantNumeric: 'tabular-nums' }}>{selectedBayNo}</strong>번
                </span>
              </div>
              <span style={{ fontSize: '15px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                (배정 대기 시간: {countdown}초 남음)
              </span>
            </div>
          ) : (
            <span style={{ fontSize: '18px', color: (isTimeRestricted || isGlobalPaused) ? '#dc2626' : '#6b7280', fontWeight: 700 }}>
              {isMoveMode 
                ? isGlobalPaused
                  ? '⏸️ 매장 볼회수(전체 일시정지) 중에는 타석 이동이 제한됩니다.'
                  : isTimeRestricted 
                  ? '⏱️ 이용 종료 임박(5분 미만)으로 자리 이동이 불가능합니다.' 
                  : hasNoActiveBay 
                  ? '현재 이용 중인 타석이 없습니다.' 
                  : '이동하실 목적지 빈 타석을 선택해 주세요.'
                : '배정하실 타석 카드를 터치하여 선택해 주세요.'}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: '14px' }}>
          {(() => {
            const isConfirmDisabled =
              selectedBayNo === null || preoccupyLoading || isConfirming || isTimeRestricted || hasNoActiveBay || isGlobalPaused;
            return (
              <button
                onClick={handleConfirm}
                disabled={isConfirmDisabled}
                className={
                  isConfirmDisabled
                    ? undefined
                    : 'decision-tactile-btn decision-btn-emerald kiosk-action-tactile-btn'
                }
                style={
                  isConfirmDisabled
                    ? {
                        padding: '0 40px',
                        height: '70px',
                        borderRadius: '999px',
                        fontSize: '22px',
                        fontWeight: 800,
                        border: 'none',
                        background: '#e5e7eb',
                        color: 'var(--kiosk-ink-sub, #5A6862)',
                        cursor: 'not-allowed',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '10px',
                      }
                    : {
                        height: '70px',
                        padding: '0 40px',
                        fontSize: '22px',
                      }
                }
              >
                <span style={{ position: 'relative', zIndex: 2 }}>
                  {isConfirming
                    ? (lang === 'KO' ? '이동 처리 중...' : 'Moving...')
                    : preoccupyLoading
                    ? '선점 처리 중...'
                    : isMoveMode
                    ? '타석 이동 확정'
                    : '선택 완료'}
                </span>
                {!isConfirmDisabled && (
                  <ArrowRight size={22} strokeWidth={2.6} className="decision-btn-arrow" style={{ position: 'relative', zIndex: 2 }} />
                )}
              </button>
            );
          })()}
        </div>
      </div>

      {/* ✨ 타석 이동 확정 중앙 모달 (26타석+ 스크롤 환경에서도 즉시 1-탭 확정 보장) */}
      {isMoveMode &&
        selectedBayNo !== null &&
        currentBay &&
        !isTimeRestricted &&
        !hasNoActiveBay &&
        !isGlobalPaused &&
        feedbackCountdown === null && (
          <div
            data-testid="teebox-move-confirm-modal"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9500,
              background: 'rgba(15, 23, 42, 0.48)',
              backdropFilter: 'blur(6px)',
              WebkitBackdropFilter: 'blur(6px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '24px 24px 120px 24px',
            }}
          >
            <div
              style={{
                width: '100%',
                maxWidth: '640px',
                background: '#ffffff',
                borderRadius: '32px',
                padding: '36px 34px',
                boxShadow: '0 32px 80px rgba(15, 23, 42, 0.28)',
                border: '2px solid rgba(15, 23, 42, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: '24px',
                textAlign: 'center',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <span style={{ fontSize: '15px', fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)' }}>
                  {lang === 'KO' ? '타석 이동 확인' : 'Teebox Move'}
                </span>
                <h3 style={{ fontSize: '30px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.6px' }}>
                  {lang === 'KO' ? '선택하신 타석으로 이동할까요?' : 'Confirm Teebox Move'}
                </h3>
              </div>

              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '24px',
                  padding: '24px 20px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '24px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                  <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)' }}>
                    {lang === 'KO' ? '현재 타석' : 'Current'}
                  </span>
                  <span style={{ fontSize: '38px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', fontVariantNumeric: 'tabular-nums' }}>
                    {currentBay.bay_no}번
                  </span>
                </div>
                <ArrowLeftRight size={32} strokeWidth={2.6} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                  <span style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)' }}>
                    {lang === 'KO' ? '이동 타석' : 'Target'}
                  </span>
                  <span style={{ fontSize: '38px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', fontVariantNumeric: 'tabular-nums' }}>
                    {selectedBayNo}번
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', color: 'var(--kiosk-ink-mid, #2E3A35)' }}>
                <span style={{ fontSize: '20px', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                  {lang === 'KO' ? `남은 ${currentRemMin}분 100% 보전` : `${currentRemMin} min remaining preserved`}
                  {currentBay.end_time ? ` (${formatEndTime(currentBay.end_time)} 종료)` : ''}
                </span>
                <span style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-sub, #5A6862)', fontVariantNumeric: 'tabular-nums' }}>
                  {lang === 'KO' ? `선점 유지 ${countdown}초` : `Lock held for ${countdown}s`}
                </span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.25fr', gap: '14px', marginTop: '4px' }}>
                <button
                  type="button"
                  data-testid="teebox-move-cancel-btn"
                  disabled={isConfirming}
                  onClick={() => void handleRelease()}
                  style={{
                    height: '72px',
                    borderRadius: '999px',
                    border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    color: 'var(--kiosk-ink-mid, #2E3A35)',
                    fontSize: '21px',
                    fontWeight: 800,
                    cursor: isConfirming ? 'not-allowed' : 'pointer',
                    opacity: isConfirming ? 0.6 : 1,
                  }}
                >
                  {lang === 'KO' ? '다른 타석 선택' : 'Choose Another'}
                </button>
                <button
                  type="button"
                  data-testid="teebox-move-confirm-btn"
                  disabled={isConfirming || preoccupyLoading}
                  onClick={() => void handleConfirm()}
                  style={{
                    height: '72px',
                    borderRadius: '999px',
                    border: 'none',
                    background: 'linear-gradient(135deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)',
                    color: 'var(--kiosk-surface-soft, #FAF8F2)',
                    fontSize: '22px',
                    fontWeight: 900,
                    cursor: (isConfirming || preoccupyLoading) ? 'not-allowed' : 'pointer',
                    boxShadow: '0 10px 24px rgba(5, 150, 105, 0.28)',
                    opacity: (isConfirming || preoccupyLoading) ? 0.7 : 1,
                  }}
                >
                  {isConfirming
                    ? (lang === 'KO' ? '타석 이동 중...' : 'Moving...')
                    : (lang === 'KO' ? '타석 이동 확정' : 'Confirm Move')}
                </button>
              </div>
            </div>
          </div>
        )}
        </>
      )}
    </div>
  );
};
