import { afterEach, describe, expect, it, vi } from "vitest";
import { tipoDelMiembro } from "../src/dominio/catalogo";
import {
  baldeDeSlug,
  baldeDeTipo,
  contarUso,
  etiquetaDeTipoEnLimites,
  mensajeDeLimite,
  subtituloDeCuposDeEquipo,
  superaElLimite,
} from "../src/dominio/cupos";
import { etiquetaDeUnidad, opcionesDeUnidades, prefijoDelPiso, unidadesPorId } from "../src/dominio/etiquetas";
import {
  correoDePedidoDeMejora,
  enviarCorreo,
  errorPublicoDeEnvio,
  escaparHtml,
  htmlDeAviso,
  htmlDeInvitacion,
  mailsSeparadosPorComa,
  origenDelSitio,
  textosDeInvitacion,
  type DatosDeInvitacion,
} from "../src/correo";
import { ApiError } from "../src/error";
import { crearToken, extrasDeInvitacion, hashDeToken, rutaDeAceptacion, urlDeAceptacion, vencimientoDeInvitacion } from "../src/invitaciones";
import { cuerpoDeCambioDeMiembro, cuerpoDeMiembroNuevo, cuerpoDePedidoDeMejora } from "../src/rutas/equipo";
import { cuerpoDeCliente, cuerpoDeInvitacionDeCliente } from "../src/rutas/clientes";

describe("lugares del plan (espejo de projectSubscriptionLimits)", () => {
  it("cada tipo cae en su balde; owner y admin comparten", () => {
    expect(baldeDeTipo("Owner")).toBe("admins");
    expect(baldeDeTipo("Admin")).toBe("admins");
    expect(baldeDeTipo("Supervisor")).toBe("supervisors");
    expect(baldeDeTipo("Operador")).toBe("operators");
    expect(baldeDeTipo("Cliente")).toBe("clients");
    expect(baldeDeSlug("raro")).toBeNull();
  });

  it("el dueño de la obra no ocupa lugar; los tipos desconocidos tampoco", () => {
    expect(contarUso(["owner", "admin", "supervisor", "supervisor", "operador", "cliente", undefined, "otro"])).toEqual({
      admins: 1,
      supervisors: 2,
      operators: 1,
      clients: 1,
    });
  });

  it("uno más entra mientras no pase el límite", () => {
    const limites = { admins: 2, supervisors: 1, operators: 0, clients: 3 };
    expect(superaElLimite({ admins: 1, supervisors: 0, operators: 0, clients: 0 }, limites, "admins")).toBe(false);
    expect(superaElLimite({ admins: 2, supervisors: 0, operators: 0, clients: 0 }, limites, "admins")).toBe(true);
    expect(superaElLimite({ admins: 0, supervisors: 0, operators: 0, clients: 0 }, limites, "operators")).toBe(true);
  });

  it("mismos textos que la app", () => {
    expect(mensajeDeLimite("supervisors", 3)).toBe("El plan actual permite hasta 3 supervisores. Mejorá el plan para agregar más.");
    expect(subtituloDeCuposDeEquipo({ usage: { admins: 1, supervisors: 2, operators: 0 }, limits: { admins: 2, supervisors: 4, operators: 5 } })).toBe(
      "1/2 Admins, 2/4 Supervisores, 0/5 operadores",
    );
    expect(etiquetaDeTipoEnLimites("Owner")).toBe("Admin");
    expect(etiquetaDeTipoEnLimites("Operador")).toBe("Operador");
  });

  it("tipo del miembro: el del catálogo o, si no se conoce, la etiqueta de la base", () => {
    expect(tipoDelMiembro({ slug: "supervisor", label: "Supervisión" })).toEqual({ userType: "Supervisor", userTypeLabel: "Supervisor" });
    expect(tipoDelMiembro({ slug: "nuevo", label: "Nuevo" })).toEqual({ userType: null, userTypeLabel: "Nuevo" });
    expect(tipoDelMiembro(null)).toEqual({ userType: null, userTypeLabel: null });
  });
});

describe("tokens de invitación (espejo de projectInvitationService)", () => {
  it("token de 32 bytes en hex, distinto cada vez", () => {
    const a = crearToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(crearToken()).not.toBe(a);
  });

  it("se guarda el SHA-256 en hex (igual que createHash de node)", async () => {
    expect(await hashDeToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const extras = await extrasDeInvitacion();
    expect(extras.token_hash).toBe(await hashDeToken(extras.token));
  });

  it("vence a los 7 días", () => {
    expect(vencimientoDeInvitacion(Date.parse("2026-11-27T12:00:00Z"))).toBe("2026-12-04T12:00:00.000Z");
  });

  it("link de aceptación como la app", () => {
    expect(rutaDeAceptacion("inv-1", "tok")).toBe("/invite/setup?invitation=inv-1&token=tok");
    expect(urlDeAceptacion("http://localhost:3000", "inv-1", "tok")).toBe("http://localhost:3000/invite/setup?invitation=inv-1&token=tok");
  });

  it("sin dirección de la app no se arma el link", () => {
    expect(() => origenDelSitio({})).toThrow(ApiError);
    expect(origenDelSitio({ APP_PUBLIC_URL: "https://test.getbuildon.com/" })).toBe("https://test.getbuildon.com");
  });
});

describe("correos (espejo de lib/email)", () => {
  const datos: DatosDeInvitacion = {
    kind: "team",
    email: "ana@ejemplo.com",
    firstName: " Ana ",
    inviterName: "Juan Pérez",
    projectName: "Torre Sur",
    organizationName: "Constructora <SA>",
    roleLabel: "Capataz",
    userTypeLabel: "Operador",
    unitLabels: [],
    acceptUrl: "https://app/invite/setup?invitation=1&token=2",
    expiresAt: new Date("2026-12-04T12:00:00Z"),
  };

  it("invitación al equipo: asunto, saludo y filas", () => {
    const t = textosDeInvitacion(datos);
    expect(t.subject).toBe("Te invitaron al equipo de Torre Sur");
    expect(t.greeting).toBe("Hola Ana,");
    expect(t.intro).toBe("Juan Pérez te invitó a sumarte al equipo de Torre Sur de Constructora <SA>. Confirmá la invitación para acceder a la obra.");
    expect(t.rows.map((r) => r.label)).toEqual(["Obra", "Empresa", "Invitó", "Tipo", "Rol"]);
  });

  it("invitación de cliente: unidades o «A confirmar»", () => {
    const t = textosDeInvitacion({ ...datos, kind: "client", organizationName: "", unitLabels: [] });
    expect(t.subject).toBe("Te invitaron a seguir Torre Sur como cliente");
    expect(t.rows).toEqual([
      { label: "Obra", value: "Torre Sur" },
      { label: "Invitó", value: "Juan Pérez" },
      { label: "Unidades", value: "A confirmar" },
    ]);
    expect(textosDeInvitacion({ ...datos, kind: "client", unitLabels: ["1A", "2B"] }).rows.at(-1)).toEqual({ label: "Unidades", value: "1A, 2B" });
  });

  it("el HTML escapa los datos y no deja marcadores sin reemplazar", () => {
    const html = htmlDeInvitacion(datos, "https://app");
    expect(html).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(html).toContain("Constructora &lt;SA&gt;");
    expect(html).toContain('src="https://app/logo-build-on-email.png"');
    expect(html).toContain("https://app/invite/setup?invitation=1&amp;token=2");
    expect(html).toContain("Este correo fue enviado a ana@ejemplo.com");
    const aviso = htmlDeAviso({ emailTitle: "T", heading: "H", intro: "I", rows: [{ label: "A", value: " " }] }, "https://app");
    expect(aviso).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(aviso).toContain("—");
  });

  it("pedido de mejora por lugares", () => {
    const c = correoDePedidoDeMejora({
      kind: "userType",
      requesterName: "Ana",
      requesterEmail: "ana@ejemplo.com",
      companyName: "—",
      projectName: "Torre Sur",
      planName: "Básico",
      userType: "Supervisor",
      seatSummary: { usage: { admins: 1, supervisors: 2, operators: 0 }, limits: { admins: 1, supervisors: 2, operators: 3 } },
    });
    expect(c.subject).toBe("[BuildOn] Solicitud de mejora de plan — Torre Sur");
    expect(c.rows.slice(5)).toEqual([
      { label: "Tipo de usuario solicitado", value: "Supervisor" },
      { label: "Uso actual del plan", value: "1/1 Admins, 2/2 Supervisores, 0/3 operadores" },
      { label: "Cupos Supervisor", value: "2/2" },
      { label: "Comentarios", value: "—" },
    ]);
  });

  it("pedido de mejora por superficie, con miles en formato argentino", () => {
    const c = correoDePedidoDeMejora({
      kind: "surface",
      requesterName: "Ana",
      requesterEmail: "ana@ejemplo.com",
      companyName: "Constructora",
      projectName: "Torre Sur",
      planName: "Básico",
      planSurfaceMaxM2: 1000,
      unitsSurfaceM2: 1250.5,
      comments: "  urgente ",
    });
    expect(c.rows.slice(5)).toEqual([
      { label: "Superficie permitida por el plan", value: "1.000 m²" },
      { label: "Suma de unidades configuradas", value: "1.250,5 m²" },
      { label: "Excedente", value: "250,5 m²" },
      { label: "Comentarios", value: "urgente" },
    ]);
  });

  it("destinatarios y escapado", () => {
    expect(mailsSeparadosPorComa(" A@x.com, ,b@y.com ")).toEqual(["a@x.com", "b@y.com"]);
    expect(mailsSeparadosPorComa(undefined)).toEqual([]);
    expect(escaparHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  it("error de Resend como lo muestra la app", () => {
    expect(errorPublicoDeEnvio('{"message":"Dominio no verificado"}')).toBe("Error de envío: Dominio no verificado");
    expect(errorPublicoDeEnvio("{}")).toBe("No se pudo enviar la solicitud. Intentá de nuevo más tarde.");
    expect(errorPublicoDeEnvio("Resend respondió con error 500.")).toBe("Error de envío: Resend respondió con error 500.");
  });
});

describe("enviarCorreo", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sin clave no llama a Resend", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(enviarCorreo({}, { to: ["a@x.com"], subject: "s", html: "h" })).rejects.toMatchObject({ status: 500, message: "Falta la configuración del correo." });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("manda con el remitente por defecto y traduce el rechazo", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "Límite diario" }), { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    await expect(enviarCorreo({ RESEND_API_KEY: "k" }, { to: ["a@x.com"], subject: "s", html: "h" })).rejects.toMatchObject({
      status: 502,
      message: "Error de envío: Límite diario",
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(JSON.parse(init.body)).toEqual({ from: "BuildOn <noreply@getbuildon.com>", to: ["a@x.com"], subject: "s", html: "h" });
  });
});

describe("etiquetas de unidades (espejo de floorLabels y buildUnitOptions)", () => {
  it("prefijo del piso", () => {
    expect(prefijoDelPiso("planta baja")).toBe("PB");
    expect(prefijoDelPiso("Piso 2")).toBe("P2");
    expect(prefijoDelPiso("subsuelo")).toBe("S");
  });

  it("código si hay; si no, identificador o prefijo + orden", () => {
    expect(etiquetaDeUnidad({ name: "Piso 1" }, { id: "u", code: " 1A " }, 3)).toBe("1A");
    expect(etiquetaDeUnidad({ name: "Piso 1", identifier: "1" }, { id: "u" }, 3)).toBe("103");
    expect(etiquetaDeUnidad({ name: "Piso 1" }, { id: "u" }, 3)).toBe("P103");
    expect(etiquetaDeUnidad({ name: "Piso 1" }, { id: "u" }, 0)).toBe("—");
  });

  it("ordena por piso y por unidad, y numera dentro de cada piso", () => {
    const pisos = [
      { id: "p2", name: "Piso 2", identifier: null, sort_order: 2 },
      { id: "p1", name: "Planta baja", identifier: null, sort_order: 1 },
    ];
    const unidades = [
      { id: "b", floor_id: "p2", code: null, sort_order: 2 },
      { id: "a", floor_id: "p2", code: null, sort_order: 1 },
      { id: "c", floor_id: "p1", code: "L1", sort_order: 1 },
    ];
    const opciones = opcionesDeUnidades(pisos, unidades);
    expect(opciones).toEqual([
      { id: "c", pillLabel: "L1", label: "Unidad L1" },
      { id: "a", pillLabel: "P201", label: "Unidad P201" },
      { id: "b", pillLabel: "P202", label: "Unidad P202" },
    ]);
    expect(unidadesPorId(["b", "x"], new Map(opciones.map((o) => [o.id, o])))).toEqual([{ id: "b", pillLabel: "P202", label: "Unidad P202" }]);
  });
});

describe("cuerpos de Equipo y Clientes", () => {
  const id = "00000000-0000-4000-a000-000000000001";

  it("alta de miembro: tipo y rol del catálogo", () => {
    const valido = { firstName: "Ana", lastName: "Paz", email: "ana@x.com", userType: "Supervisor", role: "Jefe de Obra" };
    expect(cuerpoDeMiembroNuevo.safeParse(valido).success).toBe(true);
    expect(cuerpoDeMiembroNuevo.safeParse({ ...valido, userType: "Jefe" }).success).toBe(false);
    expect(cuerpoDeMiembroNuevo.safeParse({ ...valido, role: "Arquitecto" }).success).toBe(false);
    expect(cuerpoDeCambioDeMiembro.safeParse({ userType: "Operador", role: "Capataz" }).success).toBe(true);
  });

  it("pedido de mejora: por tipo o por superficie", () => {
    expect(cuerpoDePedidoDeMejora.safeParse({ kind: "userType", userType: "Admin" }).success).toBe(true);
    expect(cuerpoDePedidoDeMejora.safeParse({ kind: "surface", planSurfaceMaxM2: 100, unitsSurfaceM2: 120, comments: "x" }).success).toBe(true);
    expect(cuerpoDePedidoDeMejora.safeParse({ kind: "surface", planSurfaceMaxM2: "100" }).success).toBe(false);
    expect(cuerpoDePedidoDeMejora.safeParse({ kind: "otro" }).success).toBe(false);
  });

  it("clientes: la lista de unidades puede venir vacía (lo rechaza la regla, con su mensaje) pero con ids válidos", () => {
    const valido = { firstName: "Ana", lastName: "Paz", email: "ana@x.com", phone: null, unitIds: [] };
    expect(cuerpoDeInvitacionDeCliente.safeParse(valido).success).toBe(true);
    expect(cuerpoDeInvitacionDeCliente.safeParse({ ...valido, unitIds: ["no-es-id"] }).success).toBe(false);
    expect(cuerpoDeCliente.safeParse({ firstName: "A", lastName: "B", phone: "11", unitIds: [id] }).success).toBe(true);
    expect(cuerpoDeCliente.safeParse({ firstName: "A", lastName: "B", unitIds: [id] }).success).toBe(false);
  });
});
