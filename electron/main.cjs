const { app, BrowserWindow, shell } = require('electron');
const path = require('path');

const TARGET_MODULE = process.env.ALEXPRESS_MODULE || 'compradores';
const REMOTE_URL = process.env.ALEXPRESS_APP_URL || '';

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    title: 'AlExpressVE — Plataforma Comercial Venezuela',
    icon: path.join(__dirname, '..', 'public', 'assets', 'aistudio', 'favicon_36039323.jpeg'),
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
    const separator = REMOTE_URL.includes('?') ? '&' : '?';
    void win.loadURL(`${REMOTE_URL}${separator}modulo=${encodeURIComponent(TARGET_MODULE)}`);
  } else {
    const indexPath = path.join(__dirname, '..', 'dist', 'index.html');
    void win.loadFile(indexPath, { query: { modulo: TARGET_MODULE } });
  }
}

app.whenReady().then(() => {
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
