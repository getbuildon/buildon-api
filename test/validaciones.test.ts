import { describe, expect, it } from "vitest";
import { errorDeMail, errorDeTelefono, ordenarMail, ordenarTelefono } from "../src/dominio/espejo/validaciones";

// Los mismos casos que lib/validaciones.test.ts de la app: el servidor responde lo mismo que la pantalla.
describe("validaciones (espejo de la app)", () => {
  it("correo", () => {
    expect(errorDeMail("ana@obra.com.ar")).toBeUndefined();
    expect(errorDeMail("")).toBe("El correo electrónico es requerido.");
    for (const malo of ["ana@obra", "ana..b@obra.com", "ana@obra.c", "ana@obra.com, beto@obra.com"]) {
      expect(errorDeMail(malo)).toBe("Ingresá un correo electrónico válido.");
    }
    expect(ordenarMail(" Ana@Obra.COM ")).toBe("ana@obra.com");
  });

  it("teléfono", () => {
    expect(errorDeTelefono("+54 11 1234-5678")).toBeUndefined();
    expect(errorDeTelefono(null)).toBeUndefined();
    expect(errorDeTelefono("1234")).toBe("Escribí un teléfono válido, por ejemplo +54 11 1234 5678.");
    expect(errorDeTelefono("11 1234 abcd")).toBeDefined();
    expect(ordenarTelefono("  +54   11 1234-5678 ")).toBe("+54 11 1234-5678");
  });
});
