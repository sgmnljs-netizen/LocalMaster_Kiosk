import React from 'react';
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
import { useKioskSettings } from '../stores/kioskSettings';

export type BayDotStatus =
  | 'SELECTED'
  | 'AVAILABLE'
  | 'PAUSED'
  | 'PRE_OCCUPIED'
  | 'OCCUPIED'
  | 'MAINTENANCE';

export interface BayDotFloorRow {
  floorLabel: string;
  bays: Bay[];
  hasSelectedBay: boolean;
  availableCount: number;
}

export interface BayDotMiniMapModel {
  floors: BayDotFloorRow[];
  overallMaxBays: number;
  selectedSet: Set<number>;
  selectedSummary: Array<{ bayNo: number; floorLabel: string }>;
  isCompact: boolean;
}

export interface KioskBayDotMiniMapProps {
  bays: Bay[];
  selectedBayNo: number | null;
  selectedBayNos?: number[];
  lang?: 'KO' | 'EN';
  bayNumberOrder?: BayNumberOrder;
  selectedZoneIds?: Array<string | number>;
  maxWidth?: string;
}

export function resolveBayDotStatus(bay: Bay, selectedSet: ReadonlySet<number>): BayDotStatus {
  const bayNo = Number(bay.bay_no);
  if (Number.isFinite(bayNo) && selectedSet.has(bayNo)) {
    return 'SELECTED';
  }
  if (bay.is_paused || bay.is_global_paused) {
    return 'PAUSED';
  }
  if (isBayTrulyAvailableForKiosk(bay)) {
    return 'AVAILABLE';
  }
  const canonicalStatus = resolveCanonicalBayStatus(bay);
  if (canonicalStatus === 'PRE_OCCUPIED') {
    return 'PRE_OCCUPIED';
  }
  if (['OCCUPIED', 'USE', 'IN_USE', 'PREPARE'].includes(canonicalStatus)) {
    return 'OCCUPIED';
  }
  if (evaluateBayHardwareState(bay).isBlocked) {
    return 'MAINTENANCE';
  }
  return 'OCCUPIED';
}

export function buildBayDotMiniMapModel(params: {
  bays: Bay[];
  selectedBayNo: number | null;
  selectedBayNos?: number[];
  bayNumberOrder?: BayNumberOrder;
  selectedZoneIds?: Array<string | number>;
}): BayDotMiniMapModel {
  const { bays, selectedBayNo, selectedBayNos, bayNumberOrder, selectedZoneIds } = params;
  const effectiveBayOrder = normalizeBayNumberOrder(bayNumberOrder);

  const selectedSet = new Set<number>();
  const addValidBayNo = (raw: unknown) => {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return;
    if (typeof raw === 'string' && raw.trim() === '') return;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) {
      selectedSet.add(n);
    }
  };
  addValidBayNo(selectedBayNo);
  if (Array.isArray(selectedBayNos)) {
    for (const no of selectedBayNos) {
      addValidBayNo(no);
    }
  }

  // PAR3 제외 (PracticeSelect·TopTeeboxDashboard와 동일 기준)
  const safeBays = Array.isArray(bays) ? bays : [];
  const nonPar3Bays = safeBays.filter((bay) => {
    const zCode = String(bay.zone_code || bay.zoneCode || '').toUpperCase();
    return zCode !== 'PAR3';
  });

  // PracticeSelect.tsx 구역 격리와 1:1 정합: selectedZoneIds 명시 시 zone_code/category_id/zone_id 매칭, 미지정 시 ROOM 제외
  let practiceBays: Bay[];
  if (Array.isArray(selectedZoneIds) && selectedZoneIds.length > 0) {
    const normalizedTargets = selectedZoneIds.map((zid) => String(zid).trim().toUpperCase()).filter(Boolean);
    const filtered = nonPar3Bays.filter((bay) => {
      const zCode = String(bay.zone_code || bay.zoneCode || '').trim().toUpperCase();
      const catId = String(bay.category_id ?? '').trim().toUpperCase();
      const zId = String((bay as Bay & { zone_id?: number | string }).zone_id ?? '').trim().toUpperCase();
      return normalizedTargets.some((t) => (zCode && t === zCode) || (catId && t === catId) || (zId && t === zId));
    });
    const hasSelectedInFiltered =
      selectedSet.size === 0 || filtered.some((b) => selectedSet.has(Number(b.bay_no)));
    practiceBays = filtered.length > 0 && hasSelectedInFiltered ? filtered : nonPar3Bays;
  } else {
    const withoutRoom = nonPar3Bays.filter((bay) => {
      const zCode = String(bay.zone_code || bay.zoneCode || '').toUpperCase();
      return zCode !== 'ROOM';
    });
    const hasSelectedWithoutRoom =
      selectedSet.size === 0 || withoutRoom.some((b) => selectedSet.has(Number(b.bay_no)));
    practiceBays = withoutRoom.length > 0 && hasSelectedWithoutRoom ? withoutRoom : nonPar3Bays;
  }

  const floorsMap: Record<string, Bay[]> = {};
  for (const bay of practiceBays) {
    const floorKey =
      normalizeFloorZoneToken(bay.floor) ||
      normalizeFloorZoneToken(bay.floor_no) ||
      (typeof bay.floor === 'string' && bay.floor.trim() ? bay.floor.trim() : '') ||
      (bay.floor_no !== undefined && bay.floor_no !== null && String(bay.floor_no).trim()
        ? String(bay.floor_no).trim()
        : '1F');
    if (!floorsMap[floorKey]) {
      floorsMap[floorKey] = [];
    }
    floorsMap[floorKey].push(bay);
  }

  const sortedFloorKeys = sortFloorsDescending(Object.keys(floorsMap));
  let overallMaxBays = 0;
  const selectedSummary: Array<{ bayNo: number; floorLabel: string }> = [];

  const floors: BayDotFloorRow[] = sortedFloorKeys.map((floorLabel) => {
    const sortedBays = sortBaysByNumber(floorsMap[floorLabel] || [], effectiveBayOrder);
    if (sortedBays.length > overallMaxBays) {
      overallMaxBays = sortedBays.length;
    }
    let hasSelectedBay = false;
    let availableCount = 0;
    for (const bay of sortedBays) {
      const bNo = Number(bay.bay_no);
      if (selectedSet.has(bNo)) {
        hasSelectedBay = true;
        selectedSummary.push({ bayNo: bNo, floorLabel });
      }
      if (isBayTrulyAvailableForKiosk(bay)) {
        availableCount += 1;
      }
    }
    return {
      floorLabel,
      bays: sortedBays,
      hasSelectedBay,
      availableCount,
    };
  });

  const sortedSelectedSummary = [...selectedSummary].sort((a, b) => a.bayNo - b.bayNo);

  return {
    floors,
    overallMaxBays: Math.max(1, overallMaxBays),
    selectedSet,
    selectedSummary: sortedSelectedSummary,
    isCompact: floors.length >= 4 || overallMaxBays >= 24,
  };
}

export const KioskBayDotMiniMap: React.FC<KioskBayDotMiniMapProps> = ({
  bays,
  selectedBayNo,
  selectedBayNos,
  lang = 'KO',
  bayNumberOrder,
  selectedZoneIds,
  maxWidth = '1008px',
}) => {
  const { settings } = useKioskSettings();
  const effectiveBayOrder = normalizeBayNumberOrder(bayNumberOrder ?? settings.bayNumberOrder);

  const model = buildBayDotMiniMapModel({
    bays,
    selectedBayNo,
    selectedBayNos,
    bayNumberOrder: effectiveBayOrder,
    selectedZoneIds,
  });

  if (model.floors.length === 0 || model.selectedSet.size === 0) {
    return null;
  }

  const { floors, overallMaxBays, selectedSet, selectedSummary, isCompact } = model;
  const isMultiSelected = selectedSet.size > 1;
  const dotSize = overallMaxBays > 26 ? 10 : overallMaxBays > 18 ? 12 : 14;
  const pinSize = isMultiSelected ? 34 : isCompact ? 38 : 44;
  const pinFontSize = isMultiSelected ? 15 : isCompact ? 18 : 21;
  const rowHeight = isCompact ? 32 : 38;

  const selectedLabelText =
    selectedSummary.length === 1
      ? `${selectedSummary[0].floorLabel} · ${String(selectedSummary[0].bayNo).padStart(2, '0')}번 타석`
      : selectedSummary.length > 1
        ? `${selectedSummary.map((s) => `${s.bayNo}번`).join(', ')} (${selectedSummary.length}석)`
        : selectedBayNo !== null
          ? `${String(selectedBayNo).padStart(2, '0')}번 타석`
          : '';

  return (
    <section
      data-testid="kiosk-bay-dot-minimap"
      aria-label={lang === 'KO' ? '실시간 타석 위치 현황판' : 'Live Bay Location Map'}
      style={{
        width: '100%',
        maxWidth,
        flexShrink: 0,
        background: 'linear-gradient(180deg, #0b241e 0%, #0d1824 100%)',
        borderRadius: '28px',
        border: '1.5px solid rgba(52, 211, 153, 0.3)',
        boxShadow:
          '0 22px 48px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.1)',
        padding: isCompact ? '14px 24px 12px 24px' : '16px 28px 14px 28px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: isCompact ? '8px' : '10px',
        pointerEvents: 'none',
        userSelect: 'none',
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Pretendard", "Malgun Gothic", sans-serif',
      }}
    >
      {/* 상단 슬림 헤더 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          paddingBottom: isCompact ? '6px' : '8px',
          borderBottom: '1px solid rgba(148, 163, 184, 0.16)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <span
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              background: '#10b981',
              boxShadow: '0 0 10px rgba(16, 185, 129, 0.85)',
              flexShrink: 0,
            }}
            className="animate-pulse-ring"
          />
          <span
            style={{
              fontSize: '17px',
              fontWeight: 900,
              color: 'var(--kiosk-canvas, #F5F3EC)',
              letterSpacing: '-0.4px',
              whiteSpace: 'nowrap',
            }}
          >
            {lang === 'KO' ? '실시간 타석 위치 현황판' : 'Live Bay Location Map'}
          </span>
          <span
            style={{
              fontSize: '13.5px',
              fontWeight: 700,
              color: '#94a3b8',
              whiteSpace: 'nowrap',
            }}
          >
            {lang === 'KO'
              ? '· 선택하신 타석의 층과 위치를 확인하세요'
              : '· Verify your selected bay position'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          {selectedLabelText && (
            <span
              data-testid="kiosk-bay-dot-minimap-selected-badge"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '4px 13px',
                borderRadius: '999px',
                background: 'rgba(0, 113, 227, 0.28)',
                border: '1px solid rgba(96, 165, 250, 0.55)',
                color: '#e0f2fe',
                fontSize: '14.5px',
                fontWeight: 900,
                letterSpacing: '-0.3px',
                fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap',
              }}
            >
              <span
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  background: '#38bdf8',
                  boxShadow: '0 0 8px rgba(56, 189, 248, 0.9)',
                }}
              />
              {selectedLabelText}
            </span>
          )}
          <span
            style={{
              padding: '3px 8px',
              borderRadius: '999px',
              border: '1px solid rgba(52, 211, 153, 0.4)',
              color: 'var(--kiosk-sage-border, #8FC4AA)',
              fontSize: '11px',
              fontWeight: 900,
              letterSpacing: '0.6px',
            }}
          >
            LIVE
          </span>
        </div>
      </div>

      {/* 층별 도트 트랙 본문 (물리 층 내림차순 3F -> 2F -> 1F) */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: isCompact ? '6px' : '8px',
          padding: '4px 0',
        }}
      >
        {floors.map((row) => (
          <div
            key={row.floorLabel}
            data-testid={`dot-minimap-floor-${row.floorLabel}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '14px',
              minHeight: `${rowHeight}px`,
              padding: '2px 10px',
              borderRadius: '14px',
              background: row.hasSelectedBay
                ? 'linear-gradient(90deg, rgba(0, 113, 227, 0.14) 0%, rgba(255, 255, 255, 0.04) 100%)'
                : 'rgba(255, 255, 255, 0.02)',
              border: row.hasSelectedBay
                ? '1px solid rgba(96, 165, 250, 0.28)'
                : '1px solid rgba(255, 255, 255, 0.04)',
              overflow: 'visible',
            }}
          >
            {/* 층 라벨 */}
            <div
              style={{
                width: '48px',
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '4px 0',
                borderRadius: '10px',
                background: row.hasSelectedBay
                  ? 'rgba(0, 113, 227, 0.34)'
                  : 'rgba(148, 163, 184, 0.12)',
                border: row.hasSelectedBay
                  ? '1px solid rgba(125, 211, 252, 0.5)'
                  : '1px solid rgba(148, 163, 184, 0.16)',
                color: row.hasSelectedBay ? '#ffffff' : '#94a3b8',
                fontSize: '14px',
                fontWeight: 900,
                letterSpacing: '0.2px',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {row.floorLabel}
            </div>

            {/* 균등 분할 도트 트랙 */}
            <div
              style={{
                flex: 1,
                display: 'grid',
                gridTemplateColumns: `repeat(${overallMaxBays}, minmax(0, 1fr))`,
                alignItems: 'center',
                minHeight: `${rowHeight - 4}px`,
                overflow: 'visible',
              }}
            >
              {Array.from({ length: overallMaxBays }).map((_, idx) => {
                const bay = row.bays[idx];
                if (!bay) {
                  return <div key={`empty-${row.floorLabel}-${idx}`} />;
                }

                const status = resolveBayDotStatus(bay, selectedSet);
                const bayNo = Number(bay.bay_no);

                if (status === 'SELECTED') {
                  const isLongBayNo = String(bay.bay_no).length >= 3;
                  const resolvedPinFontSize = isLongBayNo ? Math.max(12, pinFontSize - 4) : pinFontSize;
                  return (
                    <div
                      key={`${row.floorLabel}-${bay.bay_no}-${idx}`}
                      style={{
                        position: 'relative',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        height: `${rowHeight - 4}px`,
                        overflow: 'visible',
                        zIndex: 20,
                      }}
                    >
                      {/* 확장 파동 링 */}
                      <span
                        aria-hidden="true"
                        className="kiosk-dotmap-pin-pulse"
                        style={{
                          position: 'absolute',
                          width: `${pinSize}px`,
                          height: `${pinSize}px`,
                          borderRadius: '50%',
                          border: '2px solid rgba(56, 189, 248, 0.85)',
                          boxSizing: 'border-box',
                        }}
                      />
                      {/* 대형 선택 타석 번호 핀 */}
                      <span
                        data-testid={`dot-minimap-selected-pin-${bayNo}`}
                        style={{
                          position: 'relative',
                          width: `${pinSize}px`,
                          height: `${pinSize}px`,
                          borderRadius: '50%',
                          background: 'linear-gradient(145deg, var(--kiosk-primary, #143B2E) 0%, var(--kiosk-primary, #143B2E) 100%)',
                          border: '2.5px solid #ffffff',
                          color: '#ffffff',
                          fontSize: `${resolvedPinFontSize}px`,
                          fontWeight: 950,
                          lineHeight: 1,
                          letterSpacing: '-0.6px',
                          fontVariantNumeric: 'tabular-nums',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          boxShadow:
                            '0 0 0 3px rgba(0, 113, 227, 0.35), 0 8px 20px rgba(0, 113, 227, 0.65)',
                        }}
                      >
                        {bay.bay_no}
                        {bay.type === 'LEFT' && (
                          <span
                            style={{
                              position: 'absolute',
                              top: '-5px',
                              right: '-6px',
                              fontSize: '10px',
                              fontWeight: 900,
                              background: 'var(--kiosk-ink, #0F241D)',
                              color: '#7dd3fc',
                              border: '1px solid #ffffff',
                              borderRadius: '6px',
                              padding: '1px 4px',
                              lineHeight: 1.1,
                            }}
                          >
                            L
                          </span>
                        )}
                      </span>
                    </div>
                  );
                }

                let dotBg = 'rgba(148, 163, 184, 0.34)';
                let dotBorder = '1px solid rgba(148, 163, 184, 0.2)';
                let dotShadow = 'none';

                if (status === 'AVAILABLE') {
                  dotBg = '#10b981';
                  dotBorder = '1px solid rgba(110, 231, 183, 0.45)';
                  dotShadow = '0 0 8px rgba(16, 185, 129, 0.48)';
                } else if (status === 'PRE_OCCUPIED') {
                  dotBg = '#f59e0b';
                  dotBorder = '1px solid rgba(253, 230, 138, 0.45)';
                  dotShadow = '0 0 7px rgba(245, 158, 11, 0.42)';
                } else if (status === 'PAUSED') {
                  dotBg = '#f97316';
                  dotBorder = '1px solid rgba(253, 186, 116, 0.4)';
                } else if (status === 'MAINTENANCE') {
                  dotBg = '#ef4444';
                  dotBorder = '1px solid rgba(252, 165, 165, 0.45)';
                }

                return (
                  <div
                    key={`${row.floorLabel}-${bay.bay_no}-${idx}`}
                    data-testid={`dot-minimap-dot-${bayNo}`}
                    data-dot-status={status}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: `${rowHeight - 4}px`,
                    }}
                  >
                    <span
                      style={{
                        width: `${dotSize}px`,
                        height: `${dotSize}px`,
                        borderRadius: '50%',
                        background: dotBg,
                        border: dotBorder,
                        boxShadow: dotShadow,
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* 하단 1줄 슬림 범례 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '22px',
          paddingTop: isCompact ? '4px' : '6px',
          borderTop: '1px solid rgba(148, 163, 184, 0.14)',
          fontSize: '12.5px',
          fontWeight: 800,
          color: 'var(--kiosk-border-strong, #CCC6B6)',
          flexWrap: 'wrap',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              background: '#10b981',
              boxShadow: '0 0 6px rgba(16, 185, 129, 0.55)',
            }}
          />
          {lang === 'KO' ? '빈 타석' : 'Available'}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              background: 'rgba(148, 163, 184, 0.45)',
              border: '1px solid rgba(148, 163, 184, 0.35)',
            }}
          />
          {lang === 'KO' ? '사용 중' : 'In Use'}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              background: '#ef4444',
            }}
          />
          {lang === 'KO' ? '점검 중' : 'Maintenance'}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#e0f2fe' }}>
          <span
            style={{
              width: '14px',
              height: '14px',
              borderRadius: '50%',
              background: 'var(--kiosk-primary, #143B2E)',
              border: '2px solid #ffffff',
              boxShadow: '0 0 8px rgba(0, 113, 227, 0.7)',
              boxSizing: 'border-box',
            }}
          />
          {lang === 'KO' ? '내가 선택한 타석' : 'Selected Bay'}
        </span>
      </div>
    </section>
  );
};
