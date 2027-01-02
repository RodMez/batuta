import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BatutaConfigSchema,
  DEFAULT_SANDBOX_DOCKER,
  dockerRequeridoPorConfig,
  loadBatutaConfig,
  parseBatutaConfig,
  parseBatutaConfigYaml,
  resolverAislamientoGate,
  resolverSandboxDocker,
  resolverTipoRunner,
  seleccionarGatesPorFase,
  sinGatesDeSubtarea,
} from "../src/index.js";

/**
 * Configuración del piloto (sección 18 del diseño). Se usa tal cual como
 * ejemplo de carga válida (CA-2).
 */
const PILOTO_YAML = [
  "proyecto: ruta/al/repo/cuotamoto",
  "preparacion:",
  "  - npm ci --ignore-scripts",
  "entorno_gates:",
  '  DATABASE_URL: "file:./data/test.db"',
  '  ADMIN_PASSWORD: "test-password-12345"',
  '  AUTH_SECRET: "ci-secret-minimo-32-caracteres-xxxxxx"',
  "gates:",
  '  - { nombre: lint,      comando: "npm run lint",          timeout_seg: 60 }',
  '  - { nombre: tipos,     comando: "npm run typecheck",     timeout_seg: 60 }',
  '  - { nombre: tests,     comando: "npm test",              timeout_seg: 120 }',
  '  - { nombre: cobertura, comando: "npm run test:coverage", timeout_seg: 120 }',
  '  - { nombre: build,     comando: "npm run build",         timeout_seg: 240 }',
  "rutas_prohibidas:",
  '  - ".env*"',
  '  - "Dockerfile"',
  '  - "docker-compose.yml"',
  '  - "docker-entrypoint.sh"',
  '  - "README_COOLIFY.md"',
  '  - "scripts/backup.mjs"',
  '  - "scripts/migrate.mjs"',
  '  - "drizzle/"',
  '  - ".github/workflows/"',
  '  - "package-lock.json"',
  '  - "data/"',
  "",
].join("\n");

function baseValida(): Record<string, unknown> {
  return {
    proyecto: "ruta/al/repo",
    gates: [{ nombre: "lint", comando: "npm run lint", timeout_seg: 60 }],
  };
}

describe("configuración (CA-1, CA-2, CA-3)", () => {
  it("expone el esquema de configuración", () => {
    expect(BatutaConfigSchema).toBeDefined();
  });

  it("la configuración del piloto se carga y produce los valores esperados", () => {
    const config = parseBatutaConfigYaml(PILOTO_YAML);
    expect(config.proyecto).toBe("ruta/al/repo/cuotamoto");
    expect(config.preparacion).toEqual(["npm ci --ignore-scripts"]);
    expect(config.entorno_gates).toEqual({
      DATABASE_URL: "file:./data/test.db",
      ADMIN_PASSWORD: "test-password-12345",
      AUTH_SECRET: "ci-secret-minimo-32-caracteres-xxxxxx",
    });
    expect(config.gates.map((g) => g.nombre)).toEqual([
      "lint",
      "tipos",
      "tests",
      "cobertura",
      "build",
    ]);
    expect(config.gates[2]).toMatchObject({
      comando: "npm test",
      timeout_seg: 120,
    });
    expect(config.rutas_prohibidas).toHaveLength(11);
    expect(config.rutas_prohibidas[0]).toBe(".env*");
    // Valores por defecto de la sección 7.
    expect(config.ejecutor).toBe("claude-code");
    expect(config.limites.intentos_por_subtarea).toBe(3);
    expect(config.aprobaciones.H1_spec).toBe(true);
    expect(config.modelos.scout).toBe("rapido");
    expect(config.version_esquema).toBe(1);
  });

  it("loadBatutaConfig lee el mismo YAML desde un archivo", async () => {
    const dir = await mkdtemp(join(tmpdir(), "batuta-hito1-"));
    try {
      const ruta = join(dir, "batuta.yaml");
      await writeFile(ruta, PILOTO_YAML, "utf8");
      const config = await loadBatutaConfig(ruta);
      expect(config.proyecto).toBe("ruta/al/repo/cuotamoto");
      expect(config.gates).toHaveLength(5);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("los alias por defecto no llevan precios inventados (CA-7)", () => {
    const config = parseBatutaConfigYaml(PILOTO_YAML);
    for (const alias of Object.values(config.alias_modelos)) {
      expect(alias.entrada).toBeUndefined();
      expect(alias.salida).toBeUndefined();
      expect(alias.ventana).toBeGreaterThan(0);
    }
  });

  it("los precios explícitos por alias siguen aceptándose", () => {
    const config = parseBatutaConfig({
      ...baseValida(),
      alias_modelos: {
        rapido: { modelo: "m-rapido", entrada: 1, salida: 2, ventana: 100_000 },
      },
      modelos: {
        scout: "rapido",
        resumenes: "rapido",
        architect: "rapido",
        "software-engineer": {
          baja: "rapido",
          media: "rapido",
          alta: "rapido",
        },
        debugger: "rapido",
        revisores: "rapido",
      },
    });
    expect(config.alias_modelos["rapido"]).toMatchObject({
      entrada: 1,
      salida: 2,
    });
  });

  it("falta un gate: falla indicando la ruta", () => {
    const { gates: _omit, ...sinGates } = baseValida();
    expect(_omit).toBeDefined();
    expect(() => parseBatutaConfig(sinGates)).toThrow(/gates/);
  });

  it("un timeout no positivo falla indicando la ruta", () => {
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        gates: [{ nombre: "lint", comando: "npm run lint", timeout_seg: 0 }],
      }),
    ).toThrow(/timeout_seg/);
  });

  it("un rol que apunta a un alias no definido falla indicando la ruta", () => {
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        modelos: {
          scout: "inexistente",
          resumenes: "rapido",
          architect: "fuerte",
          "software-engineer": {
            baja: "rapido",
            media: "medio",
            alta: "fuerte",
          },
          debugger: "fuerte",
          revisores: "revisor",
        },
      }),
    ).toThrow(/scout/);
  });

  it("nombres de gate repetidos fallan indicando la ruta", () => {
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        gates: [
          { nombre: "lint", comando: "npm run lint", timeout_seg: 60 },
          { nombre: "lint", comando: "npm test", timeout_seg: 60 },
        ],
      }),
    ).toThrow(/nombre/);
  });

  it("un campo desconocido falla indicando la ruta", () => {
    expect(() =>
      parseBatutaConfig({ ...baseValida(), campo_extra: 1 }),
    ).toThrow(/campo_extra/);
  });

  it("los nuevos límites del hito 6 tienen valor por defecto y aceptan override", () => {
    const config = parseBatutaConfig(baseValida());
    expect(config.limites.preguntas_bloqueantes).toBe(3);
    expect(config.limites.continuaciones_por_subtarea).toBe(2);
    expect(config.limites.timeout_preparacion_seg).toBe(600);

    const conOverride = parseBatutaConfig({
      ...baseValida(),
      limites: {
        intentos_por_subtarea: 3,
        tokens_por_ejecucion: 1000,
        minutos_por_ejecucion: 10,
        lineas_de_diff_max: 100,
        usd_por_agente: 1,
        pasos_por_agente: 5,
        timeout_comando_seg: 30,
        preguntas_bloqueantes: 5,
        continuaciones_por_subtarea: 1,
        timeout_preparacion_seg: 120,
      },
    });
    expect(conOverride.limites.preguntas_bloqueantes).toBe(5);
    expect(conOverride.limites.continuaciones_por_subtarea).toBe(1);
    expect(conOverride.limites.timeout_preparacion_seg).toBe(120);
  });

  it("usd_por_ejecucion es opcional sin valor por defecto", () => {
    expect(parseBatutaConfig(baseValida()).limites.usd_por_ejecucion).toBeUndefined();
    const conTope = parseBatutaConfig({
      ...baseValida(),
      limites: {
        intentos_por_subtarea: 3,
        tokens_por_ejecucion: 1000,
        minutos_por_ejecucion: 10,
        lineas_de_diff_max: 100,
        usd_por_agente: 1,
        pasos_por_agente: 5,
        timeout_comando_seg: 30,
        usd_por_ejecucion: 4.5,
      },
    });
    expect(conTope.limites.usd_por_ejecucion).toBe(4.5);
  });

  it("runner es opcional y resolverTipoRunner respeta la compatibilidad hacia atrás con ejecutor", () => {
    // Caso 1: Config estándar sin runner explícito -> runner es undefined, tipo es claude-code
    const configPorDefecto = parseBatutaConfig(baseValida());
    expect(configPorDefecto.runner).toBeUndefined();
    expect(configPorDefecto.ejecutor).toBe("claude-code");

    // Caso 2: Config con ejecutor explícito claude-code sin sección runner -> debe mantenerse claude-code
    const configClaude = parseBatutaConfig({
      ...baseValida(),
      ejecutor: "claude-code",
    });
    expect(configClaude.runner).toBeUndefined();

    // Caso 3: Config con runner explícito tipo antigravity
    const configAgy = parseBatutaConfig({
      ...baseValida(),
      runner: {
        tipo: "antigravity",
        bin_path: "agy",
      },
    });
    expect(configAgy.runner?.tipo).toBe("antigravity");

    // Caso 4: Config con ejecutor antigravity sin runner explícito
    const configEjecutorAgy = parseBatutaConfig({
      ...baseValida(),
      ejecutor: "antigravity",
    });
    expect(configEjecutorAgy.ejecutor).toBe("antigravity");

    expect(resolverTipoRunner(configPorDefecto)).toBe("claude-code");
    expect(resolverTipoRunner(configClaude)).toBe("claude-code");
    expect(resolverTipoRunner(configAgy)).toBe("antigravity");
    expect(resolverTipoRunner(configEjecutorAgy)).toBe("antigravity");
  });

  it("ADR 028: gate.fase es opcional (omitida equivale a subtarea) y seleccionarGatesPorFase filtra", () => {
    const config = parseBatutaConfig({
      ...baseValida(),
      gates: [
        { nombre: "lint", comando: "npm run lint", timeout_seg: 60, fase: "subtarea" },
        { nombre: "tipos", comando: "npm run typecheck", timeout_seg: 60 },
        { nombre: "build", comando: "npm run build", timeout_seg: 120, fase: "final" },
        { nombre: "smoke", comando: "npm run smoke", timeout_seg: 60, fase: "ambas" },
      ],
    });
    expect(seleccionarGatesPorFase(config.gates, "subtarea").map((g) => g.nombre)).toEqual([
      "lint",
      "tipos",
      "smoke",
    ]);
    expect(seleccionarGatesPorFase(config.gates, "final").map((g) => g.nombre)).toEqual([
      "build",
      "smoke",
    ]);
    expect(sinGatesDeSubtarea(config.gates)).toBe(false);

    const soloFinal = parseBatutaConfig({
      ...baseValida(),
      gates: [{ nombre: "build", comando: "npm run build", timeout_seg: 120, fase: "final" }],
    });
    expect(sinGatesDeSubtarea(soloFinal.gates)).toBe(true);
    expect(seleccionarGatesPorFase(soloFinal.gates, "subtarea")).toEqual([]);
    expect(seleccionarGatesPorFase(soloFinal.gates, "final").map((g) => g.nombre)).toEqual([
      "build",
    ]);

    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        gates: [{ nombre: "x", comando: "echo ok", timeout_seg: 10, fase: "invalida" }],
      }),
    ).toThrow(/fase/);
  });

  it("Hito 12: revision es opcional, aplica defaults seguros y rechaza revisores duplicados", () => {
    const sinRevision = parseBatutaConfig(baseValida());
    expect(sinRevision.revision).toBeUndefined();

    const habilitada = parseBatutaConfig({
      ...baseValida(),
      revision: { habilitada: true },
    });
    expect(habilitada.revision?.habilitada).toBe(true);
    expect(habilitada.revision?.politica).toBe("informar");
    expect(habilitada.revision?.revisores).toEqual([
      "code-reviewer",
      "security-reviewer",
      "database-reviewer",
    ]);
    expect(habilitada.revision?.patrones_bd).toContain("drizzle/");

    const personalizada = parseBatutaConfig({
      ...baseValida(),
      revision: {
        habilitada: true,
        revisores: ["code-reviewer", "security-reviewer"],
        patrones_bd: ["db/"],
        politica: "bloquear",
      },
    });
    expect(personalizada.revision?.politica).toBe("bloquear");
    expect(personalizada.revision?.revisores).toEqual([
      "code-reviewer",
      "security-reviewer",
    ]);

    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        revision: {
          habilitada: true,
          revisores: ["code-reviewer", "code-reviewer"],
        },
      }),
    ).toThrow(/revisores/i);

    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        revision: {
          habilitada: true,
          max_rondas: 2,
        },
      }),
    ).toThrow(/max_rondas/i);
  });

  it("Hito 12b: acepta politica corregir, max_correcciones (1..3) y al_agotar_rondas", () => {
    const def = parseBatutaConfig({
      ...baseValida(),
      revision: { habilitada: true, politica: "corregir" },
    });
    expect(def.revision?.politica).toBe("corregir");
    expect(def.revision?.max_correcciones).toBe(1);
    expect(def.revision?.al_agotar_rondas).toBe("informar");

    const custom = parseBatutaConfig({
      ...baseValida(),
      revision: {
        habilitada: true,
        politica: "corregir",
        max_correcciones: 3,
        al_agotar_rondas: "bloquear",
      },
    });
    expect(custom.revision?.max_correcciones).toBe(3);
    expect(custom.revision?.al_agotar_rondas).toBe("bloquear");

    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        revision: { habilitada: true, max_correcciones: 0 },
      }),
    ).toThrow(/max_correcciones/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        revision: { habilitada: true, max_correcciones: 4 },
      }),
    ).toThrow(/max_correcciones/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        revision: { habilitada: true, al_agotar_rondas: "reintentar" },
      }),
    ).toThrow(/al_agotar_rondas/i);
  });

  it("Hito 18: sandbox_docker y gate.aislamiento son opcionales, aplican defaults seguros y rechazan valores invalidos", () => {
    const sinDocker = parseBatutaConfig(baseValida());
    expect(sinDocker.sandbox_docker).toBeUndefined();
    expect(dockerRequeridoPorConfig(sinDocker)).toBe(false);
    expect(resolverSandboxDocker(sinDocker)).toEqual(DEFAULT_SANDBOX_DOCKER);
    expect(resolverAislamientoGate(sinDocker.gates[0]!, sinDocker)).toBe("host");

    const habilitado = parseBatutaConfig({
      ...baseValida(),
      sandbox_docker: { habilitado: true },
      gates: [
        { nombre: "lint", comando: "npm run lint", timeout_seg: 60 },
        {
          nombre: "local",
          comando: "npm run check",
          timeout_seg: 60,
          aislamiento: "host",
        },
      ],
    });
    expect(dockerRequeridoPorConfig(habilitado)).toBe(true);
    expect(habilitado.sandbox_docker?.imagen).toBe("node:22-bookworm-slim");
    expect(habilitado.sandbox_docker?.red).toBe("none");
    expect(habilitado.sandbox_docker?.solo_lectura).toBe(true);
    expect(habilitado.sandbox_docker?.usuario).toBe("1000:1000");
    expect(habilitado.sandbox_docker?.tmpfs_noexec).toBe(false);
    expect(habilitado.sandbox_docker?.preparacion_en_docker).toBe(false);
    expect(habilitado.sandbox_docker?.red_preparacion).toBe("bridge");
    expect(resolverAislamientoGate(habilitado.gates[0]!, habilitado)).toBe("docker");
    expect(resolverAislamientoGate(habilitado.gates[1]!, habilitado)).toBe("host");

    const soloUnGateDocker = parseBatutaConfig({
      ...baseValida(),
      gates: [
        {
          nombre: "lint",
          comando: "npm run lint",
          timeout_seg: 60,
          aislamiento: "docker",
        },
      ],
    });
    expect(dockerRequeridoPorConfig(soloUnGateDocker)).toBe(true);
    expect(resolverAislamientoGate(soloUnGateDocker.gates[0]!, soloUnGateDocker)).toBe(
      "docker",
    );

    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        sandbox_docker: { habilitado: true, imagen: "--privileged" },
      }),
    ).toThrow(/imagen/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        sandbox_docker: { habilitado: true, imagen: "node:22 evil" },
      }),
    ).toThrow(/imagen/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        sandbox_docker: { habilitado: true, usuario: "root" },
      }),
    ).toThrow(/usuario/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        sandbox_docker: { habilitado: true, cpus: "0" },
      }),
    ).toThrow(/cpus/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        sandbox_docker: { habilitado: true, red: "host" },
      }),
    ).toThrow(/red/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        sandbox_docker: { habilitado: true, opcion_desconocida: true },
      }),
    ).toThrow(/opcion_desconocida/i);
    expect(() =>
      parseBatutaConfig({
        ...baseValida(),
        gates: [
          {
            nombre: "lint",
            comando: "npm run lint",
            timeout_seg: 60,
            aislamiento: "podman",
          },
        ],
      }),
    ).toThrow(/aislamiento/i);
  });
});
