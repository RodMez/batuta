import { randomBytes } from "node:crypto";
import type {
  EjecutorComandos,
  OpcionesEjecucionArgs,
  OpcionesEjecucionComando,
  ResultadoComando,
} from "./commandRunner.js";
import {
  resolverAislamientoGate,
  resolverSandboxDocker,
  type BatutaConfig,
  type Gate,
  type SandboxDocker,
  type SandboxRed,
} from "./config.js";
import {
  construirArgsDockerRun,
  construirEntornoClienteDocker,
  nombreVolumenNodeModulesParaWorktree,
  REGEX_USUARIO_DOCKER,
  REGEX_VOLUMEN_DOCKER,
  sanitizarNombreContenedor,
  validarImagenDocker,
} from "./dockerArgs.js";
import { sanitizarSalidaPersistida } from "./salidaSegura.js";

export interface OpcionesEjecutorDocker {
  sandbox: SandboxDocker;
  worktreePath: string;
  base: EjecutorComandos;
  red?: SandboxRed;
  variablesBloqueadas?: readonly string[];
  nombreVolumenNodeModules?: string;
  envHost?: NodeJS.ProcessEnv;
  generarEtiqueta?: () => string;
  timeoutLimpiezaMs?: number;
}

export type ResultadoVerificacionDocker =
  | { ok: true; version: string | null }
  | { ok: false; paso: "daemon" | "imagen"; detalle: string };

/**
 * Comprueba en modo fail-closed que el daemon Docker responde y que la imagen
 * solicitada existe localmente (sin ejecutar `docker pull`).
 */
export async function verificarDockerDisponible(
  base: EjecutorComandos,
  imagen: string,
  opciones?: { timeoutMs?: number; envHost?: NodeJS.ProcessEnv },
): Promise<ResultadoVerificacionDocker> {
  try {
    validarImagenDocker(imagen);
  } catch (error) {
    return {
      ok: false,
      paso: "imagen",
      detalle: error instanceof Error ? error.message : String(error),
    };
  }
  const timeoutMs = opciones?.timeoutMs ?? 15_000;
  const envCliente = construirEntornoClienteDocker(opciones?.envHost);

  const infoRes = await base.ejecutarArgs(
    "docker",
    ["info", "--format", "{{.ServerVersion}}"],
    { timeoutMs, entornoExtra: envCliente },
  );
  if (infoRes.codigoSalida !== 0 || infoRes.timeoutVencido) {
    const crudo = infoRes.timeoutVencido
      ? `timeout (${timeoutMs} ms) esperando respuesta de docker info`
      : (
          infoRes.salidaError ||
          infoRes.salidaEstandar ||
          infoRes.error ||
          "sin detalle"
        ).trim();
    return {
      ok: false,
      paso: "daemon",
      detalle: sanitizarSalidaPersistida(crudo, { maxBytes: 500 }),
    };
  }

  const imgRes = await base.ejecutarArgs(
    "docker",
    ["image", "inspect", "--format", "{{.Id}}", imagen],
    { timeoutMs, entornoExtra: envCliente },
  );
  if (imgRes.codigoSalida !== 0 || imgRes.timeoutVencido) {
    const crudo = imgRes.timeoutVencido
      ? `timeout (${timeoutMs} ms) inspeccionando imagen "${imagen}"`
      : (
          imgRes.salidaError ||
          imgRes.salidaEstandar ||
          imgRes.error ||
          `imagen "${imagen}" no disponible localmente`
        ).trim();
    return {
      ok: false,
      paso: "imagen",
      detalle: sanitizarSalidaPersistida(crudo, { maxBytes: 500 }),
    };
  }

  const version = infoRes.salidaEstandar.trim() || null;
  return { ok: true, version };
}

/**
 * Crea (si no existe) el volumen nombrado de `node_modules` e inicializa el
 * dueño al `usuario` configurado para evitar errores `EACCES` por propiedad `root:root`.
 */
export async function asegurarVolumenNodeModules(
  base: EjecutorComandos,
  params: {
    imagen: string;
    nombreVolumen: string;
    usuario: string;
    timeoutMs?: number;
    envHost?: NodeJS.ProcessEnv;
  },
): Promise<{ ok: true; creado: boolean } | { ok: false; detalle: string }> {
  try {
    validarImagenDocker(params.imagen);
  } catch (error) {
    return {
      ok: false,
      detalle: error instanceof Error ? error.message : String(error),
    };
  }
  if (!REGEX_VOLUMEN_DOCKER.test(params.nombreVolumen)) {
    return {
      ok: false,
      detalle: `Nombre de volumen inválido: "${params.nombreVolumen}".`,
    };
  }
  if (!REGEX_USUARIO_DOCKER.test(params.usuario)) {
    return { ok: false, detalle: `Usuario inválido: "${params.usuario}".` };
  }
  const timeoutMs = params.timeoutMs ?? 15_000;
  const envCliente = construirEntornoClienteDocker(params.envHost);

  const inspectRes = await base.ejecutarArgs(
    "docker",
    ["volume", "inspect", params.nombreVolumen],
    { timeoutMs, entornoExtra: envCliente },
  );
  if (inspectRes.codigoSalida === 0 && !inspectRes.timeoutVencido) {
    return { ok: true, creado: false };
  }

  const createRes = await base.ejecutarArgs(
    "docker",
    ["volume", "create", params.nombreVolumen],
    { timeoutMs, entornoExtra: envCliente },
  );
  if (createRes.codigoSalida !== 0 || createRes.timeoutVencido) {
    return {
      ok: false,
      detalle: sanitizarSalidaPersistida(
        (
          createRes.salidaError ||
          createRes.salidaEstandar ||
          "error creando volumen Docker"
        ).trim(),
        { maxBytes: 500 },
      ),
    };
  }

  if (params.usuario !== "0:0") {
    const chownRes = await base.ejecutarArgs(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--cap-drop=ALL",
        "--cap-add=CHOWN",
        "--security-opt=no-new-privileges",
        "--user",
        "0:0",
        "--mount",
        `type=volume,src=${params.nombreVolumen},dst=/vol`,
        params.imagen,
        "chown",
        params.usuario,
        "/vol",
      ],
      { timeoutMs, entornoExtra: envCliente },
    );
    if (chownRes.codigoSalida !== 0 || chownRes.timeoutVencido) {
      return {
        ok: false,
        detalle: sanitizarSalidaPersistida(
          (
            chownRes.salidaError ||
            chownRes.salidaEstandar ||
            "error ajustando permisos del volumen Docker"
          ).trim(),
          { maxBytes: 500 },
        ),
      };
    }
  }

  return { ok: true, creado: true };
}

/**
 * Adaptador de `EjecutorComandos` que aísla comandos de verificación (`preparacion`
 * y `gates`) dentro de contenedores Docker sin shell en el host (ADR 041).
 */
export class EjecutorDocker implements EjecutorComandos {
  private readonly generarEtiqueta: () => string;
  private readonly timeoutLimpiezaMs: number;

  constructor(private readonly opciones: OpcionesEjecutorDocker) {
    this.generarEtiqueta =
      opciones.generarEtiqueta ?? (() => randomBytes(8).toString("hex"));
    this.timeoutLimpiezaMs = opciones.timeoutLimpiezaMs ?? 10_000;
  }

  async ejecutar(
    comando: string,
    opciones?: OpcionesEjecucionComando,
  ): Promise<ResultadoComando> {
    const nombreContenedor = sanitizarNombreContenedor(this.generarEtiqueta());
    const envCliente = construirEntornoClienteDocker(this.opciones.envHost);
    const { args, entornoInyectado } = construirArgsDockerRun({
      sandbox: this.opciones.sandbox,
      worktreePath: opciones?.cwd ?? this.opciones.worktreePath,
      comando,
      nombreContenedor,
      red: this.opciones.red,
      entornoExtra: opciones?.entornoExtra,
      variablesBloqueadas: this.opciones.variablesBloqueadas,
      nombreVolumenNodeModules: this.opciones.nombreVolumenNodeModules,
    });

    const entornoFinal: Record<string, string> = { ...entornoInyectado };
    for (const [clave, valor] of Object.entries(envCliente)) {
      if (entornoFinal[clave] === undefined) {
        entornoFinal[clave] = valor;
      }
    }

    let debeLimpiar = false;
    try {
      const res = await this.opciones.base.ejecutarArgs("docker", args, {
        cwd: opciones?.cwd ?? this.opciones.worktreePath,
        timeoutMs: opciones?.timeoutMs,
        limiteSalidaBytes: opciones?.limiteSalidaBytes,
        entornoExtra: entornoFinal,
        onStdoutLine: opciones?.onStdoutLine,
      });
      if (res.timeoutVencido || res.canceladoPor !== undefined) {
        debeLimpiar = true;
      }
      return res;
    } catch (error) {
      debeLimpiar = true;
      throw error;
    } finally {
      if (debeLimpiar) {
        try {
          await this.opciones.base.ejecutarArgs(
            "docker",
            ["rm", "-f", nombreContenedor],
            { timeoutMs: this.timeoutLimpiezaMs, entornoExtra: envCliente },
          );
        } catch {
          // Si `--rm` ya eliminó el contenedor o Docker cerró, no ocultar el error original.
        }
      }
    }
  }

  async ejecutarArgs(
    _ejecutable: string,
    _args: readonly string[],
    _opciones?: OpcionesEjecucionArgs,
  ): Promise<ResultadoComando> {
    throw new Error(
      "EjecutorDocker no admite ejecutarArgs directamente; usa el ejecutor de host para Git y runners CLI.",
    );
  }
}

/** Devuelve el ejecutor efectivo para un gate concreto (`host` o `docker`). */
export function crearEjecutorParaGate(
  config: Pick<BatutaConfig, "sandbox_docker" | "variables_modelo">,
  gate: Gate,
  base: EjecutorComandos,
  worktreePath: string,
  envHost?: NodeJS.ProcessEnv,
): { ejecutor: EjecutorComandos; aislamiento: "host" | "docker" } {
  const aislamiento = resolverAislamientoGate(gate, config);
  if (aislamiento === "host") {
    return { ejecutor: base, aislamiento: "host" };
  }
  const sandbox = resolverSandboxDocker(config);
  return {
    ejecutor: new EjecutorDocker({
      sandbox,
      worktreePath,
      base,
      variablesBloqueadas: config.variables_modelo,
      envHost,
    }),
    aislamiento: "docker",
  };
}

/** Devuelve el ejecutor efectivo para los comandos de `preparacion`. */
export function crearEjecutorParaPreparacion(
  config: Pick<BatutaConfig, "sandbox_docker" | "variables_modelo">,
  base: EjecutorComandos,
  worktreePath: string,
  envHost?: NodeJS.ProcessEnv,
): { ejecutor: EjecutorComandos; aislamiento: "host" | "docker" } {
  if (config.sandbox_docker?.preparacion_en_docker !== true) {
    return { ejecutor: base, aislamiento: "host" };
  }
  const sandbox = resolverSandboxDocker(config);
  return {
    ejecutor: new EjecutorDocker({
      sandbox,
      worktreePath,
      base,
      red: sandbox.red_preparacion,
      variablesBloqueadas: config.variables_modelo,
      envHost,
    }),
    aislamiento: "docker",
  };
}

/**
 * Verifica daemon/imagen en modo fail-closed y prepara el volumen nombrado de
 * `node_modules` si `volumen_node_modules` está activo (ADR 041).
 */
export async function verificarYAsegurarDocker(
  config: Pick<BatutaConfig, "sandbox_docker">,
  base: EjecutorComandos,
  worktreePath: string,
  envHost?: NodeJS.ProcessEnv,
): Promise<{ ok: true } | { ok: false; motivo: string }> {
  const sandbox = resolverSandboxDocker(config);
  const ver = await verificarDockerDisponible(base, sandbox.imagen, {
    timeoutMs: sandbox.timeout_arranque_ms,
    envHost,
  });
  if (!ver.ok) {
    return {
      ok: false,
      motivo: `Docker sandbox requerido pero no disponible (${ver.paso}): ${ver.detalle}`,
    };
  }
  if (sandbox.volumen_node_modules) {
    const vol = await asegurarVolumenNodeModules(base, {
      imagen: sandbox.imagen,
      nombreVolumen: nombreVolumenNodeModulesParaWorktree(worktreePath),
      usuario: sandbox.usuario,
      timeoutMs: sandbox.timeout_arranque_ms,
      envHost,
    });
    if (!vol.ok) {
      return {
        ok: false,
        motivo: `No se pudo preparar el volumen Docker de node_modules: ${vol.detalle}`,
      };
    }
  }
  return { ok: true };
}
