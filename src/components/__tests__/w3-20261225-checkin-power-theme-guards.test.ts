import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  partitionCheckinReservations,
  shouldCommitCheckinAsyncResult,
} from '../CheckinSelect';
import { parseDemoParentThemeMessage } from '../../stores/kioskSettings';
import {
  runKioskPowerNetworkCheckin,
  resetKioskPowerCheckinState,
} from '../../services/hardware/kioskPowerCheckin';
import { getKioskSettings } from '../../stores/kioskSettings';

describe('W3-20261225 Kiosk Checkin, PowerCheckin & Demo Theme Guards', () => {
  beforeEach(() => {
    resetKioskPowerCheckinState();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    resetKioskPowerCheckinState();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('CheckinSelect: trims whitespace-padded active statuses and guards stale/unmounted async results', () => {
    const { actionableReservations, activeSessions } = partitionCheckinReservations([
      { res_id: 'R1', status_cd: '  use  ' },
      { res_id: 'R2', status_cd: ' PREPARE\t' },
      { res_id: 'R3', status_cd: ' RSV ' },
    ]);
    expect(activeSessions.map((r) => r.res_id)).toEqual(['R1', 'R2']);
    expect(actionableReservations.map((r) => r.res_id)).toEqual(['R3']);

    expect(shouldCommitCheckinAsyncResult(3, 3, true)).toBe(true);
    expect(shouldCommitCheckinAsyncResult(2, 3, true)).toBe(false);
    expect(shouldCommitCheckinAsyncResult(3, 3, false)).toBe(false);

    const src = readFileSync(resolve(__dirname, '../CheckinSelect.tsx'), 'utf-8');
    expect(src).toContain('loadSeqRef');
    expect(src).toContain('memberEpochRef');
    expect(src).toContain('mountedRef');
    expect(src).toContain('shouldCommitCheckinAsyncResult');
    expect(src).toContain('if (verifyingRef.current) return;');
    expect(src).toContain('aria-disabled={loading || Boolean(processingResId)}');
    // Line 513 render path must trim status_cd identically to partitionCheckinReservations
    expect(src).toContain("String(res.status_cd || '').toUpperCase().trim()");
  });

  it('parseDemoParentThemeMessage: accepts only explicit CLASSIC/LUXURY_V2 and ignores malformed payloads', () => {
    expect(parseDemoParentThemeMessage('CLASSIC')).toBe('CLASSIC');
    expect(parseDemoParentThemeMessage(' luxury_v2 ')).toBe('LUXURY_V2');
    expect(parseDemoParentThemeMessage('UNKNOWN_THEME')).toBeNull();
    expect(parseDemoParentThemeMessage('')).toBeNull();
    expect(parseDemoParentThemeMessage(null)).toBeNull();
    expect(parseDemoParentThemeMessage(123)).toBeNull();

    const appSrc = readFileSync(resolve(__dirname, '../../KioskApp.tsx'), 'utf-8');
    expect(appSrc).toContain('parseDemoParentThemeMessage');
  });

  it('kioskPowerCheckin: blocks concurrent force=true overlapping calls, cancels pending 3s retry on reset, and cancels superseded retry on new force call', async () => {
    vi.useFakeTimers();

    const storageMap = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, String(v)),
      removeItem: (k: string) => storageMap.delete(k),
      clear: () => storageMap.clear(),
    });
    storageMap.set(
      'lm-kiosk-settings',
      JSON.stringify({
        ...getKioskSettings(),
        storeCode: 'S0531',
        deviceId: 'DEV_K1',
        apiUrl: 'http://192.168.0.89:8000',
      })
    );

    let resolveHealth!: (v: unknown) => void;
    const pendingHealth = new Promise((r) => {
      resolveHealth = r;
    });

    const fetchMock = vi.fn()
      .mockImplementationOnce(() => pendingHealth)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, power_control_key: '' }),
      })
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          status: 'ONLINE',
          network: { mac_address: 'AA:BB:CC:DD:EE:FF', lan_ip: '192.168.0.50' },
          power_key_configured: true,
          success: true,
          power_control_key: '',
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    // 1) Non-force call in-flight -> concurrent force=true MUST be rejected instead of overlapping
    const firstPromise = runKioskPowerNetworkCheckin();
    const concurrentForceResult = await runKioskPowerNetworkCheckin({ force: true });
    expect(concurrentForceResult).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Finish first (non-force) call with empty MAC/LAN IP so 3s warmup retry timer IS ACTUALLY scheduled
    resolveHealth({
      ok: true,
      json: async () => ({
        status: 'ONLINE',
        network: { mac_address: '', lan_ip: '' },
        power_key_configured: true,
      }),
    });
    await firstPromise;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    // 2) Resetting state MUST cancel the genuinely scheduled 3s retry timer so no stray fetch fires
    resetKioskPowerCheckinState();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 3) Starting a new manual force=true checkin while a 3s retry timer is pending MUST cancel the superseded timer
    const fetchMock2 = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: 'ONLINE',
          network: { mac_address: '', lan_ip: '' },
          power_key_configured: true,
        }),
      })
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          status: 'ONLINE',
          network: { mac_address: 'AA:BB:CC:DD:EE:FF', lan_ip: '192.168.0.50' },
          power_key_configured: true,
          success: true,
          power_control_key: '',
        }),
      });
    vi.stubGlobal('fetch', fetchMock2);
    await runKioskPowerNetworkCheckin();
    expect(vi.getTimerCount()).toBe(1);
    await runKioskPowerNetworkCheckin({ force: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});
