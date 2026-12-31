import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLITICA_COMANDOS,
  ejecutarGates,
  type EjecutorComandos,
  type ResultadoComando,
} from "../src/index.js";

function crearEjecutorEspia(): {
  ejecutor: EjecutorComandos;
  llamadas: string[];
} {
  const llamadas: string[] = [];
  const ok = (): ResultadoComando => ({
    codigoSalida: 0,
    salidaEstandar: "ok",
    salidaError: "",
    duracionMs: 1,
    timeoutVencido: false,
  });
  return {
    llamadas,
    ejecutor: {
      ejecutar: async (comando: string): Promise<ResultadoComando> => {
        llamadas.push(comando);
        return ok();
      },
      ejecutarArgs: async (ejecutable: string): Promise<ResultadoComando> => {
        llamadas.push(ejecutable);
        return ok();
      },
    },
  };
}

describe("politica_comandos en ejecutarGates", () => {
  it("bloquea sin ejecutar cuando la accion es pedir_confirmacion", async () => {
    const { ejecutor, llamadas } = crearEjecutorEspia();
    const informe = await ejecutarGates(
      [
        { nombre: "peligroso", comando: "git push origin main", timeout_seg: 10 },
        { nombre: "siguiente", comando: "node -v", timeout_seg: 10 },
      ],
      ".",
      {
        ejecutor,
        politicaComandos: DEFAULT_POLITICA_COMANDOS,
      },
    );
    expect(informe.exito).toBe(false);
    expect(llamadas).toEqual([]);
    expect(informe.gates[0]?.resultado).toBe("falla");
    expect(informe.gates[0]?.salida_error).toContain("politica_comandos");
    expect(informe.gates_omitidos[0]?.nombre).toBe("siguiente");
  });

  it("invoca alRegistrarComando y ejecuta cuando la accion es registrar", async () => {
    const { ejecutor, llamadas } = crearEjecutorEspia();
    const registrados: string[] = [];
    const informe = await ejecutarGates(
      [{ nombre: "deps", comando: "npm ci", timeout_seg: 10 }],
      ".",
      {
        ejecutor,
        politicaComandos: DEFAULT_POLITICA_COMANDOS,
        alRegistrarComando: (ev) => {
          registrados.push(`${ev.nombre}:${ev.riesgo}:${ev.accion}`);
        },
      },
    );
    expect(informe.exito).toBe(true);
    expect(llamadas).toEqual(["npm ci"]);
    expect(registrados).toEqual(["deps:medio:registrar"]);
  });

  it("aplica politica personalizada permitiendo riesgo medio y bloqueando cuando se exige confirmacion", async () => {
    const { ejecutor, llamadas } = crearEjecutorEspia();
    const informe = await ejecutarGates(
      [{ nombre: "deps", comando: "npm ci", timeout_seg: 10 }],
      ".",
      {
        ejecutor,
        politicaComandos: {
          bajo: "permitir",
          medio: "pedir_confirmacion",
          alto: "pedir_confirmacion",
        },
      },
    );
    expect(informe.exito).toBe(false);
    expect(llamadas).toEqual([]);
  });
});
