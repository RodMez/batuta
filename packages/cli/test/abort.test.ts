import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RunStore,
  type ModuloGit,
  type ResultadoLimpiezaWorktree,
} from "@batuta/core";
import { crearRelojFijo } from "../../core/test/helpers.js";
import { ejecutarAbort } from "../src/comandos/abort.js";
import { entornoReal, type EntornoCLI } from "../src/contexto.js";
import { crearRepoDesechable } from "./utilidades.js";

function crearEntornoConGitAbort(
  limpieza: ResultadoLimpiezaWorktree,
  onEliminar?: () => void,
): { entorno: EntornoCLI; base: EntornoCLI } {
  const base = entornoReal();
  const git: ModuloGit = {
    ...base.git,
    eliminarWorktree: async () => {
      onEliminar?.();
      return limpieza;
    },
  };
  return { entorno: { ...base, git }, base };
}

async function sembrarEjecucionActiva(
  repoDir: string,
  base: EntornoCLI,
): Promise<string> {
  const dirBatuta = join(repoDir, ".batuta");
  const store = new RunStore(
    dirBatuta,
    base.fs,
    crearRelojFijo("2026-12-29T00:00:00Z"),
  );
  const runId = await store.iniciarEjecucion();
  const runDir = join(dirBatuta, "runs", runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "motor.json"),
    JSON.stringify({
      version: 1,
      runId,
      inicioIso: "2026-12-29T00:00:00Z",
      specHash: "",
      planHash: "",
      aprobaciones: {
        H0: { aprobada: false },
        H1: { aprobada: false },
        H2: { aprobada: false },
        H3: { aprobada: false },
      },
      subtareaIndice: 0,
      totalSubtareas: 0,
      subtareas: [],
      tokensAcumulados: 0,
      usdAcumulado: 0,
      usdDesconocido: false,
      advertenciaEmitida: false,
      preguntasUsadas: 0,
      usoPorRol: {},
      gatesFallidosGlobal: [],
      worktree: {
        ruta: join(repoDir, "..", "wt-demo"),
        rama: `batuta/${runId}`,
        commitBase: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
        ultimoCommit: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
      },
    }),
    "utf8",
  );
  return runId;
}

describe("comandos/abort.ts (WP-30 / C-45)", () => {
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

  it("sin --yes y rechazo en confirmación no aborta ni elimina el worktree", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    let elimino = false;
    const { entorno, base } = crearEntornoConGitAbort(
      { worktreeEliminado: true, ramaEliminada: true, errores: [] },
      () => {
        elimino = true;
      },
    );
    const runId = await sembrarEjecucionActiva(repoDir, base);

    const res = await ejecutarAbort(
      { runId, repoDir, yes: false, debug: false },
      entorno,
      async () => false,
    );
    expect(res.codigo).toBe(2);
    expect(res.texto).toMatch(/requiere confirmación/i);
    expect(elimino).toBe(false);
    const store = new RunStore(join(repoDir, ".batuta"), base.fs);
    expect((await store.estado(runId)).estado).toBe("INTAKE");
  });

  it("sin --yes y aceptación en confirmación aborta en ABORTED y limpia", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    let elimino = false;
    const { entorno, base } = crearEntornoConGitAbort(
      { worktreeEliminado: true, ramaEliminada: true, errores: [] },
      () => {
        elimino = true;
      },
    );
    const runId = await sembrarEjecucionActiva(repoDir, base);

    const res = await ejecutarAbort(
      { runId, repoDir, yes: false, debug: false },
      entorno,
      async () => true,
    );
    expect(res.codigo).toBe(0);
    expect(res.texto).toMatch(/Abortada y limpia/i);
    expect(elimino).toBe(true);
    const store = new RunStore(join(repoDir, ".batuta"), base.fs);
    expect((await store.estado(runId)).estado).toBe("ABORTED");
  });

  it("con --yes y run_id válido inexistente devuelve código 2", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const res = await ejecutarAbort(
      { runId: "RUN-2026-12-29-999", repoDir, yes: true, debug: false },
      entornoReal(),
    );
    expect(res.codigo).toBe(2);
    expect(res.texto).toMatch(/Ejecución desconocida/i);
  });

  it("con --yes reporta limpieza parcial cuando eliminarWorktree deja errores", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const { entorno, base } = crearEntornoConGitAbort({
      worktreeEliminado: false,
      ramaEliminada: true,
      errores: ["directorio en uso"],
    });
    const runId = await sembrarEjecucionActiva(repoDir, base);

    const res = await ejecutarAbort(
      { runId, repoDir, yes: true, debug: false },
      entorno,
    );
    expect(res.codigo).toBe(0);
    expect(res.texto).toMatch(/limpieza parcial/i);
    expect(res.texto).toContain("directorio en uso");
  });

  it("con run_id inválido falla con código 2 sin preguntar confirmación", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    let pregunto = false;
    const res = await ejecutarAbort(
      { runId: "../../evil", repoDir, yes: false, debug: false },
      entornoReal(),
      async () => {
        pregunto = true;
        return true;
      },
    );
    expect(res.codigo).toBe(2);
    expect(res.texto).toMatch(/Identificador de ejecución inválido/i);
    expect(pregunto).toBe(false);
  });
});
