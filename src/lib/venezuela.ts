export const VENEZUELA_BOUNDS = {
  north: 12.6,
  south: 0.6,
  west: -73.5,
  east: -59.7,
} as const;

export const VENEZUELA_MAP_CENTER = {
  lat: 8.5,
  lng: -66.2,
} as const;

/**
 * Checks whether a coordinate pair falls inside Venezuela's territorial bounds
 * (mainland + Nueva Esparta + Caribbean dependencies) while excluding clear
 * neighboring corners (e.g., northern Colombia Caribbean / Guyana Essequibo east).
 */
export function isInsideVenezuela(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (
    lat < VENEZUELA_BOUNDS.south ||
    lat > VENEZUELA_BOUNDS.north ||
    lng < VENEZUELA_BOUNDS.west ||
    lng > VENEZUELA_BOUNDS.east
  ) {
    return false;
  }
  // Exclude far south-east outside Amazonas/Bolívar corner
  if (lat < 1.5 && lng > -64.0) return false;
  // Exclude north-west Guajira/Santa Marta outside Zulia
  if (lat > 11.4 && lng < -72.6) return false;
  return true;
}

export function formatCoords(lat: number, lng: number): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

/**
 * Resolves a stored Firestore merchant `tipo_documento` strictly without silently
 * defaulting missing or unknown values to `'RIF'`.
 *
 * Legacy records with an absent/empty `tipo_documento` and
 * `tipo_comercio === 'PEQUENO_NEGOCIO'` resolve to `'CEDULA'`. Any unknown value
 * (even when `tipo_comercio === 'PEQUENO_NEGOCIO'`) or absent value without that
 * legacy merchant type resolves to `'UNKNOWN'`.
 */
export function resolveStoredMerchantDocType(
  rawDocType: unknown,
  storeType?: unknown
): 'RIF' | 'CEDULA' | 'UNKNOWN' {
  if (rawDocType !== undefined && rawDocType !== null) {
    if (typeof rawDocType !== 'string') return 'UNKNOWN';
    const normalized = rawDocType.trim().toUpperCase();
    if (normalized === 'RIF') return 'RIF';
    if (normalized === 'CEDULA') return 'CEDULA';
    if (normalized !== '') return 'UNKNOWN';
  }
  const normalizedStoreType = typeof storeType === 'string' ? storeType.trim().toUpperCase() : '';
  if (normalizedStoreType === 'PEQUENO_NEGOCIO') return 'CEDULA';
  return 'UNKNOWN';
}

const VERIFIED_SENIAT_STATUSES = new Set([
  'verified',
  'verified_seniat',
  'verified_web_records',
]);

/**
 * Ensures client-created `verificaciones_rif_comercios` documents never submit
 * already-verified `seniat_status` values rejected by Firestore rules.
 */
export function sanitizeVerificationSeniatStatus(rawStatus: unknown): string {
  if (typeof rawStatus !== 'string') return 'pending';
  const trimmed = rawStatus.trim();
  if (!trimmed || trimmed.length > 60) return 'pending';
  if (VERIFIED_SENIAT_STATUSES.has(trimmed.toLowerCase())) return 'pending';
  return trimmed;
}

