import { seleccionarGatesPorFase, type BatutaConfig } from "./config.js";
import { normalizarRutaDiff, type CambioArchivo } from "./diffPolicy.js";
import { crearPayloadGate, ejecutarGates, type ResultadoGate } from "./gatesRunner.js";
import { recortarInformeFallo } from "./informeFallo.js";
import { fallarEjecucion } from "./motorLimites.js";
import { dirInformes, guardarProgreso, leerProgreso, rutaResumen } from "./motorRutas.js";
import type { DependenciasMotor, ProgresoMotor, ResultadoMotor } from "./motorTipos.js";
import { resolverDentro } from "./rutasSeguras.js";

function listarCommitsAcumulados(progreso: ProgresoMotor): string {
  const lineas = progreso.subtareas
    .filter((s) => s.commit !== null)
    .map((s) => `- ${s.id}: ${s.commit}`);
  return lineas.length > 0 ? lineas.join("\n") : "- (ninguno)";
}

async function ejecutarGatesFinales(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  progreso: ProgresoMotor,
): Promise<ResultadoMotor | null> {
  const gatesFinales = seleccionarGatesPorFase(config.gates, "final");
  if (gatesFinales.length === 0 || !progreso.worktree) return null;

  const informe = await ejecutarGates(gatesFinales, progreso.worktree.ruta, {
    ejecutor: deps.ejecutor,
    entornoExtra: config.entorno_gates,
  });
  const carpetaInformes = dirInformes(dirBatuta, runId);
  await deps.fs.crearDir(carpetaInformes);
  await deps.fs.escribirArchivo(
    resolverDentro(carpetaInformes, "gates-final.json"),
    JSON.stringify(informe, null, 2),
  );
  for (const gate of informe.gates) {
    await deps.store.agregar(runId, {
      tipo: "gate_ejecutado",
      paso: "FINAL",
      payload: crearPayloadGate(
        gate,
        informe.gates_omitidos,
      ) as unknown as Record<string, unknown>,
    });
  }
  const fallido = informe.gates.find((g: ResultadoGate) => g.resultado === "falla");
  if (fallido) {
    if (!progreso.gatesFallidosGlobal.includes(fallido.nombre)) {
      progreso.gatesFallidosGlobal.push(fallido.nombre);
    }
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
    const detalle = recortarInformeFallo({ tipo: "gate", gate: fallido });
    const motivo = [
      `Gate final fallido (${fallido.nombre}):`,
      detalle,
      `Commits acumulados preservados en el worktree:`,
      listarCommitsAcumulados(progreso),
    ].join("\n");
    return fallarEjecucion(deps, dirBatuta, runId, progreso, motivo, undefined, {
      revertirWorktree: false,
    });
  }

  let cambiosPost: CambioArchivo[];
  try {
    cambiosPost = await deps.git.listarCambios(progreso.worktree.ruta, {
      commitBase: progreso.worktree.ultimoCommit,
    });
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    return fallarEjecucion(
      deps,
      dirBatuta,
      runId,
      progreso,
      `Error de Git al revalidar cambios tras gates finales: ${detalle}\nCommits acumulados preservados en el worktree:\n${listarCommitsAcumulados(progreso)}`,
      undefined,
      { revertirWorktree: false },
    );
  }
  const residuales = cambiosPost.filter((c) => {
    const norm = normalizarRutaDiff(c.ruta);
    return norm !== ".batuta/contexto" && !norm.startsWith(".batuta/contexto/");
  });
  if (residuales.length > 0) {
    const rutas = residuales.map((c) => c.ruta);
    await deps.store.agregar(runId, {
      tipo: "gate_ejecutado",
      paso: "FINAL",
      payload: {
        nombre: "politica-diff-post-gates",
        comando: "politica-diff-post-gates",
        resultado: "falla",
        codigo_salida: null,
        duracion_ms: 0,
        timeout_vencido: false,
        violaciones: rutas,
      },
    });
    const motivo = [
      `Los gates finales dejaron cambios sin confirmar o artefactos no ignorados: ${rutas.join(", ")}`,
      `Commits acumulados preservados en el worktree:`,
      listarCommitsAcumulados(progreso),
    ].join("\n");
    return fallarEjecucion(deps, dirBatuta, runId, progreso, motivo, undefined, {
      revertirWorktree: false,
    });
  }

  await deps.store.agregar(runId, {
    tipo: "gate_ejecutado",
    paso: "FINAL",
    payload: {
      nombre: "politica-diff-post-gates",
      comando: "politica-diff-post-gates",
      resultado: "pasa",
      codigo_salida: 0,
      duracion_ms: 0,
      timeout_vencido: false,
    },
  });
  return null;
}

export function textoResumen(
  progreso: ProgresoMotor,
  ahoraIso: string,
): string {
  const minutos =
    (Date.parse(ahoraIso) - Date.parse(progreso.inicioIso)) / 60000;
  const lineas: string[] = [
    `# Resumen de la ejecución ${progreso.runId}`,
    ``,
    `## Subtareas`,
    ...progreso.subtareas.map(
      (s) =>
        `- ${s.id}: ${s.completada ? "completada" : "pendiente"} · intentos fallidos ${s.intentos} · commit ${s.commit ?? "-"}`,
    ),
    ``,
    `## Intentos por subtarea`,
    ...progreso.subtareas.map((s) => `- ${s.id}: ${s.intentos} fallos, modelos: ${s.modelosUsados.join(", ") || "-"}`),
    ``,
    `## Gates que fallaron`,
    progreso.gatesFallidosGlobal.length > 0
      ? progreso.gatesFallidosGlobal.map((g) => `- ${g}`).join("\n")
      : "- ninguno",
    ``,
    `## Uso y costo por rol`,
    ...Object.entries(progreso.usoPorRol).map(
      ([rol, u]) => `- ${rol}: ${u.llamadas} llamadas, ${u.tokens} tokens, $${u.usd.toFixed(6)}`,
    ),
    ``,
    `Total tokens: ${progreso.tokensAcumulados}`,
    `Total USD: $${progreso.usdAcumulado.toFixed(6)}${progreso.usdDesconocido ? " (parcialmente desconocido: faltan precios)" : ""}`,
    `Duración: ${minutos.toFixed(1)} minutos`,
    ``,
  ];
  return lineas.join("\n");
}

export async function generarCierre(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
): Promise<ResultadoMotor | null> {
  const estado = await deps.store.estado(runId);
  const progreso = await leerProgreso(deps.fs, dirBatuta, runId);

  // La decisión de pausar en H3 vive en `siguientePaso`; aquí se ejecutan
  // los gates de fase `final` (ADR 028) antes de avanzar REVIEW→FINALIZE→DONE.
  // El resumen se escribe antes de H3 y se reescribe de forma idempotente al completar.
  if (estado.estado === "CHECKPOINT") {
    const falloFinal = await ejecutarGatesFinales(
      deps,
      dirBatuta,
      runId,
      config,
      progreso,
    );
    if (falloFinal) return falloFinal;
    await deps.store.agregar(runId, {
      tipo: "revision_completada",
      payload: { omitida: true, motivo: "revisores automáticos no incluidos en el MVP" },
    });
    await deps.store.agregar(runId, {
      tipo: "pr_creada",
      payload: { omitida: true, motivo: "push automático desactivado en el MVP" },
    });
    const resumen = textoResumen(progreso, deps.reloj.ahoraIso());
    await deps.fs.escribirArchivo(rutaResumen(dirBatuta, runId), resumen);
    return null;
  }

  if (estado.estado === "REVIEW") {
    await deps.store.agregar(runId, {
      tipo: "pr_creada",
      payload: { omitida: true, motivo: "push automático desactivado en el MVP" },
    });
    return null;
  }

  if (estado.estado === "FINALIZE") {
    const resumen = textoResumen(progreso, deps.reloj.ahoraIso());
    await deps.fs.escribirArchivo(rutaResumen(dirBatuta, runId), resumen);
    await deps.store.agregar(runId, { tipo: "ejecucion_completada" });
    await deps.notificador.notificar({
      tipo: "ejecucion_terminada",
      runId,
      mensaje: `Ejecución ${runId} terminada en DONE`,
    });
    return { resultado: "terminada", runId };
  }

  if (estado.estado === "PLAN") {
    // Sin subtareas pendientes pero sin checkpoint: cerrar directo.
    const resumen = textoResumen(progreso, deps.reloj.ahoraIso());
    await deps.fs.escribirArchivo(rutaResumen(dirBatuta, runId), resumen);
    return null;
  }
  return null;
}
