const { app, BrowserWindow, ipcMain, session, shell, systemPreferences } = require('electron');
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

function readPackagedAppConfig() {
  try {
    const cfgPath = path.join(__dirname, 'app-config.json');
    if (fs.existsSync(cfgPath)) {
      return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
  } catch {
    // ignore malformed optional config
  }
  return {};
}

const APP_CONFIG = readPackagedAppConfig();
const TARGET_MODULE = process.env.ALEXPRESS_MODULE || APP_CONFIG.module || '';
const REMOTE_URL = process.env.ALEXPRESS_APP_URL || '';

function resolveWindowIconPath() {
  const pngIcon = path.join(__dirname, 'icon.png');
  if (fs.existsSync(pngIcon)) return pngIcon;
  return path.join(__dirname, '..', 'public', 'assets', 'aistudio', 'favicon_36039323.jpeg');
}

function getSystemPrivacyUri(permission) {
  if (process.platform === 'win32') {
    const map = {
      location: 'ms-settings:privacy-location',
      camera: 'ms-settings:privacy-webcam',
      microphone: 'ms-settings:privacy-microphone',
      notifications: 'ms-settings:notifications',
      storage: 'ms-settings:privacy-broadfilesystemaccess',
    };
    return map[permission] || 'ms-settings:privacy';
  }
  if (process.platform === 'darwin') {
    const map = {
      location: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices',
      camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
      microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
      notifications: 'x-apple.systempreferences:com.apple.preference.notifications',
    };
    return map[permission] || 'x-apple.systempreferences:com.apple.preference.security?Privacy';
  }
  return '';
}

function isAllowedRemoteUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const VALIDATED_REMOTE_URL = REMOTE_URL && isAllowedRemoteUrl(REMOTE_URL) ? REMOTE_URL : '';
const TRUSTED_REMOTE_ORIGIN = VALIDATED_REMOTE_URL ? new URL(VALIDATED_REMOTE_URL).origin : '';

const PACKAGED_INDEX_PATH = path.resolve(__dirname, '..', 'dist', 'index.html');

function isTrustedFileUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:' || parsed.hostname) return false;
    // Strip query/hash so packaged ?modulo=... loads remain trusted while blocking traversal.
    const cleanFileUrl = `file://${parsed.pathname}`;
    const candidatePath = path.resolve(fileURLToPath(cleanFileUrl));
    const canonicalExpected = fs.existsSync(PACKAGED_INDEX_PATH)
      ? fs.realpathSync(PACKAGED_INDEX_PATH)
      : PACKAGED_INDEX_PATH;
    const canonicalCandidate = fs.existsSync(candidatePath)
      ? fs.realpathSync(candidatePath)
      : candidatePath;
    if (process.platform === 'win32') {
      return canonicalCandidate.toLowerCase() === canonicalExpected.toLowerCase();
    }
    return canonicalCandidate === canonicalExpected;
  } catch {
    return false;
  }
}

function isTrustedSenderUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (rawUrl.startsWith('file://')) return isTrustedFileUrl(rawUrl);
  if (!TRUSTED_REMOTE_ORIGIN) return false;
  try {
    return new URL(rawUrl).origin === TRUSTED_REMOTE_ORIGIN;
  } catch {
    return false;
  }
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: 'AlExpressVE — Plataforma Comercial Venezuela',
    icon: resolveWindowIconPath(),
    backgroundColor: '#FEFCE8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedSenderUrl(targetUrl)) {
      event.preventDefault();
      if (targetUrl.startsWith('https://') || targetUrl.startsWith('http://')) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  if (VALIDATED_REMOTE_URL) {
    const modQuery = TARGET_MODULE ? `modulo=${encodeURIComponent(TARGET_MODULE)}` : '';
    const separator = VALIDATED_REMOTE_URL.includes('?') ? '&' : '?';
    void win.loadURL(modQuery ? `${VALIDATED_REMOTE_URL}${separator}${modQuery}` : VALIDATED_REMOTE_URL);
  } else {
    const indexPath = path.join(__dirname, '..', 'dist', 'index.html');
    if (TARGET_MODULE) {
      void win.loadFile(indexPath, { query: { modulo: TARGET_MODULE } });
    } else {
      void win.loadFile(indexPath);
    }
  }
}

app.whenReady().then(() => {
  const allowedPermissions = new Set([
    'geolocation',
    'media',
    'notifications',
    'fullscreen',
    'clipboard-sanitized-write',
  ]);

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (!allowedPermissions.has(permission)) return false;
    const senderUrl = requestingOrigin || webContents?.getURL() || '';
    return isTrustedSenderUrl(senderUrl);
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const senderUrl = details?.requestingUrl || webContents?.getURL() || '';
    callback(allowedPermissions.has(permission) && isTrustedSenderUrl(senderUrl));
  });

  ipcMain.handle('alexpress:request-desktop-permission', async (event, permission) => {
    const senderUrl = event.senderFrame?.url || event.sender?.getURL() || '';
    if (!isTrustedSenderUrl(senderUrl)) {
      return { granted: false, platform: process.platform };
    }
    if (process.platform === 'darwin' && (permission === 'camera' || permission === 'microphone')) {
      try {
        const ok = await systemPreferences.askForMediaAccess(permission);
        return { granted: Boolean(ok), platform: process.platform };
      } catch {
        return { granted: false, platform: process.platform };
      }
    }
    return { granted: true, platform: process.platform };
  });

  ipcMain.handle('alexpress:open-system-privacy', async (event, permission) => {
    const senderUrl = event.senderFrame?.url || event.sender?.getURL() || '';
    if (!isTrustedSenderUrl(senderUrl)) {
      return { opened: false, uri: '' };
    }
    const uri = getSystemPrivacyUri(String(permission || ''));
    if (!uri) {
      return { opened: false, uri: '' };
    }
    try {
      await shell.openExternal(uri);
      return { opened: true, uri };
    } catch {
      return { opened: false, uri };
    }
  });

  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
