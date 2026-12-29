import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  construirEntornoSesionAgy,
  obtenerVariablesSesionAgy,
  VARIABLES_ENTORNO_AGY,
} from "../src/entornoAgy.js";

describe("entornoAgy (WP-18 / C-39)", () => {
  it("mapea variables de sesión según la plataforma y construye entorno mínimo", () => {
    expect(obtenerVariablesSesionAgy("win32")).toEqual([
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
    ]);
    expect(obtenerVariablesSesionAgy("linux")).toEqual(["HOME"]);
    expect(obtenerVariablesSesionAgy("darwin")).toEqual(["HOME"]);
    expect(VARIABLES_ENTORNO_AGY).toEqual([
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
    ]);

    const envFalso: NodeJS.ProcessEnv = {
      USERPROFILE: "C:\\Users\\demo",
      APPDATA: "C:\\Users\\demo\\AppData\\Roaming",
      HOME: "/home/demo",
      SECRETO: "no-debe-copiarse",
    };
    expect(construirEntornoSesionAgy("win32", envFalso)).toEqual({
      USERPROFILE: "C:\\Users\\demo",
      APPDATA: "C:\\Users\\demo\\AppData\\Roaming",
    });
    expect(construirEntornoSesionAgy("linux", envFalso)).toEqual({
      HOME: "/home/demo",
    });
  });

  it("rompe el ciclo de imports entre cuotaManager y antigravityRunner", async () => {
    const srcDir = join(import.meta.dirname, "..", "src");
    const cuotaSrc = await readFile(join(srcDir, "cuotaManager.ts"), "utf8");
    const entornoSrc = await readFile(join(srcDir, "entornoAgy.ts"), "utf8");
    expect(cuotaSrc).not.toMatch(/from\s+["']\.\/antigravityRunner\.js["']/);
    expect(cuotaSrc).toMatch(/from\s+["']\.\/entornoAgy\.js["']/);
    expect(entornoSrc).not.toMatch(/from\s+["']\.\//);
  });
});
