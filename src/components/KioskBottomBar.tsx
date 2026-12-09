import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Home, ChevronLeft } from 'lucide-react';

interface KioskBottomBarProps {
  lang: 'KO' | 'EN';
  step: string;
  hidden?: boolean;
  onGoHome: () => void;
  onGoBack?: () => void;
}

export const KioskBottomBar: React.FC<KioskBottomBarProps> = ({
  lang,
  step,
  hidden = false,
  onGoHome,
  onGoBack,
}) => {
  const [isMounted, setIsMounted] = useState(false);
  const [zoomScale, setZoomScale] = useState<number>(1);

  useEffect(() => {
    setIsMounted(true);
    const syncZoom = () => {
      if (typeof document === 'undefined') return;
      const container = document.querySelector('.kiosk-container') as HTMLElement | null;
      const inlineZoom = container?.style?.zoom ? parseFloat(container.style.zoom) : NaN;
      const saved = parseFloat(localStorage.getItem('kiosk_zoom_scale') || '1');
      const nextZoom =
        Number.isFinite(inlineZoom) && inlineZoom > 0
          ? inlineZoom
          : Number.isFinite(saved) && saved > 0
            ? saved
            : 1;
      setZoomScale(nextZoom);
    };
    syncZoom();

    let observer: MutationObserver | null = null;
    const container = typeof document !== 'undefined' ? document.querySelector('.kiosk-container') : null;
    if (container && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(syncZoom);
      observer.observe(container, { attributes: true, attributeFilter: ['style'] });
    }
    window.addEventListener('storage', syncZoom);
    return () => {
      observer?.disconnect();
      window.removeEventListener('storage', syncZoom);
    };
  }, []);

  // 인트로·메인·결제·셀프 안면등록 모달(ENROLLING 중 강제 이탈 차단) 또는 VAN 승인/배정 처리 중에는 하단 내비게이션 바 숨김
  if (
    hidden ||
    step === 'INTRO' ||
    step === 'MAIN_DASHBOARD' ||
    step === 'PAYMENT' ||
    step === 'FACE_SELF_ENROLL'
  ) {
    return null;
  }
  if (!isMounted || typeof document === 'undefined') return null;

  const showBackButton = Boolean(onGoBack);

  const content = (
    <nav
      data-testid="kiosk-bottom-bar"
      data-variant="docked-dark"
      aria-label={lang === 'KO' ? '하단 내비게이션' : 'Bottom Navigation'}
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        width: '100%',
        zoom: zoomScale,
        zIndex: 99999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '15px 20px 17px 20px',
        background: 'rgba(20, 25, 32, 0.96)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        borderTop: '1px solid rgba(255, 255, 255, 0.1)',
        boxShadow: '0 -10px 30px rgba(15, 23, 42, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
        boxSizing: 'border-box',
        animation: 'kioskBottomBarSlideUp 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
        pointerEvents: 'auto',
      }}
    >
      <style>{`
        @keyframes kioskBottomBarSlideUp {
          from {
            transform: translateY(36px);
            opacity: 0;
          }
          to {
            transform: translateY(0);
            opacity: 1;
          }
        }
        .kiosk-nav-btn {
          transition: transform 0.12s cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 0.12s ease, background-color 0.12s ease;
          -webkit-tap-highlight-color: transparent;
        }
        .kiosk-nav-btn:active {
          transform: scale(0.98) !important;
        }
      `}</style>

      <div
        style={{
          width: '100%',
          maxWidth: showBackButton ? '1040px' : '520px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '14px',
        }}
      >
        {/* ‹ 이전 단계 (Back) 버튼 — 좌측 고정 · 다크 독 위 고대비 크리스탈 화이트 입체 버튼 */}
        {showBackButton && (
          <button
            type="button"
            data-testid="kiosk-bottom-back-btn"
            onClick={onGoBack}
            style={{
              flex: 1.15,
              height: '62px',
              borderRadius: '18px',
              background: 'linear-gradient(180deg, #ffffff 0%, #f1f5f9 100%)',
              border: '1px solid rgba(255, 255, 255, 0.9)',
              color: '#0f172a',
              fontSize: '20px',
              fontWeight: 900,
              letterSpacing: '-0.35px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              cursor: 'pointer',
              boxShadow:
                'inset 0 1.5px 0 #ffffff, inset 0 -3px 0 rgba(15, 23, 42, 0.12), 0 6px 16px rgba(0, 0, 0, 0.28)',
              userSelect: 'none',
            }}
            className="kiosk-nav-btn"
          >
            <ChevronLeft size={24} strokeWidth={2.8} style={{ color: '#0f172a', marginLeft: '-4px' }} />
            <span>{lang === 'KO' ? '이전 단계' : 'Back'}</span>
          </button>
        )}

        {/* ⌂ 처음으로 (Home) 버튼 — 우측 배치 · 다크 글래스 + 에메랄드 홈 아이콘 */}
        <button
          type="button"
          data-testid="kiosk-bottom-home-btn"
          onClick={onGoHome}
          style={{
            flex: 1,
            height: '62px',
            borderRadius: '18px',
            background: 'rgba(255, 255, 255, 0.11)',
            border: '1.5px solid rgba(255, 255, 255, 0.22)',
            color: '#f8fafc',
            fontSize: '20px',
            fontWeight: 800,
            letterSpacing: '-0.35px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            cursor: 'pointer',
            boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 4px 12px rgba(0, 0, 0, 0.18)',
            userSelect: 'none',
          }}
          className="kiosk-nav-btn"
        >
          <Home size={21} strokeWidth={2.4} style={{ color: '#34d399' }} />
          <span>{lang === 'KO' ? '처음으로' : 'Home'}</span>
        </button>
      </div>
    </nav>
  );

  return createPortal(content, document.body);
};

export default KioskBottomBar;
