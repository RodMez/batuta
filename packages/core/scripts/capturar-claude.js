import { join } from "node:path";
import {
  EjecutorComandosReal,
  ejecutarCapturaCruda,
  modeloCapturaDesdeEntorno,
  verificarPreflightClaudeCode,
} from "../dist/index.js";

const MODELO_POR_DEFECTO = "claude-haiku-5-5";

async function main() {
  const sinEsquema = process.argv.includes("--sin-esquema");
  const modelo = modeloCapturaDesdeEntorno(process.env) ?? MODELO_POR_DEFECTO;
  console.log(`Verificando preflight de Claude Code (modelo: ${modelo})...`);
  if (sinEsquema) {
    console.log("Modo --sin-esquema: la llamada omite --json-schema.");
  }
  const ejecutor = new EjecutorComandosReal();
  const preflight = await verificarPreflightClaudeCode(ejecutor);

  if (!preflight.ok) {
    console.error(
      `Error: Claude Code CLI no utilizable: ${preflight.mensaje ?? "sin detalles"}`,
    );
    process.exit(1);
  }

  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_BASE_URL) {
    console.warn(
      "Aviso: Ni ANTHROPIC_API_KEY ni ANTHROPIC_BASE_URL están definidos en el entorno.",
    );
    console.warn(
      "Para capturar respuestas de la API real, configure las credenciales o proxy local antes de ejecutar.",
    );
  }

  const destinoDir = join(import.meta.dirname, "..", "test", "fixtures", "claude-outputs", "reales");

  console.log("Invocando Claude Code en repositorio desechable con tope de $0.05 USD...");
  const res = await ejecutarCapturaCruda(ejecutor, {
    modelo,
    sinEsquema,
    destinoDir,
  });

  console.log(`Captura guardada (sin datos sensibles) en: ${res.rutaArchivo}`);
  console.log(
    `Salida: código ${res.salida.codigoSalida ?? "null"}, ${res.salida.duracionMs} ms, ` +
      `${res.exito ? "interpretada correctamente" : `fallo (${res.interpretacion.motivoFallo ?? "desconocido"})`}.`,
  );

  if (!res.exito || res.conservado) {
    // Ante un fallo se conserva el temporal con el log para depurar el lector.
    console.log(`Directorio temporal conservado: ${res.dirTmp}`);
    console.log(`Log conservado: ${res.rutaLog}`);
  }
}

main().catch((err) => {
  console.error("Error durante la captura:", err);
  process.exit(1);
});
