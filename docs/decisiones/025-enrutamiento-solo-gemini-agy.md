# ADR 025: Enrutamiento solo-Gemini en `agy 1.6.3` (Helium y Hydrogen)

- **Estado:** Aceptado (revisión con Neon `neon_high`)
- **Fecha:** 23 de diciembre de 2026
- **Relacionados:** 021 (AntigravityRunner), 022 (revisión de AntigravityRunner)

## Contexto

La verificación en vivo de `agy 1.6.3` mostró que el plan actual del usuario solo dispone de cuota para modelos Gemini, sin acceso a modelos de terceros (Claude/GPT) ni buckets `3p-5h` / `3p-weekly`:

- `agy models` expone únicamente 8 modelos en dos familias:
  - `gemini-helium-{low,medium,high,xhigh}`
  - `gemini-4-hydrogen-{low,medium,high,xhigh}`
- `agy -p /usage --output-format json` devuelve un único grupo `"Gemini Models"` (`gemini-weekly` y `gemini-5h`).
- Los modelos previos en `docs/ejemplos/batuta.antigravity.yaml` y `packages/core/test/antigravityIntegracionReal.test.ts` (`gemini-3.8-flash-*`, `claude-sonnet-4-6`, `claude-opus-4-6-thinking`, `gpt-oss-120b-medium`) ya no existen en `agy 1.6.3`, lo que hacía fallar el model-check fatal de `preflight`.

## Decisión

1. **Actualizar ejemplo y prueba de integración manual al catálogo vigente de `agy 1.6.3`:**
   - `scout` / `resumenes`: `gemini-helium-low`
   - `software-engineer`: baja `gemini-helium-medium`, media `gemini-4-hydrogen-medium`, alta `gemini-4-hydrogen-high`
   - `architect` / `debugger`: `gemini-4-hydrogen-high`
   - `revisores`: `gemini-helium-high` (cruce de familia respecto a `Hydrogen`)
   - En `antigravityIntegracionReal.test.ts`, usar `process.env.BATUTA_AGY_MODELO ?? "gemini-4-hydrogen-low"`.
2. **Mantener `cuotaManager.ts` estricto 2/2 sin cambios:**
   - Conserva el contrato fail-closed para los buckets `3p-5h` y `3p-weekly` si en el futuro vuelve a habilitarse cuota de terceros, sin acoplar el código a una limitación temporal del plan.
3. **Calidad y riesgo residual de revisión intra-proveedor:**
   - Cruzar familia (`Hydrogen` ↔ `Helium`) mitiga sesgos puntuales entre variantes, pero **no equivale a diversidad inter-proveedor** (persiste el riesgo de puntos ciegos compartidos dentro del ecosistema Gemini).
   - **Nota operativa:** los perfiles `Helium` vs `Hydrogen` no se basan en benchmarks públicos verificados dentro de `agy`; la guía oficial describe a *Gemini 4 Hydrogen* como disponible en todos los planes. Conviene contrastar consumo y calidad real entre ambos al ejecutar tareas reales y ajustar `batuta.yaml` según evidencia.

## Consecuencias

- Positivas: `docs/ejemplos/batuta.antigravity.yaml` vuelve a pasar el `preflight` contra `agy 1.6.3`; el test manual `RUN_REAL_AGY=1` es ejecutable sin editar código; no se debilita `cuotaManager.ts`.
- Negativas: mientras no haya cuota de terceros, la revisión cruzada es solo intra-proveedor; si cambia el catálogo de `agy`, deberá actualizarse `batuta.yaml` (detectado por `preflight`).
