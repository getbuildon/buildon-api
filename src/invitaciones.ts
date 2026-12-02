import type { SupabaseClient } from "@supabase/supabase-js";
import { perfilPorMail, SLUG_ROL_CLIENTE, una } from "./dominio/catalogo";
import { enviarCorreo, htmlDeInvitacion, origenDelSitio, textosDeInvitacion, type DatosDeInvitacion } from "./correo";
import type { Entorno } from "./entorno";
import { ApiError } from "./error";

/**
 * Invitaciones a una obra: espejo de lib/invitations/projectInvitationService.ts de la app
 * (token, hash, vencimiento, link de aceptación, envío y búsquedas). Mismas reglas: token
 * de 32 bytes al azar en hex, se guarda solo su SHA-256 en hex, vence a los 7 días. Cada
 * envío (o copia del link) genera un token nuevo y el anterior deja de servir.
 * Todo con el cliente de servicio, como la app (createAdminClient).
 */

const DIAS_DE_VIGENCIA = 7;
const DIA_MS = 24 * 60 * 60 * 1000;

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

export function crearToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hashDeToken(token: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
}

export function vencimientoDeInvitacion(ahora = Date.now()): string {
  return new Date(ahora + DIAS_DE_VIGENCIA * DIA_MS).toISOString();
}

/** Token nuevo con su hash y su vencimiento (buildInvitationInsertExtras). */
export async function extrasDeInvitacion(ahora = Date.now()) {
  const token = crearToken();
  return { token, expires_at: vencimientoDeInvitacion(ahora), token_hash: await hashDeToken(token) };
}

export function rutaDeAceptacion(invitacionId: string, token: string): string {
  return `/invite/setup?${new URLSearchParams({ invitation: invitacionId, token }).toString()}`;
}

export function urlDeAceptacion(origen: string, invitacionId: string, token: string): string {
  return `${origen}${rutaDeAceptacion(invitacionId, token)}`;
}

type ConEtiqueta = { slug?: string; label?: string } | { slug?: string; label?: string }[] | null | undefined;
const slugDe = (v: ConEtiqueta) => una(v)?.slug ?? null;
const etiquetaDe = (v: ConEtiqueta) => una(v)?.label?.trim() || "";

async function etiquetasDeUnidades(servicio: SupabaseClient, invitacionId: string): Promise<string[]> {
  const { data } = await servicio.from("client_invitation_units").select("unit:project_units ( code, name )").eq("invitation_id", invitacionId);
  return (data ?? [])
    .map((fila) => {
      const u = una(fila.unit as { code?: string | null; name?: string | null } | { code?: string | null; name?: string | null }[] | null);
      return u?.code?.trim() || u?.name?.trim() || "";
    })
    .filter(Boolean);
}

/**
 * Renueva el token de una invitación pendiente y, si se pide, manda el correo (espejo de
 * dispatchProjectInvitation). Primero envía y recién después guarda el token nuevo: si el
 * correo falla, el link anterior sigue valiendo. Devuelve el link de aceptación.
 */
export async function despacharInvitacion(
  servicio: SupabaseClient,
  env: Pick<Entorno, "APP_PUBLIC_URL" | "RESEND_API_KEY" | "RESEND_FROM_EMAIL">,
  invitacionId: string,
  opciones: { enviarCorreo?: boolean } = {},
): Promise<{ url: string }> {
  const conCorreo = opciones.enviarCorreo !== false;
  const { data: inv, error } = await servicio
    .from("project_invitations")
    .select(
      `id, email, first_name, last_name, status, invited_by,
       project_roles ( slug, label ),
       user_types ( label ),
       project:projects ( name, company:companies ( name ) )`,
    )
    .eq("id", invitacionId)
    .maybeSingle();
  if (error || !inv) throw new ApiError(404, "no_existe", "No se encontró la invitación.");
  if (inv.status !== "pending") throw new ApiError(409, "no_pendiente", "Esta invitación ya no está pendiente.");

  const origen = origenDelSitio(env);
  const extras = await extrasDeInvitacion();
  const acceptUrl = urlDeAceptacion(origen, inv.id as string, extras.token);
  const kind = slugDe(inv.project_roles as ConEtiqueta) === SLUG_ROL_CLIENTE ? "client" : "team";
  const obra = una(inv.project as { name?: string; company?: { name?: string } | { name?: string }[] | null } | null);
  const empresa = una(obra?.company);

  const { data: invito } = await servicio.from("profiles").select("first_name, last_name, email").eq("id", inv.invited_by as string).maybeSingle();
  const inviterName =
    [invito?.first_name, invito?.last_name].filter(Boolean).join(" ").trim() || invito?.email || "Un miembro del equipo";

  const datos: DatosDeInvitacion = {
    kind,
    email: inv.email as string,
    firstName: inv.first_name as string,
    inviterName,
    projectName: obra?.name?.trim() || "la obra",
    organizationName: empresa?.name?.trim() || "",
    roleLabel: etiquetaDe(inv.project_roles as ConEtiqueta) || "miembro del equipo",
    userTypeLabel: etiquetaDe(inv.user_types as ConEtiqueta) || "colaborador",
    unitLabels: kind === "client" ? await etiquetasDeUnidades(servicio, inv.id as string) : [],
    acceptUrl,
    expiresAt: new Date(extras.expires_at),
  };

  if (conCorreo) {
    await enviarCorreo(env, {
      to: [(inv.email as string).trim().toLowerCase()],
      subject: textosDeInvitacion(datos).subject,
      html: htmlDeInvitacion(datos, origen),
    });
  }

  const guardado = await servicio
    .from("project_invitations")
    .update({ token_hash: extras.token_hash, expires_at: extras.expires_at })
    .eq("id", inv.id as string);
  if (guardado.error) throw new ApiError(502, "base", "No pudimos guardar la invitación. Probá de nuevo.");
  return { url: acceptUrl };
}

/** Que la invitación sea de esta obra y siga pendiente (assertPendingInvitationInProject). */
export async function exigirInvitacionPendiente(servicio: SupabaseClient, invitacionId: string, obra: string): Promise<void> {
  const { data } = await servicio.from("project_invitations").select("id, status").eq("id", invitacionId).eq("project_id", obra).maybeSingle();
  if (!data) throw new ApiError(404, "no_existe", "No se encontró la invitación.");
  if (data.status !== "pending") throw new ApiError(409, "no_pendiente", "Esta invitación ya no está pendiente.");
}

/** La invitación pendiente para ese mail en la obra (findPendingProjectInvitationByEmail). */
export async function invitacionPendientePorMail(
  servicio: SupabaseClient,
  obra: string,
  email: string,
): Promise<{ id: string; isClient: boolean } | null> {
  const { data } = await servicio
    .from("project_invitations")
    .select("id, project_roles ( slug )")
    .eq("project_id", obra)
    .eq("status", "pending")
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();
  if (!data) return null;
  return { id: data.id as string, isClient: slugDe(data.project_roles as ConEtiqueta) === SLUG_ROL_CLIENTE };
}

/** Miembro activo del equipo con ese mail; no cuenta a quien tiene rol Cliente (findActiveTeamMemberUserId). */
export async function miembroActivoDelEquipo(servicio: SupabaseClient, obra: string, email: string): Promise<string | null> {
  const perfil = await perfilPorMail(servicio, email);
  if (!perfil) return null;
  const { data } = await servicio
    .from("project_members")
    .select("user_id, is_active, project_roles ( slug )")
    .eq("project_id", obra)
    .eq("user_id", perfil.id)
    .maybeSingle();
  if (!data?.is_active) return null;
  if (slugDe(data.project_roles as ConEtiqueta) === SLUG_ROL_CLIENTE) return null;
  return perfil.id;
}

/** Cliente activo de la obra con ese mail: rol Cliente o alguna unidad asignada (findActiveClientUserIdInProject). */
export async function clienteActivoEnObra(servicio: SupabaseClient, obra: string, email: string): Promise<string | null> {
  const perfil = await perfilPorMail(servicio, email);
  if (!perfil) return null;
  const { data: miembro } = await servicio
    .from("project_members")
    .select("user_id, is_active, project_roles ( slug )")
    .eq("project_id", obra)
    .eq("user_id", perfil.id)
    .maybeSingle();
  if (miembro?.is_active && slugDe(miembro.project_roles as ConEtiqueta) === SLUG_ROL_CLIENTE) return perfil.id;

  const { data: unidades } = await servicio.from("project_units").select("id").eq("project_id", obra);
  const ids = (unidades ?? []).map((u) => u.id as string);
  if (ids.length === 0) return null;
  const { data: asignacion } = await servicio
    .from("unit_clients")
    .select("user_id")
    .eq("user_id", perfil.id)
    .eq("status", "active")
    .in("unit_id", ids)
    .limit(1)
    .maybeSingle();
  return asignacion ? perfil.id : null;
}
