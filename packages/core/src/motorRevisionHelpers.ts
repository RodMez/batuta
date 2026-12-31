import {
  type FindingSeverity,
  type ReviewerRole,
} from "./agentContract.js";
import { seleccionarGatesPorFase, type BatutaConfig } from "./config.js";
import {
  coincideRutaProhibida,
  normalizarRutaDiff,
  type CambioArchivo,
} from "./diffPolicy.js";
import {
  hashContenido,
  type ConteoHallazgos,
  type DependenciasMotor,
  type ProgresoMotor,
  type ProgresoRevision,
  type RegistroCorreccion,
  type ResultadoMotor,
  type ResultadoRevisorPersistido,
} from "./motorTipos.js";
import { guardarProgreso } from "./motorRutas.js";

/** Resumen agregado de tokens y costo de una ronda de revisión. */
export interface UsoTotalRevision {
  tokensEntrada: number;
  tokensSalida: number;
  costoUsd: number;
  modelo?: string;
}

/** Clave de caché de gates finales: invalida si cambia el commit o los gates. */
export function claveGatesFinales(
  ultimoCommit: string,
  config: BatutaConfig,
): string {
  const gatesFinales = seleccionarGatesPorFase(config.gates, "final");
  const digest = hashContenido(JSON.stringify(gatesFinales)).slice(0, 16);
  return `${ultimoCommit}:${digest}`;
}

/** Indica si alguna ruta relativa segura del diff coincide con `patrones_bd`. */
export function tieneCambiosDeBd(
  rutas: readonly string[],
  patronesBd: readonly string[],
): boolean {
  for (const ruta of rutas) {
    const cruda = ruta.replace(/\\/g, "/");
    if (cruda.length === 0 || cruda.startsWith("/") || /^[A-Za-z]:/.test(cruda)) {
      continue;
    }
    const norm = normalizarRutaDiff(cruda);
    if (norm.length === 0 || norm === ".." || norm.startsWith("../")) {
      continue;
    }
    if (patronesBd.some((patron) => coincideRutaProhibida(norm, patron))) {
      return true;
    }
  }
  return false;
}

/** Fallback determinista cuando el mock de `ModuloGit` no implementa `obtenerDiff`. */
export function resumirCambiosSinDiff(cambios: readonly CambioArchivo[]): string {
  if (cambios.length === 0) return "(sin cambios)";
  return cambios
    .map((c) => {
      const lineas = (c.lineasAnadidasTexto ?? []).map((l) => `+${l}`).join("\n");
      const cabecera = `diff --git a/${c.ruta} b/${c.ruta} (+${c.lineasAnadidas}/-${c.lineasEliminadas})`;
      return lineas.length > 0 ? `${cabecera}\n${lineas}` : cabecera;
    })
    .join("\n");
}

/** Cuenta hallazgos agrupados por severidad entre todos los revisores completados. */
export function contarHallazgosPorSeveridad(
  resultados: readonly ResultadoRevisorPersistido[],
): ConteoHallazgos {
  const conteos: ConteoHallazgos = {
    critica: 0,
    alta: 0,
    media: 0,
    baja: 0,
    info: 0,
  };
  for (const r of resultados) {
    for (const h of r.hallazgos ?? []) {
      conteos[h.severidad] += 1;
    }
  }
  return conteos;
}

/** Calcula el uso total acumulado en una lista de resultados de revisores. */
export function calcularUsoRonda(
  resultados: readonly ResultadoRevisorPersistido[],
): UsoTotalRevision {
  let tokensEntrada = 0;
  let tokensSalida = 0;
  let costoUsd = 0;
  let modelo: string | undefined;
  for (const r of resultados) {
    tokensEntrada += r.tokensEntrada;
    tokensSalida += r.tokensSalida;
    costoUsd = Math.round((costoUsd + r.usd) * 1_000_000) / 1_000_000;
    if (r.modelo) modelo = r.modelo;
  }
  return { tokensEntrada, tokensSalida, costoUsd, modelo };
}

const SEVERIDADES_DESTACADAS: ReadonlySet<FindingSeverity> = new Set([
  "critica",
  "alta",
]);

/** Formatea la sección legible de revisión para `summary.md` y `aprobacion-H3.md`. */
export function formatearSeccionRevision(
  revision: ProgresoRevision | undefined,
  habilitada: boolean,
  extras?: {
    historial?: readonly ProgresoRevision[];
    correcciones?: readonly RegistroCorreccion[];
  },
): string[] {
  if (!habilitada || !revision || !revision.rondaCompletada) {
    return [
      `## Revisión independiente`,
      `- Omitida: revisores automáticos deshabilitados en configuración.`,
    ];
  }
  const conteos = contarHallazgosPorSeveridad(revision.resultados);
  const lineas: string[] = [
    `## Revisión independiente`,
    `- Ronda final: ${revision.ronda}`,
    `- Veredicto consolidado: ${revision.veredictoConsolidado ?? "aprobado"}`,
    `- Hallazgos: critica=${conteos.critica}, alta=${conteos.alta}, media=${conteos.media}, baja=${conteos.baja}, info=${conteos.info}`,
  ];
  if (revision.motivoDetencion && revision.motivoDetencion !== "aprobado") {
    lineas.push(`- Motivo de detención: ${revision.motivoDetencion}`);
  }
  if (revision.informeRuta) {
    lineas.push(`- Informe completo: \`${revision.informeRuta}\``);
  }
  const historial = [...(extras?.historial ?? [])].sort((a, b) => a.ronda - b.ronda);
  const correcciones = extras?.correcciones ?? [];
  if (historial.length > 0 || correcciones.length > 0) {
    lineas.push(`- Evolución:`);
    for (const h of historial) {
      const ch = contarHallazgosPorSeveridad(h.resultados);
      lineas.push(
        `  - Ronda ${h.ronda}: ${h.veredictoConsolidado ?? "aprobado"} (critica=${ch.critica}, alta=${ch.alta})`,
      );
    }
    for (const c of correcciones) {
      const sufijo = c.commitResultado ? ` (commit ${c.commitResultado.slice(0, 7)})` : "";
      const motivo = c.motivo ? ` — ${c.motivo}` : "";
      lineas.push(`  - ${c.id}: ${c.estado}${sufijo}${motivo}`);
    }
  }
  for (const r of revision.resultados) {
    if (r.estado === "omitido") {
      lineas.push(`- ${r.rol}: omitido (${r.motivo ?? "no aplica"})`);
    } else {
      lineas.push(
        `- ${r.rol}: ${r.veredictoEfectivo ?? "aprobado"} (${r.hallazgos?.length ?? 0} hallazgos, ${r.intentos} intento(s))`,
      );
      for (const h of r.hallazgos ?? []) {
        if (SEVERIDADES_DESTACADAS.has(h.severidad)) {
          const ubicacion = h.linea ? `${h.archivo}:${h.linea}` : h.archivo;
          lineas.push(`  - [${h.severidad}] ${ubicacion} — ${h.titulo}`);
        }
      }
    }
  }
  return lineas;
}

/** Pausa la ejecución en `WAITING_QUOTA` desde un revisor sin registrar uso. */
export async function pausarRevisorPorCuota(params: {
  deps: DependenciasMotor;
  dirBatuta: string;
  runId: string;
  progreso: ProgresoMotor;
  rol: ReviewerRole;
  modelo: string;
  motivoFallo: "cuota_agotada" | "cuota_no_disponible";
  resetTime: string | null;
  bucketIds: string[];
  ronda?: number;
}): Promise<ResultadoMotor> {
  const { deps, dirBatuta, runId, progreso, rol, modelo, motivoFallo, resetTime, bucketIds, ronda = 1 } = params;
  const esNoDisponible = motivoFallo === "cuota_no_disponible";
  const paso = `REV-R${ronda}-${rol}`;
  progreso.pausaCuota = { resetTime, bucketIds, modelo, retomarEn: "CHECKPOINT" };
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  await deps.store.agregar(runId, {
    tipo: "ejecucion_pausada_por_cuota",
    paso,
    agente: rol,
    payload: {
      reset_time: resetTime,
      buckets_bajo_umbral: bucketIds,
      modelo,
      retomar_en: "CHECKPOINT",
      ...(esNoDisponible ? { motivo: "cuota_no_disponible" } : {}),
    },
  });
  const mensaje = esNoDisponible
    ? `Ejecución ${runId} pausada en revisor ${rol} porque no se pudo consultar la cuota (/usage). Reanuda con: batuta resume ${runId}`
    : `Ejecución ${runId} pausada por cuota en revisor ${rol}. Reinicio estimado: ${resetTime ?? "desconocido"}. Reanuda con: batuta resume ${runId}`;
  await deps.store.agregar(runId, {
    tipo: "advertencia",
    paso,
    payload: {
      aviso: esNoDisponible ? "cuota_no_disponible" : "pausa_cuota",
      mensaje,
      reset_time: resetTime,
      buckets: bucketIds,
    },
  });
  await deps.notificador.notificar({ tipo: "pausa_cuota", runId, mensaje });
  return { resultado: "pausa-cuota", runId, resetTime, bucketIds };
}
