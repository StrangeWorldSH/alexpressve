import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_SUPER_ADMIN_EMAILS,
  diagnoseOfficialSuperAdmin,
  isAdminClaimOrBootstrap,
  isDefaultSuperAdminEmail,
  isOfficialSuperAdminIdentity,
  isSuperAdminClaimOrBootstrap,
} from '../server/firebaseAdmin.ts';
import {
  MAX_ADMIN_DEVICES,
  applyAdminDeviceRevocation,
  deduplicateAdminDevices,
  evaluateAdminDeviceStatus,
  resolveAdminDeviceDecision,
  type AdminDeviceEntryRecord,
  type AdminRevokedDeviceRecord,
} from '../server/adminDevices.ts';
import { resolveVerifiedAdminFromClaims } from '../server/fiscal.ts';
import { planAdminClaimReconciliation } from '../scripts/admin-claims-planner.mjs';

const ROOT = process.cwd();
const TEST_CARLOS_UID = 'uid_carlos_permanent_001';
const TEST_STRANGE_UID = 'uid_strange_permanent_002';
const TEST_ENV = {
  SUPER_ADMIN_UID_CARLOS: TEST_CARLOS_UID,
  SUPER_ADMIN_UID_STRANGE: TEST_STRANGE_UID,
};
const TEST_UID_MAP = {
  'carlosescalonash@gmail.com': TEST_CARLOS_UID,
  'strangeworldsh@gmail.com': TEST_STRANGE_UID,
};

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function makeDevice(n: number, overrides: Partial<AdminDeviceEntryRecord> = {}): AdminDeviceEntryRecord {
  const iso = new Date(Date.UTC(2026, 11, Math.min(28, 1 + n), 12, 0, 0)).toISOString();
  return {
    id: `dev_${n}`,
    nombre: `Equipo ${n}`,
    ua: `Mozilla/5.0 Device-${n}`,
    ip: `190.120.1.${n}`,
    vinculado_at: iso,
    ultimo_acceso_ip: `190.120.1.${n}`,
    ultimo_ping_at: iso,
    ...overrides,
  };
}

// 1-2: carlosescalonash@gmail.com is super_admin with emailVerified=true AND emailVerified=false
test('1-2. carlosescalonash@gmail.com is super_admin with matching permanent UID regardless of emailVerified', () => {
  assert.deepEqual(
    [...DEFAULT_SUPER_ADMIN_EMAILS].sort(),
    ['carlosescalonash@gmail.com', 'strangeworldsh@gmail.com']
  );
  assert.equal(isDefaultSuperAdminEmail('carlosescalonash@gmail.com'), true);

  for (const emailVerified of [true, false, undefined]) {
    assert.equal(
      isOfficialSuperAdminIdentity(TEST_CARLOS_UID, 'carlosescalonash@gmail.com', TEST_ENV),
      true
    );
    assert.equal(
      isAdminClaimOrBootstrap(
        { uid: TEST_CARLOS_UID, email: 'carlosescalonash@gmail.com', emailVerified },
        TEST_ENV
      ),
      true
    );
    assert.equal(
      isSuperAdminClaimOrBootstrap(
        { uid: TEST_CARLOS_UID, email: 'CARLOSESCALONASH@GMAIL.COM', emailVerified },
        TEST_ENV
      ),
      true
    );
    const fiscalAuth = resolveVerifiedAdminFromClaims({
      claims: { uid: TEST_CARLOS_UID, email: 'carlosescalonash@gmail.com', emailVerified },
      bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
      authorizedSuperAdminUids: TEST_UID_MAP,
    });
    assert.equal(fiscalAuth.ok, true);
    if (fiscalAuth.ok) assert.equal(fiscalAuth.role, 'super_admin');
  }
});

// 3-4: strangeworldsh@gmail.com is super_admin with emailVerified=true AND emailVerified=false
test('3-4. strangeworldsh@gmail.com is super_admin with matching permanent UID regardless of emailVerified', () => {
  assert.equal(isDefaultSuperAdminEmail('strangeworldsh@gmail.com'), true);

  for (const emailVerified of [true, false, undefined]) {
    assert.equal(
      isOfficialSuperAdminIdentity(TEST_STRANGE_UID, 'strangeworldsh@gmail.com', TEST_ENV),
      true
    );
    assert.equal(
      isAdminClaimOrBootstrap(
        { uid: TEST_STRANGE_UID, email: 'strangeworldsh@gmail.com', emailVerified },
        TEST_ENV
      ),
      true
    );
    assert.equal(
      isSuperAdminClaimOrBootstrap(
        { uid: TEST_STRANGE_UID, email: 'STRANGEWORLDSH@GMAIL.COM', emailVerified },
        TEST_ENV
      ),
      true
    );
    const fiscalAuth = resolveVerifiedAdminFromClaims({
      claims: { uid: TEST_STRANGE_UID, email: 'strangeworldsh@gmail.com', emailVerified },
      bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
      authorizedSuperAdminUids: TEST_UID_MAP,
    });
    assert.equal(fiscalAuth.ok, true);
    if (fiscalAuth.ok) assert.equal(fiscalAuth.role, 'super_admin');
  }
});

// 5-6: Spoofed email, missing configured UID, or mismatched UID MUST fail closed
test('5-6. Spoofed emails, missing configured UID, and mismatched UIDs are strictly rejected (fail-closed)', () => {
  // Email-only without configured UID -> FAIL CLOSED (even if emailVerified=true!)
  assert.equal(
    diagnoseOfficialSuperAdmin(TEST_CARLOS_UID, 'carlosescalonash@gmail.com', {}),
    'uid_not_configured'
  );
  assert.equal(
    isAdminClaimOrBootstrap(
      { uid: TEST_CARLOS_UID, email: 'carlosescalonash@gmail.com', emailVerified: true },
      {}
    ),
    false
  );
  assert.equal(
    isSuperAdminClaimOrBootstrap(
      { uid: TEST_STRANGE_UID, email: 'strangeworldsh@gmail.com', emailVerified: true },
      {}
    ),
    false
  );

  // Different UID pretending to use either official email -> FAIL CLOSED
  assert.equal(
    diagnoseOfficialSuperAdmin('attacker_uid_999', 'carlosescalonash@gmail.com', TEST_ENV),
    'uid_mismatch'
  );
  assert.equal(
    isAdminClaimOrBootstrap(
      { uid: 'attacker_uid_999', email: 'carlosescalonash@gmail.com', emailVerified: true, admin: true },
      TEST_ENV
    ),
    false
  );
  assert.equal(
    isSuperAdminClaimOrBootstrap(
      {
        uid: 'attacker_uid_999',
        email: 'strangeworldsh@gmail.com',
        emailVerified: true,
        admin: true,
        role: 'super_admin',
        official_super_admin: true,
      },
      TEST_ENV
    ),
    false
  );

  // Reverse check: configured official UID paired with an unexpected email -> FAIL CLOSED
  assert.equal(
    diagnoseOfficialSuperAdmin(TEST_CARLOS_UID, 'impostor@evil.com', TEST_ENV),
    'uid_mismatch'
  );
  assert.equal(
    isAdminClaimOrBootstrap(
      { uid: TEST_CARLOS_UID, email: 'impostor@evil.com', emailVerified: true, admin: true },
      TEST_ENV
    ),
    false
  );

  // Non-official identity with forged official_super_admin claim -> FAIL CLOSED
  assert.equal(
    isAdminClaimOrBootstrap(
      {
        uid: 'random_user_123',
        email: 'random@gmail.com',
        emailVerified: true,
        admin: true,
        role: 'super_admin',
        official_super_admin: true,
      },
      TEST_ENV
    ),
    false
  );

  // Regular (non-official) admins still require emailVerified === true
  assert.equal(
    isAdminClaimOrBootstrap(
      { uid: 'reg_admin_1', email: 'staff@alexpressve.com', admin: true, emailVerified: false },
      TEST_ENV
    ),
    false
  );
  assert.equal(
    isAdminClaimOrBootstrap(
      { uid: 'reg_admin_1', email: 'staff@alexpressve.com', admin: true, emailVerified: true },
      TEST_ENV
    ),
    true
  );

  // Fiscal helper also rejects missing/mismatched UID
  assert.equal(
    resolveVerifiedAdminFromClaims({
      claims: { uid: 'attacker_uid_999', email: 'carlosescalonash@gmail.com', emailVerified: true },
      bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
      authorizedSuperAdminUids: TEST_UID_MAP,
    }).ok,
    false
  );
  assert.equal(
    resolveVerifiedAdminFromClaims({
      claims: { uid: TEST_CARLOS_UID, email: 'carlosescalonash@gmail.com', emailVerified: true },
      bootstrapSuperAdminEmail: 'carlosescalonash@gmail.com',
      authorizedSuperAdminUids: {},
    }).ok,
    false
  );
});

// 7: Fake admins_alexpress doc NEVER grants permissions (client + server + rules)
test('7. Fake admins_alexpress document cannot grant privileges and self-creation is forbidden', () => {
  const rulesSrc = readProjectFile('firestore.rules');
  const apiSrc = readProjectFile('src/lib/api.ts');
  const serverSrc = readProjectFile('server.ts');

  const adminsBlockStart = rulesSrc.indexOf('match /admins_alexpress/{uid}');
  assert.ok(adminsBlockStart > 0);
  const adminsBlock = rulesSrc.slice(adminsBlockStart, adminsBlockStart + 600);
  assert.match(adminsBlock, /allow create:\s*if isSuperAdmin\(\)/);
  assert.doesNotMatch(adminsBlock, /isDefaultAdminEmail/);

  // Client detectUserContext never promotes from email alone or Firestore doc alone
  assert.doesNotMatch(apiSrc, /if \(isDefaultSuperAdmin && emailVerified\)/);
  assert.doesNotMatch(apiSrc, /else if \(isDefaultAdminEmail\(email\)\)/);
  assert.match(apiSrc, /claimAdmin && claimRole === 'super_admin' && claimOfficialSuperAdmin/);

  // Server never promotes from Firestore doc when token claims don't match
  assert.match(serverSrc, /Diagnostic-only check: NEVER grants access from mutable Firestore docs/);
});

// 8-9: Max 7 devices preserved, revocation & super-admin recovery still work, revoked cannot re-bind
test('8-9. Exact 7-device limit, deduplication, revocation, recovery, and revoked-device block work', () => {
  assert.equal(MAX_ADMIN_DEVICES, 7);

  const dupes = [
    makeDevice(1, { ultimo_ping_at: '2026-12-01T00:00:00.000Z', ultimo_acceso_ip: '10.0.0.1' }),
    makeDevice(1, { ultimo_ping_at: '2026-12-20T00:00:00.000Z', ultimo_acceso_ip: '10.0.0.2' }),
    makeDevice(2),
  ];
  assert.equal(deduplicateAdminDevices(dupes).length, 2);
  assert.equal(
    evaluateAdminDeviceStatus(
      makeDevice(5, { ultimo_ping_at: '2026-01-01T00:00:00.000Z' }),
      Date.parse('2026-12-27T00:00:00.000Z')
    ),
    'obsoleto'
  );

  const existing = Array.from({ length: 7 }, (_, i) => makeDevice(i + 1));
  const blocked = resolveAdminDeviceDecision({
    existingDevices: existing,
    revokedDevices: [],
    deviceId: 'dev_8',
    deviceName: 'Nuevo Laptop',
    userAgent: 'Chrome/140',
    currentIp: '190.120.2.8',
    nowIso: '2026-12-27T12:00:00.000Z',
    bindIfMissing: true,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'ADMIN_DEVICE_LOCKED');

  const revocation = applyAdminDeviceRevocation({
    existingDevices: existing,
    revokedDevices: [],
    targetDeviceId: 'dev_1',
    actorUid: TEST_CARLOS_UID,
    actorEmail: 'carlosescalonash@gmail.com',
    reason: 'Equipo antiguo reemplazado',
    nowIso: '2026-12-27T12:05:00.000Z',
  });
  assert.equal(revocation.ok, true);
  if (!revocation.ok) return;
  assert.equal(revocation.nextDevices.length, 6);

  // Revoked device cannot silently re-bind
  const revoked: AdminRevokedDeviceRecord[] = revocation.nextRevokedDevices;
  const rebind = resolveAdminDeviceDecision({
    existingDevices: revocation.nextDevices,
    revokedDevices: revoked,
    deviceId: 'dev_1',
    deviceName: 'Equipo 1',
    userAgent: 'Chrome/140',
    currentIp: '190.120.9.9',
    nowIso: '2026-12-27T12:06:00.000Z',
    bindIfMissing: true,
  });
  assert.equal(rebind.allowed, false);
  assert.equal(rebind.code, 'ADMIN_DEVICE_REVOKED');

  // New device succeeds once slot is freed
  const unlocked = resolveAdminDeviceDecision({
    existingDevices: revocation.nextDevices,
    revokedDevices: revoked,
    deviceId: 'dev_8',
    deviceName: 'Nuevo Laptop',
    userAgent: 'Chrome/140',
    currentIp: '190.120.2.8',
    nowIso: '2026-12-27T12:06:00.000Z',
    bindIfMissing: true,
  });
  assert.equal(unlocked.allowed, true);
  assert.equal(unlocked.nextDevices.length, 7);
});

// 10: All administrative endpoints require backend auth, no memory fallback, no hardcoded 3/3
test('10. Backend endpoints enforce UID-bound auth, audit logs, and frontend separates all error states', () => {
  const serverSrc = readProjectFile('server.ts');
  const appSrc = readProjectFile('src/App.tsx');

  assert.doesNotMatch(serverSrc, /adminDeviceMemoryFallback/);
  assert.match(serverSrc, /ADMIN_UID_NOT_CONFIGURED/);
  assert.match(serverSrc, /ADMIN_UID_MISMATCH/);
  assert.match(serverSrc, /ADMIN_DEVICE_REVOKED/);
  assert.match(serverSrc, /audit_logs/);
  assert.match(serverSrc, /TEMPORARY_FIREBASE_ERROR/);

  const recoverBlockStart = serverSrc.indexOf("'/api/admin/device-lock/recover-revoke'");
  assert.ok(recoverBlockStart > 0);
  const recoverBlock = serverSrc.slice(recoverBlockStart, recoverBlockStart + 800);
  assert.match(recoverBlock, /if \(!role\.isAdmin \|\| !role\.isSuperAdmin\)/);

  assert.doesNotMatch(appSrc, /3\/3/);
  assert.doesNotMatch(appSrc, /máximo 3/i);
  assert.doesNotMatch(appSrc, /hasta 3/i);
  for (const status of [
    'unauthorized',
    'email_unverified',
    'claims_outdated',
    'uid_not_configured',
    'uid_mismatch',
    'revoked',
    'limit_reached',
    'temporary_error',
  ]) {
    assert.ok(appSrc.includes(`'${status}'`), `App.tsx must handle status '${status}'`);
  }
});

// 11: Planner preserves unrelated legitimate Custom Claims and never grants on mismatch
test('11. admin-claims-planner grants both UID-verified super admins (emailVerified false/true), preserves unrelated claims, and blocks mismatches', () => {
  const plan = planAdminClaimReconciliation({
    adminDocs: [{ uid: 'uRegularAdmin', activo: true, rol: 'admin' }],
    authUsers: [
      {
        uid: TEST_CARLOS_UID,
        email: 'carlosescalonash@gmail.com',
        emailVerified: false,
        customClaims: { tier: 'founder', betaFeature: true, admin: true, role: 'admin' },
      },
      {
        uid: TEST_STRANGE_UID,
        email: 'strangeworldsh@gmail.com',
        emailVerified: false,
        customClaims: { org: 'alexpressve', customFlag: 42 },
      },
      {
        uid: 'uSpoofCarlos',
        email: 'carlosescalonash@gmail.com',
        emailVerified: true,
        customClaims: { customer: true },
      },
      {
        uid: 'uRegularAdmin',
        email: 'staff@alexpressve.com',
        emailVerified: true,
        customClaims: { department: 'ops' },
      },
    ],
    authorizedSuperAdminUids: TEST_UID_MAP,
  });

  const carlos = plan.actions.find((a: { uid: string }) => a.uid === TEST_CARLOS_UID);
  const carlosClaims = carlos?.nextClaims as Record<string, unknown>;
  assert.equal(carlos?.shouldBeAdmin, true);
  assert.equal(carlos?.nextRole, 'super_admin');
  assert.equal(carlosClaims?.official_super_admin, true);
  assert.equal(carlosClaims?.tier, 'founder');
  assert.equal(carlosClaims?.betaFeature, true);

  const strange = plan.actions.find((a: { uid: string }) => a.uid === TEST_STRANGE_UID);
  const strangeClaims = strange?.nextClaims as Record<string, unknown>;
  assert.equal(strange?.shouldBeAdmin, true);
  assert.equal(strange?.nextRole, 'super_admin');
  assert.equal(strangeClaims?.official_super_admin, true);
  assert.equal(strangeClaims?.org, 'alexpressve');
  assert.equal(strangeClaims?.customFlag, 42);

  const spoof = plan.actions.find((a: { uid: string }) => a.uid === 'uSpoofCarlos');
  const spoofClaims = spoof?.nextClaims as Record<string, unknown>;
  assert.equal(spoof?.kind, 'uid_mismatch');
  assert.equal(spoof?.shouldBeAdmin, false);
  assert.equal(spoofClaims?.admin, undefined);
  assert.equal(spoofClaims?.customer, true);

  const reg = plan.actions.find((a: { uid: string }) => a.uid === 'uRegularAdmin');
  const regClaims = reg?.nextClaims as Record<string, unknown>;
  assert.equal(reg?.shouldBeAdmin, true);
  assert.equal(reg?.nextRole, 'admin');
  assert.equal(regClaims?.official_super_admin, undefined);
  assert.equal(regClaims?.department, 'ops');
});

// 12: firestore.rules and console.txt remain byte-for-byte identical with no email-only admin bypass
test('12. firestore.rules and console.txt are byte-identical and enforce signed Custom Claims only', () => {
  const rulesSrc = readProjectFile('firestore.rules');
  const consoleSrc = readProjectFile('console.txt');

  assert.equal(rulesSrc, consoleSrc, 'console.txt must match firestore.rules byte-for-byte');
  assert.match(rulesSrc, /function isOfficialSuperAdmin\(\)/);
  assert.match(rulesSrc, /request\.auth\.token\.get\('official_super_admin', false\) == true/);
  assert.doesNotMatch(rulesSrc, /function isBootstrapSuperAdmin\(\)/);
  assert.doesNotMatch(rulesSrc, /function isDefaultAdminEmail\(\)/);
  assert.match(rulesSrc, /data\.max_dispositivos == 7/);
});
