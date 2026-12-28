# Brief 03: Pruebas automatizadas para `GET /api/audit`

## Contexto del Proyecto
En CuotaMoto, todas las demás rutas de negocio de `src/app/api/` ya cuentan con un archivo de pruebas dedicado en `tests/` (por ejemplo `tests/api-clients.test.ts`, `tests/api-vehicles.test.ts`, `tests/api-caja.test.ts` y `tests/api-health.test.ts`). La única ruta de negocio que aún carece de archivo dedicado es:

- `src/app/api/audit/route.ts`

Actualmente `tests/audit.test.ts` prueba el helper interno `audit()` (`src/server/db/audit.ts`), pero no prueba el endpoint HTTP `GET /api/audit`.

## Objetivo
Crear `tests/api-audit.test.ts` para cubrir el comportamiento completo de `GET /api/audit` (`src/app/api/audit/route.ts`), sin modificar rutas de API ni bajar el umbral de cobertura existente (`lines: 55, statements: 55` en `vitest.config.mts`).

## Requisitos de `tests/api-audit.test.ts`
Cubrir los siguientes casos contra `GET(req)` de `@/app/api/audit/route`:

1. **Autorización (`requireRole("admin")`)**:
   - Retorna la respuesta `401` si `requireRole` rechaza con `401`.
   - Retorna la respuesta `403` si `requireRole` rechaza con `403` (p. ej. roles `cobrador`, `conductor`, `viewer`).
2. **Parámetro `limit`**:
   - Sin parámetro `limit`, valor vacío, no numérico (`abc`) o `0`, aplica el valor por defecto (`200`) y no falla.
   - Valores negativos (p. ej. `limit=-5`) se acotan al mínimo permitido (`1`).
   - Valores mayores a `1000` (p. ej. `limit=5000`) se acotan a `1000` (verificar que acepta el parámetro sin error).
   - Un límite válido pequeño (p. ej. `limit=2`) devuelve exactamente 2 filas ordenadas de la más reciente a la más antigua (`desc(auditLog.ts)`).
3. **Resolución de `userName`**:
   - Si `userId` corresponde a un usuario existente con `name`, devuelve `u.name`.
   - Si `userId` corresponde a un usuario existente sin `name` pero con `telefono`, devuelve `u.telefono`.
   - Si `userId` no existe en la tabla `users`, respalda `userName` con el propio `userId`.
   - Si `userId` es `null`, devuelve `userName: null`.
4. **Convenciones del repositorio**:
   - Seguir el patrón de `tests/api-clients.test.ts` (`vi.hoisted`, `vi.mock("@/server/authz", ...)`, `migrateTestDb()` en `beforeAll`, `mockReset()` en `beforeEach`).
   - Usar los helpers de `tests/helpers.ts` cuando aplique e insertar registros de prueba aislados (filtrando o limpiando sin interferir con otras suites; mantener `fileParallelism: false`).
   - No ejecutar tests ni comandos desde el agente si el sandbox bloquea la terminal; los gates del motor ejecutarán `lint`, `typecheck`, `test:coverage` y `build`.

## Archivos Permitidos
- `tests/api-audit.test.ts`

## Archivos Prohibidos
- `src/app/api/*` (no modificar la ruta de producción)
- `vitest.config.mts`, `package.json`, `package-lock.json`
- `.env*`, `data/*`, `drizzle/*`
- `Dockerfile`, `docker-compose.yml`, `docker-entrypoint.sh`, `README_COOLIFY.md`, `scripts/backup.mjs`, `scripts/migrate.mjs`, `.github/workflows/`

## Criterios de Aceptación
1. `tests/api-audit.test.ts` cubre autorización (`401`/`403`), clamping y default de `limit`, ordenamiento descendente por `ts`, y los 4 casos de `userName`.
2. `npm run lint`, `npm run typecheck`, `npm run test:coverage` (umbral >= 55 %) y `npm run build` pasan con código `0`.
3. Solo se crea `tests/api-audit.test.ts` (ningún cambio fuera del alcance).
