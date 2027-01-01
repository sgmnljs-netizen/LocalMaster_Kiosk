import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const storageMap = new Map<string, string>();
const memoryStorage: Storage = {
  get length() {
    return storageMap.size;
  },
  clear: () => storageMap.clear(),
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  key: (index: number) => Array.from(storageMap.keys())[index] ?? null,
  removeItem: (k: string) => {
    storageMap.delete(k);
  },
  setItem: (k: string, v: string) => {
    storageMap.set(k, String(v));
  },
};
Object.defineProperty(globalThis, 'localStorage', {
  value: memoryStorage,
  configurable: true,
  writable: true,
});

class MockKioskWs {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockKioskWs[] = [];

  public url: string;
  public readyState: number = MockKioskWs.CONNECTING;
  public onopen: (() => void) | null = null;
  public onmessage: ((evt: { data: string }) => void) | null = null;
  public onclose: ((evt: { code: number }) => void) | null = null;
  public onerror: (() => void) | null = null;
  public send = vi.fn();
  public close = vi.fn(() => {
    this.readyState = MockKioskWs.CLOSED;
  });

  constructor(url: string) {
    this.url = url;
    MockKioskWs.instances.push(this);
  }

  triggerOpen() {
    this.readyState = MockKioskWs.OPEN;
    this.onopen?.();
  }

  triggerMessage(payload: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe('Step 3 Kiosk: connectBayWebSocket 다중 onMessage 구독/해제 격리 및 구 소켓 onopen/onmessage 스테일 차단', () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    storageMap.clear();
    storageMap.set('LM_STORE_CD', 'S_WS_STEP3');
    MockKioskWs.instances = [];
    globalThis.WebSocket = MockKioskWs as unknown as typeof WebSocket;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [],
    } as Response);
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.WebSocket = originalWebSocket;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('2번째 구독자의 onMessage도 수신되며 1번째 구독 해제 후에는 1번째 onMessage로 메시지가 누수되지 않아야 한다', async () => {
    const { api } = await import('../api');
    const activeStoreCd = api.getStoreCd();
    const onBay1 = vi.fn();
    const onMsg1 = vi.fn();
    const onBay2 = vi.fn();
    const onMsg2 = vi.fn();

    const unsub1 = api.connectBayWebSocket(onBay1, onMsg1);
    const unsub2 = api.connectBayWebSocket(onBay2, onMsg2);
    try {
      const socket = MockKioskWs.instances[0];
      socket.triggerOpen();
      expect(MockKioskWs.instances.length).toBe(1);

      socket.triggerMessage({
        type: 'kiosk_face_detected',
        store_cd: activeStoreCd,
        member_no: 'M_FIRST',
      });

      expect(onMsg1).toHaveBeenCalledTimes(1);
      expect(onMsg2).toHaveBeenCalledTimes(1);

      // 1번째 구독 해제 후 메시지는 2번째 구독자에게만 전달되어야 함
      unsub1();
      socket.triggerMessage({
        type: 'kiosk_face_detected',
        store_cd: activeStoreCd,
        member_no: 'M_SECOND',
      });

      expect(onMsg1).toHaveBeenCalledTimes(1);
      expect(onMsg2).toHaveBeenCalledTimes(2);
    } finally {
      unsub1();
      unsub2();
    }
  });

  it('매장 전환·구독 해제 시 구 소켓의 onopen/onmessage/onclose/onerror를 모두 분리하여 신규 소켓 Ping 타이머 파괴와 스테일 콜백을 차단한다', async () => {
    const { api } = await import('../api');
    const onMsgA = vi.fn();
    const onMsgB = vi.fn();

    const storeSpy = vi.spyOn(api, 'getStoreCd').mockReturnValue('S_WS_STORE_A');
    const unsubA = api.connectBayWebSocket(vi.fn(), onMsgA);
    let unsubB: (() => void) | null = null;
    try {
      const socketA = MockKioskWs.instances[0];
      const savedOnOpenA = socketA.onopen;
      const savedOnMessageA = socketA.onmessage;

      // 매장 코드 변경 후 신규 구독자 연결 (socketA가 아직 CONNECTING 상태에서 교체됨)
      storeSpy.mockReturnValue('S_WS_STORE_B');
      unsubB = api.connectBayWebSocket(vi.fn(), onMsgB);
      expect(MockKioskWs.instances.length).toBe(2);
      const socketB = MockKioskWs.instances[1];

      // 교체된 구 소켓의 모든 핸들러가 즉시 분리되어야 함
      expect(socketA.onopen).toBeNull();
      expect(socketA.onmessage).toBeNull();
      expect(socketA.onclose).toBeNull();
      expect(socketA.onerror).toBeNull();

      // 신규 소켓이 열린 뒤 구 소켓의 지연 onopen/onmessage가 도착하더라도 신규 소켓 Ping 타이머가 유지되어야 함
      socketB.triggerOpen();
      savedOnOpenA?.();
      savedOnMessageA?.({
        data: JSON.stringify({ type: 'kiosk_face_detected', store_cd: 'S_WS_STORE_B', member_no: 'STALE' }),
      });
      expect(onMsgB).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(30000);
      expect(socketB.send).toHaveBeenCalledTimes(1);
      expect(socketB.send).toHaveBeenCalledWith('PING');

      // 최종 구독 해제 시 활성 소켓의 모든 핸들러가 분리되어야 함
      unsubA();
      unsubB();
      unsubB = null;
      expect(socketB.onopen).toBeNull();
      expect(socketB.onmessage).toBeNull();
      expect(socketB.onclose).toBeNull();
      expect(socketB.onerror).toBeNull();
    } finally {
      unsubA();
      unsubB?.();
      storeSpy.mockRestore();
    }
  });
});
