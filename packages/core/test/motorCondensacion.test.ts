import { describe, expect, it } from "vitest";
import {
  condensarTextoDeterminista,
  construirResumenEventos,
  estimarTokens,
  extraerInvariantes,
  necesitaCondensacion,
  type BatutaEvent,
} from "../src/index.js";

function ev(id: string, tipo: BatutaEvent["tipo"], paso?: string, payload: Record<string, unknown> = {}): BatutaEvent {
  return {
    version_esquema: 1,
    id,
    run_id: "RUN-1",
    ts: "2026-12-31T12:00:00.000Z",
    tipo,
    ...(paso ? { paso } : {}),
    payload,
  };
}

describe("motorCondensacion (Hito 14)", () => {
  it("estima tokens de forma conservadora y detecta umbral contra alias.ventana con margen 0.85", () => {
    const corto = "hola mundo";
    expect(estimarTokens(corto)).toBeGreaterThan(0);
    expect(necesitaCondensacion(corto, 1000, 0.6)).toBe(false);

    const largo = "a".repeat(2000); // ~572 tokens
    // ventana 1000 * 0.85 * 0.6 = 510 -> debe condensar
    expect(necesitaCondensacion(largo, 1000, 0.6)).toBe(true);
    expect(necesitaCondensacion(largo, 10000, 0.6)).toBe(false);
  });

  it("preserva invariantes de seguridad y requisitos R-* al condensar", () => {
    const texto = [
      "# Spec",
      "R-1: Nunca exponer tokens ni credenciales.",
      "Archivos permitidos: src/auth.ts",
      "PROHIBIDO modificar .github/workflows/ci.yml.",
      ...Array.from({ length: 80 }, (_, i) => `Detalle relleno línea ${i}: ${"x".repeat(40)}`),
      "Nota final importante: validar UTF-8.",
    ].join("\n");

    const invariantes = extraerInvariantes(texto);
    expect(invariantes.some((l) => l.includes("R-1:"))).toBe(true);
    expect(invariantes.some((l) => l.includes("PROHIBIDO"))).toBe(true);

    const condensado = condensarTextoDeterminista(texto, 200);
    expect(condensado).toContain("[CONDENSADO");
    expect(condensado).toContain("Invariantes preservados");
    expect(condensado).toContain("R-1:");
    expect(condensado).toContain("PROHIBIDO modificar .github/workflows/ci.yml.");
    expect(condensado).toContain("Nota final importante");
    expect(estimarTokens(condensado)).toBeLessThanOrEqual(220);
  });

  it("devuelve el texto intacto cuando ya cabe en el presupuesto", () => {
    const breve = "# Spec\nCorta y clara.";
    expect(condensarTextoDeterminista(breve, 500)).toBe(breve);
  });

  it("resume eventos deduplicando ruido y conservando el último fallo/bloqueo", () => {
    const eventos: BatutaEvent[] = [
      ev("e1", "ejecucion_iniciada"),
      ev("e2", "gate_ejecutado", "S1", { nombre: "lint", resultado: "pasa" }),
      ev("e3", "gate_ejecutado", "S1", { nombre: "lint", resultado: "pasa" }),
      ev("e4", "gate_ejecutado", "S1", { nombre: "lint", resultado: "pasa" }),
      ev("e5", "advertencia", "S1", { mensaje: "aviso repetido" }),
      ev("e6", "ejecucion_fallida", "S1", { motivo: "timeout en tests" }),
    ];
    const resumen = construirResumenEventos(eventos, 800);
    expect(resumen).toContain("gate_ejecutado(S1) x3");
    expect(resumen).toContain("Último fallo/bloqueo");
    expect(resumen).toContain("timeout en tests");
  });
});
