export const CORE_VERSION = "0.1.0";

export interface CoreInfo {
  name: string;
  version: string;
}

export function getCoreInfo(): CoreInfo {
  return {
    name: "@batuta/core",
    version: CORE_VERSION,
  };
}

export { AgentInputSchema } from "./agentContract.js";
export type { AgentInput } from "./agentContract.js";
export {
  AgentOutputJsonSchema,
  AgentOutputSchema,
  AgentRoleSchema,
  AgentStatusSchema,
  AGENT_ROLES,
  AGENT_STATUSES,
  ARCHITECT_STATUSES,
  ArchitectPlanOutputJsonSchema,
  ArchitectPlanOutputSchema,
  ArchitectSpecOutputJsonSchema,
  ArchitectSpecOutputSchema,
  ArchitectStatusSchema,
  calcularVeredictoEfectivo,
  consolidarVeredictoRonda,
  FINDING_SEVERITIES,
  FindingSeveritySchema,
  parseAgentInput,
  parseAgentOutput,
  parseArchitectPlanOutput,
  parseArchitectSpecOutput,
  parseReviewerOutput,
  parseScoutOutput,
  ReportedCheckSchema,
  REVIEW_VERDICTS,
  REVIEWER_ROLES,
  ReviewerOutputJsonSchema,
  ReviewerOutputSchema,
  ReviewerRoleSchema,
  ReviewFindingSchema,
  ReviewVerdictSchema,
  ScoutArchivoSchema,
  ScoutOutputJsonSchema,
  ScoutOutputSchema,
  TIPO_ESQUEMA_SALIDA_VALUES,
} from "./agentContract.js";
export type {
  AgentOutput,
  AgentRole,
  AgentStatus,
  ArchitectPlanOutput,
  ArchitectSpecOutput,
  ArchitectStatus,
  FindingSeverity,
  ReportedCheck,
  ReviewerOutput,
  ReviewerRole,
  ReviewFinding,
  ReviewVerdict,
  ScoutArchivo,
  ScoutOutput,
  TipoEsquemaSalida,
} from "./agentContract.js";
export {
  BatutaConfigSchema,
  DEFAULT_NOTIFICACIONES,
  DEFAULT_PATRONES_BD,
  DEFAULT_POLITICA_COMANDOS,
  DEFAULT_SANDBOX_DOCKER,
  dockerRequeridoPorConfig,
  GATE_AISLAMIENTO_VALUES,
  GATE_FASE_VALUES,
  GateAislamientoSchema,
  GateFaseSchema,
  loadBatutaConfig,
  parseBatutaConfig,
  parseBatutaConfigYaml,
  resolverAislamientoGate,
  resolverSandboxDocker,
  resolverTipoRunner,
  REVISION_AL_AGOTAR,
  REVISION_POLITICAS,
  RevisionAlAgotarSchema,
  RevisionConfigSchema,
  RevisionPoliticaSchema,
  SANDBOX_RED_VALUES,
  SandboxDockerSchema,
  SandboxRedSchema,
  ScoutConfigSchema,
  seleccionarGatesPorFase,
  sinGatesDeSubtarea,
} from "./config.js";
export type {
  BatutaConfig,
  Gate,
  GateAislamiento,
  GateFase,
  PoliticaComandos,
  RevisionAlAgotar,
  RevisionConfig,
  RevisionPolitica,
  SandboxDocker,
  SandboxRed,
  ScoutConfig,
} from "./config.js";
export {
  clasificarRiesgoComando,
  clasificarRiesgoComandoConMotivo,
  esPoliticaComandosPorDefecto,
  evaluarPoliticaComando,
} from "./politicaComandos.js";
export type {
  AccionPoliticaComando,
  EvaluacionPoliticaComando,
  RiesgoComando,
} from "./politicaComandos.js";
export {
  construirNombreArchivoSpec,
  extraerSlugSpec,
  persistirSpecEnRepo,
  siguienteNumeroSpec,
} from "./specsEnRepo.js";
export type { ResultadoPersistirSpec } from "./specsEnRepo.js";
export {
  MARCADOR_ENTORNO_REDACTADO,
  esReferenciaEntorno,
  redactarEntornoGates,
  resolverEntornoGates,
  sanitizarConfigPersistida,
  tieneValoresRedactados,
} from "./entornoGates.js";
export {
  CheckpointSchema,
  indiceDeCheckpoint,
  nombreCheckpoint,
  parseCheckpoint,
} from "./checkpoints.js";
export type { Checkpoint } from "./checkpoints.js";
export { leerRegistro, leerTextoRegistro, prefijoCompleto } from "./eventLog.js";
export type { LecturaRegistro } from "./eventLog.js";
export {
  MODELO_CAPTURA_POR_DEFECTO,
  VARIABLES_MODELO_CAPTURA,
  crearContextoCaptura,
  crearInputCaptura,
  modeloCapturaDesdeEntorno,
} from "./captura.js";
export {
  PROMPT_CAPTURA,
  PRESUPUESTO_CAPTURA_USD,
  TIMEOUT_CAPTURA_MS,
  construirLlamadaCaptura,
  ejecutarCapturaCruda,
} from "./capturaCruda.js";
export type {
  LlamadaCaptura,
  OpcionesCapturaCruda,
  ResultadoCapturaCruda,
  SalidaCrudaCaptura,
} from "./capturaCruda.js";
export {
  EVENT_TYPES,
  EventSchema,
  EventTypeSchema,
  parseEvent,
  parseEventLine,
  serializeEvent,
} from "./events.js";
export type { BatutaEvent, EventType } from "./events.js";
export {
  PlanSchema,
  detectarPlanSobreparticionado,
  parsePlan,
  SubtaskSchema,
  TaskComplexitySchema,
  TASK_COMPLEXITIES,
} from "./plan.js";
export type { DiagnosticoSobreparticion, Plan, Subtask, TaskComplexity } from "./plan.js";
export {
  AgenteCompletadoPayloadSchema,
  AprobacionPayloadSchema,
  EntradaRecibidaPayloadSchema,
  LimitePayloadSchema,
  PausaCuotaPayloadSchema,
  UsoCostoOpcionalPayloadSchema,
  applyEvent,
  esEstadoTerminal,
  estadoInicial,
  rebuildState,
} from "./reducer.js";
export type {
  AgenteCompletadoPayload,
  AprobacionPayload,
  EntradaRecibidaPayload,
  LimitePayload,
  PausaCuotaPayload,
  UsoCostoOpcionalPayload,
} from "./reducer.js";
export {
  dirCheckpoints,
  dirLogs,
  dirRun,
  dirRuns,
  generarRunId,
  InfoBloqueoSchema,
  parsearBloqueo,
  RunIdSchema,
  RunStore,
  rutaBloqueoRun,
  rutaEstado,
  rutaEventos,
} from "./runStore.js";
export type { InfoBloqueo, NuevoEvento, ResultadoRestore } from "./runStore.js";
export {
  detalleError,
  esNoEncontrado,
  existeProceso,
  obtenerHoraInicioProceso,
  relojSistema,
  sistemaArchivosNode,
} from "./sistema.js";
export type { Reloj, SistemaArchivos } from "./sistema.js";
export {
  PUERTAS,
  PuertaSchema,
  RUN_STATUSES,
  parseRunState,
  RunStateSchema,
  RunStatusSchema,
} from "./state.js";
export type { Puerta, RunState, RunStatus } from "./state.js";
export {
  formatZodError,
  stringifyIssuePath,
  VERSION_ESQUEMA_SOPORTADA,
  VersionEsquemaSchema,
} from "./validation.js";
export {
  BufferTruncado,
  construirEntornoLimpio,
  EjecutorComandosReal,
  matarArbolProcesos,
  separarComandoYArgumentos,
  VARIABLES_ENTORNO_PERMITIDAS,
} from "./commandRunner.js";
export type {
  EjecutorComandos,
  OpcionesEjecucionArgs,
  OpcionesEjecucionComando,
  ResultadoComando,
} from "./commandRunner.js";
export {
  construirArgsDockerRun,
  construirEntornoClienteDocker,
  filtrarEntornoParaContenedor,
  nombreVolumenNodeModulesParaWorktree,
  REGEX_CPUS_DOCKER,
  REGEX_NOMBRE_VAR_DOCKER,
  REGEX_USUARIO_DOCKER,
  REGEX_VOLUMEN_DOCKER,
  sanitizarNombreContenedor,
  validarImagenDocker,
  validarRutaMountDocker,
  VARIABLES_BLOQUEADAS_CONTENEDOR,
  VARIABLES_DOCKER_CLIENTE,
} from "./dockerArgs.js";
export type {
  EntornoContenedorFiltrado,
  ParamsArgsDockerRun,
} from "./dockerArgs.js";
export {
  asegurarVolumenNodeModules,
  crearEjecutorParaGate,
  crearEjecutorParaPreparacion,
  EjecutorDocker,
  verificarDockerDisponible,
  verificarYAsegurarDocker,
} from "./dockerRunner.js";
export type {
  OpcionesEjecutorDocker,
  ResultadoVerificacionDocker,
} from "./dockerRunner.js";
export {
  crearPayloadGate,
  ejecutarGates,
  GateEjecutadoPayloadSchema,
  GateOmitidoSchema,
  InformeGatesSchema,
  ResultadoGateSchema,
} from "./gatesRunner.js";
export type {
  GateEjecutadoPayload,
  GateOmitido,
  InformeGates,
  OpcionesEjecucionGates,
  ResultadoGate,
} from "./gatesRunner.js";
export {
  SALIDA_PERSISTIDA_MAX_BYTES,
  sanitizarPayloadPersistido,
  sanitizarSalidaPersistida,
} from "./salidaSegura.js";
export type { OpcionesSanitizarSalida } from "./salidaSegura.js";
export {
  coincideRutaProhibida,
  detectarSecretoEnLinea,
  evaluarDiff,
  normalizarRutaDiff,
  ofuscarSecretos,
} from "./diffPolicy.js";
export type {
  CambioArchivo,
  PoliticaDiff,
  TipoViolacionDiff,
  ViolacionDiff,
} from "./diffPolicy.js";
export {
  compararVersiones,
  esArchivoBinario,
  esLockfileExcluido,
  filtrarLockfilesDeDiff,
  IDENTIDAD_BATUTA_POR_DEFECTO,
  LIMITE_DIFF_BYTES_REVISION,
  LIMITE_SALIDA_OBTENER_DIFF_BYTES,
  LOCKFILES_EXCLUIDOS_DIFF,
  ModuloGitReal,
  parsearLineasAnadidasDiff,
  parsearNumstatZ,
  parsearWorktreesPorcelain,
  resolverDirectorioWorktrees,
  truncarDiffUtf8,
  VERSION_MINIMA_GIT,
} from "./git.js";
export type {
  InfoComprobacionesPrevias,
  InfoWorktree,
  ModuloGit,
  OpcionesCrearWorktree,
  OpcionesEliminarWorktree,
  OpcionesListarCambios,
  OpcionesObtenerDiff,
  ResultadoCommitSubtarea,
  ResultadoLimpiezaWorktree,
  WorktreeListado,
  WorktreesHuerfanos,
} from "./git.js";
export {
  INFORME_FALLO_MAX_CHARS,
  INFORME_FALLO_MAX_LINEAS,
  firmaFallo,
  recortarInformeFallo,
} from "./informeFallo.js";
export type { FalloEvaluacion } from "./informeFallo.js";
export { listarEjecuciones } from "./ejecuciones.js";
export { NotificadorNulo } from "./notificador.js";
export {
  asegurarUrlHttps,
  ocultarTokenTelegram,
} from "./httpSeguro.js";
export type { FetchLike } from "./httpSeguro.js";
export {
  crearTelegramNotifierDesdeEntorno,
  ENV_TELEGRAM_BOT_TOKEN,
  ENV_TELEGRAM_CHAT_ID,
  formatearMensajeTelegram,
  MAX_MENSAJE_TELEGRAM_CHARS,
  ORIGEN_TELEGRAM_API,
  TelegramNotifier,
} from "./telegramNotifier.js";
export type { TelegramNotifierOpciones } from "./telegramNotifier.js";
export {
  GuionLlamadaSchema,
  GuionSimuladoSchema,
  parseGuion,
  parseGuionJson,
  RunnerGuionado,
} from "./guionRunner.js";
export type { GuionLlamada, GuionSimulado } from "./guionRunner.js";
export type { Aviso, Notificador, TipoAviso } from "./notificador.js";
export { seleccionarModelo } from "./seleccionModelo.js";
export type { DecisionModelo } from "./seleccionModelo.js";
export { MotorFlujo } from "./motor.js";
export { hashContenido } from "./motorTipos.js";
export type {
  DependenciasMotor,
  OpcionesIniciar,
  PasoSiguiente,
  ProgresoMotor,
  ProgresoSubtarea,
  ResultadoMotor,
} from "./motorTipos.js";
export {
  progresoInicial,
  progresoInicialDesdeBrief,
  siguientePaso,
} from "./motorDecision.js";
export {
  construirPrompt,
  construirPromptArchitect,
  construirPromptCortoAgy,
  construirPromptCortoArchitectAgy,
  construirPromptCortoRevisorAgy,
  construirPromptRevisor,
  describirSubtarea,
} from "./motorPrompts.js";
export type {
  RutasContextoAgy,
  RutasContextoArchitectAgy,
  RutasContextoRevisorAgy,
} from "./motorPrompts.js";
export {
  asegurarExclusionBatuta,
  escribirContextoArchitectEnWorktree,
  escribirContextoEnWorktree,
  escribirContextoRevisorEnWorktree,
  resolverRutaExcludeGit,
} from "./motorContexto.js";
export type {
  ContextoArchitectWorktree,
  ContextoArchivosWorktree,
  ContextoRevisorWorktree,
  ResultadoContextoArchitect,
  ResultadoContextoArchivos,
  ResultadoContextoRevisor,
} from "./motorContexto.js";
export {
  comprobarLimites,
  emitirAdvertenciaCostos,
  fallarEjecucion,
  registrarUso,
} from "./motorLimites.js";
export {
  aprobarPuerta,
  limpiarWorktree,
  rechazarPuerta,
  revisarHashes,
  solicitarAprobacion,
  textoSolicitud,
} from "./motorAprobaciones.js";
export {
  ejecutarArchitectPlan,
  ejecutarArchitectSpec,
} from "./motorArchitect.js";
export { ejecutarScout, formatearContextoScout } from "./motorScout.js";
export { rutaScout } from "./motorRutas.js";
export {
  extraerSiguienteUrlLink,
  formatearBriefDesdeIssue,
  GithubIssueTaskSource,
  MAX_CUERPO_ISSUE_CHARS,
  MAX_PAGINAS_EVENTOS_ISSUE,
  ORIGEN_GITHUB_API,
} from "./taskSource.js";
export type {
  BriefExterno,
  GithubIssueTaskSourceOpciones,
  TaskSource,
} from "./taskSource.js";
export {
  condensarTextoDeterminista,
  construirResumenEventos,
  estimarTokens,
  extraerInvariantes,
  FACTOR_MARGEN_VENTANA,
  necesitaCondensacion,
} from "./motorCondensacion.js";
export {
  esRutaRelativaSegura,
  filtrarCambiosReales,
  huellaCambios,
} from "./motorSoloLectura.js";
export {
  calcularUsoRonda,
  claveGatesFinales,
  contarHallazgosPorSeveridad,
  formatearSeccionRevision,
  resumirCambiosSinDiff,
  tieneCambiosDeBd,
} from "./motorRevisionHelpers.js";
export type { UsoTotalRevision } from "./motorRevisionHelpers.js";
export {
  construirCorreccionPendiente,
  crearProgresoCorreccion,
  formatearFeedbackCorreccion,
  hayRegresionHallazgos,
  MAX_FEEDBACK_CORRECCION_CHARS,
  RUTAS_PROTEGIDAS_CORRECCION,
  seleccionarArchivosCorreccion,
  sumarUsoHistorialRevision,
} from "./motorCorreccion.js";
export { ejecutarRevision } from "./motorRevision.js";
export type { ResultadoEjecucionRevision } from "./motorRevision.js";
export type {
  ConteoHallazgos,
  CorreccionPendiente,
  MotivoDetencionRevision,
  ProgresoRevision,
  RegistroCorreccion,
  ResultadoRevisorPersistido,
} from "./motorTipos.js";
export {
  decidirRolReintento,
  ejecutarCorreccion,
  ejecutarSubtarea,
  evaluarExito,
  registrarFalloIntento,
} from "./motorSubtareas.js";
export type { OpcionesCorreccion } from "./motorSubtareas.js";
export { generarCierre, textoResumen } from "./motorResumen.js";
export {
  dirInformes,
  guardarProgreso,
  leerConfigRun,
  leerProgreso,
  leerReglasRepo,
  rutaBrief,
  rutaConfig,
  rutaEspera,
  rutaMotor,
  rutaPlan,
  rutaResumen,
  rutaSolicitud,
  rutaSpec,
} from "./motorRutas.js";
export {
  calcularCostoEstimado,
  cargarPlantillaPrompt,
  ClaudeCodeRunner,
  construirInvocacionClaudeCode,
  FakeRunner,
  interpolarPlantilla,
  MotivoFalloAgenteSchema,
  obtenerJsonSchemaSalida,
  parsearSalidaClaudeCode,
  validarSalidaSegunTipo,
  verificarPreflightClaudeCode,
} from "./agentRunner.js";
export type {
  AgentCallContext,
  AgentRunner,
  AgentRunResult,
  CapacidadesRunner,
  CostoEstimado,
  InvocacionClaudeCodeParams,
  LimitesLlamada,
  MotivoFalloAgente,
  PermisosRol,
  UsoAgente,
} from "./agentRunner.js";
export {
  construirInvocacionOpenCode,
  OpenCodeRunner,
  parsearSalidaOpenCode,
  resolverEjecutableOpenCode,
  verificarPreflightOpenCode,
} from "./openCodeRunner.js";
export type { InvocacionOpenCodeParams } from "./openCodeRunner.js";
export {
  resolverDentro,
  sanitizarTaskIdParaArchivo,
} from "./rutasSeguras.js";
export {
  AntigravityRunner,
  esVariableContextoAgyPermitida,
  esWorktreeValido,
  LIMITE_LONGITUD_PROMPT_AGY,
  LIMITE_SALIDA_BYTES_AGY,
  VARIABLES_CONTEXTO_AGY_PERMITIDAS,
} from "./antigravityRunner.js";
export {
  construirEntornoSesionAgy,
  obtenerVariablesSesionAgy,
  VARIABLES_ENTORNO_AGY,
} from "./entornoAgy.js";
export type {
  AntigravityRunnerConfig,
  AntigravityRunnerDeps,
} from "./antigravityRunner.js";
export {
  BACKOFF_BASE_USAGE_MS,
  BucketUsoSchema,
  CuotaManager,
  DatosUsoSchema,
  ErrorCuotaNoDisponible,
  evaluarCuota,
  GrupoUsoSchema,
  MAX_INTENTOS_USAGE,
  obtenerBucketsParaModelo,
  parsearRespuestaUso,
  RespuestaUsageAgySchema,
} from "./cuotaManager.js";
export type {
  BucketUso,
  DatosUso,
  EvaluacionCuota,
  GrupoUso,
  RespuestaUsageAgy,
} from "./cuotaManager.js";

