# ADR 038: Adaptador `OpenCodeRunner` (`opencode v2.3.0`)

- **Estado:** Aceptado (Hito 16 — Fase 2: Calidad)
- **Fecha:** 31 de diciembre de 2026
- **Relacionados:** 017 (`ClaudeCodeRunner`), 021 (`AntigravityRunner`), §5 de `docs/diseno.md`.

## Contexto

La Fase 2 contempla un segundo adaptador headless (`OpenCodeRunner`). Al inspeccionar localmente `opencode v2.3.0` (`opencode run --help` y `opencode.cmd`), se verificó que:
- Los flags reales son `run --standalone --archived --format json --model <m> --agent <rol> [--auto] -- <prompt>`.
- **No** ofrece `--json-schema`, `--max-budget-usd` ni `--max-steps`.
- En Windows, `opencode.cmd` invoca internamente `node_modules\@opencode\cli\bin\opencode.exe`.

## Decisión

1. **Resolución segura en Windows (`resolverEjecutableOpenCode`):** busca el ejecutable nativo `opencode.exe` en `%APPDATA%\npm\node_modules\@opencode\cli\bin\` (o junto al `.cmd`/`.ps1` indicado) y rechaza ejecutar wrappers `.cmd`/`.ps1` con `shell: false` (prevención de `EINVAL` y CVE-2024-27980 en Node 22+).
2. **Construcción pura y permisos (`construirInvocacionOpenCode`):** `--auto` solo se añade cuando `!permisos.soloLectura`; la barrera fuerte de solo lectura y `allowed_files` sigue siendo la guardia por huella (`motorSoloLectura.ts`) y `politica-diff` fuera del runner.
3. **Validación, reintento y seguridad:** `parsearSalidaOpenCode` procesa JSON/JSONL, extrae el último JSON válido y lo valida con Zod (`validarSalidaSegunTipo`), con 1 reintento por `salida_invalida` acumulando uso, `ofuscarSecretos` en logs, timeout de árbol y `variables_modelo` obligatorio cuando hay `config`.
4. **Preflight y CLI:** `verificarPreflightOpenCode` y conexión real en `contexto.ts` y `preflight.ts`.

## Consecuencias

- Positivas: soporte real para `opencode v2.3.0` en Windows y Linux sin depender de `shell: true` ni nuevas dependencias.
- Negativas / límite conocido: la ejecución con un proveedor/credencial real contra `opencode` no se verificó en este hito (solo pruebas unitarias deterministas sin red).
