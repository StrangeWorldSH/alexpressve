import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import crypto from 'crypto';
import dns from 'dns/promises';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { isInsideVenezuela } from './src/lib/venezuela.ts';
import type {
  DocType,
  ExchangeRateInfo,
  GoogleImageOption,
  SeniatVerificationResult,
} from './src/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;
const FIREBASE_PROJECT_ID = 'marketplaceomnicanal';

const ai = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

// Cache Google's Firebase public x509 certificates for ID token verification
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    { signal: AbortSignal.timeout(5000) }
  );
  if (!resp.ok) {
    throw new Error('No se pudieron obtener los certificados de Firebase Auth');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpiresAt = Date.now() + maxAgeSec * 1000;
  return cachedCerts;
}

async function verifyFirebaseIdToken(idToken: string): Promise<string | null> {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
    };

    if (header.alg !== 'RS256' || !header.kid) return null;
    if (payload.aud !== FIREBASE_PROJECT_ID) return null;
    if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) return null;

    const certs = await getFirebasePublicCerts();
    const certPem = certs[header.kid];
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signature = Buffer.from(sigB64, 'base64url');
    const valid = verifier.verify(certPem, signature);
    return valid ? payload.sub : null;
  } catch {
    return null;
  }
}

// SENIAT Modulo-11 check digit calculation for Venezuelan RIFs
function computeSeniatCheckDigit(letter: string, eightDigits: string): number {
  const letterValues: Record<string, number> = {
    V: 4,
    E: 8,
    J: 12,
    C: 12,
    P: 16,
    G: 20,
  };
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  const base = letterValues[letter.toUpperCase()];
  if (!base || !/^\d{8}$/.test(eightDigits)) return -1;
  let sum = base;
  for (let i = 0; i < 8; i++) {
    sum += Number(eightDigits[i]) * weights[i];
  }
  const rem = 11 - (sum % 11);
  return rem >= 10 ? 0 : rem;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

async function querySeniatPortal(rifNoDashes: string): Promise<{
  taxpayerName: string | null;
  ivaAgent: string | null;
  ivaContributor: string | null;
} | null> {
  const urls = [
    `http://contribuyente.seniat.gob.ve/getContribuyente/getrif?rif=${encodeURIComponent(rifNoDashes)}`,
    `https://contribuyente.seniat.gob.ve/getContribuyente/getrif?rif=${encodeURIComponent(rifNoDashes)}`,
  ];
  try {
    return await Promise.any(
      urls.map(async (url) => {
        const resp = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; AlExpressVE/1.0)',
            Accept: 'application/xml,text/xml,*/*',
          },
          signal: AbortSignal.timeout(3500),
        });
        if (!resp.ok) throw new Error('SENIAT status');
        const buf = Buffer.from(await resp.arrayBuffer());
        let xml = buf.toString('utf8');
        if (xml.includes('\ufffd')) {
          xml = buf.toString('latin1');
        }
        if (!xml || !/Nombre/i.test(xml)) throw new Error('Sin XML SENIAT');
        const nameMatch = xml.match(/<(?:rif:)?Nombre[^>]*>([^<]+)<\/(?:rif:)?Nombre>/i);
        if (!nameMatch?.[1]) throw new Error('Sin Nombre SENIAT');
        const agentMatch = xml.match(
          /<(?:rif:)?AgenteRetencionIVA[^>]*>([^<]+)<\/(?:rif:)?AgenteRetencionIVA>/i
        );
        const contribMatch = xml.match(
          /<(?:rif:)?ContribuyenteIVA[^>]*>([^<]+)<\/(?:rif:)?ContribuyenteIVA>/i
        );
        return {
          taxpayerName: decodeXmlEntities(nameMatch[1]),
          ivaAgent: agentMatch?.[1] ? decodeXmlEntities(agentMatch[1]) : null,
          ivaContributor: contribMatch?.[1] ? decodeXmlEntities(contribMatch[1]) : null,
        };
      })
    );
  } catch {
    return null;
  }
}

async function verifyDocumentWithSeniat(
  docType: DocType,
  rawNumber: string
): Promise<SeniatVerificationResult> {
  const compact = rawNumber.trim().toUpperCase().replace(/[.\s-]/g, '');

  if (docType === 'RIF') {
    const match = compact.match(/^([JVEGPC])(\d{6,8})(\d)$/);
    if (!match) {
      const looksLikeCedula = /^[VE]?\d{6,9}$/.test(compact);
      return {
        valid: false,
        normalized: compact,
        docType,
        status: 'invalid_format',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'format_check',
        message: looksLikeCedula
          ? 'Formato de RIF incompleto (falta la letra J/V/E/G/P o el dígito verificador final). Si es Cédula sin RIF, cambia el selector a "Cédula".'
          : 'Formato de RIF inválido. Usa el formato J-12345678-9 (o V/E/G/P/C).',
      };
    }
    const [, letter, rawBody, digitChar] = match;
    const bodyDigits = rawBody.padStart(8, '0');
    const normalized = `${letter}-${bodyDigits}-${digitChar}`;
    const expectedDigit = computeSeniatCheckDigit(letter, bodyDigits);
    if (expectedDigit !== Number(digitChar)) {
      return {
        valid: false,
        normalized,
        docType,
        status: 'invalid_digit',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'math_check',
        message: `El dígito verificador del RIF ${normalized} no coincide con el cálculo oficial del SENIAT (debería terminar en -${expectedDigit}).`,
      };
    }

    const portalResult = await querySeniatPortal(`${letter}${bodyDigits}${digitChar}`);
    if (portalResult) {
      return {
        valid: true,
        normalized,
        docType,
        status: 'verified_seniat',
        taxpayerName: portalResult.taxpayerName,
        ivaAgent: portalResult.ivaAgent,
        ivaContributor: portalResult.ivaContributor,
        source: 'seniat_xml',
        message: `RIF verificado directamente en el portal del SENIAT: ${portalResult.taxpayerName}.`,
      };
    }

    if (ai) {
      try {
        const searchResp = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Busca registros públicos oficiales en Venezuela para el RIF "${normalized}" (o "${letter}${bodyDigits}${digitChar}"). Si encuentras exactamente la razón social asociada a ese RIF en documentos públicos, responde SOLO JSON {"found": true, "taxpayerName": "NOMBRE EXACTO"} y si no aparece con certeza responde {"found": false, "taxpayerName": null}.`,
          config: {
            tools: [{ googleSearch: {} }],
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        const text = (searchResp.text || '').trim();
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]) as { found?: boolean; taxpayerName?: string | null };
          if (parsed.found && parsed.taxpayerName) {
            return {
              valid: true,
              normalized,
              docType,
              status: 'verified_web_records',
              taxpayerName: parsed.taxpayerName,
              ivaAgent: null,
              ivaContributor: null,
              source: 'google_records',
              message: `Dígito SENIAT válido y razón social hallada en registros públicos: ${parsed.taxpayerName}.`,
            };
          }
        }
      } catch {
        // Fallback smoothly
      }
    }

    return {
      valid: true,
      normalized,
      docType,
      status: 'valid_format_seniat_unreachable',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'math_check',
      message: `RIF ${normalized} con formato y dígito verificador SENIAT válidos (el servidor público del SENIAT no respondió en línea en este momento).`,
    };
  }

  const match = compact.match(/^([VE])?(\d{6,9})$/);
  if (!match) {
    return {
      valid: false,
      normalized: compact,
      docType,
      status: 'invalid_format',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'format_check',
      message: 'Formato de Cédula inválido. Usa V-12345678, E-12345678 o solo los dígitos.',
    };
  }
  const letter = match[1] || 'V';
  const numStr = match[2];
  const normalized = `${letter}-${numStr}`;
  const padded8 = numStr.padStart(8, '0').slice(-8);
  const checkDigit = computeSeniatCheckDigit(letter, padded8);
  const derivedRif = `${letter}-${padded8}-${checkDigit}`;
  const derivedCompact = `${letter}${padded8}${checkDigit}`;

  const portalResult = await querySeniatPortal(derivedCompact);
  if (portalResult) {
    return {
      valid: true,
      normalized,
      derivedRif,
      docType,
      status: 'verified_seniat',
      taxpayerName: portalResult.taxpayerName,
      ivaAgent: portalResult.ivaAgent,
      ivaContributor: portalResult.ivaContributor,
      source: 'seniat_xml',
      message: `Cédula validada y consultada en SENIAT (${derivedRif}): ${portalResult.taxpayerName}.`,
    };
  }

  return {
    valid: true,
    normalized,
    derivedRif,
    docType,
    status: 'valid_format_seniat_unreachable',
    taxpayerName: null,
    ivaAgent: null,
    ivaContributor: null,
    source: 'math_check',
    message: `Cédula ${normalized} válida (RIF personal SENIAT ${derivedRif}; portal SENIAT no respondió en línea en este momento).`,
  };
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    ) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocolo no permitido');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Host no permitido');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('IP privada bloqueada');
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length || resolved.some((r) => isPrivateIp(r.address))) {
    throw new Error('Destino privado bloqueado');
  }
  return parsed;
}

function buildFallbackProductSvgUrl(title: string, subtitle: string, index: number): string {
  return `/api/product-card-svg?title=${encodeURIComponent(title.slice(0, 48))}&sub=${encodeURIComponent(
    subtitle.slice(0, 32)
  )}&idx=${index}`;
}

async function extractOgImageFromPage(pageUrl: string): Promise<{ imageUrl: string; finalUrl: string } | null> {
  try {
    await assertSafeExternalUrl(pageUrl);
    const resp = await fetch(pageUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,*/*',
      },
      signal: AbortSignal.timeout(3500),
    });
    const finalUrl = resp.url || pageUrl;
    await assertSafeExternalUrl(finalUrl);
    const contentType = resp.headers.get('content-type') || '';
    if (contentType.startsWith('image/')) {
      return { imageUrl: finalUrl, finalUrl };
    }
    if (!contentType.includes('text/html') && !contentType.includes('xhtml')) {
      return null;
    }
    const html = (await resp.text()).slice(0, 120000);
    const patterns = [
      /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::secure_url)?["']/i,
      /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i,
      /"image"\s*:\s*"(https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp)[^"']*)"/i,
    ];
    for (const pattern of patterns) {
      const m = html.match(pattern);
      if (m?.[1]) {
        const candidate = new URL(m[1].replace(/&amp;/g, '&'), finalUrl).toString();
        if (/^https?:\/\//i.test(candidate) && !/logo|favicon|sprite|placeholder|icon/i.test(candidate)) {
          return { imageUrl: candidate, finalUrl };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function verifyImageReachable(imageUrl: string): Promise<boolean> {
  try {
    await assertSafeExternalUrl(imageUrl);
    const resp = await fetch(imageUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AlExpressVE-ImageCheck/1.0)',
        Accept: 'image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!resp.ok) return false;
    const ct = resp.headers.get('content-type') || '';
    return ct.startsWith('image/');
  } catch {
    return false;
  }
}

let cachedRate: ExchangeRateInfo | null = null;
let cachedRateAt = 0;

async function fetchExchangeRate(forceFresh = false): Promise<ExchangeRateInfo> {
  if (!forceFresh && cachedRate && Date.now() - cachedRateAt < 1000 * 20) {
    return cachedRate;
  }
  const endpoints = [
    { url: 'https://ve.dolarapi.com/v1/dolares/oficial', label: 'BCV Oficial', kind: 'dolarapi' },
    { url: 'https://pydolarve.org/api/v1/dollar?page=bcv&monitor=usd', label: 'BCV Oficial', kind: 'pydolar' },
    { url: 'https://ve.dolarapi.com/v1/dolares/paralelo', label: 'Referencia Mercado', kind: 'dolarapi' },
  ];
  for (const ep of endpoints) {
    try {
      const resp = await fetch(ep.url, {
        cache: 'no-store',
        headers: {
          'User-Agent': 'AlExpressVE/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) continue;
      const data = (await resp.json()) as {
        promedio?: number;
        price?: number;
        nombre?: string;
        monitors?: { usd?: { price?: number } };
      };
      const val = Number(
        ep.kind === 'pydolar' ? data.price || data.monitors?.usd?.price : data.promedio || data.price
      );
      if (val > 0) {
        cachedRate = {
          rate: val,
          source: data.nombre || ep.label,
          updatedAt: new Date().toISOString(),
        };
        cachedRateAt = Date.now();
        return cachedRate;
      }
    } catch {
      // Try next endpoint
    }
  }
  return (
    cachedRate || {
      rate: 0,
      source: 'Tasa temporalmente no disponible',
      updatedAt: new Date().toISOString(),
    }
  );
}

async function createApp() {
  const app = express();
  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  interface FirebaseAuthRequest extends Request {
    uid?: string;
  }

  const requireFirebaseAuth = async (req: FirebaseAuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Sesión de Firebase no proporcionada.' });
      return;
    }
    const uid = await verifyFirebaseIdToken(token);
    if (!uid) {
      res.status(401).json({ error: 'Token de Firebase inválido o expirado. Inicia sesión nuevamente.' });
      return;
    }
    req.uid = uid;
    next();
  };

  app.get('/api/exchange-rate', async (req, res) => {
    const forceFresh = req.query.fresh === '1';
    const info = await fetchExchangeRate(forceFresh);
    res.setHeader('Cache-Control', 'no-store');
    res.json(info);
  });

  app.get('/api/maps-config', (_req, res) => {
    const apiKey =
      process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
    res.json({ apiKey });
  });

  app.get('/api/geo/check-venezuela', (req, res) => {
    const countryHeader = String(
      req.headers['cf-ipcountry'] ||
        req.headers['x-vercel-ip-country'] ||
        req.headers['x-appengine-country'] ||
        ''
    )
      .trim()
      .toUpperCase();

    const latRaw = req.query.lat;
    const lngRaw = req.query.lng;
    const hasCoords = typeof latRaw === 'string' && typeof lngRaw === 'string';
    let inVenezuelaByCoords: boolean | null = null;
    if (hasCoords) {
      const lat = Number(latRaw);
      const lng = Number(lngRaw);
      inVenezuelaByCoords = isInsideVenezuela(lat, lng);
    }

    if (inVenezuelaByCoords === false) {
      res.status(403).json({
        allowed: false,
        countryCode: countryHeader || null,
        inVenezuelaByCoords: false,
        message:
          'Las coordenadas seleccionadas están fuera de Venezuela. AlExpressVE funciona exclusivamente en territorio venezolano.',
      });
      return;
    }

    if (countryHeader && countryHeader !== 'ZZ' && countryHeader !== 'VE') {
      res.json({
        allowed: true,
        countryCode: countryHeader,
        inVenezuelaByCoords,
        message:
          'Acceso externo detectado: el registro y las tiendas operan exclusivamente para comercios dentro de Venezuela (teléfono +58, RIF/Cédula SENIAT, moneda VES/BCV y mapa en Venezuela).',
      });
      return;
    }

    res.json({
      allowed: true,
      countryCode: countryHeader || 'VE',
      inVenezuelaByCoords,
      message: 'Servicio exclusivo para Venezuela habilitado.',
    });
  });

  app.post('/api/seniat/verify', async (req, res) => {
    const { docType, docNumber } = req.body as { docType?: DocType; docNumber?: string };
    if ((docType !== 'RIF' && docType !== 'CEDULA') || !docNumber || typeof docNumber !== 'string') {
      res.status(400).json({ error: 'Selecciona RIF o Cédula e introduce el número de documento.' });
      return;
    }
    const result = await verifyDocumentWithSeniat(docType, docNumber);
    res.json(result);
  });

  const helpRateLimit = new Map<string, { count: number; resetAt: number }>();

  app.post('/api/help-ai', async (req, res) => {
    const ip = req.ip || 'anon';
    const now = Date.now();
    const bucket = helpRateLimit.get(ip);
    if (!bucket || now > bucket.resetAt) {
      helpRateLimit.set(ip, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 25) {
      res.status(429).json({
        error: 'Has realizado muchas consultas seguidas. Espera un minuto antes de volver a preguntar.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const { message, history, context } = req.body as {
      message?: string;
      history?: Array<{ role?: string; text?: string }>;
      context?: { screen?: string; docType?: string; isAndroid?: boolean };
    };

    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 600) : '';
    if (!cleanMessage) {
      res.status(400).json({ error: 'Escribe tu pregunta para la IA de ayuda.' });
      return;
    }

    if (!ai) {
      res.status(503).json({
        error:
          'La IA de ayuda requiere GEMINI_API_KEY configurada en Settings > Secrets del servidor.',
      });
      return;
    }

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .filter(
            (h) =>
              (h?.role === 'user' || h?.role === 'assistant') &&
              typeof h.text === 'string' &&
              h.text.trim().length > 0
          )
          .map((h) => `${h.role === 'user' ? 'Comercio' : 'Asistente'}: ${h.text!.trim().slice(0, 400)}`)
          .join('\n')
      : '';

    const ctxLines = [
      `Pantalla actual: ${context?.screen === 'dashboard' ? 'Panel de vendedor' : 'Acceso / Registro'}`,
      `Dispositivo: ${context?.isAndroid ? 'Android (solo inicio de sesión)' : 'Windows / Escritorio (registro e inicio de sesión)'}`,
      context?.docType ? `Documento de la tienda: ${context.docType}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const prompt = `${safeHistory ? `Historial reciente:\n${safeHistory}\n\n` : ''}Contexto del usuario: ${ctxLines}\nPregunta actual del comercio: ${cleanMessage}`;

    const systemInstruction = `Eres el asistente oficial de ayuda de AlExpressVE, una plataforma comercial tipo Cashea que funciona EXCLUSIVAMENTE para Venezuela.
Responde siempre en español claro, cordial y directo, con pasos prácticos y concisos (máximo 4-5 frases o viñetas cortas).
Reglas reales de la plataforma que debes conocer y explicar con precisión:
1. Cobertura exclusiva Venezuela: teléfonos +58 (0412, 0414, 0424, 0416, 0426, 0422 o fijos 02xx), moneda USD y Bolívares (VES) con tasa oficial del BCV en vivo, y ubicación obligatoria dentro de Venezuela en Google Maps.
2. Acceso según dispositivo: en Windows o escritorio se muestran "Crear tienda" e "Iniciar sesión"; en Android solo aparece "Iniciar sesión" (el registro debe hacerse desde Windows/escritorio).
3. Apartados ocultos: tanto en acceso como en el panel (Inicio, Productos, Pedidos y clientes, Mi tienda y delivery, Configuración) y en Configuración (General, Compartir inicio, Cuenta), cada apartado inicia oculto; al presionar uno aparece y se oculta el anterior.
4. Registro y mapa de ubicación: pide nombre completo del vendedor (privado, nunca se muestra en la app de clientes), nombre de la tienda, RIF o Cédula (verificado con dígito verificador y consulta en el SENIAT), teléfono VE, correo, contraseña, descripción y ubicación obligatoria en Google Maps. El botón "Ubicarme" solicita activar la ubicación del dispositivo y permisos del navegador para localizar el local en Venezuela, o se puede hacer clic/arrastrar el pin en el mapa. Al finalizar el registro, redirige automáticamente a Iniciar sesión.
5. Imágenes de productos: tiendas con RIF pueden subir fotografías propias o buscar en Google; tiendas con Cédula (sin RIF) no suben fotos propias, sino que buscan el nombre exacto del producto y eligen 1 de las 7 opciones de Google.
6. Nunca inventes funciones que no existen ni menciones detalles técnicos internos del código.`;

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: prompt,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        const partsText =
          response.candidates?.[0]?.content?.parts
            ?.map((p) => (typeof p.text === 'string' ? p.text : ''))
            .join('') || '';
        const finalReply = (response.text || partsText).trim();
        if (finalReply) {
          res.json({ reply: finalReply });
          return;
        }
        lastErr = new Error('Respuesta vacía del modelo');
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
          break;
        }
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
      }
    }

    console.error('Error en /api/help-ai tras reintentos:', lastErr);
    const errText = lastErr instanceof Error ? lastErr.message : String(lastErr || '');
    if (errText.includes('API_KEY_INVALID') || errText.includes('PERMISSION_DENIED')) {
      res.status(403).json({
        error: 'La clave de Gemini API no es válida o no tiene permisos. Revisa Settings > Secrets.',
      });
      return;
    }
    if (errText.includes('RESOURCE_EXHAUSTED') || errText.includes('429')) {
      res.status(429).json({
        error: 'Límite temporal de consultas alcanzado en Gemini. Intenta nuevamente en unos segundos.',
      });
      return;
    }
    res.status(502).json({
      error: 'No se pudo obtener respuesta de la IA en este momento. Intenta enviar tu pregunta de nuevo.',
    });
  });

  app.post('/api/products/google-image-search', requireFirebaseAuth, async (req: FirebaseAuthRequest, res) => {
    const { query } = req.body as { query?: string };
    const cleanQuery = (query || '').trim();
    if (cleanQuery.length < 2) {
      res.status(400).json({ error: 'Escribe el nombre exacto del producto para buscar en Google.' });
      return;
    }

    try {
      const options: GoogleImageOption[] = [];
      const seenImages = new Set<string>();

      const geminiPromise = (async () => {
        if (!ai) return { candidates: [] as { title: string; subtitle: string; url: string }[], parsedList: [] as { title: string; subtitle: string; url: string }[] };
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Busca en Google el producto exacto: "${cleanQuery}".
Devuelve exactamente 7 opciones o presentaciones reales de este producto encontradas en tiendas o catálogos web en Google.
Responde únicamente un JSON array con 7 objetos: [{"title": "Nombre comercial exacto", "subtitle": "Marca o presentación", "url": "https://..."}].`,
          config: {
            tools: [{ googleSearch: {} }],
          },
        });

        const text = response.text || '';
        const list: { title: string; subtitle: string; url: string }[] = [];
        try {
          const arrMatch = text.match(/\[[\s\S]*\]/);
          if (arrMatch) {
            const parsed = JSON.parse(arrMatch[0]) as Array<{
              title?: string;
              subtitle?: string;
              url?: string;
            }>;
            for (const item of parsed) {
              if (item?.title) {
                list.push({
                  title: String(item.title).slice(0, 90),
                  subtitle: String(item.subtitle || cleanQuery).slice(0, 60),
                  url: typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : '',
                });
              }
            }
          }
        } catch {
          // Fallback to grounding chunks
        }

        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const chunkUrls: { title: string; url: string }[] = [];
        for (const c of chunks) {
          if (c.web?.uri && /^https?:\/\//i.test(c.web.uri)) {
            chunkUrls.push({
              title: c.web.title || cleanQuery,
              url: c.web.uri,
            });
          }
        }

        const combinedUrls = [
          ...chunkUrls.map((c, idx) => ({
            title: list[idx]?.title || c.title || cleanQuery,
            subtitle: list[idx]?.subtitle || 'Resultado verificado en Google',
            url: c.url,
          })),
          ...list.filter((l) => l.url),
        ];

        return { candidates: combinedUrls.slice(0, 12), parsedList: list };
      })();

      const openCatalogPromise = (async () => {
        const results: { title: string; subtitle: string; imageUrl: string; sourceUrl: string; sourceHost: string }[] = [];
        await Promise.allSettled([
          (async () => {
            const r = await fetch(
              `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(
                cleanQuery
              )}&search_simple=1&action=process&json=1&page_size=7`,
              { signal: AbortSignal.timeout(3500) }
            );
            if (!r.ok) return;
            const d = (await r.json()) as {
              products?: Array<{
                product_name?: string;
                brands?: string;
                image_front_url?: string;
                image_url?: string;
                url?: string;
              }>;
            };
            for (const p of d.products || []) {
              const img = p.image_front_url || p.image_url;
              if (img && /^https?:\/\//i.test(img)) {
                results.push({
                  title: (p.product_name || cleanQuery).slice(0, 80),
                  subtitle: (p.brands || 'Catálogo global').slice(0, 50),
                  imageUrl: img,
                  sourceUrl: p.url && /^https?:\/\//i.test(p.url) ? p.url : 'https://world.openfoodfacts.org',
                  sourceHost: 'world.openfoodfacts.org',
                });
              }
            }
          })(),
          (async () => {
            const r = await fetch(
              `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
                cleanQuery
              )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=480&format=json`,
              {
                headers: { 'User-Agent': 'AlExpressVE/1.0 (https://alexpressve.app)' },
                signal: AbortSignal.timeout(3500),
              }
            );
            if (!r.ok) return;
            const d = (await r.json()) as {
              query?: {
                pages?: Record<
                  string,
                  {
                    title?: string;
                    imageinfo?: Array<{ thumburl?: string; url?: string; descriptionurl?: string; mime?: string }>;
                  }
                >;
              };
            };
            const pages = Object.values(d.query?.pages || {});
            for (const page of pages) {
              const info = page.imageinfo?.[0];
              const img = info?.thumburl || info?.url;
              if (img && info?.mime?.startsWith('image/') && !info.mime.includes('svg')) {
                results.push({
                  title: (page.title || cleanQuery).replace(/^File:/i, '').replace(/\.[^.]+$/, '').slice(0, 80),
                  subtitle: 'Wikimedia Commons',
                  imageUrl: img,
                  sourceUrl: info.descriptionurl && /^https?:\/\//i.test(info.descriptionurl) ? info.descriptionurl : 'https://commons.wikimedia.org',
                  sourceHost: 'commons.wikimedia.org',
                });
              }
            }
          })(),
        ]);
        return results;
      })();

      const [geminiData, catalogImages] = await Promise.all([geminiPromise, openCatalogPromise]);

      const scrapedFromGoogle = await Promise.all(
        (geminiData.candidates || []).slice(0, 10).map(async (c) => {
          const extracted = await extractOgImageFromPage(c.url);
          if (!extracted) return null;
          const ok = await verifyImageReachable(extracted.imageUrl);
          if (!ok) return null;
          let host = 'google.com';
          try {
            host = new URL(extracted.finalUrl).hostname.replace(/^www\./, '');
          } catch {
            // ignore
          }
          return {
            title: c.title,
            subtitle: c.subtitle,
            imageUrl: extracted.imageUrl,
            sourceUrl: extracted.finalUrl,
            sourceHost: host,
          };
        })
      );

      for (const item of scrapedFromGoogle) {
        if (!item || options.length >= 7) continue;
        if (seenImages.has(item.imageUrl)) continue;
        seenImages.add(item.imageUrl);
        options.push({
          id: crypto.randomUUID(),
          title: item.title,
          subtitle: item.subtitle,
          imageUrl: `/api/image-proxy?url=${encodeURIComponent(item.imageUrl)}`,
          originalImageUrl: item.imageUrl,
          sourceUrl: item.sourceUrl,
          sourceHost: item.sourceHost,
          hasRealPhoto: true,
        });
      }

      for (const item of catalogImages) {
        if (options.length >= 7) break;
        if (seenImages.has(item.imageUrl)) continue;
        seenImages.add(item.imageUrl);
        options.push({
          id: crypto.randomUUID(),
          title: item.title,
          subtitle: item.subtitle,
          imageUrl: `/api/image-proxy?url=${encodeURIComponent(item.imageUrl)}`,
          originalImageUrl: item.imageUrl,
          sourceUrl: item.sourceUrl,
          sourceHost: item.sourceHost,
          hasRealPhoto: true,
        });
      }

      const textCandidates = geminiData.parsedList || [];
      let fallbackIdx = 0;
      while (options.length < 7) {
        const meta = textCandidates[fallbackIdx] || geminiData.candidates[fallbackIdx];
        const title = meta?.title || `${cleanQuery} — Opción ${options.length + 1}`;
        const subtitle = meta?.subtitle || 'Catálogo estándar AlExpressVE';
        const sourceUrl =
          meta?.url && /^https?:\/\//i.test(meta.url)
            ? meta.url
            : `https://www.google.com/search?q=${encodeURIComponent(cleanQuery)}`;
        let sourceHost = 'google.com';
        try {
          sourceHost = new URL(sourceUrl).hostname.replace(/^www\./, '');
        } catch {
          // ignore
        }
        const svgUrl = buildFallbackProductSvgUrl(title, subtitle, options.length + 1);
        options.push({
          id: crypto.randomUUID(),
          title,
          subtitle,
          imageUrl: svgUrl,
          originalImageUrl: svgUrl,
          sourceUrl,
          sourceHost,
          hasRealPhoto: false,
        });
        fallbackIdx++;
      }

      res.json({
        query: cleanQuery,
        options: options.slice(0, 7),
        groundedWithGemini: Boolean(ai),
      });
    } catch (err) {
      console.error('Error en búsqueda de producto:', err);
      res.status(500).json({ error: 'No se pudo completar la búsqueda en Google para este producto.' });
    }
  });

  app.get('/api/image-proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    if (!rawUrl) {
      res.status(400).send('URL requerida');
      return;
    }
    try {
      const target = await assertSafeExternalUrl(rawUrl);
      const upstream = await fetch(target.toString(), {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!upstream.ok) {
        res.status(404).send('Imagen no disponible');
        return;
      }
      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      if (!ct.startsWith('image/')) {
        res.status(415).send('Contenido no es imagen');
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length > 5 * 1024 * 1024) {
        res.status(413).send('Imagen demasiado grande');
        return;
      }
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buf);
    } catch {
      res.status(400).send('URL bloqueada o inaccesible');
    }
  });

  app.get('/api/product-card-svg', (req, res) => {
    const escapeXml = (s: string) =>
      s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c] || c));
    const title = escapeXml(String(req.query.title || 'Producto').slice(0, 38));
    const sub = escapeXml(String(req.query.sub || 'AlExpressVE').slice(0, 32));
    const idx = Number(req.query.idx || 1);
    const palettes = [
      ['#FFF1F2', '#BE123C'],
      ['#ECFDF5', '#065F46'],
      ['#F1F5F9', '#0F172A'],
      ['#FEF3C7', '#92400E'],
    ];
    const [bg, fg] = palettes[(idx - 1) % palettes.length];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
      <rect width="400" height="300" fill="${bg}"/>
      <rect x="24" y="24" width="352" height="252" rx="16" fill="#FFFFFF" stroke="#E2E8F0"/>
      <rect x="156" y="54" width="88" height="88" rx="20" fill="${bg}"/>
      <path d="M180 86h40l6 34h-52l6-34zm8 0a12 12 0 0 1 24 0" fill="none" stroke="${fg}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="200" y="184" text-anchor="middle" font-family="system-ui, sans-serif" font-size="17" font-weight="700" fill="#0F172A">${title}</text>
      <text x="200" y="212" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="#64748B">${sub}</text>
      <text x="200" y="246" text-anchor="middle" font-family="monospace" font-size="11" fill="${fg}">Imagen estándar #${idx}</text>
    </svg>`;
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.send(svg);
  });

  const distDir = path.resolve(__dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    app.use(express.static(distDir));
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AlExpressVE server listening on http://localhost:${PORT}`);
  });
}

createApp();
