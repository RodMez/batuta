import { describe, expect, it } from "vitest";
import {
  MotorFlujo,
  NotificadorNulo,
  RunStore,
  parseBatutaConfig,
  type AgentRunner,
  type BatutaConfig,
  type CambioArchivo,
  type EjecutorComandos,
  type ModuloGit,
  type OpcionesEjecucionComando,
  type ResultadoComando,
  type ResultadoCommitSubtarea,
} from "../src/index.js";
import { SistemaArchivosMemoria, crearRelojFijo } from "./helpers.js";

function configSinAprobaciones(): BatutaConfig {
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
      H0_inicio: false,
      H1_spec: false,
      H2_plan: false,
      H3_merge: false,
    },
  });
}

const PLAN_UNA = {
  subtareas: [
    {
      id: "SUB-01",
      titulo: "Unica",
      archivos: ["a.txt"],
      criterios: ["c1"],
      complejidad: "baja",
    },
  ],
};

function crearRunnerExito(): AgentRunner {
  return {
    async ejecutar() {
      return {
        exito: true,
        output: {
          status: "SUCCESS",
          summary: "hecho",
          files_modified: ["a.txt"],
          reported_checks: [],
          continuation_notes: "",
          blocking_question: "",
        },
        motivoFallo: null,
        uso: { tokensEntrada: 10, tokensSalida: 5, turnos: 1 },
        costoEstimado: { montoUsd: 0.0001, desconocido: false },
        modeloEfectivo: "m-rapido",
        duracionMs: 5,
        rutaLog: "",
        reintentos: 0,
      };
    },
  };
}

function crearEjecutorOk(): EjecutorComandos {
  const ok = async (
    _c: string,
    _o?: OpcionesEjecucionComando,
  ): Promise<ResultadoComando> => ({
    codigoSalida: 0,
    salidaEstandar: "ok",
    salidaError: "",
    duracionMs: 1,
    timeoutVencido: false,
  });
  return {
    ejecutar: ok,
    ejecutarArgs: async (_e, _a, o) => ok("", o),
  };
}

function crearGitMock(opciones: {
  listarCambios: () => Promise<CambioArchivo[]>;
  confirmarSubtarea?: () => Promise<ResultadoCommitSubtarea>;
}): ModuloGit {
  return {
    comprobacionesPrevias: async () => ({
      esRepo: true,
      ramaActual: "main",
      arbolLimpio: true,
      referenciaExiste: true,
      versionGit: "2.45.0",
      versionSuficiente: true,
    }),
    crearWorktree: async (_repo, runId) => ({
      ruta: `/worktrees/${runId}`,
      rama: `batuta/${runId}`,
      commitBase: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
    }),
    confirmarSubtarea:
      opciones.confirmarSubtarea ??
      (async () => ({
        creado: true,
        hash: "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222",
        mensaje: "ok",
      })),
    listarCambios: opciones.listarCambios,
    volverACommit: async () => undefined,
    eliminarWorktree: async () => ({
      worktreeEliminado: true,
      ramaEliminada: true,
      errores: [],
    }),
    listarWorktrees: async () => [],
    detectarHuerfanos: async () => ({
      worktreesHuerfanos: [],
      ramasHuerfanas: [],
    }),
  };
}

describe("motor integridad del commit (WP-01b / WP-02)", () => {
  it("WP-01b (C-03): si listarCambios lanza error de Git, la ejecución falla sin consumir intento", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const git = crearGitMock({
      listarCambios: async () => {
        throw new Error("Error en git diff --numstat (código 128): ref rota");
      },
    });
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git,
      ejecutor: crearEjecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });

    const res = await motor.iniciar({
      config: configSinAprobaciones(),
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });

    expect(res.resultado).toBe("fallida");
    if (res.resultado === "fallida") {
      expect(res.motivo).toMatch(/Error de Git al evaluar cambios:.*128.*ref rota/i);
    }

    const estado = await store.estado(res.runId);
    expect(estado.estado).toBe("FAILED");

    const lectura = await store.leer(res.runId);
    expect(lectura.eventos.some((e) => e.tipo === "ejecucion_fallida")).toBe(true);
    expect(lectura.eventos.some((e) => e.tipo === "checkpoint_creado")).toBe(false);

    const progreso = JSON.parse(
      fs.verArchivo(`${dirBatuta}/runs/${res.runId}/motor.json`) ?? "{}",
    ) as { subtareas: Array<{ intentos: number; completada: boolean }> };
    expect(progreso.subtareas[0]?.intentos).toBe(0);
    expect(progreso.subtareas[0]?.completada).toBe(false);
  });

  it("WP-02 (C-01): listarCambios vacío con agente SUCCESS no crea checkpoint y escala como sin_cambios", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const git = crearGitMock({
      listarCambios: async () => [],
    });
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git,
      ejecutor: crearEjecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });

    const res = await motor.iniciar({
      config: configSinAprobaciones(),
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });

    expect(res.resultado).toBe("fallida");
    const estado = await store.estado(res.runId);
    expect(estado.estado).toBe("FAILED");

    const lectura = await store.leer(res.runId);
    expect(lectura.eventos.some((e) => e.tipo === "checkpoint_creado")).toBe(false);
    // Firma repetida de sin_cambios escala al debugger.
    expect(lectura.eventos.some((e) => e.tipo === "depuracion_iniciada")).toBe(true);

    const progreso = JSON.parse(
      fs.verArchivo(`${dirBatuta}/runs/${res.runId}/motor.json`) ?? "{}",
    ) as { subtareas: Array<{ intentos: number; completada: boolean; firmas: string[] }> };
    expect(progreso.subtareas[0]?.completada).toBe(false);
    expect(progreso.subtareas[0]?.intentos).toBe(3);
    expect(progreso.subtareas[0]?.firmas[0]).toMatch(/^agente:sin_cambios:/);
  });

  it("WP-02 (C-01): solo cambios bajo .batuta/contexto/ cuentan como sin_cambios", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const git = crearGitMock({
      listarCambios: async () => [
        {
          ruta: ".batuta/contexto/spec.md",
          lineasAnadidas: 5,
          lineasEliminadas: 0,
        },
      ],
    });
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git,
      ejecutor: crearEjecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });

    const res = await motor.iniciar({
      config: configSinAprobaciones(),
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });

    expect(res.resultado).toBe("fallida");
    const lectura = await store.leer(res.runId);
    expect(lectura.eventos.some((e) => e.tipo === "checkpoint_creado")).toBe(false);
  });

  it("WP-02 (C-01): si confirmarSubtarea devuelve creado:false o hash:null no se completa ni emite checkpoint", async () => {
    const casos: ResultadoCommitSubtarea[] = [
      { creado: false, hash: null, mensaje: "sin cambios" },
      { creado: true, hash: null, mensaje: "sin hash" },
    ];
    for (const respuestaCommit of casos) {
      const fs = new SistemaArchivosMemoria();
      const reloj = crearRelojFijo();
      const dirBatuta = "/batuta";
      const store = new RunStore(dirBatuta, fs, reloj);
      const git = crearGitMock({
        listarCambios: async () => [
          {
            ruta: "a.txt",
            lineasAnadidas: 1,
            lineasEliminadas: 0,
            lineasAnadidasTexto: ["hola"],
          },
        ],
        confirmarSubtarea: async () => respuestaCommit,
      });
      const motor = new MotorFlujo({
        runner: crearRunnerExito(),
        git,
        ejecutor: crearEjecutorOk(),
        store,
        reloj,
        notificador: new NotificadorNulo(),
        fs,
      });

      const res = await motor.iniciar({
        config: configSinAprobaciones(),
        specContenido: "# spec\n",
        planContenido: PLAN_UNA,
        reglasRepo: "reglas",
        directorioRepo: "/repo",
        dirBatuta,
      });

      expect(res.resultado).toBe("fallida");
      const lectura = await store.leer(res.runId);
      expect(lectura.eventos.some((e) => e.tipo === "checkpoint_creado")).toBe(false);

      const progreso = JSON.parse(
        fs.verArchivo(`${dirBatuta}/runs/${res.runId}/motor.json`) ?? "{}",
      ) as { subtareas: Array<{ intentos: number; completada: boolean; firmas: string[] }> };
      expect(progreso.subtareas[0]?.completada).toBe(false);
      expect(progreso.subtareas[0]?.intentos).toBe(3);
      expect(progreso.subtareas[0]?.firmas[0]).toMatch(/^agente:sin_cambios:/);
    }
  });

  it("WP-05c (C-04): preparación fallida redacta secretos en preparacion.log, eventos y motivoFallo", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const secreto = `sk-${"m".repeat(30)}`;
    const ejecutor: EjecutorComandos = {
      ejecutar: async () => ({
        codigoSalida: 1,
        salidaEstandar: `stdout con ${secreto}`,
        salidaError: `stderr con ${secreto}`,
        duracionMs: 5,
        timeoutVencido: false,
      }),
      ejecutarArgs: async () => ({
        codigoSalida: 0,
        salidaEstandar: "",
        salidaError: "",
        duracionMs: 1,
        timeoutVencido: false,
      }),
    };
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git: crearGitMock({ listarCambios: async () => [] }),
      ejecutor,
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });

    const config = parseBatutaConfig({
      ...(configSinAprobaciones() as unknown as Record<string, unknown>),
      preparacion: ["npm ci"],
    } as unknown as Parameters<typeof parseBatutaConfig>[0]);
    const res = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });

    expect(res.resultado).toBe("fallida");
    if (res.resultado === "fallida") {
      expect(res.motivo).not.toContain(secreto);
      expect(res.motivo).toContain("[REDACTADO]");
    }
    const logPrep =
      fs.verArchivo(`${dirBatuta}/runs/${res.runId}/reports/preparacion.log`) ?? "";
    expect(logPrep).not.toContain(secreto);
    expect(logPrep).toContain("[REDACTADO]");
    const eventos =
      fs.verArchivo(`${dirBatuta}/runs/${res.runId}/events.jsonl`) ?? "";
    expect(eventos).not.toContain(secreto);
  });

  it("WP-06b (C-44): motor pasa la plataforma inyectada a evaluarDiff", async () => {
    const ejecutarConPlataforma = async (plataforma: NodeJS.Platform) => {
      const fs = new SistemaArchivosMemoria();
      const reloj = crearRelojFijo();
      const dirBatuta = "/batuta";
      const store = new RunStore(dirBatuta, fs, reloj);
      const motor = new MotorFlujo({
        runner: crearRunnerExito(),
        git: crearGitMock({
          listarCambios: async () => [
            {
              ruta: "A.TXT",
              lineasAnadidas: 1,
              lineasEliminadas: 0,
              lineasAnadidasTexto: ["ok"],
            },
          ],
        }),
        ejecutor: crearEjecutorOk(),
        store,
        reloj,
        notificador: new NotificadorNulo(),
        fs,
        plataforma,
      });
      return motor.iniciar({
        config: configSinAprobaciones(),
        specContenido: "# spec\n",
        planContenido: PLAN_UNA,
        reglasRepo: "reglas",
        directorioRepo: "/repo",
        dirBatuta,
      });
    };

    const resWin = await ejecutarConPlataforma("win32");
    expect(resWin.resultado).toBe("terminada");
    const resLinux = await ejecutarConPlataforma("linux");
    expect(resLinux.resultado).toBe("fallida");
  });

  it("WP-08c (C-09): bloquea rutas protegidas por defecto aunque rutas_prohibidas esté vacía", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const planCi = {
      subtareas: [
        {
          id: "SUB-01",
          titulo: "Editar workflow",
          archivos: [".github/workflows/ci.yml"],
          criterios: ["c1"],
          complejidad: "baja",
        },
      ],
    };
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git: crearGitMock({
        listarCambios: async () => [
          {
            ruta: ".github/workflows/ci.yml",
            lineasAnadidas: 1,
            lineasEliminadas: 0,
            lineasAnadidasTexto: ["name: ci"],
          },
        ],
      }),
      ejecutor: crearEjecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });
    const res = await motor.iniciar({
      config: configSinAprobaciones(),
      specContenido: "# spec\n",
      planContenido: planCi,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    const lectura = await store.leer(res.runId);
    const eventoDiff = lectura.eventos.find(
      (e) => e.tipo === "gate_ejecutado" && e.payload.nombre === "politica-diff",
    );
    expect(eventoDiff?.payload.resultado).toBe("falla");
  });

  it("WP-09 (C-08): revalida el diff tras los gates e impide commitear cambios prohibidos creados por un gate", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    let gateEjecutado = false;
    let commitsIntentados = 0;

    const ejecutor: EjecutorComandos = {
      ejecutar: async () => {
        gateEjecutado = true;
        return {
          codigoSalida: 0,
          salidaEstandar: "ok",
          salidaError: "",
          duracionMs: 1,
          timeoutVencido: false,
        };
      },
      ejecutarArgs: async () => ({
        codigoSalida: 0,
        salidaEstandar: "",
        salidaError: "",
        duracionMs: 1,
        timeoutVencido: false,
      }),
    };
    const git = crearGitMock({
      listarCambios: async () => {
        const base: CambioArchivo[] = [
          {
            ruta: "a.txt",
            lineasAnadidas: 1,
            lineasEliminadas: 0,
            lineasAnadidasTexto: ["ok"],
          },
        ];
        if (gateEjecutado) {
          base.push({
            ruta: ".env",
            lineasAnadidas: 1,
            lineasEliminadas: 0,
            lineasAnadidasTexto: ["FOO=bar"],
          });
        }
        return base;
      },
      confirmarSubtarea: async (_ruta, mensaje) => {
        if (!mensaje.startsWith("docs(specs):")) {
          commitsIntentados += 1;
        }
        return {
          creado: true,
          hash: "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222",
          mensaje: "ok",
        };
      },
    });
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git,
      ejecutor,
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });
    const res = await motor.iniciar({
      config: configSinAprobaciones(),
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });

    expect(res.resultado).toBe("fallida");
    expect(commitsIntentados).toBe(0);
    const lectura = await store.leer(res.runId);
    const postGate = lectura.eventos.find(
      (e) =>
        e.tipo === "gate_ejecutado" &&
        e.payload.nombre === "politica-diff-post-gates",
    );
    expect(postGate?.payload.resultado).toBe("falla");
  });

  it("WP-12c (C-13, C-16): registra tokens/turnos y costo real en contexto_resumido, entrada_requerida y agente_completado", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const config = configSinAprobaciones();
    config.limites.continuaciones_por_subtarea = 1;
    config.limites.intentos_por_subtarea = 2;

    let llamada = 0;
    const runner: AgentRunner = {
      async ejecutar() {
        llamada++;
        const uso = { tokensEntrada: 1_000, tokensSalida: 500, turnos: 2 };
        const base = {
          motivoFallo: null,
          uso,
          costoEstimado: { montoUsd: 0.002, desconocido: false },
          modeloEfectivo: "m-rapido",
          duracionMs: 5,
          rutaLog: "",
          reintentos: 0,
        };
        if (llamada === 1) {
          return {
            ...base,
            exito: true,
            output: {
              status: "NEEDS_CONTINUATION",
              summary: "parte 1",
              files_modified: [],
              reported_checks: [],
              continuation_notes: "seguir",
              blocking_question: "",
            },
          };
        }
        if (llamada === 2) {
          return {
            ...base,
            exito: true,
            output: {
              status: "NEEDS_CONTINUATION",
              summary: "parte 2",
              files_modified: [],
              reported_checks: [],
              continuation_notes: "agotada",
              blocking_question: "",
            },
          };
        }
        return {
          ...base,
          exito: true,
          output: {
            status: "FAILED",
            summary: "no pude",
            files_modified: [],
            reported_checks: [],
            continuation_notes: "",
            blocking_question: "",
          },
        };
      },
    };
    const motor = new MotorFlujo({
      runner,
      git: crearGitMock({ listarCambios: async () => [] }),
      ejecutor: crearEjecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });
    const res = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    const lectura = await store.leer(res.runId);
    const resumen = lectura.eventos.find((e) => e.tipo === "contexto_resumido");
    expect(resumen?.payload).toMatchObject({
      costo_usd: 0.002,
      modelo: "m-rapido",
      tokens_entrada: 1_000,
      tokens_salida: 500,
      turnos: 2,
    });
    const completados = lectura.eventos.filter((e) => e.tipo === "agente_completado");
    expect(completados).toHaveLength(2);
    expect(completados[0]?.payload).toMatchObject({
      costo_usd: 0.002,
      modelo: "m-rapido",
      tokens_entrada: 1_000,
      tokens_salida: 500,
      turnos: 2,
    });
    expect(completados[1]?.payload).toMatchObject({
      costo_usd: 0.002,
      modelo: "m-medio",
      tokens_entrada: 1_000,
      tokens_salida: 500,
      turnos: 2,
    });
    const estado = await store.estado(res.runId);
    expect(estado.presupuesto_acumulado_usd).toBe(0.006);
  });

  it("WP-14a (C-22): si crearWorktree o ejecutor en preparacion lanzan, la ejecucion termina en FAILED con salida saneada", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const gitFalla = crearGitMock({ listarCambios: async () => [] });
    gitFalla.crearWorktree = async () => {
      throw new Error("fallo creando worktree con token sk-1234567890abcdef1234567890");
    };
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git: gitFalla,
      ejecutor: crearEjecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });
    const res = await motor.iniciar({
      config: configSinAprobaciones(),
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    expect(res.resultado).toBe("fallida");
    if (res.resultado === "fallida") {
      expect(res.motivo).toContain("[REDACTADO]");
      expect(res.motivo).not.toContain("sk-1234567890abcdef1234567890");
    }
    const estado = await store.estado(res.runId);
    expect(estado.estado).toBe("FAILED");
    const lectura = await store.leer(res.runId);
    const ev = lectura.eventos.find((e) => e.tipo === "ejecucion_fallida");
    expect(ev?.payload.motivo).toBe("worktree");
  });

  it("WP-16b (C-21): abortar reporta limpieza parcial cuando eliminarWorktree falla", async () => {
    const fs = new SistemaArchivosMemoria();
    const reloj = crearRelojFijo();
    const dirBatuta = "/batuta";
    const store = new RunStore(dirBatuta, fs, reloj);
    const git = crearGitMock({ listarCambios: async () => [] });
    git.eliminarWorktree = async () => {
      throw new Error("archivo bloqueado en Windows");
    };
    const motor = new MotorFlujo({
      runner: crearRunnerExito(),
      git,
      ejecutor: crearEjecutorOk(),
      store,
      reloj,
      notificador: new NotificadorNulo(),
      fs,
    });
    const config = configSinAprobaciones();
    config.aprobaciones.H0_inicio = true;
    const inicio = await motor.iniciar({
      config,
      specContenido: "# spec\n",
      planContenido: PLAN_UNA,
      reglasRepo: "reglas",
      directorioRepo: "/repo",
      dirBatuta,
    });
    const aborto = await motor.abortar(inicio.runId, dirBatuta);
    expect(aborto.resultado).toBe("abortada");
    if (aborto.resultado === "abortada") {
      expect(aborto.limpieza?.worktreeEliminado).toBe(false);
      expect(aborto.limpieza?.ramaEliminada).toBe(false);
      expect(aborto.limpieza?.errores[0]).toMatch(/archivo bloqueado/i);
    }
  });
});
