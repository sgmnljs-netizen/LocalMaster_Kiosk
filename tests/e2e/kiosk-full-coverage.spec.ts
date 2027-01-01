import { test, expect, type Page } from '@playwright/test';
import { execSync } from 'child_process';
import path from 'path';
import { attachKioskSentinel } from './chaos-sentinel';

const DB_PATH = path.resolve(process.cwd(), '../LocalMaster_Backend/local_master.db');

function runSql(sql: string): string {
  return execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "${sql.replace(/\n/g, ' ').trim()}"`)
    .toString()
    .trim();
}

function parseMetaObj(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {};
}

function resetFullCoverageBays(): void {
  try {
    runSql(`
      PRAGMA busy_timeout = 5000;
      DELETE FROM reservation_master WHERE res_id LIKE 'KSK_FC_%' OR (resource_type = 'BAY' AND resource_no IN ('11', '12', '13', '16', '17'));
      DELETE FROM checkin_master WHERE res_id LIKE 'KSK_FC_%' OR resource_no IN ('11', '12', '13', '16', '17');
      UPDATE usage_master SET status_cd = 'FINISHED' WHERE facility_type = 'BAY' AND facility_no IN (11, 12, 13, 16, 17) AND status_cd IN ('RUN', 'ACTIVE', 'IN_USE');
      UPDATE bays SET status = 'AVAILABLE', current_member_no = NULL, member_name = NULL, lock_terminal_id = NULL, lock_expired_at = NULL, prepare_started_at = NULL, prepare_expired_at = NULL, start_time = NULL, end_time = NULL WHERE bay_no IN (11, 12, 13, 16, 17);
      INSERT OR REPLACE INTO members (id, member_no, store_cd, member_name, hp, grade_id, status_cd, total_point, unpaid_amt, is_group_leader, privacy_agree_yn, marketing_agree_yn, face_auth_yn, finger_auth_yn, use_yn) VALUES ('MEM-M260501', 'M260501', 'H01-SE-001', '김골프', '010-1234-5678', 'MANAGER', '10', 0, 0, 0, 'Y', 'Y', 'N', 'N', 'Y');
      INSERT OR REPLACE INTO member_items (item_id, member_id, store_cd, product_id, product_nm, sub_type, start_dt, end_dt, total_count, rem_count, purchase_dt, status, deleted_at) VALUES (99901, 'MEM-M260501', 'H01-SE-001', 'M002', '프리미엄 6개월', 'PERIOD', '2026-01-01', '2029-12-31', 0, 0, '20260101', 'ACTIVE', 0);
      UPDATE store_info SET close_time = '05:00', meta_data = json_set(COALESCE(meta_data, '{}'), '$.break_start', '', '$.break_end', '', '$.operation.break_start', '', '$.operation.break_end', '') WHERE store_cd = 'H01-SE-001';
    `);
  } catch (err) {
    console.warn('[FullCoverage] DB reset warning:', err);
  }
}

async function enableDeviceSettingsRoute(
  page: Page,
  extraSettings: Record<string, unknown> = {}
): Promise<void> {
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
            ...extraSettings,
            authMethods: {
              ...prevAuth,
              PHONE_KEYPAD: true,
              FACE: true,
            },
          },
        },
      });
      return;
    }
    await route.continue();
  });
}

async function enterDashboard(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const introText = page.locator('text=화면을 터치하여 시작하세요');
  if (await introText.isVisible({ timeout: 8000 }).catch(() => false)) {
    await introText.click();
    await page.waitForTimeout(380);
  }
  await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 10000 });
}

async function authenticateWithKeypad(page: Page, phone: string = '01012345678'): Promise<void> {
  const keypadTab = page.locator('button:has-text("전화번호")').first();
  await keypadTab.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await keypadTab.isVisible().catch(() => false)) {
    await keypadTab.click();
    await page.waitForTimeout(150);
  }
  for (const ch of phone.split('')) {
    await page.locator(`button.kiosk-signup-num-key:text-is("${ch}")`).first().click();
  }
  const submitBtn = page.getByRole('button', { name: '회원 조회하기' }).first();
  await submitBtn.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
  if (await submitBtn.isVisible().catch(() => false)) {
    if (await submitBtn.isEnabled().catch(() => false)) {
      await submitBtn.click({ force: true }).catch(() => {});
    }
  }
  const candidateBtn = page
    .locator('button:has-text("M260501")')
    .or(page.locator('button:has-text("김*프")'))
    .first();
  try {
    await candidateBtn.waitFor({ state: 'visible', timeout: 3000 });
    await candidateBtn.click();
  } catch {
    // 단일 회원 매칭 시 후보 모달 생략
  }
  const confirmModalBtn = page.locator('button:has-text("예, 맞습니다!")').first();
  try {
    await confirmModalBtn.waitFor({ state: 'visible', timeout: 1500 });
    await confirmModalBtn.click();
  } catch {
    // 확인 모달 생략 설정
  }
}

test.describe('Layer 3: 키오스크 미커버 전 기능 풀 커버리지 E2E (F1 ~ F10)', () => {
  test.beforeAll(() => {
    resetFullCoverageBays();
  });

  test.afterAll(() => {
    resetFullCoverageBays();
  });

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
    await enableDeviceSettingsRoute(page);
  });

  test('F1. 동반자 다중 타석 배정 모드 선택·모달 진입 및 이탈 시 유령락 0건 검증', async ({ page }) => {
    resetFullCoverageBays();
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/v1\/kiosk\/member/i, statuses: [409] }],
      allowedConsolePatterns: [/409/i],
    });
    try {
      // 16·17번 타석에 동반자 배정 허용 플래그 주입
      await page.route(/\/api\/bays\/?(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'GET') {
          const response = await route.fetch();
          const list = (await response.json().catch(() => [])) as Array<Record<string, unknown>>;
          const patched = Array.isArray(list)
            ? list.map((b) =>
                Number(b.bay_no) === 16 || Number(b.bay_no) === 17
                  ? { ...b, allow_companion: true }
                  : b
              )
            : list;
          await route.fulfill({ response, json: patched });
          return;
        }
        await route.continue();
      });

      await enterDashboard(page);
      await page.locator('text=/(연습)?타석 배정/').first().click();
      await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });

      const companionModeBtn = page.locator('button:has-text("동반자 다중 배정")').first();
      await expect(companionModeBtn).toBeVisible({ timeout: 5000 });
      await companionModeBtn.click();

      // 16번, 17번 2석 다중 선택 (상단 현황판이 아닌 타석 그리드 타일 클릭)
      await page.locator('span:text-is("16")').last().click();
      await page.waitForTimeout(250);
      await page.locator('span:text-is("17")').last().click();
      await page.waitForTimeout(300);
      await sentinel.assertKioskViewportFit('F1 Practice Map Group Selection Bar');

      // 하단 선택 바의 확정 버튼(선택 초기화 옆 버튼) 클릭 -> 동반자 설정(인증 후 CompanionSetupModal) 진입
      const proceedBtn = page.locator('button:has-text("선택 초기화") + button').first();
      await expect(proceedBtn).toBeVisible({ timeout: 5000 });
      await proceedBtn.click();

      const authHeading = page.getByRole('heading', { name: /회원\s*(본인\s*)?인증/ });
      try {
        await authHeading.waitFor({ state: 'visible', timeout: 4000 });
        await authenticateWithKeypad(page, '01012345678');
      } catch {
        // already authenticated
      }

      // CompanionSetupModal 표출 확인 (동반자 16·17번 구성)
      await expect(page.getByRole('heading', { name: '동반자 타석 동시 배정 설정' })).toBeVisible({ timeout: 8000 });
      await expect(page.getByRole('button', { name: /대표자.*16번 타석/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /동반자 1.*17번 타석/ })).toBeVisible();

      // [이전으로] 이탈 시 16·17번 타석 선점 락 완전 해제 검증
      const closeBtn = page
        .locator('button:has-text("이전으로")')
        .or(page.locator('button:has-text("취소")'))
        .first();
      await expect(closeBtn).toBeVisible({ timeout: 5000 });
      await closeBtn.click();
      await page.waitForTimeout(900);

      const lockedCount = runSql(
        "SELECT COUNT(*) FROM bays WHERE bay_no IN (16, 17) AND COALESCE(lock_terminal_id, '') != '';"
      );
      expect(Number(lockedCount)).toBe(0);
      sentinel.assertClean('F1 Companion Multi-Bay Allocation & Lock Release');
    } finally {
      sentinel.dispose();
      resetFullCoverageBays();
    }
  });

  test('F2. 이용 중 타석 연쇄 대기 예약 (Chained Booking) E2E 및 DB 교차 검증', async ({ page }) => {
    resetFullCoverageBays();
    // 11번 타석을 UTC 기준 25분 남은 이용 중(OCCUPIED) 상태 + 선행 USE 예약으로 세팅
    const nowKst = new Date(Date.now() + 9 * 3600 * 1000);
    const todayYmd = `${nowKst.getUTCFullYear()}${String(nowKst.getUTCMonth() + 1).padStart(2, '0')}${String(nowKst.getUTCDate()).padStart(2, '0')}`;
    const startKst = new Date(nowKst.getTime() - 35 * 60 * 1000);
    const endKst = new Date(nowKst.getTime() + 25 * 60 * 1000);
    const fmtHm = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`;
    runSql(`
      UPDATE bays
      SET status = 'OCCUPIED',
          current_member_no = 'M_OCC_OTHER',
          member_name = '박선행',
          start_time = datetime('now', '-35 minutes'),
          end_time = datetime('now', '+25 minutes')
      WHERE bay_no = 11;
      INSERT OR REPLACE INTO reservation_master (res_id, store_cd, resource_type, resource_no, member_no, guest_nm, hp_no, res_date, start_time, end_time, duration_min, prepare_min, lesson_type, max_capacity, res_type, status_cd, payment_status, payment_mode, companion_count, transfer_cnt, created_at, updated_at)
      VALUES ('KSK_FC_PRE_11', 'H01-SE-001', 'BAY', '11', 'M_OCC_OTHER', '박선행', '010-9999-0011', '${todayYmd}', '${fmtHm(startKst)}', '${fmtHm(endKst)}', 60, 0, 'PRIVATE', 1, 'SLOT', 'USE', 'PAID', 'OFFLINE', 0, 0, datetime('now'), datetime('now'));
    `);
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/v1\/kiosk\/member/i, statuses: [409] }],
      allowedConsolePatterns: [/409/i],
    });
    try {
      await enterDashboard(page);
      await page.locator('text=/(연습)?타석 배정/').first().click();
      await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });
      await page.waitForTimeout(500);

      // 타석 그리드(TeeboxTileCard)의 사용 중 11번 타석 클릭 전 뷰포트 검증
      await sentinel.assertKioskViewportFit('F2 Practice Map With Occupied Bay');
      const bayTile11 = page.locator('span:text-is("11")').last();
      await expect(bayTile11).toBeVisible({ timeout: 5000 });
      await bayTile11.click();

      // 대기 예약 의사결정 모달 표출 검증
      const decisionTitle = page.locator('text=대기 예약 방식을 선택해 주세요');
      await expect(decisionTitle).toBeVisible({ timeout: 6000 });
      const modalBox = await decisionTitle.boundingBox();
      expect(modalBox && modalBox.y >= 0 && modalBox.y + modalBox.height <= 1920).toBeTruthy();

      await page.locator('text=/회원권으로 대기 예약|보유 회원권/').first().click();
      await authenticateWithKeypad(page, '01012345678');

      // 이용권 선택 모달에서 대기 예약 확정
      await expect(page.locator('text=보유 이용권 선택')).toBeVisible({ timeout: 6000 });
      const assignBtn = page
        .locator('[data-testid="asset-confirm-cta-btn"]')
        .or(page.locator('button').filter({ hasText: /대기 예약|선택한 이용권|배정하기/ }))
        .first();
      if (!(await assignBtn.isEnabled().catch(() => false))) {
        await page.locator('div[style*="cursor: pointer"]:has-text("유효기간")').first().click();
      }
      await expect(assignBtn).toBeEnabled({ timeout: 5000 });
      await assignBtn.click();

      // 완료 배정표(타석 대기 예약 확인표) 표출 대기 후 확인 닫기
      await expect(page.locator('text=/타석 대기 예약 확인표|골프 타석 배정표/').first()).toBeVisible({ timeout: 12000 });
      const confirmCloseBtn = page.locator('button:has-text("확인")').last();
      await expect(confirmCloseBtn).toBeVisible({ timeout: 5000 });
      await confirmCloseBtn.click({ force: true });

      const chainedRowCount = runSql(
        "SELECT COUNT(*) FROM reservation_master WHERE resource_type = 'BAY' AND resource_no = '11' AND member_no = 'M260501' AND status_cd IN ('CHK', 'RSV', 'PREPARE', 'USE');"
      );
      expect(Number(chainedRowCount)).toBeGreaterThanOrEqual(1);
      sentinel.assertClean('F2 Chained Waiting Allocation');
    } finally {
      sentinel.dispose();
      resetFullCoverageBays();
    }
  });

  test('F3. 파3 코스 배정(Par3Allocation) 코스/슬롯 선택·선점 및 1080x1920 뷰포트 핏 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page);
    try {
      await enterDashboard(page);
      await page.locator('h3:has-text("미니파3 숏게임"), h3:has-text("파3")').first().click();

      await expect(page.locator('text=/파3|PAR3|코스/').first()).toBeVisible({ timeout: 10000 });
      await page.waitForTimeout(500);
      await sentinel.assertKioskViewportFit('F3 Par3 Allocation Main View');

      const slotBtn = page.locator('button').filter({ hasText: /\d{2}:\d{2}/ }).first();
      if (await slotBtn.isVisible({ timeout: 4000 }).catch(() => false)) {
        await slotBtn.click();
        await page.waitForTimeout(300);
        await sentinel.assertKioskViewportFit('F3 Par3 Slot Selected View');
      }

      const backBtn = page
        .locator('button:has-text("처음으로")')
        .or(page.locator('button:has-text("이전 단계")'))
        .first();
      await expect(backBtn).toBeVisible({ timeout: 5000 });
      await backBtn.click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
      sentinel.assertClean('F3 Par3 Course Allocation');
    } finally {
      sentinel.dispose();
    }
  });

  test('F4. 숏게임/미니파3 현장 발권(ShortgameWalkinKiosk) 회원 우대가·결제 발권 완료 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/v1\/kiosk\/member/i, statuses: [409] }],
      allowedConsolePatterns: [/409/i],
    });
    try {
      await page.route(/\/v1\/kiosk\/shortgame\/config(?:\?.*)?$/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            enabled: true,
            is_walk_in_mode: true,
            booking_mode: 'WALK_IN_TICKET',
            category_name: '미니파3 숏게임',
            is_active: true,
            open_time: '00:00',
            close_time: '23:59',
            is_24h: true,
            require_member_auth: false,
            notice_text: '현장 발권 후 순번에 맞춰 입장해 주세요.',
          }),
        });
      });

      await page.route(/\/v1\/kiosk\/shortgame\/catalog(?:\?.*)?$/i, async (route) => {
        const isAuthed = route.request().url().includes('member_no=');
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            config: {
              enabled: true,
              is_walk_in_mode: true,
              booking_mode: 'WALK_IN_TICKET',
              category_name: '미니파3 숏게임',
              is_active: true,
              open_time: '00:00',
              close_time: '23:59',
              is_24h: true,
            },
            member_no: isAuthed ? 'M260501' : null,
            has_active_practice_pass: isAuthed,
            member_benefit_max_qty: 1,
            member_benefit_used_today: 0,
            member_benefit_remaining_today: 1,
            daily_products: [
              {
                prod_cd: 'SG_WALK_01',
                prod_nm: '미니파3 9홀 현장권',
                shortgame_label: '9홀 · 1회',
                logic_type: 'DAILY',
                standard_price: 15000,
                sale_price: 15000,
                linked_member_price: 12000,
                effective_unit_price: isAuthed ? 12000 : 15000,
                member_benefit_discount: isAuthed ? 3000 : 0,
                member_benefit_eligible_now: isAuthed,
                shortgame_expected_min: 80,
                vat_yn: 'Y',
                merchant_id: 'MAIN',
                allow_guest_package_walkin: false,
              },
            ],
            pass_products: [],
            package_products: [],
            member_passes: [],
          }),
        });
      });

      await page.route(/\/v1\/kiosk\/shortgame\/issue(?:\?.*)?$/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            tickets: [
              {
                usage_id: 7001,
                ticket_id: 'SG-TKT-001',
                queue_no: 7,
                prod_nm: '미니파3 9홀 현장권',
                member_name: '김골프',
                issued_at: '2027-01-01 17:30:00',
                amount: 12000,
                barcode: 'SG2701010007',
              },
            ],
          }),
        });
      });

      await enterDashboard(page);
      await page.locator('h3:has-text("미니파3 숏게임"), h3:has-text("파3")').first().click();

      const walkinRoot = page.getByTestId('shortgame-walkin-kiosk');
      await expect(walkinRoot).toBeVisible({ timeout: 10000 });
      await expect(page.locator('text=미니파3 9홀 현장권')).toBeVisible({ timeout: 5000 });
      await sentinel.assertKioskViewportFit('F4 Shortgame Walkin Kiosk');

      const openAuthBtn = page.getByTestId('shortgame-open-auth-btn');
      if (await openAuthBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await openAuthBtn.click();
        await authenticateWithKeypad(page, '01012345678');
        await expect(page.getByTestId('shortgame-switch-guest-btn')).toBeVisible({ timeout: 6000 });
      }

      const payIssueBtn = page.locator('button:has-text("카드 결제 및 발권")').first();
      await expect(payIssueBtn).toBeEnabled({ timeout: 5000 });
      await payIssueBtn.click();

      await expect(page.getByTestId('shortgame-walkin-complete')).toBeVisible({ timeout: 15000 });
      await sentinel.assertKioskViewportFit('F4 Shortgame Walkin Complete');
      sentinel.assertClean('F4 Shortgame Walkin Kiosk');
    } finally {
      sentinel.dispose();
    }
  });

  test('F5. 셀프 서비스 시간 연장(SelfServiceExtendFlow) 대상 뱃지·자격조회·적용 E2E 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/v1\/kiosk\/member/i, statuses: [409] }],
      allowedConsolePatterns: [/409/i],
    });
    try {
      await page.route(/\/v1\/kiosk\/(master|store-info)(?:\?.*)?$/i, async (route) => {
        const response = await route.fetch();
        const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const patchStoreInfo = (info: Record<string, unknown>) => {
          const meta = parseMetaObj(info.meta_data);
          const prevOp =
            meta.operation && typeof meta.operation === 'object'
              ? (meta.operation as Record<string, unknown>)
              : {};
          const nextMeta = {
            ...meta,
            operation: {
              ...prevOp,
              self_service_extension: {
                enabled: true,
                allow_kiosk: true,
              },
            },
          };
          return {
            ...info,
            meta_data: typeof info.meta_data === 'string' ? JSON.stringify(nextMeta) : nextMeta,
            today_self_service: {
              enabled: true,
              is_open_now: true,
              open_time: '06:00',
              close_time: '23:59',
              allowed_ticket_types: ['PERIOD'],
              target_ticket_label: '기간회원 전용',
            },
          };
        };
        if (json.store_info && typeof json.store_info === 'object') {
          json.store_info = patchStoreInfo(json.store_info as Record<string, unknown>);
        } else if (json.store_cd) {
          Object.assign(json, patchStoreInfo(json));
        }
        await route.fulfill({ response, json });
      });

      await page.route(/\/v1\/kiosk\/self-service-extension\/eligibility(?:\?.*)?$/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            enabled: true,
            channel_allowed: true,
            eligible: true,
            reason_code: 'OK',
            reason_message: null,
            bay_no: 11,
            zone_code: '1F',
            zone_name: '1층 일반타석',
            member_no: 'M260501',
            member_name: '김골프',
            res_id: 'KSK_FC_EXT_01',
            usage_id: 9001,
            bay_status: 'OCCUPIED',
            current_end_time: '2027-01-01T18:30:00+09:00',
            current_end_hhmm: '18:30',
            current_end_epoch_ms: Date.now() + 20 * 60 * 1000,
            remaining_minutes: 15,
            slot_max_minutes: 30,
            slot_window_label: '상시 운영 (06:00~23:59)',
            daily_limit_min: 30,
            daily_used_min: 0,
            daily_remaining_min: 30,
            session_used_min: 0,
            max_extendable_min: 30,
            selectable_minutes: [10, 20, 30],
            cap_reason: null,
            trigger_mode: 'BEFORE_END',
            trigger_minutes: 20,
            trigger_available_in_min: 0,
            allow_split: true,
            step_minutes: 10,
            today_window_summary: '06:00~23:59',
            operating_schedule_summary: '매일 06:00~23:59',
            allowed_ticket_types: ['PERIOD'],
            target_ticket_label: '기간회원 전용',
          }),
        });
      });

      await page.route(/\/v1\/kiosk\/self-service-extension\/apply(?:\?.*)?$/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            bay_no: 11,
            extended_minutes: 20,
            new_end_hhmm: '18:50',
            message: '11번 타석 이용 시간이 20분 무료 연장되었습니다.',
          }),
        });
      });

      await enterDashboard(page);

      await expect(page.getByTestId('kiosk-self-service-audience-badge').first()).toContainText('기간회원 전용', {
        timeout: 8000,
      });
      await page.locator('text=/서비스 시간 연장|서비스 연장하기/').first().click();

      await authenticateWithKeypad(page, '01012345678');

      await expect(page.getByTestId('self-service-flow-audience-badge')).toContainText('기간회원 전용', {
        timeout: 8000,
      });
      await sentinel.assertKioskViewportFit('F5 Self Service Extend Flow');

      const opt20 = page.getByTestId('self-service-option-20');
      await expect(opt20).toBeVisible({ timeout: 5000 });
      await opt20.click();

      const confirmBtn = page.getByTestId('self-service-confirm-btn');
      await expect(confirmBtn).toBeEnabled({ timeout: 5000 });
      await confirmBtn.click();

      await expect(
        page
          .locator('text=원하시는 서비스를 선택해 주세요')
          .or(page.locator('text=/무료 연장|연장이 완료/'))
          .first()
      ).toBeVisible({ timeout: 10000 });
      sentinel.assertClean('F5 Self Service Time Extension');
    } finally {
      sentinel.dispose();
    }
  });

  test('F6. 1회 셀프 안면등록(FaceSelfEnrollModal) 기등록 차단 & 미등록 PIPA 동의 플로우 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page);
    try {
      await enableDeviceSettingsRoute(page, { faceSelfEnrollEnabled: true });

      await page.route(/\/v1\/kiosk\/(master|store-info)(?:\?.*)?$/i, async (route) => {
        const response = await route.fetch();
        const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const patchMeta = (info: Record<string, unknown>) => {
          const meta = parseMetaObj(info.meta_data);
          const prevInteg =
            meta.integration && typeof meta.integration === 'object'
              ? (meta.integration as Record<string, unknown>)
              : {};
          const nextMeta = {
            ...meta,
            integration: {
              ...prevInteg,
              face_terminal_yn: true,
              face_engine_enabled: true,
              kiosk_face_source: 'WEBCAM',
            },
          };
          return {
            ...info,
            meta_data: typeof info.meta_data === 'string' ? JSON.stringify(nextMeta) : nextMeta,
          };
        };
        if (json.store_info && typeof json.store_info === 'object') {
          json.store_info = patchMeta(json.store_info as Record<string, unknown>);
        } else if (json.store_cd) {
          Object.assign(json, patchMeta(json));
        }
        await route.fulfill({ response, json });
      });

      await page.route(/\/v1\/kiosk\/member(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'GET') {
          const url = route.request().url();
          if (url.includes('11112222')) {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                member_no: 'M_ENROLLED',
                member_name: '이안면',
                hp: '010-1111-2222',
                face_auth_yn: 'Y',
                face_registered: true,
                status_cd: '10',
                use_yn: 'Y',
                assets: [],
              }),
            });
            return;
          }
          if (url.includes('12345678')) {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                member_no: 'M260501',
                member_name: '김골프',
                hp: '010-1234-5678',
                face_auth_yn: 'N',
                face_registered: false,
                status_cd: '10',
                use_yn: 'Y',
                assets: [],
              }),
            });
            return;
          }
        }
        await route.continue();
      });

      await enterDashboard(page);
      const enrollBtn = page.getByTestId('kiosk-face-self-enroll-btn').first();
      await expect(enrollBtn).toBeVisible({ timeout: 8000 });
      await enrollBtn.click();

      await expect(page.getByTestId('face-self-enroll-modal')).toBeVisible({ timeout: 5000 });
      await sentinel.assertKioskViewportFit('F6 Face Self Enroll Lookup');

      // 1) 기등록 번호 입력 -> ALREADY_ENROLLED 선차단 화면 확인
      for (const d of '11112222'.split('')) {
        await page.getByTestId(`face-enroll-key-${d}`).click();
      }
      await page.getByTestId('face-self-enroll-lookup-btn').click();
      await expect(page.getByTestId('face-self-enroll-blocked-view')).toBeVisible({ timeout: 5000 });

      // 닫고 재진입 -> 2) 미등록 번호 입력 -> PIPA 동의 화면 확인
      await page.getByTestId('face-self-enroll-close-btn').click();
      await expect(page.getByTestId('face-self-enroll-modal')).toBeHidden({ timeout: 3000 });

      await enrollBtn.click();
      await expect(page.getByTestId('face-self-enroll-modal')).toBeVisible({ timeout: 5000 });
      for (const d of '12345678'.split('')) {
        await page.getByTestId(`face-enroll-key-${d}`).click();
      }
      await page.getByTestId('face-self-enroll-lookup-btn').click();

      await expect(page.getByTestId('face-self-enroll-consent-view')).toBeVisible({ timeout: 5000 });
      await sentinel.assertKioskViewportFit('F6 Face Self Enroll Consent');

      const startCaptureBtn = page.getByTestId('face-self-enroll-start-capture-btn');
      await expect(startCaptureBtn).toBeDisabled();
      await page.getByTestId('face-self-enroll-consent-checkbox').click();
      await expect(startCaptureBtn).toBeEnabled();

      await page.getByTestId('face-self-enroll-close-btn').click();
      sentinel.assertClean('F6 Face Self Enroll Flow');
    } finally {
      sentinel.dispose();
    }
  });

  test('F7. 무타석 볼 배급기 모드(BALL_DISPENSER) 배너·플로우 진입 및 ESC 격리 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page);
    try {
      await page.route(/\/v1\/kiosk\/(master|store-info)(?:\?.*)?$/i, async (route) => {
        const response = await route.fetch();
        const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const patchDispenser = (info: Record<string, unknown>) => {
          const meta = parseMetaObj(info.meta_data);
          const nextMeta = {
            ...meta,
            operation: {
              ...(meta.operation && typeof meta.operation === 'object'
                ? (meta.operation as Record<string, unknown>)
                : {}),
              operation_mode: 'BALL_DISPENSER',
            },
            dispenser: { location_label: '1층 로비 볼 배급기' },
          };
          return {
            ...info,
            operation_mode: 'BALL_DISPENSER',
            meta_data: typeof info.meta_data === 'string' ? JSON.stringify(nextMeta) : nextMeta,
          };
        };
        if (json.store_info && typeof json.store_info === 'object') {
          json.store_info = patchDispenser(json.store_info as Record<string, unknown>);
        } else if (json.store_cd) {
          Object.assign(json, patchDispenser(json));
        }
        await route.fulfill({ response, json });
      });

      await page.route(/\/v1\/dispenser\/plc-status(?:\?.*)?$/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            online: true,
            status: 'ONLINE',
            terminals: [{ device_name: '1층 로비 볼 배급기', online: true }],
          }),
        });
      });

      await enterDashboard(page);
      await sentinel.assertKioskViewportFit('F7 BALL_DISPENSER Main Dashboard');

      // 볼 배급기 모드 메인 Hero CTA 클릭 -> DispenserFlowModal 오픈 확인
      const dispenserCta = page.locator('text=입실 배정하기').or(page.locator('h3:has-text("입실 배정")')).first();
      await expect(dispenserCta).toBeVisible({ timeout: 8000 });
      await dispenserCta.click();

      await expect(page.locator('text=/회원 배정|비회원 일일권|일일권 구매|회원권/').first()).toBeVisible({
        timeout: 8000,
      });
      await sentinel.assertKioskViewportFit('F7 Dispenser Flow Choice Modal');

      // Escape 키로 안전 닫힘 확인 (LOW-15 capture + stopImmediatePropagation 격리 검증)
      await page.keyboard.press('Escape');
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
      sentinel.assertClean('F7 Ball Dispenser Mode');
    } finally {
      sentinel.dispose();
    }
  });

  test('F8. 상품 매대 고급 결제(5만원 할부·쿠폰 에러 보존) 실브라우저 E2E 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [
        { urlPattern: /\/marketing\/coupons\/verify/i, statuses: [400] },
        { urlPattern: /\/v1\/kiosk\/member/i, statuses: [409] },
      ],
      allowedConsolePatterns: [/400|409|쿠폰/i],
    });
    let serialRegisterCalls = 0;

    try {
      await page.route(/\/marketing\/coupons\/verify/i, async (route) => {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ detail: '이미 사용된 쿠폰입니다.' }),
        });
      });
      await page.route(/\/marketing\/coupons\/register-serial/i, async (route) => {
        serialRegisterCalls += 1;
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ detail: '존재하지 않는 시리얼 코드입니다.' }),
        });
      });

      await enterDashboard(page);
      await page.locator('text=회원권/상품 구매').first().click();
      await expect(page.locator('button:has-text("선택 및 결제")').first()).toBeVisible({ timeout: 10000 });

      const membershipTab = page.locator('button:has-text("회원권")').first();
      if (await membershipTab.isVisible({ timeout: 1500 }).catch(() => false)) {
        await membershipTab.click();
      }
      await page.locator('button:has-text("선택 및 결제")').first().click();
      await expect(page.getByTestId('membership-detail-modal')).toBeVisible({ timeout: 5000 });
      await page.getByTestId('membership-detail-confirm-btn').click();

      const authHeading = page.getByRole('heading', { name: /회원\s*(본인\s*)?인증/ });
      if (await authHeading.isVisible({ timeout: 2500 }).catch(() => false)) {
        await authenticateWithKeypad(page, '01012345678');
      }

      // 1) 5만원 이상 할부 선택기 노출 및 3개월 할부 선택 검증
      await expect(page.locator('button:has-text("결제 시작")').first()).toBeVisible({ timeout: 8000 });
      const inst3Btn = page.locator('button:has-text("3개월")').first();
      await expect(inst3Btn).toBeVisible({ timeout: 5000 });
      await inst3Btn.click();
      await sentinel.assertKioskViewportFit('F8 Payment Sheet Installment Selected');

      // 2) [MED-11 실브라우저 검증] 기사용 쿠폰 입력 시 시리얼 등록 POST 미호출 & 원 에러('이미 사용된 쿠폰') 보존 검증
      const couponToggle = page.locator('button').filter({ hasText: /쿠폰.*입력|쿠폰.*적용|할인 쿠폰/ }).first();
      if (await couponToggle.isVisible({ timeout: 2000 }).catch(() => false)) {
        await couponToggle.click();
      }
      const couponInput = page.locator('input[placeholder*="쿠폰"]').first();
      if (await couponInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await couponInput.fill('CPN-USED-9999');
        const applyCouponBtn = page.locator('button:has-text("적용")').or(page.locator('button:has-text("조회")')).first();
        await applyCouponBtn.click();
        await expect(page.locator('text=이미 사용된 쿠폰입니다.')).toBeVisible({ timeout: 5000 });
        expect(serialRegisterCalls).toBe(0);
      }

      const cancelPayBtn = page.locator('button:has-text("취소")').or(page.locator('button:has-text("이전")')).first();
      await cancelPayBtn.click();
      await expect(
        page.locator('text=원하시는 서비스를 선택해 주세요').or(page.locator('button:has-text("선택 및 결제")')).first()
      ).toBeVisible({ timeout: 6000 });

      sentinel.assertClean('F8 Advanced Payment Installment & Coupon Guard');
    } finally {
      sentinel.dispose();
    }
  });

  test('F9. 대상 단체 전용 상품 단독 노출·캐시 격리 및 재구매 쿨타임 Pre-VAN 차단 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/v1\/kiosk\/member/i, statuses: [409] }],
      allowedConsolePatterns: [/409/i],
    });
    try {
      // 인증 회원 M260501에 VIP동호회(group_id=77) 소속을 주입해 단체 전용 상품 자격 정합 검증
      await page.route(/\/v1\/kiosk\/member(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'GET') {
          const response = await route.fetch();
          if (response.status() === 200) {
            const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
            await route.fulfill({
              response,
              json: { ...data, group_id: 77, group_name: 'VIP동호회' },
            });
            return;
          }
          await route.fulfill({ response });
          return;
        }
        await route.continue();
      });
      const futureIso = new Date(Date.now() + 90 * 60 * 1000).toISOString();
      const patchProductCatalog = (rawProducts: Array<Record<string, unknown>>, isAuthed: boolean) => {
        const patched = rawProducts.map((p) =>
          p.prod_cd === 'M002'
            ? {
                ...p,
                repurchase_cooldown_min: 120,
                repurchase_cooldown_active: true,
                repurchase_cooldown_until: futureIso,
                repurchase_cooldown_until_label: '19:30',
                repurchase_cooldown_remaining_min: 115,
                repurchase_cooldown_reason: '동일 상품 재구매 보류시간 중입니다.',
              }
            : p
        );
        if (isAuthed) {
          const template = rawProducts.find((p) => p.prod_cd === 'M002') || rawProducts[0] || {};
          patched.unshift({
            ...template,
            prod_cd: 'GRP_EXCL_01',
            prod_nm: 'VIP동호회 전용 3개월권',
            display_nm: 'VIP동호회 전용 3개월권',
            standard_price: 300000,
            sale_price: 250000,
            logic_type: 'PERIOD',
            days: 90,
            duration_min: 60,
            target_group_ids: [77],
            target_group_names: ['VIP동호회'],
            is_target_group_exclusive: true,
            repurchase_cooldown_min: null,
            repurchase_cooldown_active: false,
          });
        }
        return patched;
      };

      await page.route(/\/v1\/kiosk\/master(?:\?.*)?$/i, async (route) => {
        const response = await route.fetch();
        const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (Array.isArray(json.products)) {
          json.products = patchProductCatalog(json.products as Array<Record<string, unknown>>, false);
        }
        await route.fulfill({ response, json });
      });

      await page.route(/\/v1\/kiosk\/products(?:\?.*)?$/i, async (route) => {
        const response = await route.fetch();
        const list = (await response.json().catch(() => [])) as Array<Record<string, unknown>>;
        const isAuthed = route.request().url().includes('member_no=');
        await route.fulfill({
          response,
          json: Array.isArray(list) ? patchProductCatalog(list, isAuthed) : list,
        });
      });

      await page.route(/\/v1\/kiosk\/display-categories(?:\?.*)?$/i, async (route) => {
        const response = await route.fetch();
        const cats = (await response.json().catch(() => [])) as Array<Record<string, unknown>>;
        const isAuthed = route.request().url().includes('member_no=');
        const patchedCats = Array.isArray(cats)
          ? cats.map((c) => {
              const items = Array.isArray(c.items)
                ? (c.items as Array<Record<string, unknown>>)
                : [];
              const hasM002 = items.some((it) => it.prod_cd === 'M002');
              if (!hasM002) return c;
              return { ...c, items: patchProductCatalog(items, isAuthed) };
            })
          : cats;
        await route.fulfill({ response, json: patchedCats });
      });

      await enterDashboard(page);
      await page.locator('text=회원권/상품 구매').first().click();

      // 1) 비회원 진입 시 일반 상품(프리미엄 6개월) 노출 & 단체 전용 상품 미노출 확인
      await expect(page.locator('text=프리미엄 6개월').first()).toBeVisible({ timeout: 8000 });
      await expect(page.locator('text=VIP동호회 전용 3개월권')).toBeHidden();

      // 2) 회원 인증 전환 후 단체 전용 상품 최상단 노출 & 전용 배지 표출 확인
      const shopAuthBtn = page.locator('button:has-text("회원 인증 / 로그인")').first();
      await expect(shopAuthBtn).toBeVisible({ timeout: 5000 });
      await shopAuthBtn.click();
      await authenticateWithKeypad(page, '01012345678');

      await expect(page.locator('text=VIP동호회 전용 3개월권')).toBeVisible({ timeout: 8000 });
      await expect(page.locator('text=/VIP동호회 전용/').first()).toBeVisible();

      // 3) 쿨타임 활성 상품(프리미엄 6개월) 재구매 보류 차단 및 버튼 비활성화 확인
      await expect(page.locator('text=/19:30 이후 재구매 가능/').first()).toBeVisible({ timeout: 5000 });
      await expect(page.locator('button:has-text("현재 선택 불가")').first()).toBeDisabled();

      // 4) 홈으로 복귀 후 LM_PRODUCTS 공용 캐시에 단체 전용 상품이 오염되지 않았는지 검증
      const homeBtn = page.locator('button:has-text("처음으로")').first();
      await homeBtn.click();
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });

      const cachedProductsRaw = await page.evaluate(() => window.localStorage.getItem('LM_PRODUCTS') || '[]');
      expect(cachedProductsRaw).not.toContain('GRP_EXCL_01');
      sentinel.assertClean('F9 Target Group Isolation & Cooldown Pre-VAN Guard');
    } finally {
      sentinel.dispose();
    }
  });

  test('F10. 직원호출 FAB·주차팝업·5-Tap 관리자 PIN/설정·듀얼테마·하드웨어 진단 전수 검증', async ({ page }) => {
    const sentinel = attachKioskSentinel(page, {
      allowedHttpRules: [{ urlPattern: /\/v1\/kiosk\/verify-admin-pin/i, statuses: [401, 403] }],
      allowedConsolePatterns: [/401|403|PIN/i],
    });
    try {
      await page.route(/\/v1\/kiosk\/staff-call\/availability(?:\?.*)?$/i, async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            enabled: true,
            call_mode: 'AUTO_ESCALATE',
            cooldown_sec: 60,
            staff_call_button_override: 'INHERIT',
            effective_visible: true,
            reasons: [
              { code: 'BAY_ERROR', label: '타석 오류' },
              { code: 'PAYMENT', label: '결제 문의' },
              { code: 'GUIDE', label: '이용 안내' },
              { code: 'OTHER', label: '기타 문의' },
            ],
          }),
        });
      });

      await page.route(/\/v1\/kiosk\/staff-call(?:\?.*)?$/i, async (route) => {
        if (route.request().method().toUpperCase() === 'POST') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              call_request_id: 'CALL-E2E-001',
              call_mode: 'AUTO_ESCALATE',
              will_dial_phone: false,
              escalate_delay_sec: 20,
              cooldown_sec: 60,
              message: '카운터 직원에게 호출을 전달했습니다.',
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.route(/\/v1\/kiosk\/(master|store-info)(?:\?.*)?$/i, async (route) => {
        const response = await route.fetch();
        const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        const patchParking = (info: Record<string, unknown>) => {
          const meta = parseMetaObj(info.meta_data);
          const nextMeta = {
            ...meta,
            kiosk: {
              ...(meta.kiosk && typeof meta.kiosk === 'object' ? (meta.kiosk as Record<string, unknown>) : {}),
              parking: {
                enabled: true,
                label: '무료 주차 등록',
                url: 'https://golfos.co.kr',
                idle_timeout_sec: 60,
              },
            },
          };
          return {
            ...info,
            meta_data: typeof info.meta_data === 'string' ? JSON.stringify(nextMeta) : nextMeta,
          };
        };
        if (json.store_info && typeof json.store_info === 'object') {
          json.store_info = patchParking(json.store_info as Record<string, unknown>);
        } else if (json.store_cd) {
          Object.assign(json, patchParking(json));
        }
        await route.fulfill({ response, json });
      });

      await page.route(/\/v1\/kiosk\/verify-admin-pin(?:\?.*)?$/i, async (route) => {
        const body = route.request().postDataJSON() as { pin?: string } | null;
        if (body?.pin === '1234') {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ valid: true, role: 'OWNER', pin_session_token: 'e2e-pin-token' }),
          });
          return;
        }
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ valid: false, detail: '관리자 PIN 번호가 일치하지 않습니다.' }),
        });
      });

      await enterDashboard(page);

      // 1) 직원호출 FAB 클릭 -> 2-Step 사유 모달 -> 호출 완료
      const staffFab = page.getByTestId('kiosk-staff-call-fab');
      await expect(staffFab).toBeVisible({ timeout: 8000 });
      await staffFab.click();
      await expect(page.getByTestId('kiosk-staff-call-modal')).toBeVisible({ timeout: 5000 });
      await page.getByTestId('staff-call-reason-bay_error').click();
      await page.getByTestId('kiosk-staff-call-submit-btn').click();
      await expect(page.getByTestId('kiosk-staff-call-done-btn')).toBeVisible({ timeout: 5000 });
      await page.getByTestId('kiosk-staff-call-done-btn').click();
      await expect(page.getByTestId('kiosk-staff-call-modal')).toBeHidden({ timeout: 3000 });

      // 2) 주차 등록 팝업 열기 -> 닫기
      const parkingBtn = page.getByTestId('kiosk-parking-btn');
      if (await parkingBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await parkingBtn.click();
        await expect(page.getByTestId('parking-popup-dialog')).toBeVisible({ timeout: 5000 });
        await page.getByTestId('parking-popup-close-btn').click();
        await expect(page.getByTestId('parking-popup-dialog')).toBeHidden({ timeout: 3000 });
      }

      // 3) 좌측 상단 5-Tap 히든 관리자 진입 -> 오입력 에러 확인 -> 정상 PIN(1234) 진입
      const adminZone = page.locator('div[title="Admin Zone"]').first();
      for (let i = 0; i < 5; i += 1) {
        await adminZone.click({ force: true });
        await page.waitForTimeout(80);
      }
      await expect(page.getByTestId('admin-pin-overlay')).toBeVisible({ timeout: 5000 });
      const pinCard = page.getByTestId('admin-pin-modal-card');
      for (const d of '9999'.split('')) {
        await pinCard.locator(`button:text-is("${d}")`).first().click();
      }
      await expect(pinCard.locator('text=/일치하지 않습니다/')).toBeVisible({ timeout: 4000 });

      for (const d of '1234'.split('')) {
        await pinCard.locator(`button:text-is("${d}")`).first().click();
      }
      await expect(page.getByTestId('kiosk-settings-overlay')).toBeVisible({ timeout: 6000 });

      // 4) 화면 테마 탭: LUXURY_V2 실시간 미리보기 전환 확인 -> 닫기 시 기존 CLASSIC 원복 확인
      await page.getByTestId('settings-tab-theme').click();
      await page.locator('text=럭셔리 포레스트').first().click();
      await page.waitForTimeout(200);
      const previewTheme = await page.evaluate(() => document.documentElement.getAttribute('data-kiosk-theme'));
      expect(previewTheme).toBe('LUXURY_V2');

      // 5) 프린터 진단 패널 확인 (하드웨어 탭)
      const hwTab = page.getByTestId('settings-tab-hardware');
      if (await hwTab.isVisible({ timeout: 2000 }).catch(() => false)) {
        await hwTab.click();
        await expect(page.getByTestId('kiosk-settings-printer-panel')).toBeVisible({ timeout: 4000 });
      }

      // 닫기 시 미리보기 원복 검증
      const closeSettingsBtn = page.getByTestId('kiosk-settings-header').locator('button').last();
      await closeSettingsBtn.click();
      await expect(page.getByTestId('kiosk-settings-overlay')).toBeHidden({ timeout: 4000 });
      const restoredTheme = await page.evaluate(() => document.documentElement.getAttribute('data-kiosk-theme'));
      expect(restoredTheme).not.toBe('LUXURY_V2');

      sentinel.assertClean('F10 Staff Call, Parking, 5-Tap Admin, Theme & Hardware UI');
    } finally {
      sentinel.dispose();
    }
  });
});
