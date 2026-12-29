import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EjecutorComandosReal,
  ModuloGitReal,
  construirPromptCortoArchitectAgy,
  construirPromptCortoRevisorAgy,
  construirPromptRevisor,
  escribirContextoArchitectEnWorktree,
  escribirContextoEnWorktree,
  escribirContextoRevisorEnWorktree,
  sistemaArchivosNode,
} from "../src/index.js";
import { SistemaArchivosMemoria } from "./helpers.js";

const SUBTAREA = {
  id: "SUB-01",
  titulo: "Prueba",
  archivos: ["a.txt"],
  criterios: ["c1"],
  complejidad: "baja" as const,
};

describe("exclusión de .batuta en worktrees (C-02, C-11)", () => {
  const limpiezas: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (limpiezas.length > 0) {
      const fn = limpiezas.pop();
      if (fn) {
        await fn().catch(() => undefined);
      }
    }
  });

  it("resuelve gitdir con espacios y sigue commondir hacia info/exclude común", async () => {
    const fs = new SistemaArchivosMemoria();
    const repo = resolve("Users", "Nombre Apellido", "repo");
    const gitdir = join(repo, ".git", "worktrees", "run-1");
    const worktree = resolve("Users", "Nombre Apellido", "repo-worktrees", "run-1");

    await fs.escribirArchivo(join(worktree, ".git"), `gitdir: ${gitdir}\n`);
    await fs.escribirArchivo(join(gitdir, "commondir"), "../..\n");

    await escribirContextoEnWorktree(fs, worktree, {
      spec: "# spec",
      plan: { subtareas: [SUBTAREA] },
      subtarea: SUBTAREA,
    });

    const excludeComun = fs.verArchivo(join(repo, ".git", "info", "exclude"));
    expect(excludeComun).toContain(".batuta/");
    expect(excludeComun).toContain(".batuta/contexto/");
    // No debe escribir en el gitdir del worktree vinculado (Git lo ignora).
    expect(fs.verArchivo(join(gitdir, "info", "exclude"))).toBeUndefined();
  });

  it("en un worktree real con ruta con espacios, git status ignora .batuta/contexto/", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "batuta ctx c02 "));
    const repoDir = join(baseDir, "mi repo");
    await mkdir(repoDir, { recursive: true });

    const ejecutor = new EjecutorComandosReal();
    await ejecutor.ejecutarArgs("git", ["init", "-b", "main"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["config", "core.autocrlf", "false"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["config", "user.name", "Test"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["config", "user.email", "t@example.com"], { cwd: repoDir });
    await writeFile(join(repoDir, "README.md"), "# base\n", "utf8");
    await ejecutor.ejecutarArgs("git", ["add", "README.md"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["commit", "-m", "init"], { cwd: repoDir });

    limpiezas.push(async () => {
      await ejecutor.ejecutarArgs("git", ["worktree", "prune"], { cwd: repoDir }).catch(() => undefined);
      await rm(baseDir, { recursive: true, force: true }).catch(() => undefined);
    });

    const git = new ModuloGitReal(ejecutor);
    const info = await git.crearWorktree(repoDir, "run-ctx");

    await escribirContextoEnWorktree(
      sistemaArchivosNode,
      info.ruta,
      {
        spec: "# spec",
        plan: { subtareas: [SUBTAREA] },
        subtarea: SUBTAREA,
      },
    );

    const status = await ejecutor.ejecutarArgs(
      "git",
      ["status", "--porcelain=v1", "-uall"],
      { cwd: info.ruta },
    );
    expect(status.salidaEstandar.trim()).toBe("");

    await git.eliminarWorktree(info.ruta);
  }, 60_000);

  it("con ejecutor real consulta git rev-parse --git-path info/exclude", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "batuta ctx rev "));
    const repoDir = join(baseDir, "mi repo");
    await mkdir(repoDir, { recursive: true });

    const ejecutor = new EjecutorComandosReal();
    await ejecutor.ejecutarArgs("git", ["init", "-b", "main"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["config", "core.autocrlf", "false"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["config", "user.name", "Test"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["config", "user.email", "t@example.com"], { cwd: repoDir });
    await writeFile(join(repoDir, "README.md"), "# base\n", "utf8");
    await ejecutor.ejecutarArgs("git", ["add", "README.md"], { cwd: repoDir });
    await ejecutor.ejecutarArgs("git", ["commit", "-m", "init"], { cwd: repoDir });

    limpiezas.push(async () => {
      await ejecutor.ejecutarArgs("git", ["worktree", "prune"], { cwd: repoDir }).catch(() => undefined);
      await rm(baseDir, { recursive: true, force: true }).catch(() => undefined);
    });

    const git = new ModuloGitReal(ejecutor);
    const info = await git.crearWorktree(repoDir, "run-rev");

    await escribirContextoEnWorktree(
      sistemaArchivosNode,
      info.ruta,
      {
        spec: "# spec",
        plan: { subtareas: [SUBTAREA] },
        subtarea: SUBTAREA,
      },
      ejecutor,
    );

    const status = await ejecutor.ejecutarArgs(
      "git",
      ["status", "--porcelain=v1", "-uall"],
      { cwd: info.ruta },
    );
    expect(status.salidaEstandar.trim()).toBe("");

    await git.eliminarWorktree(info.ruta);
  }, 60_000);

  it("escribirContextoArchitectEnWorktree escribe brief y limpia obsoletos y prompt corto cabe en <500 chars", async () => {
    const fs = new SistemaArchivosMemoria();
    const wt = resolve("wt-arch");
    const r1 = await escribirContextoArchitectEnWorktree(fs, wt, {
      brief: "# Brief",
      spec: "# Spec",
      feedback: "error previo",
      reglasRepo: "reglas",
    });
    expect(fs.verArchivo(join(r1.dirContexto, "brief.md"))).toBe("# Brief");
    expect(fs.verArchivo(join(r1.dirContexto, "spec.md"))).toBe("# Spec");
    expect(fs.verArchivo(join(r1.dirContexto, "feedback.md"))).toContain("error previo");

    const promptPlan = construirPromptCortoArchitectAgy("plan", {
      briefRel: r1.briefRutaRel,
      specRel: r1.specRutaRel,
      feedbackRel: r1.feedbackRutaRel,
      reglasRepoRel: r1.reglasRepoRutaRel,
    });
    expect(promptPlan.length).toBeLessThan(500);
    expect(promptPlan).toContain("SOLO LECTURA");
    expect(promptPlan).toContain("Restriccion de sandbox:");

    // Segunda llamada sin feedback/spec/reglas debe borrar obsoletos.
    await escribirContextoArchitectEnWorktree(fs, wt, { brief: "# Brief 2" });
    expect(fs.verArchivo(join(r1.dirContexto, "spec.md"))).toBeUndefined();
    expect(fs.verArchivo(join(r1.dirContexto, "feedback.md"))).toBeUndefined();
    expect(fs.verArchivo(join(r1.dirContexto, "AGENTS.md"))).toBeUndefined();
  });

  it("WP-17 (C-28): rechaza symlinks/junctions y escapes realpath en .batuta/contexto", async () => {
    const fs1 = new SistemaArchivosMemoria();
    const wt = resolve("wt-sym");
    fs1.marcarEnlaceSimbolico(join(wt, ".batuta"));
    await expect(
      escribirContextoEnWorktree(fs1, wt, {
        spec: "# spec",
        plan: { subtareas: [SUBTAREA] },
        subtarea: SUBTAREA,
      }),
    ).rejects.toThrow(/enlace simbólico|junction/i);

    const fs2 = new SistemaArchivosMemoria();
    fs2.marcarEnlaceSimbolico(join(wt, ".batuta", "contexto"));
    await expect(
      escribirContextoArchitectEnWorktree(fs2, wt, { brief: "# b" }),
    ).rejects.toThrow(/enlace simbólico|junction/i);

    const fs3 = new SistemaArchivosMemoria();
    fs3.fijarRutaReal(wt, resolve("wt-sym-real"));
    fs3.fijarRutaReal(join(wt, ".batuta", "contexto"), resolve("fuera-del-wt"));
    await expect(
      escribirContextoEnWorktree(fs3, wt, {
        spec: "# spec",
        plan: { subtareas: [SUBTAREA] },
        subtarea: SUBTAREA,
      }),
    ).rejects.toThrow(/fuera del worktree/i);

    const fs4 = new SistemaArchivosMemoria();
    fs4.marcarEnlaceSimbolico(join(wt, ".batuta", "contexto", "spec.md"));
    await expect(
      escribirContextoEnWorktree(fs4, wt, {
        spec: "# spec",
        plan: { subtareas: [SUBTAREA] },
        subtarea: SUBTAREA,
      }),
    ).rejects.toThrow(/enlace simbólico/i);
  });

  it("WP-17 (C-28): rechaza symlink real en disco si el sistema permite crearlo", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "batuta-wp17-"));
    const wt = join(baseDir, "wt");
    const destino = join(baseDir, "fuera");
    await mkdir(wt, { recursive: true });
    await mkdir(destino, { recursive: true });
    limpiezas.push(() => rm(baseDir, { recursive: true, force: true }));

    try {
      await symlink(destino, join(wt, ".batuta"), process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "EPERM" || code === "EACCES") {
        return;
      }
      throw error;
    }

    await expect(
      escribirContextoEnWorktree(sistemaArchivosNode, wt, {
        spec: "# spec",
        plan: { subtareas: [SUBTAREA] },
        subtarea: SUBTAREA,
      }),
    ).rejects.toThrow(/enlace simbólico|junction/i);
  });

  it("Hito 12: escribe contexto de revisor, borra obsoletos y arma prompts largo y corto (<500 chars)", async () => {
    const fs = new SistemaArchivosMemoria();
    const wt = resolve("wt-rev");
    await fs.crearDir(join(wt, ".batuta", "contexto"));
    await fs.escribirArchivo(join(wt, ".batuta", "contexto", "brief.md"), "viejo");
    await fs.escribirArchivo(join(wt, ".batuta", "contexto", "plan.json"), "{}");

    const r1 = await escribirContextoRevisorEnWorktree(fs, wt, {
      spec: "# Spec",
      diff: "diff --git a/src/a.ts b/src/a.ts\r\n+const a = 1;\r\n",
      archivosModificados: ["src/a.ts", "package-lock.json (lockfile excluido del patch)"],
      reglasRepo: "# Reglas",
      feedback: "veredicto inválido",
    });
    expect(fs.verArchivo(join(r1.dirContexto, "brief.md"))).toBeUndefined();
    expect(fs.verArchivo(join(r1.dirContexto, "plan.json"))).toBeUndefined();
    expect(fs.verArchivo(join(r1.dirContexto, "diff.patch"))).not.toContain("\r");
    expect(fs.verArchivo(join(r1.dirContexto, "archivos-modificados.txt"))).toContain("package-lock.json");
    expect(fs.verArchivo(join(r1.dirContexto, "feedback.md"))).toContain("veredicto inválido");

    const promptCorto = construirPromptCortoRevisorAgy("security-reviewer", {
      specRel: r1.specRutaRel,
      diffRel: r1.diffRutaRel,
      archivosRel: r1.archivosRutaRel,
      reglasRepoRel: r1.reglasRepoRutaRel,
      feedbackRel: r1.feedbackRutaRel,
    });
    expect(promptCorto.length).toBeLessThan(500);
    expect(promptCorto).toContain("SOLO LECTURA");
    expect(promptCorto).toContain(".batuta/contexto/diff.patch");
    expect(promptCorto).toContain(".batuta/contexto/feedback.md");

    const promptLargo = await construirPromptRevisor("code-reviewer", {
      spec: "# Spec",
      reglasRepo: "# Reglas",
      archivosModificados: ["src/a.ts"],
      diff: "+export const a = 1;\n",
      feedback: "corrige JSON",
    });
    expect(promptLargo).toContain("Code Reviewer");
    expect(promptLargo).toContain("+export const a = 1;");
    expect(promptLargo).toContain("corrige JSON");

    await escribirContextoRevisorEnWorktree(fs, wt, {
      spec: "# Spec 2",
      diff: "+x\n",
      archivosModificados: ["src/a.ts"],
    });
    expect(fs.verArchivo(join(r1.dirContexto, "feedback.md"))).toBeUndefined();
    expect(fs.verArchivo(join(r1.dirContexto, "AGENTS.md"))).toBeUndefined();
  });
});
