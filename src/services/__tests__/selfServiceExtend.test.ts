import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'fs';
import path from 'path';
import { insertSelfServiceExtendIntoSubMenus } from '../../components/MainPage/KioskMainDashboard';
import { SelfServiceExtendFlow } from '../../components/SelfServiceExtendFlow';
import { isQrDisallowedForPurpose } from '../../stores/kioskSettings';
import type { KioskMenuConfig } from '../api';

const BASE_MENUS: KioskMenuConfig[] = [
  { menu_id: 'PURCHASE_PRODUCT', menu_name: '회원권 구매', description: '', zone_ids: [], is_active: true, sort_order: 3, icon_type: 'SHOP' },
  { menu_id: 'MOVE_BAY', menu_name: '타석이동', description: '', zone_ids: [], is_active: true, sort_order: 5, icon_type: 'REPEAT' },
];

describe('Kiosk 셀프 서비스 시간 연장 메뉴 & QR 가드 & 재인증 버튼(T-B11)', () => {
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

  it('[T-B11] SelfServiceExtendFlow는 onReauthenticate 전달 시 [다른 회원으로 변경] 버튼을 노출한다', () => {
    const htmlWithBtn = renderToStaticMarkup(
      React.createElement(SelfServiceExtendFlow, {
        memberNo: 'M001',
        memberName: '이정섭',
        lang: 'KO',
        onDone: vi.fn(),
        onReauthenticate: vi.fn(),
      })
    );
    expect(htmlWithBtn).toContain('data-testid="self-service-reauthenticate-btn"');
    expect(htmlWithBtn).toContain('다른 회원으로 변경');

    const htmlEn = renderToStaticMarkup(
      React.createElement(SelfServiceExtendFlow, {
        memberNo: 'M001',
        memberName: '이정섭',
        lang: 'EN',
        onDone: vi.fn(),
        onReauthenticate: vi.fn(),
      })
    );
    expect(htmlEn).toContain('Switch Member');

    const htmlWithoutBtn = renderToStaticMarkup(
      React.createElement(SelfServiceExtendFlow, {
        memberNo: 'M001',
        memberName: '이정섭',
        lang: 'KO',
        onDone: vi.fn(),
      })
    );
    expect(htmlWithoutBtn).not.toContain('self-service-reauthenticate-btn');
  });

  it('[T-B11] KioskApp.tsx가 SelfServiceExtendFlow에 onReauthenticate 콜백을 연결한다', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    const idx = appSrc.indexOf('<SelfServiceExtendFlow');
    expect(idx).toBeGreaterThan(-1);
    const block = appSrc.slice(idx, idx + 450);
    expect(block).toContain('onReauthenticate=');
    expect(block).toContain('handleReauthenticate');
  });
});
