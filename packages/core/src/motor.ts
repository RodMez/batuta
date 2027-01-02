import { join, resolve } from "node:path";
import { parseBatutaConfigYaml, sinGatesDeSubtarea, type BatutaConfig } from "./config.js";
import {
  redactarEntornoGates,
  resolverEntornoGates,
  sanitizarConfigPersistida,
  tieneValoresRedactados,
} from "./entornoGates.js";
import { parsePlan } from "./plan.js";
import { dirRun } from "./runStore.js";
import { sanitizarSalidaPersistida } from "./salidaSegura.js";
import { evaluarPoliticaComando } from "./politicaComandos.js";
import {
  crearEjecutorParaPreparacion,
  verificarYAsegurarDocker,
} from "./dockerRunner.js";
import {
  aprobarPuerta,
  asegurarSpecEnRepoSiCorresponde,
  limpiarWorktree,
  rechazarPuerta,
  revisarHashes,
  solicitarAprobacion,
} from "./motorAprobaciones.js";
import {
  ejecutarArchitectPlan,
  ejecutarArchitectSpec,
} from "./motorArchitect.js";
import {
  progresoInicial,
  progresoInicialDesdeBrief,
  siguientePaso,
} from "./motorDecision.js";
import { ejecutarCorreccion, ejecutarSubtarea } from "./motorSubtareas.js";
import { generarCierre } from "./motorResumen.js";
import {
  dirInformes,
  guardarProgreso,
  leerConfigRun,
  leerProgreso,
  rutaBrief,
  rutaConfig,
  rutaPlan,
  rutaSpec,
} from "./motorRutas.js";
import { hashContenido } from "./motorTipos.js";
import type {
  DependenciasMotor,
  OpcionesIniciar,
  ProgresoMotor,
  ResultadoMotor,
} from "./motorTipos.js";
import type { Puerta } from "./state.js";

/**
 * Motor de flujo con agentes simulados (hito 6).
 *
 * Orquestador delgado: la decisión pura vive en `motorDecision.ts`, las
 * aprobaciones en `motorAprobaciones.ts`, el bucle de subtareas en
 * `motorSubtareas.ts`, los límites en `motorLimites.ts` y el cierre en
 * `motorResumen.ts`. La API pública no cambia.
 */
export class MotorFlujo {
  constructor(private readonly deps: DependenciasMotor) {}

  /** Arranca una ejecución desde `brief.md` o desde spec y plan escritos a mano. */
  async iniciar(opciones: OpcionesIniciar): Promise<ResultadoMotor> {
    const modoBrief = opciones.briefContenido !== undefined;
    const tieneManual =
      opciones.specContenido !== undefined || opciones.planContenido !== undefined;
    if (modoBrief && tieneManual) {
      throw new Error(
        "Configuración ambigua: proporciona briefContenido O specContenido+planContenido, no ambos.",
      );
    }
    if (!modoBrief) {
      if (opciones.specContenido === undefined || opciones.planContenido === undefined) {
        throw new Error(
          "Faltan entradas: proporciona briefContenido o ambos specContenido y planContenido.",
        );
      }
    }

    const dirBatuta = opciones.dirBatuta;
    const ahora = this.deps.reloj.ahoraIso();
    let runId: string;
    let progreso;

    if (modoBrief) {
      const briefContenido = opciones.briefContenido!;
      runId = await this.deps.store.iniciarEjecucion();
      await this.deps.fs.escribirArchivo(
        rutaConfig(dirBatuta, runId),
        JSON.stringify(sanitizarConfigPersistida(opciones.config), null, 2),
      );
      await this.deps.fs.escribirArchivo(
        rutaBrief(dirBatuta, runId),
        briefContenido,
      );
      await this.deps.fs.escribirArchivo(
        join(dirRun(dirBatuta, runId), "reglas.md"),
        opciones.reglasRepo,
      );
      progreso = progresoInicialDesdeBrief(
        runId,
        hashContenido(briefContenido),
        ahora,
      );
    } else {
      const specContenido = opciones.specContenido!;
      const plan = parsePlan(opciones.planContenido);
      runId = await this.deps.store.iniciarEjecucion();
      await this.deps.fs.escribirArchivo(
        rutaConfig(dirBatuta, runId),
        JSON.stringify(sanitizarConfigPersistida(opciones.config), null, 2),
      );
      await this.deps.fs.escribirArchivo(
        rutaSpec(dirBatuta, runId),
        specContenido,
      );
      await this.deps.fs.escribirArchivo(
        rutaPlan(dirBatuta, runId),
        `${JSON.stringify(plan, null, 2)}\n`,
      );
      await this.deps.fs.escribirArchivo(
        join(dirRun(dirBatuta, runId), "reglas.md"),
        opciones.reglasRepo,
      );
      const specHash = hashContenido(specContenido);
      const planTexto = await this.deps.fs.leerArchivo(rutaPlan(dirBatuta, runId));
      const planHash = hashContenido(planTexto);
      progreso = progresoInicial(runId, plan, specHash, planHash, ahora);
    }
    if (
      opciones.configOrigenPath &&
      tieneValoresRedactados(redactarEntornoGates(opciones.config.entorno_gates))
    ) {
      const rutaAbs = resolve(opciones.configOrigenPath);
      const textoOrigen = await this.deps.fs.leerArchivo(rutaAbs);
      progreso.configOrigen = { ruta: rutaAbs, hash: hashContenido(textoOrigen) };
    }
    await guardarProgreso(this.deps.fs, dirBatuta, runId, progreso);

    const refBase = opciones.refBase ?? "HEAD";
    let info;
    try {
      info = await this.deps.git.crearWorktree(
        opciones.directorioRepo,
        runId,
        {
          refBase,
          directorioWorktrees: opciones.config.directorio_worktrees,
        },
      );
    } catch (error) {
      const detalleCrudo = error instanceof Error ? error.message : String(error);
      const detalle = sanitizarSalidaPersistida(detalleCrudo);
      await this.deps.store.agregar(runId, {
        tipo: "ejecucion_fallida",
        payload: { motivo: "worktree", detalle },
      });
      progreso.motivoFallo = `Error al crear worktree: ${detalle}`;
      await guardarProgreso(this.deps.fs, dirBatuta, runId, progreso);
      await this.deps.notificador.notificar({
        tipo: "fallo",
        runId,
        mensaje: progreso.motivoFallo,
      });
      return { resultado: "fallida", runId, motivo: progreso.motivoFallo };
    }
    progreso.worktree = {
      ruta: info.ruta,
      rama: info.rama,
      commitBase: info.commitBase,
      ultimoCommit: info.commitBase,
    };
    await guardarProgreso(this.deps.fs, dirBatuta, runId, progreso);

    let falloPrep: { comando: string; codigoSalida: number | null; detalle: string } | null;
    try {
      falloPrep = await this.ejecutarPreparacion(
        dirBatuta,
        runId,
        opciones.config,
        info.ruta,
      );
    } catch (error) {
      const detalleCrudo = error instanceof Error ? error.message : String(error);
      falloPrep = {
        comando: opciones.config.preparacion.join(" && "),
        codigoSalida: null,
        detalle: sanitizarSalidaPersistida(detalleCrudo),
      };
    }
    if (falloPrep) {
      await this.deps.store.agregar(runId, {
        tipo: "ejecucion_fallida",
        payload: {
          motivo: "preparacion",
          comando: falloPrep.comando,
          codigo_salida: falloPrep.codigoSalida,
          detalle: falloPrep.detalle,
        },
      });
      progreso.motivoFallo = `Preparación fallida: ${falloPrep.detalle}`;
      await guardarProgreso(this.deps.fs, dirBatuta, runId, progreso);
      await this.deps.notificador.notificar({
        tipo: "fallo",
        runId,
        mensaje: progreso.motivoFallo,
      });
      return { resultado: "fallida", runId, motivo: progreso.motivoFallo };
    }

    if (sinGatesDeSubtarea(opciones.config.gates)) {
      await this.deps.store.agregar(runId, {
        tipo: "advertencia",
        payload: {
          aviso: "sin_gates_subtarea",
          mensaje:
            "Ningún gate está configurado para fase 'subtarea' o 'ambas': los gates solo se ejecutarán al final antes de H3.",
        },
      });
    }

    return this.continuarCon(dirBatuta, runId);
  }

  private async resolverConfigConEntorno(
    config: BatutaConfig,
    progreso: ProgresoMotor,
  ): Promise<BatutaConfig> {
    let entornoBase = config.entorno_gates;
    if (tieneValoresRedactados(entornoBase)) {
      if (!progreso.configOrigen) {
        throw new Error(
          "entorno_gates contiene valores redactados sin configOrigen registrado; usa referencias ${VAR} en batuta.yaml o inicia mediante la CLI.",
        );
      }
      const texto = await this.deps.fs.leerArchivo(progreso.configOrigen.ruta);
      if (hashContenido(texto) !== progreso.configOrigen.hash) {
        throw new Error(
          `El archivo de configuración origen "${progreso.configOrigen.ruta}" cambió desde el inicio de la ejecución (integridad de entorno_gates).`,
        );
      }
      entornoBase = parseBatutaConfigYaml(texto).entorno_gates;
    }
    const { resuelto, faltantes } = resolverEntornoGates(entornoBase);
    if (faltantes.length > 0) {
      throw new Error(
        `Faltan variables de entorno requeridas por entorno_gates: ${faltantes.join(", ")}`,
      );
    }
    return { ...config, entorno_gates: resuelto };
  }

  private async ejecutarPreparacion(
    dirBatuta: string,
    runId: string,
    config: BatutaConfig,
    rutaWorktree: string,
  ): Promise<{ comando: string; codigoSalida: number | null; detalle: string } | null> {
    if (config.preparacion.length === 0) return null;
    const { resuelto: entornoResuelto, faltantes } = resolverEntornoGates(
      config.entorno_gates,
    );
    if (faltantes.length > 0) {
      return {
        comando: "entorno_gates",
        codigoSalida: null,
        detalle: `Faltan variables de entorno requeridas por entorno_gates: ${faltantes.join(", ")}`,
      };
    }
    const prepDocker = crearEjecutorParaPreparacion(
      config,
      this.deps.ejecutor,
      rutaWorktree,
    );
    if (prepDocker.aislamiento === "docker") {
      const checkDocker = await verificarYAsegurarDocker(
        config,
        this.deps.ejecutor,
        rutaWorktree,
      );
      if (!checkDocker.ok) {
        const detalle = sanitizarSalidaPersistida(checkDocker.motivo);
        await this.deps.fs.crearDir(dirInformes(dirBatuta, runId));
        await this.deps.fs.escribirArchivo(
          join(dirInformes(dirBatuta, runId), "preparacion.log"),
          `docker fail-closed: ${detalle}`,
        );
        return { comando: "docker", codigoSalida: null, detalle };
      }
    }
    const lineas: string[] = [];
    for (const comando of config.preparacion) {
      const evaluacion = evaluarPoliticaComando(comando, config.politica_comandos);
      if (evaluacion.accion === "pedir_confirmacion") {
        const detalle = sanitizarSalidaPersistida(
          `Comando de preparación "${comando}" bloqueado por politica_comandos (riesgo=${evaluacion.riesgo}, accion=pedir_confirmacion): ${evaluacion.motivo}`,
        );
        lineas.push(`$ ${comando}\nbloqueado por politica_comandos (${evaluacion.riesgo}): ${evaluacion.motivo}`);
        await this.deps.fs.crearDir(dirInformes(dirBatuta, runId));
        await this.deps.fs.escribirArchivo(
          join(dirInformes(dirBatuta, runId), "preparacion.log"),
          lineas.join("\n"),
        );
        return { comando, codigoSalida: null, detalle };
      }
      if (evaluacion.accion === "registrar") {
        await this.deps.store.agregar(runId, {
          tipo: "advertencia",
          payload: {
            aviso: "politica_comandos_registrar",
            origen: "preparacion",
            comando: sanitizarSalidaPersistida(comando, { maxBytes: 500 }),
            riesgo: evaluacion.riesgo,
            motivo: evaluacion.motivo,
          },
        });
      }
      const res = await prepDocker.ejecutor.ejecutar(comando, {
        cwd: rutaWorktree,
        timeoutMs: config.limites.timeout_preparacion_seg * 1000,
        entornoExtra: entornoResuelto,
        shell: true,
      });
      const stdoutSano = sanitizarSalidaPersistida(res.salidaEstandar);
      const stderrSano = sanitizarSalidaPersistida(res.salidaError);
      lineas.push(`$ ${comando}\nexit=${res.codigoSalida}\n${stdoutSano}\n${stderrSano}`);
      if (res.codigoSalida !== 0 || res.timeoutVencido) {
        const salida = `${stdoutSano}\n${stderrSano}`.trim();
        const ultimas = salida.split(/\r?\n/).slice(-20).join("\n");
        await this.deps.fs.crearDir(dirInformes(dirBatuta, runId));
        await this.deps.fs.escribirArchivo(
          join(dirInformes(dirBatuta, runId), "preparacion.log"),
          lineas.join("\n"),
        );
        const detalle = sanitizarSalidaPersistida(
          `El comando de preparación "${comando}" falló` +
            (res.timeoutVencido ? " por timeout" : ` con código ${res.codigoSalida}`) +
            (ultimas.length > 0 ? `:\n${ultimas}` : " sin salida."),
        );
        return { comando, codigoSalida: res.codigoSalida, detalle };
      }
    }
    await this.deps.fs.crearDir(dirInformes(dirBatuta, runId));
    await this.deps.fs.escribirArchivo(
      join(dirInformes(dirBatuta, runId), "preparacion.log"),
      lineas.join("\n"),
    );
    return null;
  }

  /** Continúa una ejecución hasta la siguiente pausa o el final. */
  async continuar(runId: string, dirBatuta: string): Promise<ResultadoMotor> {
    return this.continuarCon(dirBatuta, runId);
  }

  private async continuarCon(
    dirBatuta: string,
    runId: string,
  ): Promise<ResultadoMotor> {
    for (let iter = 0; iter < 1000; iter++) {
      const config = await leerConfigRun(this.deps.fs, dirBatuta, runId);
      let progreso = await leerProgreso(this.deps.fs, dirBatuta, runId);
      const estado = await this.deps.store.estado(runId);

      if (
        estado.estado === "DONE" ||
        estado.estado === "FAILED" ||
        estado.estado === "ABORTED"
      ) {
        if (estado.estado === "DONE") return { resultado: "terminada", runId };
        if (estado.estado === "ABORTED") return { resultado: "abortada", runId };
        return {
          resultado: "fallida",
          runId,
          motivo: progreso.motivoFallo ?? "Ejecución fallida",
        };
      }
      if (estado.estado === "AWAITING_APPROVAL" && estado.puerta_pendiente) {
        return {
          resultado: "pausa-aprobacion",
          runId,
          puerta: estado.puerta_pendiente,
        };
      }
      if (estado.estado === "WAITING_INPUT") {
        return {
          resultado: "pausa-entrada",
          runId,
          pregunta: progreso.esperaEntrada?.pregunta ?? "",
        };
      }
      if (estado.estado === "WAITING_QUOTA") {
        return {
          resultado: "pausa-cuota",
          runId,
          resetTime: progreso.pausaCuota?.resetTime,
          bucketIds: progreso.pausaCuota?.bucketIds,
        };
      }

      // Si un documento aprobado cambió, pide aprobar de nuevo (sección 4).
      const recheck = await revisarHashes(this.deps, dirBatuta, runId, progreso);
      if (recheck !== null) {
        progreso = recheck;
      }

      const paso = siguientePaso(estado, progreso, config);
      switch (paso.paso) {
        case "terminada": {
          if (paso.estado === "DONE") return { resultado: "terminada", runId };
          if (paso.estado === "ABORTED") return { resultado: "abortada", runId };
          return {
            resultado: "fallida",
            runId,
            motivo: progreso.motivoFallo ?? "Ejecución fallida",
          };
        }
        case "esperar-aprobacion": {
          return { resultado: "pausa-aprobacion", runId, puerta: paso.puerta };
        }
        case "esperar-entrada": {
          return { resultado: "pausa-entrada", runId, pregunta: paso.pregunta };
        }
        case "esperar-cuota": {
          return {
            resultado: "pausa-cuota",
            runId,
            resetTime: paso.resetTime,
            bucketIds: paso.bucketIds,
          };
        }
        case "solicitar-aprobacion": {
          await solicitarAprobacion(this.deps, dirBatuta, runId, config, paso.puerta);
          return {
            resultado: "pausa-aprobacion",
            runId,
            puerta: paso.puerta,
          };
        }
        case "emitir-spec": {
          if (progreso.specHash.length === 0) {
            const salida = await ejecutarArchitectSpec(
              this.deps,
              dirBatuta,
              runId,
              config,
            );
            if (salida) return salida;
          } else {
            await this.deps.store.agregar(runId, { tipo: "spec_creada" });
          }
          break;
        }
        case "emitir-plan": {
          if (progreso.planHash.length === 0) {
            const salida = await ejecutarArchitectPlan(
              this.deps,
              dirBatuta,
              runId,
              config,
            );
            if (salida) return salida;
          } else {
            await this.deps.store.agregar(runId, { tipo: "plan_creado" });
          }
          break;
        }
        case "ejecutar-subtarea": {
          await asegurarSpecEnRepoSiCorresponde(
            this.deps,
            dirBatuta,
            runId,
            config,
            progreso,
          );
          const configEfectiva = await this.resolverConfigConEntorno(
            config,
            progreso,
          );
          const salida = await ejecutarSubtarea(
            this.deps,
            dirBatuta,
            runId,
            configEfectiva,
            paso.indice,
          );
          if (salida) return salida;
          break;
        }
        case "ejecutar-correccion": {
          const configEfectiva = await this.resolverConfigConEntorno(
            config,
            progreso,
          );
          const salida = await ejecutarCorreccion(
            this.deps,
            dirBatuta,
            runId,
            configEfectiva,
          );
          if (salida) return salida;
          break;
        }
        case "generar-cierre": {
          const configEfectiva = await this.resolverConfigConEntorno(
            config,
            progreso,
          );
          const salida = await generarCierre(
            this.deps,
            dirBatuta,
            runId,
            configEfectiva,
          );
          if (salida) return salida;
          break;
        }
      }
    }
    throw new Error(`Motor atascado en bucle para ${runId}`);
  }

  /** Registra una aprobación y reanuda. Guarda el hash de spec/plan. */
  async aprobar(
    runId: string,
    dirBatuta: string,
    puerta: Puerta,
  ): Promise<ResultadoMotor> {
    const pausa = await aprobarPuerta(this.deps, dirBatuta, runId, puerta);
    if (pausa) return pausa;
    return this.continuarCon(dirBatuta, runId);
  }

  /**
   * Registra una aprobación sin continuar (para `--solo-registrar` de la
   * CLI). Devuelve la pausa si el documento cambió, o null si quedó
   * registrada y pendiente de `resume`.
   */
  async registrarAprobacion(
    runId: string,
    dirBatuta: string,
    puerta: Puerta,
  ): Promise<ResultadoMotor | null> {
    return aprobarPuerta(this.deps, dirBatuta, runId, puerta);
  }

  /** Un rechazo termina la ejecución en ABORTED. */
  async rechazar(
    runId: string,
    dirBatuta: string,
    puerta: Puerta,
    motivo = "Rechazada por la persona",
  ): Promise<ResultadoMotor> {
    return rechazarPuerta(this.deps, dirBatuta, runId, puerta, motivo);
  }

  /** Aborta: termina en ABORTED, elimina worktree y rama, la principal queda intacta. */
  async abortar(runId: string, dirBatuta: string): Promise<ResultadoMotor> {
    const estado = await this.deps.store.estado(runId);
    // En ejecuciones ya terminales (DONE/FAILED/ABORTED) no hay evento que
    // emitir: solo se limpia el worktree y la rama.
    if (
      estado.estado !== "ABORTED" &&
      estado.estado !== "DONE" &&
      estado.estado !== "FAILED"
    ) {
      await this.deps.store.agregar(runId, {
        tipo: "ejecucion_abortada",
        payload: { motivo: "abortada por la persona" },
      });
    }
    const limpieza = await limpiarWorktree(this.deps, dirBatuta, runId);
    await this.deps.notificador.notificar({
      tipo: "fallo",
      runId,
      mensaje: `Ejecución ${runId} abortada`,
    });
    return { resultado: "abortada", runId, limpieza };
  }

  /** Registra la respuesta a NEEDS_INPUT y reanuda incluyéndola en el prompt. */
  async responderEntrada(
    runId: string,
    dirBatuta: string,
    respuesta: string,
  ): Promise<ResultadoMotor> {
    const estado = await this.deps.store.estado(runId);
    if (estado.estado !== "WAITING_INPUT") {
      throw new Error(`No hay espera de entrada abierta en ${runId}`);
    }
    const progreso = await leerProgreso(this.deps.fs, dirBatuta, runId);
    const espera = progreso.esperaEntrada;
    const retomarEn = espera?.retomarEn ?? "IMPLEMENT";
    await this.deps.store.agregar(runId, {
      tipo: "entrada_recibida",
      payload: { retomar_en: retomarEn, respuesta },
    });
    if (espera?.correccionId && progreso.correccionSubtarea && espera.correccionId === progreso.correccionSubtarea.id) {
      progreso.correccionSubtarea.ultimaRespuesta = respuesta;
    } else if (espera?.subtareaId) {
      const sub = progreso.subtareas.find((s) => s.id === espera.subtareaId);
      if (sub) sub.ultimaRespuesta = respuesta;
    } else if (espera) {
      progreso.ultimaRespuestaArchitect = respuesta;
    }
    progreso.esperaEntrada = undefined;
    await guardarProgreso(this.deps.fs, dirBatuta, runId, progreso);
    return this.continuarCon(dirBatuta, runId);
  }

  /**
   * Reanuda tras una interrupción: reconstruye el estado (recuperación de
   * bloqueos del hito 3), vuelve al último commit confirmado y repite la
   * subtarea en curso sin contar el intento interrumpido.
   */
  async reanudar(runId: string, dirBatuta: string): Promise<ResultadoMotor> {
    await this.deps.store.restaurar(runId);
    const progreso = await leerProgreso(this.deps.fs, dirBatuta, runId);
    if (progreso.worktree) {
      await this.deps.git.volverACommit(
        progreso.worktree.ruta,
        progreso.worktree.ultimoCommit,
      );
    }
    // Si la interrupción fue a mitad de evaluar (VERIFY sin reintento),
    // se vuelve a RETRY sin contar el intento interrumpido.
    const estado = await this.deps.store.estado(runId);
    if (estado.estado === "VERIFY") {
      await this.deps.store.agregar(runId, {
        tipo: "reintento_programado",
        payload: { interrumpido: true, motivo: "reanudacion sin contar intento" },
      });
    }
    if (estado.estado === "WAITING_QUOTA") {
      const retomarEn = progreso.pausaCuota?.retomarEn ?? "IMPLEMENT";
      progreso.pausaCuota = undefined;
      await guardarProgreso(this.deps.fs, dirBatuta, runId, progreso);
      await this.deps.store.agregar(runId, {
        tipo: "ejecucion_reanudada",
        payload: { retomar_en: retomarEn, motivo: "reanudacion de cuota" },
      });
    }
    return this.continuarCon(dirBatuta, runId);
  }
}
