# ADR 023: Salida persistida segura (redacción y truncado)

- **Estado:** Aceptado (WP-05 / C-04)
- **Fecha:** 23 de diciembre de 2026
- **Relacionados:** 014 (ejecutor de gates), 015 (política de diff), 021 (AntigravityRunner), 022 (revisión de seguridad)

## Contexto

`ofuscarSecretos` solo se aplicaba en los logs de los runners. Los resultados de `ejecutarGates` (incluidos `gates-*.json`, `events.jsonl`, `firmaFallo` e `informeFallo` que viaja al LLM), `preparacion.log` y `ejecucion_fallida.detalle` persistían salidas crudas sin límite de tamaño adicional ni redacción.

## Opciones consideradas

1. Redactar solo en cada consumidor (`events.jsonl`, `informeFallo`, `preparacion.log`): propenso a olvidos en futuros consumidores.
2. Redactar y truncar en la frontera (donde nace el resultado de proceso) y añadir una última barrera en `RunStore.agregar`: defensa en profundidad.

## Decisión

Se adopta la opción 2 mediante `salidaSegura.ts`:

- Toda salida de procesos que se persiste en disco o se reenvía al LLM pasa por `sanitizarSalidaPersistida(texto, { maxBytes: 20 * 1024 })`:
  1. Aplica `ofuscarSecretos` primero (para evitar que un corte deje medio token irreconocible).
  2. Trunca a 20 KiB conservando cabeza y cola con la marca `[... N bytes omitidos ...]`, respetando fronteras de caracteres UTF-8 multibyte (sin generar `\uFFFD`).
- `ejecutarGates` aplica la sanitización por defecto (`sanear: true`), limpiando de una vez informes, eventos, firmas y feedback hacia el LLM.
- `ejecutarPreparacion` sanea tanto `preparacion.log` como el detalle de `ejecucion_fallida`.
- `RunStore.agregar` aplica `sanitizarPayloadPersistido` como última barrera (sin mutar el objeto recibido).

### Casos borde multiplataforma

- **Separadores y letras de unidad (`\` vs `/`, `C:\...`):** la redacción opera sobre texto plano, independientemente del formato de ruta; las rutas Windows/POSIX no afectan el truncado UTF-8.
- **Symlinks y case-folding:** este ADR no sustituye la contención de archivos ni la normalización de rutas (cubiertas en WP-06 y WP-07 / ADR 024 y en WP-17).
- **Límite honesto:** la redacción por regex es **best-effort**, no una garantía absoluta frente a secretos con formatos arbitrarios, codificados en base64 o partidos entre líneas.

## Consecuencias

- Positivas: se cierran los vectores de fuga en gates, preparación, feedback al LLM y eventos; `events.jsonl` queda acotado en tamaño y sin caracteres UTF-8 rotos.
- Negativas: las salidas de gate muy extensas pierden la parte central en disco (se conservan principio y final).
