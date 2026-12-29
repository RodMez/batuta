# Evidencia — Re-validación real Hito 10 (`ADR 028`) en CuotaMoto

- **Fecha:** 29 de diciembre de 2026 (UTC) / 28 de diciembre de 2026 (local −05:00)
- **Batuta:** `main` en `ad89329` (merge de `hito/10-gates-por-fase`); documentación en rama `docs/diseno-y-revalidacion-hito-10` (`b4c43a0`)
- **Repositorio objetivo:** `CuotaMoto`, partiendo de `--base c55472c` (`main` intacto en `32a512b`, árbol limpio)
- **Brief y configuración:** `examples/real/cuotamoto/brief-03-tests-audit-route.md` y `examples/real/cuotamoto/batuta.yaml` (`lint`/`tipos` en `fase: "subtarea"`, `cobertura`/`build` en `fase: "final"`, `npx --no-install next typegen` en `preparacion`)
- **Entorno:** Windows · PowerShell 5.1 · Node `v24.15.0` / npm `11.12.1` (`EBADENGINE` frente a `22.x` / `10.x`) · `agy 1.6.3` (solo-Gemini)

## 1. Comparativa 1:1 — `RUN-2026-12-28-002` (Hito 9) vs `RUN-2026-12-29-001` (Hito 10)

| Métrica | `RUN-2026-12-28-002` (Hito 9) | `RUN-2026-12-29-001` (Hito 10 / `ADR 028`) | Cambio |
|---|---|---|---|
| Estado final / exit code CLI | `DONE` (`0`) | `DONE` (`0`) | Igual |
| Exit code en pausas `H0`–`H3` | `10` | `10` | Igual |
| Preparación (`npm ci` + `next typegen`) | `1 m 52 s` (caché caliente) | `3 m 56 s` (frío) | +`2 m 04 s` |
| Subtareas en `plan.json` | `3` (`T1`–`T3`, mismo archivo) | `1` (`api-audit-tests`) | **`−2` (`−66,7 %`)** |
| Aviso `plan_sobreparticionado` | No existía | No disparó (`1` sola subtarea) | Verificado |
| Reintentos / gates fallidos | `0` / ninguno | `0` / ninguno | Igual |
| `architect` (`hydrogen-high`) | `2` llamadas · `106 930` tokens (`56 s` + `38 s`) | `2` llamadas · `96 572` tokens (`45 s` + `35 s`) | **`−9,7 %` tokens** |
| `software-engineer` (`helium-med`) | `3` llamadas · `136 390` tokens | `1` llamada · `50 450` tokens (`46,9 s`, `42 235` in / `8 215` out) | **`−63,0 %` tokens** |
| **Tokens totales** | **`243 320`** | **`147 022`** | **`−96 298` (`−39,6 %`)** |
| Gates por subtarea (`reports/gates-<id>-*`) | `686,5 s` (3 pasadas completas) | `40,9 s` (`lint` `25,6 s` + `tipos` `15,3 s`) | — |
| Gates finales (`reports/gates-final.json`) | No existía | `212,9 s` (`cobertura` `112,2 s` + `build` `100,8 s`) | — |
| **Tiempo total en gates** | **`686,5 s` (`11,4 min`)** | **`253,8 s` (`4,2 min`)** | **`−432,7 s` (`−63,0 %`)** |
| **Duración `H2 → H3`** | **`13 m 01 s`** | **`5 m 05 s`** | **`−60,9 %`** |
| Duración total (`summary.md`) | `16,7 min` | `10,8 min` | **`−35,3 %`** |
| Diff en worktree (`c55472c..HEAD`) | `tests/api-audit.test.ts` (`178` líneas, `3` commits) | `tests/api-audit.test.ts` (`310` líneas, `1` commit `69a5dcd`) | `1` commit |
| Vitest | `31/31` archivos, `288/288` tests | `31/31` archivos, `288/288` tests (`109,10 s`) | Igual |
| Cobertura global (`All files`) | `66,61 %` stmts · `64,01 %` branches · `68,93 %` lines | `66,65 %` stmts · `64,08 %` branches · `68,93 %` lines | +`0,04 %` stmts |
| Cobertura `src/app/api/audit/route.ts` | `100 %` stmts · `88,88 %` branches · `100 %` funcs · `100 %` lines | **`100 %` stmts · `100 %` branches · `100 %` funcs · `100 %` lines** | **+`11,12 %` branches** |

> Nota sobre tamaño del test: `tests/api-audit.test.ts` sumó `310` líneas (ligeramente sobre ~`300`) porque agregó verificación determinística con inserción transaccional para `limit=200` y `limit=1000`, alcanzando `100 %` en ramas de `src/app/api/audit/route.ts`.

## 2. Verificaciones específicas de `ADR 028`

1. **Redacción de `entorno_gates` en `config.json`:**
   - `DATABASE_URL`, `ADMIN_PASSWORD` y `AUTH_SECRET` quedaron persistidos como `"[REDACTADO]"`.
   - `motor.json` registró `configOrigen`: `C:\Users\Jaiver J Rodriguez\Desktop\batuta\examples\real\cuotamoto\batuta.yaml` (SHA-256 `35e405edb16f9dbd1dec93a7918d2e93fbae32d10bf3125fb779f8bf3fe818be`).
   - Tras `H0`, `H1` y `H2`, el motor releyó y validó `configOrigen` en memoria sin errores; `cobertura` y `build` pasaron con `exit=0`.
   - Escaneo de literales (`test-password-12345`, `ci-secret-minimo-32-caracteres`, `file:./data/test.db`): `false` en `config.json`, `false` en `events.jsonl` y `0` coincidencias en `logs/*.log`.
2. **Eventos `politica-diff-post-gates` al pasar:**
   - `E-000016` (`api-audit-tests`): `politica-diff-post-gates:pasa(0ms)`.
   - `E-000020` (`FINAL`): `politica-diff-post-gates:pasa(0ms)`.
3. **Aislamiento Git:**
   - `main` de CuotaMoto permanece intacto y limpio en `32a512b`.
   - `.batuta/` no aparece en `git ls-tree -r --name-only HEAD` del worktree.
   - `cobertura` y `build` corrieron una sola vez en `CHECKPOINT` (`paso: "FINAL"`, `reports/gates-final.json`).

## 3. Cuota `/usage` observada

| Momento (UTC) | `gemini-weekly` (`remaining_fraction`) | `gemini-5h` (`remaining_fraction`) |
|---|---|---|
| Inicio (`2026-12-29T03:48:23Z`) | `0.979074` (98 %) | `0.939195` (94 %) |
| Final (`2026-12-29T03:59:53Z`) | `0.956845` (96 %, Δ `−2,22 %`) | `0.900277` (90 %, Δ `−3,89 %`) |

> Nota: los deltas de cuota incluyen cualquier otro uso simultáneo en la misma cuenta durante la ventana (p. ej. esta misma sesión de orquestación).

## 4. Limpieza posterior

- El worktree temporal `C:\Users\Jaiver J Rodriguez\Desktop\cuotamoto-worktrees\RUN-2026-12-29-001` y su rama `batuta/RUN-2026-12-29-001` se eliminan al registrar esta evidencia (con la carpeta padre si queda vacía), dado que `brief-03` ya está integrado en CuotaMoto `main` (`32a512b`).
- Los artefactos de ejecución permanecen localmente en `.batuta/runs/RUN-2026-12-29-001/` (ignorados por Git).
