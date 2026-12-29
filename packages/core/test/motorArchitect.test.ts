import { describe, expect, it } from "vitest";
import {
  MotorFlujo,
  NotificadorNulo,
  RunStore,
  leerProgreso,
  parseBatutaConfig,
  rutaPlan,
  rutaSpec,
  type AgentCallContext,
  type AgentInput,
  type AgentRunResult,
  type AgentRunner,
  type BatutaConfig,
  type CambioArchivo,
  type EjecutorComandos,
  type ModuloGit,
} from "../src/index.js";
import { SistemaArchivosMemoria, crearRelojFijo } from "./helpers.js";

function configCompleta(conH = false): BatutaConfig {
  return parseBatutaConfig({
    proyecto: "repo",
    gates: [{ nombre: "ok", comando: "echo ok", timeout_seg: 30 }],
    alias_modelos: {
      rapido: { modelo: "m-rapido", entrada: 1, salida: 2, ventana: 100_000 },
      medio: { modelo: "m-medio", entrada: 1, salida: 2, ventana: 100_000 },
      fuerte: { modelo: "m-fuerte", entrada: 1, salida: 2, ventana: 200_000 },
      revisor: { modelo: "m-revisor", entrada: 1, salida: 2, ventana: 100_000 },
    },
    modelos: {
      scout: "rapido",
      resumenes: "rapido",
      architect: "fuerte",
      "software-engineer": { baja: "rapido", media: "medio", alta: "fuerte" },
      debugger: "fuerte",
      revisores: "revisor",
    },
    aprobaciones: {
      H0_inicio: conH,
      H1_spec: conH,
      H2_plan: conH,
      H3_merge: conH,
    },
  });
}

function ejecutorOk(): EjecutorComandos {
  const ok = async () => ({
    codigoSalida: 0,
    salidaEstandar: "ok",
    salidaError: "",
    duracionMs: 1,
    timeoutVencido: false,
  });
  return { ejecutar: ok, ejecutarArgs: ok };
}

function baseResultado(extra: Partial<AgentRunResult>): AgentRunResult {
  return {
    exito: true,
    output: null,
    motivoFallo: null,
    uso: { tokensEntrada: 50, tokensSalida: 20, turnos: 1 },
    costoEstimado: { montoUsd: 0.0001, desconocido: false },
    modeloEfectivo: "m-fuerte",
    duracionMs: 5,
    rutaLog: "",
    reintentos: 0,
    ...extra,
  };
}

const SPEC_VALIDA = {
  status: "SUCCESS",
  summary: "Spec generada",
  spec_markdown: "# SPEC-001\nAgregar clamp(x, min, max).\n",
  open_questions: ["¿Lanzar si min > max?"],
  blocking_question: "",
};

const PLAN_VALIDO = {
  status: "SUCCESS",
  summary: "Plan generado",
  plan: {
    subtareas: [
      {
        id: "SUB-01",
        titulo: "Agregar clamp",
        archivos: ["src/clamp.ts"],
        criterios: ["CA-1"],
        complejidad: "baja",
      },
    ],
  },
  blocking_question: "",
};

describe("motorArchitect (Hito 8 / ADR 026)", () => {
  function montar(
    runner: AgentRunner,
    listarCambios: () => Promise<CambioArchivo[]>,
    onVolverACommit?: () => void,
  ) {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const git: ModuloGit = {
      comprobacionesPrevias: async () => ({
        esRepo: true,
        ramaActual: "main",
        arbolLimpio: true,
        referenciaExiste: true,
        versionGit: "2.45.0",
        versionSuficiente: true,
      }),
      crearWorktree: async (_r, runId) => ({
        ruta: `/worktrees/${runId}`,
        rama: `batuta/${runId}`,
        commitBase: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
      }),
      confirmarSubtarea: async () => ({
        creado: true,
        hash: "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222",
        mensaje: "ok",
      }),
      listarCambios,
      volverACommit: async () => {
        onVolverACommit?.();
      },
      eliminarWorktree: async () => ({
        worktreeEliminado: true,
        ramaEliminada: true,
        errores: [],
      }),
      listarWorktrees: async () => [],
      detectarHuerfanos: async () => ({ worktreesHuerfanos: [], ramasHuerfanas: [] }),
    };
    const motor = new MotorFlujo({
      runner,
      git,
      ejecutor: ejecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });
    return { motor, store, fs, dirBatuta };
  }

  it("recorre brief -> H0 -> architect(spec) -> H1 -> architect(plan) -> H2 -> subtarea -> H3 -> DONE", async () => {
    let enImplementacion = false;
    const esquemas: Array<string | undefined> = [];
    const runner: AgentRunner = {
      async ejecutar(_input: AgentInput, ctx: AgentCallContext) {
        esquemas.push(ctx.tipoEsquemaSalida);
        if (ctx.tipoEsquemaSalida === "architect_spec") {
          return baseResultado({ structuredOutput: SPEC_VALIDA });
        }
        if (ctx.tipoEsquemaSalida === "architect_plan") {
          return baseResultado({ structuredOutput: PLAN_VALIDO });
        }
        enImplementacion = true;
        return baseResultado({
          output: {
            status: "SUCCESS",
            summary: "clamp listo",
            files_modified: ["src/clamp.ts"],
            reported_checks: [],
            continuation_notes: "",
            blocking_question: "",
          },
        });
      },
    };
    const { motor, store, fs, dirBatuta } = montar(runner, async () =>
      enImplementacion
        ? [{ ruta: "src/clamp.ts", lineasAnadidas: 3, lineasEliminadas: 0, lineasAnadidasTexto: ["export const clamp = 1;"] }]
        : [],
    );

    const r0 = await motor.iniciar({
      config: configCompleta(true),
      briefContenido: "# Brief\nImplementar clamp.\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(r0.resultado).toBe("pausa-aprobacion");
    if (r0.resultado !== "pausa-aprobacion") throw new Error("esperaba H0");
    expect(r0.puerta).toBe("H0");

    const r1 = await motor.aprobar(r0.runId, dirBatuta, "H0");
    expect(r1).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H1" });
    expect(fs.verArchivo(rutaSpec(dirBatuta, r0.runId))).toContain("SPEC-001");

    const r2 = await motor.aprobar(r0.runId, dirBatuta, "H1");
    expect(r2).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H2" });
    expect(fs.verArchivo(rutaPlan(dirBatuta, r0.runId))).toContain("SUB-01");

    const r3 = await motor.aprobar(r0.runId, dirBatuta, "H2");
    expect(r3).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H3" });

    const r4 = await motor.aprobar(r0.runId, dirBatuta, "H3");
    expect(r4.resultado).toBe("terminada");
    expect((await store.estado(r0.runId)).estado).toBe("DONE");
    expect(esquemas).toEqual(["architect_spec", "architect_plan", undefined]);
  });

  it("reintenta una sola vez si plan.json falla validación y pasa en el segundo intento", async () => {
    let llamadasPlan = 0;
    let enImplementacion = false;
    let promptSegundo = "";
    const runner: AgentRunner = {
      async ejecutar(_i, ctx) {
        if (ctx.tipoEsquemaSalida === "architect_spec") {
          return baseResultado({ structuredOutput: SPEC_VALIDA });
        }
        if (ctx.tipoEsquemaSalida === "architect_plan") {
          llamadasPlan += 1;
          if (llamadasPlan === 1) {
            return baseResultado({
              exito: false,
              motivoFallo: "salida_invalida",
              errorValidacion: "subtareas.0.archivos demasiado corto",
            });
          }
          promptSegundo = ctx.prompt;
          return baseResultado({ structuredOutput: PLAN_VALIDO });
        }
        enImplementacion = true;
        return baseResultado({
          output: {
            status: "SUCCESS",
            summary: "ok",
            files_modified: ["src/clamp.ts"],
            reported_checks: [],
            continuation_notes: "",
            blocking_question: "",
          },
        });
      },
    };
    const { motor, dirBatuta } = montar(runner, async () =>
      enImplementacion
        ? [{ ruta: "src/clamp.ts", lineasAnadidas: 1, lineasEliminadas: 0, lineasAnadidasTexto: ["ok"] }]
        : [],
    );
    const res = await motor.iniciar({
      config: configCompleta(false),
      briefContenido: "# Brief\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(res.resultado).toBe("terminada");
    expect(llamadasPlan).toBe(2);
    expect(promptSegundo).toContain("subtareas.0.archivos demasiado corto");
  });

  it("falla cerrado sin escribir plan.json si ambos intentos de plan son inválidos", async () => {
    let llamadasPlan = 0;
    const runner: AgentRunner = {
      async ejecutar(_i, ctx) {
        if (ctx.tipoEsquemaSalida === "architect_spec") {
          return baseResultado({ structuredOutput: SPEC_VALIDA });
        }
        llamadasPlan += 1;
        return baseResultado({
          exito: false,
          motivoFallo: "salida_invalida",
          errorValidacion: "plan inválido persistente",
        });
      },
    };
    const { motor, fs, dirBatuta } = montar(runner, async () => []);
    const res = await motor.iniciar({
      config: configCompleta(false),
      briefContenido: "# Brief\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    expect(llamadasPlan).toBe(2);
    expect(fs.verArchivo(rutaPlan(dirBatuta, res.runId))).toBeUndefined();
  });

  it("soporta NEEDS_INPUT en spec y WAITING_QUOTA en plan retomando el paso correcto", async () => {
    let paso = 0;
    let promptConRespuesta = "";
    const runner: AgentRunner = {
      async ejecutar(_i, ctx) {
        paso += 1;
        if (paso === 1) {
          return baseResultado({
            structuredOutput: {
              status: "NEEDS_INPUT",
              summary: "duda",
              spec_markdown: "",
              open_questions: [],
              blocking_question: "¿Acepta negativos?",
            },
          });
        }
        if (paso === 2) {
          promptConRespuesta = ctx.prompt;
          return baseResultado({ structuredOutput: SPEC_VALIDA });
        }
        if (paso === 3) {
          return baseResultado({
            exito: false,
            motivoFallo: "cuota_agotada",
            uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
            resetTime: "2026-12-23T12:00:00Z",
            bucketsBajoUmbral: ["gemini-5h"],
          });
        }
        if (paso === 4) {
          expect(ctx.tipoEsquemaSalida).toBe("architect_plan");
          return baseResultado({ structuredOutput: PLAN_VALIDO });
        }
        return baseResultado({
          output: {
            status: "SUCCESS",
            summary: "ok",
            files_modified: ["src/clamp.ts"],
            reported_checks: [],
            continuation_notes: "",
            blocking_question: "",
          },
        });
      },
    };
    const { motor, store, fs, dirBatuta } = montar(runner, async () =>
      paso >= 5
        ? [{ ruta: "src/clamp.ts", lineasAnadidas: 1, lineasEliminadas: 0, lineasAnadidasTexto: ["ok"] }]
        : [],
    );

    const r0 = await motor.iniciar({
      config: configCompleta(false),
      briefContenido: "# Brief\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(r0).toMatchObject({ resultado: "pausa-entrada", pregunta: "¿Acepta negativos?" });
    expect((await store.estado(r0.runId)).estado).toBe("WAITING_INPUT");

    const r1 = await motor.responderEntrada(r0.runId, dirBatuta, "Sí, negativos permitidos");
    expect(promptConRespuesta).toContain("Sí, negativos permitidos");
    expect(r1).toMatchObject({ resultado: "pausa-cuota", resetTime: "2026-12-23T12:00:00Z" });
    expect((await store.estado(r0.runId)).estado).toBe("WAITING_QUOTA");

    const r2 = await motor.reanudar(r0.runId, dirBatuta);
    expect(r2.resultado).toBe("terminada");
    expect((await leerProgreso(fs, dirBatuta, r0.runId)).pausaCuota).toBeUndefined();
  });

  it("falla cerrado y revierte el worktree si architect modifica archivos", async () => {
    let ensuciado = false;
    let revertido = false;
    const runner: AgentRunner = {
      async ejecutar() {
        ensuciado = true;
        return baseResultado({ structuredOutput: SPEC_VALIDA });
      },
    };
    const { motor, fs, dirBatuta } = montar(
      runner,
      async () =>
        ensuciado
          ? [{ ruta: "codigo.ts", lineasAnadidas: 1, lineasEliminadas: 0, lineasAnadidasTexto: ["bad"] }]
          : [],
      () => {
        revertido = true;
      },
    );

    const res = await motor.iniciar({
      config: configCompleta(false),
      briefContenido: "# Brief\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    expect(revertido).toBe(true);
    expect(fs.verArchivo(rutaSpec(dirBatuta, res.runId))).toBeUndefined();
  });

  it("emite advertencia no bloqueante plan_sobreparticionado antes de H2 y pide consolidar", async () => {
    let promptPlan = "";
    const runner: AgentRunner = {
      async ejecutar(_input, ctx) {
        if (ctx.tipoEsquemaSalida === "architect_spec") {
          return baseResultado({ structuredOutput: SPEC_VALIDA });
        }
        promptPlan = ctx.prompt;
        return baseResultado({
          structuredOutput: {
            status: "SUCCESS",
            summary: "plan sobrepartido",
            plan: {
              version_esquema: 1,
              subtareas: [
                {
                  id: "T1",
                  titulo: "Base",
                  archivos: ["tests/api-audit.test.ts"],
                  criterios: ["c1"],
                  complejidad: "baja",
                },
                {
                  id: "T2",
                  titulo: "Casos",
                  archivos: ["tests/api-audit.test.ts"],
                  criterios: ["c2"],
                  complejidad: "baja",
                },
              ],
            },
            blocking_question: "",
          },
        });
      },
    };
    const { motor, fs, dirBatuta } = montar(runner, async () => []);
    const res = await motor.iniciar({
      config: configCompleta(true),
      briefContenido: "# Brief\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(res).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H0" });
    await motor.aprobar(res.runId, dirBatuta, "H0");
    const r2 = await motor.aprobar(res.runId, dirBatuta, "H1");
    expect(r2).toMatchObject({ resultado: "pausa-aprobacion", puerta: "H2" });
    expect(promptPlan).toMatch(/300/);
    const eventos = (fs.verArchivo(`${dirBatuta}/runs/${res.runId}/events.jsonl`) ?? "")
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as { tipo: string; payload: Record<string, unknown> });
    const aviso = eventos.find(
      (e) => e.tipo === "advertencia" && e.payload["aviso"] === "plan_sobreparticionado",
    );
    expect(aviso).toBeDefined();
  });

  it("WP-20 (C-23): pausa en WAITING_QUOTA cuando architect recibe cuota_no_disponible y retoma en INTAKE", async () => {
    let paso = 0;
    const runner: AgentRunner = {
      async ejecutar() {
        paso += 1;
        if (paso === 1) {
          return baseResultado({
            exito: false,
            motivoFallo: "cuota_no_disponible",
            uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
            resetTime: null,
            bucketsBajoUmbral: [],
          });
        }
        if (paso === 2) {
          return baseResultado({ structuredOutput: SPEC_VALIDA });
        }
        if (paso === 3) {
          return baseResultado({ structuredOutput: PLAN_VALIDO });
        }
        return baseResultado({
          output: {
            status: "SUCCESS",
            summary: "ok",
            files_modified: ["src/clamp.ts"],
            reported_checks: [],
            continuation_notes: "",
            blocking_question: "",
          },
        });
      },
    };
    const { motor, store, fs, dirBatuta } = montar(runner, async () =>
      paso >= 4
        ? [{ ruta: "src/clamp.ts", lineasAnadidas: 1, lineasEliminadas: 0, lineasAnadidasTexto: ["ok"] }]
        : [],
    );

    const r0 = await motor.iniciar({
      config: configCompleta(false),
      briefContenido: "# Brief\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(r0.resultado).toBe("pausa-cuota");
    expect((await store.estado(r0.runId)).estado).toBe("WAITING_QUOTA");

    const lectura = await store.leer(r0.runId);
    const evPausa = lectura.eventos.find(
      (e) => e.tipo === "ejecucion_pausada_por_cuota",
    );
    expect(evPausa?.payload["motivo"]).toBe("cuota_no_disponible");
    expect(evPausa?.payload["retomar_en"]).toBe("INTAKE");

    const r1 = await motor.reanudar(r0.runId, dirBatuta);
    expect(r1.resultado).toBe("terminada");
    expect((await leerProgreso(fs, dirBatuta, r0.runId)).pausaCuota).toBeUndefined();
  });

  it("WP-18 (C-39): usa contexto en archivos y límite de prompt según capacidades del runner", async () => {
    let promptVisto = "";
    const runner: AgentRunner = {
      capacidades: {
        contextoEnArchivos: true,
        limitePromptChars: 1000,
      },
      async ejecutar(_i, ctx) {
        promptVisto = ctx.prompt;
        return baseResultado({
          exito: false,
          motivoFallo: "error_proceso",
          uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
        });
      },
    };
    const { motor, fs, dirBatuta } = montar(runner, async () => []);
    const config = parseBatutaConfig({
      ...(configCompleta(false) as unknown as Record<string, unknown>),
      directorio_worktrees: "/worktrees",
    });
    const res = await motor.iniciar({
      config,
      briefContenido: "# Brief capacidades\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(promptVisto).toContain(".batuta/contexto/brief.md");
    expect(fs.verArchivo(`/worktrees/${res.runId}/.batuta/contexto/brief.md`)).toBe(
      "# Brief capacidades\n",
    );

    // También aplica limitePromptChars declarado por el runner
    let llamado = false;
    const runnerCorto: AgentRunner = {
      capacidades: { contextoEnArchivos: true, limitePromptChars: 10 },
      async ejecutar() {
        llamado = true;
        throw new Error("No debe invocarse");
      },
    };
    const m2 = montar(runnerCorto, async () => []);
    const r2 = await m2.motor.iniciar({
      config,
      briefContenido: "# Brief corto\n",
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta: m2.dirBatuta,
    });
    expect(r2.resultado).toBe("fallida");
    expect(llamado).toBe(false);
  });
});
