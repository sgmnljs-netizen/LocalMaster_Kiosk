import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const KIOSK_ROOT = path.resolve(__dirname, '../..');
const SRC_ROOT = path.join(KIOSK_ROOT, 'src');

function collectFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe('Windows 10/11 (1x 96DPI · 81.6 PPI) UI 초선명도 · Zero-CDN · 터치 방어 회귀 가드', () => {
  it('WS-01: Static Pretendard 6종 woff2 번들링 및 main.tsx 최우선 임포트', () => {
    const fontCss = fs.readFileSync(
      path.join(SRC_ROOT, 'styles/pretendard_static.css'),
      'utf-8'
    );
    const weights = [
      { weight: '400', file: 'Pretendard-Regular.woff2' },
      { weight: '500', file: 'Pretendard-Medium.woff2' },
      { weight: '600', file: 'Pretendard-SemiBold.woff2' },
      { weight: '700', file: 'Pretendard-Bold.woff2' },
      { weight: '800', file: 'Pretendard-ExtraBold.woff2' },
      { weight: '900', file: 'Pretendard-Black.woff2' },
    ];
    for (const { weight, file } of weights) {
      expect(fontCss).toContain(`font-weight: ${weight};`);
      expect(fontCss).toContain(`node_modules/pretendard/dist/web/static/woff2/${file}`);
    }

    const mainTsx = fs.readFileSync(path.join(SRC_ROOT, 'main.tsx'), 'utf-8');
    const staticIdx = mainTsx.indexOf("import './styles/pretendard_static.css'");
    const tokensIdx = mainTsx.indexOf("import './styles/kiosk_v2_tokens.css'");
    expect(staticIdx).toBeGreaterThan(-1);
    expect(tokensIdx).toBeGreaterThan(staticIdx);
  });

  it('WS-02: Variable 폰트·/fonts/404 경로 및 index.html 외부 CDN 완전 제거', () => {
    expect(
      fs.existsSync(path.join(KIOSK_ROOT, 'public/fonts/PretendardVariable.woff2'))
    ).toBe(false);

    const indexHtml = fs.readFileSync(path.join(KIOSK_ROOT, 'index.html'), 'utf-8');
    expect(indexHtml).not.toContain('fonts.googleapis.com');
    expect(indexHtml).not.toContain('fonts.gstatic.com');
    expect(indexHtml).not.toContain('cdn.jsdelivr.net');
    expect(indexHtml).not.toContain('Outfit');

    const sourceFiles = [
      path.join(KIOSK_ROOT, 'index.html'),
      ...collectFiles(SRC_ROOT, ['.css', '.ts', '.tsx']).filter(
        (f) => !f.includes(`${path.sep}__tests__${path.sep}`)
      ),
    ];
    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, 'utf-8');
      expect(content, `${file} must not reference Pretendard Variable`).not.toContain('Pretendard Variable');
      expect(content, `${file} must not reference /fonts/PretendardVariable`).not.toContain('/fonts/PretendardVariable');
    }
  });

  it('WS-03: 1x 타이포 선명도(text-rendering: auto) 및 전역 터치 가드 적용', () => {
    const css = fs.readFileSync(
      path.join(SRC_ROOT, 'styles/kiosk_design_system.css'),
      'utf-8'
    );
    expect(css).toContain('text-rendering: auto;');
    expect(css).toContain('touch-action: manipulation;');
    expect(css).toContain('-webkit-tap-highlight-color: transparent;');
    expect(css).not.toContain('text-rendering: optimizeLegibility');
    expect(css).not.toContain('font-size-adjust: from-font');
    expect(css).toContain('height: 608px;');
    expect(css).toContain('height: 1312px;');
    expect(css).not.toContain('607.5px');
    expect(css).not.toContain('1312.5px');
  });

  it('WS-04: 스타일·컴포넌트·KioskApp 전수 소수점 fontSize/border/height/width 0건', () => {
    const targetFiles = [
      ...collectFiles(path.join(SRC_ROOT, 'styles'), ['.css']),
      ...collectFiles(path.join(SRC_ROOT, 'components'), ['.tsx']).filter(
        (f) => !f.includes(`${path.sep}__tests__${path.sep}`)
      ),
      path.join(SRC_ROOT, 'KioskApp.tsx'),
    ];
    const violations: string[] = [];
    for (const file of targetFiles) {
      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/(?:fontSize|font-size)\s*:\s*(?:[^,;}\n])*?\d+\.\d+px/.test(line)) {
          violations.push(`${path.relative(KIOSK_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
        if (/\d+\.\d+px\s+(?:solid|dashed|dotted)/.test(line)) {
          violations.push(`${path.relative(KIOSK_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
        if (/\b(?:height|width)\s*:\s*[^,;}\n]*\d+\.\d+px/.test(line)) {
          violations.push(`${path.relative(KIOSK_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
        if (/inset\s+0\s+-?\d+\.\d+px\s+0/.test(line)) {
          violations.push(`${path.relative(KIOSK_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('WS-05: 불투명 텍스트 패널 backdrop-filter 제거 및 전 소스 blur(7px+) 0건', () => {
    const designCss = fs.readFileSync(
      path.join(SRC_ROOT, 'styles/kiosk_design_system.css'),
      'utf-8'
    );
    expect(designCss).not.toContain('backdrop-filter');

    for (const rel of [
      'components/VirtualKeyboard.tsx',
      'components/LockerExtend.tsx',
      'components/KioskLiveClock.tsx',
    ]) {
      const src = fs.readFileSync(path.join(SRC_ROOT, rel), 'utf-8');
      expect(src, `${rel} must not use backdropFilter`).not.toContain('backdropFilter');
      expect(src, `${rel} must not use backdrop-filter`).not.toContain('backdrop-filter');
    }

    const scanFiles = [
      ...collectFiles(path.join(SRC_ROOT, 'styles'), ['.css']),
      ...collectFiles(path.join(SRC_ROOT, 'components'), ['.tsx']).filter(
        (f) => !f.includes(`${path.sep}__tests__${path.sep}`)
      ),
      path.join(SRC_ROOT, 'KioskApp.tsx'),
    ];
    const heavyBlurs: string[] = [];
    for (const file of scanFiles) {
      const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/blur\(([7-9]|[1-9]\d+)px\)/.test(line)) {
          heavyBlurs.push(`${path.relative(KIOSK_ROOT, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(heavyBlurs).toEqual([]);
  });

  it('WS-06: TeeboxTileCard·TopTeeboxDashboard·LockerExtend·MiniTeeboxMonitor·Par3Allocation·TeeboxMap 상시/호버/선택 scale() 블러 제거', () => {
    const tileSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components/TeeboxTileCard.tsx'),
      'utf-8'
    );
    expect(tileSrc).not.toContain('scale(1.04)');
    expect(tileSrc).not.toContain('scale(1.02)');
    expect(tileSrc).toContain("transform: (isJustAllocated || isSelected || isLocking) ? 'translateY(-3px)' : 'none'");

    const topDashSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components/TopTeeboxDashboard.tsx'),
      'utf-8'
    );
    expect(topDashSrc).not.toContain('scale(1.10)');
    expect(topDashSrc).not.toContain('scale(1.06)');
    expect(topDashSrc).not.toContain('scale(1.13)');
    expect(topDashSrc).not.toContain('5.5px');
    expect(topDashSrc).not.toContain('7.5px');

    const lockerExtendSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components/LockerExtend.tsx'),
      'utf-8'
    );
    expect(lockerExtendSrc).not.toContain('scale(1.02)');

    const miniMonitorSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components/MiniTeeboxMonitor.tsx'),
      'utf-8'
    );
    expect(miniMonitorSrc).not.toContain('scale(0.95)');

    const par3Src = fs.readFileSync(
      path.join(SRC_ROOT, 'components/Par3Allocation.tsx'),
      'utf-8'
    );
    expect(par3Src).not.toContain("isSelected ? 'scale(0.98)'");

    const teeboxMapSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components/TeeboxMap.tsx'),
      'utf-8'
    );
    expect(teeboxMapSrc).not.toContain('scale(1.02)');
  });

  it('WS-07: 자체 가상 키보드 연동 11개 input 전체에 inputMode="none" 적용', () => {
    const expectations: Array<{ file: string; markers: string[] }> = [
      { file: 'components/MemberRegister.tsx', markers: ['data-testid="member-name-input"'] },
      { file: 'components/PaymentTerminal.tsx', markers: ['data-testid="coupon-code-input"'] },
      { file: 'components/CompanionSetupModal.tsx', markers: ['readOnly'] },
      {
        file: 'components/KioskSettingsModal.tsx',
        markers: [
          'data-testid="settings-input-terminalId"',
          'data-testid="settings-input-vcatPort"',
          'data-testid="settings-input-parkingUrl"',
          'data-testid="settings-input-parkingLabel"',
          'data-testid="settings-input-apiUrl"',
          'data-testid="settings-input-storeCode"',
          'data-testid="settings-input-deviceKey"',
          'data-testid="settings-input-adminPin"',
        ],
      },
    ];

    for (const { file, markers } of expectations) {
      const content = fs.readFileSync(path.join(SRC_ROOT, file), 'utf-8');
      for (const marker of markers) {
        const idx = content.indexOf(marker);
        expect(idx, `${file} missing marker ${marker}`).toBeGreaterThan(-1);
        const start = content.lastIndexOf('<input', idx);
        const end = content.indexOf('>', idx);
        expect(start, `${file} missing <input before ${marker}`).toBeGreaterThan(-1);
        const tag = content.slice(start, end + 1);
        expect(tag, `${file} (${marker}) must include inputMode="none"`).toContain('inputMode="none"');
      }
    }
  });
});
