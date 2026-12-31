# ADR 037: `batuta run --issue <N>` mediante `TaskSource` de GitHub

- **Estado:** Aceptado (Hito 15 — Fase 2: Calidad)
- **Fecha:** 31 de diciembre de 2026
- **Relacionados:** 035 (`httpSeguro.ts`), §17 de `docs/diseno.md`.

## Contexto

La Fase 2 requiere aceptar un issue puntual bajo demanda (`batuta run --issue <N>`) como `brief.md`, garantizando la regla de confianza de §17 y protegiendo contra prompt injection, redirecciones SSRF y fugas del token de GitHub.

## Decisión

1. **Interfaz `TaskSource` + `GithubIssueTaskSource` (`taskSource.ts`):**
   - Reutiliza `FetchLike` y `asegurarUrlHttps` de `httpSeguro.ts` (`redirect: "error"`, timeout de `10 s`, cero dependencias nuevas).
   - Rechaza Pull Requests y números/repos malformados.
2. **Regla de confianza fail-closed (§17):**
   - Acepta si `issue.user.login` es el propietario o `author_association === "OWNER"`.
   - En caso contrario, si tiene la etiqueta de confianza (`"batuta"` por defecto), pagina `/issues/<N>/events?per_page=100` validando que cada enlace `Link: rel="next"` conserve el mismo `origin` HTTPS (tope `10` páginas), ordena por `(created_at, id)` y exige que el **último** evento `labeled`/`unlabeled` sea `labeled` por el propietario.
3. **Mitigación de prompt injection:**
   - Título y cuerpo se ofuscan (`ofuscarSecretos`), se recortan (`32 KiB`) y se delimitan con un nonce aleatorio (`<DATOS_ISSUE_...>`) marcados como datos no confiables dentro de `brief.md`.
4. **CLI (`batuta run --issue <N>`):**
   - Exclusivo con `<brief.md>` y `--spec`/`--plan`. Lee `--github-repo` (o `BATUTA_GITHUB_REPO`), `--etiqueta-confianza` y `BATUTA_GITHUB_TOKEN` / `GITHUB_TOKEN`.

## Consecuencias

- Positivas: soporte seguro de issues bajo demanda, 100 % verificable sin red y compatible con cualquier flujo de `brief.md`.
- Negativas: no incluye vigilancia/polling automático de issues (eso corresponde a la Fase 3).
