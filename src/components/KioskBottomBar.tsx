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
        zIndex: 99990,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px 28px 18px 28px',
        background: 'var(--kiosk-bottom-bar-bg, #143B2E)',
        borderTop: 'var(--kiosk-bottom-bar-border, 1.5px solid rgba(223, 192, 134, 0.34))',
        boxShadow: 'var(--kiosk-bottom-bar-shadow, 0 -10px 28px rgba(10, 22, 18, 0.18))',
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
          gap: '16px',
        }}
      >
        {/* ‹ 이전 단계 (Back) 버튼 — 좌측 고정 · 웜 아이보리 고대비 필 버튼 */}
        {showBackButton && (
          <button
            type="button"
            data-testid="kiosk-bottom-back-btn"
            onClick={onGoBack}
            style={{
              flex: 1.15,
              height: '66px',
              borderRadius: 'var(--kiosk-bottom-back-radius, 999px)',
              background: 'var(--kiosk-bottom-back-bg, linear-gradient(180deg, var(--kiosk-surface-soft, #FAF8F2) 0%, var(--kiosk-surface-ivory, #EDE9DF) 100%))',
              border: 'var(--kiosk-bottom-back-border, 1.5px solid rgba(223, 192, 134, 0.65))',
              color: 'var(--kiosk-bottom-back-color, #0F241D)',
              fontSize: '22px',
              fontWeight: 900,
              letterSpacing: '-0.35px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              cursor: 'pointer',
              boxShadow:
                'inset 0 1.5px 0 #FFFFFF, 0 6px 16px rgba(0, 0, 0, 0.22)',
              userSelect: 'none',
            }}
            className="kiosk-nav-btn"
          >
            <ChevronLeft size={25} strokeWidth={2.8} style={{ color: 'var(--kiosk-bottom-back-color, #0F241D)', marginLeft: '-4px' }} />
            <span>{lang === 'KO' ? '이전 단계' : 'Back'}</span>
          </button>
        )}

        {/* ⌂ 처음으로 (Home) 버튼 — 우측 배치 · 포레스트 글라스 + 브론즈 아이콘 */}
        <button
          type="button"
          data-testid="kiosk-bottom-home-btn"
          onClick={onGoHome}
          style={{
            flex: 1,
            height: '66px',
            borderRadius: 'var(--kiosk-bottom-back-radius, 999px)',
            background: 'rgba(255, 255, 255, 0.11)',
            border: '1.5px solid rgba(255, 255, 255, 0.22)',
            color: 'var(--kiosk-ink-inverse, #F5F3EC)',
            fontSize: '22px',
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
          <Home size={22} strokeWidth={2.4} style={{ color: 'var(--kiosk-bottom-home-icon, #DFC086)' }} />
          <span>{lang === 'KO' ? '처음으로' : 'Home'}</span>
        </button>
      </div>
    </nav>
  );

  return createPortal(content, document.body);
};

export default KioskBottomBar;
