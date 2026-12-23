import { test, expect } from '@playwright/test';
import { execSync } from 'child_process';
import path from 'path';

const DB_PATH = path.resolve(process.cwd(), '../LocalMaster_Backend/local_master.db');

async function authenticateWithKeypad(page: any, phone: string = '01012345678') {
  const keypadTab = page.locator('button:has-text("전화번호")').first();
  await expect(keypadTab).toBeVisible({ timeout: 5000 });
  await keypadTab.click();

  for (const char of phone.split('')) {
    await page.locator(`button.kiosk-signup-num-key:text-is("${char}")`).first().click();
  }
  const submitBtn = page.locator('button:has-text("회원 조회하기")');
  if (await submitBtn.isVisible({ timeout: 500 }).catch(() => false)) {
    if (await submitBtn.isEnabled().catch(() => false)) {
      await submitBtn.click().catch(() => {});
    }
  }

  const candidateBtn = page.locator('button:has-text("M260501")').or(page.locator('button:has-text("김*프")')).first();
  try {
    await candidateBtn.waitFor({ state: 'visible', timeout: 2500 });
    await candidateBtn.click();
  } catch {}

  const confirmModalBtn = page.locator('button:has-text("예, 맞습니다!")');
  if (await confirmModalBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
    await confirmModalBtn.click();
  }
}

function resetDatabaseForTests() {
  try {
    const sql = `
      PRAGMA busy_timeout = 5000;
      DELETE FROM reservation_master WHERE res_id LIKE 'KSK_%' OR member_no = 'M260501' OR (resource_type = 'BAY' AND resource_no IN ('11', '14', '18'));
      DELETE FROM checkin_master WHERE res_id LIKE 'KSK_%' OR member_no = 'M260501' OR resource_no IN ('11', '14', '18');
      UPDATE usage_master SET status_cd = 'FINISHED' WHERE facility_type = 'BAY' AND facility_no IN (11, 14, 18) AND status_cd IN ('RUN', 'ACTIVE', 'IN_USE');
      UPDATE bays SET status = 'AVAILABLE', current_member_no = NULL, lock_terminal_id = NULL, lock_expired_at = NULL, prepare_started_at = NULL, prepare_expired_at = NULL, start_time = NULL, end_time = NULL WHERE bay_no IN (11, 14, 18);
      UPDATE member_items SET status = 'ACTIVE', rem_count = 99, end_dt = '2029-12-31' WHERE item_id = 1;
      INSERT OR REPLACE INTO members (id, member_no, store_cd, member_name, hp, grade_id, status_cd, total_point, unpaid_amt, is_group_leader, privacy_agree_yn, marketing_agree_yn, face_auth_yn, finger_auth_yn, use_yn) VALUES ('MEM-M260501', 'M260501', 'H01-SE-001', '김골프', '010-1234-5678', 'MANAGER', '10', 0, 0, 0, 'Y', 'Y', 'N', 'N', 'Y');
      INSERT OR REPLACE INTO member_items (item_id, member_id, store_cd, product_id, product_nm, sub_type, start_dt, end_dt, total_count, rem_count, purchase_dt, status, deleted_at) VALUES (99901, 'MEM-M260501', 'H01-SE-001', 'M002', '프리미엄 6개월', 'PERIOD', '2026-01-01', '2029-12-31', 0, 0, '20260101', 'ACTIVE', 0);
      UPDATE products SET access_rules = json_set(COALESCE(access_rules, '{}'), '$.display_channel', json_array('POS', 'KIOSK', 'MOBILE')), meta_data = json_set(COALESCE(meta_data, '{}'), '$.sales_channels', json_array('POS', 'KIOSK', 'MOBILE')) WHERE store_cd = 'H01-SE-001' AND logic_type = 'DAILY' AND duration_min >= 30 AND deleted_at = 0;
      UPDATE lockers SET member_no = 'M260501', status = 'OCCUPIED', start_dt = '2026-01-01', end_dt = '2026-12-31' WHERE locker_no = 3;
      UPDATE store_info SET close_time = '05:00', meta_data = json_set(meta_data, '$.break_start', '', '$.break_end', '', '$.operation.break_start', '', '$.operation.break_end', '') WHERE store_cd = 'H01-SE-001';
      DELETE FROM sale_payments WHERE sale_log_id IN (SELECT id FROM sale_logs WHERE payment_details_json LIKE '%MOCK_TR_%');
      DELETE FROM sale_items WHERE sale_log_id IN (SELECT id FROM sale_logs WHERE payment_details_json LIKE '%MOCK_TR_%');
      DELETE FROM sale_logs WHERE payment_details_json LIKE '%MOCK_TR_%';
      UPDATE sale_logs SET status = 'COMPLETED', cancelled_at = NULL WHERE pay_method = 'CASH' AND member_name LIKE 'QA테스터_%';
    `.replace(/\n/g, ' ').trim();
    execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "${sql}"`);
  } catch (e) {
    console.error('Failed to reset DB for tests:', e);
  }
}

test.describe('Layer 2: 키오스크 P0 8대 골든 패스 (Golden Paths E2E)', () => {

  test.beforeAll(() => {
    resetDatabaseForTests();
  });

  test.afterAll(() => {
    resetDatabaseForTests();
  });

  test.beforeEach(async ({ page, context }) => {
    await context.clearCookies();
    await page.addInitScript(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
      window.localStorage.setItem('LM_STORE_CD', 'H01-SE-001');
    });
    // 매장 로컬 DB에서 PHONE_KEYPAD가 꺼져 있더라도 골든 패스 키패드 시나리오가 결정론적으로 동작하도록 테스트 세션 응답만 보강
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
  });

  test('Pass 1: 회원 인증 기반 연습타석 배정 완료 (Member Allocation)', async ({ page }) => {
    // 1. 대기 화면 진입
    await page.goto('/');
    await expect(page.locator('text=화면을 터치하여 시작하세요')).toBeVisible({ timeout: 10000 });
    await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

    // 2. 메인 대시보드에서 [연습타석 배정] 클릭
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
    await page.locator('text=/(연습)?타석 배정/').first().click();

    // 3. 타석 그리드 표출 확인 후 11번 빈 타석 카드 클릭
    await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });
    const bayTile11 = page.locator('span:text-is("11")').first();
    await expect(bayTile11).toBeVisible({ timeout: 5000 });
    await bayTile11.click();

    // 4. 회원권/일일권 배정 방식 선택 분기 모달 필수 표출 확인 후 [보유 회원권으로 배정] 클릭
    const decisionHeading11 = page.locator('text=배정 방식을 선택해 주세요');
    await expect(decisionHeading11).toBeVisible({ timeout: 5000 });
    await page.locator('text=보유 회원권으로 배정').click();

    // 5~6. 회원 인증 모달 (전화번호 키패드로 11자리 입력 -> 자동/수동 조회, 일반 퍼널은 본인확인 팝업 생략)
    await authenticateWithKeypad(page, '01012345678');

    // 7. 보유 이용권 선택 모달 표출 확인 (단일 유효 이용권은 자동 선선택, 다수 보유 시 첫 카드 클릭)
    await expect(page.locator('text=보유 이용권 선택')).toBeVisible({ timeout: 5000 });
    const assignBtn = page.locator('[data-testid="asset-confirm-cta-btn"]').or(
      page.locator('button').filter({ hasText: /선택한 이용권으로 배정|선택 완료 — 배정하기|즉시 배정|대기 예약/ })
    ).first();
    if (!(await assignBtn.isEnabled().catch(() => false))) {
      const firstAssetItem = page.locator('div[style*="cursor: pointer"]:has-text("유효기간")').first();
      await expect(firstAssetItem).toBeVisible({ timeout: 5000 });
      await firstAssetItem.click();
    }

    // [선택한 이용권으로 배정 / 선택 완료 — 배정하기] 버튼 클릭
    await expect(assignBtn).toBeEnabled({ timeout: 5000 });
    await assignBtn.click();

    // 8. 골프 타석 배정표 (디지털 티켓 팝업) 확인!
    await expect(page.locator('text=골프 타석 배정표')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('text=/배정 위치|배정 타석/')).toBeVisible();
    await expect(page.getByText('이용 시간', { exact: true })).toBeVisible();

    // 확인 닫기 버튼 클릭
    const confirmCloseBtn = page.locator('button:has-text("확인")').last();
    await expect(confirmCloseBtn).toBeVisible();
    await confirmCloseBtn.click();

    // 9. 배정 모달이 닫히고 복귀 확인
    await expect(page.locator('text=골프 타석 배정표')).not.toBeVisible({ timeout: 5000 });

    // 10. 백엔드 DB 상태 교차 검증 (Zero-Assumption: 11번 타석이 M260501 회원에게 배정되었는지 확인)
    const bayCheck11 = execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "SELECT current_member_no FROM bays WHERE bay_no = 11;"`).toString().trim();
    expect(bayCheck11).toBe('M260501');
  });

  test('Pass 2: 비회원 일일 타석권 선택 및 가상 결제 배정 완료 (Daily Pass Checkout)', async ({ page }) => {
    // 1. 대기 화면 진입
    await page.goto('/');
    await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

    // 2. [연습타석 배정] 클릭
    await page.locator('text=/(연습)?타석 배정/').first().click();

    // 3. 타석 그리드에서 14번 빈 타석 카드 클릭
    await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });
    const bayTile14 = page.locator('span:text-is("14")').first();
    await expect(bayTile14).toBeVisible({ timeout: 5000 });
    await bayTile14.click();

    // 4. 회원권/일일권 배정 방식 선택 분기 모달 필수 표출 확인 후 [일일권 즉시 결제] 클릭
    const decisionHeading14 = page.locator('text=배정 방식을 선택해 주세요');
    await expect(decisionHeading14).toBeVisible({ timeout: 5000 });
    await page.locator('text=일일권 즉시 결제').click();

    // 5. 일일권 상품 매대 표출 확인 -> 비동기 상품 목록 로드 대기 후 60분 상품(야간 마감시각 가드 준수) 선택
    await expect(page.locator('text=일일 타석권 선택 및 결제')).toBeVisible({ timeout: 5000 });
    const anyCheckoutBtn = page.locator('button:has-text("선택 및 결제")').first();
    await anyCheckoutBtn.waitFor({ state: 'visible', timeout: 10000 });

    const btn15k = page.locator('button:has-text("15,000")').first();
    const btn60Min = page.locator('div').filter({ hasText: '60분' }).locator('button:has-text("선택 및 결제")').first();
    const checkoutBtn = (await btn15k.isVisible({ timeout: 2000 }).catch(() => false))
      ? btn15k
      : (await btn60Min.isVisible({ timeout: 2000 }).catch(() => false))
        ? btn60Min
        : anyCheckoutBtn;
    await checkoutBtn.click();

    // 5-1. 2-Step 결제 확인 화면에서 [카드 결제 시작] 버튼 명시적 터치
    const dailyStartPayBtn = page.locator('button:has-text("결제 시작")').first();
    await expect(dailyStartPayBtn).toBeVisible({ timeout: 5000 });
    await dailyStartPayBtn.click();

    // 6. 가상 결제 단말기 자동 승인 및 배정 완료 티켓/대시보드 복귀 확인
    await expect(
      page.locator('text=골프 타석 배정표')
        .or(page.locator('text=원하시는 서비스를 선택해 주세요'))
    ).toBeVisible({ timeout: 15000 });

    // 7. 배정표 팝업이 표출되어 있으면 [확인] 닫기 클릭
    const confirmBtn = page.locator('button').filter({ hasText: /확인/ }).last();
    if (await confirmBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await confirmBtn.click({ force: true });
    }

    // 8. 메인 대시보드 복귀 확인
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 10000 });
  });

  test('Pass 3: 회원 타석 이동 플로우 검증 (Bay Move Flow)', async ({ page }) => {
    // 0. 타석 11번 김골프 이용 중 상태로 설정 (자정 임박 23:00~23:59 구간에서도 당일 23:59 종료로 안전 보장)
    const nowKst = new Date(Date.now() + 9 * 3600 * 1000);
    const todayYmd = `${nowKst.getUTCFullYear()}${String(nowKst.getUTCMonth() + 1).padStart(2, '0')}${String(nowKst.getUTCDate()).padStart(2, '0')}`;
    const curHour = nowKst.getUTCHours();
    const curMin = nowKst.getUTCMinutes();
    const startHm = curHour >= 23 ? '2259' : `${String(curHour).padStart(2, '0')}${String(curMin).padStart(2, '0')}`;
    const endKst = new Date(nowKst.getTime() + 60 * 60 * 1000);
    const endHm = curHour >= 23 ? '2359' : `${String(endKst.getUTCHours()).padStart(2, '0')}${String(endKst.getUTCMinutes()).padStart(2, '0')}`;
    execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "
      UPDATE bays SET status = 'OCCUPIED', current_member_no = 'M260501', member_name = '김골프', start_time = datetime('now', 'localtime'), end_time = datetime('now', '+60 minutes', 'localtime') WHERE bay_no = 11;
      INSERT OR REPLACE INTO reservation_master (res_id, store_cd, resource_type, resource_no, member_no, guest_nm, hp_no, res_date, start_time, end_time, duration_min, prepare_min, lesson_type, max_capacity, res_type, status_cd, payment_status, payment_mode, companion_count, transfer_cnt, created_at, updated_at) VALUES ('KSK_MOVE_001', 'H01-SE-001', 'BAY', '11', 'M260501', '김골프', '010-1234-5678', '${todayYmd}', '${startHm}', '${endHm}', 60, 0, 'PRIVATE', 1, 'SLOT', 'USE', 'PAID', 'OFFLINE', 0, 0, datetime('now'), datetime('now'));
    "`);

    // 1. 대기 화면 진입
    await page.goto('/');
    await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

    // 2. 메인 대시보드에서 [타석 이동] 클릭
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
    await page.locator('text=타석 이동').first().click();

    // 3. 회원 인증 (전화번호 키패드 인증)
    await authenticateWithKeypad(page, '01012345678');

    // 4. 이동하실 타석 선택 화면 표출 확인
    await expect(page.locator('text=/이동하실 타석 선택|이동을 원하시는 빈 타석|이동하실 목적지 빈 타석/').first()).toBeVisible({ timeout: 10000 });

    // 5. 이동 목적지 빈 타석(18번) 카드 터치
    const targetBay = page.locator('span:text-is("18")').first();
    await expect(targetBay).toBeVisible({ timeout: 5000 });
    await targetBay.click();
    await page.waitForTimeout(500);

    // 하단 [타석 이동 확정] 버튼 또는 확인 모달 [타석 이동 확정] 버튼 클릭
    const moveConfirmBtn = page.locator('button:has-text("타석 이동 확정")').last();
    if (await moveConfirmBtn.isEnabled({ timeout: 3000 }).catch(() => false)) {
      await moveConfirmBtn.click();
    }

    // 타석 이동 완료 배정표 모달 표출 확인 및 닫기
    const moveModal = page.locator('text=/타석 이동.*(확인표|완료)|골프 타석 배정표/').first();
    await expect(moveModal).toBeVisible({ timeout: 10000 });
    const confirmCloseBtn = page.locator('button:has-text("확인")').last();
    await confirmCloseBtn.click({ force: true });

    // 메인 대시보드 복귀 확인
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 10000 });
  });

  test('Pass 4: 신규 간편 회원가입 및 등록 플로우 (Member Quick Registration)', async ({ page }) => {
    page.on('console', msg => console.log('PAGE LOG:', msg.text()));
    // 1. 대기 화면 진입
    await page.goto('/');
    await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

    // 2. 메인 대시보드에서 [회원가입] 클릭
    await page.locator('text=회원가입').first().click();
    await expect(page.getByRole('heading', { name: /신규 회원가입/ })).toBeVisible({ timeout: 5000 });

    // 3. 이름 입력: 가상 키보드 열어서 '김영' 입력 후 '입력 완료'
    const nameInput = page.locator('input[placeholder="여기를 터치하여 이름을 입력하세요"]');
    await nameInput.focus();
    await expect(page.locator('text=/가상 자판을 터치하여/')).toBeVisible({ timeout: 5000 });
    await page.locator('button:has-text("ㄱ")').click();
    await page.locator('button:has-text("ㅣ")').click();
    await page.locator('button:has-text("ㅁ")').click();
    await page.locator('button:has-text("ㅇ")').click();
    await page.locator('button:has-text("ㅕ")').click();
    await page.locator('button:has-text("ㅇ")').click();
    await page.locator('button:has-text("입력 완료")').click();

    // 4. 중복 방지 랜덤 휴대폰 번호 생성 (010 + 8자리 난수)
    const randSuffix = Math.floor(10000000 + Math.random() * 90000000).toString();
    const testDigits = ['0', '1', '0', ...randSuffix.split('')];
    for (const d of testDigits) {
      await page.locator(`button.kiosk-signup-num-key:text-is("${d}")`).first().click();
    }

    // 5. [전체 약관 동의] 클릭
    await page.locator('button:has-text("⚡ 전체 약관 동의 (필수 + 선택 혜택 알림)")').click();

    // 6. [다음 단계 (안면 등록) ›] 클릭
    const nextStepBtn = page.locator('button:has-text("다음 단계 (안면 등록) ›")');
    await expect(nextStepBtn).toBeEnabled({ timeout: 5000 });
    await nextStepBtn.click();

    // 7. 안면 등록 화면 표출 -> [등록 건너뛰기] 클릭
    await expect(page.locator('button:has-text("등록 건너뛰기")')).toBeVisible({ timeout: 5000 });
    await page.locator('button:has-text("등록 건너뛰기")').click();

    // 8. 신규 회원가입 완료 및 메인 대시보드 복귀 확인!
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 10000 });
  });

  test('Pass 5: 회원권/이용권 상품 매대 탐색 및 결제 플로우 (Product Shop & Membership Purchase)', async ({ page }) => {
    // 1. 대기 화면 진입
    await page.goto('/');
    await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

    // 2. 메인 대시보드에서 [회원권/상품 구매] 클릭 (회원·비회원 공용 상품 매대 직행)
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
    const shopMenuCard = page.locator('text=회원권/상품 구매').first();
    await expect(shopMenuCard).toBeVisible({ timeout: 5000 });
    await shopMenuCard.click();

    // 3. ProductShop 상품 매대 화면 표출 확인 (비회원 진입 시 먼저 매대 탐색 후 상품 선택 시 필요 인증 유도)
    await expect(
      page.locator('text=회원권 및 정기 서비스 구매')
        .or(page.locator('button:has-text("선택 및 결제")'))
        .first()
    ).toBeVisible({ timeout: 10000 });

    // 회원권 탭이 노출되어 있으면 선택 후 첫 상품 [선택 및 결제] 클릭
    const membershipTab = page.locator('button:has-text("회원권")').first();
    if (await membershipTab.isVisible({ timeout: 1500 }).catch(() => false)) {
      await membershipTab.click();
    }

    const buyBtn = page.locator('button:has-text("선택 및 결제")').first();
    await expect(buyBtn).toBeVisible({ timeout: 5000 });
    await buyBtn.click();

    // 3-2. 회원권·쿠폰 대형 상세 확인 모달 표출 확인 후 [결제 진행] 버튼 터치
    const detailModal = page.getByTestId('membership-detail-modal');
    await expect(detailModal).toBeVisible({ timeout: 5000 });
    const detailConfirmBtn = page.getByTestId('membership-detail-confirm-btn');
    await expect(detailConfirmBtn).toBeVisible({ timeout: 5000 });
    await detailConfirmBtn.click();

    // 4. 회원 전용 상품(회원권/쿠폰 등) 선택 시 회원 인증 모달 표출 -> 전화번호 키패드 인증 완료
    const authHeading = page.getByRole('heading', { name: /회원\s*(본인\s*)?인증/ });
    if (await authHeading.isVisible({ timeout: 2500 }).catch(() => false)) {
      await authenticateWithKeypad(page, '01012345678');
    }

    // 5-1. 2-Step 결제 확인 화면에서 [카드 결제 시작] 버튼 명시적 터치
    const shopStartPayBtn = page.locator('button:has-text("결제 시작")').first();
    await expect(shopStartPayBtn).toBeVisible({ timeout: 5000 });
    await shopStartPayBtn.click();

    // 6. 가상 결제 단말기 자동 승인 및 완료 모달 표출 확인
    await expect(
      page.getByRole('heading', { name: '결제 및 등록이 완료되었습니다!' })
    ).toBeVisible({ timeout: 15000 });

    const modalConfirmBtn = page.locator('button:has-text("확인")').last();
    await expect(modalConfirmBtn).toBeVisible({ timeout: 5000 });
    await modalConfirmBtn.click({ force: true });

    // 7. 메인 대시보드 안전 복귀 확인
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 10000 });
  });

  test('Pass 6: 라카 연장 선택 및 결제 플로우 (Locker Extend & Rental)', async ({ page }) => {
    // 1. 대기 화면 진입
    await page.goto('/');
    await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

    // 2. 메인 대시보드에서 [라카 대여/연장] 클릭
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
    const lockerMenuCard = page.locator('div.apple-card-hover:has(h3:has-text("라카"))')
      .or(page.locator('h3:has-text("라카")'))
      .first();
    await expect(lockerMenuCard).toBeVisible({ timeout: 5000 });
    await lockerMenuCard.click();

    // 3. 회원 인증 (전화번호 키패드 인증)
    await authenticateWithKeypad(page, '01012345678');

    // 5. LockerExtend 화면 표출 확인
    await expect(page.locator('text=개인 사물함 연장')).toBeVisible({ timeout: 10000 });

    // 3번 라카 카드 명시적 선택 (루트 div 오매칭 방지를 위해 data-testid 사용)
    const lockerTile = page.getByTestId('locker-item-3').first();
    if (await lockerTile.isVisible().catch(() => false)) {
      await lockerTile.click();
    }

    // 3번 라카 연장 상품 카드 클릭
    const extendProdCard = page.locator('.locker-product-card').first();
    await expect(extendProdCard).toBeVisible({ timeout: 5000 });
    await extendProdCard.click();

    // 2-Step 결제 확인 화면에서 [카드 결제 시작] 클릭
    const lockerStartPayBtn = page.locator('button:has-text("결제 시작")').first();
    await expect(lockerStartPayBtn).toBeVisible({ timeout: 5000 });
    await lockerStartPayBtn.click();

    // 6. 가상 결제 단말기 자동 승인 및 완료 모달 표출 확인
    await expect(
      page.getByRole('heading', { name: '결제 및 등록이 완료되었습니다!' })
    ).toBeVisible({ timeout: 15000 });

    const lockerModalConfirmBtn = page.locator('button:has-text("확인")').last();
    await expect(lockerModalConfirmBtn).toBeVisible({ timeout: 5000 });
    await lockerModalConfirmBtn.click({ force: true });

    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 10000 });
  });

  test('Pass 7: 모바일 사전 예약 타석 무인 체크인 전체 라이프사이클 (Check-in Golden Path)', async ({ page }) => {
    // 0. 당일 예약 레코드 DB 세팅 및 이전 테스트 영향 완전 격리
    //    Why: 23:00~23:59 심야 실행 시 target_item_id=NULL + payment_status='PAID' 예약은 CheckinTasks가
    //    비-기간권 유료 예약으로 간주해 즉시 자동 기동(USE)시켜 버리므로, CHECKIN_REQUIRED + PERIOD 계약에 맞춰
    //    테스트 전용 PERIOD 이용권(item_id=990701)을 target_item_id로 연결해 24시간 결정론적 체크인 대기를 보장한다.
    const todayKst = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date()).replace(/[^0-9]/g, '');
    const origCheckinPolicy = execSync(
      `sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "SELECT COALESCE(checkin_policy, 'IMMEDIATE_AUTO_START') FROM store_info WHERE store_cd = 'H01-SE-001';"`
    ).toString().trim() || 'IMMEDIATE_AUTO_START';

    execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "
      UPDATE store_info SET checkin_policy = 'CHECKIN_REQUIRED' WHERE store_cd = 'H01-SE-001';
      DELETE FROM reservation_master WHERE res_id LIKE 'KSK_%' OR (resource_type = 'BAY' AND resource_no IN ('11', '14', '15', '18'));
      DELETE FROM checkin_master WHERE res_id LIKE 'KSK_%' OR resource_no IN ('11', '14', '15', '18');
      DELETE FROM member_items WHERE item_id = 990701;
      INSERT INTO member_items (item_id, member_id, store_cd, product_id, product_nm, sub_type, start_dt, end_dt, total_count, rem_count, purchase_dt, status, created_at, updated_at, version_clock, deleted_at) VALUES (990701, COALESCE((SELECT id FROM members WHERE member_no = 'M260501' LIMIT 1), 'MEM-M260501'), 'H01-SE-001', 'P_TEST_PERIOD', 'E2E 체크인 테스트 기간권', 'PERIOD', '2026-01-01', '2099-12-31', 0, 0, '${todayKst}', 'ACTIVE', datetime('now'), datetime('now'), datetime('now'), 0);
      UPDATE usage_master SET status_cd = 'FINISHED' WHERE facility_type = 'BAY' AND facility_no IN (11, 14, 15, 18) AND status_cd IN ('RUN', 'ACTIVE', 'IN_USE');
      UPDATE bays SET status = 'AVAILABLE', current_member_no = NULL, lock_terminal_id = NULL, lock_expired_at = NULL, prepare_started_at = NULL, prepare_expired_at = NULL, start_time = NULL, end_time = NULL WHERE bay_no IN (11, 14, 15, 18);
      INSERT INTO reservation_master (res_id, store_cd, resource_type, resource_no, member_no, target_item_id, guest_nm, hp_no, res_date, start_time, end_time, duration_min, prepare_min, lesson_type, max_capacity, res_type, status_cd, payment_status, payment_mode, companion_count, transfer_cnt, created_at, updated_at) VALUES ('KSK_CHK_001', 'H01-SE-001', 'BAY', '11', 'M260501', 990701, '김골프', '010-1234-5678', '${todayKst}', '2300', '2359', 50, 0, 'PRIVATE', 1, 'SLOT', 'RSV', 'PAID', 'OFFLINE', 0, 0, datetime('now'), datetime('now'));
    "`);

    try {
      // 1. 대기 화면 진입
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await expect(page.locator('text=화면을 터치하여 시작하세요')).toBeVisible({ timeout: 10000 });
      await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

      // 2. 메인 대시보드에서 [예약 타석 체크인] 클릭
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
      const checkinBtn = page.locator('text=예약 타석 체크인').first();
      await expect(checkinBtn).toBeVisible({ timeout: 5000 });
      await checkinBtn.click();

      // 3. 회원 인증 (전화번호 키패드 인증)
      await authenticateWithKeypad(page, '01012345678');

      // 4. 사전 예약 타석 체크인 화면 (CheckinSelect) 표출 확인
      await expect(page.locator('text=사전 예약 타석 체크인')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('text=11번 타석')).toBeVisible({ timeout: 5000 });

      // 5. [체크인] 클릭
      const doCheckinBtn = page.locator('button:has-text("체크인")').first();
      await expect(doCheckinBtn).toBeVisible({ timeout: 5000 });
      await doCheckinBtn.click();

      // 6. 배정 완료 배정표/사전체크인 확인표 모달 표출 확인
      await expect(page.locator('text=/사전 체크인 접수 확인표|골프 타석 배정표/')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('text=/배정 위치|배정 타석/')).toBeVisible();

      const confirmBtn = page.locator('button:has-text("확인")').last();
      if (await confirmBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await confirmBtn.click({ force: true });
      }

      // 7. 메인 대시보드 복귀 확인
      await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 10000 });

      // 8. 백엔드 DB 상태 교차 검증 (Zero-Assumption: reservation_master status_cd = 'CHK'/'PREPARE', checkin_master COMPLETED)
      const resStatus = execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "SELECT status_cd FROM reservation_master WHERE res_id = 'KSK_CHK_001';"`)
        .toString().trim();
      expect(['CHK', 'PREPARE', 'USE']).toContain(resStatus);

      const checkinStatus = execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "SELECT status_cd FROM checkin_master WHERE res_id = 'KSK_CHK_001';"`)
        .toString().trim();
      expect(checkinStatus).toBe('COMPLETED');
    } finally {
      const safePolicy = origCheckinPolicy.replace(/[^A-Z0-9_]/gi, '') || 'IMMEDIATE_AUTO_START';
      execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "
        UPDATE store_info SET checkin_policy = '${safePolicy}' WHERE store_cd = 'H01-SE-001';
        DELETE FROM checkin_master WHERE res_id = 'KSK_CHK_001';
        DELETE FROM reservation_master WHERE res_id = 'KSK_CHK_001';
        UPDATE usage_master SET status_cd = 'FINISHED' WHERE facility_type = 'BAY' AND facility_no = 11 AND status_cd IN ('RUN', 'ACTIVE', 'IN_USE');
        UPDATE bays SET status = 'AVAILABLE', current_member_no = NULL, lock_terminal_id = NULL, lock_expired_at = NULL, prepare_started_at = NULL, prepare_expired_at = NULL, start_time = NULL, end_time = NULL WHERE bay_no = 11;
        DELETE FROM member_items WHERE item_id = 990701;
      "`);
    }
  });

  test('Pass 8: 키패드 전화번호 조회 및 취소/예외 방어 (Keypad Search & Safe Cancel Guard)', async ({ page }) => {
    // 0. 타석 15번 상태 초기화 (이전 테스트 영향 격리)
    execSync(`sqlite3 -cmd ".timeout 5000" "${DB_PATH}" "UPDATE bays SET status = 'AVAILABLE', current_member_no = NULL, lock_terminal_id = NULL, lock_expired_at = NULL, prepare_started_at = NULL, prepare_expired_at = NULL, start_time = NULL, end_time = NULL WHERE bay_no = 15;"`);

    // 1. 대기 화면 진입
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('text=화면을 터치하여 시작하세요')).toBeVisible({ timeout: 10000 });
    await page.locator('text=화면을 터치하여 시작하세요').click();
    await page.waitForTimeout(380);

    // 2. 메인 대시보드에서 [연습타석 배정] 클릭
    await expect(page.locator('text=원하시는 서비스를 선택해 주세요')).toBeVisible({ timeout: 5000 });
    await page.locator('text=/(연습)?타석 배정/').first().click();

    // 3. 15번 빈 타석 카드 클릭 후 보유 회원권 배정 진입
    await expect(page.getByRole('button', { name: '1F' })).toBeVisible({ timeout: 10000 });
    const bayTile15 = page.locator('span:text-is("15")').first();
    await expect(bayTile15).toBeVisible({ timeout: 5000 });
    await bayTile15.click();

    const decisionHeading15 = page.locator('text=배정 방식을 선택해 주세요');
    await expect(decisionHeading15).toBeVisible({ timeout: 5000 });
    await page.locator('text=보유 회원권으로 배정').click();

    // 4. 회원 인증 모달에서 [전화번호] 탭 전환
    const keypadTab = page.locator('button:has-text("전화번호")').first();
    await expect(keypadTab).toBeVisible({ timeout: 5000 });
    await keypadTab.click();

    // 5. 가상 키패드로 미등록 번호(010-0000-9999) 입력 테스트 (400ms 자동조회 또는 수동 버튼 조회)
    for (const char of ['0', '1', '0', '0', '0', '0', '0', '9', '9', '9', '9']) {
      await page.locator(`button.kiosk-signup-num-key:text-is("${char}")`).first().click();
    }
    
    const notFoundText = page.locator('text=/등록되지 않은 모바일 회원/');
    if (!(await notFoundText.isVisible({ timeout: 800 }).catch(() => false))) {
      const submitBtn = page.locator('button:has-text("회원 조회하기")');
      if (await submitBtn.isEnabled().catch(() => false)) {
        await submitBtn.click().catch(() => {});
      }
    }

    await expect(notFoundText).toBeVisible({ timeout: 5000 });

    // 6. [돌아가기] 클릭 시 크래시 없이 타석 맵 또는 배정 선택 모달로 안전 복귀
    const backBtn = page.locator('button:has-text("돌아가기")').first();
    await expect(backBtn).toBeVisible();
    await backBtn.click();

    await expect(
      page.locator('text=원하시는 서비스를 선택해 주세요')
        .or(page.locator('text=배정 방식을 선택해 주세요'))
        .or(page.getByRole('button', { name: '1F' }))
    ).toBeVisible({ timeout: 10000 });
  });

});
