import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "./error";

/** Cuántas filas devuelve la base como máximo por pedido (max_rows de Supabase). */
const POR_PAGINA = 1000;
const A_LA_VEZ = 3;

/**
 * Todas las filas de una consulta, de a páginas. Sin esto la base corta en 1000 sin avisar:
 * una obra con 30 unidades y 40 tareas ya se pasa. La consulta tiene que venir ordenada por
 * algo único, para que las páginas no se pisen.
 */
export async function todasLasFilas<T>(
  pagina: (desde: number, hasta: number) => PromiseLike<{ data: unknown; error: unknown }>,
  que: string,
): Promise<T[]> {
  const leer = async (n: number) => {
    const { data, error } = await pagina(n * POR_PAGINA, (n + 1) * POR_PAGINA - 1);
    if (error) throw new ApiError(502, "base", `No pudimos leer ${que}. Probá de nuevo.`);
    return (data ?? []) as T[];
  };
  // Casi siempre alcanza con la primera; si vino llena, las que siguen van de a varias juntas.
  const filas = await leer(0);
  if (filas.length < POR_PAGINA) return filas;
  for (let n = 1; ; n += A_LA_VEZ) {
    const tandas = await Promise.all(Array.from({ length: A_LA_VEZ }, (_, i) => leer(n + i)));
    for (const tanda of tandas) for (const fila of tanda) filas.push(fila);
    if (tandas[A_LA_VEZ - 1].length < POR_PAGINA) return filas;
  }
}

/** Qué tarea va en qué unidad, toda la obra. */
export function asignacionesDeLaObra(db: SupabaseClient, obra: string) {
  return todasLasFilas<{ unit_id: string; rubro_task_id: string }>(
    (d, h) => db.from("unit_task_assignments").select("unit_id, rubro_task_id").eq("project_id", obra).order("unit_id").order("rubro_task_id").range(d, h),
    "las tareas asignadas",
  );
}

/** El último avance de cada tarea en cada unidad (función latest_progress_entries), completo. */
export function ultimosAvances<T = Record<string, unknown>>(db: SupabaseClient, parametros: { p_project_id: string; p_unit_id?: string; p_statuses?: string[] }) {
  return todasLasFilas<T>((d, h) => db.rpc("latest_progress_entries", parametros).order("unit_id").order("task_id").order("id").range(d, h), "los avances");
}

/** Filas de una consulta por lista de ids, sin armar una dirección demasiado larga. */
export async function porIds<T>(
  ids: string[],
  consulta: (ids: string[]) => PromiseLike<{ data: unknown; error: unknown }>,
  que: string,
): Promise<T[]> {
  const partes = await Promise.all(
    enTandas(ids, 150).map(async (tanda) => {
      const { data, error } = await consulta(tanda);
      if (error) throw new ApiError(502, "base", `No pudimos leer ${que}. Probá de nuevo.`);
      return (data ?? []) as T[];
    }),
  );
  return partes.flat();
}

/** Parte una lista en tandas (para insertar de a muchas filas sin un pedido gigante). */
export function enTandas<T>(lista: T[], tamano = POR_PAGINA): T[][] {
  const tandas: T[][] = [];
  for (let i = 0; i < lista.length; i += tamano) tandas.push(lista.slice(i, i + tamano));
  return tandas;
}

/** Cuántas subtareas tiene cada tarea y cuántas hay hechas por (unidad, tarea). Ya contado en la base. */
export async function conteosDeSubtareas(db: SupabaseClient, obra: string, unidad?: string) {
  const [subtareas, hechas] = await Promise.all([
    todasLasFilas<{ task_id: string }>(
      (d, h) => db.from("rubro_subtasks").select("task_id").eq("project_id", obra).order("id").range(d, h),
      "las subtareas",
    ),
    todasLasFilas<{ unit_id: string; task_id: string; completed: number }>(
      (d, h) =>
        db
          .rpc("subtask_counts", unidad ? { p_project_id: obra, p_unit_id: unidad } : { p_project_id: obra })
          .order("unit_id")
          .order("task_id")
          .range(d, h),
      "las subtareas",
    ),
  ]);
  const totales: Record<string, number> = {};
  for (const s of subtareas) totales[s.task_id] = (totales[s.task_id] ?? 0) + 1;
  const hechasPorPar: Record<string, number> = {};
  for (const fila of hechas) if (fila.completed > 0) hechasPorPar[`${fila.unit_id}:${fila.task_id}`] = fila.completed;
  return { totales, hechas: hechasPorPar };
}
