import { DEFAULT_POLITICA_COMANDOS, type PoliticaComandos } from "./config.js";

export type RiesgoComando = "bajo" | "medio" | "alto";
export type AccionPoliticaComando = "permitir" | "registrar" | "pedir_confirmacion";

export interface EvaluacionPoliticaComando {
  riesgo: RiesgoComando;
  accion: AccionPoliticaComando;
  motivo: string;
}

interface ReglaRiesgo {
  patron: RegExp;
  motivo: string;
}

const REGLAS_ALTO: readonly ReglaRiesgo[] = [
  {
    patron:
      /\b(?:curl|wget|irm|iwr|invoke-restmethod|invoke-webrequest)\b[^|]*\|\s*(?:sh|bash|zsh|pwsh|powershell|iex|invoke-expression)\b/i,
    motivo: "descarga y ejecución directa en intérprete de comandos",
  },
  {
    patron:
      /(?:^|[\s;&|])rm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive\b)/,
    motivo: "borrado recursivo con rm",
  },
  {
    patron: /(?:^|[\s;&|])(?:rmdir|rd)\b[^\n;&|]*\/s\b/i,
    motivo: "borrado recursivo en Windows (rmdir/rd /s)",
  },
  {
    patron: /(?:^|[\s;&|])del\b[^\n;&|]*(?:\/s|\/f)\b/i,
    motivo: "borrado forzado o recursivo en Windows (del /s|/f)",
  },
  {
    patron: /(?:^|[\s;&|])remove-item\b[^\n;&|]*-recurse\b/i,
    motivo: "borrado recursivo en PowerShell (Remove-Item -Recurse)",
  },
  {
    patron: /(?:^|[\s;&|])git\s+(?:push|filter-branch)\b/i,
    motivo: "publicación o reescritura de historial Git",
  },
  {
    patron: /(?:^|[\s;&|])git\s+reset\s+--hard\b/i,
    motivo: "descarte destructivo con git reset --hard",
  },
  {
    patron: /(?:^|[\s;&|])git\s+clean\s+-[a-zA-Z]*[fd]/i,
    motivo: "borrado de archivos no rastreados con git clean",
  },
  {
    patron: /(?:^|[\s;&|])git\s+branch\s+-D\b/,
    motivo: "eliminación forzada de rama con git branch -D",
  },
  {
    patron:
      /(?:^|[\s;&|])(?:sudo|su|runas|pkexec|doas|mkfs(?:\.\w+)?|fdisk|diskpart|format|shutdown|reboot|shred)\b/i,
    motivo: "comando privilegiado o destructivo de sistema",
  },
  {
    patron: /(?:^|[\s;&|])chmod\s+(?:-[a-zA-Z]+\s+)?(?:a\+rwx|0?777)\b/i,
    motivo: "permisos abiertos (chmod 777 / a+rwx)",
  },
  {
    patron: /(?:^|[\s;&|])chown\b/i,
    motivo: "cambio de propietario de archivos (chown)",
  },
  {
    patron: /(?:^|[\s;&|])npm\s+(?:publish|unpublish)\b/i,
    motivo: "publicación o retirada de paquete en registro",
  },
];

const REGLAS_MEDIO: readonly ReglaRiesgo[] = [
  {
    patron:
      /(?:^|[\s;&|])(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|remove|uninstall|update|upgrade)\b/i,
    motivo: "instalación o actualización de dependencias",
  },
  {
    patron: /(?:^|[\s;&|])(?:pip|pip3)\s+(?:install|uninstall)\b/i,
    motivo: "instalación o desinstalación de dependencias Python",
  },
  {
    patron:
      /(?:^|[\s;&|])(?:cargo\s+add|go\s+get|apt(?:-get)?\s+install|brew\s+install|choco\s+install|winget\s+install)\b/i,
    motivo: "instalación de dependencias o paquetes",
  },
  {
    patron: /(?:^|[\s;&|])(?:npx|pnpx|bunx)\b/i,
    motivo: "invocación de binario mediante npx/pnpx/bunx",
  },
  {
    patron:
      /(?:^|[\s;&|])(?:drizzle-kit\s+(?:push|drop|migrate)|prisma\s+(?:migrate|db\s+push))\b/i,
    motivo: "operación sobre esquema o migraciones de base de datos",
  },
  {
    patron:
      /(?:^|[\s;&|])git\s+(?:checkout|switch|merge|rebase|cherry-pick|revert|tag|commit|apply)\b/i,
    motivo: "modificación de árbol, rama o historial local de Git",
  },
  {
    patron: /(?:^|[\s;&|])sed\s+-i\b/i,
    motivo: "edición in-place con sed -i",
  },
  {
    patron: /(?:^|[\s;&|])(?:rm|mv|cp|mkdir|touch)\s+/i,
    motivo: "manipulación de archivos en shell",
  },
];

/** Elimina literales entre comillas simples o dobles para no confundir `>` en JS con redirección shell. */
function sinLiteralesComillas(comando: string): string {
  return comando.replace(/'[^']*'|"[^"\\]*(?:\\.[^"\\]*)*"/g, '""');
}

/** Clasifica un comando de configuración en riesgo `bajo`, `medio` o `alto` con su motivo. */
export function clasificarRiesgoComandoConMotivo(comando: string): {
  riesgo: RiesgoComando;
  motivo: string;
} {
  const texto = comando.trim();
  if (texto.length === 0) {
    return { riesgo: "bajo", motivo: "comando vacío" };
  }
  for (const regla of REGLAS_ALTO) {
    if (regla.patron.test(texto)) {
      return { riesgo: "alto", motivo: regla.motivo };
    }
  }
  for (const regla of REGLAS_MEDIO) {
    if (regla.patron.test(texto)) {
      return { riesgo: "medio", motivo: regla.motivo };
    }
  }
  const sinComillas = sinLiteralesComillas(texto);
  if (/(?<![0-9=<>-])>{1,2}(?![=>&])/.test(sinComillas)) {
    return { riesgo: "medio", motivo: "redirección de escritura en shell" };
  }
  return { riesgo: "bajo", motivo: "lectura, verificación o build estándar" };
}

/** Clasifica un comando de configuración en riesgo `bajo`, `medio` o `alto`. */
export function clasificarRiesgoComando(comando: string): RiesgoComando {
  return clasificarRiesgoComandoConMotivo(comando).riesgo;
}

/** Evalúa un comando contra la `politica_comandos` configurada. */
export function evaluarPoliticaComando(
  comando: string,
  politica: PoliticaComandos,
): EvaluacionPoliticaComando {
  const { riesgo, motivo } = clasificarRiesgoComandoConMotivo(comando);
  return {
    riesgo,
    accion: politica[riesgo],
    motivo,
  };
}

/** Devuelve true si `politica` coincide exactamente con los valores por defecto. */
export function esPoliticaComandosPorDefecto(
  politica: PoliticaComandos,
): boolean {
  return (
    politica.bajo === DEFAULT_POLITICA_COMANDOS.bajo &&
    politica.medio === DEFAULT_POLITICA_COMANDOS.medio &&
    politica.alto === DEFAULT_POLITICA_COMANDOS.alto
  );
}
