import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  EjecutorComandosReal,
  ModuloGitReal,
  construirPromptCortoArchitectAgy,
  escribirContextoArchitectEnWorktree,
  escribirContextoEnWorktree,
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
});
