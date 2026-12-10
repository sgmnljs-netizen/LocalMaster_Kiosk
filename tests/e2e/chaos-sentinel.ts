import { expect, type Page, type Request, type Response } from '@playwright/test';

export interface AllowedHttpRule {
  urlPattern: RegExp;
  statuses: number[];
}

export interface KioskSentinelOptions {
  allowedConsolePatterns?: RegExp[];
  allowedHttpRules?: AllowedHttpRule[];
}

export interface MutationHit {
  url: string;
  method: string;
  timestampMs: number;
}

export interface KioskLayoutViolation {
  kind: 'HORIZONTAL_OVERFLOW' | 'CLIPPED_BUTTON' | 'OCCLUDED_BUTTON' | 'ERROR_BOUNDARY';
  detail: string;
}

const DEFAULT_IGNORED_CONSOLE_PATTERNS: RegExp[] = [
  /favicon/i,
  // Local hardware bridge / VCAT / face-reader probes may be offline in headless QA
  /127\.0\.0\.1:(?:18080|8090|8091|9099|9188|27015|1515|10000|5001|8890)/i,
  /localhost:(?:18080|8090|8091|9099|9188|27015|1515|10000|5001|8890)/i,
  /ERR_CONNECTION_REFUSED.*(?:18080|8090|8091|9099|9188|27015|1515|10000|5001|8890)/i,
];

const DEFAULT_IGNORED_HTTP_URLS: RegExp[] = [
  /\/favicon\.ico$/i,
  /127\.0\.0\.1:(?:18080|8090|8091|9099|9188|27015|1515|10000|5001|8890)/i,
  /localhost:(?:18080|8090|8091|9099|9188|27015|1515|10000|5001|8890)/i,
];

export class KioskRuntimeSentinel {
  public readonly pageErrors: string[] = [];
  public readonly consoleErrors: string[] = [];
  public readonly unexpectedHttpErrors: string[] = [];
  private readonly mutationHits: MutationHit[] = [];
  private readonly allowedConsolePatterns: RegExp[];
  private readonly allowedHttpRules: AllowedHttpRule[];

  private readonly onPageError: (err: Error) => void;
  private readonly onConsole: (msg: {
    type: () => string;
    text: () => string;
    location?: () => { url?: string };
  }) => void;
  private readonly onResponse: (res: Response) => void;
  private readonly onRequest: (req: Request) => void;

  constructor(private readonly page: Page, options: KioskSentinelOptions = {}) {
    this.allowedConsolePatterns = [
      ...DEFAULT_IGNORED_CONSOLE_PATTERNS,
      ...(options.allowedConsolePatterns ?? []),
    ];
    this.allowedHttpRules = [...(options.allowedHttpRules ?? [])];

    this.onPageError = (err: Error) => {
      this.pageErrors.push(`${err.name}: ${err.message}`);
    };

    this.onConsole = (msg) => {
      if (msg.type() !== 'error') return;
      const locUrl = msg.location?.()?.url || '';
      if (locUrl && DEFAULT_IGNORED_HTTP_URLS.some((re) => re.test(locUrl))) return;
      const text = msg.text();
      if (this.allowedConsolePatterns.some((re) => re.test(text))) return;
      this.consoleErrors.push(text);
    };

    this.onResponse = (res: Response) => {
      const status = res.status();
      if (status < 400) return;
      const url = res.url();
      if (DEFAULT_IGNORED_HTTP_URLS.some((re) => re.test(url))) return;
      const isAllowed = this.allowedHttpRules.some(
        (rule) => rule.urlPattern.test(url) && rule.statuses.includes(status),
      );
      if (isAllowed) return;
      this.unexpectedHttpErrors.push(`[HTTP ${status}] ${res.request().method()} ${url}`);
    };

    this.onRequest = (req: Request) => {
      const method = req.method().toUpperCase();
      if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
        this.mutationHits.push({
          url: req.url(),
          method,
          timestampMs: Date.now(),
        });
      }
    };

    this.page.on('pageerror', this.onPageError);
    this.page.on('console', this.onConsole);
    this.page.on('response', this.onResponse);
    this.page.on('request', this.onRequest);
  }

  public allowHttpError(urlPattern: RegExp, statuses: number[]): void {
    this.allowedHttpRules.push({ urlPattern, statuses });
  }

  public allowConsoleError(pattern: RegExp): void {
    this.allowedConsolePatterns.push(pattern);
  }

  public clearMutations(): void {
    this.mutationHits.length = 0;
  }

  public getMutationHits(urlPattern: RegExp, methods?: string[]): MutationHit[] {
    const allowedMethods = methods ? methods.map((m) => m.toUpperCase()) : null;
    return this.mutationHits.filter(
      (hit) =>
        urlPattern.test(hit.url) &&
        (allowedMethods === null || allowedMethods.includes(hit.method)),
    );
  }

  /**
   * Portrait 1080x1920 Kiosk Viewport Fit & Touch Target Integrity Check:
   * Catches bottom CTA clipping (e.g. menu overflow on 1080x1920) & transparent overlay occlusion.
   */
  public async assertKioskViewportFit(label: string): Promise<void> {
    const violations = await this.page.evaluate((): KioskLayoutViolation[] => {
      const found: KioskLayoutViolation[] = [];
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const bodyText = document.body?.innerText || '';
      if (
        document.querySelector('[data-testid="error-boundary"], .error-boundary') ||
        bodyText.includes('오류가 발생했습니다')
      ) {
        found.push({
          kind: 'ERROR_BOUNDARY',
          detail: 'Error boundary or crash banner rendered on kiosk screen',
        });
      }

      const scrollW = document.documentElement.scrollWidth;
      if (scrollW > vw + 4) {
        found.push({
          kind: 'HORIZONTAL_OVERFLOW',
          detail: `document.scrollWidth=${scrollW}px exceeds kiosk viewport width=${vw}px`,
        });
      }

      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).slice(0, 80);
      for (const btn of buttons) {
        const style = window.getComputedStyle(btn);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          parseFloat(style.opacity || '1') < 0.1
        ) {
          continue;
        }
        const rect = btn.getBoundingClientRect();
        if (rect.width < 16 || rect.height < 16) continue;

        // Skip buttons inside intentional scrollable grids/lists
        let inScrollable = false;
        let p = btn.parentElement;
        while (p && p !== document.body) {
          const ps = window.getComputedStyle(p);
          if (
            (ps.overflowY === 'auto' || ps.overflowY === 'scroll' || ps.overflowX === 'auto' || ps.overflowX === 'scroll') &&
            (p.scrollHeight > p.clientHeight + 4 || p.scrollWidth > p.clientWidth + 4)
          ) {
            inScrollable = true;
            break;
          }
          p = p.parentElement;
        }
        if (inScrollable) continue;

        const btnLabel = (btn.innerText || btn.getAttribute('aria-label') || btn.title || 'button')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 32);

        if (rect.right > vw + 4 || rect.bottom > vh + 4 || rect.left < -4 || rect.top < -4) {
          found.push({
            kind: 'CLIPPED_BUTTON',
            detail: `Button "${btnLabel}" rect(${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.right)},${Math.round(rect.bottom)}) clipped outside ${vw}x${vh}`,
          });
          continue;
        }

        if (!btn.disabled && style.pointerEvents !== 'none') {
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const topEl = document.elementFromPoint(cx, cy);
          if (topEl && !btn.contains(topEl) && !topEl.contains(btn)) {
            const topTag = `${topEl.tagName.toLowerCase()}${topEl.className ? '.' + String(topEl.className).split(' ').slice(0, 2).join('.') : ''}`;
            found.push({
              kind: 'OCCLUDED_BUTTON',
              detail: `Button "${btnLabel}" touch center occluded by <${topTag}>`,
            });
          }
        }
      }

      return found;
    });

    expect(
      violations,
      `[Kiosk Layout Sentinel] 1080x1920 geometry violations at "${label}":\n${violations.map((v) => `  - [${v.kind}] ${v.detail}`).join('\n')}`,
    ).toEqual([]);
  }

  public assertClean(label: string): void {
    const summary: string[] = [];
    if (this.pageErrors.length > 0) {
      summary.push(`PageErrors(${this.pageErrors.length}):\n  ${this.pageErrors.join('\n  ')}`);
    }
    if (this.consoleErrors.length > 0) {
      summary.push(`ConsoleErrors(${this.consoleErrors.length}):\n  ${this.consoleErrors.join('\n  ')}`);
    }
    if (this.unexpectedHttpErrors.length > 0) {
      summary.push(
        `UnexpectedHttpErrors(${this.unexpectedHttpErrors.length}):\n  ${this.unexpectedHttpErrors.join('\n  ')}`,
      );
    }
    expect(summary, `[Kiosk Runtime Sentinel] Runtime defects detected at "${label}":\n${summary.join('\n')}`).toEqual(
      [],
    );
  }

  public dispose(): void {
    this.page.off('pageerror', this.onPageError);
    this.page.off('console', this.onConsole);
    this.page.off('response', this.onResponse);
    this.page.off('request', this.onRequest);
  }
}

export function attachKioskSentinel(page: Page, options?: KioskSentinelOptions): KioskRuntimeSentinel {
  return new KioskRuntimeSentinel(page, options);
}
