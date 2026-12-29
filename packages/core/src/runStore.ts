import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { pid } from "node:process";
import { z } from "zod";
import type { AgentRole } from "./agentContract.js";
import {
  indiceDeCheckpoint,
  nombreCheckpoint,
  parseCheckpoint,
  type Checkpoint,
} from "./checkpoints.js";
import { leerRegistro, leerTextoRegistro, prefijoCompleto } from "./eventLog.js";
import type { LecturaRegistro } from "./eventLog.js";
import type { BatutaEvent, EventType } from "./events.js";
import { parseEvent, serializeEvent } from "./events.js";
import { applyEvent, esEstadoTerminal, estadoInicial, rebuildState } from "./reducer.js";
import { sanitizarPayloadPersistido } from "./salidaSegura.js";
import { parseRunState, type RunState } from "./state.js";
import type { Reloj, SistemaArchivos } from "./sistema.js";
import {
  detalleError,
  esNoEncontrado,
  existeProceso,
  obtenerHoraInicioProceso,
  relojSistema,
  sistemaArchivosNode,
} from "./sistema.js";

/** Identificador de ejecución `RUN-AAAA-MM-DD-NNN` (sección 19). */
export const RunIdSchema = z.string().regex(/^RUN-\d{4}-\d{2}-\d{2}-\d{3,}$/);

/** Evento a agregar: el almacén completa id, run_id y ts. */
export interface NuevoEvento {
  tipo: EventType;
  paso?: string;
  agente?: AgentRole;
  payload?: Record<string, unknown>;
  parent_id?: string;
}

/** Resultado de restaurar una ejecución tras una caída. */
export interface ResultadoRestore {
  estado: RunState;
  /** Verdadero si se partió del último checkpoint válido. */
  desdeCheckpoint: boolean;
  /** Verdadero si se descartó una última línea cortada. */
  colaDescartada: boolean;
  /** Eventos reproducidos sobre el checkpoint (0 si se reconstruyó todo). */
  eventosReproducidos: number;
}

/** Estructura en disco por ejecución (sección 6), bajo `<dirBatuta>/`. */
export function dirRuns(dirBatuta: string): string {
  return join(dirBatuta, "runs");
}

export function dirRun(dirBatuta: string, runId: string): string {
  return join(dirRuns(dirBatuta), runId);
}

export function rutaEventos(dirBatuta: string, runId: string): string {
  return join(dirRun(dirBatuta, runId), "events.jsonl");
}

export function rutaEstado(dirBatuta: string, runId: string): string {
  return join(dirRun(dirBatuta, runId), "state.json");
}

export function dirCheckpoints(dirBatuta: string, runId: string): string {
  return join(dirRun(dirBatuta, runId), "checkpoints");
}

export function dirLogs(dirBatuta: string, runId: string): string {
  return join(dirRun(dirBatuta, runId), "logs");
}

function rutaBloqueo(dirBatuta: string, runId: string): string {
  return join(dirRun(dirBatuta, runId), ".lock");
}

/** Ruta del bloqueo de escritor único (para limpiar un bloqueo obsoleto). */
export function rutaBloqueoRun(dirBatuta: string, runId: string): string {
  return rutaBloqueo(dirBatuta, runId);
}

/**
 * Genera el siguiente `RUN-AAAA-MM-DD-NNN` (función pura, sin reloj ni
 * disco): fecha UTC del día y secuencial NNN sobre los ids existentes de
 * ese día (001 si no hay ninguno). La fecha UTC evita que el mismo
 * instante genere ids distintos según la zona horaria.
 */
export function generarRunId(
  fecha: string | Date,
  existentes: readonly string[],
): string {
  const instante = typeof fecha === "string" ? new Date(fecha) : fecha;
  if (Number.isNaN(instante.getTime())) {
    throw new Error("generarRunId: fecha inválida");
  }
  const dia = [
    String(instante.getUTCFullYear()),
    String(instante.getUTCMonth() + 1).padStart(2, "0"),
    String(instante.getUTCDate()).padStart(2, "0"),
  ].join("-");
  const prefijo = `RUN-${dia}-`;
  let maximo = 0;
  for (const id of existentes) {
    if (id.startsWith(prefijo)) {
      const secuencial = Number.parseInt(id.slice(prefijo.length), 10);
      if (!Number.isNaN(secuencial)) {
        maximo = Math.max(maximo, secuencial);
      }
    }
  }
  return RunIdSchema.parse(`${prefijo}${String(maximo + 1).padStart(3, "0")}`);
}

/** Id de evento ordenable en el tiempo: `E-000001`, … (ver ADR 010). */
function idEvento(indice: number): string {
  return `E-${String(indice).padStart(6, "0")}`;
}

/**
 * Escritura atómica: vuelca a `destino.tmp` y renombra. Los lectores nunca
 * ven un `state.json` o checkpoint a medias aunque el proceso caiga.
 */
async function escrituraAtomica(
  fs: SistemaArchivos,
  destino: string,
  datos: string,
): Promise<void> {
  const tmp = `${destino}.tmp`;
  await fs.escribirArchivo(tmp, datos);
  await fs.renombrar(tmp, destino);
}

/** Información guardada en el archivo `.lock` de una ejecución. */
export interface InfoBloqueo {
  pid: number;
  equipo: string;
  hora: string;
  /** Marca de inicio del proceso dueño del lock (detecta reciclaje de PID). */
  hora_inicio_proceso?: string;
}

export const InfoBloqueoSchema = z.strictObject({
  pid: z.number().int().positive(),
  equipo: z.string().min(1),
  hora: z.string().min(1),
  hora_inicio_proceso: z.string().min(1).optional(),
});

/**
 * Parsea el contenido de un archivo `.lock`. Admite el formato JSON con
 * `{ pid, equipo, hora }` y tolera un número suelto (formato previo del hito 2).
 */
export function parsearBloqueo(
  texto: string,
  equipoFallback = "",
): InfoBloqueo | null {
  try {
    const obj = JSON.parse(texto) as unknown;
    const resultado = InfoBloqueoSchema.safeParse(obj);
    if (resultado.success) {
      return resultado.data;
    }
  } catch {
    const pidNum = Number.parseInt(texto.trim(), 10);
    if (!Number.isNaN(pidNum) && pidNum > 0) {
      return {
        pid: pidNum,
        equipo: equipoFallback,
        hora: "",
      };
    }
  }
  return null;
}

export interface OpcionesBloqueo {
  reloj?: Reloj;
  comprobarProceso?: (pid: number) => boolean;
  equipo?: string;
  obtenerInicioProceso?: (pid: number) => Promise<string | null>;
}

/**
 * Garantía de escritor único por ejecución: un archivo `.lock` con el PID,
 * la hora de inicio del proceso (si está disponible), el equipo y la hora.
 * Si ya existe:
 * - Si es de otro equipo: falla con un mensaje claro.
 * - Si es del mismo equipo y el proceso sigue vivo con la misma hora de inicio
 *   (o sin poder verificar reciclaje): falla con un mensaje claro.
 * - Si el proceso ya no existe o el PID fue reciclado (distinta hora de inicio):
 *   se considera obsoleto, se recupera y se deja constancia en el registro.
 * El bloqueo se libera siempre en el `finally`.
 */
async function conBloqueo<T>(
  fs: SistemaArchivos,
  bloqueo: string,
  operacion: (recuperado?: InfoBloqueo) => Promise<T>,
  opciones?: OpcionesBloqueo,
): Promise<T> {
  const reloj = opciones?.reloj ?? relojSistema;
  const comprobar = opciones?.comprobarProceso ?? existeProceso;
  const obtenerInicio = opciones?.obtenerInicioProceso ?? obtenerHoraInicioProceso;
  const equipoActual = opciones?.equipo ?? hostname();
  const inicioPropio = await obtenerInicio(pid);
  const infoActual: InfoBloqueo = {
    pid,
    equipo: equipoActual,
    hora: reloj.ahoraIso(),
    ...(inicioPropio !== null && inicioPropio.length > 0
      ? { hora_inicio_proceso: inicioPropio }
      : {}),
  };

  let recuperado: InfoBloqueo | undefined;

  try {
    await fs.escribirExclusivo(bloqueo, JSON.stringify(infoActual));
  } catch {
    let contenido: string;
    try {
      contenido = await fs.leerArchivo(bloqueo);
    } catch (errorLectura) {
      throw new Error(
        `No se pudo adquirir el bloqueo ${bloqueo} y falló al leerlo: ${detalleError(errorLectura)}`,
      );
    }

    const infoExistente = parsearBloqueo(contenido, equipoActual);
    if (!infoExistente) {
      throw new Error(
        `No se pudo adquirir el bloqueo ${bloqueo}: datos corruptos en el archivo. Si es obsoleto, bórralo manualmente.`,
      );
    }

    if (infoExistente.equipo !== "" && infoExistente.equipo !== equipoActual) {
      throw new Error(
        `No se pudo adquirir el bloqueo ${bloqueo}: pertenece al equipo "${infoExistente.equipo}" (PID ${infoExistente.pid}, hora ${infoExistente.hora}). Solo puede recuperarse en el mismo equipo (${equipoActual}).`,
      );
    }

    if (comprobar(infoExistente.pid)) {
      let pidReciclado = false;
      if (infoExistente.hora_inicio_proceso !== undefined) {
        const inicioExistenteActual = await obtenerInicio(infoExistente.pid);
        if (
          inicioExistenteActual !== null &&
          inicioExistenteActual !== infoExistente.hora_inicio_proceso
        ) {
          pidReciclado = true;
        }
      }
      if (!pidReciclado) {
        throw new Error(
          `No se pudo adquirir el bloqueo ${bloqueo}: el proceso ${infoExistente.pid} en este equipo (${infoExistente.equipo || equipoActual}) sigue activo (bloqueo creado a las ${infoExistente.hora}).`,
        );
      }
    }

    // El proceso ya no existe en el mismo equipo: se considera obsoleto y se recupera.
    recuperado = infoExistente;
    await fs.escribirArchivo(bloqueo, JSON.stringify(infoActual));
  }

  try {
    return await operacion(recuperado);
  } finally {
    try {
      await fs.borrar(bloqueo);
    } catch {
      // Ignorar si el archivo ya fue borrado
    }
  }
}

function hashTexto(texto: string): string {
  return createHash("sha256").update(texto, "utf8").digest("hex");
}

interface EntradaCacheEstado {
  longitud: number;
  hashPrefijo: string;
  numEventos: number;
  estado: RunState;
}

/**
 * Almacén de una ejecución sobre `<dirBatuta>/runs/<run_id>/` con
 * `events.jsonl`, `state.json`, `checkpoints/` y `logs/`. Recibe el sistema
 * de archivos y el reloj inyectados; por defecto usa los del sistema.
 */
export class RunStore {
  private readonly cacheEstado = new Map<string, EntradaCacheEstado>();

  constructor(
    private readonly dirBatuta: string,
    private readonly fs: SistemaArchivos = sistemaArchivosNode,
    private readonly reloj: Reloj = relojSistema,
    private readonly comprobarProceso: (pid: number) => boolean = existeProceso,
    private readonly equipo: string = hostname(),
    private readonly obtenerInicioProceso: (pid: number) => Promise<string | null> = obtenerHoraInicioProceso,
  ) {}

  /**
   * Resuelve el estado y número de eventos desde `events.jsonl` aprovechando
   * una caché en memoria validada por longitud y SHA-256 del prefijo (WP-19).
   * Si el registro cambió o se encogió externamente, reconstruye desde cero.
   */
  private resolverEstadoRegistro(
    runId: string,
    texto: string,
  ): { estado: RunState; numEventos: number; truncado: boolean } {
    const completo = texto === "" || texto.endsWith("\n");
    const prefijo = completo ? texto : prefijoCompleto(texto);
    const truncado = !completo;

    const cache = this.cacheEstado.get(runId);
    if (cache && cache.numEventos > 0) {
      if (
        prefijo.length === cache.longitud &&
        hashTexto(prefijo) === cache.hashPrefijo
      ) {
        return { estado: cache.estado, numEventos: cache.numEventos, truncado };
      }
      if (
        prefijo.length > cache.longitud &&
        hashTexto(prefijo.slice(0, cache.longitud)) === cache.hashPrefijo
      ) {
        try {
          const sufijo = prefijo.slice(cache.longitud);
          const lecturaSufijo = leerTextoRegistro(sufijo);
          let estado = cache.estado;
          for (const evento of lecturaSufijo.eventos) {
            estado = applyEvent(estado, evento);
          }
          const numEventos = cache.numEventos + lecturaSufijo.eventos.length;
          this.cacheEstado.set(runId, {
            longitud: prefijo.length,
            hashPrefijo: hashTexto(prefijo),
            numEventos,
            estado,
          });
          return { estado, numEventos, truncado };
        } catch (error) {
          // Si falló el sufijo por línea inválida, re-validar desde cero para
          // reportar el número de línea global exacto; en transición imposible
          // invalida la caché y relanza.
          this.cacheEstado.delete(runId);
          if (error instanceof Error && /línea \d+/.test(error.message)) {
            const lecturaCompleta = leerTextoRegistro(texto);
            const estadoCompleto = rebuildState(lecturaCompleta.eventos);
            return {
              estado: estadoCompleto,
              numEventos: lecturaCompleta.eventos.length,
              truncado: lecturaCompleta.truncado,
            };
          }
          throw error;
        }
      }
    }

    const lectura = leerTextoRegistro(texto);
    const estado = rebuildState(lectura.eventos);
    if (lectura.eventos.length > 0 && !lectura.truncado) {
      this.cacheEstado.set(runId, {
        longitud: prefijo.length,
        hashPrefijo: hashTexto(prefijo),
        numEventos: lectura.eventos.length,
        estado,
      });
    } else {
      this.cacheEstado.delete(runId);
    }
    return { estado, numEventos: lectura.eventos.length, truncado: lectura.truncado };
  }

  private conBloqueoRun<T>(
    runId: string,
    operacion: (recuperado?: InfoBloqueo) => Promise<T>,
  ): Promise<T> {
    return conBloqueo(
      this.fs,
      rutaBloqueo(this.dirBatuta, runId),
      operacion,
      {
        reloj: this.reloj,
        comprobarProceso: this.comprobarProceso,
        equipo: this.equipo,
        obtenerInicioProceso: this.obtenerInicioProceso,
      },
    );
  }

  /**
   * Crea la ejecución: genera el run_id, crea la estructura en disco,
   * agrega `ejecucion_iniciada` como primer evento y escribe el estado.
   */
  async iniciarEjecucion(): Promise<string> {
    const ahora = this.reloj.ahoraIso();
    let existentes: string[] = [];
    try {
      existentes = await this.fs.listarDir(dirRuns(this.dirBatuta));
    } catch (error) {
      if (!esNoEncontrado(error)) throw error;
    }
    const runId = generarRunId(ahora, existentes);
    await this.fs.crearDir(dirRun(this.dirBatuta, runId));
    await this.fs.crearDir(dirCheckpoints(this.dirBatuta, runId));
    await this.fs.crearDir(dirLogs(this.dirBatuta, runId));
    const primero = parseEvent({
      version_esquema: 1,
      id: idEvento(1),
      run_id: runId,
      ts: ahora,
      tipo: "ejecucion_iniciada",
      payload: {},
    });
    const lineaPrimero = `${serializeEvent(primero)}\n`;
    await this.fs.agregarArchivo(
      rutaEventos(this.dirBatuta, runId),
      lineaPrimero,
    );
    const estado: RunState = { ...estadoInicial(runId), actualizada_en: ahora };
    await escrituraAtomica(
      this.fs,
      rutaEstado(this.dirBatuta, runId),
      JSON.stringify(estado),
    );
    this.cacheEstado.set(runId, {
      longitud: lineaPrimero.length,
      hashPrefijo: hashTexto(lineaPrimero),
      numEventos: 1,
      estado,
    });
    return runId;
  }

  /**
   * Agrega un evento validado al registro (nunca reescribe lo anterior).
   * Valida el esquema, comprueba la transición con el reductor y actualiza
   * `state.json` de forma atómica. Si la última línea está cortada por una
   * caída, falla y pide `restaurar` primero en vez de soldar bytes rotos.
   */
  async agregar(runId: string, nuevo: NuevoEvento): Promise<BatutaEvent> {
    return this.conBloqueoRun(runId, async (recuperado) => {
      const ruta = rutaEventos(this.dirBatuta, runId);
      let texto: string;
      try {
        texto = await this.fs.leerArchivo(ruta);
      } catch (error) {
        if (esNoEncontrado(error)) {
          throw new Error(
            `No existe el registro de ${runId} (¿falta iniciarEjecucion?)`,
          );
        }
        throw error;
      }
      const resuelto = this.resolverEstadoRegistro(runId, texto);
      if (resuelto.truncado) {
        throw new Error(
          `events.jsonl de ${runId} termina en una línea cortada: ejecuta restaurar antes de continuar`,
        );
      }
      let textoActual = texto;
      let estadoBase = resuelto.estado;
      let numEventos = resuelto.numEventos;
      if (recuperado) {
        try {
          await this.fs.agregarArchivo(
            join(dirLogs(this.dirBatuta, runId), "bloqueos.log"),
            `[${this.reloj.ahoraIso()}] Bloqueo obsoleto recuperado: PID ${recuperado.pid} en ${recuperado.equipo} (creado ${recuperado.hora})\n`,
          );
        } catch {
          // Ignorar si falla la escritura del log auxiliar
        }
        const reanudacion = parseEvent({
          version_esquema: 1,
          id: idEvento(numEventos + 1),
          run_id: runId,
          ts: this.reloj.ahoraIso(),
          tipo: "ejecucion_reanudada",
          payload: {
            motivo: "bloqueo_obsoleto_recuperado",
            bloqueo_obsoleto_recuperado: recuperado,
          },
        });
        const lineaReanudacion = `${serializeEvent(reanudacion)}\n`;
        estadoBase = applyEvent(estadoBase, reanudacion);
        await this.fs.agregarArchivo(ruta, lineaReanudacion);
        textoActual += lineaReanudacion;
        numEventos += 1;
        this.cacheEstado.set(runId, {
          longitud: textoActual.length,
          hashPrefijo: hashTexto(textoActual),
          numEventos,
          estado: estadoBase,
        });
      }
      const evento = parseEvent({
        version_esquema: 1,
        id: idEvento(numEventos + 1),
        run_id: runId,
        ts: this.reloj.ahoraIso(),
        paso: nuevo.paso,
        agente: nuevo.agente,
        payload: sanitizarPayloadPersistido(nuevo.payload ?? {}),
        parent_id: nuevo.parent_id,
        tipo: nuevo.tipo,
      });
      const estado = applyEvent(estadoBase, evento);
      const lineaEvento = `${serializeEvent(evento)}\n`;
      await this.fs.agregarArchivo(ruta, lineaEvento);
      await escrituraAtomica(
        this.fs,
        rutaEstado(this.dirBatuta, runId),
        JSON.stringify(estado),
      );
      textoActual += lineaEvento;
      this.cacheEstado.set(runId, {
        longitud: textoActual.length,
        hashPrefijo: hashTexto(textoActual),
        numEventos: numEventos + 1,
        estado,
      });
      return evento;
    });
  }

  /** Lee y valida todo el registro; informa si descartó la última línea. */
  leer(runId: string): Promise<LecturaRegistro> {
    return leerRegistro(this.fs, rutaEventos(this.dirBatuta, runId));
  }

  /**
   * Devuelve el estado, con el registro como fuente de verdad: si
   * `state.json` falta se reconstruye; si discrepa del registro, gana el
   * registro y se sobrescribe.
   */
  async estado(runId: string): Promise<RunState> {
    let texto: string;
    try {
      texto = await this.fs.leerArchivo(rutaEventos(this.dirBatuta, runId));
    } catch (error) {
      if (esNoEncontrado(error)) {
        texto = "";
      } else {
        throw error;
      }
    }
    const resuelto = this.resolverEstadoRegistro(runId, texto);
    if (resuelto.truncado) {
      throw new Error(
        `events.jsonl de ${runId} termina en una línea cortada: ejecuta restaurar antes de leer el estado`,
      );
    }
    const reconstruido = resuelto.estado;
    const ruta = rutaEstado(this.dirBatuta, runId);
    let guardado: string;
    try {
      guardado = await this.fs.leerArchivo(ruta);
    } catch (error) {
      if (!esNoEncontrado(error)) throw error;
      await escrituraAtomica(this.fs, ruta, JSON.stringify(reconstruido));
      return reconstruido;
    }
    let valido: RunState;
    try {
      valido = parseRunState(JSON.parse(guardado) as unknown);
    } catch {
      await escrituraAtomica(this.fs, ruta, JSON.stringify(reconstruido));
      return reconstruido;
    }
    if (JSON.stringify(valido) !== JSON.stringify(reconstruido)) {
      await escrituraAtomica(this.fs, ruta, JSON.stringify(reconstruido));
      return reconstruido;
    }
    return valido;
  }

  /**
   * Guarda un checkpoint al completar una subtarea: estado serializado,
   * índice del último evento incluido y commit opaco (null hasta el hito 4).
   */
  async checkpoint(
    runId: string,
    commit: string | null,
  ): Promise<Checkpoint> {
    return this.conBloqueoRun(runId, async () => {
      let texto: string;
      try {
        texto = await this.fs.leerArchivo(rutaEventos(this.dirBatuta, runId));
      } catch (error) {
        if (esNoEncontrado(error)) {
          texto = "";
        } else {
          throw error;
        }
      }
      const resuelto = this.resolverEstadoRegistro(runId, texto);
      if (resuelto.truncado) {
        throw new Error(
          `events.jsonl de ${runId} termina en una línea cortada: ejecuta restaurar antes de guardar el checkpoint`,
        );
      }
      const punto: Checkpoint = {
        version_esquema: 1,
        run_id: runId,
        ultimo_evento: resuelto.numEventos,
        estado: resuelto.estado,
        commit,
      };
      await escrituraAtomica(
        this.fs,
        join(dirCheckpoints(this.dirBatuta, runId), nombreCheckpoint(punto.ultimo_evento)),
        JSON.stringify(punto),
      );
      return punto;
    });
  }

  /**
   * Restaura tras una caída: descarta la última línea cortada (los únicos
   * bytes que se reescriben, pues nunca fueron un evento válido), parte
   * del último checkpoint válido y reproduce los eventos posteriores,
   * registrando `ejecucion_reanudada`. Deja `state.json` reconstruido.
   * Si el registro ya está en estado terminal no hay nada que continuar:
   * no agrega el evento de reanudación y devuelve el estado tal cual.
   */
  async restaurar(runId: string): Promise<ResultadoRestore> {
    return this.conBloqueoRun(runId, async (recuperado) => {
      const ruta = rutaEventos(this.dirBatuta, runId);
      let texto: string;
      try {
        texto = await this.fs.leerArchivo(ruta);
      } catch (error) {
        if (esNoEncontrado(error)) {
          throw new Error(
            `No existe el registro de ${runId} (¿falta iniciarEjecucion?)`,
          );
        }
        throw error;
      }
      if (recuperado) {
        try {
          await this.fs.agregarArchivo(
            join(dirLogs(this.dirBatuta, runId), "bloqueos.log"),
            `[${this.reloj.ahoraIso()}] Bloqueo obsoleto recuperado: PID ${recuperado.pid} en ${recuperado.equipo} (creado ${recuperado.hora})\n`,
          );
        } catch {
          // Ignorar si falla el log auxiliar
        }
      }
      const lectura = leerTextoRegistro(texto);
      this.cacheEstado.delete(runId);
      if (lectura.truncado) {
        await this.fs.escribirArchivo(ruta, prefijoCompleto(texto));
      }
      const eventos = lectura.eventos;
      let nombres: string[] = [];
      try {
        nombres = await this.fs.listarDir(dirCheckpoints(this.dirBatuta, runId));
      } catch (error) {
        if (!esNoEncontrado(error)) throw error;
      }
      let base: RunState | null = null;
      let desde = 1;
      for (const nombre of nombres) {
        if (indiceDeCheckpoint(nombre) === null) continue;
        const punto = await this.leerCheckpoint(runId, nombre);
        if (punto === null || punto.run_id !== runId) continue;
        if (punto.ultimo_evento > eventos.length) continue;
        if (base === null || punto.ultimo_evento > desde) {
          base = punto.estado;
          desde = punto.ultimo_evento;
        }
      }
      let estado: RunState;
      if (base === null) {
        estado = rebuildState(eventos);
      } else {
        estado = base;
        eventos.slice(desde).forEach((evento: BatutaEvent): void => {
          estado = applyEvent(estado, evento);
        });
      }
      if (esEstadoTerminal(estado.estado)) {
        await escrituraAtomica(
          this.fs,
          rutaEstado(this.dirBatuta, runId),
          JSON.stringify(estado),
        );
        return {
          estado,
          desdeCheckpoint: base !== null,
          colaDescartada: lectura.truncado,
          eventosReproducidos: eventos.length - desde,
        };
      }
      const payload: Record<string, unknown> = {
        eventos_reproducidos: eventos.length - desde,
      };
      if (recuperado) {
        payload.bloqueo_obsoleto_recuperado = recuperado;
      }
      const reanudacion = parseEvent({
        version_esquema: 1,
        id: idEvento(eventos.length + 1),
        run_id: runId,
        ts: this.reloj.ahoraIso(),
        tipo: "ejecucion_reanudada",
        payload,
      });
      await this.fs.agregarArchivo(ruta, `${serializeEvent(reanudacion)}\n`);
      estado = applyEvent(estado, reanudacion);
      await escrituraAtomica(
        this.fs,
        rutaEstado(this.dirBatuta, runId),
        JSON.stringify(estado),
      );
      return {
        estado,
        desdeCheckpoint: base !== null,
        colaDescartada: lectura.truncado,
        eventosReproducidos: eventos.length - desde,
      };
    });
  }

  private async leerCheckpoint(
    runId: string,
    nombre: string,
  ): Promise<Checkpoint | null> {
    try {
      const texto = await this.fs.leerArchivo(
        join(dirCheckpoints(this.dirBatuta, runId), nombre),
      );
      return parseCheckpoint(JSON.parse(texto) as unknown);
    } catch {
      return null;
    }
  }
}
