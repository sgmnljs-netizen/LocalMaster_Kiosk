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

  return {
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
import { api } from '../../services/api';

describe('[W3-KSK-hooks] useKioskVanPayment 언마운트·타이머 순수성 및 useKioskHardwareHeartbeat StrictMode/리렌더 방어', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storageMap.clear();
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
});
