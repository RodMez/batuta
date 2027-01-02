import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SANDBOX_DOCKER } from "../src/config.js";
import {
  construirArgsDockerRun,
  construirEntornoClienteDocker,
  filtrarEntornoParaContenedor,
  nombreVolumenNodeModulesParaWorktree,
  sanitizarNombreContenedor,
} from "../src/dockerArgs.js";

describe("dockerArgs (Hito 18, ADR 041)", () => {
  it("aplica endurecimiento obligatorio y no expone valores de env en argv", () => {
    const worktree = resolve("repo-tmp", "wt-1");
    const { args, entornoInyectado, bloqueadas } = construirArgsDockerRun({
      sandbox: { ...DEFAULT_SANDBOX_DOCKER, tmpfs_noexec: true },
      worktreePath: worktree,
      comando: "npm test",
      nombreContenedor: "Run #01/Test!",
      entornoExtra: {
        DATABASE_URL: "file:./data/test.db",
        AUTH_SECRET: "super-secreto-test",
        GITHUB_TOKEN: "ghp_no_debe_entrar",
        TELEGRAM_BOT_TOKEN: "123:abc",
        MI_CLAVE_MODELO: "sk-no",
        DOCKER_HOST: "tcp://evil:2375",
      },
      variablesBloqueadas: ["MI_CLAVE_MODELO"],
    });

    expect(args[0]).toBe("run");
    expect(args).toContain("--rm");
    expect(args).toContain("--init");
    expect(args).toContain("--cap-drop=ALL");
    expect(args).toContain("--security-opt=no-new-privileges");
    expect(args).toContain("--read-only");
    expect(args).toContain("/tmp:rw,nosuid,noexec,size=256m");
    expect(args).toContain("1000:1000");
    expect(args).toContain("none");
    expect(args).toContain("HOME=/tmp");
    expect(args).toContain("NPM_CONFIG_CACHE=/tmp/.npm");
    expect(args).toContain(`type=bind,src=${worktree},dst=/workspace`);
    expect(args.slice(-4)).toEqual([
      "node:22-bookworm-slim",
      "sh",
      "-c",
      "npm test",
    ]);

    const argvTexto = args.join(" ");
    expect(argvTexto).not.toContain("super-secreto-test");
    expect(argvTexto).not.toContain("file:./data/test.db");
    expect(argvTexto).not.toContain("ghp_no_debe_entrar");
    expect(argvTexto).not.toContain("GITHUB_TOKEN");
    expect(argvTexto).not.toContain("MI_CLAVE_MODELO");
    expect(argvTexto).not.toContain("DOCKER_HOST");

    expect(args).toContain("AUTH_SECRET");
    expect(args).toContain("DATABASE_URL");
    expect(entornoInyectado).toEqual({
      AUTH_SECRET: "super-secreto-test",
      DATABASE_URL: "file:./data/test.db",
    });
    expect(bloqueadas).toEqual([
      "DOCKER_HOST",
      "GITHUB_TOKEN",
      "MI_CLAVE_MODELO",
      "TELEGRAM_BOT_TOKEN",
    ]);
  });

  it("soporta volumen_node_modules estable y rechaza rutas con coma o nombres inválidos", () => {
    const worktree = resolve("repo-tmp", "wt-nm");
    const vol = nombreVolumenNodeModulesParaWorktree(worktree);
    expect(vol).toMatch(/^batuta-nm-[a-f0-9]{16}$/);
    expect(sanitizarNombreContenedor("..A/B!!")).toMatch(/^batuta-a-b$/);
    expect(sanitizarNombreContenedor("batuta-a-b")).toBe("batuta-a-b");

    const { args } = construirArgsDockerRun({
      sandbox: { ...DEFAULT_SANDBOX_DOCKER, volumen_node_modules: true },
      worktreePath: worktree,
      comando: "npm run lint",
      nombreContenedor: "gate-lint",
    });
    expect(args).toContain(`type=volume,src=${vol},dst=/workspace/node_modules`);

    expect(() =>
      construirArgsDockerRun({
        sandbox: DEFAULT_SANDBOX_DOCKER,
        worktreePath: resolve("ruta,con,coma"),
        comando: "echo ok",
        nombreContenedor: "gate-x",
      }),
    ).toThrow(/coma/i);

    expect(() => filtrarEntornoParaContenedor({ "MALA-VAR": "1" })).toThrow(
      /inválido/i,
    );
  });

  it("construirEntornoClienteDocker extrae únicamente variables de cliente Docker presentes", () => {
    const env = construirEntornoClienteDocker({
      DOCKER_HOST: "npipe:////./pipe/docker_engine",
      DOCKER_CONFIG: "",
      GITHUB_TOKEN: "secreto",
      PATH: "/usr/bin",
    });
    expect(env).toEqual({ DOCKER_HOST: "npipe:////./pipe/docker_engine" });
  });
});
