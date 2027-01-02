# Spec: Hito 18 — Sandbox Docker para `preparacion` y `gates`

- **Estado:** Aprobada (plan Fase 3 aprobado por el usuario)
- **Fase:** 3 (Robustez)
- **Rama:** `hito/18-docker-sandbox` (desde `main` en `0da30f1`)
- **ADR:** `docs/decisiones/041-docker-sandbox.md`
- **Base de referencia:** `docs/diseno.md` (§3.2, §8, §13, §14) y ADRs `013`, `014`, `028`, `040`.

## 1. Objetivo

Ejecutar los comandos de `preparacion` y `gates` dentro de contenedores Docker endurecidos mediante un adaptador `EjecutorDocker` detrás de la interfaz `EjecutorComandos`, sin shell en el host, con política *fail-closed* cuando Docker está habilitado y manteniendo compatibilidad total con Windows y Linux.

## 2. Fuera de alcance

- Ejecutar runners CLI headless (`agy`, `claude-code`, `opencode`) dentro del contenedor (permanecen en host con `politica_comandos` y `rutas_prohibidas`, porque requieren red y OAuth/keyring).
- Subtareas en paralelo y caché `node_modules` entre worktrees (Hito 19, `ADR 042`).
- `git push`, Draft PR y *check runs* de GitHub Actions (Hito 20, `ADR 043`).
- Descarga automática silenciosa de imágenes (`docker pull`) en tiempo de ejecución de gates.
- Edición de `docs/diseno.md` (solo con confirmación expresa del usuario).

## 3. Configuración en `batuta.yaml` (retrocompatible, `version_esquema: 1`)

Se añade el campo opcional `sandbox_docker` en `BatutaConfigSchema` y el campo opcional `aislamiento?: "host" | "docker"` en `GateSchema`:

```yaml
sandbox_docker:
  habilitado: false               # opt-in; sin habilitar no se exige Docker
  imagen: "node:22-bookworm-slim" # imagen local requerida
  red: "none"                     # "none" (default) | "bridge"
  solo_lectura: true              # --read-only sobre rootfs
  tmpfs_mb: 256                   # --tmpfs /tmp:rw,nosuid[,noexec],size=<N>m
  tmpfs_noexec: false             # configurable (esbuild/vitest pueden requerir exec en /tmp)
  memoria_mb: 2048                # --memory <N>m
  cpus: "2"                       # --cpus <N>
  pids_limit: 256                 # --pids-limit <N>
  usuario: "1000:1000"            # --user <uid:gid> (nunca root por defecto)
  volumen_node_modules: false     # true recomendado en Windows/macOS con binarios nativos
  preparacion_en_docker: false    # ejecuta `preparacion` en contenedor
  red_preparacion: "bridge"       # red usada solo en `preparacion`
  timeout_arranque_ms: 15000      # timeout para `docker info` / `docker image inspect`
```

Regla de aislamiento efectivo por gate:
- `gate.aislamiento ?? (config.sandbox_docker?.habilitado ? "docker" : "host")`.
- Un gate puede marcarse `aislamiento: "host"` para quedar fuera aunque `sandbox_docker.habilitado: true`.
- Un gate puede marcarse `aislamiento: "docker"` incluso si `sandbox_docker.habilitado: false` (se aplican defaults de `SandboxDockerSchema` y sí se exige Docker en `preflight` y motor).

## 4. Diseño de `EjecutorDocker` (`packages/core/src/dockerRunner.ts`)

- Implementa `EjecutorComandos` delegando siempre en `base.ejecutarArgs("docker", args, ...)` sin shell en el host; la shell (`sh -c <comando>`) corre únicamente dentro del contenedor.
- Flags obligatorios de endurecimiento en `docker run`:
  - `--rm`, `--init`, `--name batuta-<etiqueta>` (sanitizada, única por invocación)
  - `--cap-drop=ALL`, `--security-opt=no-new-privileges`
  - `--read-only` (si `solo_lectura: true`) y `--tmpfs /tmp:rw,nosuid[,noexec],size=<tmpfs_mb>m`
  - `--user <usuario>`, `--pids-limit <pids_limit>`, `--memory <memoria_mb>m`, `--cpus <cpus>`
  - `--network <red>` (`none` por defecto para gates)
  - `-e HOME=/tmp`, `-e NPM_CONFIG_CACHE=/tmp/.npm`
  - `--mount type=bind,src=<worktreeAbs>,dst=/workspace` y `-w /workspace`
  - Opcional (`volumen_node_modules: true`): `--mount type=volume,src=<nombreVolumen>,dst=/workspace/node_modules`, donde `<nombreVolumen>` se deriva de `batuta-nm-<sha256_16(worktreeAbs)>` (o etiqueta explícita). Al preparar en Docker un volumen nuevo, se inicializa el dueño `<usuario>` de `/workspace/node_modules` una sola vez para evitar `EACCES` por propiedad `root:root`.
- Manejo de entorno y secretos:
  - Bloquea pasar al contenedor `GITHUB_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, y cualquier nombre incluido en `variables_modelo`.
  - Las variables permitidas de `entornoExtra` se declaran como `-e CLAVE` (sin `=VALOR` en `argv`) y su valor se inyecta únicamente en `opciones.entornoExtra` de la llamada `docker` para no filtrar secretos en `ps` ni en logs.
  - Las variables de cliente Docker del host (`DOCKER_HOST`, `DOCKER_CONFIG`, `DOCKER_CONTEXT`, `DOCKER_TLS_VERIFY`, `DOCKER_CERT_PATH`) se reenvían solo al proceso cliente `docker`, nunca se pasan con `-e` al contenedor ni se imprimen.
- Timeout y cancelación:
  - Si `res.timeoutVencido` o `res.canceladoPor` está definido (o falla de forma inesperada tras arrancar), ejecuta `docker rm -f <nombreContenedor>` en `finally` con timeout corto para impedir contenedores huérfanos.
- `ejecutarArgs(...)`: no se redirige a Docker y lanza error explícito (Git y runners CLI continúan en el ejecutor host).

## 5. Política fail-closed y `preflight`

- Si `dockerRequeridoPorConfig(config)` es `true` (`sandbox_docker.habilitado: true`, `preparacion_en_docker: true` o algún gate con `aislamiento: "docker"`):
  - `preflight.ts` ejecuta `docker info` y `docker image inspect <imagen>` (respetando `timeout_arranque_ms`).
  - Si falta el binario, el daemon no responde o la imagen no existe localmente, `preflight` emite **`ERROR`** (sin fallback silencioso al host).
  - Si `process.platform === "win32"`, `volumen_node_modules === false` y `preparacion_en_docker === false`, `preflight` emite **`AVISO`** por posible incompatibilidad de binarios nativos Windows/Linux.
- En el motor (`ejecutarPreparacion` y `ejecutarGates`), si se intenta usar Docker y no está disponible o falla la imagen, la ejecución falla explícitamente (*fail-closed*).

## 6. Criterios de aceptación

1. `SandboxDockerSchema` y `gate.aislamiento` validan valores válidos y rechazan parámetros inválidos o desconocidos (`strictObject`).
2. `construirArgsDockerRun` (función pura) incluye todos los flags de endurecimiento, nunca expone valores de `entornoExtra` en `argv`, y bloquea `GITHUB_TOKEN`, `TELEGRAM_*` y `variables_modelo`.
3. `EjecutorDocker` lanza `docker` sin shell en el host y ejecuta `docker rm -f <nombre>` ante timeout o cancelación.
4. `gatesRunner` registra `aislamiento: "docker" | "host"` en cada `ResultadoGate` y payload cuando se resuelve ejecutor por gate.
5. `preflight` valida daemon e imagen en modo *fail-closed* solo cuando la configuración requiere Docker.
6. Prueba de integración real (`dockerIntegracionReal.test.ts`): verifica `--read-only`, `--network none` y usuario no-root en `ubuntu-latest`; realiza *skip* explícito cuando no hay daemon Docker disponible (ej. `windows-latest` o Docker Desktop apagado).
7. `npm run verify` en verde (lint sin `any`, typecheck, typecheck:test, test y build).
