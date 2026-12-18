// Copia de library/lib/formatos.ts y lib/validaciones.ts de la app (repo getbuildon/buildit).
// Si cambia una, cambia la otra: la pantalla y el servidor tienen que dar el mismo mensaje.

/** De lib/landing/emailInput.ts de la app. */
function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}

export type FormatoDeCampo = "email" | "phone" | "cuit" | "number" | "percent"

/**
 * Un número como se escribe acá: «2.500» son dos mil quinientos y «2,5» dos y medio. También
 * acepta «2.5». null: no es un número.
 */
export function leerNumero(texto: string | null | undefined): number | null {
  const t = (texto ?? "").trim().replace(/\s+/g, "")
  if (!t) return null
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(t)) return Number(t.replace(/\./g, "").replace(",", "."))
  if (/^\d+([.,]\d+)?$/.test(t)) return Number(t.replace(",", "."))
  return null
}

/** 2500.5 → «2.500,5». Con separador de miles y hasta `decimales` decimales. */
export function escribirImporte(n: number | null | undefined, decimales = 2): string {
  if (n == null || !Number.isFinite(n)) return ""
  return new Intl.NumberFormat("es-AR", { maximumFractionDigits: decimales, useGrouping: true }).format(n)
}

/** Correo: sin espacios y en minúsculas. */
export const ordenarMail = (texto: string) => texto.replace(/\s+/g, "").toLowerCase()

/** Teléfono: espacios simples y el + solo al principio. «+54  11 1234-5678 » → «+54 11 1234-5678». */
export function ordenarTelefono(texto: string): string {
  const t = texto.trim().replace(/\s+/g, " ")
  const conMas = t.startsWith("+")
  const resto = t.replace(/\+/g, "").trim()
  return conMas && resto ? `+${resto}` : resto
}

/** 11 números de CUIT con guiones: 30712345678 → 30-71234567-8. Si no son 11 números, queda igual. */
export function ordenarCuit(texto: string): string {
  const d = texto.replace(/[\s-]/g, "")
  if (!/^\d{11}$/.test(d)) return texto.trim()
  return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`
}

/** Lo que se deja escribir en un correo: letras sin acento, números y . _ + - @ (los correos de uso común). */
export const CARACTERES_DE_MAIL = /[^a-zA-Z0-9@._+-]/g

/** Saca lo que nunca puede ir en ese campo, mientras se escribe. */
export function filtrarAlEscribir(formato: FormatoDeCampo, texto: string): string {
  switch (formato) {
    case "email":
      return texto.replace(CARACTERES_DE_MAIL, "")
    case "phone":
      return texto.replace(/[^\d+\-()\s.]/g, "")
    case "cuit":
      return texto.replace(/[^\d\-\s]/g, "").slice(0, 13)
    case "number":
    case "percent":
      return texto.replace(/[^\d.,]/g, "")
  }
}

/** Cómo queda el texto al salir del campo. Si no se puede leer, queda como está (el error lo marca la regla). */
export function ordenarAlSalir(formato: FormatoDeCampo, texto: string, decimales = 2): string {
  if (!texto.trim()) return ""
  switch (formato) {
    case "email":
      return ordenarMail(texto)
    case "phone":
      return ordenarTelefono(texto)
    case "cuit":
      return ordenarCuit(texto)
    case "number":
    case "percent": {
      const n = leerNumero(texto)
      return n == null ? texto.trim() : escribirImporte(n, decimales)
    }
  }
}


/*
 * Reglas de los formularios de la app y el backoffice. Las usan la pantalla y el servidor
 * (server actions; el servidor de datos tiene una copia en dominio/espejo/validaciones.ts).
 * Importaciones relativas: así corren las pruebas con node sin configuración.
 */

/** Para volver a mostrar un número en un campo, sin que «12.345» se lea como doce mil. */
export const escribirNumero = (n: number | null | undefined) => (n == null ? "" : String(n).replace(".", ","))

export function errorDeNumero(texto: string, opciones: { obligatorio?: boolean; mayorACero?: boolean; maximo?: number } = {}): string | undefined {
  if (!texto.trim()) return opciones.obligatorio ? "Completá este dato." : undefined
  const n = leerNumero(texto)
  if (n === null) return "Escribí solo números, por ejemplo 2500 o 2500,50."
  if (opciones.mayorACero && n <= 0) return "Tiene que ser mayor a cero."
  if (opciones.maximo != null && n > opciones.maximo) return `El máximo es ${new Intl.NumberFormat("es-AR").format(opciones.maximo)}.`
  return undefined
}

export function errorDePorcentaje(texto: string, opciones: { obligatorio?: boolean } = {}): string | undefined {
  if (!texto.trim()) return opciones.obligatorio ? "Completá este dato." : undefined
  const n = leerNumero(texto)
  if (n === null) return "Escribí solo números, por ejemplo 12 o 12,5."
  if (n < 0 || n > 100) return "Tiene que estar entre 0 y 100."
  return undefined
}

/** `obligatorio` (sí por defecto): sin correo es un error. */
export function errorDeMail(texto: string, opciones: { obligatorio?: boolean } = {}): string | undefined {
  const t = texto.trim()
  if (!t) return opciones.obligatorio === false ? undefined : "El correo electrónico es requerido."
  if (t.length > 254 || !isValidEmail(t) || /[^a-zA-Z0-9@._+-]/.test(t) || /\.\.|^\.|\.@|@\.|,|;/.test(t) || !/@[^@]+\.[a-z]{2,}$/i.test(t)) {
    return "Ingresá un correo electrónico válido."
  }
  return undefined
}

export function errorDeTelefono(texto: string | null | undefined): string | undefined {
  const t = (texto ?? "").trim()
  if (!t) return undefined
  const digitos = t.replace(/\D/g, "").length
  if (!/^\+?[\d\s().-]+$/.test(t) || digitos < 8 || digitos > 15) return "Escribí un teléfono válido, por ejemplo +54 11 1234 5678."
  return undefined
}

/**
 * WhatsApp de contacto: con código de país y de área (de 10 a 15 números), para armar el enlace
 * wa.me. Se guardan solo los números. `obligatorio` (no por defecto): vacío es un error.
 */
export function errorDeWhatsApp(texto: string | null | undefined, opciones: { obligatorio?: boolean } = {}): string | undefined {
  const t = (texto ?? "").trim()
  if (!t) return opciones.obligatorio ? "Completá el WhatsApp." : undefined
  const digitos = t.replace(/\D/g, "").length
  if (!/^\+?[\d\s().-]+$/.test(t) || digitos < 10 || digitos > 15) {
    return "Escribí el número con código de país y de área, por ejemplo +54 9 11 1234 5678."
  }
  return undefined
}

export const esArgentina = (pais: string | null | undefined) => /^(ar|arg|argentina|republica argentina)$/.test((pais ?? "").trim().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase())

export function cuitValido(texto: string): boolean {
  const d = texto.replace(/[\s-]/g, "")
  if (!/^\d{11}$/.test(d)) return false
  const suma = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((t, peso, i) => t + peso * Number(d[i]), 0)
  const resto = 11 - (suma % 11)
  const verificador = resto === 11 ? 0 : resto === 10 ? 9 : resto
  return verificador === Number(d[10])
}

/** El CUIT se valida solo si el país es Argentina; en otros, cada uno tiene su formato. */
export function errorDeIdentificacion(texto: string | null | undefined, pais: string | null | undefined): string | undefined {
  const t = (texto ?? "").trim()
  if (!t) return undefined
  if (esArgentina(pais) && !cuitValido(t)) return "El CUIT no es válido. Revisá los 11 números."
  if (t.length > 40) return "Es demasiado largo."
  return undefined
}

/** 30712345678 → 30-71234567-8, si es un CUIT argentino. */
export function ordenarIdentificacion(texto: string | null | undefined, pais: string | null | undefined): string | null {
  const t = (texto ?? "").trim()
  if (!t) return null
  if (!esArgentina(pais) || !cuitValido(t)) return t
  return ordenarCuit(t)
}

/** Fechas de facturación: ni de otro siglo ni dentro de muchos años. `sinFuturo`: un pago ya ocurrió. */
export function errorDeFecha(fecha: Date | undefined | null, opciones: { sinFuturo?: boolean } = {}): string | undefined {
  if (!fecha || Number.isNaN(fecha.getTime())) return "Elegí una fecha válida."
  if (fecha.getFullYear() < 2020) return "La fecha es demasiado vieja."
  const ahora = new Date()
  // Un día de margen por la diferencia horaria.
  if (opciones.sinFuturo && fecha.getTime() > ahora.getTime() + 86_400_000) return "La fecha no puede ser futura."
  if (fecha.getTime() > ahora.getTime() + 5 * 366 * 86_400_000) return "La fecha es demasiado lejana."
  return undefined
}
