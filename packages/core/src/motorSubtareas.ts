import { dirname, join } from "node:path";
import { esWorktreeValido } from "./antigravityRunner.js";
import { resolverDirectorioWorktrees } from "./git.js";
import type { AgentRole } from "./agentContract.js";
import type { AgentInput } from "./agentContract.js";
import type { AgentCallContext } from "./agentRunner.js";
import { calcularCostoEstimado } from "./agentRunner.js";
import type { BatutaConfig } from "./config.js";
import { resolverAislamientoGate, seleccionarGatesPorFase } from "./config.js";
import {
  crearEjecutorParaGate,
  verificarYAsegurarDocker,
} from "./dockerRunner.js";
import type { CambioArchivo } from "./diffPolicy.js";
import { evaluarDiff, normalizarRutaDiff } from "./diffPolicy.js";
import type { ResultadoGate } from "./gatesRunner.js";
import { crearPayloadGate, ejecutarGates } from "./gatesRunner.js";
import {
  firmaFallo,
  recortarInformeFallo,
  type FalloEvaluacion,
} from "./informeFallo.js";
import { dirInformes, guardarProgreso, leerProgreso, leerReglasRepo, rutaPlan, rutaSpec } from "./motorRutas.js";
import { crearProgresoCorreccion } from "./motorCorreccion.js";
import { comprobarLimites, emitirAdvertenciaCostos, fallarEjecucion, registrarUso } from "./motorLimites.js";
import { construirPrompt, construirPromptCortoAgy } from "./motorPrompts.js";
import { escribirContextoEnWorktree } from "./motorContexto.js";
import type {
  DependenciasMotor,
  ProgresoMotor,
  ProgresoSubtarea,
  ResultadoMotor,
} from "./motorTipos.js";
import { parsePlan } from "./plan.js";
import type { Subtask } from "./plan.js";
import { dirRun } from "./runStore.js";
import { resolverDentro, sanitizarTaskIdParaArchivo } from "./rutasSeguras.js";
import { sanitizarSalidaPersistida } from "./salidaSegura.js";
import { seleccionarModelo } from "./seleccionModelo.js";
import { rutaEspera } from "./motorRutas.js";

/**
 * Rutas protegidas por defecto aplicadas siempre por el motor aunque
 * `config.rutas_prohibidas` esté vacía (ADR 024 / C-09).
 */
export const RUTAS_PROTEGIDAS_POR_DEFECTO: readonly string[] = [
  ".git*",
  ".github/",
  "batuta.yaml",
  ".env*",
];

export function decidirRolReintento(
  sub: ProgresoSubtarea,
  maxIntentos: number,
): AgentRole | null {
  if (sub.intentos >= maxIntentos) return null;
  const n = sub.firmas.length;
  if (n >= 2 && sub.firmas[n - 1] === sub.firmas[n - 2]) {
    return "debugger";
  }
  if (sub.intentos >= 2) return "debugger";
  return "software-engineer";
}

export interface OpcionesCorreccion {
  correccionId: string;
  rondaOrigen: number;
  commitPreFix: string;
  maxIntentos: number;
  maxContinuaciones: number;
}

async function cerrarCorreccionFallida(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  progreso: ProgresoMotor,
  correccion: OpcionesCorreccion,
  motivo: string,
): Promise<void> {
  if (progreso.worktree) {
    await deps.git.volverACommit(progreso.worktree.ruta, correccion.commitPreFix);
    progreso.worktree.ultimoCommit = correccion.commitPreFix;
  }
  progreso.correccionesEjecutadas = [
    ...(progreso.correccionesEjecutadas ?? []),
    {
      id: correccion.correccionId,
      rondaOrigen: correccion.rondaOrigen,
      commitPreFix: correccion.commitPreFix,
      commitResultado: null,
      estado: "fallida",
      motivo,
    },
  ];
  if (progreso.revision && !progreso.revision.rondaCompletada && progreso.historialRevisiones?.length) {
    const ultima = progreso.historialRevisiones.pop()!;
    progreso.revision = {
      ...ultima,
      motivoDetencion: "gates_fallidos",
    };
  } else if (progreso.revision) {
    progreso.revision.motivoDetencion = "gates_fallidos";
  }
  progreso.correccionPendiente = undefined;
  progreso.correccionSubtarea = undefined;
  const estActual = await deps.store.estado(runId);
  if (estActual.estado === "VERIFY") {
    await deps.store.agregar(runId, {
      tipo: "checkpoint_creado",
      paso: correccion.correccionId,
      payload: { commit: correccion.commitPreFix, revertida: true, motivo },
    });
  }
  await deps.store.agregar(runId, {
    tipo: "advertencia",
    paso: correccion.correccionId,
    payload: { aviso: "correccion_fallida", correccion_id: correccion.correccionId, motivo },
  });
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
}

/** Ejecuta la subtarea sintética `REV-FIX-<N>` guardada en `progreso.correccionPendiente`. */
export async function ejecutarCorreccion(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
): Promise<ResultadoMotor | null> {
  const progreso = await leerProgreso(deps.fs, dirBatuta, runId);
  const pendiente = progreso.correccionPendiente;
  if (!pendiente) return null;
  const planTexto = await deps.fs.leerArchivo(rutaPlan(dirBatuta, runId));
  const plan = parsePlan(JSON.parse(planTexto) as unknown);
  const spec = await deps.fs.leerArchivo(rutaSpec(dirBatuta, runId));
  const reglasRepo = await leerReglasRepo(deps.fs, dirBatuta, runId);
  const sub = progreso.correccionSubtarea ?? crearProgresoCorreccion(pendiente.subtarea.id);
  if (sub.informes.length === 0 && pendiente.feedback.trim().length > 0) {
    sub.informes.push(pendiente.feedback);
  }
  progreso.correccionSubtarea = sub;
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  return ejecutarBucleSubtarea(
    deps,
    dirBatuta,
    runId,
    config,
    progreso,
    plan,
    spec,
    reglasRepo,
    pendiente.subtarea,
    sub,
    {
      correccionId: pendiente.subtarea.id,
      rondaOrigen: pendiente.rondaOrigen,
      commitPreFix: pendiente.commitPreFix,
      maxIntentos: Math.min(config.limites.intentos_por_subtarea, 2),
      maxContinuaciones: Math.min(config.limites.continuaciones_por_subtarea, 1),
    },
  );
}

export async function ejecutarSubtarea(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  indice: number,
): Promise<ResultadoMotor | null> {
  const planTexto = await deps.fs.leerArchivo(rutaPlan(dirBatuta, runId));
  const plan = parsePlan(JSON.parse(planTexto) as unknown);
  const spec = await deps.fs.leerArchivo(rutaSpec(dirBatuta, runId));
  const reglasRepo = await leerReglasRepo(deps.fs, dirBatuta, runId);
  const progreso = await leerProgreso(deps.fs, dirBatuta, runId);
  const subtarea = plan.subtareas[indice];
  if (!subtarea) return null;
  const sub = progreso.subtareas[indice];
  if (!sub || sub.completada) {
    progreso.subtareaIndice = indice + 1;
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
    return null;
  }
  return ejecutarBucleSubtarea(
    deps,
    dirBatuta,
    runId,
    config,
    progreso,
    plan,
    spec,
    reglasRepo,
    subtarea,
    sub,
  );
}

async function ejecutarBucleSubtarea(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  progreso: ProgresoMotor,
  plan: ReturnType<typeof parsePlan>,
  spec: string,
  reglasRepo: string,
  subtarea: Subtask,
  sub: ProgresoSubtarea,
  correccion?: OpcionesCorreccion,
): Promise<ResultadoMotor | null> {
  if (!progreso.worktree) {
    throw new Error(`Sin worktree para ${runId}`);
  }

  const maxIntentos = correccion?.maxIntentos ?? config.limites.intentos_por_subtarea;
  const maxContinuaciones =
    correccion?.maxContinuaciones ?? config.limites.continuaciones_por_subtarea;
  let continuacionResumen: { resumen: string; notas: string } | null = null;

  for (;;) {
    const estado = await deps.store.estado(runId);
    const limite = comprobarLimites(
      config,
      progreso,
      progreso.inicioIso,
      deps.reloj.ahoraIso(),
    );
    if (limite) {
      return fallarEjecucion(deps, dirBatuta, runId, progreso, limite.motivo, limite.limite);
    }

    const esContinuacion = continuacionResumen !== null;
    let rol: AgentRole;
    if (esContinuacion) {
      rol = sub.rolesUsados[sub.rolesUsados.length - 1] ?? "software-engineer";
    } else if (sub.intentos === 0 && sub.rolesUsados.length > 0) {
      // Tras NEEDS_INPUT respondida: mismo rol, sin contar intento.
      rol = sub.rolesUsados[sub.rolesUsados.length - 1] ?? "software-engineer";
    } else if (sub.intentos === 0) {
      rol = "software-engineer";
    } else {
      const siguiente = decidirRolReintento(sub, maxIntentos);
      if (siguiente === null) {
        const motivo = `Subtarea ${subtarea.id} fallida tras ${sub.intentos} intentos`;
        if (correccion) {
          await cerrarCorreccionFallida(deps, dirBatuta, runId, progreso, correccion, motivo);
          return null;
        }
        return fallarEjecucion(deps, dirBatuta, runId, progreso, motivo);
      }
      rol = siguiente;
    }

    const intentoNumero = sub.intentos + 1;
    const decision = seleccionarModelo({
      rol,
      complejidad: subtarea.complejidad,
      intento: rol === "software-engineer" ? intentoNumero : 1,
      config,
    });
    const worktreeRuta = progreso.worktree?.ruta;
    if (!worktreeRuta) {
      throw new Error(`Sin worktree para ${runId}`);
    }

    const ultimoInforme =
      sub.informes.length > 0 ? sub.informes[sub.informes.length - 1]! : "";

    const capacidades = deps.runner.capacidades;
    const usaContextoEnArchivos = capacidades?.contextoEnArchivos === true;
    const limitePromptChars = capacidades?.limitePromptChars;
    // Raíz unificada con git.ts: mismo cálculo que crearWorktree.
    const raizWorktrees = resolverDirectorioWorktrees(
      dirname(dirBatuta),
      config.directorio_worktrees,
    );

    // Contexto en archivos solo si el runner lo declara (ADR 021 Dec. 6 / WP-18):
    // evita I/O inútil y archivos feedback/AGENTS obsoletos entre intentos.
    let contextoArchivos: {
      specRutaRel: string;
      planRutaRel: string;
      feedbackRutaRel?: string;
      reglasRepoRutaRel?: string;
      dirContexto: string;
    } | null = null;
    if (usaContextoEnArchivos) {
      // Validar antes de escribir (H-A2): no crear archivos fuera del worktree.
      if (!esWorktreeValido(worktreeRuta, raizWorktrees, deps.plataforma)) {
        throw new Error(
          `Seguridad: worktree no válido "${worktreeRuta}" para la raíz "${raizWorktrees}"`,
        );
      }
      contextoArchivos = await escribirContextoEnWorktree(
        deps.fs,
        worktreeRuta,
        {
          spec,
          plan,
          subtarea,
          reglasRepo,
          ultimoInforme,
          ultimaRespuesta: sub.ultimaRespuesta,
          continuacionResumen: continuacionResumen
            ? `${continuacionResumen.resumen}\n${continuacionResumen.notas}`
            : undefined,
        },
        deps.ejecutor,
      );
      // Limpiar archivos obsoletos del intento anterior si esta vez no tocan.
      if (!contextoArchivos.feedbackRutaRel) {
        try {
          await deps.fs.borrar(join(contextoArchivos.dirContexto, "feedback.md"));
        } catch {
          // Tolerar ENOENT: puede no existir.
        }
      }
      if (!contextoArchivos.reglasRepoRutaRel) {
        try {
          await deps.fs.borrar(join(contextoArchivos.dirContexto, "AGENTS.md"));
        } catch {
          // Tolerar ENOENT.
        }
      }
    }

    let prompt: string;
    if (usaContextoEnArchivos && contextoArchivos) {
      prompt = construirPromptCortoAgy(rol, subtarea, {
        specRel: contextoArchivos.specRutaRel,
        planRel: contextoArchivos.planRutaRel,
        feedbackRel: contextoArchivos.feedbackRutaRel,
        reglasRepoRel: contextoArchivos.reglasRepoRutaRel,
      });
    } else {
      prompt = await construirPrompt(
        rol,
        subtarea,
        spec,
        reglasRepo,
        ultimoInforme,
        sub.ultimaRespuesta,
        continuacionResumen ?? undefined,
      );
    }

    // Falla rápido sin reintentos si el prompt supera el límite declarado por el runner (M2).
    if (limitePromptChars !== undefined && prompt.length > limitePromptChars) {
      return fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Prompt demasiado largo para el runner (${prompt.length} > ${limitePromptChars}). Reduce archivos o títulos.`,
      );
    }

    const input: AgentInput = {
      task_id: subtarea.id,
      agent_role: rol,
      spec_path: "spec.md",
      allowed_files: subtarea.archivos,
      budget_limit_usd: config.limites.usd_por_agente,
      max_steps: config.limites.pasos_por_agente,
    };

    const timeoutMs =
      capacidades?.usaTimeoutRunner === true &&
      config.runner?.timeout_seg !== undefined
        ? config.runner.timeout_seg * 1000
        : config.limites.timeout_comando_seg * 1000;
    const contexto: AgentCallContext = {
      directorioTrabajo: worktreeRuta,
      rol,
      modelo: decision.modelo,
      aliasModelo: decision.alias,
      limites: {
        budgetLimitUsd: config.limites.usd_por_agente,
        maxSteps: config.limites.pasos_por_agente,
        timeoutMs,
      },
      permisos: { soloLectura: false, comandosPermitidos: [] },
      entorno: {},
      prompt,
      runId,
      directorioLogs: join(dirRun(dirBatuta, runId), "logs"),
      raizWorktrees,
    };

    if (estado.estado !== "IMPLEMENT") {
      await deps.store.agregar(runId, {
        tipo: "subtarea_iniciada",
        paso: subtarea.id,
        agente: rol,
        payload: { intento: intentoNumero, modelo: decision.modelo, alias: decision.alias },
      });
    }

    // La llamada puede lanzar (interrupción simulada): no cuenta como intento.
    const resultado = await deps.runner.ejecutar(input, contexto);
    // Pausa por cuota antes de registrar uso: la llamada no se ejecutó (0 tokens),
    // no debe ensuciar modelos/roles ni emitir advertencia de costos.
    if (
      !resultado.exito &&
      (resultado.motivoFallo === "cuota_agotada" ||
        resultado.motivoFallo === "cuota_no_disponible")
    ) {
      const esNoDisponible = resultado.motivoFallo === "cuota_no_disponible";
      const resetTime = resultado.resetTime ?? null;
      const bucketIds = resultado.bucketsBajoUmbral ?? [];
      progreso.pausaCuota = { resetTime, bucketIds, modelo: decision.modelo, retomarEn: "IMPLEMENT" };
      await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
      await deps.store.agregar(runId, {
        tipo: "ejecucion_pausada_por_cuota",
        payload: {
          reset_time: resetTime,
          buckets_bajo_umbral: bucketIds,
          modelo: decision.modelo,
          retomar_en: "IMPLEMENT",
          ...(esNoDisponible ? { motivo: "cuota_no_disponible" } : {}),
        },
      });
      await deps.store.agregar(runId, {
        tipo: "advertencia",
        paso: subtarea.id,
        payload: {
          aviso: esNoDisponible ? "cuota_no_disponible" : "pausa_cuota",
          modelo: decision.modelo,
          reset_time: resetTime,
          buckets_bajo_umbral: bucketIds,
        },
      });
      const mensaje = esNoDisponible
        ? `No se pudo consultar la cuota (/usage) para ${decision.modelo}. Ejecución pausada sin contar intento. Reanuda con: batuta resume ${runId}`
        : `Cuota agotada para ${decision.modelo} (${bucketIds.join(", ")}). Reanuda con: batuta resume ${runId}${resetTime ? ` (reset: ${resetTime})` : ""}`;
      await deps.notificador.notificar({
        tipo: "pausa_cuota",
        runId,
        mensaje,
      });
      return {
        resultado: "pausa-cuota",
        runId,
        resetTime,
        bucketIds,
      };
    }
    const tokens = resultado.uso.tokensEntrada + resultado.uso.tokensSalida;
    const precios = config.alias_modelos[decision.alias];
    const costo = calcularCostoEstimado(
      { entrada: resultado.uso.tokensEntrada, salida: resultado.uso.tokensSalida },
      precios ? { entrada: precios.entrada, salida: precios.salida } : undefined,
    );
    registrarUso(
      progreso,
      sub,
      rol,
      tokens,
      costo.desconocido ? null : costo.montoUsd,
    );
    sub.modelosUsados.push(decision.modelo);
    sub.rolesUsados.push(rol);
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
    if (costo.desconocido) {
      await emitirAdvertenciaCostos(deps, dirBatuta, runId, progreso);
    }
    // Límite en dólares por llamada cuando hay precios (CA-11).
    if (
      !costo.desconocido &&
      costo.montoUsd !== null &&
      costo.montoUsd > config.limites.usd_por_agente
    ) {
      const motivo =
        `Límite de dólares superado en ${subtarea.id} ` +
        `(${costo.montoUsd} > ${config.limites.usd_por_agente})`;
      return fallarEjecucion(deps, dirBatuta, runId, progreso, motivo, "usd_por_agente");
    }
    const limiteTrasUso = comprobarLimites(
      config,
      progreso,
      progreso.inicioIso,
      deps.reloj.ahoraIso(),
    );
    if (limiteTrasUso) {
      return fallarEjecucion(deps, dirBatuta, runId, progreso, limiteTrasUso.motivo, limiteTrasUso.limite);
    }

    const costoUsdEfectivo = costo.desconocido ? 0 : (costo.montoUsd ?? 0);
    const usoEvento = {
      tokens_entrada: resultado.uso.tokensEntrada,
      tokens_salida: resultado.uso.tokensSalida,
      ...(resultado.uso.turnos !== undefined ? { turnos: resultado.uso.turnos } : {}),
    };

    if (!resultado.exito || !resultado.output) {
      const fallo: FalloEvaluacion = {
        tipo: "agente",
        motivo: resultado.motivoFallo ?? "error_proceso",
        detalle: `Modelo ${decision.modelo}, intento ${intentoNumero}`,
      };
      const salida = await registrarFalloIntento(
        deps,
        dirBatuta,
        runId,
        config,
        progreso,
        sub,
        fallo,
        true,
        {
          modelo: decision.modelo,
          costoUsd: costoUsdEfectivo,
          yaEnVerify: false,
          uso: resultado.uso,
          correccion,
        },
      );
      if (salida === "correccion-fallida") return null;
      if (salida) return salida;
      continuacionResumen = null;
      continue;
    }

    const output = resultado.output;
    if (output.status === "NEEDS_INPUT") {
      if (progreso.preguntasUsadas >= config.limites.preguntas_bloqueantes) {
        const motivo = `Máximo de preguntas bloqueantes superado (${config.limites.preguntas_bloqueantes})`;
        return fallarEjecucion(deps, dirBatuta, runId, progreso, motivo);
      }
      const pregunta =
        output.blocking_question.trim().length > 0
          ? output.blocking_question
          : "El agente necesita una respuesta para continuar.";
      progreso.preguntasUsadas += 1;
      progreso.esperaEntrada = {
        pregunta,
        subtareaId: subtarea.id,
        ...(correccion ? { correccionId: correccion.correccionId } : {}),
      };
      await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
      await deps.store.agregar(runId, {
        tipo: "entrada_requerida",
        paso: subtarea.id,
        agente: rol,
        payload: {
          pregunta,
          costo_usd: costoUsdEfectivo,
          modelo: decision.modelo,
          ...usoEvento,
        },
      });
      await deps.fs.escribirArchivo(
        rutaEspera(dirBatuta, runId),
        `# Espera de respuesta\n\nEjecución: ${runId}\nSubtarea: ${subtarea.id}\n\n## Pregunta\n${pregunta}\n`,
      );
      await deps.notificador.notificar({
        tipo: "espera_de_respuesta",
        runId,
        mensaje: pregunta,
      });
      return { resultado: "pausa-entrada", runId, pregunta };
    }

    if (output.status === "NEEDS_CONTINUATION") {
      if (sub.continuaciones >= maxContinuaciones) {
        const fallo: FalloEvaluacion = {
          tipo: "agente",
          motivo: "continuaciones_agotadas",
          detalle: `Máximo de continuaciones (${maxContinuaciones}) superado`,
        };
        const salida = await registrarFalloIntento(
          deps,
          dirBatuta,
          runId,
          config,
          progreso,
          sub,
          fallo,
          true,
          {
            modelo: decision.modelo,
            costoUsd: costoUsdEfectivo,
            yaEnVerify: false,
            uso: resultado.uso,
            correccion,
          },
        );
        if (salida === "correccion-fallida") return null;
        if (salida) return salida;
        continuacionResumen = null;
        continue;
      }
      sub.continuaciones += 1;
      await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
      await deps.store.agregar(runId, {
        tipo: "contexto_resumido",
        paso: subtarea.id,
        agente: rol,
        payload: {
          resumen: output.summary,
          continuation_notes: output.continuation_notes,
          continuacion: sub.continuaciones,
          costo_usd: costoUsdEfectivo,
          modelo: decision.modelo,
          ...usoEvento,
        },
      });
      continuacionResumen = {
        resumen: output.summary,
        notas: output.continuation_notes,
      };
      continue;
    }

    if (output.status === "FAILED") {
      const fallo: FalloEvaluacion = {
        tipo: "agente",
        motivo: "agente_failed",
        detalle: output.summary,
      };
      const salida = await registrarFalloIntento(
        deps,
        dirBatuta,
        runId,
        config,
        progreso,
        sub,
        fallo,
        true,
        {
          modelo: decision.modelo,
          costoUsd: costoUsdEfectivo,
          yaEnVerify: false,
          uso: resultado.uso,
          correccion,
        },
      );
      if (salida === "correccion-fallida") return null;
      if (salida) return salida;
      continuacionResumen = null;
      continue;
    }

    // SUCCESS: evaluar (primero diff por barata, luego gates).
    continuacionResumen = null;
    sub.ultimaRespuesta = undefined;
    const evaluacion = await evaluarExito(
      deps,
      dirBatuta,
      runId,
      config,
      progreso,
      sub,
      subtarea,
      decision.modelo,
      costoUsdEfectivo,
      resultado.uso,
      correccion,
    );
    if (evaluacion === "completada" || evaluacion === "correccion-fallida") {
      return null;
    }
    if (evaluacion !== null) return evaluacion;
  }
}

export async function registrarFalloIntento(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  progreso: ProgresoMotor,
  sub: ProgresoSubtarea,
  fallo: FalloEvaluacion,
  resetWorktree: boolean,
  evento: {
    modelo: string;
    costoUsd: number;
    yaEnVerify: boolean;
    uso?: { tokensEntrada: number; tokensSalida: number; turnos?: number };
    correccion?: OpcionesCorreccion;
  },
): Promise<ResultadoMotor | "correccion-fallida" | null> {
  const informe = recortarInformeFallo(fallo);
  const firma = firmaFallo(fallo);
  if (!evento.yaEnVerify) {
    await deps.store.agregar(runId, {
      tipo: "agente_completado",
      paso: sub.id,
      payload: {
        costo_usd: evento.costoUsd,
        modelo: evento.modelo,
        ...(evento.uso
          ? {
              tokens_entrada: evento.uso.tokensEntrada,
              tokens_salida: evento.uso.tokensSalida,
              ...(evento.uso.turnos !== undefined ? { turnos: evento.uso.turnos } : {}),
            }
          : {}),
      },
    });
  }
  sub.intentos += 1;
  sub.firmas.push(firma);
  sub.informes.push(informe);
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  if (resetWorktree && progreso.worktree) {
    await deps.git.volverACommit(
      progreso.worktree.ruta,
      progreso.worktree.ultimoCommit,
    );
  }
  const maxIntentos = evento.correccion?.maxIntentos ?? config.limites.intentos_por_subtarea;
  const siguiente = decidirRolReintento(sub, maxIntentos);
  if (siguiente === null) {
    const motivo = `Subtarea ${sub.id} fallida tras ${sub.intentos} intentos: ${informe}`;
    if (evento.correccion) {
      await cerrarCorreccionFallida(deps, dirBatuta, runId, progreso, evento.correccion, motivo);
      return "correccion-fallida";
    }
    return fallarEjecucion(deps, dirBatuta, runId, progreso, motivo);
  }
  if (siguiente === "debugger") {
    await deps.store.agregar(runId, {
      tipo: "depuracion_iniciada",
      paso: sub.id,
      agente: "debugger",
      payload: { intento: sub.intentos + 1, firma },
    });
  } else {
    await deps.store.agregar(runId, {
      tipo: "reintento_programado",
      paso: sub.id,
      payload: { intento: sub.intentos + 1, firma },
    });
  }
  return null;
}

export async function evaluarExito(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  progreso: ProgresoMotor,
  sub: ProgresoSubtarea,
  subtarea: Subtask,
  modelo: string,
  costoUsd: number,
  uso?: { tokensEntrada: number; tokensSalida: number; turnos?: number },
  correccion?: OpcionesCorreccion,
): Promise<ResultadoMotor | "completada" | "correccion-fallida" | null> {
  if (!progreso.worktree) throw new Error(`Sin worktree para ${runId}`);
  await deps.store.agregar(runId, {
    tipo: "agente_completado",
    paso: subtarea.id,
    payload: {
      costo_usd: costoUsd,
      modelo,
      ...(uso
        ? {
            tokens_entrada: uso.tokensEntrada,
            tokens_salida: uso.tokensSalida,
            ...(uso.turnos !== undefined ? { turnos: uso.turnos } : {}),
          }
        : {}),
    },
  });
  let cambios: CambioArchivo[];
  try {
    cambios = await deps.git.listarCambios(
      progreso.worktree.ruta,
      { commitBase: progreso.worktree.ultimoCommit },
    );
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    return fallarEjecucion(
      deps,
      dirBatuta,
      runId,
      progreso,
      `Error de Git al evaluar cambios: ${detalle}`,
    );
  }
  const cambiosReales = cambios.filter((c) => {
    const norm = normalizarRutaDiff(c.ruta);
    return norm !== ".batuta/contexto" && !norm.startsWith(".batuta/contexto/");
  });
  if (cambiosReales.length === 0) {
    const fallo: FalloEvaluacion = {
      tipo: "agente",
      motivo: "sin_cambios",
      detalle: "El agente reportó SUCCESS pero el worktree no tiene cambios",
    };
    return registrarFalloIntento(
      deps,
      dirBatuta,
      runId,
      config,
      progreso,
      sub,
      fallo,
      true,
      { modelo, costoUsd, yaEnVerify: true, correccion },
    );
  }

  const rutasProhibidas = Array.from(
    new Set([...RUTAS_PROTEGIDAS_POR_DEFECTO, ...config.rutas_prohibidas]),
  );
  const politicaDiff = {
    rutasProhibidas,
    archivosPermitidos: subtarea.archivos,
    maxLineasDiff: config.limites.lineas_de_diff_max,
    detectarSecretos: true,
    plataforma: deps.plataforma ?? process.platform,
  };
  const violaciones = evaluarDiff(cambios, politicaDiff);
  if (violaciones.length > 0) {
    await deps.store.agregar(runId, {
      tipo: "gate_ejecutado",
      paso: subtarea.id,
      payload: {
        nombre: "politica-diff",
        comando: "politica-diff",
        resultado: "falla",
        codigo_salida: null,
        duracion_ms: 0,
        timeout_vencido: false,
        violaciones: violaciones.map((v) => v.mensaje),
      },
    });
    const fallo: FalloEvaluacion = { tipo: "diff", violaciones };
    return registrarFalloIntento(
      deps,
      dirBatuta,
      runId,
      config,
      progreso,
      sub,
      fallo,
      true,
      { modelo, costoUsd, yaEnVerify: true, correccion },
    );
  }
  await deps.store.agregar(runId, {
    tipo: "gate_ejecutado",
    paso: subtarea.id,
    payload: {
      nombre: "politica-diff",
      comando: "politica-diff",
      resultado: "pasa",
      codigo_salida: 0,
      duracion_ms: 0,
      timeout_vencido: false,
    },
  });

  const gatesSubtarea = seleccionarGatesPorFase(config.gates, "subtarea");
  if (gatesSubtarea.length > 0) {
    const usaDocker = gatesSubtarea.some(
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
          checkDocker.motivo,
        );
      }
    }
    const informe = await ejecutarGates(gatesSubtarea, progreso.worktree.ruta, {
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
          paso: subtarea.id,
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
    const nombreInforme = `gates-${sanitizarTaskIdParaArchivo(subtarea.id)}-intento-${sub.intentos + 1}.json`;
    await deps.fs.escribirArchivo(
      resolverDentro(carpetaInformes, nombreInforme),
      JSON.stringify(informe, null, 2),
    );
    for (const gate of informe.gates) {
      await deps.store.agregar(runId, {
        tipo: "gate_ejecutado",
        paso: subtarea.id,
        payload: crearPayloadGate(
          gate,
          informe.gates_omitidos,
        ) as unknown as Record<string, unknown>,
      });
    }
    const fallido = informe.gates.find((g: ResultadoGate) => g.resultado === "falla");
    if (fallido) {
      sub.gatesFallidos.push(fallido.nombre);
      const idx = progreso.gatesFallidosGlobal.indexOf(fallido.nombre);
      if (idx === -1) progreso.gatesFallidosGlobal.push(fallido.nombre);
      await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
      const fallo: FalloEvaluacion = { tipo: "gate", gate: fallido };
      // En fallo de gates se conserva el worktree para corrección incremental.
      return registrarFalloIntento(
        deps,
        dirBatuta,
        runId,
        config,
        progreso,
        sub,
        fallo,
        false,
        { modelo, costoUsd, yaEnVerify: true, correccion },
      );
    }

    // Revalidar el diff tras ejecutar los gates (WP-09 / C-08 / ADR 024).
    let cambiosPostGates: CambioArchivo[];
    try {
      cambiosPostGates = await deps.git.listarCambios(
        progreso.worktree.ruta,
        { commitBase: progreso.worktree.ultimoCommit },
      );
    } catch (error) {
      const detalle = error instanceof Error ? error.message : String(error);
      return fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Error de Git al revalidar cambios tras gates: ${detalle}`,
      );
    }
    const cambiosRealesPost = cambiosPostGates.filter((c) => {
      const norm = normalizarRutaDiff(c.ruta);
      return norm !== ".batuta/contexto" && !norm.startsWith(".batuta/contexto/");
    });
    if (cambiosRealesPost.length === 0) {
      const fallo: FalloEvaluacion = {
        tipo: "agente",
        motivo: "sin_cambios",
        detalle: "Tras ejecutar los gates no quedan cambios en el worktree",
      };
      return registrarFalloIntento(
        deps,
        dirBatuta,
        runId,
        config,
        progreso,
        sub,
        fallo,
        true,
        { modelo, costoUsd, yaEnVerify: true, correccion },
      );
    }
    const violacionesPost = evaluarDiff(cambiosPostGates, politicaDiff);
    if (violacionesPost.length > 0) {
      await deps.store.agregar(runId, {
        tipo: "gate_ejecutado",
        paso: subtarea.id,
        payload: {
          nombre: "politica-diff-post-gates",
          comando: "politica-diff-post-gates",
          resultado: "falla",
          codigo_salida: null,
          duracion_ms: 0,
          timeout_vencido: false,
          violaciones: violacionesPost.map((v) => v.mensaje),
        },
      });
      const fallo: FalloEvaluacion = { tipo: "diff", violaciones: violacionesPost };
      return registrarFalloIntento(
        deps,
        dirBatuta,
        runId,
        config,
        progreso,
        sub,
        fallo,
        true,
        { modelo, costoUsd, yaEnVerify: true, correccion },
      );
    }
    await deps.store.agregar(runId, {
      tipo: "gate_ejecutado",
      paso: subtarea.id,
      payload: {
        nombre: "politica-diff-post-gates",
        comando: "politica-diff-post-gates",
        resultado: "pasa",
        codigo_salida: 0,
        duracion_ms: 0,
        timeout_vencido: false,
      },
    });
  }

  const mensaje = `feat(${subtarea.id}): ${subtarea.titulo}`;
  const resCommit = await deps.git.confirmarSubtarea(
    progreso.worktree.ruta,
    mensaje,
  );
  if (!resCommit.creado || !resCommit.hash) {
    const fallo: FalloEvaluacion = {
      tipo: "agente",
      motivo: "sin_cambios",
      detalle:
        "El agente reportó SUCCESS pero no se creó ningún commit en el worktree",
    };
    return registrarFalloIntento(
      deps,
      dirBatuta,
      runId,
      config,
      progreso,
      sub,
      fallo,
      true,
      { modelo, costoUsd, yaEnVerify: true, correccion },
    );
  }
  const hash = resCommit.hash;
  await deps.store.agregar(runId, {
    tipo: "checkpoint_creado",
    paso: subtarea.id,
    payload: { commit: hash },
  });
  await deps.store.checkpoint(runId, hash);
  sub.completada = true;
  sub.commit = hash;
  progreso.worktree.ultimoCommit = hash;
  if (correccion) {
    progreso.correccionesEjecutadas = [
      ...(progreso.correccionesEjecutadas ?? []),
      {
        id: correccion.correccionId,
        rondaOrigen: correccion.rondaOrigen,
        commitPreFix: correccion.commitPreFix,
        commitResultado: hash,
        estado: "aplicada",
      },
    ];
    progreso.correccionPendiente = undefined;
    progreso.correccionSubtarea = undefined;
  } else {
    progreso.subtareaIndice += 1;
  }
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  return "completada";
}
