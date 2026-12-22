/**
 * Safe CLI utility to reconcile legacy buyer & merchant identities into
 * `identidades_registradas` using the SAME `IDENTITY_HMAC_SECRET` as the backend.
 *
 * SAFETY GUARANTEES:
 * - Defaults to DRY-RUN (read-only simulation).
 * - NEVER deletes or modifies Firebase Auth users.
 * - NEVER overwrites existing active identities.
 * - NEVER auto-picks a winner when duplicate documents exist (marks conflict for admin review).
 * - Writing (`--apply`) is PERMANENTLY BLOCKED by policy until BOTH exist:
 *   1. Cryptographically authenticated backup origin (`originAuthenticated: true` AND `cryptographicOriginSignature: true`).
 *      Local manifests, matching SHA-256 hashes, and manual flags (`--backup-confirmed`, `--apply-confirmed`,
 *      `--backup-file`, `--backup-manifest`) ONLY confirm structural integrity and consistency, NOT official origin.
 *   2. Global concurrency/atomicity protection beyond per-item Firestore transactions.
 *
 * Usage (dry-run simulation only):
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/sa.json IDENTITY_HMAC_SECRET=... node scripts/reconcile-identities.mjs
 */
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import fs from 'node:fs';
import path from 'node:path';
import {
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

if (APPLY) {
  const missingFlags = [];
  if (!BACKUP_CONFIRMED) missingFlags.push('--backup-confirmed');
  if (!APPLY_CONFIRMED) missingFlags.push('--apply-confirmed');
  if (!backupFilePath || !fs.existsSync(backupFilePath)) missingFlags.push('--backup-file=<ruta_existente>');
  if (!backupManifestPath || !fs.existsSync(backupManifestPath)) {
    missingFlags.push('--backup-manifest=<ruta_existente>');
  }

  if (missingFlags.length > 0) {
    console.error(`Modo --apply bloqueado: faltan parámetros obligatorios: ${missingFlags.join(', ')}.`);
  } else {
    const stat = fs.statSync(backupFilePath);
    const manifestStat = fs.statSync(backupManifestPath);
    if (!stat.isFile() || stat.size === 0 || !manifestStat.isFile() || manifestStat.size === 0) {
      console.error('Modo --apply bloqueado: el archivo de respaldo o su manifiesto no son válidos o están vacíos.');
    } else {
      const rawBackup = fs.readFileSync(backupFilePath, 'utf8');
      const rawManifest = fs.readFileSync(backupManifestPath, 'utf8');
      const verifiedBackup = verifyReconciliationBackup({
        backupFilePath,
        rawContent: rawBackup,
        rawManifestContent: rawManifest,
        expectedProjectId: projectId,
        expectedDatabaseId: databaseId,
      });
      if (!verifiedBackup.integrityValid || !verifiedBackup.manifestConsistent) {
        console.error('Modo --apply bloqueado: fallaron las comprobaciones de integridad o consistencia del manifiesto:');
        for (const msg of verifiedBackup.errors) {
          console.error(`  - ${msg}`);
        }
      } else {
        console.error(
          `Integridad estructural y consistencia del manifiesto local comprobadas (SHA-256 archivo: ${verifiedBackup.fileSha256.slice(0, 16)}... | colecciones: ${verifiedBackup.collectionsSha256.slice(0, 16)}... | origen declarado: ${verifiedBackup.declaredExportSource}).`
        );
      }
    }
  }

  // HARD SECURITY POLICY GATE:
  // Hashes, local manifests, and manual confirmation flags NEVER prove cryptographic origin authenticity,
  // and Firestore cannot atomically lock all 3 collections globally against concurrent writers during batch writes.
  console.error('Modo --apply BLOQUEADO por política de seguridad:');
  console.error('  1. originAuthenticated: false / cryptographicOriginSignature: false — no existe firma criptográfica oficial verificable del origen del respaldo.');
  console.error('  2. globalAtomicSnapshotLock: false — Firestore no permite bloquear atómicamente 3 colecciones completas de tamaño arbitrario contra escrituras concurrentes.');
  console.error('Ningún documento fue modificado en Firestore ni en Firebase Auth. Usa --dry-run (modo predeterminado) para simulación de solo lectura.');
  process.exit(1);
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
  console.log('Modo: DRY-RUN (solo lectura / simulación)');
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

  console.log('Simulación completada. Ningún documento fue modificado en Firestore ni en Firebase Auth.');
}

main().catch((err) => {
  console.error('Error en conciliación:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
