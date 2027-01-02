import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SANDBOX_DOCKER } from "../src/config.js";
import {
  EjecutorDocker,
  asegurarVolumenNodeModules,
  crearEjecutorParaGate,
  crearEjecutorParaPreparacion,
  verificarDockerDisponible,
} from "../src/dockerRunner.js";
import type {
  EjecutorComandos,
  OpcionesEjecucionArgs,
  ResultadoComando,
} from "../src/commandRunner.js";

function resultadoOk(salida = ""): ResultadoComando {
  return {
    codigoSalida: 0,
    salidaEstandar: salida,
    salidaError: "",
    duracionMs: 5,
    timeoutVencido: false,
  };
}

function crearEjecutorSimulado(
  responder: (
    ejecutable: string,
    args: readonly string[],
    opciones?: OpcionesEjecucionArgs,
  ) => Promise<ResultadoComando>,
): {
  ejecutor: EjecutorComandos;
  llamadas: Array<{
    ejecutable: string;
    args: readonly string[];
    opciones?: OpcionesEjecucionArgs;
  }>;
} {
  const llamadas: Array<{
    ejecutable: string;
    args: readonly string[];
    opciones?: OpcionesEjecucionArgs;
  }> = [];
  const ejecutor: EjecutorComandos = {
    ejecutar: vi.fn(async () => {
      throw new Error("No debe usarse ejecutar con shell en host");
    }),
    ejecutarArgs: vi.fn(async (ejecutable, args, opciones) => {
      llamadas.push({ ejecutable, args, opciones });
      return responder(ejecutable, args, opciones);
    }),
  };
  return { ejecutor, llamadas };
}

describe("EjecutorDocker (Hito 18, ADR 041)", () => {
  it("invoca docker sin shell, inyecta env de cliente solo en docker y limpia con rm -f al vencer timeout", async () => {
    const { ejecutor: base, llamadas } = crearEjecutorSimulado(
      async (_bin, args) => {
        if (args[0] === "run") {
          return {
            codigoSalida: null,
            salidaEstandar: "",
            salidaError: "",
            duracionMs: 1000,
            timeoutVencido: true,
          };
        }
        return resultadoOk();
      },
    );

    const docker = new EjecutorDocker({
      sandbox: DEFAULT_SANDBOX_DOCKER,
      worktreePath: resolve("wt"),
      base,
      generarEtiqueta: () => "run1-lint",
      envHost: {
        DOCKER_HOST: "unix:///var/run/docker.sock",
        GITHUB_TOKEN: "nope",
      },
    });

    const res = await docker.ejecutar("npm run lint", {
      timeoutMs: 1000,
      entornoExtra: { FOO: "bar", GITHUB_TOKEN: "bloqueado" },
    });

    expect(res.timeoutVencido).toBe(true);
    expect(llamadas).toHaveLength(2);
    expect(llamadas[0]?.ejecutable).toBe("docker");
    expect(llamadas[0]?.args[0]).toBe("run");
    expect(llamadas[0]?.args).not.toContain("DOCKER_HOST");
    expect(llamadas[0]?.opciones?.entornoExtra).toEqual({
      FOO: "bar",
      DOCKER_HOST: "unix:///var/run/docker.sock",
    });
    expect(llamadas[1]?.args).toEqual(["rm", "-f", "batuta-run1-lint"]);
    const idxName = llamadas[0]!.args.indexOf("--name");
    expect(llamadas[0]?.args[idxName + 1]).toBe("batuta-run1-lint");
    expect(llamadas[1]?.opciones?.entornoExtra).toEqual({
      DOCKER_HOST: "unix:///var/run/docker.sock",
    });

    await expect(docker.ejecutarArgs("git", ["status"])).rejects.toThrow(
      /ejecutarArgs/i,
    );
  });

  it("verificarDockerDisponible falla explícitamente (fail-closed) si cae daemon o falta imagen", async () => {
    const sinDaemon = crearEjecutorSimulado(async () => ({
      codigoSalida: 1,
      salidaEstandar: "",
      salidaError: "Cannot connect to the Docker daemon",
      duracionMs: 10,
      timeoutVencido: false,
    }));
    const r1 = await verificarDockerDisponible(
      sinDaemon.ejecutor,
      "node:22-bookworm-slim",
    );
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.paso).toBe("daemon");
      expect(r1.detalle).toMatch(/Docker daemon/i);
    }

    const sinImagen = crearEjecutorSimulado(async (_bin, args) => {
      if (args[0] === "info") return resultadoOk("29.4.0\n");
      return {
        codigoSalida: 1,
        salidaEstandar: "",
        salidaError: "No such image",
        duracionMs: 10,
        timeoutVencido: false,
      };
    });
    const r2 = await verificarDockerDisponible(
      sinImagen.ejecutor,
      "node:22-bookworm-slim",
    );
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.paso).toBe("imagen");
      expect(r2.detalle).toMatch(/No such image/i);
    }

    const ok = crearEjecutorSimulado(async (_bin, args) => {
      if (args[0] === "info") return resultadoOk("29.4.0\n");
      return resultadoOk("sha256:abc\n");
    });
    const r3 = await verificarDockerDisponible(
      ok.ejecutor,
      "node:22-bookworm-slim",
    );
    expect(r3).toEqual({ ok: true, version: "29.4.0" });
  });

  it("asegurarVolumenNodeModules crea y ajusta chown solo si el volumen no existía", async () => {
    const { ejecutor, llamadas } = crearEjecutorSimulado(async (_bin, args) => {
      if (args[0] === "volume" && args[1] === "inspect") {
        return {
          codigoSalida: 1,
          salidaEstandar: "",
          salidaError: "no such volume",
          duracionMs: 5,
          timeoutVencido: false,
        };
      }
      return resultadoOk();
    });
    const r = await asegurarVolumenNodeModules(ejecutor, {
      imagen: "node:22-bookworm-slim",
      nombreVolumen: "batuta-nm-0123456789abcdef",
      usuario: "1000:1000",
    });
    expect(r).toEqual({ ok: true, creado: true });
    expect(llamadas.map((l) => l.args.slice(0, 2))).toEqual([
      ["volume", "inspect"],
      ["volume", "create"],
      ["run", "--rm"],
    ]);
    expect(llamadas[2]?.args).toContain("--cap-add=CHOWN");
    expect(llamadas[2]?.args).toContain("--read-only");
    expect(llamadas[2]?.args).toContain("none");

    const existente = crearEjecutorSimulado(async () => resultadoOk());
    const rExist = await asegurarVolumenNodeModules(existente.ejecutor, {
      imagen: "node:22-bookworm-slim",
      nombreVolumen: "batuta-nm-0123456789abcdef",
      usuario: "1000:1000",
    });
    expect(rExist).toEqual({ ok: true, creado: false });
    expect(existente.llamadas).toHaveLength(1);
  });

  it("fábricas crearEjecutorParaGate y crearEjecutorParaPreparacion respetan configuración", () => {
    const { ejecutor: base } = crearEjecutorSimulado(async () => resultadoOk());
    const gHost = crearEjecutorParaGate(
      {
        sandbox_docker: { ...DEFAULT_SANDBOX_DOCKER, habilitado: true },
        variables_modelo: [],
      },
      { nombre: "h", comando: "echo hi", timeout_seg: 10, aislamiento: "host" },
      base,
      resolve("wt"),
    );
    expect(gHost.aislamiento).toBe("host");
    expect(gHost.ejecutor).toBe(base);

    const gDocker = crearEjecutorParaGate(
      {
        sandbox_docker: { ...DEFAULT_SANDBOX_DOCKER, habilitado: false },
        variables_modelo: [],
      },
      {
        nombre: "d",
        comando: "echo hi",
        timeout_seg: 10,
        aislamiento: "docker",
      },
      base,
      resolve("wt"),
    );
    expect(gDocker.aislamiento).toBe("docker");
    expect(gDocker.ejecutor).toBeInstanceOf(EjecutorDocker);

    const prepHost = crearEjecutorParaPreparacion(
      {
        sandbox_docker: { ...DEFAULT_SANDBOX_DOCKER, habilitado: true },
        variables_modelo: [],
      },
      base,
      resolve("wt"),
    );
    expect(prepHost.aislamiento).toBe("host");

    const prepDocker = crearEjecutorParaPreparacion(
      {
        sandbox_docker: {
          ...DEFAULT_SANDBOX_DOCKER,
          preparacion_en_docker: true,
        },
        variables_modelo: [],
      },
      base,
      resolve("wt"),
    );
    expect(prepDocker.aislamiento).toBe("docker");
    expect(prepDocker.ejecutor).toBeInstanceOf(EjecutorDocker);
  });
});
