import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_SUPER_ADMIN_EMAILS,
  isDefaultSuperAdminEmail,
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
import { planAdminClaimReconciliation } from '../scripts/admin-claims-planner.mjs';

const ROOT = process.cwd();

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

// 1 & 2: Both super-admin emails verified succeed as super_admin
test('1-2. Both carlosescalonash@gmail.com and strangeworldsh@gmail.com are recognized as verified super_admin', () => {
  assert.deepEqual(
    [...DEFAULT_SUPER_ADMIN_EMAILS].sort(),
    ['carlosescalonash@gmail.com', 'strangeworldsh@gmail.com']
  );

  for (const email of DEFAULT_SUPER_ADMIN_EMAILS) {
    assert.equal(isDefaultSuperAdminEmail(email), true);
    assert.equal(isDefaultSuperAdminEmail(email.toUpperCase()), true);
    assert.equal(
      isSuperAdminClaimOrBootstrap({ email, emailVerified: true }),
      true,
      `Expected verified ${email} to have super_admin access`
    );
  }
});

// 3: Unverified emails are denied super_admin access
test('3. Unverified super-admin emails are strictly denied', () => {
  for (const email of DEFAULT_SUPER_ADMIN_EMAILS) {
    assert.equal(isSuperAdminClaimOrBootstrap({ email, emailVerified: false }), false);
    assert.equal(isSuperAdminClaimOrBootstrap({ email, emailVerified: undefined }), false);
  }
  assert.equal(
    isSuperAdminClaimOrBootstrap({
      email: 'carlosescalonash@gmail.com',
      emailVerified: false,
      admin: true,
      role: 'super_admin',
    }),
    false
  );
  assert.equal(
    isSuperAdminClaimOrBootstrap({
      email: 'strangeworldsh@gmail.com',
      emailVerified: false,
      admin: true,
      role: 'super_admin',
    }),
    false
  );
});

// 4: Sync planner never downgrades either super_admin to admin
test('4. admin-claims-planner keeps BOTH default accounts as super_admin and never downgrades strangeworldsh', () => {
  const plan = planAdminClaimReconciliation({
    adminDocs: [
      { uid: 'uCarlos', activo: true, rol: 'admin' },
      { uid: 'uStrange', activo: true, rol: 'admin' },
    ],
    authUsers: [
      {
        uid: 'uCarlos',
        email: 'carlosescalonash@gmail.com',
        emailVerified: true,
        customClaims: { admin: true, role: 'admin' },
      },
      {
        uid: 'uStrange',
        email: 'strangeworldsh@gmail.com',
        emailVerified: true,
        customClaims: { admin: true, role: 'super_admin' },
      },
      {
        uid: 'uStrangeUnverified',
        email: 'strangeworldsh@gmail.com',
        emailVerified: false,
        customClaims: {},
      },
    ],
  });

  const carlos = plan.actions.find((a: { uid: string }) => a.uid === 'uCarlos');
  assert.equal(carlos?.shouldBeAdmin, true);
  assert.equal(carlos?.nextRole, 'super_admin');

  // strangeworldsh already had super_admin claim -> must stay unchanged as super_admin (never downgraded)
  const strange = plan.actions.find((a: { uid: string }) => a.uid === 'uStrange');
  assert.equal(strange?.kind, 'unchanged');
  assert.equal(strange?.shouldBeAdmin, true);
  assert.equal(strange?.nextRole, 'super_admin');

  // unverified must never get claims
  const unverified = plan.actions.find((a: { uid: string }) => a.uid === 'uStrangeUnverified');
  assert.equal(unverified, undefined);
});

// 5 & 6: Non-admin cannot become super_admin or invoke recovery revoke
test('5-6. Non-admin users are denied super_admin checks and recovery endpoint enforces isSuperAdmin', () => {
  assert.equal(
    isSuperAdminClaimOrBootstrap({ email: 'attacker@gmail.com', emailVerified: true }),
    false
  );
  assert.equal(
    isSuperAdminClaimOrBootstrap({
      email: 'regularadmin@alexpressve.com',
      emailVerified: true,
      admin: true,
      role: 'admin',
    }),
    false
  );

  const serverSrc = readProjectFile('server.ts');
  const recoverBlockStart = serverSrc.indexOf("'/api/admin/device-lock/recover-revoke'");
  assert.ok(recoverBlockStart > 0, 'Expected /api/admin/device-lock/recover-revoke route');
  const recoverBlock = serverSrc.slice(recoverBlockStart, recoverBlockStart + 1800);
  assert.match(recoverBlock, /if \(!role\.isAdmin \|\| !role\.isSuperAdmin\)/);
  assert.match(recoverBlock, /Solo un Super Admin verificado puede ejecutar la recuperación de dispositivos/);
});

// 7 & 11: Super-admin can revoke an obsolete device at 7/7 and recover access
test('7 & 11. Super-admin can revoke an old device at 7/7 and then bind a new device cleanly', () => {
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
  assert.equal(blocked.nextDevices.length, 7);

  const revocation = applyAdminDeviceRevocation({
    existingDevices: existing,
    revokedDevices: [],
    targetDeviceId: 'dev_1',
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    reason: 'Equipo antiguo reemplazado',
    nowIso: '2026-12-27T12:05:00.000Z',
  });
  assert.equal(revocation.ok, true);
  if (!revocation.ok) return;
  assert.equal(revocation.nextDevices.length, 6);
  assert.equal(revocation.nextRevokedDevices.length, 1);
  assert.equal(revocation.nextRevokedDevices[0].id, 'dev_1');

  const unlocked = resolveAdminDeviceDecision({
    existingDevices: revocation.nextDevices,
    revokedDevices: revocation.nextRevokedDevices,
    deviceId: 'dev_8',
    deviceName: 'Nuevo Laptop',
    userAgent: 'Chrome/140',
    currentIp: '190.120.2.8',
    nowIso: '2026-12-27T12:06:00.000Z',
    bindIfMissing: true,
  });
  assert.equal(unlocked.allowed, true);
  assert.equal(unlocked.firstBinding, true);
  assert.equal(unlocked.nextDevices.length, 7);
  assert.ok(unlocked.nextDevices.some((d) => d.id === 'dev_8'));
  assert.ok(!unlocked.nextDevices.some((d) => d.id === 'dev_1'));
});

// 8: Revoked device cannot silently re-bind
test('8. Revoked device is rejected with ADMIN_DEVICE_REVOKED and cannot re-bind automatically', () => {
  const revoked: AdminRevokedDeviceRecord[] = [
    {
      id: 'dev_stolen',
      nombre: 'Laptop Perdida',
      revocado_at: '2026-12-27T10:00:00.000Z',
      revocado_por_uid: 'sa_1',
      revocado_por_email: 'strangeworldsh@gmail.com',
      motivo: 'Equipo extraviado',
    },
  ];
  const decision = resolveAdminDeviceDecision({
    existingDevices: [makeDevice(1), makeDevice(99, { id: 'dev_stolen' })],
    revokedDevices: revoked,
    deviceId: 'dev_stolen',
    deviceName: 'Laptop Perdida',
    userAgent: 'Chrome/140',
    currentIp: '190.120.9.9',
    nowIso: '2026-12-27T12:00:00.000Z',
    bindIfMissing: true,
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.code, 'ADMIN_DEVICE_REVOKED');
  assert.equal(decision.shouldPersist, false);
  assert.ok(!decision.nextDevices.some((d) => d.id === 'dev_stolen'));
});

// 9: Device deduplication keeps latest ping and prevents duplicate entries consuming quota
test('9. Duplicate device IDs are deduplicated and do not waste device slots', () => {
  const dupes = [
    makeDevice(1, { ultimo_ping_at: '2026-12-01T00:00:00.000Z', ultimo_acceso_ip: '10.0.0.1' }),
    makeDevice(1, { ultimo_ping_at: '2026-12-20T00:00:00.000Z', ultimo_acceso_ip: '10.0.0.2' }),
    makeDevice(2),
  ];
  const deduped = deduplicateAdminDevices(dupes);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].ultimo_acceso_ip, '10.0.0.2');

  const staleStatus = evaluateAdminDeviceStatus(
    makeDevice(5, { ultimo_ping_at: '2026-01-01T00:00:00.000Z' }),
    Date.parse('2026-12-27T00:00:00.000Z')
  );
  const activeStatus = evaluateAdminDeviceStatus(
    makeDevice(6, { ultimo_ping_at: '2026-12-26T00:00:00.000Z' }),
    Date.parse('2026-12-27T00:00:00.000Z')
  );
  assert.equal(staleStatus, 'obsoleto');
  assert.equal(activeStatus, 'activo');
});

// 10: Exact limit is 7 — 7 allowed, 8 rejected
test('10. Exact device limit is 7 (7th succeeds, 8th is rejected)', () => {
  assert.equal(MAX_ADMIN_DEVICES, 7);
  const six = Array.from({ length: 6 }, (_, i) => makeDevice(i + 1));
  const seventh = resolveAdminDeviceDecision({
    existingDevices: six,
    revokedDevices: [],
    deviceId: 'dev_7',
    deviceName: 'Equipo 7',
    userAgent: 'Safari/18',
    currentIp: '190.120.1.7',
    nowIso: '2026-12-27T12:00:00.000Z',
    bindIfMissing: true,
  });
  assert.equal(seventh.allowed, true);
  assert.equal(seventh.nextDevices.length, 7);

  const eighth = resolveAdminDeviceDecision({
    existingDevices: seventh.nextDevices,
    revokedDevices: [],
    deviceId: 'dev_8',
    deviceName: 'Equipo 8',
    userAgent: 'Firefox/132',
    currentIp: '190.120.1.8',
    nowIso: '2026-12-27T12:01:00.000Z',
    bindIfMissing: true,
  });
  assert.equal(eighth.allowed, false);
  assert.equal(eighth.code, 'ADMIN_DEVICE_LOCKED');
  assert.match(eighth.reason || '', /\(7\/7\)/);
});

// 12: Frontend and backend use MAX_ADMIN_DEVICES = 7 and have zero hardcoded 3/3 strings
test('12. Frontend, backend, and rules agree on MAX_ADMIN_DEVICES = 7 with zero hardcoded 3/3 messages', () => {
  const appSrc = readProjectFile('src/App.tsx');
  const apiSrc = readProjectFile('src/lib/api.ts');
  const serverSrc = readProjectFile('server.ts');
  const rulesSrc = readProjectFile('firestore.rules');
  const consoleSrc = readProjectFile('console.txt');

  assert.match(apiSrc, /export const MAX_ADMIN_DEVICES = 7;/);
  assert.match(serverSrc, /MAX_ADMIN_DEVICES = 7|from '\.\/server\/adminDevices\.ts'/);
  assert.match(rulesSrc, /data\.max_dispositivos == 7/);
  assert.equal(rulesSrc, consoleSrc, 'console.txt must stay byte-identical to firestore.rules');

  assert.doesNotMatch(appSrc, /3\/3/);
  assert.doesNotMatch(appSrc, /máximo 3/i);
  assert.doesNotMatch(appSrc, /hasta 3/i);
  assert.doesNotMatch(serverSrc, /3 dispositivos/i);
});

// 13: Auth error codes are never masked as device-limit errors
test('13. Frontend distinguishes auth/verification/claims/revoked/temporary errors from device limit reached', () => {
  const appSrc = readProjectFile('src/App.tsx');
  for (const status of [
    'unauthorized',
    'email_unverified',
    'claims_outdated',
    'revoked',
    'limit_reached',
    'temporary_error',
  ]) {
    assert.ok(appSrc.includes(`'${status}'`), `App.tsx must handle status '${status}'`);
  }
  assert.ok(appSrc.includes('Correo electrónico no verificado'));
  assert.ok(appSrc.includes('Permisos administrativos desactualizados (Custom Claims)'));
  assert.ok(appSrc.includes('Dispositivo revocado'));
  assert.ok(appSrc.includes('Acceso administrativo no autorizado'));
});

// 14 & 15: Audit logs for device binding/revocation and zero ephemeral memory fallback
test('14-15. Device lock binds/revocations are audited and no single-instance memory fallback exists', () => {
  const serverSrc = readProjectFile('server.ts');
  assert.doesNotMatch(serverSrc, /adminDeviceMemoryFallback/);
  assert.match(serverSrc, /ADMIN_DEVICE_REVOKED/);
  assert.match(serverSrc, /audit_logs/);
  assert.match(serverSrc, /TEMPORARY_FIREBASE_ERROR/);
  assert.match(serverSrc, /\/api\/admin\/device-lock\/list/);
  assert.match(serverSrc, /\/api\/admin\/device-lock\/recover-revoke/);
});
