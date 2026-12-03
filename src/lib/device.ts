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
      requestPermissions?: () => Promise<{ camera?: string }>;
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
