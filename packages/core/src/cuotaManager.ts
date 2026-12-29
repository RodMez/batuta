import { z } from "zod";
import { construirEntornoSesionAgy } from "./antigravityRunner.js";
import { EjecutorComandos, EjecutorComandosReal } from "./commandRunner.js";
import { detalleError, relojSistema, type Reloj } from "./sistema.js";
import { formatZodError } from "./validation.js";

/** Número máximo de intentos totales al consultar `/usage` (1 inicial + 2 reintentos). */
export const MAX_INTENTOS_USAGE = 3;

/** Retardo base (ms) para el backoff exponencial entre reintentos de `/usage`. */
export const BACKOFF_BASE_USAGE_MS = 500;

/**
 * Error tipado cuando `agy /usage` no está disponible tras agotar los reintentos
 * (código no-cero, timeout, fallo al invocar el proceso o salida JSON inválida).
 */
export class ErrorCuotaNoDisponible extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ErrorCuotaNoDisponible";
  }
}

/** Esquema de un bucket de cuota individual devuelto por `agy /usage`. */
export const BucketUsoSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    description: z.string().optional(),
    window: z.string().optional(),
    remaining_fraction: z.number().min(0).max(1),
    reset_time: z.string().optional(),
  })
  .passthrough();

export type BucketUso = z.infer<typeof BucketUsoSchema>;

/** Grupo de modelos en la salida de `agy /usage`. */
export const GrupoUsoSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    buckets: z.array(BucketUsoSchema).default([]),
  })
  .passthrough();

export type GrupoUso = z.infer<typeof GrupoUsoSchema>;

/** Datos estructurados contenidos en command.data del JSON de `agy /usage`. */
export const DatosUsoSchema = z
  .object({
    description: z.string().optional(),
    groups: z.array(GrupoUsoSchema).default([]),
  })
  .passthrough();

export type DatosUso = z.infer<typeof DatosUsoSchema>;

/** Estructura raíz devuelta por `agy -p /usage --output-format json`. */
export const RespuestaUsageAgySchema = z
  .object({
    status: z.string().optional(),
    command: z
      .object({
        name: z.string().optional(),
        data: DatosUsoSchema,
      })
      .passthrough(),
  })
  .passthrough();

export type RespuestaUsageAgy = z.infer<typeof RespuestaUsageAgySchema>;

/** Resultado de la evaluación de cuota para un modelo. */
export interface EvaluacionCuota {
  suficiente: boolean;
  bucketsEvaluados: BucketUso[];
  bucketsBajoUmbral: BucketUso[];
  resetTimeMasTardio: string | null;
}

/**
 * Devuelve la lista de IDs de buckets correspondientes a un modelo.
 * Gemini: gemini-5h y gemini-weekly.
 * Claude, Opus, GPT-OSS: 3p-5h y 3p-weekly.
 */
export function obtenerBucketsParaModelo(nombreModelo: string): string[] {
  const m = nombreModelo.toLowerCase();
  if (m.startsWith("gemini-") || m.includes("gemini")) {
    return ["gemini-5h", "gemini-weekly"];
  }
  // Modelos de terceros (Claude, GPT, etc.)
  return ["3p-5h", "3p-weekly"];
}

/**
 * Parseador puro de la salida JSON de `agy -p /usage --output-format json`.
 * Extrae todos los buckets planos tolerando formatos extensibles.
 */
export function parsearRespuestaUso(salidaJsonTexto: string): BucketUso[] {
  let raw: unknown;
  try {
    raw = JSON.parse(salidaJsonTexto.trim());
  } catch {
    throw new Error("Salida de /usage inválida: no es JSON válido");
  }

  const validado = RespuestaUsageAgySchema.safeParse(raw);
  if (!validado.success) {
    throw new Error(
      `Estructura de /usage inválida: ${formatZodError(validado.error)}`,
    );
  }

  const todosBuckets: BucketUso[] = [];
  for (const grupo of validado.data.command.data.groups) {
    for (const b of grupo.buckets) {
      todosBuckets.push(b);
    }
  }

  return todosBuckets;
}

/**
 * Evalúa si la cuota disponible para un modelo supera el umbral configurado.
 * Si alguno de sus buckets está por debajo del umbral, se considera insuficiente
 * y se selecciona el reset_time más tardío (mayor) entre los buckets afectados.
 */
export function evaluarCuota(
  buckets: readonly BucketUso[],
  nombreModelo: string,
  umbralCuota: number = 0.05,
): EvaluacionCuota {
  const idsEsperados = obtenerBucketsParaModelo(nombreModelo);
  const mapaBuckets = new Map<string, BucketUso>();
  for (const b of buckets) {
    mapaBuckets.set(b.id, b);
  }

  const evaluados: BucketUso[] = [];
  const bajoUmbral: BucketUso[] = [];

  for (const id of idsEsperados) {
    const bucket = mapaBuckets.get(id);
    if (bucket) {
      evaluados.push(bucket);
      if (bucket.remaining_fraction <= 0 || bucket.remaining_fraction < umbralCuota) {
        bajoUmbral.push(bucket);
      }
    }
  }

  // Exigir el par completo (2/2): si falta alguno, fallar para no perder
  // el control silenciosamente (un bucket ausente podría estar agotado).
  if (evaluados.length !== idsEsperados.length) {
    const faltantes = idsEsperados.filter((id) => !mapaBuckets.has(id));
    throw new Error(
      `Catálogo de cuota incompleto para el modelo "${nombreModelo}": faltan los buckets (${faltantes.join(
        ", ",
      )}); esperados (${idsEsperados.join(
        ", ",
      )}). Verifica la versión de agy o repite la operación.`,
    );
  }

  if (bajoUmbral.length === 0) {
    return {
      suficiente: true,
      bucketsEvaluados: evaluados,
      bucketsBajoUmbral: [],
      resetTimeMasTardio: null,
    };
  }

  // Seleccionar el reset_time cronológicamente más tardío usando Date.parse (ms epoch)
  let masTardio: string | null = null;
  let maxEpochMs = -Infinity;
  for (const b of bajoUmbral) {
    if (b.reset_time) {
      const epochMs = Date.parse(b.reset_time);
      if (!Number.isNaN(epochMs)) {
        if (epochMs > maxEpochMs) {
          maxEpochMs = epochMs;
          masTardio = b.reset_time;
        }
      } else if (masTardio === null || b.reset_time > masTardio) {
        masTardio = b.reset_time;
      }
    }
  }

  return {
    suficiente: false,
    bucketsEvaluados: evaluados,
    bucketsBajoUmbral: bajoUmbral,
    resetTimeMasTardio: masTardio,
  };
}

/**
 * Gestor de cuotas que interactúa con el binario `agy`.
 * Incluye caché en memoria por tiempo para no saturar con llamadas repetidas a `/usage`.
 */
export class CuotaManager {
  private ejecutor: EjecutorComandos;
  private binPath: string;
  private plataforma: NodeJS.Platform;
  private cacheBuckets: { buckets: BucketUso[]; timestamp: number } | null = null;
  private cacheTtlMs: number;
  private maxIntentos: number;
  private backoffBaseMs: number;
  private esperar: (ms: number) => Promise<void>;
  private reloj: Reloj;

  constructor(opciones?: {
    ejecutor?: EjecutorComandos;
    binPath?: string;
    cacheTtlMs?: number;
    plataforma?: NodeJS.Platform;
    maxIntentos?: number;
    backoffBaseMs?: number;
    esperar?: (ms: number) => Promise<void>;
    reloj?: Reloj;
  }) {
    this.ejecutor = opciones?.ejecutor ?? new EjecutorComandosReal();
    this.binPath = opciones?.binPath ?? "agy";
    this.plataforma = opciones?.plataforma ?? process.platform;
    this.cacheTtlMs = opciones?.cacheTtlMs ?? 30_000; // 30 segundos de caché por defecto
    this.maxIntentos = Math.max(
      1,
      Math.trunc(opciones?.maxIntentos ?? MAX_INTENTOS_USAGE),
    );
    this.backoffBaseMs = Math.max(
      0,
      opciones?.backoffBaseMs ?? BACKOFF_BASE_USAGE_MS,
    );
    this.esperar =
      opciones?.esperar ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.reloj = opciones?.reloj ?? relojSistema;
  }

  /** Invalida la caché de cuota forzando una nueva consulta. */
  limpiarCache(): void {
    this.cacheBuckets = null;
  }

  /**
   * Consulta `/usage` en modo JSON con reintentos y backoff exponencial.
   * Si agota todos los intentos sin obtener respuesta válida, lanza `ErrorCuotaNoDisponible`.
   */
  async consultarBuckets(forzarFresca: boolean = false): Promise<BucketUso[]> {
    const ahora = Date.parse(this.reloj.ahoraIso());
    if (
      !forzarFresca &&
      this.cacheBuckets !== null &&
      ahora - this.cacheBuckets.timestamp < this.cacheTtlMs
    ) {
      return this.cacheBuckets.buckets;
    }

    let ultimoError: ErrorCuotaNoDisponible | null = null;
    for (let intento = 1; intento <= this.maxIntentos; intento++) {
      try {
        const resultado = await this.ejecutor.ejecutarArgs(
          this.binPath,
          ["-p", "/usage", "--output-format", "json"],
          {
            timeoutMs: 30_000,
            entornoExtra: construirEntornoSesionAgy(this.plataforma),
          },
        );

        if (resultado.timeoutVencido) {
          ultimoError = new ErrorCuotaNoDisponible(
            `Error al consultar /usage de agy (timeout): ${resultado.salidaError || resultado.salidaEstandar}`,
          );
        } else if (resultado.codigoSalida !== 0) {
          ultimoError = new ErrorCuotaNoDisponible(
            `Error al consultar /usage de agy (código ${resultado.codigoSalida}): ${resultado.salidaError || resultado.salidaEstandar}`,
          );
        } else {
          const buckets = parsearRespuestaUso(resultado.salidaEstandar);
          this.cacheBuckets = {
            buckets,
            timestamp: Date.parse(this.reloj.ahoraIso()),
          };
          return buckets;
        }
      } catch (error) {
        const msg = detalleError(error);
        ultimoError = new ErrorCuotaNoDisponible(
          msg.startsWith("Salida de /usage") || msg.startsWith("Estructura de /usage")
            ? msg
            : `Error al consultar /usage de agy: ${msg}`,
        );
      }

      if (intento < this.maxIntentos && this.backoffBaseMs > 0) {
        await this.esperar(this.backoffBaseMs * 2 ** (intento - 1));
      }
    }

    throw (
      ultimoError ??
      new ErrorCuotaNoDisponible("Error al consultar /usage de agy")
    );
  }

  /**
   * Evalúa si un modelo puede ser invocado de acuerdo a su cuota disponible.
   */
  async verificarCuotaModelo(
    nombreModelo: string,
    umbralCuota: number = 0.05,
    forzarFresca: boolean = false,
  ): Promise<EvaluacionCuota> {
    const buckets = await this.consultarBuckets(forzarFresca);
    return evaluarCuota(buckets, nombreModelo, umbralCuota);
  }
}
