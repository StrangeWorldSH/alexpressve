import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DUPLICATE_IDENTITY_ERROR_MESSAGE,
  IDENTITIES_COLLECTION,
  IDENTITY_AUDIT_COLLECTION,
  deriveIdentityHmacKey,
  executeAdminReleaseIdentityTransaction,
  executeMerchantResubmitRifTransaction,
  executeSecureAccountRegistration,
  normalizeIdentityDocument,
  type BuyerSignupInput,
  type MerchantSignupInput,
  type RegistrationAuthAdapter,
  type RegistrationDbAdapter,
  type RegistrationDocRef,
  type RegistrationTx,
} from '../server/registration.ts';
import {
  ALLOWED_MANUAL_RIF_SOURCES,
  computeSeniatCheckDigit,
  executeAdminReviewRifTransaction,
} from '../server/fiscal.ts';
import { InMemoryTurnstileReplayCache, type TurnstileReplayStore } from '../server/turnstile.ts';
import {
  buildBackupExportManifest,
  buildReconciliationManifest,
  computeCanonicalCollectionsSha256,
  planLegacyIdentityReconciliation,
  verifyReconciliationBackup,
} from '../scripts/identity-reconcile-planner.mjs';

const TEST_HMAC_SECRET = 'test_only_hmac_secret_min_32_bytes_alexpressve_2026!';
const TEST_TURNSTILE_SECRET = 'test_only_turnstile_secret_value';
const TEST_ALLOWED_HOSTS = ['strangeworldsh.github.io'];

function makeValidRif(letter: 'J' | 'V' | 'E' | 'G' | 'P' | 'C', body8: string): string {
  const padded = body8.padStart(8, '0').slice(-8);
  const digit = computeSeniatCheckDigit(letter, padded);
  return `${letter}-${padded}-${digit}`;
}

/**
 * Real serialized transactional in-memory Firestore test harness.
 * Executes transactions with optimistic locking/serialization and enforces
 * `create` failing on existing docs, matching Admin SDK Firestore semantics.
 */
class TransactionalMemoryDb implements RegistrationDbAdapter {
  public store = new Map<string, Record<string, unknown>>();
  public txLock: Promise<void> = Promise.resolve();
  public failNextWriteMatching?: (path: string) => boolean;
  public timestampCounter = 0;

  doc(collectionPath: string, docId: string): RegistrationDocRef {
    return { path: `${collectionPath}/${docId}`, id: docId };
  }

  serverTimestamp(): unknown {
    this.timestampCounter += 1;
    return `SERVER_TS_${this.timestampCounter}`;
  }

  async runTransaction<T>(fn: (tx: RegistrationTx) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.txLock;
    this.txLock = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      const staged = new Map<string, Record<string, unknown> | null>();
      const tx: RegistrationTx = {
        get: async (ref) => {
          const val = staged.has(ref.path) ? staged.get(ref.path) : this.store.get(ref.path);
          if (!val) return { exists: false, data: () => undefined };
          return { exists: true, data: () => structuredClone(val) };
        },
        create: (ref, data) => {
          const existsNow = staged.has(ref.path)
            ? staged.get(ref.path) !== null
            : this.store.has(ref.path);
          if (existsNow) {
            throw new Error(`ALREADY_EXISTS: ${ref.path}`);
          }
          if (this.failNextWriteMatching?.(ref.path)) {
            throw new Error(`INJECTED_WRITE_FAILURE: ${ref.path}`);
          }
          staged.set(ref.path, structuredClone(data));
        },
        set: (ref, data, options) => {
          if (this.failNextWriteMatching?.(ref.path)) {
            throw new Error(`INJECTED_WRITE_FAILURE: ${ref.path}`);
          }
          if (options?.merge) {
            const current = staged.has(ref.path)
              ? staged.get(ref.path) || {}
              : this.store.get(ref.path) || {};
            staged.set(ref.path, { ...structuredClone(current), ...structuredClone(data) });
          } else {
            staged.set(ref.path, structuredClone(data));
          }
        },
        update: (ref, data) => {
          const existsNow = staged.has(ref.path)
            ? staged.get(ref.path) !== null
            : this.store.has(ref.path);
          if (!existsNow) {
            throw new Error(`NOT_FOUND: ${ref.path}`);
          }
          if (this.failNextWriteMatching?.(ref.path)) {
            throw new Error(`INJECTED_WRITE_FAILURE: ${ref.path}`);
          }
          const current = staged.has(ref.path)
            ? staged.get(ref.path)!
            : this.store.get(ref.path)!;
          staged.set(ref.path, { ...structuredClone(current), ...structuredClone(data) });
        },
        delete: (ref) => {
          staged.set(ref.path, null);
        },
      };
      const result = await fn(tx);
      for (const [k, v] of staged.entries()) {
        if (v === null) {
          this.store.delete(k);
        } else {
          this.store.set(k, v);
        }
      }
      return result;
    } finally {
      release();
    }
  }
}

class MemoryAuth implements RegistrationAuthAdapter {
  public users = new Map<string, { uid: string; email: string; displayName: string }>();
  public createCalls = 0;
  public deleteCalls = 0;
  public failCreate = false;
  public failDelete = false;
  private seq = 0;

  async createUser(params: { email: string; password: string; displayName: string }) {
    this.createCalls += 1;
    if (this.failCreate) {
      throw new Error('auth/internal-error');
    }
    for (const u of this.users.values()) {
      if (u.email === params.email) {
        const err = new Error('The email address is already in use.') as Error & { code?: string };
        err.code = 'auth/email-already-in-use';
        throw err;
      }
    }
    this.seq += 1;
    const uid = `uid_${this.seq}`;
    this.users.set(uid, { uid, email: params.email, displayName: params.displayName });
    return { uid };
  }

  async deleteUser(uid: string) {
    this.deleteCalls += 1;
    if (this.failDelete) {
      throw new Error('auth/delete-failed');
    }
    this.users.delete(uid);
  }

  async getUser(uid: string) {
    const u = this.users.get(uid);
    return u ? { uid: u.uid } : null;
  }
}

function makeTurnstileFetch(options: {
  success?: boolean;
  action?: string;
  hostname?: string;
  errorCodes?: string[];
  networkFail?: boolean;
}): typeof fetch {
  return (async () => {
    if (options.networkFail) {
      throw new Error('ECONNREFUSED');
    }
    return new Response(
      JSON.stringify({
        success: options.success ?? true,
        action: options.action ?? 'signup_buyer',
        hostname: options.hostname ?? 'strangeworldsh.github.io',
        'error-codes': options.errorCodes ?? [],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;
}

function makeBuyerInput(overrides: Partial<BuyerSignupInput> = {}): BuyerSignupInput {
  return {
    accountType: 'comprador',
    turnstileToken: `tok_buyer_${Math.random().toString(36).slice(2)}_1234567890`,
    remoteIp: '186.24.10.5',
    email: `buyer_${Math.random().toString(36).slice(2)}@example.com`,
    password: 'StrongPassword123!',
    docType: 'CEDULA',
    docNumber: 'V-19876543',
    phone: '04121234567',
    address: 'Av. Bolívar, Caracas, Venezuela',
    location: { lat: 10.4806, lng: -66.9036, source: 'gps' },
    fullName: 'María Pérez',
    birthDate: '1992-05-15',
    biometricConsentAccepted: true,
    refundPagoMovil: {
      bankName: 'Banesco',
      phone: '04121234567',
      documentId: 'V-19876543',
      holderName: 'María Pérez',
    },
    ...overrides,
  };
}

function makeMerchantInput(overrides: Partial<MerchantSignupInput> = {}): MerchantSignupInput {
  return {
    accountType: 'comercio',
    turnstileToken: `tok_merchant_${Math.random().toString(36).slice(2)}_1234567890`,
    remoteIp: '186.24.10.6',
    email: `merchant_${Math.random().toString(36).slice(2)}@example.com`,
    password: 'StrongPassword123!',
    docType: 'CEDULA',
    docNumber: 'V-19876543',
    phone: '04141234567',
    address: 'Centro Comercial Sambil, Caracas',
    location: { lat: 10.488, lng: -66.854, source: 'map_click' },
    sellerName: 'Carlos Gómez',
    storeName: 'Tienda Segura VE',
    description: 'Venta de accesorios y electrónica verificada.',
    website: 'https://tiendasegura.example.com',
    deliveryEnabled: true,
    logoUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAwUBAO2d7g0AAAAASUVORK5CYII=',
    payoutBank: 'Mercantil',
    payoutPhone: '04141234567',
    payoutDocument: 'V-19876543',
    ...overrides,
  };
}

function makeFirestoreBackedReplayStore(db: TransactionalMemoryDb): TurnstileReplayStore {
  return {
    has: async (tokenHash) => db.store.has(`turnstile_tokens_usados/${tokenHash}`),
    markUsed: async (tokenHash, expiresAtMs) => {
      db.store.set(`turnstile_tokens_usados/${tokenHash}`, { expires_at_ms: expiresAtMs });
    },
  };
}

// =========================================================================
// 1. TURNSTILE HARDENING TESTS (signup_buyer / signup_merchant)
// =========================================================================

test('Turnstile: rejects missing, empty, fake, expired, wrong-action, wrong-hostname, down, missing-secret with ZERO Auth users created', async () => {
  const cases: Array<{
    name: string;
    token: unknown;
    secret?: string;
    fetchFn: typeof fetch;
    expectedStatus: number;
  }> = [
    { name: 'missing token', token: undefined, fetchFn: makeTurnstileFetch({}), expectedStatus: 400 },
    { name: 'empty token', token: '   ', fetchFn: makeTurnstileFetch({}), expectedStatus: 400 },
    {
      name: 'invalid/fake token',
      token: 'fake_token_123456789012',
      fetchFn: makeTurnstileFetch({ success: false, errorCodes: ['invalid-input-response'] }),
      expectedStatus: 403,
    },
    {
      name: 'expired token',
      token: 'expired_token_1234567890',
      fetchFn: makeTurnstileFetch({ success: false, errorCodes: ['timeout-or-duplicate'] }),
      expectedStatus: 403,
    },
    {
      name: 'wrong action (merchant token sent to buyer endpoint)',
      token: 'wrong_action_tok_123456789',
      fetchFn: makeTurnstileFetch({ success: true, action: 'signup_merchant', hostname: 'strangeworldsh.github.io' }),
      expectedStatus: 403,
    },
    {
      name: 'wrong hostname',
      token: 'wrong_host_tok_1234567890',
      fetchFn: makeTurnstileFetch({ success: true, action: 'signup_buyer', hostname: 'evil.example.net' }),
      expectedStatus: 403,
    },
    {
      name: 'Cloudflare unreachable',
      token: 'net_fail_token_1234567890',
      fetchFn: makeTurnstileFetch({ networkFail: true }),
      expectedStatus: 502,
    },
    {
      name: 'missing TURNSTILE_SECRET in production',
      token: 'valid_token_123456789012',
      secret: '',
      fetchFn: makeTurnstileFetch({}),
      expectedStatus: 503,
    },
  ];

  for (const tc of cases) {
    const db = new TransactionalMemoryDb();
    const auth = new MemoryAuth();
    const res = await executeSecureAccountRegistration(makeBuyerInput({ turnstileToken: tc.token }), {
      turnstileSecret: tc.secret ?? TEST_TURNSTILE_SECRET,
      allowedHostnames: TEST_ALLOWED_HOSTS,
      isProduction: true,
      identityHmacSecret: TEST_HMAC_SECRET,
      adminConfigured: true,
      db,
      auth,
      fetchFn: tc.fetchFn,
      replayStore: new InMemoryTurnstileReplayCache(),
    });
    assert.equal(res.httpStatus, tc.expectedStatus, `Case "${tc.name}" expected ${tc.expectedStatus}, got ${res.httpStatus}`);
    assert.equal(res.body.ok, false, `Case "${tc.name}" must fail`);
    assert.equal(auth.createCalls, 0, `Case "${tc.name}" must NOT create Firebase Auth user`);
    assert.equal(db.store.size, 0, `Case "${tc.name}" must NOT write to Firestore`);
  }
});

test('Turnstile: replayed token blocked across separate calls via shared Firestore-backed replay store', async () => {
  const db = new TransactionalMemoryDb();
  const auth = new MemoryAuth();
  const sharedReplay = makeFirestoreBackedReplayStore(db);
  const reusedToken = 'tok_shared_replay_1234567890abcdef';

  const first = await executeSecureAccountRegistration(
    makeBuyerInput({ turnstileToken: reusedToken, docNumber: 'V-11223344', email: 'uno@example.com' }),
    {
      turnstileSecret: TEST_TURNSTILE_SECRET,
      allowedHostnames: TEST_ALLOWED_HOSTS,
      isProduction: true,
      identityHmacSecret: TEST_HMAC_SECRET,
      adminConfigured: true,
      db,
      auth,
      fetchFn: makeTurnstileFetch({ success: true, action: 'signup_buyer', hostname: 'strangeworldsh.github.io' }),
      replayStore: sharedReplay,
    }
  );
  assert.equal(first.httpStatus, 201);

  const second = await executeSecureAccountRegistration(
    makeBuyerInput({ turnstileToken: reusedToken, docNumber: 'V-22334455', email: 'dos@example.com' }),
    {
      turnstileSecret: TEST_TURNSTILE_SECRET,
      allowedHostnames: TEST_ALLOWED_HOSTS,
      isProduction: true,
      identityHmacSecret: TEST_HMAC_SECRET,
      adminConfigured: true,
      db,
      auth,
      fetchFn: makeTurnstileFetch({ success: true, action: 'signup_buyer', hostname: 'strangeworldsh.github.io' }),
      replayStore: sharedReplay,
    }
  );
  assert.equal(second.httpStatus, 403);
  assert.equal(auth.createCalls, 1);
});

test('Turnstile: server forces signup_merchant on merchant endpoint even when buyer action is returned', async () => {
  const db = new TransactionalMemoryDb();
  const auth = new MemoryAuth();
  const res = await executeSecureAccountRegistration(makeMerchantInput(), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db,
    auth,
    fetchFn: makeTurnstileFetch({ success: true, action: 'signup_buyer', hostname: 'strangeworldsh.github.io' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(res.httpStatus, 403);
  assert.equal(auth.createCalls, 0);
});

// =========================================================================
// 2. GLOBAL UNIQUE IDENTITY TESTS (HMAC-SHA256 + ATOMIC TX + CONCURRENCY)
// =========================================================================

test('Unique identity: normalization strips dots/spaces/dashes and preserves docType & prefix', () => {
  const c1 = normalizeIdentityDocument('CEDULA', 'v. 19.876-543');
  const c2 = normalizeIdentityDocument('CEDULA', 'V19876543');
  assert.equal(c1.canonicalKeyInput, c2.canonicalKeyInput);
  assert.equal(c1.normalized, 'V-19876543');

  const cForeign = normalizeIdentityDocument('CEDULA', 'E-19876543');
  assert.notEqual(c1.canonicalKeyInput, cForeign.canonicalKeyInput);

  const validJ = makeValidRif('J', '19876543');
  const rifJ = normalizeIdentityDocument('RIF', validJ.replace(/-/g, '.'));
  assert.equal(rifJ.normalized, validJ);
  assert.notEqual(c1.canonicalKeyInput, rifJ.canonicalKeyInput);

  const k1 = deriveIdentityHmacKey(c1, TEST_HMAC_SECRET);
  const k2 = deriveIdentityHmacKey(c2, TEST_HMAC_SECRET);
  const kForeign = deriveIdentityHmacKey(cForeign, TEST_HMAC_SECRET);
  assert.equal(k1, k2);
  assert.notEqual(k1, kForeign);
  assert.match(k1, /^[a-f0-9]{64}$/);

  assert.throws(() => normalizeIdentityDocument('CEDULA', '   '));
  assert.throws(() => normalizeIdentityDocument('RIF', 'J-12345678-0'.replace('0', String((computeSeniatCheckDigit('J', '12345678') + 1) % 10))));
  assert.throws(() => deriveIdentityHmacKey(c1, 'short'));
});

test('Unique identity: blocks duplicate buyer (different email/phone/format) and buyer+merchant cross-role reuse with zero PII', async () => {
  const db = new TransactionalMemoryDb();
  const auth = new MemoryAuth();
  const deps = {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db,
    auth,
    replayStore: new InMemoryTurnstileReplayCache(),
  };

  const first = await executeSecureAccountRegistration(
    makeBuyerInput({ docNumber: 'V-15222333', email: 'first@example.com', phone: '04121112233' }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }) }
  );
  assert.equal(first.httpStatus, 201);

  // Second buyer with same document formatted differently + different email & phone
  const dupBuyer = await executeSecureAccountRegistration(
    makeBuyerInput({ docNumber: 'v.15.222.333', email: 'second@example.com', phone: '04249998877' }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }) }
  );
  assert.equal(dupBuyer.httpStatus, 409);
  assert.equal(dupBuyer.body.error, DUPLICATE_IDENTITY_ERROR_MESSAGE);
  assert.equal(JSON.stringify(dupBuyer.body).includes('first@example.com'), false);
  assert.equal(JSON.stringify(dupBuyer.body).includes('04121112233'), false);

  // Merchant attempting to reuse same cédula
  const dupMerchant = await executeSecureAccountRegistration(
    makeMerchantInput({ docType: 'CEDULA', docNumber: 'V 15222333', email: 'store@example.com' }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_merchant' }) }
  );
  assert.equal(dupMerchant.httpStatus, 409);
  assert.equal(dupMerchant.body.error, DUPLICATE_IDENTITY_ERROR_MESSAGE);

  // Merchant with distinct RIF J-... AND valid mandatory representative cédula succeeds (no false collision across doc types)
  const distinctRif = makeValidRif('J', '15222333');
  const okMerchant = await executeSecureAccountRegistration(
    makeMerchantInput({
      docType: 'RIF',
      docNumber: distinctRif,
      representativeCedula: 'V-19888777',
      email: 'corp@example.com',
    }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_merchant' }) }
  );
  assert.equal(okMerchant.httpStatus, 201);
  assert.equal(okMerchant.body.fiscalStatus, 'pending');
  assert.equal(auth.users.size, 2);
});

test('Unique identity: concurrent Promise.all race allows exactly ONE registration and rejects the other with 409', async () => {
  const db = new TransactionalMemoryDb();
  const auth = new MemoryAuth();
  const replay = new InMemoryTurnstileReplayCache();

  const [r1, r2] = await Promise.all([
    executeSecureAccountRegistration(
      makeBuyerInput({ docNumber: 'V-20444555', email: 'race1@example.com' }),
      {
        turnstileSecret: TEST_TURNSTILE_SECRET,
        allowedHostnames: TEST_ALLOWED_HOSTS,
        isProduction: true,
        identityHmacSecret: TEST_HMAC_SECRET,
        adminConfigured: true,
        db,
        auth,
        fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
        replayStore: replay,
      }
    ),
    executeSecureAccountRegistration(
      makeBuyerInput({ docNumber: 'v.20.444.555', email: 'race2@example.com' }),
      {
        turnstileSecret: TEST_TURNSTILE_SECRET,
        allowedHostnames: TEST_ALLOWED_HOSTS,
        isProduction: true,
        identityHmacSecret: TEST_HMAC_SECRET,
        adminConfigured: true,
        db,
        auth,
        fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
        replayStore: replay,
      }
    ),
  ]);

  const statuses = [r1.httpStatus, r2.httpStatus].sort();
  assert.deepEqual(statuses, [201, 409]);
  const loser = r1.httpStatus === 409 ? r1 : r2;
  assert.equal(loser.body.error, DUPLICATE_IDENTITY_ERROR_MESSAGE);
  assert.equal(auth.users.size, 1);
});

test('Unique identity: Auth failure releases reservation; profile write failure rolls back Auth and reservation; Auth delete failure keeps pendiente_perfil locked', async () => {
  // Case A: Auth creation fails -> identity reservation released cleanly
  const dbA = new TransactionalMemoryDb();
  const authA = new MemoryAuth();
  authA.failCreate = true;
  const resA = await executeSecureAccountRegistration(makeBuyerInput({ docNumber: 'V-21111111' }), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db: dbA,
    auth: authA,
    fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(resA.httpStatus, 502);
  const keyA = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-21111111'), TEST_HMAC_SECRET);
  assert.equal(dbA.store.has(`${IDENTITIES_COLLECTION}/${keyA}`), false);

  // Case B: Profile write fails -> Auth user deleted + identity reservation released
  const dbB = new TransactionalMemoryDb();
  const authB = new MemoryAuth();
  dbB.failNextWriteMatching = (p) => p.startsWith('compradores_alexpress/');
  const resB = await executeSecureAccountRegistration(makeBuyerInput({ docNumber: 'V-22222222' }), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db: dbB,
    auth: authB,
    fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(resB.httpStatus, 500);
  assert.equal(resB.body.code, 'profile_write_failed_rolled_back');
  assert.equal(authB.users.size, 0);
  const keyB = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-22222222'), TEST_HMAC_SECRET);
  assert.equal(dbB.store.has(`${IDENTITIES_COLLECTION}/${keyB}`), false);

  // Case C: Profile write fails AND auth.deleteUser fails -> locked as pendiente_perfil
  const dbC = new TransactionalMemoryDb();
  const authC = new MemoryAuth();
  authC.failDelete = true;
  dbC.failNextWriteMatching = (p) => p.startsWith('compradores_alexpress/');
  const resC = await executeSecureAccountRegistration(makeBuyerInput({ docNumber: 'V-23333333' }), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db: dbC,
    auth: authC,
    fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(resC.httpStatus, 500);
  assert.equal(resC.body.code, 'profile_write_pending_recovery');
  const keyC = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-23333333'), TEST_HMAC_SECRET);
  assert.equal(dbC.store.get(`${IDENTITIES_COLLECTION}/${keyC}`)?.estado, 'pendiente_perfil');

  // Subsequent duplicate MUST stay blocked while in pendiente_perfil
  const retryC = await executeSecureAccountRegistration(makeBuyerInput({ docNumber: 'V-23333333' }), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db: dbC,
    auth: authC,
    fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(retryC.httpStatus, 409);
});

test('Unique identity: fail-closed 503 when IDENTITY_HMAC_SECRET or Admin SDK missing; admin-only audited release works', async () => {
  const db = new TransactionalMemoryDb();
  const auth = new MemoryAuth();

  const noHmac = await executeSecureAccountRegistration(makeBuyerInput(), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: '',
    adminConfigured: true,
    db,
    auth,
    fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(noHmac.httpStatus, 503);
  assert.equal(noHmac.body.code, 'identity_hmac_missing');

  const noAdmin = await executeSecureAccountRegistration(makeBuyerInput(), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: false,
    db: null,
    auth: null,
    fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(noAdmin.httpStatus, 503);
  assert.equal(noAdmin.body.code, 'firebase_admin_unconfigured');

  // Seed an active identity -> MUST NEVER be releasable via ordinary endpoint (409)
  const reg = await executeSecureAccountRegistration(makeBuyerInput({ docNumber: 'V-24444555' }), {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db,
    auth,
    fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }),
    replayStore: new InMemoryTurnstileReplayCache(),
  });
  assert.equal(reg.httpStatus, 201);
  const key = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-24444555'), TEST_HMAC_SECRET);

  // Non-admin blocked (403)
  await assert.rejects(
    executeAdminReleaseIdentityTransaction({
      identityKey: key,
      reason: 'Intento no autorizado',
      actorUid: 'buyer_1',
      actorRole: 'buyer',
      db,
      authLookup: auth,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 403
  );

  // Admin attempting to release `activa` identity -> MUST FAIL (409)
  await assert.rejects(
    executeAdminReleaseIdentityTransaction({
      identityKey: key,
      reason: 'Intento administrativo sobre identidad activa real.',
      actorUid: 'admin_1',
      actorRole: 'admin',
      db,
      authLookup: auth,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 409
  );
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${key}`)?.estado, 'activa');

  // Admin attempting to release `pendiente_perfil` identity -> MUST FAIL (409)
  const pendingKey = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-25555666'), TEST_HMAC_SECRET);
  db.store.set(`${IDENTITIES_COLLECTION}/${pendingKey}`, {
    estado: 'pendiente_perfil',
    uid: 'orphan_uid_1',
    doc_masked: 'V-****5666',
  });
  await assert.rejects(
    executeAdminReleaseIdentityTransaction({
      identityKey: pendingKey,
      reason: 'Intento de liberar pendiente_perfil automaticamente.',
      actorUid: 'admin_1',
      actorRole: 'admin',
      db,
      authLookup: auth,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 409
  );
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${pendingKey}`)?.estado, 'pendiente_perfil');

  // Admin attempting to release `reservada` row that STILL has a linked UID -> MUST FAIL (409)
  const uidBoundKey = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-26666777'), TEST_HMAC_SECRET);
  db.store.set(`${IDENTITIES_COLLECTION}/${uidBoundKey}`, {
    estado: 'reservada',
    uid: 'some_uid_linked',
    doc_masked: 'V-****6777',
  });
  await assert.rejects(
    executeAdminReleaseIdentityTransaction({
      identityKey: uidBoundKey,
      reason: 'Intento de liberar reservada con uid vinculado.',
      actorUid: 'admin_1',
      actorRole: 'admin',
      db,
      authLookup: auth,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 409
  );
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${uidBoundKey}`)?.estado, 'reservada');

  // Abandoned `reservada` row with uid: null -> ALLOWED with full immutable audit entry
  const abandonedKey = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-27777888'), TEST_HMAC_SECRET);
  db.store.set(`${IDENTITIES_COLLECTION}/${abandonedKey}`, {
    estado: 'reservada',
    uid: null,
    doc_masked: 'V-****7888',
  });
  const released = await executeAdminReleaseIdentityTransaction({
    identityKey: abandonedKey,
    reason: 'Recuperación auditada de reserva abandonada sin usuario Auth ni perfil.',
    actorUid: 'admin_1',
    actorRole: 'admin',
    db,
    authLookup: auth,
  });
  assert.equal(released.ok, true);
  assert.equal(released.previousStatus, 'reservada');
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${abandonedKey}`)?.estado, 'liberada_admin');
  const auditEntries = [...db.store.entries()].filter(([k]) => k.startsWith(`${IDENTITY_AUDIT_COLLECTION}/`));
  assert.equal(auditEntries.length, 1);
  assert.equal(auditEntries[0][1].actor_uid, 'admin_1');
  assert.equal(auditEntries[0][1].doc_masked, 'V-****7888');
  assert.equal(auditEntries[0][1].previous_status, 'reservada');
  assert.equal(auditEntries[0][1].new_status, 'liberada_admin');
  assert.equal(auditEntries[0][1].resultado, 'released_abandoned_reservation');
  assert.ok(String(auditEntries[0][1].reason).includes('Recuperación auditada'));
});

// =========================================================================
// 3. ATOMIC RIF REVIEW PERSISTENCE TESTS
// =========================================================================

test('RIF review persistence: atomically updates merchant + writes immutable auditoria_fiscal_rif, enforces RBAC/evidence/doc match', async () => {
  const db = new TransactionalMemoryDb();
  const merchantUid = 'merchant_fiscal_1';
  const validRif = makeValidRif('J', '40123456');
  const otherRif = makeValidRif('J', '40999999');
  db.store.set(`comercios_alexpress/${merchantUid}`, {
    uid: merchantUid,
    rif_cedula: validRif,
    fiscal_estado: 'pending',
    seniat_status: 'valid_format_seniat_unreachable',
  });

  // Non-admin blocked
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      reference: 'SENIAT-MANUAL-001',
      actorUid: 'seller_1',
      actorRole: 'merchant',
      auditId: 'audit_fail_rbac',
      db,
    })
  );

  // Missing evidence blocked for verified
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      reference: '',
      actorUid: 'admin_1',
      actorRole: 'admin',
      auditId: 'audit_fail_ev',
      db,
    })
  );

  // math_check source blocked for verified
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      newStatus: 'verified',
      source: 'math_check',
      reference: 'MATH-12345',
      actorUid: 'admin_1',
      actorRole: 'admin',
      auditId: 'audit_fail_math',
      db,
    })
  );

  // Document mismatch blocked
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: otherRif,
      docType: 'RIF',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      reference: 'SENIAT-MANUAL-002',
      actorUid: 'admin_1',
      actorRole: 'admin',
      auditId: 'audit_fail_mismatch',
      db,
    })
  );

  // Omitted (undefined) manualReviewConfirmed MUST be blocked inside executeAdminReviewRifTransaction
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      reference: 'MANUAL-REF-OMITTED',
      actorUid: 'admin_1',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_confirm_omitted',
      db,
    })
  );

  // Missing manual confirmation checkbox (false) blocked for approve
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: false,
      reference: 'MANUAL-REF-001',
      actorUid: 'admin_1',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_confirm',
      db,
    })
  );

  // Reject and request_correction require reason
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'reject',
      newStatus: 'rejected',
      source: 'admin_manual_review',
      notes: '',
      actorUid: 'admin_1',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_reject_reason',
      db,
    })
  );

  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'request_correction',
      newStatus: 'correction_required',
      source: 'admin_manual_review',
      notes: '',
      actorUid: 'admin_1',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_corr_reason',
      db,
    })
  );

  // Valid admin manual review persists both docs atomically with officialVerification = false
  const ok = await executeAdminReviewRifTransaction({
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'approve',
    newStatus: 'verified',
    source: 'admin_manual_review',
    manualReviewConfirmed: true,
    reference: 'EXP-MANUAL-2026-0099',
    evidenceSummary: 'Constancia de RIF revisada manualmente por equipo AlExpressVE.',
    actorUid: 'admin_1',
    actorEmail: 'admin@alexpressve.example',
    actorRole: 'admin',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_ok_1',
    db,
  });
  assert.equal(ok.officialVerification, false);
  assert.equal(ok.action, 'approve');
  assert.equal(ok.previousStatus, 'pending');
  assert.equal(ok.newStatus, 'verified');
  const merchantAfterApprove = db.store.get(`comercios_alexpress/${merchantUid}`);
  assert.equal(merchantAfterApprove?.fiscal_estado, 'verified');
  assert.equal(
    merchantAfterApprove?.fiscal_mensaje_comercio,
    'RIF revisado y aprobado por el equipo de AlExpressVE.'
  );
  const auditDoc = db.store.get('auditoria_fiscal_rif/audit_ok_1');
  assert.ok(auditDoc, 'Audit record must be persisted');
  assert.equal(auditDoc?.verificacion_oficial, false);
  assert.equal(auditDoc?.admin_uid, 'admin_1');
  assert.equal(auditDoc?.estado_nuevo, 'verified');
  assert.equal(auditDoc?.accion, 'approve');
  assert.match(String(auditDoc?.rif_protegido), /^hmac:[a-f0-9]{24}$/);

  // request_correction and mark_manual_review persist properly
  const corr = await executeAdminReviewRifTransaction({
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'request_correction',
    newStatus: 'correction_required',
    source: 'admin_manual_review',
    notes: 'La imagen del documento está borrosa, por favor reenvía.',
    actorUid: 'admin_1',
    actorRole: 'admin',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_corr_1',
    db,
  });
  assert.equal(corr.newStatus, 'correction_required');
  assert.equal(db.store.get(`comercios_alexpress/${merchantUid}`)?.fiscal_estado, 'correction_required');

  const mark = await executeAdminReviewRifTransaction({
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'mark_manual_review',
    newStatus: 'manual_review',
    source: 'admin_manual_review',
    notes: 'Pendiente de segunda verificación por supervisor.',
    actorUid: 'admin_1',
    actorRole: 'admin',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_mark_1',
    db,
  });
  assert.equal(mark.newStatus, 'manual_review');
  assert.equal(db.store.get(`comercios_alexpress/${merchantUid}`)?.fiscal_estado, 'manual_review');

  // Missing merchant returns 404
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid: 'missing_merchant',
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'reject',
      newStatus: 'rejected',
      source: 'admin_manual_review',
      notes: 'Comercio no localizado.',
      actorUid: 'admin_1',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_404',
      db,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 404
  );

  // Explicit reject audit trail verification
  const rej = await executeAdminReviewRifTransaction({
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'reject',
    newStatus: 'rejected',
    source: 'seniat_portal_manual',
    notes: 'Documento RIF vencido o no coincide con razón social.',
    actorUid: 'admin_1',
    actorRole: 'admin',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_reject_1',
    db,
  });
  assert.equal(rej.newStatus, 'rejected');
  assert.equal(rej.officialVerification, false);
  const rejectAudit = db.store.get('auditoria_fiscal_rif/audit_reject_1');
  assert.equal(rejectAudit?.accion, 'reject');
  assert.equal(rejectAudit?.fuente, 'seniat_portal_manual');
  assert.equal(rejectAudit?.verificacion_oficial, false);

  // Authorized seniat_portal_manual source succeeds with explicit true confirmation
  const portalOk = await executeAdminReviewRifTransaction({
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'approve',
    newStatus: 'verified',
    source: 'seniat_portal_manual',
    manualReviewConfirmed: true,
    reference: 'PORTAL-MANUAL-2026-88',
    actorUid: 'admin_2',
    actorRole: 'super_admin',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_portal_ok_1',
    db,
  });
  assert.equal(portalOk.newStatus, 'verified');
  assert.equal(portalOk.source, 'seniat_portal_manual');
  assert.equal(portalOk.officialVerification, false);
});

test('RIF review internal source & confirmation enforcement: blocks automatic/unknown/empty/forged sources, wrong-type confirmation, empty actorUid, action mismatch, and empty storedDoc', async () => {
  assert.deepEqual([...ALLOWED_MANUAL_RIF_SOURCES], ['admin_manual_review', 'seniat_portal_manual']);
  const db = new TransactionalMemoryDb();
  const merchantUid = 'merchant_src_guard';
  const emptyDocMerchantUid = 'merchant_empty_doc';
  const validRif = makeValidRif('J', '40555666');

  db.store.set(`comercios_alexpress/${merchantUid}`, {
    uid: merchantUid,
    rif_cedula: validRif,
    fiscal_estado: 'pending',
    seniat_status: 'pending',
  });
  db.store.set(`comercios_alexpress/${emptyDocMerchantUid}`, {
    uid: emptyDocMerchantUid,
    rif_cedula: '',
    fiscal_estado: 'pending',
    seniat_status: 'pending',
  });

  // Blocked sources (automatic, unknown, empty, forged client strings)
  const badSources = [
    'authorized_provider',
    'math_check',
    'format_check',
    'unknown_source',
    'seniat_api_auto',
    '',
    '   ',
    undefined,
    'admin_manual_review ',
    'client_forged_approval',
  ];
  for (const badSource of badSources) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: badSource as 'admin_manual_review',
        manualReviewConfirmed: true,
        reference: 'REF-SRC-TEST-01',
        actorUid: 'admin_1',
        actorRole: 'admin',
        identityHmacSecret: TEST_HMAC_SECRET,
        auditId: `audit_bad_src_${String(badSource)}`,
        db,
      }),
      `Source ${JSON.stringify(badSource)} MUST be rejected inside executeAdminReviewRifTransaction`
    );
  }

  // Wrong-type manualReviewConfirmed values MUST be rejected
  for (const badConfirm of [undefined, false, 'true', 1, {}, []]) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: 'admin_manual_review',
        manualReviewConfirmed: badConfirm as boolean,
        reference: 'REF-CONFIRM-TEST-01',
        actorUid: 'admin_1',
        actorRole: 'admin',
        identityHmacSecret: TEST_HMAC_SECRET,
        auditId: `audit_bad_confirm_${typeof badConfirm}`,
        db,
      }),
      `manualReviewConfirmed=${JSON.stringify(badConfirm)} MUST be rejected`
    );
  }

  // Empty actorUid MUST be rejected
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: true,
      reference: 'REF-ACTOR-01',
      actorUid: '   ',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_empty_actor',
      db,
    })
  );

  // Contradictory action vs newStatus MUST be rejected
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'reject',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: true,
      reference: 'REF-CONFLICT-01',
      notes: 'Intento de contradicción acción/estado.',
      actorUid: 'admin_1',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_action_mismatch',
      db,
    })
  );

  // Empty storedDoc on merchant MUST fail closed on approve
  await assert.rejects(
    executeAdminReviewRifTransaction({
      merchantUid: emptyDocMerchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: true,
      reference: 'REF-EMPTY-DOC-01',
      actorUid: 'admin_1',
      actorRole: 'admin',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_empty_stored_doc',
      db,
    })
  );

  // Verify merchant state remained completely untouched after all rejected attempts
  assert.equal(db.store.get(`comercios_alexpress/${merchantUid}`)?.fiscal_estado, 'pending');
  assert.equal(db.store.get(`comercios_alexpress/${emptyDocMerchantUid}`)?.fiscal_estado, 'pending');
});

// =========================================================================
// 3b. REPRESENTATIVE CEDULA UNIQUENESS & MERCHANT RESUBMISSION
// =========================================================================

test('Representative cédula: atomically reserved with business RIF, blocks reuse across roles, rolls back both on Auth failure', async () => {
  const db = new TransactionalMemoryDb();
  const auth = new MemoryAuth();
  const deps = {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db,
    auth,
    replayStore: new InMemoryTurnstileReplayCache(),
  };

  const rif1 = makeValidRif('J', '41000111');
  const rif2 = makeValidRif('J', '41000222');
  const repCedula = 'V-18123456';

  // Auth failure rolls back BOTH RIF and representative cédula reservations
  auth.failCreate = true;
  const failed = await executeSecureAccountRegistration(
    makeMerchantInput({ docType: 'RIF', docNumber: rif1, representativeCedula: repCedula, email: 'fail@example.com' }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_merchant' }) }
  );
  assert.equal(failed.httpStatus, 502);
  const rif1Key = deriveIdentityHmacKey(normalizeIdentityDocument('RIF', rif1), TEST_HMAC_SECRET);
  const repKey = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', repCedula), TEST_HMAC_SECRET);
  assert.equal(db.store.has(`${IDENTITIES_COLLECTION}/${rif1Key}`), false);
  assert.equal(db.store.has(`${IDENTITIES_COLLECTION}/${repKey}`), false);

  // Now allow Auth creation: BOTH identities are reserved & activated
  auth.failCreate = false;
  const created = await executeSecureAccountRegistration(
    makeMerchantInput({ docType: 'RIF', docNumber: rif1, representativeCedula: repCedula, email: 'ok@example.com' }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_merchant' }) }
  );
  assert.equal(created.httpStatus, 201);
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${rif1Key}`)?.estado, 'activa');
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${repKey}`)?.estado, 'activa');
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${repKey}`)?.rol_identidad, 'representante_legal');
  assert.equal(db.store.get(`comercios_alexpress/${created.body.uid}`)?.cedula_representante, 'V-18123456');

  // Reusing that representative cédula as a buyer MUST fail with 409
  const reuseBuyer = await executeSecureAccountRegistration(
    makeBuyerInput({ docNumber: 'v.18.123.456', email: 'buyer-dup@example.com' }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_buyer' }) }
  );
  assert.equal(reuseBuyer.httpStatus, 409);

  // Reusing that representative cédula on a second RIF merchant MUST fail with 409 and NOT lock rif2
  const reuseMerchant = await executeSecureAccountRegistration(
    makeMerchantInput({ docType: 'RIF', docNumber: rif2, representativeCedula: 'V18123456', email: 'm2@example.com' }),
    { ...deps, fetchFn: makeTurnstileFetch({ action: 'signup_merchant' }) }
  );
  assert.equal(reuseMerchant.httpStatus, 409);
  const rif2Key = deriveIdentityHmacKey(normalizeIdentityDocument('RIF', rif2), TEST_HMAC_SECRET);
  assert.equal(db.store.has(`${IDENTITIES_COLLECTION}/${rif2Key}`), false);
});

test('Merchant RIF resubmission: resets verified to pending, clears approval fields, blocks duplicate RIF, writes audit', async () => {
  const db = new TransactionalMemoryDb();
  const rifA = makeValidRif('J', '42000111');
  const rifB = makeValidRif('J', '42000222');
  const rifOther = makeValidRif('J', '42000999');

  const otherKey = deriveIdentityHmacKey(normalizeIdentityDocument('RIF', rifOther), TEST_HMAC_SECRET);
  db.store.set(`${IDENTITIES_COLLECTION}/${otherKey}`, { estado: 'activa', uid: 'other_merchant' });

  db.store.set('comercios_alexpress/merchant_resub_1', {
    uid: 'merchant_resub_1',
    slug: 'tienda-resub',
    tipo_documento: 'RIF',
    rif_cedula: rifA,
    fiscal_estado: 'verified',
    seniat_status: 'verified',
    fiscal_fecha_verificacion: 'SERVER_TS_OLD',
    fiscal_verificado_por_uid: 'admin_1',
  });
  db.store.set('tiendas_publicas/tienda-resub', {
    tipo_documento: 'RIF',
    fiscal_estado: 'verified',
    seniat_status: 'verified',
  });

  // Trying to steal another merchant's RIF fails with 409
  await assert.rejects(
    executeMerchantResubmitRifTransaction({
      merchantUid: 'merchant_resub_1',
      newDocType: 'RIF',
      newDocNumber: rifOther,
      identityHmacSecret: TEST_HMAC_SECRET,
      db,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 409
  );
  assert.equal(db.store.get('comercios_alexpress/merchant_resub_1')?.fiscal_estado, 'verified');

  // Resubmitting valid new RIF resets state to pending & clears verification fields
  const res = await executeMerchantResubmitRifTransaction({
    merchantUid: 'merchant_resub_1',
    newDocType: 'RIF',
    newDocNumber: rifB,
    identityHmacSecret: TEST_HMAC_SECRET,
    db,
  });
  assert.equal(res.ok, true);
  assert.equal(res.fiscalStatus, 'pending');
  const m = db.store.get('comercios_alexpress/merchant_resub_1');
  assert.equal(m?.rif_cedula, rifB);
  assert.equal(m?.fiscal_estado, 'pending');
  assert.equal(m?.seniat_status, 'pending');
  assert.equal(m?.fiscal_fecha_verificacion, null);
  assert.equal(m?.fiscal_verificado_por_uid, null);
  assert.equal(db.store.get('tiendas_publicas/tienda-resub')?.fiscal_estado, 'pending');
  const rifBKey = deriveIdentityHmacKey(normalizeIdentityDocument('RIF', rifB), TEST_HMAC_SECRET);
  assert.equal(db.store.get(`${IDENTITIES_COLLECTION}/${rifBKey}`)?.uid, 'merchant_resub_1');
  const audit = db.store.get(`auditoria_fiscal_rif/${res.auditId}`);
  assert.equal(audit?.accion, 'merchant_rif_resubmitted');
  assert.equal(audit?.estado_anterior, 'verified');
  assert.equal(audit?.estado_nuevo, 'pending');
  assert.equal(audit?.verificacion_oficial, false);
});

// =========================================================================
// 3c. LEGACY IDENTITY RECONCILIATION PLANNER (DRY-RUN)
// =========================================================================

test('Legacy identity reconciliation planner: detects cross-role duplicates, rep cédula, invalid docs, preserves active records without picking winners', () => {
  const rifValid = makeValidRif('J', '43000111');
  const existingKey = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-19000001'), TEST_HMAC_SECRET);

  const plan = (planLegacyIdentityReconciliation as unknown as (args: {
    hmacSecret: string;
    buyers: Array<{ uid: string; cedula: string }>;
    merchants: Array<{ uid: string; tipo_documento: string; rif_cedula: string; cedula_representante?: string }>;
    existingIdentities: Array<{ id: string; estado: string; uid: string; tipo_cuenta: string }>;
  }) => {
    summary: {
      buyersScanned: number;
      merchantsScanned: number;
      existingIdentitiesScanned: number;
      toCreateCount: number;
      alreadySyncedCount: number;
      conflictsCount: number;
      invalidRecordsCount: number;
    };
    conflicts: Array<{
      identityKeyPrefix: string;
      reason: string;
      docMasked: string;
      docType: string;
      accounts: Array<{ sourceType: string; uid: string; role: string }>;
      existingState: string | null;
    }>;
  })({
    hmacSecret: TEST_HMAC_SECRET,
    buyers: [
      { uid: 'b1', cedula: 'V-19000001' }, // already registered in identidades_registradas
      { uid: 'b2', cedula: 'v.19.000.002' }, // conflict with merchant m2
      { uid: 'b3', cedula: 'BAD-DOC' }, // invalid
    ],
    merchants: [
      { uid: 'm1', tipo_documento: 'RIF', rif_cedula: rifValid, cedula_representante: 'V-19000003' },
      { uid: 'm2', tipo_documento: 'CEDULA', rif_cedula: 'V 19000002' }, // conflict with b2
    ],
    existingIdentities: [
      { id: existingKey, estado: 'activa', uid: 'b1', tipo_cuenta: 'comprador' },
    ],
  });

  assert.equal(plan.summary.conflictsCount, 1);
  assert.equal(plan.summary.invalidRecordsCount, 1);
  assert.equal(plan.summary.alreadySyncedCount, 1);
  assert.equal(plan.summary.toCreateCount, 2); // m1 RIF + m1 cedula_representante
  assert.equal(plan.conflicts[0].accounts.length, 2);
  assert.equal('winner' in plan.conflicts[0], false, 'Planner must NEVER auto-pick a winner');
});

test('Representative cédula: missing or invalid value on RIF merchant signup rejected BEFORE Turnstile, Auth, and reservation', async () => {
  const db = new TransactionalMemoryDb();
  const auth = new MemoryAuth();
  let turnstileCalls = 0;
  const spyFetch = (async () => {
    turnstileCalls += 1;
    return new Response(
      JSON.stringify({ success: true, action: 'signup_merchant', hostname: 'strangeworldsh.github.io' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const rif = makeValidRif('J', '44000111');
  const deps = {
    turnstileSecret: TEST_TURNSTILE_SECRET,
    allowedHostnames: TEST_ALLOWED_HOSTS,
    isProduction: true,
    identityHmacSecret: TEST_HMAC_SECRET,
    adminConfigured: true,
    db,
    auth,
    fetchFn: spyFetch,
    replayStore: new InMemoryTurnstileReplayCache(),
  };

  for (const badRep of [undefined, '', '   ']) {
    const res = await executeSecureAccountRegistration(
      makeMerchantInput({ docType: 'RIF', docNumber: rif, representativeCedula: badRep }),
      deps
    );
    assert.equal(res.httpStatus, 400);
    assert.equal(res.body.code, 'representative_document_required');
  }

  for (const badFmt of ['123', 'J-12345678-9', 'ABCDE', 'V-12']) {
    const res = await executeSecureAccountRegistration(
      makeMerchantInput({ docType: 'RIF', docNumber: rif, representativeCedula: badFmt }),
      deps
    );
    assert.equal(res.httpStatus, 400);
    assert.equal(res.body.code, 'invalid_representative_document');
  }

  assert.equal(turnstileCalls, 0, 'Validation must fail BEFORE calling Cloudflare Turnstile');
  assert.equal(auth.createCalls, 0, 'Zero Auth users created');
  assert.equal(db.store.size, 0, 'Zero Firestore records written');
});

test('Reconciliation backup verification & provenance: enforces mandatory checksums, duplicate ID rejection, export manifest provenance, and CLI --apply guards', () => {
  const verify = verifyReconciliationBackup as unknown as (args: {
    backupFilePath: string;
    rawContent: string | null | undefined;
    rawManifestContent?: string | null | undefined;
    expectedProjectId: string;
    expectedDatabaseId: string;
  }) => {
    ok: boolean;
    errors: string[];
    fileSha256?: string;
    collectionsSha256?: string;
    byteLength?: number;
    projectId?: string;
    databaseId?: string;
    createdAt?: string;
    exportedAt?: string;
    verifiedAt?: string;
    exportSource?: string;
    backupFileName?: string;
    collectionCounts?: Record<string, number>;
    provenanceVerified: boolean;
    provenanceVerifiedBy: string;
    cryptographicOriginSignature: boolean;
  };
  const sha = computeCanonicalCollectionsSha256 as unknown as (c: Record<string, unknown>) => string;
  const makeExportManifest = buildBackupExportManifest as unknown as (args: {
    projectId: string;
    databaseId: string;
    exportedAt: string;
    exportSource: string;
    rawBackupContent: string;
    collections: Record<string, unknown>;
  }) => Record<string, unknown>;
  const buildManifest = buildReconciliationManifest as unknown as (args: Record<string, unknown>) => {
    manifestVersion: number;
    mode: string;
    dryRun: boolean;
    projectId: string;
    databaseId: string;
    exportedAt: string;
    verifiedAt: string;
    backupFileSha256: string;
    collectionsSha256: string;
    collectionCounts: Record<string, number>;
    validationResult: {
      ok: boolean;
      provenanceVerified: boolean;
      provenanceVerifiedBy: string;
      exportSource: string;
      cryptographicOriginSignature: boolean;
    };
    backup: { fileSha256: string; collectionsSha256: string; collectionCounts: Record<string, number> };
    reconciliationSummary: { toCreateCount: number; conflictsUnresolved: number };
  };

  const expectedProjectId = 'marketplaceomnicanal';
  const expectedDatabaseId = 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702';
  const exportedAt = '2026-12-22T00:00:00.000Z';
  const goodCollections = {
    compradores_alexpress: [{ uid: 'b1', cedula: 'V-19000001' }],
    comercios_alexpress: [{ uid: 'm1', tipo_documento: 'RIF', rif_cedula: makeValidRif('J', '43000222'), cedula_representante: 'V-19000002' }],
    identidades_registradas: [],
  };
  const goodSha = sha(goodCollections);
  const validRaw = JSON.stringify({
    projectId: expectedProjectId,
    databaseId: expectedDatabaseId,
    createdAt: exportedAt,
    collectionsSha256: goodSha,
    checksumSha256: goodSha,
    collections: goodCollections,
  });
  const validManifestObj = makeExportManifest({
    projectId: expectedProjectId,
    databaseId: expectedDatabaseId,
    exportedAt,
    exportSource: 'firestore_admin_export',
    rawBackupContent: validRaw,
    collections: goodCollections,
  });
  const validManifestRaw = JSON.stringify(validManifestObj);

  // 1. Missing/unreadable
  assert.equal(verify({ backupFilePath: 'x.json', rawContent: undefined, rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  // 2. Empty & whitespace-only
  assert.equal(verify({ backupFilePath: 'empty.json', rawContent: '', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  assert.equal(verify({ backupFilePath: 'ws.json', rawContent: '   \n\t ', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  // 3. Corrupt JSON & non-object root
  assert.equal(verify({ backupFilePath: 'bad.json', rawContent: '{corrupt', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  assert.equal(verify({ backupFilePath: 'arr.json', rawContent: '[]', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  // 4. Wrong project
  assert.equal(
    verify({
      backupFilePath: 'proj.json',
      rawContent: JSON.stringify({ projectId: 'other-project', databaseId: expectedDatabaseId, createdAt: exportedAt, collectionsSha256: goodSha, collections: goodCollections }),
      rawManifestContent: validManifestRaw,
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  // 5. Wrong database
  assert.equal(
    verify({
      backupFilePath: 'db.json',
      rawContent: JSON.stringify({ projectId: expectedProjectId, databaseId: '(default)', createdAt: exportedAt, collectionsSha256: goodSha, collections: goodCollections }),
      rawManifestContent: validManifestRaw,
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  // 6. Missing collections / malformed collections / malformed record
  assert.equal(
    verify({
      backupFilePath: 'inc.json',
      rawContent: JSON.stringify({ projectId: expectedProjectId, databaseId: expectedDatabaseId, createdAt: exportedAt, collectionsSha256: goodSha, collections: { compradores_alexpress: [] } }),
      rawManifestContent: validManifestRaw,
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  assert.equal(
    verify({
      backupFilePath: 'malformed-col.json',
      rawContent: JSON.stringify({ projectId: expectedProjectId, databaseId: expectedDatabaseId, createdAt: exportedAt, collectionsSha256: goodSha, collections: { ...goodCollections, compradores_alexpress: 'not-an-array' } }),
      rawManifestContent: validManifestRaw,
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  assert.equal(
    verify({
      backupFilePath: 'badrec.json',
      rawContent: JSON.stringify({
        projectId: expectedProjectId,
        databaseId: expectedDatabaseId,
        createdAt: exportedAt,
        collectionsSha256: goodSha,
        collections: { ...goodCollections, compradores_alexpress: [{ cedula: 'V-19000001' }] },
      }),
      rawManifestContent: validManifestRaw,
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  // 7. Duplicate document IDs inside collection MUST be rejected
  const dupCollections = {
    ...goodCollections,
    compradores_alexpress: [
      { uid: 'b_dup', cedula: 'V-19000001' },
      { uid: 'b_dup', cedula: 'V-19000099' },
    ],
  };
  const dupSha = sha(dupCollections);
  const dupRaw = JSON.stringify({
    projectId: expectedProjectId,
    databaseId: expectedDatabaseId,
    createdAt: exportedAt,
    collectionsSha256: dupSha,
    collections: dupCollections,
  });
  const dupManifestRaw = JSON.stringify(
    makeExportManifest({
      projectId: expectedProjectId,
      databaseId: expectedDatabaseId,
      exportedAt,
      exportSource: 'firestore_admin_export',
      rawBackupContent: dupRaw,
      collections: dupCollections,
    })
  );
  const dupRes = verify({ backupFilePath: 'dup.json', rawContent: dupRaw, rawManifestContent: dupManifestRaw, expectedProjectId, expectedDatabaseId });
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.errors.some((e) => e.includes('duplicado')));

  // 8. Missing mandatory collectionsSha256 MUST be rejected
  const noChecksumRaw = JSON.stringify({
    projectId: expectedProjectId,
    databaseId: expectedDatabaseId,
    createdAt: exportedAt,
    collections: goodCollections,
  });
  const noChecksumRes = verify({
    backupFilePath: 'nochecksum.json',
    rawContent: noChecksumRaw,
    rawManifestContent: JSON.stringify(
      makeExportManifest({
        projectId: expectedProjectId,
        databaseId: expectedDatabaseId,
        exportedAt,
        exportSource: 'firestore_admin_export',
        rawBackupContent: noChecksumRaw,
        collections: goodCollections,
      })
    ),
    expectedProjectId,
    expectedDatabaseId,
  });
  assert.equal(noChecksumRes.ok, false);
  assert.ok(noChecksumRes.errors.some((e) => e.includes('collectionsSha256')));

  // 9. Wrong / malformed collectionsSha256 & tampered checksumSha256
  assert.equal(
    verify({
      backupFilePath: 'bad-sha.json',
      rawContent: JSON.stringify({ projectId: expectedProjectId, databaseId: expectedDatabaseId, createdAt: exportedAt, collectionsSha256: '0'.repeat(64), collections: goodCollections }),
      rawManifestContent: validManifestRaw,
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  assert.equal(
    verify({
      backupFilePath: 'tampered-checksum.json',
      rawContent: JSON.stringify({ projectId: expectedProjectId, databaseId: expectedDatabaseId, createdAt: exportedAt, collectionsSha256: goodSha, checksumSha256: 'f'.repeat(64), collections: goodCollections }),
      rawManifestContent: validManifestRaw,
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );

  // 10. Valid backup WITHOUT manifest (undemonstrable provenance) MUST be rejected
  const noManifestRes = verify({ backupFilePath: '/tmp/backup-ok.json', rawContent: validRaw, rawManifestContent: undefined, expectedProjectId, expectedDatabaseId });
  assert.equal(noManifestRes.ok, false);
  assert.equal(noManifestRes.provenanceVerified, false);
  assert.equal(noManifestRes.cryptographicOriginSignature, false);

  // 11. Altered manifest (tampered hash / unauthorized exportSource / mismatched count / corrupt JSON)
  assert.equal(
    verify({
      backupFilePath: '/tmp/backup-ok.json',
      rawContent: validRaw,
      rawManifestContent: JSON.stringify({ ...validManifestObj, backupFileSha256: 'a'.repeat(64) }),
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  assert.equal(
    verify({
      backupFilePath: '/tmp/backup-ok.json',
      rawContent: validRaw,
      rawManifestContent: JSON.stringify({ ...validManifestObj, exportSource: 'manual_laptop_copy' }),
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  assert.equal(
    verify({
      backupFilePath: '/tmp/backup-ok.json',
      rawContent: validRaw,
      rawManifestContent: JSON.stringify({ ...validManifestObj, collectionCounts: { ...goodCollections, compradores_alexpress: 99 } }),
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );
  assert.equal(
    verify({
      backupFilePath: '/tmp/backup-ok.json',
      rawContent: validRaw,
      rawManifestContent: '{not-json',
      expectedProjectId,
      expectedDatabaseId,
    }).ok,
    false
  );

  // 12. Valid backup + valid manifest succeeds, honestly reports cryptographicOriginSignature: false
  const ok = verify({ backupFilePath: '/tmp/backup-ok.json', rawContent: validRaw, rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId });
  assert.equal(ok.ok, true);
  assert.equal(ok.provenanceVerified, true);
  assert.equal(ok.provenanceVerifiedBy, 'export_manifest_checksum');
  assert.equal(ok.cryptographicOriginSignature, false);
  assert.equal(ok.collectionsSha256, goodSha);
  assert.match(ok.fileSha256 || '', /^[a-f0-9]{64}$/);
  assert.equal(ok.collectionCounts?.compradores_alexpress, 1);

  const manifest = buildManifest({
    backupVerification: ok,
    planSummary: { buyersScanned: 1, merchantsScanned: 1, existingIdentitiesScanned: 0, toCreateCount: 3, alreadySyncedCount: 0, conflictsCount: 0, invalidRecordsCount: 0 },
    conflictsCount: 0,
    invalidRecordsCount: 0,
    dryRun: true,
  });
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.mode, 'dry-run');
  assert.equal(manifest.dryRun, true);
  assert.equal(manifest.projectId, expectedProjectId);
  assert.equal(manifest.databaseId, expectedDatabaseId);
  assert.equal(manifest.exportedAt, exportedAt);
  assert.ok(manifest.verifiedAt);
  assert.equal(manifest.backupFileSha256, ok.fileSha256);
  assert.equal(manifest.collectionsSha256, goodSha);
  assert.equal(manifest.validationResult.ok, true);
  assert.equal(manifest.validationResult.provenanceVerified, true);
  assert.equal(manifest.validationResult.cryptographicOriginSignature, false);
  assert.equal(manifest.reconciliationSummary.toCreateCount, 3);

  // 13. CLI --apply guard: refuses execution when --apply-confirmed or --backup-manifest is missing
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alexpressve-reconcile-test-'));
  const tmpBackup = path.join(tmpDir, 'backup.json');
  const tmpManifest = path.join(tmpDir, 'backup.manifest.json');
  try {
    fs.writeFileSync(tmpBackup, validRaw, 'utf8');
    fs.writeFileSync(tmpManifest, validManifestRaw, 'utf8');

    const baseEnv = { ...process.env, IDENTITY_HMAC_SECRET: TEST_HMAC_SECRET };
    const cliInvocations = [
      ['--apply'],
      ['--apply', '--backup-confirmed', `--backup-file=${tmpBackup}`],
      ['--apply', '--backup-confirmed', '--apply-confirmed', `--backup-file=${tmpBackup}`],
      ['--apply', '--backup-confirmed', '--apply-confirmed', `--backup-file=${tmpBackup}`, '--backup-manifest=/nonexistent/manifest.json'],
    ];
    for (const args of cliInvocations) {
      assert.throws(() => {
        execFileSync('node', ['scripts/reconcile-identities.mjs', ...args], {
          env: baseEnv,
          stdio: 'pipe',
        });
      }, `CLI ${args.join(' ')} MUST fail closed`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =========================================================================
// 4. FIRESTORE RULES & CODEBASE INVARIANTS
// =========================================================================

test('Rules & source invariants: backend-only signup, locked internal collections, immutable docs, identical console.txt', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleTxt = fs.readFileSync('console.txt', 'utf8');
  assert.equal(rules, consoleTxt, 'firestore.rules and console.txt must match byte-for-byte');

  for (const col of ['identidades_registradas', 'turnstile_tokens_usados']) {
    const m = rules.match(new RegExp(`match \\/${col}\\/\\{[^}]+\\}\\s*\\{[^}]*allow read, write: if false;`));
    assert.ok(m, `${col} must deny all client read/write`);
  }

  for (const col of ['auditoria_identidades', 'auditoria_fiscal_rif']) {
    const m = rules.match(new RegExp(`match \\/${col}\\/\\{[^}]+\\}\\s*\\{[\\s\\S]*?allow create, update, delete: if false;`));
    assert.ok(m, `${col} must be immutable to clients`);
  }

  assert.match(rules, /match \/compradores_alexpress\/\{buyerId\}[\s\S]*?allow create: if false;/);
  assert.match(rules, /match \/comercios_alexpress\/\{merchantId\}[\s\S]*?allow create: if false;/);
  assert.match(rules, /match \/tiendas_publicas\/\{slug\}[\s\S]*?allow create: if false;/);
  assert.match(rules, /incoming\(\)\.cedula == existing\(\)\.cedula/);
  assert.match(rules, /incoming\(\)\.get\('rif_cedula', ''\) == existing\(\)\.get\('rif_cedula', ''\)/);
  assert.match(rules, /incoming\(\)\.get\('cedula_representante', ''\) == existing\(\)\.get\('cedula_representante', ''\)/);
  assert.match(rules, /incoming\(\)\.get\('seniat_status', ''\) == existing\(\)\.get\('seniat_status', ''\)/);
  assert.match(rules, /incoming\(\)\.get\('fiscal_estado', ''\) == existing\(\)\.get\('fiscal_estado', ''\)/);
  assert.match(rules, /'correction_required'/);

  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.equal(/['"`]\/api\/seniat\/verify['"`]/.test(apiCode), false, 'src/lib/api.ts must NOT call /api/seniat/verify');
  const upgradeStart = apiCode.indexOf('export async function upgradeMerchantToRif');
  const upgradeEnd = apiCode.indexOf('} catch (err)', upgradeStart);
  const upgradeBlock = apiCode.slice(upgradeStart, upgradeEnd);
  assert.equal(upgradeBlock.includes('resubmitMerchantRif('), true, 'upgradeMerchantToRif must route via backend resubmitMerchantRif');
  assert.equal(upgradeBlock.includes('writeBatch('), false, 'upgradeMerchantToRif must NOT mutate rif_cedula/seniat_status directly from client');
  const regBuyerBlock = apiCode.slice(apiCode.indexOf('export async function registerBuyer'));
  const regBuyerEnd = regBuyerBlock.indexOf('export async function loginBuyer');
  assert.equal(
    regBuyerBlock.slice(0, regBuyerEnd).includes('createUserWithEmailAndPassword'),
    false,
    'registerBuyer must NOT fall back to client-side createUserWithEmailAndPassword'
  );
  assert.equal(regBuyerBlock.slice(0, regBuyerEnd).includes("'/api/auth/register-buyer'"), true);

  const regMerchantBlock = apiCode.slice(apiCode.indexOf('export async function registerMerchant'));
  const regMerchantEnd = regMerchantBlock.indexOf('export async function loginMerchant');
  assert.equal(
    regMerchantBlock.slice(0, regMerchantEnd).includes('createUserWithEmailAndPassword'),
    false,
    'registerMerchant must NOT fall back to client-side createUserWithEmailAndPassword'
  );
  assert.equal(regMerchantBlock.slice(0, regMerchantEnd).includes("'/api/auth/register-merchant'"), true);

  const serverCode = fs.readFileSync('server.ts', 'utf8');
  assert.equal(serverCode.includes('function verifyDocumentWithSeniat'), false, 'server.ts must NOT define verifyDocumentWithSeniat');
  assert.equal(/app\.(get|post|put|patch|delete)\(\s*['"`]\/api\/seniat\/verify['"`]/.test(serverCode), false, 'server.ts must NOT expose /api/seniat/verify');
  assert.equal(serverCode.includes('executeAdminReviewRifTransaction'), true);
  assert.equal(serverCode.includes('executeMerchantResubmitRifTransaction'), true);
  assert.equal(serverCode.includes("'/api/auth/register-buyer'"), true);
  assert.equal(serverCode.includes("'/api/auth/register-merchant'"), true);
  assert.equal(serverCode.includes("'/api/admin/identities/release'"), true);
  assert.equal(serverCode.includes("'/api/fiscal/merchant/resubmit-rif'"), true);
  assert.equal(serverCode.includes("'/api/fiscal/admin/history/:merchantUid'"), true);
  assert.equal(serverCode.includes('Firebase Admin SDK no está configurado'), true);
});
