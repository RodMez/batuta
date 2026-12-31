# ADR 034: Política `"corregir"` automática en `REVIEW` (Hito 12b)

- **Estado:** Aceptado (Hito 12b — spec revisada con Neon `neon_high` y aprobada por el usuario)
- **Fecha:** 31 de diciembre de 2026
- **Relacionados:** 011 (cero confianza en autoinformes), 024 (política de diff), 028 (gates por fase), 033 (revisores independientes), spec `docs/specs/hito-12b-politica-corregir.md`.

## Contexto

El smoke real en vivo de Hito 12 con `agy 1.6.4` (`gemini-helium-high`) detectó el 100 % de los defectos deliberados en `src/auth.ts`, `src/billing.ts` y `migrations/001_init.sql` sin alucinaciones ni reintentos de esquema Zod (~25k tokens/revisor). Con esa evidencia, se incorpora la política `"corregir"` para cerrar el ciclo de calidad con guardas estrictas anti-bucle y anti-regresión.

## Opciones consideradas

1. **Dónde ejecutar `REV-FIX-<N>`:**
   - Mutar `plan.json`: descartado porque invalida el hash de `H2` en `revisarHashes()`.
   - Añadir transición `REVIEW → CHECKPOINT` en `reducer.ts`: innecesario si la corrección se encadena dentro de `CHECKPOINT` antes de emitir la única `revision_completada` final (`subtarea_iniciada` ya es válida desde `CHECKPOINT`).
2. **Revisores en ronda `N+1`:**
   - Re-ejecutar **todos** los revisores aplicables (con `database-reviewer` reevaluado sobre el diff acumulado) en lugar de solo los roles fallidos, para evitar regresiones cruzadas entre dominios.
3. **`allowed_files` de `REV-FIX-<N>`:**
   - Opción A (elegida): intersección fail-closed de rutas en hallazgos `critica`/`alta` con el diff acumulado (`commitBase → commitPreFix`), excluyendo rutas prohibidas y lockfiles.

## Decisión

1. **Configuración retrocompatible (`batuta.yaml`, `version_esquema: 1`):** `revision.politica` añade `"corregir"`, `max_correcciones` (`1..3`, default `1`) y `al_agotar_rondas` (`"informar" | "bloquear"`, default `"informar"`).
2. **Subtarea sintética en `motor.json`:** `correccionPendiente`, `correccionSubtarea`, `historialRevisiones` y `correccionesEjecutadas` mantienen `plan.json`, `H2`, `reducer.ts`, `EVENT_TYPES` y `version_esquema` intactos. `esperaEntrada.correccionId` vincula `NEEDS_INPUT` explícitamente a `REV-FIX-<N>`.
3. **Presupuesto y fallo limpio de `REV-FIX-<N>`:** reutiliza el bucle de `motorSubtareas.ts` con `maxIntentos = min(intentos_por_subtarea, 2)` y `maxContinuaciones = min(continuaciones_por_subtarea, 1)`. Si falla o agota intentos, revierte al `commitPreFix`, restaura la ronda archivada con `motivoDetencion: "gates_fallidos"`, vuelve a `CHECKPOINT` y aplica `al_agotar_rondas`.
4. **Guarda anti-empeoramiento:** si en ronda `N+1` aumenta `critica` o (con igual `critica`) aumenta `alta`, revierte `worktree.ultimoCommit` a `commitPreFix`, marca `REV-FIX-<N>` como `"revertida"`, sustituye `previa` por la ronda revertida en `historialRevisiones` (conservando su uso sin doble conteo) y aplica `al_agotar_rondas` con la mejor ronda verificada.
5. **Contabilidad consolidada:** `sumarUsoHistorialRevision` suma todas las rondas (incluidas las revertidas) en la única `revision_completada` final para que `state.json.presupuesto_acumulado_usd` cuadre con `summary.md`.

## Consecuencias

- Positivas: automatiza correcciones de hallazgos `critica`/`alta` con rollback seguro ante fallos o regresiones, sin romper `H2` ni la máquina de estados del MVP.
- Negativas: cada corrección añade hasta 1–2 llamadas de implementación, gates y una ronda completa de revisión (~75k tokens extra para 3 revisores en `agy`).
