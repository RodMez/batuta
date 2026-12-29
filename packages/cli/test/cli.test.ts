import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sistemaArchivosNode, type SistemaArchivos } from "@batuta/core";
import { leerReglasRepo } from "../src/contexto.js";
import { CLI_VERSION, createProgram } from "../src/index.js";
import {
  CODIGO_ESTADO_CORRUPTO,
  CODIGO_INTERNO,
  CODIGO_PAUSA_APROBACION,
  CODIGO_PAUSA_CUOTA,
  CODIGO_PAUSA_ENTRADA,
  CODIGO_USO,
  ErrorUsoCLI,
  clasificarCodigoError,
  presentarResultado,
  validarRunId,
} from "../src/salida.js";

describe("@batuta/cli", () => {
  it("expone la versión de la CLI sincronizada con el núcleo", () => {
    expect(CLI_VERSION).toBe("0.1.0");
    const program = createProgram();
    expect(program.version()).toBe("0.1.0");
  });

  it("responde con la versión al pasar la opción --version", () => {
    const program = createProgram();
    program.exitOverride();

    let output = "";
    program.configureOutput({
      writeOut: (str) => {
        output += str;
      },
    });

    expect(() => {
      program.parse(["node", "batuta", "--version"]);
    }).toThrow();

    expect(output.trim()).toBe("0.1.0");
  });

  it("pausa por cuota (12) es pausa normal como 10/11, no error fatal (G-03)", () => {
    const pausa = presentarResultado(
      { resultado: "pausa-cuota", runId: "RUN-1", resetTime: null, bucketIds: [] },
      ".batuta",
    );
    expect(pausa.codigo).toBe(CODIGO_PAUSA_CUOTA);
    expect(pausa.codigo).toBe(12);
    // Los 3 códigos de pausa van por stdout en actuar(), no por stderr.
    for (const codigo of [CODIGO_PAUSA_APROBACION, CODIGO_PAUSA_ENTRADA, CODIGO_PAUSA_CUOTA]) {
      expect([0, 10, 11, 12]).toContain(codigo);
    }
  });

  it("WP-15 (C-20): clasifica errores en uso (2), estado corrupto (3) e interno (4)", () => {
    expect(clasificarCodigoError(new ErrorUsoCLI("arg malo"))).toBe(CODIGO_USO);
    expect(clasificarCodigoError(new Error("Falta --plan <plan.json>."))).toBe(2);
    expect(clasificarCodigoError(new SyntaxError("Unexpected token"))).toBe(CODIGO_ESTADO_CORRUPTO);
    expect(
      clasificarCodigoError(new Error("Transición imposible: plan_creado no puede seguir a INTAKE")),
    ).toBe(3);
    expect(clasificarCodigoError(new Error("fallo inesperado del motor"))).toBe(CODIGO_INTERNO);
    expect(clasificarCodigoError(new Error("fallo inesperado del motor"))).toBe(4);
  });

  it("WP-16b (C-21): presentarResultado reporta limpieza parcial al abortar", () => {
    const res = presentarResultado(
      {
        resultado: "abortada",
        runId: "RUN-1",
        limpieza: {
          worktreeEliminado: false,
          ramaEliminada: true,
          errores: ["permiso denegado"],
        },
      },
      ".batuta",
    );
    expect(res.codigo).toBe(0);
    expect(res.texto).toMatch(/limpieza parcial/i);
    expect(res.texto).toContain("permiso denegado");
  });

  it("WP-21b (C-35): validarRunId acepta RUN-AAAA-MM-DD-NNN y rechaza formatos inválidos o traversal", () => {
    expect(validarRunId("RUN-2026-12-29-001")).toBe("RUN-2026-12-29-001");
    expect(validarRunId("RUN-2026-12-29-1000")).toBe("RUN-2026-12-29-1000");
    for (const malo of ["RUN-1", "../../evil", "RUN-2026-12-29-01", "otro"]) {
      expect(() => validarRunId(malo)).toThrow(ErrorUsoCLI);
      try {
        validarRunId(malo);
      } catch (err) {
        expect(clasificarCodigoError(err)).toBe(CODIGO_USO);
      }
    }
  });

  it("WP-18 (C-29): leerReglasRepo usa el SistemaArchivos inyectado", async () => {
    const archivos = new Map<string, string>([
      [join("repo-mem", "AGENTS.md"), "# Reglas demo\n"],
    ]);
    const fsMem: SistemaArchivos = {
      ...sistemaArchivosNode,
      leerArchivo: async (ruta: string) => {
        const val = archivos.get(ruta);
        if (val === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return val;
      },
    };
    expect(await leerReglasRepo("repo-mem", fsMem)).toBe("# Reglas demo\n");
    expect(await leerReglasRepo("repo-vacio", fsMem)).toMatch(/Sin reglas de repositorio/);
  });
});
