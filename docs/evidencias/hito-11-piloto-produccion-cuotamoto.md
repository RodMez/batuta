# Evidencia — Piloto de producción multi-archivo (`brief-04`, `RUN-2026-12-29-002`)

- **Fecha:** 29 de diciembre de 2026 (UTC) / 28 de diciembre de 2026 (local −05:00)
- **Batuta:** `main` en `b04065f`; rama de trabajo `hito/11-brief-04-cuotamoto` (`c05d72c`)
- **Repositorio objetivo:** `CuotaMoto` (`main` intacto en `32a512b`, árbol limpio)
- **Brief y configuración:** `examples/real/cuotamoto/brief-04-audit-filtros.md` y `examples/real/cuotamoto/batuta.yaml`
- **Entorno:** Windows · PowerShell 5.1 · Node `v24.15.0` / npm `11.12.1` (`EBADENGINE` frente a `22.x` / `10.x`) · `agy 1.6.3` (solo-Gemini)

## 1. Resultado general

- **Estado final / exit code CLI:** **`DONE`** (`BATUTA_EXIT_CODE=0`); pausas `H0`, `H1`, `H2`, `H3` en `10`.
- **Preparación (`npm ci --ignore-scripts` + `npx --no-install next typegen`):** `1 m 21 s`, `exit=0`.
- **Plan generado (`3` subtareas, `1` archivo por subtarea, `0` sobre-partición):**
  1. `audit-query-helper` (`baja` → `gemini-helium-medium`): `src/lib/audit-query.ts` · `c80864b` · `0` fallos · `18,8 s` (`26 753` in / `2 020` out).
  2. `audit-api-route` (`media` → `gemini-4-hydrogen-medium`): `src/app/api/audit/route.ts` · `f21019e` · `0` fallos · `26,1 s` (`33 877` in / `2 989` out).
  3. `audit-tests-y-gates` (`media` → `gemini-4-hydrogen-medium`): `tests/api-audit.test.ts` · `882f187` · `0` fallos · `50,9 s` (`38 788` in / `9 938` out).
- **Tokens totales:** `188 889` (`architect`: `2` llamadas / `74 524`; `software-engineer`: `3` llamadas / `114 365`).
- **Costo USD reportado:** `$0.000000` (desconocido: sin precios en alias).
- **Duración:** `H2 → H3` **`7 m 02 s`** · total `summary.md`: **`10,3 min`**.

## 2. Tiempos de gates (`ADR 028`)

| Fase / subtarea | `lint` | `tipos` | `cobertura` | `build` | Total |
|---|---|---|---|---|---|
| `audit-query-helper` | `40,3 s` | `16,0 s` | — | — | `56,3 s` |
| `audit-api-route` | `19,0 s` | `9,4 s` | — | — | `28,3 s` |
| `audit-tests-y-gates` | `17,2 s` | `8,7 s` | — | — | `25,9 s` |
| `FINAL` (`reports/gates-final.json`) | — | — | `107,7 s` | `99,9 s` | `207,7 s` |
| **Total gates** | | | | | **`318,2 s` (`5,3 min`)** |

Todos los eventos `politica-diff` y `politica-diff-post-gates` (incluyendo `FINAL`) registraron `resultado: "pasa"`.

## 3. Pruebas, cobertura y diff real (`32a512b..882f187`)

- **Diff:** `3` archivos, `172` inserciones, `10` borrados:
  - `src/lib/audit-query.ts` (`22` líneas, puro, cero deps).
  - `src/app/api/audit/route.ts` (`+37/-10`, usa `parseAuditQuery`, `and(...conditions)` + `eq`, e `inArray` en `users` solo si `userIds.length > 0`).
  - `tests/api-audit.test.ts` (`+123/-10`, añade `6` pruebas nuevas incluyendo `vi.spyOn(db, "select")` con `toHaveBeenCalledTimes(1)`).
- **Vitest:** `31/31` archivos, **`294/294`** tests (`tests/api-audit.test.ts`: `13` tests, `1 130 ms`; duración `102,47 s`).
- **Cobertura:**
  - `All files`: `66,83 %` stmts · `64,21 %` branches · `57,92 %` funcs · `69,07 %` lines.
  - `src/lib/audit-query.ts`: `100 %` stmts · `100 %` branches · `100 %` funcs · `100 %` lines.
  - `src/app/api/audit/route.ts`: `100 %` stmts · `94,11 %` branches · `100 %` funcs · `100 %` lines.
- **Observación menor:** `src/app/api/audit/route.ts` conservó finales de línea CRLF al editarse en Windows (conviene verificar/normalizar si CuotaMoto prefiere LF).

## 4. Seguridad y cuota `/usage`

- `config.json`: `DATABASE_URL`, `ADMIN_PASSWORD` y `AUTH_SECRET` persistidos como `"[REDACTADO]"`; `configOrigen` validado por SHA-256 (`35e405ed...`).
- Escaneo de literales: `false` en `config.json`, `false` en `events.jsonl` y `0` coincidencias en `logs/*.log`.
- `.batuta/` fuera de `git ls-tree -r --name-only HEAD` del worktree; `main` de CuotaMoto intacto en `32a512b`.
- Cuota `/usage` (`2026-12-29T04:18:31Z` → `04:29:32Z`, compartida con esta sesión):
  - `gemini-weekly`: `0.955277` → `0.929203` (`Δ −2,61 %`).
  - `gemini-5h`: `0.854005` → `0.793270` (`Δ −6,07 %`).

## 5. Pendiente de decisión del usuario

- Integración (`squash` o merge) de `batuta/RUN-2026-12-29-002` en `main` de CuotaMoto y limpieza del worktree temporal.
- Merge/push de `hito/11-brief-04-cuotamoto` en Batuta.
- Siguiente fase acordada: revisión y priorización de la auditoría P2 (`WP-18`–`WP-27`, `WP-29`–`WP-30`).
