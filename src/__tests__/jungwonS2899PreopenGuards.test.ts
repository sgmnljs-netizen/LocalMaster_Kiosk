import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  evaluateKioskShortgameOperatingHours,
  resolveFreshKioskShortgameConfig,
} from '../utils/kioskShortgameUtils';
import {
  resolveKioskFaceTerminalEnabledFromMeta,
} from '../utils/kioskWebcamCapture';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

describe('중원골프(S2899) 오픈 전 키오스크 P0/HIGH 가드 검증', () => {
  describe('[HIGH-03] 미니파3 & Way A 운영시간 외 Pre-VAN 선차단 및 폴백 메뉴 라벨', () => {
    const jungwonCfg = {
      store_cd: 'S2899',
      category_id: 'PAR3',
      category_name: '미니파3',
      booking_mode: 'WALK_IN_TICKET' as const,
      is_walk_in_mode: true,
      is_active: true,
      start_time: '05:30',
      end_time: '21:00',
    };

    it('05:29(개장 전)과 21:00(마감 정각)은 차단하고 05:30~20:59는 허용한다 (KST 기준)', () => {
      // KST 05:29 = UTC 전일 20:29
      const beforeOpen = new Date('2026-12-22T20:29:00Z');
      const atOpen = new Date('2026-12-22T20:30:00Z');
      const beforeClose = new Date('2026-12-23T11:59:00Z');
      const atClose = new Date('2026-12-23T12:00:00Z');

      expect(evaluateKioskShortgameOperatingHours(jungwonCfg, beforeOpen).open).toBe(false);
      expect(evaluateKioskShortgameOperatingHours(jungwonCfg, atOpen).open).toBe(true);
      expect(evaluateKioskShortgameOperatingHours(jungwonCfg, beforeClose).open).toBe(true);
      const closedRes = evaluateKioskShortgameOperatingHours(jungwonCfg, atClose);
      expect(closedRes.open).toBe(false);
      expect(closedRes.message).toContain('05:30~21:00');
    });

    it('is_active=false인 비활성 숏게임 구역은 결제 전 즉시 차단한다', () => {
      const res = evaluateKioskShortgameOperatingHours(
        { ...jungwonCfg, is_active: false },
        new Date('2026-12-23T01:00:00Z')
      );
      expect(res.open).toBe(false);
    });

    it('ShortgameWalkinKiosk와 KioskApp(Way A)이 VAN 결제 진입 전 최신 설정 재조회로 운영시간·휴장을 선검증한다', () => {
      const sgSrc = readSrc('components/ShortgameWalkinKiosk.tsx');
      expect(sgSrc).toContain('evaluateKioskShortgameOperatingHours');
      expect(sgSrc).toContain('resolveFreshKioskShortgameConfig');
      expect(sgSrc).toContain('kiosk-shortgame-closed-banner');
      const paidIdx = sgSrc.indexOf('const handlePaidCheckout');
      const paidFreshIdx = sgSrc.indexOf('resolveFreshKioskShortgameConfig', paidIdx);
      const vanStartIdx = sgSrc.indexOf('vanPayment.startPayment', paidIdx);
      expect(paidIdx).toBeGreaterThan(-1);
      expect(paidFreshIdx).toBeGreaterThan(paidIdx);
      expect(vanStartIdx).toBeGreaterThan(paidFreshIdx);

      const passIdx = sgSrc.indexOf('const handleIssueWithPass');
      const passFreshIdx = sgSrc.indexOf('resolveFreshKioskShortgameConfig', passIdx);
      const passApiIdx = sgSrc.indexOf('api.issueShortgameTicket', passIdx);
      expect(passFreshIdx).toBeGreaterThan(passIdx);
      expect(passApiIdx).toBeGreaterThan(passFreshIdx);

      const par3Src = readSrc('components/Par3Allocation.tsx');
      expect(par3Src).toContain("sgConfig?.booking_mode === 'WALK_IN_TICKET'");
      expect(par3Src).toContain("walkInConfig?.booking_mode === 'WALK_IN_TICKET'");

      const appSrc = readSrc('KioskApp.tsx');
      expect(appSrc).toContain('evaluateKioskShortgameOperatingHours');
      expect(appSrc).toContain('productSelectSeqRef');
      expect(appSrc).toContain('selectedBayNoRef.current !== initialBayNo');
    });

    it('HH:MM:SS, 4자리 HHMM, 동일시각 24시간 및 야간 자정 넘김(22:00~02:00) 운영시간도 일관 판정한다', () => {
      const hmsCfg = { ...jungwonCfg, start_time: '05:30:00', end_time: '21:00:00' };
      expect(evaluateKioskShortgameOperatingHours(hmsCfg, new Date('2026-12-22T20:29:00Z')).open).toBe(false);
      expect(evaluateKioskShortgameOperatingHours(hmsCfg, new Date('2026-12-22T20:30:00Z')).open).toBe(true);
      expect(evaluateKioskShortgameOperatingHours(hmsCfg, new Date('2026-12-23T12:00:00Z')).open).toBe(false);

      const compactCfg = { ...jungwonCfg, start_time: '0530', end_time: '2100' };
      expect(evaluateKioskShortgameOperatingHours(compactCfg, new Date('2026-12-23T01:00:00Z')).open).toBe(true);
      expect(evaluateKioskShortgameOperatingHours(compactCfg, new Date('2026-12-23T12:00:00Z')).open).toBe(false);

      const same24hCfg = { ...jungwonCfg, start_time: '06:00', end_time: '06:00' };
      expect(evaluateKioskShortgameOperatingHours(same24hCfg, new Date('2026-12-23T15:30:00Z')).open).toBe(true);

      const overnightCfg = { ...jungwonCfg, start_time: '22:00', end_time: '02:00' };
      // KST 23:30 = UTC 14:30, KST 01:59 = UTC 16:59, KST 02:00 = UTC 17:00, KST 10:00 = UTC 01:00
      expect(evaluateKioskShortgameOperatingHours(overnightCfg, new Date('2026-12-23T14:30:00Z')).open).toBe(true);
      expect(evaluateKioskShortgameOperatingHours(overnightCfg, new Date('2026-12-23T16:59:00Z')).open).toBe(true);
      expect(evaluateKioskShortgameOperatingHours(overnightCfg, new Date('2026-12-23T17:00:00Z')).open).toBe(false);
      expect(evaluateKioskShortgameOperatingHours(overnightCfg, new Date('2026-12-23T01:00:00Z')).open).toBe(false);
    });

    it('KioskApp은 syncMasterAndStoreInfo 내 shortgameConfig 재동기화 및 Way A 진입 시 항상 최신 getShortgameConfig 재조회(실패 시 캐시 폴백)를 수행한다', async () => {
      const appSrc = readSrc('KioskApp.tsx');
      const syncIdx = appSrc.indexOf('const syncMasterAndStoreInfo = async ()');
      const sgFetchIdx = appSrc.indexOf('api.getShortgameConfig()', syncIdx);
      expect(syncIdx).toBeGreaterThan(-1);
      expect(sgFetchIdx).toBeGreaterThan(syncIdx);
      expect(appSrc).not.toContain('shortgameConfig ?? (await api.getShortgameConfig()');
      expect(appSrc).toContain('resolveFreshKioskShortgameConfig(');

      // 1) 기존 캐시가 is_active=true여도 최신 응답(is_active=false)을 우선 적용해 우천/적설 휴장 stale 창을 제거한다.
      const fetchInactive = vi.fn().mockResolvedValue({
        ...jungwonCfg,
        category_name: '파3',
        is_active: false,
      });
      const refreshedRes = await resolveFreshKioskShortgameConfig(fetchInactive, jungwonCfg);
      expect(fetchInactive).toHaveBeenCalledTimes(1);
      expect(refreshedRes.refreshed).toBe(true);
      expect(refreshedRes.config?.is_active).toBe(false);
      expect(refreshedRes.config?.category_name).toBe('미니파3');
      expect(
        evaluateKioskShortgameOperatingHours(refreshedRes.config, new Date('2026-12-23T01:00:00Z')).open
      ).toBe(false);

      // 2) 최신 조회가 네트워크 오류로 실패하거나 null을 반환하면 기존 shortgameConfig 캐시로 안전 폴백한다.
      const fetchErr = vi.fn().mockRejectedValue(new Error('network down'));
      const errRes = await resolveFreshKioskShortgameConfig(fetchErr, jungwonCfg);
      expect(fetchErr).toHaveBeenCalledTimes(1);
      expect(errRes.refreshed).toBe(false);
      expect(errRes.config).toEqual(jungwonCfg);

      const fetchNull = vi.fn().mockResolvedValue(null);
      const nullRes = await resolveFreshKioskShortgameConfig(fetchNull, {
        ...jungwonCfg,
        is_active: false,
      });
      expect(nullRes.refreshed).toBe(false);
      expect(nullRes.config?.is_active).toBe(false);
    });

    it('KioskMainDashboard 기본 폴백 메뉴도 WALK_IN_TICKET 매장명을 반영한다', () => {
      const dashSrc = readSrc('components/MainPage/KioskMainDashboard.tsx');
      expect(dashSrc).toContain('shortgameWalkInCategoryName');
    });
  });

  describe('[HIGH-04] 안면인식 미설정 신규 매장(S2899 Atom E3950) Fail-Closed 무회귀', () => {
    it('비-데모 실매장에서 meta.integration.face_terminal_yn 미설정은 false(Fail-Closed)로 판정한다', () => {
      expect(resolveKioskFaceTerminalEnabledFromMeta(null, false)).toBe(false);
      expect(resolveKioskFaceTerminalEnabledFromMeta({}, false)).toBe(false);
      expect(resolveKioskFaceTerminalEnabledFromMeta({ integration: {} }, false)).toBe(false);
      expect(
        resolveKioskFaceTerminalEnabledFromMeta({ integration: { face_terminal_yn: false } }, false)
      ).toBe(false);
      expect(
        resolveKioskFaceTerminalEnabledFromMeta({ integration: { face_terminal_yn: true } }, false)
      ).toBe(true);
    });

    it('타 매장 LM_STORE_INFO 캐시(face_terminal_yn=true)는 expectedStoreCd 불일치 시 S2899로 누수되지 않는다', () => {
      const storeMap = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
        removeItem: (k: string) => {
          storeMap.delete(k);
        },
      });
      try {
        localStorage.setItem(
          'LM_STORE_INFO',
          JSON.stringify({
            store_cd: 'S1000',
            meta_data: { integration: { face_terminal_yn: true } },
          })
        );
        expect(resolveKioskFaceTerminalEnabledFromMeta(undefined, false, 'S2899')).toBe(false);
        expect(resolveKioskFaceTerminalEnabledFromMeta(undefined, false, 'S1000')).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('데모 런타임에서는 기존과 동일하게 미설정 시 true 기본값을 보존한다', () => {
      expect(resolveKioskFaceTerminalEnabledFromMeta({}, true)).toBe(true);
      expect(
        resolveKioskFaceTerminalEnabledFromMeta({ integration: { face_terminal_yn: false } }, true)
      ).toBe(false);
    });

    it('KioskApp이 face_terminal_yn ?? true 대신 resolveKioskFaceTerminalEnabledFromMeta를 사용한다', () => {
      const appSrc = readSrc('KioskApp.tsx');
      expect(appSrc).toContain('resolveKioskFaceTerminalEnabledFromMeta');
      expect(appSrc).not.toContain('meta?.integration?.face_terminal_yn ?? true');
    });
  });
});
