export interface DeviceContext {
  isAndroid: boolean;
  isWindows: boolean;
  platformLabel: string;
  deviceName: string;
}

export function detectDeviceContext(): DeviceContext {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isAndroid = /Android/i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isMac = /Macintosh|Mac OS X/i.test(ua);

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
    : isWindows
      ? 'Windows'
      : isIOS
        ? 'iOS'
        : isMac
          ? 'macOS'
          : 'Escritorio';

  return {
    isAndroid,
    isWindows,
    platformLabel,
    deviceName: `${browser} · ${platformLabel}`,
  };
}
