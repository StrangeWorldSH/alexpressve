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
    throw new Error('Precio inválido detectado en el producto.');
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

function resolveRaffleEntryStatus(entry: Record<string, unknown>): 'pendiente_conciliacion' | 'pendiente_verificacion' | 'confirmado' | 'rechazado' {
  const s = typeof entry.estado === 'string' ? entry.estado : '';
  if (s === 'confirmado' || s === 'rechazado' || s === 'pendiente_verificacion' || s === 'pendiente_conciliacion') {
    return s;
  }
  // Legacy entries without explicit status are NEVER auto-confirmed.
  return 'pendiente_conciliacion';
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
    const { configured, error } = getFirebaseAdmin();
    res.json({
      configured,
      mode: configured ? 'firebase_admin_sdk' : 'unavailable_fail_closed',
      ...(configured ? {} : { reason: error || 'Sin credenciales IAM configuradas.' }),
    });
  });

  // 1) Authoritative server-side order creation (recalculates prices, bulk discounts, delivery, 20%/80%/0%, stock)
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
      groups?: Array<{
        merchantId?: string;
        storeSlug?: string;
        items?: Array<{ productId?: string; quantity?: number }>;
      }>;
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
    const buyerLocation: StoreLocation = { lat, lng, country: 'VE', source: 'map_click' };

    try {
      const result = await db.runTransaction(async (tx) => {
        const idemRef = db.collection('idempotencias_checkout').doc(`${uid}_${idempotencyKey}`);
        const idemSnap = await tx.get(idemRef);
        if (idemSnap.exists) {
          return idemSnap.data() as {
            masterPurchaseId: string;
            subOrderIds: string[];
            grandTotalUsd: number;
            grandTotalVes: number;
            idempotentReplay: boolean;
          };
        }

        const buyerRef = db.collection('compradores_alexpress').doc(uid);
        const buyerSnap = await tx.get(buyerRef);
        if (!buyerSnap.exists) throw Object.assign(new Error('Perfil de comprador no encontrado.'), { status: 403 });
        const buyerData = buyerSnap.data() || {};
        if (buyerData.cuenta_suspendida === true) {
          throw Object.assign(new Error('Tu cuenta de comprador está suspendida.'), { status: 403 });
        }
        if (buyerData.kyc_estado !== 'approved') {
          throw Object.assign(new Error('Debes tener tu verificación KYC aprobada antes de comprar.'), { status: 403 });
        }

        const masterRef = db.collection('compras_generales').doc();
        const subOrderIds: string[] = [];
        const preparedStockUpdates: Array<{
          ref: DocumentReference;
          nextStock: number;
          nextSales: number;
          disponible: boolean;
        }> = [];
        const stockMap = new Map<string, { ref: DocumentReference; data: Record<string, unknown>; qty: number }>();

        // Pre-validate stores & products inside transaction
        const groupPlans: Array<{
          merchantId: string;
          storeSlug: string;
          storeName: string;
          zoneLabel: string;
          items: Array<Record<string, unknown>>;
          fin: ReturnType<typeof calculateSubOrderFinancials>;
        }> = [];

        for (const g of body.groups!) {
          const merchantId = String(g.merchantId || '').trim();
          const storeSlug = String(g.storeSlug || '').trim().toLowerCase();
          if (!merchantId || !Array.isArray(g.items) || g.items.length === 0 || g.items.length > 100) {
            throw Object.assign(new Error('Estructura de tienda o productos inválida.'), { status: 400 });
          }

          let storeData: Record<string, unknown> | null = null;
          if (storeSlug && /^[a-z0-9-]+$/.test(storeSlug)) {
            const storeSnap = await tx.get(db.collection('tiendas_publicas').doc(storeSlug));
            if (storeSnap.exists && storeSnap.data()?.vendedor_uid === merchantId) {
              storeData = storeSnap.data() || null;
            }
          }
          if (!storeData) {
            const qSnap = await tx.get(
              db.collection('tiendas_publicas').where('vendedor_uid', '==', merchantId).limit(1)
            );
            storeData = qSnap.docs[0]?.data() || null;
          }
          if (!storeData) {
            throw Object.assign(new Error('Una tienda del carrito no existe o no está publicada.'), { status: 400 });
          }
          if (storeData.cuenta_suspendida === true) {
            throw Object.assign(new Error(`"${String(storeData.nombre_tienda || 'Tienda')}" está suspendida.`), { status: 400 });
          }

          let productsSubtotal = 0;
          const lineItems: Array<Record<string, unknown>> = [];
          for (const it of g.items) {
            const productId = String(it.productId || '').trim();
            const qty = Math.floor(Number(it.quantity));
            if (!/^[a-zA-Z0-9_-]{4,128}$/.test(productId) || !Number.isInteger(qty) || qty < 1 || qty > 9999) {
              throw Object.assign(new Error('Producto o cantidad inválida.'), { status: 400 });
            }
            const prodRef = db.collection('productos_alexpress').doc(productId);
            const existingAgg = stockMap.get(productId);
            const prodSnap = existingAgg ? null : await tx.get(prodRef);
            const pData = existingAgg ? existingAgg.data : prodSnap?.exists ? prodSnap.data() || {} : null;
            if (!pData || pData.vendedor_uid !== merchantId) {
              throw Object.assign(new Error('Producto inválido o no pertenece a la tienda.'), { status: 400 });
            }
            const approval = String(pData.estado_aprobacion || 'approved');
            if (pData.bloqueado_admin === true || approval !== 'approved') {
              throw Object.assign(new Error(`"${String(pData.nombre || 'Producto')}" no está aprobado para venta.`), { status: 400 });
            }
            const totalQty = (existingAgg?.qty || 0) + qty;
            const availStock = Number(pData.stock ?? 0);
            if (!Number.isFinite(availStock) || availStock < totalQty) {
              throw Object.assign(new Error(`Stock insuficiente para "${String(pData.nombre || 'Producto')}".`), { status: 409 });
            }
            stockMap.set(productId, { ref: prodRef, data: pData, qty: totalQty });

            const unitPrice = getEffectiveUnitPrice(pData, qty);
            const lineSubtotal = round2(unitPrice * qty);
            productsSubtotal = round2(productsSubtotal + lineSubtotal);
            lineItems.push({
              producto_id: productId,
              nombre: String(pData.nombre || 'Producto').slice(0, 140),
              cantidad: qty,
              precio_usd: unitPrice,
              subtotal_usd: lineSubtotal,
              imagen_url: String(pData.imagen_url || ''),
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
            buyerAddressText: cleanAddress,
            productsSubtotalUsd: productsSubtotal,
          });
          if (!deliveryCalc.available) {
            throw Object.assign(
              new Error(deliveryCalc.reason || 'La tienda no tiene delivery activo para tu ubicación.'),
              { status: 400 }
            );
          }

          // Strict commercial rule: 20% commission on products ONLY, 80% store net, 0% delivery.
          const fin = calculateSubOrderFinancials(productsSubtotal, deliveryCalc.feeUsd, rate);
          groupPlans.push({
            merchantId,
            storeSlug: String(storeData.slug || storeSlug),
            storeName: String(storeData.nombre_tienda || 'Tienda AlExpressVE'),
            zoneLabel: deliveryCalc.zoneLabel,
            items: lineItems,
            fin,
          });
        }

        for (const entry of stockMap.values()) {
          const prevStock = Number(entry.data.stock ?? 0);
          const prevSales = Number(entry.data.ventas_totales ?? 0);
          const nextStock = prevStock - entry.qty;
          preparedStockUpdates.push({
            ref: entry.ref,
            nextStock,
            nextSales: prevSales + entry.qty,
            disponible: nextStock > 0,
          });
        }

        let productsSubtotalSum = 0;
        let deliveryTotalSum = 0;
        for (const gp of groupPlans) {
          productsSubtotalSum = round2(productsSubtotalSum + gp.fin.productsSubtotalUsd);
          deliveryTotalSum = round2(deliveryTotalSum + gp.fin.deliveryCostUsd);
          const subRef = db.collection('subpedidos_alexpress').doc();
          subOrderIds.push(subRef.id);
          tx.set(subRef, {
            compra_general_id: masterRef.id,
            comprador_uid: uid,
            nombre_comprador: String(buyerData.nombre_completo || 'Comprador').slice(0, 120),
            telefono_comprador: String(buyerData.telefono || '').slice(0, 30),
            vendedor_uid: gp.merchantId,
            slug_tienda: gp.storeSlug,
            nombre_tienda: gp.storeName,
            direccion_entrega: cleanAddress,
            ubicacion_lat: lat,
            ubicacion_lng: lng,
            zona_delivery: gp.zoneLabel,
            productos: gp.items,
            subtotal_productos_usd: gp.fin.productsSubtotalUsd,
            costo_delivery_usd: gp.fin.deliveryCostUsd,
            comision_alexpress_usd: gp.fin.alExpressCommissionUsd,
            ganancia_tienda_usd: gp.fin.storeNetProductsUsd,
            total_cobro_usd: gp.fin.totalChargeUsd,
            tasa_bcv: rate,
            fuente_tasa: rateSource,
            estado_pago: 'submitted',
            estado: 'Comprobante enviado',
            estado_liquidacion: 'Pendiente de entrega',
            solicitud_cancelacion: false,
            estado_cancelacion: 'none',
            archivado: false,
            resenado: false,
            created_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });
        }

        const grandTotalUsd = round2(productsSubtotalSum + deliveryTotalSum);
        const grandTotalVes = round2(grandTotalUsd * rate);

        tx.set(masterRef, {
          comprador_uid: uid,
          nombre_comprador: String(buyerData.nombre_completo || 'Comprador').slice(0, 120),
          telefono_comprador: String(buyerData.telefono || '').slice(0, 30),
          direccion_entrega: cleanAddress,
          ubicacion_lat: lat,
          ubicacion_lng: lng,
          metodo_pago: paymentMethod,
          banco_origen: String(body.paymentBankOrigin || '').trim().slice(0, 80),
          referencia_pago: cleanRef,
          fecha_hora_pago: String(body.paymentDateTime || '').trim().slice(0, 60),
          comprobante_url: cleanProofUrl,
          estado_pago: 'submitted',
          subtotal_productos_usd: productsSubtotalSum,
          total_delivery_usd: deliveryTotalSum,
          total_general_usd: grandTotalUsd,
          total_general_ves: grandTotalVes,
          tasa_bcv: rate,
          fuente_tasa: rateSource,
          subpedidos_ids: subOrderIds,
          created_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        });

        for (const u of preparedStockUpdates) {
          tx.update(u.ref, {
            stock: u.nextStock,
            ventas_totales: u.nextSales,
            disponible: u.disponible,
            updated_at: FieldValue.serverTimestamp(),
          });
        }

        const summary = {
          masterPurchaseId: masterRef.id,
          subOrderIds,
          grandTotalUsd,
          grandTotalVes,
          exchangeRate: rate,
          rateSource,
        };

        tx.set(idemRef, {
          ...summary,
          buyer_uid: uid,
          created_at: FieldValue.serverTimestamp(),
        });

        writeServerAudit(tx, db, {
          actorUid: uid,
          actorName: String(buyerData.nombre_completo || 'Comprador'),
          actorRole: 'comprador',
          action: 'COMPRA_CREADA_SERVIDOR',
          targetType: 'compra_general',
          targetId: masterRef.id,
          details: `Compra autoritativa creada en servidor (${subOrderIds.length} tiendas, $${grandTotalUsd.toFixed(2)} USD)`,
          evidencePresent: true,
        });

        return { ...summary, idempotentReplay: false };
      });

      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
      res.status(status).json({ error: e.message || 'No se pudo procesar la compra.' });
    }
  });

  // 2) Authoritative Fiado checkout (server-side price, delivery, stock deduction)
  app.post('/api/orders/fiado/create', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = req.uid!;

    const body = (req.body || {}) as {
      idempotencyKey?: string;
      deliveryAddress?: string;
      deliveryLocation?: { lat?: number; lng?: number };
      notes?: string;
      groups?: Array<{
        merchantId?: string;
        storeSlug?: string;
        items?: Array<{ productId?: string; quantity?: number }>;
      }>;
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
      const result = await db.runTransaction(async (tx) => {
        const idemRef = db.collection('idempotencias_checkout').doc(`fiado_${uid}_${idempotencyKey}`);
        const idemSnap = await tx.get(idemRef);
        if (idemSnap.exists) {
          return { ...(idemSnap.data() as { saleIds: string[] }), idempotentReplay: true };
        }

        const buyerSnap = await tx.get(db.collection('compradores_alexpress').doc(uid));
        if (!buyerSnap.exists) throw Object.assign(new Error('Perfil de comprador no encontrado.'), { status: 403 });
        const buyer = buyerSnap.data() || {};
        if (buyer.cuenta_suspendida === true || buyer.kyc_estado !== 'approved') {
          throw Object.assign(new Error('Cuenta no elegible para solicitar Fiado.'), { status: 403 });
        }

        const saleIds: string[] = [];
        const stockMap = new Map<string, { ref: DocumentReference; data: Record<string, unknown>; qty: number }>();

        for (const g of body.groups!) {
          const merchantId = String(g.merchantId || '').trim();
          const storeSlug = String(g.storeSlug || '').trim().toLowerCase();
          if (!merchantId || !Array.isArray(g.items) || g.items.length === 0) {
            throw Object.assign(new Error('Tienda o productos inválidos en Fiado.'), { status: 400 });
          }
          let sData: Record<string, unknown> | null = null;
          if (storeSlug && /^[a-z0-9-]+$/.test(storeSlug)) {
            const storeSnap = await tx.get(db.collection('tiendas_publicas').doc(storeSlug));
            if (storeSnap.exists && storeSnap.data()?.vendedor_uid === merchantId) {
              sData = storeSnap.data() || null;
            }
          }
          if (!sData) {
            const qSnap = await tx.get(
              db.collection('tiendas_publicas').where('vendedor_uid', '==', merchantId).limit(1)
            );
            sData = qSnap.docs[0]?.data() || null;
          }
          if (!sData || sData.vendedor_uid !== merchantId || sData.cuenta_suspendida === true) {
            throw Object.assign(new Error('Tienda no válida o suspendida.'), { status: 400 });
          }

          let productsSubtotal = 0;
          const items: Array<Record<string, unknown>> = [];
          for (const it of g.items) {
            const productId = String(it.productId || '').trim();
            const qty = Math.floor(Number(it.quantity));
            if (!/^[a-zA-Z0-9_-]{4,128}$/.test(productId) || !Number.isInteger(qty) || qty < 1) {
              throw Object.assign(new Error('Producto o cantidad inválida.'), { status: 400 });
            }
            const prodRef = db.collection('productos_alexpress').doc(productId);
            const agg = stockMap.get(productId);
            const pSnap = agg ? null : await tx.get(prodRef);
            const pData = agg ? agg.data : pSnap?.exists ? pSnap.data() || {} : null;
            if (!pData || pData.vendedor_uid !== merchantId || pData.bloqueado_admin === true || (pData.estado_aprobacion || 'approved') !== 'approved') {
              throw Object.assign(new Error('Producto no disponible para Fiado.'), { status: 400 });
            }
            const totalQty = (agg?.qty || 0) + qty;
            if (Number(pData.stock ?? 0) < totalQty) {
              throw Object.assign(new Error(`Stock insuficiente para "${String(pData.nombre || 'Producto')}".`), { status: 409 });
            }
            stockMap.set(productId, { ref: prodRef, data: pData, qty: totalQty });

            const unitPrice = getEffectiveUnitPrice(pData, qty);
            const subtotal = round2(unitPrice * qty);
            productsSubtotal = round2(productsSubtotal + subtotal);
            items.push({
              producto_id: productId,
              nombre: String(pData.nombre || 'Producto').slice(0, 140),
              cantidad: qty,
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
            buyerLocation: { lat, lng, country: 'VE', source: 'map_click' },
            buyerAddressText: cleanAddress,
            productsSubtotalUsd: productsSubtotal,
          });
          if (!delCalc.available) {
            throw Object.assign(new Error('Tienda sin delivery activo para Fiado.'), { status: 400 });
          }

          const totalUsd = round2(productsSubtotal + delCalc.feeUsd);
          const totalUnidades = items.reduce((acc, it) => acc + Number(it.cantidad || 0), 0);
          const saleRef = db.collection('ventas_despensa').doc();
          saleIds.push(saleRef.id);
          tx.set(saleRef, {
            vendedor_uid: merchantId,
            slug_tienda: String(sData.slug || storeSlug),
            nombre_tienda: String(sData.nombre_tienda || 'Tienda AlExpressVE'),
            comprador_uid: uid,
            cliente_nombre: String(buyer.nombre_completo || 'Cliente').slice(0, 120),
            cliente_telefono: String(buyer.telefono || '').slice(0, 30),
            cliente_cedula: String(buyer.cedula || '').slice(0, 30),
            requiere_entrega: true,
            direccion_entrega: cleanAddress,
            ubicacion_lat: lat,
            ubicacion_lng: lng,
            zona_delivery: delCalc.zoneLabel,
            entrega_estado: 'pendiente_despacho',
            items,
            total_unidades: totalUnidades,
            subtotal_productos_usd: productsSubtotal,
            costo_delivery_usd: delCalc.feeUsd,
            total_usd: totalUsd,
            total_ves: round2(totalUsd * rate),
            tasa_bcv: rate,
            tipo_pago: 'fiado',
            origen: 'comprador_online',
            estado: 'fiado_pendiente',
            pago_verificado: false,
            stock_descontado: true,
            notas: String(body.notes || '').trim().slice(0, 400),
            created_at: FieldValue.serverTimestamp(),
            updated_at: FieldValue.serverTimestamp(),
          });
        }

        for (const entry of stockMap.values()) {
          const nextStock = Number(entry.data.stock ?? 0) - entry.qty;
          tx.update(entry.ref, {
            stock: nextStock,
            ventas_totales: Number(entry.data.ventas_totales ?? 0) + entry.qty,
            disponible: nextStock > 0,
            updated_at: FieldValue.serverTimestamp(),
          });
        }

        tx.set(idemRef, { saleIds, buyer_uid: uid, created_at: FieldValue.serverTimestamp() });
        writeServerAudit(tx, db, {
          actorUid: uid,
          actorName: String(buyer.nombre_completo || 'Comprador'),
          actorRole: 'comprador',
          action: 'FIADO_CREADO_SERVIDOR',
          targetType: 'ventas_despensa',
          targetId: saleIds.join(','),
          details: `Solicitud fiado autoritativa creada (${saleIds.length} tiendas)`,
        });
        return { saleIds, idempotentReplay: false };
      });

      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo procesar el fiado.' });
    }
  });

  // 3) Admin-only order payment approval/rejection with mandatory evidence & audit log
  app.post('/api/admin/orders/review-payment', requireAdminClaimAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const { masterPurchaseId, decision, reason } = (req.body || {}) as {
      masterPurchaseId?: string;
      decision?: 'approve' | 'reject';
      reason?: string;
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
      await db.runTransaction(async (tx) => {
        const masterRef = db.collection('compras_generales').doc(pid);
        const masterSnap = await tx.get(masterRef);
        if (!masterSnap.exists) throw Object.assign(new Error('Compra no encontrada.'), { status: 404 });
        const md = masterSnap.data() || {};
        if (md.estado_pago === 'approved' && decision === 'approve') {
          return; // idempotent
        }

        const hasProof =
          typeof md.comprobante_url === 'string' &&
          md.comprobante_url.trim().length >= 5 &&
          typeof md.referencia_pago === 'string' &&
          md.referencia_pago.trim().length >= 4;
        if (decision === 'approve' && !hasProof) {
          throw Object.assign(
            new Error('No se puede aprobar un pago sin comprobante y referencia válidos.'),
            { status: 400 }
          );
        }

        const nextPayState = decision === 'approve' ? 'approved' : 'rejected';
        const nextOrderState = decision === 'approve' ? 'Pago aprobado' : 'Pago rechazado';
        tx.update(masterRef, {
          estado_pago: nextPayState,
          ...(decision === 'reject' ? { motivo_rechazo_pago: cleanReason } : { motivo_rechazo_pago: '' }),
          revisado_por_uid: req.uid,
          revisado_at: new Date().toISOString(),
          updated_at: FieldValue.serverTimestamp(),
        });

        const subSnap = await tx.get(
          db.collection('subpedidos_alexpress').where('compra_general_id', '==', pid)
        );
        for (const sDoc of subSnap.docs) {
          tx.update(sDoc.ref, {
            estado_pago: nextPayState,
            estado: nextOrderState,
            updated_at: FieldValue.serverTimestamp(),
          });
        }

        writeServerAudit(tx, db, {
          actorUid: req.uid!,
          actorName: req.claims?.email || 'Admin',
          actorRole: req.claims?.role === 'super_admin' ? 'super_admin' : 'admin',
          action: decision === 'approve' ? 'PAGO_COMPRA_APROBADO_ADMIN' : 'PAGO_COMPRA_RECHAZADO_ADMIN',
          targetType: 'compra_general',
          targetId: pid,
          details:
            decision === 'approve'
              ? `Pago aprobado con evidencia verificada (${subSnap.size} subpedidos)`
              : `Pago rechazado: ${cleanReason}`,
          evidencePresent: hasProof,
        });
      });

      res.json({ ok: true, masterPurchaseId: pid, decision });
    } catch (err) {
      const e = err as Error & { status?: number };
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
      await db.runTransaction(async (tx) => {
        const proofRef = db.collection('evidencias_entrega').doc(proofId);
        const proofSnap = await tx.get(proofRef);
        if (!proofSnap.exists) throw Object.assign(new Error('Evidencia no encontrada.'), { status: 404 });
        const pd = proofSnap.data() || {};
        if (!pd.evidencia_url || String(pd.evidencia_url).trim().length < 5) {
          throw Object.assign(new Error('Evidencia sin archivo multimedia válido.'), { status: 400 });
        }

        const nowIso = new Date().toISOString();
        tx.update(proofRef, {
          revisada_admin: true,
          revisada_por_uid: req.uid,
          revisada_por_nombre: req.claims?.email || 'Admin',
          revisada_at: nowIso,
          updated_at: FieldValue.serverTimestamp(),
        });

        if (pd.tipo_origen === 'subpedido' && pd.referencia_id) {
          const subRef = db.collection('subpedidos_alexpress').doc(String(pd.referencia_id));
          tx.update(subRef, {
            estado_liquidacion: 'Disponible para transferencia',
            archivado: true,
            updated_at: FieldValue.serverTimestamp(),
          });
        }

        writeServerAudit(tx, db, {
          actorUid: req.uid!,
          actorName: req.claims?.email || 'Admin',
          actorRole: req.claims?.role === 'super_admin' ? 'super_admin' : 'admin',
          action: 'EVIDENCIA_ENTREGA_APROBADA_Y_SALDO_LIBERADO',
          targetType: String(pd.tipo_origen || 'subpedido'),
          targetId: String(pd.referencia_id || proofId),
          details: 'Evidencia validada por Administración; saldo liberado a Disponible para transferencia',
          evidencePresent: true,
        });
      });

      res.json({ ok: true, proofId });
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'Error aprobando evidencia.' });
    }
  });

  // 5) Safe order cancellation & atomic stock restoration
  app.post('/api/orders/:subOrderId/cancel', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const subOrderId = String(req.params.subOrderId || '').trim();
    const reason = String(req.body?.reason || '').trim().slice(0, 300) || 'Cancelación solicitada';
    const isAdmin = isAdminClaimOrBootstrap(req.claims || { uid: req.uid! });

    try {
      await db.runTransaction(async (tx) => {
        const subRef = db.collection('subpedidos_alexpress').doc(subOrderId);
        const subSnap = await tx.get(subRef);
        if (!subSnap.exists) throw Object.assign(new Error('Pedido no encontrado.'), { status: 404 });
        const sd = subSnap.data() || {};
        if (sd.estado === 'Cancelado' || sd.estado === 'Rechazado por tienda') {
          return; // idempotent
        }

        const isBuyer = sd.comprador_uid === req.uid;
        const isSeller = sd.vendedor_uid === req.uid;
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

        if (!isAdmin && !(isBuyer && buyerCancellable) && !(isSeller && sellerRejectable)) {
          throw Object.assign(new Error('No autorizado para cancelar este pedido en su estado actual.'), { status: 403 });
        }

        const items = Array.isArray(sd.productos) ? sd.productos : [];
        for (const it of items) {
          const productId = String((it as Record<string, unknown>).producto_id || '').trim();
          const qty = Math.max(0, Math.floor(Number((it as Record<string, unknown>).cantidad || 0)));
          if (!productId || qty <= 0) continue;
          const pRef = db.collection('productos_alexpress').doc(productId);
          const pSnap = await tx.get(pRef);
          if (!pSnap.exists) continue;
          const pd = pSnap.data() || {};
          const nextStock = Math.max(0, Number(pd.stock ?? 0)) + qty;
          const nextSales = Math.max(0, Number(pd.ventas_totales ?? 0) - qty);
          tx.update(pRef, {
            stock: nextStock,
            ventas_totales: nextSales,
            disponible: nextStock > 0,
            updated_at: FieldValue.serverTimestamp(),
          });
        }

        const nextStatus = isSeller && !isAdmin ? 'Rechazado por tienda' : 'Cancelado';
        tx.update(subRef, {
          estado: nextStatus,
          estado_liquidacion: 'Cancelado',
          motivo_cancelacion: reason,
          ...(nextStatus === 'Rechazado por tienda' ? { motivo_rechazo: reason } : {}),
          archivado: true,
          updated_at: FieldValue.serverTimestamp(),
        });

        writeServerAudit(tx, db, {
          actorUid: req.uid!,
          actorName: req.claims?.email || 'Usuario',
          actorRole: isAdmin ? 'admin' : isSeller ? 'vendedor' : 'comprador',
          action: nextStatus === 'Rechazado por tienda' ? 'PEDIDO_RECHAZADO_TIENDA' : 'PEDIDO_CANCELADO_STOCK_RESTAURADO',
          targetType: 'subpedido',
          targetId: subOrderId,
          details: `${nextStatus}: ${reason}`,
        });
      });

      res.json({ ok: true, subOrderId });
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo cancelar el pedido.' });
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
        if (!snap.exists) throw Object.assign(new Error('Producto no encontrado.'), { status: 404 });
        const pd = snap.data() || {};
        if (!isAdmin && pd.vendedor_uid !== req.uid) {
          throw Object.assign(new Error('No puedes modificar el inventario de otro comercio.'), { status: 403 });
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
      const e = err as Error & { status?: number };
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
        if (!buyerSnap.exists || buyerSnap.data()?.cuenta_suspendida === true) {
          throw Object.assign(new Error('Cuenta de comprador no habilitada para rifas.'), { status: 403 });
        }

        const raffleRef = db.collection('rifas_alexpress').doc(raffleId);
        const raffleSnap = await tx.get(raffleRef);
        if (!raffleSnap.exists) throw Object.assign(new Error('Rifa no encontrada.'), { status: 404 });
        const rd = raffleSnap.data() || {};
        if (rd.estado !== 'activa') throw Object.assign(new Error('Esta rifa ya no está activa.'), { status: 400 });
        const total = Math.max(50, Math.floor(Number(rd.total_numeros || 50)));
        if (num > total) throw Object.assign(new Error(`El número debe estar entre 1 y ${total}.`), { status: 400 });

        const entryId = `num_${num}`;
        const entryRef = raffleRef.collection('participaciones').doc(entryId);
        const existingEntry = await tx.get(entryRef);
        if (existingEntry.exists && resolveRaffleEntryStatus(existingEntry.data() || {}) !== 'rechazado') {
          throw Object.assign(new Error(`El número #${num} ya está ocupado o pendiente de verificación.`), { status: 409 });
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
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo registrar la participación.' });
    }
  });

  // 8) Strict raffle entry payment review:
  //    - APPROVE: Admin ONLY + mandatory pagos_privados evidence + audit log + increments numeros_vendidos +1
  //    - REJECT: Admin OR owning merchant + audit log (merchant CANNOT arbitrarily confirm unverified payments)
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
        const raffleSnap = await tx.get(raffleRef);
        if (!raffleSnap.exists) throw Object.assign(new Error('Rifa no encontrada.'), { status: 404 });
        const rd = raffleSnap.data() || {};
        const isOwnerMerchant = rd.vendedor_uid === req.uid;
        if (!isAdmin && !isOwnerMerchant) {
          throw Object.assign(new Error('No autorizado para revisar esta rifa.'), { status: 403 });
        }

        const entryRef = raffleRef.collection('participaciones').doc(entryId);
        const entrySnap = await tx.get(entryRef);
        if (!entrySnap.exists) throw Object.assign(new Error('Boleto no encontrado.'), { status: 404 });
        const ed = entrySnap.data() || {};
        const currentStatus = resolveRaffleEntryStatus(ed);

        if (decision === 'approve') {
          if (currentStatus === 'confirmado' && ed.pago_verificado_admin === true) {
            return; // idempotent
          }
          const paySnap = await tx.get(raffleRef.collection('pagos_privados').doc(entryId));
          const payRef = String(paySnap.data()?.referencia_pago || '').trim();
          if (!paySnap.exists || payRef.length < 4) {
            throw Object.assign(
              new Error('No existe evidencia de pago válida en pagos_privados para confirmar este boleto.'),
              { status: 400 }
            );
          }
          const sold = Math.max(0, Math.floor(Number(rd.numeros_vendidos || 0)));
          const total = Math.max(50, Math.floor(Number(rd.total_numeros || 50)));
          tx.update(entryRef, {
            estado: 'confirmado',
            pago_verificado_admin: true,
            verificado_por_uid: req.uid,
            verificado_at: new Date().toISOString(),
            updated_at: FieldValue.serverTimestamp(),
          });
          tx.update(paySnap.ref, {
            verificado_admin: true,
            verificado_por_uid: req.uid,
            verificado_at: new Date().toISOString(),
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
            throw Object.assign(
              new Error('No se puede rechazar un boleto ya confirmado sin intervención administrativa.'),
              { status: 409 }
            );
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
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'Error revisando boleto.' });
    }
  });

  // 9) Verified raffle draw — ONLY confirmed + admin-verified tickets with valid payment evidence can win
  app.post('/api/raffles/:raffleId/draw', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const raffleId = String(req.params.raffleId || '').trim();
    const winNum = Math.floor(Number(req.body?.winnerNumber));
    const isAdmin = isAdminClaimOrBootstrap(req.claims || { uid: req.uid! });

    try {
      const outcome = await db.runTransaction(async (tx) => {
        const raffleRef = db.collection('rifas_alexpress').doc(raffleId);
        const raffleSnap = await tx.get(raffleRef);
        if (!raffleSnap.exists) throw Object.assign(new Error('Rifa no encontrada.'), { status: 404 });
        const rd = raffleSnap.data() || {};
        if (!isAdmin && rd.vendedor_uid !== req.uid) {
          throw Object.assign(new Error('Solo el comercio dueño o Administración puede sortear la rifa.'), { status: 403 });
        }
        if (rd.estado !== 'activa') throw Object.assign(new Error('Esta rifa ya no está activa.'), { status: 400 });
        const total = Math.max(50, Math.floor(Number(rd.total_numeros || 50)));
        if (!Number.isInteger(winNum) || winNum < 1 || winNum > total) {
          throw Object.assign(new Error(`Número ganador inválido (1-${total}).`), { status: 400 });
        }

        const entryId = `num_${winNum}`;
        const entrySnap = await tx.get(raffleRef.collection('participaciones').doc(entryId));
        if (!entrySnap.exists) {
          throw Object.assign(
            new Error(`El boleto #${winNum} no está confirmado ni verificado. No puede ganar el sorteo.`),
            { status: 400 }
          );
        }
        const ed = entrySnap.data() || {};
        const status = resolveRaffleEntryStatus(ed);
        if (status !== 'confirmado' || ed.pago_verificado_admin !== true) {
          throw Object.assign(
            new Error(
              `El boleto #${winNum} está en estado "${status}" sin verificación administrativa de pago y no es elegible para el sorteo.`
            ),
            { status: 400 }
          );
        }

        const paySnap = await tx.get(raffleRef.collection('pagos_privados').doc(entryId));
        if (!paySnap.exists || String(paySnap.data()?.referencia_pago || '').trim().length < 4) {
          throw Object.assign(
            new Error(`El boleto #${winNum} carece de evidencia de pago válida en pagos_privados.`),
            { status: 400 }
          );
        }

        const winnerName = String(ed.comprador_alias || 'Ganador');
        tx.update(raffleRef, {
          estado: 'finalizada',
          numero_ganador: winNum,
          ganador_uid: String(ed.comprador_uid || ''),
          ganador_nombre: winnerName,
          sorteo_at: new Date().toISOString(),
          updated_at: FieldValue.serverTimestamp(),
        });

        writeServerAudit(tx, db, {
          actorUid: req.uid!,
          actorName: req.claims?.email || 'Comercio',
          actorRole: isAdmin ? 'admin' : 'vendedor',
          action: 'RIFA_SORTEO_COMPLETADO',
          targetType: 'rifa',
          targetId: raffleId,
          details: `Ganador #${winNum} confirmado (boleto verificado por Administración)`,
          evidencePresent: true,
        });

        return { winnerNumber: winNum, winnerBuyerName: winnerName };
      });

      res.json({ ok: true, ...outcome });
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo realizar el sorteo.' });
    }
  });
}
