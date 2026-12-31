import { describe, expect, it } from "vitest";
import {
  formatearMensajeTelegram,
  TelegramNotifier,
  type FetchLike,
} from "../src/index.js";

describe("TelegramNotifier (Hito 13)", () => {
  it("filtra por eventos permitidos, redacta secretos y recorta el mensaje", async () => {
    const secreto = `ghp_${"X".repeat(36)}`;
    const llamadas: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock: FetchLike = async (url, init) => {
      llamadas.push({ url: String(url), init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const notifier = new TelegramNotifier({
      botToken: "123456:FAKE_TOKEN_SECRET",
      chatId: "999888",
      eventos: ["fallo", "ejecucion_terminada"],
      fetchImpl: fetchMock,
    });

    // Evento no suscrito -> no envía nada
    await notifier.notificar({
      tipo: "aprobacion_requerida",
      runId: "RUN-1",
      mensaje: "Aprobar H0",
    });
    expect(llamadas).toHaveLength(0);

    // Evento suscrito con secreto y texto largo -> redactado, recortado y redirect: error
    await notifier.notificar({
      tipo: "fallo",
      runId: "RUN-1",
      mensaje: `Error con token ${secreto} ${"a".repeat(800)}`,
    });
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]!.url).toBe("https://api.telegram.org/bot123456:FAKE_TOKEN_SECRET/sendMessage");
    expect(llamadas[0]!.init?.redirect).toBe("error");
    const cuerpo = JSON.parse(String(llamadas[0]!.init?.body)) as {
      chat_id: string;
      text: string;
      disable_web_page_preview: boolean;
    };
    expect(cuerpo.chat_id).toBe("999888");
    expect(cuerpo.disable_web_page_preview).toBe(true);
    expect(cuerpo.text).not.toContain(secreto);
    expect(cuerpo.text).toContain("[REDACTADO]");
    expect(cuerpo.text.length).toBeLessThanOrEqual(520);
  });

  it("es tolerante a fallos de red/HTTP y oculta el botToken en onError", async () => {
    const errores: string[] = [];
    const fetchFalla: FetchLike = async () => {
      throw new Error("fallo en https://api.telegram.org/bot987:SECRET_TOK/sendMessage");
    };
    const notifier = new TelegramNotifier({
      botToken: "987:SECRET_TOK",
      chatId: "123",
      eventos: ["fallo"],
      fetchImpl: fetchFalla,
      onError: (msg) => errores.push(msg),
    });

    await expect(
      notifier.notificar({ tipo: "fallo", runId: "RUN-2", mensaje: "boom" }),
    ).resolves.toBeUndefined();
    expect(errores).toHaveLength(1);
    expect(errores[0]).not.toContain("987:SECRET_TOK");
    expect(errores[0]).toContain("[TOKEN_REDACTADO]");

    const msg = formatearMensajeTelegram({
      tipo: "ejecucion_terminada",
      runId: "RUN-3",
      mensaje: "ok",
    });
    expect(msg).toContain("RUN-3");
    expect(msg).toContain("ejecucion_terminada");
  });

  it("no envía nada si la respuesta HTTP es no-2xx y reporta solo código", async () => {
    const errores: string[] = [];
    const notifier = new TelegramNotifier({
      botToken: "tok-123",
      chatId: "456",
      eventos: ["pausa_cuota"],
      fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
      onError: (msg) => errores.push(msg),
    });
    await notifier.notificar({ tipo: "pausa_cuota", runId: "RUN-4", mensaje: "cuota" });
    expect(errores[0]).toMatch(/401/);
    expect(errores[0]).not.toContain("tok-123");
  });
});
