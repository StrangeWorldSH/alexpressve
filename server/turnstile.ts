import crypto from 'node:crypto';

/**
 * Existing Cloudflare Turnstile widget Site Key configured in AlExpressVE.
 * Reused directly — do NOT replace or create a second widget.
 */
export const TURNSTILE_SITE_KEY = '0x4AAAAAAG2iseUbkhi2g8ma';
export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const TURNSTILE_MAX_TOKEN_LENGTH = 2048;
export const TURNSTILE_MIN_TOKEN_LENGTH = 10;
export const TURNSTILE_DEFAULT_TIMEOUT_MS = 5000;
export const TURNSTILE_MAX_CHALLENGE_AGE_MS = 5 * 60 * 1000;
export const TURNSTILE_MAX_FUTURE_SKEW_MS = 60 * 1000;

export const ALLOWED_TURNSTILE_ACTIONS = new Set<string>([
  'signup',
  'signup_buyer',
  'signup_merchant',
  'buyer_register',
  'buyer_login',
  'merchant_register',
  'merchant_login',
  'admin_login',
]);

export function parseAllowedHostnames(raw?: string): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const unique = new Set<string>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim().toLowerCase();
    if (!trimmed || trimmed.includes('*')) continue;
    let host = trimmed;
    if (host.includes('://')) {
      try {
        host = new URL(host).hostname.toLowerCase();
      } catch {
        continue;
      }
    } else {
      host = host.split('/')[0].split(':')[0].trim();
    }
    if (!host || !/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')) {
      continue;
    }
    unique.add(host);
  }
  return Array.from(unique);
}

export function hashTurnstileToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Bounded in-memory replay cache (per backend instance).
 * NOTE: On horizontally scaled deployments, pair with a shared cache (e.g. Redis)
 * in addition to Cloudflare's own single-use token validation.
 */
export class InMemoryTurnstileReplayCache {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs = 5 * 60 * 1000, maxEntries = 10_000) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  private prune(nowMs: number): void {
    for (const [key, expiresAt] of this.seen) {
      if (expiresAt <= nowMs) {
        this.seen.delete(key);
      }
    }
    if (this.seen.size >= this.maxEntries) {
      const overflow = this.seen.size - this.maxEntries + 1;
      let removed = 0;
      for (const key of this.seen.keys()) {
        this.seen.delete(key);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  has(tokenHash: string, nowMs = Date.now()): boolean {
    const expiresAt = this.seen.get(tokenHash);
    if (!expiresAt) return false;
    if (expiresAt <= nowMs) {
      this.seen.delete(tokenHash);
      return false;
    }
    return true;
  }

  markUsed(tokenHash: string, nowMs = Date.now()): void {
    if (this.seen.size >= this.maxEntries) {
      this.prune(nowMs);
    }
    this.seen.set(tokenHash, nowMs + this.ttlMs);
  }

  size(): number {
    return this.seen.size;
  }
}

export interface TurnstileReplayStore {
  has(tokenHash: string, nowMs?: number): boolean | Promise<boolean>;
  markUsed(tokenHash: string, nowMs?: number): void | Promise<void>;
}

export interface TurnstileVerificationInput {
  token: unknown;
  expectedAction?: unknown;
  remoteIp?: string;
}

export interface TurnstileVerificationDeps {
  secret: string;
  allowedHostnames: string[];
  isProduction: boolean;
  fetchFn?: typeof fetch;
  replayCache?: TurnstileReplayStore;
  timeoutMs?: number;
  nowMs?: () => number;
}

export interface TurnstileVerificationOutcome {
  httpStatus: number;
  body: {
    ok: boolean;
    verified?: boolean;
    action?: string;
    hostname?: string;
    error?: string;
    codes?: string[];
  };
}

interface CloudflareSiteverifyResponse {
  success?: boolean;
  action?: string;
  hostname?: string;
  challenge_ts?: string;
  'error-codes'?: string[];
}

export async function verifyTurnstileSiteverifyToken(
  input: TurnstileVerificationInput,
  deps: TurnstileVerificationDeps
): Promise<TurnstileVerificationOutcome> {
  const now = deps.nowMs ? deps.nowMs() : Date.now();
  const secret = (deps.secret || '').trim();
  const rawToken = typeof input.token === 'string' ? input.token.trim() : '';
  const expectedAction =
    typeof input.expectedAction === 'string' ? input.expectedAction.trim() : '';

  if (!rawToken || rawToken.length < TURNSTILE_MIN_TOKEN_LENGTH) {
    return {
      httpStatus: 400,
      body: {
        ok: false,
        error: 'Completa la verificación CAPTCHA de Cloudflare antes de continuar.',
      },
    };
  }

  if (rawToken.length > TURNSTILE_MAX_TOKEN_LENGTH) {
    return {
      httpStatus: 400,
      body: {
        ok: false,
        error: 'Token CAPTCHA inválido o demasiado largo. Recarga el desafío.',
      },
    };
  }

  if (expectedAction && !ALLOWED_TURNSTILE_ACTIONS.has(expectedAction)) {
    return {
      httpStatus: 400,
      body: {
        ok: false,
        error: 'Operación CAPTCHA no permitida.',
      },
    };
  }

  // Fail-closed whenever TURNSTILE_SECRET is missing (both production and non-production).
  if (!secret) {
    return {
      httpStatus: 503,
      body: {
        ok: false,
        error: 'Verificación CAPTCHA no configurada en el servidor.',
      },
    };
  }

  // Fail-closed in production when TURNSTILE_HOSTNAMES allowlist is not configured.
  const allowedHostnames = deps.allowedHostnames;
  if (deps.isProduction && allowedHostnames.length === 0) {
    return {
      httpStatus: 503,
      body: {
        ok: false,
        error: 'Lista de dominios permitidos para CAPTCHA no configurada en el servidor.',
      },
    };
  }

  const tokenHash = hashTurnstileToken(rawToken);
  if (deps.replayCache && (await deps.replayCache.has(tokenHash, now))) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        error: 'Este token CAPTCHA ya fue utilizado. Completa el desafío nuevamente.',
        codes: ['replay-detected'],
      },
    };
  }

  const formBody = new URLSearchParams({
    secret,
    response: rawToken,
  });
  if (input.remoteIp && input.remoteIp !== 'unknown') {
    formBody.set('remoteip', input.remoteIp);
  }

  const fetchImpl = deps.fetchFn || fetch;
  const timeoutMs = deps.timeoutMs ?? TURNSTILE_DEFAULT_TIMEOUT_MS;

  let verifyResp: Response;
  try {
    verifyResp = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return {
      httpStatus: 502,
      body: {
        ok: false,
        error: 'No se pudo validar el CAPTCHA con Cloudflare en este momento. Intenta de nuevo.',
      },
    };
  }

  if (!verifyResp.ok) {
    return {
      httpStatus: 502,
      body: {
        ok: false,
        error: 'Servicio de verificación CAPTCHA temporalmente no disponible. Intenta de nuevo.',
      },
    };
  }

  const outcome = (await verifyResp.json().catch(() => null)) as CloudflareSiteverifyResponse | null;
  if (!outcome || typeof outcome !== 'object') {
    return {
      httpStatus: 502,
      body: {
        ok: false,
        error: 'Respuesta inválida del servicio CAPTCHA. Intenta nuevamente.',
      },
    };
  }

  const errorCodes = Array.isArray(outcome['error-codes'])
    ? outcome['error-codes'].filter((c): c is string => typeof c === 'string')
    : [];

  if (outcome.success !== true) {
    if (errorCodes.includes('invalid-input-secret') || errorCodes.includes('missing-input-secret')) {
      return {
        httpStatus: 503,
        body: {
          ok: false,
          error: 'Configuración de verificación CAPTCHA inválida en el servidor.',
        },
      };
    }

    if (errorCodes.includes('timeout-or-duplicate')) {
      await deps.replayCache?.markUsed(tokenHash, now);
      return {
        httpStatus: 403,
        body: {
          ok: false,
          error: 'El desafío CAPTCHA expiró o ya fue utilizado. Completa el desafío nuevamente.',
          codes: errorCodes,
        },
      };
    }

    return {
      httpStatus: 403,
      body: {
        ok: false,
        error: 'Verificación CAPTCHA rechazada. Completa el desafío nuevamente.',
        codes: errorCodes,
      },
    };
  }

  // Mark valid token as consumed so it cannot be replayed against this instance or shared store.
  await deps.replayCache?.markUsed(tokenHash, now);

  // Strict action check: if expectedAction was requested, Cloudflare MUST return an exact match.
  const returnedAction = typeof outcome.action === 'string' ? outcome.action.trim() : '';
  if (expectedAction && returnedAction !== expectedAction) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        error: 'La verificación CAPTCHA no corresponde a esta operación. Recarga el desafío.',
      },
    };
  }

  // Strict hostname allowlist check when configured (always required in production).
  const returnedHostname = typeof outcome.hostname === 'string' ? outcome.hostname.trim().toLowerCase() : '';
  if (allowedHostnames.length > 0 && (!returnedHostname || !allowedHostnames.includes(returnedHostname))) {
    return {
      httpStatus: 403,
      body: {
        ok: false,
        error: 'La verificación CAPTCHA no proviene de un dominio autorizado.',
      },
    };
  }

  // Freshness check on challenge_ts when supplied by Cloudflare Siteverify.
  if (outcome.challenge_ts !== undefined) {
    const parsedTs = typeof outcome.challenge_ts === 'string' ? Date.parse(outcome.challenge_ts) : NaN;
    if (!Number.isFinite(parsedTs)) {
      return {
        httpStatus: 403,
        body: {
          ok: false,
          error: 'Marca de tiempo del desafío CAPTCHA inválida. Recarga el desafío.',
          codes: ['invalid-challenge-ts'],
        },
      };
    }
    if (now - parsedTs > TURNSTILE_MAX_CHALLENGE_AGE_MS || parsedTs - now > TURNSTILE_MAX_FUTURE_SKEW_MS) {
      return {
        httpStatus: 403,
        body: {
          ok: false,
          error: 'El desafío CAPTCHA expiró. Completa la verificación nuevamente.',
          codes: ['challenge-expired'],
        },
      };
    }
  }

  return {
    httpStatus: 200,
    body: {
      ok: true,
      verified: true,
      action: returnedAction || expectedAction || undefined,
      hostname: returnedHostname || undefined,
    },
  };
}
