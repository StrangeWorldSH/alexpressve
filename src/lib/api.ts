import emailjs from '@emailjs/browser';
import {
  EmailAuthProvider,
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut,
  updateEmail,
  updatePassword,
  updateProfile as updateAuthProfile,
  verifyBeforeUpdateEmail,
  verifyPasswordResetCode,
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
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import {
  CLOUDINARY_CONFIG,
  COLLECTIONS,
  EMAILJS_CONFIG,
  FIREBASE_PUBLIC_CONFIG,
  OperationType,
  auth,
  buildFirestoreError,
  db,
  functions,
  handleFirestoreError,
  persistenceReady,
  storage,
} from './firebase';
import {
  calculateCartItemEffectivePricing,
  calculateSubOrderFinancials,
  canBuyerCancelDirectly,
  countActiveMerchantStrikes,
  defaultNotificationPreferences,
  isAdult18Plus,
  isStoreDeliveryAvailable,
  isStoreOpenNow,
  isValidProductBarcode,
  isValidSubOrderTransition,
  normalizeBarcodeValue,
  normalizeBuyerIdentifier,
  normalizePhoneVEInput,
  round2,
} from './commission';
import { detectDeviceContext } from './device';
import {
  bytesToHex,
  decryptSecretWithCompat,
  encryptSecretWithCompat,
  generatePinSaltHex,
  hashPinRecoveryCodeCompat,
  hashUserPinCompat,
  isValidFourDigitCode,
  isValidSixDigitPin,
  randomBytesCompat,
  safeRandomUuid,
  sha256HexCompat,
  verifyPinRecoveryCodeCompat,
  verifyUserPinCompat,
} from './cryptoCompat';
import {
  generateLocalAiReply,
  type GroundedStatsSummary,
  type GroundedStructuredCatalog,
} from './localAiEngine';
import { isInsideVenezuela } from './venezuela';
import type {
  AccountApprovalStatus,
  AccountCreationRequest,
  AdminAuthorizedDeviceEntry,
  AdminDeviceLockStatus,
  AdminUserRecord,
  AiMediaAttachment,
  AiProviderId,
  AiProviderRuntimeSummary,
  AiQuestionLog,
  AntifraudAlertRecord,
  AuditLogEntry,
  BuyerAccount,
  BuyerKycSession,
  BuyerKycStatus,
  CartItem,
  CategoryRecord,
  DeliveryConfig,
  DeliveryProofMediaType,
  DeliveryProofPayload,
  DeliveryProofRecord,
  DespensaDeliveryStatus,
  DespensaOrigin,
  DespensaPaymentType,
  DespensaSaleItem,
  DespensaSaleRecord,
  DespensaSaleStatus,
  DeviceRecord,
  DocType,
  ExchangeRateInfo,
  ExternalAiProviderId,
  FavoriteItemRecord,
  GeoAddressAnalysis,
  GeoCheckResult,
  GeoSearchResult,
  GlobalBannerConfig,
  GoogleImageOption,
  HelpAssistantResponse,
  HelpChatMessage,
  IdentityVerificationResult,
  IpBlockRecord,
  LegalAccountingRecord,
  LocalAiChatResponse,
  LocalAiStateSummary,
  LocalAiTestResult,
  MasterPurchase,
  MerchantAccount,
  MerchantStrikeEntry,
  MerchantVerificationRequest,
  MerchantVerificationStatus,
  NotificationEventKey,
  NotificationItem,
  NotificationPreferences,
  PagoMovilInfo,
  PinRecoveryMessage,
  PinRecoveryRequest,
  PinRecoveryStatus,
  PlatformApiKeyId,
  PlatformApiKeyRecord,
  PlatformApiKeysBundle,
  PlatformApiKeysRuntimeStatus,
  PrimaryAdminDeviceRecord,
  Product,
  ProductApprovalStatus,
  ProductModerationResult,
  PublicStoreDirectoryItem,
  PublicStorePreview,
  RaffleEntryRecord,
  RaffleRecord,
  RefundRecord,
  SeniatVerificationResult,
  StoreChatMessage,
  StoreChatThread,
  StoreLocation,
  StorePayoutRecord,
  StoreScheduleDay,
  SubOrder,
  SubOrderStatus,
  SupportChatMessage,
  SupportChatSession,
  SupportChatStatus,
  SupportTicket,
  SupportTicketMessage,
  TicketPriority,
  TicketStatus,
  UserRole,
  VerifiedReview,
} from '../types';

emailjs.init({ publicKey: EMAILJS_CONFIG.PUBLIC_KEY });

export const BOOTSTRAP_SUPER_ADMIN_EMAIL = 'carlosescalonash@gmail.com';

export const DEFAULT_STORE_SCHEDULE: StoreScheduleDay[] = [
  { day: 'Lun', open: true, from: '08:00', to: '18:00' },
  { day: 'Mar', open: true, from: '08:00', to: '18:00' },
  { day: 'Mie', open: true, from: '08:00', to: '18:00' },
  { day: 'Jue', open: true, from: '08:00', to: '18:00' },
  { day: 'Vie', open: true, from: '08:00', to: '18:00' },
  { day: 'Sab', open: true, from: '09:00', to: '16:00' },
  { day: 'Dom', open: false, from: '09:00', to: '13:00' },
];

export const DEFAULT_DELIVERY_CONFIG: DeliveryConfig = {
  mode: 'flat',
  flatFeeUsd: 2.5,
  zones: [],
  conditions: 'Entrega coordinada dentro de Venezuela según zona y horario comercial.',
};

export const DEFAULT_CATEGORIES: CategoryRecord[] = [
  {
    id: 'alimentos-bebidas',
    name: 'Alimentos y Bebidas',
    subcategories: ['Víveres', 'Bebidas', 'Despensa', 'Snacks y Dulces'],
    active: true,
    order: 1,
  },
  {
    id: 'tecnologia-electronica',
    name: 'Tecnología y Electrónica',
    subcategories: ['Teléfonos', 'Accesorios', 'Computación', 'Audio y Video'],
    active: true,
    order: 2,
  },
  {
    id: 'hogar-ferreteria',
    name: 'Hogar y Ferretería',
    subcategories: ['Electrodomésticos', 'Cocina', 'Herramientas', 'Iluminación'],
    active: true,
    order: 3,
  },
  {
    id: 'moda-calzado',
    name: 'Moda y Calzado',
    subcategories: ['Ropa Dama', 'Ropa Caballero', 'Calzado', 'Accesorios'],
    active: true,
    order: 4,
  },
  {
    id: 'salud-farmacia',
    name: 'Salud y Farmacia',
    subcategories: ['Cuidado Diario', 'Vitaminas', 'Primeros Auxilios'],
    active: true,
    order: 5,
  },
  {
    id: 'belleza-cuidado',
    name: 'Belleza y Cuidado Personal',
    subcategories: ['Skincare', 'Maquillaje', 'Cabello', 'Perfumería'],
    active: true,
    order: 6,
  },
  {
    id: 'repuestos-automotriz',
    name: 'Repuestos y Automotriz',
    subcategories: ['Lubricantes', 'Filtros', 'Baterías', 'Motos'],
    active: true,
    order: 7,
  },
  {
    id: 'deportes-mascotas',
    name: 'Deportes y Mascotas',
    subcategories: ['Fitness', 'Alimento Mascotas', 'Accesorios'],
    active: true,
    order: 8,
  },
];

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

let registrationAuthHoldCount = 0;
const authHoldListeners = new Set<() => void>();

export function isRegistrationAuthTransition(): boolean {
  return registrationAuthHoldCount > 0;
}

export function subscribeRegistrationAuthTransition(cb: () => void): () => void {
  authHoldListeners.add(cb);
  return () => {
    authHoldListeners.delete(cb);
  };
}

async function runWithRegistrationAuthHold<T>(fn: () => Promise<T>): Promise<T> {
  registrationAuthHoldCount += 1;
  try {
    return await fn();
  } finally {
    registrationAuthHoldCount = Math.max(0, registrationAuthHoldCount - 1);
    if (registrationAuthHoldCount === 0) {
      for (const cb of authHoldListeners) {
        cb();
      }
    }
  }
}

function isExpectedAuthTeardownError(err: unknown, expectedUid?: string): boolean {
  if (!isPermissionDenied(err)) return false;
  if (isRegistrationAuthTransition()) return true;
  const current = auth.currentUser;
  if (!current) return true;
  if (expectedUid && current.uid !== expectedUid) return true;
  return false;
}

function forwardSnapshotError(
  err: unknown,
  path: string,
  onError?: (err: unknown) => void,
  expectedUid?: string
): void {
  if (isExpectedAuthTeardownError(err, expectedUid)) return;
  const wrapped = isPermissionDenied(err)
    ? buildFirestoreError(err, OperationType.LIST, path)
    : err;
  console.warn(`Error en listener de Firestore (${path}):`, wrapped);
  onError?.(wrapped);
}

async function hashSecretKey(secret: string): Promise<string> {
  return sha256HexCompat(secret.trim().toUpperCase());
}

async function createEncryptedSecretKey(password: string) {
  const random = randomBytesCompat(24);
  const hex = bytesToHex(random);
  const secret = `AEV-${hex.slice(0, 8)}-${hex.slice(8, 16)}-${hex.slice(16, 24)}-${hex.slice(
    24,
    32
  )}-${hex.slice(32, 48)}`.toUpperCase();
  const encrypted = await encryptSecretWithCompat(password, secret);
  const secret_key_hash = await hashSecretKey(secret);
  return {
    secret,
    publicFields: {
      secret_key_hash,
      secret_key_version: encrypted.secret_key_version,
    },
    privateFields: {
      secret_key_ciphertext: encrypted.secret_key_ciphertext,
      secret_key_salt: encrypted.secret_key_salt,
      secret_key_iv: encrypted.secret_key_iv,
      secret_key_version: encrypted.secret_key_version,
      updated_at: serverTimestamp(),
    },
  };
}

async function decryptSecretKey(
  data: Record<string, unknown>,
  password: string
): Promise<string | null> {
  return decryptSecretWithCompat(data, password);
}

export function normalizePhoneVE(value: string): string | null {
  return normalizePhoneVEInput(value);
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
      if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
      if (typeof ts.toMillis === 'function') return new Date(ts.toMillis()).toISOString();
      if (typeof ts.seconds === 'number' && Number.isFinite(ts.seconds)) {
        const ms = ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1_000_000);
        return new Date(ms).toISOString();
      }
    } catch {
      // ignore malformed Timestamp
    }
  }
  return new Date().toISOString();
}

const RENDER_BACKEND_URL = 'https://alexpressve-backend.onrender.com';
const DEFAULT_PACKAGED_BACKEND_URL = RENDER_BACKEND_URL;
const FALLBACK_BACKEND_CANDIDATES = [RENDER_BACKEND_URL];

function buildTimeoutSignal(existingSignal: AbortSignal | null | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  if (existingSignal) {
    return { signal: existingSignal, cleanup: () => undefined };
  }
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(new Error('FETCH_TIMEOUT')), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => globalThis.clearTimeout(timer),
  };
}

function withPromiseTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

function isPackagedAppOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const { protocol, hostname, port } = window.location;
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
  if (hostname === 'localhost' && !port && protocol === 'https:') {
    return true;
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if ((hostname === 'localhost' || hostname === '127.0.0.1') && /Electron|Android|;\s*wv\)|FreeWebToApk/i.test(ua)) {
    return true;
  }
  return false;
}

function locationOriginSafe(): string {
  if (typeof window === 'undefined') return '';
  if (isPackagedAppOrigin()) {
    const publicWeb = ((import.meta.env?.VITE_PUBLIC_WEB_URL as string | undefined) || '').trim().replace(/\/+$/, '');
    return `${publicWeb || DEFAULT_PACKAGED_BACKEND_URL}/`;
  }
  return `${window.location.origin}${window.location.pathname}`;
}

export function mapFirebaseError(error: unknown): string {
  const err = error as { code?: string; message?: string };
  if (err?.message?.startsWith('TIEMPO_AGOTADO:')) {
    const op = err.message.split(':').slice(1).join(':');
    return `Firebase tardó demasiado al ${op}. Revisa tu conexión e inténtalo de nuevo.`;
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
    'auth/email-already-in-use': 'Este correo electrónico ya tiene una cuenta registrada.',
    'auth/invalid-email': 'El correo electrónico no es válido.',
    'auth/weak-password': 'La contraseña debe tener al menos 8 caracteres.',
    'auth/invalid-credential': 'Correo o contraseña incorrectos.',
    'auth/user-not-found': 'Correo o contraseña incorrectos.',
    'auth/wrong-password': 'Correo o contraseña incorrectos.',
    'auth/too-many-requests': 'Demasiados intentos. Intenta nuevamente más tarde.',
    'auth/network-request-failed': 'Sin conexión a internet. Verifica tu red.',
    'auth/operation-not-allowed': 'Activa Correo y Contraseña en Firebase Authentication.',
    'auth/requires-recent-login': 'Por seguridad, confirma tu contraseña actual.',
    'auth/expired-action-code': 'El código o enlace de recuperación venció. Solicita uno nuevo.',
    'auth/invalid-action-code': 'El código de recuperación es inválido o ya fue utilizado.',
    'permission-denied': 'Firestore rechazó la operación por reglas de seguridad (permission-denied).',
    'firestore/permission-denied': 'Firestore rechazó la operación por reglas de seguridad (permission-denied).',
  };
  return (err.code && map[err.code]) || err.message || 'Ocurrió un error inesperado.';
}

function sanitizeApiBaseUrl(raw: string | undefined): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/\/+$/, '');
  if (!cleaned || /^MY_[A-Z0-9_]+$/i.test(cleaned)) return '';
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?$/i.test(cleaned)) return `https://${cleaned}`;
  return '';
}

const ENV_API_BASE_URL = sanitizeApiBaseUrl(import.meta.env?.VITE_API_BASE_URL as string | undefined);

function resolveRuntimeApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    const isStaticHost =
      isPackagedAppOrigin() ||
      host.endsWith('github.io') ||
      host.endsWith('web.app') ||
      host.endsWith('firebaseapp.com');

    // Inside a live Express preview/host or static Pages host, never trap /api/* on an expired ais-* sandbox URL
    if (ENV_API_BASE_URL) {
      const envIsAiStudioSandbox = /^https:\/\/ais-(?:dev|pre)-[^/]+\.run\.app$/i.test(ENV_API_BASE_URL);
      if (envIsAiStudioSandbox && !ENV_API_BASE_URL.includes(host)) {
        return isStaticHost ? DEFAULT_PACKAGED_BACKEND_URL : '';
      }
      return ENV_API_BASE_URL;
    }

    const win = window as unknown as {
      __ALEXPRESS_API_BASE_URL__?: string;
      __ALEXPRESS_DESKTOP__?: { apiBaseUrl?: string };
    };
    const injected = sanitizeApiBaseUrl(
      win.__ALEXPRESS_API_BASE_URL__ || win.__ALEXPRESS_DESKTOP__?.apiBaseUrl
    );
    if (injected) return injected;
    if (isStaticHost) {
      return DEFAULT_PACKAGED_BACKEND_URL;
    }
    return '';
  }
  return ENV_API_BASE_URL;
}

const API_BASE_URL = resolveRuntimeApiBaseUrl();
let discoveredBackendBaseUrl = '';
let backendOfflineUntil = 0;

function isBackendCurrentlyOffline(): boolean {
  return Date.now() < backendOfflineUntil;
}

export function resolveApiUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  const activeBase = discoveredBackendBaseUrl || API_BASE_URL;
  return activeBase ? `${activeBase}${path}` : path;
}

export function isStaticNoBackendHost(): boolean {
  if (discoveredBackendBaseUrl || API_BASE_URL) return false;
  if (typeof window === 'undefined') return false;
  return window.location.hostname.endsWith('github.io') || isPackagedAppOrigin();
}

export function resolveProductImageSrc(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return './assets/aistudio/favicon_36039323.jpeg';
  if (trimmed.startsWith('data:') || trimmed.includes('res.cloudinary.com')) return trimmed;
  const isStaticPages = isStaticNoBackendHost();

  if (trimmed.startsWith('/api/image-proxy?url=')) {
    if (!isStaticPages) return resolveApiUrl(trimmed);
    try {
      const inner = new URLSearchParams(trimmed.split('?')[1] || '').get('url');
      return inner || trimmed;
    } catch {
      return trimmed;
    }
  }
  if (trimmed.startsWith('/api/product-card-svg')) {
    if (!isStaticPages) return resolveApiUrl(trimmed);
    const qs = new URLSearchParams(trimmed.split('?')[1] || '');
    const title = (qs.get('title') || 'Producto').slice(0, 34);
    const sub = (qs.get('sub') || 'AlExpressVE').slice(0, 28);
    const safe = (s: string) =>
      s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c] || c));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" fill="#FEF3C7"/><rect x="24" y="24" width="352" height="252" rx="16" fill="#FFFFFF" stroke="#F59E0B"/><text x="200" y="140" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="700" fill="#0F172A">${safe(title)}</text><text x="200" y="172" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#64748B">${safe(sub)}</text></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }
  if ((trimmed.startsWith('http://') || trimmed.startsWith('https://')) && !isStaticPages) {
    return resolveApiUrl(`/api/image-proxy?url=${encodeURIComponent(trimmed)}`);
  }
  return trimmed;
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (url.startsWith('/api/admin/') && typeof localStorage !== 'undefined') {
    try {
      headers.set('X-Admin-Device-Id', getLocalDeviceId());
    } catch {
      // ignore
    }
  }
  try {
    await persistenceReady;
  } catch {
    // ignore persistence wait errors
  }
  if (auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      headers.set('Authorization', `Bearer ${idToken}`);
    } catch {
      // Public endpoints don't require a Firebase ID token
    }
  }

  const requestTimeoutMs = url.startsWith('/api/help-ai')
    ? 22_000
    : url.startsWith('/api/seniat/verify')
      ? 4_500
      : url.includes('probe=1')
        ? 10_000
        : 8_000;

  let resp: Response | null = null;
  let fetchErr: unknown = null;
  const primarySig = buildTimeoutSignal(options.signal, requestTimeoutMs);
  try {
    resp = await fetch(resolveApiUrl(url), { ...options, headers, signal: primarySig.signal });
  } catch (err) {
    fetchErr = err;
  } finally {
    primarySig.cleanup();
  }

  let contentType = resp?.headers.get('content-type') || '';
  const needsFallback =
    url.startsWith('/api/') &&
    (!resp ||
      !contentType.includes('application/json') ||
      resp.status === 404 ||
      resp.status === 405 ||
      resp.status === 500 ||
      resp.status === 502 ||
      resp.status === 503 ||
      resp.status === 504);

  // Auto-failover to Railway / same-origin backend if primary origin failed, 404'd, 5xx'd, or served static HTML
  if (needsFallback) {
    const currentOrigin = discoveredBackendBaseUrl || API_BASE_URL;
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    const isStaticOrigin =
      isPackagedAppOrigin() ||
      host.endsWith('github.io') ||
      host.endsWith('web.app') ||
      host.endsWith('firebaseapp.com');
    const candidates = [
      ...FALLBACK_BACKEND_CANDIDATES,
      ...(!isStaticOrigin && currentOrigin !== '' ? [''] : []),
    ];
    for (const candidate of candidates) {
      if (candidate === currentOrigin) continue;
      const retrySig = buildTimeoutSignal(options.signal, requestTimeoutMs);
      try {
        const retryResp = await fetch(`${candidate}${url}`, {
          ...options,
          headers,
          signal: retrySig.signal,
        });
        const retryCt = retryResp.headers.get('content-type') || '';
        if (
          retryCt.includes('application/json') &&
          retryResp.status !== 404 &&
          retryResp.status !== 405 &&
          retryResp.status !== 500 &&
          retryResp.status !== 502 &&
          retryResp.status !== 503 &&
          retryResp.status !== 504
        ) {
          discoveredBackendBaseUrl = candidate;
          resp = retryResp;
          contentType = retryCt;
          fetchErr = null;
          break;
        }
      } catch {
        // try next candidate
      } finally {
        retrySig.cleanup();
      }
    }
  }

  if (!resp) {
    backendOfflineUntil = Date.now() + 15_000;
    const netErr = new Error(
      fetchErr instanceof Error && fetchErr.message
        ? 'No se pudo conectar con el servidor backend configurado.'
        : 'No se pudo conectar con el servidor backend configurado.'
    ) as Error & { status?: number; isBackendOffline?: boolean };
    netErr.status = 503;
    netErr.isBackendOffline = true;
    throw netErr;
  }

  if (!contentType.includes('application/json')) {
    if (resp.status === 404 || resp.status === 405 || resp.ok) {
      backendOfflineUntil = Date.now() + 15_000;
    }
    const fallbackMessage =
      resp.status === 405 || resp.status === 404 || resp.ok
        ? 'El servidor actual no tiene habilitado este endpoint de backend.'
        : `Error de comunicación con el servidor (${resp.status}).`;
    const err = new Error(fallbackMessage) as Error & {
      seniat?: SeniatVerificationResult;
      status?: number;
      isBackendOffline?: boolean;
    };
    err.status = resp.ok ? 404 : resp.status;
    err.isBackendOffline = resp.status === 404 || resp.status === 405 || resp.ok;
    throw err;
  }
  backendOfflineUntil = 0;
  const data = (await resp.json().catch(() => ({}))) as T & {
    error?: string;
    seniat?: SeniatVerificationResult;
  };
  if (!resp.ok) {
    const fallbackMessage =
      resp.status === 405 || resp.status === 404
        ? 'El servidor actual no tiene habilitado este endpoint de backend.'
        : `Error de comunicación con el servidor (${resp.status}).`;
    const err = new Error(data.error || fallbackMessage) as Error & {
      seniat?: SeniatVerificationResult;
      status?: number;
      payload?: unknown;
    };
    err.status = resp.status;
    err.payload = data;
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

let cachedClientRate: { info: ExchangeRateInfo; fetchedAt: number } | null = null;
let inFlightExchangeRate: Promise<ExchangeRateInfo> | null = null;

export async function getExchangeRate(forceFresh = false): Promise<ExchangeRateInfo> {
  if (!forceFresh && cachedClientRate && Date.now() - cachedClientRate.fetchedAt < 45_000) {
    return cachedClientRate.info;
  }
  if (inFlightExchangeRate) {
    return inFlightExchangeRate;
  }

  const run = async (): Promise<ExchangeRateInfo> => {
    if (!isStaticNoBackendHost() && !isBackendCurrentlyOffline()) {
      try {
        const serverRate = await apiFetch<ExchangeRateInfo>(
          `/api/exchange-rate${forceFresh ? '?fresh=1' : ''}`,
          { cache: 'no-store' }
        );
        if (serverRate.rate > 0) {
          cachedClientRate = { info: serverRate, fetchedAt: Date.now() };
          return serverRate;
        }
      } catch {
        // Fallback to public CORS-enabled BCV feeds below
      }
    }

    const endpoints = [
      { url: 'https://rates.dolarvzla.com/bcv/current.json', source: 'BCV Oficial (dolarvzla)' },
      { url: 'https://ve.dolarapi.com/v1/dolares/oficial', source: 'BCV Oficial (dolarapi)' },
    ];
    for (const ep of endpoints) {
      try {
        const r = await fetch(ep.url, { cache: 'no-store' });
        if (!r.ok) continue;
        const d = (await r.json()) as {
          usd?: number;
          promedio?: number;
          price?: number;
          venta?: number;
          current?: { usd?: number; date?: string };
          fechaActualizacion?: string;
        };
        const rate = Number(d.current?.usd || d.usd || d.promedio || d.price || d.venta);
        if (rate > 0) {
          const info: ExchangeRateInfo = {
            rate,
            source: ep.source,
            mode: 'bcv_auto',
            updatedAt: d.fechaActualizacion || d.current?.date || new Date().toISOString(),
          };
          cachedClientRate = { info, fetchedAt: Date.now() };
          return info;
        }
      } catch {
        // try next
      }
    }
    if (cachedClientRate) {
      return cachedClientRate.info;
    }
    throw new Error('No se pudo obtener la tasa de cambio.');
  };

  inFlightExchangeRate = run().finally(() => {
    inFlightExchangeRate = null;
  });
  return inFlightExchangeRate;
}

export async function getMapsConfig(): Promise<{ apiKey: string }> {
  const envKey = (import.meta.env?.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '';
  if (isStaticNoBackendHost() || isBackendCurrentlyOffline()) {
    return { apiKey: envKey === 'MY_GOOGLE_MAPS_API_KEY' ? '' : envKey };
  }
  try {
    return await apiFetch<{ apiKey: string }>('/api/maps-config');
  } catch {
    return { apiKey: envKey === 'MY_GOOGLE_MAPS_API_KEY' ? '' : envKey };
  }
}

export async function checkVenezuelaGeo(coords?: { lat: number; lng: number }): Promise<GeoCheckResult> {
  const qs = coords
    ? `?lat=${encodeURIComponent(coords.lat)}&lng=${encodeURIComponent(coords.lng)}`
    : '';
  if (!isStaticNoBackendHost() && !isBackendCurrentlyOffline()) {
    try {
      return await apiFetch<GeoCheckResult>(`/api/geo/check-venezuela${qs}`);
    } catch {
      // Fallback below
    }
  }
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

export async function searchVenezuelaLocation(
  query: string,
  bias?: { lat: number; lng: number } | null
): Promise<GeoSearchResult[]> {
  const clean = query.trim();
  if (clean.length < 2) return [];

  if (!isStaticNoBackendHost()) {
    try {
      const res = await apiFetch<{ results?: GeoSearchResult[] }>('/api/geo/search', {
        method: 'POST',
        body: JSON.stringify({
          query: clean,
          ...(bias && isInsideVenezuela(bias.lat, bias.lng)
            ? { lat: bias.lat, lng: bias.lng }
            : {}),
        }),
      });
      if (Array.isArray(res.results) && res.results.length > 0) {
        return res.results;
      }
    } catch {
      // Fall back to direct browser geo endpoints below
    }
  }

  const results: GeoSearchResult[] = [];
  const push = (item: GeoSearchResult) => {
    if (!isInsideVenezuela(item.lat, item.lng)) return;
    if (!results.some((r) => Math.abs(r.lat - item.lat) < 0.0008 && Math.abs(r.lng - item.lng) < 0.0008)) {
      results.push(item);
    }
  };

  await Promise.allSettled([
    (async () => {
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=ve&limit=6&addressdetails=1&q=${encodeURIComponent(
          clean
        )}`;
        const resp = await fetch(url, { headers: { 'Accept-Language': 'es' } });
        if (!resp.ok) return;
        const rows = (await resp.json()) as Array<{
          place_id?: number;
          lat?: string;
          lon?: string;
          display_name?: string;
          address?: Record<string, string>;
        }>;
        for (const r of rows) {
          const lat = Number(r.lat);
          const lng = Number(r.lon);
          const a = r.address || {};
          const road = a.road || a.pedestrian || a.amenity || '';
          const sector = a.suburb || a.neighbourhood || a.quarter || a.residential || '';
          const city = a.city || a.town || a.municipality || a.county || '';
          const state = a.state || '';
          const label = [road, sector, city, state].filter(Boolean).join(', ') || (r.display_name || '').slice(0, 150);
          push({
            id: `osm_${r.place_id || lat.toFixed(5)}`,
            label,
            streetAddress: label,
            sector: sector || city || 'Centro',
            city: city || 'Venezuela',
            state: state || 'Venezuela',
            lat,
            lng,
            source: 'osm_nominatim',
          });
        }
      } catch {
        // ignore
      }
    })(),
    (async () => {
      try {
        const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(
          `${clean}, Venezuela`
        )}&limit=5&lang=es&lat=10.4806&lon=-66.9036&bbox=-73.5,0.6,-59.5,12.5`;
        const resp = await fetch(photonUrl);
        if (!resp.ok) return;
        const json = (await resp.json()) as {
          features?: Array<{
            geometry?: { coordinates?: [number, number] };
            properties?: { osm_id?: number; name?: string; street?: string; district?: string; city?: string; state?: string; countrycode?: string };
          }>;
        };
        for (const f of json.features || []) {
          const coords = f.geometry?.coordinates;
          if (!coords || coords.length < 2) continue;
          const p = f.properties || {};
          if (p.countrycode && p.countrycode.toUpperCase() !== 'VE') continue;
          const lat = Number(coords[1]);
          const lng = Number(coords[0]);
          const label = [p.street || p.name, p.district, p.city, p.state].filter(Boolean).join(', ');
          if (!label) continue;
          push({
            id: `photon_${p.osm_id || lat.toFixed(5)}`,
            label,
            streetAddress: label,
            sector: p.district || p.city || 'Centro',
            city: p.city || 'Venezuela',
            state: p.state || 'Venezuela',
            lat,
            lng,
            source: 'photon_ve',
          });
        }
      } catch {
        // ignore
      }
    })(),
  ]);

  return results.slice(0, 8);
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
      // Fallback to Nominatim below
    }
  }
  {
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
      const resp = await fetch(url, { headers: { 'Accept-Language': 'es' } });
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
      // ignore
    }
    return {
      streetAddress: `Sector Venezuela (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      streetType: 'Sector',
      streetName: 'Zona',
      sector: 'Centro',
      city: 'Venezuela',
      state: 'Venezuela',
      source: 've_coords_fallback',
    };
  }
}

export async function normalizeImageFileToDataUrl(
  file: File,
  maxDim = 920,
  maxLength = 145000
): Promise<string> {
  const mime = (file.type || '').toLowerCase();
  const hasKnownExt = /\.(jpe?g|png|webp|gif|bmp|avif|ico|jfif|heic|heif)$/i.test(file.name);
  const looksLikeImage = mime.startsWith('image/') || hasKnownExt || (!mime && !/\.(pdf|txt|csv|doc|docx|zip)$/i.test(file.name));
  if (!looksLikeImage) {
    throw new Error('Selecciona un archivo de imagen válido (JPG, PNG, WEBP, GIF o BMP).');
  }
  if (file.size > 16 * 1024 * 1024) {
    throw new Error('La imagen no puede superar los 16 MB.');
  }

  let bitmap: ImageBitmap | null = null;
  let img: HTMLImageElement | null = null;
  let srcWidth = 0;
  let srcHeight = 0;

  if (typeof createImageBitmap === 'function') {
    try {
      bitmap = await createImageBitmap(file);
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
    } catch {
      bitmap = null;
    }
  }

  if (!bitmap) {
    const loadImageFromSource = (src: string): Promise<HTMLImageElement> =>
      new Promise((resolve, reject) => {
        const imageEl = new Image();
        imageEl.onload = () => resolve(imageEl);
        imageEl.onerror = () => reject(new Error('No se pudo decodificar la imagen seleccionada.'));
        imageEl.src = src;
      });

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
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
    srcWidth = img.width || 640;
    srcHeight = img.height || 480;
  }

  const drawSource = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, w, h);
    } else if (img) {
      ctx.drawImage(img, 0, 0, w, h);
    }
  };

  try {
    let targetMax = maxDim;
    const qualities = [0.84, 0.72, 0.58, 0.45];

    for (let pass = 0; pass < 3; pass++) {
      const scale = Math.min(1, targetMax / Math.max(srcWidth || 1, srcHeight || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((srcWidth || 640) * scale));
      canvas.height = Math.max(1, Math.round((srcHeight || 480) * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No se pudo inicializar el procesador gráfico.');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      drawSource(ctx, canvas.width, canvas.height);

      for (const q of qualities) {
        const dataUrl = canvas.toDataURL('image/jpeg', q);
        if (dataUrl.length <= maxLength) return dataUrl;
      }
      targetMax = Math.max(320, Math.round(targetMax * 0.7));
    }

    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = 320;
    finalCanvas.height = Math.max(
      180,
      Math.round((320 * (srcHeight || 320)) / Math.max(1, srcWidth || 320))
    );
    const finalCtx = finalCanvas.getContext('2d');
    if (!finalCtx) throw new Error('No se pudo comprimir la foto.');
    finalCtx.fillStyle = '#FFFFFF';
    finalCtx.fillRect(0, 0, finalCanvas.width, finalCanvas.height);
    drawSource(finalCtx, finalCanvas.width, finalCanvas.height);
    return finalCanvas.toDataURL('image/jpeg', 0.42);
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
  }
}

function dataUrlToJpegFile(dataUrl: string, originalName: string): File {
  const parts = dataUrl.split(',');
  const bstr = atob(parts[1] || '');
  const u8 = new Uint8Array(bstr.length);
  for (let i = 0; i < bstr.length; i++) {
    u8[i] = bstr.charCodeAt(i);
  }
  const baseName = (originalName || 'foto').replace(/\.[^.]+$/, '') || 'foto';
  return new File([u8], `${baseName}.jpg`, { type: 'image/jpeg' });
}

export async function uploadImageCloudinary(
  file: File,
  uid: string,
  tipo: 'negocio' | 'producto' | 'perfil' | 'comprobante' | 'kyc' | 'resena' | 'soporte' | 'entrega',
  resourceType: 'image' | 'video' | 'auto' = 'image'
): Promise<string> {
  const maxBytes = resourceType === 'image' ? 8 * 1024 * 1024 : 20 * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error(
      resourceType === 'image'
        ? 'El archivo debe pesar 8 MB o menos.'
        : 'El video no puede superar los 20 MB.'
    );
  }
  const formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', CLOUDINARY_CONFIG.UPLOAD_PRESET);
  formData.append('folder', `alexpressve/${tipo}/${uid}`);

  const response = await withTimeout(
    fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CONFIG.CLOUD_NAME}/${resourceType}/upload`, {
      method: 'POST',
      body: formData,
    }),
    'subir archivo a Cloudinary',
    60000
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

const SAFE_ATTACHMENT_MIME_RE = /^(image\/(jpeg|jpg|png|webp|gif)|application\/pdf|text\/plain|text\/csv)$/i;

export async function uploadAsset(
  file: File,
  uid: string,
  folder: 'producto' | 'perfil' | 'comprobante' | 'kyc' | 'resena' | 'soporte'
): Promise<string> {
  if (file.size > 14 * 1024 * 1024) {
    throw new Error('El archivo excede el tamaño máximo permitido de 14 MB.');
  }
  const mime = (file.type || '').toLowerCase();
  const isImageFolder = folder !== 'soporte';
  const looksLikeImageByName = /\.(jpe?g|png|webp|gif|bmp|avif|jfif|heic|heif)$/i.test(file.name);
  const isImage =
    mime.startsWith('image/') ||
    looksLikeImageByName ||
    (!mime && isImageFolder && !/\.(pdf|txt|csv|doc|docx|zip)$/i.test(file.name));

  if (mime && !SAFE_ATTACHMENT_MIME_RE.test(mime) && !isImage) {
    throw new Error('Formato de archivo no permitido. Usa imágenes (JPG, PNG, WEBP), PDF o texto plano.');
  }
  if (!isImage && file.size > 6 * 1024 * 1024) {
    throw new Error('El archivo adjunto no puede superar los 6 MB.');
  }

  let fileToUpload = file;
  if (
    isImage &&
    (!mime ||
      /heic|heif|bmp|avif/i.test(mime) ||
      /\.(heic|heif|bmp|avif)$/i.test(file.name) ||
      file.size > 2.5 * 1024 * 1024)
  ) {
    try {
      const normalized = await normalizeImageFileToDataUrl(file, 1280, 950_000);
      fileToUpload = dataUrlToJpegFile(normalized, file.name);
    } catch {
      // Keep original file if browser cannot pre-normalize
    }
  }

  if (isImage) {
    try {
      return await uploadImageCloudinary(fileToUpload, uid, folder, 'image');
    } catch {
      // Fallback to Firebase Storage / compressed data URL below
    }
  }

  try {
    const cleanName = fileToUpload.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
    const bucketMap: Record<typeof folder, string> = {
      producto: `productos/${uid}`,
      perfil: `productos/${uid}`,
      comprobante: `comprobantes/${uid}`,
      kyc: `compradores_kyc/${uid}`,
      resena: `resenas/${uid}`,
      soporte: `soporte/${uid}`,
    };
    const fileRef = storageRef(storage, `${bucketMap[folder]}/${Date.now()}-${cleanName}`);
    await withTimeout(uploadBytes(fileRef, fileToUpload), 'subir archivo a Firebase Storage', 25000);
    return await getDownloadURL(fileRef);
  } catch {
    if (!isImage) {
      throw new Error('No se pudo subir el documento adjunto a Firebase Storage. Verifica las reglas de Storage o usa una captura de imagen.');
    }
    return await normalizeImageFileToDataUrl(file, 900, 140000);
  }
}

export async function uploadDeliveryProofAsset(
  file: File,
  merchantUid: string
): Promise<{ url: string; mediaType: DeliveryProofMediaType }> {
  const mime = (file.type || '').toLowerCase();
  const isVideo =
    mime.startsWith('video/') ||
    /\.(mp4|mov|webm|m4v|3gp|mkv|avi)$/i.test(file.name);
  const isImage =
    !isVideo &&
    (mime.startsWith('image/') ||
      /\.(jpe?g|png|webp|gif|bmp|avif|jfif|heic|heif)$/i.test(file.name));

  if (!isVideo && !isImage) {
    throw new Error('Selecciona una imagen (JPG, PNG, WEBP) o un video (MP4, MOV, WEBM) válido.');
  }

  const maxBytes = isVideo ? 20 * 1024 * 1024 : 16 * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error(
      isVideo
        ? 'El video de evidencia no puede superar los 20 MB.'
        : 'La foto de evidencia no puede superar los 16 MB.'
    );
  }

  if (isImage) {
    let fileToUpload = file;
    if (
      !mime ||
      /heic|heif|bmp|avif/i.test(mime) ||
      /\.(heic|heif|bmp|avif)$/i.test(file.name) ||
      file.size > 2.2 * 1024 * 1024
    ) {
      try {
        const normalized = await normalizeImageFileToDataUrl(file, 1280, 950_000);
        fileToUpload = dataUrlToJpegFile(normalized, file.name);
      } catch {
        // Keep original file if browser cannot pre-normalize
      }
    }

    try {
      const url = await uploadImageCloudinary(fileToUpload, merchantUid, 'entrega', 'image');
      return { url, mediaType: 'image' };
    } catch {
      // Fallback to Firebase Storage / compressed data URL below
    }

    try {
      const cleanName = fileToUpload.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
      const fileRef = storageRef(storage, `entregas/${merchantUid}/${Date.now()}-${cleanName}`);
      await withTimeout(uploadBytes(fileRef, fileToUpload), 'subir foto de entrega a Firebase Storage', 25000);
      const url = await getDownloadURL(fileRef);
      return { url, mediaType: 'image' };
    } catch {
      const fallbackDataUrl = await normalizeImageFileToDataUrl(file, 900, 140000);
      return { url: fallbackDataUrl, mediaType: 'image' };
    }
  }

  // Video delivery evidence
  try {
    const url = await uploadImageCloudinary(file, merchantUid, 'entrega', 'video');
    return { url, mediaType: 'video' };
  } catch {
    // Fallback to Firebase Storage
  }

  try {
    const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
    const fileRef = storageRef(storage, `entregas/${merchantUid}/${Date.now()}-${cleanName}`);
    await withTimeout(uploadBytes(fileRef, file), 'subir video de entrega a Firebase Storage', 45000);
    const url = await getDownloadURL(fileRef);
    return { url, mediaType: 'video' };
  } catch {
    throw new Error(
      'No se pudo subir el video de entrega. Verifica tu conexión, usa un video más corto (< 20 MB) o toma una foto en su lugar.'
    );
  }
}

export async function uploadDeliveryProofDataUrl(
  dataUrl: string,
  merchantUid: string
): Promise<{ url: string; mediaType: DeliveryProofMediaType }> {
  const jpegFile = dataUrlToJpegFile(dataUrl, `entrega-${Date.now()}`);
  return uploadDeliveryProofAsset(jpegFile, merchantUid);
}

export async function compressAvatarDataUrl(file: File): Promise<string> {
  return normalizeImageFileToDataUrl(file, 360, 120000);
}

async function resolveMandatoryProfilePhoto(
  uid: string,
  logoFile?: File | null,
  logoUrl?: string
): Promise<{ url: string; warning?: string }> {
  if (logoFile) {
    try {
      const url = (await uploadAsset(logoFile, uid, 'perfil')).slice(0, 145000);
      return { url };
    } catch (uploadErr) {
      try {
        const compressed = await compressAvatarDataUrl(logoFile);
        return {
          url: compressed.slice(0, 145000),
          warning: uploadErr instanceof Error ? uploadErr.message : 'Foto guardada localmente.',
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
  description?: string;
  purpose?: 'register' | 'recovery';
}): Promise<{ otp: string; sentViaEmailJs: boolean; errorMessage?: string }> {
  const cleanEmail = payload.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { otp: '', sentViaEmailJs: false, errorMessage: 'Correo electrónico inválido.' };
  }
  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const label = (payload.storeName || cleanEmail).trim();
  const messageText =
    payload.purpose === 'recovery'
      ? `Código de recuperación de contraseña para ${label} en AlExpressVE: ${otp}. Si no solicitaste cambiar tu clave, ignora este mensaje.`
      : payload.description?.trim() ||
        `Código de verificación para crear tu cuenta en AlExpressVE (${label}): ${otp}. Válido por 10 minutos.`;

  try {
    await withTimeout(
      emailjs.send(
        EMAILJS_CONFIG.SERVICE_ID,
        EMAILJS_CONFIG.TEMPLATE_ID,
        {
          user_name: label,
          user_email: cleanEmail,
          codigo_otp: otp,
          message: messageText,
        },
        { publicKey: EMAILJS_CONFIG.PUBLIC_KEY }
      ),
      'enviar código OTP por correo',
      15000
    );
    return { otp, sentViaEmailJs: true };
  } catch (err) {
    console.warn('EmailJS no pudo enviar OTP:', err);
    return {
      otp,
      sentViaEmailJs: false,
      errorMessage:
        err instanceof Error ? err.message : 'No se pudo enviar el código de verificación al correo.',
    };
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

let memoryDeviceIdFallback = '';

export function getLocalDeviceId(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      let id = localStorage.getItem('aev_device_id');
      if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
        id = safeRandomUuid();
        localStorage.setItem('aev_device_id', id);
      }
      memoryDeviceIdFallback = id;
      return id;
    }
  } catch {
    // Restricted WebView where localStorage throws SecurityError
  }
  if (!memoryDeviceIdFallback) {
    memoryDeviceIdFallback = safeRandomUuid();
  }
  return memoryDeviceIdFallback;
}

async function registerDeviceInFirestore(uid: string, deviceName: string): Promise<void> {
  const id = getLocalDeviceId();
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
  } catch {
    // non-fatal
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

function parseDeliveryConfig(data: Record<string, unknown>): DeliveryConfig {
  const rawMode = String(data.delivery_modo || (data.delivery_habilitado ? 'flat' : 'disabled'));
  const mode: DeliveryConfig['mode'] =
    rawMode === 'free' || rawMode === 'flat' || rawMode === 'zones' || rawMode === 'disabled'
      ? rawMode
      : data.delivery_habilitado
        ? 'flat'
        : 'disabled';
  const zones = Array.isArray(data.delivery_zonas)
    ? data.delivery_zonas.map((z: Record<string, unknown>, idx: number) => ({
        id: String(z.id || `z-${idx}`),
        name: String(z.nombre || z.name || 'Zona'),
        cityOrState: String(z.ciudad_estado || z.cityOrState || ''),
        priceUsd: Number(z.tarifa_usd ?? z.priceUsd ?? 0),
        maxDistanceKm:
          typeof z.distancia_max_km === 'number'
            ? z.distancia_max_km
            : typeof z.maxDistanceKm === 'number'
              ? z.maxDistanceKm
              : undefined,
        notes: typeof z.notas === 'string' ? z.notas : undefined,
      }))
    : [];
  return {
    mode,
    flatFeeUsd: Number(data.delivery_tarifa_fija_usd ?? 2.5),
    freeOverUsd:
      typeof data.delivery_gratis_desde_usd === 'number' && data.delivery_gratis_desde_usd > 0
        ? data.delivery_gratis_desde_usd
        : undefined,
    zones,
    conditions: typeof data.delivery_condiciones === 'string' ? data.delivery_condiciones : undefined,
  };
}

function parseStoreSchedule(data: Record<string, unknown>): StoreScheduleDay[] {
  if (!Array.isArray(data.horarios_semana) || data.horarios_semana.length === 0) {
    return DEFAULT_STORE_SCHEDULE;
  }
  return data.horarios_semana.map((d: Record<string, unknown>, idx: number) => ({
    day: (String(d.day || d.dia || DEFAULT_STORE_SCHEDULE[idx % 7].day) as StoreScheduleDay['day']),
    open: Boolean(d.open ?? d.abierto ?? true),
    from: String(d.from || d.desde || '08:00'),
    to: String(d.to || d.hasta || '18:00'),
  }));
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
    payoutHolderName: typeof data.titular_pago_nombre === 'string' ? data.titular_pago_nombre : undefined,
    email: String(data.email || auth.currentUser?.email || ''),
    description: String(data.descripcion || ''),
    website: String(data.pagina_web || ''),
    address: String(data.direccion || ''),
    location,
    deliveryEnabled: Boolean(data.delivery_habilitado),
    deliveryConfig: parseDeliveryConfig(data),
    scheduleSummary: String(data.horarios_resumen || 'Lun - Sáb: 8:00 AM - 6:00 PM'),
    schedule: parseStoreSchedule(data),
    logoUrl: String(data.foto_perfil || ''),
    verified: Boolean(data.verificado),
    verifiedAt: typeof data.fecha_verificacion === 'string' && data.fecha_verificacion ? data.fecha_verificacion : undefined,
    verificationStatus:
      data.verificacion_estado === 'pending_review' ||
      data.verificacion_estado === 'approved' ||
      data.verificacion_estado === 'rejected' ||
      data.verificacion_estado === 'unverified'
        ? (data.verificacion_estado as MerchantVerificationStatus)
        : Boolean(data.verificado)
          ? 'approved'
          : 'unverified',
    verificationSummary: typeof data.verificacion_resumen === 'string' && data.verificacion_resumen ? data.verificacion_resumen : undefined,
    verificationRejectionReason:
      typeof data.verificacion_motivo_rechazo === 'string' && data.verificacion_motivo_rechazo
        ? data.verificacion_motivo_rechazo
        : undefined,
    suspended: Boolean(data.cuenta_suspendida),
    suspensionReason: typeof data.suspension_motivo === 'string' && data.suspension_motivo ? data.suspension_motivo : undefined,
    suspendedUntil: typeof data.suspension_hasta === 'string' && data.suspension_hasta ? data.suspension_hasta : undefined,
    strikes: (() => {
      const mappedHistory: MerchantStrikeEntry[] = Array.isArray(data.strike_historial)
        ? (data.strike_historial as Array<Record<string, unknown>>).map((entry, idx) => ({
            strikeNumber: Math.max(1, Math.floor(Number(entry.strike_numero ?? entry.strikeNumber ?? idx + 1))),
            reason: String(entry.motivo ?? entry.reason ?? ''),
            adminUid: String(entry.admin_uid ?? entry.adminUid ?? ''),
            adminName: String(entry.admin_nombre ?? entry.adminName ?? 'Administración'),
            createdAt: toIsoDate(entry.fecha ?? entry.createdAt),
            expiresAt: typeof entry.vence_at === 'string' && entry.vence_at ? entry.vence_at : undefined,
            expired: Boolean(entry.expirado),
            clearedByName: typeof entry.limpiado_por === 'string' && entry.limpiado_por ? entry.limpiado_por : undefined,
            clearedAt: typeof entry.limpiado_at === 'string' && entry.limpiado_at ? entry.limpiado_at : undefined,
          }))
        : [];
      const fallback = Math.max(0, Math.floor(Number(data.strikes || 0)));
      return mappedHistory.length > 0 ? countActiveMerchantStrikes(mappedHistory, fallback) : fallback;
    })(),
    strikeReason: typeof data.strike_motivo === 'string' && data.strike_motivo ? data.strike_motivo : undefined,
    strikeHistory: Array.isArray(data.strike_historial)
      ? (data.strike_historial as Array<Record<string, unknown>>).map((entry, idx) => ({
          strikeNumber: Math.max(1, Math.floor(Number(entry.strike_numero ?? entry.strikeNumber ?? idx + 1))),
          reason: String(entry.motivo ?? entry.reason ?? ''),
          adminUid: String(entry.admin_uid ?? entry.adminUid ?? ''),
          adminName: String(entry.admin_nombre ?? entry.adminName ?? 'Administración'),
          createdAt: toIsoDate(entry.fecha ?? entry.createdAt),
          expiresAt: typeof entry.vence_at === 'string' && entry.vence_at ? entry.vence_at : undefined,
          expired: Boolean(entry.expirado),
          clearedByName: typeof entry.limpiado_por === 'string' && entry.limpiado_por ? entry.limpiado_por : undefined,
          clearedAt: typeof entry.limpiado_at === 'string' && entry.limpiado_at ? entry.limpiado_at : undefined,
        }))
      : [],
    accountStatus:
      (data.estado_cuenta as MerchantAccount['accountStatus']) ||
      (data.cuenta_suspendida ? 'suspendida' : 'activa'),
    accountApprovalStatus:
      data.estado_aprobacion === 'pending_review' ||
      data.estado_aprobacion === 'approved' ||
      data.estado_aprobacion === 'rejected'
        ? (data.estado_aprobacion as AccountApprovalStatus)
        : 'approved',
    accountRejectionReason:
      typeof data.aprobacion_motivo === 'string' && data.aprobacion_motivo
        ? data.aprobacion_motivo
        : undefined,
    isAdmin: false,
    deletionRequested: Boolean(data.solicitud_eliminacion),
    storeUrl:
      typeof data.url_tienda === 'string' && data.url_tienda
        ? data.url_tienda
        : `${locationOriginSafe()}?tienda=${encodeURIComponent(slug)}`,
    ratingAverage: Number(data.calificacion_promedio || 0),
    ratingCount: Number(data.calificacion_total || 0),
    devices,
    lastIp: typeof data.ultimo_ip === 'string' && data.ultimo_ip ? data.ultimo_ip : undefined,
    createdAt: toIsoDate(data.created_at),
    updatedAt: toIsoDate(data.updated_at),
  };
}

function mapFirestoreBuyer(uid: string, d: Record<string, unknown>): BuyerAccount {
  const pm = (d.pago_movil_reembolso as Record<string, unknown>) || {};
  const prefsRaw = (d.notificaciones_preferencias as Record<string, boolean>) || {};
  return {
    id: uid,
    role: 'comprador',
    cedula: String(d.cedula || ''),
    fullName: String(d.nombre_completo || ''),
    birthDate: String(d.fecha_nacimiento || ''),
    phone: String(d.telefono || ''),
    address: String(d.direccion || ''),
    location: {
      lat: Number(d.ubicacion_lat ?? 10.4806),
      lng: Number(d.ubicacion_lng ?? -66.9036),
      country: 'VE',
      source: d.ubicacion_fuente === 'gps' ? 'gps' : 'map_click',
    },
    refundPagoMovil: {
      bankName: String(pm.banco || pm.bankName || ''),
      phone: String(pm.telefono || pm.phone || ''),
      documentId: String(pm.cedula || pm.documentId || ''),
      holderName: String(pm.titular || pm.holderName || ''),
    },
    email: String(d.email || ''),
    kycStatus: (d.kyc_estado as BuyerKycStatus) || 'unverified',
    kycProvider: typeof d.kyc_proveedor === 'string' ? d.kyc_proveedor : undefined,
    kycSummary: typeof d.kyc_resumen === 'string' ? d.kyc_resumen : undefined,
    kycRejectionReason: typeof d.kyc_motivo_rechazo === 'string' ? d.kyc_motivo_rechazo : undefined,
    kycAttempts: Number(d.kyc_intentos || 0),
    kycUpdatedAt: typeof d.kyc_updated_at === 'string' ? d.kyc_updated_at : undefined,
    biometricConsentAccepted: Boolean(d.consentimiento_biometrico),
    biometricConsentAt: typeof d.consentimiento_fecha === 'string' ? d.consentimiento_fecha : undefined,
    biometricRetentionUntil:
      typeof d.biometria_retencion_hasta === 'string' ? d.biometria_retencion_hasta : undefined,
    suspended: Boolean(d.cuenta_suspendida),
    suspensionReason: typeof d.suspension_motivo === 'string' ? d.suspension_motivo : undefined,
    accountApprovalStatus:
      d.estado_aprobacion === 'pending_review' ||
      d.estado_aprobacion === 'approved' ||
      d.estado_aprobacion === 'rejected'
        ? (d.estado_aprobacion as AccountApprovalStatus)
        : 'approved',
    accountRejectionReason:
      typeof d.aprobacion_motivo === 'string' && d.aprobacion_motivo
        ? d.aprobacion_motivo
        : undefined,
    notificationPrefs: { ...defaultNotificationPreferences(), ...prefsRaw },
    lastIp: typeof d.ultimo_ip === 'string' && d.ultimo_ip ? d.ultimo_ip : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

function mapAccountCreationRequest(id: string, d: Record<string, unknown>): AccountCreationRequest {
  return {
    id,
    uid: String(d.uid || ''),
    accountType: d.tipo_cuenta === 'comercio' ? 'comercio' : 'comprador',
    fullName: String(d.nombre || ''),
    storeName: typeof d.nombre_tienda === 'string' && d.nombre_tienda ? d.nombre_tienda : undefined,
    email: String(d.email || ''),
    phone: String(d.telefono || ''),
    docType: String(d.tipo_documento || '').toUpperCase() === 'RIF' ? 'RIF' : 'CEDULA',
    docNumber: String(d.documento || ''),
    seniatStatus: typeof d.seniat_status === 'string' && d.seniat_status ? d.seniat_status : undefined,
    seniatTaxpayerName:
      typeof d.seniat_razon_social === 'string' && d.seniat_razon_social ? d.seniat_razon_social : undefined,
    address: typeof d.direccion === 'string' && d.direccion ? d.direccion : undefined,
    status:
      d.estado === 'approved' || d.estado === 'rejected' || d.estado === 'pending_review'
        ? (d.estado as AccountApprovalStatus)
        : 'pending_review',
    reviewedByUid: typeof d.revisado_por_uid === 'string' && d.revisado_por_uid ? d.revisado_por_uid : undefined,
    reviewedByName:
      typeof d.revisado_por_nombre === 'string' && d.revisado_por_nombre ? d.revisado_por_nombre : undefined,
    rejectionReason: typeof d.motivo_rechazo === 'string' && d.motivo_rechazo ? d.motivo_rechazo : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

function mapMerchantVerificationRequest(id: string, d: Record<string, unknown>): MerchantVerificationRequest {
  const chk = (d.precheck_checklist as Record<string, unknown>) || undefined;
  return {
    id,
    merchantUid: String(d.vendedor_uid || ''),
    sellerName: String(d.nombre_vendedor || ''),
    storeName: String(d.nombre_tienda || ''),
    slug: String(d.slug || ''),
    requestType:
      d.tipo_solicitud === 'actualizacion_a_rif'
        ? 'actualizacion_a_rif'
        : d.tipo_solicitud === 'verificacion_identidad'
          ? 'verificacion_identidad'
          : 'verificacion_rif_identidad',
    docType: String(d.tipo_documento || '').toUpperCase() === 'CEDULA' ? 'CEDULA' : 'RIF',
    docNumber: String(d.rif_cedula || ''),
    seniatStatus: String(d.seniat_status || 'valid_format_seniat_unreachable'),
    seniatTaxpayerName:
      typeof d.seniat_razon_social === 'string' && d.seniat_razon_social ? d.seniat_razon_social : undefined,
    status:
      d.estado === 'approved' || d.estado === 'rejected' || d.estado === 'pending_review'
        ? (d.estado as MerchantVerificationRequest['status'])
        : 'pending_review',
    provider: String(d.proveedor || 'human_admin_review'),
    aiPrecheckApproved: false,
    aiPrecheckSummary: String(d.precheck_resumen || ''),
    checklist: chk
      ? {
          cedulaOk: Boolean(chk.cedulaOk),
          rifOk: Boolean(chk.rifOk),
          faceVideoOk: Boolean(chk.faceVideoOk),
          instructionsFollowed: Boolean(chk.instructionsFollowed),
          faceMatchesDocument: chk.faceMatchesDocument === undefined ? undefined : Boolean(chk.faceMatchesDocument),
        }
      : undefined,
    cedulaImageUrl:
      typeof d.cedula_imagen_url === 'string' && d.cedula_imagen_url ? d.cedula_imagen_url : undefined,
    rifImageUrl: typeof d.rif_imagen_url === 'string' && d.rif_imagen_url ? d.rif_imagen_url : undefined,
    faceFrames: Array.isArray(d.rostros_frames) ? (d.rostros_frames as string[]) : [],
    instructions: Array.isArray(d.instrucciones) ? (d.instrucciones as string[]) : [],
    reviewedByUid: typeof d.revisado_por_uid === 'string' && d.revisado_por_uid ? d.revisado_por_uid : undefined,
    reviewedByName:
      typeof d.revisado_por_nombre === 'string' && d.revisado_por_nombre ? d.revisado_por_nombre : undefined,
    rejectionReason: typeof d.motivo_rechazo === 'string' && d.motivo_rechazo ? d.motivo_rechazo : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export async function writeAuditLog(payload: {
  actorName: string;
  actorRole: UserRole | 'system';
  action: string;
  targetType: string;
  targetId: string;
  details: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  try {
    await addDoc(collection(db, COLLECTIONS.AUDIT_LOGS), {
      actor_uid: user.uid,
      actor_nombre: payload.actorName.slice(0, 100),
      actor_rol: payload.actorRole,
      accion: payload.action.slice(0, 120),
      objetivo_tipo: payload.targetType.slice(0, 60),
      objetivo_id: payload.targetId.slice(0, 128),
      detalles: payload.details.slice(0, 500),
      created_at: serverTimestamp(),
    });
  } catch {
    // Non-blocking audit log
  }
}

export async function sendNotification(payload: {
  targetUid: string;
  targetRole: 'comprador' | 'vendedor' | 'admin';
  eventKey: NotificationEventKey;
  title: string;
  body: string;
  linkModule?: 'compradores' | 'comercios' | 'admin';
  referenceId?: string;
}): Promise<void> {
  if (!auth.currentUser || !payload.targetUid) return;
  try {
    await addDoc(collection(db, COLLECTIONS.NOTIFICATIONS), {
      target_uid: payload.targetUid,
      target_rol: payload.targetRole,
      evento: payload.eventKey,
      titulo: payload.title.slice(0, 140),
      mensaje: payload.body.slice(0, 420),
      modulo: payload.linkModule || 'compradores',
      referencia_id: payload.referenceId || '',
      leida: false,
      created_at: serverTimestamp(),
    });
  } catch {
    // Non-blocking notification
  }
}

export async function notifyAdminsBroadcast(payload: {
  eventKey?: NotificationEventKey;
  title: string;
  body: string;
  referenceId?: string;
}): Promise<void> {
  await sendNotification({
    targetUid: 'ADMIN_BROADCAST',
    targetRole: 'admin',
    eventKey: payload.eventKey || 'soporte_tickets',
    title: payload.title,
    body: payload.body,
    linkModule: 'admin',
    referenceId: payload.referenceId,
  });
}

function mapNotificationDoc(id: string, x: Record<string, unknown>, fallbackUid: string): NotificationItem {
  return {
    id,
    targetUid: String(x.target_uid || fallbackUid),
    targetRole: (x.target_rol as NotificationItem['targetRole']) || 'comprador',
    eventKey: (x.evento as NotificationEventKey) || 'pedido_confirmado',
    title: String(x.titulo || ''),
    body: String(x.mensaje || ''),
    linkModule: (x.modulo as NotificationItem['linkModule']) || 'compradores',
    referenceId: typeof x.referencia_id === 'string' ? x.referencia_id : undefined,
    read: Boolean(x.leida),
    createdAt: toIsoDate(x.created_at),
  };
}

export function subscribeUserNotifications(
  uid: string,
  cb: (items: NotificationItem[]) => void,
  includeAdminBroadcast = false
): () => void {
  let personalItems: NotificationItem[] = [];
  let adminBroadcastItems: NotificationItem[] = [];

  const emitMerged = () => {
    const seen = new Set<string>();
    const combined: NotificationItem[] = [];
    for (const item of [...personalItems, ...adminBroadcastItems]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      combined.push(item);
    }
    combined.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    cb(combined);
  };

  const qPersonal = query(collection(db, COLLECTIONS.NOTIFICATIONS), where('target_uid', '==', uid));
  const unsubPersonal = onSnapshot(
    qPersonal,
    (snap) => {
      personalItems = snap.docs.map((d) => mapNotificationDoc(d.id, d.data() as Record<string, unknown>, uid));
      emitMerged();
    },
    (err) => {
      if (isExpectedAuthTeardownError(err, uid)) return;
      console.warn('Error cargando notificaciones:', err);
    }
  );

  let unsubAdminBroadcast: (() => void) | null = null;
  if (includeAdminBroadcast) {
    const qAdmin = query(collection(db, COLLECTIONS.NOTIFICATIONS), where('target_uid', '==', 'ADMIN_BROADCAST'));
    unsubAdminBroadcast = onSnapshot(
      qAdmin,
      (snap) => {
        adminBroadcastItems = snap.docs.map((d) =>
          mapNotificationDoc(d.id, d.data() as Record<string, unknown>, 'ADMIN_BROADCAST')
        );
        emitMerged();
      },
      (err) => {
        if (isExpectedAuthTeardownError(err, uid)) return;
        console.warn('Error cargando alertas globales admin:', err);
      }
    );
  }

  return () => {
    unsubPersonal();
    if (unsubAdminBroadcast) unsubAdminBroadcast();
  };
}

export async function markNotificationRead(id: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.NOTIFICATIONS, id), { leida: true }).catch(() => undefined);
}

export async function markAllNotificationsRead(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const batch = writeBatch(db);
  for (const id of ids.slice(0, 40)) {
    batch.update(doc(db, COLLECTIONS.NOTIFICATIONS, id), { leida: true });
  }
  await batch.commit().catch(() => undefined);
}

export interface DetectedUserContext {
  uid: string;
  email: string;
  buyer: BuyerAccount | null;
  merchant: MerchantAccount | null;
  isAdmin: boolean;
  adminRole: 'admin' | 'super_admin' | null;
  adminName: string;
}

export async function detectUserContext(user: User): Promise<DetectedUserContext> {
  const email = (user.email || '').trim().toLowerCase();
  const isBootstrap = email === BOOTSTRAP_SUPER_ADMIN_EMAIL && user.emailVerified;

  const [buyerSnap, merchantSnap, adminSnap] = await withPromiseTimeout(
    Promise.all([
      getDoc(doc(db, COLLECTIONS.BUYERS, user.uid)).catch(() => null),
      getDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid)).catch(() => null),
      getDoc(doc(db, COLLECTIONS.ADMINS, user.uid)).catch(() => null),
    ]),
    6500,
    [null, null, null]
  );

  const buyer = buyerSnap?.exists()
    ? mapFirestoreBuyer(user.uid, buyerSnap.data() as Record<string, unknown>)
    : null;
  const merchant = merchantSnap?.exists()
    ? mapFirestoreMerchant(
        user.uid,
        merchantSnap.data() as Record<string, unknown>,
        await withPromiseTimeout(listDevicesFromFirestore(user.uid), 4000, [])
      )
    : null;

  let isAdmin = isBootstrap;
  let adminRole: 'admin' | 'super_admin' | null = isBootstrap ? 'super_admin' : null;
  let adminName = user.displayName || merchant?.sellerName || buyer?.fullName || email;

  if (adminSnap?.exists()) {
    const ad = adminSnap.data() as Record<string, unknown>;
    if (ad.activo === true && (ad.rol === 'admin' || ad.rol === 'super_admin')) {
      isAdmin = true;
      adminRole = ad.rol;
      adminName = String(ad.nombre || adminName);
    }
  }

  return {
    uid: user.uid,
    email,
    buyer,
    merchant,
    isAdmin,
    adminRole,
    adminName,
  };
}

// ======================================================
// BUYER AUTH, PROFILE & KYC
// ======================================================

export async function loadBuyerByUid(uid: string): Promise<BuyerAccount | null> {
  const snap = await getDoc(doc(db, COLLECTIONS.BUYERS, uid));
  if (!snap.exists()) return null;
  return mapFirestoreBuyer(uid, snap.data() as Record<string, unknown>);
}

export function subscribeBuyerProfile(uid: string, cb: (buyer: BuyerAccount) => void): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.BUYERS, uid),
    (snap) => {
      if (snap.exists()) {
        cb(mapFirestoreBuyer(uid, snap.data() as Record<string, unknown>));
      }
    },
    (err) => {
      if (isExpectedAuthTeardownError(err, uid)) return;
      console.warn('Error en suscripción de comprador:', err);
    }
  );
}

const KNOWN_BUYER_HASHES_KEY = 'aev_known_buyer_hashes';

export async function hashBuyerIdentifier(kind: 'email' | 'phone', normalized: string): Promise<string> {
  const hex = await sha256HexCompat(normalized);
  return `${kind}_${hex}`;
}

function saveLocalBuyerHash(hashId: string): void {
  try {
    const raw = localStorage.getItem(KNOWN_BUYER_HASHES_KEY);
    const list = raw ? (JSON.parse(raw) as string[]) : [];
    if (!list.includes(hashId)) {
      list.push(hashId);
      localStorage.setItem(KNOWN_BUYER_HASHES_KEY, JSON.stringify(list.slice(-50)));
    }
  } catch {
    // ignore storage quota errors
  }
}

function hasLocalBuyerHash(hashId: string): boolean {
  try {
    const raw = localStorage.getItem(KNOWN_BUYER_HASHES_KEY);
    const list = raw ? (JSON.parse(raw) as string[]) : [];
    return Array.isArray(list) && list.includes(hashId);
  } catch {
    return false;
  }
}

export async function recordBuyerIdentifierHashes(email: string, phone: string): Promise<void> {
  const entries: Array<{ kind: 'email' | 'phone'; normalized: string }> = [];
  const emailNorm = normalizeBuyerIdentifier(email);
  if (emailNorm && emailNorm.kind === 'email') entries.push(emailNorm);
  const phoneNorm = normalizeBuyerIdentifier(phone);
  if (phoneNorm && phoneNorm.kind === 'phone') entries.push(phoneNorm);

  await Promise.allSettled(
    entries.map(async (entry) => {
      const hashId = await hashBuyerIdentifier(entry.kind, entry.normalized);
      saveLocalBuyerHash(hashId);
      const ref = doc(db, COLLECTIONS.BUYER_IDENTIFIERS, hashId);
      const existing = await getDoc(ref).catch(() => null);
      if (existing?.exists()) return;
      await setDoc(ref, {
        tipo: entry.kind,
        existe: true,
        created_at: serverTimestamp(),
      }).catch(() => undefined);
    })
  );
}

export async function checkBuyerIdentifierExists(rawInput: string): Promise<{
  exists: boolean;
  kind: 'email' | 'phone';
  normalized: string;
}> {
  const parsed = normalizeBuyerIdentifier(rawInput);
  if (!parsed) {
    throw new Error(
      'Ingresa un correo electrónico válido (ej. tucorreo@ejemplo.com) o un teléfono venezolano (ej. 04121234567).'
    );
  }

  const hashId = await hashBuyerIdentifier(parsed.kind, parsed.normalized);

  // 1. Fast point-lookup against zero-PII Firestore index
  try {
    const snap = await getDoc(doc(db, COLLECTIONS.BUYER_IDENTIFIERS, hashId));
    if (snap.exists() && snap.data()?.existe === true) {
      saveLocalBuyerHash(hashId);
      return { exists: true, kind: parsed.kind, normalized: parsed.normalized };
    }
  } catch {
    // Fallback cleanly to server check if rules not yet deployed remotely
  }

  // 2. Server-side check (Firestore REST index + Firebase Auth createAuthUri for legacy emails)
  if (!isStaticNoBackendHost()) {
    try {
      const serverRes = await fetch(resolveApiUrl('/api/buyers/check-identifier'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: rawInput.trim() }),
      });
      if (serverRes.ok) {
        const data = (await serverRes.json()) as { exists?: boolean };
        if (data.exists === true) {
          saveLocalBuyerHash(hashId);
          return { exists: true, kind: parsed.kind, normalized: parsed.normalized };
        }
      }
    } catch {
      // Ignore transient network errors and check local hash cache
    }
  }

  // 3. Local hashed fallback on the same browser
  if (hasLocalBuyerHash(hashId)) {
    return { exists: true, kind: parsed.kind, normalized: parsed.normalized };
  }

  return { exists: false, kind: parsed.kind, normalized: parsed.normalized };
}

export async function registerBuyer(payload: {
  cedula: string;
  fullName: string;
  birthDate: string;
  phone: string;
  address: string;
  location: StoreLocation | null;
  refundPagoMovil: PagoMovilInfo;
  email: string;
  password: string;
  biometricConsentAccepted: boolean;
}): Promise<{ buyer: BuyerAccount }> {
  await persistenceReady;

  const cleanName = payload.fullName.trim().slice(0, 120);
  const cleanEmail = payload.email.trim().toLowerCase().slice(0, 150);
  const cleanAddress = payload.address.trim().slice(0, 300);
  const normalizedPhone = normalizePhoneVE(payload.phone);
  const normalizedRefundPhone = normalizePhoneVE(payload.refundPagoMovil.phone);

  if (cleanName.length < 3) throw new Error('Ingresa tu nombre completo.');
  if (!isAdult18Plus(payload.birthDate)) {
    throw new Error('Debes ser mayor de 18 años para registrarte en AlExpressVE.');
  }
  if (!normalizedPhone) throw new Error('Teléfono venezolano inválido. Ej: 04121234567.');
  if (cleanAddress.length < 5) throw new Error('Ingresa tu dirección de residencia en Venezuela.');
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error('Marca tu ubicación GPS dentro de Venezuela.');
  }
  const cleanLocation = payload.location;
  if (
    !payload.refundPagoMovil.bankName.trim() ||
    !normalizedRefundPhone ||
    payload.refundPagoMovil.documentId.trim().length < 5 ||
    payload.refundPagoMovil.holderName.trim().length < 3
  ) {
    throw new Error('Completa los datos privados de Pago Móvil para posibles reembolsos.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Correo electrónico inválido.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (!payload.biometricConsentAccepted) {
    throw new Error('Debes aceptar el consentimiento informado para la verificación biométrica.');
  }

  const seniatCedula = await verifySeniat('CEDULA', payload.cedula);
  if (!seniatCedula.valid) {
    throw new Error(seniatCedula.message);
  }

  try {
    const registeredUid = await runWithRegistrationAuthHold(async () => {
      let credUser: User | null = null;
      let createdNew = false;

      try {
        const cred = await withTimeout(
          createUserWithEmailAndPassword(auth, cleanEmail, payload.password),
          'registrar comprador en Firebase Auth',
          25000
        );
        credUser = cred.user;
        createdNew = true;
      } catch (authErr) {
        const code = (authErr as { code?: string })?.code;
        if (code !== 'auth/email-already-in-use') throw authErr;
        let signInCred;
        try {
          signInCred = await signInWithEmailAndPassword(auth, cleanEmail, payload.password);
        } catch {
          throw new Error(
            'Este correo electrónico ya está registrado en AlExpressVE. Inicia sesión o usa la contraseña de tu cuenta existente.'
          );
        }
        const existing = await loadBuyerByUid(signInCred.user.uid);
        if (existing) {
          const reqRef = doc(db, COLLECTIONS.ACCOUNT_REQUESTS, `comprador_${signInCred.user.uid}`);
          const reqSnap = await getDoc(reqRef).catch(() => null);
          if (reqSnap && !reqSnap.exists()) {
            await setDoc(reqRef, {
              uid: signInCred.user.uid,
              tipo_cuenta: 'comprador',
              nombre: existing.fullName.slice(0, 120),
              nombre_tienda: '',
              email: existing.email.slice(0, 150),
              telefono: existing.phone.slice(0, 30),
              tipo_documento: 'CEDULA',
              documento: existing.cedula.slice(0, 30),
              seniat_status: seniatCedula.status,
              seniat_razon_social: (seniatCedula.taxpayerName || '').slice(0, 200),
              direccion: existing.address.slice(0, 300),
              estado: 'pending_review',
              created_at: serverTimestamp(),
              updated_at: serverTimestamp(),
            }).catch(() => undefined);
            return signInCred.user.uid;
          }
          await signOut(auth).catch(() => undefined);
          throw new Error('Este correo ya tiene una cuenta de comprador registrada. Inicia sesión.');
        }
        credUser = signInCred.user;
      }

      await credUser.getIdToken(true).catch(() => undefined);
      const uid = credUser.uid;
      const nowIso = new Date().toISOString();
      const retentionUntil = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
      const prefs = defaultNotificationPreferences();

      const buyerDoc = {
        uid,
        rol: 'comprador',
        cedula: seniatCedula.normalized,
        nombre_completo: cleanName,
        fecha_nacimiento: payload.birthDate,
        telefono: normalizedPhone,
        direccion: cleanAddress,
        ubicacion_lat: cleanLocation.lat,
        ubicacion_lng: cleanLocation.lng,
        ubicacion_fuente: cleanLocation.source,
        pago_movil_reembolso: {
          banco: payload.refundPagoMovil.bankName.trim().slice(0, 80),
          telefono: normalizedRefundPhone,
          cedula: payload.refundPagoMovil.documentId.trim().toUpperCase().slice(0, 20),
          titular: payload.refundPagoMovil.holderName.trim().slice(0, 100),
        },
        email: cleanEmail,
        kyc_estado: 'unverified',
        kyc_intentos: 0,
        consentimiento_biometrico: true,
        consentimiento_fecha: nowIso,
        biometria_retencion_hasta: retentionUntil,
        notificaciones_preferencias: prefs,
        cuenta_suspendida: false,
        estado_aprobacion: 'pending_review',
        aprobado_admin: false,
        pais: 'VE',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      };

      const reqRef = doc(db, COLLECTIONS.ACCOUNT_REQUESTS, `comprador_${uid}`);
      const existingReqSnap = await getDoc(reqRef).catch(() => null);
      const batch = writeBatch(db);
      batch.set(doc(db, COLLECTIONS.BUYERS, uid), buyerDoc);
      if (!existingReqSnap?.exists()) {
        batch.set(reqRef, {
          uid,
          tipo_cuenta: 'comprador',
          nombre: cleanName,
          nombre_tienda: '',
          email: cleanEmail,
          telefono: normalizedPhone,
          tipo_documento: 'CEDULA',
          documento: seniatCedula.normalized,
          seniat_status: seniatCedula.status,
          seniat_razon_social: (seniatCedula.taxpayerName || '').slice(0, 200),
          direccion: cleanAddress,
          estado: 'pending_review',
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      }

      try {
        await batch.commit();
        await updateAuthProfile(credUser, { displayName: cleanName }).catch(() => undefined);
        if (createdNew) {
          await sendEmailVerification(credUser).catch(() => undefined);
        }
      } catch (writeErr) {
        if (createdNew) {
          await credUser.delete().catch(() => undefined);
        } else {
          await signOut(auth).catch(() => undefined);
        }
        if (isPermissionDenied(writeErr)) {
          handleFirestoreError(writeErr, OperationType.CREATE, `${COLLECTIONS.ACCOUNT_REQUESTS}/comprador_${uid}`);
        }
        throw writeErr;
      }

      return uid;
    });

    const buyer = await loadBuyerByUid(registeredUid);
    if (!buyer) throw new Error('No se pudo cargar el perfil del comprador.');
    void recordBuyerIdentifierHashes(buyer.email, buyer.phone);
    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Nuevo comprador registrado: ${cleanName}`,
      body: `Cédula ${seniatCedula.normalized} (${cleanEmail}) envió su solicitud de registro.`,
      referenceId: `comprador_${registeredUid}`,
    });
    void writeAuditLog({
      actorName: cleanName,
      actorRole: 'comprador',
      action: 'BUYER_ACCOUNT_CREATED',
      targetType: 'solicitud_cuenta',
      targetId: `comprador_${registeredUid}`,
      details: `Solicitud de cuenta de comprador enviada a Consola Admin (${seniatCedula.normalized}).`,
    });
    return { buyer };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function loginBuyer(email: string, password: string): Promise<BuyerAccount> {
  await persistenceReady;
  try {
    const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
    const buyer = await loadBuyerByUid(cred.user.uid);
    if (!buyer) {
      throw new Error('Esta cuenta no tiene perfil de comprador en AlExpressVE Compradores.');
    }
    void recordBuyerIdentifierHashes(buyer.email, buyer.phone);
    return buyer;
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function updateBuyerNotificationPrefs(
  uid: string,
  prefs: NotificationPreferences
): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.BUYERS, uid), {
    notificaciones_preferencias: prefs,
    updated_at: serverTimestamp(),
  });
}

export async function updateBuyerProfile(
  uid: string,
  payload: {
    phone?: string;
    address?: string;
    location?: StoreLocation;
    refundPagoMovil?: PagoMovilInfo;
  }
): Promise<BuyerAccount> {
  const updates: Record<string, unknown> = { updated_at: serverTimestamp() };
  if (payload.phone) {
    const norm = normalizePhoneVE(payload.phone);
    if (!norm) throw new Error('Teléfono venezolano inválido.');
    updates.telefono = norm;
  }
  if (payload.address) updates.direccion = payload.address.trim().slice(0, 300);
  if (payload.location) {
    if (!isInsideVenezuela(payload.location.lat, payload.location.lng)) {
      throw new Error('Tu ubicación debe estar dentro de Venezuela.');
    }
    updates.ubicacion_lat = payload.location.lat;
    updates.ubicacion_lng = payload.location.lng;
    updates.ubicacion_fuente = payload.location.source;
  }
  if (payload.refundPagoMovil) {
    const normPm = normalizePhoneVE(payload.refundPagoMovil.phone);
    if (!normPm) throw new Error('Teléfono de Pago Móvil inválido.');
    updates.pago_movil_reembolso = {
      banco: payload.refundPagoMovil.bankName.trim().slice(0, 80),
      telefono: normPm,
      cedula: payload.refundPagoMovil.documentId.trim().toUpperCase().slice(0, 20),
      titular: payload.refundPagoMovil.holderName.trim().slice(0, 100),
    };
  }
  await updateDoc(doc(db, COLLECTIONS.BUYERS, uid), updates);
  const updated = await loadBuyerByUid(uid);
  if (!updated) throw new Error('No se encontró el comprador.');
  void recordBuyerIdentifierHashes(updated.email, updated.phone);
  return updated;
}

export async function getKycProviderStatus(): Promise<{
  configured: boolean;
  providerName: string | null;
  mode: string;
  missingCredentials: string[];
}> {
  if (!isStaticNoBackendHost()) {
    try {
      return await apiFetch('/api/kyc/provider-status');
    } catch {
      // Fallback below
    }
  }
  return {
    configured: false,
    providerName: null,
    mode: 'human_admin_review',
    missingCredentials: ['KYC_PROVIDER_NAME', 'KYC_PROVIDER_API_URL', 'KYC_PROVIDER_API_KEY'],
  };
}

export async function submitBuyerKycVerification(payload: {
  buyer: BuyerAccount;
  cedulaImage: string;
  faceFrames: string[];
  instructions: string[];
}): Promise<{ result: IdentityVerificationResult; sessionId: string; nextStatus: BuyerKycStatus }> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.buyer.id) throw new Error('Sesión de comprador no activa.');

  if (!payload.buyer.biometricConsentAccepted) {
    throw new Error('Debes aceptar explícitamente el consentimiento de tratamiento de datos biométricos antes de iniciar.');
  }
  if (!payload.buyer.birthDate || !isAdult18Plus(payload.buyer.birthDate)) {
    throw new Error('Debes ser mayor de 18 años para verificar tu identidad en AlExpressVE.');
  }

  let serverResult: IdentityVerificationResult | null = null;
  if (!isStaticNoBackendHost()) {
    try {
      serverResult = await apiFetch<IdentityVerificationResult>('/api/kyc/verify-buyer', {
        method: 'POST',
        body: JSON.stringify({
          fullName: payload.buyer.fullName,
          cedula: payload.buyer.cedula,
          birthDate: payload.buyer.birthDate,
          biometricConsentAccepted: payload.buyer.biometricConsentAccepted,
          cedulaImage: payload.cedulaImage,
          faceFrames: payload.faceFrames,
          instructions: payload.instructions,
        }),
      });
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status !== 404 && status !== 405) {
        throw err;
      }
    }
  }

  const hasCedula = Boolean(payload.cedulaImage && payload.cedulaImage.startsWith('data:image/'));
  const hasFrames = Array.isArray(payload.faceFrames) && payload.faceFrames.length >= 2;
  const followedInstructions = Array.isArray(payload.instructions) && payload.instructions.length > 0;
  const fallbackSummary =
    hasCedula && hasFrames
      ? 'Documentos y capturas faciales recibidos. Enviado a revisión manual por el equipo de administración.'
      : 'Faltan requisitos para completar la verificación biométrica.';

  const result: IdentityVerificationResult = serverResult ?? {
    verified: false,
    requiresHumanReview: hasCedula && hasFrames,
    provider: 'human_admin_review',
    aiUnavailable: false,
    cedulaOk: hasCedula,
    rifOk: true,
    faceVideoOk: hasFrames,
    instructionsFollowed: followedInstructions,
    summary: fallbackSummary,
    reason: fallbackSummary,
    checklist: {
      cedulaMatch: hasCedula,
      rifMatch: true,
      livenessMatch: hasFrames,
    },
  };

  const passedPrecheck =
    result.verified ||
    (result.requiresHumanReview &&
      result.cedulaOk &&
      result.faceVideoOk &&
      result.instructionsFollowed);
  const nextStatus: BuyerKycStatus = passedPrecheck ? 'pending_review' : 'rejected';
  const nowIso = new Date().toISOString();
  const deleteAfter = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();

  const sessionRef = await addDoc(collection(db, COLLECTIONS.BIOMETRICS), {
    comprador_uid: user.uid,
    nombre_comprador: payload.buyer.fullName,
    cedula: payload.buyer.cedula,
    estado: nextStatus,
    proveedor: result.provider || 'human_admin_review',
    external_session_id: result.externalSessionId || '',
    cedula_imagen_url: payload.cedulaImage.slice(0, 150000),
    rostros_frames: payload.faceFrames.slice(0, 4).map((f) => f.slice(0, 140000)),
    instrucciones: payload.instructions.slice(0, 6),
    precheck_resumen: (result.summary || '').slice(0, 300),
    precheck_checklist: {
      cedulaLegible: Boolean(result.cedulaOk),
      faceDetected: Boolean(result.faceVideoOk),
      livenessConsistent: Boolean(result.instructionsFollowed),
      faceMatchesDocument: Boolean(result.faceMatchesDocument ?? true),
    },
    consentimiento_fecha: payload.buyer.biometricConsentAt || nowIso,
    eliminar_despues_de: deleteAfter,
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  });

  await updateDoc(doc(db, COLLECTIONS.BUYERS, user.uid), {
    kyc_estado: nextStatus,
    kyc_intentos: (payload.buyer.kycAttempts || 0) + 1,
    kyc_proveedor: result.provider || 'human_admin_review',
    kyc_resumen: (result.summary || '').slice(0, 300),
    kyc_motivo_rechazo: nextStatus === 'rejected' ? (result.reason || '').slice(0, 300) : '',
    kyc_updated_at: nowIso,
    updated_at: serverTimestamp(),
  });

  if (nextStatus === 'pending_review') {
    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Nueva verificación KYC de comprador: ${payload.buyer.fullName}`,
      body: `Cédula ${payload.buyer.cedula} espera revisión humana en Consola Administrativa.`,
      referenceId: sessionRef.id,
    });
  }

  return { result, sessionId: sessionRef.id, nextStatus };
}

export async function deleteBuyerBiometrics(sessionId: string): Promise<void> {
  await deleteDoc(doc(db, COLLECTIONS.BIOMETRICS, sessionId));
}

export function subscribeBuyerKycSessions(
  buyerUid: string,
  cb: (sessions: BuyerKycSession[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.BIOMETRICS), where('comprador_uid', '==', buyerUid));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapKycSession(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      cb(list);
    },
    (err) => {
      if (isExpectedAuthTeardownError(err, buyerUid)) return;
      console.warn('Error en suscripción KYC:', err);
      onError?.(err);
    }
  );
}

function mapKycSession(id: string, d: Record<string, unknown>): BuyerKycSession {
  const chk = (d.precheck_checklist as Record<string, boolean>) || {};
  return {
    id,
    buyerUid: String(d.comprador_uid || ''),
    buyerName: String(d.nombre_comprador || 'Comprador'),
    cedula: String(d.cedula || ''),
    status: (d.estado as BuyerKycStatus) || 'pending_review',
    provider: String(d.proveedor || 'human_admin_review'),
    externalSessionId: typeof d.external_session_id === 'string' ? d.external_session_id : undefined,
    cedulaImageUrl: String(d.cedula_imagen_url || ''),
    faceFrames: Array.isArray(d.rostros_frames) ? (d.rostros_frames as string[]) : [],
    instructions: Array.isArray(d.instrucciones) ? (d.instrucciones as string[]) : [],
    aiPrecheckSummary: String(d.precheck_resumen || ''),
    aiPrecheckChecklist: {
      cedulaLegible: Boolean(chk.cedulaLegible),
      faceDetected: Boolean(chk.faceDetected),
      livenessConsistent: Boolean(chk.livenessConsistent),
      faceMatchesDocument: Boolean(chk.faceMatchesDocument),
    },
    biometricConsentAt: String(d.consentimiento_fecha || ''),
    deleteAfter: String(d.eliminar_despues_de || ''),
    reviewedByUid: typeof d.revisado_por_uid === 'string' ? d.revisado_por_uid : undefined,
    reviewedByName: typeof d.revisado_por_nombre === 'string' ? d.revisado_por_nombre : undefined,
    reviewNote: typeof d.nota_revision === 'string' ? d.nota_revision : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

// ======================================================
// MERCHANT AUTH & PROFILE
// ======================================================

export async function loadMerchantByUid(uid: string): Promise<MerchantAccount | null> {
  const path = `${COLLECTIONS.MERCHANTS}/${uid}`;
  try {
    const snap = await withTimeout(getDoc(doc(db, COLLECTIONS.MERCHANTS, uid)), 'consultar el comercio', 15000);
    if (!snap.exists()) return null;
    const devices = await listDevicesFromFirestore(uid);
    return mapFirestoreMerchant(uid, snap.data() as Record<string, unknown>, devices);
  } catch (err) {
    if (isPermissionDenied(err)) handleFirestoreError(err, OperationType.GET, path);
    throw err;
  }
}

export async function verifySeniat(docType: DocType, docNumber: string): Promise<SeniatVerificationResult> {
  try {
    if (isStaticNoBackendHost()) {
      throw new Error('CLIENT_SENIAT_FALLBACK');
    }
    return await apiFetch<SeniatVerificationResult>('/api/seniat/verify', {
      method: 'POST',
      body: JSON.stringify({ docType, docNumber }),
    });
  } catch (err) {
    const withSeniat = err as Error & { seniat?: SeniatVerificationResult };
    if (withSeniat.seniat) throw err;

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
        message: `RIF ${normalized} validado según algoritmo oficial SENIAT.`,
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
        message: 'Cédula inválida. Usa por ejemplo V-12345678.',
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
      message: `Cédula ${normalized} validada.`,
    };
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
}) {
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
    throw new Error('Selecciona la ubicación de tu tienda dentro del mapa de Venezuela.');
  }
  if (cleanAddress.length < 4) {
    throw new Error('Completa la dirección de tu tienda para tus clientes.');
  }
  if (!normalizedPhone) throw new Error('Número de teléfono venezolano inválido. Ej: 04121234567.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Correo electrónico inválido.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');
  if (cleanDesc.length < 5) throw new Error('Agrega una descripción breve de la tienda (mínimo 5 caracteres).');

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
  if (!payload.payoutBank.trim() || !normalizedPayoutPhone || cleanPayoutDocument.length < 5) {
    throw new Error('Completa correctamente los datos bancarios para recibir liquidaciones.');
  }
  if (cleanSeller.length < 2) throw new Error('Introduce el nombre completo del vendedor.');
  if (cleanStore.length < 2) throw new Error('Introduce el nombre de la tienda.');
  if (!payload.logoFile && !(payload.logoUrl || '').trim()) {
    throw new Error('La foto de perfil o logo del comercio es obligatoria.');
  }
  if (!payload.location || !isInsideVenezuela(payload.location.lat, payload.location.lng)) {
    throw new Error('Selecciona la ubicación de tu tienda dentro de Venezuela.');
  }
  const cleanLocation = payload.location;
  if (!normalizedPhone) throw new Error('Teléfono venezolano inválido.');
  if (payload.password.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres.');

  const seniat = payload.verifiedSeniat || (await verifySeniat(payload.docType, payload.docNumber));
  if (!seniat.valid) {
    const err = new Error(seniat.message) as Error & { seniat?: SeniatVerificationResult };
    err.seniat = seniat;
    throw err;
  }

  try {
    return await runWithRegistrationAuthHold(async () => {
      let credUser: User | null = null;
      let createdNewAuthUser = false;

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
        if (code !== 'auth/email-already-in-use') throw authErr;
        let signInCred;
        try {
          signInCred = await signInWithEmailAndPassword(auth, cleanEmail, payload.password);
        } catch {
          throw new Error(
            'Este correo electrónico ya está registrado en AlExpressVE. Inicia sesión o usa la contraseña de tu cuenta existente.'
          );
        }
        const existingStore = await loadMerchantByUid(signInCred.user.uid);
        if (existingStore) {
          const reqRef = doc(db, COLLECTIONS.ACCOUNT_REQUESTS, `comercio_${signInCred.user.uid}`);
          const reqSnap = await getDoc(reqRef).catch(() => null);
          if (reqSnap && !reqSnap.exists()) {
            await setDoc(reqRef, {
              uid: signInCred.user.uid,
              tipo_cuenta: 'comercio',
              nombre: existingStore.sellerName.slice(0, 120),
              nombre_tienda: existingStore.storeName.slice(0, 120),
              email: existingStore.email.slice(0, 150),
              telefono: existingStore.phone.slice(0, 30),
              tipo_documento: existingStore.docType,
              documento: existingStore.docNumber.slice(0, 30),
              seniat_status: existingStore.seniatStatus,
              seniat_razon_social: (existingStore.seniatTaxpayerName || '').slice(0, 200),
              direccion: existingStore.address.slice(0, 300),
              estado: 'pending_review',
              created_at: serverTimestamp(),
              updated_at: serverTimestamp(),
            }).catch(() => undefined);
          }
          await signOut(auth).catch(() => undefined);
          throw new Error('Este correo ya tiene una tienda registrada en AlExpressVE. Usa "Iniciar sesión".');
        }
        credUser = signInCred.user;
      }

      await credUser.getIdToken(true).catch(() => undefined);
      const uid = credUser.uid;
      let resolvedPhotoUrl = '';
      let photoWarning: string | undefined;
      try {
        const resolved = await resolveMandatoryProfilePhoto(
          uid,
          payload.logoFile,
          payload.logoUrl
        );
        resolvedPhotoUrl = resolved.url;
        photoWarning = resolved.warning;
      } catch (photoErr) {
        if (createdNewAuthUser) {
          await credUser.delete().catch(() => undefined);
        } else {
          await signOut(auth).catch(() => undefined);
        }
        throw photoErr;
      }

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
        titular_pago_nombre: cleanSeller,
        email: cleanEmail,
        descripcion: cleanDesc,
        slug,
        url_tienda: storeUrl,
        tipo_comercio: payload.docType === 'RIF' ? 'SUPERMERCADO_GRANDE' : 'PEQUENO_NEGOCIO',
        rol: 'vendedor',
        es_administrador: false,
        pais: 'VE',
        ubicacion_lat: cleanLocation.lat,
        ubicacion_lng: cleanLocation.lng,
        ubicacion_fuente: cleanLocation.source,
        verificado: false,
        verificacion_estado: 'unverified',
        estado_aprobacion: 'pending_review',
        aprobado_admin: false,
        cuenta_suspendida: false,
        strikes: 0,
        solicitud_eliminacion: false,
        estado_cuenta: 'activa',
        delivery_habilitado: Boolean(payload.deliveryEnabled),
        delivery_modo: payload.deliveryEnabled ? 'flat' : 'disabled',
        delivery_tarifa_fija_usd: payload.deliveryEnabled ? 2.5 : 0,
        delivery_gratis_desde_usd: 0,
        delivery_condiciones: payload.deliveryEnabled ? DEFAULT_DELIVERY_CONFIG.conditions || '' : '',
        delivery_zonas: [],
        horarios_resumen: 'Lun - Sáb: 8:00 AM - 6:00 PM',
        horarios_semana: DEFAULT_STORE_SCHEDULE,
        direccion: cleanAddress,
        foto_perfil: resolvedPhotoUrl,
        pagina_web: cleanWebsite,
        calificacion_promedio: 0,
        calificacion_total: 0,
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
        ubicacion_lat: cleanLocation.lat,
        ubicacion_lng: cleanLocation.lng,
        ubicacion_fuente: cleanLocation.source,
        delivery_habilitado: Boolean(payload.deliveryEnabled),
        delivery_modo: payload.deliveryEnabled ? 'flat' : 'disabled',
        delivery_tarifa_fija_usd: payload.deliveryEnabled ? 2.5 : 0,
        delivery_gratis_desde_usd: 0,
        delivery_condiciones: payload.deliveryEnabled ? DEFAULT_DELIVERY_CONFIG.conditions || '' : '',
        delivery_zonas: [],
        horarios_resumen: 'Lun - Sáb: 8:00 AM - 6:00 PM',
        horarios_semana: DEFAULT_STORE_SCHEDULE,
        foto_perfil: resolvedPhotoUrl,
        whatsapp_publico: normalizedPhone,
        verificado: false,
        estado_aprobacion: 'pending_review',
        cuenta_suspendida: false,
        strikes: 0,
        calificacion_promedio: 0,
        calificacion_total: 0,
        pais: 'VE',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      };

      const reqRef = doc(db, COLLECTIONS.ACCOUNT_REQUESTS, `comercio_${uid}`);
      const existingReqSnap = await getDoc(reqRef).catch(() => null);
      const batch = writeBatch(db);
      batch.set(doc(db, COLLECTIONS.MERCHANTS, uid), merchantDoc);
      batch.set(doc(db, COLLECTIONS.PUBLIC_STORES, slug), publicStoreDoc);
      if (!existingReqSnap?.exists()) {
        batch.set(reqRef, {
          uid,
          tipo_cuenta: 'comercio',
          nombre: cleanSeller,
          nombre_tienda: cleanStore,
          email: cleanEmail,
          telefono: normalizedPhone,
          tipo_documento: payload.docType,
          documento: seniat.normalized,
          seniat_status: seniat.status,
          seniat_razon_social: (seniat.taxpayerName || '').slice(0, 200),
          direccion: cleanAddress,
          estado: 'pending_review',
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      }
      batch.set(
        doc(db, COLLECTIONS.MERCHANTS, uid, COLLECTIONS.SECURITY, 'secretKey'),
        secretBundle.privateFields
      );

      try {
        await batch.commit();
      } catch (writeErr) {
        if (createdNewAuthUser) {
          await credUser.delete().catch(() => undefined);
        } else {
          await signOut(auth).catch(() => undefined);
        }
        if (isPermissionDenied(writeErr)) {
          handleFirestoreError(writeErr, OperationType.CREATE, `${COLLECTIONS.ACCOUNT_REQUESTS}/comercio_${uid}`);
        }
        throw writeErr;
      }

      if (createdNewAuthUser && credUser) {
        await sendEmailVerification(credUser).catch(() => undefined);
      }

      void writeAuditLog({
        actorName: cleanSeller,
        actorRole: 'vendedor',
        action: 'MERCHANT_ACCOUNT_CREATED',
        targetType: 'solicitud_cuenta',
        targetId: `comercio_${uid}`,
        details: `Solicitud de cuenta de comercio "${cleanStore}" (${payload.docType}: ${seniat.normalized}) enviada a Consola Admin.`,
      }).catch(() => undefined);

      await notifyAdminsBroadcast({
        eventKey: 'soporte_tickets',
        title: `Nuevo comercio registrado: ${cleanStore}`,
        body: `${cleanSeller} (${payload.docType}: ${seniat.normalized}) envió su solicitud de comercio.`,
        referenceId: `comercio_${uid}`,
      });

      await signOut(auth).catch(() => undefined);
      return { email: cleanEmail, storeName: cleanStore, seniat, photoWarning };
    });
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function loginMerchant(payload: {
  email: string;
  password: string;
  deviceName: string;
}): Promise<{ status: 'authenticated'; merchant: MerchantAccount }> {
  await persistenceReady;
  try {
    const cred = await signInWithEmailAndPassword(auth, payload.email.trim().toLowerCase(), payload.password);
    const merchant = await loadMerchantByUid(cred.user.uid);
    if (!merchant) {
      throw new Error('Esta cuenta no tiene un comercio registrado en AlExpressVE Comercios.');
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
    const redeem = httpsCallable<{ secretKey: string }, { customToken?: string }>(functions, 'redeemSecretKey');
    const result = await withTimeout(redeem({ secretKey: key }), 'validar Secret Key', 20000);
    if (!result.data?.customToken) throw new Error('Firebase no devolvió una credencial válida.');
    const cred = await signInWithCustomToken(auth, result.data.customToken);
    const merchant = await loadMerchantByUid(cred.user.uid);
    if (!merchant) {
      await signOut(auth);
      throw new Error('No se encontró la tienda asociada a esta Secret Key.');
    }
    await registerDeviceInFirestore(cred.user.uid, deviceName);
    return { merchant };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function sendResetPassword(email: string): Promise<void> {
  const cleanEmail = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Ingresa un correo electrónico válido.');
  }
  try {
    await sendPasswordResetEmail(auth, cleanEmail);
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export function extractPasswordResetCode(rawInput: string): string {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('oobCode=')) {
      const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://dummy.local/?${trimmed.split('?').pop() || ''}`);
      const code = parsed.searchParams.get('oobCode');
      if (code) return code.trim();
    }
  } catch {
    const m = trimmed.match(/oobCode=([^&\s]+)/i);
    if (m?.[1]) return decodeURIComponent(m[1]).trim();
  }
  return trimmed;
}

export async function verifyPasswordResetOobCode(rawCode: string): Promise<string> {
  const code = extractPasswordResetCode(rawCode);
  if (!code) throw new Error('Ingresa el código o enlace recibido en tu correo.');
  try {
    return await verifyPasswordResetCode(auth, code);
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function completePasswordResetWithOobCode(
  rawCode: string,
  newPassword: string
): Promise<string> {
  const code = extractPasswordResetCode(rawCode);
  if (!code) throw new Error('Ingresa el código o enlace recibido en tu correo.');
  if (newPassword.length < 8) {
    throw new Error('La nueva contraseña debe tener al menos 8 caracteres.');
  }
  try {
    const email = await verifyPasswordResetCode(auth, code);
    await confirmPasswordReset(auth, code, newPassword);
    return email;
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
  deliveryConfig?: DeliveryConfig;
  scheduleSummary?: string;
  schedule?: StoreScheduleDay[];
  payoutBank?: string;
  payoutPhone?: string;
  payoutDocument?: string;
  payoutHolderName?: string;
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
    if (cleanDesc.length < 5) throw new Error('La descripción debe tener al menos 5 caracteres.');
    updates.descripcion = cleanDesc;
    publicUpdates.descripcion = cleanDesc;
  }
  if (typeof payload.website === 'string') {
    const w = payload.website.trim().slice(0, 300);
    if (w && !/^https?:\/\//i.test(w)) throw new Error('La página web debe comenzar con https:// o http://.');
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
  if (payload.deliveryConfig) {
    const rawMode = payload.deliveryConfig.mode;
    const safeMode: DeliveryConfig['mode'] =
      rawMode === 'disabled' || rawMode === 'free' || rawMode === 'flat' || rawMode === 'zones'
        ? rawMode
        : 'flat';
    const enabled = safeMode !== 'disabled';
    const safeFlatFee = Math.min(10000, Math.max(0, round2(Number(payload.deliveryConfig.flatFeeUsd) || 0)));
    const safeFreeOver = Math.min(100000, Math.max(0, round2(Number(payload.deliveryConfig.freeOverUsd) || 0)));
    const safeConditions = String(payload.deliveryConfig.conditions || '').trim().slice(0, 300);
    const safeZones = (payload.deliveryConfig.zones || []).slice(0, 40).map((z, idx) => ({
      id: String(z.id || `zona_${idx + 1}`).trim().slice(0, 64) || `zona_${idx + 1}`,
      nombre: String(z.name || '').trim().slice(0, 80) || `Zona ${idx + 1}`,
      ciudad_estado: String(z.cityOrState || '').trim().slice(0, 80),
      tarifa_usd: Math.min(10000, Math.max(0, round2(Number(z.priceUsd) || 0))),
      distancia_max_km: Math.min(5000, Math.max(0, round2(Number(z.maxDistanceKm) || 0))),
      notas: String(z.notes || '').trim().slice(0, 140),
    }));

    updates.delivery_habilitado = enabled;
    updates.delivery_modo = safeMode;
    updates.delivery_tarifa_fija_usd = safeFlatFee;
    updates.delivery_gratis_desde_usd = safeFreeOver;
    updates.delivery_condiciones = safeConditions;
    updates.delivery_zonas = safeZones;

    publicUpdates.delivery_habilitado = enabled;
    publicUpdates.delivery_modo = safeMode;
    publicUpdates.delivery_tarifa_fija_usd = safeFlatFee;
    publicUpdates.delivery_gratis_desde_usd = safeFreeOver;
    publicUpdates.delivery_condiciones = safeConditions;
    publicUpdates.delivery_zonas = safeZones;
  }
  if (typeof payload.scheduleSummary === 'string') {
    updates.horarios_resumen = payload.scheduleSummary.trim().slice(0, 180);
    publicUpdates.horarios_resumen = updates.horarios_resumen;
  }
  if (payload.schedule) {
    const safeSchedule = payload.schedule.slice(0, 7).map((d, idx) => ({
      day: (String(d.day || DEFAULT_STORE_SCHEDULE[idx % 7].day).slice(0, 12) as StoreScheduleDay['day']),
      open: Boolean(d.open),
      from: String(d.from || '08:00').slice(0, 10),
      to: String(d.to || '18:00').slice(0, 10),
    }));
    updates.horarios_semana = safeSchedule;
    publicUpdates.horarios_semana = safeSchedule;
  }
  if (typeof payload.payoutBank === 'string' && payload.payoutBank.trim()) {
    updates.banco_receptor = payload.payoutBank.trim().slice(0, 80);
  }
  if (typeof payload.payoutPhone === 'string' && payload.payoutPhone.trim()) {
    const normPayout = normalizePhoneVE(payload.payoutPhone);
    if (!normPayout) throw new Error('Teléfono Pago Móvil de liquidación inválido.');
    updates.telefono_pago = normPayout;
  }
  if (typeof payload.payoutDocument === 'string' && payload.payoutDocument.trim()) {
    updates.cedula_titular_pago = payload.payoutDocument.trim().toUpperCase().slice(0, 20);
  }
  if (typeof payload.payoutHolderName === 'string' && payload.payoutHolderName.trim()) {
    updates.titular_pago_nombre = payload.payoutHolderName.trim().slice(0, 100);
  }
  if (typeof payload.suspended === 'boolean') {
    updates.cuenta_suspendida = payload.suspended;
    updates.estado_cuenta = payload.suspended ? 'suspendida' : 'activa';
    publicUpdates.cuenta_suspendida = payload.suspended;
  }
  if (payload.logoFile) {
    try {
      const uploaded = (await uploadAsset(payload.logoFile, user.uid, 'perfil')).slice(0, 145000);
      updates.foto_perfil = uploaded;
      publicUpdates.foto_perfil = uploaded;
      await updateAuthProfile(user, { photoURL: uploaded }).catch(() => undefined);
    } catch (uploadErr) {
      warning = uploadErr instanceof Error ? uploadErr.message : 'Datos guardados sin actualizar imagen.';
    }
  } else if (typeof payload.logoUrl === 'string' && payload.logoUrl.trim()) {
    const cleanLogo = payload.logoUrl.slice(0, 145000);
    updates.foto_perfil = cleanLogo;
    publicUpdates.foto_perfil = cleanLogo;
  }

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, user.uid);
  const snap = await getDoc(merchantRef);
  if (!snap.exists()) throw new Error('Comercio no encontrado.');
  const existingData = snap.data() as Record<string, unknown>;
  const slug = String(existingData.slug || buildStoreSlug(String(existingData.nombre_tienda || 'tienda'), user.uid));

  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, slug);
  const hasPublicChanges = Object.keys(publicUpdates).length > 1;
  const pubSnap = hasPublicChanges ? await getDoc(pubRef).catch(() => null) : null;

  try {
    if (pubSnap?.exists() && hasPublicChanges) {
      const batch = writeBatch(db);
      batch.update(merchantRef, updates);
      batch.update(pubRef, publicUpdates);
      await withTimeout(batch.commit(), 'actualizar perfil y ficha pública del comercio', 20000);
    } else {
      await withTimeout(updateDoc(merchantRef, updates), 'actualizar perfil del comercio', 20000);
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        pubSnap?.exists() && hasPublicChanges
          ? `${COLLECTIONS.MERCHANTS}/${user.uid}+${COLLECTIONS.PUBLIC_STORES}/${slug}`
          : `${COLLECTIONS.MERCHANTS}/${user.uid}`
      );
    }
    throw new Error(mapFirebaseError(err));
  }

  const merchant = await loadMerchantByUid(user.uid);
  if (!merchant) throw new Error('No se pudo recargar el comercio.');
  return { merchant, warning };
}

export async function submitMerchantVerificationToAdmin(payload: {
  merchant: MerchantAccount;
  cedulaImage: string;
  rifImage?: string;
  faceFrames: string[];
  instructions: string[];
  videoDurationSec: number;
}): Promise<{
  result: IdentityVerificationResult;
  merchant?: MerchantAccount;
  submittedToAdmin: boolean;
  requestId?: string;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para verificar tu cuenta.');

  const hasCedula = Boolean(payload.cedulaImage && payload.cedulaImage.startsWith('data:image/'));
  const hasRif =
    payload.merchant.docType !== 'RIF' ||
    Boolean(payload.rifImage && payload.rifImage.startsWith('data:image/'));
  const hasFrames = Array.isArray(payload.faceFrames) && payload.faceFrames.length >= 2;
  const followedInstructions = Array.isArray(payload.instructions) && payload.instructions.length > 0;

  if (!hasCedula || !hasRif || !hasFrames) {
    throw new Error('Completa la foto de Cédula, comprobante RIF (si aplica) y la captura facial en video antes de enviar.');
  }

  // La IA no verifica identidades ni RIF: los recaudos pasan directamente a revisión de los administradores humanos.
  const reviewSummary =
    'Recaudos documentales y captura facial enviados a revisión manual en la Consola de Administración.';

  const result: IdentityVerificationResult = {
    verified: false,
    requiresHumanReview: true,
    provider: 'human_admin_review',
    aiUnavailable: false,
    cedulaOk: hasCedula,
    rifOk: hasRif,
    faceVideoOk: hasFrames,
    instructionsFollowed: followedInstructions,
    summary: reviewSummary,
    reason: 'Tu verificación fue enviada a la Consola de Administración para revisión y aprobación manual.',
    checklist: {
      cedulaMatch: hasCedula,
      rifMatch: hasRif,
      livenessMatch: hasFrames,
    },
  };

  let createdReqId = '';
  try {
    const reqRef = await addDoc(collection(db, COLLECTIONS.MERCHANT_VERIFICATIONS), {
      vendedor_uid: user.uid,
      nombre_vendedor: payload.merchant.sellerName.slice(0, 120),
      nombre_tienda: payload.merchant.storeName.slice(0, 120),
      slug: payload.merchant.slug.slice(0, 80),
      tipo_solicitud:
        payload.merchant.docType === 'RIF' ? 'verificacion_rif_identidad' : 'verificacion_identidad',
      tipo_documento: payload.merchant.docType,
      rif_cedula: payload.merchant.docNumber.slice(0, 30),
      seniat_status: payload.merchant.seniatStatus,
      seniat_razon_social: (payload.merchant.seniatTaxpayerName || '').slice(0, 200),
      estado: 'pending_review',
      proveedor: 'human_admin_review',
      ai_precheck_aprobado: false,
      precheck_resumen: reviewSummary,
      precheck_checklist: {
        cedulaOk: Boolean(result.cedulaOk),
        rifOk: Boolean(result.rifOk),
        faceVideoOk: Boolean(result.faceVideoOk),
        instructionsFollowed: Boolean(result.instructionsFollowed),
        faceMatchesDocument: true,
      },
      cedula_imagen_url: payload.cedulaImage.slice(0, 160000),
      rif_imagen_url: (payload.rifImage || '').slice(0, 160000),
      rostros_frames: payload.faceFrames.slice(0, 4).map((f) => f.slice(0, 140000)),
      instrucciones: payload.instructions.slice(0, 6),
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });
    createdReqId = reqRef.id;
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.MERCHANT_VERIFICATIONS);
    }
    throw err;
  }

  try {
    await updateDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid), {
      verificacion_estado: 'pending_review',
      verificacion_resumen: 'Documentación y RIF enviados a la Consola de Administración.',
      verificacion_motivo_rechazo: '',
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANTS}/${user.uid}`);
    }
    throw err;
  }

  void writeAuditLog({
    actorName: payload.merchant.sellerName,
    actorRole: 'vendedor',
    action: 'MERCHANT_VERIFICATION_SUBMITTED',
    targetType: 'verificacion_rif',
    targetId: createdReqId || user.uid,
    details: `${payload.merchant.storeName} (${payload.merchant.docType}: ${payload.merchant.docNumber}) envió recaudos a Consola Admin.`,
  });

  void notifyAdminsBroadcast({
    eventKey: 'soporte_tickets',
    title: `Nueva verificación RIF/Cédula: ${payload.merchant.storeName}`,
    body: `${payload.merchant.sellerName} (${payload.merchant.docType} ${payload.merchant.docNumber}) envió sus recaudos para revisión humana.`,
    referenceId: createdReqId || user.uid,
  });

  const updatedMerchant = await loadMerchantByUid(user.uid);
  return {
    result,
    merchant: updatedMerchant || undefined,
    submittedToAdmin: true,
    requestId: createdReqId,
  };
}

export async function upgradeMerchantToRif(
  merchant: MerchantAccount,
  rawRif: string,
  rifImageDataUrl?: string
): Promise<{ merchant: MerchantAccount; seniat: SeniatVerificationResult }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');
  if (merchant.docType === 'RIF') throw new Error('Tu cuenta ya se encuentra registrada con RIF.');
  const seniat = await verifySeniat('RIF', rawRif);
  if (!seniat.valid) throw new Error(seniat.message);

  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, user.uid), {
    tipo_documento: 'RIF',
    rif_cedula: seniat.normalized,
    seniat_status: seniat.status,
    seniat_razon_social: (seniat.taxpayerName || '').slice(0, 200),
    tipo_comercio: 'SUPERMERCADO_GRANDE',
    verificacion_estado: 'pending_review',
    verificacion_resumen: `Actualización a RIF (${seniat.normalized}) enviada a la Consola de Administración.`,
    verificacion_motivo_rechazo: '',
    updated_at: serverTimestamp(),
  });
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, merchant.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      tipo_documento: 'RIF',
      seniat_status: seniat.status,
      updated_at: serverTimestamp(),
    });
  }
  const verificationDocRef = doc(collection(db, COLLECTIONS.MERCHANT_VERIFICATIONS));
  batch.set(verificationDocRef, {
    vendedor_uid: user.uid,
    nombre_vendedor: merchant.sellerName.slice(0, 120),
    nombre_tienda: merchant.storeName.slice(0, 120),
    slug: merchant.slug.slice(0, 80),
    tipo_solicitud: 'actualizacion_a_rif',
    tipo_documento: 'RIF',
    rif_cedula: seniat.normalized.slice(0, 30),
    seniat_status: seniat.status,
    seniat_razon_social: (seniat.taxpayerName || '').slice(0, 200),
    estado: 'pending_review',
    proveedor: 'seniat_upgrade_admin_review',
    ai_precheck_aprobado: seniat.valid,
    precheck_resumen: `Solicitud de verificación por cambio a RIF (${seniat.normalized}). ${seniat.message}`.slice(0, 300),
    rif_imagen_url: rifImageDataUrl ? rifImageDataUrl.slice(0, 160000) : '',
    rostros_frames: [],
    instrucciones: [],
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.WRITE, COLLECTIONS.MERCHANT_VERIFICATIONS);
    }
    throw err;
  }

  void writeAuditLog({
    actorName: merchant.sellerName,
    actorRole: 'vendedor',
    action: 'MERCHANT_RIF_UPGRADE_SUBMITTED',
    targetType: 'verificacion_rif',
    targetId: verificationDocRef.id,
    details: `${merchant.storeName} actualizó documento a RIF ${seniat.normalized} para revisión administrativa.`,
  });

  const updated = await loadMerchantByUid(user.uid);
  if (!updated) throw new Error('No se pudo recargar el comercio.');
  return { merchant: updated, seniat };
}

export async function changeEmail(payload: {
  newEmail: string;
  currentPassword: string;
}): Promise<{ merchant: MerchantAccount }> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, payload.currentPassword));
  const clean = payload.newEmail.trim().toLowerCase().slice(0, 150);
  try {
    await updateEmail(user, clean);
    await sendEmailVerification(user).catch(() => undefined);
  } catch (emailErr) {
    if ((emailErr as { code?: string })?.code === 'auth/operation-not-allowed') {
      await verifyBeforeUpdateEmail(user, clean);
      throw new Error(`Te enviamos un enlace de confirmación a ${clean}.`);
    }
    throw emailErr;
  }
  await updateDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid), {
    email: clean,
    updated_at: serverTimestamp(),
  });
  const merchant = await loadMerchantByUid(user.uid);
  if (!merchant) throw new Error('Comercio no encontrado.');
  return { merchant };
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
  if (payload.currentPassword === payload.newPassword) {
    throw new Error('La nueva contraseña debe ser diferente a la contraseña actual.');
  }
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, payload.currentPassword));
    await updatePassword(user, payload.newPassword);
    const merchantRef = doc(db, COLLECTIONS.MERCHANTS, user.uid);
    const merchantSnap = await getDoc(merchantRef).catch(() => null);
    if (merchantSnap?.exists()) {
      const secretBundle = await createEncryptedSecretKey(payload.newPassword);
      await updateDoc(merchantRef, {
        ...secretBundle.publicFields,
        updated_at: serverTimestamp(),
      });
      await setDoc(
        doc(db, COLLECTIONS.MERCHANTS, user.uid, COLLECTIONS.SECURITY, 'secretKey'),
        secretBundle.privateFields
      );
    }
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function revealSecretKey(currentPassword: string): Promise<{ secretKey: string }> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword));
  const secRef = doc(db, COLLECTIONS.MERCHANTS, user.uid, COLLECTIONS.SECURITY, 'secretKey');
  const secSnap = await getDoc(secRef);
  let secret: string | null = null;
  if (secSnap.exists()) {
    secret = await decryptSecretKey(secSnap.data() as Record<string, unknown>, currentPassword).catch(() => null);
  }
  if (!secret) {
    const generated = await createEncryptedSecretKey(currentPassword);
    await updateDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid), {
      ...generated.publicFields,
      updated_at: serverTimestamp(),
    });
    await setDoc(secRef, generated.privateFields);
    secret = generated.secret;
  }
  return { secretKey: secret };
}

export async function requestAccountDeletion(payload: {
  currentPassword: string;
  confirmation: string;
}): Promise<{ merchant: MerchantAccount }> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Sesión no activa.');
  if (payload.confirmation.trim() !== 'ELIMINAR') throw new Error('Escribe exactamente ELIMINAR.');
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, payload.currentPassword));
  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, user.uid);
  const snap = await getDoc(merchantRef);
  const slug = snap.exists() ? String((snap.data() as Record<string, unknown>).slug || '') : '';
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
  const merchant = await loadMerchantByUid(user.uid);
  if (!merchant) throw new Error('Comercio no encontrado.');
  return { merchant };
}

export function subscribeMerchantProfile(uid: string, onUpdate: (merchant: MerchantAccount) => void): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.MERCHANTS, uid),
    async (snap) => {
      if (!snap.exists()) return;
      const devices = await listDevicesFromFirestore(uid);
      onUpdate(mapFirestoreMerchant(uid, snap.data() as Record<string, unknown>, devices));
    },
    (err) => {
      if (isExpectedAuthTeardownError(err, uid)) return;
      console.warn('Error en suscripción de perfil:', err);
    }
  );
}

// ======================================================
// CATEGORIES, STORES, PRODUCTS & REVIEWS
// ======================================================

function mapCategoryDoc(id: string, d: Record<string, unknown>): CategoryRecord {
  return {
    id,
    name: String(d.nombre || 'Categoría'),
    subcategories: Array.isArray(d.subcategorias) ? d.subcategorias.map(String) : [],
    active: d.activa !== false,
    order: Number(d.orden || 0),
    createdAt: toIsoDate(d.created_at),
  };
}

export async function listCategories(): Promise<CategoryRecord[]> {
  try {
    const snap = await getDocs(
      query(collection(db, COLLECTIONS.CATEGORIES), where('activa', '==', true))
    );
    if (snap.empty) return DEFAULT_CATEGORIES;
    return snap.docs
      .map((d) => mapCategoryDoc(d.id, d.data() as Record<string, unknown>))
      .filter((c) => c.active)
      .sort((a, b) => a.order - b.order);
  } catch {
    return DEFAULT_CATEGORIES;
  }
}

export function subscribeCategories(
  cb: (categories: CategoryRecord[]) => void,
  includeInactive = false
): () => void {
  const q = includeInactive
    ? collection(db, COLLECTIONS.CATEGORIES)
    : query(collection(db, COLLECTIONS.CATEGORIES), where('activa', '==', true));
  return onSnapshot(
    q,
    (snap) => {
      if (snap.empty) {
        cb(DEFAULT_CATEGORIES);
        return;
      }
      cb(
        snap.docs
          .map((d) => mapCategoryDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => a.order - b.order)
      );
    },
    () => cb(DEFAULT_CATEGORIES)
  );
}

export async function adminUpsertCategory(cat: CategoryRecord): Promise<void> {
  const id = cat.id.trim() || slugify(cat.name);
  await setDoc(doc(db, COLLECTIONS.CATEGORIES, id), {
    nombre: cat.name.trim().slice(0, 80),
    subcategorias: cat.subcategories.map((s) => s.trim()).filter(Boolean),
    activa: cat.active,
    orden: Number(cat.order || 0),
    updated_at: serverTimestamp(),
  });
}

export async function adminSeedDefaultCategories(): Promise<void> {
  const batch = writeBatch(db);
  for (const cat of DEFAULT_CATEGORIES) {
    batch.set(doc(db, COLLECTIONS.CATEGORIES, cat.id), {
      nombre: cat.name,
      subcategorias: cat.subcategories,
      activa: true,
      orden: cat.order,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });
  }
  await batch.commit();
}

export async function adminDeleteCategory(id: string): Promise<void> {
  await deleteDoc(doc(db, COLLECTIONS.CATEGORIES, id));
}

function mapProductDoc(id: string, p: Record<string, unknown>, fallbackUid = ''): Product {
  const rawRate = Number(p.tasa_usd_ves || 0);
  const rawUsd = Number(p.precio_usd || 0);
  const rawVes = Number(p.precio_ves || 0);
  const rawStock = typeof p.stock === 'number' && Number.isFinite(p.stock) ? Math.max(0, Math.floor(p.stock)) : 0;
  const rawApproval =
    p.estado_aprobacion === 'pending_review' ||
    p.estado_aprobacion === 'approved' ||
    p.estado_aprobacion === 'rejected'
      ? (p.estado_aprobacion as ProductApprovalStatus)
      : undefined;
  const adminApproved =
    typeof p.aprobado_admin === 'boolean'
      ? p.aprobado_admin
      : rawApproval
        ? rawApproval === 'approved'
        : undefined;
  return {
    id,
    merchantId: String(p.vendedor_uid || fallbackUid),
    storeName: String(p.nombre_tienda || ''),
    storeSlug: typeof p.slug_tienda === 'string' ? p.slug_tienda : undefined,
    name: String(p.nombre || ''),
    description: String(p.descripcion || ''),
    barcode: typeof p.codigo_barras === 'string' && p.codigo_barras.trim() ? p.codigo_barras.trim() : undefined,
    category: String(p.categoria || 'Otros'),
    subcategory: String(p.subcategoria || ''),
    price: Number(p.precio || 0),
    currency: p.moneda === 'VES' ? 'VES' : 'USD',
    priceUsd: rawUsd > 0 || p.moneda === 'USD' ? rawUsd : null,
    priceVes: rawVes > 0 || p.moneda === 'VES' ? rawVes : null,
    packageCostUsd: typeof p.costo_paquete === 'number' && p.costo_paquete > 0 ? p.costo_paquete : null,
    packageUnits: typeof p.unidades_paquete === 'number' && p.unidades_paquete >= 1 ? Math.floor(p.unidades_paquete) : null,
    unitCostUsd: typeof p.costo_unitario === 'number' && p.costo_unitario > 0 ? p.costo_unitario : null,
    profitMarginPercent: typeof p.porcentaje_ganancia === 'number' ? p.porcentaje_ganancia : null,
    storeCommissionPercent: typeof p.comision_tienda_pct === 'number' ? p.comision_tienda_pct : 20,
    offerPriceUsd: typeof p.precio_oferta_usd === 'number' && p.precio_oferta_usd > 0 ? p.precio_oferta_usd : null,
    isOffer: Boolean(p.en_oferta),
    available: p.disponible !== false && !p.bloqueado_admin,
    exchangeRate: rawRate > 0 ? rawRate : null,
    stock: rawStock,
    minStockAlert:
      typeof p.alerta_stock_minimo === 'number' && Number.isFinite(p.alerta_stock_minimo)
        ? Math.max(0, Math.floor(p.alerta_stock_minimo))
        : 5,
    comboSummary: typeof p.combo_resumen === 'string' && p.combo_resumen.trim() ? p.combo_resumen.trim() : undefined,
    bulkDiscountMinQty:
      typeof p.descuento_cantidad_min === 'number' && p.descuento_cantidad_min >= 2
        ? Math.floor(p.descuento_cantidad_min)
        : null,
    bulkDiscountPercent:
      typeof p.descuento_cantidad_pct === 'number' && p.descuento_cantidad_pct > 0
        ? p.descuento_cantidad_pct
        : null,
    salesCount: Number(p.ventas_totales || 0),
    ratingAverage: Number(p.calificacion_promedio || 0),
    ratingCount: Number(p.calificacion_total || 0),
    imageUrl: String(p.foto_url || ''),
    imageSource: p.image_source === 'google_preset' ? 'google_preset' : 'upload',
    googleSourceUrl: typeof p.google_source_url === 'string' && p.google_source_url ? p.google_source_url : undefined,
    moderatedBlocked: Boolean(p.bloqueado_admin),
    moderatedByAi: p.moderado_por_ia === 'gemini' ? 'gemini' : p.moderado_por_ia === 'human_admin' ? 'human_admin' : undefined,
    moderationSummary: typeof p.moderacion_resumen === 'string' && p.moderacion_resumen ? p.moderacion_resumen : undefined,
    ...(rawApproval ? { approvalStatus: rawApproval } : {}),
    ...(adminApproved !== undefined ? { adminApproved } : {}),
    ...(typeof p.revisado_por_uid === 'string' && p.revisado_por_uid ? { reviewedByUid: p.revisado_por_uid } : {}),
    ...(typeof p.revisado_por_nombre === 'string' && p.revisado_por_nombre ? { reviewedByName: p.revisado_por_nombre } : {}),
    ...(typeof p.motivo_rechazo_admin === 'string' && p.motivo_rechazo_admin ? { rejectionReason: p.motivo_rechazo_admin } : {}),
    createdAt: toIsoDate(p.created_at),
    updatedAt: toIsoDate(p.updated_at),
  };
}

function isProductPubliclyVisible(p: Product): boolean {
  if (p.moderatedBlocked || !p.available) return false;
  if (p.approvalStatus === 'pending_review' || p.approvalStatus === 'rejected') return false;
  if (p.adminApproved === false) return false;
  return true;
}

export async function getProducts(uid: string): Promise<{ products: Product[] }> {
  try {
    const snap = await getDocs(query(collection(db, COLLECTIONS.PRODUCTS), where('vendedor_uid', '==', uid)));
    return {
      products: snap.docs
        .map((d) => mapProductDoc(d.id, d.data() as Record<string, unknown>, uid))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  } catch {
    return { products: [] };
  }
}

export async function listAllActiveProducts(merchantIds?: string[]): Promise<Product[]> {
  try {
    let targetIds = Array.isArray(merchantIds)
      ? Array.from(new Set(merchantIds.map((id) => id.trim()).filter(Boolean)))
      : [];
    if (targetIds.length === 0) {
      const activeStores = await listActivePublicStores();
      targetIds = Array.from(new Set(activeStores.map((s) => s.merchantId).filter(Boolean)));
    }
    if (targetIds.length === 0) return [];

    const chunks: string[][] = [];
    for (let i = 0; i < targetIds.length; i += 30) {
      chunks.push(targetIds.slice(i, i + 30));
    }

    const collected: Product[] = [];
    const seenIds = new Set<string>();

    const chunkResults = await Promise.all(
      chunks.map(async (chunk) => {
        try {
          const snap = await getDocs(
            query(collection(db, COLLECTIONS.PRODUCTS), where('vendedor_uid', 'in', chunk))
          );
          return snap.docs.map((d) => mapProductDoc(d.id, d.data() as Record<string, unknown>));
        } catch {
          const perStore = await Promise.all(chunk.map((uid) => getProducts(uid)));
          return perStore.flatMap((r) => r.products);
        }
      })
    );

    for (const group of chunkResults) {
      for (const p of group) {
        if (seenIds.has(p.id)) continue;
        seenIds.add(p.id);
        if (isProductPubliclyVisible(p)) {
          collected.push(p);
        }
      }
    }

    return collected.sort((a, b) => (b.salesCount || 0) - (a.salesCount || 0));
  } catch {
    return [];
  }
}

export function subscribeAllProductsForAdmin(
  cb: (products: Product[]) => void,
  onError?: (err: unknown) => void
): () => void {
  let active = true;
  let chunkUnsubs: Array<() => void> = [];
  const chunkProducts = new Map<number, Product[]>();

  const emitMerged = () => {
    if (!active) return;
    const seen = new Set<string>();
    const merged: Product[] = [];
    for (const list of chunkProducts.values()) {
      for (const p of list) {
        if (!seen.has(p.id)) {
          seen.add(p.id);
          merged.push(p);
        }
      }
    }
    cb(merged.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  };

  const clearProductSubs = () => {
    for (const unsub of chunkUnsubs) unsub();
    chunkUnsubs = [];
    chunkProducts.clear();
  };

  const unsubMerchants = onSnapshot(
    collection(db, COLLECTIONS.MERCHANTS),
    (merchantSnap) => {
      clearProductSubs();
      const uids = Array.from(new Set(merchantSnap.docs.map((d) => d.id).filter(Boolean)));
      if (uids.length === 0) {
        cb([]);
        return;
      }
      for (let i = 0; i < uids.length; i += 30) {
        const chunkIdx = i;
        const chunk = uids.slice(i, i + 30);
        const unsubChunk = onSnapshot(
          query(collection(db, COLLECTIONS.PRODUCTS), where('vendedor_uid', 'in', chunk)),
          (prodSnap) => {
            chunkProducts.set(
              chunkIdx,
              prodSnap.docs.map((d) => mapProductDoc(d.id, d.data() as Record<string, unknown>))
            );
            emitMerged();
          },
          (err) => {
            console.warn('Error cargando catálogo global:', err);
            onError?.(err);
          }
        );
        chunkUnsubs.push(unsubChunk);
      }
    },
    (err) => {
      console.warn('Error cargando comercios para catálogo global:', err);
      onError?.(err);
    }
  );

  return () => {
    active = false;
    clearProductSubs();
    unsubMerchants();
  };
}

export async function adminSetProductBlocked(productId: string, blocked: boolean): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.PRODUCTS, productId), {
    bloqueado_admin: blocked,
    disponible: !blocked,
    ...(blocked ? { estado_aprobacion: 'rejected', aprobado_admin: false } : {}),
    updated_at: serverTimestamp(),
  });
}

export async function adminReviewProduct(
  product: Product,
  decision: 'approved' | 'rejected',
  reason: string,
  admin: { uid: string; name: string }
): Promise<void> {
  const cleanReason = reason.trim().slice(0, 350);
  if (decision === 'rejected' && cleanReason.length < 4) {
    throw new Error('Indica el motivo del rechazo del producto (mínimo 4 caracteres).');
  }
  const updates: Record<string, unknown> = {
    estado_aprobacion: decision,
    aprobado_admin: decision === 'approved',
    bloqueado_admin: decision === 'rejected',
    disponible: decision === 'approved' ? product.stock > 0 : false,
    motivo_rechazo_admin: decision === 'rejected' ? cleanReason : '',
    revisado_por_uid: admin.uid,
    revisado_por_nombre: admin.name.slice(0, 120),
    updated_at: serverTimestamp(),
  };
  try {
    await updateDoc(doc(db, COLLECTIONS.PRODUCTS, product.id), updates);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.PRODUCTS}/${product.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: product.merchantId,
    targetRole: 'vendedor',
    eventKey: 'registro_aprobado_rechazado',
    title:
      decision === 'approved'
        ? `Producto aprobado: ${product.name}`
        : `Producto rechazado: ${product.name}`,
    body:
      decision === 'approved'
        ? `Tu producto "${product.name}"${product.barcode ? ` (Cód. ${product.barcode})` : ''} fue aprobado por Administración y ya está visible en el marketplace.`
        : `Tu producto "${product.name}" fue rechazado por Administración: ${cleanReason}.`,
    linkModule: 'comercios',
    referenceId: product.id,
  });

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: decision === 'approved' ? 'PRODUCT_APPROVED' : 'PRODUCT_REJECTED',
    targetType: 'producto',
    targetId: product.id,
    details: `${product.name} (${product.storeName}) · ${cleanReason || decision}`,
  });
}

const UNSAFE_PRODUCT_CLIENT_RE =
  /\b(nsfw|porn|porno|pornograf[ií]a|desnud[oa]s?|nude|naked|er[oó]tic[oa]|sex(o|ual|shop|toy)?|vibrador|dildo|xxx|hentai|escort|prostituc|onlyfans|gore|cad[aá]ver|decapit|mutila|asesinat|violencia\s+extrema|arma(s)?\s+de\s+fuego|pistola|rev[oó]lver|rifle|munici[oó]n|escopeta|explosiv|dinamita|granada|droga(s)?|coca[ií]na|marihuana|cannabis|hero[ií]na|metanfetamina|fentanilo|suicid|autolesi[oó]n|terroris|racis|naz[ií]|pedofil|tarjetas?\s+clonad|billetes?\s+fals)\b/i;

export class ProductModerationBlockedError extends Error {
  moderation: ProductModerationResult;
  constructor(moderation: ProductModerationResult) {
    super(moderation.reason || 'Publicación bloqueada por moderación.');
    this.name = 'ProductModerationBlockedError';
    this.moderation = moderation;
  }
}

export async function moderateProductContent(payload: {
  title: string;
  description: string;
  category?: string;
  subcategory?: string;
  imageUrl?: string;
  barcode?: string;
}): Promise<ProductModerationResult> {
  if (!auth.currentUser) throw new Error('Inicia sesión para publicar.');
  const unsafe =
    UNSAFE_PRODUCT_CLIENT_RE.test(payload.title) ||
    UNSAFE_PRODUCT_CLIENT_RE.test(`${payload.description} ${payload.category || ''} ${payload.subcategory || ''}`);
  if (unsafe) {
    return {
      approved: false,
      decision: 'rejected',
      requiresHumanReview: false,
      provider: 'human_admin',
      titleApt: false,
      descriptionApt: false,
      imageApt: true,
      reason: 'Publicación bloqueada: contenido no apto o prohibido en AlExpressVE.',
      suggestions: ['Usa títulos e imágenes comerciales aptos para todo público.'],
      evaluatedWithAi: false,
    };
  }

  if (!isStaticNoBackendHost()) {
    try {
      const serverModeration = await apiFetch<ProductModerationResult>('/api/products/moderate', {
        method: 'POST',
        body: JSON.stringify({
          title: payload.title,
          description: payload.description,
          category: payload.category,
          subcategory: payload.subcategory,
          imageUrl: payload.imageUrl,
          barcode: payload.barcode,
        }),
      });
      if (serverModeration && typeof serverModeration.approved === 'boolean') {
        return {
          ...serverModeration,
          decision:
            serverModeration.decision ||
            (!serverModeration.approved
              ? 'rejected'
              : serverModeration.requiresHumanReview
                ? 'pending_review'
                : 'approved'),
        };
      }
    } catch {
      // If Gemini endpoint is unreachable, fall back cleanly to human admin review
    }
  }

  return {
    approved: true,
    decision: 'pending_review',
    requiresHumanReview: true,
    provider: 'human_admin',
    titleApt: true,
    descriptionApt: true,
    imageApt: true,
    reason: 'APIs de Gemini no disponibles; producto enviado automáticamente a revisión humana de Administración.',
    suggestions: [],
    evaluatedWithAi: false,
    skippedAi: true,
  };
}

export async function searchGoogleProductImages(queryText: string): Promise<{
  query: string;
  options: GoogleImageOption[];
  groundedWithGroq: boolean;
  groundedWithGemini?: boolean;
  groundedWithAi?: boolean;
}> {
  if (!isStaticNoBackendHost()) {
    try {
      return await apiFetch('/api/products/google-image-search', {
        method: 'POST',
        body: JSON.stringify({ query: queryText }),
      });
    } catch {
      // Fallback below
    }
  }
  {
    const clean = queryText.trim();
    const collected: GoogleImageOption[] = [];
    try {
      const wikiResp = await fetch(
        `https://commons.wikimedia.org/w/api.php?action=query&origin=*&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
          clean
        )}&gsrlimit=7&prop=imageinfo&iiprop=url|mime&iiurlwidth=480&format=json`
      );
      if (wikiResp.ok) {
        const wJson = (await wikiResp.json()) as {
          query?: {
            pages?: Record<
              string,
              {
                title?: string;
                imageinfo?: Array<{ thumburl?: string; url?: string; descriptionurl?: string; mime?: string }>;
              }
            >;
          };
        };
        for (const page of Object.values(wJson.query?.pages || {})) {
          if (collected.length >= 7) break;
          const info = page.imageinfo?.[0];
          const img = info?.thumburl || info?.url;
          if (!img || !info?.mime?.startsWith('image/') || info.mime.includes('svg')) continue;
          collected.push({
            id: `wiki-${collected.length}`,
            title: (page.title || clean).replace(/^File:/i, '').replace(/\.[^.]+$/, '').slice(0, 80),
            subtitle: 'Wikimedia Commons',
            imageUrl: img,
            originalImageUrl: img,
            sourceUrl: info.descriptionurl || 'https://commons.wikimedia.org',
            sourceHost: 'commons.wikimedia.org',
            hasRealPhoto: true,
          });
        }
      }
    } catch {
      // ignore
    }
    return {
      query: clean,
      options: collected.slice(0, 7),
      groundedWithGroq: false,
      groundedWithGemini: false,
      groundedWithAi: false,
    };
  }
}

export async function createProduct(payload: {
  merchant: MerchantAccount;
  exchangeRate: number | null;
  name: string;
  description: string;
  barcode: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  stock: number;
  minStockAlert?: number;
  comboSummary?: string;
  bulkDiscountMinQty?: number | null;
  bulkDiscountPercent?: number | null;
  packageCostUsd?: number | null;
  packageUnits?: number | null;
  unitCostUsd?: number | null;
  profitMarginPercent?: number | null;
  storeCommissionPercent?: number | null;
  isOffer?: boolean;
  offerPriceUsd?: number | null;
  available?: boolean;
  imageUrl: string;
  imageFile?: File | null;
  imageSource: 'upload' | 'google_preset';
  googleSourceUrl?: string;
}): Promise<{ product: Product; photoWarning?: string; moderation: ProductModerationResult }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para publicar productos.');
  if (payload.merchant.suspended || (payload.merchant.strikes ?? 0) >= 3) {
    throw new Error('Tu cuenta de comercio está suspendida y no puede publicar productos. Abre un ticket con soporte humano.');
  }

  const cleanName = payload.name.trim().slice(0, 120);
  const cleanDescription = payload.description.trim().slice(0, 500);
  const cleanBarcode = normalizeBarcodeValue(payload.barcode);
  const cleanCategory = payload.category.trim().slice(0, 60);
  const cleanSubcategory = payload.subcategory.trim().slice(0, 80);
  const cleanStock = Math.floor(Number(payload.stock));
  const cleanMinStock =
    typeof payload.minStockAlert === 'number' && Number.isFinite(payload.minStockAlert)
      ? Math.max(0, Math.min(100000, Math.floor(payload.minStockAlert)))
      : 5;
  const cleanCombo = (payload.comboSummary || '').trim().slice(0, 200);
  const cleanBulkMin =
    typeof payload.bulkDiscountMinQty === 'number' && payload.bulkDiscountMinQty >= 2
      ? Math.min(1000, Math.floor(payload.bulkDiscountMinQty))
      : null;
  const cleanBulkPct =
    cleanBulkMin && typeof payload.bulkDiscountPercent === 'number' && payload.bulkDiscountPercent > 0
      ? Math.min(80, round2(payload.bulkDiscountPercent))
      : null;

  if (cleanName.length < 2) throw new Error('El nombre del producto debe tener al menos 2 caracteres.');
  if (cleanDescription.length < 5) throw new Error('La descripción debe tener al menos 5 caracteres.');
  if (!isValidProductBarcode(cleanBarcode)) {
    throw new Error('Escanea con la cámara o ingresa un código de barras válido (4 a 64 caracteres).');
  }
  if (!(payload.price > 0)) throw new Error('El precio debe ser mayor a 0.');
  if (!Number.isFinite(cleanStock) || cleanStock < 0) throw new Error('Stock inválido.');
  if (payload.merchant.docType === 'CEDULA' && payload.imageSource !== 'google_preset') {
    throw new Error('Comercios con Cédula deben elegir una de las 7 opciones predeterminadas.');
  }

  let finalImageUrl = payload.imageUrl;
  let photoWarning: string | undefined;
  if (payload.imageFile && payload.imageSource === 'upload') {
    try {
      finalImageUrl = await uploadAsset(payload.imageFile, user.uid, 'producto');
    } catch {
      photoWarning = 'Se guardó la imagen comprimida localmente.';
    }
  }
  if (!finalImageUrl) throw new Error('Incluye una imagen válida.');

  const moderation = await moderateProductContent({
    title: cleanName,
    description: cleanDescription,
    category: cleanCategory,
    subcategory: cleanSubcategory,
    imageUrl: finalImageUrl,
    barcode: cleanBarcode,
  });
  if (!moderation.approved) throw new ProductModerationBlockedError(moderation);

  const approvedByGemini = moderation.decision === 'approved' && moderation.evaluatedWithAi === true;
  const rate = payload.exchangeRate && payload.exchangeRate > 0 ? payload.exchangeRate : null;
  const priceUsd =
    payload.currency === 'USD' ? payload.price : rate ? round2(payload.price / rate) : 0;
  const priceVes =
    payload.currency === 'VES' ? payload.price : rate ? round2(payload.price * rate) : 0;

  const pkgCost = typeof payload.packageCostUsd === 'number' && payload.packageCostUsd > 0 ? round2(payload.packageCostUsd) : 0;
  const pkgUnits = typeof payload.packageUnits === 'number' && payload.packageUnits >= 1 ? Math.floor(payload.packageUnits) : 1;
  const unitCost = typeof payload.unitCostUsd === 'number' && payload.unitCostUsd > 0 ? round2(payload.unitCostUsd) : pkgCost > 0 ? round2(pkgCost / pkgUnits) : 0;
  const profitPct = typeof payload.profitMarginPercent === 'number' && payload.profitMarginPercent >= 0 ? round2(payload.profitMarginPercent) : 0;
  const commPct = typeof payload.storeCommissionPercent === 'number' ? payload.storeCommissionPercent : 20;

  const docData = {
    vendedor_uid: user.uid,
    nombre_tienda: payload.merchant.storeName.slice(0, 100),
    slug_tienda: payload.merchant.slug,
    nombre: cleanName,
    descripcion: cleanDescription,
    codigo_barras: cleanBarcode,
    categoria: cleanCategory,
    subcategoria: cleanSubcategory,
    precio: payload.price,
    moneda: payload.currency,
    precio_usd: priceUsd,
    precio_ves: priceVes,
    costo_paquete: pkgCost,
    unidades_paquete: pkgUnits,
    costo_unitario: unitCost,
    porcentaje_ganancia: profitPct,
    comision_tienda_pct: commPct,
    en_oferta: Boolean(payload.isOffer && payload.offerPriceUsd && payload.offerPriceUsd > 0),
    precio_oferta_usd:
      payload.isOffer && payload.offerPriceUsd && payload.offerPriceUsd > 0
        ? round2(payload.offerPriceUsd)
        : 0,
    disponible: cleanStock > 0 ? payload.available !== false : false,
    bloqueado_admin: false,
    estado_aprobacion: approvedByGemini ? 'approved' : 'pending_review',
    aprobado_admin: approvedByGemini,
    moderado_por_ia: approvedByGemini ? 'gemini' : 'human_admin',
    moderacion_resumen: (moderation.reason || '').slice(0, 260),
    motivo_rechazo_admin: '',
    revisado_por_uid: approvedByGemini ? 'gemini-ia' : '',
    revisado_por_nombre: approvedByGemini ? 'IA Gemini AlExpressVE' : '',
    tasa_usd_ves: rate ?? 0,
    stock: cleanStock,
    alerta_stock_minimo: cleanMinStock,
    combo_resumen: cleanCombo,
    descuento_cantidad_min: cleanBulkMin,
    descuento_cantidad_pct: cleanBulkPct,
    ventas_totales: 0,
    calificacion_promedio: 0,
    calificacion_total: 0,
    foto_url: finalImageUrl.slice(0, 500000),
    image_source: payload.imageSource,
    google_source_url: (payload.googleSourceUrl || '').slice(0, 1000),
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  let ref;
  try {
    ref = await addDoc(collection(db, COLLECTIONS.PRODUCTS), docData);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.PRODUCTS);
    }
    throw err;
  }

  await writeAuditLog({
    actorName: payload.merchant.storeName,
    actorRole: 'vendedor',
    action: approvedByGemini ? 'PRODUCT_APPROVED_BY_GEMINI_AI' : 'PRODUCT_SUBMITTED_FOR_ADMIN_REVIEW',
    targetType: 'producto',
    targetId: ref.id,
    details: `${cleanName} · Cód. ${cleanBarcode} · ${approvedByGemini ? 'Aprobado por Gemini IA' : 'Pendiente revisión humana admin'}`,
  });

  if (approvedByGemini) {
    void sendNotification({
      targetUid: user.uid,
      targetRole: 'vendedor',
      eventKey: 'pedido_confirmado',
      title: `Producto publicado con Gemini IA: ${cleanName}`,
      body: `Tu producto "${cleanName}" aprobó el análisis de Gemini y ya está publicado en la tienda.`,
      linkModule: 'comercios',
      referenceId: ref.id,
    });
  } else {
    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Producto para revisión humana: ${cleanName}`,
      body: `${payload.merchant.storeName} publicó "${cleanName}". Gemini no estuvo disponible; requiere aprobación en Consola Admin.`,
      referenceId: ref.id,
    });
  }

  return {
    photoWarning,
    moderation,
    product: mapProductDoc(ref.id, { ...docData, created_at: new Date(), updated_at: new Date() }, user.uid),
  };
}

export async function updateProduct(payload: {
  product: Product;
  name: string;
  description: string;
  barcode?: string;
  category: string;
  subcategory: string;
  price: number;
  currency: 'USD' | 'VES';
  stock: number;
  minStockAlert?: number;
  comboSummary?: string;
  bulkDiscountMinQty?: number | null;
  bulkDiscountPercent?: number | null;
  packageCostUsd?: number | null;
  packageUnits?: number | null;
  unitCostUsd?: number | null;
  profitMarginPercent?: number | null;
  storeCommissionPercent?: number | null;
  isOffer?: boolean;
  offerPriceUsd?: number | null;
  available?: boolean;
  exchangeRate: number | null;
}): Promise<{ product: Product; moderation: ProductModerationResult }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para editar productos.');
  const cleanName = payload.name.trim().slice(0, 120);
  const cleanDescription = payload.description.trim().slice(0, 500);
  const rawBarcode = payload.barcode !== undefined ? payload.barcode : payload.product.barcode || '';
  const cleanBarcode = normalizeBarcodeValue(rawBarcode);
  const cleanCategory = payload.category.trim().slice(0, 60);
  const cleanSubcategory = payload.subcategory.trim().slice(0, 80);
  const cleanStock = Math.floor(Number(payload.stock));
  const cleanMinStock =
    typeof payload.minStockAlert === 'number' && Number.isFinite(payload.minStockAlert)
      ? Math.max(0, Math.min(100000, Math.floor(payload.minStockAlert)))
      : payload.product.minStockAlert ?? 5;
  const cleanCombo =
    payload.comboSummary !== undefined
      ? payload.comboSummary.trim().slice(0, 200)
      : payload.product.comboSummary || '';
  const cleanBulkMin =
    payload.bulkDiscountMinQty !== undefined
      ? typeof payload.bulkDiscountMinQty === 'number' && payload.bulkDiscountMinQty >= 2
        ? Math.min(1000, Math.floor(payload.bulkDiscountMinQty))
        : null
      : payload.product.bulkDiscountMinQty ?? null;
  const cleanBulkPct =
    cleanBulkMin && payload.bulkDiscountPercent !== undefined
      ? typeof payload.bulkDiscountPercent === 'number' && payload.bulkDiscountPercent > 0
        ? Math.min(80, round2(payload.bulkDiscountPercent))
        : null
      : cleanBulkMin
        ? payload.product.bulkDiscountPercent ?? null
        : null;

  if (!isValidProductBarcode(cleanBarcode)) {
    throw new Error('Escanea o ingresa un código de barras válido (4 a 64 caracteres).');
  }

  const moderation = await moderateProductContent({
    title: cleanName,
    description: cleanDescription,
    category: cleanCategory,
    subcategory: cleanSubcategory,
    imageUrl: payload.product.imageUrl,
    barcode: cleanBarcode,
  });
  if (!moderation.approved) throw new ProductModerationBlockedError(moderation);

  const approvedByGemini = moderation.decision === 'approved' && moderation.evaluatedWithAi === true;
  const rate = payload.exchangeRate || payload.product.exchangeRate || 0;
  const priceUsd = payload.currency === 'USD' ? payload.price : rate > 0 ? round2(payload.price / rate) : 0;
  const priceVes = payload.currency === 'VES' ? payload.price : rate > 0 ? round2(payload.price * rate) : 0;

  const substantiveChange =
    cleanName !== payload.product.name ||
    cleanDescription !== payload.product.description ||
    cleanBarcode !== (payload.product.barcode || '') ||
    cleanCategory !== payload.product.category ||
    cleanSubcategory !== payload.product.subcategory;

  let nextApprovalStatus: ProductApprovalStatus = payload.product.approvalStatus || 'approved';
  if (substantiveChange || payload.product.approvalStatus === 'rejected' || payload.product.approvalStatus === 'pending_review') {
    nextApprovalStatus = approvedByGemini ? 'approved' : 'pending_review';
  }
  const nextAdminApproved = nextApprovalStatus === 'approved';
  const nextAvailable = cleanStock > 0 ? payload.available !== false : false;
  const offerActive = Boolean(payload.isOffer && payload.offerPriceUsd && payload.offerPriceUsd > 0);

  const pkgCost = typeof payload.packageCostUsd === 'number' ? round2(Math.max(0, payload.packageCostUsd)) : payload.product.packageCostUsd ?? 0;
  const pkgUnits = typeof payload.packageUnits === 'number' && payload.packageUnits >= 1 ? Math.floor(payload.packageUnits) : payload.product.packageUnits ?? 1;
  const unitCost = typeof payload.unitCostUsd === 'number' ? round2(Math.max(0, payload.unitCostUsd)) : pkgCost > 0 ? round2(pkgCost / pkgUnits) : payload.product.unitCostUsd ?? 0;
  const profitPct = typeof payload.profitMarginPercent === 'number' ? round2(Math.max(0, payload.profitMarginPercent)) : payload.product.profitMarginPercent ?? 0;
  const commPct = typeof payload.storeCommissionPercent === 'number' ? payload.storeCommissionPercent : payload.product.storeCommissionPercent ?? 20;

  const updates: Record<string, unknown> = {
    nombre: cleanName,
    descripcion: cleanDescription,
    codigo_barras: cleanBarcode,
    categoria: cleanCategory,
    subcategoria: cleanSubcategory,
    precio: payload.price,
    moneda: payload.currency,
    precio_usd: priceUsd,
    precio_ves: priceVes,
    costo_paquete: pkgCost,
    unidades_paquete: pkgUnits,
    costo_unitario: unitCost,
    porcentaje_ganancia: profitPct,
    comision_tienda_pct: commPct,
    en_oferta: offerActive,
    precio_oferta_usd: offerActive && payload.offerPriceUsd ? round2(payload.offerPriceUsd) : 0,
    disponible: nextAvailable,
    estado_aprobacion: nextApprovalStatus,
    aprobado_admin: nextAdminApproved,
    moderado_por_ia: approvedByGemini ? 'gemini' : 'human_admin',
    moderacion_resumen: (moderation.reason || '').slice(0, 260),
    ...(nextApprovalStatus === 'pending_review' ? { motivo_rechazo_admin: '' } : {}),
    ...(nextApprovalStatus === 'approved' && approvedByGemini
      ? {
          bloqueado_admin: false,
          motivo_rechazo_admin: '',
          revisado_por_uid: 'gemini-ia',
          revisado_por_nombre: 'IA Gemini AlExpressVE',
        }
      : {}),
    tasa_usd_ves: rate,
    stock: cleanStock,
    alerta_stock_minimo: cleanMinStock,
    combo_resumen: cleanCombo,
    descuento_cantidad_min: cleanBulkMin,
    descuento_cantidad_pct: cleanBulkPct,
    updated_at: serverTimestamp(),
  };

  try {
    await updateDoc(doc(db, COLLECTIONS.PRODUCTS, payload.product.id), updates);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.PRODUCTS}/${payload.product.id}`);
    }
    throw err;
  }

  if (nextApprovalStatus === 'pending_review') {
    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Edición de producto para revisión humana: ${cleanName}`,
      body: `${payload.product.storeName} actualizó "${cleanName}". Gemini no estuvo disponible; requiere aprobación admin.`,
      referenceId: payload.product.id,
    });
  }

  if (cleanStock <= cleanMinStock) {
    void sendNotification({
      targetUid: user.uid,
      targetRole: 'vendedor',
      eventKey: 'alerta_stock',
      title: `Stock bajo: ${cleanName}`,
      body: `Quedan ${cleanStock} unidad(es) de "${cleanName}" (mínimo configurado: ${cleanMinStock}). Repón tu inventario pronto.`,
      linkModule: 'comercios',
      referenceId: payload.product.id,
    });
  }

  if (offerActive && !payload.product.isOffer) {
    void notifyStoreFavoritesOnOffer({
      merchantId: payload.product.merchantId,
      storeName: payload.product.storeName,
      productId: payload.product.id,
      productName: cleanName,
      offerPriceUsd: payload.offerPriceUsd || priceUsd,
    });
  }

  return {
    moderation,
    product: {
      ...payload.product,
      name: cleanName,
      description: cleanDescription,
      barcode: cleanBarcode,
      category: cleanCategory,
      subcategory: cleanSubcategory,
      price: payload.price,
      currency: payload.currency,
      priceUsd,
      priceVes,
      packageCostUsd: pkgCost > 0 ? pkgCost : null,
      packageUnits: pkgUnits,
      unitCostUsd: unitCost > 0 ? unitCost : null,
      profitMarginPercent: profitPct,
      storeCommissionPercent: commPct,
      isOffer: offerActive,
      offerPriceUsd: offerActive && payload.offerPriceUsd ? round2(payload.offerPriceUsd) : null,
      available: nextAvailable,
      approvalStatus: nextApprovalStatus,
      adminApproved: nextAdminApproved,
      moderatedByAi: approvedByGemini ? 'gemini' : 'human_admin',
      moderationSummary: moderation.reason,
      stock: cleanStock,
      minStockAlert: cleanMinStock,
      comboSummary: cleanCombo || undefined,
      bulkDiscountMinQty: cleanBulkMin,
      bulkDiscountPercent: cleanBulkPct,
    },
  };
}

export async function deleteProduct(id: string): Promise<void> {
  await deleteDoc(doc(db, COLLECTIONS.PRODUCTS, id));
}

export async function listActivePublicStores(): Promise<PublicStoreDirectoryItem[]> {
  try {
    const q = query(
      collection(db, COLLECTIONS.PUBLIC_STORES),
      where('cuenta_suspendida', '==', false),
      where('pais', '==', 'VE')
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        const lat = typeof data.ubicacion_lat === 'number' ? data.ubicacion_lat : null;
        const lng = typeof data.ubicacion_lng === 'number' ? data.ubicacion_lng : null;
        return {
          merchantId: String(data.vendedor_uid || ''),
          slug: String(data.slug || d.id),
          storeName: String(data.nombre_tienda || 'Tienda'),
          docType: data.tipo_documento === 'CEDULA' ? ('CEDULA' as const) : ('RIF' as const),
          description: String(data.descripcion || ''),
          address: String(data.direccion || ''),
          location:
            lat !== null && lng !== null
              ? { lat, lng, country: 'VE' as const, source: (data.ubicacion_fuente === 'gps' ? 'gps' : 'map_click') as 'gps' | 'map_click' }
              : null,
          deliveryEnabled: Boolean(data.delivery_habilitado),
          deliveryConfig: parseDeliveryConfig(data),
          scheduleSummary: String(data.horarios_resumen || 'Lun - Sáb: 8:00 AM - 6:00 PM'),
          schedule: parseStoreSchedule(data),
          logoUrl: String(data.foto_perfil || ''),
          whatsappPublic: String(data.whatsapp_publico || ''),
          verified: Boolean(data.verificado),
          strikes: Math.max(0, Math.floor(Number(data.strikes || 0))),
          website: String(data.pagina_web || ''),
          ratingAverage: Number(data.calificacion_promedio || 0),
          ratingCount: Number(data.calificacion_total || 0),
        };
      })
      .sort((a, b) => {
        if (a.verified !== b.verified) return a.verified ? -1 : 1;
        return a.storeName.localeCompare(b.storeName, 'es');
      });
  } catch {
    return [];
  }
}

export async function loadPublicStoreBySlug(slug: string): Promise<{
  preview: PublicStorePreview;
  merchantId: string;
  phone: string;
} | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug || !/^[a-z0-9-]+$/.test(cleanSlug)) return null;
  const snap = await getDoc(doc(db, COLLECTIONS.PUBLIC_STORES, cleanSlug));
  if (!snap.exists()) return null;

  const data = snap.data() as Record<string, unknown>;
  const vendedorUid = String(data.vendedor_uid || '');
  const lat = typeof data.ubicacion_lat === 'number' ? data.ubicacion_lat : null;
  const lng = typeof data.ubicacion_lng === 'number' ? data.ubicacion_lng : null;
  const { products } = await getProducts(vendedorUid);

  return {
    merchantId: vendedorUid,
    phone: String(data.whatsapp_publico || ''),
    preview: {
      merchantId: vendedorUid,
      storeName: String(data.nombre_tienda || 'Tienda'),
      slug: cleanSlug,
      docType: data.tipo_documento === 'CEDULA' ? 'CEDULA' : 'RIF',
      seniatStatus: (data.seniat_status as PublicStorePreview['seniatStatus']) || 'valid_format_seniat_unreachable',
      description: String(data.descripcion || ''),
      website: String(data.pagina_web || ''),
      address: String(data.direccion || ''),
      location:
        lat !== null && lng !== null
          ? { lat, lng, country: 'VE', source: data.ubicacion_fuente === 'gps' ? 'gps' : 'map_click' }
          : null,
      deliveryEnabled: Boolean(data.delivery_habilitado),
      deliveryConfig: parseDeliveryConfig(data),
      scheduleSummary: String(data.horarios_resumen || 'Lun - Sáb: 8:00 AM - 6:00 PM'),
      schedule: parseStoreSchedule(data),
      logoUrl: String(data.foto_perfil || ''),
      whatsappPublic: String(data.whatsapp_publico || ''),
      verified: Boolean(data.verificado),
      suspended: Boolean(data.cuenta_suspendida),
      strikes: Math.max(0, Math.floor(Number(data.strikes || 0))),
      suspensionReason: typeof data.suspension_motivo === 'string' ? data.suspension_motivo : undefined,
      suspendedUntil: typeof data.suspension_hasta === 'string' ? data.suspension_hasta : undefined,
      ratingAverage: Number(data.calificacion_promedio || 0),
      ratingCount: Number(data.calificacion_total || 0),
      products: products.filter((p) => isProductPubliclyVisible(p)),
    },
  };
}

export async function getPublicStorePreview(
  merchant: MerchantAccount,
  products: Product[]
): Promise<PublicStorePreview> {
  return {
    merchantId: merchant.id,
    storeName: merchant.storeName,
    slug: merchant.slug,
    docType: merchant.docType,
    seniatStatus: merchant.seniatStatus,
    description: merchant.description,
    website: merchant.website,
    address: merchant.address,
    location: merchant.location,
    deliveryEnabled: merchant.deliveryEnabled,
    deliveryConfig: merchant.deliveryConfig,
    scheduleSummary: merchant.scheduleSummary,
    schedule: merchant.schedule,
    logoUrl: merchant.logoUrl,
    whatsappPublic: merchant.phone,
    verified: merchant.verified,
    suspended: merchant.suspended,
    strikes: merchant.strikes ?? 0,
    suspensionReason: merchant.suspensionReason,
    suspendedUntil: merchant.suspendedUntil,
    ratingAverage: merchant.ratingAverage,
    ratingCount: merchant.ratingCount,
    products,
  };
}

export function subscribeStoreReviews(
  merchantId: string,
  cb: (reviews: VerifiedReview[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.REVIEWS), where('vendedor_uid', '==', merchantId));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const x = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            subOrderId: String(x.subpedido_id || ''),
            buyerUid: String(x.comprador_uid || ''),
            buyerAlias: String(x.comprador_alias || 'Comprador verificado'),
            merchantId: String(x.vendedor_uid || merchantId),
            storeSlug: String(x.slug_tienda || ''),
            productId: typeof x.producto_id === 'string' ? x.producto_id : undefined,
            rating: Number(x.calificacion || 5),
            comment: String(x.comentario || ''),
            imageUrls: Array.isArray(x.imagenes_urls) ? (x.imagenes_urls as string[]) : [],
            createdAt: toIsoDate(x.created_at),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      cb(list);
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.REVIEWS, onError)
  );
}

export async function submitVerifiedReview(payload: {
  subOrder: SubOrder;
  buyerName: string;
  rating: number;
  comment: string;
  imageFiles?: File[];
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para reseñar.');
  if (payload.subOrder.status !== 'Entregado' && payload.subOrder.status !== 'Recepción confirmada') {
    throw new Error('Solo puedes valorar pedidos marcados como entregados.');
  }
  const cleanRating = Math.min(5, Math.max(1, Math.round(payload.rating)));
  const cleanComment = payload.comment.trim().slice(0, 600);
  if (cleanComment.length < 4) throw new Error('Escribe un comentario breve sobre tu experiencia.');

  const imageUrls: string[] = [];
  for (const file of (payload.imageFiles || []).slice(0, 3)) {
    const uploaded = await uploadAsset(file, user.uid, 'resena');
    imageUrls.push(uploaded);
  }

  const aliasParts = payload.buyerName.trim().split(/\s+/);
  const alias = aliasParts.length > 1 ? `${aliasParts[0]} ${aliasParts[1][0]}.` : aliasParts[0] || 'Cliente';

  try {
    await addDoc(collection(db, COLLECTIONS.REVIEWS), {
      subpedido_id: payload.subOrder.id,
      comprador_uid: user.uid,
      comprador_alias: alias,
      vendedor_uid: payload.subOrder.merchantId,
      slug_tienda: payload.subOrder.storeSlug,
      producto_id: payload.subOrder.items[0]?.productId || '',
      calificacion: cleanRating,
      comentario: cleanComment,
      imagenes_urls: imageUrls,
      created_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.REVIEWS);
    }
    throw err;
  }

  try {
    await updateDoc(doc(db, COLLECTIONS.SUBORDERS, payload.subOrder.id), {
      resenado: true,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.SUBORDERS}/${payload.subOrder.id}`);
    }
    throw err;
  }

  // Update public store average rating safely
  const revSnap = await getDocs(
    query(collection(db, COLLECTIONS.REVIEWS), where('vendedor_uid', '==', payload.subOrder.merchantId))
  );
  const ratings = revSnap.docs.map((d) => Number(d.data().calificacion || 5));
  const avg = ratings.length > 0 ? round2(ratings.reduce((a, b) => a + b, 0) / ratings.length) : cleanRating;
  await updateDoc(doc(db, COLLECTIONS.PUBLIC_STORES, payload.subOrder.storeSlug), {
    calificacion_promedio: avg,
    calificacion_total: ratings.length || 1,
    updated_at: serverTimestamp(),
  }).catch(() => undefined);
}

export async function submitNoDeliveryStoreRating(payload: {
  storeSlug: string;
  merchantId: string;
  buyerName: string;
  rating: number;
  comment: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para calificar esta tienda.');
  const storeSnap = await getDoc(doc(db, COLLECTIONS.PUBLIC_STORES, payload.storeSlug));
  if (!storeSnap.exists()) {
    throw new Error('No se encontró la tienda seleccionada.');
  }
  const storeData = storeSnap.data() as Record<string, unknown>;
  if (Boolean(storeData.cuenta_suspendida)) {
    throw new Error('Esta tienda está suspendida temporalmente.');
  }
  if (String(storeData.vendedor_uid || '') !== payload.merchantId) {
    throw new Error('Los datos de la tienda no coinciden.');
  }
  if (isStoreDeliveryAvailable(Boolean(storeData.delivery_habilitado), parseDeliveryConfig(storeData))) {
    throw new Error('Las tiendas con delivery activo reciben reseñas tras confirmar un pedido.');
  }

  const cleanRating = Math.min(5, Math.max(1, Math.round(payload.rating)));
  const cleanComment = payload.comment.trim().slice(0, 600);
  if (cleanComment.length < 4) {
    throw new Error('Escribe un comentario breve de al menos 4 caracteres.');
  }

  const aliasParts = payload.buyerName.trim().split(/\s+/);
  const alias = aliasParts.length > 1 ? `${aliasParts[0]} ${aliasParts[1][0]}.` : aliasParts[0] || 'Cliente';

  const reviewId = `obs_${payload.merchantId}_${user.uid}`;
  const reviewRef = doc(db, COLLECTIONS.REVIEWS, reviewId);
  const existingRev = await getDoc(reviewRef);

  try {
    if (existingRev.exists()) {
      await updateDoc(reviewRef, {
        comprador_alias: alias,
        calificacion: cleanRating,
        comentario: cleanComment,
        updated_at: serverTimestamp(),
      });
    } else {
      await setDoc(reviewRef, {
        subpedido_id: `obs_${payload.merchantId}`,
        comprador_uid: user.uid,
        comprador_alias: alias,
        vendedor_uid: payload.merchantId,
        slug_tienda: payload.storeSlug,
        producto_id: '',
        calificacion: cleanRating,
        comentario: cleanComment,
        imagenes_urls: [],
        created_at: serverTimestamp(),
      });
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.WRITE, `${COLLECTIONS.REVIEWS}/${reviewId}`);
    }
    throw err;
  }

  const revSnap = await getDocs(
    query(collection(db, COLLECTIONS.REVIEWS), where('vendedor_uid', '==', payload.merchantId))
  );
  const ratings = revSnap.docs.map((d) => Number(d.data().calificacion || 5));
  const avg = ratings.length > 0 ? round2(ratings.reduce((a, b) => a + b, 0) / ratings.length) : cleanRating;
  await updateDoc(doc(db, COLLECTIONS.PUBLIC_STORES, payload.storeSlug), {
    calificacion_promedio: avg,
    calificacion_total: ratings.length || 1,
    updated_at: serverTimestamp(),
  }).catch(() => undefined);
}

// ======================================================
// MULTI-STORE CHECKOUT, SUB-ORDERS, LIFECYCLE & PAYOUTS
// ======================================================

function mapMasterPurchase(id: string, d: Record<string, unknown>): MasterPurchase {
  return {
    id,
    buyerUid: String(d.comprador_uid || ''),
    buyerName: String(d.nombre_comprador || ''),
    buyerPhone: String(d.telefono_comprador || ''),
    deliveryAddress: String(d.direccion_entrega || ''),
    deliveryLocation:
      typeof d.ubicacion_lat === 'number' && typeof d.ubicacion_lng === 'number'
        ? { lat: d.ubicacion_lat, lng: d.ubicacion_lng, country: 'VE', source: 'gps' }
        : null,
    paymentMethod: d.metodo_pago === 'transferencia' ? 'transferencia' : 'pago_movil',
    paymentBankOrigin: String(d.banco_origen || ''),
    paymentReference: String(d.referencia_pago || ''),
    paymentDateTime: String(d.fecha_hora_pago || ''),
    paymentProofUrl: String(d.comprobante_url || ''),
    paymentStatus: (d.estado_pago as MasterPurchase['paymentStatus']) || 'submitted',
    paymentRejectionReason:
      typeof d.motivo_rechazo_pago === 'string' && d.motivo_rechazo_pago
        ? d.motivo_rechazo_pago
        : undefined,
    productsSubtotalUsd: Number(d.subtotal_productos_usd || 0),
    deliveryTotalUsd: Number(d.total_delivery_usd || 0),
    grandTotalUsd: Number(d.total_general_usd || 0),
    grandTotalVes: Number(d.total_general_ves || 0),
    exchangeRate: Number(d.tasa_bcv || 0),
    rateSource: String(d.fuente_tasa || 'BCV'),
    subOrderIds: Array.isArray(d.subpedidos_ids) ? d.subpedidos_ids.map(String) : [],
    verifiedByAdminUid: typeof d.admin_uid === 'string' ? d.admin_uid : undefined,
    verifiedByAdminName: typeof d.admin_nombre === 'string' ? d.admin_nombre : undefined,
    verifiedAt: typeof d.verificado_at === 'string' ? d.verificado_at : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

function mapSubOrder(id: string, d: Record<string, unknown>): SubOrder {
  const items = Array.isArray(d.productos)
    ? d.productos.map((x: Record<string, unknown>) => ({
        productId: String(x.producto_id || x.productId || ''),
        name: String(x.nombre || 'Producto'),
        quantity: Number(x.cantidad || 1),
        unitPriceUsd: Number(x.precio_usd || 0),
        subtotalUsd: Number(x.subtotal_usd || 0),
        imageUrl: typeof x.imagen_url === 'string' ? x.imagen_url : undefined,
      }))
    : [];
  return {
    id,
    masterPurchaseId: String(d.compra_general_id || ''),
    buyerUid: String(d.comprador_uid || ''),
    buyerName: String(d.nombre_comprador || ''),
    buyerPhone: String(d.telefono_comprador || ''),
    merchantId: String(d.vendedor_uid || ''),
    storeSlug: String(d.slug_tienda || ''),
    storeName: String(d.nombre_tienda || ''),
    deliveryAddress: String(d.direccion_entrega || ''),
    deliveryLocation:
      typeof d.ubicacion_lat === 'number' && typeof d.ubicacion_lng === 'number'
        ? { lat: d.ubicacion_lat, lng: d.ubicacion_lng, country: 'VE', source: 'gps' }
        : null,
    deliveryZoneLabel: String(d.zona_delivery || ''),
    items,
    productsSubtotalUsd: Number(d.subtotal_productos_usd || 0),
    deliveryCostUsd: Number(d.costo_delivery_usd || 0),
    alExpressCommissionUsd: Number(d.comision_alexpress_usd || 0),
    storeNetProductsUsd: Number(d.ganancia_tienda_usd || 0),
    totalChargeUsd: Number(d.total_cobro_usd || 0),
    exchangeRate: Number(d.tasa_bcv || 0),
    rateSource: String(d.fuente_tasa || 'BCV'),
    paymentStatus: (d.estado_pago as SubOrder['paymentStatus']) || 'submitted',
    status: (d.estado as SubOrderStatus) || 'Comprobante enviado',
    payoutStatus: (d.estado_liquidacion as SubOrder['payoutStatus']) || 'Pendiente de entrega',
    payoutId: typeof d.liquidacion_id === 'string' && d.liquidacion_id ? d.liquidacion_id : undefined,
    rejectionReason: typeof d.motivo_rechazo === 'string' && d.motivo_rechazo ? d.motivo_rechazo : undefined,
    cancellationRequested: Boolean(d.solicitud_cancelacion),
    cancellationReason: typeof d.motivo_cancelacion === 'string' && d.motivo_cancelacion ? d.motivo_cancelacion : undefined,
    cancellationStatus: (d.estado_cancelacion as SubOrder['cancellationStatus']) || 'none',
    buyerConfirmedAt: typeof d.confirmado_comprador_at === 'string' && d.confirmado_comprador_at ? d.confirmado_comprador_at : undefined,
    deliveryProofUrl: typeof d.evidencia_entrega_url === 'string' && d.evidencia_entrega_url ? d.evidencia_entrega_url : undefined,
    deliveryProofType:
      d.evidencia_entrega_tipo === 'video'
        ? 'video'
        : d.evidencia_entrega_tipo === 'image'
          ? 'image'
          : undefined,
    deliveryProofAt: typeof d.evidencia_entrega_at === 'string' && d.evidencia_entrega_at ? d.evidencia_entrega_at : undefined,
    deliveryProofNotes: typeof d.evidencia_entrega_notas === 'string' && d.evidencia_entrega_notas ? d.evidencia_entrega_notas : undefined,
    archived: Boolean(d.archivado),
    reviewed: Boolean(d.resenado),
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export async function submitMultiStoreCheckout(payload: {
  buyer: BuyerAccount;
  deliveryAddress: string;
  deliveryLocation: StoreLocation;
  paymentMethod: 'pago_movil' | 'transferencia';
  paymentBankOrigin: string;
  paymentReference: string;
  paymentDateTime: string;
  proofFile: File;
  exchangeRate: ExchangeRateInfo;
  storeGroups: Array<{
    merchantId: string;
    storeSlug: string;
    storeName: string;
    items: CartItem[];
    deliveryCostUsd: number;
    deliveryZoneLabel: string;
    deliveryAvailable?: boolean;
  }>;
}): Promise<{ purchase: MasterPurchase; subOrders: SubOrder[] }> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.buyer.id) throw new Error('Sesión de comprador no activa.');
  if (payload.buyer.suspended) {
    throw new Error('Tu cuenta de comprador está suspendida temporalmente. Contacta a soporte.');
  }
  if (payload.buyer.kycStatus !== 'approved') {
    throw new Error('Tu identidad debe estar verificada y aprobada antes de comprar.');
  }
  const freshBuyerSnap = await getDoc(doc(db, COLLECTIONS.BUYERS, user.uid));
  if (!freshBuyerSnap.exists()) {
    throw new Error('No se encontró tu perfil de comprador en la base de datos.');
  }
  const freshBuyerData = freshBuyerSnap.data() as Record<string, unknown>;
  if (Boolean(freshBuyerData.cuenta_suspendida)) {
    throw new Error('Tu cuenta de comprador está suspendida temporalmente y no puede realizar compras.');
  }
  if (freshBuyerData.kyc_estado !== 'approved') {
    throw new Error('Tu verificación KYC debe estar aprobada en la base de datos antes de comprar.');
  }
  if (payload.storeGroups.length === 0) throw new Error('El carrito está vacío.');
  const blockedGroup = payload.storeGroups.find((g) => g.deliveryAvailable === false);
  if (blockedGroup) {
    throw new Error(
      `"${blockedGroup.storeName}" no tiene delivery disponible para tu pedido. Solo permite observar su catálogo y calificar.`
    );
  }
  if (!payload.paymentBankOrigin.trim() || payload.paymentReference.trim().length < 4) {
    throw new Error('Ingresa el banco emisor y el número de referencia del pago.');
  }

  for (const g of payload.storeGroups) {
    const cleanSlug = (g.storeSlug || '').trim().toLowerCase();
    if (!cleanSlug) {
      throw new Error(`No se pudo verificar el delivery de "${g.storeName}".`);
    }
    const storeSnap = await getDoc(doc(db, COLLECTIONS.PUBLIC_STORES, cleanSlug));
    if (!storeSnap.exists()) {
      throw new Error(`La tienda "${g.storeName}" ya no se encuentra publicada.`);
    }
    const sData = storeSnap.data() as Record<string, unknown>;
    if (Boolean(sData.cuenta_suspendida)) {
      throw new Error(`La tienda "${g.storeName}" está suspendida temporalmente.`);
    }
    if (!isStoreDeliveryAvailable(Boolean(sData.delivery_habilitado), parseDeliveryConfig(sData))) {
      throw new Error(
        `La tienda "${g.storeName}" no tiene delivery activo. No se pueden procesar compras; solo observar y calificar.`
      );
    }
    const openStatus = isStoreOpenNow(parseStoreSchedule(sData));
    if (!openStatus.isOpen) {
      throw new Error(
        `La tienda "${g.storeName}" se encuentra ${openStatus.label.toLowerCase()}. Vuelve cuando esté abierta para hacer tu pedido.`
      );
    }
  }

  const proofUrl = await uploadAsset(payload.proofFile, user.uid, 'comprobante');
  let rate = payload.exchangeRate.rate;
  let rateSource = payload.exchangeRate.source;
  let serverValidatedMap: Map<
    string,
    {
      productsSubtotalUsd: number;
      deliveryCostUsd: number;
      alExpressCommissionUsd: number;
      storeNetProductsUsd: number;
      totalChargeUsd: number;
    }
  > | null = null;

  if (!isStaticNoBackendHost()) {
    const serverValidation = await apiFetch<{
      exchangeRate: number;
      rateSource: string;
      groups: Array<{
        merchantId: string;
        productsSubtotalUsd: number;
        deliveryCostUsd: number;
        alExpressCommissionUsd: number;
        storeNetProductsUsd: number;
        totalChargeUsd: number;
      }>;
    }>('/api/orders/validate-checkout', {
      method: 'POST',
      body: JSON.stringify({
        groups: payload.storeGroups.map((g) => ({
          merchantId: g.merchantId,
          storeSlug: g.storeSlug,
          productsSubtotalUsd: round2(
            g.items.reduce((acc, item) => {
              const p = calculateCartItemEffectivePricing({
                unitPriceUsd: item.unitPriceUsd,
                quantity: item.quantity,
                bulkDiscountMinQty: item.bulkDiscountMinQty,
                bulkDiscountPercent: item.bulkDiscountPercent,
              });
              return acc + p.lineSubtotalUsd;
            }, 0)
          ),
          deliveryCostUsd: g.deliveryCostUsd,
          items: g.items.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
          })),
        })),
      }),
    });
    if (serverValidation.exchangeRate > 0) {
      rate = serverValidation.exchangeRate;
      rateSource = serverValidation.rateSource || rateSource;
    }
    serverValidatedMap = new Map(serverValidation.groups.map((g) => [g.merchantId, g]));
  }

  const masterRef = doc(collection(db, COLLECTIONS.MASTER_PURCHASES));
  const subOrderRefs = payload.storeGroups.map(() => doc(collection(db, COLLECTIONS.SUBORDERS)));

  let productsSubtotalSum = 0;
  let deliveryTotalSum = 0;
  const createdSubOrders: SubOrder[] = [];

  const allCheckoutItems = payload.storeGroups.flatMap((g) => g.items);
  const preparedSubOrders: Array<{
    subRef: ReturnType<typeof doc>;
    subDoc: Record<string, unknown>;
    items: CartItem[];
  }> = [];

  for (let i = 0; i < payload.storeGroups.length; i++) {
    const group = payload.storeGroups[i];
    const subRef = subOrderRefs[i];
    const productsUsd = round2(
      group.items.reduce((acc, item) => {
        const p = calculateCartItemEffectivePricing({
          unitPriceUsd: Number.isFinite(Number(item.unitPriceUsd)) ? Math.max(0, Number(item.unitPriceUsd)) : 0,
          quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
          bulkDiscountMinQty: item.bulkDiscountMinQty,
          bulkDiscountPercent: item.bulkDiscountPercent,
        });
        return acc + p.lineSubtotalUsd;
      }, 0)
    );
    const rawFin =
      serverValidatedMap?.get(group.merchantId) ||
      calculateSubOrderFinancials(productsUsd, Number.isFinite(Number(group.deliveryCostUsd)) ? group.deliveryCostUsd : 0, rate);
    const fin = {
      productsSubtotalUsd: Number.isFinite(rawFin.productsSubtotalUsd) ? rawFin.productsSubtotalUsd : productsUsd,
      deliveryCostUsd: Number.isFinite(rawFin.deliveryCostUsd) ? Math.max(0, rawFin.deliveryCostUsd) : 0,
      alExpressCommissionUsd: Number.isFinite(rawFin.alExpressCommissionUsd) ? Math.max(0, rawFin.alExpressCommissionUsd) : 0,
      storeNetProductsUsd: Number.isFinite(rawFin.storeNetProductsUsd) ? Math.max(0, rawFin.storeNetProductsUsd) : 0,
      totalChargeUsd: Number.isFinite(rawFin.totalChargeUsd) ? Math.max(0, rawFin.totalChargeUsd) : productsUsd,
    };
    productsSubtotalSum = round2(productsSubtotalSum + fin.productsSubtotalUsd);
    deliveryTotalSum = round2(deliveryTotalSum + fin.deliveryCostUsd);

    const subDoc = {
      compra_general_id: masterRef.id,
      comprador_uid: user.uid,
      nombre_comprador: payload.buyer.fullName,
      telefono_comprador: payload.buyer.phone,
      vendedor_uid: group.merchantId,
      slug_tienda: group.storeSlug,
      nombre_tienda: group.storeName,
      direccion_entrega: payload.deliveryAddress.trim().slice(0, 300),
      ubicacion_lat: payload.deliveryLocation.lat,
      ubicacion_lng: payload.deliveryLocation.lng,
      zona_delivery: group.deliveryZoneLabel,
      productos: group.items.map((it) => {
        const qty = Math.max(1, Math.floor(Number(it.quantity) || 1));
        const p = calculateCartItemEffectivePricing({
          unitPriceUsd: Number.isFinite(Number(it.unitPriceUsd)) ? Math.max(0, Number(it.unitPriceUsd)) : 0,
          quantity: qty,
          bulkDiscountMinQty: it.bulkDiscountMinQty,
          bulkDiscountPercent: it.bulkDiscountPercent,
        });
        return {
          producto_id: it.productId,
          nombre: (it.productName || 'Producto').trim().slice(0, 140) || 'Producto',
          cantidad: qty,
          precio_usd: p.effectiveUnitPriceUsd,
          subtotal_usd: p.lineSubtotalUsd,
          imagen_url: it.imageUrl || '',
        };
      }),
      subtotal_productos_usd: fin.productsSubtotalUsd,
      costo_delivery_usd: fin.deliveryCostUsd,
      comision_alexpress_usd: fin.alExpressCommissionUsd, // 20% SOLO productos
      ganancia_tienda_usd: fin.storeNetProductsUsd, // 80% SOLO productos
      total_cobro_usd: fin.totalChargeUsd,
      tasa_bcv: Number.isFinite(rate) && rate > 0 ? rate : 1,
      fuente_tasa: rateSource,
      estado_pago: 'submitted',
      estado: 'Comprobante enviado',
      estado_liquidacion: 'Pendiente de entrega',
      solicitud_cancelacion: false,
      estado_cancelacion: 'none',
      archivado: false,
      resenado: false,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    };
    preparedSubOrders.push({ subRef, subDoc, items: group.items });
    createdSubOrders.push(mapSubOrder(subRef.id, { ...subDoc, created_at: new Date(), updated_at: new Date() }));
  }

  const grandTotalUsd = round2(productsSubtotalSum + deliveryTotalSum);
  const grandTotalVes = rate > 0 ? round2(grandTotalUsd * rate) : 0;

  const masterDoc = {
    comprador_uid: user.uid,
    nombre_comprador: payload.buyer.fullName,
    telefono_comprador: payload.buyer.phone,
    direccion_entrega: payload.deliveryAddress.trim().slice(0, 300),
    ubicacion_lat: payload.deliveryLocation.lat,
    ubicacion_lng: payload.deliveryLocation.lng,
    metodo_pago: payload.paymentMethod,
    banco_origen: payload.paymentBankOrigin.trim().slice(0, 80),
    referencia_pago: payload.paymentReference.trim().slice(0, 60),
    fecha_hora_pago: payload.paymentDateTime.trim().slice(0, 60),
    comprobante_url: proofUrl,
    estado_pago: 'submitted',
    subtotal_productos_usd: productsSubtotalSum,
    total_delivery_usd: deliveryTotalSum,
    total_general_usd: grandTotalUsd,
    total_general_ves: grandTotalVes,
    tasa_bcv: rate,
    fuente_tasa: rateSource,
    subpedidos_ids: subOrderRefs.map((r) => r.id),
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  const uniqueProductIds = Array.from(new Set(allCheckoutItems.map((it) => it.productId)));
  const qtyByProductId = new Map<string, number>();
  for (const it of allCheckoutItems) {
    qtyByProductId.set(it.productId, (qtyByProductId.get(it.productId) || 0) + Math.max(1, Math.floor(it.quantity)));
  }

  const lowStockWarnings: Array<{
    merchantId: string;
    productId: string;
    productName: string;
    nextStock: number;
    minStock: number;
  }> = [];

  try {
    await withTimeout(
      runTransaction(db, async (tx) => {
        const prodSnaps = await Promise.all(
          uniqueProductIds.map((pid) => tx.get(doc(db, COLLECTIONS.PRODUCTS, pid)))
        );

        const updates: Array<{
          ref: ReturnType<typeof doc>;
          nextStock: number;
          nextSales: number;
          nextAvailable: boolean;
        }> = [];

        for (let i = 0; i < uniqueProductIds.length; i++) {
          const pid = uniqueProductIds[i];
          const snap = prodSnaps[i];
          const qtyNeeded = qtyByProductId.get(pid) || 0;
          if (!snap.exists()) {
            throw new Error('Uno de los productos de tu carrito ya no existe.');
          }
          const pData = snap.data() as Record<string, unknown>;
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          if (currentStock < qtyNeeded) {
            throw new Error(
              `Stock insuficiente para "${String(pData.nombre || 'producto')}". Disponible: ${currentStock}, solicitado: ${qtyNeeded}.`
            );
          }
          const nextStock = currentStock - qtyNeeded;
          const minStock =
            typeof pData.alerta_stock_minimo === 'number' && Number.isFinite(pData.alerta_stock_minimo)
              ? Math.max(0, Math.floor(pData.alerta_stock_minimo))
              : 5;
          if (nextStock <= minStock) {
            lowStockWarnings.push({
              merchantId: String(pData.vendedor_uid || ''),
              productId: pid,
              productName: String(pData.nombre || 'Producto'),
              nextStock,
              minStock,
            });
          }
          const currentSales = Math.max(0, Math.floor(Number(pData.ventas_totales || 0)));
          updates.push({
            ref: doc(db, COLLECTIONS.PRODUCTS, pid),
            nextStock,
            nextSales: currentSales + qtyNeeded,
            nextAvailable: nextStock > 0 ? pData.disponible !== false : false,
          });
        }

        for (const entry of preparedSubOrders) {
          tx.set(entry.subRef, entry.subDoc);
        }
        tx.set(masterRef, masterDoc);
        for (const u of updates) {
          tx.update(u.ref, {
            stock: u.nextStock,
            ventas_totales: u.nextSales,
            disponible: u.nextAvailable,
            updated_at: serverTimestamp(),
          });
        }
      }),
      'registrar compra multitienda en Firestore',
      25000
    );
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.MASTER_PURCHASES);
    }
    throw err;
  }

  await Promise.allSettled([
    sendNotification({
      targetUid: user.uid,
      targetRole: 'comprador',
      eventKey: 'pago_recibido',
      title: 'Comprobante enviado a AlExpressVE',
      body: `Recibimos tu comprobante Ref. ${payload.paymentReference} por $${grandTotalUsd.toFixed(2)}. Administración verificará el pago.`,
      linkModule: 'compradores',
      referenceId: masterRef.id,
    }),
    notifyAdminsBroadcast({
      eventKey: 'pago_recibido',
      title: `Nuevo comprobante de pago (${payload.buyer.fullName})`,
      body: `Ref. ${payload.paymentReference} por $${grandTotalUsd.toFixed(2)} (${payload.storeGroups.length} tienda${payload.storeGroups.length === 1 ? '' : 's'}) listo para verificar.`,
      referenceId: masterRef.id,
    }),
    ...lowStockWarnings
      .filter((w) => w.merchantId)
      .map((w) =>
        sendNotification({
          targetUid: w.merchantId,
          targetRole: 'vendedor',
          eventKey: 'alerta_stock',
          title: `Stock bajo: ${w.productName}`,
          body: `Quedan ${w.nextStock} unidad(es) de "${w.productName}" (alerta configurada en ${w.minStock}).`,
          linkModule: 'comercios',
          referenceId: w.productId,
        })
      ),
    writeAuditLog({
      actorName: payload.buyer.fullName,
      actorRole: 'comprador',
      action: 'COMPRA_COMPROBANTE_ENVIADO',
      targetType: 'compra_general',
      targetId: masterRef.id,
      details: `${payload.storeGroups.length} tiendas · Total $${grandTotalUsd.toFixed(2)} · Ref ${payload.paymentReference}`,
    }),
  ]);

  return {
    purchase: mapMasterPurchase(masterRef.id, { ...masterDoc, created_at: new Date(), updated_at: new Date() }),
    subOrders: createdSubOrders,
  };
}

export async function resubmitRejectedMasterPayment(payload: {
  purchase: MasterPurchase;
  linkedSubOrders: SubOrder[];
  buyerName: string;
  paymentMethod: 'pago_movil' | 'transferencia';
  paymentBankOrigin: string;
  paymentReference: string;
  paymentDateTime: string;
  proofFile: File;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.purchase.buyerUid) {
    throw new Error('Inicia sesión como el comprador titular de la compra.');
  }
  if (payload.purchase.paymentStatus !== 'rejected' && payload.purchase.paymentStatus !== 'pending_proof') {
    throw new Error('Este pago no admite reenvío en su estado actual.');
  }
  const cleanRef = payload.paymentReference.trim().slice(0, 60);
  if (cleanRef.length < 4) throw new Error('Ingresa el número de referencia bancaria.');
  const proofUrl = await uploadAsset(payload.proofFile, user.uid, 'comprobante');

  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MASTER_PURCHASES, payload.purchase.id), {
    metodo_pago: payload.paymentMethod,
    banco_origen: payload.paymentBankOrigin.trim().slice(0, 80),
    referencia_pago: cleanRef,
    fecha_hora_pago: payload.paymentDateTime.trim().slice(0, 60) || new Date().toISOString().slice(0, 16),
    comprobante_url: proofUrl,
    estado_pago: 'submitted',
    motivo_rechazo_pago: '',
    updated_at: serverTimestamp(),
  });
  for (const so of payload.linkedSubOrders) {
    if (so.paymentStatus === 'rejected' || so.paymentStatus === 'pending_proof') {
      batch.update(doc(db, COLLECTIONS.SUBORDERS, so.id), {
        estado: 'Comprobante enviado',
        estado_pago: 'submitted',
        updated_at: serverTimestamp(),
      });
    }
  }
  try {
    await withTimeout(batch.commit(), 'reenviar comprobante de pago', 20000);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MASTER_PURCHASES}/${payload.purchase.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: user.uid,
    targetRole: 'comprador',
    eventKey: 'pago_recibido',
    title: 'Nuevo comprobante enviado',
    body: `Reenviamos el comprobante Ref. ${cleanRef} para validación de administración.`,
    linkModule: 'compradores',
    referenceId: payload.purchase.id,
  });

  void notifyAdminsBroadcast({
    eventKey: 'pago_recibido',
    title: `Comprobante reenviado (${payload.buyerName})`,
    body: `Ref. ${cleanRef} para la compra #${payload.purchase.id.slice(0, 8)} lista para revisión admin.`,
    referenceId: payload.purchase.id,
  });

  await writeAuditLog({
    actorName: payload.buyerName,
    actorRole: 'comprador',
    action: 'COMPRA_COMPROBANTE_REENVIADO',
    targetType: 'compra_general',
    targetId: payload.purchase.id,
    details: `Ref ${cleanRef}`,
  });
}

export function subscribeBuyerPurchasesAndSubOrders(
  buyerUid: string,
  cb: (data: { purchases: MasterPurchase[]; subOrders: SubOrder[] }) => void,
  onError?: (err: unknown) => void
): () => void {
  let purchases: MasterPurchase[] = [];
  let subOrders: SubOrder[] = [];

  const u1 = onSnapshot(
    query(collection(db, COLLECTIONS.MASTER_PURCHASES), where('comprador_uid', '==', buyerUid)),
    (snap) => {
      purchases = snap.docs
        .map((d) => mapMasterPurchase(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      cb({ purchases, subOrders });
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.MASTER_PURCHASES, onError, buyerUid)
  );
  const u2 = onSnapshot(
    query(collection(db, COLLECTIONS.SUBORDERS), where('comprador_uid', '==', buyerUid)),
    (snap) => {
      subOrders = snap.docs
        .map((d) => mapSubOrder(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      cb({ purchases, subOrders });
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.SUBORDERS, onError, buyerUid)
  );
  return () => {
    u1();
    u2();
  };
}

export function subscribeMerchantSubOrders(
  merchantId: string,
  cb: (subOrders: SubOrder[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    query(collection(db, COLLECTIONS.SUBORDERS), where('vendedor_uid', '==', merchantId)),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapSubOrder(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.SUBORDERS, onError, merchantId)
  );
}

export function subscribeMerchantPayouts(
  merchantId: string,
  cb: (payouts: StorePayoutRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    query(collection(db, COLLECTIONS.PAYOUTS), where('vendedor_uid', '==', merchantId)),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapPayoutDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.PAYOUTS, onError, merchantId)
  );
}

function mapPayoutDoc(id: string, d: Record<string, unknown>): StorePayoutRecord {
  return {
    id,
    merchantId: String(d.vendedor_uid || ''),
    storeName: String(d.nombre_tienda || ''),
    subOrderIds: Array.isArray(d.subpedidos_ids) ? d.subpedidos_ids.map(String) : [],
    productsGrossUsd: Number(d.bruto_productos_usd || 0),
    commissionUsd: Number(d.comision_alexpress_usd || 0),
    netProductsUsd: Number(d.neto_tienda_usd || 0),
    deliveryAmountUsd: Number(d.delivery_total_usd || 0),
    totalTransferUsd: Number(d.total_transferencia_usd || 0),
    paidCurrency: d.moneda_pago === 'USD' ? 'USD' : 'VES',
    paidAmount: Number(d.monto_pagado || 0),
    exchangeRate: Number(d.tasa_bcv || 0),
    status: d.estado === 'Pagado' ? 'Pagado' : 'Transferencia en proceso',
    bankDestination: String(d.banco_destino || ''),
    pagoMovilPhone: String(d.telefono_pago || ''),
    pagoMovilDoc: String(d.cedula_pago || ''),
    referenceNumber: String(d.referencia_bancaria || ''),
    transferDate: String(d.fecha_transferencia || ''),
    receiptUrl: String(d.comprobante_url || ''),
    adminUid: String(d.admin_uid || ''),
    adminName: String(d.admin_nombre || ''),
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

function mapRefundDoc(id: string, d: Record<string, unknown>): RefundRecord {
  const pm = (d.pago_movil_comprador as Record<string, unknown>) || {};
  return {
    id,
    masterPurchaseId: String(d.compra_general_id || ''),
    subOrderId: String(d.subpedido_id || ''),
    buyerUid: String(d.comprador_uid || ''),
    buyerName: String(d.nombre_comprador || ''),
    merchantId: String(d.vendedor_uid || ''),
    storeName: String(d.nombre_tienda || ''),
    amountUsd: Number(d.monto_usd || 0),
    currency: d.moneda === 'USD' ? 'USD' : 'VES',
    amountPaid: Number(d.monto_pagado || 0),
    exchangeRate: Number(d.tasa_bcv || 0),
    reason: String(d.motivo || ''),
    buyerRefundPagoMovil: {
      bankName: String(pm.banco || ''),
      phone: String(pm.telefono || ''),
      documentId: String(pm.cedula || ''),
      holderName: String(pm.titular || ''),
    },
    status: d.estado === 'Reembolsado' ? 'Reembolsado' : d.estado === 'En proceso' ? 'En proceso' : 'Pendiente',
    referenceNumber: typeof d.referencia_bancaria === 'string' ? d.referencia_bancaria : undefined,
    receiptUrl: typeof d.comprobante_url === 'string' ? d.comprobante_url : undefined,
    refundDate: typeof d.fecha_reembolso === 'string' ? d.fecha_reembolso : undefined,
    adminUid: typeof d.admin_uid === 'string' ? d.admin_uid : undefined,
    adminName: typeof d.admin_nombre === 'string' ? d.admin_nombre : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

async function restoreSubOrderStock(subOrder: SubOrder): Promise<void> {
  for (const it of subOrder.items) {
    if (!it.productId || !Number.isFinite(it.quantity) || it.quantity <= 0) continue;
    try {
      const pRef = doc(db, COLLECTIONS.PRODUCTS, it.productId);
      const pSnap = await getDoc(pRef);
      if (!pSnap.exists()) continue;
      const pData = pSnap.data() as Record<string, unknown>;
      const current = Math.max(0, Number(pData.stock || 0));
      const nextStock = Math.min(1_000_000, Math.max(0, Math.round(current + it.quantity)));
      const shouldEnable =
        nextStock > 0 && !Boolean(pData.bloqueado_admin) && pData.estado_aprobacion !== 'rejected';
      await updateDoc(pRef, {
        stock: nextStock,
        ...(shouldEnable ? { disponible: true } : {}),
        updated_at: serverTimestamp(),
      });
    } catch {
      // Non-fatal stock restoration attempt
    }
  }
}

export async function updateSubOrderFulfillment(
  subOrder: SubOrder,
  nextStatus: SubOrderStatus,
  rejectionReason?: string,
  deliveryProof?: DeliveryProofPayload
): Promise<void> {
  if (!isValidSubOrderTransition(subOrder.status, nextStatus, 'seller')) {
    throw new Error(`No está permitido pasar de "${subOrder.status}" a "${nextStatus}" desde la tienda.`);
  }
  const updates: Record<string, unknown> = {
    estado: nextStatus,
    updated_at: serverTimestamp(),
  };
  const deliveredAt = new Date().toISOString();
  const retainedUntil = new Date(Date.now() + 5 * 365 * 24 * 3600 * 1000).toISOString();
  const cleanProofUrl = (deliveryProof?.url || '').trim();
  const cleanProofNotes = (deliveryProof?.notes || '').trim().slice(0, 400);
  const proofType: DeliveryProofMediaType = deliveryProof?.mediaType === 'video' ? 'video' : 'image';

  if (nextStatus === 'Entregado') {
    if (cleanProofUrl.length < 5) {
      throw new Error('Debes capturar una foto o adjuntar una imagen/video obligatorio para confirmar la entrega.');
    }
    // Security rule: sellers CANNOT self-release payout status.
    // Funds remain locked until Administración validates the mandatory delivery evidence.
    updates.evidencia_entrega_url = cleanProofUrl;
    updates.evidencia_entrega_tipo = proofType;
    updates.evidencia_entrega_at = deliveredAt;
    if (cleanProofNotes) {
      updates.evidencia_entrega_notas = cleanProofNotes;
    }
  } else if (nextStatus === 'Rechazado por tienda') {
    const cleanReason = (rejectionReason || '').trim().slice(0, 300);
    if (cleanReason.length < 4) throw new Error('Indica el motivo del rechazo para notificar al comprador.');
    updates.motivo_rechazo = cleanReason;
    updates.estado_liquidacion = 'Cancelado';
    updates.archivado = true;
  }

  try {
    await updateDoc(doc(db, COLLECTIONS.SUBORDERS, subOrder.id), updates);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.SUBORDERS}/${subOrder.id}`);
    }
    throw err;
  }

  if (nextStatus === 'Entregado') {
    const buyerNameSafe = (subOrder.buyerName || '').trim().slice(0, 120);
    const storeNameSafe = (subOrder.storeName || '').trim().slice(0, 120);
    const addressSafe = (subOrder.deliveryAddress || '').trim().slice(0, 300);
    try {
      await setDoc(doc(db, COLLECTIONS.DELIVERY_PROOFS, `subpedido_${subOrder.id}`), {
        tipo_origen: 'subpedido',
        referencia_id: subOrder.id,
        compra_general_id: subOrder.masterPurchaseId,
        vendedor_uid: subOrder.merchantId,
        nombre_tienda: storeNameSafe.length >= 1 ? storeNameSafe : 'Tienda AlExpressVE',
        ...(subOrder.storeSlug ? { slug_tienda: subOrder.storeSlug.slice(0, 80) } : {}),
        comprador_uid: subOrder.buyerUid,
        nombre_comprador: buyerNameSafe.length >= 2 ? buyerNameSafe : 'Comprador AlExpressVE',
        ...(subOrder.buyerPhone ? { telefono_comprador: subOrder.buyerPhone.slice(0, 30) } : {}),
        direccion_entrega: addressSafe.length >= 3 ? addressSafe : 'Entrega coordinada en Venezuela',
        evidencia_url: cleanProofUrl,
        evidencia_tipo: proofType,
        ...(cleanProofNotes ? { notas: cleanProofNotes } : {}),
        total_usd: round2(subOrder.totalChargeUsd || 0),
        revisada_admin: false,
        entregado_at: deliveredAt,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, `${COLLECTIONS.DELIVERY_PROOFS}/subpedido_${subOrder.id}`);
      }
      console.warn('No se pudo enviar evidencia de entrega a administración:', err);
    }

    await writeAuditLog({
      actorName: storeNameSafe || 'Comercio',
      actorRole: 'vendedor',
      action: 'ENTREGA_CONFIRMADA_CON_EVIDENCIA',
      targetType: 'subpedido',
      targetId: subOrder.id,
      details: `Evidencia (${proofType === 'video' ? 'video' : 'foto'}) enviada a Administración · ${cleanProofNotes || 'Sin nota adicional'}`,
    });

    void notifyAdminsBroadcast({
      eventKey: 'pedido_entregado',
      title: `Evidencia de entrega recibida: ${storeNameSafe || 'Tienda'}`,
      body: `Pedido #${subOrder.id.slice(0, 8)} entregado con ${proofType === 'video' ? 'video' : 'foto'} para revisión admin.`,
      referenceId: subOrder.id,
    });

    try {
      await addDoc(collection(db, COLLECTIONS.ACCOUNTING_RECORDS), {
        subpedido_id: subOrder.id,
        compra_general_id: subOrder.masterPurchaseId,
        comprador_uid: subOrder.buyerUid,
        vendedor_uid: subOrder.merchantId,
        nombre_tienda: subOrder.storeName,
        subtotal_productos_usd: subOrder.productsSubtotalUsd,
        costo_delivery_usd: subOrder.deliveryCostUsd,
        comision_alexpress_usd: subOrder.alExpressCommissionUsd,
        ganancia_tienda_usd: subOrder.storeNetProductsUsd,
        tasa_bcv: subOrder.exchangeRate,
        referencia_pago: subOrder.masterPurchaseId,
        confirmado_at: deliveredAt,
        retencion_hasta: retainedUntil,
        created_at: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.ACCOUNTING_RECORDS);
      }
      console.warn('No se pudo registrar asiento contable de entrega:', err);
    }
  } else if (nextStatus === 'Rechazado por tienda') {
    await restoreSubOrderStock(subOrder);
    const buyerSnap = await getDoc(doc(db, COLLECTIONS.BUYERS, subOrder.buyerUid)).catch(() => null);
    const pm = (buyerSnap?.data()?.pago_movil_reembolso as Record<string, string>) || {};
    try {
      await addDoc(collection(db, COLLECTIONS.REFUNDS), {
        compra_general_id: subOrder.masterPurchaseId,
        subpedido_id: subOrder.id,
        comprador_uid: subOrder.buyerUid,
        nombre_comprador: subOrder.buyerName,
        vendedor_uid: subOrder.merchantId,
        nombre_tienda: subOrder.storeName,
        monto_usd: subOrder.totalChargeUsd,
        moneda: 'VES',
        monto_pagado: round2(subOrder.totalChargeUsd * (subOrder.exchangeRate || 1)),
        tasa_bcv: subOrder.exchangeRate,
        motivo: `Rechazado por tienda: ${(rejectionReason || '').trim()}`,
        pago_movil_comprador: pm,
        estado: 'Pendiente',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.REFUNDS);
      }
      throw err;
    }
  }

  const eventMap: Partial<Record<SubOrderStatus, NotificationEventKey>> = {
    'Pedido recibido por la tienda': 'pedido_confirmado',
    'Preparando pedido': 'pedido_preparando',
    'En camino': 'pedido_en_camino',
    Entregado: 'pedido_entregado',
    'Rechazado por tienda': 'pedido_cancelado',
  };
  await sendNotification({
    targetUid: subOrder.buyerUid,
    targetRole: 'comprador',
    eventKey: eventMap[nextStatus] || 'pedido_confirmado',
    title: `${subOrder.storeName}: ${nextStatus}`,
    body:
      nextStatus === 'Entregado'
        ? `Tu pedido de ${subOrder.storeName} fue marcado como entregado con evidencia enviada a Administración. Ya puedes calificar la tienda y el producto en "Mis pedidos".`
        : nextStatus === 'Rechazado por tienda'
          ? `${subOrder.storeName} rechazó el subpedido (${rejectionReason}). Administración tramitará el reembolso.`
          : `Tu subpedido en ${subOrder.storeName} ahora está en estado: ${nextStatus}.`,
    linkModule: 'compradores',
    referenceId: subOrder.id,
  });
}

export async function cancelSubOrderDirectly(
  subOrder: SubOrder,
  buyer: BuyerAccount,
  reason: string
): Promise<void> {
  if (!canBuyerCancelDirectly(subOrder.status)) {
    throw new Error('Este pedido ya está en preparación. Debes enviar una solicitud de cancelación.');
  }
  const cleanReason = reason.trim().slice(0, 300) || 'Cancelado por el comprador antes de preparación.';
  try {
    await updateDoc(doc(db, COLLECTIONS.SUBORDERS, subOrder.id), {
      estado: 'Cancelado',
      estado_liquidacion: 'Cancelado',
      motivo_cancelacion: cleanReason,
      estado_cancelacion: 'approved',
      archivado: true,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.SUBORDERS}/${subOrder.id}`);
    }
    throw err;
  }

  if (subOrder.paymentStatus === 'approved' || subOrder.paymentStatus === 'submitted') {
    try {
      await addDoc(collection(db, COLLECTIONS.REFUNDS), {
        compra_general_id: subOrder.masterPurchaseId,
        subpedido_id: subOrder.id,
        comprador_uid: buyer.id,
        nombre_comprador: buyer.fullName,
        vendedor_uid: subOrder.merchantId,
        nombre_tienda: subOrder.storeName,
        monto_usd: subOrder.totalChargeUsd,
        moneda: 'VES',
        monto_pagado: round2(subOrder.totalChargeUsd * (subOrder.exchangeRate || 1)),
        tasa_bcv: subOrder.exchangeRate,
        motivo: `Cancelación directa del comprador: ${cleanReason}`,
        pago_movil_comprador: {
          banco: buyer.refundPagoMovil.bankName,
          telefono: buyer.refundPagoMovil.phone,
          cedula: buyer.refundPagoMovil.documentId,
          titular: buyer.refundPagoMovil.holderName,
        },
        estado: 'Pendiente',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.REFUNDS);
      }
      throw err;
    }
  }

  await sendNotification({
    targetUid: subOrder.merchantId,
    targetRole: 'vendedor',
    eventKey: 'pedido_cancelado',
    title: 'Subpedido cancelado por comprador',
    body: `${buyer.fullName} canceló el pedido #${subOrder.id.slice(0, 8)} antes de iniciar preparación.`,
    linkModule: 'comercios',
    referenceId: subOrder.id,
  });
}

export async function requestPostPrepCancellation(subOrder: SubOrder, reason: string): Promise<void> {
  if (subOrder.status !== 'Preparando pedido' && subOrder.status !== 'En camino') {
    throw new Error('Este pedido no requiere solicitud administrativa.');
  }
  const cleanReason = reason.trim().slice(0, 300);
  if (cleanReason.length < 5) throw new Error('Explica el motivo de la solicitud de cancelación.');
  try {
    await updateDoc(doc(db, COLLECTIONS.SUBORDERS, subOrder.id), {
      solicitud_cancelacion: true,
      motivo_cancelacion: cleanReason,
      estado_cancelacion: 'requested',
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.SUBORDERS}/${subOrder.id}`);
    }
    throw err;
  }

  void sendNotification({
    targetUid: subOrder.merchantId,
    targetRole: 'vendedor',
    eventKey: 'pedido_cancelado',
    title: 'Solicitud de cancelación en pedido activo',
    body: `${subOrder.buyerName} solicitó cancelar el pedido #${subOrder.id.slice(0, 8)}: ${cleanReason}`,
    linkModule: 'comercios',
    referenceId: subOrder.id,
  });
  void notifyAdminsBroadcast({
    eventKey: 'pedido_cancelado',
    title: `Cancelación solicitada: #${subOrder.id.slice(0, 8)}`,
    body: `${subOrder.buyerName} solicitó cancelar en ${subOrder.storeName}: ${cleanReason}`,
    referenceId: subOrder.id,
  });
}

// ======================================================
// ADMIN CONSOLE QUERIES & ACTIONS
// ======================================================

export function subscribeAllBuyersForAdmin(
  cb: (buyers: BuyerAccount[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.BUYERS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapFirestoreBuyer(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => {
      console.warn('Error cargando compradores:', err);
      onError?.(err);
    }
  );
}

export function subscribeAllKycSessionsForAdmin(
  cb: (sessions: BuyerKycSession[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.BIOMETRICS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapKycSession(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => {
      console.warn('Error cargando sesiones KYC:', err);
      onError?.(err);
    }
  );
}

export async function adminReviewBuyerKyc(
  session: BuyerKycSession,
  decision: 'approved' | 'rejected',
  reason: string,
  admin: { uid: string; name: string }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.BIOMETRICS, session.id), {
    estado: decision,
    revisado_por_uid: admin.uid,
    revisado_por_nombre: admin.name,
    nota_revision: reason.trim().slice(0, 300),
    updated_at: serverTimestamp(),
  });
  batch.update(doc(db, COLLECTIONS.BUYERS, session.buyerUid), {
    kyc_estado: decision,
    kyc_resumen:
      decision === 'approved'
        ? `Aprobado manualmente por ${admin.name}`
        : `Rechazado por ${admin.name}: ${reason.trim()}`,
    kyc_motivo_rechazo: decision === 'rejected' ? reason.trim().slice(0, 300) : '',
    kyc_updated_at: nowIso,
    updated_at: serverTimestamp(),
  });
  await batch.commit();

  await sendNotification({
    targetUid: session.buyerUid,
    targetRole: 'comprador',
    eventKey: 'verificacion_identidad',
    title: decision === 'approved' ? 'Identidad verificada' : 'Verificación KYC rechazada',
    body:
      decision === 'approved'
        ? 'Tu identidad fue aprobada. Ya puedes explorar tiendas y comprar en AlExpressVE.'
        : `Tu verificación necesita correcciones: ${reason || 'Vuelve a intentar.'}`,
    linkModule: 'compradores',
    referenceId: session.id,
  });

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: decision === 'approved' ? 'BUYER_KYC_APPROVED' : 'BUYER_KYC_REJECTED',
    targetType: 'comprador',
    targetId: session.buyerUid,
    details: reason || decision,
  });
}

export function subscribeAccountRequestsForAdmin(
  cb: (items: AccountCreationRequest[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.ACCOUNT_REQUESTS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapAccountCreationRequest(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => {
      console.warn('Error cargando solicitudes de cuentas:', err);
      if (isPermissionDenied(err)) {
        try {
          handleFirestoreError(err, OperationType.LIST, COLLECTIONS.ACCOUNT_REQUESTS);
        } catch (wrapped) {
          onError?.(wrapped);
          return;
        }
      }
      onError?.(err);
    }
  );
}

export async function adminReviewAccountRequest(
  request: AccountCreationRequest,
  decision: 'approved' | 'rejected',
  reason: string,
  admin: { uid: string; name: string }
): Promise<void> {
  const cleanReason = reason.trim().slice(0, 300);
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.ACCOUNT_REQUESTS, request.id), {
    estado: decision,
    revisado_por_uid: admin.uid,
    revisado_por_nombre: admin.name.slice(0, 120),
    motivo_rechazo: decision === 'rejected' ? cleanReason : '',
    updated_at: serverTimestamp(),
  });

  if (request.accountType === 'comercio') {
    const merchantRef = doc(db, COLLECTIONS.MERCHANTS, request.uid);
    const merchantSnap = await getDoc(merchantRef).catch(() => null);
    if (merchantSnap?.exists()) {
      const mData = merchantSnap.data() as Record<string, unknown>;
      const slug = String(mData.slug || '');
      batch.update(merchantRef, {
        estado_aprobacion: decision,
        aprobado_admin: decision === 'approved',
        aprobacion_motivo: decision === 'rejected' ? cleanReason : '',
        cuenta_suspendida: decision === 'rejected',
        estado_cuenta: decision === 'rejected' ? 'suspendida' : 'activa',
        suspension_motivo: decision === 'rejected' ? cleanReason : '',
        suspension_hasta: '',
        updated_at: serverTimestamp(),
      });
      if (slug) {
        const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, slug);
        const pubSnap = await getDoc(pubRef).catch(() => null);
        if (pubSnap?.exists()) {
          batch.update(pubRef, {
            estado_aprobacion: decision,
            cuenta_suspendida: decision === 'rejected',
            suspension_motivo: decision === 'rejected' ? cleanReason : '',
            suspension_hasta: '',
            updated_at: serverTimestamp(),
          });
        }
      }
    }
  } else {
    const buyerRef = doc(db, COLLECTIONS.BUYERS, request.uid);
    const buyerSnap = await getDoc(buyerRef).catch(() => null);
    if (buyerSnap?.exists()) {
      batch.update(buyerRef, {
        estado_aprobacion: decision,
        aprobado_admin: decision === 'approved',
        aprobacion_motivo: decision === 'rejected' ? cleanReason : '',
        cuenta_suspendida: decision === 'rejected',
        suspension_motivo: decision === 'rejected' ? cleanReason : '',
        updated_at: serverTimestamp(),
      });
    }
  }

  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.ACCOUNT_REQUESTS}/${request.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: request.uid,
    targetRole: request.accountType === 'comercio' ? 'vendedor' : 'comprador',
    eventKey: 'registro_aprobado_rechazado',
    title:
      decision === 'approved'
        ? 'Cuenta aprobada por Administración'
        : 'Solicitud de cuenta rechazada',
    body:
      decision === 'approved'
        ? `Tu cuenta ${request.storeName ? `(${request.storeName})` : ''} fue aprobada en la Consola de Administración.`
        : `Tu solicitud de cuenta fue rechazada: ${cleanReason || 'Contacta a soporte para más detalles.'}`,
    linkModule: request.accountType === 'comercio' ? 'comercios' : 'compradores',
    referenceId: request.id,
  });

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: decision === 'approved' ? 'ACCOUNT_REQUEST_APPROVED' : 'ACCOUNT_REQUEST_REJECTED',
    targetType: request.accountType,
    targetId: request.uid,
    details: cleanReason || decision,
  });
}

export function subscribeMerchantVerificationsForAdmin(
  cb: (items: MerchantVerificationRequest[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.MERCHANT_VERIFICATIONS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapMerchantVerificationRequest(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => {
      console.warn('Error cargando verificaciones RIF:', err);
      if (isPermissionDenied(err)) {
        try {
          handleFirestoreError(err, OperationType.LIST, COLLECTIONS.MERCHANT_VERIFICATIONS);
        } catch (wrapped) {
          onError?.(wrapped);
          return;
        }
      }
      onError?.(err);
    }
  );
}

export async function adminReviewMerchantVerification(
  req: MerchantVerificationRequest,
  decision: 'approved' | 'rejected',
  reason: string,
  admin: { uid: string; name: string }
): Promise<void> {
  const cleanReason = reason.trim().slice(0, 300);
  const nowIso = new Date().toISOString().slice(0, 45);
  const batch = writeBatch(db);

  batch.update(doc(db, COLLECTIONS.MERCHANT_VERIFICATIONS, req.id), {
    estado: decision,
    revisado_por_uid: admin.uid,
    revisado_por_nombre: admin.name.slice(0, 120),
    motivo_rechazo: decision === 'rejected' ? cleanReason : '',
    updated_at: serverTimestamp(),
  });

  const merchantRef = doc(db, COLLECTIONS.MERCHANTS, req.merchantUid);
  const merchantSnap = await getDoc(merchantRef).catch(() => null);
  let targetSlug = req.slug;
  if (merchantSnap?.exists()) {
    const mData = merchantSnap.data() as Record<string, unknown>;
    if (!targetSlug) targetSlug = String(mData.slug || '');
    batch.update(merchantRef, {
      verificado: decision === 'approved',
      fecha_verificacion: decision === 'approved' ? nowIso : '',
      verificacion_estado: decision,
      verificacion_resumen:
        decision === 'approved'
          ? `Verificación ${req.docType} (${req.docNumber}) aprobada por ${admin.name}.`.slice(0, 290)
          : `Verificación rechazada por ${admin.name}: ${cleanReason}`.slice(0, 290),
      verificacion_motivo_rechazo: decision === 'rejected' ? cleanReason : '',
      updated_at: serverTimestamp(),
    });
  }

  if (targetSlug) {
    const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, targetSlug);
    const pubSnap = await getDoc(pubRef).catch(() => null);
    if (pubSnap?.exists()) {
      batch.update(pubRef, {
        verificado: decision === 'approved',
        updated_at: serverTimestamp(),
      });
    }
  }

  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MERCHANT_VERIFICATIONS}/${req.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: req.merchantUid,
    targetRole: 'vendedor',
    eventKey: 'verificacion_identidad',
    title:
      decision === 'approved'
        ? `Verificación ${req.docType} aprobada`
        : `Verificación ${req.docType} rechazada`,
    body:
      decision === 'approved'
        ? `${req.storeName} quedó verificada oficialmente (${req.docType}: ${req.docNumber}).`
        : `Tu solicitud de verificación fue rechazada: ${cleanReason || 'Sube nuevamente documentos legibles.'}`,
    linkModule: 'comercios',
    referenceId: req.id,
  });

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: decision === 'approved' ? 'MERCHANT_RIF_APPROVED' : 'MERCHANT_RIF_REJECTED',
    targetType: 'comercio',
    targetId: req.merchantUid,
    details: `${req.docType} ${req.docNumber} · ${cleanReason || decision}`,
  });
}

export function subscribeAllMasterPurchasesForAdmin(
  cb: (items: MasterPurchase[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.MASTER_PURCHASES),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapMasterPurchase(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.MASTER_PURCHASES, onError)
  );
}

export function subscribeAllSubOrdersForAdmin(
  cb: (items: SubOrder[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.SUBORDERS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapSubOrder(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.SUBORDERS, onError)
  );
}

export function subscribeAllPayoutsForAdmin(
  cb: (items: StorePayoutRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.PAYOUTS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapPayoutDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.PAYOUTS, onError)
  );
}

export function subscribeAllRefundsForAdmin(
  cb: (items: RefundRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.REFUNDS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapRefundDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.REFUNDS, onError)
  );
}

export function subscribeBuyerRefunds(
  buyerUid: string,
  cb: (items: RefundRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    query(collection(db, COLLECTIONS.REFUNDS), where('comprador_uid', '==', buyerUid)),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapRefundDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.REFUNDS, onError, buyerUid)
  );
}

export function subscribeAccountingRecords(
  cb: (items: LegalAccountingRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.ACCOUNTING_RECORDS),
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const x = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            subOrderId: String(x.subpedido_id || ''),
            masterPurchaseId: String(x.compra_general_id || ''),
            buyerUid: String(x.comprador_uid || ''),
            merchantId: String(x.vendedor_uid || ''),
            storeName: String(x.nombre_tienda || ''),
            productsSubtotalUsd: Number(x.subtotal_productos_usd || 0),
            deliveryCostUsd: Number(x.costo_delivery_usd || 0),
            alExpressCommissionUsd: Number(x.comision_alexpress_usd || 0),
            storeNetProductsUsd: Number(x.ganancia_tienda_usd || 0),
            exchangeRate: Number(x.tasa_bcv || 0),
            paymentReference: String(x.referencia_pago || ''),
            confirmedAt: String(x.confirmado_at || ''),
            retainedUntil: String(x.retencion_hasta || ''),
          };
        })
      );
    },
    (err) => {
      console.warn('Error cargando registros contables:', err);
      onError?.(err);
    }
  );
}

export async function adminVerifyMasterPayment(
  purchase: MasterPurchase,
  linkedSubOrders: SubOrder[],
  approve: boolean,
  reason: string,
  admin: { uid: string; name: string }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MASTER_PURCHASES, purchase.id), {
    estado_pago: approve ? 'approved' : 'rejected',
    motivo_rechazo_pago: approve ? '' : reason.trim().slice(0, 300),
    admin_uid: admin.uid,
    admin_nombre: admin.name,
    verificado_at: nowIso,
    updated_at: serverTimestamp(),
  });

  for (const so of linkedSubOrders) {
    batch.update(doc(db, COLLECTIONS.SUBORDERS, so.id), {
      estado_pago: approve ? 'approved' : 'rejected',
      estado: approve ? 'Pago aprobado' : 'Pago pendiente',
      updated_at: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.MASTER_PURCHASES}/${purchase.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: purchase.buyerUid,
    targetRole: 'comprador',
    eventKey: 'pago_verificado_rechazado',
    title: approve ? 'Pago aprobado por AlExpressVE' : 'Comprobante rechazado',
    body: approve
      ? `Tu pago Ref. ${purchase.paymentReference} fue validado. Las tiendas ya recibieron tus subpedidos.`
      : `Tu comprobante fue rechazado: ${reason || 'Verifica la referencia e intenta de nuevo.'}`,
    linkModule: 'compradores',
    referenceId: purchase.id,
  });

  if (approve) {
    for (const so of linkedSubOrders) {
      await sendNotification({
        targetUid: so.merchantId,
        targetRole: 'vendedor',
        eventKey: 'pedido_confirmado',
        title: 'Nuevo subpedido pagado',
        body: `AlExpressVE aprobó un pago para tu tienda ($${so.totalChargeUsd.toFixed(2)}). Ingresa al panel para aceptarlo y prepararlo.`,
        linkModule: 'comercios',
        referenceId: so.id,
      });
    }
  } else {
    try {
      const buyerSnap = await getDocs(
        query(collection(db, COLLECTIONS.MASTER_PURCHASES), where('comprador_uid', '==', purchase.buyerUid))
      );
      const rejectedCount = buyerSnap.docs.filter(
        (d) => (d.data() as Record<string, unknown>).estado_pago === 'rejected'
      ).length;
      if (rejectedCount >= 2) {
        await reportAntifraudAlert({
          type: 'comprobante_rechazado',
          userUid: purchase.buyerUid,
          userEmail: '',
          userName: purchase.buyerName,
          userRole: 'comprador',
          attempts: rejectedCount,
          details: `Comprador ${purchase.buyerName} acumula ${rejectedCount} comprobantes rechazados (Ref. ${purchase.paymentReference}).`,
        });
      }
    } catch {
      // ignore antifraud aggregation errors
    }
  }

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: approve ? 'PAYMENT_APPROVED' : 'PAYMENT_REJECTED',
    targetType: 'compra_general',
    targetId: purchase.id,
    details: `${approve ? 'Aprobado' : 'Rechazado'} Ref ${purchase.paymentReference} · ${reason}`,
  });
}

export async function adminStartStorePayout(
  merchant: MerchantAccount,
  eligibleSubOrders: SubOrder[],
  admin: { uid: string; name: string },
  exchangeRate: number
): Promise<string> {
  const trulyEligible = eligibleSubOrders.filter((s) => s.payoutStatus === 'Disponible para transferencia');
  if (trulyEligible.length === 0) throw new Error('No hay subpedidos disponibles para transferir.');
  if (!merchant.payoutBank || !merchant.payoutPhone || !merchant.payoutDocument) {
    throw new Error('Este comercio no tiene completos sus datos bancarios de recepción (banco, teléfono y cédula/RIF).');
  }
  const productsGross = round2(trulyEligible.reduce((a, b) => a + b.productsSubtotalUsd, 0));
  const commissionUsd = round2(trulyEligible.reduce((a, b) => a + b.alExpressCommissionUsd, 0));
  const netProducts = round2(trulyEligible.reduce((a, b) => a + b.storeNetProductsUsd, 0));
  const deliveryUsd = round2(trulyEligible.reduce((a, b) => a + b.deliveryCostUsd, 0));
  const totalTransferUsd = round2(netProducts + deliveryUsd);

  const payoutRef = doc(collection(db, COLLECTIONS.PAYOUTS));
  const batch = writeBatch(db);
  batch.set(payoutRef, {
    vendedor_uid: merchant.id,
    nombre_tienda: merchant.storeName,
    subpedidos_ids: trulyEligible.map((s) => s.id),
    bruto_productos_usd: productsGross,
    comision_alexpress_usd: commissionUsd,
    neto_tienda_usd: netProducts,
    delivery_total_usd: deliveryUsd,
    total_transferencia_usd: totalTransferUsd,
    moneda_pago: 'VES',
    monto_pagado: round2(totalTransferUsd * (exchangeRate || 1)),
    tasa_bcv: exchangeRate || 0,
    estado: 'Transferencia en proceso',
    banco_destino: merchant.payoutBank,
    telefono_pago: merchant.payoutPhone,
    cedula_pago: merchant.payoutDocument,
    referencia_bancaria: '',
    fecha_transferencia: new Date().toISOString().slice(0, 10),
    comprobante_url: '',
    admin_uid: admin.uid,
    admin_nombre: admin.name,
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  });
  for (const so of trulyEligible) {
    batch.update(doc(db, COLLECTIONS.SUBORDERS, so.id), {
      estado_liquidacion: 'Transferencia en proceso',
      liquidacion_id: payoutRef.id,
      updated_at: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.WRITE, `${COLLECTIONS.PAYOUTS}/${payoutRef.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: merchant.id,
    targetRole: 'vendedor',
    eventKey: 'transferencia_comercio',
    title: 'Liquidación en proceso',
    body: `Administración inició la transferencia de $${totalTransferUsd.toFixed(2)} hacia ${merchant.payoutBank}.`,
    linkModule: 'comercios',
    referenceId: payoutRef.id,
  });

  return payoutRef.id;
}

export async function adminConfirmStorePayout(
  payout: StorePayoutRecord,
  payload: {
    currency: 'USD' | 'VES';
    paidAmount: number;
    exchangeRate: number;
    referenceNumber: string;
    transferDate: string;
    receiptFile: File;
  },
  admin: { uid: string; name: string }
): Promise<void> {
  if (payload.referenceNumber.trim().length < 4) throw new Error('Ingresa la referencia bancaria.');
  const receiptUrl = await uploadAsset(payload.receiptFile, admin.uid, 'comprobante');
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.PAYOUTS, payout.id), {
    estado: 'Pagado',
    moneda_pago: payload.currency,
    monto_pagado: round2(payload.paidAmount),
    tasa_bcv: payload.exchangeRate,
    referencia_bancaria: payload.referenceNumber.trim().slice(0, 80),
    fecha_transferencia: payload.transferDate.slice(0, 40),
    comprobante_url: receiptUrl,
    admin_uid: admin.uid,
    admin_nombre: admin.name,
    updated_at: serverTimestamp(),
  });
  for (const soId of payout.subOrderIds) {
    batch.update(doc(db, COLLECTIONS.SUBORDERS, soId), {
      estado_liquidacion: 'Pagado',
      updated_at: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.PAYOUTS}/${payout.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: payout.merchantId,
    targetRole: 'vendedor',
    eventKey: 'transferencia_comercio',
    title: 'Transferencia pagada',
    body: `Pago completado (${payload.currency} ${payload.paidAmount.toFixed(2)}) Ref. ${payload.referenceNumber}. Comprobante disponible en Finanzas.`,
    linkModule: 'comercios',
    referenceId: payout.id,
  });

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: 'STORE_PAYOUT_PAID',
    targetType: 'liquidacion',
    targetId: payout.id,
    details: `${payout.storeName} · ${payload.currency} ${payload.paidAmount} · Ref ${payload.referenceNumber}`,
  });
}

export async function adminProcessRefund(
  refund: RefundRecord,
  payload: {
    currency: 'USD' | 'VES';
    amountPaid: number;
    exchangeRate: number;
    referenceNumber: string;
    refundDate: string;
    receiptFile: File;
  },
  admin: { uid: string; name: string }
): Promise<void> {
  if (payload.referenceNumber.trim().length < 4) throw new Error('Ingresa la referencia del reembolso.');
  const receiptUrl = await uploadAsset(payload.receiptFile, admin.uid, 'comprobante');
  try {
    await updateDoc(doc(db, COLLECTIONS.REFUNDS, refund.id), {
      estado: 'Reembolsado',
      moneda: payload.currency,
      monto_pagado: round2(payload.amountPaid),
      tasa_bcv: payload.exchangeRate,
      referencia_bancaria: payload.referenceNumber.trim().slice(0, 80),
      fecha_reembolso: payload.refundDate.slice(0, 40),
      comprobante_url: receiptUrl,
      admin_uid: admin.uid,
      admin_nombre: admin.name,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.REFUNDS}/${refund.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: refund.buyerUid,
    targetRole: 'comprador',
    eventKey: 'reembolso_procesado',
    title: 'Reembolso procesado',
    body: `Se procesó tu reembolso de $${refund.amountUsd.toFixed(2)} (${payload.currency} ${payload.amountPaid.toFixed(2)}) Ref. ${payload.referenceNumber}.`,
    linkModule: 'compradores',
    referenceId: refund.id,
  });

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: 'BUYER_REFUND_PROCESSED',
    targetType: 'reembolso',
    targetId: refund.id,
    details: `${refund.buyerName} · Ref ${payload.referenceNumber}`,
  });
}

export async function adminResolveCancellationRequest(
  subOrder: SubOrder,
  approve: boolean,
  note: string,
  admin: { uid: string; name: string }
): Promise<void> {
  try {
    await updateDoc(doc(db, COLLECTIONS.SUBORDERS, subOrder.id), {
      estado_cancelacion: approve ? 'approved' : 'rejected',
      estado: approve ? 'Cancelado' : subOrder.status,
      estado_liquidacion: approve ? 'Cancelado' : subOrder.payoutStatus,
      motivo_cancelacion: `${subOrder.cancellationReason || ''} | Admin: ${note}`.slice(0, 350),
      archivado: approve,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.SUBORDERS}/${subOrder.id}`);
    }
    throw err;
  }

  if (approve) {
    await restoreSubOrderStock(subOrder);
    const buyerSnap = await getDoc(doc(db, COLLECTIONS.BUYERS, subOrder.buyerUid)).catch(() => null);
    const pm = (buyerSnap?.data()?.pago_movil_reembolso as Record<string, string>) || {};
    try {
      await addDoc(collection(db, COLLECTIONS.REFUNDS), {
        compra_general_id: subOrder.masterPurchaseId,
        subpedido_id: subOrder.id,
        comprador_uid: subOrder.buyerUid,
        nombre_comprador: subOrder.buyerName,
        vendedor_uid: subOrder.merchantId,
        nombre_tienda: subOrder.storeName,
        monto_usd: subOrder.totalChargeUsd,
        moneda: 'VES',
        monto_pagado: round2(subOrder.totalChargeUsd * (subOrder.exchangeRate || 1)),
        tasa_bcv: subOrder.exchangeRate,
        motivo: `Cancelación aprobada por admin: ${note || subOrder.cancellationReason || ''}`,
        pago_movil_comprador: pm,
        estado: 'Pendiente',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, COLLECTIONS.REFUNDS);
      }
      throw err;
    }
  }

  await sendNotification({
    targetUid: subOrder.buyerUid,
    targetRole: 'comprador',
    eventKey: 'pedido_cancelado',
    title: approve ? 'Cancelación aprobada' : 'Solicitud de cancelación rechazada',
    body: approve
      ? `Tu solicitud de cancelación en ${subOrder.storeName} fue aprobada. Se tramitará tu reembolso.`
      : `Tu solicitud en ${subOrder.storeName} no procedió: ${note}`,
    linkModule: 'compradores',
    referenceId: subOrder.id,
  });
}

export async function loadExchangeRateConfig(): Promise<{
  mode: 'bcv_auto' | 'manual_admin';
  manualRate: number;
  sourceLabel: string;
}> {
  const snap = await getDoc(doc(db, COLLECTIONS.CONFIG, 'tasa_cambio')).catch(() => null);
  const d = (snap?.data() as Record<string, unknown>) || {};
  return {
    mode: d.modo === 'manual_admin' ? 'manual_admin' : 'bcv_auto',
    manualRate: Number(d.tasa_manual || 0),
    sourceLabel: String(d.fuente || 'Ajuste Manual AlExpressVE'),
  };
}

export async function adminSaveExchangeRateConfig(payload: {
  mode: 'bcv_auto' | 'manual_admin';
  manualRate: number;
  sourceLabel: string;
}): Promise<void> {
  const rateVal = Number(payload.manualRate || 0);
  if (payload.mode === 'manual_admin' && (!Number.isFinite(rateVal) || rateVal <= 0)) {
    throw new Error('Ingresa una tasa manual mayor a 0 VES/USD.');
  }
  await setDoc(doc(db, COLLECTIONS.CONFIG, 'tasa_cambio'), {
    modo: payload.mode,
    tasa_manual: Number.isFinite(rateVal) && rateVal > 0 ? rateVal : 0,
    fuente: payload.sourceLabel.trim().slice(0, 80) || 'Ajuste Manual AlExpressVE',
    updated_at: serverTimestamp(),
  });
}

export async function adminSuspendBuyer(buyerId: string, reason: string, adminName: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.BUYERS, buyerId), {
    cuenta_suspendida: true,
    suspension_motivo: reason.trim().slice(0, 250) || 'Suspendido por administración.',
    updated_at: serverTimestamp(),
  });
  await writeAuditLog({
    actorName: adminName,
    actorRole: 'admin',
    action: 'BUYER_SUSPENDED',
    targetType: 'comprador',
    targetId: buyerId,
    details: reason,
  });
}

export async function adminUnsuspendBuyer(buyerId: string, adminName: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.BUYERS, buyerId), {
    cuenta_suspendida: false,
    suspension_motivo: '',
    updated_at: serverTimestamp(),
  });
  await writeAuditLog({
    actorName: adminName,
    actorRole: 'admin',
    action: 'BUYER_UNSUSPENDED',
    targetType: 'comprador',
    targetId: buyerId,
    details: 'Reactivado',
  });
}

const MAX_ADMIN_DEVICES = 3;

function mapAdminAuthorizedDevicesList(raw: unknown): AdminAuthorizedDeviceEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const m = item as Record<string, unknown>;
      const id = String(m.id || '').trim();
      if (!id) return null;
      return {
        id,
        name: String(m.nombre || 'Navegador').slice(0, 120),
        userAgent: String(m.ua || '').slice(0, 240),
        ip: String(m.ip || '').slice(0, 80),
        boundAt: String(m.vinculado_at || '').slice(0, 50),
        lastAccessIp: String(m.ultimo_acceso_ip || m.ip || '').slice(0, 80),
        lastPingAt: String(m.ultimo_ping_at || m.vinculado_at || '').slice(0, 50),
      } satisfies AdminAuthorizedDeviceEntry;
    })
    .filter((x): x is AdminAuthorizedDeviceEntry => Boolean(x))
    .slice(0, MAX_ADMIN_DEVICES);
}

function mapAdminDeviceDocRecord(id: string, x: Record<string, unknown>): PrimaryAdminDeviceRecord {
  const devices = mapAdminAuthorizedDevicesList(x.dispositivos_autorizados);
  const first = devices[0];
  return {
    id,
    adminUid: String(x.admin_uid || id),
    adminEmail: String(x.admin_email || ''),
    adminName: String(x.admin_nombre || ''),
    maxDevices: Number(x.max_dispositivos || MAX_ADMIN_DEVICES),
    devices,
    authorizedDeviceId: first?.id || String(x.dispositivo_autorizado_id || ''),
    authorizedDeviceName: first?.name || String(x.dispositivo_autorizado_nombre || ''),
    authorizedDeviceUa: first?.userAgent || String(x.dispositivo_autorizado_ua || ''),
    authorizedIp: first?.ip || String(x.ip_autorizada || ''),
    deviceBoundAt: first?.boundAt || String(x.dispositivo_vinculado_at || ''),
    lastAccessIp: String(x.ultimo_acceso_ip || first?.lastAccessIp || ''),
    lastPingAt: String(x.ultimo_ping_at || first?.lastPingAt || ''),
    createdAt: toIsoDate(x.created_at),
    updatedAt: toIsoDate(x.updated_at),
  };
}

export function subscribeAdminsForAdmin(
  cb: (admins: AdminUserRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.ADMINS),
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const x = d.data() as Record<string, unknown>;
          const authorizedDevices = mapAdminAuthorizedDevicesList(x.dispositivos_autorizados);
          const first = authorizedDevices[0];
          return {
            uid: d.id,
            email: String(x.email || ''),
            name: String(x.nombre || ''),
            role: x.rol === 'super_admin' ? 'super_admin' : 'admin',
            active: x.activo !== false,
            lastOnlineAt: String(x.ultimo_ping_at || ''),
            authorizedDevices,
            authorizedDeviceId: first?.id || String(x.dispositivo_autorizado_id || ''),
            authorizedDeviceName: first?.name || String(x.dispositivo_autorizado_nombre || ''),
            authorizedIp: first?.ip || String(x.ip_autorizada || ''),
            deviceBoundAt: first?.boundAt || String(x.dispositivo_vinculado_at || ''),
            lastAccessIp: String(x.ultimo_acceso_ip || first?.lastAccessIp || ''),
            createdAt: toIsoDate(x.created_at),
          };
        })
      );
    },
    (err) => {
      console.warn('Error cargando administradores:', err);
      onError?.(err);
    }
  );
}

export function subscribePrimaryAdminDeviceLock(
  adminUid: string,
  cb: (record: PrimaryAdminDeviceRecord | null) => void,
  onError?: (err: unknown) => void
): () => void {
  const path = `${COLLECTIONS.ADMINISTRADORES}/${adminUid}`;
  return onSnapshot(
    doc(db, COLLECTIONS.ADMINISTRADORES, adminUid),
    (snap) => {
      if (!snap.exists()) {
        cb(null);
        return;
      }
      cb(mapAdminDeviceDocRecord(snap.id, snap.data() as Record<string, unknown>));
    },
    (err) => {
      console.warn(`Error leyendo ${path}:`, err);
      onError?.(err);
    }
  );
}

export function subscribeAllAdminDeviceRecords(
  cb: (records: PrimaryAdminDeviceRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.ADMINISTRADORES),
    (snap) => {
      cb(snap.docs.map((d) => mapAdminDeviceDocRecord(d.id, d.data() as Record<string, unknown>)));
    },
    (err) => {
      console.warn('Error leyendo dispositivos de administradores:', err);
      onError?.(err);
    }
  );
}

export async function verifyOrBindAdminDevice(params: {
  uid: string;
  email: string;
  name: string;
}): Promise<AdminDeviceLockStatus> {
  const deviceId = getLocalDeviceId();
  const devCtx = detectDeviceContext();
  const cleanUa = (typeof navigator !== 'undefined' ? navigator.userAgent : '').slice(0, 240);
  const cleanDeviceName = (devCtx.deviceName || 'Navegador').trim().slice(0, 120) || 'Navegador';

  if (!isStaticNoBackendHost()) {
    try {
      return await apiFetch<AdminDeviceLockStatus>('/api/admin/device-lock/verify', {
        method: 'POST',
        body: JSON.stringify({
          deviceId,
          deviceName: cleanDeviceName,
          userAgent: cleanUa,
        }),
      });
    } catch (err) {
      const e = err as {
        status?: number;
        isBackendOffline?: boolean;
        payload?: Partial<AdminDeviceLockStatus>;
        message?: string;
      };
      if (e?.status === 403 && e?.payload?.code === 'ADMIN_DEVICE_LOCKED') {
        return {
          allowed: false,
          firstBinding: false,
          persistedInFirestore: true,
          collectionName: String(e.payload.collectionName || COLLECTIONS.ADMINISTRADORES),
          maxDevices: Number(e.payload.maxDevices || MAX_ADMIN_DEVICES),
          usedDevices: Number(e.payload.usedDevices || MAX_ADMIN_DEVICES),
          devices: Array.isArray(e.payload.devices) ? e.payload.devices : [],
          boundAdminEmail: String(e.payload.boundAdminEmail || ''),
          boundDeviceId: String(e.payload.boundDeviceId || ''),
          boundDeviceName: String(e.payload.boundDeviceName || 'Dispositivos autorizados (3/3)'),
          boundIp: String(e.payload.boundIp || ''),
          currentIp: String(e.payload.currentIp || ''),
          boundAt: String(e.payload.boundAt || ''),
          reason: e.payload.reason || e.message,
          code: 'ADMIN_DEVICE_LOCKED',
        };
      }
      if (!e?.isBackendOffline && e?.status !== 404 && e?.status !== 405) {
        throw err;
      }
    }
  }

  // Static-host fallback: enforce up-to-3 devices per admin in Firestore `administradores/{uid}`
  const lockPath = `${COLLECTIONS.ADMINISTRADORES}/${params.uid}`;
  const ref = doc(db, COLLECTIONS.ADMINISTRADORES, params.uid);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, lockPath);
  }
  const nowIso = new Date().toISOString().slice(0, 50);
  const isBootstrap = params.email.toLowerCase() === BOOTSTRAP_SUPER_ADMIN_EMAIL;
  const resolvedName = (
    params.name && params.name.trim().length >= 2
      ? params.name.trim()
      : isBootstrap
        ? 'Super Admin'
        : 'Administrador'
  ).slice(0, 100);
  const resolvedEmail = params.email.toLowerCase().slice(0, 150) || 'admin@alexpressve.com';

  const toFirestoreDeviceMap = (d: AdminAuthorizedDeviceEntry) => ({
    id: d.id.slice(0, 128),
    nombre: (d.name || 'Navegador').slice(0, 120),
    ua: (d.userAgent || '').slice(0, 240),
    ip: (d.ip || 'static-client').slice(0, 80),
    vinculado_at: (d.boundAt || nowIso).slice(0, 50),
    ultimo_acceso_ip: (d.lastAccessIp || 'static-client').slice(0, 80),
    ultimo_ping_at: (d.lastPingAt || nowIso).slice(0, 50),
  });

  if (snap.exists()) {
    const data = snap.data() as Record<string, unknown>;
    const existingDevices = mapAdminAuthorizedDevicesList(data.dispositivos_autorizados);
    const storedEmail = String(data.admin_email || resolvedEmail);
    const existingIdx = existingDevices.findIndex((d) => d.id === deviceId);

    if (existingIdx >= 0) {
      const updatedDevices = existingDevices.map((d, idx) =>
        idx === existingIdx
          ? {
              ...d,
              name: cleanDeviceName,
              userAgent: cleanUa,
              lastAccessIp: 'static-client',
              lastPingAt: nowIso,
            }
          : d
      );
      await updateDoc(ref, {
        admin_email: resolvedEmail,
        admin_nombre: resolvedName,
        dispositivos_autorizados: updatedDevices.map(toFirestoreDeviceMap),
        ultimo_acceso_ip: 'static-client',
        ultimo_ping_at: nowIso,
        updated_at: serverTimestamp(),
      }).catch(() => undefined);

      const matched = updatedDevices[existingIdx];
      return {
        allowed: true,
        firstBinding: false,
        persistedInFirestore: true,
        collectionName: COLLECTIONS.ADMINISTRADORES,
        maxDevices: MAX_ADMIN_DEVICES,
        usedDevices: updatedDevices.length,
        devices: updatedDevices,
        boundAdminEmail: storedEmail,
        boundDeviceId: matched.id,
        boundDeviceName: matched.name,
        boundIp: matched.ip || 'static-client',
        currentIp: 'static-client',
        boundAt: matched.boundAt,
      };
    }

    if (existingDevices.length >= MAX_ADMIN_DEVICES) {
      const first = existingDevices[0];
      return {
        allowed: false,
        firstBinding: false,
        persistedInFirestore: true,
        collectionName: COLLECTIONS.ADMINISTRADORES,
        maxDevices: MAX_ADMIN_DEVICES,
        usedDevices: existingDevices.length,
        devices: existingDevices,
        boundAdminEmail: storedEmail,
        boundDeviceId: first?.id || '',
        boundDeviceName: first?.name || 'Dispositivos autorizados (3/3)',
        boundIp: first?.ip || 'static-client',
        currentIp: 'static-client',
        boundAt: first?.boundAt || '',
        reason: `Límite máximo alcanzado (${existingDevices.length}/${MAX_ADMIN_DEVICES}): los administradores solo pueden tener hasta 3 dispositivos autorizados para usar la consola.`,
        code: 'ADMIN_DEVICE_LOCKED',
      };
    }

    const newEntry: AdminAuthorizedDeviceEntry = {
      id: deviceId,
      name: cleanDeviceName,
      userAgent: cleanUa,
      ip: 'static-client',
      boundAt: nowIso,
      lastAccessIp: 'static-client',
      lastPingAt: nowIso,
    };
    const nextDevices = [...existingDevices, newEntry].slice(0, MAX_ADMIN_DEVICES);
    try {
      await updateDoc(ref, {
        admin_email: resolvedEmail,
        admin_nombre: resolvedName,
        dispositivos_autorizados: nextDevices.map(toFirestoreDeviceMap),
        ultimo_acceso_ip: 'static-client',
        ultimo_ping_at: nowIso,
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, lockPath);
    }

    return {
      allowed: true,
      firstBinding: true,
      persistedInFirestore: true,
      collectionName: COLLECTIONS.ADMINISTRADORES,
      maxDevices: MAX_ADMIN_DEVICES,
      usedDevices: nextDevices.length,
      devices: nextDevices,
      boundAdminEmail: resolvedEmail,
      boundDeviceId: newEntry.id,
      boundDeviceName: newEntry.name,
      boundIp: newEntry.ip,
      currentIp: 'static-client',
      boundAt: nowIso,
    };
  }

  const firstEntry: AdminAuthorizedDeviceEntry = {
    id: deviceId,
    name: cleanDeviceName,
    userAgent: cleanUa,
    ip: 'static-client',
    boundAt: nowIso,
    lastAccessIp: 'static-client',
    lastPingAt: nowIso,
  };

  try {
    await setDoc(ref, {
      admin_uid: params.uid,
      admin_email: resolvedEmail,
      admin_nombre: resolvedName,
      max_dispositivos: MAX_ADMIN_DEVICES,
      dispositivos_autorizados: [toFirestoreDeviceMap(firstEntry)],
      ultimo_acceso_ip: 'static-client',
      ultimo_ping_at: nowIso,
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, lockPath);
  }
  return {
    allowed: true,
    firstBinding: true,
    persistedInFirestore: true,
    collectionName: COLLECTIONS.ADMINISTRADORES,
    maxDevices: MAX_ADMIN_DEVICES,
    usedDevices: 1,
    devices: [firstEntry],
    boundAdminEmail: resolvedEmail,
    boundDeviceId: deviceId,
    boundDeviceName: cleanDeviceName,
    boundIp: 'static-client',
    currentIp: 'static-client',
    boundAt: nowIso,
  };
}

export async function revokeAdminAuthorizedDevice(params: {
  targetAdminUid: string;
  targetDeviceId: string;
}): Promise<{ usedDevices: number; devices: AdminAuthorizedDeviceEntry[] }> {
  const callerDeviceId = getLocalDeviceId();
  if (!isStaticNoBackendHost()) {
    try {
      const res = await apiFetch<{
        ok: boolean;
        usedDevices: number;
        devices: AdminAuthorizedDeviceEntry[];
      }>('/api/admin/device-lock/revoke', {
        method: 'POST',
        body: JSON.stringify({
          targetAdminUid: params.targetAdminUid,
          targetDeviceId: params.targetDeviceId,
          callerDeviceId,
        }),
      });
      return { usedDevices: res.usedDevices, devices: res.devices || [] };
    } catch (err) {
      const e = err as { status?: number; isBackendOffline?: boolean };
      if (!e?.isBackendOffline && e?.status !== 404 && e?.status !== 405) {
        throw err;
      }
    }
  }

  const lockPath = `${COLLECTIONS.ADMINISTRADORES}/${params.targetAdminUid}`;
  const ref = doc(db, COLLECTIONS.ADMINISTRADORES, params.targetAdminUid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    throw new Error('No se encontraron dispositivos registrados para este administrador.');
  }
  const data = snap.data() as Record<string, unknown>;
  const currentList = mapAdminAuthorizedDevicesList(data.dispositivos_autorizados);
  const nextList = currentList.filter((d) => d.id !== params.targetDeviceId);
  if (nextList.length === 0) {
    throw new Error('Debe permanecer al menos 1 dispositivo autorizado activo para este administrador.');
  }

  const nowIso = new Date().toISOString().slice(0, 50);
  try {
    await updateDoc(ref, {
      dispositivos_autorizados: nextList.map((d) => ({
        id: d.id.slice(0, 128),
        nombre: (d.name || 'Navegador').slice(0, 120),
        ua: (d.userAgent || '').slice(0, 240),
        ip: (d.ip || 'static-client').slice(0, 80),
        vinculado_at: (d.boundAt || nowIso).slice(0, 50),
        ultimo_acceso_ip: (d.lastAccessIp || 'static-client').slice(0, 80),
        ultimo_ping_at: (d.lastPingAt || nowIso).slice(0, 50),
      })),
      ultimo_ping_at: nowIso,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, lockPath);
  }
  return { usedDevices: nextList.length, devices: nextList };
}

export async function pingAdminOnline(uid: string, email: string, name: string): Promise<void> {
  try {
    const ref = doc(db, COLLECTIONS.ADMINS, uid);
    const snap = await getDoc(ref);
    const nowIso = new Date().toISOString();
    if (snap.exists()) {
      await updateDoc(ref, {
        ultimo_ping_at: nowIso,
        updated_at: serverTimestamp(),
      });
    } else if (email.toLowerCase() === BOOTSTRAP_SUPER_ADMIN_EMAIL) {
      await setDoc(ref, {
        uid,
        email,
        nombre: name || 'Super Admin',
        rol: 'super_admin',
        activo: true,
        ultimo_ping_at: nowIso,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    }
    const adminsSnap = await getDocs(collection(db, COLLECTIONS.ADMINS)).catch(() => null);
    const cutoff = Date.now() - 15 * 60 * 1000;
    const onlineCount = adminsSnap
      ? adminsSnap.docs.filter((d) => {
          const x = d.data();
          const t = Date.parse(String(x.ultimo_ping_at || ''));
          return x.activo === true && Number.isFinite(t) && t >= cutoff;
        }).length
      : 1;
    await setDoc(doc(db, COLLECTIONS.CONFIG, 'soporte_estado'), {
      admins_en_linea: Math.max(1, onlineCount),
      ultimo_ping_iso: nowIso,
      updated_at: serverTimestamp(),
    }).catch(() => undefined);
  } catch {
    // non-fatal
  }
}

export async function adminSaveAdminRole(payload: {
  uid: string;
  email: string;
  name: string;
  role: 'admin' | 'super_admin';
  active: boolean;
}): Promise<void> {
  const targetUid = payload.uid.trim();
  const ref = doc(db, COLLECTIONS.ADMINS, targetUid);
  const existing = await getDoc(ref).catch(() => null);
  if (existing?.exists()) {
    await updateDoc(ref, {
      email: payload.email.trim().toLowerCase(),
      nombre: payload.name.trim(),
      rol: payload.role,
      activo: payload.active,
      updated_at: serverTimestamp(),
    });
    return;
  }
  await setDoc(ref, {
    uid: targetUid,
    email: payload.email.trim().toLowerCase(),
    nombre: payload.name.trim(),
    rol: payload.role,
    activo: payload.active,
    ultimo_ping_at: '',
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  });
}

export async function adminRemoveAdminRole(uid: string): Promise<void> {
  await deleteDoc(doc(db, COLLECTIONS.ADMINS, uid));
}

export function subscribeAuditLogs(
  cb: (logs: AuditLogEntry[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.AUDIT_LOGS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => {
            const x = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              actorUid: String(x.actor_uid || ''),
              actorName: String(x.actor_nombre || ''),
              actorRole: (x.actor_rol as AuditLogEntry['actorRole']) || 'system',
              action: String(x.accion || ''),
              targetType: String(x.objetivo_tipo || ''),
              targetId: String(x.objetivo_id || ''),
              details: String(x.detalles || ''),
              createdAt: toIsoDate(x.created_at),
            };
          })
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => {
      console.warn('Error cargando auditoría:', err);
      onError?.(err);
    }
  );
}

export function subscribeAllMerchantsForAdmin(
  cb: (merchants: MerchantAccount[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.MERCHANTS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapFirestoreMerchant(d.id, d.data() as Record<string, unknown>, []))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => {
      console.warn('Error cargando comercios:', err);
      onError?.(err);
    }
  );
}

export async function adminGrantVerification(
  target: { id: string; slug: string; storeName: string },
  adminName: string
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, target.id), {
    verificado: true,
    fecha_verificacion: new Date().toISOString().slice(0, 45),
    verificacion_estado: 'approved',
    verificacion_resumen: `Verificado por administrador (${adminName}).`.slice(0, 290),
    verificacion_motivo_rechazo: '',
    updated_at: serverTimestamp(),
  });
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, { verificado: true, updated_at: serverTimestamp() });
  }
  await batch.commit();
  await sendNotification({
    targetUid: target.id,
    targetRole: 'vendedor',
    eventKey: 'verificacion_identidad',
    title: 'Tienda verificada oficialmente',
    body: `${target.storeName} ahora muestra el check normal de tienda verificada.`,
    linkModule: 'comercios',
  });
}

export async function adminRevokeVerification(
  target: { id: string; slug: string; storeName: string },
  adminName: string
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, target.id), {
    verificado: false,
    verificacion_estado: 'rejected',
    verificacion_resumen: `Verificación retirada por ${adminName}.`.slice(0, 290),
    updated_at: serverTimestamp(),
  });
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, { verificado: false, updated_at: serverTimestamp() });
  }
  await batch.commit();
}

export async function adminAddMerchantStrike(
  target: {
    id: string;
    slug: string;
    storeName: string;
    strikes?: number;
    strikeHistory?: MerchantStrikeEntry[];
  },
  reason: string,
  admin: { uid: string; name: string },
  expireDays = 60
): Promise<{ nextStrikes: number; autoSuspended: boolean }> {
  const cleanReason = reason.trim().slice(0, 260) || 'Incumplimiento de normas de AlExpressVE.';
  if (cleanReason.length < 4) {
    throw new Error('Indica el motivo del strike (mínimo 4 caracteres).');
  }
  const existingHistory = Array.isArray(target.strikeHistory) ? target.strikeHistory : [];
  const activeExisting = countActiveMerchantStrikes(existingHistory, target.strikes ?? 0);
  const nextStrikes = Math.min(10, activeExisting + 1);
  const autoSuspended = nextStrikes >= 3;
  const nowIso = new Date().toISOString();
  const safeDays = Number.isFinite(expireDays) ? Math.floor(expireDays) : 60;
  const expiresAtIso =
    safeDays > 0 ? new Date(Date.now() + safeDays * 86_400_000).toISOString() : '';

  const nextHistory = [
    ...existingHistory.slice(-19).map((h) => ({
      strike_numero: h.strikeNumber,
      motivo: h.reason,
      admin_uid: h.adminUid,
      admin_nombre: h.adminName,
      fecha: h.createdAt,
      ...(h.expiresAt ? { vence_at: h.expiresAt } : {}),
      ...(h.expired ? { expirado: true } : {}),
      ...(h.clearedByName ? { limpiado_por: h.clearedByName } : {}),
      ...(h.clearedAt ? { limpiado_at: h.clearedAt } : {}),
    })),
    {
      strike_numero: nextStrikes,
      motivo: cleanReason,
      admin_uid: admin.uid,
      admin_nombre: admin.name.slice(0, 100),
      fecha: nowIso,
      ...(expiresAtIso ? { vence_at: expiresAtIso } : {}),
      expirado: false,
    },
  ];

  const suspensionReason = autoSuspended
    ? `Cuenta suspendida por acumular ${nextStrikes} strikes. Motivo último strike: ${cleanReason}`.slice(0, 280)
    : undefined;

  const merchantUpdate: Record<string, unknown> = {
    strikes: nextStrikes,
    strike_motivo: cleanReason,
    strike_historial: nextHistory,
    updated_at: serverTimestamp(),
  };
  const publicUpdate: Record<string, unknown> = {
    strikes: nextStrikes,
    updated_at: serverTimestamp(),
  };

  if (autoSuspended && suspensionReason) {
    merchantUpdate.cuenta_suspendida = true;
    merchantUpdate.estado_cuenta = 'suspendida';
    merchantUpdate.suspension_motivo = suspensionReason;
    publicUpdate.cuenta_suspendida = true;
    publicUpdate.suspension_motivo = suspensionReason;
  }

  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, target.id), merchantUpdate);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, publicUpdate);
  }
  await batch.commit();

  await sendNotification({
    targetUid: target.id,
    targetRole: 'vendedor',
    eventKey: 'registro_aprobado_rechazado',
    title: autoSuspended
      ? `Cuenta suspendida (${nextStrikes}/3 strikes): ${target.storeName}`
      : `Strike recibido (${nextStrikes}/3): ${target.storeName}`,
    body: autoSuspended
      ? `Has acumulado ${nextStrikes} strikes (${cleanReason}) y tu cuenta de vendedor fue suspendida. Comunícate mediante un ticket con soporte humano.`
      : `Administración aplicó el strike #${nextStrikes} de 3: ${cleanReason}.${expiresAtIso ? ` Vence el ${new Date(expiresAtIso).toLocaleDateString('es-VE')}.` : ''} Al llegar a 3 strikes activos tu cuenta será suspendida.`,
    linkModule: 'comercios',
    referenceId: target.id,
  });

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: autoSuspended ? 'MERCHANT_STRIKE_3_SUSPENDED' : 'MERCHANT_STRIKE_ADDED',
    targetType: 'comercio',
    targetId: target.id,
    details: `Strike ${nextStrikes}/3 aplicado a ${target.storeName}: ${cleanReason}`,
  });

  return { nextStrikes, autoSuspended };
}

export async function adminCleanupExpiredMerchantStrikes(
  target: {
    id: string;
    slug: string;
    storeName: string;
    suspended?: boolean;
    strikeHistory?: MerchantStrikeEntry[];
  },
  adminName: string,
  clearIndex?: number
): Promise<{ activeStrikes: number; unsuspended: boolean }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const existing = Array.isArray(target.strikeHistory) ? target.strikeHistory : [];
  const nextMapped: MerchantStrikeEntry[] = existing.map((entry, idx) => {
    const expiredByDate = Boolean(entry.expiresAt && Date.parse(entry.expiresAt) <= nowMs);
    const shouldExpire = clearIndex === idx || expiredByDate;
    if (!shouldExpire || entry.expired) return entry;
    return {
      ...entry,
      expired: true,
      clearedByName: adminName,
      clearedAt: nowIso,
    };
  });

  const activeStrikes = countActiveMerchantStrikes(nextMapped, 0, nowMs);
  const nextHistoryPayload = nextMapped.map((h) => ({
    strike_numero: h.strikeNumber,
    motivo: h.reason,
    admin_uid: h.adminUid,
    admin_nombre: h.adminName,
    fecha: h.createdAt,
    ...(h.expiresAt ? { vence_at: h.expiresAt } : {}),
    expirado: Boolean(h.expired),
    ...(h.clearedByName ? { limpiado_por: h.clearedByName } : {}),
    ...(h.clearedAt ? { limpiado_at: h.clearedAt } : {}),
  }));

  const unsuspended = Boolean(target.suspended && activeStrikes < 3);
  const merchantUpdate: Record<string, unknown> = {
    strikes: activeStrikes,
    strike_historial: nextHistoryPayload,
    updated_at: serverTimestamp(),
  };
  const publicUpdate: Record<string, unknown> = {
    strikes: activeStrikes,
    updated_at: serverTimestamp(),
  };
  if (unsuspended) {
    merchantUpdate.cuenta_suspendida = false;
    merchantUpdate.estado_cuenta = 'activa';
    merchantUpdate.suspension_motivo = '';
    publicUpdate.cuenta_suspendida = false;
    publicUpdate.suspension_motivo = '';
  }

  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, target.id), merchantUpdate);
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, publicUpdate);
  }
  await batch.commit();

  await sendNotification({
    targetUid: target.id,
    targetRole: 'vendedor',
    eventKey: 'registro_aprobado_rechazado',
    title: `Strikes actualizados (${activeStrikes}/3): ${target.storeName}`,
    body: unsuspended
      ? `Se limpiaron strikes vencidos de "${target.storeName}" y tu tienda fue reactivada (${activeStrikes}/3 activos).`
      : `Administración actualizó el historial de strikes de "${target.storeName}". Activos: ${activeStrikes}/3.`,
    linkModule: 'comercios',
    referenceId: target.id,
  });

  await writeAuditLog({
    actorName: adminName,
    actorRole: 'admin',
    action: 'MERCHANT_STRIKES_CLEANED',
    targetType: 'comercio',
    targetId: target.id,
    details: `Historial de strikes limpiado para ${target.storeName}. Activos restantes: ${activeStrikes}/3.`,
  });

  return { activeStrikes, unsuspended };
}

export async function adminResetMerchantStrikes(
  target: { id: string; slug: string; storeName: string; strikeHistory?: MerchantStrikeEntry[] },
  adminName: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  const clearedHistory = Array.isArray(target.strikeHistory)
    ? target.strikeHistory.map((h) => ({
        strike_numero: h.strikeNumber,
        motivo: h.reason,
        admin_uid: h.adminUid,
        admin_nombre: h.adminName,
        fecha: h.createdAt,
        ...(h.expiresAt ? { vence_at: h.expiresAt } : {}),
        expirado: true,
        limpiado_por: h.clearedByName || adminName,
        limpiado_at: h.clearedAt || nowIso,
      }))
    : [];

  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, target.id), {
    strikes: 0,
    strike_motivo: '',
    strike_historial: clearedHistory,
    updated_at: serverTimestamp(),
  });
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      strikes: 0,
      updated_at: serverTimestamp(),
    });
  }
  await batch.commit();

  await sendNotification({
    targetUid: target.id,
    targetRole: 'vendedor',
    eventKey: 'registro_aprobado_rechazado',
    title: `Strikes reiniciados (0/3): ${target.storeName}`,
    body: `Administración reinició el historial de strikes de tu comercio "${target.storeName}".`,
    linkModule: 'comercios',
    referenceId: target.id,
  });

  await writeAuditLog({
    actorName: adminName,
    actorRole: 'admin',
    action: 'MERCHANT_STRIKES_RESET',
    targetType: 'comercio',
    targetId: target.id,
    details: `Strikes reiniciados a 0 para ${target.storeName}`,
  });
}

export async function adminSuspendMerchant(
  target: { id: string; slug: string; storeName: string },
  reason: string,
  durationHours: number,
  adminName: string
): Promise<void> {
  const cleanReason = reason.trim().slice(0, 280) || 'Suspendido por administración.';
  const untilIso = new Date(Date.now() + Math.max(1, durationHours) * 3600 * 1000).toISOString().slice(0, 45);
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, target.id), {
    cuenta_suspendida: true,
    estado_cuenta: 'suspendida',
    suspension_motivo: cleanReason,
    suspension_hasta: untilIso,
    updated_at: serverTimestamp(),
  });
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      cuenta_suspendida: true,
      suspension_motivo: cleanReason,
      suspension_hasta: untilIso,
      updated_at: serverTimestamp(),
    });
  }
  await batch.commit();
  await sendNotification({
    targetUid: target.id,
    targetRole: 'vendedor',
    eventKey: 'registro_aprobado_rechazado',
    title: `Cuenta suspendida: ${target.storeName}`,
    body: `Tu tienda fue suspendida (${cleanReason}). Puedes abrir un ticket con soporte humano desde tu panel.`,
    linkModule: 'comercios',
    referenceId: target.id,
  });
  await writeAuditLog({
    actorName: adminName,
    actorRole: 'admin',
    action: 'MERCHANT_SUSPENDED',
    targetType: 'comercio',
    targetId: target.id,
    details: cleanReason,
  });
}

export async function adminUnsuspendMerchant(
  target: { id: string; slug: string; storeName: string },
  adminName: string
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.MERCHANTS, target.id), {
    cuenta_suspendida: false,
    estado_cuenta: 'activa',
    suspension_motivo: '',
    suspension_hasta: '',
    updated_at: serverTimestamp(),
  });
  const pubRef = doc(db, COLLECTIONS.PUBLIC_STORES, target.slug);
  const pubSnap = await getDoc(pubRef).catch(() => null);
  if (pubSnap?.exists()) {
    batch.update(pubRef, {
      cuenta_suspendida: false,
      suspension_motivo: '',
      suspension_hasta: '',
      updated_at: serverTimestamp(),
    });
  }
  await batch.commit();
  await sendNotification({
    targetUid: target.id,
    targetRole: 'vendedor',
    eventKey: 'registro_aprobado_rechazado',
    title: `Cuenta reactivada: ${target.storeName}`,
    body: `Administración levantó la suspensión de "${target.storeName}". Ya puedes operar nuevamente.`,
    linkModule: 'comercios',
    referenceId: target.id,
  });
  await writeAuditLog({
    actorName: adminName,
    actorRole: 'admin',
    action: 'MERCHANT_UNSUSPENDED',
    targetType: 'comercio',
    targetId: target.id,
    details: 'Reactivado',
  });
}

// ======================================================
// HELP AI, SUPPORT LIVE CHATS & STRUCTURED TICKETS
// ======================================================

async function buildClientGroundedCatalogForLocalAi(): Promise<{
  summaryText: string;
  stats: GroundedStatsSummary;
  structured: GroundedStructuredCatalog;
}> {
  await persistenceReady.catch(() => undefined);

  const [rateInfo, paymentSnap, stores, products, categories] = await Promise.all([
    getExchangeRate().catch(() => null),
    getDoc(doc(db, COLLECTIONS.CONFIG, 'metodos_pago')).catch(() => null),
    listActivePublicStores().catch(() => []),
    listAllActiveProducts().catch(() => []),
    listCategories().catch(() => DEFAULT_CATEGORIES),
  ]);

  const payData = (paymentSnap?.exists() ? paymentSnap.data() : {}) as Record<string, unknown>;
  const pmData = (payData.pago_movil as Record<string, unknown>) || {};
  const trData = (payData.transferencia as Record<string, unknown>) || {};
  const rate = rateInfo?.rate && rateInfo.rate > 0 ? rateInfo.rate : Number(payData.tasa_bcv || 0) || null;
  const rateSource = rateInfo?.source || 'BCV';

  let buyerProfile: GroundedStructuredCatalog['buyerProfile'] = null;
  let merchantProfile: GroundedStructuredCatalog['merchantProfile'] = null;
  let userOrders: GroundedStructuredCatalog['userOrders'] = [];
  let despensaSales: GroundedStructuredCatalog['despensaSales'] = [];
  let tickets: GroundedStructuredCatalog['tickets'] = [];
  let refunds: GroundedStructuredCatalog['refunds'] = [];
  let unreadNotifications = 0;

  const currentUser = auth.currentUser;
  if (currentUser) {
    const [bSnap, mSnap, subBuySnap, subSellSnap, despSellSnap, despBuySnap, tktSnap, refSnap, notifSnap] =
      await Promise.all([
        getDoc(doc(db, COLLECTIONS.BUYERS, currentUser.uid)).catch(() => null),
        getDoc(doc(db, COLLECTIONS.MERCHANTS, currentUser.uid)).catch(() => null),
        getDocs(query(collection(db, COLLECTIONS.SUBORDERS), where('comprador_uid', '==', currentUser.uid))).catch(
          () => null
        ),
        getDocs(query(collection(db, COLLECTIONS.SUBORDERS), where('vendedor_uid', '==', currentUser.uid))).catch(
          () => null
        ),
        getDocs(query(collection(db, COLLECTIONS.DESPENSA_SALES), where('vendedor_uid', '==', currentUser.uid))).catch(
          () => null
        ),
        getDocs(query(collection(db, COLLECTIONS.DESPENSA_SALES), where('comprador_uid', '==', currentUser.uid))).catch(
          () => null
        ),
        getDocs(query(collection(db, COLLECTIONS.TICKETS), where('usuario_uid', '==', currentUser.uid))).catch(
          () => null
        ),
        getDocs(query(collection(db, COLLECTIONS.REFUNDS), where('comprador_uid', '==', currentUser.uid))).catch(
          () => null
        ),
        getDocs(query(collection(db, COLLECTIONS.NOTIFICATIONS), where('target_uid', '==', currentUser.uid))).catch(
          () => null
        ),
      ]);

    if (bSnap?.exists()) {
      const bd = bSnap.data() as Record<string, unknown>;
      buyerProfile = {
        name: String(bd.nombre_completo || currentUser.displayName || 'Comprador'),
        kycStatus: String(bd.kyc_estado || 'unverified'),
      };
    }
    if (mSnap?.exists()) {
      const md = mSnap.data() as Record<string, unknown>;
      merchantProfile = {
        storeName: String(md.nombre_tienda || 'Tienda'),
        verificationStatus: String(md.verificacion_estado || 'unverified'),
        deliveryEnabled: Boolean(md.delivery_habilitado),
      };
    }

    const orderDocs = [...(subBuySnap?.docs || []), ...(subSellSnap?.docs || [])];
    const seenOrders = new Set<string>();
    userOrders = orderDocs
      .filter((d) => {
        if (seenOrders.has(d.id)) return false;
        seenOrders.add(d.id);
        return true;
      })
      .slice(0, 20)
      .map((d) => {
        const x = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          store: String(x.nombre_tienda || 'Tienda'),
          status: String(x.estado || 'Pendiente'),
          totalUsd: Number(x.total_cobro_usd || 0),
        };
      });

    const despDocs = [...(despSellSnap?.docs || []), ...(despBuySnap?.docs || [])];
    const seenDesp = new Set<string>();
    despensaSales = despDocs
      .filter((d) => {
        if (seenDesp.has(d.id)) return false;
        seenDesp.add(d.id);
        return true;
      })
      .slice(0, 20)
      .map((d) => {
        const x = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          customer: String(x.cliente_nombre || 'Cliente'),
          paymentType: String(x.tipo_pago || 'contado'),
          status: String(x.estado || 'pendiente'),
          deliveryStatus: String(x.entrega_estado || 'pendiente_despacho'),
          totalUsd: Number(x.total_usd || 0),
        };
      });

    tickets = (tktSnap?.docs || []).slice(0, 15).map((d) => {
      const x = d.data() as Record<string, unknown>;
      return {
        subject: String(x.asunto || 'Ticket'),
        status: String(x.estado || 'abierto'),
      };
    });

    refunds = (refSnap?.docs || []).slice(0, 15).map((d) => {
      const x = d.data() as Record<string, unknown>;
      return {
        amountUsd: Number(x.monto_usd || 0),
        status: String(x.estado || 'pendiente'),
      };
    });

    unreadNotifications = (notifSnap?.docs || []).filter((d) => !Boolean(d.data()?.leida)).length;
  }

  const structured: GroundedStructuredCatalog = {
    exchangeRate: rate ? { rate, source: rateSource } : null,
    payment: {
      pagoMovilBank: String(pmData.banco || payData.pago_movil_banco || ''),
      pagoMovilPhone: String(pmData.telefono || payData.pago_movil_telefono || ''),
      pagoMovilDoc: String(pmData.cedula_rif || payData.pago_movil_documento || ''),
      transferenciaBank: String(trData.banco || payData.transferencia_banco || ''),
      transferenciaAccount: String(trData.numero_cuenta || payData.transferencia_cuenta || ''),
      transferenciaHolder: String(trData.titular || payData.transferencia_titular || ''),
    },
    categories: categories.map((c) => c.name),
    stores: stores.map((s) => ({
      name: s.storeName,
      verified: s.verified,
      deliveryEnabled: s.deliveryEnabled,
      deliveryMode: s.deliveryConfig?.mode || 'disabled',
      rating: s.ratingAverage || 0,
      reviewsCount: s.ratingCount || 0,
      address: s.address || '',
    })),
    products: products.map((p) => {
      const baseUsd = Number(p.priceUsd || 0);
      const effectiveUsd = p.isOffer && p.offerPriceUsd && p.offerPriceUsd > 0 ? p.offerPriceUsd : baseUsd;
      return {
        name: p.name,
        store: p.storeName,
        category: p.category,
        description: p.description,
        barcode: p.barcode || '',
        priceUsd: baseUsd,
        offerPriceUsd: p.offerPriceUsd || 0,
        isOffer: Boolean(p.isOffer),
        stock: p.stock,
        vesPrice: rate ? round2(effectiveUsd * rate) : p.priceVes || null,
      };
    }),
    productStatusCounts: {
      approvedInStock: products.length,
      pendingApproval: 0,
      outOfStock: 0,
      totalRaw: products.length,
    },
    buyerProfile,
    merchantProfile,
    userOrders,
    despensaSales,
    tickets,
    refunds,
    unreadNotifications,
    adminQueues: null,
    adminMetrics: null,
  };

  const stats: GroundedStatsSummary = {
    connected: Boolean(paymentSnap || stores.length > 0 || products.length > 0),
    databaseId: FIREBASE_PUBLIC_CONFIG.firestoreDatabaseId,
    storesCount: stores.length,
    productsCount: products.length,
    categoriesCount: categories.length,
    exchangeRateUsd: rate,
    userOrdersCount: userOrders.length,
    despensaCount: despensaSales.length,
    ticketsCount: tickets.length,
    adminQueueCount: 0,
  };

  const summaryText = `Base de datos Firestore (${stats.databaseId}): ${stats.storesCount} tienda(s), ${stats.productsCount} producto(s), ${stats.categoriesCount} categoría(s)${rate ? `, tasa BCV Bs. ${rate.toFixed(2)}/USD` : ''}.`;

  return { summaryText, stats, structured };
}

async function askHelpAssistantClientFallback(payload: {
  message: string;
  history: HelpChatMessage[];
  context: {
    screen: 'auth' | 'dashboard' | 'buyer' | 'admin';
    userRole?: 'comprador' | 'vendedor' | 'admin';
    docType?: DocType;
    isAndroid: boolean;
    adminPanel?: boolean;
  };
  mediaAttachments?: AiMediaAttachment[];
}): Promise<HelpAssistantResponse> {
  const grounded = await buildClientGroundedCatalogForLocalAi();
  const isAdminUser = Boolean(
    payload.context.adminPanel || payload.context.userRole === 'admin' || payload.context.screen === 'admin'
  );
  const reply = generateLocalAiReply({
    message: payload.message,
    history: payload.history.map((h) => ({ role: h.role, text: h.text })),
    grounded,
    isAdminUser,
    databaseId: FIREBASE_PUBLIC_CONFIG.firestoreDatabaseId,
    parsedMediaItems: payload.mediaAttachments?.map((att) => ({
      kind: att.kind,
      name: att.name,
      mimeType: att.mimeType,
    })),
  });

  return {
    reply,
    mode: isAdminUser ? 'admin' : payload.mediaAttachments?.length ? 'vision' : 'text',
    isAdminMode: isAdminUser,
    dbGrounded: {
      connected: grounded.stats.connected,
      databaseId: grounded.stats.databaseId,
      storesCount: grounded.stats.storesCount,
      productsCount: grounded.stats.productsCount,
      categoriesCount: grounded.stats.categoriesCount,
      exchangeRateUsd: grounded.stats.exchangeRateUsd,
      userOrdersCount: grounded.stats.userOrdersCount,
      despensaCount: grounded.stats.despensaCount,
      ticketsCount: grounded.stats.ticketsCount,
      adminQueueCount: grounded.stats.adminQueueCount,
    },
  };
}

export async function getAiStatus(probe = false): Promise<{
  configured: boolean;
  ready?: boolean;
  provider?: string;
  localAi?: LocalAiStateSummary;
  groqConfigured: boolean;
  groqKeyCount: number;
  groqHealthyCount?: number;
  groqKeyLengths?: number[];
  groqStatusCounts?: Record<string, number>;
  groqErrorMessage?: string;
  geminiConfigured?: boolean;
  geminiKeyCount?: number;
  geminiHealthyCount?: number;
  geminiStatusCounts?: Record<string, number>;
  geminiErrorMessage?: string;
  aiProviders?: Partial<Record<AiProviderId, AiProviderRuntimeSummary>>;
  totalHealthyAiProviders?: number;
  dbConnected?: boolean;
  dbDatabaseId?: string;
  dbError?: string;
  storesCount?: number;
  categoriesCount?: number;
  exchangeRateUsd?: number | null;
}> {
  if (probe) {
    backendOfflineUntil = 0;
  }
  const probeClientFirestore = async () => {
    try {
      await persistenceReady;
      const [stores, rateSnap, rateInfo] = await Promise.all([
        listActivePublicStores().catch(() => []),
        getDoc(doc(db, COLLECTIONS.CONFIG, 'metodos_pago')).catch(() => null),
        getExchangeRate().catch(() => null),
      ]);
      const dbConnected = Boolean(rateSnap || stores.length > 0);
      return {
        dbConnected,
        storesCount: stores.length,
        exchangeRateUsd: rateInfo?.rate ?? null,
      };
    } catch {
      return { dbConnected: false, storesCount: 0, exchangeRateUsd: null };
    }
  };
  const buildLocalReadyFallback = (clientDb: {
    dbConnected: boolean;
    storesCount: number;
    exchangeRateUsd: number | null;
  }) => ({
    configured: clientDb.dbConnected,
    ready: clientDb.dbConnected,
    provider: 'ia_local',
    localAi: {
      enabled: clientDb.dbConnected,
      testedOk: clientDb.dbConnected,
      activePrimary: clientDb.dbConnected,
      mode: 'local_sin_api' as const,
      lastSummary: clientDb.dbConnected
        ? `IA Local conectada directamente a Firestore (${clientDb.storesCount} tiendas).`
        : undefined,
    },
    groqConfigured: false,
    groqKeyCount: 0,
    groqHealthyCount: 0,
    geminiConfigured: false,
    geminiKeyCount: 0,
    geminiHealthyCount: 0,
    totalHealthyAiProviders: clientDb.dbConnected ? 1 : 0,
    dbConnected: clientDb.dbConnected,
    storesCount: clientDb.storesCount,
    exchangeRateUsd: clientDb.exchangeRateUsd,
  });

  if (isStaticNoBackendHost() || (!probe && isBackendCurrentlyOffline())) {
    const clientDb = await probeClientFirestore();
    return buildLocalReadyFallback(clientDb);
  }
  try {
    const serverStatus = await apiFetch<{
      configured: boolean;
      ready?: boolean;
      provider?: string;
      localAi?: LocalAiStateSummary;
      groqConfigured: boolean;
      groqKeyCount: number;
      groqHealthyCount?: number;
      groqKeyLengths?: number[];
      groqStatusCounts?: Record<string, number>;
      groqErrorMessage?: string;
      geminiConfigured?: boolean;
      geminiKeyCount?: number;
      geminiHealthyCount?: number;
      geminiStatusCounts?: Record<string, number>;
      geminiErrorMessage?: string;
      aiProviders?: Partial<Record<AiProviderId, AiProviderRuntimeSummary>>;
      totalHealthyAiProviders?: number;
      dbConnected?: boolean;
      dbDatabaseId?: string;
      dbError?: string;
      storesCount?: number;
      categoriesCount?: number;
      exchangeRateUsd?: number | null;
    }>(`/api/ai-status${probe ? '?probe=1' : ''}`, { cache: 'no-store' });
    if (serverStatus.ready) {
      return serverStatus;
    }
    const clientDb = await probeClientFirestore();
    if (clientDb.dbConnected) {
      return {
        ...serverStatus,
        configured: true,
        ready: true,
        provider: serverStatus.provider || 'ia_local',
        localAi: serverStatus.localAi || {
          enabled: true,
          testedOk: true,
          activePrimary: true,
          mode: 'local_sin_api',
        },
        dbConnected: true,
        storesCount: serverStatus.storesCount ?? clientDb.storesCount,
        exchangeRateUsd: serverStatus.exchangeRateUsd ?? clientDb.exchangeRateUsd,
      };
    }
    return serverStatus;
  } catch {
    const clientDb = await probeClientFirestore();
    return buildLocalReadyFallback(clientDb);
  }
}

export async function askHelpAssistant(payload: {
  message: string;
  history: HelpChatMessage[];
  context: {
    screen: 'auth' | 'dashboard' | 'buyer' | 'admin';
    userRole?: 'comprador' | 'vendedor' | 'admin';
    docType?: DocType;
    isAndroid: boolean;
    adminPanel?: boolean;
  };
  imageDataUrl?: string;
  mediaAttachments?: AiMediaAttachment[];
}): Promise<HelpAssistantResponse> {
  if (!isStaticNoBackendHost()) {
    backendOfflineUntil = 0;
    try {
      return await apiFetch<HelpAssistantResponse>('/api/help-ai', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } catch (err) {
      console.warn('Backend /api/help-ai no disponible, usando IA Local en cliente Firestore:', err);
    }
  }
  return askHelpAssistantClientFallback(payload);
}

export async function getSupportWaitEstimate(): Promise<{
  onlineAdminsCount: number;
  queueCount: number;
  estimatedWaitMinutes: number;
  note: string;
}> {
  if (isStaticNoBackendHost() || isBackendCurrentlyOffline()) {
    return {
      onlineAdminsCount: 0,
      queueCount: 0,
      estimatedWaitMinutes: 10,
      note: 'Soporte humano disponible vía chat en vivo o tickets.',
    };
  }
  try {
    return await apiFetch('/api/support/wait-estimate');
  } catch {
    return {
      onlineAdminsCount: 0,
      queueCount: 0,
      estimatedWaitMinutes: 10,
      note: 'Tiempo de espera referencial: ~10 minutos.',
    };
  }
}

export async function logAiQuestionToFirestore(payload: {
  userUid: string;
  userRole: 'comprador' | 'vendedor';
  displayName: string;
  docNumber: string;
  question: string;
  aiReply: string;
  imageUrl?: string;
  hasCanvasDraw: boolean;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.userUid) return;
  try {
    await addDoc(collection(db, COLLECTIONS.AI_QUESTIONS), {
      user_uid: user.uid,
      vendedor_uid: payload.userRole === 'vendedor' ? user.uid : '',
      user_rol: payload.userRole,
      nombre_tienda: payload.displayName.slice(0, 100),
      rif_cedula: (payload.docNumber || 'SIN-DOC').slice(0, 30),
      pregunta: payload.question.trim().slice(0, 1000) || 'Consulta visual',
      respuesta_ia: payload.aiReply.trim().slice(0, 4000),
      tiene_dibujo_canvas: Boolean(payload.hasCanvasDraw),
      respuesta_admin: '',
      ...(payload.imageUrl && payload.imageUrl.length <= 155000 ? { imagen_url: payload.imageUrl } : {}),
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });
  } catch {
    // non-blocking
  }
}

export function subscribeAiQuestionsForAdmin(
  cb: (items: AiQuestionLog[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.AI_QUESTIONS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => {
            const x = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              userUid: String(x.user_uid || x.vendedor_uid || ''),
              userRole: (x.user_rol === 'comprador' ? 'comprador' : 'vendedor') as 'comprador' | 'vendedor',
              displayName: String(x.nombre_tienda || 'Usuario'),
              docNumber: String(x.rif_cedula || ''),
              question: String(x.pregunta || ''),
              aiReply: String(x.respuesta_ia || ''),
              imageUrl: typeof x.imagen_url === 'string' && x.imagen_url ? x.imagen_url : undefined,
              hasCanvasDraw: Boolean(x.tiene_dibujo_canvas),
              adminReply: typeof x.respuesta_admin === 'string' && x.respuesta_admin ? x.respuesta_admin : undefined,
              adminName: typeof x.admin_nombre === 'string' && x.admin_nombre ? x.admin_nombre : undefined,
              adminRepliedAt: typeof x.respondido_admin_at === 'string' ? x.respondido_admin_at : undefined,
              createdAt: toIsoDate(x.created_at),
              updatedAt: toIsoDate(x.updated_at),
            };
          })
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => {
      console.warn('Error cargando consultas IA:', err);
      onError?.(err);
    }
  );
}

export async function replyToAiQuestionAsAdmin(
  questionId: string,
  adminName: string,
  adminReply: string
): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.AI_QUESTIONS, questionId), {
    respuesta_admin: adminReply.trim().slice(0, 2000),
    admin_nombre: adminName.trim().slice(0, 100),
    respondido_admin_at: new Date().toISOString(),
    updated_at: serverTimestamp(),
  });
}

function mapSupportChatDoc(id: string, d: Record<string, unknown>): SupportChatSession {
  const statusRaw = String(d.estado || 'waiting_admin');
  const status: SupportChatStatus =
    statusRaw === 'admin_connected' || statusRaw === 'closed' ? statusRaw : 'waiting_admin';
  return {
    id,
    userUid: String(d.user_uid || d.vendedor_uid || ''),
    userRole: d.user_rol === 'comprador' ? 'comprador' : 'vendedor',
    displayName: String(d.nombre_tienda || d.nombre_usuario || 'Usuario'),
    storeSlug: typeof d.slug_tienda === 'string' ? d.slug_tienda : undefined,
    email: String(d.email_comercio || d.email || ''),
    docType: d.tipo_documento === 'CEDULA' ? 'CEDULA' : d.tipo_documento === 'RIF' ? 'RIF' : undefined,
    docNumber: String(d.rif_cedula || ''),
    verified: Boolean(d.verificado),
    suspended: Boolean(d.cuenta_suspendida),
    contextSummary: typeof d.contexto_resumen === 'string' ? d.contexto_resumen : undefined,
    estimatedWaitMinutes: Number(d.espera_estimada_min || 10),
    onlineAdminsCount: Number(d.admins_en_linea || 0),
    status,
    aiDisconnected: Boolean(d.ia_desconectada),
    assignedAdminUid: typeof d.admin_uid === 'string' && d.admin_uid ? d.admin_uid : undefined,
    assignedAdminName: typeof d.admin_nombre === 'string' && d.admin_nombre ? d.admin_nombre : undefined,
    lastMessagePreview: String(d.ultimo_mensaje || ''),
    closedBy: d.cerrado_por === 'admin' ? 'admin' : d.cerrado_por ? 'user' : undefined,
    closedAt: typeof d.closed_at === 'string' ? d.closed_at : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export async function requestHumanSupportChat(payload: {
  userUid: string;
  userRole: 'comprador' | 'vendedor';
  displayName: string;
  email: string;
  docNumber: string;
  verified: boolean;
  suspended: boolean;
  storeSlug?: string;
  docType?: DocType;
  contextSummary?: string;
  initialNote?: string;
}): Promise<SupportChatSession> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.userUid) throw new Error('Inicia sesión para hablar con soporte humano.');
  const wait = await getSupportWaitEstimate();
  const chatRef = doc(collection(db, COLLECTIONS.SUPPORT_CHATS));
  const cleanNote = (payload.initialNote || '').trim().slice(0, 380) || 'Solicitó ayuda de soporte en vivo.';

  await setDoc(chatRef, {
    user_uid: user.uid,
    vendedor_uid: payload.userRole === 'vendedor' ? user.uid : '',
    user_rol: payload.userRole,
    nombre_tienda: payload.displayName.slice(0, 100),
    slug_tienda: payload.storeSlug || '',
    email_comercio: payload.email.slice(0, 150),
    tipo_documento: payload.docType || 'CEDULA',
    rif_cedula: payload.docNumber.slice(0, 30),
    verificado: payload.verified,
    cuenta_suspendida: payload.suspended,
    contexto_resumen: (payload.contextSummary || '').slice(0, 280),
    espera_estimada_min: wait.estimatedWaitMinutes,
    admins_en_linea: wait.onlineAdminsCount,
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
    owner_uid: user.uid,
    vendedor_uid: user.uid,
    remitente_uid: user.uid,
    remitente_rol: payload.userRole === 'comprador' ? 'comprador' : 'merchant',
    remitente_nombre: payload.displayName.slice(0, 100),
    texto: cleanNote,
    created_at: serverTimestamp(),
  });

  void notifyAdminsBroadcast({
    eventKey: 'soporte_tickets',
    title: `Nuevo chat en vivo con soporte: ${payload.displayName}`,
    body: cleanNote.slice(0, 200),
    referenceId: chatRef.id,
  });

  return mapSupportChatDoc(chatRef.id, {
    user_uid: user.uid,
    user_rol: payload.userRole,
    nombre_tienda: payload.displayName,
    estado: 'waiting_admin',
    ia_desconectada: true,
    espera_estimada_min: wait.estimatedWaitMinutes,
    admins_en_linea: wait.onlineAdminsCount,
    ultimo_mensaje: cleanNote,
  });
}

export function subscribeUserActiveSupportChat(
  uid: string,
  cb: (session: SupportChatSession | null) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.SUPPORT_CHATS), where('user_uid', '==', uid));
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
      if (isExpectedAuthTeardownError(err, uid)) return;
      console.warn('Error cargando chat de soporte:', err);
      onError?.(err);
    }
  );
}

export function subscribeAllSupportChatsForAdmin(
  cb: (chats: SupportChatSession[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.SUPPORT_CHATS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapSupportChatDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      );
    },
    (err) => {
      console.warn('Error cargando chats en vivo:', err);
      onError?.(err);
    }
  );
}

export function subscribeSupportMessages(
  chatId: string,
  cb: (messages: SupportChatMessage[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.SUPPORT_CHATS, chatId, COLLECTIONS.SUPPORT_MESSAGES),
    (snap) => {
      cb(
        snap.docs
          .map((d) => {
            const x = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              chatId: String(x.chat_id || chatId),
              ownerUid: String(x.owner_uid || x.vendedor_uid || ''),
              senderUid: String(x.remitente_uid || ''),
              senderRole: (x.remitente_rol as SupportChatMessage['senderRole']) || 'comprador',
              senderName: String(x.remitente_nombre || 'Usuario'),
              text: String(x.texto || ''),
              imageUrl: typeof x.imagen_url === 'string' && x.imagen_url ? x.imagen_url : undefined,
              attachmentName: typeof x.archivo_nombre === 'string' ? x.archivo_nombre : undefined,
              createdAt: toIsoDate(x.created_at),
            };
          })
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      );
    },
    (err) => {
      if (isExpectedAuthTeardownError(err)) return;
      console.warn('Error cargando mensajes de soporte:', err);
      onError?.(err);
    }
  );
}

export async function sendSupportMessage(payload: {
  chatId: string;
  ownerUid: string;
  senderRole: 'comprador' | 'merchant' | 'admin' | 'system';
  senderName: string;
  text: string;
  imageUrl?: string;
  attachmentFile?: File | null;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');
  let finalUrl = payload.imageUrl;
  let attachmentName = '';
  if (payload.attachmentFile) {
    finalUrl = await uploadAsset(payload.attachmentFile, user.uid, 'soporte');
    attachmentName = payload.attachmentFile.name;
  }
  const cleanText = payload.text.trim().slice(0, 2000);
  if (!cleanText && !finalUrl) throw new Error('Escribe un mensaje o adjunta un archivo.');

  await addDoc(collection(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId, COLLECTIONS.SUPPORT_MESSAGES), {
    chat_id: payload.chatId,
    owner_uid: payload.ownerUid,
    vendedor_uid: payload.ownerUid,
    remitente_uid: user.uid,
    remitente_rol: payload.senderRole,
    remitente_nombre: payload.senderName.trim().slice(0, 100),
    texto: cleanText || `[Adjunto: ${attachmentName || 'Imagen'}]`,
    ...(finalUrl ? { imagen_url: finalUrl } : {}),
    ...(attachmentName ? { archivo_nombre: attachmentName } : {}),
    created_at: serverTimestamp(),
  });
  await updateDoc(doc(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId), {
    ultimo_mensaje: (cleanText || 'Archivo adjunto').slice(0, 380),
    updated_at: serverTimestamp(),
  });

  if (payload.senderRole === 'admin') {
    void sendNotification({
      targetUid: payload.ownerUid,
      targetRole: 'comprador',
      eventKey: 'soporte_tickets',
      title: `Nuevo mensaje de soporte (${payload.senderName})`,
      body: (cleanText || `Adjunto: ${attachmentName || 'Imagen'}`).slice(0, 200),
      linkModule: 'compradores',
      referenceId: payload.chatId,
    });
  } else if (payload.senderRole !== 'system') {
    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Mensaje en chat de soporte (${payload.senderName})`,
      body: (cleanText || `Adjunto: ${attachmentName || 'Imagen'}`).slice(0, 200),
      referenceId: payload.chatId,
    });
  }
}

export async function claimSupportChatAsAdmin(
  chatId: string,
  ownerUid: string,
  admin: { uid: string; name: string }
): Promise<void> {
  const welcome = `${admin.name} (Soporte AlExpressVE) se ha conectado al chat.`;
  await updateDoc(doc(db, COLLECTIONS.SUPPORT_CHATS, chatId), {
    estado: 'admin_connected',
    ia_desconectada: true,
    admin_uid: admin.uid,
    admin_nombre: admin.name,
    ultimo_mensaje: welcome,
    updated_at: serverTimestamp(),
  });
  await addDoc(collection(db, COLLECTIONS.SUPPORT_CHATS, chatId, COLLECTIONS.SUPPORT_MESSAGES), {
    chat_id: chatId,
    owner_uid: ownerUid,
    vendedor_uid: ownerUid,
    remitente_uid: admin.uid,
    remitente_rol: 'system',
    remitente_nombre: 'Sistema AlExpressVE',
    texto: welcome,
    created_at: serverTimestamp(),
  });
  void sendNotification({
    targetUid: ownerUid,
    targetRole: 'comprador',
    eventKey: 'soporte_tickets',
    title: 'Soporte humano conectado',
    body: welcome,
    linkModule: 'compradores',
    referenceId: chatId,
  });
}

export async function closeSupportChat(payload: {
  chatId: string;
  ownerUid: string;
  closedBy: 'user' | 'admin';
  actorName: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const closingText =
    payload.closedBy === 'admin'
      ? `Chat cerrado por ${payload.actorName}. La IA de ayuda se reactivó.`
      : `Chat cerrado por ${payload.actorName}.`;
  await addDoc(collection(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId, COLLECTIONS.SUPPORT_MESSAGES), {
    chat_id: payload.chatId,
    owner_uid: payload.ownerUid,
    vendedor_uid: payload.ownerUid,
    remitente_uid: user.uid,
    remitente_rol: 'system',
    remitente_nombre: 'Sistema AlExpressVE',
    texto: closingText,
    created_at: serverTimestamp(),
  });
  await updateDoc(doc(db, COLLECTIONS.SUPPORT_CHATS, payload.chatId), {
    estado: 'closed',
    ia_desconectada: false,
    cerrado_por: payload.closedBy,
    closed_at: new Date().toISOString(),
    ultimo_mensaje: closingText,
    updated_at: serverTimestamp(),
  });
  if (payload.closedBy === 'admin') {
    void sendNotification({
      targetUid: payload.ownerUid,
      targetRole: 'comprador',
      eventKey: 'soporte_tickets',
      title: 'Chat de soporte cerrado',
      body: closingText,
      linkModule: 'compradores',
      referenceId: payload.chatId,
    });
  } else {
    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Chat cerrado por ${payload.actorName}`,
      body: closingText,
      referenceId: payload.chatId,
    });
  }
}

// ======================================================
// STRUCTURED SUPPORT TICKETS
// ======================================================

function mapTicketDoc(id: string, d: Record<string, unknown>): SupportTicket {
  return {
    id,
    ownerUid: String(d.owner_uid || ''),
    ownerRole: d.owner_rol === 'vendedor' ? 'vendedor' : 'comprador',
    ownerName: String(d.owner_nombre || 'Usuario'),
    ownerEmail: String(d.owner_email || ''),
    subject: String(d.asunto || ''),
    category: (d.categoria as SupportTicket['category']) || 'otro',
    relatedSubOrderId: typeof d.subpedido_id === 'string' && d.subpedido_id ? d.subpedido_id : undefined,
    priority: (d.prioridad as TicketPriority) || 'media',
    status: (d.estado as TicketStatus) || 'abierto',
    assignedAdminUid: typeof d.admin_uid === 'string' && d.admin_uid ? d.admin_uid : undefined,
    assignedAdminName: typeof d.admin_nombre === 'string' && d.admin_nombre ? d.admin_nombre : undefined,
    estimatedWaitMinutes: Number(d.espera_estimada_min || 15),
    lastReplyPreview: String(d.ultimo_mensaje || ''),
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export async function createSupportTicket(payload: {
  ownerRole: 'comprador' | 'vendedor';
  ownerName: string;
  ownerEmail: string;
  subject: string;
  category: SupportTicket['category'];
  priority: TicketPriority;
  relatedSubOrderId?: string;
  message: string;
  attachmentFile?: File | null;
}): Promise<SupportTicket> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para crear un ticket.');
  if (payload.subject.trim().length < 4) throw new Error('Ingresa un asunto claro.');
  if (payload.message.trim().length < 8) throw new Error('Describe tu problema o solicitud.');

  let attachmentUrl = '';
  let attachmentName = '';
  if (payload.attachmentFile) {
    attachmentUrl = await uploadAsset(payload.attachmentFile, user.uid, 'soporte');
    attachmentName = payload.attachmentFile.name;
  }
  const wait = await getSupportWaitEstimate();
  const ticketRef = doc(collection(db, COLLECTIONS.TICKETS));

  const docData = {
    owner_uid: user.uid,
    owner_rol: payload.ownerRole,
    owner_nombre: payload.ownerName.slice(0, 100),
    owner_email: payload.ownerEmail.slice(0, 150),
    asunto: payload.subject.trim().slice(0, 140),
    categoria: payload.category,
    subpedido_id: payload.relatedSubOrderId || '',
    prioridad: payload.priority,
    estado: 'abierto',
    espera_estimada_min: wait.estimatedWaitMinutes,
    ultimo_mensaje: payload.message.trim().slice(0, 320),
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };
  await setDoc(ticketRef, docData);
  await addDoc(collection(db, COLLECTIONS.TICKETS, ticketRef.id, COLLECTIONS.TICKET_REPLIES), {
    ticket_id: ticketRef.id,
    owner_uid: user.uid,
    remitente_uid: user.uid,
    remitente_rol: payload.ownerRole,
    remitente_nombre: payload.ownerName.slice(0, 100),
    texto: payload.message.trim().slice(0, 2000),
    ...(attachmentUrl ? { adjunto_url: attachmentUrl, adjunto_nombre: attachmentName } : {}),
    created_at: serverTimestamp(),
  });
  void notifyAdminsBroadcast({
    eventKey: 'soporte_tickets',
    title: `Nuevo ticket (${payload.ownerRole}): ${payload.subject.trim().slice(0, 80)}`,
    body: `${payload.ownerName}: ${payload.message.trim().slice(0, 180)}`,
    referenceId: ticketRef.id,
  });
  return mapTicketDoc(ticketRef.id, docData);
}

export function subscribeUserTickets(
  ownerUid: string,
  cb: (tickets: SupportTicket[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    query(collection(db, COLLECTIONS.TICKETS), where('owner_uid', '==', ownerUid)),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapTicketDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.TICKETS, onError, ownerUid)
  );
}

export function subscribeAllTicketsForAdmin(
  cb: (tickets: SupportTicket[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.TICKETS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapTicketDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.TICKETS, onError)
  );
}

export function subscribeTicketReplies(
  ticketId: string,
  cb: (replies: SupportTicketMessage[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.TICKETS, ticketId, COLLECTIONS.TICKET_REPLIES),
    (snap) => {
      cb(
        snap.docs
          .map((d) => {
            const x = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              ticketId: String(x.ticket_id || ticketId),
              ownerUid: String(x.owner_uid || ''),
              senderUid: String(x.remitente_uid || ''),
              senderRole: (x.remitente_rol as SupportTicketMessage['senderRole']) || 'comprador',
              senderName: String(x.remitente_nombre || 'Usuario'),
              text: String(x.texto || ''),
              attachmentUrl: typeof x.adjunto_url === 'string' ? x.adjunto_url : undefined,
              attachmentName: typeof x.adjunto_nombre === 'string' ? x.adjunto_nombre : undefined,
              createdAt: toIsoDate(x.created_at),
            };
          })
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      );
    },
    (err) =>
      forwardSnapshotError(
        err,
        `${COLLECTIONS.TICKETS}/${ticketId}/${COLLECTIONS.TICKET_REPLIES}`,
        onError
      )
  );
}

export async function addTicketReply(payload: {
  ticket: SupportTicket;
  senderRole: 'comprador' | 'vendedor' | 'admin';
  senderName: string;
  text: string;
  attachmentFile?: File | null;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');
  let attachmentUrl = '';
  let attachmentName = '';
  if (payload.attachmentFile) {
    attachmentUrl = await uploadAsset(payload.attachmentFile, user.uid, 'soporte');
    attachmentName = payload.attachmentFile.name;
  }
  const cleanText = payload.text.trim().slice(0, 2000);
  if (!cleanText && !attachmentUrl) throw new Error('Escribe una respuesta o adjunta un archivo.');

  await addDoc(collection(db, COLLECTIONS.TICKETS, payload.ticket.id, COLLECTIONS.TICKET_REPLIES), {
    ticket_id: payload.ticket.id,
    owner_uid: payload.ticket.ownerUid,
    remitente_uid: user.uid,
    remitente_rol: payload.senderRole,
    remitente_nombre: payload.senderName.slice(0, 100),
    texto: cleanText || `[Archivo: ${attachmentName}]`,
    ...(attachmentUrl ? { adjunto_url: attachmentUrl, adjunto_nombre: attachmentName } : {}),
    created_at: serverTimestamp(),
  });
  await updateDoc(doc(db, COLLECTIONS.TICKETS, payload.ticket.id), {
    ultimo_mensaje: (cleanText || attachmentName).slice(0, 320),
    estado: payload.senderRole === 'admin' ? 'esperando_usuario' : 'en_proceso',
    updated_at: serverTimestamp(),
  });

  if (payload.senderRole === 'admin') {
    await sendNotification({
      targetUid: payload.ticket.ownerUid,
      targetRole: payload.ticket.ownerRole,
      eventKey: 'soporte_tickets',
      title: `Respuesta en ticket #${payload.ticket.id.slice(0, 6)}`,
      body: (cleanText || `Adjunto: ${attachmentName}`).slice(0, 200),
      linkModule: payload.ticket.ownerRole === 'vendedor' ? 'comercios' : 'compradores',
      referenceId: payload.ticket.id,
    });
  } else {
    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Nueva respuesta en ticket #${payload.ticket.id.slice(0, 6)} (${payload.senderName})`,
      body: (cleanText || `Adjunto: ${attachmentName}`).slice(0, 200),
      referenceId: payload.ticket.id,
    });
  }
}

export async function adminUpdateTicketStatus(
  ticket: SupportTicket,
  status: TicketStatus,
  admin: { uid: string; name: string }
): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.TICKETS, ticket.id), {
    estado: status,
    admin_uid: admin.uid,
    admin_nombre: admin.name,
    updated_at: serverTimestamp(),
  });
  void sendNotification({
    targetUid: ticket.ownerUid,
    targetRole: ticket.ownerRole,
    eventKey: 'soporte_tickets',
    title: `Ticket #${ticket.id.slice(0, 6)}: ${status}`,
    body: `${admin.name} actualizó el estado de tu ticket "${ticket.subject}" a ${status}.`,
    linkModule: ticket.ownerRole === 'vendedor' ? 'comercios' : 'compradores',
    referenceId: ticket.id,
  });
}

function mapDespensaSaleDoc(id: string, data: Record<string, unknown>): DespensaSaleRecord {
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items: DespensaSaleItem[] = rawItems
    .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
    .map((it) => ({
      productId: String(it.productId || ''),
      name: String(it.name || 'Producto'),
      category: String(it.category || ''),
      quantity: Math.max(1, Math.floor(Number(it.quantity || 1))),
      unitPriceUsd: round2(Number(it.unitPriceUsd || 0)),
      unitPriceVes: round2(Number(it.unitPriceVes || 0)),
      subtotalUsd: round2(Number(it.subtotalUsd || 0)),
      subtotalVes: round2(Number(it.subtotalVes || 0)),
      ...(typeof it.imageUrl === 'string' && it.imageUrl ? { imageUrl: it.imageUrl } : {}),
    }));

  const rawType: DespensaPaymentType = data.tipo_pago === 'fiado' ? 'fiado' : 'pago_tienda';
  const rawStatus: DespensaSaleStatus =
    data.estado === 'pagado_verificado'
      ? 'pagado_verificado'
      : data.estado === 'pendiente_confirmacion_comprador'
        ? 'pendiente_confirmacion_comprador'
        : data.estado === 'fiado_pendiente'
          ? 'fiado_pendiente'
          : 'pendiente_verificacion';
  const rawOrigin: DespensaOrigin = data.origen === 'comprador_online' ? 'comprador_online' : 'tienda_pos';
  const rawDeliveryStatus: DespensaDeliveryStatus | undefined =
    data.entrega_estado === 'en_camino'
      ? 'en_camino'
      : data.entrega_estado === 'entregado'
        ? 'entregado'
        : data.entrega_estado === 'pendiente_despacho'
          ? 'pendiente_despacho'
          : undefined;
  const lat = typeof data.ubicacion_lat === 'number' ? data.ubicacion_lat : null;
  const lng = typeof data.ubicacion_lng === 'number' ? data.ubicacion_lng : null;

  return {
    id,
    merchantId: String(data.vendedor_uid || ''),
    storeName: String(data.nombre_tienda || ''),
    origin: rawOrigin,
    ...(typeof data.comprador_uid === 'string' && data.comprador_uid ? { buyerUid: data.comprador_uid } : {}),
    customerName: String(data.cliente_nombre || ''),
    customerPhone: String(data.cliente_telefono || ''),
    ...(typeof data.cliente_cedula === 'string' && data.cliente_cedula ? { customerCedula: data.cliente_cedula } : {}),
    ...(typeof data.cliente_email === 'string' && data.cliente_email ? { customerEmail: data.cliente_email } : {}),
    requiresDelivery: Boolean(data.requiere_entrega),
    ...(typeof data.direccion_entrega === 'string' && data.direccion_entrega
      ? { deliveryAddress: data.direccion_entrega }
      : {}),
    ...(lat !== null && lng !== null
      ? { deliveryLocation: { lat, lng, country: 'VE' as const, source: 'map_click' as const } }
      : {}),
    ...(typeof data.zona_delivery === 'string' && data.zona_delivery
      ? { deliveryZoneLabel: data.zona_delivery }
      : {}),
    ...(rawDeliveryStatus ? { deliveryStatus: rawDeliveryStatus } : {}),
    ...(typeof data.subtotal_productos_usd === 'number'
      ? { productsSubtotalUsd: round2(data.subtotal_productos_usd) }
      : {}),
    ...(typeof data.costo_delivery_usd === 'number'
      ? { deliveryCostUsd: round2(data.costo_delivery_usd) }
      : {}),
    paymentType: rawType,
    ...(typeof data.metodo_pago_detalle === 'string' && data.metodo_pago_detalle
      ? { paymentMethodNote: data.metodo_pago_detalle }
      : {}),
    paymentVerified: Boolean(data.pago_verificado),
    stockDeducted: Boolean(data.stock_descontado),
    ...(typeof data.comprador_confirmado === 'boolean' ? { buyerConfirmed: data.comprador_confirmado } : {}),
    ...(data.comprador_confirmado_at ? { buyerConfirmedAt: toIsoDate(data.comprador_confirmado_at) } : {}),
    ...(typeof data.vendedor_confirmado === 'boolean' ? { sellerConfirmed: data.vendedor_confirmado } : {}),
    ...(data.vendedor_confirmado_at ? { sellerConfirmedAt: toIsoDate(data.vendedor_confirmado_at) } : {}),
    status: rawStatus,
    items,
    totalItemsCount: Math.max(1, Math.floor(Number(data.total_unidades || items.reduce((a, b) => a + b.quantity, 0)))),
    totalUsd: round2(Number(data.total_usd || 0)),
    totalVes: round2(Number(data.total_ves || 0)),
    exchangeRate: Number(data.tasa_bcv || 0),
    ...(typeof data.notas === 'string' && data.notas ? { notes: data.notas } : {}),
    ...(typeof data.evidencia_entrega_url === 'string' && data.evidencia_entrega_url
      ? { deliveryProofUrl: data.evidencia_entrega_url }
      : {}),
    ...(data.evidencia_entrega_tipo === 'video' || data.evidencia_entrega_tipo === 'image'
      ? { deliveryProofType: data.evidencia_entrega_tipo }
      : {}),
    ...(typeof data.evidencia_entrega_at === 'string' && data.evidencia_entrega_at
      ? { deliveryProofAt: data.evidencia_entrega_at }
      : {}),
    ...(typeof data.evidencia_entrega_notas === 'string' && data.evidencia_entrega_notas
      ? { deliveryProofNotes: data.evidencia_entrega_notas }
      : {}),
    ...(data.verificado_at ? { verifiedAt: toIsoDate(data.verificado_at) } : {}),
    createdAt: toIsoDate(data.created_at),
    updatedAt: toIsoDate(data.updated_at),
  };
}

export function subscribeMerchantDespensaSales(
  merchantId: string,
  cb: (sales: DespensaSaleRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.DESPENSA_SALES), where('vendedor_uid', '==', merchantId));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapDespensaSaleDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.DESPENSA_SALES, onError, merchantId)
  );
}

export function subscribeBuyerDespensaFiados(
  buyerUid: string,
  cb: (sales: DespensaSaleRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.DESPENSA_SALES), where('comprador_uid', '==', buyerUid));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapDespensaSaleDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.DESPENSA_SALES, onError, buyerUid)
  );
}

export async function createDespensaSale(payload: {
  merchant: MerchantAccount;
  customerName: string;
  customerPhone: string;
  paymentType: DespensaPaymentType;
  verifyPaymentNow: boolean;
  confirmFiadoNow?: boolean;
  paymentMethodNote?: string;
  notes?: string;
  exchangeRate: number | null;
  items: Array<{ product: Product; quantity: number }>;
}): Promise<{ sale: DespensaSaleRecord }> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.merchant.id) {
    throw new Error('Debes iniciar sesión con tu cuenta de comercio para registrar en Despensa.');
  }

  const cleanCustomerName = payload.customerName.trim().slice(0, 120);
  const cleanCustomerPhone = payload.customerPhone.trim().slice(0, 30);
  if (cleanCustomerName.length < 2) {
    throw new Error('Ingresa el nombre completo del cliente.');
  }
  if (cleanCustomerPhone.length < 7) {
    throw new Error('Ingresa un número telefónico válido del cliente.');
  }
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    throw new Error('Selecciona al menos un producto publicado.');
  }
  if (payload.items.length > 40) {
    throw new Error('Puedes incluir hasta 40 productos distintos por registro de Despensa.');
  }

  const safeNum = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  const rate = payload.exchangeRate && Number.isFinite(payload.exchangeRate) && payload.exchangeRate > 0 ? payload.exchangeRate : 0;
  const normalizedItems: DespensaSaleItem[] = payload.items.map(({ product, quantity }) => {
    const qty = Math.floor(Number(quantity));
    if (!Number.isFinite(qty) || qty < 1) {
      throw new Error(`Cantidad inválida para "${product.name}".`);
    }
    const baseUsd =
      product.isOffer && product.offerPriceUsd && product.offerPriceUsd > 0
        ? product.offerPriceUsd
        : product.priceUsd && product.priceUsd > 0
          ? product.priceUsd
          : rate > 0 && product.priceVes
            ? round2(product.priceVes / rate)
            : round2(product.price);
    const unitPriceUsd = round2(safeNum(baseUsd));
    const unitPriceVes = rate > 0 ? round2(unitPriceUsd * rate) : round2(safeNum(product.priceVes));
    const subtotalUsd = round2(unitPriceUsd * qty);
    const subtotalVes = round2(unitPriceVes * qty);
    return {
      productId: product.id,
      name: (product.name || 'Producto').trim().slice(0, 140) || 'Producto',
      category: (product.category || 'General').trim().slice(0, 80) || 'General',
      quantity: qty,
      unitPriceUsd,
      unitPriceVes,
      subtotalUsd,
      subtotalVes,
      ...(product.imageUrl && product.imageUrl.length <= 400000
        ? { imageUrl: product.imageUrl.slice(0, 400000) }
        : {}),
    };
  });

  const totalItemsCount = normalizedItems.reduce((acc, it) => acc + it.quantity, 0);
  const totalUsd = round2(normalizedItems.reduce((acc, it) => acc + it.subtotalUsd, 0));
  const totalVes = round2(normalizedItems.reduce((acc, it) => acc + it.subtotalVes, 0));

  const verifyNow = payload.paymentType === 'pago_tienda' && payload.verifyPaymentNow;
  const confirmFiado = payload.paymentType === 'fiado' && payload.confirmFiadoNow !== false;
  const deductStockNow = verifyNow || confirmFiado;
  const status: DespensaSaleStatus = verifyNow
    ? 'pagado_verificado'
    : payload.paymentType === 'fiado'
      ? 'fiado_pendiente'
      : 'pendiente_verificacion';

  const cleanMethodNote = (payload.paymentMethodNote || '').trim().slice(0, 80);
  const cleanNotes = (payload.notes || '').trim().slice(0, 400);

  const saleRef = doc(collection(db, COLLECTIONS.DESPENSA_SALES));
  const baseSaleDoc: Record<string, unknown> = {
    vendedor_uid: user.uid,
    nombre_tienda: payload.merchant.storeName.trim().slice(0, 120) || 'Tienda',
    origen: 'tienda_pos',
    requiere_entrega: false,
    cliente_nombre: cleanCustomerName,
    cliente_telefono: cleanCustomerPhone,
    tipo_pago: payload.paymentType,
    ...(cleanMethodNote ? { metodo_pago_detalle: cleanMethodNote } : {}),
    pago_verificado: verifyNow,
    stock_descontado: deductStockNow,
    ...(confirmFiado ? { vendedor_confirmado: true, vendedor_confirmado_at: serverTimestamp() } : {}),
    estado: status,
    items: normalizedItems,
    total_unidades: totalItemsCount,
    total_usd: totalUsd,
    total_ves: totalVes,
    tasa_bcv: rate,
    ...(cleanNotes ? { notas: cleanNotes } : {}),
    ...(verifyNow ? { verificado_at: serverTimestamp() } : {}),
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  if (deductStockNow) {
    try {
      await runTransaction(db, async (tx) => {
        const prodSnapshots = await Promise.all(
          normalizedItems.map((item) => tx.get(doc(db, COLLECTIONS.PRODUCTS, item.productId)))
        );

        for (let i = 0; i < normalizedItems.length; i++) {
          const item = normalizedItems[i];
          const snap = prodSnapshots[i];
          if (!snap.exists()) {
            throw new Error(`El producto "${item.name}" ya no existe en el catálogo.`);
          }
          const pData = snap.data() as Record<string, unknown>;
          if (String(pData.vendedor_uid || '') !== user.uid) {
            throw new Error(`No tienes permiso para descontar inventario de "${item.name}".`);
          }
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          if (currentStock < item.quantity) {
            throw new Error(
              `Stock insuficiente para "${item.name}". Disponible: ${currentStock}, solicitado: ${item.quantity}.`
            );
          }
        }

        tx.set(saleRef, baseSaleDoc);

        for (let i = 0; i < normalizedItems.length; i++) {
          const item = normalizedItems[i];
          const snap = prodSnapshots[i];
          const pData = snap.data() as Record<string, unknown>;
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          const currentSales = Math.max(0, Math.floor(Number(pData.ventas_totales || 0)));
          const nextStock = Math.max(0, currentStock - item.quantity);
          tx.update(doc(db, COLLECTIONS.PRODUCTS, item.productId), {
            stock: nextStock,
            ventas_totales: currentSales + item.quantity,
            disponible: nextStock > 0 ? pData.disponible !== false : false,
            updated_at: serverTimestamp(),
          });
        }
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, `${COLLECTIONS.DESPENSA_SALES}/${saleRef.id}`);
      }
      throw err;
    }
  } else {
    try {
      await setDoc(saleRef, baseSaleDoc);
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, `${COLLECTIONS.DESPENSA_SALES}/${saleRef.id}`);
      }
      throw err;
    }
  }

  const nowIso = new Date().toISOString();
  return {
    sale: {
      id: saleRef.id,
      merchantId: user.uid,
      storeName: payload.merchant.storeName,
      origin: 'tienda_pos',
      requiresDelivery: false,
      customerName: cleanCustomerName,
      customerPhone: cleanCustomerPhone,
      paymentType: payload.paymentType,
      ...(cleanMethodNote ? { paymentMethodNote: cleanMethodNote } : {}),
      paymentVerified: verifyNow,
      stockDeducted: deductStockNow,
      ...(confirmFiado ? { sellerConfirmed: true, sellerConfirmedAt: nowIso } : {}),
      status,
      items: normalizedItems,
      totalItemsCount,
      totalUsd,
      totalVes,
      exchangeRate: rate,
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      ...(verifyNow ? { verifiedAt: nowIso } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

export async function submitBuyerFiadoCheckout(payload: {
  buyer: BuyerAccount;
  deliveryAddress: string;
  deliveryLocation: StoreLocation;
  notes?: string;
  exchangeRate: ExchangeRateInfo | null;
  storeGroups: Array<{
    merchantId: string;
    storeSlug: string;
    storeName: string;
    items: CartItem[];
    deliveryCostUsd: number;
    deliveryZoneLabel: string;
    deliveryAvailable?: boolean;
  }>;
}): Promise<{ records: DespensaSaleRecord[] }> {
  await persistenceReady.catch(() => undefined);
  const user = auth.currentUser;
  if (!user || user.uid !== payload.buyer.id) {
    throw new Error('Sesión de comprador no activa.');
  }
  await user.getIdToken().catch(() => undefined);
  if (payload.buyer.suspended) {
    throw new Error('Tu cuenta de comprador está suspendida temporalmente. Contacta a soporte.');
  }
  if (payload.buyer.kycStatus !== 'approved') {
    throw new Error('Tu identidad debe estar verificada y aprobada antes de pedir fiado.');
  }
  const freshBuyerSnap = await getDoc(doc(db, COLLECTIONS.BUYERS, user.uid));
  if (!freshBuyerSnap.exists()) {
    throw new Error('No se encontró tu perfil de comprador en la base de datos.');
  }
  const freshBuyerData = freshBuyerSnap.data() as Record<string, unknown>;
  if (Boolean(freshBuyerData.cuenta_suspendida)) {
    throw new Error('Tu cuenta de comprador está suspendida temporalmente y no puede solicitar Fiado.');
  }
  if (freshBuyerData.kyc_estado !== 'approved') {
    throw new Error('Tu verificación KYC debe estar aprobada en la base de datos antes de pedir Fiado.');
  }
  if (payload.storeGroups.length === 0) {
    throw new Error('Tu carrito está vacío.');
  }
  const cleanAddress = payload.deliveryAddress.trim().slice(0, 300);
  if (cleanAddress.length < 5) {
    throw new Error('Ingresa la dirección exacta de entrega en tu casa.');
  }
  if (!isInsideVenezuela(payload.deliveryLocation.lat, payload.deliveryLocation.lng)) {
    throw new Error('La ubicación de entrega en el mapa debe estar dentro de Venezuela.');
  }
  const blockedGroup = payload.storeGroups.find((g) => g.deliveryAvailable === false);
  if (blockedGroup) {
    throw new Error(
      `La opción Fiado no está disponible porque "${blockedGroup.storeName}" no tiene entrega a domicilio activa para tu dirección.`
    );
  }

  for (const g of payload.storeGroups) {
    const cleanSlug = (g.storeSlug || '').trim().toLowerCase();
    if (!cleanSlug) {
      throw new Error(`No se pudo verificar la entrega de "${g.storeName}".`);
    }
    const storeSnap = await getDoc(doc(db, COLLECTIONS.PUBLIC_STORES, cleanSlug));
    if (!storeSnap.exists()) {
      throw new Error(`La tienda "${g.storeName}" ya no se encuentra publicada.`);
    }
    const sData = storeSnap.data() as Record<string, unknown>;
    if (String(sData.vendedor_uid || '') !== g.merchantId) {
      throw new Error(`El identificador de "${g.storeName}" no coincide con su ficha pública.`);
    }
    if (Boolean(sData.cuenta_suspendida)) {
      throw new Error(`La tienda "${g.storeName}" está suspendida temporalmente.`);
    }
    if (!isStoreDeliveryAvailable(Boolean(sData.delivery_habilitado), parseDeliveryConfig(sData))) {
      throw new Error(
        `El botón Fiado no está disponible porque "${g.storeName}" no tiene entrega a domicilio habilitada.`
      );
    }
  }

  const safeNonNeg = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  const rate =
    payload.exchangeRate?.rate && Number.isFinite(payload.exchangeRate.rate) && payload.exchangeRate.rate > 0
      ? payload.exchangeRate.rate
      : 0;
  const cleanCustomerName = (payload.buyer.fullName || 'Cliente AlExpressVE').trim().slice(0, 120);
  const cleanCustomerPhone = (payload.buyer.phone || '').trim().slice(0, 30);
  const cleanCustomerCedula = (payload.buyer.cedula || '').trim().slice(0, 30);
  const cleanCustomerEmail = (payload.buyer.email || '').trim().slice(0, 150);
  const cleanNotes = (payload.notes || '').trim().slice(0, 400);

  if (cleanCustomerName.length < 2 || cleanCustomerPhone.length < 7) {
    throw new Error('Completa tu nombre y teléfono en tu perfil para solicitar fiado.');
  }

  const nowIso = new Date().toISOString();
  const preparedSales: Array<{
    ref: ReturnType<typeof doc>;
    docPayload: Record<string, unknown>;
    record: DespensaSaleRecord;
  }> = [];

  for (const group of payload.storeGroups) {
    if (group.items.length === 0 || group.items.length > 40) {
      throw new Error(`Cantidad de productos inválida para "${group.storeName}".`);
    }

    const cleanGroupSlug = (group.storeSlug || '').trim().toLowerCase();
    const normalizedItems: DespensaSaleItem[] = group.items.map((it) => {
      const qty = Math.max(1, Math.floor(safeNonNeg(it.quantity) || 1));
      const unitUsd = round2(safeNonNeg(it.unitPriceUsd));
      const unitVes = rate > 0 ? round2(unitUsd * rate) : 0;
      const subtotalUsd = round2(unitUsd * qty);
      const subtotalVes = rate > 0 ? round2(unitVes * qty) : 0;
      return {
        productId: it.productId,
        name: (it.productName || 'Producto').trim().slice(0, 140) || 'Producto',
        category: 'Catálogo',
        quantity: qty,
        unitPriceUsd: unitUsd,
        unitPriceVes: unitVes,
        subtotalUsd,
        subtotalVes,
        ...(it.imageUrl && it.imageUrl.length <= 400000 ? { imageUrl: it.imageUrl.slice(0, 400000) } : {}),
      };
    });

    const totalItemsCount = normalizedItems.reduce((acc, it) => acc + it.quantity, 0);
    const productsSubtotalUsd = round2(normalizedItems.reduce((acc, it) => acc + it.subtotalUsd, 0));
    const deliveryCostUsd = round2(safeNonNeg(group.deliveryCostUsd));
    const totalUsd = round2(productsSubtotalUsd + deliveryCostUsd);
    const totalVes = rate > 0 ? round2(totalUsd * rate) : 0;
    const zoneLabel = (group.deliveryZoneLabel || 'Entrega a domicilio').trim().slice(0, 120);

    const saleRef = doc(collection(db, COLLECTIONS.DESPENSA_SALES));
    const docPayload: Record<string, unknown> = {
      vendedor_uid: group.merchantId,
      ...(cleanGroupSlug && /^[a-z0-9-]{3,80}$/.test(cleanGroupSlug) ? { slug_tienda: cleanGroupSlug } : {}),
      nombre_tienda: group.storeName.trim().slice(0, 120) || 'Tienda',
      origen: 'comprador_online',
      comprador_uid: user.uid,
      cliente_nombre: cleanCustomerName,
      cliente_telefono: cleanCustomerPhone,
      ...(cleanCustomerCedula ? { cliente_cedula: cleanCustomerCedula } : {}),
      ...(cleanCustomerEmail ? { cliente_email: cleanCustomerEmail } : {}),
      requiere_entrega: true,
      direccion_entrega: cleanAddress,
      ubicacion_lat: payload.deliveryLocation.lat,
      ubicacion_lng: payload.deliveryLocation.lng,
      zona_delivery: zoneLabel,
      entrega_estado: 'pendiente_despacho',
      subtotal_productos_usd: productsSubtotalUsd,
      costo_delivery_usd: deliveryCostUsd,
      tipo_pago: 'fiado',
      metodo_pago_detalle: 'Fiado a domicilio (AlExpressVE)',
      pago_verificado: false,
      stock_descontado: true,
      comprador_confirmado: true,
      comprador_confirmado_at: serverTimestamp(),
      estado: 'fiado_pendiente',
      items: normalizedItems,
      total_unidades: totalItemsCount,
      total_usd: totalUsd,
      total_ves: totalVes,
      tasa_bcv: rate,
      ...(cleanNotes ? { notas: cleanNotes } : {}),
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    };

    preparedSales.push({
      ref: saleRef,
      docPayload,
      record: {
        id: saleRef.id,
        merchantId: group.merchantId,
        storeName: group.storeName,
        origin: 'comprador_online',
        buyerUid: user.uid,
        customerName: cleanCustomerName,
        customerPhone: cleanCustomerPhone,
        ...(cleanCustomerCedula ? { customerCedula: cleanCustomerCedula } : {}),
        ...(cleanCustomerEmail ? { customerEmail: cleanCustomerEmail } : {}),
        requiresDelivery: true,
        deliveryAddress: cleanAddress,
        deliveryLocation: payload.deliveryLocation,
        deliveryZoneLabel: zoneLabel,
        deliveryStatus: 'pendiente_despacho',
        productsSubtotalUsd,
        deliveryCostUsd,
        paymentType: 'fiado',
        paymentMethodNote: 'Fiado a domicilio (AlExpressVE)',
        paymentVerified: false,
        stockDeducted: true,
        buyerConfirmed: true,
        buyerConfirmedAt: nowIso,
        status: 'fiado_pendiente',
        items: normalizedItems,
        totalItemsCount,
        totalUsd,
        totalVes,
        exchangeRate: rate,
        ...(cleanNotes ? { notes: cleanNotes } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });
  }

  const allItems = preparedSales.flatMap((s) => s.record.items);
  const uniqueProductIds = Array.from(new Set(allItems.map((it) => it.productId)));
  const qtyByProductId = new Map<string, number>();
  for (const it of allItems) {
    qtyByProductId.set(it.productId, (qtyByProductId.get(it.productId) || 0) + it.quantity);
  }

  try {
    await withTimeout(
      runTransaction(db, async (tx) => {
        const prodSnaps = await Promise.all(
          uniqueProductIds.map((pid) => tx.get(doc(db, COLLECTIONS.PRODUCTS, pid)))
        );

        const stockUpdates: Array<{
          ref: ReturnType<typeof doc>;
          nextStock: number;
          nextSales: number;
          currentAvailable: boolean;
          nextAvailable: boolean;
        }> = [];

        for (let i = 0; i < uniqueProductIds.length; i++) {
          const pid = uniqueProductIds[i];
          const snap = prodSnaps[i];
          const qtyNeeded = qtyByProductId.get(pid) || 0;
          if (!snap.exists()) {
            throw new Error('Uno de los productos ya no existe en el catálogo.');
          }
          const pData = snap.data() as Record<string, unknown>;
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          if (currentStock < qtyNeeded) {
            throw new Error(
              `Stock insuficiente para "${String(pData.nombre || 'producto')}". Disponible: ${currentStock}, solicitado: ${qtyNeeded}.`
            );
          }
          const nextStock = currentStock - qtyNeeded;
          const currentSales = Math.max(0, Math.floor(Number(pData.ventas_totales || 0)));
          const currentAvailable = pData.disponible !== false;
          stockUpdates.push({
            ref: doc(db, COLLECTIONS.PRODUCTS, pid),
            nextStock,
            nextSales: currentSales + qtyNeeded,
            currentAvailable,
            nextAvailable: nextStock > 0 ? currentAvailable : false,
          });
        }

        for (const s of preparedSales) {
          tx.set(s.ref, s.docPayload);
        }
        for (const u of stockUpdates) {
          tx.update(u.ref, {
            stock: u.nextStock,
            ventas_totales: u.nextSales,
            ...(u.nextAvailable !== u.currentAvailable ? { disponible: u.nextAvailable } : {}),
            updated_at: serverTimestamp(),
          });
        }
      }),
      'registrar pedido fiado confirmado y descontar inventario',
      25000
    );
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.CREATE,
        `${COLLECTIONS.DESPENSA_SALES}+${COLLECTIONS.PRODUCTS}`
      );
    }
    throw err;
  }

  const createdRecords = preparedSales.map((s) => s.record);

  await Promise.allSettled([
    ...createdRecords.map((rec) =>
      sendNotification({
        targetUid: rec.merchantId,
        targetRole: 'vendedor',
        eventKey: 'pedido_confirmado',
        title: `Nuevo pedido Fiado confirmado — ${rec.customerName}`,
        body: `Total $${rec.totalUsd.toFixed(2)} (${rec.totalItemsCount} uds, stock descontado). Revisa Almacén / Despensa → Fiados para llevarlo a ${rec.deliveryAddress || 'su domicilio'}.`,
        linkModule: 'comercios',
        referenceId: rec.id,
      })
    ),
    writeAuditLog({
      actorName: cleanCustomerName,
      actorRole: 'comprador',
      action: 'COMPRA_FIADO_CONFIRMADA_STOCK_DESCONTADO',
      targetType: 'ventas_despensa',
      targetId: createdRecords.map((r) => r.id).join(','),
      details: `${createdRecords.length} tienda(s) · Entrega en ${cleanAddress} · Stock descontado inmediatamente`,
    }),
  ]);

  return { records: createdRecords };
}

export async function confirmBuyerFiadoRequest(
  sale: DespensaSaleRecord,
  buyer: BuyerAccount
): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== buyer.id || sale.buyerUid !== buyer.id) {
    throw new Error('Debes iniciar sesión como el comprador titular de esta solicitud.');
  }

  const saleRef = doc(db, COLLECTIONS.DESPENSA_SALES, sale.id);
  try {
    await runTransaction(db, async (tx) => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) throw new Error('La solicitud de fiado ya no existe.');
      const saleData = saleSnap.data() as Record<string, unknown>;
      if (Boolean(saleData.comprador_confirmado)) return;

      const mapped = mapDespensaSaleDoc(saleSnap.id, saleData);
      const alreadyDeducted = Boolean(saleData.stock_descontado);
      const prodSnapshots = alreadyDeducted
        ? []
        : await Promise.all(mapped.items.map((item) => tx.get(doc(db, COLLECTIONS.PRODUCTS, item.productId))));

      const updates: Array<{
        ref: ReturnType<typeof doc>;
        nextStock: number;
        nextSales: number;
        nextAvailable: boolean;
      }> = [];

      if (!alreadyDeducted) {
        for (let i = 0; i < mapped.items.length; i++) {
          const item = mapped.items[i];
          const snap = prodSnapshots[i];
          if (!snap.exists()) {
            throw new Error(`El producto "${item.name}" ya no existe en el catálogo.`);
          }
          const pData = snap.data() as Record<string, unknown>;
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          if (currentStock < item.quantity) {
            throw new Error(`Stock insuficiente para "${item.name}" (${currentStock} disponible).`);
          }
          const nextStock = currentStock - item.quantity;
          const currentSales = Math.max(0, Math.floor(Number(pData.ventas_totales || 0)));
          updates.push({
            ref: doc(db, COLLECTIONS.PRODUCTS, item.productId),
            nextStock,
            nextSales: currentSales + item.quantity,
            nextAvailable: nextStock > 0 ? pData.disponible !== false : false,
          });
        }
      }

      tx.update(saleRef, {
        comprador_confirmado: true,
        comprador_confirmado_at: serverTimestamp(),
        stock_descontado: true,
        estado: 'fiado_pendiente',
        updated_at: serverTimestamp(),
      });

      for (const u of updates) {
        tx.update(u.ref, {
          stock: u.nextStock,
          ventas_totales: u.nextSales,
          disponible: u.nextAvailable,
          updated_at: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.DESPENSA_SALES}/${sale.id}`);
    }
    throw err;
  }

  await sendNotification({
    targetUid: sale.merchantId,
    targetRole: 'vendedor',
    eventKey: 'pedido_confirmado',
    title: `Fiado confirmado por ${buyer.fullName}`,
    body: `${buyer.fullName} confirmó la solicitud de fiado (#${sale.id.slice(0, 6)}). El inventario fue descontado.`,
    linkModule: 'comercios',
    referenceId: sale.id,
  });
}

export async function confirmSellerFiadoAndDeductStock(sale: DespensaSaleRecord): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== sale.merchantId) {
    throw new Error('Debes iniciar sesión como dueño del comercio para confirmar este fiado.');
  }

  const saleRef = doc(db, COLLECTIONS.DESPENSA_SALES, sale.id);
  try {
    await runTransaction(db, async (tx) => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) throw new Error('El registro de fiado no existe.');
      const saleData = saleSnap.data() as Record<string, unknown>;
      if (Boolean(saleData.stock_descontado)) return;

      const mapped = mapDespensaSaleDoc(saleSnap.id, saleData);
      const prodSnapshots = await Promise.all(
        mapped.items.map((item) => tx.get(doc(db, COLLECTIONS.PRODUCTS, item.productId)))
      );

      for (let i = 0; i < mapped.items.length; i++) {
        const item = mapped.items[i];
        const snap = prodSnapshots[i];
        if (!snap.exists()) {
          throw new Error(`El producto "${item.name}" ya no existe en el catálogo.`);
        }
        const pData = snap.data() as Record<string, unknown>;
        if (String(pData.vendedor_uid || '') !== user.uid) continue;
        const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
        if (currentStock < item.quantity) {
          throw new Error(`Stock insuficiente para "${item.name}" (${currentStock} disponible).`);
        }
      }

      tx.update(saleRef, {
        vendedor_confirmado: true,
        vendedor_confirmado_at: serverTimestamp(),
        stock_descontado: true,
        estado: 'fiado_pendiente',
        updated_at: serverTimestamp(),
      });

      for (let i = 0; i < mapped.items.length; i++) {
        const item = mapped.items[i];
        const snap = prodSnapshots[i];
        if (!snap.exists()) continue;
        const pData = snap.data() as Record<string, unknown>;
        if (String(pData.vendedor_uid || '') !== user.uid) continue;
        const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
        const currentSales = Math.max(0, Math.floor(Number(pData.ventas_totales || 0)));
        const nextStock = Math.max(0, currentStock - item.quantity);
        tx.update(doc(db, COLLECTIONS.PRODUCTS, item.productId), {
          stock: nextStock,
          ventas_totales: currentSales + item.quantity,
          disponible: nextStock > 0 ? pData.disponible !== false : false,
          updated_at: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.DESPENSA_SALES}/${sale.id}`);
    }
    throw err;
  }

  for (const item of sale.items) {
    try {
      const pSnap = await getDoc(doc(db, COLLECTIONS.PRODUCTS, item.productId));
      if (!pSnap.exists()) continue;
      const pData = pSnap.data() as Record<string, unknown>;
      const remStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
      const minStock =
        typeof pData.alerta_stock_minimo === 'number' ? Math.max(0, Math.floor(pData.alerta_stock_minimo)) : 5;
      if (remStock <= minStock) {
        void sendNotification({
          targetUid: sale.merchantId,
          targetRole: 'vendedor',
          eventKey: 'alerta_stock',
          title: `Stock bajo: ${item.name}`,
          body: `Quedan ${remStock} unidad(es) de "${item.name}" después de confirmar el pedido fiado.`,
          linkModule: 'comercios',
          referenceId: item.productId,
        });
      }
    } catch {
      // ignore non-critical alert error
    }
  }

  if (sale.buyerUid) {
    void sendNotification({
      targetUid: sale.buyerUid,
      targetRole: 'comprador',
      eventKey: 'pedido_confirmado',
      title: `Fiado aprobado por ${sale.storeName}`,
      body: `${sale.storeName} confirmó tu pedido fiado (#${sale.id.slice(0, 6)}) por $${sale.totalUsd.toFixed(2)}.`,
      linkModule: 'compradores',
      referenceId: sale.id,
    });
  }
}

export async function updateDespensaDeliveryStatus(
  sale: DespensaSaleRecord,
  nextStatus: 'en_camino' | 'entregado',
  deliveryProof?: DeliveryProofPayload
): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== sale.merchantId) {
    throw new Error('Debes iniciar sesión como dueño del comercio para actualizar el despacho.');
  }
  if (!sale.requiresDelivery) {
    throw new Error('Este registro no requiere entrega a domicilio.');
  }

  const deliveredAt = new Date().toISOString();
  const cleanProofUrl = (deliveryProof?.url || '').trim();
  const cleanProofNotes = (deliveryProof?.notes || '').trim().slice(0, 400);
  const proofType: DeliveryProofMediaType = deliveryProof?.mediaType === 'video' ? 'video' : 'image';

  const updates: Record<string, unknown> = {
    entrega_estado: nextStatus,
    updated_at: serverTimestamp(),
  };

  if (nextStatus === 'entregado') {
    if (cleanProofUrl.length < 5) {
      throw new Error('Debes capturar una foto o adjuntar una imagen/video obligatorio antes de confirmar la entrega.');
    }
    updates.evidencia_entrega_url = cleanProofUrl;
    updates.evidencia_entrega_tipo = proofType;
    updates.evidencia_entrega_at = deliveredAt;
    if (cleanProofNotes) {
      updates.evidencia_entrega_notas = cleanProofNotes;
    }
  }

  try {
    await updateDoc(doc(db, COLLECTIONS.DESPENSA_SALES, sale.id), updates);
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.DESPENSA_SALES}/${sale.id}`);
    }
    throw err;
  }

  if (nextStatus === 'entregado') {
    const buyerNameSafe = (sale.customerName || '').trim().slice(0, 120);
    const storeNameSafe = (sale.storeName || '').trim().slice(0, 120);
    const addressSafe = (sale.deliveryAddress || '').trim().slice(0, 300);
    try {
      await setDoc(doc(db, COLLECTIONS.DELIVERY_PROOFS, `fiado_${sale.id}`), {
        tipo_origen: 'fiado_despensa',
        referencia_id: sale.id,
        vendedor_uid: sale.merchantId,
        nombre_tienda: storeNameSafe.length >= 1 ? storeNameSafe : 'Tienda AlExpressVE',
        ...(sale.buyerUid ? { comprador_uid: sale.buyerUid } : {}),
        nombre_comprador: buyerNameSafe.length >= 2 ? buyerNameSafe : 'Cliente Fiado',
        ...(sale.customerPhone ? { telefono_comprador: sale.customerPhone.slice(0, 30) } : {}),
        direccion_entrega: addressSafe.length >= 3 ? addressSafe : 'Entrega a domicilio (Fiado)',
        evidencia_url: cleanProofUrl,
        evidencia_tipo: proofType,
        ...(cleanProofNotes ? { notas: cleanProofNotes } : {}),
        total_usd: round2(sale.totalUsd || 0),
        revisada_admin: false,
        entregado_at: deliveredAt,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.CREATE, `${COLLECTIONS.DELIVERY_PROOFS}/fiado_${sale.id}`);
      }
      console.warn('No se pudo enviar evidencia de entrega fiado a administración:', err);
    }

    await writeAuditLog({
      actorName: storeNameSafe || 'Comercio',
      actorRole: 'vendedor',
      action: 'ENTREGA_FIADO_CONFIRMADA_CON_EVIDENCIA',
      targetType: 'ventas_despensa',
      targetId: sale.id,
      details: `Evidencia (${proofType === 'video' ? 'video' : 'foto'}) enviada a Administración · ${cleanProofNotes || 'Sin nota adicional'}`,
    });

    void notifyAdminsBroadcast({
      eventKey: 'pedido_entregado',
      title: `Evidencia de entrega Fiado: ${storeNameSafe || 'Tienda'}`,
      body: `Registro fiado #${sale.id.slice(0, 6)} entregado con ${proofType === 'video' ? 'video' : 'foto'} para revisión admin.`,
      referenceId: sale.id,
    });
  }

  if (sale.buyerUid) {
    await sendNotification({
      targetUid: sale.buyerUid,
      targetRole: 'comprador',
      eventKey: nextStatus === 'en_camino' ? 'pedido_en_camino' : 'pedido_entregado',
      title:
        nextStatus === 'en_camino'
          ? `${sale.storeName} salió a entregar tu pedido Fiado`
          : `${sale.storeName} entregó tu pedido Fiado en tu casa`,
      body:
        nextStatus === 'en_camino'
          ? `El vendedor va en camino hacia ${sale.deliveryAddress || 'tu dirección'} con tus productos.`
          : `Entrega marcada como completada en ${sale.deliveryAddress || 'tu dirección'} con evidencia enviada a Administración.`,
      linkModule: 'compradores',
      referenceId: sale.id,
    });
  }
}

function mapDeliveryProofDoc(id: string, d: Record<string, unknown>): DeliveryProofRecord {
  return {
    id,
    sourceType: d.tipo_origen === 'fiado_despensa' ? 'fiado_despensa' : 'subpedido',
    referenceId: String(d.referencia_id || id),
    masterPurchaseId: typeof d.compra_general_id === 'string' && d.compra_general_id ? d.compra_general_id : undefined,
    merchantId: String(d.vendedor_uid || ''),
    storeName: String(d.nombre_tienda || ''),
    storeSlug: typeof d.slug_tienda === 'string' && d.slug_tienda ? d.slug_tienda : undefined,
    buyerUid: typeof d.comprador_uid === 'string' && d.comprador_uid ? d.comprador_uid : undefined,
    buyerName: String(d.nombre_comprador || ''),
    buyerPhone: typeof d.telefono_comprador === 'string' && d.telefono_comprador ? d.telefono_comprador : undefined,
    deliveryAddress: String(d.direccion_entrega || ''),
    mediaUrl: String(d.evidencia_url || ''),
    mediaType: d.evidencia_tipo === 'video' ? 'video' : 'image',
    notes: typeof d.notas === 'string' && d.notas ? d.notas : undefined,
    totalUsd: typeof d.total_usd === 'number' ? round2(d.total_usd) : undefined,
    adminReviewed: Boolean(d.revisada_admin),
    reviewedByUid: typeof d.revisada_por_uid === 'string' && d.revisada_por_uid ? d.revisada_por_uid : undefined,
    reviewedByName: typeof d.revisada_por_nombre === 'string' && d.revisada_por_nombre ? d.revisada_por_nombre : undefined,
    reviewedAt: typeof d.revisada_at === 'string' && d.revisada_at ? d.revisada_at : undefined,
    deliveredAt: String(d.entregado_at || toIsoDate(d.created_at)),
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export function subscribeDeliveryProofsForAdmin(
  cb: (proofs: DeliveryProofRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.DELIVERY_PROOFS),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapDeliveryProofDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.deliveredAt.localeCompare(a.deliveredAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.DELIVERY_PROOFS, onError)
  );
}

export async function adminMarkDeliveryProofReviewed(
  proof: DeliveryProofRecord,
  admin: { uid: string; name: string }
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, COLLECTIONS.DELIVERY_PROOFS, proof.id), {
      revisada_admin: true,
      revisada_por_uid: admin.uid,
      revisada_por_nombre: admin.name.trim().slice(0, 120) || 'Admin',
      revisada_at: nowIso,
      updated_at: serverTimestamp(),
    });
    if (proof.sourceType === 'subpedido' && proof.referenceId) {
      batch.update(doc(db, COLLECTIONS.SUBORDERS, proof.referenceId), {
        estado_liquidacion: 'Disponible para transferencia',
        archivado: true,
        updated_at: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.DELIVERY_PROOFS}/${proof.id}`);
    }
    throw err;
  }

  if (proof.sourceType === 'subpedido' && proof.merchantId) {
    void sendNotification({
      targetUid: proof.merchantId,
      targetRole: 'vendedor',
      eventKey: 'pedido_entregado',
      title: 'Evidencia aprobada · Saldo disponible',
      body: `Administración aprobó la evidencia del pedido #${proof.referenceId.slice(0, 8)}. El saldo pasó a "Disponible para transferencia".`,
      linkModule: 'comercios',
      referenceId: proof.referenceId,
    });
  }

  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: proof.sourceType === 'subpedido' ? 'EVIDENCIA_ENTREGA_APROBADA_Y_SALDO_LIBERADO' : 'EVIDENCIA_ENTREGA_REVISADA',
    targetType: proof.sourceType,
    targetId: proof.referenceId,
    details:
      proof.sourceType === 'subpedido'
        ? `Evidencia de ${proof.storeName} aprobada por Administración; liquidación habilitada como Disponible para transferencia`
        : `Evidencia de ${proof.storeName} revisada por Administración`,
  });
}

export async function verifyDespensaSalePayment(
  sale: DespensaSaleRecord,
  options?: { paymentMethodNote?: string; notes?: string }
): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== sale.merchantId) {
    throw new Error('Debes iniciar sesión como dueño del comercio para verificar el pago.');
  }

  const saleRef = doc(db, COLLECTIONS.DESPENSA_SALES, sale.id);
  const cleanMethodNote = (options?.paymentMethodNote || sale.paymentMethodNote || '').trim().slice(0, 80);
  const cleanNotes = (options?.notes || sale.notes || '').trim().slice(0, 400);

  try {
    await runTransaction(db, async (tx) => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) {
        throw new Error('El registro de Despensa no existe.');
      }
      const saleData = saleSnap.data() as Record<string, unknown>;
      if (Boolean(saleData.pago_verificado)) {
        throw new Error('Este pago ya fue verificado previamente.');
      }

      const mapped = mapDespensaSaleDoc(saleSnap.id, saleData);
      const alreadyDeducted = Boolean(saleData.stock_descontado);
      const prodSnapshots = alreadyDeducted
        ? []
        : await Promise.all(mapped.items.map((item) => tx.get(doc(db, COLLECTIONS.PRODUCTS, item.productId))));

      if (!alreadyDeducted) {
        for (let i = 0; i < mapped.items.length; i++) {
          const item = mapped.items[i];
          const snap = prodSnapshots[i];
          if (!snap.exists()) {
            throw new Error(`El producto "${item.name}" ya no existe en el catálogo.`);
          }
          const pData = snap.data() as Record<string, unknown>;
          if (String(pData.vendedor_uid || '') !== user.uid) continue;
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          if (currentStock < item.quantity) {
            throw new Error(
              `Stock insuficiente para "${item.name}". Disponible: ${currentStock}, requerido: ${item.quantity}.`
            );
          }
        }
      }

      tx.update(saleRef, {
        pago_verificado: true,
        stock_descontado: true,
        estado: 'pagado_verificado',
        ...(cleanMethodNote ? { metodo_pago_detalle: cleanMethodNote } : {}),
        ...(cleanNotes ? { notas: cleanNotes } : {}),
        verificado_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });

      if (!alreadyDeducted) {
        for (let i = 0; i < mapped.items.length; i++) {
          const item = mapped.items[i];
          const snap = prodSnapshots[i];
          if (!snap.exists()) continue;
          const pData = snap.data() as Record<string, unknown>;
          if (String(pData.vendedor_uid || '') !== user.uid) continue;
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          const currentSales = Math.max(0, Math.floor(Number(pData.ventas_totales || 0)));
          const nextStock = Math.max(0, currentStock - item.quantity);
          tx.update(doc(db, COLLECTIONS.PRODUCTS, item.productId), {
            stock: nextStock,
            ventas_totales: currentSales + item.quantity,
            disponible: nextStock > 0 ? pData.disponible !== false : false,
            updated_at: serverTimestamp(),
          });
        }
      }
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `${COLLECTIONS.DESPENSA_SALES}/${sale.id}`);
    }
    throw err;
  }
}

export async function deleteUnverifiedDespensaSale(saleId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');

  const saleRef = doc(db, COLLECTIONS.DESPENSA_SALES, saleId);
  try {
    await runTransaction(db, async (tx) => {
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) return;
      const saleData = saleSnap.data() as Record<string, unknown>;
      if (Boolean(saleData.pago_verificado)) {
        throw new Error('No puedes eliminar un registro con pago ya verificado.');
      }

      const mapped = mapDespensaSaleDoc(saleSnap.id, saleData);
      const shouldRestoreStock = Boolean(saleData.stock_descontado) && String(saleData.vendedor_uid || '') === user.uid;
      const prodSnapshots = shouldRestoreStock
        ? await Promise.all(mapped.items.map((item) => tx.get(doc(db, COLLECTIONS.PRODUCTS, item.productId))))
        : [];

      if (shouldRestoreStock) {
        for (let i = 0; i < mapped.items.length; i++) {
          const item = mapped.items[i];
          const snap = prodSnapshots[i];
          if (!snap.exists()) continue;
          const pData = snap.data() as Record<string, unknown>;
          if (String(pData.vendedor_uid || '') !== user.uid) continue;
          const currentStock = Math.max(0, Math.floor(Number(pData.stock || 0)));
          const currentSales = Math.max(0, Math.floor(Number(pData.ventas_totales || 0)));
          const nextStock = currentStock + item.quantity;
          tx.update(doc(db, COLLECTIONS.PRODUCTS, item.productId), {
            stock: nextStock,
            ventas_totales: Math.max(0, currentSales - item.quantity),
            disponible: pData.bloqueado_admin ? false : true,
            updated_at: serverTimestamp(),
          });
        }
      }

      tx.delete(saleRef);
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.DELETE, `${COLLECTIONS.DESPENSA_SALES}/${saleId}`);
    }
    throw err;
  }
}

export const CONFIG_PLATFORM_DOC_ID = 'plataforma';
export const CONFIG_LOCAL_AI_DOC_ID = 'ia_local';
export const CONFIG_API_KEYS_SUBCOLLECTION = 'API Keys';

export const AI_PROVIDER_IDS: ExternalAiProviderId[] = [
  'groq',
  'gemini',
  'openrouter',
  'mistral',
  'cerebras',
];

export const AI_PROVIDER_DEFAULT_LABELS: Record<AiProviderId, string> = {
  ia_local: 'IA Local AlExpressVE (Base de Datos Firestore · Sin APIs)',
  groq: 'API de Groq IA (Respaldo #1)',
  gemini: 'API de Gemini AI (Respaldo #2)',
  openrouter: 'API de OpenRouter',
  mistral: 'API de Mistral AI',
  cerebras: 'API de Cerebras',
};

function isExternalAiProviderId(id: PlatformApiKeyId): id is ExternalAiProviderId {
  return (AI_PROVIDER_IDS as string[]).includes(id);
}

function buildDefaultPlatformApiKeyRecord(id: PlatformApiKeyId): PlatformApiKeyRecord {
  if (id === 'database') {
    return {
      id: 'database',
      provider: 'database',
      label: 'API de Base de Datos (Firestore / Firebase)',
      apiKey: FIREBASE_PUBLIC_CONFIG.apiKey,
      databaseId: FIREBASE_PUBLIC_CONFIG.firestoreDatabaseId,
      projectId: FIREBASE_PUBLIC_CONFIG.projectId,
      authDomain: FIREBASE_PUBLIC_CONFIG.authDomain,
      appId: FIREBASE_PUBLIC_CONFIG.appId,
      storageBucket: FIREBASE_PUBLIC_CONFIG.storageBucket,
      active: true,
      origin: 'firebase_config',
      existsInFirestore: false,
    };
  }
  if (id === 'ia_local') {
    return {
      id: 'ia_local',
      provider: 'ia_local',
      label: AI_PROVIDER_DEFAULT_LABELS.ia_local,
      apiKey: 'local-engine-v1',
      modo: 'local_sin_api',
      habilitadaPrincipal: false,
      probadaOk: false,
      ultimoTestResumen: '',
      ultimoTestAt: '',
      active: false,
      origin: 'admin_panel',
      existsInFirestore: false,
    };
  }
  if (isExternalAiProviderId(id)) {
    return {
      id,
      provider: id,
      label: AI_PROVIDER_DEFAULT_LABELS[id],
      apiKey: '',
      apiKeys: '',
      active: true,
      origin: 'admin_panel',
      existsInFirestore: false,
    };
  }
  const envMapsKey = ((import.meta.env?.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '').trim();
  return {
    id: 'google_maps',
    provider: 'google_maps',
    label: 'API de Google Maps',
    apiKey: envMapsKey && envMapsKey !== 'MY_GOOGLE_MAPS_API_KEY' ? envMapsKey : '',
    active: true,
    origin: envMapsKey && envMapsKey !== 'MY_GOOGLE_MAPS_API_KEY' ? 'server_env' : 'admin_panel',
    existsInFirestore: false,
  };
}

function mapPlatformApiKeyDoc(
  id: PlatformApiKeyId,
  data: Record<string, unknown> | undefined
): PlatformApiKeyRecord {
  const defaults = buildDefaultPlatformApiKeyRecord(id);
  if (!data) return defaults;
  return {
    id,
    provider: id,
    label: String(data.label || defaults.label),
    apiKey: String(data.api_key ?? defaults.apiKey),
    ...(typeof data.api_keys === 'string' || defaults.apiKeys !== undefined
      ? { apiKeys: String(data.api_keys ?? defaults.apiKeys ?? '') }
      : {}),
    ...(typeof data.database_id === 'string' || defaults.databaseId !== undefined
      ? { databaseId: String(data.database_id ?? defaults.databaseId ?? '') }
      : {}),
    ...(typeof data.project_id === 'string' || defaults.projectId !== undefined
      ? { projectId: String(data.project_id ?? defaults.projectId ?? '') }
      : {}),
    ...(typeof data.auth_domain === 'string' || defaults.authDomain !== undefined
      ? { authDomain: String(data.auth_domain ?? defaults.authDomain ?? '') }
      : {}),
    ...(typeof data.app_id === 'string' || defaults.appId !== undefined
      ? { appId: String(data.app_id ?? defaults.appId ?? '') }
      : {}),
    ...(typeof data.storage_bucket === 'string' || defaults.storageBucket !== undefined
      ? { storageBucket: String(data.storage_bucket ?? defaults.storageBucket ?? '') }
      : {}),
    ...(typeof data.modo === 'string' || defaults.modo !== undefined
      ? { modo: String(data.modo ?? defaults.modo ?? '') }
      : {}),
    ...(typeof data.habilitada_principal === 'boolean' || defaults.habilitadaPrincipal !== undefined
      ? { habilitadaPrincipal: Boolean(data.habilitada_principal ?? defaults.habilitadaPrincipal ?? false) }
      : {}),
    ...(typeof data.probada_ok === 'boolean' || defaults.probadaOk !== undefined
      ? { probadaOk: Boolean(data.probada_ok ?? defaults.probadaOk ?? false) }
      : {}),
    ...(typeof data.ultimo_test_resumen === 'string' || defaults.ultimoTestResumen !== undefined
      ? { ultimoTestResumen: String(data.ultimo_test_resumen ?? defaults.ultimoTestResumen ?? '') }
      : {}),
    ...(typeof data.ultimo_test_at === 'string' || defaults.ultimoTestAt !== undefined
      ? { ultimoTestAt: String(data.ultimo_test_at ?? defaults.ultimoTestAt ?? '') }
      : {}),
    active: data.activa !== false,
    origin:
      data.origen === 'firebase_config' || data.origen === 'server_env' ? data.origen : 'admin_panel',
    existsInFirestore: true,
    updatedAt: data.updated_at ? toIsoDate(data.updated_at) : undefined,
    updatedBy: typeof data.updated_by === 'string' ? data.updated_by : undefined,
  };
}

export async function loadAdminConfigApiKeys(): Promise<PlatformApiKeysBundle> {
  const baseCol = `${COLLECTIONS.CONFIG}/${CONFIG_PLATFORM_DOC_ID}/${CONFIG_API_KEYS_SUBCOLLECTION}`;
  const readKeyDoc = async (id: PlatformApiKeyId) => {
    try {
      const snap = await getDoc(
        doc(db, COLLECTIONS.CONFIG, CONFIG_PLATFORM_DOC_ID, CONFIG_API_KEYS_SUBCOLLECTION, id)
      );
      return snap.exists() ? mapPlatformApiKeyDoc(id, snap.data() as Record<string, unknown>) : mapPlatformApiKeyDoc(id, undefined);
    } catch (err) {
      if (isPermissionDenied(err)) {
        handleFirestoreError(err, OperationType.GET, `${baseCol}/${id}`);
      }
      return mapPlatformApiKeyDoc(id, undefined);
    }
  };

  const [
    database,
    iaLocalKeyDoc,
    iaLocalConfigSnap,
    groq,
    gemini,
    openrouter,
    mistral,
    cerebras,
    googleMaps,
    runtime,
  ] = await Promise.all([
    readKeyDoc('database'),
    readKeyDoc('ia_local'),
    getDoc(doc(db, COLLECTIONS.CONFIG, CONFIG_LOCAL_AI_DOC_ID)).catch(() => null),
    readKeyDoc('groq'),
    readKeyDoc('gemini'),
    readKeyDoc('openrouter'),
    readKeyDoc('mistral'),
    readKeyDoc('cerebras'),
    readKeyDoc('google_maps'),
    apiFetch<PlatformApiKeysRuntimeStatus>('/api/admin/api-keys/runtime-status').catch(() => undefined),
  ]);

  let iaLocal = iaLocalKeyDoc;
  if (iaLocalConfigSnap && iaLocalConfigSnap.exists()) {
    const cfgData = iaLocalConfigSnap.data() as Record<string, unknown>;
    if (!iaLocal.existsInFirestore) {
      iaLocal = {
        ...iaLocal,
        active: cfgData.activa === true,
        habilitadaPrincipal: cfgData.habilitada_principal === true,
        probadaOk: cfgData.probada_ok === true,
        ultimoTestResumen: typeof cfgData.ultimo_test_resumen === 'string' ? cfgData.ultimo_test_resumen : '',
        ultimoTestAt: typeof cfgData.ultimo_test_at === 'string' ? cfgData.ultimo_test_at : '',
        existsInFirestore: true,
      };
    }
  }

  if (!googleMaps.apiKey && runtime?.googleMapsConfigured) {
    const mapsCfg = await getMapsConfig().catch(() => ({ apiKey: '' }));
    if (mapsCfg.apiKey) {
      googleMaps.apiKey = mapsCfg.apiKey;
      googleMaps.origin = 'server_env';
    }
  }

  return {
    database,
    ia_local: iaLocal,
    groq,
    gemini,
    openrouter,
    mistral,
    cerebras,
    google_maps: googleMaps,
    runtime,
  };
}

export async function syncAdminApiKeysToBackend(): Promise<
  PlatformApiKeysRuntimeStatus & { ok: boolean; loadedFromFirestore: boolean }
> {
  return await apiFetch('/api/admin/api-keys/sync', { method: 'POST' });
}

export async function testLocalAiEngine(): Promise<LocalAiTestResult> {
  return await apiFetch<LocalAiTestResult>('/api/admin/local-ai/test', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function sendLocalAiConsoleMessage(
  message: string,
  history: Array<{ role: 'user' | 'assistant'; text: string }> = []
): Promise<LocalAiChatResponse> {
  return await apiFetch<LocalAiChatResponse>('/api/admin/local-ai/chat', {
    method: 'POST',
    body: JSON.stringify({ message, history }),
  });
}

export async function establishLocalAiPrimary(input: {
  enabled: boolean;
  testedSummary: string;
  testedAt: string;
}): Promise<{
  ok: boolean;
  localAi: LocalAiStateSummary;
  runtime?: PlatformApiKeysRuntimeStatus & { ok: boolean; loadedFromFirestore: boolean };
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión de administrador no activa.');

  const batch = writeBatch(db);
  const summarySafe = input.testedSummary.trim().slice(0, 400);
  const testedAtSafe = (input.testedAt || new Date().toISOString()).trim().slice(0, 60);

  batch.set(
    doc(db, COLLECTIONS.CONFIG, CONFIG_PLATFORM_DOC_ID),
    {
      api_keys_subcollection: CONFIG_API_KEYS_SUBCOLLECTION,
      ia_local_activa: input.enabled,
      updated_by: user.uid,
      updated_at: serverTimestamp(),
    },
    { merge: true }
  );

  batch.set(doc(db, COLLECTIONS.CONFIG, CONFIG_LOCAL_AI_DOC_ID), {
    modo: 'local_sin_api',
    activa: input.enabled,
    habilitada_principal: input.enabled,
    probada_ok: true,
    ultimo_test_resumen: summarySafe,
    ultimo_test_at: testedAtSafe,
    updated_by: user.uid,
    updated_at: serverTimestamp(),
  });

  batch.set(
    doc(db, COLLECTIONS.CONFIG, CONFIG_PLATFORM_DOC_ID, CONFIG_API_KEYS_SUBCOLLECTION, 'ia_local'),
    {
      provider: 'ia_local',
      label: AI_PROVIDER_DEFAULT_LABELS.ia_local,
      api_key: 'local-engine-v1',
      modo: 'local_sin_api',
      activa: input.enabled,
      habilitada_principal: input.enabled,
      probada_ok: true,
      ultimo_test_resumen: summarySafe,
      ultimo_test_at: testedAtSafe,
      origen: 'admin_panel',
      updated_by: user.uid,
      updated_at: serverTimestamp(),
    }
  );

  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.WRITE, `${COLLECTIONS.CONFIG}/${CONFIG_LOCAL_AI_DOC_ID}`);
    }
    throw err;
  }

  return await apiFetch('/api/admin/local-ai/establish', {
    method: 'POST',
    body: JSON.stringify({
      enabled: input.enabled,
      testedOk: true,
      testedSummary: summarySafe,
      testedAt: testedAtSafe,
    }),
  });
}

export interface AiProviderSaveInput {
  apiKey: string;
  apiKeys: string;
  active: boolean;
}

export async function saveAdminConfigApiKeys(input: {
  databaseApiKey: string;
  databaseId: string;
  projectId: string;
  authDomain: string;
  appId: string;
  storageBucket: string;
  databaseActive: boolean;
  aiProviders: Record<ExternalAiProviderId, AiProviderSaveInput>;
  googleMapsApiKey: string;
  googleMapsActive: boolean;
}): Promise<{
  runtime?: PlatformApiKeysRuntimeStatus & { ok: boolean; loadedFromFirestore: boolean };
  syncError?: string;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión de administrador no activa.');

  const batch = writeBatch(db);
  const platformDocRef = doc(db, COLLECTIONS.CONFIG, CONFIG_PLATFORM_DOC_ID);
  batch.set(
    platformDocRef,
    {
      api_keys_subcollection: CONFIG_API_KEYS_SUBCOLLECTION,
      updated_by: user.uid,
      updated_at: serverTimestamp(),
    },
    { merge: true }
  );

  batch.set(
    doc(db, COLLECTIONS.CONFIG, CONFIG_PLATFORM_DOC_ID, CONFIG_API_KEYS_SUBCOLLECTION, 'database'),
    {
      provider: 'database',
      label: 'API de Base de Datos (Firestore / Firebase)',
      api_key: input.databaseApiKey.trim().slice(0, 2000),
      database_id: input.databaseId.trim().slice(0, 160),
      project_id: input.projectId.trim().slice(0, 120),
      auth_domain: input.authDomain.trim().slice(0, 160),
      app_id: input.appId.trim().slice(0, 160),
      storage_bucket: input.storageBucket.trim().slice(0, 160),
      activa: Boolean(input.databaseActive),
      origen: 'firebase_config',
      updated_by: user.uid,
      updated_at: serverTimestamp(),
    }
  );

  for (const providerId of AI_PROVIDER_IDS) {
    const entry = input.aiProviders[providerId] || { apiKey: '', apiKeys: '', active: true };
    const docData: Record<string, unknown> = {
      provider: providerId,
      label: AI_PROVIDER_DEFAULT_LABELS[providerId],
      api_key: entry.apiKey.trim().slice(0, 2000),
      api_keys: entry.apiKeys.trim().slice(0, 4000),
      activa: Boolean(entry.active),
      origen: 'admin_panel',
      updated_by: user.uid,
      updated_at: serverTimestamp(),
    };
    batch.set(
      doc(db, COLLECTIONS.CONFIG, CONFIG_PLATFORM_DOC_ID, CONFIG_API_KEYS_SUBCOLLECTION, providerId),
      docData
    );
  }

  batch.set(
    doc(db, COLLECTIONS.CONFIG, CONFIG_PLATFORM_DOC_ID, CONFIG_API_KEYS_SUBCOLLECTION, 'google_maps'),
    {
      provider: 'google_maps',
      label: 'API de Google Maps',
      api_key: input.googleMapsApiKey.trim().slice(0, 2000),
      activa: Boolean(input.googleMapsActive),
      origen: 'admin_panel',
      updated_by: user.uid,
      updated_at: serverTimestamp(),
    }
  );

  try {
    await batch.commit();
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.WRITE,
        `${COLLECTIONS.CONFIG}/${CONFIG_PLATFORM_DOC_ID}/${CONFIG_API_KEYS_SUBCOLLECTION}`
      );
    }
    throw err;
  }

  try {
    const runtime = await syncAdminApiKeysToBackend();
    return { runtime };
  } catch (err) {
    return {
      syncError: err instanceof Error ? err.message : 'Guardado en Firestore, pero el servidor no respondió al sincronizar.',
    };
  }
}

export function buildStoreChatId(buyerUid: string, merchantId: string): string {
  return `${buyerUid.trim()}__${merchantId.trim()}`;
}

function mapStoreChatThread(id: string, x: Record<string, unknown>): StoreChatThread {
  return {
    id,
    buyerUid: String(x.comprador_uid || ''),
    buyerName: String(x.comprador_nombre || 'Cliente'),
    merchantId: String(x.vendedor_uid || ''),
    storeSlug: String(x.slug_tienda || ''),
    storeName: String(x.nombre_tienda || 'Tienda'),
    storeLogoUrl: typeof x.logo_tienda === 'string' && x.logo_tienda ? x.logo_tienda : undefined,
    lastMessage: String(x.ultimo_mensaje || ''),
    lastSenderUid: String(x.ultimo_remitente_uid || ''),
    lastSenderRole: x.ultimo_remitente_rol === 'vendedor' ? 'vendedor' : 'comprador',
    unreadMerchant: Math.max(0, Math.floor(Number(x.no_leidos_comercio || 0))),
    unreadBuyer: Math.max(0, Math.floor(Number(x.no_leidos_comprador || 0))),
    createdAt: toIsoDate(x.created_at),
    updatedAt: toIsoDate(x.updated_at),
  };
}

function mapStoreChatMessage(id: string, chatId: string, x: Record<string, unknown>): StoreChatMessage {
  return {
    id,
    chatId: String(x.chat_id || chatId),
    buyerUid: String(x.comprador_uid || ''),
    merchantId: String(x.vendedor_uid || ''),
    senderUid: String(x.remitente_uid || ''),
    senderRole: x.remitente_rol === 'vendedor' ? 'vendedor' : 'comprador',
    senderName: String(x.remitente_nombre || 'Usuario'),
    text: String(x.texto || ''),
    createdAt: toIsoDate(x.created_at),
  };
}

export function subscribeBuyerStoreChats(
  buyerUid: string,
  cb: (threads: StoreChatThread[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.STORE_CHATS), where('comprador_uid', '==', buyerUid));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapStoreChatThread(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.STORE_CHATS, onError, buyerUid)
  );
}

export function subscribeMerchantStoreChats(
  merchantId: string,
  cb: (threads: StoreChatThread[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.STORE_CHATS), where('vendedor_uid', '==', merchantId));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapStoreChatThread(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.STORE_CHATS, onError, merchantId)
  );
}

export function subscribeStoreChatMessages(
  chatId: string,
  cb: (messages: StoreChatMessage[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.STORE_CHATS, chatId, COLLECTIONS.STORE_CHAT_MESSAGES),
    (snap) => {
      cb(
        snap.docs
          .map((d) => mapStoreChatMessage(d.id, chatId, d.data() as Record<string, unknown>))
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      );
    },
    (err) =>
      forwardSnapshotError(
        err,
        `${COLLECTIONS.STORE_CHATS}/${chatId}/${COLLECTIONS.STORE_CHAT_MESSAGES}`,
        onError
      )
  );
}

export async function markStoreChatRead(
  chatId: string,
  viewerRole: 'comprador' | 'vendedor'
): Promise<void> {
  if (!auth.currentUser || !chatId) return;
  const chatRef = doc(db, COLLECTIONS.STORE_CHATS, chatId);
  try {
    await updateDoc(chatRef, {
      ...(viewerRole === 'comprador'
        ? { no_leidos_comprador: 0 }
        : { no_leidos_comercio: 0 }),
      updated_at: serverTimestamp(),
    });
  } catch {
    // Non-blocking read receipt sync
  }
}

export async function sendStoreChatMessage(payload: {
  buyerUid: string;
  buyerName: string;
  merchantId: string;
  storeSlug: string;
  storeName: string;
  storeLogoUrl?: string;
  senderRole: 'comprador' | 'vendedor';
  senderName: string;
  text: string;
}): Promise<{ chatId: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Debes iniciar sesión para enviar mensajes.');
  const expectedSender = payload.senderRole === 'comprador' ? payload.buyerUid : payload.merchantId;
  if (user.uid !== expectedSender) {
    throw new Error('Tu sesión actual no corresponde con el remitente de este chat.');
  }

  const cleanText = payload.text.trim().slice(0, 1500);
  if (!cleanText) {
    throw new Error('Escribe un mensaje antes de enviar.');
  }
  const cleanSlug = payload.storeSlug.trim().toLowerCase();
  if (!cleanSlug) {
    throw new Error('No pudimos identificar la tienda destinataria.');
  }

  const chatId = buildStoreChatId(payload.buyerUid, payload.merchantId);
  const chatRef = doc(db, COLLECTIONS.STORE_CHATS, chatId);
  const msgRef = doc(collection(db, COLLECTIONS.STORE_CHATS, chatId, COLLECTIONS.STORE_CHAT_MESSAGES));

  const safeBuyerName = (payload.buyerName || 'Cliente').trim().slice(0, 120) || 'Cliente';
  const safeStoreName = (payload.storeName || 'Tienda').trim().slice(0, 120) || 'Tienda';
  const safeSenderName = (payload.senderName || safeBuyerName).trim().slice(0, 120) || 'Usuario';
  const safeLogo =
    typeof payload.storeLogoUrl === 'string' &&
    payload.storeLogoUrl.trim().length > 0 &&
    payload.storeLogoUrl.trim().length <= 500000
      ? payload.storeLogoUrl.trim()
      : undefined;
  const previewText = cleanText.slice(0, 400);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(chatRef);
      if (!snap.exists()) {
        if (payload.senderRole !== 'comprador') {
          throw new Error('Solo el comprador puede iniciar un nuevo chat con la tienda.');
        }
        tx.set(chatRef, {
          chat_id: chatId,
          comprador_uid: payload.buyerUid,
          comprador_nombre: safeBuyerName,
          vendedor_uid: payload.merchantId,
          slug_tienda: cleanSlug,
          nombre_tienda: safeStoreName,
          ...(safeLogo ? { logo_tienda: safeLogo } : {}),
          ultimo_mensaje: previewText,
          ultimo_remitente_uid: user.uid,
          ultimo_remitente_rol: 'comprador',
          no_leidos_comercio: 1,
          no_leidos_comprador: 0,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        });
      } else {
        const existing = snap.data() as Record<string, unknown>;
        const prevMerchantUnread = Math.max(0, Math.floor(Number(existing.no_leidos_comercio || 0)));
        const prevBuyerUnread = Math.max(0, Math.floor(Number(existing.no_leidos_comprador || 0)));
        tx.update(chatRef, {
          comprador_nombre: safeBuyerName,
          nombre_tienda: safeStoreName,
          ...(safeLogo ? { logo_tienda: safeLogo } : {}),
          ultimo_mensaje: previewText,
          ultimo_remitente_uid: user.uid,
          ultimo_remitente_rol: payload.senderRole,
          no_leidos_comercio:
            payload.senderRole === 'comprador' ? Math.min(10000, prevMerchantUnread + 1) : 0,
          no_leidos_comprador:
            payload.senderRole === 'vendedor' ? Math.min(10000, prevBuyerUnread + 1) : 0,
          updated_at: serverTimestamp(),
        });
      }

      tx.set(msgRef, {
        chat_id: chatId,
        comprador_uid: payload.buyerUid,
        vendedor_uid: payload.merchantId,
        remitente_uid: user.uid,
        remitente_rol: payload.senderRole,
        remitente_nombre: safeSenderName,
        texto: cleanText,
        created_at: serverTimestamp(),
      });
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.WRITE, `${COLLECTIONS.STORE_CHATS}/${chatId}`);
    }
    throw new Error(mapFirebaseError(err));
  }

  // Non-blocking notification to recipient
  const targetUid = payload.senderRole === 'comprador' ? payload.merchantId : payload.buyerUid;
  const targetRole = payload.senderRole === 'comprador' ? 'vendedor' : 'comprador';
  const linkModule = payload.senderRole === 'comprador' ? 'comercios' : 'compradores';
  void sendNotification({
    targetUid,
    targetRole,
    eventKey: 'soporte_tickets',
    title:
      payload.senderRole === 'comprador'
        ? `Nuevo mensaje de ${safeBuyerName}`
        : `Respuesta de ${safeStoreName}`,
    body: previewText,
    linkModule,
    referenceId: chatId,
  });

  return { chatId };
}

export async function checkUserPinConfigured(uid: string): Promise<boolean> {
  await persistenceReady;
  const currentUser = auth.currentUser;
  const cleanUid = (uid || '').trim();
  if (!currentUser || !cleanUid || currentUser.uid !== cleanUid) {
    return false;
  }
  const ref = doc(db, COLLECTIONS.USER_SECURITY_PINS, cleanUid);
  try {
    const snap = await withTimeout(getDoc(ref), 'verificar estado del PIN de seguridad', 15000);
    if (!snap.exists()) return false;
    const data = snap.data() as Record<string, unknown>;
    return (
      typeof data.pin_hash === 'string' &&
      /^[0-9a-f]{64}$/.test(data.pin_hash) &&
      typeof data.pin_salt === 'string' &&
      /^[0-9a-f]{32}$/.test(data.pin_salt)
    );
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.GET, `${COLLECTIONS.USER_SECURITY_PINS}/${cleanUid}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function createOrUpdateUserPin(pin: string): Promise<void> {
  if (!isValidSixDigitPin(pin)) {
    throw new Error('El PIN de seguridad debe contener exactamente 6 dígitos numéricos.');
  }
  await persistenceReady;
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Tu sesión expiró. Inicia sesión nuevamente para establecer tu PIN.');
  }
  await user.getIdToken(true).catch(() => undefined);
  const uid = user.uid;
  const saltHex = generatePinSaltHex();
  const pinHash = hashUserPinCompat(pin, saltHex, uid);
  const ref = doc(db, COLLECTIONS.USER_SECURITY_PINS, uid);

  try {
    const existingSnap = await withTimeout(getDoc(ref), 'consultar registro PIN', 15000);
    if (existingSnap.exists()) {
      await withTimeout(
        updateDoc(ref, {
          uid,
          pin_hash: pinHash,
          pin_salt: saltHex,
          pin_version: 1,
          updated_at: serverTimestamp(),
        }),
        'actualizar PIN de seguridad',
        15000
      );
    } else {
      await withTimeout(
        setDoc(ref, {
          uid,
          pin_hash: pinHash,
          pin_salt: saltHex,
          pin_version: 1,
          created_at: serverTimestamp(),
          updated_at: serverTimestamp(),
        }),
        'guardar PIN de seguridad',
        15000
      );
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.WRITE, `${COLLECTIONS.USER_SECURITY_PINS}/${uid}`);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function verifyUserPin(pin: string): Promise<boolean> {
  if (!isValidSixDigitPin(pin)) {
    throw new Error('Ingresa los 6 dígitos de tu PIN.');
  }
  await persistenceReady;
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sesión no activa. Inicia sesión nuevamente.');
  }
  const uid = user.uid;
  const ref = doc(db, COLLECTIONS.USER_SECURITY_PINS, uid);

  try {
    const snap = await withTimeout(getDoc(ref), 'validar PIN de seguridad', 15000);
    if (!snap.exists()) {
      throw new Error('Esta cuenta aún no tiene un PIN de 6 dígitos configurado.');
    }
    const data = snap.data() as Record<string, unknown>;
    return verifyUserPinCompat(
      pin,
      typeof data.pin_salt === 'string' ? data.pin_salt : '',
      uid,
      typeof data.pin_hash === 'string' ? data.pin_hash : ''
    );
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.GET, `${COLLECTIONS.USER_SECURITY_PINS}/${uid}`);
    }
    if (err instanceof Error && err.message.includes('aún no tiene un PIN')) {
      throw err;
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function changeUserSecurityPin(payload: {
  currentPin: string;
  newPin: string;
}): Promise<void> {
  if (!isValidSixDigitPin(payload.currentPin)) {
    throw new Error('Ingresa tu PIN actual de 6 dígitos numéricos.');
  }
  if (!isValidSixDigitPin(payload.newPin)) {
    throw new Error('El nuevo PIN debe contener exactamente 6 dígitos numéricos.');
  }
  if (payload.currentPin === payload.newPin) {
    throw new Error('El nuevo PIN debe ser diferente al PIN actual.');
  }
  const ok = await verifyUserPin(payload.currentPin);
  if (!ok) {
    throw new Error('El PIN actual es incorrecto.');
  }
  await createOrUpdateUserPin(payload.newPin);
}

export async function verifyTurnstileCaptcha(token: string, action: string): Promise<void> {
  const cleanToken = (token || '').trim();
  if (!cleanToken || cleanToken.length < 10) {
    throw new Error('Completa la verificación CAPTCHA de Cloudflare antes de continuar.');
  }
  try {
    const res = await apiFetch<{ ok?: boolean; verified?: boolean; error?: string }>(
      '/api/security/verify-turnstile',
      {
        method: 'POST',
        body: JSON.stringify({
          token: cleanToken,
          'cf-turnstile-response': cleanToken,
          action,
        }),
      }
    );
    if (!res?.ok && !res?.verified) {
      throw new Error(
        res?.error || 'Verificación CAPTCHA rechazada. Completa el desafío nuevamente.'
      );
    }
  } catch (err) {
    const e = err as Error & { status?: number; isBackendOffline?: boolean };
    if (isStaticNoBackendHost() && e?.isBackendOffline && cleanToken.length >= 20) {
      return;
    }
    throw new Error(
      e?.message || 'No se pudo validar el CAPTCHA de Cloudflare. Intenta nuevamente.'
    );
  }
}

function mapPinRecoveryRequestDoc(id: string, d: Record<string, unknown>): PinRecoveryRequest {
  const statusRaw = String(d.estado || 'abierto');
  const status: PinRecoveryStatus =
    statusRaw === 'en_chat' ||
    statusRaw === 'codigos_enviados' ||
    statusRaw === 'verificado_cerrado' ||
    statusRaw === 'cerrado_admin'
      ? statusRaw
      : 'abierto';

  return {
    id,
    ownerUid: String(d.owner_uid || ''),
    ownerName: String(d.owner_nombre || 'Usuario'),
    ownerEmail: String(d.owner_email || ''),
    ownerPhone: String(d.owner_telefono || ''),
    ownerRole: String(d.owner_rol || 'Usuario'),
    status,
    codesConfigured: Boolean(d.codigos_configurados),
    codeSalt: typeof d.codigo_salt === 'string' ? d.codigo_salt : undefined,
    numeroHash: typeof d.codigo_numero_hash === 'string' ? d.codigo_numero_hash : undefined,
    correoHash: typeof d.codigo_correo_hash === 'string' ? d.codigo_correo_hash : undefined,
    configuredByUid:
      typeof d.codigos_configurados_por_uid === 'string' ? d.codigos_configurados_por_uid : undefined,
    configuredByName:
      typeof d.codigos_configurados_por_nombre === 'string'
        ? d.codigos_configurados_por_nombre
        : undefined,
    configuredAt:
      typeof d.codigos_configurados_at === 'string' ? d.codigos_configurados_at : undefined,
    verifiedAt: typeof d.verificado_at === 'string' ? d.verificado_at : undefined,
    closedAt: typeof d.cerrado_at === 'string' ? d.cerrado_at : undefined,
    lastMessage: typeof d.ultimo_mensaje === 'string' ? d.ultimo_mensaje : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export async function openOrGetPinRecoveryRequest(payload: {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  role?: string | null;
}): Promise<PinRecoveryRequest> {
  await persistenceReady;
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Debes mantener tu sesión iniciada para solicitar el restablecimiento del PIN.');
  }
  await user.getIdToken(true).catch(() => undefined);

  let resolvedPhone = (payload.phone || '').trim();
  let resolvedName = (payload.name || user.displayName || '').trim();
  if (!resolvedPhone || !resolvedName) {
    try {
      const buyerSnap = await withTimeout(
        getDoc(doc(db, COLLECTIONS.BUYERS, user.uid)),
        'consultar perfil comprador',
        8000
      );
      if (buyerSnap.exists()) {
        const bd = buyerSnap.data() as Record<string, unknown>;
        if (!resolvedPhone && typeof bd.telefono === 'string') resolvedPhone = bd.telefono;
        if (!resolvedName && typeof bd.nombre_completo === 'string') {
          resolvedName = bd.nombre_completo;
        }
      }
    } catch {
      // Ignore profile lookup errors
    }
  }
  if (!resolvedPhone || !resolvedName) {
    try {
      const merchantSnap = await withTimeout(
        getDoc(doc(db, COLLECTIONS.MERCHANTS, user.uid)),
        'consultar perfil comercio',
        8000
      );
      if (merchantSnap.exists()) {
        const md = merchantSnap.data() as Record<string, unknown>;
        if (!resolvedPhone && typeof md.telefono === 'string') resolvedPhone = md.telefono;
        if (!resolvedName && typeof md.nombre_tienda === 'string') resolvedName = md.nombre_tienda;
      }
    } catch {
      // Ignore profile lookup errors
    }
  }

  const cleanEmail = (payload.email || user.email || 'usuario@alexpressve.app').trim().slice(0, 160);
  const cleanName = (resolvedName || cleanEmail.split('@')[0] || 'Usuario').slice(0, 120);
  const cleanPhone = resolvedPhone.slice(0, 40);
  const cleanRole = (payload.role || 'Usuario').trim().slice(0, 40) || 'Usuario';

  try {
    const existingSnap = await withTimeout(
      getDocs(
        query(collection(db, COLLECTIONS.PIN_RECOVERY_REQUESTS), where('owner_uid', '==', user.uid))
      ),
      'consultar solicitudes PIN activas',
      15000
    );
    const activeDoc = existingSnap.docs
      .map((d) => mapPinRecoveryRequestDoc(d.id, d.data() as Record<string, unknown>))
      .filter((r) => r.status !== 'verificado_cerrado' && r.status !== 'cerrado_admin')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];

    if (activeDoc) {
      if (cleanPhone && !activeDoc.ownerPhone) {
        await updateDoc(doc(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, activeDoc.id), {
          owner_telefono: cleanPhone,
          updated_at: serverTimestamp(),
        }).catch(() => undefined);
        return { ...activeDoc, ownerPhone: cleanPhone };
      }
      return activeDoc;
    }

    const reqRef = doc(collection(db, COLLECTIONS.PIN_RECOVERY_REQUESTS));
    const welcomeText =
      'Chat iniciado con un administrador de AlExpressVE para recuperar tu PIN. El equipo enviará dos códigos de 4 dígitos (uno a tu número de WhatsApp y otro a tu correo electrónico).';

    await withTimeout(
      setDoc(reqRef, {
        owner_uid: user.uid,
        owner_nombre: cleanName,
        owner_email: cleanEmail,
        owner_telefono: cleanPhone,
        owner_rol: cleanRole,
        estado: 'abierto',
        codigos_configurados: false,
        ultimo_mensaje: welcomeText.slice(0, 380),
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      }),
      'crear chat de recuperación PIN',
      15000
    );

    await addDoc(collection(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, reqRef.id, COLLECTIONS.PIN_RECOVERY_MESSAGES), {
      request_id: reqRef.id,
      owner_uid: user.uid,
      remitente_uid: user.uid,
      remitente_rol: 'system',
      remitente_nombre: 'Sistema AlExpressVE',
      texto: welcomeText,
      created_at: serverTimestamp(),
    });

    void notifyAdminsBroadcast({
      eventKey: 'soporte_tickets',
      title: `Solicitud de recuperación de PIN: ${cleanName}`,
      body: `${cleanName} (${cleanRole} · ${cleanEmail}) olvidó su PIN y solicita los códigos de Número y Correo.`,
      referenceId: reqRef.id,
    });

    const createdSnap = await getDoc(reqRef);
    if (createdSnap.exists()) {
      return mapPinRecoveryRequestDoc(createdSnap.id, createdSnap.data() as Record<string, unknown>);
    }
    return mapPinRecoveryRequestDoc(reqRef.id, {
      owner_uid: user.uid,
      owner_nombre: cleanName,
      owner_email: cleanEmail,
      owner_telefono: cleanPhone,
      owner_rol: cleanRole,
      estado: 'abierto',
      codigos_configurados: false,
      ultimo_mensaje: welcomeText.slice(0, 380),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(err, OperationType.WRITE, COLLECTIONS.PIN_RECOVERY_REQUESTS);
    }
    throw new Error(mapFirebaseError(err));
  }
}

export function subscribePinRecoveryRequest(
  requestId: string,
  cb: (req: PinRecoveryRequest | null) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, requestId),
    (snap) => {
      if (!snap.exists()) {
        cb(null);
        return;
      }
      cb(mapPinRecoveryRequestDoc(snap.id, snap.data() as Record<string, unknown>));
    },
    (err) =>
      forwardSnapshotError(err, `${COLLECTIONS.PIN_RECOVERY_REQUESTS}/${requestId}`, onError)
  );
}

export function subscribePinRecoveryRequestsForAdmin(
  cb: (requests: PinRecoveryRequest[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.PIN_RECOVERY_REQUESTS),
    (snap) => {
      const weight = (s: PinRecoveryStatus): number =>
        s === 'abierto' ? 0 : s === 'en_chat' ? 1 : s === 'codigos_enviados' ? 2 : 3;
      cb(
        snap.docs
          .map((d) => mapPinRecoveryRequestDoc(d.id, d.data() as Record<string, unknown>))
          .sort((a, b) => {
            const wDiff = weight(a.status) - weight(b.status);
            if (wDiff !== 0) return wDiff;
            return b.updatedAt.localeCompare(a.updatedAt);
          })
      );
    },
    (err) => forwardSnapshotError(err, COLLECTIONS.PIN_RECOVERY_REQUESTS, onError)
  );
}

export function subscribePinRecoveryMessages(
  requestId: string,
  cb: (msgs: PinRecoveryMessage[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, requestId, COLLECTIONS.PIN_RECOVERY_MESSAGES),
    (snap) => {
      cb(
        snap.docs
          .map((d) => {
            const x = d.data() as Record<string, unknown>;
            const roleRaw = String(x.remitente_rol || 'usuario');
            const senderRole: PinRecoveryMessage['senderRole'] =
              roleRaw === 'admin' || roleRaw === 'system' ? roleRaw : 'usuario';
            return {
              id: d.id,
              requestId: String(x.request_id || requestId),
              ownerUid: String(x.owner_uid || ''),
              senderUid: String(x.remitente_uid || ''),
              senderRole,
              senderName: String(x.remitente_nombre || 'Usuario'),
              text: String(x.texto || ''),
              createdAt: toIsoDate(x.created_at),
            };
          })
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      );
    },
    (err) =>
      forwardSnapshotError(
        err,
        `${COLLECTIONS.PIN_RECOVERY_REQUESTS}/${requestId}/${COLLECTIONS.PIN_RECOVERY_MESSAGES}`,
        onError
      )
  );
}

export async function sendPinRecoveryMessage(payload: {
  requestId: string;
  ownerUid: string;
  senderRole: 'usuario' | 'admin';
  senderName: string;
  text: string;
  currentStatus?: PinRecoveryStatus;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');
  const cleanText = payload.text.trim().slice(0, 1900);
  if (!cleanText) throw new Error('Escribe un mensaje antes de enviar.');

  try {
    await addDoc(
      collection(
        db,
        COLLECTIONS.PIN_RECOVERY_REQUESTS,
        payload.requestId,
        COLLECTIONS.PIN_RECOVERY_MESSAGES
      ),
      {
        request_id: payload.requestId,
        owner_uid: payload.ownerUid,
        remitente_uid: user.uid,
        remitente_rol: payload.senderRole,
        remitente_nombre: payload.senderName.trim().slice(0, 110) || 'Usuario',
        texto: cleanText,
        created_at: serverTimestamp(),
      }
    );

    const parentUpdate: Record<string, unknown> = {
      ultimo_mensaje: cleanText.slice(0, 380),
      updated_at: serverTimestamp(),
    };
    if (payload.senderRole === 'admin' && payload.currentStatus === 'abierto') {
      parentUpdate.estado = 'en_chat';
    }
    await updateDoc(doc(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, payload.requestId), parentUpdate);

    if (payload.senderRole === 'admin') {
      void sendNotification({
        targetUid: payload.ownerUid,
        targetRole: 'comprador',
        eventKey: 'soporte_tickets',
        title: `Mensaje en recuperación de PIN (${payload.senderName})`,
        body: cleanText.slice(0, 200),
        linkModule: 'compradores',
        referenceId: payload.requestId,
      });
    } else {
      void notifyAdminsBroadcast({
        eventKey: 'soporte_tickets',
        title: `Mensaje de usuario en PIN (${payload.senderName})`,
        body: cleanText.slice(0, 200),
        referenceId: payload.requestId,
      });
    }
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.WRITE,
        `${COLLECTIONS.PIN_RECOVERY_REQUESTS}/${payload.requestId}`
      );
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function adminSetPinRecoveryCodes(payload: {
  requestId: string;
  ownerUid: string;
  adminName: string;
  numeroCode: string;
  correoCode: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión administrativa no activa.');
  const cleanNum = (payload.numeroCode || '').trim();
  const cleanMail = (payload.correoCode || '').trim();
  if (!isValidFourDigitCode(cleanNum) || !isValidFourDigitCode(cleanMail)) {
    throw new Error('Debes ingresar exactamente 4 números en Número y 4 números en Correo.');
  }

  const saltHex = generatePinSaltHex();
  const numeroHash = hashPinRecoveryCodeCompat(cleanNum, saltHex, payload.requestId, 'numero');
  const correoHash = hashPinRecoveryCodeCompat(cleanMail, saltHex, payload.requestId, 'correo');
  const noticeText =
    'El administrador ha configurado y enviado tus dos códigos de 4 dígitos (uno a tu número de WhatsApp y otro a tu correo electrónico). Ingrésalos ahora en los campos "Numero" y "Correo".';

  try {
    await updateDoc(doc(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, payload.requestId), {
      estado: 'codigos_enviados',
      codigos_configurados: true,
      codigo_salt: saltHex,
      codigo_numero_hash: numeroHash,
      codigo_correo_hash: correoHash,
      codigos_configurados_por_uid: user.uid,
      codigos_configurados_por_nombre: payload.adminName.trim().slice(0, 110) || 'Administrador',
      codigos_configurados_at: new Date().toISOString(),
      ultimo_mensaje: noticeText.slice(0, 380),
      updated_at: serverTimestamp(),
    });

    await addDoc(
      collection(
        db,
        COLLECTIONS.PIN_RECOVERY_REQUESTS,
        payload.requestId,
        COLLECTIONS.PIN_RECOVERY_MESSAGES
      ),
      {
        request_id: payload.requestId,
        owner_uid: payload.ownerUid,
        remitente_uid: user.uid,
        remitente_rol: 'system',
        remitente_nombre: 'Sistema AlExpressVE',
        texto: noticeText,
        created_at: serverTimestamp(),
      }
    );

    void sendNotification({
      targetUid: payload.ownerUid,
      targetRole: 'comprador',
      eventKey: 'soporte_tickets',
      title: 'Códigos de recuperación de PIN enviados',
      body: 'El administrador configuró tus dos códigos de 4 dígitos (Número WhatsApp y Correo). Ingrésalos para cambiar tu PIN.',
      linkModule: 'compradores',
      referenceId: payload.requestId,
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `${COLLECTIONS.PIN_RECOVERY_REQUESTS}/${payload.requestId}`
      );
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function verifyPinRecoveryCodesAndClose(payload: {
  request: PinRecoveryRequest;
  numeroCode: string;
  correoCode: string;
}): Promise<boolean> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión no activa.');

  const { request, numeroCode, correoCode } = payload;
  if (!request.codesConfigured || !request.codeSalt || !request.numeroHash || !request.correoHash) {
    throw new Error('El administrador aún no ha configurado tus códigos de verificación.');
  }
  const cleanNum = (numeroCode || '').trim();
  const cleanMail = (correoCode || '').trim();
  if (!isValidFourDigitCode(cleanNum) || !isValidFourDigitCode(cleanMail)) {
    throw new Error('Ingresa los 4 dígitos de Número y los 4 dígitos de Correo.');
  }

  const numOk = verifyPinRecoveryCodeCompat(
    cleanNum,
    request.codeSalt,
    request.id,
    'numero',
    request.numeroHash
  );
  const mailOk = verifyPinRecoveryCodeCompat(
    cleanMail,
    request.codeSalt,
    request.id,
    'correo',
    request.correoHash
  );

  if (!numOk || !mailOk) {
    return false;
  }

  const nowIso = new Date().toISOString();
  const closedMsg =
    'Códigos de Número (WhatsApp) y Correo verificados correctamente. Chat cerrado automáticamente para crear tu nuevo PIN de 6 dígitos.';

  try {
    await addDoc(
      collection(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, request.id, COLLECTIONS.PIN_RECOVERY_MESSAGES),
      {
        request_id: request.id,
        owner_uid: request.ownerUid,
        remitente_uid: user.uid,
        remitente_rol: 'system',
        remitente_nombre: 'Sistema AlExpressVE',
        texto: closedMsg,
        created_at: serverTimestamp(),
      }
    );

    await updateDoc(doc(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, request.id), {
      estado: 'verificado_cerrado',
      verificado_at: nowIso,
      cerrado_at: nowIso,
      ultimo_mensaje: closedMsg.slice(0, 380),
      updated_at: serverTimestamp(),
    });
    return true;
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `${COLLECTIONS.PIN_RECOVERY_REQUESTS}/${request.id}`
      );
    }
    throw new Error(mapFirebaseError(err));
  }
}

export async function adminClosePinRecoveryRequest(
  requestId: string,
  ownerUid: string,
  adminName: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesión administrativa no activa.');
  const nowIso = new Date().toISOString();
  const closedMsg = `Chat de recuperación PIN cerrado por ${adminName}.`;
  try {
    await addDoc(
      collection(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, requestId, COLLECTIONS.PIN_RECOVERY_MESSAGES),
      {
        request_id: requestId,
        owner_uid: ownerUid,
        remitente_uid: user.uid,
        remitente_rol: 'system',
        remitente_nombre: 'Sistema AlExpressVE',
        texto: closedMsg,
        created_at: serverTimestamp(),
      }
    );
    await updateDoc(doc(db, COLLECTIONS.PIN_RECOVERY_REQUESTS, requestId), {
      estado: 'cerrado_admin',
      cerrado_at: nowIso,
      ultimo_mensaje: closedMsg,
      updated_at: serverTimestamp(),
    });
  } catch (err) {
    if (isPermissionDenied(err)) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `${COLLECTIONS.PIN_RECOVERY_REQUESTS}/${requestId}`
      );
    }
    throw new Error(mapFirebaseError(err));
  }
}

// ============================================================================
// IP BLOCKING, ANTIFRAUD ALERTS, GLOBAL BANNER, FAVORITES, RAFFLES & BULK EDIT
// ============================================================================

export function toIpDocKey(rawIpOrKey: string): string {
  const trimmed = (rawIpOrKey || '').trim();
  if (!trimmed) return 'ip_unknown';
  if (/^ip_[a-zA-Z0-9_-]{2,64}$/.test(trimmed)) return trimmed;
  const clean = trimmed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  return `ip_${clean || 'unknown'}`;
}

export function maskIpForDisplay(ip: string): string {
  const clean = (ip || '').trim();
  if (!clean || clean === 'unknown') return 'desconocida';
  if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.*.*`;
  }
  if (clean.includes(':')) {
    const segs = clean.split(':').filter(Boolean);
    return `${segs.slice(0, 2).join(':')}:*:*:*`;
  }
  return `${clean.slice(0, 6)}***`;
}

let cachedClientIpInfo: { ip: string; ipKey: string; ipMask: string; fetchedAt: number } | null = null;

export async function fetchClientIpInfo(force = false): Promise<{
  ip: string;
  ipKey: string;
  ipMask: string;
}> {
  if (!force && cachedClientIpInfo && Date.now() - cachedClientIpInfo.fetchedAt < 60_000) {
    return {
      ip: cachedClientIpInfo.ip,
      ipKey: cachedClientIpInfo.ipKey,
      ipMask: cachedClientIpInfo.ipMask,
    };
  }
  const fallback = {
    ip: 'browser-client',
    ipKey: 'ip_browser_client',
    ipMask: 'browser-client',
  };
  if (isStaticNoBackendHost() && isBackendCurrentlyOffline()) {
    return fallback;
  }
  try {
    const res = await apiFetch<{ ok: boolean; ip?: string; ipKey?: string; ipMask?: string }>(
      '/api/security/ip-status'
    );
    const ip = (res.ip || '').trim() || 'browser-client';
    const ipKey = toIpDocKey(res.ipKey || ip);
    const ipMask = (res.ipMask || '').trim() || maskIpForDisplay(ip);
    cachedClientIpInfo = { ip, ipKey, ipMask, fetchedAt: Date.now() };
    return { ip, ipKey, ipMask };
  } catch {
    return fallback;
  }
}

export async function syncCurrentUserIp(
  uid: string,
  role: 'comprador' | 'vendedor'
): Promise<string> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return '';
  try {
    const info = await fetchClientIpInfo();
    if (!info.ip || info.ip === 'browser-client') return info.ipKey;
    const colName = role === 'comprador' ? COLLECTIONS.BUYERS : COLLECTIONS.MERCHANTS;
    await updateDoc(doc(db, colName, uid), {
      ultimo_ip: info.ip.slice(0, 80),
      updated_at: serverTimestamp(),
    });
    return info.ipKey;
  } catch {
    return '';
  }
}

function mapIpBlockDoc(id: string, d: Record<string, unknown>): IpBlockRecord {
  return {
    id,
    ipKey: String(d.ip_key || id),
    ipMask: String(d.ip_mask || id),
    active: Boolean(d.activo),
    reason: String(d.motivo || 'Bloqueo preventivo de seguridad.'),
    targetUid: typeof d.target_uid === 'string' ? d.target_uid : undefined,
    targetEmail: typeof d.target_email === 'string' ? d.target_email : undefined,
    targetName: typeof d.target_nombre === 'string' ? d.target_nombre : undefined,
    blockedByUid: typeof d.bloqueado_por_uid === 'string' ? d.bloqueado_por_uid : undefined,
    blockedByName: typeof d.bloqueado_por_nombre === 'string' ? d.bloqueado_por_nombre : undefined,
    unblockedByName: typeof d.desbloqueado_por_nombre === 'string' ? d.desbloqueado_por_nombre : undefined,
    unblockedAt: typeof d.desbloqueado_at === 'string' ? d.desbloqueado_at : undefined,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export function subscribeIpBlockStatus(
  ipKey: string,
  onUpdate: (record: IpBlockRecord | null) => void
): () => void {
  const safeKey = toIpDocKey(ipKey);
  return onSnapshot(
    doc(db, COLLECTIONS.BLOCKED_IPS, safeKey),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const mapped = mapIpBlockDoc(snap.id, snap.data() as Record<string, unknown>);
      onUpdate(mapped.active ? mapped : null);
    },
    () => {
      onUpdate(null);
    }
  );
}

export function subscribeAllBlockedIpsForAdmin(
  onUpdate: (items: IpBlockRecord[]) => void,
  onError?: (error: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.BLOCKED_IPS),
    (snap) => {
      const list = snap.docs
        .map((d) => mapIpBlockDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      onUpdate(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export async function adminBlockIp(params: {
  ipOrKey: string;
  reason: string;
  targetUid?: string;
  targetEmail?: string;
  targetName?: string;
  admin: { uid: string; name: string };
}): Promise<IpBlockRecord> {
  const raw = params.ipOrKey.trim();
  if (!raw || raw === 'unknown') {
    throw new Error('Ingresa una dirección IP o clave IP válida para bloquear.');
  }
  const ipKey = toIpDocKey(raw);
  const ipMask = raw.startsWith('ip_') ? raw : maskIpForDisplay(raw);
  const cleanReason =
    params.reason.trim().slice(0, 340) || 'Actividad sospechosa detectada por administración.';
  if (cleanReason.length < 3) {
    throw new Error('Indica el motivo del bloqueo IP (mínimo 3 caracteres).');
  }
  const ref = doc(db, COLLECTIONS.BLOCKED_IPS, ipKey);
  const existingSnap = await getDoc(ref).catch(() => null);
  // Zero-PII policy: seguridad_ips_bloqueadas never stores target email, UID, or name.
  const payload = {
    ip_key: ipKey,
    ip_mask: ipMask.slice(0, 80),
    activo: true,
    motivo: cleanReason,
    bloqueado_por_uid: params.admin.uid,
    bloqueado_por_nombre: params.admin.name.slice(0, 100),
    desbloqueado_por_nombre: '',
    desbloqueado_at: '',
    created_at: existingSnap?.exists()
      ? (existingSnap.data() as Record<string, unknown>).created_at || serverTimestamp()
      : serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  const targetSummary = [
    params.targetName ? params.targetName.slice(0, 80) : '',
    params.targetUid ? `uid:${params.targetUid.slice(0, 24)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  await setDoc(ref, payload);
  await writeAuditLog({
    actorName: params.admin.name,
    actorRole: 'admin',
    action: 'IP_BLOCKED',
    targetType: 'ip_seguridad',
    targetId: ipKey,
    details: targetSummary
      ? `IP bloqueada (${ipMask}) [${targetSummary}]: ${cleanReason}`
      : `IP bloqueada (${ipMask}): ${cleanReason}`,
  });
  return mapIpBlockDoc(ipKey, { ...payload, created_at: new Date(), updated_at: new Date() });
}

export async function adminUnblockIp(
  ipOrKey: string,
  admin: { uid: string; name: string }
): Promise<void> {
  const ipKey = toIpDocKey(ipOrKey);
  const nowIso = new Date().toISOString();
  await updateDoc(doc(db, COLLECTIONS.BLOCKED_IPS, ipKey), {
    activo: false,
    desbloqueado_por_nombre: admin.name.slice(0, 100),
    desbloqueado_at: nowIso,
    updated_at: serverTimestamp(),
  });
  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: 'IP_UNBLOCKED',
    targetType: 'ip_seguridad',
    targetId: ipKey,
    details: `IP desbloqueada por ${admin.name}`,
  });
}

export async function reportAntifraudAlert(params: {
  type: AntifraudAlertRecord['type'];
  userUid: string;
  userEmail: string;
  userName: string;
  userRole: string;
  attempts: number;
  details: string;
}): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const ipInfo = await fetchClientIpInfo();
    const docData = {
      tipo: params.type,
      usuario_uid: params.userUid.slice(0, 128),
      usuario_email: params.userEmail.slice(0, 150),
      usuario_nombre: (params.userName || 'Usuario').slice(0, 120),
      usuario_rol: (params.userRole || 'usuario').slice(0, 40),
      ip_key: ipInfo.ipKey,
      ip_mask: ipInfo.ipMask,
      attempts: undefined,
      intentos: Math.max(1, Math.min(100, Math.floor(params.attempts || 1))),
      detalles: params.details.trim().slice(0, 390) || 'Alerta de seguridad detectada.',
      resuelta: false,
      created_at: serverTimestamp(),
    };
    delete (docData as Record<string, unknown>).attempts;
    const ref = await addDoc(collection(db, COLLECTIONS.ANTIFRAUD_ALERTS), docData);
    void notifyAdminsBroadcast({
      eventKey: 'alerta_antifraude',
      title: `Alerta antifraude: ${params.type.replace(/_/g, ' ')}`,
      body: `${params.userName || params.userEmail} (${ipInfo.ipMask}) · ${params.details.slice(0, 180)}`,
      referenceId: ref.id,
    });
  } catch {
    // Non-blocking antifraud telemetry
  }
}

export function subscribeAntifraudAlertsForAdmin(
  onUpdate: (alerts: AntifraudAlertRecord[]) => void,
  onError?: (error: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.ANTIFRAUD_ALERTS),
    (snap) => {
      const list: AntifraudAlertRecord[] = snap.docs
        .map((d) => {
          const x = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            type: (x.tipo as AntifraudAlertRecord['type']) || 'acceso_sospechoso',
            userUid: String(x.usuario_uid || ''),
            userEmail: String(x.usuario_email || ''),
            userName: String(x.usuario_nombre || 'Usuario'),
            userRole: String(x.usuario_rol || 'usuario'),
            ipKey: String(x.ip_key || ''),
            ipMask: String(x.ip_mask || ''),
            attempts: Math.max(1, Math.floor(Number(x.intentos || 1))),
            details: String(x.detalles || ''),
            resolved: Boolean(x.resuelta),
            resolvedByName: typeof x.resuelta_por_nombre === 'string' ? x.resuelta_por_nombre : undefined,
            createdAt: toIsoDate(x.created_at),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onUpdate(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export async function adminResolveAntifraudAlert(alertId: string, adminName: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.ANTIFRAUD_ALERTS, alertId), {
    resuelta: true,
    resuelta_por_nombre: adminName.slice(0, 100),
  });
}

// --- Global Announcement Banner (`configuracion_alexpress/aviso_global`) ---

export function subscribeGlobalBanner(
  onUpdate: (banner: GlobalBannerConfig | null) => void
): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.CONFIG, 'aviso_global'),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const d = snap.data() as Record<string, unknown>;
      onUpdate({
        active: Boolean(d.activo),
        title: String(d.titulo || ''),
        message: String(d.mensaje || ''),
        level: d.nivel === 'warning' || d.nivel === 'urgent' ? d.nivel : 'info',
        updatedByUid: typeof d.updated_by_uid === 'string' ? d.updated_by_uid : undefined,
        updatedByName: typeof d.updated_by_nombre === 'string' ? d.updated_by_nombre : undefined,
        updatedAt: toIsoDate(d.updated_at),
      });
    },
    () => {
      onUpdate(null);
    }
  );
}

export async function adminSaveGlobalBanner(
  banner: { active: boolean; title: string; message: string; level: 'info' | 'warning' | 'urgent' },
  admin: { uid: string; name: string }
): Promise<void> {
  const payload = {
    activo: Boolean(banner.active),
    titulo: banner.title.trim().slice(0, 120),
    mensaje: banner.message.trim().slice(0, 420),
    nivel: banner.level,
    updated_by_uid: admin.uid,
    updated_by_nombre: admin.name.slice(0, 100),
    updated_at: serverTimestamp(),
  };
  await setDoc(doc(db, COLLECTIONS.CONFIG, 'aviso_global'), payload);
  await writeAuditLog({
    actorName: admin.name,
    actorRole: 'admin',
    action: banner.active ? 'GLOBAL_BANNER_ENABLED' : 'GLOBAL_BANNER_DISABLED',
    targetType: 'configuracion',
    targetId: 'aviso_global',
    details: banner.active ? `${payload.titulo}: ${payload.mensaje}` : 'Aviso global desactivado',
  });
}

// --- Buyer Favorites & Offer Alerts (`favoritos_compradores`) ---

export function subscribeBuyerFavorites(
  buyerUid: string,
  onUpdate: (favorites: FavoriteItemRecord[]) => void
): () => void {
  if (!buyerUid) {
    onUpdate([]);
    return () => {};
  }
  const q = query(collection(db, COLLECTIONS.FAVORITES), where('comprador_uid', '==', buyerUid));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const x = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            buyerUid: String(x.comprador_uid || buyerUid),
            kind: (x.tipo === 'tienda' ? 'tienda' : 'producto') as FavoriteItemRecord['kind'],
            targetId: String(x.target_id || ''),
            merchantId: String(x.vendedor_uid || ''),
            targetName: String(x.target_nombre || ''),
            targetSlug: typeof x.target_slug === 'string' && x.target_slug ? x.target_slug : undefined,
            imageUrl: typeof x.imagen_url === 'string' && x.imagen_url ? x.imagen_url : undefined,
            createdAt: toIsoDate(x.created_at),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onUpdate(list);
    },
    () => {
      onUpdate([]);
    }
  );
}

export async function toggleBuyerFavorite(payload: {
  kind: 'producto' | 'tienda';
  targetId: string;
  merchantId: string;
  targetName: string;
  targetSlug?: string;
  imageUrl?: string;
}): Promise<{ saved: boolean }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión para guardar favoritos.');
  const favId = `${user.uid}_${payload.kind}_${payload.targetId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const ref = doc(db, COLLECTIONS.FAVORITES, favId);
  const existing = await getDoc(ref).catch(() => null);
  if (existing?.exists()) {
    await deleteDoc(ref);
    return { saved: false };
  }
  await setDoc(ref, {
    comprador_uid: user.uid,
    tipo: payload.kind,
    target_id: payload.targetId,
    vendedor_uid: payload.merchantId,
    target_nombre: payload.targetName.trim().slice(0, 140) || 'Favorito',
    ...(payload.targetSlug ? { target_slug: payload.targetSlug.slice(0, 100) } : {}),
    ...(payload.imageUrl ? { imagen_url: payload.imageUrl.slice(0, 500000) } : {}),
    created_at: serverTimestamp(),
  });
  return { saved: true };
}

async function notifyStoreFavoritesOnOffer(params: {
  merchantId: string;
  storeName: string;
  productId: string;
  productName: string;
  offerPriceUsd: number;
}): Promise<void> {
  try {
    const snap = await getDocs(
      query(collection(db, COLLECTIONS.FAVORITES), where('vendedor_uid', '==', params.merchantId))
    );
    const seenBuyers = new Set<string>();
    for (const d of snap.docs) {
      const data = d.data() as Record<string, unknown>;
      const buyerUid = String(data.comprador_uid || '');
      const targetId = String(data.target_id || '');
      if (!buyerUid || seenBuyers.has(buyerUid)) continue;
      if (data.tipo === 'tienda' || targetId === params.productId) {
        seenBuyers.add(buyerUid);
        void sendNotification({
          targetUid: buyerUid,
          targetRole: 'comprador',
          eventKey: 'alerta_stock',
          title: `¡Oferta en tu favorito ${params.storeName}!`,
          body: `"${params.productName}" ahora está en oferta por $${params.offerPriceUsd.toFixed(2)}.`,
          linkModule: 'compradores',
          referenceId: params.productId,
        });
      }
    }
  } catch {
    // non-critical offer broadcast
  }
}

// --- Raffles (`rifas_alexpress` & `participaciones`, any store verified or not, >= 50 numbers, custom image) ---

function mapRaffleDoc(id: string, d: Record<string, unknown>): RaffleRecord {
  return {
    id,
    merchantId: String(d.vendedor_uid || ''),
    storeName: String(d.nombre_tienda || 'Tienda'),
    storeSlug: String(d.slug_tienda || ''),
    storeVerified: Boolean(d.tienda_verificada),
    title: String(d.titulo || ''),
    description: String(d.descripcion || ''),
    productsText: String(d.productos_texto || ''),
    productIds: Array.isArray(d.productos_ids) ? d.productos_ids.map((v) => String(v)) : [],
    imageUrl: String(d.imagen_url || ''),
    totalNumbers: Math.max(50, Math.floor(Number(d.total_numeros || 50))),
    ticketPriceUsd: round2(Math.max(0, Number(d.precio_boleto_usd || 0))),
    soldCount: Math.max(0, Math.floor(Number(d.numeros_vendidos || 0))),
    status: (d.estado === 'finalizada' || d.estado === 'cancelada' ? d.estado : 'activa') as RaffleRecord['status'],
    winnerNumber: typeof d.numero_ganador === 'number' ? d.numero_ganador : null,
    winnerBuyerUid: typeof d.ganador_uid === 'string' && d.ganador_uid ? d.ganador_uid : null,
    winnerBuyerName: typeof d.ganador_nombre === 'string' && d.ganador_nombre ? d.ganador_nombre : null,
    drawnAt: typeof d.sorteo_at === 'string' && d.sorteo_at ? d.sorteo_at : null,
    createdAt: toIsoDate(d.created_at),
    updatedAt: toIsoDate(d.updated_at),
  };
}

export async function createMerchantRaffle(payload: {
  merchant: MerchantAccount;
  title: string;
  description: string;
  productsText: string;
  productIds?: string[];
  imageUrl?: string;
  imageFile?: File | null;
  totalNumbers: number;
  ticketPriceUsd: number;
}): Promise<RaffleRecord> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.merchant.id) {
    throw new Error('Inicia sesión como comercio para crear una rifa.');
  }
  if (payload.merchant.suspended || (payload.merchant.strikes ?? 0) >= 3) {
    throw new Error('Tu cuenta está suspendida y no puede crear rifas.');
  }
  const cleanTitle = payload.title.trim().slice(0, 140);
  const cleanDesc = payload.description.trim().slice(0, 500);
  const cleanProductsText = payload.productsText.trim().slice(0, 600);
  const cleanTotal = Math.floor(Number(payload.totalNumbers || 0));
  const cleanPrice = round2(Math.max(0, Number(payload.ticketPriceUsd || 0)));

  if (cleanTitle.length < 4) throw new Error('El título de la rifa debe tener al menos 4 caracteres.');
  if (cleanProductsText.length < 3) throw new Error('Indica qué productos incluye la rifa.');
  if (!Number.isFinite(cleanTotal) || cleanTotal < 50 || cleanTotal > 1000) {
    throw new Error('La rifa debe tener un mínimo de 50 números (máximo 1000).');
  }

  let finalImg = (payload.imageUrl || '').trim();
  if (payload.imageFile) {
    try {
      finalImg = await uploadAsset(payload.imageFile, user.uid, 'producto');
    } catch {
      finalImg = await normalizeImageFileToDataUrl(payload.imageFile, 900, 180000);
    }
  }
  if (!finalImg) {
    throw new Error('Sube o pega una imagen personalizada para la rifa.');
  }

  const docData = {
    vendedor_uid: user.uid,
    nombre_tienda: payload.merchant.storeName.slice(0, 120),
    slug_tienda: payload.merchant.slug.slice(0, 100),
    tienda_verificada: Boolean(payload.merchant.verified),
    titulo: cleanTitle,
    descripcion: cleanDesc,
    productos_texto: cleanProductsText,
    productos_ids: (payload.productIds || []).slice(0, 20),
    imagen_url: finalImg.slice(0, 500000),
    total_numeros: cleanTotal,
    precio_boleto_usd: cleanPrice,
    numeros_vendidos: 0,
    estado: 'activa',
    created_at: serverTimestamp(),
    updated_at: serverTimestamp(),
  };

  const ref = await addDoc(collection(db, COLLECTIONS.RAFFLES), docData);
  await writeAuditLog({
    actorName: payload.merchant.storeName,
    actorRole: 'vendedor',
    action: 'RAFFLE_CREATED',
    targetType: 'rifa',
    targetId: ref.id,
    details: `${cleanTitle} (${cleanTotal} números · $${cleanPrice.toFixed(2)} c/u)`,
  });

  return mapRaffleDoc(ref.id, { ...docData, created_at: new Date(), updated_at: new Date() });
}

export function subscribeAllRaffles(
  onUpdate: (raffles: RaffleRecord[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.RAFFLES),
    (snap) => {
      const list = snap.docs
        .map((d) => mapRaffleDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onUpdate(list);
    },
    (err) => onError?.(err)
  );
}

export function subscribeMerchantRaffles(
  merchantId: string,
  onUpdate: (raffles: RaffleRecord[]) => void
): () => void {
  const q = query(collection(db, COLLECTIONS.RAFFLES), where('vendedor_uid', '==', merchantId));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapRaffleDoc(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      onUpdate(list);
    },
    () => onUpdate([])
  );
}

export function subscribeRaffleEntries(
  raffleId: string,
  onUpdate: (entries: RaffleEntryRecord[]) => void
): () => void {
  if (!raffleId) {
    onUpdate([]);
    return () => {};
  }
  return onSnapshot(
    collection(db, COLLECTIONS.RAFFLES, raffleId, COLLECTIONS.RAFFLE_ENTRIES),
    (snap) => {
      const list: RaffleEntryRecord[] = snap.docs
        .map((d) => {
          const x = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            raffleId: String(x.rifa_id || raffleId),
            merchantId: String(x.vendedor_uid || ''),
            number: Math.max(1, Math.floor(Number(x.numero || 1))),
            buyerUid: String(x.comprador_uid || ''),
            buyerAlias: String(x.comprador_alias || 'Participante'),
            createdAt: toIsoDate(x.created_at),
          };
        })
        .sort((a, b) => a.number - b.number);
      onUpdate(list);
    },
    () => onUpdate([])
  );
}

export async function participateInRaffle(payload: {
  raffle: RaffleRecord;
  number: number;
  buyerAlias: string;
  paymentReference?: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Inicia sesión como comprador para participar en la rifa.');
  const num = Math.floor(Number(payload.number));
  if (!Number.isFinite(num) || num < 1 || num > payload.raffle.totalNumbers) {
    throw new Error(`Elige un número válido entre 1 y ${payload.raffle.totalNumbers}.`);
  }
  const entryId = `num_${num}`;
  const raffleRef = doc(db, COLLECTIONS.RAFFLES, payload.raffle.id);
  const entryRef = doc(db, COLLECTIONS.RAFFLES, payload.raffle.id, COLLECTIONS.RAFFLE_ENTRIES, entryId);
  const privatePayRef = doc(
    db,
    COLLECTIONS.RAFFLES,
    payload.raffle.id,
    COLLECTIONS.RAFFLE_PRIVATE_PAYMENTS,
    entryId
  );
  const cleanAlias = payload.buyerAlias.trim().slice(0, 80) || 'Comprador AlExpressVE';
  const cleanRef = (payload.paymentReference || '').trim().slice(0, 80);

  await runTransaction(db, async (tx) => {
    const rSnap = await tx.get(raffleRef);
    if (!rSnap.exists()) throw new Error('Esta rifa ya no existe.');
    const rData = rSnap.data() as Record<string, unknown>;
    if (rData.estado !== 'activa') throw new Error('Esta rifa ya fue finalizada o cancelada.');
    const eSnap = await tx.get(entryRef);
    if (eSnap.exists()) {
      throw new Error(`El número #${num} ya fue tomado. Elige otro disponible.`);
    }
    const sold = Math.max(0, Math.floor(Number(rData.numeros_vendidos || 0)));
    const total = Math.max(50, Math.floor(Number(rData.total_numeros || 50)));
    tx.set(entryRef, {
      rifa_id: payload.raffle.id,
      vendedor_uid: payload.raffle.merchantId,
      numero: num,
      comprador_uid: user.uid,
      comprador_alias: cleanAlias,
      created_at: serverTimestamp(),
    });
    if (cleanRef) {
      tx.set(privatePayRef, {
        rifa_id: payload.raffle.id,
        vendedor_uid: payload.raffle.merchantId,
        comprador_uid: user.uid,
        numero: num,
        referencia_pago: cleanRef,
        created_at: serverTimestamp(),
      });
    }
    tx.update(raffleRef, {
      numeros_vendidos: Math.min(total, sold + 1),
      updated_at: serverTimestamp(),
    });
  });

  void sendNotification({
    targetUid: payload.raffle.merchantId,
    targetRole: 'vendedor',
    eventKey: 'rifa_resultado',
    title: `Nuevo número reservado (#${num}) en rifa`,
    body: `${cleanAlias} tomó el número #${num} en "${payload.raffle.title}".`,
    linkModule: 'comercios',
    referenceId: payload.raffle.id,
  });
}

export async function drawMerchantRaffleWinner(payload: {
  raffle: RaffleRecord;
  winnerNumber: number;
}): Promise<{ winnerBuyerUid: string | null; winnerBuyerName: string; notifiedCount: number }> {
  const user = auth.currentUser;
  if (!user || user.uid !== payload.raffle.merchantId) {
    throw new Error('Solo el comercio creador puede elegir el número ganador.');
  }
  const winNum = Math.floor(Number(payload.winnerNumber));
  if (!Number.isFinite(winNum) || winNum < 1 || winNum > payload.raffle.totalNumbers) {
    throw new Error(`Número ganador inválido (debe estar entre 1 y ${payload.raffle.totalNumbers}).`);
  }

  const entriesSnap = await getDocs(
    collection(db, COLLECTIONS.RAFFLES, payload.raffle.id, COLLECTIONS.RAFFLE_ENTRIES)
  );
  const entries = entriesSnap.docs.map((d) => {
    const x = d.data() as Record<string, unknown>;
    return {
      number: Math.max(1, Math.floor(Number(x.numero || 0))),
      buyerUid: String(x.comprador_uid || ''),
      buyerAlias: String(x.comprador_alias || 'Participante'),
    };
  });

  const winnerEntry = entries.find((e) => e.number === winNum) || null;
  const nowIso = new Date().toISOString();
  await updateDoc(doc(db, COLLECTIONS.RAFFLES, payload.raffle.id), {
    estado: 'finalizada',
    numero_ganador: winNum,
    ganador_uid: winnerEntry?.buyerUid || '',
    ganador_nombre: winnerEntry?.buyerAlias || `Número #${winNum} (sin comprador asignado)`,
    sorteo_at: nowIso,
    updated_at: serverTimestamp(),
  });

  const winnerUid = winnerEntry?.buyerUid || null;
  const loserUids = new Set<string>();
  for (const e of entries) {
    if (e.buyerUid && e.buyerUid !== winnerUid) {
      loserUids.add(e.buyerUid);
    }
  }

  const notifications: Promise<void>[] = [];
  if (winnerUid) {
    notifications.push(
      sendNotification({
        targetUid: winnerUid,
        targetRole: 'comprador',
        eventKey: 'rifa_resultado',
        title: `🎉 ¡Ganaste la rifa "${payload.raffle.title}"!`,
        body: `¡Felicidades ${winnerEntry?.buyerAlias}! Tu número #${winNum} fue elegido ganador en ${payload.raffle.storeName}. Premio: ${payload.raffle.productsText}.`,
        linkModule: 'compradores',
        referenceId: payload.raffle.id,
      })
    );
  }
  for (const uid of loserUids) {
    notifications.push(
      sendNotification({
        targetUid: uid,
        targetRole: 'comprador',
        eventKey: 'rifa_resultado',
        title: `Resultado rifa: ${payload.raffle.title}`,
        body: `El número ganador fue el #${winNum}. Esta vez no ganaste, pero no te desanimes, ¡tendrás más suerte para la próxima!`,
        linkModule: 'compradores',
        referenceId: payload.raffle.id,
      })
    );
  }
  await Promise.allSettled(notifications);

  await writeAuditLog({
    actorName: payload.raffle.storeName,
    actorRole: 'vendedor',
    action: 'RAFFLE_DRAWN',
    targetType: 'rifa',
    targetId: payload.raffle.id,
    details: `Ganador #${winNum} (${winnerEntry?.buyerAlias || 'vacante'}) · ${notifications.length} notificaciones enviadas`,
  });

  return {
    winnerBuyerUid: winnerUid,
    winnerBuyerName: winnerEntry?.buyerAlias || 'Sin asignar',
    notifiedCount: notifications.length,
  };
}

export async function cancelMerchantRaffle(raffle: RaffleRecord): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== raffle.merchantId) {
    throw new Error('No autorizado.');
  }
  await updateDoc(doc(db, COLLECTIONS.RAFFLES, raffle.id), {
    estado: 'cancelada',
    updated_at: serverTimestamp(),
  });
}

// --- Fast Bulk Product Editor (`bulkUpdateMerchantProducts`) ---

export async function bulkUpdateMerchantProducts(
  updates: Array<{
    product: Product;
    stock: number;
    minStockAlert: number;
    priceUsd: number;
    profitMarginPercent?: number | null;
    available: boolean;
  }>,
  merchant: MerchantAccount,
  exchangeRate: number | null
): Promise<number> {
  const user = auth.currentUser;
  if (!user || user.uid !== merchant.id) {
    throw new Error('Debes iniciar sesión como propietario de la tienda.');
  }
  if (updates.length === 0) return 0;

  const rate = exchangeRate && exchangeRate > 0 ? exchangeRate : null;
  const batch = writeBatch(db);
  const lowStockAlerts: Array<{ id: string; name: string; stock: number; min: number }> = [];

  for (const row of updates) {
    const cleanStock = Math.max(0, Math.min(1000000, Math.floor(Number(row.stock || 0))));
    const cleanMin = Math.max(0, Math.min(100000, Math.floor(Number(row.minStockAlert ?? 5))));
    const cleanUsd = round2(Math.max(0.01, Number(row.priceUsd || row.product.priceUsd || row.product.price || 1)));
    const nextVes = rate ? round2(cleanUsd * rate) : row.product.priceVes ?? 0;
    const nextAvailable = cleanStock > 0 ? row.available : false;

    batch.update(doc(db, COLLECTIONS.PRODUCTS, row.product.id), {
      precio: cleanUsd,
      moneda: 'USD',
      precio_usd: cleanUsd,
      precio_ves: nextVes,
      stock: cleanStock,
      alerta_stock_minimo: cleanMin,
      ...(typeof row.profitMarginPercent === 'number'
        ? { porcentaje_ganancia: Math.max(0, round2(row.profitMarginPercent)) }
        : {}),
      disponible: nextAvailable,
      ...(rate ? { tasa_usd_ves: rate } : {}),
      updated_at: serverTimestamp(),
    });

    if (cleanStock <= cleanMin) {
      lowStockAlerts.push({ id: row.product.id, name: row.product.name, stock: cleanStock, min: cleanMin });
    }
  }

  await batch.commit();

  for (const item of lowStockAlerts.slice(0, 5)) {
    void sendNotification({
      targetUid: user.uid,
      targetRole: 'vendedor',
      eventKey: 'alerta_stock',
      title: `Stock bajo: ${item.name}`,
      body: `Quedan ${item.stock} unidad(es) de "${item.name}" (alerta mínima: ${item.min}).`,
      linkModule: 'comercios',
      referenceId: item.id,
    });
  }

  await writeAuditLog({
    actorName: merchant.storeName,
    actorRole: 'vendedor',
    action: 'PRODUCTS_BULK_UPDATED',
    targetType: 'producto',
    targetId: merchant.id,
    details: `Edición rápida de ${updates.length} producto(s).`,
  });

  return updates.length;
}








