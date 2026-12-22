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

  const pushCandidate = (sourceType, uid, docType, rawNumber, role, sourceUpdatedAt) => {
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
      canonicalKeyInput: norm.canonicalKeyInput,
      docMasked: norm.masked,
      role,
      sourceUpdatedAt: sourceUpdatedAt ?? null,
    });
    grouped.set(hmacKey, list);
  };

  for (const b of buyers) {
    pushCandidate('comprador', String(b.uid || ''), 'CEDULA', b.cedula, 'titular', b.updated_at ?? null);
  }

  for (const m of merchants) {
    const docType = m.tipo_documento === 'RIF' ? 'RIF' : 'CEDULA';
    pushCandidate('comercio', String(m.uid || ''), docType, m.rif_cedula, 'titular', m.updated_at ?? null);
    if (docType === 'RIF' && String(m.cedula_representante || '').trim()) {
      pushCandidate(
        'comercio',
        String(m.uid || ''),
        'CEDULA',
        m.cedula_representante,
        'representante_legal',
        m.updated_at ?? null
      );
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
      sourceMeta: {
        collection: solo.sourceType === 'comprador' ? 'compradores_alexpress' : 'comercios_alexpress',
        uid: solo.uid,
        role: solo.role,
        expectedDocType: solo.docType,
        expectedCanonicalKeyInput: solo.canonicalKeyInput,
        expectedUpdatedAt: solo.sourceUpdatedAt,
      },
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
 * Auxiliary helper to generate a local metadata manifest alongside a Firestore JSON backup.
 *
 * IMPORTANT SECURITY NOTICE:
 * A locally generated manifest ONLY proves structural integrity and internal hash consistency
 * of declared metadata. It does NOT authenticate the official origin of the backup and is NEVER
 * treated as proof of Google/Firestore cryptographic authenticity.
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
    originAuthenticated: false,
    cryptographicOriginSignature: false,
    originNotice:
      'Manifiesto auxiliar generado localmente: acredita únicamente integridad estructural y consistencia de hashes declarados; NO autentica criptográficamente el origen ni sustituye una firma oficial de Google/Firestore.',
  };
}

const UNAUTHENTICATED_APPLY_BLOCK_REASON =
  'Modo --apply bloqueado: no existe un mecanismo verificable de autenticación criptográfica del origen del respaldo (originAuthenticated: false, cryptographicOriginSignature: false). Los hashes SHA-256, un manifiesto local y las banderas manuales solo confirman consistencia interna, no autenticidad oficial.';

/**
 * Strictly validates structural integrity AND manifest consistency of a Firestore JSON backup,
 * while ALWAYS distinguishing those checks from cryptographic origin authenticity.
 *
 * Explicitly separates:
 * 1. `integrityValid` (file structure, schema, duplicate IDs, mandatory collectionsSha256, checksumSha256)
 * 2. `manifestConsistent` (separate manifest parses cleanly and matches declared metadata & hashes)
 * 3. `originAuthenticated` (ALWAYS `false` — no cryptographic signature / trusted export verifier implemented)
 * 4. `applyAllowed` (ALWAYS `false` when `!originAuthenticated`)
 *
 * Never sets `originAuthenticated: true` or implies official provenance from local manifests or matching hashes.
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
  const warnings = [];
  const cleanExpectedProject = String(expectedProjectId || '').trim();
  const cleanExpectedDb = String(expectedDatabaseId || '(default)').trim() || '(default)';

  if (!cleanExpectedProject) {
    errors.push('projectId esperado no está configurado.');
  }

  if (typeof rawContent !== 'string') {
    return {
      ok: false,
      integrityValid: false,
      manifestConsistent: false,
      originAuthenticated: false,
      cryptographicOriginSignature: false,
      originVerificationStatus: 'integrity_failed',
      applyAllowed: false,
      applyBlockReason: UNAUTHENTICATED_APPLY_BLOCK_REASON,
      errors: ['Contenido del respaldo no disponible o ilegible.'],
      warnings,
    };
  }
  const byteLength = Buffer.byteLength(rawContent, 'utf8');
  if (byteLength === 0 || !rawContent.trim()) {
    return {
      ok: false,
      integrityValid: false,
      manifestConsistent: false,
      originAuthenticated: false,
      cryptographicOriginSignature: false,
      originVerificationStatus: 'integrity_failed',
      applyAllowed: false,
      applyBlockReason: UNAUTHENTICATED_APPLY_BLOCK_REASON,
      errors: ['El archivo de respaldo está vacío.'],
      warnings,
    };
  }

  const fileSha256 = crypto.createHash('sha256').update(rawContent, 'utf8').digest('hex');

  let parsed;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return {
      ok: false,
      integrityValid: false,
      manifestConsistent: false,
      originAuthenticated: false,
      cryptographicOriginSignature: false,
      originVerificationStatus: 'integrity_failed',
      applyAllowed: false,
      applyBlockReason: UNAUTHENTICATED_APPLY_BLOCK_REASON,
      errors: ['El archivo de respaldo está corrupto o no contiene JSON válido.'],
      warnings,
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      integrityValid: false,
      manifestConsistent: false,
      originAuthenticated: false,
      cryptographicOriginSignature: false,
      originVerificationStatus: 'integrity_failed',
      applyAllowed: false,
      applyBlockReason: UNAUTHENTICATED_APPLY_BLOCK_REASON,
      errors: ['La raíz del respaldo debe ser un objeto JSON con metadatos y colecciones.'],
      warnings,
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
    errors.push(
      'La suma de verificación collectionsSha256 tiene un formato inválido (se requiere SHA-256 hexadecimal de 64 caracteres).'
    );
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

  const integrityValid = errors.length === 0;

  // Separate local manifest consistency check.
  // Passing this check NEVER authenticates official origin!
  let manifestConsistent = false;
  let exportSource = null;
  let exportedAtIso = null;
  const manifestErrors = [];

  if (typeof rawManifestContent !== 'string' || !rawManifestContent.trim()) {
    manifestErrors.push(
      'Falta el manifiesto de metadatos independiente (--backup-manifest) requerido para comprobar consistencia de hashes declarados.'
    );
  } else {
    let manifest;
    try {
      manifest = JSON.parse(rawManifestContent);
    } catch {
      manifestErrors.push('El manifiesto de exportación está corrupto o no contiene JSON válido.');
      manifest = null;
    }

    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      if (manifest !== null) {
        manifestErrors.push('La raíz del manifiesto de exportación debe ser un objeto JSON.');
      }
    } else {
      if (
        typeof manifest.manifestVersion !== 'number' ||
        !Number.isInteger(manifest.manifestVersion) ||
        manifest.manifestVersion < 1
      ) {
        manifestErrors.push('El manifiesto de exportación no incluye un manifestVersion entero válido (>= 1).');
      }
      const mProject = String(manifest.projectId || '').trim();
      if (mProject !== cleanExpectedProject) {
        manifestErrors.push(
          `El manifiesto pertenece al proyecto "${mProject || '(vacío)'}", pero se esperaba "${cleanExpectedProject}".`
        );
      }
      const mDb = String(manifest.databaseId || '').trim();
      if (mDb !== cleanExpectedDb) {
        manifestErrors.push(
          `El manifiesto pertenece a la base de datos "${mDb || '(vacía)'}", pero se esperaba "${cleanExpectedDb}".`
        );
      }
      const rawExportedAt = String(manifest.exportedAt || '').trim();
      const exportedAtMs = rawExportedAt ? Date.parse(rawExportedAt) : Number.NaN;
      if (!rawExportedAt || Number.isNaN(exportedAtMs)) {
        manifestErrors.push('El manifiesto de exportación no incluye una fecha exportedAt ISO válida.');
      } else {
        exportedAtIso = new Date(exportedAtMs).toISOString();
        if (!Number.isNaN(createdAtMs) && exportedAtIso !== new Date(createdAtMs).toISOString()) {
          manifestErrors.push('La fecha exportedAt del manifiesto no coincide con createdAt del respaldo.');
        }
      }
      const mSource = String(manifest.exportSource || '').trim();
      if (!ALLOWED_BACKUP_EXPORT_SOURCES.includes(mSource)) {
        manifestErrors.push(
          `El origen declarado exportSource "${mSource || '(vacío)'}" no está permitido. Permitidos: ${ALLOWED_BACKUP_EXPORT_SOURCES.join(', ')}.`
        );
      } else {
        exportSource = mSource;
      }
      const mFileSha =
        typeof manifest.backupFileSha256 === 'string' ? manifest.backupFileSha256.trim().toLowerCase() : '';
      if (!SHA256_HEX_RE.test(mFileSha) || mFileSha !== fileSha256) {
        manifestErrors.push('El hash backupFileSha256 del manifiesto no coincide con el archivo de respaldo real.');
      }
      const mCollectionsSha =
        typeof manifest.collectionsSha256 === 'string'
          ? manifest.collectionsSha256.trim().toLowerCase()
          : '';
      if (!SHA256_HEX_RE.test(mCollectionsSha) || !collectionsSha256 || mCollectionsSha !== collectionsSha256) {
        manifestErrors.push('El hash collectionsSha256 del manifiesto no coincide con las colecciones del respaldo.');
      }
      const mCounts = manifest.collectionCounts;
      if (!mCounts || typeof mCounts !== 'object' || Array.isArray(mCounts)) {
        manifestErrors.push('El manifiesto de exportación no incluye el objeto obligatorio collectionCounts.');
      } else {
        for (const colName of REQUIRED_BACKUP_COLLECTIONS) {
          if (typeof collectionCounts[colName] === 'number' && mCounts[colName] !== collectionCounts[colName]) {
            manifestErrors.push(
              `El conteo de "${colName}" en el manifiesto (${mCounts[colName]}) no coincide con el respaldo (${collectionCounts[colName]}).`
            );
          }
        }
      }
      if (manifestErrors.length === 0) {
        manifestConsistent = true;
      }
    }
  }

  errors.push(...manifestErrors);
  warnings.push(
    'Un manifiesto local con hashes coincidentes NO autentica criptográficamente el origen oficial del respaldo (originAuthenticated: false, cryptographicOriginSignature: false).'
  );

  // Even when integrityValid && manifestConsistent are both true, originAuthenticated is ALWAYS false
  // because no cryptographic Google/Firestore signature verifier exists.
  const originAuthenticated = false;
  const cryptographicOriginSignature = false;
  const originVerificationStatus = !integrityValid
    ? 'integrity_failed'
    : !manifestConsistent
      ? 'manifest_missing_or_invalid'
      : 'unauthenticated_local_manifest_only';

  if (errors.length > 0) {
    return {
      ok: false,
      integrityValid,
      manifestConsistent,
      originAuthenticated,
      cryptographicOriginSignature,
      originVerificationStatus,
      applyAllowed: false,
      applyBlockReason: UNAUTHENTICATED_APPLY_BLOCK_REASON,
      errors,
      warnings,
      fileSha256,
      byteLength,
    };
  }

  return {
    ok: true,
    integrityValid: true,
    manifestConsistent: true,
    originAuthenticated: false,
    cryptographicOriginSignature: false,
    originVerificationStatus: 'unauthenticated_local_manifest_only',
    applyAllowed: false,
    applyBlockReason: UNAUTHENTICATED_APPLY_BLOCK_REASON,
    errors: [],
    warnings,
    backupFileName: backupFilePath ? String(backupFilePath).split(/[\\/]/).pop() : '',
    projectId: backupProjectId,
    databaseId: backupDatabaseId,
    createdAt: new Date(createdAtMs).toISOString(),
    exportedAt: exportedAtIso,
    verifiedAt,
    declaredExportSource: exportSource,
    byteLength,
    fileSha256,
    collectionsSha256,
    collectionCounts,
  };
}

/**
 * Concurrency-safe reconciliation writer (defense-in-depth).
 *
 * Security gates:
 * 1. Hard-fails immediately if `!backupVerification.originAuthenticated` OR `!backupVerification.cryptographicOriginSignature`.
 * 2. Compares initial live Firestore snapshot SHA-256 against `backupVerification.collectionsSha256`.
 * 3. Inside EACH per-item transaction, re-reads BOTH the identity key document AND the source account document
 *    (`compradores_alexpress/{uid}` or `comercios_alexpress/{uid}`) BEFORE writing:
 *    - Aborts if the source account was deleted or mutated after validation (TOCTOU protection).
 *    - Aborts if the normalized document no longer derives the exact same HMAC key.
 *    - Aborts if `expectedUpdatedAt` changed since planning.
 *    - Skips if the identity key already exists.
 *
 * Known Firestore limitation:
 * Firestore cannot atomically lock all 3 collections globally across unbounded datasets inside a single
 * transaction. Therefore, `globalAtomicSnapshotLock` is ALWAYS `false`, and CLI `--apply` remains blocked.
 */
export async function executeGuardedReconciliationWrite({
  backupVerification,
  hmacSecret,
  adapter,
}) {
  if (
    !backupVerification ||
    backupVerification.integrityValid !== true ||
    backupVerification.manifestConsistent !== true
  ) {
    return {
      ok: false,
      blockedReason: 'backup_integrity_or_manifest_invalid',
      error: 'Respaldo inválido o manifiesto inconsistente.',
      globalAtomicSnapshotLock: false,
      appliedCount: 0,
      skippedExistingCount: 0,
      abortedDriftCount: 0,
      abortedItems: [],
    };
  }
  if (
    backupVerification.originAuthenticated !== true ||
    backupVerification.cryptographicOriginSignature !== true
  ) {
    return {
      ok: false,
      blockedReason: 'origin_unauthenticated',
      error: UNAUTHENTICATED_APPLY_BLOCK_REASON,
      globalAtomicSnapshotLock: false,
      appliedCount: 0,
      skippedExistingCount: 0,
      abortedDriftCount: 0,
      abortedItems: [],
    };
  }

  const initialSnapshot = await adapter.readCollectionsSnapshot();
  const initialLiveSha = computeCanonicalCollectionsSha256(initialSnapshot);
  if (initialLiveSha !== backupVerification.collectionsSha256) {
    return {
      ok: false,
      blockedReason: 'live_snapshot_drift',
      error:
        'Los datos actuales en Firestore NO coinciden con collectionsSha256 del respaldo verificado.',
      globalAtomicSnapshotLock: false,
      appliedCount: 0,
      skippedExistingCount: 0,
      abortedDriftCount: 0,
      abortedItems: [],
    };
  }

  const plan = planLegacyIdentityReconciliation({
    buyers: initialSnapshot.compradores_alexpress || [],
    merchants: initialSnapshot.comercios_alexpress || [],
    existingIdentities: initialSnapshot.identidades_registradas || [],
    hmacSecret,
  });

  let appliedCount = 0;
  let skippedExistingCount = 0;
  const abortedItems = [];

  for (const item of plan.toCreate) {
    const meta = item.sourceMeta;
    const outcome = await adapter.runTransaction(async (tx) => {
      // ALL reads strictly BEFORE any write
      const existingIdentity = await tx.get('identidades_registradas', item.hmacKey);
      const sourceDoc = await tx.get(meta.collection, meta.uid);

      if (existingIdentity.exists) {
        return { status: 'skipped_existing' };
      }
      if (!sourceDoc.exists) {
        return { status: 'aborted_drift', reason: 'source_document_deleted_toctou' };
      }
      const liveData = sourceDoc.data() || {};
      if (meta.expectedUpdatedAt !== null && meta.expectedUpdatedAt !== undefined) {
        if ((liveData.updated_at ?? null) !== meta.expectedUpdatedAt) {
          return { status: 'aborted_drift', reason: 'source_document_version_changed_toctou' };
        }
      }

      const liveDocType =
        meta.collection === 'compradores_alexpress'
          ? 'CEDULA'
          : meta.role === 'representante_legal'
            ? 'CEDULA'
            : liveData.tipo_documento === 'RIF'
              ? 'RIF'
              : 'CEDULA';
      const liveRawDoc =
        meta.collection === 'compradores_alexpress'
          ? liveData.cedula
          : meta.role === 'representante_legal'
            ? liveData.cedula_representante
            : liveData.rif_cedula;

      const reNorm = normalizeLegacyDocument(liveDocType, liveRawDoc);
      if (
        !reNorm.ok ||
        liveDocType !== meta.expectedDocType ||
        reNorm.canonicalKeyInput !== meta.expectedCanonicalKeyInput ||
        deriveHmacKey(reNorm.canonicalKeyInput, hmacSecret) !== item.hmacKey
      ) {
        return { status: 'aborted_drift', reason: 'source_document_changed_toctou' };
      }

      tx.create('identidades_registradas', item.hmacKey, {
        ...item.docData,
        created_at: adapter.serverTimestamp(),
        updated_at: adapter.serverTimestamp(),
      });
      return { status: 'created' };
    });

    if (outcome.status === 'created') {
      appliedCount += 1;
    } else if (outcome.status === 'skipped_existing') {
      skippedExistingCount += 1;
    } else if (outcome.status === 'aborted_drift') {
      abortedItems.push({
        identityKeyPrefix: item.identityKeyPrefix,
        uid: meta.uid,
        collection: meta.collection,
        reason: outcome.reason,
      });
    }
  }

  return {
    ok: abortedItems.length === 0,
    blockedReason: abortedItems.length > 0 ? 'concurrent_toctou_drift_detected' : null,
    globalAtomicSnapshotLock: false,
    appliedCount,
    skippedExistingCount,
    abortedDriftCount: abortedItems.length,
    abortedItems,
    planSummary: plan.summary,
    conflictsCount: plan.conflicts.length,
    invalidRecordsCount: plan.invalidRecords.length,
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
  liveCollectionsSha256 = null,
  liveStateMatched = null,
  nowIso = new Date().toISOString(),
}) {
  const originAuthenticated = Boolean(backupVerification.originAuthenticated) &&
    Boolean(backupVerification.cryptographicOriginSignature);

  return {
    manifestVersion: 2,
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
    integrityCheck: {
      integrityValid: Boolean(backupVerification.integrityValid),
      backupFileSha256: backupVerification.fileSha256,
      collectionsSha256: backupVerification.collectionsSha256,
      collectionCounts: backupVerification.collectionCounts,
    },
    manifestConsistency: {
      manifestConsistent: Boolean(backupVerification.manifestConsistent),
      declaredExportSource: backupVerification.declaredExportSource || null,
      declaredMetadataOnly: true,
    },
    liveStateCheck: {
      checked: liveStateMatched !== null,
      matched: liveStateMatched,
      liveCollectionsSha256,
      globalAtomicSnapshotLock: false,
    },
    originAuthentication: {
      originAuthenticated,
      cryptographicOriginSignature: Boolean(backupVerification.cryptographicOriginSignature),
      status: backupVerification.originVerificationStatus || 'unauthenticated_no_cryptographic_origin_proof',
      note: 'Un manifiesto local con hashes coincidentes NO demuestra autenticidad criptográfica del origen oficial.',
    },
    applyAllowed: false,
    applyBlockReason: backupVerification.applyBlockReason || UNAUTHENTICATED_APPLY_BLOCK_REASON,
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
