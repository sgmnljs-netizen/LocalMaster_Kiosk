let electronModule = null;
try {
  electronModule = require('electron');
} catch (_) {
  electronModule = null;
}
const isElectronRuntime = Boolean(
  electronModule && typeof electronModule === 'object' && electronModule.app
);
const { app, BrowserWindow, WebContentsView, Menu, nativeImage, dialog, session, screen, ipcMain } = isElectronRuntime
  ? electronModule
  : {};
const path = require('path');
const os = require('os');
const fs = require('fs');

const KIOSK_BASE_WIDTH = 1080;
const KIOSK_BASE_HEIGHT = 1920;
const PARKING_HEADER_HEIGHT_PX = 68;
const DEFAULT_PARKING_IDLE_TIMEOUT_SEC = 60;
const PARKING_PARTITION = 'persist:parking';

const args = process.argv.slice(2);
const isWindowedArg = args.includes('--window');
const isKioskMode = args.includes('--kiosk') && !isWindowedArg;
const isOfficeTestMode = args.includes('--office-test') && isWindowedArg && !isKioskMode;
const isDevMode = args.includes('--dev');
const WINDOW_TITLE = isOfficeTestMode ? 'GOLFOS KIOSK [TEST · 가상VAN]' : 'GOLFOS KIOSK';

function computeMonitorFitMetrics(display, options) {
  const effectiveKioskMode =
    options && typeof options.isKioskMode === 'boolean' ? options.isKioskMode : isKioskMode;
  const fallbackBounds = { x: 0, y: 0, width: KIOSK_BASE_WIDTH, height: KIOSK_BASE_HEIGHT };
  const targetDisplay =
    display || (screen && typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null);
  const rawArea = targetDisplay
    ? (effectiveKioskMode ? targetDisplay.bounds : (targetDisplay.workArea || targetDisplay.bounds))
    : null;

  const safeX = rawArea && Number.isFinite(Number(rawArea.x)) ? Number(rawArea.x) : fallbackBounds.x;
  const safeY = rawArea && Number.isFinite(Number(rawArea.y)) ? Number(rawArea.y) : fallbackBounds.y;
  const safeW =
    rawArea && Number.isFinite(Number(rawArea.width)) && Number(rawArea.width) > 0
      ? Number(rawArea.width)
      : fallbackBounds.width;
  const safeH =
    rawArea && Number.isFinite(Number(rawArea.height)) && Number(rawArea.height) > 0
      ? Number(rawArea.height)
      : fallbackBounds.height;
  const area = { x: safeX, y: safeY, width: safeW, height: safeH };

  const availWidth = Math.max(360, effectiveKioskMode ? area.width : area.width - 32);
  const availHeight = Math.max(480, effectiveKioskMode ? area.height : area.height - 44);
  const rawScale = Math.min(1, availWidth / KIOSK_BASE_WIDTH, availHeight / KIOSK_BASE_HEIGHT);
  const scale = Math.max(0.25, Math.round(rawScale * 1000) / 1000);
  const isCompactMonitor = scale < 0.999;
  const contentWidth = isCompactMonitor ? Math.round(KIOSK_BASE_WIDTH * scale) : KIOSK_BASE_WIDTH;
  const contentHeight = isCompactMonitor ? Math.round(KIOSK_BASE_HEIGHT * scale) : KIOSK_BASE_HEIGHT;
  return { scale, isCompactMonitor, contentWidth, contentHeight, area };
}

function computeMonitorZoomFactor(contentW, contentH) {
  const w = Number(contentW);
  const h = Number(contentH);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return null;
  }
  const fitted = Math.min(
    1.5,
    Math.max(0.25, Math.min(w / KIOSK_BASE_WIDTH, h / KIOSK_BASE_HEIGHT))
  );
  return Math.round(fitted * 1000) / 1000;
}

function validateParkingPopupUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { valid: false, url: '', error: '주차할인 웹 URL이 지정되지 않았습니다.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) {
    return { valid: false, url: '', error: '유효한 주차할인 웹 URL을 입력해 주세요.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, url: '', error: 'http:// 또는 https:// 주소만 허용됩니다.' };
    }
    if (!parsed.hostname) {
      return { valid: false, url: '', error: '호스트명이 누락된 URL입니다.' };
    }
    return { valid: true, url: parsed.toString(), error: null };
  } catch (_) {
    return { valid: false, url: '', error: 'URL 형식이 올바르지 않습니다.' };
  }
}

function isIpv4OrIpv6Host(hostname) {
  const h = String(hostname || '').trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.includes(':')) return true;
  return false;
}

function isParkingNavigationAllowed(targetUrl, initialUrl) {
  const targetCheck = validateParkingPopupUrl(targetUrl);
  const initCheck = validateParkingPopupUrl(initialUrl);
  if (!targetCheck.valid || !initCheck.valid) return false;
  try {
    const target = new URL(targetCheck.url);
    const init = new URL(initCheck.url);
    const tHost = target.hostname.toLowerCase();
    const iHost = init.hostname.toLowerCase();
    if (tHost === iHost) return true;
    if (isIpv4OrIpv6Host(tHost) || isIpv4OrIpv6Host(iHost)) return false;
    const tLabels = tHost.split('.').filter(Boolean);
    const iLabels = iHost.split('.').filter(Boolean);
    if (tLabels.length >= 2 && iLabels.length >= 2) {
      const tTail = tLabels.slice(-2).join('.');
      const iTail = iLabels.slice(-2).join('.');
      return tTail === iTail;
    }
    return false;
  } catch (_) {
    return false;
  }
}

function sanitizeParkingPopupOptions(rawOptions) {
  const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
  const urlResult = validateParkingPopupUrl(opts.url);
  const rawTitle = typeof opts.title === 'string' ? opts.title.trim() : '';
  const rawIdle = Number(opts.idleTimeoutSec);
  const idleTimeoutSec =
    Number.isFinite(rawIdle) ? Math.max(15, Math.min(300, Math.round(rawIdle))) : DEFAULT_PARKING_IDLE_TIMEOUT_SEC;
  const rawW = Number(opts.widthPct);
  const widthPct = Number.isFinite(rawW) ? Math.max(50, Math.min(98, Math.round(rawW))) : 86;
  const rawH = Number(opts.heightPct);
  const heightPct = Number.isFinite(rawH) ? Math.max(45, Math.min(92, Math.round(rawH))) : 72;
  return {
    valid: urlResult.valid,
    error: urlResult.error,
    url: urlResult.url,
    title: (rawTitle || '주차 등록').slice(0, 20),
    idleTimeoutSec,
    widthPct,
    heightPct,
  };
}

function computeParkingPopupBounds(parentBounds, options) {
  const safeParent = parentBounds && typeof parentBounds === 'object' ? parentBounds : {};
  const px = Number.isFinite(Number(safeParent.x)) ? Number(safeParent.x) : 0;
  const py = Number.isFinite(Number(safeParent.y)) ? Number(safeParent.y) : 0;
  const pw = Number.isFinite(Number(safeParent.width)) && Number(safeParent.width) > 0
    ? Number(safeParent.width)
    : KIOSK_BASE_WIDTH;
  const ph = Number.isFinite(Number(safeParent.height)) && Number(safeParent.height) > 0
    ? Number(safeParent.height)
    : KIOSK_BASE_HEIGHT;

  const opts = options && typeof options === 'object' ? options : {};
  const wPct = Number.isFinite(Number(opts.widthPct)) ? Math.max(50, Math.min(98, Number(opts.widthPct))) : 86;
  const hPct = Number.isFinite(Number(opts.heightPct)) ? Math.max(45, Math.min(92, Number(opts.heightPct))) : 72;

  const maxW = Math.max(320, pw - 24);
  const maxH = Math.max(320, ph - 24);
  const width = Math.min(maxW, Math.max(Math.min(480, maxW), Math.round((pw * wPct) / 100)));
  const height = Math.min(maxH, Math.max(Math.min(420, maxH), Math.round((ph * hPct) / 100)));
  const x = Math.round(px + (pw - width) / 2);
  const y = Math.round(py + (ph - height) / 2);
  return { x, y, width, height };
}

module.exports = {
  KIOSK_BASE_WIDTH,
  KIOSK_BASE_HEIGHT,
  PARKING_HEADER_HEIGHT_PX,
  DEFAULT_PARKING_IDLE_TIMEOUT_SEC,
  PARKING_PARTITION,
  computeMonitorFitMetrics,
  computeMonitorZoomFactor,
  validateParkingPopupUrl,
  isParkingNavigationAllowed,
  sanitizeParkingPopupOptions,
  computeParkingPopupBounds,
};

if (!isElectronRuntime) {
  return;
}

// 1. 앱 이름 및 Windows 작업표시줄 AppUserModelID를 GOLFOS KIOSK로 고정
app.name = 'GOLFOS KIOSK';
if (typeof app.setName === 'function') {
  app.setName('GOLFOS KIOSK');
}
if (process.platform === 'win32') {
  app.setAppUserModelId('kr.co.segnet.golfos.kiosk');
}

// 2. 격리된 전용 KIOSK 프로필 디렉토리 지정 (단말 설정/세션/하드웨어 권한 영구 보존; --office-test 시 별도 격리 프로필 사용)
const userDataDir = isOfficeTestMode
  ? path.join(os.homedir(), '.golfos', 'kiosk_office_test_profile')
  : process.platform === 'win32'
    ? 'C:\\GolfOS\\kiosk_electron_profile'
    : path.join(os.homedir(), '.golfos', 'kiosk_electron_profile');
const kioskLogDir = process.platform === 'win32'
  ? 'C:\\GolfOS\\logs'
  : path.join(os.homedir(), '.golfos', 'logs');
const kioskLogFile = path.join(kioskLogDir, 'kiosk_runtime.log');
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024; // 5MB 자동 로테이션

try {
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(kioskLogDir, { recursive: true });
  app.setPath('userData', userDataDir);
} catch (_) {
  // 기본 경로 폴백
}

function appendKioskRuntimeLog(levelTag, message) {
  const line = `[${new Date().toISOString()}] [${levelTag}] ${String(message || '').replace(/\r?\n/g, ' ')}\n`;
  fs.promises
    .stat(kioskLogFile)
    .then((st) => {
      if (st.size > MAX_LOG_FILE_BYTES) {
        return fs.promises.rename(kioskLogFile, `${kioskLogFile}.1`).catch(() => {});
      }
    })
    .catch(() => {})
    .finally(() => {
      fs.promises.appendFile(kioskLogFile, line, 'utf8').catch(() => {});
    });
}


function readWindowsServerUrlFallback() {
  if (process.platform !== 'win32') return '';
  try {
    const raw = fs.readFileSync('C:\\GolfOS\\bin\\kiosk_server_url.txt', 'utf8').trim();
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      return raw;
    }
  } catch (_) {
    // ignore missing file
  }
  return '';
}

const urlArg = args.find((a) => a.startsWith('http://') || a.startsWith('https://'));
const TARGET_URL =
  urlArg ||
  process.env.KIOSK_APP_URL ||
  (isDevMode ? 'http://localhost:5179' : (readWindowsServerUrlFallback() || 'http://127.0.0.1:8000/kiosk'));

// 3. 무인 터치스크린 오작동 방지 및 2-Tier 사설 LAN 서버(192.168.x.x / Tailscale) ➔ 로컬 브릿지(127.0.0.1:8090/18080) PNA 차단 해제
app.commandLine.appendSwitch('overscroll-history-navigation', '0');
app.commandLine.appendSwitch(
  'disable-features',
  'Translate,BackForwardCache,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,PrivateNetworkAccessPermissionPrompt'
);
app.commandLine.appendSwitch('disable-pinch');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

try {
  const parsedOrigin = new URL(TARGET_URL).origin;
  const origins = Array.from(
    new Set([parsedOrigin, 'http://127.0.0.1:8000', 'http://localhost:5179'])
  );
  app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', origins.join(','));
} catch (_) {
  app.commandLine.appendSwitch(
    'unsafely-treat-insecure-origin-as-secure',
    'http://127.0.0.1:8000,http://localhost:5179'
  );
}

// 윈도우 10/11 고DPI(125%/150%) 블러 원천 차단 및 DirectWrite 안티앨리어싱 강제 (macOS Retina 과부하 방지를 위해 win32 전용)
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('high-dpi-support', '1');
  app.commandLine.appendSwitch('enable-font-antialiasing');
  app.commandLine.appendSwitch('enable-direct-write');
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
}

const iconPngPath = path.join(__dirname, 'icon.png');
const iconIcoPath = path.join(__dirname, 'icon.ico');
const windowIconPath = process.platform === 'win32' && fs.existsSync(iconIcoPath)
  ? iconIcoPath
  : iconPngPath;

let mainWindow = null;
let parkingWindow = null;
let parkingView = null;
let parkingIdleTimer = null;
let parkingRemainingSec = DEFAULT_PARKING_IDLE_TIMEOUT_SEC;
let parkingInitialTimeoutSec = DEFAULT_PARKING_IDLE_TIMEOUT_SEC;

function escapeHtmlBasic(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildParkingHeaderDataUrl(title, idleTimeoutSec) {
  const safeTitle = escapeHtmlBasic(title || '주차 등록');
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${safeTitle}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0;user-select:none;-webkit-touch-callout:none;}
    html,body{height:${PARKING_HEADER_HEIGHT_PX}px;overflow:hidden;background:#0f172a;color:#f8fafc;font-family:'Pretendard','Malgun Gothic',sans-serif;}
    .bar{height:${PARKING_HEADER_HEIGHT_PX}px;display:flex;align-items:center;justify-content:space-between;padding:0 18px;border-bottom:2px solid rgba(16,185,129,0.45);background:linear-gradient(90deg,#0f172a 0%,#1e293b 100%);}
    .left{display:flex;align-items:center;gap:12px;min-width:0;}
    .dot{width:12px;height:12px;border-radius:999px;background:#10b981;box-shadow:0 0 12px rgba(16,185,129,0.75);flex-shrink:0;}
    .title{font-size:20px;font-weight:900;letter-spacing:-0.4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .pill{padding:6px 12px;border-radius:999px;background:rgba(16,185,129,0.18);border:1px solid rgba(52,211,153,0.4);color:#6ee7b7;font-size:14px;font-weight:800;white-space:nowrap;}
    .actions{display:flex;align-items:center;gap:10px;flex-shrink:0;}
    button{height:44px;border-radius:12px;font-size:15px;font-weight:800;cursor:pointer;padding:0 16px;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.08);color:#e2e8f0;}
    button:active{transform:scale(0.97);}
    .close-btn{padding:0 24px;background:linear-gradient(135deg,#10b981 0%,#059669 100%);border:none;color:#ffffff;font-size:17px;box-shadow:0 4px 14px rgba(16,185,129,0.35);}
  </style></head><body oncontextmenu="return false">
  <div class="bar">
    <div class="left">
      <span class="dot"></span>
      <span class="title">${safeTitle}</span>
      <span id="countdown" class="pill">${idleTimeoutSec}초 후 자동 닫힘</span>
    </div>
    <div class="actions">
      <button type="button" id="btnBack">이전</button>
      <button type="button" id="btnReload">새로고침</button>
      <button type="button" id="btnClose" class="close-btn">✕ 닫기</button>
    </div>
  </div>
  <script>
    const api = window.golfosParkingHeader;
    document.getElementById('btnBack').addEventListener('click', () => api && api.back());
    document.getElementById('btnReload').addEventListener('click', () => api && api.reload());
    document.getElementById('btnClose').addEventListener('click', () => api && api.close());
    if (api && typeof api.onCountdownTick === 'function') {
      api.onCountdownTick((sec) => {
        const el = document.getElementById('countdown');
        if (el) el.textContent = sec + '초 후 자동 닫힘';
      });
    }
  </script></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function clearParkingIdleTimer() {
  if (parkingIdleTimer) {
    clearInterval(parkingIdleTimer);
    parkingIdleTimer = null;
  }
}

function resetParkingIdleCountdown() {
  parkingRemainingSec = parkingInitialTimeoutSec;
  if (parkingWindow && !parkingWindow.isDestroyed()) {
    try {
      parkingWindow.webContents.send('parking-header:tick', parkingRemainingSec);
    } catch (_) {
      // 무시
    }
  }
}

function closeParkingPopupWindow(reason = 'manual') {
  clearParkingIdleTimer();
  const win = parkingWindow;
  parkingWindow = null;
  parkingView = null;
  if (win && !win.isDestroyed()) {
    try {
      win.close();
    } catch (_) {
      try { win.destroy(); } catch (_2) {}
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.focus();
      mainWindow.webContents.send('kiosk:parking-popup-closed', { reason });
    } catch (_) {
      // 무시
    }
  }
}

function openParkingPopupWindow(rawOptions) {
  const opts = sanitizeParkingPopupOptions(rawOptions);
  if (!opts.valid) {
    return { ok: false, error: opts.error || '유효하지 않은 주차할인 URL입니다.' };
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: '키오스크 메인 창이 활성화되지 않았습니다.' };
  }

  closeParkingPopupWindow('reopen');

  const parentBounds = mainWindow.getBounds();
  const bounds = computeParkingPopupBounds(parentBounds, opts);
  parkingInitialTimeoutSec = opts.idleTimeoutSec;
  parkingRemainingSec = opts.idleTimeoutSec;

  const canUseWebContentsView = typeof WebContentsView === 'function';
  parkingWindow = new BrowserWindow({
    parent: mainWindow,
    modal: true,
    frame: !canUseWebContentsView,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    show: false,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    backgroundColor: '#0f172a',
    title: opts.title,
    webPreferences: canUseWebContentsView
      ? {
          preload: path.join(__dirname, 'parking_header_preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
        }
      : {
          partition: PARKING_PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
        },
  });

  const attachSecurityGuards = (wc) => {
    wc.setWindowOpenHandler(({ url }) => {
      if (isParkingNavigationAllowed(url, opts.url)) {
        wc.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, navUrl) => {
      if (!isParkingNavigationAllowed(navUrl, opts.url)) {
        event.preventDefault();
        appendKioskRuntimeLog('PARKING', `Blocked external navigation attempt: ${navUrl}`);
      } else {
        resetParkingIdleCountdown();
      }
    });
    wc.on('context-menu', (event) => {
      if (!isDevMode) event.preventDefault();
    });
    wc.on('before-input-event', (event, input) => {
      resetParkingIdleCountdown();
      const key = (input.key || '').toLowerCase();
      const ctrlOrCmd = input.control || input.meta;
      if (input.type === 'keyDown' && key === 'escape') {
        event.preventDefault();
        closeParkingPopupWindow('escape');
        return;
      }
      if (!isDevMode && (key === 'f5' || key === 'f12' || (input.alt && key === 'f4'))) {
        event.preventDefault();
        return;
      }
      if (ctrlOrCmd && ['n', 't', 'w', 'p', 's', 'u'].includes(key)) {
        event.preventDefault();
      }
    });
  };

  if (canUseWebContentsView) {
    parkingWindow.loadURL(buildParkingHeaderDataUrl(opts.title, opts.idleTimeoutSec)).catch(() => {});
    parkingView = new WebContentsView({
      webPreferences: {
        partition: PARKING_PARTITION,
        preload: path.join(__dirname, 'parking_view_preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    parkingWindow.contentView.addChildView(parkingView);
    const applyViewBounds = () => {
      if (!parkingWindow || parkingWindow.isDestroyed() || !parkingView) return;
      const [cw, ch] = parkingWindow.getContentSize();
      parkingView.setBounds({
        x: 0,
        y: PARKING_HEADER_HEIGHT_PX,
        width: Math.max(200, cw),
        height: Math.max(200, ch - PARKING_HEADER_HEIGHT_PX),
      });
    };
    applyViewBounds();
    parkingWindow.on('resize', applyViewBounds);
    attachSecurityGuards(parkingView.webContents);
    parkingView.webContents.loadURL(opts.url).catch((err) => {
      appendKioskRuntimeLog('PARKING', `Failed to load parking URL (${opts.url}): ${err?.message || err}`);
    });
  } else {
    attachSecurityGuards(parkingWindow.webContents);
    parkingWindow.loadURL(opts.url).catch((err) => {
      appendKioskRuntimeLog('PARKING', `Failed to load parking URL (${opts.url}): ${err?.message || err}`);
    });
  }

  parkingWindow.once('ready-to-show', () => {
    if (parkingWindow && !parkingWindow.isDestroyed()) {
      parkingWindow.show();
      parkingWindow.focus();
    }
  });

  parkingWindow.on('closed', () => {
    clearParkingIdleTimer();
    parkingWindow = null;
    parkingView = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.focus();
        mainWindow.webContents.send('kiosk:parking-popup-closed', { reason: 'closed' });
      } catch (_) {
        // 무시
      }
    }
  });

  clearParkingIdleTimer();
  parkingIdleTimer = setInterval(() => {
    parkingRemainingSec -= 1;
    if (parkingRemainingSec <= 0) {
      closeParkingPopupWindow('idle_timeout');
      return;
    }
    if (parkingWindow && !parkingWindow.isDestroyed()) {
      try {
        parkingWindow.webContents.send('parking-header:tick', parkingRemainingSec);
      } catch (_) {
        // 무시
      }
    }
  }, 1000);

  appendKioskRuntimeLog('PARKING', `Opened parking popup (${opts.url}, idle=${opts.idleTimeoutSec}s)`);
  return { ok: true, url: opts.url, idleTimeoutSec: opts.idleTimeoutSec };
}

function registerParkingIpcHandlers() {
  if (!ipcMain) return;

  ipcMain.handle('kiosk:open-parking-popup', (_event, options) => {
    return openParkingPopupWindow(options);
  });

  ipcMain.handle('kiosk:close-parking-popup', () => {
    closeParkingPopupWindow('ipc');
    return { ok: true };
  });

  ipcMain.handle('kiosk:clear-parking-session', async () => {
    try {
      const part = session.fromPartition(PARKING_PARTITION);
      await part.clearStorageData();
      appendKioskRuntimeLog('PARKING', 'Cleared persist:parking session storage.');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  ipcMain.on('parking-view:activity', () => {
    resetParkingIdleCountdown();
  });

  ipcMain.on('parking-header:action', (_event, action) => {
    resetParkingIdleCountdown();
    if (action === 'close') {
      closeParkingPopupWindow('header_close');
    } else if (action === 'back') {
      const targetWc = parkingView ? parkingView.webContents : (parkingWindow ? parkingWindow.webContents : null);
      if (targetWc && !targetWc.isDestroyed() && targetWc.navigationHistory && targetWc.navigationHistory.canGoBack()) {
        targetWc.navigationHistory.goBack();
      } else if (targetWc && !targetWc.isDestroyed() && typeof targetWc.canGoBack === 'function' && targetWc.canGoBack()) {
        targetWc.goBack();
      }
    } else if (action === 'reload') {
      const targetWc = parkingView ? parkingView.webContents : (parkingWindow ? parkingWindow.webContents : null);
      if (targetWc && !targetWc.isDestroyed()) {
        targetWc.reload();
      }
    }
  });
}

// 4. 단일 인스턴스 잠금 (바탕화면/하단 아이콘 중복 클릭 시 빈 창 생성 원천 차단 & 기존 창 포커스)
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// 5. 무인 키오스크 하드웨어 권한(카메라 안면인식/QR, WebSerial 영수증 프린터/스캐너, USB, HID) 보안 격리 승인
function isPrivateOrCgnatIpv4(host) {
  const parts = String(host || '').split('.');
  if (parts.length !== 4) return false;
  const nums = [];
  for (const p of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return false;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    nums.push(n);
  }
  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isTrustedKioskPermissionOrigin(rawUrl) {
  // Why(Fail-Closed): 빈 URL/미전달 오리진은 절대 자동 승인하지 않는다.
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'file:' || parsed.protocol === 'app:') return true;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = (parsed.hostname || '').toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
    if (host.endsWith('.segnet.co.kr') || host === 'segnet.co.kr' || host.endsWith('.golfos.co.kr') || host === 'golfos.co.kr') {
      return true;
    }
    // RFC 1918 사설 LAN 및 Tailscale(100.64.0.0/10) — 엄격 4옥텟 IPv4만 허용 (192.168.evil.com 등 호스트명 위장 차단)
    return isPrivateOrCgnatIpv4(host);
  } catch {
    return false;
  }
}

function configureKioskHardwarePermissions() {
  if (!session || !session.defaultSession) return;

  const ALLOWED_PERMISSIONS = new Set([
    'media',
    'mediaKeySystem',
    'serial',
    'usb',
    'hid',
    'notifications',
    'fullscreen',
    'pointerLock',
  ]);

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) {
      callback(false);
      return;
    }
    const reqUrl = (details && details.requestingUrl) || (webContents && webContents.getURL ? webContents.getURL() : '');
    if (!isTrustedKioskPermissionOrigin(reqUrl)) {
      callback(false);
      return;
    }
    if (permission === 'media') {
      // Why(Security): 키오스크 웹캠 내장 마이크(audio) 접근을 원천 거부하고 video 단독 요청만 허용한다.
      const mediaTypes = Array.isArray(details && details.mediaTypes) ? details.mediaTypes : [];
      const isVideoOnly = mediaTypes.length > 0 && mediaTypes.every((t) => t === 'video');
      callback(isVideoOnly);
      return;
    }
    callback(true);
  });

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) return false;
    const reqUrl = requestingOrigin || (webContents && webContents.getURL ? webContents.getURL() : '');
    if (!isTrustedKioskPermissionOrigin(reqUrl)) return false;
    if (permission === 'media') {
      return Boolean(details && details.mediaType === 'video');
    }
    return true;
  });

  session.defaultSession.setDevicePermissionHandler((details) => {
    if (['serial', 'usb', 'hid'].includes(details.deviceType)) {
      return true;
    }
    return false;
  });

  session.defaultSession.on('select-serial-port', (event, portList, _webContents, callback) => {
    event.preventDefault();
    if (portList && portList.length > 0) {
      callback(portList[0].portId);
    } else {
      callback('');
    }
  });
}

function buildKioskAppMenu() {
  // Windows/Linux 무인 키오스크 전체화면 모드에서는 Alt 키 누름 시 상단 메뉴바가 절대 노출되지 않도록 완전 제거
  if (isKioskMode && process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }

  const template = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: 'GOLFOS KIOSK',
            submenu: [
              { role: 'about', label: 'GOLFOS KIOSK 정보' },
              { type: 'separator' },
              { role: 'hide', label: 'GOLFOS KIOSK 가리기' },
              { role: 'hideOthers', label: '기타 가리기' },
              { role: 'unhide', label: '모두 보기' },
              { type: 'separator' },
              { role: 'quit', label: 'GOLFOS KIOSK 종료' },
            ],
          },
        ]
      : []),
    {
      label: '편집',
      submenu: [
        { role: 'undo', label: '실행 취소' },
        { role: 'redo', label: '다시 실행' },
        { type: 'separator' },
        { role: 'cut', label: '오려두기' },
        { role: 'copy', label: '복사하기' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '전체 선택' },
      ],
    },
    {
      label: '화면',
      submenu: [
        {
          label: '전체화면 전환',
          accelerator: 'F11',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.setFullScreen(!mainWindow.isFullScreen());
            }
          },
        },
        {
          label: '비상 새로고침 (엔지니어용)',
          accelerator: 'CommandOrControl+Shift+R',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.reloadIgnoringCache();
            }
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function createKioskWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  const primaryDisplay =
    screen && typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
  const fit = computeMonitorFitMetrics(primaryDisplay);
  const windowX = fit.isCompactMonitor && !isKioskMode
    ? Math.round(fit.area.x + (fit.area.width - fit.contentWidth) / 2)
    : undefined;
  const windowY = fit.isCompactMonitor && !isKioskMode
    ? Math.round(fit.area.y + Math.max(0, (fit.area.height - fit.contentHeight - 28) / 2))
    : undefined;

  mainWindow = new BrowserWindow({
    title: 'GOLFOS KIOSK',
    width: fit.contentWidth,
    height: fit.contentHeight,
    x: windowX,
    y: windowY,
    useContentSize: true,
    minWidth: fit.isCompactMonitor ? Math.min(360, fit.contentWidth) : 1024,
    minHeight: fit.isCompactMonitor ? Math.min(480, fit.contentHeight) : 768,
    backgroundColor: '#041B14',
    icon: fs.existsSync(windowIconPath) ? windowIconPath : undefined,
    autoHideMenuBar: true,
    kiosk: isKioskMode,
    fullscreen: isKioskMode,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: isDevMode,
    },
  });

  const applyMonitorZoomFit = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const [contentW, contentH] = mainWindow.getContentSize();
      const nextZoom = computeMonitorZoomFactor(contentW, contentH);
      if (nextZoom !== null) {
        mainWindow.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
        mainWindow.webContents.setZoomFactor(nextZoom);
      }
    } catch (_) {
      // 무시
    }
  };

  const applyOfficeTestMockVan = () => {
    if (!isOfficeTestMode || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents
      .executeJavaScript(
        `(() => {
          try {
            if (window.localStorage && window.localStorage.getItem('VAN_MOCK') !== 'true') {
              window.localStorage.setItem('VAN_MOCK', 'true');
              window.location.reload();
              return 'RELOADED_WITH_VAN_MOCK';
            }
            return 'VAN_MOCK_ALREADY_ON';
          } catch (_) {
            return 'SKIPPED';
          }
        })()`,
        true
      )
      .catch(() => {});
  };

  mainWindow.webContents.on('dom-ready', () => {
    applyMonitorZoomFit();
    applyOfficeTestMockVan();
  });
  mainWindow.webContents.on('did-finish-load', applyMonitorZoomFit);
  mainWindow.on('resize', applyMonitorZoomFit);

  if (isWindowedArg && !isKioskMode) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      const isReloadShortcut =
        input.type === 'keyDown' &&
        (input.key === 'F5' || ((input.meta || input.control) && input.key.toLowerCase() === 'r'));
      if (isReloadShortcut && mainWindow && !mainWindow.isDestroyed()) {
        event.preventDefault();
        mainWindow.webContents.reloadIgnoringCache();
      }
    });
  }

  // 창 제목 고정 (--office-test 시 테스트 배지 명시)
  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(WINDOW_TITLE);
    }
  });

  // 외부 팝업창이나 새 빈 브라우저 창이 절대 뜨지 않도록 원천 차단
  mainWindow.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  // 무인 터치스크린 0.5초 롱프레스 시 크로미움 기본 우클릭 컨텍스트 메뉴 노출 원천 차단
  mainWindow.webContents.on('context-menu', (event) => {
    if (!isDevMode) {
      event.preventDefault();
    }
  });

  // 브라우저 기본 새로고침(F5 / Ctrl+R / Cmd+R), 뒤로가기(Alt+Left / BrowserBack), 새 창(Ctrl+N), 탭 닫기(Ctrl+W) OS 레벨 2중 차단
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const key = (input.key || '').toLowerCase();
    const ctrlOrCmd = input.control || input.meta;

    // F11 전체화면 토글 지원
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      return;
    }

    // F12 / Cmd+Alt+I 개발자 도구 토글 지원 (개발 모드)
    if (isDevMode && input.type === 'keyDown' && (input.key === 'F12' || (ctrlOrCmd && input.alt && key === 'i'))) {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
      return;
    }

    // Ctrl+Shift+R 엔지니어 비상 리로드 허용 및 개발 모드 시 일반 새로고침(Ctrl+R / Cmd+R / F5) 허용
    if (ctrlOrCmd && key === 'r' && (isDevMode || input.shift)) {
      return;
    }

    if (!isDevMode) {
      if (key === 'f5' || key === 'browserback' || key === 'browserforward') {
        event.preventDefault();
        return;
      }
      if (input.alt && (key === 'arrowleft' || key === 'arrowright' || key === 'home')) {
        event.preventDefault();
        return;
      }
    }

    // 실수 새로고침 / 새 창 / 창 닫기 / 인쇄 / 소스보기 단축키 차단
    if (ctrlOrCmd && ['r', 'n', 't', 'w', 'p', 's', 'f', 'u', 'g'].includes(key)) {
      event.preventDefault();
    }
  });

  // 렌더러의 beforeunload(VAN 카드 단말기 승인 대기 중 보호 가드) 발생 시 확인 다이얼로그 표시
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['계속 진행 (창 유지)', '강제 종료'],
      defaultId: 0,
      cancelId: 0,
      title: 'GOLFOS KIOSK 결제 보호 가드',
      message: '현재 카드 단말기 승인 또는 배정 처리가 진행 중입니다.\n창을 닫으면 결제 오류가 발생할 수 있습니다. 계속 유지하시겠습니까?',
    });
    if (choice === 1) {
      event.preventDefault();
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!isKioskMode && !fit.isCompactMonitor) {
      mainWindow.maximize();
    }
    applyMonitorZoomFit();
    mainWindow.show();
    mainWindow.focus();
    if (isDevMode) {
      mainWindow.webContents.openDevTools();
    }
  });

  // 키오스크 감사 로그([LM_KIOSK_AUDIT_LOG]) 및 렌더러 경고/에러(level >= 2)를 비동기로 디스크(C:\GolfOS\logs\kiosk_runtime.log)에 보존
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const msgStr = String(message || '');
    if (msgStr.includes('[LM_KIOSK_AUDIT_LOG]')) {
      appendKioskRuntimeLog('AUDIT', msgStr);
    } else if (level >= 2) {
      const tag = level === 2 ? 'WARN' : 'ERROR';
      appendKioskRuntimeLog(tag, `${msgStr} (${sourceId || 'renderer'}:${line || 0})`);
    }
  });

  let loadRetryTimer = null;
  let crashReloadTimer = null;
  let loadRetryCount = 0;
  let crashTimestamps = [];

  const clearRecoveryTimers = () => {
    if (loadRetryTimer) {
      clearTimeout(loadRetryTimer);
      loadRetryTimer = null;
    }
    if (crashReloadTimer) {
      clearTimeout(crashReloadTimer);
      crashReloadTimer = null;
    }
  };

  const buildWaitingSplashDataUrl = (attempt, targetUrl) => {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>GOLFOS KIOSK</title>
      <style>
        *{box-sizing:border-box;margin:0;padding:0;user-select:none;-webkit-touch-callout:none;}
        body{background:#041B14;color:#F8FAFC;font-family:'Pretendard','Malgun Gothic',sans-serif;height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;padding:48px;}
        .box{max-width:680px;padding:48px 40px;border-radius:28px;background:rgba(255,255,255,0.05);border:1px solid rgba(16,185,129,0.28);}
        .badge{display:inline-block;padding:8px 18px;border-radius:999px;background:rgba(16,185,129,0.16);color:#34D399;font-size:15px;font-weight:800;letter-spacing:0.6px;margin-bottom:22px;}
        h1{font-size:30px;font-weight:900;margin-bottom:14px;line-height:1.35;}
        p{font-size:18px;color:#CBD5E1;line-height:1.6;font-weight:600;}
        .meta{margin-top:24px;font-size:14px;color:#94A3B8;font-family:monospace;}
      </style></head><body oncontextmenu="return false">
      <div class="box">
        <div class="badge">GOLFOS KIOSK AUTO-RECOVERY</div>
        <h1>매장 서버 연결 대기 중입니다</h1>
        <p>전원 투입 또는 서버 점검 직후 시스템을 준비하고 있습니다.<br/>서버 응답이 확인되는 즉시 자동으로 시작 화면으로 전환됩니다.</p>
        <div class="meta">재연결 시도 #${attempt} · ${String(targetUrl).replace(/[<>"']/g, '')}</div>
      </div></body></html>`;
    return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  };

  // [C-5] 아침 일괄 전원 ON 또는 서버 재기동 시 ERR_CONNECTION_REFUSED 영구 고착 방지 (3초 -> 5초 자동 재연결)
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame === false) return;
    if (errorCode === -3) return; // ERR_ABORTED 정상 취소 무시
    if (String(validatedURL || '').startsWith('data:text/html')) return;

    loadRetryCount += 1;
    const retryDelayMs = loadRetryCount <= 2 ? 3000 : 5000;
    appendKioskRuntimeLog(
      'RECOVERY',
      `Main frame load failed (code=${errorCode}, desc=${errorDescription}, attempt=${loadRetryCount}). Retrying ${TARGET_URL} in ${retryDelayMs}ms`
    );

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) {
        if (!isKioskMode && !fit.isCompactMonitor) mainWindow.maximize();
        applyMonitorZoomFit();
        mainWindow.show();
      }
      mainWindow.loadURL(buildWaitingSplashDataUrl(loadRetryCount, TARGET_URL)).catch(() => {});
    }

    if (loadRetryTimer) clearTimeout(loadRetryTimer);
    loadRetryTimer = setTimeout(() => {
      loadRetryTimer = null;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(TARGET_URL).catch(() => {});
      }
    }, retryDelayMs);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    applyMonitorZoomFit();
    const currentUrl = mainWindow.webContents.getURL() || '';
    if (!currentUrl.startsWith('data:text/html')) {
      if (loadRetryCount > 0) {
        appendKioskRuntimeLog('RECOVERY', `Connected to ${currentUrl} after ${loadRetryCount} retry attempt(s).`);
      }
      loadRetryCount = 0;
      if (loadRetryTimer) {
        clearTimeout(loadRetryTimer);
        loadRetryTimer = null;
      }
    }
  });

  // [C-5] 24/7 무인 가동 중 렌더러 OOM/GPU 비정상 종료(render-process-gone) 발생 시 자동 복구
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    const reason = details?.reason || 'unknown';
    appendKioskRuntimeLog('CRASH', `Renderer process gone: reason=${reason}, exitCode=${details?.exitCode}`);
    if (reason === 'clean-exit' || reason === 'killed') return;

    const now = Date.now();
    crashTimestamps = crashTimestamps.filter((ts) => now - ts < 60000);
    crashTimestamps.push(now);
    const delayMs = crashTimestamps.length > 4 ? 10000 : 1500;

    if (crashReloadTimer) clearTimeout(crashReloadTimer);
    crashReloadTimer = setTimeout(() => {
      crashReloadTimer = null;
      if (mainWindow && !mainWindow.isDestroyed()) {
        appendKioskRuntimeLog('RECOVERY', `Reloading TARGET_URL after renderer crash (${reason})`);
        mainWindow.loadURL(TARGET_URL).catch(() => {});
      }
    }, delayMs);
  });

  mainWindow.on('closed', () => {
    clearRecoveryTimers();
    mainWindow = null;
  });

  mainWindow.loadURL(TARGET_URL).catch(() => {});
  return mainWindow;
}

app.whenReady().then(() => {
  // macOS Dock 아이콘을 크롬이 아닌 GOLFOS KIOSK 전용 아이콘으로 즉시 설정
  if (process.platform === 'darwin' && app.dock && fs.existsSync(iconPngPath)) {
    try {
      const dockIcon = nativeImage.createFromPath(iconPngPath);
      if (!dockIcon.isEmpty()) {
        app.dock.setIcon(dockIcon);
      }
    } catch (_) {
      // 무시
    }
  }

  configureKioskHardwarePermissions();
  registerParkingIpcHandlers();
  buildKioskAppMenu();
  createKioskWindow();

  // macOS 하단 Dock 아이콘 클릭 시 빈 크롬창이 뜨지 않고 기존 KIOSK 창만 포커스
  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createKioskWindow();
    }
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
