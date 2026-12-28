import React from 'react'
import ReactDOM from 'react-dom/client'
import KioskApp from './KioskApp'
import './styles/pretendard_static.css'
import './styles/kiosk_v2_tokens.css'
import './styles/kiosk_design_system.css'
import { generateDefault40Bays, DEFAULT_40_ZONES, isDemoEnvironment, isJungwonDemoPreset, api } from './services/api'
import { applyKioskUiThemeToDom, getKioskSettings, resolveEffectiveKioskUiTheme } from './stores/kioskSettings'

// [Demo Showcase Environment Init — 명시적 데모 모드(isDemoEnvironment)에서만 실행, 실매장 프로덕션 오염 원천 차단]
function initDemoEnvironment() {
  if (!isDemoEnvironment() || isJungwonDemoPreset()) {
    return;
  }
  if (!localStorage.getItem('LM_STORE_INFO')) {
    localStorage.setItem('LM_STORE_INFO', JSON.stringify({
      store_cd: 'H01-SE-001',
      store_nm: '골포스 강남 1호점 (체험관)',
      business_no: '721-81-04039',
      ceo_name: '대표이사',
      address: '서울특별시 강남구 테헤란로 123',
    }));
  }

  if (!localStorage.getItem('LM_ZONES') || localStorage.getItem('LM_ZONES') === '[]') {
    localStorage.setItem('LM_ZONES', JSON.stringify(DEFAULT_40_ZONES.filter((z) => z.zone_code !== 'PAR3')));
  }

  const bays = JSON.parse(localStorage.getItem('LM_BAYS') || '[]');
  if (!Array.isArray(bays) || bays.length === 0) {
    localStorage.setItem('LM_BAYS', JSON.stringify(generateDefault40Bays()));
  }

  if (!localStorage.getItem('LM_PRODUCTS')) {
    const products = [
      { prod_cd: 'D01', prod_nm: '일일 타석 60분', standard_price: 20000, sale_price: 20000, logic_type: 'DAILY', duration_min: 60 },
      { prod_cd: 'D02', prod_nm: '일일 타석 90분', standard_price: 28000, sale_price: 28000, logic_type: 'DAILY', duration_min: 90 },
      { prod_cd: 'D03', prod_nm: '일일 타석 120분', standard_price: 35000, sale_price: 35000, logic_type: 'DAILY', duration_min: 120 },
      { prod_cd: 'P03', prod_nm: '1개월 정기 회원권', standard_price: 180000, sale_price: 180000, logic_type: 'MEMBERSHIP', days: 30 },
      { prod_cd: 'P04', prod_nm: '3개월 정기 회원권', standard_price: 480000, sale_price: 450000, logic_type: 'MEMBERSHIP', days: 90 },
    ];
    localStorage.setItem('LM_PRODUCTS', JSON.stringify(products));
  }

  if (!localStorage.getItem('LM_MEMBERS')) {
    const members = [
      { member_no: 'M001', member_name: '홍길동', hp: '010-1234-5678', member_grade: '정회원', status_cd: 'ACTIVE' },
      { member_no: 'M002', member_name: '이골프', hp: '010-9988-7766', member_grade: '정회원', status_cd: 'ACTIVE' },
    ];
    localStorage.setItem('LM_MEMBERS', JSON.stringify(members));
  }
}

initDemoEnvironment();
applyKioskUiThemeToDom(resolveEffectiveKioskUiTheme(getKioskSettings().uiTheme));

// [브라우저 미리보기 배율 자동 맞춤 — ?fit=1 명시 시에만 활성 (실기기/Electron/E2E 무영향)]
function initPreviewViewportFit() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const fitParam = params.get('fit');
  if (fitParam !== '1' && fitParam !== 'true') return;

  const applyFit = () => {
    const scale = Math.min(
      Math.max((window.innerWidth - 16) / 1080, 0.2),
      Math.max((window.innerHeight - 16) / 1920, 0.2),
      1
    );
    const offsetX = Math.max(0, Math.round((window.innerWidth - 1080 * scale) / 2));
    const offsetY = Math.max(0, Math.round((window.innerHeight - 1920 * scale) / 2));
    document.documentElement.style.background = '#090d16';
    document.documentElement.style.width = '100%';
    document.documentElement.style.height = '100%';
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.zoom = '';
    document.documentElement.style.setProperty('--kiosk-vw', '1080px');
    document.documentElement.style.setProperty('--kiosk-vh', '1920px');
    // Why: CSS transform on body creates a 1080x1920 containing block for all position:fixed
    //      modals and body portals (AssetSelectModal, ProductShop, KioskBottomBar) so they scale identically to a real 27" kiosk.
    document.body.style.position = 'relative';
    document.body.style.width = '1080px';
    document.body.style.height = '1920px';
    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';
    document.body.style.transformOrigin = 'top left';
    document.body.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
    document.body.style.boxShadow = '0 0 64px rgba(0, 0, 0, 0.65)';
  };
  applyFit();
  window.addEventListener('resize', applyFit);
}

initPreviewViewportFit();

// [전역 가딩] 브라우저 기본 Zoom 단축키 무조건 방지
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '-' || e.key === '+' || e.key === '0')) {
    e.preventDefault();
  }
});

// [전역 크래시 블랙박스 가드] 미처리 런타임 예외 발생 시 직전 동선과 함께 백엔드로 즉시 보고
window.addEventListener('error', (event) => {
  const errMsg = event.message || 'Unhandled window error';
  const stack = event.error instanceof Error ? event.error.stack : `${event.filename || ''}:${event.lineno || 0}`;
  api.reportKioskErrorToServer({
    action: 'RUNTIME_CRASH',
    detail: errMsg,
    errorType: 'KIOSK_CLIENT_ERROR',
    stack,
  });
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason || 'Unhandled Promise Rejection');
  const stack = event.reason instanceof Error ? event.reason.stack : undefined;
  api.reportKioskErrorToServer({
    action: 'RUNTIME_CRASH',
    detail: `Promise Rejection: ${reason}`,
    errorType: 'KIOSK_CLIENT_ERROR',
    stack,
  });
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <KioskApp />
  </React.StrictMode>,
);
