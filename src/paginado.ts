import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "./error";

/** Cuántas filas devuelve la base como máximo por pedido (max_rows de Supabase). */
const POR_PAGINA = 1000;
const A_LA_VEZ = 3;

/**
 * Todas las filas de una consulta, de a páginas. Sin esto la base corta en 1000 sin avisar:
 * una obra con 30 unidades y 40 tareas ya se pasa. La consulta tiene que venir ordenada por
 * algo único, para que las páginas no se pisen.
 *
 * `contar` (opcional) cuenta las filas junto con la primera página: así se sabe enseguida
 * cuántas páginas faltan y se piden todas juntas, en vez de descubrirlo de a tandas (y de
 * pedir páginas vacías cuando hay justo 1000, 2000…).
 */
export async function todasLasFilas<T>(
  pagina: (desde: number, hasta: number) => PromiseLike<{ data: unknown; error: unknown }>,
  que: string,
  contar?: () => PromiseLike<{ count: number | null; error: unknown }>,
): Promise<T[]> {
  const leer = async (n: number) => {
    const { data, error } = await pagina(n * POR_PAGINA, (n + 1) * POR_PAGINA - 1);
    if (error) throw new ApiError(502, "base", `No pudimos leer ${que}. Probá de nuevo.`);
    return (data ?? []) as T[];
  };
  // Casi siempre alcanza con la primera. Si vino llena: con conteo, el resto de una; sin conteo, de a tandas.
  const [filas, total] = await Promise.all([
    leer(0),
    // Si el conteo falla, se sigue como sin conteo.
    contar ? Promise.resolve(contar()).then((r) => (r.error ? null : r.count), () => null) : Promise.resolve(null),
  ]);
  if (filas.length < POR_PAGINA) return filas;
  let n = 1;
  if (total != null) {
    const paginas = Math.ceil(total / POR_PAGINA);
    if (paginas > 1) {
      const tandas = await Promise.all(Array.from({ length: paginas - 1 }, (_, i) => leer(1 + i)));
      for (const tanda of tandas) for (const fila of tanda) filas.push(fila);
    }
    // Ya están todas las contadas. Solo si se agregaron filas entre el conteo y las páginas y la
    // última vino llena puede haber más: ahí se sigue de a tandas.
    if (filas.length <= total || filas.length < Math.max(paginas, 1) * POR_PAGINA) return filas;
    n = Math.max(paginas, 1);
  }
  for (; ; n += A_LA_VEZ) {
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
    // Una obra mediana ya tiene más de 1000: contarlas ahorra una vuelta a la base.
    () => db.from("unit_task_assignments").select("unit_id", { count: "exact", head: true }).eq("project_id", obra),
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

/**
 * Las subtareas de la obra para Trabajo diario y «Cargar avance»:
 * - `totales` y `hechas`: cuántas tiene cada tarea y cuántas hay hechas por `unidad:tarea` (contado en la base);
 * - `lista`: los nombres, en orden, por tarea;
 * - `marcadas`: cuáles están hechas, solo donde hay algunas y no todas (si están todas, alcanza con el conteo).
 */
export async function subtareasDeLaObra(db: SupabaseClient, obra: string) {
  const [subtareas, conteos] = await Promise.all([
    todasLasFilas<{ id: string; task_id: string; name: string }>(
      (d, h) => db.from("rubro_subtasks").select("id, task_id, name").eq("project_id", obra).order("sort_order").order("id").range(d, h),
      "las subtareas",
    ),
    todasLasFilas<{ unit_id: string; task_id: string; completed: number }>(
      (d, h) => db.rpc("subtask_counts", { p_project_id: obra }).order("unit_id").order("task_id").range(d, h),
      "las subtareas",
    ),
  ]);
  const totales: Record<string, number> = {};
  const lista: Record<string, { id: string; name: string }[]> = {};
  for (const s of subtareas) {
    totales[s.task_id] = (totales[s.task_id] ?? 0) + 1;
    (lista[s.task_id] ??= []).push({ id: s.id, name: s.name });
  }
  const hechas: Record<string, number> = {};
  const aMedias = new Set<string>();
  for (const fila of conteos) {
    if (fila.completed === 0) continue;
    const par = `${fila.unit_id}:${fila.task_id}`;
    hechas[par] = fila.completed;
    if (fila.completed < (totales[fila.task_id] ?? 0)) aMedias.add(par);
  }
  const marcadas: Record<string, string[]> = {};
  if (aMedias.size > 0) {
    const tildes = await todasLasFilas<{ unit_id: string; task_id: string; subtask_id: string }>(
      (d, h) =>
        db
          .rpc("latest_subtask_entries", { p_project_id: obra })
          .select("unit_id, task_id, subtask_id")
          .eq("progress_state", "completed")
          .order("unit_id")
          .order("subtask_id")
          .range(d, h),
      "las subtareas",
    );
    for (const t of tildes) {
      const par = `${t.unit_id}:${t.task_id}`;
      if (aMedias.has(par)) (marcadas[par] ??= []).push(t.subtask_id);
    }
  }
  return { totales, hechas, lista, marcadas };
}
