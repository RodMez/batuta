import { dirname, join } from "node:path";
import {
  parseScoutOutput,
  ScoutOutputJsonSchema,
  type AgentInput,
  type ScoutOutput,
} from "./agentContract.js";
import { calcularCostoEstimado, cargarPlantillaPrompt } from "./agentRunner.js";
import { esWorktreeValido } from "./antigravityRunner.js";
import type { BatutaConfig } from "./config.js";
import { resolverDirectorioWorktrees } from "./git.js";
import { condensarTextoDeterminista, necesitaCondensacion } from "./motorCondensacion.js";
import { escribirContextoArchitectEnWorktree } from "./motorContexto.js";
import {
  comprobarLimites,
  emitirAdvertenciaCostos,
  fallarEjecucion,
  registrarUso,
} from "./motorLimites.js";
import { guardarProgreso, leerReglasRepo, rutaBrief, rutaScout } from "./motorRutas.js";
import { filtrarCambiosReales, huellaCambios } from "./motorSoloLectura.js";
import type { DependenciasMotor, ProgresoMotor, ResultadoMotor } from "./motorTipos.js";
import { dirRun } from "./runStore.js";
import { seleccionarModelo } from "./seleccionModelo.js";

/** Formatea la salida de `scout` en markdown breve para adjuntar al contexto de `architect`. */
export function formatearContextoScout(salida: ScoutOutput): string {
  const lineas: string[] = [
    `## Exploración previa (scout)`,
    salida.resumen,
  ];
  if (salida.archivos_relevantes.length > 0) {
    lineas.push(
      `### Archivos relevantes`,
      ...salida.archivos_relevantes.map((a) => `- \`${a.ruta}\`: ${a.motivo}`),
    );
  }
  if (salida.riesgos.length > 0) {
    lineas.push(`### Riesgos detectados`, ...salida.riesgos.map((r) => `- ${r}`));
  }
  if (salida.preguntas.length > 0) {
    lineas.push(`### Preguntas sugeridas`, ...salida.preguntas.map((p) => `- ${p}`));
  }
  return lineas.join("\n");
}

/**
 * Ejecuta el agente de solo lectura `scout` antes de `architect(spec)` cuando
 * `config.scout?.habilitado === true`. Reutiliza guardia por huella, pausa por
 * cuota en `INTAKE` y condensación contra la ventana del modelo.
 */
export async function ejecutarScout(
  deps: DependenciasMotor,
  dirBatuta: string,
  runId: string,
  config: BatutaConfig,
  progreso: ProgresoMotor,
  brief: string,
): Promise<
  | { tipo: "ok"; contextoMarkdown: string }
  | { tipo: "pausa"; resultado: ResultadoMotor }
> {
  if (progreso.scoutCompletado) {
    try {
      const guardado = parseScoutOutput(
        JSON.parse(await deps.fs.leerArchivo(rutaScout(dirBatuta, runId))) as unknown,
      );
      return { tipo: "ok", contextoMarkdown: formatearContextoScout(guardado) };
    } catch {
      // Si falta o está corrupto, re-ejecutar scout.
    }
  }
  if (!progreso.worktree) {
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(deps, dirBatuta, runId, progreso, `Sin worktree para ejecutar scout en ${runId}`),
    };
  }
  const decision = seleccionarModelo({ rol: "scout", intento: 1, config });
  const ventana = config.alias_modelos[decision.alias]?.ventana ?? 100_000;
  const briefAjustado = necesitaCondensacion(brief, ventana, 0.5)
    ? condensarTextoDeterminista(brief, Math.floor(ventana * 0.4))
    : brief;
  const reglasRepo = await leerReglasRepo(deps.fs, dirBatuta, runId);
  const worktree = progreso.worktree;
  const raizWorktrees = resolverDirectorioWorktrees(dirname(dirBatuta), config.directorio_worktrees);
  const capacidades = deps.runner.capacidades;

  let prompt: string;
  if (capacidades?.contextoEnArchivos === true) {
    if (!esWorktreeValido(worktree.ruta, raizWorktrees, deps.plataforma)) {
      return {
        tipo: "pausa",
        resultado: await fallarEjecucion(deps, dirBatuta, runId, progreso, `Seguridad: worktree no válido "${worktree.ruta}"`),
      };
    }
    const ctx = await escribirContextoArchitectEnWorktree(
      deps.fs,
      worktree.ruta,
      { brief: briefAjustado, reglasRepo },
      deps.ejecutor,
    );
    prompt = [
      `Rol: scout (SOLO LECTURA).`,
      `Contexto:`,
      `- Brief: "${ctx.briefRutaRel}"`,
      ctx.reglasRepoRutaRel ? `- Reglas: "${ctx.reglasRepoRutaRel}"` : "",
      `Restriccion de sandbox: No ejecutes comandos ni modifiques archivos.`,
      `Instrucción: Lista archivos relevantes y riesgos en JSON según el esquema.`,
    ]
      .filter(Boolean)
      .join("\n");
  } else {
    prompt = await cargarPlantillaPrompt("scout", {
      brief: briefAjustado,
      reglas_repo: reglasRepo,
      esquema_salida: JSON.stringify(ScoutOutputJsonSchema),
    });
  }

  const huellaAntes = huellaCambios(
    filtrarCambiosReales(await deps.git.listarCambios(worktree.ruta, { commitBase: worktree.ultimoCommit })),
  );
  const input: AgentInput = {
    task_id: "SCOUT",
    agent_role: "scout",
    spec_path: rutaBrief(dirBatuta, runId),
    allowed_files: [],
    budget_limit_usd: config.limites.usd_por_agente,
    max_steps: config.limites.pasos_por_agente,
  };
  const timeoutMs =
    capacidades?.usaTimeoutRunner === true && config.runner?.timeout_seg !== undefined
      ? config.runner.timeout_seg * 1000
      : config.limites.timeout_comando_seg * 1000;
  const resultado = await deps.runner.ejecutar(input, {
    directorioTrabajo: worktree.ruta,
    rol: "scout",
    modelo: decision.modelo,
    aliasModelo: decision.alias,
    limites: { budgetLimitUsd: config.limites.usd_por_agente, maxSteps: config.limites.pasos_por_agente, timeoutMs },
    permisos: { soloLectura: true, comandosPermitidos: [] },
    entorno: {},
    prompt,
    runId,
    directorioLogs: join(dirRun(dirBatuta, runId), "logs"),
    raizWorktrees,
    tipoEsquemaSalida: "scout",
  });

  const huellaDespues = huellaCambios(
    filtrarCambiosReales(await deps.git.listarCambios(worktree.ruta, { commitBase: worktree.ultimoCommit })),
  );
  if (huellaAntes !== huellaDespues) {
    await deps.git.volverACommit(worktree.ruta, worktree.ultimoCommit);
    return {
      tipo: "pausa",
      resultado: await fallarEjecucion(deps, dirBatuta, runId, progreso, "Seguridad: el agente scout (solo lectura) modificó archivos del worktree.", undefined, { revertirWorktree: false }),
    };
  }

  if (!resultado.exito && (resultado.motivoFallo === "cuota_agotada" || resultado.motivoFallo === "cuota_no_disponible")) {
    const resetTime = resultado.resetTime ?? null;
    const bucketIds = resultado.bucketsBajoUmbral ?? [];
    progreso.pausaCuota = { resetTime, bucketIds, modelo: decision.modelo, retomarEn: "INTAKE" };
    await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
    await deps.store.agregar(runId, {
      tipo: "ejecucion_pausada_por_cuota",
      paso: "SCOUT",
      agente: "scout",
      payload: { reset_time: resetTime, buckets_bajo_umbral: bucketIds, modelo: decision.modelo, retomar_en: "INTAKE" },
    });
    return { tipo: "pausa", resultado: { resultado: "pausa-cuota", runId, resetTime, bucketIds } };
  }

  const tokens = resultado.uso.tokensEntrada + resultado.uso.tokensSalida;
  const precios = config.alias_modelos[decision.alias];
  const costo = calcularCostoEstimado(
    { entrada: resultado.uso.tokensEntrada, salida: resultado.uso.tokensSalida },
    precios ? { entrada: precios.entrada, salida: precios.salida } : undefined,
  );
  const cubeta = { id: "SCOUT", intentos: 0, firmas: [], informes: [], continuaciones: 0, modelosUsados: [], rolesUsados: [], gatesFallidos: [], tokens: 0, usd: 0, completada: false, commit: null };
  registrarUso(progreso, cubeta, "scout", tokens, costo.desconocido ? null : costo.montoUsd);
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  if (costo.desconocido) await emitirAdvertenciaCostos(deps, dirBatuta, runId, progreso);
  const limitePost = comprobarLimites(config, progreso, progreso.inicioIso, deps.reloj.ahoraIso());
  if (limitePost) {
    return { tipo: "pausa", resultado: await fallarEjecucion(deps, dirBatuta, runId, progreso, limitePost.motivo, limitePost.limite) };
  }

  if (!resultado.exito) {
    return { tipo: "pausa", resultado: await fallarEjecucion(deps, dirBatuta, runId, progreso, `Fallo de scout: ${resultado.motivoFallo ?? "error_proceso"}`) };
  }
  const salida = parseScoutOutput(resultado.structuredOutput);
  await deps.fs.escribirArchivo(rutaScout(dirBatuta, runId), `${JSON.stringify(salida, null, 2)}\n`);
  progreso.scoutCompletado = true;
  await guardarProgreso(deps.fs, dirBatuta, runId, progreso);
  return { tipo: "ok", contextoMarkdown: formatearContextoScout(salida) };
}
