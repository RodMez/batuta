# Evidencia — Corrida real end-to-end del Hito 8 (`agy 1.6.3`)

- **Fecha:** 23 de diciembre de 2026
- **Rama:** `hito/08-architect-brief` (commit de código `8ab778c`)
- **Entorno:** Windows · Node `>= 22` · `git 2.51.0.windows.2` · `agy 1.6.3` (plan solo-Gemini)
- **Flujo probado:** `batuta run brief.md` → `H0` → `architect(spec)` → `H1` → `architect(plan)` → `H2` → `software-engineer(SUB-01)` → `politica-diff` + `npm test` + `politica-diff-post-gates` → `H3` → `DONE`

## 1. Hallazgo real detectado y corregido durante la prueba

En la primera corrida real (`HYDROGEN`, antes de `8ab778c`), `architect(spec)`, `architect(plan)`, `software-engineer`, `politica-diff` y `npm test` (6/6 tests `node --test`) pasaron al primer intento, pero `confirmarSubtarea` falló al ejecutar:

```text
git add -A -- . ':(exclude).batuta'
The following paths are ignored by one of your .gitignore files:
.batuta
EXIT=1
```

En `git 2.51.0.windows.2`, mencionar `.batuta` como pathspec de exclusión cuando `.batuta/` ya figura en `.git/info/exclude` hace que `git add` devuelva código `1` (aunque sí stagea los archivos reales).

**Corrección (`8ab778c`):** `confirmarSubtarea` ahora consulta `git -c core.quotepath=false status --porcelain=v1 -z -uall`, filtra las rutas bajo `.batuta/` en memoria y stagea en lotes únicamente las rutas explícitas fuera de `.batuta/`. Se agregó una prueba de regresión real en `packages/core/test/git.test.ts` (21/21 pass).

## 2. Escenario de prueba (ambas corridas)

- **Repositorio desechable** en `%TEMP%\batuta-hito08-*` con `package.json` (`type: module`, `test: node --test`), `src/math.js` (`sumar`), `test/math.test.js` y `AGENTS.md`.
- **Brief:** agregar `clamp(valor, min, max)` (lanzando `RangeError` si `min > max`) y pruebas unitarias en `test/math.test.js`, en una sola subtarea `SUB-01` tocando solo `src/math.js` y `test/math.test.js`.
- **Puertas activas:** `H0_inicio`, `H1_spec`, `H2_plan`, `H3_merge` todas en `true` (aprobadas secuencialmente con `batuta approve`).

## 3. Comparativa `Hydrogen` vs `Helium` (n = 1)

| Métrica | Corrida A (`Hydrogen`) | Corrida B (`Helium`) |
|---|---|---|
| Modelos (`architect` / `software-engineer`) | `gemini-4-hydrogen-medium` / `gemini-4-hydrogen-low` | `gemini-helium-medium` / `gemini-helium-low` |
| Estado final / exit | `DONE` (`0`) | `DONE` (`0`) |
| `architect(spec)` (`ARCH-SPEC`) | 20 930 in / 1 656 out · 1 turno · 18,9 s | 20 241 in / 2 016 out · 1 turno · 19,3 s |
| `architect(plan)` (`ARCH-PLAN`) | 21 836 in / 1 298 out · 1 turno · 16,1 s | 21 169 in / 1 470 out · 1 turno · 17,9 s |
| `software-engineer` (`SUB-01`) | 25 042 in / 1 857 out · 2 turnos · 22,5 s | 23 154 in / 1 992 out · 2 turnos · 24,6 s |
| **Total tokens registrados** | **72 619** (architect 45 720, se 26 899) | **70 042** (architect 44 896, se 25 146) |
| **Tiempo acumulado (H0→H3)** | ~57,5 s (1,0 min en `summary.md`) | ~61,9 s (1,1 min en `summary.md`) |
| Reintentos / gates fallidos | `0` / ninguno | `0` / ninguno |
| Commit generado en worktree | `a794544` (`src/math.js`, `test/math.test.js`) | `ded2f4c` (`src/math.js`, `test/math.test.js`) |
| `main` del repo temporal intacta | Sí (`True`) | Sí (`True`) |
| `.batuta/` incluido en commit | No | No |
| Secretos detectados en `events.jsonl` | No (`False`) | No (`False`) |

## 4. Cuota `/usage` observada

| Momento | `gemini-weekly` (`remaining_fraction`) | `gemini-5h` (`remaining_fraction`) |
|---|---|---|
| Antes de `Hydrogen` | `0.780852` (78 %) | `0.684880` (68 %) |
| Entre `Hydrogen` y `Helium` | `0.774765` (77 %, Δ −0,61 %) | `0.670533` (67 %, Δ −1,43 %) |
| Después de `Helium` | `0.764732` (76 %, Δ −1,00 %) | `0.660399` (66 %, Δ −1,01 %) |

> Nota: los deltas de cuota de `/usage` incluyen cualquier otro uso simultáneo de la misma cuenta durante la ventana de prueba (no están aislados solo a las 3 llamadas de cada corrida). La muestra es `n = 1` sobre una tarea pequeña; ambos pares completaron todo el flujo sin reintentos, con consumo base similar (~20k–25k tokens de entrada por llamada en `agy`).

## 5. Verificaciones de seguridad y limpieza

- El worktree permaneció limpio tras las dos invocaciones de `architect` (guardia de solo lectura activa en `motorArchitect.ts`).
- Ningún commit de las ramas de trabajo incluyó `.batuta/`.
- `main` de ambos repos desechables quedó idéntica al commit inicial.
- Cero coincidencias de patrones de secretos en `events.jsonl`.
- Ambos directorios temporales en `%TEMP%` fueron eliminados al finalizar.
