# ADR 024: Política de diff por defecto, `archivos: []` y rutas protegidas

- **Estado:** Aceptado (WP-06, WP-08, WP-09 / C-06, C-08, C-09, C-44)
- **Fecha:** 23 de diciembre de 2026
- **Relacionados:** 015 (política de diff), 021 (AntigravityRunner), 023 (salida persistida segura)

## Contexto

Se detectaron tres huecos en el perímetro de validación del diff:

1. `evaluarDiff` interpretaba `archivosPermitidos: []` como "sin restricción" en lugar de "nada permitido", y `SubtaskSchema.archivos` aceptaba listas vacías.
2. Si `config.rutas_prohibidas` estaba vacío (valor por defecto del esquema), archivos críticos como `.github/workflows/ci.yml`, `.env*`, `.git*` o `batuta.yaml` no tenían protección automática.
3. En Windows/macOS, `coincideRutaProhibida` distinguía mayúsculas/minúsculas (`.ENV` evadía `.env*`), y los gates (`shell: true`) podían modificar el árbol después de la evaluación del diff y antes de `git add`.

## Decisión

1. **`archivos: []` deniega todo (fail-closed):**
   - `SubtaskSchema.archivos` exige `.min(1)`.
   - Como defensa en profundidad, en `evaluarDiff`, si `archivosPermitidos` está definido y vacío (`[]`), todo cambio fuera de `.batuta/contexto/` produce `archivo_no_permitido`.
2. **Rutas protegidas por defecto en el motor:**
   - El motor une siempre `RUTAS_PROTEGIDAS_POR_DEFECTO = [".git*", ".github/", "batuta.yaml", ".env*"]` a `config.rutas_prohibidas` al evaluar el diff (sin alterar el default `[]` del esquema de configuración).
3. **Casos borde Windows/Linux:**
   - **Separadores (`\` vs `/`):** `normalizarRutaDiff` convierte `\` a `/`, quita prefijos `./` y `/`, y normaliza segmentos con `path.posix.normalize`.
   - **Case-folding:** `coincideRutaProhibida` compara siempre en minúsculas (fail-closed incluso en Linux). La allowlist `archivosPermitidos` compara en minúsculas solo cuando la plataforma inyectada es `win32` o `darwin` (case-sensitive en Linux).
   - **Letras de unidad (`C:\...` vs `D:\...`):** `resolverDentro` (`rutasSeguras.ts`) valida que `path.relative(base, destino)` no sea absoluto ni empiece por `..`, bloqueando saltos entre unidades en Windows.
   - **Symlinks y junctions:** este ADR no confina enlaces simbólicos dentro de `.batuta/`; la verificación con `lstat`/`realpath` queda registrada para `WP-17` (C-28).
4. **Revalidación posterior a los gates (`WP-09`):**
   - En `evaluarExito`, tras `ejecutarGates` y antes de `confirmarSubtarea`, se repite `listarCambios` + `evaluarDiff` con la misma política. Los gates deben ser de solo lectura (`--check`, no `--fix`/`--write`). El stage selectivo (`git add` solo de rutas validadas) queda como mejora diferida en P1.

## Riesgos residuales

- Si la allowlist de una subtarea incluye `package.json`, configuraciones de linter o scripts ejecutados por los gates, el agente puede influir en el comportamiento de los gates. La allowlist debe ser lo más estrecha posible.
- Entre la revalidación post-gates y `git add` no hay contención a nivel de SO contra procesos externos en segundo plano.

## Consecuencias

- Positivas: un plan mal formado con `archivos: []` nunca abre escritura libre; los archivos sensibles están protegidos siempre; `.ENV` y `dockerfile` no evaden reglas en Windows/macOS.
- Negativas: los planes antiguos sin `archivos` serán rechazados y los gates que escriban archivos no ignorados harán fallar la subtarea.
