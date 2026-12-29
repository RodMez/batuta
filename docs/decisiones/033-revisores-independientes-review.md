# ADR 033: Revisores independientes en `CHECKPOINT → REVIEW`

- **Estado:** Aceptado (Hito 12 — spec revisada con Neon `neon_high` y aprobada por el usuario)
- **Fecha:** 29 de diciembre de 2026
- **Relacionados:** 002 (Zod), 011 (cero confianza en autoinformes), 021 (AntigravityRunner), 025 (enrutamiento solo-Gemini), 026 (`architect` y solo lectura), 028 (gates por fase), spec `docs/specs/hito-12-revisores.md`.

## Contexto

Tras cerrar la Fase 1 (MVP) y las auditorías P0/P1/P2 (`ADR 029`–`032`), `motorResumen.ts` emitía `revision_completada` y `pr_creada` juntos en `CHECKPOINT` con `omitida: true`. Los roles (`code-reviewer`, `security-reviewer`, `database-reviewer`) y el alias `modelos.revisores` ya existían, pero no había contrato Zod, plantillas, guardia de solo lectura reutilizable ni ejecución real en `REVIEW`.

## Opciones consideradas

1. **Política ante hallazgos en Hito 12:**
   - *Opción A (elegida):* implementar `"informar"` (default) y `"bloquear"`, dejando `"corregir"` automático para Hito 12b tras recabar evidencia real de falsos positivos y consumo de cuota.
   - *Opción B:* incluir bucle automático `REV-FIX-<ronda>`, descartada por complejidad y riesgo de gasto excesivo en `agy`.
2. **Default de `revision.politica` cuando `revision.habilitada: true`:**
   - *`"informar"` (elegido):* coherente con la revisión intra-proveedor Gemini (`ADR 025`), entrega el informe completo en `summary.md` y `aprobacion-H3.md` para decisión humana en `H3`.
   - *`"bloquear"`:* disponible por configuración; falla cerrado sin revertir commits ante veredicto efectivo `bloqueante`.
3. **Obtención del diff:**
   - Añadir `obtenerDiff?` opcional en `ModuloGit` (compatibilidad con mocks existentes), validando `commitBase` con `rev-parse --verify`, excluyendo lockfiles por nombre en el patch filtrado (inmune a quirks de pathspec en Git 2.51), fijando `limiteSalidaBytes: 4 MiB`, normalizando a LF, ofuscando secretos conocidos y truncando por límite de línea UTF-8 a `200 KiB`.

## Decisión

1. **Configuración retrocompatible (`batuta.yaml`, `version_esquema: 1`):** bloque opcional `revision` (`habilitada: false` por defecto, `revisores` sin duplicados, `patrones_bd`, `politica: "informar" | "bloquear"`). Sin `max_rondas` muerto hasta Hito 12b. `database-reviewer` se omite si ninguna ruta relativa segura del diff coincide con `patrones_bd`.
2. **Contrato `ReviewerOutputSchema` (`tipoEsquemaSalida: "reviewer"`):** `strictObject` con `veredicto`, `resumen` y `hallazgos[]`, `superRefine` de coherencia y elevación determinista (`calcularVeredictoEfectivo`, `consolidarVeredictoRonda`).
3. **Transición limpia `CHECKPOINT → REVIEW` y bloqueo a prueba de caídas:** `CHECKPOINT` solo emite `revision_completada` (con `aplicarUsoOpcional` en `reducer.ts`); `REVIEW` emite `pr_creada` (`omitida: true`) o completa el `fallarEjecucion` pendiente si `politica === "bloquear"` y `veredictoConsolidado === "bloqueante"`. `gatesFinalesClave` combina `ultimoCommit` y hash de los gates finales.
4. **Solo lectura, cuota y contabilidad:** se extrae `motorSoloLectura.ts` (`filtrarCambiosReales`, `huellaCambios`, `esRutaRelativaSegura`) reutilizado por `architect` y revisores. Cada revisor valida huella antes y después (incluso con `exito === false`), admite 1 reintento por `salida_invalida` **acumulando uso y costo de ambos intentos**, pausa en `WAITING_QUOTA` (`retomarEn: "CHECKPOINT"`) sin registrar uso del intento pausado y persiste resultados en `progreso.revision` + `reports/revision-ronda-1.json`.
5. **Motivo de omisión actualizado:** `"revisores automáticos deshabilitados en configuración"`.
6. **`preflight`:** aviso no bloqueante si `revision.habilitada === true` y `modelos.revisores` coincide con `software-engineer.media` o `alta`.

## Consecuencias

- Positivas: cero impacto en `batuta.yaml` existentes ni en `EVENT_TYPES`; revisión real con guardia de solo lectura, reanudación idempotente, `state.json` con costo de revisores y visibilidad en `H3`.
- Negativas: añade hasta 2–3 llamadas en serie (más 1 reintento máximo por `salida_invalida`) al activar `revision.habilitada: true`. La revisión automática `"corregir"` queda pendiente para Hito 12b.
