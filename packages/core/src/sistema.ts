import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";

/**
 * Reloj inyectable. Solo entrega la hora en ISO 8601; las funciones puras
 * (reductor, ids, rutas, troceado del registro) nunca lo leen, así las
 * pruebas usan un reloj fijo sin depender de la hora real.
 */
export interface Reloj {
  ahoraIso(): string;
}

/** Reloj del sistema para producción. */
export const relojSistema: Reloj = {
  ahoraIso: (): string => new Date().toISOString(),
};

/**
 * Mínimo de entrada/salida de archivos que necesita el registro.
 * Toda la E/S del hito 2 pasa por aquí para poder probarla con un
 * sistema en memoria, sin tocar el disco real.
 */
export interface SistemaArchivos {
  crearDir(ruta: string): Promise<void>;
  leerArchivo(ruta: string): Promise<string>;
  escribirArchivo(ruta: string, datos: string): Promise<void>;
  /** Escribe solo si el archivo no existe; falla en caso contrario. */
  escribirExclusivo(ruta: string, datos: string): Promise<void>;
  agregarArchivo(ruta: string, datos: string): Promise<void>;
  renombrar(origen: string, destino: string): Promise<void>;
  listarDir(ruta: string): Promise<string[]>;
  borrar(ruta: string): Promise<void>;
  /** Devuelve true si `ruta` es un enlace simbólico o junction; false si no existe. */
  esEnlaceSimbolico(ruta: string): Promise<boolean>;
  /** Resuelve la ruta canónica real siguiendo enlaces simbólicos. */
  rutaReal(ruta: string): Promise<string>;
}

/** Implementación real sobre `node:fs/promises` (Windows y Linux). */
export const sistemaArchivosNode: SistemaArchivos = {
  crearDir: (ruta: string): Promise<void> => {
    return mkdir(ruta, { recursive: true }).then((): void => undefined);
  },
  leerArchivo: (ruta: string): Promise<string> => {
    return readFile(ruta, "utf8");
  },
  escribirArchivo: (ruta: string, datos: string): Promise<void> => {
    return writeFile(ruta, datos, "utf8").then((): void => undefined);
  },
  escribirExclusivo: (ruta: string, datos: string): Promise<void> => {
    return writeFile(ruta, datos, { encoding: "utf8", flag: "wx" }).then(
      (): void => undefined,
    );
  },
  agregarArchivo: (ruta: string, datos: string): Promise<void> => {
    return appendFile(ruta, datos, "utf8").then((): void => undefined);
  },
  renombrar: (origen: string, destino: string): Promise<void> => {
    return rename(origen, destino).then((): void => undefined);
  },
  listarDir: (ruta: string): Promise<string[]> => {
    return readdir(ruta);
  },
  borrar: (ruta: string): Promise<void> => {
    return rm(ruta).then((): void => undefined);
  },
  esEnlaceSimbolico: async (ruta: string): Promise<boolean> => {
    try {
      const info = await lstat(ruta);
      return info.isSymbolicLink();
    } catch (error) {
      if (esNoEncontrado(error)) return false;
      throw error;
    }
  },
  rutaReal: (ruta: string): Promise<string> => {
    return realpath(ruta);
  },
};

/** Indica si un error de E/S es "no existe" (código ENOENT). */
export function esNoEncontrado(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/** Mensaje corto de un error desconocido, sin exponer el entorno. */
export function detalleError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Comprueba si un proceso sigue vivo por su PID de forma portable
 * (Windows y Linux) sin enviar una señal destructiva.
 * En Linux, si el proceso está en estado zombi ('Z'), se considera muerto.
 */
export function existeProceso(pid: number): boolean {
  if (pid <= 0 || !Number.isInteger(pid)) {
    return false;
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "EPERM"
    ) {
      return true;
    }
    return false;
  }

  // En Linux, un proceso zombie responde a kill(pid, 0) pero ya terminó.
  // Se considera muerto leyendo su estado en /proc/<pid>/stat.
  if (process.platform === "linux") {
    try {
      const rutaStat = `/proc/${pid}/stat`;
      if (existsSync(rutaStat)) {
        const contenido = readFileSync(rutaStat, "utf8");
        const finNombre = contenido.lastIndexOf(")");
        if (finNombre !== -1) {
          const estado = contenido.slice(finNombre + 2).trim().charAt(0);
          if (estado === "Z" || estado === "X") {
            return false;
          }
        }
      }
    } catch {
      return false;
    }
  }

  return true;
}

let inicioProcesoActualCache: string | null | undefined;

/**
 * Obtiene la hora de inicio del proceso indicada por el SO (portable
 * Linux / macOS / Windows sin shell) para detectar reciclaje de PIDs en locks.
 * Cachea el valor de `process.pid` para evitar llamadas repetidas.
 * Devuelve `null` si el proceso no existe o no puede consultarse.
 */
export async function obtenerHoraInicioProceso(
  pid: number,
): Promise<string | null> {
  if (pid <= 0 || !Number.isInteger(pid)) {
    return null;
  }
  if (pid === process.pid && inicioProcesoActualCache !== undefined) {
    return inicioProcesoActualCache;
  }

  let resultado: string | null = null;
  if (process.platform === "linux") {
    try {
      const rutaStat = `/proc/${pid}/stat`;
      if (existsSync(rutaStat)) {
        const contenido = readFileSync(rutaStat, "utf8");
        const finNombre = contenido.lastIndexOf(")");
        if (finNombre !== -1) {
          const campos = contenido.slice(finNombre + 2).trim().split(/\s+/);
          // Tras "(comm) ", el campo starttime (22 global) ocupa el índice 19.
          const startTicks = campos[19];
          if (startTicks) {
            resultado = `linux-ticks:${startTicks}`;
          }
        }
      }
    } catch {
      resultado = null;
    }
  } else if (process.platform === "win32") {
    resultado = await new Promise<string | null>((resolve) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
        ],
        { windowsHide: true, timeout: 3000 },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          const texto = stdout.trim();
          resolve(texto.length > 0 ? texto : null);
        },
      );
    });
  } else if (process.platform === "darwin") {
    resultado = await new Promise<string | null>((resolve) => {
      execFile(
        "ps",
        ["-o", "lstart=", "-p", String(pid)],
        { timeout: 3000 },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          const texto = stdout.trim();
          resolve(texto.length > 0 ? texto : null);
        },
      );
    });
  }

  if (pid === process.pid) {
    inicioProcesoActualCache = resultado;
  }
  return resultado;
}

