import { describe, expect, it } from "vitest";
import {
  AgenteCompletadoPayloadSchema,
  UsoCostoOpcionalPayloadSchema,
  applyEvent,
  estadoInicial,
  rebuildState,
  type BatutaEvent,
} from "../src/index.js";

const RUN = "RUN-2026-10-09-001";
const TS = "2026-10-09T12:00:00.000Z";

let contador = 0;

function evento(
  tipo: BatutaEvent["tipo"],
  extra: Partial<BatutaEvent> = {},
): BatutaEvent {
  contador += 1;
  return {
    version_esquema: 1,
    id: `E-${String(contador).padStart(6, "0")}`,
    run_id: RUN,
    ts: TS,
    tipo,
    payload: {},
    ...extra,
  };
}

function oportunidad(): BatutaEvent {
  return evento("ejecucion_iniciada");
}

describe("reductor puro (CA-3, CA-4)", () => {
  it("reconstruye el ciclo de vida con reintento, entrada y aprobación", () => {
    const eventos: BatutaEvent[] = [
      oportunidad(),
      evento("aprobacion_solicitada", { payload: { puerta: "H0" } }),
      evento("aprobacion_otorgada", { payload: { puerta: "H0" } }),
      evento("spec_creada"),
      evento("aprobacion_solicitada", { payload: { puerta: "H1" } }),
      evento("aprobacion_otorgada", { payload: { puerta: "H1" } }),
      evento("plan_creado"),
      evento("subtarea_iniciada"),
      evento("agente_completado", {
        payload: { costo_usd: 0.4, modelo: "m-fuerte" },
      }),
      evento("gate_ejecutado"),
      evento("reintento_programado"),
      evento("subtarea_iniciada"),
      evento("agente_completado", {
        payload: { costo_usd: 0.6, modelo: "m-fuerte" },
      }),
      evento("checkpoint_creado"),
      evento("entrada_requerida"),
      evento("entrada_recibida", { payload: { retomar_en: "CHECKPOINT" } }),
      evento("revision_completada"),
      evento("pr_creada"),
      evento("aprobacion_solicitada", { payload: { puerta: "H3" } }),
      evento("aprobacion_otorgada", { payload: { puerta: "H3" } }),
      evento("ejecucion_completada"),
    ];
    const estado = rebuildState(eventos);
    expect(estado).toMatchObject({
      run_id: RUN,
      estado: "DONE",
      puerta_pendiente: null,
      presupuesto_acumulado_usd: 1,
      modelo_activo: "m-fuerte",
      actualizada_en: TS,
    });
  });

  it("el límite alcanzado interrumpe en FAILED", () => {
    const estado = rebuildState([
      oportunidad(),
      evento("limite_alcanzado", { payload: { limite: "tokens_por_ejecucion" } }),
    ]);
    expect(estado.estado).toBe("FAILED");
  });

  it("admite campos extra en los payloads tipados", () => {
    const trasSubtarea = applyEvent(
      rebuildState([oportunidad(), evento("spec_creada"), evento("plan_creado")]),
      evento("subtarea_iniciada"),
    );
    expect(trasSubtarea.estado).toBe("IMPLEMENT");
    const verificado = applyEvent(trasSubtarea, evento("agente_completado", {
      payload: { costo_usd: 1, modelo: "m", tokens: 500 },
    }));
    expect(verificado.presupuesto_acumulado_usd).toBe(1);
  });

  it("rechaza el plan creado directamente en INTAKE", () => {
    expect(() =>
      rebuildState([oportunidad(), evento("plan_creado")]),
    ).toThrow(/Transición imposible.*plan_creado.*INTAKE/);
  });

  it("rechaza un segundo ejecucion_iniciada y un inicio ausente", () => {
    expect(() =>
      applyEvent(estadoInicial(RUN), oportunidad()),
    ).toThrow(/primer evento/);
    expect(() => rebuildState([evento("spec_creada")])).toThrow(
      /primer evento debe ser ejecucion_iniciada/,
    );
    expect(() => rebuildState([])).toThrow(/Registro vacío/);
  });

  it("rechaza eventos tras el terminal y run_id ajeno", () => {
    const hecho = rebuildState([
      oportunidad(),
      evento("ejecucion_fallida"),
    ]);
    expect(hecho.estado).toBe("FAILED");
    expect(() => applyEvent(hecho, evento("spec_creada"))).toThrow(
      /terminó en FAILED/,
    );
    expect(() =>
      applyEvent(estadoInicial(RUN), evento("spec_creada", { run_id: "RUN-otra" })),
    ).toThrow(/run_id/);
  });

  it("rechaza aprobaciones incoherentes", () => {
    expect(() =>
      rebuildState([
        oportunidad(),
        evento("aprobacion_solicitada", { payload: { puerta: "H1" } }),
      ]),
    ).toThrow(/corresponde pedir H0/);
    expect(() =>
      rebuildState([
        oportunidad(),
        evento("aprobacion_solicitada", { payload: { puerta: "H0" } }),
        evento("aprobacion_otorgada", { payload: { puerta: "H1" } }),
      ]),
    ).toThrow(/pendiente es H0/);
    expect(() =>
      rebuildState([oportunidad(), evento("aprobacion_otorgada", { payload: { puerta: "H0" } })]),
    ).toThrow(/ninguna puerta pendiente/);
  });

  it("rechaza payloads tipados inválidos con su ruta", () => {
    const base = rebuildState([
      oportunidad(),
      evento("spec_creada"),
      evento("plan_creado"),
      evento("subtarea_iniciada"),
    ]);
    expect(() =>
      applyEvent(base, evento("agente_completado", { payload: { modelo: "m" } })),
    ).toThrow(/costo_usd/);
    expect(() =>
      applyEvent(
        applyEvent(base, evento("entrada_requerida")),
        evento("entrada_recibida", { payload: { retomar_en: "DONE" } }),
      ),
    ).toThrow(/terminal DONE/);
  });

  it("valida payload de pausa por cuota con Zod (A-04)", () => {
    const base = rebuildState([
      oportunidad(),
      evento("spec_creada"),
      evento("plan_creado"),
      evento("subtarea_iniciada"),
    ]);
    const pausado = applyEvent(
      base,
      evento("ejecucion_pausada_por_cuota", {
        payload: { reset_time: null, buckets_bajo_umbral: ["3p-5h"] },
      }),
    );
    expect(pausado.estado).toBe("WAITING_QUOTA");
    expect(() =>
      applyEvent(
        base,
        evento("ejecucion_pausada_por_cuota", {
          payload: { buckets_bajo_umbral: "no-es-array" },
        }),
      ),
    ).toThrow(/payload inválido/);
  });

  it("ejecucion_reanudada sin retomar_en conserva WAITING_QUOTA (G-04)", () => {
    const base = rebuildState([
      oportunidad(),
      evento("spec_creada"),
      evento("plan_creado"),
      evento("subtarea_iniciada"),
      evento("ejecucion_pausada_por_cuota", {
        payload: { reset_time: null, buckets_bajo_umbral: [] },
      }),
    ]);
    expect(base.estado).toBe("WAITING_QUOTA");
    const trasInfra = applyEvent(
      base,
      evento("ejecucion_reanudada", { payload: { eventos_reproducidos: 5 } }),
    );
    expect(trasInfra.estado).toBe("WAITING_QUOTA");
    const trasMotor = applyEvent(
      base,
      evento("ejecucion_reanudada", {
        payload: { retomar_en: "IMPLEMENT", motivo: "reanudacion de cuota" },
      }),
    );
    expect(trasMotor.estado).toBe("IMPLEMENT");
  });

  it("WP-12a (C-13, C-16): valida tokens opcionales en AgenteCompletado y UsoCostoOpcional", () => {
    expect(
      AgenteCompletadoPayloadSchema.parse({ costo_usd: 0.1, modelo: "m" }),
    ).toEqual({ costo_usd: 0.1, modelo: "m" });
    expect(
      AgenteCompletadoPayloadSchema.parse({
        costo_usd: 0.2,
        modelo: "m",
        tokens_entrada: 120,
        tokens_salida: 30,
        turnos: 2,
      }),
    ).toMatchObject({ tokens_entrada: 120, tokens_salida: 30, turnos: 2 });
    expect(
      AgenteCompletadoPayloadSchema.safeParse({
        costo_usd: 0.1,
        modelo: "m",
        tokens_entrada: -1,
      }).success,
    ).toBe(false);
    expect(UsoCostoOpcionalPayloadSchema.parse({})).toEqual({});
    expect(
      UsoCostoOpcionalPayloadSchema.parse({ costo_usd: 0.05, modelo: "m-b" }),
    ).toEqual({ costo_usd: 0.05, modelo: "m-b" });
  });

  it("WP-12b (C-13): contexto_resumido y entrada_requerida acumulan costo_usd y modelo si están presentes", () => {
    const base = rebuildState([
      oportunidad(),
      evento("spec_creada"),
      evento("plan_creado"),
      evento("subtarea_iniciada"),
    ]);
    const trasResumen = applyEvent(
      base,
      evento("contexto_resumido", {
        payload: { costo_usd: 0.12, modelo: "m-resumen", continuacion: 1 },
      }),
    );
    expect(trasResumen.presupuesto_acumulado_usd).toBe(0.12);
    expect(trasResumen.modelo_activo).toBe("m-resumen");

    const trasResumenViejo = applyEvent(
      trasResumen,
      evento("contexto_resumido", { payload: { continuacion: 2 } }),
    );
    expect(trasResumenViejo.presupuesto_acumulado_usd).toBe(0.12);
    expect(trasResumenViejo.modelo_activo).toBe("m-resumen");

    const trasEntrada = applyEvent(
      trasResumenViejo,
      evento("entrada_requerida", {
        payload: { pregunta: "?", costo_usd: 0.08, modelo: "m-pregunta" },
      }),
    );
    expect(trasEntrada.estado).toBe("WAITING_INPUT");
    expect(trasEntrada.presupuesto_acumulado_usd).toBe(0.2);
    expect(trasEntrada.modelo_activo).toBe("m-pregunta");
  });

  it("permite gate_ejecutado en CHECKPOINT solo con paso FINAL (ADR 028)", () => {
    const enCheckpoint = rebuildState([
      oportunidad(),
      evento("spec_creada"),
      evento("plan_creado"),
      evento("subtarea_iniciada"),
      evento("agente_completado", { payload: { costo_usd: 0.01, modelo: "m" } }),
      evento("checkpoint_creado"),
    ]);
    expect(enCheckpoint.estado).toBe("CHECKPOINT");
    const trasGateFinal = applyEvent(
      enCheckpoint,
      evento("gate_ejecutado", { paso: "FINAL" }),
    );
    expect(trasGateFinal.estado).toBe("CHECKPOINT");
    expect(() =>
      applyEvent(enCheckpoint, evento("gate_ejecutado", { paso: "SUB-01" })),
    ).toThrow(/CHECKPOINT/);
  });

  it("Hito 12: revision_completada acumula costo_usd y modelo_activo opcionales", () => {
    const enCheckpoint = rebuildState([
      oportunidad(),
      evento("spec_creada"),
      evento("plan_creado"),
      evento("subtarea_iniciada"),
      evento("agente_completado", { payload: { costo_usd: 0.05, modelo: "m-impl" } }),
      evento("checkpoint_creado"),
    ]);
    const trasRevision = applyEvent(
      enCheckpoint,
      evento("revision_completada", {
        payload: { omitida: false, veredicto: "aprobado", costo_usd: 0.03, modelo: "m-rev" },
      }),
    );
    expect(trasRevision.estado).toBe("REVIEW");
    expect(trasRevision.presupuesto_acumulado_usd).toBe(0.08);
    expect(trasRevision.modelo_activo).toBe("m-rev");
  });
});
