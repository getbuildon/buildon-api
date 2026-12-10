import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ApiError } from "../error";

/**
 * Guardar sin pisarse: cada guardado de Configuración o del Portal manda la versión de la que
 * partió. Si en la base ya hay otra, alguien guardó antes y no se escribe nada (409). Si
 * coincide, se escribe y la versión sube en uno; la respuesta trae la nueva, y el paso
 * siguiente del mismo guardado la manda. Espejo de lib/projects/versionDeObra.ts de la app.
 *
 * Se comprueba antes de escribir (así un guardado que falla no cambia la versión) y se sube
 * después, solo si sigue siendo la esperada. La ventana entre las dos es de milisegundos.
 */

export type TipoDeVersion = "config" | "portal";

/** Lo que suma cada cuerpo de guardado. Opcional: una app vieja no la manda y no se comprueba. */
export const conVersionEsperada = { version: z.number().int().nonnegative().optional() };

const COLUMNA = { config: "config_version", portal: "portal_version" } as const;

const MENSAJE: Record<TipoDeVersion, string> = {
  config: "Otra persona guardó cambios en la configuración mientras editabas. No se guardó nada: revisá lo último antes de guardar.",
  portal: "Otra persona guardó cambios en el portal mientras editabas. No se guardó nada: revisá lo último antes de publicar.",
};

export const versionCambiada = (tipo: TipoDeVersion) => new ApiError(409, "version_cambiada", MENSAJE[tipo]);

/** Comprueba la versión, escribe y la sube. Devuelve lo escrito más la versión nueva. */
export async function guardarConVersion<T extends object>(
  db: SupabaseClient,
  obra: string,
  tipo: TipoDeVersion,
  esperada: number | undefined,
  escribir: () => Promise<T>,
): Promise<T & { version: number }> {
  if (esperada !== undefined) {
    const { data, error } = await db.from("projects").select(COLUMNA[tipo]).eq("id", obra).maybeSingle();
    if (error || !data) throw new ApiError(502, "base", "No pudimos leer la obra. Probá de nuevo.");
    if (Number((data as Record<string, unknown>)[COLUMNA[tipo]]) !== esperada) throw versionCambiada(tipo);
  }
  const resultado = await escribir();
  // Si justo otro guardado se coló entre la comprobación y acá, sube igual: los demás se enteran.
  let nueva = await subir(db, obra, tipo, esperada ?? null);
  if (nueva === null) nueva = await subir(db, obra, tipo, null);
  return { ...resultado, version: nueva ?? (esperada ?? 0) + 1 };
}

async function subir(db: SupabaseClient, obra: string, tipo: TipoDeVersion, esperada: number | null): Promise<number | null> {
  const { data, error } = await db.rpc("bump_project_version", { p_project_id: obra, p_kind: tipo, p_expected: esperada });
  if (error) {
    console.error("subir versión", error);
    return null;
  }
  return data === null || data === undefined ? null : Number(data);
}
