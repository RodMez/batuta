import { describe, expect, it } from "vitest";
import {
  AgentInputSchema,
  AgentOutputJsonSchema,
  AgentOutputSchema,
  AGENT_STATUSES,
  ArchitectPlanOutputJsonSchema,
  ArchitectPlanOutputSchema,
  ArchitectSpecOutputJsonSchema,
  ArchitectSpecOutputSchema,
  parseAgentInput,
  parseAgentOutput,
  parseArchitectPlanOutput,
  parseArchitectSpecOutput,
} from "../src/index.js";

const INPUT_VALIDA = {
  task_id: "TASK-102",
  agent_role: "software-engineer",
  spec_path: ".batuta/runs/RUN-2026-10-09-001/spec.md",
  allowed_files: ["src/services/user.py"],
  budget_limit_usd: 1.5,
  max_steps: 15,
} as const;

const OUTPUT_VALIDA = {
  status: "SUCCESS",
  summary: "Implementada la subtarea con pruebas",
  files_modified: ["src/services/user.py", "tests/test_user.py"],
  reported_checks: [{ command: "npm test", exit_code: 0 }],
  continuation_notes: "",
  blocking_question: "",
} as const;

describe("contrato de agentes (CA-1, CA-4)", () => {
  it("expone los esquemas desde @batuta/core", () => {
    expect(AgentInputSchema).toBeDefined();
    expect(AgentOutputSchema).toBeDefined();
  });

  it("acepta una entrada válida de la sección 5", () => {
    expect(parseAgentInput({ ...INPUT_VALIDA })).toMatchObject({
      task_id: "TASK-102",
      agent_role: "software-engineer",
    });
  });

  it("acepta una salida válida", () => {
    expect(parseAgentOutput({ ...OUTPUT_VALIDA }).status).toBe("SUCCESS");
  });

  it("acepta los cuatro estados de salida", () => {
    expect(AGENT_STATUSES).toEqual([
      "SUCCESS",
      "FAILED",
      "NEEDS_CONTINUATION",
      "NEEDS_INPUT",
    ]);
    for (const status of AGENT_STATUSES) {
      expect(
        parseAgentOutput({ ...OUTPUT_VALIDA, status }).status,
      ).toBe(status);
    }
  });

  it("rechaza un estado desconocido indicando la ruta", () => {
    expect(() =>
      parseAgentOutput({ ...OUTPUT_VALIDA, status: "DESCONOCIDO" }),
    ).toThrow(/status/);
  });

  it("rechaza un campo faltante indicando la ruta", () => {
    const { summary: _omit, ...sinSummary } = OUTPUT_VALIDA;
    expect(_omit).toBe("Implementada la subtarea con pruebas");
    expect(() => parseAgentOutput(sinSummary)).toThrow(/summary/);
  });

  it("rechaza un campo desconocido", () => {
    expect(() =>
      parseAgentOutput({ ...OUTPUT_VALIDA, campo_extra: 1 }),
    ).toThrow(/campo_extra/);
  });
});

describe("JSON Schema de AgentOutput (CA-6)", () => {
  it("incluye los campos obligatorios y los cuatro estados", () => {
    const schema = AgentOutputJsonSchema as {
      required?: unknown;
      properties?: Record<string, { enum?: unknown } | undefined>;
    };
    expect(schema.required).toEqual(
      expect.arrayContaining([
        "status",
        "summary",
        "files_modified",
        "reported_checks",
        "continuation_notes",
        "blocking_question",
      ]),
    );
    expect(schema.properties?.["status"]?.enum).toEqual(
      expect.arrayContaining([
        "SUCCESS",
        "FAILED",
        "NEEDS_CONTINUATION",
        "NEEDS_INPUT",
      ]),
    );
  });
});

describe("contratos estructurados de architect (Hito 8 / ADR 026)", () => {
  it("valida ArchitectSpecOutput en SUCCESS, NEEDS_INPUT y FAILED", () => {
    expect(ArchitectSpecOutputSchema).toBeDefined();
    expect(ArchitectSpecOutputJsonSchema).toBeDefined();

    const ok = parseArchitectSpecOutput({
      status: "SUCCESS",
      summary: "Spec creada",
      spec_markdown: "# SPEC-001\nObjetivo claro.\n",
      open_questions: ["¿Usar ESM?"],
      blocking_question: "",
    });
    expect(ok.spec_markdown).toContain("SPEC-001");

    expect(
      parseArchitectSpecOutput({
        status: "NEEDS_INPUT",
        summary: "Falta aclarar seguridad",
        spec_markdown: "",
        blocking_question: "¿Se guarda token en disco?",
      }).status,
    ).toBe("NEEDS_INPUT");

    expect(() =>
      parseArchitectSpecOutput({
        status: "SUCCESS",
        summary: "Vacía",
        spec_markdown: "   ",
        blocking_question: "",
      }),
    ).toThrow(/spec_markdown/);

    expect(() =>
      parseArchitectSpecOutput({
        status: "NEEDS_INPUT",
        summary: "Sin pregunta",
        spec_markdown: "",
        blocking_question: "   ",
      }),
    ).toThrow(/blocking_question/);

    expect(() =>
      parseArchitectSpecOutput({
        status: "SUCCESS",
        summary: "Extra",
        spec_markdown: "# ok",
        blocking_question: "",
        otro: 1,
      }),
    ).toThrow(/otro/);
  });

  it("valida ArchitectPlanOutput incluyendo reglas de SubtaskSchema", () => {
    expect(ArchitectPlanOutputSchema).toBeDefined();
    expect(ArchitectPlanOutputJsonSchema).toBeDefined();

    const ok = parseArchitectPlanOutput({
      status: "SUCCESS",
      summary: "Plan generado",
      plan: {
        subtareas: [
          {
            id: "SUB-01",
            titulo: "Agregar clamp",
            archivos: ["src/math.ts"],
            criterios: ["CA-1"],
            complejidad: "baja",
          },
        ],
      },
      blocking_question: "",
    });
    expect(ok.plan?.subtareas).toHaveLength(1);

    expect(() =>
      parseArchitectPlanOutput({
        status: "SUCCESS",
        summary: "Sin plan",
        blocking_question: "",
      }),
    ).toThrow(/plan/);

    expect(() =>
      parseArchitectPlanOutput({
        status: "SUCCESS",
        summary: "Id hostil",
        plan: {
          subtareas: [
            {
              id: "../escape",
              titulo: "Mal",
              archivos: ["src/a.ts"],
              criterios: ["c1"],
              complejidad: "baja",
            },
          ],
        },
        blocking_question: "",
      }),
    ).toThrow(/id/i);

    expect(() =>
      parseArchitectPlanOutput({
        status: "SUCCESS",
        summary: "Archivos vacíos",
        plan: {
          subtareas: [
            {
              id: "SUB-01",
              titulo: "Mal",
              archivos: [],
              criterios: ["c1"],
              complejidad: "baja",
            },
          ],
        },
        blocking_question: "",
      }),
    ).toThrow(/archivos/i);
  });
});
