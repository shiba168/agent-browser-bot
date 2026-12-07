// One-time: open https://<your-app>.vercel.app/api/setup?key=<TELEGRAM_WEBHOOK_SECRET>
// It points your Telegram bot at this deployment.
import { config } from "../src/config.js";

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!config.webhookSecret || url.searchParams.get("key") !== config.webhookSecret)
    return new Response("forbidden", { status: 403 });

  // Diagnostics: /api/setup?key=...&diag=1 checks the agent code loads, without touching Telegram.
  if (url.searchParams.get("diag")) {
    try {
      await import("../src/bot.js");
      return Response.json({ modules: "ok" });
    } catch (e) {
      return Response.json({ modules: "failed", error: String((e as Error)?.stack ?? e).slice(0, 3000) }, { status: 500 });
    }
  }
  if (!config.telegramToken) return new Response("TELEGRAM_BOT_TOKEN not set", { status: 500 });

  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || url.host;
  const webhook = `https://${host}/api/telegram`;
  const res = await fetch(`https://api.telegram.org/bot${config.telegramToken}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhook,
      secret_token: config.webhookSecret,
      allowed_updates: ["message"],
      drop_pending_updates: true,
    }),
  });
  const body = (await res.json()) as { ok: boolean; description?: string };
  const checks = {
    SUPABASE: Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)),
    AI_GATEWAY: Boolean(process.env.VERCEL_OIDC_TOKEN || process.env.AI_GATEWAY_API_KEY) || "uses Vercel OIDC at runtime",
    TELEGRAM_ALLOWED_USER_IDS: config.allowedUserIds.length > 0,
    browser: config.browserProvider,
    COMPOSIO_API_KEY: Boolean(config.composioKey),
    apps: config.composioToolkits,
    browserKey: config.browserProvider === "steel" ? Boolean(config.steelKey) : Boolean(config.browserbaseKey),
  };
  return Response.json({ webhook, telegram: body.ok ? "connected" : body.description, envChecks: checks });
}
