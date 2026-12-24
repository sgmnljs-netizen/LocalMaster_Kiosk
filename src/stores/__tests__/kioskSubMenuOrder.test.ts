import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyKioskSubMenuOrder,
  DEFAULT_KIOSK_SETTINGS,
  getKioskSettings,
  sanitizeKioskSubMenuOrder,
  saveKioskSettings,
} from '../kioskSettings';

describe('Kiosk custom sub-menu order (subMenuOrder)', () => {
  const storage = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', mockLocalStorage);
    vi.stubGlobal('window', {
      location: {
        protocol: 'http:',
        hostname: 'localhost',
        port: '5189',
        search: '',
      },
      localStorage: mockLocalStorage,
      dispatchEvent: vi.fn(),
    });
  });

  it('defaults to empty array and sanitizes aliases, fixed menus, duplicates, and max cap', () => {
    expect(DEFAULT_KIOSK_SETTINGS.subMenuOrder).toEqual([]);
    expect(
      sanitizeKioskSubMenuOrder([
        'allocate_daily',
        'checkin_reservation',
        'signup',
        'products',
        'MEMBERSHIP',
        'book_par3',
        'change_bay',
        'extend_locker',
        '   ',
        123,
      ])
    ).toEqual(['PURCHASE_PRODUCT', 'PAR3', 'MOVE_BAY', 'LOCKER']);

    const many = Array.from({ length: 25 }, (_, i) => `CUSTOM_${i}`);
    expect(sanitizeKioskSubMenuOrder(many)).toHaveLength(20);
  });

  it('preserves default order when empty, reorders matched items, and appends new menus', () => {
    const base = [
      { menu_id: 'PAR3' },
      { menu_id: 'PURCHASE_PRODUCT' },
      { menu_id: 'LOCKER' },
      { menu_id: 'MOVE_BAY' },
      { menu_id: 'SELF_SERVICE_EXTEND' },
    ];

    expect(applyKioskSubMenuOrder(base, [])).toEqual(base);
    expect(
      applyKioskSubMenuOrder(base, ['PURCHASE_PRODUCT', 'SELF_SERVICE_EXTEND', 'PAR3']).map(
        (m) => m.menu_id
      )
    ).toEqual(['PURCHASE_PRODUCT', 'SELF_SERVICE_EXTEND', 'PAR3', 'LOCKER', 'MOVE_BAY']);
  });

  it('persists subMenuOrder in localStorage via saveKioskSettings', () => {
    saveKioskSettings(
      { subMenuOrder: ['products', 'par3', 'allocate_daily', 'locker'] },
      { syncRemote: false }
    );
    expect(getKioskSettings().subMenuOrder).toEqual(['PURCHASE_PRODUCT', 'PAR3', 'LOCKER']);
  });

  it('wires non-wide CLASSIC PAR3 light badge and KioskSettingsModal reorder controls', () => {
    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, '../../components/MainPage/KioskMainDashboard.tsx'),
      'utf-8'
    );
    expect(dashboardSrc).toContain('applyKioskSubMenuOrder');
    expect(dashboardSrc).toContain('getSubMenuTheme(menu.menu_id, isWideCard)');
    expect(dashboardSrc).toContain('if (isClassicTheme && !isWideCard)');
    expect(dashboardSrc).toContain("badgeColor: '#004B3E'");

    const settingsModalSrc = fs.readFileSync(
      path.resolve(__dirname, '../../components/KioskSettingsModal.tsx'),
      'utf-8'
    );
    expect(settingsModalSrc).toContain('data-testid="settings-submenu-order-section"');
    expect(settingsModalSrc).toContain('data-testid="settings-submenu-order-reset-btn"');
    expect(settingsModalSrc).toContain('data-testid={`settings-submenu-move-up-${item.menu_id}`}');
    expect(settingsModalSrc).toContain('data-testid={`settings-submenu-move-down-${item.menu_id}`}');
    expect(settingsModalSrc).toContain('★ 상단 풀폭');
  });
});
