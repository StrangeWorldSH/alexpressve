/**
 * Centralized, configurable, idempotent, batched automatic cleanup service.
 *
 * Runs strictly on the backend (Admin SDK). NEVER trusts client timestamps, states, or roles.
 *
 * Configurable categories (persisted in `configuracion_alexpress/limpieza_automatica`):
 *   - aiConversations: `preguntas_ia_alexpress` (+ optional `mensajes` subcollection) — default enabled, 24h
 *   - supportTickets: `tickets_soporte` (+ `respuestas` subcollection) — default enabled, 12h after resolved_at
 *   - securityRequests: `seguridad_pin_recuperacion` (+ `mensajes`), `apelaciones_moderacion`,
 *     `solicitudes_cuentas` — default enabled, 12h after resolved_at
 *   - storeChats: `mensajes_tiendas` (+ `mensajes`) — default disabled, 24h (managed via unified chat cleanup)
 *   - supportChats: `soporte_chats` (+ `mensajes`) — default disabled, 24h (managed via unified chat cleanup)
 *
 * NEVER deletes: orders, suborders, payments, receipts, refunds, payouts, delivery proofs,
 * accounting records, audit logs, sanction history, identity/KYC verifications, buyer/merchant
 * accounts, security settings, or antifraud alerts.
 */

import crypto from 'node:crypto';
import type { Firestore, DocumentData } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';

export const AUTO_CLEANUP_COLLECTIONS = {
  CONFIG_COL: 'configuracion_alexpress',
  CONFIG_DOC: 'limpieza_automatica',
  RUN_LOGS: 'limpieza_automatica_ejecuciones',
  LOCK_COL: 'sistema_mantenimiento',
  LOCK_DOC: 'limpieza_automatica_lock',
  AI_CONVERSATIONS: 'preguntas_ia_alexpress',
  AI_MESSAGES: 'mensajes',
  TICKETS: 'tickets_soporte',
  TICKET_REPLIES: 'respuestas',
  PIN_RECOVERY: 'seguridad_pin_recuperacion',
  PIN_RECOVERY_MESSAGES: 'mensajes',
  APPEALS: 'apelaciones_moderacion',
  ACCOUNT_REQUESTS: 'solicitudes_cuentas',
  REFUNDS: 'reembolsos_alexpress',
  AUDIT_LOGS: 'audit_logs',
} as const;

/**
 * Explicit safety blocklist of protected collections that auto-cleanup may NEVER target.
 */
export const PROTECTED_COLLECTIONS_ALLOWLIST_CHECK = Object.freeze([
  'compras_generales',
  'subpedidos_alexpress',
  'pedidos_alexpress',
  'reembolsos_alexpress',
  'liquidaciones_tiendas',
  'evidencias_entrega',
  'registros_contables',
  'audit_logs',
  'sanciones_mensajeria',
  'sanciones_mensajeria_historial',
  'infracciones_chat',
  'identificadores_compradores',
  'biometria_verificaciones',
  'compradores_alexpress',
  'comercios_alexpress',
  'tiendas_publicas',
  'configuracion_alexpress',
  'alertas_antifraude',
  'verificaciones_rif_comercios',
] as const);

export const MIN_RETENTION_HOURS = 1;
export const MAX_RETENTION_HOURS = 720; // 30 days hard ceiling
export const DEFAULT_CLEANUP_INTERVAL_MINUTES = 60;
const LOCK_TTL_MS = 10 * 60 * 1000;
const BATCH_DELETE_LIMIT = 400;

export interface AutoCleanupCategoryConfig {
  enabled: boolean;
  retentionHours: number;
}

export interface AutoCleanupConfig {
  globalEnabled: boolean;
  intervalMinutes: number;
  categories: {
    aiConversations: AutoCleanupCategoryConfig;
    supportTickets: AutoCleanupCategoryConfig;
    securityRequests: AutoCleanupCategoryConfig;
    storeChats: AutoCleanupCategoryConfig;
    supportChats: AutoCleanupCategoryConfig;
  };
  updatedAt: string | null;
  updatedByUid: string;
  updatedByEmail: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastRunId: string;
  lastDeletedTotal: number;
  lastErrorCount: number;
  lastErrors: string[];
  lastBreakdown: {
    aiConversations: number;
    aiMessages: number;
    supportTickets: number;
    supportReplies: number;
    securityRequests: number;
    securityMessages: number;
  };
}

export const DEFAULT_AUTO_CLEANUP_CONFIG: AutoCleanupConfig = {
  globalEnabled: true,
  intervalMinutes: DEFAULT_CLEANUP_INTERVAL_MINUTES,
  categories: {
    aiConversations: { enabled: true, retentionHours: 24 },
    supportTickets: { enabled: true, retentionHours: 12 },
    securityRequests: { enabled: true, retentionHours: 12 },
    storeChats: { enabled: false, retentionHours: 24 },
    supportChats: { enabled: false, retentionHours: 24 },
  },
  updatedAt: null,
  updatedByUid: '',
  updatedByEmail: '',
  lastRunAt: null,
  nextRunAt: null,
  lastRunId: '',
  lastDeletedTotal: 0,
  lastErrorCount: 0,
  lastErrors: [],
  lastBreakdown: {
    aiConversations: 0,
    aiMessages: 0,
    supportTickets: 0,
    supportReplies: 0,
    securityRequests: 0,
    securityMessages: 0,
  },
};

export interface AutoCleanupRunResult {
  runId: string;
  dryRun: boolean;
  skippedGlobalDisabled: boolean;
  skippedDueToLock: boolean;
  actorUid: string;
  startedAt: string;
  finishedAt: string;
  nextRunAt: string;
  configUsed: {
    globalEnabled: boolean;
    intervalMinutes: number;
    categories: AutoCleanupConfig['categories'];
  };
  deleted: AutoCleanupConfig['lastBreakdown'];
  deletedTotal: number;
  skippedProtected: number;
  skippedPendingOrUnresolved: number;
  skippedNotExpired: number;
  errorCount: number;
  errors: Array<{ collection: string; docId: string; error: string }>;
}

const RESOLVED_TICKET_STATES = new Set(['resuelto', 'cerrado']);
const RESOLVED_PIN_STATES = new Set(['verificado_cerrado', 'cerrado_admin', 'resuelto', 'cerrado']);
const RESOLVED_APPEAL_STATES = new Set(['approved', 'rejected', 'resuelto', 'cerrado']);
const RESOLVED_ACCOUNT_REQUEST_STATES = new Set([
  'approved',
  'rejected',
  'aprobado',
  'rechazado',
  'resuelto',
  'cerrado',
]);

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

function toIsoSafe(val: unknown): string | null {
  const ms = toEpochMs(val);
  return ms !== null ? new Date(ms).toISOString() : null;
}

function hasHoldOrLegalFlag(data: DocumentData): boolean {
  return (
    data?.legal_hold === true ||
    data?.retencion_legal === true ||
    data?.en_investigacion === true ||
    data?.revision_administrativa === true ||
    data?.disputa_pago === true ||
    data?.en_disputa === true ||
    data?.requiere_intervencion_admin === true ||
    data?.obligacion_legal === true ||
    data?.operacion_pendiente === true
  );
}

/**
 * Resolve strictly server-side resolution timestamp for resolved tickets/requests.
 * NEVER falls back to `created_at` so pending or newly reopened items are never purged prematurely.
 */
export function resolveServerResolvedAtMs(data: DocumentData): number | null {
  // Explicitly cleared when reopened (null / '' / 0)
  if (data?.resolved_at === null || data?.resolved_at_ms === null) return null;
  const resolvedMs = toEpochMs(data?.resolved_at_ms);
  if (resolvedMs !== null && resolvedMs > 0) return resolvedMs;
  const resolvedTs = toEpochMs(data?.resolved_at);
  if (resolvedTs !== null && resolvedTs > 0) return resolvedTs;
  const fechaRes = toEpochMs(data?.fecha_resolucion);
  if (fechaRes !== null && fechaRes > 0) return fechaRes;
  const verificado = toEpochMs(data?.verificado_at);
  if (verificado !== null && verificado > 0) return verificado;
  const cerrado = toEpochMs(data?.cerrado_at);
  if (cerrado !== null && cerrado > 0) return cerrado;
  return null;
}

function clampRetentionHours(raw: unknown, fallback: number): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_RETENTION_HOURS, Math.max(MIN_RETENTION_HOURS, n));
}

function normalizeConfig(data: DocumentData | undefined): AutoCleanupConfig {
  const d = data || {};
  const cats = (d.categories && typeof d.categories === 'object' ? d.categories : {}) as Record<
    string,
    Partial<AutoCleanupCategoryConfig> | undefined
  >;
  const rawBreakdown =
    d.lastBreakdown && typeof d.lastBreakdown === 'object'
      ? (d.lastBreakdown as Record<string, unknown>)
      : {};
  const intervalRaw = Math.floor(Number(d.intervalMinutes ?? DEFAULT_CLEANUP_INTERVAL_MINUTES));
  const intervalMinutes = Number.isFinite(intervalRaw)
    ? Math.min(24 * 60, Math.max(15, intervalRaw))
    : DEFAULT_CLEANUP_INTERVAL_MINUTES;

  return {
    globalEnabled:
      typeof d.globalEnabled === 'boolean' ? d.globalEnabled : DEFAULT_AUTO_CLEANUP_CONFIG.globalEnabled,
    intervalMinutes,
    categories: {
      aiConversations: {
        enabled:
          typeof cats.aiConversations?.enabled === 'boolean'
            ? cats.aiConversations.enabled
            : DEFAULT_AUTO_CLEANUP_CONFIG.categories.aiConversations.enabled,
        retentionHours: clampRetentionHours(
          cats.aiConversations?.retentionHours,
          DEFAULT_AUTO_CLEANUP_CONFIG.categories.aiConversations.retentionHours
        ),
      },
      supportTickets: {
        enabled:
          typeof cats.supportTickets?.enabled === 'boolean'
            ? cats.supportTickets.enabled
            : DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportTickets.enabled,
        retentionHours: clampRetentionHours(
          cats.supportTickets?.retentionHours,
          DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportTickets.retentionHours
        ),
      },
      securityRequests: {
        enabled:
          typeof cats.securityRequests?.enabled === 'boolean'
            ? cats.securityRequests.enabled
            : DEFAULT_AUTO_CLEANUP_CONFIG.categories.securityRequests.enabled,
        retentionHours: clampRetentionHours(
          cats.securityRequests?.retentionHours,
          DEFAULT_AUTO_CLEANUP_CONFIG.categories.securityRequests.retentionHours
        ),
      },
      storeChats: {
        enabled:
          typeof cats.storeChats?.enabled === 'boolean'
            ? cats.storeChats.enabled
            : DEFAULT_AUTO_CLEANUP_CONFIG.categories.storeChats.enabled,
        retentionHours: clampRetentionHours(
          cats.storeChats?.retentionHours,
          DEFAULT_AUTO_CLEANUP_CONFIG.categories.storeChats.retentionHours
        ),
      },
      supportChats: {
        enabled:
          typeof cats.supportChats?.enabled === 'boolean'
            ? cats.supportChats.enabled
            : DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportChats.enabled,
        retentionHours: clampRetentionHours(
          cats.supportChats?.retentionHours,
          DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportChats.retentionHours
        ),
      },
    },
    updatedAt: toIsoSafe(d.updated_at),
    updatedByUid: String(d.updated_by_uid || ''),
    updatedByEmail: String(d.updated_by_email || ''),
    lastRunAt: toIsoSafe(d.last_run_at),
    nextRunAt: toIsoSafe(d.next_run_at),
    lastRunId: String(d.last_run_id || ''),
    lastDeletedTotal: Math.max(0, Math.floor(Number(d.last_deleted_total || 0))),
    lastErrorCount: Math.max(0, Math.floor(Number(d.last_error_count || 0))),
    lastErrors: Array.isArray(d.last_errors)
      ? d.last_errors.slice(0, 20).map((e) => String(e))
      : [],
    lastBreakdown: {
      aiConversations: Math.max(0, Math.floor(Number(rawBreakdown.aiConversations || 0))),
      aiMessages: Math.max(0, Math.floor(Number(rawBreakdown.aiMessages || 0))),
      supportTickets: Math.max(0, Math.floor(Number(rawBreakdown.supportTickets || 0))),
      supportReplies: Math.max(0, Math.floor(Number(rawBreakdown.supportReplies || 0))),
      securityRequests: Math.max(0, Math.floor(Number(rawBreakdown.securityRequests || 0))),
      securityMessages: Math.max(0, Math.floor(Number(rawBreakdown.securityMessages || 0))),
    },
  };
}

export async function getAutoCleanupConfig(db: Firestore): Promise<AutoCleanupConfig> {
  const ref = db
    .collection(AUTO_CLEANUP_COLLECTIONS.CONFIG_COL)
    .doc(AUTO_CLEANUP_COLLECTIONS.CONFIG_DOC);
  const snap = await ref.get();
  if (!snap.exists) {
    return {
      ...DEFAULT_AUTO_CLEANUP_CONFIG,
      categories: {
        aiConversations: { ...DEFAULT_AUTO_CLEANUP_CONFIG.categories.aiConversations },
        supportTickets: { ...DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportTickets },
        securityRequests: { ...DEFAULT_AUTO_CLEANUP_CONFIG.categories.securityRequests },
        storeChats: { ...DEFAULT_AUTO_CLEANUP_CONFIG.categories.storeChats },
        supportChats: { ...DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportChats },
      },
      lastErrors: [],
      lastBreakdown: { ...DEFAULT_AUTO_CLEANUP_CONFIG.lastBreakdown },
    };
  }
  return normalizeConfig(snap.data());
}

export interface UpdateAutoCleanupConfigInput {
  globalEnabled?: boolean;
  intervalMinutes?: number;
  categories?: {
    aiConversations?: Partial<AutoCleanupCategoryConfig>;
    supportTickets?: Partial<AutoCleanupCategoryConfig>;
    securityRequests?: Partial<AutoCleanupCategoryConfig>;
    storeChats?: Partial<AutoCleanupCategoryConfig>;
    supportChats?: Partial<AutoCleanupCategoryConfig>;
  };
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'super_admin';
  nowMs?: number;
}

export async function updateAutoCleanupConfig(
  db: Firestore,
  input: UpdateAutoCleanupConfigInput
): Promise<AutoCleanupConfig> {
  const nowMs = input.nowMs ?? Date.now();
  const ref = db
    .collection(AUTO_CLEANUP_COLLECTIONS.CONFIG_COL)
    .doc(AUTO_CLEANUP_COLLECTIONS.CONFIG_DOC);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = normalizeConfig(snap.exists ? snap.data() : undefined);

    const validateHours = (raw: unknown, label: string, fallback: number): number => {
      if (raw === undefined) return fallback;
      const n = Number(raw);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < MIN_RETENTION_HOURS || n > MAX_RETENTION_HOURS) {
        const err = new Error(
          `Las horas de retención para ${label} deben ser un número entero entre ${MIN_RETENTION_HOURS} y ${MAX_RETENTION_HOURS}.`
        ) as Error & { status?: number };
        err.status = 400;
        throw err;
      }
      return n;
    };

    const nextInterval =
      input.intervalMinutes === undefined
        ? current.intervalMinutes
        : Math.min(24 * 60, Math.max(15, Math.floor(Number(input.intervalMinutes))));

    if (!Number.isFinite(nextInterval)) {
      const err = new Error('Intervalo de ejecución inválido.') as Error & { status?: number };
      err.status = 400;
      throw err;
    }

    const nextGlobal =
      typeof input.globalEnabled === 'boolean' ? input.globalEnabled : current.globalEnabled;

    const nextCategories: AutoCleanupConfig['categories'] = {
      aiConversations: {
        enabled:
          typeof input.categories?.aiConversations?.enabled === 'boolean'
            ? input.categories.aiConversations.enabled
            : current.categories.aiConversations.enabled,
        retentionHours: validateHours(
          input.categories?.aiConversations?.retentionHours,
          'conversaciones del asistente',
          current.categories.aiConversations.retentionHours
        ),
      },
      supportTickets: {
        enabled:
          typeof input.categories?.supportTickets?.enabled === 'boolean'
            ? input.categories.supportTickets.enabled
            : current.categories.supportTickets.enabled,
        retentionHours: validateHours(
          input.categories?.supportTickets?.retentionHours,
          'tickets de soporte',
          current.categories.supportTickets.retentionHours
        ),
      },
      securityRequests: {
        enabled:
          typeof input.categories?.securityRequests?.enabled === 'boolean'
            ? input.categories.securityRequests.enabled
            : current.categories.securityRequests.enabled,
        retentionHours: validateHours(
          input.categories?.securityRequests?.retentionHours,
          'solicitudes de seguridad',
          current.categories.securityRequests.retentionHours
        ),
      },
      storeChats: {
        enabled:
          typeof input.categories?.storeChats?.enabled === 'boolean'
            ? input.categories.storeChats.enabled
            : current.categories.storeChats.enabled,
        retentionHours: validateHours(
          input.categories?.storeChats?.retentionHours,
          'chats de tiendas',
          current.categories.storeChats.retentionHours
        ),
      },
      supportChats: {
        enabled:
          typeof input.categories?.supportChats?.enabled === 'boolean'
            ? input.categories.supportChats.enabled
            : current.categories.supportChats.enabled,
        retentionHours: validateHours(
          input.categories?.supportChats?.retentionHours,
          'chats de soporte',
          current.categories.supportChats.retentionHours
        ),
      },
    };

    const nextRunIso = nextGlobal ? new Date(nowMs + nextInterval * 60 * 1000).toISOString() : null;

    tx.set(
      ref,
      {
        globalEnabled: nextGlobal,
        intervalMinutes: nextInterval,
        categories: nextCategories,
        next_run_at: nextRunIso,
        updated_at: FieldValue.serverTimestamp(),
        updated_by_uid: input.actorUid,
        updated_by_email: input.actorEmail.slice(0, 160),
      },
      { merge: true }
    );

    const auditRef = db.collection(AUTO_CLEANUP_COLLECTIONS.AUDIT_LOGS).doc();
    tx.set(auditRef, {
      actor_uid: input.actorUid,
      actor_name: input.actorEmail.slice(0, 160),
      actor_role: input.actorRole,
      action: 'AUTO_CLEANUP_CONFIG_UPDATED',
      target_type: 'configuracion_alexpress',
      target_id: AUTO_CLEANUP_COLLECTIONS.CONFIG_DOC,
      details: `global=${nextGlobal}, interval=${nextInterval}m, IA=${nextCategories.aiConversations.enabled}/${nextCategories.aiConversations.retentionHours}h, tickets=${nextCategories.supportTickets.enabled}/${nextCategories.supportTickets.retentionHours}h, seguridad=${nextCategories.securityRequests.enabled}/${nextCategories.securityRequests.retentionHours}h, chatsTiendas=${nextCategories.storeChats.enabled}/${nextCategories.storeChats.retentionHours}h, chatsSoporte=${nextCategories.supportChats.enabled}/${nextCategories.supportChats.retentionHours}h`,
      created_at: FieldValue.serverTimestamp(),
    });

    return {
      ...current,
      globalEnabled: nextGlobal,
      intervalMinutes: nextInterval,
      categories: nextCategories,
      nextRunAt: nextRunIso,
      updatedAt: new Date(nowMs).toISOString(),
      updatedByUid: input.actorUid,
      updatedByEmail: input.actorEmail,
    };
  });
}

async function acquireLock(db: Firestore, runId: string, nowMs: number): Promise<boolean> {
  const lockRef = db
    .collection(AUTO_CLEANUP_COLLECTIONS.LOCK_COL)
    .doc(AUTO_CLEANUP_COLLECTIONS.LOCK_DOC);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(lockRef);
      const data = snap.exists ? snap.data() || {} : {};
      const exp = toEpochMs(data.expires_at_ms) ?? 0;
      if (exp > nowMs && data.run_id !== runId) return false;
      tx.set(lockRef, {
        run_id: runId,
        acquired_at_ms: nowMs,
        expires_at_ms: nowMs + LOCK_TTL_MS,
      });
      return true;
    });
  } catch {
    return false;
  }
}

async function releaseLock(db: Firestore, runId: string): Promise<void> {
  const lockRef = db
    .collection(AUTO_CLEANUP_COLLECTIONS.LOCK_COL)
    .doc(AUTO_CLEANUP_COLLECTIONS.LOCK_DOC);
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(lockRef);
      if (snap.exists && snap.data()?.run_id === runId) {
        tx.set(lockRef, { run_id: '', acquired_at_ms: 0, expires_at_ms: 0 });
      }
    });
  } catch {
    // Non-fatal; TTL guarantees recovery.
  }
}

async function deleteSubcollectionInBatches(
  db: Firestore,
  parentCollection: string,
  parentId: string,
  subcollection: string,
  dryRun: boolean
): Promise<number> {
  const subRef = db.collection(parentCollection).doc(parentId).collection(subcollection);
  if (dryRun) {
    const snap = await subRef.limit(BATCH_DELETE_LIMIT).get();
    return snap.empty ? 0 : snap.docs.length;
  }

  let totalDeleted = 0;
  const maxPasses = 20;
  for (let pass = 0; pass < maxPasses; pass++) {
    const snap = await subRef.limit(BATCH_DELETE_LIMIT).get();
    if (snap.empty) break;

    if (typeof (db as { batch?: unknown }).batch === 'function') {
      const batch = db.batch();
      for (const docSnap of snap.docs) {
        batch.delete(docSnap.ref);
      }
      await batch.commit();
      totalDeleted += snap.docs.length;
    } else {
      for (const docSnap of snap.docs) {
        await db.collection(parentCollection).doc(parentId).collection(subcollection).doc(docSnap.id).delete();
        totalDeleted += 1;
      }
    }
    if (snap.docs.length < BATCH_DELETE_LIMIT) break;
  }
  return totalDeleted;
}

async function hasActiveRefundForTicket(db: Firestore, ticketData: DocumentData): Promise<boolean> {
  const suborderId = String(ticketData?.subpedido_id || '').trim();
  if (!suborderId) return false;
  try {
    const snap = await db
      .collection(AUTO_CLEANUP_COLLECTIONS.REFUNDS)
      .where('subpedido_id', '==', suborderId)
      .limit(1)
      .get();
    if (snap.empty) return false;
    const status = String(snap.docs[0].data()?.estado || '').toLowerCase();
    return status !== 'completado' && status !== 'rechazado' && status !== 'resuelto';
  } catch {
    // Fail closed if refund verification cannot run.
    return true;
  }
}

/**
 * Check if a collection is explicitly protected from automatic deletion.
 */
export function isCollectionProtectedFromAutoCleanup(collectionName: string): boolean {
  return (PROTECTED_COLLECTIONS_ALLOWLIST_CHECK as readonly string[]).includes(collectionName);
}

/**
 * Execute one idempotent pass of the configurable auto-cleanup service.
 */
export async function runAutoCleanup(
  db: Firestore,
  options: {
    dryRun?: boolean;
    actorUid?: string;
    nowMs?: number;
    maxDocsPerCollection?: number;
    ignoreGlobalDisabled?: boolean;
  } = {}
): Promise<AutoCleanupRunResult> {
  const nowMs = options.nowMs ?? Date.now();
  const dryRun = options.dryRun === true;
  const actorUid = String(options.actorUid || 'scheduler');
  const maxDocs = Math.min(200, Math.max(1, Math.floor(Number(options.maxDocsPerCollection ?? 80))));
  const runId = `autoclean_${crypto.randomBytes(6).toString('hex')}`;
  const startedAt = new Date(nowMs).toISOString();

  const config = await getAutoCleanupConfig(db);
  const nextRunAt = new Date(nowMs + config.intervalMinutes * 60 * 1000).toISOString();

  const result: AutoCleanupRunResult = {
    runId,
    dryRun,
    skippedGlobalDisabled: false,
    skippedDueToLock: false,
    actorUid,
    startedAt,
    finishedAt: startedAt,
    nextRunAt,
    configUsed: {
      globalEnabled: config.globalEnabled,
      intervalMinutes: config.intervalMinutes,
      categories: config.categories,
    },
    deleted: {
      aiConversations: 0,
      aiMessages: 0,
      supportTickets: 0,
      supportReplies: 0,
      securityRequests: 0,
      securityMessages: 0,
    },
    deletedTotal: 0,
    skippedProtected: 0,
    skippedPendingOrUnresolved: 0,
    skippedNotExpired: 0,
    errorCount: 0,
    errors: [],
  };

  if (!config.globalEnabled && !options.ignoreGlobalDisabled) {
    result.skippedGlobalDisabled = true;
    result.finishedAt = new Date(nowMs).toISOString();
    return result;
  }

  if (!dryRun) {
    const locked = await acquireLock(db, runId, nowMs);
    if (!locked) {
      result.skippedDueToLock = true;
      result.finishedAt = new Date(nowMs).toISOString();
      return result;
    }
  }

  try {
    // -----------------------------------------------------------------------
    // A. AI Conversations (`preguntas_ia_alexpress` + optional `mensajes`)
    // -----------------------------------------------------------------------
    if (config.categories.aiConversations.enabled) {
      const colName = AUTO_CLEANUP_COLLECTIONS.AI_CONVERSATIONS;
      if (isCollectionProtectedFromAutoCleanup(colName)) {
        throw new Error(`Security guard: ${colName} is protected`);
      }
      const cutoffMs = nowMs - config.categories.aiConversations.retentionHours * 60 * 60 * 1000;
      const snap = await db.collection(colName).limit(maxDocs).get();
      for (const docSnap of snap.docs) {
        try {
          const data = docSnap.data() || {};
          if (hasHoldOrLegalFlag(data)) {
            result.skippedProtected += 1;
            continue;
          }
          const estado = String(data.estado || '').toLowerCase();
          if (estado === 'activa' || estado === 'abierto' || estado === 'pendiente' || estado === 'en_proceso') {
            result.skippedPendingOrUnresolved += 1;
            continue;
          }
          const tsMs = toEpochMs(data.updated_at) ?? toEpochMs(data.created_at);
          if (tsMs === null || tsMs > cutoffMs) {
            result.skippedNotExpired += 1;
            continue;
          }
          const msgDeleted = await deleteSubcollectionInBatches(
            db,
            colName,
            docSnap.id,
            AUTO_CLEANUP_COLLECTIONS.AI_MESSAGES,
            dryRun
          );
          if (!dryRun) {
            await db.collection(colName).doc(docSnap.id).delete();
          }
          result.deleted.aiConversations += 1;
          result.deleted.aiMessages += msgDeleted;
        } catch (err) {
          result.errorCount += 1;
          result.errors.push({
            collection: colName,
            docId: docSnap.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // -----------------------------------------------------------------------
    // B. Support Tickets (`tickets_soporte` + `respuestas`) — resolved only
    // -----------------------------------------------------------------------
    if (config.categories.supportTickets.enabled) {
      const colName = AUTO_CLEANUP_COLLECTIONS.TICKETS;
      if (isCollectionProtectedFromAutoCleanup(colName)) {
        throw new Error(`Security guard: ${colName} is protected`);
      }
      const cutoffMs = nowMs - config.categories.supportTickets.retentionHours * 60 * 60 * 1000;
      const snap = await db.collection(colName).limit(maxDocs).get();
      for (const docSnap of snap.docs) {
        try {
          const data = docSnap.data() || {};
          if (hasHoldOrLegalFlag(data)) {
            result.skippedProtected += 1;
            continue;
          }
          const estado = String(data.estado || '').toLowerCase();
          if (!RESOLVED_TICKET_STATES.has(estado)) {
            result.skippedPendingOrUnresolved += 1;
            continue;
          }
          const resolvedMs = resolveServerResolvedAtMs(data);
          if (resolvedMs === null) {
            result.skippedPendingOrUnresolved += 1;
            continue;
          }
          if (resolvedMs > cutoffMs) {
            result.skippedNotExpired += 1;
            continue;
          }
          if (await hasActiveRefundForTicket(db, data)) {
            result.skippedProtected += 1;
            continue;
          }
          const repliesDeleted = await deleteSubcollectionInBatches(
            db,
            colName,
            docSnap.id,
            AUTO_CLEANUP_COLLECTIONS.TICKET_REPLIES,
            dryRun
          );
          if (!dryRun) {
            await db.collection(colName).doc(docSnap.id).delete();
          }
          result.deleted.supportTickets += 1;
          result.deleted.supportReplies += repliesDeleted;
        } catch (err) {
          result.errorCount += 1;
          result.errors.push({
            collection: colName,
            docId: docSnap.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // -----------------------------------------------------------------------
    // C. Security Requests (PIN recovery + Appeals + Account requests)
    // -----------------------------------------------------------------------
    if (config.categories.securityRequests.enabled) {
      const cutoffMs = nowMs - config.categories.securityRequests.retentionHours * 60 * 60 * 1000;
      const targets: Array<{
        collection: string;
        subcollection?: string;
        resolvedStates: Set<string>;
      }> = [
        {
          collection: AUTO_CLEANUP_COLLECTIONS.PIN_RECOVERY,
          subcollection: AUTO_CLEANUP_COLLECTIONS.PIN_RECOVERY_MESSAGES,
          resolvedStates: RESOLVED_PIN_STATES,
        },
        {
          collection: AUTO_CLEANUP_COLLECTIONS.APPEALS,
          resolvedStates: RESOLVED_APPEAL_STATES,
        },
        {
          collection: AUTO_CLEANUP_COLLECTIONS.ACCOUNT_REQUESTS,
          resolvedStates: RESOLVED_ACCOUNT_REQUEST_STATES,
        },
      ];

      for (const target of targets) {
        if (isCollectionProtectedFromAutoCleanup(target.collection)) {
          throw new Error(`Security guard: ${target.collection} is protected`);
        }
        const snap = await db.collection(target.collection).limit(maxDocs).get();
        for (const docSnap of snap.docs) {
          try {
            const data = docSnap.data() || {};
            if (hasHoldOrLegalFlag(data)) {
              result.skippedProtected += 1;
              continue;
            }
            const estado = String(data.estado || '').toLowerCase();
            if (!target.resolvedStates.has(estado)) {
              result.skippedPendingOrUnresolved += 1;
              continue;
            }
            const resolvedMs = resolveServerResolvedAtMs(data);
            if (resolvedMs === null) {
              result.skippedPendingOrUnresolved += 1;
              continue;
            }
            if (resolvedMs > cutoffMs) {
              result.skippedNotExpired += 1;
              continue;
            }
            let msgsDeleted = 0;
            if (target.subcollection) {
              msgsDeleted = await deleteSubcollectionInBatches(
                db,
                target.collection,
                docSnap.id,
                target.subcollection,
                dryRun
              );
            }
            if (!dryRun) {
              await db.collection(target.collection).doc(docSnap.id).delete();
            }
            result.deleted.securityRequests += 1;
            result.deleted.securityMessages += msgsDeleted;
          } catch (err) {
            result.errorCount += 1;
            result.errors.push({
              collection: target.collection,
              docId: docSnap.id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    }

    result.deletedTotal =
      result.deleted.aiConversations +
      result.deleted.aiMessages +
      result.deleted.supportTickets +
      result.deleted.supportReplies +
      result.deleted.securityRequests +
      result.deleted.securityMessages;

    result.finishedAt = new Date().toISOString();

    if (!dryRun) {
      await db
        .collection(AUTO_CLEANUP_COLLECTIONS.RUN_LOGS)
        .doc(runId)
        .set({
          run_id: runId,
          actor_uid: actorUid,
          started_at: result.startedAt,
          finished_at: result.finishedAt,
          next_run_at: nextRunAt,
          deleted_total: result.deletedTotal,
          deleted_breakdown: result.deleted,
          skipped_protected: result.skippedProtected,
          skipped_pending_or_unresolved: result.skippedPendingOrUnresolved,
          skipped_not_expired: result.skippedNotExpired,
          error_count: result.errorCount,
          errors: result.errors.slice(0, 20),
          config_used: result.configUsed,
          created_at: FieldValue.serverTimestamp(),
        })
        .catch(() => undefined);

      await db
        .collection(AUTO_CLEANUP_COLLECTIONS.CONFIG_COL)
        .doc(AUTO_CLEANUP_COLLECTIONS.CONFIG_DOC)
        .set(
          {
            last_run_at: result.finishedAt,
            next_run_at: nextRunAt,
            last_run_id: runId,
            last_deleted_total: result.deletedTotal,
            last_error_count: result.errorCount,
            last_errors: result.errors.slice(0, 20).map((e) => `${e.collection}/${e.docId}: ${e.error}`),
            lastBreakdown: result.deleted,
          },
          { merge: true }
        )
        .catch(() => undefined);
    }

    return result;
  } finally {
    if (!dryRun) {
      await releaseLock(db, runId);
    }
  }
}

export async function getAutoCleanupOverview(db: Firestore) {
  const [config, logsSnap] = await Promise.all([
    getAutoCleanupConfig(db),
    db
      .collection(AUTO_CLEANUP_COLLECTIONS.RUN_LOGS)
      .orderBy('created_at', 'desc')
      .limit(15)
      .get()
      .catch(() => null),
  ]);

  return {
    config,
    recentRuns: (logsSnap?.docs || []).map((d) => ({
      id: d.id,
      ...(d.data() || {}),
    })),
    protectedCollections: [...PROTECTED_COLLECTIONS_ALLOWLIST_CHECK],
  };
}

/**
 * Trusted server-side helper to update ticket status and maintain `resolved_at` / `resolved_at_ms`.
 * Reopening cleanly clears `resolved_at` so any pending cleanup is cancelled.
 */
export async function executeServerUpdateTicketStatus(
  db: Firestore,
  params: {
    ticketId: string;
    status: 'abierto' | 'en_proceso' | 'esperando_usuario' | 'resuelto' | 'cerrado';
    actorUid: string;
    actorName: string;
    nowMs?: number;
  }
) {
  const cleanId = String(params.ticketId || '').trim();
  const allowed = new Set(['abierto', 'en_proceso', 'esperando_usuario', 'resuelto', 'cerrado']);
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    const err = new Error('ID de ticket inválido.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (!allowed.has(params.status)) {
    const err = new Error('Estado de ticket inválido.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  const nowMs = params.nowMs ?? Date.now();
  const isResolved = RESOLVED_TICKET_STATES.has(params.status);

  return db.runTransaction(async (tx) => {
    const ref = db.collection(AUTO_CLEANUP_COLLECTIONS.TICKETS).doc(cleanId);
    const snap = await tx.get(ref);
    if (!snap.exists) {
      const err = new Error('Ticket no encontrado.') as Error & { status?: number };
      err.status = 404;
      throw err;
    }

    tx.update(ref, {
      estado: params.status,
      admin_uid: params.actorUid,
      admin_nombre: params.actorName.slice(0, 120),
      resolved_at: isResolved ? FieldValue.serverTimestamp() : null,
      resolved_at_ms: isResolved ? nowMs : null,
      updated_at: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      ticketId: cleanId,
      status: params.status,
      resolvedAtMs: isResolved ? nowMs : null,
    };
  });
}

/**
 * Trusted server-side helper to update PIN recovery status (close or reopen) with `resolved_at`.
 */
export async function executeServerUpdatePinRecoveryStatus(
  db: Firestore,
  params: {
    requestId: string;
    status: 'abierto' | 'en_chat' | 'verificado_cerrado' | 'cerrado_admin';
    actorUid: string;
    actorName: string;
    nowMs?: number;
  }
) {
  const cleanId = String(params.requestId || '').trim();
  const allowed = new Set(['abierto', 'en_chat', 'verificado_cerrado', 'cerrado_admin']);
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    const err = new Error('ID de solicitud inválido.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (!allowed.has(params.status)) {
    const err = new Error('Estado de solicitud inválido.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  const nowMs = params.nowMs ?? Date.now();
  const isResolved = RESOLVED_PIN_STATES.has(params.status);

  return db.runTransaction(async (tx) => {
    const ref = db.collection(AUTO_CLEANUP_COLLECTIONS.PIN_RECOVERY).doc(cleanId);
    const snap = await tx.get(ref);
    if (!snap.exists) {
      const err = new Error('Solicitud de recuperación de PIN no encontrada.') as Error & { status?: number };
      err.status = 404;
      throw err;
    }

    tx.update(ref, {
      estado: params.status,
      resolved_at: isResolved ? FieldValue.serverTimestamp() : null,
      resolved_at_ms: isResolved ? nowMs : null,
      ...(isResolved ? { cerrado_at: new Date(nowMs).toISOString() } : { cerrado_at: '' }),
      updated_at: FieldValue.serverTimestamp(),
    });

    return {
      ok: true,
      requestId: cleanId,
      status: params.status,
      resolvedAtMs: isResolved ? nowMs : null,
    };
  });
}
