import { describe, expect, it } from "vitest";
import { calcularCurva, planificadoAl } from "../src/dominio/curva";
import { calcularResumen } from "../src/dominio/resumen";

const ahora = new Date("2026-11-26T12:00:00Z");

describe("planificadoAl", () => {
  it("es una curva S: 0 al inicio, 50 a la mitad, 100 al final", () => {
    expect(planificadoAl(0, 100, 0)).toBe(0);
    expect(planificadoAl(0, 100, 50)).toBe(50);
    expect(planificadoAl(0, 100, 100)).toBe(100);
    expect(planificadoAl(0, 100, 25)).toBeLessThan(25);
    expect(planificadoAl(0, 100, 75)).toBeGreaterThan(75);
  });
});

describe("calcularCurva", () => {
  it("sin fechas, o con el fin antes del inicio, no hay curva", () => {
    expect(calcularCurva({ inicio: null, fin: "2027-01-01", ahora, avanceAl: () => 0 })).toBeNull();
    expect(calcularCurva({ inicio: "2027-01-01", fin: "2026-01-01", ahora, avanceAl: () => 0 })).toBeNull();
  });

  it("un punto por mes del inicio al fin; lo real solo hasta este mes", () => {
    const curva = calcularCurva({ inicio: "2026-09-01", fin: "2027-02-28", ahora, avanceAl: () => 12.5 })!;
    expect(curva.puntos.map((p) => p.mes)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(curva.puntos.map((p) => p.real)).toEqual([12.5, 12.5, 12.5, null, null, null]);
    expect(curva.puntos.at(-1)!.planificado).toBe(100);
    expect(curva.planificadoHoy).toBeGreaterThan(0);
    expect(curva.planificadoHoy).toBeLessThan(100);
  });

  it("cada mes cuenta lo cargado hasta su cierre", () => {
    const cortes: number[] = [];
    calcularCurva({ inicio: "2026-10-15", fin: "2026-12-31", ahora, avanceAl: (t) => (cortes.push(t), 0) });
    expect(new Date(cortes[0]!).toISOString()).toBe("2026-11-01T02:59:59.999Z");
    expect(cortes[1]).toBe(ahora.getTime());
  });
});

describe("la curva en el resumen", () => {
  it("lo real sube con las tareas certificadas de cada mes", () => {
    const resumen = calcularResumen({
      pisos: [{ id: "p1", name: "PB", identifier: null, sort_order: 1 }],
      unidades: [{ id: "u1", floor_id: "p1", code: "A", name: null, unit_type: null, room_count: null, sort_order: 1 }],
      rubros: [{ id: "r1", weight_percent: 100 }],
      tareas: [
        { id: "t1", rubro_id: "r1" },
        { id: "t2", rubro_id: "r1" },
      ],
      tareasPorUnidad: new Map(),
      avances: [
        { unit_id: "u1", task_id: "t1", status: "approved", submitted_at: "2026-09-10T12:00:00Z" },
        { unit_id: "u1", task_id: "t2", status: "approved", submitted_at: "2026-11-10T12:00:00Z" },
      ],
      unidadesPermitidas: null,
      ahora,
      fechas: { inicio: "2026-09-01", fin: "2027-08-31" },
    });
    expect(resumen.curva!.puntos.slice(0, 4).map((p) => p.real)).toEqual([50, 50, 100, null]);
    expect(resumen.numeros.avance).toBe(100);
  });

  it("sin fechas, el resumen sale sin curva", () => {
    expect(
      calcularResumen({
        pisos: [], unidades: [], rubros: [], tareas: [], tareasPorUnidad: new Map(), avances: [], unidadesPermitidas: null, ahora,
      }).curva,
    ).toBeNull();
  });
});
