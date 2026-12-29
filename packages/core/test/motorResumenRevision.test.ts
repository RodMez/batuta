import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  generarCierre,
  guardarProgreso,
  NotificadorNulo,
  parseBatutaConfig,
  progresoInicial,
  RunStore,
  textoSolicitud,
  type AgentRunner,
  type BatutaConfig,
  type DependenciasMotor,
  type EjecutorComandos,
  type ModuloGit,
  type ProgresoMotor,
} from "../src/index.js";
import { crearRelojFijo, SistemaArchivosMemoria } from "./helpers.js";

function crearConfig(politica: "informar" | "bloquear"): BatutaConfig {
  return parseBatutaConfig({
    version_esquema: 1,
    proyecto: "demo",
    alias_modelos: {
      rapido: { modelo: "gemini-helium-low", entrada: 1, salida: 2, ventana: 100_000 },
      medio: { modelo: "gemini-4-hydrogen-medium", entrada: 1, salida: 2, ventana: 100_000 },
      fuerte: { modelo: "gemini-4-hydrogen-high", entrada: 1, salida: 2, ventana: 200_000 },
      revisor: { modelo: "gemini-helium-high", entrada: 10, salida: 20, ventana: 100_000 },
    },
    modelos: {
      scout: "rapido",
      resumenes: "rapido",
      architect: "fuerte",
      "software-engineer": { baja: "rapido", media: "medio", alta: "fuerte" },
      debugger: "fuerte",
      revisores: "revisor",
    },
    gates: [{ nombre: "lint", comando: "node -v", timeout_seg: 30, fase: "subtarea" }],
    revision: {
      habilitada: true,
      revisores: ["code-reviewer"],
      politica,
    },
  });
}

async function prepararEnCheckpoint(params: {
  config: BatutaConfig;
  veredicto: "aprobado" | "bloqueante";
}): Promise<{
  deps: DependenciasMotor;
  dirBatuta: string;
  runId: string;
  progreso: ProgresoMotor;
  revertidos: string[];
}> {
  const fs = new SistemaArchivosMemoria();
  const reloj = crearRelojFijo("2026-12-29T11:00:00.000Z");
  const dirBatuta = resolve("repo-rev", ".batuta");
  const store = new RunStore(dirBatuta, fs, reloj);
  const runId = await store.iniciarEjecucion();
  await fs.escribirArchivo(resolve(dirBatuta, "runs", runId, "spec.md"), "# SPEC\n");
  await store.agregar(runId, { tipo: "spec_creada" });
  await store.agregar(runId, { tipo: "plan_creado" });
  await store.agregar(runId, { tipo: "subtarea_iniciada", paso: "S1" });
  await store.agregar(runId, {
    tipo: "agente_completado",
    paso: "S1",
    payload: { costo_usd: 0.01, modelo: "gemini-4-hydrogen-medium" },
  });
  await store.agregar(runId, { tipo: "checkpoint_creado", paso: "S1" });

  const progreso = progresoInicial(
    runId,
    {
      version_esquema: 1,
      subtareas: [
        { id: "S1", titulo: "Demo", archivos: ["src/a.ts"], criterios: ["c1"], complejidad: "baja" },
      ],
    },
    "hs",
    "hp",
    "2026-12-29T11:00:00.000Z",
  );
  progreso.subtareas[0]!.completada = true;
  progreso.subtareas[0]!.commit = "head222";
  progreso.worktree = {
    ruta: resolve("repo-rev-worktrees", runId),
    rama: `batuta/${runId}`,
    commitBase: "base111",
    ultimoCommit: "head222",
  };
  await guardarProgreso(fs, dirBatuta, runId, progreso);

  const revertidos: string[] = [];
  const git: ModuloGit = {
    comprobacionesPrevias: async () => ({
      esRepo: true, ramaActual: "main", arbolLimpio: true,
      referenciaExiste: true, versionGit: "2.51.0", versionSuficiente: true,
    }),
    crearWorktree: async () => { throw new Error("no usado"); },
    confirmarSubtarea: async () => ({ creado: false, hash: null }),
    listarCambios: async (_r, o) =>
      o?.commitBase === "base111" ? [{ ruta: "src/a.ts", lineasAnadidas: 3, lineasEliminadas: 0 }] : [],
    obtenerDiff: async () => "diff --git a/src/a.ts b/src/a.ts\n+const x = 1;\n",
    volverACommit: async (_r, c) => { revertidos.push(c); },
    eliminarWorktree: async () => ({ worktreeEliminado: true, ramaEliminada: true, errores: [] }),
    listarWorktrees: async () => [],
    detectarHuerfanos: async () => ({ worktreesHuerfanos: [], ramasHuerfanas: [] }),
  };
  const ejecutor: EjecutorComandos = {
    ejecutar: async () => ({ codigoSalida: 0, salidaEstandar: "", salidaError: "", duracionMs: 0, timeoutVencido: false }),
    ejecutarArgs: async () => ({ codigoSalida: 0, salidaEstandar: "", salidaError: "", duracionMs: 0, timeoutVencido: false }),
  };
  const runner: AgentRunner = {
    ejecutar: async (_i, ctx) => ({
      exito: true,
      output: null,
      structuredOutput: {
        veredicto: params.veredicto,
        resumen: `Resultado ${params.veredicto}`,
        hallazgos:
          params.veredicto === "bloqueante"
            ? [{ severidad: "critica", archivo: "src/a.ts", linea: 1, titulo: "Bug grave", descripcion: "Rompe contrato." }]
            : [],
      },
      motivoFallo: null,
      uso: { tokensEntrada: 1000, tokensSalida: 1000, turnos: 1 },
      costoEstimado: { montoUsd: null, desconocido: true },
      modeloEfectivo: ctx.modelo,
      duracionMs: 10,
      rutaLog: "logs/rev.log",
      reintentos: 0,
    }),
  };

  const deps: DependenciasMotor = { runner, git, ejecutor, store, reloj, notificador: new NotificadorNulo(), fs };
  return { deps, dirBatuta, runId, progreso, revertidos };
}

describe("integración revisión en motorResumen y H3 (Hito 12)", () => {
  it("politica informar: pasa CHECKPOINT→REVIEW→FINALIZE, acumula costo y documenta H3 y summary", async () => {
    const config = crearConfig("informar");
    const { deps, dirBatuta, runId } = await prepararEnCheckpoint({ config, veredicto: "bloqueante" });

    expect(await generarCierre(deps, dirBatuta, runId, config)).toBeNull();
    const estadoRev = await deps.store.estado(runId);
    expect(estadoRev.estado).toBe("REVIEW");
    // 0.01 (implementador) + (1000*10 + 1000*20)/1e6 = 0.01 + 0.03 = 0.04
    expect(estadoRev.presupuesto_acumulado_usd).toBe(0.04);

    expect(await generarCierre(deps, dirBatuta, runId, config)).toBeNull();
    expect((await deps.store.estado(runId)).estado).toBe("FINALIZE");

    const resumen = await deps.fs.leerArchivo(resolve(dirBatuta, "runs", runId, "summary.md"));
    expect(resumen).toContain("## Revisión independiente");
    expect(resumen).toContain("Bug grave");

    const h3 = await textoSolicitud(deps, dirBatuta, runId, config, "H3");
    expect(h3).toContain("## Revisión independiente");
    expect(h3).toContain("reports/revision-ronda-1.json");
    expect(h3).toContain("[critica]");
  });

  it("politica bloquear: falla sin revertir commits y reanuda bloqueo si murió en REVIEW", async () => {
    const config = crearConfig("bloquear");
    const { deps, dirBatuta, runId, revertidos } = await prepararEnCheckpoint({ config, veredicto: "bloqueante" });

    const res = await generarCierre(deps, dirBatuta, runId, config);
    expect(res?.resultado).toBe("fallida");
    expect(revertidos).toEqual([]);
    expect((await deps.store.estado(runId)).estado).toBe("FAILED");

    // Caso recuperación: si cayó justo después de revision_completada en REVIEW
    const casoCaida = await prepararEnCheckpoint({ config, veredicto: "bloqueante" });
    await casoCaida.deps.store.agregar(casoCaida.runId, { tipo: "revision_completada" });
    casoCaida.progreso.revision = {
      ronda: 1,
      commitRevisado: "head222",
      rondaCompletada: true,
      veredictoConsolidado: "bloqueante",
      informeRuta: "reports/revision-ronda-1.json",
      resultados: [
        {
          rol: "code-reviewer",
          estado: "completado",
          veredictoEfectivo: "bloqueante",
          hallazgos: [{ severidad: "critica", archivo: "src/a.ts", titulo: "Bug grave", descripcion: "x" }],
          tokensEntrada: 10,
          tokensSalida: 10,
          usd: 0,
          duracionMs: 1,
          intentos: 1,
        },
      ],
    };
    await guardarProgreso(casoCaida.deps.fs, casoCaida.dirBatuta, casoCaida.runId, casoCaida.progreso);
    const resRec = await generarCierre(casoCaida.deps, casoCaida.dirBatuta, casoCaida.runId, config);
    expect(resRec?.resultado).toBe("fallida");
    expect((await casoCaida.deps.store.estado(casoCaida.runId)).estado).toBe("FAILED");
    const eventos = (await casoCaida.deps.store.leer(casoCaida.runId)).eventos;
    expect(eventos.find((e) => e.tipo === "pr_creada")).toBeUndefined();
  });
});
