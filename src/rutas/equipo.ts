import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  adminsDeEmpresa,
  cargarCatalogo,
  etiquetaDeTipo,
  fichaDeMiembro,
  perfilPorMail,
  ROLES_DE_OBRA,
  SLUG_DE_TIPO,
  SLUG_ROL_CLIENTE,
  TIPOS_DE_USUARIO,
  tipoDelMiembro,
  una,
  type CatalogoDeObra,
  type TipoDeUsuarioDeObra,
} from "../dominio/catalogo";
import { cuposDelEquipo, faltaLugarEnElEquipo, type ResumenDeCuposDeEquipo } from "../dominio/cupos";
import { errorDeMail, ordenarMail } from "../dominio/espejo/validaciones";
import { correoDePedidoDeMejora, enviarCorreo, htmlDeAviso, mailsSeparadosPorComa, origenDelSitio } from "../correo";
import type { Entorno } from "../entorno";
import { ApiError } from "../error";
import { despacharInvitacion, exigirInvitacionPendiente, extrasDeInvitacion, invitacionPendientePorMail, miembroActivoDelEquipo } from "../invitaciones";

/**
 * Equipo de la obra: espejo de app/project/[projectId]/equipo/actions.ts de la app. Mismas
 * validaciones, mensajes, límites del plan y mismo cliente para cada consulta: lo que la
 * app hace con createClient() va con el token de la persona (`db`) y lo que hace con
 * createAdminClient() va con el cliente de servicio (`servicio`). Las respuestas tienen la
 * misma forma que lo que devuelven las server actions.
 */

export type ContextoDeObra = {
  db: SupabaseClient;
  servicio: SupabaseClient;
  env: Entorno;
  obra: string;
  userId: string;
  email: string | null;
};

export type MiembroDelEquipo = {
  memberId: string;
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  roleLabel: string;
  userType: TipoDeUsuarioDeObra | null;
  userTypeLabel: string | null;
  avatarUrl: string | null;
  isYou: boolean;
};

export type InvitacionDelEquipo = {
  invitationId: string;
  firstName: string;
  lastName: string;
  email: string;
  roleLabel: string;
  userType: TipoDeUsuarioDeObra | null;
  userTypeLabel: string | null;
};

const base = (que: string) => new ApiError(502, "base", `No pudimos ${que}. Probá de nuevo.`);
const sinCatalogo = () => new ApiError(502, "catalogo", "No se pudo cargar la configuración del proyecto.");
const sinLimites = () => new ApiError(502, "limites", "No se pudo validar los límites del plan.");

async function catalogo(db: SupabaseClient): Promise<CatalogoDeObra> {
  try {
    return await cargarCatalogo(db);
  } catch {
    throw sinCatalogo();
  }
}

/** Si no entra uno más de este tipo, 409 con el mensaje del plan. */
async function exigirLugar(db: SupabaseClient, obra: string, tipo: TipoDeUsuarioDeObra, sinElMiembro?: string) {
  let falta: string | null;
  try {
    falta = await faltaLugarEnElEquipo(db, obra, tipo, sinElMiembro ? { sinElMiembro } : undefined);
  } catch {
    throw sinLimites();
  }
  if (falta) throw new ApiError(409, "sin_lugar", falta);
}

/* ------------------------------------------------------------------ Lectura */

export async function leerCuposDelEquipo(db: SupabaseClient, obra: string): Promise<ResumenDeCuposDeEquipo | null> {
  try {
    return await cuposDelEquipo(db, obra);
  } catch {
    throw base("leer los lugares del plan");
  }
}

/** Espejo de getProjectTeamData. */
export async function leerEquipo(c: ContextoDeObra) {
  const { db, servicio, obra, userId } = c;
  const [miembrosRes, invitacionesRes, obraRes] = await Promise.all([
    db.from("project_members").select("id, user_id, role_id, user_type_id, first_name, last_name").eq("project_id", obra).eq("is_active", true),
    db.from("project_invitations").select("id, email, first_name, last_name, role_id, user_type_id").eq("project_id", obra).eq("status", "pending"),
    servicio.from("projects").select("company_id").eq("id", obra).maybeSingle(),
  ]);
  if (miembrosRes.error || invitacionesRes.error || obraRes.error) throw base("leer el equipo");

  type FilaMiembro = { id: string; user_id: string; role_id: string; user_type_id: string | null; first_name: string | null; last_name: string | null };
  type FilaInvitacion = { id: string; email: string; first_name: string; last_name: string; role_id: string; user_type_id: string | null };
  const miembros = (miembrosRes.data ?? []) as FilaMiembro[];
  const invitaciones = (invitacionesRes.data ?? []) as FilaInvitacion[];

  const usuarios = miembros.map((m) => m.user_id);
  const roles = [...new Set([...miembros.map((m) => m.role_id), ...invitaciones.map((i) => i.role_id)])];
  const tipos = [
    ...new Set([...miembros, ...invitaciones].map((f) => f.user_type_id).filter((id): id is string => id != null)),
  ];
  const vacio = { data: [], error: null };
  const [perfilesRes, rolesRes, tiposRes] = await Promise.all([
    usuarios.length > 0 ? servicio.from("profiles").select("id, email, avatar_url").in("id", usuarios) : vacio,
    roles.length > 0 ? servicio.from("project_roles").select("id, slug, label, badge").in("id", roles) : vacio,
    tipos.length > 0 ? servicio.from("user_types").select("id, slug, label").in("id", tipos) : vacio,
  ]);
  if (perfilesRes.error || rolesRes.error || tiposRes.error) throw base("leer el equipo");

  const perfilDe = new Map(((perfilesRes.data ?? []) as { id: string; email: string; avatar_url: string | null }[]).map((p) => [p.id, p]));
  const rolDe = new Map(((rolesRes.data ?? []) as { id: string; slug: string; label: string }[]).map((r) => [r.id, r]));
  const tipoDe = new Map(((tiposRes.data ?? []) as { id: string; slug: string; label: string }[]).map((t) => [t.id, t]));

  const members: MiembroDelEquipo[] = miembros
    .filter((m) => rolDe.get(m.role_id)?.slug !== SLUG_ROL_CLIENTE)
    .map((m) => {
      const perfil = perfilDe.get(m.user_id);
      const tipo = tipoDelMiembro(m.user_type_id != null ? tipoDe.get(m.user_type_id) : null);
      return {
        memberId: m.id,
        userId: m.user_id,
        firstName: m.first_name ?? "",
        lastName: m.last_name ?? "",
        email: perfil?.email ?? "",
        roleLabel: rolDe.get(m.role_id)?.label ?? "",
        userType: tipo.userType,
        userTypeLabel: tipo.userTypeLabel,
        avatarUrl: perfil?.avatar_url ?? null,
        isYou: m.user_id === userId,
      };
    });

  // Owner/admin de la empresa que no está en el equipo: puede sumarse.
  const yaEsta = members.some((m) => m.userId === userId);
  const empresa = obraRes.data?.company_id as string | undefined;
  const admins = empresa ? await adminsDeEmpresa(servicio, empresa) : new Set<string>();
  let selfJoin: { firstName: string; lastName: string; email: string } | null = null;
  if (admins.has(userId) && !yaEsta) {
    const { data: perfil } = await servicio.from("profiles").select("first_name, last_name, email").eq("id", userId).maybeSingle();
    selfJoin = { firstName: perfil?.first_name ?? "", lastName: perfil?.last_name ?? "", email: perfil?.email ?? c.email ?? "" };
  }

  const pendingInvitations: InvitacionDelEquipo[] = invitaciones
    .filter((i) => rolDe.get(i.role_id)?.slug !== SLUG_ROL_CLIENTE)
    .map((i) => {
      const tipo = tipoDelMiembro(i.user_type_id != null ? tipoDe.get(i.user_type_id) : null);
      return {
        invitationId: i.id,
        firstName: i.first_name,
        lastName: i.last_name,
        email: i.email,
        roleLabel: rolDe.get(i.role_id)?.label ?? "",
        userType: tipo.userType,
        userTypeLabel: tipo.userTypeLabel,
      };
    });

  const seatSummary = await leerCuposDelEquipo(db, obra);
  return { members, pendingInvitations, seatSummary, selfJoin };
}

/* ------------------------------------------------------------------ Alta */

const tipoDeUsuario = z.enum(TIPOS_DE_USUARIO);
const rolDeObra = z.enum(ROLES_DE_OBRA);

export const cuerpoDeMiembroNuevo = z.object({
  firstName: z.string().max(200),
  lastName: z.string().max(200),
  email: z.string().max(320),
  userType: tipoDeUsuario,
  role: rolDeObra,
});

/** Espejo de addTeamMember: suma directo a un owner/admin de la empresa o manda la invitación. */
export async function agregarAlEquipo(c: ContextoDeObra, datos: z.infer<typeof cuerpoDeMiembroNuevo>) {
  const { db, servicio, env, obra, userId } = c;
  const email = ordenarMail(datos.email);
  const problemaDeMail = errorDeMail(email);
  if (problemaDeMail) throw new ApiError(400, "invalido", problemaDeMail);
  const cat = await catalogo(db);
  const { data: obraFila } = await servicio.from("projects").select("company_id").eq("id", obra).maybeSingle();
  await exigirLugar(db, obra, datos.userType);

  if (await miembroActivoDelEquipo(servicio, obra, email)) {
    throw new ApiError(409, "ya_esta", "Ese usuario ya es miembro del equipo.");
  }

  const roleId = cat.idDeRol[datos.role];
  const userTypeId = cat.idDeTipo[datos.userType];
  const { data: rolFila } = await servicio.from("project_roles").select("label").eq("id", roleId).single();
  const invitacion = {
    firstName: datos.firstName.trim(),
    lastName: datos.lastName.trim(),
    email,
    roleLabel: (rolFila?.label as string | undefined) ?? "",
    userType: datos.userType,
    userTypeLabel: etiquetaDeTipo(datos.userType),
  };

  // Owner/admin de la empresa: entra directo al equipo, sin invitación.
  const perfil = await perfilPorMail(servicio, email);
  if (perfil && obraFila?.company_id) {
    const admins = await adminsDeEmpresa(servicio, obraFila.company_id as string);
    if (admins.has(perfil.id)) {
      const ficha = fichaDeMiembro({ firstName: invitacion.firstName, lastName: invitacion.lastName });
      const { data: insertado, error } = await servicio
        .from("project_members")
        .insert({ project_id: obra, user_id: perfil.id, role_id: roleId, user_type_id: userTypeId, is_active: true, ...ficha })
        .select("id")
        .single();
      if (error || !insertado) throw base("sumar al equipo");

      const pendiente = await invitacionPendientePorMail(servicio, obra, email);
      if (pendiente) {
        await servicio.from("project_invitations").update({ status: "accepted", accepted_at: new Date().toISOString() }).eq("id", pendiente.id);
      }
      const { data: p } = await servicio.from("profiles").select("email, avatar_url").eq("id", perfil.id).maybeSingle();
      const member: MiembroDelEquipo = {
        memberId: insertado.id as string,
        userId: perfil.id,
        firstName: invitacion.firstName,
        lastName: invitacion.lastName,
        email: (p?.email as string | undefined) ?? email,
        roleLabel: invitacion.roleLabel,
        userType: invitacion.userType,
        userTypeLabel: invitacion.userTypeLabel,
        avatarUrl: (p?.avatar_url as string | null | undefined) ?? null,
        isYou: perfil.id === userId,
      };
      return { ok: true as const, kind: "member" as const, member };
    }
  }

  // Ya había una invitación pendiente para ese mail: se actualiza y se reenvía.
  const pendiente = await invitacionPendientePorMail(servicio, obra, email);
  if (pendiente) {
    const actualizado = await servicio
      .from("project_invitations")
      .update({ first_name: invitacion.firstName, last_name: invitacion.lastName, user_type_id: userTypeId, role_id: roleId, invited_by: userId })
      .eq("id", pendiente.id)
      .eq("project_id", obra)
      .eq("status", "pending");
    if (actualizado.error) throw base("guardar la invitación");
    if (pendiente.isClient) await servicio.from("client_invitation_units").delete().eq("invitation_id", pendiente.id);
    await despacharInvitacion(servicio, env, pendiente.id);
    return { ok: true as const, kind: "invitation" as const, invitation: { invitationId: pendiente.id, ...invitacion } };
  }

  const extras = await extrasDeInvitacion();
  const { data: nueva, error } = await db
    .from("project_invitations")
    .insert({
      project_id: obra,
      company_id: obraFila?.company_id ?? null,
      email,
      first_name: invitacion.firstName,
      last_name: invitacion.lastName,
      user_type_id: userTypeId,
      role_id: roleId,
      status: "pending",
      invited_by: userId,
      expires_at: extras.expires_at,
      token_hash: extras.token_hash,
    })
    .select("id, email, first_name, last_name, role_id, user_type_id")
    .single();
  if (error || !nueva) {
    if (error?.code === "23505") throw new ApiError(409, "ya_invitado", "Ya existe una invitación pendiente para ese correo.");
    throw base("guardar la invitación");
  }

  try {
    await despacharInvitacion(servicio, env, nueva.id as string);
  } catch (fallo) {
    // Sin correo no queda una invitación a medias.
    await servicio.from("project_invitations").update({ status: "revoked" }).eq("id", nueva.id as string);
    throw fallo;
  }
  return { ok: true as const, kind: "invitation" as const, invitation: { invitationId: nueva.id as string, ...invitacion } };
}

/* ------------------------------------------------------------------ Invitaciones */

/** Espejo de copyTeamInvitationLink / copyClientInvitationLink: link nuevo, sin correo. */
export async function enlaceDeInvitacion(c: ContextoDeObra, invitacionId: string) {
  await exigirInvitacionPendiente(c.servicio, invitacionId, c.obra);
  const { url } = await despacharInvitacion(c.servicio, c.env, invitacionId, { enviarCorreo: false });
  return { ok: true as const, url };
}

/** Espejo de resendTeamInvitation / resendClientInvitation. */
export async function reenviarInvitacion(c: ContextoDeObra, invitacionId: string) {
  await exigirInvitacionPendiente(c.servicio, invitacionId, c.obra);
  await despacharInvitacion(c.servicio, c.env, invitacionId);
  return { ok: true as const };
}

/** Espejo de revokeTeamInvitation. */
export async function revocarInvitacionDelEquipo(c: ContextoDeObra, invitacionId: string) {
  const r = await c.db.from("project_invitations").update({ status: "revoked" }).eq("id", invitacionId).eq("project_id", c.obra);
  if (r.error) throw base("revocar la invitación");
  return { ok: true as const };
}

/* ------------------------------------------------------------------ Editar y quitar */

async function esDuenoDeLaObra(servicio: SupabaseClient, tipoId: string | null | undefined): Promise<boolean> {
  if (!tipoId) return false;
  const { data } = await servicio.from("user_types").select("slug").eq("id", tipoId).maybeSingle();
  return data?.slug === SLUG_DE_TIPO.Owner;
}

/** Espejo de removeTeamMember: el dueño de la obra no se quita. */
export async function quitarDelEquipo(c: ContextoDeObra, miembroId: string) {
  const { data: miembro } = await c.db
    .from("project_members")
    .select("user_id, user_type_id")
    .eq("id", miembroId)
    .eq("project_id", c.obra)
    .single();
  if (!miembro) throw new ApiError(404, "no_existe", "Miembro no encontrado.");
  if (await esDuenoDeLaObra(c.servicio, miembro.user_type_id as string | null)) {
    throw new ApiError(403, "propietario", "No se puede eliminar al propietario del proyecto.");
  }
  const r = await c.db.from("project_members").update({ is_active: false }).eq("id", miembroId).eq("project_id", c.obra);
  if (r.error) throw base("quitar del equipo");
  return { ok: true as const };
}

export const cuerpoDeCambioDeMiembro = z.object({ userType: tipoDeUsuario, role: rolDeObra });

/** Espejo de updateTeamMember: cambia tipo y rol (sin pasarse del plan). */
export async function editarMiembro(c: ContextoDeObra, miembroId: string, datos: z.infer<typeof cuerpoDeCambioDeMiembro>) {
  const { db, servicio, obra } = c;
  const cat = await catalogo(db);
  const { data: miembro } = await db.from("project_members").select("user_type_id").eq("id", miembroId).eq("project_id", obra).maybeSingle();
  if (await esDuenoDeLaObra(servicio, miembro?.user_type_id as string | null | undefined)) {
    throw new ApiError(403, "propietario", "No se puede editar al propietario de la obra.");
  }
  await exigirLugar(db, obra, datos.userType, miembroId);

  const r = await db
    .from("project_members")
    .update({ role_id: cat.idDeRol[datos.role], user_type_id: cat.idDeTipo[datos.userType] })
    .eq("id", miembroId)
    .eq("project_id", obra);
  if (r.error) throw base("guardar los cambios");

  const rol = await servicio.from("project_roles").select("label").eq("id", cat.idDeRol[datos.role]).single();
  return {
    ok: true as const,
    userType: datos.userType,
    roleLabel: (rol.data?.label as string | undefined) ?? datos.role,
    userTypeLabel: etiquetaDeTipo(datos.userType),
  };
}

/* ------------------------------------------------------------------ Mejora de plan */

const comentarios = z.string().max(5000).optional();
export const cuerpoDePedidoDeMejora = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("userType"), userType: tipoDeUsuario, comments: comentarios }),
  z.object({
    kind: z.literal("surface"),
    planSurfaceMaxM2: z.number().finite(),
    unitsSurfaceM2: z.number().finite(),
    comments: comentarios,
  }),
]);

/** Espejo de submitPlanUpgradeRequest: le avisa a BuildOn por correo que piden más lugares o superficie. */
export async function pedirMejoraDePlan(c: ContextoDeObra, datos: z.infer<typeof cuerpoDePedidoDeMejora>) {
  const { db, env, obra, userId } = c;
  const [obraRes, cupos, perfilRes, suscripcionRes] = await Promise.all([
    db.from("projects").select("name, company:companies ( name )").eq("id", obra).maybeSingle(),
    datos.kind === "userType" ? leerCuposDelEquipo(db, obra) : Promise.resolve(null),
    db.from("profiles").select("first_name, last_name, email").eq("id", userId).maybeSingle(),
    db.from("project_subscriptions").select("plan:subscription_plans ( name )").eq("project_id", obra).eq("status", "active").maybeSingle(),
  ]);
  if (!obraRes.data) throw new ApiError(404, "no_existe", "No se encontró el proyecto.");
  if (datos.kind === "userType" && !cupos) throw new ApiError(409, "sin_plan", "Este proyecto no tiene un plan activo con límites.");

  const empresa = una(obraRes.data.company as { name?: string } | { name?: string }[] | null);
  const plan = una((suscripcionRes.data as { plan: unknown } | null)?.plan as { name?: string } | null);
  const perfil = perfilRes.data;
  const solicitante =
    [perfil?.first_name?.trim(), perfil?.last_name?.trim()].filter(Boolean).join(" ").trim() || c.email || "Usuario sin nombre";
  const comunes = {
    requesterName: solicitante,
    requesterEmail: (perfil?.email as string | undefined) ?? c.email ?? "—",
    companyName: empresa?.name?.trim() || "—",
    projectName: obraRes.data.name as string,
    planName: plan?.name?.trim() || "—",
    comments: datos.comments,
  };
  const contenido =
    datos.kind === "surface"
      ? correoDePedidoDeMejora({ kind: "surface", ...comunes, planSurfaceMaxM2: datos.planSurfaceMaxM2, unitsSurfaceM2: datos.unitsSurfaceM2 })
      : correoDePedidoDeMejora({ kind: "userType", ...comunes, userType: datos.userType, seatSummary: cupos! });

  const destinatarios = mailsSeparadosPorComa(env.LANDING_LEAD_NOTIFICATION_EMAILS);
  if (destinatarios.length === 0) {
    throw new ApiError(500, "config", "No hay destinatarios configurados (LANDING_LEAD_NOTIFICATION_EMAILS).");
  }
  const html = htmlDeAviso({ emailTitle: contenido.emailTitle, heading: contenido.heading, intro: contenido.intro, rows: contenido.rows }, origenDelSitio(env));
  await enviarCorreo(env, { to: destinatarios, subject: contenido.subject, html });
  return { ok: true as const };
}
