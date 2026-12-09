import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { saveKioskSettings } from '../../stores/kioskSettings';
import { TopTeeboxDashboard } from '../TopTeeboxDashboard';
import { resolvePracticeTopDashboardMode } from '../PracticeSelect';
import type { Bay } from '../../services/api';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => storageMap.set(k, String(v)),
  removeItem: (k: string) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};
(globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;

describe('PracticeSelect 상단 타석 현황판 표시 정책 검증', () => {
  beforeEach(() => {
    storageMap.clear();
  });

  it('PTD-01: 현황판 숨김(HIDDEN) 옵션은 메인 화면(MAIN_DASHBOARD)에만 적용되고 타석 배정(PracticeSelect)에서는 항상 표시된다', () => {
    // 1) 설정값이 HIDDEN이어도 PracticeSelect용 모드는 절대 HIDDEN이 되지 않음
    expect(resolvePracticeTopDashboardMode('HIDDEN', 3, 20)).toBe('AUTO');
    expect(resolvePracticeTopDashboardMode('HIDDEN', 4, 15)).toBe('COMPACT_1ROW');
    expect(resolvePracticeTopDashboardMode('HIDDEN', 2, 24)).toBe('COMPACT_1ROW');
    expect(resolvePracticeTopDashboardMode('COMPACT_1ROW', 2, 10)).toBe('COMPACT_1ROW');
    expect(resolvePracticeTopDashboardMode('AUTO', 3, 20)).toBe('AUTO');

    // 2) localStorage에 topDashboardMode='HIDDEN' 저장 시:
    //    - 메인 화면(modeOverride 없음) -> 숨김('')
    //    - 타석 배정(modeOverride=resolvePracticeTopDashboardMode(...)) -> 정상 렌더링
    const testBays: Bay[] = [
      { bay_no: 1, floor: '1F', status: 'AVAILABLE' },
      { bay_no: 2, floor: '2F', status: 'OCCUPIED' },
    ];
    const globalObj = globalThis as unknown as {
      window?: {
        localStorage: typeof mockLocalStorage;
        location: { hostname: string; pathname: string };
        addEventListener: () => void;
        removeEventListener: () => void;
        dispatchEvent: () => boolean;
      };
    };
    const prevWindow = globalObj.window;
    globalObj.window = {
      localStorage: mockLocalStorage,
      location: { hostname: 'localhost', pathname: '/' },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };
    try {
      saveKioskSettings({ topDashboardMode: 'HIDDEN' }, { syncRemote: false });
      const mainHtml = renderToStaticMarkup(
        React.createElement(TopTeeboxDashboard, {
          bays: testBays,
          onBayClick: () => {},
          lang: 'KO',
        }),
      );
      expect(mainHtml).toBe('');

      const practiceMode = resolvePracticeTopDashboardMode('HIDDEN', 3, 20);
      const practiceHtml = renderToStaticMarkup(
        React.createElement(TopTeeboxDashboard, {
          bays: testBays,
          onBayClick: () => {},
          lang: 'KO',
          modeOverride: practiceMode,
          compact: true,
        }),
      );
      expect(practiceHtml).toContain('실시간 타석 종합 현황판');
    } finally {
      saveKioskSettings({ topDashboardMode: 'AUTO' }, { syncRemote: false });
      if (prevWindow === undefined) {
        delete globalObj.window;
      } else {
        globalObj.window = prevWindow;
      }
    }
  });
});
