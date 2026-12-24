import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  ALLOWED_CLIENT_TELEMETRY_ACTIONS,
  checkAuditRateLimit,
  executeAdminBlockProductTransaction,
  executeAdminReviewProductTransaction,
  executeConfirmDespensaStockTransaction,
  executeCreateDespensaSaleTransaction,
  executeDeleteUnverifiedDespensaSaleTransaction,
  executeVerifyDespensaPaymentTransaction,
  isPrivateOrReservedIp,
  isSafeProofUrl,
  resetAuditRateLimitForTest,
  safeFetchWithRedirectValidation,
  validateRemoteUrlForFetch,
} from '../server/securityRoutes.ts';

function makeMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown = null;
  let contentType = '';
  return {
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    get headers() {
      return headers;
    },
    get contentType() {
      return contentType;
    },
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    type(t: string) {
      contentType = t;
      return this;
    },
    json(payload: unknown) {
      contentType = 'application/json';
      body = payload;
      return this;
    },
    send(payload: unknown) {
      body = payload;
      return this;
    },
  };
}

test('Proof validation validates full decoded structure for GIF, WEBP, AVIF, PDF and rejects corrupt/invalid base64', () => {
  const validGif = Buffer.concat([
    Buffer.from('GIF89a', 'ascii'),
    Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b]),
  ]);
  const corruptGif = Buffer.concat([
    Buffer.from('GIF89a', 'ascii'),
    Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]),
  ]);
  assert.equal(isSafeProofUrl(`data:image/gif;base64,${validGif.toString('base64')}`), true);
  assert.equal(isSafeProofUrl(`data:image/gif;base64,${corruptGif.toString('base64')}`), false);

  const webpBody = Buffer.from('WEBP____TESTDATA', 'ascii');
  const validWebp = Buffer.alloc(4 + 4 + webpBody.length);
  validWebp.write('RIFF', 0, 'ascii');
  validWebp.writeUInt32LE(webpBody.length, 4);
  webpBody.copy(validWebp, 8);
  const badSizeWebp = Buffer.from(validWebp);
  badSizeWebp.writeUInt32LE(9999, 4);
  assert.equal(isSafeProofUrl(`data:image/webp;base64,${validWebp.toString('base64')}`), true);
  assert.equal(isSafeProofUrl(`data:image/webp;base64,${badSizeWebp.toString('base64')}`), false);

  const validAvif = Buffer.alloc(20);
  validAvif.writeUInt32BE(20, 0);
  validAvif.write('ftypavif', 4, 'ascii');
  assert.equal(isSafeProofUrl(`data:image/avif;base64,${validAvif.toString('base64')}`), true);

  // Invalid base64 padding rejected
  assert.equal(isSafeProofUrl('data:image/png;base64,iVBOR!!!'), false);

  // PDF with /JavaScript or /Launch rejected
  for (const dangerous of ['/JavaScript', '/Launch', '/EmbeddedFile']) {
    const pdf = Buffer.from(`%PDF-1.4\n${dangerous} (bad)\n%%EOF`, 'ascii').toString('base64');
    assert.equal(isSafeProofUrl(`data:application/pdf;base64,${pdf}`), false);
  }
});

test('SSRF guards block private/reserved/metadata IPv4+IPv6, DNS rebinding IPs, and unsafe redirects', async () => {
  for (const badIp of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.5',
    '192.168.1.10',
    '100.64.0.1',
    '169.254.169.254',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
  ]) {
    assert.equal(isPrivateOrReservedIp(badIp), true, `IP ${badIp} must be blocked`);
  }
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('142.250.190.78'), false);

  // DNS resolving to metadata IP MUST be rejected even with benign domain name
  await assert.rejects(
    () =>
      validateRemoteUrlForFetch('https://safe-looking.example.com/file.png', {
        lookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    /privada|reservada/i
  );

  // HTTP downgrade on redirect rejected
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://storage.googleapis.com/bucket/a.png', {
        requireHttps: false,
        lookupFn: async () => [{ address: '142.250.190.78', family: 4 }],
        requestFn: async () => ({
          status: 302,
          headers: new Headers({ location: 'http://storage.googleapis.com/bucket/a.png' }),
          body: Buffer.alloc(0),
        }),
      }),
    /protocolo|HTTPS/i
  );

  // Redirect to internal IP rejected
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://storage.googleapis.com/bucket/a.png', {
        lookupFn: async (h) =>
          h === 'internal.local'
            ? [{ address: '127.0.0.1', family: 4 }]
            : [{ address: '142.250.190.78', family: 4 }],
        requestFn: async () => ({
          status: 302,
          headers: new Headers({ location: 'https://169.254.169.254/latest/meta-data/' }),
          body: Buffer.alloc(0),
        }),
      }),
    /privada|reservada|bloqueado/i
  );

  // Excess redirect hops rejected
  await assert.rejects(
    () =>
      safeFetchWithRedirectValidation('https://storage.googleapis.com/bucket/loop', {
        maxRedirects: 2,
        lookupFn: async () => [{ address: '142.250.190.78', family: 4 }],
        requestFn: async () => ({
          status: 302,
          headers: new Headers({ location: 'https://storage.googleapis.com/bucket/loop' }),
          body: Buffer.alloc(0),
        }),
      }),
    /redirecciones/i
  );

  // Valid single redirect to allowed public HTTPS host succeeds
  let calls = 0;
  const ok = await safeFetchWithRedirectValidation('https://storage.googleapis.com/bucket/old.png', {
    allowedHostCheck: (h) => h === 'storage.googleapis.com',
    lookupFn: async () => [{ address: '142.250.190.78', family: 4 }],
    requestFn: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          status: 302,
          headers: new Headers({ location: 'https://storage.googleapis.com/bucket/new.png' }),
          body: Buffer.alloc(0),
        };
      }
      return { status: 200, headers: new Headers(), body: Buffer.from('ok') };
    },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.finalUrl, 'https://storage.googleapis.com/bucket/new.png');
});

test('Despensa POS & Fiado transactions enforce ownership, atomic stock deduction, and idempotency', async () => {
  const store = new Map<string, Record<string, unknown>>();
  store.set('comercios_alexpress/merch_1', {
    nombre_tienda: 'Bodega Central',
    cuenta_suspendida: false,
  });
  store.set('comercios_alexpress/merch_other', {
    nombre_tienda: 'Otra Tienda',
    cuenta_suspendida: false,
  });
  store.set('productos_alexpress/prod_1', {
    vendedor_uid: 'merch_1',
    nombre: 'Harina',
    categoria: 'Alimentos',
    precio_usd: 2.5,
    stock: 10,
    disponible: true,
    estado_aprobacion: 'approved',
    aprobado_admin: true,
    bloqueado_admin: false,
  });

  const makeMockDb = () => ({
    collection: (col: string) => ({
      doc: (id?: string) => {
        const docId = id || `auto_${store.size + 1}`;
        return {
          id: docId,
          __path: `${col}/${docId}`,
        };
      },
    }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const tx = {
        get: async (ref: { __path: string }) => {
          const data = store.get(ref.__path);
          return { exists: data !== undefined, data: () => (data ? { ...data } : undefined) };
        },
        create: (ref: { __path: string }, data: Record<string, unknown>) => {
          if (store.has(ref.__path)) throw new Error(`Doc already exists: ${ref.__path}`);
          store.set(ref.__path, { ...data });
        },
        set: (ref: { __path: string }, data: Record<string, unknown>) => {
          store.set(ref.__path, { ...data });
        },
        update: (ref: { __path: string }, patch: Record<string, unknown>) => {
          const prev = store.get(ref.__path) || {};
          store.set(ref.__path, { ...prev, ...patch });
        },
      };
      return fn(tx);
    },
  });

  const db = makeMockDb();

  // Wrong owner blocked
  await assert.rejects(
    () =>
      executeCreateDespensaSaleTransaction(db as never, {
        merchantUid: 'merch_other',
        actorEmail: 'x@example.com',
        exchangeRateUsd: 50,
        customerName: 'Cliente Prueba',
        customerPhone: '04121234567',
        paymentType: 'pago_tienda',
        verifyPaymentNow: true,
        items: [{ productId: 'prod_1', quantity: 2 }],
      }),
    /permiso/i
  );

  // Valid POS sale deducts stock atomically and writes server audit log
  const saleRes = await executeCreateDespensaSaleTransaction(db as never, {
    merchantUid: 'merch_1',
    actorEmail: 'm1@example.com',
    exchangeRateUsd: 50,
    customerName: 'Cliente Prueba',
    customerPhone: '04121234567',
    paymentType: 'pago_tienda',
    verifyPaymentNow: true,
    items: [{ productId: 'prod_1', quantity: 4 }],
  });
  assert.equal(saleRes.ok, true);
  assert.equal(saleRes.sale.totalUsd, 10);
  assert.equal(saleRes.sale.totalVes, 500);
  assert.equal(store.get('productos_alexpress/prod_1')?.stock, 6);

  // Buyer Fiado confirmation deducts remaining stock exactly once (idempotent on retry)
  store.set('ventas_despensa/fiado_1', {
    vendedor_uid: 'merch_1',
    comprador_uid: 'buyer_1',
    stock_descontado: false,
    items: [{ productId: 'prod_1', quantity: 6, name: 'Harina' }],
  });
  const first = await executeConfirmDespensaStockTransaction(db as never, {
    saleId: 'fiado_1',
    actorUid: 'buyer_1',
    actorEmail: 'b1@example.com',
    actorKind: 'comprador',
  });
  assert.equal(first.alreadyDeducted, false);
  assert.equal(store.get('productos_alexpress/prod_1')?.stock, 0);
  assert.equal(store.get('productos_alexpress/prod_1')?.disponible, false);

  const second = await executeConfirmDespensaStockTransaction(db as never, {
    saleId: 'fiado_1',
    actorUid: 'buyer_1',
    actorEmail: 'b1@example.com',
    actorKind: 'comprador',
  });
  assert.equal(second.alreadyDeducted, true);
  assert.equal(store.get('productos_alexpress/prod_1')?.stock, 0);

  const auditCount = Array.from(store.keys()).filter((k) => k.startsWith('audit_logs/')).length;
  assert.equal(auditCount, 3);
});

test('Static invariants: firestore.rules & console.txt lock audit_logs and merchant stock, CI runs Emulator Suite fail-closed', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleRules = fs.readFileSync('console.txt', 'utf8');
  assert.equal(rules, consoleRules);

  // audit_logs completely closed to client writes
  const auditSection = rules.match(/match \/audit_logs\/\{logId\} \{[\s\S]*?\n    \}/);
  assert.ok(auditSection, 'audit_logs rule block must exist');
  assert.equal(auditSection[0].includes('allow create, update, delete: if false;'), true);
  assert.equal(auditSection[0].includes('allow create: if isSignedIn()'), false);

  // productos_alexpress blocks direct merchant AND admin stock/disponible changes
  assert.equal(rules.includes("incoming().diff(existing()).affectedKeys().hasOnly(['stock', 'disponible', 'updated_at'])"), false);
  assert.equal(rules.includes("incoming().get('stock', 0) == existing().get('stock', 0)"), true);
  assert.equal(rules.includes("incoming().get('disponible', false) == existing().get('disponible', false)"), true);
  assert.equal(rules.includes('isAdmin() && incoming().stock is int'), false);
  assert.equal(
    rules.includes("!incoming().diff(existing()).affectedKeys().hasAny(['stock', 'disponible'])"),
    true
  );

  // storage.rules enforces resource == null on all 5 immutable paths and blocks '..' filenames
  const storageRules = fs.readFileSync('storage.rules', 'utf8');
  assert.equal(storageRules.includes("!fileName.matches('.*\\\\.\\\\..*')"), true);
  for (const seg of ['compradores_kyc', 'comprobantes', 'resenas', 'soporte', 'entregas']) {
    const m = storageRules.match(new RegExp(`match /${seg}/[\\s\\S]*?allow create:[^;]+;`));
    assert.ok(m, `storage.rules allow create block missing for ${seg}`);
    assert.equal(m[0].includes('resource == null'), true, `storage.rules ${seg} must enforce resource == null on create`);
  }

  // Raffles & legacy private payments remain absent (default deny)
  assert.equal(rules.includes('match /rifas_alexpress'), false);
  assert.equal(rules.includes('match /pagos_privados'), false);

  // CI runs Firebase Emulator Suite with Java 17 and REQUIRE_EMULATOR=true
  const ciYml = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.equal(ciYml.includes('actions/setup-java@v4'), true);
  assert.equal(ciYml.includes("java-version: '17'"), true);
  assert.equal(ciYml.includes('REQUIRE_EMULATOR=true bun run test:emulator'), true);
});

test('SSRF guards block trailing-dot hostnames and extra IPv6 reserved ranges', async () => {
  for (const badIp of ['2002::1', '2001:0::1', '2001:0000::1', '0100::1', '2001:db8::1', '2001:0db8::1']) {
    assert.equal(isPrivateOrReservedIp(badIp), true, `IPv6 ${badIp} must be blocked`);
  }
  for (const badUrl of [
    'https://localhost./secret',
    'https://127.0.0.1./secret',
    'https://metadata.google.internal./computeMetadata/v1/',
  ]) {
    await assert.rejects(
      () => validateRemoteUrlForFetch(badUrl, { lookupFn: async () => [{ address: '8.8.8.8', family: 4 }] }),
      /bloqueado|privada|reservada/i
    );
  }
});

test('Admin product review/block & despensa verify/delete transactions enforce RBAC, availability coherence, and backend audit origin', async () => {
  const store = new Map<string, Record<string, unknown>>();
  store.set('productos_alexpress/prod_r1', {
    vendedor_uid: 'merch_1',
    nombre: 'Cafe 500g',
    stock: 8,
    ventas_totales: 3,
    disponible: false,
    estado_aprobacion: 'pending_review',
    aprobado_admin: false,
    bloqueado_admin: false,
  });
  store.set('productos_alexpress/prod_zero', {
    vendedor_uid: 'merch_1',
    nombre: 'Sin Stock',
    stock: 0,
    ventas_totales: 0,
    disponible: false,
    estado_aprobacion: 'pending_review',
    aprobado_admin: false,
    bloqueado_admin: false,
  });

  const makeMockDb = () => ({
    collection: (col: string) => ({
      doc: (id?: string) => ({ id: id || `auto_${store.size + 1}`, __path: `${col}/${id || `auto_${store.size + 1}`}` }),
    }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const tx = {
        get: async (ref: { __path: string }) => {
          const data = store.get(ref.__path);
          return { exists: data !== undefined, data: () => (data ? { ...data } : undefined) };
        },
        set: (ref: { __path: string }, data: Record<string, unknown>) => {
          store.set(ref.__path, { ...data });
        },
        update: (ref: { __path: string }, patch: Record<string, unknown>) => {
          store.set(ref.__path, { ...(store.get(ref.__path) || {}), ...patch });
        },
        delete: (ref: { __path: string }) => {
          store.delete(ref.__path);
        },
      };
      return fn(tx);
    },
  });

  const db = makeMockDb();

  // Approve with stock > 0 -> disponible true
  const revOk = await executeAdminReviewProductTransaction(db as never, {
    productId: 'prod_r1',
    decision: 'approved',
    reason: '',
    actorUid: 'admin_1',
    actorEmail: 'admin@alexpress.ve',
    actorRole: 'admin',
  });
  assert.equal(revOk.disponible, true);
  assert.equal(store.get('productos_alexpress/prod_r1')?.disponible, true);

  // Approve with stock == 0 -> disponible stays false
  const revZero = await executeAdminReviewProductTransaction(db as never, {
    productId: 'prod_zero',
    decision: 'approved',
    reason: '',
    actorUid: 'admin_1',
    actorEmail: 'admin@alexpress.ve',
    actorRole: 'admin',
  });
  assert.equal(revZero.disponible, false);

  // Block -> disponible false, estado_aprobacion rejected
  const blk = await executeAdminBlockProductTransaction(db as never, {
    productId: 'prod_r1',
    blocked: true,
    reason: 'Contenido inválido',
    actorUid: 'admin_1',
    actorEmail: 'admin@alexpress.ve',
    actorRole: 'admin',
  });
  assert.equal(blk.disponible, false);
  assert.equal(store.get('productos_alexpress/prod_r1')?.estado_aprobacion, 'rejected');

  // Unblock rejected item keeps disponible false until approved again
  const unblk = await executeAdminBlockProductTransaction(db as never, {
    productId: 'prod_r1',
    blocked: false,
    actorUid: 'admin_1',
    actorEmail: 'admin@alexpress.ve',
    actorRole: 'admin',
  });
  assert.equal(unblk.disponible, false);

  // Despensa verify-payment & delete-unverified enforce owner and update stock/ventas_totales strictly server-side
  store.set('comercios_alexpress/merch_1', { nombre_tienda: 'Tienda 1', cuenta_suspendida: false });
  store.set('comercios_alexpress/merch_other', { nombre_tienda: 'Tienda 2', cuenta_suspendida: false });
  store.set('productos_alexpress/prod_d1', {
    vendedor_uid: 'merch_1',
    nombre: 'Azucar 1kg',
    stock: 5,
    ventas_totales: 2,
    disponible: true,
    estado_aprobacion: 'approved',
    aprobado_admin: true,
    bloqueado_admin: false,
  });
  store.set('ventas_despensa/sale_v1', {
    vendedor_uid: 'merch_1',
    pago_verificado: false,
    stock_descontado: false,
    items: [{ productId: 'prod_d1', quantity: 2, name: 'Azucar 1kg' }],
  });
  await assert.rejects(
    () =>
      executeVerifyDespensaPaymentTransaction(db as never, {
        saleId: 'sale_v1',
        merchantUid: 'merch_other',
        actorEmail: 'other@example.com',
      }),
    /permiso/i
  );
  await executeVerifyDespensaPaymentTransaction(db as never, {
    saleId: 'sale_v1',
    merchantUid: 'merch_1',
    actorEmail: 'm1@example.com',
  });
  assert.equal(store.get('productos_alexpress/prod_d1')?.stock, 3);
  assert.equal(store.get('ventas_despensa/sale_v1')?.pago_verificado, true);

  store.set('ventas_despensa/sale_del', {
    vendedor_uid: 'merch_1',
    pago_verificado: false,
    stock_descontado: true,
    items: [{ productId: 'prod_d1', quantity: 2, name: 'Azucar 1kg' }],
  });
  await executeDeleteUnverifiedDespensaSaleTransaction(db as never, {
    saleId: 'sale_del',
    merchantUid: 'merch_1',
    actorEmail: 'm1@example.com',
  });
  assert.equal(store.get('productos_alexpress/prod_d1')?.stock, 5);
  assert.equal(store.get('productos_alexpress/prod_d1')?.ventas_totales, 0);
  assert.equal(store.has('ventas_despensa/sale_del'), false);

  const audits = Array.from(store.entries())
    .filter(([k]) => k.startsWith('audit_logs/'))
    .map(([, v]) => v);
  assert.ok(audits.length >= 6);
  for (const a of audits) {
    assert.equal(a.origen, 'backend_transaccion');
  }
});

test('Client telemetry allowlist excludes all privileged actions and rate limiter caps per-UID bursts', () => {
  const allowed = Object.keys(ALLOWED_CLIENT_TELEMETRY_ACTIONS);
  assert.ok(allowed.length >= 8);
  for (const act of allowed) {
    assert.equal(act.startsWith('UI_'), true, `Telemetry action ${act} must use UI_ prefix`);
  }
  for (const privileged of [
    'PRODUCT_APPROVED',
    'PRODUCT_REJECTED',
    'PAGO_APROBADO',
    'PAGO_RECHAZADO',
    'STORE_PAYOUT_PAID',
    'STOCK_ACTUALIZADO_SERVIDOR',
    'IP_BLOCKED',
    'REFUND_APPROVED',
    'USER_VERIFIED',
    'ADMIN_GRANTED',
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(ALLOWED_CLIENT_TELEMETRY_ACTIONS, privileged), false);
  }

  resetAuditRateLimitForTest();
  const base = 1_700_000_000_000;
  for (let i = 0; i < 15; i++) {
    assert.equal(checkAuditRateLimit('uid_burst', base + i), true);
  }
  assert.equal(checkAuditRateLimit('uid_burst', base + 20), false);
  assert.equal(checkAuditRateLimit('uid_other', base + 20), true);
  assert.equal(checkAuditRateLimit('uid_burst', base + 61_000), true);
});

