import type { SupabaseClient } from "@supabase/supabase-js";
import { columnasDeUbicacion } from "../dominio/ubicacion";
import { z } from "zod";
import { fichaDeMiembro, ROLES_DE_OBRA, SLUG_DE_ROL, SLUG_DE_TIPO, TIPOS_DE_USUARIO, cargarCatalogo, una, type RolDeObra, type TipoDeUsuarioDeObra } from "../dominio/catalogo";
import { baldeDeTipo, limitesDeLaObra, mensajeDeLimite, usoDeLaObra } from "../dominio/cupos";
import { errorDeDatosBasicos, superficieEnM2 } from "../dominio/datosBasicos";
import { seedDefaultPortalMilestonesIfEmpty } from "../dominio/espejo/defaultPortalMilestones";
import { getCatalogUnitType, resolveUnitTypeCategory, unitTypeToDbFields } from "../dominio/espejo/unitTypes";
import { ApiError } from "../error";
import { vencimientoDeInvitacion } from "../invitaciones";
import { enTandas } from "../paginado";
import { leerEstructura, superficieDelPlan } from "./configuracion";

/**
 * Crear obra: espejo de app/projects/new/actions.ts y lib/projects/persistProjectFromDraft.ts
 * de la app. Diferencias a propósito:
 *  - la obra queda en borrador hasta que se guardó todo; recién ahí pasa a activa (la app la
 *    activaba primero: si algo fallaba quedaba a medias y no se podía retomar);
 *  - los ids los pone el servidor y todo se inserta en pocas tandas (menos pedidos a la base);
 *  - solo se puede crear en una empresa de la que la persona es parte;
 *  - las invitaciones quedan creadas y la app pide el envío de cada mail aparte.
 */

export type ContextoDePersona = { db: SupabaseClient; servicio: SupabaseClient; userId: string };

const base = (que: string) => new ApiError(502, "base", `No pudimos ${que}. Probá de nuevo.`);
const falla = (mensaje: string) => new ApiError(400, "invalido", mensaje);

/* ------------------------------------------------------------------ El borrador */

const texto = z.string().max(300);
const unidad = z.looseObject({
  id: texto,
  code: texto,
  type: texto,
  typeCategory: texto.optional(),
  squareMeters: texto,
  roomCount: texto,
  officeSize: texto,
  planUrl: z.string().max(2000).nullish(),
  planRemoved: z.boolean().nullish(),
  renderUrl: z.string().max(2000).nullish(),
  renderRemoved: z.boolean().nullish(),
});
const tarea = z.looseObject({
  id: texto,
  name: texto,
  weightPercent: texto,
  subtasks: z.array(z.looseObject({ id: texto, name: texto })).max(200).optional(),
});
const rubro = z.looseObject({
  id: texto,
  name: texto,
  trackingType: z.enum(["Porcentaje", "Lista de verificación", "Por unidad"]),
  weightPercent: texto,
  tasks: z.array(tarea).max(500),
});
const borrador = z.looseObject({
  companyId: z.string().uuid().nullable(),
  companyName: texto,
  projectName: texto,
  totalSurface: texto,
  location: z.string().max(500),
  startDate: texto,
  endDate: texto,
  workStage: z.enum(["not_started", "in_execution"]),
  floors: z.array(z.looseObject({ id: texto, name: texto, identifier: texto, level: texto, units: z.array(unidad).max(2000) })).max(500),
  groups: z.array(z.looseObject({ id: texto, name: texto, rubros: z.array(rubro).max(500) })).max(200),
  unitTaskExclusions: z.record(z.string(), z.array(z.string().max(120)).max(5000)),
  taskInitialStatuses: z.record(z.string(), z.enum(["pending", "in_progress", "completed"])),
  teamMembers: z
    .array(
      z.looseObject({
        firstName: texto,
        lastName: texto,
        email: z.string().trim().max(320).email(),
        userType: z.enum(TIPOS_DE_USUARIO),
        role: z.enum(ROLES_DE_OBRA),
      }),
    )
    .max(200),
});
type Borrador = z.infer<typeof borrador>;

/** `nuevoId`: el id que la app eligió para una obra nueva; repetir el pedido no la duplica. */
export const cuerpoDeBorrador = z.object({
  draft: borrador,
  stored: z.looseObject({ version: z.literal(1) }),
  projectId: z.string().uuid().nullish(),
  nuevoId: z.string().uuid().nullish(),
});
export const cuerpoDeObraNueva = z.object({
  draft: borrador,
  projectId: z.string().uuid().nullish(),
  nuevoId: z.string().uuid().nullish(),
});

function columnasDeLaObra(d: Borrador) {
  return {
    name: d.projectName.trim() || "Obra sin título",
    location: d.location.trim() || null,
    ...columnasDeUbicacion((d as { ubicacion?: unknown }).ubicacion),
    total_surface_m2: superficieEnM2(d.totalSurface),
    start_date: d.startDate.trim() || null,
    end_date: d.endDate.trim() || null,
    building_type: d.workStage,
  };
}

type ObraEnBorrador = { id: string; company_id: string | null; created_by: string | null };

/** Espejo de assertDraftProjectAccess: existe, sigue en borrador y es tuya (o estás en el equipo). */
async function exigirBorrador({ db, userId }: ContextoDePersona, id: string): Promise<ObraEnBorrador> {
  const { data, error } = await db.from("projects").select("id, status, company_id, created_by").eq("id", id).maybeSingle();
  if (error) throw base("leer el borrador");
  if (!data) throw new ApiError(404, "no_existe", "No se encontró la obra.");
  if (data.status !== "draft") throw new ApiError(409, "ya_creada", "Esta obra ya fue creada.");
  if (data.created_by !== userId) {
    const m = await db.from("project_members").select("id").eq("project_id", id).eq("user_id", userId).eq("is_active", true).maybeSingle();
    if (!m.data) throw new ApiError(403, "sin_permiso", "No tenés permiso para editar este borrador.");
  }
  return data as ObraEnBorrador;
}

async function exigirEmpresa({ db, userId }: ContextoDePersona, empresaId: string): Promise<void> {
  const { data, error } = await db
    .from("company_members")
    .select("company_id")
    .eq("company_id", empresaId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw base("leer la empresa");
  if (!data) throw new ApiError(403, "sin_permiso", "No tenés acceso a esa empresa.");
}

/** La empresa elegida (si sos parte) o una nueva con la persona como owner. */
async function empresaDeLaObra(c: ContextoDePersona, d: Borrador): Promise<string> {
  if (d.companyId) {
    await exigirEmpresa(c, d.companyId);
    return d.companyId;
  }
  const r = await c.db.rpc("create_company_with_owner", {
    p_name: d.companyName.trim() || `Mi Empresa - ${c.userId.slice(0, 8)}`,
    p_legal_name: null,
    p_country: null,
  });
  if (r.error || !r.data) throw base("crear la empresa");
  return r.data as string;
}

/** Espejo de ensureProjectCreatorMembership: quien crea la obra queda como Owner. */
async function sumarAlCreador({ db, servicio, userId }: ContextoDePersona, obra: string): Promise<void> {
  const ya = await db.from("project_members").select("id").eq("project_id", obra).eq("user_id", userId).maybeSingle();
  if (ya.error) throw base("guardar la obra");
  if (ya.data) return;
  const [catalogo, perfil] = await Promise.all([
    cargarCatalogo(db).catch(() => {
      throw base("leer el catálogo");
    }),
    servicio.from("profiles").select("first_name, last_name, phone").eq("id", userId).maybeSingle(),
  ]);
  const r = await db.from("project_members").insert({
    project_id: obra,
    user_id: userId,
    role_id: catalogo.idDeRol.Administrador,
    user_type_id: catalogo.idDeTipo.Owner,
    is_active: true,
    ...fichaDeMiembro({ firstName: perfil.data?.first_name ?? "", lastName: perfil.data?.last_name ?? "", phone: perfil.data?.phone }),
  });
  if (r.error) throw base("guardar la obra");
}

/**
 * La obra en borrador sobre la que se trabaja: la que ya existe o una nueva. Si el pedido se
 * repite con el mismo `nuevoId` (se cortó la señal antes de la respuesta), usa la ya creada.
 */
async function obraEnBorrador(
  c: ContextoDePersona,
  d: Borrador,
  ids: { projectId?: string | null; nuevoId?: string | null },
): Promise<{ id: string; companyId: string }> {
  let existente: ObraEnBorrador | null = null;
  if (ids.projectId) existente = await exigirBorrador(c, ids.projectId);
  else if (ids.nuevoId) {
    const previa = await c.db.from("projects").select("id").eq("id", ids.nuevoId).maybeSingle();
    if (previa.error) throw base("guardar la obra");
    if (previa.data) existente = await exigirBorrador(c, ids.nuevoId);
  }

  if (existente) {
    const companyId = d.companyId ?? existente.company_id;
    if (!companyId) throw falla("Elegí la empresa de la obra.");
    if (companyId !== existente.company_id) await exigirEmpresa(c, companyId);
    await sumarAlCreadorSiEsSuya(c, existente);
    return { id: existente.id, companyId };
  }

  const companyId = await empresaDeLaObra(c, d);
  const id = ids.nuevoId ?? crypto.randomUUID();
  const r = await c.db.from("projects").insert({ id, ...columnasDeLaObra(d), status: "draft", company_id: companyId, created_by: c.userId });
  if (r.error) throw base("guardar la obra");
  try {
    await sumarAlCreador(c, id);
  } catch (error) {
    // Recién creada y vacía: se deshace.
    await c.servicio.from("projects").delete().eq("id", id).eq("created_by", c.userId).eq("status", "draft");
    throw error;
  }
  return { id, companyId };
}

async function sumarAlCreadorSiEsSuya(c: ContextoDePersona, obra: ObraEnBorrador) {
  if (obra.created_by === c.userId) await sumarAlCreador(c, obra.id);
}

async function actualizarObra(db: SupabaseClient, id: string, columnas: object) {
  // Pide la fila: si la RLS no deja actualizar, la base no da error, solo no toca nada.
  const r = await db.from("projects").update(columnas).eq("id", id).select("id");
  if (r.error) throw base("guardar la obra");
  if ((r.data ?? []).length === 0) throw new ApiError(403, "sin_permiso", "No tenés permiso para editar este borrador.");
}

/** Espejo de saveProjectDraft. */
export async function guardarBorrador(c: ContextoDePersona, cuerpo: z.infer<typeof cuerpoDeBorrador>) {
  const { id, companyId } = await obraEnBorrador(c, cuerpo.draft, cuerpo);
  await actualizarObra(c.db, id, { ...columnasDeLaObra(cuerpo.draft), company_id: companyId, setup_draft: cuerpo.stored });
  return { ok: true as const, projectId: id, companyId };
}

/** Lo que necesita la app para retomar un borrador (lo combina con sus funciones de siempre). */
export async function leerBorrador(c: ContextoDePersona, id: string) {
  await exigirBorrador(c, id);
  const [obra, estructura, invitaciones] = await Promise.all([
    c.db
      .from("projects")
      .select("id, setup_draft, cover_url, company_id, name, location, start_date, end_date, total_surface_m2, building_type, companies ( name )")
      .eq("id", id)
      .maybeSingle(),
    leerEstructura(c.db, id),
    c.db
      .from("project_invitations")
      .select("email, first_name, last_name, project_roles ( slug, label ), user_types ( slug )")
      .eq("project_id", id)
      .eq("status", "pending"),
  ]);
  if (obra.error || !obra.data) throw falla("No se pudo cargar el borrador.");
  const { companies, ...fila } = obra.data;
  return {
    obra: { ...fila, companyName: una(companies as { name: string } | { name: string }[] | null)?.name ?? null },
    ...estructura,
    invitaciones: invitaciones.data ?? [],
  };
}

/** Espejo de getProjectPlanSurfaceLimit para el asistente (null: sin plan, o sin acceso). */
export async function superficieDelBorrador(c: ContextoDePersona, id: string): Promise<number | null> {
  try {
    await exigirBorrador(c, id);
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return null;
    throw error;
  }
  return superficieDelPlan(c.db, id);
}

/* ------------------------------------------------------------------ Crear */

function numero(valor: string): number | null {
  let v = valor.trim();
  if (!v) return null;
  v = v.replace(/\s*m2\s*$/i, "").trim();
  v = /^\d{1,3}(\.\d{3})+$/.test(v) ? v.replace(/\./g, "") : v.replace(",", ".");
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const SLUG_DE_UNIDAD: Record<string, string> = {
  Departamento: "departamento",
  Oficina: "oficina",
  SUM: "sum",
  Patio: "patio",
  Piscina: "piscina",
  Terraza: "terraza",
  Estacionamiento: "estacionamiento",
};
const SLUG_DE_SEGUIMIENTO: Record<string, string> = { Porcentaje: "porcentaje", "Lista de verificación": "checklist", "Por unidad": "por_unidad" };
const ESTADO_INICIAL = {
  completed: { progress_state: "completed", status: "submitted" },
  in_progress: { progress_state: "in_progress", status: "submitted" },
} as const;

export type Catalogos = { unidad: Map<string, string>; seguimiento: Map<string, string> };

/** Las filas de la obra a partir del borrador, con ids ya puestos. Pura: se prueba sin base. */
export function filasDeLaObra(d: Borrador, obra: string, userId: string, cat: Catalogos, ahora: string, idNuevo: () => string = () => crypto.randomUUID()) {
  const pisos: object[] = [];
  const unidades: object[] = [];
  const grupos: object[] = [];
  const rubros: object[] = [];
  const tareas: object[] = [];
  const subtareas: object[] = [];
  const asignaciones: object[] = [];
  const avances: object[] = [];
  const idDeUnidad = new Map<string, { id: string; piso: string }>();
  const lista: { borrador: string; id: string; rubro: string }[] = [];

  const exigirId = (mapa: Map<string, string>, slug: string) => {
    const id = mapa.get(slug);
    if (!id) throw new ApiError(502, "catalogo", "No se pudo cargar la configuración del proyecto.");
    return id;
  };

  d.floors.forEach((piso, i) => {
    const pisoId = idNuevo();
    pisos.push({ id: pisoId, project_id: obra, name: piso.name.trim() || `Nivel ${i + 1}`, identifier: piso.identifier.trim() || null, level: piso.level.trim() || null, sort_order: i });
    piso.units.forEach((u, j) => {
      const id = idNuevo();
      idDeUnidad.set(u.id, { id, piso: pisoId });
      unidades.push({
        id,
        project_id: obra,
        floor_id: pisoId,
        unit_type_id: exigirId(cat.unidad, SLUG_DE_UNIDAD[getCatalogUnitType(u.type)] ?? "otro"),
        unit_type: u.type,
        unit_category: resolveUnitTypeCategory(u.type, u.typeCategory),
        code: u.code.trim() || null,
        ...unitTypeToDbFields({ type: u.type, roomCount: u.roomCount, officeSize: u.officeSize }),
        square_meters: superficieEnM2(u.squareMeters),
        sort_order: j,
        plan_url: u.planRemoved ? null : (u.planUrl ?? null),
        render_url: u.renderRemoved ? null : (u.renderUrl ?? null),
      });
    });
  });

  let ordenGrupo = 0;
  for (const g of d.groups) {
    if (!g.name.trim()) continue;
    const grupoId = idNuevo();
    grupos.push({ id: grupoId, project_id: obra, name: g.name.trim(), sort_order: ordenGrupo++ });
    let ordenRubro = 0;
    for (const r of g.rubros) {
      if (!r.name.trim()) continue;
      const rubroId = idNuevo();
      rubros.push({
        id: rubroId,
        project_id: obra,
        group_id: grupoId,
        name: r.name.trim(),
        tracking_type_id: exigirId(cat.seguimiento, SLUG_DE_SEGUIMIENTO[r.trackingType]),
        sort_order: ordenRubro++,
        weight_percent: numero(r.weightPercent),
      });
      r.tasks.forEach((t, i) => {
        if (!t.name.trim()) return;
        const id = idNuevo();
        lista.push({ borrador: t.id, id, rubro: rubroId });
        tareas.push({ id, project_id: obra, rubro_id: rubroId, name: t.name.trim(), weight_percent: numero(t.weightPercent), sort_order: i });
        (t.subtasks ?? [])
          .map((sub) => sub.name.trim())
          .filter(Boolean)
          .forEach((name, orden) => subtareas.push({ id: idNuevo(), project_id: obra, task_id: id, name, sort_order: orden }));
      });
    }
  }

  for (const [borradorId, u] of idDeUnidad) {
    const excluidas = new Set(d.unitTaskExclusions[borradorId] ?? []);
    for (const t of lista) {
      if (excluidas.has(t.borrador)) continue;
      asignaciones.push({ project_id: obra, unit_id: u.id, rubro_task_id: t.id });
      const estado = d.workStage === "in_execution" ? d.taskInitialStatuses[t.borrador] : undefined;
      if (!estado || estado === "pending") continue;
      avances.push({
        project_id: obra,
        floor_id: u.piso,
        unit_id: u.id,
        category_id: t.rubro,
        task_id: t.id,
        created_by: userId,
        ...ESTADO_INICIAL[estado],
        submitted_at: ahora,
      });
    }
  }

  return {
    pisos,
    unidades,
    grupos,
    rubros,
    tareas,
    subtareas,
    asignaciones,
    avances,
    unitIdByDraftId: Object.fromEntries([...idDeUnidad].map(([b, u]) => [b, u.id])),
  };
}

/** Espejo de createProjectFromDraft + persistProjectFromDraft. */
export async function crearObra(c: ContextoDePersona, cuerpo: z.infer<typeof cuerpoDeObraNueva>) {
  const { db, servicio, userId } = c;
  const d = cuerpo.draft;
  const error = errorDeDatosBasicos({ ...d, name: d.projectName }, false);
  if (error) throw falla(error);

  const { id: obra, companyId } = await obraEnBorrador(c, d, cuerpo);

  const [catalogo, tiposDeUnidad, seguimientos, creador, limites] = await Promise.all([
    cargarCatalogo(db).catch(() => {
      throw base("leer el catálogo");
    }),
    db.from("unit_types").select("id, slug"),
    db.from("task_tracking_types").select("id, slug"),
    servicio.from("profiles").select("email").eq("id", userId).maybeSingle(),
    limitesDeLaObra(db, obra),
  ]);
  if (tiposDeUnidad.error || seguimientos.error) throw base("leer el catálogo");
  const porSlug = (filas: { id: string; slug: string }[] | null) => new Map((filas ?? []).map((f) => [f.slug, f.id]));
  const ahora = new Date().toISOString();
  const filas = filasDeLaObra(d, obra, userId, { unidad: porSlug(tiposDeUnidad.data), seguimiento: porSlug(seguimientos.data) }, ahora);

  // El equipo a invitar: sin quien crea la obra y sin repetir mails.
  const mio = creador.data?.email?.trim().toLowerCase() ?? "";
  const equipo = [...new Map(d.teamMembers.map((m) => [m.email.trim().toLowerCase(), m])).entries()].filter(([mail]) => mail !== mio);

  // Primero, que la base deje guardar la obra: recién después se toca el contenido.
  await actualizarObra(db, obra, { ...columnasDeLaObra(d), company_id: companyId });

  // Lo que hubiera quedado de un intento anterior: en orden, para respetar las dependencias.
  for (const tabla of ["project_invitations", "unit_task_assignments"]) {
    const r = await db.from(tabla).delete().eq("project_id", obra);
    if (r.error) throw base("preparar la obra");
  }
  // Los avances iniciales no tienen permiso de borrado para nadie: lo hace el servidor, y solo
  // porque ya se comprobó que la obra está en borrador y que la persona la puede editar.
  const avancesPrevios = await servicio.from("progress_entries").delete().eq("project_id", obra);
  if (avancesPrevios.error) throw base("preparar la obra");
  for (const tabla of ["rubro_groups", "project_floors"]) {
    // En cascada: rubros y tareas; unidades.
    const r = await db.from(tabla).delete().eq("project_id", obra);
    if (r.error) throw base("preparar la obra");
  }
  if (limites) {
    // Después de borrar: las invitaciones de un intento anterior no cuentan.
    const total = await usoDeLaObra(db, obra);
    for (const [, m] of equipo) total[baldeDeTipo(m.userType)] += 1;
    for (const balde of ["admins", "supervisors", "operators", "clients"] as const) {
      if (total[balde] > limites[balde]) throw new ApiError(409, "sin_lugar", mensajeDeLimite(balde, limites[balde]));
    }
  }

  const insertar = async (tabla: string, lista: object[], que: string) => {
    for (const tanda of enTandas(lista)) {
      const r = await db.from(tabla).insert(tanda);
      if (!r.error) continue;
      if (r.error.code === "23505" && tabla === "project_units") throw falla("Ya existe otra unidad con ese código en el proyecto.");
      console.error("crear obra", tabla, r.error);
      throw base(`guardar ${que}`);
    }
  };
  await insertar("project_floors", filas.pisos, "los niveles");
  await insertar("project_units", filas.unidades, "las unidades");
  await insertar("rubro_groups", filas.grupos, "los grupos de rubros");
  await insertar("rubros", filas.rubros, "los rubros");
  await insertar("rubro_tasks", filas.tareas, "las tareas");
  await insertar("rubro_subtasks", filas.subtareas, "las subtareas");
  await insertar("unit_task_assignments", filas.asignaciones, "las asignaciones");
  await insertar("progress_entries", filas.avances, "el estado inicial");
  const invitaciones = equipo.map(([email, m]) => ({
    id: crypto.randomUUID(),
    project_id: obra,
    company_id: companyId,
    email,
    first_name: m.firstName.trim(),
    last_name: m.lastName.trim(),
    user_type_id: catalogo.idDeTipo[m.userType],
    role_id: catalogo.idDeRol[m.role],
    status: "pending",
    invited_by: userId,
    expires_at: vencimientoDeInvitacion(),
  }));
  await insertar("project_invitations", invitaciones, "las invitaciones");
  const hitos = await seedDefaultPortalMilestonesIfEmpty(db, obra);
  if (!hitos.ok) throw base("guardar los hitos");

  await actualizarObra(db, obra, { ...columnasDeLaObra(d), company_id: companyId, status: "active", setup_draft: null });
  return { ok: true as const, projectId: obra, unitIdByDraftId: filas.unitIdByDraftId, invitaciones: invitaciones.map((i) => i.id) };
}

/* ------------------------------------------------------------------ Personas de la empresa */

/** Espejo de getCompanyProjectMembers, pero solo para quien es parte de la empresa. */
export async function personasDeLaEmpresa(c: ContextoDePersona, empresaId: string) {
  await exigirEmpresa(c, empresaId);
  const { servicio, userId } = c;
  const miembros = await servicio
    .from("project_members")
    .select("user_id, joined_at, first_name, last_name, project_roles ( slug, label ), user_types ( slug ), obra:projects!inner ( company_id )")
    .eq("obra.company_id", empresaId)
    .eq("is_active", true)
    .neq("user_id", userId)
    .order("joined_at", { ascending: false });
  if (miembros.error) throw base("leer las personas de la empresa");
  const filas = [...new Map([...(miembros.data ?? [])].reverse().map((m) => [m.user_id as string, m])).values()].sort((a, b) =>
    String(b.joined_at).localeCompare(String(a.joined_at)),
  );
  if (filas.length === 0) return { members: [] };
  const perfiles = await servicio
    .from("profiles")
    .select("id, email, avatar_url")
    .in("id", filas.map((m) => m.user_id as string));
  if (perfiles.error) throw base("leer las personas de la empresa");
  const perfilDe = new Map((perfiles.data ?? []).map((p) => [p.id as string, p]));
  const rolDe = new Map(Object.entries(SLUG_DE_ROL).map(([rol, slug]) => [slug, rol as RolDeObra]));
  const tipoDe = new Map(Object.entries(SLUG_DE_TIPO).map(([tipo, slug]) => [slug, tipo as TipoDeUsuarioDeObra]));

  return {
    members: filas.flatMap((m) => {
      const perfil = perfilDe.get(m.user_id as string);
      if (!perfil?.email) return [];
      const filaRol = una(m.project_roles as { slug: string; label: string } | { slug: string; label: string }[] | null);
      const filaTipo = una(m.user_types as { slug: string } | { slug: string }[] | null);
      const role = rolDe.get(filaRol?.slug ?? "") ?? "Residente";
      return [
        {
          id: m.user_id as string,
          firstName: (m.first_name as string | null) || "",
          lastName: (m.last_name as string | null) || "",
          email: perfil.email as string,
          roleTitle: filaRol?.label ?? role,
          userType: tipoDe.get(filaTipo?.slug ?? "") ?? "Operador",
          role,
          avatarUrl: (perfil.avatar_url as string | null) ?? null,
        },
      ];
    }),
  };
}
