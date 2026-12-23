import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Sanitiza un `task_id` o identificador de subtarea para uso seguro en
 * nombres de archivo (previene path traversal y caracteres inválidos).
 */
export function sanitizarTaskIdParaArchivo(taskId: string): string {
  if (/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) {
    return taskId;
  }
  return createHash("sha256").update(taskId, "utf8").digest("hex").slice(0, 16);
}

/**
 * Resuelve `partes` bajo `base` y garantiza que la ruta resultante permanece
 * estrictamente dentro de `base` (o es `base` si no se añadieron partes).
 * Lanza un error si intenta escapar por `..`, prefijo similar o unidad distinta.
 */
export function resolverDentro(base: string, ...partes: string[]): string {
  const baseResuelta = resolve(base);
  const destino = resolve(baseResuelta, ...partes);
  const rel = relative(baseResuelta, destino);
  if (rel.length === 0) {
    return destino;
  }
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error(
      `Seguridad: la ruta "${destino}" escapa del directorio base "${baseResuelta}"`,
    );
  }
  return destino;
}
