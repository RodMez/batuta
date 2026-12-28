# ADR 027: Códigos de salida diferenciados en la CLI

- **Estado:** Aceptado (WP-15 / C-20)
- **Fecha:** 28 de diciembre de 2026
- **Relacionados:** 020 (CLI delgada), 021 (AntigravityRunner), 023 (salida persistida segura)

## Contexto

Los manejadores de la CLI (`run`, `status`, `approve`, `answer`, `resume`, `abort`, `doctor`) y el `catch` global de `index.ts` devolvían `CODIGO_USO` (`2`) para cualquier excepción. Los scripts de automatización no podían distinguir un error de argumentos de un estado/registro corrupto ni de un fallo interno inesperado.

Además, `CODIGO_FALLIDA = 1` ya representaba una ejecución terminada en `FAILED`.

## Decisión

1. **Conservar los códigos existentes:** `0` (`DONE` o abortada), `1` (ejecución fallida), `2` (error de uso o precondición), `10` (aprobación humana), `11` (`NEEDS_INPUT`) y `12` (`WAITING_QUOTA`).
2. **Añadir dos códigos diferenciados (D4):**
   - `3` (`CODIGO_ESTADO_CORRUPTO`): estado, registro o configuración corruptos (`SyntaxError` al parsear JSON, `Transición imposible`, errores de esquema/registro/evento/checkpoint/bloqueo).
   - `4` (`CODIGO_INTERNO`): fallo interno inesperado no clasificado como uso ni corrupción.
3. **Clasificador único:** `clasificarCodigoError` y `ErrorUsoCLI` en `packages/cli/src/salida.ts` centralizan la traducción en todos los manejadores y en el `catch` superior de `index.ts`.
4. **Compatibilidad de preflight:** `doctor` y `run` siguen devolviendo `2` cuando falla el preflight (incluyendo configuración faltante o inválida detectada por `ejecutarChequeos`).

## Consecuencias

- Positivas: los scripts externos pueden reaccionar distinto ante mal uso (`2`), corrupción (`3`) y bugs inesperados (`4`); la ayuda (`--help`) y `README.md` documentan la tabla completa.
- Negativas: la clasificación basada en patrones de mensaje es un puente pragmático; a futuro convendrá introducir subclases tipadas en `@batuta/core` para errores de corrupción.
