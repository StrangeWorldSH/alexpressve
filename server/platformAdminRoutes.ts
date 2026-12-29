/**
 * Protected Express routes for:
 *   1. Configurable automatic cleanup (`configuracion_alexpress/limpieza_automatica`)
 *   2. Trusted server-side ticket & PIN recovery status/resolution timestamps
 *   3. Platform RIF & controlled legal document versioning (`configuracion_alexpress/plataforma_legal`)
 *
 * Uses existing email-directory admin authentication (`resolveAdminDirectoryAuthorization`).
 * Does NOT use or reintroduce Firebase Custom Claims.
 */

import type { Express, Request, Response, NextFunction } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import {
  getFirebaseAdmin,
  isDefaultSuperAdminEmail,
  isFirebaseAdminReady,
  normalizeAdminEmail,
  resolveAdminDirectoryAuthorization,
} from './firebaseAdmin.ts';
import {
  executeServerUpdatePinRecoveryStatus,
  executeServerUpdateTicketStatus,
  getAutoCleanupOverview,
  runAutoCleanup,
  updateAutoCleanupConfig,
} from './autoCleanupService.ts';
import {
  getPlatformLegalOverview,
  getPlatformLegalState,
  updatePlatformRifTransaction,
} from './platformLegalService.ts';
import { runInactiveChatCleanup } from './chatCleanupService.ts';
import { createSafeAttachmentCleanupHandler, retryPendingAttachmentCleanups } from './cleanupAttachments.ts';

interface AuthedRequest extends Request {
  uid?: string;
  claims?: { email?: string; [k: string]: unknown };
}

function ensureAdminDb(res: Response): Firestore | null {
  const state = getFirebaseAdmin();
  if (!isFirebaseAdminReady(state) || !state.db) {
    res.status(503).json({ error: 'Firebase Admin no está disponible en el servidor.' });
    return null;
  }
  return state.db;
}

async function requireAuthenticatedAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Sesión requerida.' });
    return;
  }
  const state = getFirebaseAdmin();
  if (!isFirebaseAdminReady(state) || !state.auth || !state.db) {
    res.status(503).json({ error: 'Servicio de autenticación administrativa no disponible.' });
    return;
  }
  try {
    const decoded = await state.auth.verifyIdToken(token);
    const email = normalizeAdminEmail(decoded.email);
    const authz = await resolveAdminDirectoryAuthorization(state.db, email);
    if (!authz.isAdmin) {
      res.status(403).json({ error: 'Permisos administrativos requeridos.' });
      return;
    }
    req.uid = decoded.uid;
    req.claims = decoded as unknown as AuthedRequest['claims'];
    next();
  } catch {
    res.status(401).json({ error: 'Token de sesión inválido o expirado.' });
  }
}

async function resolveConfigModifyPermission(
  db: Firestore,
  req: AuthedRequest
): Promise<{ allowed: boolean; role: 'admin' | 'super_admin' }> {
  const email = normalizeAdminEmail(req.claims?.email);
  if (isDefaultSuperAdminEmail(email)) {
    return { allowed: true, role: 'super_admin' };
  }
  const authz = await resolveAdminDirectoryAuthorization(db, email);
  if (!authz.isAdmin) {
    return { allowed: false, role: 'admin' };
  }
  if (authz.role === 'super_admin') {
    return { allowed: true, role: 'super_admin' };
  }
  try {
    const snap = await db.collection('admins_alexpress').doc(email).get();
    const explicit = snap.exists && snap.data()?.permisos_config_plataforma === true;
    return { allowed: explicit, role: 'admin' };
  } catch {
    return { allowed: false, role: 'admin' };
  }
}

export function registerPlatformAdminRoutes(app: Express): void {
  // Public read endpoint for platform RIF & version (legal documents fallback)
  app.get('/api/public/platform-legal', async (_req: Request, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    try {
      const state = await getPlatformLegalState(db);
      res.json({
        platformRif: state.platformRif,
        platformVersion: state.platformVersion,
        seniatVerified: false,
        rifUpdatedAt: state.rifUpdatedAt,
      });
    } catch {
      res.status(500).json({ error: 'No se pudo obtener la información legal de la plataforma.' });
    }
  });

  // 1) Auto-cleanup overview (any authenticated admin may inspect status & logs)
  app.get('/api/admin/auto-cleanup/overview', requireAuthenticatedAdmin, async (_req: AuthedRequest, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    try {
      const overview = await getAutoCleanupOverview(db);
      res.json(overview);
    } catch {
      res.status(500).json({ error: 'No se pudo consultar la configuración de limpieza automática.' });
    }
  });

  // 2) Update auto-cleanup config (super_admin or explicitly permitted admin only)
  app.put('/api/admin/auto-cleanup/config', requireAuthenticatedAdmin, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    try {
      const perm = await resolveConfigModifyPermission(db, req);
      if (!perm.allowed) {
        res.status(403).json({
          error: 'Solo un superadministrador o un administrador con permiso explícito puede modificar la limpieza automática.',
        });
        return;
      }
      const updated = await updateAutoCleanupConfig(db, {
        globalEnabled: typeof req.body?.globalEnabled === 'boolean' ? req.body.globalEnabled : undefined,
        intervalMinutes: req.body?.intervalMinutes,
        categories: req.body?.categories,
        actorUid: req.uid!,
        actorEmail: normalizeAdminEmail(req.claims?.email) || 'Administración',
        actorRole: perm.role,
      });
      res.json({ ok: true, config: updated });
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo guardar la configuración de limpieza.' });
    }
  });

  // 3) Manual trigger for auto-cleanup (dryRun allowed for any admin; real delete requires config permission)
  app.post('/api/admin/auto-cleanup/run', requireAuthenticatedAdmin, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    const dryRun = req.body?.dryRun !== false;
    try {
      if (!dryRun) {
        const perm = await resolveConfigModifyPermission(db, req);
        if (!perm.allowed) {
          res.status(403).json({
            error: 'No tienes permiso para ejecutar una limpieza real. Usa vista previa (dry-run).',
          });
          return;
        }
      }
      const result = await runAutoCleanup(db, {
        dryRun,
        actorUid: req.uid!,
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'No se pudo ejecutar la limpieza automática.' });
    }
  });

  // 4) Trusted server-side ticket status update (sets/clears resolved_at)
  app.post('/api/admin/support/tickets/:ticketId/status', requireAuthenticatedAdmin, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    try {
      const out = await executeServerUpdateTicketStatus(db, {
        ticketId: String(req.params.ticketId || ''),
        status: req.body?.status,
        actorUid: req.uid!,
        actorName: normalizeAdminEmail(req.claims?.email) || 'Administrador',
      });
      res.json(out);
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar el estado del ticket.' });
    }
  });

  // 5) Trusted server-side PIN recovery status update (sets/clears resolved_at)
  app.post('/api/admin/pin-recovery/:requestId/status', requireAuthenticatedAdmin, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    try {
      const out = await executeServerUpdatePinRecoveryStatus(db, {
        requestId: String(req.params.requestId || ''),
        status: req.body?.status,
        actorUid: req.uid!,
        actorName: normalizeAdminEmail(req.claims?.email) || 'Administrador',
      });
      res.json(out);
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar el estado de la solicitud.' });
    }
  });

  // 6) Admin overview for Platform RIF & version history
  app.get('/api/admin/platform-legal/overview', requireAuthenticatedAdmin, async (_req: AuthedRequest, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    try {
      const overview = await getPlatformLegalOverview(db);
      res.json(overview);
    } catch {
      res.status(500).json({ error: 'No se pudo cargar el RIF y el historial de versiones de la plataforma.' });
    }
  });

  // 7) Update/clear Platform RIF (super_admin or explicitly permitted admin only)
  app.put('/api/admin/platform-legal/rif', requireAuthenticatedAdmin, async (req: AuthedRequest, res: Response) => {
    const db = ensureAdminDb(res);
    if (!db) return;
    try {
      const perm = await resolveConfigModifyPermission(db, req);
      if (!perm.allowed) {
        res.status(403).json({
          error: 'Solo un superadministrador o un administrador con permiso explícito puede modificar el RIF de plataforma.',
        });
        return;
      }
      const outcome = await updatePlatformRifTransaction(db, {
        rif: typeof req.body?.rif === 'string' ? req.body.rif : '',
        reason: typeof req.body?.reason === 'string' ? req.body.reason : '',
        actorUid: req.uid!,
        actorEmail: normalizeAdminEmail(req.claims?.email) || 'Administración',
        actorRole: perm.role,
      });
      res.json(outcome);
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 500).json({ error: e.message || 'No se pudo actualizar el RIF de plataforma.' });
    }
  });
}

export function startAutoCleanupScheduler(db: Firestore): () => void {
  const intervalMs = 60 * 60 * 1000; // Hourly unified backend pass; obeys configuracion_alexpress/limpieza_automatica
  const timer = setInterval(() => {
    void (async () => {
      await runAutoCleanup(db, { dryRun: false, actorUid: 'scheduler' });
      const attachmentHandler = createSafeAttachmentCleanupHandler(db);
      await runInactiveChatCleanup(db, {
        dryRun: false,
        actorUid: 'scheduler',
        pageSize: 20,
        maxDocsPerCollection: 40,
        usePersistentCursor: true,
        useManagedConfig: true,
        includeCollections: ['mensajes_tiendas', 'soporte_chats'],
        attachments: attachmentHandler,
      });
      await retryPendingAttachmentCleanups(db, attachmentHandler, { maxItems: 15 });
    })().catch((err) => {
      console.warn(
        '[auto-cleanup] Error en ejecución programada:',
        err instanceof Error ? err.message : String(err)
      );
    });
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}
