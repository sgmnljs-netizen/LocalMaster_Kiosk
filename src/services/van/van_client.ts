/**
 * [무인 키오스크 다중 VAN 단말기 통신 클라이언트 (Facade)]
 * - Strategy / Adapter Pattern 적용: VanAdapterFactory를 통해 실제 Provider 어댑터로 위임
 */

import type {
  CardPaymentRequestParams,
  CardApprovalResult,
  CardCancelRequestParams,
  CardCancelResult,
  CashReceiptRequestParams,
  CashReceiptCancelParams,
  CashReceiptResult,
  TerminalHealthResult,
  VanConfig,
  VanPaymentState,
  IVanTerminalAdapter,
} from './van_types';
import { normalizeVanProvider } from './van_types';
import { VanAdapterFactory } from './adapters/VanAdapterFactory';
import { DEFAULT_VAN_CONFIG } from './adapters/BaseVanAdapter';
import { getKioskSettings, resolveDefaultVanPort } from '../../stores/kioskSettings';

export function sanitizeVcatPort(rawPort?: string | number | null, fallbackPort: number = DEFAULT_VAN_CONFIG.vcatPort): number {
  const safeFallback =
    Number.isInteger(fallbackPort) && fallbackPort >= 1 && fallbackPort <= 65535
      ? fallbackPort
      : DEFAULT_VAN_CONFIG.vcatPort;
  if (rawPort === null || rawPort === undefined) return safeFallback;
  if (typeof rawPort === 'number') {
    return Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : safeFallback;
  }
  const trimmed = String(rawPort).trim();
  if (!trimmed) return safeFallback;
  let candidateDigits = '';
  if (/^\d+$/.test(trimmed)) {
    candidateDigits = trimmed;
  } else {
    const hostPortMatch = trimmed.match(/^(?:https?:\/\/)?(?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])?:(\d+)\/?$/);
    if (hostPortMatch) {
      candidateDigits = hostPortMatch[1];
    }
  }
  if (!candidateDigits) return safeFallback;
  const parsed = Number.parseInt(candidateDigits, 10);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return safeFallback;
}

export class KioskVanClient implements IVanTerminalAdapter {
  private currentConfig: VanConfig;
  private settingsChangeListener: (() => void) | null = null;
  private activeRequestCount = 0;
  private activeRequestAdapter: IVanTerminalAdapter | null = null;
  private pendingSettingsSync = false;

  constructor(customConfig?: Partial<VanConfig>) {
    const settings = getKioskSettings();
    const providerDefaultPort = sanitizeVcatPort(
      resolveDefaultVanPort(customConfig?.provider ?? settings.providerType),
      DEFAULT_VAN_CONFIG.vcatPort
    );
    const mergedPort = customConfig?.vcatPort !== undefined
      ? sanitizeVcatPort(customConfig.vcatPort, providerDefaultPort)
      : sanitizeVcatPort(settings.vcatPort, providerDefaultPort);
    this.currentConfig = {
      ...DEFAULT_VAN_CONFIG,
      provider: normalizeVanProvider(settings.providerType),
      terminalId: settings.terminalId || DEFAULT_VAN_CONFIG.terminalId,
      ...customConfig,
      vcatPort: mergedPort,
    };

    if (typeof window !== 'undefined') {
      this.settingsChangeListener = () => {
        if (this.activeRequestCount > 0) {
          // Why(W3-Followup): 서브가맹점 VAN 결제·현금영수증 진행 중 백그라운드 설정 변경 이벤트가
          // 활성 어댑터 구성을 덮어써 cancelCurrentRequest가 오라우팅되지 않도록 요청 종료 직후로 지연한다.
          this.pendingSettingsSync = true;
          return;
        }
        this.syncFromKioskSettings();
      };
      window.addEventListener('kiosk-settings-changed', this.settingsChangeListener);
    }
  }

  private syncFromKioskSettings(): void {
    const updated = getKioskSettings();
    const updatedDefaultPort = sanitizeVcatPort(
      resolveDefaultVanPort(updated.providerType),
      DEFAULT_VAN_CONFIG.vcatPort
    );
    this.setConfig({
      provider: normalizeVanProvider(updated.providerType),
      vcatPort: sanitizeVcatPort(updated.vcatPort, updatedDefaultPort),
      terminalId: updated.terminalId || DEFAULT_VAN_CONFIG.terminalId,
    });
  }

  private async runTrackedRequest<T>(
    fn: (adapter: IVanTerminalAdapter) => Promise<T>
  ): Promise<T> {
    const adapter = this.currentAdapter;
    this.activeRequestCount += 1;
    this.activeRequestAdapter = adapter;
    try {
      return await fn(adapter);
    } finally {
      this.activeRequestCount = Math.max(0, this.activeRequestCount - 1);
      if (this.activeRequestCount === 0) {
        this.activeRequestAdapter = null;
        if (this.pendingSettingsSync) {
          this.pendingSettingsSync = false;
          this.syncFromKioskSettings();
        }
      }
    }
  }

  public dispose(): void {
    if (typeof window !== 'undefined' && this.settingsChangeListener) {
      window.removeEventListener('kiosk-settings-changed', this.settingsChangeListener);
      this.settingsChangeListener = null;
    }
    this.pendingSettingsSync = false;
  }

  private get currentAdapter(): IVanTerminalAdapter {
    return VanAdapterFactory.getAdapter(this.currentConfig);
  }

  public get provider() {
    return this.currentConfig.provider;
  }

  public setConfig(newConfig: Partial<VanConfig>): void {
    const nextProvider = newConfig.provider !== undefined
      ? normalizeVanProvider(newConfig.provider)
      : this.currentConfig.provider;
    const nextPort = newConfig.vcatPort !== undefined
      ? sanitizeVcatPort(newConfig.vcatPort, this.currentConfig.vcatPort)
      : this.currentConfig.vcatPort;
    this.currentConfig = {
      ...this.currentConfig,
      ...newConfig,
      provider: nextProvider,
      vcatPort: nextPort,
    };
    this.currentAdapter.setConfig(this.currentConfig);
  }

  public getConfig(): VanConfig {
    return { ...this.currentConfig };
  }

  public cancelCurrentRequest(): void {
    const target = this.activeRequestAdapter;
    if (target) {
      target.cancelCurrentRequest();
      if (this.currentAdapter !== target) {
        this.currentAdapter.cancelCurrentRequest();
      }
      return;
    }
    this.currentAdapter.cancelCurrentRequest();
  }

  public async requestCardPayment(
    params: CardPaymentRequestParams,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CardApprovalResult> {
    const reqProvider = this.currentConfig.provider;
    const reqPort = this.currentConfig.vcatPort;
    const res = await this.runTrackedRequest((adapter) =>
      adapter.requestCardPayment(params, onStateChange)
    );
    if (res && res.success) {
      return {
        ...res,
        van_provider: res.van_provider ?? reqProvider,
        vcat_port: res.vcat_port ?? reqPort,
      };
    }
    return res;
  }

  /**
   * [AUD-H02 FIX] params.vanProvider 또는 params.vcatPort가 전달된 경우,
   * 전역 currentConfig를 변이하지 않고 원거래 provider/vcatPort/terminalId에 격리된
   * 어댑터 인스턴스로 단발 망취소를 수행합니다 (50초 대기 중 동시 호출 ABA 오염 원천 차단).
   */
  public async cancelCardPayment(
    params: CardCancelRequestParams
  ): Promise<CardCancelResult> {
    const hasIsolatedRoute = Boolean(
      params.vanProvider ||
      (typeof params.vcatPort === 'number' && Number.isInteger(params.vcatPort) && params.vcatPort > 0)
    );
    if (!hasIsolatedRoute) {
      return this.runTrackedRequest((adapter) => adapter.cancelCardPayment(params));
    }
    const nextProvider = params.vanProvider !== undefined
      ? normalizeVanProvider(params.vanProvider)
      : this.currentConfig.provider;
    const providerDefaultPort = sanitizeVcatPort(
      resolveDefaultVanPort(nextProvider),
      this.currentConfig.vcatPort
    );
    const nextPort = params.vcatPort !== undefined
      ? sanitizeVcatPort(params.vcatPort, providerDefaultPort)
      : (params.vanProvider !== undefined && nextProvider !== this.currentConfig.provider
          ? providerDefaultPort
          : this.currentConfig.vcatPort);
    const ephemeralConfig: VanConfig = {
      ...this.currentConfig,
      provider: nextProvider,
      vcatPort: nextPort,
      terminalId: params.terminalId || this.currentConfig.terminalId,
    };
    const isolatedAdapter = VanAdapterFactory.getAdapter(ephemeralConfig);
    return isolatedAdapter.cancelCardPayment(params);
  }

  public async requestCashReceipt(
    params: CashReceiptRequestParams,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CashReceiptResult> {
    return this.runTrackedRequest((adapter) =>
      adapter.requestCashReceipt(params, onStateChange)
    );
  }

  public async issueCashReceiptAuto(
    amount: number,
    onStateChange?: (state: VanPaymentState) => void
  ): Promise<CashReceiptResult> {
    return this.runTrackedRequest((adapter) =>
      adapter.issueCashReceiptAuto(amount, onStateChange)
    );
  }

  public async cancelCashReceipt(params: CashReceiptCancelParams): Promise<CashReceiptResult> {
    return this.runTrackedRequest((adapter) => adapter.cancelCashReceipt(params));
  }

  public async checkHealth(): Promise<boolean> {
    return this.currentAdapter.checkHealth();
  }

  public async checkTerminalHealth(): Promise<TerminalHealthResult> {
    return this.currentAdapter.checkTerminalHealth();
  }
}

export const kioskVanClient = new KioskVanClient();
export { VanAdapterFactory };
