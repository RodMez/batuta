import {
  DEFAULT_NOTIFICACIONES,
  ENV_TELEGRAM_BOT_TOKEN,
  ENV_TELEGRAM_CHAT_ID,
  construirEntornoSesionAgy,
  dockerRequeridoPorConfig,
  esPoliticaComandosPorDefecto,
  evaluarPoliticaComando,
  resolverSandboxDocker,
  resolverTipoRunner,
  sanitizarSalidaPersistida,
  verificarDockerDisponible,
  verificarPreflightClaudeCode,
  verificarPreflightOpenCode,
  type BatutaConfig,
} from "@batuta/core";
import { cargarConfiguracion, type EntornoCLI } from "./contexto.js";

/** Un chequeo del entorno: correcto, aviso o error, siempre con detalle. */
export interface Chequeo {
  nombre: string;
  estado: "correcto" | "aviso" | "error";
  detalle: string;
}

export interface OpcionesPreflight {
  repoDir: string;
  configPath: string;
  refBase?: string;
  simulado: boolean;
  skipModelCheck?: boolean;
}

/** Limpia secuencias ANSI de terminal para evitar spoofing en el detalle. */
function limpiarAnsi(texto: string): string {
  return texto.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[a-zA-Z]|\r/g, "");
}

const ID_MODELO_AGY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

/** Extrae la lista de identificadores de modelos a partir de la salida de 'agy models'. */
export function parsearModelosAgy(salida: string): string[] {
  const lineas = limpiarAnsi(salida).split(/\r?\n/);
  const modelos: string[] = [];
  const vistos = new Set<string>();
  for (const l of lineas.slice(0, 500)) {
    const trimmed = l.trim();
    if (!trimmed || trimmed.toLowerCase().startsWith("fetching")) {
      continue;
    }
    // Omitir cabeceras tipo "MODEL ..." y separadores.
    if (/^model\b/i.test(trimmed) || /^---+$/.test(trimmed)) {
      continue;
    }
    const partes = trimmed.split(/\s+/);
    const id = partes[0]?.replace(/^\uFEFF/, "") ?? "";
    if (!id || !ID_MODELO_AGY.test(id)) {
      continue;
    }
    if (!vistos.has(id)) {
      vistos.add(id);
      modelos.push(id);
    }
  }
  return modelos;
}

/**
 * Comprueba el entorno sin gastar nada: repositorio, Git, árbol (sin contar
 * `.batuta/`), referencia base, configuración, herramienta de agentes (solo
 * si se usará), precios y variables de modelo (solo nombres, nunca valores).
 */
export async function ejecutarChequeos(
  entorno: EntornoCLI,
  opciones: OpcionesPreflight,
): Promise<{ chequeos: Chequeo[]; config?: BatutaConfig }> {
  const chequeos: Chequeo[] = [];

  const previas = await entorno.git.comprobacionesPrevias(
    opciones.repoDir,
    opciones.refBase ?? "HEAD",
  );
  if (!previas.esRepo) {
    chequeos.push({
      nombre: "repositorio",
      estado: "error",
      detalle: `El directorio "${opciones.repoDir}" no es un repositorio Git.`,
    });
    return { chequeos };
  }
  chequeos.push({
    nombre: "repositorio",
    estado: "correcto",
    detalle: `Repositorio en "${opciones.repoDir}".`,
  });

  if (!previas.versionSuficiente) {
    chequeos.push({
      nombre: "git",
      estado: "error",
      detalle: `Versión de Git insuficiente (${previas.versionGit ?? "desconocida"}); se requiere ${"2.28.0"} o superior.`,
    });
  } else {
    chequeos.push({
      nombre: "git",
      estado: "correcto",
      detalle: `Git ${previas.versionGit} compatible.`,
    });
  }

  try {
    const sucios = await rutasSucias(entorno, opciones.repoDir);
    if (sucios.length > 0) {
      const muestra = sucios.slice(0, 5).join(", ");
      chequeos.push({
        nombre: "arbol",
        estado: "error",
        detalle: `El árbol tiene ${sucios.length} cambio(s) sin confirmar (${muestra}${sucios.length > 5 ? ", …" : ""}). Confírmalos o descártalos antes de continuar.`,
      });
    } else {
      chequeos.push({
        nombre: "arbol",
        estado: "correcto",
        detalle: "Árbol limpio (sin contar .batuta/).",
      });
    }
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    chequeos.push({
      nombre: "arbol",
      estado: "error",
      detalle: `No se pudo comprobar el estado del árbol: ${detalle}`,
    });
  }

  if (!previas.referenciaExiste) {
    chequeos.push({
      nombre: "base",
      estado: "error",
      detalle: `La referencia base "${opciones.refBase ?? "HEAD"}" no existe en el repositorio.`,
    });
  } else {
    chequeos.push({
      nombre: "base",
      estado: "correcto",
      detalle: `Referencia base "${opciones.refBase ?? "HEAD"}" válida.`,
    });
  }

  let config: BatutaConfig | undefined;
  try {
    config = await cargarConfiguracion(opciones.configPath, entorno);
    chequeos.push({
      nombre: "configuracion",
      estado: "correcto",
      detalle: `Configuración válida en "${opciones.configPath}".`,
    });
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    chequeos.push({ nombre: "configuracion", estado: "error", detalle });
    return { chequeos };
  }

  const tipoRunner = resolverTipoRunner(config);

  if (!opciones.simulado && tipoRunner === "antigravity") {
    try {
      const binPath = config.runner?.bin_path ?? "agy";
      const res = await entorno.ejecutor.ejecutarArgs(binPath, ["models"], {
        timeoutMs: 15_000,
        entornoExtra: construirEntornoSesionAgy(),
      });
      if (res.codigoSalida === 0) {
        const modelosDisponibles = parsearModelosAgy(res.salidaEstandar);
        const aliasUsados = new Set([
          config.modelos.scout,
          config.modelos.resumenes,
          config.modelos.architect,
          config.modelos["software-engineer"].baja,
          config.modelos["software-engineer"].media,
          config.modelos["software-engineer"].alta,
          config.modelos.debugger,
          config.modelos.revisores,
        ]);
        const modelosConfigurados = Array.from(
          new Set(
            Array.from(aliasUsados).map(
              (alias) => config.alias_modelos[alias]?.modelo ?? alias,
            ),
          ),
        );
        const modelosFaltantes = modelosConfigurados.filter(
          (m) => !modelosDisponibles.includes(m),
        );

        if (modelosDisponibles.length === 0) {
          chequeos.push({
            nombre: "herramienta",
            estado: "aviso",
            detalle: `Antigravity CLI respondió pero el catálogo de modelos está vacío o no se pudo interpretar. Se continúa sin validar modelos (usa --skip-model-check para silenciar).`,
          });
        } else if (modelosFaltantes.length > 0) {
          if (opciones.skipModelCheck === true) {
            chequeos.push({
              nombre: "herramienta",
              estado: "aviso",
              detalle: `Antigravity CLI disponible, pero los siguientes modelos configurados no están en el catálogo (omitido por --skip-model-check): ${modelosFaltantes.join(", ")}.`,
            });
          } else {
            const disponiblesMuestra = modelosDisponibles.slice(0, 20).join(", ");
            const mas =
              modelosDisponibles.length > 20
                ? ` (+${modelosDisponibles.length - 20} más)`
                : "";
            chequeos.push({
              nombre: "herramienta",
              estado: "error",
              detalle: `Antigravity CLI disponible, pero los siguientes modelos configurados no están disponibles en el catálogo de agy: ${modelosFaltantes.join(", ")}. Disponibles (${modelosDisponibles.length}): ${disponiblesMuestra}${mas}. Si es un alias o modelo remoto válido, repite con --skip-model-check.`,
            });
          }
        } else {
          chequeos.push({
            nombre: "herramienta",
            estado: "correcto",
            detalle: `Antigravity CLI (${binPath}) disponible y autenticado. Modelos verificados: ${modelosConfigurados.join(", ")}.`,
          });
        }
      }
 else {
        chequeos.push({
          nombre: "herramienta",
          estado: "error",
          detalle: `Antigravity CLI no respondió a 'models' (código ${res.codigoSalida}).`,
        });
      }
    } catch {
      chequeos.push({
        nombre: "herramienta",
        estado: "error",
        detalle: `No se encontró el ejecutable de Antigravity (${config.runner?.bin_path ?? "agy"}).`,
      });
    }
  } else if (!opciones.simulado && tipoRunner === "claude-code") {
    const preflight = await verificarPreflightClaudeCode(entorno.ejecutor);
    if (!preflight.ok) {
      chequeos.push({
        nombre: "herramienta",
        estado: "error",
        detalle: preflight.mensaje ?? "La herramienta de agentes no está disponible.",
      });
    } else {
      chequeos.push({
        nombre: "herramienta",
        estado: "correcto",
        detalle: `Herramienta compatible (versión ${preflight.version ?? "desconocida"}).`,
      });
    }
  } else if (!opciones.simulado && tipoRunner === "opencode") {
    const preflight = await verificarPreflightOpenCode(
      entorno.ejecutor,
      config.runner?.bin_path ?? "opencode",
    );
    if (!preflight.ok) {
      chequeos.push({
        nombre: "herramienta",
        estado: "error",
        detalle: preflight.mensaje ?? "OpenCode CLI no está disponible.",
      });
    } else {
      chequeos.push({
        nombre: "herramienta",
        estado: "correcto",
        detalle: `OpenCode CLI compatible (versión ${preflight.version ?? "desconocida"}).`,
      });
    }
  } else {
    chequeos.push({
      nombre: "herramienta",
      estado: "correcto",
      detalle: "Agentes simulados: no se necesita herramienta externa.",
    });
  }

  const sinPrecios = Object.entries(config.alias_modelos)
    .filter(([, alias]) => alias.entrada === undefined || alias.salida === undefined)
    .map(([nombre]) => nombre);
  if (sinPrecios.length > 0) {
    chequeos.push({
      nombre: "precios",
      estado: "aviso",
      detalle: `Sin precios en: ${sinPrecios.join(", ")}. Sin precios no hay límite en dólares, solo en tokens.`,
    });
  } else {
    chequeos.push({
      nombre: "precios",
      estado: "correcto",
      detalle: "Todos los alias tienen precios.",
    });
  }

  const sinDefinir = config.variables_modelo.filter(
    (nombre) => process.env[nombre] === undefined,
  );
  if (
    !opciones.simulado &&
    (tipoRunner === "claude-code" || tipoRunner === "opencode") &&
    config.variables_modelo.length === 0
  ) {
    chequeos.push({
      nombre: "variables",
      estado: "error",
      detalle:
        `Configuración explícita requerida: define "variables_modelo" (por ejemplo ["ANTHROPIC_API_KEY"]) para usar el ejecutor "${tipoRunner}".`,
    });
  } else if (sinDefinir.length > 0) {
    chequeos.push({
      nombre: "variables",
      estado: "aviso",
      detalle: `Variables no definidas en el entorno: ${sinDefinir.join(", ")}.`,
    });
  } else if (config.variables_modelo.length > 0) {
    chequeos.push({
      nombre: "variables",
      estado: "correcto",
      detalle: `Variables de modelo definidas: ${config.variables_modelo.join(", ")}.`,
    });
  } else {
    chequeos.push({
      nombre: "variables",
      estado: "correcto",
      detalle: "Sin variables de modelo requeridas.",
    });
  }

  // Evaluación real de `politica_comandos` sobre `preparacion` y `gates`.
  const pol = config.politica_comandos;
  const esPolDefault = esPoliticaComandosPorDefecto(pol);
  const comandosEvaluar = [
    ...config.preparacion.map((comando, idx) => ({
      etiqueta: `preparacion[${idx}]`,
      comando,
    })),
    ...config.gates.map((g) => ({
      etiqueta: `gate:${g.nombre}`,
      comando: g.comando,
    })),
  ];
  const bloqueados: string[] = [];
  const registrados: string[] = [];
  for (const item of comandosEvaluar) {
    const ev = evaluarPoliticaComando(item.comando, pol);
    if (ev.accion === "pedir_confirmacion") {
      bloqueados.push(`${item.etiqueta} (${ev.riesgo}: ${ev.motivo})`);
    } else if (ev.accion === "registrar") {
      registrados.push(`${item.etiqueta} (${ev.riesgo})`);
    }
  }
  if (bloqueados.length > 0) {
    chequeos.push({
      nombre: "politica_comandos",
      estado: "error",
      detalle: `Comandos bloqueados por politica_comandos (pedir_confirmacion): ${bloqueados.join(", ")}.`,
    });
  } else if (!esPolDefault && registrados.length > 0) {
    chequeos.push({
      nombre: "politica_comandos",
      estado: "aviso",
      detalle: `Política personalizada activa; comandos que se registrarán: ${registrados.join(", ")}.`,
    });
  } else if (!esPolDefault) {
    chequeos.push({
      nombre: "politica_comandos",
      estado: "correcto",
      detalle: `Política personalizada activa (bajo: ${pol.bajo}, medio: ${pol.medio}, alto: ${pol.alto}); sin comandos bloqueados.`,
    });
  }

  if (config.specs_en_repo === false) {
    chequeos.push({
      nombre: "specs_en_repo",
      estado: "correcto",
      detalle:
        'specs_en_repo: false activo; las especificaciones aprobadas se guardan únicamente en .batuta/runs/<run_id>/spec.md.',
    });
  }

  const eventosDefault = new Set<string>(DEFAULT_NOTIFICACIONES.eventos);
  const eventosConfig = new Set<string>(config.notificaciones.eventos);
  const mismosEventos =
    eventosConfig.size === eventosDefault.size &&
    Array.from(eventosConfig).every((e) => eventosDefault.has(e));
  if (
    config.notificaciones.canal !== DEFAULT_NOTIFICACIONES.canal ||
    !mismosEventos
  ) {
    const faltan = [ENV_TELEGRAM_BOT_TOKEN, ENV_TELEGRAM_CHAT_ID].filter(
      (nombre) => !process.env[nombre]?.trim(),
    );
    if (faltan.length === 0) {
      chequeos.push({
        nombre: "notificaciones",
        estado: "correcto",
        detalle: `TelegramNotifier activo (eventos: ${config.notificaciones.eventos.join(", ")}).`,
      });
    } else {
      chequeos.push({
        nombre: "notificaciones",
        estado: "aviso",
        detalle: `TelegramNotifier inactivo: faltan variables de entorno (${faltan.join(", ")}). Se usará NotificadorNulo.`,
      });
    }
  }

  if (config.revision?.habilitada === true) {
    const modeloRevisor =
      config.alias_modelos[config.modelos.revisores]?.modelo ??
      config.modelos.revisores;
    const modeloMedia =
      config.alias_modelos[config.modelos["software-engineer"].media]?.modelo ??
      config.modelos["software-engineer"].media;
    const modeloAlta =
      config.alias_modelos[config.modelos["software-engineer"].alta]?.modelo ??
      config.modelos["software-engineer"].alta;
    if (modeloRevisor === modeloMedia || modeloRevisor === modeloAlta) {
      chequeos.push({
        nombre: "revisores",
        estado: "aviso",
        detalle: `El modelo de revisores ("${modeloRevisor}") coincide con software-engineer; se recomienda usar un modelo independiente (ver ADR 025).`,
      });
    }
  }

  if (dockerRequeridoPorConfig(config)) {
    const sandbox = resolverSandboxDocker(config);
    const ver = await verificarDockerDisponible(
      entorno.ejecutor,
      sandbox.imagen,
      { timeoutMs: sandbox.timeout_arranque_ms },
    );
    if (!ver.ok) {
      chequeos.push({
        nombre: "sandbox_docker",
        estado: "error",
        detalle: `Docker sandbox requerido pero no disponible (${ver.paso}): ${ver.detalle}.`,
      });
    } else {
      const versionTexto = ver.version ? ` (daemon ${ver.version})` : "";
      chequeos.push({
        nombre: "sandbox_docker",
        estado: "correcto",
        detalle: `Docker operativo${versionTexto}; imagen "${sandbox.imagen}" disponible localmente (red gates: ${sandbox.red}).`,
      });
      if (sandbox.usuario === "0:0") {
        chequeos.push({
          nombre: "sandbox_docker_usuario",
          estado: "aviso",
          detalle:
            'sandbox_docker.usuario es "0:0" (root); se recomienda un uid:gid sin privilegios (p. ej. "1000:1000").',
        });
      }
      if (
        process.platform === "win32" &&
        !sandbox.volumen_node_modules &&
        !sandbox.preparacion_en_docker
      ) {
        chequeos.push({
          nombre: "sandbox_docker_node_modules",
          estado: "aviso",
          detalle:
            "En Windows sin volumen_node_modules ni preparacion_en_docker, los binarios nativos de node_modules (p. ej. better-sqlite3) pueden ser incompatibles con el contenedor Linux.",
        });
      }
    }
  }

  return { chequeos, config };
}

/** Rutas con cambios sin confirmar, excluyendo `.batuta/`. */
async function rutasSucias(
  entorno: EntornoCLI,
  repoDir: string,
): Promise<string[]> {
  const res = await entorno.ejecutor.ejecutarArgs(
    "git",
    ["status", "--porcelain=v1", "-z", "-uall"],
    { cwd: repoDir },
  );
  if (res.codigoSalida !== 0) {
    const err = sanitizarSalidaPersistida(res.salidaError.trim(), { maxBytes: 500 });
    throw new Error(
      `git status falló (código ${res.codigoSalida ?? "null"})${err ? `: ${err}` : ""}`,
    );
  }
  const sucias: string[] = [];
  for (const token of res.salidaEstandar.split("\0")) {
    if (token.length < 4) continue;
    // Formato `XY ruta`; en renombres el origen viene sin prefijo y se ignora.
    if (token[2] !== " ") continue;
    const ruta = token.slice(3).replace(/\\/g, "/");
    if (ruta === ".batuta" || ruta.startsWith(".batuta/")) continue;
    sucias.push(ruta);
  }
  return sucias;
}

/** Formatea los chequeos en líneas sobrias para la terminal. */
export function formatearChequeos(chequeos: Chequeo[]): string {
  return chequeos
    .map((c) => {
      const marca =
        c.estado === "correcto" ? "ok" : c.estado === "aviso" ? "AVISO" : "ERROR";
      return `${marca} - ${c.nombre}: ${c.detalle}`;
    })
    .join("\n");
}
