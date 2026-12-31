import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBatutaConfigYaml } from "@batuta/core";
import { afterEach, describe, expect, it } from "vitest";
import { entornoReal } from "../src/contexto.js";
import { ejecutarInit } from "../src/comandos/init.js";

describe("batuta init", () => {
  const carpetas: string[] = [];

  afterEach(async () => {
    for (const dir of carpetas.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("inicializa un directorio vacío con commit inicial, AGENTS.md, docs/specs y batuta.yaml válido", async () => {
    const dir = await mkdtemp(join(tmpdir(), "batuta-init-"));
    carpetas.push(dir);
    const destino = join(dir, "mi-app");

    const res = await ejecutarInit(
      { repoDir: destino, debug: false },
      entornoReal(),
    );
    expect(res.codigo).toBe(0);
    expect(res.texto).toContain("repositorio creado");
    expect(existsSync(join(destino, ".git"))).toBe(true);
    expect(existsSync(join(destino, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(destino, "docs", "specs", ".gitkeep"))).toBe(true);
    expect(existsSync(join(destino, ".gitignore"))).toBe(true);

    const yaml = await readFile(join(destino, "batuta.yaml"), "utf8");
    const cfg = parseBatutaConfigYaml(yaml);
    expect(cfg.proyecto).toBe("mi-app");
    expect(cfg.specs_en_repo).toBe(true);

    const gitignore = await readFile(join(destino, ".gitignore"), "utf8");
    expect(gitignore).toContain(".batuta/");

    // Idempotencia: una segunda ejecución no sobrescribe archivos ni falla.
    await writeFile(join(destino, "AGENTS.md"), "# Reglas propias\n", "utf8");
    const res2 = await ejecutarInit(
      { repoDir: destino, debug: false },
      entornoReal(),
    );
    expect(res2.codigo).toBe(0);
    expect(res2.texto).toContain("omitido (ya existían commits)");
    expect(await readFile(join(destino, "AGENTS.md"), "utf8")).toBe(
      "# Reglas propias\n",
    );

    // Con --force y --proyecto actualiza las plantillas.
    const res3 = await ejecutarInit(
      { repoDir: destino, proyecto: "Proyecto: Alfa", force: true, debug: false },
      entornoReal(),
    );
    expect(res3.codigo).toBe(0);
    const cfg3 = parseBatutaConfigYaml(
      await readFile(join(destino, "batuta.yaml"), "utf8"),
    );
    expect(cfg3.proyecto).toBe("Proyecto: Alfa");
  }, 60000);

  it("añade .batuta/ a un .gitignore existente sin perder sus líneas", async () => {
    const dir = await mkdtemp(join(tmpdir(), "batuta-init-gi-"));
    carpetas.push(dir);
    await writeFile(join(dir, ".gitignore"), "node_modules/\ndist/", "utf8");

    const res = await ejecutarInit(
      { repoDir: dir, proyecto: "demo", debug: false },
      entornoReal(),
    );
    expect(res.codigo).toBe(0);
    const gi = await readFile(join(dir, ".gitignore"), "utf8");
    expect(gi).toBe("node_modules/\ndist/\n.batuta/\n");
  }, 60000);
});
