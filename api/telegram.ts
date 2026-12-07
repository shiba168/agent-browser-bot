// Vercel mode: Telegram webhook. We answer Telegram instantly (so it doesn't retry),
// then keep working in the background with waitUntil until the task finishes.
import { waitUntil } from "@vercel/functions";
import { createBot } from "../src/bot.js";
import { config } from "../src/config.js";

let botPromise: ReturnType<typeof initBot> | undefined;
async function initBot() {
  const bot = createBot();
  await bot.init();
  return bot;
}

export async function POST(request: Request): Promise<Response> {
  // Only Telegram knows this secret (set via /api/setup).
  if (!config.webhookSecret || request.headers.get("x-telegram-bot-api-secret-token") !== config.webhookSecret) {
    return new Response("forbidden", { status: 403 });
  }
  const update = await request.json();
  botPromise ??= initBot();
  waitUntil(
    botPromise
      .then((bot) => bot.handleUpdate(update))
      .catch((e) => console.error("update failed", e)),
  );
  return new Response("ok");
}

export function GET(): Response {
  return new Response("Agent bot webhook is alive.");
}
