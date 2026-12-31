# ADR 035: `TelegramNotifier` y transporte HTTP seguro compartido

- **Estado:** Aceptado (Hito 13 — Fase 2: Calidad)
- **Fecha:** 31 de diciembre de 2026
- **Relacionados:** 023 (salida persistida segura), §15 de `docs/diseno.md`.

## Contexto

`BatutaConfigSchema` ya parseaba `notificaciones` (`canal: "telegram"`, `eventos[]`), pero el motor solo recibía `NotificadorNulo` y `preflight.ts` emitía el aviso de que aún no tenía efecto. Además, tanto Telegram como la futura lectura de issues de GitHub (`TaskSource`) requieren transporte HTTPS seguro con `fetch` inyectable y cero dependencias externas.

## Decisión

1. **Transporte compartido `httpSeguro.ts`:** exporta `FetchLike`, `asegurarUrlHttps(url, origenPermitido?)` (exige `https:`, prohíbe credenciales embebidas y valida `origin` exacto) y `ocultarTokenTelegram`.
2. **`TelegramNotifier` (`telegramNotifier.ts`):**
   - Usa `fetch` nativo de Node 22 (sin nuevas dependencias), `redirect: "error"` y `AbortSignal.timeout(10_000)`.
   - Filtra estrictamente por `config.notificaciones.eventos`.
   - Ofusca secretos conocidos (`ofuscarSecretos`), recorta el texto a `500` caracteres (`MAX_MENSAJE_TELEGRAM_CHARS`) y deshabilita vista previa de enlaces.
   - Tolera fallos de red/HTTP sin abortar la ejecución y oculta tanto `bot<id>:<secret>` como el literal exacto del token en cualquier error enviado a `onError`.
3. **Degradación segura en CLI (`contexto.ts`, `run.ts`, `preflight.ts`):**
   - Lee `BATUTA_TELEGRAM_BOT_TOKEN` y `BATUTA_TELEGRAM_CHAT_ID`; si falta alguna degrada a `NotificadorNulo`.
   - `preflight.ts` valida presencia por nombre (nunca valores) y elimina el aviso obsoleto del MVP.

## Consecuencias

- Positivas: avisos operativos reales en ejecuciones largas, 0 dependencias nuevas y 100 % verificable sin red.
- Negativas: la entrega real a un chat de Telegram requiere configurar ambas variables de entorno; aprobar puertas desde Telegram queda fuera de alcance.
