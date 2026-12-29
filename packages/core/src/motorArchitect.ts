import { dirname, join } from "node:path";
import {
  parseArchitectPlanOutput,
  parseArchitectSpecOutput,
  type AgentInput,
  type ArchitectPlanOutput,
  type ArchitectSpecOutput,
  type TipoEsquemaSalida,
} from "./agentContract.js";
import { calcularCostoEstimado } from "./agentRunner.js";
import { esWorktreeValido } from "./antigravityRunner.js";
import type { BatutaConfig } from "./config.js";
import { normalizarRutaDiff, type CambioArchivo } from "./diffPolicy.js";
import { resolverDirectorioWorktrees } from "./git.js";
import { escribirContextoArchitectEnWorktree } from "./motorContexto.js";
import {
  comprobarLimites,
  emitirAdvertenciaCostos,
  fallarEjecucion,
  registrarUso,
} from "./motorLimites.js";
import {
  construirPromptArchitect,
  construirPromptCortoArchitectAgy,
} from "./motorPrompts.js";
import {
  guardarProgreso,
  leerProgreso,
  leerReglasRepo,
  rutaBrief,
  rutaEspera,
  rutaPlan,
  rutaSpec,
} from "./motorRutas.js";
import {
  hashContenido,
  type DependenciasMotor,
  type ProgresoMotor,
  type ResultadoMotor,
} from "./motorTipos.js";
import { detectarPlanSobreparticionado, parsePlan } from "./plan.js";
import { dirRun } from "./runStore.js";
import { seleccionarModelo } from "./seleccionModelo.js";

function filtrarCambiosReales(cambios: readonly CambioArchivo[]): CambioArchivo[] {
  return cambios.filter((c) => {
    const norm = normalizarRutaDiff(c.ruta);
    return norm !== ".batuta/contexto" && !norm.startsWith(".batuta/contexto/");
  });
}

function huellaCambios(cambios: readonly CambioArchivo[]): string {
  return JSON.stringify(
    cambios
      .map((c) => ({
        ruta: normalizarRutaDiff(c.ruta),
        a: c.lineasAnadidas,
        e: c.lineasEliminadas,
        t: c.lineasAnadidasTexto ?? [],
      }))
      .sort((x, y) => x.ruta.localeCompare(y.ruta)),
  );
}

type MetaUsoArchitect = {
  costoUsd: number;
  modelo: string;
  tokensEntrada: number;
  tokensSalida: number;
  turnos?: number;
};

type ResultadoLlamadaArchitect =
  | { tipo: "pausa"; resultado: ResultadoMotor }
  | { tipo: "salida_invalida"; error: string }
  | { tipo: "ok"; structuredOutput: unknown; usoMeta: MetaUsoArchitect };

async function invocarArchitect(params: {
  deps: DependenciasMotor;
  dirBatuta: string;
  runId: string;
  config: BatutaConfig;
  progreso: ProgresoMotor;
  fase: "spec" | "plan";
  brief: string;
  spec?: string;
  feedback?: string;
}): Promise<ResultadoLlamadaArchitect> {
  const { deps, dirBatuta, runId, config, progreso, fase, brief, spec, feedback } =
    params;
  if (!progreso.worktree) {
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Sin worktree para ejecutar architect en ${runId}`,
      ),
    };
  }
  const limitePrevio = comprobarLimites(
    config,
    progreso,
    progreso.inicioIso,
    deps.reloj.ahoraIso(),
  );
  if (limitePrevio) {
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        limitePrevio.motivo,
        limitePrevio.limite,
      ),
    };
  }

  const retomarEn = fase === "spec" ? "INTAKE" : "SPEC";
  const decision = seleccionarModelo({ rol: "architect", intento: 1, config });
  const capacidades = deps.runner.capacidades;
  const usaContextoEnArchivos = capacidades?.contextoEnArchivos === true;
  const limitePromptChars = capacidades?.limitePromptChars;
  const reglasRepo = await leerReglasRepo(deps.fs, dirBatuta, runId);
  const worktreeRuta = progreso.worktree.ruta;
  const raizWorktrees = resolverDirectorioWorktrees(
    dirname(dirBatuta),
    config.directorio_worktrees,
  );
  const respuestaUsuario = progreso.ultimaRespuestaArchitect;

  let prompt: string;
  if (usaContextoEnArchivos) {
    if (!esWorktreeValido(worktreeRuta, raizWorktrees, deps.plataforma)) {
      return {
        tipo: "pausa",
        resultado: await fallarEjecucion(
          deps,
          dirBatuta,
          runId,
          progreso,
          `Seguridad: worktree no válido "${worktreeRuta}" para la raíz "${raizWorktrees}"`,
        ),
      };
    }
    const ctx = await escribirContextoArchitectEnWorktree(
      deps.fs,
      worktreeRuta,
      { brief, spec, reglasRepo, feedback, respuestaUsuario },
      deps.ejecutor,
    );
    prompt = construirPromptCortoArchitectAgy(fase, {
      briefRel: ctx.briefRutaRel,
      specRel: ctx.specRutaRel,
      feedbackRel: ctx.feedbackRutaRel,
      reglasRepoRel: ctx.reglasRepoRutaRel,
    });
  } else {
    prompt = await construirPromptArchitect(fase, {
      brief,
      spec,
      reglasRepo,
      feedback,
      respuestaUsuario,
    });
  }
  if (limitePromptChars !== undefined && prompt.length > limitePromptChars) {
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Prompt de architect demasiado largo para el runner (${prompt.length} > ${limitePromptChars})`,
      ),
    };
  }

  let cambiosAntes: CambioArchivo[];
  try {
    cambiosAntes = filtrarCambiosReales(
      await deps.git.listarCambios(worktreeRuta, {
        commitBase: progreso.worktree.ultimoCommit,
      }),
    );
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Error de Git antes de architect (${fase}): ${detalle}`,
      ),
    };
  }

  const tipoEsquemaSalida: TipoEsquemaSalida =
    fase === "spec" ? "architect_spec" : "architect_plan";
  const input: AgentInput = {
    task_id: fase === "spec" ? "ARCH-SPEC" : "ARCH-PLAN",
    agent_role: "architect",
    spec_path: fase === "spec" ? rutaBrief(dirBatuta, runId) : rutaSpec(dirBatuta, runId),
    allowed_files: [],
    budget_limit_usd: config.limites.usd_por_agente,
    max_steps: config.limites.pasos_por_agente,
  };
  const timeoutMs =
    capacidades?.usaTimeoutRunner === true &&
    config.runner?.timeout_seg !== undefined
      ? config.runner.timeout_seg * 1000
      : config.limites.timeout_comando_seg * 1000;

  const resultado = await deps.runner.ejecutar(input, {
    directorioTrabajo: worktreeRuta,
    rol: "architect",
    modelo: decision.modelo,
    aliasModelo: decision.alias,
    limites: {
      budgetLimitUsd: config.limites.usd_por_agente,
      maxSteps: config.limites.pasos_por_agente,
      timeoutMs,
    },
    permisos: { soloLectura: true, comandosPermitidos: [] },
    entorno: {},
    prompt,
    runId,
    directorioLogs: join(dirRun(dirBatuta, runId), "logs"),
    raizWorktrees,
    tipoEsquemaSalida,
  });

  // Guardia de solo lectura real: architect no puede modificar el worktree.
  let cambiosDespues: CambioArchivo[];
  try {
    cambiosDespues = filtrarCambiosReales(
      await deps.git.listarCambios(worktreeRuta, {
        commitBase: progreso.worktree.ultimoCommit,
      }),
    );
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Error de Git tras architect (${fase}): ${detalle}`,
      ),
    };
  }
  if (huellaCambios(cambiosAntes) !== huellaCambios(cambiosDespues)) {
    await deps.git.volverACommit(worktreeRuta, progreso.worktree.ultimoCommit);
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Seguridad: el agente architect (solo lectura) modificó archivos del worktree en fase ${fase}. Se revirtió el worktree.`,
      ),
    };
  }

  // Pausa por cuota sin ensuciar contabilidad de uso.
  if (
    !resultado.exito &&
    (resultado.motivoFallo === "cuota_agotada" ||
      resultado.motivoFallo === "cuota_no_disponible")
  ) {
    const esNoDisponible = resultado.motivoFallo === "cuota_no_disponible";
    const resetTime = resultado.resetTime ?? null;
    const bucketIds = resultado.bucketsBajoUmbral ?? [];
    progreso.pausaCuota = {
      resetTime,
      bucketIds,
      modelo: decision.modelo,
      retomarEn,
    };
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
    await deps.store.agregar(runId, {
      tipo: "ejecucion_pausada_por_cuota",
      paso: input.task_id,
      agente: "architect",
      payload: {
        reset_time: resetTime,
        buckets_bajo_umbral: bucketIds,
        modelo: decision.modelo,
        retomar_en: retomarEn,
        ...(esNoDisponible ? { motivo: "cuota_no_disponible" } : {}),
      },
    });
    const mensaje = esNoDisponible
      ? `Ejecución ${runId} pausada en architect (${fase}) porque no se pudo consultar la cuota (/usage). Reanuda con: batuta resume ${runId}`
      : `Ejecución ${runId} pausada por cuota en architect (${fase}). Reinicio estimado: ${resetTime ?? "desconocido"}. Reanuda con: batuta resume ${runId}`;
    await deps.store.agregar(runId, {
      tipo: "advertencia",
      paso: input.task_id,
      payload: {
        aviso: esNoDisponible ? "cuota_no_disponible" : "pausa_cuota",
        mensaje,
        reset_time: resetTime,
        buckets: bucketIds,
      },
    });
    await deps.notificador.notificar({ tipo: "pausa_cuota", runId, mensaje });
    return {
      tipo: "pausa",
      resultado: { resultado: "pausa-cuota", runId, resetTime, bucketIds },
    };
  }

  const tokens = resultado.uso.tokensEntrada + resultado.uso.tokensSalida;
  const precios = config.alias_modelos[decision.alias];
  const costo = calcularCostoEstimado(
    { entrada: resultado.uso.tokensEntrada, salida: resultado.uso.tokensSalida },
    precios ? { entrada: precios.entrada, salida: precios.salida } : undefined,
  );
  const cubeta = {
    id: input.task_id,
    intentos: 0,
    firmas: [],
    informes: [],
    continuaciones: 0,
    modelosUsados: [],
    rolesUsados: [],
    gatesFallidos: [],
    tokens: 0,
    usd: 0,
    completada: false,
    commit: null,
  };
  registrarUso(progreso, cubeta, "architect", tokens, costo.desconocido ? null : costo.montoUsd);
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  if (costo.desconocido) {
    await emitirAdvertenciaCostos(deps, dirBatuta, runId, progreso);
  }
  if (!costo.desconocido && costo.montoUsd !== null && costo.montoUsd > config.limites.usd_por_agente) {
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Límite de dólares superado en architect (${fase})`,
        "usd_por_agente",
      ),
    };
  }
  const limitePost = comprobarLimites(config, progreso, progreso.inicioIso, deps.reloj.ahoraIso());
  if (limitePost) {
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        limitePost.motivo,
        limitePost.limite,
      ),
    };
  }

  if (!resultado.exito) {
    if (resultado.motivoFallo === "salida_invalida") {
      return {
        tipo: "salida_invalida",
        error: resultado.errorValidacion ?? "Salida de architect inválida",
      };
    }
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Fallo de architect (${fase}): ${resultado.motivoFallo ?? "error_proceso"}`,
      ),
    };
  }

  return {
    tipo: "ok",
    structuredOutput: resultado.structuredOutput,
    usoMeta: {
      costoUsd: costo.desconocido ? 0 : (costo.montoUsd ?? 0),
      modelo: decision.modelo,
      tokensEntrada: resultado.uso.tokensEntrada,
      tokensSalida: resultado.uso.tokensSalida,
      turnos: resultado.uso.turnos,
    },
  };
}

async function pedirEntradaArchitect(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  progreso: ProgresoMotor,
  fase: "spec" | "plan",
  preguntaCruda: string,
  usoMeta?: MetaUsoArchitect,
): Promise<ResultadoMotor> {
  if (progreso.preguntasUsadas >= config.limites.preguntas_bloqueantes) {
    return fallarEjecucion(
      deps,
      dirBatuta,
      runId,
      progreso,
      `Máximo de preguntas bloqueantes superado (${config.limites.preguntas_bloqueantes})`,
    );
  }
  const pregunta =
    preguntaCruda.trim().length > 0
      ? preguntaCruda
      : "El agente architect necesita una respuesta para continuar.";
  const retomarEn = fase === "spec" ? "INTAKE" : "SPEC";
  progreso.preguntasUsadas += 1;
  progreso.esperaEntrada = { pregunta, retomarEn };
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  await deps.store.agregar(runId, {
    tipo: "entrada_requerida",
    paso: fase === "spec" ? "ARCH-SPEC" : "ARCH-PLAN",
    agente: "architect",
    payload: {
      pregunta,
      ...(usoMeta
        ? {
            costo_usd: usoMeta.costoUsd,
            modelo: usoMeta.modelo,
            tokens_entrada: usoMeta.tokensEntrada,
            tokens_salida: usoMeta.tokensSalida,
            ...(usoMeta.turnos !== undefined ? { turnos: usoMeta.turnos } : {}),
          }
        : {}),
    },
  });
  await deps.fs.escribirArchivo(
    rutaEspera(dirBatuta, runId),
    `# Espera de respuesta\n\nEjecución: ${runId}\nFase: architect-${fase}\n\n## Pregunta\n${pregunta}\n`,
  );
  await deps.notificador.notificar({ tipo: "espera_de_respuesta", runId, mensaje: pregunta });
  return { resultado: "pausa-entrada", runId, pregunta };
}

/** Paso `emitir-spec`: ejecuta `architect` para generar `spec.md`. */
export async function ejecutarArchitectSpec(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
): Promise<ResultadoMotor | null> {
  const progreso = await leerProgreso(deps.fs, dirBatuta, runId);
  const brief = await deps.fs.leerArchivo(rutaBrief(dirBatuta, runId));
  const llamada = await invocarArchitect({
    deps,
    dirBatuta,
    runId,
    config,
    progreso,
    fase: "spec",
    brief,
  });
  if (llamada.tipo === "pausa") return llamada.resultado;
  if (llamada.tipo === "salida_invalida") {
    return fallarEjecucion(
      deps,
      dirBatuta,
      runId,
      progreso,
      `Salida inválida de architect (spec): ${llamada.error}`,
    );
  }
  let specSalida: ArchitectSpecOutput;
  try {
    specSalida = parseArchitectSpecOutput(llamada.structuredOutput);
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    return fallarEjecucion(
      deps,
      dirBatuta,
      runId,
      progreso,
      `Salida inválida de architect (spec): ${detalle}`,
    );
  }
  if (specSalida.status === "NEEDS_INPUT") {
    return pedirEntradaArchitect(
      deps,
      dirBatuta,
      runId,
      config,
      progreso,
      "spec",
      specSalida.blocking_question,
      llamada.usoMeta,
    );
  }
  if (specSalida.status === "FAILED") {
    return fallarEjecucion(
      deps,
      dirBatuta,
      runId,
      progreso,
      `architect (spec) falló: ${specSalida.summary}`,
    );
  }

  await deps.fs.escribirArchivo(rutaSpec(dirBatuta, runId), specSalida.spec_markdown);
  progreso.specHash = hashContenido(specSalida.spec_markdown);
  progreso.ultimaRespuestaArchitect = undefined;
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  await deps.store.agregar(runId, {
    tipo: "spec_creada",
    agente: "architect",
    payload: { hash_spec: progreso.specHash },
  });
  return null;
}

/**
 * Paso `emitir-plan`: ejecuta `architect` para generar `plan.json` con
 * **1 reintento** si la validación de `PlanSchema` / `salida_invalida` falla.
 */
export async function ejecutarArchitectPlan(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
): Promise<ResultadoMotor | null> {
  const progreso = await leerProgreso(deps.fs, dirBatuta, runId);
  const brief = await deps.fs.leerArchivo(rutaBrief(dirBatuta, runId));
  const spec = await deps.fs.leerArchivo(rutaSpec(dirBatuta, runId));

  let feedback: string | undefined;
  for (let intento = 1; intento <= 2; intento += 1) {
    const llamada = await invocarArchitect({
      deps,
      dirBatuta,
      runId,
      config,
      progreso,
      fase: "plan",
      brief,
      spec,
      feedback,
    });
    if (llamada.tipo === "pausa") return llamada.resultado;
    if (llamada.tipo === "salida_invalida") {
      if (intento === 1) {
        feedback = llamada.error;
        continue;
      }
      return fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Plan inválido de architect tras reintento: ${llamada.error}`,
      );
    }

    let planSalida: ArchitectPlanOutput;
    try {
      planSalida = parseArchitectPlanOutput(llamada.structuredOutput);
    } catch (error) {
      const detalle = error instanceof Error ? error.message : String(error);
      if (intento === 1) {
        feedback = detalle;
        continue;
      }
      return fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `Plan inválido de architect tras reintento: ${detalle}`,
      );
    }
    if (planSalida.status === "NEEDS_INPUT") {
      return pedirEntradaArchitect(
        deps,
        dirBatuta,
        runId,
        config,
        progreso,
        "plan",
        planSalida.blocking_question,
        llamada.usoMeta,
      );
    }
    if (planSalida.status === "FAILED") {
      return fallarEjecucion(
        deps,
        dirBatuta,
        runId,
        progreso,
        `architect (plan) falló: ${planSalida.summary}`,
      );
    }

    const planValidado = parsePlan(planSalida.plan);
    const planTexto = `${JSON.stringify(planValidado, null, 2)}\n`;
    await deps.fs.escribirArchivo(rutaPlan(dirBatuta, runId), planTexto);
    progreso.planHash = hashContenido(planTexto);
    progreso.subtareaIndice = 0;
    progreso.totalSubtareas = planValidado.subtareas.length;
    progreso.subtareas = planValidado.subtareas.map((s) => ({
      id: s.id,
      intentos: 0,
      firmas: [],
      informes: [],
      continuaciones: 0,
      modelosUsados: [],
      rolesUsados: [],
      gatesFallidos: [],
      tokens: 0,
      usd: 0,
      completada: false,
      commit: null,
    }));
    progreso.ultimaRespuestaArchitect = undefined;
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
    await deps.store.agregar(runId, {
      tipo: "plan_creado",
      agente: "architect",
      payload: { hash_plan: progreso.planHash },
    });
    const diag = detectarPlanSobreparticionado(planValidado);
    if (diag.sobreparticionado) {
      const detalle = diag.archivosCompartidos
        .map((x) => `${x.archivo} (${x.subtareas.join(", ")})`)
        .join("; ");
      await deps.store.agregar(runId, {
        tipo: "advertencia",
        payload: {
          aviso: "plan_sobreparticionado",
          archivos_compartidos: diag.archivosCompartidos,
          mensaje: `Múltiples subtareas comparten archivos (${detalle}); revisa si conviene consolidarlas antes de aprobar H2.`,
        },
      });
    }
    return null;
  }
  return fallarEjecucion(
    deps,
    dirBatuta,
    runId,
    progreso,
    "No se pudo generar un plan válido con architect",
  );
}
