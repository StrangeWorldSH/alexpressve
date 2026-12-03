const { app, BrowserWindow, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');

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

  if (REMOTE_URL) {
    const modQuery = TARGET_MODULE ? `modulo=${encodeURIComponent(TARGET_MODULE)}` : '';
    const separator = REMOTE_URL.includes('?') ? '&' : '?';
    void win.loadURL(modQuery ? `${REMOTE_URL}${separator}${modQuery}` : REMOTE_URL);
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

  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return allowedPermissions.has(permission);
  });

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowedPermissions.has(permission));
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
