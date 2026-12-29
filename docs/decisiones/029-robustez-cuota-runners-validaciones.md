# ADR 029 — Robustez de cuota, runners, validación de entradas e interpolación (Auditoría P2, Lote 1)

- **Estado:** Aceptado (28 de diciembre de 2026)
- **Contexto:** Lote 1 de la auditoría P2 (`WP-20`, `WP-21a`, `WP-21b`, `WP-23`; hallazgos `C-23`, `C-24`, `C-27`, `C-33`, `C-34`, `C-35`, `C-40`).

## Contexto
Antes de este lote, el manejo de errores transitorios y entradas presentaba siete brechas puntuales:
1. Un fallo momentáneo de `agy -p /usage` abortaba la ejecución en vez de reintentar y pausar (`C-23`).
2. `AntigravityRunner` heredaba el límite por defecto de `64 KiB` en `EjecutorComandosReal`, truncando JSON extensos sin diagnóstico explícito (`C-24`).
3. `ClaudeCodeRunner` no comprobaba `codigoSalida !== 0` antes de aceptar un JSON como éxito (`C-27`).
4. `esWorktreeValido` consultaba `process.platform` directamente en lugar de una plataforma inyectable (`C-33`).
5. `leerConfigRun` devolvía `JSON.parse(texto) as BatutaConfig` sin validar con Zod, y `prepararContinuacion` enmascaraba cualquier error como ejecución desconocida (`C-34`).
6. La CLI aceptaba `run_id` sin validarlo contra `RunIdSchema` (`C-35`).
7. `cargarPlantillaPrompt` aplicaba `replaceAll` de forma secuencial, permitiendo doble expansión (`C-40`).

## Opciones consideradas
- **Política de reintentos en `/usage` (`C-23`):**
  - *3 reintentos adicionales (4 intentos totales, 3,5 s de espera total)* vs *3 intentos totales (1 inicial + 2 reintentos, 1,5 s de espera total, coherente con `intentos_por_subtarea`)*. Se elige **3 intentos totales** (`MAX_INTENTOS_USAGE = 3`, backoff exponencial base `500 ms`: `500 ms`, `1000 ms`) para acotar la latencia cuando `/usage` sufre timeouts. `esperar` y `reloj` son inyectables para pruebas deterministas.
- **Errores de `/usage` que pausan vs fallan duro:**
  - Envolver únicamente fallos de consulta en `ErrorCuotaNoDisponible` (código no-cero, timeout, excepción o JSON inválido tras agotar intentos) y mantener los errores de catálogo incompleto (falta 1 o 2 buckets del par) como `error_proceso`, para no ocultar cambios de formato en `agy`.
- **Verificación de `codigoSalida !== 0` en `ClaudeCodeRunner` (`C-27`):**
  - Devolver siempre `error_proceso` vs preservar motivos específicos (`turnos_agotados`, `presupuesto_agotado`, `error_herramienta`) cuando el stdout estructurado los informa. Se elige **preservar esos motivos específicos**, pero nunca devolver `exito: true` ni gastar reintento por `salida_invalida`.
- **Comparación case-insensitive portable en `esWorktreeValido` (`C-33`):**
  - `path.relative` en Windows usa `path.win32` y siempre ignora mayúsculas/minúsculas incluso al simular `plataforma: "linux"`. Se comparan rutas normalizadas a `/` por prefijo de segmento (`${raiz}/`), aplicando `.toLowerCase()` solo cuando `plataforma === "win32"`.

## Decisión
1. Añadir `MAX_INTENTOS_USAGE = 3`, `BACKOFF_BASE_USAGE_MS = 500`, `ErrorCuotaNoDisponible` y dependencias `esperar`/`reloj` en `CuotaManager`.
2. Añadir `"cuota_no_disponible"` a `MotivoFalloAgenteSchema`, propagarlo desde `AntigravityRunner` y pausar en `WAITING_QUOTA` en `motorSubtareas.ts` y `motorArchitect.ts` (con `motivo`/`aviso: "cuota_no_disponible"` en los eventos). No se amplía `ProgresoMotor.pausaCuota` (alcance de `WP-24`).
3. Definir `LIMITE_SALIDA_BYTES_AGY = 16 * 1024 * 1024` (configurable en `AntigravityRunnerConfig`), pasarlo a `ejecutarArgs` y diagnosticar explícitamente `bytesDescartadosStdout > 0` como salida JSON truncada (`salida_invalida`).
4. Comprobar `codigoSalida !== 0` en `ClaudeCodeRunner` tanto en el intento inicial como en el reintento, manteniendo la suma de uso entre intentos (`C-15`).
5. Añadir `plataforma: NodeJS.Platform = process.platform` a `esWorktreeValido` y pasar `this.plataforma` / `deps.plataforma` desde runner y motor.
6. Validar `config.json` con `parseBatutaConfig` en `leerConfigRun` y usar `esNoEncontrado` en `prepararContinuacion` para devolver código `3` (configuración corrupta) en vez de código `2` (ejecución desconocida).
7. Añadir `validarRunId` (`RunIdSchema`, lanza `ErrorUsoCLI` / código `2`) en `status`, `approve` (tras validar la puerta), `answer` (tras validar texto no vacío), `resume`, `abort` (antes de pedir confirmación) y `prepararContinuacion`.
8. Extraer la función pura `interpolarPlantilla` en una sola pasada (`/\{\{(\w+)\}\}/g`) con `Object.prototype.hasOwnProperty.call`.

## Consecuencias
- Los fallos transitorios de `/usage` ya no abortan ejecuciones válidas; si `/usage` sigue caído tras 3 intentos, la ejecución queda pausada en `WAITING_QUOTA` sin consumir intentos ni tokens.
- Las salidas JSON de `agy` de hasta `16 MiB` se procesan completas, y cualquier truncado informa bytes descartados y límite configurado.
- Un `codigoSalida` distinto de cero en `claude` jamás produce falso éxito.
- `esWorktreeValido` es determinista y simétrico al ejecutarse en Windows o Linux.
- Un `config.json` corrupto se detecta en la frontera de lectura y la CLI distingue correctamente corrupción (código `3`) de mal uso o `run_id` inválido (código `2`).
- Las plantillas de prompt ya no son vulnerables a doble expansión ni a claves del prototipo.
