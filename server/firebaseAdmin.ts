import { getApp, getApps, initializeApp, cert, type App, type ServiceAccount } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';

export const BOOTSTRAP_SUPER_ADMIN_EMAIL = 'carlosescalonash@gmail.com';
export const DEFAULT_ADMIN_EMAILS = Object.freeze([
  'carlosescalonash@gmail.com',
  'strangeworldsh@gmail.com',
] as const);
export const DEFAULT_SUPER_ADMIN_EMAILS = DEFAULT_ADMIN_EMAILS;
export const DEFAULT_RENDER_SECRET_FILE = '/etc/secrets/firebase-service-account.json';

export type AdminCredentialSource =
  | 'none'
  | 'service_account_file'
  | 'render_secret_file'
  | 'service_account_inline_env'
  | 'emulator'
  | 'adc_unverified';

export type AdminConfigErrorCode =
  | 'missing_credentials'
  | 'invalid_json'
  | 'invalid_service_account'
  | 'project_mismatch'
  | 'file_not_found'
  | 'file_unreadable'
  | 'missing_project_config'
  | 'init_error'
  | null;

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseAppletConfig;
  } catch {
    return {};
  }
}

export const FIREBASE_APPLET_CONFIG = loadFirebaseAppletConfig();

export function resolveAdminProjectId(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FIREBASE_PROJECT_ID || FIREBASE_APPLET_CONFIG.projectId || '').trim();
}

export function resolveAdminDatabaseId(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FIRESTORE_DATABASE_ID || FIREBASE_APPLET_CONFIG.firestoreDatabaseId || '').trim();
}

// Legacy constants kept for backwards compatibility; runtime init uses resolveAdmin* lazily
// so values loaded by dotenv.config() after module import are always respected.
export const ADMIN_PROJECT_ID = resolveAdminProjectId();
export const ADMIN_DATABASE_ID = resolveAdminDatabaseId();

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;
let cachedAuth: Auth | null = null;
let cachedInitError: string | null = null;
let cachedPublicError: string | null = null;
let cachedErrorCode: AdminConfigErrorCode = null;
let cachedCredentialSource: AdminCredentialSource = 'none';
let cachedProjectId = '';
let cachedDatabaseId = '';
let hasAttemptedInit = false;

export interface ServiceAccountValidationResult {
  ok: boolean;
  error?: string;
  errorCode?: Exclude<AdminConfigErrorCode, null>;
  projectId?: string;
  normalized?: ServiceAccount & {
    type?: string;
    project_id: string;
    client_email: string;
    private_key: string;
  };
}

/**
 * Validates that a parsed JSON object is a structurally valid GCP service account key,
 * normalizes escaped newlines in `private_key`, and (when `expectedProjectId` is provided)
 * enforces an exact match with the expected Firebase project ID.
 * Never returns or logs sensitive private key material inside error messages.
 */
export function validateServiceAccountJson(
  raw: unknown,
  expectedProjectId?: string
): ServiceAccountValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      errorCode: 'invalid_service_account',
      error: 'El archivo o variable de cuenta de servicio no es un objeto JSON válido.',
    };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type !== 'service_account') {
    return {
      ok: false,
      errorCode: 'invalid_service_account',
      error: 'El JSON proporcionado debe incluir explícitamente type: "service_account".',
    };
  }
  const projectId = typeof obj.project_id === 'string' ? obj.project_id.trim() : '';
  const clientEmail = typeof obj.client_email === 'string' ? obj.client_email.trim() : '';
  const rawPrivateKey = typeof obj.private_key === 'string' ? obj.private_key.trim() : '';
  const privateKey = rawPrivateKey.includes('\\n')
    ? rawPrivateKey.replace(/\\n/g, '\n')
    : rawPrivateKey;

  const beginMarker = '-----BEGIN PRIVATE KEY-----';
  const endMarker = '-----END PRIVATE KEY-----';
  const beginIdx = privateKey.indexOf(beginMarker);
  const endIdx = privateKey.indexOf(endMarker);
  const keyBody =
    beginIdx >= 0 && endIdx > beginIdx + beginMarker.length
      ? privateKey.slice(beginIdx + beginMarker.length, endIdx).trim()
      : '';

  if (
    !projectId ||
    !clientEmail ||
    !clientEmail.includes('@') ||
    !keyBody
  ) {
    return {
      ok: false,
      errorCode: 'invalid_service_account',
      error: 'La cuenta de servicio carece de project_id, client_email o private_key válidos.',
    };
  }

  const expected = (expectedProjectId || '').trim();
  if (expected && projectId !== expected) {
    return {
      ok: false,
      errorCode: 'project_mismatch',
      error: 'La cuenta de servicio no pertenece al proyecto Firebase esperado.',
    };
  }

  return {
    ok: true,
    projectId,
    normalized: {
      type: 'service_account',
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
      projectId,
      clientEmail,
      privateKey,
    },
  };
}

function parseServiceAccountFile(
  filePath: string,
  expectedProjectId: string
): {
  ok: true;
  parsed: NonNullable<ServiceAccountValidationResult['normalized']>;
} | {
  ok: false;
  errorCode: Exclude<AdminConfigErrorCode, null>;
  error: string;
} {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return {
      ok: false,
      errorCode: 'file_unreadable',
      error: 'No se pudo leer el archivo de cuenta de servicio configurado.',
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      errorCode: 'invalid_json',
      error: 'El archivo de cuenta de servicio no contiene JSON válido.',
    };
  }
  const check = validateServiceAccountJson(parsed, expectedProjectId);
  if (!check.ok || !check.normalized) {
    return {
      ok: false,
      errorCode: check.errorCode || 'invalid_service_account',
      error: check.error || 'Cuenta de servicio inválida.',
    };
  }
  return { ok: true, parsed: check.normalized };
}

function mapPublicErrorForCode(code: AdminConfigErrorCode): string | null {
  switch (code) {
    case null:
      return null;
    case 'missing_credentials':
      return 'Credenciales de Firebase Admin no configuradas en el servidor.';
    case 'invalid_json':
      return 'Las credenciales de Firebase Admin no contienen JSON válido.';
    case 'invalid_service_account':
      return 'Las credenciales de Firebase Admin no corresponden a una cuenta de servicio válida.';
    case 'project_mismatch':
      return 'Las credenciales de Firebase Admin no coinciden con el proyecto Firebase esperado.';
    case 'file_not_found':
      return 'El archivo de credenciales de Firebase Admin no existe en el servidor.';
    case 'file_unreadable':
      return 'El archivo de credenciales de Firebase Admin no es legible por el servidor.';
    case 'missing_project_config':
      return 'Configuración de proyecto Firebase ausente en el servidor.';
    case 'init_error':
    default:
      return 'No se pudo inicializar Firebase Admin SDK en el servidor.';
  }
}

export function detectCredentialCandidate(
  env: NodeJS.ProcessEnv = process.env,
  expectedProjectId = resolveAdminProjectId(env),
  renderSecretFilePath = DEFAULT_RENDER_SECRET_FILE
): {
  source: AdminCredentialSource;
  inlineParsed?: NonNullable<ServiceAccountValidationResult['normalized']>;
  errorCode?: Exclude<AdminConfigErrorCode, null>;
  error?: string;
} {
  // 1) Inline JSON via FIREBASE_SERVICE_ACCOUNT_JSON (never logged or returned)
  const inlineJson = (env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (inlineJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(inlineJson);
    } catch {
      return {
        source: 'none',
        errorCode: 'invalid_json',
        error: 'FIREBASE_SERVICE_ACCOUNT_JSON no contiene JSON válido.',
      };
    }
    const check = validateServiceAccountJson(parsed, expectedProjectId);
    if (!check.ok || !check.normalized) {
      return {
        source: 'none',
        errorCode: check.errorCode || 'invalid_service_account',
        error: check.error || 'FIREBASE_SERVICE_ACCOUNT_JSON inválido.',
      };
    }
    return { source: 'service_account_inline_env', inlineParsed: check.normalized };
  }

  // 2) Explicit file path via GOOGLE_APPLICATION_CREDENTIALS (e.g. Render Secret File)
  const gacPath = (env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (gacPath) {
    if (!fs.existsSync(gacPath)) {
      return {
        source: 'none',
        errorCode: 'file_not_found',
        error: 'GOOGLE_APPLICATION_CREDENTIALS apunta a un archivo inexistente o no accesible.',
      };
    }
    const loaded = parseServiceAccountFile(gacPath, expectedProjectId);
    if (!loaded.ok) {
      return {
        source: 'none',
        errorCode: loaded.errorCode,
        error: loaded.error,
      };
    }
    return { source: 'service_account_file', inlineParsed: loaded.parsed };
  }

  // 3) Standard Render Secret File auto-discovery (/etc/secrets/firebase-service-account.json)
  if (renderSecretFilePath && fs.existsSync(renderSecretFilePath)) {
    const loaded = parseServiceAccountFile(renderSecretFilePath, expectedProjectId);
    if (!loaded.ok) {
      return {
        source: 'none',
        errorCode: loaded.errorCode,
        error: loaded.error,
      };
    }
    return { source: 'render_secret_file', inlineParsed: loaded.parsed };
  }

  // 4) Local Firebase Emulator Suite
  if ((env.FIRESTORE_EMULATOR_HOST || '').trim() || (env.FIREBASE_AUTH_EMULATOR_HOST || '').trim()) {
    return { source: 'emulator' };
  }

  // 5) Explicit opt-in ADC (never inferred silently from K_SERVICE or GOOGLE_CLOUD_PROJECT)
  if (env.FIREBASE_ADMIN_USE_ADC === 'true') {
    return { source: 'adc_unverified' };
  }

  return {
    source: 'none',
    errorCode: 'missing_credentials',
    error:
      'Firebase Admin SDK sin credenciales verificables. Configura GOOGLE_APPLICATION_CREDENTIALS apuntando a un Secret File en Render (o monta /etc/secrets/firebase-service-account.json, o define FIREBASE_SERVICE_ACCOUNT_JSON).',
  };
}

export function resetFirebaseAdminForTests(): void {
  cachedApp = null;
  cachedDb = null;
  cachedAuth = null;
  cachedInitError = null;
  cachedPublicError = null;
  cachedErrorCode = null;
  cachedCredentialSource = 'none';
  cachedProjectId = '';
  cachedDatabaseId = '';
  hasAttemptedInit = false;
}

export interface FirebaseAdminReadinessState {
  app?: App | null;
  configured: boolean;
  projectMatched: boolean;
  databaseConfigured: boolean;
  db: Firestore | null;
  auth: Auth | null;
  expectedProjectId?: string;
}

/**
 * Single authoritative readiness gate shared by status diagnostics and ALL protected
 * backend routes that rely on Firebase Admin SDK (Firestore + Auth).
 */
export function isFirebaseAdminReady(state: FirebaseAdminReadinessState): boolean {
  const expectedProject = (
    state.expectedProjectId ??
    FIREBASE_APPLET_CONFIG.projectId ??
    ''
  ).trim();
  const appProjectId = (state.app?.options?.projectId || '').trim();
  return Boolean(
    state.configured &&
      state.projectMatched &&
      state.databaseConfigured &&
      state.db &&
      state.auth &&
      state.app &&
      expectedProject &&
      appProjectId === expectedProject
  );
}

/**
 * Lazily initializes the Firebase Admin SDK singleton.
 * Fails closed (returns null + descriptive non-secret errorCode) when explicit credentials
 * are missing, malformed, or belong to a different Firebase project.
 * Never falls back to insecure client-side writes or hardcoded credentials.
 */
export function getFirebaseAdmin(): {
  app: App | null;
  db: Firestore | null;
  auth: Auth | null;
  configured: boolean;
  ready: boolean;
  credentialSource: AdminCredentialSource;
  projectId: string;
  databaseId: string;
  projectMatched: boolean;
  databaseConfigured: boolean;
  iamVerified: boolean;
  errorCode: AdminConfigErrorCode;
  error: string | null;
  publicError: string | null;
} {
  if (!hasAttemptedInit) {
    hasAttemptedInit = true;
    const targetProjectId = resolveAdminProjectId(process.env);
    const targetDatabaseId = resolveAdminDatabaseId(process.env);
    cachedProjectId = targetProjectId;
    cachedDatabaseId = targetDatabaseId;

    if (!targetProjectId || targetProjectId === 'remixed-project-id') {
      cachedErrorCode = 'missing_project_config';
      cachedInitError = 'Proyecto Firebase no configurado en FIREBASE_PROJECT_ID ni firebase-applet-config.json.';
      cachedPublicError = mapPublicErrorForCode(cachedErrorCode);
    } else {
      const candidate = detectCredentialCandidate(process.env, targetProjectId);
      cachedCredentialSource = candidate.source;
      if (candidate.source === 'none') {
        cachedErrorCode = candidate.errorCode || 'missing_credentials';
        cachedInitError =
          candidate.error ||
          'Firebase Admin SDK sin credenciales configuradas.';
        cachedPublicError = mapPublicErrorForCode(cachedErrorCode);
      } else {
        try {
          if (getApps().length > 0) {
            const existing = getApp();
            const existingProjectId = (existing.options.projectId || '').trim();
            if (!existingProjectId || existingProjectId !== targetProjectId) {
              cachedErrorCode = 'project_mismatch';
              cachedInitError = 'La instancia previa de Firebase Admin no define un projectId coincidente.';
              cachedPublicError = mapPublicErrorForCode(cachedErrorCode);
              cachedCredentialSource = 'none';
            } else {
              cachedApp = existing;
            }
          } else if (
            (candidate.source === 'service_account_inline_env' ||
              candidate.source === 'service_account_file' ||
              candidate.source === 'render_secret_file') &&
            candidate.inlineParsed
          ) {
            cachedApp = initializeApp({
              credential: cert(candidate.inlineParsed),
              projectId: targetProjectId,
              ...(FIREBASE_APPLET_CONFIG.storageBucket
                ? { storageBucket: FIREBASE_APPLET_CONFIG.storageBucket }
                : {}),
            });
          } else {
            cachedApp = initializeApp({
              projectId: targetProjectId,
              ...(FIREBASE_APPLET_CONFIG.storageBucket
                ? { storageBucket: FIREBASE_APPLET_CONFIG.storageBucket }
                : {}),
            });
          }

          if (cachedApp) {
            cachedDb =
              targetDatabaseId && targetDatabaseId !== '(default)'
                ? getFirestore(cachedApp, targetDatabaseId)
                : getFirestore(cachedApp);
            cachedAuth = getAuth(cachedApp);
            cachedErrorCode = null;
            cachedInitError = null;
            cachedPublicError = null;
          }
        } catch {
          // Never include raw SDK error messages that might echo credentials or private paths.
          cachedErrorCode = 'init_error';
          cachedInitError = 'No se pudo inicializar Firebase Admin SDK con las credenciales proporcionadas.';
          cachedPublicError = mapPublicErrorForCode(cachedErrorCode);
          cachedApp = null;
          cachedDb = null;
          cachedAuth = null;
          cachedCredentialSource = 'none';
        }
      }
    }
  }

  const configured = Boolean(cachedDb && cachedAuth);
  const expectedProject = (FIREBASE_APPLET_CONFIG.projectId || '').trim();
  const appProjectId = (cachedApp?.options.projectId || '').trim();
  const projectMatched = Boolean(
    configured &&
      expectedProject &&
      cachedProjectId &&
      appProjectId &&
      cachedProjectId === expectedProject &&
      appProjectId === expectedProject
  );
  const databaseConfigured = Boolean(cachedDatabaseId && cachedDatabaseId !== '(default)');
  const ready = isFirebaseAdminReady({
    app: cachedApp,
    configured,
    projectMatched,
    databaseConfigured,
    db: cachedDb,
    auth: cachedAuth,
    expectedProjectId: expectedProject,
  });

  return {
    app: cachedApp,
    db: cachedDb,
    auth: cachedAuth,
    configured,
    ready,
    credentialSource: cachedCredentialSource,
    projectId: cachedProjectId,
    databaseId: cachedDatabaseId,
    projectMatched,
    databaseConfigured,
    iamVerified: false, // Always false until a live authenticated operation succeeds at runtime.
    errorCode: cachedErrorCode,
    error: cachedInitError,
    publicError: cachedPublicError,
  };
}

const FIREBASE_UID_RE = /^[a-zA-Z0-9_-]{6,128}$/;

export const OFFICIAL_SUPER_ADMIN_ENV_MAP = Object.freeze({
  'carlosescalonash@gmail.com': 'SUPER_ADMIN_UID_CARLOS',
  'strangeworldsh@gmail.com': 'SUPER_ADMIN_UID_STRANGE',
} as const);

export function isValidFirebaseUid(uid: unknown): uid is string {
  return typeof uid === 'string' && FIREBASE_UID_RE.test(uid.trim());
}

export function isDefaultSuperAdminEmail(email: string | null | undefined): boolean {
  if (typeof email !== 'string') return false;
  return DEFAULT_SUPER_ADMIN_EMAILS.includes(
    email.trim().toLowerCase() as (typeof DEFAULT_SUPER_ADMIN_EMAILS)[number]
  );
}

/** Normalize an authenticated Firebase email before using it as an admin-directory key. */
export function normalizeAdminEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export interface AdminDirectoryAuthorization {
  email: string;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  role: 'admin' | 'super_admin' | null;
  displayName: string;
}

/**
 * Resolve authorization from the server-side admin directory.
 * The two official accounts are permanent super administrators by exact email.
 * Every other administrator must have an active, matching admins_alexpress/{email}
 * document with role "admin". A Firestore document can never grant super_admin.
 */
export async function resolveAdminDirectoryAuthorization(
  db: Firestore,
  emailValue: unknown
): Promise<AdminDirectoryAuthorization> {
  const email = normalizeAdminEmail(emailValue);
  const official = isDefaultSuperAdminEmail(email);
  if (!email) {
    return {
      email: '',
      isAdmin: false,
      isSuperAdmin: false,
      role: null,
      displayName: '',
    };
  }

  if (official) {
    return {
      email,
      isAdmin: true,
      isSuperAdmin: true,
      role: 'super_admin',
      displayName: '',
    };
  }

  try {
    const snapshot = await db.collection('admins_alexpress').doc(email).get();
    if (!snapshot.exists) {
      return {
        email,
        isAdmin: false,
        isSuperAdmin: false,
        role: null,
        displayName: '',
      };
    }

    const data = snapshot.data() || {};
    const active = data.activo === true;
    const matchingEmail = normalizeAdminEmail(data.email) === email;
    const validRole = data.rol === 'admin';
    const isAdmin = active && matchingEmail && validRole;

    return {
      email,
      isAdmin,
      isSuperAdmin: false,
      role: isAdmin ? 'admin' : null,
      displayName: isAdmin && typeof data.nombre === 'string' ? data.nombre.trim().slice(0, 100) : '',
    };
  } catch {
    // Authorization must fail closed if the directory cannot be read.
    return {
      email,
      isAdmin: false,
      isSuperAdmin: false,
      role: null,
      displayName: '',
    };
  }
}

/**
 * Reads the server-configured permanent Firebase Auth UIDs for the two official
 * super-admin accounts. Missing, empty, or malformed values resolve to null
 * (fail-closed: email alone NEVER grants privileges).
 */
export function getAuthorizedSuperAdminUids(
  env: Record<string, string | undefined> = process.env
): Record<(typeof DEFAULT_SUPER_ADMIN_EMAILS)[number], string | null> {
  const result = {} as Record<(typeof DEFAULT_SUPER_ADMIN_EMAILS)[number], string | null>;
  for (const email of DEFAULT_SUPER_ADMIN_EMAILS) {
    const envName = OFFICIAL_SUPER_ADMIN_ENV_MAP[email];
    const raw = env[envName];
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    result[email] = isValidFirebaseUid(trimmed) ? trimmed : null;
  }
  return result;
}

export type OfficialSuperAdminCheckResult =
  | 'matched'
  | 'uid_not_configured'
  | 'uid_mismatch'
  | 'not_official';

/**
 * Strictly validates an official super-admin identity by pairing the exact
 * email with its server-configured permanent Firebase Auth UID.
 * Does NOT require `emailVerified`.
 */
export function diagnoseOfficialSuperAdmin(
  uid: string | null | undefined,
  email: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): OfficialSuperAdminCheckResult {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanUid = typeof uid === 'string' ? uid.trim() : '';
  const configured = getAuthorizedSuperAdminUids(env);

  if (isDefaultSuperAdminEmail(normalizedEmail)) {
    const expectedUid = configured[normalizedEmail as (typeof DEFAULT_SUPER_ADMIN_EMAILS)[number]];
    if (!expectedUid) return 'uid_not_configured';
    if (!cleanUid || cleanUid !== expectedUid) return 'uid_mismatch';
    return 'matched';
  }

  // Reverse check: reject if a caller uses a configured official UID with an unexpected email.
  if (cleanUid) {
    for (const officialEmail of DEFAULT_SUPER_ADMIN_EMAILS) {
      if (configured[officialEmail] && configured[officialEmail] === cleanUid) {
        return 'uid_mismatch';
      }
    }
  }

  return 'not_official';
}

export function isOfficialSuperAdminIdentity(
  uid: string | null | undefined,
  email: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  return diagnoseOfficialSuperAdmin(uid, email, env) === 'matched';
}

export function isAdminClaimOrBootstrap(
  claims: {
    uid?: string;
    admin?: unknown;
    role?: unknown;
    email?: string;
    emailVerified?: boolean;
    officialSuperAdmin?: unknown;
    official_super_admin?: unknown;
  },
  env: Record<string, string | undefined> = process.env
): boolean {
  const diag = diagnoseOfficialSuperAdmin(claims.uid, claims.email, env);
  if (diag === 'matched') {
    // Official permanent UID + exact email: authorized as super_admin regardless of emailVerified.
    return true;
  }
  if (diag === 'uid_not_configured' || diag === 'uid_mismatch') {
    // Fail closed: never allow email-only fallback or mismatched UID for official accounts.
    return false;
  }

  // Block any forged or misassigned official_super_admin claim on a non-matching UID/email.
  if (claims.officialSuperAdmin === true || claims.official_super_admin === true) {
    return false;
  }

  // Regular administrators keep their existing authorization rule (verified email + admin claim).
  return claims.admin === true && claims.emailVerified === true;
}

export function isSuperAdminClaimOrBootstrap(
  claims: {
    uid?: string;
    admin?: unknown;
    role?: unknown;
    email?: string;
    emailVerified?: boolean;
    officialSuperAdmin?: unknown;
    official_super_admin?: unknown;
  },
  env: Record<string, string | undefined> = process.env
): boolean {
  const diag = diagnoseOfficialSuperAdmin(claims.uid, claims.email, env);
  if (diag === 'matched') {
    // Official permanent UID + exact email: permanent super_admin regardless of emailVerified.
    return true;
  }
  if (diag === 'uid_not_configured' || diag === 'uid_mismatch') {
    return false;
  }

  if (claims.officialSuperAdmin === true || claims.official_super_admin === true) {
    return false;
  }

  return (
    claims.admin === true &&
    claims.emailVerified === true &&
    claims.role === 'super_admin'
  );
}
