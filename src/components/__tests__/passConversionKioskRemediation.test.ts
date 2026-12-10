import { describe, expect, it } from 'vitest';
import {
  filterValidAssignableAssets,
  isNonAssignableKioskAssetStatus,
} from '../AssetSelectModal';
import type { MemberAsset } from '../../services/api';

describe('Pass Conversion Vertical Remediation (Kiosk)', () => {
  it('[PC-19] blocks CONVERTED, REVOKED, REFUNDED, CANCELLED assets even when cached without is_assignable=false', () => {
    const baseAsset = (status: string, id: string): MemberAsset => ({
      member_item_id: id,
      item_name: `테스트 이용권 (${status})`,
      logic_type: 'PERIOD',
      remain_days: 60,
      start_date: '2026-11-01',
      status,
      // 오프라인 캐시 시나리오: is_assignable 미설정 또는 true
      is_assignable: true,
      allowed_categories: ['BAY'],
    });

    expect(isNonAssignableKioskAssetStatus({ status: 'CONVERTED' })).toBe(true);
    expect(isNonAssignableKioskAssetStatus({ status: 'HOLD' })).toBe(true);
    expect(isNonAssignableKioskAssetStatus({ status: 'REVOKED' })).toBe(true);
    expect(isNonAssignableKioskAssetStatus({ status_cd: 'REFUNDED' })).toBe(true);
    expect(isNonAssignableKioskAssetStatus({ status: 'ACTIVE' })).toBe(false);

    const filtered = filterValidAssignableAssets(
      {
        auth_channel: 'PHONE',
        assets: [
          baseAsset('ACTIVE', '1'),
          baseAsset('CONVERTED', '2'),
          baseAsset('REVOKED', '3'),
          baseAsset('REFUNDED', '4'),
          baseAsset('CANCELLED', '5'),
        ],
      },
      { zone_code: 'BAY', floor_no: 1 },
      { todayDigits: '20261210' }
    );

    expect(filtered.map((a) => a.member_item_id)).toEqual(['1']);
  });
});
