import { etiquetaDeTipoEnLimites, baldeDeTipo, subtituloDeCuposDeEquipo, type ResumenDeCuposDeEquipo } from "./dominio/cupos";
import type { TipoDeUsuarioDeObra } from "./dominio/catalogo";
import type { Entorno } from "./entorno";
import { ApiError } from "./error";
import { PLANTILLA_DE_AVISO, PLANTILLA_DE_INVITACION } from "./plantillas";

/**
 * Correos: espejo de lib/email/* de la app (sendTransactionalEmail, escapeHtml,
 * parseCommaSeparatedEmails, renderProjectInvitationEmail, renderLandingLeadEmail y
 * buildPlanUpgradeRequestEmail). Mismos asuntos, textos y armado. Si cambia uno, cambia el otro.
 */

const REMITENTE_POR_DEFECTO = "BuildOn <noreply@getbuildon.com>";

export function escaparHtml(valor: string): string {
  return valor
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Mails separados por coma, en minúscula y sin vacíos (parseCommaSeparatedEmails). */
export function mailsSeparadosPorComa(crudo: string | undefined): string[] {
  if (!crudo?.trim()) return [];
  return crudo
    .split(",")
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Dirección pública de la app (para los links de las invitaciones y el logo del correo).
 * La app usa NEXT_PUBLIC_SITE_URL; acá es APP_PUBLIC_URL, que ya define cada ambiente.
 */
export function origenDelSitio(env: Pick<Entorno, "APP_PUBLIC_URL">): string {
  const origen = env.APP_PUBLIC_URL?.trim().replace(/\/$/, "");
  if (!origen) throw new ApiError(500, "config", "Falta la dirección pública de la app.");
  return origen;
}

function fechaLarga(fecha: Date): string {
  return new Intl.DateTimeFormat("es-AR", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "America/Argentina/Buenos_Aires",
  }).format(fecha);
}

type Fila = { label: string; value: string };

function filasHtml(filas: Fila[]): string {
  return filas
    .map((fila, indice) => {
      const borde = indice === 0 ? "" : "border-top: 1px solid #edeef0;";
      return `<tr>
  <td style="padding: 14px 16px; ${borde} background-color: #fafafa; width: 38%; vertical-align: top; font-size: 13px; font-weight: 600; line-height: 1.4; color: #43484e;">
    ${escaparHtml(fila.label)}
  </td>
  <td style="padding: 14px 16px; ${borde} font-size: 14px; line-height: 1.5; color: #18191b; white-space: pre-wrap;">
    ${escaparHtml(fila.value.trim() || "—")}
  </td>
</tr>`;
    })
    .join("\n");
}

/* ------------------------------------------------------------------ Invitación */

export type DatosDeInvitacion = {
  kind: "team" | "client";
  email: string;
  firstName: string;
  inviterName: string;
  projectName: string;
  organizationName: string;
  roleLabel: string;
  userTypeLabel: string;
  unitLabels: string[];
  acceptUrl: string;
  expiresAt: Date;
};

/** Textos del correo de invitación (buildProjectInvitationEmailCopy). */
export function textosDeInvitacion(d: DatosDeInvitacion) {
  const greeting = d.firstName.trim() ? `Hola ${d.firstName.trim()},` : "Hola,";
  const organizacion = d.organizationName.trim();
  const obra = organizacion ? `${d.projectName} de ${organizacion}` : d.projectName;

  if (d.kind === "client") {
    return {
      emailTitle: `Te invitaron a seguir ${d.projectName}`,
      subject: `Te invitaron a seguir ${d.projectName} como cliente`,
      heading: "Te invitaron como cliente",
      greeting,
      intro: `${d.inviterName} te invitó a seguir el avance de ${obra}. Confirmá la invitación para ver tus unidades.`,
      ctaLabel: "Ver mi unidad",
      rows: [
        { label: "Obra", value: d.projectName },
        ...(organizacion ? [{ label: "Empresa", value: organizacion }] : []),
        { label: "Invitó", value: d.inviterName },
        { label: "Unidades", value: d.unitLabels.length > 0 ? d.unitLabels.join(", ") : "A confirmar" },
      ],
    };
  }

  return {
    emailTitle: `Te invitaron al equipo de ${d.projectName}`,
    subject: `Te invitaron al equipo de ${d.projectName}`,
    heading: "Te invitaron al equipo",
    greeting,
    intro: `${d.inviterName} te invitó a sumarte al equipo de ${obra}. Confirmá la invitación para acceder a la obra.`,
    ctaLabel: "Unirme al equipo",
    rows: [
      { label: "Obra", value: d.projectName },
      ...(organizacion ? [{ label: "Empresa", value: organizacion }] : []),
      { label: "Invitó", value: d.inviterName },
      { label: "Tipo", value: d.userTypeLabel },
      { label: "Rol", value: d.roleLabel },
    ],
  };
}

export function htmlDeInvitacion(d: DatosDeInvitacion, origen: string): string {
  const t = textosDeInvitacion(d);
  return PLANTILLA_DE_INVITACION.replaceAll("{{EMAIL_TITLE}}", escaparHtml(t.emailTitle))
    .replaceAll("{{LOGO_URL}}", escaparHtml(`${origen}/logo-build-on-email.png`))
    .replaceAll("{{HEADING}}", escaparHtml(t.heading))
    .replaceAll("{{GREETING}}", escaparHtml(t.greeting))
    .replaceAll("{{INTRO}}", escaparHtml(t.intro))
    .replaceAll("{{ROWS}}", filasHtml(t.rows))
    .replaceAll("{{CTA_LABEL}}", escaparHtml(t.ctaLabel))
    .replaceAll("{{ACCEPT_URL}}", escaparHtml(d.acceptUrl))
    .replaceAll("{{EXPIRES_AT}}", escaparHtml(fechaLarga(d.expiresAt)))
    .replaceAll("{{EMAIL}}", escaparHtml(d.email));
}

/* ------------------------------------------------------------------ Aviso interno */

export type DatosDeAviso = { emailTitle: string; heading: string; intro: string; rows: Fila[]; submittedAt?: Date };

/** El correo interno con una tabla de datos (renderLandingLeadEmail). */
export function htmlDeAviso(d: DatosDeAviso, origen: string): string {
  return PLANTILLA_DE_AVISO.replaceAll("{{EMAIL_TITLE}}", escaparHtml(d.emailTitle))
    .replaceAll("{{LOGO_URL}}", escaparHtml(`${origen}/logo-build-on-email.png`))
    .replaceAll("{{HEADING}}", escaparHtml(d.heading))
    .replaceAll("{{INTRO}}", escaparHtml(d.intro))
    .replaceAll("{{ROWS}}", filasHtml(d.rows))
    .replaceAll("{{SUBMITTED_AT}}", escaparHtml(fechaLarga(d.submittedAt ?? new Date())));
}

export type PedidoDeMejora =
  | {
      kind: "userType";
      requesterName: string;
      requesterEmail: string;
      companyName: string;
      projectName: string;
      planName: string;
      userType: TipoDeUsuarioDeObra;
      seatSummary: ResumenDeCuposDeEquipo;
      comments?: string;
    }
  | {
      kind: "surface";
      requesterName: string;
      requesterEmail: string;
      companyName: string;
      projectName: string;
      planName: string;
      planSurfaceMaxM2: number;
      unitsSurfaceM2: number;
      comments?: string;
    };

const m2 = (n: number) => `${new Intl.NumberFormat("es-AR").format(n)} m²`;

/** Asunto y filas del pedido de mejora de plan (buildPlanUpgradeRequestEmail). */
export function correoDePedidoDeMejora(p: PedidoDeMejora) {
  const comunes = {
    subject: `[BuildOn] Solicitud de mejora de plan — ${p.projectName}`,
    emailTitle: "Solicitud de mejora de plan",
    heading: "Solicitud de mejora de plan",
  };
  const encabezado = [
    { label: "Solicitante", value: p.requesterName },
    { label: "Correo del solicitante", value: p.requesterEmail },
    { label: "Organización", value: p.companyName },
    { label: "Proyecto", value: p.projectName },
    { label: "Plan actual", value: p.planName },
  ];

  if (p.kind === "surface") {
    return {
      ...comunes,
      intro: "Un usuario del proyecto solicitó ampliar el plan para aumentar la superficie cubierta de la obra.",
      rows: [
        ...encabezado,
        { label: "Superficie permitida por el plan", value: m2(p.planSurfaceMaxM2) },
        { label: "Suma de unidades configuradas", value: m2(p.unitsSurfaceM2) },
        { label: "Excedente", value: m2(p.unitsSurfaceM2 - p.planSurfaceMaxM2) },
        { label: "Comentarios", value: p.comments?.trim() || "—" },
      ],
    };
  }

  const etiqueta = etiquetaDeTipoEnLimites(p.userType);
  const balde = baldeDeTipo(p.userType);
  const uso = balde === "clients" ? null : p.seatSummary.usage[balde];
  const limite = balde === "clients" ? null : p.seatSummary.limits[balde];
  return {
    ...comunes,
    intro: "Un usuario del proyecto solicitó ampliar el plan para agregar más miembros al equipo.",
    rows: [
      ...encabezado,
      { label: "Tipo de usuario solicitado", value: etiqueta },
      { label: "Uso actual del plan", value: subtituloDeCuposDeEquipo(p.seatSummary) },
      ...(uso != null && limite != null ? [{ label: `Cupos ${etiqueta}`, value: `${uso}/${limite}` }] : []),
      { label: "Comentarios", value: p.comments?.trim() || "—" },
    ],
  };
}

/* ------------------------------------------------------------------ Envío */

function mensajeDeResend(cuerpo: string): string | null {
  if (!cuerpo.trim()) return null;
  try {
    const leido = JSON.parse(cuerpo) as { message?: string };
    return leido.message?.trim() || null;
  } catch {
    return cuerpo.trim();
  }
}

/** El error que ve la persona cuando Resend no envía (getPublicEmailSendError, caso provider_error). */
export function errorPublicoDeEnvio(error: string): string {
  const mensaje = mensajeDeResend(error);
  if (mensaje) return `Error de envío: ${mensaje}`;
  return "No se pudo enviar la solicitud. Intentá de nuevo más tarde.";
}

/**
 * Envía un correo por Resend (sendTransactionalEmail). Sin clave: 500 «Falta la
 * configuración del correo.». Si Resend lo rechaza: 502 con el mensaje que da la app.
 * No se reintenta: un reintento podría mandar el correo dos veces.
 */
export async function enviarCorreo(
  env: Pick<Entorno, "RESEND_API_KEY" | "RESEND_FROM_EMAIL">,
  correo: { to: string[]; subject: string; html: string },
): Promise<void> {
  const clave = env.RESEND_API_KEY?.trim();
  if (!clave) throw new ApiError(500, "config", "Falta la configuración del correo.");
  if (correo.to.length === 0) throw new ApiError(500, "config", "No hay destinatarios configurados.");
  const remitente = env.RESEND_FROM_EMAIL?.trim() || REMITENTE_POR_DEFECTO;

  let respuesta: Response;
  try {
    respuesta = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: remitente, to: correo.to, subject: correo.subject, html: correo.html }),
    });
  } catch {
    throw new ApiError(502, "correo", "No se pudo enviar la solicitud. Intentá de nuevo más tarde.");
  }
  if (!respuesta.ok) {
    const cuerpo = await respuesta.text().catch(() => "");
    throw new ApiError(502, "correo", errorPublicoDeEnvio(cuerpo || `Resend respondió con error ${respuesta.status}.`));
  }
}
