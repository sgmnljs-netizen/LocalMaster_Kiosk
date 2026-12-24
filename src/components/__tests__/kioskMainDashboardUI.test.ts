import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import KioskMainDashboard, {
  FaceSelfEnrollTopNoticeBoard,
  insertFaceSelfEnrollIntoSubMenus,
  resolveEffectiveFaceSelfEnrollPlacement,
  resolveKioskDashboardLayoutMetrics,
  shouldAllowDashboardCardTap,
  sortKioskDashboardMenus,
} from '../MainPage/KioskMainDashboard';
import { normalizeApiUrl } from '../../stores/kioskSettings';
import { KioskBottomBar } from '../KioskBottomBar';
import type { Bay, KioskMenuConfig } from '../../services/api';

const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
  setItem: (k: string, v: string) => storageMap.set(k, String(v)),
  removeItem: (k: string) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};
(globalThis as unknown as { localStorage: typeof mockLocalStorage }).localStorage = mockLocalStorage;

const baseProps = {
  lang: 'KO' as const,
  onPracticeTeebox: () => {},
  onPar3Allocation: () => {},
  onPurchaseMembership: () => {},
  onMoveBay: () => {},
  onLockerExtend: () => {},
  onSignUp: () => {},
};

describe('KioskMainDashboard UI 시각 위계 · 가용 집계 · 커스텀 메뉴 계약 검증', () => {
  beforeEach(() => {
    storageMap.clear();
  });

  it('MD-01: 전광판 노출(onReturnToIntro 존재) 시 지점 Eyebrow를 중앙 표출하고 골포스/로컬마스터 접두어를 정규화하며 이모지를 배제한다', () => {
    const html = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        storeName: '골포스 국립군산대학교 골프학습장',
        onReturnToIntro: () => {},
        onCheckin: () => {},
      })
    );

    expect(html).toContain('국립군산대학교 골프학습장');
    expect(html).not.toContain('골포스 국립군산대학교');
    expect(html).toContain('decision-btn-emerald dashboard-hero-tactile-btn');
    expect(html).toContain('dashboard-hero-snow-btn');
    expect(html).toContain('dashboard-sub-cta');
    expect(html).toContain('dashboard-signup-cta');
    expect(html).toContain('라카 연장');
    expect(html).not.toContain('👤');
    expect(html).not.toContain('📌');
    expect(html).not.toContain('⚡');
    expect(html).not.toContain('⛳');
    expect(html).not.toContain('→');
  });

  it('MD-02: HIDDEN 모드(onReturnToIntro 미전달) 시 지점 배지를 중복 표출하지 않고, bays 기준 실시간 즉시 이용 석수(정지·레슨·공부족 제외)를 정확히 산출한다', () => {
    const bays: Bay[] = [
      { bay_no: 1, zone_code: 'BAY', status: 'AVAILABLE', is_active: true, ball_box_detected: true },
      { bay_no: 2, zone_code: 'BAY', status: 'AVAILABLE', is_active: true, is_paused: true, ball_box_detected: true },
      { bay_no: 3, zone_code: 'BAY', status: 'AVAILABLE', is_active: true, is_lesson_only: true, ball_box_detected: true },
      { bay_no: 4, zone_code: 'BAY', status: 'AVAILABLE', is_active: true, ball_box_status: 'EMPTY' },
      { bay_no: 5, zone_code: 'BAY', status: 'OCCUPIED', is_active: true, minutes_left: 20 },
      { bay_no: 99, zone_code: 'PAR3', status: 'AVAILABLE', is_active: true },
    ];

    const availableHtml = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        storeName: '로컬마스터 강남점',
        bays,
      })
    );

    expect(availableHtml).not.toContain('강남점');
    expect(availableHtml).toContain('즉시 이용 1석');

    const waitlistHtml = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        bays: [{ bay_no: 1, zone_code: 'BAY', status: 'OCCUPIED', is_active: true, minutes_left: 15 }],
      })
    );
    expect(waitlistHtml).toContain('대기 예약 가능');
  });

  it('MD-03: 커스텀 메뉴(CUSTOM_VIP)가 타석 이동(CHANGE_BAY) default 분기로 오염되지 않고 서비스 이용하기 CTA를 표출한다', () => {
    const menus: KioskMenuConfig[] = [
      {
        menu_id: 'ALLOCATE_DAILY',
        menu_name: '연습타석 배정',
        description: '바로 배정',
        zone_ids: [],
        is_active: true,
        sort_order: 1,
        icon_type: 'TARGET',
      },
      {
        menu_id: 'CUSTOM_VIP_LOUNGE',
        menu_name: 'VIP 라운지 안내',
        description: '프리미엄 회원 라운지 이용 안내',
        zone_ids: [],
        is_active: true,
        sort_order: 2,
        icon_type: 'COMPASS',
      },
    ];

    const html = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        kioskMenuConfigs: menus,
      })
    );

    expect(html).toContain('VIP 라운지 안내');
    expect(html).toContain('맞춤 서비스');
    expect(html).toContain('서비스 이용하기');
    expect(html).not.toContain('타석 이동하기');
  });

  it('MD-04: sort_order=0 우선순위를 보존하고, 350ms 이내 카드 연타 차단 및 비HTTP API URL 폴백을 검증한다', () => {
    const sorted = sortKioskDashboardMenus([
      {
        menu_id: 'LOCKER',
        menu_name: '라카 연장',
        description: '',
        zone_ids: [],
        is_active: true,
        sort_order: 2,
        icon_type: 'LOCKER',
      },
      {
        menu_id: 'ALLOCATE_DAILY',
        menu_name: '연습타석 배정',
        description: '',
        zone_ids: [],
        is_active: true,
        sort_order: 0,
        icon_type: 'TARGET',
      },
    ]);
    expect(sorted.map((m) => m.menu_id)).toEqual(['ALLOCATE_DAILY', 'LOCKER']);

    expect(shouldAllowDashboardCardTap(0, 1000)).toBe(true);
    expect(shouldAllowDashboardCardTap(1000, 1200)).toBe(false);
    expect(shouldAllowDashboardCardTap(1000, 1350)).toBe(true);

    expect(normalizeApiUrl('javascript:alert(1)')).toBe('http://127.0.0.1:8000/api');
    expect(normalizeApiUrl('file:///C:/kiosk/index.html')).toBe('http://127.0.0.1:8000/api');
  });

  it('MD-05: 서브 메뉴 3개(홀수·파3 미포함) 시 3열 축소 금지·1순위 풀폭 와이드 + 하단 2열 및 회원·부가 구분선을 표출하고, 파3 포함 4개(짝수) 시 2x2 대칭과 함께 구분선 문구를 자동 은닉한다', () => {
    const threeSubHtml = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
        menuOverrides: { PAR3: false },
      })
    );
    expect(threeSubHtml).toContain('회원 · 부가 서비스');
    expect(threeSubHtml).toContain('grid-template-columns:1fr 1fr');
    expect(threeSubHtml).not.toContain('repeat(3, 1fr)');
    expect(threeSubHtml).toContain('grid-column:1 / -1');
    expect(threeSubHtml).toContain('회원권/상품 구매');
    expect(threeSubHtml).toContain('라카 연장');
    expect(threeSubHtml).toContain('타석 이동');

    const fourSubHtml = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
      })
    );
    expect(fourSubHtml).not.toContain('회원 · 부가 서비스');
    expect(fourSubHtml).toContain('grid-template-columns:1fr 1fr');
    expect(fourSubHtml).not.toContain('grid-column:1 / -1');
    expect(fourSubHtml).toContain('파3 코스 배정');
  });

  it('MD-06 (BUG-07): 3층 전광판 하단 1,254px 예산에서 주차 배너 ON 또는 5개+ 서브메뉴 시 밀집 압축을 활성화해 하단 잘림을 차단한다', () => {
    const m3Parking = resolveKioskDashboardLayoutMetrics({
      subMenuCount: 3,
      hasParkingBanner: true,
      isDispenserMode: false,
    });
    expect(m3Parking.isDenseSubGrid).toBe(true);
    expect(m3Parking.heroMinHeightPx).toBeLessThanOrEqual(260);
    // 3서브(1와이드+1행2열)+회원가입+주차배너 총 최소높이 예산 <= 1,254px
    const h3Parking =
      22 + 124 + m3Parking.outerGapPx + m3Parking.heroMinHeightPx +
      m3Parking.bentoGapPx + (20 + 12 + m3Parking.wideCardMinHeightPx + 14 + m3Parking.subCardMinHeightPx) +
      m3Parking.bentoGapPx + m3Parking.signupMinHeightPx +
      m3Parking.bentoGapPx + m3Parking.parkingMinHeightPx;
    expect(h3Parking).toBeLessThanOrEqual(1254);

    const m5Parking = resolveKioskDashboardLayoutMetrics({
      subMenuCount: 5,
      hasParkingBanner: true,
      isDispenserMode: false,
    });
    expect(m5Parking.isUltraDenseLayout).toBe(true);
    const h5Parking =
      18 + 124 + m5Parking.outerGapPx + m5Parking.heroMinHeightPx +
      m5Parking.bentoGapPx + (m5Parking.wideCardMinHeightPx + 2 * m5Parking.subCardMinHeightPx + 24) +
      m5Parking.bentoGapPx + m5Parking.signupMinHeightPx +
      m5Parking.bentoGapPx + m5Parking.parkingMinHeightPx;
    expect(h5Parking).toBeLessThanOrEqual(1254);

    const html = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
        onOpenParking: () => {},
        parkingConfig: {
          enabled: true,
          url: 'https://parking.example.com/store',
          buttonLabel: '주차할인 등록',
          idleTimeoutSec: 60,
        },
      })
    );
    expect(html).toContain('kiosk-parking-btn');
    expect(html).toContain('min-height:236px');
  });

  it('MD-07 (BUG-08): 소문자/별칭 메뉴 ID(allocate_daily, register, par3, change_bay)도 표준 ID로 정규화해 히어로/가입/파3 배치를 유지한다', () => {
    const aliasMenus: KioskMenuConfig[] = [
      { menu_id: 'allocate_daily', menu_name: '연습타석 배정', description: '바로 배정', zone_ids: [], is_active: true, sort_order: 1, icon_type: 'TARGET' },
      { menu_id: 'par3', menu_name: '파3 코스 배정', description: '야외 파3', zone_ids: [], is_active: true, sort_order: 2, icon_type: 'PAR3' },
      { menu_id: 'change_bay', menu_name: '타석 이동', description: '이동', zone_ids: [], is_active: true, sort_order: 3, icon_type: 'REPEAT' },
      { menu_id: 'register', menu_name: '신규 회원가입', description: '가입', zone_ids: [], is_active: true, sort_order: 4, icon_type: 'USER_PLUS' },
    ];
    const html = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        kioskMenuConfigs: aliasMenus,
      })
    );
    // allocate_daily -> 히어로, register -> 하단 배너, par3 -> 파3 테마, change_bay -> 타석 이동 테마
    expect(html).toContain('dashboard-hero-tactile-btn');
    expect(html).toContain('dashboard-signup-cta');
    expect(html).toContain('파3 배정하기');
    expect(html).toContain('타석 이동하기');
  });

  it('MD-08: 셀프 안면등록(faceSelfEnrollEnabled) 기본 OFF 미노출, ON 기본(MAIN_GRID)은 회원권 구매 좌측 2x2 배치, BOTTOM_ROW는 Row 3 2열 분할 및 Zero-Emoji를 유지한다', () => {
    const htmlOff = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onOpenFaceSelfEnroll: () => {},
      })
    );
    expect(htmlOff).not.toContain('kiosk-face-self-enroll-btn');
    expect(htmlOff).not.toContain('kiosk-row3-split-grid');

    // 순수 헬퍼 검증: 일반 매장(3->4) 및 파3 매장(4->5) 모두 [회원권/상품 구매] 직전(좌측)에 삽입
    const standardSubs: KioskMenuConfig[] = [
      { menu_id: 'PURCHASE_PRODUCT', menu_name: '회원권/상품 구매', description: '', zone_ids: [], is_active: true, sort_order: 3, icon_type: 'SHOP' },
      { menu_id: 'LOCKER', menu_name: '라카 연장', description: '', zone_ids: [], is_active: true, sort_order: 4, icon_type: 'LOCKER' },
      { menu_id: 'MOVE_BAY', menu_name: '타석 이동', description: '', zone_ids: [], is_active: true, sort_order: 5, icon_type: 'REPEAT' },
    ];
    expect(insertFaceSelfEnrollIntoSubMenus(standardSubs, true, 'KO').map((m) => m.menu_id)).toEqual([
      'FACE_SELF_ENROLL',
      'PURCHASE_PRODUCT',
      'LOCKER',
      'MOVE_BAY',
    ]);
    const par3Subs: KioskMenuConfig[] = [
      { menu_id: 'PAR3', menu_name: '파3 코스 배정', description: '', zone_ids: [], is_active: true, sort_order: 2, icon_type: 'PAR3' },
      ...standardSubs,
    ];
    expect(insertFaceSelfEnrollIntoSubMenus(par3Subs, true, 'KO').map((m) => m.menu_id)).toEqual([
      'PAR3',
      'FACE_SELF_ENROLL',
      'PURCHASE_PRODUCT',
      'LOCKER',
      'MOVE_BAY',
    ]);

    // Case 1: 기본 위치 MAIN_GRID (회원권/상품 구매 좌측 대형 카드, Row 3 중복 없음)
    const htmlMainGrid = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        menuOverrides: { PAR3: false },
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'MAIN_GRID',
        onOpenFaceSelfEnroll: () => {},
      })
    );
    expect(htmlMainGrid).toContain('kiosk-face-self-enroll-btn');
    expect(htmlMainGrid).not.toContain('kiosk-row3-split-grid');
    expect(htmlMainGrid.match(/kiosk-face-self-enroll-btn/g)?.length).toBe(1);
    expect(htmlMainGrid.indexOf('kiosk-face-self-enroll-btn')).toBeLessThan(
      htmlMainGrid.indexOf('회원권/상품 구매')
    );
    expect(htmlMainGrid).toContain('안면 등록하기');
    expect(htmlMainGrid).toContain('(기존 미등록 회원)');
    expect(htmlMainGrid).toContain('최초 1회');
    expect(htmlMainGrid).toContain('dashboard-signup-cta');
    expect(htmlMainGrid).not.toContain('👤');
    expect(htmlMainGrid).not.toContain('🙂');
    expect(htmlMainGrid).not.toContain('→');

    // Case 2: BOTTOM_ROW (Row 3 2열 분할, 수직 높이 0px 증가)
    const htmlBottom = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'BOTTOM_ROW',
        onOpenFaceSelfEnroll: () => {},
      })
    );
    expect(htmlBottom).toContain('kiosk-row3-split-grid');
    expect(htmlBottom).toContain('kiosk-face-self-enroll-btn');
    expect(htmlBottom.match(/kiosk-face-self-enroll-btn/g)?.length).toBe(1);
    expect(htmlBottom).toContain('안면 등록');
    expect(htmlBottom).toContain('(기존 미등록 회원)');
    expect(htmlBottom).toContain('최초 1회');
    expect(htmlBottom).toContain('dashboard-signup-cta');
    // B2/M3 가드: 가로 flex 카드 내 .dashboard-sub-cta의 width:100% 붕괴 방지(width:auto) 및 2열 래핑 차단(flex-wrap:nowrap)
    expect(htmlBottom).toContain('width:auto');
    expect(htmlBottom).toContain('flex-wrap:nowrap');
    expect(htmlBottom).not.toContain('👤');
    expect(htmlBottom).not.toContain('🙂');
    expect(htmlBottom).not.toContain('→');

    const htmlOnlyFaceBottom = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        menuOverrides: { SIGNUP: false },
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'BOTTOM_ROW',
        onOpenFaceSelfEnroll: () => {},
      })
    );
    expect(htmlOnlyFaceBottom).not.toContain('kiosk-row3-split-grid');
    expect(htmlOnlyFaceBottom).toContain('kiosk-face-self-enroll-btn');
    expect(htmlOnlyFaceBottom).toContain('안면 등록하기');
    expect(htmlOnlyFaceBottom).toContain('(기존 미등록 회원)');

    // Case 3 (H1 회귀 가드): 파3 매장(4->5개) + MAIN_GRID + 주차배너 ON 시 UltraDense 내부 치수(44px 아이콘·46px CTA·54px Hero CTA·1줄 말줄임) 실질 압축 보장
    const htmlUltraDense = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'MAIN_GRID',
        onOpenFaceSelfEnroll: () => {},
        parkingConfig: {
          enabled: true,
          url: 'https://parking.example.com/register',
          buttonLabel: '주차 등록',
          idleTimeoutSec: 60,
          popupWidthPct: 86,
          popupHeightPct: 72,
        },
        onOpenParking: () => {},
      })
    );
    expect(htmlUltraDense).toContain('kiosk-face-self-enroll-btn');
    expect(htmlUltraDense).toContain('kiosk-parking-btn');
    expect(htmlUltraDense).toContain('width:44px;height:44px');
    expect(htmlUltraDense).toContain('height:46px');
    expect(htmlUltraDense).toContain('height:54px');
    expect(htmlUltraDense).toContain('text-overflow:ellipsis');

    // Case 4 (H2 회귀 가드): KioskBottomBar는 FACE_SELF_ENROLL 단계에서 자체 은닉하여 ENROLLING 이탈 차단
    const bottomBarHtml = renderToStaticMarkup(
      React.createElement(KioskBottomBar, {
        lang: 'KO',
        step: 'FACE_SELF_ENROLL',
        onGoHome: () => {},
        onGoBack: () => {},
      })
    );
    expect(bottomBarHtml).toBe('');
  });

  it('MD-09: 회원권/상품 구매 카드는 비회원 일반상품 구매 지원에 맞춰 회원·비회원 배지를 표출하고 라카 연장·타석 이동만 회원전용 배지를 유지한다', () => {
    const htmlKo = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
      })
    );
    expect(htmlKo).toContain('회원 · 비회원');
    expect(htmlKo).toContain('회원권·횟수권 및 매장 상품을 간편하게 구매합니다.');
    // 라카 연장 + 타석 이동 2개 카드만 회원전용 배지 유지 (회원권/상품 구매는 제외)
    expect(htmlKo.match(/회원전용/g)?.length).toBe(2);

    const htmlOnlyPurchase = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        menuOverrides: { PAR3: false, LOCKER: false, MOVE_BAY: false },
      })
    );
    expect(htmlOnlyPurchase).toContain('회원 · 비회원');
    expect(htmlOnlyPurchase).not.toContain('회원전용');

    const htmlEn = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        lang: 'EN',
        menuOverrides: { PAR3: false, LOCKER: false, MOVE_BAY: false },
      })
    );
    expect(htmlEn).toContain('MEMBER &amp; GUEST');
    expect(htmlEn).not.toContain('MEMBER ONLY');
  });

  it('MD-10: 타석 현황판 없음(HIDDEN)+일반 모드에서는 UltraDense 압축을 해제하고 화면 중앙·여유 간격으로 배치하며 볼배급 모드는 원형 유지한다', () => {
    // 1) HIDDEN + STANDARD + 5서브(주차 OFF): 여유 중앙 레이아웃 + 충분한 상하 간격 + 1,816px 예산 준수
    const mHidden5 = resolveKioskDashboardLayoutMetrics({
      subMenuCount: 5,
      hasParkingBanner: false,
      isDispenserMode: false,
      topDashboardHidden: true,
    });
    expect(mHidden5.isSpaciousCentered).toBe(true);
    expect(mHidden5.isUltraDenseLayout).toBe(false);
    expect(mHidden5.isDenseSubGrid).toBe(false);
    expect(mHidden5.outerGapPx).toBeGreaterThanOrEqual(32);
    expect(mHidden5.bentoGapPx).toBeGreaterThanOrEqual(24);
    expect(mHidden5.heroMinHeightPx).toBeGreaterThanOrEqual(320);
    expect(mHidden5.subCardMinHeightPx).toBeGreaterThanOrEqual(250);

    // 2) HIDDEN + STANDARD + 5서브 + 주차 배너 ON(최악 스택): 1,816px 가용 높이 내 무클리핑 보장
    const mHidden5Parking = resolveKioskDashboardLayoutMetrics({
      subMenuCount: 5,
      hasParkingBanner: true,
      isDispenserMode: false,
      topDashboardHidden: true,
    });
    expect(mHidden5Parking.isSpaciousCentered).toBe(true);
    expect(mHidden5Parking.isUltraDenseLayout).toBe(false);
    const totalHidden5Parking =
      42 + 92 + mHidden5Parking.outerGapPx + mHidden5Parking.heroMinHeightPx +
      mHidden5Parking.bentoGapPx +
      (mHidden5Parking.wideCardMinHeightPx + 2 * mHidden5Parking.subCardMinHeightPx + 2 * mHidden5Parking.subGridGapPx) +
      mHidden5Parking.bentoGapPx + mHidden5Parking.signupMinHeightPx +
      mHidden5Parking.bentoGapPx + mHidden5Parking.parkingMinHeightPx;
    expect(totalHidden5Parking).toBeLessThanOrEqual(1816);

    // 3) BALL_DISPENSER 모드는 topDashboardHidden=true여도 볼배급 전용 치수·정렬 원형 100% 보존
    const mDispenserHidden = resolveKioskDashboardLayoutMetrics({
      subMenuCount: 3,
      hasParkingBanner: false,
      isDispenserMode: true,
      topDashboardHidden: true,
    });
    expect(mDispenserHidden.isSpaciousCentered).toBe(false);
    expect(mDispenserHidden.heroMinHeightPx).toBe(320);
    expect(mDispenserHidden.subCardMinHeightPx).toBe(292);

    // 4) SSR HTML 검증: HIDDEN + 5서브에서 중앙 정렬·spacious-centered·회원가입 바닥 뚝떨어짐 제거
    const htmlHidden = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'MAIN_GRID',
        onOpenFaceSelfEnroll: () => {},
        topDashboardHidden: true,
        uiTheme: 'LUXURY_V2',
      })
    );
    expect(htmlHidden).toContain('data-layout-mode="spacious-centered"');
    expect(htmlHidden).toContain('justify-content:center');
    expect(htmlHidden).toContain('flex:0 0 auto');
    expect(htmlHidden).toContain('animation-delay:0.4s;margin-top:6px');
    expect(htmlHidden).not.toContain('animation-delay:0.4s;margin-top:auto');

    // 5) BALL_DISPENSER HTML 검증: spacious-centered 미적용 & flex-start 유지
    const htmlDispenser = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        operationMode: 'BALL_DISPENSER',
        topDashboardHidden: true,
      })
    );
    expect(htmlDispenser).not.toContain('data-layout-mode="spacious-centered"');
    expect(htmlDispenser).toContain('justify-content:flex-start');
  });

  it('MD-11: 안면 등록 TOP_BANNER(최상단 공지 강조)는 일반 모드 현황판 숨김 및 볼배급기 모드에서 최상단에 배치되고, 일반 모드 현황판 표시 시에만 MAIN_GRID로 안전 폴백한다', () => {
    // 1) 순수 판정기 검증
    expect(resolveEffectiveFaceSelfEnrollPlacement('TOP_BANNER', true, false)).toBe('TOP_BANNER');
    expect(resolveEffectiveFaceSelfEnrollPlacement('TOP_BANNER', false, false)).toBe('MAIN_GRID');
    expect(resolveEffectiveFaceSelfEnrollPlacement('TOP_BANNER', true, true)).toBe('TOP_BANNER');
    expect(resolveEffectiveFaceSelfEnrollPlacement('TOP_BANNER', false, true)).toBe('TOP_BANNER');
    expect(resolveEffectiveFaceSelfEnrollPlacement('BOTTOM_ROW', false, false)).toBe('BOTTOM_ROW');

    // 2) HIDDEN + STANDARD + TOP_BANNER + 파3 매장(서브 4개): 최상단 공지 노출 + 본문 2x2 대칭(grid-column:1 / -1 와이드 없음) + Zero-Emoji
    const htmlTopBanner = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'TOP_BANNER',
        onOpenFaceSelfEnroll: () => {},
        topDashboardHidden: true,
        uiTheme: 'LUXURY_V2',
      })
    );
    expect(htmlTopBanner).toContain('data-testid="kiosk-face-self-enroll-btn"');
    expect(htmlTopBanner).toContain('data-placement="TOP_BANNER"');
    expect(htmlTopBanner.match(/kiosk-face-self-enroll-btn/g)?.length).toBe(1);
    expect(htmlTopBanner.indexOf('data-placement="TOP_BANNER"')).toBeLessThan(
      htmlTopBanner.indexOf('원하시는 서비스를 선택해 주세요')
    );
    expect(htmlTopBanner).toContain('기존 미등록 회원 필독');
    expect(htmlTopBanner).toContain('기존 회원님은 이용 전 먼저');
    expect(htmlTopBanner).toContain('안면인식 등록');
    expect(htmlTopBanner).toContain('지금 안면 등록하기');
    expect(htmlTopBanner).toContain('#F4EFE3');
    expect(htmlTopBanner).toContain('#8A6B38');
    expect(htmlTopBanner).toContain('휴대폰 번호 조회');
    expect(htmlTopBanner).toContain('카메라 정면 3초 촬영');
    // 파3 포함 4개 서브메뉴가 2x2 대칭 복원되어 풀폭 와이드 카드가 사라져야 함
    expect(htmlTopBanner).not.toContain('grid-column:1 / -1');
    expect(htmlTopBanner).not.toContain('→');
    expect(htmlTopBanner).not.toContain('📣');

    // 2-2) KioskApp y=0 도킹 모드 검증: docked=true 상단 보드(지점명+시계 통합) + topNoticeDockedInShell=true 시 내부 중복 렌더 생략
    const htmlDockedBoard = renderToStaticMarkup(
      React.createElement(FaceSelfEnrollTopNoticeBoard, {
        lang: 'KO',
        docked: true,
        storeLabel: 'GOLF CLUB',
        onStartEnroll: () => {},
      })
    );
    expect(htmlDockedBoard).toContain('data-docked="true"');
    expect(htmlDockedBoard).toContain('GOLF CLUB');
    expect(htmlDockedBoard).toContain('안면인식 도입 집중 안내');
    expect(htmlDockedBoard).toContain('font-size:58px');

    const htmlDockedShellDashboard = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'TOP_BANNER',
        onOpenFaceSelfEnroll: () => {},
        topDashboardHidden: true,
        topNoticeDockedInShell: true,
      })
    );
    expect(htmlDockedShellDashboard).not.toContain('kiosk-face-self-enroll-btn');
    expect(htmlDockedShellDashboard).not.toContain('grid-column:1 / -1');

    // 3) 일반 모드 현황판 표시(topDashboardHidden=false) 시 TOP_BANNER -> MAIN_GRID 자동 안전 폴백
    const htmlFallbackVisible = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        onCheckin: () => {},
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'TOP_BANNER',
        onOpenFaceSelfEnroll: () => {},
        topDashboardHidden: false,
      })
    );
    expect(htmlFallbackVisible).toContain('data-testid="kiosk-face-self-enroll-btn"');
    expect(htmlFallbackVisible).not.toContain('data-placement="TOP_BANNER"');
    expect(htmlFallbackVisible.indexOf('원하시는 서비스를 선택해 주세요')).toBeLessThan(
      htmlFallbackVisible.indexOf('kiosk-face-self-enroll-btn')
    );

    // 4) BALL_DISPENSER 모드에서 TOP_BANNER 선택 시 최상단 공지 보드에 영업시간·1·2층 배급기 상태 통합 + 쉘 도킹 중복 생략
    const htmlDockedDispenserBoard = renderToStaticMarkup(
      React.createElement(FaceSelfEnrollTopNoticeBoard, {
        lang: 'KO',
        docked: true,
        storeLabel: '중계골프연습장',
        dispenserInfo: {
          openTime: '07:00',
          closeTime: '22:00',
          is24h: false,
          plcOnline: true,
        },
        onStartEnroll: () => {},
      })
    );
    expect(htmlDockedDispenserBoard).toContain('data-testid="face-top-banner-dispenser-meta"');
    expect(htmlDockedDispenserBoard).toContain('07:00 ~ 22:00');
    expect(htmlDockedDispenserBoard).toContain('1·2층 배급기 정상');
    expect(htmlDockedDispenserBoard).toContain('중계골프연습장');

    const htmlDockedDispenserOffline = renderToStaticMarkup(
      React.createElement(FaceSelfEnrollTopNoticeBoard, {
        lang: 'KO',
        docked: true,
        storeLabel: '중계골프연습장',
        dispenserInfo: {
          openTime: '07:00',
          closeTime: '22:00',
          is24h: false,
          plcOnline: false,
        },
        onStartEnroll: () => {},
      })
    );
    expect(htmlDockedDispenserOffline).toContain('배급기 점검 중');

    const htmlDispenserDashboardDocked = renderToStaticMarkup(
      React.createElement(KioskMainDashboard, {
        ...baseProps,
        operationMode: 'BALL_DISPENSER',
        faceSelfEnrollEnabled: true,
        faceSelfEnrollPlacement: 'TOP_BANNER',
        onOpenFaceSelfEnroll: () => {},
        topDashboardHidden: false,
        topNoticeDockedInShell: true,
      })
    );
    expect(htmlDispenserDashboardDocked).not.toContain('kiosk-face-self-enroll-btn');
  });

  it('MD-12: TOP_BANNER + 5서브 + 주차배너 최악 스택에서도 초고밀도 압축(isUltraDenseLayout=true)으로 1920px 무클리핑을 보장한다', () => {
    const mWorst = resolveKioskDashboardLayoutMetrics({
      subMenuCount: 5,
      hasParkingBanner: true,
      isDispenserMode: false,
      topDashboardHidden: true,
      hasTopNoticeBanner: true,
    });
    expect(mWorst.isUltraDenseLayout).toBe(true);
    expect(mWorst.isDenseSubGrid).toBe(true);
    expect(mWorst.isSpaciousCentered).toBe(false);

    const dockedNoticeBoardMaxPx = 485;
    const shellPaddingAndTitleMaxPx = 40 + 42 + 92;
    const stackedTotalPx =
      dockedNoticeBoardMaxPx +
      shellPaddingAndTitleMaxPx +
      mWorst.outerGapPx +
      mWorst.heroMinHeightPx +
      mWorst.bentoGapPx +
      (mWorst.wideCardMinHeightPx + 2 * mWorst.subCardMinHeightPx + 2 * mWorst.subGridGapPx) +
      mWorst.bentoGapPx +
      mWorst.signupMinHeightPx +
      mWorst.bentoGapPx +
      mWorst.parkingMinHeightPx;
    expect(stackedTotalPx).toBeLessThanOrEqual(1920);
  });
});
