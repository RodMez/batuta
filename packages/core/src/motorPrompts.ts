import {
  AgentOutputJsonSchema,
  ArchitectPlanOutputJsonSchema,
  ArchitectSpecOutputJsonSchema,
  ReviewerOutputJsonSchema,
  type AgentRole,
  type ReviewerRole,
} from "./agentContract.js";
import { cargarPlantillaPrompt } from "./agentRunner.js";
import type { Subtask } from "./plan.js";

export function describirSubtarea(s: Subtask): string {
  const base = `${s.id}: ${s.titulo} [${s.complejidad}]`;
  return s.descripcion ? `${base}\n${s.descripcion}` : base;
}

export async function construirPrompt(
  rol: AgentRole,
  subtarea: Subtask,
  spec: string,
  reglasRepo: string,
  informeFallo: string,
  respuesta?: string,
  resumenContinuacion?: { resumen: string; notas: string },
): Promise<string> {
  const variables: Record<string, string> = {
    subtarea: describirSubtarea(subtarea),
    spec,
    reglas_repo: reglasRepo,
    archivos_permitidos: subtarea.archivos.join("\n"),
    informe_fallo:
      informeFallo.length > 0 ? informeFallo : "Sin fallos previos.",
    esquema_salida: JSON.stringify(AgentOutputJsonSchema),
  };
  let prompt = await cargarPlantillaPrompt(rol, variables);
  if (respuesta !== undefined && respuesta.length > 0) {
    prompt += `\n\n## Respuesta a tu pregunta bloqueante\n${respuesta}`;
  }
  if (resumenContinuacion) {
    prompt += `\n\n## Continuación de la sesión anterior\nResumen: ${resumenContinuacion.resumen}\nNotas: ${resumenContinuacion.notas}`;
  } else if (informeFallo.length > 0 && rol === "software-engineer") {
    prompt += `\n\n## Informe de fallo anterior\n${informeFallo}`;
  }
  return prompt;
}

export interface RutasContextoAgy {
  specRel: string;
  planRel: string;
  feedbackRel?: string;
  reglasRepoRel?: string;
}

/**
 * Construye un prompt corto (<500 caracteres en uso típico, siempre <4000)
 * para agy conforme a la Decisión 6 de ADR 021.
 * En lugar de incrustar specs gigantes, planes completos y esquemas en el flag -p,
 * referencia los archivos depositados en .batuta/contexto/ dentro del worktree.
 */
export function construirPromptCortoAgy(
  rol: AgentRole,
  subtarea: Subtask,
  rutas: RutasContextoAgy,
): string {
  const tituloUnaLinea = subtarea.titulo.replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  const maxArchivos = 20;
  const archivosVisibles = subtarea.archivos.slice(0, maxArchivos);
  const restantes = subtarea.archivos.length - archivosVisibles.length;
  const archivos =
    archivosVisibles.join(", ") +
    (restantes > 0 ? ` …(+${restantes} más)` : "");
  const lineas = [
    `Rol: ${rol}. Tarea: ${subtarea.id} - ${tituloUnaLinea}.`,
    `Permitidos: ${archivos}.`,
    `Contexto:`,
    `- Spec: "${rutas.specRel}"`,
    `- Plan: "${rutas.planRel}" (ver subtarea "${subtarea.id}")`,
    rutas.feedbackRel ? `- Feedback: "${rutas.feedbackRel}"` : "",
    rutas.reglasRepoRel ? `- Reglas: "${rutas.reglasRepoRel}"` : "",
    `Restriccion de sandbox: No ejecutes comandos de terminal ni pruebas por tu cuenta (la terminal esta deshabilitada en sandbox; el motor ejecutara los gates).`,
    `Instrucción: Solo toca permitidos y responde según esquema.`,
  ].filter(Boolean);

  return lineas.join("\n");
}

export interface RutasContextoArchitectAgy {
  briefRel: string;
  specRel?: string;
  feedbackRel?: string;
  reglasRepoRel?: string;
}

/**
 * Prompt completo para `architect` (por ejemplo en `claude-code`), usando la
 * plantilla `packages/core/prompts/architect.md` y el esquema correspondiente.
 */
export async function construirPromptArchitect(
  fase: "spec" | "plan",
  datos: {
    brief: string;
    spec?: string;
    reglasRepo: string;
    feedback?: string;
    respuestaUsuario?: string;
  },
): Promise<string> {
  const esquema =
    fase === "spec"
      ? ArchitectSpecOutputJsonSchema
      : ArchitectPlanOutputJsonSchema;
  const tarea =
    fase === "spec"
      ? `Generar spec.md en el campo spec_markdown a partir del brief:\n\n${datos.brief}`
      : `Generar plan.json en el campo plan a partir de la spec aprobada y del brief.\nReglas obligatorias del plan: cada id cumple ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ y archivos tiene al menos 1 ruta.\nGranularidad: no dividas un mismo archivo pequeño (< ~250–300 líneas) en múltiples subtareas; agrupa los tests del mismo módulo o endpoint en una sola subtarea para evitar rondas redundantes de gates.\n\nBrief:\n${datos.brief}`;
  let prompt = await cargarPlantillaPrompt("architect", {
    subtarea: tarea,
    spec: datos.spec ?? "Aún no existe spec.md: debes generarla desde el brief.",
    reglas_repo: datos.reglasRepo,
    archivos_permitidos: "Solo lectura del repositorio (no editar ningún archivo).",
    esquema_salida: JSON.stringify(esquema),
  });
  if (datos.respuestaUsuario && datos.respuestaUsuario.trim().length > 0) {
    prompt += `\n\n## Respuesta a tu pregunta bloqueante\n${datos.respuestaUsuario}`;
  }
  if (datos.feedback && datos.feedback.trim().length > 0) {
    prompt += `\n\n## Error de validación anterior\n${datos.feedback}`;
  }
  return prompt;
}

/**
 * Prompt corto (<500 caracteres en uso típico) para `architect` bajo `agy`.
 */
export function construirPromptCortoArchitectAgy(
  fase: "spec" | "plan",
  rutas: RutasContextoArchitectAgy,
): string {
  const objetivo =
    fase === "spec"
      ? "Lee el brief y devuelve spec_markdown según el esquema (no escribas archivos)."
      : "Lee la spec y devuelve plan (id ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$, no dividas archivos <300 líneas; no escribas).";
  const lineas = [
    `Rol: architect (SOLO LECTURA, fase: ${fase}).`,
    `Contexto:`,
    `- Brief: "${rutas.briefRel}"`,
    rutas.specRel ? `- Spec: "${rutas.specRel}"` : "",
    rutas.reglasRepoRel ? `- Reglas: "${rutas.reglasRepoRel}"` : "",
    rutas.feedbackRel ? `- Feedback: "${rutas.feedbackRel}"` : "",
    `Restriccion de sandbox: No ejecutes comandos ni modifiques archivos del repositorio.`,
    `Instrucción: ${objetivo}`,
  ].filter(Boolean);
  return lineas.join("\n");
}

export interface RutasContextoRevisorAgy {
  specRel: string;
  diffRel: string;
  archivosRel: string;
  reglasRepoRel?: string;
  feedbackRel?: string;
}

/**
 * Prompt completo para revisores independientes (runners sin `contextoEnArchivos`).
 */
export async function construirPromptRevisor(
  rol: ReviewerRole,
  datos: {
    spec: string;
    reglasRepo: string;
    archivosModificados: readonly string[];
    diff: string;
    feedback?: string;
  },
): Promise<string> {
  let prompt = await cargarPlantillaPrompt(rol, {
    spec: datos.spec,
    reglas_repo: datos.reglasRepo,
    archivos_modificados:
      datos.archivosModificados.length > 0
        ? datos.archivosModificados.map((a) => `- ${a}`).join("\n")
        : "- (ninguno)",
    diff: datos.diff.length > 0 ? datos.diff : "(sin diff)",
    esquema_salida: JSON.stringify(ReviewerOutputJsonSchema),
  });
  if (datos.feedback && datos.feedback.trim().length > 0) {
    prompt += `\n\n## Error de validación anterior\n${datos.feedback}`;
  }
  return prompt;
}

/**
 * Prompt corto (< 500 caracteres típico) para revisores bajo `agy`,
 * referenciando archivos relativos POSIX en `.batuta/contexto/`.
 */
export function construirPromptCortoRevisorAgy(
  rol: ReviewerRole,
  rutas: RutasContextoRevisorAgy,
): string {
  const lineas = [
    `Rol: ${rol} (SOLO LECTURA).`,
    `Contexto:`,
    `- Spec: "${rutas.specRel}"`,
    `- Diff: "${rutas.diffRel}"`,
    `- Archivos: "${rutas.archivosRel}"`,
    rutas.reglasRepoRel ? `- Reglas: "${rutas.reglasRepoRel}"` : "",
    rutas.feedbackRel ? `- Feedback: "${rutas.feedbackRel}"` : "",
    `Restriccion de sandbox: No ejecutes comandos ni modifiques archivos.`,
    `Instrucción: Revisa el diff según tu rol y responde solo JSON válido según el esquema.`,
  ].filter(Boolean);
  return lineas.join("\n");
}
