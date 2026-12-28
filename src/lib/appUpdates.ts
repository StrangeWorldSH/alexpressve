declare const __AEV_BUILD_ID__: string;

const CHECK_INTERVAL_MS = 2 * 60 * 1000;
const MIN_IDLE_BEFORE_RELOAD_MS = 90 * 1000;
const LAST_ACTIVITY_KEY = 'aev_last_activity_v1';
let started = false;

function isNativePackagedRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  try {
    if (typeof cap?.isNativePlatform === 'function' && cap.isNativePlatform()) return true;
  } catch {
    // Fall through to protocol detection.
  }
  return ['capacitor:', 'file:', 'ionic:'].includes(window.location.protocol);
}

function hasActiveUserInput(): boolean {
  const active = document.activeElement;
  if (active instanceof HTMLElement && (
    active.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)
  )) return true;
  return Boolean(document.querySelector('dialog[open], [role="dialog"][data-update-block="true"]'));
}

function isSafeToReload(): boolean {
  if (document.visibilityState !== 'visible' || hasActiveUserInput()) return false;
  try {
    const lastActivity = Number(sessionStorage.getItem(LAST_ACTIVITY_KEY) || 0);
    return Date.now() - lastActivity >= MIN_IDLE_BEFORE_RELOAD_MS;
  } catch {
    return false;
  }
}

export function startAppUpdateMonitor(): void {
  if (started || typeof window === 'undefined' || typeof document === 'undefined') return;
  started = true;

  // A packaged Capacitor APK contains its own web bundle. A browser reload
  // cannot replace that bundle; native OTA updates require a dedicated provider.
  if (isNativePackagedRuntime() || !('fetch' in window)) return;

  const markActivity = () => {
    try { sessionStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now())); } catch { /* storage may be unavailable */ }
  };
  ['pointerdown', 'keydown', 'input', 'touchstart', 'submit'].forEach((eventName) =>
    window.addEventListener(eventName, markActivity, { passive: true, capture: true })
  );
  markActivity();

  let checking = false;
  let updateAvailable = false;
  const checkForUpdate = async () => {
    if (checking || document.visibilityState !== 'visible') return;
    checking = true;
    try {
      const base = import.meta.env.BASE_URL || './';
      const response = await fetch(new URL(`${base}version.json?check=${Date.now()}`, window.location.href), {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!response.ok) return;
      const remote = await response.json() as { version?: string };
      if (!remote.version || remote.version === __AEV_BUILD_ID__) return;
      updateAvailable = true;
      window.dispatchEvent(new CustomEvent('aev:update-available'));
      if (isSafeToReload()) {
        window.location.reload();
      }
    } catch {
      // Version checks are best-effort and must never interrupt normal use.
    } finally {
      checking = false;
    }
  };

  window.addEventListener('focus', () => { if (updateAvailable) void checkForUpdate(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  });
  window.setInterval(() => {
    if (updateAvailable && isSafeToReload()) {
      window.location.reload();
      return;
    }
    void checkForUpdate();
  }, CHECK_INTERVAL_MS);
  void checkForUpdate();
}
