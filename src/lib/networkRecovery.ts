export function isRetryableApiMethod(method: string): boolean {
  const normalized = method.toUpperCase();
  return normalized === 'GET' || normalized === 'HEAD';
}

export function isTransientApiStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 ||
    status === 500 || status === 502 || status === 503 || status === 504;
}

export function getApiRetryDelayMs(attempt: number, random: () => number = Math.random): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const base = Math.min(400 * (2 ** safeAttempt), 2_400);
  return base + Math.floor(Math.max(0, Math.min(1, random())) * 250);
}
