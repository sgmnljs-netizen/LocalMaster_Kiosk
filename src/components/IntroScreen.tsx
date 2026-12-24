import React, { useEffect, useState } from 'react';
import { ArrowRight, Hand, ShieldAlert } from 'lucide-react';
import {
  api,
  isDemoEnvironment,
  normalizeIntroBannersForStorageCompare,
  setJsonStorageIfChanged,
  type Bay,
} from '../services/api';
import { isBayTrulyAvailableForKiosk } from '../utils/bayStatusGuard';
import { normalizeFloorZoneToken, sortFloorsAscending } from '../utils/floorUtils';
import { KioskLiveClock } from './KioskLiveClock';

interface IntroScreenProps {
  onStart: () => void;
  storeName: string;
  bays?: Bay[];
  photoUrl?: string;
  logoUrl?: string;
  faceApproachAutoWake?: boolean;
}

export interface KioskIntroSlide {
  type: 'image';
  url: string;
  title: string;
  subtitle?: string | null;
  tag?: string;
}

function buildOfflineGolfSlideDataUri(
  primaryHex: string,
  secondaryHex: string,
  accentHex: string
): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 608" width="1080" height="608"><defs><linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${primaryHex}"/><stop offset="55%" stop-color="${secondaryHex}"/><stop offset="100%" stop-color="#04120e"/></linearGradient><radialGradient id="glow" cx="78%" cy="24%" r="52%"><stop offset="0%" stop-color="${accentHex}" stop-opacity="0.32"/><stop offset="100%" stop-color="${accentHex}" stop-opacity="0"/></radialGradient></defs><rect width="1080" height="608" fill="url(#bg)"/><rect width="1080" height="608" fill="url(#glow)"/><path d="M-40 470 Q 320 350 680 430 T 1120 390 L 1120 608 L -40 608 Z" fill="#07261d" opacity="0.72"/><path d="M-40 520 Q 420 430 780 495 T 1120 470 L 1120 608 L -40 608 Z" fill="#041913" opacity="0.88"/><circle cx="840" cy="170" r="110" fill="none" stroke="${accentHex}" stroke-opacity="0.16" stroke-width="1.5"/><circle cx="840" cy="170" r="165" fill="none" stroke="${accentHex}" stroke-opacity="0.09" stroke-width="1"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const DEFAULT_ADS: KioskIntroSlide[] = [
  {
    type: 'image',
    url: buildOfflineGolfSlideDataUri('#0F1512', '#17231E', 'var(--kiosk-accent-mid, #C9A96E)'),
    title: '',
    subtitle: '',
    tag: 'PROMOTION',
  },
  {
    type: 'image',
    url: buildOfflineGolfSlideDataUri('#111417', '#192620', 'var(--kiosk-accent, #B38E52)'),
    title: '',
    subtitle: '',
    tag: 'PROMOTION',
  },
  {
    type: 'image',
    url: buildOfflineGolfSlideDataUri('#0B0D0F', '#14221C', '#6FE0B3'),
    title: '',
    subtitle: '',
    tag: 'PROMOTION',
  },
];

const DEMO_ADS: KioskIntroSlide[] = [
  {
    type: 'image',
    url: '/demo/kiosk-banners/slide2.jpg',
    title: '',
    subtitle: '',
    tag: 'AD',
  },
  {
    type: 'image',
    url: '/demo/kiosk-banners/slide1.jpg',
    title: '',
    subtitle: '',
    tag: 'AD',
  },
  {
    type: 'image',
    url: '/demo/kiosk-banners/slide3.jpg',
    title: '',
    subtitle: '',
    tag: 'AD',
  },
];

export function resolveIntroBannerImageUrl(rawUrl: string, baseUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:')
  ) {
    return trimmed;
  }
  const serverOrigin = (baseUrl || '').replace(/\/api\/?$/, '');
  if (trimmed.startsWith('/')) {
    return `${serverOrigin}${trimmed}`;
  }
  return `${serverOrigin}/${trimmed}`;
}

export function resolveIntroSlides(
  hqBanners: KioskIntroSlide[],
  photoUrl?: string,
  storeName?: string
): KioskIntroSlide[] {
  const fallbackAds = isDemoEnvironment() ? DEMO_ADS : DEFAULT_ADS;
  if (Array.isArray(hqBanners) && hqBanners.length > 0) {
    return hqBanners;
  }
  if (photoUrl && photoUrl.trim().length > 0) {
    return [
      {
        type: 'image',
        url: photoUrl,
        title: storeName || 'PREMIUM GOLF CLUB',
        subtitle: '국내 최고 수준의 프리미엄 골프 아카데미',
        tag: 'PROMOTION',
      },
      ...fallbackAds.slice(1)
    ];
  }
  return fallbackAds;
}

export const IntroScreen: React.FC<IntroScreenProps> = ({
  onStart,
  storeName,
  bays = [],
  photoUrl,
  logoUrl,
  faceApproachAutoWake = false,
}) => {
  const [currentAdIdx, setCurrentAdIdx] = useState(0);
  const [isOnline, setIsOnline] = useState(true);
  const [hqBanners, setHqBanners] = useState<KioskIntroSlide[]>(() => {
    try {
      const storeCd = api.getStoreCd();
      const cached = localStorage.getItem(`LM_KIOSK_INTRO_BANNERS_${storeCd}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore localStorage parse error
    }
    return [];
  });

  // 본사(HQ) 파트너센터에서 설정한 키오스크 대기화면 배너(KIOSK_INTRO) 동기화
  useEffect(() => {
    let mounted = true;
    const fetchHqIntroBanners = async () => {
      if (isDemoEnvironment()) return;
      try {
        const storeCd = api.getStoreCd();
        const baseUrl = api.getBaseUrl();
        const res = await fetch(
          `${baseUrl}/v1/kiosk/intro-banners?store_cd=${encodeURIComponent(storeCd)}`,
          { headers: api.getSecureHeaders() }
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!Array.isArray(data) || !mounted) return;
        const mapped: KioskIntroSlide[] = (data as Array<Record<string, unknown>>)
          .filter((item) => Boolean(item && item.image_url))
          .map((item) => ({
            type: 'image' as const,
            url: resolveIntroBannerImageUrl(String(item.image_url), baseUrl),
            title: String(item.title ?? ''),
            subtitle: item.subtitle ? String(item.subtitle) : '',
            tag: String(item.tag || 'PROMOTION'),
          }));
        setHqBanners(mapped);
        setJsonStorageIfChanged(
          `LM_KIOSK_INTRO_BANNERS_${storeCd}`,
          mapped as unknown as Array<Record<string, unknown>>,
          normalizeIntroBannersForStorageCompare
        );
      } catch {
        // 오프라인 시 localStorage 캐시 유지
      }
    };
    fetchHqIntroBanners();
    const bannerTimer = setInterval(fetchHqIntroBanners, 60000);
    window.addEventListener('kiosk-settings-changed', fetchHqIntroBanners);
    return () => {
      mounted = false;
      clearInterval(bannerTimer);
      window.removeEventListener('kiosk-settings-changed', fetchHqIntroBanners);
    };
  }, []);

  const slides = React.useMemo(
    () => resolveIntroSlides(hqBanners, photoUrl, storeName),
    [hqBanners, photoUrl, storeName]
  );

  useEffect(() => {
    if (currentAdIdx >= slides.length) {
      setCurrentAdIdx(0);
    }
  }, [slides.length, currentAdIdx]);

  // 5초 간격으로 상단 FHD 광고 이미지 슬라이드 롤링
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentAdIdx((prev) => (prev + 1) % slides.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [slides.length]);

  // 백엔드 통신 상태 실시간 모니터링
  useEffect(() => {
    const checkNet = async () => {
      const conn = await api.checkConnection();
      setIsOnline(conn);
    };
    checkNet();
    const netTimer = setInterval(checkNet, 10000);
    return () => clearInterval(netTimer);
  }, []);

  return (
    <div className="kiosk-container" style={{ position: 'relative', background: '#0A0B0D' }} onClick={onStart}>
      {/* 1. 상단 16:9 FHD 광고 무대 (원본 무훼손 풀-블리드) */}
      <div className="kiosk-ad-area" style={{ borderBottom: 'none', height: '608px', flexShrink: 0 }}>
        {slides.map((ad, idx) => (
          <div
            key={idx}
            style={{
              position: 'absolute',
              inset: 0,
              opacity: idx === currentAdIdx ? 1 : 0,
              transition: 'opacity 1.0s ease-in-out',
              backgroundColor: '#0A0B0D',
              backgroundImage: `url("${ad.url}")`,
              backgroundPosition: 'center',
              backgroundSize: 'cover',
              backgroundRepeat: 'no-repeat',
            }}
          />
        ))}
        {slides.length > 1 && (
          <div
            style={{
              position: 'absolute',
              top: '24px',
              right: '28px',
              zIndex: 20,
              padding: '7px 16px',
              borderRadius: '999px',
              background: 'rgba(10, 11, 13, 0.58)',
              backdropFilter: 'blur(8px)',
              WebkitBackdropFilter: 'blur(8px)',
              border: '1px solid rgba(255, 255, 255, 0.22)',
              fontSize: '16px',
              fontWeight: 700,
              letterSpacing: '0.06em',
              color: 'rgba(255, 255, 255, 0.92)',
              pointerEvents: 'none',
            }}
          >
            {`AD · ${currentAdIdx + 1} / ${slides.length}`}
          </div>
        )}
      </div>

      {/* 광고 하단 4px 샴페인 브론즈 구분 바 */}
      <div style={{ width: '100%', height: '4px', background: 'rgba(255, 255, 255, 0.10)', flexShrink: 0 }}>
        <div
          style={{
            width: `${slides.length > 0 ? ((currentAdIdx + 1) / slides.length) * 100 : 100}%`,
            height: '100%',
            background: 'var(--kiosk-intro-bar, linear-gradient(90deg, var(--kiosk-accent, #B38E52) 0%, var(--kiosk-accent-hi, #DFC086) 100%))',
            transition: 'width 0.6s ease',
          }}
        />
      </div>

      {/* 2. 하단 매트 블랙 럭셔리 터치 유도 영역 (Concept A v2.2) */}
      <div
        className="kiosk-terminal-area-luxury"
        style={{
          flex: 1,
          height: 'auto',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '38px 48px 28px 48px',
          background: 'var(--kiosk-intro-bg, linear-gradient(180deg, #0A0B0D 0%, #0E1012 62%, #111316 100%))',
          color: 'var(--kiosk-ink-inverse, #F5F3EC)',
        }}
      >
        {/* 상단 스트립: 좌측 LIVE 타석 현황 캡슐 / 우측 12시간제 다크 시계 */}
        <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
          {(() => {
            const practiceBays = (bays || []).filter((b) => {
              const zCode = b.zone_code || b.zoneCode || '';
              return zCode !== 'PAR3' && zCode !== 'ROOM';
            });
            if (practiceBays.length === 0) return <div />;
            const isBayAvailable = (b: Bay) => isBayTrulyAvailableForKiosk(b);
            const floorMap: { [key: string]: { total: number; avail: number } } = {};
            practiceBays.forEach((b) => {
              const fKey = normalizeFloorZoneToken(b.floor ?? b.floor_no) || (b.floor ? String(b.floor).trim() : '1F');
              if (!floorMap[fKey]) floorMap[fKey] = { total: 0, avail: 0 };
              floorMap[fKey].total += 1;
              if (isBayAvailable(b)) floorMap[fKey].avail += 1;
            });
            const sortedFloorKeys = sortFloorsAscending(Object.keys(floorMap));
            const totalAvail = practiceBays.filter(isBayAvailable).length;

            return (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '16px',
                  height: '66px',
                  padding: '0 26px',
                  borderRadius: '999px',
                  background: 'rgba(255, 255, 255, 0.048)',
                  border: '1.5px solid var(--kiosk-intro-live-border, rgba(201, 169, 110, 0.30))',
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                  <span
                    style={{
                      width: '12px',
                      height: '12px',
                      borderRadius: '50%',
                      backgroundColor: totalAvail > 0 ? '#6FE0B3' : 'var(--kiosk-accent-hi, #DFC086)',
                      boxShadow: totalAvail > 0 ? '0 0 0 5px rgba(111, 224, 179, 0.16)' : 'none',
                    }}
                  />
                  <span style={{ fontSize: '19px', fontWeight: 800, color: 'var(--kiosk-canvas, #F5F3EC)' }}>LIVE</span>
                </span>
                <span style={{ width: '1.5px', height: '20px', background: 'rgba(255, 255, 255, 0.18)' }} />
                {sortedFloorKeys.map((fKey) => (
                  <span key={fKey} style={{ fontSize: '19px', fontWeight: 700, color: '#A2A8A6' }}>
                    {fKey}
                    <strong style={{ color: '#FFFFFF', fontSize: '22px', fontWeight: 900, marginLeft: '4px' }}>
                      {floorMap[fKey].avail}
                    </strong>
                    /{floorMap[fKey].total}
                  </span>
                ))}
                <span style={{ width: '1.5px', height: '20px', background: 'rgba(255, 255, 255, 0.18)' }} />
                <span style={{ fontSize: '20px', fontWeight: 800, color: totalAvail > 0 ? '#6FE0B3' : 'var(--kiosk-accent-hi, #DFC086)' }}>
                  총 <strong style={{ fontSize: '28px', fontWeight: 900 }}>{totalAvail}</strong>석 가능
                </span>
              </div>
            );
          })()}

          <div style={{ pointerEvents: 'none', flexShrink: 0 }}>
            <KioskLiveClock lang="KO" variant="dark" />
          </div>
        </div>

        {/* 중앙 브랜드 타이포 & 정제된 터치 유도 카드 */}
        <div
          style={{
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '54px',
            padding: '0 8px',
          }}
        >
          <div style={{ textAlign: 'center', width: '100%' }}>
            {logoUrl && (
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '22px' }}>
                <img
                  src={logoUrl}
                  alt={storeName}
                  style={{
                    maxHeight: '84px',
                    maxWidth: '280px',
                    objectFit: 'contain',
                    borderRadius: '12px',
                  }}
                />
              </div>
            )}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '14px',
                fontSize: '19px',
                fontWeight: 800,
                letterSpacing: '0.16em',
                color: 'var(--kiosk-intro-eyebrow-color, #C9A96E)',
                marginBottom: '18px',
              }}
            >
              <span style={{ width: '34px', height: '1.5px', background: 'var(--kiosk-intro-eyebrow-line, rgba(201, 169, 110, 0.52))' }} />
              <span>GOLFOS · SELF KIOSK</span>
              <span style={{ width: '34px', height: '1.5px', background: 'var(--kiosk-intro-eyebrow-line, rgba(201, 169, 110, 0.52))' }} />
            </div>
            <h1
              style={{
                fontSize: '72px',
                fontWeight: 900,
                letterSpacing: '-0.03em',
                color: '#FFFFFF',
                margin: 0,
                lineHeight: 1.12,
                wordBreak: 'keep-all',
              }}
            >
              {storeName.replace(/^골포스\s*/, '').replace(/^로컬마스터\s*/, '').trim() || '골프 아카데미'}
            </h1>
            <p
              style={{
                fontSize: '25px',
                color: '#A2A8A6',
                fontWeight: 600,
                letterSpacing: '-0.01em',
                marginTop: '18px',
                marginBottom: 0,
              }}
            >
              타석 배정 · 이용권 구매 · 라카 연장 · 타석 이동
            </p>
          </div>

          <div
            style={{
              width: '100%',
              maxWidth: '940px',
              borderRadius: '40px',
              background: 'rgba(255, 255, 255, 0.038)',
              border: '1.5px solid var(--kiosk-intro-card-border, rgba(201, 169, 110, 0.34))',
              boxShadow: '0 28px 70px rgba(0, 0, 0, 0.52)',
              padding: '54px 52px 48px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '38px',
              cursor: 'pointer',
              transition: 'transform 0.2s cubic-bezier(0.25, 1, 0.5, 1)',
            }}
            onMouseDown={(e) => (e.currentTarget.style.transform = 'scale(0.98)')}
            onMouseUp={(e) => (e.currentTarget.style.transform = 'scale(1)')}
            onMouseLeave={(e) => (e.currentTarget.style.transform = 'scale(1)')}
          >
            <div
              style={{
                width: '122px',
                height: '122px',
                borderRadius: '50%',
                background: 'var(--kiosk-intro-ring-bg, radial-gradient(circle, rgba(201, 169, 110, 0.22) 0%, rgba(201, 169, 110, 0.04) 70%, transparent 100%))',
                border: '1.5px solid var(--kiosk-intro-ring-border, rgba(201, 169, 110, 0.50))',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  inset: '-14px',
                  borderRadius: '50%',
                  border: '1px solid var(--kiosk-intro-ring-outer-border, rgba(201, 169, 110, 0.22))',
                  pointerEvents: 'none',
                }}
              />
              <Hand size={54} color="var(--kiosk-accent-hi, #DFC086)" strokeWidth={1.7} className="animate-hand-tap" />
            </div>

            <div
              style={{
                width: '100%',
                height: '134px',
                borderRadius: '999px',
                background: 'var(--kiosk-intro-cta-bg, linear-gradient(180deg, var(--kiosk-surface-soft, #FAF8F2) 0%, var(--kiosk-surface-warm, #ECE8DE) 100%))',
                border: '2px solid var(--kiosk-intro-cta-border, #DFC086)',
                boxShadow: '0 18px 40px rgba(0, 0, 0, 0.42), inset 0 2px 0 #FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '0 28px 0 60px',
              }}
            >
              <span
                style={{
                  fontSize: '42px',
                  fontWeight: 900,
                  letterSpacing: '-0.025em',
                  color: 'var(--kiosk-ink, #0F241D)',
                  whiteSpace: 'nowrap',
                }}
              >
                화면을 터치하여 시작하세요
              </span>
              <span
                style={{
                  width: '80px',
                  height: '80px',
                  borderRadius: '50%',
                  background: 'var(--kiosk-intro-arrow-bg, #143B2E)',
                  color: 'var(--kiosk-intro-arrow-color, #F5F3EC)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <ArrowRight size={38} strokeWidth={2.6} />
              </span>
            </div>

            {faceApproachAutoWake && (
              <p
                data-testid="intro-auto-wake-hint"
                style={{
                  color: '#A8B2AE',
                  fontSize: '21px',
                  fontWeight: 600,
                  margin: '-12px 0 0 0',
                  letterSpacing: '-0.01em',
                }}
              >
                안면인식 카메라 앞에 서시면 자동으로 화면이 열립니다
              </p>
            )}
          </div>
        </div>

        {/* 하단 시스템 상태 바 */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            width: '100%',
            borderTop: '1px solid rgba(255, 255, 255, 0.09)',
            paddingTop: '22px',
            zIndex: 2,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '9px',
                height: '9px',
                borderRadius: '50%',
                backgroundColor: isOnline ? '#34C759' : '#DC2626',
              }}
            />
            <span style={{ fontSize: '16px', color: '#848C89', fontWeight: 600 }}>
              {isOnline ? 'Cloud Sync Online' : 'Hybrid Edge DB Mode (무중단 가동)'}
            </span>
            {!isOnline && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#F87171', marginLeft: '10px' }}>
                <ShieldAlert size={15} />
                <span style={{ fontSize: '14px', fontWeight: 700 }}>오프라인 모드 작동 중</span>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '14px',
                padding: '11px 24px',
                borderRadius: '999px',
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid var(--kiosk-intro-live-border, rgba(201, 169, 110, 0.30))',
              }}
            >
              <span style={{ fontSize: '20px', fontWeight: 900, letterSpacing: '0.06em', color: 'var(--kiosk-intro-eyebrow-color, #C9A96E)' }}>
                GOLFOS SYSTEM
              </span>
              <span style={{ fontSize: '18px', color: 'rgba(255, 255, 255, 0.22)' }}>|</span>
              <span style={{ fontSize: '19px', color: '#D5DAD8', fontWeight: 600 }}>
                www.golfos.co.kr
              </span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '3px' }}>
              <span style={{ fontSize: '12px', color: '#7C8381' }}>ID: {api.getTerminalId()}</span>
              <span style={{ fontSize: '11px', color: 'var(--kiosk-accent-hi, #DFC086)', background: 'rgba(201, 169, 110, 0.14)', border: '1px solid var(--kiosk-intro-live-border, rgba(201, 169, 110, 0.30))', padding: '1px 6px', borderRadius: '4px', fontFamily: 'monospace', fontWeight: 700 }}>
                {__APP_VERSION__}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
