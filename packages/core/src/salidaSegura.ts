import { ofuscarSecretos } from "./diffPolicy.js";

/** Límite por defecto para salidas persistidas o reenviadas al LLM (20 KiB). */
export const SALIDA_PERSISTIDA_MAX_BYTES = 20 * 1024;

export interface OpcionesSanitizarSalida {
  maxBytes?: number;
}

/**
 * Recorta los primeros `maxBytes` bytes de un Buffer UTF-8 sin partir un
 * carácter multibyte en el borde derecho.
 */
function cortarCabezaUtf8(buf: Buffer, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  if (buf.length <= maxBytes) return buf;
  let fin = maxBytes;
  // Si el byte en `fin` es un byte de continuación (10xxxxxx), retroceder al inicio del codepoint.
  while (fin > 0 && (buf[fin]! & 0xc0) === 0x80) {
    fin -= 1;
  }
  return buf.subarray(0, fin);
}

/**
 * Recorta los últimos `maxBytes` bytes de un Buffer UTF-8 sin partir un
 * carácter multibyte en el borde izquierdo.
 */
function cortarColaUtf8(buf: Buffer, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  if (buf.length <= maxBytes) return buf;
  let inicio = buf.length - maxBytes;
  // Si el byte en `inicio` es de continuación (10xxxxxx), avanzar hasta el siguiente codepoint completo.
  while (inicio < buf.length && (buf[inicio]! & 0xc0) === 0x80) {
    inicio += 1;
  }
  return buf.subarray(inicio);
}

/**
 * Ofusca secretos conocidos y trunca la salida conservando cabeza y cola
 * sin partir caracteres UTF-8 multibyte.
 * Nota: la redacción por regex es best-effort, no una garantía absoluta.
 */
export function sanitizarSalidaPersistida(
  texto: string,
  opciones?: OpcionesSanitizarSalida,
): string {
  const maxBytes = opciones?.maxBytes ?? SALIDA_PERSISTIDA_MAX_BYTES;
  const ofuscado = ofuscarSecretos(texto);
  const buf = Buffer.from(ofuscado, "utf8");
  if (buf.length <= maxBytes) {
    return ofuscado;
  }

  // Reservar espacio para la marca intermedia (calculada en el peor caso de dígitos).
  const marcaPlantilla = (omitidos: number): string =>
    `\n[... ${omitidos} bytes omitidos ...]\n`;
  const reservaMarca = Buffer.byteLength(marcaPlantilla(buf.length), "utf8");

  if (maxBytes <= reservaMarca) {
    return cortarCabezaUtf8(buf, maxBytes).toString("utf8");
  }

  const disponible = maxBytes - reservaMarca;
  const maxCabeza = Math.ceil(disponible / 2);
  const maxCola = Math.floor(disponible / 2);

  const cabeza = cortarCabezaUtf8(buf, maxCabeza);
  const cola = cortarColaUtf8(buf, maxCola);
  const omitidos = buf.length - cabeza.length - cola.length;
  const marca = marcaPlantilla(omitidos);

  return `${cabeza.toString("utf8")}${marca}${cola.toString("utf8")}`;
}

/**
 * Aplica `sanitizarSalidaPersistida` recursivamente a todas las cadenas
 * contenidas en un payload JSON (última barrera en `RunStore.agregar`).
 */
export function sanitizarPayloadPersistido(
  payload: Record<string, unknown>,
  opciones?: OpcionesSanitizarSalida,
): Record<string, unknown> {
  const vistos = new WeakSet<object>();

  const limpiarValor = (valor: unknown, profundidad: number): unknown => {
    if (typeof valor === "string") {
      return sanitizarSalidaPersistida(valor, opciones);
    }
    if (valor === null || typeof valor !== "object" || profundidad > 16) {
      return valor;
    }
    if (vistos.has(valor)) {
      return "[Referencia circular omitida]";
    }
    vistos.add(valor);
    if (Array.isArray(valor)) {
      return valor.map((item) => limpiarValor(item, profundidad + 1));
    }
    const salida: Record<string, unknown> = {};
    for (const [clave, subvalor] of Object.entries(valor)) {
      salida[clave] = limpiarValor(subvalor, profundidad + 1);
    }
    return salida;
  };

  return limpiarValor(payload, 0) as Record<string, unknown>;
}
