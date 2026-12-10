import type { SupabaseClient } from "@supabase/supabase-js";
import type { Entorno } from "../entorno";
import { ApiError } from "../error";
import { todasLasFilas } from "../paginado";
import { clienteDeServicio, sesionDe, type Sesion } from "../supabase";

/**
 * Backoffice: lecturas de toda la plataforma. Solo para cuentas que están en `super_admins`
 * (la misma regla que la app, lib/auth/backofficeAccess.ts). Se comprueba en cada pedido;
 * la variable de correos solo decide a quién se le muestra el acceso, no alcanza para entrar.
 */
export async function sesionDeAdmin(env: Entorno, request: Request): Promise<{ sesion: Sesion; admin: SupabaseClient }> {
  const sesion = await sesionDe(env, request);
  const admin = clienteDeServicio(env);
  const { data, error } = await admin.from("super_admins").select("user_id").eq("user_id", sesion.userId).maybeSingle();
  if (error) throw new ApiError(502, "base", "No pudimos comprobar tu acceso al backoffice. Probá de nuevo.");
  if (data?.user_id !== sesion.userId) throw new ApiError(403, "sin_permiso", "No tenés acceso al backoffice.");
  return { sesion, admin };
}

type Usuario = { id: string; email?: string; created_at: string; email_confirmed_at?: string | null };

async function todosLosUsuarios(admin: SupabaseClient): Promise<Usuario[]> {
  const usuarios: Usuario[] = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new ApiError(502, "base", "No pudimos leer los usuarios. Probá de nuevo.");
    const tanda = (data.users ?? []) as Usuario[];
    usuarios.push(...tanda);
    if (tanda.length < 1000) return usuarios;
  }
}

const primera = <T>(valor: T | T[] | null | undefined): T | null => (valor == null ? null : Array.isArray(valor) ? (valor[0] ?? null) : valor);

/**
 * Lo que necesita el Resumen para calcular cualquier período, en crudo: el navegador hace las
 * cuentas (lib/backoffice/resumenCrudo.ts de la app), así cambiar de período no pide nada.
 * Son fechas, ids e importes: nada de nombres ni correos.
 */
export async function leerResumenCrudo(admin: SupabaseClient) {
  const [perfiles, empresas, usuarios, obras, suscripciones, cargos] = await Promise.all([
    todasLasFilas<{ id: string; created_at: string }>((d, h) => admin.from("profiles").select("id, created_at").order("id").range(d, h), "los usuarios"),
    todasLasFilas<{ id: string; created_at: string }>((d, h) => admin.from("companies").select("id, created_at").order("id").range(d, h), "las empresas"),
    todosLosUsuarios(admin),
    todasLasFilas<{ id: string; status: string; company_id: string; created_at: string }>(
      (d, h) => admin.from("projects").select("id, status, company_id, created_at").order("id").range(d, h),
      "las obras",
    ),
    todasLasFilas<{
      project_id: string;
      status: string;
      renews_at: string | null;
      billing_interval: string;
      created_at: string;
      updated_at: string;
      plan: unknown;
    }>(
      (d, h) =>
        admin
          .from("project_subscriptions")
          .select("project_id, status, renews_at, billing_interval, created_at, updated_at, plan:subscription_plans ( slug, monthly_price_usd, annual_monthly_price_usd )")
          .order("project_id")
          .range(d, h),
      "las suscripciones",
    ),
    todasLasFilas<{ project_id: string; amount_usd: number; effective_at: string; project: unknown }>(
      (d, h) => admin.from("subscription_billing_entries").select("project_id, amount_usd, effective_at, project:projects ( company_id )").order("id").range(d, h),
      "la facturación",
    ),
  ]);

  return {
    perfiles: perfiles.map((p) => p.created_at).sort(),
    empresas: empresas.map((e) => e.created_at).sort(),
    confirmados: usuarios.flatMap((u) => (u.email_confirmed_at ? [u.email_confirmed_at] : [])).sort(),
    obras: obras.map((o) => ({ id: o.id, estado: o.status, empresa: o.company_id, creada: o.created_at })),
    suscripciones: suscripciones.map((s) => {
      const plan = primera(s.plan as { slug: string; monthly_price_usd: number | null; annual_monthly_price_usd: number | null } | null);
      return {
        obra: s.project_id,
        estado: s.status,
        renueva: s.renews_at,
        intervalo: s.billing_interval,
        creada: s.created_at,
        actualizada: s.updated_at,
        plan: plan?.slug ?? "",
        mensual: plan?.monthly_price_usd == null ? null : Number(plan.monthly_price_usd),
        anualPorMes: plan?.annual_monthly_price_usd == null ? null : Number(plan.annual_monthly_price_usd),
      };
    }),
    cargos: cargos.flatMap((c) => {
      const empresa = primera(c.project as { company_id: string } | null)?.company_id;
      return empresa ? [{ obra: c.project_id, empresa, monto: Number(c.amount_usd), fecha: c.effective_at }] : [];
    }),
  };
}

/**
 * Lo que necesita atención (Resumen): obras que deben, sin plan o en borrador hace días, y
 * cuentas sin confirmar. Mismo criterio que getBackofficeResumenExtras de la app.
 */
export async function leerParaAtender(admin: SupabaseClient) {
  const MAXIMO = 4;
  const [deudoras, usuarios, obras, suscripciones] = await Promise.all([
    admin.rpc("backoffice_obras", {
      p_busqueda: "",
      p_planes: null,
      p_estados: null,
      p_orden: "deuda",
      p_descendente: true,
      p_desde: 0,
      p_cantidad: MAXIMO,
      p_con_deuda: true,
      p_ids: null,
      p_empresa: null,
    }),
    todosLosUsuarios(admin),
    todasLasFilas<{ id: string; name: string | null; status: string; created_at: string }>(
      (d, h) => admin.from("projects").select("id, name, status, created_at").in("status", ["draft", "active"]).order("created_at", { ascending: false }).order("id").range(d, h),
      "las obras",
    ),
    todasLasFilas<{ project_id: string }>((d, h) => admin.from("project_subscriptions").select("project_id").order("project_id").range(d, h), "las suscripciones"),
  ]);
  if (deudoras.error) throw new ApiError(502, "base", "No pudimos leer las obras con deuda. Probá de nuevo.");
  const datos = deudoras.data as {
    total: number;
    filas: { id: string; name: string; debtUsd: number; company: { name: string } | null; lastPayment: { at: string } | null }[];
  };
  return {
    deudoras: {
      total: datos.total,
      filas: datos.filas.map((o) => ({ id: o.id, nombre: o.name, deuda: o.debtUsd, empresa: o.company?.name ?? null, ultimoPago: o.lastPayment?.at ?? null })),
    },
    obras: obras.map((o) => ({ id: o.id, nombre: o.name, estado: o.status, creada: o.created_at })),
    conPlan: suscripciones.map((s) => s.project_id),
    sinConfirmar: usuarios
      .filter((u) => !u.email_confirmed_at)
      .map((u) => ({ id: u.id, email: u.email ?? "Sin correo", creado: u.created_at })),
  };
}

export async function leerTotalesDeCobranza(admin: SupabaseClient) {
  const { data, error } = await admin.rpc("backoffice_totales_de_cobranza");
  if (error) throw new ApiError(502, "base", "No pudimos leer las cobranzas. Probá de nuevo.");
  return data as { porMes: number; deuda: number; obrasConDeuda: number; empresasConDeuda: number };
}

const ORDENES_DE_OBRAS = ["nombre", "empresa", "plan", "estado", "monto", "porCobrar", "deuda", "miembros", "superficie", "ultimoPago", "alta"];
const UUID = /^[0-9a-f-]{36}$/i;

const lista = (valor: string | undefined) => (valor ?? "").split(",").map((v) => v.trim()).filter(Boolean);

/** Parámetros de la lista de obras desde la dirección (mismos nombres que la app). */
export function filtrosDeObras(q: (clave: string) => string | undefined) {
  const entero = (valor: string | undefined, porDefecto: number, max: number) => {
    const n = Math.floor(Number(valor));
    return Number.isFinite(n) && n >= 1 ? Math.min(max, n) : porDefecto;
  };
  const orden = q("orden");
  const ids = lista(q("ids")).filter((id) => UUID.test(id));
  const empresa = q("empresa");
  return {
    page: entero(q("page"), 1, 1_000_000),
    pageSize: entero(q("pageSize"), 20, 100),
    busqueda: (q("q") ?? "").trim(),
    planes: lista(q("planes")),
    estados: lista(q("estados")),
    orden: orden && ORDENES_DE_OBRAS.includes(orden) ? orden : "alta",
    descendente: orden && ORDENES_DE_OBRAS.includes(orden) ? q("dir") !== "asc" : true,
    conDeuda: q("conDeuda") === "1",
    ids: ids.length ? ids : null,
    empresa: empresa && UUID.test(empresa) ? empresa : null,
  };
}

/** Obras del backoffice: busca, filtra, ordena y pagina en la base (función backoffice_obras). */
export async function leerObras(admin: SupabaseClient, f: ReturnType<typeof filtrosDeObras>) {
  const leer = async (page: number) => {
    const { data, error } = await admin.rpc("backoffice_obras", {
      p_busqueda: f.busqueda,
      p_planes: f.planes.length ? f.planes : null,
      p_estados: f.estados.length ? f.estados : null,
      p_orden: f.orden,
      p_descendente: f.descendente,
      p_desde: (page - 1) * f.pageSize,
      p_cantidad: f.pageSize,
      p_con_deuda: f.conDeuda,
      p_ids: f.ids,
      p_empresa: f.empresa,
    });
    if (error) throw new ApiError(502, "base", "No pudimos leer las obras. Probá de nuevo.");
    return data as { total: number; conDeuda: number; conteo: Record<string, number>; filas: Record<string, unknown>[] };
  };
  let page = f.page;
  let datos = await leer(page);
  const totalPages = Math.max(1, Math.ceil(datos.total / f.pageSize));
  if (page > totalPages) {
    page = totalPages;
    datos = await leer(page);
  }
  return { ...datos, page, pageSize: f.pageSize, totalPages };
}

const una = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

/** Invitaciones a obras que todavía no se aceptaron (igual que leerInvitaciones de la app). */
export async function leerInvitacionesPendientes(admin: SupabaseClient, filtro: { columna: "project_id" | "email"; valor: string }) {
  const { data, error } = await admin
    .from("project_invitations")
    .select("id, email, first_name, last_name, status, expires_at, user_types ( label ), project_roles ( label ), project:projects ( id, name )")
    .in("status", ["pending", "expired"])
    .eq(filtro.columna, filtro.valor)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new ApiError(502, "base", "No pudimos leer las invitaciones. Probá de nuevo.");
  return (data ?? []).map((i) => {
    const obra = una(i.project as unknown as { id: string; name: string | null } | null);
    const tipo = una(i.user_types as unknown as { label: string } | null);
    const rol = una(i.project_roles as unknown as { label: string } | null);
    return {
      id: i.id as string,
      nombre: [i.first_name, i.last_name].filter(Boolean).join(" ").trim() || (i.email as string),
      email: i.email as string,
      detalle: [...new Set([rol?.label, tipo?.label].filter(Boolean))].join(" · "),
      venceEl: (i.expires_at as string | null) ?? null,
      obra: obra ? { id: obra.id, nombre: obra.name?.trim() || "Obra sin título" } : null,
    };
  });
}

/**
 * La ficha de una obra: la obra (como una fila de la lista), quiénes están y las invitaciones
 * pendientes. Mismo armado que getFichaDeObra de la app (app/backoffice/fichas.ts).
 */
export async function leerFichaDeObra(admin: SupabaseClient, id: string) {
  if (!UUID.test(id)) throw new ApiError(404, "no_encontrada", "No encontramos esta obra.");
  const [invitaciones, obras, miembros, clientes] = await Promise.all([
    leerInvitacionesPendientes(admin, { columna: "project_id", valor: id }),
    leerObras(admin, { ...filtrosDeObras(() => undefined), ids: [id], pageSize: 1 }),
    admin
      .from("project_members")
      .select("user_id, first_name, last_name, user_types ( slug, label ), project_roles ( slug, label )")
      .eq("project_id", id)
      .eq("is_active", true),
    admin.from("unit_clients").select("user_id, unit:project_units!inner ( code, project_id )").eq("status", "active").eq("unit.project_id", id),
  ]);
  const obra = obras.filas[0];
  if (!obra) return { obra: null, personas: [], invitaciones: [] };
  if (miembros.error ?? clientes.error) throw new ApiError(502, "base", "No pudimos leer las personas de la obra. Probá de nuevo.");

  const unidadesDe = new Map<string, string[]>();
  for (const c of clientes.data ?? []) {
    const unidad = una(c.unit as unknown as { code: string | null } | null);
    unidadesDe.set(c.user_id as string, [...(unidadesDe.get(c.user_id as string) ?? []), unidad?.code?.trim() || "unidad sin código"]);
  }
  type Etiqueta = { slug: string; label: string };
  const fichas = new Map((miembros.data ?? []).map((m) => [m.user_id as string, m]));
  const ids = [...new Set([...fichas.keys(), ...unidadesDe.keys()])];
  const perfiles = new Map<string, { email: string; avatar_url: string | null; first_name: string | null; last_name: string | null }>();
  const tandas = [];
  for (let i = 0; i < ids.length; i += 150) tandas.push(ids.slice(i, i + 150));
  const leidas = await Promise.all(tandas.map((t) => admin.from("profiles").select("id, email, avatar_url, first_name, last_name").in("id", t)));
  for (const { data, error } of leidas) {
    if (error) throw new ApiError(502, "base", "No pudimos leer las personas de la obra. Probá de nuevo.");
    for (const p of data ?? []) perfiles.set(p.id as string, p);
  }

  const personas = ids.map((userId) => {
    const m = fichas.get(userId);
    const p = perfiles.get(userId);
    const tipo = una(m?.user_types as Etiqueta | Etiqueta[] | null | undefined);
    const rol = una(m?.project_roles as Etiqueta | Etiqueta[] | null | undefined);
    const unidades = unidadesDe.get(userId);
    const enEquipo = Boolean(m) && tipo?.slug !== "cliente";
    return {
      userId,
      nombre: [m?.first_name ?? p?.first_name, m?.last_name ?? p?.last_name].filter(Boolean).join(" ").trim() || p?.email || "Sin nombre",
      email: p?.email ?? "",
      avatarUrl: p?.avatar_url ?? null,
      detalle:
        [enEquipo ? [rol?.label, tipo?.label].filter(Boolean).join(" · ") : null, unidades ? `Cliente de ${unidades.join(", ")}` : null]
          .filter(Boolean)
          .join(" · ") || "Cliente",
      esCliente: !enEquipo,
    };
  });
  return { obra, invitaciones, personas: personas.sort((a, b) => a.nombre.localeCompare(b.nombre, "es")) };
}

/** Página y orden de una lista del backoffice desde la dirección. */
function paginaDeLista(q: (clave: string) => string | undefined, ordenes: string[]) {
  const entero = (valor: string | undefined, porDefecto: number, max: number) => {
    const n = Math.floor(Number(valor));
    return Number.isFinite(n) && n >= 1 ? Math.min(max, n) : porDefecto;
  };
  const orden = q("orden");
  const valido = Boolean(orden && ordenes.includes(orden));
  const ids = lista(q("ids")).filter((id) => UUID.test(id));
  return {
    page: entero(q("page"), 1, 1_000_000),
    pageSize: entero(q("pageSize"), 20, 100),
    busqueda: (q("q") ?? "").trim(),
    orden: valido ? (orden as string) : "alta",
    descendente: valido ? q("dir") !== "asc" : true,
    ids: ids.length ? ids : null,
  };
}

/** Pide la página; si ya no existe (se borraron registros), la última. */
async function paginado<T extends { total: number }>(pageSize: number, page: number, leer: (page: number) => Promise<T>) {
  let datos = await leer(page);
  const totalPages = Math.max(1, Math.ceil(datos.total / pageSize));
  if (page > totalPages) {
    page = totalPages;
    datos = await leer(page);
  }
  return { ...datos, page, pageSize, totalPages };
}

const ORDENES_DE_EMPRESAS = ["nombre", "dueno", "obras", "personas", "deuda", "pais", "alta"];
const ORDENES_DE_USUARIOS = ["nombre", "empresa", "obras", "estado", "alta"];

/** Empresas (función backoffice_empresas). */
export async function leerEmpresas(admin: SupabaseClient, q: (clave: string) => string | undefined) {
  const f = paginaDeLista(q, ORDENES_DE_EMPRESAS);
  return paginado(f.pageSize, f.page, async (page) => {
    const { data, error } = await admin.rpc("backoffice_empresas", {
      p_busqueda: f.busqueda,
      p_orden: f.orden,
      p_descendente: f.descendente,
      p_desde: (page - 1) * f.pageSize,
      p_cantidad: f.pageSize,
      p_ids: f.ids,
    });
    if (error) throw new ApiError(502, "base", "No pudimos leer las empresas. Probá de nuevo.");
    return data as { total: number; filas: Record<string, unknown>[] };
  });
}

/** Usuarios (función backoffice_usuarios). `estado`: all, active o inactive. */
export async function leerUsuarios(admin: SupabaseClient, q: (clave: string) => string | undefined) {
  const f = paginaDeLista(q, ORDENES_DE_USUARIOS);
  const estado = q("estado");
  return paginado(f.pageSize, f.page, async (page) => {
    const { data, error } = await admin.rpc("backoffice_usuarios", {
      p_busqueda: f.busqueda,
      p_estado: estado === "active" || estado === "inactive" ? estado : "all",
      p_orden: f.orden,
      p_descendente: f.descendente,
      p_desde: (page - 1) * f.pageSize,
      p_cantidad: f.pageSize,
      p_ids: f.ids,
    });
    if (error) throw new ApiError(502, "base", "No pudimos leer los usuarios. Probá de nuevo.");
    return data as { total: number; conteo: Record<string, number>; filas: Record<string, unknown>[] };
  });
}

/** Las personas activas de una empresa, con su perfil (la app arma nombre y rol). */
export async function leerPersonasDeEmpresa(admin: SupabaseClient, empresa: string) {
  if (!UUID.test(empresa)) return { personas: [] };
  const { data: miembros, error } = await admin
    .from("company_members")
    .select("id, user_id, role")
    .eq("company_id", empresa)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  if (error) throw new ApiError(502, "base", "No pudimos leer las personas de la empresa. Probá de nuevo.");
  const ids = [...new Set((miembros ?? []).map((m) => m.user_id as string))];
  if (ids.length === 0) return { personas: [] };
  const { data: perfiles, error: fallo } = await admin.from("profiles").select("id, first_name, last_name, email").in("id", ids);
  if (fallo) throw new ApiError(502, "base", "No pudimos leer las personas de la empresa. Probá de nuevo.");
  const perfil = new Map((perfiles ?? []).map((p) => [p.id as string, p]));
  return {
    personas: (miembros ?? []).flatMap((m) => {
      const p = perfil.get(m.user_id as string);
      return p ? [{ id: m.id as string, userId: p.id as string, role: m.role as string, nombre: p.first_name ?? "", apellido: p.last_name ?? "", email: p.email as string }] : [];
    }),
  };
}

const COLUMNAS_DE_PLAN = "id, slug, name, surface_label, surface_max_m2, monthly_price_usd, annual_monthly_price_usd, price_label";

/** Planes que se ofrecen (sin los «a medida»), en filas de la base: la app los arma. */
export async function leerPlanes(admin: SupabaseClient) {
  const { data, error } = await admin
    .from("subscription_plans")
    .select(COLUMNAS_DE_PLAN)
    .eq("is_active", true)
    .not("slug", "like", "custom-%")
    .order("sort_order", { ascending: true });
  if (error) throw new ApiError(502, "base", "No pudimos leer los planes. Probá de nuevo.");
  return { planes: data ?? [] };
}

/** La suscripción de una obra, en filas de la base (lib/backoffice/armadoDeObra.ts de la app la arma). */
export async function leerSuscripcionDeObra(admin: SupabaseClient, obra: string) {
  if (!UUID.test(obra)) return { suscripcion: null };
  const { data, error } = await admin
    .from("project_subscriptions")
    .select(`id, status, billing_interval, started_at, renews_at, plan:subscription_plans ( ${COLUMNAS_DE_PLAN} )`)
    .eq("project_id", obra)
    .maybeSingle();
  if (error) throw new ApiError(502, "base", "No pudimos leer la suscripción. Probá de nuevo.");
  return { suscripcion: data };
}

/** Los movimientos de facturación de una obra y su forma de pago (la app hace las cuentas). */
export async function leerFacturacionDeObra(admin: SupabaseClient, obra: string) {
  if (!UUID.test(obra)) return { cargos: [], intervalo: null };
  const [cargos, suscripcion] = await Promise.all([
    admin
      .from("subscription_billing_entries")
      .select("id, project_id, entry_type, amount_usd, discount_usd, interest_usd, description, effective_at, payment_method, created_at")
      .eq("project_id", obra)
      .order("effective_at", { ascending: false })
      .order("created_at", { ascending: false }),
    admin.from("project_subscriptions").select("billing_interval").eq("project_id", obra).maybeSingle(),
  ]);
  if (cargos.error ?? suscripcion.error) throw new ApiError(502, "base", "No pudimos leer la facturación. Probá de nuevo.");
  return { cargos: cargos.data ?? [], intervalo: (suscripcion.data?.billing_interval as string | undefined) ?? null };
}

// Copia de lib/company/formatCompanyRole.ts de la app. Si cambia una, cambia la otra.
const ROLES_DE_EMPRESA: Record<string, string> = { owner: "Owner", admin: "Admin", billing: "Billing", member: "Miembro" };
const rolDeEmpresa = (rol: string) => ROLES_DE_EMPRESA[rol.trim().toLowerCase()] ?? rol.charAt(0).toUpperCase() + rol.slice(1);

/**
 * La ficha de una persona: su fila (como en la lista), las obras a las que llega y cómo, y sus
 * invitaciones pendientes. Mismo armado que getFichaDeUsuario de la app (app/backoffice/fichas.ts).
 */
export async function leerFichaDeUsuario(admin: SupabaseClient, id: string) {
  if (!UUID.test(id)) return { usuario: null, obras: [], invitaciones: [] };
  const usuarios = await leerUsuarios(admin, (clave) => (clave === "ids" ? id : clave === "pageSize" ? "1" : undefined));
  const usuario = usuarios.filas[0] as
    | (Record<string, unknown> & { email: string; memberships: { companyId: string; role: string }[] })
    | undefined;
  if (!usuario) return { usuario: null, obras: [], invitaciones: [] };

  type Obra = { id: string; name: string | null; companies: { id: string; name: string } | { id: string; name: string }[] | null };
  const COLUMNAS = "id, name, companies ( id, name )";
  const conTodas = usuario.memberships.filter((m) => m.role === "owner" || m.role === "admin");

  const [invitaciones, miembro, cliente, porEmpresa] = await Promise.all([
    leerInvitacionesPendientes(admin, { columna: "email", valor: usuario.email.trim().toLowerCase() }),
    admin.from("project_members").select(`user_types ( slug, label ), project_roles ( slug, label ), project:projects ( ${COLUMNAS} )`).eq("user_id", id).eq("is_active", true),
    admin.from("unit_clients").select(`unit:project_units!inner ( code, project:projects ( ${COLUMNAS} ) )`).eq("user_id", id).eq("status", "active"),
    conTodas.length > 0
      ? admin.from("projects").select(`${COLUMNAS}, company_id`).in("company_id", conTodas.map((m) => m.companyId)).order("name")
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (miembro.error ?? cliente.error ?? porEmpresa.error) throw new ApiError(502, "base", "No pudimos leer las obras de la persona. Probá de nuevo.");

  const obras = new Map<string, { id: string; nombre: string; empresa: { id: string; nombre: string } | null; vinculos: string[] }>();
  const sumar = (obra: Obra | null, vinculo: string) => {
    if (!obra) return;
    const empresa = una(obra.companies);
    const previa = obras.get(obra.id) ?? {
      id: obra.id,
      nombre: obra.name?.trim() || "Obra sin título",
      empresa: empresa ? { id: empresa.id, nombre: empresa.name } : null,
      vinculos: [],
    };
    if (!previa.vinculos.includes(vinculo)) previa.vinculos.push(vinculo);
    obras.set(obra.id, previa);
  };
  type Etiqueta = { slug: string; label: string };
  for (const m of miembro.data ?? []) {
    const tipo = una(m.user_types as Etiqueta | Etiqueta[] | null);
    const rol = una(m.project_roles as Etiqueta | Etiqueta[] | null);
    if (tipo?.slug === "cliente") sumar(una(m.project as unknown as Obra | Obra[] | null), "Cliente");
    else sumar(una(m.project as unknown as Obra | Obra[] | null), [rol?.label, tipo?.label].filter(Boolean).join(" · ") || "Equipo");
  }
  for (const c of cliente.data ?? []) {
    const unidad = una(c.unit as unknown as { code: string | null; project: Obra | Obra[] | null } | null);
    sumar(una(unidad?.project), unidad?.code ? `Cliente de ${unidad.code}` : "Cliente");
  }
  for (const o of (porEmpresa.data ?? []) as (Obra & { company_id: string })[]) {
    const vinculo = conTodas.find((m) => m.companyId === o.company_id);
    sumar(o, `${vinculo ? rolDeEmpresa(vinculo.role) : "Admin"} de la empresa`);
  }

  return {
    usuario,
    invitaciones,
    obras: [...obras.values()]
      .map((o) => ({ ...o, vinculos: o.vinculos.some((v) => v.startsWith("Cliente de ")) ? o.vinculos.filter((v) => v !== "Cliente") : o.vinculos }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, "es")),
  };
}

/** Búsquedas mientras se escribe (alta de obra, empresa o persona). Texto corto, pocas filas. */
export async function buscarEnElBackoffice(admin: SupabaseClient, que: string, q: (clave: string) => string | undefined) {
  const texto = (q("q") ?? "").trim().slice(0, 200);
  const uuid = (valor: string | undefined) => (valor && UUID.test(valor) ? valor : null);
  const pedido =
    que === "empresas"
      ? admin.rpc("backoffice_buscar_empresas", { p_busqueda: texto })
      : que === "parecidas"
        ? admin.rpc("backoffice_empresas_parecidas", { p_nombre: texto, p_excluir: uuid(q("excluir")) })
        : que === "personas"
          ? admin.rpc("backoffice_buscar_personas", {
              p_busqueda: texto,
              p_empresa: uuid(q("empresa")),
              p_rol: ["owner", "admin", "billing", "member"].includes(q("rol") ?? "") ? q("rol") : null,
              p_sin_otros_duenos: false,
            })
          : null;
  if (!pedido) throw new ApiError(404, "no_encontrada", "No existe esa búsqueda.");
  const { data, error } = await pedido;
  if (error) throw new ApiError(502, "base", "No pudimos buscar. Probá de nuevo.");
  return { resultados: (data ?? []) as unknown[] };
}
