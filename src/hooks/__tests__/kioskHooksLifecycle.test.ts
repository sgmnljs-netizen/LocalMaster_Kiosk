import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { kioskVanClient } from '../../services/van/van_client';
import type { CardApprovalResult, VanPaymentState } from '../../services/van/van_types';

/**
 * Node 환경에서 React Hook의 상태 슬롯, 의존성 배열 비교, useEffect 클린업 라이프사이클을
 * 실제 Fiber와 동일하게 시뮬레이션하는 경량 하네스
 */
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
  active: false,
  stateSlots: [] as unknown[],
  refSlots: [] as Array<{ current: unknown }>,
  callbackSlots: [] as CallbackSlot[],
  effectSlots: [] as EffectSlot[],
  stateCursor: 0,
  refCursor: 0,
  callbackCursor: 0,
  effectCursor: 0,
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
        const next = typeof updater === 'function' ? (updater as (p: T) => T)(prev) : updater;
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

function mountHook<T>(render: () => T): {
  readonly current: T;
  rerender: () => void;
  unmount: () => void;
} {
  hookRuntime.active = true;
  hookRuntime.stateSlots = [];
  hookRuntime.refSlots = [];
  hookRuntime.callbackSlots = [];
  hookRuntime.effectSlots = [];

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
    rerender: executeRender,
    unmount: () => {
      hookRuntime.rerenderFn = null;
      for (const slot of hookRuntime.effectSlots) {
        slot.cleanup?.();
        slot.cleanup = undefined;
      }
      hookRuntime.active = false;
    },
  };
}

import { useHiddenAdminTrigger } from '../useHiddenAdminTrigger';
import { useKioskVanPayment } from '../useKioskVanPayment';
import {
  PING_TIMEOUT_MS,
  TRANSIENT_OFFLINE_THRESHOLD,
  probeKioskHardwareHealthOnce,
  useKioskHardwareHeartbeat,
} from '../useKioskHardwareHeartbeat';
import { getKioskHardwareHealth, setKioskHardwareHealth } from '../../stores/useKioskHardwareHealthStore';
import { api } from '../../services/api';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => storageMap.set(k, String(v)),
  removeItem: (k: string) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

const windowTarget = new EventTarget();
Object.defineProperty(globalThis, 'window', {
  value: {
    location: {
      hostname: '127.0.0.1',
      port: '5179',
      origin: 'http://127.0.0.1:5179',
      protocol: 'http:',
      pathname: '/',
      search: '',
    },
    navigator: {
      userAgent: 'Windows NT 10.0',
      platform: 'Win32',
      webdriver: false,
    },
    localStorage: mockLocalStorage,
    addEventListener: windowTarget.addEventListener.bind(windowTarget),
    removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
    dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
  },
  configurable: true,
  writable: true,
});

describe('W3-KSK-hooks: 키오스크 커스텀 훅 타이머·상태머신·언마운트 클린업 단위테스트', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    storageMap.clear();
    storageMap.set('HARDWARE_MOCK', 'false');
    setKioskHardwareHealth({
      vcatStatus: 'ONLINE',
      printerStatus: 'ONLINE',
      vcatErrorMessage: null,
      printerErrorMessage: null,
      lastCheckedAt: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  describe('useHiddenAdminTrigger', () => {
    it('언마운트 시 대기 중인 탭 리셋 타이머(setTimeout)를 즉시 해제하여 타이머 누수를 방지한다', () => {
      const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
      const onTrigger = vi.fn();
      const hook = mountHook(() => useHiddenAdminTrigger(5, 3000));

      hook.current.handleTap(onTrigger);
      hook.current.handleTap(onTrigger);
      expect(onTrigger).not.toHaveBeenCalled();

      hook.unmount();
      expect(clearTimeoutSpy).toHaveBeenCalled();
    });

    it('연속 5회 탭 시 정확히 1회 트리거되고 timeoutMs 경과 시 누적 탭 카운트가 0으로 초기화된다', () => {
      const onTrigger = vi.fn();
      const hook = mountHook(() => useHiddenAdminTrigger(5, 2000));

      for (let i = 0; i < 4; i += 1) {
        hook.current.handleTap(onTrigger);
      }
      expect(onTrigger).not.toHaveBeenCalled();

      // 2초 타임아웃 경과 -> 탭 카운트 리셋
      vi.advanceTimersByTime(2000);
      hook.current.handleTap(onTrigger);
      expect(onTrigger).not.toHaveBeenCalled();

      // 나머지 4회 연속 탭 -> 총 5회 도달로 트리거 발동
      for (let i = 0; i < 4; i += 1) {
        hook.current.handleTap(onTrigger);
      }
      expect(onTrigger).toHaveBeenCalledTimes(1);

      hook.unmount();
    });
  });

  describe('useKioskVanPayment', () => {
    it('WAITING_CARD 상태 진입 후에도 1초 카운트다운이 중단되지 않고 만료 시 TIMEOUT으로 단말기 요청을 취소한다', async () => {
      let stateCallback: ((st: VanPaymentState) => void) | undefined;
      let resolveVan!: (res: CardApprovalResult) => void;

      const cancelSpy = vi.spyOn(kioskVanClient, 'cancelCurrentRequest').mockImplementation(() => {
        stateCallback?.('CANCELLED');
        resolveVan({
          success: false,
          auth_code: '',
          approved_at: '2026-11-06T14:00:00+09:00',
          card_no_masked: '',
          issuer_name: '',
          acquirer_name: '',
          terminal_id: '88010003',
          amount: 20000,
          installment_months: 0,
          error_code: 'E_USER_CANCEL',
          error_message: '사용자 취소',
        });
      });

      vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation((_params, onStateChange) => {
        stateCallback = onStateChange;
        onStateChange?.('WAITING_CARD');
        return new Promise<CardApprovalResult>((resolve) => {
          resolveVan = resolve;
        });
      });

      const hook = mountHook(() => useKioskVanPayment());
      const paymentPromise = hook.current.startPayment({ amount: 20000, timeoutSeconds: 5 });

      expect(hook.current.state).toBe('WAITING_CARD');
      expect(hook.current.isProcessing).toBe(true);
      expect(hook.current.remainingSeconds).toBe(5);
      // 상태 전환만으로 cancelCurrentRequest가 오호출되면 절대 안 됨
      expect(cancelSpy).not.toHaveBeenCalled();

      // 3초 경과 -> remainingSeconds가 정확히 2초로 감소해야 함 (기존 clearTimer 조기 호출 버그 회귀 검증)
      vi.advanceTimersByTime(3000);
      expect(hook.current.remainingSeconds).toBe(2);
      expect(cancelSpy).not.toHaveBeenCalled();

      // 추가 2초 경과 -> 타임아웃 도달로 cancelCurrentRequest 호출 및 E_TIMEOUT 정규화
      vi.advanceTimersByTime(2000);
      const res = await paymentPromise;
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(hook.current.state).toBe('TIMEOUT');
      expect(res.error_code).toBe('E_TIMEOUT');

      hook.unmount();
    });

    it('이미 VAN 승인 통신 중(REQUESTING)일 때는 카운트다운이 0이 되어도 소켓을 강제 절단하지 않는다', async () => {
      const cancelSpy = vi.spyOn(kioskVanClient, 'cancelCurrentRequest').mockImplementation(() => {});
      let resolveVan!: (res: CardApprovalResult) => void;

      vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation((_params, onStateChange) => {
        onStateChange?.('REQUESTING');
        return new Promise<CardApprovalResult>((resolve) => {
          resolveVan = resolve;
        });
      });

      const hook = mountHook(() => useKioskVanPayment());
      const paymentPromise = hook.current.startPayment({ amount: 30000, timeoutSeconds: 2 });

      vi.advanceTimersByTime(3000);
      expect(hook.current.remainingSeconds).toBe(0);
      expect(cancelSpy).not.toHaveBeenCalled();

      resolveVan({
        success: true,
        auth_code: '99887766',
        approved_at: '2026-11-06T14:05:00+09:00',
        card_no_masked: '1234-56**-****-7890',
        issuer_name: '신한카드',
        acquirer_name: '신한카드',
        terminal_id: '88010003',
        amount: 30000,
        installment_months: 0,
      });

      const finalRes = await paymentPromise;
      expect(finalRes.success).toBe(true);
      // 정상 승인 완료 시에도 cancelCurrentRequest가 오호출되지 않아야 함
      expect(cancelSpy).not.toHaveBeenCalled();

      hook.unmount();
      expect(cancelSpy).not.toHaveBeenCalled();
    });

    it('결제 진행 중 컴포넌트가 실제로 언마운트될 때만 단말기 요청 취소(cancelCurrentRequest)를 호출한다', () => {
      const cancelSpy = vi.spyOn(kioskVanClient, 'cancelCurrentRequest').mockImplementation(() => {});
      vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation((_params, onStateChange) => {
        onStateChange?.('WAITING_CARD');
        return new Promise<CardApprovalResult>(() => {});
      });

      const hook = mountHook(() => useKioskVanPayment());
      void hook.current.startPayment({ amount: 15000, timeoutSeconds: 10 });
      expect(hook.current.isProcessing).toBe(true);
      expect(cancelSpy).not.toHaveBeenCalled();

      hook.unmount();
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('렌더 반영 전 더블탭으로 startPayment가 동시 호출되어도 진행 중 세션을 훼손하지 않고 E_BUSY로 즉시 차단한다', async () => {
      let resolveFirst!: (res: CardApprovalResult) => void;
      const reqSpy = vi.spyOn(kioskVanClient, 'requestCardPayment').mockImplementation((_params, onStateChange) => {
        onStateChange?.('WAITING_CARD');
        return new Promise<CardApprovalResult>((resolve) => {
          resolveFirst = resolve;
        });
      });

      const hook = mountHook(() => useKioskVanPayment());
      const firstPromise = hook.current.startPayment({ amount: 25000, timeoutSeconds: 10 });
      const secondResult = await hook.current.startPayment({ amount: 25000, timeoutSeconds: 10 });

      expect(secondResult.success).toBe(false);
      expect(secondResult.error_code).toBe('E_BUSY');
      expect(reqSpy).toHaveBeenCalledTimes(1);
      expect(hook.current.state).toBe('WAITING_CARD');

      resolveFirst({
        success: true,
        auth_code: '55443322',
        approved_at: '2026-11-06T20:00:00+09:00',
        card_no_masked: '941012-**-****-1111',
        issuer_name: '국민카드',
        acquirer_name: '국민카드',
        terminal_id: '88010003',
        amount: 25000,
        installment_months: 0,
      });

      const firstResult = await firstPromise;
      expect(firstResult.success).toBe(true);
      expect(hook.current.state).toBe('APPROVED');
      hook.unmount();
    });
  });

  describe('useKioskHardwareHeartbeat & probeKioskHardwareHealthOnce', () => {
    it('VCAT 오프라인 응답 및 프린터 브릿지 DEGRADED 상태를 감지하여 헬스 스토어에 반영하고 언마운트 시 인터벌을 정리한다', async () => {
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/vcat/status')) {
          return new Response(JSON.stringify({ isOnline: false, message: '리더기 USB 분리됨' }), { status: 200 });
        }
        if (url.includes(':18080/health')) {
          return new Response(JSON.stringify({ status: 'DEGRADED', printer_status: 'PAPER_OUT', message: '영수증 용지 부족' }), {
            status: 200,
          });
        }
        return new Response('{}', { status: 200 });
      });

      const probe = await probeKioskHardwareHealthOnce();
      expect(probe).toEqual({
        nextVcat: 'OFFLINE',
        nextVcatReason: '리더기 USB 분리됨',
        nextPrinter: 'OFFLINE',
        nextPrinterReason: '영수증 용지 부족',
      });

      const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
      const hb = mountHook(() => useKioskHardwareHeartbeat());
      await hb.current.checkHealth();

      const storeState = getKioskHardwareHealth();
      expect(storeState.vcatStatus).toBe('OFFLINE');
      expect(storeState.printerStatus).toBe('OFFLINE');
      expect(storeState.printerErrorMessage).toBe('영수증 용지 부족');

      hb.unmount();
      expect(clearIntervalSpy).toHaveBeenCalled();
    });

    it('프로브 진행 중 focus·설정변경 이벤트가 겹쳐도 병렬 중첩 실행 없이 단일 직렬 재점검(Coalesced Recheck)으로 최신 설정을 반영한다', async () => {
      let activeVcatProbes = 0;
      let maxConcurrentVcatProbes = 0;
      const requestedUrls: string[] = [];

      storageMap.set(
        'lm-kiosk-settings',
        JSON.stringify({ providerType: 'KCP_VAN', vcatPort: '9099', storeCode: 'S-HB-01' })
      );

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/status')) {
          activeVcatProbes += 1;
          maxConcurrentVcatProbes = Math.max(maxConcurrentVcatProbes, activeVcatProbes);
          await Promise.resolve();
          await Promise.resolve();
          activeVcatProbes -= 1;
          return new Response(JSON.stringify({ isOnline: true, status: 'ONLINE' }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: 'ONLINE', printer_status: 'ONLINE' }), { status: 200 });
      });

      const hb = mountHook(() => useKioskHardwareHeartbeat());
      // 프로브 1 진행 도중 SMARTRO(:8089)로 설정 변경 후 focus/settings 이벤트 동시 발생
      storageMap.set(
        'lm-kiosk-settings',
        JSON.stringify({ providerType: 'SMARTRO_VAN', vcatPort: '8089', storeCode: 'S-HB-01' })
      );
      const p1 = hb.current.checkHealth();
      const p2 = hb.current.checkHealth();
      await Promise.all([p1, p2]);

      expect(maxConcurrentVcatProbes).toBe(1);
      expect(requestedUrls.some((u) => u.includes('127.0.0.1:9099/vcat/status'))).toBe(true);
      expect(requestedUrls.some((u) => u.includes('127.0.0.1:8089/smartro/status'))).toBe(true);
      expect(getKioskHardwareHealth().vcatStatus).toBe('ONLINE');

      hb.unmount();
    });

    it('타임아웃(3500ms) 및 단발성 1회 일시 응답 지연(503/타임아웃)은 OFFLINE 전환·서버 에러 보고를 억제하고, 회복 시 카운터를 초기화한다', async () => {
      expect(PING_TIMEOUT_MS).toBe(3500);
      expect(TRANSIENT_OFFLINE_THRESHOLD).toBe(2);

      const writeLogSpy = vi.spyOn(api, 'writeKioskLog').mockResolvedValue(undefined);
      let vcatMode: 'OK' | 'HTTP_503' | 'TIMEOUT' = 'OK';
      let printerMode: 'OK' | 'TIMEOUT' = 'OK';

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/status')) {
          if (vcatMode === 'HTTP_503') {
            return new Response(JSON.stringify({ isOnline: false, message: '단말기 연결 실패' }), { status: 503 });
          }
          if (vcatMode === 'TIMEOUT') {
            throw new DOMException('The operation was aborted', 'AbortError');
          }
          return new Response(JSON.stringify({ isOnline: true, status: 'ONLINE' }), { status: 200 });
        }
        if (printerMode === 'TIMEOUT') {
          throw new DOMException('The operation was aborted', 'AbortError');
        }
        return new Response(JSON.stringify({ status: 'ONLINE', printer_status: 'ONLINE' }), { status: 200 });
      });

      const hb = mountHook(() => useKioskHardwareHeartbeat());
      // 초기 마운트 프로브(ONLINE) 완료 대기
      await Promise.resolve();
      await Promise.resolve();
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().vcatStatus).toBe('ONLINE');
      expect(writeLogSpy).not.toHaveBeenCalled();

      // 1회 일시 Abort/타임아웃 발생 -> ONLINE 유지 및 HW_HEARTBEAT_VCAT/PRINTER 미발송
      vcatMode = 'TIMEOUT';
      printerMode = 'TIMEOUT';
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().vcatStatus).toBe('ONLINE');
      expect(getKioskHardwareHealth().printerStatus).toBe('ONLINE');
      expect(writeLogSpy).not.toHaveBeenCalled();

      // 다음 주기에 정상 복구 -> 실패 카운터 초기화
      vcatMode = 'OK';
      printerMode = 'OK';
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().vcatStatus).toBe('ONLINE');

      // 다시 단발성 HTTP 503 1회 발생 -> 직전 초기화 덕에 여전히 ONLINE 유지
      vcatMode = 'HTTP_503';
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().vcatStatus).toBe('ONLINE');
      expect(writeLogSpy).not.toHaveBeenCalled();

      hb.unmount();
    });

    it('일시 장애(503/타임아웃)가 2회 연속 발생하면 OFFLINE 전환 및 HW_HEARTBEAT_VCAT 로그를 기록하고, 다음 정상 응답에 즉시 ONLINE 복구한다', async () => {
      const writeLogSpy = vi.spyOn(api, 'writeKioskLog').mockResolvedValue(undefined);
      let vcatMode: 'OK' | 'HTTP_503' = 'OK';

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/status')) {
          if (vcatMode === 'HTTP_503') {
            return new Response(JSON.stringify({ isOnline: false, message: 'KCP 타임아웃' }), { status: 503 });
          }
          return new Response(JSON.stringify({ isOnline: true, status: 'ONLINE' }), { status: 200 });
        }
        return new Response(JSON.stringify({ status: 'ONLINE', printer_status: 'ONLINE' }), { status: 200 });
      });

      const hb = mountHook(() => useKioskHardwareHeartbeat());
      await Promise.resolve();
      await Promise.resolve();
      await hb.current.checkHealth();

      // 1회차 503: 보류
      vcatMode = 'HTTP_503';
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().vcatStatus).toBe('ONLINE');
      expect(writeLogSpy).not.toHaveBeenCalled();

      // 2회차 연속 503: OFFLINE 확정 + 서버 보고
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().vcatStatus).toBe('OFFLINE');
      expect(writeLogSpy).toHaveBeenCalledTimes(1);
      expect(writeLogSpy).toHaveBeenCalledWith(
        'HW_HEARTBEAT_VCAT',
        expect.stringContaining('ONLINE -> OFFLINE')
      );

      // 3회차 연속 503: 이미 OFFLINE이므로 중복 에러 로그 미발송
      await hb.current.checkHealth();
      expect(writeLogSpy).toHaveBeenCalledTimes(1);

      // 정상 응답 복귀: 1회 만에 즉시 ONLINE 전환 + 복구 로그
      vcatMode = 'OK';
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().vcatStatus).toBe('ONLINE');
      expect(writeLogSpy).toHaveBeenCalledTimes(2);
      expect(writeLogSpy).toHaveBeenLastCalledWith(
        'HW_HEARTBEAT_VCAT',
        expect.stringContaining('OFFLINE -> ONLINE')
      );

      hb.unmount();
    });

    it('[W2 회귀] VCAT fetch hang 상태에서 언마운트 시 진행 중인 fetch를 즉시 abort하고 2차 :18080/health fetch를 실행하지 않는다', async () => {
      const seenUrls: string[] = [];
      let vcatSignalAborted = false;

      globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seenUrls.push(url);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            vcatSignalAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      });

      const hb = mountHook(() => useKioskHardwareHeartbeat());
      await Promise.resolve();
      expect(seenUrls.length).toBe(1);
      expect(seenUrls[0]).toContain('/status');

      hb.unmount();
      await Promise.resolve();
      await Promise.resolve();

      expect(vcatSignalAborted).toBe(true);
      expect(seenUrls.some((u) => u.includes(':18080/health'))).toBe(false);
    });

    it('HKP-300 PAPER_NEAR_END(비차단 경고)·PAPER_OUT(즉시 OFFLINE)·정상 복구(RECOVERED) 전환 및 서버 보고를 정확히 수행한다', async () => {
      const writeLogSpy = vi.spyOn(api, 'writeKioskLog').mockResolvedValue(undefined);
      let healthPayload: Record<string, unknown> = {
        status: 'ONLINE',
        printer_status: 'ONLINE',
        res_cd: '0000',
        paper_near_end: false,
        status_hex: '1610',
        message: '시리얼 영수증 프린터(COM5) 정상 연결 (0x1610)',
      };

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/status')) {
          return new Response(JSON.stringify({ isOnline: true, status: 'ONLINE' }), { status: 200 });
        }
        return new Response(JSON.stringify(healthPayload), { status: 200 });
      });

      const hb = mountHook(() => useKioskHardwareHeartbeat());
      await Promise.resolve();
      await Promise.resolve();
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().printerStatus).toBe('ONLINE');
      expect(getKioskHardwareHealth().printerCode).toBe('ONLINE');
      expect(writeLogSpy).not.toHaveBeenCalled();

      // 1) PAPER_NEAR_END (0x161C): ONLINE(비차단) 유지 + paperNearEnd=true + HW_HEARTBEAT_PRINTER_NEAR_END 1회 발송
      healthPayload = {
        status: 'ONLINE',
        printer_status: 'PAPER_NEAR_END',
        res_cd: 'PAPER_NEAR_END',
        paper_near_end: true,
        status_hex: '161C',
        message: '프린터 용지가 거의 소진되었습니다 — 예비 롤 교체를 준비해 주세요 (COM5, 0x161C)',
      };
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().printerStatus).toBe('ONLINE');
      expect(getKioskHardwareHealth().printerCode).toBe('PAPER_NEAR_END');
      expect(getKioskHardwareHealth().paperNearEnd).toBe(true);
      expect(getKioskHardwareHealth().printerStatusHex).toBe('161C');
      expect(writeLogSpy).toHaveBeenCalledTimes(1);
      expect(writeLogSpy).toHaveBeenLastCalledWith(
        'HW_HEARTBEAT_PRINTER_NEAR_END',
        expect.stringContaining('용지'),
        undefined,
        expect.objectContaining({ hw_code: 'PAPER_NEAR_END', status_hex: '161C' })
      );

      // 2) PAPER_OUT (0x1E70): 1회 즉시 OFFLINE + printerCode='PAPER_OUT' + HW_HEARTBEAT_PRINTER 발송
      healthPayload = {
        status: 'DEGRADED',
        printer_status: 'PAPER_OUT',
        res_cd: 'PAPER_OUT',
        paper_near_end: false,
        status_hex: '1E70',
        message: '프린터 용지가 소진되었습니다 (COM5, 0x1E70)',
      };
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().printerStatus).toBe('OFFLINE');
      expect(getKioskHardwareHealth().printerCode).toBe('PAPER_OUT');
      expect(getKioskHardwareHealth().paperNearEnd).toBe(false);
      expect(writeLogSpy).toHaveBeenCalledTimes(2);
      expect(writeLogSpy).toHaveBeenLastCalledWith(
        'HW_HEARTBEAT_PRINTER',
        expect.stringContaining('ONLINE -> OFFLINE'),
        undefined,
        expect.objectContaining({ hw_code: 'PAPER_OUT', status_hex: '1E70' })
      );

      // 3) 용지 교체 후 ONLINE (0x1610): 즉시 복구 로그 발송
      healthPayload = {
        status: 'ONLINE',
        printer_status: 'ONLINE',
        res_cd: '0000',
        paper_near_end: false,
        status_hex: '1610',
        message: '시리얼 영수증 프린터(COM5) 정상 연결 (0x1610)',
      };
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().printerStatus).toBe('ONLINE');
      expect(getKioskHardwareHealth().printerCode).toBe('ONLINE');
      expect(getKioskHardwareHealth().printerStatusHex).toBe('1610');
      expect(writeLogSpy).toHaveBeenCalledTimes(3);
      expect(writeLogSpy).toHaveBeenLastCalledWith(
        'HW_HEARTBEAT_PRINTER',
        expect.stringContaining('OFFLINE -> ONLINE'),
        undefined,
        expect.objectContaining({ hw_code: 'ONLINE', status_hex: '1610' })
      );

      // 4) [M-3] PAPER_OUT(OFFLINE) -> PAPER_NEAR_END(ONLINE) 전이 시 RECOVERED 없이 WARNING 단건만 송신
      healthPayload = {
        status: 'DEGRADED',
        printer_status: 'PAPER_OUT',
        res_cd: 'PAPER_OUT',
        paper_near_end: false,
        status_hex: '1E70',
        message: '프린터 용지가 소진되었습니다 (COM5, 0x1E70)',
      };
      await hb.current.checkHealth();
      writeLogSpy.mockClear();

      healthPayload = {
        status: 'ONLINE',
        printer_status: 'PAPER_NEAR_END',
        res_cd: 'PAPER_NEAR_END',
        paper_near_end: true,
        status_hex: '161C',
        message: '프린터 용지가 거의 소진되었습니다 — 예비 롤 교체를 준비해 주세요 (COM5, 0x161C)',
      };
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().printerStatus).toBe('ONLINE');
      expect(getKioskHardwareHealth().printerCode).toBe('PAPER_NEAR_END');
      expect(writeLogSpy).toHaveBeenCalledTimes(1);
      expect(writeLogSpy).toHaveBeenLastCalledWith(
        'HW_HEARTBEAT_PRINTER_NEAR_END',
        expect.stringContaining('용지'),
        undefined,
        expect.objectContaining({ hw_code: 'PAPER_NEAR_END', status_hex: '161C' })
      );

      // 5) [L-3] PAPER_NEAR_END 상태에서 1회성 503 지연 디바운스 시 statusHex('161C')와 경고 문구 보존
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/status')) {
          return new Response(JSON.stringify({ isOnline: true, status: 'ONLINE' }), { status: 200 });
        }
        return new Response('busy', { status: 503 });
      });
      await hb.current.checkHealth();
      expect(getKioskHardwareHealth().printerStatus).toBe('ONLINE');
      expect(getKioskHardwareHealth().printerCode).toBe('PAPER_NEAR_END');
      expect(getKioskHardwareHealth().printerStatusHex).toBe('161C');
      expect(getKioskHardwareHealth().printerErrorMessage).toContain('용지');

      hb.unmount();
    });
  });
});
