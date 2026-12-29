# Spec: Hito 12 — Revisores independientes en `REVIEW`

- **Estado:** Aprobada (ajustada tras revisión de Neon `neon_high` y confirmación del usuario)
- **Fase:** 2 (Calidad)
- **Rama:** `hito/12-revisores` (desde `main` en `ebb0d49`)
- **ADR:** `docs/decisiones/033-revisores-independientes-review.md`
- **Base de referencia:** `docs/diseno.md` (§4, §5, §13, §14) y ADRs `011`, `021`, `025`, `026`, `028`.

## 1. Objetivo

Sustituir el cierre vacío de revisión en `CHECKPOINT → REVIEW` por revisores independientes de **solo lectura** (`code-reviewer`, `security-reviewer`, `database-reviewer`), reutilizando la infraestructura existente (`CapacidadesRunner`, `.batuta/contexto/`, guardia de solo lectura por huella de diff, `CuotaManager`/`WAITING_QUOTA`, contabilidad por rol y `RunStore`), sin romper configuraciones ni pruebas existentes.

## 2. Fuera de alcance

- `OpenCodeRunner` y unificación del mensaje `"no soportado en este hito"` de `opencode`.
- Política automática `"corregir"` (pospuesta a **Hito 12b** tras evidencia real en CuotaMoto).
- Push automático / creación real de PR (`pr_creada` sigue `{ omitida: true }`).
- Edición de `docs/diseno.md` (solo con confirmación expresa del usuario).
- Revisión en paralelo entre revisores (corren en serie para cuidar cuota y reanudación).

## 3. Configuración en `batuta.yaml` (retrocompatible)

Campo opcional `revision` en `BatutaConfigSchema` (`version_esquema: 1`, sin cambios de versión ni `max_rondas` sobrante):

```yaml
revision:
  habilitada: false             # false por defecto si se omite `revision` o `habilitada`
  revisores:                    # subconjunto no vacío y sin duplicados de los 3 roles
    - code-reviewer
    - security-reviewer
    - database-reviewer
  patrones_bd:                  # patrones con la semántica de coincideRutaProhibida (diffPolicy.ts)
    - drizzle/
    - migrations/
    - prisma/
    - sql/
    - "*.sql"
    - schema.ts
    - schema.js
    - schema.prisma
  politica: informar            # "informar" (default) | "bloquear"
```

Reglas:
- Si `config.revision` no existe o `habilitada === false`: se omite la revisión y se emite `revision_completada` con `{ omitida: true, motivo: "revisores automáticos deshabilitados en configuración" }`.
- `revisores` rechaza roles duplicados en `superRefine` (mismo criterio que nombres repetidos en `gates`).
- `database-reviewer` **solo se ejecuta** si al menos una ruta relativa normalizada (sin absolutas ni `..`, excluyendo `.batuta/contexto/`) del diff acumulado (`commitBase` → `ultimoCommit`) coincide con `patrones_bd` usando `coincideRutaProhibida`. Si no coincide, se persiste `{ rol: "database-reviewer", estado: "omitido", motivo: "sin cambios de BD en el diff" }` sin llamar al runner.
- `seleccionModelo.ts` ya resuelve los 3 roles con `config.modelos.revisores`.
- `preflight.ts`: si `revision?.habilitada === true` y el modelo efectivo de `modelos.revisores` coincide con `software-engineer.media` o `software-engineer.alta`, emite un **aviso** no bloqueante recordando la recomendación de modelo independiente (§3.4 / `ADR 025`).

## 4. Contrato estructurado Zod (`agentContract.ts`)

Se añade `"reviewer"` a `TIPO_ESQUEMA_SALIDA_VALUES` y se exponen `REVIEWER_ROLES`, `ReviewerRoleSchema`, `REVIEW_VERDICTS`, `ReviewVerdictSchema`, `FINDING_SEVERITIES`, `FindingSeveritySchema`, `ReviewFindingSchema`, `ReviewerOutputSchema`, `ReviewerOutputJsonSchema` y `parseReviewerOutput`, sin modificar `AgentOutputSchema` ni los esquemas de `architect`.

Campos de `ReviewerOutputSchema` (`strictObject`):
- `veredicto`: `"aprobado" | "cambios_requeridos" | "bloqueante"`
- `resumen`: `string` no vacío
- `hallazgos`: array (default `[]`) de `strictObject`:
  - `severidad`: `"critica" | "alta" | "media" | "baja" | "info"`
  - `archivo`: `string` no vacío
  - `linea`: entero positivo opcional
  - `titulo`: `string` no vacío
  - `descripcion`: `string` no vacío
  - `sugerencia`: `string` opcional

Validación `superRefine`:
- Rechaza `veredicto: "aprobado"` si hay hallazgos `"critica"` o `"alta"`.
- Rechaza `veredicto: "bloqueante"` si `hallazgos` está vacío.

Exportación JSON Schema (Zod v4):
- Se verifica en test que `z.toJSONSchema(ReviewerOutputSchema)` funcione sin lanzar; si alguna restricción runtime no es representable en JSON Schema, se mantiene `ReviewerOutputSchema` para validación runtime estricta y la regla determinista en funciones puras.

Funciones puras (ADR 011, cero confianza en autoinformes):
- `calcularVeredictoEfectivo(salida)`: si hay algún hallazgo `"critica"` → `"bloqueante"`; si hay algún hallazgo `"alta"` y no era `"bloqueante"` → `"cambios_requeridos"`; en otro caso conserva `salida.veredicto`.
- `consolidarVeredictoRonda(resultados)`: toma el más grave entre los revisores completados (`bloqueante > cambios_requeridos > aprobado`). Si todos fueron omitidos → `"aprobado"`.

`agentRunner.ts` extiende `obtenerJsonSchemaSalida` y `validarSalidaSegunTipo` para `"reviewer"`.

## 5. Diff acumulado, truncado UTF-8 y plantillas

### 5.1 Obtención segura del diff (`ModuloGit`)
- Se añade `obtenerDiff?(rutaWorktree: string, opciones?: OpcionesObtenerDiff): Promise<string>` (opcional para compatibilidad con mocks existentes).
- `ModuloGitReal.obtenerDiff`:
  - Valida que `commitBase` no esté vacío, no empiece por `-` y se resuelva con `git rev-parse --verify "${commitBase}^{commit}"` (obteniendo el SHA completo).
  - Ejecuta `git -c core.quotepath=false diff -U<N> --no-color -M --end-of-options <shaBase> HEAD -- . :(exclude)package-lock.json :(exclude)pnpm-lock.yaml :(exclude)yarn.lock :(exclude)bun.lock :(exclude)bun.lockb :(exclude)Cargo.lock` sin shell y con `limiteSalidaBytes: 4 * 1024 * 1024` (4 MiB).
  - Si no hay lockfiles o un mock no implementa `obtenerDiff`, el motor construye un resumen determinista desde `listarCambios`.
- Normalización y truncado (`truncarDiffUtf8`):
  - Normaliza finales de línea a LF (`\n`).
  - Ofusca secretos conocidos con `ofuscarSecretos` antes de persistir `diff.patch` o incrustar el diff en prompt largo (las plantillas de `security-reviewer` aclaran que `[REDACTADO]` representa un valor ocultado por seguridad y debe priorizarse detección estructural).
  - Trunca **por límite de línea** sin partir caracteres UTF-8 multibyte, con tope `200 * 1024` bytes (`200 KiB`), añadiendo el footer `\n[TRUNCADO: el diff supera 200 KiB; inspecciona los archivos listados en solo lectura]\n`.

### 5.2 Plantillas largas y cortas (`agy`)
Nuevas plantillas en `packages/core/prompts/`:
- `code-reviewer.md`: calidad, adherencia a `spec.md`, casos borde, pruebas y mantenibilidad.
- `security-reviewer.md`: inyección, validación, traversal/rutas, permisos, fugas de datos y nota sobre `[REDACTADO]`.
- `database-reviewer.md`: migraciones, índices, transacciones, integridad referencial, compatibilidad y consultas N+1.

- Prompt largo (`construirPromptRevisor` en `motorPrompts.ts`): para runners sin `contextoEnArchivos`.
- Prompt corto (`construirPromptCortoRevisorAgy` en `motorPrompts.ts`): `< 500` chars típicos usando rutas relativas POSIX `.batuta/contexto/...` (siempre `<= LIMITE_LONGITUD_PROMPT_AGY = 4000`), escrito por `escribirContextoRevisorEnWorktree` en `motorContexto.ts` (reutilizando `asegurarDirectorioContextoSeguro`, `escribirArchivoSeguro` y `asegurarExclusionBatuta`):
  - `.batuta/contexto/spec.md`
  - `.batuta/contexto/diff.patch` (UTF-8 sin BOM, LF)
  - `.batuta/contexto/archivos-modificados.txt` (rutas POSIX, marcando lockfiles excluidos del patch)
  - `.batuta/contexto/AGENTS.md` (opcional, borrado si no aplica)
  - `.batuta/contexto/feedback.md` (opcional, solo en reintento por `salida_invalida`; borrado si no aplica)
  - Borra `brief.md` y `plan.json` obsoletos de fases previas.

## 6. Flujo, bloqueo idempotente e informes

Ciclo: `CHECKPOINT` (gates finales + revisión + `summary.md` + `revision_completada`) → `REVIEW` (`pr_creada` omitida, o bloqueo pendiente si murió justo tras `revision_completada`) → `FINALIZE` → `[H3]` → `DONE`.

1. **Caché segura de gates finales:** `progreso.revision.gatesFinalesClave` combina `ultimoCommit` + SHA-256 truncado de `seleccionarGatesPorFase(config.gates, "final")` (evita repetir gates finales al reanudar tras cuota, pero los invalida si cambió el commit o la configuración de gates).
2. **Separación `CHECKPOINT` vs `REVIEW` y bloqueo a prueba de caídas:**
   - Al completar todos los revisores aplicables de la ronda 1: se escribe `reports/revision-ronda-1.json`, se marca `progreso.revision.rondaCompletada = true` con `veredictoConsolidado` y `summary.md`, y se guarda `motor.json` **antes** de emitir `revision_completada` (con el uso/costo acumulado de la ronda).
   - Si `politica === "bloquear" && veredictoConsolidado === "bloqueante"`: se encadena inmediatamente `fallarEjecucion(..., { revertirWorktree: false })` → `FAILED` (preservando commits del worktree).
   - En la rama `estado.estado === "REVIEW"`: si `config.revision?.politica === "bloquear" && progreso.revision?.veredictoConsolidado === "bloqueante"`, se completa el `fallarEjecucion` pendiente sin emitir `pr_creada` ni repetir revisores.
3. **Informes:**
   - `.batuta/runs/<run_id>/reports/revision-ronda-1.json` (rutas POSIX, por revisor: `rol`, `estado`, `motivo`, `modelo`, `veredictoDeclarado`, `veredictoEfectivo`, `resumen`, `hallazgos`, `tokensEntrada`, `tokensSalida`, `usd`, `duracionMs`, `intentos`, `rutaLog`).
   - `summary.md`: sección `## Revisión independiente`.
   - `aprobacion-H3.md`: veredicto consolidado, conteos por severidad y resumen de hallazgos `critica`/`alta` con referencia a `summary.md` y `reports/revision-ronda-1.json`.
4. **Reintento único por `salida_invalida` y contabilidad:**
   - 1 reintento inyectando el error exacto de Zod en `feedback` (mismo patrón que `architect` en `emitir-plan`).
   - **El uso y costo del primer intento inválido se acumulan** en `progreso.usoPorRol[rol]`, `tokensAcumulados`, `usdAcumulado` y en el payload de `revision_completada` (no se descartan al reintentar).
   - Cualquier otro fallo (`timeout`, `error_proceso`, `error_herramienta`, `turnos_agotados`, `presupuesto_agotado`) o segundo `salida_invalida` ⇒ fail-closed con `fallarEjecucion(..., { revertirWorktree: false })`.

## 7. Guardia de solo lectura, cuota, costos y reanudación

- Helper compartido `packages/core/src/motorSoloLectura.ts` con `filtrarCambiosReales` y `huellaCambios`, reutilizado por `motorArchitect.ts` y `motorRevision.ts`.
- Antes y después de cada llamada a revisor (incluso cuando `exito === false`), si cambia la huella fuera de `.batuta/contexto/`, se ejecuta `volverACommit(worktreeRuta, ultimoCommit)` y se falla cerrado.
- `comprobarLimites` antes y después de cada revisor; `usd_por_agente` por llamada cuando hay precios; cubeta `REV-R1-<rol>`.
- `reducer.ts`: añadir `aplicarUsoOpcional(base, evento)` en el caso `revision_completada` (sin nuevos `EVENT_TYPES`, `version_esquema: 1`).
- `WAITING_QUOTA`: ante `cuota_agotada` o `cuota_no_disponible`, no se registra uso del intento pausado, se preservan en `progreso.revision` los resultados ya completados/omitidos, `retomarEn: "CHECKPOINT"`, y se emiten `ejecucion_pausada_por_cuota` + `advertencia` + aviso `pausa_cuota`.

## 8. Plan de commits atómicos (< 300 líneas, TDD)

1. `docs(specs): aprobar spec de Hito 12 revisores independientes`
2. `feat(core): definir esquema ReviewerOutput y tipoEsquemaSalida reviewer`
3. `feat(core): añadir RevisionConfigSchema retrocompatible y aviso en preflight`
4. `feat(core): añadir obtenerDiff seguro en ModuloGit`
5. `feat(core): añadir plantillas, prompts y contexto de revisores`
6. `refactor(core): extraer guardia de solo lectura compartida desde motorArchitect`
7. `feat(core): implementar motorRevision con cuotas, reanudación e informes`
8. `feat(core): integrar revisores en CHECKPOINT→REVIEW, summary, H3 y reducer`
9. `docs(decisiones): registrar ADR 033 para revisores independientes en REVIEW`
