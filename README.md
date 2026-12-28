# Batuta

Batuta es un sistema orquestador de agentes de IA diseñado para dirigir agentes como un director a su orquesta: el flujo y los límites los controla código determinista, mientras los modelos ejecutan tareas cognitivas acotadas y verificadas con comandos automáticos.

Este repositorio es un monorepo TypeScript estructurado con **npm workspaces**.

---

## Estructura del Proyecto

```
batuta/
├── packages/
│   ├── core/      # Núcleo: lógica del motor, estado, eventos, interfaces y gates
│   └── cli/       # CLI delgada construida sobre el núcleo
├── docs/
│   ├── briefs/    # Briefs de especificación por hito
│   ├── decisiones/# Registro de decisiones de arquitectura (ADRs)
│   ├── ejemplos/  # Configuraciones de ejemplo (p. ej. batuta.antigravity.yaml)
│   ├── evidencias/# Evidencias de corridas reales verificadas
│   └── diseno.md  # Documento general de diseño y arquitectura
├── examples/
│   ├── demo/      # Repositorio de demostración
│   └── real/      # Escenarios de prueba real
├── .github/
│   └── workflows/ # CI automatizado para Linux (Ubuntu) y Windows
├── AGENTS.md      # Reglas para agentes de codificación en el proyecto
├── LICENSE        # Licencia MIT
└── SECURITY.md    # Política de reporte de vulnerabilidades
```

---

## Requisitos de Entorno

- **Node.js**: `>= 22.0.0`
- **npm**: `>= 10.0.0`
- **Git**: `>= 2.28.0`, configurado con finales de línea LF (`* text=auto eol=lf`)

---

## Instalación y Verificación

### 1. Instalación limpia
```bash
npm ci
```

### 2. Pipeline unificado de verificación
Ejecuta secuencialmente lint, tipado estático de código y pruebas, suite de pruebas y compilación:
```bash
npm run verify
```

### 3. Comandos individuales
- **Lint**: `npm run lint` (ESLint con TypeScript estricto, sin `any` explícito)
- **Tipos (código)**: `npm run typecheck` (`tsc --build`)
- **Tipos (pruebas)**: `npm run typecheck:test` (`packages/core/tsconfig.test.json` y `packages/cli/tsconfig.test.json`)
- **Pruebas**: `npm test` (Vitest)
- **Compilación**: `npm run build` (`tsc --build` a carpetas `dist/`)

---

## Ejecución de la CLI

Una vez compilado el proyecto con `npm run build`, la CLI está en `packages/cli/dist/index.js`:

```bash
node packages/cli/dist/index.js --version
node packages/cli/dist/index.js --help
```

Opciones globales: `--repo <dir>`, `--debug`, `-v, --version`, `-h, --help`.

| Comando | Descripción |
|---|---|
| `batuta run [brief]` | Inicia una ejecución desde `brief.md` (agente `architect`) o con `--spec` + `--plan`. Opciones: `--config`, `--base`, `--simulado`, `--skip-model-check`. |
| `batuta status [run_id]` | Muestra el estado de una ejecución o lista todas (`--json` estable). |
| `batuta approve <run_id> <puerta>` | Aprueba o rechaza `H0`, `H1`, `H2` o `H3` (`--rechazar`, `--comentario`, `--solo-registrar`, `--simulado`). |
| `batuta answer <run_id> <texto...>` | Responde a una duda crítica (`NEEDS_INPUT`) y continúa (`--simulado`). |
| `batuta resume <run_id>` | Reanuda una ejecución tras interrupción o cuota (`--simulado`). |
| `batuta abort <run_id>` | Aborta una ejecución y limpia el worktree y la rama (`--yes`). |
| `batuta doctor` | Comprueba el entorno sin consumir tokens (`--config`, `--base`, `--simulado`, `--skip-model-check`). |

### Códigos de salida

| Código | Significado |
|---|---|
| `0` | Terminada en `DONE` o abortada correctamente |
| `1` | Ejecución fallida |
| `2` | Error de uso o argumentos inválidos |
| `3` | Estado, registro o configuración corruptos |
| `4` | Fallo interno inesperado |
| `10` | Pausada esperando aprobación humana (`H0`–`H3`) |
| `11` | Pausada esperando respuesta (`NEEDS_INPUT`) |
| `12` | Pausada por cuota (`WAITING_QUOTA`) |

---

## Ejecutor `AntigravityRunner` (`agy 1.6.3`)

El runner por defecto para uso local con suscripción invoca el binario oficial `agy` (ejemplo completo en `docs/ejemplos/batuta.antigravity.yaml`).

- **Catálogo solo-Gemini (ADR 025):** los modelos configurados actualmente usan `gemini-helium-{low,medium,high,xhigh}` y `gemini-4-hydrogen-{low,medium,high,xhigh}`, compartiendo los buckets `gemini-5h` y `gemini-weekly`. La evidencia real del Hito 8 está en `docs/evidencias/hito-08-corrida-real.md`.
- **Términos de Servicio (ADR 021, enmienda 2026-12-24):** uso permitido estrictamente para **uso personal monousuario** ejecutando solo el binario oficial `agy` sin modificar (sin compartir cuentas, sin extraer tokens OAuth ni usarlo como proxy crudo). Para despliegues multiusuario o en VPS usa claves de API.
- **Riesgo residual de `--sandbox` (ADR 021):** `--sandbox` no confina el sistema de archivos. Ejecuta Batuta solo en repositorios cuyo entorno no exponga secretos de producción legibles.
- **Prueba real manual (fuera de `verify`):**
  ```bash
  RUN_REAL_AGY=1 npx vitest run packages/core/test/antigravityIntegracionReal.test.ts
  ```
  El modelo se puede ajustar con `BATUTA_AGY_MODELO` (por defecto `gemini-4-hydrogen-low`).

---

## Seguridad y Licencia

- **Licencia:** MIT — ver [LICENSE](LICENSE).
- **Seguridad:** reporta vulnerabilidades mediante *Private Vulnerability Reporting* en GitHub — ver [SECURITY.md](SECURITY.md).

---

## Captura de salidas reales de Claude Code (manual, fuera de `verify`)

El script `scripts/capturar-claude.js` invoca una vez al `architect` (solo
lectura) en un repositorio desechable con tope de $0.05 USD y guarda en
`packages/core/test/fixtures/claude-outputs/reales/` un JSON con la salida
CRUDA (stdout y stderr completos, ofuscados), el vector de argumentos exacto,
el código de salida, la duración y el resultado interpretado. No forma
parte de `npm run verify` ni gasta tokens en las pruebas (usan fixtures
sintéticos y un `claude` falso).

El modelo se lee de `BATUTA_MODELO` (por defecto: `claude-haiku-5-5`).
Con `--sin-esquema` la llamada omite `--json-schema`, para aislar si un
fallo viene de la salida estructurada. Si la salida no se interpreta, el
script conserva el directorio temporal con `llamada.log` y muestra su ruta.

Sin proxy (API directa de Anthropic):
```bash
set BATUTA_MODELO=claude-haiku-5-5
set ANTHROPIC_API_KEY=...
npm run capturar-claude
```

Con proxy local (por ejemplo Jan en `http://127.0.0.1:1337`): el nombre debe
ser el que el proxy entienda en ese slot, y se reenvían `ANTHROPIC_API_KEY` y
`ANTHROPIC_BASE_URL` al subproceso en entorno limpio:
```bash
set BATUTA_MODELO=mi-modelo-del-proxy
set ANTHROPIC_API_KEY=...
set ANTHROPIC_BASE_URL=http://127.0.0.1:1337
npm run capturar-claude
```
