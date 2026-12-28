/**
 * Centralized Platform Legal & Fiscal Identification Service.
 *
 * Single source of truth stored at `configuracion_alexpress/plataforma_legal`
 * with immutable version history under `configuracion_alexpress/plataforma_legal/versiones/{id}`.
 *
 * - NEVER invents or assigns a provisional RIF.
 * - NEVER claims automatic SENIAT verification (format + Modulo-11 check only).
 * - Controlled versioning: V1.0 (initial, no RIF) -> V1.1 (first RIF save) -> V1.2...
 *   Duplicate saves of the exact same normalized RIF do NOT increment the version.
 */

import type { Firestore, DocumentData } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { validateSeniatDocumentFormat } from './fiscal.ts';

export const PLATFORM_LEGAL_CONFIG = {
  COLLECTION: 'configuracion_alexpress',
  DOC_ID: 'plataforma_legal',
  VERSIONS_SUBCOLLECTION: 'versiones',
  AUDIT_LOGS: 'audit_logs',
  INITIAL_VERSION: 'V1.0',
} as const;

export interface PlatformLegalState {
  platformRif: string;
  platformVersion: string;
  seniatVerified: false;
  rifUpdatedAt: string | null;
  rifUpdatedByUid: string;
  rifUpdatedByEmail: string;
  lastChangeReason: string;
}

export interface PlatformVersionHistoryEntry {
  id: string;
  version: string;
  previousVersion: string;
  previousRif: string;
  newRif: string;
  reason: string;
  actorUid: string;
  actorEmail: string;
  createdAt: string;
}

export const DEFAULT_PLATFORM_LEGAL_STATE: PlatformLegalState = {
  platformRif: '',
  platformVersion: PLATFORM_LEGAL_CONFIG.INITIAL_VERSION,
  seniatVerified: false,
  rifUpdatedAt: null,
  rifUpdatedByUid: '',
  rifUpdatedByEmail: '',
  lastChangeReason: 'Versión inicial sin RIF fiscal registrado.',
};

function toIsoSafe(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (typeof val === 'number' && Number.isFinite(val)) return new Date(val).toISOString();
  if (typeof val === 'object') {
    const maybe = val as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof maybe.toMillis === 'function') return new Date(maybe.toMillis()).toISOString();
    if (typeof maybe.seconds === 'number') return new Date(maybe.seconds * 1000).toISOString();
    if (typeof maybe._seconds === 'number') return new Date(maybe._seconds * 1000).toISOString();
  }
  return null;
}

function normalizeState(data: DocumentData | undefined): PlatformLegalState {
  const d = data || {};
  const rawVer = String(d.platform_version || PLATFORM_LEGAL_CONFIG.INITIAL_VERSION).trim();
  return {
    platformRif: String(d.platform_rif || '').trim(),
    platformVersion: /^V\d+\.\d+$/.test(rawVer) ? rawVer : PLATFORM_LEGAL_CONFIG.INITIAL_VERSION,
    seniatVerified: false,
    rifUpdatedAt: toIsoSafe(d.rif_updated_at),
    rifUpdatedByUid: String(d.rif_updated_by_uid || ''),
    rifUpdatedByEmail: String(d.rif_updated_by_email || ''),
    lastChangeReason: String(d.last_change_reason || DEFAULT_PLATFORM_LEGAL_STATE.lastChangeReason),
  };
}

export function bumpMinorVersion(currentVersion: string): string {
  const match = String(currentVersion || '').trim().match(/^V(\d+)\.(\d+)$/);
  if (!match) return 'V1.1';
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return `V${major}.${minor + 1}`;
}

export async function getPlatformLegalState(db: Firestore): Promise<PlatformLegalState> {
  const ref = db.collection(PLATFORM_LEGAL_CONFIG.COLLECTION).doc(PLATFORM_LEGAL_CONFIG.DOC_ID);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ...DEFAULT_PLATFORM_LEGAL_STATE };
  }
  return normalizeState(snap.data());
}

export async function getPlatformLegalOverview(db: Firestore): Promise<{
  state: PlatformLegalState;
  versions: PlatformVersionHistoryEntry[];
}> {
  const ref = db.collection(PLATFORM_LEGAL_CONFIG.COLLECTION).doc(PLATFORM_LEGAL_CONFIG.DOC_ID);
  const [stateSnap, versionsSnap] = await Promise.all([
    ref.get(),
    ref
      .collection(PLATFORM_LEGAL_CONFIG.VERSIONS_SUBCOLLECTION)
      .orderBy('created_at', 'desc')
      .limit(50)
      .get()
      .catch(() => null),
  ]);

  const state = stateSnap.exists ? normalizeState(stateSnap.data()) : { ...DEFAULT_PLATFORM_LEGAL_STATE };
  const versions: PlatformVersionHistoryEntry[] = (versionsSnap?.docs || []).map((d) => {
    const x = d.data() || {};
    return {
      id: d.id,
      version: String(x.version || ''),
      previousVersion: String(x.previous_version || ''),
      previousRif: String(x.previous_rif || ''),
      newRif: String(x.new_rif || ''),
      reason: String(x.reason || ''),
      actorUid: String(x.actor_uid || ''),
      actorEmail: String(x.actor_email || ''),
      createdAt: toIsoSafe(x.created_at) || '',
    };
  });

  return { state, versions };
}

export async function updatePlatformRifTransaction(
  db: Firestore,
  params: {
    rif: string;
    reason?: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
    nowMs?: number;
  }
): Promise<{
  ok: boolean;
  unchanged: boolean;
  state: PlatformLegalState;
  validationNote: string;
  versionCreated?: string;
}> {
  const rawInput = String(params.rif ?? '').trim();
  const isClearing = rawInput === '';
  let normalizedRif = '';

  if (!isClearing) {
    const check = validateSeniatDocumentFormat('RIF', rawInput);
    if (!check.valid) {
      const err = new Error(check.message) as Error & { status?: number };
      err.status = 400;
      throw err;
    }
    normalizedRif = check.normalized;
  }

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cleanReasonInput = String(params.reason || '').trim().slice(0, 260);
  const validationNote = isClearing
    ? 'RIF fiscal eliminado. Los documentos legales mostrarán que los datos fiscales están pendientes de actualización.'
    : 'Validación de formato y dígito Módulo-11 local. No equivale a una certificación automática ante el SENIAT.';

  const docRef = db.collection(PLATFORM_LEGAL_CONFIG.COLLECTION).doc(PLATFORM_LEGAL_CONFIG.DOC_ID);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    const current = snap.exists ? normalizeState(snap.data()) : { ...DEFAULT_PLATFORM_LEGAL_STATE };

    // Prevent accidental duplicate version bumps when saving the exact same normalized value
    if (current.platformRif === normalizedRif) {
      return {
        ok: true,
        unchanged: true,
        state: current,
        validationNote,
      };
    }

    const previousVersion = current.platformVersion;
    const nextVersion = bumpMinorVersion(previousVersion);
    const defaultReason = isClearing
      ? 'Retiro del RIF fiscal oficial de AlExpressVE.'
      : current.platformRif === ''
        ? 'Registro inicial del RIF fiscal oficial de AlExpressVE.'
        : 'Actualización del RIF fiscal oficial de AlExpressVE.';
    const finalReason = cleanReasonInput || defaultReason;

    // Seed initial V1.0 record in immutable history if this is the very first version transition
    if (!snap.exists) {
      const initialRef = docRef.collection(PLATFORM_LEGAL_CONFIG.VERSIONS_SUBCOLLECTION).doc('V1.0');
      tx.set(initialRef, {
        version: 'V1.0',
        previous_version: '',
        previous_rif: '',
        new_rif: '',
        reason: 'Versión inicial sin RIF fiscal registrado.',
        actor_uid: 'sistema',
        actor_email: 'sistema',
        created_at: FieldValue.serverTimestamp(),
      });
    }

    const nextVerRef = docRef.collection(PLATFORM_LEGAL_CONFIG.VERSIONS_SUBCOLLECTION).doc(nextVersion);
    tx.set(nextVerRef, {
      version: nextVersion,
      previous_version: previousVersion,
      previous_rif: current.platformRif,
      new_rif: normalizedRif,
      reason: finalReason,
      actor_uid: params.actorUid,
      actor_email: params.actorEmail.slice(0, 160),
      created_at: FieldValue.serverTimestamp(),
    });

    tx.set(docRef, {
      platform_rif: normalizedRif,
      platform_version: nextVersion,
      seniat_verified: false,
      rif_updated_at: nowIso,
      rif_updated_by_uid: params.actorUid,
      rif_updated_by_email: params.actorEmail.slice(0, 160),
      last_change_reason: finalReason,
      updated_at: FieldValue.serverTimestamp(),
    });

    const auditRef = db.collection(PLATFORM_LEGAL_CONFIG.AUDIT_LOGS).doc();
    tx.set(auditRef, {
      actor_uid: params.actorUid,
      actor_name: params.actorEmail.slice(0, 160),
      actor_role: params.actorRole,
      action: isClearing ? 'PLATFORM_RIF_CLEARED' : 'PLATFORM_RIF_UPDATED',
      target_type: 'configuracion_alexpress',
      target_id: PLATFORM_LEGAL_CONFIG.DOC_ID,
      details: `RIF: ${current.platformRif || '(sin registrar)'} -> ${normalizedRif || '(sin registrar)'} | Versión: ${previousVersion} -> ${nextVersion} | Motivo: ${finalReason}`,
      created_at: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      unchanged: false,
      versionCreated: nextVersion,
      validationNote,
      state: {
        platformRif: normalizedRif,
        platformVersion: nextVersion,
        seniatVerified: false,
        rifUpdatedAt: nowIso,
        rifUpdatedByUid: params.actorUid,
        rifUpdatedByEmail: params.actorEmail,
        lastChangeReason: finalReason,
      },
    };
  });
}
