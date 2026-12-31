import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MotorFlujo,
  NotificadorNulo,
  parseBatutaConfig,
  RunStore,
  type AgentRunner,
  type BatutaConfig,
  type CambioArchivo,
  type ModuloGit,
} from "../src/index.js";
import { crearRelojFijo, SistemaArchivosMemoria } from "./helpers.js";

function configCorregir(over?: Partial<NonNullable<BatutaConfig["revision"]>>): BatutaConfig {
  return parseBatutaConfig({
    version_esquema: 1,
    proyecto: "demo",
    alias_modelos: {
      rapido: { modelo: "gemini-helium-low", entrada: 1, salida: 1, ventana: 100_000 },
      medio: { modelo: "gemini-4-hydrogen-medium", entrada: 1, salida: 1, ventana: 100_000 },
      fuerte: { modelo: "gemini-4-hydrogen-high", entrada: 1, salida: 1, ventana: 200_000 },
      revisor: { modelo: "gemini-helium-high", entrada: 10, salida: 10, ventana: 100_000 },
    },
    modelos: {
      scout: "rapido",
      resumenes: "rapido",
      architect: "fuerte",
      "software-engineer": { baja: "rapido", media: "medio", alta: "fuerte" },
      debugger: "fuerte",
      revisores: "revisor",
    },
    aprobaciones: { H0_inicio: false, H1_spec: false, H2_plan: false, H3_merge: true },
    gates: [{ nombre: "ok", comando: "node -v", timeout_seg: 30, fase: "subtarea" }],
    revision: {
      habilitada: true,
      revisores: ["code-reviewer"],
      politica: "corregir",
      max_correcciones: 1,
      al_agotar_rondas: "informar",
      ...over,
    },
  });
}

function crearEntorno(params: {
  runner: AgentRunner;
  archivosCambio?: () => CambioArchivo[];
  gateFallaEnFix?: () => boolean;
}) {
  const fs = new SistemaArchivosMemoria();
  const reloj = crearRelojFijo("2026-12-31T01:00:00.000Z");
  const dirBatuta = resolve("repo-12b", ".batuta");
  const repoDir = resolve("repo-12b");
  const store = new RunStore(dirBatuta, fs, reloj);
  let commitSeq = 0;
  const revertidos: string[] = [];
  const commitsConfirmados: string[] = [];

  const git: ModuloGit = {
    comprobacionesPrevias: async () => ({
      esRepo: true, ramaActual: "main", arbolLimpio: true,
      referenciaExiste: true, versionGit: "2.51.0", versionSuficiente: true,
    }),
    crearWorktree: async (_repo, runId) => ({
      ruta: resolve("repo-12b-worktrees", runId),
      rama: `batuta/${runId}`,
      commitBase: "base000",
    }),
    confirmarSubtarea: async (_r, mensaje) => {
      if (mensaje.startsWith("docs(specs):")) {
        return { creado: true, hash: "commit-spec" };
      }
      commitSeq += 1;
      const hash = `commit-${commitSeq}`;
      commitsConfirmados.push(hash);
      return { creado: true, hash };
    },
    listarCambios: async () =>
      params.archivosCambio ? params.archivosCambio() : [{ ruta: "src/a.ts", lineasAnadidas: 5, lineasEliminadas: 0 }],
    obtenerDiff: async () => "diff --git a/src/a.ts b/src/a.ts\n+const x = 1;\n",
    volverACommit: async (_r, c) => { revertidos.push(c); },
    eliminarWorktree: async () => ({ worktreeEliminado: true, ramaEliminada: true, errores: [] }),
    listarWorktrees: async () => [],
    detectarHuerfanos: async () => ({ worktreesHuerfanos: [], ramasHuerfanas: [] }),
  };
  const ejecutor = {
    ejecutar: async () => ({
      codigoSalida: params.gateFallaEnFix?.() ? 1 : 0,
      salidaEstandar: "",
      salidaError: params.gateFallaEnFix?.() ? "gate fail" : "",
      duracionMs: 1,
      timeoutVencido: false,
    }),
    ejecutarArgs: async () => ({ codigoSalida: 0, salidaEstandar: "", salidaError: "", duracionMs: 1, timeoutVencido: false }),
  };
  const motor = new MotorFlujo({ runner: params.runner, git, ejecutor, store, reloj, notificador: new NotificadorNulo(), fs });
  return { motor, fs, store, dirBatuta, repoDir, revertidos, commitsConfirmados };
}

function respuestaRev(criticas: number, archivo = "src/a.ts") {
  const hallazgos = Array.from({ length: criticas }, (_, i) => ({
    severidad: "critica" as const,
    archivo,
    linea: i + 1,
    titulo: `Critica ${i + 1}`,
    descripcion: "Detalle",
  }));
  return {
    exito: true,
    output: null,
    structuredOutput: {
      veredicto: criticas > 0 ? ("bloqueante" as const) : ("aprobado" as const),
      resumen: `criticas=${criticas}`,
      hallazgos,
    },
    motivoFallo: null,
    uso: { tokensEntrada: 1000, tokensSalida: 1000, turnos: 1 },
    costoEstimado: { montoUsd: null, desconocido: true },
    modeloEfectivo: "gemini-helium-high",
    duracionMs: 10,
    rutaLog: "logs/r.log",
    reintentos: 0,
  };
}

function respuestaImpl(resumen = "ok") {
  return {
    exito: true,
    output: {
      status: "SUCCESS" as const,
      summary: resumen,
      files_modified: ["src/a.ts"],
      reported_checks: [],
      continuation_notes: "",
      blocking_question: "",
    },
    motivoFallo: null,
    uso: { tokensEntrada: 1000, tokensSalida: 1000, turnos: 1 },
    costoEstimado: { montoUsd: null, desconocido: true },
    modeloEfectivo: "gemini-4-hydrogen-medium",
    duracionMs: 10,
    rutaLog: "logs/i.log",
    reintentos: 0,
  };
}

const PLAN = {
  version_esquema: 1,
  subtareas: [{ id: "SUB-01", titulo: "Inicial", archivos: ["src/a.ts"], criterios: ["c1"], complejidad: "baja" as const }],
};

describe("politica corregir e2e en MotorFlujo (Hito 12b)", () => {
  it("ejecuta rev 1 -> REV-FIX-1 -> rev 2 aprobada, sin mutar plan.json y consolidando costos", async () => {
    const llamadas: string[] = [];
    const runner: AgentRunner = {
      ejecutar: async (input) => {
        llamadas.push(`${input.task_id}:${input.agent_role}`);
        if (input.task_id === "REV-R1-code-reviewer") return respuestaRev(1);
        if (input.task_id === "REV-R2-code-reviewer") return respuestaRev(0);
        return respuestaImpl();
      },
    };
    const { motor, fs, store, dirBatuta, repoDir } = crearEntorno({ runner });
    const res = await motor.iniciar({ config: configCorregir(), specContenido: "# S", planContenido: PLAN, reglasRepo: "", directorioRepo: repoDir, dirBatuta });
    expect(res).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H3" });
    expect(llamadas).toEqual([
      "SUB-01:software-engineer",
      "REV-R1-code-reviewer:code-reviewer",
      "REV-FIX-1:software-engineer",
      "REV-R2-code-reviewer:code-reviewer",
    ]);

    const estado = await store.estado(res.runId);
    // 2 llamadas impl (0.002 c/u) + 2 llamadas rev (0.02 c/u) = 0.044
    expect(estado.presupuesto_acumulado_usd).toBe(0.044);
    const summary = await fs.leerArchivo(resolve(dirBatuta, "runs", res.runId, "summary.md"));
    expect(summary).toContain("REV-FIX-1: aplicada");
    expect(summary).toContain("Ronda final: 2");
  });

  it("revierte a commitPreFix si la ronda 2 empeora los hallazgos (guarda anti-regresion)", async () => {
    const runner: AgentRunner = {
      ejecutar: async (input) => {
        if (input.task_id === "REV-R1-code-reviewer") return respuestaRev(1);
        if (input.task_id === "REV-R2-code-reviewer") return respuestaRev(2);
        return respuestaImpl();
      },
    };
    const { motor, fs, store, dirBatuta, repoDir, revertidos } = crearEntorno({ runner });
    const res = await motor.iniciar({ config: configCorregir(), specContenido: "# S", planContenido: PLAN, reglasRepo: "", directorioRepo: repoDir, dirBatuta });
    expect(res).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H3" });
    expect(revertidos).toContain("commit-1");
    expect((await store.estado(res.runId)).presupuesto_acumulado_usd).toBe(0.044);
    const summary = await fs.leerArchivo(resolve(dirBatuta, "runs", res.runId, "summary.md"));
    expect(summary).toContain("regresion");
    expect(summary).toContain("REV-FIX-1: revertida");
  });

  it("si REV-FIX-1 falla gates revierte a commitPreFix y aplica al_agotar_rondas=bloquear", async () => {
    let enFix = false;
    const runner: AgentRunner = {
      ejecutar: async (input) => {
        if (input.task_id === "REV-R1-code-reviewer") return respuestaRev(1);
        if (input.task_id === "REV-FIX-1") { enFix = true; return respuestaImpl(); }
        return respuestaImpl();
      },
    };
    const { motor, fs, store, dirBatuta, repoDir, revertidos } = crearEntorno({ runner, gateFallaEnFix: () => enFix });
    const res = await motor.iniciar({
      config: configCorregir({ al_agotar_rondas: "bloquear" }),
      specContenido: "# S", planContenido: PLAN, reglasRepo: "", directorioRepo: repoDir, dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    expect(revertidos).toContain("commit-1");
    expect((await store.estado(res.runId)).estado).toBe("FAILED");
    const motorJson = JSON.parse(await fs.leerArchivo(resolve(dirBatuta, "runs", res.runId, "motor.json"))) as { worktree: { ultimoCommit: string }; revision: { motivoDetencion: string } };
    expect(motorJson.worktree.ultimoCommit).toBe("commit-1");
    expect(motorJson.revision.motivoDetencion).toBe("gates_fallidos");
  });

  it("omite REV-FIX-1 si el hallazgo solo apunta a rutas prohibidas o fuera del diff", async () => {
    const runner: AgentRunner = {
      ejecutar: async (input) => {
        if (input.task_id === "REV-R1-code-reviewer") return respuestaRev(1, "batuta.yaml");
        return respuestaImpl();
      },
    };
    const { motor, fs, dirBatuta, repoDir } = crearEntorno({ runner });
    const res = await motor.iniciar({ config: configCorregir(), specContenido: "# S", planContenido: PLAN, reglasRepo: "", directorioRepo: repoDir, dirBatuta });
    expect(res).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H3" });
    const summary = await fs.leerArchivo(resolve(dirBatuta, "runs", res.runId, "summary.md"));
    expect(summary).toContain("sin_archivos_validos");
    expect(summary).toContain("REV-FIX-1: omitida");
  });
});
