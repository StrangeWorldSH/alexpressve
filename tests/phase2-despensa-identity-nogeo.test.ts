import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  executeAdminAddMerchantStrikeTransaction,
  executeAdminCleanupMerchantStrikesTransaction,
  executeAdminConfirmStorePayoutTransaction,
  executeAdminProcessRefundTransaction,
  executeAdminResetMerchantStrikesTransaction,
  executeAdminReviewAccountRequestTransaction,
  executeAdminReviewBuyerKycTransaction,
  executeAdminReviewMerchantVerificationTransaction,
  executeAdminSaveExchangeRateConfigTransaction,
  executeAdminSetMerchantVerificationTransaction,
  executeAdminStartStorePayoutTransaction,
  executeAdminSuspendBuyerTransaction,
  executeAdminSuspendMerchantTransaction,
  executeAdminUnsuspendBuyerTransaction,
  executeAdminUnsuspendMerchantTransaction,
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

import { computeSeniatCheckDigit, resolveVerifiedAdminFromClaims } from '../server/fiscal.ts';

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
  db.store.set('compras_generales/master_ref_1', {
    comprador_uid: 'buyer_1',
    estado_pago: 'approved',
  });
  db.store.set('subpedidos_alexpress/sub_ref_1', {
    compra_general_id: 'master_ref_1',
    comprador_uid: 'buyer_1',
    vendedor_uid: 'merch_1',
    estado_pago: 'approved',
    estado: 'Cancelado',
    subtotal_productos_usd: 25,
    costo_delivery_usd: 5,
    total_cobro_usd: 30,
  });
  db.store.set('reembolsos_alexpress/ref_1', {
    compra_general_id: 'master_ref_1',
    subpedido_id: 'sub_ref_1',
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

  // Fake/unverified/email-only admin claims MUST be rejected; official super-admin requires matching permanent UID (no emailVerified needed)
  const testSuperEnv = { SUPER_ADMIN_UID_CARLOS: 'uid_carlos_phase2' };
  assert.equal(isAdminClaimOrBootstrap({ email: 'attacker@example.com' }, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ email: 'attacker@example.com', admin: 'true' }, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ email: 'carlosescalonash@gmail.com', emailVerified: true }, {}), false);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'wrong_uid', email: 'carlosescalonash@gmail.com', emailVerified: true }, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'uid_carlos_phase2', email: 'carlosescalonash@gmail.com', emailVerified: false }, testSuperEnv), true);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'uid_carlos_phase2', email: 'carlosescalonash@gmail.com', emailVerified: true }, testSuperEnv), true);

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

test('Final phase: emailVerified admin enforcement, strict Firestore rules locks, strict currency/date/linkage financial checks, concurrent refunds, and atomic merchant admin endpoints', async () => {
  const VALID_RECEIPT_URL = 'https://firebasestorage.googleapis.com/v0/b/marketplaceomnicanal.appspot.com/o/comprobantes%2Freceipt.png?alt=media';

  // 1) Regular admin claim verification still requires emailVerified === true; official super admins require permanent UID (no emailVerified needed)
  const testSuperEnv = { SUPER_ADMIN_UID_CARLOS: 'admin_u5' };
  const testUidMap = { 'carlosescalonash@gmail.com': 'admin_u5' };
  assert.equal(isAdminClaimOrBootstrap({ admin: true }, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ admin: true, emailVerified: false }, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ admin: true, emailVerified: true }, testSuperEnv), true);
  assert.equal(isAdminClaimOrBootstrap({ admin: 'true', emailVerified: true }, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ role: 'admin', emailVerified: true } as never, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'wrong_uid', email: 'carlosescalonash@gmail.com', emailVerified: true }, testSuperEnv), false);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'admin_u5', email: 'carlosescalonash@gmail.com', emailVerified: false }, testSuperEnv), true);
  assert.equal(isAdminClaimOrBootstrap({ uid: 'admin_u5', email: 'carlosescalonash@gmail.com', emailVerified: true }, testSuperEnv), true);

  const rUnverifiedAdmin = resolveVerifiedAdminFromClaims({
    claims: { uid: 'admin_u1', email: 'admin@test.com', emailVerified: false, admin: true },
    bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
    authorizedSuperAdminUids: testUidMap,
  });
  assert.equal(rUnverifiedAdmin.ok, false);
  if (!rUnverifiedAdmin.ok) assert.equal(rUnverifiedAdmin.httpStatus, 403);

  assert.equal(
    resolveVerifiedAdminFromClaims({
      claims: { uid: 'admin_u2', email: 'admin@test.com', emailVerified: true, admin: true },
      bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
      authorizedSuperAdminUids: testUidMap,
    }).ok,
    true
  );

  const rStringAdmin = resolveVerifiedAdminFromClaims({
    claims: { uid: 'admin_u3', email: 'admin@test.com', emailVerified: true, admin: 'true' },
    bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
    authorizedSuperAdminUids: testUidMap,
  });
  assert.equal(rStringAdmin.ok, false);
  if (!rStringAdmin.ok) assert.equal(rStringAdmin.httpStatus, 403);

  const rMismatchedOfficialUid = resolveVerifiedAdminFromClaims({
    claims: { uid: 'admin_u4', email: 'carlosescalonash@gmail.com', emailVerified: true },
    bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
    authorizedSuperAdminUids: testUidMap,
  });
  assert.equal(rMismatchedOfficialUid.ok, false);
  if (!rMismatchedOfficialUid.ok) assert.equal(rMismatchedOfficialUid.httpStatus, 403);

  assert.equal(
    resolveVerifiedAdminFromClaims({
      claims: { uid: 'admin_u5', email: 'carlosescalonash@gmail.com', emailVerified: false },
      bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
      authorizedSuperAdminUids: testUidMap,
    }).ok,
    true
  );

  // 2) Rules contract: signed official_super_admin claim (no email_verified required), email_verified required for regular admins, NO email-only bypass, console.txt synced
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  const storageRules = fs.readFileSync('storage.rules', 'utf8');
  assert.equal(rules, consoleTxt, 'firestore.rules and console.txt must match byte-for-byte');
  const officialAdminRule = rules.match(/function isOfficialSuperAdmin\(\)\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(officialAdminRule, 'firestore.rules must define isOfficialSuperAdmin()');
  assert.ok(
    officialAdminRule[1].includes("request.auth.token.get('admin', false) == true") &&
      officialAdminRule[1].includes("request.auth.token.get('role', '') == 'super_admin'") &&
      officialAdminRule[1].includes("request.auth.token.get('official_super_admin', false) == true"),
    'Firestore official super-admin must require signed admin + super_admin + official_super_admin claims'
  );

  const adminRule = rules.match(/function isAdmin\(\)\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(adminRule, 'firestore.rules must define isAdmin()');
  assert.ok(
    adminRule[1].includes('isOfficialSuperAdmin()') &&
      adminRule[1].includes("request.auth.token.get('admin', false) == true") &&
      adminRule[1].includes("request.auth.token.get('email_verified', false) == true"),
    'Firestore admin access must require either signed official super-admin claim or a true admin claim with verified email'
  );
  assert.equal(
    rules.includes('request.auth.token.email '),
    false,
    'firestore.rules must not access request.auth.token.email directly in rules'
  );
  assert.ok(
    storageRules.includes("request.auth.token.get('email_verified', false) == true"),
    'storage.rules must safely read email_verified via get()'
  );
  assert.ok(
    storageRules.includes("request.auth.token.get('email', '') in ['carlosescalonash@gmail.com', 'strangeworldsh@gmail.com']"),
    'storage.rules must safely read default admin emails via get()'
  );
  assert.equal(
    storageRules.includes('request.auth.token.email '),
    false,
    'storage.rules must not access request.auth.token.email directly in rules'
  );

  // Verify buyer, biometric KYC, and exchange rate config collections are locked from direct admin client writes
  const buyerBlock = rules.match(/match \/compradores_alexpress\/\{buyerId\}[\s\S]*?allow delete: if false;/);
  assert.ok(buyerBlock, 'compradores_alexpress block must exist');
  const buyerUpdate = buyerBlock[0].split('allow update:')[1]?.split('allow delete:')[0] || '';
  assert.equal(buyerUpdate.includes('isAdmin()'), false, 'compradores_alexpress allow update must not have isAdmin() branch');
  assert.equal(
    buyerUpdate.includes("incoming().get('cuenta_suspendida', false) == existing().get('cuenta_suspendida', false)"),
    true,
    'buyer owner update must preserve cuenta_suspendida'
  );
  assert.equal(
    buyerUpdate.includes("incoming().get('suspension_motivo', '') == existing().get('suspension_motivo', '')"),
    true,
    'buyer owner update must preserve suspension_motivo'
  );

  const bioBlock = rules.match(/match \/biometria_verificaciones\/\{sessionId\}[\s\S]*?allow delete: if false;/);
  assert.ok(bioBlock && bioBlock[0].includes('allow update: if false;'), 'biometria_verificaciones updates must be backend-only');

  const cfgBlock = rules.match(/match \/configuracion_alexpress\/\{configId\}[\s\S]*?allow delete: if false;/);
  assert.ok(cfgBlock, 'configuracion_alexpress block must exist');
  const cfgWrite = cfgBlock[0].split('allow create, update:')[1]?.split('allow delete:')[0] || '';
  assert.equal(cfgWrite.includes("'tasa_cambio'"), false, 'tasa_cambio must not be client-writable');

  const merchantBlock = rules.match(/match \/comercios_alexpress\/\{merchantId\}[\s\S]*?match \/seguridad/);
  assert.ok(merchantBlock, 'comercios_alexpress block must exist');
  const merchantUpdate = merchantBlock[0].split('allow update:')[1]?.split('allow delete:')[0] || '';
  assert.equal(merchantUpdate.includes('isAdmin()'), false, 'comercios_alexpress allow update must not have isAdmin() branch');
  const merchantHasOnly = merchantUpdate.split('hasOnly([')[1]?.split('])')[0] || '';
  assert.ok(merchantHasOnly.length > 0, 'comercios_alexpress hasOnly allowlist must exist');
  assert.equal(merchantHasOnly.includes("'cuenta_suspendida'"), false, 'owner must not be able to mutate cuenta_suspendida');
  assert.equal(merchantHasOnly.includes("'estado_cuenta'"), false, 'owner must not be able to mutate estado_cuenta');
  assert.equal(merchantHasOnly.includes("'strikes'"), false, 'owner must not be able to mutate strikes');
  assert.equal(merchantHasOnly.includes("'verificado'"), false, 'owner must not be able to mutate verificado');
  assert.equal(merchantHasOnly.includes("'fecha_verificacion'"), false, 'owner must not be able to mutate fecha_verificacion');
  assert.equal(merchantUpdate.includes("incoming().get('strikes', 0) == existing().get('strikes', 0)"), true);
  assert.equal(merchantUpdate.includes("incoming().get('verificado', false) == existing().get('verificado', false)"), true);
  assert.equal(merchantUpdate.includes("incoming().get('cuenta_suspendida', false) == existing().get('cuenta_suspendida', false)"), true);
  // Legitimate owner profile update fields preserved
  assert.equal(merchantHasOnly.includes("'telefono', 'descripcion', 'pagina_web', 'direccion'"), true);

  const pubStoreBlock = rules.match(/match \/tiendas_publicas\/\{slug\}[\s\S]*?allow delete: if false;/);
  assert.ok(pubStoreBlock, 'tiendas_publicas block must exist');
  const pubUpdate = pubStoreBlock[0].split('allow update:')[1] || '';
  const pubHasOnly = pubUpdate.split('hasOnly([')[1]?.split('])')[0] || '';
  assert.equal(pubUpdate.includes('isAdmin()'), false, 'tiendas_publicas allow update must not have isAdmin() branch');
  assert.equal(pubHasOnly.includes("'cuenta_suspendida'"), false, 'public store owner must not mutate cuenta_suspendida');
  assert.equal(pubHasOnly.includes("'strikes'"), false, 'public store owner must not mutate strikes');
  assert.equal(pubHasOnly.includes("'verificado'"), false, 'public store owner must not mutate verificado');
  assert.equal(pubUpdate.includes("incoming().get('strikes', 0) == existing().get('strikes', 0)"), true);

  const reqBlock = rules.match(/match \/solicitudes_cuentas\/\{requestId\}[\s\S]*?allow delete: if false;/);
  assert.ok(reqBlock && reqBlock[0].includes('allow update: if false;'), 'solicitudes_cuentas updates must be backend-only');
  const verifBlock = rules.match(/match \/verificaciones_rif_comercios\/\{verificationId\}[\s\S]*?allow delete: if false;/);
  assert.ok(verifBlock && verifBlock[0].includes('allow update: if false;'), 'verificaciones_rif_comercios updates must be backend-only');

  // 3) Strict currency, date, and suborder integrity validations on payout confirm
  const db = makeSerializedFirestoreDb();
  db.store.set('liquidaciones_tiendas/pay_missing', {
    vendedor_uid: 'merch_1',
    nombre_tienda: 'Tienda 1',
    subpedidos_ids: ['sub_exists', 'sub_missing'],
    total_transferencia_usd: 100,
    estado: 'Transferencia en proceso',
    tasa_bcv: 60,
  });
  db.store.set('subpedidos_alexpress/sub_exists', {
    vendedor_uid: 'merch_1',
    liquidacion_id: 'pay_missing',
    estado_liquidacion: 'Transferencia en proceso',
    subtotal_productos_usd: 100,
    comision_alexpress_usd: 0,
    ganancia_tienda_usd: 100,
    costo_delivery_usd: 0,
  });

  // Invalid currencies rejected
  for (const badCurrency of ['EUR', '', null, 123, 'VES ']) {
    await assert.rejects(
      () =>
        executeAdminConfirmStorePayoutTransaction(db as never, {
          payoutId: 'pay_missing',
          currency: badCurrency,
          exchangeRateUsd: 60,
          referenceNumber: 'REF-1000',
          transferDate: '2026-12-24',
          receiptUrl: VALID_RECEIPT_URL,
          actorUid: 'adm_1',
          actorEmail: 'admin@test.com',
          actorRole: 'admin',
        }),
      /Moneda de pago inválida/i
    );
  }
  // Invalid calendar date rejected
  await assert.rejects(
    () =>
      executeAdminConfirmStorePayoutTransaction(db as never, {
        payoutId: 'pay_missing',
        currency: 'VES',
        exchangeRateUsd: 60,
        referenceNumber: 'REF-1000',
        transferDate: '2026-02-30',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /Fecha de transferencia inválida/i
  );
  // Missing suborder aborts entire payout confirmation (status remains 'Transferencia en proceso')
  await assert.rejects(
    () =>
      executeAdminConfirmStorePayoutTransaction(db as never, {
        payoutId: 'pay_missing',
        currency: 'VES',
        exchangeRateUsd: 60,
        referenceNumber: 'REF-1000',
        transferDate: '2026-12-24',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /no existe/i
  );
  assert.equal(db.store.get('liquidaciones_tiendas/pay_missing')?.estado, 'Transferencia en proceso');
  assert.equal(db.store.get('subpedidos_alexpress/sub_exists')?.estado_liquidacion, 'Transferencia en proceso');

  // Cross-store suborder rejected
  db.store.set('liquidaciones_tiendas/pay_cross', {
    vendedor_uid: 'merch_1',
    nombre_tienda: 'Tienda 1',
    subpedidos_ids: ['sub_other_store'],
    total_transferencia_usd: 50,
    estado: 'Transferencia en proceso',
    tasa_bcv: 60,
  });
  db.store.set('subpedidos_alexpress/sub_other_store', {
    vendedor_uid: 'merch_2',
    liquidacion_id: 'pay_cross',
    estado_liquidacion: 'Transferencia en proceso',
    subtotal_productos_usd: 50,
    comision_alexpress_usd: 0,
    ganancia_tienda_usd: 50,
    costo_delivery_usd: 0,
  });
  await assert.rejects(
    () =>
      executeAdminConfirmStorePayoutTransaction(db as never, {
        payoutId: 'pay_cross',
        currency: 'USD',
        exchangeRateUsd: 60,
        referenceNumber: 'REF-CROSS',
        transferDate: '2026-12-24',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /no pertenece al vendedor/i
  );

  // Wrong liquidacion_id rejected
  db.store.set('liquidaciones_tiendas/pay_wrong_id', {
    vendedor_uid: 'merch_1',
    nombre_tienda: 'Tienda 1',
    subpedidos_ids: ['sub_wrong_liq'],
    total_transferencia_usd: 50,
    estado: 'Transferencia en proceso',
    tasa_bcv: 60,
  });
  db.store.set('subpedidos_alexpress/sub_wrong_liq', {
    vendedor_uid: 'merch_1',
    liquidacion_id: 'pay_other',
    estado_liquidacion: 'Transferencia en proceso',
    subtotal_productos_usd: 50,
    comision_alexpress_usd: 0,
    ganancia_tienda_usd: 50,
    costo_delivery_usd: 0,
  });
  await assert.rejects(
    () =>
      executeAdminConfirmStorePayoutTransaction(db as never, {
        payoutId: 'pay_wrong_id',
        currency: 'USD',
        exchangeRateUsd: 60,
        referenceNumber: 'REF-WRNG',
        transferDate: '2026-12-24',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /liquidacion_id distinto/i
  );

  // Sum mismatch rejected
  db.store.set('liquidaciones_tiendas/pay_mismatch', {
    vendedor_uid: 'merch_1',
    nombre_tienda: 'Tienda 1',
    subpedidos_ids: ['sub_mismatch'],
    total_transferencia_usd: 150,
    estado: 'Transferencia en proceso',
    tasa_bcv: 60,
  });
  db.store.set('subpedidos_alexpress/sub_mismatch', {
    vendedor_uid: 'merch_1',
    liquidacion_id: 'pay_mismatch',
    estado_liquidacion: 'Transferencia en proceso',
    subtotal_productos_usd: 50,
    comision_alexpress_usd: 0,
    ganancia_tienda_usd: 50,
    costo_delivery_usd: 0,
  });
  await assert.rejects(
    () =>
      executeAdminConfirmStorePayoutTransaction(db as never, {
        payoutId: 'pay_mismatch',
        currency: 'USD',
        exchangeRateUsd: 60,
        referenceNumber: 'REF-MISM',
        transferDate: '2026-12-24',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /Inconsistencia financiera/i
  );

  // 4) Strict refund validations + concurrent dual refund prevention
  db.store.set('subpedidos_alexpress/sub_r_race', {
    comprador_uid: 'b_race',
    vendedor_uid: 'merch_1',
    estado_pago: 'approved',
    estado: 'Cancelado',
    subtotal_productos_usd: 40,
    costo_delivery_usd: 10,
    total_cobro_usd: 50,
  });
  db.store.set('reembolsos_alexpress/ref_too_high', {
    subpedido_id: 'sub_r_race',
    comprador_uid: 'b_race',
    comprador_nombre: 'Luis',
    monto_usd: 55,
    estado: 'Pendiente',
  });
  for (const badCurrency of ['EUR', '', null, 123]) {
    await assert.rejects(
      () =>
        executeAdminProcessRefundTransaction(db as never, {
          refundId: 'ref_too_high',
          currency: badCurrency,
          exchangeRateUsd: 60,
          referenceNumber: 'REEMB-BADCUR',
          refundDate: '2026-12-24',
          receiptUrl: VALID_RECEIPT_URL,
          actorUid: 'adm_1',
          actorEmail: 'admin@test.com',
          actorRole: 'admin',
        }),
      /Moneda de reembolso inválida/i
    );
  }
  await assert.rejects(
    () =>
      executeAdminProcessRefundTransaction(db as never, {
        refundId: 'ref_too_high',
        currency: 'USD',
        exchangeRateUsd: 60,
        referenceNumber: 'REEMB-HIGH',
        refundDate: '2026-12-24',
        receiptUrl: VALID_RECEIPT_URL,
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /excede el importe reembolsable/i
  );

  // Two distinct refund documents targeting the same suborder concurrently -> exactly 1 wins!
  db.store.set('reembolsos_alexpress/ref_race_a', {
    subpedido_id: 'sub_r_race',
    comprador_uid: 'b_race',
    comprador_nombre: 'Luis',
    monto_usd: 50,
    estado: 'Pendiente',
  });
  db.store.set('reembolsos_alexpress/ref_race_b', {
    subpedido_id: 'sub_r_race',
    comprador_uid: 'b_race',
    comprador_nombre: 'Luis',
    monto_usd: 50,
    estado: 'Pendiente',
  });
  const raceResults = await Promise.allSettled([
    executeAdminProcessRefundTransaction(db as never, {
      refundId: 'ref_race_a',
      currency: 'USD',
      exchangeRateUsd: 60,
      referenceNumber: 'REEMB-RACE-A',
      refundDate: '2026-12-24',
      receiptUrl: VALID_RECEIPT_URL,
      actorUid: 'adm_1',
      actorEmail: 'admin@test.com',
      actorRole: 'admin',
    }),
    executeAdminProcessRefundTransaction(db as never, {
      refundId: 'ref_race_b',
      currency: 'USD',
      exchangeRateUsd: 60,
      referenceNumber: 'REEMB-RACE-B',
      refundDate: '2026-12-24',
      receiptUrl: VALID_RECEIPT_URL,
      actorUid: 'adm_1',
      actorEmail: 'admin@test.com',
      actorRole: 'admin',
    }),
  ]);
  const wins = raceResults.filter((r) => r.status === 'fulfilled');
  const losses = raceResults.filter((r) => r.status === 'rejected');
  assert.equal(wins.length, 1, 'Exactly one concurrent refund on the same suborder must succeed');
  assert.equal(losses.length, 1, 'Second concurrent refund on the same suborder must fail');
  assert.equal(db.store.get('subpedidos_alexpress/sub_r_race')?.reembolso_procesado, true);

  // 5) Backend merchant admin transactions update both collections, write audit logs + single notification, and reject missing merchants
  await assert.rejects(
    () =>
      executeAdminSetMerchantVerificationTransaction(db as never, {
        merchantId: 'merch_nonexistent',
        verified: true,
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /no existe/i
  );

  db.store.set('comercios_alexpress/merch_adm', {
    slug: 'tienda-adm',
    nombre_tienda: 'Tienda Admin Test',
    verificado: false,
    strikes: 0,
    strike_historial: [],
    cuenta_suspendida: false,
    estado_cuenta: 'activa',
  });
  db.store.set('tiendas_publicas/tienda-adm', {
    vendedor_uid: 'merch_adm',
    slug: 'tienda-adm',
    verificado: false,
    strikes: 0,
    cuenta_suspendida: false,
  });

  const notifCount = () =>
    Array.from(db.store.keys()).filter((k) => k.startsWith('notificaciones_alexpress/')).length;

  const beforeNotifs = notifCount();
  await executeAdminSetMerchantVerificationTransaction(db as never, {
    merchantId: 'merch_adm',
    verified: true,
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.verificado, true);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.verificado, true);
  assert.equal(notifCount(), beforeNotifs + 1);

  await executeAdminSetMerchantVerificationTransaction(db as never, {
    merchantId: 'merch_adm',
    verified: false,
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.verificado, false);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.verificado, false);

  // Add 3 strikes -> 3rd strike auto-suspends both private and public docs
  await executeAdminAddMerchantStrikeTransaction(db as never, {
    merchantId: 'merch_adm',
    reason: 'Motivo strike uno',
    expireDays: 0,
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  await executeAdminAddMerchantStrikeTransaction(db as never, {
    merchantId: 'merch_adm',
    reason: 'Motivo strike dos',
    expireDays: 60,
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  const third = await executeAdminAddMerchantStrikeTransaction(db as never, {
    merchantId: 'merch_adm',
    reason: 'Motivo strike tres',
    expireDays: 60,
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(third.nextStrikes, 3);
  assert.equal(third.autoSuspended, true);
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.cuenta_suspendida, true);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.cuenta_suspendida, true);

  // Cleanup index 0 -> drops to 2 active strikes and auto-unsuspends
  const cleaned = await executeAdminCleanupMerchantStrikesTransaction(db as never, {
    merchantId: 'merch_adm',
    clearIndex: 0,
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(cleaned.activeStrikes, 2);
  assert.equal(cleaned.unsuspended, true);
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.cuenta_suspendida, false);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.cuenta_suspendida, false);

  // Reset strikes
  await executeAdminResetMerchantStrikesTransaction(db as never, {
    merchantId: 'merch_adm',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.strikes, 0);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.strikes, 0);

  // Suspend & unsuspend
  await executeAdminSuspendMerchantTransaction(db as never, {
    merchantId: 'merch_adm',
    reason: 'Revisión manual de inventario',
    durationHours: 48,
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.cuenta_suspendida, true);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.cuenta_suspendida, true);

  await executeAdminUnsuspendMerchantTransaction(db as never, {
    merchantId: 'merch_adm',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.cuenta_suspendida, false);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.cuenta_suspendida, false);

  // Account request & merchant verification review backend transactions
  db.store.set('solicitudes_cuentas/comercio_merch_adm', {
    uid: 'merch_adm',
    tipo_cuenta: 'comercio',
    estado: 'pending_review',
  });
  await executeAdminReviewAccountRequestTransaction(db as never, {
    requestId: 'comercio_merch_adm',
    decision: 'approved',
    reason: '',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('solicitudes_cuentas/comercio_merch_adm')?.estado, 'approved');
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.aprobado_admin, true);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.estado_aprobacion, 'approved');

  db.store.set('verificaciones_rif_comercios/verif_1', {
    vendedor_uid: 'merch_adm',
    slug: 'tienda-adm',
    nombre_tienda: 'Tienda Admin Test',
    tipo_documento: 'RIF',
    rif_cedula: 'J-12345678-9',
    estado: 'pending_review',
  });
  await executeAdminReviewMerchantVerificationTransaction(db as never, {
    verificationId: 'verif_1',
    decision: 'approved',
    reason: '',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('verificaciones_rif_comercios/verif_1')?.estado, 'approved');
  assert.equal(db.store.get('comercios_alexpress/merch_adm')?.verificado, true);
  assert.equal(db.store.get('tiendas_publicas/tienda-adm')?.verificado, true);

  const actions = Array.from(db.store.entries())
    .filter(([k]) => k.startsWith('audit_logs/'))
    .map(([, v]) => String(v.accion || ''));
  for (const expectedAction of [
    'MERCHANT_VERIFIED_SERVIDOR',
    'MERCHANT_VERIFICATION_REVOKED_SERVIDOR',
    'MERCHANT_STRIKE_ADDED_SERVIDOR',
    'MERCHANT_STRIKE_3_SUSPENDED_SERVIDOR',
    'MERCHANT_STRIKES_CLEANED_SERVIDOR',
    'MERCHANT_STRIKES_RESET_SERVIDOR',
    'MERCHANT_SUSPENDED_SERVIDOR',
    'MERCHANT_UNSUSPENDED_SERVIDOR',
    'ACCOUNT_REQUEST_APPROVED_SERVIDOR',
    'MERCHANT_RIF_APPROVED_SERVIDOR',
  ]) {
    assert.equal(actions.includes(expectedAction), true, `Missing audit action: ${expectedAction}`);
  }
});

test('Fase Final — suspensiones de compradores, KYC y tasa de cambio vía backend atómico', async () => {
  const db = makeSerializedFirestoreDb();
  const countByPrefix = (prefix: string) =>
    Array.from(db.store.keys()).filter((k) => k.startsWith(prefix)).length;

  // 1) Validaciones de entrada y 404
  await assert.rejects(
    () =>
      executeAdminSuspendBuyerTransaction(db as never, {
        buyerId: 'x',
        reason: 'Motivo válido',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /Identificador de comprador inválido/i
  );
  await assert.rejects(
    () =>
      executeAdminSuspendBuyerTransaction(db as never, {
        buyerId: 'buyer_tx_1',
        reason: 'no',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /motivo válido/i
  );
  await assert.rejects(
    () =>
      executeAdminSuspendBuyerTransaction(db as never, {
        buyerId: 'buyer_missing',
        reason: 'Actividad sospechosa detectada',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /no existe/i
  );
  await assert.rejects(
    () =>
      executeAdminUnsuspendBuyerTransaction(db as never, {
        buyerId: 'buyer_missing',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /no existe/i
  );

  // 2) Suspensión normal + rechazo de duplicado + 1 notificación + 1 audit log
  db.store.set('compradores_alexpress/buyer_tx_1', {
    nombre_completo: 'María Pérez',
    cuenta_suspendida: false,
    suspension_motivo: '',
  });
  const suspRes = await executeAdminSuspendBuyerTransaction(db as never, {
    buyerId: 'buyer_tx_1',
    reason: 'Contracargos reiterados',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(suspRes.suspended, true);
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.cuenta_suspendida, true);
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.suspension_motivo, 'Contracargos reiterados');
  assert.equal(countByPrefix('notificaciones_alexpress/'), 1);
  assert.equal(countByPrefix('audit_logs/'), 1);

  await assert.rejects(
    () =>
      executeAdminSuspendBuyerTransaction(db as never, {
        buyerId: 'buyer_tx_1',
        reason: 'Intento duplicado',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /ya se encuentra suspendida/i
  );
  assert.equal(countByPrefix('notificaciones_alexpress/'), 1, 'duplicate suspend must not emit extra notification');
  assert.equal(countByPrefix('audit_logs/'), 1, 'duplicate suspend must not emit extra audit log');

  // 3) Reactivación normal + rechazo de duplicado
  const unsuspRes = await executeAdminUnsuspendBuyerTransaction(db as never, {
    buyerId: 'buyer_tx_1',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'super_admin',
  });
  assert.equal(unsuspRes.suspended, false);
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.cuenta_suspendida, false);
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.suspension_motivo, '');
  assert.equal(countByPrefix('notificaciones_alexpress/'), 2);
  assert.equal(countByPrefix('audit_logs/'), 2);

  await assert.rejects(
    () =>
      executeAdminUnsuspendBuyerTransaction(db as never, {
        buyerId: 'buyer_tx_1',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /no está suspendida/i
  );
  assert.equal(countByPrefix('notificaciones_alexpress/'), 2);
  assert.equal(countByPrefix('audit_logs/'), 2);

  // 4) Concurrencia: dos suspensiones simultáneas -> exactamente 1 gana y 1 falla (409)
  const concurrentSuspend = await Promise.allSettled([
    executeAdminSuspendBuyerTransaction(db as never, {
      buyerId: 'buyer_tx_1',
      reason: 'Suspensión concurrente A',
      actorUid: 'adm_1',
      actorEmail: 'admin1@test.com',
      actorRole: 'admin',
    }),
    executeAdminSuspendBuyerTransaction(db as never, {
      buyerId: 'buyer_tx_1',
      reason: 'Suspensión concurrente B',
      actorUid: 'adm_2',
      actorEmail: 'admin2@test.com',
      actorRole: 'admin',
    }),
  ]);
  assert.equal(concurrentSuspend.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(concurrentSuspend.filter((r) => r.status === 'rejected').length, 1);
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.cuenta_suspendida, true);
  assert.equal(countByPrefix('notificaciones_alexpress/'), 3);
  assert.equal(countByPrefix('audit_logs/'), 3);

  // 5) Concurrencia: dos reactivaciones simultáneas -> exactamente 1 gana y 1 falla (409)
  const concurrentUnsuspend = await Promise.allSettled([
    executeAdminUnsuspendBuyerTransaction(db as never, {
      buyerId: 'buyer_tx_1',
      actorUid: 'adm_1',
      actorEmail: 'admin1@test.com',
      actorRole: 'admin',
    }),
    executeAdminUnsuspendBuyerTransaction(db as never, {
      buyerId: 'buyer_tx_1',
      actorUid: 'adm_2',
      actorEmail: 'admin2@test.com',
      actorRole: 'admin',
    }),
  ]);
  assert.equal(concurrentUnsuspend.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(concurrentUnsuspend.filter((r) => r.status === 'rejected').length, 1);
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.cuenta_suspendida, false);
  assert.equal(countByPrefix('notificaciones_alexpress/'), 4);
  assert.equal(countByPrefix('audit_logs/'), 4);

  // 6) Revisión KYC comprador: mismatch UID rechazado, aprobación y rechazo actualizan ambas colecciones
  db.store.set('biometria_verificaciones/kyc_sess_1', {
    comprador_uid: 'other_buyer',
    estado: 'pending_review',
  });
  await assert.rejects(
    () =>
      executeAdminReviewBuyerKycTransaction(db as never, {
        buyerId: 'buyer_tx_1',
        sessionId: 'kyc_sess_1',
        decision: 'approved',
        reason: '',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /no pertenece al comprador/i
  );

  db.store.set('biometria_verificaciones/kyc_sess_2', {
    comprador_uid: 'buyer_tx_1',
    estado: 'pending_review',
  });
  await executeAdminReviewBuyerKycTransaction(db as never, {
    buyerId: 'buyer_tx_1',
    sessionId: 'kyc_sess_2',
    decision: 'approved',
    reason: '',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('biometria_verificaciones/kyc_sess_2')?.estado, 'approved');
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.kyc_estado, 'approved');
  assert.equal(countByPrefix('notificaciones_alexpress/'), 5);
  assert.equal(countByPrefix('audit_logs/'), 5);

  // A reviewed session cannot be replayed with a different decision.
  await assert.rejects(
    () =>
      executeAdminReviewBuyerKycTransaction(db as never, {
        buyerId: 'buyer_tx_1',
        sessionId: 'kyc_sess_2',
        decision: 'rejected',
        reason: 'Foto borrosa',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /ya fue revisada|no está pendiente/i
  );
  assert.equal(db.store.get('biometria_verificaciones/kyc_sess_2')?.estado, 'approved');
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.kyc_estado, 'approved');
  assert.equal(countByPrefix('notificaciones_alexpress/'), 5);
  assert.equal(countByPrefix('audit_logs/'), 5);

  // A separate pending session can still be rejected normally.
  db.store.set('biometria_verificaciones/kyc_sess_3', {
    comprador_uid: 'buyer_tx_1',
    estado: 'pending_review',
  });
  await executeAdminReviewBuyerKycTransaction(db as never, {
    buyerId: 'buyer_tx_1',
    sessionId: 'kyc_sess_3',
    decision: 'rejected',
    reason: 'Foto borrosa',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('biometria_verificaciones/kyc_sess_3')?.estado, 'rejected');
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.kyc_estado, 'rejected');
  assert.equal(db.store.get('compradores_alexpress/buyer_tx_1')?.kyc_motivo_rechazo, 'Foto borrosa');
  assert.equal(countByPrefix('notificaciones_alexpress/'), 6);
  assert.equal(countByPrefix('audit_logs/'), 6);

  // 7) Configuración de tasa de cambio: valida modo y rango, guarda audit log servidor
  await assert.rejects(
    () =>
      executeAdminSaveExchangeRateConfigTransaction(db as never, {
        mode: 'invalid_mode',
        manualRate: 60,
        sourceLabel: 'Test',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /Modo de tasa inválido/i
  );
  await assert.rejects(
    () =>
      executeAdminSaveExchangeRateConfigTransaction(db as never, {
        mode: 'manual_admin',
        manualRate: 0,
        sourceLabel: 'Test',
        actorUid: 'adm_1',
        actorEmail: 'admin@test.com',
        actorRole: 'admin',
      }),
    /mayor a 0/i
  );
  await executeAdminSaveExchangeRateConfigTransaction(db as never, {
    mode: 'manual_admin',
    manualRate: 65.456,
    sourceLabel: 'Ajuste Oficial',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'admin',
  });
  assert.equal(db.store.get('configuracion_alexpress/tasa_cambio')?.modo, 'manual_admin');
  assert.equal(db.store.get('configuracion_alexpress/tasa_cambio')?.tasa_manual, 65.46);
  await executeAdminSaveExchangeRateConfigTransaction(db as never, {
    mode: 'bcv_auto',
    manualRate: 0,
    sourceLabel: 'BCV Oficial',
    actorUid: 'adm_1',
    actorEmail: 'admin@test.com',
    actorRole: 'super_admin',
  });
  assert.equal(db.store.get('configuracion_alexpress/tasa_cambio')?.modo, 'bcv_auto');

  const finalActions = Array.from(db.store.entries())
    .filter(([k]) => k.startsWith('audit_logs/'))
    .map(([, v]) => String(v.accion || ''));
  for (const expectedAction of [
    'BUYER_SUSPENDED_SERVIDOR',
    'BUYER_UNSUSPENDED_SERVIDOR',
    'BUYER_KYC_APPROVED_SERVIDOR',
    'BUYER_KYC_REJECTED_SERVIDOR',
    'EXCHANGE_RATE_CONFIG_UPDATED_SERVIDOR',
  ]) {
    assert.equal(finalActions.includes(expectedAction), true, `Missing audit action: ${expectedAction}`);
  }
});


