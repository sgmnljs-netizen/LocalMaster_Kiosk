import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Settings, X, Monitor, Wifi, Shield, Zap, Loader2, CheckCircle2, AlertTriangle, LayoutGrid, RotateCcw, Star, CarFront, ExternalLink, Trash2, Volume2, Printer, Palette, Check, ChevronUp, ChevronDown, BellRing } from 'lucide-react';
import {
  buildDispenserCompleteSpeechText,
  playDispenserVoiceGuide,
} from './dispenser/dispenserFlowUtils';
import {
  useKioskSettings,
  KioskSettings,
  KioskAuthModeKey,
  KioskTopDashboardMode,
  KioskIntroScreenMode,
  KioskReceiptPrintMode,
  normalizeReceiptPrintMode,
  KioskAllocationSlipPrintMode,
  normalizeAllocationSlipPrintMode,
  KioskDispenserSlipPrintMode,
  normalizeDispenserSlipPrintMode,
  KioskFaceSelfEnrollPlacement,
  normalizeFaceSelfEnrollPlacement,
  KioskUiTheme,
  normalizeKioskUiTheme,
  applyKioskUiThemeToDom,
  KioskStaffCallButtonOverride,
  normalizeStaffCallButtonOverride,
  KioskAuthMethodsConfig,
  KioskMenuVisibilityMap,
  DEFAULT_AUTH_METHODS,
  DEFAULT_PARKING_CONFIG,
  DEFAULT_PARKING_BUTTON_LABEL,
  isSafeParkingHttpUrl,
  sanitizeKioskParkingConfig,
  type KioskParkingConfig,
  canonicalizeKioskMenuId,
  isKioskMenuEnabled,
  sanitizeKioskSubMenuOrder,
  applyKioskSubMenuOrder,
  normalizeVanProviderType,
  resolveDefaultVanPort,
  resolveVanStatusEndpointPath,
  clearKioskAdminSession,
  normalizeApiOrigin,
  runStoreSwitchBootstrapAndPush,
  bootstrapLocalKioskSettings,
  saveKioskSettings,
} from '../stores/kioskSettings';
import { api, type KioskMenuConfig } from '../services/api';
import { kioskVanClient } from '../services/van/van_client';
import { normalizeVanProvider } from '../services/van/van_types';
import { VirtualKeyboard, type VirtualKeyboardMode } from './VirtualKeyboard';
import { ParkingPopupModal } from './ParkingPopupModal';
import { useKioskPrinterHealth } from '../stores/useKioskHardwareHealthStore';
import { probeKioskPrinterDiagnosticsOnce } from '../hooks/useKioskHardwareHeartbeat';

interface KioskSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  kioskMenuConfigs?: KioskMenuConfig[];
  checkinPolicy?: string;
  faceTerminalEnabled?: boolean;
  hasKioskFaceTerminal?: boolean;
  hasKioskWebcamAi?: boolean;
  operationMode?: 'STANDARD' | 'BALL_DISPENSER';
  dispenserLocationLabel?: string | null;
  selfServiceExtendEnabled?: boolean;
  shortgameWalkInCategoryName?: string | null;
  onPreviewUiTheme?: (theme: KioskUiTheme | null) => void;
}

interface TerminalDeviceItem {
  device_id: string;
  device_name: string;
  device_type: string;
  van_provider: string;
  terminal_id: string;
  vcat_port: number;
}

const STANDARD_KIOSK_MENUS = [
  { id: 'CHECKIN', label: '예약 타석 체크인', desc: '사전 예약 본인인증 및 체크인', emoji: '📌' },
  { id: 'ALLOCATE_DAILY', label: '타석 배정', desc: '회원권/일일권 타석 배정', emoji: '🎯' },
  { id: 'PAR3', label: '파3 코스 배정', desc: '야외 파3 라운딩 티오프 예약', emoji: '⛳' },
  { id: 'PURCHASE_PRODUCT', label: '회원권/상품 구매', desc: '기간권·횟수권·일일권 구매', emoji: '🛍️' },
  { id: 'LOCKER', label: '라카 대여/연장', desc: '개인 사물함 기간 연장 결제', emoji: '🔑' },
  { id: 'MOVE_BAY', label: '타석 이동', desc: '이용 중인 타석 위치 변경', emoji: '🔄' },
  { id: 'SIGNUP', label: '신규 회원가입', desc: '30초 즉석 회원가입 배너/버튼', emoji: '👤' },
];

const AUTH_METHOD_ITEMS: { key: KioskAuthModeKey; label: string; desc: string; emoji: string }[] = [
  { key: 'SMART_TAG', label: '앱 스마트 체크인', desc: '골포스 모바일 앱 스마트 체크인 무선 연동', emoji: '📱' },
  { key: 'PHONE_KEYPAD', label: '전화번호 입력 (키패드)', desc: '휴대폰 번호 8자리(010 자동 고정) 키패드 조회', emoji: '🔢' },
  { key: 'QR_SCAN', label: '출입 QR / 바코드 스캔', desc: '하드웨어 리더기로 모바일/알림톡 QR 인식', emoji: '📷' },
  { key: 'FACE', label: 'AI 안면 인식 (카메라)', desc: '전면 카메라 비접촉 안면 인증 및 등록', emoji: '🙂' },
];

const FALLBACK_KIOSK_OPTIONS: TerminalDeviceItem[] = [
  { device_id: 'DEV_KIOSK_01', device_name: '입구 무인 키오스크 1호기', terminal_id: '88010003', vcat_port: 8089, van_provider: 'SMARTRO', device_type: 'KIOSK' },
  { device_id: 'DEV_KIOSK_02', device_name: '2층 무인 키오스크 2호기', terminal_id: '88010004', vcat_port: 9099, van_provider: 'KCP', device_type: 'KIOSK' },
  { device_id: 'custom', device_name: '⚙️ 직접 입력 (커스텀 설정)', terminal_id: '', vcat_port: 9099, van_provider: 'KCP', device_type: 'KIOSK' },
];

export const KioskSettingsModal: React.FC<KioskSettingsModalProps> = ({
  isOpen,
  onClose,
  kioskMenuConfigs = [],
  checkinPolicy = 'CHECKIN_REQUIRED',
  faceTerminalEnabled = true,
  hasKioskFaceTerminal = false,
  hasKioskWebcamAi = false,
  operationMode = 'STANDARD',
  dispenserLocationLabel = null,
  selfServiceExtendEnabled = false,
  shortgameWalkInCategoryName = null,
  onPreviewUiTheme,
}) => {
  const { settings, updateSettings } = useKioskSettings();

  const [activeTab, setActiveTab] = useState<'device' | 'menus' | 'theme' | 'connection' | 'maintenance'>('device');
  const [terminalList, setTerminalList] = useState<TerminalDeviceItem[]>(FALLBACK_KIOSK_OPTIONS);
  const [formDeviceId, setFormDeviceId] = useState(settings.deviceId);
  const [formDeviceName, setFormDeviceName] = useState(settings.deviceName);
  const [formProviderType, setFormProviderType] = useState(normalizeVanProviderType(settings.providerType));
  const [formTerminalId, setFormTerminalId] = useState(settings.terminalId);
  const [formVcatPort, setFormVcatPort] = useState(settings.vcatPort);

  const [formApiUrl, setFormApiUrl] = useState(settings.apiUrl);
  const [formStoreCode, setFormStoreCode] = useState(settings.storeCode);
  const [formDeviceKey, setFormDeviceKey] = useState(settings.deviceKey);

  // 보안 정책: 기존 PIN 평문 노출 및 실수로 초기화되는 사고 방지를 위해 입력란은 빈 문자열로 시작 (변경 시에만 4자리 입력)
  const [formAdminPin, setFormAdminPin] = useState('');
  const [formIsMaintenance, setFormIsMaintenance] = useState(settings.isMaintenanceMode);

  const [formMenuOverrides, setFormMenuOverrides] = useState<KioskMenuVisibilityMap>(settings.menuOverrides || {});
  const [formAuthMethods, setFormAuthMethods] = useState<KioskAuthMethodsConfig>({
    ...DEFAULT_AUTH_METHODS,
    ...(settings.authMethods || {}),
  });
  const [formDefaultAuthMode, setFormDefaultAuthMode] = useState<KioskAuthModeKey>(
    settings.defaultAuthMode || 'SMART_TAG'
  );
  const [formMinGapMinutes, setFormMinGapMinutes] = useState<number>(
    settings.minGapMinutes ?? 60
  );
  const [formTopDashboardMode, setFormTopDashboardMode] = useState<KioskTopDashboardMode>(
    settings.topDashboardMode || 'AUTO'
  );
  const [formQrCouponOnlyMode, setFormQrCouponOnlyMode] = useState<boolean>(
    settings.qrCouponOnlyMode !== false
  );
  const [formFaceSelfEnrollEnabled, setFormFaceSelfEnrollEnabled] = useState<boolean>(
    settings.faceSelfEnrollEnabled === true
  );
  const [formFaceSelfEnrollPlacement, setFormFaceSelfEnrollPlacement] =
    useState<KioskFaceSelfEnrollPlacement>(
      normalizeFaceSelfEnrollPlacement(settings.faceSelfEnrollPlacement, 'MAIN_GRID')
    );
  const [formIntroScreenMode, setFormIntroScreenMode] = useState<KioskIntroScreenMode>(
    settings.introScreenMode === 'SKIP' ? 'SKIP' : 'BANNER'
  );
  const [formFaceApproachAutoWake, setFormFaceApproachAutoWake] = useState<boolean>(
    settings.faceApproachAutoWake !== false
  );
  const [formReceiptPrintMode, setFormReceiptPrintMode] = useState<KioskReceiptPrintMode>(
    normalizeReceiptPrintMode(settings.receiptPrintMode, 'ASK')
  );
  const [formAllocationSlipPrintMode, setFormAllocationSlipPrintMode] = useState<KioskAllocationSlipPrintMode>(
    normalizeAllocationSlipPrintMode(settings.allocationSlipPrintMode, 'AUTO')
  );
  const [formDispenserSlipPrintMode, setFormDispenserSlipPrintMode] = useState<KioskDispenserSlipPrintMode>(
    normalizeDispenserSlipPrintMode(settings.dispenserSlipPrintMode, 'ALL')
  );
  const [formDispenserVoiceGuideEnabled, setFormDispenserVoiceGuideEnabled] = useState<boolean>(
    settings.dispenserVoiceGuideEnabled !== false
  );
  const [formUiTheme, setFormUiTheme] = useState<KioskUiTheme>(() =>
    normalizeKioskUiTheme(settings.uiTheme, 'CLASSIC')
  );
  const [formSubMenuOrder, setFormSubMenuOrder] = useState<string[]>(() =>
    sanitizeKioskSubMenuOrder(settings.subMenuOrder)
  );
  const [formStaffCallButtonOverride, setFormStaffCallButtonOverride] = useState<KioskStaffCallButtonOverride>(() =>
    normalizeStaffCallButtonOverride(settings.staffCallButtonOverride, 'INHERIT')
  );
  const cancelTestVoiceRef = useRef<(() => void) | null>(null);
  const [formParkingConfig, setFormParkingConfig] = useState<KioskParkingConfig>(() =>
    sanitizeKioskParkingConfig(settings.parkingConfig, DEFAULT_PARKING_CONFIG)
  );
  const [isParkingTestOpen, setIsParkingTestOpen] = useState<boolean>(false);
  const [parkingSessionMsg, setParkingSessionMsg] = useState<string | null>(null);
  const [policyGuardMsg, setPolicyGuardMsg] = useState<string | null>(null);

  const [isPinging, setIsPinging] = useState(false);
  const [pingStatus, setPingStatus] = useState<string | null>(null);
  const hwHealth = useKioskPrinterHealth();
  const [isCheckingPrinter, setIsCheckingPrinter] = useState(false);
  const [isTestingPrint, setIsTestingPrint] = useState(false);
  const [printerCheckMsg, setPrinterCheckMsg] = useState<string | null>(null);
  const [printerCheckTone, setPrinterCheckTone] = useState<'ok' | 'warn' | 'err'>('ok');
  const [saveSuccess, setSaveSuccess] = useState(false);
  const isMountedRef = useRef<boolean>(true);
  const openSessionIdRef = useRef<number>(0);
  const printerActionInFlightRef = useRef<boolean>(false);
  const printerAbortControllerRef = useRef<AbortController | null>(null);
  const pingInFlightRef = useRef<boolean>(false);
  const pingAbortControllerRef = useRef<AbortController | null>(null);
  const bootstrapInFlightRef = useRef<boolean>(false);
  const appControlInFlightRef = useRef<boolean>(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cancelTestVoiceRef.current?.();
      cancelTestVoiceRef.current = null;
      printerAbortControllerRef.current?.abort();
      printerAbortControllerRef.current = null;
      printerActionInFlightRef.current = false;
      pingAbortControllerRef.current?.abort();
      pingAbortControllerRef.current = null;
      pingInFlightRef.current = false;
      bootstrapInFlightRef.current = false;
      appControlInFlightRef.current = false;
    };
  }, []);
  const [activeKeyboardField, setActiveKeyboardField] = useState<
    'terminalId' | 'vcatPort' | 'apiUrl' | 'storeCode' | 'deviceKey' | 'adminPin' | 'parkingUrl' | 'parkingLabel' | null
  >(null);
  const [isBootstrapping, setIsBootstrapping] = useState(false);
  const [bootstrapMsg, setBootstrapMsg] = useState<string | null>(null);
  const [confirmExitKiosk, setConfirmExitKiosk] = useState(false);
  const [isControllingApp, setIsControllingApp] = useState(false);
  const [appControlStatus, setAppControlStatus] = useState<string | null>(null);
  const wasOpenRef = useRef<boolean>(false);
  const saveCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // [M-4 + W2] 모달 닫기·재오픈 시 이전 세션의 비동기 프린터/VCAT/부트스트랩/음성테스트 응답이
    // 새 세션 UI 상태를 오염시키지 않도록 세션 세대 증가 + 인플라이트 요청·음성 취소 + 락 초기화
    openSessionIdRef.current += 1;
    cancelTestVoiceRef.current?.();
    cancelTestVoiceRef.current = null;
    printerAbortControllerRef.current?.abort();
    printerAbortControllerRef.current = null;
    printerActionInFlightRef.current = false;
    pingAbortControllerRef.current?.abort();
    pingAbortControllerRef.current = null;
    pingInFlightRef.current = false;
    bootstrapInFlightRef.current = false;
    appControlInFlightRef.current = false;
    setIsCheckingPrinter(false);
    setIsTestingPrint(false);
    setIsPinging(false);
    setIsBootstrapping(false);
    setIsControllingApp(false);

    if (saveCloseTimerRef.current) {
      clearTimeout(saveCloseTimerRef.current);
      saveCloseTimerRef.current = null;
    }
    return () => {
      if (saveCloseTimerRef.current) {
        clearTimeout(saveCloseTimerRef.current);
        saveCloseTimerRef.current = null;
      }
    };
  }, [isOpen]);

  const onPreviewUiThemeRef = useRef(onPreviewUiTheme);
  onPreviewUiThemeRef.current = onPreviewUiTheme;
  useEffect(() => {
    if (!isOpen) {
      onPreviewUiThemeRef.current?.(null);
    }
    return () => {
      onPreviewUiThemeRef.current?.(null);
    };
  }, [isOpen]);

  const configurableMenus = useMemo(() => {
    const builtinCanonicalSet = new Set(STANDARD_KIOSK_MENUS.map((m) => m.id));
    const customMenus = (kioskMenuConfigs || [])
      .filter((m) => Boolean(m?.menu_id && !builtinCanonicalSet.has(canonicalizeKioskMenuId(m.menu_id))))
      .map((m) => ({
        id: String(m.menu_id),
        label: m.menu_name || String(m.menu_id),
        desc: m.description || '파트너센터 커스텀 메뉴',
        emoji: '✨',
      }));
    return [...STANDARD_KIOSK_MENUS, ...customMenus];
  }, [kioskMenuConfigs]);

  const getPartnerMenuDefault = (menuId: string): boolean => {
    const canonical = canonicalizeKioskMenuId(menuId);
    if (canonical === 'CHECKIN' && checkinPolicy === 'DISABLED') {
      return false;
    }
    if (kioskMenuConfigs && kioskMenuConfigs.length > 0) {
      const matched = kioskMenuConfigs.find(
        (m) => canonicalizeKioskMenuId(m.menu_id) === canonical || m.menu_id === menuId
      );
      if (matched) {
        return matched.is_active !== false;
      }
    }
    return true;
  };

  const orderedActiveSubMenus = useMemo(() => {
    if (operationMode === 'BALL_DISPENSER') {
      return [] as Array<{ menu_id: string; label: string; emoji: string }>;
    }
    const items: Array<{ menu_id: string; label: string; emoji: string }> = [];
    for (const m of configurableMenus) {
      const canonical = canonicalizeKioskMenuId(m.id);
      if (
        canonical === 'CHECKIN' ||
        canonical === 'ALLOCATE_DAILY' ||
        canonical === 'SIGNUP' ||
        canonical === 'FACE_SELF_ENROLL' ||
        canonical === 'SELF_SERVICE_EXTEND'
      ) {
        continue;
      }
      if (!isKioskMenuEnabled(m.id, formMenuOverrides, getPartnerMenuDefault(m.id))) {
        continue;
      }
      const label =
        canonical === 'PAR3' && shortgameWalkInCategoryName
          ? `${shortgameWalkInCategoryName} 발권`
          : m.label;
      items.push({ menu_id: canonical, label, emoji: m.emoji });
    }
    if (formFaceSelfEnrollEnabled && formFaceSelfEnrollPlacement === 'MAIN_GRID') {
      const faceItem = { menu_id: 'FACE_SELF_ENROLL', label: '안면 등록', emoji: '🙂' };
      const purchaseIdx = items.findIndex((it) => it.menu_id === 'PURCHASE_PRODUCT');
      if (purchaseIdx >= 0) {
        items.splice(purchaseIdx, 0, faceItem);
      } else if (items[0]?.menu_id === 'PAR3') {
        items.splice(1, 0, faceItem);
      } else {
        items.unshift(faceItem);
      }
    }
    if (
      selfServiceExtendEnabled &&
      isKioskMenuEnabled('SELF_SERVICE_EXTEND', formMenuOverrides, true)
    ) {
      const selfItem = { menu_id: 'SELF_SERVICE_EXTEND', label: '서비스 시간 연장', emoji: '🎁' };
      const moveIdx = items.findIndex((it) => it.menu_id === 'MOVE_BAY');
      if (moveIdx >= 0) {
        items.splice(moveIdx + 1, 0, selfItem);
      } else {
        items.push(selfItem);
      }
    }
    return applyKioskSubMenuOrder(items, formSubMenuOrder);
  }, [
    configurableMenus,
    formMenuOverrides,
    formFaceSelfEnrollEnabled,
    formFaceSelfEnrollPlacement,
    selfServiceExtendEnabled,
    shortgameWalkInCategoryName,
    operationMode,
    formSubMenuOrder,
    kioskMenuConfigs,
    checkinPolicy,
  ]);

  // 모달이 닫힘 -> 열림(false -> true) 전환될 때만 폼을 초기화하여,
  // 10초 주기 백그라운드 설정 폴링이나 자동 불러오기 저장 시 입력 중인 값·가상키보드·안내문구가 초기화되지 않도록 보호
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setFormDeviceId(settings.deviceId);
      setFormDeviceName(settings.deviceName);
      setFormProviderType(normalizeVanProviderType(settings.providerType));
      setFormTerminalId(settings.terminalId);
      setFormVcatPort(settings.vcatPort);
      setFormApiUrl(settings.apiUrl);
      setFormStoreCode(settings.storeCode);
      setFormDeviceKey(settings.deviceKey);
      setFormAdminPin('');
      setFormIsMaintenance(settings.isMaintenanceMode);
      setFormMenuOverrides(settings.menuOverrides || {});
      setFormAuthMethods({
        ...DEFAULT_AUTH_METHODS,
        ...(settings.authMethods || {}),
      });
      setFormDefaultAuthMode(settings.defaultAuthMode || 'SMART_TAG');
      setFormMinGapMinutes(settings.minGapMinutes ?? 60);
      setFormTopDashboardMode(settings.topDashboardMode || 'AUTO');
      setFormQrCouponOnlyMode(settings.qrCouponOnlyMode !== false);
      setFormFaceSelfEnrollEnabled(settings.faceSelfEnrollEnabled === true);
      setFormFaceSelfEnrollPlacement(
        normalizeFaceSelfEnrollPlacement(settings.faceSelfEnrollPlacement, 'MAIN_GRID')
      );
      setFormIntroScreenMode(settings.introScreenMode === 'SKIP' ? 'SKIP' : 'BANNER');
      setFormFaceApproachAutoWake(settings.faceApproachAutoWake !== false);
      setFormReceiptPrintMode(normalizeReceiptPrintMode(settings.receiptPrintMode, 'ASK'));
      setFormAllocationSlipPrintMode(normalizeAllocationSlipPrintMode(settings.allocationSlipPrintMode, 'AUTO'));
      setFormDispenserSlipPrintMode(normalizeDispenserSlipPrintMode(settings.dispenserSlipPrintMode, 'ALL'));
      setFormDispenserVoiceGuideEnabled(settings.dispenserVoiceGuideEnabled !== false);
      setFormUiTheme(normalizeKioskUiTheme(settings.uiTheme, 'CLASSIC'));
      setFormSubMenuOrder(sanitizeKioskSubMenuOrder(settings.subMenuOrder));
      setFormStaffCallButtonOverride(
        normalizeStaffCallButtonOverride(settings.staffCallButtonOverride, 'INHERIT')
      );
      setFormParkingConfig(sanitizeKioskParkingConfig(settings.parkingConfig, DEFAULT_PARKING_CONFIG));
      setIsParkingTestOpen(false);
      setParkingSessionMsg(null);
      setPolicyGuardMsg(null);
      setPingStatus(null);
      setPrinterCheckMsg(null);
      setPrinterCheckTone('ok');
      setSaveSuccess(false);
      setActiveKeyboardField(null);
      setBootstrapMsg(null);
      setConfirmExitKiosk(false);
      setIsControllingApp(false);
      setAppControlStatus(null);

      // 백엔드 실시간 단말기 마스터 조회
      const terminalSessionId = openSessionIdRef.current;
      const fetchTerminals = async () => {
        try {
          const terminalClient: {
            getKioskTerminals?: () => Promise<TerminalDeviceItem[] | { data?: TerminalDeviceItem[] }>;
            get?: <T = TerminalDeviceItem[]>(endpoint: string) => Promise<{ data: T }>;
          } = api;
          const res = typeof terminalClient.getKioskTerminals === 'function'
            ? await terminalClient.getKioskTerminals().catch(() => null)
            : typeof terminalClient.get === 'function'
              ? await terminalClient.get<TerminalDeviceItem[]>('/v1/terminals').catch(() => null)
              : null;
          if (!isMountedRef.current || openSessionIdRef.current !== terminalSessionId) return;
          const list = Array.isArray(res) ? res : (res?.data && Array.isArray(res.data) ? res.data : null);
          if (list && list.length > 0) {
            const customOpt: TerminalDeviceItem = {
              device_id: 'custom',
              device_name: '⚙️ 직접 입력 (커스텀 설정)',
              terminal_id: '',
              vcat_port: 9099,
              van_provider: 'KCP_VAN',
              device_type: 'KIOSK',
            };
            setTerminalList([...list, customOpt]);
          }
        } catch {
          if (!isMountedRef.current || openSessionIdRef.current !== terminalSessionId) return;
          setTerminalList(FALLBACK_KIOSK_OPTIONS);
        }
      };
      fetchTerminals();
    } else if (!isOpen) {
      wasOpenRef.current = false;
    }
  }, [isOpen, settings]);

  // 도킹 화상키보드 열림 시 가로형 모니터 등 낮은 뷰포트에서도 활성 입력창이 가려지지 않도록 중앙 스크롤 보장
  useEffect(() => {
    if (!isOpen || !activeKeyboardField || typeof document === 'undefined') return;
    const timer = window.setTimeout(() => {
      const targetEl = document.querySelector(
        `[data-testid="settings-input-${activeKeyboardField}"]`
      ) as HTMLElement | null;
      if (targetEl && typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [isOpen, activeKeyboardField]);

  // 🛡️ 관리자 설정창 열림 상태에서 현장 담당자 이탈 방치 시 180초(3분) 무조작 자동 닫힘 가드
  useEffect(() => {
    if (!isOpen) return;
    const SETTINGS_IDLE_CLOSE_MS = 180000;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        clearKioskAdminSession();
        onClose();
      }, SETTINGS_IDLE_CLOSE_MS);
    };
    resetIdle();
    const events = ['click', 'touchstart', 'keydown', 'input', 'change', 'wheel'];
    events.forEach((ev) => window.addEventListener(ev, resetIdle));
    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      events.forEach((ev) => window.removeEventListener(ev, resetIdle));
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleToggleMenu = (menuId: string) => {
    setPolicyGuardMsg(null);
    const partnerDefault = getPartnerMenuDefault(menuId);
    const currentEnabled = isKioskMenuEnabled(menuId, formMenuOverrides, partnerDefault);
    const nextEnabled = !currentEnabled;

    if (!nextEnabled) {
      const enabledCount = configurableMenus.filter((m) =>
        isKioskMenuEnabled(m.id, formMenuOverrides, getPartnerMenuDefault(m.id))
      ).length;
      if (enabledCount <= 1) {
        setPolicyGuardMsg('최소 1개 이상의 메뉴는 활성화(ON)되어 있어야 합니다.');
        return;
      }
    }

    setFormMenuOverrides((prev) => ({
      ...prev,
      [menuId]: nextEnabled,
    }));
  };

  const handleResetMenuOverrides = () => {
    setPolicyGuardMsg(null);
    setFormMenuOverrides({});
  };

  const handleMoveSubMenuOrder = (menuId: string, delta: -1 | 1) => {
    setPolicyGuardMsg(null);
    const currentIds = orderedActiveSubMenus.map((m) => m.menu_id);
    const idx = currentIds.indexOf(menuId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= currentIds.length) return;
    const next = [...currentIds];
    const tmp = next[idx];
    next[idx] = next[targetIdx];
    next[targetIdx] = tmp;
    setFormSubMenuOrder(sanitizeKioskSubMenuOrder(next));
  };

  const handleResetSubMenuOrder = () => {
    setPolicyGuardMsg(null);
    setFormSubMenuOrder([]);
  };

  const handleToggleAuthMethod = (key: KioskAuthModeKey) => {
    setPolicyGuardMsg(null);
    const currentEnabled = formAuthMethods[key] !== false;
    const nextEnabled = !currentEnabled;

    if (!nextEnabled) {
      const activeKeys = (['SMART_TAG', 'PHONE_KEYPAD', 'QR_SCAN', 'FACE'] as KioskAuthModeKey[]).filter(
        (k) => (k === key ? false : formAuthMethods[k] !== false && (k !== 'FACE' || faceTerminalEnabled !== false))
      );
      if (activeKeys.length === 0) {
        setPolicyGuardMsg('최소 1개 이상의 회원인증 방식은 활성화(ON)되어 있어야 합니다.');
        return;
      }
      if (formDefaultAuthMode === key) {
        setFormDefaultAuthMode(activeKeys[0]);
      }
    }

    setFormAuthMethods((prev) => ({
      ...prev,
      [key]: nextEnabled,
    }));
  };

  const handleDeviceSelect = (devId: string) => {
    const matched = terminalList.find((d) => d.device_id === devId);
    if (matched) {
      setFormDeviceId(matched.device_id);
      setFormDeviceName(matched.device_name);
      if (matched.device_id !== 'custom') {
        const nextProv = normalizeVanProviderType(matched.van_provider);
        setFormTerminalId(matched.terminal_id);
        setFormVcatPort(String(matched.vcat_port || resolveDefaultVanPort(nextProv)));
        setFormProviderType(nextProv);
      }
    }
  };

  const handlePingVcat = async () => {
    if (pingInFlightRef.current || isPinging) return;
    pingInFlightRef.current = true;
    const sessionId = openSessionIdRef.current;
    const controller = new AbortController();
    pingAbortControllerRef.current = controller;
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 3000);
    setIsPinging(true);
    setPingStatus(null);
    const statusPath = resolveVanStatusEndpointPath(formProviderType);
    try {
      const res = await fetch(`http://127.0.0.1:${formVcatPort}${statusPath}`, {
        signal: controller.signal,
      });
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId || (controller.signal.aborted && !timedOut)) {
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      setPingStatus(`[${formDeviceName}] VAN 데몬(${formVcatPort}${statusPath}) 통신 정상 확인!`);
    } catch {
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId || (controller.signal.aborted && !timedOut)) {
        return;
      }
      setPingStatus(`VAN 데몬(${formVcatPort}${statusPath}) 응답 없음. 포트와 프로그램을 확인해주세요.`);
    } finally {
      clearTimeout(timeoutId);
      if (pingAbortControllerRef.current === controller) {
        pingAbortControllerRef.current = null;
      }
      if (openSessionIdRef.current === sessionId) {
        pingInFlightRef.current = false;
        if (isMountedRef.current) {
          setIsPinging(false);
        }
      }
    }
  };

  const handleCheckPrinterHealth = async () => {
    if (printerActionInFlightRef.current || isCheckingPrinter || isTestingPrint) return;
    printerActionInFlightRef.current = true;
    const sessionId = openSessionIdRef.current;
    const controller = new AbortController();
    printerAbortControllerRef.current = controller;
    setIsCheckingPrinter(true);
    setPrinterCheckMsg(null);
    try {
      const probe = await probeKioskPrinterDiagnosticsOnce(controller.signal);
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId || controller.signal.aborted) return;
      const code = probe.printerCode || (probe.nextPrinter === 'ONLINE' ? 'ONLINE' : 'OFFLINE');
      hwHealth.setPrinterStatus(probe.nextPrinter, probe.nextPrinterReason, {
        code,
        statusHex: probe.printerStatusHex ?? null,
        paperNearEnd: Boolean(probe.paperNearEnd),
      });
      const hexTag = probe.printerStatusHex ? ` (0x${probe.printerStatusHex})` : '';
      const hwLabel = probe.printerName || (probe.comPort ? `시리얼 프린터 ${probe.comPort}` : '영수증 프린터');
      if (code === 'PAPER_OUT') {
        setPrinterCheckTone('err');
        setPrinterCheckMsg(`${hwLabel} — 용지 소진 감지${hexTag}. 감열지를 교체해 주세요.`);
      } else if (code === 'COVER_OPEN') {
        setPrinterCheckTone('err');
        setPrinterCheckMsg(`${hwLabel} — 커버 열림 또는 용지 장착 오류${hexTag}.`);
      } else if (code === 'PAPER_NEAR_END') {
        setPrinterCheckTone('warn');
        setPrinterCheckMsg(`${hwLabel} — 용지 부족 임박${hexTag}. 예비 롤 교체를 준비해 주세요.`);
      } else if (probe.nextPrinter === 'ONLINE') {
        setPrinterCheckTone('ok');
        setPrinterCheckMsg(`${hwLabel} — 용지·연결 정상 확인${hexTag}`);
      } else {
        setPrinterCheckTone('err');
        setPrinterCheckMsg(probe.nextPrinterReason || '프린터 브릿지(:18080) 응답 없음');
      }
    } catch {
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId || controller.signal.aborted) return;
      setPrinterCheckTone('err');
      setPrinterCheckMsg('프린터 상태 점검 중 오류가 발생했습니다.');
    } finally {
      if (printerAbortControllerRef.current === controller) {
        printerAbortControllerRef.current = null;
      }
      if (openSessionIdRef.current === sessionId) {
        printerActionInFlightRef.current = false;
        if (isMountedRef.current) {
          setIsCheckingPrinter(false);
        }
      }
    }
  };

  const handleTestPrint = async () => {
    if (printerActionInFlightRef.current || isTestingPrint || isCheckingPrinter) return;
    printerActionInFlightRef.current = true;
    const sessionId = openSessionIdRef.current;
    const controller = new AbortController();
    printerAbortControllerRef.current = controller;
    // [R2-M1] 모달 닫기 취소(silent)와 8초 브릿지 응답 타임아웃(에러 표출)을 명시 분리
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8000);
    setIsTestingPrint(true);
    setPrinterCheckMsg(null);
    try {
      const bridgeBase = api.getLocalBleBridgeUrl();
      const res = await fetch(`${bridgeBase}/api/v1/printer/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          header: formDeviceName || settings.deviceName || 'GOLFOS KIOSK',
          footer: '프린터 · 용지 · 커터 정상 확인',
        }),
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => null)) as { success?: boolean; message?: string; res_cd?: string } | null;
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId || (controller.signal.aborted && !timedOut)) return;
      if (res.ok && json?.success !== false) {
        setPrinterCheckTone('ok');
        setPrinterCheckMsg(json?.message || '테스트 영수증 출력 완료!');
      } else {
        setPrinterCheckTone('err');
        setPrinterCheckMsg(json?.message || `테스트 출력 실패 (HTTP ${res.status})`);
      }
    } catch {
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId || (controller.signal.aborted && !timedOut)) return;
      setPrinterCheckTone('err');
      setPrinterCheckMsg(
        timedOut
          ? '프린터 브릿지(:18080) 응답 시간이 초과되었습니다(8초). 프린터 전원·케이블을 확인해 주세요.'
          : '프린터 브릿지(:18080) 미연결로 테스트 출력에 실패했습니다.'
      );
    } finally {
      clearTimeout(timeoutId);
      if (printerAbortControllerRef.current === controller) {
        printerAbortControllerRef.current = null;
      }
      if (openSessionIdRef.current === sessionId) {
        printerActionInFlightRef.current = false;
        if (isMountedRef.current) {
          setIsTestingPrint(false);
        }
      }
    }
  };

  const handleSave = () => {
    const trimmedNewPin = formAdminPin.trim();
    if (trimmedNewPin.length > 0 && !/^\d{4}$/.test(trimmedNewPin)) {
      setActiveTab('maintenance');
      setPolicyGuardMsg('관리자 PIN 번호를 변경하려면 숫자 4자리를 모두 입력해 주세요. (유지 시 비워두기)');
      return;
    }

    const cleanStoreCd = formStoreCode.trim();
    const cleanDeviceId = formDeviceId.trim();
    const rawTerminalId = formTerminalId.trim();
    const cleanTerminalId = rawTerminalId === 'custom' ? '88010003' : (rawTerminalId || '88010003');
    const cleanVcatPort = formVcatPort.trim();
    const normalizedProvider = normalizeVanProviderType(formProviderType);

    if (formParkingConfig.enabled && !isSafeParkingHttpUrl(formParkingConfig.url)) {
      setActiveTab('menus');
      setPolicyGuardMsg('주차 등록 기능을 활성화하려면 http:// 또는 https://로 시작하는 주차할인 웹 URL을 입력해 주세요.');
      return;
    }

    const storeCodeChanged = Boolean(cleanStoreCd) && cleanStoreCd !== settings.storeCode;
    const deviceKeyUnchanged = formDeviceKey.trim() === (settings.deviceKey || '').trim();
    // 매장코드를 변경하면서 구 매장 기기키를 그대로 둔 경우 타 매장 401 차단을 막기 위해 즉시 비우고 재동기화
    const effectiveDeviceKey = storeCodeChanged && deviceKeyUnchanged ? '' : formDeviceKey.trim();
    const normalizedApiOrigin = normalizeApiOrigin(formApiUrl);

    const updated: Partial<KioskSettings> = {
      deviceId: cleanDeviceId,
      deviceName: formDeviceName,
      providerType: normalizedProvider,
      terminalId: cleanTerminalId,
      vcatPort: cleanVcatPort,
      apiUrl: normalizedApiOrigin,
      storeCode: cleanStoreCd,
      deviceKey: effectiveDeviceKey,
      isMaintenanceMode: formIsMaintenance,
      menuOverrides: formMenuOverrides,
      authMethods: formAuthMethods,
      defaultAuthMode: formDefaultAuthMode,
      minGapMinutes: formMinGapMinutes,
      topDashboardMode: formTopDashboardMode,
      qrCouponOnlyMode: formQrCouponOnlyMode,
      faceSelfEnrollEnabled: formFaceSelfEnrollEnabled,
      faceSelfEnrollPlacement: formFaceSelfEnrollPlacement,
      introScreenMode: formIntroScreenMode,
      faceApproachAutoWake: formFaceApproachAutoWake,
      receiptPrintMode: formReceiptPrintMode,
      allocationSlipPrintMode: formAllocationSlipPrintMode,
      dispenserSlipPrintMode: formDispenserSlipPrintMode,
      dispenserVoiceGuideEnabled: formDispenserVoiceGuideEnabled,
      uiTheme: formUiTheme,
      subMenuOrder: sanitizeKioskSubMenuOrder(formSubMenuOrder),
      staffCallButtonOverride: formStaffCallButtonOverride,
      parkingConfig: sanitizeKioskParkingConfig(formParkingConfig, DEFAULT_PARKING_CONFIG),
    };

    if (typeof window !== 'undefined' && window.location && window.history?.replaceState) {
      try {
        const nextUrl = new URL(window.location.href);
        if (nextUrl.searchParams.has('theme')) {
          nextUrl.searchParams.delete('theme');
          window.history.replaceState(null, '', nextUrl.toString());
        }
      } catch {
        // ignore URL parse issues
      }
    }
    onPreviewUiTheme?.(null);

    try {
      // Why([H-05]): LM_STORE_CD는 saveKioskSettings 내부에서 이전 매장 캐시(11개 키) 파기 비교 후 일괄 갱신해야 한다.
      if (cleanDeviceId) localStorage.setItem('LM_KIOSK_DEVICE_ID', cleanDeviceId);
      if (cleanTerminalId) localStorage.setItem('LM_KIOSK_TERMINAL_ID', cleanTerminalId);
    } catch (e) {
      console.warn('[KioskSettingsModal] Failed to sync localStorage keys:', e);
    }

    kioskVanClient.setConfig({
      provider: normalizeVanProvider(normalizedProvider),
      providerType: normalizedProvider,
      vcatPort: Number(cleanVcatPort) || 9099,
      terminalId: cleanTerminalId,
    });

    const newPinValue = trimmedNewPin.length === 4 ? trimmedNewPin : undefined;
    if (storeCodeChanged && deviceKeyUnchanged) {
      // Why(A2-H03/H05/M04): activeDeviceSettingsPushCount 점유 + 토큰/오프라인 PIN 동기 캡처 + 로컬 PIN 다이제스트 갱신 후 순차 bootstrap→push
      void runStoreSwitchBootstrapAndPush({
        updated,
        apiUrlOverride: normalizedApiOrigin,
        storeCodeOverride: cleanStoreCd,
        newAdminPin: newPinValue,
        applyLocalSettings: () => {
          updateSettings(updated, { syncRemote: false, newAdminPin: newPinValue });
        },
      });
    } else {
      updateSettings(updated, {
        syncRemote: true,
        newAdminPin: newPinValue,
      });
    }
    setSaveSuccess(true);
    if (saveCloseTimerRef.current) {
      clearTimeout(saveCloseTimerRef.current);
    }
    saveCloseTimerRef.current = setTimeout(() => {
      saveCloseTimerRef.current = null;
      clearKioskAdminSession();
      onClose();
    }, 600);
  };

  // Why(A2-M05 + W2): 4개 재실행/종료 버튼을 동기 ref 뮤텍스·세션 가드 포함 단일 핸들러로 통합해 연타 중복 제어·언마운트 오염 차단
  const handleControlKioskApp = async (action: 'RESTART' | 'EXIT') => {
    if (appControlInFlightRef.current || isControllingApp) return;
    appControlInFlightRef.current = true;
    const sessionId = openSessionIdRef.current;
    setIsControllingApp(true);
    if (action === 'RESTART') {
      setConfirmExitKiosk(false);
    }
    setAppControlStatus(
      action === 'RESTART'
        ? '키오스크 프로그램을 재실행하는 중입니다...'
        : '키오스크 프로그램을 종료하고 바탕화면으로 이동합니다...'
    );
    try {
      const res = await api.controlKioskApp(action);
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId) return;
      if (res.success) {
        clearKioskAdminSession();
      } else if (action === 'EXIT') {
        setConfirmExitKiosk(false);
      }
      setAppControlStatus(res.message);
    } catch (err) {
      if (!isMountedRef.current || openSessionIdRef.current !== sessionId) return;
      if (action === 'EXIT') {
        setConfirmExitKiosk(false);
      }
      setAppControlStatus(
        err instanceof Error && err.message
          ? `제어 요청 실패: ${err.message}`
          : '키오스크 프로그램 제어 중 오류가 발생했습니다.'
      );
    } finally {
      if (openSessionIdRef.current === sessionId) {
        appControlInFlightRef.current = false;
        if (isMountedRef.current) {
          setIsControllingApp(false);
        }
      }
    }
  };

  return (
    <div
      data-testid="kiosk-settings-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        zIndex: 100005,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: '9vh',
        paddingLeft: '24px',
        paddingRight: '24px',
        paddingBottom: '24px',
        boxSizing: 'border-box',
      }}
    >
      <div
        data-testid="kiosk-settings-modal-card"
        style={{
          width: '680px',
          maxWidth: '94vw',
          maxHeight: '82vh',
          background: '#ffffff',
          borderRadius: '28px',
          border: '1px solid var(--kiosk-border, #DDD8CA)',
          boxShadow: '0 24px 60px rgba(15, 23, 42, 0.18), 0 4px 16px rgba(15, 23, 42, 0.06)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          color: 'var(--kiosk-ink, #0F241D)',
          fontFamily: 'Pretendard, -apple-system, BlinkMacSystemFont, system-ui, Roboto, sans-serif',
          boxSizing: 'border-box',
        }}
      >
        {/* Header (Fixed Top) */}
        <div
          data-testid="kiosk-settings-header"
          style={{
            flexShrink: 0,
            padding: '22px 28px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            borderBottom: '1px solid var(--kiosk-border, #DDD8CA)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                padding: '10px',
                background: 'var(--kiosk-sage-bg, #E3F2EA)',
                border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                borderRadius: '14px',
                color: 'var(--kiosk-primary, #143B2E)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Settings size={22} />
            </div>
            <div>
              <h2 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0, letterSpacing: '-0.5px' }}>
                무인 키오스크 시스템 설정
              </h2>
              <p style={{ fontSize: '13px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '3px 0 0 0', fontWeight: 500 }}>
                단말기(TID), 기기별 노출 메뉴 및 회원인증 방식을 설정합니다.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              clearKioskAdminSession();
              onClose();
            }}
            style={{
              background: '#ffffff',
              border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
              borderRadius: '50%',
              width: '38px',
              height: '38px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--kiosk-ink-body, #4D5A54)',
              cursor: 'pointer',
              boxShadow: '0 1px 2px rgba(15, 23, 42, 0.05)',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Tab Navigation (Fixed Top - Never shifts vertically on tab change) */}
        <div
          data-testid="kiosk-settings-tabbar"
          style={{
            flexShrink: 0,
            padding: '10px 20px',
            background: 'var(--kiosk-recessed, #EAE6DA)',
            borderBottom: '1px solid var(--kiosk-border, #DDD8CA)',
            display: 'grid',
            gridTemplateColumns: 'repeat(5, 1fr)',
            gap: '6px',
          }}
        >
          {([
            { key: 'device', label: '기기 & 단말기', icon: <Monitor size={15} /> },
            { key: 'menus', label: '메뉴 & 인증', icon: <LayoutGrid size={15} /> },
            { key: 'theme', label: '화면 테마', icon: <Palette size={15} /> },
            { key: 'connection', label: '서버 연결', icon: <Wifi size={15} /> },
            { key: 'maintenance', label: '운영 & PIN', icon: <Shield size={15} /> },
          ] as const).map((tab) => {
            const isTabActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                data-testid={`settings-tab-${tab.key}`}
                onClick={() => {
                  setActiveKeyboardField(null);
                  setActiveTab(tab.key);
                }}
                style={{
                  padding: '11px 6px',
                  fontSize: '13px',
                  fontWeight: 800,
                  whiteSpace: 'nowrap',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                  borderRadius: '12px',
                  border: isTabActive ? '1px solid var(--kiosk-border-strong, #CCC6B6)' : '1px solid transparent',
                  background: isTabActive ? '#ffffff' : 'transparent',
                  color: isTabActive ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-sub, #5A6862)',
                  boxShadow: isTabActive ? '0 2px 8px rgba(15, 23, 42, 0.06)' : 'none',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                {tab.icon}
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab Body (Scrollable / Expands Downwards Only) */}
        <div
          data-testid="kiosk-settings-body"
          style={{
            flex: 1,
            padding: '24px 28px',
            overflowY: 'auto',
            background: '#ffffff',
            boxSizing: 'border-box',
          }}
        >
          {/* Tab 1: Device */}
          {activeTab === 'device' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '18px',
                }}
              >
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                  현재 키오스크 기기 지정
                </label>
                <select
                  value={formDeviceId}
                  onChange={(e) => handleDeviceSelect(e.target.value)}
                  style={{
                    width: '100%',
                    background: '#ffffff',
                    border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontSize: '14px',
                    fontWeight: 700,
                    outline: 'none',
                    boxSizing: 'border-box',
                    cursor: 'pointer',
                  }}
                >
                  {terminalList.map((opt) => (
                    <option key={opt.device_id} value={opt.device_id} style={{ background: '#ffffff', color: 'var(--kiosk-ink, #0F241D)' }}>
                      {opt.device_name} {opt.terminal_id ? `(TID: ${opt.terminal_id} / ${opt.van_provider})` : ''}
                    </option>
                  ))}
                </select>
                <p style={{ fontSize: '12px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 600, margin: '8px 0 0 0' }}>
                  * 선택 시 파트너센터에 등록된 단말기 번호(TID)가 자동 바인딩됩니다.
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                <div
                  style={{
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    borderRadius: '16px',
                    padding: '16px',
                  }}
                >
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                    연동 단말기 번호 (TID)*
                  </label>
                  <input
                    type="text"
                    inputMode="none"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="settings-input-terminalId"
                    value={formTerminalId}
                    onFocus={() => setActiveKeyboardField('terminalId')}
                    onClick={() => setActiveKeyboardField('terminalId')}
                    onChange={(e) => setFormTerminalId(e.target.value)}
                    placeholder="예: 88010003"
                    style={{
                      width: '100%',
                      background: '#ffffff',
                      border: activeKeyboardField === 'terminalId' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      borderRadius: '12px',
                      padding: '12px 14px',
                      color: 'var(--kiosk-ink, #0F241D)',
                      fontFamily: 'monospace',
                      fontSize: '14px',
                      fontWeight: 700,
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>
                <div
                  style={{
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '1px solid var(--kiosk-border, #DDD8CA)',
                    borderRadius: '16px',
                    padding: '16px',
                  }}
                >
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                    VCAT 데몬 포트
                  </label>
                  <input
                    type="text"
                    inputMode="none"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="settings-input-vcatPort"
                    value={formVcatPort}
                    onFocus={() => setActiveKeyboardField('vcatPort')}
                    onClick={() => setActiveKeyboardField('vcatPort')}
                    onChange={(e) => setFormVcatPort(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="예: 9099"
                    style={{
                      width: '100%',
                      background: '#ffffff',
                      border: activeKeyboardField === 'vcatPort' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      borderRadius: '12px',
                      padding: '12px 14px',
                      color: 'var(--kiosk-ink, #0F241D)',
                      fontFamily: 'monospace',
                      fontSize: '14px',
                      fontWeight: 700,
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>
              </div>

              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                  결제 제공사 (VAN)
                </label>
                <select
                  value={formProviderType}
                  onChange={(e) => {
                    const nextProv = normalizeVanProviderType(e.target.value);
                    setFormProviderType(nextProv);
                    const curPort = formVcatPort.trim();
                    if (!curPort || curPort === '9099' || curPort === '8088' || curPort === '8089') {
                      setFormVcatPort(resolveDefaultVanPort(nextProv));
                    }
                  }}
                  style={{
                    width: '100%',
                    background: '#ffffff',
                    border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontSize: '14px',
                    fontWeight: 700,
                    outline: 'none',
                    boxSizing: 'border-box',
                    cursor: 'pointer',
                  }}
                >
                  <option value="KCP_VAN" style={{ background: '#ffffff', color: 'var(--kiosk-ink, #0F241D)' }}>💳 NHN KCP VAN (현장 단말기)</option>
                  <option value="SMARTRO_VAN" style={{ background: '#ffffff', color: 'var(--kiosk-ink, #0F241D)' }}>💳 스마트로 SMARTRO VAN (현장 단말기)</option>
                  <option value="NICE_VAN" style={{ background: '#ffffff', color: 'var(--kiosk-ink, #0F241D)' }}>💳 NICE 정보통신 VAN (현장 단말기)</option>
                </select>
              </div>

              <div style={{ paddingTop: '2px' }}>
                <button
                  type="button"
                  onClick={handlePingVcat}
                  disabled={isPinging}
                  style={{
                    width: '100%',
                    padding: '13px',
                    background: 'var(--kiosk-canvas, #F5F3EC)',
                    border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    borderRadius: '14px',
                    color: '#1e293b',
                    fontSize: '14px',
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    cursor: 'pointer',
                    boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
                  }}
                >
                  {isPinging ? <Loader2 size={16} className="animate-spin" color="var(--kiosk-primary, #143B2E)" /> : <Zap size={16} color="var(--kiosk-amber, #B4691E)" />}
                  단말기 통신 점검 (VCAT Ping)
                </button>
                {pingStatus && (
                  <p style={{ fontSize: '13px', color: 'var(--kiosk-primary, #143B2E)', fontWeight: 700, textAlign: 'center', margin: '8px 0 0 0' }}>
                    {pingStatus}
                  </p>
                )}
              </div>

              {/* 영수증 프린터 · 용지 센서 실시간 점검 및 테스트 인쇄 */}
              <div
                data-testid="kiosk-settings-printer-panel"
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                  borderRadius: '14px',
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                    <Printer size={15} color="#0284c7" />
                    <span>영수증 프린터 · 용지 센서 상태</span>
                  </div>
                  <span
                    data-testid="kiosk-settings-printer-badge"
                    style={{
                      fontSize: '12px',
                      fontWeight: 800,
                      padding: '3px 9px',
                      borderRadius: '999px',
                      background:
                        hwHealth.printerCode === 'PAPER_OUT' || hwHealth.printerCode === 'COVER_OPEN' || hwHealth.printerStatus === 'OFFLINE'
                          ? '#fee2e2'
                          : hwHealth.printerCode === 'PAPER_NEAR_END'
                            ? 'var(--kiosk-amber-bg, #FAF0E4)'
                            : '#dcfce7',
                      color:
                        hwHealth.printerCode === 'PAPER_OUT' || hwHealth.printerCode === 'COVER_OPEN' || hwHealth.printerStatus === 'OFFLINE'
                          ? '#b91c1c'
                          : hwHealth.printerCode === 'PAPER_NEAR_END'
                            ? 'var(--kiosk-amber-ink, #9A5412)'
                            : '#15803d',
                    }}
                  >
                    {hwHealth.printerCode === 'PAPER_OUT'
                      ? '용지 소진'
                      : hwHealth.printerCode === 'COVER_OPEN'
                        ? '커버 열림'
                        : hwHealth.printerCode === 'PAPER_NEAR_END'
                          ? '용지 부족 임박'
                          : hwHealth.printerStatus === 'OFFLINE'
                            ? '오프라인'
                            : '정상 연결'}
                    {hwHealth.printerStatusHex ? ` (0x${hwHealth.printerStatusHex})` : ''}
                  </span>
                </div>

                {hwHealth.printerErrorMessage && (
                  <p style={{ margin: 0, fontSize: '12px', color: hwHealth.printerCode === 'PAPER_NEAR_END' ? 'var(--kiosk-amber-ink, #9A5412)' : '#b91c1c', fontWeight: 700 }}>
                    {hwHealth.printerErrorMessage}
                  </p>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <button
                    type="button"
                    data-testid="kiosk-settings-printer-check-btn"
                    onClick={handleCheckPrinterHealth}
                    disabled={isCheckingPrinter}
                    style={{
                      padding: '11px 10px',
                      background: '#ffffff',
                      border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      borderRadius: '11px',
                      color: 'var(--kiosk-ink, #0F241D)',
                      fontSize: '13px',
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      cursor: 'pointer',
                    }}
                  >
                    {isCheckingPrinter ? <Loader2 size={14} className="animate-spin" color="#0284c7" /> : <Printer size={14} color="#0284c7" />}
                    용지·상태 점검
                  </button>
                  <button
                    type="button"
                    data-testid="kiosk-settings-printer-test-btn"
                    onClick={handleTestPrint}
                    disabled={isTestingPrint}
                    style={{
                      padding: '11px 10px',
                      background: 'var(--kiosk-ink, #0F241D)',
                      border: '1px solid var(--kiosk-ink, #0F241D)',
                      borderRadius: '11px',
                      color: '#ffffff',
                      fontSize: '13px',
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                      cursor: 'pointer',
                    }}
                  >
                    {isTestingPrint ? <Loader2 size={14} className="animate-spin" color="#38bdf8" /> : <Printer size={14} color="#38bdf8" />}
                    테스트 영수증 인쇄
                  </button>
                </div>

                {printerCheckMsg && (
                  <p
                    data-testid="kiosk-settings-printer-result"
                    style={{
                      margin: 0,
                      fontSize: '12px',
                      fontWeight: 700,
                      textAlign: 'center',
                      color:
                        printerCheckTone === 'err'
                          ? '#b91c1c'
                          : printerCheckTone === 'warn'
                            ? 'var(--kiosk-amber-ink, #9A5412)'
                            : 'var(--kiosk-primary, #143B2E)',
                    }}
                  >
                    {printerCheckMsg}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Tab 1.5: Menus & Auth Methods */}
          {activeTab === 'menus' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              {policyGuardMsg && (
                <div
                  style={{
                    padding: '11px 14px',
                    background: 'var(--kiosk-amber-soft, #FAF3E8)',
                    border: '1px solid var(--kiosk-accent-border, #DEC08F)',
                    borderRadius: '12px',
                    color: 'var(--kiosk-amber-ink, #9A5412)',
                    fontSize: '13px',
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <AlertTriangle size={16} color="var(--kiosk-amber, #B4691E)" />
                  <span>{policyGuardMsg}</span>
                </div>
              )}

              {/* Section 1: Kiosk Menu On/Off */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                  <div>
                    <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
                      메인 화면 메뉴 노출 제어 (기기별 개별 설정)
                    </h4>
                    <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '2px 0 0 0', fontWeight: 500 }}>
                      파트너센터 설정과 무관하게 현재 키오스크에서 특정 메뉴만 개별 ON/OFF 할 수 있습니다.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetMenuOverrides}
                    disabled={Object.keys(formMenuOverrides).length === 0}
                    style={{
                      padding: '7px 11px',
                      borderRadius: '10px',
                      fontSize: '12px',
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      background: Object.keys(formMenuOverrides).length > 0 ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-recessed, #EAE6DA)',
                      border: Object.keys(formMenuOverrides).length > 0 ? '1px solid var(--kiosk-sage-border, #8FC4AA)' : '1px solid var(--kiosk-border, #DDD8CA)',
                      color: Object.keys(formMenuOverrides).length > 0 ? 'var(--kiosk-primary, #143B2E)' : '#94a3b8',
                      cursor: Object.keys(formMenuOverrides).length > 0 ? 'pointer' : 'not-allowed',
                    }}
                  >
                    <RotateCcw size={12} />
                    파트너센터 기본값 복원
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  {configurableMenus.map((menu) => {
                    const partnerDefault = getPartnerMenuDefault(menu.id);
                    const isOverridden = Object.prototype.hasOwnProperty.call(formMenuOverrides, menu.id);
                    const isEnabled = isKioskMenuEnabled(menu.id, formMenuOverrides, partnerDefault);

                    return (
                      <div
                        key={menu.id}
                        onClick={() => handleToggleMenu(menu.id)}
                        style={{
                          padding: '10px 12px',
                          borderRadius: '12px',
                          background: isEnabled ? '#ffffff' : 'var(--kiosk-recessed, #EAE6DA)',
                          border: isEnabled ? '2px solid #10b981' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          boxShadow: isEnabled ? '0 2px 6px rgba(16, 185, 129, 0.08)' : 'none',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                          cursor: 'pointer',
                          opacity: isEnabled ? 1 : 0.72,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontSize: '14px' }}>{menu.emoji}</span>
                            <span style={{ fontSize: '13px', fontWeight: 800, color: isEnabled ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-ink-sub, #5A6862)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {menu.label}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' }}>
                            <span
                              style={{
                                fontSize: '10px',
                                fontWeight: 800,
                                padding: '2px 6px',
                                borderRadius: '6px',
                                background: isOverridden ? 'var(--kiosk-amber-bg, #FAF0E4)' : 'var(--kiosk-border, #DDD8CA)',
                                color: isOverridden ? 'var(--kiosk-amber-ink, #9A5412)' : 'var(--kiosk-ink-body, #4D5A54)',
                              }}
                            >
                              {isOverridden ? '기기 개별설정' : `파트너센터(${partnerDefault ? 'ON' : 'OFF'})`}
                            </span>
                          </div>
                        </div>

                        <div
                          style={{
                            padding: '4px 10px',
                            borderRadius: '999px',
                            fontSize: '11px',
                            fontWeight: 800,
                            background: isEnabled ? '#10b981' : 'var(--kiosk-border-strong, #CCC6B6)',
                            color: isEnabled ? '#ffffff' : 'var(--kiosk-ink-body, #4D5A54)',
                            flexShrink: 0,
                          }}
                        >
                          {isEnabled ? 'ON' : 'OFF'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Section 1.5: Sub Menu Display Order */}
              <div
                data-testid="settings-submenu-order-section"
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px', gap: '8px' }}>
                  <div>
                    <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
                      서브 메뉴 표시 순서
                    </h4>
                    <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '2px 0 0 0', fontWeight: 500 }}>
                      상단 Hero(체크인·타석배정) 아래 중단 메뉴 순서를 조절합니다. 홀수 개일 때 1번 메뉴는 가로 풀폭 카드로 강조됩니다.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="settings-submenu-order-reset-btn"
                    onClick={handleResetSubMenuOrder}
                    disabled={formSubMenuOrder.length === 0}
                    style={{
                      padding: '7px 11px',
                      borderRadius: '10px',
                      fontSize: '12px',
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      flexShrink: 0,
                      whiteSpace: 'nowrap',
                      background: formSubMenuOrder.length > 0 ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-recessed, #EAE6DA)',
                      border: formSubMenuOrder.length > 0 ? '1px solid var(--kiosk-sage-border, #8FC4AA)' : '1px solid var(--kiosk-border, #DDD8CA)',
                      color: formSubMenuOrder.length > 0 ? 'var(--kiosk-primary, #143B2E)' : '#94a3b8',
                      cursor: formSubMenuOrder.length > 0 ? 'pointer' : 'not-allowed',
                    }}
                  >
                    <RotateCcw size={12} />
                    기본 순서 복원
                  </button>
                </div>

                {operationMode === 'BALL_DISPENSER' ? (
                  <div
                    style={{
                      padding: '12px 14px',
                      borderRadius: '12px',
                      background: '#ffffff',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      fontSize: '12px',
                      color: 'var(--kiosk-ink-sub, #5A6862)',
                      fontWeight: 600,
                    }}
                  >
                    볼 배급기(BALL_DISPENSER) 모드에서는 서브 메뉴 순서 변경이 적용되지 않습니다.
                  </div>
                ) : orderedActiveSubMenus.length < 2 ? (
                  <div
                    style={{
                      padding: '12px 14px',
                      borderRadius: '12px',
                      background: '#ffffff',
                      border: '1px solid var(--kiosk-border, #DDD8CA)',
                      fontSize: '12px',
                      color: 'var(--kiosk-ink-sub, #5A6862)',
                      fontWeight: 600,
                    }}
                  >
                    순서를 변경할 활성 서브 메뉴가 2개 이상일 때 조절할 수 있습니다.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                    {orderedActiveSubMenus.map((item, idx) => {
                      const isFirst = idx === 0;
                      const isLast = idx === orderedActiveSubMenus.length - 1;
                      const isOddWideHighlight = isFirst && orderedActiveSubMenus.length % 2 === 1;
                      return (
                        <div
                          key={item.menu_id}
                          data-testid={`settings-submenu-order-row-${item.menu_id}`}
                          style={{
                            padding: '8px 12px',
                            borderRadius: '12px',
                            background: '#ffffff',
                            border: isOddWideHighlight
                              ? '2px solid var(--kiosk-primary, #143B2E)'
                              : '1px solid var(--kiosk-border, #DDD8CA)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '10px',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0, flex: 1 }}>
                            <span
                              style={{
                                width: '24px',
                                height: '24px',
                                borderRadius: '8px',
                                background: isOddWideHighlight
                                  ? 'var(--kiosk-primary, #143B2E)'
                                  : 'var(--kiosk-recessed, #EAE6DA)',
                                color: isOddWideHighlight ? '#ffffff' : 'var(--kiosk-ink, #0F241D)',
                                fontSize: '12px',
                                fontWeight: 900,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}
                            >
                              {idx + 1}
                            </span>
                            <span style={{ fontSize: '14px', flexShrink: 0 }}>{item.emoji}</span>
                            <span
                              style={{
                                fontSize: '13px',
                                fontWeight: 800,
                                color: 'var(--kiosk-ink, #0F241D)',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {item.label}
                            </span>
                            {isOddWideHighlight && (
                              <span
                                style={{
                                  fontSize: '11px',
                                  fontWeight: 800,
                                  padding: '2px 7px',
                                  borderRadius: '999px',
                                  background: 'var(--kiosk-sage-bg, #E3F2EA)',
                                  color: 'var(--kiosk-primary, #143B2E)',
                                  border: '1px solid var(--kiosk-sage-border, #8FC4AA)',
                                  whiteSpace: 'nowrap',
                                  flexShrink: 0,
                                }}
                              >
                                {orderedActiveSubMenus.length === 1 ? '단독 풀폭' : '★ 상단 풀폭'}
                              </span>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                            <button
                              type="button"
                              aria-label={`${item.label} 위로 이동`}
                              data-testid={`settings-submenu-move-up-${item.menu_id}`}
                              onClick={() => handleMoveSubMenuOrder(item.menu_id, -1)}
                              disabled={isFirst}
                              style={{
                                minWidth: '38px',
                                height: '34px',
                                borderRadius: '9px',
                                border: isFirst
                                  ? '1px solid var(--kiosk-border, #DDD8CA)'
                                  : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                                background: isFirst ? 'var(--kiosk-recessed, #EAE6DA)' : '#ffffff',
                                color: isFirst ? '#cbd5e1' : 'var(--kiosk-ink, #0F241D)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: isFirst ? 'not-allowed' : 'pointer',
                              }}
                            >
                              <ChevronUp size={18} strokeWidth={2.6} />
                            </button>
                            <button
                              type="button"
                              aria-label={`${item.label} 아래로 이동`}
                              data-testid={`settings-submenu-move-down-${item.menu_id}`}
                              onClick={() => handleMoveSubMenuOrder(item.menu_id, 1)}
                              disabled={isLast}
                              style={{
                                minWidth: '38px',
                                height: '34px',
                                borderRadius: '9px',
                                border: isLast
                                  ? '1px solid var(--kiosk-border, #DDD8CA)'
                                  : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                                background: isLast ? 'var(--kiosk-recessed, #EAE6DA)' : '#ffffff',
                                color: isLast ? '#cbd5e1' : 'var(--kiosk-ink, #0F241D)',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: isLast ? 'not-allowed' : 'pointer',
                              }}
                            >
                              <ChevronDown size={18} strokeWidth={2.6} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Section 2: Member Auth Methods On/Off & Default Tab */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <div style={{ marginBottom: '12px' }}>
                  <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
                    회원인증 수단 ON/OFF 및 기본 시작 탭
                  </h4>
                  <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '2px 0 0 0', fontWeight: 500 }}>
                    이 키오스크에 장착된 하드웨어(카메라, QR리더기, NFC)에 맞춰 인증 탭을 켜거나 끄고 첫 화면 기본 탭을 지정합니다.
                  </p>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  {AUTH_METHOD_ITEMS.map((item) => {
                    const isServerDisabledFace = item.key === 'FACE' && faceTerminalEnabled === false;
                    const isEnabled = formAuthMethods[item.key] !== false && !isServerDisabledFace;
                    const isDefault = formDefaultAuthMode === item.key && isEnabled;

                    return (
                      <div
                        key={item.key}
                        style={{
                          padding: '10px 12px',
                          borderRadius: '12px',
                          background: isEnabled ? '#ffffff' : 'var(--kiosk-recessed, #EAE6DA)',
                          border: isDefault
                            ? '2px solid var(--kiosk-primary, #143B2E)'
                            : isEnabled
                            ? '1px solid #93c5fd'
                            : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          boxShadow: isEnabled ? '0 2px 6px rgba(15, 23, 42, 0.04)' : 'none',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: '8px',
                          opacity: isEnabled ? 1 : 0.72,
                        }}
                      >
                        <div
                          onClick={() => !isServerDisabledFace && handleToggleAuthMethod(item.key)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            cursor: isServerDisabledFace ? 'not-allowed' : 'pointer',
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontSize: '14px' }}>{item.emoji}</span>
                              <span style={{ fontSize: '13px', fontWeight: 800, color: isEnabled ? 'var(--kiosk-ink, #0F241D)' : 'var(--kiosk-ink-sub, #5A6862)' }}>
                                {item.label}
                              </span>
                            </div>
                            <p style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '3px 0 0 0', fontWeight: 500 }}>
                              {isServerDisabledFace ? '매장 정책상 안면인식 비활성화됨' : item.desc}
                            </p>
                          </div>

                          <div
                            style={{
                              padding: '4px 10px',
                              borderRadius: '999px',
                              fontSize: '11px',
                              fontWeight: 800,
                              background: isEnabled ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-border-strong, #CCC6B6)',
                              color: isEnabled ? '#ffffff' : 'var(--kiosk-ink-body, #4D5A54)',
                              flexShrink: 0,
                            }}
                          >
                            {isEnabled ? 'ON' : 'OFF'}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: '6px', borderTop: '1px solid var(--kiosk-recessed, #EAE6DA)' }}>
                          <button
                            type="button"
                            disabled={!isEnabled}
                            onClick={() => isEnabled && setFormDefaultAuthMode(item.key)}
                            style={{
                              width: '100%',
                              padding: '5px 8px',
                              borderRadius: '8px',
                              fontSize: '11px',
                              fontWeight: 800,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: '4px',
                              background: isDefault ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-canvas, #F5F3EC)',
                              border: isDefault ? '1px solid #10b981' : '1px solid var(--kiosk-border, #DDD8CA)',
                              color: isDefault ? 'var(--kiosk-primary, #143B2E)' : isEnabled ? 'var(--kiosk-ink-body, #4D5A54)' : '#94a3b8',
                              cursor: isEnabled ? 'pointer' : 'not-allowed',
                            }}
                          >
                            <Star size={11} fill={isDefault ? 'var(--kiosk-primary, #143B2E)' : 'none'} color={isDefault ? 'var(--kiosk-primary, #143B2E)' : 'currentColor'} />
                            {isDefault ? '현재 기본 시작 탭' : '기본 시작 탭으로 지정'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* QR 인증 시 정기권 허용/차단 정책 스위치 */}
                <div
                  style={{
                    marginTop: '12px',
                    padding: '12px 14px',
                    borderRadius: '12px',
                    background: formQrCouponOnlyMode ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#fff7ed',
                    border: formQrCouponOnlyMode ? '2px solid #10b981' : '2px solid #fdba74',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                  }}
                >
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>🔒 QR 인증 시 일반 정기권 노출 차단 (쿠폰·횟수권 전용)</span>
                      <span
                        style={{
                          fontSize: '11px',
                          padding: '2px 7px',
                          borderRadius: '999px',
                          fontWeight: 800,
                          background: formQrCouponOnlyMode ? 'var(--kiosk-primary, #143B2E)' : '#ea580c',
                          color: '#ffffff',
                        }}
                      >
                        {formQrCouponOnlyMode ? '차단 중 (권장)' : '정기권 허용'}
                      </span>
                    </div>
                    <p style={{ fontSize: '11px', color: 'var(--kiosk-ink-body, #4D5A54)', margin: '3px 0 0 0', fontWeight: 500, lineHeight: 1.4 }}>
                      {formQrCouponOnlyMode
                        ? 'QR 사진 공유 시 본인 전용 기간제 정기권·포인트·등급할인은 자동 숨김 처리되고 쿠폰(횟수권/시간권)만 배정 가능합니다. (라카·상품구매는 QR 미노출)'
                        : '주의: QR 스캔 시 기간제 정기권도 함께 노출됩니다. QR 사진 양도 남용 우려가 없는 매장에서만 허용하세요.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="toggle-qr-coupon-only-mode"
                    onClick={() => setFormQrCouponOnlyMode((prev) => !prev)}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '10px',
                      fontSize: '12px',
                      fontWeight: 800,
                      border: formQrCouponOnlyMode ? '1px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background: formQrCouponOnlyMode ? 'var(--kiosk-primary, #143B2E)' : '#ffffff',
                      color: formQrCouponOnlyMode ? '#ffffff' : 'var(--kiosk-ink-mid, #2E3A35)',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {formQrCouponOnlyMode ? '쿠폰 전용 ON' : '정기권 허용됨'}
                  </button>
                </div>

                {/* 키오스크 메인 미등록 회원 1회 한정 셀프 안면등록 허용 스위치 (기본값 OFF) + 노출 위치 */}
                <div
                  style={{
                    marginTop: '10px',
                    padding: '12px 14px',
                    borderRadius: '12px',
                    background: formFaceSelfEnrollEnabled ? 'var(--kiosk-sage-bg, #E3F2EA)' : 'var(--kiosk-canvas, #F5F3EC)',
                    border: formFaceSelfEnrollEnabled ? '2px solid #10b981' : '2px solid var(--kiosk-border-strong, #CCC6B6)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    opacity: !faceTerminalEnabled || (!hasKioskFaceTerminal && !hasKioskWebcamAi) || formAuthMethods.FACE === false ? 0.72 : 1,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>🙂 안면 미등록 회원 셀프 안면등록 허용 (최초 1회)</span>
                        <span
                          style={{
                            fontSize: '11px',
                            padding: '2px 7px',
                            borderRadius: '999px',
                            fontWeight: 800,
                            background: formFaceSelfEnrollEnabled ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-sub, #5A6862)',
                            color: '#ffffff',
                          }}
                        >
                          {formFaceSelfEnrollEnabled ? '사용 중 (ON)' : '미사용 (기본 OFF)'}
                        </span>
                      </div>
                      <p style={{ fontSize: '11px', color: 'var(--kiosk-ink-body, #4D5A54)', margin: '3px 0 0 0', fontWeight: 500, lineHeight: 1.4 }}>
                        {formAuthMethods.FACE === false
                          ? '상단 [AI 안면 인식 (카메라)] 수단이 OFF 상태이므로 메인 화면에 버튼이 노출되지 않습니다.'
                          : !faceTerminalEnabled || (!hasKioskFaceTerminal && !hasKioskWebcamAi)
                            ? '매장에 키오스크 전용 활성 안면 단말기(role=KIOSK) 또는 로컬 AI 웹캠이 연동되어 있어야 메인 화면에 버튼이 노출됩니다.'
                            : formFaceSelfEnrollEnabled
                              ? '메인 화면에 [안면 등록] 버튼을 표시합니다. 미등록 회원은 휴대폰 번호 조회 후 최초 1회만 등록 가능하며, 기등록 회원 변경은 서버에서 원천 차단됩니다.'
                              : '기본값 OFF입니다. ON으로 전환하면 안면 미등록 기존 회원이 데스크 방문 없이 키오스크에서 최초 1회 셀프 등록할 수 있습니다.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid="toggle-face-self-enroll"
                      onClick={() => setFormFaceSelfEnrollEnabled((prev) => !prev)}
                      style={{
                        padding: '8px 14px',
                        borderRadius: '10px',
                        fontSize: '12px',
                        fontWeight: 800,
                        border: formFaceSelfEnrollEnabled ? '1px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                        background: formFaceSelfEnrollEnabled ? 'var(--kiosk-primary, #143B2E)' : '#ffffff',
                        color: formFaceSelfEnrollEnabled ? '#ffffff' : 'var(--kiosk-ink-mid, #2E3A35)',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {formFaceSelfEnrollEnabled ? '셀프 등록 ON' : '셀프 등록 OFF'}
                    </button>
                  </div>

                  {/* 노출 위치 선택: 최상단 공지 강조(오픈 초기 2주용) vs 중단 메뉴 카드(기본) vs 하단 배너(안정기) */}
                  <div
                    style={{
                      paddingTop: '10px',
                      borderTop: formFaceSelfEnrollEnabled ? '1px dashed rgba(5, 150, 105, 0.28)' : '1px dashed var(--kiosk-border-strong, #CCC6B6)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      opacity: formFaceSelfEnrollEnabled ? 1 : 0.65,
                    }}
                  >
                    <div style={{ fontSize: '12px', fontWeight: 800, color: 'var(--kiosk-ink-mid, #2E3A35)' }}>
                      메인 화면 [안면 등록] 버튼 노출 위치
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                      {([
                        {
                          mode: 'TOP_BANNER' as KioskFaceSelfEnrollPlacement,
                          title: '최상단 공지 강조',
                          desc:
                            operationMode === 'BALL_DISPENSER'
                              ? '오픈 초기 집중형 · 상단 이용안내 배너와 1:1 교체'
                              : '오픈 초기 2주 집중형 · 현황판 없음 전용',
                          testId: 'placement-face-self-enroll-top',
                        },
                        {
                          mode: 'MAIN_GRID' as KioskFaceSelfEnrollPlacement,
                          title: '중단 메뉴 카드 (기본)',
                          desc: '회원권 구매 좌측 대형 카드로 배치',
                          testId: 'placement-face-self-enroll-main',
                        },
                        {
                          mode: 'BOTTOM_ROW' as KioskFaceSelfEnrollPlacement,
                          title: '하단 배너 (안정기)',
                          desc: '신규 회원가입 옆 보조 배너로 축소',
                          testId: 'placement-face-self-enroll-bottom',
                        },
                      ]).map((opt) => {
                        const isSelected = formFaceSelfEnrollPlacement === opt.mode;
                        return (
                          <button
                            key={opt.mode}
                            type="button"
                            data-testid={opt.testId}
                            onClick={() => setFormFaceSelfEnrollPlacement(opt.mode)}
                            style={{
                              padding: '9px 10px',
                              borderRadius: '10px',
                              textAlign: 'left',
                              background: isSelected ? '#ffffff' : 'rgba(255, 255, 255, 0.55)',
                              border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                              boxShadow: isSelected ? '0 2px 8px rgba(5, 150, 105, 0.14)' : 'none',
                              cursor: 'pointer',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '2px',
                            }}
                          >
                            <span style={{ fontSize: '12px', fontWeight: 800, color: isSelected ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-mid, #2E3A35)' }}>
                              {opt.title}
                            </span>
                            <span style={{ fontSize: '11px', fontWeight: 500, color: 'var(--kiosk-ink-sub, #5A6862)', lineHeight: 1.35 }}>
                              {opt.desc}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {formFaceSelfEnrollPlacement === 'TOP_BANNER' && operationMode === 'BALL_DISPENSER' && (
                      <div
                        data-testid="face-self-enroll-top-dispenser-hint"
                        style={{
                          marginTop: '4px',
                          padding: '8px 10px',
                          borderRadius: '9px',
                          background: 'var(--kiosk-sage-bg, #E3F2EA)',
                          border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                        }}
                      >
                        <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--kiosk-primary, #143B2E)', lineHeight: 1.35 }}>
                          볼 배급기형 매장에서는 최상단 [연습장 이용 안내] 배너를 [안면 등록 공지 보드]로 즉시 교체하며 영업시간·1·2층 배급기 상태를 함께 표시합니다. 안정기에는 [중단 카드]/[하단 배너] 선택 시 이용안내 배너로 복귀합니다.
                        </span>
                      </div>
                    )}
                    {formFaceSelfEnrollPlacement === 'TOP_BANNER' && operationMode !== 'BALL_DISPENSER' && formTopDashboardMode !== 'HIDDEN' && (
                      <div
                        data-testid="face-self-enroll-top-conflict-hint"
                        style={{
                          marginTop: '4px',
                          padding: '8px 10px',
                          borderRadius: '9px',
                          background: 'var(--kiosk-amber-soft, #FAF3E8)',
                          border: '1px solid #D9B477',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                        }}
                      >
                        <span style={{ fontSize: '11px', fontWeight: 600, color: '#824610', lineHeight: 1.35 }}>
                          상단 타석 현황판이 표시 중이면 [중단 메뉴 카드]로 자동 대체됩니다. 최상단 공지를 띄우려면 현황판을 &apos;표시 안 함&apos;으로 전환하세요.
                        </span>
                        <button
                          type="button"
                          onClick={() => setFormTopDashboardMode('HIDDEN')}
                          style={{
                            padding: '5px 9px',
                            borderRadius: '7px',
                            border: '1px solid var(--kiosk-amber, #B4691E)',
                            background: '#ffffff',
                            color: 'var(--kiosk-amber-ink, #9A5412)',
                            fontSize: '11px',
                            fontWeight: 800,
                            whiteSpace: 'nowrap',
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          현황판 숨기기
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Section C: Intermediate Gap Threshold */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                  <div>
                    <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
                      ⏱️ 중간 빈타석 표시 기준 시간 (대기시간 포함 자동 계산)
                    </h4>
                    <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '2px 0 0 0', fontWeight: 500 }}>
                      예약과 다음 예약 사이의 빈 시간이 기준 시간 미만이면 뒤 예약과 하나로 묶어 통합 종료시각으로 표시합니다. (기기 표준값: 60분)
                    </p>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '8px' }}>
                  {[50, 60, 70, 80, 90, 120].map((minOpt) => {
                    const isSelected = formMinGapMinutes === minOpt;
                    return (
                      <button
                        key={minOpt}
                        type="button"
                        data-testid={`min-gap-opt-${minOpt}`}
                        onClick={() => setFormMinGapMinutes(minOpt)}
                        style={{
                          padding: '10px 6px',
                          borderRadius: '10px',
                          fontSize: '13px',
                          fontWeight: 800,
                          background: isSelected ? '#10b981' : '#ffffff',
                          border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          color: isSelected ? '#ffffff' : 'var(--kiosk-ink-mid, #2E3A35)',
                          boxShadow: isSelected ? '0 3px 8px rgba(16, 185, 129, 0.25)' : 'none',
                          cursor: 'pointer',
                        }}
                      >
                        {minOpt}분{minOpt === 60 ? ' (표준)' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Section D: Top Teebox Dashboard Display Mode */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <div style={{ marginBottom: '10px' }}>
                  <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
                    📊 메인 화면 상단 실시간 타석 현황판 배열 모드
                  </h4>
                  <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '2px 0 0 0', fontWeight: 500 }}>
                    매장 층별 타석 수에 따라 상단 현황판 타일 크기와 줄 수를 자동 최적화하거나 가맹점 요청에 맞춰 고정할 수 있습니다.
                  </p>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                  {([
                    { mode: 'AUTO' as KioskTopDashboardMode, label: '✨ 자동 맞춤 (추천)', desc: '12개 이하 1줄 / 13개 이상 2줄 대형 타일' },
                    { mode: 'COMPACT_1ROW' as KioskTopDashboardMode, label: '📏 1줄 컴팩트 고정', desc: '타석 수와 무관하게 무조건 1줄 배열' },
                    { mode: 'HIDDEN' as KioskTopDashboardMode, label: '🙈 현황판 숨김', desc: '메인 화면만 현황판 숨김 (타석 배정 시 항상 표시)' },
                  ]).map((opt) => {
                    const isSelected = formTopDashboardMode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        data-testid={`top-dashboard-mode-${opt.mode}`}
                        onClick={() => setFormTopDashboardMode(opt.mode)}
                        style={{
                          padding: '10px 12px',
                          borderRadius: '12px',
                          textAlign: 'left',
                          background: isSelected ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                          border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          color: 'var(--kiosk-ink, #0F241D)',
                          boxShadow: isSelected ? '0 3px 8px rgba(16, 185, 129, 0.15)' : 'none',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontSize: '13px', fontWeight: 800, color: isSelected ? 'var(--kiosk-primary, #143B2E)' : '#1e293b' }}>
                          {opt.label}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '3px', fontWeight: 500 }}>
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Section D-2: 빠른 배정 UX 단계 축소 & 대기화면 동작 모드 */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                <div>
                  <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0 }}>
                    ⚡ 빠른 배정 UX &amp; 대기화면 동작 모드
                  </h4>
                  <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '2px 0 0 0', fontWeight: 500 }}>
                    광고 대기화면 유지/생략, 안면 단말기 고객 접근 자동 해제(Auto-Wake) 및 영수증 출력 방식을 기기별로 설정합니다.
                  </p>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px' }}>
                  {([
                    { mode: 'BANNER' as KioskIntroScreenMode, label: '🖼️ 광고 대기화면 (기본)', desc: '광고 배너 유지 · 터치 또는 안면 접근 시 메인 진입' },
                    { mode: 'SKIP' as KioskIntroScreenMode, label: '🚀 대기화면 생략 (바로 메인)', desc: '광고 대기 없이 메인 대시보드 상시 유지' },
                  ]).map((opt) => {
                    const isSelected = formIntroScreenMode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        data-testid={`intro-screen-mode-${opt.mode}`}
                        onClick={() => setFormIntroScreenMode(opt.mode)}
                        style={{
                          padding: '10px 12px',
                          borderRadius: '12px',
                          textAlign: 'left',
                          background: isSelected ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                          border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          color: 'var(--kiosk-ink, #0F241D)',
                          boxShadow: isSelected ? '0 3px 8px rgba(16, 185, 129, 0.15)' : 'none',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontSize: '13px', fontWeight: 800, color: isSelected ? 'var(--kiosk-primary, #143B2E)' : '#1e293b' }}>
                          {opt.label}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '3px', fontWeight: 500 }}>
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    paddingTop: '10px',
                    borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
                    opacity: formIntroScreenMode === 'SKIP' || faceTerminalEnabled === false ? 0.65 : 1,
                  }}
                >
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                      안면인식 접근 시 대기화면 자동 해제 (Auto-Wake)
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px', fontWeight: 500 }}>
                      {faceTerminalEnabled === false
                        ? '매장에 키오스크 안면인식 단말기가 미연동 상태입니다 (화면 터치로 시작).'
                        : formIntroScreenMode === 'SKIP'
                          ? '대기화면 생략 모드에서는 메인 대시보드가 상시 노출됩니다.'
                          : 'ON 시 고객이 키오스크 안면 카메라 앞에 서면 터치 없이 메인 대시보드가 자동으로 열립니다.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="toggle-face-approach-auto-wake"
                    onClick={() => setFormFaceApproachAutoWake((prev) => !prev)}
                    style={{
                      padding: '8px 16px',
                      borderRadius: '10px',
                      fontSize: '12px',
                      fontWeight: 800,
                      border: formFaceApproachAutoWake ? '1px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background: formFaceApproachAutoWake ? 'var(--kiosk-primary, #143B2E)' : '#ffffff',
                      color: formFaceApproachAutoWake ? '#ffffff' : 'var(--kiosk-ink-body, #4D5A54)',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    {formFaceApproachAutoWake ? '자동 해제 ON' : '자동 해제 OFF'}
                  </button>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    paddingTop: '10px',
                    borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                      {operationMode === 'BALL_DISPENSER'
                        ? '🧾 결제 영수증 출력 방식'
                        : '🧾 결제 영수증 출력 방식 (카드 매출전표 전용 · 라카 확인증은 기본 자동 출력)'}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px', fontWeight: 500 }}>
                      감열지 낭비 방지를 위해 카드 매출전표를 고객 선택 시에만 출력할지 설정합니다.
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                    {([
                      { mode: 'ASK' as KioskReceiptPrintMode, label: '🌿 선택 출력 (추천)', desc: '완료 화면 [영수증 출력] 터치 시 출력' },
                      { mode: 'AUTO' as KioskReceiptPrintMode, label: '🖨️ 자동 출력 (기존)', desc: '결제 완료 즉시 영수증 자동 출력' },
                      { mode: 'OFF' as KioskReceiptPrintMode, label: '🚫 영수증 미출력', desc: '영수증 출력 안 함 (필요 시 POS 재출력)' },
                    ]).map((opt) => {
                      const isSelected = formReceiptPrintMode === opt.mode;
                      return (
                        <button
                          key={opt.mode}
                          type="button"
                          data-testid={`receipt-print-mode-${opt.mode}`}
                          onClick={() => setFormReceiptPrintMode(opt.mode)}
                          style={{
                            padding: '10px 12px',
                            borderRadius: '12px',
                            textAlign: 'left',
                            background: isSelected ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                            border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                            color: 'var(--kiosk-ink, #0F241D)',
                            boxShadow: isSelected ? '0 3px 8px rgba(16, 185, 129, 0.15)' : 'none',
                            cursor: 'pointer',
                          }}
                        >
                          <div style={{ fontSize: '12px', fontWeight: 800, color: isSelected ? 'var(--kiosk-primary, #143B2E)' : '#1e293b' }}>
                            {opt.label}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '3px', fontWeight: 500 }}>
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {operationMode !== 'BALL_DISPENSER' && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                      paddingTop: '12px',
                      borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                        🎫 타석 배정표 출력 방식 (파3 배정표 포함 · 라카 확인증·재출력은 유지)
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px', fontWeight: 500 }}>
                        감열지 절감 및 페이퍼리스 운영을 위해 타석·파3 배정표를 자동·선택·미출력 중 호기별로 설정합니다.
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                      {([
                        {
                          mode: 'AUTO' as KioskAllocationSlipPrintMode,
                          label: '🖨️ 자동 출력 (기본)',
                          desc: '배정·체크인 완료 즉시 배정표 자동 출력',
                        },
                        {
                          mode: 'ASK' as KioskAllocationSlipPrintMode,
                          label: '🌿 선택 출력',
                          desc: '완료 화면 [배정표 출력] 터치 시 출력',
                        },
                        {
                          mode: 'OFF' as KioskAllocationSlipPrintMode,
                          label: '🚫 배정표 미출력',
                          desc: '화면 안내만 표시 (필요 시 체크인/POS 재출력)',
                        },
                      ]).map((opt) => {
                        const isSelected = formAllocationSlipPrintMode === opt.mode;
                        return (
                          <button
                            key={opt.mode}
                            type="button"
                            data-testid={`allocation-slip-mode-${opt.mode}`}
                            onClick={() => setFormAllocationSlipPrintMode(opt.mode)}
                            style={{
                              padding: '10px 12px',
                              borderRadius: '12px',
                              textAlign: 'left',
                              background: isSelected ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                              border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                              color: 'var(--kiosk-ink, #0F241D)',
                              boxShadow: isSelected ? '0 3px 8px rgba(16, 185, 129, 0.15)' : 'none',
                              cursor: 'pointer',
                            }}
                          >
                            <div style={{ fontSize: '12px', fontWeight: 800, color: isSelected ? 'var(--kiosk-primary, #143B2E)' : '#1e293b' }}>
                              {opt.label}
                            </div>
                            <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '3px', fontWeight: 500 }}>
                              {opt.desc}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {operationMode === 'BALL_DISPENSER' && (
                  <>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        paddingTop: '12px',
                        borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)' }}>
                          🎫 볼 배급 입실 확인표 출력 방식 (4.6cm 에코 · 바코드 없음)
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px', fontWeight: 500 }}>
                          입실 배정·일일권 결제 시 배급기 위치·남은 횟수·이용법만 초압축 인쇄합니다. 오픈 초기에는 [회원·일일권 모두 자동], 안정기에는 [일일권만 자동] 전환을 권장합니다.
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                        {([
                          {
                            mode: 'ALL' as KioskDispenserSlipPrintMode,
                            label: '🖨️ 회원·일일권 모두 자동',
                            desc: '오픈 초기 추천 · 입실/일일권 모두 확인표 자동 출력',
                          },
                          {
                            mode: 'DAILY_ONLY' as KioskDispenserSlipPrintMode,
                            label: '🌿 일일권만 자동 (안정기)',
                            desc: '일일권 자동 출력 · 회원은 완료 화면 선택 출력',
                          },
                          {
                            mode: 'OFF' as KioskDispenserSlipPrintMode,
                            label: '🚫 확인표 미출력',
                            desc: '확인표 출력 안 함 (일일권 영수증만 별도 설정)',
                          },
                        ]).map((opt) => {
                          const isSelected = formDispenserSlipPrintMode === opt.mode;
                          return (
                            <button
                              key={opt.mode}
                              type="button"
                              data-testid={`dispenser-slip-mode-${opt.mode}`}
                              onClick={() => setFormDispenserSlipPrintMode(opt.mode)}
                              style={{
                                padding: '10px 12px',
                                borderRadius: '12px',
                                textAlign: 'left',
                                background: isSelected ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                                border: isSelected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                                color: 'var(--kiosk-ink, #0F241D)',
                                boxShadow: isSelected ? '0 3px 8px rgba(16, 185, 129, 0.15)' : 'none',
                                cursor: 'pointer',
                              }}
                            >
                              <div style={{ fontSize: '12px', fontWeight: 800, color: isSelected ? 'var(--kiosk-primary, #143B2E)' : '#1e293b' }}>
                                {opt.label}
                              </div>
                              <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '3px', fontWeight: 500 }}>
                                {opt.desc}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                        paddingTop: '12px',
                        borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '13px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Volume2 size={15} color="var(--kiosk-primary, #143B2E)" />
                          <span>볼 배급기 입실·일일권 결제 완료 음성 안내</span>
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px', fontWeight: 500 }}>
                          ON 시 완료 화면에서 설정된 배급기 위치 문구를 키오스크 스피커로 자동 안내합니다. (위치 문구는 파트너센터 [기기 설정]에서 변경)
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                        <button
                          type="button"
                          data-testid="test-dispenser-voice-btn"
                          onClick={() => {
                            cancelTestVoiceRef.current?.();
                            cancelTestVoiceRef.current = playDispenserVoiceGuide({
                              storeCd: settings.storeCode || api.getStoreCd(),
                              kind: 'daily',
                              locationLabel: dispenserLocationLabel,
                              apiUrl: settings.apiUrl,
                              fallbackText: buildDispenserCompleteSpeechText({
                                locationLabel: dispenserLocationLabel,
                                isDailyPurchase: true,
                              }),
                              fetcher: (k, spd, sig) => api.fetchDispenserVoiceGuideWav(k, spd, sig),
                            });
                          }}
                          style={{
                            padding: '7px 12px',
                            borderRadius: '10px',
                            fontSize: '12px',
                            fontWeight: 800,
                            border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                            background: '#ffffff',
                            color: 'var(--kiosk-ink-mid, #2E3A35)',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          테스트 듣기
                        </button>
                        <button
                          type="button"
                          data-testid="toggle-dispenser-voice-guide"
                          onClick={() => setFormDispenserVoiceGuideEnabled((prev) => !prev)}
                          style={{
                            padding: '8px 16px',
                            borderRadius: '10px',
                            fontSize: '12px',
                            fontWeight: 800,
                            border: formDispenserVoiceGuideEnabled ? '1px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                            background: formDispenserVoiceGuideEnabled ? 'var(--kiosk-primary, #143B2E)' : '#ffffff',
                            color: formDispenserVoiceGuideEnabled ? '#ffffff' : 'var(--kiosk-ink-body, #4D5A54)',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formDispenserVoiceGuideEnabled ? 'ON (사용)' : 'OFF (무음)'}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Section E: 공식 옵션 — 외부 주차할인 웹 팝업 연동 */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: formParkingConfig.enabled ? '1px solid #10b981' : '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                  <div>
                    <h4 style={{ fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <CarFront size={16} color="var(--kiosk-primary, #143B2E)" />
                      <span>외부 주차할인 웹 팝업 연동 (공식 옵션)</span>
                    </h4>
                    <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '3px 0 0 0', fontWeight: 500 }}>
                      ON 설정 시 키오스크 메인에 주차 등록 버튼이 노출되며, 터치 시 전용 보안 팝업(로그인 쿠키 유지 · 유휴 자동 닫힘)으로 주차업체 웹을 띄웁니다.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="toggle-parking-enabled"
                    onClick={() => {
                      setPolicyGuardMsg(null);
                      setFormParkingConfig((prev) => ({ ...prev, enabled: !prev.enabled }));
                    }}
                    style={{
                      padding: '8px 16px',
                      borderRadius: '10px',
                      fontSize: '12px',
                      fontWeight: 800,
                      border: formParkingConfig.enabled ? '1px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background: formParkingConfig.enabled ? 'var(--kiosk-primary, #143B2E)' : '#ffffff',
                      color: formParkingConfig.enabled ? '#ffffff' : 'var(--kiosk-ink-body, #4D5A54)',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    {formParkingConfig.enabled ? '사용 ON' : '미사용 OFF'}
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#1e293b', marginBottom: '6px' }}>
                      주차할인 웹 URL (http:// 또는 https://)
                    </label>
                    <input
                      type="text"
                      inputMode="none"
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="settings-input-parkingUrl"
                      value={formParkingConfig.url}
                      onFocus={() => setActiveKeyboardField('parkingUrl')}
                      onClick={() => setActiveKeyboardField('parkingUrl')}
                      onChange={(e) => {
                        setPolicyGuardMsg(null);
                        setFormParkingConfig((prev) => ({ ...prev, url: e.target.value }));
                      }}
                      placeholder="예: http://218.156.35.126"
                      style={{
                        width: '100%',
                        background: '#ffffff',
                        border: activeKeyboardField === 'parkingUrl' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                        borderRadius: '10px',
                        padding: '10px 12px',
                        color: 'var(--kiosk-ink, #0F241D)',
                        fontFamily: 'monospace',
                        fontSize: '13px',
                        fontWeight: 700,
                        outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#1e293b', marginBottom: '6px' }}>
                      버튼 표시명 (최대 20자)
                    </label>
                    <input
                      type="text"
                      inputMode="none"
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="settings-input-parkingLabel"
                      maxLength={20}
                      value={formParkingConfig.buttonLabel}
                      onFocus={() => setActiveKeyboardField('parkingLabel')}
                      onClick={() => setActiveKeyboardField('parkingLabel')}
                      onChange={(e) => setFormParkingConfig((prev) => ({ ...prev, buttonLabel: e.target.value }))}
                      placeholder={DEFAULT_PARKING_BUTTON_LABEL}
                      style={{
                        width: '100%',
                        background: '#ffffff',
                        border: activeKeyboardField === 'parkingLabel' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                        borderRadius: '10px',
                        padding: '10px 12px',
                        color: 'var(--kiosk-ink, #0F241D)',
                        fontSize: '13px',
                        fontWeight: 700,
                        outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <div style={{ fontSize: '12px', fontWeight: 800, color: '#1e293b', marginBottom: '6px' }}>
                      미조작 자동 닫힘 시간
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {[30, 60, 90, 120, 180].map((sec) => {
                        const selected = formParkingConfig.idleTimeoutSec === sec;
                        return (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setFormParkingConfig((prev) => ({ ...prev, idleTimeoutSec: sec }))}
                            style={{
                              padding: '6px 10px',
                              borderRadius: '8px',
                              fontSize: '12px',
                              fontWeight: 800,
                              border: selected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                              background: selected ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                              color: selected ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-body, #4D5A54)',
                              cursor: 'pointer',
                            }}
                          >
                            {sec}초
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '12px', fontWeight: 800, color: '#1e293b', marginBottom: '6px' }}>
                      팝업 창 크기
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {(
                        [
                          { label: '보통 (80%)', w: 80, h: 66 },
                          { label: '표준 (86%)', w: 86, h: 72 },
                          { label: '크게 (94%)', w: 94, h: 82 },
                        ] as const
                      ).map((preset) => {
                        const selected =
                          formParkingConfig.popupWidthPct === preset.w &&
                          formParkingConfig.popupHeightPct === preset.h;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              setFormParkingConfig((prev) => ({
                                ...prev,
                                popupWidthPct: preset.w,
                                popupHeightPct: preset.h,
                              }))
                            }
                            style={{
                              padding: '6px 10px',
                              borderRadius: '8px',
                              fontSize: '12px',
                              fontWeight: 800,
                              border: selected ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                              background: selected ? 'var(--kiosk-sage-bg, #E3F2EA)' : '#ffffff',
                              color: selected ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-ink-body, #4D5A54)',
                              cursor: 'pointer',
                            }}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    data-testid="settings-parking-test-btn"
                    disabled={!isSafeParkingHttpUrl(formParkingConfig.url)}
                    onClick={() => setIsParkingTestOpen(true)}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '10px',
                      border: '1px solid #0284c7',
                      background: isSafeParkingHttpUrl(formParkingConfig.url) ? '#f0f9ff' : 'var(--kiosk-recessed, #EAE6DA)',
                      color: isSafeParkingHttpUrl(formParkingConfig.url) ? '#0369a1' : '#94a3b8',
                      fontSize: '12px',
                      fontWeight: 800,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      cursor: isSafeParkingHttpUrl(formParkingConfig.url) ? 'pointer' : 'not-allowed',
                    }}
                  >
                    <ExternalLink size={14} />
                    <span>팝업 테스트 / 최초 로그인</span>
                  </button>
                  <button
                    type="button"
                    data-testid="settings-parking-clear-session-btn"
                    onClick={async () => {
                      if (typeof window !== 'undefined' && typeof window.golfosKioskBridge?.clearParkingSession === 'function') {
                        const res = await window.golfosKioskBridge.clearParkingSession();
                        setParkingSessionMsg(
                          res?.ok
                            ? '주차 팝업 로그인 쿠키/세션이 초기화되었습니다.'
                            : res?.error || '세션 초기화에 실패했습니다.'
                        );
                      } else {
                        setParkingSessionMsg('전용 Electron 키오스크 앱에서 주차 로그인 세션을 초기화할 수 있습니다.');
                      }
                    }}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '10px',
                      border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background: '#ffffff',
                      color: 'var(--kiosk-ink-body, #4D5A54)',
                      fontSize: '12px',
                      fontWeight: 800,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={14} />
                    <span>주차 로그인 초기화</span>
                  </button>
                  {parkingSessionMsg && (
                    <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--kiosk-primary, #143B2E)' }}>
                      {parkingSessionMsg}
                    </span>
                  )}
                </div>
              </div>

              {/* 직원호출 플로팅 버튼 (이 호기 전용 오버라이드) */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px 18px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <BellRing size={18} style={{ color: 'var(--kiosk-primary, #143B2E)' }} />
                  <div>
                    <div style={{ fontSize: '14px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
                      직원호출 플로팅 버튼 (이 호기 전용 오버라이드)
                    </div>
                    <div style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '2px' }}>
                      전 매장 ON/OFF는 프런트 POS [설정 &gt; 운영 설정]에서 제어하며, 이 옵션은 현재 호기에서만 강제 숨김할 때 사용합니다.
                    </div>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <button
                    type="button"
                    data-testid="settings-staff-call-inherit-btn"
                    onClick={() => setFormStaffCallButtonOverride('INHERIT')}
                    style={{
                      padding: '10px 14px',
                      borderRadius: '10px',
                      border:
                        formStaffCallButtonOverride === 'INHERIT'
                          ? '2px solid var(--kiosk-primary, #143B2E)'
                          : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background:
                        formStaffCallButtonOverride === 'INHERIT'
                          ? 'var(--kiosk-sage-bg, #E3F2EA)'
                          : '#FFFFFF',
                      color:
                        formStaffCallButtonOverride === 'INHERIT'
                          ? 'var(--kiosk-primary, #143B2E)'
                          : 'var(--kiosk-ink-body, #4D5A54)',
                      fontSize: '13px',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    매장 설정 따름 (기본)
                  </button>
                  <button
                    type="button"
                    data-testid="settings-staff-call-hide-btn"
                    onClick={() => setFormStaffCallButtonOverride('FORCE_HIDE')}
                    style={{
                      padding: '10px 14px',
                      borderRadius: '10px',
                      border:
                        formStaffCallButtonOverride === 'FORCE_HIDE'
                          ? '2px solid #B45309'
                          : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      background:
                        formStaffCallButtonOverride === 'FORCE_HIDE' ? '#FEF3C7' : '#FFFFFF',
                      color:
                        formStaffCallButtonOverride === 'FORCE_HIDE'
                          ? '#92400E'
                          : 'var(--kiosk-ink-body, #4D5A54)',
                      fontSize: '13px',
                      fontWeight: 800,
                      cursor: 'pointer',
                    }}
                  >
                    이 호기에서 숨김
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tab 3: Theme (Dual-Theme Zero-Overhead Switcher) */}
          {activeTab === 'theme' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '18px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                <div>
                  <div style={{ fontSize: '15px', fontWeight: 900, color: 'var(--kiosk-ink, #0F241D)' }}>
                    키오스크 화면 디자인 테마 선택
                  </div>
                  <div style={{ fontSize: '13px', color: 'var(--kiosk-ink-sub, #5A6862)', marginTop: '4px' }}>
                    카드를 터치하면 저장 전에도 실시간 미리보기가 적용됩니다. 닫기로 취소하면 기존 테마로 복귀합니다.
                  </div>
                </div>

                {/* THEME_PREVIEW_SWATCH_LITERAL_START */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                  {([
                    {
                      key: 'CLASSIC' as KioskUiTheme,
                      title: '클래식 화이트 (기본)',
                      badge: '기존 운영 기본값',
                      badgeBg: '#ECFDF5',
                      badgeColor: '#004B3E',
                      badgeBorder: '#A7F3D0',
                      desc: '쿨 화이트 캔버스 · POS 로열 파인 히어로/타석 · 샴페인 골드 포인트 · 고대비 사용중 타석',
                      canvas: '#F3F6F5',
                      bar: 'linear-gradient(180deg, #062821 0%, #041C17 100%)',
                      leftCard: '#FFFFFF',
                      rightCard: 'linear-gradient(142deg, #004B3E 0%, #023B31 54%, #0A2620 100%)',
                      accentDot: '#004B3E',
                    },
                    {
                      key: 'LUXURY_V2' as KioskUiTheme,
                      title: '럭셔리 포레스트 (v2.2)',
                      badge: '신규 리뉴얼',
                      badgeBg: '#F5EEE1',
                      badgeColor: '#7D5D2B',
                      badgeBorder: '#DEC08F',
                      desc: '웜 알라바스터 · 헤리티지 포레스트 · 샴페인 브론즈 · 매트블랙 16:9 대기화면',
                      canvas: '#F5F3EC',
                      bar: '#143B2E',
                      leftCard: '#FFFFFF',
                      rightCard: 'linear-gradient(155deg, #1B4B3B 0%, #102F25 100%)',
                      accentDot: '#DFC086',
                    },
                  ]).map((opt) => {
                    const selected = formUiTheme === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        data-testid={`settings-theme-card-${opt.key}`}
                        onClick={() => {
                          setFormUiTheme(opt.key);
                          onPreviewUiTheme?.(opt.key);
                          applyKioskUiThemeToDom(opt.key);
                        }}
                        style={{
                          textAlign: 'left',
                          padding: '16px',
                          borderRadius: '16px',
                          border: selected ? `2px solid ${opt.key === 'CLASSIC' ? '#004B3E' : '#143B2E'}` : '2px solid #d1d5db',
                          background: '#FFFFFF',
                          boxShadow: selected ? '0 10px 24px rgba(15, 23, 42, 0.12)' : '0 2px 6px rgba(15, 23, 42, 0.04)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '12px',
                        }}
                      >
                        {/* 미니 프리뷰 스와치 */}
                        <div
                          style={{
                            height: '112px',
                            borderRadius: '12px',
                            background: opt.canvas,
                            border: '1px solid rgba(15, 23, 42, 0.10)',
                            padding: '10px',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            boxSizing: 'border-box',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                              <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: opt.accentDot }} />
                              <span style={{ width: '48px', height: '7px', borderRadius: '4px', background: 'rgba(15, 23, 42, 0.20)' }} />
                            </span>
                            <span style={{ width: '24px', height: '7px', borderRadius: '4px', background: 'rgba(15, 23, 42, 0.12)' }} />
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', flex: 1, margin: '8px 0' }}>
                            <div style={{ borderRadius: '7px', background: opt.leftCard, border: '1px solid rgba(15, 23, 42, 0.10)' }} />
                            <div style={{ borderRadius: '7px', background: opt.rightCard, border: '1px solid rgba(15, 23, 42, 0.10)' }} />
                          </div>
                          <div style={{ height: '14px', borderRadius: '5px', background: opt.bar }} />
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a' }}>
                            {opt.title}
                          </span>
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: '999px',
                              background: opt.badgeBg,
                              color: opt.badgeColor,
                              border: `1px solid ${opt.badgeBorder}`,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {opt.badge}
                          </span>
                        </div>

                        <div style={{ fontSize: '12px', color: '#475569', lineHeight: 1.45, fontWeight: 500 }}>
                          {opt.desc}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 800, color: selected ? (opt.key === 'CLASSIC' ? '#004B3E' : '#143B2E') : '#94a3b8' }}>
                          <Check size={14} strokeWidth={3} />
                          <span>{selected ? '현재 선택됨' : '터치하여 미리보기'}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {/* THEME_PREVIEW_SWATCH_LITERAL_END */}
              </div>

              <div
                style={{
                  background: 'var(--kiosk-mint-wash, #F0F7F3)',
                  border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                  borderRadius: '14px',
                  padding: '14px 16px',
                  fontSize: '13px',
                  lineHeight: 1.55,
                  color: 'var(--kiosk-primary, #143B2E)',
                  fontWeight: 600,
                }}
              >
                CSS 변수 전환 방식으로 키오스크 성능·터치 반응속도에 영향이 없으며, 저장 즉시 전 화면에 반영되고 언제든 기존 테마로 1초 만에 원복할 수 있습니다.
              </div>
            </div>
          )}

          {/* Tab 2: Connection */}
          {activeTab === 'connection' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                  로컬 서버 API 주소
                </label>
                <input
                  type="text"
                  inputMode="none"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="settings-input-apiUrl"
                  value={formApiUrl}
                  onFocus={() => setActiveKeyboardField('apiUrl')}
                  onClick={() => setActiveKeyboardField('apiUrl')}
                  onChange={(e) => setFormApiUrl(e.target.value)}
                  placeholder="예: http://127.0.0.1:8000"
                  style={{
                    width: '100%',
                    background: '#ffffff',
                    border: activeKeyboardField === 'apiUrl' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontFamily: 'monospace',
                    fontSize: '14px',
                    fontWeight: 700,
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                  매장 코드 (Store Code)
                </label>
                <input
                  type="text"
                  inputMode="none"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="settings-input-storeCode"
                  value={formStoreCode}
                  onFocus={() => setActiveKeyboardField('storeCode')}
                  onClick={() => setActiveKeyboardField('storeCode')}
                  onChange={(e) => setFormStoreCode(e.target.value.toUpperCase())}
                  placeholder="예: H01-SE-001"
                  style={{
                    width: '100%',
                    background: '#ffffff',
                    border: activeKeyboardField === 'storeCode' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontFamily: 'monospace',
                    fontSize: '14px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '16px',
                }}
              >
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                  키오스크 기기 인증키
                </label>
                <input
                  type="password"
                  inputMode="none"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="settings-input-deviceKey"
                  value={formDeviceKey}
                  onFocus={() => setActiveKeyboardField('deviceKey')}
                  onClick={() => setActiveKeyboardField('deviceKey')}
                  onChange={(e) => setFormDeviceKey(e.target.value)}
                  placeholder="파트너센터 발급 기기 인증키"
                  style={{
                    width: '100%',
                    background: '#ffffff',
                    border: activeKeyboardField === 'deviceKey' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontFamily: 'monospace',
                    fontSize: '14px',
                    fontWeight: 700,
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              <div>
                <button
                  type="button"
                  data-testid="settings-auto-bootstrap-btn"
                  disabled={isBootstrapping}
                  onClick={async () => {
                    if (bootstrapInFlightRef.current || isBootstrapping) return;
                    bootstrapInFlightRef.current = true;
                    const sessionId = openSessionIdRef.current;
                    setIsBootstrapping(true);
                    setBootstrapMsg(null);
                    try {
                      const res = await bootstrapLocalKioskSettings({
                        force: true,
                        allowAuthenticatedLan: true,
                        apiUrlOverride: formApiUrl.trim() || undefined,
                      });
                      if (!isMountedRef.current || openSessionIdRef.current !== sessionId) return;
                      if (res && res.storeCode) {
                        setFormApiUrl(res.apiUrl);
                        setFormStoreCode(res.storeCode);
                        setFormDeviceKey(res.deviceKey);
                        setFormDeviceId(res.deviceId);
                        setFormDeviceName(res.deviceName);
                        setFormTerminalId(res.terminalId);
                        setFormVcatPort(res.vcatPort);
                        setFormProviderType(normalizeVanProviderType(res.providerType));
                        setBootstrapMsg(`✅ 서버 기기정보 자동 연동 완료 (${res.storeCode} · TID ${res.terminalId})`);
                      } else {
                        setBootstrapMsg('⚠️ 서버에서 기기 프로비저닝 정보를 불러오지 못했습니다. API 주소 및 서버 연결을 확인하세요.');
                      }
                    } catch {
                      if (!isMountedRef.current || openSessionIdRef.current !== sessionId) return;
                      setBootstrapMsg('⚠️ 서버에서 기기 프로비저닝 정보를 불러오는 중 오류가 발생했습니다.');
                    } finally {
                      if (openSessionIdRef.current === sessionId) {
                        bootstrapInFlightRef.current = false;
                        if (isMountedRef.current) {
                          setIsBootstrapping(false);
                        }
                      }
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '13px',
                    background: 'var(--kiosk-sage-bg, #E3F2EA)',
                    border: '1px solid var(--kiosk-sage-border-soft, #9CCAB3)',
                    borderRadius: '14px',
                    color: 'var(--kiosk-primary, #143B2E)',
                    fontSize: '14px',
                    fontWeight: 800,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    cursor: 'pointer',
                  }}
                >
                  {isBootstrapping ? <Loader2 size={16} className="animate-spin" color="var(--kiosk-primary, #143B2E)" /> : <RotateCcw size={16} color="var(--kiosk-primary, #143B2E)" />}
                  서버 기기정보 자동 불러오기 (매장코드 · 인증키 · 단말기)
                </button>
                {bootstrapMsg && (
                  <p style={{ fontSize: '13px', color: bootstrapMsg.startsWith('✅') ? 'var(--kiosk-primary, #143B2E)' : 'var(--kiosk-amber-ink, #9A5412)', fontWeight: 700, textAlign: 'center', margin: '8px 0 0 0' }}>
                    {bootstrapMsg}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Tab 3: Maintenance */}
          {activeTab === 'maintenance' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              <div
                style={{
                  padding: '18px 20px',
                  background: formIsMaintenance ? 'var(--kiosk-amber-soft, #FAF3E8)' : 'var(--kiosk-canvas, #F5F3EC)',
                  border: formIsMaintenance ? '1px solid #f59e0b' : '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '4px' }}>
                    <AlertTriangle size={17} color="var(--kiosk-amber, #B4691E)" />
                    임시 점검 모드 (화면 잠금)
                  </div>
                  <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: 0, fontWeight: 500 }}>
                    활성화 시 일반 고객의 터치를 차단하고 점검 안내를 띄웁니다.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={formIsMaintenance}
                  onChange={(e) => setFormIsMaintenance(e.target.checked)}
                  style={{ width: '24px', height: '24px', accentColor: '#10b981', cursor: 'pointer' }}
                />
              </div>

              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border, #DDD8CA)',
                  borderRadius: '16px',
                  padding: '18px',
                }}
              >
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
                  관리자 PIN 번호 변경 (4자리 · 미입력 시 기존 유지)
                </label>
                <input
                  type="password"
                  inputMode="none"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="settings-input-adminPin"
                  maxLength={4}
                  value={formAdminPin}
                  onFocus={() => setActiveKeyboardField('adminPin')}
                  onClick={() => setActiveKeyboardField('adminPin')}
                  onChange={(e) => {
                    setPolicyGuardMsg(null);
                    setFormAdminPin(e.target.value.replace(/[^0-9]/g, ''));
                  }}
                  placeholder={settings.hasCustomAdminPin ? '변경 시 새 4자리 입력 (현재 커스텀 PIN 설정됨)' : '변경 시 새 4자리 입력'}
                  style={{
                    width: '100%',
                    background: '#ffffff',
                    border: activeKeyboardField === 'adminPin' ? '2px solid var(--kiosk-primary, #143B2E)' : '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    borderRadius: '12px',
                    padding: '12px 14px',
                    color: 'var(--kiosk-ink, #0F241D)',
                    fontFamily: 'monospace',
                    fontSize: formAdminPin ? '20px' : '14px',
                    fontWeight: 800,
                    textAlign: 'center',
                    letterSpacing: formAdminPin ? '8px' : '0px',
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
                <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: '8px 0 0 0', fontWeight: 500 }}>
                  * 좌측 상단 5회 탭 시 입력할 관리자 비밀번호입니다. 비워두면 기존 PIN이 그대로 유지됩니다.
                </p>
              </div>

              {/* 관리자 전용 키오스크 프로그램 종료 / 재실행 제어 카드 */}
              <div
                style={{
                  background: 'var(--kiosk-canvas, #F5F3EC)',
                  border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                  borderRadius: '16px',
                  padding: '18px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '14px', fontWeight: 800, color: 'var(--kiosk-ink, #0F241D)', marginBottom: '4px' }}>
                    <Monitor size={17} color="#0284c7" />
                    키오스크 프로그램 제어 (관리자 전용)
                  </div>
                  <p style={{ fontSize: '12px', color: 'var(--kiosk-ink-sub, #5A6862)', margin: 0, fontWeight: 500 }}>
                    현장 점검 또는 윈도우 바탕화면 확인이 필요할 때 물리 키보드 없이 프로그램을 재실행하거나 종료할 수 있습니다.
                  </p>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <button
                    type="button"
                    data-testid="settings-restart-kiosk-btn"
                    disabled={isControllingApp}
                    onClick={() => void handleControlKioskApp('RESTART')}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      padding: '13px 14px',
                      borderRadius: '12px',
                      border: '2px solid #0284c7',
                      background: '#f0f9ff',
                      color: '#0369a1',
                      fontSize: '13px',
                      fontWeight: 800,
                      cursor: isControllingApp ? 'wait' : 'pointer',
                    }}
                  >
                    <RotateCcw size={16} />
                    키오스크 프로그램 재실행
                  </button>

                  <button
                    type="button"
                    data-testid="settings-exit-kiosk-btn"
                    disabled={isControllingApp}
                    onClick={() => {
                      setAppControlStatus(null);
                      setConfirmExitKiosk((prev) => !prev);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '8px',
                      padding: '13px 14px',
                      borderRadius: '12px',
                      border: '2px solid #dc2626',
                      background: confirmExitKiosk ? '#fee2e2' : '#fef2f2',
                      color: '#b91c1c',
                      fontSize: '13px',
                      fontWeight: 800,
                      cursor: isControllingApp ? 'wait' : 'pointer',
                    }}
                  >
                    <X size={16} />
                    키오스크 프로그램 종료 (바탕화면)
                  </button>
                </div>

                {confirmExitKiosk && (
                  <div
                    data-testid="settings-exit-confirm-box"
                    style={{
                      background: '#fff1f2',
                      border: '2px solid #fda4af',
                      borderRadius: '12px',
                      padding: '12px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                    }}
                  >
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#9f1239', lineHeight: 1.45 }}>
                      전체화면 키오스크를 닫고 Windows 바탕화면으로 나가시겠습니까?
                      <div style={{ fontSize: '11px', fontWeight: 500, color: '#be123c', marginTop: '2px' }}>
                        * 바탕화면의 [GOLFOS KIOSK] 아이콘을 더블클릭하면 언제든 다시 실행할 수 있습니다.
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                      <button
                        type="button"
                        data-testid="settings-cancel-exit-kiosk-btn"
                        disabled={isControllingApp}
                        onClick={() => setConfirmExitKiosk(false)}
                        style={{
                          padding: '9px 14px',
                          borderRadius: '10px',
                          border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                          background: '#ffffff',
                          color: 'var(--kiosk-ink-body, #4D5A54)',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        취소
                      </button>
                      <button
                        type="button"
                        data-testid="settings-confirm-exit-kiosk-btn"
                        disabled={isControllingApp}
                        onClick={() => void handleControlKioskApp('EXIT')}
                        style={{
                          padding: '9px 14px',
                          borderRadius: '10px',
                          border: 'none',
                          background: '#dc2626',
                          color: '#ffffff',
                          fontSize: '12px',
                          fontWeight: 800,
                          cursor: isControllingApp ? 'wait' : 'pointer',
                        }}
                      >
                        종료 확인
                      </button>
                    </div>
                  </div>
                )}

                {appControlStatus && (
                  <div
                    data-testid="settings-app-control-status"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: 'var(--kiosk-recessed, #EAE6DA)',
                      border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                      color: 'var(--kiosk-ink-mid, #2E3A35)',
                      fontSize: '12px',
                      fontWeight: 700,
                    }}
                  >
                    {appControlStatus}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 터치스크린 무키보드 환경 대응 도킹 화상키보드 */}
        {activeKeyboardField && (() => {
          const kbMeta: Record<
            NonNullable<typeof activeKeyboardField>,
            {
              label: string;
              mode: VirtualKeyboardMode;
              value: string;
              onChange: (v: string) => void;
              uppercase?: boolean;
              masked?: boolean;
              maxLength?: number;
            }
          > = {
            terminalId: {
              label: '단말기 번호 (TID)',
              mode: 'ASCII_TEXT',
              value: formTerminalId,
              onChange: setFormTerminalId,
              uppercase: true,
              maxLength: 32,
            },
            vcatPort: {
              label: 'VCAT 포트',
              mode: 'NUMERIC',
              value: formVcatPort,
              onChange: setFormVcatPort,
              maxLength: 5,
            },
            apiUrl: {
              label: '서버 API 주소',
              mode: 'ASCII_TEXT',
              value: formApiUrl,
              onChange: setFormApiUrl,
              maxLength: 120,
            },
            storeCode: {
              label: '매장 코드',
              mode: 'ASCII_TEXT',
              value: formStoreCode,
              onChange: setFormStoreCode,
              uppercase: true,
              maxLength: 24,
            },
            deviceKey: {
              label: '기기 인증키',
              mode: 'ASCII_TEXT',
              value: formDeviceKey,
              onChange: setFormDeviceKey,
              masked: true,
              maxLength: 128,
            },
            adminPin: {
              label: '새 관리자 PIN (4자리)',
              mode: 'NUMERIC',
              value: formAdminPin,
              onChange: (val) => {
                setPolicyGuardMsg(null);
                setFormAdminPin(val);
              },
              masked: true,
              maxLength: 4,
            },
            parkingUrl: {
              label: '주차할인 웹 URL',
              mode: 'ASCII_TEXT',
              value: formParkingConfig.url,
              onChange: (val) => {
                setPolicyGuardMsg(null);
                setFormParkingConfig((prev) => ({ ...prev, url: val }));
              },
              maxLength: 500,
            },
            parkingLabel: {
              label: '주차 버튼 표시명',
              mode: 'HANGUL_NAME',
              value: formParkingConfig.buttonLabel,
              onChange: (val) => {
                setFormParkingConfig((prev) => ({ ...prev, buttonLabel: val }));
              },
              maxLength: 20,
            },
          };
          const cfg = kbMeta[activeKeyboardField];
          return (
            <div style={{ flexShrink: 0, padding: '10px 18px', background: 'var(--kiosk-recessed, #EAE6DA)', borderTop: '1px solid var(--kiosk-border, #DDD8CA)' }}>
              <VirtualKeyboard
                key={activeKeyboardField}
                mode={cfg.mode}
                label={cfg.label}
                value={cfg.value}
                onChange={cfg.onChange}
                uppercase={cfg.uppercase}
                masked={cfg.masked}
                maxLength={cfg.maxLength}
                compact={true}
                docked={true}
                onClose={() => setActiveKeyboardField(null)}
              />
            </div>
          );
        })()}

        {/* Footer (Fixed Bottom) */}
        <div
          data-testid="kiosk-settings-footer"
          style={{
            flexShrink: 0,
            padding: '16px 24px',
            background: 'var(--kiosk-canvas, #F5F3EC)',
            borderTop: '1px solid var(--kiosk-border, #DDD8CA)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          {confirmExitKiosk && activeTab !== 'maintenance' && (
            <div
              data-testid="settings-footer-exit-confirm-box"
              style={{
                background: '#fff1f2',
                border: '2px solid #fda4af',
                borderRadius: '12px',
                padding: '10px 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
              }}
            >
              <div style={{ fontSize: '12px', fontWeight: 800, color: '#9f1239' }}>
                전체화면 키오스크를 종료하고 Windows 바탕화면으로 이동할까요?
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => setConfirmExitKiosk(false)}
                  style={{
                    padding: '7px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                    background: '#ffffff',
                    color: 'var(--kiosk-ink-body, #4D5A54)',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  취소
                </button>
                <button
                  type="button"
                  data-testid="settings-footer-confirm-exit-btn"
                  disabled={isControllingApp}
                  onClick={() => void handleControlKioskApp('EXIT')}
                  style={{
                    padding: '7px 14px',
                    borderRadius: '8px',
                    border: 'none',
                    background: '#dc2626',
                    color: '#ffffff',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: isControllingApp ? 'wait' : 'pointer',
                  }}
                >
                  종료 확인
                </button>
              </div>
            </div>
          )}

          {/* Why(A2-M05): 타 탭에서도 푸터 재실행/종료 결과·오류 메시지를 즉시 확인할 수 있도록 푸터 배너 노출 */}
          {appControlStatus && (
            <div
              data-testid="settings-footer-app-control-status"
              style={{
                padding: '9px 14px',
                borderRadius: '10px',
                background: 'var(--kiosk-canvas, #F5F3EC)',
                border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                color: 'var(--kiosk-ink, #0F241D)',
                fontSize: '12px',
                fontWeight: 700,
              }}
            >
              {appControlStatus}
            </div>
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                onClick={() => {
                  clearKioskAdminSession();
                  onClose();
                }}
                style={{
                  padding: '12px 18px',
                  background: '#ffffff',
                  border: '1px solid var(--kiosk-border-strong, #CCC6B6)',
                  borderRadius: '12px',
                  color: 'var(--kiosk-ink-body, #4D5A54)',
                  fontSize: '13px',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                닫기
              </button>

              <button
                type="button"
                data-testid="settings-footer-restart-kiosk-btn"
                disabled={isControllingApp}
                onClick={() => void handleControlKioskApp('RESTART')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '12px 14px',
                  background: '#f0f9ff',
                  border: '2px solid #0284c7',
                  borderRadius: '12px',
                  color: '#0369a1',
                  fontSize: '13px',
                  fontWeight: 800,
                  cursor: isControllingApp ? 'wait' : 'pointer',
                }}
              >
                <RotateCcw size={15} />
                키오스크 재실행
              </button>

              <button
                type="button"
                data-testid="settings-footer-exit-kiosk-btn"
                disabled={isControllingApp}
                onClick={() => {
                  setAppControlStatus(null);
                  setConfirmExitKiosk((prev) => !prev);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '12px 14px',
                  background: confirmExitKiosk ? '#fee2e2' : '#fef2f2',
                  border: '2px solid #dc2626',
                  borderRadius: '12px',
                  color: '#b91c1c',
                  fontSize: '13px',
                  fontWeight: 800,
                  cursor: isControllingApp ? 'wait' : 'pointer',
                }}
              >
                <X size={15} />
                키오스크 종료 (바탕화면)
              </button>
            </div>

            <button
              type="button"
              onClick={handleSave}
              style={{
                padding: '12px 24px',
                background: 'linear-gradient(135deg, #10b981 0%, var(--kiosk-primary, #143B2E) 100%)',
                border: 'none',
                borderRadius: '14px',
                color: '#ffffff',
                fontSize: '14px',
                fontWeight: 800,
                cursor: 'pointer',
                boxShadow: '0 4px 14px rgba(16, 185, 129, 0.3)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              {saveSuccess ? (
                <>
                  <CheckCircle2 size={16} />
                  저장 완료!
                </>
              ) : (
                '설정 저장'
              )}
            </button>
          </div>
        </div>
      </div>
      <ParkingPopupModal
        isOpen={isParkingTestOpen}
        config={sanitizeKioskParkingConfig({ ...formParkingConfig, enabled: true }, DEFAULT_PARKING_CONFIG)}
        onClose={() => setIsParkingTestOpen(false)}
      />
    </div>
  );
};
