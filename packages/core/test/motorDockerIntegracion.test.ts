import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EjecutorComandosReal,
  ModuloGitReal,
  MotorFlujo,
  NotificadorNulo,
  RunStore,
  parseBatutaConfig,
  parseEventLine,
  rutaEventos,
  sistemaArchivosNode,
  type AgentCallContext,
  type AgentInput,
  type AgentRunResult,
  type AgentRunner,
  type EjecutorComandos,
  type OpcionesEjecucionArgs,
  type OpcionesEjecucionComando,
  type ResultadoComando,
} from "../src/index.js";
import { crearRelojFijo } from "./helpers.js";

class RunnerUnArchivo implements AgentRunner {
  llamadas = 0;

  async ejecutar(
    input: AgentInput,
    contexto: AgentCallContext,
  ): Promise<AgentRunResult> {
    this.llamadas += 1;
    const archivo = input.allowed_files[0] ?? "a.txt";
    await writeFile(join(contexto.directorioTrabajo, archivo), "ok\n", "utf8");
    return {
      exito: true,
      output: {
        status: "SUCCESS",
        summary: "ok",
        files_modified: [archivo],
        reported_checks: [],
        continuation_notes: "",
        blocking_question: "",
      },
      motivoFallo: null,
      uso: { tokensEntrada: 10, tokensSalida: 10, turnos: 1 },
      costoEstimado: { montoUsd: 0.0001, desconocido: false },
      modeloEfectivo: "fake",
      duracionMs: 1,
      rutaLog: "",
      reintentos: 0,
    };
  }
}

class EjecutorProxyDocker implements EjecutorComandos {
  readonly llamadasShell: string[] = [];
  readonly llamadasDocker: Array<readonly string[]> = [];
  private readonly real = new EjecutorComandosReal();

  constructor(private readonly daemonOk: boolean) {}

  async ejecutar(
    comando: string,
    _opciones?: OpcionesEjecucionComando,
  ): Promise<ResultadoComando> {
    this.llamadasShell.push(comando);
    return {
      codigoSalida: 0,
      salidaEstandar: "host-ok",
      salidaError: "",
      duracionMs: 1,
      timeoutVencido: false,
    };
  }

  async ejecutarArgs(
    ejecutable: string,
    args: readonly string[],
    opciones?: OpcionesEjecucionArgs,
  ): Promise<ResultadoComando> {
    if (ejecutable !== "docker") {
      return this.real.ejecutarArgs(ejecutable, args, opciones);
    }
    this.llamadasDocker.push(args);
    if (!this.daemonOk && args[0] === "info") {
      return {
        codigoSalida: 1,
        salidaEstandar: "",
        salidaError: "daemon apagado",
        duracionMs: 1,
        timeoutVencido: false,
      };
    }
    return {
      codigoSalida: 0,
      salidaEstandar: args[0] === "info" ? "29.4.0\n" : "sha256:abc\n",
      salidaError: "",
      duracionMs: 1,
      timeoutVencido: false,
    };
  }
}

const PLAN = {
  version_esquema: 1,
  subtareas: [
    {
      id: "SUB-01",
      titulo: "Cambio",
      archivos: ["a.txt"],
      criterios: ["c1"],
      complejidad: "baja",
    },
  ],
};

describe("MotorFlujo + Docker Sandbox (Hito 18, ADR 041)", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  async function prepararRepo(): Promise<{
    repoDir: string;
    dirBatuta: string;
    dirWorktrees: string;
  }> {
    const baseTmp = await mkdtemp(join(tmpdir(), "batuta-docker-motor-"));
    dirs.push(baseTmp);
    const repoDir = join(baseTmp, "repo");
    const dirWorktrees = join(baseTmp, "worktrees");
    await mkdir(repoDir, { recursive: true });
    await mkdir(dirWorktrees, { recursive: true });
    const real = new EjecutorComandosReal();
    await real.ejecutarArgs("git", ["init", "-b", "main"], { cwd: repoDir });
    await real.ejecutarArgs("git", ["config", "user.name", "Test"], { cwd: repoDir });
    await real.ejecutarArgs("git", ["config", "user.email", "test@local"], {
      cwd: repoDir,
    });
    await writeFile(join(repoDir, "a.txt"), "base\n", "utf8");
    await real.ejecutarArgs("git", ["add", "."], { cwd: repoDir });
    await real.ejecutarArgs("git", ["commit", "-m", "init"], { cwd: repoDir });
    const dirBatuta = join(repoDir, ".batuta");
    await mkdir(dirBatuta, { recursive: true });
    return { repoDir, dirBatuta, dirWorktrees };
  }

  function crearMotor(runner: AgentRunner, ejecutor: EjecutorComandos, dirBatuta: string) {
    const reloj = crearRelojFijo();
    const real = new EjecutorComandosReal();
    const store = new RunStore(dirBatuta, sistemaArchivosNode, reloj);
    return {
      store,
      motor: new MotorFlujo({
        runner,
        git: new ModuloGitReal(real),
        ejecutor,
        store,
        reloj,
        notificador: new NotificadorNulo(),
        fs: sistemaArchivosNode,
      }),
    };
  }

  it("enruta preparacion y gates Docker vía docker run y deja gate host fuera de Docker", async () => {
    const { repoDir, dirBatuta, dirWorktrees } = await prepararRepo();
    const ejecutor = new EjecutorProxyDocker(true);
    const runner = new RunnerUnArchivo();
    const { motor } = crearMotor(runner, ejecutor, dirBatuta);
    const config = parseBatutaConfig({
      proyecto: "repo",
      directorio_worktrees: dirWorktrees,
      preparacion: ["npm ci"],
      sandbox_docker: { habilitado: true, preparacion_en_docker: true },
      aprobaciones: { H0_inicio: false, H1_spec: false, H2_plan: false, H3_merge: false },
      gates: [
        { nombre: "lint", comando: "npm run lint", timeout_seg: 30, fase: "subtarea" },
        {
          nombre: "local",
          comando: "echo host",
          timeout_seg: 30,
          fase: "subtarea",
          aislamiento: "host",
        },
        { nombre: "build", comando: "npm run build", timeout_seg: 60, fase: "final" },
      ],
    });

    const res = await motor.iniciar({
      config,
      specContenido: "# SPEC-001: test\n",
      planContenido: PLAN,
      reglasRepo: "",
      directorioRepo: repoDir,
      dirBatuta,
    });

    expect(res.resultado).toBe("terminada");
    expect(ejecutor.llamadasShell).toEqual(["echo host"]);
    const runs = ejecutor.llamadasDocker.filter((a) => a[0] === "run");
    expect(runs).toHaveLength(3);
    expect(runs[0]?.at(-1)).toBe("npm ci");
    expect(runs[1]?.at(-1)).toBe("npm run lint");
    expect(runs[2]?.at(-1)).toBe("npm run build");

    const crudo = await readFile(rutaEventos(dirBatuta, res.runId), "utf8");
    const eventos = crudo
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => parseEventLine(l));
    const gatesEv = eventos
      .filter((e) => e.tipo === "gate_ejecutado" && e.payload["nombre"] !== "politica-diff")
      .map((e) => ({
        nombre: e.payload["nombre"],
        aislamiento: e.payload["aislamiento"],
      }));
    expect(gatesEv).toContainEqual({ nombre: "lint", aislamiento: "docker" });
    expect(gatesEv).toContainEqual({ nombre: "local", aislamiento: "host" });
    expect(gatesEv).toContainEqual({ nombre: "build", aislamiento: "docker" });
  });

  it("falla en modo fail-closed si el daemon Docker no responde sin ejecutar gates en host", async () => {
    const { repoDir, dirBatuta, dirWorktrees } = await prepararRepo();
    const ejecutor = new EjecutorProxyDocker(false);
    const runner = new RunnerUnArchivo();
    const { motor } = crearMotor(runner, ejecutor, dirBatuta);
    const config = parseBatutaConfig({
      proyecto: "repo",
      directorio_worktrees: dirWorktrees,
      sandbox_docker: { habilitado: true },
      aprobaciones: { H0_inicio: false, H1_spec: false, H2_plan: false, H3_merge: false },
      gates: [{ nombre: "lint", comando: "npm run lint", timeout_seg: 30 }],
    });

    const res = await motor.iniciar({
      config,
      specContenido: "# SPEC-001: test\n",
      planContenido: PLAN,
      reglasRepo: "",
      directorioRepo: repoDir,
      dirBatuta,
    });

    expect(res.resultado).toBe("fallida");
    if (res.resultado === "fallida") {
      expect(res.motivo).toMatch(/Docker sandbox requerido pero no disponible/i);
    }
    expect(ejecutor.llamadasShell).toHaveLength(0);
    expect(runner.llamadas).toBe(1);
  });
});
