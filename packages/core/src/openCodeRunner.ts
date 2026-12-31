import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AgentInput,
  type AgentOutput,
  type TipoEsquemaSalida,
} from "./agentContract.js";
import {
  calcularCostoEstimado,
  sumarUso,
  validarSalidaSegunTipo,
  type AgentCallContext,
  type AgentRunner,
  type AgentRunResult,
  type CapacidadesRunner,
  type MotivoFalloAgente,
  type PermisosRol,
  type UsoAgente,
} from "./agentRunner.js";
import {
  construirEntornoLimpio,
  EjecutorComandosReal,
  type EjecutorComandos,
} from "./commandRunner.js";
import type { BatutaConfig } from "./config.js";
import { ofuscarSecretos } from "./diffPolicy.js";
import { resolverDentro, sanitizarTaskIdParaArchivo } from "./rutasSeguras.js";

/**
 * Resuelve el ejecutable real de `opencode` evitando invocar wrappers `.cmd`/`.ps1`
 * con `shell: false` en Windows (prevención de EINVAL y CVE-2024-27980).
 */
export function resolverEjecutableOpenCode(
  binPath = "opencode",
  plataforma: NodeJS.Platform = process.platform,
  entorno: NodeJS.ProcessEnv = process.env,
  existe: (ruta: string) => boolean = existsSync,
): string {
  if (plataforma !== "win32") return binPath;
  if (binPath.toLowerCase().endsWith(".exe")) return binPath;

  const candidatos: string[] = [];
  if (binPath.toLowerCase().endsWith(".cmd") || binPath.toLowerCase().endsWith(".ps1")) {
    candidatos.push(join(dirname(binPath), "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
  }
  const appData = entorno["APPDATA"];
  if (appData && (binPath === "opencode" || binPath === "opencode.cmd" || binPath === "opencode.ps1")) {
    candidatos.push(join(appData, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe"));
  }
  for (const c of candidatos) {
    if (existe(c)) return c;
  }
  return binPath;
}

export interface InvocacionOpenCodeParams {
  modelo: string;
  prompt: string;
  rol: string;
  permisos: PermisosRol;
  binPath?: string;
}

/**
 * Función pura: construye los argumentos reales de `opencode v2.3.0 run`
 * (sin `--json-schema`, sin `--max-budget-usd` ni `--max-steps`; `soloLectura`
 * omite `--auto` y la guardia real se aplica por huella fuera del runner).
 */
export function construirInvocacionOpenCode(
  params: InvocacionOpenCodeParams,
): { ejecutable: string; args: string[] } {
  const args: string[] = [
    "run",
    "--standalone",
    "--archived",
    "--format",
    "json",
    "--model",
    params.modelo,
    "--agent",
    params.rol,
  ];
  if (!params.permisos.soloLectura) {
    args.push("--auto");
  }
  args.push("--", params.prompt);
  return { ejecutable: params.binPath ?? "opencode", args };
}

function extraerJsonDeTexto(texto: string): unknown {
  const limpio = texto.trim();
  const bloque = limpio.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidatos = bloque?.[1] ? [bloque[1].trim(), limpio] : [limpio];
  for (const c of candidatos) {
    try {
      return JSON.parse(c) as unknown;
    } catch {
      // Probar siguiente candidato
    }
  }
  const inicio = limpio.indexOf("{");
  const fin = limpio.lastIndexOf("}");
  if (inicio !== -1 && fin > inicio) {
    try {
      return JSON.parse(limpio.slice(inicio, fin + 1)) as unknown;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Parsea la salida JSON/JSONL de `opencode run --format json` y valida el
 * contrato exclusivamente con Zod (`validarSalidaSegunTipo`).
 */
export function parsearSalidaOpenCode(
  salidaTexto: string,
  tipoEsquemaSalida: TipoEsquemaSalida = "default",
): {
  exito: boolean;
  agentOutput: AgentOutput | null;
  structuredOutput?: unknown;
  motivoFallo: MotivoFalloAgente | null;
  uso: UsoAgente;
  errorValidacion?: string;
} {
  let tokensEntrada = 0;
  let tokensSalida = 0;
  let turnos = 0;
  let textoAsistente = "";

  const lineas = salidaTexto.trim().split(/\r?\n/);
  let vioEvento = false;

  for (const linea of lineas) {
    const t = linea.trim();
    if (!t.startsWith("{") || !t.endsWith("}")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    vioEvento = true;
    const usage = (obj["usage"] ?? (obj["tokens"] as Record<string, unknown> | undefined)) as Record<string, unknown> | undefined;
    if (usage) {
      if (typeof usage["input_tokens"] === "number") tokensEntrada = Math.max(tokensEntrada, usage["input_tokens"]);
      if (typeof usage["input"] === "number") tokensEntrada = Math.max(tokensEntrada, usage["input"]);
      if (typeof usage["output_tokens"] === "number") tokensSalida = Math.max(tokensSalida, usage["output_tokens"]);
      if (typeof usage["output"] === "number") tokensSalida = Math.max(tokensSalida, usage["output"]);
    }
    if (obj["type"] === "step_finish" || obj["type"] === "assistant") {
      turnos += 1;
    }
    if (typeof obj["response"] === "string") {
      textoAsistente = obj["response"];
    } else if (typeof obj["result"] === "string") {
      textoAsistente = obj["result"];
    } else if (typeof obj["text"] === "string") {
      textoAsistente = obj["text"];
    } else if (obj["part"] && typeof obj["part"] === "object") {
      const p = obj["part"] as Record<string, unknown>;
      if (typeof p["text"] === "string") textoAsistente = p["text"];
    }
  }

  const uso: UsoAgente = { tokensEntrada, tokensSalida, turnos: turnos > 0 ? turnos : (vioEvento ? 1 : 0) };
  const candidato =
    textoAsistente.length > 0
      ? extraerJsonDeTexto(textoAsistente)
      : extraerJsonDeTexto(salidaTexto);

  if (candidato === undefined) {
    return {
      exito: false,
      agentOutput: null,
      motivoFallo: "salida_invalida",
      uso,
      errorValidacion: "La salida de opencode no contiene un objeto JSON válido",
    };
  }

  const validacion = validarSalidaSegunTipo(candidato, tipoEsquemaSalida);
  if (!validacion.ok) {
    return {
      exito: false,
      agentOutput: null,
      motivoFallo: "salida_invalida",
      uso,
      errorValidacion: validacion.error,
    };
  }

  return {
    exito: true,
    agentOutput: validacion.agentOutput,
    structuredOutput: validacion.structuredOutput,
    motivoFallo: null,
    uso,
  };
}

/** Comprueba disponibilidad y versión de `opencode` sin gastar cuota. */
export async function verificarPreflightOpenCode(
  ejecutor: EjecutorComandos = new EjecutorComandosReal(),
  binPath = "opencode",
): Promise<{ ok: boolean; version?: string; ejecutable?: string; mensaje?: string }> {
  const ejecutable = resolverEjecutableOpenCode(binPath);
  if (process.platform === "win32" && /\.(cmd|ps1)$/i.test(ejecutable)) {
    return {
      ok: false,
      ejecutable,
      mensaje: `No se encontró el binario nativo opencode.exe junto a "${ejecutable}". Indica la ruta directa al .exe en runner.bin_path.`,
    };
  }
  try {
    const res = await ejecutor.ejecutarArgs(ejecutable, ["--version"], { timeoutMs: 10_000 });
    if (res.codigoSalida !== 0) {
      return { ok: false, ejecutable, mensaje: `opencode --version devolvió código ${res.codigoSalida}.` };
    }
    const version = (res.salidaEstandar || res.salidaError).trim().split(/\r?\n/)[0] ?? "desconocida";
    return { ok: true, version, ejecutable };
  } catch {
    return { ok: false, ejecutable, mensaje: `No se encontró el ejecutable de OpenCode ("${ejecutable}").` };
  }
}

/**
 * Runner para la CLI headless `opencode v2.3.0`.
 * No asume soporte nativo de `--json-schema`, `--max-budget-usd` ni `--max-steps`:
 * Batuta aplica timeout de árbol, entorno limpio, reintento único por `salida_invalida`
 * y validación estricta con Zod.
 */
export class OpenCodeRunner implements AgentRunner {
  readonly capacidades: CapacidadesRunner = { usaTimeoutRunner: true };

  constructor(
    private readonly ejecutor: EjecutorComandos = new EjecutorComandosReal(),
    private readonly config?: BatutaConfig,
  ) {}

  async ejecutar(input: AgentInput, contexto: AgentCallContext): Promise<AgentRunResult> {
    const inicio = Date.now();
    const timeoutMs =
      contexto.limites?.timeoutMs ??
      (this.config?.runner?.timeout_seg ?? this.config?.limites?.timeout_comando_seg ?? 300) * 1000;
    const dirLogs =
      contexto.directorioLogs ??
      join(contexto.directorioTrabajo, ".batuta", "runs", contexto.runId ?? "default", "logs");
    await mkdir(dirLogs, { recursive: true });
    const rutaLog = resolverDentro(
      dirLogs,
      `${sanitizarTaskIdParaArchivo(input.task_id)}-${contexto.rol}-${Date.now()}.log`,
    );

    const variablesModelo = this.config?.variables_modelo ?? [];
    if (this.config !== undefined && variablesModelo.length === 0) {
      await writeFile(rutaLog, "[CONFIGURACIÓN INVÁLIDA] variables_modelo vacío para opencode.\n", "utf8");
      return {
        exito: false, output: null, motivoFallo: "error_proceso",
        uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
        costoEstimado: { montoUsd: null, desconocido: true },
        modeloEfectivo: contexto.modelo, duracionMs: Date.now() - inicio, rutaLog, reintentos: 0,
      };
    }
    const ejecutable = resolverEjecutableOpenCode(this.config?.runner?.bin_path ?? "opencode");
    if (process.platform === "win32" && /\.(cmd|ps1)$/i.test(ejecutable)) {
      await writeFile(rutaLog, `[SEGURIDAD] Se rechaza ejecutar wrapper "${ejecutable}" con shell: false.\n`, "utf8");
      return {
        exito: false, output: null, motivoFallo: "error_proceso",
        uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
        costoEstimado: { montoUsd: null, desconocido: true },
        modeloEfectivo: contexto.modelo, duracionMs: Date.now() - inicio, rutaLog, reintentos: 0,
      };
    }

    const envExtra = construirEntornoLimpio(process.env, contexto.entorno ?? {}, variablesModelo) as Record<string, string>;
    const tipoEsquema = contexto.tipoEsquemaSalida ?? "default";
    const calcularCosto = (uso: UsoAgente) => {
      const alias = contexto.aliasModelo ? this.config?.alias_modelos[contexto.aliasModelo] : undefined;
      return calcularCostoEstimado(
        { entrada: uso.tokensEntrada, salida: uso.tokensSalida },
        alias ? { entrada: alias.entrada, salida: alias.salida } : undefined,
      );
    };

    let usoTotal: UsoAgente = { tokensEntrada: 0, tokensSalida: 0, turnos: 0 };
    let reintentos = 0;
    let promptActual = contexto.prompt;

    for (let intento = 1; intento <= 2; intento += 1) {
      const inv = construirInvocacionOpenCode({
        modelo: contexto.modelo,
        prompt: promptActual,
        rol: contexto.rol,
        permisos: contexto.permisos,
        binPath: ejecutable,
      });
      const resCmd = await this.ejecutor.ejecutarArgs(inv.ejecutable, inv.args, {
        cwd: contexto.directorioTrabajo,
        timeoutMs,
        entornoExtra: envExtra,
      });
      if (resCmd.timeoutVencido) {
        await writeFile(rutaLog, ofuscarSecretos(`[TIMEOUT]\n${resCmd.salidaError}`), "utf8").catch(() => undefined);
        return {
          exito: false, output: null, motivoFallo: "timeout", uso: usoTotal,
          costoEstimado: calcularCosto(usoTotal), modeloEfectivo: contexto.modelo,
          duracionMs: Date.now() - inicio, rutaLog, reintentos,
        };
      }
      if (resCmd.codigoSalida !== 0) {
        await writeFile(rutaLog, ofuscarSecretos(`[ERROR PROCESO ${resCmd.codigoSalida}]\n${resCmd.salidaError}\n${resCmd.salidaEstandar}`), "utf8").catch(() => undefined);
        return {
          exito: false, output: null, motivoFallo: "error_proceso", uso: usoTotal,
          costoEstimado: calcularCosto(usoTotal), modeloEfectivo: contexto.modelo,
          duracionMs: Date.now() - inicio, rutaLog, reintentos,
        };
      }
      const interp = parsearSalidaOpenCode(resCmd.salidaEstandar, tipoEsquema);
      usoTotal = sumarUso(usoTotal, interp.uso);
      if (interp.exito) {
        await writeFile(rutaLog, ofuscarSecretos(`[OK intentos=${intento}]\n${resCmd.salidaEstandar}`), "utf8").catch(() => undefined);
        return {
          exito: true, output: interp.agentOutput, structuredOutput: interp.structuredOutput,
          motivoFallo: null, uso: usoTotal, costoEstimado: calcularCosto(usoTotal),
          modeloEfectivo: contexto.modelo, duracionMs: Date.now() - inicio, rutaLog, reintentos,
        };
      }
      if (intento === 1) {
        reintentos = 1;
        promptActual = `${contexto.prompt}\n\n[REINTENTO POR SALIDA INVÁLIDA]\n${interp.errorValidacion ?? "JSON inválido"}\nResponde estrictamente con JSON válido.`;
        continue;
      }
      await writeFile(rutaLog, ofuscarSecretos(`[SALIDA INVÁLIDA TRAS REINTENTO]\n${interp.errorValidacion ?? ""}\n${resCmd.salidaEstandar}`), "utf8").catch(() => undefined);
      return {
        exito: false, output: null, motivoFallo: "salida_invalida",
        errorValidacion: interp.errorValidacion, uso: usoTotal,
        costoEstimado: calcularCosto(usoTotal), modeloEfectivo: contexto.modelo,
        duracionMs: Date.now() - inicio, rutaLog, reintentos,
      };
    }

    return {
      exito: false, output: null, motivoFallo: "error_proceso", uso: usoTotal,
      costoEstimado: calcularCosto(usoTotal), modeloEfectivo: contexto.modelo,
      duracionMs: Date.now() - inicio, rutaLog, reintentos,
    };
  }
}
