/**
 * Safe, paginated, idempotent, concurrency-locked 7-day inactive conversation cleanup service.
 *
 * Cleans ONLY inactive messaging threads and their message subcollections:
 *   - mensajes_tiendas (+ subcollection mensajes)
 *   - soporte_chats (+ subcollection mensajes)
 *   - tickets_soporte (+ subcollection respuestas) — only when closed/resolved & no legal hold
 *
 * NEVER deletes: orders (compras_generales / subpedidos_alexpress), receipts/payments,
 * delivery proofs, refunds, infractions, sanctions, appeals, or audit_logs.
 */

import crypto from 'node:crypto';
import type { Firestore, DocumentData, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';

export const INACTIVE_CHAT_DAYS = 7;
export const INACTIVE_CHAT_MAX_AGE_MS = INACTIVE_CHAT_DAYS * 24 * 60 * 60 * 1000;
export const CLEANUP_LOCK_TTL_MS = 10 * 60 * 1000;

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
  LOCK_DOC: 'sistema_mantenimiento',
  LOCK_ID: 'limpieza_chats_lock',
} as const;

export type CleanupCollectionKind = 'mensajes_tiendas' | 'soporte_chats' | 'tickets_soporte';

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
  scannedCount: number;
  eligibleCount: number;
  deletedCount: number;
  deletedMessagesCount: number;
  cleanedAttachmentsCount: number;
  deferredExternalAttachmentsCount: number;
  skippedProtectedCount: number;
  errorCount: number;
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
 */
export function resolveLastClientActivityMs(data: DocumentData): number | null {
  const clientTs = toEpochMs(data?.ultima_interaccion_cliente_at);
  if (clientTs !== null) return clientTs;
  const fallback = toEpochMs(data?.updated_at) ?? toEpochMs(data?.created_at);
  return fallback;
}

function hasExplicitHoldFlag(data: DocumentData): string | null {
  if (data?.en_investigacion === true) return 'en_investigacion';
  if (data?.legal_hold === true || data?.retencion_legal === true) return 'retencion_legal';
  if (data?.revision_administrativa === true) return 'revision_administrativa';
  if (data?.disputa_pago === true || data?.en_disputa === true) return 'disputa_pago';
  return null;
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
    // Never delete a ticket tied to an open payment dispute / refund
    const relatedOrderId = String(data?.subpedido_id || '').trim();
    if (relatedOrderId) {
      const refundSnap = await db
        .collection(CLEANUP_COLLECTIONS.REFUNDS)
        .where('subpedido_id', '==', relatedOrderId)
        .limit(1)
        .get()
        .catch(() => null);
      if (refundSnap && !refundSnap.empty) {
        const refData = refundSnap.docs[0].data() || {};
        const refStatus = String(refData.estado || '').toLowerCase();
        if (refStatus !== 'completado' && refStatus !== 'rechazado' && refStatus !== 'resuelto') {
          return 'reembolso_activo';
        }
      }
    }
  }

  if (collection === CLEANUP_COLLECTIONS.STORE_CHATS) {
    // Check held messages pending review
    const heldSnap = await db
      .collection(CLEANUP_COLLECTIONS.HELD_MESSAGES)
      .where('chat_id', '==', chatId)
      .where('estado', '==', 'pending_review')
      .limit(1)
      .get()
      .catch(() => null);
    if (heldSnap && !heldSnap.empty) {
      return 'mensaje_retenido_pendiente';
    }

    // Check open appeals referencing this chat
    const appealSnap = await db
      .collection(CLEANUP_COLLECTIONS.APPEALS)
      .where('chat_id', '==', chatId)
      .where('estado', '==', 'pending_review')
      .limit(1)
      .get()
      .catch(() => null);
    if (appealSnap && !appealSnap.empty) {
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
 * Execute paginated, safe inactive-chat cleanup.
 * Default `dryRun` is `true` so callers never accidentally wipe real conversations.
 */
export async function runInactiveChatCleanup(
  db: Firestore,
  opts: {
    dryRun?: boolean;
    nowMs?: number;
    pageSize?: number;
    maxDocsPerCollection?: number;
    actorUid?: string;
    attachments?: CleanupAttachmentHandler;
  } = {}
): Promise<CleanupRunResult> {
  const dryRun = opts.dryRun !== false;
  const nowMs = opts.nowMs ?? Date.now();
  const cutoffMs = nowMs - INACTIVE_CHAT_MAX_AGE_MS;
  const pageSize = Math.max(1, Math.min(25, opts.pageSize ?? 20));
  const maxPerCol = Math.max(1, Math.min(100, opts.maxDocsPerCollection ?? 50));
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
    skippedProtectedCount: 0,
    errorCount: 0,
    candidates: [],
    errors: [],
  };

  if (!dryRun) {
    const locked = await acquireCleanupLock(db, runId, nowMs);
    if (!locked) {
      result.skippedDueToLock = true;
      result.finishedAt = new Date(Date.now()).toISOString();
      return result;
    }
  }

  const targets: Array<{
    collection: CleanupCollectionKind;
    subcollection: string;
  }> = [
    { collection: CLEANUP_COLLECTIONS.STORE_CHATS, subcollection: CLEANUP_COLLECTIONS.STORE_CHAT_MESSAGES },
    { collection: CLEANUP_COLLECTIONS.SUPPORT_CHATS, subcollection: CLEANUP_COLLECTIONS.SUPPORT_MESSAGES },
    { collection: CLEANUP_COLLECTIONS.TICKETS, subcollection: CLEANUP_COLLECTIONS.TICKET_REPLIES },
  ];

  try {
    for (const target of targets) {
      let processedInCol = 0;
      let cursor: QueryDocumentSnapshot | null = null;

      while (processedInCol < maxPerCol) {
        const remaining = maxPerCol - processedInCol;
        let queryRef = db
          .collection(target.collection)
          .orderBy('__name__')
          .limit(Math.min(pageSize, remaining));
        if (cursor) {
          queryRef = queryRef.startAfter(cursor);
        }

        const pageSnap = await queryRef.get();
        if (pageSnap.empty) break;

        for (const docSnap of pageSnap.docs) {
          processedInCol += 1;
          result.scannedCount += 1;
          const chatId = docSnap.id;

          try {
            const data = docSnap.data() || {};
            const lastMs = resolveLastClientActivityMs(data);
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

            // RE-VERIFY right before deletion to prevent racing with a new client message
            const freshSnap = await db.collection(target.collection).doc(chatId).get();
            if (!freshSnap.exists) continue; // Idempotent: already deleted by another worker
            const freshData = freshSnap.data() || {};
            const freshLastMs = resolveLastClientActivityMs(freshData);
            if (freshLastMs === null || freshLastMs >= cutoffMs) {
              result.skippedProtectedCount += 1;
              continue;
            }
            const freshHold = await isConversationProtected(db, target.collection, chatId, freshData);
            if (freshHold) {
              result.skippedProtectedCount += 1;
              continue;
            }

            // Delete subcollection messages in bounded pages & collect/clean attachments
            const deferredAttachmentUrls: string[] = [];
            while (true) {
              const msgSnap = await freshSnap.ref
                .collection(target.subcollection)
                .limit(25)
                .get();
              if (msgSnap.empty) break;

              const batch = db.batch();
              for (const msgDoc of msgSnap.docs) {
                const msgData = msgDoc.data() || {};
                const urls = collectAttachmentUrlsFromMessage(msgData);
                for (const url of urls) {
                  if (opts.attachments?.deleteAttachmentUrl) {
                    const attRes = await opts.attachments
                      .deleteAttachmentUrl(url, target.collection, chatId)
                      .catch(() => 'deferred_external' as const);
                    if (attRes === 'deleted') {
                      result.cleanedAttachmentsCount += 1;
                    } else if (attRes === 'deferred_external') {
                      result.deferredExternalAttachmentsCount += 1;
                      deferredAttachmentUrls.push(url);
                    }
                  } else {
                    result.deferredExternalAttachmentsCount += 1;
                    deferredAttachmentUrls.push(url);
                  }
                }
                batch.delete(msgDoc.ref);
                result.deletedMessagesCount += 1;
              }
              await batch.commit();
            }

            // Save minimal non-content tombstone metadata BEFORE deleting thread
            const tombstoneId = `${target.collection}__${chatId}`.slice(0, 128);
            await db
              .collection(CLEANUP_COLLECTIONS.TOMBSTONES)
              .doc(tombstoneId)
              .set({
                run_id: runId,
                collection: target.collection,
                chat_id: chatId,
                last_client_activity_iso: new Date(freshLastMs).toISOString(),
                inactive_days: inactiveDays,
                reason: 'inactividad_mayor_7_dias',
                deferred_external_attachments: deferredAttachmentUrls.length,
                deleted_at: FieldValue.serverTimestamp(),
              });

            await freshSnap.ref.delete();
            result.deletedCount += 1;
          } catch (err) {
            result.errorCount += 1;
            result.errors.push({
              collection: target.collection,
              chatId,
              error: err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180),
            });
          }
        }

        cursor = pageSnap.docs[pageSnap.docs.length - 1];
        if (pageSnap.docs.length < pageSize) break;
      }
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
        skipped_protected_count: result.skippedProtectedCount,
        error_count: result.errorCount,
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
  const [preview, logsSnap, lockSnap] = await Promise.all([
    runInactiveChatCleanup(db, { dryRun: true, maxDocsPerCollection: 40, pageSize: 20 }),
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
  ]);

  const lockData = lockSnap?.exists ? lockSnap.data() || {} : null;
  const nowMs = Date.now();
  const lockActive = Boolean(lockData && (toEpochMs(lockData.expires_at_ms) ?? 0) > nowMs);

  return {
    retentionDays: INACTIVE_CHAT_DAYS,
    schedulerEnabled: process.env.ENABLE_CHAT_CLEANUP_SCHEDULER === 'true',
    lockActive,
    preview,
    recentRuns: (logsSnap?.docs || []).map((d) => ({
      id: d.id,
      ...(d.data() || {}),
    })),
  };
}
