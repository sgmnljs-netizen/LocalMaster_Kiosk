# 🏛️ LocalMaster 키오스크 Warm Architectural Luxury 디자인 규약 (Concept A v2.2 Design Protocol)

본 문서는 **LocalMaster 키오스크(Kiosk)의 모든 화면, 모달 팝업, 카드, 결제/배정 UI**에 전역 적용되는 **최상위 표준 디자인 시스템 명세서(SSOT)**입니다.
토큰 정본은 [`kiosk_v2_tokens.css`](../src/styles/kiosk_v2_tokens.css), 공용 인터랙션·택타일 규약 정본은 [`kiosk_design_system.css`](../src/styles/kiosk_design_system.css)입니다.
앞으로의 모든 신규 화면 개발 및 기존 화면 리팩토링 시 본 규약을 100% 의무 준수해야 합니다.

---

## 🎨 키오스크 4대 절대 디자인 표준 규약

### 1. 🏛️ 웜 알라바스터 & 헤리티지 포레스트 베이스 (Warm Architectural Luxury)
- **토큰 기반 웜 아키텍처 팔레트 ([`kiosk_v2_tokens.css`](../src/styles/kiosk_v2_tokens.css))**:
  - 운영 화면 캔버스: **Warm Alabaster (`#F5F3EC`)**, 보조 함몰 트랙/바: **Recessed Stone (`#E7E3D9` / `#DDD8CB`)**, 카드·모달 패널: **Pure White (`#FFFFFF`)** + `1px solid rgba(14, 36, 28, 0.10)` 헤어라인 경계선.
  - 브랜드 주조·주력 CTA·하단 고정 독(`KioskBottomBar`): **Heritage Forest (`#143B2E`, 그라디언트 `#1B4B3B → #102F25`)**.
  - 포인트 악센트(절제 사용): **Champagne Bronze (`#B38E52`, 소프트 배경 `#F5EEE1`)** — 진행 바·안내 배지·가입/연장 테두리에만 제한적으로 적용해 네온·무지개 색상 충돌을 차단합니다.
  - 시맨틱 상태 컬러: 가용 세이지(`#1A7A55` / `#E3F2EA`), 대기·결제 진행 앰버(`#B4691E` / `#FAF0E4`), 점검·오류 뮤트 크림슨(`#B91C1C` / `#FEF2F2`), 비회원 결제·영수증 선택 출력 스틸 블루(`#1D4E6B` / `#153B52`).
  - **모달 상단에 무거운 다크/원색 헤더 띠를 통째로 덮어씌우거나 화면 전체를 시커먼 암전 배경으로 덮는 행위를 금지**합니다 (`Why`: 메인 대시보드·타석 완료 모달과 이질감을 유발하고 시맨틱 색상 충돌을 초래하기 때문).
- **매트 블랙 광고 대기화면 (`IntroScreen.tsx`)**:
  - 상단 **`16:9` (`1080×608`) Full-Bleed 광고/영상 프레임**에는 어떤 텍스트·버튼·오버레이도 겹치지 않아 광고 시인성을 100% 보호합니다.
  - 하단 대기 스켈레톤은 **Matte Obsidian Black (`#0A0B0D → #111316`)**으로 어떤 색상의 광고 영상과도 조화되도록 구성하며, `4px` 샴페인 브론즈 진행 바 · `LIVE` 타석 현황 필 · 샴페인 브론즈 터치 아이콘 · **웜 아이보리(`#F5F3EC`) 컬러 브릿지 CTA 필(`화면을 터치하여 시작하세요`)** · 안면 Auto-Wake 절제 안내를 배치합니다 (`Why`: 어두운 프레임과 밝은 알라바스터 운영 화면 사이를 아이보리 CTA로 자연스럽게 연결).
- **곡률 (Border Radius) 및 아우터 섀도우**:
  - 카드 및 패널: `borderRadius: 28px` / `30px` (서브 카드 `24px`, 타일 `22px`, 버튼 `999px`).
  - 섀도우: 포레스트 잉크 틴트 소프트 앰비언트 섀도우 (`boxShadow: 0 10px 26px rgba(14, 36, 28, 0.06)`).
  - 배리어프리 고대비 대비 훅: `html[data-bf-contrast='high']` 토큰 분기를 보존합니다.

---

### 2. ✒️ 오프라인 Static Pretendard & Windows 1x 초선명도 타이포그래피 (Zero-CDN & High Contrast)
- **오프라인 Static `Pretendard` 6종 번들 (`src/styles/pretendard_static.css`)**:
  - Variable 폰트의 `gvar` 보간 흐림 및 `/kiosk` 진입 시 `/fonts/` 404 폴백을 원천 차단하기 위해 `pretendard` npm 패키지의 Static `400/500/600/700/800/900` `woff2` 6종을 Vite 번들(`dist/assets/`)에 직접 내장합니다 (`index.html` 외부 CDN·`Outfit` 완전 제거, `tabular-nums` 전 수치 필수).
- **Windows 10/11 (1x 96DPI · 27" FHD 81.6 PPI) 초선명도·GPU·터치 가드**:
  - `text-rendering: auto`, `font-size-adjust` 배제, `-webkit-tap-highlight-color: transparent`, 전역 `touch-action: manipulation` 적용 및 자체 가상 키보드 연동 11개 `<input>`에 `inputMode="none"`을 부여해 Windows `TabTip.exe` 화상 키보드 충돌을 차단합니다.
  - 보급형 250-nit 글래스 LCD 대비 보강을 위해 `CLASSIC` `--kiosk-border: #C2D4CE`/`--kiosk-border-strong: #9CB6AD`/`--kiosk-ink-muted: #5A6B66`, `LUXURY_V2` `--kiosk-border: #D1CBB9`/`--kiosk-border-strong: #B8B09C`/`--kiosk-ink-muted-alt: #646F6A`로 조정하고, 레이아웃(`608px`/`1312px`)·`fontSize`·보더·구분선·인셋 하이라이트의 소수점 픽셀을 전수 정수화합니다.
  - 불투명 텍스트 패널(`.glass-panel`, `.premium-glass-card`, `.kiosk-toast`, `.kiosk-auth-center-hud`, `VirtualKeyboard`, `LockerExtend`, `KioskLiveClock`)의 `backdrop-filter`를 완전 제거하고, 풀스크린 모달 배경 블러는 `blur(3~6px)` 상한으로 경량화합니다.
- **텍스트 컬러 고정**:
  - 카드 타이틀 및 주요 메인 텍스트: **Deep Pine Ink (`#0F241D`)** / 다크 포레스트·매트 블랙 표면 위에서는 **`#FFFFFF`** 및 **웜 아이보리(`#F5F3EC` / `rgba(240, 245, 242, 0.86)`)**.
  - 서브 설명글 및 부연 안내: **Muted Pine Gray (`#525E59` / `#76807B`)**.
- **5% 이하의 절제된 인디케이터 포인트 컬러 강제**:
  - 텍스트 전체를 원색(네온 초록/보라/파랑)으로 칠하는 행위를 엄격히 금지합니다.
  - 카드 구별 및 상단 배지는 **세이지 인디케이터 닷(`#1A7A55`)**, **샴페인 브론즈 배지(`#7D5D2B` / `#F5EEE1`)**, **스틸 블루 보조 배지(`#1D4E6B`)** 등 저채도 시맨틱 칩에만 부여합니다.
- **대형 타이포그래피 (Large Display Numbers)**:
  - 타석 번호, 이용 시간(분) 등 핵심 수치는 **44px ~ 48px 울트라 볼드 (`fontWeight: 800~900`, `letterSpacing: -1px`, `tabular-nums`)**로 강조합니다.
  - **타석 카드 그리드 규격 (27인치 세로형 FHD 1080×1920 황금비율)**:
    - 종횡비: **`aspectRatio: '1 / 1.22'`** (상하 높이 15px+ 완충 여백 확보로 바닥 클리핑 원천 차단).
    - 내부 패딩: **`padding: '10px 8px 9px 8px'`** (5열 그리드·Bento 패딩 슬림화로 타일 폭 ~191px 확장).
    - 사용 중 박스(하단 `84px` 2단 풀폭 KPI): 1단(대기 0명 `남은 시간` / 대기 1명+ `남은 대기` / 일시정지 `일시 정지` `14px` + `{N}분` `27px`), 2단(대기 0명 `종료 시각` / 대기 1명+ `종료 예정` `14px` + `~{HH:mm}` `23px` / 일시정지 `현재 상태: 정지중`) 모두 `tabular-nums`·**`whiteSpace: 'nowrap'` 강제**로 2줄 개행을 방어하며, `7px` 일체형 프로그레스 바 적용 (**Why**: 27인치 원거리 시인성 확보 및 앞세션 종료 기준 모바일앱 통일; 입장 `+1분` 텀은 선택 후 모달에서 안내).
    - 사용중 타석 테마 분기 토큰(`--kiosk-bay-occupied-*`, `TopTeeboxDashboard`·`TeeboxTileCard` 공통): **`CLASSIC` 테마는 `LocalMaster_POS` 고객 현황판(`CustomerBayCard.tsx`) 패밀리룩**인 딥 로열 에메랄드-파인 그라디언트(`#004B3E→#023B31→#0A2620`) + 상단 `3px` 샴페인 골드 액센트 바(`#C5A880`) + 반투명 다크 글래스 KPI 인셋 박스(`--kiosk-bay-occupied-kpi-*`, 다크 `PeriodBadge` 오버라이드 포함) + 에메랄드→골드 프로그레스 바를 적용하고 선택 상태(`--kiosk-bay-selected-*`)를 애플 블루(`#0071E3`)·스카이(`#7DD3FC`)로 분리합니다. **`LUXURY_V2`는 원형 웜 트래버틴 스톤(`#EAE6DA` / `#858D89`)**을 유지하며, 배리어프리 `high`는 `#1F2937`·`#0050C8`/`#FFD400` 고대비를 유지합니다. `PracticeSelect`/`TeeboxMap` 그리드·탭바 배경도 `--kiosk-recessed`/`--kiosk-recessed-deep` 토큰으로 일치시킵니다.
    - 상단 활성 타석 배너: `whiteSpace: 'nowrap'` 및 `28px` UltraBold로 타석 번호 단어 쪼개짐(`타/석`) 완전 방어.

---

### 3. 💊 시그니처 필 버튼 & 3D 택타일 계층 (Signature Pill & Tactile Hierarchy)
- **버튼 형태**:
  - 일반 메인 액션 버튼(결제하기, 배정하기, 확인 등)은 **완전 원형 필 버튼 (`borderRadius: 999px`, `height: 54px` ~ `96px`)**으로 통일하며, 타석 최종 배정 확정 CTA(`AssetSelectModal.tsx` `data-testid="asset-confirm-cta-btn"`)는 27인치 터치 인지 극대화를 위해 **`height: 108px`, `fontSize: 30px` Weight `900`** 풀와이드 시맨틱 필 버튼을 적용합니다.
- **버튼 컬러 스킴**:
  - 순백 카드: **헤리티지 포레스트 필 버튼 (`#143B2E`, `#FFFFFF`)** 또는 **스틸 블루 보조 액션(`#1D4E6B`, 비회원 일일권·결제·사전 체크인·연장)**.
  - 다크 포레스트 Hero 카드: **웜 아이보리 필 버튼 (`#FAF8F2 → #ECE8DE`, `#0F241D`)**.
  - 타석 배정 최종 확정 CTA (`AssetSelectModal.tsx` 2단 시선 릴레이): 미선택 시 리세스드 스톤(`#E7E3D9`)으로 대기하다가, 이용권 카드를 터치하는 즉시 **즉시 배정 헤리티지 포레스트/세이지 주얼 그라디언트(`.asset-cta-ready`)** / **대기 예약 앰버 그라디언트(`.asset-cta-ready-amber`)**와 외곽 호흡형 헤일로 링(`::before` `inset: -7px`)·내부 유리 광택 스윕(`.asset-cta-sheen-clip::after`)·우측 화살표 넛지(`.asset-cta-arrow`)가 동시 점등됩니다(`Why`: 1장 보유 시에도 자동 선선택하지 않고 카드 광택 ➔ 확정 CTA 점등으로 시선을 넘겨 오터치 배정을 방지).
  - **영수증 선택 출력(`ASK`) 스틸 블루 두근두근 CTA (`.kiosk-receipt-ask-pulse-btn`)**: 상품 구매 완료(`PurchaseCompleteModal`), 타석 배정 완료(`AllocationCompleteModal`), 볼 배급 완료(`DispenserCompleteModal`) 전 화면에서 **포레스트/세이지(`#143B2E` / `#1A7A55`) = 입실·배급 완료 / 스틸 블루(`#1D4E6B`) = 영수증 출력(1.9초 하트비트 + 바깥 링 파동) / 딥 파인(`#0F241D`) = 처음으로 돌아가기**로 역할 색상을 100% 통일합니다.
  - **순차 바통 터치 시선 유도 (한 번에 1곳만 강조, `MemberRegister.tsx`)**: 입력·동의 폼에서는 여러 요소가 동시에 흔들리지 않도록 **① 미입력 이름창 호흡(`.kiosk-signup-input-invite`) ➔ ② 이름+번호 완성 시 `전체 약관 동의` 두근두근(`.kiosk-signup-terms-invite` + `터치!` 칩) ➔ ③ 약관 동의 즉시 최종 CTA Shimmer+하트비트 점등(`.kiosk-signup-cta-ready`)** 순으로 바통 터치합니다. 또한 모바일 앱·타석 예약 등 매장마다 유무가 다른 홍보성 문구는 가입 폼에 하드코딩하지 않습니다.
- **3D 택타일 CTA & 마이크로 넛지 인터랙션 ([`kiosk_design_system.css`](../src/styles/kiosk_design_system.css))**:
  - 대기 화면 진입 유도 배너(`IntroScreen.tsx`)에는 `animate-hand-tap` 아이콘을 유지하고, 메인 대시보드 및 주요 배정·결제·체크인·이동·연장·확인 확정 CTA에는 공용 **`.decision-tactile-btn`**(`.decision-btn-emerald`/`-amber`/`-blue` 3D 상단 하이라이트+하단 눌림 립+교차 광택 스윕+`.decision-btn-arrow` 화살표 넛지) 및 모디파이어(`.dashboard-hero-tactile-btn`, `.dashboard-hero-snow-btn`, `.dashboard-sub-cta`, `.dashboard-signup-cta`, `.shop-tactile-btn`, `.payment-tactile-btn`, `.kiosk-action-tactile-btn`, `.kiosk-confirm-tactile-btn`, `.locker-tactile-cta`)를 일관 적용합니다 (`:disabled` 상태에서는 셔머·화살표 넛지·`:active` 침강을 자동 차단).
- **메인 대시보드(`KioskMainDashboard.tsx`) 2열 대형 벤토 & 초고밀도 52타석 무클리핑 규약**:
  - 상단 메인 Hero 2열(`예약 타석 체크인` 순백 카드 · `연습타석 배정` 다크 포레스트 카드)과 하단 서브 메뉴 그룹 사이에 상하 여백(`marginTop: 34px`, 4개+ 서브 시 `14px`) 및 헤어라인 섹션 구분선(`회원 · 부가 서비스`)을 배치합니다. `파3 코스 배정(PAR3)`이 포함된 매장에서는 의미 충돌 방지를 위해 구분선 문구를 자동 숨기고 순수 상하 여백으로 호흡을 분리합니다.
  - 서브 메뉴는 3열 축소를 폐기하고 **항상 2열 대형(`1fr 1fr`, `34px` 타이틀)**을 유지하되, **홀수 개일 때 1순위 카드를 가로 풀폭 와이드(`gridColumn: '1 / -1'`, `minHeight: 202px`)**로 배치하는 **`1 + 2` 벤토 구조**를 적용합니다.
  - **중단 서브 메뉴 사용자 지정 순서(`subMenuOrder`)**: 5-Tap `메뉴 & 인증` 탭의 `서브 메뉴 표시 순서` 섹션에서 고정 영역(`ALLOCATE_DAILY`/`CHECKIN`/`SIGNUP`)을 제외한 활성 서브 메뉴를 `▲/▼` 터치 버튼으로 재배열하고 `[기본 순서 복원]`할 수 있으며, 홀수 개일 때 1순위에 `★ 상단 풀폭` 배지를 표시합니다(`CLASSIC` 테마에서 `PAR3`가 비-와이드 2열 카드로 이동 시 라이트 에메랄드 배지·CTA로 자동 전환해 흰 배경 가독성 유지).
  - **대형 다중 메뉴·주차배너 동시 노출 (`isUltraDenseLayout`)**: 중원(52타석 `1F 1~26`·`2F 27~52` + 5서브 `미니파3·상품구매·라카연장·타석이동·서비스연장` + `신규 회원가입` + `무료 주차 등록`) 규모에서도 `1080×1920` 뷰포트 안에 `0px` 클리핑으로 수납되도록 Hero 아이콘 `44px`·Hero CTA `54px` 초고밀도 축소 가드를 유지합니다 (`Why`: 스크롤 없는 단일 화면 무클리핑 터치 동선 보장 및 단위 가드 `kioskMainDashboardUI.test.ts` 불변식 보존).
  - **`TOP_BANNER + 5서브 + 무료주차 배너` 최악 조합 `0px` 클리핑 불변식**: `topDashboardHidden && hasTopNoticeBanner` 조건에서도 `isUltraDenseLayout`을 강제하고 `FaceSelfEnrollTopNoticeBoard`에 `compact` 모드를 연동해 `1080×1920` 뷰포트 내 하단 `0px` 클리핑(`1886px / 1920px`, 회귀 가드 `MD-12`)을 보장하며, 서비스 연장 안내 칩은 샴페인 브론즈(`#F5EEE1` / `#7D5D2B`)로 통일합니다.
  - **단독 풀스크린 플로우(`SelfServiceExtendFlow`·`ShortgameWalkinKiosk`) 세로 중앙 정렬 & 톤 통일**: 상단 쏠림 방지를 위해 `flex: 1; minHeight: 0; justifyContent: 'center'` 래퍼를 적용하고, 숏게임 하단 결제 바(`#1B4B3B → #102F25` + `#DFC086` + 웜 아이보리 필 CTA) 및 서비스 연장 CTA를 헤리티지 포레스트 토큰으로 일원화합니다.

---

### 4. 🇰🇷 100% 한글 명칭 & 실물 데이터 표출 (Fact-Based Korean UI)
- 스마트폰/노트북 등의 가짜 디바이스 프레임을 화면에 노출하는 행위를 금지하고, 100% 순수 키오스크 터치 패널에 최적화된 화면으로 구성합니다.
- 영문 오남용을 지양하고 **`골프 타석 배정표`**, **`03번 타석`**, **`이용시간: 60분`**, **`이용시간대: 11:31 ~ 12:31`**과 같이 100% 한글 명칭과 명확한 실시간 KST 데이터를 표출합니다.

---

### 5. 📐 본인 인증 모달 절대 위치 고정 및 크리스탈 라이트 블러 투과 규약 (Zero-Shift & Crystal Backdrop Protocol)
- **크리스탈 라이트 블러(Crystal Light Blur) 배경 투과 강제**:
  - `MemberAuth`, `DecisionModal`(배정 방식 선택 팝업), `MemberRegister`(즉석 회원가입), `DispenserCompleteModal`(볼 배급 완료) 등 주요 모달은 `position: 'fixed'`, `inset: 0`, `zIndex: 9000~9060` 오버레이로 감싸되,
  - 배경 투명도는 **`background: 'rgba(15, 36, 29, 0.38~0.42)'`** 및 **`backdropFilter: 'blur(3px~6px)'`**로 표준화하며, 뒤의 메인 대시보드·현황판 실물이 은은하게 비치도록 유지합니다 (`Why`: 고령·신규 고객이 어두운 전면 암전 배경으로 인해 현재 화면 맥락을 잃거나 다른 앱으로 이탈한 것처럼 느끼는 위화감을 방지).
  - `KioskApp.tsx`에서는 타석 배정 퍼널 배경(`isPracticeBackdrop`)과 메인 대시보드 블러 배경(`isMainShellBackdrop`: `MAIN_DASHBOARD` + 비-타석 직진입 `MEMBER_REGISTER` 및 `EXTEND_LOCKER`·`CHECKIN_RESERVATION`·`MOVE_BAY` 등 `PURCHASE_PRODUCT` 제외 `MEMBER_AUTH`)을 **상호 배타 분리**하고, `.kiosk-terminal-area-luxury`의 `flex`/`height`/`padding`·상단 시계 억제 조건을 `isMainShellBackdrop`으로 통일하며 비활성 배경(`isMainBackdropInert`)에 `aria-hidden="true"`·`pointerEvents: 'none'`을 강제합니다 (`Why`: `PracticeSelect` 이중 마운트, `1920px` 하단 밀림, 상단 시계 중복 노출 차단).
- **대기화면 해제 오터치 쉴드 (Wake Shield)**:
  - 대기화면(`IntroScreen`) 해제 직후 캡처 단계에서 수동 터치 `300ms` / 안면 Auto-Wake `700ms` 동안 오터치를 무소음 흡수해 엉뚱한 메뉴 진입을 차단합니다 (`Why`: 다가가며 대기화면이 풀릴 때 뻗은 손가락의 이중 터치 방지).
- **상단 전광판(TopTeeboxDashboard) 선택 타석 포레스트/스틸블루 펄스 점등 (Halo Pulse) & 상시 `scale()` 전면 금지**:
  - 타석이 선택되면 상단 전광판의 해당 타석 칩이 `scale()` 블러 없이 정수 외곽 더블 링 `box-shadow` 펄스 애니메이션(`selectedBayHaloPulse`)으로 점등되어 팝업 뒤에서도 선택 타석이 선명하게 눈에 띕니다(`TeeboxTileCard`, `LockerExtend`, `MiniTeeboxMonitor`, `Par3Allocation`, `TeeboxMap` 역시 상시/선택/호버 `scale()`을 금지하고 정수 `translateY`·`opacity`·보더 강조만 사용).
- **본인 인증(MemberAuth) 모달 상단 배정 컨텍스트 티켓 바 (Context Ticket)**:
  - 타석 배정 목적(`ALLOCATE_MEMBERSHIP`, `ALLOCATE_DAILY`)으로 인증 시, 모달 헤더 직하단에 순백 고정형 **`member-auth-allocation-banner`**(`즉시 배정` 세이지 / `대기 예약 · 약 N분 대기` 앰버 `22px` 배지, `42px` `{층} · {NN}번 타석`, `30px` `HH:mm 즉시 시작` / `HH:mm 대기 시작`)를 상시 표출하여 인증 도중에도 배정 맥락을 100% 인지시킵니다.
- **카드 외곽 및 위치 고정 (Top Y Anchor)**:
  - 외부 오버레이 컨테이너: `justifyContent: 'flex-start'`, 타석 배정 컨텍스트 진입 시 `paddingTop: '96px'`(비배정 일반 인증 시 `160px`).
  - 모달 카드 치수: **`width: 1,000px` × `minHeight: 1,260px`**(타석 배정 컨텍스트 티켓 바 포함 시; 비배정 일반 인증 시 `minHeight: 1,040px`).
  - 상단 Y좌표(Top Y)가 절대 고정되어 탭 전환이나 키패드 터치 시 **상하 들썩임(Layout Shift) 편차 0.0000px** 보장 (`Why`: 27인치 대형 터치스크린에서 인증 탭 전환 시 모달 높이가 출렁이면 손가락 목표 좌표가 어긋나 연속 오터치를 유발하기 때문).
- **본인 확인 2차 팝업(`"본인이 맞으신가요?"`) 기본 금지 & 1.7초 중앙 인증 HUD 표준 (`Never-Do`)**:
  - 모든 일반 단일 퍼널(타석 배정·체크인·타석 이동·라카 연장·상품 구매·서비스 시간 연장·볼배급기·파3 줄서기 `ShortgameWalkinKiosk`) 및 **모든 데모 모드(`?demo=true`)**에서는 `"본인이 맞으신가요?"` 2차 확인 팝업을 **절대 띄우지 않으며**(`requireConfirmModal=false`), **1.7초 비차단 중앙 인증 HUD(`.kiosk-auth-center-hud`, `"OOO 님 · 인증되었습니다"`)**만 잠시 표출한 뒤 다음 화면으로 직행합니다. `isDemoRuntime` 등으로 `requireConfirmModal=true`를 강제 오버라이드하는 행위를 금지합니다(`Why`: 시연·QA 재발 및 실매장 UX 괴리 방지).
  - 예외적으로 동반자 다중배정(`isGroupAllocation`), 레거시 티타임 파3(`Par3Allocation`), 배리어프리(`isBarrierFreeActive`), 동일 번호 가족 중복후보(`HTTP 409`)에서만 `detectedMember` 확인 팝업을 유지하며, 이때는 `920px` 모달(`[{마스킹 이름}] 회원님` `56px` + `본인이 맞으신가요?` `32px`, 중앙 `detected-member-allocation-preview`, 하단 `96px` 3D 택타일 `[예, 맞습니다!]`/`[아니오]`) 규약을 따릅니다.
  - 보유 이용권 선택 모달(`AssetSelectModal.tsx`)도 순백색 **`1,008px`** 시트(`46px` 헤드라인 + 1줄 컨텍스트 + **1장 보유 시에도 미선택 시작** + 단일 `480×296` / 다중 **2열 `458×286` `1.6:1` 직사각형 비율** · `30px` 상품명 · `25px` 잔여 가치 · `3단 정형 푸터` · `LESSON` 오차감 및 기소진 0회권 차단 + 2단 시선 릴레이 CTA + `44px` 최종 타석·시간 독)로 일원화하며, `AllocationCompleteModal.tsx`는 **`920px` 디지털 배정표** + 풀와이드 **`96px` 단일 `[확인]` 버튼**으로 마감합니다(`Why`: 배정표는 모달 오픈 시 자동 인쇄되며, 용지 소진·재출력 대응은 프런트포스 전담이므로 키오스크 불필요 `[영수증 재출력]` 버튼을 제거해 오터치와 감열지 중복 낭비를 차단).
- **내부 콘텐츠 패널 높이 단일화 (Uniform 750px Workspace) & 1~4종 가변 슬라이딩 필 탭 바**:
  - 스마트 태그(`SMART_TAG`), 전화번호 키패드(`PHONE_KEYPAD`), 안면 인식(`FACE`), QR 스캔(`QR_SCAN`) 4대 인증 탭의 내부 작업 공간 높이를 **`height: 750px` (minHeight: 750px)**로 100% 일원화하며, 모달 카드 외곽은 순백(`#FFFFFF`) + 상단 은은한 포레스트/세이지 빛무리로 패밀리룩을 통일합니다.
  - **1~4종 동적 탭 바 (`member-auth-tab-bar` / `member-auth-single-mode-strip`)**:
    - 2~4종 활성 시 `gap: 0` 이너 트랙 + `gridTemplateColumns: repeat(N, 1fr)` + GPU `.auth-tab-slider`(`translateX(activeTabIndex * 100%)`, `isolation: isolate`)로 `0.00px` 정밀 슬라이딩 필을 구현하고, 4탭 동시 활성(`isSubModal=true` `880px` 포함) 시 `whiteSpace: 'nowrap'` 및 압축 폰트(`16px`/`19px`)로 2줄 깨짐을 차단합니다.
    - 1종 단독 활성 시에도 탭 바 대신 동일 높이(`88px` / `isSubModal` `78px`) 상태 스트립(`member-auth-single-mode-strip`)을 유지해 Top-Y 무변위(`0.0000px`)를 보장합니다.
- **전화번호 3×4 3D 햅틱 키패드 황금비율 (+44% 수직 확장) & `4-4` 실시간 도트**:
  - 숫자 키패드 버튼: `height: 98px` (`2.73:1` 두툼한 터치 캡슐, `.kiosk-signup-num-key` 3D 물리 눌림·세이지 글로우 플래시 적용), `C`/`DEL`은 `.kiosk-signup-tactile` + 시맨틱 뮤트 로즈(`.auth-keypad-clear-key`)/스톤(`.auth-keypad-del-key`)로 분리하며 조회·확정 중 `disabled={isSearching || isAuthConfirmed}`로 입력 경합을 원천 차단합니다.
  - 번호 디스플레이(`member-auth-phone-display`): `height: 100px`, 좌측 라벨 하단 `4-4` 8자리 실시간 도트 트레일(`member-auth-phone-dots`) + 우측 `42px`(`isSubModal` `36px`) 등폭 숫자 팝(`.kiosk-signup-digit-pop`).
  - 메인 조회 버튼: `height: 84px`, 폰트 `26px` UltraBold, 8자리 완성 시 포레스트 Shimmer 점등(`autoSubmitPhone8` 직전 깜빡임 방지).
- **앱 스마트 체크인 패널 (NFC 완전 배제 · 2중 무선 BLE 파동 · Zero-Emoji)**:
  - 오프라인 하드웨어 리더기 태그(NFC) 안내 및 접촉 문구·이모지를 100% 완전 제거(Lucide `<Wifi>`·`<Smartphone>` 아이콘 대체).
  - 기종 무관(Android / iPhone 공통) 앱 스마트 체크인 2단계 원터치 가이드 구축 (`STEP 1 골포스 앱 실행` ➔ `STEP 2 [스마트 체크인] 터치`).
  - 중앙 비주얼: `140px` 헤리티지 포레스트 배지 주변에 2중 무선 BLE 파동 링(`.auth-ble-wave-ring`, `.auth-ble-wave-ring-delayed`)을 배치해 무선 자동 인식 상태를 직관적으로 표현하며 `750px` 고정 워크스페이스를 유지합니다.
- **안면 인식 & QR 스캔 다크 스튜디오 뷰파인더 (`0ms` BUG-M06 & `prefers-reduced-motion`)**:
  - `FACE` 뷰포트 높이 `560px` 다크 스튜디오에 우상단 실시간 상태·카운트다운 칩, 4코너 호흡 브래킷(`.auth-face-bracket-active`), GPU `transform` 전용 스캔 빔(`.auth-face-scan-beam`)을 적용하며, 매칭 완료 시 `0ms` 즉시 확정(BUG-M06) 원칙을 절대 보존합니다.
  - `QR_SCAN` 카드에도 4코너 브래킷과 상하 레이저 스캔 빔(`.auth-qr-scan-beam`)을 적용하며, 모든 인증·키패드 애니메이션 클래스는 `@media (prefers-reduced-motion: reduce)`에서 일괄 정지합니다.
- **`?fit=1` 뷰포트 CSS 변수 기반 11대 모달 정중앙 정렬 불변식 (`main.tsx` `initPreviewViewportFit`)**:
  - PC 가로 프리뷰(`?fit=1`) 및 실기 `1080×1920` 양쪽에서 모달 오프셋을 제거하기 위해 `documentElement`에 `--kiosk-vw: 1080px`/`--kiosk-vh: 1920px`를 주입하고, 11개 모달 오버레이·높이 계산에 `100vw`/`100vh` 대신 `100%` 및 `var(--kiosk-vw, 100vw)`/`var(--kiosk-vh, 100vh)`를 강제합니다 (`Why`: 가로 모니터 프리뷰에서 `100vw` 기준 정렬 시 모달이 우측으로 이탈하는 현상 방지).
- **CSS 변수 기반 듀얼 테마 단일 코드베이스 (`CLASSIC` 기본 ↔ `LUXURY_V2`)**:
  - `src/styles/kiosk_v2_tokens.css`의 `html[data-kiosk-theme='CLASSIC' | 'LUXURY_V2']` 변수 매트릭스와 전 화면 `var(--kiosk-*, #HEX)` 추상화로 런타임 성능 저하 0%·번들 3~5KB 증가 수준에서 두 테마를 즉시 전환합니다(배리어프리 `data-bf-contrast='high'` 최우선).
  - **`CLASSIC 2.0` (`POS Royal Pine Family`)**: 쿨 화이트 캔버스(`#F3F6F5` + 미세 로열 파인 빛무리), 좌측 순백 `예약 타석 체크인`(2순위) vs 우측 POS 로열 파인 `타석 배정`(1순위, `#004B3E→#023B31→#0A2620` + 샴페인 골드 `#C5A880`), `미니파3` 로열 파인 와이드(비-와이드 시 라이트 에메랄드 `#ECFDF5`/`#004B3E`), 서브 4종 로열 파인 아이콘·버튼 통일, 딥 로열 파인 하단 바(`#062821→#041C17`)·대기화면, 고대비 사용중 타석(`CustomerBayCard` 패밀리룩)을 단일 토큰 체계로 적용합니다(`LUXURY_V2` 웜 알라바스터·트래버틴 스톤과 개성 분리 유지).
  - 기본값은 `CLASSIC`(기존 운영 매장 무충격)이며, 5-Tap 관리자 설정(`KioskSettingsModal`) 신규 **`화면 테마`** 탭에서 실시간 미리보기·저장·1초 원복이 가능하고 QA 시 URL `?theme=classic|luxury` 오버라이드를 지원합니다(저장 시 URL 파라미터 자동 제거).
- **중원(`S2899`) 데모 프리셋(`?demo=true&preset=jungwon`) & 무터치 안면인식 체험 격리**:
  - 52타석·미니파3·무료연장·주차 배너 토글(기본 OFF, `?parking=1` 활성)·파3/상품매대 1.5초 무터치 안면인식 시뮬레이션 및 `[안면인식 체험]` 버튼(`shortgame-demo-autoface-btn`)은 `isJungwonDemoPreset()` 전용으로 격리해 실매장(`!isDemoRuntime`) 및 일반 데모와 100% 분리합니다.

---

## 변경 이력 (Revision History)

| 일자 | 버전 | 변경 구분 | 핵심 변경 요약 |
| :--- | :--- | :--- | :--- |
| 2026-12-28 | v10.9 | 잔여 `scale()` 제거 및 가드 확장 | `LockerExtend`·`MiniTeeboxMonitor`·`Par3Allocation`·`TeeboxMap` 상시/호버/선택 `scale()` 제거 및 `WS-06` 회귀 가드 확장 |
| 2026-12-28 | v10.8 | Windows 1x 선명도 보완 | Static `Pretendard` 6종 Vite 번들 이식(CDN·`/fonts` 404 제거), `text-rendering: auto`·정수 픽셀화·LCD 대비 보강, 불투명 블러/상시 `scale()` 제거 및 전역 터치·`inputMode="none"` 가드 적용 |
| 2026-12-24 | v10.7 | 데모 테마 브릿지(Track B) | `isDemoRuntime`+동일 출처 가드 `GOLFOS_DEMO_SET_THEME` `postMessage` 수신 브릿지 추가 (스펙 불변) |
| 2026-12-24 | v10.6 | CLASSIC 2.0 POS 로열 파인 패밀리룩 적용 | `CLASSIC` 테마에 쿨 화이트(`#F3F6F5`)·좌 순백 체크인/우 로열 파인 타석배정·서브 4종 로열 파인 통일·딥 파인 하단바/대기화면·좌타 `L` 고대비·테마 스와치 적용 (`LUXURY_V2` 비회귀 유지) |
| 2026-12-24 | v10.5 | 서브 메뉴 표시 순서(`subMenuOrder`) | 5-Tap `메뉴 & 인증` 탭 내 `▲/▼` 순서 변경·`★ 상단 풀폭` 배지·기본값 복원 추가 및 `CLASSIC` `PAR3` 비-와이드 라이트 에메랄드 배지 보호 |
| 2026-12-24 | v10.4 | CLASSIC 사용중 POS 패밀리룩 적용 | `CLASSIC` 단독 POS 고객 현황판(`#004B3E→#0A2620`·다크 글래스 KPI·샴페인 골드·선택 블루 `#0071E3`) 적용, `LUXURY_V2` 트래버틴 스톤 원복 및 `PracticeSelect`/`TeeboxMap` 쿨 슬레이트 토큰화 |
| 2026-12-24 | v10.3 | 듀얼 테마 스위처 구축 | CSS 변수 단일 코드베이스(`CLASSIC` 기본 ↔ `LUXURY_V2`) 전 화면 토큰화 및 5-Tap 설정 `화면 테마` 탭·`?theme=` 지원 |
| 2026-12-24 | v10.2 | 레이아웃·프리셋 불변식 동기화 | ?fit=1 11대 모달 중앙정렬·TOP_BANNER 최악 조합 0px 클리핑·파3/연장 세로 중앙정렬·중원 데모 무터치 안면체험 규약 반영 |
| 2026-12-24 | v10.1 | 본인확인 2차 팝업 금지 SSOT 명문화 | 일반 단일·파3 줄서기·데모(`?demo=true`) 전역 `"본인이 맞으신가요?"` 금지 및 1.7초 중앙 인증 HUD 직행 규약 명문화 |
| 2026-12-24 | v10.0 | 전면 리뉴얼 (Concept A v2.2) | Warm Architectural Luxury 토큰·매트블랙 16:9 광고 대기화면·로컬 Pretendard·중원 52타석 무클리핑 전 화면 적용 |
| 2026-12-10 | v9.10 | 공용 회원 본인인증(`MemberAuth`) 4대 탭 UX · 3D 키패드 · 블러 배경 고도화 | `MemberAuth.tsx` 순백 민트 빛무리 쉘 + 1~4종 `0.00px` 슬라이딩 필 탭 바(`isSubModal` 880px 4탭 `nowrap`·단일탭 `88px`/`78px` 스트립) + `PHONE_KEYPAD` 3D 햅틱 키패드(`.kiosk-signup-num-key`)·`4-4` 8도트·조회 중 경합 차단 + `FACE` GPU 에메랄드 스캔 빔(`0ms` BUG-M06 보존) + `SMART_TAG` 2중 BLE 파동·Zero-Emoji + `QR_SCAN` 레이저 빔 + `prefers-reduced-motion` 전수 제어; `KioskApp.tsx` `isPracticeBackdrop`↔`isMainShellBackdrop` 상호 배타 분리 및 시계·레이아웃 중복 차단 (`memberAuthVisualGuards.test.ts` 6건 추가, `124/124` 통과) |
| 2026-12-10 | v9.9 | 순백 에디토리얼 모달 · 영수증 블루 두근두근 통일 · 순차 바통 터치 규약화 | 모달 전면 다크/원색 헤더 띠 및 암전 배경 금지(순백 카드 + 상단 은은한 민트 빛무리 + 크리스탈 블러 `0.38~0.42`/`3~6px` 투과 의무화), 전 완료 모달(`DispenserCompleteModal` 포함) 영수증 출력 `.kiosk-receipt-ask-pulse-btn` 블루 두근두근 역할 색상 통일, `MemberRegister` 순차 바통 터치(이름 호흡 ➔ 약관 두근두근 ➔ 최종 Shimmer+하트비트 CTA) 및 비범용 앱/타석 홍보문구 배제 원칙 명문화 |
| 2026-12-07 | v9.8 | 메인 대시보드 1+2 와이드 벤토 & 메인/부가 구분선 | `KioskMainDashboard` 3열 축소 폐기 ➔ 항상 2열 대형(`34px`) + 홀수 1순위 가로 풀폭 와이드(`202px`, 테마별 글로우·우측 `244×66px` 3D CTA), 메인 Hero(`324px`) ↔ 서브 간 상하 여백 및 `회원 · 부가 서비스` 헤어라인 분리, `isDenseSubGrid`(4개+ 서브) 오버플로우 방어 |
| 2026-10~11 | v6.0~v9.7 | 월간 요약 | 애플 미니멀 표준·크리스탈 블러·27인치 스케일업·3D 택타일·종료시각 직관화·메인 대시보드 3D CTA 통일 및 SSOT 표준화 (상세: Git) |
