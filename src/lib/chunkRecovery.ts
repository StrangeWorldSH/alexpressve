const CHUNK_RECOVERY_KEY = 'aev_chunk_recovery_attempt_v1';
const RECOVERY_COOLDOWN_MS = 10 * 60 * 1000;

export function isChunkLoadError(message: string): boolean {
  const value = message.toLowerCase();
  return value.includes('failed to fetch dynamically imported module') ||
    value.includes('error loading dynamically imported module') ||
    value.includes('loading chunk') ||
    value.includes('chunkloaderror') ||
    value.includes('unable to preload css') ||
    value.includes('vite:preloaderror');
}

function isSafeToRecoverAutomatically(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (document.visibilityState !== 'visible') return false;
  const active = document.activeElement;
  if (active instanceof HTMLElement && (
    active.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)
  )) return false;
  if (document.querySelector('dialog[open], [role="dialog"]')) return false;
  return true;
}

/** One automatic recovery attempt per ten minutes; storage failures fail closed. */
export function attemptChunkRecovery(message: string, now = Date.now()): boolean {
  if (!isChunkLoadError(message) || !isSafeToRecoverAutomatically()) return false;
  try {
    const previous = Number(sessionStorage.getItem(CHUNK_RECOVERY_KEY) || 0);
    if (previous > 0 && now - previous < RECOVERY_COOLDOWN_MS) return false;
    sessionStorage.setItem(CHUNK_RECOVERY_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}
