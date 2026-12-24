import { spawnSync } from "node:child_process";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { EjecutorComandosReal, ModuloGitReal } from "@batuta/core";

const RAIZ = join(import.meta.dirname, "..", "..", "..");

async function asegurarBinario(): Promise<string> {
  const bin = join(RAIZ, "packages", "cli", "dist", "index.js");
  await access(bin);
  return bin;
}

function ejecutarBin(
  bin: string,
  args: string[],
  cwd: string,
): { codigo: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 180000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { codigo: res.status, stdout: res.stdout, stderr: res.stderr };
}

function extraerRunId(salida: string): string {
  const runId = (salida.match(/RUN-\d{4}-\d{2}-\d{2}-\d+/) ?? [""])[0]!;
  expect(runId.length).toBeGreaterThan(0);
  return runId;
}

async function crearRepo(): Promise<{ base: string; repoDir: string }> {
  const base = await mkdtemp(join(tmpdir(), "batuta-arch-e2e-"));
  const repoDir = join(base, "repo");
  await mkdir(repoDir, { recursive: true });
  const ejecutor = new EjecutorComandosReal();
  await ejecutor.ejecutarArgs("git", ["init", "-b", "main"], { cwd: repoDir });
  await ejecutor.ejecutarArgs("git", ["config", "core.autocrlf", "false"], { cwd: repoDir });
  await ejecutor.ejecutarArgs("git", ["config", "user.name", "E2E"], { cwd: repoDir });
  await ejecutor.ejecutarArgs("git", ["config", "user.email", "e2e@example.com"], { cwd: repoDir });
  await writeFile(join(repoDir, "README.md"), "# base\n", "utf8");
  await ejecutor.ejecutarArgs("git", ["add", "README.md"], { cwd: repoDir });
  await ejecutor.ejecutarArgs("git", ["commit", "-m", "init"], { cwd: repoDir });
  return { base, repoDir };
}

describe("e2e batuta run brief.md (Hito 8 / ADR 026)", () => {
  let bin = "";
  const limpiezas: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    bin = await asegurarBinario();
  });

  afterEach(async () => {
    while (limpiezas.length > 0) {
      const fn = limpiezas.pop();
      if (fn) {
        await fn().catch(() => undefined);
      }
    }
  });

  it("recorre brief -> H0 -> spec -> H1 -> plan -> H2 -> subtarea -> H3 -> DONE con main intacta", async () => {
    const { base, repoDir } = await crearRepo();
    const ejecutor = new EjecutorComandosReal();
    limpiezas.push(async () => {
      await ejecutor.ejecutarArgs("git", ["worktree", "prune"], { cwd: repoDir }).catch(() => undefined);
      await rm(base, { recursive: true, force: true });
    });

    const headInicial = (
      await ejecutor.ejecutarArgs("git", ["rev-parse", "HEAD"], { cwd: repoDir })
    ).salidaEstandar.trim();

    const briefPath = join(base, "brief.md");
    const configPath = join(base, "batuta.yaml");
    const guionPath = join(base, "guion.json");
    await writeFile(briefPath, "# Brief\nCrear archivo saludo.txt con hola.\n", "utf8");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "gates:",
        "  - { nombre: ok, comando: 'node -e \"process.exit(0)\"', timeout_seg: 30 }",
        "aprobaciones: { H0_inicio: true, H1_spec: true, H2_plan: true, H3_merge: true }",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      guionPath,
      JSON.stringify({
        llamadas: [
          {
            structuredOutput: {
              status: "SUCCESS",
              summary: "Spec creada",
              spec_markdown: "# SPEC-001\nCrear saludo.txt.\n",
              open_questions: [],
              blocking_question: "",
            },
          },
          {
            structuredOutput: {
              status: "SUCCESS",
              summary: "Plan creado",
              plan: {
                subtareas: [
                  {
                    id: "SUB-01",
                    titulo: "Crear saludo.txt",
                    archivos: ["saludo.txt"],
                    criterios: ["CA-1"],
                    complejidad: "baja",
                  },
                ],
              },
              blocking_question: "",
            },
          },
          {
            archivos: { "saludo.txt": "hola\n" },
          },
        ],
      }),
      "utf8",
    );

    const r0 = ejecutarBin(
      bin,
      ["--repo", repoDir, "run", briefPath, "--config", configPath, "--simulado", guionPath],
      repoDir,
    );
    expect(r0.codigo).toBe(10);
    const runId = extraerRunId(r0.stdout);

    const r1 = ejecutarBin(
      bin,
      ["--repo", repoDir, "approve", runId, "H0", "--simulado", guionPath],
      repoDir,
    );
    expect(r1.codigo).toBe(10);
    expect(r1.stdout).toMatch(/H1/);
    const specEscrita = await readFile(join(repoDir, ".batuta", "runs", runId, "spec.md"), "utf8");
    expect(specEscrita).toContain("SPEC-001");

    const r2 = ejecutarBin(
      bin,
      ["--repo", repoDir, "approve", runId, "H1", "--simulado", guionPath],
      repoDir,
    );
    expect(r2.codigo).toBe(10);
    expect(r2.stdout).toMatch(/H2/);
    const planEscrito = await readFile(join(repoDir, ".batuta", "runs", runId, "plan.json"), "utf8");
    expect(planEscrito).toContain("SUB-01");

    const r3 = ejecutarBin(
      bin,
      ["--repo", repoDir, "approve", runId, "H2", "--simulado", guionPath],
      repoDir,
    );
    expect(r3.codigo).toBe(10);
    expect(r3.stdout).toMatch(/H3/);

    const r4 = ejecutarBin(
      bin,
      ["--repo", repoDir, "approve", runId, "H3", "--simulado", guionPath],
      repoDir,
    );
    expect(r4.codigo).toBe(0);

    const headFinal = (
      await ejecutor.ejecutarArgs("git", ["rev-parse", "HEAD"], { cwd: repoDir })
    ).salidaEstandar.trim();
    expect(headFinal).toBe(headInicial);

    const prog = JSON.parse(
      await readFile(join(repoDir, ".batuta", "runs", runId, "motor.json"), "utf8"),
    ) as { worktree: { ruta: string } };
    const git = new ModuloGitReal(ejecutor);
    await git.eliminarWorktree(prog.worktree.ruta).catch(() => undefined);
  }, 180_000);

  it("maneja NEEDS_INPUT en architect(spec) con código 11 y batuta answer", async () => {
    const { base, repoDir } = await crearRepo();
    const ejecutor = new EjecutorComandosReal();
    limpiezas.push(async () => {
      await ejecutor.ejecutarArgs("git", ["worktree", "prune"], { cwd: repoDir }).catch(() => undefined);
      await rm(base, { recursive: true, force: true });
    });

    const briefPath = join(base, "brief.md");
    const configPath = join(base, "batuta.yaml");
    const guionPath = join(base, "guion.json");
    await writeFile(briefPath, "# Brief\nAlgo ambiguo.\n", "utf8");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "gates:",
        "  - { nombre: ok, comando: 'node -e \"process.exit(0)\"', timeout_seg: 30 }",
        "aprobaciones: { H0_inicio: false, H1_spec: true, H2_plan: false, H3_merge: false }",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      guionPath,
      JSON.stringify({
        llamadas: [
          {
            structuredOutput: {
              status: "NEEDS_INPUT",
              summary: "duda critica",
              spec_markdown: "",
              open_questions: [],
              blocking_question: "¿Cifrar archivo?",
            },
          },
          {
            structuredOutput: {
              status: "SUCCESS",
              summary: "Spec ok",
              spec_markdown: "# SPEC-002\nCon respuesta.\n",
              open_questions: [],
              blocking_question: "",
            },
          },
        ],
      }),
      "utf8",
    );

    const r0 = ejecutarBin(
      bin,
      ["--repo", repoDir, "run", briefPath, "--config", configPath, "--simulado", guionPath],
      repoDir,
    );
    expect(r0.codigo).toBe(11);
    const runId = extraerRunId(r0.stdout);

    const r1 = ejecutarBin(
      bin,
      ["--repo", repoDir, "answer", runId, "Sí, cifrar", "--simulado", guionPath],
      repoDir,
    );
    expect(r1.codigo).toBe(10);
    expect(r1.stdout).toMatch(/H1/);

    const prog = JSON.parse(
      await readFile(join(repoDir, ".batuta", "runs", runId, "motor.json"), "utf8"),
    ) as { worktree: { ruta: string } };
    const git = new ModuloGitReal(ejecutor);
    await git.eliminarWorktree(prog.worktree.ruta).catch(() => undefined);
  }, 180_000);
});
