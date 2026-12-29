import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { EjecutorComandos } from "./commandRunner.js";
import { ofuscarSecretos } from "./diffPolicy.js";
import type { SistemaArchivos } from "./sistema.js";
import type { Subtask } from "./plan.js";

export interface ContextoArchivosWorktree {
  spec: string;
  plan: unknown;
  subtarea: Subtask;
  reglasRepo?: string;
  ultimoInforme?: string;
  ultimaRespuesta?: string;
  continuacionResumen?: string;
}

export interface ResultadoContextoArchivos {
  dirContexto: string;
  specRutaRel: string;
  planRutaRel: string;
  feedbackRutaRel?: string;
  reglasRepoRutaRel?: string;
}

async function asegurarDirectorioContextoSeguro(
  fs: SistemaArchivos,
  worktreeRuta: string,
): Promise<string> {
  const dirBatuta = join(worktreeRuta, ".batuta");
  const dirContexto = join(dirBatuta, "contexto");
  if (await fs.esEnlaceSimbolico(dirBatuta)) {
    throw new Error(
      `Seguridad: "${dirBatuta}" es un enlace simbólico o junction; escritura de contexto rechazada.`,
    );
  }
  if (await fs.esEnlaceSimbolico(dirContexto)) {
    throw new Error(
      `Seguridad: "${dirContexto}" es un enlace simbólico o junction; escritura de contexto rechazada.`,
    );
  }
  await fs.crearDir(dirContexto);
  const realWorktree = await fs.rutaReal(worktreeRuta);
  const realContexto = await fs.rutaReal(dirContexto);
  const relNorm = relative(realWorktree, realContexto).replace(/\\/g, "/");
  if (
    relNorm === "" ||
    relNorm === ".." ||
    relNorm.startsWith("../") ||
    isAbsolute(relNorm)
  ) {
    throw new Error(
      `Seguridad: "${dirContexto}" resuelve fuera del worktree ("${realContexto}" vs "${realWorktree}").`,
    );
  }
  return dirContexto;
}

async function escribirArchivoSeguro(
  fs: SistemaArchivos,
  ruta: string,
  datos: string,
): Promise<void> {
  if (await fs.esEnlaceSimbolico(ruta)) {
    throw new Error(
      `Seguridad: "${ruta}" es un enlace simbólico; escritura rechazada.`,
    );
  }
  await fs.escribirArchivo(ruta, datos);
}

/**
 * Deposita los archivos de contexto en `.batuta/contexto/` dentro del worktree
 * y añade la entrada al archivo `info/exclude` común de Git (best-effort;
 * el mecanismo principal de exclusión en commits es el pathspec en git.ts).
 */
export async function escribirContextoEnWorktree(
  fs: SistemaArchivos,
  worktreeRuta: string,
  datos: ContextoArchivosWorktree,
  ejecutor?: EjecutorComandos,
): Promise<ResultadoContextoArchivos> {
  const dirContexto = await asegurarDirectorioContextoSeguro(fs, worktreeRuta);

  const specRuta = join(dirContexto, "spec.md");
  await escribirArchivoSeguro(fs, specRuta, datos.spec);

  const planRuta = join(dirContexto, "plan.json");
  const planContenido =
    typeof datos.plan === "string"
      ? datos.plan
      : JSON.stringify(datos.plan, null, 2);
  await escribirArchivoSeguro(fs, planRuta, `${planContenido}\n`);

  let feedbackRutaRel: string | undefined;
  const bloquesFeedback: string[] = [];
  if (datos.ultimoInforme && datos.ultimoInforme.trim().length > 0) {
    bloquesFeedback.push(`## Informe de fallos previos\n${datos.ultimoInforme}`);
  }
  if (datos.ultimaRespuesta && datos.ultimaRespuesta.trim().length > 0) {
    bloquesFeedback.push(
      `## Respuesta a pregunta bloqueante\n${datos.ultimaRespuesta}`,
    );
  }
  if (datos.continuacionResumen && datos.continuacionResumen.trim().length > 0) {
    bloquesFeedback.push(
      `## Notas de continuacion del turno previo\n${datos.continuacionResumen}`,
    );
  }
  if (bloquesFeedback.length > 0) {
    const feedbackRuta = join(dirContexto, "feedback.md");
    await escribirArchivoSeguro(fs, feedbackRuta, `${bloquesFeedback.join("\n\n")}\n`);
    feedbackRutaRel = ".batuta/contexto/feedback.md";
  }

  let reglasRepoRutaRel: string | undefined;
  if (datos.reglasRepo && datos.reglasRepo.trim().length > 0) {
    const reglasRuta = join(dirContexto, "AGENTS.md");
    await escribirArchivoSeguro(fs, reglasRuta, `${datos.reglasRepo}\n`);
    reglasRepoRutaRel = ".batuta/contexto/AGENTS.md";
  }

  // Asegurar exclusión en info/exclude común de Git si es posible.
  await asegurarExclusionBatuta(fs, worktreeRuta, ejecutor);

  return {
    dirContexto,
    specRutaRel: ".batuta/contexto/spec.md",
    planRutaRel: ".batuta/contexto/plan.json",
    feedbackRutaRel,
    reglasRepoRutaRel,
  };
}

export interface ContextoArchitectWorktree {
  brief: string;
  spec?: string;
  reglasRepo?: string;
  feedback?: string;
  respuestaUsuario?: string;
}

export interface ResultadoContextoArchitect {
  dirContexto: string;
  briefRutaRel: string;
  specRutaRel?: string;
  feedbackRutaRel?: string;
  reglasRepoRutaRel?: string;
}

/**
 * Deposita el contexto de solo lectura para `architect` en `.batuta/contexto/`
 * dentro del worktree (`brief.md` y opcionalmente `spec.md`, `AGENTS.md`, `feedback.md`).
 */
export async function escribirContextoArchitectEnWorktree(
  fs: SistemaArchivos,
  worktreeRuta: string,
  datos: ContextoArchitectWorktree,
  ejecutor?: EjecutorComandos,
): Promise<ResultadoContextoArchitect> {
  const dirContexto = await asegurarDirectorioContextoSeguro(fs, worktreeRuta);

  await escribirArchivoSeguro(fs, join(dirContexto, "brief.md"), datos.brief);

  const borrarSiExiste = async (nombre: string): Promise<void> => {
    try {
      await fs.borrar(join(dirContexto, nombre));
    } catch {
      // Tolerar ENOENT.
    }
  };

  let specRutaRel: string | undefined;
  if (datos.spec && datos.spec.trim().length > 0) {
    await escribirArchivoSeguro(fs, join(dirContexto, "spec.md"), datos.spec);
    specRutaRel = ".batuta/contexto/spec.md";
  } else {
    await borrarSiExiste("spec.md");
  }

  let reglasRepoRutaRel: string | undefined;
  if (datos.reglasRepo && datos.reglasRepo.trim().length > 0) {
    await escribirArchivoSeguro(fs, join(dirContexto, "AGENTS.md"), `${datos.reglasRepo}\n`);
    reglasRepoRutaRel = ".batuta/contexto/AGENTS.md";
  } else {
    await borrarSiExiste("AGENTS.md");
  }

  const bloquesFeedback: string[] = [];
  if (datos.feedback && datos.feedback.trim().length > 0) {
    bloquesFeedback.push(`## Error de validación previo\n${datos.feedback}`);
  }
  if (datos.respuestaUsuario && datos.respuestaUsuario.trim().length > 0) {
    bloquesFeedback.push(
      `## Respuesta a pregunta bloqueante\n${datos.respuestaUsuario}`,
    );
  }
  let feedbackRutaRel: string | undefined;
  if (bloquesFeedback.length > 0) {
    await escribirArchivoSeguro(
      fs,
      join(dirContexto, "feedback.md"),
      `${bloquesFeedback.join("\n\n")}\n`,
    );
    feedbackRutaRel = ".batuta/contexto/feedback.md";
  } else {
    await borrarSiExiste("feedback.md");
  }

  await asegurarExclusionBatuta(fs, worktreeRuta, ejecutor);

  return {
    dirContexto,
    briefRutaRel: ".batuta/contexto/brief.md",
    specRutaRel,
    feedbackRutaRel,
    reglasRepoRutaRel,
  };
}

export interface ContextoRevisorWorktree {
  spec: string;
  diff: string;
  archivosModificados: readonly string[];
  reglasRepo?: string;
  feedback?: string;
}

export interface ResultadoContextoRevisor {
  dirContexto: string;
  specRutaRel: string;
  diffRutaRel: string;
  archivosRutaRel: string;
  reglasRepoRutaRel?: string;
  feedbackRutaRel?: string;
}

/**
 * Deposita el contexto de solo lectura para revisores en `.batuta/contexto/`,
 * normalizando `diff.patch` a LF, redactando secretos conocidos y limpiando
 * artefactos obsoletos de fases anteriores (`brief.md`, `plan.json`, etc.).
 */
export async function escribirContextoRevisorEnWorktree(
  fs: SistemaArchivos,
  worktreeRuta: string,
  datos: ContextoRevisorWorktree,
  ejecutor?: EjecutorComandos,
): Promise<ResultadoContextoRevisor> {
  const dirContexto = await asegurarDirectorioContextoSeguro(fs, worktreeRuta);

  const borrarSiExiste = async (nombre: string): Promise<void> => {
    try {
      await fs.borrar(join(dirContexto, nombre));
    } catch {
      // Tolerar ENOENT.
    }
  };

  await borrarSiExiste("brief.md");
  await borrarSiExiste("plan.json");

  await escribirArchivoSeguro(
    fs,
    join(dirContexto, "spec.md"),
    datos.spec.replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
  );
  const diffSano = ofuscarSecretos(
    datos.diff.replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
  );
  await escribirArchivoSeguro(fs, join(dirContexto, "diff.patch"), diffSano);
  await escribirArchivoSeguro(
    fs,
    join(dirContexto, "archivos-modificados.txt"),
    `${datos.archivosModificados.join("\n")}\n`,
  );

  let reglasRepoRutaRel: string | undefined;
  if (datos.reglasRepo && datos.reglasRepo.trim().length > 0) {
    await escribirArchivoSeguro(
      fs,
      join(dirContexto, "AGENTS.md"),
      `${datos.reglasRepo.replace(/\r\n/g, "\n")}\n`,
    );
    reglasRepoRutaRel = ".batuta/contexto/AGENTS.md";
  } else {
    await borrarSiExiste("AGENTS.md");
  }

  let feedbackRutaRel: string | undefined;
  if (datos.feedback && datos.feedback.trim().length > 0) {
    await escribirArchivoSeguro(
      fs,
      join(dirContexto, "feedback.md"),
      `## Error de validación previo\n${datos.feedback}\n`,
    );
    feedbackRutaRel = ".batuta/contexto/feedback.md";
  } else {
    await borrarSiExiste("feedback.md");
  }

  await asegurarExclusionBatuta(fs, worktreeRuta, ejecutor);

  return {
    dirContexto,
    specRutaRel: ".batuta/contexto/spec.md",
    diffRutaRel: ".batuta/contexto/diff.patch",
    archivosRutaRel: ".batuta/contexto/archivos-modificados.txt",
    reglasRepoRutaRel,
    feedbackRutaRel,
  };
}

/**
 * Resuelve la ruta efectiva de `info/exclude` para un repositorio o worktree.
 * - Si se inyecta `ejecutor`, consulta `git rev-parse --git-path info/exclude`
 *   (Git resuelve automáticamente al common-dir en worktrees vinculados).
 * - En caso contrario (o si falla), lee `.git` con soporte de espacios y sigue
 *   `commondir` hacia el directorio común cuando exista.
 */
export async function resolverRutaExcludeGit(
  fs: SistemaArchivos,
  rutaRepoOWorktree: string,
  ejecutor?: EjecutorComandos,
): Promise<string> {
  if (ejecutor) {
    try {
      const res = await ejecutor.ejecutarArgs(
        "git",
        ["rev-parse", "--git-path", "info/exclude"],
        { cwd: rutaRepoOWorktree },
      );
      const rutaGit = res.salidaEstandar.trim();
      if (res.codigoSalida === 0 && rutaGit.length > 0) {
        return isAbsolute(rutaGit) ? rutaGit : resolve(rutaRepoOWorktree, rutaGit);
      }
    } catch {
      // Continuar con fallback basado en archivos .git / commondir.
    }
  }

  const rutaGitArchivo = join(rutaRepoOWorktree, ".git");
  try {
    const contenidoGit = await fs.leerArchivo(rutaGitArchivo);
    const match = contenidoGit.match(/^gitdir:\s*(.+?)\s*$/m);
    if (match && match[1]) {
      const gitdirCrudo = match[1].trim();
      const gitdirAbs = isAbsolute(gitdirCrudo)
        ? gitdirCrudo
        : resolve(rutaRepoOWorktree, gitdirCrudo);
      try {
        const commondirCrudo = (
          await fs.leerArchivo(join(gitdirAbs, "commondir"))
        ).trim();
        if (commondirCrudo.length > 0) {
          const commonDirAbs = isAbsolute(commondirCrudo)
            ? commondirCrudo
            : resolve(gitdirAbs, commondirCrudo);
          return join(commonDirAbs, "info", "exclude");
        }
      } catch {
        // Sin commondir (por ejemplo, submódulo): usar gitdirAbs.
      }
      return join(gitdirAbs, "info", "exclude");
    }
  } catch {
    // .git es un directorio normal o no existe.
  }

  return join(rutaRepoOWorktree, ".git", "info", "exclude");
}

/**
 * Añade de forma idempotente las entradas indicadas al archivo `info/exclude`
 * común de Git (best-effort para no bloquear entornos simulados).
 */
export async function asegurarExclusionBatuta(
  fs: SistemaArchivos,
  rutaRepoOWorktree: string,
  ejecutor?: EjecutorComandos,
  entradas: readonly string[] = [".batuta/", ".batuta/contexto/"],
): Promise<void> {
  try {
    const rutaExclude = await resolverRutaExcludeGit(
      fs,
      rutaRepoOWorktree,
      ejecutor,
    );

    let contenidoActual = "";
    try {
      contenidoActual = await fs.leerArchivo(rutaExclude);
    } catch {
      contenidoActual = "";
    }

    // Comparar por líneas exactas (evita falso positivo por substring).
    const lineas = new Set(
      contenidoActual.split(/\r?\n/).map((l) => l.trim()),
    );
    const aAgregar = entradas.filter((e) => !lineas.has(e));
    if (aAgregar.length > 0) {
      await fs.crearDir(dirname(rutaExclude));
      const separador =
        contenidoActual.length > 0 && !contenidoActual.endsWith("\n")
          ? "\n"
          : "";
      await fs.agregarArchivo(
        rutaExclude,
        `${separador}${aAgregar.join("\n")}\n`,
      );
    }
  } catch {
    // Best-effort: si falla o el fs es simulado sin estructura .git, continuar.
  }
}
