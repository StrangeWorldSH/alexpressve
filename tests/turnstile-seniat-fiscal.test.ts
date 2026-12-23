import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
import { calculateSubOrderFinancials } from '../src/lib/commission.ts';
import {
  executeCreateFiadoTransaction,
  executeCreateOrderTransaction,
  isSafeProofUrl,
} from '../server/securityRoutes.ts';
import {
  detectCredentialCandidate,
  getFirebaseAdmin,
  isFirebaseAdminReady,
  resetFirebaseAdminForTests,
  resolveAdminDatabaseId,
  resolveAdminProjectId,
  validateServiceAccountJson,
} from '../server/firebaseAdmin.ts';
import {
  assertFiscalEmissionAllowed,
  buildPlatformCommissionReceipt,
  buildProtectedRifIdentifier,
  buildRifVerificationAuditEntry,
  buildSubOrderFiscalDraft,
  canModifyFiscalDocument,
  canUserReadFiscalDocument,
  computeSeniatCheckDigit,
  SENIAT_REGULATORY_BASELINE,
  validateSeniatDocumentFormat,
} from '../server/fiscal.ts';
import {
  deriveIdentityHmacKey,
  executeSecureAccountRegistration,
  isValidIdentityHmacSecret,
  normalizeIdentityDocument,
  validateIdentityHmacSecret,
  type BuyerSignupInput,
  type MerchantSignupInput,
  type RegistrationAuthAdapter,
  type RegistrationDbAdapter,
} from '../server/registration.ts';
import {
  InMemoryTurnstileReplayCache,
  parseAllowedHostnames,
  TURNSTILE_MAX_TOKEN_LENGTH,
  TURNSTILE_SITE_KEY,
  verifyTurnstileSiteverifyToken,
} from '../server/turnstile.ts';

function makeValidRif(letter: string, eightDigits: string): string {
  const digit = computeSeniatCheckDigit(letter, eightDigits);
  assert.ok(digit >= 0 && digit <= 9);
  return `${letter}-${eightDigits}-${digit}`;
}

function makeMockFetch(
  status: number,
  body: unknown,
  onCall?: (url: string, init?: RequestInit) => void
): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    onCall?.(String(url), init);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------
// 1. CLOUDFLARE TURNSTILE (mocked fetch — NOT production token verification)
// ---------------------------------------------------------------------------

test('Turnstile: reuses existing site key and normalizes hostnames without wildcards', () => {
  assert.equal(TURNSTILE_SITE_KEY, '0x4AAAAAAG2iseUbkhi2g8ma');
  const parsed = parseAllowedHostnames(
    'https://StrangeWorldSH.github.io/alexpressve, *, *.github.io, alexpressve-backend.onrender.com:443, localhost'
  );
  assert.deepEqual(parsed, [
    'strangeworldsh.github.io',
    'alexpressve-backend.onrender.com',
    'localhost',
  ]);
});

test('Turnstile: rejects missing, too-short, and >2048-char tokens', async () => {
  const deps = {
    secret: 'test-secret-not-real',
    allowedHostnames: ['strangeworldsh.github.io'],
    isProduction: true,
    fetchFn: makeMockFetch(200, { success: true }),
  };

  for (const bad of ['', null, undefined, 'short', 'x'.repeat(TURNSTILE_MAX_TOKEN_LENGTH + 1)]) {
    const out = await verifyTurnstileSiteverifyToken(
      { token: bad, expectedAction: 'buyer_register' },
      deps
    );
    assert.equal(out.httpStatus, 400);
    assert.equal(out.body.ok, false);
  }
});

test('Turnstile: rejects unknown expectedAction', async () => {
  const out = await verifyTurnstileSiteverifyToken(
    { token: 'a'.repeat(40), expectedAction: 'evil_action' },
    {
      secret: 'test-secret-not-real',
      allowedHostnames: ['strangeworldsh.github.io'],
      isProduction: true,
      fetchFn: makeMockFetch(200, { success: true }),
    }
  );
  assert.equal(out.httpStatus, 400);
  assert.equal(out.body.ok, false);
});

test('Turnstile: fails closed when TURNSTILE_SECRET is missing (dev and prod)', async () => {
  for (const isProduction of [false, true]) {
    const out = await verifyTurnstileSiteverifyToken(
      { token: 'valid_len_token_1234567890', expectedAction: 'buyer_register' },
      {
        secret: '',
        allowedHostnames: ['strangeworldsh.github.io'],
        isProduction,
      }
    );
    assert.equal(out.httpStatus, 503);
    assert.equal(out.body.ok, false);
  }
});

test('Turnstile: fails closed in production when TURNSTILE_HOSTNAMES is empty', async () => {
  const out = await verifyTurnstileSiteverifyToken(
    { token: 'valid_len_token_1234567890', expectedAction: 'buyer_register' },
    {
      secret: 'test-secret-not-real',
      allowedHostnames: [],
      isProduction: true,
    }
  );
  assert.equal(out.httpStatus, 503);
  assert.equal(out.body.ok, false);
});

test('Turnstile: accepts valid response, verifies form encoding, and blocks replay', async () => {
  const cache = new InMemoryTurnstileReplayCache(60_000, 100);
  let calls = 0;
  let capturedUrl = '';
  let capturedContentType = '';
  const mockFetch = makeMockFetch(
    200,
    {
      success: true,
      action: 'buyer_register',
      hostname: 'strangeworldsh.github.io',
    },
    (url, init) => {
      calls += 1;
      capturedUrl = url;
      capturedContentType = String((init?.headers as Record<string, string>)?.['Content-Type'] || '');
    }
  );

  const deps = {
    secret: 'super-secret-value-never-returned',
    allowedHostnames: ['strangeworldsh.github.io'],
    isProduction: true,
    fetchFn: mockFetch,
    replayCache: cache,
  };

  const first = await verifyTurnstileSiteverifyToken(
    { token: 'tok_unique_1234567890_abcdef', expectedAction: 'buyer_register', remoteIp: '1.2.3.4' },
    deps
  );
  assert.equal(first.httpStatus, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.verified, true);
  assert.equal(first.body.action, 'buyer_register');
  assert.equal(first.body.hostname, 'strangeworldsh.github.io');
  assert.equal(capturedUrl, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(capturedContentType, 'application/x-www-form-urlencoded');
  assert.ok(!JSON.stringify(first).includes('super-secret-value-never-returned'));
  assert.ok(!JSON.stringify(first).includes('tok_unique_1234567890_abcdef'));

  // Replay attempt must be blocked locally without calling Cloudflare again.
  const replay = await verifyTurnstileSiteverifyToken(
    { token: 'tok_unique_1234567890_abcdef', expectedAction: 'buyer_register' },
    deps
  );
  assert.equal(replay.httpStatus, 403);
  assert.equal(replay.body.ok, false);
  assert.deepEqual(replay.body.codes, ['replay-detected']);
  assert.equal(calls, 1);
});

test('Turnstile: rejects missing or mismatched action', async () => {
  for (const returnedAction of [undefined, '', 'buyer_login']) {
    const out = await verifyTurnstileSiteverifyToken(
      { token: `tok_action_${Math.random().toString(36).slice(2)}_12345`, expectedAction: 'buyer_register' },
      {
        secret: 'test-secret',
        allowedHostnames: ['strangeworldsh.github.io'],
        isProduction: true,
        fetchFn: makeMockFetch(200, {
          success: true,
          action: returnedAction,
          hostname: 'strangeworldsh.github.io',
        }),
      }
    );
    assert.equal(out.httpStatus, 403);
    assert.equal(out.body.ok, false);
  }
});

test('Turnstile: rejects unauthorized hostname', async () => {
  const out = await verifyTurnstileSiteverifyToken(
    { token: 'tok_bad_host_1234567890', expectedAction: 'signup' },
    {
      secret: 'test-secret',
      allowedHostnames: ['strangeworldsh.github.io'],
      isProduction: true,
      fetchFn: makeMockFetch(200, {
        success: true,
        action: 'signup',
        hostname: 'attacker.example.com',
      }),
    }
  );
  assert.equal(out.httpStatus, 403);
  assert.equal(out.body.ok, false);
});

test('Turnstile: handles timeout-or-duplicate and secret errors without leaking secret', async () => {
  const cache = new InMemoryTurnstileReplayCache();
  const expired = await verifyTurnstileSiteverifyToken(
    { token: 'tok_expired_1234567890', expectedAction: 'buyer_register' },
    {
      secret: 'top-secret-xyz',
      allowedHostnames: ['strangeworldsh.github.io'],
      isProduction: true,
      replayCache: cache,
      fetchFn: makeMockFetch(200, {
        success: false,
        'error-codes': ['timeout-or-duplicate'],
      }),
    }
  );
  assert.equal(expired.httpStatus, 403);
  assert.equal(cache.size(), 1);

  const badSecret = await verifyTurnstileSiteverifyToken(
    { token: 'tok_bad_secret_1234567890', expectedAction: 'buyer_register' },
    {
      secret: 'top-secret-xyz',
      allowedHostnames: ['strangeworldsh.github.io'],
      isProduction: true,
      fetchFn: makeMockFetch(200, {
        success: false,
        'error-codes': ['invalid-input-secret'],
      }),
    }
  );
  assert.equal(badSecret.httpStatus, 503);
  assert.ok(!JSON.stringify(badSecret).includes('top-secret-xyz'));
});

test('Turnstile: fails closed on Cloudflare HTTP 500, invalid JSON, and network failure', async () => {
  const deps = {
    secret: 'test-secret',
    allowedHostnames: ['strangeworldsh.github.io'],
    isProduction: true,
  };

  const http500 = await verifyTurnstileSiteverifyToken(
    { token: 'tok_500_1234567890', expectedAction: 'signup' },
    { ...deps, fetchFn: makeMockFetch(500, 'Internal error') }
  );
  assert.equal(http500.httpStatus, 502);
  assert.equal(http500.body.ok, false);

  const badJson = await verifyTurnstileSiteverifyToken(
    { token: 'tok_json_1234567890', expectedAction: 'signup' },
    { ...deps, fetchFn: makeMockFetch(200, 'not-json') }
  );
  assert.equal(badJson.httpStatus, 502);
  assert.equal(badJson.body.ok, false);

  const netErr = await verifyTurnstileSiteverifyToken(
    { token: 'tok_net_1234567890', expectedAction: 'signup' },
    {
      ...deps,
      fetchFn: (async () => {
        throw new Error('ECONNRESET');
      }) as typeof fetch,
    }
  );
  assert.equal(netErr.httpStatus, 502);
  assert.equal(netErr.body.ok, false);
});

// ---------------------------------------------------------------------------
// 2. SENIAT RIF VALIDATION & ANTI-SPOOFING
// ---------------------------------------------------------------------------

test('SENIAT RIF: valid Modulo-11 returns pending, NEVER verified', () => {
  const rif = makeValidRif('J', '12345678');
  const res = validateSeniatDocumentFormat('RIF', rif);
  assert.equal(res.valid, true);
  assert.equal(res.normalized, rif);
  assert.equal(res.fiscalStatus, 'pending');
  assert.equal(res.officialVerificationAvailable, false);
  assert.equal(res.source, 'math_check');
  assert.notEqual(res.status, 'verified_seniat');
  assert.notEqual(res.status, 'verified');
});

test('SENIAT RIF: rejects invalid format and invalid check digit', () => {
  const badFmt = validateSeniatDocumentFormat('RIF', '12345');
  assert.equal(badFmt.valid, false);
  assert.equal(badFmt.status, 'invalid_format');
  assert.equal(badFmt.fiscalStatus, 'rejected');

  const expected = computeSeniatCheckDigit('J', '12345678');
  const wrongDigit = (expected + 1) % 10;
  const badDigit = validateSeniatDocumentFormat('RIF', `J-12345678-${wrongDigit}`);
  assert.equal(badDigit.valid, false);
  assert.equal(badDigit.status, 'invalid_digit');
  assert.equal(badDigit.fiscalStatus, 'rejected');
});

test('SENIAT Cédula: derives personal RIF and remains pending manual review', () => {
  const res = validateSeniatDocumentFormat('CEDULA', 'V-12345678');
  assert.equal(res.valid, true);
  assert.equal(res.normalized, 'V-12345678');
  assert.equal(res.derivedRif, makeValidRif('V', '12345678'));
  assert.equal(res.fiscalStatus, 'pending');
  assert.equal(res.officialVerificationAvailable, false);
});

test('SENIAT RIF review RBAC: blocks merchant/buyer spoofing and weak admin evidence', () => {
  const rif = makeValidRif('J', '30123456');

  assert.throws(() =>
    buildRifVerificationAuditEntry({
      rifNormalized: rif,
      docType: 'RIF',
      previousStatus: 'pending',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      reference: 'REF-12345',
      actorUid: 'merchant-1',
      actorRole: 'merchant',
    })
  );

  assert.throws(() =>
    buildRifVerificationAuditEntry({
      rifNormalized: rif,
      docType: 'RIF',
      previousStatus: 'pending',
      newStatus: 'rejected',
      source: 'admin_manual_review',
      actorUid: 'buyer-1',
      actorRole: 'buyer',
    })
  );

  assert.throws(() =>
    buildRifVerificationAuditEntry({
      rifNormalized: rif,
      docType: 'RIF',
      previousStatus: 'pending',
      newStatus: 'verified',
      source: 'math_check',
      reference: 'REF-12345',
      actorUid: 'admin-1',
      actorRole: 'admin',
    })
  );

  assert.throws(() =>
    buildRifVerificationAuditEntry({
      rifNormalized: rif,
      docType: 'RIF',
      previousStatus: 'pending',
      newStatus: 'verified',
      source: 'seniat_portal_manual',
      reference: '',
      actorUid: 'admin-1',
      actorRole: 'admin',
    })
  );

  const ok = buildRifVerificationAuditEntry({
    rifNormalized: rif,
    docType: 'RIF',
    previousStatus: 'pending',
    newStatus: 'verified',
    source: 'seniat_portal_manual',
    reference: 'SENIAT-CONSULTA-2026-001',
    notes: 'Validado manualmente en declaraciones.seniat.gob.ve',
    actorUid: 'admin-1',
    actorRole: 'admin',
  });
  assert.equal(ok.newStatus, 'verified');
  assert.equal(ok.reference, 'SENIAT-CONSULTA-2026-001');
  // Manual portal check is recorded honestly as NOT automated authorized API verification
  assert.equal(ok.officialVerification, false);
});

// ---------------------------------------------------------------------------
// 3. FISCAL DRAFTS, MULTI-STORE ISOLATION & REGULATORY BASELINE
// ---------------------------------------------------------------------------

test('Fiscal emission blocked without imprenta digital and confirmed legal/tax rules', () => {
  assert.equal(SENIAT_REGULATORY_BASELINE.officialDigitalEmissionEnabled, false);
  assert.equal(SENIAT_REGULATORY_BASELINE.officialRifRestApiAvailable, false);
  const regIds = SENIAT_REGULATORY_BASELINE.regulations.map((r) => r.id);
  assert.ok(regIds.includes('SNAT/2024/000102'));
  assert.ok(regIds.includes('SNAT/2024/000121'));
  assert.ok(regIds.includes('SNAT/2026/00093'));

  assert.throws(() =>
    assertFiscalEmissionAllowed({
      officialEmissionEnabled: false,
      imprentaDigitalConfigured: false,
      taxRulesConfirmed: false,
    })
  );
  assert.throws(() =>
    assertFiscalEmissionAllowed({
      officialEmissionEnabled: true,
      imprentaDigitalConfigured: false,
      companyRif: makeValidRif('J', '12345678'),
      taxRulesConfirmed: true,
    })
  );
});

test('Fiscal draft preserves 20/80/0 rule, isolates store issuer, and never fabricates fiscal numbers', () => {
  const rif = makeValidRif('J', '40112233');
  const draft = buildSubOrderFiscalDraft({
    subOrderId: 'sub_12345',
    purchaseId: 'pur_999',
    buyerUid: 'buyer_a',
    merchantId: 'merchant_1',
    merchantStoreName: 'Bodega Central',
    merchantRif: rif,
    productsSubtotalUsd: 100,
    deliveryFeeUsd: 10,
    items: [
      {
        productId: 'p1',
        merchantId: 'merchant_1',
        title: 'Harina PAN',
        quantity: 10,
        unitPriceUsd: 10,
      },
    ],
  });

  assert.equal(draft.isLegallyValidFiscalInvoice, false);
  assert.equal(draft.numeroFacturaFiscal, null);
  assert.equal(draft.numeroControlFiscal, null);
  assert.equal(draft.imprentaDigitalAutorizada, null);
  assert.equal(draft.ivaRate, null);
  assert.equal(draft.ivaAmountUsd, null);
  assert.equal(draft.taxBreakdownStatus, 'pendiente_configuracion_fiscal');
  assert.equal(draft.alexpressCommissionUsd, 20);
  assert.equal(draft.merchantNetProductsUsd, 80);
  assert.equal(draft.deliveryFeeUsd, 10);
  assert.equal(draft.deliveryCommissionRate, 0);

  // Mixing two merchants into one issuer draft MUST throw
  assert.throws(() =>
    buildSubOrderFiscalDraft({
      subOrderId: 'sub_mixed',
      purchaseId: 'pur_999',
      buyerUid: 'buyer_a',
      merchantId: 'merchant_1',
      merchantStoreName: 'Bodega Central',
      productsSubtotalUsd: 50,
      deliveryFeeUsd: 5,
      items: [
        { productId: 'p1', merchantId: 'merchant_1', title: 'Item A', quantity: 1, unitPriceUsd: 25 },
        { productId: 'p2', merchantId: 'merchant_2', title: 'Item B', quantity: 1, unitPriceUsd: 25 },
      ],
    })
  );

  // Separate platform commission receipt strictly covers 20% of products only (0% delivery)
  const comm = buildPlatformCommissionReceipt({
    subOrderId: 'sub_12345',
    purchaseId: 'pur_999',
    merchantId: 'merchant_1',
    merchantStoreName: 'Bodega Central',
    merchantRif: rif,
    productsSubtotalUsd: 100,
    deliveryFeeUsd: 10,
  });
  assert.equal(comm.isLegallyValidFiscalInvoice, false);
  assert.equal(comm.commissionUsd, 20);
  assert.equal(comm.deliveryExcludedUsd, 10);
});

test('Fiscal RBAC & immutability: buyer/merchant isolation and issued doc lock', () => {
  const doc = { buyerUid: 'buyer_a', issuerId: 'merchant_1', issuerType: 'comercio' as const };
  assert.equal(canUserReadFiscalDocument({ uid: 'buyer_a', role: 'buyer' }, doc), true);
  assert.equal(canUserReadFiscalDocument({ uid: 'buyer_b', role: 'buyer' }, doc), false);
  assert.equal(canUserReadFiscalDocument({ uid: 'merchant_1', role: 'merchant' }, doc), true);
  assert.equal(canUserReadFiscalDocument({ uid: 'merchant_2', role: 'merchant' }, doc), false);
  assert.equal(canUserReadFiscalDocument({ uid: 'admin_1', role: 'admin' }, doc), true);

  assert.equal(
    canModifyFiscalDocument({ role: 'admin' }, { state: 'emitida', isLegallyValidFiscalInvoice: true }),
    false
  );
  assert.equal(
    canModifyFiscalDocument({ role: 'super_admin' }, { state: 'anulada', isLegallyValidFiscalInvoice: true }),
    false
  );
  assert.equal(
    canModifyFiscalDocument({ role: 'merchant' }, { state: 'borrador', isLegallyValidFiscalInvoice: false }),
    false
  );
});

test('Security hygiene: no legacy HTTP SENIAT XML polling, no Turnstile offline bypass, rules synced', () => {
  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.ok(!serverSrc.includes('http://contribuyente.seniat.gob.ve'));
  assert.ok(!serverSrc.includes('getContribuyente/getrif'));

  const apiSrc = fs.readFileSync('src/lib/api.ts', 'utf8');
  assert.ok(!apiSrc.includes('isStaticNoBackendHost() && e?.isBackendOffline'));

  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const consoleRules = fs.readFileSync('console.txt', 'utf8');
  assert.equal(rules, consoleRules);
  assert.ok(rules.includes("!(data.seniat_status in ['verified', 'verified_seniat', 'verified_web_records'])"));
  assert.ok(rules.includes('match /documentos_fiscales/{docId}'));
  assert.ok(rules.includes('match /auditoria_fiscal_rif/{auditId}'));
});

test('Turnstile hostnames: parses all 7 configured production/preview domains via comma separator', () => {
  const raw = [
    'ais-dev-myc6no4m3f2fdl7kgh2yne-95490061090.us-west2.run.app',
    'ais-pre-myc6no4m3f2fdl7kgh2yne-95490061090.us-west2.run.app',
    'alexpressve-backend.onrender.com',
    'localhost',
    'marketplaceomnicanal.firebaseapp.com',
    'marketplaceomnicanal.web.app',
    'strangeworldsh.github.io',
  ].join(', ');

  const parsed = parseAllowedHostnames(raw);
  assert.deepEqual(parsed, [
    'ais-dev-myc6no4m3f2fdl7kgh2yne-95490061090.us-west2.run.app',
    'ais-pre-myc6no4m3f2fdl7kgh2yne-95490061090.us-west2.run.app',
    'alexpressve-backend.onrender.com',
    'localhost',
    'marketplaceomnicanal.firebaseapp.com',
    'marketplaceomnicanal.web.app',
    'strangeworldsh.github.io',
  ]);

  // Wildcards and semicolon-joined strings must not broaden allowlist
  assert.deepEqual(parseAllowedHostnames('*.github.io, strangeworldsh.github.io'), [
    'strangeworldsh.github.io',
  ]);
  assert.deepEqual(parseAllowedHostnames('localhost;strangeworldsh.github.io'), []);
});

test('Turnstile widget, OTP renewal, diagnostic endpoint, and Render/Bun/Capacitor config hygiene', () => {
  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.ok(serverSrc.includes("turnstileHostnamesSeparator: ','"));
  assert.ok(serverSrc.includes('turnstileReady,'));
  assert.ok(serverSrc.includes('backendConfigComplete,'));
  assert.ok(serverSrc.includes('registrationReady,'));
  assert.ok(serverSrc.includes('fiscalIntegrationAvailable: false'));
  assert.ok(serverSrc.includes('missingComponents,'));
  assert.ok(serverSrc.includes("res.setHeader('Cache-Control', 'no-store')"));
  assert.ok(serverSrc.includes('Se requiere especificar la acción de verificación CAPTCHA.'));
  assert.ok(serverSrc.includes("db.collection('turnstile_tokens_usados').doc(tokenHash).create("));
  assert.ok(serverSrc.includes('app.listen(PORT, \'0.0.0.0\''));
  // Ensure /api/fiscal/status never returns secret values
  const statusStart = serverSrc.indexOf("app.get('/api/fiscal/status'");
  const statusEnd = serverSrc.indexOf('app.post(\'/api/fiscal/merchant/resubmit-rif\'');
  const statusBlock = serverSrc.slice(statusStart, statusEnd);
  assert.ok(!/res\.json\(\{[^}]*TURNSTILE_SECRET[^}]*\}\)/s.test(statusBlock));
  assert.ok(!statusBlock.includes('configuredHostnames,'));
  assert.ok(!statusBlock.includes('IDENTITY_HMAC_SECRET,'));

  const widgetSrc = fs.readFileSync('src/components/TurnstileCaptcha.tsx', 'utf8');
  assert.ok(widgetSrc.includes('turnstileScriptPromise'));
  assert.ok(widgetSrc.includes("'timeout-callback'"));
  assert.ok(widgetSrc.includes('110200'));
  assert.ok(!widgetSrc.includes("innerHTML = ''"));

  const buyerAuthSrc = fs.readFileSync('src/components/BuyerAuthAndKyc.tsx', 'utf8');
  assert.ok(buyerAuthSrc.includes('!regCaptchaToken && ('));
  assert.ok(buyerAuthSrc.includes('disabled={busy || !regCaptchaToken}'));

  const merchantAuthSrc = fs.readFileSync('src/components/AuthPortal.tsx', 'utf8');
  assert.ok(merchantAuthSrc.includes('!regCaptchaToken && ('));
  assert.ok(merchantAuthSrc.includes('disabled={regLoading || !regCaptchaToken}'));

  const runProdSrc = fs.readFileSync('scripts/run-prod.mjs', 'utf8');
  assert.ok(!runProdSrc.includes('--yes'));
  assert.ok(runProdSrc.includes('bun install --frozen-lockfile'));

  assert.equal(fs.readFileSync('.bun-version', 'utf8').trim(), '1.4.5');
  const renderYaml = fs.readFileSync('render.yaml', 'utf8');
  assert.ok(renderYaml.includes('BUN_VERSION'));
  assert.ok(renderYaml.includes('bun install --frozen-lockfile'));
  assert.ok(renderYaml.includes('FIREBASE_SERVICE_ACCOUNT_JSON'));

  const apkPs1 = fs.readFileSync('scripts/build-android-apk.ps1', 'utf8');
  assert.ok(!/\bnpm\s+install\b/i.test(apkPs1));
  assert.ok(apkPs1.includes('bun install --frozen-lockfile'));
  assert.ok(apkPs1.includes('bun run verify:dist'));
  assert.ok(apkPs1.includes('bunx cap sync android'));

  const exePs1 = fs.readFileSync('scripts/build-windows-exe.ps1', 'utf8');
  assert.ok(!/\bnpm\s+install\b/i.test(exePs1));
  assert.ok(exePs1.includes('bun install --frozen-lockfile'));
  assert.ok(exePs1.includes('bun run verify:dist'));
  assert.ok(exePs1.includes('electron-builder'));

  // Exact semver pinning for all 7 Capacitor packages in package.json & bun.lock
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const lockTxt = fs.readFileSync('bun.lock', 'utf8');
  const exactSemver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
  for (const name of [
    '@capacitor/core',
    '@capacitor/cli',
    '@capacitor/android',
    '@capacitor/geolocation',
    '@capacitor/camera',
    '@capacitor/app',
    '@capacitor/push-notifications',
  ]) {
    assert.ok(exactSemver.test(String(allDeps[name] || '')), `${name} must have exact semver`);
    assert.ok(lockTxt.includes(`"${name}"`), `${name} must be present in bun.lock`);
  }
  assert.ok(lockTxt.includes('"name": "alexpressve"'), 'bun.lock workspace name must match package.json');
  assert.ok(lockTxt.includes('"minimatch": "11.0.21"'));
  assert.ok(lockTxt.includes('"websocket-driver": "0.8.3"'));
});

test('Firebase Admin config: validates project_id, Render Secret File, inline JSON, duplicate init guard, and zero secret leakage', () => {
  assert.equal(resolveAdminProjectId({}), 'marketplaceomnicanal');
  assert.equal(
    resolveAdminDatabaseId({}),
    'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702'
  );

  // Generate an ephemeral RSA key in memory strictly for unit testing (never hardcoded!)
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const escapedKey = privateKey.replace(/\n/g, '\\n');

  const validSa = {
    type: 'service_account',
    project_id: 'marketplaceomnicanal',
    client_email: 'dummy-test@marketplaceomnicanal.iam.gserviceaccount.com',
    private_key: escapedKey,
  };

  // Strict type === 'service_account' required (missing or wrong type rejected)
  const missingType = { ...validSa } as Record<string, unknown>;
  delete missingType.type;
  const noTypeRes = validateServiceAccountJson(missingType, 'marketplaceomnicanal');
  assert.equal(noTypeRes.ok, false);
  assert.equal(noTypeRes.errorCode, 'invalid_service_account');

  for (const badType of ['authorized_user', '', null, 123, 'external_account']) {
    const badTypeRes = validateServiceAccountJson(
      { ...validSa, type: badType },
      'marketplaceomnicanal'
    );
    assert.equal(badTypeRes.ok, false);
    assert.equal(badTypeRes.errorCode, 'invalid_service_account');
  }

  // Invalid private_key cases rejected without leaking key material
  for (const badKey of [
    '',
    'not-a-pem-key',
    '-----BEGIN PRIVATE KEY-----\n   \n-----END PRIVATE KEY-----\n',
    '-----END PRIVATE KEY-----\nABC\n-----BEGIN PRIVATE KEY-----\n',
  ]) {
    const badKeyRes = validateServiceAccountJson(
      { ...validSa, private_key: badKey },
      'marketplaceomnicanal'
    );
    assert.equal(badKeyRes.ok, false);
    assert.equal(badKeyRes.errorCode, 'invalid_service_account');
    assert.ok(!badKeyRes.error?.includes('ABC'));
  }

  // Strict project_id match
  const validCheck = validateServiceAccountJson(validSa, 'marketplaceomnicanal');
  assert.equal(validCheck.ok, true);
  assert.equal(validCheck.normalized?.type, 'service_account');
  assert.ok(validCheck.normalized?.private_key.includes('\n'));
  const wrongProj = validateServiceAccountJson(
    { ...validSa, project_id: 'otro-proyecto-invalido' },
    'marketplaceomnicanal'
  );
  assert.equal(wrongProj.ok, false);
  assert.equal(wrongProj.errorCode, 'project_mismatch');
  assert.ok(!wrongProj.error?.includes('PRIVATE KEY'));

  // Missing credentials -> fail-closed
  const missing = detectCredentialCandidate({}, 'marketplaceomnicanal', '/nonexistent/render-secret.json');
  assert.equal(missing.source, 'none');
  assert.equal(missing.errorCode, 'missing_credentials');

  // Malformed inline JSON -> invalid_json without leaking input
  const badInline = detectCredentialCandidate(
    { FIREBASE_SERVICE_ACCOUNT_JSON: '{not-valid-secret-json' },
    'marketplaceomnicanal',
    '/nonexistent/render-secret.json'
  );
  assert.equal(badInline.source, 'none');
  assert.equal(badInline.errorCode, 'invalid_json');
  assert.ok(!badInline.error?.includes('not-valid-secret-json'));

  // Valid inline JSON -> service_account_inline_env
  const okInline = detectCredentialCandidate(
    { FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(validSa) },
    'marketplaceomnicanal',
    '/nonexistent/render-secret.json'
  );
  assert.equal(okInline.source, 'service_account_inline_env');
  assert.equal(okInline.inlineParsed?.project_id, 'marketplaceomnicanal');

  // Missing GOOGLE_APPLICATION_CREDENTIALS file -> file_not_found
  const missingFile = detectCredentialCandidate(
    { GOOGLE_APPLICATION_CREDENTIALS: '/tmp/does-not-exist-alexpressve-sa.json' },
    'marketplaceomnicanal',
    '/nonexistent/render-secret.json'
  );
  assert.equal(missingFile.source, 'none');
  assert.equal(missingFile.errorCode, 'file_not_found');

  // Render Secret File auto-discovery + explicit GOOGLE_APPLICATION_CREDENTIALS file
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-sa-test-'));
  const saFile = path.join(tmpDir, 'firebase-service-account.json');
  try {
    fs.writeFileSync(saFile, JSON.stringify(validSa), { mode: 0o600 });
    const viaGac = detectCredentialCandidate(
      { GOOGLE_APPLICATION_CREDENTIALS: saFile },
      'marketplaceomnicanal',
      '/nonexistent/render-secret.json'
    );
    assert.equal(viaGac.source, 'service_account_file');
    const viaRenderSecret = detectCredentialCandidate({}, 'marketplaceomnicanal', saFile);
    assert.equal(viaRenderSecret.source, 'render_secret_file');

    // Full singleton init test with synthetic key
    const origInline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const origGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    process.env.GOOGLE_APPLICATION_CREDENTIALS = saFile;
    resetFirebaseAdminForTests();
    const state1 = getFirebaseAdmin();
    assert.equal(state1.configured, true);
    assert.equal(state1.ready, true);
    assert.equal(state1.projectMatched, true);
    assert.equal(state1.databaseConfigured, true);
    assert.equal(state1.iamVerified, false, 'Unit tests must never claim live IAM is verified');
    assert.equal(state1.projectId, 'marketplaceomnicanal');
    assert.equal(state1.databaseId, 'ai-studio-alexpressve-f7494794-9142-4f1d-b2fa-6e8143272702');
    assert.equal(state1.errorCode, null);

    // Second call reuses singleton cleanly (no duplicate-app crash)
    resetFirebaseAdminForTests();
    const state2 = getFirebaseAdmin();
    assert.equal(state2.configured, true);
    assert.equal(state2.ready, true);
    assert.equal(state2.projectMatched, true);
    assert.equal(state2.iamVerified, false);

    if (origInline === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = origInline;
    if (origGac === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = origGac;
    resetFirebaseAdminForTests();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Canonical HMAC alignment & fail-closed before consuming Turnstile token', async () => {
  const testSecret = 'test_hmac_secret_min_16_chars_xyz';
  const normRif = normalizeIdentityDocument('RIF', makeValidRif('J', '31234567'));
  const regKey = deriveIdentityHmacKey(normRif, testSecret);
  const fiscalProtected = buildProtectedRifIdentifier('RIF', normRif.normalized, testSecret);
  assert.equal(fiscalProtected, `hmac:${regKey.slice(0, 24)}`);

  let siteverifyCalls = 0;
  const resMissingHmac = await executeSecureAccountRegistration(
    {
      accountType: 'comprador',
      turnstileToken: 'tok_dummy_1234567890_unused',
      email: 'test-no-hmac@example.com',
      password: 'Password123!',
      docType: 'CEDULA',
      docNumber: 'V-19876543',
      phone: '04121234567',
      address: 'Av. Bolívar, Caracas, Venezuela',
      location: { lat: 10.48, lng: -66.9, source: 'gps' },
      fullName: 'Usuario Prueba',
      birthDate: '1992-05-10',
      biometricConsentAccepted: true,
      refundPagoMovil: {
        bankName: 'Banesco',
        phone: '04121234567',
        documentId: 'V-19876543',
        holderName: 'Usuario Prueba',
      },
    },
    {
      turnstileSecret: 'dummy_turnstile_secret',
      allowedHostnames: ['strangeworldsh.github.io'],
      isProduction: true,
      identityHmacSecret: '',
      adminConfigured: false,
      db: null,
      auth: null,
      fetchFn: async () => {
        siteverifyCalls += 1;
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      },
    }
  );
  assert.equal(resMissingHmac.httpStatus, 503);
  assert.equal(resMissingHmac.body.code, 'identity_hmac_missing');
  assert.equal(siteverifyCalls, 0, 'Must NOT burn single-use Turnstile token when HMAC is missing');
});

test('Unified Firebase Admin readiness gate: buyer & merchant registration fail closed identically before Turnstile', async () => {
  const dummyDb = {} as Parameters<typeof isFirebaseAdminReady>[0]['db'];
  const dummyAuth = {} as Parameters<typeof isFirebaseAdminReady>[0]['auth'];
  const matchingApp = { options: { projectId: 'marketplaceomnicanal' } } as NonNullable<
    Parameters<typeof isFirebaseAdminReady>[0]['app']
  >;
  const wrongApp = { options: { projectId: 'otro-proyecto' } } as NonNullable<
    Parameters<typeof isFirebaseAdminReady>[0]['app']
  >;
  const emptyProjApp = { options: {} } as NonNullable<
    Parameters<typeof isFirebaseAdminReady>[0]['app']
  >;

  assert.equal(
    isFirebaseAdminReady({
      app: matchingApp,
      configured: true,
      projectMatched: false,
      databaseConfigured: true,
      db: dummyDb,
      auth: dummyAuth,
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: matchingApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: false,
      db: dummyDb,
      auth: dummyAuth,
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: matchingApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: null,
      auth: dummyAuth,
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: matchingApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: dummyDb,
      auth: null,
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: null,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: dummyDb,
      auth: dummyAuth,
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: wrongApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: dummyDb,
      auth: dummyAuth,
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: emptyProjApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: dummyDb,
      auth: dummyAuth,
    }),
    false
  );
  assert.equal(
    isFirebaseAdminReady({
      app: matchingApp,
      configured: true,
      projectMatched: true,
      databaseConfigured: true,
      db: dummyDb,
      auth: dummyAuth,
    }),
    true
  );

  const stubDb: RegistrationDbAdapter = {
    doc: (collectionPath, docId) => ({ id: docId, path: `${collectionPath}/${docId}` }),
    runTransaction: async () => {
      throw new Error('Should not execute Firestore transaction during failed gate or rejected Turnstile');
    },
    serverTimestamp: () => 'SERVER_TS',
  };
  const stubAuth: RegistrationAuthAdapter = {
    createUser: async () => {
      throw new Error('Should not create Auth user during failed gate or rejected Turnstile');
    },
    deleteUser: async () => {},
  };

  const buyerInput: BuyerSignupInput = {
    accountType: 'comprador',
    turnstileToken: 'tok_dummy_unified_gate_buyer_123',
    email: 'buyer-gate@example.com',
    password: 'Password123!',
    docType: 'CEDULA',
    docNumber: 'V-19876543',
    phone: '04121234567',
    address: 'Av. Bolívar, Caracas, Venezuela',
    location: { lat: 10.48, lng: -66.9, source: 'gps' },
    fullName: 'Comprador Prueba',
    birthDate: '1992-05-10',
    biometricConsentAccepted: true,
    refundPagoMovil: {
      bankName: 'Banesco',
      phone: '04121234567',
      documentId: 'V-19876543',
      holderName: 'Comprador Prueba',
    },
  };

  const merchantInput: MerchantSignupInput = {
    accountType: 'comercio',
    turnstileToken: 'tok_dummy_unified_gate_merchant_123',
    email: 'merchant-gate@example.com',
    password: 'Password123!',
    docType: 'RIF',
    docNumber: makeValidRif('J', '31234567'),
    representativeCedula: 'V-19876543',
    phone: '04121234567',
    address: 'Av. Bolívar, Caracas, Venezuela',
    location: { lat: 10.48, lng: -66.9, source: 'gps' },
    sellerName: 'Representante Legal',
    storeName: 'Tienda Gate Test',
    description: 'Tienda de prueba para verificación fail-closed.',
    deliveryEnabled: false,
    logoUrl: 'https://example.com/logo.png',
    payoutBank: 'Banesco',
    payoutPhone: '04121234567',
    payoutDocument: makeValidRif('J', '31234567'),
  };

  const testSecret = 'test_hmac_secret_min_16_chars_xyz';
  const cases = [
    {
      name: 'projectMatched=false',
      deps: {
        identityHmacSecret: testSecret,
        adminConfigured: true,
        adminProjectMatched: false,
        adminDatabaseConfigured: true,
        db: stubDb,
        auth: stubAuth,
      },
      expectedStatus: 503,
      expectedCode: 'firebase_admin_project_mismatch',
      expectedSiteverifyCalls: 0,
    },
    {
      name: 'databaseConfigured=false',
      deps: {
        identityHmacSecret: testSecret,
        adminConfigured: true,
        adminProjectMatched: true,
        adminDatabaseConfigured: false,
        db: stubDb,
        auth: stubAuth,
      },
      expectedStatus: 503,
      expectedCode: 'firebase_admin_database_unconfigured',
      expectedSiteverifyCalls: 0,
    },
    {
      name: 'missing HMAC',
      deps: {
        identityHmacSecret: '',
        adminConfigured: true,
        adminProjectMatched: true,
        adminDatabaseConfigured: true,
        db: stubDb,
        auth: stubAuth,
      },
      expectedStatus: 503,
      expectedCode: 'identity_hmac_missing',
      expectedSiteverifyCalls: 0,
    },
    {
      name: 'adminConfigured=false',
      deps: {
        identityHmacSecret: testSecret,
        adminConfigured: false,
        adminProjectMatched: true,
        adminDatabaseConfigured: true,
        db: null,
        auth: null,
      },
      expectedStatus: 503,
      expectedCode: 'firebase_admin_unconfigured',
      expectedSiteverifyCalls: 0,
    },
    {
      name: 'all checks valid -> proceeds to Turnstile',
      deps: {
        identityHmacSecret: testSecret,
        adminConfigured: true,
        adminProjectMatched: true,
        adminDatabaseConfigured: true,
        db: stubDb,
        auth: stubAuth,
      },
      expectedStatus: 403,
      expectedCode: 'turnstile_failed',
      expectedSiteverifyCalls: 1,
    },
  ];

  for (const input of [buyerInput, merchantInput]) {
    for (const tc of cases) {
      let siteverifyCalls = 0;
      const res = await executeSecureAccountRegistration(input, {
        turnstileSecret: 'dummy_turnstile_secret',
        allowedHostnames: ['strangeworldsh.github.io'],
        isProduction: true,
        ...tc.deps,
        fetchFn: async () => {
          siteverifyCalls += 1;
          return new Response(
            JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }),
            { status: 200 }
          );
        },
      });
      assert.equal(
        res.httpStatus,
        tc.expectedStatus,
        `${input.accountType} / ${tc.name} HTTP status mismatch`
      );
      assert.equal(
        res.body.code,
        tc.expectedCode,
        `${input.accountType} / ${tc.name} error code mismatch`
      );
      assert.equal(
        siteverifyCalls,
        tc.expectedSiteverifyCalls,
        `${input.accountType} / ${tc.name} Turnstile call count mismatch`
      );
    }
  }

  // Static audit: no permissive Firebase Admin checks remain in server.ts or server/securityRoutes.ts
  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.ok(!serverSrc.includes('adminState.configured && adminState.db'));
  assert.ok(!serverSrc.includes('!adminState.configured || !adminState.db'));
  assert.ok(serverSrc.includes('function buildSecureRegistrationAdminDeps('));
  assert.equal((serverSrc.match(/\.\.\.buildSecureRegistrationAdminDeps\(adminState\)/g) || []).length, 2);
  assert.ok((serverSrc.match(/isFirebaseAdminReady\(adminState\)/g) || []).length >= 7);

  const secRoutesSrc = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  assert.ok(secRoutesSrc.includes('isFirebaseAdminReady(adminState)'));
  assert.ok(!secRoutesSrc.includes('if (!configured || !db)'));
});

// ---------------------------------------------------------------------------
// 4. PHASE 2 HARDENING REGRESSION TESTS
// ---------------------------------------------------------------------------

test('Firebase Admin: rejects pre-existing default app without projectId', async () => {
  const origInline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const origGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;

  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const validSa = {
    type: 'service_account',
    project_id: 'marketplaceomnicanal',
    client_email: 'dummy-test@marketplaceomnicanal.iam.gserviceaccount.com',
    private_key: privateKey,
  };

  resetFirebaseAdminForTests();
  await Promise.all(getApps().map((app) => deleteApp(app)));
  const rogueApp = initializeApp({});
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify(validSa);
  try {
    const state = getFirebaseAdmin();
    assert.equal(state.configured, false);
    assert.equal(state.ready, false);
    assert.equal(state.projectMatched, false);
    assert.equal(state.errorCode, 'project_mismatch');
    assert.equal(isFirebaseAdminReady(state), false);
  } finally {
    await deleteApp(rogueApp).catch(() => {});
    if (origInline === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = origInline;
    if (origGac === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = origGac;
    resetFirebaseAdminForTests();
  }
});

test('IDENTITY_HMAC_SECRET: enforces >=32 bytes, Shannon entropy, and rejects weak/example secrets', () => {
  const doc = normalizeIdentityDocument('CEDULA', 'V-19876543');
  const docVariant = normalizeIdentityDocument('CEDULA', 'v.19 876 543');
  assert.equal(doc.canonicalKeyInput, docVariant.canonicalKeyInput);

  const weakSecrets = [
    '',
    '   ',
    'short_secret',
    '16_bytes_only_ab',
    'xK9!mP2$qR7#vN4@zL8%tW1&bF6*cD3', // 31 bytes (just below 32!)
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'abababababababababababababababababab',
    '123456789012345678901234567890123456',
    '0123456789abcdef0123456789abcdef',
    'abcdefghijklmnopabcdefghijklmnop',
    'changeme_production_key_0123456789abcd',
    'your-secret-value-here-1234567890abcd',
    'replace-me-with-real-secret-key-98765',
    'placeholder_secret_1234567890abcdefgh',
    'example_hmac_key_that_is_very_long_99',
    'default_secret_value_for_server_hmac!',
    'my_super_secret_key_for_hmac_hashing!',
  ];
  for (const weak of weakSecrets) {
    assert.equal(isValidIdentityHmacSecret(weak), false, `Expected weak secret "${weak}" invalid`);
    assert.equal(validateIdentityHmacSecret(weak).ok, false);
    assert.throws(
      () => deriveIdentityHmacKey(doc, weak),
      `Expected weak secret "${weak}" to be rejected`
    );
  }

  const randomB64 = crypto.randomBytes(32).toString('base64url');
  const randomHex = crypto.randomBytes(32).toString('hex');
  assert.equal(isValidIdentityHmacSecret(randomB64), true);
  assert.equal(isValidIdentityHmacSecret(randomHex), true);
  const k1 = deriveIdentityHmacKey(doc, randomB64);
  const k2 = deriveIdentityHmacKey(docVariant, randomB64);
  assert.equal(k1, k2);
  assert.match(k1, /^[a-f0-9]{64}$/);
});

test('Turnstile: validates challenge_ts freshness (accepts valid, rejects expired, future skew, malformed)', async () => {
  const makeDeps = (challengeTs: string) => ({
    secret: 'test-secret-not-real',
    allowedHostnames: ['strangeworldsh.github.io'],
    isProduction: true,
    replayCache: new InMemoryTurnstileReplayCache(),
    fetchFn: makeMockFetch(200, {
      success: true,
      action: 'buyer_register',
      hostname: 'strangeworldsh.github.io',
      challenge_ts: challengeTs,
    }),
  });

  const fresh = await verifyTurnstileSiteverifyToken(
    { token: 'tok_ts_fresh_1234567890_ok', expectedAction: 'buyer_register' },
    makeDeps(new Date(Date.now() - 15_000).toISOString())
  );
  assert.equal(fresh.httpStatus, 200);
  assert.equal(fresh.body.ok, true);

  const expired = await verifyTurnstileSiteverifyToken(
    { token: 'tok_ts_expired_1234567890', expectedAction: 'buyer_register' },
    makeDeps(new Date(Date.now() - 6 * 60 * 1000).toISOString())
  );
  assert.equal(expired.httpStatus, 403);
  assert.equal(expired.body.ok, false);
  assert.deepEqual(expired.body.codes, ['challenge-expired']);

  const future = await verifyTurnstileSiteverifyToken(
    { token: 'tok_ts_future_1234567890', expectedAction: 'buyer_register' },
    makeDeps(new Date(Date.now() + 2 * 60 * 1000).toISOString())
  );
  assert.equal(future.httpStatus, 403);
  assert.equal(future.body.ok, false);
  assert.deepEqual(future.body.codes, ['challenge-expired']);

  const malformed = await verifyTurnstileSiteverifyToken(
    { token: 'tok_ts_bad_fmt_1234567890', expectedAction: 'buyer_register' },
    makeDeps('not-a-valid-iso-timestamp')
  );
  assert.equal(malformed.httpStatus, 403);
  assert.equal(malformed.body.ok, false);
  assert.deepEqual(malformed.body.codes, ['invalid-challenge-ts']);
});

test('Proof URL sanitization: enforces trusted HTTPS storage hosts, magic bytes, and size limits', () => {
  // Valid trusted HTTPS storage providers
  assert.equal(isSafeProofUrl('https://storage.googleapis.com/bucket/proof.jpg'), true);
  assert.equal(isSafeProofUrl('https://firebasestorage.googleapis.com/v0/b/proj/o/proof.png?alt=media'), true);
  assert.equal(isSafeProofUrl('https://res.cloudinary.com/demo/image/upload/v1/comprobante.jpg'), true);
  assert.equal(isSafeProofUrl('https://marketplaceomnicanal.firebasestorage.app/o/proof.pdf'), true);

  // Valid complete minimal raster/PDF data URLs with authentic headers, structures, and trailers
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1, 0);
  ihdrData.writeUInt32BE(1, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const ihdrChunk = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from('IHDR', 'ascii'),
    ihdrData,
    Buffer.from([0x90, 0x77, 0x53, 0xde]),
  ]);
  const iendChunk = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  const validPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ihdrChunk,
    iendChunk,
  ]).toString('base64');
  const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]).toString('base64');
  const validPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n', 'ascii').toString('base64');
  assert.equal(isSafeProofUrl(`data:image/png;base64,${validPng}`), true);
  assert.equal(isSafeProofUrl(`data:image/jpeg;base64,${validJpg}`), true);
  assert.equal(isSafeProofUrl(`data:application/pdf;base64,${validPdf}`), true);

  // Truncated header-only or polyglot/scripted payloads MUST be rejected
  const truncatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]).toString('base64');
  const truncatedJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
  const truncatedPdf = Buffer.from('%PDF-1.4\n%missing-eof', 'ascii').toString('base64');
  const scriptedPdf = Buffer.from('%PDF-1.4\n/OpenAction << /S /JavaScript /JS (app.alert(1)) >>\n%%EOF', 'ascii').toString('base64');
  const polyglotJpg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from('<script>alert(1)</script>', 'ascii'),
    Buffer.from([0xff, 0xd9]),
  ]).toString('base64');

  for (const unsafe of [
    '',
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
    'http://res.cloudinary.com/demo/image/upload/v1/proof.jpg',
    'http://localhost:3000/comprobante.png',
    'https://evil.example.com/proof.jpg',
    'https://127.0.0.1/proof.jpg',
    'https://169.254.169.254/latest/meta-data/',
    'https://user:pass@res.cloudinary.com/demo/image/upload/proof.jpg',
    'https://res.cloudinary.com:8443/demo/image/upload/proof.jpg',
    'https://evil-firebasestorage.app/proof.jpg',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
    `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`,
    `data:image/png;base64,${truncatedPng}`,
    `data:image/jpeg;base64,${truncatedJpg}`,
    `data:image/jpeg;base64,${polyglotJpg}`,
    `data:application/pdf;base64,${truncatedPdf}`,
    `data:application/pdf;base64,${scriptedPdf}`,
    `data:application/pdf;base64,${validPng}`,
    `data:image/png;base64,${Buffer.alloc(380_000, 0x89).toString('base64')}`,
    'ftp://example.com/proof.png',
    'file:///etc/passwd',
    'not a url at all',
  ]) {
    assert.equal(isSafeProofUrl(unsafe), false, `Expected unsafe URL "${unsafe.slice(0, 60)}" to be rejected`);
  }
});

test('Commission integer-cent math: exact 20/80/0 split with zero rounding drift', () => {
  const cases = [
    { products: 19.99, delivery: 4.5, rate: 52.35 },
    { products: 33.33, delivery: 0, rate: 61.12 },
    { products: 0.01, delivery: 2.0, rate: 50 },
    { products: 100.0, delivery: 15.0, rate: 48.9 },
    { products: 14.95, delivery: 3.75, rate: 55.25 },
  ];
  for (const tc of cases) {
    const fin = calculateSubOrderFinancials(tc.products, tc.delivery, tc.rate);
    const prodCents = Math.round(tc.products * 100);
    const delivCents = Math.round(tc.delivery * 100);
    const commCents = Math.round(fin.alExpressCommissionUsd * 100);
    const storeCents = Math.round(fin.storeNetProductsUsd * 100);
    const totalCents = Math.round(fin.totalChargeUsd * 100);
    assert.equal(commCents + storeCents, prodCents, `20/80 split drift on ${tc.products}`);
    assert.equal(totalCents, prodCents + delivCents, `Total charge drift on ${tc.products}+${tc.delivery}`);
  }
  const zeroDeliveryCheck = calculateSubOrderFinancials(100, 25, 50);
  assert.equal(zeroDeliveryCheck.alExpressCommissionUsd, 20);
  assert.equal(zeroDeliveryCheck.storeNetProductsUsd, 80);
  assert.equal(zeroDeliveryCheck.deliveryCostUsd, 25);
  assert.equal(zeroDeliveryCheck.totalChargeUsd, 125);
});

test('Checkout & Fiado server guards: reject duplicate merchant groups, bad rate, NaN stock; validate-checkout requires items', async () => {
  const makeStubDb = (stockVal: unknown = 10) => {
    const docs = new Map<string, Record<string, unknown>>([
      ['compradores_alexpress/buyer_1', { kyc_estado: 'approved', cuenta_suspendida: false, nombre_completo: 'Buyer' }],
      [
        'tiendas_publicas/store-a',
        { vendedor_uid: 'merch_1', slug: 'store-a', nombre_tienda: 'Store A', delivery_habilitado: true, delivery_modo: 'free' },
      ],
      [
        'productos_alexpress/prod_1',
        { vendedor_uid: 'merch_1', nombre: 'Harina', precio_usd: 5, stock: stockVal, estado_aprobacion: 'approved' },
      ],
    ]);
    const refFor = (col: string, id: string) => ({ path: `${col}/${id}`, id });
    return {
      collection: (col: string) => ({
        doc: (id?: string) => refFor(col, id || 'auto_1'),
        where: () => ({ limit: () => ({ path: col, docs: [] }) }),
      }),
      runTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          get: async (ref: { path: string }) => {
            const data = docs.get(ref.path);
            return { exists: Boolean(data), data: () => data, docs: [] };
          },
          set: () => {},
          update: () => {},
        }),
    } as unknown as Firestore;
  };

  // Duplicate merchant group rejected in Order
  await assert.rejects(
    () =>
      executeCreateOrderTransaction(makeStubDb(10), {
        uid: 'buyer_1',
        idempotencyKey: 'idem_dup_merch_1234',
        cleanAddress: 'Av. Bolívar, Caracas',
        lat: 10.48,
        lng: -66.9,
        paymentMethod: 'pago_movil',
        paymentBankOrigin: 'Banesco',
        cleanRef: '123456',
        paymentDateTime: '2026-12-23T10:00',
        cleanProofUrl: 'https://example.com/proof.jpg',
        rate: 50,
        rateSource: 'bcv_oficial',
        groups: [
          { merchantId: 'merch_1', storeSlug: 'store-a', items: [{ productId: 'prod_1', quantity: 1 }] },
          { merchantId: 'merch_1', storeSlug: 'store-a', items: [{ productId: 'prod_1', quantity: 1 }] },
        ],
      }),
    (err: { status?: number; message?: string }) =>
      err.status === 400 && Boolean(err.message?.includes('duplicar'))
  );

  // Non-finite exchange rate rejected in Order
  await assert.rejects(
    () =>
      executeCreateOrderTransaction(makeStubDb(10), {
        uid: 'buyer_1',
        idempotencyKey: 'idem_bad_rate_1234',
        cleanAddress: 'Av. Bolívar, Caracas',
        lat: 10.48,
        lng: -66.9,
        paymentMethod: 'pago_movil',
        paymentBankOrigin: 'Banesco',
        cleanRef: '123456',
        paymentDateTime: '2026-12-23T10:00',
        cleanProofUrl: 'https://example.com/proof.jpg',
        rate: Number.NaN,
        rateSource: 'bcv_oficial',
        groups: [{ merchantId: 'merch_1', storeSlug: 'store-a', items: [{ productId: 'prod_1', quantity: 1 }] }],
      }),
    (err: { status?: number }) => err.status === 503
  );

  // Duplicate merchant group rejected in Fiado
  await assert.rejects(
    () =>
      executeCreateFiadoTransaction(makeStubDb(10), {
        uid: 'buyer_1',
        idempotencyKey: 'idem_fiado_dup_1234',
        cleanAddress: 'Av. Bolívar, Caracas',
        lat: 10.48,
        lng: -66.9,
        notes: 'Test',
        rate: 50,
        groups: [
          { merchantId: 'merch_1', storeSlug: 'store-a', items: [{ productId: 'prod_1', quantity: 1 }] },
          { merchantId: 'merch_1', storeSlug: 'store-a', items: [{ productId: 'prod_1', quantity: 1 }] },
        ],
      }),
    (err: { status?: number; message?: string }) =>
      err.status === 400 && Boolean(err.message?.includes('duplicar'))
  );

  // NaN stock rejected in Fiado
  await assert.rejects(
    () =>
      executeCreateFiadoTransaction(makeStubDb(Number.NaN), {
        uid: 'buyer_1',
        idempotencyKey: 'idem_fiado_nan_1234',
        cleanAddress: 'Av. Bolívar, Caracas',
        lat: 10.48,
        lng: -66.9,
        notes: 'Test',
        rate: 50,
        groups: [{ merchantId: 'merch_1', storeSlug: 'store-a', items: [{ productId: 'prod_1', quantity: 1 }] }],
      }),
    (err: { status?: number; message?: string }) =>
      err.status === 409 && Boolean(err.message?.includes('Stock insuficiente'))
  );

  // Static verification of /api/orders/validate-checkout in server.ts
  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  const startIdx = serverSrc.indexOf("app.post('/api/orders/validate-checkout'");
  assert.ok(startIdx > 0, 'validate-checkout route must exist');
  const block = serverSrc.slice(startIdx, startIdx + 9000);
  assert.ok(block.includes('!Array.isArray(g.items) || g.items.length === 0'));
  assert.ok(block.includes('seenMerchants'));
  assert.ok(block.includes('aggregatedItems'));
  assert.ok(!block.includes('Number(g.productsSubtotalUsd'));
});

test('Identity reservation uses atomic tx.create() for new documents', async () => {
  const store = new Map<string, Record<string, unknown>>();
  const createdPaths: string[] = [];
  const setPaths: string[] = [];

  const spyDb: RegistrationDbAdapter = {
    doc: (col, id) => ({ id, path: `${col}/${id}` }),
    serverTimestamp: () => 'SERVER_TS',
    runTransaction: async (fn) =>
      fn({
        get: async (ref) => {
          const data = store.get(ref.path);
          return { exists: Boolean(data), data: () => data };
        },
        create: (ref, data) => {
          if (store.has(ref.path)) throw new Error('ALREADY_EXISTS');
          createdPaths.push(ref.path);
          store.set(ref.path, data);
        },
        set: (ref, data) => {
          setPaths.push(ref.path);
          store.set(ref.path, data);
        },
        update: (ref, data) => {
          const cur = store.get(ref.path) || {};
          store.set(ref.path, { ...cur, ...data });
        },
        delete: (ref) => {
          store.delete(ref.path);
        },
      }),
  };

  const spyAuth: RegistrationAuthAdapter = {
    createUser: async () => ({ uid: 'uid_new_buyer_1' }),
    deleteUser: async () => {},
  };

  const res = await executeSecureAccountRegistration(
    {
      accountType: 'comprador',
      turnstileToken: 'tok_valid_tx_create_1234567890',
      email: 'tx-create-test@example.com',
      password: 'Password123!',
      docType: 'CEDULA',
      docNumber: 'V-18765432',
      phone: '04121234567',
      address: 'Av. Bolívar, Caracas, Venezuela',
      location: { lat: 10.48, lng: -66.9, source: 'gps' },
      fullName: 'Comprador TxCreate',
      birthDate: '1991-03-14',
      biometricConsentAccepted: true,
      refundPagoMovil: {
        bankName: 'Banesco',
        phone: '04121234567',
        documentId: 'V-18765432',
        holderName: 'Comprador TxCreate',
      },
    },
    {
      turnstileSecret: 'dummy_turnstile_secret',
      allowedHostnames: ['strangeworldsh.github.io'],
      isProduction: true,
      identityHmacSecret: crypto.randomBytes(32).toString('base64url'),
      adminConfigured: true,
      adminProjectMatched: true,
      adminDatabaseConfigured: true,
      db: spyDb,
      auth: spyAuth,
      fetchFn: makeMockFetch(200, {
        success: true,
        action: 'signup_buyer',
        hostname: 'strangeworldsh.github.io',
        challenge_ts: new Date().toISOString(),
      }),
    }
  );

  assert.equal(res.httpStatus, 201);
  assert.equal(res.body.ok, true);
  assert.ok(
    createdPaths.some((p) => p.startsWith('identidades_registradas/')),
    'First-time identity reservation must call tx.create()'
  );
  assert.ok(
    !setPaths.some((p) => p.startsWith('identidades_registradas/')),
    'First-time identity reservation must NOT call tx.set()'
  );
});

test('Concurrent duplicate identity registration: strictly one succeeds (201) and one gets 409', async () => {
  const store = new Map<string, Record<string, unknown>>();
  let authUsersCreated = 0;

  const atomicDb: RegistrationDbAdapter = {
    doc: (col, id) => ({ id, path: `${col}/${id}` }),
    serverTimestamp: () => 'SERVER_TS',
    runTransaction: async (fn) => {
      // Simulate real serialized transaction commit with optimistic conflict retry check
      const staged = new Map<string, { op: 'create' | 'set' | 'update' | 'delete'; data?: Record<string, unknown> }>();
      const out = await fn({
        get: async (ref) => {
          await Promise.resolve();
          const data = store.get(ref.path);
          return { exists: Boolean(data), data: () => (data ? structuredClone(data) : undefined) };
        },
        create: (ref, data) => {
          if (store.has(ref.path) || staged.has(ref.path)) {
            throw Object.assign(new Error('ALREADY_EXISTS'), { code: 'ALREADY_EXISTS' });
          }
          staged.set(ref.path, { op: 'create', data: structuredClone(data) });
        },
        set: (ref, data) => {
          staged.set(ref.path, { op: 'set', data: structuredClone(data) });
        },
        update: (ref, data) => {
          const cur = store.get(ref.path) || {};
          staged.set(ref.path, { op: 'update', data: { ...structuredClone(cur), ...structuredClone(data) } });
        },
        delete: (ref) => {
          staged.set(ref.path, { op: 'delete' });
        },
      });
      for (const [k, v] of staged.entries()) {
        if (v.op === 'create' && store.has(k)) {
          const dupErr = new Error('ALREADY_EXISTS') as Error & { code?: string };
          dupErr.code = 'identity_duplicate';
          throw dupErr;
        }
      }
      for (const [k, v] of staged.entries()) {
        if (v.op === 'delete') store.delete(k);
        else store.set(k, v.data || {});
      }
      return out;
    },
  };

  const sharedSecret = crypto.randomBytes(32).toString('base64url');
  const makeBuyerReq = (email: string, tok: string) =>
    executeSecureAccountRegistration(
      {
        accountType: 'comprador',
        turnstileToken: tok,
        email,
        password: 'Password123!',
        docType: 'CEDULA',
        docNumber: 'V-19123456',
        phone: '04121234567',
        address: 'Av. Bolívar, Caracas, Venezuela',
        location: { lat: 10.48, lng: -66.9, source: 'gps' },
        fullName: 'Comprador Concurrente',
        birthDate: '1993-07-20',
        biometricConsentAccepted: true,
        refundPagoMovil: {
          bankName: 'Banesco',
          phone: '04121234567',
          documentId: 'V-19123456',
          holderName: 'Comprador Concurrente',
        },
      },
      {
        turnstileSecret: 'dummy_turnstile_secret',
        allowedHostnames: ['strangeworldsh.github.io'],
        isProduction: true,
        identityHmacSecret: sharedSecret,
        adminConfigured: true,
        adminProjectMatched: true,
        adminDatabaseConfigured: true,
        db: atomicDb,
        auth: {
          createUser: async () => {
            authUsersCreated += 1;
            return { uid: `uid_race_${authUsersCreated}` };
          },
          deleteUser: async () => {},
        },
        fetchFn: makeMockFetch(200, {
          success: true,
          action: 'signup_buyer',
          hostname: 'strangeworldsh.github.io',
          challenge_ts: new Date().toISOString(),
        }),
      }
    );

  const [r1, r2] = await Promise.all([
    makeBuyerReq('race-1@example.com', 'tok_race_unique_buyer_1_123456'),
    makeBuyerReq('race-2@example.com', 'tok_race_unique_buyer_2_123456'),
  ]);

  const statuses = [r1.httpStatus, r2.httpStatus].sort();
  assert.deepEqual(statuses, [201, 409]);
  assert.equal(authUsersCreated, 1, 'Only the winning reservation may create a Firebase Auth user');
});

test('Exchange rate fail-closed: orders & Fiado never fall back to rate = 1', () => {
  const secSrc = fs.readFileSync('server/securityRoutes.ts', 'utf8');
  assert.ok(!secSrc.includes('rateInfo.rate > 0 ? rateInfo.rate : 1'));
  assert.ok(
    (secSrc.match(/code: 'EXCHANGE_RATE_UNAVAILABLE'/g) || []).length >= 2,
    'Both /api/orders/create and /api/orders/fiado/create must fail closed with 503 EXCHANGE_RATE_UNAVAILABLE'
  );
  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.ok(!serverSrc.includes("(process.env.IDENTITY_HMAC_SECRET || '').trim().length < 16"));
  assert.ok(!serverSrc.includes("(process.env.IDENTITY_HMAC_SECRET || '').trim().length >= 16"));
  assert.ok(serverSrc.includes('isValidIdentityHmacSecret(process.env.IDENTITY_HMAC_SECRET'));
  assert.ok(serverSrc.includes('validateIdentityHmacSecret(process.env.IDENTITY_HMAC_SECRET'));
});
