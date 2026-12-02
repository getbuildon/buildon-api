import type { SupabaseClient } from "@supabase/supabase-js";
import { perfilPorMail, SLUG_DE_TIPO, SLUG_ROL_CLIENTE, una, type TipoDeUsuarioDeObra } from "./catalogo";

/**
 * Lugares del plan de la obra: espejo de lib/company/projectSubscriptionLimits.ts y
 * lib/company/subscriptionTypes.ts de la app. Mismas cuentas, mismos mensajes y mismo
 * cliente para cada consulta (persona o servicio). Si cambia uno, cambia el otro.
 */

export type Balde = "admins" | "supervisors" | "operators" | "clients";
export type Cupos = Record<Balde, number>;

export type ResumenDeCuposDeEquipo = {
  usage: { admins: number; supervisors: number; operators: number };
  limits: { admins: number; supervisors: number; operators: number };
};
export type ResumenDeCuposDeClientes = { usage: number; limit: number };

const NOMBRE_DEL_BALDE: Record<Balde, string> = {
  admins: "administradores",
  supervisors: "supervisores",
  operators: "operadores",
  clients: "clientes",
};

export function baldeDeTipo(tipo: TipoDeUsuarioDeObra): Balde {
  switch (tipo) {
    case "Owner":
    case "Admin":
      return "admins";
    case "Supervisor":
      return "supervisors";
    case "Operador":
      return "operators";
    case "Cliente":
      return "clients";
  }
}

export function baldeDeSlug(slug: string | undefined | null): Balde | null {
  if (!slug) return null;
  if (slug === SLUG_DE_TIPO.Owner || slug === SLUG_DE_TIPO.Admin) return "admins";
  if (slug === SLUG_DE_TIPO.Supervisor) return "supervisors";
  if (slug === SLUG_DE_TIPO.Operador) return "operators";
  if (slug === SLUG_DE_TIPO.Cliente) return "clients";
  return null;
}

export function mensajeDeLimite(balde: Balde, limite: number): string {
  return `El plan actual permite hasta ${limite} ${NOMBRE_DEL_BALDE[balde]}. Mejorá el plan para agregar más.`;
}

/** Etiqueta del tipo en los límites (getUserTypeLimitDisplayLabel): Owner cuenta como Admin. */
export function etiquetaDeTipoEnLimites(tipo: TipoDeUsuarioDeObra): string {
  return tipo === "Owner" ? "Admin" : tipo;
}

export const cuposVacios = (): Cupos => ({ admins: 0, supervisors: 0, operators: 0, clients: 0 });

export function superaElLimite(uso: Cupos, limites: Cupos, balde: Balde, adicional = 1): boolean {
  return uso[balde] + adicional > limites[balde];
}

/** Uso por tipo: cada fila suma en su balde; el dueño de la obra (owner) no ocupa lugar. */
export function contarUso(slugs: (string | undefined)[]): Cupos {
  const uso = cuposVacios();
  for (const slug of slugs) {
    if (slug === SLUG_DE_TIPO.Owner) continue;
    const balde = baldeDeSlug(slug);
    if (balde) uso[balde] += 1;
  }
  return uso;
}

export function subtituloDeCuposDeEquipo(resumen: ResumenDeCuposDeEquipo): string {
  const { usage, limits } = resumen;
  return `${usage.admins}/${limits.admins} Admins, ${usage.supervisors}/${limits.supervisors} Supervisores, ${usage.operators}/${limits.operators} operadores`;
}

/** Límites del plan activo de la obra (null: sin plan, sin límites). Tira el error de la base. */
export async function limitesDeLaObra(db: SupabaseClient, obra: string): Promise<Cupos | null> {
  const { data, error } = await db
    .from("project_subscriptions")
    .select("plan:subscription_plans ( max_admins, max_supervisors, max_operators, max_clients )")
    .eq("project_id", obra)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw error;
  type Plan = { max_admins: number; max_supervisors: number; max_operators: number; max_clients: number };
  const plan = una<Plan>((data as { plan: Plan | Plan[] | null } | null)?.plan);
  if (!plan) return null;
  return { admins: plan.max_admins, supervisors: plan.max_supervisors, operators: plan.max_operators, clients: plan.max_clients };
}

/** Miembros activos + invitaciones pendientes, por balde (espejo de loadProjectSeatUsage). */
export async function usoDeLaObra(db: SupabaseClient, obra: string): Promise<Cupos> {
  const [miembros, invitaciones] = await Promise.all([
    db.from("project_members").select("user_id, user_type_id").eq("project_id", obra).eq("is_active", true),
    db.from("project_invitations").select("user_type_id").eq("project_id", obra).eq("status", "pending"),
  ]);
  const filas = [...(miembros.data ?? []), ...(invitaciones.data ?? [])] as { user_type_id: string | null }[];
  const ids = [...new Set(filas.map((f) => f.user_type_id).filter((id): id is string => id != null))];
  if (ids.length === 0) return cuposVacios();
  const tipos = await db.from("user_types").select("id, slug").in("id", ids);
  if (tipos.error) throw tipos.error;
  const slugDe = new Map((tipos.data ?? []).map((t) => [t.id as string, t.slug as string]));
  return contarUso(filas.map((f) => (f.user_type_id ? slugDe.get(f.user_type_id) : undefined)));
}

/**
 * ¿Entra uno más de este tipo? (espejo de assertCanAddProjectSeat). Al editar un miembro,
 * su lugar actual no cuenta. Devuelve el mensaje del límite o null si entra.
 */
export async function faltaLugarEnElEquipo(
  db: SupabaseClient,
  obra: string,
  tipo: TipoDeUsuarioDeObra,
  opciones?: { sinElMiembro?: string },
): Promise<string | null> {
  const limites = await limitesDeLaObra(db, obra);
  if (!limites) return null;
  const uso = await usoDeLaObra(db, obra);

  if (opciones?.sinElMiembro) {
    const { data: miembro } = await db.from("project_members").select("user_type_id").eq("id", opciones.sinElMiembro).maybeSingle();
    if (miembro?.user_type_id) {
      const { data: tipoFila } = await db.from("user_types").select("slug").eq("id", miembro.user_type_id).maybeSingle();
      // El dueño de la obra no ocupa cupo.
      if (tipoFila?.slug !== SLUG_DE_TIPO.Owner) {
        const balde = baldeDeSlug(tipoFila?.slug as string | undefined);
        if (balde && uso[balde] > 0) uso[balde] -= 1;
      }
    }
  }

  const balde = baldeDeTipo(tipo);
  return superaElLimite(uso, limites, balde) ? mensajeDeLimite(balde, limites[balde]) : null;
}

export async function cuposDelEquipo(db: SupabaseClient, obra: string): Promise<ResumenDeCuposDeEquipo | null> {
  const [limites, uso] = await Promise.all([limitesDeLaObra(db, obra), usoDeLaObra(db, obra)]);
  if (!limites) return null;
  return {
    usage: { admins: uso.admins, supervisors: uso.supervisors, operators: uso.operators },
    limits: { admins: limites.admins, supervisors: limites.supervisors, operators: limites.operators },
  };
}

/**
 * Clientes con acceso: personas con unidades asignadas + invitaciones de cliente pendientes
 * (sin contar dos veces a quien ya tiene unidad). Espejo de loadProjectClientSeatUsageCount:
 * todo con el cliente de servicio.
 */
export async function usoDeClientes(servicio: SupabaseClient, obra: string): Promise<number> {
  const unidades = await servicio.from("project_units").select("id").eq("project_id", obra);
  if (unidades.error) throw unidades.error;
  const ids = (unidades.data ?? []).map((u) => u.id as string);
  const activos = new Set<string>();
  if (ids.length > 0) {
    const asignaciones = await servicio.from("unit_clients").select("user_id").in("unit_id", ids).eq("status", "active");
    if (asignaciones.error) throw asignaciones.error;
    for (const f of asignaciones.data ?? []) activos.add(f.user_id as string);
  }

  const invitaciones = await servicio
    .from("project_invitations")
    .select("email, project_roles ( slug )")
    .eq("project_id", obra)
    .eq("status", "pending");
  if (invitaciones.error) throw invitaciones.error;

  let pendientes = 0;
  for (const inv of invitaciones.data ?? []) {
    if (una(inv.project_roles as { slug: string } | { slug: string }[] | null)?.slug !== SLUG_ROL_CLIENTE) continue;
    const perfil = await perfilPorMail(servicio, inv.email as string);
    if (perfil && activos.has(perfil.id)) continue;
    pendientes += 1;
  }
  return activos.size + pendientes;
}

/** ¿Entra un cliente más? (espejo de assertCanAddClientAccess). Mensaje del límite o null. */
export async function faltaLugarDeCliente(db: SupabaseClient, servicio: SupabaseClient, obra: string): Promise<string | null> {
  const limites = await limitesDeLaObra(db, obra);
  if (!limites) return null;
  const uso = await usoDeClientes(servicio, obra);
  return uso >= limites.clients ? mensajeDeLimite("clients", limites.clients) : null;
}

export async function cuposDeClientes(db: SupabaseClient, servicio: SupabaseClient, obra: string): Promise<ResumenDeCuposDeClientes | null> {
  const limites = await limitesDeLaObra(db, obra);
  if (!limites) return null;
  return { usage: await usoDeClientes(servicio, obra), limit: limites.clients };
}
