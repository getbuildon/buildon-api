import { hasTotalSurfaceValue, parseSurfaceNumber } from "./espejo/totalSurfaceInput";

/** Espejo de lib/projects/createProjectBasicValidation.ts y structureSurfaceLimits.ts de la app. */

export function superficieEnM2(valor: string): number | null {
  const n = parseSurfaceNumber(valor);
  return n != null && n > 0 ? n : null;
}

function fechaValida(valor: string): string | null {
  const v = valor.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** El primer error de los datos básicos, o null. La ubicación solo se exige en Configuración. */
export function errorDeDatosBasicos(
  d: { name: string; location: string; totalSurface: string; startDate: string; endDate: string },
  exigirUbicacion: boolean,
): string | null {
  if (!d.name.trim()) return "El nombre del proyecto es obligatorio.";
  if (exigirUbicacion && !d.location.trim()) return "La ubicación es obligatoria.";
  if (!hasTotalSurfaceValue(d.totalSurface)) return "La superficie total es obligatoria.";
  if (!d.startDate.trim()) return "La fecha de inicio es obligatoria.";
  if (!d.endDate.trim()) return "La fecha de finalización es obligatoria.";
  const inicio = fechaValida(d.startDate);
  const fin = fechaValida(d.endDate);
  if (!inicio || !fin) return "Las fechas no son válidas.";
  if (fin <= inicio) return "La fecha de finalización debe ser posterior a la de inicio.";
  return null;
}
