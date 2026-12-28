import type { BatutaConfig } from "./config.js";

/** Marcador que sustituye valores literales de `entorno_gates` al persistir `config.json`. */
export const MARCADOR_ENTORNO_REDACTADO = "[REDACTADO]";

const REGEX_REF_ENV = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

/** Indica si un valor de `entorno_gates` es una referencia simbólica `${VAR}`. */
export function esReferenciaEntorno(valor: string): boolean {
  return REGEX_REF_ENV.test(valor);
}

/**
 * Redacta `entorno_gates` para persistencia en disco (`config.json`):
 * - Conserva referencias simbólicas `${VAR}` (no contienen secretos).
 * - Sustituye cualquier valor literal por `[REDACTADO]`.
 */
export function redactarEntornoGates(
  entorno: Readonly<Record<string, string>>,
): Record<string, string> {
  const resultado: Record<string, string> = {};
  for (const [clave, valor] of Object.entries(entorno)) {
    resultado[clave] = esReferenciaEntorno(valor)
      ? valor
      : MARCADOR_ENTORNO_REDACTADO;
  }
  return resultado;
}

/** Indica si algún valor de `entorno_gates` quedó redactado en disco. */
export function tieneValoresRedactados(
  entorno: Readonly<Record<string, string>>,
): boolean {
  return Object.values(entorno).some((v) => v === MARCADOR_ENTORNO_REDACTADO);
}

/** Devuelve una copia de la configuración segura para persistir en `config.json`. */
export function sanitizarConfigPersistida(config: BatutaConfig): BatutaConfig {
  return {
    ...config,
    entorno_gates: redactarEntornoGates(config.entorno_gates),
  };
}

/**
 * Resuelve referencias `${VAR}` de `entorno_gates` en memoria contra `envActual`.
 * Nunca imprime ni devuelve valores de `envActual` en la lista `faltantes`.
 */
export function resolverEntornoGates(
  entorno: Readonly<Record<string, string>>,
  envActual: Readonly<Record<string, string | undefined>> = process.env,
): { resuelto: Record<string, string>; faltantes: string[] } {
  const resuelto: Record<string, string> = {};
  const faltantes: string[] = [];

  for (const [clave, valor] of Object.entries(entorno)) {
    if (valor === MARCADOR_ENTORNO_REDACTADO) {
      faltantes.push(clave);
      continue;
    }
    const coincidencia = REGEX_REF_ENV.exec(valor);
    if (coincidencia) {
      const nombreVar = coincidencia[1]!;
      const real = envActual[nombreVar];
      if (real === undefined) {
        faltantes.push(nombreVar);
      } else {
        resuelto[clave] = real;
      }
      continue;
    }
    resuelto[clave] = valor;
  }

  return { resuelto, faltantes };
}
