import type {
  AgentRole,
  FindingSeverity,
  ReviewFinding,
  ReviewerRole,
  ReviewVerdict,
} from "./agentContract.js";
import type { AgentRunner } from "./agentRunner.js";
import type { BatutaConfig } from "./config.js";
import type { EjecutorComandos } from "./commandRunner.js";
import type { ModuloGit, ResultadoLimpiezaWorktree } from "./git.js";
import type { Notificador } from "./notificador.js";
import type { Subtask } from "./plan.js";
import type { RunStore } from "./runStore.js";
import type { Reloj, SistemaArchivos } from "./sistema.js";
import type { Puerta } from "./state.js";
import { createHash } from "node:crypto";

/** Hash sha256 hex de un texto (aprobaciones H1/H2, sección 4). */
export function hashContenido(texto: string): string {
  return createHash("sha256").update(texto, "utf8").digest("hex");
}

/** Dependencias inyectables del motor (runner, Git, comandos, registro, reloj, avisos). */
export interface DependenciasMotor {
  runner: AgentRunner;
  git: ModuloGit;
  ejecutor: EjecutorComandos;
  store: RunStore;
  reloj: Reloj;
  notificador: Notificador;
  fs: SistemaArchivos;
  /** Plataforma del SO inyectada para evaluación de allowlist en diffPolicy. */
  plataforma?: NodeJS.Platform;
}

/** Resultado de una llamada al motor: por qué terminó y con qué datos. */
export type ResultadoMotor =
  | { resultado: "pausa-aprobacion"; runId: string; puerta: Puerta }
  | { resultado: "pausa-entrada"; runId: string; pregunta: string }
  | { resultado: "pausa-cuota"; runId: string; resetTime?: string | null; bucketIds?: string[] }
  | { resultado: "terminada"; runId: string }
  | { resultado: "fallida"; runId: string; motivo: string }
  | { resultado: "abortada"; runId: string; limpieza?: ResultadoLimpiezaWorktree };

/** Opciones para arrancar una ejecución con `brief.md` o con spec y plan escritos a mano. */
export interface OpcionesIniciar {
  config: BatutaConfig;
  briefContenido?: string;
  specContenido?: string;
  planContenido?: unknown;
  reglasRepo: string;
  directorioRepo: string;
  dirBatuta: string;
  refBase?: string;
  /** Ruta al `batuta.yaml` origen para recuperar en memoria valores redactados de `entorno_gates`. */
  configOrigenPath?: string;
}

/** Progreso persistido del motor (`motor.json` en la carpeta de la ejecución). */
export interface ProgresoSubtarea {
  id: string;
  intentos: number;
  firmas: string[];
  informes: string[];
  continuaciones: number;
  modelosUsados: string[];
  rolesUsados: AgentRole[];
  gatesFallidos: string[];
  tokens: number;
  usd: number;
  completada: boolean;
  commit: string | null;
  ultimaRespuesta?: string;
}

export interface ProgresoMotor {
  version: 1;
  runId: string;
  inicioIso: string;
  briefHash?: string;
  specHash: string;
  specRepoPath?: string;
  specRepoHash?: string;
  planHash: string;
  aprobaciones: Record<Puerta, { aprobada: boolean; hash?: string; pendiente?: string }>;
  subtareaIndice: number;
  totalSubtareas: number;
  subtareas: ProgresoSubtarea[];
  tokensAcumulados: number;
  usdAcumulado: number;
  usdDesconocido: boolean;
  advertenciaEmitida: boolean;
  preguntasUsadas: number;
  usoPorRol: Record<string, { llamadas: number; tokens: number; usd: number }>;
  gatesFallidosGlobal: string[];
  motivoFallo?: string;
  ultimaRespuestaArchitect?: string;
  /** Marca si el agente `scout` ya exploró el repositorio para este run (Hito 14). */
  scoutCompletado?: boolean;
  esperaEntrada?: {
    pregunta: string;
    subtareaId?: string;
    correccionId?: string;
    retomarEn?: import("./state.js").RunStatus;
  };
  pausaCuota?: { resetTime?: string | null; bucketIds?: string[]; modelo?: string; retomarEn?: import("./state.js").RunStatus };
  /** Estado persistido de gates finales y revisores independientes (Hito 12). */
  revision?: ProgresoRevision;
  /** Historial de rondas previas de revisión cuando corre política `corregir` (Hito 12b). */
  historialRevisiones?: ProgresoRevision[];
  /** Registro de correcciones `REV-FIX-<N>` intentadas, aplicadas, revertidas u omitidas. */
  correccionesEjecutadas?: RegistroCorreccion[];
  /** Corrección sintética pendiente de ejecutar desde `CHECKPOINT` (sin mutar `plan.json`). */
  correccionPendiente?: CorreccionPendiente;
  /** Estado de reintentos/uso de la corrección pendiente. */
  correccionSubtarea?: ProgresoSubtarea;
  /** Referencia al `batuta.yaml` origen y su SHA-256 si `entorno_gates` contenía literales redactados. */
  configOrigen?: { ruta: string; hash: string };
  worktree: {
    ruta: string;
    rama: string;
    commitBase: string;
    ultimoCommit: string;
  } | null;
}

/** Resultado persistido de un revisor individual en `motor.json` (Hito 12). */
export interface ResultadoRevisorPersistido {
  rol: ReviewerRole;
  estado: "completado" | "omitido";
  motivo?: string;
  modelo?: string;
  veredictoDeclarado?: ReviewVerdict;
  veredictoEfectivo?: ReviewVerdict;
  resumen?: string;
  hallazgos?: ReviewFinding[];
  tokensEntrada: number;
  tokensSalida: number;
  usd: number;
  usdDesconocido?: boolean;
  duracionMs: number;
  intentos: number;
  rutaLog?: string;
}

/** Motivo por el que se detuvo el ciclo de revisión/corrección (Hito 12b). */
export type MotivoDetencionRevision =
  | "aprobado"
  | "max_correcciones"
  | "regresion"
  | "gates_fallidos"
  | "sin_archivos_validos";

/** Progreso persistido de la fase de revisión independiente (`CHECKPOINT → REVIEW`). */
export interface ProgresoRevision {
  gatesFinalesClave?: string;
  ronda: number;
  commitRevisado: string;
  rondaCompletada: boolean;
  resultados: ResultadoRevisorPersistido[];
  veredictoConsolidado?: ReviewVerdict;
  informeRuta?: string;
  motivoDetencion?: MotivoDetencionRevision;
}

/** Trazabilidad de una corrección automática `REV-FIX-<N>` (Hito 12b). */
export interface RegistroCorreccion {
  id: string;
  rondaOrigen: number;
  commitPreFix: string;
  commitResultado: string | null;
  estado: "aplicada" | "revertida" | "fallida" | "omitida";
  motivo?: string;
}

/** Subtarea sintética de corrección pendiente de ejecutar sin mutar `plan.json`. */
export interface CorreccionPendiente {
  subtarea: Subtask;
  rondaOrigen: number;
  commitPreFix: string;
  informeOrigen: string;
  feedback: string;
}

/** Resumen de conteos de hallazgos por severidad. */
export type ConteoHallazgos = Record<FindingSeverity, number>;

/** Paso siguiente puro (pauta del planificador): decisión sin efectos. */
export type PasoSiguiente =
  | { paso: "solicitar-aprobacion"; puerta: Puerta }
  | { paso: "emitir-spec" }
  | { paso: "emitir-plan" }
  | { paso: "ejecutar-subtarea"; indice: number }
  | { paso: "ejecutar-correccion" }
  | { paso: "generar-cierre" }
  | { paso: "esperar-aprobacion"; puerta: Puerta }
  | { paso: "esperar-entrada"; pregunta: string }
  | { paso: "esperar-cuota"; resetTime?: string | null; bucketIds?: string[] }
  | { paso: "terminada"; estado: "DONE" | "FAILED" | "ABORTED" };
