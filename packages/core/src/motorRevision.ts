import { dirname, join } from "node:path";
import {
  calcularVeredictoEfectivo,
  consolidarVeredictoRonda,
  parseReviewerOutput,
  type AgentInput,
  type ReviewerOutput,
  type ReviewerRole,
} from "./agentContract.js";
import { calcularCostoEstimado } from "./agentRunner.js";
import { esWorktreeValido } from "./antigravityRunner.js";
import type { BatutaConfig } from "./config.js";
import {
  normalizarRutaDiff,
  ofuscarSecretos,
  type CambioArchivo,
} from "./diffPolicy.js";
import {
  esLockfileExcluido,
  LIMITE_DIFF_BYTES_REVISION,
  resolverDirectorioWorktrees,
  truncarDiffUtf8,
} from "./git.js";
import { escribirContextoRevisorEnWorktree } from "./motorContexto.js";
import {
  comprobarLimites,
  emitirAdvertenciaCostos,
  fallarEjecucion,
  registrarUso,
} from "./motorLimites.js";
import {
  construirPromptCortoRevisorAgy,
  construirPromptRevisor,
} from "./motorPrompts.js";
import {
  calcularUsoRonda,
  contarHallazgosPorSeveridad,
  pausarRevisorPorCuota,
  resumirCambiosSinDiff,
  tieneCambiosDeBd,
  type UsoTotalRevision,
} from "./motorRevisionHelpers.js";
import {
  dirInformes,
  guardarProgreso,
  leerReglasRepo,
  rutaSpec,
} from "./motorRutas.js";
import {
  esRutaRelativaSegura,
  filtrarCambiosReales,
  huellaCambios,
} from "./motorSoloLectura.js";
import type {
  DependenciasMotor,
  ProgresoMotor,
  ProgresoRevision,
  ResultadoMotor,
  ResultadoRevisorPersistido,
} from "./motorTipos.js";
import { dirRun } from "./runStore.js";
import { resolverDentro } from "./rutasSeguras.js";
import { seleccionarModelo } from "./seleccionModelo.js";

export type ResultadoEjecucionRevision =
  | {
      resultado: "completada";
      revision: ProgresoRevision;
      usoRonda: UsoTotalRevision;
    }
  | {
      resultado: "pausa";
      retorno: ResultadoMotor;
    };

async function ejecutarUnRevisor(params: {
  deps: DependenciasMotor;
  dirBatuta: string;
  runId: string;
  config: BatutaConfig;
  progreso: ProgresoMotor;
  rol: ReviewerRole;
  ronda: number;
  spec: string;
  reglasRepo: string;
  archivosEtiquetados: string[];
  diffSano: string;
}): Promise<
  | { tipo: "ok"; registro: ResultadoRevisorPersistido }
  | { tipo: "pausa"; retorno: ResultadoMotor }
> {
  const { deps, dirBatuta, runId, config, progreso, rol, ronda, spec, reglasRepo, archivosEtiquetados, diffSano } = params;
  const worktree = progreso.worktree!;
  const decision = seleccionarModelo({ rol, intento: 1, config });
  const capacidades = deps.runner.capacidades;
  const usaContextoEnArchivos = capacidades?.contextoEnArchivos === true;
  const limitePromptChars = capacidades?.limitePromptChars;
  const raizWorktrees = resolverDirectorioWorktrees(dirname(dirBatuta), config.directorio_worktrees);
  const timeoutMs =
    capacidades?.usaTimeoutRunner === true && config.runner?.timeout_seg !== undefined
      ? config.runner.timeout_seg * 1000
      : config.limites.timeout_comando_seg * 1000;
  const taskId = `REV-R${ronda}-${rol}`;
  const cubeta = {
    id: taskId,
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
  const fallar = (motivo: string, limite?: string) =>
    fallarEjecucion(deps, dirBatuta, runId, progreso, motivo, limite, { revertirWorktree: false });

  let feedback: string | undefined;
  let tokensEntradaAcum = 0;
  let tokensSalidaAcum = 0;
  let usdAcum = 0;
  let usdDesconocido = false;
  let duracionAcum = 0;

  for (let intento = 1; intento <= 2; intento += 1) {
    const limitePrevio = comprobarLimites(config, progreso, progreso.inicioIso, deps.reloj.ahoraIso());
    if (limitePrevio) return { tipo: "pausa", retorno: await fallar(limitePrevio.motivo, limitePrevio.limite) };

    let prompt: string;
    if (usaContextoEnArchivos) {
      if (!esWorktreeValido(worktree.ruta, raizWorktrees, deps.plataforma)) {
        return { tipo: "pausa", retorno: await fallar(`Seguridad: worktree no válido "${worktree.ruta}" para la raíz "${raizWorktrees}"`) };
      }
      const ctx = await escribirContextoRevisorEnWorktree(
        deps.fs,
        worktree.ruta,
        { spec, diff: diffSano, archivosModificados: archivosEtiquetados, reglasRepo, feedback },
        deps.ejecutor,
      );
      prompt = construirPromptCortoRevisorAgy(rol, {
        specRel: ctx.specRutaRel,
        diffRel: ctx.diffRutaRel,
        archivosRel: ctx.archivosRutaRel,
        reglasRepoRel: ctx.reglasRepoRutaRel,
        feedbackRel: ctx.feedbackRutaRel,
      });
    } else {
      prompt = await construirPromptRevisor(rol, {
        spec,
        reglasRepo,
        archivosModificados: archivosEtiquetados,
        diff: diffSano,
        feedback,
      });
    }
    if (limitePromptChars !== undefined && prompt.length > limitePromptChars) {
      return { tipo: "pausa", retorno: await fallar(`Prompt de ${rol} demasiado largo (${prompt.length} > ${limitePromptChars})`) };
    }

    let huellaAntes: string;
    try {
      huellaAntes = huellaCambios(filtrarCambiosReales(await deps.git.listarCambios(worktree.ruta, { commitBase: worktree.ultimoCommit })));
    } catch (error) {
      return { tipo: "pausa", retorno: await fallar(`Error de Git antes de ${rol}: ${error instanceof Error ? error.message : String(error)}`) };
    }

    const input: AgentInput = {
      task_id: taskId,
      agent_role: rol,
      spec_path: rutaSpec(dirBatuta, runId),
      allowed_files: [],
      budget_limit_usd: config.limites.usd_por_agente,
      max_steps: config.limites.pasos_por_agente,
    };
    const resultado = await deps.runner.ejecutar(input, {
      directorioTrabajo: worktree.ruta,
      rol,
      modelo: decision.modelo,
      aliasModelo: decision.alias,
      limites: { budgetLimitUsd: config.limites.usd_por_agente, maxSteps: config.limites.pasos_por_agente, timeoutMs },
      permisos: { soloLectura: true, comandosPermitidos: [] },
      entorno: {},
      prompt,
      runId,
      directorioLogs: join(dirRun(dirBatuta, runId), "logs"),
      raizWorktrees,
      tipoEsquemaSalida: "reviewer",
    });

    // Guardia de solo lectura real (incluso si resultado.exito === false).
    let huellaDespues: string;
    try {
      huellaDespues = huellaCambios(filtrarCambiosReales(await deps.git.listarCambios(worktree.ruta, { commitBase: worktree.ultimoCommit })));
    } catch (error) {
      return { tipo: "pausa", retorno: await fallar(`Error de Git tras ${rol}: ${error instanceof Error ? error.message : String(error)}`) };
    }
    if (huellaAntes !== huellaDespues) {
      await deps.git.volverACommit(worktree.ruta, worktree.ultimoCommit);
      return { tipo: "pausa", retorno: await fallar(`Seguridad: el revisor ${rol} (solo lectura) modificó archivos del worktree. Se revirtió al último commit.`) };
    }

    if (!resultado.exito && (resultado.motivoFallo === "cuota_agotada" || resultado.motivoFallo === "cuota_no_disponible")) {
      return {
        tipo: "pausa",
        retorno: await pausarRevisorPorCuota({
          deps, dirBatuta, runId, progreso, rol, modelo: decision.modelo,
          motivoFallo: resultado.motivoFallo,
          resetTime: resultado.resetTime ?? null,
          bucketIds: resultado.bucketsBajoUmbral ?? [],
          ronda,
        }),
      };
    }

    const tokens = resultado.uso.tokensEntrada + resultado.uso.tokensSalida;
    const precios = config.alias_modelos[decision.alias];
    const costo = calcularCostoEstimado(
      { entrada: resultado.uso.tokensEntrada, salida: resultado.uso.tokensSalida },
      precios ? { entrada: precios.entrada, salida: precios.salida } : undefined,
    );
    tokensEntradaAcum += resultado.uso.tokensEntrada;
    tokensSalidaAcum += resultado.uso.tokensSalida;
    duracionAcum += resultado.duracionMs;
    if (costo.desconocido || costo.montoUsd === null) usdDesconocido = true;
    else usdAcum = Math.round((usdAcum + costo.montoUsd) * 1_000_000) / 1_000_000;
    registrarUso(progreso, cubeta, rol, tokens, costo.desconocido ? null : costo.montoUsd);
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
    if (costo.desconocido) await emitirAdvertenciaCostos(deps, dirBatuta, runId, progreso);
    if (!costo.desconocido && costo.montoUsd !== null && costo.montoUsd > config.limites.usd_por_agente) {
      return { tipo: "pausa", retorno: await fallar(`Límite de dólares superado en ${rol}`, "usd_por_agente") };
    }
    const limitePost = comprobarLimites(config, progreso, progreso.inicioIso, deps.reloj.ahoraIso());
    if (limitePost) return { tipo: "pausa", retorno: await fallar(limitePost.motivo, limitePost.limite) };

    if (!resultado.exito) {
      if (resultado.motivoFallo === "salida_invalida" && intento === 1) {
        feedback = resultado.errorValidacion ?? "Salida de revisor inválida";
        continue;
      }
      return { tipo: "pausa", retorno: await fallar(`Fallo de revisor ${rol}: ${resultado.motivoFallo ?? "error_proceso"}`) };
    }

    let salida: ReviewerOutput;
    try {
      salida = parseReviewerOutput(resultado.structuredOutput);
    } catch (error) {
      const detalle = error instanceof Error ? error.message : String(error);
      if (intento === 1) { feedback = detalle; continue; }
      return { tipo: "pausa", retorno: await fallar(`Salida inválida de ${rol} tras reintento: ${detalle}`) };
    }

    return {
      tipo: "ok",
      registro: {
        rol, estado: "completado", modelo: decision.modelo,
        veredictoDeclarado: salida.veredicto,
        veredictoEfectivo: calcularVeredictoEfectivo(salida),
        resumen: salida.resumen, hallazgos: salida.hallazgos,
        tokensEntrada: tokensEntradaAcum, tokensSalida: tokensSalidaAcum,
        usd: usdAcum, usdDesconocido, duracionMs: duracionAcum,
        intentos: intento, rutaLog: resultado.rutaLog.replace(/\\/g, "/"),
      },
    };
  }
  return { tipo: "pausa", retorno: await fallar(`No se pudo completar la revisión de ${rol}`) };
}

/** Ejecuta en serie los revisores sobre el diff acumulado con reanudación y solo lectura. */
export async function ejecutarRevision(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  progreso: ProgresoMotor,
): Promise<ResultadoEjecucionRevision> {
  const revConfig = config.revision;
  if (!revConfig || !revConfig.habilitada) {
    throw new Error("ejecutarRevision invocado sin revisión habilitada en configuración");
  }
  if (!progreso.worktree) {
    return {
      resultado: "pausa",
      retorno: await fallarEjecucion(deps, dirBatuta, runId, progreso, `Sin worktree para ejecutar revisión en ${runId}`, undefined, { revertirWorktree: false }),
    };
  }
  const worktree = progreso.worktree;
  if (!progreso.revision || progreso.revision.commitRevisado !== worktree.ultimoCommit) {
    const siguienteRonda =
      progreso.revision?.rondaCompletada === true
        ? progreso.revision.ronda + 1
        : (progreso.revision?.ronda ?? 1);
    progreso.revision = {
      gatesFinalesClave: progreso.revision?.gatesFinalesClave,
      ronda: siguienteRonda, commitRevisado: worktree.ultimoCommit,
      rondaCompletada: false, resultados: [],
    };
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  }
  const revision = progreso.revision;
  const ronda = revision.ronda;
  if (revision.rondaCompletada) {
    return { resultado: "completada", revision, usoRonda: calcularUsoRonda(revision.resultados) };
  }

  let cambiosAcumulados: CambioArchivo[];
  try {
    cambiosAcumulados = filtrarCambiosReales(await deps.git.listarCambios(worktree.ruta, { commitBase: worktree.commitBase }));
  } catch (error) {
    return {
      resultado: "pausa",
      retorno: await fallarEjecucion(deps, dirBatuta, runId, progreso, `Error de Git al calcular diff de revisión: ${error instanceof Error ? error.message : String(error)}`, undefined, { revertirWorktree: false }),
    };
  }
  const rutasSeguras = cambiosAcumulados.map((c) => c.ruta).filter((r) => esRutaRelativaSegura(r)).map((r) => normalizarRutaDiff(r));
  const archivosEtiquetados = rutasSeguras.map((r) => (esLockfileExcluido(r) ? `${r} (lockfile excluido del patch)` : r));
  const diffCrudo = deps.git.obtenerDiff
    ? await deps.git.obtenerDiff(worktree.ruta, { commitBase: worktree.commitBase, contextoLineas: 3, maxBytes: LIMITE_DIFF_BYTES_REVISION, excluirLockfiles: true })
    : resumirCambiosSinDiff(cambiosAcumulados);
  const diffSano = ofuscarSecretos(truncarDiffUtf8(diffCrudo, LIMITE_DIFF_BYTES_REVISION));
  const spec = await deps.fs.leerArchivo(rutaSpec(dirBatuta, runId));
  const reglasRepo = await leerReglasRepo(deps.fs, dirBatuta, runId);

  for (const rol of revConfig.revisores) {
    if (revision.resultados.some((r) => r.rol === rol)) continue;
    if (rol === "database-reviewer" && !tieneCambiosDeBd(rutasSeguras, revConfig.patrones_bd)) {
      revision.resultados.push({ rol, estado: "omitido", motivo: "sin cambios de BD en el diff", tokensEntrada: 0, tokensSalida: 0, usd: 0, duracionMs: 0, intentos: 0 });
      await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
      continue;
    }
    const resRevisor = await ejecutarUnRevisor({ deps, dirBatuta, runId, config, progreso, rol, ronda, spec, reglasRepo, archivosEtiquetados, diffSano });
    if (resRevisor.tipo === "pausa") return { resultado: "pausa", retorno: resRevisor.retorno };
    revision.resultados.push(resRevisor.registro);
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  }

  const nombreInforme = `revision-ronda-${ronda}.json`;
  const veredictos = revision.resultados.filter((r) => r.estado === "completado" && r.veredictoEfectivo !== undefined).map((r) => r.veredictoEfectivo!);
  revision.veredictoConsolidado = consolidarVeredictoRonda(veredictos);
  revision.informeRuta = `reports/${nombreInforme}`;
  revision.rondaCompletada = true;

  const carpetaInformes = dirInformes(dirBatuta, runId);
  await deps.fs.crearDir(carpetaInformes);
  const informe = {
    ronda: revision.ronda, commitRevisado: revision.commitRevisado,
    veredictoConsolidado: revision.veredictoConsolidado,
    conteosPorSeveridad: contarHallazgosPorSeveridad(revision.resultados),
    resultados: revision.resultados,
  };
  await deps.fs.escribirArchivo(resolverDentro(carpetaInformes, nombreInforme), `${JSON.stringify(informe, null, 2)}\n`);
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  return { resultado: "completada", revision, usoRonda: calcularUsoRonda(revision.resultados) };
}
