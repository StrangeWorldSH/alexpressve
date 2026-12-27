/**
 * Pure reconciliation planner for Firebase Auth Custom Claims (`admin`, `role`).
 * Shared between `scripts/sync-admin-claims.mjs` and automated unit tests.
 */

export const BOOTSTRAP_SUPER_ADMIN_EMAIL = 'carlosescalonash@gmail.com';
export const DEFAULT_ADMIN_EMAILS = Object.freeze([
  'carlosescalonash@gmail.com',
  'strangeworldsh@gmail.com',
]);

/**
 * Computes exact grants, updates, revocations, and stale/orphaned admin claims.
 * Preserves the verified bootstrap super admin even if absent from `/admins_alexpress`.
 *
 * @param {{
 *   adminDocs: Array<{ uid: string; activo?: boolean; rol?: string }>;
 *   authUsers: Array<{
 *     uid: string;
 *     email?: string;
 *     emailVerified?: boolean;
 *     customClaims?: Record<string, unknown> | null;
 *   }>;
 *   bootstrapEmail?: string;
 * }} params
 */
export function planAdminClaimReconciliation({
  adminDocs,
  authUsers,
  bootstrapEmail = BOOTSTRAP_SUPER_ADMIN_EMAIL,
}) {
  const adminDocMap = new Map();
  for (const doc of adminDocs) {
    if (doc && typeof doc.uid === 'string' && doc.uid.trim()) {
      adminDocMap.set(doc.uid.trim(), doc);
    }
  }

  const actions = [];
  const missingAuthUids = [];
  const normalizedBootstrap = String(bootstrapEmail || '').toLowerCase();
  const seenAuthUids = new Set();

  for (const user of authUsers) {
    seenAuthUids.add(user.uid);
    const doc = adminDocMap.get(user.uid);
    const currentClaims = user.customClaims && typeof user.customClaims === 'object' ? user.customClaims : {};
    const hasAdminClaim = currentClaims.admin === true;
    const hasRoleClaim = typeof currentClaims.role === 'string' && currentClaims.role.length > 0;
    const normalizedEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    const isBootstrap = normalizedEmail === normalizedBootstrap && user.emailVerified === true;
    const isDefaultAdmin = DEFAULT_ADMIN_EMAILS.includes(normalizedEmail) && user.emailVerified === true;

    const docActive = doc?.activo === true;
    const docRole =
      doc?.rol === 'super_admin' ? 'super_admin' : doc?.rol === 'admin' ? 'admin' : '';

    const shouldBeAdmin = isDefaultAdmin || (docActive && (docRole === 'admin' || docRole === 'super_admin'));
    const nextRole = isDefaultAdmin ? 'super_admin' : shouldBeAdmin ? docRole : null;

    if (!doc && !isDefaultAdmin) {
      // Orphaned/stale Auth account not present in /admins_alexpress
      if (hasAdminClaim || hasRoleClaim) {
        const nextClaims = { ...currentClaims };
        delete nextClaims.admin;
        delete nextClaims.role;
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
      (shouldBeAdmin ? currentClaims.role === nextRole : !hasRoleClaim);

    if (alreadySynced || (!shouldBeAdmin && !hasAdminClaim && !hasRoleClaim)) {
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
    if (shouldBeAdmin) {
      nextClaims.admin = true;
      nextClaims.role = nextRole;
      actions.push({
        uid: user.uid,
        email: user.email || '',
        kind: hasAdminClaim ? 'update_role' : 'grant',
        isStale: false,
        reason: isBootstrap
          ? 'Bootstrap super admin verificado'
          : isDefaultAdmin
            ? 'Super admin predeterminado verificado'
            : 'Documento activo en /admins_alexpress',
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
    unchanged: actions.filter((a) => a.kind === 'unchanged').length,
    missingAuthUsers: missingAuthUids.length,
  };

  return { actions, missingAuthUids, summary };
}
