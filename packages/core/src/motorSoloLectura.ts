import { normalizarRutaDiff, type CambioArchivo } from "./diffPolicy.js";

/**
 * Excluye el directorio efímero `.batuta/contexto/` al verificar cambios reales
 * en el worktree para agentes de solo lectura (`architect` y revisores).
 */
export function filtrarCambiosReales(
  cambios: readonly CambioArchivo[],
): CambioArchivo[] {
  return cambios.filter((c) => {
    const norm = normalizarRutaDiff(c.ruta);
    return norm !== ".batuta/contexto" && !norm.startsWith(".batuta/contexto/");
  });
}

/**
 * Indica si una ruta normalizada es relativa al worktree y segura (sin vacío,
 * sin ruta absoluta de unidad/raíz ni segmentos `..`).
 */
export function esRutaRelativaSegura(ruta: string): boolean {
  const cruda = ruta.replace(/\\/g, "/");
  if (cruda.length === 0 || cruda.startsWith("/") || /^[A-Za-z]:/.test(cruda)) {
    return false;
  }
  const norm = normalizarRutaDiff(cruda);
  if (norm.length === 0 || norm === ".." || norm.startsWith("../")) {
    return false;
  }
  return true;
}

/**
 * Huella determinista del estado de cambios del worktree para detectar si un
 * agente de solo lectura modificó archivos aunque luego intentara ocultarlo.
 */
export function huellaCambios(cambios: readonly CambioArchivo[]): string {
  return JSON.stringify(
    cambios
      .map((c) => ({
        ruta: normalizarRutaDiff(c.ruta),
        a: c.lineasAnadidas,
        e: c.lineasEliminadas,
        t: c.lineasAnadidasTexto ?? [],
      }))
      .sort((x, y) => x.ruta.localeCompare(y.ruta)),
  );
}
