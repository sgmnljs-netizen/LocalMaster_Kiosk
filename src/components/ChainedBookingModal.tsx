import React from 'react';
import { Clock, AlertTriangle, CheckCircle, X } from 'lucide-react';
import { Bay } from '../services/api';
import { TimeMaster } from '../utils/timeMaster';
import { KioskTimeDisplay, KioskTimeRangeDisplay } from './common/KioskTimeDisplay';

interface ChainedBookingModalProps {
  isOpen: boolean;
  bay: Bay | null;
  startTimeStr: string; // e.g. "20:46"
  endTimeStr: string;   // e.g. "21:46"
  minutesWait: number;  // e.g. 26
  durationMin?: number; // e.g. 60
  onConfirm: () => void;
  onClose: () => void;
  lang?: 'KO' | 'EN';
}

export const ChainedBookingModal: React.FC<ChainedBookingModalProps> = ({
  isOpen,
  bay,
  startTimeStr,
  endTimeStr,
  minutesWait,
  durationMin = 60,
  onConfirm,
  onClose,
  lang = 'KO',
}) => {
  if (!isOpen || !bay) return null;

  const displayStart = TimeMaster.formatDisplayTime(startTimeStr, lang, startTimeStr);

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(15, 36, 29, 0.60)',
        backdropFilter: 'blur(12px)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
      }}
    >
      <div
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '32px',
          padding: '36px 40px',
          maxWidth: '540px',
          width: '100%',
          boxShadow: '0 25px 50px -12px rgba(15, 36, 29, 0.30)',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          position: 'relative',
          animation: 'modalSlideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {/* 닫기 버튼 */}
        <button
          onClick={onClose}
          style={{
            position: 'absolute',
            top: '24px',
            right: '24px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            borderRadius: '50%',
            width: '40px',
            height: '40px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            color: 'var(--kiosk-primary, #143B2E)',
          }}
        >
          <X size={20} />
        </button>

        {/* 1. 상단 경고/안내 뱃지 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '20px' }}>
          <div
            style={{
              padding: '10px',
              borderRadius: '16px',
              backgroundColor: 'var(--kiosk-amber-bg, #FAF0E4)',
              color: 'var(--kiosk-amber, #B4691E)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <AlertTriangle size={28} />
          </div>
          <div>
            <div style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-amber, #B4691E)', letterSpacing: '-0.2px' }}>
              연쇄 예약 안내 (Next-Slot Booking)
            </div>
            <div style={{ fontSize: '20px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)', letterSpacing: '-0.5px' }}>
              {String(bay.bay_no).padStart(2, '0')}번 타석 연쇄 배정
            </div>
          </div>
        </div>

        {/* 2. 메인 시각 안내 카드 */}
        <div
          style={{
            backgroundColor: 'var(--kiosk-mint-wash, #F0F7F3)',
            border: '2px solid var(--kiosk-sage-border, #8FC4AA)',
            borderRadius: '24px',
            padding: '24px',
            textAlign: 'center',
            marginBottom: '24px',
            boxShadow: '0 10px 25px -5px rgba(20, 59, 46, 0.12)',
          }}
        >
          <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)', marginBottom: '6px' }}>
            입장 예정 시각 (앞 세션 종료 1분 후)
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px' }}>
            <Clock size={30} strokeWidth={2.4} style={{ color: 'var(--kiosk-primary, #143B2E)', flexShrink: 0 }} />
            <KioskTimeDisplay
              value={startTimeStr}
              lang={lang}
              suffix=" 시작"
              digitFontSize={38}
              badgeFontSize={18}
              color="var(--kiosk-primary, #143B2E)"
              fallback={startTimeStr}
              gap={7}
            />
          </div>
          <div style={{ fontSize: '15px', fontWeight: 800, color: 'var(--kiosk-vacant, #1A7A55)', marginTop: '8px' }}>
            ({minutesWait > 0 ? `${minutesWait}분 뒤 입장` : '즉시 입장 가능'})
          </div>
        </div>

        {/* 3. 이용 예정 상세 스펙 */}
        <div
          style={{
            backgroundColor: 'var(--kiosk-canvas, #F5F3EC)',
            border: '1px solid var(--kiosk-border, #DDD8CA)',
            borderRadius: '20px',
            padding: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            marginBottom: '28px',
            fontSize: '15px',
            color: 'var(--kiosk-ink-body, #4D5A54)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600, color: 'var(--kiosk-ink-sub, #5A6862)' }}>이용 구간</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
              <KioskTimeRangeDisplay
                start={startTimeStr}
                end={endTimeStr}
                lang={lang}
                digitFontSize={16}
                crossPeriodDigitFontSize={15}
                badgeFontSize={11}
                fontWeight={800}
                color="var(--kiosk-ink, #0F241D)"
              />
              <span>({durationMin}분)</span>
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600, color: 'var(--kiosk-ink-sub, #5A6862)' }}>타석 번호</span>
            <span style={{ fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>{String(bay.bay_no).padStart(2, '0')}번 타석</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600, color: 'var(--kiosk-ink-sub, #5A6862)' }}>자동 알림</span>
            <span style={{ fontWeight: 800, color: 'var(--kiosk-primary, #143B2E)', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <CheckCircle size={15} /> 알림 설정 매장은 알림톡·문자 안내 발송
            </span>
          </div>
        </div>

        {/* 4. 하단 액션 버튼 */}
        <div style={{ display: 'flex', gap: '12px' }}>
          <button
            onClick={onClose}
            style={{
              flex: 1,
              padding: '18px',
              borderRadius: '16px',
              border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
              backgroundColor: 'var(--kiosk-surface-soft, #FAF8F2)',
              color: 'var(--kiosk-ink, #0F241D)',
              fontWeight: 800,
              fontSize: '18px',
              cursor: 'pointer',
            }}
          >
            다른 타석 선택
          </button>
          <button
            onClick={onConfirm}
            style={{
              flex: 1.6,
              padding: '18px',
              borderRadius: '16px',
              border: '1px solid var(--kiosk-accent, #B38E52)',
              backgroundColor: 'var(--kiosk-primary, #143B2E)',
              color: 'var(--kiosk-surface-soft, #FAF8F2)',
              fontWeight: 900,
              fontSize: '18px',
              cursor: 'pointer',
              boxShadow: '0 10px 20px -5px rgba(15, 36, 29, 0.32)',
            }}
          >
            {displayStart} 배정 결제하기
          </button>
        </div>
      </div>
    </div>
  );
};
