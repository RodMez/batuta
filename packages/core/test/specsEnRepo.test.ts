import { describe, expect, it } from "vitest";
import {
  construirNombreArchivoSpec,
  extraerSlugSpec,
  persistirSpecEnRepo,
  siguienteNumeroSpec,
} from "../src/specsEnRepo.js";
import type { ModuloGit } from "../src/git.js";
import { SistemaArchivosMemoria } from "./helpers.js";

describe("specsEnRepo", () => {
  it("extrae un slug ASCII limpio del encabezado principal", () => {
    expect(extraerSlugSpec("# Spec: Autenticación con JWT y rotación\n\ndetalle")).toBe(
      "autenticacion-con-jwt-y-rotacion",
    );
    expect(extraerSlugSpec("# SPEC-004: Filtros de auditoría")).toBe(
      "filtros-de-auditoria",
    );
    expect(extraerSlugSpec("   \n\n")).toBe("especificacion");
  });

  it("calcula el siguiente correlativo SPEC-NNN y arma el nombre", () => {
    expect(siguienteNumeroSpec([])).toBe(1);
    expect(
      siguienteNumeroSpec(["README.md", "SPEC-001-base.md", "SPEC-012-pagos.md"]),
    ).toBe(13);
    expect(
      construirNombreArchivoSpec("# Pagos con QR", ["SPEC-002-login.md"]),
    ).toBe("SPEC-003-pagos-con-qr.md");
  });

  it("persiste la spec en docs/specs y reutiliza la ruta si se re-aprueba", async () => {
    const fs = new SistemaArchivosMemoria();
    const commits: string[] = [];
    const git = {
      confirmarSubtarea: async (_ruta: string, mensaje: string) => {
        commits.push(mensaje);
        return { creado: true, hash: `hash-${commits.length}` };
      },
    } as unknown as ModuloGit;

    const r1 = await persistirSpecEnRepo({ fs, git }, "/wt", "# Login OAuth\n");
    expect(r1).toEqual({
      rutaRelativa: "docs/specs/SPEC-001-login-oauth.md",
      commitHash: "hash-1",
    });

    const r2 = await persistirSpecEnRepo(
      { fs, git },
      "/wt",
      "# Login OAuth v2\n",
      r1.rutaRelativa,
    );
    expect(r2).toEqual({
      rutaRelativa: "docs/specs/SPEC-001-login-oauth.md",
      commitHash: "hash-2",
    });
    expect(commits).toEqual([
      "docs(specs): registrar SPEC-001-login-oauth.md",
      "docs(specs): registrar SPEC-001-login-oauth.md",
    ]);
  });
});
