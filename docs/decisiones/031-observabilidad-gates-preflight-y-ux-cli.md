# ADR 031 — Observabilidad de cuota y gates omitidos, chequeos de config sin efecto y UX de CLI (Auditoría P2, Lote 3)

- **Estado:** Aceptado (29 de diciembre de 2026)
- **Contexto:** Lote 3 de la auditoría P2 (`WP-24`, `WP-25`, `WP-26`, `WP-27`; hallazgos `C-17`, `C-18`, `C-19`, `C-32`, `C-38`).

## Contexto
La Fase 5 de la auditoría P2 detectó cuatro carencias de observabilidad y UX:
1. `status --json` no exponía los datos de pausa por cuota y `status.ts` leía `motor.json` dos veces en salida textual (`C-17`).
2. Cuando un gate fallaba y se detenía la suite, los gates restantes no quedaban registrados como omitidos ni en `InformeGates` ni en el evento `gate_ejecutado` (`C-19`).
3. `politica_comandos`, `specs_en_repo: false` y `notificaciones` personalizadas se aceptaban en `batuta.yaml` sin advertir ni bloquear pese a no tener efecto en el MVP (`C-18`).
4. `approve` solo imprimía `describirAprobacion` con `--rechazar` o `--solo-registrar`, y `motorResumen.ts` emitía textos legados `"hito 6 sin revisores"` / `"hito 6 sin push"` (`C-32`, `C-38`).

## Opciones consideradas
- **Contrato de `pausa_cuota` en `StatusJsonSchema` (`C-17`):**
  - Exponer `{ reset_time, bucket_ids, modelo } | null` solo cuando `estado === "WAITING_QUOTA"` (y `null` en cualquier otro estado), leyendo `motor.json` una sola vez dentro de `fichaEstado`.
- **Ubicación de `gates_omitidos` (`C-19`):**
  - Añadir `gates_omitidos: { nombre, motivo }[]` con `.default([])` en `InformeGatesSchema` (retrocompatible con informes previos) y como campo opcional en `GateEjecutadoPayloadSchema`, adjuntado únicamente al evento del gate que falla cuando hay omitidos.
- **Comparación de `notificaciones` en `preflight` (`C-18`):**
  - Exportar `DEFAULT_POLITICA_COMANDOS` y `DEFAULT_NOTIFICACIONES` desde `@batuta/core` para no duplicar constantes. En `notificaciones.eventos`, comparar como conjunto (`Set`) para no emitir falso aviso si solo cambia el orden.
- **Motivos de cierre en `motorResumen.ts` (`C-38`):**
  - Sustituir las referencias obsoletas a `"hito 6"` por `"revisores automáticos no incluidos en el MVP"` y `"push automático desactivado en el MVP"`.

## Decisión
1. Añadir `pausa_cuota` a `StatusJsonSchema` y reutilizar `ficha.pausa_cuota` en la salida textual de `status.ts`, eliminando la segunda lectura de `motor.json`.
2. Añadir `GateOmitidoSchema` y `gates_omitidos` en `InformeGatesSchema`, `ejecutarGates` y `crearPayloadGate(gate, informe.gates_omitidos)` (propagado en `motorSubtareas.ts` y `motorResumen.ts`).
3. Reportar en `preflight.ts`: `politica_comandos` no-default como `ERROR`, `specs_en_repo: false` como `AVISO` y `notificaciones` personalizadas como `AVISO`.
4. Anteponer `describirAprobacion` también en el flujo normal de `approve` y actualizar los motivos de `revision_completada` y `pr_creada` en `motorResumen.ts`.

## Consecuencias
- Los consumidores de `status --json` disponen del detalle completo de espera por cuota con la mitad de lecturas de `motor.json`.
- Los informes y eventos de fallo de gates documentan explícitamente qué gates no llegaron a ejecutarse.
- El usuario recibe error o aviso inmediato si configura campos de `batuta.yaml` aún no implementados en el MVP.
- `approve` muestra siempre qué puerta, ruta y hash se aprueban antes del siguiente estado, y el registro de eventos deja de referenciar al "hito 6".
