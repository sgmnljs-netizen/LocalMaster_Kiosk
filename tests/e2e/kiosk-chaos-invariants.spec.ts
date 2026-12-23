import { test, expect } from '@playwright/test';
import { execSync } from 'child_process';
import * as path from 'path';
import { attachKioskSentinel } from './chaos-sentinel';

const DB_PATH = path.resolve(process.cwd(), '../LocalMaster_Backend/local_master.db');

function resetChaosBay(bayNo: number): void {
  try {
    const sql = `
      PRAGMA busy_timeout = 5000;
      UPDATE bays SET status = 'AVAILABLE', current_member_no = NULL, lock_terminal_id = NULL, lock_expired_at = NULL, prepare_started_at = NULL, prepare_expired_at = NULL, start_time = NULL, end_time = NULL WHERE bay_no = ${bayNo};
    `
      .replace(/\n/g, ' ')
      .trim();
    execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "${sql}"`);
  } catch (err) {
    console.warn(`[Kiosk Chaos] Failed resetting bay ${bayNo}:`, err);
  }
}

/**
 * LocalMaster_Kiosk 1080x1920 Portrait Runtime Chaos & Invariant QA Suite
 *
 * Verifies real touch-kiosk runtime invariants:
 *   K1. 1080x1920 Portrait Clipping / Touch Occlusion / Console / HTTP 4xx-5xx Zero-Tolerance Sweep
 *   K2. Rapid 3-Tap Burst Deduplication on Bay Selection (/bays/preoccupy <= 1)
 *   K3. Preoccupy Abandonment Leak Guard (cancelling releases bay lock & clears DB lock_terminal_id)
 *   K4. Backend 409 Conflict & 500 Fault Injection Resilience on Bay Preoccupy
 *   K5. Backend 503 Fault Injection Resilience on Member Auth Keypad Lookup (no permanent button lock)
 */
test.describe('Kiosk Runtime Chaos & Invariant Suite (1080x1920)', () => {
  test.beforeEach(async ({ page, context }) => {
    await context.clearCookies();
    await page.addInitScript(() => {
      try {
        window.localStorage.clear();
        window.sessionStorage.clear();
        window.localStorage.setItem('LM_STORE_CD', 'H01-SE-001');
      } catch {
        // ignore sandbox storage error
      }
    });
  });

  test('K1. 1080x1920 전 주요 퍼널 하단 잘림·터치 가림·에러 0건 스캔', async ({ page }) => {
    const sentinel = attachKioskSentinel(page);
    try {
      // 1. Intro Screen
      await page.goto('/');
      await expect(page.locator('text=화면을 터치하여 시작하세요')).toBeVisible({ timeout: 10000 });
      await sentinel.assertKioskViewportFit('Kiosk Intro Screen');

      // 2. Main Dashboard
      await page.locator('text=화면을 터치하여 시작하세요').click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
      await page.waitForTimeout(400);
      await sentinel.assertKioskViewportFit('Kiosk Main Dashboard');

      // 3. Practice Bay Map (1F / 2F)
      await page.locator('text=/(연습)?타석 배정/').first().click();
      await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });
      await page.waitForTimeout(400);
      await sentinel.assertKioskViewportFit('Kiosk Practice Map (1F)');

      const backBtn = page
        .locator('button:has-text("처음으로")')
        .or(page.locator('button:has-text("이전 단계")'))
        .or(page.locator('button:has-text("이전으로")'));
      await backBtn.first().click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });

      // 4. Member Quick Signup
      await page.locator('text=회원가입').first().click();
      await expect(page.getByRole('heading', { name: /신규 회원가입/ })).toBeVisible({ timeout: 5000 });
      await page.waitForTimeout(400);
      await sentinel.assertKioskViewportFit('Kiosk Quick Signup');

      const cancelBtn = page.locator('button:has-text("취소")').first();
      await cancelBtn.click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });

      // 5. Product Shop Screen (guest-accessible direct entry)
      await page.locator('text=회원권/상품 구매').first().click();
      await page.waitForTimeout(500);
      await sentinel.assertKioskViewportFit('Kiosk Product Shop');

      await backBtn.first().click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });

      // 6. Member Auth Screen (Check-in entry)
      await page.locator('text=예약 타석 체크인').first().click();
      await expect(page.getByRole('heading', { name: /회원\s*(본인\s*)?인증/ })).toBeVisible({ timeout: 5000 });
      await page.waitForTimeout(400);
      await sentinel.assertKioskViewportFit('Kiosk Member Auth');

      const keypadTab = page.locator('button:has-text("전화번호")').first();
      if (await keypadTab.isVisible({ timeout: 2000 }).catch(() => false)) {
        await keypadTab.click();
        await page.waitForTimeout(300);
        await sentinel.assertKioskViewportFit('Kiosk Member Auth Phone Keypad');
      }

      const backAuth = page.locator('button:has-text("돌아가기")').first();
      if (await backAuth.isVisible().catch(() => false)) {
        await backAuth.click();
      }

      sentinel.assertClean('K1 Full 1080x1920 Portrait Sweep');
    } finally {
      sentinel.dispose();
    }
  });

  test('K2. 타석 카드 3연타(50ms Burst) 시 /bays/preoccupy 중복 선점 차단 검증', async ({ page }) => {
    resetChaosBay(15);
    const sentinel = attachKioskSentinel(page);
    let preoccupyCalls = 0;

    try {
      await page.route(/\/bays\/preoccupy(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'POST') {
          preoccupyCalls += 1;
          await new Promise((r) => setTimeout(r, 800));
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ status: 'ok', bay_nos: [15] }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto('/');
      await page.locator('text=화면을 터치하여 시작하세요').click();
      await page.waitForTimeout(380);
      await page.locator('text=/(연습)?타석 배정/').first().click();
      await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });

      const bayTile15 = page.locator('span:text-is("15")').first();
      await expect(bayTile15).toBeVisible({ timeout: 5000 });

      // Rapid 3-tap burst on bay 15
      await bayTile15.click();
      await page.waitForTimeout(50);
      await bayTile15.click({ force: true }).catch(() => {});
      await page.waitForTimeout(50);
      await bayTile15.click({ force: true }).catch(() => {});

      await page.waitForTimeout(1200);

      expect(
        preoccupyCalls,
        `Double-preoccupy defect: 3 rapid taps triggered ${preoccupyCalls} /bays/preoccupy POST calls (expected <= 1)!`,
      ).toBeLessThanOrEqual(1);

      sentinel.assertClean('K2 Bay 3-Tap Preoccupy Deduplication');
    } finally {
      sentinel.dispose();
      resetChaosBay(15);
    }
  });

  test('K3. 타석 선점 중도 이탈 시 선점 해제(/bays/release) 및 DB 유령 잠금 0건 검증', async ({ page }) => {
    resetChaosBay(15);
    const sentinel = attachKioskSentinel(page);

    try {
      await page.goto('/');
      await page.locator('text=화면을 터치하여 시작하세요').click();
      await page.waitForTimeout(380);
      await page.locator('text=/(연습)?타석 배정/').first().click();
      await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });

      const bayTile15 = page.locator('span:text-is("15")').first();
      await expect(bayTile15).toBeVisible({ timeout: 5000 });
      await bayTile15.click();

      // Wait for next step (decision modal or member auth)
      await expect(
        page
          .locator('text=배정 방식을 선택해 주세요')
          .or(page.getByRole('heading', { name: /회원\s*(본인\s*)?인증/ })),
      ).toBeVisible({ timeout: 5000 });

      sentinel.clearMutations();

      // Abandon immediately via decision modal close button or auth cancel/back button
      const decisionCloseBtn = page.getByTestId('practice-decision-close-btn');
      const abandonBtn = (await decisionCloseBtn.isVisible().catch(() => false))
        ? decisionCloseBtn
        : page
            .locator('button:has-text("돌아가기")')
            .or(page.locator('button:has-text("취소")'))
            .or(page.locator('button:has-text("닫기")'))
            .first();
      await expect(abandonBtn).toBeVisible({ timeout: 5000 });
      await abandonBtn.click();
      await page.waitForTimeout(1000);

      // Verify DB lock_terminal_id was released cleanly (Zero Ghost Lock)
      const lockHolder = execSync(
        `sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "SELECT COALESCE(lock_terminal_id, '') FROM bays WHERE bay_no = 15;"`,
      )
        .toString()
        .trim();

      expect(
        lockHolder,
        `Bay preoccupy leak defect: bay 15 remained locked by "${lockHolder}" after user abandoned flow!`,
      ).toBe('');

      sentinel.assertClean('K3 Preoccupy Abandonment Leak Guard');
    } finally {
      sentinel.dispose();
      resetChaosBay(15);
    }
  });

  test('K4. 타석 선점 409 충돌 & 500 장애 주입 시 먹통 방지 및 복원력 검증', async ({ page }) => {
    resetChaosBay(15);
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/bays\/preoccupy/i, statuses: [409, 500] }],
      allowedConsolePatterns: [/409|500|preoccupy|선점/i],
    });

    try {
      let attempt = 0;
      await page.route(/\/bays\/preoccupy(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'POST') {
          attempt += 1;
          if (attempt === 1) {
            await route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({ detail: '이미 다른 고객님이 선택 중인 타석입니다.' }),
            });
            return;
          }
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ detail: 'Simulated chaos 500 preoccupy error' }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto('/');
      await page.locator('text=화면을 터치하여 시작하세요').click();
      await page.waitForTimeout(380);
      await page.locator('text=/(연습)?타석 배정/').first().click();
      await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });

      const bayTile15 = page.locator('span:text-is("15")').first();
      await expect(bayTile15).toBeVisible({ timeout: 5000 });

      // 1st click -> 409 conflict
      await bayTile15.click();
      await page.waitForTimeout(700);
      await sentinel.assertKioskViewportFit('Kiosk Practice Map after 409 Preoccupy');

      // Dismiss alert modal if present
      const okBtn = page.locator('button:has-text("확인")').last();
      if (await okBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        await okBtn.click();
        await page.waitForTimeout(300);
      }

      // 2nd click -> 500 fault: fetchWithPaymentRetry retries (1s+2s+4s) then clears overlay; UI must remain interactive
      await bayTile15.click();
      const backHome = page
        .locator('button:has-text("처음으로")')
        .or(page.locator('button:has-text("이전 단계")'))
        .or(page.locator('button:has-text("이전으로")'))
        .first();
      await expect(backHome).toBeVisible({ timeout: 12000 });
      if (await okBtn.isVisible({ timeout: 500 }).catch(() => false)) {
        await okBtn.click();
        await page.waitForTimeout(300);
      }
      await backHome.click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });

      sentinel.assertClean('K4 Preoccupy 409 & 500 Fault Resilience');
    } finally {
      sentinel.dispose();
      resetChaosBay(15);
    }
  });

  test('K5. 회원 조회 API 503 장애 주입 시 키패드 영구 잠금 차단 & 복구 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/kiosk\/member/i, statuses: [503] }],
      allowedConsolePatterns: [/503|Service Unavailable|member/i],
    });

    try {
      await page.route(/\/v1\/kiosk\/device-settings(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'GET') {
          const response = await route.fetch();
          const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
          const prevSettings =
            json.settings && typeof json.settings === 'object'
              ? (json.settings as Record<string, unknown>)
              : {};
          const prevAuth =
            prevSettings.authMethods && typeof prevSettings.authMethods === 'object'
              ? (prevSettings.authMethods as Record<string, unknown>)
              : {};
          await route.fulfill({
            response,
            json: {
              ...json,
              settings: {
                ...prevSettings,
                authMethods: {
                  ...prevAuth,
                  PHONE_KEYPAD: true,
                },
              },
            },
          });
          return;
        }
        await route.continue();
      });

      await page.route(/\/v1\/kiosk\/member(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'GET') {
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ detail: 'Simulated chaos 503 backend unavailable' }),
          });
          return;
        }
        await route.continue();
      });

      await page.goto('/');
      await page.locator('text=화면을 터치하여 시작하세요').click();
      await page.waitForTimeout(380);
      await page.locator('text=예약 타석 체크인').first().click();

      const keypadTab = page.locator('button:has-text("전화번호")').first();
      await expect(keypadTab).toBeVisible({ timeout: 5000 });
      await keypadTab.click();

      for (const digit of '01012345678'.split('')) {
        await page.locator(`button.kiosk-signup-num-key:text-is("${digit}")`).first().click();
      }

      const submitBtn = page.locator('button:has-text("회원 조회하기")').first();
      if (await submitBtn.isVisible({ timeout: 500 }).catch(() => false)) {
        if (await submitBtn.isEnabled().catch(() => false)) {
          await submitBtn.click().catch(() => {});
        }
      }

      await page.waitForTimeout(1000);

      // Must NOT misclassify 503 as "unregistered member"
      const misclassifiedNotFound = page.locator('text=/등록되지 않은 모바일 회원/');
      await expect(
        misclassifiedNotFound,
        'Error propagation defect: HTTP 503 was misreported as "unregistered member"!',
      ).toBeHidden();

      // Keypad & Back button must remain interactive (no stuck loading lock)
      const backBtn = page.locator('button:has-text("돌아가기")').first();
      await expect(backBtn).toBeVisible({ timeout: 5000 });
      await expect(backBtn).toBeEnabled();
      await backBtn.click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });

      sentinel.assertClean('K5 Member Lookup 503 Fault Resilience');
    } finally {
      sentinel.dispose();
    }
  });
});
