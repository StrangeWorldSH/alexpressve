import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const EDGE_SECRET_HEADER = 'x-alexpress-edge-secret';
export const GEO_BLOCK_MESSAGE = 'Esta región no está permitida';
export const MIN_EDGE_SECRET_LENGTH = 16;

export type GeoDecisionReason =
  | 'allowed_ve'
  | 'healthcheck_bypass'
  | 'edge_enforcement_disabled'
  | 'edge_secret_misconfigured'
  | 'untrusted_origin_bypass'
  | 'unknown_country'
  | 'blocked_country';

export interface GeoAccessDecision {
  allowed: boolean;
  status: 200 | 404;
  countryCode: string | null;
  edgeEnforcementActive: boolean;
  geoVerified: boolean;
  reason: GeoDecisionReason;
}

type HeaderBag = Record<string, string | string[] | undefined>;

function readHeader(headers: HeaderBag, name: string): string {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() !== target) continue;
    if (typeof v === 'string') return v.trim();
    if (Array.isArray(v) && typeof v[0] === 'string') return v[0].trim();
  }
  return '';
}

function constantTimeSecretEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function isTrustedEdgeRequest(headers: HeaderBag, configuredSecret: string): boolean {
  const secret = configuredSecret.trim();
  if (secret.length < MIN_EDGE_SECRET_LENGTH) return false;
  const incoming = readHeader(headers, EDGE_SECRET_HEADER);
  if (incoming.length < MIN_EDGE_SECRET_LENGTH) return false;
  return constantTimeSecretEqual(incoming, secret);
}

function normalizeCountryCode(raw: string): string | null {
  const upper = raw.trim().toUpperCase();
  if (!upper || upper === 'ZZ' || upper === 'XX' || upper === 'T1') return null;
  if (!/^[A-Z]{2}$/.test(upper)) return null;
  return upper;
}

/**
 * Evaluates Venezuela-only geo access.
 *
 * Security guarantees:
 * - Client-supplied headers (`cf-ipcountry`, `x-vercel-ip-country`, `x-appengine-country`)
 *   are NEVER trusted unless verified via a shared constant-time edge secret (`x-alexpress-edge-secret`)
 *   injected by the trusted Cloudflare Worker layer.
 * - When `GEO_ENFORCE_EDGE_SECRET=true`, direct origin bypass attempts, spoofed headers,
 *   non-VE countries, and unknown/missing country codes all fail closed with HTTP 404.
 * - When enforcement is NOT enabled (e.g. local dev / Render before Cloudflare proxy),
 *   requests pass through without falsely claiming IP geolocation was verified.
 */
export function evaluateGeoAccess(params: {
  path: string;
  headers: HeaderBag;
  env?: NodeJS.ProcessEnv;
}): GeoAccessDecision {
  const env = params.env || process.env;
  const enforce = String(env.GEO_ENFORCE_EDGE_SECRET || '').trim().toLowerCase() === 'true';
  const configuredSecret = String(env.GEO_EDGE_SECRET || '').trim();
  const allowHealthcheck = String(env.GEO_ALLOW_HEALTHCHECK || 'true').trim().toLowerCase() !== 'false';

  if (allowHealthcheck && params.path === '/api/health') {
    return {
      allowed: true,
      status: 200,
      countryCode: null,
      edgeEnforcementActive: enforce,
      geoVerified: false,
      reason: 'healthcheck_bypass',
    };
  }

  const secretValid = isTrustedEdgeRequest(params.headers, configuredSecret);

  if (!enforce) {
    // Even in non-enforced mode, if a valid trusted edge secret IS present, obey the edge country strictly.
    if (configuredSecret.length >= MIN_EDGE_SECRET_LENGTH && secretValid) {
      const trustedCountry = normalizeCountryCode(readHeader(params.headers, 'cf-ipcountry'));
      if (trustedCountry === 'VE') {
        return {
          allowed: true,
          status: 200,
          countryCode: 'VE',
          edgeEnforcementActive: true,
          geoVerified: true,
          reason: 'allowed_ve',
        };
      }
      return {
        allowed: false,
        status: 404,
        countryCode: trustedCountry,
        edgeEnforcementActive: true,
        geoVerified: trustedCountry !== null,
        reason: trustedCountry ? 'blocked_country' : 'unknown_country',
      };
    }

    // Do NOT trust unverified cf-ipcountry / x-vercel-ip-country / x-appengine-country headers.
    return {
      allowed: true,
      status: 200,
      countryCode: null,
      edgeEnforcementActive: false,
      geoVerified: false,
      reason: 'edge_enforcement_disabled',
    };
  }

  // Strict production mode (GEO_ENFORCE_EDGE_SECRET=true)
  if (configuredSecret.length < MIN_EDGE_SECRET_LENGTH) {
    return {
      allowed: false,
      status: 404,
      countryCode: null,
      edgeEnforcementActive: true,
      geoVerified: false,
      reason: 'edge_secret_misconfigured',
    };
  }

  if (!secretValid) {
    return {
      allowed: false,
      status: 404,
      countryCode: null,
      edgeEnforcementActive: true,
      geoVerified: false,
      reason: 'untrusted_origin_bypass',
    };
  }

  const trustedCountry = normalizeCountryCode(readHeader(params.headers, 'cf-ipcountry'));
  if (!trustedCountry) {
    return {
      allowed: false,
      status: 404,
      countryCode: null,
      edgeEnforcementActive: true,
      geoVerified: false,
      reason: 'unknown_country',
    };
  }

  if (trustedCountry !== 'VE') {
    return {
      allowed: false,
      status: 404,
      countryCode: trustedCountry,
      edgeEnforcementActive: true,
      geoVerified: true,
      reason: 'blocked_country',
    };
  }

  return {
    allowed: true,
    status: 200,
    countryCode: 'VE',
    edgeEnforcementActive: true,
    geoVerified: true,
    reason: 'allowed_ve',
  };
}

function escapeHtmlAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderGeoBlockedHtml(logoSrc = ''): string {
  const safeLogo = logoSrc ? escapeHtmlAttr(logoSrc) : '';
  const logoMarkup = safeLogo
    ? `<img src="${safeLogo}" alt="AlExpressVE" width="96" height="96" style="width:96px;height:96px;border-radius:22px;object-fit:cover;box-shadow:0 12px 32px rgba(15,23,42,0.16);margin:0 auto 24px;display:block;" />`
    : `<div style="width:96px;height:96px;border-radius:22px;background:#0f172a;color:#fff;font:700 28px/96px system-ui,-apple-system,sans-serif;margin:0 auto 24px;">AE</div>`;

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex,nofollow" />
    <title>404 — ${GEO_BLOCK_MESSAGE} | AlExpressVE</title>
  </head>
  <body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;box-sizing:border-box;">
    <main style="max-width:440px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:20px;padding:40px 32px;text-align:center;box-shadow:0 20px 50px rgba(15,23,42,0.06);">
      ${logoMarkup}
      <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:0.12em;color:#be123c;text-transform:uppercase;">Error 404</p>
      <h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;font-weight:800;color:#0f172a;">${GEO_BLOCK_MESSAGE}</h1>
      <p style="margin:0;font-size:15px;line-height:1.55;color:#475569;">AlExpressVE opera exclusivamente dentro del territorio de la República Bolivariana de Venezuela.</p>
    </main>
  </body>
</html>`;
}

export function createGeoBlockMiddleware(options: {
  logoDataUrl?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const decision = evaluateGeoAccess({
      path: req.path || '/',
      headers: req.headers,
      env: options.env,
    });
    if (decision.allowed) {
      next();
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');

    const isApi = (req.path || '').startsWith('/api/');
    if (isApi) {
      res.status(404).json({
        ok: false,
        error: GEO_BLOCK_MESSAGE,
        code: 'GEO_REGION_NOT_ALLOWED',
      });
      return;
    }

    res.status(404).type('text/html; charset=utf-8').send(renderGeoBlockedHtml(options.logoDataUrl));
  };
}
