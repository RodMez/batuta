# Evidencia — Piloto real Hito 9 en CuotaMoto (`brief-03`, `agy 1.6.3`)

- **Fecha:** 28 de diciembre de 2026
- **Rama Batuta:** `hito/09-preparacion-cuotamoto` (partiendo de `904addd`; fix de preparación en `c7f30c9`)
- **Repositorio objetivo:** `CuotaMoto` (`main` intacto en `c55472c`, árbol limpio)
- **Brief y configuración:** `examples/real/cuotamoto/brief-03-tests-audit-route.md` y `examples/real/cuotamoto/batuta.yaml`
- **Entorno:** Windows · PowerShell 5.1 · Node `v24.15.0` / npm `11.12.1` (CuotaMoto declara `22.x` / `10.x`, aviso `EBADENGINE`) · `agy 1.6.3` (solo-Gemini)
- **Flujo probado:** `batuta run brief-03` → `H0` → `architect(spec)` → `H1` → `architect(plan)` → `H2` → `T1`–`T3` (`software-engineer` + `politica-diff` + `lint` + `tipos` + `cobertura` + `build` + checkpoint) → `H3` → `DONE`

## 1. Resumen de las dos corridas

| Aspecto | `RUN-2026-12-28-001` | `RUN-2026-12-28-002` |
|---|---|---|
| Commit config Batuta | `904addd` | `c7f30c9` (`+ npx --no-install next typegen`) |
| Estado final / exit code CLI | `FAILED` (`BATUTA_EXIT_CODE=1`) | `DONE` (`BATUTA_EXIT_CODE=0`) |
| Exit code en pausas `H0`/`H1`/`H2`/`H3` | Pausa detectada (`H0`, `H1`, `H2`) | `BATUTA_EXIT_CODE=10` verificado en `H0`, `H1`, `H2`, `H3` |
| Preparación | `npm ci --ignore-scripts` (`exit=0`, ~3 m 46 s) | `npm ci --ignore-scripts` + `npx --no-install next typegen` (`exit=0`, 1 m 52 s) |
| Subtareas completadas | `0/3` (falló en `T1-estructura-y-authz`) | `3/3` al primer intento (`0` fallos) |
| Modelos usados | `architect`: `gemini-4-hydrogen-high`; `se`: `gemini-helium-medium` → `gemini-4-hydrogen-medium`; `debugger`: `gemini-4-hydrogen-high` | `architect`: `gemini-4-hydrogen-high`; `se`: `gemini-helium-medium` (3/3) |
| Tokens totales registrados | `237 637` (`architect`: `73 854`, `se`: `104 811`, `debugger`: `58 972`) | `243 320` (`architect`: `106 930`, `se`: `136 390`) |
| Costo USD reportado | `$0.000000` (desconocido: sin precios en alias) | `$0.000000` (desconocido: sin precios en alias) |
| Duración total (`summary.md` / ejecución) | ~11 min (hasta `FAILED`) | `16,7` min (hasta `H3` / `DONE`) |
| Gates fallidos | `tipos` (2 veces, `TS2307` por falta de `next-env.d.ts`) | Ninguno |
| Worktree / rama | `cuotamoto-worktrees/RUN-2026-12-28-001` (`batuta/RUN-2026-12-28-001`, revertido a `c55472c`) | `cuotamoto-worktrees/RUN-2026-12-28-002` (`batuta/RUN-2026-12-28-002`, `+3` commits sobre `c55472c`) |

## 2. Hallazgo real en `RUN-2026-12-28-001` y corrección

- En un worktree limpio de CuotaMoto (`git worktree add`), `next-env.d.ts` no existe porque está en `.gitignore`.
- En el CI de CuotaMoto (`.github/workflows/ci.yml`) no se ejecuta `npm run typecheck` antes de `npm run build` (en el `main` local sí existía un `next-env.d.ts` previo).
- Por eso el gate `tipos` (`tsc --noEmit`) falló dos veces con `TS2307` en dos archivos de producción (`src/app/login/login-form.tsx` y `src/components/brand.tsx`).
- **Comportamiento de Batuta:** los agentes respetaron los límites de alcance (no tocaron `src/`); `politica-diff` y `lint` pasaron en ambos intentos; el motor escaló `helium-med` → `hydrogen-med` → `debugger` (`hydrogen-high`); el `debugger` identificó con exactitud la causa raíz (`next-env.d.ts` ausente por `.gitignore`) y devolvió `agente_failed`; Batuta revirtió el worktree limpiamente a `c55472c`.
- **Validación y corrección:** ejecutar `npx --no-install next typegen` en el worktree generó `next-env.d.ts` (`exit=0`) y dejó `npm run typecheck` en `exit=0`. Se añadió `"npx --no-install next typegen"` a `preparacion` en `examples/real/cuotamoto/batuta.yaml` (commit `c7f30c9`).

## 3. Detalle de `RUN-2026-12-28-002` (exitosa)

### 3.1 Commits generados en `batuta/RUN-2026-12-28-002`

- `a560efa` — `feat(T1-base-y-autorizacion): Crear base de pruebas y casos de autorización` (`61 917` in / `3 982` out · `25,4 s`)
- `65067bf` — `feat(T2-limit-y-ordenamiento): Agregar pruebas de limit y orden descendente` (`31 722` in / `3 153` out · `35,8 s`)
- `f292b43` — `feat(T3-resolucion-username): Agregar pruebas de resolución de userName` (`32 350` in / `3 266` out · `25,6 s`)

Diff acumulado (`c55472c..f292b43`): únicamente `tests/api-audit.test.ts` (`178` inserciones, `0` borrados).

### 3.2 Tiempos de gates por subtarea

| Subtarea | `politica-diff` | `lint` | `tipos` | `cobertura` | `build` | Total gates |
|---|---|---|---|---|---|---|
| `T1-base-y-autorizacion` | `pasa` (`0 ms`) | `pasa` (`23,9 s`) | `pasa` (`13,2 s`) | `pasa` (`118,6 s`) | `pasa` (`95,7 s`) | `251,5 s` |
| `T2-limit-y-ordenamiento` | `pasa` (`0 ms`) | `pasa` (`21,6 s`) | `pasa` (`10,6 s`) | `pasa` (`115,3 s`) | `pasa` (`77,9 s`) | `225,4 s` |
| `T3-resolucion-username` | `pasa` (`0 ms`) | `pasa` (`19,4 s`) | `pasa` (`9,2 s`) | `pasa` (`115,8 s`) | `pasa` (`65,2 s`) | `209,6 s` |

Total en gates: `686,5 s` (~`11,4 min` de los `16,7 min` de duración total).

### 3.3 Resultados de pruebas y cobertura en `T3`

- **Vitest:** `31 passed (31)` archivos, `288 passed (288)` tests (`tests/api-audit.test.ts`: `7 tests`, `1 285 ms`; duración total `113,11 s`).
- **Cobertura global (`All files`):** `66,61 %` statements · `64,01 %` branches · `57,65 %` functions · `68,93 %` lines (supera el umbral `lines: 55, statements: 55`).
- **Cobertura `src/app/api/audit/route.ts`:** `100 %` statements · `88,88 %` branches · `100 %` functions · `100 %` lines (línea `21`: rama fallback `?? u.id`).

### 3.4 Revisión de calidad de `tests/api-audit.test.ts`

- Sigue el patrón de `tests/api-clients.test.ts` (`vi.hoisted`, `vi.mock("@/server/authz", ...)`, `migrateTestDb()` en `beforeAll`, `mockReset()` en `beforeEach`).
- Aislamiento determinista mediante timestamps `2099-01-01T00:00:0x.000Z` y limpieza en `afterEach` con `inArray` sobre `auditLog` y `users`.
- Cubre autorización (`401`/`403` + `toHaveBeenCalledWith("admin")`), default `200` (`""`, `limit=`, `limit=abc`, `limit=0`), cota inferior `limit=-5`, cota superior `limit=5000`, orden descendente `limit=2` (`[id3, id2]`), y los 4 casos de `userName` (`name`, `telefono` con `name: null`, `userId` inexistente, `userId: null`).
- Observación menor no bloqueante: los teléfonos aleatorios se arman con `uid().replace(/\D/g, "").slice(0, 7).padEnd(7, "0")`; suficiente en la práctica, aunque con una probabilidad teórica mínima de colisión si dos UUIDs comparten los 7 primeros dígitos.

## 4. Cuota `/usage` observada

| Momento (UTC) | `gemini-weekly` (`remaining_fraction`) | `gemini-5h` (`remaining_fraction`) |
|---|---|---|
| Inicio (`2026-12-28T05:33:21Z`, antes de `RUN-001`) | `0.910275` (91 %) | `0.793512` (79 %) |
| Final (`2026-12-28T06:02:57Z`, tras `RUN-002`) | `0.889312` (89 %, Δ `−2,10 %`) | `0.673880` (67 %, Δ `−11,96 %`) |

> Nota: la ventana de cuota incluye tanto `RUN-001` (`237 637` tokens) y `RUN-002` (`243 320` tokens) = `480 957` tokens de Batuta como la actividad concurrente de esta misma sesión de orquestación en la misma cuenta.

## 5. Observaciones sobre Batuta detectadas en el piloto

1. **Persistencia de `entorno_gates` en `config.json`:** `.batuta/runs/<run_id>/config.json` persiste `entorno_gates` en texto plano. En este piloto solo hubo valores sintéticos de prueba, pero conviene enmascarar claves o advertir/impedir secretos reales en `entorno_gates`.
2. **Truncamiento de `motivoFallo` en `RUN-001`:** en `E-000025` y `motor.json`, el mensaje del `debugger` quedó truncado en `240` caracteres (`...y`), perdiendo la conclusión clave (`next-env.d.ts` faltante) en la salida resumida de la CLI.
3. **Gates pesados en cada subtarea:** correr `cobertura` (`~115 s`) y `build` (`~65–95 s`) tras cada subtarea consumió `~11,4 min` de `16,7 min` totales en una tarea de `3` subtareas sobre un solo archivo.
4. **Eventos de `politica-diff-post-gates`:** en `events.jsonl` de `RUN-002` aparecen 3 eventos `politica-diff` (`E-000013`, `E-000021`, `E-000029`), pero no se registra evento explícito para `politica-diff-post-gates` cuando pasa.

## 6. Verificaciones de seguridad y estado final

- `main` de CuotaMoto permanece intacto y limpio en `c55472c`.
- `.batuta/` figura como ignorado en `git status --ignored` y no aparece en ningún commit de `batuta/RUN-2026-12-28-002` (`git ls-tree -r --name-only HEAD`).
- Cero coincidencias de `test-password-12345`, `ci-secret-minimo-32-caracteres`, `AUTH_SECRET` o `ADMIN_PASSWORD` en `events.jsonl` y `logs/*.log` de `RUN-001` y `RUN-002`.
- No se realizó fusión sobre `main` de CuotaMoto, ni limpieza de worktrees, ni merge/push en Batuta (pendiente de decisión del usuario).
