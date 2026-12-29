# ADR 030 — Desacoplo de runners, caché de `RunStore`, bloqueo por hora de inicio y aislamiento Git (Auditoría P2, Lote 2)

- **Estado:** Aceptado (29 de diciembre de 2026)
- **Contexto:** Lote 2 de la auditoría P2 (`WP-18`, `WP-19`, `WP-22`; hallazgos `C-29`, `C-30`, `C-31`, `C-36`, `C-39`, `C-41`, `C-42`).

## Contexto
Este lote cierra la Fase 4 de la auditoría P2 eliminando acoplamientos estructurales, cuellos de botella en `RunStore`, riesgos de reciclaje de PID, truncado UTF-8 inseguro, ejecución accidental de hooks/GPG en commits automáticos, aceptación de versiones de esquema no soportadas y filtrado por denylist en `contexto.entorno`.

## Opciones consideradas
- **Caché de estado en `RunStore` (`C-30`):**
  - *Caché ciega por `numEventos` o tamaño:* no detecta ediciones externas de igual longitud.
  - *Caché validada por longitud + SHA-256 del prefijo (elegida):* mantiene `events.jsonl` como fuente única de verdad e invalida inmediatamente ante cualquier mutación o truncado externo.
  - *Benchmark real (10.000 eventos en memoria, `node v24.15.0` en Windows):*
    - `estado()` (10 lecturas): **`505,60 ms → 99,93 ms`** (`−80,2 %`; `50,56 → 9,99 ms/llamada`, incluyendo el *miss* inicial).
    - `agregar()` (20 incrementales sobre 10k): **`959,51 ms → 124,65 ms`** (`−87,0 %`; `47,98 → 6,23 ms/llamada`).
- **Hora de inicio del proceso en `.lock` (`C-31`):**
  - En Linux se lee `/proc/<pid>/stat` (campo 22, `starttime`); en macOS `ps -o lstart=`; en Windows `execFile("powershell.exe", ...)` sin shell, cacheando el valor de `process.pid` para no lanzar un proceso por evento. Si el proceso está vivo pero no se puede consultar la hora de inicio, falla cerrado (`sigue activo`).
- **Capacidades del runner (`C-39`):**
  - Declarar `readonly capacidades?: CapacidadesRunner` en `AgentRunner` (`contextoEnArchivos`, `limitePromptChars`, `usaTimeoutRunner`) y eliminar las comprobaciones `tipoRunner === "antigravity"` en `motorSubtareas.ts` y `motorArchitect.ts`.
- **Aislamiento de `git commit` (`C-36`):**
  - Ejecutar `confirmarSubtarea` con `--no-verify`, `-c core.hooksPath=<dir temporal vacío>` (eliminado en `finally`) y `-c commit.gpgsign=false`. El mensaje sigue pasando como argumento directo sin shell, por lo que no puede inyectar flags ni alterar autoría.
- **Validación estricta de `version_esquema` (`C-41`):**
  - Usar `z.literal(1).default(1)` (`VersionEsquemaSchema`) en `validation.ts` para todos los esquemas persistidos; además es nativamente compatible con `z.toJSONSchema()` en `ArchitectPlanOutputJsonSchema`.
- **Allowlist de `contexto.entorno` en `agy` (`C-42`):**
  - Reemplazar la denylist por una allowlist explícita: prefijo `BATUTA_` y conjunto `{ LANG, LC_ALL, TZ, NO_COLOR, FORCE_COLOR }` (más validación regex y longitud). Las variables OAuth de sesión proceden exclusivamente de `construirEntornoSesionAgy`.

## Decisión
1. Extraer `obtenerVariablesSesionAgy`, `VARIABLES_ENTORNO_AGY` y `construirEntornoSesionAgy` a `entornoAgy.ts` (módulo hoja sin imports internos) y reexportarlos en `antigravityRunner.ts` por compatibilidad.
2. Inyectar `SistemaArchivos` opcional (por defecto `sistemaArchivosNode`) en `RunnerGuionado` y `leerReglasRepo` de la CLI, pasando `entorno.fs` desde `contexto.ts` y `run.ts`.
3. Añadir `CapacidadesRunner` en `AgentRunner` y migrar `motorSubtareas.ts` y `motorArchitect.ts` para leer `deps.runner.capacidades`.
4. Incorporar caché de estado por `runId` en `RunStore` validada con longitud + SHA-256 de prefijo (con fallback al escaneo completo ante error de sintaxis en el sufijo para preservar el número de línea global).
5. Añadir `hora_inicio_proceso` opcional en `InfoBloqueoSchema` y `obtenerHoraInicioProceso` en `sistema.ts` para detectar reciclaje de PID en `.lock`.
6. Ignorar líneas vacías en `leerTextoRegistro`, cambiar `taskkill` a `spawn` asíncrono sin shell con `unref()`, y endurecer `cortarCabezaUtf8`/`cortarColaUtf8` en `salidaSegura.ts` para reutilizarlas en `BufferTruncado` sin producir `\uFFFD` ni siquiera cuando un chunk corta un codepoint.
7. Aislar `git commit` con `--no-verify`, `-c core.hooksPath=<dir vacío>` y `-c commit.gpgsign=false`; exigir `VersionEsquemaSchema` (`1`) en `config`, `events`, `state`, `checkpoints`, `plan` y `guionRunner`; y sustituir la denylist de `contexto.entorno` de `agy` por `esVariableContextoAgyPermitida`.

## Consecuencias
- Se elimina el ciclo de imports `cuotaManager.ts` ↔ `antigravityRunner.ts`.
- La lectura/escritura sobre logs grandes mejora entre `5×` y `7,7×` sin sacrificar la integridad del registro.
- Un PID reciclado tras una caída ya no bloquea indefinidamente la recuperación de un `.lock`.
- Los commits automáticos de Batuta son inmunes a hooks arbitrarios y requisitos de firma GPG del usuario.
- Las versiones futuras o desconocidas de esquemas persistidos se rechazan en lectura.
