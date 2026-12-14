import type { NotificationEventKey, NotificationPreferences } from '../types';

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
};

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
  return readNotificationPermission();
}

export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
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
  if (readNotificationPermission() !== 'granted') return;
  if (prefs && eventKey && prefs[eventKey] === false) return;
  try {
    new Notification(title, {
      body,
      icon: './assets/aistudio/favicon_36039323.jpeg',
    });
  } catch {
    // Ignore environments that restrict Notification constructor (e.g. certain iframes/WebViews)
  }
}
