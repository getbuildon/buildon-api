import { describe, expect, it } from "vitest";
import { errorDeDatosBasicos } from "../src/dominio/datosBasicos";
import { enTandas, todasLasFilas } from "../src/paginado";
import { cuerpoDeObraNueva, filasDeLaObra } from "../src/rutas/obraNueva";

const borrador = cuerpoDeObraNueva.parse({
  draft: {
    companyId: null, companyName: "", projectName: "Obra", totalSurface: "100", location: "", startDate: "2026-01-01", endDate: "2026-02-01",
    workStage: "in_execution",
    floors: [{ id: "f", name: "", identifier: "", level: "", units: ["a", "b"].map((id) => ({ id, code: id, type: "Lobby", squareMeters: "50,5", roomCount: "", officeSize: "" })) }],
    groups: [{ id: "g", name: "G", rubros: [{ id: "r", name: "R", trackingType: "Porcentaje", weightPercent: "10", tasks: [{ id: "t1", name: "T1", weightPercent: "" }, { id: "t2", name: " ", weightPercent: "" }] }] }],
    unitTaskExclusions: { b: ["t1"] }, taskInitialStatuses: { t1: "completed" }, teamMembers: [],
  },
}).draft;
const cat = { unidad: new Map([["otro", "UO"]]), seguimiento: new Map([["porcentaje", "SP"]]) };

describe("crear obra", () => {
  it("arma las filas respetando exclusiones, tareas vacías y estado inicial", () => {
    let n = 0;
    const f = filasDeLaObra(borrador, "obra", "yo", cat, "ahora", () => `id${n++}`);
    expect(f.pisos).toMatchObject([{ name: "Nivel 1" }]);
    expect(f.unidades).toMatchObject([{ unit_type_id: "UO", square_meters: 50.5, unit_category: "area-comun" }, {}]);
    expect(f.tareas).toHaveLength(1);
    expect(f.asignaciones).toHaveLength(1);
    expect(f.avances).toMatchObject([{ progress_state: "completed", status: "submitted", created_by: "yo" }]);
    expect(Object.keys(f.unitIdByDraftId)).toEqual(["a", "b"]);
  });
  it("sin iniciar: no carga avances", () => {
    expect(filasDeLaObra({ ...borrador, workStage: "not_started" }, "o", "y", cat, "a").avances).toHaveLength(0);
  });
  it("valida los datos básicos", () => {
    const d = { name: "O", location: "", totalSurface: "1", startDate: "2026-01-02", endDate: "2026-01-03" };
    expect(errorDeDatosBasicos(d, false)).toBeNull();
    expect(errorDeDatosBasicos(d, true)).toMatch(/ubicación/);
    expect(errorDeDatosBasicos({ ...d, endDate: "2026-01-02" }, false)).toMatch(/posterior/);
    expect(errorDeDatosBasicos({ ...d, endDate: "2026-02-30" }, false)).toMatch(/válidas/);
  });
});

describe("paginado", () => {
  it("trae todo aunque la base corte en 1000", async () => {
    const todo = Array.from({ length: 2000 }, (_, i) => i);
    expect(await todasLasFilas(async (a, b) => ({ data: todo.slice(a, b + 1), error: null }), "x")).toEqual(todo);
    await expect(todasLasFilas(async () => ({ data: null, error: {} }), "x")).rejects.toThrow(/leer x/);
  });
  it("parte en tandas", () => expect(enTandas([1, 2, 3], 2)).toEqual([[1, 2], [3]]));
});
