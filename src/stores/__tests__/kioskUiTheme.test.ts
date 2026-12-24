import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyKioskUiThemeToDom,
  DEFAULT_KIOSK_SETTINGS,
  getKioskSettings,
  normalizeKioskUiTheme,
  resolveEffectiveKioskUiTheme,
  saveKioskSettings,
} from '../kioskSettings';
import { DEFAULT_40_ZONES, generateDefault40Bays } from '../../services/api';

describe('Kiosk dual UI theme (CLASSIC <-> LUXURY_V2)', () => {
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

  const mockDocument = {
    documentElement: {
      dataset: {} as Record<string, string>,
    },
  };

  const setMockSearch = (search: string) => {
    vi.stubGlobal('window', {
      location: {
        protocol: 'http:',
        hostname: 'localhost',
        port: '5189',
        search,
      },
      localStorage: mockLocalStorage,
      dispatchEvent: vi.fn(),
    });
  };

  beforeEach(() => {
    storage.clear();
    mockDocument.documentElement.dataset = {};
    vi.stubGlobal('localStorage', mockLocalStorage);
    vi.stubGlobal('document', mockDocument);
    setMockSearch('');
  });

  it('defaults to CLASSIC and normalizes aliases safely', () => {
    expect(DEFAULT_KIOSK_SETTINGS.uiTheme).toBe('CLASSIC');
    expect(normalizeKioskUiTheme('LUXURY_V2')).toBe('LUXURY_V2');
    expect(normalizeKioskUiTheme(' luxury ')).toBe('LUXURY_V2');
    expect(normalizeKioskUiTheme('v2')).toBe('LUXURY_V2');
    expect(normalizeKioskUiTheme('FOREST')).toBe('LUXURY_V2');
    expect(normalizeKioskUiTheme('CLASSIC')).toBe('CLASSIC');
    expect(normalizeKioskUiTheme('white')).toBe('CLASSIC');
    expect(normalizeKioskUiTheme('v1')).toBe('CLASSIC');
    expect(normalizeKioskUiTheme('INVALID_VALUE', 'LUXURY_V2')).toBe('LUXURY_V2');
    expect(normalizeKioskUiTheme(null)).toBe('CLASSIC');
  });

  it('prefers URL ?theme= override over saved preference', () => {
    expect(resolveEffectiveKioskUiTheme('CLASSIC')).toBe('CLASSIC');
    setMockSearch('?demo=true&theme=luxury');
    expect(resolveEffectiveKioskUiTheme('CLASSIC')).toBe('LUXURY_V2');
    setMockSearch('?demo=true&theme=classic');
    expect(resolveEffectiveKioskUiTheme('LUXURY_V2')).toBe('CLASSIC');
    setMockSearch('?demo=true&theme=unknown');
    expect(resolveEffectiveKioskUiTheme('LUXURY_V2')).toBe('LUXURY_V2');
  });

  it('persists uiTheme in localStorage and applies dataset attribute to documentElement', () => {
    saveKioskSettings({ uiTheme: 'LUXURY_V2' }, { syncRemote: false });
    expect(getKioskSettings().uiTheme).toBe('LUXURY_V2');

    applyKioskUiThemeToDom('LUXURY_V2');
    expect(mockDocument.documentElement.dataset.kioskTheme).toBe('LUXURY_V2');

    saveKioskSettings({ uiTheme: 'CLASSIC' }, { syncRemote: false });
    expect(getKioskSettings().uiTheme).toBe('CLASSIC');

    applyKioskUiThemeToDom('CLASSIC');
    expect(mockDocument.documentElement.dataset.kioskTheme).toBe('CLASSIC');
  });

  it('exposes both theme blocks in kiosk_v2_tokens.css and theme tab controls in KioskSettingsModal', () => {
    const tokensCss = fs.readFileSync(
      path.resolve(__dirname, '../../styles/kiosk_v2_tokens.css'),
      'utf-8'
    );
    expect(tokensCss).toContain("html[data-kiosk-theme='LUXURY_V2']");
    expect(tokensCss).toContain("html[data-kiosk-theme='CLASSIC']");
    expect(tokensCss).toContain("html[data-bf-contrast='high']");
    expect(tokensCss.match(/--kiosk-bay-occupied-bg:/g)?.length).toBeGreaterThanOrEqual(3);
    expect(tokensCss.match(/--kiosk-bay-occupied-chip-bg:/g)?.length).toBeGreaterThanOrEqual(3);
    expect(tokensCss.match(/--kiosk-bay-selected-bg:/g)?.length).toBeGreaterThanOrEqual(3);
    expect(tokensCss.match(/--kiosk-bay-occupied-kpi-bg:/g)?.length).toBeGreaterThanOrEqual(3);
    expect(tokensCss).toContain('#004B3E');
    expect(tokensCss).toContain('.kiosk-occupied-kpi-box');

    const settingsModal = fs.readFileSync(
      path.resolve(__dirname, '../../components/KioskSettingsModal.tsx'),
      'utf-8'
    );
    expect(settingsModal).toContain("key: 'theme'");
    expect(settingsModal).toContain("label: '화면 테마'");
    expect(settingsModal).toContain('data-testid={`settings-theme-card-${opt.key}`}');
    expect(settingsModal).toContain("key: 'CLASSIC' as KioskUiTheme");
    expect(settingsModal).toContain("key: 'LUXURY_V2' as KioskUiTheme");
    expect(settingsModal).toContain("THEME_PREVIEW_SWATCH_LITERAL_START");
  });

  it('applies Classic 2.0 POS Royal Pine Family tokens without mutating LUXURY_V2', () => {
    const tokensCss = fs.readFileSync(
      path.resolve(__dirname, '../../styles/kiosk_v2_tokens.css'),
      'utf-8'
    );
    const classicStart = tokensCss.indexOf("html[data-kiosk-theme='CLASSIC']");
    const highContrastStart = tokensCss.indexOf("html[data-bf-contrast='high']");
    expect(classicStart).toBeGreaterThan(-1);
    expect(highContrastStart).toBeGreaterThan(classicStart);

    const luxuryBlock = tokensCss.slice(0, classicStart);
    const classicBlock = tokensCss.slice(classicStart, highContrastStart);

    expect(classicBlock).toContain('#F3F6F5');
    expect(classicBlock).toContain('#004B3E');
    expect(classicBlock).toContain('#C5A880');
    expect(classicBlock).toContain('#062821');

    expect(luxuryBlock).toContain('#F5F3EC');
    expect(luxuryBlock).toContain('#143B2E');
    expect(luxuryBlock).toContain('#EAE6DA');

    const dashboardSrc = fs.readFileSync(
      path.resolve(__dirname, '../../components/MainPage/KioskMainDashboard.tsx'),
      'utf-8'
    );
    const subMenuStart = dashboardSrc.indexOf('const getSubMenuTheme =');
    const subMenuEnd = dashboardSrc.indexOf('const hasParkingBanner =');
    expect(subMenuStart).toBeGreaterThan(-1);
    expect(subMenuEnd).toBeGreaterThan(subMenuStart);
    const subMenuBlock = dashboardSrc.slice(subMenuStart, subMenuEnd);

    expect(subMenuBlock).toContain('classicRoyalPineActionCta');
    expect(subMenuBlock).toContain('classicRoyalPineIcon');
    expect(subMenuBlock).not.toContain('#ffe4e6');
    expect(subMenuBlock).not.toContain('#dbeafe');
    expect(subMenuBlock).not.toContain('#fef3c7');
  });

  it('guards demo parent postMessage theme bridge by isDemoRuntime and same-origin', () => {
    const appSrc = fs.readFileSync(
      path.resolve(__dirname, '../../KioskApp.tsx'),
      'utf-8'
    );
    expect(appSrc).toContain('const [demoParentUiTheme, setDemoParentUiTheme] = useState<KioskUiTheme | null>(null);');
    expect(appSrc).toContain('previewUiTheme ?? demoParentUiTheme ?? resolveEffectiveKioskUiTheme(settings.uiTheme)');
    expect(appSrc).toContain("if (!isDemoRuntime || typeof window === 'undefined') return;");
    expect(appSrc).toContain('if (event.origin !== window.location.origin) return;');
    expect(appSrc).toContain("payload.type !== 'GOLFOS_DEMO_SET_THEME'");
    expect(appSrc).toContain("normalizeKioskUiTheme(payload.theme, 'CLASSIC')");
  });

  it('seeds clean 1F/2F 40-bay demo layout with no 3F zone', () => {
    const bays = generateDefault40Bays();
    expect(bays).toHaveLength(40);
    expect(bays.filter((b) => b.floor === '1F')).toHaveLength(20);
    expect(bays.filter((b) => b.floor === '2F')).toHaveLength(20);
    expect(bays.filter((b) => b.floor === '3F')).toHaveLength(0);
    expect(bays.filter((b) => b.type === 'LEFT').map((b) => b.bay_no)).toEqual([2, 10, 18, 22, 30, 38]);
    expect(DEFAULT_40_ZONES.some((z) => z.zone_code === 'BAY_3F')).toBe(false);
    expect(DEFAULT_40_ZONES.filter((z) => z.zone_code !== 'PAR3')).toHaveLength(2);
  });
});
