import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import {
  executeAdminReviewPaymentTransaction,
  executeApproveDeliveryProofTransaction,
  executeCancelSubOrderTransaction,
  executeCreateFiadoTransaction,
  executeCreateOrderTransaction,
  executeRaffleCommitTransaction,
  executeRaffleDrawTransaction,
  executeResolveCancellationTransaction,
  resolveRaffleEntryStatus,
  selectUnbiasedWinnerIndex,
} from '../server/securityRoutes.ts';
import { validateServiceAccountJson } from '../server/firebaseAdmin.ts';
import {
  BOOTSTRAP_SUPER_ADMIN_EMAIL,
  planAdminClaimReconciliation,
} from '../scripts/admin-claims-planner.mjs';
import { buildStorePublicUrl, extractStoreSlugFromQr } from '../src/lib/storePoster.ts';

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
      const stagedWrites: Array<{ path: string; type: 'set' | 'update'; data: DocData }> = [];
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
  mock.seed('subpedidos_alexpress/sub1', { compra_general_id: 'mp1', estado_pago: 'submitted', estado: 'Comprobante enviado' });
  mock.seed('subpedidos_alexpress/sub2', { compra_general_id: 'mp1', estado_pago: 'submitted', estado: 'Comprobante enviado' });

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

test('Scenario 4: Two concurrent raffle draw requests produce EXACTLY ONE winner', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('rifas_alexpress/r1', {
    vendedor_uid: 'sellerA',
    estado: 'activa',
    total_numeros: 50,
  });
  for (const num of [5, 12, 33]) {
    mock.seed(`rifas_alexpress/r1/participaciones/num_${num}`, {
      numero: num,
      comprador_uid: `buyer_${num}`,
      comprador_alias: `Alias ${num}`,
      estado: 'confirmado',
      pago_verificado_admin: true,
    });
    mock.seed(`rifas_alexpress/r1/pagos_privados/num_${num}`, {
      comprador_uid: `buyer_${num}`,
      referencia_pago: `REF-00${num}`,
      verificado_admin: true,
    });
  }

  // Optional commit before draw
  const commit = await executeRaffleCommitTransaction(mock.asFirestore(), {
    raffleId: 'r1',
    actorUid: 'sellerA',
    actorEmail: 'seller@alfa.ve',
    isAdmin: false,
  });
  assert.match(commit.commitHash, /^[0-9a-f]{64}$/);

  const settled = await Promise.allSettled([
    executeRaffleDrawTransaction(mock.asFirestore(), {
      raffleId: 'r1',
      actorUid: 'sellerA',
      actorEmail: 'seller@alfa.ve',
      isAdmin: false,
    }),
    executeRaffleDrawTransaction(mock.asFirestore(), {
      raffleId: 'r1',
      actorUid: 'admin1',
      actorEmail: 'admin@ve.app',
      isAdmin: true,
    }),
  ]);

  const fulfilled = settled.filter((s) => s.status === 'fulfilled');
  const rejected = settled.filter((s) => s.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);

  const outcome = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof executeRaffleDrawTransaction>>>).value;
  assert.equal(outcome.method, 'commit_reveal_previo');
  assert.ok([5, 12, 33].includes(outcome.winnerNumber));
  assert.equal(crypto.createHash('sha256').update(outcome.revealedSeed).digest('hex'), commit.commitHash);
  assert.equal(mock.getDocData('rifas_alexpress/r1')?.estado, 'finalizada');
});

test('Scenario 5: Raffle draw with only pending/legacy unverified tickets is rejected and never promotes legacy tickets', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('rifas_alexpress/rLegacy', {
    vendedor_uid: 'sellerA',
    estado: 'activa',
    total_numeros: 50,
  });
  mock.seed('rifas_alexpress/rLegacy/participaciones/num_1', {
    numero: 1,
    comprador_uid: 'buyer1',
    comprador_alias: 'Legacy sin estado',
  });
  mock.seed('rifas_alexpress/rLegacy/participaciones/num_2', {
    numero: 2,
    comprador_uid: 'buyer2',
    comprador_alias: 'Pendiente',
    estado: 'pendiente_verificacion',
    pago_verificado_admin: false,
  });

  assert.equal(resolveRaffleEntryStatus({ numero: 1 }), 'pendiente_conciliacion');

  await assert.rejects(
    () =>
      executeRaffleDrawTransaction(mock.asFirestore(), {
        raffleId: 'rLegacy',
        actorUid: 'sellerA',
        actorEmail: 'seller@alfa.ve',
        isAdmin: false,
      }),
    /No existen boletos confirmados/i
  );

  // Without prior commit, selectUnbiasedWinnerIndex remains bounded and unbiased
  const idx = selectUnbiasedWinnerIndex(crypto.randomBytes(32).toString('hex'), 10);
  assert.ok(idx >= 0 && idx < 10);
});

test('Scenario 6: Raffle draw rejects client-supplied winnerNumber (400)', async () => {
  const mock = new StrictMockFirestore();
  mock.seed('rifas_alexpress/rCheat', {
    vendedor_uid: 'sellerA',
    estado: 'activa',
    total_numeros: 50,
  });

  await assert.rejects(
    () =>
      executeRaffleDrawTransaction(mock.asFirestore(), {
        raffleId: 'rCheat',
        actorUid: 'sellerA',
        actorEmail: 'seller@alfa.ve',
        isAdmin: false,
        clientSuppliedWinnerNumber: 7,
      }),
    (err: Error & { status?: number }) => err.status === 400
  );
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

test('Scenario 10: Admin claims planner detects stale/orphaned claims and preserves verified bootstrap', () => {
  const result = planAdminClaimReconciliation({
    adminDocs: [
      { uid: 'uActive', activo: true, rol: 'admin' },
      { uid: 'uInactive', activo: false, rol: 'admin' },
      { uid: 'uMissingAuth', activo: true, rol: 'admin' },
    ],
    authUsers: [
      { uid: 'uActive', email: 'active@ve.app', emailVerified: true, customClaims: {} },
      { uid: 'uInactive', email: 'old@ve.app', emailVerified: true, customClaims: { admin: true, role: 'admin' } },
      { uid: 'uStale', email: 'orphan@ve.app', emailVerified: true, customClaims: { admin: true, role: 'super_admin' } },
      { uid: 'uBoot', email: BOOTSTRAP_SUPER_ADMIN_EMAIL, emailVerified: true, customClaims: {} },
      { uid: 'uBuyer', email: 'buyer@ve.app', emailVerified: true, customClaims: {} },
    ],
  });

  assert.equal(result.summary.grants, 2); // uActive + uBoot
  assert.equal(result.summary.inactiveRevocations, 1); // uInactive
  assert.equal(result.summary.staleDetected, 1); // uStale
  assert.deepEqual(result.missingAuthUids, ['uMissingAuth']);

  const staleAction = result.actions.find((a) => a.uid === 'uStale');
  assert.equal(staleAction?.kind, 'revoke_stale');
  assert.equal(staleAction?.shouldBeAdmin, false);

  const bootAction = result.actions.find((a) => a.uid === 'uBoot');
  assert.equal(bootAction?.nextRole, 'super_admin');
  assert.equal(bootAction?.shouldBeAdmin, true);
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
