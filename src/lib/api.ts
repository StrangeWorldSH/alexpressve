import emailjs from '@emailjs/browser';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getRedirectResult,
  linkWithCredential,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateEmail,
  updatePassword,
  updateProfile as updateAuthProfile,
  verifyBeforeUpdateEmail,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import {
  CLOUDINARY_CONFIG,
  COLLECTIONS,
  EMAILJS_CONFIG,
  OperationType,
  auth,
  db,
  functions,
  handleFirestoreError,
  persistenceReady,
} from './firebase';
import { detectDeviceContext } from './device';
import { isInsideVenezuela } from './venezuela';
import type {
  AiQuestionLog,
  DeviceRecord,
  DocType,
  ExchangeRateInfo,
  GeoAddressAnalysis,
  GeoCheckResult,
  GoogleImageOption,
  HelpAssistantResponse,
  HelpChatMessage,
  IdentityVerificationResult,
  MerchantAccount,
  Order,
  OrderStatus,
  Product,
  ProductModerationResult,
  PublicStoreDirectoryItem,
  PublicStorePreview,
  Reservation,
  ReservationStatus,
  SeniatVerificationResult,
  StoreLocation,
  SupportChatMessage,
  SupportChatSession,
  SupportChatStatus,
} from '../types';

emailjs.init({ publicKey: EMAILJS_CONFIG.PUBLIC_KEY });

export function withTimeout<T>(promise: Promise<T>, operation: string, ms = 25000): Promise<T> {
  let timer: number | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      reject(new Error(`TIEMPO_AGOTADO:${operation}`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== undefined) window.clearTimeout(timer);
  });
}

function isPermissionDenied(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  return code === 'permission-denied' || code === 'firestore/permission-denied';
}

function bytesToBase64(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function base64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function deriveAesKey(password: string, salt: Uint8Array) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: 210000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function hashSecretKey(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(secret.trim().toUpperCase())
  );
  return bytesToHex(digest);
}

async function createEncryptedSecretKey(password: string) {
  const random = crypto.getRandomValues(new Uint8Array(24));
  const hex = bytesToHex(random);
  const secret = `AEV-${hex.slice(0, 8)}-${hex.slice(8, 16)}-${hex.slice(16, 24)}-${hex.slice(
    24,
    32
  )}-${hex.slice(32, 48)}`.toUpperCase();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(secret)
  );
  const secret_key_hash = await hashSecretKey(secret);
  return {
    secret,
    publicFields: {
      secret_key_hash,
      secret_key_version: 1,
    },
    privateFields: {
      secret_key_ciphertext: bytesToBase64(cipher),
      secret_key_salt: bytesToBase64(salt),
      secret_key_iv: bytesToBase64(iv),
      secret_key_version: 1,
      updated_at: serverTimestamp(),
    },
  };
}

async function decryptSecretKey(
  data: Record<string, unknown>,
  password: string
): Promise<string | null> {
  const ct = data.secret_key_ciphertext;
  const salt = data.secret_key_salt;
  const iv = data.secret_key_iv;
  if (typeof ct !== 'string' || typeof salt !== 'string' || typeof iv !== 'string') return null;
  const key = await deriveAesKey(password, base64ToBytes(salt));
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(iv) as BufferSource },
    key,
    base64ToBytes(ct) as BufferSource
  );
  return new TextDecoder().decode(plain);
}

export function normalizePhoneVE(value: string): string | null {
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('58')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return /^(412|414|424|416|426|422|2\d{2})\d{7}$/.test(digits) ? `+58${digits}` : null;
}

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 52) || 'tienda'
  );
}

function toIsoDate(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? new Date().toISOString() : val.toISOString();
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return new Date(val).toISOString();
  }
  if (typeof val === 'object' && val !== null) {
    const ts = val as {
      toDate?: () => Date;
      toMillis?: () => number;
      seconds?: number;
      nanoseconds?: number;
    };
    try {
      if (typeof ts.toDate === 'function') {
        return ts.toDate().toISOString();
      }
      if (typeof ts.toMillis === 'function') {
        return new Date(ts.toMillis()).toISOString();
      }
      if (typeof ts.seconds === 'number' && Number.isFinite(ts.seconds)) {
        const ms = ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1_000_000);
        return new Date(ms).toISOString();
      }
    } catch {
      // Fallback to current timestamp if Firestore Timestamp object is malformed
    }
  }
  return new Date().toISOString();
}

export function mapFirebaseError(error: unknown): string {
  const err = error as { code?: string; message?: string };
  if (err?.message?.startsWith('TIEMPO_AGOTADO:')) {
    const op = err.message.split(':').slice(1).join(':');
    return `Firebase tardó demasiado al ${op}. Revisa tu conexión o las reglas de Firestore e inténtalo de nuevo.`;
  }
  if (err?.message?.startsWith('{"error":')) {
    try {
      const parsed = JSON.parse(err.message) as { operationType?: string; path?: string; error?: string };
      return `Permiso denegado en Firestore (${parsed.operationType || 'write'} ${parsed.path || ''}): ${parsed.error || 'revisa las reglas de seguridad.'}`;
    } catch {
      return err.message;
    }
  }
  const map: Record<string, string> = {
    'auth/email-already-in-use': 'Este correo electrónico ya tiene una cuenta en Firebase Auth.',
    'auth/invalid-email': 'El correo electrónico no es válido.',
    'auth/weak-password': 'La contraseña debe tener al menos 8 caracteres.',
    'auth/invalid-credential': 'Correo o contraseña incorrectos.',
    'auth/user-not-found': 'Correo o contraseña incorrectos.',
    'auth/wrong-password': 'Correo o contraseña incorrectos.',
    'auth/too-many-requests': 'Demasiados intentos. Intenta nuevamente más tarde.',
    'auth/network-request-failed': 'Sin conexión a internet. Verifica tu red.',
    'auth/popup-closed-by-user': 'Cerraste la ventana de Google antes de completar el acceso.',
    'auth/popup-blocked':
      'El navegador bloqueó la ventana de Google. Puedes usar Correo y contraseña o permitir ventanas emergentes.',
    'auth/unauthorized-domain': `El dominio "${
      typeof window !== 'undefined' ? window.location.hostname : ''
    }" no está en Dominios Autorizados de Firebase para Google Sign-In. Puedes entrar o registrarte al instante usando Correo y contraseña, o agregar este dominio en Firebase Console → Authentication → Settings.`,
    'auth/operation-not-supported-in-this-environment':
      'Este navegador móvil restringe las ventanas emergentes de Google. Puedes iniciar sesión o crear tu tienda con Correo y contraseña sin restricciones.',
    'auth/operation-not-allowed': 'Activa este método de acceso en Firebase Authentication.',
    'auth/credential-already-in-use': 'Esta credencial ya está vinculada a otra cuenta.',
    'auth/requires-recent-login': 'Por seguridad, confirma tu contraseña actual.',
    'permission-denied':
      'Firestore rechazó la operación por reglas de seguridad (permission-denied).',
    'firestore/permission-denied':
      'Firestore rechazó la operación por reglas de seguridad (permission-denied).',
  };
  return (err.code && map[err.code]) || err.message || 'Ocurrió un error inesperado.';
}

const API_BASE_URL = ((import.meta.env.VITE_API_BASE_URL as string | undefined) || '').replace(/\/+$/, '');

export function resolveApiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

export function isStaticNoBackendHost(): boolean {
  if (API_BASE_URL) return false;
  return typeof window !== 'undefined' && window.location.hostname.endsWith('github.io');
}

async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = 25000
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }

  if (auth.currentUser) {
    try {
      const idToken = await withTimeout(
        auth.currentUser.getIdToken(),
        'obtener el token de Firebase',
        8000
      );
      headers.set('Authorization', `Bearer ${idToken}`);
    } catch (error) {
      // Los endpoints públicos pueden continuar sin token.
      console.warn('[API] No se pudo obtener el token Firebase:', error);
    }
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;

  try {
    resp = await fetch(resolveApiUrl(url), {
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`TIEMPO_AGOTADO:conectar con el servidor (${url})`);
    }
    throw new Error(
      `No se pudo conectar con el servidor (${url}): ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    window.clearTimeout(timeout);
  }

  const contentType = resp.headers.get('content-type') || '';
  const data = (
    contentType.includes('application/json') ? await resp.json().catch(() => ({})) : {}
  ) as T & {
    error?: string;
    seniat?: SeniatVerificationResult;
  };

  if (!resp.ok) {
    const err = new Error(data.error || `API_HTTP_${resp.status}`) as Error & {
      seniat?: SeniatVerificationResult;
      status?: number;
    };
    err.status = resp.status;
    if (data.seniat) err.seniat = data.seniat;
    throw err;
  }

  return data;
}

function computeClientSeniatCheckDigit(letter: string, eightDigits: string): number {
  const letterValues: Record<string, number> = { V: 4, E: 8, J: 12, C: 12, P: 16, G: 20 };
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  const base = letterValues[letter.toUpperCase()];
  if (!base || !/^\d{8}$/.test(eightDigits)) return -1;
  let sum = base;
  for (let i = 0; i < 8; i++) sum += Number(eightDigits[i]) * weights[i];
  const rem = 11 - (sum % 11);
  return rem >= 10 ? 0 : rem;
}

async function fetchDirectExchangeRate(): Promise<ExchangeRateInfo> {
  const endpoints = [
    { url: 'https://ve.dolarapi.com/v1/dolares/oficial', source: 'BCV Oficial (dolarapi)' },
    { url: 'https://ve.dolarapi.com/v1/dolares/paralelo', source: 'Referencia Paralelo (dolarapi)' },
  ];
  for (const ep of endpoints) {
    try {
      const r = await fetch(ep.url, { cache: 'no-store' });
      if (!r.ok) continue;
      const d = (await r.json()) as {
        promedio?: number;
        price?: number;
        venta?: number;
        fechaActualizacion?: string;
      };
      const rate = Number(d.promedio || d.price || d.venta);
      if (rate > 0) {
        return { rate, source: ep.source, updatedAt: d.fechaActualizacion || new Date().toISOString() };
      }
    } catch {
      // try next
    }
  }
  throw new Error('No se pudo obtener la tasa de cambio.');
}

export async function getExchangeRate(forceFresh = false): Promise<ExchangeRateInfo> {
  if (isStaticNoBackendHost()) {
    return fetchDirectExchangeRate();
  }
  try {
    return await apiFetch<ExchangeRateInfo>(`/api/exchange-rate${forceFresh ? '?fresh=1' : ''}`, {
      cache: 'no-store',
    });
  } catch {
    return fetchDirectExchangeRate();
  }
}

export async function getMapsConfig(): Promise<{ apiKey: string }> {
  if (isStaticNoBackendHost()) {
    return { apiKey: (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string) || '' };
  }
  try {
    return await apiFetch<{ apiKey: string }>('/api/maps-config');
  } catch {
    return { apiKey: (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string) || '' };
  }
}

export async function checkVenezuelaGeo(coords?: { lat: number; lng: number }): Promise<GeoCheckResult> {
  const inside = coords ? isInsideVenezuela(coords.lat, coords.lng) : null;
  if (coords && inside === false) {
    return {
      allowed: false,
      countryCode: null,
      inVenezuelaByCoords: false,
      message: 'La ubicación seleccionada está fuera del territorio de Venezuela.',
    };
  }
  if (isStaticNoBackendHost()) {
    return {
      allowed: true,
      countryCode: 'VE',
      inVenezuelaByCoords: inside,
      message: 'Operación exclusiva para Venezuela habilitada.',
    };
  }
  const qs = coords
    ? `?lat=${encodeURIComponent(coords.lat)}&lng=${encodeURIComponent(coords.lng)}`
    : '';
  try {
    return await apiFetch<GeoCheckResult>(`/api/geo/check-venezuela${qs}`);
  } catch {
    return {
      allowed: true,
      countryCode: 'VE',
      inVenezuelaByCoords: inside,
      message: 'Operación exclusiva para Venezuela habilitada.',
    };
  }
}

export async function analyzeLocationAddress(lat: number, lng: number): Promise<GeoAddressAnalysis> {
  if (!isInsideVenezuela(lat, lng)) {
    throw new Error('Las coordenadas deben estar dentro del territorio de Venezuela.');
  }
  if (!isStaticNoBackendHost()) {
    try {
      return await apiFetch<GeoAddressAnalysis>('/api/geo/analyze-address', {
        method: 'POST',
        body: JSON.stringify({ lat, lng }),
      });
    } catch {
      // Fallback to Nominatim reverse geocoding directly
    }
  }
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      lat
    )}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
    const resp = await fetch(url, {
      headers: { 'Accept-Language': 'es' },
    });
    if (resp.ok) {
      const json = (await resp.json()) as { address?: Record<string, string> };
      const a = json.address || {};
      const road = a.road || a.pedestrian || a.footway || a.street || '';
      const sector = a.suburb || a.neighbourhood || a.quarter || a.residential || a.village || '';
      const city = a.city || a.town || a.municipality || a.county || '';
      const state = a.state || '';
      const parts = [road, sector, city, state].filter(Boolean);
      const lower = road.toLowerCase();
      const streetType = lower.includes('carrera')
        ? 'Carrera'
        : lower.includes('av') || lower.includes('avenida')
          ? 'Avenida'
          : lower.includes('calle')
            ? 'Calle'
            : road
              ? 'Vía'
              : 'Sector';
      if (parts.length > 0) {
        return {
          streetAddress: parts.join(', ').slice(0, 240),
          streetType,
          streetName: road || sector || 'Zona Comercial',
          sector: sector || city || 'Centro',
          city: city || 'Venezuela',
          state: state || 'Venezuela',
          source: 'osm_fallback',
        };
      }
    }
  } catch {
    // Ignore Nominatim failure and return regional fallback
  }
  return {
    streetAddress: `Sector comercial Venezuela (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
    streetType: 'Sector',
    streetName: 'Zona Comercial',
    sector: 'Centro',
    city: 'Venezuela',
    state: 'Venezuela',
    source: 've_coords_fallback',
  };
}

function buildStaticHelpReply(
  message: string,
  context: { screen: 'auth' | 'dashboard'; docType?: DocType; isAndroid: boolean }
): string {
  const q = message.toLowerCase();
  if (q.includes('ubic') || q.includes('gps') || q.includes('mapa')) {
    return 'Para fijar tu tienda en Venezuela: presiona "Ubicarme" y concede el permiso de ubicación en tu navegador (icono del candado junto a la URL). También puedes hacer clic directo en el mapa de Venezuela o arrastrar el pin hasta tu dirección.';
  }
  if (q.includes('verific') || q.includes('videollamada') || q.includes('cara') || q.includes('identidad')) {
    return 'Todas las cuentas nuevas inician sin verificar. Entra al apartado "Verificar cuenta" (solo aparece mientras no estés verificado), adjunta tu Cédula (y RIF si aplica) y completa la videollamada guiada con la IA. Una vez aprobada, el apartado desaparecerá y tus clientes verán tu insignia de cuenta verificada.';
  }
  if (q.includes('actualizar') || (q.includes('rif') && q.includes('cédula')) || (q.includes('rif') && q.includes('cedula'))) {
    return 'Si te registraste con Cédula y obtuviste tu RIF, entra en Configuración → General y utiliza el recuadro "Actualizar a RIF" para validar tu nuevo documento con SENIAT y desbloquear la subida directa de fotos.';
  }
  if (q.includes('seniat') || q.includes('rif') || q.includes('cédula') || q.includes('cedula')) {
    return 'AlExpressVE valida el formato y dígito verificador Módulo 11 oficial del SENIAT. Con RIF puedes subir fotos propias de tus productos o buscar en Google; con Cédula debes buscar el nombre exacto del producto y elegir una de las 7 opciones predeterminadas.';
  }
  if (q.includes('android') || q.includes('teléfono') || q.includes('telefono') || q.includes('windows') || q.includes('registrar') || q.includes('crear tienda')) {
    return 'Tanto desde teléfono (Android / iOS) como desde computadora están habilitadas "Crear tienda" e "Iniciar sesión". Completa las 4 secciones (comercio y foto, ubicación IA y delivery, acceso y términos) y entra a tu panel.';
  }
  if (
    q.includes('modera') ||
    q.includes('revis') ||
    q.includes('apt') ||
    q.includes('bloqu') ||
    q.includes('descrip') ||
    (q.includes('ia') && (q.includes('imagen') || q.includes('título') || q.includes('titulo') || q.includes('producto')))
  ) {
    return context.screen === 'dashboard'
      ? 'Al iniciar sesión, la IA visualiza la imagen, el título y la descripción antes de publicar o editar un producto. Si detecta contenido prohibido, bloquea la publicación; si las IAs fallan temporalmente, ese paso se omite rápido para no detener tu catálogo.'
      : 'Cuando inicies sesión con tu comercio, la IA de ayuda podrá visualizar la imagen, el título y la descripción de cada producto y bloqueará cualquiera que no sea apto para todo público.';
  }
  if (q.includes('7') || q.includes('producto') || q.includes('imagen') || q.includes('foto')) {
    return 'Si tu tienda está registrada con Cédula, en "Nuevo producto" escribe el nombre exacto del artículo, pulsa buscar y selecciona 1 de las 7 opciones devueltas. Si tienes RIF, además puedes subir fotos reales desde tu dispositivo.';
  }
  if (q.includes('bcv') || q.includes('dolar') || q.includes('dólar') || q.includes('tasa')) {
    return 'La tasa USD/VES se actualiza automáticamente desde el BCV oficial (y puedes refrescarla manualmente con el botón de tasa en tiempo real) para convertir precios entre dólares y bolívares.';
  }
  if (q.includes('qr') || q.includes('secret') || q.includes('clave') || q.includes('dispositivo')) {
    return 'En Configuración puedes revelar o copiar tu Secret Key cifrada con AES-GCM y generar un QR para vincular rápidamente tu sesión en teléfono o PC sin escribir la contraseña.';
  }
  if (q.includes('vendedor') || q.includes('público') || q.includes('publico') || q.includes('privado')) {
    return 'Tu nombre personal de vendedor es estrictamente interno para validación de la cuenta y nunca se muestra en el enlace público ni en la app de clientes.';
  }
  return 'Estoy disponible para ayudarte con AlExpressVE en Venezuela: registro con RIF o Cédula desde teléfono o PC, verificación facial por videollamada IA, actualización a RIF en Configuración y catálogo con tasa BCV en tiempo real. ¿Sobre qué apartado necesitas ayuda?';
}

export async function normalizeImageFileToDataUrl(
  file: File,
  maxDim = 920,
  maxLength = 148000
): Promise<string> {
  const looksLikeImage =
    file.type.startsWith('image/') ||
    /\.(jpe?g|png|webp|gif|bmp|avif|ico|jfif|heic|heif)$/i.test(file.name);
  if (!looksLikeImage) {
    throw new Error('Selecciona un archivo de imagen válido (JPG, PNG, WEBP, GIF o BMP).');
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('La imagen no puede superar los 12 MB.');
  }

  const loadImageFromSource = (src: string): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('No se pudo decodificar este formato de imagen en el navegador.'));
      img.src = src;
    });

  let img: HTMLImageElement;
  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(file);
    img = await loadImageFromSource(objectUrl);
  } catch {
    const rawDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
      reader.readAsDataURL(file);
    });
    img = await loadImageFromSource(rawDataUrl);
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }

  let targetMax = maxDim;
  const qualities = [0.84, 0.72, 0.58, 0.45];

  for (let pass = 0; pass < 3; pass++) {
    const scale = Math.min(1, targetMax / Math.max(img.width || 1, img.height || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.width || 640) * scale));
    canvas.height = Math.max(1, Math.round((img.height || 480) * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('No se pudo inicializar el procesador gráfico para leer la foto.');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    for (const q of qualities) {
      const dataUrl = canvas.toDataURL('image/jpeg', q);
      if (dataUrl.length <= maxLength) {
        return dataUrl;
      }
    }
    targetMax = Math.max(320, Math.round(targetMax * 0.7));
  }

  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = 320;
  finalCanvas.height = Math.max(180, Math.round((320 * (img.height || 320)) / Math.max(1, img.width || 320)));
  const finalCtx = finalCanvas.getContext('2d');
  if (!finalCtx) throw new Error('No se pudo comprimir la foto.');
  finalCtx.fillStyle = '#FFFFFF';
  finalCtx.fillRect(0, 0, finalCanvas.width, finalCanvas.height);
  finalCtx.drawImage(img, 0, 0, finalCanvas.width, finalCanvas.height);
  return finalCanvas.toDataURL('image/jpeg', 0.42);
}

export async function askHelpAssistant(payload: {
  message: string;
  history: HelpChatMessage[];
  context: { screen: 'auth' | 'dashboard'; docType?: DocType; isAndroid: boolean; adminPanel?: boolean };
  imageDataUrl?: string;
}): Promise<HelpAssistantResponse> {
  if (isStaticNoBackendHost()) {
    if (payload.imageDataUrl || payload.context.adminPanel) {
      throw new Error(
        'Esta publicación estática no tiene conectado el servidor de IA de AlExpressVE.'
      );
    }
    return { reply: buildStaticHelpReply(payload.message, payload.context), mode: 'text' };
  }

  // En APK, las rutas relativas apuntan al WebView y no al servidor Express.
  // Exigir una URL pública evita que el error quede oculto como una respuesta genérica.
  const isCapacitorRuntime =
    typeof window !== 'undefined' &&
    (window.location.protocol === 'capacitor:' ||
      (window.location.protocol === 'https:' &&
        (window.location.hostname === 'localhost' ||
          window.location.hostname === '127.0.0.1')));

  if (isCapacitorRuntime && !API_BASE_URL) {
    throw new Error(
      'La aplicación Android no tiene configurada VITE_API_BASE_URL. Debe apuntar a la URL HTTPS pública del servidor backend de AlExpressVE.'
    );
  }

  return await apiFetch<HelpAssistantResponse>(
    '/api/help-ai',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    45000
  );
}

const UNSAFE_PRODUCT_CLIENT_RE =
  /\b(nsfw|porn|porno|pornograf[ií]a|desnud[oa]s?|nude|naked|er[oó]tic[oa]|sex(o|ual|shop|toy)?|vibrador|dildo|xxx|hentai|escort|prostituc|onlyfans|gore|cad[aá]ver|decapit|mutila|asesinat|violencia\s+extrema|arma(s)?\s+de\s+fuego|pistola|rev[oó]lver|rifle|munici[oó]n|escopeta|explosiv|dinamita|granada|droga(s)?|coca[ií]na|marihuana|cannabis|hero[ií]na|metanfetamina|fentanilo|suicid|autolesi[oó]n|terroris|racis|naz[ií]|pedofil|menor(es)?\s+sexy|tarjetas?\s+clonad|billetes?\s+fals)\b/i;

export class ProductModerationBlockedError extends Error {
  moderation: ProductModerationResult;
  constructor(moderation: ProductModerationResult) {
    super(
      moderation.reason ||
        'Publicación bloqueada: la imagen, el título o la descripción no son aptos para todo público.'
    );
    this.name = 'ProductModerationBlockedError';
    this.moderation = moderation;
  }
}

function checkProductContentDeterministic(payload: {
  title: string;
  description: string;
  category?: string;
  subcategory?: string;
}): ProductModerationResult {
  const titleUnsafe = UNSAFE_PRODUCT_CLIENT_RE.test(payload.title);
  const descUnsafe = UNSAFE_PRODUCT_CLIENT_RE.test(
    `${payload.description} ${payload.category || ''} ${payload.subcategory || ''}`
  );
  if (titleUnsafe || descUnsafe) {
    return {
      approved: false,
      titleApt: !titleUnsafe,
      descriptionApt: !descUnsafe,
      imageApt: true,
      reason:
        'Publicación bloqueada: el título o la descripción contiene contenido no apto para todo público o prohibido en AlExpressVE.',
      suggestions: [
        'Describe un artículo lícito y apto para todo público.',
        'Evita contenido sexual/NSFW, armas, explosivos, drogas o violencia.',
      ],
      evaluatedWithAi: false,
    };
  }
  return {
    approved: true,
    titleApt: true,
    descriptionApt: true,
    imageApt: true,
    reason: 'Verificación básica de texto aprobada.',
    suggestions: [],
    evaluatedWithAi: false,
  };
}

export async function moderateProductContent(payload: {
  title: string;
  description: string;
  category?: string;
  subcategory?: string;
  imageUrl?: string;
}): Promise<ProductModerationResult> {
  if (!auth.currentUser) {
    throw new Error('Debes iniciar sesión para que la IA revise tu producto.');
  }
  const cleanTitle = payload.title.trim().slice(0, 120);
  const cleanDescription = payload.description.trim().slice(0, 500);
  if (cleanTitle.length < 2) {
    throw new Error('El título del producto debe tener al menos 2 caracteres.');
  }
  if (cleanDescription.length < 5) {
    throw new Error('La descripción del producto debe tener al menos 5 caracteres.');
  }

  const localCheck = checkProductContentDeterministic({
    title: cleanTitle,
    description: cleanDescription,
    category: payload.category,
    subcategory: payload.subcategory,
  });
  if (!localCheck.approved) {
    return localCheck;
  }

  if (isStaticNoBackendHost()) {
    return {
      ...localCheck,
      skippedAi: true,
      reason: 'Publicación rápida: las IAs no están disponibles en este momento y se omitió la revisión visual.',
    };
  }

  try {
    return await apiFetch<ProductModerationResult>('/api/products/moderate', {
      method: 'POST',
      body: JSON.stringify({
        title: cleanTitle,
        description: cleanDescription,
        category: payload.category || '',
        subcategory: payload.subcategory || '',
        imageUrl: payload.imageUrl || '',
      }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (msg.includes('401') || msg.includes('Sesión') || msg.includes('Token')) {
      throw err;
    }
    return {
      ...localCheck,
      skippedAi: true,
      reason: 'Publicación rápida: las IAs no están disponibles en este momento y se omitió la revisión visual.',
    };
  }
}

export async function verifySeniat(docType: DocType, docNumber: string): Promise<SeniatVerificationResult> {
  if (!isStaticNoBackendHost()) {
    try {
      return await apiFetch<SeniatVerificationResult>('/api/seniat/verify', {
        method: 'POST',
        body: JSON.stringify({ docType, docNumber }),
      });
    } catch (err) {
      const withSeniat = err as Error & { seniat?: SeniatVerificationResult };
      if (withSeniat.seniat) throw err;
    }
  }

  const cleaned = docNumber.trim().toUpperCase().replace(/[.\s-]/g, '');
  if (docType === 'RIF') {
    const m = cleaned.match(/^([JVEGPC])(\d{6,8})(\d)$/);
    if (!m) {
      return {
        valid: false,
        normalized: docNumber.trim().toUpperCase(),
        docType,
        status: 'invalid_format',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'format_check',
        message: 'Formato de RIF inválido. Usa por ejemplo J-12345678-9.',
      };
    }
    const [, letter, rawBody, checkDigit] = m;
    const body = rawBody.padStart(8, '0');
    const expected = computeClientSeniatCheckDigit(letter, body);
    const normalized = `${letter}-${body}-${checkDigit}`;
    if (expected !== Number(checkDigit)) {
      return {
        valid: false,
        normalized,
        docType,
        status: 'invalid_digit',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'math_check',
        message: `El dígito verificador de ${normalized} no coincide con SENIAT (debería terminar en ${expected}).`,
      };
    }
    return {
      valid: true,
      normalized,
      docType,
      status: 'valid_format_seniat_unreachable',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'math_check',
      message: `RIF ${normalized} validado matemáticamente según algoritmo oficial SENIAT.`,
    };
  }

  const cm = cleaned.match(/^([VE])?(\d{5,9})$/);
  if (!cm) {
    return {
      valid: false,
      normalized: docNumber.trim().toUpperCase(),
      docType,
      status: 'invalid_format',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'format_check',
      message: 'Cédula inválida. Usa por ejemplo V-12345678 o 12345678.',
    };
  }
  const letter = cm[1] || 'V';
  const num = cm[2];
  const normalized = `${letter}-${num}`;
  const body = num.padStart(8, '0').slice(-8);
  const derivedDigit = computeClientSeniatCheckDigit(letter, body);
  return {
    valid: true,
    normalized,
    derivedRif: `${letter}-${body}-${derivedDigit}`,
    docType,
    status: 'valid_format_seniat_unreachable',
    taxpayerName: null,
    ivaAgent: null,
    ivaContributor: null,
    source: 'math_check',
    message: `Cédula ${normalized} validada (RIF personal ${letter}-${body}-${derivedDigit}).`,
  };
}

export async function searchGoogleProductImages(queryText: string): Promise<{
  query: string;
  options: GoogleImageOption[];
  groundedWithGemini: boolean;
}> {
  if (!isStaticNoBackendHost()) {
    try {
      return await apiFetch('/api/products/google-image-search', {
        method: 'POST',
        body: JSON.stringify({ query: queryText }),
      });
    } catch {
      // Fallback to public catalogs
    }
  }

  const clean = queryText.trim();
  const collected: GoogleImageOption[] = [];

  try {
    const mlResp = await fetch(
      `https://api.mercadolibre.com/sites/MLV/search?q=${encodeURIComponent(clean)}&limit=7`
    );
    if (mlResp.ok) {
      const mlJson = (await mlResp.json()) as {
        results?: Array<{ id?: string; title?: string; thumbnail?: string; permalink?: string }>;
      };
      for (const item of mlJson.results || []) {
        if (collected.length >= 7) break;
        if (!item.thumbnail) continue;
        const hdThumb = item.thumbnail.replace(/^http:/i, 'https:').replace(/-I\.jpg$/i, '-O.jpg');
        collected.push({
          id: `mlv-${item.id || collected.length}`,
          title: item.title || clean,
          subtitle: 'Catálogo Venezuela (MercadoLibre VE)',
          imageUrl: hdThumb,
          originalImageUrl: hdThumb,
          sourceUrl: item.permalink || 'https://www.mercadolibre.com.ve',
          sourceHost: 'mercadolibre.com.ve',
          hasRealPhoto: true,
        });
      }
    }
  } catch {
    // ignore and try OpenFoodFacts
  }

  if (collected.length < 7) {
    try {
      const offResp = await fetch(
        `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(
          clean
        )}&search_simple=1&action=process&json=1&page_size=5`
      );
      if (offResp.ok) {
        const offJson = (await offResp.json()) as {
          products?: Array<{
            code?: string;
            product_name?: string;
            brands?: string;
            image_front_url?: string;
            image_url?: string;
            url?: string;
          }>;
        };
        for (const p of offJson.products || []) {
          if (collected.length >= 7) break;
          const img = p.image_front_url || p.image_url;
          if (!img || !/^https?:\/\//i.test(img)) continue;
          collected.push({
            id: `off-${p.code || collected.length}`,
            title: (p.product_name || clean).slice(0, 80),
            subtitle: (p.brands || 'OpenFoodFacts').slice(0, 50),
            imageUrl: img,
            originalImageUrl: img,
            sourceUrl: p.url || 'https://world.openfoodfacts.org',
            sourceHost: 'world.openfoodfacts.org',
            hasRealPhoto: true,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  if (collected.length < 7) {
    try {
      const wikiResp = await fetch(
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
          clean
        )}&gsrlimit=7&prop=imageinfo&iiprop=url&iiurlwidth=640&format=json&origin=*`
      );
      if (wikiResp.ok) {
        const wikiJson = (await wikiResp.json()) as {
          query?: {
            pages?: Record<
              string,
              {
                pageid?: number;
                title?: string;
                imageinfo?: Array<{ thumburl?: string; url?: string; descriptionurl?: string }>;
              }
            >;
          };
        };
        const pages = Object.values(wikiJson.query?.pages || {});
        for (const page of pages) {
          if (collected.length >= 7) break;
          const info = page.imageinfo?.[0];
          const img = info?.thumburl || info?.url;
          if (!img || /\.(svg|pdf|ogg|webm)$/i.test(img)) continue;
          collected.push({
            id: `wiki-${page.pageid || collected.length}`,
            title: (page.title || clean).replace(/^File:/i, '').replace(/\.[^.]+$/, ''),
            subtitle: 'Wikimedia Commons',
            imageUrl: img,
            originalImageUrl: img,
            sourceUrl: info?.descriptionurl || img,
            sourceHost: 'commons.wikimedia.org',
            hasRealPhoto: true,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  const palettes = [
    ['#FFF1F2', '#BE123C'],
    ['#ECFDF5', '#065F46'],
    ['#F1F5F9', '#0F172A'],
    ['#FEF3C7', '#92400E'],
  ];
  const escapeXml = (s: string) =>
    s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c] || c));

  while (collected.length < 7) {
    const idx = collected.length + 1;
    const [bg, fg] = palettes[(idx - 1) % palettes.length];
    const safeTitle = escapeXml(clean.slice(0, 34));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" fill="${bg}"/><rect x="24" y="24" width="352" height="252" rx="16" fill="#FFFFFF" stroke="#E2E8F0"/><rect x="156" y="54" width="88" height="88" rx="20" fill="${bg}"/><path d="M180 86h40l6 34h-52l6-34zm8 0a12 12 0 0 1 24 0" fill="none" stroke="${fg}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><text x="200" y="184" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="700" fill="#0F172A">${safeTitle}</text><text x="200" y="212" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#64748B">AlExpressVE Catálogo</text><text x="200" y="244" text-anchor="middle" font-family="monospace" font-size="11" fill="${fg}">Opción estándar #${idx}</text></svg>`;
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    collected.push({
      id: `preset-${idx}`,
      title: `${clean} — Opción ${idx}`,
      subtitle: 'Catálogo estándar AlExpressVE',
      imageUrl: dataUrl,
      originalImageUrl: dataUrl,
      sourceUrl: `https://www.google.com/search?q=${encodeURIComponent(clean)}`,
      sourceHost: 'google.com',
      hasRealPhoto: false,
    });
  }

  return {
    query: clean,
    options: collected.slice(0, 7),
    groundedWithGemini: false,
  };
}

export async function uploadImageCloudinary(
  file: File,
  uid: string,
  tipo: 'negocio' | 'producto' | 'perfil'
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecciona un archivo de imagen válido.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('La imagen debe pesar 5 MB o menos.');
  }
  const formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', CLOUDINARY_CONFIG.UPLOAD_PRESET);
  formData.append('folder', `alexpressve/${tipo}/${uid}`);

  const response = await withTimeout(
    fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CONFIG.CLOUD_NAME}/image/upload`, {
      method: 'POST',
      body: formData,
    }),
    'subir la imagen a Cloudinary',
    45000
  );
  const data = (await response.json().catch(() => ({}))) as {
    secure_url?: string;
    error?: { message?: string };
  };
  if (!response.ok || !data.secure_url) {
    throw new Error(data?.error?.message || `Cloudinary respondió ${response.status}.`);
  }
  return data.secure_url;
}

export async function compressAvatarDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 320;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No se pudo procesar la foto de perfil.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.75));
      };
      img.onerror = () => reject(new Error('Imagen de perfil inválida.'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('No se pudo leer el archivo de imagen.'));
    reader.readAsDataURL(file);
  });
}

async function resolveMandatoryProfilePhoto(
  uid: string,
  logoFile?: File | null,
  logoUrl?: string
): Promise<{ url: string; warning?: string }> {
  if (logoFile) {
    try {
      const cloudUrl = (await uploadImageCloudinary(logoFile, uid, 'perfil')).slice(0, 1000);
      return { url: cloudUrl };
    } catch (uploadErr) {
      try {
        const compressed = await compressAvatarDataUrl(logoFile);
        return {
          url: compressed.slice(0, 145000),
          warning:
            uploadErr instanceof Error
              ? `Foto guardada localmente porque Cloudinary no respondió (${uploadErr.message}).`
              : 'Foto guardada localmente.',
        };
      } catch {
        throw new Error('No se pudo procesar la foto de perfil obligatoria.');
      }
    }
  }
  const cleanUrl = (logoUrl || '').trim().slice(0, 145000);
  if (!cleanUrl) {
    throw new Error('La foto de perfil o logo del comercio es obligatoria.');
  }
  return { url: cleanUrl };
}

export async function sendEmailOtp(payload: {
  storeName: string;
  email: string;
  description: string;
}): Promise<{ otp: string; sentViaEmailJs: boolean }> {
  const otp = String(Math.floor(100000 + Math.random() * 900000));
  try {
    await withTimeout(
      emailjs.send(
        EMAILJS_CONFIG.SERVICE_ID,
        EMAILJS_CONFIG.TEMPLATE_ID,
        {
          user_name: payload.storeName,
          user_email: payload.email,
          codigo_otp: otp,
          message: payload.description || payload.storeName,
        },
        { publicKey: EMAILJS_CONFIG.PUBLIC_KEY }
      ),
      'enviar código OTP por correo',
      15000
    );
    return { otp, sentViaEmailJs: true };
  } catch (err) {
    console.warn('EmailJS no pudo enviar OTP; se habilitará registro directo con verificación Firebase:', err);
    return { otp, sentViaEmailJs: false };
  }
}

function buildStoreSlug(storeName: string, uid: string): string {
  const cleanSuffix = uid
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 5)
    .toLowerCase()
    .padEnd(3, 'x');
  return `${slugify(storeName)}-${cleanSuffix}`;
}

function getLocalDeviceId(): string {
  let id = localStorage.getItem('aev_device_id');
  if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    id = crypto.randomUUID
      ? crypto.randomUUID()
      : bytesToHex(crypto.getRandomValues(new Uint8Array(12)));
    localStorage.setItem('aev_device_id', id);
  }
  return id;
}

async function registerDeviceInFirestore(uid: string, deviceName: string): Promise<void> {
  const id = getLocalDeviceId();
  const path = `${COLLECTIONS.MERCHANTS}/${uid}/${COLLECTIONS.DEVICES}/${id}`;
  const deviceRef = doc(db, COLLECTIONS.MERCHANTS, uid, COLLECTIONS.DEVICES, id);
  const cleanName = (deviceName || 'Dispositivo').trim().slice(0, 100) || 'Dispositivo';
  const cleanUa = navigator.userAgent.slice(0, 220);

  try {
    const existing = await getDoc(deviceRef);
    if (existing.exists()) {
      await updateDoc(deviceRef, {
        nombre: cleanName,
        user_agent: cleanUa,
        ultimo_acceso: serverTimestamp(),
      });
    } else {
      await setDoc(deviceRef, {
        id,
        nombre: cleanName,
        user_agent: cleanUa,
        ultimo_acceso: serverTimestamp(),
        creado_en: serverTimestamp(),
      });
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      console.warn(`No se pudo registrar el dispositivo (${path}):`, err);
    }
  }
}

async function listDevicesFromFirestore(uid: string): Promise<DeviceRecord[]> {
  try {
    const snap = await getDocs(collection(db, COLLECTIONS.MERCHANTS, uid, COLLECTIONS.DEVICES));
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: String(data.nombre || 'Dispositivo'),
          userAgent: String(data.user_agent || ''),
          lastAccess: toIsoDate(data.ultimo_acceso),
          createdAt: toIsoDate(data.creado_en),
        };
      })
      .sort((a, b) => b.lastAccess.localeCompare(a.lastAccess));
  } catch {
    return [];
  }
}

function mapFirestoreMerchant(
  uid: string,
  data: Record<string, unknown>,
  devices: DeviceRecord[]
): MerchantAccount {
  const rawDocType = String(data.tipo_documento || data.docType || '').toUpperCase();
  const docType: DocType =
    rawDocType === 'CEDULA' || data.tipo_comercio === 'PEQUENO_NEGOCIO' ? 'CEDULA' : 'RIF';
  const lat = typeof data.ubicacion_lat === 'number' ? data.ubicacion_lat : null;
  const lng = typeof data.ubicacion_lng === 'number' ? data.ubicacion_lng : null;
  const location: StoreLocation | null =
    lat !== null && lng !== null && isInsideVenezuela(lat, lng)
      ? {
          lat,
          lng,
          country: 'VE',
          source: data.ubicacion_fuente === 'gps' ? 'gps' : 'map_click',
        }
      : null;
  const slug = String(data.slug || uid);
  return {
    id: uid,
    sellerName: String(data.nombre_vendedor || 'Vendedor'),
    storeName: String(data.nombre_tienda || 'Mi tienda'),
    slug,
    docType,
    docNumber: String(data.rif_cedula || ''),
    seniatStatus:
      (data.seniat_status as MerchantAccount['seniatStatus']) || 'valid_format_seniat_unreachable',
    seniatTaxpayerName:
      typeof data.seniat_razon_social === 'string' && data.seniat_razon_social
        ? data.seniat_razon_social
        : null,
    phone: String(data.telefono || ''),
    payoutBank: String(data.banco_receptor || ''),
    payoutPhone: String(data.telefono_pago || ''),
    payoutDocument: String(data.cedula_titular_pago || ''),
    email: String(data.email || auth.currentUser?.email || ''),
    description: String(data.descripcion || ''),
    website: String(data.pagina_web || ''),
    address: String(data.direccion || ''),
    location,
    deliveryEnabled: Boolean(data.delivery_habilitado),
    logoUrl: String(data.foto_perfil || ''),
    verified: Boolean(data.verificado),
    verifiedAt:
      typeof data.fecha_verificacion === 'string' && data.fecha_verificacion
        ? data.fecha_verificacion
        : undefined,
    verificationSummary:
      typeof data.verificacion_resumen === 'string' && data.verificacion_resumen
        ? data.verificacion_resumen
        : undefined,
    suspended: Boolean(data.cuenta_suspendida),
    suspensionReason:
      typeof data.suspension_motivo === 'string' && data.suspension_motivo
        ? data.suspension_motivo
        : undefined,
    suspendedUntil:
      typeof data.suspension_hasta === 'string' && data.suspension_hasta
        ? data.suspension_hasta
        : undefined,
    accountStatus:
      (data.estado_cuenta as MerchantAccount['accountStatus']) ||
      (data.cuenta_suspendida ? 'suspendida' : 'activa'),
    isAdmin: Boolean(data.es_administrador),
    deletionRequested: Boolean(data.solicitud_eliminacion),
    storeUrl:
      typeof data.url_tienda === 'string' && data.url_tienda
        ? data.url_tienda
        : `${locationOriginSafe()}?tienda=${encodeURIComponent(slug)}`,
    devices,
    createdAt: toIsoDate(data.created_at),
    updatedAt: toIsoDate(data.updated_at),
  };
}

function locationOriginSafe(): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}${window.location.pathname}`;
}

export async function loadMerchantByUid(uid: string): Promise<MerchantAccount | null> {
  const path = `${COLLECTIONS.MERCHANTS}/${uid}`;
  try {
    const snap = await withTimeout(
      getDoc(doc(db, COLLECTIONS.MERCHANTS, uid)),
      'consultar el comercio',
      15000
    );
    if (!snap.exists()) return null;
    const devices = await listDevicesFromFirestore(uid);
    return mapFirestoreMerchant(uid, snap.data() as Record<string, unknown>, devices);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.GET, path);
    }
    throw err;
  }
}

export async function validateBeforeOtp(payload: {
  sellerName: string;
  storeName: string;
  docType: DocType;
  docNumber: string;
  phone: string;
  email: string;
  password: string;
  description: string;
  website?: string;
  address: string;
  hasLogo: boolean;
  location: StoreLocation | null;
}): Promise<{
  cleanEmail: string;
  normalizedPhone: string;
  seniat: SeniatVerificationResult;
}> {
  const cleanSeller = payload.sellerName.trim();
  const cleanStore = payload.storeName.trim();
  const cleanEmail = payload.email.trim().toLowerCase();
  const cleanDesc = payload.description.trim();
  const cleanWebsite = (payload.website || '').trim();
  const cleanAddress = payload.address.trim();
  const normalizedPhone = normalizePhoneVE(payload.phone);

  if (cleanSeller.length < 2) throw new Error('Introduce el nombre completo del vendedor.');
  if (cleanStore.length < 2) throw new Error('Introduce el nombre de la tienda.');
  if (!payload.hasLogo) throw new Error('La foto de perfil o logo del comercio es obligatoria.');
  if (cleanWebsite && !/^https?:\/\/.+/i.test(cleanWebsite)) {
    throw new Error('La página web opcional debe comenzar con https:// o http://.');
  }
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error(
      'Selecciona la ubicación de tu tienda dentro del mapa de Venezuela (usa "Ubicarme" o marca un punto en el mapa).'
    );
  }
  if (cleanAddress.length < 4) {
    throw new Error(
      'Verifica o completa la dirección en calle/carrera/avenida detectada para mostrar a tus clientes.'
    );
  }
  if (!normalizedPhone) throw new Error('Número de teléfono venezolano inválido. Ej: 04121234567.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Correo electrónico inválido.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (cleanDesc.length < 5) {
    throw new Error('Agrega una descripción breve de la tienda (mínimo 5 caracteres).');
  }

  const seniat = await verifySeniat(payload.docType, payload.docNumber);
  if (!seniat.valid) {
    const err = new Error(seniat.message) as Error & { seniat?: SeniatVerificationResult };
    err.seniat = seniat;
    throw err;
  }

  return { cleanEmail, normalizedPhone, seniat };
}

export async function registerMerchant(payload: {
  sellerName: string;
  storeName: string;
  docType: DocType;
  docNumber: string;
  phone: string;
  payoutBank: string;
  payoutPhone: string;
  payoutDocument: string;
  email: string;
  password: string;
  description: string;
  website?: string;
  address: string;
  deliveryEnabled: boolean;
  logoFile?: File | null;
  logoUrl?: string;
  location: StoreLocation | null;
  verifiedSeniat?: SeniatVerificationResult;
}): Promise<{
  email: string;
  storeName: string;
  seniat: SeniatVerificationResult;
  photoWarning?: string;
}> {
  await persistenceReady;

  const cleanSeller = payload.sellerName.trim().slice(0, 100);
  const cleanStore = payload.storeName.trim().slice(0, 100);
  const cleanEmail = payload.email.trim().toLowerCase().slice(0, 150);
  const cleanDesc = payload.description.trim().slice(0, 500);
  const cleanWebsite = (payload.website || '').trim().slice(0, 300);
  const cleanAddress = payload.address.trim().slice(0, 300);
  const normalizedPhone = normalizePhoneVE(payload.phone);
  const normalizedPayoutPhone = normalizePhoneVE(payload.payoutPhone);
  const cleanPayoutDocument = payload.payoutDocument.trim().toUpperCase().slice(0, 20);
  if (!payload.payoutBank.trim() || !normalizedPayoutPhone || cleanPayoutDocument.length < 5) throw new Error('Completa correctamente los datos bancarios para recibir pagos.');

  if (cleanSeller.length < 2) throw new Error('Introduce el nombre completo del vendedor.');
  if (cleanStore.length < 2) throw new Error('Introduce el nombre de la tienda.');
  if (!payload.logoFile && !(payload.logoUrl || '').trim()) {
    throw new Error('La foto de perfil o logo del comercio es obligatoria.');
  }
  if (cleanWebsite && !/^https?:\/\/.+/i.test(cleanWebsite)) {
    throw new Error('La página web opcional debe comenzar con https:// o http://.');
  }
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error(
      'Selecciona la ubicación de tu tienda dentro del mapa de Venezuela (usa "Ubicarme" o marca un punto en el mapa).'
    );
  }
  if (cleanAddress.length < 4) {
    throw new Error('Indica la calle, carrera o avenida de tu tienda para tus clientes.');
  }
  if (!normalizedPhone) throw new Error('Número de teléfono venezolano inválido. Ej: 04121234567.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Correo electrónico inválido.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (cleanDesc.length < 5) {
    throw new Error('Agrega una descripción breve de la tienda (mínimo 5 caracteres).');
  }

  const seniat = payload.verifiedSeniat || (await verifySeniat(payload.docType, payload.docNumber));
  if (!seniat.valid) {
    const err = new Error(seniat.message) as Error & { seniat?: SeniatVerificationResult };
    err.seniat = seniat;
    throw err;
  }

  let credUser: User | null = null;
  let createdNewAuthUser = false;

  try {
    try {
      const cred = await withTimeout(
        createUserWithEmailAndPassword(auth, cleanEmail, payload.password),
        'crear el usuario en Firebase Auth',
        25000
      );
      credUser = cred.user;
      createdNewAuthUser = true;
    } catch (authErr) {
      const code = (authErr as { code?: string })?.code;
      if (code !== 'auth/email-already-in-use') {
        throw authErr;
      }
      try {
        const signInCred = await withTimeout(
          signInWithEmailAndPassword(auth, cleanEmail, payload.password),
          'verificar cuenta existente en Firebase Auth',
          20000
        );
        const existingStore = await loadMerchantByUid(signInCred.user.uid);
        if (existingStore) {
          await signOut(auth);
          throw new Error(
            'Este correo ya tiene una tienda registrada en AlExpressVE. Usa "Iniciar sesión".'
          );
        }
        credUser = signInCred.user;
        createdNewAuthUser = false;
      } catch (recoveryErr) {
        const recCode = (recoveryErr as { code?: string })?.code;
        if (
          recCode === 'auth/wrong-password' ||
          recCode === 'auth/invalid-credential' ||
          recCode === 'auth/too-many-requests'
        ) {
          const customErr = new Error(
            'Este correo ya existe en Firebase Authentication con otra contraseña o con Google. Puedes entrar en "Iniciar sesión", restablecer tu contraseña o usar "Registrarme con Google".'
          ) as Error & { code?: string };
          customErr.code = 'AUTH_EXISTING_DIFFERENT_CREDS';
          throw customErr;
        }
        throw recoveryErr;
      }
    }

    if (!credUser) {
      throw new Error('No se pudo crear la cuenta de comercio en Firebase.');
    }

    const uid = credUser.uid;
    const { url: resolvedPhotoUrl, warning: photoWarning } = await resolveMandatoryProfilePhoto(
      uid,
      payload.logoFile,
      payload.logoUrl
    );
    const slug = buildStoreSlug(cleanStore, uid);
    const storeUrl = `${locationOriginSafe()}?tienda=${encodeURIComponent(slug)}`.slice(0, 300);
    const secretBundle = await createEncryptedSecretKey(payload.password);

    const merchantDoc = {
      uid,
      nombre_vendedor: cleanSeller,
      nombre_tienda: cleanStore,
      tipo_documento: payload.docType,
      rif_cedula: seniat.normalized,
      seniat_status: seniat.status,
      seniat_razon_social: (seniat.taxpayerName || '').slice(0, 200),
      telefono: normalizedPhone,
      banco_receptor: payload.payoutBank.trim().slice(0, 80),
      telefono_pago: normalizedPayoutPhone,
      cedula_titular_pago: cleanPayoutDocument,
      email: cleanEmail,
      descripcion: cleanDesc,
      slug,
      url_tienda: storeUrl,
      tipo_comercio: payload.docType === 'RIF' ? 'SUPERMERCADO_GRANDE' : 'PEQUENO_NEGOCIO',
      rol: 'vendedor',
      es_administrador: false,
      pais: 'VE',
      ubicacion_lat: payload.location.lat,
      ubicacion_lng: payload.location.lng,
      ubicacion_fuente: payload.location.source,
      verificado: false,
      cuenta_suspendida: false,
      solicitud_eliminacion: false,
      estado_cuenta: 'activa',
      delivery_habilitado: Boolean(payload.deliveryEnabled),
      direccion: cleanAddress,
      foto_perfil: resolvedPhotoUrl,
      pagina_web: cleanWebsite,
      secret_key_hash: secretBundle.publicFields.secret_key_hash,
      secret_key_version: secretBundle.publicFields.secret_key_version,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    };

    const publicStoreDoc = {
      vendedor_uid: uid,
      slug,
      nombre_tienda: cleanStore,
      tipo_documento: payload.docType,
      seniat_status: seniat.status,
      descripcion: cleanDesc,
      pagina_web: cleanWebsite,
      direccion: cleanAddress,
      ubicacion_lat: payload.location.lat,
      ubicacion_lng: payload.location.lng,
      ubicacion_fuente: payload.location.source,
      delivery_habilitado: Boolean(payload.deliveryEnabled),
      foto_perfil: resolvedPhotoUrl,
      whatsapp_publico: normalizedPhone,
      verificado: false,
      cuenta_suspendida: false,
      pais: 'VE',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    };

    try {
      await withTimeout(
        setDoc(doc(db, COLLECTIONS.MERCHANTS, uid), merchantDoc),
        'guardar el comercio en Firestore',
        25000
      );
    } catch (writeErr) {
      if (createdNewAuthUser) {
        await credUser.delete().catch(() => undefined);
      } else {
        await signOut(auth).catch(() => undefined);
      }
      if (isPermissionDenied(writeErr)) {
        handleFirestoreError(writeErr, OperationType.CREATE, `${COLLECTIONS.MERCHANTS}/${uid}`);
      }
      throw writeErr;
    }

    try {
      await withTimeout(
        setDoc(doc(db, COLLECTIONS.PUBLIC_STORES, slug), publicStoreDoc),
        'publicar directorio de tienda en Firestore',
        20000
      );
    } catch (pubErr) {
      if (isPermissionDenied(pubErr)) {
        handleFirestoreError(pubErr, OperationType.CREATE, `${COLLECTIONS.PUBLIC_STORES}/${slug}`);
      }
      throw pubErr;
    }

    try {
      await setDoc(
        doc(db, COLLECTIONS.MERCHANTS, uid, COLLECTIONS.SECURITY, 'secretKey'),
        secretBundle.privateFields
      );
    } catch (secErr) {
      if (isPermissionDenied(secErr)) {
        handleFirestoreError(
          secErr,
          OperationType.WRITE,
          `${COLLECTIONS.MERCHANTS}/${uid}/${COLLECTIONS.SECURITY}/secretKey`
        );
      }
    }

    await signOut(auth);

    return {
      email: cleanEmail,
      storeName: cleanStore,
      seniat,
      photoWarning,
    };
  } catch (err) {
    const mapped = new Error(mapFirebaseError(err)) as Error & { code?: string };
    const origCode = (err as { code?: string })?.code;
    if (origCode) mapped.code = origCode;
    throw mapped;
  }
}

export async function startGoogleAuthFlow(deviceName: string): Promise<
  | { status: 'authenticated'; merchant: MerchantAccount }
  | { status: 'needs_store_completion'; user: User }
  | { status: 'redirecting' }
> {
  await persistenceReady;
  const device = detectDeviceContext();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const cred = await signInWithPopup(auth, provider);
    const merchant = await loadMerchantByUid(cred.user.uid);
    if (merchant) {
      await registerDeviceInFirestore(cred.user.uid, deviceName);
      return { status: 'authenticated', merchant };
    }
    return { status: 'needs_store_completion', user: cred.user };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const shouldTryRedirect =
      !device.isEmbeddedIframe &&
      (code === 'auth/popup-blocked' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/operation-not-supported-in-this-environment' ||
        (device.isMobile && code === 'auth/popup-closed-by-user'));

    if (shouldTryRedirect) {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('aev_google_redirect_pending', '1');
        }
        await signInWithRedirect(auth, provider);
        return { status: 'redirecting' };
      } catch (redirectErr) {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem('aev_google_redirect_pending');
        }
        const mappedRedirect = new Error(mapFirebaseError(redirectErr)) as Error & { code?: string };
        const rCode = (redirectErr as { code?: string })?.code;
        if (rCode) mappedRedirect.code = rCode;
        throw mappedRedirect;
      }
    }

    const mapped = new Error(mapFirebaseError(err)) as Error & { code?: string };
    if (code) mapped.code = code;
    throw mapped;
  }
}

export async function processGoogleRedirectResult(deviceName: string): Promise<
  | { status: 'authenticated'; merchant: MerchantAccount }
  | { status: 'needs_store_completion'; user: User }
  | null
> {
  await persistenceReady;
  try {
    const result = await getRedirectResult(auth);
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('aev_google_redirect_pending');
    }
    const user = result?.user;
    if (!user) return null;
    const merchant = await loadMerchantByUid(user.uid);
    if (merchant) {
      await registerDeviceInFirestore(user.uid, deviceName);
      return { status: 'authenticated', merchant };
    }
    return { status: 'needs_store_completion', user };
  } catch (err) {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('aev_google_redirect_pending');
    }
    console.warn('No se pudo completar el retorno de Google Redirect:', err);
    return null;
  }
}

export async function completeGoogleMerchantRegistration(payload: {
  sellerName: string;
  storeName: string;
  docType: DocType;
  docNumber: string;
  phone: string;
  payoutBank: string;
  payoutPhone: string;
  payoutDocument: string;
  password: string;
  description: string;
  website?: string;
  address: string;
  deliveryEnabled: boolean;
  location: StoreLocation | null;
  logoFile?: File | null;
  logoUrl?: string;
  deviceName: string;
}): Promise<{ merchant: MerchantAccount; photoWarning?: string }> {
  await persistenceReady;
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error('Tu sesión de Google no está activa. Vuelve a pulsar "Registrarme con Google".');
  }

  const cleanSeller = payload.sellerName.trim().slice(0, 100);
  const cleanStore = payload.storeName.trim().slice(0, 100);
  const cleanDesc = payload.description.trim().slice(0, 500);
  const cleanWebsite = (payload.website || '').trim().slice(0, 300);
  const cleanAddress = payload.address.trim().slice(0, 300);
  const cleanEmail = user.email.trim().toLowerCase().slice(0, 150);
  const normalizedPhone = normalizePhoneVE(payload.phone);
  const normalizedPayoutPhone = normalizePhoneVE(payload.payoutPhone);
  const cleanPayoutDocument = payload.payoutDocument.trim().toUpperCase().slice(0, 20);
  if (!payload.payoutBank.trim() || !normalizedPayoutPhone || cleanPayoutDocument.length < 5) throw new Error('Completa correctamente los datos bancarios para recibir pagos.');

  if (cleanSeller.length < 2) throw new Error('Introduce el nombre del vendedor.');
  if (cleanStore.length < 2) throw new Error('Introduce el nombre de la tienda.');
  if (!payload.logoFile && !(payload.logoUrl || '').trim()) {
    throw new Error('La foto de perfil o logo del comercio es obligatoria.');
  }
  if (cleanWebsite && !/^https?:\/\/.+/i.test(cleanWebsite)) {
    throw new Error('La página web opcional debe comenzar con https:// o http://.');
  }
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error('Marca la ubicación exacta de tu tienda en el mapa de Venezuela.');
  }
  if (cleanAddress.length < 4) {
    throw new Error('Indica la calle, carrera o avenida de tu tienda para tus clientes.');
  }
  if (!normalizedPhone) throw new Error('Teléfono venezolano inválido. Ej: 04121234567.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (cleanDesc.length < 5) throw new Error('Agrega una descripción breve de la tienda.');

  const seniat = await verifySeniat(payload.docType, payload.docNumber);
  if (!seniat.valid) {
    const err = new Error(seniat.message) as Error & { seniat?: SeniatVerificationResult };
    err.seniat = seniat;
    throw err;
  }

  try {
    const cred = EmailAuthProvider.credential(user.email, payload.password);
    try {
      await withTimeout(linkWithCredential(user, cred), 'vincular contraseña segura', 20000);
    } catch (linkErr) {
      const code = (linkErr as { code?: string })?.code;
      if (code !== 'auth/provider-already-linked' && code !== 'auth/credential-already-in-use') {
        throw linkErr;
      }
    }

    const { url: fotoUrl, warning: photoWarning } = await resolveMandatoryProfilePhoto(
      user.uid,
      payload.logoFile,
      payload.logoUrl
    );

    const secretBundle = await createEncryptedSecretKey(payload.password);
    const slug = buildStoreSlug(cleanStore, user.uid);
    const storeUrl = `${locationOriginSafe()}?tienda=${encodeURIComponent(slug)}`.slice(0, 300);

    const merchantDoc = {
      uid: user.uid,
      nombre_vendedor: cleanSeller,
      nombre_tienda: cleanStore,
      tipo_documento: payload.docType,
      rif_cedula: seniat.normalized,
      seniat_status: seniat.status,
      seniat_razon_social: (seniat.taxpayerName || '').slice(0, 200),
      telefono: normalizedPhone,
      banco_receptor: payload.payoutBank.trim().slice(0, 80),
      telefono_pago: normalizedPayoutPhone,
      cedula_titular_pago: cleanPayoutDocument,
      email: cleanEmail,
      descripcion: cleanDesc,
      slug,
      url_tienda: storeUrl,
      tipo_comercio: payload.docType === 'RIF' ? 'SUPERMERCADO_GRANDE' : 'PEQUENO_NEGOCIO',
      rol: 'vendedor',
      es_administrador: false,
      pais: 'VE',
      ubicacion_lat: payload.location.lat,
      ubicacion_lng: payload.location.lng,
      ubicacion_fuente: payload.location.source,
      verificado: false,
      cuenta_suspendida: false,
      solicitud_eliminacion: false,
      estado_cuenta: 'activa',
      delivery_habilitado: Boolean(payload.deliveryEnabled),
      direccion: cleanAddress,
      foto_perfil: fotoUrl,
      pagina_web: cleanWebsite,
      secret_key_hash: secretBundle.publicFields.secret_key_hash,
      secret_key_version: secretBundle.publicFields.secret_key_version,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    };

    const publicStoreDoc = {
      vendedor_uid: user.uid,
      slug,
      nombre_tienda: cleanStore,
      tipo_documento: payload.docType,
      seniat_status: seniat.status,
      descripcion: cleanDesc,
      pagina_web: cleanWebsite,
      direccion: cleanAddress,
      ubicacion_lat: payload.location.lat,
      ubicacion_lng: payload.location.lng,
      ubicacion_fuente: payload.location.source,
      delivery_habilitado: Boolean(payload.deliveryEnabled),
      foto_perfil: fotoUrl,
      whatsapp_publico: normalizedPhone,
      verificado: false,
      cuenta_suspendida: false,
      pais: 'VE',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    };

    try {
      await withTimeout(
        setDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid), merchantDoc),
        'guardar el comercio en Firestore',
        25000
      );
    } catch (writeErr) {
      if (isPermissionDenied(writeErr)) {
        handleFirestoreError(writeErr, OperationType.CREATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
      }
      throw writeErr;
    }

    try {
      await withTimeout(
        setDoc(doc(db, COLLECTIONS.PUBLIC_STORES, slug), publicStoreDoc),
        'publicar directorio de tienda en Firestore',
        20000
      );
    } catch (pubErr) {
      if (isPermissionDenied(pubErr)) {
        handleFirestoreError(pubErr, OperationType.CREATE, `${COLLECTIONS.PUBLIC_STORES}/${slug}`);
      }
      throw pubErr;
    }

    try {
      await setDoc(
        doc(db, COLLECTIONS.MERCHANTS, user.uid, COLLECTIONS.SECURITY, 'secretKey'),
        secretBundle.privateFields
      );
    } catch (secErr) {
      if (isPermissionDenied(secErr)) {
        handleFirestoreError(
          secErr,
          OperationType.WRITE,
          `${COLLECTIONS.MERCHANTS}/${user.uid}/${COLLECTIONS.SECURITY}/secretKey`
        );
      }
    }

    await registerDeviceInFirestore(user.uid, payload.deviceName);
    const merchant = await loadMerchantByUid(user.uid);
    if (!merchant) throw new Error('No se pudo cargar la tienda recién creada.');
    return { merchant, photoWarning };
  } catch (err) {
    const mapped = new Error(mapFirebaseError(err)) as Error & { seniat?: SeniatVerificationResult };
    const sErr = err as { seniat?: SeniatVerificationResult };
    if (sErr.seniat) mapped.seniat = sErr.seniat;
    throw mapped;
  }
}

export async function loginMerchant(payload: {
  email: string;
  password: string;
  deviceName: string;
}): Promise<
  | { status: 'authenticated'; merchant: MerchantAccount }
  | { status: 'needs_store_completion'; user: User }
> {
  await persistenceReady;
  try {
    const cred = await withTimeout(
      signInWithEmailAndPassword(auth, payload.email.trim().toLowerCase(), payload.password),
      'iniciar sesión en Firebase Auth',
      20000
    );
    const merchant = await loadMerchantByUid(cred.user.uid);
    if (!merchant) {
      return { status: 'needs_store_completion', user: cred.user };
    }
    await registerDeviceInFirestore(cred.user.uid, payload.deviceName);
    return { status: 'authenticated', merchant };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function redeemSecretKeyLogin(
  rawSecretKey: string,
  deviceName: string
): Promise<{ merchant: MerchantAccount }> {
  await persistenceReady;
  const key = rawSecretKey.trim().toUpperCase();
  if (!key) throw new Error('Introduce tu Secret Key o escanea el código QR.');
  try {
    const redeem = httpsCallable<{ secretKey: string }, { customToken?: string }>(
      functions,
      'redeemSecretKey'
    );
    const result = await withTimeout(
      redeem({ secretKey: key }),
      'validar Secret Key en Firebase Functions',
      20000
    );
    if (!result.data?.customToken) {
      throw new Error('Firebase no devolvió una credencial de sesión válida.');
    }
    const cred = await signInWithCustomToken(auth, result.data.customToken);
    const merchant = await loadMerchantByUid(cred.user.uid);
    if (!merchant) {
      await signOut(auth);
      throw new Error('No se encontró la tienda asociada a esta Secret Key.');
    }
    await registerDeviceInFirestore(cred.user.uid, deviceName);
    return { merchant };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'functions/not-found') {
      throw new Error(
        'La Cloud Function "redeemSecretKey" aún no está desplegada en Firebase. Inicia sesión con tu correo y contraseña.'
      );
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function sendResetPassword(email: string): Promise<void> {
  try {
    await sendPasswordResetEmail(auth, email.trim().toLowerCase());
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function logoutFirebase(): Promise<void> {
  await signOut(auth);
}

export async function updateProfile(payload: {
  phone?: string;
  description?: string;
  website?: string;
  address?: string;
  location?: StoreLocation;
  deliveryEnabled?: boolean;
  logoUrl?: string;
  logoFile?: File | null;
  suspended?: boolean;
}): Promise<{ merchant: MerchantAccount; warning?: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');

  const updates: Record<string, unknown> = { updated_at: serverTimestamp() };
  const publicUpdates: Record<string, unknown> = { updated_at: serverTimestamp() };
  let warning: string | undefined;

  if (typeof payload.phone === 'string' && payload.phone.trim()) {
    const normalized = normalizePhoneVE(payload.phone);
    if (!normalized) throw new Error('Número de teléfono venezolano inválido.');
    updates.telefono = normalized;
    publicUpdates.whatsapp_publico = normalized;
  }
  if (typeof payload.description === 'string') {
    const cleanDesc = payload.description.trim().slice(0, 500);
    if (cleanDesc.length < 5) {
      throw new Error('La descripción debe tener al menos 5 caracteres.');
    }
    updates.descripcion = cleanDesc;
    publicUpdates.descripcion = cleanDesc;
  }
  if (typeof payload.website === 'string') {
    const w = payload.website.trim().slice(0, 300);
    if (w && !/^https?:\/\//i.test(w)) {
      throw new Error('La página web debe comenzar con https:// o http://.');
    }
    updates.pagina_web = w;
    publicUpdates.pagina_web = w;
  }
  if (typeof payload.address === 'string') {
    const addr = payload.address.trim().slice(0, 300);
    updates.direccion = addr;
    publicUpdates.direccion = addr;
  }
  if (payload.location) {
    if (!isInsideVenezuela(payload.location.lat, payload.location.lng)) {
      throw new Error('La ubicación de la tienda debe permanecer dentro de Venezuela.');
    }
    updates.ubicacion_lat = payload.location.lat;
    updates.ubicacion_lng = payload.location.lng;
    updates.ubicacion_fuente = payload.location.source;
    publicUpdates.ubicacion_lat = payload.location.lat;
    publicUpdates.ubicacion_lng = payload.location.lng;
    publicUpdates.ubicacion_fuente = payload.location.source;
  }
  if (typeof payload.deliveryEnabled === 'boolean') {
    updates.delivery_habilitado = payload.deliveryEnabled;
    publicUpdates.delivery_habilitado = payload.deliveryEnabled;
  }
  if (typeof payload.suspended === 'boolean') {
    updates.cuenta_suspendida = payload.suspended;
    updates.estado_cuenta = payload.suspended ? 'suspendida' : 'activa';
    publicUpdates.cuenta_suspendida = payload.suspended;
  }
  if (payload.logoFile) {
    try {
      const uploaded = (await uploadImageCloudinary(payload.logoFile, user.uid, 'perfil')).slice(0, 1000);
      updates.foto_perfil = uploaded;
      publicUpdates.foto_perfil = uploaded;
      await updateAuthProfile(user, { photoURL: uploaded }).catch(() => undefined);
    } catch (uploadErr) {
      warning =
        uploadErr instanceof Error
          ? `Datos guardados, pero la imagen no pudo subirse a Cloudinary (${uploadErr.message}).`
          : 'Datos guardados sin actualizar imagen.';
    }
  } else if (typeof payload.logoUrl === 'string') {
    const cleanLogo = payload.logoUrl.slice(0, 1000);
    updates.foto_perfil = cleanLogo;
    publicUpdates.foto_perfil = cleanLogo;
  }

  try {
    const merchantRef = doc(db, COLLECTIONS.MERCHANTS, user.uid);
    const snap = await getDoc(merchantRef);
    if (!snap.exists()) {
      throw new Error('Comercio no encontrado en Firestore.');
    }
    const existingData = snap.data() as Record<string, unknown>;
    const slug = String(existingData.slug || buildStoreSlug(String(existingData.nombre_tienda || 'tienda'), user.uid));

    try {
      await updateDoc(merchantRef, updates);
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
      }
      throw err;
    }

    const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, slug);
    try {
      const pubSnap = await getDoc(pubRef);
      if (pubSnap.exists()) {
        await updateDoc(pubRef, publicUpdates);
      } else {
        await setDoc(pubRef, {
          vendedor_uid: user.uid,
          slug,
          nombre_tienda: String(existingData.nombre_tienda || 'Mi tienda'),
          tipo_documento: existingData.tipo_documento === 'CEDULA' ? 'CEDULA' : 'RIF',
          seniat_status: String(existingData.seniat_status || 'valid_format_seniat_unreachable'),
          descripcion: String(updates.descripcion ?? existingData.descripcion ?? 'Tienda en Venezuela'),
          pagina_web: String(updates.pagina_web ?? existingData.pagina_web ?? ''),
          direccion: String(updates.direccion ?? existingData.direccion ?? ''),
          ubicacion_lat: Number(updates.ubicacion_lat ?? existingData.ubicacion_lat ?? 10.4806),
          ubicacion_lng: Number(updates.ubicacion_lng ?? existingData.ubicacion_lng ?? -66.9036),
          ubicacion_fuente:
            (updates.ubicacion_fuente ?? existingData.ubicacion_fuente) === 'gps' ? 'gps' : 'map_click',
          delivery_habilitado: Boolean(updates.delivery_habilitado ?? existingData.delivery_habilitado),
          foto_perfil: String(updates.foto_perfil ?? existingData.foto_perfil ?? ''),
          whatsapp_publico: String(updates.telefono ?? existingData.telefono ?? '+584120000000'),
          verificado: Boolean(existingData.verificado),
          cuenta_suspendida: Boolean(updates.cuenta_suspendida ?? existingData.cuenta_suspendida),
          pais: 'VE',
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      }
    } catch (pubErr) {
      if (isPermissionDenied(pubErr)) {
        handleFirestoreError(pubErr, OperationType.WRITE, `${COLLECTIONS.PUBLIC_STORES}/${slug}`);
      }
    }

    const merchant = await loadMerchantByUid(user.uid);
    if (!merchant) throw new Error('No se pudo recargar el comercio.');
    return { merchant, warning };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function verifyMerchantIdentityWithAi(payload: {
  merchant: MerchantAccount;
  cedulaImage: string;
  rifImage?: string;
  faceFrames: string[];
  instructions: string[];
  videoDurationSec: number;
}): Promise<{ result: IdentityVerificationResult; merchant?: MerchantAccount }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para verificar tu cuenta.');

  let result: IdentityVerificationResult;
  try {
    result = await apiFetch<IdentityVerificationResult>('/api/merchant/verify-identity', {
      method: 'POST',
      body: JSON.stringify({
        docType: payload.merchant.docType,
        docNumber: payload.merchant.docNumber,
        sellerName: payload.merchant.sellerName,
        storeName: payload.merchant.storeName,
        cedulaImage: payload.cedulaImage,
        rifImage: payload.rifImage || '',
        faceFrames: payload.faceFrames,
        instructions: payload.instructions,
        videoDurationSec: payload.videoDurationSec,
      }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    throw new Error(
      msg && (msg.includes('tarde') || msg.includes('Cédula') || msg.includes('RIF') || msg.includes('videollamada'))
        ? msg
        : 'Las IAs de verificación de identidad no están disponibles en este momento. Por favor, inténtalo más tarde.'
    );
  }

  if (typeof result.verified !== 'boolean') {
    throw new Error(
      'Las IAs de verificación de identidad no están disponibles en este momento. Por favor, inténtalo más tarde.'
    );
  }

  if (!result.verified) {
    return { result };
  }

  const verifiedAt = new Date().toISOString().slice(0, 45);
  const summary = (result.summary || 'Identidad, documentos y videollamada aprobados por IA.')
    .trim()
    .slice(0, 290);

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, user.uid);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, payload.merchant.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);

  const batch = writeBatch(db);
  batch.update(merchantRef, {
    verificado: true,
    fecha_verificacion: verifiedAt,
    verificacion_resumen: summary,
    updated_at: serverTimestamp(),
  });
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      verificado: true,
      updated_at: serverTimestamp(),
    });
  }

  try {
    await withTimeout(batch.commit(), 'guardar verificación de cuenta', 20000);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
    }
    throw new Error(mapFirebaseError(err));
  }

  const updatedMerchant = await loadMerchantByUid(user.uid);
  if (!updatedMerchant) throw new Error('No se pudo recargar el perfil verificado.');
  return { result, merchant: updatedMerchant };
}

export async function upgradeMerchantToRif(
  merchant: MerchantAccount,
  rawRif: string
): Promise<{ merchant: MerchantAccount; seniat: SeniatVerificationResult }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');
  if (merchant.docType === 'RIF') {
    throw new Error('Tu cuenta ya se encuentra registrada con RIF.');
  }

  const seniat = await verifySeniat('RIF', rawRif);
  if (!seniat.valid) {
    const err = new Error(seniat.message) as Error & { seniat?: SeniatVerificationResult };
    err.seniat = seniat;
    throw err;
  }

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, user.uid);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, merchant.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);

  const batch = writeBatch(db);
  batch.update(merchantRef, {
    tipo_documento: 'RIF',
    rif_cedula: seniat.normalized,
    seniat_status: seniat.status,
    seniat_razon_social: (seniat.taxpayerName || '').slice(0, 200),
    tipo_comercio: 'SUPERMERCADO_GRANDE',
    updated_at: serverTimestamp(),
  });
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      tipo_documento: 'RIF',
      seniat_status: seniat.status,
      updated_at: serverTimestamp(),
    });
  }

  try {
    await withTimeout(batch.commit(), 'actualizar cuenta a RIF', 20000);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
    }
    throw new Error(mapFirebaseError(err));
  }

  const updated = await loadMerchantByUid(user.uid);
  if (!updated) throw new Error('No se pudo recargar el comercio actualizado.');
  return { merchant: updated, seniat };
}

export async function changeEmail(payload: {
  newEmail: string;
  currentPassword: string;
}): Promise<{ merchant: MerchantAccount }> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  try {
    await reauthenticateWithCredential(
      user,
      EmailAuthProvider.credential(user.email, payload.currentPassword)
    );
    const clean = payload.newEmail.trim().toLowerCase().slice(0, 150);
    try {
      await updateEmail(user, clean);
      await sendEmailVerification(user).catch(() => undefined);
    } catch (emailErr) {
      const code = (emailErr as { code?: string })?.code;
      if (code === 'auth/operation-not-allowed') {
        await verifyBeforeUpdateEmail(user, clean);
        throw new Error(
          `Te enviamos un enlace de confirmación a ${clean}. Ábrelo para completar el cambio de correo.`
        );
      }
      throw emailErr;
    }
    try {
      await updateDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid), {
        email: clean,
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
      }
      throw err;
    }
    const merchant = await loadMerchantByUid(user.uid);
    if (!merchant) throw new Error('Comercio no encontrado.');
    return { merchant };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function changePassword(payload: {
  currentPassword: string;
  newPassword: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  if (payload.newPassword.length < 8) {
    throw new Error('La nueva contraseña debe tener al menos 8 caracteres.');
  }
  try {
    await reauthenticateWithCredential(
      user,
      EmailAuthProvider.credential(user.email, payload.currentPassword)
    );
    await updatePassword(user, payload.newPassword);
    const secretBundle = await createEncryptedSecretKey(payload.newPassword);
    try {
      await updateDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid), {
        ...secretBundle.publicFields,
        updated_at: serverTimestamp(),
      });
      await setDoc(
        doc(db, COLLECTIONS.MERCHANTS, user.uid, COLLECTIONS.SECURITY, 'secretKey'),
        secretBundle.privateFields
      );
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
      }
      throw err;
    }
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function revealSecretKey(currentPassword: string): Promise<{ secretKey: string }> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
    const secRef = doc(db, COLLECTIONS.MERCHANTS, user.uid, COLLECTIONS.SECURITY, 'secretKey');
    let secSnap;
    try {
      secSnap = await getDoc(secRef);
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(
          err,
          OperationType.GET,
          `${COLLECTIONS.MERCHANTS}/${user.uid}/${COLLECTIONS.SECURITY}/secretKey`
        );
      }
      throw err;
    }
    let secret: string | null = null;
    if (secSnap.exists()) {
      try {
        secret = await decryptSecretKey(secSnap.data() as Record<string, unknown>, currentPassword);
      } catch {
        secret = null;
      }
    }
    if (!secret) {
      const generated = await createEncryptedSecretKey(currentPassword);
      try {
        await updateDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid), {
          ...generated.publicFields,
          updated_at: serverTimestamp(),
        });
        await setDoc(secRef, generated.privateFields);
      } catch (err) {
        if (isPermissionDenied(err)) {
          handleFirestoreError(err, OperationType.WRITE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
        }
        throw err;
      }
      secret = generated.secret;
    }
    return { secretKey: secret };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function requestAccountDeletion(payload: {
  currentPassword: string;
  confirmation: string;
}): Promise<{ merchant: MerchantAccount }> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  if (payload.confirmation.trim() !== 'ELIMINAR') {
    throw new Error('Escribe exactamente ELIMINAR para confirmar.');
  }
  try {
    await reauthenticateWithCredential(
      user,
      EmailAuthProvider.credential(user.email, payload.currentPassword)
    );
    try {
      const fn = httpsCallable(functions, 'requestAccountDeletion');
      await withTimeout(fn({ confirmacion: 'ELIMINAR' }), 'solicitar eliminación', 15000);
    } catch {
      // Fallback to Firestore deactivation flag if Cloud Function is not deployed
    }
    const merchantRef = doc(db, COLLECTIONS.MERCHANTS, user.uid);
    const snap = await getDoc(merchantRef);
    const slug = snap.exists() ? String((snap.data() as Record<string, unknown>).slug || '') : '';

    try {
      await updateDoc(merchantRef, {
        solicitud_eliminacion: true,
        cuenta_suspendida: true,
        estado_cuenta: 'eliminacion_solicitada',
        updated_at: serverTimestamp(),
      });
      if (slug) {
        await updateDoc(doc(db, COLLECTIONS.PUBLIC_STORES, slug), {
          cuenta_suspendida: true,
          updated_at: serverTimestamp(),
        }).catch(() => undefined);
      }
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
      }
      throw err;
    }

    const merchant = await loadMerchantByUid(user.uid);
    if (!merchant) throw new Error('Comercio no encontrado.');
    return { merchant };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

function mapProductDoc(id: string, p: Record<string, unknown>, fallbackUid: string): Product {
  const rawRate = Number(p.tasa_usd_ves || 0);
  const rawUsd = Number(p.precio_usd || 0);
  const rawVes = Number(p.precio_ves || 0);
  const rawStock = typeof p.stock === 'number' && Number.isFinite(p.stock) ? Math.max(0, Math.floor(p.stock)) : 10;
  return {
    id,
    merchantId: String(p.vendedor_uid || fallbackUid),
    storeName: String(p.nombre_tienda || ''),
    name: String(p.nombre || ''),
    description: String(p.descripcion || ''),
    category: String(p.categoria || 'Otros'),
    subcategory: String(p.subcategoria || ''),
    price: Number(p.precio || 0),
    currency: p.moneda === 'VES' ? 'VES' : 'USD',
    priceUsd: rawUsd > 0 || p.moneda === 'USD' ? rawUsd : null,
    priceVes: rawVes > 0 || p.moneda === 'VES' ? rawVes : null,
    exchangeRate: rawRate > 0 ? rawRate : null,
    stock: rawStock,
    imageUrl: String(p.foto_url || ''),
    imageSource: p.image_source === 'google_preset' ? 'google_preset' : 'upload',
    googleSourceUrl: typeof p.google_source_url === 'string' && p.google_source_url ? p.google_source_url : undefined,
    createdAt: toIsoDate(p.created_at),
  };
}

export async function getProducts(uid: string): Promise<{ products: Product[] }> {
  try {
    const snap = await withTimeout(
      getDocs(query(collection(db, COLLECTIONS.PRODUCTS), where('vendedor_uid', '==', uid))),
      'cargar productos',
      15000
    );
    const products = snap.docs
      .map((d) => mapProductDoc(d.id, d.data() as Record<string, unknown>, uid))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { products };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.LIST, COLLECTIONS.PRODUCTS);
    }
    return { products: [] };
  }
}

export async function createProduct(payload: {
  merchant: MerchantAccount;
  exchangeRate: number | null;
  name: string;
  description: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  stock: number;
  imageUrl: string;
  imageFile?: File | null;
  imageSource: 'upload' | 'google_preset';
  googleSourceUrl?: string;
}): Promise<{ product: Product; photoWarning?: string; moderation: ProductModerationResult }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para publicar productos.');

  const cleanName = payload.name.trim().slice(0, 120);
  const cleanDescription = payload.description.trim().slice(0, 500);
  const cleanCategory = payload.category.trim().slice(0, 60);
  const cleanSubcategory = payload.subcategory.trim().slice(0, 80);
  const cleanStock = Math.floor(Number(payload.stock));
  if (cleanName.length < 2) throw new Error('El nombre del producto debe tener al menos 2 caracteres.');
  if (cleanDescription.length < 5) {
    throw new Error('La descripción del producto debe tener al menos 5 caracteres.');
  }
  if (cleanCategory.length < 2) throw new Error('Selecciona una categoría válida.');
  if (cleanSubcategory.length < 1) throw new Error('Indica la subcategoría del producto.');
  if (!(payload.price > 0)) throw new Error('El precio debe ser mayor a 0.');
  if (!Number.isFinite(cleanStock) || cleanStock < 0 || cleanStock > 1000000) {
    throw new Error('Indica una cantidad disponible (stock) válida entre 0 y 1.000.000.');
  }

  if (payload.merchant.docType === 'CEDULA' && payload.imageSource !== 'google_preset') {
    throw new Error(
      'Comercios registrados con Cédula deben seleccionar una de las 7 opciones buscadas en Google.'
    );
  }

  if (!payload.imageUrl && !payload.imageFile) {
    throw new Error('Debes incluir una imagen válida para el producto.');
  }

  const moderation = await moderateProductContent({
    title: cleanName,
    description: cleanDescription,
    category: cleanCategory,
    subcategory: cleanSubcategory,
    imageUrl: payload.imageUrl,
  });
  if (!moderation.approved) {
    throw new ProductModerationBlockedError(moderation);
  }

  let finalImageUrl = payload.imageUrl;
  let photoWarning: string | undefined;

  if (payload.imageFile && payload.imageSource === 'upload') {
    try {
      finalImageUrl = await uploadImageCloudinary(payload.imageFile, user.uid, 'producto');
    } catch (uploadErr) {
      if (!finalImageUrl) {
        throw uploadErr;
      }
      photoWarning =
        'No se pudo subir a Cloudinary; se guardó la vista previa comprimida localmente.';
    }
  }

  if (!finalImageUrl) {
    throw new Error('Debes incluir una imagen válida para el producto.');
  }

  const rate = payload.exchangeRate && payload.exchangeRate > 0 ? payload.exchangeRate : null;
  const priceUsd =
    payload.currency === 'USD'
      ? payload.price
      : rate
        ? Number((payload.price / rate).toFixed(2))
        : null;
  const priceVes =
    payload.currency === 'VES'
      ? payload.price
      : rate
        ? Number((payload.price * rate).toFixed(2))
        : null;

  const docData = {
    vendedor_uid: user.uid,
    nombre_tienda: payload.merchant.storeName.slice(0, 100),
    slug_tienda: payload.merchant.slug,
    nombre: cleanName,
    descripcion: cleanDescription,
    categoria: cleanCategory,
    subcategoria: cleanSubcategory,
    precio: payload.price,
    moneda: payload.currency,
    precio_usd: priceUsd ?? 0,
    precio_ves: priceVes ?? 0,
    tasa_usd_ves: rate ?? 0,
    stock: cleanStock,
    foto_url: finalImageUrl.slice(0, 500000),
    image_source: payload.imageSource,
    google_source_url: (payload.googleSourceUrl || '').slice(0, 1000),
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  try {
    let ref;
    try {
      ref = await withTimeout(
        addDoc(collection(db, COLLECTIONS.PRODUCTS), docData),
        'guardar producto en Firestore',
        20000
      );
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.PRODUCTS);
      }
      throw err;
    }

    return {
      photoWarning,
      moderation,
      product: {
        id: ref.id,
        merchantId: user.uid,
        storeName: payload.merchant.storeName,
        name: cleanName,
        description: cleanDescription,
        category: cleanCategory,
        subcategory: cleanSubcategory,
        price: payload.price,
        currency: payload.currency,
        priceUsd,
        priceVes,
        exchangeRate: rate,
        stock: cleanStock,
        imageUrl: finalImageUrl,
        imageSource: payload.imageSource,
        googleSourceUrl: payload.googleSourceUrl,
        createdAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function updateProduct(payload: {
  product: Product;
  name: string;
  description: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  stock: number;
  exchangeRate: number | null;
}): Promise<{ product: Product }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para editar productos.');

  const cleanName = payload.name.trim().slice(0, 120);
  const cleanDescription = payload.description.trim().slice(0, 500);
  const cleanCategory = payload.category.trim().slice(0, 60);
  const cleanSubcategory = payload.subcategory.trim().slice(0, 80);
  const cleanStock = Math.floor(Number(payload.stock));
  if (cleanName.length < 2) throw new Error('El nombre del producto debe tener al menos 2 caracteres.');
  if (cleanDescription.length < 5) {
    throw new Error('La descripción del producto debe tener al menos 5 caracteres.');
  }
  if (cleanCategory.length < 2) throw new Error('Selecciona una categoría válida.');
  if (cleanSubcategory.length < 1) throw new Error('Indica la subcategoría.');
  if (!(payload.price > 0)) throw new Error('El precio debe ser mayor a 0.');
  if (!Number.isFinite(cleanStock) || cleanStock < 0 || cleanStock > 1000000) {
    throw new Error('Stock inválido (debe estar entre 0 y 1.000.000).');
  }

  const moderation = await moderateProductContent({
    title: cleanName,
    description: cleanDescription,
    category: cleanCategory,
    subcategory: cleanSubcategory,
    imageUrl: payload.product.imageUrl,
  });
  if (!moderation.approved) {
    throw new ProductModerationBlockedError(moderation);
  }

  const rate =
    payload.exchangeRate && payload.exchangeRate > 0
      ? payload.exchangeRate
      : payload.product.exchangeRate;
  const priceUsd =
    payload.currency === 'USD'
      ? payload.price
      : rate && rate > 0
        ? Number((payload.price / rate).toFixed(2))
        : 0;
  const priceVes =
    payload.currency === 'VES'
      ? payload.price
      : rate && rate > 0
        ? Number((payload.price * rate).toFixed(2))
        : 0;

  try {
    await updateDoc(doc(db, COLLECTIONS.PRODUCTS, payload.product.id), {
      nombre: cleanName,
      descripcion: cleanDescription,
      categoria: cleanCategory,
      subcategoria: cleanSubcategory,
      precio: payload.price,
      moneda: payload.currency,
      precio_usd: priceUsd,
      precio_ves: priceVes,
      tasa_usd_ves: rate && rate > 0 ? rate : 0,
      stock: cleanStock,
      updated_at: serverTimestamp(),
    });

    return {
      product: {
        ...payload.product,
        name: cleanName,
        description: cleanDescription,
        category: cleanCategory,
        subcategory: cleanSubcategory,
        price: payload.price,
        currency: payload.currency,
        priceUsd,
        priceVes,
        exchangeRate: rate && rate > 0 ? rate : null,
        stock: cleanStock,
      },
    };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.PRODUCTS}/${payload.product.id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function deleteProduct(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, COLLECTIONS.PRODUCTS, id));
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.DELETE, `${COLLECTIONS.PRODUCTS}/${id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

function mapOrderDoc(id: string, p: Record<string, unknown>, fallbackUid: string): Order {
  const items = Array.isArray(p.productos)
    ? p.productos.map((x: Record<string, unknown>) => ({
        productId: String(x.productId || ''),
        name: String(x.nombre || x.name || 'Producto'),
        quantity: Number(x.cantidad || x.quantity || 1),
        unitPriceUsd: Number(x.precio_usd || x.unitPriceUsd || 0),
      }))
    : [];
  return {
    id,
    merchantId: String(p.vendedor_uid || fallbackUid),
    customerName: String(p.nombre_cliente || 'Cliente'),
    deliveryAddress: String(p.direccion_entrega || 'No indicada'),
    items,
    totalUsd: Number(p.total_usd || 0),
    status: (p.estado as OrderStatus) || 'Pendiente',
    createdAt: toIsoDate(p.created_at),
  };
}

export async function getOrders(uid: string): Promise<{ orders: Order[] }> {
  try {
    const snap = await withTimeout(
      getDocs(query(collection(db, COLLECTIONS.ORDERS), where('vendedor_uid', '==', uid))),
      'cargar pedidos',
      15000
    );
    const orders = snap.docs
      .map((d) => mapOrderDoc(d.id, d.data() as Record<string, unknown>, uid))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { orders };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.LIST, COLLECTIONS.ORDERS);
    }
    return { orders: [] };
  }
}

export async function createOrder(payload: {
  merchantId: string;
  customerName: string;
  deliveryAddress: string;
  product: Product;
  quantity: number;
}): Promise<{ order: Order }> {
  const cleanCustomer = payload.customerName.trim().slice(0, 100);
  const cleanAddress = payload.deliveryAddress.trim().slice(0, 300);
  if (cleanCustomer.length < 2) throw new Error('Ingresa tu nombre completo (mínimo 2 caracteres).');
  if (cleanAddress.length < 4) throw new Error('Ingresa una dirección de entrega en Venezuela.');

  const unitPriceUsd =
    payload.product.priceUsd != null
      ? payload.product.priceUsd
      : payload.product.currency === 'USD'
        ? payload.product.price
        : payload.product.exchangeRate && payload.product.exchangeRate > 0
          ? Number((payload.product.price / payload.product.exchangeRate).toFixed(2))
          : 0;
  const totalUsd = Number((unitPriceUsd * payload.quantity).toFixed(2));
  const docData = {
    vendedor_uid: payload.merchantId,
    nombre_cliente: cleanCustomer,
    direccion_entrega: cleanAddress,
    productos: [
      {
        productId: payload.product.id,
        nombre: payload.product.name,
        cantidad: payload.quantity,
        precio_usd: unitPriceUsd,
      },
    ],
    total_usd: totalUsd,
    estado: 'Pendiente',
    created_at: serverTimestamp(),
  };

  try {
    const ref = await addDoc(collection(db, COLLECTIONS.ORDERS), docData);
    return {
      order: {
        id: ref.id,
        merchantId: payload.merchantId,
        customerName: cleanCustomer,
        deliveryAddress: cleanAddress,
        items: [
          {
            productId: payload.product.id,
            name: payload.product.name,
            quantity: payload.quantity,
            unitPriceUsd,
          },
        ],
        totalUsd,
        status: 'Pendiente',
        createdAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.ORDERS);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function updateOrderStatus(id: string, status: OrderStatus): Promise<void> {
  try {
    await updateDoc(doc(db, COLLECTIONS.ORDERS, id), { estado: status });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.ORDERS}/${id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

function mapReservationDoc(
  id: string,
  r: Record<string, unknown>,
  fallbackUid: string
): Reservation {
  return {
    id,
    merchantId: String(r.vendedor_uid || fallbackUid),
    storeSlug: String(r.slug_tienda || ''),
    customerName: String(r.nombre_cliente || 'Cliente'),
    customerPhone: String(r.telefono_cliente || ''),
    notes: String(r.notas || ''),
    productId: String(r.producto_id || ''),
    productName: String(r.producto_nombre || 'Producto'),
    quantity: Math.max(1, Number(r.cantidad || 1)),
    totalUsd: Number(r.total_usd || 0),
    pickupDate: String(r.fecha_retiro || ''),
    status: (r.estado as ReservationStatus) || 'Pendiente',
    createdAt: toIsoDate(r.created_at),
    updatedAt: toIsoDate(r.updated_at),
  };
}

export async function getReservations(uid: string): Promise<{ reservations: Reservation[] }> {
  try {
    const snap = await withTimeout(
      getDocs(query(collection(db, COLLECTIONS.RESERVATIONS), where('vendedor_uid', '==', uid))),
      'cargar reservas',
      15000
    );
    const reservations = snap.docs
      .map((d) => mapReservationDoc(d.id, d.data() as Record<string, unknown>, uid))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { reservations };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.LIST, COLLECTIONS.RESERVATIONS);
    }
    return { reservations: [] };
  }
}

export async function createReservation(payload: {
  merchantId: string;
  storeSlug: string;
  customerName: string;
  customerPhone: string;
  notes?: string;
  product: Product;
  quantity: number;
  pickupDate: string;
}): Promise<{ reservation: Reservation }> {
  const cleanCustomer = payload.customerName.trim().slice(0, 100);
  const normalizedPhone = normalizePhoneVE(payload.customerPhone) || payload.customerPhone.trim().slice(0, 25);
  const cleanNotes = (payload.notes || '').trim().slice(0, 300);
  const cleanDate = payload.pickupDate.trim().slice(0, 40);
  const qty = Math.min(99, Math.max(1, Math.floor(payload.quantity)));

  if (cleanCustomer.length < 2) throw new Error('Ingresa tu nombre completo (mínimo 2 caracteres).');
  if (normalizedPhone.length < 7) {
    throw new Error('Ingresa un teléfono venezolano válido. Ej: 04121234567.');
  }
  if (cleanDate.length < 4) throw new Error('Indica la fecha estimada de retiro o reserva.');
  if (payload.product.stock > 0 && qty > payload.product.stock) {
    throw new Error(`Solo hay ${payload.product.stock} unidades disponibles de este producto.`);
  }

  const unitPriceUsd =
    payload.product.priceUsd != null
      ? payload.product.priceUsd
      : payload.product.currency === 'USD'
        ? payload.product.price
        : payload.product.exchangeRate && payload.product.exchangeRate > 0
          ? Number((payload.product.price / payload.product.exchangeRate).toFixed(2))
          : 0;
  const totalUsd = Number((unitPriceUsd * qty).toFixed(2));

  const docData = {
    vendedor_uid: payload.merchantId,
    slug_tienda: payload.storeSlug,
    nombre_cliente: cleanCustomer,
    telefono_cliente: normalizedPhone,
    notas: cleanNotes,
    producto_id: payload.product.id,
    producto_nombre: payload.product.name.slice(0, 120),
    cantidad: qty,
    total_usd: totalUsd,
    fecha_retiro: cleanDate,
    estado: 'Pendiente',
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  try {
    const ref = await addDoc(collection(db, COLLECTIONS.RESERVATIONS), docData);
    const nowIso = new Date().toISOString();
    return {
      reservation: {
        id: ref.id,
        merchantId: payload.merchantId,
        storeSlug: payload.storeSlug,
        customerName: cleanCustomer,
        customerPhone: normalizedPhone,
        notes: cleanNotes,
        productId: payload.product.id,
        productName: payload.product.name,
        quantity: qty,
        totalUsd,
        pickupDate: cleanDate,
        status: 'Pendiente',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.RESERVATIONS);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function updateReservationStatus(
  id: string,
  status: ReservationStatus
): Promise<void> {
  try {
    await updateDoc(doc(db, COLLECTIONS.RESERVATIONS, id), {
      estado: status,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.RESERVATIONS}/${id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function loadPublicStoreBySlug(slug: string): Promise<{
  preview: PublicStorePreview;
  merchantId: string;
  phone: string;
} | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug || cleanSlug.length < 3 || !/^[a-z0-9-]+$/.test(cleanSlug)) {
    return null;
  }

  const path = `${COLLECTIONS.PUBLIC_STORES}/${cleanSlug}`;
  try {
    const snap = await withTimeout(
      getDoc(doc(db, COLLECTIONS.PUBLIC_STORES, cleanSlug)),
      'buscar tienda pública',
      15000
    );
    if (!snap.exists()) return null;

    const data = snap.data() as Record<string, unknown>;
    const vendedorUid = String(data.vendedor_uid || '');
    if (!vendedorUid) return null;

    const lat = typeof data.ubicacion_lat === 'number' ? data.ubicacion_lat : null;
    const lng = typeof data.ubicacion_lng === 'number' ? data.ubicacion_lng : null;
    const location: StoreLocation | null =
      lat !== null && lng !== null && isInsideVenezuela(lat, lng)
        ? {
            lat,
            lng,
            country: 'VE',
            source: data.ubicacion_fuente === 'gps' ? 'gps' : 'map_click',
          }
        : null;

    const { products } = await getProducts(vendedorUid);

    return {
      merchantId: vendedorUid,
      phone: String(data.whatsapp_publico || ''),
      preview: {
        storeName: String(data.nombre_tienda || 'Tienda'),
        slug: cleanSlug,
        docType: data.tipo_documento === 'CEDULA' ? 'CEDULA' : 'RIF',
        seniatStatus:
          (data.seniat_status as PublicStorePreview['seniatStatus']) ||
          'valid_format_seniat_unreachable',
        description: String(data.descripcion || ''),
        website: String(data.pagina_web || ''),
        address: String(data.direccion || ''),
        location,
        deliveryEnabled: Boolean(data.delivery_habilitado),
        logoUrl: String(data.foto_perfil || ''),
        verified: Boolean(data.verificado),
        suspended: Boolean(data.cuenta_suspendida),
        suspensionReason:
          typeof data.suspension_motivo === 'string' && data.suspension_motivo
            ? data.suspension_motivo
            : undefined,
        suspendedUntil:
          typeof data.suspension_hasta === 'string' && data.suspension_hasta
            ? data.suspension_hasta
            : undefined,
        products,
      },
    };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.GET, path);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function listActivePublicStores(): Promise<PublicStoreDirectoryItem[]> {
  try {
    const q = query(
      collection(db, COLLECTIONS.PUBLIC_STORES),
      where('cuenta_suspendida', '==', false),
      where('pais', '==', 'VE')
    );
    const snap = await withTimeout(getDocs(q), 'listar tiendas activas en Venezuela', 15000);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          slug: String(data.slug || d.id),
          storeName: String(data.nombre_tienda || 'Tienda'),
          docType: data.tipo_documento === 'CEDULA' ? ('CEDULA' as const) : ('RIF' as const),
          description: String(data.descripcion || ''),
          address: String(data.direccion || ''),
          deliveryEnabled: Boolean(data.delivery_habilitado),
          logoUrl: String(data.foto_perfil || ''),
          verified: Boolean(data.verificado),
          website: String(data.pagina_web || ''),
        };
      })
      .sort((a, b) => {
        if (a.verified !== b.verified) return a.verified ? -1 : 1;
        return a.storeName.localeCompare(b.storeName, 'es');
      });
  } catch (err) {
    if (isPermissionDenied(err)) {
      console.warn('No se pudo listar el directorio público de tiendas:', err);
    }
    return [];
  }
}

export async function getPublicStorePreview(
  merchant: MerchantAccount,
  products: Product[]
): Promise<PublicStorePreview> {
  return {
    storeName: merchant.storeName,
    slug: merchant.slug,
    docType: merchant.docType,
    seniatStatus: merchant.seniatStatus,
    description: merchant.description,
    website: merchant.website,
    address: merchant.address,
    location: merchant.location,
    deliveryEnabled: merchant.deliveryEnabled,
    logoUrl: merchant.logoUrl,
    verified: merchant.verified,
    suspended: merchant.suspended,
    suspensionReason: merchant.suspensionReason,
    suspendedUntil: merchant.suspendedUntil,
    products,
  };
}

export function subscribeMerchantProfile(
  uid: string,
  onUpdate: (merchant: MerchantAccount) => void
): () => void {
  const ref = doc(db, COLLECTIONS.MERCHANTS, uid);
  return onSnapshot(
    ref,
    async (snap) => {
      if (!snap.exists()) return;
      const devices = await listDevicesFromFirestore(uid);
      onUpdate(mapFirestoreMerchant(uid, snap.data() as Record<string, unknown>, devices));
    },
    (err) => {
      console.warn('Error en suscripción de perfil:', err);
    }
  );
}

function mapSupportChatDoc(id: string, d: Record<string, unknown>): SupportChatSession {
  const statusRaw = String(d.estado || 'waiting_admin');
  const status: SupportChatStatus =
    statusRaw === 'admin_connected' || statusRaw === 'closed' ? statusRaw : 'waiting_admin';
  return {
    id,
    merchantId: String(d.vendedor_uid || ''),
    storeName: String(d.nombre_tienda || 'Comercio'),
    storeSlug: String(d.slug_tienda || ''),
    merchantEmail: String(d.email_comercio || ''),
    docType: d.tipo_documento === 'CEDULA' ? 'CEDULA' : 'RIF',
    docNumber: String(d.rif_cedula || ''),
    verified: Boolean(d.verificado),
    suspended: Boolean(d.cuenta_suspendida),
    status,
    aiDisconnected: Boolean(d.ia_desconectada),
    assignedAdminUid: typeof d.admin_uid === 'string' && d.admin_uid ? d.admin_uid : undefined,
    assignedAdminName: typeof d.admin_nombre === 'string' && d.admin_nombre ? d.admin_nombre : undefined,
    lastMessagePreview: String(d.ultimo_mensaje || ''),
    closedBy: d.cerrado_por === 'admin' || d.cerrado_por === 'merchant' ? d.cerrado_por : undefined,
    closedAt: typeof d.closed_at === 'string' && d.closed_at ? d.closed_at : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

function mapSupportMessageDoc(id: string, d: Record<string, unknown>): SupportChatMessage {
  const roleRaw = String(d.remitente_rol || 'merchant');
  const senderRole: SupportChatMessage['senderRole'] =
    roleRaw === 'admin' || roleRaw === 'system' ? roleRaw : 'merchant';
  return {
    id,
    chatId: String(d.chat_id || ''),
    merchantId: String(d.vendedor_uid || ''),
    senderUid: String(d.remitente_uid || ''),
    senderRole,
    senderName: String(d.remitente_nombre || 'Usuario'),
    text: String(d.texto || ''),
    imageUrl: typeof d.imagen_url === 'string' && d.imagen_url ? d.imagen_url : undefined,
    createdAt: toIsoDate(d.created_at),
  };
}

function mapAiQuestionDoc(id: string, d: Record<string, unknown>): AiQuestionLog {
  return {
    id,
    merchantId: String(d.vendedor_uid || ''),
    storeName: String(d.nombre_tienda || 'Comercio'),
    docType: d.tipo_documento === 'CEDULA' ? 'CEDULA' : 'RIF',
    docNumber: String(d.rif_cedula || ''),
    question: String(d.pregunta || ''),
    aiReply: String(d.respuesta_ia || ''),
    imageUrl: typeof d.imagen_url === 'string' && d.imagen_url ? d.imagen_url : undefined,
    hasCanvasDraw: Boolean(d.tiene_dibujo_canvas),
    adminReply: typeof d.respuesta_admin === 'string' && d.respuesta_admin ? d.respuesta_admin : undefined,
    adminName: typeof d.admin_nombre === 'string' && d.admin_nombre ? d.admin_nombre : undefined,
    adminRepliedAt:
      typeof d.respondido_admin_at === 'string' && d.respondido_admin_at
        ? d.respondido_admin_at
        : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export async function logAiQuestionToFirestore(payload: {
  merchant: MerchantAccount;
  question: string;
  aiReply: string;
  imageUrl?: string;
  hasCanvasDraw: boolean;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.merchant.id) return;
  const cleanQuestion = payload.question.trim().slice(0, 1000) || 'Consulta visual con fotografía';
  const cleanReply = payload.aiReply.trim().slice(0, 4000);
  const storeName = payload.merchant.storeName.trim().slice(0, 100) || 'Comercio';

  const docPayload: Record<string, unknown> = {
    vendedor_uid: user.uid,
    nombre_tienda: storeName.length >= 2 ? storeName : 'Comercio',
    tipo_documento: payload.merchant.docType,
    rif_cedula: (payload.merchant.docNumber || 'SIN-DOC').slice(0, 30),
    pregunta: cleanQuestion,
    respuesta_ia: cleanReply,
    tiene_dibujo_canvas: Boolean(payload.hasCanvasDraw),
    respuesta_admin: '',
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  if (payload.imageUrl && payload.imageUrl.length <= 155000) {
    docPayload.imagen_url = payload.imageUrl;
  }

  try {
    await addDoc(collection(db, COLLECTIONS.AI_QUESTIONS), docPayload);
  } catch {
    // Non-blocking audit log
  }
}

export function subscribeAiQuestionsForAdmin(cb: (items: AiQuestionLog[]) => void): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.AI_QUESTIONS),
    (snap) => {
      const items = snap.docs
        .map((d) => mapAiQuestionDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      cb(items);
    },
    (err) => {
      console.warn('Error listando preguntas IA:', err);
    }
  );
}

export async function replyToAiQuestionAsAdmin(
  questionId: string,
  adminName: string,
  adminReply: string
): Promise<void> {
  const cleanReply = adminReply.trim().slice(0, 2000);
  if (!cleanReply) throw new Error('Escribe una respuesta para el comercio.');
  try {
    await updateDoc(doc(db, COLLECTIONS.AI_QUESTIONS, questionId), {
      respuesta_admin: cleanReply,
      admin_nombre: adminName.trim().slice(0, 100) || 'Administrador',
      respondido_admin_at: new Date().toISOString().slice(0, 45),
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.AI_QUESTIONS}/${questionId}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function requestHumanSupportChat(
  merchant: MerchantAccount,
  initialNote?: string
): Promise<SupportChatSession> {
  const user = auth.currentUser;
  if (!user || user.uid !== merchant.id) {
    throw new Error('Inicia sesión para solicitar ayuda humana de un administrador.');
  }

  const chatRef = doc(collection(db, COLLECTIONS.SUPPORT_CHATS));
  const cleanNote =
    (initialNote || '').trim().slice(0, 380) ||
    'Solicitó asistencia de un administrador humano en vivo.';
  const safeStore = merchant.storeName.trim().slice(0, 100) || 'Comercio';

  try {
    await setDoc(chatRef, {
      vendedor_uid: user.uid,
      nombre_tienda: safeStore.length >= 2 ? safeStore : 'Comercio',
      slug_tienda: merchant.slug,
      email_comercio: merchant.email.slice(0, 150),
      tipo_documento: merchant.docType,
      rif_cedula: (merchant.docNumber || 'SIN-DOC').slice(0, 30),
      verificado: Boolean(merchant.verified),
      cuenta_suspendida: Boolean(merchant.suspended),
      estado: 'waiting_admin',
      ia_desconectada: true,
      admin_uid: '',
      admin_nombre: '',
      ultimo_mensaje: cleanNote,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });

    await addDoc(collection(db, COLLECTIONS.SUPPORT_CHATS, chatRef.id, COLLECTIONS.SUPPORT_MESSAGES), {
      chat_id: chatRef.id,
      vendedor_uid: user.uid,
      remitente_uid: user.uid,
      remitente_rol: 'merchant',
      remitente_nombre: safeStore,
      texto: cleanNote,
      created_at: serverTimestamp(),
    });

    const nowIso = new Date().toISOString();
    return {
      id: chatRef.id,
      merchantId: user.uid,
      storeName: safeStore,
      storeSlug: merchant.slug,
      merchantEmail: merchant.email,
      docType: merchant.docType,
      docNumber: merchant.docNumber,
      verified: merchant.verified,
      suspended: merchant.suspended,
      status: 'waiting_admin',
      aiDisconnected: true,
      lastMessagePreview: cleanNote,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.SUPPORT_CHATS);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export function subscribeMerchantActiveSupportChat(
  uid: string,
  cb: (session: SupportChatSession | null) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.SUPPORT_CHATS), where('vendedor_uid', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const active = snap.docs
        .map((d) => mapSupportChatDoc(d.id, d.data() as Record<string, unknown>))
        .filter((s) => s.status !== 'closed')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      cb(active[0] || null);
    },
    (err) => {
      console.warn('Error en suscripción de soporte humano:', err);
    }
  );
}

export function subscribeAllSupportChatsForAdmin(cb: (chats: SupportChatSession[]) => void): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.SUPPORT_CHATS),
    (snap) => {
      const chats = snap.docs
        .map((d) => mapSupportChatDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      cb(chats);
    },
    (err) => {
      console.warn('Error cargando chats de soporte:', err);
    }
  );
}

export function subscribeSupportMessages(
  chatId: string,
  cb: (messages: SupportChatMessage[]) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.SUPPORT_CHATS, chatId, COLLECTIONS.SUPPORT_MESSAGES),
    (snap) => {
      const msgs = snap.docs
        .map((d) => mapSupportMessageDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      cb(msgs);
    },
    (err) => {
      console.warn('Error cargando mensajes de soporte:', err);
    }
  );
}

export async function sendSupportMessage(payload: {
  chatId: string;
  merchantId: string;
  senderRole: 'merchant' | 'admin' | 'system';
  senderName: string;
  text: string;
  imageUrl?: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');
  const cleanText = payload.text.trim().slice(0, 2000);
  if (!cleanText && !payload.imageUrl) {
    throw new Error('Escribe un mensaje o adjunta una fotografía.');
  }

  const msgData: Record<string, unknown> = {
    chat_id: payload.chatId,
    vendedor_uid: payload.merchantId,
    remitente_uid: user.uid,
    remitente_rol: payload.senderRole,
    remitente_nombre: payload.senderName.trim().slice(0, 100) || 'Usuario',
    texto: cleanText || '[Imagen adjunta]',
    created_at: serverTimestamp(),
  };

  if (payload.imageUrl && payload.imageUrl.length <= 195000) {
    msgData.imagen_url = payload.imageUrl;
  }

  const preview = (cleanText || 'Foto adjunta').slice(0, 380);
  try {
    await addDoc(
      collection(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId, COLLECTIONS.SUPPORT_MESSAGES),
      msgData
    );
    await updateDoc(doc(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId), {
      ultimo_mensaje: preview,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.WRITE,
        `${COLLECTIONS.SUPPORT_CHATS}/${payload.chatId}/${COLLECTIONS.SUPPORT_MESSAGES}`
      );
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function claimSupportChatAsAdmin(
  chatId: string,
  merchantId: string,
  admin: MerchantAccount
): Promise<void> {
  const adminName = (admin.storeName || admin.sellerName || 'Administrador').trim().slice(0, 100);
  const welcomeText = `${adminName} (Administrador) se ha conectado al chat. La IA permanecerá desconectada hasta cerrar la conversación.`;
  try {
    await updateDoc(doc(db, COLLECTIONS.SUPPORT_CHATS, chatId), {
      estado: 'admin_connected',
      ia_desconectada: true,
      admin_uid: admin.id,
      admin_nombre: adminName,
      ultimo_mensaje: welcomeText.slice(0, 380),
      updated_at: serverTimestamp(),
    });
    await addDoc(collection(db, COLLECTIONS.SUPPORT_CHATS, chatId, COLLECTIONS.SUPPORT_MESSAGES), {
      chat_id: chatId,
      vendedor_uid: merchantId,
      remitente_uid: admin.id,
      remitente_rol: 'system',
      remitente_nombre: 'Sistema AlExpressVE',
      texto: welcomeText,
      created_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.SUPPORT_CHATS}/${chatId}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function closeSupportChat(payload: {
  chatId: string;
  merchantId: string;
  closedBy: 'merchant' | 'admin';
  actorName: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');

  const closingText =
    payload.closedBy === 'admin'
      ? `Conversación cerrada por administrador (${payload.actorName}). La IA de ayuda se ha reactivado.`
      : `Conversación cerrada por el comercio (${payload.actorName}). La IA de ayuda se ha reactivado.`;

  try {
    await addDoc(
      collection(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId, COLLECTIONS.SUPPORT_MESSAGES),
      {
        chat_id: payload.chatId,
        vendedor_uid: payload.merchantId,
        remitente_uid: user.uid,
        remitente_rol: payload.closedBy === 'admin' ? 'system' : 'merchant',
        remitente_nombre: payload.actorName.trim().slice(0, 100) || 'Usuario',
        texto: closingText,
        created_at: serverTimestamp(),
      }
    );

    await updateDoc(doc(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId), {
      estado: 'closed',
      ia_desconectada: false,
      cerrado_por: payload.closedBy,
      closed_at: new Date().toISOString().slice(0, 45),
      ultimo_mensaje: closingText.slice(0, 380),
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.SUPPORT_CHATS}/${payload.chatId}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export function subscribeAllMerchantsForAdmin(cb: (merchants: MerchantAccount[]) => void): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.MERCHANTS),
    (snap) => {
      const list = snap.docs
        .map((d) => mapFirestoreMerchant(d.id, d.data() as Record<string, unknown>, []))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      cb(list);
    },
    (err) => {
      console.warn('Error cargando comercios para admin:', err);
    }
  );
}

async function postAdminChatNotice(
  chatId: string,
  merchantId: string,
  adminUid: string,
  text: string,
  chatExtraUpdates: Record<string, unknown>
) {
  const chatRef = doc(db, COLLECTIONS.SUPPORT_CHATS, chatId);
  await updateDoc(chatRef, {
    ...chatExtraUpdates,
    ultimo_mensaje: text.slice(0, 380),
    updated_at: serverTimestamp(),
  }).catch(() => undefined);

  await addDoc(collection(db, COLLECTIONS.SUPPORT_CHATS, chatId, COLLECTIONS.SUPPORT_MESSAGES), {
    chat_id: chatId,
    vendedor_uid: merchantId,
    remitente_uid: adminUid,
    remitente_rol: 'system',
    remitente_nombre: 'Moderación AlExpressVE',
    texto: text,
    created_at: serverTimestamp(),
  }).catch(() => undefined);
}

export async function adminGrantVerification(
  target: { id: string; slug: string; storeName: string },
  adminName: string,
  chatId?: string
): Promise<void> {
  const adminUid = auth.currentUser?.uid;
  if (!adminUid) throw new Error('Sesión de administrador no activa.');
  const nowIso = new Date().toISOString().slice(0, 45);
  const summary = `Verificado manualmente por administrador (${adminName.slice(0, 60)}).`.slice(0, 290);

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, target.id);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);

  const batch = writeBatch(db);
  batch.update(merchantRef, {
    verificado: true,
    fecha_verificacion: nowIso,
    verificacion_resumen: summary,
    updated_at: serverTimestamp(),
  });
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      verificado: true,
      updated_at: serverTimestamp(),
    });
  }

  try {
    await withTimeout(batch.commit(), 'otorgar verificación como administrador', 20000);
    if (chatId) {
      await postAdminChatNotice(
        chatId,
        target.id,
        adminUid,
        `El administrador ${adminName} otorgó la verificación oficial a ${target.storeName}.`,
        { verificado: true }
      );
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${target.id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function adminRevokeVerification(
  target: { id: string; slug: string; storeName: string },
  adminName: string,
  chatId?: string
): Promise<void> {
  const adminUid = auth.currentUser?.uid;
  if (!adminUid) throw new Error('Sesión de administrador no activa.');
  const summary = `Verificación retirada por administrador (${adminName.slice(0, 60)}).`.slice(0, 290);

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, target.id);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);

  const batch = writeBatch(db);
  batch.update(merchantRef, {
    verificado: false,
    verificacion_resumen: summary,
    updated_at: serverTimestamp(),
  });
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      verificado: false,
      updated_at: serverTimestamp(),
    });
  }

  try {
    await withTimeout(batch.commit(), 'retirar verificación como administrador', 20000);
    if (chatId) {
      await postAdminChatNotice(
        chatId,
        target.id,
        adminUid,
        `El administrador ${adminName} retiró la verificación de ${target.storeName}. Deberá verificarse nuevamente.`,
        { verificado: false }
      );
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${target.id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function adminSuspendMerchant(
  target: { id: string; slug: string; storeName: string },
  reason: string,
  durationHours: number,
  adminName: string,
  chatId?: string
): Promise<void> {
  const adminUid = auth.currentUser?.uid;
  if (!adminUid) throw new Error('Sesión de administrador no activa.');
  const cleanReason =
    reason.trim().slice(0, 280) || 'Baneo temporal aplicado por moderación administrativa.';
  const hours = Math.max(1, Math.min(8760, Math.round(durationHours || 24)));
  const untilIso = new Date(Date.now() + hours * 3600 * 1000).toISOString().slice(0, 45);

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, target.id);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);

  const batch = writeBatch(db);
  batch.update(merchantRef, {
    cuenta_suspendida: true,
    estado_cuenta: 'suspendida',
    suspension_motivo: cleanReason,
    suspension_hasta: untilIso,
    updated_at: serverTimestamp(),
  });
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      cuenta_suspendida: true,
      suspension_motivo: cleanReason,
      suspension_hasta: untilIso,
      updated_at: serverTimestamp(),
    });
  }

  try {
    await withTimeout(batch.commit(), 'suspender cuenta temporalmente', 20000);
    if (chatId) {
      await postAdminChatNotice(
        chatId,
        target.id,
        adminUid,
        `Baneo temporal aplicado a ${target.storeName} por ${hours}h (${adminName}). Motivo: ${cleanReason}`,
        { cuenta_suspendida: true }
      );
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${target.id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function adminUnsuspendMerchant(
  target: { id: string; slug: string; storeName: string },
  adminName: string,
  chatId?: string
): Promise<void> {
  const adminUid = auth.currentUser?.uid;
  if (!adminUid) throw new Error('Sesión de administrador no activa.');

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, target.id);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);

  const batch = writeBatch(db);
  batch.update(merchantRef, {
    cuenta_suspendida: false,
    estado_cuenta: 'activa',
    suspension_motivo: '',
    suspension_hasta: '',
    updated_at: serverTimestamp(),
  });
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      cuenta_suspendida: false,
      suspension_motivo: '',
      suspension_hasta: '',
      updated_at: serverTimestamp(),
    });
  }

  try {
    await withTimeout(batch.commit(), 'reactivar cuenta suspendida', 20000);
    if (chatId) {
      await postAdminChatNotice(
        chatId,
        target.id,
        adminUid,
        `El administrador ${adminName} levantó la suspensión de ${target.storeName}. La tienda vuelve a estar activa.`,
        { cuenta_suspendida: false }
      );
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${target.id}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}
