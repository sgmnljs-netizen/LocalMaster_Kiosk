# 🗺️ LocalMaster Kiosk (`LocalMaster_Kiosk`) 단일 진실 공급원(SSOT) 맵

> **최종 동기화 일자**: 2026-12-24
> **포트 규약**: `Port 5179` (Vite React + TypeScript + Electron/Windows Hardware Bridge)
> **역할**: 무인 타석 배정, 볼 배급기 입실·일일권, 예약 체크인, 30초 회원가입, 1회 셀프 안면등록, 상품·라카·타석이동, 다중 VAN 결제 및 서멀 인쇄 (Vitest 158개 스위트 · 8대 골든 패스 E2E)

---

## 1. 📚 핵심 시스템 마스터 명세서 (SSOT Documents)

| 문서명 | 위치 | 설명 |
| :--- | :--- | :--- |
| 🤖 **무인 키오스크 총괄 허브** | [kiosk_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk_master.md) | 키오스크 전체 아키텍처, 6대 서브 마스터 색인, API 카탈로그, 8대 골든 패스 E2E 규약 |
| ⛳ **1. 타석 배정 & 이동 마스터** | [kiosk_allocation_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk/kiosk_allocation_master.md) | 비관적 선점 락·거절사유 원문, 단일/연쇄 배정, 운영시간 사전가드·마감 단축, 동반자, 파3, 셀프 이동 |
| 👤 **2. 회원 인증 & 신규가입 마스터** | [kiosk_auth_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk/kiosk_auth_master.md) | 4대 인증 채널(스마트태그/안면/키패드/QR), 30초 신규가입, 한글 오토마타, 가상 키보드 |
| 🎟️ **3. 당일 상시 체크인 마스터** | [kiosk_checkin_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk/kiosk_checkin_master.md) | 사전예약 당일 체크인 2-Track(얼리/정시 가동), 미결제 배제, 배정표 재출력, 대기 보호 |
| 💳 **4. VAN 결제 & 매대 마스터** | [kiosk_payment_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk/kiosk_payment_master.md) | 다중 TID 라우팅, 할부 개월, 0원 무카드, Exception-Only 상품 매대·일일권 사전 가드, 라카 연장, 2PC 망취소/DLQ |
| 🖨️ **5. 하드웨어 & 관리자 마스터** | [kiosk_hardware_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk/kiosk_hardware_master.md) | 내장 시리얼 서멀 프린터(HKP-300 COM5), 영수증/배정표/라카확인증 3단 분리, 5-Tap 관리자 모드, 기기설정 DB 보존, 블랙박스 로깅, 4중 세션 보안 |
| 🎨 **6. 화면별 UI & 인터랙션 규격** | [kiosk_ui_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk/kiosk_ui_master.md) | 27인치 세로형 FHD 레이아웃, 화면 흐름도, 9대 화면별 와이어프레임 및 UI 절대 가드레일 |
| ♿ **7. 배리어프리 접근성 마스터** | [kiosk_barrier_free_master.md](file:///Users/sgmnljs/workspace/Python/docs/domains/kiosk/kiosk_barrier_free_master.md) | KS X 9211·NIA 인증 1차 타석배정 스코프, `K-270F`/`HKP-200D` 키코드·저자세(`770px`)·TTS 청사진 & Phase 0~5 체크리스트 |
| 🏛️ **키오스크 표준 디자인 규약** | [kiosk_design_system_master.md](./kiosk_design_system_master.md) | 듀얼 테마(`CLASSIC` 기본 ↔ `LUXURY_V2` v2.2) CSS 변수 토큰·로컬 Pretendard·16:9 광고 대기화면 규약 |
| ♿ **배리어프리 HW·드라이버 아카이브** | [README.md](file:///Users/sgmnljs/workspace/Python/LocalMaster_Kiosk/docs/hardware/hanasis_barrier_free/README.md) | 하나시스 K-270F 제원, HKP-200D/300D 유틸리티·오디오 드라이버, `F15/F16` 이어폰·키코드 맵 |

---

## 2. 🎨 키오스크 화면 및 핵심 모듈 라우팅 맵 (`src/`)

- **`main.tsx` & `styles/kiosk_v2_tokens.css`**: 듀얼 테마(`CLASSIC`↔`LUXURY_V2`) CSS 변수·로컬 Pretendard 및 `?fit=1`·`?theme=` 부팅 주입
- **`KioskApp.tsx` & `utils/timeMaster.ts` (`resolveCachedStoreOperatingPolicy`)**: 최상위 상태 머신 오케스트레이터(부팅 시 마스터/지점 병렬 동기화 & 초기 `06:00~24:00` 오차단 가드, 세션/네트워크 복구, VAN 2PC 망취소·DLQ)
- **`components/IntroScreen.tsx`**: 메인 대기 화면 (실시간 층별 타석 현황, 데모 실사 골프 배너 3종 및 터치 진입)
- **`components/MainPage/KioskMainDashboard.tsx`**: 지점 Eyebrow·Hero 포레스트 3D CTA·1+2 와이드 벤토·`isUltraDenseLayout` 0px 클리핑 방어·회원가입/주차 허브
- **`TopTeeboxDashboard`·`KioskBayDotMiniMap`·`KioskLiveClock`·`KioskTimeDisplay`·`timeMaster`**: 현황판·도트맵·3색 시계·마감
- **`components/MemberAuth.tsx`**: 휴대폰 뒷 8자리(`010-` 고정) / 쿠폰전용 QR / 무선 스마트 체크인 / 안면인식(데모 시 `FACE` 단일 통일·1.2초 자동 스캔 및 `:18080` BLE 격리)
- **`components/MemberRegister.tsx` & `VirtualKeyboard.tsx`**: 30초 즉석 회원가입 및 4대 모드(`HANGUL_NAME`·`COUPON_CODE`·`ASCII_TEXT`·`NUMERIC`) 가상 키보드
- **`components/FaceSelfEnrollModal.tsx`**: 안면 미등록 기존 회원 1회 한정 셀프 안면등록(번호조회·가족`409`·기등록 선차단·PIPA 동의·단일캡처·완료 파기)
- **`components/CheckinSelect.tsx`**: 당일 예약 조회 및 2-Track 체크인(Double-Check 대형 시간 티켓·Zero-Emoji 3D 체크인/재출력 분리)
- **`PracticeSelect`·`TeeboxMap`·`TeeboxTileCard`·`bayStatusGuard.ts`**: 5열 타일·`+1분` 정렬·`IndoorPc` 비차단·선점거절 원문
- **`components/AssetSelectModal.tsx`**: 보유 이용권 선택(단일 비단축 자동선선택·2단 CTA 비콘·1-Tap 일일권 전환 바·`LESSON`/기소진권 차단)
- **`components/CompanionSetupModal.tsx` & `ChainedBookingModal.tsx`**: 동반자 다중 타석(최대 4석)·연쇄 대기 예약(알림 설정 매장 알림톡·문자 안내)
- **`components/Par3Allocation.tsx`**: 파3 코스/티타임·코스·인원 Double-Check, 3D `[선점 및 결제]` CTA, 서브 TID·WAL/망취소/DLQ 연동
- **`components/ShortgameWalkinKiosk.tsx`**: 미니파3·숏게임 현장 발권(무터치 안면인식·회원 우대가·세로 중앙 정렬·포레스트 결제 바)
- **`components/SelfServiceExtendFlow.tsx`**: 무료 서비스 시간 연장(세로 중앙 정렬·포레스트 CTA·중원 데모 타석 연동)
- **`components/ProductShop.tsx` & `MembershipDetailModal.tsx`**: 2열 매대·회원권 상세 모달(시간표/옵션/BOX)·4열 현물 스토어·장바구니 도크
- **`components/LockerExtend.tsx`**: 보유 라카 기간 연장(`holdLockerExtension`·`연장 결제` 3D 필·만료예정일 계산) 및 Empty View
- **`components/PaymentTerminal.tsx` & `services/paymentResilience.ts`**: 2-Step 결제 시트(Double-Check 타석/시간·Step 2 연속 표출·3D 결제 CTA·할부·서브 TID·WAL/DLQ)
- **`AllocationCompleteModal`·`PurchaseCompleteModal`·`ReceiptPrinter`**: 3단 서멀 인쇄 및 `ASK` 딥블루 펄스 영수증 출력
- **`utils/kioskProductSpecSummary.ts` & `kioskPurchaseEligibility.ts` & `kioskBlackBox.ts`**: 상품 스펙·자격 판정, 블랙박스 로거
- **`utils/masking.ts`**: 공용 화면 PII 마스킹(`maskDisplayName`/`maskHp`, 종이 배정표·API 원본 보존)
- **`components/KioskStaffCallFab.tsx`**: 우측 하단 플로팅 직원호출 버튼·2-Step 사유 모달 및 비-PII `/availability`·호기 오버라이드
- **`AdminPinModal` · `KioskSettingsModal` · `ParkingPopupModal`**: PIN·5-Tap 설정(화면 테마 실시간 미리보기/원복·프린터 진단)·주차팝업
- **`useKioskHardwareHeartbeat` · `useKioskHardwareHealthStore` · `useKioskVanPayment`**: VAN·용지(임박/소진/복구) 하트비트·스캐너 훅
- **`services/hardware/kioskPowerCheckin.ts`**: 부팅 1회 무소음 `:18080/health` 유선 MAC·LAN IP 자동 수집(`wol-checkin`) 및 안전 종료용 `X-Power-Key` 루프백 등록 (워밍업 미완료 시 3초 뒤 1회 재시도)
- **`services/api.ts`**: API 클라이언트, SSD LevelDB 보호 가드, `isDemoEnvironment()` 및 중원 52타석 데모 프리셋(`?preset=jungwon`, `?parking=1`)
- **`electron/main.cjs` & `preload.cjs` & `parking_*_preload.cjs`**: 24/7 무인 키오스크 셸 (`applyMonitorZoomFit`, `persist:parking` 주차 모달·터치 유휴리셋, LAN PNA 해제, 크래시 복구)
- **`run_kiosk_app.bat` · `update_kiosk.ps1`**: 부팅 LAN Auto-Pull(`sync_win_runtime`), `StageOnly` 워치독·`PT0S`·캐시정리 보정
