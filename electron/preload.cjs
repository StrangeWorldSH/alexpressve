const { contextBridge, ipcRenderer } = require('electron');
const fs = require('fs');
const path = require('path');

let appConfig = {};
try {
  const cfgPath = path.join(__dirname, 'app-config.json');
  if (fs.existsSync(cfgPath)) {
    appConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  }
} catch {
  appConfig = {};
}

contextBridge.exposeInMainWorld('__ALEXPRESS_DESKTOP__', {
  isElectron: true,
  platform: process.platform,
  module: process.env.ALEXPRESS_MODULE || appConfig.module || '',
  apiBaseUrl: process.env.ALEXPRESS_API_URL || appConfig.apiBaseUrl || '',
  requestDesktopPermission: (permission) =>
    ipcRenderer.invoke('alexpress:request-desktop-permission', permission),
  openSystemPrivacySettings: (permission) =>
    ipcRenderer.invoke('alexpress:open-system-privacy', permission),
});
