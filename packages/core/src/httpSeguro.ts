/** Interfaz inyectable de transporte HTTP compatible con `fetch` nativo de Node 22+. */
export type FetchLike = (
  url: string | URL,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Valida que una URL sea HTTPS y (si se indica) pertenezca exactamente al
 * origen permitido (`scheme + host + port`), evitando SSRF y fugas de tokens
 * en cabeceras o paginación.
 */
export function asegurarUrlHttps(
  urlCruda: string | URL,
  origenPermitido?: string,
): URL {
  let url: URL;
  try {
    url = urlCruda instanceof URL ? urlCruda : new URL(urlCruda);
  } catch {
    throw new Error(`URL inválida: "${String(urlCruda)}"`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`Seguridad: solo se permite HTTPS (recibido "${url.protocol}").`);
  }
  if (url.username || url.password) {
    throw new Error("Seguridad: la URL no puede incluir credenciales embebidas.");
  }
  if (origenPermitido !== undefined && url.origin !== origenPermitido) {
    throw new Error(
      `Seguridad: origen no permitido "${url.origin}" (esperado "${origenPermitido}").`,
    );
  }
  return url;
}

/** Oculta tokens de bots de Telegram (`bot<id>:<secret>`) y un literal opcional. */
export function ocultarTokenTelegram(texto: string, tokenExacto?: string): string {
  let sano = texto.replace(/bot\d+:[^\s/]+/gi, "bot[TOKEN_REDACTADO]");
  if (tokenExacto && tokenExacto.length > 0) {
    sano = sano.split(tokenExacto).join("[TOKEN_REDACTADO]");
  }
  return sano;
}
