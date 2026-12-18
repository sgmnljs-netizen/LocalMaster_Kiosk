/**
 * [무인 키오스크 VAN 결제 상태 머신 커스텀 훅]
 * 단말기 결제 라이프사이클(대기 ➔ 카드삽입 ➔ 승인 ➔ 완료/실패) 및 30초 카운트다운 타이머 관리
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import { kioskVanClient } from '../services/van/van_client';
import { KIOSK_VAN_APPROVAL_TIMEOUT_SEC } from '../services/van/adapters/BaseVanAdapter';
import {
  normalizeVanProvider,
  type CardPaymentRequestParams,
  type CardApprovalResult,
  type VanPaymentState,
} from '../services/van/van_types';
import { resolveDefaultVanPort, useKioskSettings } from '../stores/kioskSettings';

interface UseKioskVanPaymentReturn {
  state: VanPaymentState;
  isProcessing: boolean;
  remainingSeconds: number;
  error: string | null;
  result: CardApprovalResult | null;
  startPayment: (params: CardPaymentRequestParams) => Promise<CardApprovalResult>;
  cancelPayment: () => void;
  reset: () => void;
}

export function sanitizeVanPort(rawPort: unknown, defaultPort = 9099): number {
  const fallback =
    Number.isInteger(defaultPort) && defaultPort >= 1 && defaultPort <= 65535
      ? defaultPort
      : 9099;
  if (typeof rawPort === 'boolean' || rawPort === null || rawPort === undefined) {
    return fallback;
  }
  if (typeof rawPort === 'number') {
    return Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : fallback;
  }
  const trimmed = String(rawPort).trim();
  if (!trimmed) return fallback;

  let candidateDigits = '';
  if (/^\d+$/.test(trimmed)) {
    candidateDigits = trimmed;
  } else {
    const hostPortMatch = trimmed.match(/^(?:https?:\/\/)?(?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])?:(\d+)\/?$/);
    if (hostPortMatch) {
      candidateDigits = hostPortMatch[1];
    }
  }
  if (!candidateDigits) {
    return fallback;
  }
  const parsed = Number.parseInt(candidateDigits, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

export function sanitizeVanTimeoutSeconds(
  rawTimeout: unknown,
  fallback = KIOSK_VAN_APPROVAL_TIMEOUT_SEC
): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback) && fallback >= 1
      ? Math.min(180, Math.floor(fallback))
      : KIOSK_VAN_APPROVAL_TIMEOUT_SEC;
  if (typeof rawTimeout === 'boolean' || rawTimeout === null || rawTimeout === undefined) {
    return safeFallback;
  }
  const parsed =
    typeof rawTimeout === 'number'
      ? rawTimeout
      : typeof rawTimeout === 'string' && rawTimeout.trim() !== ''
        ? Number(rawTimeout.trim())
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 1) {
    return safeFallback;
  }
  return Math.min(180, Math.floor(parsed));
}

export function useKioskVanPayment(): UseKioskVanPaymentReturn {
  const { settings } = useKioskSettings();
  const [state, setState] = useState<VanPaymentState>('IDLE');
  const [remainingSeconds, setRemainingSeconds] = useState<number>(KIOSK_VAN_APPROVAL_TIMEOUT_SEC);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CardApprovalResult | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const remainingSecondsRef = useRef<number>(KIOSK_VAN_APPROVAL_TIMEOUT_SEC);
  const isTimeoutRef = useRef<boolean>(false);
  const stateRef = useRef<VanPaymentState>('IDLE');
  const inFlightRef = useRef<boolean>(false);
  const activeRequestCountRef = useRef<number>(0);
  const attemptSeqRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const pendingConfigSyncRef = useRef<{
    provider: ReturnType<typeof normalizeVanProvider>;
    terminalId: string;
    vcatPort: number;
  } | null>(null);

  const updateVanState = useCallback((next: VanPaymentState) => {
    stateRef.current = next;
    if (isMountedRef.current) {
      setState(next);
    }
  }, []);

  // 키오스크 로컬 설정이 변경되면 vanClient 설정도 동기화
  // Why(W3-KSK-hooks): 결제 진행 중(inFlightRef/activeRequestCountRef > 0)에는 활성 서브가맹점 VAN 구성을
  // 덮어쓰지 않고 pendingConfigSyncRef에 보류한 뒤 결제 종료(finally) 시점에 안전하게 반영한다.
  useEffect(() => {
    const providerDefaultPort = sanitizeVanPort(resolveDefaultVanPort(settings.providerType), 9099);
    const nextConfig = {
      provider: normalizeVanProvider(settings.providerType),
      terminalId: settings.terminalId || '88010003',
      vcatPort: sanitizeVanPort(settings.vcatPort, providerDefaultPort),
    };
    if (inFlightRef.current || activeRequestCountRef.current > 0) {
      pendingConfigSyncRef.current = nextConfig;
      return;
    }
    pendingConfigSyncRef.current = null;
    kioskVanClient.setConfig(nextConfig);
  }, [settings.terminalId, settings.vcatPort, settings.providerType]);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    clearTimer();
    isTimeoutRef.current = false;
    // Why([AUD-M01]): 진행 중 VAN 프로미스가 남아 있으면 reset()에서도 inFlightRef를 성급히 해제하지 않는다.
    if (activeRequestCountRef.current <= 0) {
      inFlightRef.current = false;
    }
    updateVanState('IDLE');
    remainingSecondsRef.current = KIOSK_VAN_APPROVAL_TIMEOUT_SEC;
    if (isMountedRef.current) {
      setRemainingSeconds(KIOSK_VAN_APPROVAL_TIMEOUT_SEC);
      setError(null);
      setResult(null);
    }
  }, [clearTimer, updateVanState]);

  const cancelPayment = useCallback(() => {
    attemptSeqRef.current += 1;
    isTimeoutRef.current = false;
    // Why([H-08]): 실제 VAN 요청이 아직 진행 중(activeRequestCountRef > 0)이면 하위 프로미스 종료(finally) 시점까지
    // inFlightRef를 유지해 취소 직후 연타 재호출이 E_BUSY를 뚫고 싱글톤 AbortController를 덮어쓰는 경합을 차단한다.
    if (activeRequestCountRef.current <= 0) {
      inFlightRef.current = false;
    }
    kioskVanClient.cancelCurrentRequest();
    clearTimer();
    updateVanState('CANCELLED');
    if (isMountedRef.current) {
      setError('결제가 취소되었습니다.');
    }
  }, [clearTimer, updateVanState]);

  const startPayment = useCallback(
    async (params: CardPaymentRequestParams): Promise<CardApprovalResult> => {
      if (!Number.isFinite(params.amount) || params.amount <= 0) {
        return {
          success: false,
          auth_code: '',
          approved_at: new Date().toISOString(),
          card_no_masked: '',
          issuer_name: '',
          acquirer_name: '',
          terminal_id: kioskVanClient.getConfig().terminalId,
          amount: 0,
          installment_months: params.installmentMonths ?? 0,
          error_code: 'E_INVALID_AMOUNT',
          error_message: '결제 금액은 0원보다 커야 합니다.',
        };
      }
      if (inFlightRef.current) {
        return {
          success: false,
          auth_code: '',
          approved_at: new Date().toISOString(),
          card_no_masked: '',
          issuer_name: '',
          acquirer_name: '',
          terminal_id: kioskVanClient.getConfig().terminalId,
          amount: params.amount,
          installment_months: params.installmentMonths ?? 0,
          error_code: 'E_BUSY',
          error_message: '이미 결제가 진행 중입니다.',
        };
      }
      reset();
      const attemptId = ++attemptSeqRef.current;
      activeRequestCountRef.current += 1;
      inFlightRef.current = true;
      isTimeoutRef.current = false;
      const totalTimeout = sanitizeVanTimeoutSeconds(
        params.timeoutSeconds,
        KIOSK_VAN_APPROVAL_TIMEOUT_SEC
      );
      remainingSecondsRef.current = totalTimeout;
      if (isMountedRef.current) {
        setRemainingSeconds(totalTimeout);
      }

      // 1초 단위 타이머 시작 (이미 VAN사 승인 통신 중['REQUESTING']일 때는 소켓 절단 금지 — 어댑터 원장 복구 보장)
      // Why(W3-KSK-hooks): React StrictMode 업데이터 중복 호출 시 부수효과(cancelCurrentRequest/setError)가
      // 오염되지 않도록 남은 초를 ref에서 먼저 감소시킨 뒤 순수 값으로 setRemainingSeconds를 갱신한다.
      timerRef.current = setInterval(() => {
        const nextSec = Math.max(0, remainingSecondsRef.current - 1);
        remainingSecondsRef.current = nextSec;
        if (isMountedRef.current) {
          setRemainingSeconds(nextSec);
        }
        if (nextSec <= 0) {
          clearTimer();
          if (stateRef.current === 'REQUESTING') {
            return;
          }
          if (!isTimeoutRef.current) {
            isTimeoutRef.current = true;
            kioskVanClient.cancelCurrentRequest();
            updateVanState('TIMEOUT');
            if (isMountedRef.current) {
              setError('결제 시간이 초과되어 취소되었습니다.');
            }
          }
        }
      }, 1000);

      try {
        const res = await kioskVanClient.requestCardPayment(
          { ...params, timeoutSeconds: totalTimeout },
          (newState) => {
          if (!isMountedRef.current || attemptSeqRef.current !== attemptId) return;
          if (newState === 'CANCELLED' && isTimeoutRef.current) {
            updateVanState('TIMEOUT');
          } else {
            updateVanState(newState);
          }
        });

        if (attemptSeqRef.current !== attemptId) {
          return res;
        }
        clearTimer();
        if (!isMountedRef.current) {
          return res;
        }

        if (res.success) {
          updateVanState('APPROVED');
          setError(null);
        } else {
          if (res.error_code === 'E_USER_CANCEL' || res.errorCode === 'E_USER_CANCEL') {
            if (isTimeoutRef.current) {
              updateVanState('TIMEOUT');
              setError('결제 시간이 초과되어 취소되었습니다.');
              res.error_code = 'E_TIMEOUT';
            } else {
              updateVanState('CANCELLED');
              setError(res.error_message || '결제가 취소되었습니다.');
            }
          } else {
            if (
              stateRef.current === 'READY' ||
              stateRef.current === 'WAITING_CARD' ||
              stateRef.current === 'REQUESTING'
            ) {
              updateVanState(res.error_code === 'E_TIMEOUT' ? 'TIMEOUT' : 'REJECTED');
            }
            setError(res.error_message || '결제가 승인되지 않았습니다.');
          }
        }

        setResult(res);
        return res;
      } catch (err: unknown) {
        if (attemptSeqRef.current !== attemptId) {
          return {
            success: false,
            auth_code: '',
            approved_at: new Date().toISOString(),
            card_no_masked: '',
            issuer_name: '',
            acquirer_name: '',
            terminal_id: kioskVanClient.getConfig().terminalId,
            amount: params.amount,
            installment_months: 0,
            error_code: 'E_USER_CANCEL',
            error_message: '이전 결제가 취소되었습니다.',
          };
        }
        clearTimer();
        const errMsg = err instanceof Error ? err.message : '단말기 통신 중 오류가 발생했습니다.';
        const failResult: CardApprovalResult = {
          success: false,
          auth_code: '',
          approved_at: new Date().toISOString(),
          card_no_masked: '',
          issuer_name: '',
          acquirer_name: '',
          terminal_id: kioskVanClient.getConfig().terminalId,
          amount: params.amount,
          installment_months: 0,
          error_code: 'E_UNKNOWN',
          error_message: errMsg,
        };
        if (isMountedRef.current) {
          updateVanState('ERROR');
          setError(errMsg);
          setResult(failResult);
        }
        return failResult;
      } finally {
        activeRequestCountRef.current = Math.max(0, activeRequestCountRef.current - 1);
        if (activeRequestCountRef.current === 0 || attemptSeqRef.current === attemptId) {
          inFlightRef.current = false;
        }
        if (activeRequestCountRef.current === 0 && pendingConfigSyncRef.current) {
          const deferredConfig = pendingConfigSyncRef.current;
          pendingConfigSyncRef.current = null;
          kioskVanClient.setConfig(deferredConfig);
        }
      }
    },
    [reset, clearTimer, updateVanState]
  );

  const isProcessing = state === 'READY' || state === 'WAITING_CARD' || state === 'REQUESTING';

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (activeRequestCountRef.current <= 0) {
        inFlightRef.current = false;
      }
      const current = stateRef.current;
      if (
        activeRequestCountRef.current > 0 ||
        current === 'READY' ||
        current === 'WAITING_CARD' ||
        current === 'REQUESTING'
      ) {
        kioskVanClient.cancelCurrentRequest();
      }
      clearTimer();
    };
  }, [clearTimer]);

  return {
    state,
    isProcessing,
    remainingSeconds,
    error,
    result,
    startPayment,
    cancelPayment,
    reset,
  };
}
