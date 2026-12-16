import { useCallback, useEffect, useState } from 'react';

export const OFFLINE_OVERLAY_DELAY_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 4_000;
const PROBE_TIMEOUT_MS = 3_500;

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
  thresholdMs = OFFLINE_OVERLAY_DELAY_MS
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

  // Schedule exact 15s reveal while offlineSinceMs is active
  useEffect(() => {
    if (offlineState.offlineSinceMs === null || offlineState.showOfflineOverlay) {
      return;
    }
    const elapsed = Date.now() - offlineState.offlineSinceMs;
    const remaining = Math.max(0, thresholdMs - elapsed);
    const timer = window.setTimeout(() => {
      setOfflineState((prev) => computeOfflineTransition(prev, false, Date.now(), thresholdMs));
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [offlineState.offlineSinceMs, offlineState.showOfflineOverlay, thresholdMs]);

  // Listen to browser/WebView online+offline events & run lightweight heartbeat
  useEffect(() => {
    if (typeof window === 'undefined') return;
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
  }, [applyConnectivityResult, probeUrl]);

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
    isOfflineTooLong: offlineState.showOfflineOverlay,
    isTrackingOffline: offlineState.offlineSinceMs !== null,
    retrying,
    retryConnectionNow,
  };
}
