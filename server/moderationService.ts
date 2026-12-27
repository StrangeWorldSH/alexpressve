import crypto from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  ModerationCoordinator,
  type ChatContextTurn,
  type ModerationOutcome,
  type ProductModerationInput,
} from './moderationEngine.ts';
import type { AuthedRequest } from './securityRoutes.ts';
import { isDefaultSuperAdminEmail, resolveAdminDirectoryAuthorization } from './firebaseAdmin.ts';
import { ADAPTIVE_ENGINE_VERSION, type AdaptiveKnowledgeManager } from './adaptiveKnowledge.ts';
import { getCleanupOverview, isCleanupLeaseActive, runInactiveChatCleanup } from './chatCleanupService.ts';
import {
  adminHandlePendingAttachment,
  createSafeAttachmentCleanupHandler,
  listPendingAttachmentRecords,
  retryPendingAttachmentCleanups,
} from './cleanupAttachments.ts';

export const CHAT_INFRACTION_SANCTION_THRESHOLD = 5;
export const MESSAGING_SANCTION_DURATION_DAYS = 30;
export const MESSAGING_SANCTION_DURATION_MS = MESSAGING_SANCTION_DURATION_DAYS * 24 * 60 * 60 * 1000;

export const MODERATION_COLLECTIONS = {
  STORE_CHATS: 'mensajes_tiendas',
  STORE_CHAT_MESSAGES: 'mensajes',
  HELD_MESSAGES: 'mensajes_retenidos',
  CHAT_INFRACTIONS: 'infracciones_chat',
  CHAT_INFRACTION_COUNTERS: 'infracciones_chat_contadores',
  MESSAGING_SANCTIONS: 'sanciones_mensajeria',
  CHAT_IDEMPOTENCY: 'idempotencias_chat',
  APPEALS: 'apelaciones_moderacion',
  PRODUCTS: 'productos_alexpress',
  BUYERS: 'compradores_alexpress',
  MERCHANTS: 'comercios_alexpress',
  PUBLIC_STORES: 'tiendas_publicas',
  NOTIFICATIONS: 'notificaciones_alexpress',
  AUDIT_LOGS: 'audit_logs',
} as const;

interface HttpStatusError extends Error {
  status: number;
}

function httpError(message: string, status = 400): HttpStatusError {
  const err = new Error(message) as HttpStatusError;
  err.status = status;
  return err;
}

export function parseStoreChatId(chatId: string): { buyerUid: string; merchantUid: string } | null {
  const clean = String(chatId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,256}$/.test(clean)) return null;
  const parts = clean.split('__');
  if (parts.length !== 2) return null;
  const [buyerUid, merchantUid] = parts;
  if (!/^[a-zA-Z0-9_-]{2,128}$/.test(buyerUid) || !/^[a-zA-Z0-9_-]{2,128}$/.test(merchantUid)) {
    return null;
  }
  if (buyerUid === merchantUid) return null;
  return { buyerUid, merchantUid };
}

export function computeChatIdempotencyDocId(
  chatId: string,
  senderUid: string,
  idempotencyKey: string
): string {
  return crypto
    .createHash('sha256')
    .update(`${chatId}::${senderUid}::${idempotencyKey}`)
    .digest('hex')
    .slice(0, 48);
}

export function normalizeChatIdempotencyKey(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (clean.length >= 8 && clean.length <= 128 && /^[a-zA-Z0-9._:-]+$/.test(clean)) {
    return clean;
  }
  return '';
}

function writeModAudit(
  tx: Transaction,
  db: Firestore,
  entry: {
    actorUid: string;
    actorName: string;
    actorRole: 'comprador' | 'vendedor' | 'admin' | 'super_admin' | 'sistema';
    action: string;
    targetType: string;
    targetId: string;
    details: string;
  }
): void {
  const ref = db.collection(MODERATION_COLLECTIONS.AUDIT_LOGS).doc();
  tx.set(ref, {
    actor_uid: String(entry.actorUid || 'system').slice(0, 128),
    actor_name: String(entry.actorName || 'Sistema').slice(0, 120),
    actor_role: entry.actorRole,
    action: String(entry.action).slice(0, 80),
    target_type: String(entry.targetType).slice(0, 60),
    target_id: String(entry.targetId).slice(0, 160),
    details: String(entry.details).slice(0, 500),
    created_at: FieldValue.serverTimestamp(),
  });
}

function writeChatNotification(
  tx: Transaction,
  db: Firestore,
  entry: {
    targetUid: string;
    targetRole: 'comprador' | 'vendedor' | 'admin';
    evento: string;
    titulo: string;
    mensaje: string;
    linkModule?: string;
    referenceId?: string;
  }
): void {
  const ref = db.collection(MODERATION_COLLECTIONS.NOTIFICATIONS).doc();
  tx.set(ref, {
    target_uid: entry.targetUid,
    target_rol: entry.targetRole,
    evento: entry.evento.slice(0, 60),
    titulo: entry.titulo.slice(0, 140),
    mensaje: entry.mensaje.slice(0, 600),
    leida: false,
    ...(entry.linkModule ? { link_modulo: entry.linkModule } : {}),
    ...(entry.referenceId ? { referencia_id: entry.referenceId } : {}),
    created_at: FieldValue.serverTimestamp(),
  });
}

export interface SendModeratedChatParams {
  chatId: string;
  callerUid: string;
  callerRole?: 'comprador' | 'vendedor';
  callerName?: string;
  storeSlug?: string;
  storeName?: string;
  storeLogoUrl?: string;
  buyerName?: string;
  text: string;
  idempotencyKey: string;
  nowMs?: number;
}

export interface SendModeratedChatResult {
  ok: boolean;
  replayed?: boolean;
  chatId: string;
  status: 'approved' | 'rejected' | 'pending_review' | 'sanctioned';
  messageId?: string;
  heldMessageId?: string;
  infractionId?: string;
  infractionRecorded: boolean;
  infractionCount: number;
  infractionThreshold: number;
  sanctionApplied: boolean;
  sanctionActive: boolean;
  sanctionUntil?: string | null;
  provider?: string;
  fallbackUsed?: boolean;
  reason: string;
}

function isSanctionCurrentlyActive(
  sanctionData: Record<string, unknown> | undefined,
  nowMs: number
): { active: boolean; untilIso: string | null; reason: string } {
  if (!sanctionData) return { active: false, untilIso: null, reason: '' };
  if (sanctionData.activa !== true) return { active: false, untilIso: null, reason: '' };
  const endMs = Number(sanctionData.fecha_fin_ms || 0);
  if (Number.isFinite(endMs) && endMs > nowMs) {
    return {
      active: true,
      untilIso:
        typeof sanctionData.fecha_fin === 'string' && sanctionData.fecha_fin
          ? sanctionData.fecha_fin
          : new Date(endMs).toISOString(),
      reason: String(sanctionData.motivo || 'Restricción temporal de mensajería por infracciones reiteradas.'),
    };
  }
  return { active: false, untilIso: null, reason: '' };
}

function toIsoSafe(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return '';
    }
  }
  if (val instanceof Date) return val.toISOString();
  return '';
}

function counterDocId(chatId: string, userUid: string): string {
  return crypto
    .createHash('sha256')
    .update(`cnt::${chatId}::${userUid}`)
    .digest('hex')
    .slice(0, 40);
}

/**
 * Core atomic chat send pipeline with idempotency, sanction check,
 * hierarchical moderation (Gemini -> local -> pending_review), per-(user, chat)
 * infraction counting, and automatic 30-day messaging sanction at 5 infractions.
 */
export async function executeSendModeratedChatMessage(
  db: Firestore,
  coordinator: ModerationCoordinator,
  params: SendModeratedChatParams
): Promise<SendModeratedChatResult> {
  const nowMs = params.nowMs ?? Date.now();
  const parsedId = parseStoreChatId(params.chatId);
  if (!parsedId) {
    throw httpError('Identificador de conversación inválido.', 400);
  }
  const { buyerUid, merchantUid } = parsedId;

  // Strictly enforce caller participation (never trust client-supplied role/uid)
  let derivedRole: 'comprador' | 'vendedor';
  if (params.callerUid === buyerUid) {
    derivedRole = 'comprador';
  } else if (params.callerUid === merchantUid) {
    derivedRole = 'vendedor';
  } else {
    throw httpError('No eres participante de esta conversación.', 403);
  }

  const cleanText = String(params.text || '').trim();
  if (cleanText.length < 1 || cleanText.length > 1500) {
    throw httpError('El mensaje debe tener entre 1 y 1500 caracteres.', 400);
  }

  const idemKey = normalizeChatIdempotencyKey(params.idempotencyKey);
  if (!idemKey) {
    throw httpError('Se requiere una clave de idempotencia válida (mínimo 8 caracteres).', 400);
  }

  const idemId = computeChatIdempotencyDocId(params.chatId, params.callerUid, idemKey);
  const idemRef = db.collection(MODERATION_COLLECTIONS.CHAT_IDEMPOTENCY).doc(idemId);
  const sanctionRef = db.collection(MODERATION_COLLECTIONS.MESSAGING_SANCTIONS).doc(params.callerUid);
  const chatRef = db.collection(MODERATION_COLLECTIONS.STORE_CHATS).doc(params.chatId);
  const cntId = counterDocId(params.chatId, params.callerUid);
  const cntRef = db.collection(MODERATION_COLLECTIONS.CHAT_INFRACTION_COUNTERS).doc(cntId);

  // Fast pre-flight check (idempotency + sanction + context) before invoking Gemini
  const [idemSnapPre, sanctionSnapPre, chatSnapPre, cntSnapPre] = await Promise.all([
    idemRef.get(),
    sanctionRef.get(),
    chatRef.get(),
    cntRef.get(),
  ]);

  if (idemSnapPre.exists) {
    const saved = idemSnapPre.data()?.result as SendModeratedChatResult | undefined;
    if (saved) {
      return { ...saved, replayed: true };
    }
  }

  const preSanction = isSanctionCurrentlyActive(sanctionSnapPre.data() as Record<string, unknown> | undefined, nowMs);
  if (preSanction.active) {
    const currentCount = Math.max(0, Math.floor(Number(cntSnapPre.data()?.total_confirmadas || 0)));
    return {
      ok: false,
      chatId: params.chatId,
      status: 'sanctioned',
      infractionRecorded: false,
      infractionCount: currentCount,
      infractionThreshold: CHAT_INFRACTION_SANCTION_THRESHOLD,
      sanctionApplied: false,
      sanctionActive: true,
      sanctionUntil: preSanction.untilIso,
      reason: `Tu mensajería está restringida temporalmente hasta ${preSanction.untilIso?.slice(0, 10) || 'nuevo aviso'} por infracciones reiteradas. Tu cuenta, compras y ventas siguen activas.`,
    };
  }

  if (!chatSnapPre.exists && derivedRole !== 'comprador') {
    throw httpError('Solo el comprador puede iniciar una conversación nueva con la tienda.', 400);
  }

  // Gather minimal sanitized conversation history (no PII)
  const recentHistory: ChatContextTurn[] = [];
  if (chatSnapPre.exists) {
    try {
      const msgCol = chatRef.collection(MODERATION_COLLECTIONS.STORE_CHAT_MESSAGES);
      const histSnap = await msgCol.orderBy('created_at', 'desc').limit(6).get();
      const ordered = [...histSnap.docs].reverse();
      for (const doc of ordered) {
        const md = doc.data() || {};
        if (typeof md.texto === 'string' && md.texto.trim()) {
          recentHistory.push({
            role: md.remitente_rol === 'vendedor' ? 'vendedor' : 'comprador',
            text: md.texto.slice(0, 300),
          });
        }
      }
    } catch {
      // Non-fatal if history index is unavailable in test stub
    }
  }

  // Run hierarchical moderation OUTSIDE Firestore transaction (Gemini -> local -> pending_review)
  const outcome: ModerationOutcome = await coordinator.moderateChatMessage({
    text: cleanText,
    senderRole: derivedRole,
    recentHistory,
  });

  // Resolve participant profile info safely on server
  const [buyerSnap, merchantSnap] = await Promise.all([
    db.collection(MODERATION_COLLECTIONS.BUYERS).doc(buyerUid).get(),
    db.collection(MODERATION_COLLECTIONS.MERCHANTS).doc(merchantUid).get(),
  ]);

  const buyerData = buyerSnap.exists ? (buyerSnap.data() || {}) : {};
  const merchantData = merchantSnap.exists ? (merchantSnap.data() || {}) : {};
  const existingChat = chatSnapPre.exists ? (chatSnapPre.data() || {}) : {};

  if (!chatSnapPre.exists) {
    if (buyerData.cuenta_suspendida === true) {
      throw httpError('Tu cuenta de comprador está suspendida y no puede iniciar chats.', 403);
    }
    if (merchantData.cuenta_suspendida === true) {
      throw httpError('Esta tienda no se encuentra disponible para recibir mensajes.', 403);
    }
  }

  const safeBuyerName = String(
    buyerData.nombre_completo || existingChat.comprador_nombre || params.buyerName || 'Cliente'
  ).trim().slice(0, 120) || 'Cliente';
  const safeStoreName = String(
    merchantData.nombre_tienda || existingChat.nombre_tienda || params.storeName || 'Tienda'
  ).trim().slice(0, 120) || 'Tienda';
  const safeStoreSlug = String(
    merchantData.slug || existingChat.slug_tienda || params.storeSlug || ''
  ).trim().toLowerCase().slice(0, 80);
  const safeStoreLogo = String(
    merchantData.foto_perfil || existingChat.logo_tienda || params.storeLogoUrl || ''
  ).trim().slice(0, 500000);
  const safeSenderName = derivedRole === 'comprador' ? safeBuyerName : safeStoreName;
  const previewText = cleanText.slice(0, 400);

  if (!chatSnapPre.exists && (!safeStoreSlug || safeStoreSlug.length < 3)) {
    throw httpError('No se pudo identificar la tienda destinataria.', 400);
  }

  // Atomic Firestore transaction (ALL READS FIRST, THEN WRITES)
  return db.runTransaction(async (tx) => {
    const [idemSnap, sanctionSnap, chatSnap, cntSnap] = await Promise.all([
      tx.get(idemRef),
      tx.get(sanctionRef),
      tx.get(chatRef),
      tx.get(cntRef),
    ]);

    // Idempotency guard inside transaction (prevents double-count on concurrent retries)
    if (idemSnap.exists) {
      const saved = idemSnap.data()?.result as SendModeratedChatResult | undefined;
      if (saved) {
        return { ...saved, replayed: true };
      }
    }

    // Guard against racing with an active inactive-chat cleanup lease
    if (chatSnap.exists && isCleanupLeaseActive(chatSnap.data() as Record<string, unknown>, nowMs)) {
      throw httpError(
        'Esta conversación se está archivando temporalmente. Intenta enviar tu mensaje nuevamente en unos segundos.',
        409
      );
    }

    const txSanction = isSanctionCurrentlyActive(
      sanctionSnap.data() as Record<string, unknown> | undefined,
      nowMs
    );
    const prevInfractions = Math.max(0, Math.floor(Number(cntSnap.data()?.total_confirmadas || 0)));

    if (txSanction.active) {
      const res: SendModeratedChatResult = {
        ok: false,
        chatId: params.chatId,
        status: 'sanctioned',
        infractionRecorded: false,
        infractionCount: prevInfractions,
        infractionThreshold: CHAT_INFRACTION_SANCTION_THRESHOLD,
        sanctionApplied: false,
        sanctionActive: true,
        sanctionUntil: txSanction.untilIso,
        reason: `Tu mensajería está restringida temporalmente hasta ${txSanction.untilIso?.slice(0, 10) || 'nuevo aviso'} por infracciones reiteradas. Tu cuenta, compras y ventas siguen activas.`,
      };
      tx.set(idemRef, {
        chat_id: params.chatId,
        usuario_uid: params.callerUid,
        result: res,
        created_at: FieldValue.serverTimestamp(),
      });
      return res;
    }

    // CASE A: APPROVED -> Publish message & update chat thread atomically
    if (outcome.decision === 'approved') {
      const msgRef = chatRef.collection(MODERATION_COLLECTIONS.STORE_CHAT_MESSAGES).doc();
      if (!chatSnap.exists) {
        if (derivedRole !== 'comprador') {
          throw httpError('Solo el comprador puede iniciar una conversación nueva.', 400);
        }
        tx.set(chatRef, {
          chat_id: params.chatId,
          comprador_uid: buyerUid,
          comprador_nombre: safeBuyerName,
          vendedor_uid: merchantUid,
          slug_tienda: safeStoreSlug,
          nombre_tienda: safeStoreName,
          ...(safeStoreLogo ? { logo_tienda: safeStoreLogo } : {}),
          ultimo_mensaje: previewText,
          ultimo_remitente_uid: params.callerUid,
          ultimo_remitente_rol: 'comprador',
          no_leidos_comercio: 1,
          no_leidos_comprador: 0,
          ultima_interaccion_cliente_at: FieldValue.serverTimestamp(),
          created_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        });
      } else {
        const cur = chatSnap.data() || {};
        const prevMerchantUnread = Math.max(0, Math.floor(Number(cur.no_leidos_comercio || 0)));
        const prevBuyerUnread = Math.max(0, Math.floor(Number(cur.no_leidos_comprador || 0)));
        tx.update(chatRef, {
          comprador_nombre: safeBuyerName,
          nombre_tienda: safeStoreName,
          ...(safeStoreLogo ? { logo_tienda: safeStoreLogo } : {}),
          ultimo_mensaje: previewText,
          ultimo_remitente_uid: params.callerUid,
          ultimo_remitente_rol: derivedRole,
          no_leidos_comercio:
            derivedRole === 'comprador' ? Math.min(10000, prevMerchantUnread + 1) : 0,
          no_leidos_comprador:
            derivedRole === 'vendedor' ? Math.min(10000, prevBuyerUnread + 1) : 0,
          ...(derivedRole === 'comprador'
            ? { ultima_interaccion_cliente_at: FieldValue.serverTimestamp() }
            : {}),
          updated_at: FieldValue.serverTimestamp(),
        });
      }

      tx.set(msgRef, {
        chat_id: params.chatId,
        comprador_uid: buyerUid,
        vendedor_uid: merchantUid,
        remitente_uid: params.callerUid,
        remitente_rol: derivedRole,
        remitente_nombre: safeSenderName,
        texto: cleanText,
        moderacion_estado: 'approved',
        moderado_por: outcome.provider,
        moderacion_fallback: outcome.fallbackUsed,
        created_at: FieldValue.serverTimestamp(),
      });

      const targetUid = derivedRole === 'comprador' ? merchantUid : buyerUid;
      const targetRole = derivedRole === 'comprador' ? 'vendedor' : 'comprador';
      writeChatNotification(tx, db, {
        targetUid,
        targetRole,
        evento: 'soporte_tickets',
        titulo:
          derivedRole === 'comprador'
            ? `Nuevo mensaje de ${safeBuyerName}`
            : `Respuesta de ${safeStoreName}`,
        mensaje: previewText,
        linkModule: derivedRole === 'comprador' ? 'comercios' : 'compradores',
        referenceId: params.chatId,
      });

      writeModAudit(tx, db, {
        actorUid: params.callerUid,
        actorName: safeSenderName,
        actorRole: derivedRole,
        action: 'CHAT_MESSAGE_APPROVED',
        targetType: 'mensaje_chat',
        targetId: `${params.chatId}/${msgRef.id}`,
        details: `provider=${outcome.provider} fallback=${outcome.fallbackUsed} conf=${outcome.confidence.toFixed(2)}`,
      });

      const result: SendModeratedChatResult = {
        ok: true,
        chatId: params.chatId,
        status: 'approved',
        messageId: msgRef.id,
        infractionRecorded: false,
        infractionCount: prevInfractions,
        infractionThreshold: CHAT_INFRACTION_SANCTION_THRESHOLD,
        sanctionApplied: false,
        sanctionActive: false,
        sanctionUntil: null,
        provider: outcome.provider,
        fallbackUsed: outcome.fallbackUsed,
        reason: outcome.reason,
      };
      tx.set(idemRef, {
        chat_id: params.chatId,
        usuario_uid: params.callerUid,
        result,
        created_at: FieldValue.serverTimestamp(),
      });
      return result;
    }

    // CASE B: PENDING REVIEW -> Hold message for admin review (NOT published!)
    if (outcome.decision === 'pending_review') {
      const heldRef = db.collection(MODERATION_COLLECTIONS.HELD_MESSAGES).doc();
      tx.set(heldRef, {
        chat_id: params.chatId,
        comprador_uid: buyerUid,
        comprador_nombre: safeBuyerName,
        vendedor_uid: merchantUid,
        slug_tienda: safeStoreSlug,
        nombre_tienda: safeStoreName,
        remitente_uid: params.callerUid,
        remitente_rol: derivedRole,
        remitente_nombre: safeSenderName,
        texto: cleanText,
        estado: 'pending_review',
        moderado_por: outcome.provider,
        moderacion_modelo: outcome.model || '',
        moderacion_fallback: outcome.fallbackUsed,
        moderacion_confianza: outcome.confidence,
        moderacion_motivo: outcome.reason.slice(0, 350),
        moderacion_flags: outcome.flags.slice(0, 8),
        gemini_error: outcome.geminiFailureReason || '',
        revisado_por_uid: '',
        revisado_por_nombre: '',
        motivo_revision: '',
        created_at: FieldValue.serverTimestamp(),
        updated_at: FieldValue.serverTimestamp(),
      });

      writeModAudit(tx, db, {
        actorUid: params.callerUid,
        actorName: safeSenderName,
        actorRole: derivedRole,
        action: 'CHAT_MESSAGE_HELD_REVIEW',
        targetType: 'mensaje_retenido',
        targetId: heldRef.id,
        details: `chat=${params.chatId} provider=${outcome.provider} fallback=${outcome.fallbackUsed} reason=${outcome.reason.slice(0, 120)}`,
      });

      const result: SendModeratedChatResult = {
        ok: true,
        chatId: params.chatId,
        status: 'pending_review',
        heldMessageId: heldRef.id,
        infractionRecorded: false,
        infractionCount: prevInfractions,
        infractionThreshold: CHAT_INFRACTION_SANCTION_THRESHOLD,
        sanctionApplied: false,
        sanctionActive: false,
        sanctionUntil: null,
        provider: outcome.provider,
        fallbackUsed: outcome.fallbackUsed,
        reason: outcome.reason,
      };
      tx.set(idemRef, {
        chat_id: params.chatId,
        usuario_uid: params.callerUid,
        result,
        created_at: FieldValue.serverTimestamp(),
      });
      return result;
    }

    // CASE C: REJECTED -> Do NOT publish; record infraction if confirmed & check 5-strike 30-day sanction
    let infractionId: string | undefined;
    let nextCount = prevInfractions;
    let sanctionApplied = false;
    let sanctionUntil: string | null = null;

    if (outcome.infractionConfirmed) {
      nextCount = prevInfractions + 1;
      // Deterministic idempotent doc id prevents duplicate infractions on retry
      const infRef = db.collection(MODERATION_COLLECTIONS.CHAT_INFRACTIONS).doc(`inf_${idemId}`);
      infractionId = infRef.id;

      tx.set(infRef, {
        chat_id: params.chatId,
        usuario_uid: params.callerUid,
        usuario_rol: derivedRole,
        usuario_nombre: safeSenderName,
        otro_participante_uid: derivedRole === 'comprador' ? merchantUid : buyerUid,
        nombre_tienda: safeStoreName,
        extracto_redactado: cleanText.slice(0, 260),
        motivo: outcome.reason.slice(0, 350),
        moderado_por: outcome.provider,
        moderacion_modelo: outcome.model || '',
        moderacion_fallback: outcome.fallbackUsed,
        moderacion_confianza: outcome.confidence,
        flags: outcome.flags.slice(0, 8),
        numero_infraccion_chat: nextCount,
        idempotency_hash: idemId,
        created_at: FieldValue.serverTimestamp(),
      });

      tx.set(
        cntRef,
        {
          chat_id: params.chatId,
          usuario_uid: params.callerUid,
          usuario_rol: derivedRole,
          usuario_nombre: safeSenderName,
          total_confirmadas: nextCount,
          ultima_infraccion_id: infRef.id,
          updated_at: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      if (nextCount >= CHAT_INFRACTION_SANCTION_THRESHOLD) {
        sanctionApplied = true;
        const startIso = new Date(nowMs).toISOString();
        const endMs = nowMs + MESSAGING_SANCTION_DURATION_MS;
        sanctionUntil = new Date(endMs).toISOString();

        // Sanction applies EXCLUSIVELY to the offending user's messaging capability —
        // NOT to the other participant and NOT to the user's overall account/orders.
        tx.set(sanctionRef, {
          usuario_uid: params.callerUid,
          usuario_rol: derivedRole,
          usuario_nombre: safeSenderName,
          activa: true,
          chat_id_origen: params.chatId,
          total_infracciones_chat: nextCount,
          motivo: `Restricción automática de ${MESSAGING_SANCTION_DURATION_DAYS} días por acumular ${nextCount} infracciones confirmadas en una conversación.`,
          fecha_inicio: startIso,
          fecha_inicio_ms: nowMs,
          fecha_fin: sanctionUntil,
          fecha_fin_ms: endMs,
          levantada_por_uid: '',
          levantada_por_nombre: '',
          motivo_levantamiento: '',
          updated_at: FieldValue.serverTimestamp(),
          created_at: sanctionSnap.exists ? sanctionSnap.data()?.created_at || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
        });

        writeChatNotification(tx, db, {
          targetUid: params.callerUid,
          targetRole: derivedRole,
          evento: 'sancion_mensajeria',
          titulo: `Mensajería restringida por ${MESSAGING_SANCTION_DURATION_DAYS} días`,
          mensaje: `Alcanzaste ${nextCount} infracciones confirmadas en un chat. No podrás enviar mensajes hasta ${sanctionUntil.slice(0, 10)}. Tu cuenta, compras y ventas siguen funcionando con normalidad.`,
          linkModule: derivedRole === 'comprador' ? 'compradores' : 'comercios',
          referenceId: params.chatId,
        });

        writeModAudit(tx, db, {
          actorUid: 'system',
          actorName: 'Sistema de Moderación',
          actorRole: 'sistema',
          action: 'MESSAGING_SANCTION_30D_APPLIED',
          targetType: 'sancion_mensajeria',
          targetId: params.callerUid,
          details: `chat=${params.chatId} rol=${derivedRole} infracciones=${nextCount} hasta=${sanctionUntil}`,
        });
      } else {
        writeModAudit(tx, db, {
          actorUid: params.callerUid,
          actorName: safeSenderName,
          actorRole: derivedRole,
          action: 'CHAT_INFRACTION_RECORDED',
          targetType: 'infraccion_chat',
          targetId: infRef.id,
          details: `chat=${params.chatId} count=${nextCount}/${CHAT_INFRACTION_SANCTION_THRESHOLD} provider=${outcome.provider}`,
        });
      }
    }

    const result: SendModeratedChatResult = {
      ok: false,
      chatId: params.chatId,
      status: 'rejected',
      ...(infractionId ? { infractionId } : {}),
      infractionRecorded: outcome.infractionConfirmed,
      infractionCount: nextCount,
      infractionThreshold: CHAT_INFRACTION_SANCTION_THRESHOLD,
      sanctionApplied,
      sanctionActive: sanctionApplied,
      sanctionUntil,
      provider: outcome.provider,
      fallbackUsed: outcome.fallbackUsed,
      reason: sanctionApplied
        ? `${outcome.reason} Al alcanzar ${CHAT_INFRACTION_SANCTION_THRESHOLD} infracciones confirmadas en este chat, tu mensajería quedó restringida por ${MESSAGING_SANCTION_DURATION_DAYS} días (hasta ${sanctionUntil?.slice(0, 10)}).`
        : outcome.infractionConfirmed
          ? `${outcome.reason} (Infracción ${nextCount} de ${CHAT_INFRACTION_SANCTION_THRESHOLD} en esta conversación).`
          : outcome.reason,
    };

    tx.set(idemRef, {
      chat_id: params.chatId,
      usuario_uid: params.callerUid,
      result,
      created_at: FieldValue.serverTimestamp(),
    });
    return result;
  });
}

/**
 * Authoritatively moderates a product stored in Firestore using Gemini -> local -> pending_review.
 * Prevents browser-supplied decisions or providers from ever approving a product.
 */
export async function executeApplyProductModerationTransaction(
  db: Firestore,
  coordinator: ModerationCoordinator,
  params: {
    productId: string;
    actorUid: string;
    isAdmin: boolean;
    loadImageNote?: (imageUrl: string) => Promise<string>;
  }
) {
  const cleanId = String(params.productId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    throw httpError('Identificador de producto inválido.', 400);
  }

  const ref = db.collection(MODERATION_COLLECTIONS.PRODUCTS).doc(cleanId);
  const preSnap = await ref.get();
  if (!preSnap.exists) throw httpError('Producto no encontrado.', 404);
  const pd = preSnap.data() || {};

  if (!params.isAdmin && pd.vendedor_uid !== params.actorUid) {
    throw httpError('No tienes permiso para moderar este producto.', 403);
  }
  if (!params.isAdmin && pd.bloqueado_admin === true) {
    throw httpError('Este producto fue bloqueado por Administración y no puede re-evaluarse automáticamente.', 409);
  }

  const imageUrl = String(pd.foto_url || pd.imagen_url || '');
  const imageNote = params.loadImageNote && imageUrl
    ? await params.loadImageNote(imageUrl).catch(() => 'No se pudo inspeccionar la imagen.')
    : imageUrl
      ? 'Imagen adjunta.'
      : 'Sin imagen adjunta.';

  const input: ProductModerationInput = {
    title: String(pd.nombre || '').slice(0, 120),
    description: String(pd.descripcion || '').slice(0, 500),
    category: String(pd.categoria || '').slice(0, 60),
    subcategory: String(pd.subcategoria || '').slice(0, 80),
    tags: Array.isArray(pd.etiquetas) ? pd.etiquetas.map((t) => String(t)).slice(0, 10) : [],
    brand: typeof pd.marca === 'string' ? pd.marca.slice(0, 60) : '',
    variants: Array.isArray(pd.variantes) ? pd.variantes.map((v) => String(v)).slice(0, 12) : [],
    additionalInfo: typeof pd.info_adicional === 'string' ? pd.info_adicional.slice(0, 240) : '',
    barcode: String(pd.codigo_barras || '').slice(0, 64),
    hasImage: Boolean(imageUrl),
    imageNote,
    internalRefId: cleanId,
  };

  const outcome = await coordinator.moderateProduct(input);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('Producto no encontrado.', 404);
    const cur = snap.data() || {};
    if (!params.isAdmin && cur.vendedor_uid !== params.actorUid) {
      throw httpError('No tienes permiso para modificar este producto.', 403);
    }
    if (!params.isAdmin && cur.bloqueado_admin === true) {
      throw httpError('Este producto está bloqueado por Administración.', 409);
    }

    const stock = Math.max(0, Math.floor(Number(cur.stock || 0)));
    const nextApproval = outcome.decision;
    const isApproved = nextApproval === 'approved';
    const isRejected = nextApproval === 'rejected';
    const nextDisponible = isApproved && stock > 0;

    tx.update(ref, {
      estado_aprobacion: nextApproval,
      aprobado_admin: isApproved,
      bloqueado_admin: isRejected,
      disponible: nextDisponible,
      moderado_por_ia: outcome.provider,
      moderacion_modelo: outcome.model || '',
      moderacion_fallback_usado: outcome.fallbackUsed,
      moderacion_confianza: outcome.confidence,
      moderacion_resumen: outcome.reason.slice(0, 350),
      moderacion_flags: outcome.flags.slice(0, 8),
      moderacion_evaluado_at: outcome.evaluatedAt,
      ...(isRejected ? { motivo_rechazo_admin: outcome.reason.slice(0, 350) } : {}),
      updated_at: FieldValue.serverTimestamp(),
    });

    writeModAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.isAdmin ? 'Admin' : 'Sistema de Moderación',
      actorRole: params.isAdmin ? 'admin' : 'sistema',
      action:
        nextApproval === 'approved'
          ? 'PRODUCT_MODERATION_APPROVED'
          : nextApproval === 'rejected'
            ? 'PRODUCT_MODERATION_REJECTED'
            : 'PRODUCT_MODERATION_PENDING_REVIEW',
      targetType: 'producto',
      targetId: cleanId,
      details: `provider=${outcome.provider} fallback=${outcome.fallbackUsed} conf=${outcome.confidence.toFixed(2)} decision=${nextApproval} disponible=${nextDisponible}`,
    });

    return {
      ok: true,
      productId: cleanId,
      decision: nextApproval,
      approved: isApproved,
      requiresHumanReview: outcome.requiresHumanReview,
      provider: outcome.provider,
      model: outcome.model,
      fallbackUsed: outcome.fallbackUsed,
      confidence: outcome.confidence,
      disponible: nextDisponible,
      reason: outcome.reason,
      suggestions: outcome.suggestions,
      flags: outcome.flags,
      circuitState: outcome.circuitState,
    };
  });
}

/**
 * Admin review of a held (`pending_review`) chat message.
 * Approving atomically publishes it into `mensajes_tiendas/{chatId}/mensajes`.
 */
export async function executeAdminReviewHeldMessageTransaction(
  db: Firestore,
  params: {
    heldId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    confirmInfraction?: boolean;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
    nowMs?: number;
  }
) {
  const nowMs = params.nowMs ?? Date.now();
  const cleanHeldId = String(params.heldId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanHeldId)) {
    throw httpError('Identificador de mensaje retenido inválido.', 400);
  }
  if (params.decision !== 'approved' && params.decision !== 'rejected') {
    throw httpError('Decisión inválida (debe ser approved o rejected).', 400);
  }
  const cleanReason = String(params.reason || '').trim().slice(0, 350);
  if (params.decision === 'rejected' && cleanReason.length < 4) {
    throw httpError('Indica el motivo del rechazo (mínimo 4 caracteres).', 400);
  }

  return db.runTransaction(async (tx) => {
    const heldRef = db.collection(MODERATION_COLLECTIONS.HELD_MESSAGES).doc(cleanHeldId);
    const heldSnap = await tx.get(heldRef);
    if (!heldSnap.exists) throw httpError('Mensaje retenido no encontrado.', 404);
    const hd = heldSnap.data() || {};
    if (hd.estado !== 'pending_review') {
      throw httpError('Este mensaje retenido ya fue revisado.', 409);
    }

    const chatId = String(hd.chat_id || '');
    const buyerUid = String(hd.comprador_uid || '');
    const merchantUid = String(hd.vendedor_uid || '');
    const senderUid = String(hd.remitente_uid || '');
    const senderRole: 'comprador' | 'vendedor' = hd.remitente_rol === 'vendedor' ? 'vendedor' : 'comprador';
    const senderName = String(hd.remitente_nombre || 'Usuario').slice(0, 120);
    const text = String(hd.texto || '').slice(0, 1500);
    const storeName = String(hd.nombre_tienda || 'Tienda').slice(0, 120);
    const storeSlug = String(hd.slug_tienda || '').slice(0, 80);
    const buyerName = String(hd.comprador_nombre || 'Cliente').slice(0, 120);

    const chatRef = db.collection(MODERATION_COLLECTIONS.STORE_CHATS).doc(chatId);
    const cntRef = db
      .collection(MODERATION_COLLECTIONS.CHAT_INFRACTION_COUNTERS)
      .doc(counterDocId(chatId, senderUid));
    const sanctionRef = db.collection(MODERATION_COLLECTIONS.MESSAGING_SANCTIONS).doc(senderUid);

    const [chatSnap, cntSnap, sanctionSnap] = await Promise.all([
      tx.get(chatRef),
      tx.get(cntRef),
      tx.get(sanctionRef),
    ]);

    if (params.decision === 'approved') {
      if (chatSnap.exists && isCleanupLeaseActive(chatSnap.data() as Record<string, unknown>, nowMs)) {
        throw httpError(
          'Esta conversación se está archivando temporalmente. Reintenta aprobar el mensaje en unos segundos.',
          409
        );
      }
      const msgRef = chatRef.collection(MODERATION_COLLECTIONS.STORE_CHAT_MESSAGES).doc();
      const preview = text.slice(0, 400);
      if (!chatSnap.exists) {
        tx.set(chatRef, {
          chat_id: chatId,
          comprador_uid: buyerUid,
          comprador_nombre: buyerName,
          vendedor_uid: merchantUid,
          slug_tienda: storeSlug || 'tienda',
          nombre_tienda: storeName,
          ultimo_mensaje: preview,
          ultimo_remitente_uid: senderUid,
          ultimo_remitente_rol: senderRole,
          no_leidos_comercio: senderRole === 'comprador' ? 1 : 0,
          no_leidos_comprador: senderRole === 'vendedor' ? 1 : 0,
          ...(senderRole === 'comprador'
            ? { ultima_interaccion_cliente_at: FieldValue.serverTimestamp() }
            : {}),
          created_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        });
      } else {
        const cur = chatSnap.data() || {};
        tx.update(chatRef, {
          ultimo_mensaje: preview,
          ultimo_remitente_uid: senderUid,
          ultimo_remitente_rol: senderRole,
          no_leidos_comercio:
            senderRole === 'comprador'
              ? Math.min(10000, Math.floor(Number(cur.no_leidos_comercio || 0)) + 1)
              : Math.max(0, Math.floor(Number(cur.no_leidos_comercio || 0))),
          no_leidos_comprador:
            senderRole === 'vendedor'
              ? Math.min(10000, Math.floor(Number(cur.no_leidos_comprador || 0)) + 1)
              : Math.max(0, Math.floor(Number(cur.no_leidos_comprador || 0))),
          ...(senderRole === 'comprador'
            ? { ultima_interaccion_cliente_at: FieldValue.serverTimestamp() }
            : {}),
          updated_at: FieldValue.serverTimestamp(),
        });
      }

      tx.set(msgRef, {
        chat_id: chatId,
        comprador_uid: buyerUid,
        vendedor_uid: merchantUid,
        remitente_uid: senderUid,
        remitente_rol: senderRole,
        remitente_nombre: senderName,
        texto: text,
        moderacion_estado: 'approved',
        moderado_por: 'human_admin',
        moderacion_fallback: true,
        created_at: FieldValue.serverTimestamp(),
      });

      tx.update(heldRef, {
        estado: 'approved',
        mensaje_publicado_id: msgRef.id,
        revisado_por_uid: params.actorUid,
        revisado_por_nombre: params.actorEmail.slice(0, 120),
        motivo_revision: cleanReason || 'Aprobado manualmente por Administración.',
        updated_at: FieldValue.serverTimestamp(),
      });

      writeModAudit(tx, db, {
        actorUid: params.actorUid,
        actorName: params.actorEmail,
        actorRole: params.actorRole,
        action: 'HELD_MESSAGE_APPROVED_ADMIN',
        targetType: 'mensaje_retenido',
        targetId: cleanHeldId,
        details: `Publicado en ${chatId}/${msgRef.id}`,
      });

      return { ok: true, heldId: cleanHeldId, decision: 'approved', publishedMessageId: msgRef.id };
    }

    // Rejected by admin
    let sanctionApplied = false;
    let nextCount = Math.max(0, Math.floor(Number(cntSnap.data()?.total_confirmadas || 0)));

    if (params.confirmInfraction === true) {
      nextCount += 1;
      const infRef = db.collection(MODERATION_COLLECTIONS.CHAT_INFRACTIONS).doc(`adm_${cleanHeldId}`);
      tx.set(infRef, {
        chat_id: chatId,
        usuario_uid: senderUid,
        usuario_rol: senderRole,
        usuario_nombre: senderName,
        otro_participante_uid: senderRole === 'comprador' ? merchantUid : buyerUid,
        nombre_tienda: storeName,
        extracto_redactado: text.slice(0, 260),
        motivo: cleanReason,
        moderado_por: 'human_admin',
        moderacion_fallback: true,
        moderacion_confianza: 1,
        flags: ['revision_humana_confirmada'],
        numero_infraccion_chat: nextCount,
        created_at: FieldValue.serverTimestamp(),
      });
      tx.set(
        cntRef,
        {
          chat_id: chatId,
          usuario_uid: senderUid,
          usuario_rol: senderRole,
          usuario_nombre: senderName,
          total_confirmadas: nextCount,
          ultima_infraccion_id: infRef.id,
          updated_at: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      if (nextCount >= CHAT_INFRACTION_SANCTION_THRESHOLD) {
        sanctionApplied = true;
        const startIso = new Date(nowMs).toISOString();
        const endMs = nowMs + MESSAGING_SANCTION_DURATION_MS;
        const endIso = new Date(endMs).toISOString();
        tx.set(sanctionRef, {
          usuario_uid: senderUid,
          usuario_rol: senderRole,
          usuario_nombre: senderName,
          activa: true,
          chat_id_origen: chatId,
          total_infracciones_chat: nextCount,
          motivo: `Restricción automática de ${MESSAGING_SANCTION_DURATION_DAYS} días por acumular ${nextCount} infracciones confirmadas.`,
          fecha_inicio: startIso,
          fecha_inicio_ms: nowMs,
          fecha_fin: endIso,
          fecha_fin_ms: endMs,
          levantada_por_uid: '',
          levantada_por_nombre: '',
          motivo_levantamiento: '',
          updated_at: FieldValue.serverTimestamp(),
          created_at: sanctionSnap.exists ? sanctionSnap.data()?.created_at || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
        });
      }
    }

    tx.update(heldRef, {
      estado: 'rejected',
      infraccion_confirmada: params.confirmInfraction === true,
      revisado_por_uid: params.actorUid,
      revisado_por_nombre: params.actorEmail.slice(0, 120),
      motivo_revision: cleanReason,
      updated_at: FieldValue.serverTimestamp(),
    });

    writeModAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action: 'HELD_MESSAGE_REJECTED_ADMIN',
      targetType: 'mensaje_retenido',
      targetId: cleanHeldId,
      details: `chat=${chatId} infraccion=${params.confirmInfraction === true} sanctionApplied=${sanctionApplied} · ${cleanReason}`,
    });

    return {
      ok: true,
      heldId: cleanHeldId,
      decision: 'rejected',
      infractionRecorded: params.confirmInfraction === true,
      infractionCount: nextCount,
      sanctionApplied,
    };
  });
}

export async function executeAdminLiftMessagingSanctionTransaction(
  db: Firestore,
  params: {
    targetUid: string;
    reason: string;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanUid = String(params.targetUid || '').trim();
  const cleanReason = String(params.reason || '').trim().slice(0, 350);
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanUid)) {
    throw httpError('UID de usuario inválido.', 400);
  }
  if (cleanReason.length < 4) {
    throw httpError('Indica el motivo para levantar la restricción (mínimo 4 caracteres).', 400);
  }

  return db.runTransaction(async (tx) => {
    const ref = db.collection(MODERATION_COLLECTIONS.MESSAGING_SANCTIONS).doc(cleanUid);
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('No existe sanción de mensajería para este usuario.', 404);

    tx.update(ref, {
      activa: false,
      levantada_por_uid: params.actorUid,
      levantada_por_nombre: params.actorEmail.slice(0, 120),
      motivo_levantamiento: cleanReason,
      updated_at: FieldValue.serverTimestamp(),
    });

    writeModAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action: 'MESSAGING_SANCTION_LIFTED',
      targetType: 'sancion_mensajeria',
      targetId: cleanUid,
      details: cleanReason,
    });

    return { ok: true, targetUid: cleanUid, activa: false };
  });
}

export async function executeSubmitModerationAppealTransaction(
  db: Firestore,
  params: {
    callerUid: string;
    callerEmail: string;
    targetType: 'sanction' | 'infraction' | 'held_message' | 'product';
    targetId: string;
    message: string;
  }
) {
  const cleanId = String(params.targetId || '').trim();
  const cleanMsg = String(params.message || '').trim().slice(0, 800);
  if (!/^[a-zA-Z0-9_-]{4,160}$/.test(cleanId)) {
    throw httpError('Identificador de referencia inválido.', 400);
  }
  if (!['sanction', 'infraction', 'held_message', 'product'].includes(params.targetType)) {
    throw httpError('Tipo de apelación inválido.', 400);
  }
  if (cleanMsg.length < 10) {
    throw httpError('Explica brevemente tu apelación (mínimo 10 caracteres).', 400);
  }

  return db.runTransaction(async (tx) => {
    const appealRef = db.collection(MODERATION_COLLECTIONS.APPEALS).doc();
    tx.set(appealRef, {
      usuario_uid: params.callerUid,
      usuario_email: params.callerEmail.slice(0, 150),
      tipo: params.targetType,
      referencia_id: cleanId,
      mensaje: cleanMsg,
      estado: 'pending_review',
      respuesta_admin: '',
      revisado_por_uid: '',
      revisado_por_nombre: '',
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    });
    writeModAudit(tx, db, {
      actorUid: params.callerUid,
      actorName: params.callerEmail || 'Usuario',
      actorRole: 'comprador',
      action: 'MODERATION_APPEAL_SUBMITTED',
      targetType: 'apelacion_moderacion',
      targetId: appealRef.id,
      details: `tipo=${params.targetType} ref=${cleanId}`,
    });
    return { ok: true, appealId: appealRef.id, estado: 'pending_review' };
  });
}

export async function executeAdminResolveModerationAppealTransaction(
  db: Firestore,
  params: {
    appealId: string;
    decision: 'approved' | 'rejected';
    response: string;
    liftSanction?: boolean;
    actorUid: string;
    actorEmail: string;
    actorRole: 'admin' | 'super_admin';
  }
) {
  const cleanId = String(params.appealId || '').trim();
  const cleanResp = String(params.response || '').trim().slice(0, 500);
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    throw httpError('Identificador de apelación inválido.', 400);
  }
  if (params.decision !== 'approved' && params.decision !== 'rejected') {
    throw httpError('Decisión inválida.', 400);
  }
  if (cleanResp.length < 4) {
    throw httpError('Indica una respuesta breve para la apelación (mínimo 4 caracteres).', 400);
  }

  return db.runTransaction(async (tx) => {
    const ref = db.collection(MODERATION_COLLECTIONS.APPEALS).doc(cleanId);
    const snap = await tx.get(ref);
    if (!snap.exists) throw httpError('Apelación no encontrada.', 404);
    const ad = snap.data() || {};
    if (ad.estado !== 'pending_review') {
      throw httpError('Esta apelación ya fue resuelta.', 409);
    }

    const targetUid = String(ad.usuario_uid || '');
    const shouldLift = params.decision === 'approved' && params.liftSanction === true && targetUid;
    const sanctionRef = shouldLift
      ? db.collection(MODERATION_COLLECTIONS.MESSAGING_SANCTIONS).doc(targetUid)
      : null;
    const sanctionSnap = sanctionRef ? await tx.get(sanctionRef) : null;

    tx.update(ref, {
      estado: params.decision,
      respuesta_admin: cleanResp,
      revisado_por_uid: params.actorUid,
      revisado_por_nombre: params.actorEmail.slice(0, 120),
      updated_at: FieldValue.serverTimestamp(),
    });

    if (sanctionRef && sanctionSnap?.exists) {
      tx.update(sanctionRef, {
        activa: false,
        levantada_por_uid: params.actorUid,
        levantada_por_nombre: params.actorEmail.slice(0, 120),
        motivo_levantamiento: `Apelación aprobada: ${cleanResp}`,
        updated_at: FieldValue.serverTimestamp(),
      });
    }

    writeModAudit(tx, db, {
      actorUid: params.actorUid,
      actorName: params.actorEmail,
      actorRole: params.actorRole,
      action:
        params.decision === 'approved'
          ? 'MODERATION_APPEAL_APPROVED'
          : 'MODERATION_APPEAL_REJECTED',
      targetType: 'apelacion_moderacion',
      targetId: cleanId,
      details: `usuario=${targetUid} liftSanction=${Boolean(shouldLift && sanctionSnap?.exists)} · ${cleanResp}`,
    });

    return {
      ok: true,
      appealId: cleanId,
      decision: params.decision,
      sanctionLifted: Boolean(shouldLift && sanctionSnap?.exists),
    };
  });
}

// ---------------------------------------------------------------------------
// Express Routes Registration
// ---------------------------------------------------------------------------

export function registerModerationRoutes(
  app: Express,
  deps: {
    ensureAdminSdk: (res: Response) => Firestore | null;
    requireFirebaseAuth: RequestHandler;
    requireAdminDirectoryAuth: RequestHandler;
    coordinator: ModerationCoordinator;
    loadImageNote?: (imageUrl: string) => Promise<string>;
  }
): void {
  const { ensureAdminSdk, requireFirebaseAuth, requireAdminDirectoryAuth, coordinator, loadImageNote } = deps;
  const chatRateLimit = new Map<string, { count: number; resetAt: number }>();

  // 1) Send a moderated buyer-merchant chat message (exclusive publishing path)
  app.post('/api/chats/:chatId/messages', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;

    const uid = req.uid!;
    const now = Date.now();
    const bucket = chatRateLimit.get(uid);
    if (!bucket || now > bucket.resetAt) {
      chatRateLimit.set(uid, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 40) {
      res.status(429).json({
        error: 'Has enviado demasiados mensajes seguidos. Espera un minuto antes de continuar.',
      });
      return;
    } else {
      bucket.count += 1;
    }

    const body = (req.body || {}) as {
      text?: unknown;
      idempotencyKey?: unknown;
      storeSlug?: unknown;
      storeName?: unknown;
      storeLogoUrl?: unknown;
      buyerName?: unknown;
    };

    try {
      const outcome = await executeSendModeratedChatMessage(db, coordinator, {
        chatId: String(req.params.chatId || ''),
        callerUid: uid,
        text: typeof body.text === 'string' ? body.text : '',
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '',
        storeSlug: typeof body.storeSlug === 'string' ? body.storeSlug : undefined,
        storeName: typeof body.storeName === 'string' ? body.storeName : undefined,
        storeLogoUrl: typeof body.storeLogoUrl === 'string' ? body.storeLogoUrl : undefined,
        buyerName: typeof body.buyerName === 'string' ? body.buyerName : undefined,
      });

      const httpCode =
        outcome.status === 'sanctioned' ? 403 : outcome.status === 'rejected' ? 422 : 200;
      res.status(httpCode).json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo enviar el mensaje.' });
    }
  });

  // 2) Caller's own messaging sanction status
  app.get('/api/chats/my-status', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const uid = req.uid!;
    try {
      const [sanctionSnap, appealsSnap] = await Promise.all([
        db.collection(MODERATION_COLLECTIONS.MESSAGING_SANCTIONS).doc(uid).get(),
        db.collection(MODERATION_COLLECTIONS.APPEALS).where('usuario_uid', '==', uid).limit(20).get(),
      ]);
      const status = isSanctionCurrentlyActive(
        sanctionSnap.exists ? (sanctionSnap.data() as Record<string, unknown>) : undefined,
        Date.now()
      );
      res.json({
        sanctioned: status.active,
        sanctionUntil: status.untilIso,
        reason: status.reason,
        appeals: appealsSnap.docs.map((d) => {
          const x = d.data() || {};
          return {
            id: d.id,
            type: String(x.tipo || ''),
            referenceId: String(x.referencia_id || ''),
            status: String(x.estado || 'pending_review'),
            adminResponse: String(x.respuesta_admin || ''),
            createdAt: toIsoSafe(x.created_at),
          };
        }),
      });
    } catch {
      res.status(500).json({ error: 'No se pudo consultar el estado de mensajería.' });
    }
  });

  // 3) Authoritative backend product moderation & status persistence
  app.post('/api/merchant/products/:productId/apply-moderation', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const adminAuthorization = await resolveAdminDirectoryAuthorization(db, req.claims?.email);
      const outcome = await executeApplyProductModerationTransaction(db, coordinator, {
        productId: String(req.params.productId || ''),
        actorUid: req.uid!,
        isAdmin: adminAuthorization.isAdmin,
        loadImageNote,
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo moderar el producto.' });
    }
  });

  // 4) Submit user appeal
  app.post('/api/moderation/appeals', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const body = (req.body || {}) as {
      targetType?: 'sanction' | 'infraction' | 'held_message' | 'product';
      targetId?: string;
      message?: string;
    };
    try {
      const outcome = await executeSubmitModerationAppealTransaction(db, {
        callerUid: req.uid!,
        callerEmail: req.claims?.email || '',
        targetType: body.targetType || 'sanction',
        targetId: String(body.targetId || ''),
        message: String(body.message || ''),
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo enviar la apelación.' });
    }
  });

  // 5) Admin moderation overview (held messages, infractions, sanctions, appeals, circuit health)
  app.get('/api/admin/moderation/overview', requireAdminDirectoryAuth, async (_req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const [heldSnap, infSnap, sancSnap, appSnap] = await Promise.all([
        db.collection(MODERATION_COLLECTIONS.HELD_MESSAGES).limit(100).get(),
        db.collection(MODERATION_COLLECTIONS.CHAT_INFRACTIONS).limit(150).get(),
        db.collection(MODERATION_COLLECTIONS.MESSAGING_SANCTIONS).limit(100).get(),
        db.collection(MODERATION_COLLECTIONS.APPEALS).limit(100).get(),
      ]);

      const nowMs = Date.now();
      const heldMessages = heldSnap.docs
        .map((d) => {
          const x = d.data() || {};
          return {
            id: d.id,
            chatId: String(x.chat_id || ''),
            buyerUid: String(x.comprador_uid || ''),
            buyerName: String(x.comprador_nombre || ''),
            merchantUid: String(x.vendedor_uid || ''),
            storeName: String(x.nombre_tienda || ''),
            senderUid: String(x.remitente_uid || ''),
            senderRole: x.remitente_rol === 'vendedor' ? 'vendedor' : 'comprador',
            senderName: String(x.remitente_nombre || ''),
            text: String(x.texto || ''),
            status: String(x.estado || 'pending_review'),
            provider: String(x.moderado_por || 'admin_fallback'),
            fallbackUsed: Boolean(x.moderacion_fallback),
            reason: String(x.moderacion_motivo || ''),
            flags: Array.isArray(x.moderacion_flags) ? x.moderacion_flags.map(String) : [],
            reviewReason: String(x.motivo_revision || ''),
            reviewedBy: String(x.revisado_por_nombre || ''),
            createdAt: toIsoSafe(x.created_at),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const infractions = infSnap.docs
        .map((d) => {
          const x = d.data() || {};
          return {
            id: d.id,
            chatId: String(x.chat_id || ''),
            userUid: String(x.usuario_uid || ''),
            userRole: x.usuario_rol === 'vendedor' ? 'vendedor' : 'comprador',
            userName: String(x.usuario_nombre || ''),
            storeName: String(x.nombre_tienda || ''),
            excerpt: String(x.extracto_redactado || ''),
            reason: String(x.motivo || ''),
            provider: String(x.moderado_por || 'local_engine'),
            fallbackUsed: Boolean(x.moderacion_fallback),
            chatInfractionNumber: Number(x.numero_infraccion_chat || 1),
            createdAt: toIsoSafe(x.created_at),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const sanctions = sancSnap.docs
        .map((d) => {
          const x = d.data() || {};
          const activeNow = isSanctionCurrentlyActive(x, nowMs).active;
          return {
            userUid: d.id,
            userRole: x.usuario_rol === 'vendedor' ? 'vendedor' : 'comprador',
            userName: String(x.usuario_nombre || ''),
            active: activeNow,
            storedActiveFlag: Boolean(x.activa),
            sourceChatId: String(x.chat_id_origen || ''),
            totalInfractions: Number(x.total_infracciones_chat || 0),
            reason: String(x.motivo || ''),
            startDate: String(x.fecha_inicio || ''),
            endDate: String(x.fecha_fin || ''),
            liftedBy: String(x.levantada_por_nombre || ''),
            liftReason: String(x.motivo_levantamiento || ''),
          };
        })
        .sort((a, b) => Number(b.active) - Number(a.active) || b.startDate.localeCompare(a.startDate));

      const appeals = appSnap.docs
        .map((d) => {
          const x = d.data() || {};
          return {
            id: d.id,
            userUid: String(x.usuario_uid || ''),
            userEmail: String(x.usuario_email || ''),
            type: String(x.tipo || ''),
            referenceId: String(x.referencia_id || ''),
            message: String(x.mensaje || ''),
            status: String(x.estado || 'pending_review'),
            adminResponse: String(x.respuesta_admin || ''),
            reviewedBy: String(x.revisado_por_nombre || ''),
            createdAt: toIsoSafe(x.created_at),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({
        circuit: coordinator.getStatus(),
        heldMessages,
        infractions,
        sanctions,
        appeals,
      });
    } catch {
      res.status(500).json({ error: 'No se pudo cargar el panel de moderación.' });
    }
  });

  // 6) Admin review held chat message
  app.post('/api/admin/moderation/held-messages/:heldId/review', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const outcome = await executeAdminReviewHeldMessageTransaction(db, {
        heldId: String(req.params.heldId || ''),
        decision: req.body?.decision,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
        confirmInfraction: Boolean(req.body?.confirmInfraction),
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo revisar el mensaje retenido.' });
    }
  });

  // 7) Admin lift 30-day messaging sanction
  app.post('/api/admin/moderation/sanctions/:targetUid/lift', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const outcome = await executeAdminLiftMessagingSanctionTransaction(db, {
        targetUid: String(req.params.targetUid || ''),
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo levantar la restricción.' });
    }
  });

  // 8) Admin resolve appeal
  app.post('/api/admin/moderation/appeals/:appealId/resolve', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const outcome = await executeAdminResolveModerationAppealTransaction(db, {
        appealId: String(req.params.appealId || ''),
        decision: req.body?.decision,
        response: typeof req.body?.response === 'string' ? req.body.response : '',
        liftSanction: Boolean(req.body?.liftSanction),
        actorUid: req.uid!,
        actorEmail: req.claims?.email || 'Administración',
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      res.json(outcome);
    } catch (err) {
      const e = err as HttpStatusError;
      res.status(e.status || 500).json({ error: e.message || 'No se pudo resolver la apelación.' });
    }
  });

  // 9) Read-only authoritative stock validation before confirming "Añadir al carrito"
  // NEVER deducts stock — checkout transaction remains the final atomic authority.
  const stockCheckRateLimit = new Map<string, { count: number; resetAt: number }>();
  app.post('/api/products/check-stock', requireFirebaseAuth, async (req: AuthedRequest, res: Response) => {
    const uid = req.uid || 'anon';
    const nowMs = Date.now();
    const bucket = stockCheckRateLimit.get(uid);
    if (!bucket || nowMs > bucket.resetAt) {
      stockCheckRateLimit.set(uid, { count: 1, resetAt: nowMs + 60_000 });
    } else if (bucket.count >= 60) {
      res.status(429).json({ error: 'Demasiadas verificaciones seguidas. Espera unos segundos.' });
      return;
    } else {
      bucket.count += 1;
    }

    const db = ensureAdminSdk(res);
    if (!db) return;

    const productId = typeof req.body?.productId === 'string' ? req.body.productId.trim() : '';
    const requestedQty = Number(req.body?.requestedQty);
    const existingCartQty = Math.max(0, Math.floor(Number(req.body?.existingCartQty || 0)));

    if (!/^[a-zA-Z0-9_-]{4,128}$/.test(productId)) {
      res.status(400).json({ error: 'Identificador de producto inválido.' });
      return;
    }
    if (!Number.isInteger(requestedQty) || requestedQty < 1 || requestedQty > 9999) {
      res.status(400).json({ error: 'La cantidad debe ser un número entero positivo.' });
      return;
    }

    try {
      const snap = await db.collection(MODERATION_COLLECTIONS.PRODUCTS).doc(productId).get();
      if (!snap.exists) {
        res.status(404).json({ ok: false, error: 'El producto ya no existe en el catálogo.', stock: 0, available: false });
        return;
      }
      const pd = snap.data() || {};
      const stock = Math.max(0, Math.floor(Number(pd.stock ?? 0)));
      const approval = String(pd.estado_aprobacion || 'approved');
      const available = pd.disponible !== false && pd.bloqueado_admin !== true && approval === 'approved' && stock > 0;
      const basePrice = Number(pd.precio_usd ?? pd.precio ?? 0);
      const comboPrice = Number(pd.precio_combo_usd ?? 0);
      const unitPriceUsd = pd.es_combo && comboPrice > 0 ? comboPrice : basePrice;
      const totalNeeded = existingCartQty + requestedQty;

      if (!available) {
        res.status(409).json({
          ok: false,
          code: 'PRODUCT_UNAVAILABLE',
          error: 'Este producto no está disponible en este momento.',
          stock,
          available: false,
          unitPriceUsd: Number.isFinite(unitPriceUsd) ? unitPriceUsd : 0,
        });
        return;
      }
      if (totalNeeded > stock) {
        const remainingAllowed = Math.max(0, stock - existingCartQty);
        res.status(409).json({
          ok: false,
          code: 'INSUFFICIENT_STOCK',
          error:
            remainingAllowed > 0
              ? `Solo puedes agregar ${remainingAllowed} unidad(es) adicional(es). Inventario disponible: ${stock}.`
              : `No hay inventario adicional disponible (tienes ${existingCartQty} de ${stock} en tu carrito).`,
          stock,
          available: true,
          remainingAllowed,
          unitPriceUsd: Number.isFinite(unitPriceUsd) ? unitPriceUsd : 0,
        });
        return;
      }

      res.json({
        ok: true,
        productId,
        stock,
        available: true,
        remainingAllowed: Math.max(0, stock - existingCartQty),
        unitPriceUsd: Number.isFinite(unitPriceUsd) ? unitPriceUsd : 0,
      });
    } catch {
      res.status(500).json({ error: 'No se pudo verificar el inventario en este momento.' });
    }
  });

  // 10) Unified Adaptive AI Governance Overview (Admin Only)
  app.get('/api/admin/ai/overview', requireAdminDirectoryAuth, async (_req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const adaptive: AdaptiveKnowledgeManager | undefined = coordinator.adaptiveStore;
    try {
      const snapshot = adaptive
        ? await adaptive.getSnapshot()
        : {
            engineVersion: ADAPTIVE_ENGINE_VERSION,
            knowledgeVersion: 1,
            isDeterministicAdaptiveEngine: true,
            note: 'Motor local adaptativo sin almacén persistente conectado.',
            counts: {
              examplesTotal: 0,
              examplesValidated: 0,
              examplesContradicted: 0,
              rulesActive: 0,
              rulesProposed: 0,
              rulesReverted: 0,
              helpReviewsPending: 0,
            },
            examples: [],
            rules: [],
            contradictions: [],
            helpReviews: [],
            evaluationLogs: [],
            versionHistory: [],
          };
      res.json({
        circuit: coordinator.getStatus(),
        ...snapshot,
      });
    } catch {
      res.status(500).json({ error: 'No se pudo cargar el estado de la IA local adaptativa.' });
    }
  });

  // 11) Admin approve / reject / revert learned rule
  app.post('/api/admin/ai/rules/:ruleId/review', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const adaptive = coordinator.adaptiveStore;
    if (!adaptive) {
      res.status(503).json({ error: 'Almacén de conocimiento adaptativo no disponible.' });
      return;
    }
    const action = req.body?.action;
    if (action !== 'approve' && action !== 'reject' && action !== 'revert') {
      res.status(400).json({ error: 'Acción inválida (usa approve, reject o revert).' });
      return;
    }
    try {
      const rule = await adaptive.reviewRule({
        ruleId: String(req.params.ruleId || ''),
        action,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
        actorUid: req.uid!,
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      await db.collection(MODERATION_COLLECTIONS.AUDIT_LOGS).add({
        actor_uid: req.uid!,
        actor_nombre: req.claims?.email || 'Administración',
        actor_rol: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
        accion: `IA_REGLA_${action.toUpperCase()}`,
        detalles: `Regla ${rule.id} (${rule.domain}/${rule.category}) → ${rule.status} (v${rule.version})`,
        created_at: FieldValue.serverTimestamp(),
      });
      res.json({ ok: true, rule });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo actualizar la regla.';
      res.status(404).json({ error: msg });
    }
  });

  // 12) Admin validate / revert learned example
  app.post('/api/admin/ai/examples/:exampleId/review', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const adaptive = coordinator.adaptiveStore;
    if (!adaptive) {
      res.status(503).json({ error: 'Almacén de conocimiento adaptativo no disponible.' });
      return;
    }
    const action = req.body?.action;
    if (action !== 'validate' && action !== 'revert') {
      res.status(400).json({ error: 'Acción inválida (usa validate o revert).' });
      return;
    }
    try {
      const example = await adaptive.reviewExample({
        exampleId: String(req.params.exampleId || ''),
        action,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
        actorUid: req.uid!,
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      await db.collection(MODERATION_COLLECTIONS.AUDIT_LOGS).add({
        actor_uid: req.uid!,
        actor_nombre: req.claims?.email || 'Administración',
        actor_rol: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
        accion: `IA_EJEMPLO_${action.toUpperCase()}`,
        detalles: `Ejemplo ${example.id} (${example.domain}/${example.category}) → ${example.status} (v${example.version})`,
        created_at: FieldValue.serverTimestamp(),
      });
      res.json({ ok: true, example });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo actualizar el ejemplo.';
      res.status(404).json({ error: msg });
    }
  });

  // 13) Admin resolve flagged Help AI Q&A review
  app.post('/api/admin/ai/help-reviews/:reviewId/resolve', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const adaptive = coordinator.adaptiveStore;
    if (!adaptive) {
      res.status(503).json({ error: 'Almacén de conocimiento adaptativo no disponible.' });
      return;
    }
    const action = req.body?.action;
    if (action !== 'approve_faq' && action !== 'reject' && action !== 'resolve') {
      res.status(400).json({ error: 'Acción inválida (usa approve_faq, reject o resolve).' });
      return;
    }
    try {
      const item = await adaptive.resolveHelpReview({
        reviewId: String(req.params.reviewId || ''),
        action,
        correctedAnswer: typeof req.body?.correctedAnswer === 'string' ? req.body.correctedAnswer : undefined,
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
        actorUid: req.uid!,
        actorRole: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
      });
      await db.collection(MODERATION_COLLECTIONS.AUDIT_LOGS).add({
        actor_uid: req.uid!,
        actor_nombre: req.claims?.email || 'Administración',
        actor_rol: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
        accion: `IA_AYUDA_${action.toUpperCase()}`,
        detalles: `Revisión ayuda ${item.id} (${item.issueType}) → ${item.status}`,
        created_at: FieldValue.serverTimestamp(),
      });
      res.json({ ok: true, item });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo resolver la revisión de IA de ayuda.';
      res.status(404).json({ error: msg });
    }
  });

  // 14) 7-day inactive conversation cleanup overview (dry-run preview + history)
  app.get('/api/admin/cleanup/overview', requireAdminDirectoryAuth, async (_req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const overview = await getCleanupOverview(db);
      res.json(overview);
    } catch {
      res.status(500).json({ error: 'No se pudo consultar la programación de limpieza de chats.' });
    }
  });

  // 15) Admin manual trigger for inactive conversation cleanup (defaults to dryRun: true)
  app.post('/api/admin/cleanup/run', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const dryRun = req.body?.dryRun !== false;
    try {
      const attachmentHandler = createSafeAttachmentCleanupHandler(db);
      const result = await runInactiveChatCleanup(db, {
        dryRun,
        actorUid: req.uid!,
        pageSize: 20,
        maxDocsPerCollection: 40,
        usePersistentCursor: true,
        attachments: attachmentHandler,
      });
      let pendingRetry: { attempted: number; deleted: number; deferred: number; skipped: number } | undefined;
      if (!dryRun) {
        pendingRetry = await retryPendingAttachmentCleanups(db, attachmentHandler, { maxItems: 15 });
        await db.collection(MODERATION_COLLECTIONS.AUDIT_LOGS).add({
          actor_uid: req.uid!,
          actor_nombre: req.claims?.email || 'Administración',
          actor_rol: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
          accion: 'LIMPIEZA_CHATS_EJECUTADA',
          detalles: `Ejecución ${result.runId}: eliminadas=${result.deletedCount}, mensajes=${result.deletedMessagesCount}, adj_elim=${result.cleanedAttachmentsCount}, adj_pend=${result.deferredExternalAttachmentsCount}, adj_comp=${result.skippedSharedAttachmentsCount}, protegidas=${result.skippedProtectedCount}, errores=${result.errorCount}`,
          created_at: FieldValue.serverTimestamp(),
        });
      }
      res.json({ ...result, ...(pendingRetry ? { pendingAttachmentRetries: pendingRetry } : {}) });
    } catch {
      res.status(500).json({ error: 'No se pudo ejecutar la limpieza de conversaciones.' });
    }
  });

  // 16) List pending / max_attempts / audit attachment cleanup records
  app.get('/api/admin/cleanup/pending-attachments', requireAdminDirectoryAuth, async (_req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    try {
      const data = await listPendingAttachmentRecords(db, { limit: 60 });
      res.json(data);
    } catch {
      res.status(500).json({ error: 'No se pudieron consultar los adjuntos pendientes de limpieza.' });
    }
  });

  // 17) Recover/retry or resolve pending/max_attempts attachment cleanup records (keeps audit trail)
  app.post('/api/admin/cleanup/pending-attachments/:docId/action', requireAdminDirectoryAuth, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminSdk(res);
    if (!db) return;
    const action = String(req.body?.action || '');
    const reason = String(req.body?.reason || '').trim().slice(0, 260);
    if (action !== 'retry' && action !== 'resolve_manual' && action !== 'mark_shared_keep') {
      res.status(400).json({ error: 'Acción inválida (retry, resolve_manual o mark_shared_keep).' });
      return;
    }
    try {
      const handler = createSafeAttachmentCleanupHandler(db);
      const outcome = await adminHandlePendingAttachment(db, handler, {
        docId: String(req.params.docId || ''),
        action,
        reason,
        actorUid: req.uid!,
      });
      await db.collection(MODERATION_COLLECTIONS.AUDIT_LOGS).add({
        actor_uid: req.uid!,
        actor_nombre: req.claims?.email || 'Administración',
        actor_rol: isDefaultSuperAdminEmail(req.claims?.email) ? 'super_admin' : 'admin',
        accion: `LIMPIEZA_ADJUNTO_${action.toUpperCase()}`,
        detalles: `Adjunto ${outcome.docId}: ${outcome.previousStatus} → ${outcome.newStatus}. Motivo: ${reason || action}`,
        created_at: FieldValue.serverTimestamp(),
      });
      res.json(outcome);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo procesar el archivo pendiente.';
      res.status(404).json({ error: msg });
    }
  });
}
