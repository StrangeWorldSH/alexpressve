import { getApp, getApps, initializeApp, applicationDefault, cert, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';

export const BOOTSTRAP_SUPER_ADMIN_EMAIL = 'carlosescalonash@gmail.com';

export type AdminCredentialSource =
  | 'none'
  | 'service_account_file'
  | 'service_account_inline_env'
  | 'emulator'
  | 'adc_unverified';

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
export const ADMIN_PROJECT_ID =
  (process.env.FIREBASE_PROJECT_ID || FIREBASE_APPLET_CONFIG.projectId || '').trim();
export const ADMIN_DATABASE_ID =
  (process.env.FIRESTORE_DATABASE_ID || FIREBASE_APPLET_CONFIG.firestoreDatabaseId || '').trim();

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;
let cachedAuth: Auth | null = null;
let cachedInitError: string | null = null;
let cachedCredentialSource: AdminCredentialSource = 'none';
let hasAttemptedInit = false;

export interface ServiceAccountValidationResult {
  ok: boolean;
  error?: string;
  projectId?: string;
}

/**
 * Validates that a parsed JSON object looks like a real GCP service account key
 * without ever returning or logging sensitive key material.
 */
export function validateServiceAccountJson(raw: unknown): ServiceAccountValidationResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'El archivo/variable de cuenta de servicio no es un objeto JSON válido.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type && obj.type !== 'service_account') {
    return { ok: false, error: 'El JSON proporcionado no es de tipo "service_account".' };
  }
  const projectId = typeof obj.project_id === 'string' ? obj.project_id.trim() : '';
  const clientEmail = typeof obj.client_email === 'string' ? obj.client_email.trim() : '';
  const privateKey = typeof obj.private_key === 'string' ? obj.private_key.trim() : '';
  if (!projectId || !clientEmail || !clientEmail.includes('@') || !privateKey.includes('BEGIN PRIVATE KEY')) {
    return {
      ok: false,
      error: 'La cuenta de servicio carece de project_id, client_email o private_key válidos.',
    };
  }
  return { ok: true, projectId };
}

function detectCredentialCandidate(): {
  source: AdminCredentialSource;
  inlineParsed?: Record<string, unknown>;
  gacPath?: string;
  error?: string;
} {
  const inlineJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (inlineJson) {
    try {
      const parsed = JSON.parse(inlineJson) as Record<string, unknown>;
      const check = validateServiceAccountJson(parsed);
      if (!check.ok) {
        return { source: 'none', error: check.error };
      }
      return { source: 'service_account_inline_env', inlineParsed: parsed };
    } catch {
      return {
        source: 'none',
        error: 'FIREBASE_SERVICE_ACCOUNT_JSON no contiene JSON válido.',
      };
    }
  }

  const gacPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (gacPath) {
    if (!fs.existsSync(gacPath)) {
      return {
        source: 'none',
        error: 'GOOGLE_APPLICATION_CREDENTIALS apunta a un archivo inexistente o no accesible.',
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(gacPath, 'utf8')) as Record<string, unknown>;
      const check = validateServiceAccountJson(parsed);
      if (!check.ok) {
        return { source: 'none', error: check.error };
      }
      return { source: 'service_account_file', gacPath };
    } catch {
      return {
        source: 'none',
        error: 'El archivo en GOOGLE_APPLICATION_CREDENTIALS no se pudo leer como JSON de cuenta de servicio.',
      };
    }
  }

  if ((process.env.FIRESTORE_EMULATOR_HOST || '').trim() || (process.env.FIREBASE_AUTH_EMULATOR_HOST || '').trim()) {
    return { source: 'emulator' };
  }

  // Note: env vars like K_SERVICE or GOOGLE_CLOUD_PROJECT do NOT prove IAM permissions
  // to access the target Firebase project. We fail closed unless explicit credentials are mounted
  // or the operator explicitly opts into ADC via FIREBASE_ADMIN_USE_ADC=true.
  if (process.env.FIREBASE_ADMIN_USE_ADC === 'true') {
    return { source: 'adc_unverified' };
  }

  return {
    source: 'none',
    error:
      'Firebase Admin SDK sin credenciales IAM verificables. Configura GOOGLE_APPLICATION_CREDENTIALS como Secret File en Render (no se asume permiso por K_SERVICE o GOOGLE_CLOUD_PROJECT).',
  };
}

/**
 * Lazily initializes the Firebase Admin SDK singleton.
 * Fails closed (returns null + descriptive error) when explicit credentials are not configured,
 * without ever falling back to insecure client-side writes or hardcoded credentials.
 * NOTE: Passing structural validation does NOT verify live IAM roles remotely.
 */
export function getFirebaseAdmin(): {
  app: App | null;
  db: Firestore | null;
  auth: Auth | null;
  configured: boolean;
  credentialSource: AdminCredentialSource;
  iamVerified: boolean;
  error: string | null;
} {
  if (!hasAttemptedInit) {
    hasAttemptedInit = true;
    if (!ADMIN_PROJECT_ID || ADMIN_PROJECT_ID === 'remixed-project-id') {
      cachedInitError = 'Proyecto Firebase no configurado en firebase-applet-config.json.';
    } else {
      const candidate = detectCredentialCandidate();
      cachedCredentialSource = candidate.source;
      if (candidate.source === 'none') {
        cachedInitError =
          candidate.error ||
          'Firebase Admin SDK sin credenciales IAM configuradas (GOOGLE_APPLICATION_CREDENTIALS).';
      } else {
        try {
          if (getApps().length > 0) {
            cachedApp = getApp();
          } else if (candidate.source === 'service_account_inline_env' && candidate.inlineParsed) {
            cachedApp = initializeApp({
              credential: cert(candidate.inlineParsed),
              projectId: ADMIN_PROJECT_ID,
              ...(FIREBASE_APPLET_CONFIG.storageBucket
                ? { storageBucket: FIREBASE_APPLET_CONFIG.storageBucket }
                : {}),
            });
          } else if (candidate.source === 'service_account_file') {
            cachedApp = initializeApp({
              credential: applicationDefault(),
              projectId: ADMIN_PROJECT_ID,
              ...(FIREBASE_APPLET_CONFIG.storageBucket
                ? { storageBucket: FIREBASE_APPLET_CONFIG.storageBucket }
                : {}),
            });
          } else {
            cachedApp = initializeApp({
              projectId: ADMIN_PROJECT_ID,
              ...(FIREBASE_APPLET_CONFIG.storageBucket
                ? { storageBucket: FIREBASE_APPLET_CONFIG.storageBucket }
                : {}),
            });
          }
          cachedDb =
            ADMIN_DATABASE_ID && ADMIN_DATABASE_ID !== '(default)'
              ? getFirestore(cachedApp, ADMIN_DATABASE_ID)
              : getFirestore(cachedApp);
          cachedAuth = getAuth(cachedApp);
        } catch (err) {
          cachedInitError =
            err instanceof Error
              ? `No se pudo inicializar Firebase Admin SDK: ${err.message}`
              : 'No se pudo inicializar Firebase Admin SDK.';
          cachedApp = null;
          cachedDb = null;
          cachedAuth = null;
          cachedCredentialSource = 'none';
        }
      }
    }
  }

  return {
    app: cachedApp,
    db: cachedDb,
    auth: cachedAuth,
    configured: Boolean(cachedDb && cachedAuth),
    credentialSource: cachedCredentialSource,
    iamVerified: false, // Always false until an authenticated probe/operation succeeds in runtime.
    error: cachedInitError,
  };
}

export function isAdminClaimOrBootstrap(claims: {
  admin?: unknown;
  email?: string;
  emailVerified?: boolean;
}): boolean {
  if (claims.admin === true) return true;
  if (
    typeof claims.email === 'string' &&
    claims.email.toLowerCase() === BOOTSTRAP_SUPER_ADMIN_EMAIL &&
    claims.emailVerified === true
  ) {
    return true;
  }
  return false;
}
