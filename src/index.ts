import {
  cuerpoDeBusqueda,
  cuerpoDeVista,
  cuerpoDeVoto,
  leerAyuda,
  leerAyudaDelBackoffice,
  leerMetricasDeAyuda,
  registrarBusqueda,
  registrarVista,
  votarGuia,
} from "./rutas/ayuda";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono, type Context } from "hono";
import { ambiente, type Entorno } from "./entorno";
import { ApiError } from "./error";
import { puertaDelNavegador } from "./navegador";
import { accesoAObra, leerArranque, versionDe } from "./rutas/arranque";
import { leerProgresoDeObras } from "./rutas/progreso";
import { leerFilasDelResumen } from "./rutas/resumen";
import { calcularResumen } from "./dominio/resumen";
import { leerTrabajoDeObra } from "./rutas/trabajo";
import { cambiarEstado, cuerpoDeAdjuntos, cuerpoDeAvance, guardarAvance, registrarAdjuntos } from "./rutas/avances";
import { cuerpoDeCambio, leerDetalleDeAvance } from "./rutas/detalle";
import { certificar, cuerpoDeCertificacion, leerCertificaciones } from "./rutas/certificaciones";
import { horaDeCarga } from "./rutas/avances";
import { conVersionEsperada, guardarConVersion } from "./dominio/versionDeObra";
import { cuerpoDeSubtareas, guardarSubtareas, leerSubtareasDelLocal } from "./rutas/subtareas";
import { leerDetalleDeUnidad } from "./rutas/unidad";
import { crearEmpresa, cuerpoDeEmpresaNueva, cuerpoDeInformacion, cuerpoDePerfil, guardarInformacion, guardarPerfil, leerEmpresa, leerPerfil } from "./rutas/empresa";
import {
  agregarAlEquipo,
  cuerpoDeCambioDeMiembro,
  cuerpoDeMiembroNuevo,
  cuerpoDePedidoDeMejora,
  editarMiembro,
  enlaceDeInvitacion,
  leerCuposDelEquipo,
  leerEquipo,
  pedirMejoraDePlan,
  quitarDelEquipo,
  reenviarInvitacion,
  revocarInvitacionDelEquipo,
  type ContextoDeObra,
} from "./rutas/equipo";
import {
  cuerpoDeCliente,
  cuerpoDeInvitacionDeCliente,
  editarCliente,
  editarInvitacionDeCliente,
  invitarCliente,
  leerClientes,
  leerCuposDeClientes,
  quitarCliente,
  revocarInvitacionDeCliente,
} from "./rutas/clientes";
import {
  cuerpoDeAsignaciones,
  cuerpoDeDatosBasicos,
  cuerpoDeEstructura,
  cuerpoDeRubros,
  guardarAsignaciones,
  guardarDatosBasicos,
  guardarEstructura,
  guardarRubros,
  leerConfiguracion,
} from "./rutas/configuracion";
import { cuerpoDePortal, guardarPortal, leerMiUnidad, leerPortal } from "./rutas/portal";
import {
  crearObra,
  cuerpoDeBorrador,
  cuerpoDeObraNueva,
  guardarBorrador,
  leerBorrador,
  personasDeLaEmpresa,
  superficieDelBorrador,
  type ContextoDePersona,
} from "./rutas/obraNueva";
import type { Permiso } from "./permisos";
import { clienteDePersona, clienteDeServicio, esDeCuentaEliminada, sesionDe } from "./supabase";
import { partesQueCambian } from "./canal";
import { detalleDeDireccion, sugerirDirecciones } from "./rutas/direcciones";
import {
  buscarEnElBackoffice,
  filtrosDeObras,
  leerEmpresas,
  leerFacturacionDeObra,
  leerFichaDeObra,
  leerFichaDeUsuario,
  leerObras,
  leerParaAtender,
  leerPersonasDeEmpresa,
  leerPlanes,
  leerResumenCrudo,
  leerSuscripcionDeObra,
  leerTotalesDeCobranza,
  leerUsuarios,
  sesionDeAdmin,
} from "./rutas/backoffice";

export { CanalDeObra } from "./canal";

const app = new Hono<{ Bindings: Entorno }>();

/**
 * Después de cada guardado que salió bien en una obra, el canal en vivo de esa obra avisa
 * qué partes cambiaron (sin datos). No demora la respuesta y, si falla, no rompe nada:
 * los dispositivos igual se ponen al día al volver a la pantalla.
 */
app.use("/obras/:id/*", async (c, next) => {
  await next();
  if (c.req.method !== "POST" || c.res.status >= 300 || !c.env.CANAL) return;
  const partes = partesQueCambian(c.req.path);
  const obra = c.req.param("id");
  if (partes.length === 0 || !obra) return;
  const canal = c.env.CANAL.get(c.env.CANAL.idFromName(obra));
  c.executionCtx.waitUntil(canal.avisar(partes).catch((error) => console.error("canal: avisar", error)));
});

app.get("/salud", (c) => c.json({ ok: true, ambiente: ambiente(c.env) }));

/** Responde los datos con su versión; si la app ya tiene esa versión, solo avisa que no cambió. */
async function conVersion(c: Context<{ Bindings: Entorno }>, datos: object) {
  const version = await versionDe(datos);
  c.header("cache-control", "no-store");
  // La app manda la versión que tiene en `x-buildon-desde` (así la dirección no cambia y el
  // navegador reusa el permiso de CORS); `?desde=` queda para apps viejas.
  const desde = c.req.header("x-buildon-desde");
  let tiene = c.req.query("desde");
  if (desde) {
    try {
      tiene = decodeURIComponent(desde);
    } catch {
      /* mal formada: se responde entero */
    }
  }
  if (tiene === version) return c.json({ sinCambios: true, version });
  return c.json({ version, ...datos });
}

app.get("/arranque", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  const db = clienteDePersona(c.env, sesion.token);
  return conVersion(c, await leerArranque(db, sesion.userId, sesion.email, c.env.BACKOFFICE_ALLOWED_EMAILS));
});

/* Direcciones (obra nueva, configuración, backoffice): cualquiera con sesión. */
app.get("/direcciones/sugerencias", async (c) => {
  await sesionDe(c.env, c.req.raw);
  c.header("cache-control", "no-store");
  return c.json(await sugerirDirecciones(c.env, c.req.query("q") ?? "", c.req.query("sesion"), c.req.query("pais")));
});

app.get("/direcciones/:id", async (c) => {
  await sesionDe(c.env, c.req.raw);
  c.header("cache-control", "no-store");
  return c.json(await detalleDeDireccion(c.env, c.req.param("id"), c.req.query("sesion")));
});

/* Backoffice: solo super admins (se comprueba en cada pedido). Sin copia en el dispositivo. */
app.get("/backoffice/resumen", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerResumenCrudo(admin));
});

app.get("/backoffice/resumen/atender", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerParaAtender(admin));
});

app.get("/backoffice/obras", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerObras(admin, filtrosDeObras((clave) => c.req.query(clave))));
});

app.get("/backoffice/obras/:id", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerFichaDeObra(admin, c.req.param("id")));
});

app.get("/backoffice/obras/:id/suscripcion", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerSuscripcionDeObra(admin, c.req.param("id")));
});

app.get("/backoffice/obras/:id/facturacion", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerFacturacionDeObra(admin, c.req.param("id")));
});

app.get("/backoffice/planes", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerPlanes(admin));
});

app.get("/backoffice/ayuda", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerAyudaDelBackoffice(admin));
});

app.get("/backoffice/ayuda/metricas", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerMetricasDeAyuda(admin));
});

/* Centro de ayuda: cualquiera con sesión. */
app.get("/ayuda", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  return conVersion(c, await leerAyuda(clienteDePersona(c.env, sesion.token), sesion.userId));
});

app.post("/ayuda/vistas", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  const cuerpo = await cuerpoValidado(c, cuerpoDeVista);
  return c.json(await registrarVista(clienteDePersona(c.env, sesion.token), sesion.userId, cuerpo));
});

app.post("/ayuda/votos", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  const cuerpo = await cuerpoValidado(c, cuerpoDeVoto);
  return c.json(await votarGuia(clienteDePersona(c.env, sesion.token), sesion.userId, cuerpo));
});

app.post("/ayuda/busquedas", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  const cuerpo = await cuerpoValidado(c, cuerpoDeBusqueda);
  return c.json(await registrarBusqueda(clienteDePersona(c.env, sesion.token), sesion.userId, cuerpo));
});

app.get("/backoffice/empresas", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerEmpresas(admin, (clave) => c.req.query(clave)));
});

app.get("/backoffice/empresas/:id/personas", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerPersonasDeEmpresa(admin, c.req.param("id")));
});

app.get("/backoffice/usuarios", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerUsuarios(admin, (clave) => c.req.query(clave)));
});

app.get("/backoffice/usuarios/:id", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerFichaDeUsuario(admin, c.req.param("id")));
});

app.get("/backoffice/buscar/:que", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await buscarEnElBackoffice(admin, c.req.param("que"), (clave) => c.req.query(clave)));
});

app.get("/backoffice/cobranzas/totales", async (c) => {
  const { admin } = await sesionDeAdmin(c.env, c.req.raw);
  return conVersion(c, await leerTotalesDeCobranza(admin));
});

/** Avance general y semanal de las obras de la persona (tarjetas del inicio). */
app.get("/inicio/progreso", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  // Las obras salen de la lectura con el token de la persona: la RLS decide cuáles ve.
  const arranque = await leerArranque(clienteDePersona(c.env, sesion.token), sesion.userId, sesion.email);
  const obras = arranque.obras.filter((o) => o.estado !== "draft").map((o) => o.id);
  const progreso = await leerProgresoDeObras(clienteDeServicio(c.env), obras, new Date());
  // Redondeado a 2 decimales para que la versión no cambie por ruido de coma flotante.
  const redondo = Object.fromEntries(
    Object.entries(progreso).map(([id, p]) => [
      id,
      { general: Math.floor(p.general * 100 + 1e-8) / 100, semanal: Math.round(p.semanal * 100) / 100 },
    ]),
  );
  return conVersion(c, { progreso: redondo });
});

/**
 * La obra pedida, si la persona tiene ese permiso en ella. El acceso sale de la misma
 * lectura que el inicio: qué tipo de usuario es y qué puede ver. Sin acceso: 404 (no se
 * dice si la obra existe).
 */
async function obraConPermiso(
  c: Context<{ Bindings: Entorno }>,
  permiso: Permiso | Permiso[] | null,
  /** Si se da: con acceso a la obra pero sin el permiso, 403 con este mensaje (en vez de 404). */
  mensajeSinPermiso?: string,
) {
  const sesion = await sesionDe(c.env, c.req.raw);
  const db = clienteDePersona(c.env, sesion.token);
  const obraId = c.req.param("id") ?? "";
  // Solo el acceso a esta obra: una tanda de consultas en paralelo.
  const obra = await accesoAObra(db, sesion.userId, obraId);
  const pedidos = permiso === null ? [] : Array.isArray(permiso) ? permiso : [permiso];
  const conPermiso = (o: NonNullable<typeof obra>) => pedidos.length === 0 || pedidos.some((p) => o.acceso.permisos[p] === true);
  if (obra && !conPermiso(obra) && mensajeSinPermiso) throw new ApiError(403, "sin_permiso", mensajeSinPermiso);
  if (!obra || !conPermiso(obra)) {
    throw new ApiError(404, "sin_acceso", "No encontramos esa obra o no tenés acceso a esta sección.");
  }
  return { db, obra, sesion };
}

/**
 * Como obraConPermiso, pero la lectura sale junto con la revisión del acceso: una vuelta a la
 * base menos (~200 ms). Solo para lecturas con el token de la persona (la RLS ya filtra) que no
 * dependen del acceso. Sin acceso, lo leído se descarta y la respuesta es la misma de siempre.
 */
async function leerConPermiso<T>(
  c: Context<{ Bindings: Entorno }>,
  permiso: Permiso,
  leer: (db: SupabaseClient, obraId: string) => Promise<T>,
) {
  const sesion = await sesionDe(c.env, c.req.raw);
  const db = clienteDePersona(c.env, sesion.token);
  const obraId = c.req.param("id") ?? "";
  const lectura = leer(db, obraId);
  // Si no hay acceso (o falla la revisión) su error no importa: que no quede como rechazo suelto.
  lectura.catch(() => {});
  const obra = await accesoAObra(db, sesion.userId, obraId);
  if (!obra || obra.acceso.permisos[permiso] !== true) {
    throw new ApiError(404, "sin_acceso", "No encontramos esa obra o no tenés acceso a esta sección.");
  }
  return { obra, datos: await lectura };
}

/** Mismo texto que checkProjectPermission de la app. */
const SIN_PERMISO_PARA_ESTO = "No tenés permiso para realizar esta acción.";

/** Equipo y Clientes: la obra con ese permiso y los dos clientes (persona y servicio). */
async function contextoDeObra(c: Context<{ Bindings: Entorno }>, permiso: Permiso, mensajeSinPermiso?: string): Promise<ContextoDeObra> {
  const { db, obra, sesion } = await obraConPermiso(c, permiso, mensajeSinPermiso);
  return { db, servicio: clienteDeServicio(c.env), env: c.env, obra: obra.id, userId: sesion.userId, email: sesion.email };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Un id de la ruta; si no tiene forma de id, 404 con el mensaje de la app. */
function idDeRuta(c: Context<{ Bindings: Entorno }>, nombre: string, noExiste: string): string {
  const id = c.req.param(nombre) ?? "";
  if (!UUID.test(id)) throw new ApiError(404, "no_existe", noExiste);
  return id;
}

/** El cuerpo JSON validado; si no cumple, 400 con un mensaje claro. */
async function cuerpoValidado<T>(c: Context<{ Bindings: Entorno }>, esquema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } }): Promise<T> {
  const crudo = await c.req.json().catch(() => null);
  const resultado = esquema.safeParse(crudo);
  if (!resultado.success) throw new ApiError(400, "invalido", "Los datos enviados no son válidos.");
  return resultado.data;
}

/** El resumen de una obra: el Dashboard (avance por piso y por unidad, y los números de arriba). */
app.get("/obras/:id/resumen", async (c) => {
  const { obra, datos } = await leerConPermiso(c, "viewDashboard", leerFilasDelResumen);
  return conVersion(c, calcularResumen({ ...datos, unidadesPermitidas: obra.acceso.unidades, ahora: new Date() }));
});

/** Trabajo diario: estructura de la obra, tareas y el último avance de cada una. */
app.get("/obras/:id/trabajo", async (c) => {
  const { datos } = await leerConPermiso(c, "loadProgress", leerTrabajoDeObra);
  return conVersion(c, datos);
});

/** Cargar avance. Se puede repetir sin duplicar: los ids de cada avance los pone la app. */
app.post("/obras/:id/avances", async (c) => {
  const { db, obra, sesion } = await obraConPermiso(c, "loadProgress");
  const cuerpo = await cuerpoValidado(c, cuerpoDeAvance);
  return c.json(await guardarAvance(db, obra.id, sesion.userId, cuerpo, new Date()));
});

/** Las fotos de un avance (ya subidas al almacenamiento). También se puede repetir. */
app.post("/obras/:id/adjuntos", async (c) => {
  // Fotos de una carga nueva (cargar avance) o de un cambio de estado (editar).
  const { db, obra, sesion } = await obraConPermiso(c, ["loadProgress", "editTasks"]);
  const cuerpo = await cuerpoValidado(c, cuerpoDeAdjuntos);
  return c.json(await registrarAdjuntos(db, obra.id, sesion.userId, cuerpo));
});

/** El detalle de un trabajo cargado (estado, comentarios, fotos, historial). */
app.get("/obras/:id/avances/:avance", async (c) => {
  const { db, obra } = await obraConPermiso(c, null);
  return conVersion(c, await leerDetalleDeAvance(db, clienteDeServicio(c.env), obra.id, c.req.param("avance"), obra.acceso));
});

/** Cambiar el estado de un trabajo cargado: suma un avance nuevo. Se puede repetir sin duplicar. */
app.post("/obras/:id/avances/:avance/cambio", async (c) => {
  const { db, obra, sesion } = await obraConPermiso(c, "editTasks");
  const cuerpo = await cuerpoValidado(c, cuerpoDeCambio);
  const acceso = { unidades: obra.acceso.unidades, puedeCertificar: obra.acceso.permisos.certifyTasks === true };
  return c.json(await cambiarEstado(db, obra.id, sesion.userId, c.req.param("avance"), cuerpo, acceso, new Date()));
});

/** Las subtareas de una tarea en un local y el último tilde de cada una. */
app.get("/obras/:id/locales/:unidad/tareas/:tarea/subtareas", async (c) => {
  const { db, obra } = await obraConPermiso(c, null);
  return conVersion(c, await leerSubtareasDelLocal(db, obra.id, c.req.param("unidad"), c.req.param("tarea"), obra.acceso.unidades));
});

/** Tildar o destildar subtareas. Se puede repetir sin duplicar: los ids los pone la app. */
app.post("/obras/:id/subtareas", async (c) => {
  const { db, obra, sesion } = await obraConPermiso(c, ["loadProgress", "configureProject"]);
  const cuerpo = await cuerpoValidado(c, cuerpoDeSubtareas);
  return c.json(await guardarSubtareas(db, obra.id, sesion.userId, cuerpo, obra.acceso.unidades, new Date()));
});

/** Certificaciones: tareas completadas para certificar y las ya certificadas. */
app.get("/obras/:id/certificaciones", async (c) => {
  const { db, obra } = await obraConPermiso(c, "viewDashboard");
  return conVersion(c, await leerCertificaciones(db, clienteDeServicio(c.env), obra.id, obra.acceso.permisos.certifyTasks === true));
});

/** Certificar una o varias tareas. Se puede repetir sin duplicar. */
app.post("/obras/:id/certificaciones", async (c) => {
  const { db, obra, sesion } = await obraConPermiso(c, "certifyTasks");
  const cuerpo = await cuerpoValidado(c, cuerpoDeCertificacion);
  return c.json(await certificar(db, obra.id, sesion.userId, cuerpo, horaDeCarga(cuerpo.hechoEn, new Date())));
});

/** El detalle de una unidad: avance y tareas con su estado. */
app.get("/obras/:id/unidades/:unidad", async (c) => {
  const { db, obra } = await obraConPermiso(c, null);
  return conVersion(c, await leerDetalleDeUnidad(db, clienteDeServicio(c.env), obra.id, c.req.param("unidad"), obra.acceso));
});

/** Mi Perfil (con tu rol en la obra, si se pide). */
app.get("/perfil", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  return conVersion(c, await leerPerfil(clienteDePersona(c.env, sesion.token), sesion.userId, c.req.query("obra") ?? null));
});

app.post("/perfil", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  const cuerpo = await cuerpoValidado(c, cuerpoDePerfil);
  return c.json(await guardarPerfil(clienteDePersona(c.env, sesion.token), sesion.userId, cuerpo));
});

/** El área de la empresa: datos, tu rol, suscripciones y miembros. */
app.get("/empresas/:id", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  return conVersion(c, await leerEmpresa(clienteDePersona(c.env, sesion.token), sesion.userId, c.req.param("id")));
});

app.post("/empresas/:id/informacion", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  const cuerpo = await cuerpoValidado(c, cuerpoDeInformacion);
  return c.json(await guardarInformacion(clienteDePersona(c.env, sesion.token), sesion.userId, c.req.param("id"), cuerpo));
});

app.post("/empresas", async (c) => {
  const sesion = await sesionDe(c.env, c.req.raw);
  const cuerpo = await cuerpoValidado(c, cuerpoDeEmpresaNueva);
  return c.json(await crearEmpresa(clienteDePersona(c.env, sesion.token), cuerpo));
});

/* ------------------------------------------------------------------ Equipo de la obra */
// Espejo de app/project/[projectId]/equipo/actions.ts. Leer: quien ve el Dashboard (igual
// que la sección «equipo» de la app); sumar e invitar: addUsers; editar y quitar: editPermissions.

app.get("/obras/:id/equipo", async (c) => {
  return conVersion(c, await leerEquipo(await contextoDeObra(c, "viewDashboard")));
});

app.get("/obras/:id/equipo/cupos", async (c) => {
  const ctx = await contextoDeObra(c, "viewDashboard");
  return conVersion(c, { seatSummary: await leerCuposDelEquipo(ctx.db, ctx.obra) });
});

app.post("/obras/:id/equipo", async (c) => {
  const ctx = await contextoDeObra(c, "addUsers", SIN_PERMISO_PARA_ESTO);
  return c.json(await agregarAlEquipo(ctx, await cuerpoValidado(c, cuerpoDeMiembroNuevo)));
});

app.post("/obras/:id/equipo/invitaciones/:invitacion/enlace", async (c) => {
  const ctx = await contextoDeObra(c, "addUsers", SIN_PERMISO_PARA_ESTO);
  return c.json(await enlaceDeInvitacion(ctx, idDeRuta(c, "invitacion", "No se encontró la invitación.")));
});

app.post("/obras/:id/equipo/invitaciones/:invitacion/reenviar", async (c) => {
  const ctx = await contextoDeObra(c, "addUsers", SIN_PERMISO_PARA_ESTO);
  return c.json(await reenviarInvitacion(ctx, idDeRuta(c, "invitacion", "No se encontró la invitación.")));
});

app.post("/obras/:id/equipo/invitaciones/:invitacion/revocar", async (c) => {
  const ctx = await contextoDeObra(c, "addUsers", SIN_PERMISO_PARA_ESTO);
  return c.json(await revocarInvitacionDelEquipo(ctx, idDeRuta(c, "invitacion", "No se encontró la invitación.")));
});

app.post("/obras/:id/equipo/:miembro/quitar", async (c) => {
  const ctx = await contextoDeObra(c, "editPermissions", SIN_PERMISO_PARA_ESTO);
  return c.json(await quitarDelEquipo(ctx, idDeRuta(c, "miembro", "Miembro no encontrado.")));
});

app.post("/obras/:id/equipo/:miembro", async (c) => {
  const ctx = await contextoDeObra(c, "editPermissions", SIN_PERMISO_PARA_ESTO);
  const miembro = idDeRuta(c, "miembro", "Miembro no encontrado.");
  return c.json(await editarMiembro(ctx, miembro, await cuerpoValidado(c, cuerpoDeCambioDeMiembro)));
});

/** Pedirle a BuildOn más lugares o más superficie (correo interno). */
app.post("/obras/:id/mejora-de-plan", async (c) => {
  const ctx = await contextoDeObra(c, "addUsers", SIN_PERMISO_PARA_ESTO);
  return c.json(await pedirMejoraDePlan(ctx, await cuerpoValidado(c, cuerpoDePedidoDeMejora)));
});

/* ------------------------------------------------------------------ Clientes de la obra */
// Espejo de app/project/[projectId]/clientes/actions.ts. Todo con manageClients (igual que
// la sección «clientes» de la app).

app.get("/obras/:id/clientes", async (c) => {
  return conVersion(c, await leerClientes(await contextoDeObra(c, "manageClients")));
});

app.get("/obras/:id/clientes/cupos", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients");
  return conVersion(c, { seatSummary: await leerCuposDeClientes(ctx.db, ctx.servicio, ctx.obra) });
});

app.post("/obras/:id/clientes", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients", SIN_PERMISO_PARA_ESTO);
  return c.json(await invitarCliente(ctx, await cuerpoValidado(c, cuerpoDeInvitacionDeCliente)));
});

app.post("/obras/:id/clientes/invitaciones/:invitacion/enlace", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients", SIN_PERMISO_PARA_ESTO);
  return c.json(await enlaceDeInvitacion(ctx, idDeRuta(c, "invitacion", "No se encontró la invitación.")));
});

app.post("/obras/:id/clientes/invitaciones/:invitacion/reenviar", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients", SIN_PERMISO_PARA_ESTO);
  return c.json(await reenviarInvitacion(ctx, idDeRuta(c, "invitacion", "No se encontró la invitación.")));
});

app.post("/obras/:id/clientes/invitaciones/:invitacion/revocar", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients", SIN_PERMISO_PARA_ESTO);
  return c.json(await revocarInvitacionDeCliente(ctx, idDeRuta(c, "invitacion", "No se encontró la invitación.")));
});

app.post("/obras/:id/clientes/invitaciones/:invitacion", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients", SIN_PERMISO_PARA_ESTO);
  const invitacion = idDeRuta(c, "invitacion", "Invitación no encontrada.");
  return c.json(await editarInvitacionDeCliente(ctx, invitacion, await cuerpoValidado(c, cuerpoDeInvitacionDeCliente)));
});

app.post("/obras/:id/clientes/:cliente/quitar", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients", SIN_PERMISO_PARA_ESTO);
  return c.json(await quitarCliente(ctx, idDeRuta(c, "cliente", "No se pudo cargar el cliente actualizado.")));
});

app.post("/obras/:id/clientes/:cliente", async (c) => {
  const ctx = await contextoDeObra(c, "manageClients", SIN_PERMISO_PARA_ESTO);
  const cliente = idDeRuta(c, "cliente", "No se pudo cargar el cliente actualizado.");
  return c.json(await editarCliente(ctx, cliente, await cuerpoValidado(c, cuerpoDeCliente)));
});

/* ------------------------------------------------------------------ Canal en vivo */

/** Conexión al canal de la obra: cualquiera con acceso a la obra (los clientes no lo usan). */
app.get("/obras/:id/canal", async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") throw new ApiError(426, "invalido", "Se espera WebSocket.");
  if (!c.env.CANAL) throw new ApiError(503, "sin_canal", "El canal en vivo no está disponible.");
  const { db, obra, sesion } = await obraConPermiso(c, null);
  const perfil = await db.from("profiles").select("first_name, last_name").eq("id", sesion.userId).maybeSingle();
  const nombre = [perfil.data?.first_name, perfil.data?.last_name].filter(Boolean).join(" ").trim() || sesion.email || "";
  const pedido = new Request(c.req.raw);
  pedido.headers.set("x-buildon-persona", JSON.stringify({ userId: sesion.userId, nombre }));
  return c.env.CANAL.get(c.env.CANAL.idFromName(obra.id)).fetch(pedido);
});

/* ------------------------------------------------------------------ Configuración de la obra */

app.get("/obras/:id/configuracion", async (c) => {
  const { db, obra } = await obraConPermiso(c, "configureProject");
  return conVersion(c, await leerConfiguracion(db, obra.id));
});

app.post("/obras/:id/configuracion/datos", async (c) => {
  const { db, obra } = await obraConPermiso(c, "configureProject", SIN_PERMISO_PARA_ESTO);
  const { version, ...cuerpo } = await cuerpoValidado(c, cuerpoDeDatosBasicos.extend(conVersionEsperada));
  return c.json(await guardarConVersion(db, obra.id, "config", version, () => guardarDatosBasicos(db, obra.id, cuerpo)));
});

app.post("/obras/:id/configuracion/estructura", async (c) => {
  const { db, obra } = await obraConPermiso(c, "configureProject", SIN_PERMISO_PARA_ESTO);
  const { version, ...cuerpo } = await cuerpoValidado(c, cuerpoDeEstructura.extend(conVersionEsperada));
  return c.json(await guardarConVersion(db, obra.id, "config", version, () => guardarEstructura(db, obra.id, cuerpo)));
});

app.post("/obras/:id/configuracion/rubros", async (c) => {
  const { db, obra } = await obraConPermiso(c, "configureProject", SIN_PERMISO_PARA_ESTO);
  const { version, ...cuerpo } = await cuerpoValidado(c, cuerpoDeRubros.extend(conVersionEsperada));
  return c.json(await guardarConVersion(db, obra.id, "config", version, () => guardarRubros(db, obra.id, cuerpo)));
});

app.post("/obras/:id/configuracion/asignaciones", async (c) => {
  const { db, obra } = await obraConPermiso(c, "configureProject", SIN_PERMISO_PARA_ESTO);
  const { version, ...cuerpo } = await cuerpoValidado(c, cuerpoDeAsignaciones.extend(conVersionEsperada));
  return c.json(await guardarConVersion(db, obra.id, "config", version, () => guardarAsignaciones(db, obra.id, cuerpo)));
});

/**
 * Las imágenes de la obra (portada, planos, renders) se guardan desde la app directo en la
 * base. Después, la app llama acá solo para que el canal en vivo avise (middleware de arriba).
 */
app.post("/obras/:id/configuracion/imagenes", async (c) => {
  await obraConPermiso(c, "configureProject", SIN_PERMISO_PARA_ESTO);
  return c.json({ ok: true as const });
});

/* ------------------------------------------------------------------ Portal Clientes (lo edita el equipo) */

app.get("/obras/:id/portal", async (c) => {
  const { db, obra, sesion } = await obraConPermiso(c, "configureProject");
  return conVersion(c, await leerPortal(db, obra.id, sesion.userId));
});

app.post("/obras/:id/portal", async (c) => {
  const { db, obra } = await obraConPermiso(c, "configureProject", SIN_PERMISO_PARA_ESTO);
  const { version, ...cuerpo } = await cuerpoValidado(c, cuerpoDePortal.extend(conVersionEsperada));
  return c.json(await guardarConVersion(db, obra.id, "portal", version, () => guardarPortal(db, obra.id, cuerpo)));
});

/** «Mi Unidad»: el portal del cliente. */
app.get("/obras/:id/mi-unidad", async (c) => {
  const { db, obra, sesion } = await obraConPermiso(c, "clientPortal");
  return conVersion(c, await leerMiUnidad(db, obra.id, sesion.userId, obra.acceso.unidades));
});

/* ------------------------------------------------------------------ Crear obra */

async function contextoDePersona(c: Context<{ Bindings: Entorno }>): Promise<ContextoDePersona> {
  const sesion = await sesionDe(c.env, c.req.raw);
  return { db: clienteDePersona(c.env, sesion.token), servicio: clienteDeServicio(c.env), userId: sesion.userId };
}

app.post("/borradores", async (c) => {
  const ctx = await contextoDePersona(c);
  return c.json(await guardarBorrador(ctx, await cuerpoValidado(c, cuerpoDeBorrador)));
});

app.get("/borradores/:id", async (c) => {
  const ctx = await contextoDePersona(c);
  return conVersion(c, await leerBorrador(ctx, idDeRuta(c, "id", "No se encontró la obra.")));
});

app.get("/borradores/:id/superficie", async (c) => {
  const ctx = await contextoDePersona(c);
  return c.json({ maxM2: await superficieDelBorrador(ctx, idDeRuta(c, "id", "No se encontró la obra.")) });
});

app.post("/obras", async (c) => {
  const ctx = await contextoDePersona(c);
  return c.json(await crearObra(ctx, await cuerpoValidado(c, cuerpoDeObraNueva)));
});

app.get("/empresas/:id/personas", async (c) => {
  const ctx = await contextoDePersona(c);
  return conVersion(c, await personasDeLaEmpresa(ctx, idDeRuta(c, "id", "No encontramos esa empresa.")));
});

app.notFound((c) => c.json({ code: "no_existe", message: "Esa dirección no existe." }, 404));

app.onError(async (error, c) => {
  if (error instanceof ApiError) {
    if (await esDeCuentaEliminada(c.env, c.req.raw, error.status)) {
      return c.json({ code: "cuenta_eliminada", message: "Tu cuenta fue eliminada." }, 401);
    }
    return c.json({ code: error.code, message: error.message }, error.status as 400);
  }
  console.error("error sin manejar", error);
  return c.json({ code: "interno", message: "Algo salió mal. Probá de nuevo." }, 500);
});

function medir(env: Entorno, request: Request, status: number, desde: number) {
  try {
    env.METRICAS?.writeDataPoint({
      blobs: [request.method, new URL(request.url).pathname, String(status)],
      doubles: [Date.now() - desde, status],
      indexes: [new URL(request.url).pathname],
    });
  } catch {
    /* medir nunca rompe un pedido */
  }
}

export default {
  async fetch(request: Request, env: Entorno, ctx: ExecutionContext): Promise<Response> {
    const desde = Date.now();
    const respuesta = await puertaDelNavegador(request, env, async () => app.fetch(request, env, ctx));
    medir(env, request, respuesta.status, desde);
    return respuesta;
  },
} satisfies ExportedHandler<Entorno>;
