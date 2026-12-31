import { ofuscarSecretos } from "./diffPolicy.js";
import {
  asegurarUrlHttps,
  ocultarTokenTelegram,
  type FetchLike,
} from "./httpSeguro.js";
import {
  NotificadorNulo,
  type Aviso,
  type Notificador,
  type TipoAviso,
} from "./notificador.js";

/** Variables de entorno estándar para TelegramNotifier (§15). */
export const ENV_TELEGRAM_BOT_TOKEN = "BATUTA_TELEGRAM_BOT_TOKEN";
export const ENV_TELEGRAM_CHAT_ID = "BATUTA_TELEGRAM_CHAT_ID";

/** Origen oficial por defecto de la Bot API de Telegram. */
export const ORIGEN_TELEGRAM_API = "https://api.telegram.org";

/** Longitud máxima del texto de aviso enviado por Telegram (sin código ni diffs). */
export const MAX_MENSAJE_TELEGRAM_CHARS = 500;

export interface TelegramNotifierOpciones {
  botToken: string;
  chatId: string;
  eventos: readonly TipoAviso[];
  apiBase?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  onError?: (detalle: string) => void;
}

/**
 * Formatea un aviso corto, ofuscando secretos y recortando a un máximo seguro
 * para cumplir §15 (nunca código, diffs ni secretos).
 */
export function formatearMensajeTelegram(aviso: Aviso): string {
  const cuerpoSano = ofuscarSecretos(aviso.mensaje)
    .replace(/\r\n/g, "\n")
    .trim();
  const prefijo = `[Batuta] ${aviso.tipo} (${aviso.runId}): `;
  const presupuesto = Math.max(20, MAX_MENSAJE_TELEGRAM_CHARS - prefijo.length);
  const cuerpo =
    cuerpoSano.length <= presupuesto
      ? cuerpoSano
      : `${cuerpoSano.slice(0, presupuesto - 1)}…`;
  return `${prefijo}${cuerpo}`;
}

/**
 * Adaptador `Notificador` para Telegram Bot API usando `fetch` nativo.
 * - Solo envía eventos incluidos en `eventos`.
 * - Usa `redirect: "error"` y timeout explícito.
 * - Tolera fallos de red/HTTP sin abortar la ejecución y oculta siempre el token.
 */
export class TelegramNotifier implements Notificador {
  private readonly botToken: string;
  private readonly chatId: string;
  private readonly eventos: ReadonlySet<TipoAviso>;
  private readonly origenApi: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly onError?: (detalle: string) => void;

  constructor(opciones: TelegramNotifierOpciones) {
    if (!opciones.botToken || opciones.botToken.trim().length === 0) {
      throw new Error("TelegramNotifier requiere botToken no vacío.");
    }
    if (!opciones.chatId || opciones.chatId.trim().length === 0) {
      throw new Error("TelegramNotifier requiere chatId no vacío.");
    }
    this.botToken = opciones.botToken.trim();
    this.chatId = opciones.chatId.trim();
    this.eventos = new Set(opciones.eventos);
    const base = asegurarUrlHttps(opciones.apiBase ?? ORIGEN_TELEGRAM_API);
    this.origenApi = base.origin;
    this.timeoutMs = opciones.timeoutMs ?? 10_000;
    this.fetchImpl = opciones.fetchImpl ?? fetch;
    this.onError = opciones.onError;
  }

  async notificar(aviso: Aviso): Promise<void> {
    if (!this.eventos.has(aviso.tipo)) {
      return;
    }
    const url = asegurarUrlHttps(
      `${this.origenApi}/bot${this.botToken}/sendMessage`,
      this.origenApi,
    );
    const texto = ocultarTokenTelegram(
      formatearMensajeTelegram(aviso),
      this.botToken,
    );
    try {
      const resp = await this.fetchImpl(url.toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
        body: JSON.stringify({
          chat_id: this.chatId,
          text: texto,
          disable_web_page_preview: true,
        }),
      });
      if (!resp.ok) {
        this.onError?.(
          `Telegram devolvió HTTP ${resp.status} al enviar aviso "${aviso.tipo}"`,
        );
      }
    } catch (error) {
      const crudo = error instanceof Error ? error.message : String(error);
      this.onError?.(
        `Error al enviar aviso a Telegram: ${ocultarTokenTelegram(crudo, this.botToken)}`,
      );
    }
  }
}

/**
 * Construye `TelegramNotifier` si ambas variables de entorno están definidas;
 * en caso contrario degrada silenciosamente a `NotificadorNulo`.
 */
export function crearTelegramNotifierDesdeEntorno(
  eventos: readonly TipoAviso[],
  entorno: NodeJS.ProcessEnv = process.env,
  extras?: { fetchImpl?: FetchLike; onError?: (detalle: string) => void },
): Notificador {
  const token = entorno[ENV_TELEGRAM_BOT_TOKEN]?.trim();
  const chatId = entorno[ENV_TELEGRAM_CHAT_ID]?.trim();
  if (!token || !chatId) {
    return new NotificadorNulo();
  }
  return new TelegramNotifier({
    botToken: token,
    chatId,
    eventos,
    fetchImpl: extras?.fetchImpl,
    onError: extras?.onError,
  });
}
