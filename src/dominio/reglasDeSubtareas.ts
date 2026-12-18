import type { SupabaseClient } from "@supabase/supabase-js";
import { todasLasFilas } from "../paginado";

/**
 * Reglas de las subtareas (espejo de lib/projects/reglasDeSubtareas.ts de la app):
 * - se tildan solo con la tarea «En proceso» en ese local;
 * - la tarea se marca «Completado» solo con todas sus subtareas hechas.
 * Plan: docs/plan-etapa-2/subtareas.md de la app.
 */

const clave = (unidad: string, tarea: string) => `${unidad}:${tarea}`;

/** «En proceso»: cargada así, ni bloqueada, ni completada, ni certificada. */
export function estaEnProceso(status: string, progressState: string): boolean {
  return status === "submitted" && progressState === "in_progress";
}

type Subtarea = { id: string; task_id: string };
type Tilde = { unit_id: string; subtask_id: string; progress_state: string };

/**
 * Cuántas subtareas faltan en cada (local, tarea) pedido. Los tildes vienen del más nuevo al
 * más viejo: vale el primero de cada (local, subtarea). Solo vuelven los pares con faltantes.
 */
export function contarFaltantes(
  subtareas: Subtarea[],
  tildesDelMasNuevo: Tilde[],
  pares: { unidad: string; tarea: string }[],
): Map<string, number> {
  const ultimo = new Map<string, boolean>();
  for (const t of tildesDelMasNuevo) {
    const k = clave(t.unit_id, t.subtask_id);
    if (!ultimo.has(k)) ultimo.set(k, t.progress_state === "completed");
  }
  const porTarea = new Map<string, string[]>();
  for (const s of subtareas) porTarea.set(s.task_id, [...(porTarea.get(s.task_id) ?? []), s.id]);
  const faltan = new Map<string, number>();
  for (const { unidad, tarea } of pares) {
    const n = (porTarea.get(tarea) ?? []).filter((sub) => ultimo.get(clave(unidad, sub)) !== true).length;
    if (n > 0) faltan.set(clave(unidad, tarea), n);
  }
  return faltan;
}

/** Lee de la base y cuenta cuántas subtareas faltan por (local, tarea). Clave `unidad:tarea`. */
export async function subtareasQueFaltan(
  db: SupabaseClient,
  obra: string,
  pares: { unidad: string; tarea: string }[],
  /** Tildes que se guardan en este mismo envío: cuentan como los más nuevos. */
  nuevos: Tilde[] = [],
): Promise<Map<string, number>> {
  if (pares.length === 0) return new Map();
  const tareas = [...new Set(pares.map((p) => p.tarea))];
  const unidades = [...new Set(pares.map((p) => p.unidad))];
  const subtareas = await todasLasFilas<Subtarea>(
    (d, h) => db.from("rubro_subtasks").select("id, task_id").eq("project_id", obra).in("task_id", tareas).order("id").range(d, h),
    "las subtareas",
  );
  if (subtareas.length === 0) return new Map();
  const tildes: Tilde[] = await todasLasFilas<Tilde>(
    (d, h) =>
      db
        .from("subtask_progress_entries")
        .select("unit_id, subtask_id, progress_state")
        .eq("project_id", obra)
        .in("task_id", tareas)
        .in("unit_id", unidades)
        .order("created_at", { ascending: false })
        .order("id")
        .range(d, h),
    "las subtareas",
  );
  return contarFaltantes(subtareas, [...nuevos, ...tildes], pares);
}

/** El último avance de cada (local, tarea) pedido. Clave `unidad:tarea`. */
export async function ultimoEstadoPorPar(
  db: SupabaseClient,
  obra: string,
  pares: { unidad: string; tarea: string }[],
): Promise<Map<string, { status: string; progress_state: string }>> {
  const ultimo = new Map<string, { status: string; progress_state: string }>();
  if (pares.length === 0) return ultimo;
  const filas = await todasLasFilas<{ unit_id: string; task_id: string; status: string; progress_state: string }>(
    (d, h) =>
      db
        .from("progress_entries")
        .select("unit_id, task_id, status, progress_state")
        .eq("project_id", obra)
        .in("unit_id", [...new Set(pares.map((p) => p.unidad))])
        .in("task_id", [...new Set(pares.map((p) => p.tarea))])
        .order("created_at", { ascending: false })
        .order("id")
        .range(d, h),
    "el avance",
  );
  for (const f of filas) {
    const k = clave(f.unit_id, f.task_id);
    if (!ultimo.has(k)) ultimo.set(k, { status: f.status, progress_state: f.progress_state });
  }
  return ultimo;
}

/** «Faltan 2 de 5 subtareas»: el aviso cuando se quiere completar una tarea. */
export function avisoDeFaltantes(faltan: number): string {
  return faltan === 1
    ? "Falta 1 subtarea. Para completar la tarea, tienen que estar todas hechas."
    : `Faltan ${faltan} subtareas. Para completar la tarea, tienen que estar todas hechas.`;
}
