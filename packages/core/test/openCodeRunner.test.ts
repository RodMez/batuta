import { describe, expect, it } from "vitest";
import {
  construirInvocacionOpenCode,
  OpenCodeRunner,
  parsearSalidaOpenCode,
  resolverEjecutableOpenCode,
  verificarPreflightOpenCode,
  type EjecutorComandos,
} from "../src/index.js";

describe("OpenCodeRunner (Hito 16, opencode v2.3.0)", () => {
  it("construye argumentos reales sin --auto en soloLectura y con -- antes del prompt", () => {
    const ro = construirInvocacionOpenCode({
      modelo: "openai/gpt-5",
      prompt: "--prompt-hostil",
      rol: "code-reviewer",
      permisos: { soloLectura: true },
    });
    expect(ro.args).toEqual([
      "run", "--standalone", "--archived", "--format", "json",
      "--model", "openai/gpt-5", "--agent", "code-reviewer",
      "--", "--prompt-hostil",
    ]);
    expect(ro.args).not.toContain("--auto");

    const rw = construirInvocacionOpenCode({
      modelo: "openai/gpt-5",
      prompt: "implementa",
      rol: "software-engineer",
      permisos: { soloLectura: false },
    });
    expect(rw.args).toContain("--auto");
  });

  it("resuelve opencode.exe nativo en Windows para evitar .cmd con shell: false", () => {
    const resuelto = resolverEjecutableOpenCode(
      "opencode",
      "win32",
      { APPDATA: "C:\\Users\\demo\\AppData\\Roaming" },
      (p) => p.includes("opencode.exe"),
    );
    expect(resuelto.toLowerCase()).toMatch(/opencode\.exe$/);
    expect(resolverEjecutableOpenCode("opencode", "linux", {}, () => false)).toBe("opencode");
  });

  it("parsea JSONL, extrae tokens y reintenta una vez ante salida_invalida acumulando uso", async () => {
    const okPayload = JSON.stringify({
      status: "SUCCESS",
      summary: "hecho",
      files_modified: ["src/a.ts"],
      reported_checks: [],
      continuation_notes: "",
      blocking_question: "",
    });
    const streamOk = [
      JSON.stringify({ type: "step_finish", tokens: { input: 300, output: 120 } }),
      JSON.stringify({ type: "text", part: { text: `\`\`\`json\n${okPayload}\n\`\`\`` } }),
    ].join("\n");
    const parsed = parsearSalidaOpenCode(streamOk, "default");
    expect(parsed.exito).toBe(true);
    expect(parsed.uso).toEqual({ tokensEntrada: 300, tokensSalida: 120, turnos: 1 });

    let intento = 0;
    const ejecutor: EjecutorComandos = {
      ejecutar: async () => { throw new Error("no usado"); },
      ejecutarArgs: async () => {
        intento += 1;
        return {
          codigoSalida: 0,
          salidaEstandar: intento === 1
            ? JSON.stringify({ type: "step_finish", tokens: { input: 100, output: 50 }, text: "no json" })
            : streamOk,
          salidaError: "",
          duracionMs: 10,
          timeoutVencido: false,
        };
      },
    };
    const runner = new OpenCodeRunner(ejecutor);
    const res = await runner.ejecutar(
      { task_id: "T1", agent_role: "software-engineer", spec_path: "spec.md", allowed_files: ["src/a.ts"], budget_limit_usd: 1, max_steps: 5 },
      { directorioTrabajo: process.cwd(), rol: "software-engineer", modelo: "m1", permisos: { soloLectura: false }, prompt: "hazlo" },
    );
    expect(res.exito).toBe(true);
    expect(res.reintentos).toBe(1);
    expect(res.uso).toEqual({ tokensEntrada: 400, tokensSalida: 170, turnos: 2 });

    const pre = await verificarPreflightOpenCode({
      ejecutar: async () => { throw new Error("no usado"); },
      ejecutarArgs: async () => ({ codigoSalida: 0, salidaEstandar: "opencode v2.3.0\n", salidaError: "", duracionMs: 5, timeoutVencido: false }),
    }, "opencode");
    expect(pre.ok).toBe(true);
    expect(pre.version).toBe("opencode v2.3.0");
  });
});
