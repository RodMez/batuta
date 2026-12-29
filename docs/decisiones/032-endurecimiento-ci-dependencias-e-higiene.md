# ADR 032 — Endurecimiento de CI, actualización de dependencias e higiene (Auditoría P2, Lote 4)

- **Estado:** Aceptado (29 de diciembre de 2026)
- **Contexto:** Lote 4 de la auditoría P2 (`WP-29`, `WP-30`; hallazgos `C-43`, `C-45`).

## Contexto
La Fase 6 de la auditoría P2 identificó:
1. `.github/workflows/ci.yml` carecía de `permissions: contents: read`, `concurrency`, `timeout-minutes`, acciones fijadas por SHA, Dependabot y verificación `npm audit --omit=dev` (`C-43`).
2. `npm audit` reportaba `1` vulnerabilidad `high` en producción (`zod <4.6.6`, `GHSA-mrhx-c7xc-m3w5`) y `13` vulnerabilidades en desarrollo (`vitest 3.x`, `tinypool`, `vite`, `cross-spawn`, `@typescript-eslint/*`, `minimatch`, `semver`).
3. `.gitignore` contenía el typo `correciones.py`, y `cli/index.ts` y `abort.ts` carecían de pruebas dedicadas (`C-45`). Además, al escribir la prueba de `runCli(["node", "batuta"])` se detectó que Commander con `exitOverride()` lanzaba `(outputHelp)` y terminaba imprimiendo `Error de uso: (outputHelp)` en `stderr`.

## Decisión
1. Endurecer `.github/workflows/ci.yml` con `permissions: contents: read`, `concurrency` con `cancel-in-progress: true`, `timeout-minutes: 20`, acciones fijadas por SHA verificado (`actions/checkout@11d5960a326750d5838078e36cf38b85af677262` y `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020`, ambas `v4`) y paso `npm audit --omit=dev`.
2. Añadir `.github/dependabot.yml` con actualizaciones semanales para `npm` y `github-actions`.
3. Actualizar `vitest` a `^5.1.2` (compatible con Node `^22.12.0 || ^24.0.0 || >=26.0.0`) y ejecutar `npm audit fix`, resolviendo `zod` a `4.6.7`, `vite` a `8.4.6` y `cross-spawn` a `7.1.2` (`0` vulnerabilidades en producción y desarrollo).
4. Corregir `correciones.py` → `correcciones.py` en `.gitignore`.
5. Añadir `packages/cli/test/index.test.ts` y `packages/cli/test/abort.test.ts`, y emitir `program.helpInformation()` directamente en `stdout` con `process.exitCode = 2` cuando `runCli` recibe cero argumentos.

## Consecuencias
- `npm audit --omit=dev` y `npm audit` reportan `0 vulnerabilities`.
- El CI tiene permisos mínimos, cancelación de ejecuciones obsoletas, acciones inmutables por SHA y actualización automática vía Dependabot.
- La CLI sin argumentos muestra la ayuda limpia por `stdout` con código `2` sin error espurio de Commander.
- El borrado de ramas locales ya fusionadas queda reservado al usuario.
