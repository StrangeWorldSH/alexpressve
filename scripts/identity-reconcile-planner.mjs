/**
 * Pure, credential-free planner for reconciling legacy AlExpressVE buyer & merchant
 * identities into `identidades_registradas` using keyed HMAC-SHA256.
 *
 * Guarantees:
 * - Preserves document types (`CEDULA` vs `RIF`) and prefixes (`V`/`E`/`J`/`G`/`P`/`C`).
 * - Tracks merchant legal representative cédulas (`cedula_representante`) separately.
 * - Detects ALL duplicates (same-role and cross-role buyer <-> merchant) WITHOUT
 *   ever picking a winner automatically or overwriting existing active identities.
 * - Never touches Firebase Auth or deletes existing accounts.
 */
import crypto from 'node:crypto';

const LETTER_VALUES = { V: 4, E: 8, J: 12, C: 12, P: 16, G: 20 };
const RIF_WEIGHTS = [3, 2, 7, 6, 5, 4, 3, 2];

function computeRifCheckDigit(letter, body8) {
  const base = LETTER_VALUES[letter.toUpperCase()];
  if (!base || !/^\d{8}$/.test(body8)) return -1;
  let sum = base;
  for (let i = 0; i < 8; i += 1) {
    sum += Number(body8[i]) * RIF_WEIGHTS[i];
  }
  const rem = 11 - (sum % 11);
  return rem >= 10 ? 0 : rem;
}

export function normalizeLegacyDocument(docType, rawNumber) {
  if (docType !== 'CEDULA' && docType !== 'RIF') {
    return { ok: false, reason: 'tipo_documento_invalido' };
  }
  const raw = String(rawNumber || '').trim();
  if (!raw) {
    return { ok: false, reason: 'documento_vacio' };
  }
  const compact = raw.toUpperCase().replace(/[.\s\-/]/g, '');
  if (docType === 'RIF') {
    const m = compact.match(/^([JVEGPC])(\d{6,8})(\d)$/);
    if (!m) return { ok: false, reason: 'formato_rif_invalido' };
    const [, letter, rawBody, digit] = m;
    const body8 = rawBody.padStart(8, '0');
    if (computeRifCheckDigit(letter, body8) !== Number(digit)) {
      return { ok: false, reason: 'digito_control_invalido' };
    }
    return {
      ok: true,
      docType: 'RIF',
      prefix: letter,
      normalized: `${letter}-${body8}-${digit}`,
      canonicalKeyInput: `RIF:${letter}:${body8}${digit}`,
      masked: `${letter}-****${body8.slice(-3)}-${digit}`,
    };
  }
  const m = compact.match(/^([VE])?(\d{6,9})$/);
  if (!m) return { ok: false, reason: 'formato_cedula_invalido' };
  const prefix = m[1] || 'V';
  const digits = m[2].replace(/^0+/, '');
  if (digits.length < 5 || digits.length > 9) {
    return { ok: false, reason: 'cedula_fuera_de_rango' };
  }
  return {
    ok: true,
    docType: 'CEDULA',
    prefix,
    normalized: `${prefix}-${digits}`,
    canonicalKeyInput: `CEDULA:${prefix}:${digits}`,
    masked: `${prefix}-****${digits.slice(-3)}`,
  };
}

export function deriveHmacKey(canonicalKeyInput, hmacSecret) {
  const secret = String(hmacSecret || '').trim();
  if (secret.length < 16) {
    throw new Error('IDENTITY_HMAC_SECRET debe estar configurado (mínimo 16 caracteres).');
  }
  return crypto.createHmac('sha256', secret).update(canonicalKeyInput, 'utf8').digest('hex');
}

/**
 * Builds a deterministic dry-run reconciliation plan without mutating Firestore or Auth.
 */
export function planLegacyIdentityReconciliation({
  buyers = [],
  merchants = [],
  existingIdentities = [],
  hmacSecret,
}) {
  const existingMap = new Map();
  for (const row of existingIdentities) {
    if (row && row.id) {
      existingMap.set(row.id, row);
    }
  }

  /** @type {Map<string, Array<{ sourceType: string; uid: string; docType: string; docMasked: string; role: string }>>} */
  const grouped = new Map();
  const invalidRecords = [];

  const pushCandidate = (sourceType, uid, docType, rawNumber, role) => {
    const norm = normalizeLegacyDocument(docType, rawNumber);
    if (!norm.ok) {
      invalidRecords.push({ sourceType, uid, docType, reason: norm.reason });
      return;
    }
    const hmacKey = deriveHmacKey(norm.canonicalKeyInput, hmacSecret);
    const list = grouped.get(hmacKey) || [];
    list.push({
      sourceType,
      uid,
      docType: norm.docType,
      prefix: norm.prefix,
      docMasked: norm.masked,
      role,
    });
    grouped.set(hmacKey, list);
  };

  for (const b of buyers) {
    pushCandidate('comprador', String(b.uid || ''), 'CEDULA', b.cedula, 'titular');
  }

  for (const m of merchants) {
    const docType = m.tipo_documento === 'RIF' ? 'RIF' : 'CEDULA';
    pushCandidate('comercio', String(m.uid || ''), docType, m.rif_cedula, 'titular');
    if (docType === 'RIF' && String(m.cedula_representante || '').trim()) {
      pushCandidate('comercio', String(m.uid || ''), 'CEDULA', m.cedula_representante, 'representante_legal');
    }
  }

  const toCreate = [];
  const alreadySynced = [];
  const conflicts = [];

  for (const [hmacKey, candidates] of grouped.entries()) {
    const existing = existingMap.get(hmacKey);
    const uniqueOwners = [...new Set(candidates.map((c) => `${c.sourceType}:${c.uid}`))];

    if (uniqueOwners.length > 1) {
      conflicts.push({
        identityKeyPrefix: hmacKey.slice(0, 12),
        reason: 'duplicate_document_across_accounts',
        docMasked: candidates[0].docMasked,
        docType: candidates[0].docType,
        accounts: candidates.map((c) => ({
          sourceType: c.sourceType,
          uid: c.uid,
          role: c.role,
        })),
        existingState: existing ? String(existing.estado || 'activa') : null,
      });
      continue;
    }

    const solo = candidates[0];
    if (existing) {
      const existingUid = String(existing.uid || '');
      const existingState = String(existing.estado || 'activa');
      if (existingState !== 'liberada_admin' && existingUid && existingUid !== solo.uid) {
        conflicts.push({
          identityKeyPrefix: hmacKey.slice(0, 12),
          reason: 'existing_identity_bound_to_other_uid',
          docMasked: solo.docMasked,
          docType: solo.docType,
          accounts: [
            { sourceType: solo.sourceType, uid: solo.uid, role: solo.role },
            { sourceType: 'identidad_existente', uid: existingUid, role: existingState },
          ],
          existingState,
        });
      } else {
        alreadySynced.push({
          identityKeyPrefix: hmacKey.slice(0, 12),
          uid: solo.uid,
          docMasked: solo.docMasked,
          existingState,
        });
      }
      continue;
    }

    toCreate.push({
      hmacKey,
      identityKeyPrefix: hmacKey.slice(0, 12),
      docData: {
        estado: 'activa',
        tipo_cuenta: solo.sourceType,
        rol_identidad: solo.role,
        doc_type: solo.docType,
        doc_prefix: solo.prefix,
        doc_masked: solo.docMasked,
        uid: solo.uid,
        reservation_token: null,
        origen: 'conciliacion_legada',
      },
    });
  }

  return {
    summary: {
      buyersScanned: buyers.length,
      merchantsScanned: merchants.length,
      existingIdentitiesScanned: existingIdentities.length,
      toCreateCount: toCreate.length,
      alreadySyncedCount: alreadySynced.length,
      conflictsCount: conflicts.length,
      invalidRecordsCount: invalidRecords.length,
    },
    toCreate,
    alreadySynced,
    conflicts,
    invalidRecords,
  };
}

export const REQUIRED_BACKUP_COLLECTIONS = [
  'compradores_alexpress',
  'comercios_alexpress',
  'identidades_registradas',
];

export const ALLOWED_BACKUP_EXPORT_SOURCES = [
  'firestore_admin_export',
  'gcloud_firestore_export',
];

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

function stableSortValue(val) {
  if (Array.isArray(val)) return val.map(stableSortValue);
  if (val && typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      out[k] = stableSortValue(val[k]);
    }
    return out;
  }
  return val;
}

export function computeCanonicalCollectionsSha256(collections) {
  const normalized = {};
  for (const col of [...REQUIRED_BACKUP_COLLECTIONS].sort()) {
    normalized[col] = Array.isArray(collections?.[col])
      ? collections[col].map(stableSortValue)
      : [];
  }
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(normalized), 'utf8')
    .digest('hex');
}

/**
 * Helper to generate a separate provenance manifest alongside a Firestore JSON backup.
 * Note: This provides verifiable integrity + declared export metadata, NOT a
 * Google/Firestore cryptographic origin signature.
 */
export function buildBackupExportManifest({
  projectId,
  databaseId,
  exportedAt,
  exportSource = 'firestore_admin_export',
  rawBackupContent,
  collections,
}) {
  if (!ALLOWED_BACKUP_EXPORT_SOURCES.includes(exportSource)) {
    throw new Error(`exportSource inválido: "${exportSource}".`);
  }
  const exportedAtMs = Date.parse(String(exportedAt || ''));
  if (Number.isNaN(exportedAtMs)) {
    throw new Error('exportedAt debe ser una fecha ISO válida.');
  }
  const collectionCounts = {};
  for (const colName of REQUIRED_BACKUP_COLLECTIONS) {
    if (!Array.isArray(collections?.[colName])) {
      throw new Error(`Falta la colección obligatoria "${colName}" para construir el manifiesto.`);
    }
    collectionCounts[colName] = collections[colName].length;
  }
  const backupFileSha256 = crypto
    .createHash('sha256')
    .update(String(rawBackupContent || ''), 'utf8')
    .digest('hex');
  const collectionsSha256 = computeCanonicalCollectionsSha256(collections);

  return {
    manifestVersion: 1,
    projectId: String(projectId || '').trim(),
    databaseId: String(databaseId || '(default)').trim() || '(default)',
    exportedAt: new Date(exportedAtMs).toISOString(),
    exportSource,
    backupFileSha256,
    collectionsSha256,
    collectionCounts,
    cryptographicOriginSignature: false,
  };
}

/**
 * Strictly verifies a Firestore JSON backup file AND its separate export provenance manifest
 * before allowing reconciliation `--apply`.
 *
 * Rejects:
 * - missing or unreadable backup or manifest files
 * - empty files (0 bytes or whitespace-only)
 * - corrupt / non-JSON files or non-object roots
 * - mismatched `projectId` or `databaseId`
 * - missing or invalid `createdAt` ISO timestamp
 * - missing or non-array required collections
 * - malformed record entries (must be plain objects with non-empty string `id` or `uid`)
 * - duplicate document IDs within the same collection
 * - missing, malformed, or mismatched `collectionsSha256` (MANDATORY)
 * - malformed or mismatched `checksumSha256` (when present)
 * - missing, invalid, altered, or mismatched provenance manifest
 *   (`manifestVersion`, `projectId`, `databaseId`, `exportedAt`, `exportSource`,
 *    `backupFileSha256`, `collectionsSha256`, `collectionCounts`)
 *
 * Honest provenance boundary:
 * Even when both backup and manifest pass validation, `cryptographicOriginSignature`
 * is always `false` because neither file carries a cryptographic signature issued by Google/Firestore.
 */
export function verifyReconciliationBackup({
  backupFilePath,
  rawContent,
  rawManifestContent,
  expectedProjectId,
  expectedDatabaseId,
  verifiedAt = new Date().toISOString(),
}) {
  const errors = [];
  const cleanExpectedProject = String(expectedProjectId || '').trim();
  const cleanExpectedDb = String(expectedDatabaseId || '(default)').trim() || '(default)';

  if (!cleanExpectedProject) {
    errors.push('projectId esperado no está configurado.');
  }

  if (typeof rawContent !== 'string') {
    return {
      ok: false,
      errors: ['Contenido del respaldo no disponible o ilegible.'],
      provenanceVerified: false,
      provenanceVerifiedBy: 'none',
      cryptographicOriginSignature: false,
    };
  }
  const byteLength = Buffer.byteLength(rawContent, 'utf8');
  if (byteLength === 0 || !rawContent.trim()) {
    return {
      ok: false,
      errors: ['El archivo de respaldo está vacío.'],
      provenanceVerified: false,
      provenanceVerifiedBy: 'none',
      cryptographicOriginSignature: false,
    };
  }

  const fileSha256 = crypto.createHash('sha256').update(rawContent, 'utf8').digest('hex');

  let parsed;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return {
      ok: false,
      errors: ['El archivo de respaldo está corrupto o no contiene JSON válido.'],
      provenanceVerified: false,
      provenanceVerifiedBy: 'none',
      cryptographicOriginSignature: false,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      errors: ['La raíz del respaldo debe ser un objeto JSON con metadatos y colecciones.'],
      provenanceVerified: false,
      provenanceVerifiedBy: 'none',
      cryptographicOriginSignature: false,
    };
  }

  const backupProjectId = String(parsed.projectId || '').trim();
  if (!backupProjectId) {
    errors.push('El respaldo no incluye el campo obligatorio projectId.');
  } else if (backupProjectId !== cleanExpectedProject) {
    errors.push(
      `El respaldo pertenece al proyecto "${backupProjectId}", pero se esperaba "${cleanExpectedProject}".`
    );
  }

  const backupDatabaseId = String(parsed.databaseId || '').trim();
  if (!backupDatabaseId) {
    errors.push('El respaldo no incluye el campo obligatorio databaseId.');
  } else if (backupDatabaseId !== cleanExpectedDb) {
    errors.push(
      `El respaldo pertenece a la base de datos "${backupDatabaseId}", pero se esperaba "${cleanExpectedDb}".`
    );
  }

  const rawCreatedAt = String(parsed.createdAt || '').trim();
  const createdAtMs = rawCreatedAt ? Date.parse(rawCreatedAt) : Number.NaN;
  if (!rawCreatedAt || Number.isNaN(createdAtMs)) {
    errors.push('El respaldo no incluye una fecha createdAt válida en formato ISO.');
  }

  const collections = parsed.collections;
  const collectionCounts = {};
  if (!collections || typeof collections !== 'object' || Array.isArray(collections)) {
    errors.push('El respaldo no incluye el objeto obligatorio collections.');
  } else {
    for (const colName of REQUIRED_BACKUP_COLLECTIONS) {
      const list = collections[colName];
      if (!Array.isArray(list)) {
        errors.push(`Falta la colección obligatoria "${colName}" o no es un arreglo.`);
        continue;
      }
      collectionCounts[colName] = list.length;
      const seenIds = new Set();
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          errors.push(`Registro inválido en "${colName}[${i}]": debe ser un objeto.`);
          break;
        }
        const rawId =
          typeof entry.id === 'string' && entry.id.trim().length > 0
            ? entry.id.trim()
            : typeof entry.uid === 'string' && entry.uid.trim().length > 0
              ? entry.uid.trim()
              : '';
        if (!rawId) {
          errors.push(`Registro inválido en "${colName}[${i}]": falta campo string "id" o "uid".`);
          break;
        }
        if (seenIds.has(rawId)) {
          errors.push(`Documento duplicado detectado en "${colName}": identificador "${rawId}" repetido.`);
          break;
        }
        seenIds.add(rawId);
      }
    }
  }

  const collectionsSha256 =
    collections && typeof collections === 'object' && !Array.isArray(collections)
      ? computeCanonicalCollectionsSha256(collections)
      : null;

  // MANDATORY collectionsSha256 check
  const rawDeclaredCollectionsSha =
    typeof parsed.collectionsSha256 === 'string' ? parsed.collectionsSha256.trim().toLowerCase() : '';
  if (!rawDeclaredCollectionsSha) {
    errors.push('El respaldo no incluye la suma de verificación obligatoria collectionsSha256.');
  } else if (!SHA256_HEX_RE.test(rawDeclaredCollectionsSha)) {
    errors.push('La suma de verificación collectionsSha256 tiene un formato inválido (se requiere SHA-256 hexadecimal de 64 caracteres).');
  } else if (!collectionsSha256 || rawDeclaredCollectionsSha !== collectionsSha256) {
    errors.push(
      'La suma de verificación collectionsSha256 del respaldo no coincide con las colecciones leídas.'
    );
  }

  // Optional checksumSha256 must also match canonical collections hash when present
  if (parsed.checksumSha256 !== undefined) {
    const rawDeclaredChecksum =
      typeof parsed.checksumSha256 === 'string' ? parsed.checksumSha256.trim().toLowerCase() : '';
    if (!SHA256_HEX_RE.test(rawDeclaredChecksum)) {
      errors.push('La suma de verificación checksumSha256 tiene un formato inválido.');
    } else if (!collectionsSha256 || rawDeclaredChecksum !== collectionsSha256) {
      errors.push(
        'La suma de verificación checksumSha256 del respaldo no coincide con el contenido.'
      );
    }
  }

  // Separate provenance manifest verification (mandatory to prove declared export origin + file integrity)
  let provenanceVerified = false;
  let exportSource = null;
  let exportedAtIso = null;

  if (typeof rawManifestContent !== 'string' || !rawManifestContent.trim()) {
    errors.push(
      'Falta el manifiesto de exportación independiente (--backup-manifest) necesario para verificar la procedencia del respaldo.'
    );
  } else {
    let manifest;
    try {
      manifest = JSON.parse(rawManifestContent);
    } catch {
      errors.push('El manifiesto de exportación está corrupto o no contiene JSON válido.');
      manifest = null;
    }

    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      if (manifest !== null) {
        errors.push('La raíz del manifiesto de exportación debe ser un objeto JSON.');
      }
    } else {
      const manifestErrorsBefore = errors.length;
      if (typeof manifest.manifestVersion !== 'number' || !Number.isInteger(manifest.manifestVersion) || manifest.manifestVersion < 1) {
        errors.push('El manifiesto de exportación no incluye un manifestVersion entero válido (>= 1).');
      }
      const mProject = String(manifest.projectId || '').trim();
      if (mProject !== cleanExpectedProject) {
        errors.push(`El manifiesto pertenece al proyecto "${mProject || '(vacío)'}", pero se esperaba "${cleanExpectedProject}".`);
      }
      const mDb = String(manifest.databaseId || '').trim();
      if (mDb !== cleanExpectedDb) {
        errors.push(`El manifiesto pertenece a la base de datos "${mDb || '(vacía)'}", pero se esperaba "${cleanExpectedDb}".`);
      }
      const rawExportedAt = String(manifest.exportedAt || '').trim();
      const exportedAtMs = rawExportedAt ? Date.parse(rawExportedAt) : Number.NaN;
      if (!rawExportedAt || Number.isNaN(exportedAtMs)) {
        errors.push('El manifiesto de exportación no incluye una fecha exportedAt ISO válida.');
      } else {
        exportedAtIso = new Date(exportedAtMs).toISOString();
        if (!Number.isNaN(createdAtMs) && exportedAtIso !== new Date(createdAtMs).toISOString()) {
          errors.push('La fecha exportedAt del manifiesto no coincide con createdAt del respaldo.');
        }
      }
      const mSource = String(manifest.exportSource || '').trim();
      if (!ALLOWED_BACKUP_EXPORT_SOURCES.includes(mSource)) {
        errors.push(
          `El origen exportSource "${mSource || '(vacío)'}" del manifiesto no está autorizado. Permitidos: ${ALLOWED_BACKUP_EXPORT_SOURCES.join(', ')}.`
        );
      } else {
        exportSource = mSource;
      }
      const mFileSha =
        typeof manifest.backupFileSha256 === 'string' ? manifest.backupFileSha256.trim().toLowerCase() : '';
      if (!SHA256_HEX_RE.test(mFileSha) || mFileSha !== fileSha256) {
        errors.push('El hash backupFileSha256 del manifiesto no coincide con el archivo de respaldo real.');
      }
      const mCollectionsSha =
        typeof manifest.collectionsSha256 === 'string' ? manifest.collectionsSha256.trim().toLowerCase() : '';
      if (!SHA256_HEX_RE.test(mCollectionsSha) || !collectionsSha256 || mCollectionsSha !== collectionsSha256) {
        errors.push('El hash collectionsSha256 del manifiesto no coincide con las colecciones del respaldo.');
      }
      const mCounts = manifest.collectionCounts;
      if (!mCounts || typeof mCounts !== 'object' || Array.isArray(mCounts)) {
        errors.push('El manifiesto de exportación no incluye el objeto obligatorio collectionCounts.');
      } else {
        for (const colName of REQUIRED_BACKUP_COLLECTIONS) {
          if (typeof collectionCounts[colName] === 'number' && mCounts[colName] !== collectionCounts[colName]) {
            errors.push(
              `El conteo de "${colName}" en el manifiesto (${mCounts[colName]}) no coincide con el respaldo (${collectionCounts[colName]}).`
            );
          }
        }
      }

      if (errors.length === manifestErrorsBefore) {
        provenanceVerified = true;
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      fileSha256,
      byteLength,
      provenanceVerified: false,
      provenanceVerifiedBy: 'none',
      cryptographicOriginSignature: false,
    };
  }

  return {
    ok: true,
    errors: [],
    backupFileName: backupFilePath ? String(backupFilePath).split(/[\\/]/).pop() : '',
    projectId: backupProjectId,
    databaseId: backupDatabaseId,
    createdAt: new Date(createdAtMs).toISOString(),
    exportedAt: exportedAtIso,
    verifiedAt,
    exportSource,
    byteLength,
    fileSha256,
    collectionsSha256,
    collectionCounts,
    provenanceVerified,
    provenanceVerifiedBy: provenanceVerified ? 'export_manifest_checksum' : 'none',
    cryptographicOriginSignature: false,
  };
}

export function buildReconciliationManifest({
  backupVerification,
  planSummary,
  conflictsCount,
  invalidRecordsCount,
  dryRun,
  appliedCount = 0,
  skippedExistingCount = 0,
  nowIso = new Date().toISOString(),
}) {
  return {
    manifestVersion: 1,
    generatedAt: nowIso,
    verifiedAt: backupVerification.verifiedAt || nowIso,
    exportedAt: backupVerification.exportedAt || backupVerification.createdAt,
    mode: dryRun ? 'dry-run' : 'apply',
    dryRun: Boolean(dryRun),
    projectId: backupVerification.projectId,
    databaseId: backupVerification.databaseId,
    backupFileSha256: backupVerification.fileSha256,
    collectionsSha256: backupVerification.collectionsSha256,
    collectionCounts: backupVerification.collectionCounts,
    validationResult: {
      ok: Boolean(backupVerification.ok),
      provenanceVerified: Boolean(backupVerification.provenanceVerified),
      provenanceVerifiedBy: backupVerification.provenanceVerifiedBy || 'none',
      exportSource: backupVerification.exportSource || null,
      cryptographicOriginSignature: false,
    },
    backup: {
      fileName: backupVerification.backupFileName || '',
      createdAt: backupVerification.createdAt,
      exportedAt: backupVerification.exportedAt || backupVerification.createdAt,
      byteLength: backupVerification.byteLength,
      fileSha256: backupVerification.fileSha256,
      collectionsSha256: backupVerification.collectionsSha256,
      collectionCounts: backupVerification.collectionCounts,
    },
    reconciliationSummary: {
      ...planSummary,
      conflictsUnresolved: conflictsCount,
      invalidRecords: invalidRecordsCount,
      appliedCount,
      skippedExistingCount,
    },
  };
}
