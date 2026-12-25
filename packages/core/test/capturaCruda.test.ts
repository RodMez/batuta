import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  construirLlamadaCaptura,
  ejecutarCapturaCruda,
  type EjecutorComandos,
  type ResultadoComando,
} from "../src/index.js";

const SALIDA_VALIDA = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: 1,
  usage: { input_tokens: 100, output_tokens: 50 },
  result: JSON.stringify({
    status: "SUCCESS",
    summary: "Análisis sintético",
    files_modified: [],
    reported_checks: [],
    continuation_notes: "",
    blocking_question: "",
  }),
});

const CLAVE_FALSA = "sk-ant-falsa1234567890abcdefghij";

function ejecutorFalso(salidaClaude: string, errorClaude = ""): EjecutorComandos & {
  llamadas: Array<{ bin: string; args: readonly string[] }>;
} {
  const llamadas: Array<{ bin: string; args: readonly string[] }> = [];
  return {
    llamadas,
    ejecutar: async (): Promise<ResultadoComando> => {
      throw new Error("No usado en captura cruda");
    },
    ejecutarArgs: async (bin, args, opciones): Promise<ResultadoComando> => {
      llamadas.push({ bin, args });
      if (bin === "git") {
        return {
          codigoSalida: 0,
          salidaEstandar: "",
          salidaError: "",
          duracionMs: 5,
          timeoutVencido: false,
        };
      }
      expect(bin).toBe("claude");
      expect(opciones?.entornoExtra?.["MI_SECRETO"]).toBeUndefined();
      return {
        codigoSalida: 0,
        salidaEstandar: salidaClaude,
        salidaError: errorClaude,
        duracionMs: 5,
        timeoutVencido: false,
      };
    },
  };
}

describe("captura cruda con claude falso", () => {
  it("el archivo incluye la salida cruda, el vector exacto y el interpretado", async () => {
    const destino = await mkdtemp(join(tmpdir(), "batuta-captura-"));
    try {
      const ejecutor = ejecutorFalso(SALIDA_VALIDA);
      const res = await ejecutarCapturaCruda(ejecutor, {
        modelo: "modelo-falso",
        sinEsquema: false,
        destinoDir: destino,
      });
      expect(res.exito).toBe(true);
      expect(res.conservado).toBe(false);
      expect(existsSync(res.dirTmp)).toBe(false);
      expect(res.rutaLog).toBeNull();

      const guardado = JSON.parse(await readFile(res.rutaArchivo, "utf8")) as {
        invocacion: { ejecutable: string; args: string[] };
        salida: { salidaEstandar: string; codigoSalida: number };
        interpretacion: { exito: boolean };
        modelo: string;
        sinEsquema: boolean;
      };
      expect(guardado.invocacion.ejecutable).toBe("claude");
      expect(guardado.invocacion.args).toContain("--json-schema");
      expect(guardado.invocacion.args.slice(-2)).toEqual([
        "--",
        expect.stringContaining("README"),
      ]);
      expect(guardado.salida.salidaEstandar).toBe(SALIDA_VALIDA);
      expect(guardado.salida.codigoSalida).toBe(0);
      expect(guardado.interpretacion.exito).toBe(true);
      expect(guardado.modelo).toBe("modelo-falso");
      expect(guardado.sinEsquema).toBe(false);
    } finally {
      await rm(destino, { recursive: true, force: true });
    }
  });

  it("ante un fallo conserva el temporal con el log y lo devuelve", async () => {
    const destino = await mkdtemp(join(tmpdir(), "batuta-captura-"));
    try {
      const ejecutor = ejecutorFalso("esto no es json {{{");
      const res = await ejecutarCapturaCruda(ejecutor, {
        modelo: "modelo-falso",
        sinEsquema: false,
        destinoDir: destino,
      });
      expect(res.exito).toBe(false);
      expect(res.conservado).toBe(true);
      expect(res.rutaLog).not.toBeNull();
      // El directorio temporal sigue en disco con el log y el repo.
      expect(existsSync(res.dirTmp)).toBe(true);
      expect(existsSync(res.rutaLog!)).toBe(true);
      expect(existsSync(join(res.dirTmp, "README.md"))).toBe(true);
      const log = await readFile(res.rutaLog!, "utf8");
      expect(log).toContain("esto no es json");
      // El JSON de la captura también guarda la salida cruda.
      const guardado = JSON.parse(await readFile(res.rutaArchivo, "utf8")) as {
        salida: { salidaEstandar: string };
        interpretacion: { exito: boolean; motivoFallo: string };
      };
      expect(guardado.salida.salidaEstandar).toBe("esto no es json {{{");
      expect(guardado.interpretacion.exito).toBe(false);
      expect(guardado.interpretacion.motivoFallo).toBe("salida_invalida");
      await rm(res.dirTmp, { recursive: true, force: true });
    } finally {
      await rm(destino, { recursive: true, force: true });
    }
  });

  it("--sin-esquema omite --json-schema manteniendo el separador", () => {
    const conEsquema = construirLlamadaCaptura("m", false);
    expect(conEsquema.args).toContain("--json-schema");
    const sinEsquema = construirLlamadaCaptura("m", true);
    expect(sinEsquema.args).not.toContain("--json-schema");
    expect(sinEsquema.args.slice(-2)[0]).toBe("--");
    // Solo lectura en ambos casos.
    for (const llamada of [conEsquema, sinEsquema]) {
      const idx = llamada.args.indexOf("--tools");
      expect(llamada.args[idx + 1]).toBe("Read,Grep,Glob");
      expect(llamada.args).not.toContain("--allowed-tools");
    }
  });

  it("ofusca secretos de la salida cruda y del log", async () => {
    const destino = await mkdtemp(join(tmpdir(), "batuta-captura-"));
    try {
      const ejecutor = ejecutorFalso(
        `Token: ${CLAVE_FALSA}\n${SALIDA_VALIDA}`,
        `aviso con ${CLAVE_FALSA}`,
      );
      const res = await ejecutarCapturaCruda(ejecutor, {
        modelo: "modelo-falso",
        sinEsquema: true,
        destinoDir: destino,
      });
      // La salida es válida (la clave va en una línea aparte del JSON final).
      expect(res.exito).toBe(true);
      const crudo = await readFile(res.rutaArchivo, "utf8");
      expect(crudo).not.toContain(CLAVE_FALSA);
      expect(crudo).toContain("[REDACTADO]");
    } finally {
      await rm(destino, { recursive: true, force: true });
    }
  });
});
