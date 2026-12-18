import { describe, expect, it } from "vitest";
import { contarFaltantes, estaEnProceso } from "../src/dominio/reglasDeSubtareas";

describe("estaEnProceso", () => {
  it("solo cargada como En proceso", () => {
    expect(estaEnProceso("submitted", "in_progress")).toBe(true);
    expect(estaEnProceso("rejected", "in_progress")).toBe(false); // bloqueada
    expect(estaEnProceso("submitted", "completed")).toBe(false);
    expect(estaEnProceso("approved", "completed")).toBe(false); // certificada
  });
});

describe("contarFaltantes", () => {
  const subtareas = [
    { id: "s1", task_id: "t1" },
    { id: "s2", task_id: "t1" },
    { id: "s3", task_id: "t2" },
  ];
  it("cuenta las que no tienen tilde o cuyo último tilde es un destilde", () => {
    const tildes = [
      // Del más nuevo al más viejo: en u1, s1 quedó destildada; s2, tildada.
      { unit_id: "u1", subtask_id: "s1", progress_state: "pending" },
      { unit_id: "u1", subtask_id: "s2", progress_state: "completed" },
      { unit_id: "u1", subtask_id: "s1", progress_state: "completed" },
      { unit_id: "u2", subtask_id: "s1", progress_state: "completed" },
      { unit_id: "u2", subtask_id: "s2", progress_state: "completed" },
    ];
    const faltan = contarFaltantes(subtareas, tildes, [
      { unidad: "u1", tarea: "t1" },
      { unidad: "u2", tarea: "t1" },
      { unidad: "u2", tarea: "t2" },
    ]);
    expect(faltan.get("u1:t1")).toBe(1);
    expect(faltan.has("u2:t1")).toBe(false);
    expect(faltan.get("u2:t2")).toBe(1);
  });
  it("una tarea sin subtareas no tiene faltantes", () => {
    expect(contarFaltantes(subtareas, [], [{ unidad: "u1", tarea: "t9" }]).size).toBe(0);
  });
});
