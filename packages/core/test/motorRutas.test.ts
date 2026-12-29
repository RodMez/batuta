import { describe, expect, it } from "vitest";
import {
  esNoEncontrado,
  leerConfigRun,
  MARCADOR_ENTORNO_REDACTADO,
  rutaConfig,
  type SistemaArchivos,
} from "../src/index.js";

function crearFsMemoria(archivosIniciales: Record<string, string> = {}): SistemaArchivos {
  const mapa = new Map(Object.entries(archivosIniciales));
  return {
    crearDir: async () => undefined,
    leerArchivo: async (ruta: string) => {
      const val = mapa.get(ruta);
      if (val === undefined) {
        const err = new Error(`ENOENT: no existe ${ruta}`) as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
      return val;
    },
    escribirArchivo: async (ruta: string, datos: string) => {
      mapa.set(ruta, datos);
    },
    escribirExclusivo: async (ruta: string, datos: string) => {
      mapa.set(ruta, datos);
    },
    agregarArchivo: async (ruta: string, datos: string) => {
      mapa.set(ruta, (mapa.get(ruta) ?? "") + datos);
    },
    renombrar: async (origen: string, destino: string) => {
      const val = mapa.get(origen);
      if (val === undefined) throw new Error(`ENOENT: ${origen}`);
      mapa.set(destino, val);
      mapa.delete(origen);
    },
    listarDir: async () => [],
    borrar: async (ruta: string) => {
      mapa.delete(ruta);
    },
    esEnlaceSimbolico: async () => false,
    rutaReal: async (ruta: string) => ruta,
  };
}

describe("motorRutas - leerConfigRun (WP-21b / C-34)", () => {
  const dirBatuta = ".batuta";
  const runId = "RUN-2026-12-29-001";

  it("valida y devuelve una configuración válida (incluidos valores redactados y referencias)", async () => {
    const configValida = {
      proyecto: "mi-repo",
      gates: [{ nombre: "test", comando: "npm test", timeout_seg: 60 }],
      entorno_gates: {
        TOKEN_LITERAL: MARCADOR_ENTORNO_REDACTADO,
        TOKEN_REF: "${MI_TOKEN}",
      },
    };
    const fs = crearFsMemoria({
      [rutaConfig(dirBatuta, runId)]: JSON.stringify(configValida),
    });

    const cfg = await leerConfigRun(fs, dirBatuta, runId);
    expect(cfg.proyecto).toBe("mi-repo");
    expect(cfg.gates).toHaveLength(1);
    expect(cfg.entorno_gates["TOKEN_LITERAL"]).toBe(MARCADOR_ENTORNO_REDACTADO);
    expect(cfg.entorno_gates["TOKEN_REF"]).toBe("${MI_TOKEN}");
    // Verifica que Zod aplicó defaults del esquema
    expect(cfg.limites.intentos_por_subtarea).toBe(3);
  });

  it("rechaza config.json que no cumple BatutaConfigSchema", async () => {
    const fs = crearFsMemoria({
      [rutaConfig(dirBatuta, runId)]: JSON.stringify({
        proyecto: "mi-repo",
        gates: [],
        campo_desconocido: true,
      }),
    });
    await expect(leerConfigRun(fs, dirBatuta, runId)).rejects.toThrow(
      /Configuración inválida/,
    );
  });

  it("rechaza config.json malformado con mensaje de Configuración inválida", async () => {
    const fs = crearFsMemoria({
      [rutaConfig(dirBatuta, runId)]: "{no es json",
    });
    await expect(leerConfigRun(fs, dirBatuta, runId)).rejects.toThrow(
      /Configuración inválida.*JSON válido/i,
    );
  });

  it("propaga ENOENT cuando config.json no existe", async () => {
    const fs = crearFsMemoria();
    await expect(leerConfigRun(fs, dirBatuta, runId)).rejects.toSatisfy(
      (err: unknown) => esNoEncontrado(err),
    );
  });
});
