import { coincideRutaProhibida, normalizarRutaDiff } from "./diffPolicy.js";
import { esLockfileExcluido } from "./git.js";
import {
  calcularUsoRonda,
  contarHallazgosPorSeveridad,
  type UsoTotalRevision,
} from "./motorRevisionHelpers.js";
import { esRutaRelativaSegura } from "./motorSoloLectura.js";
import type {
  CorreccionPendiente,
  ProgresoRevision,
  ProgresoSubtarea,
} from "./motorTipos.js";

/**
 * Rutas protegidas por defecto aplicadas siempre en subtareas y en `REV-FIX-<N>`
 * aunque `config.rutas_prohibidas` esté vacía (ADR 024 / Hito 12b).
 */
export const RUTAS_PROTEGIDAS_CORRECCION: readonly string[] = [
  ".git*",
  ".github/",
  "batuta.yaml",
  ".env*",
];

/** Límite máximo de caracteres para el feedback sanitizado entregado a `REV-FIX-<N>`. */
export const MAX_FEEDBACK_CORRECCION_CHARS = 4000;

function recortarTexto(texto: string, maxChars: number): string {
  const limpio = texto.replace(/\r\n/g, "\n").trim();
  if (limpio.length <= maxChars) return limpio;
  return `${limpio.slice(0, maxChars - 1)}…`;
}

/**
 * Selecciona `allowed_files` seguros para `REV-FIX-<N>` (Opción A, fail-closed):
 * intersección de rutas en hallazgos `critica`/`alta` con el diff acumulado,
 * excluyendo rutas inseguras, prohibidas y lockfiles.
 */
export function seleccionarArchivosCorreccion(params: {
  revision: ProgresoRevision;
  rutasDelDiff: readonly string[];
  rutasProhibidas: readonly string[];
}): string[] {
  const diffNorm = new Set(
    params.rutasDelDiff
      .filter((r) => esRutaRelativaSegura(r))
      .map((r) => normalizarRutaDiff(r)),
  );
  const prohibidas = Array.from(
    new Set([...RUTAS_PROTEGIDAS_CORRECCION, ...params.rutasProhibidas]),
  );
  const permitidos = new Set<string>();

  for (const res of params.revision.resultados) {
    if (res.estado !== "completado") continue;
    for (const h of res.hallazgos ?? []) {
      if (h.severidad !== "critica" && h.severidad !== "alta") continue;
      if (!esRutaRelativaSegura(h.archivo)) continue;
      const norm = normalizarRutaDiff(h.archivo);
      if (!diffNorm.has(norm)) continue;
      if (esLockfileExcluido(norm)) continue;
      if (prohibidas.some((p) => coincideRutaProhibida(norm, p))) continue;
      permitidos.add(norm);
    }
  }
  return Array.from(permitidos).sort((a, b) => a.localeCompare(b));
}

/**
 * Formatea y recorta los hallazgos `critica`/`alta` de una ronda de revisión
 * para inyectarlos como feedback de `REV-FIX-<N>`.
 */
export function formatearFeedbackCorreccion(revision: ProgresoRevision): string {
  const bloques: string[] = [
    `Corrige los siguientes hallazgos de la revisión independiente (ronda ${revision.ronda}) modificando únicamente los archivos permitidos:`,
  ];
  for (const res of revision.resultados) {
    if (res.estado !== "completado") continue;
    for (const h of res.hallazgos ?? []) {
      if (h.severidad !== "critica" && h.severidad !== "alta") continue;
      const archivo = esRutaRelativaSegura(h.archivo)
        ? normalizarRutaDiff(h.archivo)
        : "(ruta omitida)";
      const ubicacion = h.linea ? `${archivo}:${h.linea}` : archivo;
      const lineas = [
        `- [${h.severidad}] ${ubicacion} — ${recortarTexto(h.titulo, 160)}`,
        `  Detalle: ${recortarTexto(h.descripcion, 350)}`,
      ];
      if (h.sugerencia) {
        lineas.push(`  Sugerencia: ${recortarTexto(h.sugerencia, 250)}`);
      }
      bloques.push(lineas.join("\n"));
    }
  }
  return recortarTexto(bloques.join("\n"), MAX_FEEDBACK_CORRECCION_CHARS);
}

/**
 * Construye una subtarea sintética `REV-FIX-<N>` (sin tocar `plan.json`) o
 * devuelve `null` si ningún hallazgo grave apunta a un archivo editable seguro.
 */
export function construirCorreccionPendiente(params: {
  revision: ProgresoRevision;
  numeroCorreccion: number;
  commitPreFix: string;
  rutasDelDiff: readonly string[];
  rutasProhibidas: readonly string[];
}): CorreccionPendiente | null {
  const archivos = seleccionarArchivosCorreccion({
    revision: params.revision,
    rutasDelDiff: params.rutasDelDiff,
    rutasProhibidas: params.rutasProhibidas,
  });
  if (archivos.length === 0) return null;
  const id = `REV-FIX-${params.numeroCorreccion}`;
  const feedback = formatearFeedbackCorreccion(params.revision);
  return {
    subtarea: {
      id,
      titulo: `Corregir hallazgos de revisión ronda ${params.revision.ronda}`,
      descripcion: `Corrección automática de hallazgos critica/alta detectados en ronda ${params.revision.ronda}.`,
      archivos,
      criterios: [
        "Resolver los hallazgos critica/alta indicados en el feedback.",
        "Mantener todos los gates en verde sin modificar archivos fuera de la lista permitida.",
      ],
      complejidad: "media",
    },
    rondaOrigen: params.revision.ronda,
    commitPreFix: params.commitPreFix,
    informeOrigen:
      params.revision.informeRuta ??
      `reports/revision-ronda-${params.revision.ronda}.json`,
    feedback,
  };
}

/** Crea la cubeta inicial de seguimiento para `REV-FIX-<N>` en `motor.json`. */
export function crearProgresoCorreccion(id: string): ProgresoSubtarea {
  return {
    id,
    intentos: 0,
    firmas: [],
    informes: [],
    continuaciones: 0,
    modelosUsados: [],
    rolesUsados: [],
    gatesFallidos: [],
    tokens: 0,
    usd: 0,
    completada: false,
    commit: null,
  };
}

/**
 * Guarda anti-empeoramiento: devuelve `true` si la ronda posterior aumenta
 * el número de hallazgos `critica`, o mantiene `critica` pero aumenta `alta`.
 */
export function hayRegresionHallazgos(
  previa: ProgresoRevision,
  actual: ProgresoRevision,
): boolean {
  const cPrev = contarHallazgosPorSeveridad(previa.resultados);
  const cAct = contarHallazgosPorSeveridad(actual.resultados);
  if (cAct.critica > cPrev.critica) return true;
  if (cAct.critica === cPrev.critica && cAct.alta > cPrev.alta) return true;
  return false;
}

/** Suma tokens, costo USD y último modelo entre `historialRevisiones` y la ronda actual. */
export function sumarUsoHistorialRevision(
  historial: readonly ProgresoRevision[] | undefined,
  rondaActual: ProgresoRevision,
): UsoTotalRevision {
  let tokensEntrada = 0;
  let tokensSalida = 0;
  let costoUsd = 0;
  let modelo: string | undefined;
  const todas = [...(historial ?? []), rondaActual];
  for (const r of todas) {
    const u = calcularUsoRonda(r.resultados);
    tokensEntrada += u.tokensEntrada;
    tokensSalida += u.tokensSalida;
    costoUsd = Math.round((costoUsd + u.costoUsd) * 1_000_000) / 1_000_000;
    if (u.modelo) modelo = u.modelo;
  }
  return { tokensEntrada, tokensSalida, costoUsd, modelo };
}
