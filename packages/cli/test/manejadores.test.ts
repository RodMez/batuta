import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AntigravityRunner,
  ClaudeCodeRunner,
  EjecutorComandosReal,
  OpenCodeRunner,
  parseBatutaConfigYaml,
  type EjecutorComandos,
  type ResultadoComando,
} from "@batuta/core";
import { ejecutarAbort } from "../src/comandos/abort.js";
import { ejecutarAnswer } from "../src/comandos/answer.js";
import { ejecutarApprove } from "../src/comandos/approve.js";
import { ejecutarDoctor } from "../src/comandos/doctor.js";
import { ejecutarResume } from "../src/comandos/resume.js";
import { ejecutarRun } from "../src/comandos/run.js";
import { asegurarExclusionBatuta } from "../src/comandos/run.js";
import { ejecutarStatus, StatusJsonSchema } from "../src/comandos/status.js";
import { crearRunner, entornoReal } from "../src/contexto.js";
import { ejecutarChequeos, parsearModelosAgy } from "../src/preflight.js";
import { CONFIG_DEMO, PLAN_UNA, crearRepoDesechable, guionEscribe } from "./utilidades.js";

const CONFIG_LIBRE = [
  "proyecto: .",
  "gates:",
  "  - { nombre: ok, comando: \"node -e \\\"process.exit(0)\\\"\", timeout_seg: 60 }",
  "aprobaciones:",
  "  H0_inicio: false",
  "  H1_spec: false",
  "  H2_plan: false",
  "  H3_merge: false",
  "",
].join("\n");

const CONFIG_H0 = [
  "proyecto: .",
  "gates:",
  "  - { nombre: ok, comando: \"node -e \\\"process.exit(0)\\\"\", timeout_seg: 60 }",
  "aprobaciones:",
  "  H0_inicio: true",
  "  H1_spec: false",
  "  H2_plan: false",
  "  H3_merge: false",
  "",
].join("\n");

describe("manejadores de la CLI", () => {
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

  /** Archivos de tarea fuera del repo para no ensuciar el árbol. */
  async function escribirArchivos(base: string, guion: string): Promise<{
    spec: string;
    plan: string;
    config: string;
    simulado: string;
  }> {
    const spec = join(base, "spec.md");
    const plan = join(base, "plan.json");
    const config = join(base, "batuta.yaml");
    const simulado = join(base, "guion.json");
    await writeFile(spec, "# SPEC demo\n", "utf8");
    await writeFile(plan, `${PLAN_UNA}\n`, "utf8");
    await writeFile(config, CONFIG_LIBRE, "utf8");
    await writeFile(simulado, guion, "utf8");
    return { spec, plan, config, simulado };
  }

  async function confirmarTodo(repoDir: string): Promise<void> {
    const ejecutor = new EjecutorComandosReal();
    await ejecutor.ejecutar("git add -A", { cwd: repoDir });
    await ejecutor.ejecutar("git commit -m 'archivos de prueba'", { cwd: repoDir });
  }

  function extraerRunId(texto: string): string {
    const runId = (texto.match(/RUN-\d{4}-\d{2}-\d{2}-\d+/) ?? [""])[0]!;
    expect(runId.length).toBeGreaterThan(0);
    return runId;
  }

  it("run pausa en H0 con código 10 y approve continúa hasta DONE con 0", async () => {
    const { base, repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const f = await escribirArchivos(base, guionEscribe({ "a.txt": "hola\n" }));
    const entorno = entornoReal();
    const configPuertas = CONFIG_H0.replace("  H3_merge: false", "  H3_merge: true");
    await writeFile(f.config, configPuertas, "utf8");

    const r0 = await ejecutarRun(
      { spec: f.spec, plan: f.plan, configPath: f.config, repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    expect(r0.codigo).toBe(10);
    expect(r0.texto).toMatch(/H0/);
    const runId = extraerRunId(r0.texto);

    const r1 = await ejecutarApprove(
      { runId, puerta: "H0", repoDir, simulado: f.simulado, rechazar: false, soloRegistrar: false, debug: false },
      entorno,
    );
    expect(r1.codigo).toBe(10);
    expect(r1.texto).toContain("Se aprueba H0 (presupuesto y límites)");
    expect(r1.texto).toMatch(/H3/);

    const st = await ejecutarStatus({ runId, repoDir, json: true, debug: false }, entorno);
    expect(st.codigo).toBe(0);
    expect(() => StatusJsonSchema.parse(JSON.parse(st.texto))).not.toThrow();

    const r2 = await ejecutarApprove(
      { runId, puerta: "H3", repoDir, simulado: f.simulado, rechazar: false, soloRegistrar: false, debug: false },
      entorno,
    );
    expect(r2.codigo).toBe(0);
    expect(r2.texto).toContain("Se aprueba H3 (fusión final)");
    expect(r2.texto).toMatch(/DONE/);
  }, 90000);

  it("status sin id lista las ejecuciones y con --json valida el esquema", async () => {
    const { base, repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const f = await escribirArchivos(base, guionEscribe({ "a.txt": "x\n" }));
    const entorno = entornoReal();
    const vacia = await ejecutarStatus({ repoDir, json: false, debug: false }, entorno);
    expect(vacia.texto).toMatch(/No hay ejecuciones/);

    const r0 = await ejecutarRun(
      { spec: f.spec, plan: f.plan, configPath: f.config, repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    expect(r0.codigo).toBe(0);
    const lista = await ejecutarStatus({ repoDir, json: false, debug: false }, entorno);
    expect(lista.texto).toMatch(/RUN-/);
    const listaJson = await ejecutarStatus({ repoDir, json: true, debug: false }, entorno);
    expect(() => StatusJsonSchema.array().parse(JSON.parse(listaJson.texto))).not.toThrow();
  }, 90000);

  it("approve rechaza con ABORTED y valida la puerta en español", async () => {
    const { base, repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const f = await escribirArchivos(base, guionEscribe({ "a.txt": "x\n" }));
    await writeFile(f.config, CONFIG_H0, "utf8");
    const entorno = entornoReal();
    const mala = await ejecutarApprove(
      { runId: "RUN-1", puerta: "H9", repoDir, rechazar: false, soloRegistrar: false, debug: false },
      entorno,
    );
    expect(mala.codigo).toBe(2);
    expect(mala.texto).toMatch(/H0, H1, H2 o H3/);

    const r0 = await ejecutarRun(
      { spec: f.spec, plan: f.plan, configPath: f.config, repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    expect(r0.codigo).toBe(10);
    const runId = extraerRunId(r0.texto);
    const rej = await ejecutarApprove(
      { runId, puerta: "H0", repoDir, rechazar: true, comentario: "no me gusta", soloRegistrar: false, debug: false },
      entorno,
    );
    expect(rej.codigo).toBe(0);
    expect(rej.texto).toMatch(/no me gusta/);
  }, 90000);

  it("answer responde una duda crítica y continúa con código 0", async () => {
    const { base, repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const guion = JSON.stringify({
      llamadas: [
        {
          output: {
            status: "NEEDS_INPUT",
            summary: "duda",
            files_modified: [],
            reported_checks: [],
            continuation_notes: "",
            blocking_question: "¿Sigo con X?",
          },
        },
        { archivos: { "a.txt": "ok\n" } },
      ],
    });
    const f = await escribirArchivos(base, guion);
    const entorno = entornoReal();
    const r0 = await ejecutarRun(
      { spec: f.spec, plan: f.plan, configPath: f.config, repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    expect(r0.codigo).toBe(11);
    expect(r0.texto).toMatch(/¿Sigo con X\?/);
    const runId = extraerRunId(r0.texto);
    const r1 = await ejecutarAnswer(
      { runId, texto: ["Sí,", "adelante"], repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    expect(r1.codigo).toBe(0);
  }, 90000);

  it("abort pide confirmación y limpia con --yes", async () => {
    const { base, repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const f = await escribirArchivos(base, guionEscribe({ "a.txt": "x\n" }));
    const entorno = entornoReal();
    const r0 = await ejecutarRun(
      { spec: f.spec, plan: f.plan, configPath: f.config, repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    expect(r0.codigo).toBe(0);
    const runId = extraerRunId(r0.texto);

    const sinYes = await ejecutarAbort(
      { runId, repoDir, yes: false, debug: false },
      entorno,
      async () => false,
    );
    expect(sinYes.codigo).toBe(2);
    expect(sinYes.texto).toMatch(/--yes/);

    const conYes = await ejecutarAbort({ runId, repoDir, yes: true, debug: false }, entorno);
    expect(conYes.codigo).toBe(0);
    // Abortar un DONE limpia sin reescribir la historia: sigue DONE y el worktree ya no existe.
    const st = await ejecutarStatus({ runId, repoDir, json: true, debug: false }, entorno);
    const ficha = StatusJsonSchema.parse(JSON.parse(st.texto));
    expect(ficha.estado).toBe("DONE");
    expect(ficha.rutas.worktree).not.toBeNull();
    const { existsSync } = await import("node:fs");
    expect(existsSync(ficha.rutas.worktree!)).toBe(false);
  }, 90000);

  it("resume continúa tras registrar sin continuar", async () => {
    const { base, repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const f = await escribirArchivos(base, guionEscribe({ "a.txt": "x\n" }));
    await writeFile(f.config, CONFIG_H0, "utf8");
    const entorno = entornoReal();
    const r0 = await ejecutarRun(
      { spec: f.spec, plan: f.plan, configPath: f.config, repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    const runId = extraerRunId(r0.texto);
    const reg = await ejecutarApprove(
      { runId, puerta: "H0", repoDir, simulado: f.simulado, rechazar: false, soloRegistrar: true, debug: false },
      entorno,
    );
    expect(reg.codigo).toBe(10);
    expect(reg.texto).toMatch(/resume/);
    const r1 = await ejecutarResume({ runId, repoDir, simulado: f.simulado, debug: false }, entorno);
    expect(r1.codigo).toBe(0);
  }, 90000);

  it("doctor detecta problemas", async () => {
    const entorno = entornoReal();
    const noRepo = await ejecutarDoctor({ repoDir: "/no/existe/batuta-xyz", debug: false }, entorno);
    expect(noRepo.codigo).toBe(2);
    expect(noRepo.texto).toMatch(/ERROR.*repositorio/);

    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const sinConfig = await ejecutarDoctor({ repoDir, debug: false }, entorno);
    expect(sinConfig.codigo).toBe(2);
    expect(sinConfig.texto).toMatch(/configuración/i);

    await writeFile(join(repoDir, "batuta.yaml"), "gates: []\n", "utf8");
    const invalida = await ejecutarDoctor({ repoDir, debug: false }, entorno);
    expect(invalida.codigo).toBe(2);

    await writeFile(join(repoDir, "sucio.txt"), "x", "utf8");
    await writeFile(join(repoDir, "batuta.yaml"), CONFIG_DEMO, "utf8");
    const sucio = await ejecutarDoctor({ repoDir, debug: false }, entorno);
    expect(sucio.codigo).toBe(2);
    expect(sucio.texto).toMatch(/árbol/i);
  }, 90000);

  it("doctor avisa de precios y variables solo por nombre, sin valores", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const entorno = entornoReal();
    process.env.BATUTA_CLI_SECRETO = "valor-ultra-secreto-123";
    const config = [
      "proyecto: .",
      "gates:",
      "  - { nombre: ok, comando: \"node -e \\\"process.exit(0)\\\"\", timeout_seg: 60 }",
      "variables_modelo: [BATUTA_CLI_SECRETO, BATUTA_CLI_FALTA_XYZ]",
      "",
    ].join("\n");
    await writeFile(join(repoDir, "batuta.yaml"), config, "utf8");
    await confirmarTodo(repoDir);
    try {
      const res = await ejecutarDoctor(
        { repoDir, simulado: join(repoDir, "nada.json"), debug: false },
        entorno,
      );
      expect(res.codigo).toBe(0);
      expect(res.texto).toMatch(/AVISO.*precios/);
      expect(res.texto).toMatch(/BATUTA_CLI_FALTA_XYZ/);
      expect(res.texto).not.toContain("valor-ultra-secreto-123");
    } finally {
      delete process.env.BATUTA_CLI_SECRETO;
    }
  }, 60000);

  it("doctor detecta herramienta ausente con ejecutor simulado", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    await writeFile(join(repoDir, "batuta.yaml"), CONFIG_DEMO, "utf8");
    await confirmarTodo(repoDir);
    const ejecutorRoto: EjecutorComandos = {
      ejecutar: async (): Promise<ResultadoComando> => {
        throw new Error("no usado");
      },
      ejecutarArgs: async (): Promise<ResultadoComando> => ({
        codigoSalida: 127,
        salidaEstandar: "",
        salidaError: "not found",
        duracionMs: 5,
        timeoutVencido: false,
      }),
    };
    const res = await ejecutarDoctor(
      { repoDir, debug: false },
      { ...entornoReal(), ejecutor: ejecutorRoto },
    );
    expect(res.codigo).toBe(2);
    expect(res.texto).toMatch(/herramienta/i);
  }, 60000);

  it("los errores no muestran pila salvo con --debug", async () => {
    const entorno = entornoReal();
    const sinDebug = await ejecutarRun({ debug: false }, entorno);
    expect(sinDebug.codigo).toBe(2);
    expect(sinDebug.texto).not.toMatch(/^\s*at /m);
    const conDebug = await ejecutarRun({ debug: true }, entorno);
    expect(conDebug.codigo).toBe(2);
    expect(conDebug.texto).toMatch(/--spec/);
  }, 60000);

  it("run excluye .batuta y es idempotente", async () => {
    const { base, repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const f = await escribirArchivos(base, guionEscribe({ "a.txt": "x\n" }));
    const entorno = entornoReal();
    await asegurarExclusionBatuta(entorno, repoDir);
    await asegurarExclusionBatuta(entorno, repoDir);
    const exclude = await readFile(join(repoDir, ".git", "info", "exclude"), "utf8");
    expect(exclude.split(/\r?\n/).filter((l) => l.trim() === ".batuta/")).toHaveLength(1);
    const r0 = await ejecutarRun(
      { spec: f.spec, plan: f.plan, configPath: f.config, repoDir, simulado: f.simulado, debug: false },
      entorno,
    );
    expect(r0.codigo).toBe(0);
    const ejecutor = new EjecutorComandosReal();
    const status = await ejecutor.ejecutar("git status --porcelain", { cwd: repoDir });
    expect(status.salidaEstandar.trim()).toBe("");
  }, 90000);

  it("asegurarExclusionBatuta funciona cuando .git es un archivo (worktree vinculado)", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const ejecutor = new EjecutorComandosReal();
    const rutaWt = join(repoDir, "..", "wt-exclude-cli");
    await ejecutor.ejecutarArgs(
      "git",
      ["worktree", "add", "-b", "rama-wt-cli", "--", rutaWt, "HEAD"],
      { cwd: repoDir },
    );
    await asegurarExclusionBatuta(entornoReal(), rutaWt);
    const exclude = await readFile(join(repoDir, ".git", "info", "exclude"), "utf8");
    expect(exclude.split(/\r?\n/).filter((l) => l.trim() === ".batuta/")).toHaveLength(1);
    await ejecutor.ejecutarArgs("git", ["worktree", "remove", "--force", rutaWt], { cwd: repoDir }).catch(() => undefined);
  }, 60000);

  it("run rechaza brief combinado con --spec y brief inexistente", async () => {
    const ambiguo = await ejecutarRun(
      { brief: "brief.md", spec: "spec.md", debug: false },
      entornoReal(),
    );
    expect(ambiguo.codigo).toBe(2);
    expect(ambiguo.texto).toMatch(/ambiguos/i);

    const faltante = await ejecutarRun(
      { brief: "no-existe-brief.md", debug: false },
      entornoReal(),
    );
    expect(faltante.codigo).toBe(2);
    expect(faltante.texto).toMatch(/no se puede leer el brief/i);
  }, 60000);

  it("crearRunner preserva compatibilidad hacia atrás instanciando ClaudeCodeRunner si no hay sección runner", () => {
    const entorno = entornoReal();
    const configClaude = parseBatutaConfigYaml(
      [
        "proyecto: .",
        "ejecutor: claude-code",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
    );
    const runnerClaude = crearRunner(entorno, configClaude);
    expect(runnerClaude).toBeInstanceOf(ClaudeCodeRunner);

    const configAgy = parseBatutaConfigYaml(
      [
        "proyecto: .",
        "runner:",
        "  tipo: antigravity",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
    );
    const runnerAgy = crearRunner(entorno, configAgy);
    expect(runnerAgy).toBeInstanceOf(AntigravityRunner);
  });

  it("crearRunner instancia OpenCodeRunner con ejecutor opencode (Hito 16)", () => {
    const entorno = entornoReal();
    const configOpencode = parseBatutaConfigYaml(
      [
        "proyecto: .",
        "ejecutor: opencode",
        "variables_modelo: [OPENAI_API_KEY]",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
    );
    expect(crearRunner(entorno, configOpencode)).toBeInstanceOf(OpenCodeRunner);
  });

  it("parsearModelosAgy extrae identificadores de modelo ignorando lineas de carga", () => {
    const salidaEjemplo = [
      "Fetching available models...",
      "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
      "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
      "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
      "claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)",
    ].join("\n");

    const modelos = parsearModelosAgy(salidaEjemplo);
    expect(modelos).toEqual([
      "gemini-3.8-flash-high",
      "gemini-3.8-flash-medium",
      "gemini-3.8-flash-low",
      "claude-sonnet-4-6",
    ]);
  });

  it("parsearModelosAgy ignora cabeceras, BOM, duplicados y vacíos (M5)", () => {
    const salida = [
      "MODEL\tDESCRIPTION",
      "---",
      "gemini-3.8-flash-low\tLow",
      "gemini-3.8-flash-low\tLow duplicado",
      "",
      "Fetching available models...",
      "[2Jgemini-3.8-flash-high\tHigh",
    ].join("\n");
    expect(parsearModelosAgy(salida)).toEqual([
      "gemini-3.8-flash-low",
      "gemini-3.8-flash-high",
    ]);
    expect(parsearModelosAgy("")).toEqual([]);
  });

  it("preflight con runner antigravity valida que los modelos configurados existan en agy models", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);

    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "runner:",
        "  tipo: antigravity",
        "alias_modelos:",
        "  rapido: { modelo: gemini-3.8-flash-low, ventana: 100000 }",
        "  medio: { modelo: gemini-3.8-flash-medium, ventana: 100000 }",
        "  fuerte: { modelo: modelo-inexistente-xyz, ventana: 200000 }",
        "  revisor: { modelo: gemini-3.8-flash-low, ventana: 100000 }",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);


    const ejecutorMock: EjecutorComandos = {
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
      ejecutarArgs: async (bin, args) => {
        if (bin === "agy" && args[0] === "models") {
          return {
            codigoSalida: 0,
            salidaEstandar: [
              "Fetching available models...",
              "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
              "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
            ].join("\n"),
            salidaError: "",
            duracionMs: 10,
            timeoutVencido: false,
          };
        }
        return {
          codigoSalida: 0,
          salidaEstandar: "",
          salidaError: "",
          duracionMs: 0,
          timeoutVencido: false,
        };
      },
    };

    const entorno = { ...entornoReal(), ejecutor: ejecutorMock };
    const { chequeos } = await ejecutarChequeos(entorno, {
      repoDir,
      configPath,
      simulado: false,
    });

    const chequeoHerramienta = chequeos.find((c) => c.nombre === "herramienta");
    expect(chequeoHerramienta).toBeDefined();
    expect(chequeoHerramienta?.estado).toBe("error");
    expect(chequeoHerramienta?.detalle).toContain("modelo-inexistente-xyz");
  });

  it("preflight antigravity pasa entornoExtra de sesión a agy models (A-03)", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "runner:",
        "  tipo: antigravity",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);
    let entornoCapturado: Record<string, string> | undefined;
    const ejecutorMock: EjecutorComandos = {
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
      ejecutarArgs: async (_bin, _args, opciones) => {
        entornoCapturado = opciones?.entornoExtra;
        return {
          codigoSalida: 0,
          salidaEstandar: "gemini-3.8-flash-low\tLow",
          salidaError: "",
          duracionMs: 10,
          timeoutVencido: false,
        };
      },
    };
    const entorno = { ...entornoReal(), ejecutor: ejecutorMock };
    await ejecutarChequeos(entorno, { repoDir, configPath, simulado: false });
    expect(entornoCapturado).toBeDefined();
  });

  it("preflight --skip-model-check convierte modelo faltante en aviso", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "runner:",
        "  tipo: antigravity",
        "alias_modelos:",
        "  rapido: { modelo: gemini-3.8-flash-low, ventana: 100000 }",
        "  medio: { modelo: gemini-3.8-flash-medium, ventana: 100000 }",
        "  fuerte: { modelo: modelo-inexistente-xyz, ventana: 200000 }",
        "  revisor: { modelo: gemini-3.8-flash-low, ventana: 100000 }",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);
    const ejecutorMock: EjecutorComandos = {
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
      ejecutarArgs: async () => ({
        codigoSalida: 0,
        salidaEstandar: "gemini-3.8-flash-low\tLow",
        salidaError: "",
        duracionMs: 10,
        timeoutVencido: false,
      }),
    };
    const entorno = { ...entornoReal(), ejecutor: ejecutorMock };
    const { chequeos } = await ejecutarChequeos(entorno, {
      repoDir,
      configPath,
      simulado: false,
      skipModelCheck: true,
    });
    const h = chequeos.find((c) => c.nombre === "herramienta");
    expect(h?.estado).toBe("aviso");
    expect(h?.detalle).toContain("modelo-inexistente-xyz");
  });

  it("preflight con runner opencode verifica versión y exige variables_modelo (Hito 16)", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "ejecutor: opencode",
        "runner:",
        "  tipo: opencode",
        "  bin_path: opencode.exe",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);
    const entornoBase = entornoReal();
    const ejecutorSim: EjecutorComandos = {
      ejecutar: (cmd, opts) => entornoBase.ejecutor.ejecutar(cmd, opts),
      ejecutarArgs: async (bin, args, opts) => {
        if (bin.includes("opencode")) {
          return { codigoSalida: 0, salidaEstandar: "opencode v2.3.0\n", salidaError: "", duracionMs: 5, timeoutVencido: false };
        }
        return entornoBase.ejecutor.ejecutarArgs(bin, args, opts);
      },
    };
    const { chequeos } = await ejecutarChequeos({ ...entornoBase, ejecutor: ejecutorSim }, {
      repoDir,
      configPath,
      simulado: false,
    });
    const h = chequeos.find((c) => c.nombre === "herramienta");
    const v = chequeos.find((c) => c.nombre === "variables");
    expect(h?.estado).toBe("correcto");
    expect(h?.detalle).toContain("opencode v2.3.0");
    expect(v?.estado).toBe("error");
    expect(v?.detalle).toMatch(/variables_modelo/);
  });

  it("status muestra reinicio estimado cuando hay pausa por cuota (G-03)", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const entorno = entornoReal();
    const dirBatuta = join(repoDir, ".batuta");
    const { RunStore } = await import("@batuta/core");
    const { crearRelojFijo } = await import("../../core/test/helpers.js");
    const store = new RunStore(dirBatuta, entorno.fs, crearRelojFijo("2026-10-14T00:00:00Z"));
    const runId = await store.iniciarEjecucion();
    await store.agregar(runId, {
      tipo: "ejecucion_pausada_por_cuota",
      payload: { reset_time: "2026-10-15T05:00:00Z", buckets_bajo_umbral: [], retomar_en: "IMPLEMENT" },
    });
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dirBatuta, "runs", runId), { recursive: true });
    await writeFile(
      join(dirBatuta, "runs", runId, "motor.json"),
      JSON.stringify({ pausaCuota: { resetTime: "2026-10-15T05:00:00Z", bucketIds: [], modelo: "m" } }),
      "utf8",
    );
    const st = await ejecutarStatus({ runId, repoDir, json: false, debug: false }, entorno);
    expect(st.texto).toContain("Cuota en espera: reinicio estimado 2026-10-15T05:00:00Z");
  });

  it("WP-10b (C-10): preflight con claude-code exige variables_modelo explícito", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "ejecutor: claude-code",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);
    const ejecutorMock: EjecutorComandos = {
      ejecutar: async () => {
        throw new Error("no esperado");
      },
      ejecutarArgs: async () => ({
        codigoSalida: 0,
        salidaEstandar: "claude 2.1.282 --output-format --json-schema --bare --max-budget-usd --allowedTools --tools --permission-mode",
        salidaError: "",
        duracionMs: 5,
        timeoutVencido: false,
      }),
    };
    const { chequeos } = await ejecutarChequeos(
      { ...entornoReal(), ejecutor: ejecutorMock },
      { repoDir, configPath, simulado: false },
    );
    const v = chequeos.find((c) => c.nombre === "variables");
    expect(v?.estado).toBe("error");
    expect(v?.detalle).toMatch(/variables_modelo/i);
  });

  it("WP-14b (C-26): rutasSucias en preflight falla cerrado si git status devuelve codigo distinto de 0", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(configPath, CONFIG_LIBRE, "utf8");
    const ejecutorFalla: EjecutorComandos = {
      ejecutar: async () => {
        throw new Error("no usado");
      },
      ejecutarArgs: async (bin, args) => {
        if (bin === "git" && args[0] === "status") {
          return {
            codigoSalida: 128,
            salidaEstandar: "",
            salidaError: "fatal: index corrupto",
            duracionMs: 5,
            timeoutVencido: false,
          };
        }
        return new EjecutorComandosReal().ejecutarArgs(bin, args, { cwd: repoDir });
      },
    };
    const { chequeos } = await ejecutarChequeos(
      { ...entornoReal(), ejecutor: ejecutorFalla },
      { repoDir, configPath, simulado: true },
    );
    const arbol = chequeos.find((c) => c.nombre === "arbol");
    expect(arbol?.estado).toBe("error");
    expect(arbol?.detalle).toMatch(/git status.*128|index corrupto/i);
  });

  it("WP-21b (C-35): status, approve, answer, resume y abort rechazan run_id inválido con código 2", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const entorno = entornoReal();
    const malo = "../../evil";

    const rStatus = await ejecutarStatus({ runId: malo, repoDir, json: false, debug: false }, entorno);
    expect(rStatus.codigo).toBe(2);
    expect(rStatus.texto).toMatch(/Identificador de ejecución inválido/i);

    const rApprove = await ejecutarApprove(
      { runId: malo, puerta: "H0", repoDir, rechazar: false, soloRegistrar: false, debug: false },
      entorno,
    );
    expect(rApprove.codigo).toBe(2);
    expect(rApprove.texto).toMatch(/Identificador de ejecución inválido/i);

    const rAnswer = await ejecutarAnswer(
      { runId: malo, texto: ["hola"], repoDir, debug: false },
      entorno,
    );
    expect(rAnswer.codigo).toBe(2);
    expect(rAnswer.texto).toMatch(/Identificador de ejecución inválido/i);

    const rResume = await ejecutarResume({ runId: malo, repoDir, debug: false }, entorno);
    expect(rResume.codigo).toBe(2);
    expect(rResume.texto).toMatch(/Identificador de ejecución inválido/i);

    let preguntoConfirmacion = false;
    const rAbort = await ejecutarAbort(
      { runId: malo, repoDir, yes: false, debug: false },
      entorno,
      async () => {
        preguntoConfirmacion = true;
        return true;
      },
    );
    expect(rAbort.codigo).toBe(2);
    expect(rAbort.texto).toMatch(/Identificador de ejecución inválido/i);
    expect(preguntoConfirmacion).toBe(false);
  });

  it("WP-21b (C-34): resume preserva código 3 si config.json de la ejecución está corrupto", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const entorno = entornoReal();
    const runId = "RUN-2026-12-29-001";
    const { mkdir } = await import("node:fs/promises");
    const runDir = join(repoDir, ".batuta", "runs", runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "config.json"), JSON.stringify({ proyecto: "x", gates: [] }), "utf8");

    const rResume = await ejecutarResume({ runId, repoDir, debug: false }, entorno);
    expect(rResume.codigo).toBe(3);
    expect(rResume.texto).toMatch(/Configuración inválida/i);
  });

  it("WP-24 (C-17): status --json expone pausa_cuota y lee motor.json una sola vez", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const baseEntorno = entornoReal();
    const dirBatuta = join(repoDir, ".batuta");
    const { RunStore } = await import("@batuta/core");
    const { crearRelojFijo } = await import("../../core/test/helpers.js");
    const store = new RunStore(dirBatuta, baseEntorno.fs, crearRelojFijo("2026-12-29T00:00:00Z"));
    const runId = await store.iniciarEjecucion();
    await store.agregar(runId, {
      tipo: "ejecucion_pausada_por_cuota",
      payload: {
        reset_time: "2026-12-29T05:00:00Z",
        buckets_bajo_umbral: ["gemini-5h"],
        modelo: "gemini-3.8-flash-low",
        retomar_en: "IMPLEMENT",
      },
    });
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dirBatuta, "runs", runId), { recursive: true });
    await writeFile(
      join(dirBatuta, "runs", runId, "motor.json"),
      JSON.stringify({
        pausaCuota: {
          resetTime: "2026-12-29T05:00:00Z",
          bucketIds: ["gemini-5h"],
          modelo: "gemini-3.8-flash-low",
        },
      }),
      "utf8",
    );

    let lecturasMotor = 0;
    const entornoContado = {
      ...baseEntorno,
      fs: {
        ...baseEntorno.fs,
        leerArchivo: async (ruta: string) => {
          if (ruta.endsWith("motor.json")) lecturasMotor += 1;
          return baseEntorno.fs.leerArchivo(ruta);
        },
      },
    };

    const stTexto = await ejecutarStatus({ runId, repoDir, json: false, debug: false }, entornoContado);
    expect(stTexto.codigo).toBe(0);
    expect(lecturasMotor).toBe(1);
    expect(stTexto.texto).toContain("Cuota en espera: reinicio estimado 2026-12-29T05:00:00Z");

    lecturasMotor = 0;
    const stJson = await ejecutarStatus({ runId, repoDir, json: true, debug: false }, entornoContado);
    expect(stJson.codigo).toBe(0);
    expect(lecturasMotor).toBe(1);
    const parsed = StatusJsonSchema.parse(JSON.parse(stJson.texto));
    expect(parsed.pausa_cuota).toEqual({
      reset_time: "2026-12-29T05:00:00Z",
      bucket_ids: ["gemini-5h"],
      modelo: "gemini-3.8-flash-low",
    });
  });

  it("preflight evalua politica_comandos real y avisa specs_en_repo/notificaciones", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
        "politica_comandos:",
        "  bajo: permitir",
        "  medio: permitir",
        "  alto: pedir_confirmacion",
        "specs_en_repo: false",
        "notificaciones:",
        "  canal: telegram",
        "  eventos: [fallo]",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);

    const { chequeos } = await ejecutarChequeos(entornoReal(), {
      repoDir,
      configPath,
      simulado: true,
    });
    const pol = chequeos.find((c) => c.nombre === "politica_comandos");
    const specs = chequeos.find((c) => c.nombre === "specs_en_repo");
    const notif = chequeos.find((c) => c.nombre === "notificaciones");
    expect(pol?.estado).toBe("correcto");
    expect(specs?.estado).toBe("correcto");
    expect(notif?.estado).toBe("aviso");

    // Cuando un gate o preparacion queda en pedir_confirmacion, preflight marca ERROR.
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "gates:",
        "  - { nombre: deps, comando: 'npm ci', timeout_seg: 10 }",
        "politica_comandos:",
        "  bajo: permitir",
        "  medio: pedir_confirmacion",
        "  alto: pedir_confirmacion",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);
    const { chequeos: chequeosBloqueo } = await ejecutarChequeos(entornoReal(), {
      repoDir,
      configPath,
      simulado: true,
    });
    const polBloqueo = chequeosBloqueo.find((c) => c.nombre === "politica_comandos");
    expect(polBloqueo?.estado).toBe("error");
    expect(polBloqueo?.detalle).toContain("gate:deps");

    // Cuando un comando queda en registrar con politica personalizada, preflight marca AVISO.
    await writeFile(
      configPath,
      [
        "proyecto: .",
        "preparacion: ['npm ci']",
        "gates:",
        "  - { nombre: ok, comando: 'node -v', timeout_seg: 10 }",
        "politica_comandos:",
        "  bajo: registrar",
        "  medio: registrar",
        "  alto: pedir_confirmacion",
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);
    const { chequeos: chequeosAviso } = await ejecutarChequeos(entornoReal(), {
      repoDir,
      configPath,
      simulado: true,
    });
    const polAviso = chequeosAviso.find((c) => c.nombre === "politica_comandos");
    expect(polAviso?.estado).toBe("aviso");
    expect(polAviso?.detalle).toContain("preparacion[0]");

    // Con valores por defecto no emite esos chequeos
    await writeFile(configPath, CONFIG_LIBRE, "utf8");
    await confirmarTodo(repoDir);
    const { chequeos: chequeosDefault } = await ejecutarChequeos(entornoReal(), {
      repoDir,
      configPath,
      simulado: true,
    });
    expect(chequeosDefault.find((c) => c.nombre === "politica_comandos")).toBeUndefined();
    expect(chequeosDefault.find((c) => c.nombre === "specs_en_repo")).toBeUndefined();
    expect(chequeosDefault.find((c) => c.nombre === "notificaciones")).toBeUndefined();
  });

  it("Hito 12: preflight avisa si revisores comparte modelo con software-engineer", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    await writeFile(
      configPath,
      [
        "version_esquema: 1",
        "proyecto: demo",
        "alias_modelos:",
        "  igual: { modelo: gemini-4-hydrogen-high, entrada: 1, salida: 2, ventana: 100000 }",
        "  distinto: { modelo: gemini-helium-high, entrada: 1, salida: 2, ventana: 100000 }",
        "modelos:",
        "  scout: igual",
        "  resumenes: igual",
        "  architect: igual",
        "  software-engineer: { baja: igual, media: igual, alta: igual }",
        "  debugger: igual",
        "  revisores: igual",
        "revision:",
        "  habilitada: true",
        "gates:",
        '  - { nombre: ok, comando: "node -e process.exit(0)", timeout_seg: 10 }',
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);

    const { chequeos } = await ejecutarChequeos(entornoReal(), {
      repoDir,
      configPath,
      simulado: true,
    });
    const rev = chequeos.find((c) => c.nombre === "revisores");
    expect(rev?.estado).toBe("aviso");
    expect(rev?.detalle).toMatch(/gemini-4-hydrogen-high/);

    // Con modelo distinto no emite aviso
    await writeFile(
      configPath,
      [
        "version_esquema: 1",
        "proyecto: demo",
        "alias_modelos:",
        "  igual: { modelo: gemini-4-hydrogen-high, entrada: 1, salida: 2, ventana: 100000 }",
        "  distinto: { modelo: gemini-helium-high, entrada: 1, salida: 2, ventana: 100000 }",
        "modelos:",
        "  scout: igual",
        "  resumenes: igual",
        "  architect: igual",
        "  software-engineer: { baja: igual, media: igual, alta: igual }",
        "  debugger: igual",
        "  revisores: distinto",
        "revision:",
        "  habilitada: true",
        "gates:",
        '  - { nombre: ok, comando: "node -e process.exit(0)", timeout_seg: 10 }',
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);

    const { chequeos: chequeosDistintos } = await ejecutarChequeos(entornoReal(), {
      repoDir,
      configPath,
      simulado: true,
    });
    expect(chequeosDistintos.find((c) => c.nombre === "revisores")).toBeUndefined();
  });

  it("Hito 18: preflight valida daemon e imagen Docker en modo fail-closed solo cuando la config lo requiere", async () => {
    const { repoDir, limpiar } = await crearRepoDesechable();
    limpiezas.push(limpiar);
    const configPath = join(repoDir, "batuta.yaml");
    const real = entornoReal();
    const crearEjecutorMock = (daemonOk: boolean, imagenOk: boolean) => ({
      ejecutar: real.ejecutor.ejecutar.bind(real.ejecutor),
      ejecutarArgs: async (
        bin: string,
        args: readonly string[],
        opciones?: Parameters<typeof real.ejecutor.ejecutarArgs>[2],
      ) => {
        if (bin !== "docker") {
          return real.ejecutor.ejecutarArgs(bin, args, opciones);
        }
        if (args[0] === "info") {
          return {
            codigoSalida: daemonOk ? 0 : 1,
            salidaEstandar: daemonOk ? "29.4.0\n" : "",
            salidaError: daemonOk ? "" : "daemon apagado",
            duracionMs: 1,
            timeoutVencido: false,
          };
        }
        return {
          codigoSalida: imagenOk ? 0 : 1,
          salidaEstandar: imagenOk ? "sha256:abc\n" : "",
          salidaError: imagenOk ? "" : "No such image",
          duracionMs: 1,
          timeoutVencido: false,
        };
      },
    });

    await writeFile(
      configPath,
      [
        "version_esquema: 1",
        "proyecto: demo",
        "sandbox_docker:",
        "  habilitado: true",
        "  imagen: node:22-bookworm-slim",
        "  usuario: '0:0'",
        "gates:",
        '  - { nombre: ok, comando: "node -e process.exit(0)", timeout_seg: 10 }',
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);

    const falloDaemon = await ejecutarChequeos(
      { ...real, ejecutor: crearEjecutorMock(false, false) },
      { repoDir, configPath, simulado: true },
    );
    expect(falloDaemon.chequeos.find((c) => c.nombre === "sandbox_docker")?.estado).toBe(
      "error",
    );

    const okDocker = await ejecutarChequeos(
      { ...real, ejecutor: crearEjecutorMock(true, true) },
      { repoDir, configPath, simulado: true },
    );
    expect(okDocker.chequeos.find((c) => c.nombre === "sandbox_docker")?.estado).toBe(
      "correcto",
    );
    expect(
      okDocker.chequeos.find((c) => c.nombre === "sandbox_docker_usuario")?.estado,
    ).toBe("aviso");
    if (process.platform === "win32") {
      expect(
        okDocker.chequeos.find((c) => c.nombre === "sandbox_docker_node_modules")
          ?.estado,
      ).toBe("aviso");
    }

    await writeFile(
      configPath,
      [
        "version_esquema: 1",
        "proyecto: demo",
        "gates:",
        '  - { nombre: ok, comando: "node -e process.exit(0)", timeout_seg: 10 }',
      ].join("\n"),
      "utf8",
    );
    await confirmarTodo(repoDir);

    const sinDocker = await ejecutarChequeos(
      { ...real, ejecutor: crearEjecutorMock(false, false) },
      { repoDir, configPath, simulado: true },
    );
    expect(sinDocker.chequeos.find((c) => c.nombre === "sandbox_docker")).toBeUndefined();
  });
});

