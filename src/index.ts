// Local / VPS mode: long polling (no public URL needed).
import { createBot } from "./bot.js";
import { config, sandboxEnabled } from "./config.js";

const bot = createBot();
await bot.api.deleteWebhook(); // polling and webhooks can't both be active
process.once("SIGINT", () => bot.stop());
process.once("SIGTERM", () => bot.stop());
console.log(
  `Agent bot up (polling) · browser=${config.browserProvider} · computer=${sandboxEnabled ? "vercel-sandbox" : "off"} · model=${config.model}`,
);
bot.start();
