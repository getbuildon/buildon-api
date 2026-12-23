import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ApiError } from "../error";
import { avisoDeFaltantes, subtareasQueFaltan } from "../dominio/reglasDeSubtareas";
import { asignacionesDeLaObra, todasLasFilas } from "../paginado";

/**
 * Cargar avance: espejo de saveCargarAvance y registerProgressAttachments de la app
 * (app/project/[projectId]/trabajo-diario/actions.ts). Mismas validaciones.
 *
 * Pensado para la cola sin señal: la app inventa los ids de cada avance y de cada foto.
 * Si un envío se repite (se cortó la señal en el medio), los ids que ya están se saltean
 * y la respuesta es la misma: nunca se duplica nada.
 */

const uuid = z.string().uuid();

export const cuerpoDeAvance = z.object({
  /** Cuándo se cargó en el dispositivo (ISO). Ordena lo cargado sin señal. */
  hechoEn: z.string().datetime({ offset: true }),
  pisoId: uuid,
  rubroId: uuid,
  tareas: z
    .array(
      z.object({
        tareaId: uuid,
        estado: z.enum(["completed", "in_progress", "blocked"]),
        comentario: z.string().max(2000).nullable(),
        unidades: z
          .array(
            z.object({
              unidadId: uuid,
              avanceId: uuid,
              /** Subtareas que se marcan o desmarcan en esta unidad junto con el avance (no con «Bloqueado»). */
              subtareas: z
                .array(z.object({ id: uuid, subtareaId: uuid, hecha: z.boolean() }))
                .max(200)
                .optional(),
            }),
          )
          .min(1)
          .max(200),
      }),
    )
    .min(1)
    .max(200),
});
export type CuerpoDeAvance = z.infer<typeof cuerpoDeAvance>;

export const cuerpoDeAdjuntos = z.object({
  adjuntos: z
    .array(
      z.object({
        id: uuid,
        avanceId: uuid,
        ruta: z.string().min(1).max(500),
        nombre: z.string().min(1).max(300),
        tipo: z.string().min(1).max(100),
        tamano: z.number().int().nonnegative().max(25 * 1024 * 1024),
      }),
    )
    .min(1)
    .max(400),
});
export type CuerpoDeAdjuntos = z.infer<typeof cuerpoDeAdjuntos>;

const ESTADO_EN_LA_BASE = {
  completed: { progress_state: "completed", status: "submitted" },
  in_progress: { progress_state: "in_progress", status: "submitted" },
  blocked: { progress_state: "in_progress", status: "rejected" },
} as const;

/** Una tarea ya terminada en una unidad no se vuelve a cargar (como la app). */
const estaCerrada = (status: string, progressState: string) => progressState === "completed" || status === "approved";

const MINUTO = 60_000;
const DIAS_HACIA_ATRAS = 30;

/** La hora del dispositivo vale si es razonable; si no (reloj roto), la del servidor. */
export function horaDeCarga(hechoEn: string, ahora: Date): string {
  const t = new Date(hechoEn).getTime();
  const valida = Number.isFinite(t) && t <= ahora.getTime() + 5 * MINUTO && t >= ahora.getTime() - DIAS_HACIA_ATRAS * 24 * 60 * MINUTO;
  return new Date(valida ? t : ahora.getTime()).toISOString();
}

const falla = (mensaje: string) => new ApiError(400, "invalido", mensaje);

export async function guardarAvance(
  db: SupabaseClient,
  obra: string,
  userId: string,
  cuerpo: CuerpoDeAvance,
  ahora: Date,
): Promise<{ avances: { id: string; unidadId: string; tareaId: string }[] }> {
  const pares = cuerpo.tareas.flatMap((t) => t.unidades.map((u) => ({ ...u, tarea: t })));
  const idsPedidos = pares.map((p) => p.avanceId);
  if (new Set(idsPedidos).size !== idsPedidos.length) throw falla("Hay avances repetidos en el envío.");
  const unidadesPedidas = [...new Set(pares.map((p) => p.unidadId))];
  const tareasPedidas = [...new Set(cuerpo.tareas.map((t) => t.tareaId))];

  // ¿Ya llegó antes? Los que existen no se vuelven a escribir.
  const yaEstan = await db.from("progress_entries").select("id, unit_id, task_id").eq("project_id", obra).in("id", idsPedidos);
  if (yaEstan.error) throw new ApiError(502, "base", "No pudimos guardar el avance. Probá de nuevo.");
  const existentes = new Set((yaEstan.data ?? []).map((f) => f.id as string));
  if (existentes.size === idsPedidos.length) {
    return { avances: pares.map((p) => ({ id: p.avanceId, unidadId: p.unidadId, tareaId: p.tarea.tareaId })) };
  }

  const [rubro, tareas, unidades, asignaciones, previos] = await Promise.all([
    db.from("rubros").select("id").eq("id", cuerpo.rubroId).eq("project_id", obra).maybeSingle(),
    db.from("rubro_tasks").select("id, rubro_id").eq("project_id", obra).in("id", tareasPedidas),
    db.from("project_units").select("id, floor_id, code").eq("project_id", obra).in("id", unidadesPedidas),
    asignacionesDeLaObra(db, obra),
    db
      .from("progress_entries")
      .select("id, unit_id, task_id, status, progress_state, created_at")
      .eq("project_id", obra)
      .in("unit_id", unidadesPedidas)
      .in("task_id", tareasPedidas)
      .order("created_at", { ascending: false }),
  ]);
  if (rubro.error || tareas.error || unidades.error || previos.error) {
    throw new ApiError(502, "base", "No pudimos guardar el avance. Probá de nuevo.");
  }
  if (!rubro.data) throw falla("Rubro no encontrado.");

  const delRubro = new Set((tareas.data ?? []).filter((t) => t.rubro_id === cuerpo.rubroId).map((t) => t.id as string));
  if (tareasPedidas.some((t) => !delRubro.has(t))) throw falla("Hay tareas inválidas para el rubro seleccionado.");

  const filasDeUnidades = unidades.data ?? [];
  if (filasDeUnidades.length !== unidadesPedidas.length) throw falla("Una o más unidades no son válidas.");
  if (filasDeUnidades.some((u) => u.floor_id !== cuerpo.pisoId)) throw falla("Las unidades deben pertenecer al nivel seleccionado.");

  const asignadas = new Map<string, Set<string>>();
  for (const a of asignaciones) {
    const set = asignadas.get(a.unit_id as string) ?? new Set<string>();
    set.add(a.rubro_task_id as string);
    asignadas.set(a.unit_id as string, set);
  }
  const hayAsignaciones = asignadas.size > 0;
  if (hayAsignaciones && pares.some((p) => !asignadas.get(p.unidadId)?.has(p.tarea.tareaId))) {
    throw falla("Hay tareas no asignadas a alguna unidad seleccionada.");
  }

  // El último avance de cada tarea en cada unidad (sin contar los de este mismo envío).
  const cerradas = new Set<string>();
  const vistas = new Set<string>();
  for (const f of previos.data ?? []) {
    if (existentes.has(f.id as string)) continue;
    const clave = `${f.unit_id}:${f.task_id}`;
    if (vistas.has(clave)) continue;
    vistas.add(clave);
    if (estaCerrada(f.status as string, f.progress_state as string)) cerradas.add(clave);
  }

  const aGuardar = pares.filter((p) => !existentes.has(p.avanceId) && !cerradas.has(`${p.unidadId}:${p.tarea.tareaId}`));

  // Las subtareas se marcan junto con el avance, y solo hacia «En proceso» o «Completado».
  const tildes = aGuardar.flatMap((p) => (p.subtareas ?? []).map((s) => ({ ...s, unidadId: p.unidadId, tarea: p.tarea })));
  if (tildes.length > 0) {
    if (tildes.some((t) => t.tarea.estado === "blocked")) throw falla("Con la tarea bloqueada no se pueden marcar subtareas.");
    const deLasTareas = await todasLasFilas<{ id: string; task_id: string }>(
      (d, h) =>
        db
          .from("rubro_subtasks")
          .select("id, task_id")
          .eq("project_id", obra)
          .in("task_id", [...new Set(tildes.map((t) => t.tarea.tareaId))])
          .order("id")
          .range(d, h),
      "las subtareas",
    );
    const tareaDe = new Map(deLasTareas.map((s) => [s.id, s.task_id]));
    if (tildes.some((t) => tareaDe.get(t.subtareaId) !== t.tarea.tareaId)) {
      throw falla("Una de las subtareas ya no existe. Volvé a abrir la tarea.");
    }
  }

  // «Completado» solo con todas las subtareas hechas en ese local (contando las de este envío).
  const aCompletar = aGuardar.filter((p) => p.tarea.estado === "completed");
  if (aCompletar.length > 0) {
    const faltan = await subtareasQueFaltan(
      db,
      obra,
      aCompletar.map((p) => ({ unidad: p.unidadId, tarea: p.tarea.tareaId })),
      tildes.map((t) => ({ unit_id: t.unidadId, subtask_id: t.subtareaId, progress_state: t.hecha ? "completed" : "pending" })),
    );
    if (faltan.size > 0) {
      const codigoDe = new Map(filasDeUnidades.map((u) => [u.id as string, (u.code as string | null) ?? null]));
      const locales = [...new Set(aCompletar.filter((p) => faltan.has(`${p.unidadId}:${p.tarea.tareaId}`)).map((p) => p.unidadId))];
      const nombres = locales.map((u) => codigoDe.get(u) ?? "sin código");
      throw new ApiError(
        409,
        "subtareas_pendientes",
        `Faltan subtareas en ${locales.length === 1 ? "el local" : "los locales"} ${nombres.join(", ")}. Para completar una tarea, tienen que estar todas hechas.`,
      );
    }
  }

  const hora = horaDeCarga(cuerpo.hechoEn, ahora);
  const filas = aGuardar
    .map((p) => ({
      id: p.avanceId,
      project_id: obra,
      floor_id: cuerpo.pisoId,
      unit_id: p.unidadId,
      category_id: cuerpo.rubroId,
      task_id: p.tarea.tareaId,
      created_by: userId,
      ...ESTADO_EN_LA_BASE[p.tarea.estado],
      comment: p.tarea.comentario?.trim() || null,
      submitted_at: hora,
    }));

  if (filas.length === 0 && existentes.size === 0) {
    throw falla("Las tareas seleccionadas ya están completadas para estas unidades.");
  }

  // Primero las subtareas: si el envío se corta antes del avance, al repetirlo se guarda todo.
  // Llevan la misma hora que el avance: así el historial las muestra como parte de la carga.
  if (tildes.length > 0) {
    const r = await db.from("subtask_progress_entries").upsert(
      tildes.map((t) => ({
        id: t.id,
        project_id: obra,
        unit_id: t.unidadId,
        task_id: t.tarea.tareaId,
        subtask_id: t.subtareaId,
        status: "submitted",
        progress_state: t.hecha ? "completed" : "pending",
        created_by: userId,
        created_at: hora,
      })),
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (r.error) throw new ApiError(502, "base", "No pudimos guardar el avance. Probá de nuevo.");
  }

  if (filas.length > 0) {
    // ON CONFLICT DO NOTHING: si otro envío igual ganó la carrera, no se duplica.
    const insertado = await db.from("progress_entries").upsert(filas, { onConflict: "id", ignoreDuplicates: true });
    if (insertado.error) throw new ApiError(502, "base", "No pudimos guardar el avance. Probá de nuevo.");
  }

  const guardados = new Set([...existentes, ...filas.map((f) => f.id)]);
  return {
    avances: pares
      .filter((p) => guardados.has(p.avanceId))
      .map((p) => ({ id: p.avanceId, unidadId: p.unidadId, tareaId: p.tarea.tareaId })),
  };
}

export async function registrarAdjuntos(
  db: SupabaseClient,
  obra: string,
  userId: string,
  cuerpo: CuerpoDeAdjuntos,
): Promise<{ adjuntos: number }> {
  // Las fotos de avance se guardan en {obra}/progress/…: no se aceptan rutas de otra obra.
  if (cuerpo.adjuntos.some((a) => !a.ruta.startsWith(`${obra}/progress/`) || a.ruta.includes(".."))) {
    throw falla("Hay fotos con una ubicación inválida.");
  }
  const avancesPedidos = [...new Set(cuerpo.adjuntos.map((a) => a.avanceId))];
  const [avances, obraFila] = await Promise.all([
    db.from("progress_entries").select("id").eq("project_id", obra).in("id", avancesPedidos),
    db.from("projects").select("company_id").eq("id", obra).maybeSingle(),
  ]);
  if (avances.error || obraFila.error) throw new ApiError(502, "base", "No pudimos guardar las fotos. Probá de nuevo.");
  if ((avances.data ?? []).length !== avancesPedidos.length) throw falla("Uno o más avances no son válidos.");
  if (!obraFila.data) throw falla("Proyecto no encontrado.");

  const filas = cuerpo.adjuntos.map((a) => ({
    id: a.id,
    company_id: obraFila.data!.company_id,
    project_id: obra,
    uploaded_by: userId,
    entity_type: "progress_entry",
    entity_id: a.avanceId,
    file_url: a.ruta,
    file_name: a.nombre,
    file_type: a.tipo,
    file_size: a.tamano,
  }));
  const insertado = await db.from("attachments").upsert(filas, { onConflict: "id", ignoreDuplicates: true });
  if (insertado.error) throw new ApiError(502, "base", "No pudimos guardar las fotos. Probá de nuevo.");
  return { adjuntos: filas.length };
}

/**
 * Cambiar el estado de un trabajo cargado: espejo de updateTrabajoDiarioTask. No se edita
 * la fila: se suma un avance nuevo para la misma tarea y unidad (queda el historial).
 * Una tarea certificada solo la cambia quien puede certificar.
 */
export async function cambiarEstado(
  db: SupabaseClient,
  obra: string,
  userId: string,
  avanceId: string,
  cuerpo: {
    nuevoId: string;
    hechoEn: string;
    estado: "completed" | "in_progress" | "blocked";
    comentario: string | null;
    subtareas?: { id: string; subtareaId: string; hecha: boolean }[];
  },
  acceso: { unidades: string[] | null; puedeCertificar: boolean },
  ahora: Date,
): Promise<{ avanceId: string }> {
  const ya = await db.from("progress_entries").select("id").eq("project_id", obra).eq("id", cuerpo.nuevoId).maybeSingle();
  if (ya.error) throw new ApiError(502, "base", "No pudimos guardar el cambio. Probá de nuevo.");
  if (ya.data) return { avanceId: cuerpo.nuevoId };

  const base = await db
    .from("progress_entries")
    .select("id, floor_id, unit_id, category_id, task_id")
    .eq("project_id", obra)
    .eq("id", avanceId)
    .maybeSingle();
  if (base.error) throw new ApiError(502, "base", "No pudimos guardar el cambio. Probá de nuevo.");
  const e = base.data;
  if (!e || !e.unit_id || !e.task_id || !e.floor_id) throw new ApiError(404, "no_existe", "Avance no encontrado.");
  if (acceso.unidades !== null && !acceso.unidades.includes(e.unit_id as string)) {
    throw new ApiError(403, "sin_permiso", "No tenés permiso para editar tareas de este local.");
  }

  const [ultimo, asignaciones] = await Promise.all([
    db.rpc("latest_progress_entries", { p_project_id: obra, p_unit_id: e.unit_id }),
    asignacionesDeLaObra(db, obra),
  ]);
  if (ultimo.error) throw new ApiError(502, "base", "No pudimos guardar el cambio. Probá de nuevo.");
  const certificada = ((ultimo.data ?? []) as { task_id: string; status: string }[]).some(
    (a) => a.task_id === e.task_id && a.status === "approved",
  );
  if (certificada && !acceso.puedeCertificar) {
    throw new ApiError(403, "certificada", "No tenés permiso para cambiar el estado de una tarea certificada.");
  }
  const filas = asignaciones;
  if (filas.length > 0 && !filas.some((a) => a.unit_id === e.unit_id && a.rubro_task_id === e.task_id)) {
    throw falla("La tarea no está asignada a esta unidad.");
  }

  // Las subtareas se marcan con el cambio de estado, y solo hacia «En proceso» o «Completado».
  const tildes = cuerpo.subtareas ?? [];
  if (tildes.length > 0) {
    if (cuerpo.estado === "blocked") throw falla("Con la tarea bloqueada no se pueden marcar subtareas.");
    const deLaTarea = await db
      .from("rubro_subtasks")
      .select("id")
      .eq("project_id", obra)
      .eq("task_id", e.task_id)
      .in("id", [...new Set(tildes.map((t) => t.subtareaId))]);
    if (deLaTarea.error) throw new ApiError(502, "base", "No pudimos guardar el cambio. Probá de nuevo.");
    const validas = new Set((deLaTarea.data ?? []).map((f) => f.id as string));
    if (tildes.some((t) => !validas.has(t.subtareaId))) throw falla("Una de las subtareas ya no existe. Volvé a abrir la tarea.");
  }
  const nuevosTildes = tildes.map((t) => ({
    unit_id: e.unit_id as string,
    subtask_id: t.subtareaId,
    progress_state: t.hecha ? "completed" : "pending",
  }));

  // «Completado» solo con todas las subtareas hechas (contando las de este cambio). Si ya
  // estaba completada, se puede volver a guardar igual (por ejemplo, para sumar un comentario).
  if (cuerpo.estado === "completed") {
    const actual = ((ultimo.data ?? []) as { task_id: string; status: string; progress_state: string }[]).find((a) => a.task_id === e.task_id);
    const yaCompleta = actual ? actual.progress_state === "completed" || actual.status === "approved" : false;
    if (!yaCompleta) {
      const par = { unidad: e.unit_id as string, tarea: e.task_id as string };
      const faltan = (await subtareasQueFaltan(db, obra, [par], nuevosTildes)).get(`${par.unidad}:${par.tarea}`);
      if (faltan) throw new ApiError(409, "subtareas_pendientes", avisoDeFaltantes(faltan));
    }
  }

  const hora = horaDeCarga(cuerpo.hechoEn, ahora);
  // Primero las subtareas: si el envío se corta antes del avance, al repetirlo se guarda todo.
  // Llevan la misma hora que el avance: así el historial las muestra como parte del cambio.
  if (tildes.length > 0) {
    const r = await db.from("subtask_progress_entries").upsert(
      tildes.map((t) => ({
        id: t.id,
        project_id: obra,
        unit_id: e.unit_id,
        task_id: e.task_id,
        subtask_id: t.subtareaId,
        status: "submitted",
        progress_state: t.hecha ? "completed" : "pending",
        created_by: userId,
        created_at: hora,
      })),
      { onConflict: "id", ignoreDuplicates: true },
    );
    if (r.error) throw new ApiError(502, "base", "No pudimos guardar el cambio. Probá de nuevo.");
  }

  const insertado = await db.from("progress_entries").upsert(
    {
      id: cuerpo.nuevoId,
      project_id: obra,
      floor_id: e.floor_id,
      unit_id: e.unit_id,
      category_id: e.category_id,
      task_id: e.task_id,
      created_by: userId,
      ...ESTADO_EN_LA_BASE[cuerpo.estado],
      comment: cuerpo.comentario?.trim() || null,
      submitted_at: hora,
    },
    { onConflict: "id", ignoreDuplicates: true },
  );
  if (insertado.error) throw new ApiError(502, "base", "No pudimos guardar el cambio. Probá de nuevo.");
  return { avanceId: cuerpo.nuevoId };
}
