import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  buildBayAllocationPreview,
  calcKioskBreakOverlapMinutes,
  calcKioskMultiBreakAdjustedEndEpochMs,
  normalizeKioskBreakTimes,
} from '../timeMaster';
import { shouldAcceptKioskProductShopAutoFace } from '../kioskFlowPolicy';

describe('[P1-3 & P1-7] Kiosk multi-break times[] and PRODUCT_SHOP touchless face gate', () => {
  it('normalizeKioskBreakTimes respects explicit empty break_times[] without legacy fallback', () => {
    expect(normalizeKioskBreakTimes([], '12:00', '12:10')).toEqual([]);
    expect(normalizeKioskBreakTimes(undefined, '12:00', '12:10')).toEqual([
      { start: '12:00', end: '12:10' },
    ]);
    expect(
      normalizeKioskBreakTimes(
        [
          { start: '16:00', end: '16:10' },
          { start: '12:00', end: '12:10' },
        ],
        null,
        null
      )
    ).toEqual([
      { start: '12:00', end: '12:10' },
      { start: '16:00', end: '16:10' },
    ]);
  });

  it('buildBayAllocationPreview extends endHhmm across multi-break windows and skips TIME_SLOT bays', () => {
    const breaks = [
      { start: '12:00', end: '12:10' },
      { start: '13:30', end: '13:40' },
    ];
    const now1128 = new Date('2026-12-23T11:28:00+09:00');

    // Continuous bay: 11:28 + 3m prep = 11:31; +120m play = 13:31 crosses both 12:00~12:10 (+10m -> 13:41) and 13:30~13:40 (+10m -> 13:51)
    const preview = buildBayAllocationPreview({
      bay: { bay_no: 1, status: 'AVAILABLE', booking_mode: 'CONTINUOUS', facility_type: 'BAY' },
      durationMin: 120,
      prepareMin: 3,
      storeOpenTime: '06:00',
      storeCloseTime: '22:00',
      isStore24h: false,
      storeBreakTimes: breaks,
      now: now1128,
    });
    expect(preview.isTruncated).toBe(false);
    expect(preview.effectiveDurationMin).toBe(120);
    expect(preview.endHhmm).toBe('13:51');

    // TIME_SLOT bay ignores break_times[]
    const tsPreview = buildBayAllocationPreview({
      bay: { bay_no: 2, status: 'AVAILABLE', booking_mode: 'TIME_SLOT', facility_type: 'BAY' },
      durationMin: 120,
      prepareMin: 0,
      storeOpenTime: '06:00',
      storeCloseTime: '22:00',
      isStore24h: false,
      storeBreakTimes: breaks,
      now: new Date('2026-12-23T11:30:00+09:00'),
    });
    expect(tsPreview.endHhmm).toBe('13:30');
  });

  it('buildBayAllocationPreview deducts break overlap before store closing and truncates accurately', () => {
    const breaks = [{ start: '21:00', end: '21:10' }];
    const now2050 = new Date('2026-12-23T20:50:00+09:00');

    // 20:50 -> 22:00 = 70m wall; minus 3m prep minus 10m break (21:00~21:10) = 57m usable -> truncates 60m to 57m
    const preview = buildBayAllocationPreview({
      bay: { bay_no: 5, status: 'AVAILABLE', booking_mode: 'CONTINUOUS', facility_type: 'BAY' },
      durationMin: 60,
      prepareMin: 3,
      storeOpenTime: '06:00',
      storeCloseTime: '22:00',
      isStore24h: false,
      storeBreakTimes: breaks,
      now: now2050,
    });
    expect(preview.isTruncated).toBe(true);
    expect(preview.truncateReason).toBe('STORE_CLOSE');
    expect(preview.effectiveDurationMin).toBe(57);
    expect(preview.endHhmm).toBe('22:00');
  });

  it('calcKioskBreakOverlapMinutes and calcKioskMultiBreakAdjustedEndEpochMs handle pre-VAN closing math', () => {
    const breaks = [{ start: '21:00', end: '21:10' }];
    const playStartMs = new Date('2026-12-23T20:53:00+09:00').getTime();
    const closeMs = new Date('2026-12-23T22:00:00+09:00').getTime();
    expect(calcKioskBreakOverlapMinutes(playStartMs, closeMs, breaks)).toBe(10);

    // Break after closing must NOT be deducted
    const afterCloseBreaks = [{ start: '22:30', end: '22:45' }];
    expect(calcKioskBreakOverlapMinutes(playStartMs, closeMs, afterCloseBreaks)).toBe(0);

    const adj = calcKioskMultiBreakAdjustedEndEpochMs(playStartMs, 60, breaks);
    expect(adj.breakExtensionMin).toBe(10);
  });

  it('[P1-7] PRODUCT_SHOP touchless face gate blocks when FACE auth is disabled or BarrierFree is active', () => {
    const signal = {
      memberNo: 'M001',
      receivedAtMs: 10000,
      serialNo: 1,
      deviceIp: '192.168.0.50',
    };
    const baseCtx = {
      step: 'PRODUCT_SHOP',
      purpose: 'ALLOCATE_DAILY',
      hasAuthenticatedMember: false,
      isForegroundBlocked: false,
      isStoreClosed: false,
      isInFlight: false,
      boundFaceIp: '192.168.0.50',
      enteredShopAtMs: 5000,
      lastConsumedSerialNo: 0,
      suppressedUntilMs: 0,
      dismissedMemberNo: null,
      dismissedMemberUntilMs: 0,
    };

    // Mirrors KioskApp.tsx:2151 gate: effectiveFaceTerminalEnabled && settings.authMethods?.FACE !== false && !isDemoRuntime && !isBarrierFreeActive
    const faceEnabled = true;
    const isDemo = false;
    expect(
      shouldAcceptKioskProductShopAutoFace(signal, {
        ...baseCtx,
        enabled: faceEnabled && false && !isDemo && true, // authMethods.FACE === false
      })
    ).toBe(false);
    expect(
      shouldAcceptKioskProductShopAutoFace(signal, {
        ...baseCtx,
        enabled: faceEnabled && true && !isDemo && false, // isBarrierFreeActive === true
      })
    ).toBe(false);
    expect(
      shouldAcceptKioskProductShopAutoFace(signal, {
        ...baseCtx,
        enabled: faceEnabled && true && !isDemo && true,
      })
    ).toBe(true);

    // Verify KioskApp.tsx actually wires both FACE auth and BarrierFree guards at the PRODUCT_SHOP gate
    const kioskAppSrc = fs.readFileSync(path.resolve(__dirname, '../../KioskApp.tsx'), 'utf8');
    const gateIdx = kioskAppSrc.indexOf('shouldAcceptKioskProductShopAutoFace(');
    expect(gateIdx).toBeGreaterThan(-1);
    const gateSlice = kioskAppSrc.slice(gateIdx, gateIdx + 350);
    expect(gateSlice).toContain('settings.authMethods?.FACE !== false');
    expect(gateSlice).toContain('!isBarrierFreeActive');
  });

  it('api.ts uses Array.isArray for break_times fallback so null JSON values fall back while [] overrides', () => {
    const apiSrc = fs.readFileSync(path.resolve(__dirname, '../../services/api.ts'), 'utf8');
    expect(apiSrc).toContain('Array.isArray(data.break_times)');
    expect(apiSrc).toContain('Array.isArray(todayOp.break_times)');
    expect(apiSrc).toContain('Array.isArray(cached.break_times)');
    expect(apiSrc).not.toContain('data.break_times !== undefined');
    expect(apiSrc).not.toContain('cached.break_times !== undefined');
    // Confirm normalizeKioskBreakTimes falls back on null and preserves explicit []
    expect(normalizeKioskBreakTimes(null, '12:00', '12:10')).toEqual([{ start: '12:00', end: '12:10' }]);
    expect(normalizeKioskBreakTimes([], '12:00', '12:10')).toEqual([]);
  });
});
