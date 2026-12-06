import type { SupabaseClient } from "@supabase/supabase-js";
import {
  calcularResumen,
  type AvanceDeTarea,
  type PisoDeLaBase,
  type ResumenDeObra,
  type UnidadDeLaBase,
} from "../dominio/resumen";
import type { Rubro, Tarea } from "../dominio/progreso";
import { ApiError } from "../error";
import { asignacionesDeLaObra, todasLasFilas, ultimosAvances } from "../paginado";

/**
 * Lee el resumen de una obra con el token de la persona: la RLS de la base decide qué
 * filas ve, igual que la pantalla de hoy. Quien llama ya comprobó que puede ver el
 * Dashboard y le pasa qué unidades puede ver (null = todas).
 */
export async function leerResumenDeObra(
  db: SupabaseClient,
  obra: string,
  unidadesPermitidas: string[] | null,
  ahora: Date,
): Promise<ResumenDeObra> {
  const [obraFila, pisos, unidades, rubros, tareas, asignaciones, avances] = await Promise.all([
    db.from("projects").select("start_date, end_date, estimated_end_date").eq("id", obra).maybeSingle(),
    db.from("project_floors").select("id, name, identifier, sort_order").eq("project_id", obra).order("sort_order"),
    db
      .from("project_units")
      .select("id, floor_id, code, name, unit_type, room_count, sort_order")
      .eq("project_id", obra)
      .order("sort_order"),
    db.from("rubros").select("id, weight_percent").eq("project_id", obra),
    todasLasFilas<Tarea>((d, h) => db.from("rubro_tasks").select("id, rubro_id").eq("project_id", obra).order("id").range(d, h), "las tareas"),
    asignacionesDeLaObra(db, obra),
    // El último avance de cada tarea en cada unidad (función de la base).
    ultimosAvances<AvanceDeTarea>(db, { p_project_id: obra }),
  ]);
  if (pisos.error || unidades.error || rubros.error) {
    throw new ApiError(502, "base", "No pudimos leer el resumen de la obra. Probá de nuevo.");
  }

  const tareasPorUnidad = new Map<string, string[]>();
  for (const fila of asignaciones) {
    tareasPorUnidad.set(fila.unit_id, [...(tareasPorUnidad.get(fila.unit_id) ?? []), fila.rubro_task_id]);
  }

  return calcularResumen({
    pisos: (pisos.data ?? []) as PisoDeLaBase[],
    unidades: (unidades.data ?? []) as UnidadDeLaBase[],
    rubros: (rubros.data ?? []) as Rubro[],
    tareas: tareas,
    tareasPorUnidad,
    avances: avances,
    unidadesPermitidas,
    ahora,
    // Si no se pudieron leer las fechas, el resumen sale igual, sin curva.
    fechas: obraFila.data
      ? {
          inicio: (obraFila.data.start_date as string | null) ?? null,
          fin: ((obraFila.data.estimated_end_date ?? obraFila.data.end_date) as string | null) ?? null,
        }
      : undefined,
  });
}
