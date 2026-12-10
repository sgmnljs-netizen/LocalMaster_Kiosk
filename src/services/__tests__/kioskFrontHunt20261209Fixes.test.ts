import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { api, maskAuthQueryForLog } from '../api';
import { shouldTransitionToReceiptAfterFulfillment } from '../../components/PaymentTerminal';
import {
  getPersistedAdminPinLockoutState,
  recordAdminPinFailure,
  resetAdminPinLockoutStateForTest,
} from '../../components/AdminPinModal';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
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
};

function setupNonDemoWindow() {
  (globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    location: {
      hostname: '127.0.0.1',
      port: '8000',
      origin: 'http://127.0.0.1:8000',
      search: '',
      href: 'http://127.0.0.1:8000/kiosk',
    },
    localStorage: mockLocalStorage,
  };
  storageMap.set('LM_STORE_CD', 'S_HUNT');
  storageMap.set('LM_API_URL', 'http://127.0.0.1:8000/api');
  storageMap.set('LM_KIOSK_TERMINAL_ID', 'KIOSK-HUNT-01');
}

describe('🎯 FrontHunter 2026-12-09 키오스크 확정 결함 회귀 스위트 (B-01, H-01~H-07, M-01~M-07)', () => {
  beforeEach(() => {
    storageMap.clear();
    setupNonDemoWindow();
    resetAdminPinLockoutStateForTest();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[H-01] allocateBay·processPaymentWebhook은 백엔드 200 커밋 성공 직후 localStorage 손상/QuotaExceeded가 발생해도 success=true를 보존해 오망취소를 차단한다', async () => {
    storageMap.set('LM_BAYS', '{CORRUPT_JSON');
    storageMap.set('LM_HOLD_RESERVATIONS', '{CORRUPT_JSON');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/store')) {
          return { ok: true, status: 200, json: async () => ({ store_cd: 'S_HUNT' }) };
        }
        if (url.includes('/v1/kiosk/allocate-bay')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              res_id: 'RES-H01-BAY',
              duration_min: 60,
              message: '배정 완료',
              hardware_success: true,
            }),
          };
        }
        if (url.includes('/v1/kiosk/payment-webhook')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, message: '결제 확정' }),
          };
        }
        if (url.includes('/v1/kiosk/release-bays')) {
          return { ok: true, status: 200, json: async () => ({ success: true }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      })
    );

    const allocRes = await api.allocateBay(5, 60, 'M1001', '홍길동', '010-1234-5678', undefined, 'CARD', 15000);
    expect(allocRes.success).toBe(true);
    expect(allocRes.res_id).toBe('RES-H01-BAY');

    const webhookRes = await api.processPaymentWebhook('HOLD-H01', 'APPR1234', 15000);
    expect(webhookRes.success).toBe(true);

    // releaseBays 역시 손상된 LM_BAYS에서도 예외 없이 종료해야 한다
    await expect(api.releaseBays([5])).resolves.toBeUndefined();
  });

  it('[H-06 & H-07] api.getMember는 console.log에 원문 전화번호·토큰을 노출하지 않고, 운영 온라인 조회 PII를 LM_MEMBERS에 누적하지 않는다', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/store')) {
          return { ok: true, status: 200, json: async () => ({ store_cd: 'S_HUNT' }) };
        }
        if (url.includes('/v1/kiosk/member')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              member_no: 'M9001',
              member_name: '김보안',
              hp: '010-9876-5432',
              total_point: 5000,
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      })
    );

    const member = await api.getMember('010-9876-5432');
    expect(member?.member_no).toBe('M9001');

    // H-06: 콘솔 로그에 원문 전화번호가 평문 노출되면 안 된다
    const allLogs = logSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(allLogs).not.toContain('9876-5432');
    expect(allLogs).not.toContain('98765432');

    // H-07: 운영(비데모) 온라인 조회 시 LM_MEMBERS에 비마스킹 PII가 저장되지 않아야 한다
    const storedMembers = storageMap.get('LM_MEMBERS') || '';
    expect(storedMembers).not.toContain('김보안');
    expect(storedMembers).not.toContain('010-9876-5432');
  });

  it('[M-01 / HIGH-1] getMiddlewareStatus는 4xx 인증오류는 무시하고 연속 3회 5xx/네트워크 오류 시에만 online=false로 전환한다', async () => {
    // 401/404 등 4xx는 하드웨어 미들웨어 장애로 오인 차단하면 안 된다
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ detail: 'unauthorized' }) })
    );
    expect((await api.getMiddlewareStatus()).online).toBe(true);
    expect((await api.getMiddlewareStatus()).online).toBe(true);
    expect((await api.getMiddlewareStatus()).online).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({ detail: 'down' }) })
    );
    const r1 = await api.getMiddlewareStatus();
    const r2 = await api.getMiddlewareStatus();
    const r3 = await api.getMiddlewareStatus();
    expect(r1.online).toBe(true);
    expect(r2.online).toBe(true);
    expect(r3.online).toBe(false);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ online: true, status: 'ONLINE' }) })
    );
    const recovered = await api.getMiddlewareStatus();
    expect(recovered.online).toBe(true);
  });

  it('[M-02] getLockers는 미존재 /v1/kiosk/lockers 404 요청을 보내지 않고 안전하게 로컬 캐시를 반환한다', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchSpy);
    storageMap.set('LM_LOCKERS', '{BAD_JSON');

    const lockers = await api.getLockers();
    expect(Array.isArray(lockers)).toBe(true);
    expect(lockers).toEqual([]);
    const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes('/v1/kiosk/lockers'))).toBe(false);
  });

  it('[B-01, H-04, H-06, H-07, M-07] 영수증 전환 가드·PIN 잠금 영속·로그 마스킹·PII 캐시 삭제·손상 캐시 getBays 방어 런타임 검증', async () => {
    // B-01: fulfillment false 시 PRINT_RECEIPT 전환 차단, true/undefined만 허용
    expect(shouldTransitionToReceiptAfterFulfillment(false)).toBe(false);
    expect(shouldTransitionToReceiptAfterFulfillment(true)).toBe(true);
    expect(shouldTransitionToReceiptAfterFulfillment(undefined)).toBe(true);

    // H-04: 5회 실패 즉시 30초 잠금 영속 + 재오픈 시 유지 + 만료 후 자동 해제
    const t0 = 1_700_000_000_000;
    for (let i = 1; i <= 4; i++) {
      const st = recordAdminPinFailure(t0 + i * 100);
      expect(st.failCount).toBe(i);
      expect(st.lockoutUntil).toBeNull();
    }
    const locked = recordAdminPinFailure(t0 + 500);
    expect(locked.failCount).toBe(5);
    expect(locked.lockoutUntil).toBe(t0 + 500 + 30000);
    // 모달 재오픈 시점(+5초): 잠금이 유지되어야 한다
    expect(getPersistedAdminPinLockoutState(t0 + 5500).lockoutUntil).toBe(t0 + 500 + 30000);
    // 만료 이후(+31초): 자동 초기화되어야 한다
    const expired = getPersistedAdminPinLockoutState(t0 + 31500);
    expect(expired.failCount).toBe(0);
    expect(expired.lockoutUntil).toBeNull();

    // H-06: 전화번호·QR토큰 마스킹 검증
    const maskedPhone = maskAuthQueryForLog('010-9876-5432');
    expect(maskedPhone).not.toContain('9876');
    expect(maskedPhone).toContain('PHONE(');
    const maskedQr = maskAuthQueryForLog('QR:SECRET-99887766');
    expect(maskedQr).not.toContain('SECRET-99887766');
    expect(maskedQr).toContain('QR(redacted');
    expect(maskAuthQueryForLog('')).toBe('(empty)');

    // H-07: 세션 리셋 시 LM_MEMBERS PII 캐시 삭제
    storageMap.set('LM_MEMBERS', JSON.stringify([{ member_no: 'M1', hp: '010-1111-2222' }]));
    api.clearLocalMemberPiiCache();
    expect(storageMap.has('LM_MEMBERS')).toBe(false);

    // M-07: 네트워크 장애 + 손상된 LM_BAYS 캐시에서 getBays가 예외 없이 빈 배열로 복구
    storageMap.set('LM_BAYS', '{BROKEN_JSON');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    const fallbackBays = await api.getBays();
    expect(Array.isArray(fallbackBays)).toBe(true);
  });

  it('[B-01, H-02~H-05, M-03~M-06] 핵심 컴포넌트 동시성 락·2PC 영수증 가드·PIN 잠금 영속·스택 zIndex·ESC 가드 정적/구조 계약 검증', () => {
    const readSrc = (rel: string) =>
      fs.readFileSync(path.resolve(process.cwd(), 'src', rel), 'utf-8');

    const paySrc = readSrc('components/PaymentTerminal.tsx');
    const appSrc = readSrc('KioskApp.tsx');
    const bottomBarSrc = readSrc('components/KioskBottomBar.tsx');
    const practiceSrc = readSrc('components/PracticeSelect.tsx');
    const pinSrc = readSrc('components/AdminPinModal.tsx');
    const memberAuthSrc = readSrc('components/MemberAuth.tsx');
    const memberRegisterSrc = readSrc('components/MemberRegister.tsx');
    const par3Src = readSrc('components/Par3Allocation.tsx');
    const dispenserSrc = readSrc('components/dispenser/DispenserFlowModal.tsx');
    const shopSrc = readSrc('components/ProductShop.tsx');

    // B-01 / MEDIUM-1: 0원·카드 결제 모두 completePaymentOnce 결과(false 차단) 확인 후 PRINT_RECEIPT 전환 및 실패 시 isReadyToPay 초기화
    expect(paySrc).toContain('shouldTransitionToReceiptAfterFulfillment');
    expect(paySrc).toContain('setIsReadyToPay(false);');
    expect(appSrc).toContain('return false;');
    expect(appSrc).toContain('if (isAllocatingRef.current) return;');

    // H-02: handleLockerPaymentTriggered 동기 ref 락 존재
    expect(appSrc).toContain('isLockerHoldingRef');

    // H-03 / MEDIUM-3: PracticeSelect confirm 선가드, handleReleaseAll 락 및 isConfirmedRef 복구
    expect(practiceSrc).toContain('if (isConfirmedRef.current || isLockingRef.current) return;');
    expect(practiceSrc).toContain('if (!isParentFlowConfirmed) {\n      isConfirmedRef.current = false;');

    // H-04 / LOW-1: AdminPinModal 잠금 상태 모듈 영속 + 만료 경합 방어 + verifyGenRef
    expect(pinSrc).toContain('persistedAdminPinLockout');
    expect(pinSrc).toContain('verifyGenRef');
    expect(pinSrc).toContain('persistedAdminPinLockout.lockoutUntil === lockoutUntil');

    // H-05 / HIGH-1 / HIGH-2: 단조 증가 Z-Index 계층 (BottomBar 99990 < Par3/Terms 99995 < Middleware 99998 < NetworkOffline 100000 < Admin 100005 < Inactivity 100050)
    expect(bottomBarSrc).toContain('zIndex: 99990');
    expect(par3Src).toContain('zIndex: 99995');
    expect(memberRegisterSrc).toContain('createPortal');
    expect(memberRegisterSrc).toContain('zIndex: 99995');
    expect(appSrc).toContain('!isNetworkOffline && isMiddlewareOffline && storeOperationMode !== \'BALL_DISPENSER\'');
    expect(appSrc).toContain('setIsMiddlewareOffline(isConnected ? !status.online : false);');
    expect(appSrc).toContain('isMiddlewareOffline && storeOperationMode !== \'BALL_DISPENSER\'');

    // H-06: MemberAuth 원문 QR 토큰 콘솔 평문 출력 제거
    expect(memberAuthSrc).not.toContain("console.log('[MemberAuth] Hardware QR/Barcode scanned:', scanned)");

    // M-03: KioskApp loadBays / syncMasterAndStoreInfo 시퀀스 가드
    expect(appSrc).toContain('loadBaysSeqRef');
    expect(appSrc).toContain('syncMasterSeqRef');

    // M-04: PaymentTerminal handleVerifyCoupon 동기 ref 락
    expect(paySrc).toContain('isVerifyingCouponRef');

    // M-05: ProductShop / PaymentTerminal Number.isFinite 가드 & safeMemberPoint 표시
    expect(shopSrc).toContain('Number.isFinite');
    expect(paySrc).toContain('safeMemberPoint.toLocaleString()');

    // M-06: DispenserFlowModal Escape 상위 오버레이 차단 가드
    expect(dispenserSrc).toContain('isForegroundBlocked');
  });
});
