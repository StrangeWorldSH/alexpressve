/**
 * Safe attachment cleanup for inactive chat/support conversations.
 *
 * Storage hierarchy:
 *   1) Cloudinary (primary storage for AlExpressVE media)
 *   2) Firebase Storage (alternative storage for support/ticket attachments)
 *
 * Safety invariants:
 *   - NEVER delete any file unless its provider URL & path explicitly belong to a
 *     chat/support folder (never products, receipts, KYC, delivery proofs, logos, etc.).
 *   - NEVER delete a file if any reference check finds it in products, orders,
 *     delivery proofs, refunds, or if ownership/reference check cannot be verified.
 *   - NEVER fabricate success when server credentials are missing — record in
 *     `limpieza_archivos_pendientes` for safe idempotent retry.
 */

import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import type { CleanupAttachmentHandler, CleanupCollectionKind } from './chatCleanupService.ts';

export const PENDING_ATTACHMENTS_COLLECTION = 'limpieza_archivos_pendientes';
export const MAX_ATTACHMENT_CLEANUP_ATTEMPTS = 5;
const RETRY_BASE_BACKOFF_MS = 6 * 60 * 60 * 1000; // 6 hours

export type AttachmentProvider = 'cloudinary' | 'firebase_storage' | 'unknown';

export interface ParsedAttachment {
  provider: AttachmentProvider;
  url: string;
  cloudName?: string;
  resourceType?: 'image' | 'video' | 'raw';
  publicId?: string;
  bucket?: string;
  objectPath?: string;
  exclusiveChatPath: boolean;
  rejectReason?: string;
}

export type AttachmentDeletionResult =
  | 'deleted'
  | 'deferred_external'
  | 'skipped_shared'
  | 'skipped_unowned'
  | 'skipped';

const ALLOWED_CHAT_FOLDER_SEGMENTS = [
  'chat',
  'chats',
  'mensajes',
  'mensajes_tiendas',
  'soporte',
  'soporte_chats',
  'tickets',
  'tickets_soporte',
  'support',
  'alexpress_chat',
  'alexpress_soporte',
  'alexpress_tickets',
];

const FORBIDDEN_SHARED_FOLDER_SEGMENTS = [
  'productos',
  'products',
  'comprobantes',
  'receipts',
  'pagos',
  'kyc',
  'biometria',
  'identidad',
  'entregas',
  'evidencias',
  'rifas',
  'logos',
  'banners',
  'perfiles',
  'avatars',
  'tiendas',
  'comercios',
];

function isPathExclusiveToChat(rawPath: string): { ok: boolean; reason?: string } {
  const clean = decodeURIComponentSafe(rawPath)
    .replace(/^\/+/, '')
    .replace(/\\/g, '/')
    .toLowerCase();

  if (!clean || clean.includes('..') || clean.includes('\0')) {
    return { ok: false, reason: 'invalid_path' };
  }

  const segments = clean.split('/').filter(Boolean);
  if (segments.length < 2) {
    // Must live inside an explicit subfolder, never at bucket/cloud root
    return { ok: false, reason: 'root_level_asset' };
  }

  for (const seg of segments) {
    if (FORBIDDEN_SHARED_FOLDER_SEGMENTS.some((f) => seg === f || seg.startsWith(`${f}_`) || seg.startsWith(`${f}-`))) {
      return { ok: false, reason: `forbidden_folder_${seg}` };
    }
  }

  const firstFew = segments.slice(0, Math.min(3, segments.length - 1));
  const matchesAllowed = firstFew.some((seg) =>
    ALLOWED_CHAT_FOLDER_SEGMENTS.some((a) => seg === a || seg.startsWith(`${a}_`) || seg.startsWith(`${a}-`))
  );
  if (!matchesAllowed) {
    return { ok: false, reason: 'non_chat_folder' };
  }

  return { ok: true };
}

function decodeURIComponentSafe(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function hashAttachmentKey(url: string): string {
  return crypto.createHash('sha256').update(url.trim()).digest('hex').slice(0, 32);
}

/**
 * Parse a Cloudinary or Firebase Storage attachment URL and check whether its
 * path belongs exclusively to chat/support folders.
 */
export function parseAndVerifyAttachmentUrl(
  rawUrl: string,
  expectedCloudName?: string,
  expectedBucket?: string
): ParsedAttachment {
  const urlStr = String(rawUrl || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { provider: 'unknown', url: urlStr, exclusiveChatPath: false, rejectReason: 'invalid_url' };
  }

  if (parsed.protocol !== 'https:') {
    return { provider: 'unknown', url: urlStr, exclusiveChatPath: false, rejectReason: 'non_https' };
  }

  const host = parsed.hostname.toLowerCase();

  // 1) Cloudinary (primary)
  if (host === 'res.cloudinary.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    // Expected: /<cloudName>/<resourceType>/upload/(v1234/)?<publicId>.<ext>
    if (parts.length < 4 || parts[2] !== 'upload') {
      return { provider: 'cloudinary', url: urlStr, exclusiveChatPath: false, rejectReason: 'unrecognized_cloudinary_url' };
    }
    const cloudName = parts[0];
    if (expectedCloudName && cloudName.toLowerCase() !== expectedCloudName.toLowerCase()) {
      return { provider: 'cloudinary', url: urlStr, cloudName, exclusiveChatPath: false, rejectReason: 'foreign_cloudinary_account' };
    }
    const rType = parts[1] === 'video' ? 'video' : parts[1] === 'raw' ? 'raw' : 'image';
    let idx = 3;
    // Skip transformations before version marker if present (conservatively reject transformed-only unknown paths)
    while (idx < parts.length && !/^v\d+$/.test(parts[idx]) && parts[idx].includes(',')) {
      idx += 1;
    }
    if (idx < parts.length && /^v\d+$/.test(parts[idx])) {
      idx += 1;
    }
    const publicPathWithExt = parts.slice(idx).join('/');
    const publicId = rType === 'raw' ? publicPathWithExt : publicPathWithExt.replace(/\.[a-z0-9]{2,5}$/i, '');
    const check = isPathExclusiveToChat(publicId);
    return {
      provider: 'cloudinary',
      url: urlStr,
      cloudName,
      resourceType: rType,
      publicId,
      exclusiveChatPath: check.ok,
      ...(check.ok ? {} : { rejectReason: check.reason }),
    };
  }

  // 2) Firebase Storage (alternative)
  if (host === 'firebasestorage.googleapis.com') {
    // Expected: /v0/b/<bucket>/o/<encodedPath>
    const m = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (!m) {
      return { provider: 'firebase_storage', url: urlStr, exclusiveChatPath: false, rejectReason: 'unrecognized_storage_url' };
    }
    const bucket = decodeURIComponentSafe(m[1]);
    const objectPath = decodeURIComponentSafe(m[2]);
    if (expectedBucket && bucket.toLowerCase() !== expectedBucket.toLowerCase()) {
      return { provider: 'firebase_storage', url: urlStr, bucket, objectPath, exclusiveChatPath: false, rejectReason: 'foreign_storage_bucket' };
    }
    const check = isPathExclusiveToChat(objectPath);
    return {
      provider: 'firebase_storage',
      url: urlStr,
      bucket,
      objectPath,
      exclusiveChatPath: check.ok,
      ...(check.ok ? {} : { rejectReason: check.reason }),
    };
  }

  if (/^[a-z0-9-]+\.firebasestorage\.app$/i.test(host)) {
    const bucket = host;
    const objectPath = decodeURIComponentSafe(parsed.pathname.replace(/^\/+/, ''));
    if (expectedBucket && bucket.toLowerCase() !== expectedBucket.toLowerCase()) {
      return { provider: 'firebase_storage', url: urlStr, bucket, objectPath, exclusiveChatPath: false, rejectReason: 'foreign_storage_bucket' };
    }
    const check = isPathExclusiveToChat(objectPath);
    return {
      provider: 'firebase_storage',
      url: urlStr,
      bucket,
      objectPath,
      exclusiveChatPath: check.ok,
      ...(check.ok ? {} : { rejectReason: check.reason }),
    };
  }

  return { provider: 'unknown', url: urlStr, exclusiveChatPath: false, rejectReason: 'unknown_provider' };
}

/**
 * Check Firestore business collections to confirm an attachment URL is NOT referenced
 * by any product, order receipt, delivery proof, or refund record.
 * Fail-closed: if any verification query throws, returns `unverified` (blocks deletion).
 */
export async function checkAttachmentReferenceSafety(
  db: Firestore,
  url: string
): Promise<'exclusive' | 'shared' | 'unverified'> {
  const checks: Array<{ collection: string; field: string; op: '==' | 'array-contains' }> = [
    { collection: 'productos_alexpress', field: 'foto_url', op: '==' },
    { collection: 'productos_alexpress', field: 'imagenes', op: 'array-contains' },
    { collection: 'subpedidos_alexpress', field: 'comprobante_url', op: '==' },
    { collection: 'evidencias_entrega', field: 'foto_url', op: '==' },
    { collection: 'reembolsos_alexpress', field: 'comprobante_url', op: '==' },
  ];

  try {
    for (const c of checks) {
      const snap = await db.collection(c.collection).where(c.field, c.op, url).limit(1).get();
      if (!snap.empty) {
        return 'shared';
      }
    }
    return 'exclusive';
  } catch {
    return 'unverified';
  }
}

export interface AttachmentDeletionAdapters {
  expectedCloudName?: string;
  expectedBucket?: string;
  cloudinaryApiKey?: string;
  cloudinaryApiSecret?: string;
  checkReferenceSafety?: (url: string) => Promise<'exclusive' | 'shared' | 'unverified'>;
  destroyCloudinaryAsset?: (parsed: ParsedAttachment) => Promise<'deleted' | 'not_found' | 'failed'>;
  deleteFirebaseStorageObject?: (parsed: ParsedAttachment) => Promise<'deleted' | 'not_found' | 'failed'>;
  nowMs?: () => number;
}

async function defaultDestroyCloudinary(
  parsed: ParsedAttachment,
  apiKey: string,
  apiSecret: string
): Promise<'deleted' | 'not_found' | 'failed'> {
  if (!parsed.cloudName || !parsed.publicId) return 'failed';
  const rType = parsed.resourceType || 'image';
  const timestamp = Math.floor(Date.now() / 1000);
  const toSign = `invalidate=true&public_id=${parsed.publicId}&timestamp=${timestamp}${apiSecret}`;
  const signature = crypto.createHash('sha1').update(toSign).digest('hex');

  const body = new URLSearchParams({
    public_id: parsed.publicId,
    timestamp: String(timestamp),
    api_key: apiKey,
    signature,
    invalidate: 'true',
  });

  const resp = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(parsed.cloudName)}/${rType}/destroy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) return 'failed';
  const data = (await resp.json().catch(() => ({}))) as { result?: string };
  if (data.result === 'ok') return 'deleted';
  if (data.result === 'not found') return 'not_found';
  return 'failed';
}

async function defaultDeleteFirebaseStorage(
  parsed: ParsedAttachment
): Promise<'deleted' | 'not_found' | 'failed'> {
  if (!parsed.bucket || !parsed.objectPath) return 'failed';
  const bucket = getStorage().bucket(parsed.bucket);
  await bucket.file(parsed.objectPath).delete({ ignoreNotFound: true });
  return 'deleted';
}

export async function recordPendingAttachmentCleanup(
  db: Firestore,
  params: {
    url: string;
    parsed: ParsedAttachment;
    collection: CleanupCollectionKind;
    chatId: string;
    reason: string;
    nowMs: number;
    status?: 'pending' | 'skipped_shared' | 'deleted' | 'max_attempts';
    attempts?: number;
  }
): Promise<void> {
  const docId = hashAttachmentKey(params.url);
  const ref = db.collection(PENDING_ATTACHMENTS_COLLECTION).doc(docId);
  const attempts = params.attempts ?? 1;
  const status =
    params.status ?? (attempts >= MAX_ATTACHMENT_CLEANUP_ATTEMPTS ? 'max_attempts' : 'pending');

  await ref.set(
    {
      url: params.url.slice(0, 1000),
      provider: params.parsed.provider,
      ...(params.parsed.cloudName ? { cloud_name: params.parsed.cloudName } : {}),
      ...(params.parsed.resourceType ? { resource_type: params.parsed.resourceType } : {}),
      ...(params.parsed.publicId ? { public_id: params.parsed.publicId.slice(0, 300) } : {}),
      ...(params.parsed.bucket ? { bucket: params.parsed.bucket.slice(0, 160) } : {}),
      ...(params.parsed.objectPath ? { object_path: params.parsed.objectPath.slice(0, 400) } : {}),
      source_collection: params.collection,
      source_chat_id: params.chatId,
      status,
      attempts,
      last_error: String(params.reason || '').slice(0, 200),
      next_retry_at_ms: status === 'pending' ? params.nowMs + RETRY_BASE_BACKOFF_MS : 0,
      updated_at: FieldValue.serverTimestamp(),
    },
    { merge: true }
  ).catch(() => undefined);
}

/**
 * Create a production-safe attachment cleanup handler wired to Cloudinary (primary)
 * and Firebase Storage (alternative), with shared-asset protection and retry logging.
 */
export function createSafeAttachmentCleanupHandler(
  db: Firestore,
  adapters: AttachmentDeletionAdapters = {}
): CleanupAttachmentHandler {
  const expectedCloudName =
    adapters.expectedCloudName ?? (process.env.CLOUDINARY_CLOUD_NAME || 'llrgc17y').trim();
  const expectedBucket =
    adapters.expectedBucket ?? (process.env.FIREBASE_STORAGE_BUCKET || process.env.VITE_FIREBASE_STORAGE_BUCKET || '').trim();
  const cloudinaryApiKey = adapters.cloudinaryApiKey ?? (process.env.CLOUDINARY_API_KEY || '').trim();
  const cloudinaryApiSecret = adapters.cloudinaryApiSecret ?? (process.env.CLOUDINARY_API_SECRET || '').trim();
  const nowFn = adapters.nowMs ?? (() => Date.now());

  const refChecker =
    adapters.checkReferenceSafety ?? ((u: string) => checkAttachmentReferenceSafety(db, u));

  const destroyCloudinary =
    adapters.destroyCloudinaryAsset ??
    (cloudinaryApiKey && cloudinaryApiSecret
      ? (p: ParsedAttachment) => defaultDestroyCloudinary(p, cloudinaryApiKey, cloudinaryApiSecret)
      : null);

  const deleteStorage =
    adapters.deleteFirebaseStorageObject ??
    ((p: ParsedAttachment) => defaultDeleteFirebaseStorage(p));

  return {
    async deleteAttachmentUrl(
      url: string,
      collection: CleanupCollectionKind,
      chatId: string
    ): Promise<'deleted' | 'deferred_external' | 'skipped'> {
      const nowMs = nowFn();
      const parsed = parseAndVerifyAttachmentUrl(url, expectedCloudName || undefined, expectedBucket || undefined);

      // 1) Never delete unknown, non-HTTPS, foreign-account, or non-chat-folder assets
      if (!parsed.exclusiveChatPath) {
        await recordPendingAttachmentCleanup(db, {
          url,
          parsed,
          collection,
          chatId,
          reason: parsed.rejectReason || 'ownership_not_verified',
          nowMs,
          status: 'skipped_shared',
        });
        return 'skipped';
      }

      // 2) Verify the asset is NOT referenced by products, orders, proofs, or refunds
      const safety = await refChecker(url);
      if (safety === 'shared') {
        await recordPendingAttachmentCleanup(db, {
          url,
          parsed,
          collection,
          chatId,
          reason: 'shared_with_business_record',
          nowMs,
          status: 'skipped_shared',
        });
        return 'skipped';
      }
      if (safety === 'unverified') {
        await recordPendingAttachmentCleanup(db, {
          url,
          parsed,
          collection,
          chatId,
          reason: 'reference_check_failed',
          nowMs,
          status: 'pending',
        });
        return 'deferred_external';
      }

      // 3) Cloudinary (primary)
      if (parsed.provider === 'cloudinary') {
        if (!destroyCloudinary) {
          // Honest fail-safe: credentials not configured -> queue for retry, do NOT fake deletion
          await recordPendingAttachmentCleanup(db, {
            url,
            parsed,
            collection,
            chatId,
            reason: 'cloudinary_credentials_missing',
            nowMs,
            status: 'pending',
          });
          return 'deferred_external';
        }
        try {
          const outcome = await destroyCloudinary(parsed);
          if (outcome === 'deleted' || outcome === 'not_found') {
            await db.collection(PENDING_ATTACHMENTS_COLLECTION).doc(hashAttachmentKey(url)).delete().catch(() => undefined);
            return 'deleted';
          }
          await recordPendingAttachmentCleanup(db, {
            url,
            parsed,
            collection,
            chatId,
            reason: 'cloudinary_destroy_failed',
            nowMs,
            status: 'pending',
          });
          return 'deferred_external';
        } catch (err) {
          await recordPendingAttachmentCleanup(db, {
            url,
            parsed,
            collection,
            chatId,
            reason: err instanceof Error ? err.message : 'cloudinary_destroy_error',
            nowMs,
            status: 'pending',
          });
          return 'deferred_external';
        }
      }

      // 4) Firebase Storage (alternative)
      if (parsed.provider === 'firebase_storage') {
        if (!expectedBucket && !adapters.deleteFirebaseStorageObject) {
          await recordPendingAttachmentCleanup(db, {
            url,
            parsed,
            collection,
            chatId,
            reason: 'storage_bucket_not_configured',
            nowMs,
            status: 'pending',
          });
          return 'deferred_external';
        }
        try {
          const outcome = await deleteStorage(parsed);
          if (outcome === 'deleted' || outcome === 'not_found') {
            await db.collection(PENDING_ATTACHMENTS_COLLECTION).doc(hashAttachmentKey(url)).delete().catch(() => undefined);
            return 'deleted';
          }
          await recordPendingAttachmentCleanup(db, {
            url,
            parsed,
            collection,
            chatId,
            reason: 'firebase_storage_delete_failed',
            nowMs,
            status: 'pending',
          });
          return 'deferred_external';
        } catch (err) {
          await recordPendingAttachmentCleanup(db, {
            url,
            parsed,
            collection,
            chatId,
            reason: err instanceof Error ? err.message : 'firebase_storage_delete_error',
            nowMs,
            status: 'pending',
          });
          return 'deferred_external';
        }
      }

      return 'skipped';
    },
  };
}

/**
 * Safely retry queued attachment cleanups (`limpieza_archivos_pendientes`).
 */
export async function retryPendingAttachmentCleanups(
  db: Firestore,
  handler: CleanupAttachmentHandler,
  opts: { maxItems?: number; nowMs?: number } = {}
): Promise<{ attempted: number; deleted: number; deferred: number; skipped: number }> {
  const maxItems = Math.max(1, Math.min(30, opts.maxItems ?? 15));
  const nowMs = opts.nowMs ?? Date.now();
  const out = { attempted: 0, deleted: 0, deferred: 0, skipped: 0 };

  if (!handler.deleteAttachmentUrl) return out;

  const snap = await db
    .collection(PENDING_ATTACHMENTS_COLLECTION)
    .where('status', '==', 'pending')
    .limit(maxItems)
    .get()
    .catch(() => null);

  if (!snap || snap.empty) return out;

  for (const docSnap of snap.docs) {
    const d = docSnap.data() || {};
    const nextRetryAt = Number(d.next_retry_at_ms ?? 0);
    if (nextRetryAt > nowMs) continue;

    const attempts = Math.max(0, Math.floor(Number(d.attempts ?? 0))) + 1;
    const url = String(d.url || '').trim();
    const col = String(d.source_collection || 'soporte_chats') as CleanupCollectionKind;
    const chatId = String(d.source_chat_id || '');
    if (!url) continue;

    out.attempted += 1;
    const res = await handler.deleteAttachmentUrl(url, col, chatId).catch(() => 'deferred_external' as const);
    if (res === 'deleted') {
      out.deleted += 1;
      await docSnap.ref.delete().catch(() => undefined);
    } else if (res === 'skipped') {
      out.skipped += 1;
    } else {
      out.deferred += 1;
      const nextStatus = attempts >= MAX_ATTACHMENT_CLEANUP_ATTEMPTS ? 'max_attempts' : 'pending';
      await docSnap.ref.set(
        {
          attempts,
          status: nextStatus,
          next_retry_at_ms: nextStatus === 'pending' ? nowMs + RETRY_BASE_BACKOFF_MS : 0,
          updated_at: FieldValue.serverTimestamp(),
        },
        { merge: true }
      ).catch(() => undefined);
    }
  }

  return out;
}
