/** Variables y servicios que Cloudflare le pasa al Worker (wrangler.jsonc + secretos). */
export type Entorno = {
  /** `local`, `test` o `produccion`. */
  BUILDON_ENV?: string;
  /** Dirección de la app de este ambiente (CORS, links de las invitaciones y logo de los correos). */
  APP_PUBLIC_URL?: string;
  SUPABASE_URL: string;
  /** Clave pública: con el token de la persona, la base aplica la RLS por rol. */
  SUPABASE_ANON_KEY: string;
  /** Solo para lo que la RLS no cubre (nombres del equipo, invitaciones). Nunca llega al navegador. */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Mails que ven el acceso al backoffice, separados por coma (igual que en la app). */
  BACKOFFICE_ALLOWED_EMAILS?: string;
  /** Clave de Resend para mandar correos (invitaciones, pedidos de mejora de plan). Secreto. */
  RESEND_API_KEY?: string;
  /** Remitente de los correos; si no está, «BuildOn <noreply@getbuildon.com>» (igual que en la app). */
  RESEND_FROM_EMAIL?: string;
  /** A quién le llegan los pedidos de mejora de plan, separados por coma (igual que en la app). */
  LANDING_LEAD_NOTIFICATION_EMAILS?: string;
  /** Un dato por pedido: ruta, estado, ms. */
  METRICAS?: AnalyticsEngineDataset;
  /** Límite por IP de las rutas sin sesión. */
  LIMITE_NAVEGADOR?: RateLimit;
  /** Canal en vivo de cada obra (src/canal.ts): avisa qué cambió y quién está editando. */
  CANAL?: DurableObjectNamespace<import("./canal").CanalDeObra>;
  /** Clave de Google Places (API nueva), restringida a ese servicio. Secreto; sin ella no hay sugerencias de dirección. */
  GOOGLE_MAPS_KEY?: string;
  /** Límite amplio de los pedidos con sesión (una cuadrilla puede salir por la misma IP). */
  LIMITE_SESION?: RateLimit;
};

export function ambiente(env: Pick<Entorno, "BUILDON_ENV">): "local" | "test" | "produccion" {
  const valor = env.BUILDON_ENV?.trim();
  return valor === "local" || valor === "test" ? valor : "produccion";
}
