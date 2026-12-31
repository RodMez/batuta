# Spec: Hito 12b — Política `"corregir"` automática en `REVIEW`

- **Estado:** Aprobada (revisada con Neon `neon_high` y aprobada por el usuario: Opción A `allowed_files`, default `al_agotar_rondas: "informar"`)
- **Fase:** 2 (Calidad)
- **Rama:** `hito/12b-politica-corregir` (desde `main` en `801c952`)
- **ADR:** `docs/decisiones/034-politica-corregir-review.md`
- **Base de referencia:** `docs/specs/hito-12-revisores.md`, `ADR 028`, `ADR 033` y smoke real en vivo con `agy 1.6.4`.

## 1. Objetivo

Permitir `revision.politica: "corregir"` para que, cuando los revisores independientes detecten hallazgos `critica` o `alta` (`veredictoConsolidado` en `"bloqueante"` o `"cambios_requeridos"`), Batuta ejecute automáticamente una corrección acotada (`REV-FIX-<N>`), re-valide gates (`subtarea` y `final`) y re-revise el diff acumulado con **guardas anti-bucle, anti-empeoramiento y preservación de `commitPreFix`**, sin mutar `plan.json` (preservando `H2`) ni cambiar `reducer.ts`, `EVENT_TYPES` ni `version_esquema`.

## 2. Fuera de alcance

- `OpenCodeRunner` y push/PR automático.
- Revisión en paralelo entre revisores.
- Edición de `docs/diseno.md` (solo con confirmación expresa del usuario).
- Re-ejecutar revisores parciales (por seguridad contra regresiones cruzadas, ronda `N+1` vuelve a correr todos los revisores aplicables).

## 3. Configuración retrocompatible (`config.ts`, `version_esquema: 1`)

```yaml
revision:
  habilitada: true
  revisores: [code-reviewer, security-reviewer, database-reviewer]
  patrones_bd: [...]
  politica: corregir            # "informar" (default) | "bloquear" | "corregir"
  max_correcciones: 1           # entero 1..3, default 1 (1 = rev 1 → REV-FIX-1 → gates → rev 2 → cierre)
  al_agotar_rondas: informar    # "informar" (default) | "bloquear"
```

Reglas:
- `informar` y `bloquear` conservan exactamente el comportamiento actual de Hito 12 (los campos nuevos tienen defaults seguros).
- Se usa **`max_correcciones`** (no `max_rondas`) para evitar ambigüedad sobre si incluye la ronda inicial de revisión.

## 4. Máquina de estados sin tocar `reducer.ts` ni `plan.json`

Todo el ciclo ocurre **antes** de emitir la única `revision_completada` definitiva:

```
CHECKPOINT (gates final)
  → revisión ronda N (`reports/revision-ronda-<N>.json`)
  ├─ si `veredicto === "aprobado"` → emite `revision_completada` (uso total de rondas 1..N) → REVIEW → FINALIZE → H3
  ├─ si `politica === "corregir"` y `correccionesRealizadas < max_correcciones` y hay hallazgos `critica|alta`:
  │    → calcula `allowed_files` seguro y guarda `progreso.correccionPendiente` (con `commitPreFix`)
  │    → sigue en `CHECKPOINT` (NO emite `revision_completada`)
  │    → `siguientePaso` devuelve `{ paso: "ejecutar-correccion" }`
  │    → `subtarea_iniciada` (`paso: "REV-FIX-N"`, válido desde `CHECKPOINT` en `reducer.ts`)
  │    → `IMPLEMENT → VERIFY (politica-diff + gates subtarea + politica-diff-post-gates) → CHECKPOINT`
  │    → re-ejecuta gates finales (clave invalidada por nuevo commit) → revisión ronda N+1
  └─ al agotar correcciones, sin archivos válidos, fallo de fix o regresión:
       → aplica `al_agotar_rondas` (`informar` → `revision_completada` → `REVIEW → H3`; `bloquear` solo si `veredicto === "bloqueante"` → `revision_completada` + `fallarEjecucion` sin revertir `commitPreFix`)
```

Estado persistido nuevo en `motor.json` (`motorTipos.ts`):
- `progreso.historialRevisiones?: ProgresoRevision[]` (conserva rondas previas con su uso/tokens/costo para sobrevivir caídas y sumar todo en `revision_completada`).
- `progreso.correccionesEjecutadas?: RegistroCorreccion[]` (`id`, `rondaOrigen`, `commitPreFix`, `commitResultado`, `estado: "aplicada" | "revertida" | "fallida" | "omitida"`, `motivo`).
- `progreso.correccionPendiente?: { subtarea: Subtask; rondaOrigen: number; commitPreFix: string; informeOrigen: string; feedback: string }`.
- `progreso.correccionSubtarea?: ProgresoSubtarea`.
- `progreso.esperaEntrada.correccionId?: string` (vincula `NEEDS_INPUT` explícitamente a `REV-FIX-<N>`).
- `progreso.revision.motivoDetencion?: "aprobado" | "max_correcciones" | "regresion" | "gates_fallidos" | "sin_archivos_validos"`.

## 5. `allowed_files`, sanitización y enforcement real

Para construir `allowed_files` de `REV-FIX-<N>`:
1. Parte de las rutas citadas en hallazgos `critica` y `alta` de la ronda `N`.
2. Cada ruta debe cumplir simultáneamente:
   - `esRutaRelativaSegura(ruta)`.
   - Pertenecer a `rutasDelDiff` acumulado (`commitBase → commitPreFix`).
   - No coincidir con `RUTAS_PROTEGIDAS_POR_DEFECTO` ni `config.rutas_prohibidas`.
   - No ser lockfile (`esLockfileExcluido`).
3. Si tras filtrar no queda ninguna ruta válida → no se lanza `REV-FIX-<N>`, se registra `motivoDetencion: "sin_archivos_validos"` + `advertencia`, y se aplica `al_agotar_rondas`.
4. **Enforcement real:** `REV-FIX-<N>` reutiliza el bucle de `motorSubtareas.ts` (`politica-diff`, gates `subtarea`, `politica-diff-post-gates`, detección de secretos, `maxLineasDiff`, `debugger`, escalado de modelo y `WAITING_QUOTA`).
5. **Sanitización de `feedback`:** se recortan `titulo`, `descripcion` y `sugerencia` por hallazgo (tope total `INFORME_FALLO_MAX_CHARS` o `4000` chars) para reducir riesgo de ruido o prompt injection desde salidas previas.

## 6. Presupuesto acotado, `NEEDS_CONTINUATION` y guarda anti-regresión

- **Presupuesto acotado de `REV-FIX-<N>`:**
  - `maxIntentosCorreccion = Math.min(config.limites.intentos_por_subtarea, 2)`.
  - `maxContinuacionesCorreccion = Math.min(config.limites.continuaciones_por_subtarea, 1)`.
  - Si `REV-FIX-<N>` falla gates/`politica-diff` o agota sus intentos/continuaciones: **no** falla toda la ejecución por sí solo; revierte el worktree a `commitPreFix`, registra `estado: "fallida"`, `motivoDetencion: "gates_fallidos"`, emite `advertencia` y aplica `al_agotar_rondas` sobre el estado verificado previo.
- **Guarda anti-empeoramiento (tras ronda `N+1`):**
  - Se compara la tupla `(conteos.critica, conteos.alta)` de ronda `N+1` contra ronda `N`.
  - Si `critica_{N+1} > critica_N` o (`critica_{N+1} === critica_N && alta_{N+1} > alta_N`): se revierte el worktree a `commitPreFix` (`git.volverACommit` + `progreso.worktree.ultimoCommit = commitPreFix`), se restaura `progreso.revision` a la ronda `N` (manteniendo la ronda `N+1` en `historialRevisiones` y `estado: "revertida"` en `correccionesEjecutadas`), se marca `motivoDetencion: "regresion"`, y se aplica `al_agotar_rondas`.
- **Re-revisión en ronda `N+1`:**
  - Se escribe `reports/revision-ronda-<N>.json` (ya sin hardcodear `1`).
  - Se re-ejecutan **todos** los revisores configurados (con `database-reviewer` reevaluado contra `patrones_bd` sobre el diff acumulado `commitBase → ultimoCommit`), evitando regresiones cruzadas entre dominios.
- **Contabilidad ante caída:** cada llamada individual ya persiste uso en `motor.json` (`progreso.usoPorRol`, `tokensAcumulados`, `usdAcumulado`). Al emitir la única `revision_completada` final se suma el uso de `historialRevisiones` + `progreso.revision` actual para que `state.json.presupuesto_acumulado_usd` cuadre con `summary.md`.
- **Trazabilidad en `summary.md` y `aprobacion-H3.md`:** `formatearSeccionRevision` añade la evolución por rondas (`Ronda 1 → REV-FIX-1 (aplicada|revertida|fallida) → Ronda 2`) y el `motivoDetencion` si no terminó en `aprobado`.

## 7. Plan de commits atómicos (< 300 líneas, TDD)

1. `docs(specs): aprobar spec de Hito 12b politica corregir`
2. `feat(core): añadir politica corregir, max_correcciones y al_agotar_rondas en RevisionConfigSchema`
3. `feat(core): añadir campos de correccion e historial en motorTipos y motorDecision`
4. `feat(core): parametrizar ejecucion de subtarea para soportar REV-FIX sin mutar plan.json`
5. `feat(core): implementar helpers puros de correccion, allowed_files seguro y guarda anti-regresion`
6. `feat(core): soportar rondas dinamicas revision-ronda-N e historial en motorRevision`
7. `feat(core): integrar bucle corregir y rollback a commitPreFix en motorResumen, motor y H3`
8. `docs(decisiones): registrar ADR 034 para politica corregir en REVIEW`

## 8. Decisiones rápidas a confirmar con el usuario

1. **`allowed_files` de `REV-FIX-<N>`:**
   - **Opción A (recomendada, fail-closed):** solo archivos presentes en el diff acumulado (`rutasDelDiff`), excluyendo rutas prohibidas y lockfiles.
   - **Opción B:** permitir además crear archivos de test nuevos (`*.test.ts`/`*.spec.ts`) dentro de carpetas del mismo paquete cuando un hallazgo lo pida.
2. **Al agotar correcciones / fallo de fix / regresión (`al_agotar_rondas`):**
   - Confirmar default **`"informar"`** (llega a `H3` con todo el historial y el mejor commit verificado).
