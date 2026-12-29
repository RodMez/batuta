import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claveGatesFinales,
  contarHallazgosPorSeveridad,
  ejecutarRevision,
  formatearSeccionRevision,
  guardarProgreso,
  NotificadorNulo,
  parseBatutaConfig,
  progresoInicial,
  RunStore,
  tieneCambiosDeBd,
  type AgentCallContext,
  type AgentInput,
  type AgentRunner,
  type AgentRunResult,
  type BatutaConfig,
  type CambioArchivo,
  type DependenciasMotor,
  type EjecutorComandos,
  type ModuloGit,
  type ProgresoMotor,
} from "../src/index.js";
import {
  crearRelojFijo,
  SistemaArchivosMemoria,
} from "./helpers.js";

function configConRevision(
  override?: Partial<NonNullable<BatutaConfig["revision"]>>,
): BatutaConfig {
  return parseBatutaConfig({
    version_esquema: 1,
    proyecto: "demo",
    alias_modelos: {
      rapido: { modelo: "gemini-helium-low", entrada: 0.5, salida: 1, ventana: 100_000 },
      medio: { modelo: "gemini-4-hydrogen-medium", entrada: 1, salida: 2, ventana: 100_000 },
      fuerte: { modelo: "gemini-4-hydrogen-high", entrada: 2, salida: 4, ventana: 200_000 },
      revisor: { modelo: "gemini-helium-high", entrada: 1, salida: 2, ventana: 100_000 },
    },
    modelos: {
      scout: "rapido",
      resumenes: "rapido",
      architect: "fuerte",
      "software-engineer": { baja: "rapido", media: "medio", alta: "fuerte" },
      debugger: "fuerte",
      revisores: "revisor",
    },
    gates: [{ nombre: "lint", comando: "npm run lint", timeout_seg: 30 }],
    revision: {
      habilitada: true,
      revisores: ["code-reviewer", "security-reviewer", "database-reviewer"],
      politica: "informar",
      ...override,
    },
  });
}

function crearGitMock(params: {
  cambiosAcumulados: CambioArchivo[];
  cambiosGuardia?: () => CambioArchivo[];
  diff?: string;
}): { git: ModuloGit; revertidos: string[] } {
  const revertidos: string[] = [];
  const git: ModuloGit = {
    comprobacionesPrevias: async () => ({
      esRepo: true,
      ramaActual: "main",
      arbolLimpio: true,
      referenciaExiste: true,
      versionGit: "2.51.0",
      versionSuficiente: true,
    }),
    crearWorktree: async () => {
      throw new Error("no usado");
    },
    confirmarSubtarea: async () => ({ creado: false, hash: null }),
    listarCambios: async (_ruta, opciones) => {
      if (opciones?.commitBase === "base111") return params.cambiosAcumulados;
      return params.cambiosGuardia ? params.cambiosGuardia() : [];
    },
    obtenerDiff: async () => params.diff ?? "diff --git a/src/a.ts b/src/a.ts\n+export const a = 1;\n",
    volverACommit: async (_ruta, commit) => {
      revertidos.push(commit);
    },
    eliminarWorktree: async () => ({ worktreeEliminado: true, ramaEliminada: true, errores: [] }),
    listarWorktrees: async () => [],
    detectarHuerfanos: async () => ({ worktreesHuerfanos: [], ramasHuerfanas: [] }),
  };
  return { git, revertidos };
}

async function prepararEntorno(params: {
  runner: AgentRunner;
  git: ModuloGit;
  config: BatutaConfig;
}): Promise<{
  deps: DependenciasMotor;
  dirBatuta: string;
  runId: string;
  progreso: ProgresoMotor;
}> {
  const fs = new SistemaArchivosMemoria();
  const reloj = crearRelojFijo("2026-12-29T10:00:00.000Z");
  const notificador = new NotificadorNulo();
  const ejecutor: EjecutorComandos = {
    ejecutar: async () => ({
      codigoSalida: 0,
      salidaEstandar: "",
      salidaError: "",
      duracionMs: 0,
      timeoutVencido: false,
    }),
    ejecutarArgs: async () => ({
      codigoSalida: 0,
      salidaEstandar: "",
      salidaError: "",
      duracionMs: 0,
      timeoutVencido: false,
    }),
  };
  const dirBatuta = resolve("repo-demo", ".batuta");
  const store = new RunStore(dirBatuta, fs, reloj);
  const runId = await store.iniciarEjecucion();
  await fs.escribirArchivo(
    resolve(dirBatuta, "runs", runId, "spec.md"),
    "# SPEC\nRequisitos claros.\n",
  );
  await store.agregar(runId, { tipo: "spec_creada" });
  await store.agregar(runId, { tipo: "plan_creado" });
  await store.agregar(runId, { tipo: "subtarea_iniciada", paso: "S1" });
  await store.agregar(runId, {
    tipo: "agente_completado",
    paso: "S1",
    payload: { costo_usd: 0.01, modelo: "m1" },
  });
  await store.agregar(runId, { tipo: "checkpoint_creado", paso: "S1" });

  const progreso = progresoInicial(
    runId,
    {
      version_esquema: 1,
      subtareas: [
        {
          id: "S1",
          titulo: "Demo",
          archivos: ["src/a.ts"],
          criterios: ["c1"],
          complejidad: "baja",
        },
      ],
    },
    "hash-s",
    "hash-p",
    "2026-12-29T10:00:00.000Z",
  );
  progreso.worktree = {
    ruta: resolve("repo-demo-worktrees", runId),
    rama: `batuta/${runId}`,
    commitBase: "base111",
    ultimoCommit: "head222",
  };
  await guardarProgreso(fs, dirBatuta, runId, progreso);

  const deps: DependenciasMotor = {
    runner: params.runner,
    git: params.git,
    ejecutor,
    store,
    reloj,
    notificador,
    fs,
  };
  return { deps, dirBatuta, runId, progreso };
}

function respuestaRevisor(
  veredicto: "aprobado" | "cambios_requeridos" | "bloqueante",
  hallazgos: Array<{
    severidad: "critica" | "alta" | "media" | "baja" | "info";
    archivo: string;
    titulo: string;
    descripcion: string;
  }> = [],
  tokens = { entrada: 1000, salida: 200 },
): AgentRunResult {
  return {
    exito: true,
    output: null,
    structuredOutput: {
      veredicto,
      resumen: `Veredicto ${veredicto}`,
      hallazgos,
    },
    motivoFallo: null,
    uso: { tokensEntrada: tokens.entrada, tokensSalida: tokens.salida, turnos: 1 },
    costoEstimado: { montoUsd: null, desconocido: true },
    modeloEfectivo: "gemini-helium-high",
    duracionMs: 120,
    rutaLog: "logs/rev.log",
    reintentos: 0,
  };
}

describe("motorRevision (Hito 12)", () => {
  it("detecta cambios de BD de forma segura y calcula clave de gates finales", () => {
    expect(tieneCambiosDeBd(["src/a.ts", "../drizzle/001.sql", "/etc/schema.ts"], ["drizzle/", "*.sql", "schema.ts"])).toBe(false);
    expect(tieneCambiosDeBd(["drizzle/001_init.sql"], ["drizzle/"])).toBe(true);
    expect(tieneCambiosDeBd(["apps/db/schema.ts"], ["schema.ts"])).toBe(true);

    const c1 = configConRevision();
    const c2 = parseBatutaConfig({
      ...c1,
      gates: [{ nombre: "lint", comando: "npm run lint --strict", timeout_seg: 30, fase: "final" }],
    });
    expect(claveGatesFinales("abc", c1)).not.toBe(claveGatesFinales("abc", c2));
    expect(claveGatesFinales("abc", c1)).not.toBe(claveGatesFinales("def", c1));
  });

  it("omite database-reviewer sin cambios de BD, reintenta salida_invalida acumulando uso y escribe informe", async () => {
    const llamadas: Array<{ input: AgentInput; contexto: AgentCallContext }> = [];
    const runner: AgentRunner = {
      ejecutar: async (input, contexto) => {
        llamadas.push({ input, contexto });
        if (llamadas.length === 1) {
          return {
            exito: false,
            output: null,
            motivoFallo: "salida_invalida",
            errorValidacion: "veredicto: requerido",
            uso: { tokensEntrada: 500, tokensSalida: 100, turnos: 1 },
            costoEstimado: { montoUsd: null, desconocido: true },
            modeloEfectivo: contexto.modelo,
            duracionMs: 50,
            rutaLog: "logs/r1.log",
            reintentos: 0,
          };
        }
        if (contexto.rol === "code-reviewer") {
          return respuestaRevisor("aprobado", [], { entrada: 1000, salida: 500 });
        }
        return respuestaRevisor(
          "cambios_requeridos",
          [{ severidad: "alta", archivo: "src/a.ts", titulo: "Validar input", descripcion: "Falta zod." }],
          { entrada: 800, salida: 200 },
        );
      },
    };
    const { git } = crearGitMock({
      cambiosAcumulados: [{ ruta: "src/a.ts", lineasAnadidas: 10, lineasEliminadas: 0 }],
    });
    const config = configConRevision();
    const { deps, dirBatuta, runId, progreso } = await prepararEntorno({ runner, git, config });

    const res = await ejecutarRevision(deps, dirBatuta, runId, config, progreso);
    expect(res.resultado).toBe("completada");
    if (res.resultado !== "completada") return;

    expect(llamadas).toHaveLength(3); // code (invalida) + code (ok) + security (ok); database omitido
    expect(llamadas[1]?.contexto.prompt).toContain("veredicto: requerido");
    expect(llamadas[0]?.contexto.permisos.soloLectura).toBe(true);
    expect(llamadas[0]?.contexto.tipoEsquemaSalida).toBe("reviewer");

    expect(res.revision.veredictoConsolidado).toBe("cambios_requeridos");
    const db = res.revision.resultados.find((r) => r.rol === "database-reviewer");
    expect(db?.estado).toBe("omitido");
    // Uso acumulado incluye el primer intento inválido de code-reviewer (500+100 + 1000+500 = 2100)
    expect(progreso.usoPorRol["code-reviewer"]?.tokens).toBe(2100);
    expect(res.usoRonda.tokensEntrada).toBe(2300);
    expect(res.usoRonda.tokensSalida).toBe(800);
    expect(contarHallazgosPorSeveridad(res.revision.resultados).alta).toBe(1);
    expect(formatearSeccionRevision(res.revision, true).join("\n")).toContain("cambios_requeridos");
  });

  it("revierte y falla cerrado si un revisor modifica el worktree (incluso con exito=false)", async () => {
    let llamadas = 0;
    const { git, revertidos } = crearGitMock({
      cambiosAcumulados: [{ ruta: "src/a.ts", lineasAnadidas: 2, lineasEliminadas: 0 }],
      cambiosGuardia: () =>
        llamadas === 0 ? [] : [{ ruta: "src/sucio.ts", lineasAnadidas: 1, lineasEliminadas: 0 }],
    });
    const runner: AgentRunner = {
      ejecutar: async () => {
        llamadas += 1;
        return {
          exito: false,
          output: null,
          motivoFallo: "error_proceso",
          uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
          costoEstimado: { montoUsd: null, desconocido: true },
          modeloEfectivo: "gemini-helium-high",
          duracionMs: 10,
          rutaLog: "",
          reintentos: 0,
        };
      },
    };
    const config = configConRevision({ revisores: ["code-reviewer"] });
    const { deps, dirBatuta, runId, progreso } = await prepararEntorno({ runner, git, config });

    const res = await ejecutarRevision(deps, dirBatuta, runId, config, progreso);
    expect(res.resultado).toBe("pausa");
    if (res.resultado === "pausa") {
      expect(res.retorno.resultado).toBe("fallida");
    }
    expect(revertidos).toEqual(["head222"]);
  });

  it("pausa por cuota sin registrar uso y no repite revisores ya completados al reanudar", async () => {
    let fase = 1;
    const rolesInvocados: string[] = [];
    const runner: AgentRunner = {
      ejecutar: async (_input, contexto) => {
        rolesInvocados.push(contexto.rol);
        if (contexto.rol === "security-reviewer" && fase === 1) {
          return {
            exito: false,
            output: null,
            motivoFallo: "cuota_agotada",
            resetTime: "2026-12-29T12:00:00Z",
            bucketsBajoUmbral: ["gemini-5h"],
            uso: { tokensEntrada: 0, tokensSalida: 0, turnos: 0 },
            costoEstimado: { montoUsd: null, desconocido: true },
            modeloEfectivo: contexto.modelo,
            duracionMs: 5,
            rutaLog: "",
            reintentos: 0,
          };
        }
        return respuestaRevisor("aprobado");
      },
    };
    const { git } = crearGitMock({
      cambiosAcumulados: [{ ruta: "drizzle/001.sql", lineasAnadidas: 5, lineasEliminadas: 0 }],
    });
    const config = configConRevision();
    const { deps, dirBatuta, runId, progreso } = await prepararEntorno({ runner, git, config });

    const r1 = await ejecutarRevision(deps, dirBatuta, runId, config, progreso);
    expect(r1.resultado).toBe("pausa");
    if (r1.resultado === "pausa") {
      expect(r1.retorno.resultado).toBe("pausa-cuota");
    }
    expect(progreso.pausaCuota?.retomarEn).toBe("CHECKPOINT");
    expect(progreso.usoPorRol["security-reviewer"]).toBeUndefined();
    expect(progreso.usoPorRol["code-reviewer"]?.llamadas).toBe(1);

    // Simular reanudación tras WAITING_QUOTA
    fase = 2;
    await deps.store.agregar(runId, {
      tipo: "ejecucion_reanudada",
      payload: { retomar_en: "CHECKPOINT" },
    });
    progreso.pausaCuota = undefined;
    const r2 = await ejecutarRevision(deps, dirBatuta, runId, config, progreso);
    expect(r2.resultado).toBe("completada");
    expect(rolesInvocados).toEqual([
      "code-reviewer",
      "security-reviewer",
      "security-reviewer",
      "database-reviewer",
    ]);
  });

  it("usa contexto en archivos (<500 chars) con secretos redactados cuando el runner declara contextoEnArchivos", async () => {
    const secreto = `ghp_${"B".repeat(36)}`;
    let promptRecibido = "";
    const runner: AgentRunner = {
      capacidades: { contextoEnArchivos: true, limitePromptChars: 4000 },
      ejecutar: async (_input, contexto) => {
        promptRecibido = contexto.prompt;
        return respuestaRevisor("aprobado");
      },
    };
    const { git } = crearGitMock({
      cambiosAcumulados: [{ ruta: "src/a.ts", lineasAnadidas: 2, lineasEliminadas: 0 }],
      diff: `diff --git a/src/a.ts b/src/a.ts\n+const tok = "${secreto}";\n`,
    });
    const config = configConRevision({ revisores: ["security-reviewer"] });
    const { deps, dirBatuta, runId, progreso } = await prepararEntorno({ runner, git, config });

    const res = await ejecutarRevision(deps, dirBatuta, runId, config, progreso);
    expect(res.resultado).toBe("completada");
    expect(promptRecibido.length).toBeLessThan(500);
    expect(promptRecibido).toContain(".batuta/contexto/diff.patch");
    const diffGuardado = await deps.fs.leerArchivo(
      resolve(progreso.worktree!.ruta, ".batuta", "contexto", "diff.patch"),
    );
    expect(diffGuardado).not.toContain(secreto);
    expect(diffGuardado).toContain("[REDACTADO]");
  });
});
