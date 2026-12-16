import { useCallback, useEffect, useState } from 'react';
import type { OfflineMouthStyle, OfflineScreenConfig } from '../types';

export const OFFLINE_OVERLAY_DELAY_MS = 15_000;
export const OFFLINE_CONFIG_STORAGE_KEY = 'alexpress_offline_screen_config_v1';
const HEARTBEAT_INTERVAL_MS = 4_000;
const PROBE_TIMEOUT_MS = 3_500;

export const DEFAULT_OFFLINE_SCREEN_CONFIG: OfflineScreenConfig = {
  enabled: true,
  delaySeconds: 15,
  backgroundColor: '#D90036',
  textColor: '#FFFFFF',
  title: 'Por favor reconéctate a internet',
  subtitle: 'Llevas más de 15 segundos sin conexión. En cuanto vuelva el internet podrás continuar.',
  buttonText: 'Reintentar conexión',
  showSadMouth: true,
  mouthStyle: 'sad',
  showInternetXIcon: true,
  showRetryButton: true,
};

function sanitizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

export function normalizeOfflineScreenConfig(
  raw?: Partial<OfflineScreenConfig> | Record<string, unknown> | null
): OfflineScreenConfig {
  const src = (raw || {}) as Record<string, unknown>;

  const rawDelay =
    typeof src.delaySeconds === 'number'
      ? src.delaySeconds
      : typeof src.retraso_segundos === 'number'
        ? src.retraso_segundos
        : DEFAULT_OFFLINE_SCREEN_CONFIG.delaySeconds;
  const delaySeconds = Math.min(120, Math.max(5, Math.round(Number.isFinite(rawDelay) ? rawDelay : 15)));

  const enabled =
    typeof src.enabled === 'boolean'
      ? src.enabled
      : typeof src.habilitada === 'boolean'
        ? src.habilitada
        : DEFAULT_OFFLINE_SCREEN_CONFIG.enabled;

  const showSadMouth =
    typeof src.showSadMouth === 'boolean'
      ? src.showSadMouth
      : typeof src.mostrar_boca_triste === 'boolean'
        ? src.mostrar_boca_triste
        : DEFAULT_OFFLINE_SCREEN_CONFIG.showSadMouth;

  const rawMouthStyle =
    typeof src.mouthStyle === 'string'
      ? src.mouthStyle
      : typeof src.boca_estilo === 'string'
        ? src.boca_estilo
        : showSadMouth
          ? 'sad'
          : 'none';
  const mouthStyle: OfflineMouthStyle =
    rawMouthStyle === 'sad' || rawMouthStyle === 'neutral' || rawMouthStyle === 'none'
      ? rawMouthStyle
      : showSadMouth
        ? 'sad'
        : 'none';

  const rawTitle =
    typeof src.title === 'string'
      ? src.title
      : typeof src.titulo === 'string'
        ? src.titulo
        : '';
  const title = rawTitle.trim().slice(0, 140) || DEFAULT_OFFLINE_SCREEN_CONFIG.title;

  const rawSubtitle =
    typeof src.subtitle === 'string'
      ? src.subtitle
      : typeof src.subtitulo === 'string'
        ? src.subtitulo
        : DEFAULT_OFFLINE_SCREEN_CONFIG.subtitle;
  const subtitle = rawSubtitle.trim().slice(0, 280);

  const rawBtn =
    typeof src.buttonText === 'string'
      ? src.buttonText
      : typeof src.texto_boton === 'string'
        ? src.texto_boton
        : '';
  const buttonText = rawBtn.trim().slice(0, 60) || DEFAULT_OFFLINE_SCREEN_CONFIG.buttonText;

  return {
    enabled,
    delaySeconds,
    backgroundColor: sanitizeHexColor(
      src.backgroundColor ?? src.color_fondo,
      DEFAULT_OFFLINE_SCREEN_CONFIG.backgroundColor
    ),
    textColor: sanitizeHexColor(
      src.textColor ?? src.color_texto,
      DEFAULT_OFFLINE_SCREEN_CONFIG.textColor
    ),
    title,
    subtitle,
    buttonText,
    showSadMouth: mouthStyle !== 'none',
    mouthStyle,
    showInternetXIcon:
      typeof src.showInternetXIcon === 'boolean'
        ? src.showInternetXIcon
        : typeof src.mostrar_icono_internet_x === 'boolean'
          ? src.mostrar_icono_internet_x
          : DEFAULT_OFFLINE_SCREEN_CONFIG.showInternetXIcon,
    showRetryButton:
      typeof src.showRetryButton === 'boolean'
        ? src.showRetryButton
        : typeof src.mostrar_boton_reintentar === 'boolean'
          ? src.mostrar_boton_reintentar
          : DEFAULT_OFFLINE_SCREEN_CONFIG.showRetryButton,
    updatedByUid:
      typeof src.updatedByUid === 'string'
        ? src.updatedByUid
        : typeof src.updated_by === 'string'
          ? src.updated_by
          : undefined,
    updatedByName:
      typeof src.updatedByName === 'string'
        ? src.updatedByName
        : typeof src.updated_by_nombre === 'string'
          ? src.updated_by_nombre
          : undefined,
    updatedAt:
      typeof src.updatedAt === 'string'
        ? src.updatedAt
        : typeof src.updated_at === 'string'
          ? src.updated_at
          : undefined,
  };
}

export function readCachedOfflineScreenConfig(): OfflineScreenConfig {
  if (typeof localStorage === 'undefined') {
    return DEFAULT_OFFLINE_SCREEN_CONFIG;
  }
  try {
    const raw = localStorage.getItem(OFFLINE_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_OFFLINE_SCREEN_CONFIG;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return normalizeOfflineScreenConfig(parsed);
  } catch {
    return DEFAULT_OFFLINE_SCREEN_CONFIG;
  }
}

export function saveCachedOfflineScreenConfig(cfg: OfflineScreenConfig): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(OFFLINE_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota/private mode errors
  }
}

export interface OfflineTimerState {
  offlineSinceMs: number | null;
  showOfflineOverlay: boolean;
}

export function isOfflineThresholdReached(
  offlineSinceMs: number | null,
  nowMs: number,
  thresholdMs = OFFLINE_OVERLAY_DELAY_MS
): boolean {
  if (offlineSinceMs === null || !Number.isFinite(offlineSinceMs)) {
    return false;
  }
  return nowMs - offlineSinceMs >= thresholdMs;
}

export function computeOfflineTransition(
  prev: OfflineTimerState,
  isOnline: boolean,
  nowMs: number,
  thresholdMs = OFFLINE_OVERLAY_DELAY_MS
): OfflineTimerState {
  if (isOnline) {
    if (prev.offlineSinceMs === null && !prev.showOfflineOverlay) {
      return prev;
    }
    return {
      offlineSinceMs: null,
      showOfflineOverlay: false,
    };
  }

  const startedAt = prev.offlineSinceMs ?? nowMs;
  const thresholdReached = isOfflineThresholdReached(startedAt, nowMs, thresholdMs);
  if (prev.offlineSinceMs === startedAt && prev.showOfflineOverlay === thresholdReached) {
    return prev;
  }
  return {
    offlineSinceMs: startedAt,
    showOfflineOverlay: thresholdReached,
  };
}

export async function checkLiveInternetConnection(
  probeUrl = '/api/health',
  externalSignal?: AbortSignal
): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  if (typeof fetch !== 'function') {
    return typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  }

  const controller = new AbortController();
  const timeoutId =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
      : undefined;

  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    const separator = probeUrl.includes('?') ? '&' : '?';
    const response = await fetch(`${probeUrl}${separator}_netcheck=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    return response.status < 500 || response.ok;
  } catch {
    return false;
  } finally {
    if (timeoutId !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(timeoutId);
    }
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onAbort);
    }
  }
}

export function useDelayedOfflineStatus(
  probeUrl = '/api/health',
  thresholdMs = OFFLINE_OVERLAY_DELAY_MS,
  enabled = true
) {
  const [offlineState, setOfflineState] = useState<OfflineTimerState>(() => {
    const initialOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    return initialOnline
      ? { offlineSinceMs: null, showOfflineOverlay: false }
      : { offlineSinceMs: Date.now(), showOfflineOverlay: false };
  });
  const [retrying, setRetrying] = useState(false);

  const applyConnectivityResult = useCallback(
    (isOnline: boolean) => {
      setOfflineState((prev) => computeOfflineTransition(prev, isOnline, Date.now(), thresholdMs));
    },
    [thresholdMs]
  );

  useEffect(() => {
    if (!enabled) {
      setOfflineState({ offlineSinceMs: null, showOfflineOverlay: false });
    }
  }, [enabled]);

  // Schedule exact delay reveal while offlineSinceMs is active
  useEffect(() => {
    if (!enabled || offlineState.offlineSinceMs === null || offlineState.showOfflineOverlay) {
      return;
    }
    const elapsed = Date.now() - offlineState.offlineSinceMs;
    const remaining = Math.max(0, thresholdMs - elapsed);
    const timer = window.setTimeout(() => {
      setOfflineState((prev) => computeOfflineTransition(prev, false, Date.now(), thresholdMs));
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [enabled, offlineState.offlineSinceMs, offlineState.showOfflineOverlay, thresholdMs]);

  // Listen to browser/WebView online+offline events & run lightweight heartbeat
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    let active = true;
    let probeInFlight = false;

    const runProbe = async () => {
      if (!active || probeInFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      probeInFlight = true;
      try {
        const connected = await checkLiveInternetConnection(probeUrl);
        if (active) {
          applyConnectivityResult(connected);
        }
      } finally {
        probeInFlight = false;
      }
    };

    const handleOffline = () => {
      applyConnectivityResult(false);
    };

    const handleOnline = () => {
      applyConnectivityResult(true);
      void runProbe();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (navigator.onLine === false) {
          applyConnectivityResult(false);
        } else {
          void runProbe();
        }
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (navigator.onLine === false) {
      applyConnectivityResult(false);
    }

    const intervalId = window.setInterval(() => {
      void runProbe();
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      active = false;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(intervalId);
    };
  }, [applyConnectivityResult, enabled, probeUrl]);

  const retryConnectionNow = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      const connected = await checkLiveInternetConnection(probeUrl);
      applyConnectivityResult(connected);
    } finally {
      setRetrying(false);
    }
  }, [applyConnectivityResult, probeUrl, retrying]);

  return {
    isOfflineTooLong: enabled && offlineState.showOfflineOverlay,
    isTrackingOffline: enabled && offlineState.offlineSinceMs !== null,
    retrying,
    retryConnectionNow,
  };
}
