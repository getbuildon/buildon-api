import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { errorDeTelefono, ordenarTelefono } from "../dominio/espejo/validaciones";
import { ApiError } from "../error";

/**
 * Mi Perfil y Empresa: espejo de app/project/[projectId]/perfil/actions.ts,
 * app/company/[companyId]/{settings,members,suscripciones}/actions.ts y
 * app/company/new/actions.ts. Todo con el token de la persona (la RLS decide).
 */

const falla = (mensaje: string) => new ApiError(400, "invalido", mensaje);
const base = (que: string) => new ApiError(502, "base", `No pudimos ${que}. Probá de nuevo.`);
const una = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

/* ------------------------------------------------------------------ Perfil */

/** Tu perfil y, si se pide una obra, tu rol en su equipo. */
export async function leerPerfil(db: SupabaseClient, userId: string, obraId: string | null) {
  const [perfil, miembro] = await Promise.all([
    db.from("profiles").select("first_name, last_name, email, phone, avatar_url").eq("id", userId).maybeSingle(),
    obraId
      ? db
          .from("project_members")
          .select("role:project_roles ( label, badge )")
          .eq("project_id", obraId)
          .eq("user_id", userId)
          .eq("is_active", true)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (perfil.error || miembro.error) throw base("leer tu perfil");
  if (!perfil.data) throw new ApiError(404, "no_existe", "No encontramos tu perfil.");
  const rol = una((miembro.data as { role: unknown } | null)?.role as { label: string; badge: string | null } | null);
  return {
    first_name: perfil.data.first_name ?? "",
    last_name: perfil.data.last_name ?? "",
    email: perfil.data.email ?? "",
    phone: perfil.data.phone ?? null,
    avatar_url: perfil.data.avatar_url ?? null,
    role_badge: rol?.badge ?? null,
    role_label: rol?.label ?? null,
  };
}

export const cuerpoDePerfil = z.object({
  nombre: z.string().max(120),
  apellido: z.string().max(120),
  telefono: z.string().max(60).nullable(),
});

export async function guardarPerfil(db: SupabaseClient, userId: string, cuerpo: z.infer<typeof cuerpoDePerfil>) {
  const nombre = cuerpo.nombre.trim();
  const apellido = cuerpo.apellido.trim();
  if (!nombre || !apellido) throw falla("El nombre y apellido son obligatorios.");
  const telefono = cuerpo.telefono ? ordenarTelefono(cuerpo.telefono) : "";
  const problemaDeTelefono = errorDeTelefono(telefono);
  if (problemaDeTelefono) throw falla(problemaDeTelefono);
  const r = await db
    .from("profiles")
    .update({ first_name: nombre, last_name: apellido, phone: telefono || null })
    .eq("id", userId)
    .select("id");
  if (r.error) throw base("guardar tu perfil");
  // Ninguna fila: el perfil ya no existe (la cuenta se eliminó); que no diga «guardado».
  if ((r.data ?? []).length === 0) throw new ApiError(404, "no_existe", "No encontramos tu perfil.");
  return { ok: true };
}

/* ------------------------------------------------------------------ Empresa */

/** Lo que muestra el área de la empresa: datos, tu rol, suscripciones y miembros. */
export async function leerEmpresa(db: SupabaseClient, userId: string, empresaId: string) {
  const membresia = await db
    .from("company_members")
    .select("role, company:companies ( id, name, legal_name, country, logo_url )")
    .eq("company_id", empresaId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  if (membresia.error) throw base("leer la empresa");
  const empresa = una<Record<string, unknown>>(membresia.data?.company as unknown as Record<string, unknown> | null);
  if (!membresia.data || !empresa) throw new ApiError(404, "no_existe", "No encontramos esa empresa o no tenés acceso.");

  const [suscripciones, miembros, invitaciones] = await Promise.all([
    db
      .from("project_subscriptions")
      .select(
        "project_id, billing_note, payment_method_label, card_last4, project:projects!inner ( id, name, company_id, status ), plan:subscription_plans ( name, surface_label, max_admins, max_supervisors, max_operators, max_clients, price_label )",
      )
      .eq("status", "active")
      .eq("project.company_id", empresaId)
      .eq("project.status", "active")
      .order("started_at", { ascending: false }),
    db.from("company_members").select("id, user_id, role, status, created_at").eq("company_id", empresaId).eq("status", "active").order("created_at"),
    db.from("company_invitations").select("id, email, role, created_at").eq("company_id", empresaId).eq("status", "pending").order("created_at"),
  ]);
  if (suscripciones.error || miembros.error || invitaciones.error) throw base("leer la empresa");

  const ids = (miembros.data ?? []).map((m) => m.user_id as string);
  const perfiles = ids.length ? await db.from("profiles").select("id, email").in("id", ids) : { data: [], error: null };
  if (perfiles.error) throw base("leer la empresa");
  const emailDe = new Map((perfiles.data ?? []).map((p) => [p.id as string, p.email as string]));

  return {
    empresa: {
      id: empresa.id as string,
      name: empresa.name as string,
      legal_name: (empresa.legal_name as string | null) ?? null,
      country: (empresa.country as string | null) ?? null,
      logo_url: (empresa.logo_url as string | null) ?? null,
    },
    rol: membresia.data.role as string,
    suscripciones: (suscripciones.data ?? []).flatMap((fila) => {
      const obra = una<{ name: string }>(fila.project as unknown as { name: string } | null);
      const plan = una<Record<string, unknown>>(fila.plan as unknown as Record<string, unknown> | null);
      if (!obra || !plan) return [];
      return [
        {
          projectId: fila.project_id as string,
          projectName: obra.name,
          planName: plan.name as string,
          surfaceLabel: plan.surface_label as string,
          members: { admins: plan.max_admins as number, supervisors: plan.max_supervisors as number, operators: plan.max_operators as number },
          clients: plan.max_clients as number,
          price: plan.price_label as string,
          billingNote: (fila.billing_note as string | null) ?? "",
          paymentMethod: fila.payment_method_label as string | null,
          cardLast4: fila.card_last4 as string | null,
        },
      ];
    }),
    miembros: [
      ...(miembros.data ?? []).map((m) => ({
        id: m.id as string,
        user_id: m.user_id as string | null,
        email: emailDe.get(m.user_id as string) ?? "",
        role: m.role as string,
        status: m.status as string,
        joined_at: m.created_at as string | null,
      })),
      ...(invitaciones.data ?? []).map((i) => ({
        id: i.id as string,
        user_id: null,
        email: i.email as string,
        role: i.role as string,
        status: "invited",
        joined_at: i.created_at as string | null,
      })),
    ],
  };
}

export const cuerpoDeInformacion = z.object({
  name: z.string().max(200),
  legal_name: z.string().max(200).optional(),
  country: z.string().max(120).optional(),
  logo_url: z.string().max(1000).nullable().optional(),
});

export async function guardarInformacion(db: SupabaseClient, userId: string, empresaId: string, cuerpo: z.infer<typeof cuerpoDeInformacion>) {
  const m = await db.from("company_members").select("role").eq("company_id", empresaId).eq("user_id", userId).eq("status", "active").maybeSingle();
  if (m.error) throw base("guardar la empresa");
  if (!m.data || !["owner", "admin"].includes(m.data.role as string)) {
    throw new ApiError(403, "sin_permiso", "No tenés permisos para modificar esta empresa.");
  }
  const name = cuerpo.name.trim();
  if (!name) throw falla("El nombre de la empresa es obligatorio.");
  const r = await db
    .from("companies")
    .update({
      name,
      legal_name: cuerpo.legal_name?.trim() || null,
      country: cuerpo.country?.trim() || null,
      ...(cuerpo.logo_url !== undefined ? { logo_url: cuerpo.logo_url } : {}),
    })
    .eq("id", empresaId);
  if (r.error) throw base("guardar la empresa");
  return { ok: true };
}

export const cuerpoDeEmpresaNueva = z.object({
  name: z.string().max(200),
  legal_name: z.string().max(200).optional(),
  country: z.string().max(120).optional(),
  /** Crearla igual aunque ya haya una con ese nombre. */
  confirmar: z.boolean().optional(),
});

/** Crea la empresa con la persona como owner (función de la base, en una transacción). */
export async function crearEmpresa(db: SupabaseClient, cuerpo: z.infer<typeof cuerpoDeEmpresaNueva>) {
  const name = cuerpo.name.trim();
  if (!name) throw falla("El nombre de la empresa es obligatorio.");
  if (!cuerpo.confirmar) {
    // Si el control falla no frena el alta: es solo un aviso.
    const repetida = await db.rpc("existe_empresa_con_nombre", { p_nombre: name });
    if (repetida.data === true) {
      throw new ApiError(
        409,
        "nombre_repetido",
        "Ya hay una empresa con ese nombre en BuildOn. Si es la tuya, pedile a quien la administra que te sume. Si es otra, podés crearla igual.",
      );
    }
  }
  const r = await db.rpc("create_company_with_owner", {
    p_name: name,
    p_legal_name: cuerpo.legal_name?.trim() || null,
    p_country: cuerpo.country?.trim() || null,
  });
  if (r.error || !r.data) throw base("crear la empresa");
  return { companyId: r.data as string };
}
