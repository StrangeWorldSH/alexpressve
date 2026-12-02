
import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  setPersistence,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';

import firebaseConfig from '../../firebase-applet-config.json';

// ==================================================
// FIREBASE
// ==================================================

export const FIRESTORE_DATABASE_ID =
  firebaseConfig.firestoreDatabaseId;

if (!FIRESTORE_DATABASE_ID) {
  throw new Error(
    'No se encontró firestoreDatabaseId en firebase-applet-config.json'
  );
}

export const firebaseApp = getApps().length > 0
  ? getApp()
  : initializeApp(firebaseConfig);

export const db = getFirestore(
  firebaseApp,
  FIRESTORE_DATABASE_ID
);

export const auth = getAuth(firebaseApp);

export const functions = getFunctions(
  firebaseApp,
  'us-central1'
);

// La persistencia es conveniente, pero no debe bloquear indefinidamente
// el registro/inicio de sesión si el WebView de Android tarda en inicializarla.
export const persistenceReady = new Promise<void>((resolve) => {
  const timeout = setTimeout(() => {
    console.warn(
      '[Firebase Auth] Persistencia tardó más de 8 segundos; se continúa sin bloquear el acceso.'
    );
    resolve();
  }, 8000);

  setPersistence(auth, browserLocalPersistence)
    .then(() => {
      clearTimeout(timeout);
      resolve();
    })
    .catch((error) => {
      clearTimeout(timeout);
      console.warn(
        '[Firebase Auth] Error activando persistencia local; se continúa:',
        error
      );
      resolve();
    });
});

// ==================================================
// COLECCIONES
// ==================================================

export const COLLECTIONS = {
  MERCHANTS: 'comercios_alexpress',
  PUBLIC_STORES: 'tiendas_publicas',
  PRODUCTS: 'productos_alexpress',
  ORDERS: 'pedidos_alexpress',
  RESERVATIONS: 'reservas_alexpress',
  SECURITY: 'seguridad',
  DEVICES: 'dispositivos',
  VERIFICATION: 'verificacion',
  SUPPORT_CHATS: 'soporte_chats',
  SUPPORT_MESSAGES: 'mensajes',
  AI_QUESTIONS: 'preguntas_ia_alexpress',
  PAYMENT_CONFIG: 'configuracion_alexpress',
  ADMINS: 'admins_alexpress',
} as const;

// ==================================================
// CLOUDINARY
// ==================================================

export const CLOUDINARY_CONFIG = {
  CLOUD_NAME: 'llrgc17y',
  UPLOAD_PRESET: 'AlExpressVE',
} as const;

// ==================================================
// EMAILJS
// ==================================================

export const EMAILJS_CONFIG = {
  PUBLIC_KEY: 'kUMoXPTvNIFpnuekx',
  SERVICE_ID: 'service_tgv65w7',
  TEMPLATE_ID: 'template_m6xtrpp',
} as const;

// ==================================================
// ERRORES FIRESTORE
// ==================================================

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

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const user = auth.currentUser;

  const errorInfo: FirestoreErrorInfo = {
    error: error instanceof Error
      ? error.message
      : String(error),

    operationType,
    path,

    authInfo: {
      userId: user?.uid,
      email: user?.email,
      emailVerified: user?.emailVerified,
      isAnonymous: user?.isAnonymous,
      tenantId: user?.tenantId,

      providerInfo:
        user?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
  };

  console.error(
    '[Firestore Error]',
    JSON.stringify(errorInfo, null, 2)
  );

  throw new Error(JSON.stringify(errorInfo));
}
