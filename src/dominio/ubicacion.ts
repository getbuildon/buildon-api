// Copia de lib/projects/ubicacion.ts de la app (columnasDeUbicacion). Si cambia una, cambia la otra.

/**
 * Columnas de `projects` con la ubicación exacta de la dirección elegida de las sugerencias.
 * `undefined` = no se tocó la dirección (no se cambia nada); `null` o algo inválido = se escribió
 * a mano (se borran).
 */
export function columnasDeUbicacion(u: unknown) {
  if (u === undefined) return {};
  const v = (u ?? {}) as Record<string, unknown>;
  const ok =
    typeof v.placeId === "string" &&
    /^[A-Za-z0-9_-]{10,300}$/.test(v.placeId) &&
    typeof v.lat === "number" &&
    v.lat >= -90 &&
    v.lat <= 90 &&
    typeof v.lng === "number" &&
    v.lng >= -180 &&
    v.lng <= 180 &&
    (v.ciudad === null || (typeof v.ciudad === "string" && v.ciudad.length <= 200));
  return {
    location_lat: ok ? (v.lat as number) : null,
    location_lng: ok ? (v.lng as number) : null,
    location_place_id: ok ? (v.placeId as string) : null,
    location_city: ok ? (v.ciudad as string | null) : null,
  };
}
