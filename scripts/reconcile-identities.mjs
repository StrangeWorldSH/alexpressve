/**
 * Safe CLI utility to reconcile legacy buyer & merchant identities into
 * `identidades_registradas` using the SAME `IDENTITY_HMAC_SECRET` as the backend.
 *
 * SAFETY GUARANTEES:
 * - Defaults to DRY-RUN (read-only simulation).
 * - NEVER deletes or modifies Firebase Auth users.
 * - NEVER overwrites existing active identities.
 * - NEVER auto-picks a winner when duplicate documents exist (marks conflict for admin review).
 * - Writing (`--apply`) requires BOTH `--backup-confirmed` AND an existing `--backup-file=<path>`.
 *
 * Usage (dry-run simulation):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/sa.json IDENTITY_HMAC_SECRET=... node scripts/reconcile-identities.mjs
 *
 * Usage (apply after backup):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/sa.json IDENTITY_HMAC_SECRET=... \
 *     node scripts/reconcile-identities.mjs --apply --backup-confirmed --backup-file=/path/backup.json
 */
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildReconciliationManifest,
  planLegacyIdentityReconciliation,
  verifyReconciliationBackup,
} from './identity-reconcile-planner.mjs';

const APPLY = process.argv.includes('--apply');
const BACKUP_CONFIRMED = process.argv.includes('--backup-confirmed');
const backupArg = process.argv.find((a) => a.startsWith('--backup-file='));
const backupFilePath = backupArg ? backupArg.slice('--backup-file='.length).trim() : '';
const manifestOutArg = process.argv.find((a) => a.startsWith('--manifest-out='));
const manifestOutPath = manifestOutArg ? manifestOutArg.slice('--manifest-out='.length).trim() : '';

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
if (!fs.existsSync(configPath)) {
  console.error('Falta firebase-applet-config.json');
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const projectId = String(cfg.projectId || '').trim();
const databaseId = String(cfg.firestoreDatabaseId || '').trim() || '(default)';
const hmacSecret = String(process.env.IDENTITY_HMAC_SECRET || '').trim();

if (!projectId) {
  console.error('Falta projectId en firebase-applet-config.json');
  process.exit(1);
}
if (hmacSecret.length < 16) {
  console.error('Configura IDENTITY_HMAC_SECRET (mínimo 16 caracteres) en el entorno antes de ejecutar.');
  process.exit(1);
}
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS || !fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
  console.error(
    'Configura GOOGLE_APPLICATION_CREDENTIALS apuntando a un archivo JSON de cuenta de servicio válido (fuera del repositorio).'
  );
  process.exit(1);
}

let verifiedBackup = null;
if (APPLY) {
  if (!BACKUP_CONFIRMED) {
    console.error('Modo --apply bloqueado: falta la confirmación explícita --backup-confirmed.');
    process.exit(1);
  }
  if (!backupFilePath || !fs.existsSync(backupFilePath)) {
    console.error('Modo --apply bloqueado: falta --backup-file=<ruta_existente>.');
    process.exit(1);
  }
  const stat = fs.statSync(backupFilePath);
  if (!stat.isFile() || stat.size === 0) {
    console.error('Modo --apply bloqueado: el archivo de respaldo no es válido o está vacío.');
    process.exit(1);
  }
  const rawBackup = fs.readFileSync(backupFilePath, 'utf8');
  verifiedBackup = verifyReconciliationBackup({
    backupFilePath,
    rawContent: rawBackup,
    expectedProjectId: projectId,
    expectedDatabaseId: databaseId,
  });
  if (!verifiedBackup.ok) {
    console.error('Modo --apply bloqueado: el respaldo no superó las comprobaciones de integridad:');
    for (const msg of verifiedBackup.errors) {
      console.error(`  - ${msg}`);
    }
    process.exit(1);
  }
  console.log(
    `Respaldo verificado (SHA-256 archivo: ${verifiedBackup.fileSha256.slice(0, 16)}... | colecciones: ${verifiedBackup.collectionsSha256.slice(0, 16)}...).`
  );
}

const app = getApps().length
  ? getApps()[0]
  : initializeApp({
      credential: applicationDefault(),
      projectId,
    });
const db = databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);

async function main() {
  console.log(`Modo: ${APPLY ? 'APPLY (solo reservas sin conflicto)' : 'DRY-RUN (solo lectura / simulación)'}`);
  console.log(`Proyecto: ${projectId} | Base de datos: ${databaseId}`);

  const [buyersSnap, merchantsSnap, identitiesSnap] = await Promise.all([
    db.collection('compradores_alexpress').get(),
    db.collection('comercios_alexpress').get(),
    db.collection('identidades_registradas').get(),
  ]);

  const buyers = buyersSnap.docs.map((d) => ({ uid: d.id, ...(d.data() || {}) }));
  const merchants = merchantsSnap.docs.map((d) => ({ uid: d.id, ...(d.data() || {}) }));
  const existingIdentities = identitiesSnap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));

  const plan = planLegacyIdentityReconciliation({
    buyers,
    merchants,
    existingIdentities,
    hmacSecret,
  });

  console.log('Resumen de conciliación:', JSON.stringify(plan.summary, null, 2));

  if (plan.conflicts.length > 0) {
    console.warn(`CONFLICTOS DETECTADOS (${plan.conflicts.length}) — requieren revisión administrativa manual:`);
    for (const c of plan.conflicts) {
      console.warn(JSON.stringify(c));
    }
  }

  if (plan.invalidRecords.length > 0) {
    console.warn(`REGISTROS CON DOCUMENTO INVÁLIDO (${plan.invalidRecords.length}):`);
    for (const inv of plan.invalidRecords) {
      console.warn(JSON.stringify(inv));
    }
  }

  if (!APPLY) {
    console.log('Simulación completada. Ningún documento fue modificado en Firestore ni en Firebase Auth.');
    return;
  }

  if (!verifiedBackup || !verifiedBackup.ok) {
    console.error('Abortando: respaldo no verificado antes de escribir.');
    process.exit(1);
  }

  let created = 0;
  let skippedExisting = 0;

  for (const item of plan.toCreate) {
    const ref = db.collection('identidades_registradas').doc(item.hmacKey);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists) {
        skippedExisting += 1;
        return;
      }
      tx.create(ref, {
        ...item.docData,
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });
      created += 1;
    });
  }

  const manifest = buildReconciliationManifest({
    backupVerification: verifiedBackup,
    planSummary: plan.summary,
    conflictsCount: plan.conflicts.length,
    invalidRecordsCount: plan.invalidRecords.length,
    dryRun: false,
    appliedCount: created,
    skippedExistingCount: skippedExisting,
  });
  const targetManifestPath = manifestOutPath || `${backupFilePath}.reconcile-manifest.json`;
  fs.writeFileSync(targetManifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  console.log(`Conciliación aplicada: ${created} reservas creadas, ${skippedExisting} omitidas por existir.`);
  console.log(`Conflictos sin tocar (revisión manual obligatoria): ${plan.conflicts.length}`);
  console.log(`Manifiesto de verificación escrito en: ${targetManifestPath}`);
}

main().catch((err) => {
  console.error('Error en conciliación:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
