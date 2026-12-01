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
