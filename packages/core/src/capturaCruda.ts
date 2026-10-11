import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentOutputJsonSchema } from "./agentContract.js";
import {
  construirEntornoLimpio,
  type EjecutorComandos,
} from "./commandRunner.js";
import {
  construirInvocacionClaudeCode,
  parsearSalidaClaudeCode,
} from "./agentRunner.js";
import { ofuscarSecretos } from "./diffPolicy.js";
import { VARIABLES_MODELO_CAPTURA } from "./captura.js";

/** Prompt fijo de la captura (rol de solo lectura `architect`). */
export const PROMPT_CAPTURA =
  "Analiza el archivo README.md y responde con el esquema JSON requerido.";

/** Tope de la llamada de captura (igual que el anterior, $0.05 y 30 s). */
export const PRESUPUESTO_CAPTURA_USD = 0.05;
export const TIMEOUT_CAPTURA_MS = 30_000;

/** Vector exacto con el que se invoca la CLI (sin valores secretos). */
export interface LlamadaCaptura {
  ejecutable: string;
  args: string[];
}

/**
 * Construye la invocación de captura. Con `sinEsquema` se omite
 * `--json-schema` para aislar si un fallo viene de la salida estructurada.
 * El prompt siempre va tras `--` y los permisos son de solo lectura.
 */
export function construirLlamadaCaptura(
  modelo: string,
  sinEsquema: boolean,
): LlamadaCaptura {
  return construirInvocacionClaudeCode({
    modelo,
    prompt: PROMPT_CAPTURA,
    permisos: { soloLectura: true },
    limites: { budgetLimitUsd: PRESUPUESTO_CAPTURA_USD },
    esquemaJson: sinEsquema ? undefined : AgentOutputJsonSchema,
  });
}

export interface SalidaCrudaCaptura {
  codigoSalida: number | null;
  duracionMs: number;
  timeoutVencido: boolean;
  salidaEstandar: string;
  salidaError: string;
}

export interface ResultadoCapturaCruda {
  /** Ruta del JSON guardado en el directorio de capturas reales. */
  rutaArchivo: string;
  /** Verdadero si la salida se interpretó correctamente. */
  exito: boolean;
  /** Directorio temporal usado (conservado solo ante fallo). */
  dirTmp: string;
  /** Verdadero si el temporal se conservó (fallo) y falso si se borró. */
  conservado: boolean;
  /** Ruta del log dentro del temporal (solo ante fallo). */
  rutaLog: string | null;
  invocacion: LlamadaCaptura;
  salida: SalidaCrudaCaptura;
  interpretacion: ReturnType<typeof parsearSalidaClaudeCode>;
}

export interface OpcionesCapturaCruda {
  modelo: string;
  sinEsquema: boolean;
  destinoDir: string;
  prefijoTmp?: string;
  timeoutMs?: number;
}

/**
 * Ejecuta UNA llamada real a la CLI en un repositorio desechable y guarda la
 * salida CRUDA (stdout y stderr completos, ofuscados) junto con el vector de
 * argumentos exacto, el código de salida, la duración y el resultado
 * interpretado (sin cambiar el lector). Ante un fallo conserva el directorio
 * temporal con `llamada.log`; ante éxito lo borra.
 */
export async function ejecutarCapturaCruda(
  ejecutor: EjecutorComandos,
  opciones: OpcionesCapturaCruda,
): Promise<ResultadoCapturaCruda> {
  const timeoutMs = opciones.timeoutMs ?? TIMEOUT_CAPTURA_MS;
  const tmpRepo = await mkdtemp(
    join(tmpdir(), opciones.prefijoTmp ?? "batuta-claude-capture-"),
  );
  try {
    await ejecutor.ejecutarArgs("git", ["init", "-b", "main"], { cwd: tmpRepo });
    await ejecutor.ejecutarArgs("git", ["config", "user.name", "Batuta Capture"], {
      cwd: tmpRepo,
    });
    await ejecutor.ejecutarArgs("git", ["config", "user.email", "capture@batuta.local"], {
      cwd: tmpRepo,
    });
    await writeFile(
      join(tmpRepo, "README.md"),
      "# Repo Desechable para Captura\nPrueba de captura real.\n",
      "utf8",
    );
    await ejecutor.ejecutarArgs("git", ["add", "--", "README.md"], { cwd: tmpRepo });
    await ejecutor.ejecutarArgs("git", ["commit", "-m", "commit inicial"], { cwd: tmpRepo });

    const invocacion = construirLlamadaCaptura(opciones.modelo, opciones.sinEsquema);
    const entornoExtra = construirEntornoLimpio(
      process.env,
      {},
      VARIABLES_MODELO_CAPTURA,
    ) as Record<string, string>;
    const inicio = Date.now();
    const res = await ejecutor.ejecutarArgs(
      invocacion.ejecutable,
      invocacion.args,
      { cwd: tmpRepo, timeoutMs, entornoExtra },
    );
    const duracionMs = Date.now() - inicio;
    const interpretacion = parsearSalidaClaudeCode(res.salidaEstandar);

    const salida: SalidaCrudaCaptura = {
      codigoSalida: res.codigoSalida,
      duracionMs,
      timeoutVencido: res.timeoutVencido,
      salidaEstandar: res.salidaEstandar,
      salidaError: res.salidaError,
    };
    const payload = {
      _captura: "Salida cruda obtenida mediante npm run capturar-claude",
      timestamp: new Date().toISOString(),
      modelo: opciones.modelo,
      sinEsquema: opciones.sinEsquema,
      invocacion,
      salida,
      interpretacion,
    };
    const contenidoLimpio = ofuscarSecretos(JSON.stringify(payload, null, 2));

    await mkdir(opciones.destinoDir, { recursive: true });
    const rutaArchivo = join(opciones.destinoDir, `captura-${Date.now()}.json`);
    await writeFile(rutaArchivo, contenidoLimpio, "utf8");

    const rutaLog = join(tmpRepo, "llamada.log");
    await writeFile(
      rutaLog,
      ofuscarSecretos(
        [
          `$ ${invocacion.ejecutable} ${invocacion.args.join(" ")}`,
          `exit=${res.codigoSalida} duracionMs=${duracionMs} timeout=${res.timeoutVencido}`,
          `--- stdout ---`,
          res.salidaEstandar,
          `--- stderr ---`,
          res.salidaError,
        ].join("\n"),
      ),
      "utf8",
    );

    if (!interpretacion.exito) {
      return {
        rutaArchivo,
        exito: false,
        dirTmp: tmpRepo,
        conservado: true,
        rutaLog,
        invocacion,
        salida,
        interpretacion,
      };
    }
    await rm(tmpRepo, { recursive: true, force: true });
    return {
      rutaArchivo,
      exito: true,
      dirTmp: tmpRepo,
      conservado: false,
      rutaLog: null,
      invocacion,
      salida,
      interpretacion,
    };
  } catch (error) {
    await rm(tmpRepo, { recursive: true, force: true });
    throw error;
  }
}
