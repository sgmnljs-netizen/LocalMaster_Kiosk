import { useState, useEffect } from 'react';

export type DeviceHealthStatus = 'ONLINE' | 'OFFLINE' | 'CHECKING';
export type KioskPrinterCode = 'ONLINE' | 'PAPER_NEAR_END' | 'PAPER_OUT' | 'COVER_OPEN' | 'OFFLINE';

export interface KioskHardwareHealthState {
  vcatStatus: DeviceHealthStatus;
  printerStatus: DeviceHealthStatus;
  printerCode: KioskPrinterCode;
  printerStatusHex: string | null;
  paperNearEnd: boolean;
  lastCheckedAt: number | null;
  vcatErrorMessage: string | null;
  printerErrorMessage: string | null;
}

let healthState: KioskHardwareHealthState = {
  vcatStatus: 'ONLINE',
  printerStatus: 'ONLINE',
  printerCode: 'ONLINE',
  printerStatusHex: null,
  paperNearEnd: false,
  lastCheckedAt: null,
  vcatErrorMessage: null,
  printerErrorMessage: null,
};

const listeners = new Set<(state: KioskHardwareHealthState) => void>();

function notify() {
  Array.from(listeners).forEach((listener) => {
    try {
      listener({ ...healthState });
    } catch {
      // 개별 리스너 예외 격리
    }
  });
}

export function getKioskHardwareHealth(): KioskHardwareHealthState {
  return { ...healthState };
}

export function normalizeDeviceHealthStatus(
  raw: unknown,
  fallback: DeviceHealthStatus = 'ONLINE'
): DeviceHealthStatus {
  const token = String(raw ?? '').trim().toUpperCase();
  if (token === 'ONLINE' || token === 'OFFLINE' || token === 'CHECKING') {
    return token;
  }
  return fallback;
}

export function normalizeKioskPrinterCode(
  raw: unknown,
  fallback: KioskPrinterCode = 'ONLINE'
): KioskPrinterCode {
  const token = String(raw ?? '').trim().toUpperCase();
  if (
    token === 'ONLINE' ||
    token === 'PAPER_NEAR_END' ||
    token === 'PAPER_OUT' ||
    token === 'COVER_OPEN' ||
    token === 'OFFLINE'
  ) {
    return token;
  }
  return fallback;
}

export function setKioskHardwareHealth(partial: Partial<KioskHardwareHealthState>) {
  const sanitized: Partial<KioskHardwareHealthState> = { ...partial };
  if (sanitized.vcatStatus !== undefined) {
    sanitized.vcatStatus = normalizeDeviceHealthStatus(sanitized.vcatStatus, healthState.vcatStatus);
  }
  if (sanitized.printerStatus !== undefined) {
    sanitized.printerStatus = normalizeDeviceHealthStatus(sanitized.printerStatus, healthState.printerStatus);
  }
  if (sanitized.printerCode !== undefined) {
    sanitized.printerCode = normalizeKioskPrinterCode(sanitized.printerCode, healthState.printerCode);
  }
  if (sanitized.lastCheckedAt !== undefined && sanitized.lastCheckedAt !== null) {
    sanitized.lastCheckedAt =
      typeof sanitized.lastCheckedAt === 'number' &&
      Number.isFinite(sanitized.lastCheckedAt) &&
      sanitized.lastCheckedAt > 0
        ? Math.floor(sanitized.lastCheckedAt)
        : Date.now();
  }
  if (sanitized.vcatErrorMessage !== undefined && sanitized.vcatErrorMessage !== null) {
    sanitized.vcatErrorMessage =
      typeof sanitized.vcatErrorMessage === 'string'
        ? sanitized.vcatErrorMessage
        : String((sanitized.vcatErrorMessage as { message?: unknown })?.message ?? sanitized.vcatErrorMessage);
  }
  if (sanitized.printerErrorMessage !== undefined && sanitized.printerErrorMessage !== null) {
    sanitized.printerErrorMessage =
      typeof sanitized.printerErrorMessage === 'string'
        ? sanitized.printerErrorMessage
        : String((sanitized.printerErrorMessage as { message?: unknown })?.message ?? sanitized.printerErrorMessage);
  }

  let changed = false;
  for (const key of Object.keys(sanitized) as (keyof KioskHardwareHealthState)[]) {
    if (healthState[key] !== sanitized[key]) {
      changed = true;
      break;
    }
  }
  if (changed) {
    healthState = { ...healthState, ...sanitized };
    notify();
  }
}

export function setKioskHealthStatus(
  vcatStatus: DeviceHealthStatus,
  printerStatus: DeviceHealthStatus,
  vcatError: string | null = null,
  printerError: string | null = null
) {
  const normVcat = normalizeDeviceHealthStatus(vcatStatus, healthState.vcatStatus);
  const normPrinter = normalizeDeviceHealthStatus(printerStatus, healthState.printerStatus);
  const nextPrinterCode: KioskPrinterCode = normPrinter === 'ONLINE' ? 'ONLINE' : 'OFFLINE';
  setKioskHardwareHealth({
    vcatStatus: normVcat,
    printerStatus: normPrinter,
    printerCode: nextPrinterCode,
    paperNearEnd: false,
    vcatErrorMessage: vcatError,
    printerErrorMessage: printerError,
    lastCheckedAt: Date.now(),
  });
}

export const setVcatStatus = (status: DeviceHealthStatus, error: string | null = null) => {
  setKioskHardwareHealth({ vcatStatus: status, vcatErrorMessage: error });
};

export const setPrinterStatus = (
  status: DeviceHealthStatus,
  error: string | null = null,
  meta?: { code?: KioskPrinterCode; statusHex?: string | null; paperNearEnd?: boolean }
) => {
  const normStatus = normalizeDeviceHealthStatus(status, healthState.printerStatus);
  const defaultCode: KioskPrinterCode = normStatus === 'ONLINE' ? 'ONLINE' : 'OFFLINE';
  const nextCode: KioskPrinterCode =
    meta?.code !== undefined ? normalizeKioskPrinterCode(meta.code, defaultCode) : defaultCode;
  setKioskHardwareHealth({
    printerStatus: normStatus,
    printerErrorMessage: error,
    printerCode: nextCode,
    printerStatusHex: meta?.statusHex !== undefined ? meta.statusHex : healthState.printerStatusHex,
    paperNearEnd: meta?.paperNearEnd ?? (nextCode === 'PAPER_NEAR_END'),
  });
};

export const setLastCheckedAt = (timestamp: number) => {
  const safeTimestamp =
    typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0
      ? Math.floor(timestamp)
      : Date.now();
  setKioskHardwareHealth({ lastCheckedAt: safeTimestamp });
};

export interface KioskPrinterHealthSnapshot {
  printerStatus: DeviceHealthStatus;
  printerCode: KioskPrinterCode;
  printerStatusHex: string | null;
  paperNearEnd: boolean;
  printerErrorMessage: string | null;
}

function pickPrinterHealth(state: KioskHardwareHealthState): KioskPrinterHealthSnapshot {
  return {
    printerStatus: state.printerStatus,
    printerCode: state.printerCode,
    printerStatusHex: state.printerStatusHex,
    paperNearEnd: state.paperNearEnd,
    printerErrorMessage: state.printerErrorMessage,
  };
}

/**
 * [L-2] 프린터 상태 필드만 선택 구독해 30초 주기 lastCheckedAt 갱신으로 인한
 * KioskSettingsModal 불필요 리렌더를 차단한다.
 */
export function useKioskPrinterHealth() {
  const [printer, setPrinter] = useState<KioskPrinterHealthSnapshot>(() => pickPrinterHealth(getKioskHardwareHealth()));

  useEffect(() => {
    const onChange = (next: KioskHardwareHealthState) => {
      setPrinter((prev) => {
        if (
          prev.printerStatus === next.printerStatus &&
          prev.printerCode === next.printerCode &&
          prev.printerStatusHex === next.printerStatusHex &&
          prev.paperNearEnd === next.paperNearEnd &&
          prev.printerErrorMessage === next.printerErrorMessage
        ) {
          return prev;
        }
        return pickPrinterHealth(next);
      });
    };
    listeners.add(onChange);
    onChange(getKioskHardwareHealth());
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  return {
    ...printer,
    setPrinterStatus,
  };
}

export function useKioskHardwareHealthStore() {
  const [state, setState] = useState<KioskHardwareHealthState>(() => getKioskHardwareHealth());

  useEffect(() => {
    listeners.add(setState);
    setState(getKioskHardwareHealth());
    return () => {
      listeners.delete(setState);
    };
  }, []);

  return {
    ...state,
    setVcatStatus,
    setPrinterStatus,
    setLastCheckedAt,
  };
}
