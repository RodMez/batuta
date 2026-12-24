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
