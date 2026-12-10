import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { una } from "../dominio/catalogo";
import { coordenadasParaElClima, fetchProjectWeather, resolveWeatherLocation } from "../dominio/espejo/openMeteo";
import { validatePortalClientesContent } from "../dominio/espejo/portalClientesValidation";
import { ApiError } from "../error";

/**
 * Portal Clientes, lo que edita el equipo: espejo de portal-clientes/actions.ts de la app.
 * Con el token de la persona (la RLS exige poder configurar la obra).
 */

const base = (que: string) => new ApiError(502, "base", `No pudimos ${que}. Probá de nuevo.`);
const falla = (mensaje: string) => new ApiError(400, "invalido", mensaje);

/** Espejo de loadPortalClientesData. */
export async function leerContenido(db: SupabaseClient, obra: string) {
  const [novedades, hitos, proyecto] = await Promise.all([
    db.from("project_portal_news").select("id, title, description, image_url, sort_order").eq("project_id", obra).order("sort_order"),
    db.from("project_portal_milestones").select("id, name, description, estimated_date, status, sort_order").eq("project_id", obra).order("sort_order"),
    db.from("projects").select("weather_city, location").eq("id", obra).maybeSingle(),
  ]);
  if (novedades.error || hitos.error || proyecto.error) throw base("leer el portal");
  return {
    news: (novedades.data ?? []).map((n) => ({ id: n.id, title: n.title, description: n.description, imageUrl: n.image_url, sortOrder: n.sort_order })),
    milestones: (hitos.data ?? []).map((h) => ({
      id: h.id,
      name: h.name,
      description: h.description ?? "",
      estimatedDate: h.estimated_date,
      status: h.status,
      sortOrder: h.sort_order,
    })),
    weatherCity: proyecto.data?.weather_city?.trim() || proyecto.data?.location?.trim() || "",
  };
}

const nombreDesdeMail = (mail: string) => {
  const local = mail.split("@")[0]?.trim();
  return local ? local.charAt(0).toUpperCase() + local.slice(1) : "Usuario";
};

/** Etiqueta del piso: el identificador o el nombre corto (espejo de getFloorDisplayLabel). */
function etiquetaDelPiso(piso: { name: string; identifier: string | null }): string {
  const id = piso.identifier?.trim();
  if (id) return id;
  const partes = piso.name.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return piso.name;
  if (partes.length === 1) return partes[0];
  return partes.map((p) => (/^\d+$/.test(p) ? p : (p[0]?.toUpperCase() ?? ""))).join("");
}

const COLUMNAS_DE_UNIDAD = "id, code, name, unit_type, room_count, square_meters, render_url, sort_order, floor:project_floors(name, identifier)";

type FilaDeUnidadDelPortal = {
  id: string;
  code: string | null;
  name: string | null;
  unit_type: string | null;
  room_count: number | null;
  square_meters: number | string | null;
  render_url: string | null;
  floor: { name: string; identifier: string | null } | { name: string; identifier: string | null }[] | null;
};

function unidadDelPortal(u: FilaDeUnidadDelPortal) {
  const piso = una(u.floor);
  return {
    id: u.id,
    code: u.code?.trim() || "Sin código",
    name: u.name,
    unitType: u.unit_type,
    roomCount: u.room_count,
    squareMeters: u.square_meters == null || !Number.isFinite(Number(u.square_meters)) ? null : Number(u.square_meters),
    renderUrl: u.render_url,
    floorLabel: piso ? etiquetaDelPiso(piso) : null,
  };
}

function saludoPara(perfil: { first_name: string | null; last_name: string | null; email: string | null } | null): string {
  const nombre = perfil?.first_name?.trim() ?? "";
  const completo = [nombre, perfil?.last_name?.trim() ?? ""].filter(Boolean).join(" ") || nombreDesdeMail(perfil?.email ?? "");
  return nombre || completo.split(" ")[0] || "Cliente";
}

/** El clima de la obra según su ciudad o su dirección. */
function climaDe(
  p: {
    location: string | null;
    weather_city: string | null;
    location_lat?: number | null;
    location_lng?: number | null;
    location_city?: string | null;
    companies: unknown;
  } | null,
) {
  const empresa = una(p?.companies as { country: string | null } | { country: string | null }[] | null);
  return fetchProjectWeather({
    location: resolveWeatherLocation(p?.weather_city, p?.location),
    country: empresa?.country ?? null,
    coordenadas: coordenadasParaElClima(p),
  });
}

/** Espejo de getMiUnidadPageData: lo que ve el cliente. `delAcceso`: las unidades de su acceso (null = todas). */
export async function leerMiUnidad(db: SupabaseClient, obra: string, userId: string, delAcceso: string[] | null) {
  const [contenido, perfil, proyecto, propias] = await Promise.all([
    leerContenido(db, obra),
    db.from("profiles").select("first_name, last_name, email").eq("id", userId).maybeSingle(),
    db.from("projects").select("name, location, weather_city, location_lat, location_lng, location_city, end_date, companies(country)").eq("id", obra).maybeSingle(),
    db
      .from("unit_clients")
      .select("unit_id, unit:project_units!inner ( project_id )")
      .eq("user_id", userId)
      .eq("status", "active")
      .eq("unit.project_id", obra),
  ]);
  if (perfil.error || proyecto.error || propias.error) throw base("leer tu unidad");
  const p = proyecto.data;
  const ids = (propias.data ?? []).length > 0 ? (propias.data ?? []).map((f) => f.unit_id as string) : (delAcceso ?? []);
  const [weather, unidades] = await Promise.all([
    climaDe(p),
    ids.length > 0
      ? db.from("project_units").select(COLUMNAS_DE_UNIDAD).eq("project_id", obra).in("id", ids).order("sort_order")
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (unidades.error) throw base("leer tu unidad");
  return {
    ...contenido,
    projectName: p?.name?.trim() || "Proyecto",
    projectLocation: p?.location?.trim() ?? "",
    projectEndDate: p?.end_date ?? null,
    weather,
    units: ((unidades.data ?? []) as FilaDeUnidadDelPortal[]).map(unidadDelPortal),
    greetingName: saludoPara(perfil.data),
  };
}

/** Espejo de getPortalClientesPageData. */
export async function leerPortal(db: SupabaseClient, obra: string, userId: string) {
  const [data, perfil, proyecto, unidades] = await Promise.all([
    leerContenido(db, obra),
    db.from("profiles").select("first_name, last_name, email").eq("id", userId).maybeSingle(),
    db.from("projects").select("name, location, weather_city, location_lat, location_lng, location_city, end_date, portal_version, companies(country)").eq("id", obra).maybeSingle(),
    db
      .from("project_units")
      .select(COLUMNAS_DE_UNIDAD)
      .eq("project_id", obra)
      .order("sort_order")
      .limit(4),
  ]);
  if (perfil.error || proyecto.error || unidades.error) throw base("leer el portal");

  const p = proyecto.data;
  const weather = await climaDe(p);

  return {
    data,
    /** De qué versión parte quien edita: se manda al publicar (versionDeObra.ts). */
    portalVersion: Number(p?.portal_version ?? 0),
    previewContext: {
      greetingName: saludoPara(perfil.data),
      projectName: p?.name?.trim() || "Proyecto",
      projectEndDate: p?.end_date ?? null,
      weather,
      units: ((unidades.data ?? []) as FilaDeUnidadDelPortal[]).map(unidadDelPortal),
    },
  };
}

const id = z.string().uuid();
/** Los quitados pueden traer ids que nunca se guardaron (borradores): se ignoran. */
const quitados = z.array(z.string().max(120)).max(500);
const orden = z.number().int().min(0).max(10_000);

export const cuerpoDePortal = z.object({
  weatherCity: z.string().max(200),
  news: z.array(z.object({ id, title: z.string().max(300), description: z.string().max(5000), imageUrl: z.string().max(2000).nullable(), sortOrder: orden })).max(200),
  milestones: z
    .array(
      z.object({
        id,
        name: z.string().max(300),
        description: z.string().max(5000),
        estimatedDate: z.string().max(20).nullable(),
        status: z.enum(["not_started", "in_progress", "completed"]),
        sortOrder: orden,
      }),
    )
    .max(200),
  removedNewsIds: quitados,
  removedMilestoneIds: quitados,
});

const ES_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Que ninguno de esos ids sea de otra obra (guardarlo lo mudaría de obra). */
async function exigirDeEstaObra(db: SupabaseClient, tabla: string, ids: string[], obra: string) {
  if (ids.length === 0) return;
  const r = await db.from(tabla).select("id").in("id", ids).neq("project_id", obra).limit(1);
  if (r.error) throw base("guardar el portal");
  if ((r.data ?? []).length > 0) throw falla("Los datos enviados no son válidos.");
}

/**
 * Espejo de savePortalClientesContent, con dos diferencias: valida todo antes de borrar nada
 * (la app borraba primero) y guarda la lista entera de una vez.
 */
export async function guardarPortal(db: SupabaseClient, obra: string, d: z.infer<typeof cuerpoDePortal>) {
  const validacion = validatePortalClientesContent(d.news, d.milestones);
  if (!validacion.ok) throw falla(validacion.error);
  await Promise.all([
    exigirDeEstaObra(db, "project_portal_news", d.news.map((n) => n.id), obra),
    exigirDeEstaObra(db, "project_portal_milestones", d.milestones.map((m) => m.id), obra),
  ]);

  const ahora = new Date().toISOString();
  const pasos: [string, () => PromiseLike<{ error: unknown }>][] = [];
  const novedadesQuitadas = d.removedNewsIds.filter((x) => ES_ID.test(x));
  const hitosQuitados = d.removedMilestoneIds.filter((x) => ES_ID.test(x));
  if (novedadesQuitadas.length > 0)
    pasos.push(["eliminar novedades", () => db.from("project_portal_news").delete().eq("project_id", obra).in("id", novedadesQuitadas)]);
  if (hitosQuitados.length > 0)
    pasos.push(["eliminar hitos", () => db.from("project_portal_milestones").delete().eq("project_id", obra).in("id", hitosQuitados)]);
  pasos.push([
    "guardar la ciudad del clima",
    () => db.from("projects").update({ weather_city: d.weatherCity.trim() || null, updated_at: ahora }).eq("id", obra),
  ]);
  if (d.news.length > 0)
    pasos.push([
      "guardar las novedades",
      () =>
        db.from("project_portal_news").upsert(
          d.news.map((n) => ({
            id: n.id,
            project_id: obra,
            title: n.title.trim(),
            description: n.description.trim(),
            image_url: n.imageUrl,
            sort_order: n.sortOrder,
            updated_at: ahora,
          })),
          { onConflict: "id" },
        ),
    ]);
  if (d.milestones.length > 0)
    pasos.push([
      "guardar los hitos",
      () =>
        db.from("project_portal_milestones").upsert(
          d.milestones.map((m) => ({
            id: m.id,
            project_id: obra,
            name: m.name.trim(),
            description: m.description.trim(),
            estimated_date: m.estimatedDate,
            status: m.status,
            sort_order: m.sortOrder,
            updated_at: ahora,
          })),
          { onConflict: "id" },
        ),
    ]);
  for (const [que, paso] of pasos) {
    const { error } = await paso();
    if (error) throw base(que);
  }
  return { ok: true as const, data: await leerContenido(db, obra) };
}
