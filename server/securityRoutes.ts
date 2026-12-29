import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { FieldValue, type DocumentReference, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  calculateStoreDeliveryFee,
  calculateSubOrderFinancials,
  round2,
} from '../src/lib/commission.ts';
import { isInsideVenezuela } from '../src/lib/venezuela.ts';
import type { DeliveryConfig, DeliveryZoneTariff, StoreLocation } from '../src/types.ts';
import {
  getFirebaseAdmin,
  isFirebaseAdminReady,
  isDefaultSuperAdminEmail,
  resolveAdminDirectoryAuthorization,
} from './firebaseAdmin.ts';

export interface VerifiedTokenClaims {
  uid: string;
  email?: string;
  emailVerified?: boolean;
}

export interface AuthedRequest extends Request {
  uid?: string;
  claims?: VerifiedTokenClaims;
}

export interface HttpStatusError extends Error {
  status?: number;
}

function httpError(message: string, status: number): HttpStatusError {
  return Object.assign(new Error(message), { status });
}

/**
 * Revoking a family recipient also invalidates every unused delivery code
 * already issued to that recipient. The caller supplies refs discovered by
 * a server-side query; all documents are re-read inside this transaction.
 */
export async function executeRevokeBuyerFamilyRecipientTransaction(
  db: Firestore,
  params: {
    buyerUid: string;
    recipientId: string;
    pendingAuthorizationRefs: DocumentReference[];
  },
) {
  const buyerRef = db.collection('compradores_alexpress').doc(params.buyerUid);
  return db.runTransaction(async (tx) => {
    const [buyerSnap, ...authorizationSnaps] = await Promise.all([
      tx.get(buyerRef),
      ...params.pendingAuthorizationRefs.map((ref) => tx.get(ref)),
    ]);
    if (!buyerSnap.exists) throw httpError('No se encontró el perfil del comprador.', 404);
    const raw = buyerSnap.data() || {};
    const existing = Array.isArray(raw.family_recipients)
      ? raw.family_recipients as Record<string, unknown>[]
      : [];
    if (!existing.some((item) => item.id === params.recipientId)) {
      throw httpError('No se encontró el familiar.', 404);
    }
    const now = new Date().toISOString();
    const next = existing.map((item) => item.id === params.recipientId
      ? {
          ...item,
          active: false,
          nombre: '',
          parentesco: '',
          telefono: '',
          authorization_status: 'revoked',
          revoked_at: now,
          personal_data_erased_at: now,
        }
      : item);

    const invalidated: string[] = [];
    authorizationSnaps.forEach((snap, index) => {
      if (!snap.exists) return;
      const data = snap.data() || {};
      const authorization = data.delivery_authorization && typeof data.delivery_authorization === 'object'
        ? data.delivery_authorization as Record<string, unknown>
        : {};
      if (
        String(data.comprador_uid || '') === params.buyerUid &&
        String(authorization.recipient_id || '') === params.recipientId &&
        authorization.used !== true
      ) {
        tx.update(params.pendingAuthorizationRefs[index], {
          delivery_authorization: FieldValue.delete(),
          updated_at: FieldValue.serverTimestamp(),
        });
        invalidated.push(params.pendingAuthorizationRefs[index].id);
      }
    });

    tx.update(buyerRef, {
      family_recipients: next,
      updated_at: FieldValue.serverTimestamp(),
    });
    writeServerAudit(tx, db, {
      actorUid: params.buyerUid,
      actorName: 'Comprador',
      actorRole: 'comprador',
      action: 'BUYER_FAMILY_RECIPIENT_REVOKED',
      targetType: 'comprador_familiar',
      targetId: params.recipientId,
      details: `El comprador revocó un receptor familiar y se invalidaron ${invalidated.length} códigos de entrega pendientes.`,
    });
    return { recipients: next, invalidatedAuthorizationCount: invalidated.length };
  });
}

export function parseStoreDeliveryConfigFromRaw(d: Record<string, unknown>): DeliveryConfig {
  const modeRaw = String(d.delivery_modo || (d.delivery_habilitado ? 'flat' : 'disabled'));
  const mode: DeliveryConfig['mode'] =
    modeRaw === 'free' || modeRaw === 'flat' || modeRaw === 'zones' || modeRaw === 'disabled'
      ? modeRaw
      : d.delivery_habilitado
        ? 'flat'
        : 'disabled';
  const rawZones = Array.isArray(d.delivery_zonas) ? d.delivery_zonas : [];
  const zones: DeliveryZoneTariff[] = rawZones
    .filter((z): z is Record<string, unknown> => Boolean(z && typeof z === 'object'))
    .map((z, idx) => ({
      id: String(z.id || `zone_${idx + 1}`).slice(0, 64),
      name: String(z.name || z.nombre || 'Zona').slice(0, 80),
      cityOrState: String(z.cityOrState || z.ciudad_estado || '').slice(0, 80),
      priceUsd: Math.max(0, round2(Number(z.priceUsd ?? z.precio_usd ?? 0))),
      maxDistanceKm:
        typeof (z.maxDistanceKm ?? z.distancia_max_km) === 'number' &&
        Number(z.maxDistanceKm ?? z.distancia_max_km) > 0
          ? Number(z.maxDistanceKm ?? z.distancia_max_km)
          : undefined,
    }));
  const freeOverRaw = Number(d.delivery_gratis_desde_usd ?? d.freeOverUsd ?? 0);
  const flatFeeRaw = Number(d.delivery_tarifa_fija_usd ?? d.delivery_tarifa_usd ?? d.flatFeeUsd ?? 0);
  return {
    mode,
    flatFeeUsd: Number.isFinite(flatFeeRaw) ? Math.max(0, round2(flatFeeRaw)) : 0,
    freeOverUsd: Number.isFinite(freeOverRaw) && freeOverRaw > 0 ? round2(freeOverRaw) : undefined,
    zones,
  };
}

function getEffectiveUnitPrice(prod: Record<string, unknown>, qty: number): number {
  const rawPrice = Number(prod.precio_usd ?? 0);
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
    throw httpError('Precio inválido detectado en el producto.', 400);
  }
  const bulkMin = Number(prod.descuento_cantidad_min ?? 0);
  const bulkPct = Number(prod.descuento_cantidad_pct ?? 0);
  if (bulkMin >= 2 && qty >= Math.floor(bulkMin) && bulkPct > 0 && bulkPct < 100) {
    return Math.max(0.01, round2(rawPrice * (1 - bulkPct / 100)));
  }
  return round2(rawPrice);
}

function normalizeIdempotencyKey(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean) return '';
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(clean)) return '';
  return clean;
}

const TRUSTED_PROOF_HOSTS = new Set([
  'res.cloudinary.com',
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
]);
const MAX_PROOF_DATA_URL_LENGTH = 500_000;
const MAX_PROOF_DECODED_BYTES = 375_000;

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local & cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) return isPrivateOrReservedIp(ip.slice(7));
    if (
      ip.startsWith('fc') ||
      ip.startsWith('fd') ||
      ip.startsWith('fe8') ||
      ip.startsWith('fe9') ||
      ip.startsWith('fea') ||
      ip.startsWith('feb') ||
      ip.startsWith('ff') ||
      ip.startsWith('2001:db8:') ||
      ip.startsWith('2001:0db8:') ||
      ip.startsWith('2001:0:') ||
      ip.startsWith('2001:0000:') ||
      ip.startsWith('2002:') ||
      ip.startsWith('0100:') ||
      ip.startsWith('100:') ||
      ip.startsWith('64:ff9b:')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h || h === 'localhost' || h === '::1' || h === '0.0.0.0') return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return true;
  if (net.isIP(h)) return isPrivateOrReservedIp(h);
  return false;
}

function isTrustedProofStorageHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (isPrivateOrDisallowedHost(h)) return false;
  if (TRUSTED_PROOF_HOSTS.has(h)) return true;
  return /^[a-z0-9-]+\.firebasestorage\.app$/.test(h);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND_TRAILER = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const ACTIVE_PDF_TOKEN_RE = /\/(?:JavaScript|JS|Launch|OpenAction|EmbeddedFile)\b/i;
const IMAGE_POLYGLOT_RE = /<\s*(?:script|!doctype\s+html|html|svg)\b/i;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function hasExpectedFullStructure(mime: string, bytes: Buffer): boolean {
  if (bytes.length < 4 || bytes.length > MAX_PROOF_DECODED_BYTES) return false;

  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    if (bytes.length < 6) return false;
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return false;
    if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return false;
    return !IMAGE_POLYGLOT_RE.test(bytes.toString('latin1'));
  }

  if (mime === 'image/png') {
    if (bytes.length < 33) return false;
    if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
    const ihdrLen = bytes.readUInt32BE(8);
    const ihdrType = bytes.subarray(12, 16).toString('ascii');
    if (ihdrLen !== 13 || ihdrType !== 'IHDR') return false;
    if (!bytes.subarray(bytes.length - 12).equals(PNG_IEND_TRAILER)) return false;
    return !IMAGE_POLYGLOT_RE.test(bytes.toString('latin1'));
  }

  if (mime === 'image/gif') {
    if (bytes.length < 14) return false;
    const head = bytes.subarray(0, 6).toString('ascii');
    if (head !== 'GIF87a' && head !== 'GIF89a') return false;
    if (bytes[bytes.length - 1] !== 0x3b) return false;
    return !IMAGE_POLYGLOT_RE.test(bytes.toString('latin1'));
  }

  if (mime === 'image/webp') {
    if (bytes.length < 16) return false;
    const riff = bytes.subarray(0, 4).toString('ascii');
    const declaredSize = bytes.readUInt32LE(4);
    const webp = bytes.subarray(8, 12).toString('ascii');
    if (riff !== 'RIFF' || webp !== 'WEBP') return false;
    if (declaredSize + 8 !== bytes.length) return false;
    return !IMAGE_POLYGLOT_RE.test(bytes.toString('latin1'));
  }

  if (mime === 'image/avif') {
    if (bytes.length < 16) return false;
    const boxSize = bytes.readUInt32BE(0);
    const box = bytes.subarray(4, 12).toString('ascii');
    if (boxSize < 16 || boxSize > bytes.length) return false;
    if (box !== 'ftypavif' && box !== 'ftypavis' && box !== 'ftypmif1') return false;
    return !IMAGE_POLYGLOT_RE.test(bytes.toString('latin1'));
  }

  if (mime === 'application/pdf') {
    if (bytes.length < 12) return false;
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-') return false;
    const tail = bytes.subarray(Math.max(0, bytes.length - 1024)).toString('latin1');
    if (!tail.includes('%%EOF')) return false;
    const fullLatin1 = bytes.toString('latin1');
    if (ACTIVE_PDF_TOKEN_RE.test(fullLatin1)) return false;
    return true;
  }

  return false;
}

export function isSafeProofUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 5 || trimmed.length > MAX_PROOF_DATA_URL_LENGTH) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) {
    const m = trimmed.match(
      /^data:(image\/(?:jpeg|jpg|png|webp|gif|avif)|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i
    );
    if (!m) return false;
    const mime = m[1].toLowerCase();
    const b64 = m[2].replace(/\s+/g, '');
    if (!b64 || !STRICT_BASE64_RE.test(b64)) return false;
    try {
      const fullBytes = Buffer.from(b64, 'base64');
      if (fullBytes.length < 4 || fullBytes.length > MAX_PROOF_DECODED_BYTES) return false;
      return hasExpectedFullStructure(mime, fullBytes);
    } catch {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    return isTrustedProofStorageHost(parsed.hostname);
  } catch {
    return false;
  }
}

export interface SsrfValidationOptions {
  requireHttps?: boolean;
  allowedHostCheck?: (hostname: string) => boolean;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface ValidatedRemoteTarget {
  url: URL;
  pinnedIp: string;
  ipFamily: 4 | 6;
}

export async function validateRemoteUrlForFetch(
  rawUrl: string,
  options: SsrfValidationOptions = {}
): Promise<ValidatedRemoteTarget> {
  const parsed = new URL(rawUrl);
  const requireHttps = options.requireHttps !== false;
  if (requireHttps && parsed.protocol !== 'https:') {
    throw new Error('Solo se permiten destinos HTTPS.');
  }
  if (!requireHttps && parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Protocolo no permitido.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credenciales incrustadas en URL no permitidas.');
  }
  if (parsed.port && parsed.port !== '443' && !(parsed.protocol === 'http:' && parsed.port === '80')) {
    throw new Error('Puerto no permitido.');
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrDisallowedHost(host)) {
    throw new Error('Host privado o no permitido bloqueado.');
  }
  if (options.allowedHostCheck && !options.allowedHostCheck(host)) {
    throw new Error('Dominio fuera de la lista permitida.');
  }

  const rawHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const ipKind = net.isIP(rawHost);
  if (ipKind) {
    if (isPrivateOrReservedIp(rawHost)) {
      throw new Error('IP privada o reservada bloqueada.');
    }
    return { url: parsed, pinnedIp: rawHost, ipFamily: ipKind === 6 ? 6 : 4 };
  }

  const lookup =
    options.lookupFn ||
    ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  const resolved = await lookup(rawHost);
  if (!resolved.length || resolved.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new Error('La resolución DNS devolvió una IP privada, reservada o vacía.');
  }
  const first = resolved[0];
  return {
    url: parsed,
    pinnedIp: first.address,
    ipFamily: first.family === 6 ? 6 : 4,
  };
}

export async function safeFetchWithRedirectValidation(
  rawUrl: string,
  options: SsrfValidationOptions & {
    maxRedirects?: number;
    maxBytes?: number;
    timeoutMs?: number;
    headers?: Record<string, string>;
    requestFn?: (
      target: ValidatedRemoteTarget,
      headers: Record<string, string>,
      timeoutMs: number,
      maxBytes: number
    ) => Promise<{ status: number; headers: Headers; body: Buffer }>;
  } = {}
): Promise<{ status: number; headers: Headers; body: Buffer; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 3;
  const maxBytes = options.maxBytes ?? MAX_PROOF_DECODED_BYTES;
  const timeoutMs = options.timeoutMs ?? 4500;
  let currentUrl = rawUrl;
  let previousProtocol: string | null = null;

  const defaultRequest = (
    target: ValidatedRemoteTarget,
    headers: Record<string, string>,
    tMs: number,
    mBytes: number
  ) =>
    new Promise<{ status: number; headers: Headers; body: Buffer }>((resolve, reject) => {
      const isHttps = target.url.protocol === 'https:';
      const mod = isHttps ? https : http;
      const rawHost = target.url.hostname.replace(/^\[|\]$/g, '');
      const req = mod.request(
        {
          protocol: target.url.protocol,
          hostname: rawHost,
          port: target.url.port ? Number(target.url.port) : isHttps ? 443 : 80,
          path: `${target.url.pathname}${target.url.search}`,
          method: 'GET',
          headers: { Host: target.url.host, ...headers },
          timeout: tMs,
          lookup: (_h, _o, cb) => cb(null, target.pinnedIp, target.ipFamily),
          ...(isHttps && !net.isIP(rawHost) ? { servername: rawHost } : {}),
        },
        (res) => {
          const outHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') outHeaders.set(k, v);
            else if (Array.isArray(v)) outHeaders.set(k, v.join(', '));
          }
          const status = res.statusCode || 502;
          if (status >= 300 && status < 400) {
            res.resume();
            resolve({ status, headers: outHeaders, body: Buffer.alloc(0) });
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > mBytes) {
              res.destroy();
              req.destroy();
              reject(new Error('Respuesta remota excede el límite permitido.'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => resolve({ status, headers: outHeaders, body: Buffer.concat(chunks) }));
          res.on('error', reject);
        }
      );
      req.on('timeout', () => req.destroy(new Error('Tiempo de espera agotado.')));
      req.on('error', reject);
      req.end();
    });

  const execRequest = options.requestFn || defaultRequest;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const target = await validateRemoteUrlForFetch(currentUrl, options);
    if (previousProtocol === 'https:' && target.url.protocol !== 'https:') {
      throw new Error('Degradación de protocolo en redirección bloqueada.');
    }
    previousProtocol = target.url.protocol;

    const resp = await execRequest(target, options.headers || {}, timeoutMs, maxBytes);
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === maxRedirects) {
        throw new Error('Demasiadas redirecciones o cabecera Location inválida.');
      }
      currentUrl = new URL(location, target.url.toString()).toString();
      continue;
    }
    return { ...resp, finalUrl: target.url.toString() };
  }
  throw new Error('Redirección no permitida.');
}

function writeServerAudit(
  tx: Transaction,
  db: Firestore,
  payload: {
    actorUid: string;
    actorName: string;
    actorRole: 'comprador' | 'vendedor' | 'admin' | 'super_admin' | 'sistema';
    action: string;
    targetType: string;
    targetId: string;
    details: string;
    evidencePresent?: boolean;
  }
) {
  const ref = db.collection('audit_logs').doc();
  tx.set(ref, {
    actor_uid: payload.actorUid,
    actor_nombre: payload.actorName.slice(0, 120) || 'Sistema',
    actor_rol: payload.actorRole,
    accion: payload.action.slice(0, 80),
    tipo_objetivo: payload.targetType.slice(0, 60),
    objetivo_id: payload.targetId.slice(0, 128),
    detalles: payload.details.slice(0, 900),
    origen: 'backend_transaccion',
    ...(payload.evidencePresent !== undefined ? { evidencia_presente: payload.evidencePresent } : {}),
    created_at: FieldValue.serverTimestamp(),
  });
}

export async function executeRecordPinFailureTransaction(
  db: Firestore,
  params: { uid: string; email: string; nowMs: number }
) {
  const uid = String(params.uid || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(uid)) throw httpError('Usuario inválido para registrar el evento PIN.', 400);
  if (!Number.isSafeInteger(params.nowMs) || params.nowMs <= 0) throw httpError('Marca de tiempo inválida.', 400);
  const uidHash = crypto.createHash('sha256').update(uid).digest('hex').slice(0, 32);
  const windowMs = 10 * 60 * 1000;

  return db.runTransaction(async (tx) => {
    const counterRef = db.collection('contadores_antifraude').doc('pin_' + uidHash);
    const counterSnap = await tx.get(counterRef);
    const counterData = counterSnap.data() || {};
    const storedCount = counterData.pin_fallidos_ventana;
    const storedWindowStart = counterData.pin_ventana_inicio_ms;
    const sameWindow =
      typeof storedCount === 'number' && Number.isInteger(storedCount) && storedCount >= 0 &&
      typeof storedWindowStart === 'number' && Number.isSafeInteger(storedWindowStart) &&
      params.nowMs >= storedWindowStart && params.nowMs - storedWindowStart < windowMs;
    const windowStart = sameWindow ? storedWindowStart : params.nowMs;
    const nextCount = Math.min(100, (sameWindow ? storedCount : 0) + 1);
    const alertRef =
      nextCount >= 3 ? db.collection('alertas_antifraude').doc('pin_' + uidHash + '_' + windowStart) : null;
    const alertSnap = alertRef ? await tx.get(alertRef) : null;

    // All reads complete. The per-user counter serializes concurrent reports.
    tx.set(counterRef, {
      usuario_uid: uid,
      pin_fallidos_ventana: nextCount,
      pin_ventana_inicio_ms: windowStart,
      updated_at: FieldValue.serverTimestamp(),
    });

    let alertCreated = false;
    if (alertRef && alertSnap && !alertSnap.exists) {
      const details = 'El cliente autenticado reportó ' + nextCount + ' fallos de PIN en 10 minutos; el reporte no se verifica de forma independiente.';
      tx.set(alertRef, {
        tipo: 'pin_fallido',
        origen_evento: 'reporte_cliente_autenticado_no_verificado',
        usuario_uid: uid,
        usuario_email: String(params.email || '').slice(0, 150),
        usuario_nombre: 'Usuario',
        usuario_rol: 'usuario',
        ip_key: 'not_collected',
        ip_mask: 'No disponible',
        intentos: nextCount,
        detalles: details,
        resuelta: false,
        created_at: FieldValue.serverTimestamp(),
      });
      writeServerAudit(tx, db, {
        actorUid: uid,
        actorName: String(params.email || 'Usuario'),
        actorRole: 'sistema',
        action: 'ALERTA_ANTIFRAUDE_GENERADA',
        targetType: 'alertas_antifraude',
        targetId: alertRef.id,
        details: 'Alerta basada en reportes de fallos de PIN no verificados independientemente para el usuario ' + uid + '.',
      });
      alertCreated = true;
    } else if (alertRef && alertSnap?.exists) {
      const details = 'El cliente autenticado reportó ' + nextCount + ' fallos de PIN en 10 minutos; el reporte no se verifica de forma independiente.';
      const update: Record<string, unknown> = {
        intentos: nextCount,
        detalles: details,
        updated_at: FieldValue.serverTimestamp(),
      };
      if (alertSnap.data()?.resuelta === true) {
        update.resuelta = false;
        update.resuelta_por_uid = FieldValue.delete();
        update.resuelta_por_nombre = FieldValue.delete();
        update.resuelta_at = FieldValue.delete();
        update.reabierta_at = FieldValue.serverTimestamp();
      }
      tx.update(alertRef, update);
    }

    return { ok: true, attempts: nextCount, ...(alertRef ? { alertId: alertRef.id } : {}), alertCreated };
  });
}

function aggregateProductQuantities(rawItems: unknown): Map<string, number> {
  const totals = new Map<string, number>();
  if (!Array.isArray(rawItems)) return totals;
  for (const it of rawItems) {
    const rec = it as Record<string, unknown>;
    const productId = String(rec?.producto_id || rec?.productId || '').trim();
    const qty = Math.max(0, Math.floor(Number(rec?.cantidad ?? rec?.quantity ?? 0)));
    if (!productId || qty <= 0) continue;
    totals.set(productId, (totals.get(productId) || 0) + qty);
  }
  return totals;
}

function ensureAdminSdk(res: Response): Firestore | null {
  const adminState = getFirebaseAdmin();
  if (!isFirebaseAdminReady(adminState) || !adminState.db) {
    res.status(503).json({
      error:
        adminState.publicError ||
        'Operación transaccional no disponible: Firebase Admin SDK no está completamente configurado (proyecto, base de datos y credenciales verificadas).',
      code: 'ADMIN_SDK_NOT_CONFIGURED',
    });
    return null;
  }
  return adminState.db;
}

/* ============================================================================
 * Exported Atomic Transactional Handlers (strictly ALL reads BEFORE writes)
 * ============================================================================ */

export interface CheckoutGroupInput {
  merchantId?: string;
  storeSlug?: string;
  items?: Array<{ productId?: string; quantity?: number }>;
}

export function computePaymentReferenceKey(
  paymentMethod: string,
  paymentBankOrigin: string,
  cleanRef: string
): string {
  const normMethod = String(paymentMethod || '').trim().toLowerCase();
  const normBank = String(paymentBankOrigin || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const normRef = String(cleanRef || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `pref_${crypto.createHash('sha256').update(`${normMethod}|${normBank}|${normRef}`).digest('hex')}`;
}

export function computeProofUrlKey(cleanProofUrl: string): string {
  const normUrl = String(cleanProofUrl || '').trim();
  return `purl_${crypto.createHash('sha256').update(normUrl).digest('hex')}`;
}

export async function executeCreateOrderTransaction(
  db: Firestore,
  params: {
    uid: string;
    idempotencyKey: string;
    cleanAddress: string;
    lat: number;
    lng: number;
    paymentMethod: 'pago_movil' | 'transferencia';
    paymentBankOrigin: string;
    cleanRef: string;
    paymentDateTime: string;
    cleanProofUrl: string;
    rate: number;
    rateSource: string;
    groups: CheckoutGroupInput[];
    paymentAiAssessment?: Record<string, unknown>;
  }
) {
  const buyerLocation: StoreLocation = { lat: params.lat, lng: params.lng, country: 'VE', source: 'map_click' };
  const refUsageKey = computePaymentReferenceKey(params.paymentMethod, params.paymentBankOrigin, params.cleanRef);
  const proofUsageKey = computeProofUrlKey(params.cleanProofUrl);

  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS ---
    const idemRef = db.collection('idempotencias_checkout').doc(`${params.uid}_${params.idempotencyKey}`);
    const idemSnap = await tx.get(idemRef);
    if (idemSnap.exists) {
      return {
        ...(idemSnap.data() as {
          masterPurchaseId: string;
          subOrderIds: string[];
          grandTotalUsd: number;
          grandTotalVes: number;
          exchangeRate: number;
          rateSource: string;
        }),
        idempotentReplay: true,
      };
    }

    const refUsageRef = db.collection('referencias_pago_usadas').doc(refUsageKey);
    const proofUsageRef = db.collection('comprobantes_pago_usados').doc(proofUsageKey);
    const [refUsageSnap, proofUsageSnap] = await Promise.all([
      tx.get(refUsageRef),
      tx.get(proofUsageRef),
    ]);
    if (refUsageSnap.exists || proofUsageSnap.exists) {
      throw httpError(
        'Esta referencia bancaria o comprobante ya fue utilizado en otro pedido.',
        409
      );
    }

    const buyerRef = db.collection('compradores_alexpress').doc(params.uid);
    const buyerSnap = await tx.get(buyerRef);
    if (!buyerSnap.exists) throw httpError('Perfil de comprador no encontrado.', 403);
    const buyerData = buyerSnap.data() || {};
    if (buyerData.cuenta_suspendida === true) {
      throw httpError('Tu cuenta de comprador está suspendida.', 403);
    }
    if (buyerData.kyc_estado !== 'approved') {
      throw httpError('Debes tener tu verificación KYC aprobada antes de comprar.', 403);
    }

    if (!Number.isFinite(params.rate) || params.rate <= 0) {
      throw httpError('Tasa de cambio no válida para calcular la compra.', 503);
    }

    const validatedGroups: Array<{
      merchantId: string;
      storeSlug: string;
      items: Array<{ productId: string; qty: number }>;
    }> = [];
    const seenMerchants = new Set<string>();
    const uniqueProductIds = new Set<string>();

    for (const g of params.groups) {
      const merchantId = String(g.merchantId || '').trim();
      const storeSlug = String(g.storeSlug || '').trim().toLowerCase();
      if (!merchantId || !Array.isArray(g.items) || g.items.length === 0 || g.items.length > 100) {
        throw httpError('Estructura de tienda o productos inválida.', 400);
      }
      if (seenMerchants.has(merchantId)) {
        throw httpError('No se permite duplicar una misma tienda en el mismo checkout.', 400);
      }
      seenMerchants.add(merchantId);
      const lineQtyMap = new Map<string, number>();
      for (const it of g.items) {
        const productId = String(it.productId || '').trim();
        const qty = Math.floor(Number(it.quantity));
        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(productId) || !Number.isInteger(qty) || qty < 1 || qty > 9999) {
          throw httpError('Producto o cantidad inválida.', 400);
        }
        lineQtyMap.set(productId, (lineQtyMap.get(productId) || 0) + qty);
        uniqueProductIds.add(productId);
      }
      validatedGroups.push({
        merchantId,
        storeSlug,
        items: Array.from(lineQtyMap.entries()).map(([productId, qty]) => ({ productId, qty })),
      });
    }

    // Read all stores before any writes
    const storeDataList: Array<Record<string, unknown>> = [];
    for (const vg of validatedGroups) {
      let storeData: Record<string, unknown> | null = null;
      if (vg.storeSlug && /^[a-z0-9-]+$/.test(vg.storeSlug)) {
        const storeSnap = await tx.get(db.collection('tiendas_publicas').doc(vg.storeSlug));
        if (storeSnap.exists && storeSnap.data()?.vendedor_uid === vg.merchantId) {
          storeData = storeSnap.data() || null;
        }
      }
      if (!storeData) {
        const qSnap = await tx.get(
          db.collection('tiendas_publicas').where('vendedor_uid', '==', vg.merchantId).limit(1)
        );
        storeData = qSnap.docs[0]?.data() || null;
      }
      if (!storeData || storeData.vendedor_uid !== vg.merchantId) {
        throw httpError('Una tienda del carrito no existe o no está publicada.', 400);
      }
      if (storeData.cuenta_suspendida === true) {
        throw httpError(`"${String(storeData.nombre_tienda || 'Tienda')}" está suspendida.`, 400);
      }
      storeDataList.push(storeData);
    }

    // Read all unique products before any writes
    const productCache = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of uniqueProductIds) {
      const prodRef = db.collection('productos_alexpress').doc(productId);
      const prodSnap = await tx.get(prodRef);
      if (!prodSnap.exists) {
        throw httpError('Un producto del carrito ya no existe en el catálogo.', 400);
      }
      productCache.set(productId, { ref: prodRef, data: prodSnap.data() || {} });
    }

    // --- VALIDATION & CALCULATION (no Firestore reads past this point) ---
    const totalRequestedQty = new Map<string, number>();
    const groupPlans: Array<{
      merchantId: string;
      storeSlug: string;
      storeName: string;
      zoneLabel: string;
      items: Array<Record<string, unknown>>;
      fin: ReturnType<typeof calculateSubOrderFinancials>;
    }> = [];

    for (let gi = 0; gi < validatedGroups.length; gi++) {
      const vg = validatedGroups[gi];
      const storeData = storeDataList[gi];
      let productsSubtotal = 0;
      const lineItems: Array<Record<string, unknown>> = [];

      for (const it of vg.items) {
        const cached = productCache.get(it.productId)!;
        const pData = cached.data;
        if (pData.vendedor_uid !== vg.merchantId) {
          throw httpError('Producto inválido o no pertenece a la tienda.', 400);
        }
        const approval = String(pData.estado_aprobacion || 'approved');
        if (pData.bloqueado_admin === true || pData.disponible === false || approval !== 'approved') {
          throw httpError(`"${String(pData.nombre || 'Producto')}" no está disponible ni aprobado para venta.`, 400);
        }
        const nextTotalQty = (totalRequestedQty.get(it.productId) || 0) + it.qty;
        const availStock = Number(pData.stock ?? 0);
        if (!Number.isFinite(availStock) || availStock < nextTotalQty) {
          throw httpError(`Stock insuficiente para "${String(pData.nombre || 'Producto')}".`, 409);
        }
        totalRequestedQty.set(it.productId, nextTotalQty);

        const unitPrice = getEffectiveUnitPrice(pData, it.qty);
        const lineSubtotal = round2(unitPrice * it.qty);
        productsSubtotal = round2(productsSubtotal + lineSubtotal);
        lineItems.push({
          producto_id: it.productId,
          nombre: String(pData.nombre || 'Producto').slice(0, 140),
          cantidad: it.qty,
          precio_usd: unitPrice,
          subtotal_usd: lineSubtotal,
          imagen_url: String(pData.foto_url || pData.imagen_url || ''),
        });
      }

      const storeLoc: StoreLocation | null =
        typeof storeData.ubicacion_lat === 'number' && typeof storeData.ubicacion_lng === 'number'
          ? { lat: storeData.ubicacion_lat, lng: storeData.ubicacion_lng, country: 'VE', source: 'map_click' }
          : null;
      const deliveryCalc = calculateStoreDeliveryFee({
        deliveryEnabled: Boolean(storeData.delivery_habilitado),
        deliveryConfig: parseStoreDeliveryConfigFromRaw(storeData),
        storeLocation: storeLoc,
        buyerLocation,
        buyerAddressText: params.cleanAddress,
        productsSubtotalUsd: productsSubtotal,
      });
      if (!deliveryCalc.available) {
        throw httpError(deliveryCalc.reason || 'La tienda no tiene delivery activo para tu ubicación.', 400);
      }

      // Strict commercial rule: 20% commission on products ONLY, 80% store net, 0% delivery.
      const fin = calculateSubOrderFinancials(productsSubtotal, deliveryCalc.feeUsd, params.rate);
      groupPlans.push({
        merchantId: vg.merchantId,
        storeSlug: String(storeData.slug || vg.storeSlug),
        storeName: String(storeData.nombre_tienda || 'Tienda AlExpressVE'),
        zoneLabel: deliveryCalc.zoneLabel,
        items: lineItems,
        fin,
      });
    }

    // --- PHASE 2: ALL WRITES ---
    const masterRef = db.collection('compras_generales').doc();
    const subOrderIds: string[] = [];
    let productsSubtotalSum = 0;
    let deliveryTotalSum = 0;

    for (const gp of groupPlans) {
      productsSubtotalSum = round2(productsSubtotalSum + gp.fin.productsSubtotalUsd);
      deliveryTotalSum = round2(deliveryTotalSum + gp.fin.deliveryCostUsd);
      const subRef = db.collection('subpedidos_alexpress').doc();
      subOrderIds.push(subRef.id);
      tx.set(subRef, {
        compra_general_id: masterRef.id,
        comprador_uid: params.uid,
        nombre_comprador: String(buyerData.nombre_completo || 'Comprador').slice(0, 120),
        telefono_comprador: String(buyerData.telefono || '').slice(0, 30),
        vendedor_uid: gp.merchantId,
        slug_tienda: gp.storeSlug,
        nombre_tienda: gp.storeName,
        direccion_entrega: params.cleanAddress,
        ubicacion_lat: params.lat,
        ubicacion_lng: params.lng,
        zona_delivery: gp.zoneLabel,
        productos: gp.items,
        subtotal_productos_usd: gp.fin.productsSubtotalUsd,
        costo_delivery_usd: gp.fin.deliveryCostUsd,
        comision_alexpress_usd: gp.fin.alExpressCommissionUsd,
        ganancia_tienda_usd: gp.fin.storeNetProductsUsd,
        total_cobro_usd: gp.fin.totalChargeUsd,
        tasa_bcv: params.rate,
        fuente_tasa: params.rateSource,
        estado_pago: 'submitted',
        estado: 'Comprobante enviado',
        estado_liquidacion: 'Pendiente de entrega',
        solicitud_cancelacion: false,
        estado_cancelacion: 'none',
        stock_restaurado: false,
        archivado: false,
        resenado: false,
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    const grandTotalUsd = round2(productsSubtotalSum + deliveryTotalSum);
    const grandTotalVes = round2(grandTotalUsd * params.rate);

    tx.set(masterRef, {
      comprador_uid: params.uid,
      nombre_comprador: String(buyerData.nombre_completo || 'Comprador').slice(0, 120),
      telefono_comprador: String(buyerData.telefono || '').slice(0, 30),
      direccion_entrega: params.cleanAddress,
      ubicacion_lat: params.lat,
      ubicacion_lng: params.lng,
      metodo_pago: params.paymentMethod,
      banco_origen: params.paymentBankOrigin,
      referencia_pago: params.cleanRef,
      fecha_hora_pago: params.paymentDateTime,
      comprobante_url: params.cleanProofUrl,
      ai_precheck_estado: String(params.paymentAiAssessment?.status || 'inconclusive'),
      ai_precheck_confianza: Number(params.paymentAiAssessment?.confidence || 0),
      ai_precheck_flags: Array.isArray(params.paymentAiAssessment?.flags) ? params.paymentAiAssessment!.flags : ['ai_not_available'],
      ai_review_summary: String(params.paymentAiAssessment?.summary || 'Análisis de comprobante no disponible; requiere revisión humana.').slice(0, 500),
      ai_precheck_details: Array.isArray(params.paymentAiAssessment?.details) ? params.paymentAiAssessment!.details : [],
      ai_extracted_reference: typeof params.paymentAiAssessment?.extractedReference === 'string' ? String(params.paymentAiAssessment.extractedReference).slice(0, 80) : '',
      ai_extracted_bank: typeof params.paymentAiAssessment?.extractedBank === 'string' ? String(params.paymentAiAssessment.extractedBank).slice(0, 100) : '',
      ai_extracted_amount: typeof params.paymentAiAssessment?.extractedAmount === 'number' ? params.paymentAiAssessment.extractedAmount : null,
      ai_reference_matches: typeof params.paymentAiAssessment?.referenceMatches === 'boolean' ? params.paymentAiAssessment.referenceMatches : null,
      ai_bank_matches: typeof params.paymentAiAssessment?.bankMatches === 'boolean' ? params.paymentAiAssessment.bankMatches : null,
      ai_amount_matches: typeof params.paymentAiAssessment?.amountMatches === 'boolean' ? params.paymentAiAssessment.amountMatches : null,
      ai_metadata_present: params.paymentAiAssessment?.metadataPresent === true,
      ai_metadata_software: Array.isArray(params.paymentAiAssessment?.metadataSoftware) ? params.paymentAiAssessment!.metadataSoftware : [],
      ai_precheck_evaluated_at: FieldValue.serverTimestamp(),
      estado_pago: 'submitted',
      verificacion_bancaria_automatica: false,
      subtotal_productos_usd: productsSubtotalSum,
      total_delivery_usd: deliveryTotalSum,
      total_general_usd: grandTotalUsd,
      total_general_ves: grandTotalVes,
      tasa_bcv: params.rate,
      fuente_tasa: params.rateSource,
      subpedidos_ids: subOrderIds,
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });

    for (const [productId, qty] of totalRequestedQty.entries()) {
      const cached = productCache.get(productId)!;
      const prevStock = Number(cached.data.stock ?? 0);
      const prevSales = Number(cached.data.ventas_totales ?? 0);
      const nextStock = prevStock - qty;
      tx.update(cached.ref, {
        stock: nextStock,
        ventas_totales: prevSales + qty,
        disponible: nextStock > 0,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    const summary = {
      masterPurchaseId: masterRef.id,
      subOrderIds,
      grandTotalUsd,
      grandTotalVes,
      exchangeRate: params.rate,
      rateSource: params.rateSource,
    };

    tx.set(idemRef, {
      ...summary,
      buyer_uid: params.uid,
      created_at: FieldValue.serverTimestamp(),
    });

    tx.create(refUsageRef, {
      master_purchase_id: masterRef.id,
      metodo_pago: params.paymentMethod,
      created_at: FieldValue.serverTimestamp(),
    });

    tx.create(proofUsageRef, {
      master_purchase_id: masterRef.id,
      created_at: FieldValue.serverTimestamp(),
    });

    writeServerAudit(tx, db, {
      actorUid: params.uid,
      actorName: String(buyerData.nombre_completo || 'Comprador'),
      actorRole: 'comprador',
      action: 'COMPRA_CREADA_SERVIDOR',
      targetType: 'compra_general',
      targetId: masterRef.id,
      details: `Compra autoritativa creada en servidor (${subOrderIds.length} tiendas, $${grandTotalUsd.toFixed(2)} USD). Pago pendiente de verificación manual administrativa.`,
      evidencePresent: true,
    });

    return { ...summary, idempotentReplay: false };
  });
}

export async function executeResubmitMasterPaymentTransaction(
  db: Firestore,
  params: {
    masterPurchaseId: string;
    uid: string;
    paymentMethod: 'pago_movil' | 'transferencia';
    paymentBankOrigin: string;
    paymentReference: string;
    paymentDateTime: string;
    proofUrl: string;
    paymentAiAssessment?: Record<string, unknown>;
  }
) {
  const cleanBank = params.paymentBankOrigin.trim().slice(0, 80);
  const cleanRef = params.paymentReference.trim().slice(0, 60);
  if (cleanBank.length < 2 || cleanRef.length < 4) {
    throw httpError('Banco y referencia de pago son obligatorios.', 400);
  }
  if (!isSafeProofUrl(params.proofUrl)) {
    throw httpError('El comprobante no tiene un formato o URL seguro.', 400);
  }

  const refUsageKey = computePaymentReferenceKey(params.paymentMethod, cleanBank, cleanRef);
  const proofUsageKey = computeProofUrlKey(params.proofUrl);
  return db.runTransaction(async (tx) => {
    const masterRef = db.collection('compras_generales').doc(params.masterPurchaseId);
    const masterSnap = await tx.get(masterRef);
    if (!masterSnap.exists) throw httpError('Compra no encontrada.', 404);
    const md = masterSnap.data() || {};
    if (String(md.comprador_uid || '') !== params.uid) {
      throw httpError('No tienes permiso para reenviar este comprobante.', 403);
    }
    const state = String(md.estado_pago || '');
    if (state !== 'rejected' && state !== 'pending_proof') {
      throw httpError('La compra no admite reenvío de comprobante en su estado actual.', 409);
    }

    const subSnap = await tx.get(
      db.collection('subpedidos_alexpress').where('compra_general_id', '==', params.masterPurchaseId)
    );
    const refUsageRef = db.collection('referencias_pago_usadas').doc(refUsageKey);
    const proofUsageRef = db.collection('comprobantes_pago_usados').doc(proofUsageKey);
    const [refUsageSnap, proofUsageSnap] = await Promise.all([
      tx.get(refUsageRef),
      tx.get(proofUsageRef),
    ]);
    const refOwner = String(refUsageSnap.data()?.master_purchase_id || '');
    const proofOwner = String(proofUsageSnap.data()?.master_purchase_id || '');
    if (refUsageSnap.exists && refOwner !== params.masterPurchaseId) {
      throw httpError('Esta referencia bancaria ya está asociada a otra compra. El comprobante queda sin enviar y requiere revisión humana.', 409);
    }
    if (proofUsageSnap.exists && proofOwner !== params.masterPurchaseId) {
      throw httpError('Este archivo de comprobante ya fue utilizado en otra compra. No se puede reutilizar.', 409);
    }

    tx.update(masterRef, {
      metodo_pago: params.paymentMethod,
      banco_origen: cleanBank,
      referencia_pago: cleanRef,
      fecha_hora_pago: params.paymentDateTime.trim().slice(0, 60) || new Date().toISOString().slice(0, 16),
      comprobante_url: params.proofUrl,
      estado_pago: 'submitted',
      motivo_rechazo_pago: '',
      verificacion_bancaria_automatica: false,
      verificacion_manual_admin: false,
      payment_reference_conflict: false,
      ai_precheck_estado: String(params.paymentAiAssessment?.status || 'inconclusive'),
      ai_precheck_confianza: Number(params.paymentAiAssessment?.confidence || 0),
      ai_precheck_flags: Array.isArray(params.paymentAiAssessment?.flags) ? params.paymentAiAssessment!.flags : ['ai_not_available'],
      ai_review_summary: String(params.paymentAiAssessment?.summary || 'Análisis de comprobante no disponible; requiere revisión humana.').slice(0, 500),
      ai_precheck_evaluated_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });
    for (const subDoc of subSnap.docs) {
      const sd = subDoc.data() || {};
      if (sd.estado_pago === 'rejected' || sd.estado_pago === 'pending_proof') {
        tx.update(subDoc.ref, {
          estado: 'Comprobante enviado',
          estado_pago: 'submitted',
          updated_at: FieldValue.serverTimestamp(),
        });
      }
    }
    if (!refUsageSnap.exists) {
      tx.create(refUsageRef, {
        master_purchase_id: params.masterPurchaseId,
        buyer_uid: params.uid,
        metodo_pago: params.paymentMethod,
        banco_origen: cleanBank,
        reference_last4: cleanRef.replace(/[^A-Za-z0-9]/g, '').slice(-4),
        created_at: FieldValue.serverTimestamp(),
        source: 'payment_resubmission',
      });
    }
    if (!proofUsageSnap.exists) {
      tx.create(proofUsageRef, {
        master_purchase_id: params.masterPurchaseId,
        buyer_uid: params.uid,
        created_at: FieldValue.serverTimestamp(),
        source: 'payment_resubmission',
      });
    }
    writeServerAudit(tx, db, {
      actorUid: params.uid,
      actorName: String(md.nombre_comprador || 'Comprador'),
      actorRole: 'comprador',
      action: 'PAYMENT_PROOF_RESUBMITTED_SERVER',
      targetType: 'compra_general',
      targetId: params.masterPurchaseId,
      details: 'Nuevo comprobante enviado; referencia y archivo reservados transaccionalmente para revisión manual.',
      evidencePresent: true,
    });
    return { ok: true as const, paymentStatus: 'submitted' as const };
  });
}

export async function executeCreateFiadoTransaction(
  db: Firestore,
  params: {
    uid: string;
    idempotencyKey: string;
    cleanAddress: string;
    lat: number;
    lng: number;
    notes: string;
    rate: number;
    groups: CheckoutGroupInput[];
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS BEFORE ANY WRITE (fixes multi-store read-after-write bug) ---
    const idemRef = db.collection('idempotencias_checkout').doc(`fiado_${params.uid}_${params.idempotencyKey}`);
    const idemSnap = await tx.get(idemRef);
    if (idemSnap.exists) {
      return { ...(idemSnap.data() as { saleIds: string[] }), idempotentReplay: true };
    }

    const buyerSnap = await tx.get(db.collection('compradores_alexpress').doc(params.uid));
    if (!buyerSnap.exists) throw httpError('Perfil de comprador no encontrado.', 403);
    const buyer = buyerSnap.data() || {};
    if (buyer.cuenta_suspendida === true || buyer.kyc_estado !== 'approved') {
      throw httpError('Cuenta no elegible para solicitar Fiado.', 403);
    }

    if (!Number.isFinite(params.rate) || params.rate <= 0) {
      throw httpError('Tasa de cambio no válida para calcular el fiado.', 503);
    }

    const validatedGroups: Array<{
      merchantId: string;
      storeSlug: string;
      items: Array<{ productId: string; qty: number }>;
    }> = [];
    const seenMerchants = new Set<string>();
    const uniqueProductIds = new Set<string>();

    for (const g of params.groups) {
      const merchantId = String(g.merchantId || '').trim();
      const storeSlug = String(g.storeSlug || '').trim().toLowerCase();
      if (!merchantId || !Array.isArray(g.items) || g.items.length === 0 || g.items.length > 100) {
        throw httpError('Tienda o productos inválidos en Fiado.', 400);
      }
      if (seenMerchants.has(merchantId)) {
        throw httpError('No se permite duplicar una misma tienda en el mismo fiado.', 400);
      }
      seenMerchants.add(merchantId);
      const lineQtyMap = new Map<string, number>();
      for (const it of g.items) {
        const productId = String(it.productId || '').trim();
        const qty = Math.floor(Number(it.quantity));
        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(productId) || !Number.isInteger(qty) || qty < 1 || qty > 9999) {
          throw httpError('Producto o cantidad inválida.', 400);
        }
        lineQtyMap.set(productId, (lineQtyMap.get(productId) || 0) + qty);
        uniqueProductIds.add(productId);
      }
      validatedGroups.push({
        merchantId,
        storeSlug,
        items: Array.from(lineQtyMap.entries()).map(([productId, qty]) => ({ productId, qty })),
      });
    }

    const storeDataList: Array<Record<string, unknown>> = [];
    for (const vg of validatedGroups) {
      let sData: Record<string, unknown> | null = null;
      if (vg.storeSlug && /^[a-z0-9-]+$/.test(vg.storeSlug)) {
        const storeSnap = await tx.get(db.collection('tiendas_publicas').doc(vg.storeSlug));
        if (storeSnap.exists && storeSnap.data()?.vendedor_uid === vg.merchantId) {
          sData = storeSnap.data() || null;
        }
      }
      if (!sData) {
        const qSnap = await tx.get(
          db.collection('tiendas_publicas').where('vendedor_uid', '==', vg.merchantId).limit(1)
        );
        sData = qSnap.docs[0]?.data() || null;
      }
      if (!sData || sData.vendedor_uid !== vg.merchantId || sData.cuenta_suspendida === true) {
        throw httpError('Tienda no válida o suspendida.', 400);
      }
      storeDataList.push(sData);
    }

    const productCache = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of uniqueProductIds) {
      const prodRef = db.collection('productos_alexpress').doc(productId);
      const pSnap = await tx.get(prodRef);
      if (!pSnap.exists) {
        throw httpError('Un producto del carrito de Fiado ya no existe.', 400);
      }
      productCache.set(productId, { ref: prodRef, data: pSnap.data() || {} });
    }

    // --- VALIDATE & PLAN (no reads past this point) ---
    const totalRequestedQty = new Map<string, number>();
    const plans: Array<{
      merchantId: string;
      storeSlug: string;
      storeName: string;
      zoneLabel: string;
      items: Array<Record<string, unknown>>;
      totalUnidades: number;
      productsSubtotal: number;
      deliveryFee: number;
      totalUsd: number;
    }> = [];

    for (let gi = 0; gi < validatedGroups.length; gi++) {
      const vg = validatedGroups[gi];
      const sData = storeDataList[gi];
      let productsSubtotal = 0;
      const items: Array<Record<string, unknown>> = [];

      for (const it of vg.items) {
        const cached = productCache.get(it.productId)!;
        const pData = cached.data;
        if (
          pData.vendedor_uid !== vg.merchantId ||
          pData.bloqueado_admin === true ||
          (pData.estado_aprobacion || 'approved') !== 'approved'
        ) {
          throw httpError('Producto no disponible para Fiado.', 400);
        }
        const nextTotalQty = (totalRequestedQty.get(it.productId) || 0) + it.qty;
        const availStock = Number(pData.stock ?? 0);
        if (!Number.isFinite(availStock) || availStock < nextTotalQty) {
          throw httpError(`Stock insuficiente para "${String(pData.nombre || 'Producto')}".`, 409);
        }
        totalRequestedQty.set(it.productId, nextTotalQty);

        const unitPrice = getEffectiveUnitPrice(pData, it.qty);
        const subtotal = round2(unitPrice * it.qty);
        productsSubtotal = round2(productsSubtotal + subtotal);
        items.push({
          producto_id: it.productId,
          nombre: String(pData.nombre || 'Producto').slice(0, 140),
          cantidad: it.qty,
          precio_usd: unitPrice,
          subtotal_usd: subtotal,
        });
      }

      const storeLoc: StoreLocation | null =
        typeof sData.ubicacion_lat === 'number' && typeof sData.ubicacion_lng === 'number'
          ? { lat: sData.ubicacion_lat, lng: sData.ubicacion_lng, country: 'VE', source: 'map_click' }
          : null;
      const delCalc = calculateStoreDeliveryFee({
        deliveryEnabled: Boolean(sData.delivery_habilitado),
        deliveryConfig: parseStoreDeliveryConfigFromRaw(sData),
        storeLocation: storeLoc,
        buyerLocation: { lat: params.lat, lng: params.lng, country: 'VE', source: 'map_click' },
        buyerAddressText: params.cleanAddress,
        productsSubtotalUsd: productsSubtotal,
      });
      if (!delCalc.available) {
        throw httpError('Tienda sin delivery activo para Fiado.', 400);
      }

      const totalUnidades = items.reduce((acc, it) => acc + Number(it.cantidad || 0), 0);
      plans.push({
        merchantId: vg.merchantId,
        storeSlug: String(sData.slug || vg.storeSlug),
        storeName: String(sData.nombre_tienda || 'Tienda AlExpressVE'),
        zoneLabel: delCalc.zoneLabel,
        items,
        totalUnidades,
        productsSubtotal,
        deliveryFee: delCalc.feeUsd,
        totalUsd: round2(productsSubtotal + delCalc.feeUsd),
      });
    }

    // --- PHASE 2: ALL WRITES ---
    const saleIds: string[] = [];
    for (const plan of plans) {
      const saleRef = db.collection('ventas_despensa').doc();
      saleIds.push(saleRef.id);
      tx.set(saleRef, {
        vendedor_uid: plan.merchantId,
        slug_tienda: plan.storeSlug,
        nombre_tienda: plan.storeName,
        comprador_uid: params.uid,
        cliente_nombre: String(buyer.nombre_completo || 'Cliente').slice(0, 120),
        cliente_telefono: String(buyer.telefono || '').slice(0, 30),
        cliente_cedula: String(buyer.cedula || '').slice(0, 30),
        requiere_entrega: true,
        direccion_entrega: params.cleanAddress,
        ubicacion_lat: params.lat,
        ubicacion_lng: params.lng,
        zona_delivery: plan.zoneLabel,
        entrega_estado: 'pendiente_despacho',
        items: plan.items,
        total_unidades: plan.totalUnidades,
        subtotal_productos_usd: plan.productsSubtotal,
        costo_delivery_usd: plan.deliveryFee,
        total_usd: plan.totalUsd,
        total_ves: round2(plan.totalUsd * params.rate),
        tasa_bcv: params.rate,
        tipo_pago: 'fiado',
        origen: 'comprador_online',
        estado: 'fiado_pendiente',
        pago_verificado: false,
        stock_descontado: true,
        notas: params.notes,
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    for (const [productId, qty] of totalRequestedQty.entries()) {
      const cached = productCache.get(productId)!;
      const nextStock = Math.max(0, Number(cached.data.stock ?? 0) - qty);
      tx.update(cached.ref, {
        stock: nextStock,
        ventas_totales: Number(cached.data.ventas_totales ?? 0) + qty,
        disponible: nextStock > 0,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    tx.set(idemRef, { saleIds, buyer_uid: params.uid, created_at: FieldValue.serverTimestamp() });
    writeServerAudit(tx, db, {
      actorUid: params.uid,
      actorName: String(buyer.nombre_completo || 'Comprador'),
      actorRole: 'comprador',
      action: 'FIADO_CREADO_SERVIDOR',
      targetType: 'ventas_despensa',
      targetId: saleIds.join(','),
      details: `Solicitud fiado autoritativa creada (${saleIds.length} tiendas)`,
    });
    return { saleIds, idempotentReplay: false };
  });
}

function writePaymentReviewNotifications(
  tx: Transaction,
  db: Firestore,
  masterPurchaseId: string,
  master: Record<string, unknown>,
  subOrders: Array<{ id: string; data: Record<string, unknown> }>,
  decision: 'approve' | 'reject',
  reason: string
) {
  const buyerUid = String(master.comprador_uid || '').trim();
  if (buyerUid) {
    const buyerNotificationId = `pago_revision_comprador_${masterPurchaseId}`;
    tx.set(db.collection('notificaciones_alexpress').doc(buyerNotificationId), {
      target_uid: buyerUid,
      target_role: 'comprador',
      event_key: 'pago_verificado_rechazado',
      titulo: decision === 'approve' ? 'Pago aprobado por AlExpressVE' : 'Comprobante rechazado',
      cuerpo: decision === 'approve'
        ? `Tu pago Ref. ${String(master.referencia_pago || '').slice(0, 60)} fue validado. Las tiendas ya recibieron tus subpedidos.`
        : `Tu comprobante fue rechazado: ${reason || 'Verifica la referencia e intenta de nuevo.'}`,
      leido: false,
      link_module: 'compradores',
      referencia_id: masterPurchaseId,
      created_at: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
  if (decision !== 'approve') return;
  for (const sub of subOrders) {
    const merchantUid = String(sub.data.vendedor_uid || '').trim();
    if (!merchantUid) continue;
    const total = Number(sub.data.total_cobro_usd ?? sub.data.total_general_usd ?? sub.data.total_usd ?? 0);
    tx.set(db.collection('notificaciones_alexpress').doc(`pago_revision_vendedor_${sub.id}`), {
      target_uid: merchantUid,
      target_role: 'vendedor',
      event_key: 'pedido_confirmado',
      titulo: 'Nuevo subpedido pagado',
      cuerpo: `AlExpressVE aprobó un pago para tu tienda (${Number.isFinite(total) ? total.toFixed(2) : '0.00'}). Ingresa al panel para aceptarlo y prepararlo.`,
      leido: false,
      link_module: 'comercios',
      referencia_id: sub.id,
      created_at: FieldValue.serverTimestamp(),
    }, { merge: true });
  }
}

export async function executeAdminReviewPaymentTransaction(
  db: Firestore,
  params: {
    masterPurchaseId: string;
    decision: 'approve' | 'reject';
    reason: string;
    confirmBankVerified: boolean;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
): Promise<{
  ok: boolean;
  idempotentReplay: boolean;
  subOrderCount: number;
  bankIntegration?: boolean;
  antifraudAlertId?: string;
  antifraudAttempts?: number;
}> {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS BEFORE ANY WRITE ---
    const masterRef = db.collection('compras_generales').doc(params.masterPurchaseId);
    const masterSnap = await tx.get(masterRef);
    if (!masterSnap.exists) throw httpError('Compra no encontrada.', 404);

    const subSnap = await tx.get(
      db.collection('subpedidos_alexpress').where('compra_general_id', '==', params.masterPurchaseId)
    );

    const md = masterSnap.data() || {};
    const currentPayState = String(md.estado_pago || '');
    let antifraudAlertRef: DocumentReference | null = null;
    let antifraudCounterRef: DocumentReference | null = null;
    let antifraudRejectedCount = 0;

    // Rejected-payment telemetry is derived from authoritative purchase records, never from client input.
    if (params.decision === 'reject') {
      const buyerUid = String(md.comprador_uid || '').trim();
      if (/^[a-zA-Z0-9_-]{4,128}$/.test(buyerUid)) {
        antifraudCounterRef = db.collection('contadores_antifraude').doc(buyerUid);
        const counterSnap = await tx.get(antifraudCounterRef);
        const storedCount = counterSnap.data()?.comprobantes_rechazados;
        let previousRejectedCount =
          typeof storedCount === 'number' && Number.isInteger(storedCount) && storedCount >= 0
            ? Math.min(100, storedCount)
            : -1;
        if (previousRejectedCount < 0) {
          const buyerPurchasesSnap = await tx.get(
            db.collection('compras_generales')
              .where('comprador_uid', '==', buyerUid)
              .where('estado_pago', '==', 'rejected')
              .limit(100)
          );
          previousRejectedCount = buyerPurchasesSnap.size;
        }
        antifraudRejectedCount = Math.min(100, previousRejectedCount + 1);
        if (antifraudRejectedCount >= 2) {
          const candidateAlertRef = db.collection('alertas_antifraude').doc('rechazo_pago_' + params.masterPurchaseId);
          const existingAlertSnap = await tx.get(candidateAlertRef);
          if (!existingAlertSnap.exists) antifraudAlertRef = candidateAlertRef;
        }
      }
    }

    if (currentPayState === 'approved' && params.decision === 'approve') {
      // The original approval transaction also committed its deterministic notifications.
      // A replay must not reset an already-read notification to unread.
      return {
        ok: true,
        idempotentReplay: true,
        subOrderCount: subSnap.size,
      };
    }

    if (currentPayState !== 'submitted') {
      throw httpError(
        `No se puede cambiar el pago desde el estado "${currentPayState || 'desconocido'}". Solo pagos en estado "submitted" admiten revisión.`,
        409
      );
    }

    const hasProof =
      isSafeProofUrl(md.comprobante_url) &&
      typeof md.referencia_pago === 'string' &&
      md.referencia_pago.trim().length >= 4;

    if (params.decision === 'approve') {
      if (!hasProof) {
        throw httpError('No se puede aprobar un pago sin comprobante y referencia válidos.', 400);
      }
      if (!params.confirmBankVerified) {
        throw httpError(
          'Debes confirmar explícitamente que verificaste el abono en la cuenta bancaria. Subir comprobante o referencia NO equivale a pago verificado.',
          400
        );
      }
      for (const sDoc of subSnap.docs) {
        const sd = sDoc.data() || {};
        if (sd.estado === 'Cancelado' || sd.estado === 'Rechazado por tienda') {
          throw httpError(
            `No se puede aprobar una compra que contiene subpedidos cancelados o rechazados (${sDoc.id}).`,
            409
          );
        }
      }
    }

    // --- PHASE 2: ALL WRITES ---
    const nextPayState = params.decision === 'approve' ? 'approved' : 'rejected';
    const nextOrderState = params.decision === 'approve' ? 'Pago aprobado' : 'Pago rechazado';
    const nowIso = new Date().toISOString();

    tx.update(masterRef, {
      estado_pago: nextPayState,
      motivo_rechazo_pago: params.decision === 'reject' ? params.reason : '',
      nota_verificacion_admin: params.reason,
      verificacion_bancaria_automatica: false,
      verificacion_manual_admin: params.decision === 'approve',
      revisado_por_uid: params.actorUid,
      revisado_por_email: params.actorEmail,
      revisado_at: nowIso,
      updated_at: FieldValue.serverTimestamp(),
    });

    for (const sDoc of subSnap.docs) {
      tx.update(sDoc.ref, {
        estado_pago: nextPayState,
        estado: nextOrderState,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    if (antifraudCounterRef) {
      tx.set(antifraudCounterRef, {
        usuario_uid: String(md.comprador_uid || '').trim(),
        comprobantes_rechazados: antifraudRejectedCount,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    let antifraudAlertId: string | undefined;
    if (antifraudAlertRef) {
      const buyerUid = String(md.comprador_uid || '').trim();
      const buyerName = String(md.nombre_comprador || 'Comprador').trim().slice(0, 120) || 'Comprador';
      const reference = String(md.referencia_pago || '').trim().slice(0, 80);
      const alertDetails =
        'El comprador acumula ' + antifraudRejectedCount + ' comprobantes de pago rechazados.' +
        (reference ? ' Referencia revisada: ' + reference + '.' : '');
      tx.set(antifraudAlertRef, {
        tipo: 'comprobante_rechazado',
        usuario_uid: buyerUid,
        usuario_email: '',
        usuario_nombre: buyerName,
        usuario_rol: 'comprador',
        ip_key: 'not_collected',
        ip_mask: 'No disponible',
        intentos: Math.min(100, antifraudRejectedCount),
        detalles: alertDetails.slice(0, 390),
        resuelta: false,
        source_purchase_id: params.masterPurchaseId,
        created_at: FieldValue.serverTimestamp(),
      });
      writeServerAudit(tx, db, {
        actorUid: params.actorUid,
        actorName: params.actorEmail,
        actorRole: params.actorRole,
        action: 'ALERTA_ANTIFRAUDE_GENERADA',
        targetType: 'alertas_antifraude',
        targetId: antifraudAlertRef.id,
        details: 'Alerta automática por ' + antifraudRejectedCount + ' comprobantes rechazados del comprador ' + buyerUid + '.',
        evidencePresent: hasProof,
      });
      antifraudAlertId = antifraudAlertRef.id;
    }

    writePaymentReviewNotifications(
      tx, db, params.masterPurchaseId, md,
      subSnap.docs.map((doc) => ({ id: doc.id, data: doc.data() || {} })),
      params.decision, params.reason
    );

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action:
        params.decision === 'approve'
          ? 'PAGO_COMPRA_APROBADO_ADMIN'
          : 'PAGO_COMPRA_RECHAZADO_ADMIN',
      targetType: 'compra_general',
      targetId: params.masterPurchaseId,
      details:
        params.decision === 'approve'
          ? `Aprobación manual por Administración tras verificación externa de abono (${subSnap.size} subpedidos). Sin integración bancaria automática.${params.reason ? ` Nota: ${params.reason}` : ''}`
          : `Pago rechazado: ${params.reason}`,
      evidencePresent: hasProof,
    });

    return {
      ok: true,
      idempotentReplay: false,
      subOrderCount: subSnap.size,
      bankIntegration: false,
      ...(antifraudAlertId ? { antifraudAlertId, antifraudAttempts: antifraudRejectedCount } : {}),
    };
  });
}

export async function executeApproveDeliveryProofTransaction(
  db: Firestore,
  params: {
    proofId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS ---
    const proofRef = db.collection('evidencias_entrega').doc(params.proofId);
    const proofSnap = await tx.get(proofRef);
    if (!proofSnap.exists) throw httpError('Evidencia no encontrada.', 404);
    const pd = proofSnap.data() || {};

    if (pd.revisada_admin === true) {
      return { ok: true, idempotentReplay: true };
    }

    if (!pd.evidencia_url || String(pd.evidencia_url).trim().length < 5) {
      throw httpError('Evidencia sin archivo multimedia válido.', 400);
    }

    let subRef: DocumentReference | null = null;
    if (pd.tipo_origen === 'subpedido' && pd.referencia_id) {
      subRef = db.collection('subpedidos_alexpress').doc(String(pd.referencia_id));
      const subSnap = await tx.get(subRef);
      if (!subSnap.exists) {
        throw httpError('Subpedido asociado a la evidencia no encontrado.', 404);
      }
      const sd = subSnap.data() || {};
      if (sd.estado !== 'Entregado') {
        throw httpError('No se puede liberar el saldo de un pedido que no está en estado "Entregado".', 409);
      }
      if (sd.estado_pago !== 'approved') {
        throw httpError('No se puede liberar el saldo sin pago aprobado por Administración.', 409);
      }
    }

    // --- PHASE 2: ALL WRITES ---
    const nowIso = new Date().toISOString();
    tx.update(proofRef, {
      revisada_admin: true,
      revisada_por_uid: params.actorUid,
      revisada_por_nombre: params.actorEmail,
      revisada_at: nowIso,
      updated_at: FieldValue.serverTimestamp(),
    });

    if (subRef) {
      tx.update(subRef, {
        estado_liquidacion: 'Disponible para transferencia',
        archivado: true,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action: 'EVIDENCIA_ENTREGA_APROBADA_Y_SALDO_LIBERADO',
      targetType: String(pd.tipo_origen || 'subpedido'),
      targetId: String(pd.referencia_id || params.proofId),
      details: 'Evidencia validada por Administración; saldo liberado a Disponible para transferencia',
      evidencePresent: true,
    });

    return { ok: true, idempotentReplay: false };
  });
}

export async function executeCancelSubOrderTransaction(
  db: Firestore,
  params: {
    subOrderId: string;
    reason: string;
    actorUid: string;
    actorEmail: string;
    isAdmin: boolean;
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS BEFORE ANY WRITE ---
    const subRef = db.collection('subpedidos_alexpress').doc(params.subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists) throw httpError('Pedido no encontrado.', 404);
    const sd = subSnap.data() || {};

    if (sd.estado === 'Cancelado' || sd.estado === 'Rechazado por tienda') {
      return { ok: true, idempotentReplay: true, status: String(sd.estado) };
    }
    if (sd.estado === 'Recepción confirmada') {
      throw httpError(
        'No se puede cancelar ni restaurar inventario de un pedido con recepción ya confirmada.',
        409
      );
    }

    const isBuyer = sd.comprador_uid === params.actorUid;
    const isSeller = sd.vendedor_uid === params.actorUid;
    const buyerCancellable = [
      'Pago pendiente',
      'Comprobante enviado',
      'Pago en verificación',
      'Pago aprobado',
      'Pedido recibido por la tienda',
    ].includes(String(sd.estado || ''));
    const sellerRejectable =
      sd.estado_pago === 'approved' &&
      ['Pago aprobado', 'Pedido recibido por la tienda'].includes(String(sd.estado || ''));

    if (!params.isAdmin && !(isBuyer && buyerCancellable) && !(isSeller && sellerRejectable)) {
      throw httpError('No autorizado para cancelar este pedido en su estado actual.', 403);
    }

    const qtyByProduct = sd.stock_restaurado === true ? new Map<string, number>() : aggregateProductQuantities(sd.productos);
    const productSnaps = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of qtyByProduct.keys()) {
      const pRef = db.collection('productos_alexpress').doc(productId);
      const pSnap = await tx.get(pRef);
      if (pSnap.exists) {
        productSnaps.set(productId, { ref: pRef, data: pSnap.data() || {} });
      }
    }

    const needsRefund = sd.estado_pago === 'approved';
    let buyerPagoMovil: Record<string, unknown> = {};
    let refundAlreadyExists = false;
    const refundRef = db.collection('reembolsos_alexpress').doc(`reembolso_${params.subOrderId}`);

    if (needsRefund) {
      const [refundSnap, buyerSnap] = await Promise.all([
        tx.get(refundRef),
        sd.comprador_uid
          ? tx.get(db.collection('compradores_alexpress').doc(String(sd.comprador_uid)))
          : Promise.resolve(null),
      ]);
      refundAlreadyExists = refundSnap.exists;
      buyerPagoMovil = ((buyerSnap?.data()?.pago_movil_reembolso as Record<string, unknown>) || {});
    }

    // --- PHASE 2: ALL WRITES ---
    for (const [productId, qty] of qtyByProduct.entries()) {
      const cached = productSnaps.get(productId);
      if (!cached) continue;
      const nextStock = Math.max(0, Number(cached.data.stock ?? 0)) + qty;
      const nextSales = Math.max(0, Number(cached.data.ventas_totales ?? 0) - qty);
      const shouldEnable =
        nextStock > 0 &&
        !Boolean(cached.data.bloqueado_admin) &&
        cached.data.estado_aprobacion !== 'rejected';
      tx.update(cached.ref, {
        stock: nextStock,
        ventas_totales: nextSales,
        ...(shouldEnable ? { disponible: true } : { disponible: false }),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    const nextStatus = isSeller && !params.isAdmin ? 'Rechazado por tienda' : 'Cancelado';
    tx.update(subRef, {
      estado: nextStatus,
      estado_liquidacion: 'Cancelado',
      motivo_cancelacion: params.reason,
      ...(nextStatus === 'Rechazado por tienda' ? { motivo_rechazo: params.reason } : {}),
      stock_restaurado: true,
      stock_restaurado_at: new Date().toISOString(),
      archivado: true,
      updated_at: FieldValue.serverTimestamp(),
    });

    if (needsRefund && !refundAlreadyExists) {
      const totalUsd = round2(Number(sd.total_cobro_usd ?? 0));
      const rate = Number(sd.tasa_bcv ?? 1) || 1;
      tx.set(refundRef, {
        compra_general_id: String(sd.compra_general_id || ''),
        subpedido_id: params.subOrderId,
        comprador_uid: String(sd.comprador_uid || ''),
        nombre_comprador: String(sd.nombre_comprador || ''),
        vendedor_uid: String(sd.vendedor_uid || ''),
        nombre_tienda: String(sd.nombre_tienda || ''),
        monto_usd: totalUsd,
        moneda: 'VES',
        monto_pagado: round2(totalUsd * rate),
        tasa_bcv: rate,
        motivo: `${nextStatus}: ${params.reason}`,
        pago_movil_comprador: buyerPagoMovil,
        estado: 'Pendiente',
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.isAdmin ? 'admin' : isSeller ? 'vendedor' : 'comprador',
      action:
        nextStatus === 'Rechazado por tienda'
          ? 'PEDIDO_RECHAZADO_TIENDA'
          : 'PEDIDO_CANCELADO_STOCK_RESTAURADO',
      targetType: 'subpedido',
      targetId: params.subOrderId,
      details: `${nextStatus}: ${params.reason}${needsRefund && !refundAlreadyExists ? ' · Reembolso creado en cola' : ''}`,
    });

    return { ok: true, idempotentReplay: false, status: nextStatus, refundCreated: needsRefund && !refundAlreadyExists };
  });
}

export async function executeResolveCancellationTransaction(
  db: Firestore,
  params: {
    subOrderId: string;
    approve: boolean;
    note: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS ---
    const subRef = db.collection('subpedidos_alexpress').doc(params.subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists) throw httpError('Subpedido no encontrado.', 404);
    const sd = subSnap.data() || {};

    if (sd.estado_cancelacion === 'approved' && params.approve) {
      return { ok: true, idempotentReplay: true };
    }
    if (sd.estado_cancelacion === 'rejected' && !params.approve) {
      return { ok: true, idempotentReplay: true };
    }

    const qtyByProduct =
      params.approve && sd.stock_restaurado !== true
        ? aggregateProductQuantities(sd.productos)
        : new Map<string, number>();

    const productSnaps = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of qtyByProduct.keys()) {
      const pRef = db.collection('productos_alexpress').doc(productId);
      const pSnap = await tx.get(pRef);
      if (pSnap.exists) {
        productSnaps.set(productId, { ref: pRef, data: pSnap.data() || {} });
      }
    }

    const refundRef = db.collection('reembolsos_alexpress').doc(`reembolso_${params.subOrderId}`);
    let refundAlreadyExists = false;
    let buyerPagoMovil: Record<string, unknown> = {};
    const needsRefund = params.approve && sd.estado_pago === 'approved';
    if (needsRefund) {
      const [refundSnap, buyerSnap] = await Promise.all([
        tx.get(refundRef),
        sd.comprador_uid
          ? tx.get(db.collection('compradores_alexpress').doc(String(sd.comprador_uid)))
          : Promise.resolve(null),
      ]);
      refundAlreadyExists = refundSnap.exists;
      buyerPagoMovil = ((buyerSnap?.data()?.pago_movil_reembolso as Record<string, unknown>) || {});
    }

    // --- PHASE 2: ALL WRITES ---
    if (params.approve) {
      for (const [productId, qty] of qtyByProduct.entries()) {
        const cached = productSnaps.get(productId);
        if (!cached) continue;
        const nextStock = Math.max(0, Number(cached.data.stock ?? 0)) + qty;
        const nextSales = Math.max(0, Number(cached.data.ventas_totales ?? 0) - qty);
        const shouldEnable =
          nextStock > 0 &&
          !Boolean(cached.data.bloqueado_admin) &&
          cached.data.estado_aprobacion !== 'rejected';
        tx.update(cached.ref, {
          stock: nextStock,
          ventas_totales: nextSales,
          ...(shouldEnable ? { disponible: true } : { disponible: false }),
          updated_at: FieldValue.serverTimestamp(),
        });
      }
    }

    tx.update(subRef, {
      estado_cancelacion: params.approve ? 'approved' : 'rejected',
      estado: params.approve ? 'Cancelado' : sd.estado,
      estado_liquidacion: params.approve ? 'Cancelado' : sd.estado_liquidacion,
      motivo_cancelacion: `${String(sd.motivo_cancelacion || '')} | Admin: ${params.note}`.slice(0, 350),
      ...(params.approve ? { stock_restaurado: true, stock_restaurado_at: new Date().toISOString() } : {}),
      archivado: params.approve ? true : Boolean(sd.archivado),
      updated_at: FieldValue.serverTimestamp(),
    });

    if (needsRefund && !refundAlreadyExists) {
      const totalUsd = round2(Number(sd.total_cobro_usd ?? 0));
      const rate = Number(sd.tasa_bcv ?? 1) || 1;
      tx.set(refundRef, {
        compra_general_id: String(sd.compra_general_id || ''),
        subpedido_id: params.subOrderId,
        comprador_uid: String(sd.comprador_uid || ''),
        nombre_comprador: String(sd.nombre_comprador || ''),
        vendedor_uid: String(sd.vendedor_uid || ''),
        nombre_tienda: String(sd.nombre_tienda || ''),
        monto_usd: totalUsd,
        moneda: 'VES',
        monto_pagado: round2(totalUsd * rate),
        tasa_bcv: rate,
        motivo: `Cancelación aprobada por admin: ${params.note || String(sd.motivo_cancelacion || '')}`,
        pago_movil_comprador: buyerPagoMovil,
        estado: 'Pendiente',
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action: params.approve ? 'CANCELACION_APROBADA_ADMIN' : 'CANCELACION_RECHAZADA_ADMIN',
      targetType: 'subpedido',
      targetId: params.subOrderId,
      details: `${params.approve ? 'Cancelación aprobada con restauración atómica' : 'Cancelación rechazada'}: ${params.note}`,
    });

    return { ok: true, idempotentReplay: false };
  });
}

export async function executeUpdateProductStockTransaction(
  db: Firestore,
  params: {
    productId: string;
    nextStock: number;
    requestedAvailable?: boolean;
    actorUid: string;
    actorEmail: string;
    isAdmin: boolean;
  }
) {
  const cleanId = String(params.productId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    throw httpError('Identificador de producto inválido.', 400);
  }
  if (!Number.isInteger(params.nextStock) || params.nextStock < 0 || params.nextStock > 1000000) {
    throw httpError('Cantidad de stock inválida (entero entre 0 y 1,000,000).', 400);
  }
  if (params.requestedAvailable !== undefined && typeof params.requestedAvailable !== 'boolean') {
    throw httpError('Valor de disponibilidad inválido.', 400);
  }

  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS ---
    const ref = db.collection('productos_alexpress').doc(cleanId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('Producto no encontrado.', 404);
    const pd = snap.data() || {};

    if (!params.isAdmin && pd.vendedor_uid !== params.actorUid) {
      throw httpError('No puedes modificar el inventario de otro comercio.', 403);
    }

    const isBlocked = pd.bloqueado_admin === true;
    const approvalStatus = String(pd.estado_aprobacion || 'approved');
    const isRejected = approvalStatus === 'rejected';
    const isPending = approvalStatus === 'pending_review' || pd.aprobado_admin === false;

    if (!params.isAdmin && params.requestedAvailable === true) {
      if (isBlocked || isRejected) {
        throw httpError('No puedes reactivar un producto bloqueado o rechazado por Administración.', 409);
      }
      if (isPending) {
        throw httpError('No puedes activar un producto pendiente de aprobación administrativa.', 409);
      }
      if (params.nextStock === 0) {
        throw httpError('No puedes marcar disponible un producto con stock igual a 0.', 400);
      }
    }

    const canBeAvailable =
      params.nextStock > 0 &&
      !isBlocked &&
      !isRejected &&
      !isPending;
    const nextDisponible = canBeAvailable ? params.requestedAvailable !== false : false;

    // --- PHASE 2: ALL WRITES ---
    tx.update(ref, {
      stock: params.nextStock,
      disponible: nextDisponible,
      updated_at: FieldValue.serverTimestamp(),
    });
    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail || 'Comercio',
      actorRole: params.isAdmin ? 'admin' : 'vendedor',
      action: 'STOCK_ACTUALIZADO_SERVIDOR',
      targetType: 'producto',
      targetId: cleanId,
      details: `Stock actualizado de ${Number(pd.stock ?? 0)} a ${params.nextStock} (disponible=${nextDisponible}, estado=${approvalStatus}, bloqueado=${isBlocked})`,
    });

    return { ok: true, productId: cleanId, stock: params.nextStock, disponible: nextDisponible };
  });
}

export async function executeAdminReviewProductTransaction(
  db: Firestore,
  params: {
    productId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanId = String(params.productId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    throw httpError('Identificador de producto inválido.', 400);
  }
  if (params.decision !== 'approved' && params.decision !== 'rejected') {
    throw httpError('Decisión inválida (debe ser approved o rejected).', 400);
  }
  const cleanReason = String(params.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 350);
  if (params.decision === 'rejected' && cleanReason.length < 4) {
    throw httpError('Indica el motivo del rechazo del producto (mínimo 4 caracteres).', 400);
  }

  return db.runTransaction(async (tx) => {
    const ref = db.collection('productos_alexpress').doc(cleanId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('Producto no encontrado.', 404);
    const pd = snap.data() || {};
    const currentStock = Math.max(0, Math.floor(Number(pd.stock ?? 0)));
    const nextDisponible = params.decision === 'approved' ? currentStock > 0 : false;

    tx.update(ref, {
      estado_aprobacion: params.decision,
      aprobado_admin: params.decision === 'approved',
      bloqueado_admin: params.decision === 'rejected',
      disponible: nextDisponible,
      motivo_rechazo_admin: params.decision === 'rejected' ? cleanReason : '',
      revisado_por_uid: params.actorUid,
      revisado_por_nombre: String(params.actorEmail || 'Admin').slice(0, 120),
      updated_at: FieldValue.serverTimestamp(),
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail || 'Admin',
      actorRole: params.actorRole,
      action: params.decision === 'approved' ? 'PRODUCT_APPROVED' : 'PRODUCT_REJECTED',
      targetType: 'producto',
      targetId: cleanId,
      details: `${String(pd.nombre || cleanId).slice(0, 120)} · decision=${params.decision} · disponible=${nextDisponible} · stock=${currentStock}${cleanReason ? ` · ${cleanReason}` : ''}`,
    });

    return {
      ok: true,
      productId: cleanId,
      decision: params.decision,
      disponible: nextDisponible,
      stock: currentStock,
    };
  });
}

export async function executeAdminBlockProductTransaction(
  db: Firestore,
  params: {
    productId: string;
    blocked: boolean;
    reason?: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanId = String(params.productId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    throw httpError('Identificador de producto inválido.', 400);
  }
  if (typeof params.blocked !== 'boolean') {
    throw httpError('Valor de bloqueo inválido (debe ser booleano).', 400);
  }
  const cleanReason = String(params.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);

  return db.runTransaction(async (tx) => {
    const ref = db.collection('productos_alexpress').doc(cleanId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('Producto no encontrado.', 404);
    const pd = snap.data() || {};
    const currentStock = Math.max(0, Math.floor(Number(pd.stock ?? 0)));
    const isApproved =
      !params.blocked &&
      pd.estado_aprobacion !== 'rejected' &&
      pd.estado_aprobacion !== 'pending_review' &&
      pd.aprobado_admin !== false;
    const nextDisponible = !params.blocked && isApproved && currentStock > 0;

    tx.update(ref, {
      bloqueado_admin: params.blocked,
      disponible: nextDisponible,
      ...(params.blocked
        ? {
            estado_aprobacion: 'rejected',
            aprobado_admin: false,
            ...(cleanReason ? { motivo_rechazo_admin: cleanReason } : {}),
          }
        : {}),
      revisado_por_uid: params.actorUid,
      revisado_por_nombre: String(params.actorEmail || 'Admin').slice(0, 120),
      updated_at: FieldValue.serverTimestamp(),
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail || 'Admin',
      actorRole: params.actorRole,
      action: params.blocked ? 'PRODUCT_BLOCKED_ADMIN' : 'PRODUCT_UNBLOCKED_ADMIN',
      targetType: 'producto',
      targetId: cleanId,
      details: `${String(pd.nombre || cleanId).slice(0, 120)} · bloqueado=${params.blocked} · disponible=${nextDisponible} · stock=${currentStock}${cleanReason ? ` · ${cleanReason}` : ''}`,
    });

    return {
      ok: true,
      productId: cleanId,
      blocked: params.blocked,
      disponible: nextDisponible,
      stock: currentStock,
    };
  });
}

export const ALLOWED_CLIENT_TELEMETRY_ACTIONS: Record<string, readonly string[]> = {
  UI_MERCHANT_VERIFICATION_SUBMITTED: ['verificacion_rif'],
  UI_MERCHANT_RIF_UPGRADE_SUBMITTED: ['verificacion_rif'],
  UI_PRODUCT_DRAFT_SUBMITTED: ['producto'],
  UI_PRODUCT_BULK_EDIT_APPLIED: ['producto'],
  UI_PAYMENT_PROOF_RESUBMITTED: ['compra_general'],
  UI_DELIVERY_PROOF_SUBMITTED: ['subpedido'],
  UI_FIADO_DELIVERY_PROOF_SUBMITTED: ['ventas_despensa'],
  UI_GLOBAL_BANNER_TOGGLED: ['configuracion'],
};

const AUDIT_TARGET_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const AUDIT_RATE_WINDOW_MS = 60_000;
const AUDIT_RATE_MAX_PER_WINDOW = 15;
const auditRateBuckets = new Map<string, number[]>();

export function checkAuditRateLimit(uid: string, now = Date.now()): boolean {
  const cutoff = now - AUDIT_RATE_WINDOW_MS;
  const bucket = (auditRateBuckets.get(uid) || []).filter((ts) => ts > cutoff);
  if (bucket.length >= AUDIT_RATE_MAX_PER_WINDOW) {
    auditRateBuckets.set(uid, bucket);
    return false;
  }
  bucket.push(now);
  auditRateBuckets.set(uid, bucket);
  if (auditRateBuckets.size > 5000) {
    for (const [key, list] of auditRateBuckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) auditRateBuckets.delete(key);
      else auditRateBuckets.set(key, fresh);
    }
  }
  return true;
}

export function resetAuditRateLimitForTest(): void {
  auditRateBuckets.clear();
}

export async function executeVerifyDespensaPaymentTransaction(
  db: Firestore,
  params: {
    saleId: string;
    merchantUid: string;
    actorEmail: string;
    paymentMethodNote?: string;
    notes?: string;
  }
) {
  const cleanSaleId = String(params.saleId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanSaleId)) {
    throw httpError('Identificador de venta inválido.', 400);
  }
  const cleanMethodNote = String(params.paymentMethodNote || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  const cleanNotes = String(params.notes || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 400);

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(params.merchantUid);
    const saleRef = db.collection('ventas_despensa').doc(cleanSaleId);
    const [merchantSnap, saleSnap] = await Promise.all([tx.get(merchantRef), tx.get(saleRef)]);
    if (!merchantSnap.exists) throw httpError('Cuenta de comercio no encontrada.', 403);
    if ((merchantSnap.data() || {}).cuenta_suspendida === true) {
      throw httpError('Tu cuenta de comercio está suspendida y no puede verificar pagos.', 403);
    }
    if (!saleSnap.exists) throw httpError('El registro de Despensa no existe.', 404);
    const sd = saleSnap.data() || {};
    if (String(sd.vendedor_uid || '') !== params.merchantUid) {
      throw httpError('No tienes permiso para verificar el pago de otro comercio.', 403);
    }
    if (sd.pago_verificado === true) {
      throw httpError('Este pago ya fue verificado previamente.', 409);
    }

    const alreadyDeducted = sd.stock_descontado === true;
    const rawItems = Array.isArray(sd.items) ? sd.items : [];
    const aggregated = new Map<string, { qty: number; name: string }>();
    if (!alreadyDeducted) {
      for (const raw of rawItems) {
        const it = (raw || {}) as Record<string, unknown>;
        const pid = String(it.producto_id || it.productId || '').trim();
        const rawQty = Number(it.cantidad ?? it.quantity ?? 0);
        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(pid) || !Number.isInteger(rawQty) || rawQty < 1 || rawQty > 100000) {
          throw httpError('El registro contiene líneas de producto inválidas.', 400);
        }
        const prev = aggregated.get(pid);
        aggregated.set(pid, {
          qty: (prev?.qty || 0) + rawQty,
          name: String(it.nombre || it.name || prev?.name || 'Producto').slice(0, 120),
        });
      }
    }

    const entries = Array.from(aggregated.entries());
    const prodSnaps = await Promise.all(
      entries.map(([pid]) => tx.get(db.collection('productos_alexpress').doc(pid)))
    );

    const updates: Array<{ ref: DocumentReference; nextStock: number; nextDisponible: boolean }> = [];
    for (let i = 0; i < entries.length; i++) {
      const [pid, meta] = entries[i];
      const snap = prodSnaps[i];
      if (!snap.exists) throw httpError(`El producto "${meta.name}" ya no existe en el catálogo.`, 404);
      const pd = snap.data() || {};
      if (String(pd.vendedor_uid || '') !== params.merchantUid) {
        throw httpError(`No tienes permiso para descontar inventario de "${meta.name}".`, 403);
      }
      const rawStock = Number(pd.stock ?? 0);
      if (!Number.isFinite(rawStock) || rawStock < meta.qty) {
        throw httpError(
          `Stock insuficiente para "${meta.name}". Disponible: ${Math.max(0, Math.floor(rawStock))}, requerido: ${meta.qty}.`,
          409
        );
      }
      const nextStock = Math.floor(rawStock) - meta.qty;
      const canBeAvail =
        nextStock > 0 &&
        pd.bloqueado_admin !== true &&
        pd.estado_aprobacion !== 'rejected' &&
        pd.estado_aprobacion !== 'pending_review' &&
        pd.aprobado_admin !== false;
      updates.push({
        ref: db.collection('productos_alexpress').doc(pid),
        nextStock,
        nextDisponible: canBeAvail ? pd.disponible !== false : false,
      });
    }

    tx.update(saleRef, {
      pago_verificado: true,
      origen_verificacion_pago: 'declaracion_vendedor_pos',
      verificacion_bancaria: false,
      verificacion_admin: false,
      stock_descontado: true,
      estado: 'pagado_verificado',
      ...(cleanMethodNote ? { metodo_pago_detalle: cleanMethodNote } : {}),
      ...(cleanNotes ? { notas: cleanNotes } : {}),
      verificado_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });

    for (const u of updates) {
      tx.update(u.ref, {
        stock: u.nextStock,
        disponible: u.nextDisponible,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.merchantUid,
      actorName: params.actorEmail || 'Comercio',
      actorRole: 'vendedor',
      action: 'DESPENSA_PAGO_DECLARADO_VENDEDOR_POS',
      targetType: 'ventas_despensa',
      targetId: cleanSaleId,
      details: `Declaración de pago en tienda por el vendedor (no implica verificación bancaria ni aprobación admin; ${updates.length} productos descontados)`,
    });

    return {
      ok: true,
      saleId: cleanSaleId,
      deductedProducts: updates.length,
      paymentVerificationOrigin: 'declaracion_vendedor_pos' as const,
      bankVerified: false,
      adminVerified: false,
    };
  });
}

export async function executeDeleteUnverifiedDespensaSaleTransaction(
  db: Firestore,
  params: {
    saleId: string;
    merchantUid: string;
    actorEmail: string;
  }
) {
  const cleanSaleId = String(params.saleId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanSaleId)) {
    throw httpError('Identificador de venta inválido.', 400);
  }

  return db.runTransaction(async (tx) => {
    const saleRef = db.collection('ventas_despensa').doc(cleanSaleId);
    const saleSnap = await tx.get(saleRef);
    if (!saleSnap.exists) return { ok: true, deleted: false, restoredProducts: 0 };
    const sd = saleSnap.data() || {};
    if (String(sd.vendedor_uid || '') !== params.merchantUid) {
      throw httpError('No tienes permiso para eliminar registros de otro comercio.', 403);
    }
    if (sd.pago_verificado === true) {
      throw httpError('No puedes eliminar un registro con pago ya verificado.', 409);
    }

    const shouldRestore = sd.stock_descontado === true;
    const rawItems = Array.isArray(sd.items) ? sd.items : [];
    const aggregated = new Map<string, number>();
    if (shouldRestore) {
      for (const raw of rawItems) {
        const it = (raw || {}) as Record<string, unknown>;
        const pid = String(it.producto_id || it.productId || '').trim();
        const qty = Math.floor(Number(it.cantidad ?? it.quantity ?? 0));
        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(pid) || qty < 1) continue;
        aggregated.set(pid, (aggregated.get(pid) || 0) + qty);
      }
    }

    const entries = Array.from(aggregated.entries());
    const prodSnaps = await Promise.all(
      entries.map(([pid]) => tx.get(db.collection('productos_alexpress').doc(pid)))
    );

    const updates: Array<{ ref: DocumentReference; nextStock: number; nextSales: number; nextDisponible: boolean }> = [];
    for (let i = 0; i < entries.length; i++) {
      const [pid, qty] = entries[i];
      const snap = prodSnaps[i];
      if (!snap.exists) continue;
      const pd = snap.data() || {};
      if (String(pd.vendedor_uid || '') !== params.merchantUid) continue;
      const nextStock = Math.max(0, Math.floor(Number(pd.stock ?? 0))) + qty;
      const nextSales = Math.max(0, Math.floor(Number(pd.ventas_totales ?? 0)) - qty);
      const canBeAvail =
        nextStock > 0 &&
        pd.bloqueado_admin !== true &&
        pd.estado_aprobacion !== 'rejected' &&
        pd.estado_aprobacion !== 'pending_review' &&
        pd.aprobado_admin !== false;
      updates.push({
        ref: db.collection('productos_alexpress').doc(pid),
        nextStock,
        nextSales,
        nextDisponible: canBeAvail,
      });
    }

    for (const u of updates) {
      tx.update(u.ref, {
        stock: u.nextStock,
        ventas_totales: u.nextSales,
        disponible: u.nextDisponible,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    tx.delete(saleRef);

    writeServerAudit(tx, db, {
      actorUid: params.merchantUid,
      actorName: params.actorEmail || 'Comercio',
      actorRole: 'vendedor',
      action: 'DESPENSA_VENTA_NO_VERIFICADA_ELIMINADA',
      targetType: 'ventas_despensa',
      targetId: cleanSaleId,
      details: `Registro no verificado eliminado (${updates.length} productos restaurados)`,
    });

    return { ok: true, deleted: true, restoredProducts: updates.length };
  });
}

export interface DespensaSaleInputItem {
  productId: string;
  quantity: number;
}

export interface DespensaServerSaleSummary {
  id: string;
  merchantId: string;
  storeName: string;
  origin: 'tienda_pos';
  requiresDelivery: false;
  customerName: string;
  customerPhone: string;
  paymentType: 'pago_tienda' | 'fiado';
  paymentMethodNote?: string;
  paymentVerified: boolean;
  paymentVerificationOrigin: 'declaracion_vendedor_pos' | 'pendiente';
  bankVerified: false;
  adminVerified: false;
  stockDeducted: boolean;
  sellerConfirmed?: boolean;
  status: 'pagado_verificado' | 'pendiente_verificacion' | 'fiado_pendiente';
  items: Array<{
    productId: string;
    name: string;
    category: string;
    quantity: number;
    unitPriceUsd: number;
    unitPriceVes: number;
    subtotalUsd: number;
    subtotalVes: number;
    imageUrl?: string;
  }>;
  totalItemsCount: number;
  totalUsd: number;
  totalVes: number;
  exchangeRate: number;
  notes?: string;
}

/**
 * Generates a deterministic per-merchant Firestore document ID for Despensa idempotency keys
 * so two different merchants using the exact same idempotencyKey never collide.
 */
export function scopeDespensaIdempotencyDocId(merchantUid: string, idempotencyKey: string): string {
  const cleanMerchant = String(merchantUid || '').trim();
  const cleanKey = String(idempotencyKey || '').trim();
  return `desp_${crypto.createHash('sha256').update(`${cleanMerchant}:${cleanKey}`).digest('hex')}`;
}

export async function executeCreateDespensaSaleTransaction(
  db: Firestore,
  params: {
    merchantUid: string;
    actorEmail: string;
    exchangeRateUsd: number;
    customerName: string;
    customerPhone: string;
    paymentType: 'pago_tienda' | 'fiado';
    /** Declaración del vendedor de pago recibido en mostrador (NO es verificación bancaria ni admin). */
    verifyPaymentNow?: boolean;
    /** Alias explícito de verifyPaymentNow para ventas POS presenciales. */
    sellerConfirmedInStorePayment?: boolean;
    confirmFiadoNow?: boolean;
    paymentMethodNote?: string;
    notes?: string;
    idempotencyKey?: string;
    items: Array<DespensaSaleInputItem>;
  }
): Promise<{ ok: true; saleId: string; idempotentReplay: boolean; sale: DespensaServerSaleSummary }> {
  if (!params.merchantUid) throw httpError('Sesión de comercio requerida.', 401);

  const cleanCustomerName = String(params.customerName || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
  const cleanCustomerPhone = String(params.customerPhone || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 30);
  if (cleanCustomerName.length < 2) {
    throw httpError('Ingresa el nombre completo del cliente.', 400);
  }
  if (cleanCustomerPhone.length < 7) {
    throw httpError('Ingresa un número telefónico válido del cliente.', 400);
  }

  const paymentType = params.paymentType === 'fiado' ? 'fiado' : params.paymentType === 'pago_tienda' ? 'pago_tienda' : null;
  if (!paymentType) {
    throw httpError('Tipo de pago inválido para venta de despensa.', 400);
  }

  const rate = Number(params.exchangeRateUsd);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw httpError('No se pudo obtener la tasa BCV autoritativa del servidor. Intenta nuevamente.', 503);
  }

  if (!Array.isArray(params.items) || params.items.length === 0 || params.items.length > 40) {
    throw httpError('Cantidad de productos inválida para venta de despensa (1–40).', 400);
  }

  const aggregated = new Map<string, number>();
  for (const it of params.items) {
    const pid = typeof it?.productId === 'string' ? it.productId.trim() : '';
    const qty = it?.quantity;
    if (
      !/^[a-zA-Z0-9_-]{4,128}$/.test(pid) ||
      typeof qty !== 'number' ||
      !Number.isInteger(qty) ||
      qty < 1 ||
      qty > 100000
    ) {
      throw httpError('Producto o cantidad inválida en la venta de despensa (solo enteros positivos).', 400);
    }
    const nextQty = (aggregated.get(pid) || 0) + qty;
    if (nextQty > 100000) {
      throw httpError('Cantidad total excede el límite permitido por producto (100,000).', 400);
    }
    aggregated.set(pid, nextQty);
  }

  const entries = Array.from(aggregated.entries());
  if (entries.length === 0 || entries.length > 40) {
    throw httpError('Cantidad de productos únicos inválida para venta de despensa (1–40).', 400);
  }

  const cleanIdemKey =
    typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim() !== ''
      ? params.idempotencyKey.trim()
      : '';
  if (cleanIdemKey && !/^[a-zA-Z0-9_-]{8,128}$/.test(cleanIdemKey)) {
    throw httpError('Clave de idempotencia inválida.', 400);
  }

  const cleanMethodNote = String(params.paymentMethodNote || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  const cleanNotes = String(params.notes || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 400);

  // Server-derived payment/stock/status state (never accept arbitrary flags from client saleDoc).
  // IMPORTANT: verifyNow ONLY records a seller declaration for an in-store POS sale;
  // it does NOT represent independent bank confirmation or administrative approval.
  const sellerDeclaredPaid = params.sellerConfirmedInStorePayment === true || params.verifyPaymentNow === true;
  const verifyNow = paymentType === 'pago_tienda' && sellerDeclaredPaid;
  const verificationOrigin: DespensaServerSaleSummary['paymentVerificationOrigin'] = verifyNow
    ? 'declaracion_vendedor_pos'
    : 'pendiente';
  const confirmFiado = paymentType === 'fiado' && params.confirmFiadoNow !== false;
  const deductStockNow = verifyNow || confirmFiado;
  const status: DespensaServerSaleSummary['status'] = verifyNow
    ? 'pagado_verificado'
    : paymentType === 'fiado'
      ? 'fiado_pendiente'
      : 'pendiente_verificacion';
  const scopedIdemDocId = cleanIdemKey
    ? scopeDespensaIdempotencyDocId(params.merchantUid, cleanIdemKey)
    : '';
  const idemKeyHash = cleanIdemKey
    ? crypto.createHash('sha256').update(cleanIdemKey).digest('hex')
    : '';

  return db.runTransaction(async (tx) => {
    // Phase 1: ALL READS BEFORE ANY WRITES
    const merchantRef = db.collection('comercios_alexpress').doc(params.merchantUid);
    const idemRef = scopedIdemDocId
      ? db.collection('idempotencias_despensa').doc(scopedIdemDocId)
      : null;

    const [merchantSnap, idemSnap] = await Promise.all([
      tx.get(merchantRef),
      idemRef ? tx.get(idemRef) : Promise.resolve(null),
    ]);

    if (!merchantSnap.exists) {
      throw httpError('Cuenta de comercio no encontrada.', 403);
    }
    const md = merchantSnap.data() || {};
    if (md.cuenta_suspendida === true) {
      throw httpError('Tu cuenta de comercio está suspendida y no puede registrar ventas.', 403);
    }

    if (idemSnap?.exists) {
      const prev = idemSnap.data() || {};
      if (String(prev.vendedor_uid || '') !== params.merchantUid) {
        throw httpError('La clave de idempotencia pertenece a otro comercio.', 409);
      }
      const existingSaleId = String(prev.sale_id || '').trim();
      const existingSummary = prev.summary as DespensaServerSaleSummary | undefined;
      if (existingSaleId && existingSummary) {
        return { ok: true as const, saleId: existingSaleId, idempotentReplay: true, sale: existingSummary };
      }
      throw httpError('Registro idempotente en conflicto.', 409);
    }

    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Tienda').trim().slice(0, 120) || 'Tienda';

    const prodSnaps = await Promise.all(
      entries.map(([pid]) => tx.get(db.collection('productos_alexpress').doc(pid)))
    );

    const serverItems: DespensaServerSaleSummary['items'] = [];
    const updates: Array<{ ref: DocumentReference; nextStock: number; nextDisponible: boolean }> = [];

    for (let i = 0; i < entries.length; i++) {
      const [pid, qty] = entries[i];
      const snap = prodSnaps[i];
      if (!snap.exists) {
        throw httpError(`El producto (${pid}) no existe en el catálogo.`, 404);
      }
      const pd = snap.data() || {};
      const prodName = String(pd.nombre || 'Producto').trim().slice(0, 140) || 'Producto';
      if (String(pd.vendedor_uid || '') !== params.merchantUid) {
        throw httpError(`No tienes permiso para vender o descontar inventario de "${prodName}".`, 403);
      }
      const isBlocked = pd.bloqueado_admin === true;
      const approvalStatus = String(pd.estado_aprobacion || 'approved');
      const isAllowedAvail = !isBlocked && approvalStatus === 'approved' && pd.aprobado_admin !== false;
      if (!isAllowedAvail) {
        throw httpError(`El producto "${prodName}" no está disponible o aprobado para la venta.`, 409);
      }

      const rawOfferPrice = Number(pd.precio_oferta_usd);
      const rawPriceUsd = Number(pd.precio_usd);
      const rawPrice = Number(pd.precio);
      const rawPriceVes = Number(pd.precio_ves);
      const isOffer = pd.en_oferta === true && Number.isFinite(rawOfferPrice) && rawOfferPrice > 0;
      const baseUsd = isOffer
        ? rawOfferPrice
        : Number.isFinite(rawPriceUsd) && rawPriceUsd > 0
          ? rawPriceUsd
          : Number.isFinite(rawPrice) && rawPrice > 0 && pd.moneda !== 'VES'
            ? rawPrice
            : Number.isFinite(rawPriceVes) && rawPriceVes > 0
              ? round2(rawPriceVes / rate)
              : 0;
      const unitPriceUsd = round2(baseUsd);
      if (!Number.isFinite(unitPriceUsd) || unitPriceUsd <= 0) {
        throw httpError(`El producto "${prodName}" no tiene un precio válido configurado.`, 409);
      }
      const unitPriceVes = round2(unitPriceUsd * rate);
      const subtotalUsd = round2(unitPriceUsd * qty);
      const subtotalVes = round2(unitPriceVes * qty);
      const rawImg = typeof pd.foto_url === 'string' && pd.foto_url.length <= 400000 ? pd.foto_url.slice(0, 400000) : '';

      serverItems.push({
        productId: pid,
        name: prodName,
        category: String(pd.categoria || 'General').trim().slice(0, 80) || 'General',
        quantity: qty,
        unitPriceUsd,
        unitPriceVes,
        subtotalUsd,
        subtotalVes,
        ...(rawImg ? { imageUrl: rawImg } : {}),
      });

      if (deductStockNow) {
        const rawStock = Number(pd.stock);
        if (!Number.isFinite(rawStock) || rawStock < qty) {
          throw httpError(
            `Stock insuficiente para "${prodName}". Disponible: ${Number.isFinite(rawStock) ? Math.max(0, Math.floor(rawStock)) : 0}, solicitado: ${qty}.`,
            409
          );
        }
        const nextStock = Math.max(0, Math.floor(rawStock) - qty);
        updates.push({
          ref: db.collection('productos_alexpress').doc(pid),
          nextStock,
          nextDisponible: nextStock > 0 && isAllowedAvail ? pd.disponible !== false : false,
        });
      }
    }

    const totalItemsCount = serverItems.reduce((acc, it) => acc + it.quantity, 0);
    const totalUsd = round2(serverItems.reduce((acc, it) => acc + it.subtotalUsd, 0));
    const totalVes = round2(serverItems.reduce((acc, it) => acc + it.subtotalVes, 0));

    // Phase 2: ALL WRITES (strict server-generated ID + tx.create prevents ANY overwrite!)
    const saleRef = db.collection('ventas_despensa').doc();
    const saleDoc: Record<string, unknown> = {
      vendedor_uid: params.merchantUid,
      nombre_tienda: storeName,
      origen: 'tienda_pos',
      requiere_entrega: false,
      cliente_nombre: cleanCustomerName,
      cliente_telefono: cleanCustomerPhone,
      tipo_pago: paymentType,
      ...(cleanMethodNote ? { metodo_pago_detalle: cleanMethodNote } : {}),
      pago_verificado: verifyNow,
      origen_verificacion_pago: verificationOrigin,
      verificacion_bancaria: false,
      verificacion_admin: false,
      stock_descontado: deductStockNow,
      ...(confirmFiado ? { vendedor_confirmado: true, vendedor_confirmado_at: FieldValue.serverTimestamp() } : {}),
      estado: status,
      items: serverItems,
      total_unidades: totalItemsCount,
      total_usd: totalUsd,
      total_ves: totalVes,
      tasa_bcv: rate,
      ...(cleanNotes ? { notas: cleanNotes } : {}),
      ...(verifyNow ? { verificado_at: FieldValue.serverTimestamp() } : {}),
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    };

    const summary: DespensaServerSaleSummary = {
      id: saleRef.id,
      merchantId: params.merchantUid,
      storeName,
      origin: 'tienda_pos',
      requiresDelivery: false,
      customerName: cleanCustomerName,
      customerPhone: cleanCustomerPhone,
      paymentType,
      ...(cleanMethodNote ? { paymentMethodNote: cleanMethodNote } : {}),
      paymentVerified: verifyNow,
      paymentVerificationOrigin: verificationOrigin,
      bankVerified: false,
      adminVerified: false,
      stockDeducted: deductStockNow,
      ...(confirmFiado ? { sellerConfirmed: true } : {}),
      status,
      items: serverItems,
      totalItemsCount,
      totalUsd,
      totalVes,
      exchangeRate: rate,
      ...(cleanNotes ? { notes: cleanNotes } : {}),
    };

    tx.create(saleRef, saleDoc);

    if (idemRef) {
      tx.create(idemRef, {
        vendedor_uid: params.merchantUid,
        idempotency_key_hash: idemKeyHash,
        sale_id: saleRef.id,
        summary,
        created_at: FieldValue.serverTimestamp(),
      });
    }

    for (const u of updates) {
      tx.update(u.ref, {
        stock: u.nextStock,
        disponible: u.nextDisponible,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.merchantUid,
      actorName: params.actorEmail || storeName,
      actorRole: 'vendedor',
      action: deductStockNow ? 'DESPENSA_VENTA_STOCK_SERVIDOR' : 'DESPENSA_VENTA_PENDIENTE_SERVIDOR',
      targetType: 'ventas_despensa',
      targetId: saleRef.id,
      details: `Venta POS registrada (${totalItemsCount} u., $${totalUsd.toFixed(2)}, pago=${status}, origenVerif=${verificationOrigin}, verificacionBancaria=false, stockDescontado=${deductStockNow}).`,
    });

    return { ok: true as const, saleId: saleRef.id, idempotentReplay: false, sale: summary };
  });
}

export async function executeConfirmDespensaStockTransaction(
  db: Firestore,
  params: {
    saleId: string;
    actorUid: string;
    actorEmail: string;
    actorKind: 'comprador' | 'vendedor';
  }
) {
  const cleanSaleId = String(params.saleId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanSaleId)) {
    throw httpError('Identificador de registro inválido.', 400);
  }

  return db.runTransaction(async (tx) => {
    const saleRef = db.collection('ventas_despensa').doc(cleanSaleId);
    const saleSnap = await tx.get(saleRef);
    if (!saleSnap.exists) throw httpError('El registro de despensa/fiado no existe.', 404);
    const sale = saleSnap.data() || {};

    if (params.actorKind === 'comprador' && String(sale.comprador_uid || '') !== params.actorUid) {
      throw httpError('No eres el comprador titular de esta solicitud.', 403);
    }
    if (params.actorKind === 'vendedor' && String(sale.vendedor_uid || '') !== params.actorUid) {
      throw httpError('No eres el comercio propietario de este registro.', 403);
    }

    const alreadyDeducted = sale.stock_descontado === true;
    const rawItems = Array.isArray(sale.items) ? (sale.items as Array<Record<string, unknown>>) : [];
    const sellerUid = String(sale.vendedor_uid || '');
    const aggregated = new Map<string, { quantity: number; name: string }>();

    if (!alreadyDeducted) {
      for (const it of rawItems) {
        const pid = String(it.productId || it.producto_id || '').trim();
        const rawQty = Number(it.quantity ?? it.cantidad ?? 0);
        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(pid) || !Number.isInteger(rawQty) || rawQty < 1 || rawQty > 100000) {
          throw httpError('El registro contiene líneas de producto con cantidades inválidas.', 400);
        }
        const prev = aggregated.get(pid);
        aggregated.set(pid, {
          quantity: (prev?.quantity || 0) + rawQty,
          name: String(it.name || it.nombre || prev?.name || 'Producto').slice(0, 120),
        });
      }
    }

    const entries = Array.from(aggregated.entries());
    const prodSnaps = alreadyDeducted
      ? []
      : await Promise.all(entries.map(([pid]) => tx.get(db.collection('productos_alexpress').doc(pid))));

    const updates: Array<{ ref: DocumentReference; nextStock: number; nextDisponible: boolean }> = [];
    for (let i = 0; i < entries.length; i++) {
      const [pid, meta] = entries[i];
      const snap = prodSnaps[i];
      if (!snap.exists) {
        throw httpError(`El producto "${meta.name}" ya no existe en el catálogo.`, 404);
      }
      const pd = snap.data() || {};
      if (String(pd.vendedor_uid || '') !== sellerUid) {
        throw httpError(`El producto "${meta.name}" no pertenece al comercio de este registro.`, 403);
      }
      const rawStock = Number(pd.stock);
      if (!Number.isFinite(rawStock) || rawStock < meta.quantity) {
        throw httpError(`Stock insuficiente para "${meta.name}".`, 409);
      }
      const nextStock = Math.max(0, Math.floor(rawStock) - meta.quantity);
      const isBlocked = pd.bloqueado_admin === true;
      const approvalStatus = String(pd.estado_aprobacion || 'approved');
      const isAllowedAvail = !isBlocked && approvalStatus === 'approved' && pd.aprobado_admin !== false;
      updates.push({
        ref: db.collection('productos_alexpress').doc(pid),
        nextStock,
        nextDisponible: nextStock > 0 && isAllowedAvail ? pd.disponible !== false : false,
      });
    }

    // Phase 2: writes
    const salePatch: Record<string, unknown> = {
      stock_descontado: true,
      estado: 'fiado_pendiente',
      updated_at: FieldValue.serverTimestamp(),
      ...(params.actorKind === 'comprador'
        ? { comprador_confirmado: true, comprador_confirmado_at: FieldValue.serverTimestamp() }
        : { vendedor_confirmado: true, vendedor_confirmado_at: FieldValue.serverTimestamp() }),
    };
    tx.update(saleRef, salePatch);

    for (const u of updates) {
      tx.update(u.ref, {
        stock: u.nextStock,
        disponible: u.nextDisponible,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail || params.actorKind,
      actorRole: params.actorKind,
      action: alreadyDeducted ? 'FIADO_CONFIRMADO_IDEMPOTENTE' : 'FIADO_CONFIRMADO_STOCK_SERVIDOR',
      targetType: 'venta_despensa',
      targetId: cleanSaleId,
      details: alreadyDeducted
        ? 'Confirmación repetida sin volver a descontar stock.'
        : `Confirmación de fiado con descuento atómico para ${updates.length} producto(s).`,
    });

    return { ok: true, saleId: cleanSaleId, alreadyDeducted, updatedProducts: updates.length };
  });
}

// =========================================================================
// Phase 1 Hardening: Admin-only Payout & Refund Transactions (Admin SDK)
// =========================================================================

export async function executeAdminStartStorePayoutTransaction(
  db: Firestore,
  params: {
    merchantId: string;
    subOrderIds: string[];
    exchangeRateUsd: number;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanMerchantId = String(params.merchantId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanMerchantId)) {
    throw httpError('Identificador de comercio inválido.', 400);
  }
  const uniqueSubIds = Array.from(
    new Set(
      (Array.isArray(params.subOrderIds) ? params.subOrderIds : [])
        .map((id) => String(id || '').trim())
        .filter((id) => /^[a-zA-Z0-9_-]{4,128}$/.test(id))
    )
  );
  if (uniqueSubIds.length === 0 || uniqueSubIds.length > 100) {
    throw httpError('Debes indicar entre 1 y 100 subpedidos válidos para liquidar.', 400);
  }
  const rate = Number(params.exchangeRateUsd);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw httpError('Tasa BCV autoritativa no disponible en el servidor.', 503);
  }

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(cleanMerchantId);
    const subRefs = uniqueSubIds.map((id) => db.collection('subpedidos_alexpress').doc(id));
    const [merchantSnap, ...subSnaps] = await Promise.all([
      tx.get(merchantRef),
      ...subRefs.map((ref) => tx.get(ref)),
    ]);

    if (!merchantSnap.exists) {
      throw httpError('No se encontró el comercio solicitado.', 404);
    }
    const md = merchantSnap.data() || {};
    const bank = String(md.banco_receptor || '').trim().slice(0, 80);
    const phone = String(md.telefono_pago || '').trim().slice(0, 40);
    const docId = String(md.cedula_titular_pago || md.rif_cedula || '').trim().slice(0, 40);
    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Comercio').trim().slice(0, 120);
    if (!bank || !phone || !docId) {
      throw httpError(
        'Este comercio no tiene completos sus datos bancarios de recepción (banco, teléfono y cédula/RIF).',
        409
      );
    }

    let productsGross = 0;
    let commissionUsd = 0;
    let netProducts = 0;
    let deliveryUsd = 0;

    for (let i = 0; i < subSnaps.length; i++) {
      const snap = subSnaps[i];
      const subId = uniqueSubIds[i];
      if (!snap.exists) {
        throw httpError(`El subpedido ${subId} no existe.`, 404);
      }
      const sd = snap.data() || {};
      if (String(sd.vendedor_uid || '') !== cleanMerchantId) {
        throw httpError(`El subpedido ${subId} no pertenece al comercio seleccionado.`, 403);
      }
      if (String(sd.estado_liquidacion || '') !== 'Disponible para transferencia') {
        throw httpError(
          `El subpedido ${subId} ya no está disponible para transferencia (estado actual: ${String(sd.estado_liquidacion || 'desconocido')}).`,
          409
        );
      }
      if (typeof sd.liquidacion_id === 'string' && sd.liquidacion_id.trim() !== '') {
        throw httpError(`El subpedido ${subId} ya está asociado a una liquidación existente.`, 409);
      }
      const subProd = Math.max(0, round2(Number(sd.subtotal_productos_usd ?? 0)));
      const subComm = Math.max(0, round2(Number(sd.comision_alexpress_usd ?? 0)));
      const subNet = Math.max(0, round2(Number(sd.ganancia_tienda_usd ?? subProd - subComm)));
      const subDel = Math.max(0, round2(Number(sd.costo_delivery_usd ?? 0)));
      productsGross = round2(productsGross + subProd);
      commissionUsd = round2(commissionUsd + subComm);
      netProducts = round2(netProducts + subNet);
      deliveryUsd = round2(deliveryUsd + subDel);
    }

    const totalTransferUsd = round2(netProducts + deliveryUsd);
    const amountVes = round2(totalTransferUsd * rate);
    if (totalTransferUsd <= 0) {
      throw httpError('El monto total calculado de la liquidación debe ser mayor a cero.', 409);
    }

    const payoutRef = db.collection('liquidaciones_tiendas').doc();
    const todayIso = new Date().toISOString().slice(0, 10);

    tx.create(payoutRef, {
      vendedor_uid: cleanMerchantId,
      nombre_tienda: storeName,
      subpedidos_ids: uniqueSubIds,
      bruto_productos_usd: productsGross,
      comision_alexpress_usd: commissionUsd,
      neto_tienda_usd: netProducts,
      delivery_total_usd: deliveryUsd,
      total_transferencia_usd: totalTransferUsd,
      moneda_pago: 'VES',
      monto_pagado: amountVes,
      tasa_bcv: rate,
      estado: 'Transferencia en proceso',
      banco_destino: bank,
      telefono_pago: phone,
      cedula_pago: docId,
      referencia_bancaria: '',
      fecha_transferencia: todayIso,
      comprobante_url: '',
      admin_uid: params.actorUid,
      admin_nombre: params.actorEmail.slice(0, 120) || 'Admin',
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });

    for (const ref of subRefs) {
      tx.update(ref, {
        estado_liquidacion: 'Transferencia en proceso',
        liquidacion_id: payoutRef.id,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail || 'Admin',
      actorRole: params.actorRole,
      action: 'STORE_PAYOUT_STARTED_SERVIDOR',
      targetType: 'liquidaciones_tiendas',
      targetId: payoutRef.id,
      details: `${storeName} · ${uniqueSubIds.length} subpedido(s) · Total $${totalTransferUsd.toFixed(2)} (Bs ${amountVes.toFixed(2)} @ ${rate.toFixed(2)})`,
    });

    return {
      ok: true as const,
      payoutId: payoutRef.id,
      storeName,
      totalTransferUsd,
      amountVes,
      exchangeRate: rate,
      bank,
      subOrderCount: uniqueSubIds.length,
    };
  });
}

function isValidIsoCalendarDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 2020 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}

function parseStrictCurrency(raw: unknown): 'USD' | 'VES' | null {
  if (raw === 'USD') return 'USD';
  if (raw === 'VES') return 'VES';
  return null;
}

function writeServerNotification(
  tx: Transaction,
  db: Firestore,
  payload: {
    targetUid: string;
    targetRole: 'comprador' | 'vendedor' | 'admin';
    eventKey: string;
    title: string;
    body: string;
    linkModule?: 'compradores' | 'comercios' | 'admin';
    referenceId?: string;
  }
) {
  const cleanTarget = String(payload.targetUid || '').trim();
  if (!cleanTarget) return;
  const ref = db.collection('notificaciones_alexpress').doc();
  tx.set(ref, {
    target_uid: cleanTarget,
    target_role: payload.targetRole,
    event_key: payload.eventKey.slice(0, 60),
    titulo: payload.title.slice(0, 140),
    cuerpo: payload.body.slice(0, 500),
    leido: false,
    ...(payload.linkModule ? { link_module: payload.linkModule } : {}),
    ...(payload.referenceId ? { referencia_id: payload.referenceId.slice(0, 128) } : {}),
    created_at: FieldValue.serverTimestamp(),
  });
}

function isServerStrikeActive(entry: Record<string, unknown>, nowMs: number): boolean {
  if (entry.expirado === true) return false;
  if (typeof entry.vence_at === 'string' && entry.vence_at.trim() !== '') {
    const expMs = Date.parse(entry.vence_at);
    if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  }
  return true;
}

function countActiveServerStrikes(history: Array<Record<string, unknown>>, fallbackCount: number, nowMs: number): number {
  if (history.length === 0) return Math.max(0, Math.min(10, Math.floor(fallbackCount)));
  return history.filter((entry) => isServerStrikeActive(entry, nowMs)).length;
}

export async function executeAdminConfirmStorePayoutTransaction(
  db: Firestore,
  params: {
    payoutId: string;
    currency: unknown;
    exchangeRateUsd: number;
    referenceNumber: string;
    transferDate: string;
    receiptUrl: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanPayoutId = String(params.payoutId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanPayoutId)) {
    throw httpError('Identificador de liquidación inválido.', 400);
  }
  const currency = parseStrictCurrency(params.currency);
  if (!currency) {
    throw httpError('Moneda de pago inválida. Solo se permite USD o VES.', 400);
  }
  const cleanRef = String(params.referenceNumber || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  if (cleanRef.length < 4) {
    throw httpError('Ingresa una referencia bancaria válida (mínimo 4 caracteres).', 400);
  }
  const cleanDate = isValidIsoCalendarDate(params.transferDate);
  if (!cleanDate) {
    throw httpError('Fecha de transferencia inválida (usa formato YYYY-MM-DD real).', 400);
  }
  if (!isSafeProofUrl(params.receiptUrl)) {
    throw httpError('Comprobante bancario inválido. Usa un archivo alojado en Storage/Cloudinary por HTTPS, imagen raster válida o PDF.', 400);
  }
  const rate = Number(params.exchangeRateUsd);
  if (currency === 'VES' && (!Number.isFinite(rate) || rate <= 0)) {
    throw httpError('Tasa BCV autoritativa no disponible en el servidor.', 503);
  }
  if (currency === 'USD' && params.exchangeRateUsd !== 0 && (!Number.isFinite(rate) || rate < 0)) {
    throw httpError('Tasa BCV inválida en el servidor.', 400);
  }

  return db.runTransaction(async (tx) => {
    const payoutRef = db.collection('liquidaciones_tiendas').doc(cleanPayoutId);
    const payoutSnap = await tx.get(payoutRef);
    if (!payoutSnap.exists) {
      throw httpError('La liquidación no existe.', 404);
    }
    const pd = payoutSnap.data() || {};
    const currentStatus = String(pd.estado || '');
    if (currentStatus === 'Pagado') {
      throw httpError('Esta liquidación ya fue confirmada como Pagado previamente.', 409);
    }
    if (currentStatus !== 'Transferencia en proceso') {
      throw httpError(`No se puede confirmar una liquidación en estado "${currentStatus}".`, 409);
    }

    const payoutMerchantUid = String(pd.vendedor_uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(payoutMerchantUid)) {
      throw httpError('La liquidación no tiene un comercio válido asociado.', 409);
    }
    const totalUsd = round2(Number(pd.total_transferencia_usd ?? 0));
    if (!Number.isFinite(totalUsd) || totalUsd <= 0) {
      throw httpError('La liquidación no tiene un monto USD válido para confirmar.', 409);
    }

    const rawSubOrderIds = Array.isArray(pd.subpedidos_ids) ? pd.subpedidos_ids : null;
    if (!rawSubOrderIds || rawSubOrderIds.length === 0) {
      throw httpError('La liquidación no contiene subpedidos asociados válidos.', 409);
    }
    const subOrderIds: string[] = [];
    const seenSub = new Set<string>();
    for (const rawId of rawSubOrderIds) {
      const sid = typeof rawId === 'string' ? rawId.trim() : '';
      if (!/^[a-zA-Z0-9_-]{4,128}$/.test(sid)) {
        throw httpError('La liquidación contiene un identificador de subpedido inválido.', 409);
      }
      if (seenSub.has(sid)) {
        throw httpError(`Subpedido duplicado detectado en la liquidación (${sid}).`, 409);
      }
      seenSub.add(sid);
      subOrderIds.push(sid);
    }

    const subRefs = subOrderIds.map((id) => db.collection('subpedidos_alexpress').doc(id));
    const subSnaps = await Promise.all(subRefs.map((ref) => tx.get(ref)));

    let recomputedTotalUsd = 0;
    for (let i = 0; i < subOrderIds.length; i++) {
      const sid = subOrderIds[i];
      const snap = subSnaps[i];
      if (!snap.exists) {
        throw httpError(`El subpedido ${sid} referenciado en la liquidación no existe. Operación abortada.`, 409);
      }
      const sd = snap.data() || {};
      if (String(sd.vendedor_uid || '') !== payoutMerchantUid) {
        throw httpError(`El subpedido ${sid} no pertenece al vendedor de esta liquidación.`, 409);
      }
      if (String(sd.liquidacion_id || '') !== cleanPayoutId) {
        throw httpError(`El subpedido ${sid} tiene un liquidacion_id distinto al de esta liquidación.`, 409);
      }
      if (String(sd.estado_liquidacion || '') !== 'Transferencia en proceso') {
        throw httpError(
          `El subpedido ${sid} está en un estado incompatible para confirmación (${String(sd.estado_liquidacion || 'desconocido')}).`,
          409
        );
      }
      const subProd = Math.max(0, round2(Number(sd.subtotal_productos_usd ?? 0)));
      const subComm = Math.max(0, round2(Number(sd.comision_alexpress_usd ?? 0)));
      const subNet = Math.max(0, round2(Number(sd.ganancia_tienda_usd ?? subProd - subComm)));
      const subDel = Math.max(0, round2(Number(sd.costo_delivery_usd ?? 0)));
      recomputedTotalUsd = round2(recomputedTotalUsd + subNet + subDel);
    }

    if (Math.abs(recomputedTotalUsd - totalUsd) > 0.02) {
      throw httpError(
        `Inconsistencia financiera detectada: el monto de la liquidación ($${totalUsd.toFixed(2)}) no coincide con la suma de sus subpedidos ($${recomputedTotalUsd.toFixed(2)}).`,
        409
      );
    }

    const storedRate = Number(pd.tasa_bcv ?? 0);
    const effectiveRate = Number.isFinite(rate) && rate > 0 ? rate : storedRate;
    if (currency === 'VES' && (!Number.isFinite(effectiveRate) || effectiveRate <= 0)) {
      throw httpError('No hay una tasa BCV válida para calcular el pago en bolívares.', 503);
    }
    const authoritativePaidAmount = currency === 'USD' ? recomputedTotalUsd : round2(recomputedTotalUsd * effectiveRate);

    tx.update(payoutRef, {
      estado: 'Pagado',
      moneda_pago: currency,
      monto_pagado: authoritativePaidAmount,
      tasa_bcv: Number.isFinite(effectiveRate) && effectiveRate > 0 ? effectiveRate : 0,
      referencia_bancaria: cleanRef,
      fecha_transferencia: cleanDate,
      comprobante_url: params.receiptUrl.trim(),
      admin_uid: params.actorUid,
      admin_nombre: params.actorEmail.slice(0, 120) || 'Admin',
      updated_at: FieldValue.serverTimestamp(),
    });

    for (const ref of subRefs) {
      tx.update(ref, {
        estado_liquidacion: 'Pagado',
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail || 'Admin',
      actorRole: params.actorRole,
      action: 'STORE_PAYOUT_PAID_SERVIDOR',
      targetType: 'liquidaciones_tiendas',
      targetId: cleanPayoutId,
      details: `${String(pd.nombre_tienda || 'Comercio')} · ${subOrderIds.length} subpedido(s) · ${currency} ${authoritativePaidAmount.toFixed(2)} · Ref ${cleanRef} (conciliación manual admin)`,
      evidencePresent: true,
    });

    return {
      ok: true as const,
      payoutId: cleanPayoutId,
      merchantId: payoutMerchantUid,
      storeName: String(pd.nombre_tienda || ''),
      currency,
      paidAmount: authoritativePaidAmount,
      exchangeRate: Number.isFinite(effectiveRate) && effectiveRate > 0 ? effectiveRate : 0,
      referenceNumber: cleanRef,
    };
  });
}

export async function executeAdminProcessRefundTransaction(
  db: Firestore,
  params: {
    refundId: string;
    currency: unknown;
    exchangeRateUsd: number;
    referenceNumber: string;
    refundDate: string;
    receiptUrl: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanRefundId = String(params.refundId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanRefundId)) {
    throw httpError('Identificador de reembolso inválido.', 400);
  }
  const currency = parseStrictCurrency(params.currency);
  if (!currency) {
    throw httpError('Moneda de reembolso inválida. Solo se permite USD o VES.', 400);
  }
  const cleanRef = String(params.referenceNumber || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  if (cleanRef.length < 4) {
    throw httpError('Ingresa una referencia bancaria válida para el reembolso (mínimo 4 caracteres).', 400);
  }
  const cleanDate = isValidIsoCalendarDate(params.refundDate);
  if (!cleanDate) {
    throw httpError('Fecha de reembolso inválida (usa formato YYYY-MM-DD real).', 400);
  }
  if (!isSafeProofUrl(params.receiptUrl)) {
    throw httpError('Comprobante de reembolso inválido. Usa un archivo alojado en Storage/Cloudinary por HTTPS, imagen raster válida o PDF.', 400);
  }
  const rate = Number(params.exchangeRateUsd);
  if (currency === 'VES' && (!Number.isFinite(rate) || rate <= 0)) {
    throw httpError('Tasa BCV autoritativa no disponible en el servidor.', 503);
  }
  if (currency === 'USD' && params.exchangeRateUsd !== 0 && (!Number.isFinite(rate) || rate < 0)) {
    throw httpError('Tasa BCV inválida en el servidor.', 400);
  }

  return db.runTransaction(async (tx) => {
    const refundRef = db.collection('reembolsos_alexpress').doc(cleanRefundId);
    const refundSnap = await tx.get(refundRef);
    if (!refundSnap.exists) {
      throw httpError('El registro de reembolso no existe.', 404);
    }
    const rd = refundSnap.data() || {};
    const currentStatus = String(rd.estado || '');
    if (currentStatus === 'Reembolsado') {
      throw httpError('Este reembolso ya fue procesado previamente.', 409);
    }
    if (currentStatus !== 'Pendiente') {
      throw httpError(`No se puede procesar un reembolso en estado "${currentStatus}".`, 409);
    }

    const amountUsd = round2(Number(rd.monto_usd ?? rd.amount_usd ?? 0));
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      throw httpError('El reembolso no tiene un monto USD válido en el servidor.', 409);
    }

    const linkedSubOrderId = String(rd.subpedido_id || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(linkedSubOrderId)) {
      throw httpError('El reembolso no está vinculado a un subpedido válido.', 409);
    }
    const subRef = db.collection('subpedidos_alexpress').doc(linkedSubOrderId);
    const linkedMasterId = String(rd.compra_general_id || '').trim();
    const masterRef = linkedMasterId && /^[a-zA-Z0-9_-]{4,128}$/.test(linkedMasterId)
      ? db.collection('compras_generales').doc(linkedMasterId)
      : null;

    const [subSnap, masterSnap] = await Promise.all([
      tx.get(subRef),
      masterRef ? tx.get(masterRef) : Promise.resolve(null),
    ]);

    if (!subSnap.exists) {
      throw httpError(`El subpedido vinculado (${linkedSubOrderId}) no existe.`, 409);
    }
    const sd = subSnap.data() || {};
    if (linkedMasterId && masterRef && !masterSnap?.exists) {
      throw httpError(`La compra general vinculada (${linkedMasterId}) no existe.`, 409);
    }
    if (String(sd.comprador_uid || '') !== String(rd.comprador_uid || '')) {
      throw httpError('El comprador del reembolso no coincide con el comprador del subpedido.', 409);
    }
    if (String(sd.estado_pago || '') !== 'approved') {
      throw httpError('Solo se pueden reembolsar subpedidos cuyo pago haya sido aprobado.', 409);
    }
    const subStatus = String(sd.estado || '');
    if (subStatus !== 'Cancelado' && subStatus !== 'Rechazado por tienda') {
      throw httpError(
        `El subpedido no está en un estado reembolsable (estado actual: "${subStatus || 'desconocido'}").`,
        409
      );
    }
    if (sd.reembolso_procesado === true || (typeof sd.reembolso_id === 'string' && sd.reembolso_id.trim() !== '')) {
      throw httpError('Ya existe un reembolso procesado para este subpedido. Doble reembolso bloqueado.', 409);
    }

    // Legacy compatibility: prefer total_cobro_usd, fall back to subtotal_productos_usd + costo_delivery_usd
    const legacyMaxUsd = round2(
      Math.max(0, Number(sd.subtotal_productos_usd ?? 0)) + Math.max(0, Number(sd.costo_delivery_usd ?? 0))
    );
    const maxRefundableUsd =
      Number.isFinite(Number(sd.total_cobro_usd)) && Number(sd.total_cobro_usd) > 0
        ? round2(Number(sd.total_cobro_usd))
        : legacyMaxUsd;
    if (!Number.isFinite(maxRefundableUsd) || maxRefundableUsd <= 0) {
      throw httpError('No se pudo determinar el importe máximo reembolsable del subpedido.', 409);
    }
    if (amountUsd > maxRefundableUsd + 0.01) {
      throw httpError(
        `El importe del reembolso ($${amountUsd.toFixed(2)}) excede el importe reembolsable del subpedido ($${maxRefundableUsd.toFixed(2)}).`,
        409
      );
    }

    const storedRate = Number(rd.tasa_bcv ?? 0);
    const effectiveRate = Number.isFinite(rate) && rate > 0 ? rate : storedRate;
    if (currency === 'VES' && (!Number.isFinite(effectiveRate) || effectiveRate <= 0)) {
      throw httpError('No hay una tasa BCV válida para calcular el reembolso en bolívares.', 503);
    }
    const authoritativePaidAmount = currency === 'USD' ? amountUsd : round2(amountUsd * effectiveRate);

    tx.update(refundRef, {
      estado: 'Reembolsado',
      moneda: currency,
      monto_pagado: authoritativePaidAmount,
      tasa_bcv: Number.isFinite(effectiveRate) && effectiveRate > 0 ? effectiveRate : 0,
      referencia_bancaria: cleanRef,
      fecha_reembolso: cleanDate,
      comprobante_url: params.receiptUrl.trim(),
      admin_uid: params.actorUid,
      admin_nombre: params.actorEmail.slice(0, 120) || 'Admin',
      updated_at: FieldValue.serverTimestamp(),
    });

    tx.update(subRef, {
      reembolso_procesado: true,
      reembolso_id: cleanRefundId,
      reembolso_monto_usd: amountUsd,
      reembolso_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail || 'Admin',
      actorRole: params.actorRole,
      action: 'BUYER_REFUND_PROCESSED_SERVIDOR',
      targetType: 'reembolsos_alexpress',
      targetId: cleanRefundId,
      details: `${String(rd.comprador_nombre || 'Comprador')} · sub=${linkedSubOrderId} · $${amountUsd.toFixed(2)} (${currency} ${authoritativePaidAmount.toFixed(2)}) · Ref ${cleanRef} (conciliación manual admin)`,
      evidencePresent: true,
    });

    return {
      ok: true as const,
      refundId: cleanRefundId,
      subOrderId: linkedSubOrderId,
      buyerUid: String(rd.comprador_uid || ''),
      amountUsd,
      currency,
      amountPaid: authoritativePaidAmount,
      exchangeRate: Number.isFinite(effectiveRate) && effectiveRate > 0 ? effectiveRate : 0,
      referenceNumber: cleanRef,
    };
  });
}

// =========================================================================
// Final Phase Hardening: Admin-only Merchant & Account Request Transactions
// =========================================================================

export async function executeAdminSetMerchantVerificationTransaction(
  db: Firestore,
  params: {
    merchantId: string;
    verified: boolean;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanMerchantId = String(params.merchantId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanMerchantId)) {
    throw httpError('Identificador de comercio inválido.', 400);
  }
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(cleanMerchantId);
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      throw httpError('El comercio no existe.', 404);
    }
    const md = merchantSnap.data() || {};
    const slug = String(md.slug || '').trim();
    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Comercio').trim().slice(0, 120);
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    if (params.verified) {
      tx.update(merchantRef, {
        verificado: true,
        fecha_verificacion: new Date().toISOString().slice(0, 45),
        verificacion_estado: 'approved',
        verificacion_resumen: `Verificado por administrador (${actorLabel}).`.slice(0, 290),
        verificacion_motivo_rechazo: '',
        updated_at: FieldValue.serverTimestamp(),
      });
      if (pubRef && pubSnap?.exists) {
        tx.update(pubRef, {
          verificado: true,
          updated_at: FieldValue.serverTimestamp(),
        });
      }
      writeServerNotification(tx, db, {
        targetUid: cleanMerchantId,
        targetRole: 'vendedor',
        eventKey: 'verificacion_identidad',
        title: 'Tienda verificada oficialmente',
        body: `${storeName} ahora muestra el check normal de tienda verificada.`,
        linkModule: 'comercios',
        referenceId: cleanMerchantId,
      });
    } else {
      tx.update(merchantRef, {
        verificado: false,
        verificacion_estado: 'rejected',
        verificacion_resumen: `Verificación retirada por ${actorLabel}.`.slice(0, 290),
        updated_at: FieldValue.serverTimestamp(),
      });
      if (pubRef && pubSnap?.exists) {
        tx.update(pubRef, {
          verificado: false,
          updated_at: FieldValue.serverTimestamp(),
        });
      }
      writeServerNotification(tx, db, {
        targetUid: cleanMerchantId,
        targetRole: 'vendedor',
        eventKey: 'verificacion_identidad',
        title: 'Verificación de tienda retirada',
        body: `Administración retiró temporalmente la insignia de verificación de "${storeName}".`,
        linkModule: 'comercios',
        referenceId: cleanMerchantId,
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: params.verified ? 'MERCHANT_VERIFIED_SERVIDOR' : 'MERCHANT_VERIFICATION_REVOKED_SERVIDOR',
      targetType: 'comercios_alexpress',
      targetId: cleanMerchantId,
      details: `${storeName}: verificado=${String(params.verified)}`,
    });

    return { ok: true as const, merchantId: cleanMerchantId, verified: params.verified };
  });
}

export async function executeAdminAddMerchantStrikeTransaction(
  db: Firestore,
  params: {
    merchantId: string;
    reason: string;
    expireDays?: number;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanMerchantId = String(params.merchantId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanMerchantId)) {
    throw httpError('Identificador de comercio inválido.', 400);
  }
  const cleanReason = String(params.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 260);
  if (cleanReason.length < 4) {
    throw httpError('Indica el motivo del strike (mínimo 4 caracteres).', 400);
  }
  const rawDays = params.expireDays ?? 60;
  const safeDays = typeof rawDays === 'number' && Number.isFinite(rawDays)
    ? Math.max(0, Math.min(3650, Math.floor(rawDays)))
    : 60;
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(cleanMerchantId);
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      throw httpError('El comercio no existe.', 404);
    }
    const md = merchantSnap.data() || {};
    const slug = String(md.slug || '').trim();
    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Comercio').trim().slice(0, 120);
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const existingHistory = Array.isArray(md.strike_historial)
      ? (md.strike_historial as Array<Record<string, unknown>>)
      : [];
    const activeExisting = countActiveServerStrikes(existingHistory, Number(md.strikes ?? 0), nowMs);
    const nextStrikes = Math.min(10, activeExisting + 1);
    const autoSuspended = nextStrikes >= 3;
    const expiresAtIso = safeDays > 0 ? new Date(nowMs + safeDays * 86_400_000).toISOString() : '';

    const nextHistory = [
      ...existingHistory.slice(-19),
      {
        strike_numero: nextStrikes,
        motivo: cleanReason,
        admin_uid: params.actorUid,
        admin_nombre: actorLabel.slice(0, 100),
        fecha: nowIso,
        ...(expiresAtIso ? { vence_at: expiresAtIso } : {}),
        expirado: false,
      },
    ];

    const suspensionReason = autoSuspended
      ? `Cuenta suspendida por acumular ${nextStrikes} strikes. Motivo último strike: ${cleanReason}`.slice(0, 280)
      : undefined;

    const merchantUpdate: Record<string, unknown> = {
      strikes: nextStrikes,
      strike_motivo: cleanReason,
      strike_historial: nextHistory,
      updated_at: FieldValue.serverTimestamp(),
    };
    const publicUpdate: Record<string, unknown> = {
      strikes: nextStrikes,
      updated_at: FieldValue.serverTimestamp(),
    };
    if (autoSuspended && suspensionReason) {
      merchantUpdate.cuenta_suspendida = true;
      merchantUpdate.estado_cuenta = 'suspendida';
      merchantUpdate.suspension_motivo = suspensionReason;
      publicUpdate.cuenta_suspendida = true;
      publicUpdate.suspension_motivo = suspensionReason;
    }

    tx.update(merchantRef, merchantUpdate);
    if (pubRef && pubSnap?.exists) {
      tx.update(pubRef, publicUpdate);
    }

    writeServerNotification(tx, db, {
      targetUid: cleanMerchantId,
      targetRole: 'vendedor',
      eventKey: 'registro_aprobado_rechazado',
      title: autoSuspended
        ? `Cuenta suspendida (${nextStrikes}/3 strikes): ${storeName}`
        : `Strike recibido (${nextStrikes}/3): ${storeName}`,
      body: autoSuspended
        ? `Has acumulado ${nextStrikes} strikes (${cleanReason}) y tu cuenta de vendedor fue suspendida. Comunícate mediante un ticket con soporte humano.`
        : `Administración aplicó el strike #${nextStrikes} de 3: ${cleanReason}.${expiresAtIso ? ` Vence el ${new Date(expiresAtIso).toLocaleDateString('es-VE')}.` : ''} Al llegar a 3 strikes activos tu cuenta será suspendida.`,
      linkModule: 'comercios',
      referenceId: cleanMerchantId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: autoSuspended ? 'MERCHANT_STRIKE_3_SUSPENDED_SERVIDOR' : 'MERCHANT_STRIKE_ADDED_SERVIDOR',
      targetType: 'comercios_alexpress',
      targetId: cleanMerchantId,
      details: `Strike ${nextStrikes}/3 aplicado a ${storeName}: ${cleanReason}`,
    });

    return { ok: true as const, merchantId: cleanMerchantId, nextStrikes, autoSuspended };
  });
}

export async function executeAdminCleanupMerchantStrikesTransaction(
  db: Firestore,
  params: {
    merchantId: string;
    clearIndex?: number;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanMerchantId = String(params.merchantId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanMerchantId)) {
    throw httpError('Identificador de comercio inválido.', 400);
  }
  if (
    params.clearIndex !== undefined &&
    (typeof params.clearIndex !== 'number' || !Number.isInteger(params.clearIndex) || params.clearIndex < 0 || params.clearIndex > 100)
  ) {
    throw httpError('Índice de strike inválido.', 400);
  }
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(cleanMerchantId);
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      throw httpError('El comercio no existe.', 404);
    }
    const md = merchantSnap.data() || {};
    const slug = String(md.slug || '').trim();
    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Comercio').trim().slice(0, 120);
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const existing = Array.isArray(md.strike_historial)
      ? (md.strike_historial as Array<Record<string, unknown>>)
      : [];
    const nextHistory = existing.map((entry, idx) => {
      const expiredByDate =
        typeof entry.vence_at === 'string' &&
        entry.vence_at.trim() !== '' &&
        Date.parse(entry.vence_at) <= nowMs;
      const shouldExpire = params.clearIndex === idx || expiredByDate;
      if (!shouldExpire || entry.expirado === true) return entry;
      return {
        ...entry,
        expirado: true,
        limpiado_por: actorLabel,
        limpiado_at: nowIso,
      };
    });

    const activeStrikes = countActiveServerStrikes(nextHistory, 0, nowMs);
    const wasSuspended = md.cuenta_suspendida === true;
    const unsuspended = wasSuspended && activeStrikes < 3;

    const merchantUpdate: Record<string, unknown> = {
      strikes: activeStrikes,
      strike_historial: nextHistory,
      updated_at: FieldValue.serverTimestamp(),
    };
    const publicUpdate: Record<string, unknown> = {
      strikes: activeStrikes,
      updated_at: FieldValue.serverTimestamp(),
    };
    if (unsuspended) {
      merchantUpdate.cuenta_suspendida = false;
      merchantUpdate.estado_cuenta = 'activa';
      merchantUpdate.suspension_motivo = '';
      publicUpdate.cuenta_suspendida = false;
      publicUpdate.suspension_motivo = '';
    }

    tx.update(merchantRef, merchantUpdate);
    if (pubRef && pubSnap?.exists) {
      tx.update(pubRef, publicUpdate);
    }

    writeServerNotification(tx, db, {
      targetUid: cleanMerchantId,
      targetRole: 'vendedor',
      eventKey: 'registro_aprobado_rechazado',
      title: `Strikes actualizados (${activeStrikes}/3): ${storeName}`,
      body: unsuspended
        ? `Se limpiaron strikes vencidos de "${storeName}" y tu tienda fue reactivada (${activeStrikes}/3 activos).`
        : `Administración actualizó el historial de strikes de "${storeName}". Activos: ${activeStrikes}/3.`,
      linkModule: 'comercios',
      referenceId: cleanMerchantId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: 'MERCHANT_STRIKES_CLEANED_SERVIDOR',
      targetType: 'comercios_alexpress',
      targetId: cleanMerchantId,
      details: `Historial de strikes limpiado para ${storeName}. Activos restantes: ${activeStrikes}/3.`,
    });

    return { ok: true as const, merchantId: cleanMerchantId, activeStrikes, unsuspended };
  });
}

export async function executeAdminResetMerchantStrikesTransaction(
  db: Firestore,
  params: {
    merchantId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanMerchantId = String(params.merchantId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanMerchantId)) {
    throw httpError('Identificador de comercio inválido.', 400);
  }
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(cleanMerchantId);
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      throw httpError('El comercio no existe.', 404);
    }
    const md = merchantSnap.data() || {};
    const slug = String(md.slug || '').trim();
    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Comercio').trim().slice(0, 120);
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    const nowIso = new Date().toISOString();
    const existing = Array.isArray(md.strike_historial)
      ? (md.strike_historial as Array<Record<string, unknown>>)
      : [];
    const clearedHistory = existing.map((h) => ({
      ...h,
      expirado: true,
      limpiado_por: typeof h.limpiado_por === 'string' && h.limpiado_por ? h.limpiado_por : actorLabel,
      limpiado_at: typeof h.limpiado_at === 'string' && h.limpiado_at ? h.limpiado_at : nowIso,
    }));

    tx.update(merchantRef, {
      strikes: 0,
      strike_motivo: '',
      strike_historial: clearedHistory,
      updated_at: FieldValue.serverTimestamp(),
    });
    if (pubRef && pubSnap?.exists) {
      tx.update(pubRef, {
        strikes: 0,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerNotification(tx, db, {
      targetUid: cleanMerchantId,
      targetRole: 'vendedor',
      eventKey: 'registro_aprobado_rechazado',
      title: `Strikes reiniciados (0/3): ${storeName}`,
      body: `Administración reinició el historial de strikes de tu comercio "${storeName}".`,
      linkModule: 'comercios',
      referenceId: cleanMerchantId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: 'MERCHANT_STRIKES_RESET_SERVIDOR',
      targetType: 'comercios_alexpress',
      targetId: cleanMerchantId,
      details: `Strikes reiniciados a 0 para ${storeName}`,
    });

    return { ok: true as const, merchantId: cleanMerchantId, activeStrikes: 0 };
  });
}

export async function executeAdminSuspendMerchantTransaction(
  db: Firestore,
  params: {
    merchantId: string;
    reason: string;
    durationHours: number;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanMerchantId = String(params.merchantId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanMerchantId)) {
    throw httpError('Identificador de comercio inválido.', 400);
  }
  const cleanReason = String(params.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 280);
  if (cleanReason.length < 4) {
    throw httpError('Indica un motivo válido de suspensión (mínimo 4 caracteres).', 400);
  }
  const rawHours = Number(params.durationHours);
  if (!Number.isFinite(rawHours) || rawHours < 1 || rawHours > 87600) {
    throw httpError('Duración de suspensión inválida (1 a 87600 horas).', 400);
  }
  const safeHours = Math.floor(rawHours);
  const untilIso = new Date(Date.now() + safeHours * 3600 * 1000).toISOString().slice(0, 45);
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(cleanMerchantId);
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      throw httpError('El comercio no existe.', 404);
    }
    const md = merchantSnap.data() || {};
    const slug = String(md.slug || '').trim();
    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Comercio').trim().slice(0, 120);
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    tx.update(merchantRef, {
      cuenta_suspendida: true,
      estado_cuenta: 'suspendida',
      suspension_motivo: cleanReason,
      suspension_hasta: untilIso,
      updated_at: FieldValue.serverTimestamp(),
    });
    if (pubRef && pubSnap?.exists) {
      tx.update(pubRef, {
        cuenta_suspendida: true,
        suspension_motivo: cleanReason,
        suspension_hasta: untilIso,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerNotification(tx, db, {
      targetUid: cleanMerchantId,
      targetRole: 'vendedor',
      eventKey: 'registro_aprobado_rechazado',
      title: `Cuenta suspendida: ${storeName}`,
      body: `Tu tienda fue suspendida (${cleanReason}). Puedes abrir un ticket con soporte humano desde tu panel.`,
      linkModule: 'comercios',
      referenceId: cleanMerchantId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: 'MERCHANT_SUSPENDED_SERVIDOR',
      targetType: 'comercios_alexpress',
      targetId: cleanMerchantId,
      details: `${storeName} · ${safeHours}h · ${cleanReason}`,
    });

    return { ok: true as const, merchantId: cleanMerchantId, suspended: true, suspendedUntil: untilIso };
  });
}

export async function executeAdminUnsuspendMerchantTransaction(
  db: Firestore,
  params: {
    merchantId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanMerchantId = String(params.merchantId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanMerchantId)) {
    throw httpError('Identificador de comercio inválido.', 400);
  }
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const merchantRef = db.collection('comercios_alexpress').doc(cleanMerchantId);
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      throw httpError('El comercio no existe.', 404);
    }
    const md = merchantSnap.data() || {};
    const slug = String(md.slug || '').trim();
    const storeName = String(md.nombre_tienda || md.nombre_vendedor || 'Comercio').trim().slice(0, 120);
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    tx.update(merchantRef, {
      cuenta_suspendida: false,
      estado_cuenta: 'activa',
      suspension_motivo: '',
      suspension_hasta: '',
      updated_at: FieldValue.serverTimestamp(),
    });
    if (pubRef && pubSnap?.exists) {
      tx.update(pubRef, {
        cuenta_suspendida: false,
        suspension_motivo: '',
        suspension_hasta: '',
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerNotification(tx, db, {
      targetUid: cleanMerchantId,
      targetRole: 'vendedor',
      eventKey: 'registro_aprobado_rechazado',
      title: `Cuenta reactivada: ${storeName}`,
      body: `Administración levantó la suspensión de "${storeName}". Ya puedes operar nuevamente.`,
      linkModule: 'comercios',
      referenceId: cleanMerchantId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: 'MERCHANT_UNSUSPENDED_SERVIDOR',
      targetType: 'comercios_alexpress',
      targetId: cleanMerchantId,
      details: `${storeName} reactivado por administración`,
    });

    return { ok: true as const, merchantId: cleanMerchantId, suspended: false };
  });
}

export async function executeAdminReviewAccountRequestTransaction(
  db: Firestore,
  params: {
    requestId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanReqId = String(params.requestId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanReqId)) {
    throw httpError('Identificador de solicitud inválido.', 400);
  }
  if (params.decision !== 'approved' && params.decision !== 'rejected') {
    throw httpError('Decisión inválida (approved o rejected).', 400);
  }
  const cleanReason = String(params.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const reqRef = db.collection('solicitudes_cuentas').doc(cleanReqId);
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists) {
      throw httpError('La solicitud de cuenta no existe.', 404);
    }
    const rd = reqSnap.data() || {};
    const targetUid = String(rd.uid || '').trim();
    const accountType = rd.tipo_cuenta === 'comercio' ? 'comercio' : 'comprador';
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(targetUid)) {
      throw httpError('La solicitud no tiene un UID válido asociado.', 409);
    }

    const accountRef = db
      .collection(accountType === 'comercio' ? 'comercios_alexpress' : 'compradores_alexpress')
      .doc(targetUid);
    const accountSnap = await tx.get(accountRef);
    const slug = accountType === 'comercio' && accountSnap.exists ? String(accountSnap.data()?.slug || '').trim() : '';
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    tx.update(reqRef, {
      estado: params.decision,
      revisado_por_uid: params.actorUid,
      revisado_por_nombre: actorLabel,
      motivo_rechazo: params.decision === 'rejected' ? cleanReason : '',
      resolved_at: FieldValue.serverTimestamp(),
      resolved_at_ms: Date.now(),
      updated_at: FieldValue.serverTimestamp(),
    });

    if (accountSnap.exists) {
      if (accountType === 'comercio') {
        tx.update(accountRef, {
          estado_aprobacion: params.decision,
          aprobado_admin: params.decision === 'approved',
          aprobacion_motivo: params.decision === 'rejected' ? cleanReason : '',
          cuenta_suspendida: params.decision === 'rejected',
          estado_cuenta: params.decision === 'rejected' ? 'suspendida' : 'activa',
          suspension_motivo: params.decision === 'rejected' ? cleanReason : '',
          suspension_hasta: '',
          updated_at: FieldValue.serverTimestamp(),
        });
        if (pubRef && pubSnap?.exists) {
          tx.update(pubRef, {
            estado_aprobacion: params.decision,
            cuenta_suspendida: params.decision === 'rejected',
            suspension_motivo: params.decision === 'rejected' ? cleanReason : '',
            suspension_hasta: '',
            updated_at: FieldValue.serverTimestamp(),
          });
        }
      } else {
        tx.update(accountRef, {
          estado_aprobacion: params.decision,
          aprobado_admin: params.decision === 'approved',
          aprobacion_motivo: params.decision === 'rejected' ? cleanReason : '',
          cuenta_suspendida: params.decision === 'rejected',
          suspension_motivo: params.decision === 'rejected' ? cleanReason : '',
          updated_at: FieldValue.serverTimestamp(),
        });
      }
    }

    writeServerNotification(tx, db, {
      targetUid,
      targetRole: accountType === 'comercio' ? 'vendedor' : 'comprador',
      eventKey: 'registro_aprobado_rechazado',
      title: params.decision === 'approved' ? 'Cuenta aprobada por Administración' : 'Solicitud de cuenta rechazada',
      body:
        params.decision === 'approved'
          ? 'Tu cuenta ha sido aprobada por Administración y ya puedes operar en AlExpressVE.'
          : `Tu solicitud fue rechazada: ${cleanReason || 'Sin motivo especificado.'}`,
      linkModule: accountType === 'comercio' ? 'comercios' : 'compradores',
      referenceId: cleanReqId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: params.decision === 'approved' ? 'ACCOUNT_REQUEST_APPROVED_SERVIDOR' : 'ACCOUNT_REQUEST_REJECTED_SERVIDOR',
      targetType: 'solicitudes_cuentas',
      targetId: cleanReqId,
      details: `${accountType} (${targetUid}) -> ${params.decision}${cleanReason ? `: ${cleanReason}` : ''}`,
    });

    return { ok: true as const, requestId: cleanReqId, decision: params.decision, accountType, targetUid };
  });
}

export async function executeAdminReviewMerchantVerificationTransaction(
  db: Firestore,
  params: {
    verificationId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanVerificationId = String(params.verificationId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanVerificationId)) {
    throw httpError('Identificador de verificación inválido.', 400);
  }
  if (params.decision !== 'approved' && params.decision !== 'rejected') {
    throw httpError('Decisión inválida (approved o rejected).', 400);
  }
  const cleanReason = String(params.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';
  const nowIso = new Date().toISOString().slice(0, 45);

  return db.runTransaction(async (tx) => {
    const reqRef = db.collection('verificaciones_rif_comercios').doc(cleanVerificationId);
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists) {
      throw httpError('La solicitud de verificación no existe.', 404);
    }
    const rd = reqSnap.data() || {};
    const merchantUid = String(rd.vendedor_uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(merchantUid)) {
      throw httpError('La solicitud no tiene un vendedor válido asociado.', 409);
    }
    const docType = String(rd.tipo_documento || 'RIF').slice(0, 20);
    const docNumber = String(rd.rif_cedula || '').slice(0, 30);
    const storeName = String(rd.nombre_tienda || 'Comercio').slice(0, 120);

    const merchantRef = db.collection('comercios_alexpress').doc(merchantUid);
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      throw httpError('El comercio asociado a la verificación no existe.', 404);
    }
    const md = merchantSnap.data() || {};
    const slug = String(md.slug || rd.slug || '').trim();
    const pubRef = slug ? db.collection('tiendas_publicas').doc(slug) : null;
    const pubSnap = pubRef ? await tx.get(pubRef) : null;

    tx.update(reqRef, {
      estado: params.decision,
      revisado_por_uid: params.actorUid,
      revisado_por_nombre: actorLabel,
      motivo_rechazo: params.decision === 'rejected' ? cleanReason : '',
      updated_at: FieldValue.serverTimestamp(),
    });

    tx.update(merchantRef, {
      verificado: params.decision === 'approved',
      fecha_verificacion: params.decision === 'approved' ? nowIso : '',
      verificacion_estado: params.decision,
      verificacion_resumen:
        params.decision === 'approved'
          ? `Verificación ${docType} (${docNumber}) aprobada por ${actorLabel}.`.slice(0, 290)
          : `Verificación rechazada por ${actorLabel}: ${cleanReason}`.slice(0, 290),
      verificacion_motivo_rechazo: params.decision === 'rejected' ? cleanReason : '',
      updated_at: FieldValue.serverTimestamp(),
    });

    if (pubRef && pubSnap?.exists) {
      tx.update(pubRef, {
        verificado: params.decision === 'approved',
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerNotification(tx, db, {
      targetUid: merchantUid,
      targetRole: 'vendedor',
      eventKey: 'verificacion_identidad',
      title:
        params.decision === 'approved'
          ? `Verificación ${docType} aprobada`
          : `Verificación ${docType} rechazada`,
      body:
        params.decision === 'approved'
          ? `${storeName} quedó verificada oficialmente (${docType}: ${docNumber}).`
          : `Tu solicitud de verificación fue rechazada: ${cleanReason || 'Sube nuevamente documentos legibles.'}`,
      linkModule: 'comercios',
      referenceId: cleanVerificationId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: params.decision === 'approved' ? 'MERCHANT_RIF_APPROVED_SERVIDOR' : 'MERCHANT_RIF_REJECTED_SERVIDOR',
      targetType: 'verificaciones_rif_comercios',
      targetId: cleanVerificationId,
      details: `${merchantUid} · ${docType} ${docNumber} · ${cleanReason || params.decision}`,
    });

    return { ok: true as const, verificationId: cleanVerificationId, merchantUid, decision: params.decision };
  });
}

export async function executeAdminSuspendBuyerTransaction(
  db: Firestore,
  params: {
    buyerId: string;
    reason: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanBuyerId = String(params.buyerId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanBuyerId)) {
    throw httpError('Identificador de comprador inválido.', 400);
  }
  const cleanReason = String(params.reason || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 250);
  if (cleanReason.length < 4) {
    throw httpError('Indica un motivo válido de suspensión (mínimo 4 caracteres).', 400);
  }
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const buyerRef = db.collection('compradores_alexpress').doc(cleanBuyerId);
    const buyerSnap = await tx.get(buyerRef);
    if (!buyerSnap.exists) {
      throw httpError('El comprador no existe.', 404);
    }
    const bd = buyerSnap.data() || {};
    if (bd.cuenta_suspendida === true) {
      throw httpError('La cuenta del comprador ya se encuentra suspendida.', 409);
    }
    const buyerName = String(bd.nombre_completo || 'Comprador').trim().slice(0, 120);

    tx.update(buyerRef, {
      cuenta_suspendida: true,
      suspension_motivo: cleanReason,
      updated_at: FieldValue.serverTimestamp(),
    });

    writeServerNotification(tx, db, {
      targetUid: cleanBuyerId,
      targetRole: 'comprador',
      eventKey: 'registro_aprobado_rechazado',
      title: 'Cuenta de comprador suspendida',
      body: `Tu cuenta fue suspendida por administración (${cleanReason}). Puedes comunicarte con soporte para solicitar revisión.`,
      linkModule: 'compradores',
      referenceId: cleanBuyerId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: 'BUYER_SUSPENDED_SERVIDOR',
      targetType: 'compradores_alexpress',
      targetId: cleanBuyerId,
      details: `${buyerName} · ${cleanReason}`,
    });

    return { ok: true as const, buyerId: cleanBuyerId, suspended: true, reason: cleanReason };
  });
}

export async function executeAdminUnsuspendBuyerTransaction(
  db: Firestore,
  params: {
    buyerId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanBuyerId = String(params.buyerId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanBuyerId)) {
    throw httpError('Identificador de comprador inválido.', 400);
  }
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const buyerRef = db.collection('compradores_alexpress').doc(cleanBuyerId);
    const buyerSnap = await tx.get(buyerRef);
    if (!buyerSnap.exists) {
      throw httpError('El comprador no existe.', 404);
    }
    const bd = buyerSnap.data() || {};
    if (bd.cuenta_suspendida !== true) {
      throw httpError('La cuenta del comprador no está suspendida actualmente.', 409);
    }
    const buyerName = String(bd.nombre_completo || 'Comprador').trim().slice(0, 120);

    tx.update(buyerRef, {
      cuenta_suspendida: false,
      suspension_motivo: '',
      updated_at: FieldValue.serverTimestamp(),
    });

    writeServerNotification(tx, db, {
      targetUid: cleanBuyerId,
      targetRole: 'comprador',
      eventKey: 'registro_aprobado_rechazado',
      title: 'Cuenta de comprador reactivada',
      body: 'Administración levantó la suspensión de tu cuenta. Ya puedes comprar nuevamente en AlExpressVE.',
      linkModule: 'compradores',
      referenceId: cleanBuyerId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: 'BUYER_UNSUSPENDED_SERVIDOR',
      targetType: 'compradores_alexpress',
      targetId: cleanBuyerId,
      details: `${buyerName} reactivado por administración`,
    });

    return { ok: true as const, buyerId: cleanBuyerId, suspended: false };
  });
}

export async function executeAdminReviewBuyerKycTransaction(
  db: Firestore,
  params: {
    buyerId: string;
    sessionId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanBuyerId = String(params.buyerId || '').trim();
  const cleanSessionId = String(params.sessionId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanBuyerId) || !/^[a-zA-Z0-9_-]{4,128}$/.test(cleanSessionId)) {
    throw httpError('Identificador de comprador o sesión KYC inválido.', 400);
  }
  if (params.decision !== 'approved' && params.decision !== 'rejected') {
    throw httpError('decision debe ser approved o rejected.', 400);
  }
  const cleanReason = String(params.reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';
  const nowIso = new Date().toISOString();

  return db.runTransaction(async (tx) => {
    const sesRef = db.collection('biometria_verificaciones').doc(cleanSessionId);
    const buyerRef = db.collection('compradores_alexpress').doc(cleanBuyerId);
    const [sesSnap, buyerSnap] = await Promise.all([tx.get(sesRef), tx.get(buyerRef)]);
    if (!sesSnap.exists) {
      throw httpError('La sesión de verificación KYC no existe.', 404);
    }
    if (!buyerSnap.exists) {
      throw httpError('El comprador no existe.', 404);
    }
    const sd = sesSnap.data() || {};
    if (String(sd.comprador_uid || '').trim() !== cleanBuyerId) {
      throw httpError('La sesión KYC no pertenece al comprador indicado.', 409);
    }
    if (sd.estado !== 'pending_review') {
      throw httpError('La sesión KYC ya fue revisada o no está pendiente de revisión.', 409);
    }

    tx.update(sesRef, {
      estado: params.decision,
      revisado_por_uid: params.actorUid,
      revisado_por_nombre: actorLabel,
      nota_revision: cleanReason,
      updated_at: FieldValue.serverTimestamp(),
    });

    tx.update(buyerRef, {
      kyc_estado: params.decision,
      kyc_resumen:
        params.decision === 'approved'
          ? `Aprobado manualmente por ${actorLabel}`.slice(0, 290)
          : `Rechazado por ${actorLabel}: ${cleanReason}`.slice(0, 290),
      kyc_motivo_rechazo: params.decision === 'rejected' ? cleanReason : '',
      kyc_updated_at: nowIso,
      updated_at: FieldValue.serverTimestamp(),
    });

    writeServerNotification(tx, db, {
      targetUid: cleanBuyerId,
      targetRole: 'comprador',
      eventKey: 'verificacion_identidad',
      title: params.decision === 'approved' ? 'Identidad verificada' : 'Verificación KYC rechazada',
      body:
        params.decision === 'approved'
          ? 'Tu identidad fue aprobada. Ya puedes explorar tiendas y comprar en AlExpressVE.'
          : `Tu verificación necesita correcciones: ${cleanReason || 'Vuelve a intentar.'}`,
      linkModule: 'compradores',
      referenceId: cleanSessionId,
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: params.decision === 'approved' ? 'BUYER_KYC_APPROVED_SERVIDOR' : 'BUYER_KYC_REJECTED_SERVIDOR',
      targetType: 'compradores_alexpress',
      targetId: cleanBuyerId,
      details: `${cleanSessionId} · ${cleanReason || params.decision}`,
    });

    return { ok: true as const, buyerId: cleanBuyerId, sessionId: cleanSessionId, decision: params.decision };
  });
}

export async function executeAdminSaveExchangeRateConfigTransaction(
  db: Firestore,
  params: {
    mode: unknown;
    manualRate: unknown;
    sourceLabel: unknown;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  if (params.mode !== 'bcv_auto' && params.mode !== 'manual_admin') {
    throw httpError('Modo de tasa inválido (solo bcv_auto o manual_admin).', 400);
  }
  const rateVal = Number(params.manualRate ?? 0);
  if (params.mode === 'manual_admin' && (!Number.isFinite(rateVal) || rateVal <= 0 || rateVal > 1_000_000)) {
    throw httpError('Ingresa una tasa manual válida mayor a 0 VES/USD.', 400);
  }
  const safeRate = Number.isFinite(rateVal) && rateVal > 0 ? round2(rateVal) : 0;
  const cleanSource =
    String(params.sourceLabel || '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, 80) || 'Ajuste Manual AlExpressVE';
  const actorLabel = params.actorEmail.slice(0, 120) || 'Administración';

  return db.runTransaction(async (tx) => {
    const cfgRef = db.collection('configuracion_alexpress').doc('tasa_cambio');
    tx.set(cfgRef, {
      modo: params.mode,
      tasa_manual: safeRate,
      fuente: cleanSource,
      actualizado_por_uid: params.actorUid,
      actualizado_por_nombre: actorLabel,
      updated_at: FieldValue.serverTimestamp(),
    });

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: actorLabel,
      actorRole: params.actorRole,
      action: 'EXCHANGE_RATE_CONFIG_UPDATED_SERVIDOR',
      targetType: 'configuracion_alexpress',
      targetId: 'tasa_cambio',
      details: `modo=${params.mode} · tasa_manual=${safeRate.toFixed(2)} · fuente=${cleanSource}`,
    });

    return { ok: true as const, mode: params.mode, manualRate: safeRate, sourceLabel: cleanSource };
  });
}

export function registerPhase2SecurityRoutes(deps: {
  app: Express;
  requireFirebaseAuth: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>;
  fetchExchangeRate: (forceFresh: boolean) => Promise<{ rate: number; source: string }>;
  assessPaymentProof?: (input: { proofImageDataUrl: string; paymentMethod: 'pago_movil' | 'transferencia'; declaredBank: string; declaredReference: string; declaredAmount?: number; declaredDateTime?: string }) => Promise<Record<string, unknown>>;
  assessDeliveryProof?: (input: { evidenceImageDataUrl: string; evidenceType: 'image' | 'video_frame' }) => Promise<Record<string, unknown>>;
}) {
  const { app, requireFirebaseAuth, fetchExchangeRate, assessPaymentProof, assessDeliveryProof } = deps;

  const paymentAiRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const allowPaymentAiAssessment = (uid: string): boolean => {
    const now = Date.now();
    const current = paymentAiRateBuckets.get(uid);
    if (!current || current.resetAt <= now) {
      paymentAiRateBuckets.set(uid, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (current.count >= 6) return false;
    current.count += 1;
    return true;
  };

  const requireAdminClaimAuth = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    await requireFirebaseAuth(req, res, async () => {
      const db = ensureAdminSdk(res);
      if (!db) return;
      const authorization = await resolveAdminDirectoryAuthorization(db, req.claims?.email);
      if (!authorization.isAdmin) {
        res.status(403).json({
          error: 'Acceso restringido a administradores activos.',
          code: 'ADMIN_UNAUTHORIZED',
        });
        return;
      }
      next();
    });
  };

  const pinFailureRateLimit = new Map<string, { count: number; resetAt: number }>();
  app.post('/api/security/pin-failed', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(uid)) {
      res.status(400).json({ error: 'Usuario inválido.' });
      return;
    }
    const now = Date.now();
    const rate = pinFailureRateLimit.get(uid);
    if (!rate || now >= rate.resetAt) {
      pinFailureRateLimit.set(uid, { count: 1, resetAt: now + 60_000 });
    } else if (rate.count >= 10) {
      res.status(429).json({ error: 'Demasiados reportes de PIN. Espera un minuto.', code: 'RATE_LIMIT_EXCEEDED' });
      return;
    } else {
      rate.count += 1;
    }
    if (pinFailureRateLimit.size > 5000) {
      for (const [key, value] of pinFailureRateLimit) if (now >= value.resetAt) pinFailureRateLimit.delete(key);
    }
    try {
      const outcome = await executeRecordPinFailureTransaction(db, {
        uid,
        email: req.claims?.emailVerified ? req.claims.email || '' : '',
        nowMs: now,
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo registrar el intento de PIN.' });
    }
  });

  // Health/status diagnostic (no secrets or private paths exposed)
  app.get('/api/security/admin-sdk-status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const adminState = getFirebaseAdmin();
    const ready = isFirebaseAdminReady(adminState);
    res.json({
      configured: adminState.configured,
      ready,
      credentialSource: adminState.credentialSource,
      projectMatched: adminState.projectMatched,
      databaseConfigured: adminState.databaseConfigured,
      iamVerified: adminState.iamVerified,
      errorCode: adminState.errorCode,
      mode: ready ? 'firebase_admin_sdk' : 'unavailable_fail_closed',
      ...(ready
        ? {}
        : {
            reason:
              adminState.publicError ||
              'Firebase Admin SDK no cumple todas las condiciones requeridas (proyecto, base de datos, Firestore y Auth).',
          }),
    });
  });

  // Buyer-managed family recipients: declared contacts only; no biometric templates.
  app.post('/api/buyer/family-recipients', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '');
    const body = (req.body || {}) as Record<string, unknown>;
    const operation = body.operation === 'revoke' ? 'revoke' : 'save';
    const id = String(body.id || '').trim();
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const relationship = String(body.relationship || '').trim().slice(0, 40);
    const phone = String(body.phone || '').trim().replace(/[^0-9+]/g, '');
    if (operation === 'save' && (name.length < 3 || name.length > 100 || relationship.length < 2 || phone.length < 8 || phone.length > 16 || body.consentAccepted !== true)) {
      res.status(400).json({ error: 'Completa nombre, parentesco, teléfono y confirma que la persona autorizó ser registrada.' });
      return;
    }
    if (operation === 'revoke' && !/^[a-zA-Z0-9_-]{8,80}$/.test(id)) {
      res.status(400).json({ error: 'Familiar inválido.' });
      return;
    }
    try {
      const buyerRef = db.collection('compradores_alexpress').doc(uid);
      let result: { recipients: Record<string, unknown>[]; changedId: string; invalidatedAuthorizationCount?: number };
      if (operation === 'revoke') {
        const pendingCodes = await db.collection('subpedidos_alexpress')
          .where('comprador_uid', '==', uid)
          .where('delivery_authorization.recipient_id', '==', id)
          .get();
        result = await executeRevokeBuyerFamilyRecipientTransaction(db, {
          buyerUid: uid,
          recipientId: id,
          pendingAuthorizationRefs: pendingCodes.docs.map((doc) => doc.ref),
        }).then((outcome) => ({
          recipients: outcome.recipients,
          changedId: id,
          invalidatedAuthorizationCount: outcome.invalidatedAuthorizationCount,
        }));
      } else {
        result = await db.runTransaction(async (tx) => {
          const snap = await tx.get(buyerRef);
          if (!snap.exists) throw Object.assign(new Error('No se encontró el perfil del comprador.'), { status: 404 });
          const raw = snap.data() || {};
          const existing = Array.isArray(raw.family_recipients) ? raw.family_recipients as Record<string, unknown>[] : [];
          const activeRecipients = existing.filter((item) => item.active !== false);
          if (activeRecipients.length >= 20) {
            throw Object.assign(new Error('Alcanzaste el máximo de 20 familiares activos. Revoca uno antes de agregar otro.'), { status: 409 });
          }
          const now = new Date().toISOString();
          const changedId = crypto.randomUUID();
          const next = [...activeRecipients, {
            id: changedId, nombre: name, parentesco: relationship, telefono: phone,
            active: true, authorization_status: 'declared_unverified',
            consentimiento_declarado: true, consentimiento_fecha: now,
            created_at: now, updated_at: now,
          }];
          tx.update(buyerRef, { family_recipients: next, updated_at: FieldValue.serverTimestamp() });
          writeServerAudit(tx, db, {
            actorUid: uid, actorName: 'Comprador',
            actorRole: 'comprador', action: 'BUYER_FAMILY_RECIPIENT_ADDED',
            targetType: 'comprador_familiar', targetId: changedId,
            details: 'El comprador registró un receptor familiar; identidad y consentimiento aún no verificados.',
          });
          return { recipients: next, changedId };
        });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, recipients: result.recipients, id: result.changedId });
    } catch (error) {
      const e = error as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar la lista familiar.' });
    }
  });

  // One-time delivery authorization: buyer creates a short-lived code for a specific suborder.
  app.post('/api/buyer/delivery-authorizations', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '');
    const subOrderId = String((req.body || {}).subOrderId || '').trim();
    const recipientId = String((req.body || {}).recipientId || 'buyer').trim();
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(subOrderId)) {
      res.status(400).json({ error: 'Pedido inválido.' }); return;
    }
    try {
      const subRef = db.collection('subpedidos_alexpress').doc(subOrderId);
      const buyerRef = db.collection('compradores_alexpress').doc(uid);
      const hmacSecret = String(process.env.DELIVERY_AUTH_HMAC_SECRET || process.env.IDENTITY_HMAC_SECRET || '').trim();
      if (hmacSecret.length < 32) { res.status(503).json({ error: 'La autorización segura de entrega no está configurada.' }); return; }
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      const codeHash = crypto.createHmac('sha256', hmacSecret).update(`${subOrderId}:${uid}:${code}`).digest('hex');
      const now = Date.now();
      const expiresAt = now + 15 * 60 * 1000;
      const recipientName = await db.runTransaction(async (tx) => {
        const [subSnap, buyerSnap] = await Promise.all([tx.get(subRef), tx.get(buyerRef)]);
        if (!subSnap.exists || !buyerSnap.exists) throw httpError('Pedido o perfil no encontrado.', 404);
        const sub = subSnap.data() || {};
        if (String(sub.comprador_uid || '') !== uid) throw httpError('No eres titular de este pedido.', 403);
        if (!['En camino', 'Pedido recibido por la tienda', 'Preparando pedido'].includes(String(sub.estado || sub.status || ''))) {
          throw httpError('El pedido no está en una etapa válida para autorizar la recepción.', 409);
        }
        const buyer = buyerSnap.data() || {};
        let recipient: Record<string, unknown> = { id: 'buyer', nombre: String(buyer.nombre_completo || buyer.nombre || ''), parentesco: 'Titular' };
        if (recipientId !== 'buyer') {
          const list = Array.isArray(buyer.family_recipients) ? buyer.family_recipients as Record<string, unknown>[] : [];
          const found = list.find((item) => item.id === recipientId && item.active !== false && item.consentimiento_declarado === true);
          if (!found) throw httpError('El familiar no está activo o no consta su consentimiento declarado.', 400);
          recipient = found;
        }
        const previousWindow = Number(sub.delivery_authorization_window_started_at_ms || 0);
        const windowStartedAt = previousWindow > 0 && now - previousWindow < 60 * 60 * 1000 ? previousWindow : now;
        const issueCount = previousWindow > 0 && now - previousWindow < 60 * 60 * 1000
          ? Number(sub.delivery_authorization_issue_count || 0) : 0;
        if (issueCount >= 5) throw httpError('Se alcanzó el límite de cinco códigos por hora para este pedido.', 429);
        const lastIssued = Number(sub.delivery_authorization_issued_at_ms || 0);
        if (lastIssued > 0 && now - lastIssued < 30 * 1000) {
          throw httpError('Espera 30 segundos antes de solicitar otro código.', 429);
        }
        tx.set(subRef, {
          delivery_authorization: {
            code_hash: codeHash, expires_at: expiresAt, attempts: 0, used: false,
            recipient_id: recipientId,
            recipient_name: String(recipient.nombre || '').slice(0, 100),
            recipient_relationship: String(recipient.parentesco || 'Titular').slice(0, 40),
            created_at: FieldValue.serverTimestamp(),
          },
          delivery_authorization_issued_at_ms: now,
          delivery_authorization_window_started_at_ms: windowStartedAt,
          delivery_authorization_issue_count: issueCount + 1,
          updated_at: FieldValue.serverTimestamp(),
        }, { merge: true });
        writeServerAudit(tx, db, {
          actorUid: uid, actorName: 'Comprador',
          actorRole: 'comprador', action: 'DELIVERY_AUTHORIZATION_ISSUED',
          targetType: 'subpedido', targetId: subOrderId,
          details: 'Código de un solo uso emitido para autorizar la recepción de este pedido. No se registra el código en auditoría.',
        });
        return String(recipient.nombre || 'Titular');
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, code, expiresInSeconds: 900, recipientName });
    } catch (error) {
      const e = error as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo generar la autorización de entrega.' });
    }
  });

  // Merchant consumes the one-time code; no proof approval or funds release happens here.
  app.post('/api/merchant/delivery-authorizations/verify', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '');
    const subOrderId = String((req.body || {}).subOrderId || '').trim();
    const code = String((req.body || {}).code || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(subOrderId) || !/^\d{6}$/.test(code)) {
      res.status(400).json({ error: 'Pedido o código inválido.' }); return;
    }
    try {
      const subRef = db.collection('subpedidos_alexpress').doc(subOrderId);
      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(subRef);
        if (!snap.exists) throw httpError('Pedido no encontrado.', 404);
        const sub = snap.data() || {};
        if (String(sub.vendedor_uid || '') !== uid) throw httpError('No eres el vendedor de este pedido.', 403);
        const auth = (sub.delivery_authorization || {}) as Record<string, unknown>;
        if (auth.used === true || Number(auth.expires_at || 0) < Date.now()) throw httpError('El código venció o ya fue utilizado.', 409);
        const attempts = Number(auth.attempts || 0);
        if (attempts >= 5) throw httpError('Se agotaron los intentos. Solicita un código nuevo al comprador.', 429);
        const hmacSecret = String(process.env.DELIVERY_AUTH_HMAC_SECRET || process.env.IDENTITY_HMAC_SECRET || '').trim();
        if (hmacSecret.length < 32) throw httpError('La autorización segura de entrega no está configurada.', 503);
        const expected = String(auth.code_hash || '');
        const actual = crypto.createHmac('sha256', hmacSecret).update(`${subOrderId}:${String(sub.comprador_uid || '')}:${code}`).digest('hex');
        const match = expected.length === actual.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
        if (!match) {
          tx.update(subRef, { 'delivery_authorization.attempts': attempts + 1, updated_at: FieldValue.serverTimestamp() });
          writeServerAudit(tx, db, {
            actorUid: uid, actorName: String(sub.nombre_tienda || 'Vendedor'), actorRole: 'vendedor',
            action: 'DELIVERY_AUTHORIZATION_FAILED', targetType: 'subpedido', targetId: subOrderId,
            details: 'Intento fallido de verificación del código de autorización de entrega.',
          });
          return { ok: false as const };
        }
        tx.update(subRef, {
          'delivery_authorization.used': true,
          'delivery_authorization.verified_at': FieldValue.serverTimestamp(),
          'delivery_authorization.verified_by': uid,
          'delivery_authorization.code_hash': FieldValue.delete(),
          delivery_recipient_name: String(auth.recipient_name || '').slice(0, 100),
          delivery_recipient_relationship: String(auth.recipient_relationship || 'Titular').slice(0, 40),
          delivery_recipient_id: String(auth.recipient_id || ''),
          delivery_recipient_verified: true,
          updated_at: FieldValue.serverTimestamp(),
        });
        writeServerAudit(tx, db, {
          actorUid: uid, actorName: String(sub.nombre_tienda || 'Vendedor'), actorRole: 'vendedor',
          action: 'DELIVERY_AUTHORIZATION_VERIFIED', targetType: 'subpedido', targetId: subOrderId,
          details: 'Código de autorización verificado y consumido una sola vez. La evidencia de entrega y la revisión administrativa siguen siendo obligatorias.',
          evidencePresent: true,
        });
        return { ok: true as const, recipientName: String(auth.recipient_name || 'Titular'), relationship: String(auth.recipient_relationship || 'Titular') };
      });
      res.setHeader('Cache-Control', 'no-store');
      if (!result.ok) { res.status(401).json({ error: 'Código incorrecto.' }); return; }
      res.json(result);
    } catch (error) {
      const e = error as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo verificar el código.' });
    }
  });


  // AI delivery-evidence precheck: quality hints only; human review remains mandatory.
  const deliveryAiRateBuckets = new Map<string, { count: number; resetAt: number }>();
  app.post('/api/merchant/delivery-proofs/assess', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '');
    const body = (req.body || {}) as {
      subOrderId?: string;
      evidenceImageDataUrl?: string;
      evidenceType?: string;
      aiConsentAccepted?: boolean;
    };
    const subOrderId = String(body.subOrderId || '').trim();
    const imageDataUrl = String(body.evidenceImageDataUrl || '');
    const evidenceType = body.evidenceType === 'video_frame' ? 'video_frame' : body.evidenceType === 'image' ? 'image' : null;
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(subOrderId) || !evidenceType || imageDataUrl.length < 100 || imageDataUrl.length > 500_000) {
      res.status(400).json({ error: 'Pedido o muestra de evidencia inválida.' }); return;
    }
    if (body.aiConsentAccepted !== true) {
      res.status(403).json({ error: 'Se requiere consentimiento explícito para analizar la evidencia de forma automatizada.' }); return;
    }
    const now = Date.now();
    const rate = deliveryAiRateBuckets.get(uid);
    if (!rate || rate.resetAt <= now) deliveryAiRateBuckets.set(uid, { count: 1, resetAt: now + 60_000 });
    else if (rate.count >= 4) {
      res.status(429).json({ error: 'Has alcanzado el límite de análisis de evidencias. Inténtalo más tarde.' }); return;
    } else rate.count += 1;
    if (deliveryAiRateBuckets.size > 5000) {
      for (const [key, value] of deliveryAiRateBuckets) if (value.resetAt <= now) deliveryAiRateBuckets.delete(key);
    }

    try {
      const subRef = db.collection('subpedidos_alexpress').doc(subOrderId);
      const subSnap = await subRef.get();
      if (!subSnap.exists) { res.status(404).json({ error: 'Subpedido no encontrado.' }); return; }
      const sub = subSnap.data() || {};
      if (String(sub.vendedor_uid || '') !== uid) { res.status(403).json({ error: 'No eres el vendedor de este subpedido.' }); return; }
      if (String(sub.estado || '') !== 'En camino' || sub.delivery_recipient_verified !== true) {
        res.status(409).json({ error: 'Primero debe verificarse la autorización del receptor y el pedido debe estar en camino.' }); return;
      }

      const evidenceHash = crypto.createHash('sha256').update(imageDataUrl).digest('hex');
      let assessment: Record<string, unknown> = {
        status: 'inconclusive', confidence: 0, flags: ['ai_unavailable'],
        summary: 'No fue posible analizar la muestra; Administración debe revisar manualmente la evidencia completa.',
        details: ['El preanálisis no estuvo disponible o no pudo completarse.'],
        requiresHumanReview: true, finalDecisionAllowed: false, moneyReleaseAllowed: false,
      };
      if (assessDeliveryProof) {
        try {
          assessment = await assessDeliveryProof({ evidenceImageDataUrl: imageDataUrl, evidenceType });
        } catch {
          // Fail closed: the proof remains subject to human review.
        }
      }
      const safeStatus = ['clear', 'pending_human_review', 'inconclusive'].includes(String(assessment.status))
        ? String(assessment.status) : 'inconclusive';
      const precheck = {
        status: safeStatus,
        confidence: Math.max(0, Math.min(1, Number(assessment.confidence) || 0)),
        flags: Array.isArray(assessment.flags) ? assessment.flags.filter((v): v is string => typeof v === 'string').slice(0, 12) : ['ai_unavailable'],
        summary: String(assessment.summary || 'La evidencia requiere revisión humana.').replace(/[\u0000-\u001f]/g, ' ').slice(0, 400),
        details: Array.isArray(assessment.details) ? assessment.details.filter((v): v is string => typeof v === 'string').slice(0, 8).map((v) => v.slice(0, 240)) : [],
        evidence_sha256: evidenceHash,
        evidence_type: evidenceType,
        evaluated_at: FieldValue.serverTimestamp(),
        requires_human_review: true,
        final_decision_allowed: false,
        money_release_allowed: false,
      };
      await subRef.set({ delivery_ai_precheck: precheck, updated_at: FieldValue.serverTimestamp() }, { merge: true });
      await db.runTransaction(async (tx) => {
        writeServerAudit(tx, db, {
          actorUid: uid, actorName: 'Vendedor', actorRole: 'vendedor',
          action: 'DELIVERY_EVIDENCE_AI_PRECHECK_COMPLETED',
          targetType: 'subpedido', targetId: subOrderId,
          details: 'Preanálisis IA=' + safeStatus + '; requiere revisión humana; tipo=' + evidenceType + '. No constituye validación de entrega.',
          evidencePresent: true,
        });
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        status: precheck.status,
        confidence: precheck.confidence,
        flags: precheck.flags,
        summary: precheck.summary,
        details: precheck.details,
        evidenceHash,
        evidenceType,
        requiresHumanReview: true,
        finalDecisionAllowed: false,
        moneyReleaseAllowed: false,
      });
    } catch (error) {
      const e = error as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo analizar la evidencia.' });
    }
  });

  // 1) Authoritative server-side order creation
  app.post('/api/orders/create', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = req.uid!;

    const body = (req.body || {}) as {
      idempotencyKey?: string;
      deliveryAddress?: string;
      deliveryLocation?: { lat?: number; lng?: number };
      paymentMethod?: string;
      paymentBankOrigin?: string;
      paymentReference?: string;
      paymentDateTime?: string;
      proofUrl?: string;
      proofImageDataUrl?: string;
      paymentAiConsentAccepted?: boolean;
      groups?: CheckoutGroupInput[];
    };

    const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey);
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Se requiere una clave de idempotencia válida.' });
      return;
    }
    const cleanAddress = String(body.deliveryAddress || '').trim().slice(0, 300);
    const lat = Number(body.deliveryLocation?.lat);
    const lng = Number(body.deliveryLocation?.lng);
    if (cleanAddress.length < 5 || !isInsideVenezuela(lat, lng)) {
      res.status(400).json({ error: 'Dirección o ubicación GPS fuera de Venezuela.' });
      return;
    }
    const paymentMethod = String(body.paymentMethod || '').trim();
    if (paymentMethod !== 'pago_movil' && paymentMethod !== 'transferencia') {
      res.status(400).json({ error: 'Método de pago inválido.' });
      return;
    }
    const cleanRef = String(body.paymentReference || '').trim().slice(0, 60);
    const cleanProofUrl = String(body.proofUrl || '').trim().slice(0, 500000);
    if (cleanRef.length < 4 || !isSafeProofUrl(cleanProofUrl)) {
      res.status(400).json({
        error:
          'Debes adjuntar referencia y un comprobante válido (alojado en Firebase Storage/Cloudinary por HTTPS, imagen raster válida o PDF).',
      });
      return;
    }
    if (!Array.isArray(body.groups) || body.groups.length === 0 || body.groups.length > 20) {
      res.status(400).json({ error: 'El carrito no contiene tiendas válidas.' });
      return;
    }

    const rateInfo = await fetchExchangeRate(false);
    if (!Number.isFinite(rateInfo.rate) || rateInfo.rate <= 0) {
      res.status(503).json({
        error: 'Tasa de cambio no disponible temporalmente. Intenta nuevamente en unos momentos.',
        code: 'EXCHANGE_RATE_UNAVAILABLE',
      });
      return;
    }
    const rate = rateInfo.rate;
    const rateSource = rateInfo.source || 'bcv_auto';

    let paymentAiAssessment: Record<string, unknown> = {
      status: 'inconclusive', confidence: 0, flags: ['ai_not_available'],
      summary: 'No fue posible analizar el comprobante; Administración debe revisarlo.',
      requiresHumanReview: true, finalDecisionAllowed: false, moneyReleaseAllowed: false,
    };
    try {
      const result = await executeCreateOrderTransaction(db, {
        uid,
        idempotencyKey,
        cleanAddress,
        lat,
        lng,
        paymentMethod,
        paymentBankOrigin: String(body.paymentBankOrigin || '').trim().slice(0, 80),
        cleanRef,
        paymentDateTime: String(body.paymentDateTime || '').trim().slice(0, 60),
        cleanProofUrl,
        paymentAiAssessment,
        rate,
        rateSource,
        groups: body.groups,
      });
      if (!result.idempotentReplay && body.paymentAiConsentAccepted === true && assessPaymentProof && typeof body.proofImageDataUrl === 'string' && allowPaymentAiAssessment(uid)) {
        try {
          const completedAssessment = await assessPaymentProof({
            proofImageDataUrl: body.proofImageDataUrl,
            paymentMethod: paymentMethod as 'pago_movil' | 'transferencia',
            declaredBank: String(body.paymentBankOrigin || '').slice(0, 80),
            declaredReference: cleanRef,
            declaredAmount: Number(result.grandTotalVes),
            declaredDateTime: String(body.paymentDateTime || '').slice(0, 60),
          });
          await db.collection('compras_generales').doc(result.masterPurchaseId).set({
            ai_precheck_estado: String(completedAssessment.status || 'inconclusive'),
            ai_precheck_confianza: Number(completedAssessment.confidence || 0),
            ai_precheck_flags: Array.isArray(completedAssessment.flags) ? completedAssessment.flags : ['ai_not_available'],
            ai_review_summary: String(completedAssessment.summary || 'Revisión humana requerida.').slice(0, 500),
            ai_precheck_details: Array.isArray(completedAssessment.details) ? completedAssessment.details : [],
            ai_extracted_reference: typeof completedAssessment.extractedReference === 'string' ? completedAssessment.extractedReference.slice(0, 80) : '',
            ai_extracted_bank: typeof completedAssessment.extractedBank === 'string' ? completedAssessment.extractedBank.slice(0, 100) : '',
            ai_extracted_amount: typeof completedAssessment.extractedAmount === 'number' ? completedAssessment.extractedAmount : null,
            ai_reference_matches: typeof completedAssessment.referenceMatches === 'boolean' ? completedAssessment.referenceMatches : null,
            ai_bank_matches: typeof completedAssessment.bankMatches === 'boolean' ? completedAssessment.bankMatches : null,
            ai_amount_matches: typeof completedAssessment.amountMatches === 'boolean' ? completedAssessment.amountMatches : null,
            ai_metadata_present: completedAssessment.metadataPresent === true,
            ai_metadata_software: Array.isArray(completedAssessment.metadataSoftware) ? completedAssessment.metadataSoftware : [],
            ai_precheck_evaluated_at: FieldValue.serverTimestamp(),
          }, { merge: true });
        } catch {
          // Keep the fail-closed inconclusive assessment written by the order transaction.
        }
      }
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const e = err as HttpStatusError;
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      res.status(status).json({ error: e.message || 'No se pudo procesar la compra.' });
    }
  });

  // Buyer resubmission: payment reference and proof are reserved atomically on the server.
  app.post('/api/orders/payment/resubmit', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const body = (req.body || {}) as {
      masterPurchaseId?: string;
      paymentMethod?: string;
      paymentBankOrigin?: string;
      paymentReference?: string;
      paymentDateTime?: string;
      proofUrl?: string;
      proofImageDataUrl?: string;
      paymentAiConsentAccepted?: boolean;
    };
    const masterPurchaseId = String(body.masterPurchaseId || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(masterPurchaseId)) {
      res.status(400).json({ error: 'Identificador de compra inválido.' });
      return;
    }
    if (body.paymentMethod !== 'pago_movil' && body.paymentMethod !== 'transferencia') {
      res.status(400).json({ error: 'Método de pago inválido.' });
      return;
    }
    const existingPurchaseSnap = await db.collection('compras_generales').doc(masterPurchaseId).get();
    if (!existingPurchaseSnap.exists || String(existingPurchaseSnap.data()?.comprador_uid || '') !== req.uid) {
      res.status(404).json({ error: 'Compra no encontrada.' });
      return;
    }
    const existingPurchaseData = existingPurchaseSnap.data() || {};
    if (!['rejected', 'pending_proof'].includes(String(existingPurchaseData.estado_pago || ''))) {
      res.status(409).json({ error: 'La compra no admite reenvío de comprobante en su estado actual.' });
      return;
    }
    let paymentAiAssessment: Record<string, unknown> = {
      status: 'inconclusive', confidence: 0, flags: ['ai_not_available'],
      summary: 'No fue posible analizar el comprobante; Administración debe revisarlo.',
      requiresHumanReview: true, finalDecisionAllowed: false, moneyReleaseAllowed: false,
    };
    if (body.paymentAiConsentAccepted === true && assessPaymentProof && typeof body.proofImageDataUrl === 'string' && allowPaymentAiAssessment(req.uid!)) {
      try {
        paymentAiAssessment = await assessPaymentProof({
          proofImageDataUrl: body.proofImageDataUrl,
          paymentMethod: body.paymentMethod,
          declaredBank: String(body.paymentBankOrigin || '').slice(0, 80),
          declaredReference: String(body.paymentReference || '').slice(0, 60),
          declaredAmount: Number(existingPurchaseData.total_general_ves || 0),
          declaredDateTime: String(body.paymentDateTime || '').slice(0, 60),
        });
      } catch {
        // Fail closed: payment still goes to mandatory human review.
      }
    }
    try {
      const result = await executeResubmitMasterPaymentTransaction(db, {
        masterPurchaseId,
        uid: req.uid!,
        paymentMethod: body.paymentMethod,
        paymentBankOrigin: String(body.paymentBankOrigin || ''),
        paymentReference: String(body.paymentReference || ''),
        paymentDateTime: String(body.paymentDateTime || ''),
        proofUrl: String(body.proofUrl || ''),
        paymentAiAssessment,
      });
      res.json(result);
    } catch (err) {
      const e = err as HttpStatusError;
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      if (status === 409 && /ya está asociada|ya fue utilizado|no se puede reutilizar/i.test(String(e.message || ''))) {
        await db.collection('compras_generales').doc(masterPurchaseId).set({
          payment_reference_conflict: true,
          ai_precheck_estado: 'pending_human_review',
          ai_precheck_flags: FieldValue.arrayUnion('duplicate_payment_reference_or_proof'),
          ai_review_summary: 'Se detectó una referencia bancaria o un archivo de comprobante ya reservado por otra compra. No se reutilizó ni sobrescribió el registro original; requiere revisión humana.',
          ai_precheck_evaluated_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        }, { merge: true }).catch(() => undefined);
      }
      res.status(status).json({ error: e.message || 'No se pudo reenviar el comprobante.' });
    }
  });

  // 2) Authoritative Fiado checkout
  app.post('/api/orders/fiado/create', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = req.uid!;

    const body = (req.body || {}) as {
      idempotencyKey?: string;
      deliveryAddress?: string;
      deliveryLocation?: { lat?: number; lng?: number };
      notes?: string;
      groups?: CheckoutGroupInput[];
    };

    const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey);
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Se requiere una clave de idempotencia válida.' });
      return;
    }
    const cleanAddress = String(body.deliveryAddress || '').trim().slice(0, 300);
    const lat = Number(body.deliveryLocation?.lat);
    const lng = Number(body.deliveryLocation?.lng);
    if (cleanAddress.length < 5 || !isInsideVenezuela(lat, lng)) {
      res.status(400).json({ error: 'Dirección o ubicación GPS fuera de Venezuela.' });
      return;
    }
    if (!Array.isArray(body.groups) || body.groups.length === 0 || body.groups.length > 20) {
      res.status(400).json({ error: 'Carrito de fiado inválido.' });
      return;
    }

    const rateInfo = await fetchExchangeRate(false);
    if (!Number.isFinite(rateInfo.rate) || rateInfo.rate <= 0) {
      res.status(503).json({
        error: 'Tasa de cambio no disponible temporalmente. Intenta nuevamente en unos momentos.',
        code: 'EXCHANGE_RATE_UNAVAILABLE',
      });
      return;
    }
    const rate = rateInfo.rate;

    try {
      const result = await executeCreateFiadoTransaction(db, {
        uid,
        idempotencyKey,
        cleanAddress,
        lat,
        lng,
        notes: String(body.notes || '').trim().slice(0, 400),
        rate,
        groups: body.groups,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo procesar el fiado.' });
    }
  });

  // 3) Admin-only order payment approval/rejection with mandatory bank confirmation checkbox
  app.post('/api/admin/orders/review-payment', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const { masterPurchaseId, decision, reason, confirmBankVerified } = (req.body || {}) as {
      masterPurchaseId?: string;
      decision?: 'approve' | 'reject';
      reason?: string;
      confirmBankVerified?: boolean;
    };
    const pid = String(masterPurchaseId || '').trim();
    const cleanReason = String(reason || '').trim().slice(0, 300);
    if (!pid || (decision !== 'approve' && decision !== 'reject')) {
      res.status(400).json({ error: 'masterPurchaseId y decision (approve|reject) son obligatorios.' });
      return;
    }
    if (decision === 'reject' && cleanReason.length < 4) {
      res.status(400).json({ error: 'Indica un motivo válido para rechazar el pago.' });
      return;
    }

    try {
      const outcome = await executeAdminReviewPaymentTransaction(db, {
        masterPurchaseId: pid,
        decision,
        reason: cleanReason,
        confirmBankVerified: confirmBankVerified === true,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json({
        ...outcome,
        masterPurchaseId: pid,
        decision,
        bankIntegrationNote:
          'No existe integración bancaria automática: la aprobación refleja únicamente la conciliación manual de Administración.',
      });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'Error revisando pago.' });
    }
  });

  // Admin-only antifraud alert resolution. Actor identity is always derived from verified token claims.
  app.post('/api/admin/antifraud-alerts/:alertId/resolve', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const alertId = String(req.params.alertId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(alertId)) {
      res.status(400).json({ error: 'Identificador de alerta inválido.' });
      return;
    }
    try {
      const outcome = await db.runTransaction(async (tx) => {
        const alertRef = db.collection('alertas_antifraude').doc(alertId);
        const alertSnap = await tx.get(alertRef);
        if (!alertSnap.exists) throw httpError('La alerta antifraude no existe.', 404);
        if (alertSnap.get('resuelta') === true) return { ok: true as const, idempotentReplay: true as const };
        const actorName = String(req.claims?.email || 'Admin').trim().slice(0, 100) || 'Admin';
        tx.update(alertRef, {
          resuelta: true,
          resuelta_por_uid: req.uid!,
          resuelta_por_nombre: actorName,
          resuelta_at: FieldValue.serverTimestamp(),
        });
        writeServerAudit(tx, db, {
          actorUid: req.uid!,
          actorName,
          actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
          action: 'ALERTA_ANTIFRAUDE_RESUELTA',
          targetType: 'alertas_antifraude',
          targetId: alertId,
          details: 'Alerta antifraude marcada como resuelta desde el panel administrativo.',
        });
        return { ok: true as const, idempotentReplay: false as const };
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo resolver la alerta antifraude.' });
    }
  });

    // 4) Admin-only delivery proof approval releasing 80% seller liquidation atomically
  app.post('/api/admin/delivery-proofs/:proofId/approve', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const proofId = String(req.params.proofId || '').trim();
    if (!proofId) {
      res.status(400).json({ error: 'proofId inválido.' });
      return;
    }

    try {
      const outcome = await executeApproveDeliveryProofTransaction(db, {
        proofId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json({ ...outcome, proofId });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'Error aprobando evidencia.' });
    }
  });

  // 5) Safe order cancellation / seller rejection & atomic stock restoration
  app.post('/api/orders/:subOrderId/cancel', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const subOrderId = String(req.params.subOrderId || '').trim();
    const reason = String(req.body?.reason || '').trim().slice(0, 300) || 'Cancelación solicitada';
    const adminAuthorization = await resolveAdminDirectoryAuthorization(db, req.claims?.email);
    const isAdmin = adminAuthorization.isAdmin;

    try {
      const outcome = await executeCancelSubOrderTransaction(db, {
        subOrderId,
        reason,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Usuario',
        isAdmin,
      });
      res.json({ ...outcome, subOrderId });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo cancelar el pedido.' });
    }
  });

  // 5b) Admin-only post-preparation cancellation resolution (replaces direct client Firestore writes)
  app.post('/api/admin/orders/:subOrderId/resolve-cancellation', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const subOrderId = String(req.params.subOrderId || '').trim();
    const approve = req.body?.approve === true;
    const note = String(req.body?.note || '').trim().slice(0, 300);
    if (!subOrderId) {
      res.status(400).json({ error: 'subOrderId inválido.' });
      return;
    }

    try {
      const outcome = await executeResolveCancellationTransaction(db, {
        subOrderId,
        approve,
        note,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json({ ...outcome, subOrderId, approve });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo resolver la solicitud de cancelación.' });
    }
  });

  // 6) Merchant inventory update endpoint (cannot tamper with ventas_totales or reactivate blocked/rejected items)
  app.post('/api/merchant/products/:productId/stock', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const productId = String(req.params.productId || '').trim();
    const rawStock = req.body?.stock;
    if (typeof rawStock !== 'number' || !Number.isInteger(rawStock) || rawStock < 0 || rawStock > 1000000) {
      res.status(400).json({ error: 'Cantidad de stock inválida (entero entre 0 y 1,000,000).' });
      return;
    }
    const rawAvail = req.body?.disponible ?? req.body?.available;
    if (rawAvail !== undefined && typeof rawAvail !== 'boolean') {
      res.status(400).json({ error: 'Valor de disponibilidad inválido (debe ser booleano).' });
      return;
    }
    const requestedAvailable = rawAvail as boolean | undefined;
    const adminAuthorization = await resolveAdminDirectoryAuthorization(db, req.claims?.email);
    const isAdmin = adminAuthorization.isAdmin;

    try {
      const outcome = await executeUpdateProductStockTransaction(db, {
        productId,
        nextStock: rawStock,
        requestedAvailable,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Comercio',
        isAdmin,
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar stock.' });
    }
  });

  // 6b) Admin-only product approval/rejection (replaces direct client Firestore writes touching disponible)
  app.post('/api/admin/products/:productId/review', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const productId = String(req.params.productId || '').trim();
    const decision = req.body?.decision;
    const reason = String(req.body?.reason || '').trim();
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'decision debe ser approved o rejected.' });
      return;
    }

    try {
      const outcome = await executeAdminReviewProductTransaction(db, {
        productId,
        decision,
        reason,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo revisar el producto.' });
    }
  });

  // 6c) Admin-only product block/unblock (replaces direct client Firestore writes touching disponible)
  app.post('/api/admin/products/:productId/block', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const productId = String(req.params.productId || '').trim();
    if (typeof req.body?.blocked !== 'boolean') {
      res.status(400).json({ error: 'blocked debe ser booleano.' });
      return;
    }

    try {
      const outcome = await executeAdminBlockProductTransaction(db, {
        productId,
        blocked: req.body.blocked,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar el bloqueo del producto.' });
    }
  });

  // 7) Hardened UI telemetry ingestion ONLY (strict allowlist; server-derived identity; rate-limited)
  app.post('/api/audit/log', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;

    const uid = req.uid!;
    if (!checkAuditRateLimit(uid)) {
      res.status(429).json({
        error: 'Demasiados eventos de auditoría en poco tiempo. Intenta nuevamente en un minuto.',
        code: 'RATE_LIMIT_EXCEEDED',
      });
      return;
    }

    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
    const allowedTargets = Object.prototype.hasOwnProperty.call(ALLOWED_CLIENT_TELEMETRY_ACTIONS, action)
      ? ALLOWED_CLIENT_TELEMETRY_ACTIONS[action]
      : null;

    if (!allowedTargets) {
      res.status(403).json({
        error: 'Evento de auditoría no autorizado desde el cliente.',
        code: 'AUDIT_ACTION_NOT_ALLOWED',
      });
      return;
    }

    const targetType = typeof req.body?.targetType === 'string' ? req.body.targetType.trim() : '';
    if (!allowedTargets.includes(targetType)) {
      res.status(400).json({ error: 'Tipo de objetivo inválido para este evento de telemetría.' });
      return;
    }

    const targetId = typeof req.body?.targetId === 'string' ? req.body.targetId.trim() : '';
    if (!AUDIT_TARGET_ID_RE.test(targetId)) {
      res.status(400).json({ error: 'Identificador de objetivo inválido.' });
      return;
    }

    const rawDetails = typeof req.body?.details === 'string' ? req.body.details : '';
    const details = rawDetails.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 400);

    // Derive actor_rol and actor_nombre STRICTLY from verified server-side state (never trust client actorName/actorRole).
    const claims = req.claims || { uid };
    const adminAuthorization = await resolveAdminDirectoryAuthorization(db, claims.email);
    const isAdmin = adminAuthorization.isAdmin;
    let verifiedRole: 'comprador' | 'vendedor' | 'admin' | 'super_admin' = 'comprador';
    let verifiedName = '';

    try {
      if (isAdmin) {
        verifiedRole = adminAuthorization.isSuperAdmin ? 'super_admin' : 'admin';
      } else {
        const merchantSnap = await db.collection('comercios_alexpress').doc(uid).get();
        if (merchantSnap.exists) {
          verifiedRole = 'vendedor';
          const md = merchantSnap.data() || {};
          verifiedName = String(md.nombre_tienda || md.nombre_vendedor || '').trim().slice(0, 120);
        } else {
          const buyerSnap = await db.collection('compradores_alexpress').doc(uid).get();
          if (buyerSnap.exists) {
            const bd = buyerSnap.data() || {};
            verifiedName = String(bd.nombre_completo || bd.nombre || '').trim().slice(0, 120);
          }
        }
      }
    } catch {
      // Keep fail-safe defaults from verified claims below
    }

    if (!verifiedName) {
      verifiedName = String(claims.email || 'Usuario verificado').trim().slice(0, 120);
    }

    try {
      const ref = db.collection('audit_logs').doc();
      await ref.set({
        actor_uid: uid,
        actor_nombre: verifiedName,
        actor_rol: verifiedRole,
        accion: action,
        tipo_objetivo: targetType,
        objetivo_id: targetId,
        detalles: details,
        origen: 'cliente_telemetria',
        created_at: FieldValue.serverTimestamp(),
      });
      res.status(201).json({ ok: true, id: ref.id });
    } catch {
      res.status(500).json({ error: 'No se pudo registrar el evento de telemetría.' });
    }
  });

  // 8) Atomic POS despensa sale creation — 100% server-authoritative ID, pricing, BCV rate, flags, and stock deduction
  app.post('/api/despensa/sales', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const body = (req.body || {}) as {
      customerName?: unknown;
      customerPhone?: unknown;
      paymentType?: unknown;
      verifyPaymentNow?: unknown;
      confirmFiadoNow?: unknown;
      paymentMethodNote?: unknown;
      notes?: unknown;
      idempotencyKey?: unknown;
      items?: unknown;
      // Legacy untrusted fields (saleId, saleDoc, total_usd, total_ves, tasa_bcv, pago_verificado, etc.) are intentionally IGNORED.
    };
    try {
      const rateInfo = await fetchExchangeRate(false);
      const serverRate = Number(rateInfo?.rate);
      if (!Number.isFinite(serverRate) || serverRate <= 0) {
        res.status(503).json({ error: 'No se pudo obtener la tasa BCV oficial del servidor.' });
        return;
      }
      const outcome = await executeCreateDespensaSaleTransaction(db, {
        merchantUid: req.uid!,
        actorEmail: req.claims?.email || 'Comercio',
        exchangeRateUsd: serverRate,
        customerName: typeof body.customerName === 'string' ? body.customerName : '',
        customerPhone: typeof body.customerPhone === 'string' ? body.customerPhone : '',
        paymentType: body.paymentType === 'fiado' ? 'fiado' : body.paymentType === 'pago_tienda' ? 'pago_tienda' : ('' as 'pago_tienda'),
        verifyPaymentNow: body.verifyPaymentNow === true,
        sellerConfirmedInStorePayment: (body as Record<string, unknown>).sellerConfirmedInStorePayment === true,
        confirmFiadoNow: body.confirmFiadoNow !== false,
        paymentMethodNote: typeof body.paymentMethodNote === 'string' ? body.paymentMethodNote : '',
        notes: typeof body.notes === 'string' ? body.notes : '',
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
        items: Array.isArray(body.items) ? (body.items as Array<DespensaSaleInputItem>) : [],
      });
      res.status(outcome.idempotentReplay ? 200 : 201).json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo registrar la venta de despensa.' });
    }
  });

  // 9) Atomic Fiado confirmation with backend-only stock deduction (buyer or seller)
  app.post('/api/despensa/sales/:saleId/confirm-and-deduct', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const saleId = String(req.params.saleId || '').trim();
    const actorKind = req.body?.actorKind === 'vendedor' ? 'vendedor' : 'comprador';
    try {
      const outcome = await executeConfirmDespensaStockTransaction(db, {
        saleId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || actorKind,
        actorKind,
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo confirmar el fiado.' });
    }
  });

  // 10) Atomic despensa payment declaration (seller POS) with backend-only stock deduction
  app.post('/api/despensa/sales/:saleId/verify-payment', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const saleId = String(req.params.saleId || '').trim();
    try {
      const outcome = await executeVerifyDespensaPaymentTransaction(db, {
        saleId,
        merchantUid: req.uid!,
        actorEmail: req.claims?.email || 'Comercio',
        paymentMethodNote: typeof req.body?.paymentMethodNote === 'string' ? req.body.paymentMethodNote : '',
        notes: typeof req.body?.notes === 'string' ? req.body.notes : '',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo verificar el pago de despensa.' });
    }
  });

  // 11) Atomic unverified despensa sale deletion with backend-only stock/sales restoration
  app.delete('/api/despensa/sales/:saleId', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const saleId = String(req.params.saleId || '').trim();
    try {
      const outcome = await executeDeleteUnverifiedDespensaSaleTransaction(db, {
        saleId,
        merchantUid: req.uid!,
        actorEmail: req.claims?.email || 'Comercio',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo eliminar el registro de despensa.' });
    }
  });

  // 12) Admin-only store payout creation (recomputes ALL totals server-side; prevents double payout)
  app.post('/api/admin/payouts/start', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const body = (req.body || {}) as { merchantId?: unknown; subOrderIds?: unknown };
    const merchantId = typeof body.merchantId === 'string' ? body.merchantId.trim() : '';
    const subOrderIds = Array.isArray(body.subOrderIds)
      ? body.subOrderIds.filter((x): x is string => typeof x === 'string')
      : [];
    try {
      const rateInfo = await fetchExchangeRate(false);
      const serverRate = Number(rateInfo?.rate);
      if (!Number.isFinite(serverRate) || serverRate <= 0) {
        res.status(503).json({ error: 'No se pudo obtener la tasa BCV oficial del servidor.' });
        return;
      }
      const outcome = await executeAdminStartStorePayoutTransaction(db, {
        merchantId,
        subOrderIds,
        exchangeRateUsd: serverRate,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.status(201).json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo iniciar la liquidación.' });
    }
  });

  // 13) Admin-only store payout confirmation (strict currency, linkage & server math validation)
  app.post('/api/admin/payouts/:payoutId/confirm', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const payoutId = String(req.params.payoutId || '').trim();
    const body = (req.body || {}) as {
      currency?: unknown;
      referenceNumber?: unknown;
      transferDate?: unknown;
      receiptUrl?: unknown;
    };
    const currency = parseStrictCurrency(body.currency);
    if (!currency) {
      res.status(400).json({ error: 'Moneda de pago inválida. Solo se permite USD o VES.' });
      return;
    }
    try {
      const rateInfo = await fetchExchangeRate(false);
      const serverRate = Number(rateInfo?.rate || 0);
      const outcome = await executeAdminConfirmStorePayoutTransaction(db, {
        payoutId,
        currency,
        exchangeRateUsd: serverRate,
        referenceNumber: typeof body.referenceNumber === 'string' ? body.referenceNumber : '',
        transferDate: typeof body.transferDate === 'string' ? body.transferDate : '',
        receiptUrl: typeof body.receiptUrl === 'string' ? body.receiptUrl : '',
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo confirmar la liquidación.' });
    }
  });

  // 14) Admin-only buyer refund processing (strict currency, purchase linkage, max amount & double-refund guard)
  app.post('/api/admin/refunds/:refundId/process', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const refundId = String(req.params.refundId || '').trim();
    const body = (req.body || {}) as {
      currency?: unknown;
      referenceNumber?: unknown;
      refundDate?: unknown;
      receiptUrl?: unknown;
    };
    const currency = parseStrictCurrency(body.currency);
    if (!currency) {
      res.status(400).json({ error: 'Moneda de reembolso inválida. Solo se permite USD o VES.' });
      return;
    }
    try {
      const rateInfo = await fetchExchangeRate(false);
      const serverRate = Number(rateInfo?.rate || 0);
      const outcome = await executeAdminProcessRefundTransaction(db, {
        refundId,
        currency,
        exchangeRateUsd: serverRate,
        referenceNumber: typeof body.referenceNumber === 'string' ? body.referenceNumber : '',
        refundDate: typeof body.refundDate === 'string' ? body.refundDate : '',
        receiptUrl: typeof body.receiptUrl === 'string' ? body.receiptUrl : '',
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo procesar el reembolso.' });
    }
  });

  // 15) Admin-only merchant verification grant/revoke (actor strictly from verified token claims)
  app.post('/api/admin/merchants/:merchantId/verification', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const merchantId = String(req.params.merchantId || '').trim();
    if (typeof req.body?.verified !== 'boolean') {
      res.status(400).json({ error: 'El campo verified debe ser booleano.' });
      return;
    }
    try {
      const outcome = await executeAdminSetMerchantVerificationTransaction(db, {
        merchantId,
        verified: req.body.verified,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar la verificación del comercio.' });
    }
  });

  // 16) Admin-only add strike to merchant (auto-suspends at 3 active strikes)
  app.post('/api/admin/merchants/:merchantId/strikes', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const merchantId = String(req.params.merchantId || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    const expireDays = typeof req.body?.expireDays === 'number' ? req.body.expireDays : 60;
    try {
      const outcome = await executeAdminAddMerchantStrikeTransaction(db, {
        merchantId,
        reason,
        expireDays,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo aplicar el strike al comercio.' });
    }
  });

  // 17) Admin-only cleanup expired merchant strikes (or clear single index)
  app.post('/api/admin/merchants/:merchantId/strikes/cleanup', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const merchantId = String(req.params.merchantId || '').trim();
    const clearIndex = req.body?.clearIndex;
    try {
      const outcome = await executeAdminCleanupMerchantStrikesTransaction(db, {
        merchantId,
        ...(clearIndex !== undefined ? { clearIndex } : {}),
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudieron limpiar los strikes del comercio.' });
    }
  });

  // 18) Admin-only reset all merchant strikes to 0
  app.post('/api/admin/merchants/:merchantId/strikes/reset', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const merchantId = String(req.params.merchantId || '').trim();
    try {
      const outcome = await executeAdminResetMerchantStrikesTransaction(db, {
        merchantId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudieron reiniciar los strikes del comercio.' });
    }
  });

  // 19) Admin-only suspend merchant
  app.post('/api/admin/merchants/:merchantId/suspend', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const merchantId = String(req.params.merchantId || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    const durationHours = Number(req.body?.durationHours);
    try {
      const outcome = await executeAdminSuspendMerchantTransaction(db, {
        merchantId,
        reason,
        durationHours,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo suspender el comercio.' });
    }
  });

  // 20) Admin-only unsuspend/reactivate merchant
  app.post('/api/admin/merchants/:merchantId/unsuspend', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const merchantId = String(req.params.merchantId || '').trim();
    try {
      const outcome = await executeAdminUnsuspendMerchantTransaction(db, {
        merchantId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo reactivar el comercio.' });
    }
  });

  // 21) Admin-only account creation request review (updates solicitudes_cuentas + comercios/compradores + tiendas_publicas atomically)
  app.post('/api/admin/account-requests/:requestId/review', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const requestId = String(req.params.requestId || '').trim();
    const decision = req.body?.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'decision debe ser approved o rejected.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    try {
      const outcome = await executeAdminReviewAccountRequestTransaction(db, {
        requestId,
        decision,
        reason,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo revisar la solicitud de cuenta.' });
    }
  });

  // 22) Admin-only merchant RIF/ID verification review
  app.post('/api/admin/merchant-verifications/:verificationId/review', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const verificationId = String(req.params.verificationId || '').trim();
    const decision = req.body?.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'decision debe ser approved o rejected.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    try {
      const outcome = await executeAdminReviewMerchantVerificationTransaction(db, {
        verificationId,
        decision,
        reason,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo revisar la verificación del comercio.' });
    }
  });

  // 23) Admin-only suspend buyer
  app.post('/api/admin/buyers/:buyerId/suspend', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const buyerId = String(req.params.buyerId || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    try {
      const outcome = await executeAdminSuspendBuyerTransaction(db, {
        buyerId,
        reason,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo suspender la cuenta del comprador.' });
    }
  });

  // 24) Admin-only unsuspend buyer
  app.post('/api/admin/buyers/:buyerId/unsuspend', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const buyerId = String(req.params.buyerId || '').trim();
    try {
      const outcome = await executeAdminUnsuspendBuyerTransaction(db, {
        buyerId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo reactivar la cuenta del comprador.' });
    }
  });

  // 25) Admin-only buyer KYC review
  app.post('/api/admin/buyers/:buyerId/kyc/review', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const buyerId = String(req.params.buyerId || '').trim();
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    const decision = req.body?.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'decision debe ser approved o rejected.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    try {
      const outcome = await executeAdminReviewBuyerKycTransaction(db, {
        buyerId,
        sessionId,
        decision,
        reason,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo revisar la verificación KYC del comprador.' });
    }
  });

  // 26) Admin-only exchange rate configuration
  app.post('/api/admin/config/exchange-rate', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const outcome = await executeAdminSaveExchangeRateConfigTransaction(db, {
        mode: req.body?.mode,
        manualRate: req.body?.manualRate,
        sourceLabel: req.body?.sourceLabel,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar la configuración de tasa de cambio.' });
    }
  });

  // 27) Trusted backend endpoint for ADMIN_BROADCAST notifications (blocks direct client spoofing)
  const adminBroadcastRateLimit = new Map<string, { count: number; resetAt: number }>();
  const SAFE_USER_BROADCAST_EVENTS = new Set([
    'soporte_tickets',
    'pago_recibido',
    'pedido_entregado',
    'pedido_cancelado',
  ]);
  const ADMIN_ONLY_BROADCAST_EVENTS = new Set(['alerta_antifraude']);
  const safeFirestoreIdRegex = /^[a-zA-Z0-9_-]{1,128}$/;

  app.post('/api/notifications/admin-broadcast', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '').trim();
    if (!safeFirestoreIdRegex.test(uid)) {
      res.status(400).json({ error: 'Usuario inválido.' });
      return;
    }
    const now = Date.now();
    const rate = adminBroadcastRateLimit.get(uid);
    if (!rate || now >= rate.resetAt) {
      adminBroadcastRateLimit.set(uid, { count: 1, resetAt: now + 60_000 });
    } else if (rate.count >= 20) {
      res.status(429).json({ error: 'Demasiadas notificaciones enviadas. Espera un minuto.', code: 'RATE_LIMIT_EXCEEDED' });
      return;
    } else {
      rate.count += 1;
    }
    if (adminBroadcastRateLimit.size > 5000) {
      for (const [key, value] of adminBroadcastRateLimit) if (now >= value.resetAt) adminBroadcastRateLimit.delete(key);
    }

    const eventKey = typeof req.body?.eventKey === 'string' && req.body.eventKey.trim()
      ? req.body.eventKey.trim()
      : 'soporte_tickets';
    const adminAuthorization = await resolveAdminDirectoryAuthorization(db, req.claims?.email);
    const isAdminCaller = adminAuthorization.isAdmin;
    if (ADMIN_ONLY_BROADCAST_EVENTS.has(eventKey) && !isAdminCaller) {
      res.status(403).json({ error: 'Evento administrativo reservado al servidor o administradores.' });
      return;
    }
    if (!SAFE_USER_BROADCAST_EVENTS.has(eventKey) && !ADMIN_ONLY_BROADCAST_EVENTS.has(eventKey)) {
      res.status(400).json({ error: 'Tipo de notificación global no permitido.' });
      return;
    }

    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 140) : '';
    const bodyText = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 420) : '';
    const rawRefId = typeof req.body?.referenceId === 'string' ? req.body.referenceId.trim() : '';
    if (!title || !bodyText) {
      res.status(400).json({ error: 'Título y mensaje son obligatorios.' });
      return;
    }
    if (rawRefId && !/^[a-zA-Z0-9_-]{1,160}$/.test(rawRefId)) {
      res.status(400).json({ error: 'referenceId inválido.' });
      return;
    }

    try {
      const ref = await db.collection('notificaciones_alexpress').add({
        target_uid: 'ADMIN_BROADCAST',
        target_rol: 'admin',
        evento: eventKey,
        titulo: title,
        mensaje: bodyText,
        modulo: 'admin',
        referencia_id: rawRefId,
        remitente_uid: uid,
        leida: false,
        created_at: FieldValue.serverTimestamp(),
      });
      res.json({ ok: true, id: ref.id });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo emitir la alerta administrativa.' });
    }
  });

  // 28) Trusted backend endpoint for system messages in support chats
  app.post('/api/support-chats/:chatId/system-message', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '').trim();
    const chatId = String(req.params.chatId || '').trim();
    const event = req.body?.event;
    if (!safeFirestoreIdRegex.test(uid) || !safeFirestoreIdRegex.test(chatId)) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }
    if (event !== 'admin_joined' && event !== 'chat_closed') {
      res.status(400).json({ error: 'Evento de sistema inválido.' });
      return;
    }

    const adminAuthorization = await resolveAdminDirectoryAuthorization(db, req.claims?.email);
    const isAdminCaller = adminAuthorization.isAdmin;
    try {
      const chatRef = db.collection('soporte_chats').doc(chatId);
      const chatSnap = await chatRef.get();
      if (!chatSnap.exists) {
        res.status(404).json({ error: 'Chat de soporte no encontrado.' });
        return;
      }
      const chatData = (chatSnap.data() || {}) as Record<string, unknown>;
      const leaseActive =
        chatData.limpieza_en_progreso === true &&
        Number(chatData.limpieza_lease_expires_ms || 0) > Date.now();
      if (leaseActive) {
        res.status(409).json({ error: 'El chat está en limpieza programada en este momento.' });
        return;
      }
      const ownerUid = String(chatData.user_uid || '');
      const vendorUid = String(chatData.vendedor_uid || '');
      const isParticipant = ownerUid === uid || (vendorUid !== '' && vendorUid === uid);

      if (event === 'admin_joined' && !isAdminCaller) {
        res.status(403).json({ error: 'Solo un administrador puede registrar la conexión de soporte.' });
        return;
      }
      if (event === 'chat_closed' && !isAdminCaller && !isParticipant) {
        res.status(403).json({ error: 'No autorizado para registrar eventos en este chat.' });
        return;
      }

      const rawActorName = typeof req.body?.actorName === 'string' ? req.body.actorName.trim().slice(0, 100) : '';
      const actorName = rawActorName || (isAdminCaller ? 'Soporte AlExpressVE' : 'Usuario');
      const systemText =
        event === 'admin_joined'
          ? `${actorName} (Soporte AlExpressVE) se ha conectado al chat.`
          : isAdminCaller && req.body?.closedBy !== 'user'
            ? `Chat cerrado por ${actorName}. La IA de ayuda se reactivó.`
            : `Chat cerrado por ${actorName}.`;

      const msgRef = await chatRef.collection('mensajes').add({
        chat_id: chatId,
        owner_uid: ownerUid || vendorUid,
        vendedor_uid: vendorUid || ownerUid,
        remitente_uid: uid,
        remitente_rol: 'system',
        remitente_nombre: 'Sistema AlExpressVE',
        texto: systemText.slice(0, 2000),
        created_at: FieldValue.serverTimestamp(),
      });
      res.json({ ok: true, id: msgRef.id, text: systemText });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo registrar el mensaje de sistema.' });
    }
  });

  // 29) Trusted backend endpoint for system messages in PIN recovery threads
  app.post('/api/pin-recovery/:requestId/system-message', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = String(req.uid || '').trim();
    const requestId = String(req.params.requestId || '').trim();
    const event = req.body?.event;
    if (!safeFirestoreIdRegex.test(uid) || !safeFirestoreIdRegex.test(requestId)) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }
    if (
      event !== 'request_opened' &&
      event !== 'codes_configured' &&
      event !== 'codes_verified_closed' &&
      event !== 'closed_admin'
    ) {
      res.status(400).json({ error: 'Evento de sistema inválido.' });
      return;
    }

    const adminAuthorization = await resolveAdminDirectoryAuthorization(db, req.claims?.email);
    const isAdminCaller = adminAuthorization.isAdmin;
    try {
      const reqRef = db.collection('seguridad_pin_recuperacion').doc(requestId);
      const reqSnap = await reqRef.get();
      if (!reqSnap.exists) {
        res.status(404).json({ error: 'Solicitud de recuperación de PIN no encontrada.' });
        return;
      }
      const reqData = (reqSnap.data() || {}) as Record<string, unknown>;
      const ownerUid = String(reqData.owner_uid || '');
      const status = String(reqData.estado || '');
      const isOwner = ownerUid === uid;

      if ((event === 'request_opened' || event === 'codes_verified_closed') && !isOwner) {
        res.status(403).json({ error: 'Solo el propietario puede registrar este evento.' });
        return;
      }
      if ((event === 'codes_configured' || event === 'closed_admin') && !isAdminCaller) {
        res.status(403).json({ error: 'Solo un administrador puede registrar este evento.' });
        return;
      }
      if (event === 'codes_verified_closed' && status !== 'verificado_cerrado') {
        res.status(409).json({ error: 'La solicitud aún no se encuentra verificada y cerrada.' });
        return;
      }

      const rawActorName = typeof req.body?.actorName === 'string' ? req.body.actorName.trim().slice(0, 100) : '';
      const actorName = rawActorName || (isAdminCaller ? 'Administrador' : 'Usuario');
      const systemText =
        event === 'request_opened'
          ? 'Solicitud recibida. Un administrador de AlExpressVE se conectará a este chat para verificar tu identidad y enviarte los dos códigos de 4 dígitos (uno a tu número de WhatsApp y otro a tu correo electrónico).'
          : event === 'codes_configured'
            ? 'El administrador ha configurado y enviado tus dos códigos de 4 dígitos (uno a tu número de WhatsApp y otro a tu correo electrónico). Ingrésalos ahora en los campos "Numero" y "Correo".'
            : event === 'codes_verified_closed'
              ? 'Códigos de Número (WhatsApp) y Correo verificados correctamente. Chat cerrado automáticamente para crear tu nuevo PIN de 6 dígitos.'
              : `Chat de recuperación PIN cerrado por ${actorName}.`;

      const msgRef = await reqRef.collection('mensajes').add({
        request_id: requestId,
        owner_uid: ownerUid,
        remitente_uid: uid,
        remitente_rol: 'system',
        remitente_nombre: 'Sistema AlExpressVE',
        texto: systemText.slice(0, 2000),
        created_at: FieldValue.serverTimestamp(),
      });
      if ((event === 'codes_verified_closed' || event === 'closed_admin') && !reqData.resolved_at_ms) {
        await reqRef.update({
          resolved_at: FieldValue.serverTimestamp(),
          resolved_at_ms: Date.now(),
          updated_at: FieldValue.serverTimestamp(),
        }).catch(() => undefined);
      }
      res.json({ ok: true, id: msgRef.id, text: systemText });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo registrar el mensaje de sistema de PIN.' });
    }
  });
}
