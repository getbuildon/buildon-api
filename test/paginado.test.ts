import { describe, expect, it } from "vitest";
import { todasLasFilas } from "../src/paginado";

/** Una tabla falsa de `total` filas: anota qué páginas se pidieron. */
function tabla(total: number) {
  const pedidas: number[] = [];
  const pagina = async (desde: number, hasta: number) => {
    pedidas.push(desde / 1000);
    const filas = Array.from({ length: Math.max(0, Math.min(hasta, total - 1) - desde + 1) }, (_, i) => desde + i);
    return { data: filas, error: null };
  };
  return { pagina, pedidas, contar: async () => ({ count: total, error: null }) };
}

describe("todasLasFilas", () => {
  it("con menos de una página, una sola lectura", async () => {
    const t = tabla(21);
    expect(await todasLasFilas(t.pagina, "x", t.contar)).toHaveLength(21);
    expect(t.pedidas).toEqual([0]);
  });

  it("con justo 1000 y conteo, no pide páginas vacías", async () => {
    const t = tabla(1000);
    expect(await todasLasFilas(t.pagina, "x", t.contar)).toHaveLength(1000);
    expect(t.pedidas).toEqual([0]);
  });

  it("sin conteo, con justo 1000, sigue como antes (tanda de 3)", async () => {
    const t = tabla(1000);
    expect(await todasLasFilas(t.pagina, "x")).toHaveLength(1000);
    expect(t.pedidas).toEqual([0, 1, 2, 3]);
  });

  it("con conteo, el resto de las páginas sale de una vez", async () => {
    const t = tabla(4500);
    const filas = await todasLasFilas<number>(t.pagina, "x", t.contar);
    expect(filas).toHaveLength(4500);
    expect(new Set(filas).size).toBe(4500);
    expect(t.pedidas.sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it("si el conteo falla, lee igual todo", async () => {
    const t = tabla(2500);
    const filas = await todasLasFilas(t.pagina, "x", async () => ({ count: null, error: new Error("no") }));
    expect(filas).toHaveLength(2500);
  });

  it("si se agregaron filas después de contar, las trae igual", async () => {
    const t = tabla(2000);
    const filas = await todasLasFilas(t.pagina, "x", async () => ({ count: 1500, error: null }));
    expect(filas).toHaveLength(2000);
  });
});
