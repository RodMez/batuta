import { join } from "node:path";
import type { ModuloGit } from "./git.js";
import { resolverDentro } from "./rutasSeguras.js";
import { esNoEncontrado, type SistemaArchivos } from "./sistema.js";

const MAX_SLUG_CHARS = 48;

/** Extrae un slug seguro (ASCII minúsculas y guiones) a partir del título de `spec.md`. */
export function extraerSlugSpec(contenidoSpec: string): string {
  const lineas = contenidoSpec.split(/\r?\n/);
  const titulo =
    lineas.find((l) => /^\s*#\s+/.test(l))?.replace(/^\s*#+\s*/, "") ??
    lineas.find((l) => l.trim().length > 0) ??
    "";
  const sinPrefijo = titulo
    .replace(/^(?:SPEC-\d+|especificaci[oó]n|spec)\s*[:\-–—]?\s*/i, "")
    .trim();
  const slug = sinPrefijo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_CHARS)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "especificacion";
}

/** Calcula el siguiente número correlativo `SPEC-NNN` a partir de archivos existentes. */
export function siguienteNumeroSpec(nombresExistentes: readonly string[]): number {
  let maximo = 0;
  for (const nombre of nombresExistentes) {
    const coincidencia = /^SPEC-(\d+)(?:-|\.)/i.exec(nombre);
    if (!coincidencia) continue;
    const numero = Number.parseInt(coincidencia[1]!, 10);
    if (Number.isFinite(numero) && numero > maximo) {
      maximo = numero;
    }
  }
  return maximo + 1;
}

/** Construye el nombre de archivo `SPEC-NNN-slug.md` para `docs/specs/`. */
export function construirNombreArchivoSpec(
  contenidoSpec: string,
  nombresExistentes: readonly string[],
): string {
  const numero = siguienteNumeroSpec(nombresExistentes);
  const slug = extraerSlugSpec(contenidoSpec);
  return `SPEC-${String(numero).padStart(3, "0")}-${slug}.md`;
}

export interface ResultadoPersistirSpec {
  rutaRelativa: string;
  commitHash: string | null;
}

/**
 * Persiste una spec aprobada en `<worktree>/docs/specs/SPEC-NNN-slug.md`
 * (o actualiza `rutaExistente` si ya se registró en la misma ejecución) y
 * la confirma en la rama del worktree.
 */
export async function persistirSpecEnRepo(
  deps: { fs: SistemaArchivos; git: ModuloGit },
  rutaWorktree: string,
  contenidoSpec: string,
  rutaExistente?: string,
): Promise<ResultadoPersistirSpec> {
  const dirSpecs = join(rutaWorktree, "docs", "specs");
  let nombreArchivo: string;
  let rutaRelativa: string;

  if (rutaExistente && rutaExistente.startsWith("docs/specs/")) {
    nombreArchivo = rutaExistente.slice("docs/specs/".length);
    rutaRelativa = rutaExistente;
  } else {
    let existentes: string[] = [];
    try {
      existentes = await deps.fs.listarDir(dirSpecs);
    } catch (error) {
      if (!esNoEncontrado(error)) throw error;
    }
    nombreArchivo = construirNombreArchivoSpec(contenidoSpec, existentes);
    rutaRelativa = `docs/specs/${nombreArchivo}`;
  }

  const destino = resolverDentro(dirSpecs, nombreArchivo);
  await deps.fs.crearDir(dirSpecs);
  await deps.fs.escribirArchivo(destino, contenidoSpec);

  const commit = await deps.git.confirmarSubtarea(
    rutaWorktree,
    `docs(specs): registrar ${nombreArchivo}`,
  );
  return {
    rutaRelativa,
    commitHash: commit.creado ? commit.hash : null,
  };
}
