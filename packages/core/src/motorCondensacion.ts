import type { BatutaEvent } from "./events.js";

/** Margen conservador sobre la ventana de contexto para texto UTF-8/CJK (Hito 14). */
export const FACTOR_MARGEN_VENTANA = 0.85;

/** Bytes UTF-8 estimados por token (conservador frente a caracteres multibyte). */
const BYTES_POR_TOKEN = 3.5;

/** Estima de forma conservadora los tokens que ocupa un texto UTF-8. */
export function estimarTokens(texto: string): number {
  if (texto.length === 0) return 0;
  return Math.ceil(Buffer.byteLength(texto, "utf8") / BYTES_POR_TOKEN);
}

/**
 * Indica si un texto supera el umbral configurado de la ventana efectiva del
 * modelo (aplicando margen de seguridad `0.85`).
 */
export function necesitaCondensacion(
  texto: string,
  ventanaTokens: number,
  umbral = 0.6,
): boolean {
  if (ventanaTokens <= 0) return false;
  const limite = Math.floor(ventanaTokens * FACTOR_MARGEN_VENTANA * umbral);
  return estimarTokens(texto) > limite;
}

const REGEX_INVARIANTE =
  /(?:^|[\s\-*#])(?:R-\d+\s*:|(?:archivos?\s+permitidos?|rutas?\s+prohibidas?|allowlist|prohibido|solo\s+lectura|no\s+debes|usd_por_agente|timeout_comando_seg|limites?)(?:\b|:))/i;

/**
 * Extrae líneas con invariantes de seguridad, requisitos numerados o límites
 * para preservarlas siempre antes de condensar un texto largo.
 */
export function extraerInvariantes(
  texto: string,
  maxLineas = 12,
): string[] {
  const vistas = new Set<string>();
  const invariantes: string[] = [];
  for (const lineaCruda of texto.replace(/\r\n/g, "\n").split("\n")) {
    const linea = lineaCruda.trim();
    if (linea.length === 0) continue;
    if (!REGEX_INVARIANTE.test(linea)) continue;
    const recortada = linea.length > 180 ? `${linea.slice(0, 179)}…` : linea;
    if (!vistas.has(recortada)) {
      vistas.add(recortada);
      invariantes.push(recortada);
      if (invariantes.length >= maxLineas) break;
    }
  }
  return invariantes;
}

function cortarPorBytesUtf8(texto: string, maxBytes: number): string {
  if (Buffer.byteLength(texto, "utf8") <= maxBytes) return texto;
  let acum = 0;
  let fin = 0;
  for (const ch of texto) {
    const bytes = Buffer.byteLength(ch, "utf8");
    if (acum + bytes > maxBytes) break;
    acum += bytes;
    fin += ch.length;
  }
  return texto.slice(0, fin);
}

/**
 * Condensa un texto largo de forma determinista preservando invariantes de
 * seguridad, la cabecera y la cola más reciente.
 */
export function condensarTextoDeterminista(
  texto: string,
  maxTokens: number,
): string {
  const norm = texto.replace(/\r\n/g, "\n");
  if (estimarTokens(norm) <= maxTokens) {
    return norm;
  }
  const maxBytes = Math.max(200, Math.floor(maxTokens * BYTES_POR_TOKEN));
  const invariantes = extraerInvariantes(norm, 10);
  const bloqueInvariantes =
    invariantes.length > 0
      ? `## Invariantes preservados\n${invariantes.map((l) => `- ${l}`).join("\n")}\n\n`
      : "";
  const marca = "[CONDENSADO: contenido intermedio omitido para respetar ventana de contexto]";
  const fijos = `${bloqueInvariantes}${marca}\n\n`;
  const bytesFijos = Buffer.byteLength(fijos, "utf8");
  const restante = Math.max(80, maxBytes - bytesFijos);
  const bytesCabeza = Math.floor(restante * 0.45);
  const bytesCola = Math.max(40, restante - bytesCabeza);

  const cabeza = cortarPorBytesUtf8(norm, bytesCabeza).trimEnd();
  const lineasCola: string[] = [];
  const todas = norm.split("\n");
  let acumCola = 0;
  for (let i = todas.length - 1; i >= 0; i -= 1) {
    const linea = todas[i]!;
    const costo = Buffer.byteLength(linea, "utf8") + 1;
    if (lineasCola.length > 0 && acumCola + costo > bytesCola) break;
    lineasCola.unshift(linea);
    acumCola += costo;
  }
  const cola = lineasCola.join("\n").trimStart();

  return [
    bloqueInvariantes.trimEnd(),
    cabeza,
    marca,
    cola,
  ]
    .filter((b) => b.length > 0)
    .join("\n\n");
}

const EVENTOS_FALLO_BLOQUEO: ReadonlySet<BatutaEvent["tipo"]> = new Set([
  "ejecucion_fallida",
  "ejecucion_abortada",
  "limite_alcanzado",
  "entrada_requerida",
  "ejecucion_pausada_por_cuota",
]);

/**
 * Resume un registro de eventos deduplicando repeticiones consecutivas y
 * conservando siempre el último evento de fallo o bloqueo.
 */
export function construirResumenEventos(
  eventos: readonly BatutaEvent[],
  maxChars = 4000,
): string {
  if (eventos.length === 0) return "(sin eventos)";
  const agrupados: string[] = [];
  let ultimoFallo: BatutaEvent | undefined;
  let claveActual = "";
  let cuenta = 0;

  const volcar = (): void => {
    if (claveActual.length === 0) return;
    agrupados.push(cuenta > 1 ? `- ${claveActual} x${cuenta}` : `- ${claveActual}`);
  };

  for (const e of eventos) {
    const clave = e.paso ? `${e.tipo}(${e.paso})` : e.tipo;
    if (clave === claveActual) {
      cuenta += 1;
    } else {
      volcar();
      claveActual = clave;
      cuenta = 1;
    }
    if (EVENTOS_FALLO_BLOQUEO.has(e.tipo)) {
      ultimoFallo = e;
    }
  }
  volcar();

  const bloques = [...agrupados];
  if (ultimoFallo) {
    const motivo =
      typeof ultimoFallo.payload["motivo"] === "string"
        ? ultimoFallo.payload["motivo"]
        : typeof ultimoFallo.payload["pregunta"] === "string"
          ? ultimoFallo.payload["pregunta"]
          : ultimoFallo.tipo;
    bloques.push(`Último fallo/bloqueo: ${ultimoFallo.tipo} — ${motivo.slice(0, 200)}`);
  }
  const unido = bloques.join("\n");
  if (unido.length <= maxChars) return unido;
  return `${unido.slice(0, Math.max(0, maxChars - 1))}…`;
}
