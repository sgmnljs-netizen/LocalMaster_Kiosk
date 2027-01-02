import { useEffect, useRef, useCallback } from 'react';
import {
    getKioskHardwareHealth,
    setLastCheckedAt,
    setPrinterStatus,
    setVcatStatus,
    type KioskPrinterCode,
} from '../stores/useKioskHardwareHealthStore';
import {
    getKioskSettings,
    resolveDefaultVanPort,
    resolveVanStatusEndpointPath,
} from '../stores/kioskSettings';
import { getIsMockHardware } from '../services/hardware/adapters/HardwareAdapterFactory';
import { api, isDemoEnvironment } from '../services/api';
import { sanitizeVanPort } from './useKioskVanPayment';

export const HEARTBEAT_INTERVAL_MS = 30000;
export const NEAR_END_HEARTBEAT_INTERVAL_MS = 10000;
// Why: vcat_bridge.py가 KCP SecureVCAT(:29000)에 timeout=5s로 질의하므로,
// 1.5s 클라이언트 타임아웃은 저사양 키오스크 PC의 순간 OS/CPU 스파이크 시 정상 응답(200 OK) 직전에 Abort 오탐을 유발함.
export const PING_TIMEOUT_MS = 3500;
// Why: 단발성 1~5초 응답 지연(Abort/503)에는 즉시 KIOSK_HW_ERROR를 발송하지 않고,
// 연속 2회 실패 시에만 OFFLINE 전환 및 서버 보고(단, PAPER_OUT·COVER_OPEN·isOnline:false 등 명시적 하드웨어 장애는 1회 즉시 반영).
export const TRANSIENT_OFFLINE_THRESHOLD = 2;

export interface HardwareProbeResult {
    nextVcat: 'ONLINE' | 'OFFLINE';
    nextVcatReason: string | null;
    nextPrinter: 'ONLINE' | 'OFFLINE';
    nextPrinterReason: string | null;
}

export interface DetailedHardwareProbeResult extends HardwareProbeResult {
    vcatTransientFailure: boolean;
    printerTransientFailure: boolean;
    printerCode: KioskPrinterCode;
    printerStatusHex: string | null;
    paperNearEnd: boolean;
    printerName: string | null;
    comPort: string | null;
}

async function probeKioskHardwareHealthDetailed(outerSignal?: AbortSignal): Promise<DetailedHardwareProbeResult> {
    if (outerSignal?.aborted) {
        return {
            nextVcat: 'OFFLINE',
            nextVcatReason: 'aborted',
            nextPrinter: 'OFFLINE',
            nextPrinterReason: 'aborted',
            printerCode: 'OFFLINE',
            printerStatusHex: null,
            paperNearEnd: false,
            printerName: null,
            comPort: null,
            vcatTransientFailure: true,
            printerTransientFailure: true,
        };
    }
    // Why: 웹 쇼룸(/demo)에서는 127.0.0.1 로컬 포트 프로브가 브라우저 LNA/CORS 경고 및 콘솔 에러를 유발하므로 즉시 ONLINE 가상 응답
    if (isDemoEnvironment()) {
        return {
            nextVcat: 'ONLINE',
            nextVcatReason: null,
            nextPrinter: 'ONLINE',
            nextPrinterReason: null,
            printerCode: 'ONLINE',
            printerStatusHex: null,
            paperNearEnd: false,
            printerName: 'DEMO Thermal Printer',
            comPort: null,
            vcatTransientFailure: false,
            printerTransientFailure: false,
        };
    }

    const currentSettings = getKioskSettings();
    const defaultPort = sanitizeVanPort(resolveDefaultVanPort(currentSettings.providerType), 9099);
    const port = sanitizeVanPort(currentSettings.vcatPort, defaultPort);
    const statusPath = resolveVanStatusEndpointPath(currentSettings.providerType);
    const isMock = getIsMockHardware();

    let nextVcat: 'ONLINE' | 'OFFLINE' = 'OFFLINE';
    let nextVcatReason: string | null = null;
    let vcatTransientFailure = false;
    {
        const controller = new AbortController();
        const onOuterAbort = () => controller.abort();
        if (outerSignal) {
            outerSignal.addEventListener('abort', onOuterAbort, { once: true });
        }
        const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
        try {
            const res = await fetch(`http://127.0.0.1:${port}${statusPath}`, {
                method: 'GET',
                signal: controller.signal,
            }).catch(() => null);

            if (res && res.ok) {
                let vcatBody: Record<string, unknown> | null = null;
                if (typeof res.json === 'function') {
                    vcatBody = await res.json().catch(() => null);
                }
                const vcatSt = vcatBody?.status ? String(vcatBody.status).trim().toUpperCase() : '';
                if (
                    vcatBody?.isOnline === false ||
                    vcatSt === 'OFFLINE' ||
                    vcatSt === 'ERROR' ||
                    vcatSt === 'DISCONNECTED'
                ) {
                    nextVcat = 'OFFLINE';
                    nextVcatReason =
                        (typeof vcatBody?.message === 'string' && vcatBody.message.trim()) ||
                        `VCAT 단말기 오프라인(${port}${statusPath})`;
                    vcatTransientFailure = false;
                } else {
                    nextVcat = 'ONLINE';
                    vcatTransientFailure = false;
                }
            } else if (isMock && !res) {
                nextVcat = 'ONLINE';
                vcatTransientFailure = false;
            } else {
                nextVcat = 'OFFLINE';
                nextVcatReason = `VCAT 포트(${port}${statusPath}) 응답 없음`;
                vcatTransientFailure = true;
            }
        } catch (err) {
            nextVcat = 'OFFLINE';
            nextVcatReason = String(err);
            vcatTransientFailure = true;
        } finally {
            clearTimeout(timer);
            if (outerSignal) {
                outerSignal.removeEventListener('abort', onOuterAbort);
            }
        }
    }

    if (outerSignal?.aborted) {
        return {
            nextVcat,
            nextVcatReason,
            nextPrinter: 'OFFLINE',
            nextPrinterReason: 'aborted',
            printerCode: 'OFFLINE',
            printerStatusHex: null,
            paperNearEnd: false,
            printerName: null,
            comPort: null,
            vcatTransientFailure,
            printerTransientFailure: true,
        };
    }

    let nextPrinter: 'ONLINE' | 'OFFLINE' = 'OFFLINE';
    let nextPrinterReason: string | null = null;
    let printerTransientFailure = false;
    let printerCode: KioskPrinterCode = 'OFFLINE';
    let printerStatusHex: string | null = null;
    let paperNearEnd = false;
    let printerName: string | null = null;
    let comPort: string | null = null;
    {
        const controller = new AbortController();
        const onOuterAbort = () => controller.abort();
        if (outerSignal) {
            outerSignal.addEventListener('abort', onOuterAbort, { once: true });
        }
        const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
        try {
            const res = await fetch('http://127.0.0.1:18080/health', {
                method: 'GET',
                signal: controller.signal,
            }).catch(() => null);

            if (res && res.ok) {
                let healthBody: Record<string, unknown> | null = null;
                if (typeof res.json === 'function') {
                    healthBody = await res.json().catch(() => null);
                }
                const rawPrinterSt = healthBody?.printer_status ? String(healthBody.printer_status).trim().toUpperCase() : '';
                const rawDaemonSt = healthBody?.status ? String(healthBody.status).trim().toUpperCase() : '';
                const rawHex = typeof healthBody?.status_hex === 'string' && healthBody.status_hex.trim()
                    ? healthBody.status_hex.trim().toUpperCase()
                    : null;
                printerStatusHex = rawHex;
                printerName = typeof healthBody?.printer === 'string' && healthBody.printer.trim() ? healthBody.printer.trim() : null;
                comPort = typeof healthBody?.com_port === 'string' && healthBody.com_port.trim() ? healthBody.com_port.trim() : null;
                const isNearEnd = rawPrinterSt === 'PAPER_NEAR_END' || healthBody?.paper_near_end === true;

                if (
                    rawPrinterSt === 'PAPER_OUT' ||
                    rawPrinterSt === 'COVER_OPEN' ||
                    (rawPrinterSt && rawPrinterSt !== 'ONLINE' && rawPrinterSt !== 'PAPER_NEAR_END') ||
                    rawDaemonSt === 'DEGRADED' ||
                    rawDaemonSt === 'OFFLINE'
                ) {
                    nextPrinter = 'OFFLINE';
                    printerCode =
                        rawPrinterSt === 'PAPER_OUT'
                            ? 'PAPER_OUT'
                            : rawPrinterSt === 'COVER_OPEN'
                                ? 'COVER_OPEN'
                                : 'OFFLINE';
                    paperNearEnd = false;
                    nextPrinterReason =
                        (typeof healthBody?.message === 'string' && healthBody.message.trim()) ||
                        `프린터 상태 이상 (${rawPrinterSt || rawDaemonSt})`;
                    printerTransientFailure = false;
                } else if (isNearEnd) {
                    // Why: PAPER_NEAR_END는 잔여 용지가 남아 있어 영수증/확인표 출력이 가능하므로 ONLINE을 유지하고
                    // 비차단 사전 경고 코드(PAPER_NEAR_END)만 분리 전파한다.
                    nextPrinter = 'ONLINE';
                    printerCode = 'PAPER_NEAR_END';
                    paperNearEnd = true;
                    nextPrinterReason =
                        (typeof healthBody?.message === 'string' && healthBody.message.trim()) ||
                        '프린터 용지가 거의 소진되었습니다 — 예비 롤 교체를 준비해 주세요.';
                    printerTransientFailure = false;
                } else {
                    nextPrinter = 'ONLINE';
                    printerCode = 'ONLINE';
                    paperNearEnd = false;
                    printerTransientFailure = false;
                }
            } else if (isMock && !res) {
                nextPrinter = 'ONLINE';
                printerCode = 'ONLINE';
                paperNearEnd = false;
                printerTransientFailure = false;
            } else {
                nextPrinter = 'OFFLINE';
                printerCode = 'OFFLINE';
                paperNearEnd = false;
                nextPrinterReason = '브릿지 데몬(:18080) 응답 없음';
                printerTransientFailure = true;
            }
        } catch (err) {
            nextPrinter = 'OFFLINE';
            printerCode = 'OFFLINE';
            paperNearEnd = false;
            nextPrinterReason = String(err);
            printerTransientFailure = true;
        } finally {
            clearTimeout(timer);
            if (outerSignal) {
                outerSignal.removeEventListener('abort', onOuterAbort);
            }
        }
    }

    return {
        nextVcat,
        nextVcatReason,
        nextPrinter,
        nextPrinterReason,
        printerCode,
        printerStatusHex,
        paperNearEnd,
        printerName,
        comPort,
        vcatTransientFailure,
        printerTransientFailure,
    };
}

export async function probeKioskHardwareHealthOnce(): Promise<HardwareProbeResult> {
    const {
        nextVcat,
        nextVcatReason,
        nextPrinter,
        nextPrinterReason,
    } = await probeKioskHardwareHealthDetailed();
    return {
        nextVcat,
        nextVcatReason,
        nextPrinter,
        nextPrinterReason,
    };
}

export async function probeKioskPrinterDiagnosticsOnce(signal?: AbortSignal): Promise<DetailedHardwareProbeResult> {
    return probeKioskHardwareHealthDetailed(signal);
}

export function useKioskHardwareHeartbeat() {
    // Why(W3-KSK-hooks): useKioskHardwareHealthStore() 구독은 30초마다 setLastCheckedAt 갱신으로
    // KioskApp 루트 전체 리렌더를 유발하므로, 초기 스냅샷만 1회 읽고 모듈 단위 setter를 직접 호출한다.
    const initialHealth = getKioskHardwareHealth();

    const lastVcatRef = useRef(initialHealth.vcatStatus);
    const lastVcatReasonRef = useRef<string | null>(initialHealth.vcatErrorMessage);
    const lastPrinterRef = useRef(initialHealth.printerStatus);
    const lastPrinterCodeRef = useRef<KioskPrinterCode>(initialHealth.printerCode);
    const lastPrinterReasonRef = useRef<string | null>(initialHealth.printerErrorMessage);
    const lastPrinterStatusHexRef = useRef<string | null>(initialHealth.printerStatusHex);
    const vcatTransientFailCountRef = useRef(0);
    const printerTransientFailCountRef = useRef(0);
    const inFlightPromiseRef = useRef<Promise<void> | null>(null);
    const pendingRecheckRef = useRef(false);
    const isMountedRef = useRef(true);
    const activeAbortControllerRef = useRef<AbortController | null>(null);
    const hasSentBootPrinterSyncRef = useRef(false);
    const hasSentBootVcatSyncRef = useRef(false);
    const hasCompletedInitialProbeRef = useRef(false);
    const pendingWsSyncRef = useRef(false);

    const flushWsConnectedSync = useCallback((emittedPrinter = false, emittedVcat = false) => {
        if (!isMountedRef.current) return;
        const curCode = lastPrinterCodeRef.current;
        const curHex = lastPrinterStatusHexRef.current;
        const curReason = lastPrinterReasonRef.current;
        const hwExtra = {
            hw_code: curCode,
            ...(curHex ? { status_hex: curHex } : {}),
        };
        if (!emittedPrinter) {
            if (curCode === 'PAPER_NEAR_END') {
                hasSentBootPrinterSyncRef.current = true;
                api.writeKioskLog(
                    'HW_HEARTBEAT_PRINTER_NEAR_END',
                    curReason || '프린터 용지가 거의 소진되었습니다 — 예비 롤 교체를 준비해 주세요.',
                    undefined,
                    hwExtra
                ).catch((logErr) => {
                    console.warn('[KioskHeartbeat] ws-reconnect near-end replay failed:', logErr);
                });
            } else if (curCode === 'PAPER_OUT' || curCode === 'COVER_OPEN' || curCode === 'OFFLINE') {
                hasSentBootPrinterSyncRef.current = true;
                api.writeKioskLog(
                    'HW_HEARTBEAT_PRINTER',
                    `프린터 브릿지 상태 유지 재보고: ${curCode}${curReason ? ` (${curReason})` : ''}`,
                    undefined,
                    hwExtra
                ).catch((logErr) => {
                    console.warn('[KioskHeartbeat] ws-reconnect printer replay failed:', logErr);
                });
            } else if (curCode === 'ONLINE' && !hasSentBootPrinterSyncRef.current && printerTransientFailCountRef.current === 0) {
                // Why([Round 3 HIGH #5] + SSD 보호): 최초 프로브 완료 후 정상 ONLINE 확인 시에만
                // localStorage writeKioskLog 없이 서버로 boot_sync: true 1회 송신해 재부팅 전 고착 경보를 정리한다.
                hasSentBootPrinterSyncRef.current = true;
                api.reportKioskErrorToServer({
                    action: 'HW_HEARTBEAT_PRINTER_RECOVERED',
                    detail: '프린터 브릿지 부팅 초기 정상 확인: ONLINE',
                    errorType: 'KIOSK_HW_RECOVERED',
                    extraContext: { ...hwExtra, hw_code: 'ONLINE', boot_sync: true },
                });
            }
        }
        if (!emittedVcat) {
            if (lastVcatRef.current === 'OFFLINE') {
                hasSentBootVcatSyncRef.current = true;
                api.writeKioskLog(
                    'HW_HEARTBEAT_VCAT',
                    `VCAT 단말기 상태 유지 재보고: OFFLINE${lastVcatReasonRef.current ? ` (${lastVcatReasonRef.current})` : ''}`
                ).catch((logErr) => {
                    console.warn('[KioskHeartbeat] ws-reconnect vcat replay failed:', logErr);
                });
            } else if (lastVcatRef.current === 'ONLINE' && !hasSentBootVcatSyncRef.current && vcatTransientFailCountRef.current === 0) {
                hasSentBootVcatSyncRef.current = true;
                api.reportKioskErrorToServer({
                    action: 'HW_HEARTBEAT_VCAT_RECOVERED',
                    detail: 'VCAT 단말기 부팅 초기 정상 확인: ONLINE',
                    errorType: 'KIOSK_HW_RECOVERED',
                    extraContext: { hw_code: 'ONLINE', boot_sync: true },
                });
            }
        }
    }, []);

    const checkHealth = useCallback((): Promise<void> => {
        if (inFlightPromiseRef.current) {
            pendingRecheckRef.current = true;
            return inFlightPromiseRef.current;
        }

        const runProbeLoop = async () => {
            try {
                do {
                    pendingRecheckRef.current = false;
                    if (!isMountedRef.current) break;

                    setLastCheckedAt(Date.now());
                    const probeController = new AbortController();
                    activeAbortControllerRef.current = probeController;
                    const {
                        nextVcat,
                        nextVcatReason,
                        nextPrinter,
                        nextPrinterReason,
                        printerCode,
                        printerStatusHex,
                        paperNearEnd,
                        vcatTransientFailure,
                        printerTransientFailure,
                    } = await probeKioskHardwareHealthDetailed(probeController.signal);
                    if (activeAbortControllerRef.current === probeController) {
                        activeAbortControllerRef.current = null;
                    }
                    if (!isMountedRef.current) break;
                    if (probeController.signal.aborted) {
                        if (pendingRecheckRef.current) continue;
                        break;
                    }

                    let effectiveVcat: 'ONLINE' | 'OFFLINE' = nextVcat;
                    let effectiveVcatReason: string | null = nextVcatReason;
                    if (nextVcat === 'ONLINE') {
                        vcatTransientFailCountRef.current = 0;
                    } else if (vcatTransientFailure) {
                        vcatTransientFailCountRef.current += 1;
                        if (
                            lastVcatRef.current === 'ONLINE' &&
                            vcatTransientFailCountRef.current < TRANSIENT_OFFLINE_THRESHOLD
                        ) {
                            effectiveVcat = 'ONLINE';
                            effectiveVcatReason = null;
                        }
                    } else {
                        vcatTransientFailCountRef.current = TRANSIENT_OFFLINE_THRESHOLD;
                    }

                    let emittedVcatReport = false;
                    if (lastVcatRef.current !== effectiveVcat) {
                        hasSentBootVcatSyncRef.current = true;
                        emittedVcatReport = true;
                        api.writeKioskLog(
                            'HW_HEARTBEAT_VCAT',
                            `VCAT 단말기 상태 전환: ${lastVcatRef.current} -> ${effectiveVcat}${effectiveVcatReason ? ` (${effectiveVcatReason})` : ''}`
                        ).catch((logErr) => {
                            console.warn('[KioskHeartbeat] vcat transition log failed:', logErr);
                        });
                        lastVcatRef.current = effectiveVcat;
                    }
                    lastVcatReasonRef.current = effectiveVcatReason;
                    setVcatStatus(effectiveVcat, effectiveVcatReason);

                    let effectivePrinter: 'ONLINE' | 'OFFLINE' = nextPrinter;
                    let effectivePrinterReason: string | null = nextPrinterReason;
                    let effectivePrinterCode: KioskPrinterCode = printerCode;
                    let effectivePaperNearEnd = paperNearEnd;
                    let effectivePrinterStatusHex: string | null = printerStatusHex;
                    if (nextPrinter === 'ONLINE') {
                        printerTransientFailCountRef.current = 0;
                    } else if (printerTransientFailure) {
                        printerTransientFailCountRef.current += 1;
                        if (
                            lastPrinterRef.current === 'ONLINE' &&
                            printerTransientFailCountRef.current < TRANSIENT_OFFLINE_THRESHOLD
                        ) {
                            // [L-3] 1회성 일시 503/Abort 디바운스 중 기존 PAPER_NEAR_END 문구·HEX 손실 방지
                            effectivePrinter = 'ONLINE';
                            effectivePrinterCode = lastPrinterCodeRef.current === 'PAPER_NEAR_END' ? 'PAPER_NEAR_END' : 'ONLINE';
                            effectivePaperNearEnd = effectivePrinterCode === 'PAPER_NEAR_END';
                            effectivePrinterReason = effectivePaperNearEnd ? lastPrinterReasonRef.current : null;
                            effectivePrinterStatusHex = lastPrinterStatusHexRef.current;
                        }
                    } else {
                        printerTransientFailCountRef.current = TRANSIENT_OFFLINE_THRESHOLD;
                    }

                    lastPrinterReasonRef.current = effectivePrinterReason;
                    if (effectivePrinterStatusHex !== null || !printerTransientFailure) {
                        lastPrinterStatusHexRef.current = effectivePrinterStatusHex;
                    }

                    const hwExtra = {
                        hw_code: effectivePrinterCode,
                        ...(effectivePrinterStatusHex ? { status_hex: effectivePrinterStatusHex } : {}),
                    };

                    let emittedPrinterReport = false;
                    if (lastPrinterRef.current !== effectivePrinter) {
                        hasSentBootPrinterSyncRef.current = true;
                        emittedPrinterReport = true;
                        const prevPrinter = lastPrinterRef.current;
                        lastPrinterRef.current = effectivePrinter;
                        lastPrinterCodeRef.current = effectivePrinterCode;
                        if (effectivePrinter === 'ONLINE' && effectivePrinterCode === 'PAPER_NEAR_END') {
                            // [M-3] PAPER_OUT/OFFLINE -> PAPER_NEAR_END 전이 시 RECOVERED+WARNING 이중 병렬 발송 경합 차단:
                            // 단건 WARNING만 전송해 POS upsertKioskHwAlert가 동일 alertKey를 원자 교체하도록 보장
                            api.writeKioskLog(
                                'HW_HEARTBEAT_PRINTER_NEAR_END',
                                effectivePrinterReason || '프린터 용지가 거의 소진되었습니다 — 예비 롤 교체를 준비해 주세요.',
                                undefined,
                                hwExtra
                            ).catch((logErr) => {
                                console.warn('[KioskHeartbeat] paper near-end log failed:', logErr);
                            });
                        } else {
                            api.writeKioskLog(
                                'HW_HEARTBEAT_PRINTER',
                                `프린터 브릿지 상태 전환: ${prevPrinter} -> ${effectivePrinter}${effectivePrinterReason ? ` (${effectivePrinterReason})` : ''}`,
                                undefined,
                                hwExtra
                            ).catch((logErr) => {
                                console.warn('[KioskHeartbeat] printer transition log failed:', logErr);
                            });
                        }
                    } else if (lastPrinterCodeRef.current !== effectivePrinterCode) {
                        hasSentBootPrinterSyncRef.current = true;
                        emittedPrinterReport = true;
                        const prevCode = lastPrinterCodeRef.current;
                        lastPrinterCodeRef.current = effectivePrinterCode;
                        if (effectivePrinterCode === 'PAPER_NEAR_END') {
                            api.writeKioskLog(
                                'HW_HEARTBEAT_PRINTER_NEAR_END',
                                effectivePrinterReason || '프린터 용지가 거의 소진되었습니다 — 예비 롤 교체를 준비해 주세요.',
                                undefined,
                                hwExtra
                            ).catch((logErr) => {
                                console.warn('[KioskHeartbeat] paper near-end log failed:', logErr);
                            });
                        } else if (prevCode === 'PAPER_NEAR_END' && effectivePrinterCode === 'ONLINE') {
                            api.writeKioskLog(
                                'HW_HEARTBEAT_PRINTER_RECOVERED',
                                '프린터 브릿지 상태 전환: PAPER_NEAR_END -> ONLINE',
                                undefined,
                                hwExtra
                            ).catch((logErr) => {
                                console.warn('[KioskHeartbeat] paper recovery log failed:', logErr);
                            });
                        } else if (effectivePrinter === 'OFFLINE') {
                            api.writeKioskLog(
                                'HW_HEARTBEAT_PRINTER',
                                `프린터 브릿지 상태 전환: ONLINE -> OFFLINE${effectivePrinterReason ? ` (${effectivePrinterReason})` : ''}`,
                                undefined,
                                hwExtra
                            ).catch((logErr) => {
                                console.warn('[KioskHeartbeat] printer offline code log failed:', logErr);
                            });
                        }
                    }
                    setPrinterStatus(effectivePrinter, effectivePrinterReason, {
                        code: effectivePrinterCode,
                        statusHex: effectivePrinterStatusHex,
                        paperNearEnd: effectivePaperNearEnd,
                    });
                    hasCompletedInitialProbeRef.current = true;
                    if (pendingWsSyncRef.current) {
                        pendingWsSyncRef.current = false;
                        flushWsConnectedSync(emittedPrinterReport, emittedVcatReport);
                    }
                } while (pendingRecheckRef.current && isMountedRef.current);
            } finally {
                inFlightPromiseRef.current = null;
                pendingRecheckRef.current = false;
            }
        };

        inFlightPromiseRef.current = runProbeLoop();
        return inFlightPromiseRef.current;
    }, [flushWsConnectedSync]);

    useEffect(() => {
        isMountedRef.current = true;
        let cancelled = false;
        let nearEndTimerId: ReturnType<typeof setTimeout> | null = null;
        const scheduleNearEndBoost = () => {
            if (cancelled || !isMountedRef.current) return;
            if (nearEndTimerId) {
                clearTimeout(nearEndTimerId);
                nearEndTimerId = null;
            }
            if (lastPrinterCodeRef.current === 'PAPER_NEAR_END') {
                nearEndTimerId = setTimeout(() => {
                    if (cancelled || !isMountedRef.current) return;
                    void checkHealth().finally(() => {
                        scheduleNearEndBoost();
                    });
                }, NEAR_END_HEARTBEAT_INTERVAL_MS);
            }
        };

        void checkHealth().finally(() => {
            scheduleNearEndBoost();
        });
        const intervalId = setInterval(() => {
            void checkHealth().finally(() => {
                if (lastPrinterCodeRef.current === 'PAPER_NEAR_END' && !nearEndTimerId) {
                    scheduleNearEndBoost();
                }
            });
        }, HEARTBEAT_INTERVAL_MS);
        const handleFocus = () => {
            void checkHealth();
        };
        const handleSettingsChanged = () => {
            void checkHealth();
        };
        const handleWsConnected = () => {
            if (!isMountedRef.current) return;
            // Why(Round 3 HIGH): LAN /ws/kiosk 연결(5~20ms)이 최초 checkHealth() 프로브보다 먼저 끝나면
            // 미프로브 기본값 'ONLINE'으로 허위 RECOVERED(boot_sync: true)를 송신해 스누즈/복구 배너 오작동을 유발한다.
            if (!hasCompletedInitialProbeRef.current) {
                pendingWsSyncRef.current = true;
                return;
            }
            flushWsConnectedSync(false, false);
        };
        window.addEventListener('focus', handleFocus);
        window.addEventListener('kiosk-settings-changed', handleSettingsChanged);
        window.addEventListener('kiosk-ws-connected', handleWsConnected);

        return () => {
            cancelled = true;
            isMountedRef.current = false;
            pendingRecheckRef.current = false;
            activeAbortControllerRef.current?.abort();
            activeAbortControllerRef.current = null;
            clearInterval(intervalId);
            if (nearEndTimerId) {
                clearTimeout(nearEndTimerId);
                nearEndTimerId = null;
            }
            window.removeEventListener('focus', handleFocus);
            window.removeEventListener('kiosk-settings-changed', handleSettingsChanged);
            window.removeEventListener('kiosk-ws-connected', handleWsConnected);
        };
    }, [checkHealth, flushWsConnectedSync]);

    return { checkHealth };
}
