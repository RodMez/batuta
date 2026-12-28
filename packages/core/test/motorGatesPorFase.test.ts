import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
  sistemaArchivosNode,
  type AgentCallContext,
  type AgentInput,
  type AgentRunResult,
  type AgentRunner,
  type BatutaConfig,
} from "../src/index.js";
import { crearRelojFijo } from "./helpers.js";

class RunnerPorArchivo implements AgentRunner {
  async ejecutar(input: AgentInput, contexto: AgentCallContext): Promise<AgentRunResult> {
    const archivo = input.allowed_files[0] ?? "a.txt";
    await writeFile(join(contexto.directorioTrabajo, archivo), `contenido ${archivo}\n`, "utf8");
    return {
      exito: true,
      output: {
        status: "SUCCESS",
        summary: `editado ${archivo}`,
        files_modified: [archivo],
        reported_checks: [],
        continuation_notes: "",
        blocking_question: "",
      },
      motivoFallo: null,
      uso: { tokensEntrada: 50, tokensSalida: 25, turnos: 1 },
      costoEstimado: { montoUsd: 0.001, desconocido: false },
      modeloEfectivo: "fake",
      duracionMs: 5,
      rutaLog: "",
      reintentos: 0,
    };
  }
}

const PLAN_DOS = {
  subtareas: [
    { id: "SUB-01", titulo: "Uno", archivos: ["a.txt"], criterios: ["c1"], complejidad: "baja" },
    { id: "SUB-02", titulo: "Dos", archivos: ["b.txt"], criterios: ["c2"], complejidad: "baja" },
  ],
};

function configConGates(gates: Array<Record<string, unknown>>): BatutaConfig {
  return parseBatutaConfig({
    proyecto: "repo",
    gates,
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
    aprobaciones: { H0_inicio: false, H1_spec: false, H2_plan: false, H3_merge: false },
  });
}

describe("motor gates por fase (ADR 028)", () => {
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
  });

  async function crearEntorno(): Promise<{
    base: string;
    repoDir: string;
    dirBatuta: string;
    motor: MotorFlujo;
    git: ModuloGitReal;
  }> {
    const base = await mkdtemp(join(tmpdir(), "batuta-fases-"));
    const repoDir = join(base, "repo");
    const dirBatuta = join(base, "data");
    await mkdir(repoDir, { recursive: true });
    const ejecutor = new EjecutorComandosReal();
    await ejecutor.ejecutar("git init -b main", { cwd: repoDir });
    await ejecutor.ejecutar("git config core.autocrlf false", { cwd: repoDir });
    await ejecutor.ejecutar("git config user.name 'Test'", { cwd: repoDir });
    await ejecutor.ejecutar("git config user.email 't@example.com'", { cwd: repoDir });
    await writeFile(join(repoDir, "README.md"), "# base\n", "utf8");
    await ejecutor.ejecutar("git add README.md", { cwd: repoDir });
    await ejecutor.ejecutar("git commit -m 'init'", { cwd: repoDir });
    limpiezas.push(async () => {
      try {
        await ejecutor.ejecutar("git worktree prune", { cwd: repoDir });
      } catch {}
      await rm(base, { recursive: true, force: true });
    });
    const reloj = crearRelojFijo();
    const store = new RunStore(dirBatuta, sistemaArchivosNode, reloj);
    const git = new ModuloGitReal(ejecutor);
    const motor = new MotorFlujo({
      runner: new RunnerPorArchivo(),
      git,
      ejecutor,
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs: sistemaArchivosNode,
    });
    return { base, repoDir, dirBatuta, motor, git };
  }

  async function leerEventos(dirBatuta: string, runId: string) {
    const raw = await readFile(join(dirBatuta, "runs", runId, "events.jsonl"), "utf8");
    return raw
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as { tipo: string; paso?: string; payload: Record<string, unknown> });
  }

  it("ejecuta subtarea 2 veces, final 1 vez y ambas 3 veces antes de DONE", async () => {
    const { repoDir, dirBatuta, motor, git } = await crearEntorno();
    const config = configConGates([
      { nombre: "rapido", comando: 'node -e "process.exit(0)"', timeout_seg: 30, fase: "subtarea" },
      { nombre: "pesado", comando: 'node -e "process.exit(0)"', timeout_seg: 30, fase: "final" },
      { nombre: "mixto", comando: 'node -e "process.exit(0)"', timeout_seg: 30, fase: "ambas" },
    ]);
    config.proyecto = repoDir;

    const res = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: PLAN_DOS,
      reglasRepo: "R",
      directorioRepo: repoDir,
      dirBatuta,
    });
    expect(res.resultado).toBe("terminada");
    const eventos = await leerEventos(dirBatuta, res.runId);
    const contar = (nombre: string) =>
      eventos.filter((e) => e.tipo === "gate_ejecutado" && e.payload["nombre"] === nombre).length;
    expect(contar("rapido")).toBe(2);
    expect(contar("pesado")).toBe(1);
    expect(contar("mixto")).toBe(3);
    expect(
      eventos.some(
        (e) =>
          e.tipo === "gate_ejecutado" &&
          e.paso === "FINAL" &&
          e.payload["nombre"] === "politica-diff-post-gates" &&
          e.payload["resultado"] === "pasa",
      ),
    ).toBe(true);
    const prog = JSON.parse(
      await readFile(join(dirBatuta, "runs", res.runId, "motor.json"), "utf8"),
    ) as { worktree: { ruta: string } };
    await git.eliminarWorktree(prog.worktree.ruta);
  }, 90000);

  it("si un gate final falla, termina en FAILED sin revertir los commits acumulados", async () => {
    const { repoDir, dirBatuta, motor, git } = await crearEntorno();
    const config = configConGates([
      { nombre: "ok", comando: 'node -e "process.exit(0)"', timeout_seg: 30, fase: "subtarea" },
      {
        nombre: "build-final",
        comando: 'node -e "console.error(\'BUILD_ROTO\'); process.exit(2)"',
        timeout_seg: 30,
        fase: "final",
      },
    ]);
    config.proyecto = repoDir;

    const res = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: PLAN_DOS,
      reglasRepo: "R",
      directorioRepo: repoDir,
      dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    if (res.resultado === "fallida") {
      expect(res.motivo).toContain("BUILD_ROTO");
      expect(res.motivo).toContain("SUB-01");
      expect(res.motivo).toContain("SUB-02");
    }
    const prog = JSON.parse(
      await readFile(join(dirBatuta, "runs", res.runId, "motor.json"), "utf8"),
    ) as { worktree: { ruta: string }; subtareas: Array<{ commit: string | null }> };
    expect(prog.subtareas.every((s) => s.commit !== null)).toBe(true);
    const logRes = await new EjecutorComandosReal().ejecutar("git log --oneline", {
      cwd: prog.worktree.ruta,
    });
    expect(logRes.salidaEstandar).toContain("SUB-01");
    expect(logRes.salidaEstandar).toContain("SUB-02");
    await git.eliminarWorktree(prog.worktree.ruta);
  }, 90000);

  it("falla en FINAL si un gate final deja archivos no ignorados y avisa si todos son final", async () => {
    const { repoDir, dirBatuta, motor, git } = await crearEntorno();
    const config = configConGates([
      {
        nombre: "ensucia",
        comando: 'node -e "require(\'node:fs\').writeFileSync(\'basura.txt\', \'x\')"',
        timeout_seg: 30,
        fase: "final",
      },
    ]);
    config.proyecto = repoDir;

    const res = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: PLAN_DOS,
      reglasRepo: "R",
      directorioRepo: repoDir,
      dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    if (res.resultado === "fallida") {
      expect(res.motivo).toContain("basura.txt");
    }
    const eventos = await leerEventos(dirBatuta, res.runId);
    expect(
      eventos.some(
        (e) => e.tipo === "advertencia" && e.payload["aviso"] === "sin_gates_subtarea",
      ),
    ).toBe(true);
    expect(
      eventos.some(
        (e) =>
          e.tipo === "gate_ejecutado" &&
          e.paso === "FINAL" &&
          e.payload["nombre"] === "politica-diff-post-gates" &&
          e.payload["resultado"] === "falla",
      ),
    ).toBe(true);
    const prog = JSON.parse(
      await readFile(join(dirBatuta, "runs", res.runId, "motor.json"), "utf8"),
    ) as { worktree: { ruta: string } };
    await git.eliminarWorktree(prog.worktree.ruta);
  }, 90000);
});
