import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import type { SandboxDocker, SandboxRed } from "./config.js";

/**
 * Variables de conexión al daemon Docker que se reenvían únicamente al
 * proceso cliente `docker` del host (nunca al interior del contenedor ni logs).
 */
export const VARIABLES_DOCKER_CLIENTE: readonly string[] = [
  "DOCKER_HOST",
  "DOCKER_CONFIG",
  "DOCKER_CONTEXT",
  "DOCKER_TLS_VERIFY",
  "DOCKER_CERT_PATH",
];

/**
 * Variables sensibles bloqueadas siempre al inyectar `entornoExtra` dentro de
 * un contenedor de verificación (ADR 041).
 */
export const VARIABLES_BLOQUEADAS_CONTENEDOR: readonly string[] = [
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
];

export const REGEX_NOMBRE_VAR_DOCKER = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const REGEX_USUARIO_DOCKER = /^\d+:\d+$/;
export const REGEX_CPUS_DOCKER = /^\d+(\.\d+)?$/;
export const REGEX_VOLUMEN_DOCKER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export interface EntornoContenedorFiltrado {
  clavesPermitidas: string[];
  entornoInyectado: Record<string, string>;
  bloqueadas: string[];
}

export interface ParamsArgsDockerRun {
  sandbox: SandboxDocker;
  worktreePath: string;
  comando: string;
  nombreContenedor: string;
  red?: SandboxRed;
  entornoExtra?: Record<string, string>;
  variablesBloqueadas?: readonly string[];
  nombreVolumenNodeModules?: string;
}

/** Valida que el nombre de imagen no inyecte opciones ni espacios. */
export function validarImagenDocker(imagen: string): void {
  if (!imagen || imagen.startsWith("-") || /\s/.test(imagen)) {
    throw new Error(`Imagen Docker inválida: "${imagen}".`);
  }
}

/** Valida una ruta usada en `--mount type=bind,src=...` (formato CSV de Docker). */
export function validarRutaMountDocker(ruta: string): string {
  const abs = resolve(ruta);
  if (
    abs.includes(",") ||
    abs.includes("\0") ||
    abs.includes("\n") ||
    abs.includes("\r")
  ) {
    throw new Error(
      `Ruta de worktree incompatible con --mount de Docker (contiene ',', NUL o salto de línea): "${abs}".`,
    );
  }
  return abs;
}

/** Genera un nombre de contenedor sanitizado con prefijo único `batuta-` (idempotente). */
export function sanitizarNombreContenedor(etiqueta: string): string {
  const limpia = etiqueta
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "");
  const sinPrefijo = limpia.startsWith("batuta-")
    ? limpia.slice("batuta-".length)
    : limpia;
  const base = sinPrefijo.length > 0 ? sinPrefijo : randomBytes(6).toString("hex");
  return `batuta-${base}`.slice(0, 63).replace(/[-_.]+$/g, "");
}

/**
 * Deriva un nombre estable de volumen Docker para `node_modules` aislado por
 * ruta de worktree (evita compartir binarios nativos entre Windows y Linux).
 */
export function nombreVolumenNodeModulesParaWorktree(
  worktreePath: string,
): string {
  const hash = createHash("sha256")
    .update(resolve(worktreePath), "utf8")
    .digest("hex")
    .slice(0, 16);
  return `batuta-nm-${hash}`;
}

/** Extrae solo variables de cliente Docker presentes en el host (sin valores vacíos). */
export function construirEntornoClienteDocker(
  envHost: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const clave of VARIABLES_DOCKER_CLIENTE) {
    const valor = envHost[clave];
    if (valor !== undefined && valor.length > 0) {
      out[clave] = valor;
    }
  }
  return out;
}

/**
 * Filtra `entornoExtra` antes de exponerlo al contenedor: bloquea tokens de
 * GitHub/Telegram/modelos, variables cliente Docker y nombres inválidos.
 */
export function filtrarEntornoParaContenedor(
  entornoExtra: Record<string, string> = {},
  variablesBloqueadas: readonly string[] = [],
): EntornoContenedorFiltrado {
  const prohibidas = new Set(
    [
      ...VARIABLES_BLOQUEADAS_CONTENEDOR,
      ...VARIABLES_DOCKER_CLIENTE,
      ...variablesBloqueadas,
      "HOME",
      "NPM_CONFIG_CACHE",
    ].map((v) => v.toUpperCase()),
  );

  const clavesPermitidas: string[] = [];
  const entornoInyectado: Record<string, string> = {};
  const bloqueadas: string[] = [];

  for (const clave of Object.keys(entornoExtra).sort()) {
    const valor = entornoExtra[clave];
    if (valor === undefined) continue;
    if (prohibidas.has(clave.toUpperCase())) {
      bloqueadas.push(clave);
      continue;
    }
    if (!REGEX_NOMBRE_VAR_DOCKER.test(clave)) {
      throw new Error(
        `Nombre de variable de entorno inválido para Docker: "${clave}".`,
      );
    }
    clavesPermitidas.push(clave);
    entornoInyectado[clave] = valor;
  }

  return { clavesPermitidas, entornoInyectado, bloqueadas };
}

/**
 * Construye de forma pura los argumentos de `docker run` endurecidos.
 * Los valores de `entornoExtra` jamás aparecen en `argv`: solo `-e CLAVE`
 * mientras el valor viaja por el `env` del proceso hijo `docker`.
 */
export function construirArgsDockerRun(params: ParamsArgsDockerRun): {
  args: string[];
  entornoInyectado: Record<string, string>;
  bloqueadas: string[];
} {
  const { sandbox } = params;
  validarImagenDocker(sandbox.imagen);
  if (!REGEX_USUARIO_DOCKER.test(sandbox.usuario)) {
    throw new Error(
      `Usuario Docker inválido (esperado uid:gid): "${sandbox.usuario}".`,
    );
  }
  if (!REGEX_CPUS_DOCKER.test(sandbox.cpus) || Number(sandbox.cpus) <= 0) {
    throw new Error(`Valor de cpus Docker inválido: "${sandbox.cpus}".`);
  }

  const worktreeAbs = validarRutaMountDocker(params.worktreePath);
  const red = params.red ?? sandbox.red;
  const nombreContenedor = sanitizarNombreContenedor(params.nombreContenedor);
  const tmpfsOpts = [
    "rw",
    "nosuid",
    ...(sandbox.tmpfs_noexec ? ["noexec"] : []),
    `size=${sandbox.tmpfs_mb}m`,
  ].join(",");

  const { clavesPermitidas, entornoInyectado, bloqueadas } =
    filtrarEntornoParaContenedor(
      params.entornoExtra,
      params.variablesBloqueadas,
    );

  const args: string[] = [
    "run",
    "--rm",
    "--init",
    "--name",
    nombreContenedor,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    ...(sandbox.solo_lectura ? ["--read-only"] : []),
    "--tmpfs",
    `/tmp:${tmpfsOpts}`,
    "--user",
    sandbox.usuario,
    "--pids-limit",
    String(sandbox.pids_limit),
    "--memory",
    `${sandbox.memoria_mb}m`,
    "--cpus",
    sandbox.cpus,
    "--network",
    red,
    "-e",
    "HOME=/tmp",
    "-e",
    "NPM_CONFIG_CACHE=/tmp/.npm",
    "--mount",
    `type=bind,src=${worktreeAbs},dst=/workspace`,
  ];

  if (sandbox.volumen_node_modules) {
    const vol =
      params.nombreVolumenNodeModules ??
      nombreVolumenNodeModulesParaWorktree(worktreeAbs);
    if (!REGEX_VOLUMEN_DOCKER.test(vol)) {
      throw new Error(`Nombre de volumen Docker inválido: "${vol}".`);
    }
    args.push("--mount", `type=volume,src=${vol},dst=/workspace/node_modules`);
  }

  args.push("-w", "/workspace");

  for (const clave of clavesPermitidas) {
    args.push("-e", clave);
  }

  args.push(sandbox.imagen, "sh", "-c", params.comando);

  return { args, entornoInyectado, bloqueadas };
}
