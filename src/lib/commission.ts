import type {
  DeliveryConfig,
  MerchantStrikeEntry,
  NotificationPreferences,
  StoreLocation,
  StoreScheduleDay,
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
  const safeProductsCents = Number.isFinite(productsSubtotalUsd)
    ? Math.max(0, Math.round((productsSubtotalUsd + Number.EPSILON) * 100))
    : 0;
  const safeDeliveryCents = Number.isFinite(deliveryCostUsd)
    ? Math.max(0, Math.round((deliveryCostUsd + Number.EPSILON) * 100))
    : 0;
  const safeRate = Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : 0;

  // Exact integer-cent split: 20% commission on products ONLY; store receives exact remainder (80%).
  const commissionCents = Math.round(safeProductsCents * PRODUCT_COMMISSION_RATE);
  const storeNetCents = safeProductsCents - commissionCents;
  const totalChargeCents = safeProductsCents + safeDeliveryCents;
  const totalChargeVesCents = safeRate > 0 ? Math.round(totalChargeCents * safeRate) : 0;

  return {
    productsSubtotalUsd: safeProductsCents / 100,
    deliveryCostUsd: safeDeliveryCents / 100,
    alExpressCommissionUsd: commissionCents / 100,
    storeNetProductsUsd: storeNetCents / 100,
    totalChargeUsd: totalChargeCents / 100,
    totalChargeVes: totalChargeVesCents / 100,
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
    alerta_stock: true,
    alerta_antifraude: true,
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

export function levenshteinDistance(a: string, b: string): number {
  const left = normalizeSearchText(a).replace(/\s+/g, '');
  const right = normalizeSearchText(b).replace(/\s+/g, '');
  if (!left) return right.length;
  if (!right) return left.length;
  const rows = left.length + 1;
  const cols = right.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0));
  for (let i = 0; i < rows; i += 1) dp[i][0] = i;
  for (let j = 0; j < cols; j += 1) dp[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[left.length][right.length];
}

export function scoreStoreSearchMatch(
  store: {
    storeName?: string;
    slug?: string;
    description?: string;
    address?: string;
  },
  rawQuery: string
): { score: number; fuzzyMatch: boolean } {
  const cleanQuery = normalizeSearchText(rawQuery);
  if (!cleanQuery) return { score: 1, fuzzyMatch: false };

  const name = normalizeSearchText(store.storeName || '');
  const slug = normalizeSearchText((store.slug || '').replace(/-/g, ' '));
  const address = normalizeSearchText(store.address || '');
  const description = normalizeSearchText(store.description || '');
  const combined = `${name} ${slug} ${address} ${description}`;
  const tokens = cleanQuery.split(' ').filter(Boolean);

  if (name === cleanQuery) return { score: 300, fuzzyMatch: false };
  if (name.startsWith(cleanQuery)) return { score: 220, fuzzyMatch: false };
  if (name.includes(cleanQuery)) return { score: 160, fuzzyMatch: false };

  const allTokensExact = tokens.every((t) => combined.includes(t));
  if (allTokensExact) {
    let score = 90;
    for (const t of tokens) {
      if (name.includes(t)) score += 30;
      else if (address.includes(t)) score += 15;
    }
    return { score, fuzzyMatch: false };
  }

  // Fuzzy fallback for misspellings / typos ("si se equivoca, busca tiendas parecidas")
  const nameWords = name.split(' ').filter(Boolean);
  let bestScore = 0;
  const fullDist = levenshteinDistance(cleanQuery, name);
  const maxLen = Math.max(cleanQuery.replace(/\s+/g, '').length, name.replace(/\s+/g, '').length, 1);
  const fullRatio = 1 - fullDist / maxLen;
  if (fullRatio >= 0.45) {
    bestScore = Math.max(bestScore, Math.round(fullRatio * 85));
  }

  for (const qTok of tokens) {
    if (qTok.length < 2) continue;
    for (const w of nameWords) {
      const dist = levenshteinDistance(qTok, w);
      const limit = qTok.length <= 4 ? 1 : qTok.length <= 7 ? 2 : 3;
      if (dist <= limit) {
        bestScore = Math.max(bestScore, 55 - dist * 10);
      }
    }
  }

  return bestScore > 0 ? { score: bestScore, fuzzyMatch: true } : { score: 0, fuzzyMatch: false };
}

function getVenezuelaClockParts(now: Date): { dayKey: StoreScheduleDay['day']; minutes: number } {
  const utcMs = now.getTime() - 4 * 60 * 60 * 1000;
  const veDate = new Date(utcMs);
  const dayNames: StoreScheduleDay['day'][] = ['Dom', 'Lun', 'Mar', 'Mie', 'Jue', 'Vie', 'Sab'];
  return {
    dayKey: dayNames[veDate.getUTCDay()] || 'Lun',
    minutes: veDate.getUTCHours() * 60 + veDate.getUTCMinutes(),
  };
}

function parseHHMMToMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

export function isStoreOpenNow(
  schedule?: StoreScheduleDay[] | null,
  now: Date = new Date()
): { isOpen: boolean; label: string } {
  if (!Array.isArray(schedule) || schedule.length === 0) {
    return { isOpen: true, label: 'Abierta ahora' };
  }
  const { dayKey, minutes } = getVenezuelaClockParts(now);
  const today = schedule.find((d) => d.day === dayKey);
  if (!today) {
    return { isOpen: true, label: 'Abierta ahora' };
  }
  if (!today.open) {
    return { isOpen: false, label: `Cerrada hoy (${dayKey})` };
  }
  const fromMin = parseHHMMToMinutes(today.from);
  const toMin = parseHHMMToMinutes(today.to);
  if (fromMin === null || toMin === null) {
    return { isOpen: true, label: 'Abierta ahora' };
  }
  if (fromMin === toMin) {
    return { isOpen: true, label: 'Abierta 24 horas' };
  }
  const isOpen =
    toMin > fromMin
      ? minutes >= fromMin && minutes <= toMin
      : minutes >= fromMin || minutes <= toMin;
  return isOpen
    ? { isOpen: true, label: `Abierta ahora · cierra ${today.to}` }
    : {
        isOpen: false,
        label:
          minutes < fromMin
            ? `Cerrada ahora · abre ${today.from}`
            : `Cerrada ahora · cerró ${today.to}`,
      };
}

export function calculateCartItemEffectivePricing(params: {
  unitPriceUsd: number;
  quantity: number;
  bulkDiscountMinQty?: number | null;
  bulkDiscountPercent?: number | null;
}): {
  effectiveUnitPriceUsd: number;
  lineSubtotalUsd: number;
  discountAppliedPercent: number;
  savedUsd: number;
} {
  const baseUnit = Math.max(0, round2(params.unitPriceUsd));
  const qty = Math.max(1, Math.floor(params.quantity || 1));
  const minQty = Number(params.bulkDiscountMinQty || 0);
  const discPct = Number(params.bulkDiscountPercent || 0);
  const qualifies =
    Number.isFinite(minQty) &&
    minQty >= 2 &&
    Number.isFinite(discPct) &&
    discPct > 0 &&
    discPct <= 80 &&
    qty >= minQty;

  if (!qualifies) {
    return {
      effectiveUnitPriceUsd: baseUnit,
      lineSubtotalUsd: round2(baseUnit * qty),
      discountAppliedPercent: 0,
      savedUsd: 0,
    };
  }
  const effectiveUnit = round2(baseUnit * (1 - discPct / 100));
  const lineSubtotal = round2(effectiveUnit * qty);
  const regularSubtotal = round2(baseUnit * qty);
  return {
    effectiveUnitPriceUsd: effectiveUnit,
    lineSubtotalUsd: lineSubtotal,
    discountAppliedPercent: round2(discPct),
    savedUsd: Math.max(0, round2(regularSubtotal - lineSubtotal)),
  };
}

export function isStrikeEntryActive(
  entry: MerchantStrikeEntry,
  nowMs: number = Date.now()
): boolean {
  if (entry.expired || entry.clearedAt) return false;
  if (!entry.expiresAt) return true;
  const expMs = Date.parse(entry.expiresAt);
  if (!Number.isFinite(expMs)) return true;
  return expMs > nowMs;
}

export function countActiveMerchantStrikes(
  history?: MerchantStrikeEntry[] | null,
  fallbackCount = 0,
  nowMs: number = Date.now()
): number {
  if (!Array.isArray(history) || history.length === 0) {
    return Math.max(0, Math.floor(Number(fallbackCount || 0)));
  }
  return history.filter((e) => isStrikeEntryActive(e, nowMs)).length;
}


