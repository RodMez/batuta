import { z } from "zod";
import type { Gate, PoliticaComandos } from "./config.js";
import type { EjecutorComandos } from "./commandRunner.js";
import { EjecutorComandosReal } from "./commandRunner.js";
import {
  evaluarPoliticaComando,
  type EvaluacionPoliticaComando,
} from "./politicaComandos.js";
import { sanitizarSalidaPersistida } from "./salidaSegura.js";

/** Resultado de la ejecución de un gate individual. */
export const ResultadoGateSchema = z.strictObject({
  nombre: z.string().min(1),
  comando: z.string().min(1),
  resultado: z.enum(["pasa", "falla"]),
  codigo_salida: z.number().nullable(),
  duracion_ms: z.number().min(0),
  timeout_vencido: z.boolean(),
  salida_estandar: z.string(),
  salida_error: z.string(),
  bytes_descartados_stdout: z.number().min(0).optional(),
  bytes_descartados_stderr: z.number().min(0).optional(),
  aislamiento: z.enum(["host", "docker"]).optional(),
});

export type ResultadoGate = z.infer<typeof ResultadoGateSchema>;

/** Gate no ejecutado tras un fallo previo en la suite. */
export const GateOmitidoSchema = z.strictObject({
  nombre: z.string().min(1),
  motivo: z.string().min(1),
});

export type GateOmitido = z.infer<typeof GateOmitidoSchema>;

/** Informe completo de ejecución de la suite de gates. */
export const InformeGatesSchema = z.strictObject({
  exito: z.boolean(),
  gates: z.array(ResultadoGateSchema),
  gates_omitidos: z.array(GateOmitidoSchema).default([]),
  duracion_total_ms: z.number().min(0),
});

export type InformeGates = z.infer<typeof InformeGatesSchema>;

/**
 * Payload tipado para el evento `gate_ejecutado` en el registro.
 * Admite campos adicionales (.catchall) para extensibilidad.
 */
export const GateEjecutadoPayloadSchema = z
  .strictObject({
    nombre: z.string().min(1),
    comando: z.string().min(1),
    resultado: z.enum(["pasa", "falla"]),
    codigo_salida: z.number().nullable(),
    duracion_ms: z.number().min(0),
    timeout_vencido: z.boolean(),
    salida_estandar: z.string().optional(),
    salida_error: z.string().optional(),
    bytes_descartados_stdout: z.number().min(0).optional(),
    bytes_descartados_stderr: z.number().min(0).optional(),
    aislamiento: z.enum(["host", "docker"]).optional(),
    gates_omitidos: z.array(GateOmitidoSchema).optional(),
  })
  .catchall(z.unknown());

export type GateEjecutadoPayload = z.infer<typeof GateEjecutadoPayloadSchema>;

/**
 * Convierte el resultado de un gate en el payload tipado para el evento `gate_ejecutado`.
 * Cuando el gate falla y se proporcionan gates omitidos, los adjunta al payload.
 */
export function crearPayloadGate(
  resultado: ResultadoGate,
  gatesOmitidos?: readonly GateOmitido[],
): GateEjecutadoPayload {
  const incluirOmitidos =
    resultado.resultado === "falla" &&
    gatesOmitidos !== undefined &&
    gatesOmitidos.length > 0;
  return GateEjecutadoPayloadSchema.parse({
    nombre: resultado.nombre,
    comando: resultado.comando,
    resultado: resultado.resultado,
    codigo_salida: resultado.codigo_salida,
    duracion_ms: resultado.duracion_ms,
    timeout_vencido: resultado.timeout_vencido,
    salida_estandar: resultado.salida_estandar,
    salida_error: resultado.salida_error,
    bytes_descartados_stdout: resultado.bytes_descartados_stdout,
    bytes_descartados_stderr: resultado.bytes_descartados_stderr,
    ...(resultado.aislamiento ? { aislamiento: resultado.aislamiento } : {}),
    ...(incluirOmitidos ? { gates_omitidos: [...gatesOmitidos] } : {}),
  });
}

/** Opciones de ejecución de gates. */
export interface OpcionesEjecucionGates {
  ejecutor?: EjecutorComandos;
  resolverEjecutor?: (gate: Gate) => {
    ejecutor: EjecutorComandos;
    aislamiento: "host" | "docker";
  };
  entornoExtra?: Record<string, string>;
  continuarTrasFallo?: boolean;
  limiteSalidaBytes?: number;
  sanear?: boolean;
  politicaComandos?: PoliticaComandos;
  alRegistrarComando?: (
    evento: EvaluacionPoliticaComando & { nombre: string; comando: string },
  ) => void | Promise<void>;
}

/**
 * Ejecuta una lista de gates en orden y devuelve un informe JSON validado.
 * Por defecto se detiene en el primer fallo; con `continuarTrasFallo: true`
 * ejecuta todos los gates independientemente de fallos anteriores.
 */
export async function ejecutarGates(
  gates: readonly Gate[],
  directorio: string,
  opciones?: OpcionesEjecucionGates,
): Promise<InformeGates> {
  const inicioTotal = Date.now();
  const ejecutor = opciones?.ejecutor ?? new EjecutorComandosReal();
  const continuarTrasFallo = opciones?.continuarTrasFallo ?? false;
  const sanear = opciones?.sanear ?? true;
  const resultados: ResultadoGate[] = [];
  const gatesOmitidos: GateOmitido[] = [];

  for (let i = 0; i < gates.length; i += 1) {
    const gate = gates[i]!;
    const resuelto = opciones?.resolverEjecutor
      ? opciones.resolverEjecutor(gate)
      : { ejecutor, aislamiento: undefined };
    if (opciones?.politicaComandos) {
      const evaluacion = evaluarPoliticaComando(
        gate.comando,
        opciones.politicaComandos,
      );
      if (evaluacion.accion === "pedir_confirmacion") {
        const resultadoBloqueado: ResultadoGate = {
          nombre: gate.nombre,
          comando: gate.comando,
          resultado: "falla",
          codigo_salida: null,
          duracion_ms: 0,
          timeout_vencido: false,
          salida_estandar: "",
          salida_error: sanear
            ? sanitizarSalidaPersistida(
                `Comando bloqueado por politica_comandos (riesgo=${evaluacion.riesgo}, accion=pedir_confirmacion): ${evaluacion.motivo}`,
              )
            : `Comando bloqueado por politica_comandos (riesgo=${evaluacion.riesgo}, accion=pedir_confirmacion): ${evaluacion.motivo}`,
          ...(resuelto.aislamiento ? { aislamiento: resuelto.aislamiento } : {}),
        };
        ResultadoGateSchema.parse(resultadoBloqueado);
        resultados.push(resultadoBloqueado);
        if (!continuarTrasFallo) {
          for (const restante of gates.slice(i + 1)) {
            gatesOmitidos.push({
              nombre: restante.nombre,
              motivo: `omitido tras bloqueo de "${gate.nombre}"`,
            });
          }
          break;
        }
        continue;
      }
      if (evaluacion.accion === "registrar" && opciones.alRegistrarComando) {
        await opciones.alRegistrarComando({
          ...evaluacion,
          nombre: gate.nombre,
          comando: gate.comando,
        });
      }
    }
    const res = await resuelto.ejecutor.ejecutar(gate.comando, {
      cwd: directorio,
      timeoutMs: gate.timeout_seg * 1000,
      entornoExtra: opciones?.entornoExtra,
      limiteSalidaBytes: opciones?.limiteSalidaBytes,
      shell: true,
    });

    const pasa = res.codigoSalida === 0 && !res.timeoutVencido;
    const resultadoGate: ResultadoGate = {
      nombre: gate.nombre,
      comando: gate.comando,
      resultado: pasa ? "pasa" : "falla",
      codigo_salida: res.codigoSalida,
      duracion_ms: res.duracionMs,
      timeout_vencido: res.timeoutVencido,
      salida_estandar: sanear
        ? sanitizarSalidaPersistida(res.salidaEstandar)
        : res.salidaEstandar,
      salida_error: sanear
        ? sanitizarSalidaPersistida(res.salidaError)
        : res.salidaError,
      bytes_descartados_stdout: res.bytesDescartadosStdout,
      bytes_descartados_stderr: res.bytesDescartadosStderr,
      ...(resuelto.aislamiento ? { aislamiento: resuelto.aislamiento } : {}),
    };

    // Validar cada resultado individual
    ResultadoGateSchema.parse(resultadoGate);
    resultados.push(resultadoGate);

    if (!pasa && !continuarTrasFallo) {
      for (const restante of gates.slice(i + 1)) {
        gatesOmitidos.push({
          nombre: restante.nombre,
          motivo: `omitido tras fallo de "${gate.nombre}"`,
        });
      }
      break;
    }
  }

  const duracionTotalMs = Date.now() - inicioTotal;
  const exito = resultados.every((r) => r.resultado === "pasa");

  const informe: InformeGates = {
    exito,
    gates: resultados,
    gates_omitidos: gatesOmitidos,
    duracion_total_ms: duracionTotalMs,
  };

  return InformeGatesSchema.parse(informe);
}
