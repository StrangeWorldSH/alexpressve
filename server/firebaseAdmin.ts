import { getApp, getApps, initializeApp, applicationDefault, cert, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';

export const BOOTSTRAP_SUPER_ADMIN_EMAIL = 'carlosescalonash@gmail.com';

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
let hasAttemptedInit = false;

function hasUsableAdminCredentials(): boolean {
  const gac = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (gac && fs.existsSync(gac)) return true;
  if ((process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim()) return true;
  if ((process.env.FIRESTORE_EMULATOR_HOST || '').trim()) return true;
  if ((process.env.FIREBASE_AUTH_EMULATOR_HOST || '').trim()) return true;
  // Google Cloud / Cloud Run metadata server ADC can work when running on a user-owned GCP project.
  if (process.env.K_SERVICE || process.env.GOOGLE_CLOUD_PROJECT) return true;
  return false;
}

/**
 * Lazily initializes the Firebase Admin SDK singleton.
 * Fails closed (returns null + descriptive error) when IAM/credentials are not configured,
 * without ever falling back to insecure client-side writes or hardcoded credentials.
 */
export function getFirebaseAdmin(): {
  app: App | null;
  db: Firestore | null;
  auth: Auth | null;
  configured: boolean;
  error: string | null;
} {
  if (!hasAttemptedInit) {
    hasAttemptedInit = true;
    if (!ADMIN_PROJECT_ID || ADMIN_PROJECT_ID === 'remixed-project-id') {
      cachedInitError = 'Proyecto Firebase no configurado en firebase-applet-config.json.';
    } else if (!hasUsableAdminCredentials()) {
      cachedInitError =
        'Firebase Admin SDK sin credenciales IAM configuradas (GOOGLE_APPLICATION_CREDENTIALS / ADC). Configura un Secret File de cuenta de servicio en Render.';
    } else {
      try {
        if (getApps().length > 0) {
          cachedApp = getApp();
        } else {
          const inlineJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
          const gacPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
          if (inlineJson) {
            const parsed = JSON.parse(inlineJson);
            cachedApp = initializeApp({
              credential: cert(parsed),
              projectId: ADMIN_PROJECT_ID,
              ...(FIREBASE_APPLET_CONFIG.storageBucket
                ? { storageBucket: FIREBASE_APPLET_CONFIG.storageBucket }
                : {}),
            });
          } else if (gacPath && fs.existsSync(gacPath)) {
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
      }
    }
  }

  return {
    app: cachedApp,
    db: cachedDb,
    auth: cachedAuth,
    configured: Boolean(cachedDb && cachedAuth),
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
