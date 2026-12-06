/**
 * Curva de avance de una obra: lo planificado contra lo real, mes a mes. Espejo de la app
 * (repo getbuildon/buildit): lib/projects/curvaDeAvance.ts. Si cambia la regla en un
 * lado, cambia en el otro.
 *
 * - Planificado: una curva S entre la fecha de inicio y la de fin de la obra (arranca
 *   lento, acelera en el medio y frena al final). No hay cronograma por rubro todavía.
 * - Real: el avance de la obra al cierre de cada mes, contando cada tarea certificada
 *   desde la fecha de su último avance (la misma aproximación que «esta semana»).
 *
 * Sin fecha de inicio o de fin (o con el fin antes del inicio) no hay curva.
 */

export type PuntoDeCurva = {
  /** «2026-09». */
  mes: string;
  /** 0–100. */
  planificado: number;
  /** 0–100; null en los meses que todavía no llegaron. */
  real: number | null;
};

export type CurvaDeAvance = {
  puntos: PuntoDeCurva[];
  /** Lo que la obra debería llevar hoy según el plan, 0–100. */
  planificadoHoy: number;
};

const recortar = (valor: number) => Math.floor(Math.max(0, Math.min(100, valor)) * 100 + 1e-8) / 100;

/** Curva S suave: 0 al inicio, 50 a mitad de obra, 100 al final. */
export function planificadoAl(inicio: number, fin: number, momento: number): number {
  if (momento <= inicio) return 0;
  if (momento >= fin) return 100;
  const t = (momento - inicio) / (fin - inicio);
  return 100 * t * t * (3 - 2 * t);
}

function fecha(valor: string | null | undefined): number | null {
  if (!valor) return null;
  // Las fechas de la obra son días sin hora: se toman al mediodía de Argentina.
  const t = new Date(`${valor.slice(0, 10)}T12:00:00-03:00`).getTime();
  return Number.isNaN(t) ? null : t;
}

/** Último instante del mes (hora de Argentina). */
function finDeMes(anio: number, mes: number): number {
  return new Date(Date.UTC(anio, mes + 1, 1, 3) - 1).getTime();
}

export function calcularCurva(entrada: {
  inicio: string | null | undefined;
  fin: string | null | undefined;
  ahora: Date;
  /** Avance de la obra (0–100) contando lo cargado hasta ese momento. */
  avanceAl: (momento: number) => number;
}): CurvaDeAvance | null {
  const inicio = fecha(entrada.inicio);
  const fin = fecha(entrada.fin);
  if (inicio == null || fin == null || fin <= inicio) return null;
  const ahora = entrada.ahora.getTime();

  const enArgentina = (t: number) => new Date(t - 3 * 60 * 60 * 1000);
  const desde = enArgentina(inicio);
  const hasta = enArgentina(fin);
  let anio = desde.getUTCFullYear();
  let mes = desde.getUTCMonth();

  const puntos: PuntoDeCurva[] = [];
  // Tope de seguridad: 20 años de obra.
  for (let i = 0; i < 240; i++) {
    const cierre = finDeMes(anio, mes);
    const inicioDelMes = Date.UTC(anio, mes, 1, 3);
    const llego = inicioDelMes <= ahora;
    puntos.push({
      mes: `${anio}-${String(mes + 1).padStart(2, "0")}`,
      planificado: recortar(planificadoAl(inicio, fin, Math.min(cierre, fin))),
      real: llego ? recortar(entrada.avanceAl(Math.min(cierre, ahora))) : null,
    });
    if (anio > hasta.getUTCFullYear() || (anio === hasta.getUTCFullYear() && mes >= hasta.getUTCMonth())) break;
    mes += 1;
    if (mes === 12) {
      mes = 0;
      anio += 1;
    }
  }

  return { puntos, planificadoHoy: recortar(planificadoAl(inicio, fin, ahora)) };
}
