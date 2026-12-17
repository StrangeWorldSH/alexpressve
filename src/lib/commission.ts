import type {
  DeliveryConfig,
  NotificationPreferences,
  StoreLocation,
  SubOrderStatus,
} from '../types';

export const PRODUCT_COMMISSION_RATE = 0.2;
export const STORE_COMMISSION_PERCENT = 20;
export const STORE_SHARE_RATE = 0.8;

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Computes suggested retail price from total package cost, units per package,
 * desired seller profit percentage, and the fixed 20% AlExpressVE store commission.
 * Example: unitCost = 10, profitPercent = 20 -> totalAddedPercent = 40 -> finalPrice = 14.00.
 */
export function calculateSuggestedProductPrice(params: {
  packageCost: number;
  packageUnits?: number;
  profitPercent: number;
}): {
  unitCost: number;
  profitPercent: number;
  storeCommissionPercent: number;
  totalAddedPercent: number;
  profitAmount: number;
  commissionAmount: number;
  suggestedPrice: number;
} {
  const safeCost = Number.isFinite(params.packageCost) ? Math.max(0, params.packageCost) : 0;
  const rawUnits = Number(params.packageUnits ?? 1);
  const safeUnits = Number.isFinite(rawUnits) && rawUnits >= 1 ? Math.floor(rawUnits) : 1;
  const safeProfitPct = Number.isFinite(params.profitPercent) ? Math.max(0, params.profitPercent) : 0;
  const storeCommissionPercent = STORE_COMMISSION_PERCENT;
  const totalAddedPercent = round2(safeProfitPct + storeCommissionPercent);
  const unitCost = safeCost > 0 ? round2(safeCost / safeUnits) : 0;
  const profitAmount = round2(unitCost * (safeProfitPct / 100));
  const commissionAmount = round2(unitCost * (storeCommissionPercent / 100));
  const suggestedPrice =
    unitCost > 0 ? round2(unitCost * (1 + totalAddedPercent / 100)) : 0;

  return {
    unitCost,
    profitPercent: safeProfitPct,
    storeCommissionPercent,
    totalAddedPercent,
    profitAmount,
    commissionAmount,
    suggestedPrice,
  };
}

/**
 * Computes financial split for a store sub-order.
 * CRITICAL RULE: 20% commission applies ONLY on products subtotal (80% goes to the store).
 * Delivery cost NEVER receives the 20% commission and is tracked separately.
 */
export function calculateSubOrderFinancials(
  productsSubtotalUsd: number,
  deliveryCostUsd: number,
  exchangeRate: number
) {
  const safeProducts = Math.max(0, round2(productsSubtotalUsd));
  const safeDelivery = Math.max(0, round2(deliveryCostUsd));
  const safeRate = exchangeRate > 0 ? exchangeRate : 0;

  const alExpressCommissionUsd = round2(safeProducts * PRODUCT_COMMISSION_RATE);
  const storeNetProductsUsd = round2(safeProducts - alExpressCommissionUsd);
  const totalChargeUsd = round2(safeProducts + safeDelivery);
  const totalChargeVes = safeRate > 0 ? round2(totalChargeUsd * safeRate) : 0;

  return {
    productsSubtotalUsd: safeProducts,
    deliveryCostUsd: safeDelivery,
    alExpressCommissionUsd,
    storeNetProductsUsd,
    totalChargeUsd,
    totalChargeVes,
  };
}

/**
 * Verifies exact age in years and checks 18+ requirement for Venezuelan buyers.
 */
export function calculateAgeYears(birthDateIso: string, now: Date = new Date()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((birthDateIso || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dob = new Date(Date.UTC(year, month - 1, day));
  if (
    dob.getUTCFullYear() !== year ||
    dob.getUTCMonth() !== month - 1 ||
    dob.getUTCDate() !== day
  ) {
    return null;
  }

  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  const curDay = now.getUTCDate();
  let age = curYear - year;
  if (curMonth < month || (curMonth === month && curDay < day)) {
    age -= 1;
  }
  return age;
}

export function isAdult18Plus(birthDateIso: string, now: Date = new Date()): boolean {
  const age = calculateAgeYears(birthDateIso, now);
  return age !== null && age >= 18 && age <= 120;
}

export function haversineDistanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinDLng * sinDLng;
  return round2(2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
}

export function isStoreDeliveryAvailable(
  deliveryEnabled: boolean | undefined,
  deliveryConfig?: DeliveryConfig | null
): boolean {
  return Boolean(deliveryEnabled) && deliveryConfig?.mode !== 'disabled';
}

export function calculateStoreDeliveryFee(params: {
  deliveryEnabled: boolean;
  deliveryConfig?: DeliveryConfig;
  storeLocation?: StoreLocation | null;
  buyerLocation?: StoreLocation | null;
  buyerAddressText?: string;
  productsSubtotalUsd: number;
}): { available: boolean; feeUsd: number; zoneLabel: string; reason?: string } {
  const cfg = params.deliveryConfig;
  if (!isStoreDeliveryAvailable(params.deliveryEnabled, cfg)) {
    return {
      available: false,
      feeUsd: 0,
      zoneLabel: 'Sin delivery (solo observación y calificaciones)',
      reason: 'Esta tienda no tiene delivery activo. Solo permite observar su catálogo y calificar.',
    };
  }

  if (!cfg || cfg.mode === 'free') {
    return {
      available: true,
      feeUsd: 0,
      zoneLabel: 'Delivery gratis',
    };
  }

  if (cfg.freeOverUsd && cfg.freeOverUsd > 0 && params.productsSubtotalUsd >= cfg.freeOverUsd) {
    return {
      available: true,
      feeUsd: 0,
      zoneLabel: `Delivery gratis (compra >= $${cfg.freeOverUsd.toFixed(2)})`,
    };
  }

  if (cfg.mode === 'flat') {
    return {
      available: true,
      feeUsd: Math.max(0, round2(cfg.flatFeeUsd || 0)),
      zoneLabel: 'Tarifa única de delivery',
    };
  }

  // Zones mode
  const zones = cfg.zones || [];
  if (zones.length === 0) {
    return {
      available: true,
      feeUsd: Math.max(0, round2(cfg.flatFeeUsd || 0)),
      zoneLabel: 'Tarifa estándar',
    };
  }

  const addrLower = (params.buyerAddressText || '').toLowerCase();
  const matchedByText = zones.find((z) => {
    const cityToken = z.cityOrState.trim().toLowerCase();
    const nameToken = z.name.trim().toLowerCase();
    return (
      (cityToken.length >= 3 && addrLower.includes(cityToken)) ||
      (nameToken.length >= 3 && addrLower.includes(nameToken))
    );
  });
  if (matchedByText) {
    return {
      available: true,
      feeUsd: Math.max(0, round2(matchedByText.priceUsd)),
      zoneLabel: matchedByText.cityOrState.trim()
        ? `${matchedByText.name} (${matchedByText.cityOrState.trim()})`
        : matchedByText.name,
    };
  }

  if (params.storeLocation && params.buyerLocation) {
    const distKm = haversineDistanceKm(params.storeLocation, params.buyerLocation);
    const byDistance = [...zones]
      .filter((z) => typeof z.maxDistanceKm === 'number' && z.maxDistanceKm > 0)
      .sort((a, b) => (a.maxDistanceKm || 0) - (b.maxDistanceKm || 0))
      .find((z) => distKm <= (z.maxDistanceKm || 0));
    if (byDistance) {
      return {
        available: true,
        feeUsd: Math.max(0, round2(byDistance.priceUsd)),
        zoneLabel: `${byDistance.name} (~${distKm} km)`,
      };
    }
    const maxAllowed = Math.max(...zones.map((z) => z.maxDistanceKm || 0));
    if (maxAllowed > 0 && distKm > maxAllowed) {
      return {
        available: false,
        feeUsd: 0,
        zoneLabel: `Fuera de cobertura (~${distKm} km > ${maxAllowed} km)`,
        reason: `Tu ubicación está a ${distKm} km y supera el radio máximo de cobertura (${maxAllowed} km).`,
      };
    }
  }

  const fallbackZone = zones[0];
  return {
    available: true,
    feeUsd: Math.max(0, round2(fallbackZone.priceUsd)),
    zoneLabel: `${fallbackZone.name} (referencial)`,
  };
}

export function canBuyerCancelDirectly(status: SubOrderStatus): boolean {
  return (
    status === 'Pago pendiente' ||
    status === 'Comprobante enviado' ||
    status === 'Pago en verificación' ||
    status === 'Pago aprobado' ||
    status === 'Pedido recibido por la tienda'
  );
}

const SELLER_TRANSITIONS: Partial<Record<SubOrderStatus, SubOrderStatus[]>> = {
  'Pago aprobado': ['Pedido recibido por la tienda', 'Rechazado por tienda'],
  'Pedido recibido por la tienda': ['Preparando pedido', 'Rechazado por tienda'],
  'Preparando pedido': ['En camino'],
  'En camino': ['Entregado'],
};

export function isValidSubOrderTransition(
  fromStatus: SubOrderStatus,
  toStatus: SubOrderStatus,
  actor: 'buyer' | 'seller' | 'admin'
): boolean {
  if (fromStatus === toStatus) return false;
  if (
    fromStatus === 'Entregado' ||
    fromStatus === 'Recepción confirmada' ||
    fromStatus === 'Cancelado' ||
    fromStatus === 'Rechazado por tienda'
  ) {
    if (actor === 'admin' && fromStatus === 'Entregado' && toStatus === 'Cancelado') {
      return true;
    }
    return false;
  }

  if (actor === 'seller') {
    // Sellers can NEVER mark a payment approved or cancel buyer orders
    return (SELLER_TRANSITIONS[fromStatus] || []).includes(toStatus);
  }

  if (actor === 'buyer') {
    if (toStatus === 'Cancelado') return canBuyerCancelDirectly(fromStatus);
    return false;
  }

  // Admin can handle payment verification transitions and dispute cancellations
  const adminTransitions: Partial<Record<SubOrderStatus, SubOrderStatus[]>> = {
    'Pago pendiente': ['Comprobante enviado', 'Pago en verificación', 'Cancelado'],
    'Comprobante enviado': ['Pago en verificación', 'Pago aprobado', 'Pago pendiente', 'Cancelado'],
    'Pago en verificación': ['Pago aprobado', 'Pago pendiente', 'Cancelado'],
    'Pago aprobado': ['Pedido recibido por la tienda', 'Cancelado'],
    'Pedido recibido por la tienda': ['Preparando pedido', 'Cancelado'],
    'Preparando pedido': ['En camino', 'Cancelado'],
    'En camino': ['Entregado', 'Cancelado'],
  };
  return (adminTransitions[fromStatus] || []).includes(toStatus);
}

export function defaultNotificationPreferences(): NotificationPreferences {
  return {
    registro_aprobado_rechazado: true,
    verificacion_identidad: true,
    pago_recibido: true,
    pago_verificado_rechazado: true,
    pedido_confirmado: true,
    pedido_preparando: true,
    pedido_en_camino: true,
    pedido_entregado: true,
    pedido_cancelado: true,
    reembolso_procesado: true,
    transferencia_comercio: true,
    soporte_tickets: true,
  };
}

export function normalizePhoneVEInput(value: string): string | null {
  let digits = (value || '').replace(/\D/g, '');
  if (digits.startsWith('58')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return /^(412|414|424|416|426|422|2\d{2})\d{7}$/.test(digits) ? `+58${digits}` : null;
}

export function normalizeBuyerIdentifier(rawInput: string): {
  kind: 'email' | 'phone';
  normalized: string;
} | null {
  const trimmed = (rawInput || '').trim();
  if (!trimmed || trimmed.length > 160) return null;
  if (trimmed.includes('@')) {
    const email = trimmed.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { kind: 'email', normalized: email } : null;
  }
  const phone = normalizePhoneVEInput(trimmed);
  return phone ? { kind: 'phone', normalized: phone } : null;
}

export function normalizeSearchText(value: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeBarcodeValue(raw: string): string {
  return (raw || '').trim().replace(/\s+/g, '').slice(0, 64);
}

export function isValidProductBarcode(raw: string): boolean {
  const normalized = normalizeBarcodeValue(raw);
  return /^[A-Za-z0-9\-_.]{4,64}$/.test(normalized);
}

export function scoreProductSearchMatch(
  product: {
    name?: string;
    description?: string;
    barcode?: string;
    category?: string;
    subcategory?: string;
    storeName?: string;
  },
  rawQuery: string
): number {
  const cleanQuery = normalizeSearchText(rawQuery);
  if (!cleanQuery) return 1;

  const collapseDots = (v: string) => normalizeSearchText((v || '').replace(/\./g, ''));
  const compactQuery = collapseDots(rawQuery);
  const tokens = cleanQuery.split(' ').filter(Boolean);
  if (tokens.length === 0) return 1;

  const name = normalizeSearchText(product.name || '');
  const nameCollapsed = collapseDots(product.name || '');
  const barcode = normalizeSearchText(product.barcode || '');
  const subcategory = normalizeSearchText(product.subcategory || '');
  const category = normalizeSearchText(product.category || '');
  const storeName = normalizeSearchText(product.storeName || '');
  const description = normalizeSearchText(product.description || '');
  const combined = `${name} ${barcode} ${subcategory} ${category} ${storeName} ${description}`;
  const combinedCollapsed = `${nameCollapsed} ${barcode} ${collapseDots(product.subcategory || '')} ${collapseDots(product.category || '')} ${collapseDots(product.storeName || '')} ${collapseDots(product.description || '')}`;
  const combinedCompact = combined.replace(/\s+/g, '');

  for (const token of tokens) {
    const matched =
      combined.includes(token) ||
      combinedCollapsed.includes(token) ||
      (token.length >= 3 && combinedCompact.includes(token));
    if (!matched) {
      return 0;
    }
  }

  let score = 10;
  if (barcode && (barcode === cleanQuery || barcode === compactQuery)) score += 250;
  if (name === cleanQuery || nameCollapsed === compactQuery) score += 200;
  else if (name.startsWith(cleanQuery) || nameCollapsed.startsWith(compactQuery)) score += 120;
  else if (name.includes(cleanQuery) || nameCollapsed.includes(compactQuery)) score += 80;

  for (const token of tokens) {
    if (barcode && barcode.includes(token)) score += 45;
    if (name.includes(token) || nameCollapsed.includes(token)) score += 35;
    if (subcategory.includes(token)) score += 18;
    if (category.includes(token)) score += 14;
    if (storeName.includes(token)) score += 12;
    if (description.includes(token)) score += 5;
  }
  return score;
}

/**
 * Formats a Date as local YYYY-MM-DD (never UTC-shifted).
 */
export function formatLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Formats a Date as local YYYY-MM-DDTHH:mm for <input type="datetime-local" />.
 */
export function formatLocalDateTimeInput(date: Date = new Date()): string {
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${formatLocalDateKey(date)}T${h}:${min}`;
}

