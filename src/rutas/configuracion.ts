import type { SupabaseClient } from "@supabase/supabase-js";
import { columnasDeUbicacion } from "../dominio/ubicacion";
import { z } from "zod";
import { una } from "../dominio/catalogo";
import { errorDeDatosBasicos, superficieEnM2 } from "../dominio/datosBasicos";
import { syncProjectRubros } from "../dominio/espejo/syncProjectRubros";
import { syncProjectStructure } from "../dominio/espejo/syncProjectStructure";
import { formatTotalSurfaceFromNumber } from "../dominio/espejo/totalSurfaceInput";
import { ApiError } from "../error";
import { enTandas, todasLasFilas } from "../paginado";

/**
 * Configuración de la obra: espejo de app/project/[projectId]/configuracion/actions.ts de la
 * app (misma forma de respuesta). Todo con el token de la persona: la RLS exige poder
 * configurar la obra.
 */

const base = (que: string) => new ApiError(502, "base", `No pudimos ${que}. Probá de nuevo.`);
const falla = (mensaje: string) => new ApiError(400, "invalido", mensaje);

/* ------------------------------------------------------------------ Lectura */

/** Límite de superficie del plan activo (null: sin plan o sin límite). */
export async function superficieDelPlan(db: SupabaseClient, obra: string): Promise<number | null> {
  const { data, error } = await db
    .from("project_subscriptions")
    .select("plan:subscription_plans ( surface_max_m2 )")
    .eq("project_id", obra)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw base("leer el plan");
  const max = una(data?.plan as { surface_max_m2: number | null } | { surface_max_m2: number | null }[] | null)?.surface_max_m2;
  return max && max > 0 ? max : null;
}

type Ordenada = { sort_order: number | null };
const porOrden = (a: Ordenada, b: Ordenada) => (a.sort_order ?? 0) - (b.sort_order ?? 0);
type FilaSubtarea = Ordenada & { id: string; name: string };
type FilaTarea = Ordenada & { id: string; name: string; description: string | null; weight_percent: number | null; rubro_subtasks: FilaSubtarea[] | null };
type FilaRubro = Ordenada & { id: string; name: string; tracking_scope: string; weight_percent: number | null; rubro_tasks: FilaTarea[] | null };
type FilaGrupo = { id: string; name: string; sort_order: number; rubros: FilaRubro[] | null };
type FilaUnidadDeObra = Record<"id" | "floor_id" | "code" | "name" | "unit_type" | "unit_category" | "room_count" | "square_meters" | "plan_url" | "render_url" | "sort_order", unknown>;

/** Niveles, unidades, rubros y qué tarea va en qué unidad (lo usan Configuración y los borradores). */
export async function leerEstructura(db: SupabaseClient, obra: string) {
  const [floors, unidades, grupos, asignaciones] = await Promise.all([
    todasLasFilas<object>(
      (d, h) => db.from("project_floors").select("id, name, identifier, level, sort_order").eq("project_id", obra).order("sort_order").order("id").range(d, h),
      "los niveles",
    ),
    todasLasFilas<FilaUnidadDeObra>(
      (d, h) =>
        db
          .from("project_units")
          .select("id, floor_id, code, name, unit_type, unit_category, room_count, square_meters, plan_url, render_url, sort_order")
          .eq("project_id", obra)
          .order("sort_order")
          .order("id")
          .range(d, h),
      "las unidades",
    ),
    todasLasFilas<FilaGrupo>(
      (d, h) =>
        db
          .from("rubro_groups")
          .select(
            "id, name, sort_order, rubros (id, name, tracking_scope, sort_order, weight_percent, rubro_tasks (id, name, description, sort_order, weight_percent, rubro_subtasks (id, name, sort_order)))",
          )
          .eq("project_id", obra)
          .order("sort_order")
          .order("id")
          .range(d, h),
      "los rubros",
    ),
    todasLasFilas<{ unit_id: string; rubro_task_id: string }>(
      (d, h) =>
        db.from("unit_task_assignments").select("unit_id, rubro_task_id").eq("project_id", obra).order("unit_id").order("rubro_task_id").range(d, h),
      "las tareas asignadas",
    ),
  ]);

  const byUnit: Record<string, string[]> = {};
  for (const a of asignaciones) (byUnit[a.unit_id] ??= []).push(a.rubro_task_id);

  return {
    floors,
    units: unidades.map(({ room_count, square_meters, ...u }) => ({ ...u, rooms: room_count, area_m2: square_meters })),
    groups: grupos.map((g) => ({
      id: g.id,
      name: g.name,
      sort_order: g.sort_order,
      rubros: [...(g.rubros ?? [])].sort(porOrden).map((r) => ({
        id: r.id,
        name: r.name,
        description: null,
        tracking_scope: r.tracking_scope,
        sort_order: r.sort_order,
        weight_percent: r.weight_percent ?? null,
        tasks: [...(r.rubro_tasks ?? [])].sort(porOrden).map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description ?? null,
          sort_order: t.sort_order,
          default_weight: t.weight_percent ?? null,
          subtasks: [...(t.rubro_subtasks ?? [])].sort(porOrden).map(({ id, name, sort_order }) => ({ id, name, sort_order })),
        })),
      })),
    })),
    assignments: { byUnit },
  };
}

/**
 * Qué tareas ya tienen avance cargado en cada unidad (unidad → tareas, sin repetir). Sirve para
 * avisar antes de quitar algo que ya tiene avance. Espejo de loadTasksWithProgressByUnit.
 */
export async function tareasConAvance(db: SupabaseClient, obra: string): Promise<Record<string, string[]>> {
  const filas = await todasLasFilas<{ unit_id: string; task_id: string }>(
    (d, h) => db.from("progress_entries").select("unit_id, task_id").eq("project_id", obra).order("unit_id").order("task_id").order("id").range(d, h),
    "el avance cargado",
  );
  const porUnidad: Record<string, Set<string>> = {};
  for (const f of filas) (porUnidad[f.unit_id] ??= new Set()).add(f.task_id);
  return Object.fromEntries(Object.entries(porUnidad).map(([unidad, tareas]) => [unidad, [...tareas].sort()]));
}

/** Espejo de getConfigPageData. */
export async function leerConfiguracion(db: SupabaseClient, obra: string) {
  const [proyecto, planSurfaceMaxM2, estructura, conAvance] = await Promise.all([
    db
      .from("projects")
      .select("id, name, location, start_date, end_date, total_surface_m2, cover_url, image_url, company_id, config_version, companies(name, logo_url)")
      .eq("id", obra)
      .maybeSingle(),
    superficieDelPlan(db, obra).catch(() => null),
    leerEstructura(db, obra),
    tareasConAvance(db, obra),
  ]);
  if (proyecto.error || !proyecto.data) throw base("leer la obra");
  const p = proyecto.data;
  const empresa = una(p.companies as { name: string; logo_url: string | null } | { name: string; logo_url: string | null }[] | null);
  return {
    project: {
      id: p.id as string,
      name: (p.name as string | null) ?? "",
      location: (p.location as string | null) ?? "",
      startDate: (p.start_date as string | null) ?? "",
      endDate: (p.end_date as string | null) ?? "",
      totalSurface: formatTotalSurfaceFromNumber(p.total_surface_m2 as number | null),
      companyId: (p.company_id as string | null) ?? null,
      companyName: empresa?.name ?? null,
      companyLogoUrl: empresa?.logo_url ?? null,
      coverUrl: ((p.cover_url ?? p.image_url) as string | null) ?? null,
    },
    planSurfaceMaxM2,
    ...estructura,
    conAvance,
    /** De qué versión parte quien edita: se manda al guardar (versionDeObra.ts). */
    configVersion: Number(p.config_version ?? 0),
  };
}

/* ------------------------------------------------------------------ Guardado */

const texto = z.string().max(300);
const peso = z.number().finite().nullable();
const idOpcional = z.string().max(120).optional();

export const cuerpoDeDatosBasicos = z.object({
  name: texto,
  location: z.string().max(500),
  startDate: z.string().max(20),
  endDate: z.string().max(20),
  totalSurface: z.string().max(40),
  /** Ubicación exacta de la dirección elegida; null = escrita a mano; sin el campo = no se tocó. */
  ubicacion: z.unknown().optional(),
});

export async function guardarDatosBasicos(db: SupabaseClient, obra: string, d: z.infer<typeof cuerpoDeDatosBasicos>) {
  const error = errorDeDatosBasicos(d, true);
  if (error) throw falla(error);
  const r = await db
    .from("projects")
    .update({
      name: d.name.trim(),
      location: d.location.trim(),
      ...columnasDeUbicacion(d.ubicacion),
      start_date: d.startDate.trim(),
      end_date: d.endDate.trim(),
      total_surface_m2: superficieEnM2(d.totalSurface),
    })
    .eq("id", obra);
  if (r.error) throw base("guardar la obra");
  return { ok: true as const };
}

export const cuerpoDeEstructura = z.object({
  floors: z
    .array(
      z.object({
        id: idOpcional,
        name: texto,
        identifier: texto.nullable(),
        level: texto.nullable(),
        units: z
          .array(
            z.object({
              id: idOpcional,
              code: texto,
              name: texto.nullable(),
              unit_type: texto.nullable(),
              unit_category: texto.nullable(),
              room_count: z.number().int().min(0).max(1000).nullable(),
              area_m2: z.number().finite().min(0).nullable(),
            }),
          )
          .max(2000),
      }),
    )
    .max(500),
});

export async function guardarEstructura(db: SupabaseClient, obra: string, d: z.infer<typeof cuerpoDeEstructura>) {
  const r = await syncProjectStructure(db, obra, d.floors);
  if (!r.ok) throw falla(r.error);
  return r;
}

export const cuerpoDeRubros = z.object({
  groups: z
    .array(
      z.object({
        id: idOpcional,
        name: texto,
        rubros: z
          .array(
            z.object({
              id: idOpcional,
              name: texto,
              weight_percent: peso,
              tasks: z
                .array(
                  z.object({
                    id: idOpcional,
                    name: texto,
                    default_weight: peso,
                    // Opcional: sin la lista, las subtareas quedan como están.
                    subtasks: z.array(z.object({ id: z.string().uuid(), name: texto })).max(200).optional(),
                  }),
                )
                .max(500),
            }),
          )
          .max(500),
      }),
    )
    .max(200),
});

export async function guardarRubros(db: SupabaseClient, obra: string, d: z.infer<typeof cuerpoDeRubros>) {
  const r = await syncProjectRubros(db, obra, d.groups);
  if (!r.ok) throw falla(r.error);
  return r;
}

const porUnidad = z.record(z.string().uuid(), z.array(z.string().uuid()).max(5000));
/** Solo lo que cambió: qué tareas se suman y cuáles se sacan en cada unidad. */
export const cuerpoDeAsignaciones = z.object({ altas: porUnidad, bajas: porUnidad });

export async function guardarAsignaciones(db: SupabaseClient, obra: string, d: z.infer<typeof cuerpoDeAsignaciones>) {
  const altas = Object.entries(d.altas).flatMap(([unit_id, tareas]) =>
    [...new Set(tareas)].map((rubro_task_id) => ({ project_id: obra, unit_id, rubro_task_id })),
  );
  if (altas.length > 0) {
    // Que las unidades y las tareas sean de esta obra.
    const [unidades, tareas] = await Promise.all([
      todasLasFilas<{ id: string }>((a, b) => db.from("project_units").select("id").eq("project_id", obra).order("id").range(a, b), "las unidades"),
      todasLasFilas<{ id: string }>((a, b) => db.from("rubro_tasks").select("id").eq("project_id", obra).order("id").range(a, b), "las tareas"),
    ]);
    const hayUnidad = new Set(unidades.map((u) => u.id));
    const hayTarea = new Set(tareas.map((t) => t.id));
    if (altas.some((a) => !hayUnidad.has(a.unit_id) || !hayTarea.has(a.rubro_task_id))) {
      throw falla("Alguna unidad o tarea ya no existe en la obra. Actualizá la página y probá de nuevo.");
    }
  }

  // Las bajas, agrupando las unidades que sacan las mismas tareas: pocos pedidos.
  const grupos = new Map<string, { unidades: string[]; tareas: string[] }>();
  for (const [unidad, lista] of Object.entries(d.bajas)) {
    const tareas = [...new Set(lista)].sort();
    if (tareas.length === 0) continue;
    const clave = tareas.join();
    const grupo = grupos.get(clave) ?? { unidades: [], tareas };
    grupo.unidades.push(unidad);
    grupos.set(clave, grupo);
  }
  let borradas = 0;
  for (const { unidades, tareas } of grupos.values()) {
    for (const us of enTandas(unidades, 80)) {
      for (const ts of enTandas(tareas, 80)) {
        const r = await db.from("unit_task_assignments").delete().eq("project_id", obra).in("unit_id", us).in("rubro_task_id", ts);
        if (r.error) throw base("guardar las asignaciones");
        borradas += us.length * ts.length;
      }
    }
  }
  for (const tanda of enTandas(altas)) {
    const r = await db.from("unit_task_assignments").upsert(tanda, { onConflict: "unit_id,rubro_task_id", ignoreDuplicates: true });
    if (r.error) throw base("guardar las asignaciones");
  }
  return { ok: true as const, inserted: altas.length, deleted: borradas, unchanged: 0 };
}
