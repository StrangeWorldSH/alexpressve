export interface DeviceContext {
  isAndroid: boolean;
  isIOS: boolean;
  isMobile: boolean;
  isWindows: boolean;
  isInAppBrowser: boolean;
  isEmbeddedIframe: boolean;
  platformLabel: string;
  deviceName: string;
}

export function detectDeviceContext(): DeviceContext {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isMobile = isAndroid || isIOS || /Mobi|Mobile/i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const isMac = /Macintosh|Mac OS X/i.test(ua);
  const isInAppBrowser =
    /(FBAN|FBAV|Instagram|Line\/|MicroMessenger|Twitter|TikTok|Snapchat|;\s*wv\)|WhatsApp)/i.test(ua);
  const isEmbeddedIframe =
    typeof window !== 'undefined' && (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Safari\//.test(ua) && !/Chrome\//.test(ua)
            ? 'Safari'
            : 'Navegador';

  const platformLabel = isAndroid
    ? 'Android'
    : isIOS
      ? 'iPhone / iOS'
      : isWindows
        ? 'Windows'
        : isMac
          ? 'macOS'
          : 'Escritorio';

  return {
    isAndroid,
    isIOS,
    isMobile,
    isWindows,
    isInAppBrowser,
    isEmbeddedIframe,
    platformLabel,
    deviceName: `${browser} · ${platformLabel}`,
  };
}

export type AppPermissionKey =
  | 'location'
  | 'camera'
  | 'notifications'
  | 'microphone'
  | 'storage';

export type AppPermissionStatus =
  | 'granted'
  | 'prompt'
  | 'denied'
  | 'unsupported'
  | 'unknown';

export type AppPermissionsSnapshot = Record<AppPermissionKey, AppPermissionStatus>;

export type RuntimePlatformKind = 'apk' | 'exe' | 'web';

export interface OpenAppSettingsResult {
  openedNativeSettings: boolean;
  packageName: string;
  targetScreen: 'application_details' | 'app_permissions' | 'system_privacy' | 'web_guide';
  requestedPermission?: AppPermissionKey;
  message: string;
}

export interface AppPermissionsModalRequest {
  focusPermission?: AppPermissionKey;
  title?: string;
  description?: string;
  autoJumpToActivationList?: boolean;
}

const ALEXPRESS_ANDROID_PACKAGE = 'com.alexpressve.app';

interface ElectronDesktopBridge {
  isElectron?: boolean;
  platform?: string;
  module?: string;
  apiBaseUrl?: string;
  requestDesktopPermission?: (permission: AppPermissionKey) => Promise<{ granted?: boolean; platform?: string }>;
  openSystemPrivacySettings?: (permission?: AppPermissionKey) => Promise<{ opened?: boolean; uri?: string }>;
}

function getElectronDesktopBridge(): ElectronDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { __ALEXPRESS_DESKTOP__?: ElectronDesktopBridge }).__ALEXPRESS_DESKTOP__ || null;
}

export function isElectronDesktopApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (getElectronDesktopBridge()?.isElectron || getElectronDesktopBridge()?.platform) {
    return true;
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return /Electron/i.test(ua);
}

export function getRuntimePlatformKind(): RuntimePlatformKind {
  if (isCapacitorNativeApp()) return 'apk';
  if (isElectronDesktopApp()) return 'exe';
  return 'web';
}

interface CapacitorGlobalLike {
  Plugins?: {
    Geolocation?: {
      checkPermissions?: () => Promise<{ location?: string; coarseLocation?: string }>;
      requestPermissions?: () => Promise<{ location?: string; coarseLocation?: string }>;
      getCurrentPosition?: (options?: {
        enableHighAccuracy?: boolean;
        timeout?: number;
        maximumAge?: number;
      }) => Promise<{ coords?: { latitude: number; longitude: number } }>;
    };
    Camera?: {
      checkPermissions?: () => Promise<{ camera?: string; photos?: string }>;
      requestPermissions?: () => Promise<{ camera?: string; photos?: string }>;
    };
    AlExpressSettings?: {
      openAppSettings?: (options?: { permission?: AppPermissionKey }) => Promise<{
        opened?: boolean;
        screen?: string;
        packageName?: string;
        permission?: string;
      }>;
      openAppPermissions?: (options?: { permission?: AppPermissionKey }) => Promise<{
        opened?: boolean;
        screen?: string;
        packageName?: string;
        permission?: string;
      }>;
      checkAppPermissions?: () => Promise<Partial<Record<AppPermissionKey, string>>>;
      showLocalNotification?: (options: {
        title: string;
        body: string;
        channelId?: string;
      }) => Promise<{ shown?: boolean }>;
    };
    PushNotifications?: {
      checkPermissions?: () => Promise<{ receive?: string }>;
      requestPermissions?: () => Promise<{ receive?: string }>;
      register?: () => Promise<void>;
      addListener?: (
        eventName: 'registration' | 'registrationError' | 'pushNotificationReceived',
        listenerFunc: (data: { value?: string; title?: string; body?: string }) => void
      ) => Promise<{ remove: () => Promise<void> }>;
    };
    App?: {
      addListener?: (
        eventName: 'appStateChange',
        listenerFunc: (state: { isActive: boolean }) => void
      ) => Promise<{ remove: () => Promise<void> }>;
    };
    AlExpressBiometric?: {
      isAvailable?: () => Promise<{ available?: boolean }>;
      authenticate?: (options?: { reason?: string }) => Promise<{ success?: boolean; reason?: string }>;
    };
  };
  isNativePlatform?: () => boolean;
}

function getCapacitorGlobal(): CapacitorGlobalLike | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as { Capacitor?: CapacitorGlobalLike }).Capacitor) || null;
}

export function isCapacitorNativeApp(): boolean {
  const cap = getCapacitorGlobal();
  if (!cap) return false;
  if (typeof cap.isNativePlatform === 'function') {
    try {
      return cap.isNativePlatform();
    } catch {
      return false;
    }
  }
  return typeof window !== 'undefined' && window.location.protocol === 'capacitor:';
}

export async function isNativeBiometricAvailable(): Promise<boolean> {
  if (!isCapacitorNativeApp()) return false;
  const plugin = getCapacitorGlobal()?.Plugins?.AlExpressBiometric;
  if (!plugin?.isAvailable) return false;
  try {
    const result = await plugin.isAvailable();
    return result?.available === true;
  } catch {
    return false;
  }
}

export async function authenticateNativeBiometric(): Promise<boolean> {
  if (!isCapacitorNativeApp()) return false;
  const plugin = getCapacitorGlobal()?.Plugins?.AlExpressBiometric;
  if (!plugin?.authenticate) return false;
  try {
    const result = await plugin.authenticate({
      reason: 'Confirma tu identidad para abrir AlExpressVE.',
    });
    return result?.success === true;
  } catch {
    return false;
  }
}

export function subscribeCapacitorAppPause(onPause: () => void): () => void {
  if (!isCapacitorNativeApp()) return () => undefined;
  const appPlugin = getCapacitorGlobal()?.Plugins?.App;
  let handlePromise: Promise<{ remove: () => Promise<void> }> | null = null;
  let removed = false;

  if (appPlugin?.addListener) {
    handlePromise = appPlugin
      .addListener('appStateChange', (state) => {
        if (!state?.isActive && !removed) onPause();
      })
      .catch(() => ({ remove: async () => undefined }));
  }

  const onVisibility = () => {
    if (document.visibilityState === 'hidden' && !removed) onPause();
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  return () => {
    removed = true;
    if (handlePromise) {
      void handlePromise.then((handle) => handle.remove()).catch(() => undefined);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
  };
}

function normalizePermStatus(raw: unknown): AppPermissionStatus {
  const s = String(raw || '').toLowerCase();
  if (s === 'granted') return 'granted';
  if (s === 'denied') return 'denied';
  if (s === 'prompt' || s === 'prompt-with-rationale' || s === 'default') return 'prompt';
  if (s === 'unsupported') return 'unsupported';
  return 'unknown';
}

export async function requestNativeLocationPermissionIfAvailable(): Promise<boolean> {
  const geo = getCapacitorGlobal()?.Plugins?.Geolocation;
  if (!geo?.requestPermissions) return false;
  try {
    const res = await geo.requestPermissions();
    return res?.location === 'granted' || res?.coarseLocation === 'granted';
  } catch {
    return false;
  }
}

export async function getNativeLocationIfAvailable(): Promise<{ latitude: number; longitude: number } | null> {
  const geo = getCapacitorGlobal()?.Plugins?.Geolocation;
  if (!geo?.getCurrentPosition) return null;
  try {
    const pos = await geo.getCurrentPosition({
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 0,
    });
    if (
      pos?.coords &&
      typeof pos.coords.latitude === 'number' &&
      typeof pos.coords.longitude === 'number'
    ) {
      return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
    }
  } catch {
    // Fall back to standard navigator.geolocation
  }
  return null;
}

export async function requestNativeCameraPermissionIfAvailable(): Promise<void> {
  const cam = getCapacitorGlobal()?.Plugins?.Camera;
  if (!cam?.requestPermissions) return;
  try {
    await cam.requestPermissions();
  } catch {
    // Let getUserMedia handle standard fallback messaging
  }
}

async function queryBrowserPermission(name: string): Promise<AppPermissionStatus> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unknown';
  }
  try {
    const res = await navigator.permissions.query({ name: name as PermissionName });
    return normalizePermStatus(res.state);
  } catch {
    return 'unknown';
  }
}

export async function checkAllAppPermissions(): Promise<AppPermissionsSnapshot> {
  const snapshot: AppPermissionsSnapshot = {
    location: 'unknown',
    camera: 'unknown',
    notifications: 'unknown',
    microphone: 'unknown',
    storage: isCapacitorNativeApp() ? 'prompt' : 'granted',
  };

  const cap = getCapacitorGlobal();
  const nativeSettings = cap?.Plugins?.AlExpressSettings;
  if (nativeSettings?.checkAppPermissions) {
    try {
      const nativeRes = await nativeSettings.checkAppPermissions();
      if (nativeRes) {
        snapshot.location = normalizePermStatus(nativeRes.location);
        snapshot.camera = normalizePermStatus(nativeRes.camera);
        snapshot.notifications = normalizePermStatus(nativeRes.notifications);
        snapshot.microphone = normalizePermStatus(nativeRes.microphone);
        snapshot.storage = normalizePermStatus(nativeRes.storage);
        return snapshot;
      }
    } catch {
      // Fallback to Capacitor/browser APIs
    }
  }

  const geoPlugin = cap?.Plugins?.Geolocation;
  if (geoPlugin?.checkPermissions) {
    try {
      const g = await geoPlugin.checkPermissions();
      snapshot.location = normalizePermStatus(g?.location || g?.coarseLocation);
    } catch {
      // ignore
    }
  }
  if (snapshot.location === 'unknown') {
    if (typeof navigator !== 'undefined' && !('geolocation' in navigator)) {
      snapshot.location = 'unsupported';
    } else {
      snapshot.location = await queryBrowserPermission('geolocation');
    }
  }

  const camPlugin = cap?.Plugins?.Camera;
  if (camPlugin?.checkPermissions) {
    try {
      const c = await camPlugin.checkPermissions();
      snapshot.camera = normalizePermStatus(c?.camera);
      if (c?.photos) {
        snapshot.storage = normalizePermStatus(c.photos);
      }
    } catch {
      // ignore
    }
  }
  if (snapshot.camera === 'unknown') {
    snapshot.camera = await queryBrowserPermission('camera');
  }

  snapshot.microphone = await queryBrowserPermission('microphone');

  const pushPlugin = cap?.Plugins?.PushNotifications;
  if (pushPlugin?.checkPermissions) {
    try {
      const p = await pushPlugin.checkPermissions();
      snapshot.notifications = normalizePermStatus(p?.receive);
    } catch {
      // Fall back to Notification API
    }
  }
  if (snapshot.notifications === 'unknown') {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        snapshot.notifications = normalizePermStatus(Notification.permission);
      } catch {
        snapshot.notifications = 'unknown';
      }
    } else {
      snapshot.notifications = 'unsupported';
    }
  }

  return snapshot;
}

const PERMISSION_DISPLAY_LABELS: Record<AppPermissionKey, string> = {
  location: 'Ubicación',
  camera: 'Cámara',
  notifications: 'Notificaciones',
  microphone: 'Micrófono',
  storage: 'Fotos y videos / Almacenamiento',
};

export async function requestSinglePermissionRuntime(
  key: AppPermissionKey
): Promise<AppPermissionStatus> {
  const cap = getCapacitorGlobal();
  const desktopBridge = getElectronDesktopBridge();

  if (desktopBridge?.requestDesktopPermission) {
    try {
      const desktopRes = await desktopBridge.requestDesktopPermission(key);
      if (desktopRes && desktopRes.granted === false) {
        return 'denied';
      }
    } catch {
      // Continue to Chromium Web API request
    }
  }

  if (key === 'location') {
    if (cap?.Plugins?.Geolocation?.requestPermissions) {
      const granted = await requestNativeLocationPermissionIfAvailable();
      if (granted) return 'granted';
    }
    if (typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      return await new Promise<AppPermissionStatus>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          () => resolve('granted'),
          (err) => resolve(err.code === err.PERMISSION_DENIED ? 'denied' : 'prompt'),
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
        );
      });
    }
    return 'unsupported';
  }

  if (key === 'camera') {
    await requestNativeCameraPermissionIfAvailable();
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        stream.getTracks().forEach((t) => t.stop());
        return 'granted';
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        return name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'denied' : 'prompt';
      }
    }
    return 'unsupported';
  }

  if (key === 'microphone') {
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        stream.getTracks().forEach((t) => t.stop());
        return 'granted';
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        return name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'denied' : 'prompt';
      }
    }
    return 'unsupported';
  }

  if (key === 'notifications') {
    const pushPlugin = cap?.Plugins?.PushNotifications;
    if (pushPlugin?.requestPermissions) {
      try {
        const res = await pushPlugin.requestPermissions();
        const status = normalizePermStatus(res?.receive);
        if (status === 'granted') {
          await pushPlugin.register?.().catch(() => undefined);
          return 'granted';
        }
        return status;
      } catch {
        // Fall through to web Notification API
      }
    }
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const res = await Notification.requestPermission();
        return normalizePermStatus(res);
      } catch {
        return 'denied';
      }
    }
    return 'unsupported';
  }

  if (key === 'storage') {
    if (cap?.Plugins?.Camera?.requestPermissions) {
      try {
        const c = await cap.Plugins.Camera.requestPermissions();
        return normalizePermStatus(c?.photos || 'granted');
      } catch {
        return 'prompt';
      }
    }
    return 'granted';
  }

  return 'unknown';
}

export async function openAppSettingsForPermissions(
  preferPermissionsScreen = false,
  focusPermission?: AppPermissionKey
): Promise<OpenAppSettingsResult> {
  const cap = getCapacitorGlobal();
  const plugin = cap?.Plugins?.AlExpressSettings;
  const permLabel = focusPermission ? PERMISSION_DISPLAY_LABELS[focusPermission] : 'los permisos solicitados';

  if (plugin) {
    try {
      const payload = focusPermission ? { permission: focusPermission } : undefined;
      const res =
        preferPermissionsScreen && plugin.openAppPermissions
          ? await plugin.openAppPermissions(payload)
          : plugin.openAppSettings
            ? await plugin.openAppSettings(payload)
            : await plugin.openAppPermissions?.(payload);

      if (res?.opened) {
        return {
          openedNativeSettings: true,
          packageName: res.packageName || ALEXPRESS_ANDROID_PACKAGE,
          targetScreen:
            res.screen === 'app_permissions' ? 'app_permissions' : 'application_details',
          requestedPermission: focusPermission,
          message: `Se abrió Ajustes → Aplicaciones → AlExpressVE en tu dispositivo Android. Activa "${permLabel}" en Permisos y regresa a la app.`,
        };
      }
    } catch {
      // Fall through to structured guidance
    }
  }

  const desktopBridge = getElectronDesktopBridge();
  if (desktopBridge?.openSystemPrivacySettings) {
    try {
      const sysRes = await desktopBridge.openSystemPrivacySettings(focusPermission);
      if (sysRes?.opened) {
        return {
          openedNativeSettings: true,
          packageName: 'AlExpressVE.exe',
          targetScreen: 'system_privacy',
          requestedPermission: focusPermission,
          message: `Se abrió la configuración de Privacidad del sistema para "${permLabel}". Actívalo y regresa a AlExpressVE.`,
        };
      }
    } catch {
      // Fall through to structured guidance
    }
  }

  const kind = getRuntimePlatformKind();
  return {
    openedNativeSettings: false,
    packageName: ALEXPRESS_ANDROID_PACKAGE,
    targetScreen: kind === 'exe' ? 'system_privacy' : 'web_guide',
    requestedPermission: focusPermission,
    message:
      kind === 'apk'
        ? `Abre Ajustes → Aplicaciones → AlExpressVE → Permisos → ${permLabel} en tu teléfono para activarlo.`
        : kind === 'exe'
          ? `AlExpressVE (.exe) intentó activar "${permLabel}" directamente. Si Windows lo mantiene bloqueado, revisa Privacidad del sistema.`
          : `Activa "${permLabel}" directamente en el aviso de tu navegador o desde el ícono de candado/configuración junto a la barra de direcciones.`,
  };
}

export function subscribeCapacitorAppResume(onResume: () => void): () => void {
  const appPlugin = getCapacitorGlobal()?.Plugins?.App;
  let handlePromise: Promise<{ remove: () => Promise<void> }> | null = null;
  let removed = false;

  if (appPlugin?.addListener) {
    handlePromise = appPlugin
      .addListener('appStateChange', (state) => {
        if (state?.isActive && !removed) {
          onResume();
        }
      })
      .catch(() => ({ remove: async () => undefined }));
  }

  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      onResume();
    }
  };
  const onFocus = () => {
    onResume();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onFocus);
  }

  return () => {
    removed = true;
    if (handlePromise) {
      void handlePromise.then((h) => h.remove()).catch(() => undefined);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onFocus);
    }
  };
}

const APP_PERMISSIONS_MODAL_EVENT = 'aev:open-permissions-modal';

export function openAppPermissionsPrompt(request: AppPermissionsModalRequest = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<AppPermissionsModalRequest>(APP_PERMISSIONS_MODAL_EVENT, {
      detail: request,
    })
  );
}

export function subscribeAppPermissionsPrompt(
  listener: (request: AppPermissionsModalRequest) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (ev: Event) => {
    const custom = ev as CustomEvent<AppPermissionsModalRequest>;
    listener(custom.detail || {});
  };
  window.addEventListener(APP_PERMISSIONS_MODAL_EVENT, handler);
  return () => window.removeEventListener(APP_PERMISSIONS_MODAL_EVENT, handler);
}

export function showNativeLocalNotificationIfAvailable(title: string, body: string): boolean {
  const plugin = getCapacitorGlobal()?.Plugins?.AlExpressSettings;
  if (!plugin?.showLocalNotification) return false;
  try {
    void plugin.showLocalNotification({
      title,
      body,
      channelId: 'alexpressve_alerts',
    });
    return true;
  } catch {
    return false;
  }
}

export async function checkNativePushNotificationStatus(): Promise<AppPermissionStatus> {
  const cap = getCapacitorGlobal();
  const pushPlugin = cap?.Plugins?.PushNotifications;
  if (pushPlugin?.checkPermissions) {
    try {
      const p = await pushPlugin.checkPermissions();
      return normalizePermStatus(p?.receive);
    } catch {
      // ignore
    }
  }
  const settingsPlugin = cap?.Plugins?.AlExpressSettings;
  if (settingsPlugin?.checkAppPermissions) {
    try {
      const res = await settingsPlugin.checkAppPermissions();
      return normalizePermStatus(res?.notifications);
    } catch {
      // ignore
    }
  }
  return 'unknown';
}

export async function registerNativePushNotificationsIfAvailable(
  onToken?: (token: string) => void
): Promise<void> {
  const pushPlugin = getCapacitorGlobal()?.Plugins?.PushNotifications;
  if (!pushPlugin?.requestPermissions || !pushPlugin?.register) return;
  try {
    const current = await pushPlugin.checkPermissions?.().catch(() => undefined);
    let receive = current?.receive;
    if (receive !== 'granted') {
      const req = await pushPlugin.requestPermissions();
      receive = req?.receive;
    }
    if (receive !== 'granted') return;

    if (pushPlugin.addListener) {
      void pushPlugin
        .addListener('registration', (tokenData) => {
          const token = tokenData?.value?.trim();
          if (token) {
            try {
              localStorage.setItem('aev_fcm_token', token);
            } catch {
              // ignore storage error
            }
            onToken?.(token);
          }
        })
        .catch(() => undefined);

      void pushPlugin
        .addListener('pushNotificationReceived', (notif) => {
          if (notif?.title || notif?.body) {
            showNativeLocalNotificationIfAvailable(
              notif.title || 'AlExpressVE',
              notif.body || 'Tienes una nueva actualización.'
            );
          }
        })
        .catch(() => undefined);
    }

    await pushPlugin.register();
  } catch {
    // Non-fatal if native plugin is absent
  }
}
