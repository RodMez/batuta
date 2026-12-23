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
    eliminarWorktree: async () => undefined,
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
});
