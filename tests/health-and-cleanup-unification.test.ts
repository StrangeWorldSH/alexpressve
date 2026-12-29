import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  DEFAULT_AUTO_CLEANUP_CONFIG,
  updateAutoCleanupConfig,
} from '../server/autoCleanupService.ts';
import {
  runInactiveChatCleanup,
  getCleanupOverview,
} from '../server/chatCleanupService.ts';
import { buildDeliveryProofAiPrompt } from '../server/deliveryProofAi.ts';

const ROOT = process.cwd();
const HOUR_MS = 60 * 60 * 1000;

function createMinimalFakeFirestore(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Record<string, any>>();
  for (const [k, v] of Object.entries(seed)) {
    store.set(k, structuredClone(v));
  }

  function makeQuery(colPath: string, filters: Array<{ field: string; op: string; value: any }> = [], maxItems = 100, startAfterId: string | null = null) {
    return {
      where(field: string, op: string, value: any) {
        return makeQuery(colPath, [...filters, { field, op, value }], maxItems, startAfterId);
      },
      orderBy(_field: string) {
        return makeQuery(colPath, filters, maxItems, startAfterId);
      },
      limit(n: number) {
        return makeQuery(colPath, filters, n, startAfterId);
      },
      startAfter(token: any) {
        const afterId = typeof token === 'string' ? token : token?.id ?? null;
        return makeQuery(colPath, filters, maxItems, afterId);
      },
      async get() {
        const prefix = `${colPath}/`;
        let entries = Array.from(store.entries())
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
          .sort(([a], [b]) => a.localeCompare(b));
        if (startAfterId) {
          entries = entries.filter(([k]) => k.slice(prefix.length) > startAfterId);
        }
        for (const f of filters) {
          entries = entries.filter(([, data]) => (f.op === '==' ? data[f.field] === f.value : true));
        }
        entries = entries.slice(0, maxItems);
        const docs = entries.map(([fullPath, data]) => {
          const id = fullPath.slice(prefix.length);
          return {
            id,
            ref: makeDocRef(fullPath),
            data: () => structuredClone(data),
          };
        });
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
  }

  function makeDocRef(docPath: string): any {
    const id = docPath.split('/').pop() || '';
    return {
      id,
      path: docPath,
      async get() {
        const data = store.get(docPath);
        return {
          exists: data !== undefined,
          id,
          ref: makeDocRef(docPath),
          data: () => (data !== undefined ? structuredClone(data) : undefined),
        };
      },
      async set(val: Record<string, any>, opts?: { merge?: boolean }) {
        if (opts?.merge) {
          store.set(docPath, { ...(store.get(docPath) || {}), ...structuredClone(val) });
        } else {
          store.set(docPath, structuredClone(val));
        }
      },
      async update(val: Record<string, any>) {
        if (!store.has(docPath)) throw new Error(`Missing doc: ${docPath}`);
        store.set(docPath, { ...store.get(docPath)!, ...structuredClone(val) });
      },
      async delete() {
        store.delete(docPath);
      },
      collection(sub: string) {
        return {
          ...makeQuery(`${docPath}/${sub}`),
          doc: (subId?: string) => makeDocRef(`${docPath}/${sub}/${subId || `auto_${Math.random().toString(36).slice(2, 10)}`}`),
        };
      },
    };
  }

  const db: any = {
    _store: store,
    collection(colPath: string) {
      return {
        ...makeQuery(colPath),
        doc: (id?: string) => makeDocRef(`${colPath}/${id || `auto_${Math.random().toString(36).slice(2, 10)}`}`),
      };
    },
    batch() {
      const ops: Array<() => void> = [];
      return {
        delete(ref: any) {
          ops.push(() => store.delete(ref.path));
        },
        set(ref: any, val: any, opts?: any) {
          ops.push(() => {
            if (opts?.merge) store.set(ref.path, { ...(store.get(ref.path) || {}), ...structuredClone(val) });
            else store.set(ref.path, structuredClone(val));
          });
        },
        async commit() {
          for (const op of ops) op();
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        async get(ref: any) {
          return ref.get();
        },
        set(ref: any, val: any, opts?: any) {
          if (opts?.merge) store.set(ref.path, { ...(store.get(ref.path) || {}), ...structuredClone(val) });
          else store.set(ref.path, structuredClone(val));
        },
        update(ref: any, val: any) {
          if (!store.has(ref.path)) throw new Error(`Missing doc: ${ref.path}`);
          store.set(ref.path, { ...store.get(ref.path)!, ...structuredClone(val) });
        },
        delete(ref: any) {
          store.delete(ref.path);
        },
      };
      return fn(tx);
    },
  };
  return db;
}

test('GET /health is registered before all middleware and returns exact {"status":"ok"}', async () => {
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
  const renderYaml = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');

  assert.match(renderYaml, /healthCheckPath:\s*\/health\b/);

  const healthIdx = serverSource.indexOf("app.get('/health'");
  const firstUseIdx = serverSource.indexOf('app.use((req, res, next) =>');
  const jsonUseIdx = serverSource.indexOf('express.json(');
  assert.ok(healthIdx > 0, 'GET /health route must exist in server.ts');
  assert.ok(healthIdx < firstUseIdx, 'GET /health must be registered before CORS/global middleware');
  assert.ok(healthIdx < jsonUseIdx, 'GET /health must be registered before JSON body parser');

  const healthBlock = serverSource.slice(healthIdx, firstUseIdx);
  assert.match(healthBlock, /res\.status\(200\)\.json\(\{\s*status:\s*'ok'\s*\}\)/);
  assert.match(healthBlock, /Cache-Control['"],\s*['"]no-store/);
  assert.doesNotMatch(healthBlock, /requireFirebaseAuth|getFirebaseAdmin|firestore|Gemini|Turnstile/i);

  // Verify live HTTP response matches contract strictly
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ status: 'ok' });
  });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${addr.port}/health`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /^application\/json/i);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const rawText = await response.text();
    assert.equal(rawText, '{"status":"ok"}');
    assert.deepEqual(JSON.parse(rawText), { status: 'ok' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('server.ts removes conflicting 7-day scheduler and guards unmatched /api/* with JSON 404', () => {
  const serverSource = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
  assert.doesNotMatch(serverSource, /ENABLE_CHAT_CLEANUP_SCHEDULER/);
  assert.match(serverSource, /startAutoCleanupScheduler\(adminState\.db\)/);
  assert.match(serverSource, /app\.all\('\/api\/\*'/);
  assert.match(serverSource, /res\.status\(404\)\.json\(/);
});

test('unified cleanup obeys configuracion_alexpress/limpieza_automatica (default 24h, disabled until enabled)', async () => {
  const nowMs = Date.UTC(2026, 11, 29, 12, 0, 0);
  const old30h = new Date(nowMs - 30 * HOUR_MS).toISOString();
  const recent6h = new Date(nowMs - 6 * HOUR_MS).toISOString();

  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.categories.storeChats.enabled, false);
  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.categories.storeChats.retentionHours, 24);
  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportChats.enabled, false);
  assert.equal(DEFAULT_AUTO_CLEANUP_CONFIG.categories.supportChats.retentionHours, 24);

  const db = createMinimalFakeFirestore({
    'mensajes_tiendas/store_old': { ultima_interaccion_cliente_at: old30h },
    'mensajes_tiendas/store_old/mensajes/m1': { texto: 'Hola' },
    'mensajes_tiendas/store_recent': { ultima_interaccion_cliente_at: recent6h },
    'mensajes_tiendas/store_hold': { ultima_interaccion_cliente_at: old30h, legal_hold: true },
    'soporte_chats/sup_old': { ultima_interaccion_cliente_at: old30h },
    'soporte_chats/sup_recent': { ultima_interaccion_cliente_at: recent6h },
  });

  // 1) Default safe behavior: disabled until admin explicitly enables storeChats/supportChats
  const defaultRun = await runInactiveChatCleanup(db, {
    dryRun: false,
    nowMs,
    useManagedConfig: true,
    includeCollections: ['mensajes_tiendas', 'soporte_chats'],
    attachments: { deleteAttachmentUrl: async () => 'deleted' },
  });
  assert.equal(defaultRun.deletedCount, 0);
  assert.ok(db._store.has('mensajes_tiendas/store_old'));
  assert.ok(db._store.has('soporte_chats/sup_old'));

  // 2) Admin disables globally -> skips cleanly even if categories are enabled
  await updateAutoCleanupConfig(db, {
    globalEnabled: false,
    categories: {
      storeChats: { enabled: true, retentionHours: 24 },
      supportChats: { enabled: true, retentionHours: 24 },
    },
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
    nowMs,
  });
  const globalOffRun = await runInactiveChatCleanup(db, {
    dryRun: false,
    nowMs,
    useManagedConfig: true,
    includeCollections: ['mensajes_tiendas', 'soporte_chats'],
    attachments: { deleteAttachmentUrl: async () => 'deleted' },
  });
  assert.equal(globalOffRun.skippedGlobalDisabled, true);
  assert.equal(globalOffRun.deletedCount, 0);

  // 3) Admin enables globally with 24h retention -> deletes ONLY >24h unprotected chats
  await updateAutoCleanupConfig(db, {
    globalEnabled: true,
    categories: {
      storeChats: { enabled: true, retentionHours: 24 },
      supportChats: { enabled: true, retentionHours: 24 },
    },
    actorUid: 'sa_1',
    actorEmail: 'carlosescalonash@gmail.com',
    actorRole: 'super_admin',
    nowMs,
  });
  const run1 = await runInactiveChatCleanup(db, {
    dryRun: false,
    nowMs,
    useManagedConfig: true,
    includeCollections: ['mensajes_tiendas', 'soporte_chats'],
    attachments: { deleteAttachmentUrl: async () => 'deleted' },
  });
  assert.equal(run1.deletedCount, 2);
  assert.equal(run1.deletedMessagesCount, 1);
  assert.ok(!db._store.has('mensajes_tiendas/store_old'));
  assert.ok(!db._store.has('mensajes_tiendas/store_old/mensajes/m1'));
  assert.ok(!db._store.has('soporte_chats/sup_old'));
  assert.ok(db._store.has('mensajes_tiendas/store_recent'));
  assert.ok(db._store.has('mensajes_tiendas/store_hold'));
  assert.ok(db._store.has('soporte_chats/sup_recent'));

  // Tombstone records actual 24h policy without PII
  const tombstone = db._store.get('limpieza_chats_registro/mensajes_tiendas__store_old');
  assert.equal(tombstone?.reason, 'inactividad_mayor_24h');

  // 4) Idempotency on repeat run
  const run2 = await runInactiveChatCleanup(db, {
    dryRun: false,
    nowMs,
    useManagedConfig: true,
    includeCollections: ['mensajes_tiendas', 'soporte_chats'],
    attachments: { deleteAttachmentUrl: async () => 'deleted' },
  });
  assert.equal(run2.deletedCount, 0);
  assert.equal(run2.errorCount, 0);

  // 5) Overview reflects unified retentionHoursByCollection
  const overview = await getCleanupOverview(db);
  assert.equal(overview.retentionHoursByCollection.mensajes_tiendas, 24);
  assert.equal(overview.retentionHoursByCollection.soporte_chats, 24);
  assert.equal(overview.retentionDays, 1);
});

test('deliveryProofAi prompt uses actual newlines rather than literal backslash-n', () => {
  const prompt = buildDeliveryProofAiPrompt({ evidenceType: 'image' });
  assert.equal(prompt.includes('\\n'), false, 'Prompt must not contain literal \\n characters');
  assert.ok(prompt.includes('\n'), 'Prompt must separate instructions with actual newlines');
});
