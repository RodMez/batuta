# 041 — Sandbox Docker para `preparacion` y `gates`

## Contexto

Hasta `0da30f1` (`ADR 040`), el aislamiento de Batuta se apoyaba en `git worktree`, listas de comandos (`politica_comandos`) y `rutas_prohibidas`. Un worktree aísla archivos pero no procesos: los comandos de verificación (`preparacion` y `gates`) aún corrían directamente en el sistema operativo host. Antes de migrar a un VPS Linux o ejecutar tareas largas sin supervisión (Fase 3 — Robustez), hace falta una capa opcional de ejecución en contenedores Docker compatible con Windows y Linux.

## Opciones

1. **Meter tanto gates como runners CLI en el mismo contenedor `--network none --read-only`:** inviable para `agy`, `claude-code` y `opencode`, que requieren red, keyring/OAuth y escritura en configuración de usuario.
2. **Reescribir `gatesRunner` para hablar con Docker Engine API vía HTTP/socket:** añade dependencias, superficie de ataque del socket y acoplamiento fuerte.
3. **Adaptador `EjecutorDocker` detrás de `EjecutorComandos` (opt-in y *fail-closed*):** invoca la CLI `docker` sin shell en el host, aísla `preparacion` y `gates`, mantiene runners CLI en host en este hito y no hace fallback silencioso al host cuando Docker está habilitado.

## Decisión

Se adopta la opción 3 (`docs/specs/hito-18-docker-sandbox.md`), manteniendo `version_esquema: 1`:

1. **Esquema (`packages/core/src/config.ts`):** se añade `sandbox_docker` opcional (`habilitado: false` por defecto) y `aislamiento?: "host" | "docker"` por gate. Un gate explícito prevalece sobre `sandbox_docker.habilitado`.
2. **Helpers puros (`packages/core/src/dockerArgs.ts`):** `construirArgsDockerRun` aplica `--rm`, `--init`, `--name`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--read-only`, `--tmpfs /tmp:rw,nosuid[,noexec],size=<N>m`, `--user <uid:gid>`, `--pids-limit`, `--memory`, `--cpus`, `--network <red>` (`none` por defecto en gates), `HOME=/tmp`, `NPM_CONFIG_CACHE=/tmp/.npm` y bind mount único al worktree (`/workspace`). Bloquea `GITHUB_TOKEN`, `GH_TOKEN`, `TELEGRAM_*`, claves de modelos, `variables_modelo` y variables cliente Docker dentro del contenedor. Los valores permitidos de `entornoExtra` se pasan como `-e CLAVE` sin aparecer en `argv`.
3. **Adaptador (`packages/core/src/dockerRunner.ts`):** `EjecutorDocker` delega en `base.ejecutarArgs("docker", args, ...)` (nunca shell en el host; `sh -c` corre solo dentro del contenedor), reenvía `DOCKER_*` únicamente al cliente `docker`, ejecuta `docker rm -f <nombre>` al vencer timeout o cancelarse, y soporta `volumen_node_modules` nombrado (`batuta-nm-<sha256_16>`) con inicialización única de dueño para evitar `EACCES` y mezclas de binarios nativos Windows/Linux.
4. **Integración *fail-closed*:** `motor.ts` (`preparacion_en_docker`), `motorSubtareas.ts`, `motorResumen.ts` y `preflight.ts` verifican daemon e imagen local (`verificarDockerDisponible`, sin `docker pull` silencioso). Si Docker no está disponible o falta la imagen cuando la configuración lo requiere, fallan explícitamente sin degradar al host.
5. **Trazabilidad (`gatesRunner.ts`):** `resolverEjecutor` opcional permite mezclar gates `host` y `docker`, registrando `aislamiento` en `ResultadoGate` y `gate_ejecutado`.
6. **Pruebas sin red:** `dockerArgs.test.ts`, `dockerRunner.test.ts` y `motorDockerIntegracion.test.ts` corren siempre en Windows y Linux. `dockerIntegracionReal.test.ts` valida el contenedor real y hace *skip* explícito cuando falta daemon o imagen local (sin `docker pull`).

## Consecuencias

- Las configuraciones existentes sin `sandbox_docker` siguen funcionando sin cambios ni dependencia de Docker.
- Ningún secreto de host (`GITHUB_TOKEN`, `TELEGRAM_*`, claves de modelo) entra al contenedor ni se expone en `argv`.
- `preflight` advierte en Windows si `volumen_node_modules: false` y `preparacion_en_docker: false`, por incompatibilidad de binarios nativos (p. ej. `better-sqlite3`).
- Los runners CLI permanecen en host en este hito; su eventual contenedorización separada y la caché `node_modules` entre worktrees paralelos quedan fuera de alcance (`Hito 19`, `ADR 042`).
