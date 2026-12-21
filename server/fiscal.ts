import type { DocType, SeniatVerificationResult } from '../src/types.ts';

/**
 * SENIAT Venezuela regulatory baseline (verified from official Gacetas / publications).
 *
 * IMPORTANT:
 * - No public, officially documented developer REST API exists for automated RIF lookups.
 * - Legacy undocumented XML endpoint `contribuyente.seniat.gob.ve/getContribuyente/getrif`
 *   (especially over plaintext http://) is NOT used to assign verified status.
 * - Official fiscal invoicing emission is DISABLED until the legal/tax model,
 *   company fiscal data, and authorized imprenta digital contract/credentials are configured.
 */
export const SENIAT_REGULATORY_BASELINE = {
  portalUrl: 'https://www.seniat.gob.ve/',
  declaracionesUrl: 'https://declaraciones.seniat.gob.ve/',
  officialRifRestApiAvailable: false,
  officialDigitalEmissionEnabled: false,
  regulations: [
    {
      id: 'SNAT/2024/000102',
      gazette: 'G.O. N° 43.032 (19 dic 2024)',
      status: 'vigente_en_transicion',
      summary: 'Emisión de facturas y documentos fiscales por medios digitales vía imprenta digital autorizada; conservación digital por 10 años.',
    },
    {
      id: 'SNAT/2024/000121',
      gazette: 'G.O. N° 43.032 (19 dic 2024)',
      status: 'derogada',
      summary: 'Homologación de proveedores de sistemas informáticos — DEROGADA íntegramente por SNAT/2026/00084 (G.O. N° 43.435, 12 ago 2026).',
    },
    {
      id: 'SNAT/2026/00093',
      gazette: 'G.O. N° 43.484 (21 oct 2026)',
      status: 'vacatio_legis_180_dias',
      summary: 'Nueva providencia general de facturación (vigencia estimada ~abril 2027): libre elección entre medios digitales autorizados o máquinas fiscales; talonarios físicos solo para contingencia.',
    },
  ],
} as const;

export type CanonicalFiscalStatus =
  | 'pending'
  | 'verified'
  | 'rejected'
  | 'manual_review'
  | 'unavailable';

export type FiscalDocumentKind =
  | 'factura_fiscal_emitida'
  | 'representacion_impresa'
  | 'borrador_fiscal'
  | 'comprobante_interno_alexpress'
  | 'comprobante_pago';

export type FiscalDocumentState =
  | 'borrador'
  | 'pendiente_configuracion'
  | 'bloqueado_sin_imprenta'
  | 'emitida'
  | 'anulada';

export type FiscalIssuerType = 'comercio' | 'plataforma_alexpress';

export type FiscalTaxpayerType =
  | 'ordinario'
  | 'especial'
  | 'formal'
  | 'persona_natural'
  | 'sin_definir';

export interface RifVerificationAuditEntry {
  rifNormalized: string;
  docType: DocType;
  previousStatus: CanonicalFiscalStatus;
  newStatus: CanonicalFiscalStatus;
  source: 'math_check' | 'format_check' | 'seniat_portal_manual' | 'admin_manual_review' | 'authorized_provider';
  reference: string | null;
  notes: string;
  actorUid: string;
  actorRole: 'admin' | 'super_admin' | 'system';
  checkedAt: string;
  officialVerification: boolean;
}

export interface SubOrderFiscalDraftInput {
  subOrderId: string;
  purchaseId: string;
  buyerUid: string;
  merchantId: string;
  merchantStoreName: string;
  merchantRif?: string | null;
  merchantRazonSocial?: string | null;
  merchantFiscalStatus?: CanonicalFiscalStatus;
  productsSubtotalUsd: number;
  deliveryFeeUsd: number;
  currencyCode?: 'USD' | 'VES';
  exchangeRateBcv?: number | null;
  items: Array<{
    productId: string;
    merchantId: string;
    title: string;
    quantity: number;
    unitPriceUsd: number;
  }>;
  createdAt?: string;
}

export interface FiscalDraftDocument {
  id: string;
  kind: FiscalDocumentKind;
  state: FiscalDocumentState;
  isLegallyValidFiscalInvoice: false;
  legalNotice: string;
  issuerType: FiscalIssuerType;
  issuerId: string;
  issuerName: string;
  issuerRif: string | null;
  issuerFiscalStatus: CanonicalFiscalStatus;
  buyerUid: string;
  purchaseId: string;
  subOrderId: string;
  numeroFacturaFiscal: null;
  numeroControlFiscal: null;
  imprentaDigitalAutorizada: null;
  productsSubtotalUsd: number;
  deliveryFeeUsd: number;
  commissionRateProductsOnly: 0.2;
  merchantNetRateProductsOnly: 0.8;
  deliveryCommissionRate: 0;
  alexpressCommissionUsd: number;
  merchantNetProductsUsd: number;
  taxBreakdownStatus: 'pendiente_configuracion_fiscal';
  ivaRate: null;
  ivaAmountUsd: null;
  igtfAmountUsd: null;
  retencionesStatus: 'pendiente_configuracion_fiscal';
  exchangeRateBcv: number | null;
  currencyCode: 'USD' | 'VES';
  items: Array<{
    productId: string;
    title: string;
    quantity: number;
    unitPriceUsd: number;
    lineTotalUsd: number;
  }>;
  createdAt: string;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * SENIAT Modulo-11 check digit calculation for Venezuelan RIFs.
 * This ONLY validates mathematical format — it does NOT verify taxpayer registration in SENIAT.
 */
export function computeSeniatCheckDigit(letter: string, eightDigits: string): number {
  const letterValues: Record<string, number> = {
    V: 4,
    E: 8,
    J: 12,
    C: 12,
    P: 16,
    G: 20,
  };
  const weights = [3, 2, 7, 6, 5, 4, 3, 2];
  const base = letterValues[letter.toUpperCase()];
  if (!base || !/^\d{8}$/.test(eightDigits)) return -1;
  let sum = base;
  for (let i = 0; i < 8; i++) {
    sum += Number(eightDigits[i]) * weights[i];
  }
  const rem = 11 - (sum % 11);
  return rem >= 10 ? 0 : rem;
}

export interface ExtendedSeniatValidationResult extends SeniatVerificationResult {
  fiscalStatus: CanonicalFiscalStatus;
  officialVerificationAvailable: false;
  checkedAt: string;
  portalUrl: string;
}

/**
 * Validates Venezuelan RIF / Cédula format and Modulo-11 check digit locally.
 * NEVER claims official SENIAT verification (`verified`) because no official open
 * developer REST API exists and undocumented scraping / HTTP endpoints are unsafe.
 */
export function validateSeniatDocumentFormat(
  docType: DocType,
  rawNumber: string,
  nowIso = new Date().toISOString()
): ExtendedSeniatValidationResult {
  const compact = String(rawNumber || '').trim().toUpperCase().replace(/[.\s-]/g, '');

  if (docType === 'RIF') {
    const match = compact.match(/^([JVEGPC])(\d{6,8})(\d)$/);
    if (!match) {
      const looksLikeCedula = /^[VE]?\d{6,9}$/.test(compact);
      return {
        valid: false,
        normalized: compact,
        docType,
        status: 'invalid_format',
        fiscalStatus: 'rejected',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'format_check',
        officialVerificationAvailable: false,
        checkedAt: nowIso,
        portalUrl: SENIAT_REGULATORY_BASELINE.declaracionesUrl,
        message: looksLikeCedula
          ? 'Formato de RIF incompleto (falta la letra J/V/E/G/P o el dígito verificador final). Si es Cédula sin RIF, cambia el selector a "Cédula".'
          : 'Formato de RIF inválido. Usa el formato J-12345678-9 (o V/E/G/P/C).',
      };
    }

    const [, letter, rawBody, digitChar] = match;
    const bodyDigits = rawBody.padStart(8, '0');
    const normalized = `${letter}-${bodyDigits}-${digitChar}`;
    const expectedDigit = computeSeniatCheckDigit(letter, bodyDigits);

    if (expectedDigit !== Number(digitChar)) {
      return {
        valid: false,
        normalized,
        docType,
        status: 'invalid_digit',
        fiscalStatus: 'rejected',
        taxpayerName: null,
        ivaAgent: null,
        ivaContributor: null,
        source: 'math_check',
        officialVerificationAvailable: false,
        checkedAt: nowIso,
        portalUrl: SENIAT_REGULATORY_BASELINE.declaracionesUrl,
        message: `El dígito verificador del RIF ${normalized} no coincide con el cálculo Módulo-11 del SENIAT (debería terminar en -${expectedDigit}).`,
      };
    }

    return {
      valid: true,
      normalized,
      docType,
      status: 'valid_format_seniat_unreachable',
      fiscalStatus: 'pending',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'math_check',
      officialVerificationAvailable: false,
      checkedAt: nowIso,
      portalUrl: SENIAT_REGULATORY_BASELINE.declaracionesUrl,
      message: `Formato y dígito verificador de RIF ${normalized} válidos. Estado fiscal: PENDIENTE DE VERIFICACIÓN MANUAL (el SENIAT no ofrece API pública oficial abierta; validar manualmente en declaraciones.seniat.gob.ve).`,
    };
  }

  const match = compact.match(/^([VE])?(\d{6,9})$/);
  if (!match) {
    return {
      valid: false,
      normalized: compact,
      docType,
      status: 'invalid_format',
      fiscalStatus: 'rejected',
      taxpayerName: null,
      ivaAgent: null,
      ivaContributor: null,
      source: 'format_check',
      officialVerificationAvailable: false,
      checkedAt: nowIso,
      portalUrl: SENIAT_REGULATORY_BASELINE.declaracionesUrl,
      message: 'Formato de Cédula inválido. Usa V-12345678, E-12345678 o solo los dígitos.',
    };
  }

  const letter = match[1] || 'V';
  const numStr = match[2];
  const normalized = `${letter}-${numStr}`;
  const padded8 = numStr.padStart(8, '0').slice(-8);
  const checkDigit = computeSeniatCheckDigit(letter, padded8);
  const derivedRif = `${letter}-${padded8}-${checkDigit}`;

  return {
    valid: true,
    normalized,
    derivedRif,
    docType,
    status: 'valid_format_seniat_unreachable',
    fiscalStatus: 'pending',
    taxpayerName: null,
    ivaAgent: null,
    ivaContributor: null,
    source: 'math_check',
    officialVerificationAvailable: false,
    checkedAt: nowIso,
    portalUrl: SENIAT_REGULATORY_BASELINE.declaracionesUrl,
    message: `Formato de Cédula ${normalized} válido (RIF derivado ${derivedRif}). Estado fiscal: PENDIENTE DE VERIFICACIÓN MANUAL.`,
  };
}

/**
 * Strictly enforces RBAC & evidence before recording a RIF fiscal review decision.
 * Merchants and buyers can NEVER mark a RIF as `verified`.
 */
export function buildRifVerificationAuditEntry(params: {
  rifNormalized: string;
  docType: DocType;
  previousStatus: CanonicalFiscalStatus;
  newStatus: CanonicalFiscalStatus;
  source: RifVerificationAuditEntry['source'];
  reference?: string | null;
  notes?: string;
  actorUid: string;
  actorRole: 'buyer' | 'merchant' | 'admin' | 'super_admin' | 'system';
  nowIso?: string;
}): RifVerificationAuditEntry {
  const isAdmin = params.actorRole === 'admin' || params.actorRole === 'super_admin';
  if (!isAdmin && params.newStatus === 'verified') {
    throw new Error('Solo un administrador autorizado puede marcar un RIF como verificado tras revisión.');
  }
  if (!isAdmin && params.actorRole !== 'system') {
    throw new Error('No tienes permisos para cambiar el estado fiscal de un comercio.');
  }

  const cleanRef = (params.reference || '').trim() || null;
  if (params.newStatus === 'verified') {
    if (params.source === 'math_check' || params.source === 'format_check') {
      throw new Error('La validación de formato o dígito verificador NO equivale a verificación oficial del SENIAT.');
    }
    if (!cleanRef || cleanRef.length < 4) {
      throw new Error('Debes indicar el número de comprobante o referencia de la consulta oficial para marcar el RIF como verificado.');
    }
  }

  const formatCheck = validateSeniatDocumentFormat(params.docType, params.rifNormalized);
  if (!formatCheck.valid && params.newStatus === 'verified') {
    throw new Error('No se puede verificar un RIF con formato o dígito verificador inválido.');
  }

  return {
    rifNormalized: formatCheck.normalized,
    docType: params.docType,
    previousStatus: params.previousStatus,
    newStatus: params.newStatus,
    source: params.source,
    reference: cleanRef,
    notes: String(params.notes || '').trim().slice(0, 500),
    actorUid: params.actorUid,
    actorRole: params.actorRole === 'super_admin' ? 'super_admin' : params.actorRole === 'admin' ? 'admin' : 'system',
    checkedAt: params.nowIso || new Date().toISOString(),
    officialVerification: params.newStatus === 'verified' && params.source === 'authorized_provider',
  };
}

/**
 * Prevents fabricating legally valid fiscal invoices without official SENIAT
 * digital printing integration and confirmed legal/tax parameters.
 */
export function assertFiscalEmissionAllowed(config: {
  officialEmissionEnabled: boolean;
  imprentaDigitalConfigured: boolean;
  companyRif?: string | null;
  taxRulesConfirmed: boolean;
}): void {
  if (!config.officialEmissionEnabled) {
    throw new Error(
      'Emisión de factura fiscal deshabilitada: pendiente de configuración legal/tributaria y contratación de imprenta digital autorizada por el SENIAT.'
    );
  }
  if (!config.imprentaDigitalConfigured) {
    throw new Error('Falta configurar y autorizar una imprenta digital homologada por el SENIAT.');
  }
  if (!config.companyRif || !validateSeniatDocumentFormat('RIF', config.companyRif).valid) {
    throw new Error('El RIF del emisor fiscal no está configurado o es inválido.');
  }
  if (!config.taxRulesConfirmed) {
    throw new Error('Las alícuotas de IVA, exenciones, IGTF y retenciones deben confirmarse antes de emitir facturas fiscales.');
  }
}

/**
 * Builds a strictly isolated per-store pre-fiscal draft (`borrador_fiscal`) or
 * internal receipt (`comprobante_interno_alexpress`).
 *
 * Enforces:
 * - Single merchant per draft (NEVER merges multi-store purchases into one fake issuer).
 * - 20% commission on products ONLY / 80% store net / 0% commission on delivery.
 * - Zero fabricated control numbers, invoice numbers, or tax rates.
 */
export function buildSubOrderFiscalDraft(
  input: SubOrderFiscalDraftInput,
  kind: 'borrador_fiscal' | 'comprobante_interno_alexpress' = 'borrador_fiscal'
): FiscalDraftDocument {
  if (!input.subOrderId || !input.purchaseId || !input.buyerUid || !input.merchantId) {
    throw new Error('Faltan identificadores obligatorios del subpedido para generar el borrador.');
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('El subpedido no contiene productos.');
  }

  for (const item of input.items) {
    if (item.merchantId !== input.merchantId) {
      throw new Error(
        'No se pueden mezclar productos de distintos comercios en un mismo documento o borrador fiscal.'
      );
    }
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new Error('Cantidad de producto inválida.');
    }
    if (!Number.isFinite(item.unitPriceUsd) || item.unitPriceUsd < 0) {
      throw new Error('Precio unitario inválido.');
    }
  }

  const productsSubtotalUsd = round2(Math.max(0, Number(input.productsSubtotalUsd) || 0));
  const deliveryFeeUsd = round2(Math.max(0, Number(input.deliveryFeeUsd) || 0));
  const alexpressCommissionUsd = round2(productsSubtotalUsd * 0.2);
  const merchantNetProductsUsd = round2(productsSubtotalUsd - alexpressCommissionUsd);

  return {
    id: `${kind === 'borrador_fiscal' ? 'draft' : 'rcpt'}_${input.subOrderId}`,
    kind,
    state: 'borrador',
    isLegallyValidFiscalInvoice: false,
    legalNotice:
      kind === 'borrador_fiscal'
        ? 'BORRADOR INTERNO — NO VÁLIDO COMO FACTURA FISCAL SENIAT. Sin número de factura ni número de control fiscal.'
        : 'COMPROBANTE INTERNO DE ALEXPRESSVE — NO ES FACTURA FISCAL.',
    issuerType: 'comercio',
    issuerId: input.merchantId,
    issuerName: input.merchantRazonSocial?.trim() || input.merchantStoreName,
    issuerRif: input.merchantRif?.trim() || null,
    issuerFiscalStatus: input.merchantFiscalStatus || 'pending',
    buyerUid: input.buyerUid,
    purchaseId: input.purchaseId,
    subOrderId: input.subOrderId,
    numeroFacturaFiscal: null,
    numeroControlFiscal: null,
    imprentaDigitalAutorizada: null,
    productsSubtotalUsd,
    deliveryFeeUsd,
    commissionRateProductsOnly: 0.2,
    merchantNetRateProductsOnly: 0.8,
    deliveryCommissionRate: 0,
    alexpressCommissionUsd,
    merchantNetProductsUsd,
    taxBreakdownStatus: 'pendiente_configuracion_fiscal',
    ivaRate: null,
    ivaAmountUsd: null,
    igtfAmountUsd: null,
    retencionesStatus: 'pendiente_configuracion_fiscal',
    exchangeRateBcv:
      typeof input.exchangeRateBcv === 'number' && input.exchangeRateBcv > 0
        ? input.exchangeRateBcv
        : null,
    currencyCode: input.currencyCode === 'VES' ? 'VES' : 'USD',
    items: input.items.map((item) => ({
      productId: item.productId,
      title: item.title,
      quantity: item.quantity,
      unitPriceUsd: round2(item.unitPriceUsd),
      lineTotalUsd: round2(item.quantity * item.unitPriceUsd),
    })),
    createdAt: input.createdAt || new Date().toISOString(),
  };
}

/**
 * Generates an internal commission summary strictly for AlExpressVE's 20% fee on products only.
 * Never includes delivery (0% commission) and never pretends to be a legal fiscal invoice.
 */
export function buildPlatformCommissionReceipt(input: {
  subOrderId: string;
  purchaseId: string;
  merchantId: string;
  merchantStoreName: string;
  merchantRif?: string | null;
  productsSubtotalUsd: number;
  deliveryFeeUsd: number;
  alexpressRif?: string | null;
  alexpressRazonSocial?: string | null;
  createdAt?: string;
}): {
  id: string;
  kind: 'comprobante_interno_alexpress';
  state: 'borrador';
  isLegallyValidFiscalInvoice: false;
  legalNotice: string;
  issuerType: 'plataforma_alexpress';
  recipientMerchantId: string;
  recipientMerchantName: string;
  recipientMerchantRif: string | null;
  issuerRif: string | null;
  issuerName: string;
  subOrderId: string;
  purchaseId: string;
  productsBaseUsd: number;
  deliveryExcludedUsd: number;
  commissionRate: 0.2;
  commissionUsd: number;
  taxBreakdownStatus: 'pendiente_configuracion_fiscal';
  createdAt: string;
} {
  const productsBaseUsd = round2(Math.max(0, Number(input.productsSubtotalUsd) || 0));
  const deliveryExcludedUsd = round2(Math.max(0, Number(input.deliveryFeeUsd) || 0));
  return {
    id: `comm_${input.subOrderId}`,
    kind: 'comprobante_interno_alexpress',
    state: 'borrador',
    isLegallyValidFiscalInvoice: false,
    legalNotice:
      'RESUMEN INTERNO DE COMISIÓN (20% SOLO PRODUCTOS, 0% DELIVERY) — NO ES FACTURA FISCAL.',
    issuerType: 'plataforma_alexpress',
    recipientMerchantId: input.merchantId,
    recipientMerchantName: input.merchantStoreName,
    recipientMerchantRif: input.merchantRif?.trim() || null,
    issuerRif: input.alexpressRif?.trim() || null,
    issuerName: input.alexpressRazonSocial?.trim() || 'AlExpressVE (razón social pendiente)',
    subOrderId: input.subOrderId,
    purchaseId: input.purchaseId,
    productsBaseUsd,
    deliveryExcludedUsd,
    commissionRate: 0.2,
    commissionUsd: round2(productsBaseUsd * 0.2),
    taxBreakdownStatus: 'pendiente_configuracion_fiscal',
    createdAt: input.createdAt || new Date().toISOString(),
  };
}

export function canUserReadFiscalDocument(
  user: { uid: string; role: 'buyer' | 'merchant' | 'admin' | 'super_admin' },
  doc: { buyerUid: string; issuerId: string; issuerType: FiscalIssuerType }
): boolean {
  if (user.role === 'admin' || user.role === 'super_admin') return true;
  if (user.role === 'buyer') return user.uid === doc.buyerUid;
  if (user.role === 'merchant') return doc.issuerType === 'comercio' && user.uid === doc.issuerId;
  return false;
}

export function canModifyFiscalDocument(
  user: { role: 'buyer' | 'merchant' | 'admin' | 'super_admin' },
  doc: { state: FiscalDocumentState; isLegallyValidFiscalInvoice: boolean }
): boolean {
  // Issued fiscal documents are strictly immutable — even admins cannot silently edit them.
  if (doc.state === 'emitida' || doc.state === 'anulada' || doc.isLegallyValidFiscalInvoice) {
    return false;
  }
  return user.role === 'admin' || user.role === 'super_admin';
}
