import { z } from "zod";
import { formatZodError, VersionEsquemaSchema } from "./validation.js";

/** Complejidad por subtarea (sección 3.4): la fija el `architect` en el plan. */
export const TASK_COMPLEXITIES = ["baja", "media", "alta"] as const;

export const TaskComplexitySchema = z.enum(TASK_COMPLEXITIES);

/**
 * Subtarea del plan (sección 3.3): archivos a tocar, criterios asociados
 * y complejidad para elegir el modelo del implementador.
 */
export const SUBTASK_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const SubtaskSchema = z.strictObject({
  id: z
    .string()
    .regex(
      SUBTASK_ID_REGEX,
      "Id de subtarea inválido: usa solo letras, números, punto, guión o guión bajo (máx. 64 caracteres, empezando por letra o número)",
    ),
  titulo: z.string().min(1),
  archivos: z
    .array(z.string().min(1))
    .min(1, "Debe listar al menos un archivo permitido"),
  criterios: z.array(z.string().min(1)),
  complejidad: TaskComplexitySchema,
  descripcion: z.string().optional(),
});

/**
 * Plan (`plan.json`, sección 3.3). Los ids de subtarea deben ser únicos
 * para que el motor pueda referenciarlas sin ambigüedad.
 */
export const PlanSchema = z
  .strictObject({
    version_esquema: VersionEsquemaSchema,
    spec_id: z.string().min(1).optional(),
    subtareas: z.array(SubtaskSchema).min(1),
  })
  .superRefine((plan, ctx) => {
    const seen = new Map<string, number>();
    plan.subtareas.forEach((subtarea, index) => {
      const first = seen.get(subtarea.id);
      if (first !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["subtareas", index, "id"],
          message: `Id de subtarea repetido: "${subtarea.id}" (ya usado en subtareas[${first}])`,
        });
      } else {
        seen.set(subtarea.id, index);
      }
    });
  });

export type TaskComplexity = z.infer<typeof TaskComplexitySchema>;
export type Subtask = z.infer<typeof SubtaskSchema>;
export type Plan = z.infer<typeof PlanSchema>;

/** Valida un valor desconocido como plan; falla con la ruta del campo. */
export function parsePlan(data: unknown): Plan {
  const result = PlanSchema.safeParse(data);
  if (!result.success) {
    throw new Error(`Plan inválido: ${formatZodError(result.error)}`);
  }
  return result.data;
}

/** Resultado puro de detección de sobre-partición de archivos en un plan. */
export interface DiagnosticoSobreparticion {
  sobreparticionado: boolean;
  archivosCompartidos: Array<{ archivo: string; subtareas: string[] }>;
}

/**
 * Detecta subtareas distintas que repiten el mismo archivo (señal típica de
 * sobre-partición de un archivo pequeño que multiplica llamadas y gates).
 */
export function detectarPlanSobreparticionado(
  plan: Plan,
): DiagnosticoSobreparticion {
  const mapa = new Map<string, string[]>();
  for (const subtarea of plan.subtareas) {
    const vistos = new Set<string>();
    for (const ruta of subtarea.archivos) {
      const normalizada = ruta.replace(/\\/g, "/").replace(/^\.\//, "");
      if (vistos.has(normalizada)) continue;
      vistos.add(normalizada);
      const lista = mapa.get(normalizada) ?? [];
      lista.push(subtarea.id);
      mapa.set(normalizada, lista);
    }
  }
  const archivosCompartidos: Array<{ archivo: string; subtareas: string[] }> = [];
  for (const [archivo, subtareas] of mapa.entries()) {
    if (subtareas.length >= 2) {
      archivosCompartidos.push({ archivo, subtareas });
    }
  }
  return {
    sobreparticionado:
      plan.subtareas.length >= 2 && archivosCompartidos.length > 0,
    archivosCompartidos,
  };
}
