import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Entorno } from "./entorno";
import { ApiError, sinSesion } from "./error";
import { fetchConReintento } from "./reintento";

const opciones = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: fetchConReintento },
} as const;

/**
 * Cliente con el token de la persona: la base aplica la RLS por rol en cada consulta.
 * Es el camino normal de toda lectura y escritura.
 */
export function clienteDePersona(env: Entorno, token: string): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    ...opciones,
    global: { ...opciones.global, headers: { Authorization: `Bearer ${token}` } },
  });
}

/** Saltea la RLS. Solo para datos que la RLS no da y la pantalla necesita (p. ej. nombres del equipo). */
export function clienteDeServicio(env: Entorno): SupabaseClient {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new ApiError(500, "config", "Falta la configuración del servidor.");
  }
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, opciones);
}

export type Sesion = { userId: string; email: string | null; token: string };

export function tokenDe(request: Request): string | null {
  const valor = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(valor);
  if (match?.[1]?.trim()) return match[1].trim();
  // El canal en vivo (WebSocket) no puede mandar encabezados: el token viaja como
  // subprotocolo «bearer.<token>», junto a «buildon» (src/canal.ts).
  const protocolos = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  const conToken = protocolos.find((p) => p.startsWith("bearer."));
  return conToken ? conToken.slice("bearer.".length) || null : null;
}

/**
 * Un solo cliente para validar sesiones, que vive entre pedidos: guarda las claves
 * públicas de firma (JWKS) en memoria y no las vuelve a descargar en cada pedido.
 */
let clienteDeAuth: { url: string; cliente: SupabaseClient } | null = null;
function auth(env: Entorno): SupabaseClient {
  if (clienteDeAuth?.url !== env.SUPABASE_URL) {
    clienteDeAuth = { url: env.SUPABASE_URL, cliente: createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, opciones) };
  }
  return clienteDeAuth.cliente;
}

/** Valida el token (firma y vencimiento) sin un viaje extra a Auth cuando las claves son asimétricas. */
export async function sesionDe(env: Entorno, request: Request): Promise<Sesion> {
  const token = tokenDe(request);
  if (!token) throw sinSesion();
  const { data, error } = await auth(env).auth.getClaims(token);
  const claims = data?.claims;
  if (error || !claims?.sub) throw sinSesion();
  return { userId: claims.sub, email: typeof claims.email === "string" ? claims.email : null, token };
}

/**
 * Un pedido falló por permisos o porque no encontró algo: ¿será que la cuenta se eliminó y el
 * pase todavía vale (dura hasta una hora)? Solo se pregunta en ese caso, nunca en los pedidos que
 * salen bien, así no se paga un viaje extra por pedido.
 */
export async function esDeCuentaEliminada(env: Entorno, request: Request, status: number): Promise<boolean> {
  if (status < 400 || status >= 500 || status === 401 || status === 429) return false;
  try {
    const sesion = await sesionDe(env, request);
    const { data, error } = await clienteDeServicio(env).auth.admin.getUserById(sesion.userId);
    if (error) return error.status === 404 || /not found|does not exist/i.test(error.message);
    return !data.user;
  } catch {
    return false;
  }
}
