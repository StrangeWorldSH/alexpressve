import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, setPersistence } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';
import firebaseConfig from '../../firebase-applet-config.json';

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

export const firebaseApp = initializeApp(firebaseConfig);
export const db = getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(firebaseApp);
export const functions = getFunctions(firebaseApp, 'us-central1');

export const persistenceReady = setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn('No se pudo activar la persistencia local de Firebase Auth:', err);
});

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
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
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
