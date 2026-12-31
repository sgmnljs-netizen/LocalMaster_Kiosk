import React, { useEffect, useState, useRef } from 'react';
import { ArrowLeftRight, ArrowRight, Check, Compass, Layers, ShieldAlert, Timer, UserCheck, CreditCard, Users, X, Zap } from 'lucide-react';
import { api, Bay } from '../services/api';
import { TopTeeboxDashboard } from './TopTeeboxDashboard';
import { TeeboxTileCard } from './TeeboxTileCard';
import { TimeMaster } from '../utils/timeMaster';
import { KioskTimeDisplay } from './common/KioskTimeDisplay';
import { KioskLiveClock } from './KioskLiveClock';
import {
  BLOCKED_BAY_STATUSES,
  evaluateBayHardwareState,
  isBayTrulyAvailableForKiosk,
  resolveCanonicalBayStatus,
} from '../utils/bayStatusGuard';
import {
  sortFloorsAscending,
  sortBaysByNumber,
  formatFloorDisplayLabel,
  normalizeFloorZoneToken,
  normalizeBayNumberOrder,
  type BayNumberOrder,
} from '../utils/floorUtils';
import { useKioskSettings, type KioskTopDashboardMode } from '../stores/kioskSettings';

/**
 * 타석 배정 화면(PracticeSelect) 상단 현황판 표시 모드 산출.
 * Why: 'HIDDEN'(현황판 숨김) 옵션은 메인 대시보드(MAIN_DASHBOARD) 전용이며,
 *      타석 배정 시에는 전체 층 현황판·시계·닫기 버튼을 항상 유지한다.
 */
export function resolvePracticeTopDashboardMode(
  settingMode: KioskTopDashboardMode | undefined,
  floorCount: number,
  maxBaysPerFloor: number,
): Exclude<KioskTopDashboardMode, 'HIDDEN'> {
  if (settingMode === 'COMPACT_1ROW' || floorCount >= 4 || maxBaysPerFloor > 20) {
    return 'COMPACT_1ROW';
  }
  return 'AUTO';
}

const resolveBayFloorKey = (b?: Bay | null): string =>
  normalizeFloorZoneToken(b?.floor ?? b?.floor_no) || (b?.floor ? String(b.floor).trim() : '1F');

interface PracticeSelectProps {
  bays: Bay[];
  lang: 'KO' | 'EN';
  bayNumberOrder?: BayNumberOrder;
  initialSelectedBayNo?: number | null;
  externalSelectedBayNos?: number[];
  /** true: 상위 KioskApp이 이미 다음 단계(MEMBER_AUTH/PRODUCT_SHOP 등)로 진입 확정해 배경 유지 중인 상태 (60초/언마운트 락 증발 차단) */
  isParentFlowConfirmed?: boolean;
  /** 다른 타석 선택·구매 직후 재인증 없이 유지 중인 마스킹 회원명 (공용 화면 이탈 오차감 방지용 배너) */
  activeMemberDisplayName?: string | null;
  onClearActiveSession?: () => void;
  justAllocatedBayNo?: number | null;
  feedbackCountdown?: number | null;
  onCancelCountdown?: () => void;
  onBaySelected: (bayNo: number, purposeType: 'ALLOCATE_MEMBERSHIP' | 'ALLOCATE_DAILY') => void;
  onGroupBaySelected?: (bayNos: number[]) => void;
  onCancel: () => void;
  onRefreshBays: () => void;
  selectedZoneIds?: (string | number)[];
}

export const PracticeSelect: React.FC<PracticeSelectProps> = ({
  bays,
  lang,
  bayNumberOrder,
  initialSelectedBayNo,
  externalSelectedBayNos,
  isParentFlowConfirmed = false,
  activeMemberDisplayName = null,
  onClearActiveSession,
  justAllocatedBayNo = null,
  feedbackCountdown = null,
  onCancelCountdown,
  onBaySelected,
  onGroupBaySelected,
  onCancel,
  onRefreshBays,
  selectedZoneIds = []
}) => {
  const { settings } = useKioskSettings();
  const effectiveBayOrder = normalizeBayNumberOrder(bayNumberOrder ?? settings.bayNumberOrder);
  // 연쇄 배정 정밀 시각 안내 정보 상태
  const [chainedInfo, setChainedInfo] = useState<{ startTimeStr: string; minutesWait: number } | null>(null);
  const [allocMode, setAllocMode] = useState<'SINGLE' | 'GROUP'>('SINGLE');
  const [activeFloor, setActiveFloor] = useState<string>(() => {
    if (initialSelectedBayNo) {
      const initBay = bays.find(b => b.bay_no === initialSelectedBayNo);
      if (initBay) {
        return resolveBayFloorKey(initBay);
      }
    }
    return '1F';
  });
  const [filterChip, setFilterChip] = useState<'ALL' | 'RIGHT' | 'LEFT' | 'GDR' | 'LESSON' | 'AVAILABLE'>('ALL');
  const [selectedBayNo, setSelectedBayNo] = useState<number | null>(initialSelectedBayNo || null);
  const [selectedBayNos, setSelectedBayNos] = useState<number[]>(
    externalSelectedBayNos && externalSelectedBayNos.length > 0
      ? externalSelectedBayNos
      : (initialSelectedBayNo ? [initialSelectedBayNo] : [])
  );
  const [preoccupyLoading, setPreoccupyLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [countdown, setCountdown] = useState<number>(60);
  
  // 회원/비회원 배정 방식 선택 모달 상태 (타석 선점 시 필수 표시, 상위 단계 확정 배경 유지 시에만 억제)
  const [showDecisionModal, setShowDecisionModal] = useState<boolean>(
    Boolean(initialSelectedBayNo && !isParentFlowConfirmed)
  );

  // 정상적인 단계 이동(Confirm) 또는 상위 직행 시 언마운트/60초 타이머가 선점 락을 해제하지 않도록 보호
  const isConfirmedRef = useRef<boolean>(Boolean(isParentFlowConfirmed));
  const isLockingRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    if (isParentFlowConfirmed) {
      isConfirmedRef.current = true;
      setShowDecisionModal(false);
    }
  }, [isParentFlowConfirmed]);
  const selectedBayNoRef = useRef<number | null>(selectedBayNo);
  const selectedBayNosRef = useRef<number[]>(selectedBayNos);
  const allocModeRef = useRef<'SINGLE' | 'GROUP'>(allocMode);
  const chainedInfoRef = useRef<{ startTimeStr: string; minutesWait: number } | null>(chainedInfo);
  const prevInitialBayRef = useRef<number | null | undefined>(initialSelectedBayNo);
  const prevExternalBaysLenRef = useRef<number>(externalSelectedBayNos?.length || 0);

  useEffect(() => {
    selectedBayNoRef.current = selectedBayNo;
  }, [selectedBayNo]);

  useEffect(() => {
    selectedBayNosRef.current = selectedBayNos;
  }, [selectedBayNos]);

  useEffect(() => {
    allocModeRef.current = allocMode;
  }, [allocMode]);

  useEffect(() => {
    chainedInfoRef.current = chainedInfo;
  }, [chainedInfo]);

  // 상위 KioskApp에서 모달 취소/배정 완료 등으로 타석 선택이 초기화된 경우 즉시 동기화
  useEffect(() => {
    const wasParentSelected =
      (prevInitialBayRef.current !== null && prevInitialBayRef.current !== undefined) ||
      prevExternalBaysLenRef.current > 0;
    const isNowParentEmpty =
      initialSelectedBayNo === null && (!externalSelectedBayNos || externalSelectedBayNos.length === 0);

    if (isNowParentEmpty && (isConfirmedRef.current || wasParentSelected)) {
      isConfirmedRef.current = false;
      setSelectedBayNo(null);
      setSelectedBayNos([]);
      setChainedInfo(null);
      setShowDecisionModal(false);
    } else if (initialSelectedBayNo !== null && initialSelectedBayNo !== undefined) {
      setSelectedBayNo(initialSelectedBayNo);
      setSelectedBayNos([initialSelectedBayNo]);
      const initBay = bays.find(b => b.bay_no === initialSelectedBayNo);
      if (initBay) {
        const initFloor = resolveBayFloorKey(initBay);
        setActiveFloor(initFloor);
      }
    }
    prevInitialBayRef.current = initialSelectedBayNo;
    prevExternalBaysLenRef.current = externalSelectedBayNos?.length || 0;
  }, [initialSelectedBayNo, externalSelectedBayNos]);

  // 선점 락 제한시간 1초 간격 갱신 (state updater 내부 부작용 제거)
  useEffect(() => {
    const activeList = allocMode === 'SINGLE' ? (selectedBayNo !== null ? [selectedBayNo] : []) : selectedBayNos;
    if (activeList.length === 0 || isConfirmedRef.current) return;
    
    setCountdown(allocMode === 'GROUP' ? 120 : 60);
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
  }, [selectedBayNo, selectedBayNos, allocMode]);

  useEffect(() => {
    const activeList = allocMode === 'SINGLE' ? (selectedBayNo !== null ? [selectedBayNo] : []) : selectedBayNos;
    if (countdown > 0 || activeList.length === 0 || isConfirmedRef.current) return;
    // Why(M-09): 선점 만료 시 분기 모달(showDecisionModal)을 즉시 닫아 좀비 모달 잔존을 막고,
    // 락 해제 진행 경합(isLockingRef)으로 실제 해제가 수행되지 않았을 때는 만료 취소 오경고를 억제한다.
    setShowDecisionModal(false);
    void handleReleaseAll().then((released) => {
      if (!isMountedRef.current || !released) return;
      setErrorMsg(lang === 'KO' ? '선점 유효 시간이 초과되어 타석 선택이 자동 취소되었습니다.' : 'Selection timeout. Teebox released.');
      setCountdown(60);
    });
  }, [countdown, allocMode, selectedBayNo, selectedBayNos, lang]);

  // 컴포넌트 실제 언마운트 시에만 비정상 이탈(예: 광고 복귀, 홈 이동 등) 선점 락을 자동으로 즉시 해제하는 Cleanup Guard
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      const activeList = allocModeRef.current === 'SINGLE'
        ? (selectedBayNoRef.current !== null ? [selectedBayNoRef.current] : [])
        : selectedBayNosRef.current;
      if (activeList.length > 0 && !isConfirmedRef.current && !chainedInfoRef.current) {
        api.releaseBays(activeList).catch(err => console.error('Cleanup release failed:', err));
      }
    };
  }, []);

  // 🔄 [구역 카테고리 동적 격리] 명시적 매칭 구역(selectedZoneIds)이 있으면 최우선 반영(ROOM 등 커스텀 구역 포함), 미지정 시 기본 연습타석(PAR3/ROOM 제외) 표출
  const practiceBays = bays.filter(bay => {
    const zCode = String(bay.zone_code || bay.zoneCode || '');
    if (zCode.toUpperCase() === 'PAR3') return false;

    if (selectedZoneIds && selectedZoneIds.length > 0) {
      return selectedZoneIds.some(zid => 
        String(zid).toUpperCase() === zCode.toUpperCase() || 
        String(zid).toUpperCase() === String(bay.category_id || '').toUpperCase()
      );
    }

    if (zCode.toUpperCase() === 'ROOM') return false;
    return true;
  });

  // practiceBays 데이터로부터 동적으로 존재하는 층 목록 추출 (가로 탭: B1F -> 1F -> 2F -> 3F 오름차순)
  const floorList = sortFloorsAscending(
    Array.from(new Set(practiceBays.map(b => resolveBayFloorKey(b))))
  );

  // 첫 진입 시 동적으로 추출된 층의 첫 번째 값으로 설정
  useEffect(() => {
    if (floorList.length > 0 && !floorList.includes(activeFloor)) {
      setActiveFloor(floorList[0]);
    }
  }, [bays, selectedZoneIds, floorList, activeFloor]);

  // 타석별 동반자 배정 허용 여부 체크 헬퍼
  const isCompanionAllowed = (bayObj: Bay) => {
    if (bayObj.allow_companion === true) return true;
    if (bayObj.config_json) {
      try {
        const cfg = typeof bayObj.config_json === 'string' ? JSON.parse(bayObj.config_json) : bayObj.config_json;
        if (cfg && cfg.allow_companion === true) return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  // 매장/구역 전체 타석 중 동반자 배정 허용 타석이 1개라도 존재하는지 체크
  const hasAnyCompanionBay = React.useMemo(() => {
    return practiceBays.some(b => isCompanionAllowed(b));
  }, [practiceBays]);

  // ⚡ [지능형 동적 필터 칩] 매장 실제 보유 타석 기반 조건부 표출 (Zero-Noise)
  const hasLeftBays = React.useMemo(() => {
    return practiceBays.some(b => {
      const h = String(b.handedness || (b.type === 'LEFT' ? 'LEFT' : 'RIGHT')).toUpperCase();
      return h === 'LEFT' || h === 'BOTH';
    });
  }, [practiceBays]);

  const hasGdrPlusBays = React.useMemo(() => {
    return practiceBays.some(b => String(b.simulator_type || '').trim().toUpperCase() === 'GDR_PLUS');
  }, [practiceBays]);

  const hasLessonBays = React.useMemo(() => {
    return practiceBays.some(b => Boolean(b.is_lesson_only));
  }, [practiceBays]);

  const dynamicFilterChips = React.useMemo(() => {
    const list: { id: 'ALL' | 'RIGHT' | 'LEFT' | 'GDR' | 'LESSON' | 'AVAILABLE'; label: string }[] = [
      { id: 'ALL', label: '전체' },
      { id: 'AVAILABLE', label: '🟢 이용 가능만' },
    ];
    if (hasLeftBays) {
      list.push({ id: 'RIGHT', label: '⛳ 우타석' });
      list.push({ id: 'LEFT', label: '⛳ 좌타석' });
    }
    if (hasGdrPlusBays) {
      list.push({ id: 'GDR', label: '⚡ GDR+' });
    }
    if (hasLessonBays) {
      list.push({ id: 'LESSON', label: '🎓 레슨전용' });
    }
    return list;
  }, [hasLeftBays, hasGdrPlusBays, hasLessonBays]);

  // 현재 선택된 filterChip이 유효 칩 목록에 없으면 자동으로 'ALL'로 리셋
  useEffect(() => {
    if (!dynamicFilterChips.some(c => c.id === filterChip)) {
      setFilterChip('ALL');
    }
  }, [dynamicFilterChips, filterChip]);

  // 동반자 허용 타석이 없으면 무조건 1인 단일 타석 모드로 강제 고정
  useEffect(() => {
    if (!hasAnyCompanionBay && allocMode === 'GROUP') {
      setAllocMode('SINGLE');
      handleReleaseAll();
    }
  }, [hasAnyCompanionBay, allocMode]);

  // 타석 터치 - 단일 및 다중 원자적 선점(Pre-emption) 락 시도
  const handleBayTouch = async (bayNo: number) => {
    if (isLockingRef.current || preoccupyLoading) return;
    // Why(MEDIUM-3): 부모가 PRACTICE_SELECT를 유지한 채(예: 거절/복귀) 새 타석을 터치할 때 이전 isConfirmedRef 고착을 해제한다.
    if (!isParentFlowConfirmed) {
      isConfirmedRef.current = false;
    }
    const bay = practiceBays.find(b => b.bay_no === bayNo) || bays.find(b => b.bay_no === bayNo);
    if (!bay) return;

    // 🛡️ 하드웨어 오류 / 볼 공급 부족 실시간 배정 차단 가드
    const hwState = evaluateBayHardwareState(bay);
    if (hwState.isBlocked) {
      setErrorMsg(
        hwState.isBallEmpty
          ? (lang === 'KO' ? `${bayNo}번 타석은 현재 볼 공급 부족(볼박스 비었음) 상태로 배정할 수 없습니다. 관리자에게 문의해 주세요.` : 'Cannot allocate teebox due to ball shortage.')
          : (lang === 'KO' ? `${bayNo}번 타석은 기기 점검/오류 상태로 배정할 수 없습니다. 다른 타석을 선택해 주세요.` : 'Cannot allocate teebox under maintenance.')
      );
      return;
    }

    const canonicalStatus = resolveCanonicalBayStatus(bay);
    if (hwState.isStatusBlocked) return;

    if (bay.is_paused || bay.is_global_paused) {
      setErrorMsg(
        bay.is_global_paused
          ? (lang === 'KO' ? '현재 매장 전체 볼 수거/점검(일시정지) 중입니다. 잠시 후 이용해 주세요.' : 'All teeboxes are temporarily paused for ball collection.')
          : (lang === 'KO' ? `${bayNo}번 타석은 현재 일시정지 상태입니다. 다른 타석을 선택해 주세요.` : 'This teebox is currently paused.')
      );
      return;
    }

    // 🎓 레슨 전용 타석 일반 셀프 배정 차단 (BUG-P03)
    if (bay.is_lesson_only) {
      setErrorMsg(lang === 'KO' ? '레슨 전용 타석입니다. 일반 연습 배정은 다른 타석을 선택해 주세요.' : 'This teebox is reserved for lessons only.');
      return;
    }

    const isBayOccupiedStatus = ['OCCUPIED', 'USE', 'IN_USE', 'PREPARE'].includes(canonicalStatus);
    if (isBayOccupiedStatus) {
      if (allocMode === 'GROUP') {
        setErrorMsg(lang === 'KO' ? '다중(그룹) 배정 모드에서는 빈 타석만 선택할 수 있습니다.' : 'Only empty teeboxes can be selected in group mode.');
        return;
      }
      if (selectedBayNo === bayNo && !showDecisionModal) {
        await handleReleaseAll();
        return;
      }
      // 🛡️ [BUG-P01 / MEDIUM-3 Fix] 기존에 빈 타석을 선점한 상태에서 사용 중 타석(연속 대기 배정)으로 변경 시 동기 락 하에 이전 빈 타석 선점 락 즉시 해제
      if (selectedBayNo !== null && selectedBayNo !== bayNo && !chainedInfo) {
        isLockingRef.current = true;
        setPreoccupyLoading(true);
        try {
          await api.releaseBay(selectedBayNo).catch(console.error);
          if (!isMountedRef.current) return;
        } finally {
          isLockingRef.current = false;
          if (isMountedRef.current) {
            setPreoccupyLoading(false);
            onRefreshBays();
          }
        }
      }
      // 🛡️ [SSOT 시간 동기화] 배정 분기 모달 입장 시각은 차기 대기 시작 시각(+1분 구분 텀·브레이크 이월 포함)으로 전 퍼널 통일
      const totalWaitMin = Math.max(1, TimeMaster.getTotalWaitMinutes(bay));
      const startTimeStr = TimeMaster.formatNextQueueStartTime(bay);

      setErrorMsg('');
      setChainedInfo({ startTimeStr, minutesWait: totalWaitMin });
      setSelectedBayNo(bayNo);
      setSelectedBayNos([bayNo]);
      const bayFloor = resolveBayFloorKey(bay);
      if (bayFloor !== activeFloor) setActiveFloor(bayFloor);
      setShowDecisionModal(true);
      return;
    }
    
    // 이미 타인에 의해 선점된 경우
    if (canonicalStatus === 'PRE_OCCUPIED' && bay.lock_terminal_id !== api.getTerminalId()) {
      setErrorMsg(lang === 'KO' ? '이미 다른 고객님께서 선택 중인 타석입니다.' : 'This teebox is currently being selected by another user.');
      return;
    }

    if (allocMode === 'SINGLE') {
      // --- 1인 단일 타석 모드 ---
      if (selectedBayNo === bayNo) {
        await handleReleaseAll();
        return;
      }
      // Why(H-03): 기존 선택 타석 해제(releaseBay) 대기 중 50ms 연타로 동시 preoccupyBay가 진입하는 레이스 창을 차단한다.
      setErrorMsg('');
      isLockingRef.current = true;
      setPreoccupyLoading(true);

      try {
        if (selectedBayNo !== null && !chainedInfo) {
          await api.releaseBay(selectedBayNo).catch(console.error);
          setSelectedBayNo(null);
          setSelectedBayNos([]);
        }
        if (!isMountedRef.current) return;
        setChainedInfo(null);

        const success = await api.preoccupyBay(bayNo);
        // Why(H-05): preoccupyBay 응답 대기 중 홈/이탈 언마운트된 경우 즉시 보상 releaseBay를 호출해 3분 유령 선점을 차단한다.
        if (!isMountedRef.current) {
          if (success) {
            void api.releaseBay(bayNo).catch((relErr) => {
              console.warn('[PracticeSelect] Unmounted single preoccupy compensating release failed:', relErr);
            });
          }
          return;
        }
        if (success) {
          setSelectedBayNo(bayNo);
          setSelectedBayNos([bayNo]);
          const bayFloor = resolveBayFloorKey(bay);
          if (bayFloor !== activeFloor) setActiveFloor(bayFloor);
          // 타석 클릭 즉시 회원권/일일권 배정 방식 선택 모달 팝업 (필수 분기)
          setShowDecisionModal(true);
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
        isLockingRef.current = false;
        if (isMountedRef.current) {
          setPreoccupyLoading(false);
          onRefreshBays();
        }
      }
    } else {
      // --- 👥 동반자 다중 타석 배정 모드 ---
      setErrorMsg('');
      setChainedInfo(null);

      // 선택하려는 타석이 1인 전용 타석인 경우 동반자 배정 불가 처리
      if (!isCompanionAllowed(bay)) {
        setErrorMsg(lang === 'KO' ? '선택하신 타석은 1인 전용 타석으로 동반자 동시 배정이 불가능합니다.' : 'This teebox is designated for single player only and cannot be assigned to groups.');
        return;
      }
      
      // 이미 선택된 타석이면 선택 해제 (네트워크/만료 예외 발생 시에도 로컬 선택 해제 보장 + H-03 동기 락 보호)
      if (selectedBayNos.includes(bayNo)) {
        isLockingRef.current = true;
        setPreoccupyLoading(true);
        const nextList = selectedBayNos.filter(n => n !== bayNo);
        try {
          await api.releaseBay(bayNo).catch(err => console.warn('[PracticeSelect] companion releaseBay fallback:', err));
          setSelectedBayNos(nextList);
        } finally {
          isLockingRef.current = false;
          setPreoccupyLoading(false);
          onRefreshBays();
        }
        return;
      }

      // 최대 4개 제한
      if (selectedBayNos.length >= 4) {
        setErrorMsg(lang === 'KO' ? '동반자 배정은 한 번에 최대 4개 타석까지만 가능합니다.' : 'Maximum 4 teeboxes allowed per group allocation.');
        return;
      }

      // 층 다름 제약 체크
      if (selectedBayNos.length > 0) {
        const firstBay = bays.find(b => b.bay_no === selectedBayNos[0]);
        const firstFloor = resolveBayFloorKey(firstBay);
        const targetFloor = resolveBayFloorKey(bay);
        if (firstFloor !== targetFloor) {
          setErrorMsg(lang === 'KO' ? `동반자 타석은 동일한 층(${firstFloor})에서만 동시 선택 가능합니다.` : `Group teeboxes must be selected from the same floor (${firstFloor}).`);
          return;
        }
      }

      isLockingRef.current = true;
      setPreoccupyLoading(true);
      const nextList = [...selectedBayNos, bayNo];
      try {
        const success = await api.preoccupyBays(nextList);
        // Why(H-05): GROUP 다중 선점 대기 중 화면 이탈 시 완료된 락 전체를 즉시 보상 해제한다.
        if (!isMountedRef.current) {
          if (success) {
            void api.releaseBays(nextList).catch((relErr) => {
              console.warn('[PracticeSelect] Unmounted group preoccupy compensating release failed:', relErr);
            });
          }
          return;
        }
        if (success) {
          setSelectedBayNos(nextList);
          const bayFloor = resolveBayFloorKey(bay);
          if (bayFloor !== activeFloor) setActiveFloor(bayFloor);
        } else {
          setErrorMsg(
            api.resolvePreoccupyFailureMessage(
              '선택하신 타석 중 이미 다른 고객님이 선택 중인 타석이 있습니다. 다시 선택해 주세요.',
              'Some selected teeboxes are already being selected. Please choose another teebox.',
              lang
            )
          );
        }
      } catch {
        if (!isMountedRef.current) return;
        setErrorMsg(
          api.resolvePreoccupyFailureMessage(
            '선택하신 타석 중 이미 다른 고객님이 선택 중인 타석이 있습니다. 다시 선택해 주세요.',
            'Error securing group teeboxes. Please choose another teebox.',
            lang
          )
        );
      } finally {
        isLockingRef.current = false;
        if (isMountedRef.current) {
          setPreoccupyLoading(false);
          onRefreshBays();
        }
      }
    }
  };

  // 선점 전체 수동 해제 (Why MEDIUM-3 & M-09: 해제 비동기 대기 중 연타 차단 + 분기 모달 동시 종료 + 실제 해제 여부 반환)
  const handleReleaseAll = async (): Promise<boolean> => {
    if (isLockingRef.current) return false;
    const activeList = allocMode === 'SINGLE' ? (selectedBayNo !== null ? [selectedBayNo] : []) : selectedBayNos;
    setShowDecisionModal(false);
    if (activeList.length > 0) {
      isLockingRef.current = true;
      setPreoccupyLoading(true);
      try {
        if (!chainedInfo) {
          await api.releaseBays(activeList).catch(console.error);
        }
        if (isMountedRef.current) {
          setSelectedBayNo(null);
          setSelectedBayNos([]);
          setChainedInfo(null);
        }
        return true;
      } finally {
        isLockingRef.current = false;
        if (isMountedRef.current) {
          setPreoccupyLoading(false);
          onRefreshBays();
        }
      }
    }
    return false;
  };

  // 선택 완료 버튼 클릭 -> 배정 방식(회원권/일일권) 분기 의사결정 모달 노출 / 동반자 설정
  const handleConfirmClick = () => {
    if (isConfirmedRef.current || isLockingRef.current) return;
    if (allocMode === 'SINGLE' && selectedBayNo !== null) {
      setShowDecisionModal(true);
    } else if (allocMode === 'GROUP' && selectedBayNos.length > 0) {
      isConfirmedRef.current = true;
      if (onGroupBaySelected) {
        onGroupBaySelected(selectedBayNos);
      }
    }
  };

  // 최종 분기 선택 완료 (회원권 배정 vs 일일권 결제)
  const handleDecisionConfirm = (type: 'MEMBERSHIP' | 'DAILY') => {
    if (isConfirmedRef.current || isLockingRef.current) return;
    if (selectedBayNo === null) return;
    isConfirmedRef.current = true;
    setShowDecisionModal(false);
    
    const purposeType = type === 'MEMBERSHIP' ? 'ALLOCATE_MEMBERSHIP' : 'ALLOCATE_DAILY';
    onBaySelected(selectedBayNo, purposeType);
  };

  // 현재 활성 층 타석 필터링 및 매장 타석 가로 배열 방향(ASC/DESC) 적용 (프런트포스·고객모니터와 좌우 위치 1:1 일치)
  const floorBays = sortBaysByNumber(
    practiceBays.filter(b => resolveBayFloorKey(b) === activeFloor),
    effectiveBayOrder
  );
  const filteredBays = floorBays.filter(b => {
    const stCode = resolveCanonicalBayStatus(b);
    const h = String(b.handedness || (b.type === 'LEFT' ? 'LEFT' : 'RIGHT')).toUpperCase();
    if (filterChip === 'RIGHT') {
      return h === 'RIGHT' || h === 'BOTH';
    }
    if (filterChip === 'LEFT') {
      return h === 'LEFT' || h === 'BOTH';
    }
    if (filterChip === 'GDR') return String(b.simulator_type || '').trim().toUpperCase() === 'GDR_PLUS';
    if (filterChip === 'LESSON') return !!b.is_lesson_only;
    if (filterChip === 'AVAILABLE') {
      return isBayTrulyAvailableForKiosk(b) || selectedBayNo === b.bay_no || selectedBayNos.includes(b.bay_no);
    }
    void stCode;
    return true;
  });

  // ⚡ 빠른 자동 선택 핸들러 (현재 필터/층 우선 -> 전체 층 빈 타석 탐색)
  const handleQuickAutoSelect = async () => {
    const candidate =
      filteredBays.find(isBayTrulyAvailableForKiosk) ||
      sortBaysByNumber(practiceBays, effectiveBayOrder).find(isBayTrulyAvailableForKiosk);
    if (!candidate) {
      setErrorMsg(
        lang === 'KO'
          ? '현재 즉시 배정 가능한 빈 타석이 없습니다. 사용 중인 타석을 터치하여 대기 배정을 이용해 주세요.'
          : 'No empty teebox available right now. Tap an occupied teebox for waitlist booking.'
      );
      return;
    }
    await handleBayTouch(candidate.bay_no);
  };

  // 모달 표기용 선택 타석 정보 추출
  const selectedBay = selectedBayNo !== null ? bays.find(b => b.bay_no === selectedBayNo) : null;
  const selectedBayStatus = selectedBay ? resolveCanonicalBayStatus(selectedBay) : '';
  const isOccupied = !!selectedBay && ['OCCUPIED', 'USE', 'IN_USE', 'PREPARE'].includes(selectedBayStatus);

  // 상단 현황판 자동 모드: 3개 층 이하 & 층당 20석 이하이면 2줄 대형 칩(AUTO), 4개 층 이상 또는 21석 이상 초대형 층은 1줄 컴팩트 폴백
  const maxBaysPerFloor = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of practiceBays) {
      const fk = resolveBayFloorKey(b);
      counts.set(fk, (counts.get(fk) || 0) + 1);
    }
    let maxVal = 0;
    counts.forEach((v) => {
      if (v > maxVal) maxVal = v;
    });
    return maxVal;
  }, [practiceBays]);

  const topDashboardMode = resolvePracticeTopDashboardMode(
    settings.topDashboardMode,
    floorList.length,
    maxBaysPerFloor,
  );

  return (
    <div 
      onClickCapture={() => {
        if (feedbackCountdown !== null && onCancelCountdown) {
          onCancelCountdown();
        }
      }}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        height: '100%',
        minHeight: 0,
        width: '100%',
        gap: '14px',
        boxSizing: 'border-box',
        position: 'relative',
        overflow: 'hidden',
        paddingBottom: '0px'
      }}
    >
      {/* 0. 애플 모션 스타일 전용 CSS 스타일 태그 주입 */}
      <style>{`
        @keyframes rippleWave {
          0% {
            transform: scale(0.96);
            opacity: 0.9;
            box-shadow: 0 0 0 0 rgba(52, 199, 89, 0.6);
          }
          100% {
            transform: scale(1.24);
            opacity: 0;
            box-shadow: 0 0 0 20px rgba(52, 199, 89, 0);
          }
        }
        @keyframes softBlink {
          0% {
            opacity: 0.35;
          }
          100% {
            opacity: 1;
          }
        }
        @keyframes modalSmoothPopIn {
          0% {
            opacity: 0;
            transform: scale(0.94) translateY(12px);
          }
          100% {
            opacity: 1;
            transform: scale(1) translateY(0);
          }
        }
        @keyframes overlaySmoothFadeIn {
          0% {
            opacity: 0;
          }
          100% {
            opacity: 1;
          }
        }
        /* 추가: 타일 액티브(터치) GPU 가속 애니메이션 */
        .luxury-tile {
          transition: transform 0.15s cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 0.15s ease;
        }
        .luxury-tile:active {
          transform: scale(0.96) !important;
          box-shadow: inset 0 4px 12px rgba(0,0,0,0.05) !important;
        }
      `}</style>

      {/* 1. 상단 실시간 타석 종합 전광판 (Apple Bento Panel — <=3층/20석 2줄 대형 칩, 초대형 매장 자동 1줄 컴팩트 폴백) */}
      <div style={{ width: '100%', flexShrink: 0, background: '#ffffff', borderRadius: '24px', border: '1px solid rgba(229, 229, 234, 0.8)', overflow: 'hidden', boxShadow: '0 4px 20px rgba(0, 0, 0, 0.04)' }}>
        <TopTeeboxDashboard 
          bays={practiceBays} 
          onBayClick={handleBayTouch} 
          lang={lang} 
          modeOverride={topDashboardMode}
          compact
          bayNumberOrder={effectiveBayOrder}
          selectedBayNo={selectedBayNo}
          selectedBayNos={selectedBayNos}
          onClose={() => {
            void handleReleaseAll();
            onCancel();
          }}
        />
      </div>

      {/* 🛡️ [DEFECT-04] 다른 타석 선택·구매 직후 세션 유지 중 명시 배너 (이탈 시 타인 오차감 차단) */}
      {activeMemberDisplayName && (
        <div
          data-testid="practice-active-session-banner"
          style={{
            width: '100%',
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '14px',
            padding: '12px 18px',
            borderRadius: '18px',
            background: 'linear-gradient(180deg, #ecfdf5 0%, #f0fdf4 100%)',
            border: '2px solid #86efac',
            boxShadow: '0 4px 14px rgba(5, 150, 105, 0.08)',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <span
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '50%',
                background: '#059669',
                color: '#ffffff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <UserCheck size={19} strokeWidth={2.5} />
            </span>
            <span style={{ fontSize: '18px', fontWeight: 800, color: '#065f46', letterSpacing: '-0.3px' }}>
              {lang === 'KO'
                ? `${activeMemberDisplayName} 님 · 다른 타석을 선택해 주세요`
                : `${activeMemberDisplayName} · Select another bay`}
            </span>
            <span
              style={{
                fontSize: '13px',
                fontWeight: 800,
                color: '#047857',
                background: '#ffffff',
                border: '1px solid #a7f3d0',
                padding: '4px 10px',
                borderRadius: '999px',
                whiteSpace: 'nowrap',
              }}
            >
              {lang === 'KO' ? '15초 무조작 자동 종료' : 'Auto-logout 15s'}
            </span>
          </div>
          {onClearActiveSession && (
            <button
              type="button"
              data-testid="practice-clear-session-btn"
              onClick={() => {
                void handleReleaseAll();
                onClearActiveSession();
              }}
              style={{
                minHeight: '44px',
                padding: '0 18px',
                borderRadius: '999px',
                background: '#ffffff',
                color: '#065f46',
                border: '2px solid #6ee7b7',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              <X size={16} strokeWidth={2.6} />
              <span>{lang === 'KO' ? '세션 종료' : 'End Session'}</span>
            </button>
          )}
        </div>
      )}

      {/* 2. 하단 조작 영역 컨테이너 (Apple Minimalist Bento Box — Why H-13: 1080x1920 고정 높이에 flex:1·minHeight:0·내부 스크롤 적용) */}
      <div 
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          background: '#ffffff',
          borderRadius: '24px',
          border: '1px solid rgba(229, 229, 234, 0.8)',
          boxShadow: '0 8px 30px rgba(0, 0, 0, 0.04)',
          padding: '18px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px'
        }}
      >
        {/* 배정 모드 토글 스위치 (iOS Segmented Control Style) */}
        {hasAnyCompanionBay ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', background: '#f4f4f5', padding: '5px', borderRadius: '16px', border: '1px solid #e4e4e7' }}>
            <div style={{ display: 'flex', gap: '4px', width: '100%' }}>
              <button
                onClick={() => {
                  if (allocMode !== 'SINGLE') {
                    void handleReleaseAll();
                    setAllocMode('SINGLE');
                  }
                }}
                style={{
                  flex: 1,
                  padding: '10px 20px',
                  borderRadius: '12px',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '16px',
                  cursor: 'pointer',
                  background: allocMode === 'SINGLE' ? '#ffffff' : 'transparent',
                  color: allocMode === 'SINGLE' ? '#111827' : '#71717a',
                  boxShadow: allocMode === 'SINGLE' ? '0 2px 8px rgba(0,0,0,0.08)' : 'none',
                  transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)'
                }}
              >
                🎯 1인 단일 타석
              </button>
              <button
                onClick={() => {
                  if (allocMode !== 'GROUP') {
                    void handleReleaseAll();
                    setAllocMode('GROUP');
                  }
                }}
                style={{
                  flex: 1,
                  padding: '10px 20px',
                  borderRadius: '12px',
                  border: 'none',
                  fontWeight: 800,
                  fontSize: '16px',
                  cursor: 'pointer',
                  background: allocMode === 'GROUP' ? '#ffffff' : 'transparent',
                  color: allocMode === 'GROUP' ? '#111827' : '#71717a',
                  boxShadow: allocMode === 'GROUP' ? '0 2px 8px rgba(0,0,0,0.08)' : 'none',
                  transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)'
                }}
              >
                👥 동반자 다중 배정 (최대 4석)
              </button>
            </div>

            {allocMode === 'GROUP' && (
              <div style={{ fontSize: '14px', fontWeight: 800, color: '#059669', paddingRight: '12px', whiteSpace: 'nowrap' }}>
                선택: <strong>{selectedBayNos.length}</strong> / 4석
              </div>
            )}
          </div>
        ) : null}

        {/* 층 전환 세그먼트 컨트롤 탭바 & 퀵 필터 칩 바 (Concept A Warm Luxury) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: '12px' }}>
            <div
              style={{
                display: 'flex',
                padding: '6px',
                borderRadius: '20px',
                background: 'var(--kiosk-recessed-deep, #E6E2D6)',
                gap: '6px',
                flexWrap: 'nowrap',
                overflowX: 'auto',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                boxShadow: 'inset 0 2px 4px rgba(15, 36, 29, 0.05)',
              }}
            >
              {floorList.map(f => {
                const isFloorActive = activeFloor === f;

                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setActiveFloor(f)}
                    style={{
                      height: '58px',
                      minWidth: '140px',
                      padding: '0 28px',
                      fontSize: '23px',
                      fontWeight: 900,
                      borderRadius: '14px',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '10px',
                      color: isFloorActive ? 'var(--kiosk-surface-soft, #FAF8F2)' : 'var(--kiosk-ink-body, #4D5A54)',
                      background: isFloorActive ? 'var(--kiosk-primary, #143B2E)' : 'transparent',
                      border: isFloorActive ? '2px solid var(--kiosk-primary, #143B2E)' : '2px solid transparent',
                      outline: 'none',
                      boxShadow: isFloorActive
                        ? '0 8px 18px rgba(15, 36, 29, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
                        : 'none',
                      transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                      whiteSpace: 'nowrap',
                      letterSpacing: '-0.3px',
                      WebkitTapHighlightColor: 'transparent',
                    }}
                  >
                    {isFloorActive && (
                      <span
                        style={{
                          width: '9px',
                          height: '9px',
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

            {allocMode === 'SINGLE' && (
              <button
                type="button"
                onClick={handleQuickAutoSelect}
                disabled={preoccupyLoading}
                style={{
                  height: '58px',
                  padding: '0 24px',
                  borderRadius: '16px',
                  border: '2px solid var(--kiosk-primary, #143B2E)',
                  background: 'var(--kiosk-primary, #143B2E)',
                  color: 'var(--kiosk-surface-soft, #FAF8F2)',
                  fontSize: '18px',
                  fontWeight: 800,
                  cursor: preoccupyLoading ? 'not-allowed' : 'pointer',
                  boxShadow: '0 8px 18px rgba(15, 36, 29, 0.20)',
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                }}
              >
                <Zap size={18} strokeWidth={2.4} style={{ color: 'var(--kiosk-accent-hi, #DFC086)', flexShrink: 0 }} />
                <span>{lang === 'KO' ? '빈 타석 자동 선택' : 'Quick Auto-Select'}</span>
              </button>
            )}
          </div>

          {/* 퀵 필터 칩 바 (Concept A Pill Chips - 매장 보유 타석 기반 동적 표출) */}
          <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '2px' }}>
            {dynamicFilterChips.map((chip) => (
              <button
                key={chip.id}
                onClick={() => setFilterChip(chip.id)}
                style={{
                  padding: '9px 18px',
                  borderRadius: '999px',
                  fontSize: '15px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: filterChip === chip.id ? '1px solid var(--kiosk-vacant, #1A7A55)' : '1px solid var(--kiosk-border, #DDD8CA)',
                  backgroundColor: filterChip === chip.id ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#FFFFFF',
                  color: filterChip === chip.id ? '#0F5C3F' : 'var(--kiosk-ink-body, #4D5A54)',
                  boxShadow: filterChip === chip.id ? '0 4px 12px rgba(20, 59, 46, 0.08)' : '0 2px 6px rgba(15, 36, 29, 0.03)',
                  transition: 'all 0.2s ease',
                  whiteSpace: 'nowrap',
                }}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* ⏱ 5초 배정 완료 확인 안내 피드백 바 */}
        {feedbackCountdown !== undefined && feedbackCountdown !== null && (
          <div style={{
            width: '100%',
            background: 'var(--kiosk-primary, #143B2E)',
            borderRadius: '18px',
            padding: '16px 24px',
            border: '2px solid var(--kiosk-accent, #B38E52)',
            boxShadow: '0 10px 26px rgba(15, 36, 29, 0.24)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            color: 'var(--kiosk-surface-soft, #FAF8F2)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <Check size={22} strokeWidth={3} style={{ color: 'var(--kiosk-accent-hi, #DFC086)', flexShrink: 0 }} />
              <div>
                <span style={{ fontSize: '18px', fontWeight: 900, color: 'var(--kiosk-surface-soft, #FAF8F2)', display: 'block' }}>
                  {lang === 'KO' ? `${justAllocatedBayNo}번 타석 배정이 성공적으로 완료되었습니다!` : `Bay ${justAllocatedBayNo} Allocation Confirmed!`}
                </span>
                <span style={{ fontSize: '13px', color: 'rgba(250, 248, 242, 0.78)' }}>
                  {lang === 'KO' ? '타석 타일에서 이용 중 상태를 확인하세요.' : 'Check active status on the tile below.'}
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
              <span style={{ fontSize: '18px', fontWeight: 900, color: 'var(--kiosk-accent-hi, #DFC086)' }}>
                {feedbackCountdown}초 후 메인으로 <span style={{ fontSize: '14px', fontWeight: 700, color: 'rgba(250, 248, 242, 0.72)', marginLeft: '6px' }}>(화면 터치 시 유지)</span>
              </span>
              <button
                onClick={onCancel}
                style={{
                  padding: '8px 18px',
                  borderRadius: '999px',
                  background: 'var(--kiosk-surface-soft, #FAF8F2)',
                  color: 'var(--kiosk-primary, #143B2E)',
                  border: 'none',
                  fontWeight: 900,
                  fontSize: '14px',
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.12)'
                }}
              >
                {lang === 'KO' ? '지금 메인으로' : 'Go Home Now'}
              </button>
            </div>
          </div>
        )}

        {/* 에러 피드백 메세지 */}
        {errorMsg && (
          <div style={{ background: '#fef2f2', border: '1px solid #fecdd3', padding: '12px 18px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
            <ShieldAlert size={20} style={{ color: '#ef4444' }} />
            <span style={{ fontSize: '15px', fontWeight: 700, color: '#991b1b' }}>{errorMsg}</span>
          </div>
        )}

        {/* 실시간 상세 타석 카드 그리드 (Concept A Warm Stone Grid — 25타석+ 매장 내부 스크롤 보장) */}
        <div 
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            alignContent: 'start',
            display: 'grid',
            gridTemplateColumns: 'repeat(5, 1fr)',
            gap: '10px',
            padding: '12px',
            background: 'var(--kiosk-recessed, #EDEAE1)',
            borderRadius: '20px',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
          }}
        >
          {filteredBays.length === 0 ? (
            <div style={{ gridColumn: 'span 5', display: 'flex', justifyContent: 'center', alignItems: 'center', height: '200px', color: '#78847E', fontSize: '17px', fontWeight: 700 }}>
              조건에 일치하는 타석이 없습니다.
            </div>
          ) : (
            filteredBays.map((bay) => {
              const selectedIdx = allocMode === 'SINGLE' 
                ? (selectedBayNo === bay.bay_no ? 1 : null) 
                : (selectedBayNos.indexOf(bay.bay_no) !== -1 ? selectedBayNos.indexOf(bay.bay_no) + 1 : null);
              const isSelected = selectedIdx !== null;

              return (
                <TeeboxTileCard
                  key={bay.bay_no}
                  bay={bay}
                  isSelected={isSelected}
                  isJustAllocated={bay.bay_no === justAllocatedBayNo}
                  selectionIndex={allocMode === 'GROUP' ? selectedIdx : null}
                  lang={lang}
                  onSelect={(bayNo) => handleBayTouch(bayNo)}
                />
              );
            })
          )}
        </div>


        {/* 3. 하단 액션 컨트롤러 바 */}
        <div 
          style={{ 
            flexShrink: 0,
            display: 'flex', 
            justifyContent: 'space-between', 
            alignItems: 'center', 
            borderTop: '1px solid var(--kiosk-border, #DDD8CA)', 
            paddingTop: '14px',
            marginTop: '2px'
          }}
        >
          <div>
            {(allocMode === 'SINGLE' ? selectedBayNo !== null : selectedBayNos.length > 0) ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                  background: '#FFFFFF',
                  border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
                  padding: '10px 18px',
                  borderRadius: '18px',
                  boxShadow: '0 6px 16px rgba(15, 36, 29, 0.08)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Check size={18} strokeWidth={3} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                  <span style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-ink-body, #4D5A54)' }}>
                    {lang === 'KO' ? '선택 타석' : 'Selected'}
                  </span>
                  <strong
                    style={{
                      color: 'var(--kiosk-ink, #0F241D)',
                      fontSize: '22px',
                      fontWeight: 900,
                      letterSpacing: '-0.4px',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {allocMode === 'SINGLE' ? `${selectedBayNo}${lang === 'KO' ? '번' : ''}` : `${selectedBayNos.join(', ')}${lang === 'KO' ? '번' : ''}`}
                  </strong>
                </div>
                <div style={{ width: '1px', height: '20px', background: 'var(--kiosk-border, #DDD8CA)' }} />
                <span
                  style={{
                    fontSize: '14px',
                    color: 'var(--kiosk-amber, #B4691E)',
                    background: 'var(--kiosk-amber-bg, #FAF0E4)',
                    border: '1px solid rgba(180, 105, 30, 0.35)',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    fontWeight: 800,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {lang === 'KO' ? `배정 제한시간 ${countdown}초` : `Limit ${countdown}s`}
                </span>
              </div>
            ) : (
              <span style={{ fontSize: '17px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, letterSpacing: '-0.2px' }}>
                {lang === 'KO'
                  ? '원하시는 빈 타석을 터치하면 즉시 배정됩니다 (사용 중 타석은 대기 예약 가능)'
                  : 'Tap an available teebox to assign immediately, or an occupied one to join the waitlist.'}
              </span>
            )}
          </div>

          {(allocMode === 'SINGLE' ? selectedBayNo !== null : selectedBayNos.length > 0) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <button
                onClick={handleReleaseAll}
                disabled={preoccupyLoading}
                style={{
                  height: '62px',
                  padding: '0 24px',
                  borderRadius: '999px',
                  border: '2px solid var(--kiosk-border-strong, #CCC6B6)',
                  background: 'var(--kiosk-surface-soft, #FAF8F2)',
                  color: 'var(--kiosk-ink, #0F241D)',
                  fontSize: '16px',
                  fontWeight: 800,
                  cursor: preoccupyLoading ? 'not-allowed' : 'pointer',
                  boxShadow: 'inset 0 -3px 0 rgba(15, 36, 29, 0.05)',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {lang === 'KO' ? '선택 초기화' : 'Clear Selection'}
              </button>
              <button
                onClick={handleConfirmClick}
                disabled={preoccupyLoading}
                className={
                  preoccupyLoading
                    ? undefined
                    : 'decision-tactile-btn decision-btn-emerald kiosk-action-tactile-btn'
                }
                style={
                  preoccupyLoading
                    ? {
                        height: '62px',
                        padding: '0 30px',
                        borderRadius: '999px',
                        border: 'none',
                        background: '#e5e7eb',
                        color: '#64748b',
                        fontSize: '18px',
                        fontWeight: 900,
                        cursor: 'not-allowed',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }
                    : {
                        height: '62px',
                        minWidth: '230px',
                        padding: '0 28px',
                        fontSize: '18px',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }
                }
              >
                {allocMode === 'GROUP' && <Users size={19} style={{ position: 'relative', zIndex: 2 }} />}
                <span style={{ position: 'relative', zIndex: 2 }}>
                  {allocMode === 'GROUP'
                    ? (lang === 'KO' ? `${selectedBayNos.length}개 타석 동반 배정 진행` : `Confirm ${selectedBayNos.length} Group Bays`)
                    : (lang === 'KO' ? '선택 타석 배정 진행' : 'Proceed to Allocate')}
                </span>
                {!preoccupyLoading && (
                  <ArrowRight size={20} strokeWidth={2.6} className="decision-btn-arrow" style={{ position: 'relative', zIndex: 2 }} />
                )}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 4. 회원권 배정 vs 일일권 분기 모달 (Concept A 크리스탈 라이트 블러 투과 시트) */}
      {showDecisionModal && (
        <div 
          style={{
            position: 'fixed',
            inset: 0,
            width: '100%',
            height: '100%',
            background: 'rgba(15, 36, 29, 0.44)',
            backdropFilter: 'blur(4px)',
            WebkitBackdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            paddingBottom: '120px',
            zIndex: 1000,
            animation: 'overlaySmoothFadeIn 0.22s ease-out'
          }}
        >
          <div
            data-testid="decision-modal-live-clock"
            style={{
              position: 'fixed',
              top: '18px',
              right: '36px',
              zIndex: 1002,
              pointerEvents: 'none',
            }}
          >
            <KioskLiveClock lang={lang} variant="dark" size="lg" />
          </div>
          <div 
            style={{
              width: '960px',
              backgroundColor: '#FFFFFF',
              border: '1px solid var(--kiosk-border, #DDD8CA)',
              padding: '44px 44px',
              display: 'flex',
              flexDirection: 'column',
              gap: '26px',
              position: 'relative',
              borderRadius: '40px',
              boxShadow: '0 32px 90px rgba(15, 36, 29, 0.30)',
              animation: 'modalSmoothPopIn 0.28s cubic-bezier(0.16, 1, 0.3, 1)'
            }}
          >
            {/* 우측 상단 60px 원형 [×] 닫기 버튼 */}
            <button
              type="button"
              data-testid="practice-decision-close-btn"
              aria-label={lang === 'KO' ? '닫기' : 'Close'}
              title={lang === 'KO' ? '닫기' : 'Close'}
              onClick={() => {
                void handleReleaseAll();
                setShowDecisionModal(false);
              }}
              style={{
                position: 'absolute',
                top: '28px',
                right: '28px',
                width: '60px',
                height: '60px',
                borderRadius: '50%',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border, #DDD8CA)',
                color: 'var(--kiosk-primary, #143B2E)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(15, 36, 29, 0.08)',
                zIndex: 10,
                WebkitTapHighlightColor: 'transparent',
                transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              <X size={30} strokeWidth={2.6} />
            </button>

            {/* Header (이모지 제거 · Concept A 초대형 고대비) */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '12px' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '8px 22px',
                  borderRadius: '999px',
                  background: !isOccupied ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-amber-bg, #FAF0E4)',
                  border: !isOccupied ? '2px solid var(--kiosk-sage-border, #8FC4AA)' : '2px solid #D9A066',
                  color: !isOccupied ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-amber-ink, #9A5412)',
                  fontSize: '20px',
                  fontWeight: 900,
                  letterSpacing: '-0.3px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span>
                  {!isOccupied
                    ? (lang === 'KO' ? '즉시 배정' : 'Instant Allocation')
                    : (lang === 'KO'
                        ? `대기 예약 · 약 ${chainedInfo?.minutesWait ?? Math.max(1, TimeMaster.getTotalWaitMinutes(selectedBay))}분 대기`
                        : 'Waitlist Booking')}
                </span>
              </div>
              <h3 style={{ fontSize: '42px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-1.1px', lineHeight: 1.15, margin: 0, wordBreak: 'keep-all' }}>
                {lang === 'KO'
                  ? (!isOccupied ? '배정 방식을 선택해 주세요' : '대기 예약 방식을 선택해 주세요')
                  : 'Select Allocation Type'}
              </h3>
            </div>

            {/* Double Check 티켓 (2열 균형 구도 · 1줄 nowrap 보장) */}
            {selectedBay && (
              <div 
                style={{
                  padding: '24px 34px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                  borderRadius: '26px',
                  background: !isOccupied ? 'var(--kiosk-mint-wash, #F0F7F3)' : 'var(--kiosk-amber-soft, #FAF3E8)',
                  border: !isOccupied ? '2px solid var(--kiosk-sage-border-soft, #9CCAB3)' : '2px solid var(--kiosk-accent-border, #DEC08F)',
                  boxShadow: '0 4px 14px rgba(15, 36, 29, 0.04)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '24px' }}>
                  {/* 좌측: 선택 타석 */}
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px', minWidth: 0 }}>
                    <span style={{ fontSize: '18px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 700 }}>{lang === 'KO' ? '선택 타석' : 'Selected Bay'}</span>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', whiteSpace: 'nowrap' }}>
                      {selectedBay.floor && (
                        <span style={{ fontSize: '26px', fontWeight: 900, color: !isOccupied ? 'var(--kiosk-vacant, #1A7A55)' : 'var(--kiosk-amber, #B4691E)' }}>
                          {String(selectedBay.floor).toUpperCase()} ·
                        </span>
                      )}
                      <span style={{ fontSize: '46px', fontWeight: 950, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-1.5px', lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>
                        {String(selectedBay.bay_no).padStart(2, '0')}번 타석
                      </span>
                    </div>
                  </div>

                  {/* 세로 구분선 */}
                  <div style={{ width: '1px', height: '64px', background: !isOccupied ? '#B3D6C4' : '#E3CAA2', flexShrink: 0 }} />

                  {/* 우측: 이용 시작 시각 */}
                  <div style={{ flex: 1.15, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center', textAlign: 'right', gap: '5px', minWidth: 0 }}>
                    {!isOccupied ? (
                      <span style={{ fontSize: '36px', fontWeight: 900, color: 'var(--kiosk-primary, #143B2E)', letterSpacing: '-0.8px', whiteSpace: 'nowrap', lineHeight: 1.1 }}>
                        {lang === 'KO' ? '지금 바로 입장' : 'Start Immediately'}
                      </span>
                    ) : (
                      <>
                        {(() => {
                          const rawQueueStart = chainedInfo?.startTimeStr || TimeMaster.formatNextQueueStartTime(selectedBay);
                          return (
                            <KioskTimeDisplay
                              value={rawQueueStart}
                              lang={lang}
                              suffix={lang === 'KO' ? ' 입장 예정' : ' Entry'}
                              digitFontSize={36}
                              badgeFontSize={17}
                              fontWeight={950}
                              color="var(--kiosk-amber-ink, #9A5412)"
                              gap={6}
                            />
                          );
                        })()}
                        <span style={{ fontSize: '19px', fontWeight: 800, color: 'var(--kiosk-amber, #B4691E)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                          {`약 ${chainedInfo?.minutesWait ?? Math.max(1, TimeMaster.getTotalWaitMinutes(selectedBay))}분 뒤 자동 시작`}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {typeof selectedBay.max_assignable_min === 'number' && Number.isFinite(selectedBay.max_assignable_min) && selectedBay.max_assignable_min >= 0 && (
                  <div
                    style={{
                      paddingTop: '12px',
                      borderTop: !isOccupied ? '1px solid #C5E0D2' : '1px solid #EBD7B7',
                      fontSize: '17px',
                      fontWeight: 800,
                      color: 'var(--kiosk-amber, #B4691E)',
                      textAlign: 'center',
                      wordBreak: 'keep-all',
                    }}
                  >
                    {selectedBay.max_assignable_min > 0
                      ? `다음 예약(${TimeMaster.formatDisplayTime(selectedBay.next_limit_res_start_time, lang, '예정')}) 전 최대 ${selectedBay.max_assignable_min}분 이용 가능`
                      : `다음 예약(${TimeMaster.formatDisplayTime(selectedBay.next_limit_res_start_time, lang, '예정')}) 임박 — 즉시 이용 불가`}
                  </div>
                )}
              </div>
            )}

            {/* Card Buttons (Concept A: Heritage Forest / Bronze / Slate) */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '22px' }}>
              {/* Type 1: 회원권 */}
              <div
                className={`decision-choice-card ${!isOccupied ? 'decision-card-emerald' : 'decision-card-amber'}`}
                onClick={() => handleDecisionConfirm('MEMBERSHIP')}
                style={{
                  padding: '32px 26px 26px 26px',
                  borderRadius: '32px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  textAlign: 'center',
                  gap: '18px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px' }}>
                  <span
                    style={{
                      fontSize: '15px',
                      fontWeight: 800,
                      padding: '5px 14px',
                      borderRadius: '999px',
                      backgroundColor: !isOccupied ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-amber-bg, #FAF0E4)',
                      color: !isOccupied ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-amber-ink, #9A5412)',
                      letterSpacing: '-0.2px',
                    }}
                  >
                    {lang === 'KO' ? '회원 전용' : 'Member'}
                  </span>
                  <div
                    style={{
                      padding: '9px',
                      borderRadius: '50%',
                      background: !isOccupied ? 'rgba(20, 59, 46, 0.10)' : 'rgba(180, 105, 30, 0.12)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <div
                      style={{
                        background: !isOccupied
                          ? 'linear-gradient(145deg, var(--kiosk-primary-mid, #1E5442) 0%, var(--kiosk-primary, #143B2E) 100%)'
                          : 'linear-gradient(145deg, #C97D32 0%, #9E5918 100%)',
                        padding: '22px',
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: !isOccupied
                          ? '0 10px 24px rgba(20, 59, 46, 0.28)'
                          : '0 10px 24px rgba(158, 89, 24, 0.26)',
                      }}
                    >
                      <UserCheck size={42} strokeWidth={2.4} style={{ color: 'var(--kiosk-surface-soft, #FAF8F2)' }} />
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <span style={{ fontSize: '34px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.9px', lineHeight: 1.2, wordBreak: 'keep-all' }}>
                    {lang === 'KO'
                      ? (!isOccupied ? '보유 회원권으로 배정' : '보유 회원권 대기')
                      : 'Membership Pass'}
                  </span>
                  <span style={{ fontSize: '19px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, lineHeight: 1.4, wordBreak: 'keep-all' }}>
                    {lang === 'KO'
                      ? (!isOccupied ? '기간·횟수권 회원 인증' : '회원권으로 대기 예약')
                      : 'Authenticate with your active pass.'}
                  </span>
                </div>

                <div
                  className={`decision-tactile-btn ${!isOccupied ? 'decision-btn-emerald' : 'decision-btn-amber'}`}
                  style={{ '--decision-sheen-delay': '0s' } as React.CSSProperties}
                >
                  <span style={{ position: 'relative', zIndex: 2 }}>
                    {!isOccupied ? '회원 인증하기' : '회원 인증 대기'}
                  </span>
                  <ArrowRight
                    size={27}
                    strokeWidth={3}
                    className="decision-btn-arrow"
                    aria-hidden="true"
                    style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                  />
                </div>
              </div>

              {/* Type 2: 일일권 */}
              <div
                className="decision-choice-card decision-card-blue"
                onClick={() => handleDecisionConfirm('DAILY')}
                style={{
                  padding: '32px 26px 26px 26px',
                  borderRadius: '32px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  textAlign: 'center',
                  gap: '18px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px' }}>
                  <span
                    style={{
                      fontSize: '15px',
                      fontWeight: 800,
                      padding: '5px 14px',
                      borderRadius: '999px',
                      backgroundColor: '#F3ECE0',
                      color: '#7D5F2E',
                      letterSpacing: '-0.2px',
                    }}
                  >
                    {lang === 'KO' ? '비회원 · 카드결제' : 'Guest · Card'}
                  </span>
                  <div
                    style={{
                      padding: '9px',
                      borderRadius: '50%',
                      background: 'rgba(179, 142, 82, 0.14)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <div
                      style={{
                        background: 'linear-gradient(145deg, #2C3733 0%, #161C1A 100%)',
                        padding: '22px',
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 10px 24px rgba(15, 36, 29, 0.24)',
                      }}
                    >
                      <CreditCard size={42} strokeWidth={2.4} style={{ color: 'var(--kiosk-accent-hi, #DFC086)' }} />
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <span style={{ fontSize: '34px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.9px', lineHeight: 1.2, wordBreak: 'keep-all' }}>
                    {lang === 'KO'
                      ? (!isOccupied ? '일일권 즉시 결제' : '일일권 대기 결제')
                      : 'Daily Pass Payment'}
                  </span>
                  <span style={{ fontSize: '19px', color: 'var(--kiosk-ink-body, #4D5A54)', fontWeight: 700, lineHeight: 1.4, wordBreak: 'keep-all' }}>
                    {lang === 'KO'
                      ? (!isOccupied ? '인증 없이 바로 카드결제' : '인증 없이 대기 카드결제')
                      : 'Purchase a daily pass directly.'}
                  </span>
                </div>

                <div
                  className="decision-tactile-btn decision-btn-blue"
                  style={{ '--decision-sheen-delay': '1.1s' } as React.CSSProperties}
                >
                  <span style={{ position: 'relative', zIndex: 2 }}>
                    {!isOccupied ? '일일권 결제하기' : '일일권 대기 결제'}
                  </span>
                  <ArrowRight
                    size={27}
                    strokeWidth={3}
                    className="decision-btn-arrow"
                    aria-hidden="true"
                    style={{ position: 'relative', zIndex: 2, flexShrink: 0 }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
