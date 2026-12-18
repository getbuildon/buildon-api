import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { cargarCatalogo, SLUG_ROL_CLIENTE, type CatalogoDeObra } from "../dominio/catalogo";
import { cuposDeClientes, faltaLugarDeCliente, type ResumenDeCuposDeClientes } from "../dominio/cupos";
import { opcionesDeUnidades, unidadesPorId, type FilaDePiso, type FilaDeUnidad, type OpcionDeUnidad } from "../dominio/etiquetas";
import { errorDeMail, errorDeTelefono, ordenarMail, ordenarTelefono } from "../dominio/espejo/validaciones";
import { ApiError } from "../error";
import { clienteActivoEnObra, despacharInvitacion, extrasDeInvitacion, invitacionPendientePorMail } from "../invitaciones";
import type { ContextoDeObra } from "./equipo";

/**
 * Clientes de la obra: espejo de app/project/[projectId]/clientes/actions.ts de la app.
 * Mismas validaciones, mensajes, límites del plan y mismo cliente para cada consulta
 * (createClient() → `db`, con el token de la persona; createAdminClient() → `servicio`).
 * Las respuestas tienen la misma forma que lo que devuelven las server actions.
 * La app además refresca la página con revalidatePath; acá no hace falta: las pantallas
 * vuelven a pedir los datos.
 */

export type ClienteDeObra = {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  avatarUrl: string | null;
  units: OpcionDeUnidad[];
};

export type InvitacionDeCliente = {
  invitationId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  units: OpcionDeUnidad[];
};

const base = (que: string) => new ApiError(502, "base", `No pudimos ${que}. Probá de nuevo.`);
const falla = (mensaje: string) => new ApiError(400, "invalido", mensaje);

/** Las mismas reglas que la pantalla (lib/validaciones de la app): correo y teléfono. */
function exigirContacto(datos: { email?: string; phone: string | null }) {
  const problema = (datos.email !== undefined ? errorDeMail(datos.email) : undefined) ?? errorDeTelefono(datos.phone);
  if (problema) throw falla(problema);
}

const telefonoOrdenado = (phone: string | null) => (phone ? ordenarTelefono(phone) : "") || null;
const choque = (mensaje: string) => new ApiError(409, "ocupada", mensaje);
/** La tabla client_invitation_units todavía no existe en esa base: la app lo deja pasar. */
const sinTabla = (error: { code?: string } | null) => error?.code === "42P01";

/* ------------------------------------------------------------------ Lectura */

export async function leerCuposDeClientes(db: SupabaseClient, servicio: SupabaseClient, obra: string): Promise<ResumenDeCuposDeClientes | null> {
  try {
    return await cuposDeClientes(db, servicio, obra);
  } catch {
    throw base("leer los lugares del plan");
  }
}

/** Espejo de getProjectClientsData. */
export async function leerClientes(c: ContextoDeObra) {
  const { db, servicio, obra } = c;
  const [pisosRes, unidadesRes, invitacionesRes, rolesRes] = await Promise.all([
    servicio.from("project_floors").select("id, name, identifier, sort_order").eq("project_id", obra).order("sort_order", { ascending: true }),
    servicio.from("project_units").select("id, floor_id, code, sort_order").eq("project_id", obra).order("sort_order", { ascending: true }),
    db.from("project_invitations").select("id, email, first_name, last_name, phone, role_id").eq("project_id", obra).eq("status", "pending"),
    servicio.from("project_roles").select("id, slug"),
  ]);
  if (pisosRes.error || unidadesRes.error || invitacionesRes.error || rolesRes.error) throw base("leer los clientes");

  type FilaInvitacion = { id: string; email: string; first_name: string; last_name: string; phone: string | null; role_id: string };
  const unidades = (unidadesRes.data ?? []) as FilaDeUnidad[];
  const invitaciones = (invitacionesRes.data ?? []) as FilaInvitacion[];
  const unitOptions = opcionesDeUnidades((pisosRes.data ?? []) as FilaDePiso[], unidades);
  const opcionPorId = new Map(unitOptions.map((u) => [u.id, u]));
  const idsDeUnidades = unidades.map((u) => u.id);

  const idsDeInvitaciones = invitaciones.map((i) => i.id);
  const unidadesDeInvitaciones =
    idsDeInvitaciones.length > 0
      ? await servicio.from("client_invitation_units").select("invitation_id, unit_id").in("invitation_id", idsDeInvitaciones)
      : { data: [] };
  const deLaInvitacion = new Map<string, string[]>();
  for (const f of (unidadesDeInvitaciones.data ?? []) as { invitation_id: string; unit_id: string }[]) {
    deLaInvitacion.set(f.invitation_id, [...(deLaInvitacion.get(f.invitation_id) ?? []), f.unit_id]);
  }

  const asignacionesRes =
    idsDeUnidades.length > 0
      ? await servicio.from("unit_clients").select("unit_id, user_id").in("unit_id", idsDeUnidades).eq("status", "active")
      : { data: [], error: null };
  if (asignacionesRes.error) throw base("leer los clientes");
  const asignaciones = (asignacionesRes.data ?? []) as { unit_id: string; user_id: string }[];
  const usuarios = [...new Set(asignaciones.map((a) => a.user_id))];

  const [perfilesRes, fichasRes] =
    usuarios.length > 0
      ? await Promise.all([
          servicio.from("profiles").select("id, email, avatar_url").in("id", usuarios),
          servicio
            .from("project_members")
            .select("user_id, first_name, last_name, phone")
            .eq("project_id", obra)
            .eq("is_active", true)
            .in("user_id", usuarios),
        ])
      : [{ data: [], error: null }, { data: [], error: null }];
  if (perfilesRes.error || fichasRes.error) throw base("leer los clientes");
  const perfilDe = new Map(((perfilesRes.data ?? []) as { id: string; email: string; avatar_url: string | null }[]).map((p) => [p.id, p]));
  const fichaDe = new Map(
    ((fichasRes.data ?? []) as { user_id: string; first_name: string; last_name: string; phone: string | null }[]).map((m) => [m.user_id, m]),
  );
  const delCliente = new Map<string, string[]>();
  for (const a of asignaciones) delCliente.set(a.user_id, [...(delCliente.get(a.user_id) ?? []), a.unit_id]);

  const clients: ClienteDeObra[] = usuarios.flatMap((userId) => {
    const perfil = perfilDe.get(userId);
    const ficha = fichaDe.get(userId);
    if (!perfil && !ficha) return [];
    return [
      {
        userId,
        firstName: ficha?.first_name || "",
        lastName: ficha?.last_name || "",
        email: perfil?.email ?? "",
        phone: ficha?.phone ?? null,
        avatarUrl: perfil?.avatar_url ?? null,
        units: unidadesPorId(delCliente.get(userId) ?? [], opcionPorId),
      },
    ];
  });

  const slugDeRol = new Map(((rolesRes.data ?? []) as { id: string; slug: string }[]).map((r) => [r.id, r.slug]));
  const pendingInvitations: InvitacionDeCliente[] = invitaciones
    .filter((i) => slugDeRol.get(i.role_id) === SLUG_ROL_CLIENTE)
    .map((i) => ({
      invitationId: i.id,
      firstName: i.first_name,
      lastName: i.last_name,
      email: i.email,
      phone: i.phone ?? null,
      units: unidadesPorId(deLaInvitacion.get(i.id) ?? [], opcionPorId),
    }));

  const seatSummary = await leerCuposDeClientes(db, servicio, obra);
  return { clients, pendingInvitations, unitOptions, seatSummary };
}

/* ------------------------------------------------------------------ Unidades */

/**
 * Las unidades elegidas: de esta obra, sin otro cliente activo y sin estar reservadas en
 * otra invitación pendiente (espejo de validateUnitAssignment).
 */
async function validarUnidades(servicio: SupabaseClient, obra: string, ids: string[], sinElUsuario?: string, sinLaInvitacion?: string) {
  if (ids.length === 0) throw falla("Seleccioná al menos una unidad.");

  const deLaObra = await servicio.from("project_units").select("id").eq("project_id", obra).in("id", ids);
  if (deLaObra.error) throw base("validar las unidades");
  if ((deLaObra.data ?? []).length !== ids.length) throw falla("Una o más unidades no son válidas.");

  let activas = servicio.from("unit_clients").select("unit_id, user_id").in("unit_id", ids).eq("status", "active");
  if (sinElUsuario) activas = activas.neq("user_id", sinElUsuario);
  const ocupadas = await activas;
  if (ocupadas.error) throw base("validar las unidades");
  if ((ocupadas.data ?? []).length > 0) throw choque("Una o más unidades ya están asignadas a otro cliente.");

  let reservas = servicio.from("client_invitation_units").select("unit_id, invitation_id").in("unit_id", ids);
  if (sinLaInvitacion) reservas = reservas.neq("invitation_id", sinLaInvitacion);
  const reservadas = await reservas;
  if (reservadas.error) {
    if (sinTabla(reservadas.error)) return;
    throw base("validar las unidades");
  }
  const invitaciones = [...new Set((reservadas.data ?? []).map((f) => f.invitation_id as string))];
  if (invitaciones.length > 0) {
    const pendientes = await servicio.from("project_invitations").select("id").in("id", invitaciones).eq("project_id", obra).eq("status", "pending");
    if (pendientes.error) throw base("validar las unidades");
    if ((pendientes.data ?? []).length > 0) throw choque("Una o más unidades ya están reservadas en otra invitación pendiente.");
  }
}

/** Reemplaza las unidades reservadas por una invitación (replaceInvitationUnits). */
async function reemplazarUnidadesDeInvitacion(servicio: SupabaseClient, invitacionId: string, ids: string[]) {
  const borrado = await servicio.from("client_invitation_units").delete().eq("invitation_id", invitacionId);
  if (borrado.error) {
    if (sinTabla(borrado.error)) return;
    throw base("guardar las unidades");
  }
  if (ids.length === 0) return;
  const insertado = await servicio.from("client_invitation_units").insert(ids.map((unit_id) => ({ invitation_id: invitacionId, unit_id })));
  if (insertado.error && !sinTabla(insertado.error)) throw base("guardar las unidades");
}

/**
 * Deja al cliente con exactamente esas unidades activas (espejo de syncClientUnits).
 * Ojo, igual que la app: desactiva las unidades activas de la persona que no estén en la
 * lista, sin mirar de qué obra son.
 */
async function sincronizarUnidadesDelCliente(servicio: SupabaseClient, obra: string, userId: string, ids: string[]) {
  // Solo las unidades de ESTA obra: un cliente puede tener unidades en otras obras y no
  // se tocan (antes se desactivaban todas las que no estaban en la lista).
  const actuales = await servicio
    .from("unit_clients")
    .select("unit_id, status, unidad:project_units!inner ( project_id )")
    .eq("user_id", userId)
    .eq("status", "active")
    .eq("unidad.project_id", obra);
  if (actuales.error) throw base("guardar las unidades");
  const hoy = new Set((actuales.data ?? []).map((f) => f.unit_id as string));
  const despues = new Set(ids);
  const apagar = [...hoy].filter((id) => !despues.has(id));
  const prender = [...despues].filter((id) => !hoy.has(id));

  if (apagar.length > 0) {
    const r = await servicio
      .from("unit_clients")
      .update({ status: "disabled", revoked_at: new Date().toISOString() })
      .eq("user_id", userId)
      .in("unit_id", apagar)
      .eq("status", "active");
    if (r.error) throw base("guardar las unidades");
  }
  for (const unitId of prender) {
    const { data: existente } = await servicio.from("unit_clients").select("id, status").eq("user_id", userId).eq("unit_id", unitId).maybeSingle();
    if (existente?.status === "disabled") {
      const r = await servicio.from("unit_clients").update({ status: "active", revoked_at: null }).eq("id", existente.id as string);
      if (r.error) throw base("guardar las unidades");
    } else if (!existente) {
      const r = await servicio.from("unit_clients").insert({ unit_id: unitId, user_id: userId, status: "active" });
      if (r.error) throw base("guardar las unidades");
    }
  }
}

async function catalogo(db: SupabaseClient): Promise<CatalogoDeObra> {
  try {
    return await cargarCatalogo(db);
  } catch {
    throw new ApiError(502, "catalogo", "No se pudo cargar la configuración del proyecto.");
  }
}

/* ------------------------------------------------------------------ Alta y edición */

const texto = z.string().max(200);
const telefono = z.string().max(60).nullable();
const unidades = z.array(z.string().uuid()).max(500);

export const cuerpoDeInvitacionDeCliente = z.object({
  firstName: texto,
  lastName: texto,
  email: z.string().max(320),
  phone: telefono,
  unitIds: unidades,
});

export const cuerpoDeCliente = z.object({ firstName: texto, lastName: texto, phone: telefono, unitIds: unidades });

/** Espejo de addProjectClientInvitation: invita (o reinvita) a un cliente con sus unidades. */
export async function invitarCliente(c: ContextoDeObra, datos: z.infer<typeof cuerpoDeInvitacionDeCliente>) {
  const { db, servicio, env, obra, userId } = c;
  exigirContacto(datos);
  const email = ordenarMail(datos.email);

  if (await clienteActivoEnObra(servicio, obra, email)) throw new ApiError(409, "ya_esta", "Ese correo ya está registrado como cliente.");
  const pendiente = await invitacionPendientePorMail(servicio, obra, email);
  await validarUnidades(servicio, obra, datos.unitIds, undefined, pendiente?.id);
  const cat = await catalogo(db);

  let falta: string | null;
  try {
    falta = await faltaLugarDeCliente(db, servicio, obra);
  } catch {
    throw new ApiError(502, "limites", "No se pudo validar los límites del plan.");
  }
  if (falta) throw new ApiError(409, "sin_lugar", falta);

  const roleId = cat.idDeRol.Cliente;
  const userTypeId = cat.idDeTipo.Cliente;
  const ficha = { first_name: datos.firstName.trim(), last_name: datos.lastName.trim(), phone: telefonoOrdenado(datos.phone) };

  if (pendiente) {
    const r = await servicio
      .from("project_invitations")
      .update({ ...ficha, user_type_id: userTypeId, role_id: roleId, invited_by: userId })
      .eq("id", pendiente.id)
      .eq("project_id", obra)
      .eq("status", "pending");
    if (r.error) throw base("guardar la invitación");
    await reemplazarUnidadesDeInvitacion(servicio, pendiente.id, datos.unitIds);
    await despacharInvitacion(servicio, env, pendiente.id);

    const creada = (await leerClientes(c)).pendingInvitations.find((i) => i.invitationId === pendiente.id);
    if (!creada) throw base("cargar la invitación");
    return { ok: true as const, kind: "invitation" as const, invitation: creada };
  }

  const { data: obraFila } = await servicio.from("projects").select("company_id").eq("id", obra).single();
  const extras = await extrasDeInvitacion();
  const { data: nueva, error } = await db
    .from("project_invitations")
    .insert({
      project_id: obra,
      company_id: obraFila?.company_id ?? null,
      email,
      ...ficha,
      user_type_id: userTypeId,
      role_id: roleId,
      status: "pending",
      invited_by: userId,
      expires_at: extras.expires_at,
      token_hash: extras.token_hash,
    })
    .select("id, email, first_name, last_name, phone")
    .single();
  if (error || !nueva) {
    if (error?.code === "23505") throw new ApiError(409, "ya_invitado", "Ya existe una invitación pendiente para ese correo.");
    throw base("guardar la invitación");
  }
  const id = nueva.id as string;

  try {
    await reemplazarUnidadesDeInvitacion(servicio, id, datos.unitIds);
  } catch (fallo) {
    await servicio.from("project_invitations").update({ status: "revoked" }).eq("id", id);
    throw fallo;
  }
  try {
    await despacharInvitacion(servicio, env, id);
  } catch (fallo) {
    // Sin correo no queda una invitación a medias ni unidades reservadas.
    await servicio.from("project_invitations").update({ status: "revoked" }).eq("id", id);
    await servicio.from("client_invitation_units").delete().eq("invitation_id", id);
    throw fallo;
  }

  const datosNuevos = await leerClientes(c);
  const creada: InvitacionDeCliente = datosNuevos.pendingInvitations.find((i) => i.invitationId === id) ?? {
    invitationId: id,
    firstName: nueva.first_name as string,
    lastName: nueva.last_name as string,
    email: nueva.email as string,
    phone: (nueva.phone as string | null) ?? null,
    units: unidadesPorId(datos.unitIds, new Map(datosNuevos.unitOptions.map((u) => [u.id, u]))),
  };
  return { ok: true as const, kind: "invitation" as const, invitation: creada };
}

/** Espejo de updateProjectClientInvitation: corrige los datos y las unidades de una invitación pendiente. */
export async function editarInvitacionDeCliente(c: ContextoDeObra, invitacionId: string, datos: z.infer<typeof cuerpoDeInvitacionDeCliente>) {
  const { db, servicio, obra } = c;
  exigirContacto(datos);
  await validarUnidades(servicio, obra, datos.unitIds, undefined, invitacionId);

  const { data: inv, error } = await db
    .from("project_invitations")
    .update({
      email: ordenarMail(datos.email),
      first_name: datos.firstName.trim(),
      last_name: datos.lastName.trim(),
      phone: telefonoOrdenado(datos.phone),
    })
    .eq("id", invitacionId)
    .eq("project_id", obra)
    .eq("status", "pending")
    .select("id, email, first_name, last_name, phone")
    .single();
  if (error || !inv) {
    if (!error || error.code === "PGRST116") throw new ApiError(404, "no_existe", "Invitación no encontrada.");
    if (error.code === "23505") throw new ApiError(409, "ya_invitado", "Ya existe una invitación pendiente para ese correo.");
    throw base("guardar la invitación");
  }

  await reemplazarUnidadesDeInvitacion(servicio, invitacionId, datos.unitIds);
  const editada = (await leerClientes(c)).pendingInvitations.find((i) => i.invitationId === invitacionId);
  if (!editada) throw base("cargar la invitación actualizada");
  return { ok: true as const, invitation: editada };
}

/** Espejo de updateProjectClient: corrige la ficha y las unidades de un cliente. */
export async function editarCliente(c: ContextoDeObra, clienteId: string, datos: z.infer<typeof cuerpoDeCliente>) {
  const { servicio, obra } = c;
  exigirContacto(datos);
  await validarUnidades(servicio, obra, datos.unitIds, clienteId);

  const r = await servicio
    .from("project_members")
    .update({ first_name: datos.firstName.trim(), last_name: datos.lastName.trim(), phone: telefonoOrdenado(datos.phone) })
    .eq("project_id", obra)
    .eq("user_id", clienteId)
    .eq("is_active", true);
  if (r.error) throw base("guardar el cliente");
  await sincronizarUnidadesDelCliente(servicio, obra, clienteId, datos.unitIds);

  const editado = (await leerClientes(c)).clients.find((x) => x.userId === clienteId);
  if (!editado) throw base("cargar el cliente actualizado");
  return { ok: true as const, client: editado };
}

/* ------------------------------------------------------------------ Revocar y quitar */

/** Espejo de revokeClientInvitation: revoca y libera las unidades reservadas. */
export async function revocarInvitacionDeCliente(c: ContextoDeObra, invitacionId: string) {
  const r = await c.db.from("project_invitations").update({ status: "revoked" }).eq("id", invitacionId).eq("project_id", c.obra);
  if (r.error) throw base("revocar la invitación");
  await c.servicio.from("client_invitation_units").delete().eq("invitation_id", invitacionId);
  return { ok: true as const };
}

/** Espejo de removeProjectClient: le saca el acceso a todas las unidades de esta obra. */
export async function quitarCliente(c: ContextoDeObra, clienteId: string) {
  const { data: unidadesDeLaObra } = await c.db.from("project_units").select("id").eq("project_id", c.obra);
  const ids = (unidadesDeLaObra ?? []).map((u) => u.id as string);
  if (ids.length > 0) {
    const r = await c.db
      .from("unit_clients")
      .update({ status: "disabled", revoked_at: new Date().toISOString() })
      .in("unit_id", ids)
      .eq("user_id", clienteId);
    if (r.error) throw base("quitar al cliente");
  }
  return { ok: true as const };
}
