import {
  resolverAislamientoGate,
  seleccionarGatesPorFase,
  type BatutaConfig,
} from "./config.js";
import {
  crearEjecutorParaGate,
  verificarYAsegurarDocker,
} from "./dockerRunner.js";
import { normalizarRutaDiff, type CambioArchivo } from "./diffPolicy.js";
import { crearPayloadGate, ejecutarGates, type ResultadoGate } from "./gatesRunner.js";
import { recortarInformeFallo } from "./informeFallo.js";
import { fallarEjecucion } from "./motorLimites.js";
import {
  construirCorreccionPendiente,
  hayRegresionHallazgos,
  sumarUsoHistorialRevision,
} from "./motorCorreccion.js";
import { ejecutarRevision } from "./motorRevision.js";
import {
  claveGatesFinales,
  contarHallazgosPorSeveridad,
  formatearSeccionRevision,
} from "./motorRevisionHelpers.js";
import { esRutaRelativaSegura, filtrarCambiosReales } from "./motorSoloLectura.js";
import { dirInformes, guardarProgreso, leerProgreso, rutaResumen } from "./motorRutas.js";
import { sanitizarSalidaPersistida } from "./salidaSegura.js";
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

  const usaDocker = gatesFinales.some(
    (g) => resolverAislamientoGate(g, config) === "docker",
  );
  if (usaDocker) {
    const checkDocker = await verificarYAsegurarDocker(
      config,
      deps.ejecutor,
      progreso.worktree.ruta,
    );
    if (!checkDocker.ok) {
      return fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `${checkDocker.motivo}\nCommits acumulados preservados en el worktree:\n${listarCommitsAcumulados(progreso)}`,
        undefined,
        { revertirWorktree: false },
      );
    }
  }

  const informe = await ejecutarGates(gatesFinales, progreso.worktree.ruta, {
    ejecutor: deps.ejecutor,
    ...(usaDocker
      ? {
          resolverEjecutor: (gate) =>
            crearEjecutorParaGate(
              config,
              gate,
              deps.ejecutor,
              progreso.worktree!.ruta,
            ),
        }
      : {}),
    entornoExtra: config.entorno_gates,
    politicaComandos: config.politica_comandos,
    alRegistrarComando: async (ev) => {
      await deps.store.agregar(runId, {
        tipo: "advertencia",
        paso: "FINAL",
        payload: {
          aviso: "politica_comandos_registrar",
          origen: "gate",
          nombre: ev.nombre,
          comando: sanitizarSalidaPersistida(ev.comando, { maxBytes: 500 }),
          riesgo: ev.riesgo,
          motivo: ev.motivo,
        },
      });
    },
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
  config?: BatutaConfig,
): string {
  const minutos =
    (Date.parse(ahoraIso) - Date.parse(progreso.inicioIso)) / 60000;
  const incluirRevision =
    config?.revision?.habilitada === true ||
    progreso.revision?.rondaCompletada === true;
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
    ...(incluirRevision
      ? [
          ...formatearSeccionRevision(
            progreso.revision,
            config?.revision?.habilitada === true,
            {
              historial: progreso.historialRevisiones,
              correcciones: progreso.correccionesEjecutadas,
            },
          ),
          ``,
        ]
      : []),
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
    const claveActual = progreso.worktree
      ? claveGatesFinales(progreso.worktree.ultimoCommit, config)
      : undefined;
    if (!claveActual || progreso.revision?.gatesFinalesClave !== claveActual) {
      const falloFinal = await ejecutarGatesFinales(
        deps,
        dirBatuta,
        runId,
        config,
        progreso,
      );
      if (falloFinal) return falloFinal;
      if (claveActual && progreso.worktree) {
        progreso.revision = progreso.revision ?? {
          ronda: 1,
          commitRevisado: progreso.worktree.ultimoCommit,
          rondaCompletada: false,
          resultados: [],
        };
        progreso.revision.gatesFinalesClave = claveActual;
        await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
      }
    }

    if (config.revision?.habilitada === true) {
      const revConfig = config.revision;
      const cerrarRevision = async (): Promise<ResultadoMotor | null> => {
        const final = progreso.revision!;
        const usoTotal = sumarUsoHistorialRevision(progreso.historialRevisiones, final);
        const conteos = contarHallazgosPorSeveridad(final.resultados);
        const resumen = textoResumen(progreso, deps.reloj.ahoraIso(), config);
        await deps.fs.escribirArchivo(rutaResumen(dirBatuta, runId), resumen);
        await deps.store.agregar(runId, {
          tipo: "revision_completada",
          payload: {
            omitida: false,
            ronda: final.ronda,
            veredicto: final.veredictoConsolidado,
            informe: final.informeRuta,
            conteos,
            ...(final.motivoDetencion ? { motivo_detencion: final.motivoDetencion } : {}),
            costo_usd: usoTotal.costoUsd,
            tokens_entrada: usoTotal.tokensEntrada,
            tokens_salida: usoTotal.tokensSalida,
            ...(usoTotal.modelo ? { modelo: usoTotal.modelo } : {}),
          },
        });
        const debeBloquear =
          final.veredictoConsolidado === "bloqueante" &&
          (revConfig.politica === "bloquear" ||
            (revConfig.politica === "corregir" && revConfig.al_agotar_rondas === "bloquear"));
        if (debeBloquear) {
          return fallarEjecucion(
            deps, dirBatuta, runId, progreso,
            `Revisión independiente bloqueante (${conteos.critica} crítica(s), ${conteos.alta} alta(s)). Revisa ${final.informeRuta ?? `reports/revision-ronda-${final.ronda}.json`}.`,
            undefined, { revertirWorktree: false },
          );
        }
        return null;
      };

      if (progreso.revision?.rondaCompletada === true && progreso.revision.motivoDetencion !== undefined) {
        return cerrarRevision();
      }

      const resRev = await ejecutarRevision(deps, dirBatuta, runId, config, progreso);
      if (resRev.resultado === "pausa") return resRev.retorno;
      let revisionActual = resRev.revision;
      progreso.revision = revisionActual;

      // Guarda anti-empeoramiento tras una corrección automática aplicada (Hito 12b).
      const historial = progreso.historialRevisiones ?? [];
      const previa = historial.length > 0 ? historial[historial.length - 1] : undefined;
      if (revConfig.politica === "corregir" && previa && revisionActual.ronda > previa.ronda && hayRegresionHallazgos(previa, revisionActual)) {
        const correcciones = progreso.correccionesEjecutadas ?? [];
        const ultimaCorr = correcciones.length > 0 ? correcciones[correcciones.length - 1] : undefined;
        const commitRollback = ultimaCorr?.commitPreFix ?? previa.commitRevisado;
        if (progreso.worktree) {
          await deps.git.volverACommit(progreso.worktree.ruta, commitRollback);
          progreso.worktree.ultimoCommit = commitRollback;
        }
        if (ultimaCorr) {
          ultimaCorr.estado = "revertida";
          ultimaCorr.motivo = "regresión en hallazgos critica/alta";
        }
        // Sustituye `previa` en historial por `revisionActual` para conservar tokens sin duplicar.
        progreso.historialRevisiones = [...historial.slice(0, -1), revisionActual];
        progreso.revision = {
          ...previa,
          gatesFinalesClave: claveGatesFinales(commitRollback, config),
          motivoDetencion: "regresion",
        };
        await deps.store.agregar(runId, {
          tipo: "advertencia",
          payload: {
            aviso: "correccion_revertida_por_regresion",
            ronda_revertida: revisionActual.ronda,
            commit_restaurado: commitRollback,
          },
        });
        await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
        return cerrarRevision();
      }

      if (revisionActual.veredictoConsolidado === "aprobado") {
        revisionActual.motivoDetencion = "aprobado";
        await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
        return cerrarRevision();
      }

      if (revConfig.politica === "corregir") {
        const conteos = contarHallazgosPorSeveridad(revisionActual.resultados);
        if (conteos.critica === 0 && conteos.alta === 0) {
          await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
          return cerrarRevision();
        }
        const intentadas = progreso.correccionesEjecutadas?.length ?? 0;
        if (intentadas >= revConfig.max_correcciones) {
          revisionActual.motivoDetencion = "max_correcciones";
          await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
          return cerrarRevision();
        }
        if (progreso.worktree) {
          const cambios = filtrarCambiosReales(
            await deps.git.listarCambios(progreso.worktree.ruta, { commitBase: progreso.worktree.commitBase }),
          );
          const rutasDiff = cambios
            .map((c) => c.ruta)
            .filter((r) => esRutaRelativaSegura(r))
            .map((r) => normalizarRutaDiff(r))
            .filter((r) => r !== progreso.specRepoPath);
          const pendiente = construirCorreccionPendiente({
            revision: revisionActual,
            numeroCorreccion: intentadas + 1,
            commitPreFix: progreso.worktree.ultimoCommit,
            rutasDelDiff: rutasDiff,
            rutasProhibidas: config.rutas_prohibidas,
          });
          if (pendiente) {
            progreso.historialRevisiones = [...historial, revisionActual];
            progreso.correccionPendiente = pendiente;
            progreso.correccionSubtarea = undefined;
            progreso.revision = {
              gatesFinalesClave: claveActual,
              ronda: revisionActual.ronda + 1,
              commitRevisado: "",
              rondaCompletada: false,
              resultados: [],
            };
            await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
            return null;
          }
          revisionActual.motivoDetencion = "sin_archivos_validos";
          progreso.correccionesEjecutadas = [
            ...(progreso.correccionesEjecutadas ?? []),
            {
              id: `REV-FIX-${intentadas + 1}`,
              rondaOrigen: revisionActual.ronda,
              commitPreFix: progreso.worktree.ultimoCommit,
              commitResultado: null,
              estado: "omitida",
              motivo: "sin archivos editables seguros",
            },
          ];
          await deps.store.agregar(runId, {
            tipo: "advertencia",
            payload: { aviso: "correccion_omitida_sin_archivos", ronda: revisionActual.ronda },
          });
          await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
          return cerrarRevision();
        }
      }

      revisionActual = progreso.revision;
      await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
      return cerrarRevision();
    }

    await deps.store.agregar(runId, {
      tipo: "revision_completada",
      payload: {
        omitida: true,
        motivo: "revisores automáticos deshabilitados en configuración",
      },
    });
    const resumen = textoResumen(progreso, deps.reloj.ahoraIso(), config);
    await deps.fs.escribirArchivo(rutaResumen(dirBatuta, runId), resumen);
    return null;
  }

  if (estado.estado === "REVIEW") {
    const debeBloquear =
      config.revision?.habilitada === true &&
      (config.revision.politica === "bloquear" ||
        (config.revision.politica === "corregir" &&
          config.revision.al_agotar_rondas === "bloquear")) &&
      progreso.revision?.rondaCompletada === true &&
      progreso.revision.veredictoConsolidado === "bloqueante";
    if (debeBloquear) {
      const conteos = contarHallazgosPorSeveridad(progreso.revision!.resultados);
      return fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Revisión independiente bloqueante (${conteos.critica} crítica(s), ${conteos.alta} alta(s)). Revisa ${progreso.revision!.informeRuta ?? `reports/revision-ronda-${progreso.revision!.ronda}.json`}.`,
        undefined,
        { revertirWorktree: false },
      );
    }
    await deps.store.agregar(runId, {
      tipo: "pr_creada",
      payload: { omitida: true, motivo: "push automático desactivado en el MVP" },
    });
    return null;
  }

  if (estado.estado === "FINALIZE") {
    const resumen = textoResumen(progreso, deps.reloj.ahoraIso(), config);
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
    const resumen = textoResumen(progreso, deps.reloj.ahoraIso(), config);
    await deps.fs.escribirArchivo(rutaResumen(dirBatuta, runId), resumen);
    return null;
  }
  return null;
}
