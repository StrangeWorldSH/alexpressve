/**
 * Pure reconciliation planner for Firebase Auth Custom Claims (`admin`, `role`, `official_super_admin`).
 * Shared between `scripts/sync-admin-claims.mjs` and automated unit tests.
 *
 * SECURITY CONTRACT:
 * - Official super admins (`carlosescalonash@gmail.com`, `strangeworldsh@gmail.com`) MUST be bound
 *   to their permanent Firebase Auth UIDs (`SUPER_ADMIN_UID_CARLOS`, `SUPER_ADMIN_UID_STRANGE`).
 * - When email AND permanent UID match, BOTH accounts receive:
 *     `{ ...existingClaims, admin: true, role: 'super_admin', official_super_admin: true }`
 *   regardless of `emailVerified` (`true` or `false`).
 * - If an expected UID is missing/invalid or does not match the Auth user's UID or email,
 *   the planner fails closed (NO grant) and reports an explicit diagnostic action.
 * - Non-official accounts keep their existing `/admins_alexpress` reconciliation rules and NEVER
 *   receive `official_super_admin: true`.
 * - Unrelated legitimate Custom Claims are ALWAYS preserved.
 */

export const BOOTSTRAP_SUPER_ADMIN_EMAIL = 'carlosescalonash@gmail.com';
export const DEFAULT_ADMIN_EMAILS = Object.freeze([
  'carlosescalonash@gmail.com',
  'strangeworldsh@gmail.com',
]);

export const OFFICIAL_SUPER_ADMIN_ENV_MAP = Object.freeze({
  'carlosescalonash@gmail.com': 'SUPER_ADMIN_UID_CARLOS',
  'strangeworldsh@gmail.com': 'SUPER_ADMIN_UID_STRANGE',
});

const FIREBASE_UID_RE = /^[a-zA-Z0-9_-]{6,128}$/;

export function isValidFirebaseUid(uid) {
  return typeof uid === 'string' && FIREBASE_UID_RE.test(uid.trim());
}

/**
 * Resolves configured permanent UIDs for the two official super-admin emails.
 * Empty, missing, or malformed entries resolve to `null` (fail-closed).
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveAuthorizedSuperAdminUids(env = process.env) {
  /** @type {Record<string, string | null>} */
  const resolved = {};
  for (const email of DEFAULT_ADMIN_EMAILS) {
    const envKey = OFFICIAL_SUPER_ADMIN_ENV_MAP[email];
    const raw = env?.[envKey];
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    resolved[email] = isValidFirebaseUid(trimmed) ? trimmed : null;
  }
  return resolved;
}

/**
 * Computes exact grants, updates, revocations, stale/orphaned claims, and
 * UID/email mismatch diagnostics without modifying any external state.
 *
 * @param {{
 *   adminDocs: Array<{ uid: string; activo?: boolean; rol?: string }>;
 *   authUsers: Array<{
 *     uid: string;
 *     email?: string;
 *     emailVerified?: boolean;
 *     customClaims?: Record<string, unknown> | null;
 *   }>;
 *   authorizedSuperAdminUids?: Record<string, string | null | undefined>;
 *   bootstrapEmail?: string;
 * }} params
 */
export function planAdminClaimReconciliation({
  adminDocs,
  authUsers,
  authorizedSuperAdminUids = {},
}) {
  const adminDocMap = new Map();
  for (const doc of adminDocs) {
    if (doc && typeof doc.uid === 'string' && doc.uid.trim()) {
      adminDocMap.set(doc.uid.trim(), doc);
    }
  }

  /** @type {Map<string, string | null>} */
  const expectedUidByEmail = new Map();
  /** @type {Map<string, string>} */
  const expectedEmailByUid = new Map();

  for (const email of DEFAULT_ADMIN_EMAILS) {
    const rawUid = authorizedSuperAdminUids?.[email];
    const cleanUid = isValidFirebaseUid(rawUid) ? rawUid.trim() : null;
    expectedUidByEmail.set(email, cleanUid);
    if (cleanUid) {
      expectedEmailByUid.set(cleanUid, email);
    }
  }

  const actions = [];
  const missingAuthUids = [];
  const uidDiscrepancies = [];
  const seenAuthUids = new Set();

  for (const user of authUsers) {
    seenAuthUids.add(user.uid);
    const doc = adminDocMap.get(user.uid);
    const currentClaims =
      user.customClaims && typeof user.customClaims === 'object' ? { ...user.customClaims } : {};
    const hasAdminClaim = currentClaims.admin === true;
    const hasRoleClaim = typeof currentClaims.role === 'string' && currentClaims.role.length > 0;
    const hasOfficialClaim = currentClaims.official_super_admin === true;
    const normalizedEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';

    const isOfficialEmail = expectedUidByEmail.has(normalizedEmail);
    const expectedUidForEmail = isOfficialEmail ? expectedUidByEmail.get(normalizedEmail) : null;
    const expectedEmailForUid = expectedEmailByUid.get(user.uid) || null;

    // 1. Official email WITHOUT configured UID -> fail closed, report diagnostic, NEVER grant.
    if (isOfficialEmail && !expectedUidForEmail) {
      uidDiscrepancies.push({
        uid: user.uid,
        email: normalizedEmail,
        kind: 'uid_not_configured',
        envVar: OFFICIAL_SUPER_ADMIN_ENV_MAP[normalizedEmail],
        reason: `Falta configurar ${OFFICIAL_SUPER_ADMIN_ENV_MAP[normalizedEmail]} con el UID permanente de ${normalizedEmail}.`,
      });
      actions.push({
        uid: user.uid,
        email: user.email || '',
        kind: 'uid_not_configured',
        isStale: false,
        reason: `UID permanente no configurado (${OFFICIAL_SUPER_ADMIN_ENV_MAP[normalizedEmail]}); acceso bloqueado en cerrado`,
        nextClaims: { ...currentClaims },
        shouldBeAdmin: false,
        nextRole: null,
      });
      continue;
    }

    // 2. Official email WITH mismatched UID -> fail closed, report security alert, NEVER grant.
    if (isOfficialEmail && expectedUidForEmail && user.uid !== expectedUidForEmail) {
      uidDiscrepancies.push({
        uid: user.uid,
        email: normalizedEmail,
        kind: 'uid_mismatch',
        expectedUid: expectedUidForEmail,
        reason: `El UID ${user.uid} no coincide con el UID permanente esperado (${expectedUidForEmail}) para ${normalizedEmail}.`,
      });
      actions.push({
        uid: user.uid,
        email: user.email || '',
        kind: 'uid_mismatch',
        isStale: false,
        reason: `Discrepancia de UID para ${normalizedEmail} (esperado ${expectedUidForEmail}); no se otorgan privilegios`,
        nextClaims: { ...currentClaims },
        shouldBeAdmin: false,
        nextRole: null,
      });
      continue;
    }

    // 3. Configured official UID WITH unexpected email -> fail closed, report security alert.
    if (expectedEmailForUid && normalizedEmail !== expectedEmailForUid) {
      uidDiscrepancies.push({
        uid: user.uid,
        email: normalizedEmail,
        kind: 'email_mismatch',
        expectedEmail: expectedEmailForUid,
        reason: `El UID ${user.uid} esperaba el correo ${expectedEmailForUid}, pero Firebase Auth tiene "${normalizedEmail}".`,
      });
      actions.push({
        uid: user.uid,
        email: user.email || '',
        kind: 'email_mismatch',
        isStale: false,
        reason: `Discrepancia de correo para el UID oficial ${user.uid}; no se otorgan privilegios`,
        nextClaims: { ...currentClaims },
        shouldBeAdmin: false,
        nextRole: null,
      });
      continue;
    }

    // 4. Verified official permanent UID + exact email -> super_admin regardless of emailVerified!
    const isVerifiedOfficialSuperAdmin =
      isOfficialEmail && Boolean(expectedUidForEmail) && user.uid === expectedUidForEmail;

    if (isVerifiedOfficialSuperAdmin) {
      const alreadySynced =
        currentClaims.admin === true &&
        currentClaims.role === 'super_admin' &&
        currentClaims.official_super_admin === true;

      if (alreadySynced) {
        actions.push({
          uid: user.uid,
          email: user.email || '',
          kind: 'unchanged',
          isStale: false,
          reason: 'Super Admin oficial ya sincronizado (UID verificado)',
          nextClaims: { ...currentClaims },
          shouldBeAdmin: true,
          nextRole: 'super_admin',
        });
      } else {
        const nextClaims = {
          ...currentClaims,
          admin: true,
          role: 'super_admin',
          official_super_admin: true,
        };
        actions.push({
          uid: user.uid,
          email: user.email || '',
          kind: hasAdminClaim ? 'update_role' : 'grant',
          isStale: false,
          reason: 'Super Admin oficial verificado por UID permanente (sin requisito de emailVerified)',
          nextClaims,
          shouldBeAdmin: true,
          nextRole: 'super_admin',
        });
      }
      continue;
    }

    // 5. Non-official accounts: preserve existing /admins_alexpress rules; NEVER grant official_super_admin.
    const docActive = doc?.activo === true;
    const docRole =
      doc?.rol === 'super_admin' ? 'super_admin' : doc?.rol === 'admin' ? 'admin' : '';
    const shouldBeAdmin = docActive && (docRole === 'admin' || docRole === 'super_admin');
    const nextRole = shouldBeAdmin ? docRole : null;

    if (!doc) {
      if (hasAdminClaim || hasRoleClaim || hasOfficialClaim) {
        const nextClaims = { ...currentClaims };
        delete nextClaims.admin;
        delete nextClaims.role;
        delete nextClaims.official_super_admin;
        actions.push({
          uid: user.uid,
          email: user.email || '',
          kind: 'revoke_stale',
          isStale: true,
          reason: 'Cuenta conserva claim admin/role sin documento activo en /admins_alexpress',
          nextClaims,
          shouldBeAdmin: false,
          nextRole: null,
        });
      }
      continue;
    }

    const alreadySynced =
      currentClaims.admin === (shouldBeAdmin ? true : undefined) &&
      (shouldBeAdmin ? currentClaims.role === nextRole : !hasRoleClaim) &&
      !hasOfficialClaim;

    if (alreadySynced || (!shouldBeAdmin && !hasAdminClaim && !hasRoleClaim && !hasOfficialClaim)) {
      actions.push({
        uid: user.uid,
        email: user.email || '',
        kind: 'unchanged',
        isStale: false,
        reason: 'Ya sincronizado',
        nextClaims: { ...currentClaims },
        shouldBeAdmin,
        nextRole,
      });
      continue;
    }

    const nextClaims = { ...currentClaims };
    delete nextClaims.official_super_admin;
    if (shouldBeAdmin) {
      nextClaims.admin = true;
      nextClaims.role = nextRole;
      actions.push({
        uid: user.uid,
        email: user.email || '',
        kind: hasAdminClaim ? 'update_role' : 'grant',
        isStale: false,
        reason: 'Documento activo en /admins_alexpress',
        nextClaims,
        shouldBeAdmin: true,
        nextRole,
      });
    } else {
      delete nextClaims.admin;
      delete nextClaims.role;
      actions.push({
        uid: user.uid,
        email: user.email || '',
        kind: 'revoke_inactive',
        isStale: false,
        reason: 'Documento inactivo o rol inválido en /admins_alexpress',
        nextClaims,
        shouldBeAdmin: false,
        nextRole: null,
      });
    }
  }

  for (const uid of adminDocMap.keys()) {
    if (!seenAuthUids.has(uid)) {
      missingAuthUids.push(uid);
    }
  }

  const summary = {
    grants: actions.filter((a) => a.kind === 'grant').length,
    roleUpdates: actions.filter((a) => a.kind === 'update_role').length,
    inactiveRevocations: actions.filter((a) => a.kind === 'revoke_inactive').length,
    staleDetected: actions.filter((a) => a.kind === 'revoke_stale').length,
    uidDiscrepancies: uidDiscrepancies.length,
    unchanged: actions.filter((a) => a.kind === 'unchanged').length,
    missingAuthUsers: missingAuthUids.length,
  };

  return { actions, missingAuthUids, uidDiscrepancies, summary };
}
