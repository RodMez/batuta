import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolverDentro, sanitizarTaskIdParaArchivo } from "../src/index.js";

describe("rutasSeguras (WP-07b / C-07)", () => {
  it("sanitizarTaskIdParaArchivo preserva ids seguros y hashea los peligrosos", () => {
    expect(sanitizarTaskIdParaArchivo("SUB-01_a")).toBe("SUB-01_a");
    const hostil = sanitizarTaskIdParaArchivo("../../etc/passwd");
    expect(hostil).toMatch(/^[a-f0-9]{16}$/);
    expect(hostil).not.toContain("..");
    expect(hostil).not.toContain("/");
  });

  it("resolverDentro permite rutas internas y rechaza escapes por .. o prefijo", () => {
    const base = resolve("base-segura");
    expect(resolverDentro(base, "informes", "g.json")).toBe(
      join(base, "informes", "g.json"),
    );
    expect(() => resolverDentro(base, "..", "x")).toThrow(/escapa/i);
    expect(() => resolverDentro(base, "../base-segura-otra/x")).toThrow(/escapa/i);
    expect(() => resolverDentro(base, resolve("otra-raiz", "x"))).toThrow(/escapa/i);
  });
});
