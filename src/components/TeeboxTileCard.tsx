import React from 'react';
import { api, Bay } from '../services/api';
import { Lock, Wrench, Clock } from 'lucide-react';
import { TimeMaster } from '../utils/timeMaster';
import { KioskTimeDisplay } from './common/KioskTimeDisplay';
import {
  evaluateBayHardwareState,
  isBayTrulyAvailableForKiosk,
  resolveCanonicalBayStatus,
  resolveKioskSimulatorBadgeLabel,
} from '../utils/bayStatusGuard';

interface TeeboxTileCardProps {
  bay: Bay;
  isSelected: boolean;
  onSelect: (bayNo: number) => void;
  lang?: 'KO' | 'EN';
  selectionIndex?: number | null;
  isJustAllocated?: boolean;
  isCurrentMyBay?: boolean; // ✨ 타석 이동 모드: 본인 현재 이용 타석
  isMoveMode?: boolean; // ✨ 타석 이동 모드 여부
  isLocking?: boolean; // ✨ 타석 선점 API 진행 중 표시
}

export const TeeboxTileCard: React.FC<TeeboxTileCardProps> = ({
  bay,
  isSelected,
  onSelect,
  lang = 'KO',
  selectionIndex = null,
  isJustAllocated = false,
  isCurrentMyBay = false,
  isMoveMode = false,
  isLocking = false,
}) => {
  const hwState = evaluateBayHardwareState(bay);
  const canonicalStatus = resolveCanonicalBayStatus(bay);
  const isOccupied = ['OCCUPIED', 'USE', 'IN_USE'].includes(canonicalStatus);
  const isPreOccupied = canonicalStatus === 'PRE_OCCUPIED';
  const isPrepare = canonicalStatus === 'PREPARE';
  const isMaintenance = hwState.isBlocked;
  const isLessonOnly = Boolean(bay.is_lesson_only);
  const isAvailable = isBayTrulyAvailableForKiosk(bay);
  const isSelfLocked = isPreOccupied && (isSelected || (!!bay.lock_terminal_id && bay.lock_terminal_id === api.getTerminalId()));
  const isClickable = !isMaintenance && (isAvailable || isOccupied || isPrepare || isSelected || isSelfLocked || isLessonOnly || isCurrentMyBay);

  const hasWaitlist = Boolean(bay.waiting_res_count && bay.waiting_res_count > 0);
  const totalRemainingMin = TimeMaster.getTotalWaitMinutes(bay);
  const rawAvailableEndTimeStr = TimeMaster.formatAvailableFromTime(bay);
  const endTimeParts = TimeMaster.parseDisplayTimeParts(rawAvailableEndTimeStr, lang);
  const finalEndTimeStr = endTimeParts ? `~${endTimeParts.digits}` : rawAvailableEndTimeStr;

  const progressPercent = totalRemainingMin >= 60
    ? 100
    : Math.max(0, Math.min(100, (totalRemainingMin / 60) * 100));

  // 스펙 텍스트 라벨 (좌타/장비 - 우타 및 내부 제어기명은 시각적 소음 제거를 위해 미노출)
  const handed = bay.handedness || (bay.type === 'LEFT' ? 'LEFT' : 'RIGHT');
  const isSpecialHanded = handed === 'LEFT' || handed === 'BOTH';
  const simulatorBadgeLabel = resolveKioskSimulatorBadgeLabel(bay.simulator_type);

  return (
    <div
      onClick={() => isClickable && !isLocking && onSelect(bay.bay_no)}
      style={{
        position: 'relative',
        borderRadius: '20px',
        padding: '10px 8px 9px 8px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        aspectRatio: '1 / 1.22',
        cursor: isLocking ? 'wait' : (isCurrentMyBay ? 'default' : (isClickable ? 'pointer' : 'not-allowed')),
        transition: 'all 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
        transform: isJustAllocated ? 'scale(1.04) translateY(-3px)' : (isSelected || isLocking) ? 'scale(1.02) translateY(-3px)' : 'scale(1)',
        boxSizing: 'border-box',
        
        // LUXURY_V2: 웜 트래버틴 스톤 / CLASSIC: POS CustomerBayCard 로열 파인 그라디언트 + 다크 글래스 KPI
        background: isJustAllocated
          ? 'var(--kiosk-bay-selected-bg, #143B2E)'
          : isSelected
          ? 'var(--kiosk-bay-selected-bg, #143B2E)'
          : (isCurrentMyBay || isLocking)
          ? 'var(--kiosk-sage-bg, #E3F2EA)'
          : isAvailable
          ? '#FFFFFF'
          : (isOccupied || isPrepare)
          ? 'var(--kiosk-bay-occupied-bg, #EAE6DA)'
          : isPreOccupied
          ? 'var(--kiosk-amber-bg, #FAF0E4)'
          : '#FEF2F2',
        
        border: isJustAllocated
          ? '3px solid var(--kiosk-bay-selected-border, #B38E52)'
          : isSelected
          ? '3px solid var(--kiosk-bay-selected-border, #B38E52)'
          : (isCurrentMyBay || isLocking)
          ? '2.5px solid var(--kiosk-vacant, #1A7A55)'
          : isAvailable
          ? '2px solid var(--kiosk-sage-border-soft, #9CCAB3)'
          : (isOccupied || isPrepare)
          ? '1.5px solid var(--kiosk-bay-occupied-border, rgba(14, 36, 28, 0.08))'
          : isPreOccupied
          ? '1.5px dashed var(--kiosk-accent, #B38E52)'
          : '1.5px solid #F5C2C2',
        
        boxShadow: isJustAllocated
          ? '0 0 0 4px var(--kiosk-bay-selected-ring, rgba(179, 142, 82, 0.28)), 0 16px 32px rgba(15, 23, 42, 0.30)'
          : isSelected
          ? '0 12px 26px rgba(15, 23, 42, 0.26), 0 0 0 3px var(--kiosk-bay-selected-ring, rgba(179, 142, 82, 0.28))'
          : (isCurrentMyBay || isLocking)
          ? '0 6px 18px rgba(26, 122, 85, 0.14)'
          : isAvailable
          ? '0 5px 14px rgba(14, 36, 28, 0.045)'
          : (isOccupied || isPrepare)
          ? 'var(--kiosk-bay-occupied-shadow, none)'
          : 'none',
        
        overflow: 'hidden',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      {/* 상단 샴페인 골드 액센트 바 (CLASSIC POS CustomerBayCard 패밀리룩) */}
      {!isSelected && !isJustAllocated && !isCurrentMyBay && !isMaintenance && (isOccupied || isPrepare) && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: 'var(--kiosk-bay-occupied-accent-h, 0px)',
            background: 'var(--kiosk-bay-occupied-accent-bar, transparent)',
            pointerEvents: 'none',
            zIndex: 2,
          }}
        />
      )}
      {/* ✨ 방금 배정 완료된 타석인 경우 내 타석 배지 표시 */}
      {isJustAllocated && (
        <div
          style={{
            position: 'absolute',
            top: '10px',
            right: '10px',
            background: '#10b981',
            color: '#ffffff',
            fontSize: '11px',
            fontWeight: 900,
            padding: '3px 8px',
            borderRadius: '10px',
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
            zIndex: 10
          }}
        >
          ✨ 내 타석
        </div>
      )}

      {/* ⛳ 타석 이동 시 현재 이용 중인 본인 타석 배지 표시 */}
      {isCurrentMyBay && (
        <div
          style={{
            position: 'absolute',
            top: '10px',
            right: '10px',
            background: '#059669',
            color: '#ffffff',
            fontSize: '11px',
            fontWeight: 900,
            padding: '3px 8px',
            borderRadius: '10px',
            boxShadow: '0 2px 8px rgba(5, 150, 105, 0.3)',
            zIndex: 10
          }}
        >
          ⛳ 현재 내 타석
        </div>
      )}

      {/* 동반자 다중 선택 순서 배지 */}
      {selectionIndex && !isJustAllocated && (
        <div
          style={{
            position: 'absolute',
            top: '10px',
            right: '10px',
            width: '26px',
            height: '26px',
            borderRadius: '50%',
            backgroundColor: isSelected ? '#ffffff' : '#047857',
            color: isSelected ? '#047857' : '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 800,
            fontSize: '14px',
            boxShadow: '0 4px 10px rgba(0, 0, 0, 0.15)',
            zIndex: 10,
          }}
        >
          {selectionIndex}
        </div>
      )}

      {/* 1. 상단 헤더(26px): 좌측 스펙 배지 & 우측 상태 인디케이터 (1줄 고정) */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', minHeight: '26px', gap: '4px', flexWrap: 'nowrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'nowrap', minWidth: 0, overflow: 'hidden' }}>
          {/* 특수 타석 방향만 강조 표출 (우타는 디폴트이므로 노이즈 방지를 위해 완전 미노출) */}
          {isSpecialHanded && (
            <span
              style={{
                fontSize: '12px',
                fontWeight: 800,
                padding: '3px 7px',
                borderRadius: '6px',
                backgroundColor: isSelected
                  ? 'rgba(242, 222, 192, 0.22)'
                  : (isOccupied || isPrepare)
                  ? 'var(--kiosk-bay-occupied-handed-bg, rgba(242, 222, 192, 0.16))'
                  : 'var(--kiosk-accent-bg, #F5EEE1)',
                color: isSelected
                  ? '#F5E6C8'
                  : (isOccupied || isPrepare)
                  ? 'var(--kiosk-bay-occupied-handed-color, #F5E6C8)'
                  : 'var(--kiosk-accent-ink, #7D5D2B)',
                border: isSelected
                  ? '1px solid rgba(242, 222, 192, 0.45)'
                  : (isOccupied || isPrepare)
                  ? '1px solid var(--kiosk-bay-occupied-handed-border, rgba(223, 192, 134, 0.42))'
                  : '1px solid rgba(179, 142, 82, 0.48)',
                letterSpacing: '-0.3px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {handed === 'LEFT' ? '좌타' : '양타'}
            </span>
          )}

          {/* 유효한 고객용 장비/등급만 동적 표출 (NONE 및 내부 제어기명 제외) */}
          {simulatorBadgeLabel && (
            <span
              style={{
                fontSize: '11px',
                fontWeight: 800,
                padding: '3px 6px',
                borderRadius: '6px',
                backgroundColor: isSelected
                  ? 'rgba(255,255,255,0.18)'
                  : (isOccupied || isPrepare)
                  ? 'var(--kiosk-bay-occupied-sim-bg, #1d1d1f)'
                  : '#1d1d1f',
                color: '#ffffff',
                letterSpacing: '-0.3px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {simulatorBadgeLabel}
            </span>
          )}

          {/* 스크린 규격 배지 */}
          {bay.screen_spec && !['STANDARD', 'NONE'].includes(String(bay.screen_spec).toUpperCase()) && (
            <span
              style={{
                fontSize: '11px',
                fontWeight: 800,
                padding: '3px 6px',
                borderRadius: '6px',
                backgroundColor: isSelected ? 'rgba(255,255,255,0.16)' : '#f2f2f7',
                color: isSelected ? '#ffffff' : '#48484a',
                letterSpacing: '-0.3px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {bay.screen_spec === 'WIDE_16_9' ? '16:9' : '커브드'}
            </span>
          )}

          {/* 동반자 허용 배지 */}
          {bay.allow_companion && (
            <span
              style={{
                fontSize: '11px',
                fontWeight: 800,
                padding: '3px 6px',
                borderRadius: '6px',
                backgroundColor: isSelected ? 'rgba(255,255,255,0.16)' : '#ecfeff',
                color: isSelected ? '#ffffff' : '#0e7490',
                letterSpacing: '-0.3px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              동반자
            </span>
          )}

          {/* 레슨 전용 배지 */}
          {bay.is_lesson_only && (
            <span
              style={{
                fontSize: '11px',
                fontWeight: 800,
                padding: '3px 6px',
                borderRadius: '6px',
                backgroundColor: isSelected ? 'rgba(255,255,255,0.16)' : '#fef3c7',
                color: isSelected ? '#ffffff' : '#b45309',
                letterSpacing: '-0.3px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              레슨
            </span>
          )}

          {/* 점검 / 볼부족 상태 배지 */}
          {isMaintenance && (
            <span
              style={{
                fontSize: '11px',
                fontWeight: 800,
                padding: '3px 6px',
                borderRadius: '6px',
                backgroundColor: hwState.isBallEmpty ? '#fef3c7' : '#fee2e2',
                color: hwState.isBallEmpty ? '#b45309' : '#dc2626',
                border: hwState.isBallEmpty ? '1px solid #fde68a' : '1px solid #fecaca',
                letterSpacing: '-0.3px',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {hwState.isBallEmpty ? '공부족' : hwState.shortLabel || '점검중'}
            </span>
          )}
        </div>

        {/* 우측 상단: 상태별 인디케이터 (가능 / 사용중 / 선점중 / 점검) */}
        {!selectionIndex && !isJustAllocated && !isCurrentMyBay && (
          <>
            {isLocking && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  color: '#059669',
                  fontSize: '14px',
                  fontWeight: 800,
                  letterSpacing: '-0.3px',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    backgroundColor: '#059669',
                    flexShrink: 0,
                  }}
                />
                <span>{lang === 'KO' ? '확인 중...' : 'Checking...'}</span>
              </div>
            )}
            {!isLocking && (isAvailable || isSelected) && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  color: isSelected ? 'var(--kiosk-bay-selected-text, #F6E6C9)' : 'var(--kiosk-vacant, #1A7A55)',
                  fontSize: '15px',
                  fontWeight: 800,
                  letterSpacing: '-0.3px',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '50%',
                    backgroundColor: isSelected ? 'var(--kiosk-bay-selected-border, #B38E52)' : 'var(--kiosk-vacant, #1A7A55)',
                    flexShrink: 0,
                  }}
                />
                <span>{isSelected ? '선택됨' : '가능'}</span>
              </div>
            )}
            {!isLocking && !isSelected && !isMaintenance && (isOccupied || isPrepare) && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  color: isSelected ? '#ffffff' : 'var(--kiosk-bay-occupied-label, #CFD6D3)',
                  fontSize: '14px',
                  fontWeight: 800,
                  letterSpacing: '-0.3px',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    backgroundColor: isSelected ? '#34d399' : 'var(--kiosk-bay-occupied-dot, #DFC086)',
                    flexShrink: 0,
                  }}
                />
                <span>
                  {isSelected
                    ? (lang === 'KO' ? '대기선택' : 'Select')
                    : ((bay.waiting_res_count && bay.waiting_res_count > 0)
                        ? (lang === 'KO' ? `대기 ${bay.waiting_res_count}명` : `Wait ${bay.waiting_res_count}`)
                        : (lang === 'KO' ? '사용중' : 'In Use'))}
                </span>
              </div>
            )}
            {!isLocking && !isSelected && !isMaintenance && isPreOccupied && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  color: isSelected ? '#ffffff' : '#d97706',
                  fontSize: '14px',
                  fontWeight: 800,
                  letterSpacing: '-0.3px',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    backgroundColor: '#f59e0b',
                    flexShrink: 0,
                  }}
                />
                <span>선점중</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* 2. 정중앙(Center Hero): 대칭형 타석 번호 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1, margin: '0' }}>
        <span
          style={{
            fontSize: isAvailable ? '56px' : '46px',
            fontWeight: 900,
            letterSpacing: '-1.5px',
            lineHeight: 1,
            fontVariantNumeric: 'tabular-nums',
            color: (isJustAllocated || isSelected)
              ? '#FFFFFF'
              : isCurrentMyBay
              ? 'var(--kiosk-primary, #143B2E)'
              : isAvailable
              ? 'var(--kiosk-ink, #0F241D)'
              : (isOccupied || isPrepare)
              ? 'var(--kiosk-bay-occupied-num, #FAF8F2)'
              : '#858D89',
          }}
        >
          {String(bay.bay_no).padStart(2, '0')}
        </span>
      </div>

      {/* 3. 하단(고시인성 정보 박스): 상하 2단 풀폭 카드형(사용중) & 대형 상태 배지 */}
      <div style={{ minHeight: '84px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
        {isCurrentMyBay && (
          <div
            style={{
              height: '52px',
              borderRadius: '12px',
              backgroundColor: '#d1fae5',
              border: '1.5px solid #6ee7b7',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#047857',
              fontSize: '15px',
              fontWeight: 900,
              letterSpacing: '-0.3px',
              whiteSpace: 'nowrap',
            }}
          >
            {lang === 'KO' ? '현재 내 타석 (보전)' : 'Current Teebox (Keep)'}
          </div>
        )}

        {!isCurrentMyBay && isLocking && (
          <div
            style={{
              height: '52px',
              borderRadius: '12px',
              backgroundColor: '#d1fae5',
              border: '1.5px solid #059669',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#065f46',
              fontSize: '15px',
              fontWeight: 800,
              letterSpacing: '-0.3px',
              whiteSpace: 'nowrap',
            }}
          >
            {lang === 'KO' ? '타석 선점 확인 중...' : 'Reserving...'}
          </div>
        )}

        {!isCurrentMyBay && !isLocking && (isAvailable || isSelected) && (
          <div
            style={{
              height: '50px',
              borderRadius: '13px',
              backgroundColor: isSelected ? 'var(--kiosk-bay-selected-pill-bg, rgba(242, 222, 192, 0.18))' : 'var(--kiosk-sage-bg, #E3F2EA)',
              border: isSelected ? '1px solid var(--kiosk-bay-selected-pill-border, rgba(242, 222, 192, 0.45))' : '1.5px solid #BBD8C9',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: isSelected ? 'var(--kiosk-bay-selected-text, #F6E6C9)' : 'var(--kiosk-vacant-ink, #135B3F)',
              fontSize: '17px',
              fontWeight: 900,
              letterSpacing: '-0.3px',
              whiteSpace: 'nowrap',
            }}
          >
            {isSelected 
              ? (isMoveMode ? (lang === 'KO' ? '이동 선택 완료' : 'Move Selected') : (lang === 'KO' ? '선택 완료' : 'Selected')) 
              : (isMoveMode ? (lang === 'KO' ? '즉시 이동 가능' : 'Move Available') : (lang === 'KO' ? '즉시 배정 가능' : 'Available'))}
          </div>
        )}

        {!isCurrentMyBay && !isLocking && !isSelected && !isMaintenance && (isOccupied || isPrepare) && (
          <div
            className="kiosk-occupied-kpi-box"
            style={{
              background: 'var(--kiosk-bay-occupied-kpi-bg, #FFFFFF)',
              borderRadius: '14px',
              border: 'var(--kiosk-bay-occupied-kpi-border, 1px solid rgba(14, 36, 28, 0.08))',
              boxShadow: 'var(--kiosk-bay-occupied-kpi-shadow, 0 2px 8px rgba(14, 36, 28, 0.04))',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            {/* 1단: 남은 시간 / 남은 대기 */}
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: '4px',
                padding: '7px 11px 6px 11px',
                background: bay.is_paused
                  ? 'var(--kiosk-bay-occupied-kpi-row1-warn-bg, #FAF0E4)'
                  : totalRemainingMin <= 15
                  ? 'var(--kiosk-bay-occupied-kpi-row1-warn-bg, #FAF0E4)'
                  : 'var(--kiosk-bay-occupied-kpi-row1-bg, #F7F5EF)',
              }}
            >
              <span
                style={{
                  fontSize: '14px',
                  fontWeight: 800,
                  color: bay.is_paused ? 'var(--kiosk-bay-occupied-kpi-num, #B4691E)' : 'var(--kiosk-bay-occupied-kpi-sub, #66706B)',
                  letterSpacing: '-0.4px',
                  lineHeight: 1.1,
                  whiteSpace: 'nowrap',
                }}
              >
                {bay.is_paused
                  ? (lang === 'KO' ? '일시 정지' : 'Paused')
                  : hasWaitlist
                  ? (lang === 'KO' ? '남은 대기' : 'Wait Time')
                  : (lang === 'KO' ? '남은 시간' : 'Time Left')}
              </span>
              <span
                style={{
                  fontSize: bay.is_paused ? '16px' : (totalRemainingMin > 0 ? '27px' : '19px'),
                  fontWeight: 900,
                  color: 'var(--kiosk-bay-occupied-kpi-num, #B4691E)',
                  letterSpacing: '-0.7px',
                  lineHeight: 1,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {bay.is_paused
                  ? (lang === 'KO' ? '볼회수중' : 'Hold')
                  : totalRemainingMin > 0
                  ? (lang === 'KO' ? `${totalRemainingMin}분` : `${totalRemainingMin}m`)
                  : (lang === 'KO' ? '1분 미만' : '< 1m')}
              </span>
            </div>

            <div style={{ width: '100%', height: '1px', backgroundColor: 'var(--kiosk-bay-occupied-kpi-divider, rgba(14, 36, 28, 0.08))', flexShrink: 0 }} />

            {/* 2단: 종료 시각 */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '4px',
                padding: '6px 10px',
                minHeight: '36px',
                background: 'var(--kiosk-bay-occupied-kpi-row2-bg, #FFFFFF)',
              }}
            >
              <span
                style={{
                  fontSize: '13px',
                  fontWeight: 800,
                  color: 'var(--kiosk-bay-occupied-kpi-sub, #66706B)',
                  letterSpacing: '-0.4px',
                  lineHeight: 1.1,
                  whiteSpace: 'nowrap',
                }}
              >
                {bay.is_paused
                  ? (lang === 'KO' ? '현재 상태' : 'Status')
                  : hasWaitlist
                  ? (lang === 'KO' ? '예정' : 'Est.')
                  : (lang === 'KO' ? '종료' : 'Ends')}
              </span>
              {bay.is_paused ? (
                <span
                  style={{
                    fontSize: '16px',
                    fontWeight: 900,
                    color: 'var(--kiosk-bay-occupied-kpi-num, #B4691E)',
                    letterSpacing: '-0.6px',
                    lineHeight: 1,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {lang === 'KO' ? '정지중' : 'Paused'}
                </span>
              ) : endTimeParts ? (
                <KioskTimeDisplay
                  value={rawAvailableEndTimeStr}
                  lang={lang}
                  prefix="~"
                  digitFontSize={20}
                  badgeFontSize={11}
                  color="var(--kiosk-bay-occupied-kpi-time, #0F241D)"
                  darkSurface={false}
                  gap={4}
                />
              ) : (
                <span
                  style={{
                    fontSize: '18px',
                    fontWeight: 900,
                    color: 'var(--kiosk-bay-occupied-kpi-time, #0F241D)',
                    letterSpacing: '-0.5px',
                    lineHeight: 1,
                    fontVariantNumeric: 'tabular-nums',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {finalEndTimeStr}
                </span>
              )}
            </div>

            {/* 하단 7px 일체형 매립 프로그레스 바 */}
            <div style={{ width: '100%', height: '7px', background: 'var(--kiosk-bay-occupied-prog-track, #ECE9E0)', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${progressPercent}%`,
                  height: '100%',
                  background: 'var(--kiosk-bay-occupied-prog-fill, #B4691E)',
                  transition: 'width 0.4s ease',
                }}
              />
            </div>
          </div>
        )}

        {!isCurrentMyBay && !isLocking && !isSelected && !isMaintenance && isPreOccupied && (
          <div
            style={{
              height: '48px',
              borderRadius: '12px',
              backgroundColor: isSelected ? 'rgba(255,255,255,0.18)' : '#fef3c7',
              border: isSelected ? '1px solid rgba(255,255,255,0.3)' : '1px solid #fde68a',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '5px',
              color: isSelected ? '#ffffff' : '#b45309',
              fontSize: '14.5px',
              fontWeight: 800,
              whiteSpace: 'nowrap',
            }}
          >
            <Lock size={14} />
            <span>결제 진행 중</span>
          </div>
        )}

        {!isCurrentMyBay && isMaintenance && (
          <div
            style={{
              height: '48px',
              borderRadius: '12px',
              backgroundColor: hwState.isBallEmpty ? '#fef3c7' : '#fee2e2',
              border: hwState.isBallEmpty ? '1px solid #fde68a' : '1px solid #fecaca',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '5px',
              color: hwState.isBallEmpty ? '#b45309' : '#dc2626',
              fontSize: '14.5px',
              fontWeight: 800,
              whiteSpace: 'nowrap',
            }}
          >
            {hwState.isBallEmpty ? (
              <>
                <span style={{ fontSize: '13px' }}>⚠️</span>
                <span>공부족 (점검)</span>
              </>
            ) : (
              <>
                <Wrench size={13} />
                <span>{hwState.shortLabel || '점검 중'}</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
