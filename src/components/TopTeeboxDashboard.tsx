import React from 'react';
import { CornerUpLeft } from 'lucide-react';
import { Bay } from '../services/api';
import {
  evaluateBayHardwareState,
  isBayTrulyAvailableForKiosk,
  resolveCanonicalBayStatus,
} from '../utils/bayStatusGuard';
import {
  sortFloorsDescending,
  sortBaysByNumber,
  normalizeFloorZoneToken,
  normalizeBayNumberOrder,
  type BayNumberOrder,
} from '../utils/floorUtils';
import { useKioskSettings, KioskTopDashboardMode } from '../stores/kioskSettings';
import { KioskLiveClock } from './KioskLiveClock';

interface TopTeeboxDashboardProps {
  bays: Bay[];
  onBayClick: (bayNo: number) => void;
  lang: 'KO' | 'EN';
  modeOverride?: KioskTopDashboardMode;
  compact?: boolean;
  bayNumberOrder?: BayNumberOrder;
  onClose?: () => void;
  selectedBayNo?: number | null;
  selectedBayNos?: number[];
}

export const TopTeeboxDashboard: React.FC<TopTeeboxDashboardProps> = ({
  bays,
  onBayClick,
  lang,
  modeOverride,
  compact = false,
  bayNumberOrder,
  onClose,
  selectedBayNo,
  selectedBayNos,
}) => {
  const { settings } = useKioskSettings();
  const displayMode: KioskTopDashboardMode = modeOverride || settings.topDashboardMode || 'AUTO';
  const effectiveBayOrder = normalizeBayNumberOrder(bayNumberOrder ?? settings.bayNumberOrder);

  if (displayMode === 'HIDDEN') {
    return null;
  }

  // 🔄 [구역 카테고리 동적 격리] 상위 PracticeSelect에서 전달된 구역 필터링 타석 목록 기준 (PAR3만 안전 제외)
  const practiceBays = bays.filter(bay => {
    const zCode = String(bay.zone_code || bay.zoneCode || '').toUpperCase();
    return zCode !== 'PAR3';
  });

  // 층별 동적 그룹핑 (floor 문자열 필드 기준, 없을 시 floor_no 백업)
  const floorsMap: { [key: string]: Bay[] } = {};
  practiceBays.forEach(bay => {
    const floorKey =
      normalizeFloorZoneToken(bay.floor ?? bay.floor_no) ||
      (bay.floor ? String(bay.floor).trim() : '1F');
    
    if (!floorsMap[floorKey]) {
      floorsMap[floorKey] = [];
    }
    floorsMap[floorKey].push(bay);
  });

  // 층 정렬: 프런트포스(floorUtils.ts)와 1:1 동일하게 건물 물리 층수 내림차순 배치 (예: 3F 상단 -> 2F 중단 -> 1F 최하단)
  const sortedFloors = sortFloorsDescending(Object.keys(floorsMap));
  sortedFloors.forEach(floorKey => {
    floorsMap[floorKey] = sortBaysByNumber(floorsMap[floorKey], effectiveBayOrder);
  });

  const renderBayCard = (bay: Bay, floorBayCount: number) => {
    const hwState = evaluateBayHardwareState(bay);
    const canonicalStatus = resolveCanonicalBayStatus(bay);
    const isUnderMaintenance = hwState.isBlocked;
    const isAvailable = isBayTrulyAvailableForKiosk(bay);
    const isPreOccupied = canonicalStatus === 'PRE_OCCUPIED';
    const isPrepare = canonicalStatus === 'PREPARE';
    const isOccupied = ['OCCUPIED', 'USE', 'IN_USE'].includes(canonicalStatus);

    // 모드 및 타석 수에 따른 타일 치수·타이포그래피 동적 계산
    const isCompactSingleRow = displayMode === 'COMPACT_1ROW' && floorBayCount > 12;
    const isMultiRowAuto = displayMode === 'AUTO' && floorBayCount > 12;
    const tileHeight = compact
      ? (isCompactSingleRow ? '42px' : isMultiRowAuto ? '52px' : '56px')
      : isCompactSingleRow
        ? '54px'
        : isMultiRowAuto
          ? '56px'
          : (sortedFloors.length >= 3 ? '62px' : '68px');
    const numFontSize = compact
      ? (isCompactSingleRow ? (floorBayCount > 16 ? '18px' : '20px') : isMultiRowAuto ? '24px' : '26px')
      : isCompactSingleRow
        ? '22px'
        : isMultiRowAuto
          ? '26px'
          : '28px';

    let bgCol = '#e5e7eb';
    let borderCol = 'transparent';
    let textColor = '#6b7280';
    let cursorStyle = 'not-allowed';
    let glow = 'none';

    const isSelected = selectedBayNo === bay.bay_no || (selectedBayNos && selectedBayNos.includes(bay.bay_no));

    if (isSelected) {
      // 현재 선택된 타석: 테마별 충돌 분리 더블 링 (CLASSIC: 애플 블루 / LUXURY_V2: 포레스트+브론즈)
      bgCol = 'var(--kiosk-bay-selected-bg, #143B2E)';
      borderCol = 'var(--kiosk-bay-selected-border, #B38E52)';
      textColor = '#FFFFFF';
      glow = '0 0 0 3px #FFFFFF, 0 0 0 6px var(--kiosk-bay-selected-border, #B38E52), 0 6px 18px rgba(15, 23, 42, 0.35)';
    } else if (bay.is_paused || bay.is_global_paused) {
      // 일시정지 / 볼회수: 웜 테라코타 앰버
      bgCol = 'var(--kiosk-amber, #B4691E)';
      borderCol = 'rgba(255, 255, 255, 0.25)';
      textColor = '#FFFFFF';
      glow = '0 2px 6px rgba(180, 105, 30, 0.22)';
    } else if (isAvailable) {
      // 빈타석: 웜 세이지 화이트(눈 피로 제거 + 원거리 명암 확보)
      bgCol = 'var(--kiosk-sage-bg, #E3F2EA)';
      borderCol = 'var(--kiosk-sage-border, #8FC4AA)';
      textColor = 'var(--kiosk-ink, #0F241D)';
      cursorStyle = 'pointer';
      glow = 'none';
    } else if (isPreOccupied) {
      // 예약/선점중: 웜 브론즈 앰버
      bgCol = 'var(--kiosk-amber-bg, #FAF0E4)';
      borderCol = 'var(--kiosk-accent, #B38E52)';
      textColor = 'var(--kiosk-accent-ink, #7D5D2B)';
      glow = '0 2px 6px rgba(179, 142, 82, 0.18)';
    } else if (isOccupied || isPrepare) {
      // 사용중: LUXURY_V2 트래버틴 스톤 / CLASSIC POS 로열 파인 그라디언트
      bgCol = 'var(--kiosk-bay-occupied-chip-bg, #EAE6DA)';
      borderCol = 'var(--kiosk-bay-occupied-chip-border, rgba(14, 36, 28, 0.08))';
      textColor = 'var(--kiosk-bay-occupied-chip-text, #858D89)';
      glow = 'none';
    } else if (isUnderMaintenance) {
      // 점검중: 절제된 딥 레드
      bgCol = '#FEF2F2';
      borderCol = '#DC2626';
      textColor = '#991B1B';
      glow = 'none';
    }

    return (
      <div
        key={bay.bay_no}
        onClick={() => isAvailable && onBayClick(bay.bay_no)}
        style={{
          height: tileHeight,
          borderRadius: '11px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: bgCol,
          border: borderCol !== 'transparent' ? `1.5px solid ${borderCol}` : 'none',
          cursor: cursorStyle,
          boxShadow: glow,
          transition: 'all 0.15s cubic-bezier(0.4, 0, 0.2, 1)',
          position: 'relative',
          transform: isSelected ? 'scale(1.10)' : 'none',
          zIndex: isSelected ? 20 : 1,
          animation: isSelected
            ? 'selectedBayHaloPulse 1.8s infinite ease-in-out'
            : (isPreOccupied ? 'dashboardPulse 1.8s infinite ease-in-out' : 'none')
        }}
        title={`${bay.bay_no}번 타석: ${isSelected ? '선택됨' : (bay.is_paused || bay.is_global_paused) ? '일시정지' : isAvailable ? '이용가능' : (isOccupied || isPrepare) ? '사용중' : isPreOccupied ? '선점중' : hwState.isBallEmpty ? '공부족' : (hwState.shortLabel || '점검중')}`}
      >
        {/* 타석 번호 (색상으로만 상태 구분, 글씨 라벨 일절 없음) */}
        <span style={{ fontSize: numFontSize, fontWeight: 800, color: textColor, lineHeight: 1, letterSpacing: '-0.5px', fontVariantNumeric: 'tabular-nums' }}>
          {bay.bay_no}
        </span>

        {/* 좌타석(Left Teebox)인 경우 샴페인 브론즈 L 배지 */}
        {bay.type === 'LEFT' && (
          <span 
            style={{ 
              position: 'absolute', 
              top: '-4px', 
              right: '-4px', 
              fontSize: '11px', 
              fontWeight: 900, 
              background: 'var(--kiosk-accent-ink, #7C5D32)', 
              color: '#FFFFFF', 
              padding: '1px 5px', 
              borderRadius: '6px',
              border: '1px solid #FFFFFF',
              boxShadow: '0 1px 3px rgba(14, 36, 28, 0.2)'
            }}
          >
            L
          </span>
        )}
      </div>
    );
  };

  return (
    <div 
      style={{
        width: '100%',
        height: 'auto',
        background: '#ffffff',
        borderRadius: compact ? '24px' : '0 0 32px 32px',
        display: 'flex',
        flexDirection: 'column',
        padding: compact ? '18px 24px 20px 24px' : '22px 36px 24px 36px',
        boxSizing: 'border-box',
        justifyContent: 'space-between',
        position: 'relative',
        boxShadow: compact ? 'none' : '0 10px 26px rgba(14, 36, 28, 0.06)',
        borderBottom: compact ? 'none' : '1.5px solid rgba(14, 36, 28, 0.10)',
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      {/* 헤더 및 통계 요약 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', zIndex: 1, marginBottom: compact ? '12px' : '16px', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', whiteSpace: 'nowrap', minWidth: 0 }}>
          <span 
            style={{ 
              width: '12px', 
              height: '12px', 
              borderRadius: '50%', 
              background: 'var(--kiosk-vacant, #1A7A55)',
              boxShadow: '0 0 0 5px rgba(26, 122, 85, 0.14)',
              flexShrink: 0,
            }} 
          />
          <h2 style={{ fontSize: compact ? '25px' : '26px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.6px', margin: 0, whiteSpace: 'nowrap' }}>
            {lang === 'KO' ? '실시간 타석 종합 현황판' : 'Live Teebox Status'}
          </h2>
          <span style={{ fontSize: compact ? '15px' : '16px', fontWeight: 600, color: 'var(--kiosk-ink-muted-alt, #76807B)', marginLeft: '2px', whiteSpace: 'nowrap' }}>
            {lang === 'KO' ? '· 빈 타석 터치 시 즉시 배정' : '· Tap an open bay to assign'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0, whiteSpace: 'nowrap' }}>
          <KioskLiveClock lang={lang} variant="header" />

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              style={{
                width: compact ? '46px' : '50px',
                height: compact ? '46px' : '50px',
                borderRadius: '50%',
                background: 'var(--kiosk-primary, #143B2E)',
                border: '1.5px solid rgba(179, 142, 82, 0.42)',
                color: 'var(--kiosk-canvas, #F5F3EC)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(14, 36, 28, 0.16)',
                transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                WebkitTapHighlightColor: 'transparent',
                flexShrink: 0,
              }}
              title={lang === 'KO' ? '돌아가기' : 'Back'}
              onMouseDown={(e) => { e.currentTarget.style.transform = 'scale(0.92)'; }}
              onMouseUp={(e) => { e.currentTarget.style.transform = 'scale(1)'; }}
              onTouchStart={(e) => { e.currentTarget.style.transform = 'scale(0.92)'; }}
              onTouchEnd={(e) => { e.currentTarget.style.transform = 'scale(1)'; }}
            >
              <CornerUpLeft size={compact ? 22 : 24} strokeWidth={2.8} />
            </button>
          )}
        </div>
      </div>

      {/* 층별 지능형 반응형 그리드 (12개 이하 1줄 대형 와이드 / 13개 이상 2줄 균등 분할) */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? '10px' : '14px', zIndex: 1, width: '100%' }}>
        {sortedFloors.map(floor => {
          const floorBays = floorsMap[floor];
          const bayCount = floorBays.length;
          const availableCount = floorBays.filter(b => isBayTrulyAvailableForKiosk(b)).length;

          // 지능형 열 수 산출:
          // - COMPACT_1ROW: 무조건 bayCount 1줄
          // - AUTO: 12개 이하면 1줄 와이드(최대 92px), 13개 이상이면 2줄 균등 분할(Math.ceil(bayCount / 2))
          const cols =
            displayMode === 'COMPACT_1ROW'
              ? Math.max(bayCount, 1)
              : bayCount <= 12
              ? Math.max(bayCount, 1)
              : Math.ceil(bayCount / 2);

          return (
            <div key={floor} style={{ display: 'flex', flexDirection: 'column', width: '100%' }}>
              {/* 상단 층수 라벨 배지 및 요약 정보 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: compact ? '6px' : '7px' }}>
                <span 
                  style={{ 
                    fontSize: compact ? '15px' : '17px', 
                    fontWeight: 900, 
                    color: '#FFFFFF', 
                    background: 'var(--kiosk-primary, #143B2E)', 
                    padding: compact ? '3px 12px' : '4px 14px', 
                    borderRadius: '9px',
                    letterSpacing: '-0.2px'
                  }}
                >
                  {floor}
                </span>
                <span style={{ fontSize: compact ? '16px' : '18px', color: 'var(--kiosk-vacant, #1A7A55)', fontWeight: 800 }}>
                  {lang === 'KO' ? `이용 가능 ${availableCount}석` : `${availableCount} Available`}
                </span>
              </div>
              
              {/* 타석 그리드: 우측 빈 여백 없이 화면 가로 폭에 맞춰 시원하게 자동 확장 */}
              <div 
                style={{ 
                  display: 'grid', 
                  gridTemplateColumns:
                    bayCount <= 6 && displayMode === 'AUTO'
                      ? `repeat(${cols}, minmax(68px, 110px))`
                      : `repeat(${cols}, minmax(0, 1fr))`,
                  gap: compact
                    ? (displayMode === 'COMPACT_1ROW' && bayCount > 12 ? '5px' : '7px')
                    : (displayMode === 'COMPACT_1ROW' && bayCount > 14 ? '5px' : '8px'),
                  width: '100%',
                }}
              >
                {floorBays.map(bay => renderBayCard(bay, bayCount))}
              </div>
            </div>
          );
        })}
      </div>
      
      {/* 선점 타석 실시간 럭셔리 골드 파동 및 선택 타석 블루 펄스 애니메이션 */}
      <style>{`
        @keyframes dashboardPulse {
          0% {
            box-shadow: 0 0 0 0px rgba(179, 142, 82, 0.55);
          }
          70% {
            box-shadow: 0 0 0 6px rgba(179, 142, 82, 0);
          }
          100% {
            box-shadow: 0 0 0 0px rgba(179, 142, 82, 0);
          }
        }
        @keyframes selectedBayHaloPulse {
          0% {
            transform: scale(1.06);
            box-shadow: 0 0 0 3px #FFFFFF, 0 0 0 5.5px var(--kiosk-bay-selected-border, #B38E52), 0 4px 14px rgba(15, 23, 42, 0.28);
          }
          50% {
            transform: scale(1.13);
            box-shadow: 0 0 0 4px #FFFFFF, 0 0 0 7.5px var(--kiosk-bay-selected-border, #B38E52), 0 8px 20px var(--kiosk-bay-selected-ring, rgba(179, 142, 82, 0.28));
          }
          100% {
            transform: scale(1.06);
            box-shadow: 0 0 0 3px #FFFFFF, 0 0 0 5.5px var(--kiosk-bay-selected-border, #B38E52), 0 4px 14px rgba(15, 23, 42, 0.28);
          }
        }
      `}</style>
    </div>
  );
};
