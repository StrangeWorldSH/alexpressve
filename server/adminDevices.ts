export const MAX_ADMIN_DEVICES = 7;
export const MAX_REVOKED_DEVICES_HISTORY = 50;
export const STALE_ADMIN_DEVICE_DAYS = 30;
export const STALE_ADMIN_DEVICE_MS = STALE_ADMIN_DEVICE_DAYS * 24 * 60 * 60 * 1000;

export interface AdminDeviceEntryRecord {
  id: string;
  nombre: string;
  ua: string;
  ip: string;
  vinculado_at: string;
  ultimo_acceso_ip: string;
  ultimo_ping_at: string;
}

export interface AdminRevokedDeviceRecord {
  id: string;
  nombre: string;
  revocado_at: string;
  revocado_por_uid: string;
  revocado_por_email: string;
  motivo: string;
}

export type AdminDeviceLockErrorCode =
  | 'ADMIN_UNAUTHORIZED'
  | 'ADMIN_EMAIL_UNVERIFIED'
  | 'ADMIN_CLAIMS_OUTDATED'
  | 'ADMIN_UID_NOT_CONFIGURED'
  | 'ADMIN_UID_MISMATCH'
  | 'ADMIN_DEVICE_LOCKED'
  | 'ADMIN_DEVICE_REVOKED'
  | 'ADMIN_DEVICE_NOT_BOUND'
  | 'TEMPORARY_FIREBASE_ERROR';

export interface ClientAdminDeviceEntry {
  id: string;
  name: string;
  userAgent: string;
  ip: string;
  boundAt: string;
  lastAccessIp: string;
  lastPingAt: string;
  status: 'activo' | 'obsoleto';
}

export interface ClientAdminRevokedDeviceEntry {
  id: string;
  name: string;
  revokedAt: string;
  revokedByUid: string;
  revokedByEmail: string;
  reason: string;
}

export function isValidAdminDeviceId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.trim());
}

/**
 * Deduplicates authorized admin device records by `id`, keeping the entry with
 * the most recent `ultimo_ping_at` (or `vinculado_at`), and bounds the list to
 * `MAX_ADMIN_DEVICES`.
 */
export function deduplicateAdminDevices(
  devices: AdminDeviceEntryRecord[],
  maxDevices: number = MAX_ADMIN_DEVICES
): AdminDeviceEntryRecord[] {
  const byId = new Map<string, AdminDeviceEntryRecord>();
  for (const raw of devices) {
    if (!raw || typeof raw.id !== 'string') continue;
    const id = raw.id.trim().slice(0, 128);
    if (!id) continue;
    const normalized: AdminDeviceEntryRecord = {
      id,
      nombre: (raw.nombre || 'Dispositivo').trim().slice(0, 120) || 'Dispositivo',
      ua: (raw.ua || '').slice(0, 240),
      ip: (raw.ip || 'unknown').slice(0, 80),
      vinculado_at: (raw.vinculado_at || '').slice(0, 50),
      ultimo_acceso_ip: (raw.ultimo_acceso_ip || raw.ip || 'unknown').slice(0, 80),
      ultimo_ping_at: (raw.ultimo_ping_at || raw.vinculado_at || '').slice(0, 50),
    };
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, normalized);
      continue;
    }
    const prevTs = Date.parse(prev.ultimo_ping_at || prev.vinculado_at || '') || 0;
    const nextTs = Date.parse(normalized.ultimo_ping_at || normalized.vinculado_at || '') || 0;
    if (nextTs >= prevTs) {
      byId.set(id, {
        ...prev,
        ...normalized,
        vinculado_at: prev.vinculado_at || normalized.vinculado_at,
      });
    }
  }
  return Array.from(byId.values()).slice(0, maxDevices);
}

export function deduplicateRevokedDevices(
  revoked: AdminRevokedDeviceRecord[],
  maxHistory: number = MAX_REVOKED_DEVICES_HISTORY
): AdminRevokedDeviceRecord[] {
  const byId = new Map<string, AdminRevokedDeviceRecord>();
  for (const raw of revoked) {
    if (!raw || typeof raw.id !== 'string') continue;
    const id = raw.id.trim().slice(0, 128);
    if (!id) continue;
    const normalized: AdminRevokedDeviceRecord = {
      id,
      nombre: (raw.nombre || 'Dispositivo').trim().slice(0, 120) || 'Dispositivo',
      revocado_at: (raw.revocado_at || '').slice(0, 50),
      revocado_por_uid: (raw.revocado_por_uid || '').slice(0, 128),
      revocado_por_email: (raw.revocado_por_email || '').slice(0, 150),
      motivo: (raw.motivo || 'Revocado por administración').slice(0, 200),
    };
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, normalized);
      continue;
    }
    const prevTs = Date.parse(prev.revocado_at || '') || 0;
    const nextTs = Date.parse(normalized.revocado_at || '') || 0;
    if (nextTs >= prevTs) {
      byId.set(id, normalized);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => (b.revocado_at || '').localeCompare(a.revocado_at || ''))
    .slice(0, maxHistory);
}

export function evaluateAdminDeviceStatus(
  device: Pick<AdminDeviceEntryRecord, 'ultimo_ping_at' | 'vinculado_at'>,
  nowMs: number = Date.now()
): 'activo' | 'obsoleto' {
  const lastSeenMs = Date.parse(device.ultimo_ping_at || device.vinculado_at || '');
  if (!Number.isFinite(lastSeenMs) || lastSeenMs <= 0) return 'obsoleto';
  return nowMs - lastSeenMs >= STALE_ADMIN_DEVICE_MS ? 'obsoleto' : 'activo';
}

export function isAdminDeviceRevoked(
  deviceId: string,
  revokedDevices: AdminRevokedDeviceRecord[]
): boolean {
  const clean = deviceId.trim();
  if (!clean) return false;
  return revokedDevices.some((entry) => entry.id === clean);
}

export function toClientAdminDeviceEntries(
  devices: AdminDeviceEntryRecord[],
  nowMs: number = Date.now()
): ClientAdminDeviceEntry[] {
  return deduplicateAdminDevices(devices).map((d) => ({
    id: d.id,
    name: d.nombre,
    userAgent: d.ua,
    ip: d.ip,
    boundAt: d.vinculado_at,
    lastAccessIp: d.ultimo_acceso_ip,
    lastPingAt: d.ultimo_ping_at,
    status: evaluateAdminDeviceStatus(d, nowMs),
  }));
}

export function toClientAdminRevokedDeviceEntries(
  revoked: AdminRevokedDeviceRecord[]
): ClientAdminRevokedDeviceEntry[] {
  return deduplicateRevokedDevices(revoked).map((r) => ({
    id: r.id,
    name: r.nombre,
    revokedAt: r.revocado_at,
    revokedByUid: r.revocado_por_uid,
    revokedByEmail: r.revocado_por_email,
    reason: r.motivo,
  }));
}

export function resolveAdminDeviceDecision(params: {
  existingDevices: AdminDeviceEntryRecord[];
  revokedDevices: AdminRevokedDeviceRecord[];
  deviceId: string;
  deviceName: string;
  userAgent: string;
  currentIp: string;
  nowIso: string;
  bindIfMissing: boolean;
  maxDevices?: number;
}): {
  allowed: boolean;
  firstBinding: boolean;
  shouldPersist: boolean;
  code?: AdminDeviceLockErrorCode;
  reason?: string;
  nextDevices: AdminDeviceEntryRecord[];
  matchedDevice?: AdminDeviceEntryRecord;
} {
  const maxDevices = params.maxDevices ?? MAX_ADMIN_DEVICES;
  const cleanId = params.deviceId.trim().slice(0, 128);
  const cleanName = (params.deviceName || 'Navegador').trim().slice(0, 120) || 'Navegador';
  const cleanUa = (params.userAgent || '').trim().slice(0, 240);
  const revokedIds = new Set(params.revokedDevices.map((r) => r.id));

  // Filter out duplicates and any entry that appears in the revoked list
  const activeDevices = deduplicateAdminDevices(params.existingDevices, maxDevices).filter(
    (d) => !revokedIds.has(d.id)
  );

  if (cleanId && isAdminDeviceRevoked(cleanId, params.revokedDevices)) {
    return {
      allowed: false,
      firstBinding: false,
      shouldPersist: false,
      code: 'ADMIN_DEVICE_REVOKED',
      reason:
        'Este dispositivo fue revocado por administración y ya no puede utilizarse para acceder a la consola.',
      nextDevices: activeDevices,
    };
  }

  const existingIdx = cleanId ? activeDevices.findIndex((d) => d.id === cleanId) : -1;
  if (existingIdx >= 0) {
    const matched = activeDevices[existingIdx];
    const updatedDevices = activeDevices.map((d, idx) =>
      idx === existingIdx
        ? {
            ...d,
            nombre: cleanName || d.nombre,
            ua: cleanUa || d.ua,
            ultimo_acceso_ip: params.currentIp,
            ultimo_ping_at: params.nowIso,
          }
        : d
    );
    return {
      allowed: true,
      firstBinding: false,
      shouldPersist: true,
      nextDevices: updatedDevices,
      matchedDevice: updatedDevices[existingIdx] || matched,
    };
  }

  if (activeDevices.length >= maxDevices) {
    return {
      allowed: false,
      firstBinding: false,
      shouldPersist: false,
      code: 'ADMIN_DEVICE_LOCKED',
      reason: `Límite máximo alcanzado (${activeDevices.length}/${maxDevices}): los administradores solo pueden tener hasta ${maxDevices} dispositivos autorizados para usar la consola.`,
      nextDevices: activeDevices,
    };
  }

  if (!params.bindIfMissing || !cleanId) {
    return {
      allowed: false,
      firstBinding: false,
      shouldPersist: false,
      code: 'ADMIN_DEVICE_NOT_BOUND',
      reason: `Debes abrir la consola administrativa desde uno de tus ${maxDevices} dispositivos autorizados.`,
      nextDevices: activeDevices,
    };
  }

  const newEntry: AdminDeviceEntryRecord = {
    id: cleanId,
    nombre: cleanName,
    ua: cleanUa,
    ip: params.currentIp,
    vinculado_at: params.nowIso,
    ultimo_acceso_ip: params.currentIp,
    ultimo_ping_at: params.nowIso,
  };
  const nextDevices = deduplicateAdminDevices([...activeDevices, newEntry], maxDevices);

  return {
    allowed: true,
    firstBinding: true,
    shouldPersist: true,
    nextDevices,
    matchedDevice: newEntry,
  };
}

export function applyAdminDeviceRevocation(params: {
  existingDevices: AdminDeviceEntryRecord[];
  revokedDevices: AdminRevokedDeviceRecord[];
  targetDeviceId: string;
  actorUid: string;
  actorEmail: string;
  reason: string;
  nowIso: string;
  allowEmpty?: boolean;
}): {
  ok: boolean;
  error?: string;
  removedDevice?: AdminDeviceEntryRecord;
  nextDevices: AdminDeviceEntryRecord[];
  nextRevokedDevices: AdminRevokedDeviceRecord[];
} {
  const cleanTargetId = params.targetDeviceId.trim().slice(0, 128);
  const deduped = deduplicateAdminDevices(params.existingDevices);
  const target = deduped.find((d) => d.id === cleanTargetId);
  if (!target) {
    return {
      ok: false,
      error: 'El dispositivo especificado no se encuentra en la lista de dispositivos autorizados.',
      nextDevices: deduped,
      nextRevokedDevices: deduplicateRevokedDevices(params.revokedDevices),
    };
  }
  const nextDevices = deduped.filter((d) => d.id !== cleanTargetId);
  if (!params.allowEmpty && nextDevices.length === 0) {
    return {
      ok: false,
      error: 'Debe permanecer al menos 1 dispositivo autorizado activo para este administrador.',
      nextDevices: deduped,
      nextRevokedDevices: deduplicateRevokedDevices(params.revokedDevices),
    };
  }

  const revokedEntry: AdminRevokedDeviceRecord = {
    id: target.id,
    nombre: target.nombre,
    revocado_at: params.nowIso,
    revocado_por_uid: params.actorUid.slice(0, 128),
    revocado_por_email: (params.actorEmail || '').slice(0, 150),
    motivo: (params.reason || 'Revocado por administración').trim().slice(0, 200),
  };

  return {
    ok: true,
    removedDevice: target,
    nextDevices,
    nextRevokedDevices: deduplicateRevokedDevices([revokedEntry, ...params.revokedDevices]),
  };
}
