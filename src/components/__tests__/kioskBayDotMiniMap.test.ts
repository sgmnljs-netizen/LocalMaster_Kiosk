import { describe, expect, it } from 'vitest';
import type { Bay } from '../../services/api';
import {
  buildBayDotMiniMapModel,
  resolveBayDotStatus,
} from '../KioskBayDotMiniMap';

function makeBay(overrides: Partial<Bay> & { bay_no: number }): Bay {
  return {
    bay_no: overrides.bay_no,
    floor: overrides.floor ?? '1F',
    status: overrides.status ?? 'AVAILABLE',
    type: overrides.type ?? 'RIGHT',
    ...overrides,
  } as Bay;
}

describe('KioskBayDotMiniMap 순수 모델 및 상태 판정', () => {
  it('resolveBayDotStatus: 내가 선택한 타석은 PRE_OCCUPIED(자기 선점) 상태여도 최우선 SELECTED로 판정한다', () => {
    const selectedSet = new Set<number>([12]);
    const myPreOccupiedBay = makeBay({ bay_no: 12, status: 'PRE_OCCUPIED' });
    const otherPreOccupiedBay = makeBay({ bay_no: 13, status: 'PRE_OCCUPIED' });
    const availableBay = makeBay({ bay_no: 14, status: 'AVAILABLE' });
    const occupiedBay = makeBay({ bay_no: 15, status: 'OCCUPIED' });
    const pausedBay = makeBay({ bay_no: 16, status: 'OCCUPIED', is_paused: true });
    const ballEmptyBay = makeBay({ bay_no: 17, status: 'AVAILABLE', ball_box_detected: false });

    expect(resolveBayDotStatus(myPreOccupiedBay, selectedSet)).toBe('SELECTED');
    expect(resolveBayDotStatus(otherPreOccupiedBay, selectedSet)).toBe('PRE_OCCUPIED');
    expect(resolveBayDotStatus(availableBay, selectedSet)).toBe('AVAILABLE');
    expect(resolveBayDotStatus(occupiedBay, selectedSet)).toBe('OCCUPIED');
    expect(resolveBayDotStatus(pausedBay, selectedSet)).toBe('PAUSED');
    expect(resolveBayDotStatus(ballEmptyBay, selectedSet)).toBe('MAINTENANCE');
  });

  it('buildBayDotMiniMapModel: 물리 층 내림차순(3F->2F->1F), PAR3 제외, 좌우 bayNumberOrder 및 overallMaxBays를 정합 산출한다', () => {
    const bays: Bay[] = [
      makeBay({ bay_no: 1, floor: '1F', status: 'AVAILABLE' }),
      makeBay({ bay_no: 2, floor: '1F', status: 'OCCUPIED' }),
      makeBay({ bay_no: 3, floor: '1F', status: 'AVAILABLE' }),
      makeBay({ bay_no: 21, floor: '2F', status: 'PRE_OCCUPIED' }),
      makeBay({ bay_no: 22, floor: '2F', status: 'AVAILABLE' }),
      makeBay({ bay_no: 31, floor: '3F', status: 'AVAILABLE' }),
      makeBay({ bay_no: 91, floor: '1F', zone_code: 'PAR3', status: 'AVAILABLE' }),
    ];

    const ascModel = buildBayDotMiniMapModel({
      bays,
      selectedBayNo: 21,
      bayNumberOrder: 'ASC',
    });

    expect(ascModel.floors.map((f) => f.floorLabel)).toEqual(['3F', '2F', '1F']);
    expect(ascModel.overallMaxBays).toBe(3);
    expect(ascModel.floors[2].bays.map((b) => b.bay_no)).toEqual([1, 2, 3]);
    expect(ascModel.floors[1].hasSelectedBay).toBe(true);
    expect(ascModel.floors[0].hasSelectedBay).toBe(false);
    expect(ascModel.selectedSummary).toEqual([{ bayNo: 21, floorLabel: '2F' }]);
    expect(ascModel.isCompact).toBe(false);

    const descModel = buildBayDotMiniMapModel({
      bays,
      selectedBayNo: 21,
      bayNumberOrder: 'DESC',
    });
    expect(descModel.floors[2].bays.map((b) => b.bay_no)).toEqual([3, 2, 1]);
    expect(descModel.floors[1].bays.map((b) => b.bay_no)).toEqual([22, 21]);
  });

  it('buildBayDotMiniMapModel: 4층 이상 초대형 매장에서 isCompact=true를 활성화하고, 구역 필터(category_id/zone_code) 및 누락 시 전체 안전 폴백을 적용한다', () => {
    const bays: Bay[] = [
      makeBay({ bay_no: 1, floor: '1F', category_id: 10, zone_code: 'BAY' }),
      makeBay({ bay_no: 11, floor: '2F', category_id: 10, zone_code: 'BAY' }),
      makeBay({ bay_no: 21, floor: '3F', category_id: 20, zone_code: 'VIP' }),
      makeBay({ bay_no: 31, floor: '4F', category_id: 20, zone_code: 'VIP' }),
    ];

    const filteredModel = buildBayDotMiniMapModel({
      bays,
      selectedBayNo: 11,
      selectedZoneIds: [10],
    });
    expect(filteredModel.floors.map((f) => f.floorLabel)).toEqual(['2F', '1F']);
    expect(filteredModel.isCompact).toBe(false);

    const byZoneCodeModel = buildBayDotMiniMapModel({
      bays,
      selectedBayNo: 31,
      selectedZoneIds: ['VIP'],
    });
    expect(byZoneCodeModel.floors.map((f) => f.floorLabel)).toEqual(['4F', '3F']);

    // 선택 타석(31번)이 필터(category 10)에 없으면 전체 연습타석으로 안전 폴백하여 4층 모두 표출
    const fallbackModel = buildBayDotMiniMapModel({
      bays,
      selectedBayNo: 31,
      selectedZoneIds: [10],
    });
    expect(fallbackModel.floors.map((f) => f.floorLabel)).toEqual(['4F', '3F', '2F', '1F']);
    expect(fallbackModel.isCompact).toBe(true);
    expect(fallbackModel.selectedSummary).toEqual([{ bayNo: 31, floorLabel: '4F' }]);
  });

  it('buildBayDotMiniMapModel: 빈 문자열 floor("")에서도 floor_no를 정상 추출하고, 빈 selectedBayNos/비배열 bays 유입을 안전 방어한다', () => {
    const bays: Bay[] = [
      makeBay({ bay_no: 101, floor: '', floor_no: 2, status: 'AVAILABLE' }),
      makeBay({ bay_no: 1, floor: '1F', status: 'AVAILABLE' }),
    ];
    const model = buildBayDotMiniMapModel({
      bays,
      selectedBayNo: null,
      selectedBayNos: ['' as unknown as number, 0, 101],
    });
    expect(model.floors.map((f) => f.floorLabel)).toEqual(['2F', '1F']);
    expect(model.selectedSummary).toEqual([{ bayNo: 101, floorLabel: '2F' }]);

    const emptyModel = buildBayDotMiniMapModel({
      bays: null as unknown as Bay[],
      selectedBayNo: null,
    });
    expect(emptyModel.floors).toEqual([]);
    expect(emptyModel.overallMaxBays).toBe(1);
  });
});
