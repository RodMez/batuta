# ADR 036: Agente `scout` opcional y condensación determinista de contexto

- **Estado:** Aceptado (Hito 14 — Fase 2: Calidad)
- **Fecha:** 31 de diciembre de 2026
- **Relacionados:** 026 (`architect`), 033 (`motorSoloLectura`), §3.2 y §5 de `docs/diseno.md`.

## Contexto

La Fase 2 contempla el agente de solo lectura `scout` (explorar el repositorio antes de diseñar la spec) y la condensación de contexto basada en `alias.ventana` para evitar saturación en briefs, logs o historiales extensos.

## Decisión

1. **`motorCondensacion.ts` (puro):**
   - `estimarTokens` usa `ceil(utf8Bytes / 3.5)` (conservador para texto acentuado/UTF-8) y `necesitaCondensacion` aplica un margen adicional de `0.85` sobre `alias.ventana`.
   - `extraerInvariantes` fija primero líneas con requisitos `R-*`, `archivos permitidos`, `rutas prohibidas`, `allowlist`, `PROHIBIDO`, `solo lectura` y límites antes de condensar el cuerpo intermedio.
   - `construirResumenEventos` deduplica eventos consecutivos repetidos y conserva siempre el último evento de fallo/bloqueo.
2. **`scout` opcional y retrocompatible (`config.scout?: { habilitado: boolean }`, default ausente/`false`):**
   - Esquema `ScoutOutputSchema` (`tipoEsquemaSalida: "scout"`) + plantilla `prompts/scout.md`.
   - Cuando está habilitado, `ejecutarArchitectSpec` invoca `ejecutarScout` **antes** de `architect(spec)` con la misma guardia de solo lectura por huella (`motorSoloLectura.ts`), pausa `WAITING_QUOTA` en `INTAKE`, persistencia en `.batuta/runs/<runId>/scout.json` y condensación automática del brief si supera el umbral de la ventana de `scout`.

## Consecuencias

- Positivas: cero impacto en configuraciones y pruebas existentes (`scout.habilitado` por defecto `false`); la condensación nunca descarta invariantes de seguridad.
- Negativas: activar `scout` añade una llamada adicional antes de `architect(spec)`.
