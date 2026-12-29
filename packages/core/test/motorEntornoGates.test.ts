import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EjecutorComandosReal,
  MARCADOR_ENTORNO_REDACTADO,
  ModuloGitReal,
  MotorFlujo,
  NotificadorNulo,
  RunStore,
  parseBatutaConfig,
  sistemaArchivosNode,
  type AgentCallContext,
  type AgentInput,
  type AgentRunResult,
  type AgentRunner,
  type EjecutorComandos,
  type OpcionesEjecucionArgs,
  type ResultadoComando,
} from "../src/index.js";
import { crearRelojFijo } from "./helpers.js";

class RunnerSimple implements AgentRunner {
  async ejecutar(input: AgentInput, contexto: AgentCallContext): Promise<AgentRunResult> {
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
      uso: { tokensEntrada: 20, tokensSalida: 10, turnos: 1 },
      costoEstimado: { montoUsd: 0.001, desconocido: false },
      modeloEfectivo: "fake",
      duracionMs: 5,
      rutaLog: "",
      reintentos: 0,
    };
  }
}

class EjecutorCapturaEntorno implements EjecutorComandos {
  readonly entornosCapturados: Array<Record<string, string> | undefined> = [];
  private readonly real = new EjecutorComandosReal();

  async ejecutar(
    comando: string,
    opciones?: Parameters<EjecutorComandos["ejecutar"]>[1],
  ): Promise<ResultadoComando> {
    if (comando.startsWith("gate-check")) {
      this.entornosCapturados.push(opciones?.entornoExtra);
      return {
        codigoSalida: 0,
        salidaEstandar: "ok",
        salidaError: "",
        duracionMs: 1,
        timeoutVencido: false,
        bytesDescartadosStdout: 0,
        bytesDescartadosStderr: 0,
      };
    }
    return this.real.ejecutar(comando, opciones);
  }

  async ejecutarArgs(
    ejecutable: string,
    args: readonly string[],
    opciones?: OpcionesEjecucionArgs,
  ): Promise<ResultadoComando> {
    return this.real.ejecutarArgs(ejecutable, args, opciones);
  }
}

describe("motor entorno_gates persistido", () => {
  const limpiezas: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (limpiezas.length > 0) {
      const fn = limpiezas.pop();
      if (fn) {
        try {
          await fn();
        } catch {}
      }
    }
    delete process.env["BATUTA_TEST_REF_SECRET"];
  });

  it("redacta literales en config.json y los recupera desde configOrigen al aprobar H0", async () => {
    const base = await mkdtemp(join(tmpdir(), "batuta-env-"));
    const repoDir = join(base, "repo");
    const dirBatuta = join(base, "data");
    await mkdir(repoDir, { recursive: true });
    const ejecutorReal = new EjecutorComandosReal();
    await ejecutorReal.ejecutar("git init -b main", { cwd: repoDir });
    await ejecutorReal.ejecutar("git config core.autocrlf false", { cwd: repoDir });
    await ejecutorReal.ejecutar("git config user.name 'Test'", { cwd: repoDir });
    await ejecutorReal.ejecutar("git config user.email 't@example.com'", { cwd: repoDir });
    await writeFile(join(repoDir, "README.md"), "# base\n", "utf8");
    await ejecutorReal.ejecutar("git add README.md", { cwd: repoDir });
    await ejecutorReal.ejecutar("git commit -m 'init'", { cwd: repoDir });
    limpiezas.push(async () => {
      try {
        await ejecutorReal.ejecutar("git worktree prune", { cwd: repoDir });
      } catch {}
      await rm(base, { recursive: true, force: true });
    });

    const yamlPath = join(base, "batuta.yaml");
    await writeFile(
      yamlPath,
      [
        `proyecto: "."`,
        `entorno_gates:`,
        `  SECRETO_LITERAL: "valor-no-persistir-123"`,
        `  DESDE_ENV: "\${BATUTA_TEST_REF_SECRET}"`,
        `gates:`,
        `  - { nombre: check, comando: "gate-check", timeout_seg: 30 }`,
        `aprobaciones: { H0_inicio: true, H1_spec: false, H2_plan: false, H3_merge: false }`,
      ].join("\n"),
      "utf8",
    );
    process.env["BATUTA_TEST_REF_SECRET"] = "desde-proceso-456";

    const capturador = new EjecutorCapturaEntorno();
    const reloj = crearRelojFijo();
    const store = new RunStore(dirBatuta, sistemaArchivosNode, reloj);
    const git = new ModuloGitReal(ejecutorReal);
    const motor = new MotorFlujo({
      runner: new RunnerSimple(),
      git,
      ejecutor: capturador,
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs: sistemaArchivosNode,
    });
    const config = parseBatutaConfig({
      proyecto: repoDir,
      entorno_gates: {
        SECRETO_LITERAL: "valor-no-persistir-123",
        DESDE_ENV: "${BATUTA_TEST_REF_SECRET}",
      },
      gates: [{ nombre: "check", comando: "gate-check", timeout_seg: 30 }],
      aprobaciones: { H0_inicio: true, H1_spec: false, H2_plan: false, H3_merge: false },
    });

    const r0 = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: {
        subtareas: [{ id: "S1", titulo: "Uno", archivos: ["a.txt"], criterios: ["c1"], complejidad: "baja" }],
      },
      reglasRepo: "R",
      directorioRepo: repoDir,
      dirBatuta,
      configOrigenPath: yamlPath,
    });
    expect(r0.resultado).toBe("pausa-aprobacion");
    const configPersistida = await readFile(join(dirBatuta, "runs", r0.runId, "config.json"), "utf8");
    expect(configPersistida).not.toContain("valor-no-persistir-123");
    expect(configPersistida).toContain(MARCADOR_ENTORNO_REDACTADO);
    expect(configPersistida).toContain("${BATUTA_TEST_REF_SECRET}");

    const r1 = await motor.aprobar(r0.runId, dirBatuta, "H0");
    expect(r1.resultado).toBe("terminada");
    expect(capturador.entornosCapturados[0]).toEqual({
      SECRETO_LITERAL: "valor-no-persistir-123",
      DESDE_ENV: "desde-proceso-456",
    });

    // Verificar rechazo si configOrigen cambia entre pausas (integridad)
    await writeFile(yamlPath, "# alterado\n", "utf8");
    const rAlterado = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: {
        subtareas: [{ id: "S1", titulo: "Uno", archivos: ["a.txt"], criterios: ["c1"], complejidad: "baja" }],
      },
      reglasRepo: "R",
      directorioRepo: repoDir,
      dirBatuta,
      configOrigenPath: yamlPath,
    });
    await writeFile(yamlPath, "# modificado despues\n", "utf8");
    await expect(motor.aprobar(rAlterado.runId, dirBatuta, "H0")).rejects.toThrow(/integridad/i);

    for (const rid of [r0.runId, rAlterado.runId]) {
      const prog = JSON.parse(
        await readFile(join(dirBatuta, "runs", rid, "motor.json"), "utf8"),
      ) as { worktree: { ruta: string } };
      await git.eliminarWorktree(prog.worktree.ruta);
    }
  }, 60000);
});
