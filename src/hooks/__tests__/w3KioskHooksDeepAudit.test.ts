import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { kioskVanClient } from '../../services/van/van_client';
import type { CardApprovalResult, VanPaymentState } from '../../services/van/van_types';

interface EffectSlot {
  deps: readonly unknown[] | undefined;
  cleanup: (() => void) | void;
  effect: () => (() => void) | void;
  initialized: boolean;
}

interface CallbackSlot {
  deps: readonly unknown[] | undefined;
  fn: unknown;
}

const hookRuntime = {
  stateSlots: [] as unknown[],
  refSlots: [] as Array<{ current: unknown }>,
  callbackSlots: [] as CallbackSlot[],
  effectSlots: [] as EffectSlot[],
  stateCursor: 0,
  refCursor: 0,
  callbackCursor: 0,
  effectCursor: 0,
  renderCount: 0,
  strictDoubleInvokeUpdater: false,
  rerenderFn: null as (() => void) | null,
};

function depsEqual(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return false;
  }
  return true;
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (updater: T | ((prev: T) => T)) => void] => {
      const idx = hookRuntime.stateCursor++;
      if (idx >= hookRuntime.stateSlots.length) {
        const initVal = typeof initial === 'function' ? (initial as () => T)() : initial;
        hookRuntime.stateSlots.push(initVal);
      }
      const setState = (updater: T | ((prev: T) => T)) => {
        const prev = hookRuntime.stateSlots[idx] as T;
        let next: T;
        if (typeof updater === 'function') {
          const fn = updater as (p: T) => T;
          next = fn(prev);
          // React 18/19 StrictMode는 상태 업데이터 함수를 순수성 검증을 위해 2회 호출한다.
          if (hookRuntime.strictDoubleInvokeUpdater) {
            next = fn(prev);
          }
        } else {
          next = updater;
        }
        if (!Object.is(prev, next)) {
          hookRuntime.stateSlots[idx] = next;
          hookRuntime.rerenderFn?.();
        }
      };
      return [hookRuntime.stateSlots[idx] as T, setState];
    },
    useRef: <T,>(initial: T): { current: T } => {
      const idx = hookRuntime.refCursor++;
      if (idx >= hookRuntime.refSlots.length) {
        hookRuntime.refSlots.push({ current: initial });
      }
      return hookRuntime.refSlots[idx] as { current: T };
    },
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]): T => {
      const idx = hookRuntime.callbackCursor++;
      const existing = hookRuntime.callbackSlots[idx];
      if (existing && depsEqual(existing.deps, deps)) {
        return existing.fn as T;
      }
      hookRuntime.callbackSlots[idx] = { deps, fn };
      return fn;
    },
    useEffect: (effect: () => (() => void) | void, deps?: readonly unknown[]): void => {
      const idx = hookRuntime.effectCursor++;
      const existing = hookRuntime.effectSlots[idx];
      if (!existing) {
        hookRuntime.effectSlots[idx] = {
          deps,
          cleanup: undefined,
          effect,
          initialized: false,
        };
      } else {
        existing.effect = effect;
        if (!depsEqual(existing.deps, deps)) {
          existing.cleanup?.();
          existing.deps = deps;
          existing.initialized = false;
        }
      }
    },
  };
});

const activeMounts: Array<{ unmount: () => void }> = [];

function mountHook<T>(render: () => T) {
  hookRuntime.stateSlots = [];
  hookRuntime.refSlots = [];
  hookRuntime.callbackSlots = [];
  hookRuntime.effectSlots = [];
  hookRuntime.renderCount = 0;

  let latest!: T;

  const flushEffects = () => {
    for (const slot of hookRuntime.effectSlots) {
      if (!slot.initialized) {
        slot.initialized = true;
        slot.cleanup = slot.effect();
      }
    }
  };

  const executeRender = () => {
    hookRuntime.renderCount += 1;
    hookRuntime.stateCursor = 0;
    hookRuntime.refCursor = 0;
    hookRuntime.callbackCursor = 0;
    hookRuntime.effectCursor = 0;
    latest = render();
    flushEffects();
  };

  hookRuntime.rerenderFn = executeRender;
  executeRender();

  const handle = {
    get current() {
      return latest;
    },
    get renderCount() {
      return hookRuntime.renderCount;
    },
    simulateStrictRemountEffects: () => {
      for (const slot of hookRuntime.effectSlots) {
        slot.cleanup?.();
        slot.cleanup = undefined;
        slot.initialized = false;
      }
      flushEffects();
    },
    unmount: () => {
      hookRuntime.rerenderFn = null;
      for (const slot of hookRuntime.effectSlots) {
        slot.cleanup?.();
        slot.cleanup = undefined;
      }
    },
  };
  activeMounts.push(handle);
  return handle;
}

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

import { useKioskVanPayment } from '../useKioskVanPayment';
import { useKioskHardwareHeartbeat } from '../useKioskHardwareHeartbeat';
import { getKioskHardwareHealth, setKioskHardwareHealth } from '../../stores/useKioskHardwareHealthStore';
import { saveKioskSettings } from '../../stores/kioskSettings';
import { api } from '../../services/api';

describe('[W3-KSK-hooks] useKioskVanPayment 언마운트·타이머 순수성 및 useKioskHardwareHeartbeat StrictMode/리렌더 방어', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storageMap.clear();
    // Why(W3-Review-R2): 로컬 백엔드(:8000)가 기동 중인 주간 개발/E2E 환경에서도
    // useKioskSettings -> bootstrapLocalKioskSettings가 실네트워크 fetch를 날려 테스트 간
    // kiosk-settings-changed 오염을 유발하지 않도록 hermetic 기본 설정·fetch 스텁을 보장한다.
    saveKioskSettings({
      storeCode: 'S001',
      deviceKey: 'hermetic-test-device-key',
      providerType: 'KCP_VAN',
      terminalId: '88010003',
      vcatPort: '9099',
    });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unmocked fetch in unit test'));
    hookRuntime.strictDoubleInvokeUpdater = false;
    setKioskHardwareHealth({
      vcatStatus: 'ONLINE',
      printerStatus: 'ONLINE',
      printerCode: 'ONLINE',
      printerStatusHex: null,
      paperNearEnd: false,
      lastCheckedAt: null,
      vcatErrorMessage: null,
      printerErrorMessage: null,
    });
    vi.spyOn(api, 'writeKioskLog').mockResolvedValue(undefined);
  });

  afterEach(() => {
    while (activeMounts.length > 0) {
      activeMounts.pop()?.unmount();
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('useKioskVanPayment는 onStateChange("READY") 수신 전 IDLE 상태에서 언마운트되어도 진행 중 VAN 요청을 반드시 중단한다', async () => {
    let resolveVan!: (res: CardApprovalResult) => void;
    vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation(
      () =>
        new Promise<CardApprovalResult>((resolve) => {
          resolveVan = resolve;
        })
    );
    const cancelSpy = vi.spyOn(kioskVanClient, 'cancelCurrentRequest').mockImplementation(() => {});

    const mounted = mountHook(() => useKioskVanPayment());
    const p = mounted.current.startPayment({ amount: 15000, installmentMonths: 0 });
    expect(mounted.current.state).toBe('IDLE');

    // 어댑터가 READY 콜백을 보내기 직전 언마운트 발생
    mounted.unmount();
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    resolveVan({
      success: false,
      auth_code: '',
      approved_at: '',
      card_no_masked: '',
      issuer_name: '',
      acquirer_name: '',
      terminal_id: '88010003',
      amount: 15000,
      installment_months: 0,
      error_code: 'E_USER_CANCEL',
      error_message: '취소',
    });
    await p;
  });

  it('useKioskVanPayment 타임아웃 카운트다운은 React StrictMode 업데이터 2회 호출 환경에서도 부수효과를 업데이터 밖에서 1회만 실행한다', async () => {
    vi.useFakeTimers();
    hookRuntime.strictDoubleInvokeUpdater = true;

    let resolveVan!: (res: CardApprovalResult) => void;
    vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation(
      (_params, onStateChange?: (st: VanPaymentState) => void) => {
        onStateChange?.('WAITING_CARD');
        return new Promise<CardApprovalResult>((resolve) => {
          resolveVan = resolve;
        });
      }
    );
    const cancelSpy = vi.spyOn(kioskVanClient, 'cancelCurrentRequest').mockImplementation(() => {});

    const mounted = mountHook(() => useKioskVanPayment());
    const p = mounted.current.startPayment({ amount: 15000, installmentMonths: 0, timeoutSeconds: 2 });

    // StrictMode에서 prev => prev - 1 업데이터 내부에 부수효과/중복감소가 있으면 1초 만에 0에 도달하거나 cancel이 조기 호출됨
    await vi.advanceTimersByTimeAsync(1000);
    expect(mounted.current.remainingSeconds).toBe(1);
    expect(cancelSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(mounted.current.remainingSeconds).toBe(0);
    expect(mounted.current.state).toBe('TIMEOUT');
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    resolveVan({
      success: false,
      auth_code: '',
      approved_at: '',
      card_no_masked: '',
      issuer_name: '',
      acquirer_name: '',
      terminal_id: '88010003',
      amount: 15000,
      installment_months: 0,
      error_code: 'E_USER_CANCEL',
      error_message: '취소',
    });
    await p;
    mounted.unmount();
  });

  it('useKioskHardwareHeartbeat는 StrictMode cleanup→remount 시 2차 프로브를 유실하지 않고, 30초 폴링마다 호스트 컴포넌트(KioskApp)를 불필요하게 리렌더하지 않는다', async () => {
    let vcatFetchCount = 0;
    let releaseFirstFetch!: () => void;
    const firstFetchGate = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/vcat/status')) {
        vcatFetchCount += 1;
        if (vcatFetchCount === 1) {
          await firstFetchGate;
          if (init?.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
        }
        return new Response(JSON.stringify({ isOnline: false, status: 'OFFLINE', message: 'VCAT 단절' }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'ONLINE', printer_status: 'ONLINE' }), { status: 200 });
    });

    const mounted = mountHook(() => useKioskHardwareHeartbeat());
    expect(mounted.renderCount).toBe(1);
    expect(vcatFetchCount).toBe(1);

    // React StrictMode cleanup → remount 시뮬레이션 (1차 프로브가 아직 끝나지 않은 상태에서 중단 + 재마운트)
    mounted.simulateStrictRemountEffects();
    releaseFirstFetch();

    // 마이크로태스크 플러시
    await new Promise((r) => setTimeout(r, 20));

    // 2차 프로브가 유실되지 않고 실행되어 VCAT OFFLINE 상태를 정확히 반영해야 함
    expect(vcatFetchCount).toBe(2);
    expect(getKioskHardwareHealth().vcatStatus).toBe('OFFLINE');
    // 호스트 컴포넌트는 헬스 스토어 lastCheckedAt/상태 변경으로 인해 추가 리렌더되지 않아야 함
    expect(mounted.renderCount).toBe(1);

    mounted.unmount();
  });

  it('useKioskVanPayment는 결제 진행 중 설정 변경(kiosk-settings-changed)이 발생해도 활성 서브VAN 구성을 덮어쓰지 않고 결제 종료 직후 지연 동기화한다', async () => {
    saveKioskSettings({ providerType: 'KCP_VAN', terminalId: 'MAIN-TID-1', vcatPort: '9099' });
    const setConfigSpy = vi.spyOn(kioskVanClient, 'setConfig');

    let resolveVan!: (res: CardApprovalResult) => void;
    vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation(
      (_params, onStateChange?: (st: VanPaymentState) => void) => {
        onStateChange?.('WAITING_CARD');
        return new Promise<CardApprovalResult>((resolve) => {
          resolveVan = resolve;
        });
      }
    );

    const mounted = mountHook(() => useKioskVanPayment());
    setConfigSpy.mockClear();

    // 서브가맹점 결제 시작
    const p = mounted.current.startPayment({ amount: 25000, installmentMonths: 0 });
    expect(setConfigSpy).not.toHaveBeenCalled();

    // 결제 진행 중 백그라운드 설정 하이드레이션으로 terminalId/vcatPort 변경 발생
    saveKioskSettings({ providerType: 'SMARTRO_VAN', terminalId: 'NEW-BG-TID', vcatPort: '8089' });
    // kioskVanClient 자체의 window 리스너 외에 useKioskVanPayment 훅 effect가 중복 덮어쓰지 않아야 함
    const hookSetConfigCallsDuringPayment = setConfigSpy.mock.calls.filter(
      (call) => call[0]?.terminalId === 'NEW-BG-TID'
    );
    // kioskVanClient 내장 window 리스너 1회 외에 훅 effect에서 추가 setConfig 호출이 없어야 함 (<= 1)
    expect(hookSetConfigCallsDuringPayment.length).toBeLessThanOrEqual(1);

    setConfigSpy.mockClear();
    resolveVan({
      success: true,
      auth_code: '99887766',
      approved_at: '2026-12-18T12:00:00+09:00',
      card_no_masked: '1234-****-****-5678',
      issuer_name: '신한카드',
      acquirer_name: '신한카드',
      terminal_id: 'SUB-TID',
      amount: 25000,
      installment_months: 0,
    });
    await p;

    // 결제 종료 직후 보류되었던 최신 설정이 안전하게 동기화되어야 함
    expect(setConfigSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'SMARTRO',
        terminalId: 'NEW-BG-TID',
        vcatPort: 8089,
      })
    );
    mounted.unmount();
  });

  it('useKioskVanPayment는 StrictMode cleanup→remount 중 미종료 VAN 요청이 남아 있으면 inFlightRef를 성급히 해제하지 않고 E_BUSY를 유지한다', async () => {
    let resolveVan!: (res: CardApprovalResult) => void;
    vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation(
      () =>
        new Promise<CardApprovalResult>((resolve) => {
          resolveVan = resolve;
        })
    );
    vi.spyOn(kioskVanClient, 'cancelCurrentRequest').mockImplementation(() => {});

    const mounted = mountHook(() => useKioskVanPayment());
    const p1 = mounted.current.startPayment({ amount: 15000, installmentMonths: 0 });

    // StrictMode cleanup → remount 발생 (이전 requestCardPayment 프로미스는 아직 미종료)
    mounted.simulateStrictRemountEffects();

    // 미종료 요청이 남아 있는 동안 재진입 시 E_BUSY로 차단되어야 함
    const p2 = await mounted.current.startPayment({ amount: 15000, installmentMonths: 0 });
    expect(p2.success).toBe(false);
    expect(p2.error_code).toBe('E_BUSY');

    resolveVan({
      success: false,
      auth_code: '',
      approved_at: '',
      card_no_masked: '',
      issuer_name: '',
      acquirer_name: '',
      terminal_id: '88010003',
      amount: 15000,
      installment_months: 0,
      error_code: 'E_USER_CANCEL',
      error_message: '취소',
    });
    await p1;
    mounted.unmount();
  });

  it('useKioskHardwareHeartbeat는 1차 프로브 진행 중 kiosk-settings-changed 3회 연속 발화 시 단일 재조회로 코얼레싱한다', async () => {
    let vcatFetchCount = 0;
    let releaseFirstFetch!: () => void;
    const firstFetchGate = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/vcat/status')) {
        vcatFetchCount += 1;
        if (vcatFetchCount === 1) {
          await firstFetchGate;
        }
        return new Response(JSON.stringify({ isOnline: true, status: 'ONLINE' }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'ONLINE', printer_status: 'ONLINE' }), { status: 200 });
    });

    const mounted = mountHook(() => useKioskHardwareHeartbeat());
    expect(vcatFetchCount).toBe(1);

    // 1차 프로브 진행 도중 설정 변경 3회 연속 발화
    window.dispatchEvent(new Event('kiosk-settings-changed'));
    window.dispatchEvent(new Event('kiosk-settings-changed'));
    window.dispatchEvent(new Event('kiosk-settings-changed'));

    releaseFirstFetch();
    await new Promise((r) => setTimeout(r, 25));

    // 1차 + 코얼레싱된 재조회 1회 = 정확히 2회만 수행되어야 함
    expect(vcatFetchCount).toBe(2);
    mounted.unmount();
  });
});
