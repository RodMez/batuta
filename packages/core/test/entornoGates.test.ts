import { describe, expect, it } from "vitest";
import {
  MARCADOR_ENTORNO_REDACTADO,
  esReferenciaEntorno,
  parseBatutaConfig,
  redactarEntornoGates,
  resolverEntornoGates,
  sanitizarConfigPersistida,
  tieneValoresRedactados,
} from "../src/index.js";

describe("entornoGates (funciones puras)", () => {
  it("reconoce referencias ${VAR} y redacta literales", () => {
    expect(esReferenciaEntorno("${MI_TOKEN}")).toBe(true);
    expect(esReferenciaEntorno("secreto-literal")).toBe(false);
    expect(esReferenciaEntorno("${123}")).toBe(false);

    const redactado = redactarEntornoGates({
      DB_URL: "file:./test.db",
      TOKEN: "${MI_TOKEN}",
    });
    expect(redactado).toEqual({
      DB_URL: MARCADOR_ENTORNO_REDACTADO,
      TOKEN: "${MI_TOKEN}",
    });
    expect(tieneValoresRedactados(redactado)).toBe(true);
    expect(tieneValoresRedactados({ TOKEN: "${MI_TOKEN}" })).toBe(false);
  });

  it("sanitiza config y resuelve referencias desde envActual", () => {
    const base = parseBatutaConfig({
      proyecto: "repo",
      entorno_gates: { LITERAL: "abc", REF: "${X_VAR}" },
      gates: [{ nombre: "check", comando: "echo ok", timeout_seg: 10 }],
    });
    const cfg = sanitizarConfigPersistida(base);
    expect(cfg.entorno_gates).toEqual({
      LITERAL: MARCADOR_ENTORNO_REDACTADO,
      REF: "${X_VAR}",
    });
    const r = resolverEntornoGates(
      { A: "${PRESENTE}", B: "${AUSENTE}", C: MARCADOR_ENTORNO_REDACTADO, D: "ok" },
      { PRESENTE: "valor-real" },
    );
    expect(r.resuelto).toEqual({ A: "valor-real", D: "ok" });
    expect(r.faltantes).toEqual(["AUSENTE", "C"]);
  });
});
