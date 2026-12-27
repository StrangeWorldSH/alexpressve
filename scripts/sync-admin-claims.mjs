/**
 * Secure CLI utility to synchronize Firebase Auth Custom Claims (`admin`, `role`)
 * from `/admins_alexpress` documents in the named Firestore database AND detect
 * stale/orphaned accounts that still hold `admin: true` or `role`.
 *
 * SECURITY:
 * - Never run this as an HTTP endpoint.
 * - Uses ADC / GOOGLE_APPLICATION_CREDENTIALS from your local shell only.
 * - Defaults to --dry-run (read-only preview).
 * - Requires explicit --apply to write grants/inactive revocations.
 * - Requires explicit --apply --revoke-stale to revoke orphaned accounts.
 * - Fails safe: aborts completely on any Firestore/Auth read error before making changes.
 *
 * Usage:
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs --apply
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs --apply --revoke-stale
 */
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';
import {
  BOOTSTRAP_SUPER_ADMIN_EMAIL,
  DEFAULT_ADMIN_EMAILS,
  planAdminClaimReconciliation,
} from './admin-claims-planner.mjs';

const APPLY = process.argv.includes('--apply');
const REVOKE_STALE = process.argv.includes('--revoke-stale');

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

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS || !fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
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

const db = databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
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

async function main() {
  console.log(
    `Mode: ${APPLY ? (REVOKE_STALE ? 'APPLY + REVOKE_STALE' : 'APPLY (stale preserved for review)') : 'DRY-RUN (read-only)'}`
  );
  console.log(`Project: ${projectId} | Database: ${databaseId || '(default)'}`);
  console.log(`Super admin emails (verified only): ${DEFAULT_ADMIN_EMAILS.join(', ')}`);
  console.log(`Bootstrap super admin: ${BOOTSTRAP_SUPER_ADMIN_EMAIL}`);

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
    bootstrapEmail: BOOTSTRAP_SUPER_ADMIN_EMAIL,
  });

  for (const uid of plan.missingAuthUids) {
    console.warn(`SKIP uid=${uid}: existe en /admins_alexpress pero no en Firebase Auth`);
  }

  let appliedCount = 0;
  let staleSkippedCount = 0;

  for (const action of plan.actions) {
    if (action.kind === 'unchanged') continue;
    if (action.kind === 'revoke_stale') {
      const willApply = APPLY && REVOKE_STALE;
      console.log(
        `${willApply ? 'REVOKE-STALE' : 'STALE-DETECTED'} uid=${action.uid} (${action.reason})`
      );
      if (willApply) {
        await auth.setCustomUserClaims(action.uid, action.nextClaims);
        appliedCount += 1;
      } else {
        staleSkippedCount += 1;
      }
      continue;
    }

    console.log(
      `${APPLY ? 'SET ' : 'PLAN'} [${action.kind}] uid=${action.uid} -> admin=${action.shouldBeAdmin} role=${action.nextRole || 'none'}`
    );
    if (APPLY) {
      await auth.setCustomUserClaims(action.uid, action.nextClaims);
      appliedCount += 1;
    }
  }

  console.log(
    `Summary (${APPLY ? 'APPLIED' : 'DRY-RUN'}): grants=${plan.summary.grants}, roleUpdates=${plan.summary.roleUpdates}, inactiveRevocations=${plan.summary.inactiveRevocations}, staleDetected=${plan.summary.staleDetected}, unchanged=${plan.summary.unchanged}, missingAuthUsers=${plan.summary.missingAuthUsers}, appliedWrites=${appliedCount}, staleLeftPending=${staleSkippedCount}`
  );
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
  console.error('Claim sync ABORTED safely before continuing:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
