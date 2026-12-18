import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ApiError } from "../error";
import { estaEnProceso, ultimoEstadoPorPar } from "../dominio/reglasDeSubtareas";
import { horaDeCarga } from "./avances";

/**
 * Subtareas: la lista de chequeo de una tarea en un local. Espejo de lib/projects/subtareas.ts
 * de la app (mismas lecturas y validaciones). Plan: docs/plan-etapa-2/subtareas.md.
 *
 * Cada tilde es una fila nueva (vale la última por local y subtarea), con el id que pone la
 * app: un envío repetido (se cortó la señal) no duplica nada.
 */

const uuid = z.string().uuid();

export const cuerpoDeSubtareas = z.object({
  hechoEn: z.string().datetime({ offset: true }),
  tildes: z
    .array(
      z.object({
        id: uuid,
        unidadId: uuid,
        tareaId: uuid,
        subtareaId: uuid,
        hecha: z.boolean(),
      }),
    )
    .min(1)
    .max(200),
});
export type CuerpoDeSubtareas = z.infer<typeof cuerpoDeSubtareas>;

export type SubtareasDelLocal = {
  subtareas: { id: string; name: string; sort_order: number }[];
  tildes: { id: string; subtask_id: string; progress_state: string; created_at: string; created_by: string }[];
};

const base = (que: string) => new ApiError(500, "base", `No se pudo ${que}.`);

/** Las subtareas de una tarea y el último tilde de cada una en el local. */
export async function leerSubtareasDelLocal(
  db: SupabaseClient,
  obra: string,
  unidad: string,
  tarea: string,
  unidadesPermitidas: string[] | null,
): Promise<SubtareasDelLocal> {
  if (unidadesPermitidas && !unidadesPermitidas.includes(unidad)) {
    throw new ApiError(404, "no_encontrado", "No encontramos ese local.");
  }
  const [subtareas, tildes] = await Promise.all([
    db.from("rubro_subtasks").select("id, name, sort_order").eq("project_id", obra).eq("task_id", tarea).order("sort_order"),
    db.rpc("latest_subtask_entries", { p_project_id: obra, p_unit_id: unidad, p_task_id: tarea }),
  ]);
  if (subtareas.error || tildes.error) throw base("leer las subtareas");
  return {
    subtareas: subtareas.data ?? [],
    tildes: ((tildes.data ?? []) as SubtareasDelLocal["tildes"]).map(({ id, subtask_id, progress_state, created_at, created_by }) => ({
      id,
      subtask_id,
      progress_state,
      created_at,
      created_by,
    })),
  };
}

/**
 * Guarda tildes y destildes. Cada subtarea tiene que ser de esa tarea y de esta obra, y la
 * tarea tiene que estar «En proceso» en ese local (completada, bloqueada o sin empezar, no).
 */
export async function guardarSubtareas(
  db: SupabaseClient,
  obra: string,
  userId: string,
  cuerpo: CuerpoDeSubtareas,
  unidadesPermitidas: string[] | null,
  ahora: Date,
): Promise<{ guardados: number }> {
  const ids = [...new Set(cuerpo.tildes.map((t) => t.subtareaId))];
  const { data: subtareas, error } = await db.from("rubro_subtasks").select("id, task_id").eq("project_id", obra).in("id", ids);
  if (error) throw base("leer las subtareas");
  const tareaDe = new Map((subtareas ?? []).map((s) => [s.id as string, s.task_id as string]));
  for (const t of cuerpo.tildes) {
    if (tareaDe.get(t.subtareaId) !== t.tareaId) {
      throw new ApiError(400, "invalido", "Una de las subtareas ya no existe. Volvé a abrir la tarea.");
    }
    if (unidadesPermitidas && !unidadesPermitidas.includes(t.unidadId)) {
      throw new ApiError(403, "sin_permiso", "No tenés acceso a ese local.");
    }
  }

  // Un envío repetido (se cortó la señal) vale aunque la tarea ya haya cambiado de estado.
  const yaEstan = await db.from("subtask_progress_entries").select("id").eq("project_id", obra).in("id", cuerpo.tildes.map((t) => t.id));
  if (yaEstan.error) throw base("leer las subtareas");
  const existentes = new Set((yaEstan.data ?? []).map((f) => f.id as string));
  const nuevos = cuerpo.tildes.filter((t) => !existentes.has(t.id));
  if (nuevos.length === 0) return { guardados: cuerpo.tildes.length };

  const estados = await ultimoEstadoPorPar(
    db,
    obra,
    nuevos.map((t) => ({ unidad: t.unidadId, tarea: t.tareaId })),
  );
  for (const t of nuevos) {
    const e = estados.get(`${t.unidadId}:${t.tareaId}`);
    if (!e || !estaEnProceso(e.status, e.progress_state)) {
      throw new ApiError(409, "no_en_proceso", "Para marcar subtareas, la tarea tiene que estar En proceso.");
    }
  }

  const hora = horaDeCarga(cuerpo.hechoEn, ahora);
  const filas = nuevos.map((t) => ({
    id: t.id,
    project_id: obra,
    unit_id: t.unidadId,
    task_id: t.tareaId,
    subtask_id: t.subtareaId,
    status: "submitted",
    progress_state: t.hecha ? "completed" : "pending",
    created_by: userId,
    created_at: hora,
  }));
  // Si el envío se repite, los ids que ya están se saltean.
  const r = await db.from("subtask_progress_entries").upsert(filas, { onConflict: "id", ignoreDuplicates: true });
  if (r.error) {
    console.error("guardar subtareas", r.error);
    throw base("guardar las subtareas");
  }
  return { guardados: cuerpo.tildes.length };
}
