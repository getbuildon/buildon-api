import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cuerpoDeAvance, guardarAvance, horaDeCarga } from "../src/rutas/avances";

const ahora = new Date("2026-11-26T12:00:00Z");

describe("horaDeCarga", () => {
  it("usa la hora del dispositivo si es razonable (lo cargado sin señal conserva su hora)", () => {
    expect(horaDeCarga("2026-11-25T09:30:00-03:00", ahora)).toBe("2026-11-25T12:30:00.000Z");
  });
  it("con el reloj roto (futuro o muy viejo) usa la del servidor", () => {
    expect(horaDeCarga("2027-01-01T00:00:00Z", ahora)).toBe(ahora.toISOString());
    expect(horaDeCarga("2020-01-01T00:00:00Z", ahora)).toBe(ahora.toISOString());
  });
});

describe("cuerpoDeAvance", () => {
  const id = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
  const valido = {
    hechoEn: "2026-11-26T09:00:00-03:00",
    pisoId: id(1),
    rubroId: id(2),
    tareas: [{ tareaId: id(3), estado: "completed", comentario: null, unidades: [{ unidadId: id(4), avanceId: id(5) }] }],
  };
  it("acepta un envío completo", () => {
    expect(cuerpoDeAvance.safeParse(valido).success).toBe(true);
  });
  it("rechaza «pendiente» (no se guarda) y tareas sin unidades", () => {
    expect(cuerpoDeAvance.safeParse({ ...valido, tareas: [{ ...valido.tareas[0], estado: "pending" }] }).success).toBe(false);
    expect(cuerpoDeAvance.safeParse({ ...valido, tareas: [{ ...valido.tareas[0], unidades: [] }] }).success).toBe(false);
  });
});

describe("guardarAvance con subtareas", () => {
  const id = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
  const [OBRA, PISO, RUBRO, TAREA, UNIDAD, SUB1, SUB2] = [1, 2, 3, 4, 5, 6, 7].map(id) as [string, string, string, string, string, string, string];

  /** Una base de mentira: cada tabla devuelve sus filas y se anota lo que se guarda, en orden. */
  function base(tablas: Record<string, object[]>) {
    const guardado: { tabla: string; filas: Record<string, unknown>[] }[] = [];
    const db = {
      from(tabla: string) {
        const filas = tablas[tabla] ?? [];
        const consulta: Record<string, unknown> = {};
        for (const m of ["select", "eq", "in", "order", "range"]) consulta[m] = () => consulta;
        consulta.maybeSingle = async () => ({ data: filas[0] ?? null, error: null });
        consulta.upsert = async (nuevas: Record<string, unknown>[]) => {
          guardado.push({ tabla, filas: nuevas });
          return { error: null };
        };
        consulta.then = (listo: (r: unknown) => unknown) => Promise.resolve({ data: filas, error: null, count: filas.length }).then(listo);
        return consulta;
      },
    } as unknown as SupabaseClient;
    return { db, guardado };
  }
  const obra = (previas: object[] = []) =>
    base({
      rubros: [{ id: RUBRO }],
      rubro_tasks: [{ id: TAREA, rubro_id: RUBRO }],
      project_units: [{ id: UNIDAD, floor_id: PISO, code: "13" }],
      rubro_subtasks: [
        { id: SUB1, task_id: TAREA },
        { id: SUB2, task_id: TAREA },
      ],
      subtask_progress_entries: previas,
    });
  const envio = (estado: "completed" | "in_progress" | "blocked", subtareas: { id: string; subtareaId: string; hecha: boolean }[]) =>
    cuerpoDeAvance.parse({
      hechoEn: ahora.toISOString(),
      pisoId: PISO,
      rubroId: RUBRO,
      tareas: [{ tareaId: TAREA, estado, comentario: null, unidades: [{ unidadId: UNIDAD, avanceId: id(20), subtareas }] }],
    });
  const tilde = (n: number, subtareaId: string, hecha = true) => ({ id: id(n), subtareaId, hecha });

  it("guarda los tildes antes que el avance", async () => {
    const { db, guardado } = obra();
    await guardarAvance(db, OBRA, id(9), envio("in_progress", [tilde(30, SUB1)]), ahora);
    expect(guardado.map((g) => g.tabla)).toEqual(["subtask_progress_entries", "progress_entries"]);
    expect(guardado[0]!.filas[0]).toMatchObject({ id: id(30), unit_id: UNIDAD, subtask_id: SUB1, progress_state: "completed" });
  });
  it("deja completar si con los tildes del envío están todas hechas", async () => {
    const { db, guardado } = obra([{ unit_id: UNIDAD, subtask_id: SUB1, progress_state: "completed" }]);
    await guardarAvance(db, OBRA, id(9), envio("completed", [tilde(30, SUB2)]), ahora);
    expect(guardado).toHaveLength(2);
  });
  it("no completa si falta una, o si el envío la desmarca, y no guarda nada", async () => {
    for (const [previas, tildes] of [
      [[], [tilde(30, SUB1)]],
      [[SUB1, SUB2].map((s) => ({ unit_id: UNIDAD, subtask_id: s, progress_state: "completed" })), [tilde(30, SUB1, false)]],
    ] as [object[], ReturnType<typeof tilde>[]][]) {
      const { db, guardado } = obra(previas);
      await expect(guardarAvance(db, OBRA, id(9), envio("completed", tildes), ahora)).rejects.toThrow("Faltan subtareas en el local 13");
      expect(guardado).toHaveLength(0);
    }
  });
  it("rechaza tildes con la tarea bloqueada y subtareas de otra tarea", async () => {
    await expect(guardarAvance(obra().db, OBRA, id(9), envio("blocked", [tilde(30, SUB1)]), ahora)).rejects.toThrow("bloqueada");
    await expect(guardarAvance(obra().db, OBRA, id(9), envio("in_progress", [tilde(30, id(99))]), ahora)).rejects.toThrow("ya no existe");
  });
});
