
import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  setPersistence,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';

import firebaseConfig from '../../firebase-applet-config.json';

// --------------------------------------------------
// CONFIGURACIÓN DE FIREBASE
// --------------------------------------------------

const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;

if (!FIRESTORE_DATABASE_ID) {
  throw new Error(
    'No se encontró firestoreDatabaseId en firebase-applet-config.json.'
  );
}

// Reutiliza la aplicación si ya fue inicializada.
export const firebaseApp =
  getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Conecta Firestore a la base de datos personalizada.
export const db = getFirestore(
  firebaseApp,
  FIRESTORE_DATABASE_ID
);

// Firebase Authentication.
export const auth = getAuth(firebaseApp);

// Cloud Functions.
export const functions = getFunctions(
  firebaseApp,
  'us-central1'
);

// Persistencia de sesión.
export const persistenceReady = setPersistence(
  auth,
  browserLocalPersistence
).catch((error) => {
  console.warn(
    'No se pudo activar la persistencia local de Firebase Auth:',
    error
  );
});

// --------------------------------------------------
// COLECCIONES DE AL EXPRESS
// --------------------------------------------------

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
} as const;

// --------------------------------------------------
// CLOUDINARY
// --------------------------------------------------

export const CLOUDINARY_CONFIG = {
  CLOUD_NAME: 'llrgc17y',
  UPLOAD_PRESET: 'AlExpressVE',
} as const;

// --------------------------------------------------
// EMAILJS
// --------------------------------------------------

export const EMAILJS_CONFIG = {
  PUBLIC_KEY: 'kUMoXPTvNIFpnuekx',
  SERVICE_ID: 'service_tgv65w7',
  TEMPLATE_ID: 'template_m6xtrpp',
} as const;

// --------------------------------------------------
// ERRORES DE FIRESTORE
// --------------------------------------------------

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
  const currentUser = auth.currentUser;

  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),

    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,

      providerInfo:
        currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },

    operationType,
    path,
  };

  console.error(
    'Firestore Error:',
    JSON.stringify(errInfo, null, 2)
  );

  throw new Error(JSON.stringify(errInfo));
}
