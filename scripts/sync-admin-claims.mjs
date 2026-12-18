/**
 * Secure CLI utility to synchronize Firebase Auth Custom Claims (`admin`, `role`)
 * from `/admins_alexpress` documents in the named Firestore database.
 *
 * SECURITY:
 * - Never run this as an HTTP endpoint.
 * - Uses ADC / GOOGLE_APPLICATION_CREDENTIALS from your local shell only.
 * - Defaults to --dry-run (read-only preview). Pass --apply to persist changes.
 *
 * Usage:
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/sa.json node scripts/sync-admin-claims.mjs --apply
 */
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';

const APPLY = process.argv.includes('--apply');
const BOOTSTRAP_EMAIL = 'carlosescalonash@gmail.com';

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

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error(
    'Set GOOGLE_APPLICATION_CREDENTIALS pointing to your service account JSON file (outside this repo) before running.'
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

async function main() {
  console.log(`Mode: ${APPLY ? 'APPLY (will update Firebase Auth claims)' : 'DRY-RUN (read-only)'}`);
  console.log(`Project: ${projectId} | Database: ${databaseId || '(default)'}`);

  const snap = await db.collection('admins_alexpress').get();
  let updated = 0;
  let skipped = 0;
  let revoked = 0;

  for (const docSnap of snap.docs) {
    const uid = docSnap.id;
    const data = docSnap.data() || {};
    const active = data.activo === true;
    const role = data.rol === 'super_admin' ? 'super_admin' : data.rol === 'admin' ? 'admin' : '';

    let userRecord;
    try {
      userRecord = await auth.getUser(uid);
    } catch {
      console.warn(`SKIP uid=${uid}: Auth user not found`);
      skipped += 1;
      continue;
    }

    const isBootstrap =
      userRecord.email?.toLowerCase() === BOOTSTRAP_EMAIL && userRecord.emailVerified === true;
    const currentClaims = userRecord.customClaims || {};
    const shouldBeAdmin = isBootstrap || (active && (role === 'admin' || role === 'super_admin'));
    const nextRole = isBootstrap ? 'super_admin' : shouldBeAdmin ? role : null;

    const alreadySynced =
      currentClaims.admin === shouldBeAdmin &&
      (shouldBeAdmin ? currentClaims.role === nextRole : !currentClaims.role);

    if (alreadySynced) {
      console.log(`OK   uid=${uid} admin=${shouldBeAdmin} role=${nextRole || 'none'} (already synced)`);
      skipped += 1;
      continue;
    }

    const nextClaims = { ...currentClaims };
    if (shouldBeAdmin) {
      nextClaims.admin = true;
      nextClaims.role = nextRole;
    } else {
      delete nextClaims.admin;
      delete nextClaims.role;
    }

    console.log(
      `${APPLY ? 'SET ' : 'PLAN'} uid=${uid} -> admin=${shouldBeAdmin} role=${nextRole || 'none'}`
    );

    if (APPLY) {
      await auth.setCustomUserClaims(uid, nextClaims);
      if (shouldBeAdmin) updated += 1;
      else revoked += 1;
    } else {
      if (shouldBeAdmin) updated += 1;
      else revoked += 1;
    }
  }

  console.log(
    `Summary (${APPLY ? 'APPLIED' : 'DRY-RUN'}): grants=${updated}, revocations=${revoked}, unchanged_or_skipped=${skipped}`
  );
  if (APPLY && (updated > 0 || revoked > 0)) {
    console.log(
      'NOTE: Affected users must sign out/in or call getIdToken(true) to refresh their ID token claims.'
    );
  }
}

main().catch((err) => {
  console.error('Claim sync failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
