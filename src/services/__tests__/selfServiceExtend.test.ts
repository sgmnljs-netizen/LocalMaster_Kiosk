import { describe, expect, it } from 'vitest';
import { insertSelfServiceExtendIntoSubMenus } from '../../components/MainPage/KioskMainDashboard';
import { isQrDisallowedForPurpose } from '../../stores/kioskSettings';
import type { KioskMenuConfig } from '../api';

const BASE_MENUS: KioskMenuConfig[] = [
  { menu_id: 'PURCHASE_PRODUCT', menu_name: '회원권 구매', description: '', zone_ids: [], is_active: true, sort_order: 3, icon_type: 'SHOP' },
  { menu_id: 'MOVE_BAY', menu_name: '타석이동', description: '', zone_ids: [], is_active: true, sort_order: 5, icon_type: 'REPEAT' },
];

describe('Kiosk 셀프 서비스 시간 연장 메뉴 & QR 가드', () => {
  it('enabled=true일 때 MOVE_BAY 바로 뒤에 SELF_SERVICE_EXTEND 카드를 삽입한다', () => {
    const result = insertSelfServiceExtendIntoSubMenus(BASE_MENUS, true, 'KO');
    expect(result.map((m) => m.menu_id)).toEqual([
      'PURCHASE_PRODUCT',
      'MOVE_BAY',
      'SELF_SERVICE_EXTEND',
    ]);
    expect(result[2].menu_name).toBe('서비스 시간 연장');
  });

  it('enabled=false일 때 SELF_SERVICE_EXTEND 카드를 노출하지 않는다', () => {
    const result = insertSelfServiceExtendIntoSubMenus(BASE_MENUS, false, 'KO');
    expect(result.some((m) => m.menu_id === 'SELF_SERVICE_EXTEND')).toBe(false);
  });

  it('SELF_SERVICE_EXTEND 목적은 종이 쿠폰 QR 인증을 차단한다', () => {
    expect(isQrDisallowedForPurpose('SELF_SERVICE_EXTEND')).toBe(true);
  });
});
