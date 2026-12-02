import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Catálogo de tipos y roles de la obra: espejo de lib/projects/catalogSlugs.ts,
 * lib/projects/createProjectDraft.ts (tipos y roles), lib/projects/projectCatalogServer.ts
 * (ids por slug) y lib/projects/projectUserTypeDisplay.ts de la app. Si cambia uno, cambia el otro.
 */

export const TIPOS_DE_USUARIO = ["Owner", "Admin", "Supervisor", "Operador", "Cliente"] as const;
export type TipoDeUsuarioDeObra = (typeof TIPOS_DE_USUARIO)[number];

export const ROLES_DE_OBRA = [
  "Founder",
  "Director General",
  "Desarrollador",
  "Administrador",
  "Gerente",
  "Project Manager",
  "Coordinador",
  "Director de Obra",
  "Residente",
  "Jefe de Obra",
  "Supervisor",
  "Lider de Proyecto",
  "Capataz",
  "Contratista",
  "Subcontratista",
  "Cliente",
] as const;
export type RolDeObra = (typeof ROLES_DE_OBRA)[number];

export const SLUG_DE_TIPO: Record<TipoDeUsuarioDeObra, string> = {
  Owner: "owner",
  Admin: "admin",
  Supervisor: "supervisor",
  Operador: "operador",
  Cliente: "cliente",
};

export const SLUG_DE_ROL: Record<RolDeObra, string> = {
  Founder: "founder",
  "Director General": "director_general",
  Desarrollador: "desarrollador",
  Administrador: "administrador",
  Gerente: "gerente",
  "Project Manager": "project_manager",
  Coordinador: "coordinador",
  "Director de Obra": "director_obra",
  Residente: "residente",
  "Jefe de Obra": "jefe_obra",
  Supervisor: "supervisor",
  "Lider de Proyecto": "lider_proyecto",
  Capataz: "capataz",
  Contratista: "contratista",
  Subcontratista: "subcontratista",
  Cliente: "cliente",
};

/** Los slugs de tipos de unidad y de seguimiento que la app exige al cargar el catálogo. */
const SLUGS_DE_UNIDAD = ["departamento", "oficina", "sum", "patio", "piscina", "terraza", "estacionamiento", "otro"];
const SLUGS_DE_SEGUIMIENTO = ["porcentaje", "checklist", "por_unidad"];

export const SLUG_ROL_CLIENTE = SLUG_DE_ROL.Cliente;

export type CatalogoDeObra = {
  idDeTipo: Record<TipoDeUsuarioDeObra, string>;
  idDeRol: Record<RolDeObra, string>;
};

function porSlug<T extends string>(filas: { id: string; slug: string }[] | null, slugs: Record<T, string>): Record<T, string> {
  const ids = new Map((filas ?? []).map((f) => [f.slug, f.id]));
  const resultado = {} as Record<T, string>;
  for (const clave of Object.keys(slugs) as T[]) {
    const id = ids.get(slugs[clave]);
    if (!id) throw new Error(`Catálogo incompleto: falta ${slugs[clave]}`);
    resultado[clave] = id;
  }
  return resultado;
}

function exigir(filas: { slug: string }[] | null, slugs: string[]) {
  const hay = new Set((filas ?? []).map((f) => f.slug));
  for (const s of slugs) if (!hay.has(s)) throw new Error(`Catálogo incompleto: falta ${s}`);
}

/**
 * Ids del catálogo (espejo de loadProjectCatalogIds). Como la app, lee también tipos de
 * unidad y de seguimiento y falla si falta alguno. Tira Error si algo no está.
 */
export async function cargarCatalogo(db: SupabaseClient): Promise<CatalogoDeObra> {
  const [unidades, seguimiento, tipos, roles] = await Promise.all([
    db.from("unit_types").select("id, slug"),
    db.from("task_tracking_types").select("id, slug"),
    db.from("user_types").select("id, slug"),
    db.from("project_roles").select("id, slug"),
  ]);
  if (unidades.error || seguimiento.error || tipos.error || roles.error) throw new Error("No se pudo leer el catálogo.");
  exigir(unidades.data, SLUGS_DE_UNIDAD);
  exigir(seguimiento.data, SLUGS_DE_SEGUIMIENTO);
  return { idDeTipo: porSlug(tipos.data, SLUG_DE_TIPO), idDeRol: porSlug(roles.data, SLUG_DE_ROL) };
}

const TIPO_POR_SLUG = new Map<string, TipoDeUsuarioDeObra>(
  Object.entries(SLUG_DE_TIPO).map(([tipo, slug]) => [slug, tipo as TipoDeUsuarioDeObra]),
);

export function tipoDesdeSlug(slug: string | null | undefined): TipoDeUsuarioDeObra | null {
  if (!slug) return null;
  return TIPO_POR_SLUG.get(slug) ?? null;
}

/** Etiqueta visible del tipo en Equipo (getProjectUserTypeDisplayLabel): el tipo tal cual. */
export function etiquetaDeTipo(tipo: TipoDeUsuarioDeObra | null | undefined): string | null {
  return tipo ?? null;
}

/** Espejo de mapTeamMemberUserType. */
export function tipoDelMiembro(fila: { slug: string; label: string } | null | undefined): {
  userType: TipoDeUsuarioDeObra | null;
  userTypeLabel: string | null;
} {
  const userType = tipoDesdeSlug(fila?.slug);
  return { userType, userTypeLabel: etiquetaDeTipo(userType) ?? fila?.label ?? null };
}

/** Owner/admin activos de la empresa (espejo de loadCompanyProjectAdminIds). */
export async function adminsDeEmpresa(servicio: SupabaseClient, empresaId: string): Promise<Set<string>> {
  const { data } = await servicio
    .from("company_members")
    .select("user_id")
    .eq("company_id", empresaId)
    .eq("status", "active")
    .in("role", ["owner", "admin"]);
  return new Set((data ?? []).map((f) => f.user_id as string));
}

/** Ficha del miembro en la obra (espejo de toProjectMemberFicha). */
export function fichaDeMiembro(entrada: { firstName: string; lastName: string; phone?: string | null }) {
  return {
    first_name: entrada.firstName.trim(),
    last_name: entrada.lastName.trim(),
    phone: entrada.phone?.trim() || null,
  };
}

export type PerfilExistente = { id: string; email: string; first_name: string; last_name: string };

/** Perfil por mail (espejo de findProfileByEmail): null si no hay o si hay más de uno. */
export async function perfilPorMail(servicio: SupabaseClient, email: string): Promise<PerfilExistente | null> {
  const { data, error } = await servicio
    .from("profiles")
    .select("id, email, first_name, last_name")
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();
  if (error || !data) return null;
  return data as PerfilExistente;
}

export const una = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
