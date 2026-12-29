import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import fs from 'node:fs';
import {
  executeAdminReviewPaymentTransaction,
  executeRecordPinFailureTransaction,
  executeApproveDeliveryProofTransaction,
  executeCancelSubOrderTransaction,
  executeCreateFiadoTransaction,
  executeCreateOrderTransaction,
  executeResolveCancellationTransaction,
  executeRevokeBuyerFamilyRecipientTransaction,
  executeUpdateProductStockTransaction,
} from '../server/securityRoutes.ts';
import { validateServiceAccountJson } from '../server/firebaseAdmin.ts';
import {
  buildStorePublicUrl,
  extractStoreSlugFromQr,
  loadImageWithCorsFallback,
  resolvePosterProductImageUrl,
  selectPosterShowcaseProducts,
} from '../src/lib/storePoster.ts';

/* ----------------------------------------------------------------------------
 * Strict In-Memory Firestore Test Double
 * - Enforces Firestore's hard invariant: NO tx.get() after ANY tx.set/update.
 * - Simulates real optimistic concurrency control with automatic retries.
 * ---------------------------------------------------------------------------- */

type DocData = Record<string, unknown>;

interface StoredDoc {
  data: DocData;
  version: number;
}

class StrictMockFirestore {
  private store = new Map<string, StoredDoc>();
  private autoIdCounter = 0;

  seed(path: string, data: DocData) {
    this.store.set(path, { data: structuredClone(data), version: 1 });
  }

  getDocData(path: string): DocData | undefined {
    const entry = this.store.get(path);
    return entry ? structuredClone(entry.data) : undefined;
  }

  listCollection(colPath: string): Array<{ id: string; data: DocData }> {
    const prefix = `${colPath}/`;
    const results: Array<{ id: string; data: DocData }> = [];
    for (const [k, v] of this.store.entries()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      if (!rest.includes('/')) {
        results.push({ id: rest, data: structuredClone(v.data) });
      }
    }
    return results;
  }

  private makeRef(docPath: string) {
    return {
      path: docPath,
      id: docPath.split('/').pop() || '',
      collection: (subCol: string) => this.makeCollection(`${docPath}/${subCol}`),
    };
  }

  private makeCollection(colPath: string) {
    return {
      path: colPath,
      isCollection: true,
      doc: (id?: string) => {
        const finalId = id || `auto_${++this.autoIdCounter}`;
        return this.makeRef(`${colPath}/${finalId}`);
      },
      where: (field: string, op: string, value: unknown) => ({
        path: colPath,
        isCollection: false,
        filters: [{ field, op, value }],
        where(nextField: string, nextOp: string, nextValue: unknown) {
          return { ...this, filters: [...this.filters, { field: nextField, op: nextOp, value: nextValue }] };
        },
        limit(n: number) {
          return { ...this, maxLimit: n };
        },
      }),
    };
  }

  collection(colPath: string) {
    return this.makeCollection(colPath);
  }

  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const maxAttempts = 12;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const readVersions = new Map<string, number>();
      const queryReadSets = new Map<string, string[]>();
      const stagedWrites: Array<{ path: string; type: 'set' | 'create' | 'update'; data: DocData }> = [];
      let hasWritten = false;

      const assertCanRead = (targetDesc: string) => {
        if (hasWritten) {
          throw new Error(
            `FIRESTORE_TX_VIOLATION: Attempted read (${targetDesc}) AFTER write inside transaction!`
          );
        }
      };

      const tx = {
        get: async (refOrQuery: {
          path: string;
          isCollection?: boolean;
          filters?: Array<{ field: string; op: string; value: unknown }>;
          maxLimit?: number;
        }) => {
          // Small microtask yield so Promise.all tests truly interleave transactions
          await Promise.resolve();
          assertCanRead(refOrQuery.path);

          if (refOrQuery.isCollection || refOrQuery.filters) {
            const filters = refOrQuery.filters || [];
            const matched = this.listCollection(refOrQuery.path).filter((d) =>
              filters.every((f) => {
                if (f.op === '==') return d.data[f.field] === f.value;
                return false;
              })
            );
            const limited = refOrQuery.maxLimit ? matched.slice(0, refOrQuery.maxLimit) : matched;
            const paths = limited.map((m) => `${refOrQuery.path}/${m.id}`);
            queryReadSets.set(
              `${refOrQuery.path}?${JSON.stringify(filters)}`,
              paths.map((p) => `${p}@${this.store.get(p)?.version || 0}`)
            );
            for (const p of paths) {
              readVersions.set(p, this.store.get(p)?.version || 0);
            }
            const docs = limited.map((m) => ({
              id: m.id,
              exists: true,
              ref: this.makeRef(`${refOrQuery.path}/${m.id}`),
              data: () => structuredClone(m.data),
            }));
            return { docs, size: docs.length, empty: docs.length === 0 };
          }

          const existing = this.store.get(refOrQuery.path);
          readVersions.set(refOrQuery.path, existing?.version || 0);
          return {
            id: refOrQuery.path.split('/').pop() || '',
            exists: Boolean(existing),
            ref: this.makeRef(refOrQuery.path),
            data: () => (existing ? structuredClone(existing.data) : undefined),
          };
        },
        set: (ref: { path: string }, data: DocData) => {
          hasWritten = true;
          stagedWrites.push({ path: ref.path, type: 'set', data: structuredClone(data) });
        },
        create: (ref: { path: string }, data: DocData) => {
          hasWritten = true;
          stagedWrites.push({ path: ref.path, type: 'create', data: structuredClone(data) });
        },
        update: (ref: { path: string }, data: DocData) => {
          hasWritten = true;
          stagedWrites.push({ path: ref.path, type: 'update', data: structuredClone(data) });
        },
      };

      const result = await fn(tx);

      // Optimistic concurrency conflict check (single-threaded JS atomic commit section)
      let conflict = false;
      for (const [p, readVer] of readVersions.entries()) {
        const curVer = this.store.get(p)?.version || 0;
        if (curVer !== readVer) {
          conflict = true;
          break;
        }
      }
      if (!conflict) {
        for (const [qKey, snapshotTokens] of queryReadSets.entries()) {
          const [colPath, rawFilters] = qKey.split('?');
          const filters = JSON.parse(rawFilters) as Array<{ field: string; op: string; value: unknown }>;
          const curMatched = this.listCollection(colPath)
            .filter((d) => filters.every((f) => (f.op === '==' ? d.data[f.field] === f.value : false)))
            .map((m) => `${colPath}/${m.id}@${this.store.get(`${colPath}/${m.id}`)?.version || 0}`);
          if (JSON.stringify(curMatched) !== JSON.stringify(snapshotTokens)) {
            conflict = true;
            break;
          }
        }
      }

      if (conflict) {
        if (attempt === maxAttempts) {
          throw new Error('Transaction contention exceeded max retries');
        }
        await new Promise((r) => setTimeout(r, 1));
        continue;
      }

      for (const w of stagedWrites) {
        const prev = this.store.get(w.path);
        const nextVersion = (prev?.version || 0) + 1;
        if (w.type === 'set') {
          this.store.set(w.path, { data: structuredClone(w.data), version: nextVersion });
        } else if (w.type === 'create') {
          if (prev) {
            throw new Error(`ALREADY_EXISTS: Document ${w.path} already exists`);
          }
          this.store.set(w.path, { data: structuredClone(w.data), version: nextVersion });
        } else {
          if (!prev) {
            throw new Error(`Cannot update missing document ${w.path}`);
          }
          this.store.set(w.path, {
            data: { ...structuredClone(prev.data), ...structuredClone(w.data) },
            version: nextVersion,
          });
        }
      }

      return result;
    }
    throw new Error('Unreachable');
  }

  asFirestore(): Firestore {
    return this as unknown as Firestore;
  }
}

function seedBaseMarketplace(mock: StrictMockFirestore) {
  mock.seed('compradores_alexpress/buyer1', {
    nombre_completo: 'María Pérez',
    telefono: '04141234567',
    cedula: 'V-20123456',
    kyc_estado: 'approved',
    cuenta_suspendida: false,
    pago_movil_reembolso: { banco: '0102', telefono: '04141234567', cedula: 'V-20123456' },
  });
  mock.seed('tiendas_publicas/tienda-alfa', {
    slug: 'tienda-alfa',
    vendedor_uid: 'sellerA',
    nombre_tienda: 'Tienda Alfa',
    delivery_habilitado: true,
    delivery_modo: 'flat',
    delivery_tarifa_fija_usd: 2,
    ubicacion_lat: 10.4806,
    ubicacion_lng: -66.9036,
    cuenta_suspendida: false,
  });
  mock.seed('tiendas_publicas/tienda-beta', {
    slug: 'tienda-beta',
    vendedor_uid: 'sellerB',
    nombre_tienda: 'Tienda Beta',
    delivery_habilitado: true,
    delivery_modo: 'flat',
    delivery_tarifa_fija_usd: 3,
    ubicacion_lat: 10.49,
    ubicacion_lng: -66.89,
    cuenta_suspendida: false,
  });
  mock.seed('productos_alexpress/prodA1', {
    vendedor_uid: 'sellerA',
    nombre: 'Harina PAN 1kg',
    precio_usd: 1.5,
    stock: 20,
    ventas_totales: 5,
    estado_aprobacion: 'approved',
    bloqueado_admin: false,
    foto_url: 'https://example.com/harina.jpg',
  });
  mock.seed('productos_alexpress/prodA2', {
    vendedor_uid: 'sellerA',
    nombre: 'Arroz Mary 1kg',
    precio_usd: 2.0,
    stock: 15,
    ventas_totales: 3,
    estado_aprobacion: 'approved',
    bloqueado_admin: false,
    imagen_url: 'https://example.com/arroz.jpg',
  });
  mock.seed('productos_alexpress/prodB1', {
    vendedor_uid: 'sellerB',
    nombre: 'Café Fama 500g',
    precio_usd: 5.0,
    stock: 10,
    ventas_totales: 2,
    estado_aprobacion: 'approved',
    bloqueado_admin: false,
  });
}

/* ----------------------------------------------------------------------------
 * Mandatory Security Scenarios
 * ---------------------------------------------------------------------------- */

test('Scenario 1: Admin payment approval reads master + all suborders before writing and records audit log', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('compras_generales/mp1', {
    comprador_uid: 'buyer1',
    estado_pago: 'submitted',
    comprobante_url: 'https://firebasestorage.googleapis.com/v0/b/x/proof.jpg',
    referencia_pago: 'REF998877',
  });
  mock.seed('subpedidos_alexpress/sub1', { compra_general_id: 'mp1', vendedor_uid: 'seller1', total_cobro_usd: 12.5, estado_pago: 'submitted', estado: 'Comprobante enviado' });
  mock.seed('subpedidos_alexpress/sub2', { compra_general_id: 'mp1', vendedor_uid: 'seller2', total_cobro_usd: 8, estado_pago: 'submitted', estado: 'Comprobante enviado' });

  // Without confirmBankVerified checkbox -> must reject
  await assert.rejects(
    () =>
      executeAdminReviewPaymentTransaction(mock.asFirestore(), {
        masterPurchaseId: 'mp1',
        decision: 'approve',
        reason: 'Ok',
        confirmBankVerified: false,
        actorUid: 'admin1',
        actorEmail: 'admin@alexpressve.app',
        actorRole: 'admin',
      }),
    /confirmar explícitamente/i
  );

  // With confirmBankVerified -> must succeed atomically with strict read-before-write
  const res = await executeAdminReviewPaymentTransaction(mock.asFirestore(), {
    masterPurchaseId: 'mp1',
    decision: 'approve',
    reason: 'Abono verificado en BNC',
    confirmBankVerified: true,
    actorUid: 'admin1',
    actorEmail: 'admin@alexpressve.app',
    actorRole: 'admin',
  });

  assert.equal(res.ok, true);
  assert.equal(res.subOrderCount, 2);
  assert.equal(res.bankIntegration, false);
  assert.equal(mock.getDocData('compras_generales/mp1')?.estado_pago, 'approved');
  assert.equal(mock.getDocData('compras_generales/mp1')?.verificacion_bancaria_automatica, false);
  assert.equal(mock.getDocData('subpedidos_alexpress/sub1')?.estado, 'Pago aprobado');
  assert.equal(mock.getDocData('subpedidos_alexpress/sub2')?.estado, 'Pago aprobado');
  const audits = mock.listCollection('audit_logs');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].data.accion, 'PAGO_COMPRA_APROBADO_ADMIN');
  const notifications = mock.listCollection('notificaciones_alexpress');
  assert.equal(notifications.length, 3, 'buyer and both sellers must be notified in the same transaction');
  assert.equal(mock.getDocData('notificaciones_alexpress/pago_revision_comprador_mp1')?.target_uid, 'buyer1');
  assert.equal(mock.getDocData('notificaciones_alexpress/pago_revision_vendedor_sub1')?.target_uid, 'seller1');
  assert.equal(mock.getDocData('notificaciones_alexpress/pago_revision_vendedor_sub2')?.target_uid, 'seller2');
});

test('Scenario 1b: rejected payment creates one authoritative antifraud alert after the second rejection', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('compras_generales/mp_previous', { comprador_uid: 'buyer1', estado_pago: 'rejected' });
  mock.seed('compras_generales/mp_other_buyer', { comprador_uid: 'buyer2', estado_pago: 'rejected' });
  mock.seed('compras_generales/mp_current', {
    comprador_uid: 'buyer1',
    nombre_comprador: 'Comprador Uno',
    estado_pago: 'submitted',
    comprobante_url: 'https://firebasestorage.googleapis.com/v0/b/x/proof.jpg',
    referencia_pago: 'REF12345',
  });
  mock.seed('subpedidos_alexpress/sub_current', { compra_general_id: 'mp_current', estado_pago: 'submitted', estado: 'Comprobante enviado' });

  const result = await executeAdminReviewPaymentTransaction(mock.asFirestore(), {
    masterPurchaseId: 'mp_current',
    decision: 'reject',
    reason: 'Comprobante ilegible',
    confirmBankVerified: false,
    actorUid: 'admin1',
    actorEmail: 'admin@alexpressve.app',
    actorRole: 'admin',
  });

  assert.equal(result.ok, true);
  assert.equal(result.antifraudAttempts, 2);
  assert.equal(result.antifraudAlertId, 'rechazo_pago_mp_current');
  assert.equal(mock.getDocData('compras_generales/mp_current')?.estado_pago, 'rejected');
  assert.equal(mock.getDocData('subpedidos_alexpress/sub_current')?.estado_pago, 'rejected');
  const alert = mock.getDocData('alertas_antifraude/rechazo_pago_mp_current');
  assert.equal(alert?.tipo, 'comprobante_rechazado');
  assert.equal(alert?.usuario_uid, 'buyer1');
  assert.equal(alert?.intentos, 2);
  assert.equal(alert?.source_purchase_id, 'mp_current');
  assert.equal(alert?.ip_key, 'not_collected');
  assert.equal(mock.getDocData('contadores_antifraude/buyer1')?.comprobantes_rechazados, 2);
  assert.equal(mock.listCollection('audit_logs').some((entry) => entry.data.accion === 'ALERTA_ANTIFRAUDE_GENERADA'), true);
});

test('Scenario 1c: concurrent rejected payments serialize through the per-buyer antifraud counter', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('compras_generales/mp_previous', { comprador_uid: 'buyer1', estado_pago: 'rejected' });
  for (const id of ['mp_a', 'mp_b']) {
    mock.seed('compras_generales/' + id, {
      comprador_uid: 'buyer1',
      nombre_comprador: 'Comprador Uno',
      estado_pago: 'submitted',
      comprobante_url: 'https://firebasestorage.googleapis.com/v0/b/x/proof.jpg',
      referencia_pago: 'REF12345',
    });
    mock.seed('subpedidos_alexpress/sub_' + id, { compra_general_id: id, estado_pago: 'submitted', estado: 'Comprobante enviado' });
  }
  const review = (masterPurchaseId: string) => executeAdminReviewPaymentTransaction(mock.asFirestore(), {
    masterPurchaseId,
    decision: 'reject',
    reason: 'Comprobante ilegible',
    confirmBankVerified: false,
    actorUid: 'admin1',
    actorEmail: 'admin@alexpressve.app',
    actorRole: 'admin',
  });
  const results = await Promise.all([review('mp_a'), review('mp_b')]);
  assert.equal(results.every((result) => result.ok), true);
  assert.equal(mock.getDocData('contadores_antifraude/buyer1')?.comprobantes_rechazados, 3);
  assert.equal(mock.listCollection('alertas_antifraude').length, 2);
  assert.deepEqual(
    mock.listCollection('alertas_antifraude').map((entry) => entry.data.intentos).sort(),
    [2, 3]
  );
});

test('Scenario 1d: PIN failure telemetry counts server-side, alerts on the third event, and serializes concurrent reports', async () => {
  const mock = new StrictMockFirestore();
  const first = await executeRecordPinFailureTransaction(mock.asFirestore(), { uid: 'buyerPin', email: 'buyer@example.test', nowMs: 100_000 });
  assert.equal(first.attempts, 1);
  assert.equal(first.alertCreated, false);

  const concurrent = await Promise.all([
    executeRecordPinFailureTransaction(mock.asFirestore(), { uid: 'buyerPin', email: 'buyer@example.test', nowMs: 101_000 }),
    executeRecordPinFailureTransaction(mock.asFirestore(), { uid: 'buyerPin', email: 'buyer@example.test', nowMs: 102_000 }),
  ]);
  assert.deepEqual(concurrent.map((entry) => entry.attempts).sort(), [2, 3]);
  const alertId = concurrent.find((entry) => entry.alertCreated)?.alertId;
  assert.equal(typeof alertId, 'string');
  const alert = mock.getDocData('alertas_antifraude/' + alertId);
  assert.equal(alert?.tipo, 'pin_fallido');
  assert.equal(alert?.origen_evento, 'reporte_cliente_autenticado_no_verificado');
  assert.match(String(alert?.detalles || ''), /no se verifica de forma independiente/);
  assert.equal(alert?.usuario_uid, 'buyerPin');
  assert.equal(alert?.intentos, 3);
  assert.equal(alert?.resuelta, false);
  assert.equal(mock.listCollection('contadores_antifraude').find((entry) => entry.data.usuario_uid === 'buyerPin')?.data.pin_fallidos_ventana, 3);
});

test('Scenario 2: Order cancellation with multiple products reads all products before writing and restores stock + creates refund', async () => {
  const mock = new StrictMockFirestore();
  seedBaseMarketplace(mock);
  mock.seed('subpedidos_alexpress/subMulti', {
    compra_general_id: 'mp1',
    comprador_uid: 'buyer1',
    nombre_comprador: 'María Pérez',
    vendedor_uid: 'sellerA',
    nombre_tienda: 'Tienda Alfa',
    estado_pago: 'approved',
    estado: 'Pedido recibido por la tienda',
    total_cobro_usd: 9.0,
    tasa_bcv: 40,
    stock_restaurado: false,
    productos: [
      { producto_id: 'prodA1', cantidad: 2 },
      { producto_id: 'prodA2', cantidad: 3 },
      { producto_id: 'prodA1', cantidad: 1 }, // duplicate line aggregated -> 3 total
    ],
  });

  const res = await executeCancelSubOrderTransaction(mock.asFirestore(), {
    subOrderId: 'subMulti',
    reason: 'Sin stock en almacén',
    actorUid: 'sellerA',
    actorEmail: 'seller@alfa.ve',
    isAdmin: false,
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'Rechazado por tienda');
  assert.equal(mock.getDocData('productos_alexpress/prodA1')?.stock, 23); // 20 + (2+1)
  assert.equal(mock.getDocData('productos_alexpress/prodA1')?.ventas_totales, 2); // 5 - 3
  assert.equal(mock.getDocData('productos_alexpress/prodA2')?.stock, 18); // 15 + 3
  assert.equal(mock.getDocData('subpedidos_alexpress/subMulti')?.stock_restaurado, true);
  assert.equal(mock.listCollection('reembolsos_alexpress').length, 1);
});

test('Scenario 3: Two concurrent cancellations restore stock EXACTLY ONCE', async () => {
  const mock = new StrictMockFirestore();
  seedBaseMarketplace(mock);
  mock.seed('subpedidos_alexpress/subRace', {
    compra_general_id: 'mp1',
    comprador_uid: 'buyer1',
    nombre_comprador: 'María Pérez',
    vendedor_uid: 'sellerA',
    nombre_tienda: 'Tienda Alfa',
    estado_pago: 'approved',
    estado: 'Pago aprobado',
    total_cobro_usd: 5.0,
    tasa_bcv: 40,
    stock_restaurado: false,
    productos: [{ producto_id: 'prodA1', cantidad: 4 }],
  });

  const [r1, r2] = await Promise.all([
    executeCancelSubOrderTransaction(mock.asFirestore(), {
      subOrderId: 'subRace',
      reason: 'Cancelación simultánea 1',
      actorUid: 'buyer1',
      actorEmail: 'buyer1@ve.app',
      isAdmin: false,
    }),
    executeCancelSubOrderTransaction(mock.asFirestore(), {
      subOrderId: 'subRace',
      reason: 'Cancelación simultánea 2',
      actorUid: 'buyer1',
      actorEmail: 'buyer1@ve.app',
      isAdmin: false,
    }),
  ]);

  const replays = [r1, r2].filter((r) => r.idempotentReplay).length;
  assert.equal(replays, 1);
  assert.equal(mock.getDocData('productos_alexpress/prodA1')?.stock, 24); // restored ONCE: 20 + 4
  assert.equal(mock.listCollection('reembolsos_alexpress').length, 1);
});

test('Scenario 4: Raffle system is completely removed from backend, frontend, rules, and blueprint', () => {
  const secRoutes = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  const blueprint = fs.readFileSync('firebase-blueprint.json', 'utf8');
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const typesCode = fs.readFileSync('src/types.ts', 'utf8');
  const merchantCode = fs.readFileSync('src/components/MerchantDashboard.tsx', 'utf8');
  const buyerCode = fs.readFileSync('src/components/BuyerMarketplace.tsx', 'utf8');
  const adminCode = fs.readFileSync('src/components/AdminConsole.tsx', 'utf8');

  assert.equal(secRoutes.includes('/api/raffles'), false);
  assert.equal(secRoutes.includes('executeRaffleDrawTransaction'), false);
  assert.equal(secRoutes.includes('executeRaffleCommitTransaction'), false);
  assert.equal(rules, consoleTxt);
  assert.equal(rules.includes('match /rifas_alexpress'), false);
  assert.equal(rules.includes('match /sorteo_compromisos'), false);
  assert.equal(rules.includes('match /participaciones'), false);
  assert.equal(rules.includes('match /pagos_privados'), false);
  assert.equal(blueprint.includes('rifas_alexpress'), false);
  assert.equal(blueprint.includes('RaffleEntry'), false);
  assert.equal(apiCode.includes('createMerchantRaffle'), false);
  assert.equal(apiCode.includes('participateInRaffle'), false);
  assert.equal(apiCode.includes('drawMerchantRaffleWinner'), false);
  assert.equal(typesCode.includes('RaffleRecord'), false);
  assert.equal(typesCode.includes('rifa_resultado'), false);
  assert.equal(merchantCode.includes("view === 'rifas'"), false);
  assert.equal(buyerCode.includes("tab === 'raffles'"), false);
  assert.equal(adminCode.includes('adminRaffles'), false);
});

test('Scenario 5: Promotional store QR poster strictly isolates single store (rejecting missing merchantId), searches past first 8 items, prioritizes fotoUrl/imageUrl/imagenUrl, and caps at 4', () => {
  const merchantCode = fs.readFileSync('src/components/MerchantDashboard.tsx', 'utf8');
  const storefrontCode = fs.readFileSync('src/components/PublicStorefront.tsx', 'utf8');
  const merchantPosterCall = merchantCode.slice(
    Math.max(0, merchantCode.indexOf('await downloadStorePromotionalPoster') - 800),
    merchantCode.indexOf('await downloadStorePromotionalPoster') + 300
  );
  const storefrontPosterCall = storefrontCode.slice(
    Math.max(0, storefrontCode.indexOf('await downloadStorePromotionalPoster') - 100),
    storefrontCode.indexOf('await downloadStorePromotionalPoster') + 900
  );
  assert.equal(merchantPosterCall.includes('.slice(0, 8)'), false, 'MerchantDashboard must not slice(0, 8) before poster photo selection');
  assert.equal(storefrontPosterCall.includes('.slice(0, 8)'), false, 'PublicStorefront must not slice(0, 8) before poster photo selection');

  const noPhotoPrefix = Array.from({ length: 9 }, (_, i) => ({
    merchantId: 'sellerA',
    name: `Sin Foto ${i + 1}`,
    priceUsd: 2.0,
  }));

  const picked = selectPosterShowcaseProducts(
    [
      ...noPhotoPrefix,
      { name: 'Sin MerchantId', priceUsd: 1.0, fotoUrl: 'https://cdn.example.com/orphan.jpg' },
      { merchantId: 'sellerB', name: 'Producto Otra Tienda', priceUsd: 9.9, fotoUrl: 'https://cdn.example.com/intruder.jpg' },
      { merchantId: 'sellerA', name: 'Harina PAN', priceUsd: 1.5, fotoUrl: 'https://cdn.example.com/harina.jpg' },
      { merchantId: 'sellerA', name: 'Arroz Mary', priceUsd: 2.2, imagenUrl: 'https://cdn.example.com/arroz.png' },
      { merchantId: 'sellerA', name: 'Pasta', priceUsd: 1.8, imageUrl: 'https://cdn.example.com/pasta.webp' },
      { merchantId: 'sellerA', name: 'URL Insegura', priceUsd: 3.0, imageUrl: 'javascript:alert(1)' },
      { merchantId: 'sellerA', name: 'SVG Inseguro', priceUsd: 3.0, imageUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { merchantId: 'sellerA', name: 'Aceite', priceUsd: 4.0, fotoUrl: 'https://cdn.example.com/aceite.jpg' },
      { merchantId: 'sellerA', name: 'Extra 5', priceUsd: 5.0, fotoUrl: 'https://cdn.example.com/extra.jpg' },
    ],
    'sellerA',
    4
  );

  assert.equal(picked.length, 4);
  assert.equal(picked.some((p) => !p.merchantId || p.merchantId !== 'sellerA'), false);
  assert.deepEqual(
    picked.map((p) => p.name),
    ['Harina PAN', 'Arroz Mary', 'Pasta', 'Aceite']
  );

  assert.equal(
    resolvePosterProductImageUrl({
      name: 'Test',
      priceUsd: 1,
      fotoUrl: 'https://cdn.example.com/f.jpg',
      imageUrl: 'https://cdn.example.com/i.jpg',
      imagenUrl: 'https://cdn.example.com/im.jpg',
    }),
    'https://cdn.example.com/f.jpg'
  );
  assert.equal(
    resolvePosterProductImageUrl({ name: 'Bad', priceUsd: 1, fotoUrl: 'javascript:alert(1)' }),
    ''
  );
  assert.equal(
    resolvePosterProductImageUrl({ name: 'Svg', priceUsd: 1, imageUrl: 'data:image/svg+xml,<svg/>' }),
    ''
  );
});

test('Scenario 6: Store poster image loader retries direct -> proxy fallback (including Cloudinary) and returns null for placeholder card', async () => {
  const attempted: string[] = [];
  const fakeImg = { width: 100, height: 100 } as HTMLImageElement;

  // Proxy fallback succeeds when direct load fails (even for Cloudinary URLs)
  const cloudUrl = 'https://res.cloudinary.com/demo/image/upload/sample.jpg';
  const loaded = await loadImageWithCorsFallback(cloudUrl, async (candidate) => {
    attempted.push(candidate);
    if (candidate.startsWith('/api/image-proxy?url=')) return fakeImg;
    return null;
  });
  assert.equal(loaded, fakeImg);
  assert.equal(attempted[0], cloudUrl);
  assert.ok(attempted.some((u) => u.startsWith('/api/image-proxy?url=')));

  // When all attempts fail, returns null cleanly so poster draws coherent placeholder card
  const fallback = await loadImageWithCorsFallback('https://cdn.example.com/broken.jpg', async () => null);
  assert.equal(fallback, null);

  // Unsafe URLs never invoke the loader
  let called = false;
  const blocked = await loadImageWithCorsFallback('javascript:alert(1)', async () => {
    called = true;
    return fakeImg;
  });
  assert.equal(blocked, null);
  assert.equal(called, false);
});

test('Scenario 7: Multi-store Fiado checkout passes strict read-before-write transaction ordering', async () => {
  const mock = new StrictMockFirestore();
  seedBaseMarketplace(mock);

  const res = await executeCreateFiadoTransaction(mock.asFirestore(), {
    uid: 'buyer1',
    idempotencyKey: 'fiado_key_12345',
    cleanAddress: 'Av. Libertador, Caracas',
    lat: 10.49,
    lng: -66.89,
    notes: 'Entrega en la tarde',
    rate: 40,
    groups: [
      { merchantId: 'sellerA', storeSlug: 'tienda-alfa', items: [{ productId: 'prodA1', quantity: 2 }] },
      { merchantId: 'sellerB', storeSlug: 'tienda-beta', items: [{ productId: 'prodB1', quantity: 1 }] },
    ],
  });

  assert.equal(res.saleIds.length, 2);
  assert.equal(mock.getDocData('productos_alexpress/prodA1')?.stock, 18);
  assert.equal(mock.getDocData('productos_alexpress/prodB1')?.stock, 9);
});

test('Scenario 8: Multi-store order creation preserves 20%/80%/0% commission split, foto_url fallback, and idempotency', async () => {
  const mock = new StrictMockFirestore();
  seedBaseMarketplace(mock);

  const payload = {
    uid: 'buyer1',
    idempotencyKey: 'checkout_idem_abc123',
    cleanAddress: 'Chacao, Caracas, VE',
    lat: 10.495,
    lng: -66.853,
    paymentMethod: 'pago_movil' as const,
    paymentBankOrigin: 'Banesco',
    cleanRef: '12345678',
    paymentDateTime: '2026-12-21T10:00',
    cleanProofUrl: 'https://firebasestorage.googleapis.com/v0/b/x/receipt.png',
    rate: 50,
    rateSource: 'bcv_auto',
    groups: [
      {
        merchantId: 'sellerA',
        storeSlug: 'tienda-alfa',
        items: [
          { productId: 'prodA1', quantity: 2 }, // $3.00
          { productId: 'prodA2', quantity: 1 }, // $2.00 -> subtotal $5.00, comm $1.00, net $4.00, delivery $2.00
        ],
      },
    ],
  };

  const first = await executeCreateOrderTransaction(mock.asFirestore(), payload);
  const replay = await executeCreateOrderTransaction(mock.asFirestore(), payload);

  assert.equal(first.idempotentReplay, false);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.masterPurchaseId, first.masterPurchaseId);
  assert.equal(mock.getDocData('productos_alexpress/prodA1')?.stock, 18); // deducted ONCE
  assert.equal(mock.getDocData('productos_alexpress/prodA2')?.stock, 14); // deducted ONCE

  const sub = mock.getDocData(`subpedidos_alexpress/${first.subOrderIds[0]}`)!;
  assert.equal(sub.subtotal_productos_usd, 5);
  assert.equal(sub.costo_delivery_usd, 2);
  assert.equal(sub.comision_alexpress_usd, 1); // 20% of $5 products ONLY
  assert.equal(sub.ganancia_tienda_usd, 4); // 80% of $5 products
  assert.equal(sub.total_cobro_usd, 7); // $5 + $2 delivery (0% commission on delivery)
  const items = sub.productos as Array<Record<string, unknown>>;
  assert.equal(items[0].imagen_url, 'https://example.com/harina.jpg');
  assert.equal(items[1].imagen_url, 'https://example.com/arroz.jpg');
});

test('Scenario 9: Delivery proof approval refuses premature payout release and admin resolve-cancellation is atomic', async () => {
  const mock = new StrictMockFirestore();
  seedBaseMarketplace(mock);
  mock.seed('evidencias_entrega/ev1', {
    tipo_origen: 'subpedido',
    referencia_id: 'subDel',
    evidencia_url: 'https://firebasestorage.googleapis.com/v0/b/x/delivery.jpg',
    revisada_admin: false,
  });
  mock.seed('subpedidos_alexpress/subDel', {
    estado_pago: 'approved',
    estado: 'En camino',
    estado_liquidacion: 'Pendiente de entrega',
  });

  await assert.rejects(
    () =>
      executeApproveDeliveryProofTransaction(mock.asFirestore(), {
        proofId: 'ev1',
        actorUid: 'admin1',
        actorEmail: 'admin@ve.app',
        actorRole: 'admin',
      }),
    /no está en estado "Entregado"/i
  );

  // Move to Entregado -> now releases payout cleanly
  mock.seed('subpedidos_alexpress/subDel', {
    estado_pago: 'approved',
    estado: 'Entregado',
    estado_liquidacion: 'Pendiente de entrega',
  });
  const okRes = await executeApproveDeliveryProofTransaction(mock.asFirestore(), {
    proofId: 'ev1',
    actorUid: 'admin1',
    actorEmail: 'admin@ve.app',
    actorRole: 'admin',
  });
  assert.equal(okRes.ok, true);
  assert.equal(mock.getDocData('subpedidos_alexpress/subDel')?.estado_liquidacion, 'Disponible para transferencia');

  // Admin resolve cancellation restores stock once and creates refund atomically
  mock.seed('subpedidos_alexpress/subCan', {
    compra_general_id: 'mp2',
    comprador_uid: 'buyer1',
    vendedor_uid: 'sellerA',
    estado_pago: 'approved',
    estado: 'Preparando pedido',
    estado_cancelacion: 'requested',
    total_cobro_usd: 4.0,
    tasa_bcv: 40,
    stock_restaurado: false,
    productos: [{ producto_id: 'prodA2', cantidad: 2 }],
  });
  await executeResolveCancellationTransaction(mock.asFirestore(), {
    subOrderId: 'subCan',
    approve: true,
    note: 'Aprobado por soporte',
    actorUid: 'admin1',
    actorEmail: 'admin@ve.app',
    actorRole: 'admin',
  });
  assert.equal(mock.getDocData('productos_alexpress/prodA2')?.stock, 17);
  assert.equal(mock.getDocData('subpedidos_alexpress/subCan')?.estado_cancelacion, 'approved');
  assert.equal(mock.listCollection('reembolsos_alexpress').length, 1);
});

test('Service account validator & store QR URL/slug helpers work safely', () => {
  assert.equal(validateServiceAccountJson({}).ok, false);
  assert.equal(
    validateServiceAccountJson({
      type: 'service_account',
      project_id: 'marketplaceomnicanal',
      client_email: 'sa@marketplaceomnicanal.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n',
    }).ok,
    true
  );

  const url = buildStorePublicUrl('mi-tienda-ccs', 'https://strangeworldsh.github.io/alexpressve/');
  assert.equal(url, 'https://strangeworldsh.github.io/alexpressve/?tienda=mi-tienda-ccs');
  assert.equal(extractStoreSlugFromQr(url), 'mi-tienda-ccs');
  assert.equal(extractStoreSlugFromQr('https://example.com/#/tienda/bodegon-sur'), 'bodegon-sur');
  assert.equal(extractStoreSlugFromQr('alexpressve://tienda/cafe-andes'), 'cafe-andes');
  assert.equal(extractStoreSlugFromQr('7591234567890'), null); // EAN-13 barcode must NOT open a store
  assert.equal(extractStoreSlugFromQr('https://malicious.example/phish'), null);
});

test('Scenario 11: Hardened stock endpoint prevents blocked/rejected/pending reactivation, validates limits, and keeps stock/disponible coherent', async () => {
  const mock = new StrictMockFirestore();
  seedBaseMarketplace(mock);
  mock.seed('productos_alexpress/prodBlocked', {
    vendedor_uid: 'sellerA',
    nombre: 'Bloqueado Admin',
    stock: 2,
    disponible: false,
    bloqueado_admin: true,
    estado_aprobacion: 'rejected',
    aprobado_admin: false,
  });
  mock.seed('productos_alexpress/prodRejected', {
    vendedor_uid: 'sellerA',
    nombre: 'Rechazado Admin',
    stock: 5,
    disponible: false,
    bloqueado_admin: false,
    estado_aprobacion: 'rejected',
    aprobado_admin: false,
  });
  mock.seed('productos_alexpress/prodPending', {
    vendedor_uid: 'sellerA',
    nombre: 'Pendiente Admin',
    stock: 3,
    disponible: false,
    bloqueado_admin: false,
    estado_aprobacion: 'pending_review',
    aprobado_admin: false,
  });

  // Invalid productId & quantities -> 400
  await assert.rejects(
    () => executeUpdateProductStockTransaction(mock.asFirestore(), { productId: '../bad', nextStock: 5, actorUid: 'sellerA', actorEmail: 's@a.ve', isAdmin: false }),
    (e: Error & { status?: number }) => e.status === 400
  );
  for (const badQty of [-1, 1.5, 1_000_001]) {
    await assert.rejects(
      () => executeUpdateProductStockTransaction(mock.asFirestore(), { productId: 'prodA1', nextStock: badQty, actorUid: 'sellerA', actorEmail: 's@a.ve', isAdmin: false }),
      (e: Error & { status?: number }) => e.status === 400
    );
  }

  // Wrong owner -> 403
  await assert.rejects(
    () => executeUpdateProductStockTransaction(mock.asFirestore(), { productId: 'prodA1', nextStock: 10, actorUid: 'sellerB', actorEmail: 's@b.ve', isAdmin: false }),
    (e: Error & { status?: number }) => e.status === 403
  );

  // Explicit reactivation of blocked, rejected, and pending items -> 409
  for (const id of ['prodBlocked', 'prodRejected', 'prodPending']) {
    await assert.rejects(
      () => executeUpdateProductStockTransaction(mock.asFirestore(), { productId: id, nextStock: 10, requestedAvailable: true, actorUid: 'sellerA', actorEmail: 's@a.ve', isAdmin: false }),
      (e: Error & { status?: number }) => e.status === 409
    );
    // Even without requestedAvailable, stock updates force disponible: false
    const updated = await executeUpdateProductStockTransaction(mock.asFirestore(), {
      productId: id,
      nextStock: 10,
      actorUid: 'sellerA',
      actorEmail: 's@a.ve',
      isAdmin: false,
    });
    assert.equal(updated.disponible, false);
    assert.equal(mock.getDocData(`productos_alexpress/${id}`)?.disponible, false);
  }

  // Zero stock forces disponible: false and rejects requestedAvailable: true
  await assert.rejects(
    () => executeUpdateProductStockTransaction(mock.asFirestore(), { productId: 'prodA1', nextStock: 0, requestedAvailable: true, actorUid: 'sellerA', actorEmail: 's@a.ve', isAdmin: false }),
    (e: Error & { status?: number }) => e.status === 400
  );
  const zeroRes = await executeUpdateProductStockTransaction(mock.asFirestore(), {
    productId: 'prodA1',
    nextStock: 0,
    actorUid: 'sellerA',
    actorEmail: 's@a.ve',
    isAdmin: false,
  });
  assert.equal(zeroRes.disponible, false);

  // Approved item with stock > 0 becomes available cleanly and writes audit log
  const okRes = await executeUpdateProductStockTransaction(mock.asFirestore(), {
    productId: 'prodA1',
    nextStock: 12,
    actorUid: 'sellerA',
    actorEmail: 's@a.ve',
    isAdmin: false,
  });
  assert.equal(okRes.disponible, true);
  assert.equal(mock.listCollection('audit_logs').length >= 1, true);

  // Concurrent stock updates serialize cleanly without violating transaction ordering
  await Promise.all([
    executeUpdateProductStockTransaction(mock.asFirestore(), { productId: 'prodA2', nextStock: 7, actorUid: 'sellerA', actorEmail: 's@a.ve', isAdmin: false }),
    executeUpdateProductStockTransaction(mock.asFirestore(), { productId: 'prodA2', nextStock: 9, actorUid: 'sellerA', actorEmail: 's@a.ve', isAdmin: false }),
  ]);
  const finalStock = mock.getDocData('productos_alexpress/prodA2')?.stock;
  assert.ok(finalStock === 7 || finalStock === 9);
});

test('Scenario 13: antifraud alert writes are server-only and client code uses protected backend endpoints', () => {
  const routes = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const pinGate = fs.readFileSync('src/components/PinSecurityGate.tsx', 'utf8');
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(routes, /ALERTA_ANTIFRAUDE_GENERADA/);
  assert.match(routes, /\/api\/admin\/antifraud-alerts\/:alertId\/resolve/);
  assert.match(routes, /\/api\/security\/pin-failed/);
  assert.match(apiCode, /\/api\/admin\/antifraud-alerts\//);
  assert.match(apiCode, /reportPinFailure/);
  assert.doesNotMatch(apiCode, /addDoc\(collection\(db, COLLECTIONS\.ANTIFRAUD_ALERTS/);
  assert.match(pinGate, /reportPinFailure\(\)/);
  assert.doesNotMatch(pinGate, /reportAntifraudAlert/);
  assert.match(rules, /match \/alertas_antifraude\/\{alertId\}[\s\S]*?allow create, update, delete: if false;/);
});

test('Scenario 12: Firestore rules & console.txt completely remove client gemini self-approval on products', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');

  assert.equal(rules, consoleTxt);
  assert.equal(rules.includes("incoming().get('moderado_por_ia', '') == 'gemini'"), false);
  assert.equal(rules.includes("incoming().get('revisado_por_nombre', '') == ''"), true);
  assert.equal(rules.includes("incoming().get('disponible', false) == false"), true);
  assert.equal(rules.includes("incoming().get('stock', 0) == existing().get('stock', 0)"), true);
  assert.equal(rules.includes("incoming().get('disponible', false) == existing().get('disponible', false)"), true);
  assert.equal(apiCode.includes("revisado_por_uid: 'gemini-ia'"), false);
  assert.equal(apiCode.includes('PRODUCT_APPROVED_BY_GEMINI_AI'), false);
});

test('Scenario 14: concurrent/duplicate payment references & receipts are blocked (409) and confirmed orders reject cancellation (409)', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('compradores_alexpress/buyerU1', { nombre_completo: 'Buyer U1', kyc_estado: 'approved', cuenta_suspendida: false });
  mock.seed('compradores_alexpress/buyerU2', { nombre_completo: 'Buyer U2', kyc_estado: 'approved', cuenta_suspendida: false });
  mock.seed('tiendas_publicas/tienda-u', {
    vendedor_uid: 'sellerU',
    slug: 'tienda-u',
    nombre_tienda: 'Tienda U',
    cuenta_suspendida: false,
    delivery_habilitado: true,
    delivery_modo: 'free',
    ubicacion_lat: 10.48,
    ubicacion_lng: -66.9,
  });
  mock.seed('productos_alexpress/prodU1', {
    vendedor_uid: 'sellerU',
    nombre: 'Cafe U',
    precio_usd: 10,
    stock: 10,
    disponible: true,
    bloqueado_admin: false,
    estado_aprobacion: 'approved',
    ventas_totales: 0,
  });

  const sharedRef = '88442200';
  const sharedProof = 'https://res.cloudinary.com/llrgc17y/image/upload/v1/comprobantes/shared_tx.jpg';
  const results = await Promise.allSettled([
    executeCreateOrderTransaction(mock.asFirestore(), {
      uid: 'buyerU1',
      idempotencyKey: 'idem_u1_unique_01',
      cleanAddress: 'Caracas Centro',
      lat: 10.48,
      lng: -66.9,
      paymentMethod: 'pago_movil',
      paymentBankOrigin: 'Banesco',
      cleanRef: sharedRef,
      paymentDateTime: '2026-12-27T10:00',
      cleanProofUrl: sharedProof,
      rate: 50,
      rateSource: 'bcv_auto',
      groups: [{ merchantId: 'sellerU', storeSlug: 'tienda-u', items: [{ productId: 'prodU1', quantity: 1 }] }],
    }),
    executeCreateOrderTransaction(mock.asFirestore(), {
      uid: 'buyerU2',
      idempotencyKey: 'idem_u2_unique_02',
      cleanAddress: 'Caracas Este',
      lat: 10.48,
      lng: -66.9,
      paymentMethod: 'pago_movil',
      paymentBankOrigin: 'Banesco',
      cleanRef: '8844-2200',
      paymentDateTime: '2026-12-27T10:01',
      cleanProofUrl: 'https://res.cloudinary.com/llrgc17y/image/upload/v1/comprobantes/other_tx.jpg',
      rate: 50,
      rateSource: 'bcv_auto',
      groups: [{ merchantId: 'sellerU', storeSlug: 'tienda-u', items: [{ productId: 'prodU1', quantity: 1 }] }],
    }),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(mock.getDocData('productos_alexpress/prodU1')?.stock, 9);

  // Reusing the same proof URL with a different reference must also fail with 409
  await assert.rejects(
    executeCreateOrderTransaction(mock.asFirestore(), {
      uid: 'buyerU2',
      idempotencyKey: 'idem_u2_unique_03',
      cleanAddress: 'Caracas Este',
      lat: 10.48,
      lng: -66.9,
      paymentMethod: 'pago_movil',
      paymentBankOrigin: 'Mercantil',
      cleanRef: '99110022',
      paymentDateTime: '2026-12-27T10:02',
      cleanProofUrl: sharedProof,
      rate: 50,
      rateSource: 'bcv_auto',
      groups: [{ merchantId: 'sellerU', storeSlug: 'tienda-u', items: [{ productId: 'prodU1', quantity: 1 }] }],
    }),
    /ya fue utilizado/i
  );

  // Already confirmed suborder cannot be cancelled/restored even by admin
  mock.seed('subpedidos_alexpress/sub_confirmed_u', {
    comprador_uid: 'buyerU1',
    vendedor_uid: 'sellerU',
    estado: 'Recepción confirmada',
    estado_pago: 'approved',
    stock_restaurado: false,
    productos: [{ producto_id: 'prodU1', cantidad: 1 }],
  });
  await assert.rejects(
    executeCancelSubOrderTransaction(mock.asFirestore(), {
      subOrderId: 'sub_confirmed_u',
      reason: 'Intento cancelar confirmado',
      actorUid: 'adminU',
      actorEmail: 'admin@alexpressve.com',
      isAdmin: true,
    }),
    /recepción ya confirmada/i
  );
  assert.equal(mock.getDocData('productos_alexpress/prodU1')?.stock, 9);
});


test('Scenario 15: revoking a family recipient erases profile details and invalidates unused delivery codes', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('compradores_alexpress/buyer_family_15', {
    family_recipients: [{
      id: 'family_member_15',
      nombre: 'Persona Familiar',
      parentesco: 'Hermana',
      telefono: '+584121234567',
      active: true,
      consentimiento_declarado: true,
      authorization_status: 'declared_unverified',
    }],
  });
  mock.seed('subpedidos_alexpress/sub_family_code_15', {
    comprador_uid: 'buyer_family_15',
    delivery_authorization: {
      code_hash: 'sensitive-hmac-hash',
      recipient_id: 'family_member_15',
      recipient_name: 'Persona Familiar',
      used: false,
      expires_at: Date.now() + 600000,
    },
  });
  mock.seed('subpedidos_alexpress/sub_other_family_code_15', {
    comprador_uid: 'buyer_family_15',
    delivery_authorization: {
      code_hash: 'other-recipient-hmac-hash',
      recipient_id: 'another_member',
      used: false,
    },
  });
  const db = mock.asFirestore();
  const refs = [
    db.collection('subpedidos_alexpress').doc('sub_family_code_15'),
  ] as unknown as import('firebase-admin/firestore').DocumentReference[];

  const result = await executeRevokeBuyerFamilyRecipientTransaction(db, {
    buyerUid: 'buyer_family_15',
    recipientId: 'family_member_15',
    pendingAuthorizationRefs: refs,
  });

  assert.equal(result.invalidatedAuthorizationCount, 1);
  const buyer = mock.getDocData('compradores_alexpress/buyer_family_15')!;
  const revoked = (buyer.family_recipients as Record<string, unknown>[])[0];
  assert.equal(revoked.active, false);
  assert.equal(revoked.nombre, '');
  assert.equal(revoked.parentesco, '');
  assert.equal(revoked.telefono, '');
  assert.equal(revoked.authorization_status, 'revoked');

  const invalidated = mock.getDocData('subpedidos_alexpress/sub_family_code_15')!;
  const auth = invalidated.delivery_authorization as Record<string, unknown>;
  assert.notEqual(auth.code_hash, 'sensitive-hmac-hash');
  assert.notEqual(auth.recipient_id, 'family_member_15');

  const untouched = mock.getDocData('subpedidos_alexpress/sub_other_family_code_15')!;
  assert.equal((untouched.delivery_authorization as Record<string, unknown>).code_hash, 'other-recipient-hmac-hash');
});
