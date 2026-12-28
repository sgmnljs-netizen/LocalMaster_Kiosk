import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  detectKioskStaffCallDomOverlays,
  resolveStaffCallFabBottomPx,
} from '../components/KioskStaffCallFab';
import { api, computeKioskWsReconnectDelayMs } from '../services/api';

describe('Night Patrol 2026-12-29 Kiosk Hardening (KSK-1 ~ KSK-6)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('KSK-1: KioskApp WS 핸들러는 catalog_update/display_category_update 수신 시 마스터 동기화 및 lm-kiosk-catalog-updated 이벤트를 발행하고 ProductShop이 수신한다', () => {
    const kioskAppSrc = readFileSync(resolve(__dirname, '../KioskApp.tsx'), 'utf-8');
    expect(kioskAppSrc).toContain("'catalog_update'");
    expect(kioskAppSrc).toContain("'display_category_update'");
    expect(kioskAppSrc).toContain("new CustomEvent('lm-kiosk-catalog-updated'");

    const productShopSrc = readFileSync(resolve(__dirname, '../components/ProductShop.tsx'), 'utf-8');
    expect(productShopSrc).toContain("window.addEventListener('lm-kiosk-catalog-updated'");
    expect(productShopSrc).toContain('catalogRefreshSeq');
    expect(productShopSrc).toContain('reconcileKioskCartWithProducts');
  });

  it('KSK-2 & KSK-3: KioskStaffCallFab은 하단 장바구니 도크 존재 시 오프셋을 상승시키고, 외부 모달 감지 및 !visible 시 body MutationObserver를 해제한다', () => {
    // 기존 2인자 호출 호환성 유지
    expect(resolveStaffCallFabBottomPx(false, false)).toBe(28);
    expect(resolveStaffCallFabBottomPx(false, true)).toBe(168);
    expect(resolveStaffCallFabBottomPx(true, false)).toBe(122);
    // 하단 장바구니 도크 존재 시 결제 버튼·전체 비우기 회피 오프셋 (동적 dockClearancePx 반영)
    expect(resolveStaffCallFabBottomPx(true, false, true)).toBe(250);
    expect(resolveStaffCallFabBottomPx(false, false, true)).toBe(168);
    expect(resolveStaffCallFabBottomPx(true, false, true, 405)).toBe(405);
    expect(resolveStaffCallFabBottomPx(true, false, true, 180)).toBe(250);

    // DOM 오버레이 감지 단위 테스트 (mock Document)
    const mockDocWithModal = {
      querySelector: (selector: string) => {
        if (selector.includes('aria-modal="true"')) return {} as Element;
        return null;
      },
    } as unknown as Document;
    expect(detectKioskStaffCallDomOverlays(mockDocWithModal)).toEqual({
      isKeyboardOpen: false,
      hasExternalModal: true,
      hasBottomActionDock: false,
      dockClearancePx: 0,
    });

    const mockDocWithDock = {
      querySelector: (selector: string) => {
        if (selector.includes('retail-cart-dock')) return {} as Element;
        return null;
      },
    } as unknown as Document;
    expect(detectKioskStaffCallDomOverlays(mockDocWithDock)).toEqual({
      isKeyboardOpen: false,
      hasExternalModal: false,
      hasBottomActionDock: true,
      dockClearancePx: 0,
    });

    // KioskApp, KioskStaffCallFab, api.ts, Par3Allocation NP-09 소스 가드
    const kioskAppSrc = readFileSync(resolve(__dirname, '../KioskApp.tsx'), 'utf-8');
    expect(kioskAppSrc).toContain("step !== 'ASSET_SELECT'");
    expect(kioskAppSrc).toContain('!showCompanionModal');
    expect(kioskAppSrc).toContain('feedbackCountdown === null');

    const fabSrc = readFileSync(resolve(__dirname, '../components/KioskStaffCallFab.tsx'), 'utf-8');
    expect(fabSrc).toContain("if (!visible || typeof document === 'undefined')");
    expect(fabSrc).toContain('requestAnimationFrame');
    expect(fabSrc).toContain('getBoundingClientRect');
    expect(fabSrc).toContain('(hasExternalModal || isKeyboardOpen) && isModalOpen');

    const apiSrc = readFileSync(resolve(__dirname, '../services/api.ts'), 'utf-8');
    expect(apiSrc).toContain('if (this.ws !== socket)');
    expect(apiSrc).toContain('staleWs.onclose = null;');
    expect(apiSrc).toContain('this.ws1008RetryCount = 0;');

    const par3AllSrc = readFileSync(resolve(__dirname, '../components/Par3Allocation.tsx'), 'utf-8');
    expect((par3AllSrc.match(/role="dialog"/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it('KSK-4: MemberAuth 및 Par3Allocation 터치 버튼에 Windows 1x 잔존 scale(1)이 없고 onPointerCancel/onMouseLeave가 transform을 none으로 복원한다', () => {
    const memberAuthSrc = readFileSync(resolve(__dirname, '../components/MemberAuth.tsx'), 'utf-8');
    expect(memberAuthSrc).not.toContain("style.transform = 'scale(1)'");
    expect(memberAuthSrc).toContain("e.currentTarget.style.transform = 'none'");

    const par3Src = readFileSync(resolve(__dirname, '../components/Par3Allocation.tsx'), 'utf-8');
    expect(par3Src).not.toContain("style.transform = 'scale(1)'");
    expect(par3Src).toContain('role="dialog"');
    expect(par3Src).toContain('onPointerCancel');
  });

  it('KSK-5: WebSocket 종료 코드 1008 시 영구 중단 대신 30s→60s 저주파 백오프로 자동 복구하고 일반 종료는 3s를 유지한다', () => {
    expect(computeKioskWsReconnectDelayMs(1006, 0)).toBe(3000);
    expect(computeKioskWsReconnectDelayMs(1000, 3)).toBe(3000);
    expect(computeKioskWsReconnectDelayMs(1008, 0)).toBe(30000);
    expect(computeKioskWsReconnectDelayMs(1008, 1)).toBe(60000);
    expect(computeKioskWsReconnectDelayMs(1008, 5)).toBe(60000);
  });

  it('KSK-6: verifyAdminPin/verifyCoupon/registerSerialCoupon/preoccupyPar3는 dict/array detail을 [object Object] 없이 안전 추출한다', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ detail: { code: 'PIN_ERR', message: '관리자 PIN이 일치하지 않습니다.' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const pinRes = await api.verifyAdminPin('0000');
    expect(pinRes.valid).toBe(false);
    expect(pinRes.message).toBe('관리자 PIN이 일치하지 않습니다.');
    expect(pinRes.message).not.toContain('[object Object]');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ detail: [{ loc: ['body', 'serial_code'], msg: '유효하지 않은 시리얼 코드' }] }),
        { status: 422, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await expect(api.registerSerialCoupon('BAD-CODE', 'M001')).rejects.toThrow(
      '유효하지 않은 시리얼 코드'
    );
  });
});
