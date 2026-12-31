import { describe, expect, it } from "vitest";
import {
  construirCorreccionPendiente,
  formatearFeedbackCorreccion,
  hayRegresionHallazgos,
  seleccionarArchivosCorreccion,
  sumarUsoHistorialRevision,
  type ProgresoRevision,
} from "../src/index.js";

function rondaEjemplo(
  ronda: number,
  hallazgos: Array<{
    severidad: "critica" | "alta" | "media" | "baja" | "info";
    archivo: string;
    linea?: number;
    titulo: string;
    descripcion: string;
    sugerencia?: string;
  }>,
  tokens = { entrada: 1000, salida: 500, usd: 0.02, modelo: "gemini-helium-high" },
): ProgresoRevision {
  return {
    ronda,
    commitRevisado: `commit-${ronda}`,
    rondaCompletada: true,
    veredictoConsolidado: hallazgos.some((h) => h.severidad === "critica")
      ? "bloqueante"
      : hallazgos.some((h) => h.severidad === "alta")
        ? "cambios_requeridos"
        : "aprobado",
    informeRuta: `reports/revision-ronda-${ronda}.json`,
    resultados: [
      {
        rol: "code-reviewer",
        estado: "completado",
        modelo: tokens.modelo,
        veredictoEfectivo: hallazgos.some((h) => h.severidad === "critica")
          ? "bloqueante"
          : hallazgos.some((h) => h.severidad === "alta")
            ? "cambios_requeridos"
            : "aprobado",
        hallazgos,
        tokensEntrada: tokens.entrada,
        tokensSalida: tokens.salida,
        usd: tokens.usd,
        duracionMs: 100,
        intentos: 1,
      },
    ],
  };
}

describe("motorCorreccion helpers puros (Hito 12b)", () => {
  it("filtra allowed_files contra diff acumulado, rutas prohibidas, traversal y lockfiles", () => {
    const rev = rondaEjemplo(1, [
      { severidad: "critica", archivo: "src/auth.ts", titulo: "Bypass", descripcion: "d" },
      { severidad: "alta", archivo: "src/billing.ts", titulo: "Calc", descripcion: "d" },
      { severidad: "critica", archivo: ".github/workflows/ci.yml", titulo: "CI", descripcion: "d" },
      { severidad: "alta", archivo: "../escape.ts", titulo: "Esc", descripcion: "d" },
      { severidad: "alta", archivo: "package-lock.json", titulo: "Lock", descripcion: "d" },
      { severidad: "critica", archivo: "src/no-en-diff.ts", titulo: "Fuera", descripcion: "d" },
      { severidad: "media", archivo: "src/solo-media.ts", titulo: "Media", descripcion: "d" },
    ]);

    const permitidos = seleccionarArchivosCorreccion({
      revision: rev,
      rutasDelDiff: [
        "src/auth.ts",
        "src/billing.ts",
        "src/solo-media.ts",
        "package-lock.json",
        ".github/workflows/ci.yml",
      ],
      rutasProhibidas: ["drizzle/"],
    });
    expect(permitidos).toEqual(["src/auth.ts", "src/billing.ts"]);
  });

  it("construye correccionPendiente sanitizada o null si no quedan archivos seguros", () => {
    const revVacia = rondaEjemplo(1, [
      { severidad: "critica", archivo: "batuta.yaml", titulo: "Prohibido", descripcion: "d" },
    ]);
    expect(
      construirCorreccionPendiente({
        revision: revVacia,
        numeroCorreccion: 1,
        commitPreFix: "aaa111",
        rutasDelDiff: ["batuta.yaml"],
        rutasProhibidas: [],
      }),
    ).toBeNull();

    const revOk = rondaEjemplo(1, [
      {
        severidad: "critica",
        archivo: "src/auth.ts",
        linea: 14,
        titulo: "HMAC ignorado",
        descripcion: "x".repeat(500),
        sugerencia: "Usar timingSafeEqual",
      },
    ]);
    const pendiente = construirCorreccionPendiente({
      revision: revOk,
      numeroCorreccion: 1,
      commitPreFix: "aaa111",
      rutasDelDiff: ["src/auth.ts"],
      rutasProhibidas: [],
    });
    expect(pendiente?.subtarea.id).toBe("REV-FIX-1");
    expect(pendiente?.subtarea.archivos).toEqual(["src/auth.ts"]);
    expect(pendiente?.commitPreFix).toBe("aaa111");
    expect(pendiente?.feedback.length).toBeLessThanOrEqual(4000);
    expect(formatearFeedbackCorreccion(revOk)).toContain("HMAC ignorado");
  });

  it("detecta regresión si suben critica o (igual critica y sube alta)", () => {
    const base = rondaEjemplo(1, [
      { severidad: "critica", archivo: "a.ts", titulo: "c1", descripcion: "d" },
      { severidad: "alta", archivo: "a.ts", titulo: "a1", descripcion: "d" },
    ]);
    const mejor = rondaEjemplo(2, [
      { severidad: "alta", archivo: "a.ts", titulo: "a1", descripcion: "d" },
    ]);
    const igual = rondaEjemplo(2, [
      { severidad: "critica", archivo: "a.ts", titulo: "c1", descripcion: "d" },
      { severidad: "alta", archivo: "a.ts", titulo: "a1", descripcion: "d" },
    ]);
    const masCritica = rondaEjemplo(2, [
      { severidad: "critica", archivo: "a.ts", titulo: "c1", descripcion: "d" },
      { severidad: "critica", archivo: "b.ts", titulo: "c2", descripcion: "d" },
    ]);
    const masAlta = rondaEjemplo(2, [
      { severidad: "critica", archivo: "a.ts", titulo: "c1", descripcion: "d" },
      { severidad: "alta", archivo: "a.ts", titulo: "a1", descripcion: "d" },
      { severidad: "alta", archivo: "b.ts", titulo: "a2", descripcion: "d" },
    ]);
    expect(hayRegresionHallazgos(base, mejor)).toBe(false);
    expect(hayRegresionHallazgos(base, igual)).toBe(false);
    expect(hayRegresionHallazgos(base, masCritica)).toBe(true);
    expect(hayRegresionHallazgos(base, masAlta)).toBe(true);
  });

  it("suma uso acumulado de historialRevisiones + ronda actual sin perder costos", () => {
    const r1 = rondaEjemplo(1, [], { entrada: 1000, salida: 200, usd: 0.015, modelo: "m1" });
    const r2 = rondaEjemplo(2, [], { entrada: 800, salida: 300, usd: 0.025, modelo: "m2" });
    expect(sumarUsoHistorialRevision([r1], r2)).toEqual({
      tokensEntrada: 1800,
      tokensSalida: 500,
      costoUsd: 0.04,
      modelo: "m2",
    });
  });
});
