import { describe, expect, it } from "vitest";
import {
  ArchitectPlanOutputJsonSchema,
  parseBatutaConfig,
  parseCheckpoint,
  parseEvent,
  parseGuion,
  parsePlan,
  parseRunState,
  VERSION_ESQUEMA_SOPORTADA,
} from "../src/index.js";

describe("version_esquema soportada (WP-22 / C-41)", () => {
  it("acepta versión 1 u omitida y rechaza versiones futuras o desconocidas en todos los esquemas", () => {
    expect(VERSION_ESQUEMA_SOPORTADA).toBe(1);

    const cfgBase = {
      proyecto: "repo",
      gates: [{ nombre: "ok", comando: "node -v", timeout_seg: 10 }],
    };
    expect(parseBatutaConfig(cfgBase).version_esquema).toBe(1);
    expect(() => parseBatutaConfig({ ...cfgBase, version_esquema: 2 })).toThrow(
      /version_esquema.*no soportada/i,
    );

    const evBase = {
      id: "E-000001",
      run_id: "RUN-2026-12-29-001",
      ts: "2026-12-29T00:00:00.000Z",
      tipo: "ejecucion_iniciada",
      payload: {},
    };
    expect(parseEvent(evBase).version_esquema).toBe(1);
    expect(() => parseEvent({ ...evBase, version_esquema: 2 })).toThrow(
      /version_esquema.*no soportada/i,
    );

    const stateBase = {
      run_id: "RUN-2026-12-29-001",
      estado: "INTAKE",
    };
    expect(parseRunState(stateBase).version_esquema).toBe(1);
    expect(() => parseRunState({ ...stateBase, version_esquema: 99 })).toThrow(
      /version_esquema.*no soportada/i,
    );

    const ckBase = {
      run_id: "RUN-2026-12-29-001",
      ultimo_evento: 1,
      estado: stateBase,
      commit: null,
    };
    expect(parseCheckpoint(ckBase).version_esquema).toBe(1);
    expect(() => parseCheckpoint({ ...ckBase, version_esquema: 2 })).toThrow(
      /version_esquema.*no soportada/i,
    );

    const planBase = {
      subtareas: [
        {
          id: "S1",
          titulo: "Subtarea 1",
          archivos: ["a.ts"],
          criterios: ["c1"],
          complejidad: "baja",
        },
      ],
    };
    expect(parsePlan(planBase).version_esquema).toBe(1);
    expect(() => parsePlan({ ...planBase, version_esquema: 2 })).toThrow(
      /version_esquema.*no soportada/i,
    );

    const guionBase = { llamadas: [{}] };
    expect(parseGuion(guionBase).version_esquema).toBe(1);
    expect(() => parseGuion({ ...guionBase, version_esquema: 2 })).toThrow(
      /version_esquema.*no soportada/i,
    );

    // También verifica compatibilidad con JSON Schema de architect_plan
    expect(JSON.stringify(ArchitectPlanOutputJsonSchema)).toContain("version_esquema");
  });
});
