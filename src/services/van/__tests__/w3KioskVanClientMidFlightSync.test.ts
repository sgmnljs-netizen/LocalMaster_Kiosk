import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const storageMap = new Map<string, string>();
const windowTarget = new EventTarget();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
    setItem: (k: string, v: string) => storageMap.set(k, String(v)),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear(),
  },
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'window', {
  value: {
    location: { hostname: '127.0.0.1', port: '5179', origin: 'http://127.0.0.1:5179', protocol: 'http:', search: '', pathname: '/' },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32', webdriver: false },
    localStorage: globalThis.localStorage,
    addEventListener: windowTarget.addEventListener.bind(windowTarget),
    removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
    dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
  },
  configurable: true,
  writable: true,
});

import { KioskVanClient, VanAdapterFactory } from '../van_client';
import type { IVanTerminalAdapter, CardApprovalResult, VanConfig } from '../van_types';
import { saveKioskSettings } from '../../../stores/kioskSettings';

describe('[W3-Followup] KioskVanClient 서브 VAN 결제 진행 중 전역 kiosk-settings-changed 덮어쓰기 차단 및 활성 어댑터 취소 보존', () => {
  let client: KioskVanClient | null = null;

  beforeEach(() => {
    storageMap.clear();
    VanAdapterFactory.clearInstances();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    client?.dispose();
    client = null;
    vi.restoreAllMocks();
    VanAdapterFactory.clearInstances();
    storageMap.clear();
  });

  it('서브가맹점 결제 진행 중 kiosk-settings-changed가 발화해도 활성 VAN 구성과 cancelCurrentRequest 대상이 유지되고 결제 종료 후 지연 반영된다', async () => {
    saveKioskSettings({
      providerType: 'KCP_VAN',
      vcatPort: '9099',
      terminalId: 'MAIN-001',
    });

    client = new KioskVanClient({
      isMock: false,
      provider: 'KCP',
      vcatPort: 9099,
      terminalId: 'MAIN-001',
    });

    let resolveSubPayment!: (res: CardApprovalResult) => void;
    const subCancelSpy = vi.fn();
    const mainCancelSpy = vi.fn();

    const subAdapter: IVanTerminalAdapter = {
      provider: 'NICE',
      setConfig: vi.fn(),
      getConfig: () => ({
        provider: 'NICE',
        vcatHost: 'http://127.0.0.1',
        vcatPort: 9100,
        terminalId: 'SUB-999',
        isMock: false,
        timeoutSeconds: 60,
      }),
      cancelCurrentRequest: subCancelSpy,
      checkHealth: vi.fn(async () => true),
      requestCardPayment: vi.fn(
        () =>
          new Promise<CardApprovalResult>((resolve) => {
            resolveSubPayment = resolve;
          })
      ),
      cancelCardPayment: vi.fn(),
      requestCashReceipt: vi.fn(),
      issueCashReceiptAuto: vi.fn(),
      cancelCashReceipt: vi.fn(),
    };

    const mainAdapter: IVanTerminalAdapter = {
      provider: 'KCP',
      setConfig: vi.fn(),
      getConfig: () => ({
        provider: 'KCP',
        vcatHost: 'http://127.0.0.1',
        vcatPort: 9099,
        terminalId: 'MAIN-001',
        isMock: false,
        timeoutSeconds: 60,
      }),
      cancelCurrentRequest: mainCancelSpy,
      checkHealth: vi.fn(async () => true),
      requestCardPayment: vi.fn(),
      cancelCardPayment: vi.fn(),
      requestCashReceipt: vi.fn(),
      issueCashReceiptAuto: vi.fn(),
      cancelCashReceipt: vi.fn(),
    };

    vi.spyOn(VanAdapterFactory, 'getAdapter').mockImplementation((cfg?: Partial<VanConfig>) => {
      if (cfg?.provider === 'NICE' || cfg?.terminalId === 'SUB-999') {
        return subAdapter;
      }
      return mainAdapter;
    });

    // 서브가맹점 라우팅 설정 후 카드 결제 진입
    client.setConfig({
      provider: 'NICE',
      vcatPort: 9100,
      terminalId: 'SUB-999',
    });
    const payPromise = client.requestCardPayment({
      amount: 35000,
      installmentMonths: 0,
      productName: '파3 서브사업자 이용권',
    });

    // 결제 진행 중 백그라운드 설정 하이드레이션으로 메인 설정 변경 이벤트 발화
    saveKioskSettings({
      providerType: 'KCP_VAN',
      vcatPort: '9088',
      terminalId: 'MAIN-NEW-777',
    });

    // 1) 결제 중에는 활성 서브 VAN 구성이 메인 설정으로 덮어씌워지지 않아야 함
    expect(client.getConfig().provider).toBe('NICE');
    expect(client.getConfig().terminalId).toBe('SUB-999');
    expect(client.getConfig().vcatPort).toBe(9100);

    // 2) 결제 중 취소 요청 시 메인 어댑터가 아닌 진행 중인 서브 어댑터로 전달되어야 함
    client.cancelCurrentRequest();
    expect(subCancelSpy).toHaveBeenCalledTimes(1);
    expect(mainCancelSpy).not.toHaveBeenCalled();

    // 3) 결제 종료 후 보류되었던 최신 설정 변경이 자동 반영되어야 함
    resolveSubPayment({
      success: false,
      auth_code: '',
      approved_at: '',
      card_no_masked: '',
      issuer_name: '',
      acquirer_name: '',
      terminal_id: 'SUB-999',
      amount: 35000,
      installment_months: 0,
      error_code: 'E_USER_CANCEL',
      error_message: '취소됨',
    });
    await payPromise;

    expect(client.getConfig().provider).toBe('KCP');
    expect(client.getConfig().terminalId).toBe('MAIN-NEW-777');
    expect(client.getConfig().vcatPort).toBe(9088);
  });

  it('유휴 상태에서 kiosk-settings-changed가 발화하면 즉시 최신 설정이 반영된다', () => {
    saveKioskSettings({
      providerType: 'KCP_VAN',
      vcatPort: '9099',
      terminalId: 'MAIN-001',
    });

    client = new KioskVanClient({
      isMock: true,
      provider: 'KCP',
      vcatPort: 9099,
      terminalId: 'MAIN-001',
    });

    saveKioskSettings({
      providerType: 'NICE_VAN',
      vcatPort: '9200',
      terminalId: 'NICE-002',
    });

    expect(client.getConfig().provider).toBe('NICE');
    expect(client.getConfig().terminalId).toBe('NICE-002');
    expect(client.getConfig().vcatPort).toBe(9200);
  });
});
