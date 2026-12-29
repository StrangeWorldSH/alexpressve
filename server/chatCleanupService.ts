/**
 * Safe, paginated (persistent cursor), idempotent, concurrency-locked 7-day inactive conversation cleanup service.
 *
 * Cleans ONLY inactive messaging threads and their message subcollections:
 *   - mensajes_tiendas (+ subcollection mensajes)
 *   - soporte_chats (+ subcollection mensajes)
 *   - tickets_soporte (+ subcollection respuestas) — only when closed/resolved & no legal hold
 *
 * Concurrency safety:
 *   - Global run lock (`sistema_mantenimiento/limpieza_chats_lock`) prevents simultaneous cleanup workers.
 *   - Per-conversation transactional lease (`limpieza_en_progreso`, `limpieza_run_id`, `limpieza_lease_expires_ms`)
 *     coordinates directly with message-sending endpoints (`sendModeratedStoreChatMessage`) so a thread
 *     cannot be deleted while a new message is being sent.
 *   - Final transactional verification right before thread deletion releases the lease and aborts
 *     safely if any new client message or hold flag appeared during subcollection cleanup.
 *
 * NEVER deletes: orders (compras_generales / subpedidos_alexpress), receipts/payments,
 * delivery proofs, refunds, infractions, sanctions, appeals, or audit_logs.
 */

import crypto from 'node:crypto';
import type { Firestore, DocumentData, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { getAutoCleanupConfig } from './autoCleanupService.ts';

export const INACTIVE_CHAT_DAYS = 7;
export const INACTIVE_CHAT_MAX_AGE_MS = INACTIVE_CHAT_DAYS * 24 * 60 * 60 * 1000;
export const CLEANUP_LOCK_TTL_MS = 10 * 60 * 1000;
export const CLEANUP_CHAT_LEASE_TTL_MS = 2 * 60 * 1000;
const FUTURE_CLOCK_SKEW_MS = 60 * 1000;

export const CLEANUP_COLLECTIONS = {
  STORE_CHATS: 'mensajes_tiendas',
  STORE_CHAT_MESSAGES: 'mensajes',
  SUPPORT_CHATS: 'soporte_chats',
  SUPPORT_MESSAGES: 'mensajes',
  TICKETS: 'tickets_soporte',
  TICKET_REPLIES: 'respuestas',
  HELD_MESSAGES: 'mensajes_retenidos',
  INFRACTIONS: 'infracciones_chat',
  APPEALS: 'apelaciones_moderacion',
  REFUNDS: 'reembolsos_alexpress',
  RUN_LOGS: 'limpieza_chats_ejecuciones',
  TOMBSTONES: 'limpieza_chats_registro',
  PENDING_ATTACHMENTS: 'limpieza_archivos_pendientes',
  LOCK_DOC: 'sistema_mantenimiento',
  LOCK_ID: 'limpieza_chats_lock',
  CURSOR_ID: 'limpieza_chats_cursor',
} as const;

export type CleanupCollectionKind = 'mensajes_tiendas' | 'soporte_chats' | 'tickets_soporte';

export interface CleanupCursorState {
  cursors: Partial<Record<CleanupCollectionKind, string | null>>;
  wrappedCount: number;
  updatedAt?: string;
}

export interface CleanupCandidate {
  collection: CleanupCollectionKind;
  chatId: string;
  lastClientActivityIso: string;
  inactiveDays: number;
  eligible: boolean;
  skipReason?: string;
}

export interface CleanupRunResult {
  runId: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  skippedDueToLock: boolean;
  skippedGlobalDisabled?: boolean;
  scannedCount: number;
  eligibleCount: number;
  deletedCount: number;
  deletedMessagesCount: number;
  cleanedAttachmentsCount: number;
  deferredExternalAttachmentsCount: number;
  skippedSharedAttachmentsCount: number;
  skippedProtectedCount: number;
  skippedRaceCount: number;
  errorCount: number;
  cursorsUsed: Partial<Record<CleanupCollectionKind, string | null>>;
  cursorsNext: Partial<Record<CleanupCollectionKind, string | null>>;
  candidates: CleanupCandidate[];
  errors: Array<{ collection: string; chatId: string; error: string }>;
}

export interface CleanupAttachmentHandler {
  deleteAttachmentUrl?: (url: string, collection: CleanupCollectionKind, chatId: string) => Promise<'deleted' | 'deferred_external' | 'skipped'>;
}

function toEpochMs(val: unknown): number | null {
  if (!val) return null;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof val === 'object') {
    const maybe = val as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof maybe.toMillis === 'function') {
      const m = maybe.toMillis();
      return Number.isFinite(m) ? m : null;
    }
    if (typeof maybe.seconds === 'number') return maybe.seconds * 1000;
    if (typeof maybe._seconds === 'number') return maybe._seconds * 1000;
  }
  return null;
}

/**
 * Determine last REAL client interaction timestamp.
 * Explicitly prefers `ultima_interaccion_cliente_at` so internal maintenance
 * or admin-only updates do NOT artificially reset the 7-day inactivity clock.
 * Guards against spoofed future timestamps by clamping to `nowMs` when >60s ahead.
 */
export function resolveLastClientActivityMs(data: DocumentData, nowMs?: number): number | null {
  const clientTs = toEpochMs(data?.ultima_interaccion_cliente_at);
  const raw = clientTs !== null ? clientTs : (toEpochMs(data?.updated_at) ?? toEpochMs(data?.created_at));
  if (raw === null) return null;
  if (typeof nowMs === 'number' && raw > nowMs + FUTURE_CLOCK_SKEW_MS) {
    // Reject spoofed future timestamps from skewing age math: treat as "now" (protected, never negative days)
    return nowMs;
  }
  return raw;
}

function hasExplicitHoldFlag(data: DocumentData): string | null {
  if (data?.en_investigacion === true) return 'en_investigacion';
  if (data?.legal_hold === true || data?.retencion_legal === true) return 'retencion_legal';
  if (data?.revision_administrativa === true) return 'revision_administrativa';
  if (data?.disputa_pago === true || data?.en_disputa === true) return 'disputa_pago';
  return null;
}

export function isCleanupLeaseActive(data: DocumentData | undefined, nowMs: number): boolean {
  if (!data || data.limpieza_en_progreso !== true) return false;
  const expiresAt = toEpochMs(data.limpieza_lease_expires_ms) ?? 0;
  return expiresAt > nowMs;
}

async function isConversationProtected(
  db: Firestore,
  collection: CleanupCollectionKind,
  chatId: string,
  data: DocumentData
): Promise<string | null> {
  const flag = hasExplicitHoldFlag(data);
  if (flag) return flag;

  if (collection === CLEANUP_COLLECTIONS.TICKETS) {
    const estado = String(data?.estado || '').toLowerCase();
    if (estado !== 'cerrado' && estado !== 'resuelto') {
      return 'ticket_abierto';
    }
    const relatedOrderId = String(data?.subpedido_id || '').trim();
    if (relatedOrderId) {
      let refundSnap;
      try {
        refundSnap = await db
          .collection(CLEANUP_COLLECTIONS.REFUNDS)
          .where('subpedido_id', '==', relatedOrderId)
          .limit(1)
          .get();
      } catch {
        // Fail closed: an unavailable refund query must never authorize chat deletion.
        return 'verificacion_reembolso_no_disponible';
      }
      if (!refundSnap.empty) {
        const refData = refundSnap.docs[0].data() || {};
        const refStatus = String(refData.estado || '').toLowerCase();
        if (refStatus !== 'completado' && refStatus !== 'rechazado' && refStatus !== 'resuelto') {
          return 'reembolso_activo';
        }
      }
    }
  }

  if (collection === CLEANUP_COLLECTIONS.STORE_CHATS) {
    let heldSnap;
    try {
      heldSnap = await db
        .collection(CLEANUP_COLLECTIONS.HELD_MESSAGES)
        .where('chat_id', '==', chatId)
        .where('estado', '==', 'pending_review')
        .limit(1)
        .get();
    } catch {
      return 'verificacion_mensajes_retenidos_no_disponible';
    }
    if (!heldSnap.empty) {
      return 'mensaje_retenido_pendiente';
    }

    let appealSnap;
    try {
      appealSnap = await db
        .collection(CLEANUP_COLLECTIONS.APPEALS)
        .where('chat_id', '==', chatId)
        .where('estado', '==', 'pending_review')
        .limit(1)
        .get();
    } catch {
      return 'verificacion_apelaciones_no_disponible';
    }
    if (!appealSnap.empty) {
      return 'apelacion_pendiente';
    }
  }

  return null;
}

function collectAttachmentUrlsFromMessage(data: DocumentData): string[] {
  const urls: string[] = [];
  for (const field of ['imagen_url', 'adjunto_url', 'archivo_url', 'media_url']) {
    const v = data?.[field];
    if (typeof v === 'string' && v.trim().length > 0 && /^https?:\/\//i.test(v.trim())) {
      urls.push(v.trim());
    }
  }
  return urls;
}

async function loadCleanupCursors(db: Firestore): Promise<CleanupCursorState> {
  try {
    const snap = await db
      .collection(CLEANUP_COLLECTIONS.LOCK_DOC)
      .doc(CLEANUP_COLLECTIONS.CURSOR_ID)
      .get();
    if (!snap.exists) {
      return { cursors: {}, wrappedCount: 0 };
    }
    const d = snap.data() || {};
    const raw = (d.cursors && typeof d.cursors === 'object') ? (d.cursors as Record<string, unknown>) : {};
    const cursors: Partial<Record<CleanupCollectionKind, string | null>> = {};
    for (const k of ['mensajes_tiendas', 'soporte_chats', 'tickets_soporte'] as CleanupCollectionKind[]) {
      cursors[k] = typeof raw[k] === 'string' && raw[k] ? String(raw[k]) : null;
    }
    return {
      cursors,
      wrappedCount: Math.max(0, Math.floor(Number(d.wrapped_count || 0))),
      updatedAt: typeof d.updated_at_iso === 'string' ? d.updated_at_iso : undefined,
    };
  } catch {
    return { cursors: {}, wrappedCount: 0 };
  }
}

async function saveCleanupCursors(
  db: Firestore,
  state: CleanupCursorState,
  nowMs: number
): Promise<void> {
  await db
    .collection(CLEANUP_COLLECTIONS.LOCK_DOC)
    .doc(CLEANUP_COLLECTIONS.CURSOR_ID)
    .set({
      cursors: {
        mensajes_tiendas: state.cursors.mensajes_tiendas ?? null,
        soporte_chats: state.cursors.soporte_chats ?? null,
        tickets_soporte: state.cursors.tickets_soporte ?? null,
      },
      wrapped_count: state.wrappedCount,
      updated_at_iso: new Date(nowMs).toISOString(),
      updated_at: FieldValue.serverTimestamp(),
    })
    .catch(() => undefined);
}

async function acquireCleanupLock(db: Firestore, runId: string, nowMs: number): Promise<boolean> {
  const lockRef = db.collection(CLEANUP_COLLECTIONS.LOCK_DOC).doc(CLEANUP_COLLECTIONS.LOCK_ID);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(lockRef);
      if (snap.exists) {
        const d = snap.data() || {};
        const expiresAt = toEpochMs(d.expires_at_ms) ?? 0;
        if (expiresAt > nowMs && d.run_id !== runId) {
          return false;
        }
      }
      tx.set(lockRef, {
        run_id: runId,
        acquired_at_ms: nowMs,
        expires_at_ms: nowMs + CLEANUP_LOCK_TTL_MS,
        updated_at: FieldValue.serverTimestamp(),
      });
      return true;
    });
  } catch {
    return false;
  }
}

async function releaseCleanupLock(db: Firestore, runId: string): Promise<void> {
  const lockRef = db.collection(CLEANUP_COLLECTIONS.LOCK_DOC).doc(CLEANUP_COLLECTIONS.LOCK_ID);
  await db
    .runTransaction(async (tx) => {
      const snap = await tx.get(lockRef);
      if (snap.exists && snap.data()?.run_id === runId) {
        tx.delete(lockRef);
      }
    })
    .catch(() => undefined);
}

/**
 * Phase 1: Atomically claim a short-lived lease on a conversation thread inside a Firestore transaction.
 * Rejects claiming if the doc disappeared, became active, acquired a hold flag, or has another active lease.
 */
async function claimConversationForCleanup(
  db: Firestore,
  collection: CleanupCollectionKind,
  chatId: string,
  runId: string,
  cutoffMs: number,
  nowMs: number
): Promise<{ ok: true; data: DocumentData; lastMs: number } | { ok: false; reason: 'missing' | 'active_or_recent' | 'hold' | 'leased' }> {
  const docRef = db.collection(collection).doc(chatId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) return { ok: false, reason: 'missing' };
    const d = snap.data() || {};
    const lastMs = resolveLastClientActivityMs(d, nowMs);
    if (lastMs === null || lastMs >= cutoffMs) {
      return { ok: false, reason: 'active_or_recent' };
    }
    if (hasExplicitHoldFlag(d)) {
      return { ok: false, reason: 'hold' };
    }
    if (isCleanupLeaseActive(d, nowMs) && d.limpieza_run_id !== runId) {
      return { ok: false, reason: 'leased' };
    }
    tx.update(docRef, {
      limpieza_en_progreso: true,
      limpieza_run_id: runId,
      limpieza_lease_expires_ms: nowMs + CLEANUP_CHAT_LEASE_TTL_MS,
    });
    return { ok: true, data: d, lastMs };
  });
}

async function renewConversationLease(
  db: Firestore,
  collection: CleanupCollectionKind,
  chatId: string,
  runId: string,
  cutoffMs: number,
  nowMs: number
): Promise<boolean> {
  const docRef = db.collection(collection).doc(chatId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) return false;
    const data = snap.data() || {};
    // Only the worker that still owns the lease may renew it.
    if (data.limpieza_en_progreso !== true || data.limpieza_run_id !== runId) return false;
    const lastMs = resolveLastClientActivityMs(data, nowMs);
    if (lastMs === null || lastMs >= cutoffMs || hasExplicitHoldFlag(data)) return false;
    tx.update(docRef, {
      limpieza_lease_expires_ms: nowMs + CLEANUP_CHAT_LEASE_TTL_MS,
    });
    return true;
  });
}

async function releaseConversationLease(
  db: Firestore,
  collection: CleanupCollectionKind,
  chatId: string,
  runId: string
): Promise<void> {
  const docRef = db.collection(collection).doc(chatId);
  await db
    .runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) return;
      const d = snap.data() || {};
      if (d.limpieza_run_id === runId) {
        tx.update(docRef, {
          limpieza_en_progreso: false,
          limpieza_run_id: '',
          limpieza_lease_expires_ms: 0,
        });
      }
    })
    .catch(() => undefined);
}

/**
 * Execute paginated (with persistent cursor), safe, race-coordinated inactive-chat cleanup.
 * Default `dryRun` is `true` so callers never accidentally wipe real conversations.
 */
export async function runInactiveChatCleanup(
  db: Firestore,
  opts: {
    dryRun?: boolean;
    nowMs?: number;
    pageSize?: number;
    maxDocsPerCollection?: number;
    usePersistentCursor?: boolean;
    resetCursors?: boolean;
    actorUid?: string;
    attachments?: CleanupAttachmentHandler;
    /** When true, reads `configuracion_alexpress/limpieza_automatica` as the single source of truth. */
    useManagedConfig?: boolean;
    /** Restrict cleanup to a subset of collections (e.g., avoid double-processing tickets_soporte). */
    includeCollections?: CleanupCollectionKind[];
    /** Explicit per-collection retention overrides in hours (takes precedence over default 7 days). */
    retentionHoursByCollection?: Partial<Record<CleanupCollectionKind, number>>;
  } = {}
): Promise<CleanupRunResult> {
  const dryRun = opts.dryRun !== false;
  const nowMs = opts.nowMs ?? Date.now();
  const currentNowMs = opts.nowMs === undefined ? () => Date.now() : () => nowMs;
  const pageSize = Math.max(1, Math.min(25, opts.pageSize ?? 20));
  const maxPerCol = Math.max(1, Math.min(100, opts.maxDocsPerCollection ?? 40));
  const usePersistentCursor = opts.usePersistentCursor ?? !dryRun;
  const runId = `cleanup_${crypto.randomBytes(6).toString('hex')}`;
  const startedAt = new Date(nowMs).toISOString();

  const result: CleanupRunResult = {
    runId,
    dryRun,
    startedAt,
    finishedAt: startedAt,
    skippedDueToLock: false,
    scannedCount: 0,
    eligibleCount: 0,
    deletedCount: 0,
    deletedMessagesCount: 0,
    cleanedAttachmentsCount: 0,
    deferredExternalAttachmentsCount: 0,
    skippedSharedAttachmentsCount: 0,
    skippedProtectedCount: 0,
    skippedRaceCount: 0,
    errorCount: 0,
    cursorsUsed: {},
    cursorsNext: {},
    candidates: [],
    errors: [],
  };

  const allTargets: Array<{
    collection: CleanupCollectionKind;
    subcollection: string;
  }> = [
    { collection: CLEANUP_COLLECTIONS.STORE_CHATS, subcollection: CLEANUP_COLLECTIONS.STORE_CHAT_MESSAGES },
    { collection: CLEANUP_COLLECTIONS.SUPPORT_CHATS, subcollection: CLEANUP_COLLECTIONS.SUPPORT_MESSAGES },
    { collection: CLEANUP_COLLECTIONS.TICKETS, subcollection: CLEANUP_COLLECTIONS.TICKET_REPLIES },
  ];

  const allowedSet = opts.includeCollections ? new Set(opts.includeCollections) : null;
  const retentionMsByCollection: Record<CleanupCollectionKind, number> = {
    mensajes_tiendas: INACTIVE_CHAT_MAX_AGE_MS,
    soporte_chats: INACTIVE_CHAT_MAX_AGE_MS,
    tickets_soporte: INACTIVE_CHAT_MAX_AGE_MS,
  };
  let targets = allTargets.filter((t) => !allowedSet || allowedSet.has(t.collection));

  if (opts.useManagedConfig) {
    const managed = await getAutoCleanupConfig(db);
    if (!managed.globalEnabled) {
      result.skippedGlobalDisabled = true;
      result.finishedAt = new Date(Date.now()).toISOString();
      return result;
    }
    const enabledMap: Record<CleanupCollectionKind, boolean> = {
      mensajes_tiendas: managed.categories.storeChats.enabled,
      soporte_chats: managed.categories.supportChats.enabled,
      tickets_soporte: managed.categories.supportTickets.enabled,
    };
    retentionMsByCollection.mensajes_tiendas = managed.categories.storeChats.retentionHours * 60 * 60 * 1000;
    retentionMsByCollection.soporte_chats = managed.categories.supportChats.retentionHours * 60 * 60 * 1000;
    retentionMsByCollection.tickets_soporte = managed.categories.supportTickets.retentionHours * 60 * 60 * 1000;
    targets = targets.filter((t) => enabledMap[t.collection]);
    if (targets.length === 0) {
      result.finishedAt = new Date(Date.now()).toISOString();
      return result;
    }
  }

  if (opts.retentionHoursByCollection) {
    for (const k of ['mensajes_tiendas', 'soporte_chats', 'tickets_soporte'] as CleanupCollectionKind[]) {
      const h = opts.retentionHoursByCollection[k];
      if (typeof h === 'number' && Number.isFinite(h) && h >= 1) {
        retentionMsByCollection[k] = Math.floor(h) * 60 * 60 * 1000;
      }
    }
  }

  if (!dryRun) {
    const locked = await acquireCleanupLock(db, runId, nowMs);
    if (!locked) {
      result.skippedDueToLock = true;
      result.finishedAt = new Date(Date.now()).toISOString();
      return result;
    }
  }

  const cursorState: CleanupCursorState =
    opts.resetCursors
      ? { cursors: {}, wrappedCount: 0 }
      : usePersistentCursor
        ? await loadCleanupCursors(db)
        : { cursors: {}, wrappedCount: 0 };

  try {
    for (const target of targets) {
      const targetMaxAgeMs = retentionMsByCollection[target.collection];
      const cutoffMs = nowMs - targetMaxAgeMs;
      const targetHours = Math.max(1, Math.round(targetMaxAgeMs / (60 * 60 * 1000)));
      const inactivityReason =
        targetMaxAgeMs === INACTIVE_CHAT_MAX_AGE_MS
          ? 'inactividad_mayor_7_dias'
          : `inactividad_mayor_${targetHours}h`;
      let processedInCol = 0;
      const startCursorId = usePersistentCursor ? (cursorState.cursors[target.collection] ?? null) : null;
      result.cursorsUsed[target.collection] = startCursorId;
      let cursorToken: QueryDocumentSnapshot | string | null = startCursorId;
      let lastScannedDocId: string | null = null;
      let reachedEnd = false;

      while (processedInCol < maxPerCol) {
        const remaining = maxPerCol - processedInCol;
        const pageLimit = Math.min(pageSize, remaining);
        let queryRef = db
          .collection(target.collection)
          .orderBy('__name__')
          .limit(pageLimit);
        if (cursorToken) {
          queryRef = queryRef.startAfter(cursorToken);
        }

        const pageSnap = await queryRef.get();
        if (pageSnap.empty) {
          reachedEnd = true;
          break;
        }

        for (const docSnap of pageSnap.docs) {
          processedInCol += 1;
          result.scannedCount += 1;
          const chatId = docSnap.id;
          lastScannedDocId = chatId;

          try {
            const data = docSnap.data() || {};
            const lastMs = resolveLastClientActivityMs(data, nowMs);
            if (lastMs === null || lastMs >= cutoffMs) {
              continue; // Still active or missing reliable timestamp — NEVER delete
            }

            const inactiveDays = Number(((nowMs - lastMs) / (24 * 60 * 60 * 1000)).toFixed(1));
            const skipReason = await isConversationProtected(db, target.collection, chatId, data);
            if (skipReason) {
              result.skippedProtectedCount += 1;
              if (result.candidates.length < 100) {
                result.candidates.push({
                  collection: target.collection,
                  chatId,
                  lastClientActivityIso: new Date(lastMs).toISOString(),
                  inactiveDays,
                  eligible: false,
                  skipReason,
                });
              }
              continue;
            }

            result.eligibleCount += 1;
            if (result.candidates.length < 100) {
              result.candidates.push({
                collection: target.collection,
                chatId,
                lastClientActivityIso: new Date(lastMs).toISOString(),
                inactiveDays,
                eligible: true,
              });
            }

            if (dryRun) continue;

            // PHASE 1: Transactional per-conversation lease (prevents concurrent message writes)
            const claim = await claimConversationForCleanup(
              db,
              target.collection,
              chatId,
              runId,
              cutoffMs,
              nowMs
            );
            if (!claim.ok) {
              if (claim.reason === 'active_or_recent' || claim.reason === 'leased') {
                result.skippedRaceCount += 1;
              } else if (claim.reason === 'hold') {
                result.skippedProtectedCount += 1;
              }
              continue;
            }

            let leaseReleasedOrDeleted = false;
            try {
              // Secondary check for external protections (held messages, appeals, refunds)
              const freshHold = await isConversationProtected(db, target.collection, chatId, claim.data);
              if (freshHold) {
                result.skippedProtectedCount += 1;
                await releaseConversationLease(db, target.collection, chatId, runId);
                leaseReleasedOrDeleted = true;
                continue;
              }

              // Delete subcollection messages in bounded pages & safely process attachments.
              // Messages with deferred_external attachments are preserved along with the parent thread
              // until the external cleanup retry queue resolves them safely.
              const deferredAttachmentUrls: string[] = [];
              let preservedMessagesCount = 0;
              let msgCursorDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
              const threadRef = db.collection(target.collection).doc(chatId);
              while (true) {
                const leaseRenewed = await renewConversationLease(
                  db, target.collection, chatId, runId, cutoffMs, currentNowMs()
                );
                if (!leaseRenewed) {
                  throw new Error('cleanup_lease_lost_before_message_scan');
                }
                let msgQuery: FirebaseFirestore.Query = threadRef
                  .collection(target.subcollection)
                  .orderBy('__name__')
                  .limit(25);
                if (msgCursorDoc) {
                  msgQuery = msgQuery.startAfter(msgCursorDoc);
                }
                const msgSnap = await msgQuery.get();
                if (msgSnap.empty) break;

                const batch = db.batch();
                let batchHasDeletes = false;
                for (const msgDoc of msgSnap.docs) {
                  const msgData = msgDoc.data() || {};
                  const urls = collectAttachmentUrlsFromMessage(msgData);
                  let messageHasDeferred = false;
                  for (const url of urls) {
                    if (opts.attachments?.deleteAttachmentUrl) {
                      const leaseBeforeAttachment = await renewConversationLease(
                        db, target.collection, chatId, runId, cutoffMs, currentNowMs()
                      );
                      if (!leaseBeforeAttachment) {
                        throw new Error('cleanup_lease_lost_before_attachment_cleanup');
                      }
                      const attRes = await opts.attachments.deleteAttachmentUrl(
                        url, target.collection, chatId
                      );
                      if (attRes === 'deleted') {
                        result.cleanedAttachmentsCount += 1;
                      } else if (attRes === 'skipped') {
                        result.skippedSharedAttachmentsCount += 1;
                      } else {
                        result.deferredExternalAttachmentsCount += 1;
                        deferredAttachmentUrls.push(url);
                        messageHasDeferred = true;
                      }
                    } else {
                      throw new Error('attachment_cleanup_handler_missing; message_preserved');
                    }
                  }
                  if (messageHasDeferred) {
                    preservedMessagesCount += 1;
                    continue;
                  }
                  const leaseBeforeBatchCommit = await renewConversationLease(
                    db, target.collection, chatId, runId, cutoffMs, currentNowMs()
                  );
                  if (!leaseBeforeBatchCommit) {
                    throw new Error('cleanup_lease_lost_before_message_delete');
                  }
                  batch.delete(msgDoc.ref);
                  batchHasDeletes = true;
                  result.deletedMessagesCount += 1;
                }
                if (batchHasDeletes) {
                  await batch.commit();
                }
                msgCursorDoc = msgSnap.docs[msgSnap.docs.length - 1];
                if (msgSnap.docs.length < 25) break;
              }

              // If any message still has a deferred external attachment, keep the parent thread intact
              // and release the lease so a later cleanup pass can finalize it once the retry queue clears.
              if (preservedMessagesCount > 0 || deferredAttachmentUrls.length > 0) {
                const tombstoneId = `${target.collection}__${chatId}`.slice(0, 128);
                await db
                  .collection(CLEANUP_COLLECTIONS.TOMBSTONES)
                  .doc(tombstoneId)
                  .set({
                    run_id: runId,
                    collection: target.collection,
                    chat_id: chatId,
                    status: 'deferred_attachments',
                    last_client_activity_iso: new Date(claim.lastMs).toISOString(),
                    inactive_days: inactiveDays,
                    reason: 'adjuntos_externos_pendientes',
                    preserved_messages: preservedMessagesCount,
                    deferred_external_attachments: deferredAttachmentUrls.length,
                    updated_at: FieldValue.serverTimestamp(),
                  });
                await releaseConversationLease(db, target.collection, chatId, runId);
                leaseReleasedOrDeleted = true;
                result.skippedProtectedCount += 1;
                continue;
              }

              // Save minimal non-content tombstone metadata
              const tombstoneId = `${target.collection}__${chatId}`.slice(0, 128);
              await db
                .collection(CLEANUP_COLLECTIONS.TOMBSTONES)
                .doc(tombstoneId)
                .set({
                  run_id: runId,
                  collection: target.collection,
                  chat_id: chatId,
                  status: 'deleted',
                  last_client_activity_iso: new Date(claim.lastMs).toISOString(),
                  inactive_days: inactiveDays,
                  reason: inactivityReason,
                  deferred_external_attachments: 0,
                  deleted_at: FieldValue.serverTimestamp(),
                });

              // PHASE 2: Final transactional delete verifying lease ownership & inactivity
              const deleted = await db.runTransaction(async (tx) => {
                const finalSnap = await tx.get(threadRef);
                if (!finalSnap.exists) return false;
                const fd = finalSnap.data() || {};
                if (
                  fd.limpieza_en_progreso !== true ||
                  fd.limpieza_run_id !== runId ||
                  !isCleanupLeaseActive(fd, currentNowMs())
                ) return false;
                const finalLastMs = resolveLastClientActivityMs(fd, currentNowMs());
                if (finalLastMs === null || finalLastMs >= cutoffMs || hasExplicitHoldFlag(fd)) {
                  tx.update(threadRef, {
                    limpieza_en_progreso: false,
                    limpieza_run_id: '',
                    limpieza_lease_expires_ms: 0,
                  });
                  return false;
                }
                tx.delete(threadRef);
                return true;
              });

              leaseReleasedOrDeleted = true;
              if (deleted) {
                result.deletedCount += 1;
              } else {
                result.skippedRaceCount += 1;
              }
            } finally {
              if (!leaseReleasedOrDeleted) {
                await releaseConversationLease(db, target.collection, chatId, runId);
              }
            }
          } catch (err) {
            result.errorCount += 1;
            result.errors.push({
              collection: target.collection,
              chatId,
              error: err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180),
            });
          }
        }

        cursorToken = pageSnap.docs[pageSnap.docs.length - 1];
        const hitEnd = pageSnap.docs.length < pageLimit;
        if (usePersistentCursor) {
          cursorState.cursors[target.collection] = hitEnd ? null : lastScannedDocId;
          if (hitEnd) cursorState.wrappedCount += 1;
          await saveCleanupCursors(db, cursorState, nowMs);
        }
        if (hitEnd) {
          reachedEnd = true;
          break;
        }
      }

      if (usePersistentCursor) {
        if (!reachedEnd && lastScannedDocId) {
          cursorState.cursors[target.collection] = lastScannedDocId;
          await saveCleanupCursors(db, cursorState, nowMs);
        }
        result.cursorsNext[target.collection] = cursorState.cursors[target.collection] ?? null;
      }
    }

    if (usePersistentCursor) {
      await saveCleanupCursors(db, cursorState, nowMs);
    }

    result.finishedAt = new Date(Date.now()).toISOString();

    await db
      .collection(CLEANUP_COLLECTIONS.RUN_LOGS)
      .doc(runId)
      .set({
        run_id: runId,
        dry_run: dryRun,
        actor_uid: opts.actorUid || 'scheduler',
        started_at: result.startedAt,
        finished_at: result.finishedAt,
        scanned_count: result.scannedCount,
        eligible_count: result.eligibleCount,
        deleted_count: result.deletedCount,
        deleted_messages_count: result.deletedMessagesCount,
        cleaned_attachments_count: result.cleanedAttachmentsCount,
        deferred_external_attachments_count: result.deferredExternalAttachmentsCount,
        skipped_shared_attachments_count: result.skippedSharedAttachmentsCount,
        skipped_protected_count: result.skippedProtectedCount,
        skipped_race_count: result.skippedRaceCount,
        error_count: result.errorCount,
        cursors_next: result.cursorsNext,
        created_at: FieldValue.serverTimestamp(),
      })
      .catch(() => undefined);

    return result;
  } finally {
    if (!dryRun) {
      await releaseCleanupLock(db, runId);
    }
  }
}

export async function getCleanupOverview(db: Firestore) {
  const [managedConfig, preview, logsSnap, lockSnap, cursorState, pendingAttSnap] = await Promise.all([
    getAutoCleanupConfig(db),
    runInactiveChatCleanup(db, {
      dryRun: true,
      usePersistentCursor: true,
      useManagedConfig: true,
      includeCollections: ['mensajes_tiendas', 'soporte_chats'],
      maxDocsPerCollection: 40,
      pageSize: 20,
    }),
    db
      .collection(CLEANUP_COLLECTIONS.RUN_LOGS)
      .orderBy('created_at', 'desc')
      .limit(20)
      .get()
      .catch(() => null),
    db
      .collection(CLEANUP_COLLECTIONS.LOCK_DOC)
      .doc(CLEANUP_COLLECTIONS.LOCK_ID)
      .get()
      .catch(() => null),
    loadCleanupCursors(db),
    db
      .collection(CLEANUP_COLLECTIONS.PENDING_ATTACHMENTS)
      .where('status', '==', 'pending')
      .limit(50)
      .get()
      .catch(() => null),
  ]);

  const lockData = lockSnap?.exists ? lockSnap.data() || {} : null;
  const nowMs = Date.now();
  const lockActive = Boolean(lockData && (toEpochMs(lockData.expires_at_ms) ?? 0) > nowMs);
  const storeRetentionHours = managedConfig.categories.storeChats.retentionHours;
  const supportRetentionHours = managedConfig.categories.supportChats.retentionHours;

  return {
    retentionDays: Number((storeRetentionHours / 24).toFixed(2)),
    retentionHoursByCollection: {
      mensajes_tiendas: storeRetentionHours,
      soporte_chats: supportRetentionHours,
      tickets_soporte: managedConfig.categories.supportTickets.retentionHours,
    },
    enabledByCollection: {
      mensajes_tiendas: managedConfig.categories.storeChats.enabled,
      soporte_chats: managedConfig.categories.supportChats.enabled,
      tickets_soporte: managedConfig.categories.supportTickets.enabled,
    },
    managedConfigEnabled: managedConfig.globalEnabled,
    schedulerEnabled:
      process.env.DISABLE_AUTO_CLEANUP_SCHEDULER !== 'true' &&
      managedConfig.globalEnabled &&
      (managedConfig.categories.storeChats.enabled || managedConfig.categories.supportChats.enabled),
    lockActive,
    cursors: cursorState.cursors,
    cursorWrappedCount: cursorState.wrappedCount,
    pendingAttachmentsCount: pendingAttSnap?.size ?? 0,
    preview,
    recentRuns: (logsSnap?.docs || []).map((d) => ({
      id: d.id,
      ...(d.data() || {}),
    })),
  };
}
