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
