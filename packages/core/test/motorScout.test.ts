import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ejecutarArchitectSpec,
  guardarProgreso,
  NotificadorNulo,
  parseBatutaConfig,
  parseScoutOutput,
  progresoInicialDesdeBrief,
  RunStore,
  rutaBrief,
  rutaScout,
  type AgentRunner,
  type CambioArchivo,
  type ModuloGit,
} from "../src/index.js";
import { crearRelojFijo, SistemaArchivosMemoria } from "./helpers.js";

function crearGitMock(cambiosGuardia: () => CambioArchivo[] = () => []): {
  git: ModuloGit;
  revertidos: string[];
} {
  const revertidos: string[] = [];
  return {
    revertidos,
    git: {
      comprobacionesPrevias: async () => ({
        esRepo: true, ramaActual: "main", arbolLimpio: true,
        referenciaExiste: true, versionGit: "2.51.0", versionSuficiente: true,
      }),
      crearWorktree: async () => { throw new Error("no usado"); },
      confirmarSubtarea: async () => ({ creado: false, hash: null }),
      listarCambios: async () => cambiosGuardia(),
      volverACommit: async (_r, c) => { revertidos.push(c); },
      eliminarWorktree: async () => ({ worktreeEliminado: true, ramaEliminada: true, errores: [] }),
      listarWorktrees: async () => [],
      detectarHuerfanos: async () => ({ worktreesHuerfanos: [], ramasHuerfanas: [] }),
    },
  };
}

describe("scout opcional y solo lectura (Hito 14)", () => {
  it("valida ScoutOutputSchema y ejecuta scout antes de architect(spec) cuando esta habilitado", async () => {
    expect(() => parseScoutOutput({ resumen: "" })).toThrow(/resumen/i);

    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo("2026-12-31T18:00:00.000Z");
    const dirBatuta = resolve("repo-scout", ".batuta");
    const store = new RunStore(dirBatuta, fs, reloj);
    const runId = await store.iniciarEjecucion();
    await fs.escribirArchivo(rutaBrief(dirBatuta, runId), "# Brief\nAgregar export.\n");

    const progreso = progresoInicialDesdeBrief(runId, "hb", "2026-12-31T18:00:00.000Z");
    progreso.worktree = { ruta: resolve("repo-scout-wt", runId), rama: `batuta/${runId}`, commitBase: "c0", ultimoCommit: "c0" };
    await guardarProgreso(fs, dirBatuta, runId, progreso);

    const roles: string[] = [];
    let promptArch = "";
    const runner: AgentRunner = {
      ejecutar: async (input, ctx) => {
        roles.push(`${input.task_id}:${ctx.rol}`);
        if (ctx.rol === "scout") {
          return {
            exito: true,
            output: null,
            structuredOutput: {
              resumen: "Proyecto ESM con módulo math.",
              archivos_relevantes: [{ ruta: "src/math.ts", motivo: "exporta funciones" }],
              riesgos: ["mantener compatibilidad"],
              preguntas: [],
            },
            motivoFallo: null,
            uso: { tokensEntrada: 200, tokensSalida: 100, turnos: 1 },
            costoEstimado: { montoUsd: null, desconocido: true },
            modeloEfectivo: ctx.modelo,
            duracionMs: 10,
            rutaLog: "",
            reintentos: 0,
          };
        }
        promptArch = ctx.prompt;
        return {
          exito: true,
          output: null,
          structuredOutput: {
            status: "SUCCESS",
            summary: "ok",
            spec_markdown: "# SPEC\nLista.\n",
            open_questions: [],
            blocking_question: "",
          },
          motivoFallo: null,
          uso: { tokensEntrada: 200, tokensSalida: 100, turnos: 1 },
          costoEstimado: { montoUsd: null, desconocido: true },
          modeloEfectivo: ctx.modelo,
          duracionMs: 10,
          rutaLog: "",
          reintentos: 0,
        };
      },
    };
    const config = parseBatutaConfig({
      version_esquema: 1,
      proyecto: "demo",
      scout: { habilitado: true },
      gates: [{ nombre: "ok", comando: "node -v", timeout_seg: 10 }],
    });
    const { git } = crearGitMock();
    const ejecutor = {
      ejecutar: async () => ({ codigoSalida: 0, salidaEstandar: "", salidaError: "", duracionMs: 0, timeoutVencido: false }),
      ejecutarArgs: async () => ({ codigoSalida: 0, salidaEstandar: "", salidaError: "", duracionMs: 0, timeoutVencido: false }),
    };

    const salida = await ejecutarArchitectSpec(
      { runner, git, ejecutor, store, reloj, notificador: new NotificadorNulo(), fs },
      dirBatuta,
      runId,
      config,
    );
    expect(salida).toBeNull();
    expect(roles).toEqual(["SCOUT:scout", "ARCH-SPEC:architect"]);
    expect(promptArch).toContain("src/math.ts");
    expect(await fs.leerArchivo(rutaScout(dirBatuta, runId))).toContain("Proyecto ESM");
  });

  it("revierte y falla cerrado si scout modifica archivos del worktree", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo("2026-12-31T18:00:00.000Z");
    const dirBatuta = resolve("repo-scout2", ".batuta");
    const store = new RunStore(dirBatuta, fs, reloj);
    const runId = await store.iniciarEjecucion();
    await fs.escribirArchivo(rutaBrief(dirBatuta, runId), "# Brief\n");
    const progreso = progresoInicialDesdeBrief(runId, "hb", "2026-12-31T18:00:00.000Z");
    progreso.worktree = { ruta: resolve("repo-scout2-wt", runId), rama: `batuta/${runId}`, commitBase: "c0", ultimoCommit: "c0" };
    await guardarProgreso(fs, dirBatuta, runId, progreso);

    let llamado = false;
    const { git, revertidos } = crearGitMock(() =>
      llamado ? [{ ruta: "sucio.ts", lineasAnadidas: 1, lineasEliminadas: 0 }] : [],
    );
    const runner: AgentRunner = {
      ejecutar: async () => {
        llamado = true;
        return {
          exito: true, output: null,
          structuredOutput: { resumen: "ok", archivos_relevantes: [], riesgos: [], preguntas: [] },
          motivoFallo: null, uso: { tokensEntrada: 10, tokensSalida: 10, turnos: 1 },
          costoEstimado: { montoUsd: null, desconocido: true },
          modeloEfectivo: "rapido", duracionMs: 1, rutaLog: "", reintentos: 0,
        };
      },
    };
    const config = parseBatutaConfig({
      version_esquema: 1, proyecto: "demo", scout: { habilitado: true },
      gates: [{ nombre: "ok", comando: "node -v", timeout_seg: 10 }],
    });
    const ejecutor = {
      ejecutar: async () => ({ codigoSalida: 0, salidaEstandar: "", salidaError: "", duracionMs: 0, timeoutVencido: false }),
      ejecutarArgs: async () => ({ codigoSalida: 0, salidaEstandar: "", salidaError: "", duracionMs: 0, timeoutVencido: false }),
    };

    const res = await ejecutarArchitectSpec(
      { runner, git, ejecutor, store, reloj, notificador: new NotificadorNulo(), fs },
      dirBatuta,
      runId,
      config,
    );
    expect(res?.resultado).toBe("fallida");
    expect(revertidos).toEqual(["c0"]);
  });
});
