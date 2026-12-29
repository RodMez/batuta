import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import {
  AntigravityRunner,
  ErrorCuotaNoDisponible,
  esWorktreeValido,
  LIMITE_LONGITUD_PROMPT_AGY,
  LIMITE_SALIDA_BYTES_AGY,
  obtenerVariablesSesionAgy,
  sanitizarTaskIdParaArchivo,
  construirPromptCortoAgy,
  escribirContextoEnWorktree,
  sistemaArchivosNode,
} from "../src/index.js";
import { AgentInput, AgentOutput } from "../src/agentContract.js";
import { AgentCallContext } from "../src/agentRunner.js";
import { EjecutorComandos } from "../src/commandRunner.js";
import { CuotaManager } from "../src/cuotaManager.js";

const INPUT_TEST: AgentInput = {
  task_id: "tarea-1",
  agent_role: "software-engineer",
  spec_path: "spec.md",
  allowed_files: ["src/index.ts"],
  budget_limit_usd: 1.0,
  max_steps: 10,
};

const WORKTREE_DIR = join(tmpdir(), ".batuta", "worktrees", "run-123");

const CONTEXTO_TEST: AgentCallContext = {
  directorioTrabajo: WORKTREE_DIR,
  rol: "software-engineer",
  modelo: "gemini-3.8-flash-low",
  permisos: { soloLectura: false },
  prompt: "Implementa la función suma",
};

const OUTPUT_VALIDO: AgentOutput = {
  status: "SUCCESS",
  summary: "Función suma implementada",
  files_modified: ["src/index.ts"],
  reported_checks: [{ command: "npm test", exit_code: 0 }],
  continuation_notes: "",
  blocking_question: "",
};

describe("AntigravityRunner (Hito 8 - ADR 021)", () => {
  it("valida estrictamente que el cwd sea un hijo del directorio de worktrees", () => {
    // 1. Canónico por defecto (.batuta/worktrees/<run_id>)
    expect(esWorktreeValido("/repo/.batuta/worktrees/run-1")).toBe(true);
    expect(esWorktreeValido("C:\\repo\\.batuta\\worktrees\\run-1")).toBe(true);

    // Debe rechazar la carpeta raíz compartida de worktrees
    expect(esWorktreeValido("/repo/.batuta/worktrees")).toBe(false);
    expect(esWorktreeValido("/repo/.batuta/worktrees/")).toBe(false);
    expect(esWorktreeValido("C:\\repo\\.batuta\\worktrees")).toBe(false);

    // Debe rechazar rutas que no estén dentro de worktrees
    expect(esWorktreeValido("/repo")).toBe(false);
    expect(esWorktreeValido("C:\\Users\\admin\\Desktop\\batuta")).toBe(false);

    // 2. Con raíz de worktrees configurada (por ejemplo fuera del repo)
    const raizCustom = "/var/batuta/worktrees-compartidos";
    expect(esWorktreeValido("/var/batuta/worktrees-compartidos/run-456", raizCustom)).toBe(true);
    // La raíz misma se rechaza
    expect(esWorktreeValido(raizCustom, raizCustom)).toBe(false);
    // Escapes con .. se rechazan
    expect(esWorktreeValido("/var/batuta/worktrees-compartidos/../afuera", raizCustom)).toBe(false);
    // Rutas totalmente ajenas se rechazan
    expect(esWorktreeValido("/tmp/otro-lado", raizCustom)).toBe(false);
  });

  it("esWorktreeValido no da falsos positivos con nombres con puntos ni raíz vacía", () => {
    // Nombres legítimos con puntos deben aceptarse en modo canónico.
    expect(esWorktreeValido("/repo/.batuta/worktrees/my..dir")).toBe(true);
    expect(esWorktreeValido("/repo/.batuta/worktrees/...")).toBe(true);
    expect(esWorktreeValido("/repo/.batuta/worktrees/..foo")).toBe(true);
    // Escape real por segmento debe rechazarse (sale de worktrees).
    expect(esWorktreeValido("/repo/.batuta/worktrees/../afuera")).toBe(false);
    // Raíz vacía se trata como no especificada (canónico).
    expect(esWorktreeValido("/repo/.batuta/worktrees/run-1", "")).toBe(true);
    // Windows insensible a mayúsculas (solo aplica en win32).
    if (process.platform === "win32") {
      expect(esWorktreeValido("C:\\REPO\\.BATUTA\\WORKTREES\\run-1")).toBe(true);
    }
  });

  it("sanitizarTaskIdParaArchivo confina nombres de log (H-A1)", () => {
    expect(sanitizarTaskIdParaArchivo("tarea-1")).toBe("tarea-1");
    expect(sanitizarTaskIdParaArchivo("ABC_123-xyz")).toBe("ABC_123-xyz");
    const traversal = sanitizarTaskIdParaArchivo("../../evil");
    expect(traversal).not.toContain("/");
    expect(traversal).not.toContain(".");
    expect(traversal).toHaveLength(16);
    expect(sanitizarTaskIdParaArchivo("a/b")).toHaveLength(16);
    expect(sanitizarTaskIdParaArchivo("..\\evil")).toHaveLength(16);
  });

  it("rechaza la ejecución si el directorio de trabajo no es un worktree válido hijo", async () => {
    const runner = new AntigravityRunner();
    const res = await runner.ejecutar(INPUT_TEST, {
      ...CONTEXTO_TEST,
      directorioTrabajo: join(tmpdir(), "directorio-inseguro"),
    });

    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("error_proceso");
    expect(res.output).toBeNull();
  });

  it("rechaza la ejecución si el prompt supera el límite de longitud segura en Windows", async () => {
    const runner = new AntigravityRunner({ validarRutaWorktree: false });
    const promptGigante = "A".repeat(LIMITE_LONGITUD_PROMPT_AGY + 500);

    const res = await runner.ejecutar(INPUT_TEST, {
      ...CONTEXTO_TEST,
      prompt: promptGigante,
    });

    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("error_proceso");
    expect(res.output).toBeNull();
  });

  it("asegurarExclude resuelve gitdir relativo y no omite .batuta/ por substring (B2)", async () => {
    const archivos = new Map<string, string>();
    const worktree = join(tmpdir(), "fake-work-run-1");
    const gitdirAbs = join(worktree, "..", "..", ".git", "worktrees", "run-1");
    const excludeAbs = join(gitdirAbs, "info", "exclude");
    // .git vinculado con gitdir relativo + exclude preexistente solo con contexto.
    archivos.set(join(worktree, ".git"), "gitdir: ../../.git/worktrees/run-1\n");
    archivos.set(excludeAbs, ".batuta/contexto/\n");
    const agregados: string[] = [];
    const fsMock = {
      crearDir: async () => undefined,
      leerArchivo: async (ruta: string) => {
        const v = archivos.get(ruta);
        if (v === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return v;
      },
      escribirArchivo: async (ruta: string, datos: string) => {
        archivos.set(ruta, datos);
      },
      escribirExclusivo: async () => undefined,
      agregarArchivo: async (ruta: string, datos: string) => {
        agregados.push(`${ruta}::${datos}`);
        archivos.set(ruta, (archivos.get(ruta) ?? "") + datos);
      },
      renombrar: async () => undefined,
      listarDir: async () => [],
      borrar: async () => undefined,
      esEnlaceSimbolico: async () => false,
      rutaReal: async (ruta: string) => ruta,
    };
    await escribirContextoEnWorktree(
      fsMock,
      worktree,
      {
        spec: "spec",
        plan: {},
        subtarea: {
          id: "sub-1",
          titulo: "T",
          complejidad: "baja",
          archivos: [],
          criterios: [],
        },
      },
    );
    // Debe haber resuelto contra el worktree, no contra cwd, y agregar .batuta/ faltante.
    expect(agregados.length).toBe(1);
    const rutaNorm = agregados[0]!.replace(/\\/g, "/");
    expect(rutaNorm).toContain("worktrees/run-1/info/exclude");
    expect(agregados[0]).toContain(".batuta/");
    expect(archivos.get(excludeAbs)).toContain(".batuta/");
  });

  it("escribe contexto en .batuta/contexto/ y construye prompt corto para agy", async () => {
    const dirBase = await mkdtemp(join(tmpdir(), "batuta-test-contexto-"));
    try {
      const resultadoContexto = await escribirContextoEnWorktree(
        sistemaArchivosNode,
        dirBase,
        {
          spec: "# Mi Spec\nObjetivo de la spec",
          plan: { subtareas: [{ id: "sub-1", titulo: "Tarea 1" }] },
          subtarea: {
            id: "sub-1",
            titulo: "Tarea 1",
            complejidad: "baja",
            archivos: ["src/index.ts"],
            criterios: ["criterio-1"],
          },
          ultimoInforme: "Fallo en gate test previo",
          reglasRepo: "Reglas del repositorio",
        },
      );

      expect(resultadoContexto.specRutaRel).toBe(".batuta/contexto/spec.md");
      expect(resultadoContexto.planRutaRel).toBe(".batuta/contexto/plan.json");
      expect(resultadoContexto.feedbackRutaRel).toBe(".batuta/contexto/feedback.md");

      const promptCorto = construirPromptCortoAgy(
        "software-engineer",
        {
          id: "sub-1",
          titulo: "Tarea 1",
          complejidad: "baja",
          archivos: ["src/index.ts"],
          criterios: ["criterio-1"],
        },
        {
          specRel: resultadoContexto.specRutaRel,
          planRel: resultadoContexto.planRutaRel,
          feedbackRel: resultadoContexto.feedbackRutaRel,
        },
      );

      // El prompt debe ser corto (muy por debajo de 500 caracteres)
      expect(promptCorto.length).toBeLessThan(500);
      expect(promptCorto).toContain('.batuta/contexto/spec.md');
      expect(promptCorto).toContain('.batuta/contexto/plan.json');
      expect(promptCorto).toContain('.batuta/contexto/feedback.md');
      expect(promptCorto).toContain('src/index.ts');
    } finally {
      await rm(dirBase, { recursive: true, force: true });
    }
  });

  it("continuacionResumen se escribe en feedback.md y prompt advierte sandbox (A-02)", async () => {
    const dirBase = await mkdtemp(join(tmpdir(), "batuta-test-cont-"));
    try {
      const res = await escribirContextoEnWorktree(
        sistemaArchivosNode,
        dirBase,
        {
          spec: "spec",
          plan: {},
          subtarea: {
            id: "sub-1",
            titulo: "T",
            complejidad: "baja",
            archivos: [],
            criterios: [],
          },
          continuacionResumen: "resumen previo\nnotas previas",
        },
      );
      expect(res.feedbackRutaRel).toBe(".batuta/contexto/feedback.md");
      const prompt = construirPromptCortoAgy(
        "software-engineer",
        {
          id: "sub-1",
          titulo: "T",
          complejidad: "baja",
          archivos: [],
          criterios: [],
        },
        { specRel: res.specRutaRel, planRel: res.planRutaRel },
      );
      expect(prompt).toContain("Restriccion de sandbox:");
      expect(prompt.length).toBeLessThan(500);
    } finally {
      await rm(dirBase, { recursive: true, force: true });
    }
  });

  it("construirPromptCortoAgy trunca archivos y títulos largos por debajo de 4000 (M3)", () => {
    const muchos = Array.from({ length: 100 }, (_, i) => `src/archivo-${i}.ts`);
    const prompt = construirPromptCortoAgy(
      "software-engineer",
      {
        id: "sub-x",
        titulo: `${"T".repeat(300)}\ncon salto`,
        complejidad: "alta",
        archivos: muchos,
        criterios: [],
      },
      { specRel: ".batuta/contexto/spec.md", planRel: ".batuta/contexto/plan.json" },
    );
    expect(prompt.length).toBeLessThan(4000);
    expect(prompt).toContain("(+80 más)");
    expect(prompt).toContain('(ver subtarea "sub-x")');
    expect(prompt).not.toContain("\ncon salto");
  });

  it("ejecuta con éxito cuando structured_output es válido y reporta tokens", async () => {
    let argsCapturados: readonly string[] = [];

    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async (_ejecutable, args) => {
        argsCapturados = args;
        const salida = JSON.stringify({
          status: "SUCCESS",
          structured_output: OUTPUT_VALIDO,
          usage: {
            input_tokens: 15000,
            output_tokens: 120,
          },
          num_turns: 1,
        });
        return {
          codigoSalida: 0,
          salidaEstandar: salida,
          salidaError: "",
          duracionMs: 250,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar a ejecutar() con shell");
      },
    };

    // Mock de cuota que reporta suficiente
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(res.exito).toBe(true);
    expect(res.output).toEqual(OUTPUT_VALIDO);
    expect(res.uso.tokensEntrada).toBe(15000);
    expect(res.uso.tokensSalida).toBe(120);

    // Verificaciones estrictas de flags de seguridad en los argumentos
    expect(argsCapturados).toContain("--sandbox");
    expect(argsCapturados).not.toContain("--dangerously-skip-permissions");
    expect(argsCapturados).toContain("--output-format");
    expect(argsCapturados).toContain("json");
    expect(argsCapturados).toContain("--json-schema");
  });

  it("falla si status es SUCCESS pero structured_output está ausente (ADR 011)", async () => {
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => ({
        codigoSalida: 0,
        // status externo es SUCCESS, pero falta structured_output
        salidaEstandar: JSON.stringify({
          status: "SUCCESS",
          response: "Tarea completada pero sin json de contrato",
        }),
        salidaError: "",
        duracionMs: 100,
        timeoutVencido: false,
      }),
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(res.exito).toBe(false);
    expect(res.output).toBeNull();
    expect(res.motivoFallo).toBe("salida_invalida");
  });

  it("detecta cuota agotada de forma proactiva y devuelve motivoFallo cuota_agotada", async () => {
    let ejecutoComando = false;
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => {
        ejecutoComando = true;
        return {
          codigoSalida: 0,
          salidaEstandar: "",
          salidaError: "",
          duracionMs: 0,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: false,
        bucketsBajoUmbral: [
          {
            id: "3p-weekly",
            remaining_fraction: 0.0014,
            reset_time: "2026-10-15T05:20:12Z",
          },
        ],
        resetTimeMasTardio: "2026-10-15T05:20:12Z",
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("cuota_agotada");
    expect(ejecutoComando).toBe(false); // No debió lanzar la llamada al modelo
  });

  it("detecta cuota reactiva ante salida no-cero cuando /usage confirma agotamiento", async () => {
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => ({
        codigoSalida: 1,
        salidaEstandar: "",
        salidaError: "Resource exhausted",
        duracionMs: 150,
        timeoutVencido: false,
      }),
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    let proactivaLlamada = false;
    const cuotaManagerMock = {
      verificarCuotaModelo: async (_modelo: string, _umbral: number, forzarFresca: boolean) => {
        if (!forzarFresca) {
          proactivaLlamada = true;
          return { suficiente: true, bucketsBajoUmbral: [], resetTimeMasTardio: null };
        }
        // Llamada reactiva con forzarFresca: true confirma agotamiento
        return {
          suficiente: false,
          bucketsBajoUmbral: [
            { id: "3p-5h", remaining_fraction: 0.0, reset_time: "2026-10-14T05:00:00Z" },
          ],
          resetTimeMasTardio: "2026-10-14T05:00:00Z",
        };
      },
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(proactivaLlamada).toBe(true);
    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("cuota_agotada");
  });

  it("trata salida no-cero como error_proceso si /usage falla o no reporta agotamiento", async () => {
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => ({
        codigoSalida: 2,
        salidaEstandar: "",
        salidaError: "Syntax error in script",
        duracionMs: 100,
        timeoutVencido: false,
      }),
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async (_m: string, _u: number, forzarFresca: boolean) => {
        if (forzarFresca) {
          // /usage falla con error real
          throw new Error("Fallo de red en usage");
        }
        return { suficiente: true, bucketsBajoUmbral: [], resetTimeMasTardio: null };
      },
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("error_proceso");
  });

  it("devuelve timeout si el ejecutor reporta timeoutVencido", async () => {
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => ({
        codigoSalida: null,
        salidaEstandar: "",
        salidaError: "Command timed out",
        duracionMs: 5000,
        timeoutVencido: true,
      }),
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("timeout");
  });

  it("no reintenta internamente ante salida inválida y devuelve salida_invalida (responsabilidad del motor)", async () => {
    let llamadas = 0;
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => {
        llamadas++;
        return {
          codigoSalida: 0,
          salidaEstandar: JSON.stringify({
            status: "SUCCESS",
            structured_output: { status: "INVALIDO" }, // status inválido según esquema
          }),
          salidaError: "",
          duracionMs: 100,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(llamadas).toBe(1);
    expect(res.reintentos).toBe(0);
    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("salida_invalida");
  });

  it("detecta el error de terminal bloqueada por sandbox EOF y devuelve error_herramienta", async () => {
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => ({
        codigoSalida: 1,
        salidaEstandar: "",
        salidaError: "Error during tool call: connecting to sandbox server: EOF",
        duracionMs: 150,
        timeoutVencido: false,
      }),
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("error_herramienta");
    expect(res.output).toBeNull();
  });

  it("filtra entorno extra peligroso y detecta sandbox EOF sin importar mayúsculas", async () => {
    let entornoCapturado: Record<string, string> | undefined;
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async (_cmd, _args, opciones) => {
        entornoCapturado = opciones?.entornoExtra;
        return {
          codigoSalida: 1,
          salidaEstandar: "",
          salidaError: "CONNECTING TO SANDBOX SERVER: eof",
          duracionMs: 50,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;
    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    const res = await runner.ejecutar(
      { ...INPUT_TEST, task_id: "../../evil" },
      {
        ...CONTEXTO_TEST,
        entorno: {
          PATH: "/malicioso",
          BATUTA_FIXTURE: "ok",
          "clave-mala": "x",
          NODE_OPTIONS: "--require evil",
        },
      },
    );
    expect(res.motivoFallo).toBe("error_herramienta");
    expect(entornoCapturado?.PATH).not.toBe("/malicioso");
    expect(entornoCapturado?.BATUTA_FIXTURE).toBe("ok");
    expect(entornoCapturado?.["clave-mala"]).toBeUndefined();
    expect(entornoCapturado?.NODE_OPTIONS).toBeUndefined();
    // El log usa task_id sanitizado, sin traversal.
    expect(res.rutaLog.replace(/\\/g, "/")).not.toContain("../");
  });

  it("mapea variables de sesión requeridas por plataforma (ADR 021)", () => {
    const varsWindows = obtenerVariablesSesionAgy("win32");
    expect(varsWindows).toEqual(["USERPROFILE", "APPDATA", "LOCALAPPDATA"]);

    const varsLinux = obtenerVariablesSesionAgy("linux");
    expect(varsLinux).toEqual(["HOME"]);

    const varsDarwin = obtenerVariablesSesionAgy("darwin");
    expect(varsDarwin).toEqual(["HOME"]);
  });

  it("pasa variables de entorno según la plataforma configurada en el runner", async () => {
    let entornoCapturado: Record<string, string> | undefined;

    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async (_cmd, _args, opciones) => {
        entornoCapturado = opciones?.entornoExtra;
        return {
          codigoSalida: 0,
          salidaEstandar: JSON.stringify({
            status: "SUCCESS",
            structured_output: OUTPUT_VALIDO,
          }),
          salidaError: "",
          duracionMs: 50,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    // En plataforma linux solo debe incluir HOME de entre las variables de sesión agy
    const runnerLinux = new AntigravityRunner(
      { validarRutaWorktree: false, plataforma: "linux" },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    await runnerLinux.ejecutar(INPUT_TEST, CONTEXTO_TEST);

    expect(entornoCapturado).toBeDefined();
    expect(entornoCapturado?.USERPROFILE).toBeUndefined();
    expect(entornoCapturado?.APPDATA).toBeUndefined();
  });

  it("construye los argumentos con --sandbox, --output-format json, --json-schema y -p", async () => {
    let ejecutableLlamado = "";
    let argsLlamados: readonly string[] = [];

    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async (ejecutable, args) => {
        ejecutableLlamado = ejecutable;
        argsLlamados = args;
        return {
          codigoSalida: 0,
          salidaEstandar: JSON.stringify({
            status: "SUCCESS",
            structured_output: OUTPUT_VALIDO,
          }),
          salidaError: "",
          duracionMs: 50,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { binPath: "agy-custom", validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );

    await runner.ejecutar(INPUT_TEST, {
      ...CONTEXTO_TEST,
      modelo: "gemini-3.8-flash-low",
      prompt: "Mi prompt de prueba",
    });

    expect(ejecutableLlamado).toBe("agy-custom");
    expect(argsLlamados).toContain("--sandbox");
    expect(argsLlamados).not.toContain("--dangerously-skip-permissions");
    expect(argsLlamados).toContain("--output-format");
    expect(argsLlamados).toContain("json");
    expect(argsLlamados).toContain("--model");
    expect(argsLlamados).toContain("gemini-3.8-flash-low");
    expect(argsLlamados).toContain("-p");
    expect(argsLlamados).toContain("Mi prompt de prueba");
  });

  it("calcula costo conocido con preciosModelos (A-01)", async () => {
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => ({
        codigoSalida: 0,
        salidaEstandar: JSON.stringify({
          status: "SUCCESS",
          structured_output: OUTPUT_VALIDO,
          usage: { input_tokens: 1_000_000, output_tokens: 500_000 },
        }),
        salidaError: "",
        duracionMs: 50,
        timeoutVencido: false,
      }),
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;
    const runner = new AntigravityRunner(
      {
        validarRutaWorktree: false,
        preciosModelos: { "gemini-3.8-flash-low": { entrada: 1, salida: 2 } },
      },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    const res = await runner.ejecutar(INPUT_TEST, {
      ...CONTEXTO_TEST,
      modelo: "gemini-3.8-flash-low",
    });
    expect(res.exito).toBe(true);
    expect(res.costoEstimado.desconocido).toBe(false);
    expect(res.costoEstimado.montoUsd).toBeGreaterThan(0);
  });

  it("escribe el JSON Schema de architect_spec y valida structured_output (Hito 8)", async () => {
    let contenidoSchema = "";
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async (_bin, args) => {
        const idx = args.indexOf("--json-schema");
        if (idx >= 0 && args[idx + 1]) {
          contenidoSchema = await readFile(args[idx + 1]!, "utf8");
        }
        return {
          codigoSalida: 0,
          salidaEstandar: JSON.stringify({
            status: "SUCCESS",
            structured_output: {
              status: "SUCCESS",
              summary: "Spec creada",
              spec_markdown: "# SPEC-001\n",
              open_questions: [],
              blocking_question: "",
            },
            usage: { input_tokens: 1000, output_tokens: 200 },
          }),
          salidaError: "",
          duracionMs: 25,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;
    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    const res = await runner.ejecutar(INPUT_TEST, {
      ...CONTEXTO_TEST,
      rol: "architect",
      tipoEsquemaSalida: "architect_spec",
    });
    expect(res.exito).toBe(true);
    expect(res.output).toBeNull();
    expect(contenidoSchema).toContain("spec_markdown");
    expect((res.structuredOutput as { spec_markdown: string }).spec_markdown).toContain("SPEC-001");
  });

  it("WP-20 (C-23): devuelve cuota_no_disponible si /usage falla con ErrorCuotaNoDisponible", async () => {
    let ejecutoComando = false;
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => {
        ejecutoComando = true;
        throw new Error("No debe invocar agy");
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => {
        throw new ErrorCuotaNoDisponible("Error al consultar /usage de agy (timeout)");
      },
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);
    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("cuota_no_disponible");
    expect(ejecutoComando).toBe(false);
  });

  it("WP-20 (C-23): mantiene error_proceso si verificarCuotaModelo falla por catálogo incompleto", async () => {
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => {
        throw new Error("No debe invocar agy");
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => {
        throw new Error("Catálogo de cuota incompleto");
      },
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);
    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("error_proceso");
  });

  it("WP-20 (C-24): usa limiteSalidaBytes de 16 MiB por defecto y diagnostica JSON truncado", async () => {
    let limiteCapturado: number | undefined;
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async (_bin, _args, opciones) => {
        limiteCapturado = opciones?.limiteSalidaBytes;
        return {
          codigoSalida: 0,
          salidaEstandar: '{"status":"SUCCESS","structured_output":\n\n[... descartados 1234 bytes ...]\n\n',
          salidaError: "",
          duracionMs: 40,
          timeoutVencido: false,
          bytesDescartadosStdout: 1234,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;

    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    const res = await runner.ejecutar(INPUT_TEST, CONTEXTO_TEST);
    expect(LIMITE_SALIDA_BYTES_AGY).toBe(16 * 1024 * 1024);
    expect(limiteCapturado).toBe(16 * 1024 * 1024);
    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("salida_invalida");
    expect(res.errorValidacion).toMatch(/truncad/i);
    expect(res.errorValidacion).toContain("1234");
  });

  it("WP-21b (C-33): esWorktreeValido respeta la plataforma inyectada para mayúsculas/minúsculas", () => {
    const raiz = "/var/batuta/Worktrees";
    const hijoDistintoCaso = "/var/batuta/worktrees/run-1";
    const raizDistintoCaso = "/var/batuta/worktrees";

    // En win32 compara sin distinguir mayúsculas/minúsculas
    expect(esWorktreeValido(hijoDistintoCaso, raiz, "win32")).toBe(true);
    expect(esWorktreeValido(raizDistintoCaso, raiz, "win32")).toBe(false);
    expect(esWorktreeValido("/REPO/.BATUTA/WORKTREES/run-1", undefined, "win32")).toBe(true);

    // En linux es sensible a mayúsculas/minúsculas (aunque el host sea Windows)
    expect(esWorktreeValido(hijoDistintoCaso, raiz, "linux")).toBe(false);
    expect(esWorktreeValido("/REPO/.BATUTA/WORKTREES/run-1", undefined, "linux")).toBe(false);
    expect(esWorktreeValido("/var/batuta/Worktrees/run-1", raiz, "linux")).toBe(true);
  });

  it("WP-21b (C-33): AntigravityRunner usa config.plataforma al validar worktree", async () => {
    let cuotaConsultada = false;
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async () => {
        throw new Error("No debe invocar agy");
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => {
        cuotaConsultada = true;
        throw new Error("No debe consultar cuota");
      },
    } as unknown as CuotaManager;
    const runnerLinux = new AntigravityRunner(
      {
        validarRutaWorktree: true,
        raizWorktrees: "/var/batuta/Worktrees",
        plataforma: "linux",
      },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    const res = await runnerLinux.ejecutar(INPUT_TEST, {
      ...CONTEXTO_TEST,
      directorioTrabajo: "/var/batuta/worktrees/run-1",
    });
    expect(res.exito).toBe(false);
    expect(res.motivoFallo).toBe("error_proceso");
    expect(cuotaConsultada).toBe(false);
  });

  it("WP-18 (C-39): AntigravityRunner declara sus capacidades explícitamente", () => {
    const runner = new AntigravityRunner();
    expect(runner.capacidades).toEqual({
      contextoEnArchivos: true,
      limitePromptChars: LIMITE_LONGITUD_PROMPT_AGY,
      usaTimeoutRunner: true,
    });
  });

  it("WP-22 (C-42): aplica allowlist real en contexto.entorno rechazando claves arbitrarias", async () => {
    let entornoCapturado: Record<string, string> | undefined;
    const ejecutorMock: EjecutorComandos = {
      ejecutarArgs: async (_cmd, _args, opciones) => {
        entornoCapturado = opciones?.entornoExtra;
        return {
          codigoSalida: 0,
          salidaEstandar: JSON.stringify({
            status: "SUCCESS",
            structured_output: OUTPUT_VALIDO,
          }),
          salidaError: "",
          duracionMs: 10,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const cuotaManagerMock = {
      verificarCuotaModelo: async () => ({
        suficiente: true,
        bucketsBajoUmbral: [],
        resetTimeMasTardio: null,
      }),
    } as unknown as CuotaManager;
    const runner = new AntigravityRunner(
      { validarRutaWorktree: false },
      { ejecutor: ejecutorMock, cuotaManager: cuotaManagerMock },
    );
    await runner.ejecutar(INPUT_TEST, {
      ...CONTEXTO_TEST,
      entorno: {
        BATUTA_FIXTURE: "ok",
        NO_COLOR: "1",
        TZ: "UTC",
        GIT_SSH_COMMAND: "evil",
        BASH_ENV: "/tmp/evil.sh",
        HTTP_PROXY: "http://evil",
        PYTHONSTARTUP: "/tmp/evil.py",
        PERL5OPT: "-e evil",
        CLAVE_ARBITRARIA: "no",
      },
    });
    expect(entornoCapturado?.BATUTA_FIXTURE).toBe("ok");
    expect(entornoCapturado?.NO_COLOR).toBe("1");
    expect(entornoCapturado?.TZ).toBe("UTC");
    expect(entornoCapturado?.GIT_SSH_COMMAND).toBeUndefined();
    expect(entornoCapturado?.BASH_ENV).toBeUndefined();
    expect(entornoCapturado?.HTTP_PROXY).toBeUndefined();
    expect(entornoCapturado?.PYTHONSTARTUP).toBeUndefined();
    expect(entornoCapturado?.PERL5OPT).toBeUndefined();
    expect(entornoCapturado?.CLAVE_ARBITRARIA).toBeUndefined();
  });
});

