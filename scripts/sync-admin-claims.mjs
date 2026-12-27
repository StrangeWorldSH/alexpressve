/**
 * Secure CLI utility to synchronize Firebase Auth Custom Claims
 * (`admin`, `role`, `official_super_admin`) using permanent UID verification
 * for the two official super-admin accounts (without requiring `emailVerified`)
 * and `/admins_alexpress` documents for other admins.
 *
 * SECURITY:
 * - Never run this as an HTTP endpoint.
 * - Uses ADC / GOOGLE_APPLICATION_CREDENTIALS from your local shell only.
 * - Defaults to DRY-RUN (read-only preview).
 * - Requires explicit `--apply` to write any Custom Claim changes.
 * - Requires explicit `--apply --revoke-stale` to revoke orphaned accounts.
 * - Writes an immutable `audit_logs` record for every claim change applied.
 * - Never deletes unrelated legitimate Custom Claims on any user.
 * - Fails closed: aborts/skips if expected permanent UIDs are missing or mismatched.
 *
 * Usage:
 *   # 1. Inspect the exact permanent UIDs in Firebase Auth (read-only):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs --discover-uids
 *
 *   # 2. DRY-RUN preview (read-only):
 *   SUPER_ADMIN_UID_CARLOS=<uid> SUPER_ADMIN_UID_STRANGE=<uid> \
 *     GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs
 *
 *   # 3. Apply explicitly after reviewing DRY-RUN output:
 *   SUPER_ADMIN_UID_CARLOS=<uid> SUPER_ADMIN_UID_STRANGE=<uid> \
 *     GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs --apply
 */
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';
import {
  DEFAULT_ADMIN_EMAILS,
  OFFICIAL_SUPER_ADMIN_ENV_MAP,
  planAdminClaimReconciliation,
  resolveAuthorizedSuperAdminUids,
} from './admin-claims-planner.mjs';

const APPLY = process.argv.includes('--apply');
const REVOKE_STALE = process.argv.includes('--revoke-stale');
const DISCOVER_UIDS = process.argv.includes('--discover-uids');

if (DISCOVER_UIDS && APPLY) {
  console.error('Refusing to combine --discover-uids with --apply. Run discovery read-only.');
  process.exit(1);
}

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
if (!fs.existsSync(configPath)) {
  console.error('Missing firebase-applet-config.json');
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const projectId = String(cfg.projectId || '').trim();
const databaseId = String(cfg.firestoreDatabaseId || '').trim();

if (!projectId) {
  console.error('Missing projectId in firebase-applet-config.json');
  process.exit(1);
}

if (
  !process.env.GOOGLE_APPLICATION_CREDENTIALS ||
  !fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)
) {
  console.error(
    'Set GOOGLE_APPLICATION_CREDENTIALS pointing to an existing service account JSON file (outside this repo) before running.'
  );
  process.exit(1);
}

const app = getApps().length
  ? getApps()[0]
  : initializeApp({
      credential: applicationDefault(),
      projectId,
    });

const db =
  databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
const auth = getAuth(app);

async function listAllAuthUsers() {
  const users = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const u of page.users) {
      users.push({
        uid: u.uid,
        email: u.email,
        emailVerified: u.emailVerified,
        customClaims: u.customClaims || {},
      });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return users;
}

async function writeClaimAuditLog({ targetUid, targetEmail, actionKind, nextClaims, reason }) {
  const nowIso = new Date().toISOString();
  await db.collection('audit_logs').add({
    actor_uid: 'cli_sync_admin_claims',
    actor_email: 'system@alexpressve.local',
    actor_rol: 'super_admin',
    actor_nombre: 'sync-admin-claims CLI',
    accion: `CUSTOM_CLAIMS_${String(actionKind || 'UPDATE').toUpperCase()}`,
    objetivo_tipo: 'admin_claims',
    objetivo_id: targetUid,
    detalles: JSON.stringify({
      targetEmail,
      reason,
      admin: nextClaims.admin === true,
      role: typeof nextClaims.role === 'string' ? nextClaims.role : null,
      official_super_admin: nextClaims.official_super_admin === true,
      timestamp: nowIso,
    }).slice(0, 480),
    created_at: FieldValue.serverTimestamp(),
  });
}

async function main() {
  if (DISCOVER_UIDS) {
    console.log('Mode: DISCOVER-UIDS (read-only)');
    console.log(`Project: ${projectId}`);
    for (const email of DEFAULT_ADMIN_EMAILS) {
      const envName = OFFICIAL_SUPER_ADMIN_ENV_MAP[email];
      try {
        const user = await auth.getUserByEmail(email);
        console.log(
          `${envName}=${user.uid}  (email=${user.email}, emailVerified=${user.emailVerified}, claims=${JSON.stringify(user.customClaims || {})})`
        );
      } catch (err) {
        console.warn(
          `NOT FOUND ${email}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    console.log(
      'Verify these UIDs manually in Firebase Console -> Authentication before setting env vars.'
    );
    return;
  }

  const authorizedSuperAdminUids = resolveAuthorizedSuperAdminUids(process.env);
  console.log(
    `Mode: ${APPLY ? (REVOKE_STALE ? 'APPLY + REVOKE_STALE' : 'APPLY (stale preserved for review)') : 'DRY-RUN (read-only)'}`
  );
  console.log(`Project: ${projectId} | Database: ${databaseId || '(default)'}`);
  for (const email of DEFAULT_ADMIN_EMAILS) {
    const envName = OFFICIAL_SUPER_ADMIN_ENV_MAP[email];
    console.log(
      `Official super_admin ${email}: ${envName}=${authorizedSuperAdminUids[email] || '<NOT CONFIGURED - FAIL CLOSED>'}`
    );
  }

  // Fail-safe phase: read ALL Firestore docs and ALL Auth users BEFORE writing anything.
  const [snap, authUsers] = await Promise.all([
    db.collection('admins_alexpress').get(),
    listAllAuthUsers(),
  ]);

  const adminDocs = snap.docs.map((docSnap) => {
    const d = docSnap.data() || {};
    return {
      uid: docSnap.id,
      activo: d.activo === true,
      rol: typeof d.rol === 'string' ? d.rol : '',
    };
  });

  const plan = planAdminClaimReconciliation({
    adminDocs,
    authUsers,
    authorizedSuperAdminUids,
  });

  for (const disc of plan.uidDiscrepancies) {
    console.warn(`SECURITY [${disc.kind}] uid=${disc.uid} email=${disc.email}: ${disc.reason}`);
  }

  for (const uid of plan.missingAuthUids) {
    console.warn(`SKIP uid=${uid}: existe en /admins_alexpress pero no en Firebase Auth`);
  }

  let appliedCount = 0;
  let staleSkippedCount = 0;

  for (const action of plan.actions) {
    if (
      action.kind === 'unchanged' ||
      action.kind === 'uid_not_configured' ||
      action.kind === 'uid_mismatch' ||
      action.kind === 'email_mismatch'
    ) {
      continue;
    }

    if (action.kind === 'revoke_stale') {
      const willApply = APPLY && REVOKE_STALE;
      console.log(
        `${willApply ? 'REVOKE-STALE' : 'STALE-DETECTED'} uid=${action.uid} email=${action.email} (${action.reason})`
      );
      if (willApply) {
        await auth.setCustomUserClaims(action.uid, action.nextClaims);
        await writeClaimAuditLog({
          targetUid: action.uid,
          targetEmail: action.email,
          actionKind: action.kind,
          nextClaims: action.nextClaims,
          reason: action.reason,
        });
        appliedCount += 1;
      } else {
        staleSkippedCount += 1;
      }
      continue;
    }

    console.log(
      `${APPLY ? 'SET ' : 'PLAN'} [${action.kind}] uid=${action.uid} email=${action.email} -> admin=${action.shouldBeAdmin} role=${action.nextRole || 'none'} official_super_admin=${action.nextClaims.official_super_admin === true}`
    );
    if (APPLY) {
      await auth.setCustomUserClaims(action.uid, action.nextClaims);
      await writeClaimAuditLog({
        targetUid: action.uid,
        targetEmail: action.email,
        actionKind: action.kind,
        nextClaims: action.nextClaims,
        reason: action.reason,
      });
      appliedCount += 1;
    }
  }

  console.log(
    `Summary (${APPLY ? 'APPLIED' : 'DRY-RUN'}): grants=${plan.summary.grants}, roleUpdates=${plan.summary.roleUpdates}, inactiveRevocations=${plan.summary.inactiveRevocations}, staleDetected=${plan.summary.staleDetected}, uidDiscrepancies=${plan.summary.uidDiscrepancies}, unchanged=${plan.summary.unchanged}, missingAuthUsers=${plan.summary.missingAuthUsers}, appliedWrites=${appliedCount}, staleLeftPending=${staleSkippedCount}`
  );
  if (plan.summary.uidDiscrepancies > 0) {
    console.warn(
      'NOTE: One or more official super-admin accounts had missing/mismatched permanent UIDs and were skipped safely.'
    );
  }
  if (!REVOKE_STALE && plan.summary.staleDetected > 0) {
    console.log(
      'NOTE: To revoke stale/orphaned admin claims, re-run explicitly with --apply --revoke-stale after manual review.'
    );
  }
  if (APPLY && appliedCount > 0) {
    console.log(
      'NOTE: Affected users must sign out/in or call getIdToken(true) to refresh their ID token claims.'
    );
  }
}

main().catch((err) => {
  console.error(
    'Claim sync ABORTED safely before continuing:',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});
