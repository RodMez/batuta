import {
  GithubIssueTaskSource,
  MotorFlujo,
  RunStore,
  asegurarExclusionBatuta as asegurarExclusionBatutaCore,
  parsePlan,
} from "@batuta/core";
import {
  cargarGuion,
  crearRunner,
  dirBatutaDe,
  leerReglasRepo,
  resolverNotificador,
  resolverRepo,
  rutaConfig,
  type EntornoCLI,
} from "../contexto.js";
import { ejecutarChequeos, formatearChequeos } from "../preflight.js";
import {
  CODIGO_USO,
  clasificarCodigoError,
  formatearError,
  presentarResultado,
  type ResultadoCLI,
} from "../salida.js";

export interface ArgsRun {
  spec?: string;
  plan?: string;
  brief?: string;
  issue?: string;
  githubRepo?: string;
  etiquetaConfianza?: string;
  configPath?: string;
  repoDir?: string;
  base?: string;
  simulado?: string;
  skipModelCheck?: boolean;
  debug: boolean;
}

/**
 * Asegura `.batuta/` en el archivo `info/exclude` común de Git para que
 * la carpeta de ejecuciones no ensucie el árbol ni falle la comprobación
 * de limpio (funciona también cuando `.git` es un archivo).
 */
export async function asegurarExclusionBatuta(
  entorno: EntornoCLI,
  repoDir: string,
): Promise<void> {
  await asegurarExclusionBatutaCore(
    entorno.fs,
    repoDir,
    entorno.ejecutor,
    [".batuta/"],
  );
}

export async function ejecutarRun(
  args: ArgsRun,
  entorno: EntornoCLI,
): Promise<ResultadoCLI> {
  try {
    return await ejecutarRunInterno(args, entorno);
  } catch (error) {
    return { texto: formatearError(error, args.debug), codigo: clasificarCodigoError(error) };
  }
}

async function ejecutarRunInterno(
  args: ArgsRun,
  entorno: EntornoCLI,
): Promise<ResultadoCLI> {
  const modoBrief = args.brief !== undefined;
  const modoIssue = args.issue !== undefined;
  const tieneManual = args.spec !== undefined || args.plan !== undefined;
  const modosActivos = [modoBrief, modoIssue, tieneManual].filter(Boolean).length;

  if (modosActivos > 1) {
    throw new Error(
      "Argumentos ambiguos: usa <brief.md>, --issue <N> O --spec <spec.md> --plan <plan.json>, no varios a la vez.",
    );
  }
  if (!modoBrief && !modoIssue) {
    if (!args.spec) throw new Error("Falta <brief.md>, --issue <N> o --spec <spec.md>.");
    if (!args.plan) throw new Error("Falta --plan <plan.json>.");
  }

  const repoDir = resolverRepo(args.repoDir);
  const configPath = rutaConfig(repoDir, args.configPath);

  let briefContenido: string | undefined;
  let specContenido: string | undefined;
  let planContenido: unknown;

  if (modoIssue) {
    let source = entorno.taskSource;
    if (!source) {
      const ghRepo = (args.githubRepo ?? process.env["BATUTA_GITHUB_REPO"])?.trim();
      if (!ghRepo) {
        throw new Error(
          "Falta --github-repo <owner/repo> (o la variable BATUTA_GITHUB_REPO) para usar --issue.",
        );
      }
      source = new GithubIssueTaskSource({
        repo: ghRepo,
        etiquetaConfianza: args.etiquetaConfianza,
        token: process.env["BATUTA_GITHUB_TOKEN"] ?? process.env["GITHUB_TOKEN"],
      });
    }
    const externo = await source.obtenerBrief(args.issue!);
    briefContenido = externo.briefMarkdown;
  } else if (modoBrief) {
    try {
      briefContenido = await entorno.fs.leerArchivo(args.brief!);
    } catch {
      throw new Error(`No se puede leer el brief en "${args.brief}".`);
    }
    if (briefContenido.trim().length === 0) {
      throw new Error(`El brief en "${args.brief}" está vacío.`);
    }
  } else {
    try {
      specContenido = await entorno.fs.leerArchivo(args.spec!);
    } catch {
      throw new Error(`No se puede leer la spec en "${args.spec}".`);
    }
    try {
      const textoPlan = await entorno.fs.leerArchivo(args.plan!);
      planContenido = JSON.parse(textoPlan) as unknown;
    } catch {
      throw new Error(`No se puede leer el plan en "${args.plan}" (debe ser JSON válido).`);
    }
    let planValido;
    try {
      planValido = parsePlan(planContenido);
    } catch (error) {
      const detalle = error instanceof Error ? error.message : String(error);
      throw new Error(`Plan inválido: ${detalle}`);
    }
    void planValido;
  }

  const reglasRepo = await leerReglasRepo(repoDir, entorno.fs);
  await asegurarExclusionBatuta(entorno, repoDir);

  const { chequeos, config } = await ejecutarChequeos(entorno, {
    repoDir,
    configPath,
    refBase: args.base,
    simulado: args.simulado !== undefined,
    skipModelCheck: args.skipModelCheck === true,
  });
  if (!config || chequeos.some((c) => c.estado === "error")) {
    return {
      texto: ["El preflight no pasó:", formatearChequeos(chequeos)].join("\n"),
      codigo: CODIGO_USO,
    };
  }

  let guion;
  if (args.simulado) {
    guion = await cargarGuion(args.simulado, entorno);
  }
  const dirBatuta = dirBatutaDe(repoDir);
  const store = new RunStore(dirBatuta, entorno.fs, entorno.reloj);
  const motor = new MotorFlujo({
    runner: crearRunner(entorno, config, guion, 0),
    git: entorno.git,
    ejecutor: entorno.ejecutor,
    store,
    reloj: entorno.reloj,
    notificador: resolverNotificador(entorno, config),
    fs: entorno.fs,
  });
  const resultado = await motor.iniciar(
    modoBrief || modoIssue
      ? {
          config,
          briefContenido,
          reglasRepo,
          directorioRepo: repoDir,
          dirBatuta,
          refBase: args.base,
          configOrigenPath: configPath,
        }
      : {
          config,
          specContenido,
          planContenido,
          reglasRepo,
          directorioRepo: repoDir,
          dirBatuta,
          refBase: args.base,
          configOrigenPath: configPath,
        },
  );
  return presentarResultado(resultado, dirBatuta);
}
