import { DurableObject } from "cloudflare:workers";
import type { Entorno } from "./entorno";

/**
 * Canal en vivo de una obra (un Durable Object por obra). Solo avisa: «cambió trabajo»,
 * nunca manda datos. Cada dispositivo, al enterarse, vuelve a pedir esa pantalla por el
 * camino de siempre (con `?desde`, así que si ya estaba al día no viaja nada).
 *
 * - Conexiones con hibernación: si nadie escribe, el objeto no corre ni cobra.
 * - Avisos agrupados: una ráfaga de guardados sale como un solo aviso cada ~300 ms.
 * - Lo único guardado: un contador y, por cada parte de la obra, el número del último aviso.
 *   Al reconectar, el dispositivo dice hasta qué número vio y se le contesta qué cambió.
 * - Quién está editando (Configuración, Portal): en la conexión de cada uno, sin base.
 *
 * Mensajes del dispositivo: {tipo:"hola", desde?:number} · {tipo:"editando", pantalla:string|null}
 * y "ping" (lo contesta Cloudflare sin despertar al objeto).
 * Mensajes al dispositivo: {tipo:"al-dia", numero, cambios:string[]} · {tipo:"cambio", numero,
 * cambios:string[]} · {tipo:"presencia", personas:[{conexion, userId, nombre, editando}]}.
 */

type Persona = { conexion: string; userId: string; nombre: string; editando: string | null };

const AGRUPAR_MS = 300;
/** Partes de la obra que se pueden avisar (la quinta parte de las claves de lectura de la app). */
const PARTES = new Set([
  "resumen",
  "trabajo",
  "certificaciones",
  "unidades",
  "avances",
  "locales",
  "equipo",
  "clientes",
  "configuracion",
  "portal",
  "mi-unidad",
  "inicio",
]);
const PANTALLAS_CON_PRESENCIA = new Set(["configuracion", "portal"]);

export class CanalDeObra extends DurableObject<Entorno> {
  private numero = 0;
  private ultimos: Record<string, number> = {};
  private pendientes = new Set<string>();
  private temporizador: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: DurableObjectState, env: Entorno) {
    super(ctx, env);
    // «ping» → «pong» sin despertar al objeto: mantiene viva la conexión gratis.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.numero = (await ctx.storage.get<number>("numero")) ?? 0;
      this.ultimos = (await ctx.storage.get<Record<string, number>>("ultimos")) ?? {};
    });
  }

  /** Conexión nueva. El Worker ya validó la sesión y el acceso a la obra. */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Se espera WebSocket.", { status: 426 });
    const persona = JSON.parse(request.headers.get("x-buildon-persona") ?? "{}") as Partial<Persona>;
    if (!persona.userId) return new Response("Sin persona.", { status: 400 });

    const { 0: cliente, 1: servidor } = new WebSocketPair();
    this.ctx.acceptWebSocket(servidor);
    servidor.serializeAttachment({
      conexion: crypto.randomUUID(),
      userId: persona.userId,
      nombre: persona.nombre ?? "",
      editando: null,
    } satisfies Persona);
    // El navegador mandó el protocolo «buildon» (y el token en otro): hay que devolverlo.
    return new Response(null, { status: 101, webSocket: cliente, headers: { "sec-websocket-protocol": "buildon" } });
  }

  /** Lo llama el Worker después de un guardado que salió bien. */
  async avisar(partes: string[]): Promise<void> {
    for (const parte of partes) if (PARTES.has(parte)) this.pendientes.add(parte);
    if (this.pendientes.size === 0 || this.temporizador) return;
    this.temporizador = setTimeout(() => void this.mandarPendientes(), AGRUPAR_MS);
  }

  private async mandarPendientes() {
    this.temporizador = null;
    const cambios = [...this.pendientes];
    this.pendientes.clear();
    if (cambios.length === 0) return;
    this.numero += 1;
    for (const parte of cambios) this.ultimos[parte] = this.numero;
    await this.ctx.storage.put({ numero: this.numero, ultimos: this.ultimos });
    this.aTodos({ tipo: "cambio", numero: this.numero, cambios });
  }

  async webSocketMessage(ws: WebSocket, mensaje: string | ArrayBuffer): Promise<void> {
    if (typeof mensaje !== "string" || mensaje.length > 500) return;
    let datos: { tipo?: unknown; desde?: unknown; pantalla?: unknown };
    try {
      datos = JSON.parse(mensaje);
    } catch {
      return;
    }
    if (datos.tipo === "hola") {
      const desde = typeof datos.desde === "number" ? datos.desde : null;
      // Sin número (primera vez): nada que ponerse al día; las pantallas ya leen al abrir.
      const cambios = desde === null ? [] : Object.keys(this.ultimos).filter((p) => this.ultimos[p] > desde);
      ws.send(JSON.stringify({ tipo: "al-dia", numero: this.numero, cambios }));
      ws.send(JSON.stringify({ tipo: "presencia", personas: this.personas() }));
      return;
    }
    if (datos.tipo === "editando") {
      const pantalla = typeof datos.pantalla === "string" && PANTALLAS_CON_PRESENCIA.has(datos.pantalla) ? datos.pantalla : null;
      const persona = ws.deserializeAttachment() as Persona;
      if (persona.editando === pantalla) return;
      ws.serializeAttachment({ ...persona, editando: pantalla });
      this.aTodos({ tipo: "presencia", personas: this.personas() });
    }
  }

  async webSocketClose(ws: WebSocket, codigo: number): Promise<void> {
    try {
      ws.close(codigo === 1005 ? 1000 : codigo, "chau");
    } catch {
      /* ya cerrada */
    }
    this.aTodos({ tipo: "presencia", personas: this.personas(ws) });
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.aTodos({ tipo: "presencia", personas: this.personas(ws) });
  }

  private personas(sin?: WebSocket): Persona[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws !== sin && ws.readyState === WebSocket.OPEN)
      .map((ws) => ws.deserializeAttachment() as Persona);
  }

  private aTodos(mensaje: object) {
    const texto = JSON.stringify(mensaje);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(texto);
      } catch {
        /* conexión que se estaba cerrando */
      }
    }
  }
}

/** Qué partes de la obra cambian con cada guardado (ruta del Worker → partes a avisar). */
export function partesQueCambian(ruta: string): string[] {
  const avance = ["trabajo", "resumen", "certificaciones", "unidades", "avances", "inicio"];
  if (/^\/obras\/[^/]+\/(avances|adjuntos|certificaciones)(\/|$)/.test(ruta)) return avance;
  if (/^\/obras\/[^/]+\/subtareas$/.test(ruta)) return ["trabajo", "locales", "unidades"];
  if (/^\/obras\/[^/]+\/configuracion\//.test(ruta)) {
    return ["configuracion", "trabajo", "resumen", "certificaciones", "unidades", "portal", "mi-unidad", "inicio"];
  }
  if (/^\/obras\/[^/]+\/portal$/.test(ruta)) return ["portal", "mi-unidad"];
  if (/^\/obras\/[^/]+\/equipo(\/|$)/.test(ruta)) return ["equipo"];
  if (/^\/obras\/[^/]+\/clientes(\/|$)/.test(ruta)) return ["clientes"];
  return [];
}
