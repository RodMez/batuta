# ADR 026: Contrato del agente `architect` y flujo `batuta run brief.md`

- **Estado:** Aceptado (Hito 8 — plan aprobado con Neon `neon_high`)
- **Fecha:** 23 de diciembre de 2026
- **Relacionados:** 002 (Zod), 005 (roles), 011 (cero confianza en autoinformes), 019 (motor de flujo), 020 (CLI delgada), 021 (AntigravityRunner), 024 (política de diff), 025 (enrutamiento solo-Gemini)

## Contexto

Hasta ahora `batuta run` exigía `--spec <spec.md>` y `--plan <plan.json>` escritos a mano; los pasos `emitir-spec` y `emitir-plan` en `motor.ts` solo emitían los eventos sin invocar al agente `architect`. Además, `AgentOutputSchema` es un `strictObject` sin campos para devolver `spec.md` ni `plan.json` en solo lectura.

## Decisión

1. **Esquemas dedicados sin romper `AgentOutputSchema`:**
   - Se añaden `ArchitectSpecOutputSchema` (`status`, `summary`, `spec_markdown`, `open_questions`, `blocking_question`) y `ArchitectPlanOutputSchema` (`status`, `summary`, `plan`, `blocking_question`), manteniendo intacto `AgentOutputSchema` para `software-engineer` y `debugger`.
   - `AgentCallContext` añade `tipoEsquemaSalida?: "default" | "architect_spec" | "architect_plan"` y `AgentRunResult` añade `structuredOutput?: unknown`.
2. **Dos llamadas separadas (`INTAKE → H1 → SPEC → H2`):**
   - `batuta run brief.md` guarda el brief canónico en `.batuta/runs/<runId>/brief.md`, pide `H0` sin leer `spec.md` ni `plan.json` y deja `progreso.subtareas = []` hasta que `plan.json` sea válido.
   - `emitir-spec` (tras `H0`) invoca a `architect` con `architect_spec`; Batuta escribe `.batuta/runs/<runId>/spec.md`, calcula `specHash` y emite `spec_creada`.
   - `emitir-plan` (tras `H1`) invoca a `architect` con `architect_plan` usando la spec aprobada; valida con `parsePlan` (incluyendo `SubtaskSchema.id` y `archivos.min(1)`), permite **1 reintento** inyectando el error exacto de Zod en feedback, escribe `.batuta/runs/<runId>/plan.json`, calcula `planHash`, puebla `progreso.subtareas` y emite `plan_creado`.
3. **`NEEDS_INPUT` y `WAITING_QUOTA` en fases previas a `IMPLEMENT`:**
   - Se conserva `retomarEn` (`"INTAKE"` o `"SPEC"`) tanto en `pausaCuota` como en `esperaEntrada`, de modo que `batuta answer` y `batuta resume` retoman el paso correcto.
4. **Guardia de solo lectura real para `architect`:**
   - Antes y después de cada llamada a `architect` (incluso bajo `agy --sandbox`), Batuta consulta `listarCambios`. Si el worktree cambió fuera de `.batuta/contexto/`, se descarta la salida, se revierte el worktree con `volverACommit` y el paso falla cerrado.
5. **Compatibilidad:**
   - `--spec` + `--plan` siguen funcionando exactamente igual; combinar `brief` posicional con `--spec` o `--plan` se rechaza con código de uso.

## Consecuencias

- Positivas: `batuta run brief.md` cumple la sección 4 y 5 del diseño sin que el agente escriba archivos en disco ni rompa los contratos existentes.
- Negativas: añade una fase previa de 2 llamadas de `architect` (y hasta 1 reintento de `plan`), que consume cuota adicional (~13k–25k tokens base por llamada en `agy`).
