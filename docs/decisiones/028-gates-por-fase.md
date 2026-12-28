# ADR 028 — Gates por fase (`subtarea`, `final`, `ambas`), observabilidad y seguridad de `entorno_gates`

- **Estado:** Aceptado (28 de diciembre de 2026)
- **Contexto:** Piloto real Hito 9 en CuotaMoto (`docs/evidencias/hito-09-piloto-cuotamoto.md`, `RUN-2026-12-28-001` y `RUN-2026-12-28-002`).

## Contexto
En `RUN-2026-12-28-002`, `test:coverage` (~115 s, 31 archivos en serie por `fileParallelism: false`) y `next build --webpack` (~65–96 s) se repitieron en las 3 subtareas (`686,5 s` de `16,7 min` totales, `68,5 %`). Además, el piloto expuso tres mejoras acotadas:
1. `motivoFallo` recortaba el diagnóstico del agente a `300` caracteres en `motorSubtareas.ts` (perdiendo la causa raíz `next-env.d.ts` en `RUN-001`).
2. `politica-diff-post-gates` solo emitía evento `gate_ejecutado` en fallo, no al pasar.
3. `.batuta/runs/<run_id>/config.json` persistía `entorno_gates` en texto plano.
4. El `architect` partió un único archivo nuevo de `178` líneas en 3 subtareas, triplicando llamadas base y gates.

## Opciones consideradas
- **Valor por defecto de `gate.fase` omitida:**
  - *`"ambas"`*: habría duplicado la ejecución de todos los gates en `batuta.yaml` existentes (p. ej. doble `next build` en la última subtarea).
  - *`"subtarea"` (elegida)*: mantiene 1:1 el comportamiento histórico sin duplicar gates en configuraciones previas, y permite mover explícitamente los gates pesados a `"final"` (o ejecutar en `"ambas"`).
- **Fallo de un gate `final` en `CHECKPOINT` antes de `H3`:**
  - *Reabrir subtareas / `debugger` automático sobre múltiples commits*: alto riesgo de diff difuso y gasto de cuota.
  - *Pedir `H3` con build rojo*: confunde cierre limpio con fallo técnico.
  - *Fallo directo a `FAILED` sin revertir el lote (elegida)*: preserva los commits acumulados en el worktree para inspección o `cherry-pick` y reporta informe completo + commits.
- **Persistencia de `entorno_gates`:**
  - Conservar referencias simbólicas `${VAR}` en `config.json` y redactar cualquier literal como `[REDACTADO]`, recuperando literales legacy solo en memoria desde `configOrigen` tras validar su SHA-256.

## Decisión
1. Añadir `fase?: "subtarea" | "final" | "ambas"` en `GateSchema` (`version_esquema: 1`), con `omitida => "subtarea"`, selector puro `seleccionarGatesPorFase` y aviso `sin_gates_subtarea` si todos son `"final"`.
2. Ejecutar gates `"final"` / `"ambas"` en `CHECKPOINT` (emitiendo `gate_ejecutado` con `paso: "FINAL"`, permitido en el reductor solo con ese `paso`), guardando `reports/gates-final.json`, revalidando `politica-diff-post-gates` (cero cambios residuales) y fallando sin revertir el worktree ante error.
3. Quitar `.slice(0, 300)` en `motivoFallo` (ya acotado a `INFORME_FALLO_MAX_CHARS = 2000`) y emitir `gate_ejecutado` para `politica-diff-post-gates` también al pasar.
4. Redactar literales de `entorno_gates` en `config.json`, resolver `${VAR}` desde `process.env` y validar SHA-256 de `configOrigen` si se relee un `batuta.yaml` con literales.
5. Instruir al `architect` para no sobre-particionar archivos pequeños (`< ~300` líneas) y emitir advertencia no bloqueante `plan_sobreparticionado` antes de `H2`.

## Consecuencias
- Retrocompatible con todos los `batuta.yaml` existentes.
- En CuotaMoto, `lint` y `tipos` corren por subtarea (`~30 s`), mientras `cobertura` y `build` corren una sola vez antes de `H3`.
- Ningún secreto literal en `entorno_gates` queda persistido en `.batuta/runs/<run_id>/config.json`.
- Pendiente de trasladar a `docs/diseno.md` cuando se actualice la especificación principal.
