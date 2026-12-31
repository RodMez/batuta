# ADR 039: Evaluación de `opusplan` y subagentes con modelo propio

- **Estado:** Aceptado (cierre documental de Fase 2)
- **Fecha:** 31 de diciembre de 2026
- **Relacionados:** 025 (enrutamiento solo-Gemini en `agy`), 026 (`architect`), 033 (`REVIEW`), 036 (`scout`), 038 (`OpenCodeRunner`), §3.4 y §13 de `docs/diseno.md`.

## Contexto

La Fase 2 incluye evaluar `opusplan` y subagentes con modelo propio internos de Claude Code como posible optimización frente al enrutamiento explícito por rol y complejidad de Batuta.

## Análisis con evidencia actual del proyecto

1. **Portabilidad entre adaptadores:** Batuta soporta tres runners (`antigravity`, `claude-code`, `opencode`). El enrutamiento por rol (`scout`, `architect`, `software-engineer` por complejidad, `debugger`, `revisores`) ya funciona de forma uniforme en los tres adaptadores y queda auditado evento a evento en `events.jsonl` y `state.json`.
2. **Entorno activo actual (`ADR 025`):** la ejecución real de producción y los pilotos (Hitos 9–12b) corren sobre `agy 1.6.4` solo-Gemini (`gemini-4-hydrogen-*` y `gemini-helium-*`), donde los mecanismos internos de Claude Code (`opusplan`, subagentes con modelo propio) no existen.
3. **Observabilidad y límites:** los subagentes internos opacos de una CLI dificultan aplicar la guardia real de solo lectura por huella (`motorSoloLectura.ts`), `politica-diff`, el conteo independiente de tokens/costo por rol y la pausa granular `WAITING_QUOTA` en cada llamada.

## Decisión

**Aplazar** la adopción de `opusplan` y subagentes internos con modelo propio. Mantener el enrutamiento explícito de Batuta como única estrategia de modelos hasta contar con ejecuciones reales sostenidas sobre `ClaudeCodeRunner` (con métricas comparables de costo, latencia y tasa de éxito) que justifiquen evaluar una optimización específica de ese adaptador.

## Consecuencias

- Positivas: arquitectura simple, auditable, portable entre `antigravity`, `claude-code` y `opencode`, y sin perder las guardas de solo lectura ni la contabilidad por rol.
- Negativas: no aprovecha posibles ahorros automáticos propios de Claude Code si en el futuro ese runner pasa a ser el principal.
