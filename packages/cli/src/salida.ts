import { CommanderError } from "commander";
import { join } from "node:path";
import { dirRun, RunIdSchema, type ResultadoMotor } from "@batuta/core";

/** Códigos de salida documentados (sección 4). */
export const CODIGO_TERMINADA = 0;
export const CODIGO_PAUSA_APROBACION = 10;
export const CODIGO_PAUSA_ENTRADA = 11;
export const CODIGO_PAUSA_CUOTA = 12;
export const CODIGO_FALLIDA = 1;
export const CODIGO_USO = 2;
export const CODIGO_ESTADO_CORRUPTO = 3;
export const CODIGO_INTERNO = 4;

/** Error explícito de mal uso de argumentos o precondiciones de CLI (código 2). */
export class ErrorUsoCLI extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ErrorUsoCLI";
  }
}

/** Valida un `run_id` de entrada contra `RunIdSchema` antes de construir rutas. */
export function validarRunId(runId: string): string {
  const resultado = RunIdSchema.safeParse(runId);
  if (!resultado.success) {
    throw new ErrorUsoCLI(
      `Identificador de ejecución inválido: "${runId}". Formato esperado: RUN-AAAA-MM-DD-NNN.`,
    );
  }
  return resultado.data;
}

const PATRONES_CORRUPTO: readonly RegExp[] = [
  /Transición imposible/i,
  /Registro (inválido|vacío)/i,
  /Evento inválido/i,
  /Línea de evento inválida/i,
  /payload inválido/i,
  /Configuración inválida/i,
  /Estado inválido/i,
  /Checkpoint inválido/i,
  /Bloqueo inválido/i,
  /no coincide con la ejecución/i,
  /corrupto/i,
];

const PATRONES_USO: readonly RegExp[] = [
  /^Falta\b/i,
  /^Argumentos ambiguos/i,
  /^Puerta inválida/i,
  /^No se puede leer/i,
  /^El brief .* está vacío/i,
  /^Ejecución desconocida/i,
  /^No hay puerta/i,
  /^No hay espera de entrada/i,
  /^Plan inválido/i,
  /requiere confirmación/i,
  /no soportado/i,
];

/**
 * Clasifica un error en código de salida CLI (WP-15 / C-20 / ADR 027):
 * - 2: mal uso o precondición del usuario
 * - 3: estado, registro o configuración corruptos
 * - 4: fallo interno inesperado
 */
export function clasificarCodigoError(error: unknown): number {
  if (error instanceof ErrorUsoCLI) return CODIGO_USO;
  if (error instanceof SyntaxError) return CODIGO_ESTADO_CORRUPTO;
  const mensaje = error instanceof Error ? error.message : String(error);
  if (PATRONES_CORRUPTO.some((re) => re.test(mensaje))) {
    return CODIGO_ESTADO_CORRUPTO;
  }
  if (PATRONES_USO.some((re) => re.test(mensaje))) {
    return CODIGO_USO;
  }
  return CODIGO_INTERNO;
}

/** Resultado textual de un manejador, listo para imprimir. */
export interface ResultadoCLI {
  texto: string;
  codigo: number;
}

/** Traduce el resultado del motor a texto accionable y código de salida. */
export function presentarResultado(
  resultado: ResultadoMotor,
  dirBatuta: string,
): ResultadoCLI {
  switch (resultado.resultado) {
    case "pausa-aprobacion": {
      const solicitud = join(
        dirRun(dirBatuta, resultado.runId),
        `aprobacion-${resultado.puerta}.md`,
      );
      return {
        texto: [
          `Pausada: se requiere aprobación ${resultado.puerta} en ${resultado.runId}.`,
          `Solicitud: ${solicitud}`,
          `Siguiente: batuta approve ${resultado.runId} ${resultado.puerta}`,
          `O bien: batuta approve ${resultado.runId} ${resultado.puerta} --rechazar`,
        ].join("\n"),
        codigo: CODIGO_PAUSA_APROBACION,
      };
    }
    case "pausa-entrada": {
      const espera = join(dirRun(dirBatuta, resultado.runId), "espera-entrada.md");
      return {
        texto: [
          `Pausada: el agente necesita una respuesta en ${resultado.runId}.`,
          `Pregunta: ${resultado.pregunta}`,
          `Detalle: ${espera}`,
          `Siguiente: batuta answer ${resultado.runId} "<tu respuesta>"`,
        ].join("\n"),
        codigo: CODIGO_PAUSA_ENTRADA,
      };
    }
    case "pausa-cuota": {
      const resetMsg = resultado.resetTime
        ? `Reinicio estimado de cuota: ${resultado.resetTime}.`
        : "Reinicio estimado: consulte 'agy -p /usage'.";
      return {
        texto: [
          `Pausada por cuota en ${resultado.runId}.`,
          resetMsg,
          `Siguiente: batuta resume ${resultado.runId}`,
        ].join("\n"),
        codigo: CODIGO_PAUSA_CUOTA,
      };
    }
    case "terminada": {
      const resumen = join(dirRun(dirBatuta, resultado.runId), "summary.md");
      return {
        texto: [
          `Terminada en DONE: ${resultado.runId}.`,
          `Resumen: ${resumen}`,
        ].join("\n"),
        codigo: CODIGO_TERMINADA,
      };
    }
    case "fallida": {
      return {
        texto: [`Fallida: ${resultado.runId}.`, `Motivo: ${resultado.motivo}`].join("\n"),
        codigo: CODIGO_FALLIDA,
      };
    }
    case "abortada": {
      const limpieza = resultado.limpieza;
      const incompleta =
        limpieza !== undefined &&
        (!limpieza.worktreeEliminado ||
          !limpieza.ramaEliminada ||
          limpieza.errores.length > 0);
      if (incompleta && limpieza) {
        const lineas = [
          `Abortada (limpieza parcial): ${resultado.runId} (worktree=${limpieza.worktreeEliminado ? "eliminado" : "pendiente"}, rama=${limpieza.ramaEliminada ? "eliminada" : "pendiente"}).`,
          ...limpieza.errores.map((e) => `  - ${e}`),
        ];
        return { texto: lineas.join("\n"), codigo: CODIGO_TERMINADA };
      }
      return {
        texto: `Abortada y limpia: ${resultado.runId} (worktree y rama eliminados).`,
        codigo: CODIGO_TERMINADA,
      };
    }
  }
}

const TRADUCCIONES: ReadonlyArray<readonly [string, string]> = [
  ["unknown option", "opción desconocida"],
  ["unknown command", "comando desconocido"],
  ["missing required argument", "falta el argumento requerido"],
  ["missing argument", "falta un argumento"],
  ["too many arguments", "demasiados argumentos"],
  ["option missing argument", "a la opción le falta su valor"],
  ["invalid argument", "argumento inválido"],
  ["excess arguments", "argumentos de más"],
];

/** Pasa los errores internos de commander a español sin perder el detalle. */
export function traducirErrorCommander(mensaje: string): string {
  let texto = mensaje;
  for (const [ingles, espanol] of TRADUCCIONES) {
    texto = texto.replace(ingles, espanol);
  }
  return texto;
}

/**
 * Trata el error lanzado por `parseAsync` con `exitOverride`.
 * Devuelve el código de salida (0 si solo se mostró ayuda o versión).
 */
export function manejarErrorParseo(error: unknown): number {
  if (error instanceof CommanderError) {
    if (error.exitCode === 0) return 0;
    console.error(`Error de uso: ${traducirErrorCommander(error.message)}`);
    console.error(`Usa «batuta --help» para ver los comandos.`);
    return CODIGO_USO;
  }
  return CODIGO_USO;
}

/** Formatea un error de manejador: mensaje claro, pila solo con --debug. */
export function formatearError(error: unknown, debug: boolean): string {
  const mensaje = error instanceof Error ? error.message : String(error);
  if (debug && error instanceof Error && error.stack) {
    return `Error: ${mensaje}\n${error.stack}`;
  }
  return `Error: ${mensaje}`;
}
