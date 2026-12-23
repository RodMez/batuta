import { describe, expect, it } from "vitest";
import {
  SALIDA_PERSISTIDA_MAX_BYTES,
  sanitizarPayloadPersistido,
  sanitizarSalidaPersistida,
} from "../src/index.js";

describe("salidaSegura (WP-05a / C-04)", () => {
  it("ofusca tokens, bloques PEM y asignaciones de secretos", () => {
    const sk = `sk-${"a".repeat(30)}`;
    const gh = `ghp_${"b".repeat(30)}`;
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA0123456789",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const pwd = 'password = "mi-clave-super-secreta-99"';
    const texto = [sk, gh, pem, pwd].join("\n");

    const limpio = sanitizarSalidaPersistida(texto);
    expect(limpio).not.toContain(sk);
    expect(limpio).not.toContain(gh);
    expect(limpio).not.toContain("MIIEowIBAAKCAQEA0123456789");
    expect(limpio).not.toContain("mi-clave-super-secreta-99");
    expect(limpio).toContain("[REDACTADO]");
  });

  it("trunca salidas mayores a 20 KiB conservando cabeza y cola", () => {
    const inicio = "INICIO_UNICO\n";
    const fin = "\nFIN_UNICO";
    const texto = `${inicio}${"x".repeat(1024 * 1024)}${fin}`;

    const limpio = sanitizarSalidaPersistida(texto);
    expect(Buffer.byteLength(limpio, "utf8")).toBeLessThanOrEqual(
      SALIDA_PERSISTIDA_MAX_BYTES,
    );
    expect(limpio.startsWith(inicio)).toBe(true);
    expect(limpio.endsWith(fin)).toBe(true);
    expect(limpio).toMatch(/\[\.\.\. \d+ bytes omitidos \.\.\.\]/);
  });

  it("no parte caracteres UTF-8 multibyte (emojis) en el corte", () => {
    const texto = "🚀".repeat(8000);
    const limpio = sanitizarSalidaPersistida(texto, { maxBytes: 1024 });
    expect(Buffer.byteLength(limpio, "utf8")).toBeLessThanOrEqual(1024);
    expect(limpio).not.toContain("\uFFFD");
  });

  it("sanitizarPayloadPersistido limpia cadenas anidadas sin mutar la entrada", () => {
    const secreto = `sk-${"z".repeat(28)}`;
    const original = {
      ok: false,
      salida: secreto,
      detalles: [{ msg: secreto }],
    };
    const limpio = sanitizarPayloadPersistido(original);
    expect(original.salida).toBe(secreto);
    expect(limpio.salida).toBe("[REDACTADO]");
    expect((limpio.detalles as Array<{ msg: string }>)[0]?.msg).toBe("[REDACTADO]");
  });
});
