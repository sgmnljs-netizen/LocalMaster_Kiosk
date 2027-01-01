import { readFileSync } from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Product } from '../services/api';
import { resolveKioskWalkinPackageBayDurationMin } from '../utils/kioskShortgameUtils';

const readSrc = (rel: string): string =>
  readFileSync(path.resolve(process.cwd(), 'src', rel), 'utf-8');

describe('Kiosk Pre-Deploy QA Fixes (2026-12-20: H-01~H-04, M-01~M-04)', () => {
  let storageMap: Map<string, string>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    storageMap = new Map<string, string>();
    originalFetch = globalThis.fetch;
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
      setItem: (k: string, v: string) => {
        storageMap.set(k, String(v));
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
      clear: () => {
        storageMap.clear();
      },
      get length() {
        return storageMap.size;
      },
      key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
  });

  it('[H-01] resolveKioskWalkinPackageBayDurationMin은 마감 단축 승인(duration_min > 0)을 bundle_items 원래 시간보다 우선 존중한다', () => {
    const wayAPkg: Product = {
      prod_cd: 'PKG-WALKIN-90',
      prod_nm: '일일타석 90분 + 숏게임 9홀 패키지',
      standard_price: 30000,
      sale_price: 28000,
      logic_type: 'COMPLEX',
      duration_min: 0,
      allow_guest_package_walkin: true,
      meta_data: { allow_guest_package_walkin: true },
      bundle_items: [
        {
          child_prod_cd: 'DAY-90',
          prod_nm: '일일타석 90분',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 90,
          child_access_rules: { allowed_categories: ['BAY'] },
        },
        {
          child_prod_cd: 'SG-9H',
          prod_nm: '숏게임 9홀',
          logic_type: 'DAILY',
          quantity: 1,
          child_duration_min: 60,
          child_access_rules: { allowed_categories: ['PAR3'] },
        },
      ],
    };

    // 기본(duration_min=0)일 때는 BAY 하위 상품 시간(90분) 추출 유지
    expect(resolveKioskWalkinPackageBayDurationMin(wayAPkg, 60)).toBe(90);

    // 영업 마감 단축 승인 후 { ...prod, duration_min: 40 } 전달 시 반드시 40분 반환
    const truncatedPkg: Product = { ...wayAPkg, duration_min: 40 };
    expect(resolveKioskWalkinPackageBayDurationMin(truncatedPkg, 60)).toBe(40);
  });

  it('[H-02] ProductShop 경고 모달은 KioskBottomBar(99990) 위이자 MaintenanceOverlay(99997)/AdminPin(100005) 아래 zIndex(99995)를 사용한다', () => {
    const src = readSrc('components/ProductShop.tsx');
    const portalIdx = src.indexOf('{warningMessage && (() => {');
    expect(portalIdx).toBeGreaterThan(-1);
    const portalBlock = src.slice(portalIdx, portalIdx + 1400);
    expect(portalBlock).not.toContain('zIndex: 100020');
    const zMatch = portalBlock.match(/zIndex:\s*(\d+)/);
    expect(zMatch).not.toBeNull();
    const zVal = Number(zMatch![1]);
    expect(zVal).toBeGreaterThan(99990);
    expect(zVal).toBeLessThan(99997);
  });

  it('[H-03] cancelHoldReservation은 운영 모드에서 서버 취소 실패(500/네트워크 오류) 시 success: false를 반환한다', async () => {
    // 1) HTTP 500 실패 시 false 반환
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: 'DB lock error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json', 'X-No-Retry': '1' },
      })
    );
    const res500 = await api.cancelHoldReservation('RES_LOCKER_20261220_01');
    expect(res500.success).toBe(false);

    // 2) 네트워크 예외 시 false 반환
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down'));
    const resNet = await api.cancelHoldReservation('RES_LOCKER_20261220_02');
    expect(resNet.success).toBe(false);

    // 3) 로컬 전용 Edge ID(R-HOLD-...)는 정상 로컬 정리 성공 유지
    const resLocal = await api.cancelHoldReservation('R-HOLD-12345');
    expect(resLocal.success).toBe(true);
  });

  it('[H-04] issueDispenserPass는 X-Idempotency-Key 헤더와 AbortSignal 타임아웃을 첨부한다', async () => {
    let capturedHeaders: Record<string, string> = {};
    let capturedSignal: AbortSignal | null | undefined;
    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      capturedSignal = init?.signal;
      return Promise.resolve(
        new Response(JSON.stringify({ success: true, issued_count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    const res = await api.issueDispenserPass('M001', 101);
    expect(res.success).toBe(true);
    const idemKey =
      capturedHeaders['X-Idempotency-Key'] || capturedHeaders['x-idempotency-key'] || '';
    expect(idemKey.length).toBeGreaterThan(8);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
  });

  it('[M-01] KioskBottomBar는 completedAllocationInfo·errorMasterCard 시 숨겨지고, 오버레이 3종 zIndex는 99995로 통일된다', () => {
    const appSrc = readSrc('KioskApp.tsx');
    const hiddenIdx = appSrc.lastIndexOf('const isBottomBarHidden =');
    const barIdx = appSrc.lastIndexOf('<KioskBottomBar');
    expect(hiddenIdx).toBeGreaterThan(-1);
    expect(barIdx).toBeGreaterThan(hiddenIdx);
    const hiddenBlock = appSrc.slice(hiddenIdx, hiddenIdx + 450);
    expect(hiddenBlock).toContain('Boolean(completedAllocationInfo)');
    expect(hiddenBlock).toContain('Boolean(errorMasterCard)');
    expect(appSrc.slice(barIdx, barIdx + 200)).toContain('hidden={isBottomBarHidden}');

    const errCardIdx = appSrc.indexOf('data-testid="error-master-card-overlay"');
    expect(appSrc.slice(errCardIdx, errCardIdx + 300)).toContain('zIndex: 99995');

    const allocSrc = readSrc('components/AllocationCompleteModal.tsx');
    expect(allocSrc).toContain('zIndex: 99995');

    const sgSrc = readSrc('components/ShortgameWalkinKiosk.tsx');
    const authOverlayIdx = sgSrc.indexOf('{showAuthModal && (');
    expect(sgSrc.slice(authOverlayIdx, authOverlayIdx + 350)).toContain('zIndex: 99995');
  });

  it('[M-02] PaymentTerminal 화면 영수증은 서브 TID를 우선 표출하고 0원 비타석 건에 60분/null번 타석을 하드코딩하지 않는다', () => {
    const src = readSrc('components/PaymentTerminal.tsx');
    const receiptIdx = src.indexOf('className="receipt-paper"');
    expect(receiptIdx).toBeGreaterThan(-1);
    const receiptSection = src.slice(receiptIdx, receiptIdx + 6500);
    expect(receiptSection).toContain('activeTerminalId');
    expect(receiptSection).not.toContain('즉시 입실 (60분 이용)');
  });

  it('[M-03] releaseOrphanedLocks는 로컬 LM_BAYS가 비어 있어도 서버에서 본인 terminal_id 선점 타석을 조회해 해제한다', async () => {
    storageMap.set('LM_BAYS', JSON.stringify([]));
    storageMap.set('LM_KIOSK_TERMINAL_ID', 'KIOSK-QA-99');

    const releasePayloads: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/health') || url.includes('/store-info')) {
        return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
      }
      if (url.includes('/bays/release')) {
        releasePayloads.push(JSON.parse(String(init?.body || '{}')));
        return Promise.resolve(new Response(JSON.stringify({ released: [7] }), { status: 200 }));
      }
      if (url.includes('/bays/')) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { bay_no: 7, status: 'PRE_OCCUPIED', lock_terminal_id: 'KIOSK-QA-99' },
              { bay_no: 8, status: 'PRE_OCCUPIED', lock_terminal_id: 'OTHER-KIOSK' },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });

    const released = await api.releaseOrphanedLocks('KIOSK-QA-99');
    expect(released).toContain(7);
    expect(released).not.toContain(8);
    expect(releasePayloads.length).toBe(1);
    expect(releasePayloads[0].bay_nos).toEqual([7]);
  });

  it('[M-04] resolveKioskFaceTerminalIp는 POS 전용 단말 오폴백·하드코딩 IP·스토리지 예외를 차단하고 DispenserFlowModal isForegroundBlocked를 완비한다', () => {
    // 1) POS 전용 단말만 있을 때 포스 IP로 오폴백하지 않고 '' 반환
    const posOnlyIp = api.resolveKioskFaceTerminalIp({
      integration: {
        face_terminals: [
          { id: 'ft-pos-1', name: '프론트 데스크 단말기', role: 'POS', ip: '10.0.0.5', is_active: true },
        ],
      },
    });
    expect(posOnlyIp).toBe('');
    expect(storageMap.get('face_terminal_ip')).toBeUndefined();

    // 2) localStorage SecurityError 발생 시에도 크래시 없이 '' 반환 (192.168.45.16 하드코딩 제거)
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('Blocked', 'SecurityError');
      },
      removeItem: () => {},
      clear: () => {},
      length: 0,
      key: () => null,
    });
    expect(() => api.resolveKioskFaceTerminalIp({})).not.toThrow();
    expect(api.resolveKioskFaceTerminalIp({})).toBe('');

    // 3) DispenserFlowModal 및 ProductShop isForegroundBlocked 상위 오버레이 완비 확인
    const appSrc = readSrc('KioskApp.tsx');
    const dispIdx = appSrc.indexOf('<DispenserFlowModal');
    const dispBlock = appSrc.slice(dispIdx, dispIdx + 1200);
    expect(dispBlock).toContain('settings.isMaintenanceMode');
    expect(dispBlock).toContain('isNetworkOffline');
    expect(dispBlock).toContain('errorMasterCard');
    expect(dispBlock).toContain('paymentRetryStatus.active');
    expect(dispBlock).toContain('isParkingPopupOpen');

    const shopVarIdx = appSrc.indexOf('const isProductShopForegroundBlocked =');
    const shopBlock = appSrc.slice(shopVarIdx, shopVarIdx + 600);
    expect(shopBlock).toContain('errorMasterCard');
    expect(shopBlock).toContain('paymentRetryStatus.active');
    expect(shopBlock).toContain('isParkingPopupOpen');
    expect(appSrc).toContain('isForegroundBlocked={isProductShopForegroundBlocked}');
  });
});
