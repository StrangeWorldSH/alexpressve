import type { NotificationEventKey, NotificationPreferences } from '../types';
import {
  checkNativePushNotificationStatus,
  isCapacitorNativeApp,
  registerNativePushNotificationsIfAvailable,
  showNativeLocalNotificationIfAvailable,
} from './device';

export const NOTIFICATION_EVENT_LABELS: Record<
  NotificationEventKey,
  { title: string; description: string }
> = {
  registro_aprobado_rechazado: {
    title: 'Registro y estado de cuenta',
    description: 'Altas, suspensiones o reactivaciones de tu cuenta.',
  },
  verificacion_identidad: {
    title: 'Verificación de identidad (KYC)',
    description: 'Resultado de la revisión de cédula y prueba de vida.',
  },
  pago_recibido: {
    title: 'Comprobante recibido',
    description: 'Confirmación de envío o recepción de pago.',
  },
  pago_verificado_rechazado: {
    title: 'Validación de pago',
    description: 'Aprobación o rechazo del comprobante por administración.',
  },
  pedido_confirmado: {
    title: 'Pedido confirmado por tienda',
    description: 'Cuando el comercio recibe y acepta tu pedido.',
  },
  pedido_preparando: {
    title: 'Pedido en preparación',
    description: 'Cuando la tienda inicia el empaque de tus productos.',
  },
  pedido_en_camino: {
    title: 'Pedido en camino',
    description: 'Aviso cuando el repartidor sale hacia tu dirección.',
  },
  pedido_entregado: {
    title: 'Pedido entregado',
    description: 'Aviso cuando la tienda marca tu pedido como entregado.',
  },
  pedido_cancelado: {
    title: 'Cancelaciones y rechazos',
    description: 'Actualizaciones sobre cancelaciones o rechazos de tienda.',
  },
  reembolso_procesado: {
    title: 'Reembolsos',
    description: 'Cuando administración procesa un reembolso a tu Pago Móvil.',
  },
  transferencia_comercio: {
    title: 'Liquidaciones a tiendas',
    description: 'Cuando administración inicia o confirma una transferencia.',
  },
  soporte_tickets: {
    title: 'Soporte y tickets',
    description: 'Respuestas en chat en vivo o tickets de soporte.',
  },
  alerta_antifraude: {
    title: 'Alertas antifraude y seguridad',
    description: 'Intentos fallidos de PIN o actividad sospechosa detectada.',
  },
  alerta_stock: {
    title: 'Alertas de stock bajo',
    description: 'Avisos cuando un producto alcanza su umbral mínimo de inventario.',
  },
  rifa_resultado: {
    title: 'Resultados de rifas',
    description: 'Aviso de número ganador o resultado final en rifas participadas.',
  },
};

export interface InAppNotificationToast {
  id: string;
  title: string;
  body: string;
  eventKey?: NotificationEventKey;
  createdAt: string;
}

const IN_APP_NOTIFICATION_EVENT = 'aev:in-app-notification';
let cachedSwRegistration: ServiceWorkerRegistration | null = null;
let swRegisterPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  if (!('serviceWorker' in navigator)) return null;
  const { protocol, hostname } = window.location;
  if (protocol !== 'https:' && hostname !== 'localhost' && hostname !== '127.0.0.1') {
    return null;
  }
  if (cachedSwRegistration) return cachedSwRegistration;
  if (swRegisterPromise) return swRegisterPromise;

  swRegisterPromise = navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .then((reg) => {
      cachedSwRegistration = reg;
      return reg;
    })
    .catch(() => null);

  return swRegisterPromise;
}

export function subscribeInAppNotificationToast(
  listener: (toast: InAppNotificationToast) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (ev: Event) => {
    const custom = ev as CustomEvent<InAppNotificationToast>;
    if (custom.detail) listener(custom.detail);
  };
  window.addEventListener(IN_APP_NOTIFICATION_EVENT, handler);
  return () => window.removeEventListener(IN_APP_NOTIFICATION_EVENT, handler);
}

function dispatchInAppNotificationToast(title: string, body: string, eventKey?: NotificationEventKey): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<InAppNotificationToast>(IN_APP_NOTIFICATION_EVENT, {
      detail: {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title,
        body,
        eventKey,
        createdAt: new Date().toISOString(),
      },
    })
  );
}

function readNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    return Notification.permission;
  } catch {
    return 'unsupported';
  }
}

export async function getBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (isCapacitorNativeApp()) {
    const nativeStatus = await checkNativePushNotificationStatus();
    if (nativeStatus === 'granted' || nativeStatus === 'denied') return nativeStatus;
    if (nativeStatus === 'prompt') return 'default';
  }
  return readNotificationPermission();
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  await registerNotificationServiceWorker();
  if (isCapacitorNativeApp()) {
    await registerNativePushNotificationsIfAvailable();
    const nativeStatus = await checkNativePushNotificationStatus();
    if (nativeStatus === 'granted' || nativeStatus === 'denied') return nativeStatus;
    if (nativeStatus === 'prompt') return 'default';
  }
  const current = readNotificationPermission();
  if (current === 'unsupported' || current === 'granted') {
    return current;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return readNotificationPermission();
  }
}

export function triggerBrowserPushNotification(
  title: string,
  body: string,
  prefs?: NotificationPreferences,
  eventKey?: NotificationEventKey
): void {
  if (prefs && eventKey && prefs[eventKey] === false) return;

  // Always show a live in-app mobile banner + subtle haptic pulse so Android WebViews never drop alerts silently
  dispatchInAppNotificationToast(title, body, eventKey);
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([140, 60, 140]);
    } catch {
      // Ignore WebViews blocking vibrate without interaction
    }
  }

  // 1. Native Android Capacitor bridge (if running inside AlExpressVE APK)
  if (showNativeLocalNotificationIfAvailable(title, body)) {
    return;
  }

  if (readNotificationPermission() !== 'granted') return;

  // 2. Android Chrome & WebView compatible Service Worker notification
  void registerNotificationServiceWorker().then((reg) => {
    if (reg && typeof reg.showNotification === 'function') {
      void reg
        .showNotification(title, {
          body,
          icon: './favicon-192x192.png',
          badge: './favicon-192x192.png',
          tag: 'alexpressve-alert',
          renotify: true,
        } as NotificationOptions)
        .catch(() => {
          try {
            new Notification(title, {
              body,
              icon: './favicon-192x192.png',
            });
          } catch {
            // Ignore restricted environments
          }
        });
      return;
    }
    try {
      new Notification(title, {
        body,
        icon: './favicon-192x192.png',
      });
    } catch {
      // Ignore environments that restrict Notification constructor (e.g. Android WebViews)
    }
  });
}
