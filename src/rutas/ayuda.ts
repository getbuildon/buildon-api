import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ApiError } from "../error";

/**
 * Centro de ayuda (espejo de lib/ayuda/tipos.ts de la app). La app lee todo lo publicado de una
 * vez (y lo guarda en el dispositivo: se lee sin señal); el backoffice lee todo, con métricas.
 * Las escrituras del backoffice siguen en las server actions de la app.
 */

type FilaDeTema = { id: string; slug: string; title: string; description: string | null; icon: string | null; audience: string; sort_order: number };
type FilaDeGuia = {
  id: string;
  category_id: string;
  slug: string;
  title: string;
  summary: string | null;
  body: string;
  audience: string;
  screens: string[] | null;
  status: string;
  sort_order: number;
  featured_order: number | null;
  updated_at: string;
};

const COLUMNAS_DE_TEMA = "id, slug, title, description, icon, audience, sort_order";
const COLUMNAS_DE_GUIA = "id, category_id, slug, title, summary, body, audience, screens, status, sort_order, featured_order, updated_at";

const base = (que: string) => new ApiError(502, "base", `No pudimos ${que}. Probá de nuevo.`);

const tema = (t: FilaDeTema) => ({
  id: t.id,
  slug: t.slug,
  titulo: t.title,
  descripcion: t.description,
  icono: t.icon,
  audiencia: t.audience,
  orden: t.sort_order,
});

const guia = (g: FilaDeGuia) => ({
  id: g.id,
  temaId: g.category_id,
  slug: g.slug,
  titulo: g.title,
  resumen: g.summary,
  cuerpo: g.body,
  audiencia: g.audience,
  pantallas: g.screens ?? [],
  orden: g.sort_order,
  destacada: g.featured_order ?? null,
  actualizadaEn: g.updated_at,
});

async function leerContacto(db: SupabaseClient) {
  const r = await db.from("help_settings").select("whatsapp, email, hours").maybeSingle();
  if (r.error) throw base("leer el contacto");
  return { whatsapp: r.data?.whatsapp ?? null, email: r.data?.email ?? null, horario: r.data?.hours ?? null };
}

/** Lo que ve la persona: lo publicado (las reglas de la base no dejan leer borradores) y sus votos. */
export async function leerAyuda(db: SupabaseClient, userId: string) {
  const [temas, guias, contacto, votos] = await Promise.all([
    db.from("help_categories").select(COLUMNAS_DE_TEMA).order("sort_order").order("title"),
    db.from("help_articles").select(COLUMNAS_DE_GUIA).eq("status", "published").order("sort_order").order("title"),
    leerContacto(db),
    db.from("help_feedback").select("article_id, useful").eq("user_id", userId),
  ]);
  if (temas.error || guias.error || votos.error) throw base("leer el centro de ayuda");
  return {
    temas: ((temas.data ?? []) as FilaDeTema[]).map(tema),
    guias: ((guias.data ?? []) as FilaDeGuia[]).map(guia),
    contacto,
    votos: Object.fromEntries((votos.data ?? []).map((v) => [v.article_id as string, v.useful as boolean])),
  };
}

export const cuerpoDeVista = z.object({ guiaId: z.string().uuid(), pantalla: z.string().max(40).nullish() });
export const cuerpoDeVoto = z.object({ guiaId: z.string().uuid(), util: z.boolean(), comentario: z.string().max(1000).nullish() });
export const cuerpoDeBusqueda = z.object({
  texto: z.string().trim().min(1).max(200),
  resultados: z.number().int().min(0).max(10_000),
  audiencia: z.enum(["equipo", "cliente", "todos"]).nullish(),
  pantalla: z.string().max(40).nullish(),
});

export async function registrarVista(db: SupabaseClient, userId: string, d: z.infer<typeof cuerpoDeVista>) {
  const r = await db.from("help_views").insert({ article_id: d.guiaId, user_id: userId, screen: d.pantalla ?? null });
  if (r.error) throw base("registrar la vista");
  return { ok: true };
}

export async function votarGuia(db: SupabaseClient, userId: string, d: z.infer<typeof cuerpoDeVoto>) {
  const r = await db
    .from("help_feedback")
    .upsert(
      { article_id: d.guiaId, user_id: userId, useful: d.util, comment: d.util ? null : d.comentario?.trim() || null },
      { onConflict: "article_id,user_id" },
    );
  if (r.error) throw base("guardar tu respuesta");
  return { ok: true };
}

export async function registrarBusqueda(db: SupabaseClient, userId: string, d: z.infer<typeof cuerpoDeBusqueda>) {
  const r = await db.from("help_searches").insert({
    user_id: userId,
    query: d.texto,
    results: d.resultados,
    audience: d.audiencia ?? null,
    screen: d.pantalla ?? null,
  });
  if (r.error) throw base("registrar la búsqueda");
  return { ok: true };
}

/* ------------------------------------------------------------------ Backoffice */

const DIAS_DE_METRICAS = 30;

/** Todo (también los borradores), con vistas de los últimos 30 días y votos. Clave de servicio. */
export async function leerAyudaDelBackoffice(admin: SupabaseClient) {
  const desde = new Date(Date.now() - DIAS_DE_METRICAS * 86_400_000).toISOString();
  const [temas, guias, contacto, numeros] = await Promise.all([
    admin.from("help_categories").select(COLUMNAS_DE_TEMA).order("sort_order").order("title"),
    admin.from("help_articles").select(COLUMNAS_DE_GUIA).order("sort_order").order("title"),
    leerContacto(admin),
    admin.rpc("help_article_stats", { p_desde: desde }),
  ]);
  if (temas.error || guias.error || numeros.error) throw base("leer el centro de ayuda");
  const porGuia = new Map(
    ((numeros.data ?? []) as { article_id: string; views: number; useful: number; not_useful: number }[]).map((n) => [n.article_id, n]),
  );
  return {
    temas: ((temas.data ?? []) as FilaDeTema[]).map(tema),
    guias: ((guias.data ?? []) as FilaDeGuia[]).map((g) => {
      const n = porGuia.get(g.id);
      return { ...guia(g), estado: g.status, vistas: Number(n?.views ?? 0), utiles: Number(n?.useful ?? 0), noUtiles: Number(n?.not_useful ?? 0) };
    }),
    contacto,
  };
}

export async function leerMetricasDeAyuda(admin: SupabaseClient) {
  const desde = new Date(Date.now() - DIAS_DE_METRICAS * 86_400_000).toISOString();
  const [comentarios, huecos, busquedas] = await Promise.all([
    admin
      .from("help_feedback")
      .select("article_id, comment, updated_at, article:help_articles ( title )")
      .eq("useful", false)
      .not("comment", "is", null)
      .order("updated_at", { ascending: false })
      .limit(50),
    admin.rpc("help_search_gaps", { p_desde: desde }),
    admin.from("help_searches").select("id", { count: "exact", head: true }).gte("created_at", desde),
  ]);
  if (comentarios.error || huecos.error || busquedas.error) throw base("leer las métricas de la ayuda");
  return {
    dias: DIAS_DE_METRICAS,
    comentarios: (comentarios.data ?? []).map((f) => {
      const articulo = (Array.isArray(f.article) ? f.article[0] : f.article) as { title: string } | null;
      return { guiaId: f.article_id as string, titulo: articulo?.title ?? "", comentario: f.comment as string, fecha: f.updated_at as string };
    }),
    sinResultados: ((huecos.data ?? []) as { query: string; times: number; last_at: string }[]).map((h) => ({
      texto: h.query,
      veces: Number(h.times),
      ultima: h.last_at,
    })),
    busquedas: busquedas.count ?? 0,
  };
}
