import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  indexedDBLocalPersistence,
  inMemoryPersistence,
  setPersistence,
} from 'firebase/auth';
import { doc, getDocFromServer, initializeFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

export const COLLECTIONS = {
  ADMINS: 'admins_alexpress',
  ADMINISTRADORES: 'administradores',
  BUYERS: 'compradores_alexpress',
  BUYER_IDENTIFIERS: 'identificadores_compradores',
  BIOMETRICS: 'biometria_verificaciones',
  MERCHANTS: 'comercios_alexpress',
  ACCOUNT_REQUESTS: 'solicitudes_cuentas',
  MERCHANT_VERIFICATIONS: 'verificaciones_rif_comercios',
  PUBLIC_STORES: 'tiendas_publicas',
  CATEGORIES: 'categorias_alexpress',
  PRODUCTS: 'productos_alexpress',
  MASTER_PURCHASES: 'compras_generales',
  SUBORDERS: 'subpedidos_alexpress',
  LEGACY_ORDERS: 'pedidos_alexpress',
  PAYOUTS: 'liquidaciones_tiendas',
  REFUNDS: 'reembolsos_alexpress',
  REVIEWS: 'resenas_alexpress',
  ACCOUNTING_RECORDS: 'registros_contables',
  NOTIFICATIONS: 'notificaciones_alexpress',
  AUDIT_LOGS: 'audit_logs',
  CONFIG: 'configuracion_alexpress',
  SECURITY: 'seguridad',
  DEVICES: 'dispositivos',
  VERIFICATION: 'verificacion',
  SUPPORT_CHATS: 'soporte_chats',
  SUPPORT_MESSAGES: 'mensajes',
  TICKETS: 'tickets_soporte',
  TICKET_REPLIES: 'respuestas',
  AI_QUESTIONS: 'preguntas_ia_alexpress',
  DESPENSA_SALES: 'ventas_despensa',
  DELIVERY_PROOFS: 'evidencias_entrega',
  STORE_CHATS: 'mensajes_tiendas',
  STORE_CHAT_MESSAGES: 'mensajes',
  USER_SECURITY_PINS: 'seguridad_pin_usuarios',
  PIN_RECOVERY_REQUESTS: 'seguridad_pin_recuperacion',
  PIN_RECOVERY_MESSAGES: 'mensajes',
  RAFFLES: 'rifas_alexpress',
  RAFFLE_ENTRIES: 'participaciones',
  FAVORITES: 'favoritos_compradores',
  BLOCKED_IPS: 'seguridad_ips_bloqueadas',
  ANTIFRAUD_ALERTS: 'alertas_antifraude',
} as const;

export const CLOUDINARY_CONFIG = {
  CLOUD_NAME: 'llrgc17y',
  UPLOAD_PRESET: 'AlExpressVE',
} as const;

export const EMAILJS_CONFIG = {
  PUBLIC_KEY: 'kUMoXPTvNIFpnuekx',
  SERVICE_ID: 'service_tgv65w7',
  TEMPLATE_ID: 'template_m6xtrpp',
} as const;

export const FIREBASE_PUBLIC_CONFIG = {
  projectId: String(firebaseConfig.projectId || ''),
  appId: String(firebaseConfig.appId || ''),
  apiKey: String(firebaseConfig.apiKey || ''),
  authDomain: String(firebaseConfig.authDomain || ''),
  firestoreDatabaseId: String(firebaseConfig.firestoreDatabaseId || ''),
  storageBucket: String(firebaseConfig.storageBucket || ''),
} as const;

function detectAndroidOrWebViewRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const { protocol, hostname } = window.location;
  if (
    protocol === 'capacitor:' ||
    protocol === 'file:' ||
    protocol === 'ionic:' ||
    protocol === 'content:' ||
    protocol === 'app:'
  ) {
    return true;
  }
  if (hostname === 'appassets.androidplatform.net') {
    return true;
  }
  if (/;\s*wv\)|FreeWebToApk|Capacitor/i.test(ua)) {
    return true;
  }
  if (/Android/i.test(ua) && hostname === 'localhost') {
    return true;
  }
  return false;
}

export const isAndroidOrWebViewRuntime = detectAndroidOrWebViewRuntime();

export const firebaseApp = initializeApp(firebaseConfig);
// Note: experimentalForceLongPolling and experimentalAutoDetectLongPolling are mutually exclusive in Firebase v13.
export const db = initializeFirestore(
  firebaseApp,
  isAndroidOrWebViewRuntime
    ? { experimentalForceLongPolling: true }
    : { experimentalAutoDetectLongPolling: true },
  firebaseConfig.firestoreDatabaseId
);
export const auth = getAuth(firebaseApp);
export const storage = getStorage(firebaseApp);
export const functions = getFunctions(firebaseApp, 'us-central1');

async function initAuthPersistence(): Promise<void> {
  const strategies = [
    indexedDBLocalPersistence,
    browserLocalPersistence,
    browserSessionPersistence,
    inMemoryPersistence,
  ];
  for (const strategy of strategies) {
    try {
      await setPersistence(auth, strategy);
      return;
    } catch {
      // Try next persistence storage compatible with the current WebView
    }
  }
}

export const persistenceReady = initAuthPersistence();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function buildFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): Error {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  const json = JSON.stringify(errInfo);
  console.error('Firestore Error: ', json);
  return new Error(json);
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  throw buildFirestoreError(error, operationType, path);
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();
