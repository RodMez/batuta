import { z } from "zod";
import { PlanSchema } from "./plan.js";
import { formatZodError } from "./validation.js";

/** Roles de agente definidos en la sección 5 del diseño. */
export const AGENT_ROLES = [
  "scout",
  "architect",
  "software-engineer",
  "debugger",
  "database-reviewer",
  "security-reviewer",
  "code-reviewer",
] as const;

export const AgentRoleSchema = z.enum(AGENT_ROLES);

/** Entrada común a todo agente (`AgentInput`, sección 5). */
export const AgentInputSchema = z.strictObject({
  task_id: z.string().min(1),
  agent_role: AgentRoleSchema,
  spec_path: z.string().min(1),
  allowed_files: z.array(z.string().min(1)),
  budget_limit_usd: z.number().positive(),
  max_steps: z.number().int().positive(),
});

/** Los cuatro estados de salida de la sección 5. */
export const AGENT_STATUSES = [
  "SUCCESS",
  "FAILED",
  "NEEDS_CONTINUATION",
  "NEEDS_INPUT",
] as const;

export const AgentStatusSchema = z.enum(AGENT_STATUSES);

export const ReportedCheckSchema = z.strictObject({
  command: z.string().min(1),
  exit_code: z.number().int().min(0),
});

/** Salida obligatoria (`AgentOutput`, sección 5). */
export const AgentOutputSchema = z.strictObject({
  status: AgentStatusSchema,
  summary: z.string().min(1),
  files_modified: z.array(z.string().min(1)),
  reported_checks: z.array(ReportedCheckSchema),
  continuation_notes: z.string(),
  blocking_question: z.string(),
});

export type AgentRole = z.infer<typeof AgentRoleSchema>;
export type AgentInput = z.infer<typeof AgentInputSchema>;
export type AgentStatus = z.infer<typeof AgentStatusSchema>;
export type ReportedCheck = z.infer<typeof ReportedCheckSchema>;
export type AgentOutput = z.infer<typeof AgentOutputSchema>;

/** Valida un valor desconocido como `AgentInput`; falla con la ruta del campo. */
export function parseAgentInput(data: unknown): AgentInput {
  const result = AgentInputSchema.safeParse(data);
  if (!result.success) {
    throw new Error(`AgentInput inválido: ${formatZodError(result.error)}`);
  }
  return result.data;
}

/** Valida un valor desconocido como `AgentOutput`; falla con la ruta del campo. */
export function parseAgentOutput(data: unknown): AgentOutput {
  const result = AgentOutputSchema.safeParse(data);
  if (!result.success) {
    throw new Error(`AgentOutput inválido: ${formatZodError(result.error)}`);
  }
  return result.data;
}

/**
 * JSON Schema (draft 2020-12) del esquema de `AgentOutput`, generado desde
 * la misma definición Zod para que sea la fuente única de verdad.
 * Pensado para pasarlo a herramientas que admiten esquemas de salida.
 */
export const AgentOutputJsonSchema = z.toJSONSchema(AgentOutputSchema);

/** Selector del contrato estructurado esperado en una llamada a un runner. */
export const TIPO_ESQUEMA_SALIDA_VALUES = [
  "default",
  "architect_spec",
  "architect_plan",
  "reviewer",
  "scout",
] as const;

export type TipoEsquemaSalida = (typeof TIPO_ESQUEMA_SALIDA_VALUES)[number];

/** Estados permitidos para el agente de solo lectura `architect`. */
export const ARCHITECT_STATUSES = [
  "SUCCESS",
  "FAILED",
  "NEEDS_INPUT",
] as const;

export const ArchitectStatusSchema = z.enum(ARCHITECT_STATUSES);

/** Salida estructurada del paso `emitir-spec` del agente `architect`. */
export const ArchitectSpecOutputSchema = z
  .strictObject({
    status: ArchitectStatusSchema,
    summary: z.string().min(1),
    spec_markdown: z.string(),
    open_questions: z.array(z.string()).default([]),
    blocking_question: z.string(),
  })
  .superRefine((salida, ctx) => {
    if (salida.status === "SUCCESS" && salida.spec_markdown.trim().length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["spec_markdown"],
        message: "spec_markdown es obligatorio cuando status es SUCCESS",
      });
    }
    if (
      salida.status === "NEEDS_INPUT" &&
      salida.blocking_question.trim().length === 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["blocking_question"],
        message: "blocking_question es obligatorio cuando status es NEEDS_INPUT",
      });
    }
  });

/** Salida estructurada del paso `emitir-plan` del agente `architect`. */
export const ArchitectPlanOutputSchema = z
  .strictObject({
    status: ArchitectStatusSchema,
    summary: z.string().min(1),
    plan: PlanSchema.optional(),
    blocking_question: z.string(),
  })
  .superRefine((salida, ctx) => {
    if (salida.status === "SUCCESS" && salida.plan === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["plan"],
        message: "plan es obligatorio cuando status es SUCCESS",
      });
    }
    if (
      salida.status === "NEEDS_INPUT" &&
      salida.blocking_question.trim().length === 0
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["blocking_question"],
        message: "blocking_question es obligatorio cuando status es NEEDS_INPUT",
      });
    }
  });

export type ArchitectStatus = z.infer<typeof ArchitectStatusSchema>;
export type ArchitectSpecOutput = z.infer<typeof ArchitectSpecOutputSchema>;
export type ArchitectPlanOutput = z.infer<typeof ArchitectPlanOutputSchema>;

/** Valida un valor desconocido como salida de spec de `architect`. */
export function parseArchitectSpecOutput(data: unknown): ArchitectSpecOutput {
  const result = ArchitectSpecOutputSchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      `ArchitectSpecOutput inválido: ${formatZodError(result.error)}`,
    );
  }
  return result.data;
}

/** Valida un valor desconocido como salida de plan de `architect`. */
export function parseArchitectPlanOutput(data: unknown): ArchitectPlanOutput {
  const result = ArchitectPlanOutputSchema.safeParse(data);
  if (!result.success) {
    throw new Error(
      `ArchitectPlanOutput inválido: ${formatZodError(result.error)}`,
    );
  }
  return result.data;
}

export const ArchitectSpecOutputJsonSchema = z.toJSONSchema(
  ArchitectSpecOutputSchema,
);
export const ArchitectPlanOutputJsonSchema = z.toJSONSchema(
  ArchitectPlanOutputSchema,
);

/** Roles de revisión independiente en `CHECKPOINT → REVIEW` (Hito 12). */
export const REVIEWER_ROLES = [
  "code-reviewer",
  "security-reviewer",
  "database-reviewer",
] as const;

export const ReviewerRoleSchema = z.enum(REVIEWER_ROLES);

/** Veredictos permitidos para revisores independientes (§5). */
export const REVIEW_VERDICTS = [
  "aprobado",
  "cambios_requeridos",
  "bloqueante",
] as const;

export const ReviewVerdictSchema = z.enum(REVIEW_VERDICTS);

/** Severidades de hallazgos emitidos por un revisor. */
export const FINDING_SEVERITIES = [
  "critica",
  "alta",
  "media",
  "baja",
  "info",
] as const;

export const FindingSeveritySchema = z.enum(FINDING_SEVERITIES);

/** Un hallazgo individual reportado por un revisor de solo lectura. */
export const ReviewFindingSchema = z.strictObject({
  severidad: FindingSeveritySchema,
  archivo: z.string().min(1),
  linea: z.number().int().positive().optional(),
  titulo: z.string().min(1),
  descripcion: z.string().min(1),
  sugerencia: z.string().optional(),
});

/** Salida estructurada obligatoria de los revisores independientes (Hito 12). */
export const ReviewerOutputSchema = z
  .strictObject({
    veredicto: ReviewVerdictSchema,
    resumen: z.string().min(1),
    hallazgos: z.array(ReviewFindingSchema).default([]),
  })
  .superRefine((salida, ctx) => {
    const tieneGrave = salida.hallazgos.some(
      (h) => h.severidad === "critica" || h.severidad === "alta",
    );
    if (salida.veredicto === "aprobado" && tieneGrave) {
      ctx.addIssue({
        code: "custom",
        path: ["veredicto"],
        message:
          'No se puede emitir "aprobado" cuando existen hallazgos de severidad "critica" o "alta"',
      });
    }
    if (salida.veredicto === "bloqueante" && salida.hallazgos.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["hallazgos"],
        message: 'El veredicto "bloqueante" requiere al menos un hallazgo',
      });
    }
  });

export type ReviewerRole = z.infer<typeof ReviewerRoleSchema>;
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type ReviewerOutput = z.infer<typeof ReviewerOutputSchema>;

/** Valida un valor desconocido como salida estructurada de revisor. */
export function parseReviewerOutput(data: unknown): ReviewerOutput {
  const result = ReviewerOutputSchema.safeParse(data);
  if (!result.success) {
    throw new Error(`ReviewerOutput inválido: ${formatZodError(result.error)}`);
  }
  return result.data;
}

/**
 * Regla determinista del motor (ADR 011): eleva el veredicto declarado si
 * las severidades de los hallazgos exigen una clasificación más estricta.
 */
export function calcularVeredictoEfectivo(
  salida: Pick<ReviewerOutput, "veredicto" | "hallazgos">,
): ReviewVerdict {
  if (salida.hallazgos.some((h) => h.severidad === "critica")) {
    return "bloqueante";
  }
  if (
    salida.hallazgos.some((h) => h.severidad === "alta") &&
    salida.veredicto !== "bloqueante"
  ) {
    return "cambios_requeridos";
  }
  return salida.veredicto;
}

const PESO_VEREDICTO: Record<ReviewVerdict, number> = {
  aprobado: 0,
  cambios_requeridos: 1,
  bloqueante: 2,
};

/** Consolida los veredictos efectivos de una ronda tomando el más grave. */
export function consolidarVeredictoRonda(
  veredictos: readonly ReviewVerdict[],
): ReviewVerdict {
  let peor: ReviewVerdict = "aprobado";
  for (const veredicto of veredictos) {
    if (PESO_VEREDICTO[veredicto] > PESO_VEREDICTO[peor]) {
      peor = veredicto;
    }
  }
  return peor;
}

/** JSON Schema (draft 2020-12) generado desde la misma definición Zod. */
export const ReviewerOutputJsonSchema = z.toJSONSchema(ReviewerOutputSchema);

/** Archivo relevante reportado por el agente `scout` (Hito 14). */
export const ScoutArchivoSchema = z.strictObject({
  ruta: z.string().min(1),
  motivo: z.string().min(1),
});

/** Salida estructurada de solo lectura del agente `scout` (§5, Hito 14). */
export const ScoutOutputSchema = z.strictObject({
  resumen: z.string().min(1),
  archivos_relevantes: z.array(ScoutArchivoSchema).default([]),
  riesgos: z.array(z.string()).default([]),
  preguntas: z.array(z.string()).default([]),
});

export type ScoutArchivo = z.infer<typeof ScoutArchivoSchema>;
export type ScoutOutput = z.infer<typeof ScoutOutputSchema>;

/** Valida un valor desconocido como salida de `scout`. */
export function parseScoutOutput(data: unknown): ScoutOutput {
  const result = ScoutOutputSchema.safeParse(data);
  if (!result.success) {
    throw new Error(`ScoutOutput inválido: ${formatZodError(result.error)}`);
  }
  return result.data;
}

export const ScoutOutputJsonSchema = z.toJSONSchema(ScoutOutputSchema);
