import crypto from 'crypto';
import { FieldValue, type DocumentReference, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  calculateStoreDeliveryFee,
  calculateSubOrderFinancials,
  round2,
} from '../src/lib/commission.ts';
import { isInsideVenezuela } from '../src/lib/venezuela.ts';
import type { DeliveryConfig, DeliveryZoneTariff, StoreLocation } from '../src/types.ts';
import { getFirebaseAdmin, isAdminClaimOrBootstrap } from './firebaseAdmin.ts';

export interface VerifiedTokenClaims {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  admin?: boolean;
  role?: string;
}

export interface AuthedRequest extends Request {
  uid?: string;
  claims?: VerifiedTokenClaims;
}

export interface HttpStatusError extends Error {
  status?: number;
}

function httpError(message: string, status: number): HttpStatusError {
  return Object.assign(new Error(message), { status });
}

export function parseStoreDeliveryConfigFromRaw(d: Record<string, unknown>): DeliveryConfig {
  const modeRaw = String(d.delivery_modo || (d.delivery_habilitado ? 'flat' : 'disabled'));
  const mode: DeliveryConfig['mode'] =
    modeRaw === 'free' || modeRaw === 'flat' || modeRaw === 'zones' || modeRaw === 'disabled'
      ? modeRaw
      : d.delivery_habilitado
        ? 'flat'
        : 'disabled';
  const rawZones = Array.isArray(d.delivery_zonas) ? d.delivery_zonas : [];
  const zones: DeliveryZoneTariff[] = rawZones
    .filter((z): z is Record<string, unknown> => Boolean(z && typeof z === 'object'))
    .map((z, idx) => ({
      id: String(z.id || `zone_${idx + 1}`).slice(0, 64),
      name: String(z.name || z.nombre || 'Zona').slice(0, 80),
      cityOrState: String(z.cityOrState || z.ciudad_estado || '').slice(0, 80),
      priceUsd: Math.max(0, round2(Number(z.priceUsd ?? z.precio_usd ?? 0))),
      maxDistanceKm:
        typeof (z.maxDistanceKm ?? z.distancia_max_km) === 'number' &&
        Number(z.maxDistanceKm ?? z.distancia_max_km) > 0
          ? Number(z.maxDistanceKm ?? z.distancia_max_km)
          : undefined,
    }));
  const freeOverRaw = Number(d.delivery_gratis_desde_usd ?? d.freeOverUsd ?? 0);
  const flatFeeRaw = Number(d.delivery_tarifa_fija_usd ?? d.delivery_tarifa_usd ?? d.flatFeeUsd ?? 0);
  return {
    mode,
    flatFeeUsd: Number.isFinite(flatFeeRaw) ? Math.max(0, round2(flatFeeRaw)) : 0,
    freeOverUsd: Number.isFinite(freeOverRaw) && freeOverRaw > 0 ? round2(freeOverRaw) : undefined,
    zones,
  };
}

function getEffectiveUnitPrice(prod: Record<string, unknown>, qty: number): number {
  const rawPrice = Number(prod.precio_usd ?? 0);
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
    throw httpError('Precio inválido detectado en el producto.', 400);
  }
  const bulkMin = Number(prod.descuento_cantidad_min ?? 0);
  const bulkPct = Number(prod.descuento_cantidad_pct ?? 0);
  if (bulkMin >= 2 && qty >= Math.floor(bulkMin) && bulkPct > 0 && bulkPct < 100) {
    return Math.max(0.01, round2(rawPrice * (1 - bulkPct / 100)));
  }
  return round2(rawPrice);
}

function normalizeIdempotencyKey(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean) return '';
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(clean)) return '';
  return clean;
}

export function resolveRaffleEntryStatus(
  entry: Record<string, unknown>
): 'pendiente_conciliacion' | 'pendiente_verificacion' | 'confirmado' | 'rechazado' {
  const s = typeof entry.estado === 'string' ? entry.estado : '';
  if (s === 'confirmado' || s === 'rechazado' || s === 'pendiente_verificacion' || s === 'pendiente_conciliacion') {
    return s;
  }
  // Legacy entries without explicit status are NEVER auto-confirmed.
  return 'pendiente_conciliacion';
}

/**
 * Unbiased index selection in [0, count - 1] using HMAC-SHA256(seedHex, counter)
 * with rejection sampling to eliminate modulo bias.
 */
export function selectUnbiasedWinnerIndex(seedHex: string, count: number): number {
  if (!Number.isInteger(count) || count < 1) {
    throw httpError('No hay boletos elegibles para sortear.', 400);
  }
  if (count === 1) return 0;
  const maxUint32 = 0x100000000;
  const limit = maxUint32 - (maxUint32 % count);
  for (let counter = 0; counter < 1024; counter++) {
    const digest = crypto
      .createHmac('sha256', Buffer.from(seedHex, 'hex'))
      .update(`alexpressve-raffle-draw:${counter}`)
      .digest();
    const value = digest.readUInt32BE(0);
    if (value < limit) {
      return value % count;
    }
  }
  // Extremely unlikely fallback using CSPRNG
  return crypto.randomInt(0, count);
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function writeServerAudit(
  tx: Transaction,
  db: Firestore,
  payload: {
    actorUid: string;
    actorName: string;
    actorRole: 'comprador' | 'vendedor' | 'admin' | 'super_admin' | 'sistema';
    action: string;
    targetType: string;
    targetId: string;
    details: string;
    evidencePresent?: boolean;
  }
) {
  const ref = db.collection('audit_logs').doc();
  tx.set(ref, {
    actor_uid: payload.actorUid,
    actor_nombre: payload.actorName.slice(0, 120) || 'Sistema',
    actor_rol: payload.actorRole,
    accion: payload.action.slice(0, 80),
    tipo_objetivo: payload.targetType.slice(0, 60),
    objetivo_id: payload.targetId.slice(0, 128),
    detalles: payload.details.slice(0, 900),
    ...(payload.evidencePresent !== undefined ? { evidencia_presente: payload.evidencePresent } : {}),
    created_at: FieldValue.serverTimestamp(),
  });
}

function aggregateProductQuantities(rawItems: unknown): Map<string, number> {
  const totals = new Map<string, number>();
  if (!Array.isArray(rawItems)) return totals;
  for (const it of rawItems) {
    const rec = it as Record<string, unknown>;
    const productId = String(rec?.producto_id || rec?.productId || '').trim();
    const qty = Math.max(0, Math.floor(Number(rec?.cantidad ?? rec?.quantity ?? 0)));
    if (!productId || qty <= 0) continue;
    totals.set(productId, (totals.get(productId) || 0) + qty);
  }
  return totals;
}

function ensureAdminSdk(res: Response): Firestore | null {
  const { db, configured, error } = getFirebaseAdmin();
  if (!configured || !db) {
    res.status(503).json({
      error:
        error ||
        'Operación transaccional no disponible: Firebase Admin SDK requiere credenciales IAM configuradas en el servidor.',
      code: 'ADMIN_SDK_NOT_CONFIGURED',
    });
    return null;
  }
  return db;
}

/* ============================================================================
 * Exported Atomic Transactional Handlers (strictly ALL reads BEFORE writes)
 * ============================================================================ */

export interface CheckoutGroupInput {
  merchantId?: string;
  storeSlug?: string;
  items?: Array<{ productId?: string; quantity?: number }>;
}

export async function executeCreateOrderTransaction(
  db: Firestore,
  params: {
    uid: string;
    idempotencyKey: string;
    cleanAddress: string;
    lat: number;
    lng: number;
    paymentMethod: 'pago_movil' | 'transferencia';
    paymentBankOrigin: string;
    cleanRef: string;
    paymentDateTime: string;
    cleanProofUrl: string;
    rate: number;
    rateSource: string;
    groups: CheckoutGroupInput[];
  }
) {
  const buyerLocation: StoreLocation = { lat: params.lat, lng: params.lng, country: 'VE', source: 'map_click' };

  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS ---
    const idemRef = db.collection('idempotencias_checkout').doc(`${params.uid}_${params.idempotencyKey}`);
    const idemSnap = await tx.get(idemRef);
    if (idemSnap.exists) {
      return {
        ...(idemSnap.data() as {
          masterPurchaseId: string;
          subOrderIds: string[];
          grandTotalUsd: number;
          grandTotalVes: number;
          exchangeRate: number;
          rateSource: string;
        }),
        idempotentReplay: true,
      };
    }

    const buyerRef = db.collection('compradores_alexpress').doc(params.uid);
    const buyerSnap = await tx.get(buyerRef);
    if (!buyerSnap.exists) throw httpError('Perfil de comprador no encontrado.', 403);
    const buyerData = buyerSnap.data() || {};
    if (buyerData.cuenta_suspendida === true) {
      throw httpError('Tu cuenta de comprador está suspendida.', 403);
    }
    if (buyerData.kyc_estado !== 'approved') {
      throw httpError('Debes tener tu verificación KYC aprobada antes de comprar.', 403);
    }

    const validatedGroups: Array<{
      merchantId: string;
      storeSlug: string;
      items: Array<{ productId: string; qty: number }>;
    }> = [];
    const uniqueProductIds = new Set<string>();

    for (const g of params.groups) {
      const merchantId = String(g.merchantId || '').trim();
      const storeSlug = String(g.storeSlug || '').trim().toLowerCase();
      if (!merchantId || !Array.isArray(g.items) || g.items.length === 0 || g.items.length > 100) {
        throw httpError('Estructura de tienda o productos inválida.', 400);
      }
      const lineQtyMap = new Map<string, number>();
      for (const it of g.items) {
        const productId = String(it.productId || '').trim();
        const qty = Math.floor(Number(it.quantity));
        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(productId) || !Number.isInteger(qty) || qty < 1 || qty > 9999) {
          throw httpError('Producto o cantidad inválida.', 400);
        }
        lineQtyMap.set(productId, (lineQtyMap.get(productId) || 0) + qty);
        uniqueProductIds.add(productId);
      }
      validatedGroups.push({
        merchantId,
        storeSlug,
        items: Array.from(lineQtyMap.entries()).map(([productId, qty]) => ({ productId, qty })),
      });
    }

    // Read all stores before any writes
    const storeDataList: Array<Record<string, unknown>> = [];
    for (const vg of validatedGroups) {
      let storeData: Record<string, unknown> | null = null;
      if (vg.storeSlug && /^[a-z0-9-]+$/.test(vg.storeSlug)) {
        const storeSnap = await tx.get(db.collection('tiendas_publicas').doc(vg.storeSlug));
        if (storeSnap.exists && storeSnap.data()?.vendedor_uid === vg.merchantId) {
          storeData = storeSnap.data() || null;
        }
      }
      if (!storeData) {
        const qSnap = await tx.get(
          db.collection('tiendas_publicas').where('vendedor_uid', '==', vg.merchantId).limit(1)
        );
        storeData = qSnap.docs[0]?.data() || null;
      }
      if (!storeData || storeData.vendedor_uid !== vg.merchantId) {
        throw httpError('Una tienda del carrito no existe o no está publicada.', 400);
      }
      if (storeData.cuenta_suspendida === true) {
        throw httpError(`"${String(storeData.nombre_tienda || 'Tienda')}" está suspendida.`, 400);
      }
      storeDataList.push(storeData);
    }

    // Read all unique products before any writes
    const productCache = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of uniqueProductIds) {
      const prodRef = db.collection('productos_alexpress').doc(productId);
      const prodSnap = await tx.get(prodRef);
      if (!prodSnap.exists) {
        throw httpError('Un producto del carrito ya no existe en el catálogo.', 400);
      }
      productCache.set(productId, { ref: prodRef, data: prodSnap.data() || {} });
    }

    // --- VALIDATION & CALCULATION (no Firestore reads past this point) ---
    const totalRequestedQty = new Map<string, number>();
    const groupPlans: Array<{
      merchantId: string;
      storeSlug: string;
      storeName: string;
      zoneLabel: string;
      items: Array<Record<string, unknown>>;
      fin: ReturnType<typeof calculateSubOrderFinancials>;
    }> = [];

    for (let gi = 0; gi < validatedGroups.length; gi++) {
      const vg = validatedGroups[gi];
      const storeData = storeDataList[gi];
      let productsSubtotal = 0;
      const lineItems: Array<Record<string, unknown>> = [];

      for (const it of vg.items) {
        const cached = productCache.get(it.productId)!;
        const pData = cached.data;
        if (pData.vendedor_uid !== vg.merchantId) {
          throw httpError('Producto inválido o no pertenece a la tienda.', 400);
        }
        const approval = String(pData.estado_aprobacion || 'approved');
        if (pData.bloqueado_admin === true || approval !== 'approved') {
          throw httpError(`"${String(pData.nombre || 'Producto')}" no está aprobado para venta.`, 400);
        }
        const nextTotalQty = (totalRequestedQty.get(it.productId) || 0) + it.qty;
        const availStock = Number(pData.stock ?? 0);
        if (!Number.isFinite(availStock) || availStock < nextTotalQty) {
          throw httpError(`Stock insuficiente para "${String(pData.nombre || 'Producto')}".`, 409);
        }
        totalRequestedQty.set(it.productId, nextTotalQty);

        const unitPrice = getEffectiveUnitPrice(pData, it.qty);
        const lineSubtotal = round2(unitPrice * it.qty);
        productsSubtotal = round2(productsSubtotal + lineSubtotal);
        lineItems.push({
          producto_id: it.productId,
          nombre: String(pData.nombre || 'Producto').slice(0, 140),
          cantidad: it.qty,
          precio_usd: unitPrice,
          subtotal_usd: lineSubtotal,
          imagen_url: String(pData.foto_url || pData.imagen_url || ''),
        });
      }

      const storeLoc: StoreLocation | null =
        typeof storeData.ubicacion_lat === 'number' && typeof storeData.ubicacion_lng === 'number'
          ? { lat: storeData.ubicacion_lat, lng: storeData.ubicacion_lng, country: 'VE', source: 'map_click' }
          : null;
      const deliveryCalc = calculateStoreDeliveryFee({
        deliveryEnabled: Boolean(storeData.delivery_habilitado),
        deliveryConfig: parseStoreDeliveryConfigFromRaw(storeData),
        storeLocation: storeLoc,
        buyerLocation,
        buyerAddressText: params.cleanAddress,
        productsSubtotalUsd: productsSubtotal,
      });
      if (!deliveryCalc.available) {
        throw httpError(deliveryCalc.reason || 'La tienda no tiene delivery activo para tu ubicación.', 400);
      }

      // Strict commercial rule: 20% commission on products ONLY, 80% store net, 0% delivery.
      const fin = calculateSubOrderFinancials(productsSubtotal, deliveryCalc.feeUsd, params.rate);
      groupPlans.push({
        merchantId: vg.merchantId,
        storeSlug: String(storeData.slug || vg.storeSlug),
        storeName: String(storeData.nombre_tienda || 'Tienda AlExpressVE'),
        zoneLabel: deliveryCalc.zoneLabel,
        items: lineItems,
        fin,
      });
    }

    // --- PHASE 2: ALL WRITES ---
    const masterRef = db.collection('compras_generales').doc();
    const subOrderIds: string[] = [];
    let productsSubtotalSum = 0;
    let deliveryTotalSum = 0;

    for (const gp of groupPlans) {
      productsSubtotalSum = round2(productsSubtotalSum + gp.fin.productsSubtotalUsd);
      deliveryTotalSum = round2(deliveryTotalSum + gp.fin.deliveryCostUsd);
      const subRef = db.collection('subpedidos_alexpress').doc();
      subOrderIds.push(subRef.id);
      tx.set(subRef, {
        compra_general_id: masterRef.id,
        comprador_uid: params.uid,
        nombre_comprador: String(buyerData.nombre_completo || 'Comprador').slice(0, 120),
        telefono_comprador: String(buyerData.telefono || '').slice(0, 30),
        vendedor_uid: gp.merchantId,
        slug_tienda: gp.storeSlug,
        nombre_tienda: gp.storeName,
        direccion_entrega: params.cleanAddress,
        ubicacion_lat: params.lat,
        ubicacion_lng: params.lng,
        zona_delivery: gp.zoneLabel,
        productos: gp.items,
        subtotal_productos_usd: gp.fin.productsSubtotalUsd,
        costo_delivery_usd: gp.fin.deliveryCostUsd,
        comision_alexpress_usd: gp.fin.alExpressCommissionUsd,
        ganancia_tienda_usd: gp.fin.storeNetProductsUsd,
        total_cobro_usd: gp.fin.totalChargeUsd,
        tasa_bcv: params.rate,
        fuente_tasa: params.rateSource,
        estado_pago: 'submitted',
        estado: 'Comprobante enviado',
        estado_liquidacion: 'Pendiente de entrega',
        solicitud_cancelacion: false,
        estado_cancelacion: 'none',
        stock_restaurado: false,
        archivado: false,
        resenado: false,
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    const grandTotalUsd = round2(productsSubtotalSum + deliveryTotalSum);
    const grandTotalVes = round2(grandTotalUsd * params.rate);

    tx.set(masterRef, {
      comprador_uid: params.uid,
      nombre_comprador: String(buyerData.nombre_completo || 'Comprador').slice(0, 120),
      telefono_comprador: String(buyerData.telefono || '').slice(0, 30),
      direccion_entrega: params.cleanAddress,
      ubicacion_lat: params.lat,
      ubicacion_lng: params.lng,
      metodo_pago: params.paymentMethod,
      banco_origen: params.paymentBankOrigin,
      referencia_pago: params.cleanRef,
      fecha_hora_pago: params.paymentDateTime,
      comprobante_url: params.cleanProofUrl,
      estado_pago: 'submitted',
      verificacion_bancaria_automatica: false,
      subtotal_productos_usd: productsSubtotalSum,
      total_delivery_usd: deliveryTotalSum,
      total_general_usd: grandTotalUsd,
      total_general_ves: grandTotalVes,
      tasa_bcv: params.rate,
      fuente_tasa: params.rateSource,
      subpedidos_ids: subOrderIds,
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });

    for (const [productId, qty] of totalRequestedQty.entries()) {
      const cached = productCache.get(productId)!;
      const prevStock = Number(cached.data.stock ?? 0);
      const prevSales = Number(cached.data.ventas_totales ?? 0);
      const nextStock = prevStock - qty;
      tx.update(cached.ref, {
        stock: nextStock,
        ventas_totales: prevSales + qty,
        disponible: nextStock > 0,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    const summary = {
      masterPurchaseId: masterRef.id,
      subOrderIds,
      grandTotalUsd,
      grandTotalVes,
      exchangeRate: params.rate,
      rateSource: params.rateSource,
    };

    tx.set(idemRef, {
      ...summary,
      buyer_uid: params.uid,
      created_at: FieldValue.serverTimestamp(),
    });

    writeServerAudit(tx, db, {
      actorUid: params.uid,
      actorName: String(buyerData.nombre_completo || 'Comprador'),
      actorRole: 'comprador',
      action: 'COMPRA_CREADA_SERVIDOR',
      targetType: 'compra_general',
      targetId: masterRef.id,
      details: `Compra autoritativa creada en servidor (${subOrderIds.length} tiendas, $${grandTotalUsd.toFixed(2)} USD). Pago pendiente de verificación manual administrativa.`,
      evidencePresent: true,
    });

    return { ...summary, idempotentReplay: false };
  });
}

export async function executeCreateFiadoTransaction(
  db: Firestore,
  params: {
    uid: string;
    idempotencyKey: string;
    cleanAddress: string;
    lat: number;
    lng: number;
    notes: string;
    rate: number;
    groups: CheckoutGroupInput[];
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS BEFORE ANY WRITE (fixes multi-store read-after-write bug) ---
    const idemRef = db.collection('idempotencias_checkout').doc(`fiado_${params.uid}_${params.idempotencyKey}`);
    const idemSnap = await tx.get(idemRef);
    if (idemSnap.exists) {
      return { ...(idemSnap.data() as { saleIds: string[] }), idempotentReplay: true };
    }

    const buyerSnap = await tx.get(db.collection('compradores_alexpress').doc(params.uid));
    if (!buyerSnap.exists) throw httpError('Perfil de comprador no encontrado.', 403);
    const buyer = buyerSnap.data() || {};
    if (buyer.cuenta_suspendida === true || buyer.kyc_estado !== 'approved') {
      throw httpError('Cuenta no elegible para solicitar Fiado.', 403);
    }

    const validatedGroups: Array<{
      merchantId: string;
      storeSlug: string;
      items: Array<{ productId: string; qty: number }>;
    }> = [];
    const uniqueProductIds = new Set<string>();

    for (const g of params.groups) {
      const merchantId = String(g.merchantId || '').trim();
      const storeSlug = String(g.storeSlug || '').trim().toLowerCase();
      if (!merchantId || !Array.isArray(g.items) || g.items.length === 0 || g.items.length > 100) {
        throw httpError('Tienda o productos inválidos en Fiado.', 400);
      }
      const lineQtyMap = new Map<string, number>();
      for (const it of g.items) {
        const productId = String(it.productId || '').trim();
        const qty = Math.floor(Number(it.quantity));
        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(productId) || !Number.isInteger(qty) || qty < 1 || qty > 9999) {
          throw httpError('Producto o cantidad inválida.', 400);
        }
        lineQtyMap.set(productId, (lineQtyMap.get(productId) || 0) + qty);
        uniqueProductIds.add(productId);
      }
      validatedGroups.push({
        merchantId,
        storeSlug,
        items: Array.from(lineQtyMap.entries()).map(([productId, qty]) => ({ productId, qty })),
      });
    }

    const storeDataList: Array<Record<string, unknown>> = [];
    for (const vg of validatedGroups) {
      let sData: Record<string, unknown> | null = null;
      if (vg.storeSlug && /^[a-z0-9-]+$/.test(vg.storeSlug)) {
        const storeSnap = await tx.get(db.collection('tiendas_publicas').doc(vg.storeSlug));
        if (storeSnap.exists && storeSnap.data()?.vendedor_uid === vg.merchantId) {
          sData = storeSnap.data() || null;
        }
      }
      if (!sData) {
        const qSnap = await tx.get(
          db.collection('tiendas_publicas').where('vendedor_uid', '==', vg.merchantId).limit(1)
        );
        sData = qSnap.docs[0]?.data() || null;
      }
      if (!sData || sData.vendedor_uid !== vg.merchantId || sData.cuenta_suspendida === true) {
        throw httpError('Tienda no válida o suspendida.', 400);
      }
      storeDataList.push(sData);
    }

    const productCache = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of uniqueProductIds) {
      const prodRef = db.collection('productos_alexpress').doc(productId);
      const pSnap = await tx.get(prodRef);
      if (!pSnap.exists) {
        throw httpError('Un producto del carrito de Fiado ya no existe.', 400);
      }
      productCache.set(productId, { ref: prodRef, data: pSnap.data() || {} });
    }

    // --- VALIDATE & PLAN (no reads past this point) ---
    const totalRequestedQty = new Map<string, number>();
    const plans: Array<{
      merchantId: string;
      storeSlug: string;
      storeName: string;
      zoneLabel: string;
      items: Array<Record<string, unknown>>;
      totalUnidades: number;
      productsSubtotal: number;
      deliveryFee: number;
      totalUsd: number;
    }> = [];

    for (let gi = 0; gi < validatedGroups.length; gi++) {
      const vg = validatedGroups[gi];
      const sData = storeDataList[gi];
      let productsSubtotal = 0;
      const items: Array<Record<string, unknown>> = [];

      for (const it of vg.items) {
        const cached = productCache.get(it.productId)!;
        const pData = cached.data;
        if (
          pData.vendedor_uid !== vg.merchantId ||
          pData.bloqueado_admin === true ||
          (pData.estado_aprobacion || 'approved') !== 'approved'
        ) {
          throw httpError('Producto no disponible para Fiado.', 400);
        }
        const nextTotalQty = (totalRequestedQty.get(it.productId) || 0) + it.qty;
        if (Number(pData.stock ?? 0) < nextTotalQty) {
          throw httpError(`Stock insuficiente para "${String(pData.nombre || 'Producto')}".`, 409);
        }
        totalRequestedQty.set(it.productId, nextTotalQty);

        const unitPrice = getEffectiveUnitPrice(pData, it.qty);
        const subtotal = round2(unitPrice * it.qty);
        productsSubtotal = round2(productsSubtotal + subtotal);
        items.push({
          producto_id: it.productId,
          nombre: String(pData.nombre || 'Producto').slice(0, 140),
          cantidad: it.qty,
          precio_usd: unitPrice,
          subtotal_usd: subtotal,
        });
      }

      const storeLoc: StoreLocation | null =
        typeof sData.ubicacion_lat === 'number' && typeof sData.ubicacion_lng === 'number'
          ? { lat: sData.ubicacion_lat, lng: sData.ubicacion_lng, country: 'VE', source: 'map_click' }
          : null;
      const delCalc = calculateStoreDeliveryFee({
        deliveryEnabled: Boolean(sData.delivery_habilitado),
        deliveryConfig: parseStoreDeliveryConfigFromRaw(sData),
        storeLocation: storeLoc,
        buyerLocation: { lat: params.lat, lng: params.lng, country: 'VE', source: 'map_click' },
        buyerAddressText: params.cleanAddress,
        productsSubtotalUsd: productsSubtotal,
      });
      if (!delCalc.available) {
        throw httpError('Tienda sin delivery activo para Fiado.', 400);
      }

      const totalUnidades = items.reduce((acc, it) => acc + Number(it.cantidad || 0), 0);
      plans.push({
        merchantId: vg.merchantId,
        storeSlug: String(sData.slug || vg.storeSlug),
        storeName: String(sData.nombre_tienda || 'Tienda AlExpressVE'),
        zoneLabel: delCalc.zoneLabel,
        items,
        totalUnidades,
        productsSubtotal,
        deliveryFee: delCalc.feeUsd,
        totalUsd: round2(productsSubtotal + delCalc.feeUsd),
      });
    }

    // --- PHASE 2: ALL WRITES ---
    const saleIds: string[] = [];
    for (const plan of plans) {
      const saleRef = db.collection('ventas_despensa').doc();
      saleIds.push(saleRef.id);
      tx.set(saleRef, {
        vendedor_uid: plan.merchantId,
        slug_tienda: plan.storeSlug,
        nombre_tienda: plan.storeName,
        comprador_uid: params.uid,
        cliente_nombre: String(buyer.nombre_completo || 'Cliente').slice(0, 120),
        cliente_telefono: String(buyer.telefono || '').slice(0, 30),
        cliente_cedula: String(buyer.cedula || '').slice(0, 30),
        requiere_entrega: true,
        direccion_entrega: params.cleanAddress,
        ubicacion_lat: params.lat,
        ubicacion_lng: params.lng,
        zona_delivery: plan.zoneLabel,
        entrega_estado: 'pendiente_despacho',
        items: plan.items,
        total_unidades: plan.totalUnidades,
        subtotal_productos_usd: plan.productsSubtotal,
        costo_delivery_usd: plan.deliveryFee,
        total_usd: plan.totalUsd,
        total_ves: round2(plan.totalUsd * params.rate),
        tasa_bcv: params.rate,
        tipo_pago: 'fiado',
        origen: 'comprador_online',
        estado: 'fiado_pendiente',
        pago_verificado: false,
        stock_descontado: true,
        notas: params.notes,
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    for (const [productId, qty] of totalRequestedQty.entries()) {
      const cached = productCache.get(productId)!;
      const nextStock = Math.max(0, Number(cached.data.stock ?? 0) - qty);
      tx.update(cached.ref, {
        stock: nextStock,
        ventas_totales: Number(cached.data.ventas_totales ?? 0) + qty,
        disponible: nextStock > 0,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    tx.set(idemRef, { saleIds, buyer_uid: params.uid, created_at: FieldValue.serverTimestamp() });
    writeServerAudit(tx, db, {
      actorUid: params.uid,
      actorName: String(buyer.nombre_completo || 'Comprador'),
      actorRole: 'comprador',
      action: 'FIADO_CREADO_SERVIDOR',
      targetType: 'ventas_despensa',
      targetId: saleIds.join(','),
      details: `Solicitud fiado autoritativa creada (${saleIds.length} tiendas)`,
    });
    return { saleIds, idempotentReplay: false };
  });
}

export async function executeAdminReviewPaymentTransaction(
  db: Firestore,
  params: {
    masterPurchaseId: string;
    decision: 'approve' | 'reject';
    reason: string;
    confirmBankVerified: boolean;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS BEFORE ANY WRITE ---
    const masterRef = db.collection('compras_generales').doc(params.masterPurchaseId);
    const masterSnap = await tx.get(masterRef);
    if (!masterSnap.exists) throw httpError('Compra no encontrada.', 404);

    const subSnap = await tx.get(
      db.collection('subpedidos_alexpress').where('compra_general_id', '==', params.masterPurchaseId)
    );

    const md = masterSnap.data() || {};
    const currentPayState = String(md.estado_pago || '');

    if (currentPayState === 'approved' && params.decision === 'approve') {
      return {
        ok: true,
        idempotentReplay: true,
        subOrderCount: subSnap.size,
      };
    }

    if (currentPayState !== 'submitted') {
      throw httpError(
        `No se puede cambiar el pago desde el estado "${currentPayState || 'desconocido'}". Solo pagos en estado "submitted" admiten revisión.`,
        409
      );
    }

    const hasProof =
      typeof md.comprobante_url === 'string' &&
      md.comprobante_url.trim().length >= 5 &&
      typeof md.referencia_pago === 'string' &&
      md.referencia_pago.trim().length >= 4;

    if (params.decision === 'approve') {
      if (!hasProof) {
        throw httpError('No se puede aprobar un pago sin comprobante y referencia válidos.', 400);
      }
      if (!params.confirmBankVerified) {
        throw httpError(
          'Debes confirmar explícitamente que verificaste el abono en la cuenta bancaria. Subir comprobante o referencia NO equivale a pago verificado.',
          400
        );
      }
      for (const sDoc of subSnap.docs) {
        const sd = sDoc.data() || {};
        if (sd.estado === 'Cancelado' || sd.estado === 'Rechazado por tienda') {
          throw httpError(
            `No se puede aprobar una compra que contiene subpedidos cancelados o rechazados (${sDoc.id}).`,
            409
          );
        }
      }
    }

    // --- PHASE 2: ALL WRITES ---
    const nextPayState = params.decision === 'approve' ? 'approved' : 'rejected';
    const nextOrderState = params.decision === 'approve' ? 'Pago aprobado' : 'Pago rechazado';
    const nowIso = new Date().toISOString();

    tx.update(masterRef, {
      estado_pago: nextPayState,
      motivo_rechazo_pago: params.decision === 'reject' ? params.reason : '',
      nota_verificacion_admin: params.reason,
      verificacion_bancaria_automatica: false,
      verificacion_manual_admin: params.decision === 'approve',
      revisado_por_uid: params.actorUid,
      revisado_por_email: params.actorEmail,
      revisado_at: nowIso,
      updated_at: FieldValue.serverTimestamp(),
    });

    for (const sDoc of subSnap.docs) {
      tx.update(sDoc.ref, {
        estado_pago: nextPayState,
        estado: nextOrderState,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action:
        params.decision === 'approve'
          ? 'PAGO_COMPRA_APROBADO_ADMIN'
          : 'PAGO_COMPRA_RECHAZADO_ADMIN',
      targetType: 'compra_general',
      targetId: params.masterPurchaseId,
      details:
        params.decision === 'approve'
          ? `Aprobación manual por Administración tras verificación externa de abono (${subSnap.size} subpedidos). Sin integración bancaria automática.${params.reason ? ` Nota: ${params.reason}` : ''}`
          : `Pago rechazado: ${params.reason}`,
      evidencePresent: hasProof,
    });

    return {
      ok: true,
      idempotentReplay: false,
      subOrderCount: subSnap.size,
      bankIntegration: false,
    };
  });
}

export async function executeApproveDeliveryProofTransaction(
  db: Firestore,
  params: {
    proofId: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS ---
    const proofRef = db.collection('evidencias_entrega').doc(params.proofId);
    const proofSnap = await tx.get(proofRef);
    if (!proofSnap.exists) throw httpError('Evidencia no encontrada.', 404);
    const pd = proofSnap.data() || {};

    if (pd.revisada_admin === true) {
      return { ok: true, idempotentReplay: true };
    }

    if (!pd.evidencia_url || String(pd.evidencia_url).trim().length < 5) {
      throw httpError('Evidencia sin archivo multimedia válido.', 400);
    }

    let subRef: DocumentReference | null = null;
    if (pd.tipo_origen === 'subpedido' && pd.referencia_id) {
      subRef = db.collection('subpedidos_alexpress').doc(String(pd.referencia_id));
      const subSnap = await tx.get(subRef);
      if (!subSnap.exists) {
        throw httpError('Subpedido asociado a la evidencia no encontrado.', 404);
      }
      const sd = subSnap.data() || {};
      if (sd.estado !== 'Entregado') {
        throw httpError('No se puede liberar el saldo de un pedido que no está en estado "Entregado".', 409);
      }
      if (sd.estado_pago !== 'approved') {
        throw httpError('No se puede liberar el saldo sin pago aprobado por Administración.', 409);
      }
    }

    // --- PHASE 2: ALL WRITES ---
    const nowIso = new Date().toISOString();
    tx.update(proofRef, {
      revisada_admin: true,
      revisada_por_uid: params.actorUid,
      revisada_por_nombre: params.actorEmail,
      revisada_at: nowIso,
      updated_at: FieldValue.serverTimestamp(),
    });

    if (subRef) {
      tx.update(subRef, {
        estado_liquidacion: 'Disponible para transferencia',
        archivado: true,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action: 'EVIDENCIA_ENTREGA_APROBADA_Y_SALDO_LIBERADO',
      targetType: String(pd.tipo_origen || 'subpedido'),
      targetId: String(pd.referencia_id || params.proofId),
      details: 'Evidencia validada por Administración; saldo liberado a Disponible para transferencia',
      evidencePresent: true,
    });

    return { ok: true, idempotentReplay: false };
  });
}

export async function executeCancelSubOrderTransaction(
  db: Firestore,
  params: {
    subOrderId: string;
    reason: string;
    actorUid: string;
    actorEmail: string;
    isAdmin: boolean;
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS BEFORE ANY WRITE ---
    const subRef = db.collection('subpedidos_alexpress').doc(params.subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists) throw httpError('Pedido no encontrado.', 404);
    const sd = subSnap.data() || {};

    if (sd.estado === 'Cancelado' || sd.estado === 'Rechazado por tienda') {
      return { ok: true, idempotentReplay: true, status: String(sd.estado) };
    }

    const isBuyer = sd.comprador_uid === params.actorUid;
    const isSeller = sd.vendedor_uid === params.actorUid;
    const buyerCancellable = [
      'Pago pendiente',
      'Comprobante enviado',
      'Pago en verificación',
      'Pago aprobado',
      'Pedido recibido por la tienda',
    ].includes(String(sd.estado || ''));
    const sellerRejectable =
      sd.estado_pago === 'approved' &&
      ['Pago aprobado', 'Pedido recibido por la tienda'].includes(String(sd.estado || ''));

    if (!params.isAdmin && !(isBuyer && buyerCancellable) && !(isSeller && sellerRejectable)) {
      throw httpError('No autorizado para cancelar este pedido en su estado actual.', 403);
    }

    const qtyByProduct = sd.stock_restaurado === true ? new Map<string, number>() : aggregateProductQuantities(sd.productos);
    const productSnaps = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of qtyByProduct.keys()) {
      const pRef = db.collection('productos_alexpress').doc(productId);
      const pSnap = await tx.get(pRef);
      if (pSnap.exists) {
        productSnaps.set(productId, { ref: pRef, data: pSnap.data() || {} });
      }
    }

    const needsRefund = sd.estado_pago === 'approved';
    let buyerPagoMovil: Record<string, unknown> = {};
    let refundAlreadyExists = false;
    const refundRef = db.collection('reembolsos_alexpress').doc(`reembolso_${params.subOrderId}`);

    if (needsRefund) {
      const [refundSnap, buyerSnap] = await Promise.all([
        tx.get(refundRef),
        sd.comprador_uid
          ? tx.get(db.collection('compradores_alexpress').doc(String(sd.comprador_uid)))
          : Promise.resolve(null),
      ]);
      refundAlreadyExists = refundSnap.exists;
      buyerPagoMovil = ((buyerSnap?.data()?.pago_movil_reembolso as Record<string, unknown>) || {});
    }

    // --- PHASE 2: ALL WRITES ---
    for (const [productId, qty] of qtyByProduct.entries()) {
      const cached = productSnaps.get(productId);
      if (!cached) continue;
      const nextStock = Math.max(0, Number(cached.data.stock ?? 0)) + qty;
      const nextSales = Math.max(0, Number(cached.data.ventas_totales ?? 0) - qty);
      tx.update(cached.ref, {
        stock: nextStock,
        ventas_totales: nextSales,
        disponible: nextStock > 0,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    const nextStatus = isSeller && !params.isAdmin ? 'Rechazado por tienda' : 'Cancelado';
    tx.update(subRef, {
      estado: nextStatus,
      estado_liquidacion: 'Cancelado',
      motivo_cancelacion: params.reason,
      ...(nextStatus === 'Rechazado por tienda' ? { motivo_rechazo: params.reason } : {}),
      stock_restaurado: true,
      stock_restaurado_at: new Date().toISOString(),
      archivado: true,
      updated_at: FieldValue.serverTimestamp(),
    });

    if (needsRefund && !refundAlreadyExists) {
      const totalUsd = round2(Number(sd.total_cobro_usd ?? 0));
      const rate = Number(sd.tasa_bcv ?? 1) || 1;
      tx.set(refundRef, {
        compra_general_id: String(sd.compra_general_id || ''),
        subpedido_id: params.subOrderId,
        comprador_uid: String(sd.comprador_uid || ''),
        nombre_comprador: String(sd.nombre_comprador || ''),
        vendedor_uid: String(sd.vendedor_uid || ''),
        nombre_tienda: String(sd.nombre_tienda || ''),
        monto_usd: totalUsd,
        moneda: 'VES',
        monto_pagado: round2(totalUsd * rate),
        tasa_bcv: rate,
        motivo: `${nextStatus}: ${params.reason}`,
        pago_movil_comprador: buyerPagoMovil,
        estado: 'Pendiente',
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.isAdmin ? 'admin' : isSeller ? 'vendedor' : 'comprador',
      action:
        nextStatus === 'Rechazado por tienda'
          ? 'PEDIDO_RECHAZADO_TIENDA'
          : 'PEDIDO_CANCELADO_STOCK_RESTAURADO',
      targetType: 'subpedido',
      targetId: params.subOrderId,
      details: `${nextStatus}: ${params.reason}${needsRefund && !refundAlreadyExists ? ' · Reembolso creado en cola' : ''}`,
    });

    return { ok: true, idempotentReplay: false, status: nextStatus, refundCreated: needsRefund && !refundAlreadyExists };
  });
}

export async function executeResolveCancellationTransaction(
  db: Firestore,
  params: {
    subOrderId: string;
    approve: boolean;
    note: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS ---
    const subRef = db.collection('subpedidos_alexpress').doc(params.subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists) throw httpError('Subpedido no encontrado.', 404);
    const sd = subSnap.data() || {};

    if (sd.estado_cancelacion === 'approved' && params.approve) {
      return { ok: true, idempotentReplay: true };
    }
    if (sd.estado_cancelacion === 'rejected' && !params.approve) {
      return { ok: true, idempotentReplay: true };
    }

    const qtyByProduct =
      params.approve && sd.stock_restaurado !== true
        ? aggregateProductQuantities(sd.productos)
        : new Map<string, number>();

    const productSnaps = new Map<string, { ref: DocumentReference; data: Record<string, unknown> }>();
    for (const productId of qtyByProduct.keys()) {
      const pRef = db.collection('productos_alexpress').doc(productId);
      const pSnap = await tx.get(pRef);
      if (pSnap.exists) {
        productSnaps.set(productId, { ref: pRef, data: pSnap.data() || {} });
      }
    }

    const refundRef = db.collection('reembolsos_alexpress').doc(`reembolso_${params.subOrderId}`);
    let refundAlreadyExists = false;
    let buyerPagoMovil: Record<string, unknown> = {};
    const needsRefund = params.approve && sd.estado_pago === 'approved';
    if (needsRefund) {
      const [refundSnap, buyerSnap] = await Promise.all([
        tx.get(refundRef),
        sd.comprador_uid
          ? tx.get(db.collection('compradores_alexpress').doc(String(sd.comprador_uid)))
          : Promise.resolve(null),
      ]);
      refundAlreadyExists = refundSnap.exists;
      buyerPagoMovil = ((buyerSnap?.data()?.pago_movil_reembolso as Record<string, unknown>) || {});
    }

    // --- PHASE 2: ALL WRITES ---
    if (params.approve) {
      for (const [productId, qty] of qtyByProduct.entries()) {
        const cached = productSnaps.get(productId);
        if (!cached) continue;
        const nextStock = Math.max(0, Number(cached.data.stock ?? 0)) + qty;
        const nextSales = Math.max(0, Number(cached.data.ventas_totales ?? 0) - qty);
        tx.update(cached.ref, {
          stock: nextStock,
          ventas_totales: nextSales,
          disponible: nextStock > 0,
          updated_at: FieldValue.serverTimestamp(),
        });
      }
    }

    tx.update(subRef, {
      estado_cancelacion: params.approve ? 'approved' : 'rejected',
      estado: params.approve ? 'Cancelado' : sd.estado,
      estado_liquidacion: params.approve ? 'Cancelado' : sd.estado_liquidacion,
      motivo_cancelacion: `${String(sd.motivo_cancelacion || '')} | Admin: ${params.note}`.slice(0, 350),
      ...(params.approve ? { stock_restaurado: true, stock_restaurado_at: new Date().toISOString() } : {}),
      archivado: params.approve ? true : Boolean(sd.archivado),
      updated_at: FieldValue.serverTimestamp(),
    });

    if (needsRefund && !refundAlreadyExists) {
      const totalUsd = round2(Number(sd.total_cobro_usd ?? 0));
      const rate = Number(sd.tasa_bcv ?? 1) || 1;
      tx.set(refundRef, {
        compra_general_id: String(sd.compra_general_id || ''),
        subpedido_id: params.subOrderId,
        comprador_uid: String(sd.comprador_uid || ''),
        nombre_comprador: String(sd.nombre_comprador || ''),
        vendedor_uid: String(sd.vendedor_uid || ''),
        nombre_tienda: String(sd.nombre_tienda || ''),
        monto_usd: totalUsd,
        moneda: 'VES',
        monto_pagado: round2(totalUsd * rate),
        tasa_bcv: rate,
        motivo: `Cancelación aprobada por admin: ${params.note || String(sd.motivo_cancelacion || '')}`,
        pago_movil_comprador: buyerPagoMovil,
        estado: 'Pendiente',
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action: params.approve ? 'CANCELACION_APROBADA_ADMIN' : 'CANCELACION_RECHAZADA_ADMIN',
      targetType: 'subpedido',
      targetId: params.subOrderId,
      details: `${params.approve ? 'Cancelación aprobada con restauración atómica' : 'Cancelación rechazada'}: ${params.note}`,
    });

    return { ok: true, idempotentReplay: false };
  });
}

export async function executeRaffleCommitTransaction(
  db: Firestore,
  params: {
    raffleId: string;
    actorUid: string;
    actorEmail: string;
    isAdmin: boolean;
  }
) {
  return db.runTransaction(async (tx) => {
    const raffleRef = db.collection('rifas_alexpress').doc(params.raffleId);
    const commitRef = db.collection('sorteo_compromisos').doc(params.raffleId);
    const [raffleSnap, commitSnap] = await Promise.all([tx.get(raffleRef), tx.get(commitRef)]);
    if (!raffleSnap.exists) throw httpError('Rifa no encontrada.', 404);
    const rd = raffleSnap.data() || {};
    if (!params.isAdmin && rd.vendedor_uid !== params.actorUid) {
      throw httpError('Solo el comercio dueño o Administración puede comprometer el sorteo.', 403);
    }
    if (rd.estado !== 'activa' || rd.numero_ganador) {
      throw httpError('Esta rifa ya no está activa para generar compromiso previo.', 409);
    }
    if (commitSnap.exists) {
      const cd = commitSnap.data() || {};
      return {
        commitHash: String(cd.commit_hash || ''),
        committedAt: String(cd.committed_at || ''),
        alreadyCommitted: true,
      };
    }

    const seedHex = crypto.randomBytes(32).toString('hex');
    const commitHash = sha256Hex(seedHex);
    const committedAt = new Date().toISOString();

    tx.set(commitRef, {
      rifa_id: params.raffleId,
      seed_hex: seedHex,
      commit_hash: commitHash,
      committed_at: committedAt,
      committed_by_uid: params.actorUid,
      revealed: false,
      created_at: FieldValue.serverTimestamp(),
    });
    tx.update(raffleRef, {
      sorteo_commit_hash: commitHash,
      sorteo_commit_at: committedAt,
      updated_at: FieldValue.serverTimestamp(),
    });
    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.isAdmin ? 'admin' : 'vendedor',
      action: 'RIFA_COMPROMISO_PREVIO_CREADO',
      targetType: 'rifa',
      targetId: params.raffleId,
      details: `Compromiso SHA-256 registrado antes del sorteo: ${commitHash}`,
    });

    return { commitHash, committedAt, alreadyCommitted: false };
  });
}

export async function executeRaffleDrawTransaction(
  db: Firestore,
  params: {
    raffleId: string;
    actorUid: string;
    actorEmail: string;
    isAdmin: boolean;
    clientSuppliedWinnerNumber?: unknown;
  }
) {
  if (
    params.clientSuppliedWinnerNumber !== undefined &&
    params.clientSuppliedWinnerNumber !== null &&
    params.clientSuppliedWinnerNumber !== ''
  ) {
    throw httpError(
      'Por seguridad e imparcialidad, el número ganador no puede ser enviado por el cliente. El servidor lo selecciona aleatoriamente entre boletos verificados.',
      400
    );
  }

  return db.runTransaction(async (tx) => {
    // --- PHASE 1: ALL READS BEFORE ANY WRITE ---
    const raffleRef = db.collection('rifas_alexpress').doc(params.raffleId);
    const commitRef = db.collection('sorteo_compromisos').doc(params.raffleId);
    const entriesCol = raffleRef.collection('participaciones');
    const paymentsCol = raffleRef.collection('pagos_privados');

    const [raffleSnap, commitSnap, entriesSnap, paymentsSnap] = await Promise.all([
      tx.get(raffleRef),
      tx.get(commitRef),
      tx.get(entriesCol),
      tx.get(paymentsCol),
    ]);

    if (!raffleSnap.exists) throw httpError('Rifa no encontrada.', 404);
    const rd = raffleSnap.data() || {};
    if (!params.isAdmin && rd.vendedor_uid !== params.actorUid) {
      throw httpError('Solo el comercio dueño o Administración puede sortear la rifa.', 403);
    }
    if (rd.estado !== 'activa' || Boolean(rd.numero_ganador)) {
      throw httpError('Esta rifa ya fue sorteada o no está activa.', 409);
    }

    const totalNumbers = Math.max(50, Math.floor(Number(rd.total_numeros || 50)));
    const paymentMap = new Map<string, Record<string, unknown>>();
    for (const pDoc of paymentsSnap.docs) {
      paymentMap.set(pDoc.id, pDoc.data() || {});
    }

    const eligible: Array<{
      entryId: string;
      number: number;
      buyerUid: string;
      buyerName: string;
    }> = [];

    for (const eDoc of entriesSnap.docs) {
      const ed = eDoc.data() || {};
      const status = resolveRaffleEntryStatus(ed);
      const num = Math.floor(Number(ed.numero));
      const buyerUid = String(ed.comprador_uid || '').trim();
      if (
        status !== 'confirmado' ||
        ed.pago_verificado_admin !== true ||
        !Number.isInteger(num) ||
        num < 1 ||
        num > totalNumbers ||
        !buyerUid
      ) {
        continue;
      }
      const pay = paymentMap.get(eDoc.id);
      if (
        !pay ||
        pay.verificado_admin !== true ||
        String(pay.referencia_pago || '').trim().length < 4 ||
        String(pay.comprador_uid || '').trim() !== buyerUid
      ) {
        continue;
      }
      eligible.push({
        entryId: eDoc.id,
        number: num,
        buyerUid,
        buyerName: String(ed.comprador_alias || 'Ganador').slice(0, 80),
      });
    }

    if (eligible.length === 0) {
      throw httpError(
        'No existen boletos confirmados, verificados por Administración y con evidencia válida en pagos_privados para realizar el sorteo.',
        400
      );
    }

    // Deterministic canonical ordering before unbiased index selection
    eligible.sort((a, b) => a.number - b.number || a.entryId.localeCompare(b.entryId));
    const eligibleDigestInput = eligible.map((e) => `${e.entryId}:${e.buyerUid}`).join('|');
    const eligibleHash = sha256Hex(eligibleDigestInput);

    const hasPreCommit =
      commitSnap.exists &&
      typeof commitSnap.data()?.seed_hex === 'string' &&
      /^[0-9a-f]{64}$/i.test(String(commitSnap.data()?.seed_hex || ''));

    const seedHex = hasPreCommit
      ? String(commitSnap.data()!.seed_hex).toLowerCase()
      : crypto.randomBytes(32).toString('hex');
    const commitHash = hasPreCommit
      ? String(commitSnap.data()!.commit_hash || sha256Hex(seedHex))
      : sha256Hex(seedHex);
    const drawMethod = hasPreCommit
      ? 'commit_reveal_previo'
      : 'csprng_servidor_sin_compromiso_previo';

    const winnerIdx = selectUnbiasedWinnerIndex(seedHex, eligible.length);
    const winner = eligible[winnerIdx];
    const resultHash = sha256Hex(
      `${params.raffleId}|${seedHex}|${eligibleHash}|${winner.entryId}|${winner.number}`
    );
    const drawnAt = new Date().toISOString();

    // --- PHASE 2: ALL WRITES ---
    tx.update(raffleRef, {
      estado: 'finalizada',
      numero_ganador: winner.number,
      ganador_uid: winner.buyerUid,
      ganador_nombre: winner.buyerName,
      sorteo_at: drawnAt,
      sorteo_metodo: drawMethod,
      sorteo_commit_hash: commitHash,
      sorteo_seed_revelado: seedHex,
      sorteo_elegibles_count: eligible.length,
      sorteo_elegibles_hash: eligibleHash,
      sorteo_hash_resultado: resultHash,
      updated_at: FieldValue.serverTimestamp(),
    });

    if (hasPreCommit) {
      tx.update(commitRef, {
        revealed: true,
        revealed_at: drawnAt,
        winner_number: winner.number,
        result_hash: resultHash,
      });
    }

    writeServerAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.isAdmin ? 'admin' : 'vendedor',
      action: 'RIFA_SORTEO_COMPLETADO_CSPRNG',
      targetType: 'rifa',
      targetId: params.raffleId,
      details: `Ganador #${winner.number} seleccionado por servidor (${drawMethod}, ${eligible.length} elegibles, hash=${resultHash.slice(0, 16)}...)`,
      evidencePresent: true,
    });

    return {
      winnerNumber: winner.number,
      winnerBuyerName: winner.buyerName,
      eligibleCount: eligible.length,
      method: drawMethod,
      commitHash,
      revealedSeed: seedHex,
      eligibleHash,
      resultHash,
      drawnAt,
    };
  });
}

export function registerPhase2SecurityRoutes(deps: {
  app: Express;
  requireFirebaseAuth: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>;
  fetchExchangeRate: (forceFresh: boolean) => Promise<{ rate: number; source: string }>;
}) {
  const { app, requireFirebaseAuth, fetchExchangeRate } = deps;

  const requireAdminClaimAuth = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    await requireFirebaseAuth(req, res, async () => {
      const claims = req.claims;
      if (!claims || !isAdminClaimOrBootstrap(claims)) {
        res.status(403).json({
          error: 'Acceso restringido exclusivamente a Administración verificada (Custom Claim admin).',
        });
        return;
      }
      next();
    });
  };

  // Health/status diagnostic (no secrets exposed)
  app.get('/api/security/admin-sdk-status', (_req, res) => {
    const { configured, credentialSource, iamVerified, error } = getFirebaseAdmin();
    res.json({
      configured,
      credentialSource,
      iamVerified,
      mode: configured ? 'firebase_admin_sdk' : 'unavailable_fail_closed',
      ...(configured ? {} : { reason: error || 'Sin credenciales IAM configuradas.' }),
    });
  });

  // 1) Authoritative server-side order creation
  app.post('/api/orders/create', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = req.uid!;

    const body = (req.body || {}) as {
      idempotencyKey?: string;
      deliveryAddress?: string;
      deliveryLocation?: { lat?: number; lng?: number };
      paymentMethod?: string;
      paymentBankOrigin?: string;
      paymentReference?: string;
      paymentDateTime?: string;
      proofUrl?: string;
      groups?: CheckoutGroupInput[];
    };

    const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey);
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Se requiere una clave de idempotencia válida.' });
      return;
    }
    const cleanAddress = String(body.deliveryAddress || '').trim().slice(0, 300);
    const lat = Number(body.deliveryLocation?.lat);
    const lng = Number(body.deliveryLocation?.lng);
    if (cleanAddress.length < 5 || !isInsideVenezuela(lat, lng)) {
      res.status(400).json({ error: 'Dirección o ubicación GPS fuera de Venezuela.' });
      return;
    }
    const paymentMethod = String(body.paymentMethod || '').trim();
    if (paymentMethod !== 'pago_movil' && paymentMethod !== 'transferencia') {
      res.status(400).json({ error: 'Método de pago inválido.' });
      return;
    }
    const cleanRef = String(body.paymentReference || '').trim().slice(0, 60);
    const cleanProofUrl = String(body.proofUrl || '').trim().slice(0, 500000);
    if (cleanRef.length < 4 || cleanProofUrl.length < 5) {
      res.status(400).json({ error: 'Debes adjuntar referencia y comprobante de pago válidos.' });
      return;
    }
    if (!Array.isArray(body.groups) || body.groups.length === 0 || body.groups.length > 20) {
      res.status(400).json({ error: 'El carrito no contiene tiendas válidas.' });
      return;
    }

    const rateInfo = await fetchExchangeRate(false);
    const rate = rateInfo.rate > 0 ? rateInfo.rate : 1;
    const rateSource = rateInfo.source || 'bcv_auto';

    try {
      const result = await executeCreateOrderTransaction(db, {
        uid,
        idempotencyKey,
        cleanAddress,
        lat,
        lng,
        paymentMethod,
        paymentBankOrigin: String(body.paymentBankOrigin || '').trim().slice(0, 80),
        cleanRef,
        paymentDateTime: String(body.paymentDateTime || '').trim().slice(0, 60),
        cleanProofUrl,
        rate,
        rateSource,
        groups: body.groups,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const e = err as HttpStatusError;
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      res.status(status).json({ error: e.message || 'No se pudo procesar la compra.' });
    }
  });

  // 2) Authoritative Fiado checkout
  app.post('/api/orders/fiado/create', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = req.uid!;

    const body = (req.body || {}) as {
      idempotencyKey?: string;
      deliveryAddress?: string;
      deliveryLocation?: { lat?: number; lng?: number };
      notes?: string;
      groups?: CheckoutGroupInput[];
    };

    const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey);
    if (!idempotencyKey) {
      res.status(400).json({ error: 'Se requiere una clave de idempotencia válida.' });
      return;
    }
    const cleanAddress = String(body.deliveryAddress || '').trim().slice(0, 300);
    const lat = Number(body.deliveryLocation?.lat);
    const lng = Number(body.deliveryLocation?.lng);
    if (cleanAddress.length < 5 || !isInsideVenezuela(lat, lng)) {
      res.status(400).json({ error: 'Dirección o ubicación GPS fuera de Venezuela.' });
      return;
    }
    if (!Array.isArray(body.groups) || body.groups.length === 0 || body.groups.length > 20) {
      res.status(400).json({ error: 'Carrito de fiado inválido.' });
      return;
    }

    const rateInfo = await fetchExchangeRate(false);
    const rate = rateInfo.rate > 0 ? rateInfo.rate : 1;

    try {
      const result = await executeCreateFiadoTransaction(db, {
        uid,
        idempotencyKey,
        cleanAddress,
        lat,
        lng,
        notes: String(body.notes || '').trim().slice(0, 400),
        rate,
        groups: body.groups,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo procesar el fiado.' });
    }
  });

  // 3) Admin-only order payment approval/rejection with mandatory bank confirmation checkbox
  app.post('/api/admin/orders/review-payment', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const { masterPurchaseId, decision, reason, confirmBankVerified } = (req.body || {}) as {
      masterPurchaseId?: string;
      decision?: 'approve' | 'reject';
      reason?: string;
      confirmBankVerified?: boolean;
    };
    const pid = String(masterPurchaseId || '').trim();
    const cleanReason = String(reason || '').trim().slice(0, 300);
    if (!pid || (decision !== 'approve' && decision !== 'reject')) {
      res.status(400).json({ error: 'masterPurchaseId y decision (approve|reject) son obligatorios.' });
      return;
    }
    if (decision === 'reject' && cleanReason.length < 4) {
      res.status(400).json({ error: 'Indica un motivo válido para rechazar el pago.' });
      return;
    }

    try {
      const outcome = await executeAdminReviewPaymentTransaction(db, {
        masterPurchaseId: pid,
        decision,
        reason: cleanReason,
        confirmBankVerified: confirmBankVerified === true,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: req.claims?.role === 'super_admin' ? 'super_admin' : 'admin',
      });
      res.json({
        ...outcome,
        masterPurchaseId: pid,
        decision,
        bankIntegrationNote:
          'No existe integración bancaria automática: la aprobación refleja únicamente la conciliación manual de Administración.',
      });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'Error revisando pago.' });
    }
  });

  // 4) Admin-only delivery proof approval releasing 80% seller liquidation atomically
  app.post('/api/admin/delivery-proofs/:proofId/approve', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const proofId = String(req.params.proofId || '').trim();
    if (!proofId) {
      res.status(400).json({ error: 'proofId inválido.' });
      return;
    }

    try {
      const outcome = await executeApproveDeliveryProofTransaction(db, {
        proofId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: req.claims?.role === 'super_admin' ? 'super_admin' : 'admin',
      });
      res.json({ ...outcome, proofId });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'Error aprobando evidencia.' });
    }
  });

  // 5) Safe order cancellation / seller rejection & atomic stock restoration
  app.post('/api/orders/:subOrderId/cancel', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const subOrderId = String(req.params.subOrderId || '').trim();
    const reason = String(req.body?.reason || '').trim().slice(0, 300) || 'Cancelación solicitada';
    const isAdmin = isAdminClaimOrBootstrap(req.claims || { uid: req.uid! });

    try {
      const outcome = await executeCancelSubOrderTransaction(db, {
        subOrderId,
        reason,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Usuario',
        isAdmin,
      });
      res.json({ ...outcome, subOrderId });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo cancelar el pedido.' });
    }
  });

  // 5b) Admin-only post-preparation cancellation resolution (replaces direct client Firestore writes)
  app.post('/api/admin/orders/:subOrderId/resolve-cancellation', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const subOrderId = String(req.params.subOrderId || '').trim();
    const approve = req.body?.approve === true;
    const note = String(req.body?.note || '').trim().slice(0, 300);
    if (!subOrderId) {
      res.status(400).json({ error: 'subOrderId inválido.' });
      return;
    }

    try {
      const outcome = await executeResolveCancellationTransaction(db, {
        subOrderId,
        approve,
        note,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Admin',
        actorRole: req.claims?.role === 'super_admin' ? 'super_admin' : 'admin',
      });
      res.json({ ...outcome, subOrderId, approve });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo resolver la solicitud de cancelación.' });
    }
  });

  // 6) Merchant inventory update endpoint (cannot tamper with ventas_totales)
  app.post('/api/merchant/products/:productId/stock', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const productId = String(req.params.productId || '').trim();
    const nextStock = Number(req.body?.stock);
    if (!Number.isInteger(nextStock) || nextStock < 0 || nextStock > 1000000) {
      res.status(400).json({ error: 'Cantidad de stock inválida (entero entre 0 y 1,000,000).' });
      return;
    }
    const isAdmin = isAdminClaimOrBootstrap(req.claims || { uid: req.uid! });

    try {
      await db.runTransaction(async (tx) => {
        const ref = db.collection('productos_alexpress').doc(productId);
        const snap = await tx.get(ref);
        if (!snap.exists) throw httpError('Producto no encontrado.', 404);
        const pd = snap.data() || {};
        if (!isAdmin && pd.vendedor_uid !== req.uid) {
          throw httpError('No puedes modificar el inventario de otro comercio.', 403);
        }
        tx.update(ref, {
          stock: nextStock,
          disponible: nextStock > 0,
          updated_at: FieldValue.serverTimestamp(),
        });
        writeServerAudit(tx, db, {
          actorUid: req.uid!,
          actorName: req.claims?.email || 'Comercio',
          actorRole: isAdmin ? 'admin' : 'vendedor',
          action: 'STOCK_ACTUALIZADO_SERVIDOR',
          targetType: 'producto',
          targetId: productId,
          details: `Stock actualizado de ${Number(pd.stock ?? 0)} a ${nextStock}`,
        });
      });
      res.json({ ok: true, productId, stock: nextStock });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar stock.' });
    }
  });

  // 7) Two-step raffle participation (ALWAYS pendiente_verificacion + mandatory private payment evidence)
  app.post('/api/raffles/:raffleId/participate', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const raffleId = String(req.params.raffleId || '').trim();
    const num = Math.floor(Number(req.body?.number));
    const cleanRef = String(req.body?.paymentReference || '').trim().slice(0, 80);
    const cleanAlias = String(req.body?.buyerAlias || '').trim().slice(0, 80) || 'Participante';

    if (!raffleId || !Number.isInteger(num) || num < 1) {
      res.status(400).json({ error: 'Rifa o número inválido.' });
      return;
    }
    if (cleanRef.length < 4) {
      res.status(400).json({ error: 'Debes ingresar una referencia de pago válida para apartar el boleto.' });
      return;
    }

    try {
      await db.runTransaction(async (tx) => {
        const buyerSnap = await tx.get(db.collection('compradores_alexpress').doc(req.uid!));
        const raffleRef = db.collection('rifas_alexpress').doc(raffleId);
        const raffleSnap = await tx.get(raffleRef);
        const entryId = `num_${num}`;
        const entryRef = raffleRef.collection('participaciones').doc(entryId);
        const existingEntry = await tx.get(entryRef);

        if (!buyerSnap.exists || buyerSnap.data()?.cuenta_suspendida === true) {
          throw httpError('Cuenta de comprador no habilitada para rifas.', 403);
        }
        if (!raffleSnap.exists) throw httpError('Rifa no encontrada.', 404);
        const rd = raffleSnap.data() || {};
        if (rd.estado !== 'activa') throw httpError('Esta rifa ya no está activa.', 400);
        const total = Math.max(50, Math.floor(Number(rd.total_numeros || 50)));
        if (num > total) throw httpError(`El número debe estar entre 1 y ${total}.`, 400);
        if (existingEntry.exists && resolveRaffleEntryStatus(existingEntry.data() || {}) !== 'rechazado') {
          throw httpError(`El número #${num} ya está ocupado o pendiente de verificación.`, 409);
        }

        const privatePayRef = raffleRef.collection('pagos_privados').doc(entryId);
        tx.set(entryRef, {
          rifa_id: raffleId,
          vendedor_uid: String(rd.vendedor_uid || ''),
          numero: num,
          comprador_uid: req.uid,
          comprador_alias: cleanAlias,
          estado: 'pendiente_verificacion',
          pago_verificado_admin: false,
          created_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        });
        tx.set(privatePayRef, {
          rifa_id: raffleId,
          vendedor_uid: String(rd.vendedor_uid || ''),
          comprador_uid: req.uid,
          numero: num,
          referencia_pago: cleanRef,
          verificado_admin: false,
          created_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        });

        writeServerAudit(tx, db, {
          actorUid: req.uid!,
          actorName: cleanAlias,
          actorRole: 'comprador',
          action: 'RIFA_BOLETO_PENDIENTE_VERIFICACION',
          targetType: 'rifa_participacion',
          targetId: `${raffleId}/${entryId}`,
          details: `Boleto #${num} reservado pendiente de verificación administrativa de pago`,
          evidencePresent: true,
        });
      });

      res.status(201).json({
        ok: true,
        raffleId,
        entryId: `num_${num}`,
        status: 'pendiente_verificacion',
      });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo registrar la participación.' });
    }
  });

  // 8) Strict raffle entry payment review (APPROVE: Admin only; REJECT: Admin or owning merchant)
  app.post('/api/raffles/:raffleId/entries/:entryId/review', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const raffleId = String(req.params.raffleId || '').trim();
    const entryId = String(req.params.entryId || '').trim();
    const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : '';
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    const isAdmin = isAdminClaimOrBootstrap(req.claims || { uid: req.uid! });

    if (!decision || !/^num_[0-9]{1,4}$/.test(entryId)) {
      res.status(400).json({ error: 'Decisión o boleto inválido.' });
      return;
    }
    if (decision === 'approve' && !isAdmin) {
      res.status(403).json({
        error: 'Solo Administración verificada puede confirmar pagos de boletos de rifa. El comercio solo puede rechazar boletos inválidos.',
      });
      return;
    }
    if (decision === 'reject' && reason.length < 4) {
      res.status(400).json({ error: 'Indica el motivo del rechazo del boleto.' });
      return;
    }

    try {
      await db.runTransaction(async (tx) => {
        const raffleRef = db.collection('rifas_alexpress').doc(raffleId);
        const entryRef = raffleRef.collection('participaciones').doc(entryId);
        const payRef = raffleRef.collection('pagos_privados').doc(entryId);
        const [raffleSnap, entrySnap, paySnap] = await Promise.all([
          tx.get(raffleRef),
          tx.get(entryRef),
          tx.get(payRef),
        ]);

        if (!raffleSnap.exists) throw httpError('Rifa no encontrada.', 404);
        const rd = raffleSnap.data() || {};
        const isOwnerMerchant = rd.vendedor_uid === req.uid;
        if (!isAdmin && !isOwnerMerchant) {
          throw httpError('No autorizado para revisar esta rifa.', 403);
        }
        if (!entrySnap.exists) throw httpError('Boleto no encontrado.', 404);
        const ed = entrySnap.data() || {};
        const currentStatus = resolveRaffleEntryStatus(ed);

        if (decision === 'approve') {
          if (currentStatus === 'confirmado' && ed.pago_verificado_admin === true) {
            return; // idempotent
          }
          const payRefStr = String(paySnap.data()?.referencia_pago || '').trim();
          if (!paySnap.exists || payRefStr.length < 4) {
            throw httpError('No existe evidencia de pago válida en pagos_privados para confirmar este boleto.', 400);
          }
          const sold = Math.max(0, Math.floor(Number(rd.numeros_vendidos || 0)));
          const total = Math.max(50, Math.floor(Number(rd.total_numeros || 50)));
          const nowIso = new Date().toISOString();
          tx.update(entryRef, {
            estado: 'confirmado',
            pago_verificado_admin: true,
            verificado_por_uid: req.uid,
            verificado_at: nowIso,
            updated_at: FieldValue.serverTimestamp(),
          });
          tx.update(payRef, {
            verificado_admin: true,
            verificado_por_uid: req.uid,
            verificado_at: nowIso,
            updated_at: FieldValue.serverTimestamp(),
          });
          tx.update(raffleRef, {
            numeros_vendidos: Math.min(total, sold + 1),
            updated_at: FieldValue.serverTimestamp(),
          });
          writeServerAudit(tx, db, {
            actorUid: req.uid!,
            actorName: req.claims?.email || 'Admin',
            actorRole: req.claims?.role === 'super_admin' ? 'super_admin' : 'admin',
            action: 'RIFA_PAGO_APROBADO_ADMIN',
            targetType: 'rifa_participacion',
            targetId: `${raffleId}/${entryId}`,
            details: `Pago verificado y boleto confirmado (estado previo: ${currentStatus})`,
            evidencePresent: true,
          });
        } else {
          if (currentStatus === 'confirmado') {
            throw httpError('No se puede rechazar un boleto ya confirmado sin intervención administrativa.', 409);
          }
          tx.update(entryRef, {
            estado: 'rechazado',
            pago_verificado_admin: false,
            motivo_rechazo: reason,
            revisado_por_uid: req.uid,
            updated_at: FieldValue.serverTimestamp(),
          });
          writeServerAudit(tx, db, {
            actorUid: req.uid!,
            actorName: req.claims?.email || 'Usuario',
            actorRole: isAdmin ? 'admin' : 'vendedor',
            action: 'RIFA_BOLETO_RECHAZADO',
            targetType: 'rifa_participacion',
            targetId: `${raffleId}/${entryId}`,
            details: `Boleto rechazado: ${reason}`,
            evidencePresent: false,
          });
        }
      });

      res.json({ ok: true, raffleId, entryId, decision });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'Error revisando boleto.' });
    }
  });

  // 9a) Optional pre-draw SHA-256 commit stored server-only in sorteo_compromisos/{raffleId}
  app.post('/api/raffles/:raffleId/commit', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const raffleId = String(req.params.raffleId || '').trim();
    const isAdmin = isAdminClaimOrBootstrap(req.claims || { uid: req.uid! });
    if (!raffleId) {
      res.status(400).json({ error: 'raffleId inválido.' });
      return;
    }

    try {
      const outcome = await executeRaffleCommitTransaction(db, {
        raffleId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Comercio',
        isAdmin,
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo generar el compromiso del sorteo.' });
    }
  });

  // 9b) Unbiased server-side CSPRNG raffle draw (rejects client-supplied winnerNumber!)
  app.post('/api/raffles/:raffleId/draw', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const raffleId = String(req.params.raffleId || '').trim();
    const isAdmin = isAdminClaimOrBootstrap(req.claims || { uid: req.uid! });

    try {
      const outcome = await executeRaffleDrawTransaction(db, {
        raffleId,
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Comercio',
        isAdmin,
        clientSuppliedWinnerNumber: req.body?.winnerNumber,
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo realizar el sorteo.' });
    }
  });
}
