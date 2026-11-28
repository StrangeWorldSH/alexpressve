import emailjs from '@emailjs/browser';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  linkWithCredential,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signInWithPopup,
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
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import {
  CLOUDINARY_CONFIG,
  COLLECTIONS,
  EMAILJS_CONFIG,
  auth,
  db,
  functions,
  persistenceReady,
} from './firebase';
import { isInsideVenezuela } from './venezuela';
import type {
  DeviceRecord,
  DocType,
  ExchangeRateInfo,
  GeoCheckResult,
  GoogleImageOption,
  HelpChatMessage,
  MerchantAccount,
  Order,
  OrderStatus,
  Product,
  PublicStorePreview,
  SeniatVerificationResult,
  StoreLocation,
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
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    const fn = (val as { toDate?: () => Date }).toDate;
    if (typeof fn === 'function') return fn().toISOString();
  }
  return new Date().toISOString();
}

export function mapFirebaseError(error: unknown): string {
  const err = error as { code?: string; message?: string };
  if (err?.message?.startsWith('TIEMPO_AGOTADO:')) {
    const op = err.message.split(':').slice(1).join(':');
    return `Firebase tardó demasiado al ${op}. Revisa tu conexión o las reglas de Firestore e inténtalo de nuevo.`;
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
      'El navegador o el recuadro bloqueó la ventana de Google. Abre la app en una pestaña independiente o permite ventanas emergentes.',
    'auth/unauthorized-domain': `El dominio "${
      typeof window !== 'undefined' ? window.location.hostname : ''
    }" aún no está autorizado en Firebase Authentication (MarketplaceOmnicanal). Agrégalo en Firebase Console → Authentication → Settings → Dominios autorizados, o regístrate con correo y contraseña.`,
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

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      headers.set('Authorization', `Bearer ${idToken}`);
    } catch {
      // Public endpoints don't require a Firebase ID token
    }
  }
  const resp = await fetch(url, { ...options, headers });
  const data = (await resp.json().catch(() => ({}))) as T & {
    error?: string;
    seniat?: SeniatVerificationResult;
  };
  if (!resp.ok) {
    const err = new Error(data.error || `Error ${resp.status}`) as Error & {
      seniat?: SeniatVerificationResult;
    };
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

export async function getExchangeRate(forceFresh = false): Promise<ExchangeRateInfo> {
  try {
    return await apiFetch<ExchangeRateInfo>(`/api/exchange-rate${forceFresh ? '?fresh=1' : ''}`, {
      cache: 'no-store',
    });
  } catch {
    const endpoints = [
      { url: 'https://ve.dolarapi.com/v1/dolares/oficial', source: 'BCV Oficial (dolarapi)' },
      { url: 'https://ve.dolarapi.com/v1/dolares/paralelo', source: 'Referencia Paralelo (dolarapi)' },
    ];
    for (const ep of endpoints) {
      try {
        const r = await fetch(ep.url, { cache: 'no-store' });
        if (!r.ok) continue;
        const d = (await r.json()) as { promedio?: number; price?: number; venta?: number; fechaActualizacion?: string };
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
}

export async function getMapsConfig(): Promise<{ apiKey: string }> {
  try {
    return await apiFetch<{ apiKey: string }>('/api/maps-config');
  } catch {
    return { apiKey: (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string) || '' };
  }
}

export async function checkVenezuelaGeo(coords?: { lat: number; lng: number }): Promise<GeoCheckResult> {
  const qs = coords
    ? `?lat=${encodeURIComponent(coords.lat)}&lng=${encodeURIComponent(coords.lng)}`
    : '';
  try {
    return await apiFetch<GeoCheckResult>(`/api/geo/check-venezuela${qs}`);
  } catch {
    const inside = coords ? isInsideVenezuela(coords.lat, coords.lng) : null;
    if (coords && inside === false) {
      return {
        allowed: false,
        countryCode: null,
        inVenezuelaByCoords: false,
        message: 'La ubicación seleccionada está fuera del territorio de Venezuela.',
      };
    }
    return {
      allowed: true,
      countryCode: 'VE',
      inVenezuelaByCoords: inside,
      message: 'Operación exclusiva para Venezuela habilitada.',
    };
  }
}

function buildStaticHelpReply(
  message: string,
  context: { screen: 'auth' | 'dashboard'; docType?: DocType; isAndroid: boolean }
): string {
  const q = message.toLowerCase();
  if (q.includes('ubic') || q.includes('gps') || q.includes('mapa')) {
    return 'Para fijar tu tienda en Venezuela: presiona "Ubicarme" y concede el permiso de ubicación en tu navegador (icono del candado junto a la URL). También puedes hacer clic directo en el mapa de Venezuela o arrastrar el pin hasta tu dirección.';
  }
  if (q.includes('seniat') || q.includes('rif') || q.includes('cédula') || q.includes('cedula')) {
    return 'AlExpressVE valida el formato y dígito verificador Módulo 11 oficial del SENIAT. Con RIF puedes subir fotos propias de tus productos o buscar en Google; con Cédula debes buscar el nombre exacto del producto y elegir una de las 7 opciones predeterminadas.';
  }
  if (q.includes('android') || q.includes('windows') || q.includes('registrar') || q.includes('crear tienda')) {
    return context.isAndroid
      ? 'Estás en Android: por seguridad de la plataforma, en Android solo aparece Iniciar sesión (correo/contraseña, Google o Secret Key / QR). Para crear una tienda nueva ingresa desde Windows o PC.'
      : 'En Windows/PC están habilitadas tanto "Iniciar sesión" como "Crear tienda". Una vez completes el registro en Venezuela, el sistema te lleva al inicio de sesión.';
  }
  if (q.includes('7') || q.includes('producto') || q.includes('imagen') || q.includes('foto')) {
    return 'Si tu tienda está registrada con Cédula, en "Nuevo producto" escribe el nombre exacto del artículo, pulsa buscar y selecciona 1 de las 7 opciones devueltas. Si tienes RIF, además puedes subir fotos reales desde tu dispositivo.';
  }
  if (q.includes('bcv') || q.includes('dolar') || q.includes('dólar') || q.includes('tasa')) {
    return 'La tasa USD/VES se actualiza automáticamente desde el BCV oficial (y puedes refrescarla manualmente con el botón de tasa en tiempo real) para convertir precios entre dólares y bolívares.';
  }
  if (q.includes('qr') || q.includes('secret') || q.includes('clave') || q.includes('dispositivo')) {
    return 'En Configuración puedes revelar o copiar tu Secret Key cifrada con AES-GCM y generar un QR para vincular rápidamente tu sesión en Android sin escribir la contraseña.';
  }
  if (q.includes('vendedor') || q.includes('público') || q.includes('publico') || q.includes('privado')) {
    return 'Tu nombre personal de vendedor es estrictamente interno para validación de la cuenta y nunca se muestra en el enlace público ni en la app de clientes.';
  }
  return 'Estoy disponible para ayudarte con AlExpressVE en Venezuela: registro con RIF o Cédula (SENIAT), ubicación en el mapa, catálogo con 7 opciones, tasa BCV en tiempo real o vinculación por QR. ¿Sobre qué apartado necesitas ayuda?';
}

export async function askHelpAssistant(payload: {
  message: string;
  history: HelpChatMessage[];
  context: { screen: 'auth' | 'dashboard'; docType?: DocType; isAndroid: boolean };
}): Promise<{ reply: string }> {
  try {
    return await apiFetch<{ reply: string }>('/api/help-ai', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch {
    return { reply: buildStaticHelpReply(payload.message, payload.context) };
  }
}

export async function verifySeniat(docType: DocType, docNumber: string): Promise<SeniatVerificationResult> {
  try {
    return await apiFetch<SeniatVerificationResult>('/api/seniat/verify', {
      method: 'POST',
      body: JSON.stringify({ docType, docNumber }),
    });
  } catch (err) {
    // If server returned structured SENIAT rejection, surface it
    const withSeniat = err as Error & { seniat?: SeniatVerificationResult };
    if (withSeniat.seniat) throw err;

    // Static hosting (GitHub Pages) fallback using Venezuelan SENIAT Modulo-11 algorithm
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
}

export async function searchGoogleProductImages(queryText: string): Promise<{
  query: string;
  options: GoogleImageOption[];
  groundedWithGemini: boolean;
}> {
  try {
    return await apiFetch('/api/products/google-image-search', {
      method: 'POST',
      body: JSON.stringify({ query: queryText }),
    });
  } catch {
    const clean = queryText.trim();
    const collected: GoogleImageOption[] = [];

    // Public CORS-enabled product & image search fallback for static hosting (GitHub Pages)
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
      // ignore and try Wikimedia Commons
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

const MERCHANT_COLLECTION_CANDIDATES = [COLLECTIONS.MERCHANTS, 'vendedores', 'tenants'] as const;

async function getActiveMerchantCollection(uid: string): Promise<string> {
  for (const col of MERCHANT_COLLECTION_CANDIDATES) {
    try {
      const snap = await withTimeout(getDoc(doc(db, col, uid)), 'consultar comercio', 15000);
      if (snap.exists()) return col;
    } catch (err) {
      if (!isPermissionDenied(err)) throw err;
    }
  }
  return COLLECTIONS.MERCHANTS;
}

async function saveMerchantDocWithFallback(
  uid: string,
  data: Record<string, unknown>,
  merge = false
): Promise<string> {
  const candidates = [COLLECTIONS.MERCHANTS, 'vendedores', 'tenants'];
  let lastErr: unknown;
  for (const col of candidates) {
    try {
      await withTimeout(
        setDoc(doc(db, col, uid), data, merge ? { merge: true } : {}),
        'guardar el comercio en Firestore',
        25000
      );
      return col;
    } catch (err) {
      lastErr = err;
      if (!isPermissionDenied(err)) throw err;
    }
  }
  throw lastErr;
}

function getLocalDeviceId(): string {
  let id = localStorage.getItem('aev_device_id');
  if (!id) {
    id = crypto.randomUUID
      ? crypto.randomUUID()
      : bytesToHex(crypto.getRandomValues(new Uint8Array(12)));
    localStorage.setItem('aev_device_id', id);
  }
  return id;
}

async function registerDeviceInFirestore(
  uid: string,
  deviceName: string,
  merchantCol: string = COLLECTIONS.MERCHANTS
): Promise<void> {
  const id = getLocalDeviceId();
  try {
    await setDoc(
      doc(db, merchantCol, uid, COLLECTIONS.DEVICES, id),
      {
        id,
        nombre: deviceName,
        user_agent: navigator.userAgent.slice(0, 220),
        ultimo_acceso: serverTimestamp(),
        creado_en: serverTimestamp(),
      },
      { merge: true }
    );
  } catch {
    // Subcollection optional depending on rules
  }
}

async function listDevicesFromFirestore(
  uid: string,
  merchantCol: string = COLLECTIONS.MERCHANTS
): Promise<DeviceRecord[]> {
  try {
    const snap = await getDocs(collection(db, merchantCol, uid, COLLECTIONS.DEVICES));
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
    sellerName: String(data.nombre_vendedor || data.sellerName || 'Vendedor'),
    storeName: String(data.nombre_tienda || data.nombre_comercio || 'Mi tienda'),
    slug,
    docType,
    docNumber: String(data.rif_cedula || data.rif_o_cedula || ''),
    seniatStatus:
      (data.seniat_status as MerchantAccount['seniatStatus']) || 'valid_format_seniat_unreachable',
    seniatTaxpayerName:
      typeof data.seniat_razon_social === 'string' ? data.seniat_razon_social : null,
    phone: String(data.telefono || data.whatsapp_telefono || ''),
    email: String(data.email || auth.currentUser?.email || ''),
    description: String(data.descripcion || data.biografia || ''),
    website: String(data.pagina_web || data.website || ''),
    address: String(data.direccion || data.direccion_tienda || ''),
    location,
    deliveryEnabled: Boolean(data.delivery_habilitado),
    logoUrl: String(data.foto_perfil || data.foto_negocio || ''),
    suspended: Boolean(data.cuenta_suspendida),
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
  let lastUnexpectedErr: unknown = null;
  for (const col of MERCHANT_COLLECTION_CANDIDATES) {
    try {
      const snap = await withTimeout(getDoc(doc(db, col, uid)), 'consultar el comercio', 15000);
      if (snap.exists()) {
        const devices = await listDevicesFromFirestore(uid, col);
        return mapFirestoreMerchant(uid, snap.data() as Record<string, unknown>, devices);
      }
    } catch (err) {
      if (!isPermissionDenied(err)) {
        lastUnexpectedErr = err;
      }
    }
  }
  if (lastUnexpectedErr) throw lastUnexpectedErr;
  return null;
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
  const normalizedPhone = normalizePhoneVE(payload.phone);

  if (cleanSeller.length < 2) throw new Error('Introduce el nombre completo del vendedor.');
  if (cleanStore.length < 2) throw new Error('Introduce el nombre de la tienda.');
  if (!normalizedPhone) throw new Error('Número de teléfono venezolano inválido. Ej: 04121234567.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Correo electrónico inválido.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (cleanDesc.length < 5) {
    throw new Error('Agrega una descripción breve de la tienda (mínimo 5 caracteres).');
  }
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error(
      'Selecciona la ubicación de tu tienda dentro del mapa de Venezuela (usa "Ubicarme" o marca un punto en el mapa).'
    );
  }

  try {
    const emailSnap = await withTimeout(
      getDocs(query(collection(db, COLLECTIONS.MERCHANTS), where('email', '==', cleanEmail))),
      'verificar correo disponible',
      12000
    );
    if (!emailSnap.empty) {
      throw new Error('Este correo ya tiene una tienda registrada en AlExpressVE.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('ya tiene una tienda')) {
      throw err;
    }
    // Rules may forbid unauthenticated collection queries; continue to Auth check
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
  email: string;
  password: string;
  description: string;
  location: StoreLocation | null;
  verifiedSeniat?: SeniatVerificationResult;
}): Promise<{
  email: string;
  storeName: string;
  seniat: SeniatVerificationResult;
}> {
  await persistenceReady;

  const cleanSeller = payload.sellerName.trim();
  const cleanStore = payload.storeName.trim();
  const cleanEmail = payload.email.trim().toLowerCase();
  const cleanDesc = payload.description.trim();
  const normalizedPhone = normalizePhoneVE(payload.phone);

  if (cleanSeller.length < 2) throw new Error('Introduce el nombre completo del vendedor.');
  if (cleanStore.length < 2) throw new Error('Introduce el nombre de la tienda.');
  if (!normalizedPhone) throw new Error('Número de teléfono venezolano inválido. Ej: 04121234567.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Correo electrónico inválido.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (cleanDesc.length < 5) {
    throw new Error('Agrega una descripción breve de la tienda (mínimo 5 caracteres).');
  }
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error(
      'Selecciona la ubicación de tu tienda dentro del mapa de Venezuela (usa "Ubicarme" o marca un punto en el mapa).'
    );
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
      // Recover incomplete Auth accounts that don't yet have a store in comercios_alexpress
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
            'Este correo ya existe en Firebase Authentication (MarketplaceOmnicanal) con otra contraseña o con Google. Puedes entrar en "Iniciar sesión", restablecer tu contraseña o usar "Registrarme con Google".'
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
    const baseSlug = slugify(cleanStore);
    const slug = `${baseSlug}-${uid.slice(0, 5).toLowerCase()}`;
    const secretBundle = await createEncryptedSecretKey(payload.password);

    const merchantDoc = {
      uid,
      nombre_vendedor: cleanSeller, // Interno: nunca se muestra en la app pública de clientes
      nombre_tienda: cleanStore,
      nombre_comercio: cleanStore,
      tipo_documento: payload.docType,
      rif_cedula: seniat.normalized,
      rif_o_cedula: seniat.normalized,
      seniat_status: seniat.status,
      seniat_razon_social: seniat.taxpayerName || null,
      telefono: normalizedPhone,
      whatsapp_telefono: normalizedPhone,
      email: cleanEmail,
      descripcion: cleanDesc,
      biografia: cleanDesc,
      slug,
      url_tienda: `${locationOriginSafe()}?tienda=${encodeURIComponent(slug)}`,
      tipo_comercio: payload.docType === 'RIF' ? 'SUPERMERCADO_GRANDE' : 'PEQUENO_NEGOCIO',
      rol: 'vendedor',
      pais: 'VE',
      ubicacion_lat: payload.location.lat,
      ubicacion_lng: payload.location.lng,
      ubicacion_fuente: payload.location.source,
      verificado: true,
      cuenta_suspendida: false,
      delivery_habilitado: false,
      direccion: '',
      foto_perfil: '',
      pagina_web: '',
      ...secretBundle.publicFields,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let targetCol: string;
    try {
      targetCol = await saveMerchantDocWithFallback(uid, merchantDoc, false);
    } catch (writeErr) {
      if (createdNewAuthUser) {
        await credUser.delete().catch(() => undefined);
      } else {
        await signOut(auth).catch(() => undefined);
      }
      throw writeErr;
    }

    try {
      await setDoc(doc(db, targetCol, uid, COLLECTIONS.SECURITY, 'secretKey'), secretBundle.privateFields);
    } catch {
      // Optional subcollection
    }

    // Requerimiento: una vez registrado, se lleva a iniciar sesión
    await signOut(auth);

    return {
      email: cleanEmail,
      storeName: cleanStore,
      seniat,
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
> {
  await persistenceReady;
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, provider);
    const merchant = await loadMerchantByUid(cred.user.uid);
    if (merchant) {
      const col = await getActiveMerchantCollection(cred.user.uid);
      await registerDeviceInFirestore(cred.user.uid, deviceName, col);
      return { status: 'authenticated', merchant };
    }
    return { status: 'needs_store_completion', user: cred.user };
  } catch (err) {
    const mapped = new Error(mapFirebaseError(err)) as Error & { code?: string };
    const code = (err as { code?: string })?.code;
    if (code) mapped.code = code;
    throw mapped;
  }
}

export async function completeGoogleMerchantRegistration(payload: {
  sellerName: string;
  storeName: string;
  docType: DocType;
  docNumber: string;
  phone: string;
  password: string;
  description: string;
  location: StoreLocation | null;
  logoFile?: File | null;
  deviceName: string;
}): Promise<{ merchant: MerchantAccount; photoWarning?: string }> {
  await persistenceReady;
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error('Tu sesión de Google no está activa. Vuelve a pulsar "Registrarme con Google".');
  }

  const cleanSeller = payload.sellerName.trim();
  const cleanStore = payload.storeName.trim();
  const cleanDesc = payload.description.trim();
  const normalizedPhone = normalizePhoneVE(payload.phone);

  if (cleanSeller.length < 2) throw new Error('Introduce el nombre del vendedor.');
  if (cleanStore.length < 2) throw new Error('Introduce el nombre de la tienda.');
  if (!normalizedPhone) throw new Error('Teléfono venezolano inválido. Ej: 04121234567.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (cleanDesc.length < 5) throw new Error('Agrega una descripción breve de la tienda.');
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error('Marca la ubicación exacta de tu tienda en el mapa de Venezuela.');
  }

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

    let fotoUrl = '';
    let photoWarning: string | undefined;
    if (payload.logoFile) {
      try {
        fotoUrl = await uploadImageCloudinary(payload.logoFile, user.uid, 'negocio');
      } catch (uploadErr) {
        photoWarning =
          uploadErr instanceof Error
            ? `El comercio se guardó, pero la imagen no pudo subirse a Cloudinary (${uploadErr.message}).`
            : 'El comercio se guardó sin imagen.';
      }
    }

    const secretBundle = await createEncryptedSecretKey(payload.password);
    const slug = `${slugify(cleanStore)}-${user.uid.slice(0, 5).toLowerCase()}`;
    const merchantDoc = {
      uid: user.uid,
      nombre_vendedor: cleanSeller,
      nombre_tienda: cleanStore,
      nombre_comercio: cleanStore,
      tipo_documento: payload.docType,
      rif_cedula: seniat.normalized,
      rif_o_cedula: seniat.normalized,
      seniat_status: seniat.status,
      seniat_razon_social: seniat.taxpayerName || null,
      telefono: normalizedPhone,
      whatsapp_telefono: normalizedPhone,
      email: user.email.toLowerCase(),
      descripcion: cleanDesc,
      biografia: cleanDesc,
      slug,
      url_tienda: `${locationOriginSafe()}?tienda=${encodeURIComponent(slug)}`,
      tipo_comercio: payload.docType === 'RIF' ? 'SUPERMERCADO_GRANDE' : 'PEQUENO_NEGOCIO',
      rol: 'vendedor',
      proveedor_registro: 'google',
      pais: 'VE',
      ubicacion_lat: payload.location.lat,
      ubicacion_lng: payload.location.lng,
      ubicacion_fuente: payload.location.source,
      verificado: true,
      cuenta_suspendida: false,
      delivery_habilitado: false,
      direccion: '',
      foto_perfil: fotoUrl,
      foto_negocio: fotoUrl,
      pagina_web: '',
      ...secretBundle.publicFields,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const targetCol = await saveMerchantDocWithFallback(user.uid, merchantDoc, true);
    try {
      await setDoc(
        doc(db, targetCol, user.uid, COLLECTIONS.SECURITY, 'secretKey'),
        secretBundle.privateFields,
        { merge: true }
      );
    } catch {
      // Optional subcollection
    }
    await registerDeviceInFirestore(user.uid, payload.deviceName, targetCol);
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
    const col = await getActiveMerchantCollection(cred.user.uid);
    await registerDeviceInFirestore(cred.user.uid, payload.deviceName, col);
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
    const col = await getActiveMerchantCollection(cred.user.uid);
    await registerDeviceInFirestore(cred.user.uid, deviceName, col);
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

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  let warning: string | undefined;

  if (typeof payload.phone === 'string' && payload.phone.trim()) {
    const normalized = normalizePhoneVE(payload.phone);
    if (!normalized) throw new Error('Número de teléfono venezolano inválido.');
    updates.telefono = normalized;
    updates.whatsapp_telefono = normalized;
  }
  if (typeof payload.description === 'string') {
    updates.descripcion = payload.description.trim().slice(0, 500);
    updates.biografia = payload.description.trim().slice(0, 500);
  }
  if (typeof payload.website === 'string') {
    const w = payload.website.trim();
    if (w && !/^https?:\/\//i.test(w)) {
      throw new Error('La página web debe comenzar con https:// o http://.');
    }
    updates.pagina_web = w;
  }
  if (typeof payload.address === 'string') {
    updates.direccion = payload.address.trim().slice(0, 300);
  }
  if (payload.location) {
    if (!isInsideVenezuela(payload.location.lat, payload.location.lng)) {
      throw new Error('La ubicación de la tienda debe permanecer dentro de Venezuela.');
    }
    updates.pais = 'VE';
    updates.ubicacion_lat = payload.location.lat;
    updates.ubicacion_lng = payload.location.lng;
    updates.ubicacion_fuente = payload.location.source;
  }
  if (typeof payload.deliveryEnabled === 'boolean') {
    updates.delivery_habilitado = payload.deliveryEnabled;
  }
  if (typeof payload.suspended === 'boolean') {
    updates.cuenta_suspendida = payload.suspended;
    updates.estado_cuenta = payload.suspended ? 'suspendida' : 'activa';
  }
  if (payload.logoFile) {
    try {
      const uploaded = await uploadImageCloudinary(payload.logoFile, user.uid, 'perfil');
      updates.foto_perfil = uploaded;
      updates.foto_negocio = uploaded;
      await updateAuthProfile(user, { photoURL: uploaded }).catch(() => undefined);
    } catch (uploadErr) {
      warning =
        uploadErr instanceof Error
          ? `Datos guardados, pero la imagen no pudo subirse a Cloudinary (${uploadErr.message}).`
          : 'Datos guardados sin actualizar imagen.';
    }
  } else if (typeof payload.logoUrl === 'string') {
    updates.foto_perfil = payload.logoUrl;
  }

  try {
    await saveMerchantDocWithFallback(user.uid, updates, true);
    const merchant = await loadMerchantByUid(user.uid);
    if (!merchant) throw new Error('No se pudo recargar el comercio.');
    return { merchant, warning };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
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
    const clean = payload.newEmail.trim().toLowerCase();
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
    await saveMerchantDocWithFallback(user.uid, { email: clean, updated_at: new Date().toISOString() }, true);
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
    const targetCol = await saveMerchantDocWithFallback(user.uid, secretBundle.publicFields, true);
    await setDoc(doc(db, targetCol, user.uid, COLLECTIONS.SECURITY, 'secretKey'), secretBundle.privateFields, {
      merge: true,
    });
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function revealSecretKey(currentPassword: string): Promise<{ secretKey: string }> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
    const targetCol = await getActiveMerchantCollection(user.uid);
    const secSnap = await getDoc(doc(db, targetCol, user.uid, COLLECTIONS.SECURITY, 'secretKey'));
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
      await saveMerchantDocWithFallback(user.uid, generated.publicFields, true);
      await setDoc(
        doc(db, targetCol, user.uid, COLLECTIONS.SECURITY, 'secretKey'),
        generated.privateFields,
        { merge: true }
      );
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
    const updates = {
      solicitud_eliminacion: true,
      cuenta_suspendida: true,
      estado_cuenta: 'eliminacion_solicitada',
      updated_at: new Date().toISOString(),
    };
    await saveMerchantDocWithFallback(user.uid, updates, true);
    const merchant = await loadMerchantByUid(user.uid);
    if (!merchant) throw new Error('Comercio no encontrado.');
    return { merchant };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

function mapProductDoc(id: string, p: Record<string, unknown>, fallbackUid: string): Product {
  return {
    id,
    merchantId: String(p.vendedor_uid || fallbackUid),
    storeName: String(p.nombre_tienda || ''),
    name: String(p.nombre || ''),
    category: String(p.categoria || 'Otros'),
    subcategory: String(p.subcategoria || ''),
    price: Number(p.precio || 0),
    currency: p.moneda === 'VES' ? 'VES' : 'USD',
    priceUsd: p.precio_usd != null ? Number(p.precio_usd) : null,
    priceVes: p.precio_ves != null ? Number(p.precio_ves) : null,
    exchangeRate: p.tasa_usd_ves != null ? Number(p.tasa_usd_ves) : null,
    imageUrl: String(p.foto_url || ''),
    imageSource: p.image_source === 'google_preset' ? 'google_preset' : 'upload',
    googleSourceUrl: typeof p.google_source_url === 'string' ? p.google_source_url : undefined,
    createdAt: toIsoDate(p.created_at),
  };
}

export async function getProducts(uid: string): Promise<{ products: Product[] }> {
  for (const col of [COLLECTIONS.PRODUCTS, 'productos']) {
    try {
      const snap = await withTimeout(
        getDocs(query(collection(db, col), where('vendedor_uid', '==', uid))),
        'cargar productos',
        15000
      );
      if (!snap.empty || col === 'productos') {
        const products = snap.docs
          .map((d) => mapProductDoc(d.id, d.data() as Record<string, unknown>, uid))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return { products };
      }
    } catch (err) {
      if (!isPermissionDenied(err)) return { products: [] };
    }
  }
  return { products: [] };
}

export async function createProduct(payload: {
  merchant: MerchantAccount;
  exchangeRate: number | null;
  name: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  imageUrl: string;
  imageFile?: File | null;
  imageSource: 'upload' | 'google_preset';
  googleSourceUrl?: string;
}): Promise<{ product: Product; photoWarning?: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para publicar productos.');

  if (payload.merchant.docType === 'CEDULA' && payload.imageSource !== 'google_preset') {
    throw new Error(
      'Comercios registrados con Cédula deben seleccionar una de las 7 opciones buscadas en Google.'
    );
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

  const nowIso = new Date().toISOString();
  const docData = {
    vendedor_uid: user.uid,
    nombre_tienda: payload.merchant.storeName,
    slug_tienda: payload.merchant.slug,
    nombre: payload.name,
    categoria: payload.category,
    subcategoria: payload.subcategory,
    precio: payload.price,
    moneda: payload.currency,
    precio_usd: priceUsd,
    precio_ves: priceVes,
    tasa_usd_ves: rate,
    foto_url: finalImageUrl,
    image_source: payload.imageSource,
    google_source_url: payload.googleSourceUrl || '',
    created_at: nowIso,
    updated_at: nowIso,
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
      if (!isPermissionDenied(err)) throw err;
      ref = await withTimeout(
        addDoc(collection(db, 'productos'), docData),
        'guardar producto en Firestore',
        20000
      );
    }

    return {
      photoWarning,
      product: {
        id: ref.id,
        merchantId: user.uid,
        storeName: payload.merchant.storeName,
        name: payload.name,
        category: payload.category,
        subcategory: payload.subcategory,
        price: payload.price,
        currency: payload.currency,
        priceUsd,
        priceVes,
        exchangeRate: rate,
        imageUrl: finalImageUrl,
        imageSource: payload.imageSource,
        googleSourceUrl: payload.googleSourceUrl,
        createdAt: nowIso,
      },
    };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function deleteProduct(id: string): Promise<void> {
  try {
    try {
      await deleteDoc(doc(db, COLLECTIONS.PRODUCTS, id));
    } catch (err) {
      if (!isPermissionDenied(err)) throw err;
      await deleteDoc(doc(db, 'productos', id));
    }
  } catch (err) {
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
    customerName: String(p.nombre_cliente || p.cliente_nombre || 'Cliente'),
    deliveryAddress: String(p.direccion_entrega || p.direccion_cliente || 'No indicada'),
    items,
    totalUsd: Number(p.total_usd || p.total || 0),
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
    if (!isPermissionDenied(err)) return { orders: [] };
    try {
      const snap = await getDocs(query(collection(db, 'pedidos'), where('vendedor_uid', '==', uid)));
      const orders = snap.docs
        .map((d) => mapOrderDoc(d.id, d.data() as Record<string, unknown>, uid))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { orders };
    } catch {
      return { orders: [] };
    }
  }
}

export async function createOrder(payload: {
  merchantId: string;
  customerName: string;
  deliveryAddress: string;
  product: Product;
  quantity: number;
}): Promise<{ order: Order }> {
  const unitPriceUsd =
    payload.product.priceUsd != null
      ? payload.product.priceUsd
      : payload.product.currency === 'USD'
        ? payload.product.price
        : payload.product.exchangeRate && payload.product.exchangeRate > 0
          ? Number((payload.product.price / payload.product.exchangeRate).toFixed(2))
          : 0;
  const totalUsd = Number((unitPriceUsd * payload.quantity).toFixed(2));
  const nowIso = new Date().toISOString();
  const docData = {
    vendedor_uid: payload.merchantId,
    nombre_cliente: payload.customerName,
    direccion_entrega: payload.deliveryAddress,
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
    created_at: nowIso,
  };

  let ref;
  try {
    ref = await addDoc(collection(db, COLLECTIONS.ORDERS), docData);
  } catch (err) {
    if (!isPermissionDenied(err)) throw new Error(mapFirebaseError(err));
    ref = await addDoc(collection(db, 'pedidos'), docData);
  }

  return {
    order: {
      id: ref.id,
      merchantId: payload.merchantId,
      customerName: payload.customerName,
      deliveryAddress: payload.deliveryAddress,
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
      createdAt: nowIso,
    },
  };
}

export async function updateOrderStatus(id: string, status: OrderStatus): Promise<void> {
  try {
    await updateDoc(doc(db, COLLECTIONS.ORDERS, id), { estado: status });
  } catch (err) {
    if (!isPermissionDenied(err)) throw new Error(mapFirebaseError(err));
    await updateDoc(doc(db, 'pedidos', id), { estado: status });
  }
}

export async function loadPublicStoreBySlug(slug: string): Promise<{
  preview: PublicStorePreview;
  merchantId: string;
  phone: string;
} | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug) return null;

  let foundSnap: { id: string; data: () => Record<string, unknown> } | null = null;
  for (const col of MERCHANT_COLLECTION_CANDIDATES) {
    try {
      const snap = await withTimeout(
        getDocs(query(collection(db, col), where('slug', '==', cleanSlug))),
        'buscar tienda pública',
        15000
      );
      if (!snap.empty) {
        const first = snap.docs[0];
        foundSnap = { id: first.id, data: () => first.data() as Record<string, unknown> };
        break;
      }
    } catch (err) {
      if (!isPermissionDenied(err)) throw new Error(mapFirebaseError(err));
    }
  }

  if (!foundSnap) return null;
  const merchant = mapFirestoreMerchant(foundSnap.id, foundSnap.data(), []);
  const { products } = await getProducts(foundSnap.id);

  // Explicitly omits merchant.sellerName so the private owner name never appears in public store
  return {
    merchantId: foundSnap.id,
    phone: merchant.phone,
    preview: {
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
      suspended: merchant.suspended,
      products,
    },
  };
}

export async function getPublicStorePreview(
  merchant: MerchantAccount,
  products: Product[]
): Promise<PublicStorePreview> {
  // Explicitly omits merchant.sellerName so the private owner name never appears in the client-facing app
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
    suspended: merchant.suspended,
    products,
  };
}
