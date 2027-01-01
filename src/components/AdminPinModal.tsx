import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Lock, X, Delete } from 'lucide-react';
import {
  useKioskSettings,
  setKioskAdminSessionToken,
  computeOwnerPinDigest,
  verifyOfflineAdminOrEngineerPin,
} from '../stores/kioskSettings';
import { api } from '../services/api';

interface AdminPinModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const ADMIN_PIN_IDLE_CLOSE_MS = 30000;
const DEFAULT_SERVER_PIN_LOCKOUT_SEC = 60;

export interface AdminPinKeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  targetTagName?: string | null;
  isContentEditable?: boolean;
}

export function shouldIgnoreAdminPinKeyEvent(evt: AdminPinKeyLike): boolean {
  if (evt.ctrlKey || evt.metaKey || evt.altKey || evt.repeat || evt.isComposing) {
    return true;
  }
  const tag = String(evt.targetTagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || evt.isContentEditable) {
    return true;
  }
  return false;
}

export function parseAdminPinLockoutSeconds(
  message?: string | null,
  fallbackSec: number = DEFAULT_SERVER_PIN_LOCKOUT_SEC
): number {
  const safeFallback = Number.isFinite(fallbackSec) && fallbackSec > 0 ? Math.floor(fallbackSec) : DEFAULT_SERVER_PIN_LOCKOUT_SEC;
  if (typeof message !== 'string' || !message.trim()) {
    return safeFallback;
  }
  const secMatch = message.match(/(\d+)\s*초/);
  if (!secMatch) {
    return safeFallback;
  }
  const parsed = Number(secMatch[1]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(3600, Math.floor(parsed)) : safeFallback;
}

// Why(H-04): 모달 닫기/재오픈 및 새로고침(Ctrl+Shift+R)으로 5회 실패 잠금이 초기화되는 브루트포스 우회를 차단하기 위해
//            런타임 모듈 스코프와 sessionStorage에 실패 횟수·잠금 만료 시각을 이중 영속 유지한다.
const ADMIN_PIN_LOCKOUT_STORAGE_KEY = 'lm_kiosk_admin_pin_lockout_v1';
const persistedAdminPinLockout: { failCount: number; lockoutUntil: number | null } = {
  failCount: 0,
  lockoutUntil: null,
};

function readPersistedLockoutFromSession(): { failCount: number; lockoutUntil: number | null } | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(ADMIN_PIN_LOCKOUT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { failCount?: unknown; lockoutUntil?: unknown };
    const failCount =
      typeof parsed.failCount === 'number' && Number.isFinite(parsed.failCount) && parsed.failCount >= 0
        ? Math.floor(parsed.failCount)
        : 0;
    const lockoutUntil =
      typeof parsed.lockoutUntil === 'number' && Number.isFinite(parsed.lockoutUntil) && parsed.lockoutUntil > 0
        ? parsed.lockoutUntil
        : null;
    return { failCount, lockoutUntil };
  } catch {
    return null;
  }
}

function writePersistedLockoutToSession(state: { failCount: number; lockoutUntil: number | null }): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (state.failCount === 0 && state.lockoutUntil === null) {
      sessionStorage.removeItem(ADMIN_PIN_LOCKOUT_STORAGE_KEY);
    } else {
      sessionStorage.setItem(ADMIN_PIN_LOCKOUT_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // ignore storage sandbox errors
  }
}

export function getPersistedAdminPinLockoutState(nowMs: number = Date.now()): {
  failCount: number;
  lockoutUntil: number | null;
} {
  if (persistedAdminPinLockout.failCount === 0 && persistedAdminPinLockout.lockoutUntil === null) {
    const stored = readPersistedLockoutFromSession();
    if (stored) {
      persistedAdminPinLockout.failCount = stored.failCount;
      persistedAdminPinLockout.lockoutUntil = stored.lockoutUntil;
    }
  }
  if (persistedAdminPinLockout.lockoutUntil !== null && nowMs >= persistedAdminPinLockout.lockoutUntil) {
    persistedAdminPinLockout.failCount = 0;
    persistedAdminPinLockout.lockoutUntil = null;
    writePersistedLockoutToSession(persistedAdminPinLockout);
  }
  return { ...persistedAdminPinLockout };
}

export function recordAdminPinFailure(nowMs: number = Date.now()): {
  failCount: number;
  lockoutUntil: number | null;
} {
  const current = getPersistedAdminPinLockoutState(nowMs);
  const nextFail = current.failCount + 1;
  persistedAdminPinLockout.failCount = nextFail;
  if (nextFail >= 5) {
    persistedAdminPinLockout.lockoutUntil = nowMs + 30000;
  }
  writePersistedLockoutToSession(persistedAdminPinLockout);
  return { ...persistedAdminPinLockout };
}

export function clearPersistedAdminPinLockout(): void {
  persistedAdminPinLockout.failCount = 0;
  persistedAdminPinLockout.lockoutUntil = null;
  writePersistedLockoutToSession(persistedAdminPinLockout);
}

export function setPersistedAdminPinLockout(failCount: number, lockoutUntil: number | null): void {
  persistedAdminPinLockout.failCount = Math.max(0, Math.floor(failCount));
  persistedAdminPinLockout.lockoutUntil = lockoutUntil;
  writePersistedLockoutToSession(persistedAdminPinLockout);
}

export function clearAdminPinMemoryCacheForTest(): void {
  persistedAdminPinLockout.failCount = 0;
  persistedAdminPinLockout.lockoutUntil = null;
}

export function resetAdminPinLockoutStateForTest(): void {
  clearPersistedAdminPinLockout();
}

export const AdminPinModal: React.FC<AdminPinModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const { settings, updateSettings } = useKioskSettings();
  const [pin, setPin] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [failCount, setFailCount] = useState(() => getPersistedAdminPinLockoutState().failCount);
  const [lockoutUntil, setLockoutUntil] = useState<number | null>(() => getPersistedAdminPinLockoutState().lockoutUntil);
  const [isVerifying, setIsVerifying] = useState(false);
  const isOpenRef = useRef<boolean>(isOpen);
  const pinRef = useRef<string>('');
  const isVerifyingRef = useRef<boolean>(false);
  const verifyGenRef = useRef<number>(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  isOpenRef.current = isOpen;

  const resetIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (!isOpen) return;
    idleTimerRef.current = setTimeout(() => {
      pinRef.current = '';
      setPin('');
      setErrorMsg('');
      onClose();
    }, ADMIN_PIN_IDLE_CLOSE_MS);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen) {
      verifyGenRef.current += 1;
      pinRef.current = '';
      isVerifyingRef.current = false;
      setPin('');
      const persisted = getPersistedAdminPinLockoutState(Date.now());
      setFailCount(persisted.failCount);
      setLockoutUntil(persisted.lockoutUntil);
      if (persisted.lockoutUntil && Date.now() < persisted.lockoutUntil) {
        const rem = Math.ceil((persisted.lockoutUntil - Date.now()) / 1000);
        setErrorMsg(`PIN 5회 오류로 잠금되었습니다. (${rem}초 후 재시도)`);
      } else {
        setErrorMsg('');
      }
      setIsVerifying(false);
      resetIdleTimer();
    } else {
      verifyGenRef.current += 1;
      pinRef.current = '';
      isVerifyingRef.current = false;
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (failDelayTimerRef.current) {
        clearTimeout(failDelayTimerRef.current);
        failDelayTimerRef.current = null;
      }
    }
    return () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (failDelayTimerRef.current) {
        clearTimeout(failDelayTimerRef.current);
        failDelayTimerRef.current = null;
      }
    };
  }, [isOpen, resetIdleTimer]);

  useEffect(() => {
    if (!lockoutUntil) return;
    const timer = setInterval(() => {
      const rem = Math.ceil((lockoutUntil - Date.now()) / 1000);
      if (rem <= 0) {
        // Why(LOW-1): 잠금 만료 직후(<500ms) 이미 신규 실패가 기록된 경우 해당 failCount를 덮어쓰지 않는다.
        if (persistedAdminPinLockout.lockoutUntil === lockoutUntil) {
          clearPersistedAdminPinLockout();
          setFailCount(0);
          setErrorMsg('');
        }
        setLockoutUntil(null);
      } else {
        setErrorMsg(`PIN 5회 오류로 잠금되었습니다. (${rem}초 후 재시도)`);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [lockoutUntil]);

  // ⌨️ 물리 키보드 및 텐키패드(Numpad) 입력 지원 (키 길게 누름 repeat 차단 및 Capture 격리)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      if (
        shouldIgnoreAdminPinKeyEvent({
          key: e.key,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          repeat: e.repeat,
          isComposing: e.isComposing,
          targetTagName: targetEl?.tagName,
          isContentEditable: targetEl?.isContentEditable,
        })
      ) {
        return;
      }
      resetIdleTimer();
      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        void handleNumClick(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        handleDelete();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (!isVerifyingRef.current) {
          handleClear();
          onClose();
        }
      } else if (e.key === 'Delete') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        handleClear();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, pin, lockoutUntil, failCount, isVerifying, settings.adminPin, settings.adminPinDigest, settings.hasCustomAdminPin]);

  if (!isOpen) return null;

  const applyPinFailure = () => {
    const nextState = recordAdminPinFailure(Date.now());
    const nextFail = nextState.failCount;
    setFailCount(nextFail);
    setLockoutUntil(nextState.lockoutUntil);
    if (failDelayTimerRef.current) {
      clearTimeout(failDelayTimerRef.current);
    }
    failDelayTimerRef.current = setTimeout(() => {
      failDelayTimerRef.current = null;
      if (!isOpenRef.current) return;
      if (nextFail >= 5) {
        const until = persistedAdminPinLockout.lockoutUntil ?? Date.now() + 30000;
        setLockoutUntil(until);
        setErrorMsg(`PIN 5회 오류로 잠금되었습니다. (${Math.max(1, Math.ceil((until - Date.now()) / 1000))}초 후 재시도)`);
      } else {
        setErrorMsg(`관리자 PIN 번호가 일치하지 않습니다. (${nextFail}/5)`);
      }
      pinRef.current = '';
      setPin('');
    }, 150);
  };

  const handleNumClick = async (num: string) => {
    resetIdleTimer();
    if (!isOpenRef.current || isVerifyingRef.current || isVerifying) return;
    const activeLockoutUntil = persistedAdminPinLockout.lockoutUntil ?? lockoutUntil;
    if (activeLockoutUntil && Date.now() < activeLockoutUntil) {
      const rem = Math.ceil((activeLockoutUntil - Date.now()) / 1000);
      setLockoutUntil(activeLockoutUntil);
      setErrorMsg(`PIN 5회 오류로 잠금되었습니다. (${rem}초 후 재시도)`);
      return;
    }
    if (pinRef.current.length >= 4) return;
    const nextPin = pinRef.current + num;
    pinRef.current = nextPin;
    setPin(nextPin);
    setErrorMsg('');

    if (nextPin.length === 4) {
      const requestGen = ++verifyGenRef.current;
      isVerifyingRef.current = true;
      setIsVerifying(true);
      try {
        const res = await api.verifyAdminPin(nextPin);
        if (!isOpenRef.current || verifyGenRef.current !== requestGen) return;
        if (!res.offline) {
          if (res.valid) {
            setKioskAdminSessionToken(res.pin_session_token || null, null);
            if (res.role === 'OWNER') {
              updateSettings(
                {
                  adminPin: '',
                  adminPinDigest: computeOwnerPinDigest(nextPin),
                  hasCustomAdminPin: Boolean(res.has_custom_admin_pin),
                },
                { syncRemote: false }
              );
            }
            pinRef.current = '';
            setPin('');
            setErrorMsg('');
            clearPersistedAdminPinLockout();
            setFailCount(0);
            setLockoutUntil(null);
            onSuccess();
          } else {
            if (typeof res.has_custom_admin_pin === 'boolean') {
              updateSettings({ hasCustomAdminPin: res.has_custom_admin_pin }, { syncRemote: false });
            }
            if (res.locked) {
              const remSec = parseAdminPinLockoutSeconds(res.message);
              const until = Date.now() + remSec * 1000;
              setPersistedAdminPinLockout(5, until);
              setFailCount(5);
              setLockoutUntil(until);
              setErrorMsg(res.message || `PIN 5회 오류로 잠금되었습니다. (${remSec}초 후 재시도)`);
              pinRef.current = '';
              setPin('');
            } else {
              applyPinFailure();
            }
          }
          return;
        }

        // 서버 미연결(오프라인 또는 잘못된 apiUrl 복구 상황) 폴백: 로컬 점주 다이제스트 + 엔지니어 솔트 다이제스트 검증
        const offlineCheck = verifyOfflineAdminOrEngineerPin(
          nextPin,
          settings.adminPin,
          settings.hasCustomAdminPin,
          settings.adminPinDigest
        );
        if (offlineCheck.valid) {
          setKioskAdminSessionToken(null, nextPin);
          pinRef.current = '';
          setPin('');
          setErrorMsg('');
          clearPersistedAdminPinLockout();
          setFailCount(0);
          setLockoutUntil(null);
          onSuccess();
        } else {
          applyPinFailure();
        }
      } finally {
        if (verifyGenRef.current === requestGen) {
          isVerifyingRef.current = false;
          if (isOpenRef.current) {
            setIsVerifying(false);
          }
        }
      }
    }
  };

  const handleDelete = () => {
    resetIdleTimer();
    if (isVerifyingRef.current || isVerifying || (lockoutUntil && Date.now() < lockoutUntil)) return;
    const nextPin = pinRef.current.slice(0, -1);
    pinRef.current = nextPin;
    setPin(nextPin);
    setErrorMsg('');
  };

  const handleClear = () => {
    resetIdleTimer();
    if (isVerifyingRef.current || isVerifying) return;
    pinRef.current = '';
    setPin('');
    if (!lockoutUntil || Date.now() >= lockoutUntil) {
      setErrorMsg('');
    }
  };

  return (
    <div
      data-testid="admin-pin-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        zIndex: 100005,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
      }}
    >
      <div
        data-testid="admin-pin-modal-card"
        style={{
          width: '420px',
          maxWidth: '92vw',
          background: '#ffffff',
          borderRadius: '32px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 24px 60px rgba(15, 23, 42, 0.18), 0 4px 16px rgba(15, 23, 42, 0.06)',
          padding: '36px 32px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          position: 'relative',
          color: 'var(--kiosk-ink, #0F241D)',
          fontFamily: 'Pretendard, -apple-system, BlinkMacSystemFont, system-ui, Roboto, sans-serif',
          boxSizing: 'border-box',
        }}
      >
        {/* 닫기 버튼 */}
        <button
          onClick={() => {
            if (isVerifyingRef.current) return;
            handleClear();
            onClose();
          }}
          style={{
            position: 'absolute',
            top: '20px',
            right: '20px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
            borderRadius: '50%',
            width: '40px',
            height: '40px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--kiosk-ink-body, #4D5A54)',
            cursor: 'pointer',
            transition: 'all 0.2s ease',
          }}
        >
          <X size={20} />
        </button>

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
          <div
            style={{
              padding: '10px',
              background: 'var(--kiosk-sage-bg, #E3F2EA)',
              border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
              borderRadius: '16px',
              color: 'var(--kiosk-primary, #143B2E)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Lock size={24} />
          </div>
          <h2 style={{ fontSize: '22px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.5px' }}>
            키오스크 관리자 인증
          </h2>
        </div>

        <p style={{ fontSize: '14px', color: 'var(--kiosk-ink-sub, #5A6862)', fontWeight: 500, margin: '0 0 28px 0', textAlign: 'center' }}>
          관리자 마스터 PIN 4자리를 입력하세요
        </p>

        {/* PIN 4-Dot Indicator */}
        <div style={{ display: 'flex', gap: '16px', marginBottom: '24px' }}>
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              style={{
                width: '20px',
                height: '20px',
                borderRadius: '50%',
                border: pin.length > idx ? '2px solid var(--kiosk-primary, #143B2E)' : '2px solid var(--kiosk-border-strong, #CCC6B6)',
                backgroundColor: pin.length > idx ? '#10b981' : 'var(--kiosk-recessed, #EAE6DA)',
                boxShadow: pin.length > idx ? '0 0 12px rgba(16, 185, 129, 0.45)' : 'none',
                transition: 'all 0.15s ease',
                transform: pin.length > idx ? 'scale(1.15)' : 'scale(1)',
              }}
            />
          ))}
        </div>

        {errorMsg && (
          <div
            style={{
              color: '#dc2626',
              fontSize: '13px',
              fontWeight: 700,
              marginBottom: '16px',
              textAlign: 'center',
            }}
          >
            {errorMsg}
          </div>
        )}

        {/* Big Touch Keypad */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: '12px',
            width: '100%',
          }}
        >
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((num) => (
            <button
              key={num}
              onClick={() => handleNumClick(num)}
              style={{
                height: '68px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                borderRadius: '20px',
                color: 'var(--kiosk-ink, #0F241D)',
                fontSize: '26px',
                fontWeight: 800,
                cursor: 'pointer',
                boxShadow: '0 2px 6px rgba(15, 23, 42, 0.04)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                userSelect: 'none',
              }}
            >
              {num}
            </button>
          ))}
          <button
            onClick={handleClear}
            style={{
              height: '68px',
              background: 'var(--kiosk-recessed, #EAE6DA)',
              border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
              borderRadius: '20px',
              color: 'var(--kiosk-ink-body, #4D5A54)',
              fontSize: '15px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              userSelect: 'none',
            }}
          >
            초기화
          </button>
          <button
            onClick={() => handleNumClick('0')}
            style={{
              height: '68px',
              background: 'var(--kiosk-canvas, #F5F3EC)',
              border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
              borderRadius: '20px',
              color: 'var(--kiosk-ink, #0F241D)',
              fontSize: '26px',
              fontWeight: 800,
              cursor: 'pointer',
              boxShadow: '0 2px 6px rgba(15, 23, 42, 0.04)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              userSelect: 'none',
            }}
          >
            0
          </button>
          <button
            onClick={handleDelete}
            style={{
              height: '68px',
              background: 'var(--kiosk-recessed, #EAE6DA)',
              border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
              borderRadius: '20px',
              color: 'var(--kiosk-ink-body, #4D5A54)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              userSelect: 'none',
            }}
          >
            <Delete size={24} />
          </button>
        </div>
      </div>
    </div>
  );
};
