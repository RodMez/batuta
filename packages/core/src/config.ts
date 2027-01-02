import { readFile } from "node:fs/promises";
import { z } from "zod";
import { parse as parseYaml } from "yaml";
import { ReviewerRoleSchema } from "./agentContract.js";
import { formatZodError, VersionEsquemaSchema } from "./validation.js";

/**
 * Alias de modelo con nombre completo, ventana y precios opcionales
 * (sección 3.4). Sin `entrada`/`salida` el costo en USD no se puede
 * calcular; un hito posterior hará que el preflight lo advierta.
 */
export const ModeloPrecioSchema = z.strictObject({
  modelo: z.string().min(1),
  entrada: z.number().min(0).optional(),
  salida: z.number().min(0).optional(),
  ventana: z.number().int().positive(),
});

/** Asignación de alias por rol (secciones 3.4 y 7). */
export const ModelosPorRolSchema = z.strictObject({
  scout: z.string().min(1),
  resumenes: z.string().min(1),
  architect: z.string().min(1),
  "software-engineer": z.strictObject({
    baja: z.string().min(1),
    media: z.string().min(1),
    alta: z.string().min(1),
  }),
  debugger: z.string().min(1),
  revisores: z.string().min(1),
});

/** Límites duros de la ejecución (secciones 7 y 8). */
export const LimitesSchema = z.strictObject({
  intentos_por_subtarea: z.number().int().positive(),
  tokens_por_ejecucion: z.number().int().positive(),
  minutos_por_ejecucion: z.number().positive(),
  lineas_de_diff_max: z.number().int().positive(),
  usd_por_agente: z.number().positive(),
  pasos_por_agente: z.number().int().positive(),
  timeout_comando_seg: z.number().positive(),
  /** Máximo de preguntas bloqueantes por ejecución (sección 4, hito 6). */
  preguntas_bloqueantes: z.number().int().positive().default(3),
  /** Máximo de continuaciones por subtarea (sección 5, hito 6). */
  continuaciones_por_subtarea: z.number().int().nonnegative().default(2),
  /** Timeout para los comandos de `preparacion` en segundos (hito 6). */
  timeout_preparacion_seg: z.number().positive().default(600),
  /**
   * Tope en dólares por ejecución, opcional y sin valor por defecto.
   * Solo se aplica cuando los precios de los alias son conocidos;
   * sin precios solo se controla por tokens (con evento de advertencia).
   */
  usd_por_ejecucion: z.number().positive().optional(),
});

/** Gates humanos H0–H3 (secciones 4 y 7). */
export const AprobacionesSchema = z.strictObject({
  H0_inicio: z.boolean(),
  H1_spec: z.boolean(),
  H2_plan: z.boolean(),
  H3_merge: z.boolean(),
});

export const GATE_FASE_VALUES = ["subtarea", "final", "ambas"] as const;

export const GateFaseSchema = z.enum(GATE_FASE_VALUES);

export type GateFase = z.infer<typeof GateFaseSchema>;

export const GATE_AISLAMIENTO_VALUES = ["host", "docker"] as const;

export const GateAislamientoSchema = z.enum(GATE_AISLAMIENTO_VALUES);

export type GateAislamiento = z.infer<typeof GateAislamientoSchema>;

/**
 * Gate de verificación (secciones 3.5, 7 y 18). Forma canónica de objeto
 * con nombre, comando y timeout; la lista de cadenas de la sección 7
 * se considera una abreviatura documental y no se acepta como config.
 * `fase` es opcional (ADR 028): omitida equivale a `"subtarea"` para
 * preservar el comportamiento histórico sin duplicar gates existentes.
 * `aislamiento` es opcional (ADR 041): omitido hereda `sandbox_docker.habilitado`.
 */
export const GateSchema = z.strictObject({
  nombre: z.string().min(1),
  comando: z.string().min(1),
  timeout_seg: z.number().positive(),
  fase: GateFaseSchema.optional(),
  aislamiento: GateAislamientoSchema.optional(),
});

export const SANDBOX_RED_VALUES = ["none", "bridge"] as const;

export const SandboxRedSchema = z.enum(SANDBOX_RED_VALUES);

export type SandboxRed = z.infer<typeof SandboxRedSchema>;

/**
 * Configuración del sandbox Docker para `preparacion` y `gates` (Hito 18, ADR 041).
 * Mantiene `version_esquema: 1` retrocompatible: es opcional y `habilitado` es `false`
 * por defecto para no exigir Docker a proyectos que aún corren en host.
 */
export const SandboxDockerSchema = z.strictObject({
  habilitado: z.boolean().default(false),
  imagen: z
    .string()
    .min(1)
    .refine((v) => !v.startsWith("-") && !/\s/.test(v), {
      message: "La imagen Docker no puede empezar por '-' ni contener espacios.",
    })
    .default("node:22-bookworm-slim"),
  red: SandboxRedSchema.default("none"),
  solo_lectura: z.boolean().default(true),
  tmpfs_mb: z.number().int().min(16).max(4096).default(256),
  tmpfs_noexec: z.boolean().default(false),
  memoria_mb: z.number().int().min(128).default(2048),
  cpus: z
    .string()
    .regex(/^\d+(\.\d+)?$/, "cpus debe ser un número positivo (ej. \"2\" o \"1.5\")")
    .refine((v) => Number(v) > 0, {
      message: "cpus debe ser mayor que 0.",
    })
    .default("2"),
  pids_limit: z.number().int().min(32).default(256),
  usuario: z
    .string()
    .regex(/^\d+:\d+$/, "usuario debe tener formato numerico uid:gid (ej. \"1000:1000\")")
    .default("1000:1000"),
  volumen_node_modules: z.boolean().default(false),
  preparacion_en_docker: z.boolean().default(false),
  red_preparacion: SandboxRedSchema.default("bridge"),
  timeout_arranque_ms: z.number().int().min(1000).default(15_000),
});

export type SandboxDocker = z.infer<typeof SandboxDockerSchema>;

export const DEFAULT_SANDBOX_DOCKER: SandboxDocker = SandboxDockerSchema.parse({});

export const NIVEL_COMANDO_VALUES = [
  "permitir",
  "registrar",
  "pedir_confirmacion",
] as const;

export const NivelComandoSchema = z.enum(NIVEL_COMANDO_VALUES);

/** Clasificación de riesgo de comandos (sección 8). */
export const PoliticaComandosSchema = z.strictObject({
  bajo: NivelComandoSchema,
  medio: NivelComandoSchema,
  alto: NivelComandoSchema,
});

export const CANAL_VALUES = ["telegram"] as const;

export const EVENTO_AVISO_VALUES = [
  "aprobacion_requerida",
  "espera_de_respuesta",
  "fallo",
  "ejecucion_terminada",
  "costo_cerca_del_limite",
  "pausa_cuota",
  "config_invalida",
] as const;

/** Notificaciones por Telegram (secciones 7 y 15). */
export const NotificacionesSchema = z.strictObject({
  canal: z.enum(CANAL_VALUES),
  eventos: z.array(z.enum(EVENTO_AVISO_VALUES)).min(1),
});

export const EJECUTOR_VALUES = [
  "claude-code",
  "opencode",
  "antigravity",
] as const;

export const RUNNER_TIPOS = [
  "antigravity",
  "claude-code",
  "opencode",
] as const;

export const RunnerTipoSchema = z.enum(RUNNER_TIPOS);
export type RunnerTipo = z.infer<typeof RunnerTipoSchema>;

export const RunnerConfigSchema = z.strictObject({
  tipo: RunnerTipoSchema.default("antigravity"),
  bin_path: z.string().min(1).default("agy"),
  timeout_seg: z.number().positive().default(300),
  umbral_cuota: z.number().min(0).max(1).default(0.05),
  sandbox: z.literal(true).default(true),
});

export type RunnerConfig = z.infer<typeof RunnerConfigSchema>;

/** Políticas soportadas al concluir la revisión independiente (Hito 12 / 12b). */
export const REVISION_POLITICAS = ["informar", "bloquear", "corregir"] as const;
export const RevisionPoliticaSchema = z.enum(REVISION_POLITICAS);
export type RevisionPolitica = z.infer<typeof RevisionPoliticaSchema>;

/** Acción al agotar correcciones, fallar un fix o detectar regresión (Hito 12b). */
export const REVISION_AL_AGOTAR = ["informar", "bloquear"] as const;
export const RevisionAlAgotarSchema = z.enum(REVISION_AL_AGOTAR);
export type RevisionAlAgotar = z.infer<typeof RevisionAlAgotarSchema>;

/** Patrones por defecto para activar `database-reviewer` (semántica `coincideRutaProhibida`). */
export const DEFAULT_PATRONES_BD: readonly string[] = [
  "drizzle/",
  "migrations/",
  "prisma/",
  "sql/",
  "*.sql",
  "schema.ts",
  "schema.js",
  "schema.prisma",
];

/** Configuración opcional de revisores independientes en `CHECKPOINT → REVIEW` (Hito 12). */
export const RevisionConfigSchema = z
  .strictObject({
    habilitada: z.boolean().default(false),
    revisores: z
      .array(ReviewerRoleSchema)
      .min(1)
      .default(["code-reviewer", "security-reviewer", "database-reviewer"]),
    patrones_bd: z
      .array(z.string().min(1))
      .default([...DEFAULT_PATRONES_BD]),
    politica: RevisionPoliticaSchema.default("informar"),
    max_correcciones: z.number().int().min(1).max(3).default(1),
    al_agotar_rondas: RevisionAlAgotarSchema.default("informar"),
  })
  .superRefine((rev, ctx) => {
    const vistos = new Map<string, number>();
    rev.revisores.forEach((rol, index) => {
      const primero = vistos.get(rol);
      if (primero !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["revisores", index],
          message: `Revisor repetido: "${rol}" (ya incluido en revisores[${primero}])`,
        });
      } else {
        vistos.set(rol, index);
      }
    });
  });

export type RevisionConfig = z.infer<typeof RevisionConfigSchema>;

/** Configuración opcional de exploración previa con el agente `scout` (Hito 14). */
export const ScoutConfigSchema = z.strictObject({
  habilitado: z.boolean().default(false),
});

export type ScoutConfig = z.infer<typeof ScoutConfigSchema>;

/** @deprecated Ya no se usa como default (runner es optional); se conserva por compatibilidad de imports. */
export const DEFAULT_RUNNER: RunnerConfig = {
  tipo: "antigravity",
  bin_path: "agy",
  timeout_seg: 300,
  umbral_cuota: 0.05,
  sandbox: true,
};

const DEFAULT_ALIAS_MODELOS: Record<
  string,
  { modelo: string; entrada?: number; salida?: number; ventana: number }
> = {
  rapido: { modelo: "rapido", ventana: 100_000 },
  medio: { modelo: "medio", ventana: 100_000 },
  fuerte: { modelo: "fuerte", ventana: 200_000 },
  revisor: { modelo: "revisor", ventana: 100_000 },
};

const DEFAULT_MODELOS: {
  scout: string;
  resumenes: string;
  architect: string;
  "software-engineer": { baja: string; media: string; alta: string };
  debugger: string;
  revisores: string;
} = {
  scout: "rapido",
  resumenes: "rapido",
  architect: "fuerte",
  "software-engineer": { baja: "rapido", media: "medio", alta: "fuerte" },
  debugger: "fuerte",
  revisores: "revisor",
};

const DEFAULT_LIMITES: {
  intentos_por_subtarea: number;
  tokens_por_ejecucion: number;
  minutos_por_ejecucion: number;
  lineas_de_diff_max: number;
  usd_por_agente: number;
  pasos_por_agente: number;
  timeout_comando_seg: number;
  preguntas_bloqueantes: number;
  continuaciones_por_subtarea: number;
  timeout_preparacion_seg: number;
} = {
  intentos_por_subtarea: 3,
  tokens_por_ejecucion: 2_000_000,
  minutos_por_ejecucion: 120,
  lineas_de_diff_max: 800,
  usd_por_agente: 2,
  pasos_por_agente: 15,
  timeout_comando_seg: 120,
  preguntas_bloqueantes: 3,
  continuaciones_por_subtarea: 2,
  timeout_preparacion_seg: 600,
};

const DEFAULT_APROBACIONES: {
  H0_inicio: boolean;
  H1_spec: boolean;
  H2_plan: boolean;
  H3_merge: boolean;
} = {
  H0_inicio: true,
  H1_spec: true,
  H2_plan: true,
  H3_merge: true,
};

export const DEFAULT_POLITICA_COMANDOS: {
  bajo: "permitir" | "registrar" | "pedir_confirmacion";
  medio: "permitir" | "registrar" | "pedir_confirmacion";
  alto: "permitir" | "registrar" | "pedir_confirmacion";
} = {
  bajo: "permitir",
  medio: "registrar",
  alto: "pedir_confirmacion",
};

export const DEFAULT_NOTIFICACIONES: {
  canal: "telegram";
  eventos: (
    | "aprobacion_requerida"
    | "espera_de_respuesta"
    | "fallo"
    | "ejecucion_terminada"
    | "costo_cerca_del_limite"
    | "pausa_cuota"
    | "config_invalida"
  )[];
} = {
  canal: "telegram",
  eventos: [
    "aprobacion_requerida",
    "espera_de_respuesta",
    "fallo",
    "ejecucion_terminada",
    "costo_cerca_del_limite",
    "pausa_cuota",
    "config_invalida",
  ],
};

/**
 * Configuración (`batuta.yaml`, secciones 7, 14, 15 y 18).
 * Solo `proyecto` y `gates` son obligatorios; el resto tiene los valores
 * por defecto de la sección 7 para que el YAML mínimo del piloto
 * (sección 18) cargue sin errores. Todo objeto es estricto: un campo
 * desconocido falla. Los roles deben apuntar a alias definidos y los
 * nombres de gate deben ser únicos.
 */
export const BatutaConfigSchema = z
  .strictObject({
    version_esquema: VersionEsquemaSchema,
    proyecto: z.string().min(1),
    preparacion: z.array(z.string().min(1)).default([]),
    entorno_gates: z.record(z.string(), z.string()).default({}),
    ejecutor: z.enum(EJECUTOR_VALUES).default("claude-code"),
    runner: RunnerConfigSchema.optional(),
    alias_modelos: z
      .record(z.string(), ModeloPrecioSchema)
      .default(DEFAULT_ALIAS_MODELOS),
    modelos: ModelosPorRolSchema.default(DEFAULT_MODELOS),
    escalar_modelo_en_reintento: z.boolean().default(true),
    limites: LimitesSchema.default(DEFAULT_LIMITES),
    aprobaciones: AprobacionesSchema.default(DEFAULT_APROBACIONES),
    gates: z.array(GateSchema).min(1),
    politica_comandos: PoliticaComandosSchema.default(
      DEFAULT_POLITICA_COMANDOS,
    ),
    rutas_prohibidas: z.array(z.string().min(1)).default([]),
    specs_en_repo: z.boolean().default(true),
    directorio_worktrees: z.string().min(1).optional(),
    variables_modelo: z.array(z.string().min(1)).default([]),
    notificaciones: NotificacionesSchema.default(DEFAULT_NOTIFICACIONES),
    revision: RevisionConfigSchema.optional(),
    scout: ScoutConfigSchema.optional(),
    sandbox_docker: SandboxDockerSchema.optional(),
  })
  .superRefine((config, ctx) => {
    const vistos = new Map<string, number>();
    config.gates.forEach((gate, index) => {
      const primero = vistos.get(gate.nombre);
      if (primero !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["gates", index, "nombre"],
          message: `Nombre de gate repetido: "${gate.nombre}" (ya usado en gates[${primero}])`,
        });
      } else {
        vistos.set(gate.nombre, index);
      }
    });

    const alias = new Set(Object.keys(config.alias_modelos));
    const comprobar = (ruta: (string | number)[], nombre: string): void => {
      if (!alias.has(nombre)) {
        ctx.addIssue({
          code: "custom",
          path: ruta,
          message: `Alias de modelo no definido: "${nombre}"`,
        });
      }
    };
    comprobar(["modelos", "scout"], config.modelos.scout);
    comprobar(["modelos", "resumenes"], config.modelos.resumenes);
    comprobar(["modelos", "architect"], config.modelos.architect);
    comprobar(
      ["modelos", "software-engineer", "baja"],
      config.modelos["software-engineer"].baja,
    );
    comprobar(
      ["modelos", "software-engineer", "media"],
      config.modelos["software-engineer"].media,
    );
    comprobar(
      ["modelos", "software-engineer", "alta"],
      config.modelos["software-engineer"].alta,
    );
    comprobar(["modelos", "debugger"], config.modelos.debugger);
    comprobar(["modelos", "revisores"], config.modelos.revisores);
  });

export type ModeloPrecio = z.infer<typeof ModeloPrecioSchema>;
export type ModelosPorRol = z.infer<typeof ModelosPorRolSchema>;
export type Limites = z.infer<typeof LimitesSchema>;
export type Aprobaciones = z.infer<typeof AprobacionesSchema>;
export type Gate = z.infer<typeof GateSchema>;
export type PoliticaComandos = z.infer<typeof PoliticaComandosSchema>;
export type Notificaciones = z.infer<typeof NotificacionesSchema>;
export type BatutaConfig = z.infer<typeof BatutaConfigSchema>;

/** Valida un valor ya parseado (objeto YAML) como configuración. */
export function parseBatutaConfig(data: unknown): BatutaConfig {
  const result = BatutaConfigSchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      `Configuración inválida: ${formatZodError(result.error)}`,
    );
  }
  return result.data;
}

/**
 * Parsea el texto de un `batuta.yaml` y lo valida.
 * Un YAML sintácticamente inválido o que no produce un objeto falla
 * con un mensaje que lo indica.
 */
export function parseBatutaConfigYaml(yamlText: string): BatutaConfig {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText) as unknown;
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    throw new Error(`Configuración inválida: YAML malformado: ${detalle}`);
  }
  return parseBatutaConfig(raw);
}

/**
 * Única E/S permitida en este hito: lee un archivo `batuta.yaml` y lo
 * valida. No escribe nada ni toca la red.
 */
export async function loadBatutaConfig(filePath: string): Promise<BatutaConfig> {
  const text = await readFile(filePath, "utf8");
  return parseBatutaConfigYaml(text);
}

/**
 * Resuelve el tipo de runner efectivo:
 * Si se definió explícitamente `runner.tipo`, prevalece.
 * En caso contrario, se deriva de `config.ejecutor` (por defecto "claude-code").
 */
export function resolverTipoRunner(config: BatutaConfig): RunnerTipo {
  if (config.runner?.tipo) {
    return config.runner.tipo;
  }
  return config.ejecutor;
}

/**
 * Selecciona los gates que aplican a una fase concreta (`subtarea` o `final`).
 * Un gate sin `fase` explícita equivale a `"subtarea"` (retrocompatible y sin
 * duplicar gates pesados en configuraciones existentes, ADR 028).
 */
export function seleccionarGatesPorFase(
  gates: readonly Gate[],
  fase: "subtarea" | "final",
): Gate[] {
  return gates.filter((gate) => {
    const efectiva: GateFase = gate.fase ?? "subtarea";
    return efectiva === "ambas" || efectiva === fase;
  });
}

/** Indica si la configuración no ejecuta ningún gate por subtarea (todos `"final"`). */
export function sinGatesDeSubtarea(gates: readonly Gate[]): boolean {
  return seleccionarGatesPorFase(gates, "subtarea").length === 0;
}

/** Resuelve la configuración efectiva de `sandbox_docker` aplicando sus defaults. */
export function resolverSandboxDocker(
  config: Pick<BatutaConfig, "sandbox_docker">,
): SandboxDocker {
  return config.sandbox_docker ?? DEFAULT_SANDBOX_DOCKER;
}

/**
 * Resuelve el aislamiento efectivo de un gate (`host` o `docker`):
 * un `gate.aislamiento` explícito prevalece sobre `sandbox_docker.habilitado`.
 */
export function resolverAislamientoGate(
  gate: Gate,
  config: Pick<BatutaConfig, "sandbox_docker">,
): GateAislamiento {
  if (gate.aislamiento !== undefined) {
    return gate.aislamiento;
  }
  return config.sandbox_docker?.habilitado === true ? "docker" : "host";
}

/** Indica si la configuración requiere un daemon Docker operativo (`fail-closed`). */
export function dockerRequeridoPorConfig(
  config: Pick<BatutaConfig, "sandbox_docker" | "gates">,
): boolean {
  if (config.sandbox_docker?.habilitado === true) {
    return true;
  }
  if (config.sandbox_docker?.preparacion_en_docker === true) {
    return true;
  }
  return config.gates.some((gate) => gate.aislamiento === "docker");
}
