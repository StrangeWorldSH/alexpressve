import crypto from 'node:crypto';
import type { DocType } from '../src/types.ts';
import {
  InMemoryTurnstileReplayCache,
  verifyTurnstileSiteverifyToken,
  type TurnstileReplayStore,
} from './turnstile.ts';
import { computeSeniatCheckDigit, validateSeniatDocumentFormat } from './fiscal.ts';

export const IDENTITIES_COLLECTION = 'identidades_registradas';
export const IDENTITY_AUDIT_COLLECTION = 'auditoria_identidades';
export const ACCOUNT_REQUESTS_COLLECTION = 'solicitudes_cuentas';
export const BUYERS_COLLECTION = 'compradores_alexpress';
export const MERCHANTS_COLLECTION = 'comercios_alexpress';
export const PUBLIC_STORES_COLLECTION = 'tiendas_publicas';

export const DUPLICATE_IDENTITY_ERROR_MESSAGE =
  'Este documento de identidad ya está registrado en AlExpressVE.';

export type RegisteredAccountType = 'comprador' | 'comercio';
export type IdentityRecordStatus = 'reservada' | 'activa' | 'pendiente_perfil' | 'liberada_admin';

export interface NormalizedIdentityDocument {
  docType: DocType;
  prefix: string;
  normalized: string;
  canonicalKeyInput: string;
  masked: string;
}

/**
 * Centralized, strict normalization and validation for Venezuelan identity documents.
 *
 * - Strips whitespace, dots, slashes, and dashes.
 * - Uppercases prefixes.
 * - Preserves document type (`CEDULA` vs `RIF`) and prefix (`V`/`E`/`J`/`G`/`P`/`C`)
 *   so distinct types/prefixes with the same digits never collide.
 * - Validates RIF Modulo-11 check digit deterministically.
 * - Rejects empty, incomplete, or invalid documents.
 */
export function normalizeIdentityDocument(
  docType: DocType,
  rawNumber: string
): NormalizedIdentityDocument {
  if (docType !== 'CEDULA' && docType !== 'RIF') {
    throw new Error('Tipo de documento inválido. Usa CEDULA o RIF.');
  }
  const raw = typeof rawNumber === 'string' ? rawNumber.trim() : '';
  if (!raw) {
    throw new Error('Debes indicar tu número de documento de identidad.');
  }
  const compact = raw.toUpperCase().replace(/[.\s\-/]/g, '');

  if (docType === 'RIF') {
    const match = compact.match(/^([JVEGPC])(\d{6,8})(\d)$/);
    if (!match) {
      throw new Error('Formato de RIF inválido. Usa el formato J-12345678-9 (o V/E/G/P/C).');
    }
    const [, letter, rawBody, checkDigit] = match;
    const body8 = rawBody.padStart(8, '0');
    const expectedDigit = computeSeniatCheckDigit(letter, body8);
    if (expectedDigit !== Number(checkDigit)) {
      throw new Error('El dígito verificador del RIF no coincide con el cálculo Módulo-11.');
    }
    const normalized = `${letter}-${body8}-${checkDigit}`;
    const masked = `${letter}-****${body8.slice(-3)}-${checkDigit}`;
    return {
      docType: 'RIF',
      prefix: letter,
      normalized,
      canonicalKeyInput: `RIF:${letter}:${body8}${checkDigit}`,
      masked,
    };
  }

  // CEDULA: V or E prefix (defaults to V only if omitted) followed by 6-9 digits, no leading zeros ambiguity.
  const match = compact.match(/^([VE])?(\d{6,9})$/);
  if (!match) {
    throw new Error('Formato de Cédula inválido. Usa V-12345678 o E-12345678.');
  }
  const prefix = match[1] || 'V';
  const digits = match[2].replace(/^0+/, '');
  if (digits.length < 5 || digits.length > 9) {
    throw new Error('Número de Cédula fuera de rango válido.');
  }
  const normalized = `${prefix}-${digits}`;
  const tail = digits.slice(-3);
  const masked = `${prefix}-****${tail}`;
  return {
    docType: 'CEDULA',
    prefix,
    normalized,
    canonicalKeyInput: `CEDULA:${prefix}:${digits}`,
    masked,
  };
}

const WEAK_HMAC_SUBSTRINGS = [
  'changeme',
  'change-me',
  'change_me',
  'your-secret',
  'your_secret',
  'replace-me',
  'placeholder',
  'example',
  'default_secret',
  'default-secret',
  'secret_key',
  'secret-key',
  '1234567890',
  '0123456789',
  '0123456789abcdef',
  'abcdefghijklmnop',
  'qwerty',
  'password',
] as const;

export function measureShannonEntropyBitsPerChar(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  const len = value.length;
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function validateIdentityHmacSecret(
  hmacSecret: string
): { ok: true; secret: string } | { ok: false; error: string } {
  const secret = (hmacSecret || '').trim();
  if (!secret) {
    return {
      ok: false,
      error: 'IDENTITY_HMAC_SECRET no está configurado en el servidor.',
    };
  }
  if (Buffer.byteLength(secret, 'utf8') < 32) {
    return {
      ok: false,
      error:
        'IDENTITY_HMAC_SECRET es demasiado corto (mínimo 32 bytes criptográficamente aleatorios).',
    };
  }
  const lower = secret.toLowerCase();
  const uniqueChars = new Set(secret).size;
  const bitsPerChar = measureShannonEntropyBitsPerChar(secret);
  const totalEstimatedBits = bitsPerChar * secret.length;
  const isWeakPattern = WEAK_HMAC_SUBSTRINGS.some((p) => lower.includes(p));

  if (isWeakPattern || uniqueChars < 10 || bitsPerChar < 3.2 || totalEstimatedBits < 120) {
    return {
      ok: false,
      error:
        'IDENTITY_HMAC_SECRET es demasiado débil, repetitivo o predecible. Usa un valor aleatorio criptográfico de al menos 32 bytes (ej. openssl rand -base64 32).',
    };
  }
  return { ok: true, secret };
}

export function isValidIdentityHmacSecret(hmacSecret: string): boolean {
  return validateIdentityHmacSecret(hmacSecret).ok;
}

/**
 * Derives a keyed HMAC-SHA256 identity key using a server-only secret (`IDENTITY_HMAC_SECRET`).
 * Never falls back to an unkeyed hash (SHA-256 of a small Venezuelan ID space is trivially reversible).
 */
export function deriveIdentityHmacKey(
  doc: NormalizedIdentityDocument,
  hmacSecret: string
): string {
  const check = validateIdentityHmacSecret(hmacSecret);
  if (!check.ok) {
    throw new Error(check.error);
  }
  return crypto
    .createHmac('sha256', check.secret)
    .update(doc.canonicalKeyInput, 'utf8')
    .digest('hex');
}

export function isValidVenezuelanPhone(raw: string): string | null {
  const digits = String(raw || '').replace(/\D/g, '');
  let local = digits;
  if (local.startsWith('58') && local.length === 12) {
    local = `0${local.slice(2)}`;
  }
  if (/^0(412|414|416|424|426|2\d{2})\d{7}$/.test(local)) {
    return local;
  }
  return null;
}

export function buildSafeSlug(storeName: string, uid: string): string {
  const base = storeName
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  const suffix = uid.replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 6) || 'store';
  return `${base || 'comercio'}-${suffix}`.slice(0, 60);
}

/** Minimal transactional Firestore interface (satisfied by Admin SDK Firestore and real test doubles). */
export interface RegistrationTx {
  get(ref: RegistrationDocRef): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
  create(ref: RegistrationDocRef, data: Record<string, unknown>): void;
  set(ref: RegistrationDocRef, data: Record<string, unknown>, options?: { merge?: boolean }): void;
  update(ref: RegistrationDocRef, data: Record<string, unknown>): void;
  delete(ref: RegistrationDocRef): void;
}

export interface RegistrationDocRef {
  path: string;
  id: string;
}

export interface RegistrationDbAdapter {
  doc(collectionPath: string, docId: string): RegistrationDocRef;
  runTransaction<T>(fn: (tx: RegistrationTx) => Promise<T>): Promise<T>;
  serverTimestamp(): unknown;
}

export interface RegistrationAuthAdapter {
  createUser(params: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<{ uid: string }>;
  deleteUser(uid: string): Promise<void>;
  getUser?(uid: string): Promise<{ uid: string } | null>;
  setCustomUserClaims?(uid: string, claims: Record<string, unknown>): Promise<void>;
}

export interface BaseSignupInput {
  turnstileToken: unknown;
  remoteIp?: string;
  email: string;
  password: string;
  docType: DocType;
  docNumber: string;
  phone: string;
  address: string;
  location: { lat: number; lng: number; source: 'gps' | 'map_click' };
}

export interface BuyerSignupInput extends BaseSignupInput {
  accountType: 'comprador';
  fullName: string;
  birthDate: string;
  biometricConsentAccepted: boolean;
  refundPagoMovil: {
    bankName: string;
    phone: string;
    documentId: string;
    holderName: string;
  };
}

export interface MerchantSignupInput extends BaseSignupInput {
  accountType: 'comercio';
  sellerName: string;
  storeName: string;
  description: string;
  website?: string;
  deliveryEnabled: boolean;
  logoUrl: string;
  payoutBank: string;
  payoutPhone: string;
  payoutDocument: string;
  representativeCedula?: string;
  storeOriginUrl?: string;
}

export interface SecureRegistrationDeps {
  turnstileSecret: string;
  allowedHostnames: string[];
  isProduction: boolean;
  identityHmacSecret: string;
  adminConfigured: boolean;
  adminProjectMatched?: boolean;
  adminDatabaseConfigured?: boolean;
  db: RegistrationDbAdapter | null;
  auth: RegistrationAuthAdapter | null;
  fetchFn?: typeof fetch;
  replayStore?: TurnstileReplayStore;
  nowIso?: () => string;
}

export interface SecureRegistrationResult {
  httpStatus: number;
  body: {
    ok: boolean;
    uid?: string;
    email?: string;
    accountType?: RegisteredAccountType;
    storeSlug?: string;
    documentMasked?: string;
    fiscalStatus?: string;
    error?: string;
    code?: string;
  };
}

function isInsideVenezuelaBounds(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 0.6 &&
    lat <= 12.6 &&
    lng >= -73.5 &&
    lng <= -59.5
  );
}

function checkAdult18Plus(birthDate: string): boolean {
  const m = String(birthDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const birth = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(birth.getTime())) return false;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) {
    age -= 1;
  }
  return age >= 18 && age <= 120;
}

/**
 * End-to-end hardened server-side account registration.
 *
 * Guarantees:
 * 1. Action is ALWAYS determined by the server (`signup_buyer` or `signup_merchant`),
 *    never trusted from browser input.
 * 2. Cloudflare Turnstile is verified FIRST — ZERO Firebase Auth users or Firestore
 *    documents are created if Turnstile fails, expires, replays, or is unconfigured.
 * 3. `IDENTITY_HMAC_SECRET` and Firebase Admin SDK are required (fail-closed `503`).
 * 4. Identity uniqueness is global across BOTH buyers and merchants, keyed by HMAC-SHA256,
 *    and reserved ATOMICALLY inside a Firestore transaction BEFORE `auth.createUser`.
 * 5. Concurrent registrations with the same cédula/RIF cannot both succeed; the loser
 *    receives a controlled `409` with zero PII leakage.
 * 6. On Auth or profile failure, safe compensation runs using a matching `reservation_token`
 *    so valid active identities are NEVER released, and orphaned reservations are cleaned up.
 *    If `auth.deleteUser` fails after profile error, the identity moves to `pendiente_perfil`
 *    bound to the created `uid` so duplicates remain blocked and recovery is possible.
 */
export async function executeSecureAccountRegistration(
  input: BuyerSignupInput | MerchantSignupInput,
  deps: SecureRegistrationDeps
): Promise<SecureRegistrationResult> {
  const nowIso = deps.nowIso ? deps.nowIso() : new Date().toISOString();

  // 1. Server-determined Turnstile action (NEVER trusted from client payload).
  const serverAction = input.accountType === 'comprador' ? 'signup_buyer' : 'signup_merchant';

  // 2. Validate core inputs & normalize document BEFORE calling external services.
  let normalizedDoc: NormalizedIdentityDocument;
  try {
    normalizedDoc = normalizeIdentityDocument(input.docType, input.docNumber);
  } catch (err) {
    return {
      httpStatus: 400,
      body: {
        ok: false,
        code: 'invalid_document',
        error: err instanceof Error ? err.message : 'Documento de identidad inválido.',
      },
    };
  }

  const cleanEmail = String(input.email || '').trim().toLowerCase().slice(0, 150);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { httpStatus: 400, body: { ok: false, error: 'Correo electrónico inválido.' } };
  }
  const password = String(input.password || '');
  if (password.length < 8 || password.length > 128) {
    return {
      httpStatus: 400,
      body: { ok: false, error: 'La contraseña debe tener entre 8 y 128 caracteres.' },
    };
  }
  const normalizedPhone = isValidVenezuelanPhone(input.phone);
  if (!normalizedPhone) {
    return { httpStatus: 400, body: { ok: false, error: 'Teléfono venezolano inválido.' } };
  }
  const cleanAddress = String(input.address || '').trim().slice(0, 300);
  if (cleanAddress.length < 5) {
    return { httpStatus: 400, body: { ok: false, error: 'Ingresa una dirección válida en Venezuela.' } };
  }
  if (
    !input.location ||
    !isInsideVenezuelaBounds(input.location.lat, input.location.lng) ||
    (input.location.source !== 'gps' && input.location.source !== 'map_click')
  ) {
    return { httpStatus: 400, body: { ok: false, error: 'Selecciona una ubicación GPS válida dentro de Venezuela.' } };
  }

  if (input.accountType === 'comprador') {
    if (String(input.fullName || '').trim().length < 3) {
      return { httpStatus: 400, body: { ok: false, error: 'Ingresa tu nombre completo.' } };
    }
    if (!checkAdult18Plus(input.birthDate)) {
      return {
        httpStatus: 400,
        body: { ok: false, error: 'Debes ser mayor de 18 años para registrarte en AlExpressVE.' },
      };
    }
    if (!input.biometricConsentAccepted) {
      return {
        httpStatus: 400,
        body: { ok: false, error: 'Debes aceptar el consentimiento biométrico para registrarte.' },
      };
    }
    const pmPhone = isValidVenezuelanPhone(input.refundPagoMovil?.phone || '');
    if (
      !input.refundPagoMovil?.bankName?.trim() ||
      !pmPhone ||
      String(input.refundPagoMovil?.documentId || '').trim().length < 5 ||
      String(input.refundPagoMovil?.holderName || '').trim().length < 3
    ) {
      return {
        httpStatus: 400,
        body: { ok: false, error: 'Completa los datos privados de Pago Móvil para posibles reembolsos.' },
      };
    }
  } else {
    if (String(input.sellerName || '').trim().length < 2) {
      return { httpStatus: 400, body: { ok: false, error: 'Introduce el nombre del representante.' } };
    }
    if (String(input.storeName || '').trim().length < 2) {
      return { httpStatus: 400, body: { ok: false, error: 'Introduce el nombre de la tienda.' } };
    }
    if (String(input.description || '').trim().length < 5) {
      return { httpStatus: 400, body: { ok: false, error: 'Describe brevemente tu comercio.' } };
    }
    if (!isValidVenezuelanPhone(input.payoutPhone)) {
      return { httpStatus: 400, body: { ok: false, error: 'Teléfono de Pago Móvil del comercio inválido.' } };
    }
    if (!input.payoutBank?.trim() || String(input.payoutDocument || '').trim().length < 5) {
      return { httpStatus: 400, body: { ok: false, error: 'Completa los datos bancarios del comercio.' } };
    }
    if (!String(input.logoUrl || '').trim()) {
      return { httpStatus: 400, body: { ok: false, error: 'La foto o logo del comercio es obligatoria.' } };
    }
  }

  // Mandatory separate unique legal representative cédula when registering a company RIF.
  // Validated BEFORE Turnstile, Auth user creation, and identity reservation.
  let normalizedRepDoc: NormalizedIdentityDocument | null = null;
  if (input.accountType === 'comercio' && normalizedDoc.docType === 'RIF') {
    const rawRep = typeof input.representativeCedula === 'string' ? input.representativeCedula.trim() : '';
    if (!rawRep) {
      return {
        httpStatus: 400,
        body: {
          ok: false,
          code: 'representative_document_required',
          error: 'La cédula del representante legal es obligatoria para comercios registrados con RIF.',
        },
      };
    }
    try {
      normalizedRepDoc = normalizeIdentityDocument('CEDULA', rawRep);
    } catch (err) {
      return {
        httpStatus: 400,
        body: {
          ok: false,
          code: 'invalid_representative_document',
          error:
            err instanceof Error
              ? `Cédula del representante legal inválida: ${err.message}`
              : 'Cédula del representante legal inválida.',
        },
      };
    }
  }

  // 3. Fail-closed check for HMAC + Firebase Admin SDK BEFORE consuming single-use Turnstile token.
  let identityKey: string;
  let repIdentityKey: string | null = null;
  try {
    identityKey = deriveIdentityHmacKey(normalizedDoc, deps.identityHmacSecret);
    if (normalizedRepDoc) {
      repIdentityKey = deriveIdentityHmacKey(normalizedRepDoc, deps.identityHmacSecret);
    }
  } catch (err) {
    return {
      httpStatus: 503,
      body: {
        ok: false,
        code: 'identity_hmac_missing',
        error: err instanceof Error ? err.message : 'Configuración de identidad no disponible.',
      },
    };
  }

  if (deps.adminProjectMatched === false) {
    return {
      httpStatus: 503,
      body: {
        ok: false,
        code: 'firebase_admin_project_mismatch',
        error:
          'Firebase Admin SDK no coincide con el proyecto Firebase esperado. El registro permanece deshabilitado hasta corregir la configuración.',
      },
    };
  }

  if (deps.adminDatabaseConfigured === false) {
    return {
      httpStatus: 503,
      body: {
        ok: false,
        code: 'firebase_admin_database_unconfigured',
        error:
          'La base de datos de Firestore no está configurada correctamente en el servidor. El registro permanece deshabilitado.',
      },
    };
  }

  if (!deps.adminConfigured || !deps.db || !deps.auth) {
    return {
      httpStatus: 503,
      body: {
        ok: false,
        code: 'firebase_admin_unconfigured',
        error:
          'El registro seguro requiere Firebase Admin SDK configurado en el servidor (GOOGLE_APPLICATION_CREDENTIALS, Secret File /etc/secrets/firebase-service-account.json o FIREBASE_SERVICE_ACCOUNT_JSON).',
      },
    };
  }

  // 4. Verify Cloudflare Turnstile FIRST before ANY Auth user creation or Firestore mutation.
  const turnstileOutcome = await verifyTurnstileSiteverifyToken(
    {
      token: input.turnstileToken,
      expectedAction: serverAction,
      remoteIp: input.remoteIp,
    },
    {
      secret: deps.turnstileSecret,
      allowedHostnames: deps.allowedHostnames,
      isProduction: deps.isProduction,
      fetchFn: deps.fetchFn,
      replayCache: deps.replayStore || new InMemoryTurnstileReplayCache(),
    }
  );
  if (turnstileOutcome.httpStatus !== 200 || turnstileOutcome.body.ok !== true) {
    return {
      httpStatus: turnstileOutcome.httpStatus,
      body: {
        ok: false,
        code: 'turnstile_failed',
        error:
          turnstileOutcome.body.error ||
          'Verificación de seguridad Cloudflare Turnstile requerida para crear la cuenta.',
      },
    };
  }

  const db = deps.db;
  const auth = deps.auth;
  const identityRef = db.doc(IDENTITIES_COLLECTION, identityKey);
  const repIdentityRef = repIdentityKey ? db.doc(IDENTITIES_COLLECTION, repIdentityKey) : null;
  const reservationToken = crypto.randomUUID();
  const seniatFormat = validateSeniatDocumentFormat(normalizedDoc.docType, normalizedDoc.normalized, nowIso);

  // 4. ATOMIC identity reservation inside Firestore transaction (blocks concurrent duplicates!).
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(identityRef);
      if (snap.exists) {
        const existingState = String(snap.data()?.estado || 'activa');
        if (existingState !== 'liberada_admin') {
          const dupErr = new Error(DUPLICATE_IDENTITY_ERROR_MESSAGE) as Error & { code?: string };
          dupErr.code = 'identity_duplicate';
          throw dupErr;
        }
      }
      const repSnap = repIdentityRef && normalizedRepDoc ? await tx.get(repIdentityRef) : null;
      if (repIdentityRef && normalizedRepDoc && repSnap?.exists) {
        const repState = String(repSnap.data()?.estado || 'activa');
        if (repState !== 'liberada_admin') {
          const dupErr = new Error(DUPLICATE_IDENTITY_ERROR_MESSAGE) as Error & { code?: string };
          dupErr.code = 'identity_duplicate';
          throw dupErr;
        }
      }
      const identityPayload = {
        estado: 'reservada' satisfies IdentityRecordStatus,
        tipo_cuenta: input.accountType,
        doc_type: normalizedDoc.docType,
        doc_prefix: normalizedDoc.prefix,
        doc_masked: normalizedDoc.masked,
        uid: null,
        reservation_token: reservationToken,
        created_at: db.serverTimestamp(),
        updated_at: db.serverTimestamp(),
      };
      if (snap.exists) {
        tx.set(identityRef, identityPayload);
      } else {
        tx.create(identityRef, identityPayload);
      }
      if (repIdentityRef && normalizedRepDoc) {
        const repPayload = {
          estado: 'reservada' satisfies IdentityRecordStatus,
          tipo_cuenta: 'comercio',
          rol_identidad: 'representante_legal',
          doc_type: normalizedRepDoc.docType,
          doc_prefix: normalizedRepDoc.prefix,
          doc_masked: normalizedRepDoc.masked,
          vinculado_rif_prefix: identityKey.slice(0, 12),
          uid: null,
          reservation_token: reservationToken,
          created_at: db.serverTimestamp(),
          updated_at: db.serverTimestamp(),
        };
        if (repSnap?.exists) {
          tx.set(repIdentityRef, repPayload);
        } else {
          tx.create(repIdentityRef, repPayload);
        }
      }
    });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'identity_duplicate') {
      // Best-effort anonymized duplicate-attempt audit record (NO PII of existing owner exposed).
      try {
        const dupAuditId = `dup_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
        await db.runTransaction(async (auditTx) => {
          auditTx.create(db.doc(IDENTITY_AUDIT_COLLECTION, dupAuditId), {
            audit_id: dupAuditId,
            accion: 'duplicate_identity_attempt_blocked',
            tipo_cuenta: input.accountType,
            doc_type: normalizedDoc.docType,
            doc_masked: normalizedDoc.masked,
            identity_key_prefix: identityKey.slice(0, 12),
            resultado: 'blocked_409',
            verificacion_oficial_seniat: false,
            created_at: db.serverTimestamp(),
          });
        });
      } catch {
        // Do not alter fail-closed 409 response if audit write transiently fails.
      }
      return {
        httpStatus: 409,
        body: {
          ok: false,
          code: 'identity_duplicate',
          error: DUPLICATE_IDENTITY_ERROR_MESSAGE,
        },
      };
    }
    return {
      httpStatus: 503,
      body: {
        ok: false,
        code: 'identity_reservation_failed',
        error: 'No se pudo reservar el documento de identidad de forma segura. Intenta nuevamente.',
      },
    };
  }

  // Helper: safely release ONLY our own unactivated reservation (NEVER an active identity!).
  const releaseOwnReservation = async (): Promise<void> => {
    try {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(identityRef);
        const repSnap = repIdentityRef ? await tx.get(repIdentityRef) : null;
        if (snap.exists) {
          const d = snap.data() || {};
          if (d.estado === 'reservada' && d.reservation_token === reservationToken && d.uid === null) {
            tx.delete(identityRef);
          }
        }
        if (repIdentityRef && repSnap?.exists) {
          const rd = repSnap.data() || {};
          if (rd.estado === 'reservada' && rd.reservation_token === reservationToken && rd.uid === null) {
            tx.delete(repIdentityRef);
          }
        }
      });
    } catch {
      // Best-effort cleanup; reservation holds no PII and can be audited/released by admin.
    }
  };

  // 5. Create Firebase Auth user AFTER Turnstile passed AND identity reservation succeeded.
  let createdUid: string;
  try {
    const displayName =
      input.accountType === 'comprador' ? input.fullName.trim().slice(0, 100) : input.sellerName.trim().slice(0, 100);
    const created = await auth.createUser({
      email: cleanEmail,
      password,
      displayName,
    });
    createdUid = created.uid;
  } catch (authErr) {
    await releaseOwnReservation();
    const errCode = (authErr as { code?: string })?.code || '';
    if (errCode === 'auth/email-already-exists' || errCode === 'auth/email-already-in-use') {
      return {
        httpStatus: 409,
        body: {
          ok: false,
          code: 'email_already_exists',
          error: 'Este correo electrónico ya está registrado en AlExpressVE. Inicia sesión.',
        },
      };
    }
    return {
      httpStatus: 502,
      body: {
        ok: false,
        code: 'auth_create_failed',
        error: 'No se pudo crear la cuenta de autenticación. La reserva de identidad fue liberada.',
      },
    };
  }

  // 6. Atomically activate identity AND write profile + admin account request.
  const storeSlug =
    input.accountType === 'comercio' ? buildSafeSlug(input.storeName, createdUid) : undefined;
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(identityRef);
      const repSnap = repIdentityRef ? await tx.get(repIdentityRef) : null;
      const data = snap.data() || {};
      if (!snap.exists || data.estado !== 'reservada' || data.reservation_token !== reservationToken) {
        throw new Error('RESERVATION_LOST');
      }
      if (repIdentityRef) {
        const repData = repSnap?.data() || {};
        if (!repSnap?.exists || repData.estado !== 'reservada' || repData.reservation_token !== reservationToken) {
          throw new Error('REPRESENTATIVE_RESERVATION_LOST');
        }
      }

      tx.update(identityRef, {
        estado: 'activa' satisfies IdentityRecordStatus,
        uid: createdUid,
        reservation_token: null,
        activated_at: db.serverTimestamp(),
        updated_at: db.serverTimestamp(),
      });
      if (repIdentityRef) {
        tx.update(repIdentityRef, {
          estado: 'activa' satisfies IdentityRecordStatus,
          uid: createdUid,
          reservation_token: null,
          activated_at: db.serverTimestamp(),
          updated_at: db.serverTimestamp(),
        });
      }

      if (input.accountType === 'comprador') {
        const cleanName = input.fullName.trim().slice(0, 100);
        const refundPhone = isValidVenezuelanPhone(input.refundPagoMovil.phone) || '';
        tx.create(db.doc(BUYERS_COLLECTION, createdUid), {
          uid: createdUid,
          rol: 'comprador',
          cedula: normalizedDoc.normalized,
          nombre_completo: cleanName,
          fecha_nacimiento: input.birthDate,
          telefono: normalizedPhone,
          direccion: cleanAddress,
          ubicacion_lat: input.location.lat,
          ubicacion_lng: input.location.lng,
          ubicacion_fuente: input.location.source,
          pago_movil_reembolso: {
            banco: input.refundPagoMovil.bankName.trim().slice(0, 80),
            telefono: refundPhone,
            cedula: input.refundPagoMovil.documentId.trim().toUpperCase().slice(0, 20),
            titular: input.refundPagoMovil.holderName.trim().slice(0, 100),
          },
          email: cleanEmail,
          kyc_estado: 'unverified',
          kyc_intentos: 0,
          consentimiento_biometrico: true,
          consentimiento_fecha: nowIso,
          cuenta_suspendida: false,
          estado_aprobacion: 'pending_review',
          aprobado_admin: false,
          identidad_verificada_backend: true,
          telefono_verificado: false,
          pais: 'VE',
          created_at: db.serverTimestamp(),
          updated_at: db.serverTimestamp(),
        });
        tx.create(db.doc(ACCOUNT_REQUESTS_COLLECTION, `comprador_${createdUid}`), {
          uid: createdUid,
          tipo_cuenta: 'comprador',
          nombre: cleanName,
          nombre_tienda: '',
          email: cleanEmail,
          telefono: normalizedPhone,
          tipo_documento: normalizedDoc.docType,
          documento_enmascarado: normalizedDoc.masked,
          documento: normalizedDoc.normalized,
          seniat_status: seniatFormat.status,
          fiscal_estado: 'pending',
          seniat_razon_social: '',
          direccion: cleanAddress,
          estado: 'pending_review',
          created_at: db.serverTimestamp(),
          updated_at: db.serverTimestamp(),
        });
      } else {
        const cleanSeller = input.sellerName.trim().slice(0, 100);
        const cleanStore = input.storeName.trim().slice(0, 100);
        const cleanDesc = input.description.trim().slice(0, 500);
        const cleanWebsite = String(input.website || '').trim().slice(0, 300);
        const payoutPhone = isValidVenezuelanPhone(input.payoutPhone) || '';
        const slug = storeSlug!;
        const storeUrl = `${input.storeOriginUrl || 'https://strangeworldsh.github.io/alexpressve/'}?tienda=${encodeURIComponent(slug)}`.slice(0, 300);

        tx.create(db.doc(MERCHANTS_COLLECTION, createdUid), {
          uid: createdUid,
          nombre_vendedor: cleanSeller,
          nombre_tienda: cleanStore,
          tipo_documento: normalizedDoc.docType,
          rif_cedula: normalizedDoc.normalized,
          ...(normalizedRepDoc ? { cedula_representante: normalizedRepDoc.normalized } : {}),
          seniat_status: 'pending',
          fiscal_estado: 'pending',
          fiscal_mensaje_comercio:
            'Tu RIF está pendiente de revisión administrativa. Nuestro equipo verificará manualmente la información antes de habilitar las funciones que requieran esta validación.',
          seniat_razon_social: '',
          telefono: normalizedPhone,
          banco_receptor: input.payoutBank.trim().slice(0, 80),
          telefono_pago: payoutPhone,
          cedula_titular_pago: input.payoutDocument.trim().toUpperCase().slice(0, 20),
          titular_pago_nombre: cleanSeller,
          email: cleanEmail,
          descripcion: cleanDesc,
          slug,
          url_tienda: storeUrl,
          tipo_comercio: normalizedDoc.docType === 'RIF' ? 'SUPERMERCADO_GRANDE' : 'PEQUENO_NEGOCIO',
          rol: 'vendedor',
          es_administrador: false,
          pais: 'VE',
          ubicacion_lat: input.location.lat,
          ubicacion_lng: input.location.lng,
          ubicacion_fuente: input.location.source,
          verificado: false,
          verificacion_estado: 'unverified',
          estado_aprobacion: 'pending_review',
          aprobado_admin: false,
          cuenta_suspendida: false,
          strikes: 0,
          solicitud_eliminacion: false,
          estado_cuenta: 'activa',
          delivery_habilitado: Boolean(input.deliveryEnabled),
          delivery_modo: input.deliveryEnabled ? 'flat' : 'disabled',
          delivery_tarifa_fija_usd: input.deliveryEnabled ? 2.5 : 0,
          delivery_gratis_desde_usd: 0,
          delivery_condiciones: '',
          delivery_zonas: [],
          horarios_resumen: 'Lun - Sáb: 8:00 AM - 6:00 PM',
          horarios_semana: [],
          direccion: cleanAddress,
          foto_perfil: String(input.logoUrl || '').slice(0, 500000),
          pagina_web: cleanWebsite,
          calificacion_promedio: 0,
          calificacion_total: 0,
          identidad_verificada_backend: true,
          telefono_verificado: false,
          created_at: db.serverTimestamp(),
          updated_at: db.serverTimestamp(),
        });
        tx.create(db.doc(PUBLIC_STORES_COLLECTION, slug), {
          vendedor_uid: createdUid,
          slug,
          nombre_tienda: cleanStore,
          tipo_documento: normalizedDoc.docType,
          seniat_status: seniatFormat.status,
          fiscal_estado: 'pending',
          descripcion: cleanDesc,
          pagina_web: cleanWebsite,
          direccion: cleanAddress,
          ubicacion_lat: input.location.lat,
          ubicacion_lng: input.location.lng,
          ubicacion_fuente: input.location.source,
          delivery_habilitado: Boolean(input.deliveryEnabled),
          delivery_modo: input.deliveryEnabled ? 'flat' : 'disabled',
          delivery_tarifa_fija_usd: input.deliveryEnabled ? 2.5 : 0,
          delivery_gratis_desde_usd: 0,
          delivery_condiciones: '',
          delivery_zonas: [],
          horarios_resumen: 'Lun - Sáb: 8:00 AM - 6:00 PM',
          horarios_semana: [],
          foto_perfil: String(input.logoUrl || '').slice(0, 500000),
          verificado: false,
          estado_aprobacion: 'pending_review',
          cuenta_suspendida: false,
          strikes: 0,
          calificacion_promedio: 0,
          calificacion_total: 0,
          pais: 'VE',
          created_at: db.serverTimestamp(),
          updated_at: db.serverTimestamp(),
        });
        tx.create(db.doc(ACCOUNT_REQUESTS_COLLECTION, `comercio_${createdUid}`), {
          uid: createdUid,
          tipo_cuenta: 'comercio',
          nombre: cleanSeller,
          nombre_tienda: cleanStore,
          email: cleanEmail,
          telefono: normalizedPhone,
          tipo_documento: normalizedDoc.docType,
          documento_enmascarado: normalizedDoc.masked,
          documento: normalizedDoc.normalized,
          seniat_status: seniatFormat.status,
          fiscal_estado: 'pending',
          seniat_razon_social: '',
          direccion: cleanAddress,
          estado: 'pending_review',
          created_at: db.serverTimestamp(),
          updated_at: db.serverTimestamp(),
        });
      }
    });
  } catch {
    // Attempt full Auth rollback first.
    let authDeleted = false;
    try {
      await auth.deleteUser(createdUid);
      authDeleted = true;
    } catch {
      authDeleted = false;
    }
    if (authDeleted) {
      await releaseOwnReservation();
    } else {
      // Keep identity locked to createdUid in `pendiente_perfil` so NO duplicate can register
      // while allowing safe admin recovery/completion of the partial account.
      try {
        await db.runTransaction(async (tx) => {
          const snap = await tx.get(identityRef);
          const repSnap = repIdentityRef ? await tx.get(repIdentityRef) : null;
          if (snap.exists) {
            const d = snap.data() || {};
            if (d.estado === 'reservada' && d.reservation_token === reservationToken) {
              tx.update(identityRef, {
                estado: 'pendiente_perfil' satisfies IdentityRecordStatus,
                uid: createdUid,
                reservation_token: null,
                updated_at: db.serverTimestamp(),
              });
            }
          }
          if (repIdentityRef && repSnap?.exists) {
            const rd = repSnap.data() || {};
            if (rd.estado === 'reservada' && rd.reservation_token === reservationToken) {
              tx.update(repIdentityRef, {
                estado: 'pendiente_perfil' satisfies IdentityRecordStatus,
                uid: createdUid,
                reservation_token: null,
                updated_at: db.serverTimestamp(),
              });
            }
          }
        });
      } catch {
        // leave reservation intact for admin inspection
      }
    }
    return {
      httpStatus: 500,
      body: {
        ok: false,
        code: authDeleted ? 'profile_write_failed_rolled_back' : 'profile_write_pending_recovery',
        error: authDeleted
          ? 'Error al guardar el perfil. El registro fue revertido de forma segura.'
          : 'La cuenta requiere recuperación administrativa antes de reintentar.',
      },
    };
  }

  return {
    httpStatus: 201,
    body: {
      ok: true,
      uid: createdUid,
      email: cleanEmail,
      accountType: input.accountType,
      ...(storeSlug ? { storeSlug } : {}),
      documentMasked: normalizedDoc.masked,
      fiscalStatus: 'pending',
    },
  };
}

/**
 * STRICTLY RESTRICTED admin-only recovery for unactivated/abandoned reservations.
 *
 * SECURITY GUARANTEES:
 * - Identities in `activa` state can NEVER be released by the ordinary endpoint.
 * - Identities in `pendiente_perfil` state can NEVER be released automatically.
 * - Identities bound to ANY valid `uid` (in record, Firebase Auth, buyers, or merchants)
 *   can NEVER be released.
 * - Only `reservada` rows with no UID and no backing buyer/merchant profile can be freed,
 *   and every operation writes an immutable audit record in `auditoria_identidades`.
 */
export async function executeAdminReleaseIdentityTransaction(params: {
  identityKey: string;
  reason: string;
  actorUid: string;
  actorRole: 'admin' | 'super_admin' | 'buyer' | 'merchant';
  db: RegistrationDbAdapter;
  authLookup?: { getUser(uid: string): Promise<{ uid: string } | null> } | null;
}): Promise<{ ok: boolean; previousStatus: string }> {
  if (params.actorRole !== 'admin' && params.actorRole !== 'super_admin') {
    const err = new Error('Solo administradores autorizados pueden recuperar una reserva de identidad.') as Error & {
      httpStatus?: number;
    };
    err.httpStatus = 403;
    throw err;
  }
  const cleanReason = String(params.reason || '').trim();
  if (cleanReason.length < 10) {
    const err = new Error('Debes indicar una justificación auditada (mínimo 10 caracteres).') as Error & {
      httpStatus?: number;
    };
    err.httpStatus = 400;
    throw err;
  }
  if (!/^[a-f0-9]{64}$/.test(params.identityKey)) {
    const err = new Error('Clave de identidad inválida.') as Error & { httpStatus?: number };
    err.httpStatus = 400;
    throw err;
  }

  const identityRef = params.db.doc(IDENTITIES_COLLECTION, params.identityKey);
  const auditRef = params.db.doc(IDENTITY_AUDIT_COLLECTION, crypto.randomUUID());

  let previousStatus = 'unknown';
  let linkedUidToCheck: string | null = null;
  let docMasked = '';

  await params.db.runTransaction(async (tx) => {
    const snap = await tx.get(identityRef);
    if (!snap.exists) {
      const notFound = new Error('Identidad no encontrada.') as Error & { httpStatus?: number };
      notFound.httpStatus = 404;
      throw notFound;
    }
    const existing = snap.data() || {};
    previousStatus = String(existing.estado || 'activa');
    linkedUidToCheck = typeof existing.uid === 'string' && existing.uid.trim() ? existing.uid.trim() : null;
    docMasked = String(existing.doc_masked || '');

    // 1. Hard block: NEVER release active identities through the ordinary release endpoint.
    if (previousStatus === 'activa') {
      const conflict = new Error(
        'Operación bloqueada: una identidad en estado activa nunca puede liberarse mediante el procedimiento ordinario.'
      ) as Error & { httpStatus?: number };
      conflict.httpStatus = 409;
      throw conflict;
    }

    // 2. Hard block: NEVER auto-release pendiente_perfil (requires dedicated incident recovery).
    if (previousStatus === 'pendiente_perfil') {
      const conflict = new Error(
        'Operación bloqueada: una identidad en estado pendiente_perfil no puede liberarse automáticamente. Requiere conciliación excepcional.'
      ) as Error & { httpStatus?: number };
      conflict.httpStatus = 409;
      throw conflict;
    }

    // 3. Hard block: only abandoned `reservada` records may be recovered here.
    if (previousStatus !== 'reservada') {
      const conflict = new Error(
        `Operación bloqueada: el estado "${previousStatus}" no admite liberación ordinaria.`
      ) as Error & { httpStatus?: number };
      conflict.httpStatus = 409;
      throw conflict;
    }

    // 4. Hard block: any linked UID (even inside a reservada record) must be checked and blocks release.
    if (linkedUidToCheck) {
      const [buyerSnap, merchantSnap] = await Promise.all([
        tx.get(params.db.doc(BUYERS_COLLECTION, linkedUidToCheck)),
        tx.get(params.db.doc(MERCHANTS_COLLECTION, linkedUidToCheck)),
      ]);
      if (buyerSnap.exists || merchantSnap.exists) {
        const conflict = new Error(
          'Operación bloqueada: existe un perfil de comprador o comercio asociado a esta identidad.'
        ) as Error & { httpStatus?: number };
        conflict.httpStatus = 409;
        throw conflict;
      }
      const conflict = new Error(
        'Operación bloqueada: la identidad tiene un UID vinculado y no puede liberarse mediante el procedimiento ordinario.'
      ) as Error & { httpStatus?: number };
      conflict.httpStatus = 409;
      throw conflict;
    }

    // 5. External Auth verification when lookup adapter is provided (fail-closed if UID exists).
    if (params.authLookup && typeof existing.uid === 'string' && existing.uid.trim()) {
      const authUser = await params.authLookup.getUser(existing.uid.trim()).catch(() => null);
      if (authUser) {
        const conflict = new Error(
          'Operación bloqueada: la cuenta todavía existe en Firebase Auth.'
        ) as Error & { httpStatus?: number };
        conflict.httpStatus = 409;
        throw conflict;
      }
    }

    tx.update(identityRef, {
      estado: 'liberada_admin' satisfies IdentityRecordStatus,
      reservation_token: null,
      released_by_uid: params.actorUid,
      released_at: params.db.serverTimestamp(),
      updated_at: params.db.serverTimestamp(),
    });
    tx.create(auditRef, {
      identity_key_prefix: params.identityKey.slice(0, 12),
      doc_masked: docMasked,
      previous_status: previousStatus,
      new_status: 'liberada_admin',
      previous_uid: null,
      resultado: 'released_abandoned_reservation',
      reason: cleanReason.slice(0, 500),
      actor_uid: params.actorUid,
      actor_role: params.actorRole,
      created_at: params.db.serverTimestamp(),
    });
  });

  return { ok: true, previousStatus };
}

/**
 * Controlled merchant resubmission after `correction_required` or `rejected` (or while `pending`).
 * Always resets fiscal state to `pending`, reserves the new document atomically if changed,
 * prevents preserving `verified`, and writes an immutable audit record.
 */
export async function executeMerchantResubmitRifTransaction(params: {
  merchantUid: string;
  newDocType: DocType;
  newDocNumber: string;
  representativeCedula?: string;
  identityHmacSecret: string;
  db: RegistrationDbAdapter;
}): Promise<{
  ok: true;
  docType: DocType;
  normalized: string;
  fiscalStatus: 'pending';
  auditId: string;
}> {
  const cleanUid = String(params.merchantUid || '').trim();
  if (!cleanUid || !/^[a-zA-Z0-9_-]{4,128}$/.test(cleanUid)) {
    throw new Error('Identificador de comercio inválido.');
  }
  const normalizedDoc = normalizeIdentityDocument(params.newDocType, params.newDocNumber);
  const newIdentityKey = deriveIdentityHmacKey(normalizedDoc, params.identityHmacSecret);
  const merchantRef = params.db.doc(MERCHANTS_COLLECTION, cleanUid);
  const auditId = crypto.randomUUID();
  const auditRef = params.db.doc('auditoria_fiscal_rif', auditId);

  await params.db.runTransaction(async (tx) => {
    const merchantSnap = await tx.get(merchantRef);
    if (!merchantSnap.exists) {
      const notFound = new Error('Comercio no encontrado.') as Error & { httpStatus?: number };
      notFound.httpStatus = 404;
      throw notFound;
    }
    const existing = merchantSnap.data() || {};
    const prevStatus = String(existing.fiscal_estado || existing.seniat_status || 'pending');
    const prevDocType: DocType = existing.tipo_documento === 'RIF' ? 'RIF' : 'CEDULA';
    const prevDocRaw = String(existing.rif_cedula || '');
    const slug = String(existing.slug || '').trim();

    let prevNormalized: NormalizedIdentityDocument | null = null;
    try {
      prevNormalized = prevDocRaw ? normalizeIdentityDocument(prevDocType, prevDocRaw) : null;
    } catch {
      prevNormalized = null;
    }

    const docChanged =
      !prevNormalized || prevNormalized.canonicalKeyInput !== normalizedDoc.canonicalKeyInput;

    const newIdentityRef = docChanged ? params.db.doc(IDENTITIES_COLLECTION, newIdentityKey) : null;
    const existingRepCedula = String(existing.cedula_representante || '').trim();
    const shouldCheckNewRep =
      normalizedDoc.docType === 'RIF' &&
      !existingRepCedula &&
      Boolean(params.representativeCedula && params.representativeCedula.trim());
    const repNorm = shouldCheckNewRep
      ? normalizeIdentityDocument('CEDULA', params.representativeCedula!.trim())
      : null;
    const repRef = repNorm
      ? params.db.doc(IDENTITIES_COLLECTION, deriveIdentityHmacKey(repNorm, params.identityHmacSecret))
      : null;
    const publicStoreRef = slug ? params.db.doc(PUBLIC_STORES_COLLECTION, slug) : null;

    // ALL READS BEFORE ALL WRITES (strict Firestore transaction requirement)
    const [newIdentitySnap, repSnap, publicSnap] = await Promise.all([
      newIdentityRef ? tx.get(newIdentityRef) : Promise.resolve(null),
      repRef ? tx.get(repRef) : Promise.resolve(null),
      publicStoreRef ? tx.get(publicStoreRef) : Promise.resolve(null),
    ]);

    if (newIdentitySnap?.exists) {
      const d = newIdentitySnap.data() || {};
      const state = String(d.estado || 'activa');
      if (state !== 'liberada_admin' && d.uid !== cleanUid) {
        const dupErr = new Error(DUPLICATE_IDENTITY_ERROR_MESSAGE) as Error & { httpStatus?: number };
        dupErr.httpStatus = 409;
        throw dupErr;
      }
    }
    if (repSnap?.exists) {
      const rd = repSnap.data() || {};
      if (String(rd.estado || 'activa') !== 'liberada_admin' && rd.uid !== cleanUid) {
        const dupErr = new Error(DUPLICATE_IDENTITY_ERROR_MESSAGE) as Error & { httpStatus?: number };
        dupErr.httpStatus = 409;
        throw dupErr;
      }
    }

    // If switching from CEDULA -> RIF, preserve the owner's personal cédula as cedula_representante
    // (or bind the newly validated & reserved representativeCedula) so uniqueness is never dropped.
    let nextRepCedula = existingRepCedula;
    if (normalizedDoc.docType === 'RIF' && !nextRepCedula) {
      if (repNorm) {
        nextRepCedula = repNorm.normalized;
      } else if (prevDocType === 'CEDULA' && prevNormalized) {
        nextRepCedula = prevNormalized.normalized;
      }
    }

    // ALL WRITES BELOW (use tx.create for brand-new identity docs to prevent race overwrites)
    if (newIdentityRef) {
      const nextIdentityPayload = {
        estado: 'activa' satisfies IdentityRecordStatus,
        tipo_cuenta: 'comercio',
        doc_type: normalizedDoc.docType,
        doc_prefix: normalizedDoc.prefix,
        doc_masked: normalizedDoc.masked,
        uid: cleanUid,
        reservation_token: null,
        activated_at: params.db.serverTimestamp(),
        updated_at: params.db.serverTimestamp(),
      };
      if (newIdentitySnap?.exists) {
        tx.set(newIdentityRef, nextIdentityPayload);
      } else {
        tx.create(newIdentityRef, nextIdentityPayload);
      }
    }

    if (repRef && repNorm) {
      const nextRepPayload = {
        estado: 'activa' satisfies IdentityRecordStatus,
        tipo_cuenta: 'comercio',
        rol_identidad: 'representante_legal',
        doc_type: repNorm.docType,
        doc_prefix: repNorm.prefix,
        doc_masked: repNorm.masked,
        vinculado_rif_prefix: newIdentityKey.slice(0, 12),
        uid: cleanUid,
        reservation_token: null,
        activated_at: params.db.serverTimestamp(),
        updated_at: params.db.serverTimestamp(),
      };
      if (repSnap?.exists) {
        tx.set(repRef, nextRepPayload);
      } else {
        tx.create(repRef, nextRepPayload);
      }
    }

    // NEVER preserve verified when a merchant updates or resubmits their RIF.
    tx.update(merchantRef, {
      tipo_documento: normalizedDoc.docType,
      rif_cedula: normalizedDoc.normalized,
      ...(normalizedDoc.docType === 'RIF' && nextRepCedula
        ? { cedula_representante: nextRepCedula }
        : {}),
      seniat_status: 'pending',
      fiscal_estado: 'pending',
      fiscal_fuente: 'merchant_resubmission',
      fiscal_referencia: '',
      fiscal_mensaje_comercio:
        'Tu RIF está pendiente de revisión administrativa. Nuestro equipo verificará manualmente la información antes de habilitar las funciones que requieran esta validación.',
      fiscal_fecha_verificacion: null,
      fiscal_verificado_por_uid: null,
      updated_at: params.db.serverTimestamp(),
    });

    if (publicStoreRef && publicSnap?.exists) {
      tx.update(publicStoreRef, {
        tipo_documento: normalizedDoc.docType,
        seniat_status: 'pending',
        fiscal_estado: 'pending',
        updated_at: params.db.serverTimestamp(),
      });
    }

    tx.create(auditRef, {
      audit_id: auditId,
      comercio_uid: cleanUid,
      doc_type: normalizedDoc.docType,
      doc_masked: normalizedDoc.masked,
      rif_protegido: `hmac:${newIdentityKey.slice(0, 24)}`,
      accion: 'merchant_rif_resubmitted',
      estado_anterior: prevStatus,
      estado_nuevo: 'pending',
      fuente: 'merchant_resubmission',
      referencia: '',
      evidencia: docChanged ? 'Comercio actualizó y reenvió documento para revisión.' : 'Comercio reenvió documento para revisión.',
      motivo: 'Reenvío controlado por el comercio; se reinicia a estado pendiente.',
      notas: '',
      verificacion_oficial: false,
      admin_uid: cleanUid,
      admin_email: '',
      admin_rol: 'merchant',
      created_at: params.db.serverTimestamp(),
    });
  });

  return {
    ok: true,
    docType: normalizedDoc.docType,
    normalized: normalizedDoc.normalized,
    fiscalStatus: 'pending',
    auditId,
  };
}
