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
  MANUAL_RIF_ACTION_TO_STATUS,
  computeSeniatCheckDigit,
  executeAdminReviewRifTransaction,
  resolveVerifiedAdminFromClaims,
  type AdminAuthorizer,
} from '../server/fiscal.ts';
import { InMemoryTurnstileReplayCache, type TurnstileReplayStore } from '../server/turnstile.ts';
import {
  buildBackupExportManifest,
  buildReconciliationManifest,
  computeCanonicalCollectionsSha256,
  executeGuardedReconciliationWrite,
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

const TEST_BOOTSTRAP_ADMIN_EMAIL = 'bootstrap-admin@alexpressve.example';

function makeTokenAuthorizer(
  tokenMap: Record<
    string,
    {
      uid?: string;
      email?: string;
      emailVerified?: boolean;
      admin?: unknown;
      isFirestoreSuperAdmin?: boolean;
      actorRole?: string;
      isAdmin?: boolean;
    } | null
  >
): AdminAuthorizer {
  return async (idToken: string) => {
    if (!Object.prototype.hasOwnProperty.call(tokenMap, idToken) || !tokenMap[idToken]) {
      return { ok: false, httpStatus: 401, reason: 'Token de Firebase inválido, expirado o revocado.' };
    }
    const claims = tokenMap[idToken]!;
    return resolveVerifiedAdminFromClaims({
      claims: {
        uid: claims.uid,
        email: claims.email,
        emailVerified: claims.emailVerified,
        admin: claims.admin,
      },
      bootstrapSuperAdminEmail: TEST_BOOTSTRAP_ADMIN_EMAIL,
      isFirestoreSuperAdmin: Boolean(claims.isFirestoreSuperAdmin),
      authorizedSuperAdminUids: {
        [TEST_BOOTSTRAP_ADMIN_EMAIL]: 'super_1',
      },
    });
  };
}

test('RIF review persistence: verifies admin via token+authorizer, rejects spoofed/invalid/unverified tokens, enforces docType=RIF, mandatory action, evidence, and writes immutable audit', async () => {
  const db = new TransactionalMemoryDb();
  const merchantUid = 'merchant_fiscal_1';
  const cedulaMerchantUid = 'merchant_cedula_only';
  const validRif = makeValidRif('J', '40123456');
  const otherRif = makeValidRif('J', '40999999');
  db.store.set(`comercios_alexpress/${merchantUid}`, {
    uid: merchantUid,
    tipo_documento: 'RIF',
    rif_cedula: validRif,
    fiscal_estado: 'pending',
    seniat_status: 'valid_format_seniat_unreachable',
  });
  db.store.set(`comercios_alexpress/${cedulaMerchantUid}`, {
    uid: cedulaMerchantUid,
    tipo_documento: 'CEDULA',
    rif_cedula: 'V-19123456',
    fiscal_estado: 'pending',
    seniat_status: 'pending',
  });

  const authorizeAdmin = makeTokenAuthorizer({
    tok_admin_claim: { uid: 'admin_1', email: 'admin@alexpressve.example', emailVerified: true, admin: true },
    tok_bootstrap_super: {
      uid: 'super_1',
      email: TEST_BOOTSTRAP_ADMIN_EMAIL,
      emailVerified: true,
      admin: false,
    },
    tok_bootstrap_unverified: {
      uid: 'spoof_bootstrap',
      email: TEST_BOOTSTRAP_ADMIN_EMAIL,
      emailVerified: false,
      admin: false,
    },
    tok_normal_user: {
      uid: 'buyer_spoof_1',
      email: 'buyer@example.com',
      emailVerified: true,
      admin: false,
      // Even if extra spoofed fields appear on an untrusted object, resolveVerifiedAdminFromClaims MUST ignore them
      actorRole: 'super_admin',
      isAdmin: true,
    },
    tok_missing_uid: { uid: '', email: 'x@example.com', emailVerified: true, admin: true },
    tok_revoked: null,
  });

  // 1. Missing/empty token -> 401
  for (const emptyTok of ['', '   ']) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        idToken: emptyTok,
        authorizeAdmin,
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: 'seniat_portal_manual',
        manualReviewConfirmed: true,
        reference: 'SENIAT-MANUAL-EMPTY',
        auditId: 'audit_fail_empty_tok',
        db,
      }),
      (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 401
    );
  }

  // 2. Invalid / revoked token -> 401
  for (const badTok of ['tok_forged_unknown', 'tok_revoked']) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        idToken: badTok,
        authorizeAdmin,
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: 'seniat_portal_manual',
        manualReviewConfirmed: true,
        reference: 'SENIAT-MANUAL-BADTOK',
        auditId: `audit_fail_${badTok}`,
        db,
      }),
      (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 401
    );
  }

  // 3. Manipulated/missing UID in verified claims -> 401
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_missing_uid',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      manualReviewConfirmed: true,
      reference: 'SENIAT-MANUAL-NOUID',
      auditId: 'audit_fail_missing_uid',
      db,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 401
  );

  // 4. Normal user (admin: false) and unverified bootstrap email -> 403
  for (const unauthTok of ['tok_normal_user', 'tok_bootstrap_unverified']) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        idToken: unauthTok,
        authorizeAdmin,
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: 'seniat_portal_manual',
        manualReviewConfirmed: true,
        reference: 'SENIAT-MANUAL-SPOOF',
        auditId: `audit_fail_${unauthTok}`,
        db,
      }),
      (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 403
    );
  }

  // 5. Caller attempting to inject legacy raw actorRole/actorUid MUST have no effect on resolveVerifiedAdminFromClaims
  const spoofAttempt = resolveVerifiedAdminFromClaims({
    claims: {
      uid: 'buyer_2',
      email: 'buyer2@example.com',
      emailVerified: true,
      admin: 'true', // string instead of strict boolean true
    },
    bootstrapSuperAdminEmail: TEST_BOOTSTRAP_ADMIN_EMAIL,
    isFirestoreSuperAdmin: true, // MUST NOT grant admin without custom claim or verified bootstrap email
  });
  assert.equal(spoofAttempt.ok, false);
  assert.equal(spoofAttempt.httpStatus, 403);

  // 6. docType must be strictly 'RIF' (rejects 'CEDULA', '', undefined) and stored merchant tipo_documento must not be 'CEDULA'
  for (const badDocType of ['CEDULA', '', undefined]) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        idToken: 'tok_admin_claim',
        authorizeAdmin,
        merchantUid,
        rifNormalized: validRif,
        docType: badDocType as 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: 'admin_manual_review',
        manualReviewConfirmed: true,
        reference: 'REF-BAD-DOCTYPE',
        auditId: `audit_fail_doctype_${String(badDocType)}`,
        db,
      }),
      (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 400
    );
  }
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid: cedulaMerchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'mark_manual_review',
      newStatus: 'manual_review',
      source: 'admin_manual_review',
      notes: 'Intento de revisar comercio de tipo CEDULA por flujo RIF.',
      auditId: 'audit_fail_stored_cedula',
      db,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 400
  );

  // 7. Missing/disallowed action (NO silent default from newStatus) & incompatible action/newStatus
  assert.deepEqual(MANUAL_RIF_ACTION_TO_STATUS, {
    approve: 'verified',
    reject: 'rejected',
    request_correction: 'correction_required',
    mark_manual_review: 'manual_review',
  });
  for (const badCall of [
    { action: undefined as unknown as 'approve', newStatus: 'pending' as const },
    { action: 'auto_approve' as unknown as 'approve', newStatus: 'verified' as const },
    { action: 'approve' as const, newStatus: 'rejected' as const },
    { action: 'mark_manual_review' as const, newStatus: 'pending' as const },
  ]) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        idToken: 'tok_admin_claim',
        authorizeAdmin,
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: badCall.action,
        newStatus: badCall.newStatus,
        source: 'admin_manual_review',
        manualReviewConfirmed: true,
        reference: 'REF-ACTION-STRICT',
        notes: 'Validación estricta de acción.',
        auditId: `audit_fail_action_${String(badCall.action)}`,
        db,
      })
    );
  }

  // 8. Missing evidence / math_check / doc mismatch / omitted or false manualReviewConfirmed / missing reject+correction reason
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      manualReviewConfirmed: true,
      reference: '',
      auditId: 'audit_fail_ev',
      db,
    })
  );
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'math_check',
      manualReviewConfirmed: true,
      reference: 'MATH-12345',
      auditId: 'audit_fail_math',
      db,
    })
  );
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid,
      rifNormalized: otherRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      manualReviewConfirmed: true,
      reference: 'SENIAT-MANUAL-002',
      auditId: 'audit_fail_mismatch',
      db,
    })
  );
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      reference: 'MANUAL-REF-OMITTED',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_confirm_omitted',
      db,
    })
  );
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: false,
      reference: 'MANUAL-REF-001',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_confirm',
      db,
    })
  );
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'reject',
      newStatus: 'rejected',
      source: 'admin_manual_review',
      notes: '',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_reject_reason',
      db,
    })
  );
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'request_correction',
      newStatus: 'correction_required',
      source: 'admin_manual_review',
      notes: '',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_fail_corr_reason',
      db,
    })
  );

  // 9. Valid admin manual review (custom claim) persists both docs atomically with officialVerification = false
  const ok = await executeAdminReviewRifTransaction({
    idToken: 'tok_admin_claim',
    authorizeAdmin,
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'approve',
    newStatus: 'verified',
    source: 'admin_manual_review',
    manualReviewConfirmed: true,
    reference: 'EXP-MANUAL-2026-0099',
    evidenceSummary: 'Constancia de RIF revisada manualmente por equipo AlExpressVE.',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_ok_1',
    db,
  });
  assert.equal(ok.officialVerification, false);
  assert.equal(ok.action, 'approve');
  assert.equal(ok.previousStatus, 'pending');
  assert.equal(ok.newStatus, 'verified');
  assert.equal(ok.adminUid, 'admin_1');
  assert.equal(ok.adminRole, 'admin');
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
  assert.equal(auditDoc?.admin_email, 'admin@alexpressve.example');
  assert.equal(auditDoc?.admin_rol, 'admin');
  assert.equal(auditDoc?.admin_verificado_por, 'firebase_id_token_custom_claim');
  assert.equal(auditDoc?.estado_nuevo, 'verified');
  assert.equal(auditDoc?.accion, 'approve');
  assert.match(String(auditDoc?.rif_protegido), /^hmac:[a-f0-9]{24}$/);

  // 10. request_correction, mark_manual_review, reject, and bootstrap super_admin approve
  const corr = await executeAdminReviewRifTransaction({
    idToken: 'tok_admin_claim',
    authorizeAdmin,
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'request_correction',
    newStatus: 'correction_required',
    source: 'admin_manual_review',
    notes: 'La imagen del documento está borrosa, por favor reenvía.',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_corr_1',
    db,
  });
  assert.equal(corr.newStatus, 'correction_required');
  assert.equal(db.store.get(`comercios_alexpress/${merchantUid}`)?.fiscal_estado, 'correction_required');

  const mark = await executeAdminReviewRifTransaction({
    idToken: 'tok_admin_claim',
    authorizeAdmin,
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'mark_manual_review',
    newStatus: 'manual_review',
    source: 'admin_manual_review',
    notes: 'Pendiente de segunda verificación por supervisor.',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_mark_1',
    db,
  });
  assert.equal(mark.newStatus, 'manual_review');
  assert.equal(db.store.get(`comercios_alexpress/${merchantUid}`)?.fiscal_estado, 'manual_review');

  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin_claim',
      authorizeAdmin,
      merchantUid: 'missing_merchant',
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'reject',
      newStatus: 'rejected',
      source: 'admin_manual_review',
      notes: 'Comercio no localizado.',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_404',
      db,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 404
  );

  const rej = await executeAdminReviewRifTransaction({
    idToken: 'tok_admin_claim',
    authorizeAdmin,
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'reject',
    newStatus: 'rejected',
    source: 'seniat_portal_manual',
    notes: 'Documento RIF vencido o no coincide con razón social.',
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

  const portalOk = await executeAdminReviewRifTransaction({
    idToken: 'tok_bootstrap_super',
    authorizeAdmin,
    merchantUid,
    rifNormalized: validRif,
    docType: 'RIF',
    action: 'approve',
    newStatus: 'verified',
    source: 'seniat_portal_manual',
    manualReviewConfirmed: true,
    reference: 'PORTAL-MANUAL-2026-88',
    identityHmacSecret: TEST_HMAC_SECRET,
    auditId: 'audit_portal_ok_1',
    db,
  });
  assert.equal(portalOk.newStatus, 'verified');
  assert.equal(portalOk.source, 'seniat_portal_manual');
  assert.equal(portalOk.adminUid, 'super_1');
  assert.equal(portalOk.adminRole, 'super_admin');
  assert.equal(portalOk.officialVerification, false);
  const portalAudit = db.store.get('auditoria_fiscal_rif/audit_portal_ok_1');
  assert.equal(portalAudit?.admin_verificado_por, 'firebase_id_token_bootstrap_email');
});

test('RIF review internal source & confirmation enforcement: blocks automatic/unknown/empty/forged sources, wrong-type confirmation, invalid authorizer context, action mismatch, and empty storedDoc', async () => {
  assert.deepEqual([...ALLOWED_MANUAL_RIF_SOURCES], ['admin_manual_review', 'seniat_portal_manual']);
  const db = new TransactionalMemoryDb();
  const merchantUid = 'merchant_src_guard';
  const emptyDocMerchantUid = 'merchant_empty_doc';
  const validRif = makeValidRif('J', '40555666');

  db.store.set(`comercios_alexpress/${merchantUid}`, {
    uid: merchantUid,
    tipo_documento: 'RIF',
    rif_cedula: validRif,
    fiscal_estado: 'pending',
    seniat_status: 'pending',
  });
  db.store.set(`comercios_alexpress/${emptyDocMerchantUid}`, {
    uid: emptyDocMerchantUid,
    tipo_documento: 'RIF',
    rif_cedula: '',
    fiscal_estado: 'pending',
    seniat_status: 'pending',
  });

  const authorizeAdmin = makeTokenAuthorizer({
    tok_admin: { uid: 'admin_1', email: 'admin@alexpressve.example', emailVerified: true, admin: true },
  });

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
        idToken: 'tok_admin',
        authorizeAdmin,
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: badSource as 'admin_manual_review',
        manualReviewConfirmed: true,
        reference: 'REF-SRC-TEST-01',
        identityHmacSecret: TEST_HMAC_SECRET,
        auditId: `audit_bad_src_${String(badSource)}`,
        db,
      }),
      `Source ${JSON.stringify(badSource)} MUST be rejected inside executeAdminReviewRifTransaction`
    );
  }

  for (const badConfirm of [undefined, false, 'true', 1, {}, []]) {
    await assert.rejects(
      executeAdminReviewRifTransaction({
        idToken: 'tok_admin',
        authorizeAdmin,
        merchantUid,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: 'admin_manual_review',
        manualReviewConfirmed: badConfirm as boolean,
        reference: 'REF-CONFIRM-TEST-01',
        identityHmacSecret: TEST_HMAC_SECRET,
        auditId: `audit_bad_confirm_${typeof badConfirm}`,
        db,
      }),
      `manualReviewConfirmed=${JSON.stringify(badConfirm)} MUST be rejected`
    );
  }

  // Malformed authorizer returning empty uid or unexpected verifiedBy MUST fail closed (403)
  const brokenAuthorizer: AdminAuthorizer = async () => ({
    ok: true,
    uid: '   ',
    role: 'admin',
    verifiedBy: 'firebase_id_token_custom_claim',
  });
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin',
      authorizeAdmin: brokenAuthorizer,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: true,
      reference: 'REF-ACTOR-01',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_empty_actor',
      db,
    }),
    (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 403
  );

  // Contradictory action vs newStatus MUST be rejected
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin',
      authorizeAdmin,
      merchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'reject',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: true,
      reference: 'REF-CONFLICT-01',
      notes: 'Intento de contradicción acción/estado.',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_action_mismatch',
      db,
    })
  );

  // Empty storedDoc on merchant MUST fail closed on approve
  await assert.rejects(
    executeAdminReviewRifTransaction({
      idToken: 'tok_admin',
      authorizeAdmin,
      merchantUid: emptyDocMerchantUid,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: true,
      reference: 'REF-EMPTY-DOC-01',
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: 'audit_empty_stored_doc',
      db,
    })
  );

  assert.equal(db.store.get(`comercios_alexpress/${merchantUid}`)?.fiscal_estado, 'pending');
  assert.equal(db.store.get(`comercios_alexpress/${emptyDocMerchantUid}`)?.fiscal_estado, 'pending');
});

test('RIF review strict stored tipo_documento enforcement: requires explicit RIF, rejects CEDULA/absent/undefined/null/empty/unknown/non-string with zero mutation or audit', async () => {
  const db = new TransactionalMemoryDb();
  const validRif = makeValidRif('J', '40777888');
  const authorizeAdmin = makeTokenAuthorizer({
    tok_admin: { uid: 'admin_strict_1', email: 'admin@alexpressve.example', emailVerified: true, admin: true },
  });

  // Positive cases: explicit 'RIF' and whitespace/lowercase normalized ' rif '
  const allowedCases: Array<{ id: string; data: Record<string, unknown> }> = [
    {
      id: 'merchant_explicit_rif',
      data: {
        uid: 'merchant_explicit_rif',
        tipo_documento: 'RIF',
        rif_cedula: validRif,
        fiscal_estado: 'pending',
        seniat_status: 'pending',
      },
    },
    {
      id: 'merchant_normalized_rif',
      data: {
        uid: 'merchant_normalized_rif',
        tipo_documento: '  rif  ',
        rif_cedula: validRif,
        fiscal_estado: 'pending',
        seniat_status: 'pending',
      },
    },
  ];
  for (const okCase of allowedCases) {
    db.store.set(`comercios_alexpress/${okCase.id}`, okCase.data);
    const res = await executeAdminReviewRifTransaction({
      idToken: 'tok_admin',
      authorizeAdmin,
      merchantUid: okCase.id,
      rifNormalized: validRif,
      docType: 'RIF',
      action: 'approve',
      newStatus: 'verified',
      source: 'admin_manual_review',
      manualReviewConfirmed: true,
      reference: `REF-OK-${okCase.id}`,
      identityHmacSecret: TEST_HMAC_SECRET,
      auditId: `audit_ok_${okCase.id}`,
      db,
    });
    assert.equal(res.newStatus, 'verified');
    assert.equal(res.officialVerification, false);
    assert.equal(db.store.get(`comercios_alexpress/${okCase.id}`)?.fiscal_estado, 'verified');
    assert.ok(db.store.has(`auditoria_fiscal_rif/audit_ok_${okCase.id}`));
  }

  // Rejected cases: client always attempts docType: 'RIF' and action: 'approve',
  // yet Firestore does NOT explicitly store tipo_documento === 'RIF'.
  const rejectedCases: Array<{ id: string; label: string; data: Record<string, unknown> }> = [
    {
      id: 'm_stored_cedula',
      label: 'CEDULA',
      data: { uid: 'm_stored_cedula', tipo_documento: 'CEDULA', rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_absent_field',
      label: 'missing field',
      data: { uid: 'm_absent_field', rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_undefined_field',
      label: 'undefined',
      data: { uid: 'm_undefined_field', tipo_documento: undefined, rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_null_field',
      label: 'null',
      data: { uid: 'm_null_field', tipo_documento: null, rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_empty_string',
      label: 'empty string',
      data: { uid: 'm_empty_string', tipo_documento: '', rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_whitespace_string',
      label: 'whitespace string',
      data: { uid: 'm_whitespace_string', tipo_documento: '   ', rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_unknown_string',
      label: 'unknown string (PASAPORTE)',
      data: { uid: 'm_unknown_string', tipo_documento: 'PASAPORTE', rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_non_string_number',
      label: 'number (123)',
      data: { uid: 'm_non_string_number', tipo_documento: 123, rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_non_string_bool',
      label: 'boolean (true)',
      data: { uid: 'm_non_string_bool', tipo_documento: true, rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_non_string_array',
      label: "array (['RIF'])",
      data: { uid: 'm_non_string_array', tipo_documento: ['RIF'], rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
    {
      id: 'm_non_string_object',
      label: 'object ({ toString: () => RIF })',
      data: { uid: 'm_non_string_object', tipo_documento: { value: 'RIF' }, rif_cedula: validRif, fiscal_estado: 'pending', seniat_status: 'pending' },
    },
  ];

  for (const tc of rejectedCases) {
    db.store.set(`comercios_alexpress/${tc.id}`, tc.data);
    const auditId = `audit_reject_${tc.id}`;
    await assert.rejects(
      executeAdminReviewRifTransaction({
        idToken: 'tok_admin',
        authorizeAdmin,
        merchantUid: tc.id,
        rifNormalized: validRif,
        docType: 'RIF',
        action: 'approve',
        newStatus: 'verified',
        source: 'admin_manual_review',
        manualReviewConfirmed: true,
        reference: `REF-REJECT-${tc.id}`,
        identityHmacSecret: TEST_HMAC_SECRET,
        auditId,
        db,
      }),
      (err: unknown) => (err as { httpStatus?: number })?.httpStatus === 400,
      `Expected HTTP 400 for stored tipo_documento=${tc.label}`
    );
    const storedAfter = db.store.get(`comercios_alexpress/${tc.id}`);
    assert.equal(storedAfter?.fiscal_estado, 'pending', `fiscal_estado must stay pending for ${tc.label}`);
    assert.equal(storedAfter?.seniat_status, 'pending', `seniat_status must stay pending for ${tc.label}`);
    assert.equal(storedAfter?.fiscal_verificado_por_uid, undefined, `must not record verifier uid for ${tc.label}`);
    assert.equal(db.store.has(`auditoria_fiscal_rif/${auditId}`), false, `must not create audit entry for ${tc.label}`);
  }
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

test('Reconciliation backup verification & authenticity separation: distinguishes integrity/manifest from origin authentication and hard-blocks CLI --apply', () => {
  const verify = verifyReconciliationBackup as unknown as (args: {
    backupFilePath: string;
    rawContent: string | null | undefined;
    rawManifestContent?: string | null | undefined;
    expectedProjectId: string;
    expectedDatabaseId: string;
  }) => {
    ok: boolean;
    integrityValid: boolean;
    manifestConsistent: boolean;
    originAuthenticated: boolean;
    cryptographicOriginSignature: boolean;
    originVerificationStatus: string;
    applyAllowed: boolean;
    applyBlockReason: string;
    errors: string[];
    warnings: string[];
    fileSha256?: string;
    collectionsSha256?: string;
    byteLength?: number;
    projectId?: string;
    databaseId?: string;
    createdAt?: string;
    exportedAt?: string;
    verifiedAt?: string;
    declaredExportSource?: string;
    backupFileName?: string;
    collectionCounts?: Record<string, number>;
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
    integrityCheck: { integrityValid: boolean; backupFileSha256: string; collectionsSha256: string };
    manifestConsistency: { manifestConsistent: boolean; declaredExportSource: string | null; declaredMetadataOnly: boolean };
    liveStateCheck: { checked: boolean; matched: boolean | null; globalAtomicSnapshotLock: boolean };
    originAuthentication: { originAuthenticated: boolean; cryptographicOriginSignature: boolean; status: string };
    applyAllowed: boolean;
    applyBlockReason: string;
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
  assert.equal(validManifestObj.originAuthenticated, false);
  assert.equal(validManifestObj.cryptographicOriginSignature, false);
  const validManifestRaw = JSON.stringify(validManifestObj);

  // 1-9. Structural integrity failures
  assert.equal(verify({ backupFilePath: 'x.json', rawContent: undefined, rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  assert.equal(verify({ backupFilePath: 'empty.json', rawContent: '', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  assert.equal(verify({ backupFilePath: 'ws.json', rawContent: '   \n\t ', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  assert.equal(verify({ backupFilePath: 'bad.json', rawContent: '{corrupt', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
  assert.equal(verify({ backupFilePath: 'arr.json', rawContent: '[]', rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId }).ok, false);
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

  // Duplicate document IDs inside collection MUST be rejected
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
  assert.equal(dupRes.integrityValid, false);
  assert.ok(dupRes.errors.some((e) => e.includes('duplicado')));

  // Missing mandatory collectionsSha256 MUST be rejected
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
  assert.equal(noChecksumRes.integrityValid, false);
  assert.ok(noChecksumRes.errors.some((e) => e.includes('collectionsSha256')));

  // Tampered hash / checksum / file modified after manifest generation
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
  const modifiedAfterManifest = `${validRaw} `;
  const modRes = verify({
    backupFilePath: '/tmp/backup-modified.json',
    rawContent: modifiedAfterManifest,
    rawManifestContent: validManifestRaw,
    expectedProjectId,
    expectedDatabaseId,
  });
  assert.equal(modRes.ok, false);
  assert.equal(modRes.integrityValid, true);
  assert.equal(modRes.manifestConsistent, false);

  // 10. Missing manifest rejected
  const noManifestRes = verify({ backupFilePath: '/tmp/backup-ok.json', rawContent: validRaw, rawManifestContent: undefined, expectedProjectId, expectedDatabaseId });
  assert.equal(noManifestRes.ok, false);
  assert.equal(noManifestRes.integrityValid, true);
  assert.equal(noManifestRes.manifestConsistent, false);
  assert.equal(noManifestRes.originAuthenticated, false);
  assert.equal(noManifestRes.cryptographicOriginSignature, false);
  assert.equal(noManifestRes.applyAllowed, false);

  // 11. Altered manifest (tampered hash / disallowed exportSource / mismatched count / corrupt JSON)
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

  // 12. Valid local synthetic backup + matching local manifest:
  // integrityValid & manifestConsistent are true, YET originAuthenticated, cryptographicOriginSignature,
  // and applyAllowed MUST ALL REMAIN FALSE (and legacy provenanceVerified fields MUST NOT exist).
  const ok = verify({ backupFilePath: '/tmp/backup-ok.json', rawContent: validRaw, rawManifestContent: validManifestRaw, expectedProjectId, expectedDatabaseId });
  assert.equal(ok.ok, true);
  assert.equal(ok.integrityValid, true);
  assert.equal(ok.manifestConsistent, true);
  assert.equal(ok.originAuthenticated, false);
  assert.equal(ok.cryptographicOriginSignature, false);
  assert.equal(ok.originVerificationStatus, 'unauthenticated_local_manifest_only');
  assert.equal(ok.applyAllowed, false);
  assert.equal('provenanceVerified' in (ok as unknown as Record<string, unknown>), false);
  assert.equal('provenanceVerifiedBy' in (ok as unknown as Record<string, unknown>), false);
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
  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.mode, 'dry-run');
  assert.equal(manifest.dryRun, true);
  assert.equal(manifest.projectId, expectedProjectId);
  assert.equal(manifest.databaseId, expectedDatabaseId);
  assert.equal(manifest.exportedAt, exportedAt);
  assert.ok(manifest.verifiedAt);
  assert.equal(manifest.backupFileSha256, ok.fileSha256);
  assert.equal(manifest.collectionsSha256, goodSha);
  assert.equal(manifest.integrityCheck.integrityValid, true);
  assert.equal(manifest.manifestConsistency.manifestConsistent, true);
  assert.equal(manifest.manifestConsistency.declaredMetadataOnly, true);
  assert.equal(manifest.liveStateCheck.checked, false);
  assert.equal(manifest.liveStateCheck.globalAtomicSnapshotLock, false);
  assert.equal(manifest.originAuthentication.originAuthenticated, false);
  assert.equal(manifest.originAuthentication.cryptographicOriginSignature, false);
  assert.equal(manifest.applyAllowed, false);
  assert.equal(manifest.reconciliationSummary.toCreateCount, 3);

  // 13. CLI --apply MUST stay hard-blocked even when ALL 4 flags and valid local backup+manifest are supplied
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
      ['--apply', '--backup-confirmed', '--apply-confirmed', `--backup-file=${tmpBackup}`, `--backup-manifest=${tmpManifest}`],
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

test('Reconciliation TOCTOU guard: blocks unauthenticated backups, detects initial snapshot drift, and aborts per-item tx on concurrent delete/version/doc changes', async () => {
  const runGuarded = executeGuardedReconciliationWrite as unknown as (args: {
    backupVerification: Record<string, unknown>;
    hmacSecret: string;
    adapter: {
      readCollectionsSnapshot: () => Promise<Record<string, Array<Record<string, unknown>>>>;
      runTransaction: <T>(
        fn: (tx: {
          get: (col: string, id: string) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
          create: (col: string, id: string, data: Record<string, unknown>) => void;
        }) => Promise<T>
      ) => Promise<T>;
      serverTimestamp: () => string;
    };
  }) => Promise<{
    ok: boolean;
    blockedReason: string | null;
    globalAtomicSnapshotLock: boolean;
    appliedCount: number;
    skippedExistingCount: number;
    abortedDriftCount: number;
    abortedItems: Array<{ uid: string; collection: string; reason: string }>;
  }>;

  const sha = computeCanonicalCollectionsSha256 as unknown as (c: Record<string, unknown>) => string;
  const makeFixtureAdapter = (
    initial: Record<string, Array<Record<string, unknown>>>,
    onBeforeFirstTx?: () => void
  ) => {
    const store = new Map<string, Record<string, unknown>>();
    for (const b of initial.compradores_alexpress || []) {
      store.set(`compradores_alexpress/${String(b.uid)}`, structuredClone(b));
    }
    for (const m of initial.comercios_alexpress || []) {
      store.set(`comercios_alexpress/${String(m.uid)}`, structuredClone(m));
    }
    for (const i of initial.identidades_registradas || []) {
      store.set(`identidades_registradas/${String(i.id)}`, structuredClone(i));
    }
    let txIndex = 0;
    return {
      store,
      readCollectionsSnapshot: async () => structuredClone(initial),
      serverTimestamp: () => 'TEST_TS',
      runTransaction: async <T>(
        fn: (tx: {
          get: (col: string, id: string) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
          create: (col: string, id: string, data: Record<string, unknown>) => void;
        }) => Promise<T>
      ): Promise<T> => {
        if (txIndex === 0 && onBeforeFirstTx) {
          onBeforeFirstTx();
        }
        txIndex += 1;
        const staged = new Map<string, Record<string, unknown>>();
        const res = await fn({
          get: async (col, id) => {
            const val = store.get(`${col}/${id}`);
            return val ? { exists: true, data: () => structuredClone(val) } : { exists: false, data: () => undefined };
          },
          create: (col, id, data) => {
            if (store.has(`${col}/${id}`)) throw new Error(`ALREADY_EXISTS:${col}/${id}`);
            staged.set(`${col}/${id}`, structuredClone(data));
          },
        });
        for (const [k, v] of staged.entries()) {
          store.set(k, v);
        }
        return res;
      },
    };
  };

  const validRif = makeValidRif('J', '45000111');
  const snapshot = {
    compradores_alexpress: [{ uid: 'b_toctou', cedula: 'V-19555001', updated_at: 'v1' }],
    comercios_alexpress: [{ uid: 'm_toctou', tipo_documento: 'RIF', rif_cedula: validRif, updated_at: 'v1' }],
    identidades_registradas: [],
  };
  const snapSha = sha(snapshot);

  // 1. Even with integrityValid=true & manifestConsistent=true, unauthenticated backup MUST be blocked
  const blockedUnauth = await runGuarded({
    backupVerification: {
      integrityValid: true,
      manifestConsistent: true,
      originAuthenticated: false,
      cryptographicOriginSignature: false,
      collectionsSha256: snapSha,
    },
    hmacSecret: TEST_HMAC_SECRET,
    adapter: makeFixtureAdapter(snapshot),
  });
  assert.equal(blockedUnauth.ok, false);
  assert.equal(blockedUnauth.blockedReason, 'origin_unauthenticated');
  assert.equal(blockedUnauth.globalAtomicSnapshotLock, false);
  assert.equal(blockedUnauth.appliedCount, 0);

  // TEST-ONLY synthetic verification object solely to exercise TOCTOU transaction logic below.
  // Production code in verifyReconciliationBackup() NEVER sets originAuthenticated: true.
  const testOnlyOriginFlag = {
    integrityValid: true,
    manifestConsistent: true,
    originAuthenticated: true,
    cryptographicOriginSignature: true,
    collectionsSha256: snapSha,
  };

  // 2. Outdated backup vs initial live snapshot -> blocked with live_snapshot_drift
  const outdatedAdapter = makeFixtureAdapter({
    ...snapshot,
    compradores_alexpress: [{ uid: 'b_toctou', cedula: 'V-19555999', updated_at: 'v2' }],
  });
  const driftRes = await runGuarded({
    backupVerification: testOnlyOriginFlag,
    hmacSecret: TEST_HMAC_SECRET,
    adapter: outdatedAdapter,
  });
  assert.equal(driftRes.ok, false);
  assert.equal(driftRes.blockedReason, 'live_snapshot_drift');
  assert.equal(driftRes.appliedCount, 0);

  // 3. Concurrent deletion of buyer source doc between snapshot read and per-item tx
  const deleteRaceAdapter = makeFixtureAdapter(snapshot, () => {
    deleteRaceAdapter.store.delete('compradores_alexpress/b_toctou');
  });
  const deleteRaceRes = await runGuarded({
    backupVerification: testOnlyOriginFlag,
    hmacSecret: TEST_HMAC_SECRET,
    adapter: deleteRaceAdapter,
  });
  assert.equal(deleteRaceRes.ok, false);
  assert.equal(deleteRaceRes.blockedReason, 'concurrent_toctou_drift_detected');
  assert.equal(deleteRaceRes.globalAtomicSnapshotLock, false);
  assert.ok(deleteRaceRes.abortedItems.some((i) => i.uid === 'b_toctou' && i.reason === 'source_document_deleted_toctou'));

  // 4. Concurrent version change (`updated_at`) on merchant source doc
  const versionRaceAdapter = makeFixtureAdapter(snapshot, () => {
    const cur = versionRaceAdapter.store.get('comercios_alexpress/m_toctou')!;
    versionRaceAdapter.store.set('comercios_alexpress/m_toctou', { ...cur, updated_at: 'v2_concurrent' });
  });
  const versionRaceRes = await runGuarded({
    backupVerification: testOnlyOriginFlag,
    hmacSecret: TEST_HMAC_SECRET,
    adapter: versionRaceAdapter,
  });
  assert.equal(versionRaceRes.ok, false);
  assert.ok(
    versionRaceRes.abortedItems.some(
      (i) => i.uid === 'm_toctou' && i.reason === 'source_document_version_changed_toctou'
    )
  );

  // 5. Concurrent mutation of buyer document number (`cedula`)
  const docMutRaceAdapter = makeFixtureAdapter(snapshot, () => {
    const cur = docMutRaceAdapter.store.get('compradores_alexpress/b_toctou')!;
    docMutRaceAdapter.store.set('compradores_alexpress/b_toctou', { ...cur, cedula: 'V-19999888' });
  });
  const docMutRaceRes = await runGuarded({
    backupVerification: testOnlyOriginFlag,
    hmacSecret: TEST_HMAC_SECRET,
    adapter: docMutRaceAdapter,
  });
  assert.equal(docMutRaceRes.ok, false);
  assert.ok(
    docMutRaceRes.abortedItems.some(
      (i) => i.uid === 'b_toctou' && i.reason === 'source_document_changed_toctou'
    )
  );

  // 6. Concurrent creation of identity before per-item tx -> skipped safely
  const buyerKey = deriveIdentityHmacKey(normalizeIdentityDocument('CEDULA', 'V-19555001'), TEST_HMAC_SECRET);
  const skipRaceAdapter = makeFixtureAdapter(snapshot, () => {
    skipRaceAdapter.store.set(`identidades_registradas/${buyerKey}`, { estado: 'activa', uid: 'b_toctou' });
  });
  const skipRaceRes = await runGuarded({
    backupVerification: testOnlyOriginFlag,
    hmacSecret: TEST_HMAC_SECRET,
    adapter: skipRaceAdapter,
  });
  assert.equal(skipRaceRes.ok, true);
  assert.equal(skipRaceRes.skippedExistingCount, 1);
  assert.equal(skipRaceRes.appliedCount, 1);
  assert.equal(skipRaceRes.globalAtomicSnapshotLock, false);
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

  const accountReqFn = rules.slice(rules.indexOf('function isValidAccountRequest'), rules.indexOf('function isValidMerchantVerification'));
  assert.ok(
    accountReqFn.includes("!(data.seniat_status in ['verified', 'verified_seniat', 'verified_web_records'])"),
    'isValidAccountRequest must block forged verified seniat_status'
  );
  const publicStoreFn = rules.slice(rules.indexOf('function isValidPublicStore('), rules.indexOf('function isValidPublicStoreOwnerUpdate'));
  assert.ok(
    publicStoreFn.includes("!(data.seniat_status in ['verified', 'verified_seniat', 'verified_web_records'])"),
    'isValidPublicStore must block forged verified seniat_status'
  );
  const merchantBlock = rules.slice(
    rules.indexOf('match /comercios_alexpress/{merchantId}'),
    rules.indexOf('match /tiendas_publicas/{slug}')
  );
  assert.equal(merchantBlock.includes("'fiscal_fuente'"), false, 'comercios_alexpress client rules must not allow mutating fiscal_fuente');
  assert.equal(merchantBlock.includes("'fiscal_referencia'"), false, 'comercios_alexpress client rules must not allow mutating fiscal_referencia');
  assert.equal(merchantBlock.includes("'fiscal_verificado_por_uid'"), false, 'comercios_alexpress client rules must not allow mutating fiscal_verificado_por_uid');
  assert.equal(merchantBlock.includes("'fiscal_tipo_contribuyente'"), false, 'comercios_alexpress client rules must not allow mutating fiscal_tipo_contribuyente');
  assert.equal(merchantBlock.includes("'seniat_razon_social'"), false, 'comercios_alexpress client rules must not allow mutating seniat_razon_social');
  const merchantUpdateBlock = merchantBlock.slice(merchantBlock.indexOf('allow update:'));
  assert.equal(
    merchantUpdateBlock.includes('isAdmin()'),
    false,
    'comercios_alexpress allow update must not contain an isAdmin() client update branch'
  );
  assert.equal(
    merchantUpdateBlock.includes("incoming().get('fiscal_estado', '') == existing().get('fiscal_estado', '')"),
    true,
    'fiscal_estado immutability must be enforced on comercios_alexpress client updates'
  );
  assert.equal(
    merchantUpdateBlock.includes("incoming().get('seniat_status', '') == existing().get('seniat_status', '')"),
    true,
    'seniat_status immutability must be enforced on comercios_alexpress client updates'
  );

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
  assert.equal(serverCode.includes("docType !== 'RIF'"), true, 'server.ts must enforce docType === RIF on /api/fiscal/admin/review-rif');
  assert.equal(serverCode.includes('verifyIdToken(token, true)'), true, 'server.ts must verify Firebase ID token revocation on admin RIF review');

  const reconcileScript = fs.readFileSync('scripts/reconcile-identities.mjs', 'utf8');
  assert.equal(reconcileScript.includes('originAuthenticated: false'), true, 'reconcile-identities.mjs must keep originAuthenticated false and --apply hard-blocked');
  assert.equal(reconcileScript.includes('provenanceVerified'), false, 'reconcile-identities.mjs must not use misleading provenanceVerified');

  const fiscalPanels = fs.readFileSync('src/components/FiscalPanels.tsx', 'utf8');
  assert.equal(fiscalPanels.includes("selectedMerchant.docType !== 'RIF'"), true, 'AdminFiscalPanel must guard RIF review actions for non-RIF merchants');
});

test('Compatibility & CI hygiene: strict stored docType, verified-merchant resubmission sanitization, clean public/, valid workflows', async () => {
  const { resolveStoredMerchantDocType, sanitizeVerificationSeniatStatus } = await import(
    '../src/lib/venezuela.ts'
  );

  // Strict docType resolution (never silently defaults missing/unknown to RIF)
  assert.equal(resolveStoredMerchantDocType('RIF'), 'RIF');
  assert.equal(resolveStoredMerchantDocType(' rif '), 'RIF');
  assert.equal(resolveStoredMerchantDocType('CEDULA'), 'CEDULA');
  assert.equal(resolveStoredMerchantDocType('cedula'), 'CEDULA');
  assert.equal(resolveStoredMerchantDocType(undefined, 'PEQUENO_NEGOCIO'), 'CEDULA');
  assert.equal(resolveStoredMerchantDocType('', 'PEQUENO_NEGOCIO'), 'CEDULA');
  assert.equal(resolveStoredMerchantDocType(null, 'PEQUENO_NEGOCIO'), 'CEDULA');
  assert.equal(resolveStoredMerchantDocType('PASAPORTE', 'PEQUENO_NEGOCIO'), 'UNKNOWN');
  assert.equal(resolveStoredMerchantDocType(undefined, 'SUPERMERCADO_GRANDE'), 'UNKNOWN');
  assert.equal(resolveStoredMerchantDocType('', undefined), 'UNKNOWN');
  assert.equal(resolveStoredMerchantDocType(null), 'UNKNOWN');
  assert.equal(resolveStoredMerchantDocType(123), 'UNKNOWN');
  assert.equal(resolveStoredMerchantDocType(['RIF']), 'UNKNOWN');
  assert.equal(resolveStoredMerchantDocType({ value: 'RIF' }), 'UNKNOWN');
  assert.equal(resolveStoredMerchantDocType('PASAPORTE'), 'UNKNOWN');

  // Verification resubmission seniat_status sanitization (prevents permission-denied for verified merchants)
  assert.equal(sanitizeVerificationSeniatStatus('verified'), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus('verified_seniat'), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus('verified_web_records'), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus('VERIFIED'), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus(''), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus(null), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus('x'.repeat(61)), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus('pending'), 'pending');
  assert.equal(sanitizeVerificationSeniatStatus('manual_review'), 'manual_review');

  // Old insecure rules & internal logs must NOT exist inside public/
  assert.equal(fs.existsSync('public/assets/aistudio/firestore_5ebb4ed9.rules'), false);
  assert.equal(fs.existsSync('public/assets/aistudio/logs_807fa1bd.txt'), false);
  assert.equal(fs.existsSync('public/assets/aistudio/index_4479a787.html'), false);
  assert.equal(fs.existsSync('public/assets/aistudio/package_14dc4f81.json'), false);
  assert.equal(fs.existsSync('public/assets/aistudio/package-lock_6fda5cf7.json'), false);
  assert.equal(fs.existsSync('public/assets/aistudio/main_635eef9f.js'), false);
  // Active brand logo must remain intact
  assert.equal(fs.existsSync('public/assets/aistudio/favicon_36039323.jpeg'), true);

  // deploy-backend.yml must NOT auto-deploy on push, must require protected environment + manual phrase, and fail clearly as OMITIDO when GCP_SA_KEY is absent
  const deployBackend = fs.readFileSync('.github/workflows/deploy-backend.yml', 'utf8');
  assert.equal(/if:\s*\$\{\{\s*secrets\./.test(deployBackend), false);
  assert.equal(/^\s*push:/m.test(deployBackend), false, 'deploy-backend.yml must NOT trigger automatically on push');
  assert.equal(deployBackend.includes('workflow_dispatch:'), true);
  assert.equal(deployBackend.includes('DEPLOY_BACKEND_PROD'), true);
  assert.equal(deployBackend.includes('name: production-backend'), true);
  assert.equal(deployBackend.includes('DESPLIEGUE OMITIDO'), true);
  assert.equal(deployBackend.includes('exit 1'), true);
  assert.equal(deployBackend.includes('if: always()'), true);
  assert.equal(deployBackend.includes('TURNSTILE_SECRET'), true);
  assert.equal(deployBackend.includes('IDENTITY_HMAC_SECRET'), true);
  assert.equal(deployBackend.includes('FIREBASE_SERVICE_ACCOUNT_JSON'), true);

  // Single package manager (Bun 1.4.5 + bun.lock --frozen-lockfile) and ZERO npm install/npm ci fallbacks across workflows, Dockerfile, and render.yaml
  for (const wfPath of [
    '.github/workflows/deploy-backend.yml',
    '.github/workflows/ci.yml',
    '.github/workflows/deploy.yml',
    '.github/workflows/build-apk.yml',
    'Dockerfile',
    'render.yaml',
  ]) {
    const content = fs.readFileSync(wfPath, 'utf8');
    assert.equal(
      /\bnpm\s+install\b/.test(content),
      false,
      `${wfPath} must NOT contain npm install`
    );
    assert.equal(
      /bun\s+install\s+--frozen-lockfile/.test(content),
      true,
      `${wfPath} must enforce bun install --frozen-lockfile`
    );
    assert.equal(
      content.includes('bun.lock'),
      true,
      `${wfPath} must verify bun.lock explicitly`
    );
  }
  const buildApkYml = fs.readFileSync('.github/workflows/build-apk.yml', 'utf8');
  assert.equal(buildApkYml.includes('npm install --no-save @capacitor'), false);
  assert.equal(buildApkYml.includes('exactSemver'), true);

  // ci.yml must execute rules lint, TypeScript, domain tests, security tests, Vite build, and dist check
  const ciYml = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  for (const required of ['bun run lint:rules', 'bun run lint', 'bun run test', 'bun run test:security', 'bun run build', 'bun run verify:dist']) {
    assert.equal(ciYml.includes(required), true, `ci.yml must include ${required}`);
  }
  const deployPagesYml = fs.readFileSync('.github/workflows/deploy.yml', 'utf8');
  assert.equal(deployPagesYml.includes('bun run verify:dist'), true);
  assert.equal(deployPagesYml.includes('bun run test:security'), true);
  assert.equal(deployPagesYml.includes('bun run lint:rules'), true);
  assert.equal(/^\s*push:/m.test(deployPagesYml), true, 'deploy.yml push trigger must remain unchanged until authorized');
  assert.equal(deployPagesYml.includes('puede publicar el frontend'), true);

  // src/lib/api.ts submitMerchantVerificationToAdmin must sanitize seniat_status and reject non-RIF/CEDULA docType
  const apiCode = fs.readFileSync('src/lib/api.ts', 'utf8');
  const submitStart = apiCode.indexOf('export async function submitMerchantVerificationToAdmin');
  const submitEnd = apiCode.indexOf('export async function upgradeMerchantToRif', submitStart);
  const submitBlock = apiCode.slice(submitStart, submitEnd);
  assert.equal(submitBlock.includes('sanitizeVerificationSeniatStatus('), true);
  assert.equal(submitBlock.includes("payload.merchant.docType !== 'RIF' && payload.merchant.docType !== 'CEDULA'"), true);
  assert.equal(apiCode.includes("resolveStoredMerchantDocType("), true);

  // Deep binary & archive verify-dist-safety scanner tests
  const { scanDirectoryForSecretsAndForbiddenFiles } = await import(
    '../scripts/verify-dist-safety.mjs'
  );
  const zlibMod = await import('node:zlib');

  function makePngChunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4); // scanner validates structure/content, not CRC
    return Buffer.concat([len, typeBuf, data, crc]);
  }
  function makeValidPng(extraChunks: Buffer[] = [], trailing = Buffer.alloc(0)): Buffer {
    const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = makePngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
    const iend = makePngChunk('IEND', Buffer.alloc(0));
    return Buffer.concat([magic, ihdr, ...extraChunks, iend, trailing]);
  }
  function makeValidJpeg(segments: Buffer[] = [], trailing = Buffer.alloc(0)): Buffer {
    const soi = Buffer.from([0xff, 0xd8]);
    const sos = Buffer.from([0xff, 0xda, 0x00, 0x03, 0x00, 0x00]);
    const eoi = Buffer.from([0xff, 0xd9]);
    return Buffer.concat([soi, ...segments, sos, eoi, trailing]);
  }
  function makeZip(entries: Array<{ name: string; data: Buffer; method?: number; encrypted?: boolean }>): Buffer {
    const localParts: Buffer[] = [];
    const cdParts: Buffer[] = [];
    let offset = 0;
    for (const e of entries) {
      const nameBuf = Buffer.from(e.name, 'utf8');
      const method = e.method ?? 0;
      const compData = method === 8 ? zlibMod.deflateRawSync(e.data) : e.data;
      const flags = e.encrypted ? 0x1 : 0;

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(compData.length, 18);
      local.writeUInt32LE(e.data.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      localParts.push(local, nameBuf, compData);

      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(flags, 8);
      cd.writeUInt16LE(method, 10);
      cd.writeUInt32LE(compData.length, 20);
      cd.writeUInt32LE(e.data.length, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt32LE(offset, 42);
      cdParts.push(cd, nameBuf);

      offset += local.length + nameBuf.length + compData.length;
    }
    const cdBuf = Buffer.concat(cdParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, cdBuf, eocd]);
  }

  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'alexpressve-dist-scan-'));
  try {
    // 1. Valid bundle + benign text + public AIza key + real PNG + real JPEG => ok: true with infoWarning (value hidden)
    const fakePublicKey = 'AIza' + 'B'.repeat(35);
    fs.writeFileSync(
      path.join(tmpDist, 'index.js'),
      `console.log("Falta configurar TURNSTILE_SECRET"); const k = "${fakePublicKey}";`,
      'utf8'
    );
    fs.writeFileSync(path.join(tmpDist, 'logo.png'), makeValidPng());
    fs.writeFileSync(path.join(tmpDist, 'photo.jpg'), makeValidJpeg());
    fs.writeFileSync(path.join(tmpDist, '.nojekyll'), '');
    const cleanScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(cleanScan.ok, true);
    assert.equal(cleanScan.violations.length, 0);
    assert.equal(cleanScan.uninspected.length, 0);
    assert.equal(cleanScan.binaryFilesDeepScanned, 2);
    assert.equal(cleanScan.infoWarnings.length, 1);
    assert.equal(JSON.stringify(cleanScan).includes(fakePublicKey), false);

    // 2. Synthetic secrets in JS => ok: false and values hidden
    const fakeAws = 'AKIA' + '1234567890ABCDEF';
    const fakeGoc = 'GOCSPX-' + 'x'.repeat(24);
    const fakeDbUri = 'postgres://admin:supersecretpass@db.example.com:5432/app';
    const fakeSecretAssign = 'TURNSTILE_SECRET="0x4AAAAAA_fake_secret_value_12345"';
    fs.writeFileSync(path.join(tmpDist, 'leak.js'), `${fakeAws}\n${fakeGoc}\n${fakeDbUri}\n${fakeSecretAssign}\n`, 'utf8');
    const leakScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(leakScan.ok, false);
    assert.ok(leakScan.violations.length >= 4);
    const leakSerialized = JSON.stringify(leakScan);
    for (const secretVal of [fakeAws, fakeGoc, 'supersecretpass', '0x4AAAAAA_fake_secret_value_12345']) {
      assert.equal(leakSerialized.includes(secretVal), false);
    }
    fs.unlinkSync(path.join(tmpDist, 'leak.js'));

    // 3. Spoofed extension: plain text/ZIP renamed to .png => rejected
    fs.writeFileSync(path.join(tmpDist, 'fake.png'), 'not really a png');
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'fake.png'));

    // 4. PNG with trailing bytes after IEND => rejected
    fs.writeFileSync(path.join(tmpDist, 'trail.png'), makeValidPng([], Buffer.from('hidden payload')));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'trail.png'));

    // 5. PNG with secret inside tEXt and compressed zTXt chunk => rejected & value hidden
    const fakePngSecret = 'gsk_' + 'Z'.repeat(28);
    fs.writeFileSync(
      path.join(tmpDist, 'meta_text.png'),
      makeValidPng([makePngChunk('tEXt', Buffer.from(`Comment\0${fakePngSecret}`, 'latin1'))])
    );
    const pngTextScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(pngTextScan.ok, false);
    assert.equal(JSON.stringify(pngTextScan).includes(fakePngSecret), false);
    fs.unlinkSync(path.join(tmpDist, 'meta_text.png'));

    fs.writeFileSync(
      path.join(tmpDist, 'meta_ztxt.png'),
      makeValidPng([
        makePngChunk(
          'zTXt',
          Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), zlibMod.deflateSync(Buffer.from(fakePngSecret))])
        ),
      ])
    );
    const pngZtxtScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(pngZtxtScan.ok, false);
    assert.equal(JSON.stringify(pngZtxtScan).includes(fakePngSecret), false);
    fs.unlinkSync(path.join(tmpDist, 'meta_ztxt.png'));

    // 6. JPEG with trailing bytes and JPEG with secret in COM segment => rejected & hidden
    fs.writeFileSync(path.join(tmpDist, 'trail.jpg'), makeValidJpeg([], Buffer.from('extra')));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'trail.jpg'));

    const comPayload = Buffer.from(fakePngSecret, 'latin1');
    const comLen = Buffer.alloc(2);
    comLen.writeUInt16BE(comPayload.length + 2, 0);
    fs.writeFileSync(path.join(tmpDist, 'com.jpg'), makeValidJpeg([Buffer.from([0xff, 0xfe]), comLen, comPayload]));
    const jpgComScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(jpgComScan.ok, false);
    assert.equal(JSON.stringify(jpgComScan).includes(fakePngSecret), false);
    fs.unlinkSync(path.join(tmpDist, 'com.jpg'));

    // 7. ZIP checks: clean ZIP passes; forbidden .rules, secret inside deflate, encrypted, and nested ZIP all rejected
    fs.writeFileSync(path.join(tmpDist, 'clean.zip'), makeZip([{ name: 'hello.txt', data: Buffer.from('ok'), method: 8 }]));
    const cleanZipScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(cleanZipScan.ok, true);
    assert.equal(cleanZipScan.archivesInspected, 1);
    fs.unlinkSync(path.join(tmpDist, 'clean.zip'));

    fs.writeFileSync(path.join(tmpDist, 'bad_rules.zip'), makeZip([{ name: 'firestore.rules', data: Buffer.from('allow read: if true;') }]));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'bad_rules.zip'));

    fs.writeFileSync(path.join(tmpDist, 'bad_secret.zip'), makeZip([{ name: 'cfg.txt', data: Buffer.from(fakeAws), method: 8 }]));
    const badZipSecret = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(badZipSecret.ok, false);
    assert.equal(JSON.stringify(badZipSecret).includes(fakeAws), false);
    fs.unlinkSync(path.join(tmpDist, 'bad_secret.zip'));

    fs.writeFileSync(path.join(tmpDist, 'enc.zip'), makeZip([{ name: 'a.txt', data: Buffer.from('secret'), encrypted: true }]));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'enc.zip'));

    const innerZip = makeZip([{ name: 'inner.txt', data: Buffer.from('x') }]);
    fs.writeFileSync(path.join(tmpDist, 'nested.zip'), makeZip([{ name: 'inner.zip', data: innerZip }]));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'nested.zip'));

    // 8. PDF (both .pdf and disguised as .png) => rejected fail-closed
    fs.writeFileSync(path.join(tmpDist, 'doc.pdf'), Buffer.from('%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >> endobj\n'));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'doc.pdf'));

    fs.writeFileSync(path.join(tmpDist, 'disguised.png'), Buffer.from('%PDF-1.7\nfake'));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'disguised.png'));

    // 9. Unverified binary extensions (.woff2, .dat) => fail-closed via uninspected
    fs.writeFileSync(path.join(tmpDist, 'font.woff2'), Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]));
    const woffScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(woffScan.ok, false);
    assert.equal(woffScan.uninspected.length, 1);
    fs.unlinkSync(path.join(tmpDist, 'font.woff2'));

    fs.writeFileSync(path.join(tmpDist, 'mystery.dat'), Buffer.from([0x01, 0x02, 0x00, 0x04]));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).uninspected.length, 1);
    fs.unlinkSync(path.join(tmpDist, 'mystery.dat'));

    // 10. Symlink, internal directory, and source map => rejected
    fs.symlinkSync(path.join(tmpDist, 'index.js'), path.join(tmpDist, 'link.js'));
    assert.equal(scanDirectoryForSecretsAndForbiddenFiles(tmpDist).ok, false);
    fs.unlinkSync(path.join(tmpDist, 'link.js'));

    fs.mkdirSync(path.join(tmpDist, 'server'));
    fs.writeFileSync(path.join(tmpDist, 'server', 'x.js'), 'export const x = 1;');
    fs.writeFileSync(path.join(tmpDist, 'app.js.map'), '{}');
    const internalScan = scanDirectoryForSecretsAndForbiddenFiles(tmpDist);
    assert.equal(internalScan.ok, false);
    assert.ok(internalScan.violations.some((v: string) => v.includes('server')));
    assert.ok(internalScan.violations.some((v: string) => v.includes('app.js.map')));
  } finally {
    fs.rmSync(tmpDist, { recursive: true, force: true });
  }
});

