import type { Entorno } from "../entorno";
import { ApiError } from "../error";

/**
 * Direcciones con Google Places (API nueva). La clave queda acá; el navegador solo ve
 * sugerencias. Se usa un token de sesión por cada dirección que se escribe (lo genera la app):
 * Google cobra las sugerencias y el detalle de la elegida como una sola sesión.
 * Sin clave (o si Google falla) no hay sugerencias: la app deja escribir libre.
 */

const BASE = "https://places.googleapis.com/v1";
const PAIS = /^[a-z]{2}$/;
const SESION = /^[A-Za-z0-9_-]{8,64}$/;

export type Sugerencia = { id: string; main: string; secondary?: string };

export async function sugerirDirecciones(env: Entorno, texto: string, sesion: string | undefined, pais: string | undefined): Promise<{ sugerencias: Sugerencia[] }> {
  const input = texto.trim().slice(0, 200);
  if (!env.GOOGLE_MAPS_KEY || input.length < 3) return { sugerencias: [] };
  const region = pais && PAIS.test(pais) ? pais : "ar";
  const respuesta = await fetch(`${BASE}/places:autocomplete`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": env.GOOGLE_MAPS_KEY,
      "x-goog-fieldmask": "suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat",
    },
    body: JSON.stringify({
      input,
      languageCode: "es",
      regionCode: region,
      includedRegionCodes: [region],
      ...(sesion && SESION.test(sesion) ? { sessionToken: sesion } : {}),
    }),
  });
  if (!respuesta.ok) {
    console.error("direcciones: sugerencias", respuesta.status, await respuesta.text().catch(() => ""));
    return { sugerencias: [] };
  }
  const datos = (await respuesta.json()) as {
    suggestions?: { placePrediction?: { placeId: string; structuredFormat?: { mainText?: { text: string }; secondaryText?: { text: string } } } }[];
  };
  return {
    sugerencias: (datos.suggestions ?? []).flatMap((s) => {
      const p = s.placePrediction;
      const main = p?.structuredFormat?.mainText?.text;
      return p && main ? [{ id: p.placeId, main, secondary: p.structuredFormat?.secondaryText?.text }] : [];
    }),
  };
}

export type DireccionElegida = { placeId: string; direccion: string; lat: number; lng: number; ciudad: string | null };

export async function detalleDeDireccion(env: Entorno, placeId: string, sesion: string | undefined): Promise<DireccionElegida> {
  if (!env.GOOGLE_MAPS_KEY) throw new ApiError(503, "sin_servicio", "Las sugerencias de dirección no están disponibles.");
  if (!/^[A-Za-z0-9_-]{10,300}$/.test(placeId)) throw new ApiError(400, "invalido", "Esa dirección no es válida.");
  const url = new URL(`${BASE}/places/${placeId}`);
  url.searchParams.set("languageCode", "es");
  if (sesion && SESION.test(sesion)) url.searchParams.set("sessionToken", sesion);
  const respuesta = await fetch(url, {
    headers: { "x-goog-api-key": env.GOOGLE_MAPS_KEY, "x-goog-fieldmask": "id,formattedAddress,location,addressComponents" },
  });
  if (!respuesta.ok) {
    console.error("direcciones: detalle", respuesta.status, await respuesta.text().catch(() => ""));
    throw new ApiError(502, "servicio", "No pudimos leer esa dirección. Probá de nuevo o escribila a mano.");
  }
  const datos = (await respuesta.json()) as {
    id: string;
    formattedAddress?: string;
    location?: { latitude: number; longitude: number };
    addressComponents?: { longText: string; types: string[] }[];
  };
  if (!datos.location) throw new ApiError(502, "servicio", "Esa dirección no tiene ubicación. Escribila a mano.");
  const de = (tipo: string) => datos.addressComponents?.find((c) => c.types.includes(tipo))?.longText ?? null;
  return {
    placeId: datos.id,
    // Sin el país al final: todas son de la misma región.
    direccion: (datos.formattedAddress ?? "").replace(/,\s*(Argentina)$/i, ""),
    lat: datos.location.latitude,
    lng: datos.location.longitude,
    ciudad: de("locality") ?? de("administrative_area_level_2") ?? de("administrative_area_level_1"),
  };
}
