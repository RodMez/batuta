/**
 * Helpers de entorno mínimo de sesión OAuth para `agy` (ADR 021, Decisión 4).
 * Viven en un módulo hoja sin dependencias internas para evitar ciclos entre
 * `antigravityRunner.ts` y `cuotaManager.ts`.
 */

/**
 * Devuelve las variables de sesión requeridas por agy según la plataforma del SO.
 * - En Windows ('win32'): USERPROFILE, APPDATA, LOCALAPPDATA
 * - En Linux / macOS: HOME
 */
export function obtenerVariablesSesionAgy(
  plataforma: NodeJS.Platform = process.platform,
): readonly string[] {
  if (plataforma === "win32") {
    return ["USERPROFILE", "APPDATA", "LOCALAPPDATA"];
  }
  return ["HOME"];
}

/** @deprecated Constante legada fijada a win32; usa obtenerVariablesSesionAgy(plataforma). */
export const VARIABLES_ENTORNO_AGY: readonly string[] =
  obtenerVariablesSesionAgy("win32");

/**
 * Construye el entorno mínimo de sesión OAuth para `agy`
 * copiando desde `envOrigen` las variables de `obtenerVariablesSesionAgy`.
 */
export function construirEntornoSesionAgy(
  plataforma: NodeJS.Platform = process.platform,
  envOrigen: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const entorno: Record<string, string> = {};
  for (const clave of obtenerVariablesSesionAgy(plataforma)) {
    const valor = envOrigen[clave];
    if (valor !== undefined) {
      entorno[clave] = valor;
    }
  }
  return entorno;
}
