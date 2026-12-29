import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgram, runCli } from "../src/index.js";
import { entornoReal } from "../src/contexto.js";
import { crearRepoDesechable } from "./utilidades.js";

describe("cli/index.ts (WP-30 / C-45)", () => {
  const exitCodeOriginal = process.exitCode;
  const limpiezas: Array<() => Promise<void>> = [];

  afterEach(async () => {
    process.exitCode = exitCodeOriginal;
    vi.restoreAllMocks();
    while (limpiezas.length > 0) {
      const fn = limpiezas.pop();
      if (fn) {
        try {
          await fn();
        } catch {}
      }
    }
  });

  it("runCli sin argumentos muestra la ayuda y fija exitCode 2", async () => {
    const spyLog = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await runCli(["node", "batuta"]);
    expect(process.exitCode).toBe(2);
    expect(spyLog).toHaveBeenCalled();
  });

  it("runCli --help muestra títulos en español y exitCode 0", async () => {
    let salida = "";
    const program = createProgram();
    program.configureOutput({
      writeOut: (str) => {
        salida += str;
      },
    });
    program.exitOverride();
    expect(() => program.parse(["node", "batuta", "--help"])).toThrow();
    expect(salida).toContain("Uso:");
    expect(salida).toContain("Opciones:");
    expect(salida).toContain("Comandos:");
    expect(salida).toContain("Códigos de salida:");

    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await runCli(["node", "batuta", "--help"]);
    expect(process.exitCode).toBe(0);
  });

  it("runCli ante comando desconocido traduce el error y fija exitCode 2", async () => {
    const spyErr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await runCli(["node", "batuta", "no-existe"]);
    expect(process.exitCode).toBe(2);
    const mensajes = spyErr.mock.calls.flat().join("\n");
    expect(mensajes).toMatch(/comando desconocido/i);
  });

  it("runCli ejecuta acción de status con exitCode 0 y maneja errores en stderr con exitCode 2", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const entorno = entornoReal();

    const spyLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await runCli(["node", "batuta", "status", "--repo", repoDir, "--json"], entorno);
    expect(process.exitCode).toBe(0);
    expect(spyLog.mock.calls.flat().join("\n")).toContain("No hay ejecuciones.");

    const spyErr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await runCli(
      ["node", "batuta", "approve", "run-malo", "H0", "--repo", repoDir],
      entorno,
    );
    expect(process.exitCode).toBe(2);
    expect(spyErr.mock.calls.flat().join("\n")).toMatch(
      /Identificador de ejecución inválido/i,
    );
  }, 30_000);
});
