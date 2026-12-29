# Brief 04: Filtros opcionales y consulta acotada en `GET /api/audit`

## Contexto del Proyecto
En CuotaMoto, `src/app/api/audit/route.ts` expone `GET /api/audit?limit=200` (solo `admin`). Actualmente:
1. No admite filtrar registros por `entidad`, `accion` ni `userId`.
2. Lee la tabla `users` completa en cada petición (`db.select(...).from(users)`) en lugar de consultar únicamente los `userId` presentes en las filas devueltas.

Ya existe `tests/api-audit.test.ts` en `HEAD` (`32a512b`) cubriendo autorización `401`/`403`, clamping/default de `limit`, ordenamiento descendente por `ts` y resolución de `userName`.

## Objetivo
Añadir filtros opcionales retrocompatibles (`entidad`, `accion`, `userId`) y optimizar la resolución de `userName` usando `inArray` sobre los `userId` únicos devueltos, extrayendo el parseo puro de query params a un helper dedicado en `src/lib/audit-query.ts`.

## Requisitos

### 1. Helper puro `src/lib/audit-query.ts`
Exportar una función pura `parseAuditQuery(searchParams: URLSearchParams)` que devuelva:
```ts
export interface AuditQuery {
  limit: number;
  entidad: string | null;
  accion: string | null;
  userId: string | null;
}
```
Reglas:
- `limit`: `Math.min(Math.max(Number(searchParams.get("limit")) || 200, 1), 1000)` (exactamente el comportamiento actual: ausente, vacío, no numérico o `0` → `200`; negativos → `1`; mayores a `1000` → `1000`).
- `entidad`, `accion`, `userId`: aplicar `.trim()`; si el parámetro está ausente o queda vacío, devolver `null`.
- Sin efectos secundarios ni imports de base de datos o framework.

### 2. Ruta `src/app/api/audit/route.ts`
- Conservar `runtime = "nodejs"`, `dynamic = "force-dynamic"` y `await requireRole("admin")` al inicio (devolviendo la `Response` `401`/`403` si rechaza).
- Reemplazar el cálculo inline de `limit` por `const query = parseAuditQuery(searchParams);`.
- Construir las condiciones de `auditLog` con `eq` y `and` de `drizzle-orm` solo para los filtros no nulos (`query.entidad`, `query.accion`, `query.userId`), manteniendo `orderBy(desc(auditLog.ts)).limit(query.limit)`.
- Resolver `userName` consultando en `users` (`id`, `name`, `telefono`) **únicamente** los `userId` únicos no nulos presentes en `rows` mediante `inArray(users.id, userIds)` (si `userIds.length === 0`, omitir la consulta a `users`).
- Mantener exactamente el formato de respuesta `{ audit: [...] }` y la regla `u.name ?? u.telefono ?? u.id` (y `r.userId` como respaldo si el usuario no existe, `null` si `r.userId` es `null`).

### 3. Pruebas `tests/api-audit.test.ts`
- Conservar **todos** los casos de prueba existentes (autorización `401`/`403`, `limit`, orden descendente y 4 casos de `userName`).
- Añadir pruebas nuevas para:
  - Filtrar por `entidad`, por `accion` y por `userId` individualmente.
  - Combinar múltiples filtros simultáneamente (`?entidad=...&accion=...&userId=...`).
  - Valores vacíos o de solo espacios (`?entidad=%20%20&accion=`) se ignoran y no filtran filas.
  - Combinación de filtros que no coincide con ninguna fila (incluido el caso `rows` vacío sin `userIds`) devuelve `{ audit: [] }` con estado `200`.
  - Mantener aislamiento por `id`/timestamps futuros (`2099-...`) y limpieza en `afterEach` con `inArray` (sin `delete` globales; `fileParallelism: false`).

## Archivos Permitidos
- `src/lib/audit-query.ts` (nuevo)
- `src/app/api/audit/route.ts` (modificar)
- `tests/api-audit.test.ts` (modificar)

## Archivos Prohibidos
- `src/app/api/*` distintos de `src/app/api/audit/route.ts`
- `vitest.config.mts`, `package.json`, `package-lock.json`
- `.env*`, `data/*`, `drizzle/*`
- `Dockerfile`, `docker-compose.yml`, `docker-entrypoint.sh`, `README_COOLIFY.md`, `scripts/backup.mjs`, `scripts/migrate.mjs`, `.github/workflows/`

## Criterios de Aceptación
1. Solo se crean/modifican `src/lib/audit-query.ts`, `src/app/api/audit/route.ts` y `tests/api-audit.test.ts`.
2. Comportamiento 100 % retrocompatible cuando no se envían filtros.
3. Filtros `entidad`, `accion` y `userId` funcionan de forma individual y combinada; la consulta a `users` usa `inArray` solo para los `userId` devueltos (y se omite si no hay ninguno).
4. Los gates `lint`, `typecheck`, `test:coverage` (umbral >= 55 %) y `build` pasan con código `0`.
