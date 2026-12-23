/**
 * Cloudflare Worker — Bloqueo geográfico real (solo Venezuela, HTTP 404) para AlExpressVE.
 *
 * REQUISITOS DE DESPLIEGUE EXTERNO (NO desplegado automáticamente):
 * - Dominio propio gestionado en Cloudflare (GitHub Pages NO permite HTTP 404 por país).
 * - Secret `ORIGIN_EDGE_SECRET` (>= 16 bytes aleatorios) idéntico a `GEO_EDGE_SECRET` en Render.
 * - Variable `BACKEND_ORIGIN` (ej. https://alexpressve-backend.onrender.com).
 * - Variable `FRONTEND_ORIGIN` (ej. https://strangeworldsh.github.io).
 * - Variable opcional `OFFICIAL_LOGO_DATA_URL` con el data URL del logo oficial
 *   (`public/assets/aistudio/favicon_36039323.jpeg`) para renderizar el logo en 404
 *   sin hacer peticiones adicionales al origen.
 *
 * POLÍTICA DE PAÍS DESCONOCIDO:
 * - Fail-closed: cualquier país distinto de 'VE' —incluyendo ausencia de `request.cf.country`,
 *   'XX', 'T1' o 'ZZ'— recibe HTTP 404 ("Esta región no está permitida").
 */

const BLOCK_MESSAGE = 'Esta región no está permitida';
const EDGE_SECRET_HEADER = 'x-alexpress-edge-secret';

function escapeAttr(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildBlockedHtml(logoDataUrl) {
  const safeLogo = logoDataUrl ? escapeAttr(logoDataUrl) : '';
  const logoMarkup = safeLogo
    ? `<img src="${safeLogo}" alt="AlExpressVE" width="96" height="96" style="width:96px;height:96px;border-radius:22px;object-fit:cover;box-shadow:0 12px 32px rgba(15,23,42,0.16);margin:0 auto 24px;display:block;" />`
    : `<div style="width:96px;height:96px;border-radius:22px;background:#0f172a;color:#fff;font:700 28px/96px system-ui,-apple-system,sans-serif;margin:0 auto 24px;">AE</div>`;

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex,nofollow" />
    <title>404 — ${BLOCK_MESSAGE} | AlExpressVE</title>
  </head>
  <body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;box-sizing:border-box;">
    <main style="max-width:440px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:20px;padding:40px 32px;text-align:center;box-shadow:0 20px 50px rgba(15,23,42,0.06);">
      ${logoMarkup}
      <p style="margin:0 0 8px;font-size:13px;font-weight:700;letter-spacing:0.12em;color:#be123c;text-transform:uppercase;">Error 404</p>
      <h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;font-weight:800;color:#0f172a;">${BLOCK_MESSAGE}</h1>
      <p style="margin:0;font-size:15px;line-height:1.55;color:#475569;">AlExpressVE opera exclusivamente dentro del territorio de la República Bolivariana de Venezuela.</p>
    </main>
  </body>
</html>`;
}

function blockedResponse(isApi, logoDataUrl) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  if (isApi) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(
      JSON.stringify({ ok: false, error: BLOCK_MESSAGE, code: 'GEO_REGION_NOT_ALLOWED' }),
      { status: 404, headers }
    );
  }
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(buildBlockedHtml(logoDataUrl), { status: 404, headers });
}

/**
 * Builds the upstream URL while preserving any path prefix on `targetOrigin`
 * (e.g. `https://strangeworldsh.github.io/alexpressve`).
 *
 * Without this, `new URL('/assets/app.js', 'https://host/alexpressve')` drops `/alexpressve`.
 */
export function buildUpstreamUrl(requestUrl, targetOrigin, isApi) {
  const rawStr = requestUrl instanceof URL ? requestUrl.toString() : String(requestUrl);
  const rawAfterScheme = rawStr.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, '');
  const rawPathOnly = rawAfterScheme.split(/[?#]/)[0] || '/';
  const rawHasTraversal = rawPathOnly.split('/').some((seg) => {
    try {
      return decodeURIComponent(seg) === '..';
    } catch {
      return seg === '..';
    }
  });
  const incoming = requestUrl instanceof URL ? requestUrl : new URL(rawStr);
  const base = new URL(String(targetOrigin));
  if (isApi) {
    return new URL(`${incoming.pathname}${incoming.search}`, base.origin);
  }
  const basePath = base.pathname.replace(/\/+$/, '');
  const reqPath = incoming.pathname.startsWith('/') ? incoming.pathname : `/${incoming.pathname}`;
  if (basePath && basePath !== '/' && rawHasTraversal) {
    return new URL(`${basePath}/${incoming.search}`, base.origin);
  }
  let combinedPath = reqPath;
  if (basePath && basePath !== '/') {
    if (reqPath === basePath || reqPath.startsWith(`${basePath}/`)) {
      combinedPath = reqPath;
    } else {
      combinedPath = `${basePath}${reqPath}`;
    }
  }
  const resolved = new URL(`${combinedPath}${incoming.search}`, base.origin);
  if (basePath && basePath !== '/') {
    if (resolved.pathname !== basePath && !resolved.pathname.startsWith(`${basePath}/`)) {
      return new URL(`${basePath}/${incoming.search}`, base.origin);
    }
  }
  return resolved;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');

    // Geo verification from Cloudflare edge metadata ONLY (cannot be spoofed by client headers).
    const rawCountry = String(request.cf?.country || '').trim().toUpperCase();
    const isVenezuela = rawCountry === 'VE';

    if (!isVenezuela) {
      return blockedResponse(isApi, env.OFFICIAL_LOGO_DATA_URL || '');
    }

    const edgeSecret = String(env.ORIGIN_EDGE_SECRET || '').trim();
    if (edgeSecret.length < 16) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Configuración de borde incompleta.', code: 'EDGE_MISCONFIGURED' }),
        { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }

    const targetOrigin = isApi
      ? String(env.BACKEND_ORIGIN || '').trim()
      : String(env.FRONTEND_ORIGIN || env.BACKEND_ORIGIN || '').trim();
    if (!targetOrigin) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Origen no configurado.', code: 'ORIGIN_MISCONFIGURED' }),
        { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }

    const upstreamUrl = buildUpstreamUrl(url, targetOrigin, isApi);
    const forwardedHeaders = new Headers(request.headers);

    // Strip any client-spoofed geo or origin-auth headers before injecting trusted edge values.
    forwardedHeaders.delete(EDGE_SECRET_HEADER);
    forwardedHeaders.delete('x-vercel-ip-country');
    forwardedHeaders.delete('x-appengine-country');
    forwardedHeaders.set('cf-ipcountry', 'VE');
    forwardedHeaders.set(EDGE_SECRET_HEADER, edgeSecret);

    const init = {
      method: request.method,
      headers: forwardedHeaders,
      redirect: 'manual',
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = request.body;
    }

    return fetch(upstreamUrl.toString(), init);
  },
};
