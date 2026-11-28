import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, setPersistence } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';

const firebaseConfig = {
  apiKey: "AIzaSyAHQaVRr2aTnhCY4tRcLsfgbHAGC8XFQ98",
  authDomain: "marketplaceomnicanal.firebaseapp.com",
  projectId: "marketplaceomnicanal",
  storageBucket: "marketplaceomnicanal.firebasestorage.app",
  messagingSenderId: "584833272263",
  appId: "1:584833272263:web:1752f8c16148f66893b1e2"
};

export const COLLECTIONS = {
  MERCHANTS: 'comercios_alexpress',
  PRODUCTS: 'productos_alexpress',
  ORDERS: 'pedidos_alexpress',
  SECURITY: 'seguridad',
  DEVICES: 'dispositivos',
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
export const db = getFirestore(firebaseApp);
export const auth = getAuth(firebaseApp);
export const functions = getFunctions(firebaseApp, 'us-central1');

export const persistenceReady = setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn('No se pudo activar la persistencia local de Firebase Auth:', err);
});
