import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EjecutorComandosReal,
  esWorktreeValido,
  ModuloGitReal,
  MotorFlujo,
  resolverDirectorioWorktrees,
  RunStore,
  parseBatutaConfig,
  sistemaArchivosNode,
  type AgentCallContext,
  type AgentInput,
  type AgentRunResult,
  type AgentRunner,
  type Aviso,
  type BatutaConfig,
  type CapacidadesRunner,
  type Notificador,
} from "../src/index.js";
import { crearRelojFijo } from "./helpers.js";

class NotificadorGrabador implements Notificador {
  readonly avisos: Aviso[] = [];
  async notificar(aviso: Aviso): Promise<void> {
    this.avisos.push(aviso);
  }
}

class RunnerGuionado implements AgentRunner {
  readonly llamadas: Array<{ input: AgentInput; contexto: AgentCallContext }> = [];
  constructor(
    private readonly guion: (
      n: number,
      input: AgentInput,
      contexto: AgentCallContext,
    ) => Promise<AgentRunResult> | AgentRunResult,
    readonly capacidades?: CapacidadesRunner,
  ) {}
  async ejecutar(input: AgentInput, contexto: AgentCallContext): Promise<AgentRunResult> {
    const n = this.llamadas.length;
    this.llamadas.push({ input, contexto });
    return this.guion(n, input, contexto);
  }
}

function resultadoCuotaAgotada(resetTime = "2026-10-15T05:20:12Z"): AgentRunResult {
  return {
    exito: false,
    output: null,
    motivoFallo: "cuota_agotada",
    uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
    costoEstimado: { montoUsd: null, desconocido: true },
    modeloEfectivo: "gemini-3.8-flash-low",
    duracionMs: 100,
    rutaLog: "log.txt",
    reintentos: 0,
    resetTime,
    bucketsBajoUmbral: ["gemini-5h"],
  };
}

function resultadoExito(summary = "tarea lista", files: string[] = ["src/index.ts"]): AgentRunResult {
  return {
    exito: true,
    output: {
      status: "SUCCESS",
      summary,
      files_modified: files,
      reported_checks: [{ command: "node -v", exit_code: 0 }],
      continuation_notes: "",
      blocking_question: "",
    },
    motivoFallo: null,
    uso: { tokensEntrada: 12000, tokensSalida: 150, turnos: 1 },
    costoEstimado: { montoUsd: 0.001, desconocido: false },
    modeloEfectivo: "gemini-3.8-flash-low",
    duracionMs: 200,
    rutaLog: "log.txt",
    reintentos: 0,
  };
}

function configBase(repo: string): BatutaConfig {
  return parseBatutaConfig({
    proyecto: repo,
    gates: [{ nombre: "test", comando: "node -v", timeout_seg: 10 }],
    alias_modelos: {
      rapido: { modelo: "m-rapido", entrada: 1, salida: 2, ventana: 100_000 },
      medio: { modelo: "m-medio", entrada: 1, salida: 2, ventana: 100_000 },
      fuerte: { modelo: "m-fuerte", entrada: 1, salida: 2, ventana: 200_000 },
      revisor: { modelo: "m-revisor", entrada: 1, salida: 2, ventana: 100_000 },
    },
    modelos: {
      scout: "rapido",
      resumenes: "rapido",
      architect: "fuerte",
      "software-engineer": { baja: "rapido", media: "medio", alta: "fuerte" },
      debugger: "fuerte",
      revisores: "revisor",
    },
    aprobaciones: {
      H0_inicio: false,
      H1_spec: false,
      H2_plan: false,
      H3_merge: false,
    },
  });
}

const SPEC_TXT = "# Spec\n## Objetivo\nTest de cuota.\n";
const PLAN_OBJ = {
  subtareas: [
    {
      id: "sub-1",
      titulo: "Subtarea 1",
      descripcion: "Hacer algo",
      complejidad: "baja",
      archivos: ["src/index.ts"],
      criterios: ["criterio-1"],
    },
  ],
};

describe("MotorFlujo - Pausa por Cuota y Reanudación (WAITING_QUOTA)", () => {
  const temporales: string[] = [];

  afterEach(async () => {
    for (const d of temporales) {
      try {
        const ejecutor = new EjecutorComandosReal();
        await ejecutor.ejecutar("git worktree prune", { cwd: d });
      } catch {}
      try {
        await rm(d, { recursive: true, force: true });
      } catch {}
    }
  });

  async function crearRepo(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "batuta-motor-cuota-"));
    temporales.push(dir);
    const ejecutor = new EjecutorComandosReal();
    await ejecutor.ejecutar("git init -b main", { cwd: dir });
    await ejecutor.ejecutar("git config core.autocrlf false", { cwd: dir });
    await ejecutor.ejecutar('git config user.name "Test"', { cwd: dir });
    await ejecutor.ejecutar('git config user.email "test@example.com"', { cwd: dir });
    await writeFile(join(dir, "package.json"), '{"name":"test"}\n', "utf8");
    await ejecutor.ejecutar("git add package.json", { cwd: dir });
    await ejecutor.ejecutar('git commit -m "commit inicial"', { cwd: dir });
    return dir;
  }

  it("pausa con WAITING_QUOTA cuando el runner devuelve cuota_agotada sin contar intento", async () => {
    const repo = await crearRepo();
    const dirBatuta = join(repo, ".batuta");
    const ejecutor = new EjecutorComandosReal();
    const git = new ModuloGitReal(ejecutor);
    const reloj = crearRelojFijo("2026-10-13T20:00:00Z");
    const store = new RunStore(dirBatuta, sistemaArchivosNode, reloj);

    let intento = 0;
    const runner = new RunnerGuionado(async (_n, _input, contexto) => {
      intento++;
      if (intento === 1) {
        return resultadoCuotaAgotada("2026-10-14T05:00:00Z");
      }
      await mkdir(join(contexto.directorioTrabajo, "src"), { recursive: true });
      await writeFile(
        join(contexto.directorioTrabajo, "src", "index.ts"),
        "export const ok = 1;\n",
        "utf8",
      );
      return resultadoExito();
    });

    const notificador = new NotificadorGrabador();
    const motor = new MotorFlujo({
      runner,
      git,
      ejecutor,
      store,
      reloj,
      notificador,
      fs: sistemaArchivosNode,
    });

    // 1. Iniciar ejecución: la primera llamada al runner devuelve cuota_agotada
    const resPausa = await motor.iniciar({
      config: configBase(repo),
      specContenido: SPEC_TXT,
      planContenido: PLAN_OBJ,
      reglasRepo: "reglas",
      directorioRepo: repo,
      dirBatuta,
    });

    expect(resPausa.resultado).toBe("pausa-cuota");
    if (resPausa.resultado === "pausa-cuota") {
      expect(resPausa.resetTime).toBe("2026-10-14T05:00:00Z");
      expect(resPausa.bucketIds).toEqual(["gemini-5h"]);
    }

    const estadoPausado = await store.estado(resPausa.runId);
    expect(estadoPausado.estado).toBe("WAITING_QUOTA");

    // 2. Reanudar con batuta resume: debe continuar y completar sin contar el intento pausado
    const resContinuar = await motor.reanudar(resPausa.runId, dirBatuta);
    expect(resContinuar.resultado).toBe("terminada");

    const estadoFinal = await store.estado(resPausa.runId);
    expect(estadoFinal.estado).toBe("DONE");

    // Verificar que los eventos contienen ejecucion_pausada_por_cuota y ejecucion_reanudada
    const lectura = await store.leer(resPausa.runId);
    const tipos = lectura.eventos.map((e) => e.tipo);
    expect(tipos).toContain("ejecucion_pausada_por_cuota");
    expect(tipos).toContain("advertencia");
    expect(tipos).toContain("ejecucion_reanudada");
    expect(notificador.avisos.some((a) => a.tipo === "pausa_cuota")).toBe(true);
    // Tras reanudar, pausaCuota queda limpio en motor.json y no se ensucia uso.
    const { leerProgreso } = await import("../src/index.js");
    const progresoFinal = await leerProgreso(sistemaArchivosNode, dirBatuta, resPausa.runId);
    expect(progresoFinal.pausaCuota).toBeUndefined();
    expect(progresoFinal.subtareas[0]?.modelosUsados ?? []).toHaveLength(1);
  }, 30_000);

  it("raíz unificada acepta el worktree real por defecto y respeta timeout de runner (G-01, G-02)", async () => {
    const repo = await crearRepo();
    const ejecutor = new EjecutorComandosReal();
    const git = new ModuloGitReal(ejecutor);
    const info = await git.crearWorktree(repo, "run-raiz-u1");
    try {
      const raiz = resolverDirectorioWorktrees(repo, undefined);
      expect(esWorktreeValido(info.ruta, raiz)).toBe(true);
      // La raíz unificada coincide con el padre real del worktree.
      expect(info.ruta.startsWith(raiz)).toBe(true);
    } finally {
      await git.eliminarWorktree(info.ruta).catch(() => undefined);
    }
  }, 30_000);

  it("motor usa runner.timeout_seg cuando el runner declara usaTimeoutRunner (G-02 / WP-18)", async () => {
    const repo = await crearRepo();
    const dirBatuta = join(repo, ".batuta");
    const ejecutor = new EjecutorComandosReal();
    const git = new ModuloGitReal(ejecutor);
    const reloj = crearRelojFijo("2026-10-13T20:00:00Z");
    const store = new RunStore(dirBatuta, sistemaArchivosNode, reloj);
    const runner = new RunnerGuionado(async () => resultadoCuotaAgotada(), {
      usaTimeoutRunner: true,
    });
    const motor = new MotorFlujo({
      runner,
      git,
      ejecutor,
      store,
      reloj,
      notificador: new NotificadorGrabador(),
      fs: sistemaArchivosNode,
    });
    const config = parseBatutaConfig({
      ...(configBase(repo) as unknown as Record<string, unknown>),
      runner: { tipo: "antigravity", bin_path: "agy", timeout_seg: 300, umbral_cuota: 0.05, sandbox: true },
    } as unknown as Parameters<typeof parseBatutaConfig>[0]);
    await motor.iniciar({
      config,
      specContenido: SPEC_TXT,
      planContenido: PLAN_OBJ,
      reglasRepo: "reglas",
      directorioRepo: repo,
      dirBatuta,
    });
    expect(runner.llamadas.length).toBeGreaterThan(0);
    expect(runner.llamadas[0]?.contexto.limites?.timeoutMs).toBe(300_000);
  }, 30_000);

  it("WP-11 (C-12): NEEDS_CONTINUATION + cuota_agotada + resume + fallo no lanza Transición imposible", async () => {
    const repo = await crearRepo();
    const dirBatuta = join(repo, ".batuta");
    const ejecutor = new EjecutorComandosReal();
    const git = new ModuloGitReal(ejecutor);
    const reloj = crearRelojFijo("2026-10-13T20:00:00Z");
    const store = new RunStore(dirBatuta, sistemaArchivosNode, reloj);

    let llamada = 0;
    const runner = new RunnerGuionado(async (_n, _input, contexto) => {
      llamada++;
      if (llamada === 1) {
        return {
          ...resultadoExito("avance parcial"),
          output: {
            status: "NEEDS_CONTINUATION",
            summary: "mitad hecha",
            files_modified: [],
            reported_checks: [],
            continuation_notes: "seguir con src/index.ts",
            blocking_question: "",
          },
        };
      }
      if (llamada === 2) {
        return resultadoCuotaAgotada("2026-10-14T05:00:00Z");
      }
      if (llamada === 3) {
        return {
          ...resultadoExito("fallo tras resume"),
          exito: false,
          output: null,
          motivoFallo: "error_proceso",
        };
      }
      await mkdir(join(contexto.directorioTrabajo, "src"), { recursive: true });
      await writeFile(
        join(contexto.directorioTrabajo, "src", "index.ts"),
        "export const recuperado = true;\n",
        "utf8",
      );
      return resultadoExito("recuperado");
    });

    const motor = new MotorFlujo({
      runner,
      git,
      ejecutor,
      store,
      reloj,
      notificador: new NotificadorGrabador(),
      fs: sistemaArchivosNode,
    });

    const resPausa = await motor.iniciar({
      config: configBase(repo),
      specContenido: SPEC_TXT,
      planContenido: PLAN_OBJ,
      reglasRepo: "reglas",
      directorioRepo: repo,
      dirBatuta,
    });
    expect(resPausa.resultado).toBe("pausa-cuota");
    expect((await store.estado(resPausa.runId)).estado).toBe("WAITING_QUOTA");

    const resFinal = await motor.reanudar(resPausa.runId, dirBatuta);
    expect(resFinal.resultado).toBe("terminada");
    const lectura = await store.leer(resPausa.runId);
    const tipos = lectura.eventos.map((e) => e.tipo);
    expect(tipos).toContain("contexto_resumido");
    expect(tipos).toContain("ejecucion_pausada_por_cuota");
    expect(tipos).toContain("ejecucion_reanudada");
    expect(tipos).toContain("reintento_programado");
  }, 30_000);

  it("WP-20 (C-23): pausa en WAITING_QUOTA sin contar intento cuando el runner devuelve cuota_no_disponible", async () => {
    const repo = await crearRepo();
    const dirBatuta = join(repo, ".batuta");
    const ejecutor = new EjecutorComandosReal();
    const git = new ModuloGitReal(ejecutor);
    const reloj = crearRelojFijo("2026-10-13T20:00:00Z");
    const store = new RunStore(dirBatuta, sistemaArchivosNode, reloj);

    let intento = 0;
    const runner = new RunnerGuionado(async (_n, _input, contexto) => {
      intento++;
      if (intento === 1) {
        return {
          ...resultadoCuotaAgotada(),
          motivoFallo: "cuota_no_disponible",
          resetTime: null,
          bucketsBajoUmbral: [],
        };
      }
      await mkdir(join(contexto.directorioTrabajo, "src"), { recursive: true });
      await writeFile(
        join(contexto.directorioTrabajo, "src", "index.ts"),
        "export const ok = 2;\n",
        "utf8",
      );
      return resultadoExito();
    });

    const notificador = new NotificadorGrabador();
    const motor = new MotorFlujo({
      runner,
      git,
      ejecutor,
      store,
      reloj,
      notificador,
      fs: sistemaArchivosNode,
    });

    const resPausa = await motor.iniciar({
      config: configBase(repo),
      specContenido: SPEC_TXT,
      planContenido: PLAN_OBJ,
      reglasRepo: "reglas",
      directorioRepo: repo,
      dirBatuta,
    });
    expect(resPausa.resultado).toBe("pausa-cuota");
    expect((await store.estado(resPausa.runId)).estado).toBe("WAITING_QUOTA");

    const lecturaPausa = await store.leer(resPausa.runId);
    const evPausa = lecturaPausa.eventos.find(
      (e) => e.tipo === "ejecucion_pausada_por_cuota",
    );
    expect(evPausa?.payload["motivo"]).toBe("cuota_no_disponible");
    const evAviso = lecturaPausa.eventos.find(
      (e) => e.tipo === "advertencia" && e.payload["aviso"] === "cuota_no_disponible",
    );
    expect(evAviso).toBeDefined();
    expect(notificador.avisos.some((a) => a.tipo === "pausa_cuota" && /\/usage/.test(a.mensaje))).toBe(true);

    const resFinal = await motor.reanudar(resPausa.runId, dirBatuta);
    expect(resFinal.resultado).toBe("terminada");
    const { leerProgreso } = await import("../src/index.js");
    const progresoFinal = await leerProgreso(sistemaArchivosNode, dirBatuta, resPausa.runId);
    expect(progresoFinal.subtareas[0]?.modelosUsados ?? []).toHaveLength(1);
    expect(progresoFinal.subtareas[0]?.intentos).toBe(0);
  }, 30_000);
});
