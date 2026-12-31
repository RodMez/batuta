# 040 — Cierres menores previos a la Fase 3 (`politica_comandos`, `specs_en_repo`, `batuta init`)

## Contexto

Tras cerrar y validar en producción la Fase 2 (Hitos 12–16, `ADR 033`–`039`, `ef40e2b`), quedaban tres pendientes menores del diseño (`docs/diseno.md` §§3.3, 4, 8):

1. `politica_comandos` personalizada fallaba como `ERROR` en `preflight.ts` y no se evaluaba en el motor.
2. `specs_en_repo` no persistía la spec aprobada en `docs/specs/SPEC-NNN-slug.md` cuando era `true`, ni cambiaba de comportamiento al ser `false`.
3. `batuta init` no estaba implementado en la CLI.

Además, el usuario aclaró que el costo USD reportado en `0` durante los pilotos con `agy` se debe a que se usa suscripción de `agy` y no facturación por API.

## Opciones

- **Para `politica_comandos`:** dejarla solo como documentación o clasificar determinísticamente los comandos configurados por el usuario (`preparacion` y `gates`) y aplicar `permitir`, `registrar` y `pedir_confirmacion` (bloqueo fail-closed sin ejecutar) tanto en `preflight` como en el motor.
- **Para `specs_en_repo`:** mantener un aviso pasivo o escribir y confirmar realmente `docs/specs/SPEC-NNN-slug.md` en el worktree cuando `specs_en_repo: true` (idempotente por `specRepoPath`/`specRepoHash`) y dejarlo solo en `.batuta/runs/<run_id>/spec.md` cuando es `false`.
- **Para `batuta init`:** crear solo `.git` + `AGENTS.md` o generar de forma idempotente `AGENTS.md`, `docs/specs/.gitkeep`, `.gitignore` (añadiendo `.batuta/` sin pisar líneas existentes) y `batuta.yaml` válido con commit inicial si aún no hay commits.

## Decisión

1. **`packages/core/src/politicaComandos.ts`:** clasificador puro (`bajo`, `medio`, `alto`) para comandos Windows/Linux (borrado recursivo, `git push`/`reset --hard`/`clean`, privilegios, `curl|sh`, instalación de dependencias, `npx`, migraciones BD, redirecciones de escritura fuera de comillas). Se aplica en `ejecutarPreparacion`, `ejecutarGates` (`motorSubtareas` y `motorResumen`) y `preflight.ts`:
   - `permitir`: ejecuta sin aviso adicional.
   - `registrar`: emite evento `advertencia` (`aviso: "politica_comandos_registrar"`) y ejecuta.
   - `pedir_confirmacion`: bloquea la ejecución sin lanzar el comando (fail-closed) y reporta `ERROR` en `preflight.ts`.
2. **`packages/core/src/specsEnRepo.ts`:** cuando `specs_en_repo: true`, `asegurarSpecEnRepoSiCorresponde` persiste la spec en `docs/specs/SPEC-NNN-slug.md` dentro del worktree y la confirma al aprobar `H1` (o antes de la primera subtarea si `H1_spec: false`), actualizando `ultimoCommit` y excluyendo `specRepoPath` de `rutasDelDiff` en `REV-FIX-1`. Cuando es `false`, no escribe en `docs/specs/`.
3. **`packages/cli/src/comandos/init.ts`:** comando `batuta init [--proyecto <nombre>] [--force]` usando exclusivamente `EntornoCLI` (`fs`, `git`, `ejecutor` sin shell), idempotente y con identidad temporal `-c user.name=Batuta -c user.email=batuta@localhost` únicamente si Git no tiene identidad configurada al crear el commit inicial.
4. **Costos en `agy`:** no se modifica la lógica de precios; en configuraciones con suscripción `agy` basta fijar `entrada: 0` y `salida: 0` en `alias_modelos` cuando se desee suprimir el aviso de precios desconocidos.

## Consecuencias

- `preflight` refleja el comportamiento real de `politica_comandos` y `specs_en_repo` (se elimina el error de opción no soportada y el aviso obsoleto).
- Las ejecuciones con `specs_en_repo: true` incluyen un commit `docs(specs): registrar SPEC-NNN-slug.md` en la rama del worktree sin tocar `main`.
- Los comandos de riesgo alto (o marcados como `pedir_confirmacion`) en `preparacion` o `gates` nunca se ejecutan de forma silenciosa.
- Nuevos proyectos pueden prepararse con un solo comando `batuta init` listo para arrancar `SPEC-000`.
