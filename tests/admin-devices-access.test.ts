import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { isDefaultSuperAdminEmail, normalizeAdminEmail, resolveAdminDirectoryAuthorization } from '../server/firebaseAdmin.ts';
import { resolveVerifiedAdminFromClaims } from '../server/fiscal.ts';
import {
  MAX_ADMIN_DEVICES, applyAdminDeviceRevocation, deduplicateAdminDevices,
  evaluateAdminDeviceStatus, resolveAdminDeviceDecision,
  type AdminDeviceEntryRecord, type AdminRevokedDeviceRecord,
} from '../server/adminDevices.ts';
const ROOT = process.cwd();
function readProjectFile(p: string): string { return fs.readFileSync(path.join(ROOT, p), 'utf8'); }
function makeDirectoryDb(records: Record<string, Record<string, unknown>>, shouldThrow = false) {
  return { collection: (name: string) => ({ doc: (email: string) => ({ get: async () => {
    if (shouldThrow) throw new Error('Firestore unavailable');
    const value = name === 'admins_alexpress' ? records[email] : undefined;
    return { exists: Boolean(value), data: () => value };
  } }) }) } as unknown as Parameters<typeof resolveAdminDirectoryAuthorization>[0];
}
function makeDevice(n: number, overrides: Partial<AdminDeviceEntryRecord> = {}): AdminDeviceEntryRecord {
  const iso = new Date(Date.UTC(2026, 11, Math.min(28, 1 + n), 12, 0, 0)).toISOString();
  return { id: `dev_${n}`, nombre: `Equipo ${n}`, ua: `Mozilla/5.0 Device-${n}`,
    ip: `190.120.1.${n}`, vinculado_at: iso, ultimo_acceso_ip: `190.120.1.${n}`,
    ultimo_ping_at: iso, ...overrides };
}

test('official super-admin authorization is an exact normalized email allowlist', async () => {
  assert.equal(normalizeAdminEmail(' CARLOSESCALONASH@GMAIL.COM '), 'carlosescalonash@gmail.com');
  assert.equal(isDefaultSuperAdminEmail('CARLOSESCALONASH@gmail.com'), true);
  assert.equal(isDefaultSuperAdminEmail('strangeworldsh@gmail.com'), true);
  assert.equal(isDefaultSuperAdminEmail('attacker@gmail.com'), false);
  const db = makeDirectoryDb({}, true);
  for (const email of ['carlosescalonash@gmail.com', 'STRANGEWORLDSH@GMAIL.COM']) {
    const auth = await resolveAdminDirectoryAuthorization(db, email);
    assert.equal(auth.isAdmin, true); assert.equal(auth.isSuperAdmin, true);
    assert.equal(auth.role, 'super_admin');
  }
});

test('regular admin requires active matching email-keyed record with role admin; errors deny access', async () => {
  const db = makeDirectoryDb({
    'staff@alexpressve.com': { uid: 'staff_uid', email: 'staff@alexpressve.com', nombre: 'Staff', rol: 'admin', activo: true },
    'inactive@alexpressve.com': { uid: 'inactive_uid', email: 'inactive@alexpressve.com', rol: 'admin', activo: false },
    'spoof@alexpressve.com': { uid: 'spoof_uid', email: 'spoof@alexpressve.com', rol: 'super_admin', activo: true },
    'mismatch@alexpressve.com': { uid: 'mismatch_uid', email: 'other@alexpressve.com', rol: 'admin', activo: true },
  });
  const active = await resolveAdminDirectoryAuthorization(db, ' STAFF@ALEXPRESSVE.COM ');
  assert.equal(active.isAdmin, true); assert.equal(active.isSuperAdmin, false);
  assert.equal(active.role, 'admin'); assert.equal(active.displayName, 'Staff');
  for (const email of ['inactive@alexpressve.com', 'spoof@alexpressve.com', 'mismatch@alexpressve.com', 'missing@alexpressve.com']) {
    assert.equal((await resolveAdminDirectoryAuthorization(db, email)).isAdmin, false, email);
  }
  assert.equal((await resolveAdminDirectoryAuthorization(makeDirectoryDb({}, true), 'staff@alexpressve.com')).isAdmin, false);
});

test('fiscal admin context accepts official email or server-confirmed directory admin only', () => {
  const official = resolveVerifiedAdminFromClaims({ claims: { uid: 'official_uid', email: 'carlosescalonash@gmail.com' } });
  assert.equal(official.ok, true);
  if (official.ok) { assert.equal(official.role, 'super_admin'); assert.equal(official.verifiedBy, 'firebase_official_email_allowlist'); }
  const regular = resolveVerifiedAdminFromClaims({
    claims: { uid: 'staff_uid', email: 'staff@alexpressve.com' }, isFirestoreAdmin: true, isFirestoreSuperAdmin: false,
  });
  assert.equal(regular.ok, true);
  if (regular.ok) { assert.equal(regular.role, 'admin'); assert.equal(regular.verifiedBy, 'firebase_admin_directory'); }
  const forged = resolveVerifiedAdminFromClaims({
    claims: { uid: 'buyer_uid', email: 'buyer@example.com' }, isFirestoreAdmin: false, isFirestoreSuperAdmin: true,
  });
  assert.equal(forged.ok, false);
});

test('admin device limit, deduplication, revocation, and revoked-device block remain enforced', () => {
  assert.equal(MAX_ADMIN_DEVICES, 7);
  const dupes = [
    makeDevice(1, { ultimo_ping_at: '2026-12-01T00:00:00.000Z', ultimo_acceso_ip: '10.0.0.1' }),
    makeDevice(1, { ultimo_ping_at: '2026-12-20T00:00:00.000Z', ultimo_acceso_ip: '10.0.0.2' }), makeDevice(2),
  ];
  assert.equal(deduplicateAdminDevices(dupes).length, 2);
  assert.equal(evaluateAdminDeviceStatus(makeDevice(5, { ultimo_ping_at: '2026-01-01T00:00:00.000Z' }), Date.parse('2026-12-27T00:00:00.000Z')), 'obsoleto');
  const existing = Array.from({ length: 7 }, (_, i) => makeDevice(i + 1));
  const blocked = resolveAdminDeviceDecision({ existingDevices: existing, revokedDevices: [], deviceId: 'dev_8',
    deviceName: 'Nuevo Laptop', userAgent: 'Chrome/140', currentIp: '190.120.2.8',
    nowIso: '2026-12-27T12:00:00.000Z', bindIfMissing: true });
  assert.equal(blocked.allowed, false); assert.equal(blocked.code, 'ADMIN_DEVICE_LOCKED');
  const revoked = applyAdminDeviceRevocation({ existingDevices: existing, revokedDevices: [], targetDeviceId: 'dev_1',
    actorUid: 'official_uid', actorEmail: 'carlosescalonash@gmail.com', reason: 'Equipo antiguo reemplazado',
    nowIso: '2026-12-27T12:05:00.000Z' });
  assert.equal(revoked.ok, true); if (!revoked.ok) return;
  assert.equal(revoked.nextDevices.length, 6);
  const deniedRebind = resolveAdminDeviceDecision({ existingDevices: revoked.nextDevices,
    revokedDevices: revoked.nextRevokedDevices as AdminRevokedDeviceRecord[], deviceId: 'dev_1',
    deviceName: 'Equipo 1', userAgent: 'Chrome/140', currentIp: '190.120.9.9',
    nowIso: '2026-12-27T12:06:00.000Z', bindIfMissing: true });
  assert.equal(deniedRebind.allowed, false); assert.equal(deniedRebind.code, 'ADMIN_DEVICE_REVOKED');
  const allowed = resolveAdminDeviceDecision({ existingDevices: revoked.nextDevices,
    revokedDevices: revoked.nextRevokedDevices as AdminRevokedDeviceRecord[], deviceId: 'dev_8',
    deviceName: 'Nuevo Laptop', userAgent: 'Chrome/140', currentIp: '190.120.2.8',
    nowIso: '2026-12-27T12:06:00.000Z', bindIfMissing: true });
  assert.equal(allowed.allowed, true); assert.equal(allowed.nextDevices.length, 7);
});

test('client, backend, Firestore, and Storage consistently use email directory authorization', () => {
  const api = readProjectFile('src/lib/api.ts'), app = readProjectFile('src/App.tsx');
  const consoleSrc = readProjectFile('src/components/AdminConsole.tsx'), server = readProjectFile('server.ts');
  const rules = readProjectFile('firestore.rules'), consoleRules = readProjectFile('console.txt');
  const storage = readProjectFile('storage.rules');
  assert.match(api, /COLLECTIONS\.ADMINS, email/);
  assert.match(api, /isDefaultSuperAdminEmail\(email\)/);
  assert.match(consoleSrc, /adminRemoveAdminRole\(a\.email\)/);
  assert.doesNotMatch(consoleSrc, /value="super_admin"/);
  assert.doesNotMatch(app, /Custom Claims|claims_outdated|uid_not_configured|uid_mismatch/);
  assert.match(server, /resolveAdminDirectoryAuthorization/);
  assert.match(rules, /function isDirectoryAdmin\(email\)/);
  assert.match(storage, /function isDirectoryAdmin\(email\)/);
  assert.equal(rules, consoleRules);
  assert.doesNotMatch(rules, /email not in/);
});

test('claims migration utilities are no longer runtime dependencies or package commands', () => {
  const pkg = JSON.parse(readProjectFile('package.json')) as { scripts: Record<string, string> };
  const runtime = ['server.ts','server/firebaseAdmin.ts','server/fiscal.ts','src/lib/api.ts','src/App.tsx','src/components/AdminConsole.tsx'].map(readProjectFile);
  const oldPlannerName = 'planAdminClaim' + 'Reconciliation';
  assert.equal(Object.values(pkg.scripts).some(v => /sync-admin-claims|admin-claims-planner/.test(v)), false);
  assert.equal(runtime.some(v => v.includes(oldPlannerName) || v.includes('sync-admin-claims')), false);
});
