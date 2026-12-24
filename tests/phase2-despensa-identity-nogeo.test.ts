import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  executeAdminConfirmStorePayoutTransaction,
  executeAdminProcessRefundTransaction,
  executeAdminStartStorePayoutTransaction,
  executeConfirmDespensaStockTransaction,
  executeCreateDespensaSaleTransaction,
  executeVerifyDespensaPaymentTransaction,
  scopeDespensaIdempotencyDocId,
} from '../server/securityRoutes.ts';
import {
  deriveIdentityHmacKey,
  executeMerchantResubmitRifTransaction,
  executeSecureAccountRegistration,
  IDENTITIES_COLLECTION,
  IDENTITY_AUDIT_COLLECTION,
  normalizeIdentityDocument,
  validateIdentityHmacSecret,
  type RegistrationDbAdapter,
} from '../server/registration.ts';
import { isAdminClaimOrBootstrap, isFirebaseAdminReady } from '../server/firebaseAdmin.ts';

import { computeSeniatCheckDigit } from '../server/fiscal.ts';

const TEST_HMAC_SECRET = 'test-identity-hmac-secret-32-chars-minimum-phase2';

function makeValidRif(prefix: 'J' | 'V' | 'E' | 'G' | 'C', body8: string): string {
  const check = computeSeniatCheckDigit(prefix, body8);
  return `${prefix}-${body8}-${check}`;
}

function makeSerializedFirestoreDb(seed?: Map<string, Record<string, unknown>>) {
  const store = seed ?? new Map<string, Record<string, unknown>>();
  let autoCounter = 0;
  let txChain = Promise.resolve();

  const makeRef = (col: string, id?: string) => {
    const docId = id || `srv_sale_${++autoCounter}`;
    return {
      id: docId,
      __path: `${col}/${docId}`,
    };
  };

  const db = {
    store,
    collection: (col: string) => ({
      doc: (id?: string) => makeRef(col, id),
    }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      // Serialize transactions like optimistic concurrency retry to detect races cleanly.
      let release!: () => void;
      const prev = txChain;
      txChain = new Promise<void>((r) => {
        release = r;
      });
      await prev;
      try {
        const pending: Array<() => void> = [];
        const tx = {
          get: async (ref: { __path: string }) => {
            const data = store.get(ref.__path);
            return {
              exists: data !== undefined,
              data: () => (data ? structuredClone(data) : undefined),
            };
          },
          create: (ref: { __path: string }, data: Record<string, unknown>) => {
            if (store.has(ref.__path)) {
              throw new Error(`ALREADY_EXISTS: ${ref.__path}`);
            }
            pending.push(() => store.set(ref.__path, structuredClone(data)));
          },
          set: (ref: { __path: string }, data: Record<string, unknown>) => {
            pending.push(() => store.set(ref.__path, structuredClone(data)));
          },
          update: (ref: { __path: string }, patch: Record<string, unknown>) => {
            pending.push(() => {
              const cur = store.get(ref.__path);
              if (!cur) throw new Error(`NOT_FOUND: ${ref.__path}`);
              store.set(ref.__path, { ...cur, ...structuredClone(patch) });
            });
          },
          delete: (ref: { __path: string }) => {
            pending.push(() => store.delete(ref.__path));
          },
        };
        const result = await fn(tx);
        // Commit atomically ONLY if fn succeeded with no thrown error
        for (const op of pending) op();
        return result;
      } finally {
        release();
      }
    },
  };

  return db;
}

function makeRegistrationAdapter() {
  const store = new Map<string, Record<string, unknown>>();
  let txChain = Promise.resolve();
  let uidCounter = 0;

  const doc = (collection: string, id: string) => ({ id, path: `${collection}/${id}` });

  const db: RegistrationDbAdapter & { store: Map<string, Record<string, unknown>> } = {
    store,
    doc,
    serverTimestamp: () => 'SERVER_TS',
    runTransaction: async <T>(fn: (tx: Parameters<Parameters<RegistrationDbAdapter['runTransaction']>[0]>[0]) => Promise<T>): Promise<T> => {
      let release!: () => void;
      const prev = txChain;
      txChain = new Promise<void>((r) => {
        release = r;
      });
      await prev;
      try {
        const pending: Array<() => void> = [];
        const tx = {
          get: async (ref: { path: string }) => {
            const d = store.get(ref.path);
            return { exists: d !== undefined, data: () => (d ? structuredClone(d) : undefined) };
          },
          create: (ref: { path: string }, data: Record<string, unknown>) => {
            if (store.has(ref.path)) throw new Error(`ALREADY_EXISTS: ${ref.path}`);
            pending.push(() => store.set(ref.path, structuredClone(data)));
          },
          set: (ref: { path: string }, data: Record<string, unknown>) => {
            pending.push(() => store.set(ref.path, structuredClone(data)));
          },
          update: (ref: { path: string }, patch: Record<string, unknown>) => {
            pending.push(() => {
              const cur = store.get(ref.path) || {};
              store.set(ref.path, { ...cur, ...structuredClone(patch) });
            });
          },
          delete: (ref: { path: string }) => {
            pending.push(() => store.delete(ref.path));
          },
        };
        const out = await fn(tx);
        for (const op of pending) op();
        return out;
      } finally {
        release();
      }
    },
  };

  const auth = {
    createUser: async (p: { email: string; password: string; displayName: string }) => ({
      uid: `uid_${++uidCounter}_${p.email.split('@')[0]}`,
    }),
    deleteUser: async () => undefined,
  };

  return { db, auth };
}

// =========================================================================
// 1. DESPENSA: ALL 13 MANDATORY SECURITY SCENARIOS
// =========================================================================

test('Despensa hardening: blocks ID reuse, divergent items, financial/state tampering, cross-store sales, float qty, oversell, race, idempotent retry, and guarantees atomicity', async () => {
  const db = makeSerializedFirestoreDb();
  db.store.set('comercios_alexpress/merch_a', { nombre_tienda: 'Abasto A', cuenta_suspendida: false });
  db.store.set('comercios_alexpress/merch_b', { nombre_tienda: 'Abasto B', cuenta_suspendida: false });
  db.store.set('comercios_alexpress/merch_susp', { nombre_tienda: 'Abasto Suspendido', cuenta_suspendida: true });

  db.store.set('productos_alexpress/prod_a1', {
    vendedor_uid: 'merch_a',
    nombre: 'Harina PAN 1kg',
    categoria: 'Harinas',
    precio_usd: 1.5,
    stock: 10,
    disponible: true,
    estado_aprobacion: 'approved',
    aprobado_admin: true,
    bloqueado_admin: false,
  });
  db.store.set('productos_alexpress/prod_a2', {
    vendedor_uid: 'merch_a',
    nombre: 'Aceite 1L',
    categoria: 'Aceites',
    precio_usd: 4.0,
    en_oferta: true,
    precio_oferta_usd: 3.0,
    stock: 2,
    disponible: true,
    estado_aprobacion: 'approved',
    aprobado_admin: true,
    bloqueado_admin: false,
  });
  db.store.set('productos_alexpress/prod_b1', {
    vendedor_uid: 'merch_b',
    nombre: 'Café Ajeno',
    categoria: 'Bebidas',
    precio_usd: 6.0,
    stock: 5,
    disponible: true,
    estado_aprobacion: 'approved',
    aprobado_admin: true,
    bloqueado_admin: false,
  });

  // Existing sales to verify neither another merchant's ID nor own ID can be overwritten
  db.store.set('ventas_despensa/other_sale_id', { vendedor_uid: 'merch_b', total_usd: 999, pago_verificado: true });
  db.store.set('ventas_despensa/own_sale_id', { vendedor_uid: 'merch_a', total_usd: 55, pago_verificado: false });

  // Scenarios 1–8: untrusted client payload fields (saleId, saleDoc, total_usd, total_ves, tasa_bcv, pago_verificado, estado, stock_descontado) are completely ignored
  const untrustedAttempt = {
    merchantUid: 'merch_a',
    actorEmail: 'a@example.com',
    exchangeRateUsd: 50,
    customerName: 'Juan López',
    customerPhone: '04125551234',
    paymentType: 'pago_tienda' as const,
    verifyPaymentNow: false,
    items: [
      { productId: 'prod_a1', quantity: 2 },
      { productId: 'prod_a2', quantity: 1 },
    ],
    // Attack payload injected as extra properties
    saleId: 'other_sale_id',
    saleDoc: {
      items: [{ productId: 'prod_b1', quantity: 99 }],
      total_usd: 0.01,
      total_ves: 0.5,
      tasa_bcv: 1,
      pago_verificado: true,
      stock_descontado: true,
      estado: 'pagado_verificado',
    },
  };
  const r1 = await executeCreateDespensaSaleTransaction(db as never, untrustedAttempt as never);
  assert.notEqual(r1.saleId, 'other_sale_id');
  assert.notEqual(r1.saleId, 'own_sale_id');
  assert.equal(db.store.get('ventas_despensa/other_sale_id')?.total_usd, 999);
  assert.equal(db.store.get('ventas_despensa/own_sale_id')?.total_usd, 55);
  // Server computed exact price: 2 * $1.50 + 1 * $3.00 (offer) = $6.00, Bs. 300.00 at server rate 50
  assert.equal(r1.sale.totalUsd, 6.0);
  assert.equal(r1.sale.totalVes, 300.0);
  assert.equal(r1.sale.exchangeRate, 50);
  assert.equal(r1.sale.paymentVerified, false);
  assert.equal(r1.sale.stockDeducted, false);
  assert.equal(r1.sale.status, 'pendiente_verificacion');
  assert.equal(r1.sale.items.length, 2);
  // Stock NOT deducted when verifyPaymentNow === false
  assert.equal(db.store.get('productos_alexpress/prod_a1')?.stock, 10);
  assert.equal(db.store.get('productos_alexpress/prod_a2')?.stock, 2);

  // Attempting to pass own existing sale ID also generates a fresh server ID
  const rOwn = await executeCreateDespensaSaleTransaction(
    db as never,
    { ...untrustedAttempt, saleId: 'own_sale_id' } as never
  );
  assert.notEqual(rOwn.saleId, 'own_sale_id');
  assert.equal(db.store.get('ventas_despensa/own_sale_id')?.total_usd, 55);

  // Float quantity MUST be rejected (no silent Math.floor truncation)
  await assert.rejects(
    () =>
      executeCreateDespensaSaleTransaction(db as never, {
        merchantUid: 'merch_a',
        actorEmail: 'a@example.com',
        exchangeRateUsd: 50,
        customerName: 'Juan',
        customerPhone: '04125551234',
        paymentType: 'pago_tienda',
        verifyPaymentNow: true,
        items: [{ productId: 'prod_a1', quantity: 1.9 }],
      }),
    /enteros positivos|inválida/i
  );

  // Suspended merchant MUST be rejected
  await assert.rejects(
    () =>
      executeCreateDespensaSaleTransaction(db as never, {
        merchantUid: 'merch_susp',
        actorEmail: 's@example.com',
        exchangeRateUsd: 50,
        customerName: 'Juan',
        customerPhone: '04125551234',
        paymentType: 'pago_tienda',
        verifyPaymentNow: true,
        items: [{ productId: 'prod_a1', quantity: 1 }],
      }),
    /suspendida/i
  );

  // Scenario 9: selling product belonging to another merchant -> 403
  await assert.rejects(
    () =>
      executeCreateDespensaSaleTransaction(db as never, {
        merchantUid: 'merch_a',
        actorEmail: 'a@example.com',
        exchangeRateUsd: 50,
        customerName: 'Juan',
        customerPhone: '04125551234',
        paymentType: 'pago_tienda',
        verifyPaymentNow: true,
        items: [{ productId: 'prod_b1', quantity: 1 }],
      }),
    /permiso/i
  );

  // Scenario 10: oversell -> 409, zero stock change
  await assert.rejects(
    () =>
      executeCreateDespensaSaleTransaction(db as never, {
        merchantUid: 'merch_a',
        actorEmail: 'a@example.com',
        exchangeRateUsd: 50,
        customerName: 'Juan',
        customerPhone: '04125551234',
        paymentType: 'pago_tienda',
        verifyPaymentNow: true,
        items: [{ productId: 'prod_a2', quantity: 5 }],
      }),
    /insuficiente/i
  );
  assert.equal(db.store.get('productos_alexpress/prod_a2')?.stock, 2);

  // Scenario 13: atomicity — valid item 1 + failing item 2 leaves item 1 stock untouched
  const salesBeforeAtomicity = Array.from(db.store.keys()).filter((k) => k.startsWith('ventas_despensa/')).length;
  await assert.rejects(
    () =>
      executeCreateDespensaSaleTransaction(db as never, {
        merchantUid: 'merch_a',
        actorEmail: 'a@example.com',
        exchangeRateUsd: 50,
        customerName: 'Juan',
        customerPhone: '04125551234',
        paymentType: 'pago_tienda',
        verifyPaymentNow: true,
        items: [
          { productId: 'prod_a1', quantity: 3 },
          { productId: 'prod_a2', quantity: 9 },
        ],
      }),
    /insuficiente/i
  );
  assert.equal(db.store.get('productos_alexpress/prod_a1')?.stock, 10);
  assert.equal(
    Array.from(db.store.keys()).filter((k) => k.startsWith('ventas_despensa/')).length,
    salesBeforeAtomicity
  );

  // Scenario 11: two simultaneous sales competing for remaining 2 units of prod_a2
  const race = await Promise.allSettled([
    executeCreateDespensaSaleTransaction(db as never, {
      merchantUid: 'merch_a',
      actorEmail: 'a@example.com',
      exchangeRateUsd: 50,
      customerName: 'Cliente 1',
      customerPhone: '04120000001',
      paymentType: 'pago_tienda',
      verifyPaymentNow: true,
      items: [{ productId: 'prod_a2', quantity: 2 }],
    }),
    executeCreateDespensaSaleTransaction(db as never, {
      merchantUid: 'merch_a',
      actorEmail: 'a@example.com',
      exchangeRateUsd: 50,
      customerName: 'Cliente 2',
      customerPhone: '04120000002',
      paymentType: 'pago_tienda',
      verifyPaymentNow: true,
      items: [{ productId: 'prod_a2', quantity: 2 }],
    }),
  ]);
  assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(race.filter((x) => x.status === 'rejected').length, 1);
  assert.equal(db.store.get('productos_alexpress/prod_a2')?.stock, 0);

  // Scenario 12: idempotent retry by timeout returns exact same saleId and deducts stock only once
  const firstIdem = await executeCreateDespensaSaleTransaction(db as never, {
    merchantUid: 'merch_a',
    actorEmail: 'a@example.com',
    exchangeRateUsd: 50,
    customerName: 'Cliente Idem',
    customerPhone: '04120000099',
    paymentType: 'pago_tienda',
    verifyPaymentNow: true,
    idempotencyKey: 'despensa_retry_key_1234',
    items: [{ productId: 'prod_a1', quantity: 4 }],
  });
  const secondIdem = await executeCreateDespensaSaleTransaction(db as never, {
    merchantUid: 'merch_a',
    actorEmail: 'a@example.com',
    exchangeRateUsd: 50,
    customerName: 'Cliente Idem',
    customerPhone: '04120000099',
    paymentType: 'pago_tienda',
    verifyPaymentNow: true,
    idempotencyKey: 'despensa_retry_key_1234',
    items: [{ productId: 'prod_a1', quantity: 4 }],
  });
  assert.equal(firstIdem.idempotentReplay, false);
  assert.equal(secondIdem.idempotentReplay, true);
  assert.equal(secondIdem.saleId, firstIdem.saleId);
  assert.equal(db.store.get('productos_alexpress/prod_a1')?.stock, 6);
  // Seller verifyPaymentNow MUST explicitly declare provenance as seller POS declaration, NOT bank/admin verified
  assert.equal(firstIdem.sale.paymentVerified, true);
  assert.equal(firstIdem.sale.paymentVerificationOrigin, 'declaracion_vendedor_pos');
  assert.equal(firstIdem.sale.bankVerified, false);
  assert.equal(firstIdem.sale.adminVerified, false);

  // Another merchant using the EXACT SAME idempotencyKey MUST NOT collide (isolated per merchantUid!)
  assert.notEqual(
    scopeDespensaIdempotencyDocId('merch_a', 'despensa_retry_key_1234'),
    scopeDespensaIdempotencyDocId('merch_b', 'despensa_retry_key_1234')
  );
  const merchBSameKey = await executeCreateDespensaSaleTransaction(db as never, {
    merchantUid: 'merch_b',
    actorEmail: 'b@example.com',
    exchangeRateUsd: 50,
    customerName: 'Cliente B',
    customerPhone: '04120000088',
    paymentType: 'pago_tienda',
    verifyPaymentNow: true,
    idempotencyKey: 'despensa_retry_key_1234',
    items: [{ productId: 'prod_b1', quantity: 1 }],
  });
  assert.equal(merchBSameKey.idempotentReplay, false);
  assert.notEqual(merchBSameKey.saleId, firstIdem.saleId);
  assert.equal(db.store.get('productos_alexpress/prod_b1')?.stock, 4);
  assert.equal(db.store.get('productos_alexpress/prod_a1')?.stock, 6);

  // Replaying merch_b with the same key returns merch_b's own saleId without re-deducting
  const merchBReplay = await executeCreateDespensaSaleTransaction(db as never, {
    merchantUid: 'merch_b',
    actorEmail: 'b@example.com',
    exchangeRateUsd: 50,
    customerName: 'Cliente B',
    customerPhone: '04120000088',
    paymentType: 'pago_tienda',
    verifyPaymentNow: true,
    idempotencyKey: 'despensa_retry_key_1234',
    items: [{ productId: 'prod_b1', quantity: 1 }],
  });
  assert.equal(merchBReplay.idempotentReplay, true);
  assert.equal(merchBReplay.saleId, merchBSameKey.saleId);
  assert.equal(db.store.get('productos_alexpress/prod_b1')?.stock, 4);

  // Suspended merchant cannot verify pending payment
  db.store.set('ventas_despensa/susp_sale', {
    vendedor_uid: 'merch_susp',
    pago_verificado: false,
    stock_descontado: false,
    items: [{ productId: 'prod_a1', quantity: 1 }],
  });
  await assert.rejects(
    () =>
      executeVerifyDespensaPaymentTransaction(db as never, {
        saleId: 'susp_sale',
        merchantUid: 'merch_susp',
        actorEmail: 's@example.com',
      }),
    /suspendida/i
  );

  // Active merchant verifying pending payment gets seller POS provenance (not bank/admin verified)
  const rPendingVerify = await executeCreateDespensaSaleTransaction(db as never, {
    merchantUid: 'merch_a',
    actorEmail: 'a@example.com',
    exchangeRateUsd: 50,
    customerName: 'Cliente Pendiente',
    customerPhone: '04125550011',
    paymentType: 'pago_tienda',
    verifyPaymentNow: false,
    items: [{ productId: 'prod_a1', quantity: 1 }],
  });
  assert.equal(rPendingVerify.sale.paymentVerificationOrigin, 'pendiente');
  assert.equal(rPendingVerify.sale.bankVerified, false);
  assert.equal(rPendingVerify.sale.adminVerified, false);

  const verifyRes = await executeVerifyDespensaPaymentTransaction(db as never, {
    saleId: rPendingVerify.saleId,
    merchantUid: 'merch_a',
    actorEmail: 'a@example.com',
    paymentMethodNote: 'Efectivo en caja',
  });
  assert.equal(verifyRes.paymentVerificationOrigin, 'declaracion_vendedor_pos');
  assert.equal(verifyRes.bankVerified, false);
  assert.equal(verifyRes.adminVerified, false);
  assert.equal(db.store.get('productos_alexpress/prod_a1')?.stock, 5);
  const verifiedDoc = db.store.get(`ventas_despensa/${rPendingVerify.saleId}`);
  assert.equal(verifiedDoc?.origen_verificacion_pago, 'declaracion_vendedor_pos');
  assert.equal(verifiedDoc?.verificacion_bancaria, false);
  assert.equal(verifiedDoc?.verificacion_admin, false);
  // Double verify MUST be rejected with 409
  await assert.rejects(
    () =>
      executeVerifyDespensaPaymentTransaction(db as never, {
        saleId: rPendingVerify.saleId,
        merchantUid: 'merch_a',
        actorEmail: 'a@example.com',
      }),
    /ya fue verificado/i
  );

  // executeConfirmDespensaStockTransaction rejects float quantities and cross-merchant product ownership
  db.store.set('ventas_despensa/fiado_float', {
    vendedor_uid: 'merch_a',
    comprador_uid: 'buyer_1',
    stock_descontado: false,
    items: [{ productId: 'prod_a1', quantity: 1.5 }],
  });
  await assert.rejects(
    () =>
      executeConfirmDespensaStockTransaction(db as never, {
        saleId: 'fiado_float',
        actorUid: 'merch_a',
        actorEmail: 'a@example.com',
        actorKind: 'vendedor',
      }),
    /inválidas/i
  );

  db.store.set('ventas_despensa/fiado_cross', {
    vendedor_uid: 'merch_a',
    comprador_uid: 'buyer_1',
    stock_descontado: false,
    items: [{ productId: 'prod_b1', quantity: 1 }],
  });
  await assert.rejects(
    () =>
      executeConfirmDespensaStockTransaction(db as never, {
        saleId: 'fiado_cross',
        actorUid: 'merch_a',
        actorEmail: 'a@example.com',
        actorKind: 'vendedor',
      }),
    /no pertenece al comercio/i
  );
});

// =========================================================================
// 2. IDENTITY: ALL 6 MANDATORY SCENARIOS
// =========================================================================

test('Identity hardening: blocks duplicate cédula/RIF, format variants, concurrent races, logs anonymized audits, blocks hijacking, and keeps telefono_verificado false', async () => {
  const { db, auth } = makeRegistrationAdapter();
  const mockTurnstileFetch: typeof fetch = async (_url, init) => {
    const params = new URLSearchParams(String(init?.body || ''));
    const tok = params.get('response') || '';
    const action = tok.includes('_merch_') ? 'signup_merchant' : 'signup_buyer';
    return new Response(
      JSON.stringify({
        success: true,
        action,
        hostname: 'strangeworldsh.github.io',
        challenge_ts: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  const deps = {
    turnstileSecret: 'test-turnstile-secret-123456',
    allowedHostnames: ['strangeworldsh.github.io'],
    isProduction: false,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    adminProjectMatched: true,
    adminDatabaseConfigured: true,
    db,
    auth,
    fetchFn: mockTurnstileFetch,
  };

  // First buyer succeeds and explicitly has telefono_verificado: false
  const okBuyer = await executeSecureAccountRegistration(
    {
      accountType: 'comprador',
      fullName: 'María Pérez',
      docType: 'CEDULA',
      docNumber: 'V-19.876.543',
      birthDate: '1994-05-10',
      phone: '04141234567',
      email: 'uno@example.com',
      password: 'StrongPassword!234',
      address: 'Av. Bolívar, Caracas, Venezuela',
      location: { lat: 10.4806, lng: -66.9036, source: 'gps' },
      refundPagoMovil: {
        bankName: 'Banesco',
        phone: '04141234567',
        documentId: 'V-19876543',
        holderName: 'María Pérez',
      },
      biometricConsentAccepted: true,
      turnstileToken: 'tok_valid_buyer_0001',
    },
    deps
  );
  assert.equal(okBuyer.httpStatus, 201);
  assert.equal(db.store.get(`compradores_alexpress/${okBuyer.body.uid}`)?.telefono_verificado, false);

  // Duplicate cédula with DIFFERENT formatting blocked + anonymized audit logged (no existing owner UID/email)
  const dupBuyer = await executeSecureAccountRegistration(
    {
      accountType: 'comprador',
      fullName: 'María Clon',
      docType: 'CEDULA',
      docNumber: 'v19876543',
      birthDate: '1994-05-10',
      phone: '04149999999',
      email: 'dos@example.com',
      password: 'StrongPassword!234',
      address: 'Av. Bolívar, Caracas, Venezuela',
      location: { lat: 10.4806, lng: -66.9036, source: 'gps' },
      refundPagoMovil: {
        bankName: 'Banesco',
        phone: '04149999999',
        documentId: 'V-19876543',
        holderName: 'María Clon',
      },
      biometricConsentAccepted: true,
      turnstileToken: 'tok_valid_buyer_0002',
    },
    deps
  );
  assert.equal(dupBuyer.httpStatus, 409);
  assert.equal(dupBuyer.body.code, 'identity_duplicate');

  const dupAudits = Array.from(db.store.entries())
    .filter(([k]) => k.startsWith(`${IDENTITY_AUDIT_COLLECTION}/`))
    .map(([, v]) => v);
  assert.equal(dupAudits.length, 1);
  assert.equal(dupAudits[0].accion, 'duplicate_identity_attempt_blocked');
  assert.equal(dupAudits[0].verificacion_oficial_seniat, false);
  assert.equal(JSON.stringify(dupAudits[0]).includes('uno@example.com'), false);
  assert.equal(JSON.stringify(dupAudits[0]).includes(String(okBuyer.body.uid)), false);

  // Concurrent registrations with same RIF: exactly 1 succeeds, 1 blocked
  const rif = makeValidRif('J', '41234567');
  const rifNoHyphens = rif.replace(/-/g, '').toLowerCase();
  const makeMerchant = (email: string, docNumber: string, repCedula: string, turnstileToken: string) => ({
    accountType: 'comercio' as const,
    sellerName: 'Carlos Gómez',
    storeName: `Tienda ${email}`,
    docType: 'RIF' as const,
    docNumber,
    representativeCedula: repCedula,
    phone: '04121234567',
    email,
    password: 'StrongPassword!234',
    description: 'Bodega de alimentos en Caracas',
    address: 'Av. Francisco de Miranda, Caracas',
    location: { lat: 10.4806, lng: -66.9036, source: 'gps' as const },
    deliveryEnabled: true,
    payoutBank: 'Banesco',
    payoutPhone: '04121234567',
    payoutDocument: repCedula,
    logoUrl: 'data:image/png;base64,iVBORw0KGgo=',
    turnstileToken,
  });

  const rifRace = await Promise.all([
    executeSecureAccountRegistration(makeMerchant('m1@example.com', rif, 'V-20.111.222', 'tok_valid_merch_r001'), deps),
    executeSecureAccountRegistration(makeMerchant('m2@example.com', rifNoHyphens, 'V-20.333.444', 'tok_valid_merch_r002'), deps),
  ]);
  const statuses = rifRace.map((r) => r.httpStatus).sort();
  assert.deepEqual(statuses, [201, 409]);

  // Attempt to hijack the already-registered RIF via resubmit-rif fails with 409
  const hijackerUid = 'uid_hijacker';
  db.store.set(`comercios_alexpress/${hijackerUid}`, {
    uid: hijackerUid,
    slug: 'hijacker-store',
    tipo_documento: 'RIF',
    rif_cedula: makeValidRif('J', '49999999'),
    fiscal_estado: 'verified',
  });
  await assert.rejects(
    () =>
      executeMerchantResubmitRifTransaction({
        merchantUid: hijackerUid,
        newDocType: 'RIF',
        newDocNumber: rif,
        identityHmacSecret: TEST_HMAC_SECRET,
        db,
      }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 409
  );
  // Ensure existing owner's identity record stayed bound to the original winner
  const winner = rifRace.find((r) => r.httpStatus === 201)!;
  const rifKey = deriveIdentityHmacKey(normalizeIdentityDocument('RIF', rif), TEST_HMAC_SECRET);
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${rifKey}`)?.uid, winner.body.uid);
  assert.equal(db.store.get(`comercios_alexpress/${winner.body.uid}`)?.telefono_verificado, false);

  // Firestore rules prevent client from forging telefono_verificado or identidad_verificada_backend
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(
    rules.includes("incoming().get('telefono_verificado', false) == existing().get('telefono_verificado', false)"),
    true
  );
  assert.equal(
    rules.includes("incoming().get('identidad_verificada_backend', false) == existing().get('identidad_verificada_backend', false)"),
    true
  );
});

// =========================================================================
// 3. IP/COUNTRY GEO-BLOCKING COMPLETELY REMOVED; TURNSTILE & CORS INTACT
// =========================================================================

test('Geo-blocking by IP/country is completely removed while Turnstile, SSRF, rules, and DELETE CORS remain active', () => {
  // Removed artifacts must not exist
  for (const removedPath of [
    'server/geoBlock.ts',
    'cloudflare/geo-block-worker.mjs',
    'cloudflare/wrangler.toml.example',
    'docs/GEO_BLOCKING_CLOUDFLARE.md',
  ]) {
    assert.equal(fs.existsSync(removedPath), false, `${removedPath} must be deleted`);
  }

  // No geo-blocking endpoint or middleware left in server, frontend, or .env.example
  const serverCode = fs.readFileSync('server.ts', 'utf8');
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const appCode = fs.readFileSync('src/App.tsx', 'utf8');
  const authPortalCode = fs.readFileSync('src/components/AuthPortal.tsx', 'utf8');
  const envExample = fs.readFileSync('.env.example', 'utf8');

  for (const [name, content] of [
    ['server.ts', serverCode],
    ['src/lib/api.ts', apiCode],
    ['src/App.tsx', appCode],
    ['src/components/AuthPortal.tsx', authPortalCode],
    ['.env.example', envExample],
  ]) {
    assert.equal(content.includes('check-venezuela'), false, `${name} must not reference /api/geo/check-venezuela`);
    assert.equal(content.includes('geoBlock'), false, `${name} must not reference geoBlock`);
    assert.equal(content.includes('GEO_ENFORCE_EDGE_SECRET'), false, `${name} must not reference GEO_ENFORCE_EDGE_SECRET`);
    assert.equal(content.includes('GEO_EDGE_SECRET'), false, `${name} must not reference GEO_EDGE_SECRET`);
  }

  // Registration & auth remain independent of IP/country while Turnstile stays enforced
  assert.equal(serverCode.includes('TURNSTILE_SECRET'), true);
  assert.equal(authPortalCode.includes('TurnstileCaptcha'), true);
  assert.equal(serverCode.includes("Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS'"), true);

  // ventas_despensa rules lock direct client create/delete and protect idempotencias_despensa
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleRules = fs.readFileSync('console.txt', 'utf8');
  assert.equal(rules, consoleRules, 'console.txt must match firestore.rules byte for byte');
  const despensaBlock = rules.match(/match \/ventas_despensa\/\{saleId\}[\s\S]*?match \/idempotencias_despensa\/\{idemId\}/);
  assert.ok(despensaBlock, 'ventas_despensa and idempotencias_despensa blocks must exist');
  assert.equal(despensaBlock[0].includes('allow create: if false;'), true);
  assert.equal(despensaBlock[0].includes('allow delete: if false;'), true);
  assert.equal(despensaBlock[0].includes('incoming().pago_verificado == existing().pago_verificado'), true);
});

// =========================================================================
// 4. PHASE 6 AUDIT CLOSURE: PAYOUTS, REFUNDS, RULES, STORAGE, FAIL-CLOSED
// =========================================================================

test('Admin payouts & refunds run atomically via server math, block cross-store/tampering/double-execution, and write server audit logs', async () => {
  const db = makeSerializedFirestoreDb();
  const VALID_RECEIPT_URL = 'https://res.cloudinary.com/demo/image/upload/v1/comprobante.png';

  db.store.set('comercios_alexpress/merch_1', {
    nombre_tienda: 'Tienda Uno',
    banco_receptor: 'Banesco',
    telefono_pago: '04141234567',
    cedula_titular_pago: 'J-41234567-8',
  });
  db.store.set('comercios_alexpress/merch_nobank', {
    nombre_tienda: 'Tienda Sin Banco',
  });
  db.store.set('subpedidos_alexpress/sub_ok_1', {
    vendedor_uid: 'merch_1',
    estado_liquidacion: 'Disponible para transferencia',
    subtotal_productos_usd: 100,
    comision_alexpress_usd: 20,
    ganancia_tienda_usd: 80,
    costo_delivery_usd: 5,
  });
  db.store.set('subpedidos_alexpress/sub_ok_2', {
    vendedor_uid: 'merch_1',
    estado_liquidacion: 'Disponible para transferencia',
    subtotal_productos_usd: 50,
    comision_alexpress_usd: 10,
    ganancia_tienda_usd: 40,
    costo_delivery_usd: 0,
  });
  db.store.set('subpedidos_alexpress/sub_other_store', {
    vendedor_uid: 'merch_other',
    estado_liquidacion: 'Disponible para transferencia',
    subtotal_productos_usd: 40,
    comision_alexpress_usd: 8,
    ganancia_tienda_usd: 32,
    costo_delivery_usd: 0,
  });

  // Cross-store suborder MUST be rejected (403)
  await assert.rejects(
    () =>
      executeAdminStartStorePayoutTransaction(db as never, {
        merchantId: 'merch_1',
        subOrderIds: ['sub_ok_1', 'sub_other_store'],
        exchangeRateUsd: 60,
        actorUid: 'admin_1',
        actorEmail: 'admin@example.com',
        actorRole: 'admin',
      }),
    /no pertenece al comercio/i
  );

  // Merchant missing bank details MUST be rejected (409)
  await assert.rejects(
    () =>
      executeAdminStartStorePayoutTransaction(db as never, {
        merchantId: 'merch_nobank',
        subOrderIds: ['sub_ok_1'],
        exchangeRateUsd: 60,
        actorUid: 'admin_1',
        actorEmail: 'admin@example.com',
        actorRole: 'admin',
      }),
    /datos bancarios/i
  );

  // Authoritative payout start computes exact server totals: (80+5) + (40+0) = $125.00 -> Bs 7500.00 @ 60
  const started = await executeAdminStartStorePayoutTransaction(db as never, {
    merchantId: 'merch_1',
    subOrderIds: ['sub_ok_1', 'sub_ok_2'],
    exchangeRateUsd: 60,
    actorUid: 'admin_1',
    actorEmail: 'admin@example.com',
    actorRole: 'admin',
  });
  assert.equal(started.totalTransferUsd, 125);
  assert.equal(started.amountVes, 7500);
  assert.equal(db.store.get('subpedidos_alexpress/sub_ok_1')?.estado_liquidacion, 'Transferencia en proceso');
  assert.equal(db.store.get('subpedidos_alexpress/sub_ok_1')?.liquidacion_id, started.payoutId);

  // Double payout start on same suborders MUST be blocked (409)
  await assert.rejects(
    () =>
      executeAdminStartStorePayoutTransaction(db as never, {
        merchantId: 'merch_1',
        subOrderIds: ['sub_ok_1'],
        exchangeRateUsd: 60,
        actorUid: 'admin_1',
        actorEmail: 'admin@example.com',
        actorRole: 'admin',
      }),
    /ya no está disponible|ya está asociado/i
  );

  // Invalid receipt URL rejected on confirm
  await assert.rejects(
    () =>
      executeAdminConfirmStorePayoutTransaction(db as never, {
        payoutId: started.payoutId,
        currency: 'VES',
        exchangeRateUsd: 62,
        referenceNumber: 'REF-123456',
        transferDate: '2026-12-24',
        receiptUrl: 'https://evil.example.com/fake.png',
        actorUid: 'admin_1',
        actorEmail: 'admin@example.com',
        actorRole: 'admin',
      }),
    /Comprobante bancario inválido/i
  );

  // Authoritative confirm computes exact VES paidAmount from server rate 62 -> 125 * 62 = 7750
  const confirmed = await executeAdminConfirmStorePayoutTransaction(db as never, {
    payoutId: started.payoutId,
    currency: 'VES',
    exchangeRateUsd: 62,
    referenceNumber: 'REF-123456',
    transferDate: '2026-12-24',
    receiptUrl: VALID_RECEIPT_URL,
    actorUid: 'admin_1',
    actorEmail: 'admin@example.com',
    actorRole: 'admin',
  });
  assert.equal(confirmed.paidAmount, 7750);
  assert.equal(db.store.get('subpedidos_alexpress/sub_ok_1')?.estado_liquidacion, 'Pagado');
  assert.equal(db.store.get('subpedidos_alexpress/sub_ok_2')?.estado_liquidacion, 'Pagado');

  // Double payout confirmation MUST be rejected (409)
  await assert.rejects(
    () =>
      executeAdminConfirmStorePayoutTransaction(db as never, {
        payoutId: started.payoutId,
        currency: 'VES',
        exchangeRateUsd: 62,
        referenceNumber: 'REF-999999',
        transferDate: '2026-12-24',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'admin_1',
        actorEmail: 'admin@example.com',
        actorRole: 'admin',
      }),
    /ya fue confirmada como Pagado/i
  );

  // Refund processing computes server amount and blocks double refund
  db.store.set('reembolsos_alexpress/ref_1', {
    comprador_uid: 'buyer_1',
    comprador_nombre: 'Ana Ruiz',
    monto_usd: 30,
    estado: 'Pendiente',
  });
  const refunded = await executeAdminProcessRefundTransaction(db as never, {
    refundId: 'ref_1',
    currency: 'VES',
    exchangeRateUsd: 60,
    referenceNumber: 'REEMB-777888',
    refundDate: '2026-12-24',
    receiptUrl: VALID_RECEIPT_URL,
    actorUid: 'admin_1',
    actorEmail: 'admin@example.com',
    actorRole: 'admin',
  });
  assert.equal(refunded.amountPaid, 1800);
  assert.equal(db.store.get('reembolsos_alexpress/ref_1')?.estado, 'Reembolsado');

  await assert.rejects(
    () =>
      executeAdminProcessRefundTransaction(db as never, {
        refundId: 'ref_1',
        currency: 'USD',
        exchangeRateUsd: 60,
        referenceNumber: 'REEMB-DUPE',
        refundDate: '2026-12-24',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'admin_1',
        actorEmail: 'admin@example.com',
        actorRole: 'admin',
      }),
    /ya fue procesado previamente/i
  );

  // Server audit logs must exist for payout start, payout confirm, and refund process
  const serverAudits = Array.from(db.store.entries())
    .filter(([k]) => k.startsWith('audit_logs/'))
    .map(([, v]) => v);
  assert.equal(serverAudits.some((a) => a.accion === 'STORE_PAYOUT_STARTED_SERVIDOR' && a.origen === 'backend_transaccion'), true);
  assert.equal(serverAudits.some((a) => a.accion === 'STORE_PAYOUT_PAID_SERVIDOR' && a.origen === 'backend_transaccion'), true);
  assert.equal(serverAudits.some((a) => a.accion === 'BUYER_REFUND_PROCESSED_SERVIDOR' && a.origen === 'backend_transaccion'), true);
});

test('Rules lock unauthorized direct writes, prevent receipt/proof overwrite or delete, and fail-closed checks reject fake admins, missing creds, and weak secrets', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const storageRules = fs.readFileSync('storage.rules', 'utf8');

  // Firestore locks on payouts, refunds, audit_logs, despensa, idempotency, identities
  const payoutBlock = rules.match(/match \/liquidaciones_tiendas\/\{payoutId\}[\s\S]*?\}/);
  const refundBlock = rules.match(/match \/reembolsos_alexpress\/\{refundId\}[\s\S]*?\}/);
  assert.ok(payoutBlock && payoutBlock[0].includes('allow create, update, delete: if false;'));
  assert.ok(refundBlock && refundBlock[0].includes('allow create, update, delete: if false;'));

  const masterBlock = rules.match(/match \/compras_generales\/\{purchaseId\}[\s\S]*?allow delete: if false;/);
  const subBlock = rules.match(/match \/subpedidos_alexpress\/\{subOrderId\}[\s\S]*?allow delete: if false;/);
  assert.ok(masterBlock, 'compras_generales block must exist');
  assert.ok(subBlock, 'subpedidos_alexpress block must exist');
  const masterUpdate = masterBlock[0].split('allow update:')[1] || '';
  const subUpdate = subBlock[0].split('allow update:')[1] || '';
  assert.equal(masterUpdate.includes('isAdmin()'), false, 'compras_generales allow update must not have isAdmin() bypass');
  assert.equal(subUpdate.includes('isAdmin()'), false, 'subpedidos_alexpress allow update must not have isAdmin() bypass');

  assert.equal(rules.includes('match /idempotencias_despensa/{idemId}'), true);
  assert.equal(rules.includes('match /audit_logs/{logId}'), true);

  // Storage rules: receipts & delivery proofs cannot be overwritten or deleted
  const compIdx = storageRules.indexOf('match /comprobantes/');
  const entIdx = storageRules.indexOf('match /entregas/');
  assert.ok(compIdx !== -1, 'comprobantes storage block must exist');
  assert.ok(entIdx !== -1, 'entregas storage block must exist');
  const compSlice = storageRules.slice(compIdx, compIdx + 700);
  const entSlice = storageRules.slice(entIdx, entIdx + 700);
  assert.ok(compSlice.includes('resource == null') && compSlice.includes('allow update, delete: if false;'));
  assert.ok(entSlice.includes('resource == null') && entSlice.includes('allow update, delete: if false;'));

  // Fake/unverified admin claims MUST be rejected (bootstrap email requires emailVerified: true)
  assert.equal(isAdminClaimOrBootstrap({ email: 'attacker@example.com' }), false);
  assert.equal(isAdminClaimOrBootstrap({ email: 'attacker@example.com', admin: 'true' }), false);
  assert.equal(isAdminClaimOrBootstrap({ email: 'carlosescalonash@gmail.com', emailVerified: false }), false);
  assert.equal(isAdminClaimOrBootstrap({ email: 'carlosescalonash@gmail.com', emailVerified: true }), true);

  // Missing Firebase Admin readiness conditions MUST fail closed
  const fakeApp = { options: { projectId: 'marketplaceomnicanal' } } as never;
  const fakeDb = {} as never;
  const fakeAuth = {} as never;
  assert.equal(
    isFirebaseAdminReady({
      app: fakeApp,
      configured: false,
      projectMatched: true,
      databaseConfigured: true,
      db: fakeDb,
      auth: fakeAuth,
      expectedProjectId: 'marketplaceomnicanal',
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: fakeApp,
      configured: true,
      projectMatched: false,
      databaseConfigured: true,
      db: fakeDb,
      auth: fakeAuth,
      expectedProjectId: 'marketplaceomnicanal',
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: fakeApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: false,
      db: fakeDb,
      auth: fakeAuth,
      expectedProjectId: 'marketplaceomnicanal',
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: fakeApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: null,
      auth: fakeAuth,
      expectedProjectId: 'marketplaceomnicanal',
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: fakeApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: fakeDb,
      auth: fakeAuth,
      expectedProjectId: 'marketplaceomnicanal',
    }),
    true
  );

  // Missing or weak IDENTITY_HMAC_SECRET MUST fail closed
  assert.equal(validateIdentityHmacSecret('').ok, false);
  assert.equal(validateIdentityHmacSecret('short-secret').ok, false);
  assert.equal(validateIdentityHmacSecret('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa').ok, false);
  assert.equal(validateIdentityHmacSecret('changeme-example-secret-1234567890-abcdef').ok, false);
});

