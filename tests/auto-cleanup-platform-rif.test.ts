import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FieldValue } from 'firebase-admin/firestore';
import {
  AUTO_CLEANUP_COLLECTIONS,
  DEFAULT_AUTO_CLEANUP_CONFIG,
  PROTECTED_COLLECTIONS_ALLOWLIST_CHECK,
  executeServerUpdatePinRecoveryStatus,
  executeServerUpdateTicketStatus,
  getAutoCleanupConfig,
  isCollectionProtectedFromAutoCleanup,
  resolveServerResolvedAtMs,
  runAutoCleanup,
  updateAutoCleanupConfig,
} from '../server/autoCleanupService.ts';
import {
  PLATFORM_LEGAL_CONFIG,
  bumpMinorVersion,
  getPlatformLegalOverview,
  getPlatformLegalState,
  updatePlatformRifTransaction,
} from '../server/platformLegalService.ts';
import { computeSeniatCheckDigit } from '../server/fiscal.ts';
import {
  formatPlatformFiscalIdentification,
  formatPlatformVersionBadge,
  validateVenezuelanRifClient,
} from '../src/lib/platformLegal.ts';

const ROOT = process.cwd();
const HOUR_MS = 60 * 60 * 1000;

type DocMap = Record<string, any>;

function isServerTimestampSentinel(val: unknown): boolean {
  if (!val || typeof val !== 'object') return false;
  const ctorName = (val as { constructor?: { name?: string } }).constructor?.name || '';
  return ctorName.includes('ServerTimestamp') || val === FieldValue.serverTimestamp();
}

function materialize(val: any, nowMs: number): any {
  if (val === null || val === undefined) return val;
  if (isServerTimestampSentinel(val)) {
    return {
      _seconds: Math.floor(nowMs / 1000),
      seconds: Math.floor(nowMs / 1000),
      toMillis: () => nowMs,
    };
  }
  if (Array.isArray(val)) return val.map((item) => materialize(item, nowMs));
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = materialize(v, nowMs);
    }
    return out;
  }
  return val;
}

function cloneDoc(val: DocMap): DocMap {
  const out: DocMap = {};
  for (const [k, v] of Object.entries(val)) {
    if (v && typeof v === 'object' && typeof (v as any).toMillis === 'function') {
      const ms = (v as any).toMillis();
      out[k] = {
        _seconds: Math.floor(ms / 1000),
        seconds: Math.floor(ms / 1000),
        toMillis: () => ms,
      };
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) => (item && typeof item === 'object' ? { ...item } : item));
    } else if (v && typeof v === 'object') {
      out[k] = cloneDoc(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function createFakeFirestore(seed: Record<string, DocMap> = {}, initialNowMs = Date.now()) {
  const store = new Map<string, DocMap>();
  let currentNowMs = initialNowMs;
  let autoIdSeq = 0;

  for (const [k, v] of Object.entries(seed)) {
    store.set(k, cloneDoc(v));
  }

  function writeSet(docPath: string, val: DocMap, opts?: { merge?: boolean }) {
    const next = materialize(val, currentNowMs) as DocMap;
    if (opts?.merge) {
      const prev = store.get(docPath) || {};
      store.set(docPath, { ...prev, ...next });
    } else {
      store.set(docPath, next);
    }
  }

  function writeUpdate(docPath: string, val: DocMap) {
    const prev = store.get(docPath);
    if (prev === undefined) {
      throw new Error(`Document not found: ${docPath}`);
    }
    const next = materialize(val, currentNowMs) as DocMap;
    store.set(docPath, { ...prev, ...next });
  }

  function makeRef(docPath: string): any {
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    return {
      id,
      path: docPath,
      async get() {
        const data = store.get(docPath);
        return {
          id,
          exists: data !== undefined,
          ref: makeRef(docPath),
          data: () => (data !== undefined ? cloneDoc(data) : undefined),
        };
      },
      async set(val: DocMap, opts?: { merge?: boolean }) {
        writeSet(docPath, val, opts);
      },
      async update(val: DocMap) {
        writeUpdate(docPath, val);
      },
      async delete() {
        store.delete(docPath);
      },
      collection(subName: string) {
        return makeCollection(`${docPath}/${subName}`);
      },
    };
  }

  function toComparableMs(val: unknown): number {
    if (!val) return 0;
    if (typeof val === 'number') return val;
    if (typeof val === 'string') return Date.parse(val) || 0;
    if (typeof val === 'object' && typeof (val as any).toMillis === 'function') {
      return (val as any).toMillis();
    }
    if (typeof val === 'object' && typeof (val as any).seconds === 'number') {
      return (val as any).seconds * 1000;
    }
    return 0;
  }

  function makeCollection(colPath: string): any {
    const filters: Array<{ field: string; op: string; value: any }> = [];
    let orderByField: string | null = null;
    let orderDir: 'asc' | 'desc' = 'asc';
    let maxLimit = Infinity;

    const queryObj: any = {
      doc(docId?: string) {
        const id = docId || `auto_${++autoIdSeq}`;
        return makeRef(`${colPath}/${id}`);
      },
      where(field: string, op: string, value: any) {
        filters.push({ field, op, value });
        return queryObj;
      },
      orderBy(field: string, direction: 'asc' | 'desc' = 'asc') {
        orderByField = field;
        orderDir = direction;
        return queryObj;
      },
      limit(n: number) {
        maxLimit = n;
        return queryObj;
      },
      async get() {
        const prefix = `${colPath}/`;
        let entries: Array<{ id: string; path: string; data: DocMap }> = [];
        for (const [k, v] of store.entries()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (rest.includes('/')) continue;
          let match = true;
          for (const f of filters) {
            if (f.op === '==' && v[f.field] !== f.value) match = false;
          }
          if (match) entries.push({ id: rest, path: k, data: cloneDoc(v) });
        }
        if (orderByField) {
          const field = orderByField;
          entries.sort((a, b) => {
            const cmp = toComparableMs(a.data[field]) - toComparableMs(b.data[field]);
            return orderDir === 'desc' ? -cmp : cmp;
          });
        }
        entries = entries.slice(0, maxLimit);
        const docs = entries.map((e) => ({
          id: e.id,
          exists: true,
          ref: makeRef(e.path),
          data: () => cloneDoc(e.data),
        }));
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
    return queryObj;
  }

  const db: any = {
    collection(colPath: string) {
      return makeCollection(colPath);
    },
    batch() {
      const ops: Array<() => void> = [];
      return {
        delete(ref: any) {
          ops.push(() => {
            store.delete(ref.path);
          });
        },
        set(ref: any, val: DocMap, opts?: { merge?: boolean }) {
          ops.push(() => writeSet(ref.path, val, opts));
        },
        async commit() {
          for (const op of ops) op();
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, val: DocMap, opts?: { merge?: boolean }) {
          writeSet(ref.path, val, opts);
        },
        update(ref: any, val: DocMap) {
          writeUpdate(ref.path, val);
        },
        delete(ref: any) {
          store.delete(ref.path);
        },
      };
      return fn(tx);
    },
  };

  return {
    db,
    store,
    setNowMs(ms: number) {
      currentNowMs = ms;
    },
    has(docPath: string) {
      return store.has(docPath);
    },
    get(docPath: string) {
      return store.get(docPath);
    },
    countPrefix(prefix: string) {
      let count = 0;
      for (const k of store.keys()) {
        if (k.startsWith(prefix)) count += 1;
      }
      return count;
    },
  };
}

function makeValidRif(letter: 'J' | 'V' | 'G', eightDigits: string): string {
  const digit = computeSeniatCheckDigit(letter, eightDigits);
  return `${letter}-${eightDigits}-${digit}`;
}

function readText(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// 1. Limpieza de conversaciones de IA mayores de 24 horas (+ subcolección mensajes)
// ---------------------------------------------------------------------------
test('1. elimina conversaciones IA y mensajes con más de 24h de inactividad', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'preguntas_ia_alexpress/ai_old': {
        estado: 'respondida',
        created_at: new Date(now - 26 * HOUR_MS).toISOString(),
        updated_at: new Date(now - 25 * HOUR_MS).toISOString(),
      },
      'preguntas_ia_alexpress/ai_old/mensajes/m1': { texto: 'hola' },
      'preguntas_ia_alexpress/ai_old/mensajes/m2': { texto: 'respuesta' },
    },
    now
  );

  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deleted.aiConversations, 1);
  assert.equal(res.deleted.aiMessages, 2);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_old'), false);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_old/mensajes/m1'), false);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_old/mensajes/m2'), false);
});

// ---------------------------------------------------------------------------
// 2. Conservación de conversaciones de IA recientes (<24h) o activas/pendientes
// ---------------------------------------------------------------------------
test('2. conserva conversaciones IA recientes (<24h) y activas/pendientes/hold', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'preguntas_ia_alexpress/ai_recent': {
        estado: 'respondida',
        created_at: new Date(now - 10 * HOUR_MS).toISOString(),
      },
      'preguntas_ia_alexpress/ai_active': {
        estado: 'activa',
        created_at: new Date(now - 72 * HOUR_MS).toISOString(),
      },
      'preguntas_ia_alexpress/ai_pending': {
        estado: 'pendiente',
        created_at: new Date(now - 72 * HOUR_MS).toISOString(),
      },
      'preguntas_ia_alexpress/ai_hold': {
        estado: 'respondida',
        legal_hold: true,
        created_at: new Date(now - 72 * HOUR_MS).toISOString(),
      },
    },
    now
  );

  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deleted.aiConversations, 0);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_recent'), true);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_active'), true);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_pending'), true);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_hold'), true);
});

// ---------------------------------------------------------------------------
// 3. Eliminación de tickets resueltos después de 12h desde resolved_at del servidor
// ---------------------------------------------------------------------------
test('3. elimina tickets resueltos y sus respuestas 12h después de resolved_at del servidor', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'tickets_soporte/tk_expired': {
        estado: 'resuelto',
        created_at: new Date(now - 48 * HOUR_MS).toISOString(),
        resolved_at_ms: now - 13 * HOUR_MS,
      },
      'tickets_soporte/tk_expired/respuestas/r1': { texto: 'caso cerrado' },
      'tickets_soporte/tk_recent_res': {
        estado: 'resuelto',
        created_at: new Date(now - 72 * HOUR_MS).toISOString(),
        resolved_at_ms: now - 11 * HOUR_MS,
      },
      'tickets_soporte/tk_no_resolved_ts': {
        estado: 'resuelto',
        created_at: new Date(now - 100 * HOUR_MS).toISOString(),
      },
    },
    now
  );

  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deleted.supportTickets, 1);
  assert.equal(res.deleted.supportReplies, 1);
  assert.equal(fake.has('tickets_soporte/tk_expired'), false);
  assert.equal(fake.has('tickets_soporte/tk_expired/respuestas/r1'), false);
  assert.equal(fake.has('tickets_soporte/tk_recent_res'), true);
  assert.equal(fake.has('tickets_soporte/tk_no_resolved_ts'), true);
});

// ---------------------------------------------------------------------------
// 4. Conservación de tickets pendientes, abiertos, en revisión o con reembolso activo
// ---------------------------------------------------------------------------
test('4. conserva tickets abiertos, en proceso, en revisión y tickets con reembolso activo', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'tickets_soporte/tk_open': {
        estado: 'abierto',
        created_at: new Date(now - 120 * HOUR_MS).toISOString(),
      },
      'tickets_soporte/tk_review': {
        estado: 'en_proceso',
        created_at: new Date(now - 120 * HOUR_MS).toISOString(),
      },
      'tickets_soporte/tk_refund_active': {
        estado: 'resuelto',
        subpedido_id: 'sub_refund_1',
        resolved_at_ms: now - 48 * HOUR_MS,
      },
      'reembolsos_alexpress/ref_1': {
        subpedido_id: 'sub_refund_1',
        estado: 'pendiente',
      },
    },
    now
  );

  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deleted.supportTickets, 0);
  assert.equal(fake.has('tickets_soporte/tk_open'), true);
  assert.equal(fake.has('tickets_soporte/tk_review'), true);
  assert.equal(fake.has('tickets_soporte/tk_refund_active'), true);
  assert.equal(fake.has('reembolsos_alexpress/ref_1'), true);
});

// ---------------------------------------------------------------------------
// 5. Eliminación de solicitudes de seguridad resueltas después de 12h
// ---------------------------------------------------------------------------
test('5. elimina PIN recovery (+mensajes), apelaciones y solicitudes de cuentas resueltas >12h', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'seguridad_pin_recuperacion/pin_old': {
        estado: 'verificado_cerrado',
        resolved_at_ms: now - 14 * HOUR_MS,
      },
      'seguridad_pin_recuperacion/pin_old/mensajes/pm1': { texto: 'codigo verificado' },
      'apelaciones_moderacion/ap_old': {
        estado: 'rejected',
        resolved_at_ms: now - 13 * HOUR_MS,
      },
      'solicitudes_cuentas/sc_old': {
        estado: 'approved',
        resolved_at_ms: now - 15 * HOUR_MS,
      },
      // Cuenta real creada: JAMÁS debe tocarse
      'compradores_alexpress/buyer_real_1': {
        uid: 'buyer_real_1',
        created_at: new Date(now - 90 * 24 * HOUR_MS).toISOString(),
      },
    },
    now
  );

  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deleted.securityRequests, 3);
  assert.equal(res.deleted.securityMessages, 1);
  assert.equal(fake.has('seguridad_pin_recuperacion/pin_old'), false);
  assert.equal(fake.has('seguridad_pin_recuperacion/pin_old/mensajes/pm1'), false);
  assert.equal(fake.has('apelaciones_moderacion/ap_old'), false);
  assert.equal(fake.has('solicitudes_cuentas/sc_old'), false);
  assert.equal(fake.has('compradores_alexpress/buyer_real_1'), true);
});

// ---------------------------------------------------------------------------
// 6. Conservación de solicitudes de seguridad pendientes o recientes (<12h)
// ---------------------------------------------------------------------------
test('6. conserva solicitudes de seguridad pendientes o resueltas hace menos de 12h', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'seguridad_pin_recuperacion/pin_open': {
        estado: 'en_chat',
        created_at: new Date(now - 200 * HOUR_MS).toISOString(),
      },
      'seguridad_pin_recuperacion/pin_fresh': {
        estado: 'cerrado_admin',
        resolved_at_ms: now - 6 * HOUR_MS,
      },
      'apelaciones_moderacion/ap_pending': {
        estado: 'pending',
        created_at: new Date(now - 200 * HOUR_MS).toISOString(),
      },
      'solicitudes_cuentas/sc_pending': {
        estado: 'pendiente',
        created_at: new Date(now - 200 * HOUR_MS).toISOString(),
      },
    },
    now
  );

  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deleted.securityRequests, 0);
  assert.equal(fake.has('seguridad_pin_recuperacion/pin_open'), true);
  assert.equal(fake.has('seguridad_pin_recuperacion/pin_fresh'), true);
  assert.equal(fake.has('apelaciones_moderacion/ap_pending'), true);
  assert.equal(fake.has('solicitudes_cuentas/sc_pending'), true);
});

// ---------------------------------------------------------------------------
// 7. Reapertura de ticket/solicitud cancela limpieza y reinicia el reloj
// ---------------------------------------------------------------------------
test('7. reabrir ticket o solicitud PIN limpia resolved_at y cancela el borrado; re-resolver reinicia 12h', async () => {
  const t0 = Date.parse('2026-12-28T00:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'tickets_soporte/tk_reopen': {
        estado: 'resuelto',
        resolved_at_ms: t0 - 11 * HOUR_MS,
      },
      'seguridad_pin_recuperacion/pin_reopen': {
        estado: 'cerrado_admin',
        resolved_at_ms: t0 - 11 * HOUR_MS,
      },
    },
    t0
  );

  // Reopen both
  const tkOpen = await executeServerUpdateTicketStatus(fake.db, {
    ticketId: 'tk_reopen',
    status: 'en_proceso',
    actorUid: 'admin_1',
    actorName: 'admin',
    nowMs: t0,
  });
  assert.equal(tkOpen.resolvedAtMs, null);
  assert.equal(resolveServerResolvedAtMs(fake.get('tickets_soporte/tk_reopen')!), null);

  const pinOpen = await executeServerUpdatePinRecoveryStatus(fake.db, {
    requestId: 'pin_reopen',
    status: 'en_chat',
    actorUid: 'admin_1',
    actorName: 'admin',
    nowMs: t0,
  });
  assert.equal(pinOpen.resolvedAtMs, null);
  assert.equal(resolveServerResolvedAtMs(fake.get('seguridad_pin_recuperacion/pin_reopen')!), null);

  // Run cleanup 5h later: original 11h would have expired, but reopen canceled deletion
  const t1 = t0 + 5 * HOUR_MS;
  const r1 = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: t1 });
  assert.equal(r1.deletedTotal, 0);
  assert.equal(fake.has('tickets_soporte/tk_reopen'), true);
  assert.equal(fake.has('seguridad_pin_recuperacion/pin_reopen'), true);

  // Re-resolve at t1: starts a fresh 12h timer
  fake.setNowMs(t1);
  await executeServerUpdateTicketStatus(fake.db, {
    ticketId: 'tk_reopen',
    status: 'resuelto',
    actorUid: 'admin_1',
    actorName: 'admin',
    nowMs: t1,
  });
  await executeServerUpdatePinRecoveryStatus(fake.db, {
    requestId: 'pin_reopen',
    status: 'verificado_cerrado',
    actorUid: 'admin_1',
    actorName: 'admin',
    nowMs: t1,
  });

  // At t1 + 10h: still kept
  const r2 = await runAutoCleanup(fake.db, {
    dryRun: false,
    actorUid: 'test',
    nowMs: t1 + 10 * HOUR_MS,
  });
  assert.equal(r2.deletedTotal, 0);

  // At t1 + 13h: now purged
  const r3 = await runAutoCleanup(fake.db, {
    dryRun: false,
    actorUid: 'test',
    nowMs: t1 + 13 * HOUR_MS,
  });
  assert.equal(r3.deleted.supportTickets, 1);
  assert.equal(r3.deleted.securityRequests, 1);
});

// ---------------------------------------------------------------------------
// 8. Respeto por desactivación global e individual de categorías
// ---------------------------------------------------------------------------
test('8. respeta globalEnabled=false y desactivación individual por categoría', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'preguntas_ia_alexpress/ai_1': { estado: 'respondida', created_at: new Date(now - 99 * HOUR_MS).toISOString() },
      'tickets_soporte/tk_1': { estado: 'resuelto', resolved_at_ms: now - 99 * HOUR_MS },
      'apelaciones_moderacion/ap_1': { estado: 'rejected', resolved_at_ms: now - 99 * HOUR_MS },
    },
    now
  );

  // Global off
  await updateAutoCleanupConfig(fake.db, {
    globalEnabled: false,
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
    nowMs: now,
  });
  const rGlobalOff = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(rGlobalOff.skippedGlobalDisabled, true);
  assert.equal(rGlobalOff.deletedTotal, 0);

  // Global on, only supportTickets enabled
  await updateAutoCleanupConfig(fake.db, {
    globalEnabled: true,
    categories: {
      aiConversations: { enabled: false },
      supportTickets: { enabled: true },
      securityRequests: { enabled: false },
    },
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
    nowMs: now,
  });
  const rPartial = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(rPartial.deleted.aiConversations, 0);
  assert.equal(rPartial.deleted.supportTickets, 1);
  assert.equal(rPartial.deleted.securityRequests, 0);
  assert.equal(fake.has('preguntas_ia_alexpress/ai_1'), true);
  assert.equal(fake.has('tickets_soporte/tk_1'), false);
  assert.equal(fake.has('apelaciones_moderacion/ap_1'), true);
});

// ---------------------------------------------------------------------------
// 9. Respeto por cambios administrativos de retención (horas personalizadas)
// ---------------------------------------------------------------------------
test('9. respeta horas personalizadas de retención y valida rango 1-720h', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'preguntas_ia_alexpress/ai_30h': { estado: 'respondida', created_at: new Date(now - 30 * HOUR_MS).toISOString() },
      'tickets_soporte/tk_5h': { estado: 'resuelto', resolved_at_ms: now - 5 * HOUR_MS },
      'tickets_soporte/tk_7h': { estado: 'resuelto', resolved_at_ms: now - 7 * HOUR_MS },
      'apelaciones_moderacion/ap_3h': { estado: 'approved', resolved_at_ms: now - 3 * HOUR_MS },
    },
    now
  );

  // Reject invalid retention hours
  await assert.rejects(
    () =>
      updateAutoCleanupConfig(fake.db, {
        categories: { aiConversations: { retentionHours: 0 } },
        actorUid: 'sa_1',
        actorEmail: 'carlosescalonash@gmail.com',
        actorRole: 'super_admin',
        nowMs: now,
      }),
    /entre 1 y 720/i
  );

  await updateAutoCleanupConfig(fake.db, {
    categories: {
      aiConversations: { enabled: true, retentionHours: 48 },
      supportTickets: { enabled: true, retentionHours: 6 },
      securityRequests: { enabled: true, retentionHours: 2 },
    },
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
    nowMs: now,
  });

  const cfg = await getAutoCleanupConfig(fake.db);
  assert.equal(cfg.categories.aiConversations.retentionHours, 48);
  assert.equal(cfg.categories.supportTickets.retentionHours, 6);
  assert.equal(cfg.categories.securityRequests.retentionHours, 2);

  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deleted.aiConversations, 0); // 30h < 48h
  assert.equal(res.deleted.supportTickets, 1); // 7h > 6h; 5h kept
  assert.equal(res.deleted.securityRequests, 1); // 3h > 2h
  assert.equal(fake.has('preguntas_ia_alexpress/ai_30h'), true);
  assert.equal(fake.has('tickets_soporte/tk_5h'), true);
  assert.equal(fake.has('tickets_soporte/tk_7h'), false);
  assert.equal(fake.has('apelaciones_moderacion/ap_3h'), false);
  assert.equal(fake.countPrefix('audit_logs/') >= 1, true);
});

// ---------------------------------------------------------------------------
// 10. Imposibilidad de modificar configuración de limpieza por usuarios no autorizados
// ---------------------------------------------------------------------------
test('10. bloquea modificación cliente de limpieza_automatica y exige RBAC en rutas backend', () => {
  const rules = readText('firestore.rules');
  const consoleTxt = readText('console.txt');
  const routes = readText('server/platformAdminRoutes.ts');

  assert.equal(rules, consoleTxt, 'firestore.rules y console.txt deben ser idénticos');

  // limpieza_automatica must NOT appear in client allow write/update/create list
  const configBlockMatch = rules.match(
    /match \/configuracion_alexpress\/\{configId\}\s*\{[\s\S]*?\n    \}/
  );
  assert.ok(configBlockMatch, 'Debe existir bloque configuracion_alexpress/{configId}');
  assert.equal(
    configBlockMatch[0].includes("'limpieza_automatica'"),
    false,
    'limpieza_automatica no debe ser escribible ni legible públicamente desde cliente'
  );

  // Run logs strictly read-only for admins, denied client write
  assert.match(
    rules,
    /match \/limpieza_automatica_ejecuciones\/\{runId\}\s*\{[\s\S]*?allow create, update, delete: if false;/
  );

  // Backend enforces requireAuthenticatedAdmin + resolveConfigModifyPermission
  assert.match(
    routes,
    /app\.put\('\/api\/admin\/auto-cleanup\/config',\s*requireAuthenticatedAdmin/
  );
  assert.match(routes, /resolveConfigModifyPermission\(db,\s*req\)/);
  assert.match(routes, /permisos_config_plataforma === true/);
});

// ---------------------------------------------------------------------------
// 11. Imposibilidad de modificar RIF de plataforma por usuarios no autorizados
// ---------------------------------------------------------------------------
test('11. bloquea modificación cliente de plataforma_legal y su historial de versiones', () => {
  const rules = readText('firestore.rules');
  const routes = readText('server/platformAdminRoutes.ts');

  const configBlockMatch = rules.match(
    /match \/configuracion_alexpress\/\{configId\}\s*\{[\s\S]*?\n    \}/
  );
  assert.ok(configBlockMatch);

  // Public get is allowed for plataforma_legal, but client write/create/update/delete MUST exclude it
  assert.match(configBlockMatch[0], /allow get:[\s\S]*?'plataforma_legal'/);
  const writeMatch = configBlockMatch[0].match(/allow (?:create, update|write):[\s\S]*?;/);
  assert.ok(writeMatch, 'Debe existir regla de escritura en configuracion_alexpress');
  assert.equal(
    writeMatch[0].includes("'plataforma_legal'"),
    false,
    'plataforma_legal no debe permitir escritura directa desde cliente'
  );

  // Immutable versions subcollection
  assert.match(
    rules,
    /match \/versiones\/\{versionId\}\s*\{[\s\S]*?allow get, list: if configId == 'plataforma_legal' && isAdmin\(\);[\s\S]*?allow create, update, delete: if false;/
  );

  // Backend route enforces auth + explicit permission
  assert.match(
    routes,
    /app\.put\('\/api\/admin\/platform-legal\/rif',\s*requireAuthenticatedAdmin/
  );
});

// ---------------------------------------------------------------------------
// 12. Actualización sincronizada del RIF en los tres documentos legales
// ---------------------------------------------------------------------------
test('12. RIF centralizado se propaga a Términos, Política de Cookies y Política de Privacidad', () => {
  const rif = makeValidRif('J', '40123456');

  // Empty state: neutral pending notice, never invents a RIF
  const emptyText = formatPlatformFiscalIdentification({
    platformRif: '',
    platformVersion: 'V1.0',
    seniatVerified: false,
    rifUpdatedAt: null,
  });
  assert.match(emptyText, /pendientes de actualización/i);
  assert.equal(/J-\d{8}-\d/.test(emptyText), false);

  // Updated state: displays exact RIF + explicit non-SENIAT note
  const updatedText = formatPlatformFiscalIdentification({
    platformRif: rif,
    platformVersion: 'V1.1',
    seniatVerified: false,
    rifUpdatedAt: '2026-12-28T12:00:00.000Z',
  });
  assert.ok(updatedText.includes(rif));
  assert.match(updatedText, /no implica certificación automática ante el SENIAT/i);
  assert.equal(
    formatPlatformVersionBadge({
      platformRif: rif,
      platformVersion: 'V1.1',
      seniatVerified: false,
      rifUpdatedAt: null,
    }),
    'V1.1'
  );

  // All three documents in TermsModal + CookieConsent consume the shared real-time helper
  const termsModal = readText('src/components/TermsModal.tsx');
  const cookieConsent = readText('src/components/CookieConsent.tsx');
  const platformLegalClient = readText('src/lib/platformLegal.ts');

  assert.match(platformLegalClient, /onSnapshot\(\s*doc\(db,\s*'configuracion_alexpress',\s*'plataforma_legal'\)/);
  assert.match(termsModal, /export const TermsDocument/);
  assert.match(termsModal, /export const CookiePolicyDocument/);
  assert.match(termsModal, /export const PrivacyPolicyDocument/);
  const liveHookMatches = termsModal.match(/usePlatformLegalConfig\(\)/g) || [];
  assert.ok(
    liveHookMatches.length >= 3,
    'Los tres documentos legales deben consumir usePlatformLegalConfig()'
  );
  assert.match(cookieConsent, /formatPlatformFiscalIdentification/);
  assert.match(cookieConsent, /formatPlatformVersionBadge/);
});

// ---------------------------------------------------------------------------
// 13. Versionado controlado (V1.0 -> V1.1 -> sin duplicar -> V1.2 -> V1.3)
// ---------------------------------------------------------------------------
test('13. versionado controlado V1.0 -> V1.1 -> sin duplicado -> V1.2 -> limpiar V1.3 con historial inmutable', async () => {
  const t0 = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore({}, t0);
  const rif1 = makeValidRif('J', '12345678');
  const rif2 = makeValidRif('J', '87654321');
  const badRif = `J-12345678-${(computeSeniatCheckDigit('J', '12345678') + 1) % 10}`;

  assert.equal(bumpMinorVersion('V1.0'), 'V1.1');
  assert.equal(bumpMinorVersion('V1.9'), 'V1.10');

  // Client validator accepts valid RIF & rejects bad Modulo-11
  assert.equal(validateVenezuelanRifClient(rif1).valid, true);
  assert.equal(validateVenezuelanRifClient(badRif).valid, false);

  // Initial state is V1.0 with empty RIF (never invented)
  const initial = await getPlatformLegalState(fake.db);
  assert.equal(initial.platformRif, '');
  assert.equal(initial.platformVersion, 'V1.0');
  assert.equal(initial.seniatVerified, false);

  // Reject invalid Modulo-11 RIF on backend
  await assert.rejects(() =>
    updatePlatformRifTransaction(fake.db, {
      rif: badRif,
      actorUid: 'sa_1',
      actorEmail: 'carlosescalonash@gmail.com',
      actorRole: 'super_admin',
      nowMs: t0,
    })
  );

  // First valid save -> V1.1 (also seeds V1.0 into immutable history)
  const s1 = await updatePlatformRifTransaction(fake.db, {
    rif: rif1.toLowerCase().replace(/-/g, ''),
    reason: 'Registro inicial',
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
    nowMs: t0 + 1000,
  });
  assert.equal(s1.unchanged, false);
  assert.equal(s1.versionCreated, 'V1.1');
  assert.equal(s1.state.platformRif, rif1);
  assert.equal(s1.state.platformVersion, 'V1.1');
  assert.equal(s1.state.seniatVerified, false);

  // Saving exact same normalized RIF -> NO version bump
  const sDup = await updatePlatformRifTransaction(fake.db, {
    rif: rif1,
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
    nowMs: t0 + 2000,
  });
  assert.equal(sDup.unchanged, true);
  assert.equal(sDup.state.platformVersion, 'V1.1');

  // Changing to a second valid RIF -> V1.2
  const s2 = await updatePlatformRifTransaction(fake.db, {
    rif: rif2,
    reason: 'Cambio fiscal',
    actorUid: 'sa_2',
    actorEmail: 'strangeworldsh@gmail.com',
    actorRole: 'super_admin',
    nowMs: t0 + 3000,
  });
  assert.equal(s2.unchanged, false);
  assert.equal(s2.versionCreated, 'V1.2');
  assert.equal(s2.state.platformRif, rif2);

  // Clearing RIF -> V1.3
  const s3 = await updatePlatformRifTransaction(fake.db, {
    rif: '',
    reason: 'Retiro temporal',
    actorUid: 'sa_2',
    actorEmail: 'strangeworldsh@gmail.com',
    actorRole: 'super_admin',
    nowMs: t0 + 4000,
  });
  assert.equal(s3.unchanged, false);
  assert.equal(s3.versionCreated, 'V1.3');
  assert.equal(s3.state.platformRif, '');

  const overview = await getPlatformLegalOverview(fake.db);
  const versions = overview.versions.map((v) => v.version).sort();
  assert.deepEqual(versions, ['V1.0', 'V1.1', 'V1.2', 'V1.3']);
  assert.equal(fake.countPrefix('audit_logs/'), 3);
  assert.equal(
    fake.has(`${PLATFORM_LEGAL_CONFIG.COLLECTION}/${PLATFORM_LEGAL_CONFIG.DOC_ID}`),
    true
  );
});

// ---------------------------------------------------------------------------
// 14. Colecciones protegidas nunca se eliminan aunque superen 30 días
// ---------------------------------------------------------------------------
test('14. colecciones protegidas jamás se eliminan aunque tengan más de 30 días', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const oldIso = new Date(now - 90 * 24 * HOUR_MS).toISOString();

  const protectedDocs: Record<string, DocMap> = {
    'compras_generales/cg_1': { created_at: oldIso },
    'subpedidos_alexpress/sp_1': { created_at: oldIso },
    'pedidos_alexpress/ped_1': { created_at: oldIso },
    'reembolsos_alexpress/ref_1': { estado: 'completado', created_at: oldIso },
    'liquidaciones_tiendas/liq_1': { created_at: oldIso },
    'evidencias_entrega/ev_1': { created_at: oldIso },
    'registros_contables/rc_1': { created_at: oldIso },
    'audit_logs/al_1': { created_at: oldIso },
    'sanciones_mensajeria_historial/sh_1': { created_at: oldIso },
    'identificadores_compradores/id_1': { created_at: oldIso },
    'biometria_verificaciones/bio_1': { created_at: oldIso },
    'compradores_alexpress/buy_1': { created_at: oldIso },
    'comercios_alexpress/mer_1': { created_at: oldIso },
    'configuracion_alexpress/plataforma_legal': { platform_version: 'V1.0', created_at: oldIso },
    'alertas_antifraude/af_1': { created_at: oldIso },
  };

  for (const col of Object.keys(protectedDocs).map((p) => p.split('/')[0])) {
    assert.equal(
      isCollectionProtectedFromAutoCleanup(col),
      true,
      `La colección ${col} debe estar en la lista de protección`
    );
  }
  assert.ok(PROTECTED_COLLECTIONS_ALLOWLIST_CHECK.length >= 15);

  const fake = createFakeFirestore(protectedDocs, now);
  const res = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'test', nowMs: now });
  assert.equal(res.deletedTotal, 0);
  assert.equal(res.errorCount, 0);

  for (const docPath of Object.keys(protectedDocs)) {
    assert.equal(fake.has(docPath), true, `Documento protegido eliminado: ${docPath}`);
  }
});

// ---------------------------------------------------------------------------
// 15. Idempotencia ante ejecuciones repetidas
// ---------------------------------------------------------------------------
test('15. ejecuciones repetidas de limpieza automática son idempotentes y sin errores', async () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const fake = createFakeFirestore(
    {
      'preguntas_ia_alexpress/ai_x': { estado: 'respondida', created_at: new Date(now - 30 * HOUR_MS).toISOString() },
      'tickets_soporte/tk_x': { estado: 'resuelto', resolved_at_ms: now - 20 * HOUR_MS },
      'seguridad_pin_recuperacion/pin_x': { estado: 'cerrado_admin', resolved_at_ms: now - 20 * HOUR_MS },
    },
    now
  );

  // Confirm defaults match specification
  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.globalEnabled, true);
  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.categories.aiConversations.retentionHours, 24);
  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportTickets.retentionHours, 12);
  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.categories.securityRequests.retentionHours, 12);

  const first = await runAutoCleanup(fake.db, { dryRun: false, actorUid: 'scheduler', nowMs: now });
  assert.equal(first.deletedTotal, 3);
  assert.equal(first.errorCount, 0);

  const second = await runAutoCleanup(fake.db, {
    dryRun: false,
    actorUid: 'scheduler',
    nowMs: now + 60 * 1000,
  });
  assert.equal(second.deletedTotal, 0);
  assert.equal(second.errorCount, 0);
  assert.equal(second.skippedDueToLock, false);

  // Run logs persisted cleanly for both passes
  assert.equal(fake.countPrefix(`${AUTO_CLEANUP_COLLECTIONS.RUN_LOGS}/`), 2);
});
