/**
 * Etiquetas de unidades: espejo de getUnitPillLabel y sus ayudantes en
 * lib/projects/floorLabels.ts de la app, y de buildUnitOptions en
 * app/project/[projectId]/clientes/actions.ts. Si cambia uno, cambia el otro.
 */

function inicialesDelPiso(tokens: string[]): string {
  return tokens
    .map((t) => {
      if (/^\d+$/.test(t)) return t;
      const primera = t[0];
      return primera ? primera.toUpperCase() : "";
    })
    .join("");
}

/** Prefijo del piso: una palabra → primera letra; varias → iniciales (+ números). */
export function prefijoDelPiso(nombre: string): string {
  const tokens = nombre.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return nombre;
  if (tokens.length === 1) {
    const primera = tokens[0]![0];
    return primera ? primera.toUpperCase() : nombre;
  }
  return inicialesDelPiso(tokens);
}

const numeroDeUnidad = (indice: number) => String(indice).padStart(2, "0");

/** Pill de la unidad: su código o, si no tiene, prefijo del piso + número de orden (01, 02…). */
export function etiquetaDeUnidad(piso: { name: string; identifier?: string | null }, unidad: { id: string; code?: string | null }, indice?: number): string {
  const codigo = unidad.code?.trim();
  if (codigo) return codigo;
  // Sin índice, la app la busca en una lista de una sola unidad: queda 1.
  const i = indice ?? 1;
  if (i <= 0) return "—";
  const identificador = piso.identifier?.trim();
  if (identificador) return `${identificador}${numeroDeUnidad(i)}`;
  return `${prefijoDelPiso(piso.name)}${numeroDeUnidad(i)}`;
}

export type FilaDePiso = { id: string; name: string; identifier: string | null; sort_order: number };
export type FilaDeUnidad = { id: string; floor_id: string; code: string | null; sort_order: number };
export type OpcionDeUnidad = { id: string; label: string; pillLabel: string };

/** Las unidades de la obra en orden (piso y luego unidad), con su etiqueta. */
export function opcionesDeUnidades(pisos: FilaDePiso[], unidades: FilaDeUnidad[]): OpcionDeUnidad[] {
  const ordenDelPiso = new Map([...pisos].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)).map((p, i) => [p.id, i]));
  const pisoPorId = new Map(pisos.map((p) => [p.id, p]));
  const ordenadas = [...unidades].sort((a, b) => {
    const diferencia = (ordenDelPiso.get(a.floor_id) ?? 0) - (ordenDelPiso.get(b.floor_id) ?? 0);
    if (diferencia !== 0) return diferencia;
    return (a.sort_order ?? 0) - (b.sort_order ?? 0);
  });
  const porPiso = new Map<string, FilaDeUnidad[]>();
  for (const u of ordenadas) {
    const lista = porPiso.get(u.floor_id) ?? [];
    lista.push(u);
    porPiso.set(u.floor_id, lista);
  }
  return ordenadas.map((u) => {
    const piso = pisoPorId.get(u.floor_id);
    const indice = (porPiso.get(u.floor_id) ?? []).findIndex((x) => x.id === u.id) + 1;
    const pillLabel = etiquetaDeUnidad({ name: piso?.name ?? "Nivel", identifier: piso?.identifier ?? null }, { id: u.id, code: u.code }, indice);
    return { id: u.id, pillLabel, label: `Unidad ${pillLabel}` };
  });
}

export function unidadesPorId(ids: string[], opciones: Map<string, OpcionDeUnidad>): OpcionDeUnidad[] {
  return ids.flatMap((id) => {
    const o = opciones.get(id);
    return o ? [{ id: o.id, label: o.label, pillLabel: o.pillLabel }] : [];
  });
}
