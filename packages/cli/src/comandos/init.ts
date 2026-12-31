import { basename, join } from "node:path";
import { esNoEncontrado, sanitizarSalidaPersistida } from "@batuta/core";
import { resolverRepo, type EntornoCLI } from "../contexto.js";
import {
  CODIGO_TERMINADA,
  CODIGO_USO,
  clasificarCodigoError,
  formatearError,
  type ResultadoCLI,
} from "../salida.js";

export interface ArgsInit {
  repoDir?: string;
  proyecto?: string;
  force?: boolean;
  debug: boolean;
}

const LINEA_GITIGNORE_BATUTA = ".batuta/";

function plantillaAgentsMd(proyecto: string): string {
  return [
    `# Reglas del repositorio — ${proyecto}`,
    ``,
    `## Comandos de verificación`,
    ``,
    `- Lint: _(definir en SPEC-000)_`,
    `- Tipos: _(definir en SPEC-000)_`,
    `- Pruebas: _(definir en SPEC-000)_`,
    `- Build: _(definir en SPEC-000)_`,
    ``,
    `## Estilo y convenciones`,
    ``,
    `- Finales de línea LF.`,
    `- Cambios acotados a los archivos permitidos por cada subtarea.`,
    ``,
    `## Rutas prohibidas`,
    ``,
    `- \`.env*\``,
    `- \`.github/workflows/\``,
    `- \`batuta.yaml\``,
    ``,
    `## Flujo con Batuta`,
    ``,
    `- Primera ejecución sugerida: \`SPEC-000\` (fundación del proyecto, stack y scripts).`,
    `- Las especificaciones aprobadas se guardan en \`docs/specs/\` cuando \`specs_en_repo: true\`.`,
    ``,
  ].join("\n");
}

function plantillaBatutaYaml(proyecto: string): string {
  return [
    `# Configuración inicial generada por \`batuta init\`.`,
    `# Tras completar SPEC-000, reemplaza el gate placeholder por lint, tipos, tests y build.`,
    `version_esquema: 1`,
    `proyecto: ${JSON.stringify(proyecto)}`,
    `specs_en_repo: true`,
    `gates:`,
    `  - nombre: verificar`,
    `    comando: 'node -e "console.log(''Configura los gates reales en batuta.yaml'')"'`,
    `    timeout_seg: 60`,
    `    fase: subtarea`,
    ``,
  ].join("\n");
}

function contieneIgnoradoBatuta(contenido: string): boolean {
  return contenido
    .split(/\r?\n/)
    .some((linea) => /^\/?\.batuta\/?$/.test(linea.trim()));
}

async function leerSiExiste(
  entorno: EntornoCLI,
  ruta: string,
): Promise<string | null> {
  try {
    return await entorno.fs.leerArchivo(ruta);
  } catch (error) {
    if (esNoEncontrado(error)) return null;
    throw error;
  }
}

async function tieneConfigGit(
  entorno: EntornoCLI,
  repoDir: string,
  clave: "user.name" | "user.email",
): Promise<boolean> {
  const res = await entorno.ejecutor.ejecutarArgs("git", ["config", clave], {
    cwd: repoDir,
  });
  return res.codigoSalida === 0 && res.salidaEstandar.trim().length > 0;
}

/** Prepara un repositorio nuevo o existente para trabajar con Batuta de forma idempotente. */
export async function ejecutarInit(
  args: ArgsInit,
  entorno: EntornoCLI,
): Promise<ResultadoCLI> {
  try {
    const repoDir = resolverRepo(args.repoDir);
    const proyecto = (args.proyecto ?? basename(repoDir)).trim();
    if (!proyecto) {
      return {
        texto: "El nombre del proyecto no puede estar vacío.",
        codigo: CODIGO_USO,
      };
    }

    await entorno.fs.crearDir(repoDir);

    const previas = await entorno.git.comprobacionesPrevias(repoDir, "HEAD");
    let gitInicializado = false;
    if (!previas.esRepo) {
      let resInit = await entorno.ejecutor.ejecutarArgs(
        "git",
        ["init", "-b", "main"],
        { cwd: repoDir },
      );
      if (resInit.codigoSalida !== 0) {
        resInit = await entorno.ejecutor.ejecutarArgs("git", ["init"], {
          cwd: repoDir,
        });
      }
      if (resInit.codigoSalida !== 0) {
        const err = sanitizarSalidaPersistida(
          resInit.salidaError.trim() || resInit.salidaEstandar.trim(),
          { maxBytes: 500 },
        );
        throw new Error(`No se pudo inicializar el repositorio Git: ${err}`);
      }
      gitInicializado = true;
    }

    const creados: string[] = [];
    const omitidos: string[] = [];
    const paraCommit: string[] = [];

    const escribirPlantilla = async (
      relativa: string,
      contenido: string,
    ): Promise<void> => {
      const absoluta = join(repoDir, ...relativa.split("/"));
      const actual = await leerSiExiste(entorno, absoluta);
      if (actual !== null && args.force !== true) {
        omitidos.push(relativa);
        paraCommit.push(relativa);
        return;
      }
      await entorno.fs.escribirArchivo(absoluta, contenido);
      creados.push(relativa);
      paraCommit.push(relativa);
    };

    await entorno.fs.crearDir(join(repoDir, "docs", "specs"));
    await escribirPlantilla("AGENTS.md", plantillaAgentsMd(proyecto));
    await escribirPlantilla("docs/specs/.gitkeep", "");
    await escribirPlantilla("batuta.yaml", plantillaBatutaYaml(proyecto));

    const rutaGitignore = join(repoDir, ".gitignore");
    const gitignoreActual = await leerSiExiste(entorno, rutaGitignore);
    if (gitignoreActual === null) {
      await entorno.fs.escribirArchivo(
        rutaGitignore,
        `${LINEA_GITIGNORE_BATUTA}\n`,
      );
      creados.push(".gitignore");
    } else if (!contieneIgnoradoBatuta(gitignoreActual)) {
      const separador =
        gitignoreActual.length === 0 || gitignoreActual.endsWith("\n")
          ? ""
          : "\n";
      await entorno.fs.escribirArchivo(
        rutaGitignore,
        `${gitignoreActual}${separador}${LINEA_GITIGNORE_BATUTA}\n`,
      );
      creados.push(".gitignore (añadido .batuta/)");
    } else {
      omitidos.push(".gitignore");
    }
    paraCommit.push(".gitignore");

    let commitInicial: string | null = null;
    if (!previas.referenciaExiste && paraCommit.length > 0) {
      const addRes = await entorno.ejecutor.ejecutarArgs(
        "git",
        ["add", "--", ...paraCommit],
        { cwd: repoDir },
      );
      if (addRes.codigoSalida !== 0) {
        const err = sanitizarSalidaPersistida(
          addRes.salidaError.trim() || addRes.salidaEstandar.trim(),
          { maxBytes: 500 },
        );
        throw new Error(`No se pudieron preparar los archivos iniciales: ${err}`);
      }

      const argsCommit: string[] = [];
      const tieneNombre = await tieneConfigGit(entorno, repoDir, "user.name");
      const tieneEmail = await tieneConfigGit(entorno, repoDir, "user.email");
      if (!tieneNombre) {
        argsCommit.push("-c", "user.name=Batuta");
      }
      if (!tieneEmail) {
        argsCommit.push("-c", "user.email=batuta@localhost");
      }
      argsCommit.push("commit", "-m", "chore: inicializar repositorio para batuta");

      const commitRes = await entorno.ejecutor.ejecutarArgs("git", argsCommit, {
        cwd: repoDir,
      });
      if (commitRes.codigoSalida !== 0) {
        const err = sanitizarSalidaPersistida(
          commitRes.salidaError.trim() || commitRes.salidaEstandar.trim(),
          { maxBytes: 500 },
        );
        throw new Error(`No se pudo crear el commit inicial: ${err}`);
      }

      const revRes = await entorno.ejecutor.ejecutarArgs(
        "git",
        ["rev-parse", "--short", "HEAD"],
        { cwd: repoDir },
      );
      commitInicial =
        revRes.codigoSalida === 0 ? revRes.salidaEstandar.trim() || "HEAD" : "HEAD";
    }

    const lineas = [
      `Repositorio inicializado en "${repoDir}"`,
      `- Git: ${gitInicializado ? "repositorio creado" : "ya era un repositorio Git"}`,
      `- Commit inicial: ${commitInicial ?? "omitido (ya existían commits)"}`,
      `- Creados/actualizados: ${creados.length > 0 ? creados.join(", ") : "ninguno"}`,
      `- Omitidos (ya existían): ${omitidos.length > 0 ? omitidos.join(", ") : "ninguno"}`,
    ];
    return { texto: lineas.join("\n"), codigo: CODIGO_TERMINADA };
  } catch (error) {
    return {
      texto: formatearError(error, args.debug),
      codigo: clasificarCodigoError(error),
    };
  }
}
