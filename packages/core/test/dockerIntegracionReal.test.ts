import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SANDBOX_DOCKER,
  EjecutorComandosReal,
  EjecutorDocker,
  verificarDockerDisponible,
} from "../src/index.js";

const IMAGEN_TEST =
  process.env["BATUTA_DOCKER_TEST_IMAGE"] ?? "node:22-bookworm-slim";

describe("dockerIntegracionReal (Hito 18, skip sin daemon/imagen local)", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it("ejecuta un comando real con --read-only, --network none y usuario no-root", async (ctx) => {
    const base = new EjecutorComandosReal();
    const estado = await verificarDockerDisponible(base, IMAGEN_TEST, {
      timeoutMs: 5_000,
    });
    if (!estado.ok) {
      // Sin red ni pull en pruebas (AGENTS.md): skip explícito cuando falta daemon o imagen local.
      ctx.skip(`Docker local no disponible (${estado.paso}): ${estado.detalle}`);
      return;
    }

    const worktree = await mkdtemp(join(tmpdir(), "batuta-docker-real-"));
    dirs.push(worktree);

    const docker = new EjecutorDocker({
      sandbox: {
        ...DEFAULT_SANDBOX_DOCKER,
        imagen: IMAGEN_TEST,
        red: "none",
        solo_lectura: true,
      },
      worktreePath: worktree,
      base,
      generarEtiqueta: () => "it-real",
    });

    const res = await docker.ejecutar(
      'echo "uid=$(id -u)" && (touch /no-escribe 2>/dev/null && exit 9 || echo "ro=ok") && echo "hola" > /workspace/ok.txt && echo "tmp" > /tmp/ok.txt && cat /proc/net/dev',
      { timeoutMs: 30_000 },
    );

    expect(res.timeoutVencido).toBe(false);
    expect(res.codigoSalida).toBe(0);
    expect(res.salidaEstandar).toContain("uid=1000");
    expect(res.salidaEstandar).toContain("ro=ok");
    expect(res.salidaEstandar).toContain("lo:");
    expect(res.salidaEstandar).not.toMatch(/\beth0:/);
    expect(await readFile(join(worktree, "ok.txt"), "utf8")).toBe("hola\n");
  });
});
