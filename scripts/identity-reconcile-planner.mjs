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
 * Strictly verifies a Firestore JSON backup file before allowing reconciliation `--apply`.
 *
 * Rejects:
 * - missing or unreadable files
 * - empty files (0 bytes or whitespace-only)
 * - corrupt / non-JSON files or non-object roots
 * - mismatched `projectId` or `databaseId`
 * - missing or invalid `createdAt` ISO timestamp
 * - missing or non-array required collections
 * - malformed record entries (must be plain objects with non-empty string `id` or `uid`)
 * - mismatched `collectionsSha256` or `checksumSha256` when provided in the backup
 */
export function verifyReconciliationBackup({
  backupFilePath,
  rawContent,
  expectedProjectId,
  expectedDatabaseId,
}) {
  const errors = [];
  const cleanExpectedProject = String(expectedProjectId || '').trim();
  const cleanExpectedDb = String(expectedDatabaseId || '(default)').trim() || '(default)';

  if (!cleanExpectedProject) {
    errors.push('projectId esperado no está configurado.');
  }

  if (typeof rawContent !== 'string') {
    return { ok: false, errors: ['Contenido del respaldo no disponible o ilegible.'] };
  }
  const byteLength = Buffer.byteLength(rawContent, 'utf8');
  if (byteLength === 0 || !rawContent.trim()) {
    return { ok: false, errors: ['El archivo de respaldo está vacío.'] };
  }

  const fileSha256 = crypto.createHash('sha256').update(rawContent, 'utf8').digest('hex');

  let parsed;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return {
      ok: false,
      errors: ['El archivo de respaldo está corrupto o no contiene JSON válido.'],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      errors: ['La raíz del respaldo debe ser un objeto JSON con metadatos y colecciones.'],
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
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          errors.push(`Registro inválido en "${colName}[${i}]": debe ser un objeto.`);
          break;
        }
        const hasKey =
          (typeof entry.id === 'string' && entry.id.trim().length > 0) ||
          (typeof entry.uid === 'string' && entry.uid.trim().length > 0);
        if (!hasKey) {
          errors.push(`Registro inválido en "${colName}[${i}]": falta campo string "id" o "uid".`);
          break;
        }
      }
    }
  }

  const collectionsSha256 =
    collections && typeof collections === 'object' && !Array.isArray(collections)
      ? computeCanonicalCollectionsSha256(collections)
      : null;

  if (typeof parsed.collectionsSha256 === 'string' && parsed.collectionsSha256.trim()) {
    const declared = parsed.collectionsSha256.trim().toLowerCase();
    if (!collectionsSha256 || declared !== collectionsSha256) {
      errors.push(
        'La suma de verificación collectionsSha256 del respaldo no coincide con las colecciones leídas.'
      );
    }
  }

  if (typeof parsed.checksumSha256 === 'string' && parsed.checksumSha256.trim()) {
    const declaredFile = parsed.checksumSha256.trim().toLowerCase();
    // checksumSha256 validates canonical collections payload (since embedding a file's own hash inside itself is circular).
    if (!collectionsSha256 || declaredFile !== collectionsSha256) {
      errors.push(
        'La suma de verificación checksumSha256 del respaldo no coincide con el contenido.'
      );
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      fileSha256,
      byteLength,
    };
  }

  return {
    ok: true,
    errors: [],
    backupFileName: backupFilePath ? String(backupFilePath).split(/[\\/]/).pop() : '',
    projectId: backupProjectId,
    databaseId: backupDatabaseId,
    createdAt: new Date(createdAtMs).toISOString(),
    byteLength,
    fileSha256,
    collectionsSha256,
    collectionCounts,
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
    mode: dryRun ? 'dry-run' : 'apply',
    dryRun: Boolean(dryRun),
    projectId: backupVerification.projectId,
    databaseId: backupVerification.databaseId,
    backup: {
      fileName: backupVerification.backupFileName || '',
      createdAt: backupVerification.createdAt,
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
