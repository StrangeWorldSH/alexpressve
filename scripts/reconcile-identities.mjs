/**
 * Safe CLI utility to reconcile legacy buyer & merchant identities into
 * `identidades_registradas` using the SAME `IDENTITY_HMAC_SECRET` as the backend.
 *
 * SAFETY GUARANTEES:
 * - Defaults to DRY-RUN (read-only simulation).
 * - NEVER deletes or modifies Firebase Auth users.
 * - NEVER overwrites existing active identities.
 * - NEVER auto-picks a winner when duplicate documents exist (marks conflict for admin review).
 * - Writing (`--apply`) requires ALL of:
 *   `--backup-confirmed`, `--apply-confirmed`, `--backup-file=<path>`, and `--backup-manifest=<path>`.
 * - Aborts if live Firestore collections differ from the verified backup's `collectionsSha256`.
 * - Note: Integrity + export manifest do NOT represent a Google/Firestore cryptographic origin signature.
 *
 * Usage (dry-run simulation):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/sa.json IDENTITY_HMAC_SECRET=... node scripts/reconcile-identities.mjs
 *
 * Usage (apply after verified backup + export manifest):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/sa.json IDENTITY_HMAC_SECRET=... \
 *     node scripts/reconcile-identities.mjs --apply --apply-confirmed --backup-confirmed \
 *     --backup-file=/path/backup.json --backup-manifest=/path/backup.manifest.json
 */
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildReconciliationManifest,
  computeCanonicalCollectionsSha256,
  planLegacyIdentityReconciliation,
  verifyReconciliationBackup,
} from './identity-reconcile-planner.mjs';

const APPLY = process.argv.includes('--apply');
const APPLY_CONFIRMED = process.argv.includes('--apply-confirmed');
const BACKUP_CONFIRMED = process.argv.includes('--backup-confirmed');
const backupArg = process.argv.find((a) => a.startsWith('--backup-file='));
const backupFilePath = backupArg ? backupArg.slice('--backup-file='.length).trim() : '';
const backupManifestArg = process.argv.find((a) => a.startsWith('--backup-manifest='));
const backupManifestPath = backupManifestArg ? backupManifestArg.slice('--backup-manifest='.length).trim() : '';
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

let verifiedBackup = null;
if (APPLY) {
  if (!BACKUP_CONFIRMED) {
    console.error('Modo --apply bloqueado: falta la confirmación explícita --backup-confirmed.');
    process.exit(1);
  }
  if (!APPLY_CONFIRMED) {
    console.error('Modo --apply bloqueado: falta la confirmación explícita --apply-confirmed.');
    process.exit(1);
  }
  if (!backupFilePath || !fs.existsSync(backupFilePath)) {
    console.error('Modo --apply bloqueado: falta --backup-file=<ruta_existente>.');
    process.exit(1);
  }
  if (!backupManifestPath || !fs.existsSync(backupManifestPath)) {
    console.error('Modo --apply bloqueado: falta --backup-manifest=<ruta_existente>.');
    process.exit(1);
  }
  const stat = fs.statSync(backupFilePath);
  if (!stat.isFile() || stat.size === 0) {
    console.error('Modo --apply bloqueado: el archivo de respaldo no es válido o está vacío.');
    process.exit(1);
  }
  const manifestStat = fs.statSync(backupManifestPath);
  if (!manifestStat.isFile() || manifestStat.size === 0) {
    console.error('Modo --apply bloqueado: el manifiesto de exportación no es válido o está vacío.');
    process.exit(1);
  }
  const rawBackup = fs.readFileSync(backupFilePath, 'utf8');
  const rawManifest = fs.readFileSync(backupManifestPath, 'utf8');
  verifiedBackup = verifyReconciliationBackup({
    backupFilePath,
    rawContent: rawBackup,
    rawManifestContent: rawManifest,
    expectedProjectId: projectId,
    expectedDatabaseId: databaseId,
  });
  if (!verifiedBackup.ok || !verifiedBackup.provenanceVerified) {
    console.error('Modo --apply bloqueado: el respaldo o su manifiesto no superaron las comprobaciones de integridad y procedencia:');
    for (const msg of verifiedBackup.errors) {
      console.error(`  - ${msg}`);
    }
    process.exit(1);
  }
  console.log(
    `Respaldo y manifiesto verificados (SHA-256 archivo: ${verifiedBackup.fileSha256.slice(0, 16)}... | colecciones: ${verifiedBackup.collectionsSha256.slice(0, 16)}... | origen declarado: ${verifiedBackup.exportSource} | firma criptográfica de Google: NO).`
  );
}

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS || !fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
  console.error(
    'Configura GOOGLE_APPLICATION_CREDENTIALS apuntando a un archivo JSON de cuenta de servicio válido (fuera del repositorio).'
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

  if (APPLY) {
    if (!verifiedBackup || !verifiedBackup.ok || !verifiedBackup.provenanceVerified) {
      console.error('Abortando: respaldo o manifiesto de procedencia no verificados antes de escribir.');
      process.exit(1);
    }
    const liveCollectionsSha256 = computeCanonicalCollectionsSha256({
      compradores_alexpress: buyers,
      comercios_alexpress: merchants,
      identidades_registradas: existingIdentities,
    });
    if (liveCollectionsSha256 !== verifiedBackup.collectionsSha256) {
      console.error(
        'Modo --apply bloqueado: los datos actuales en Firestore NO coinciden con collectionsSha256 del respaldo verificado. Genera un respaldo y manifiesto frescos antes de continuar.'
      );
      process.exit(1);
    }
  }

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
