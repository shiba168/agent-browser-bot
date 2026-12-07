import "dotenv/config";

function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function parseJson(v: string | undefined): unknown {
  try {
    return v ? JSON.parse(v) : {};
  } catch {
    console.error("COMPOSIO_AUTH_CONFIGS is not valid JSON; ignoring it");
    return {};
  }
}

export const config = {
  anthropicKey: process.env.ANTHROPIC_API_KEY ?? "",
  model: process.env.AGENT_MODEL || "claude-sonnet-5-5",
  maxSteps: num("MAX_STEPS", 30),
  maxTaskUsd: num("MAX_TASK_USD", 1),
  priceIn: num("PRICE_INPUT_PER_MTOK", 2),
  priceOut: num("PRICE_OUTPUT_PER_MTOK", 10),

  // Also accepts the misspelled TELEGRAM_BOT_TOOKEN that exists in the Vercel project.
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOOKEN || "",
  allowedUserIds: (process.env.TELEGRAM_ALLOWED_USER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number),

  browserProvider: (process.env.BROWSER_PROVIDER || "steel") as "steel" | "browserbase" | "local",
  steelKey: process.env.STEEL_API_KEY ?? "",
  browserbaseKey: process.env.BROWSERBASE_API_KEY ?? "",
  browserbaseProjectId: process.env.BROWSERBASE_PROJECT_ID ?? "",
  localChromePath: process.env.LOCAL_CHROME_PATH ?? "",

  vercelToken: process.env.VERCEL_TOKEN ?? "",
  vercelTeamId: process.env.VERCEL_TEAM_ID ?? "",
  vercelProjectId: process.env.VERCEL_PROJECT_ID ?? "",
  sandboxTimeoutMin: num("SANDBOX_TIMEOUT_MINUTES", 15),

  /** Composio = the app vault (Gmail, Vercel, Supabase, Hostinger, OpenSEO…). */
  composioKey: process.env.COMPOSIO_API_KEY ?? "",
  composioToolkits: (process.env.COMPOSIO_TOOLKITS || "gmail,vercel,supabase,hostinger,openseo_mcp")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  /** Optional JSON map toolkit → auth config id, e.g. {"hostinger":"ac_123"} (for non-managed apps). */
  composioAuthConfigs: parseJson(process.env.COMPOSIO_AUTH_CONFIGS) as Record<string, string>,

  /** Telegram webhook secret (Vercel mode). Also the key for /api/setup. */
  webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET ?? "",
  /** Wall-clock budget per task. On Vercel it must end before the function timeout (300s). */
  maxTaskSeconds: num("MAX_TASK_SECONDS", process.env.VERCEL ? 240 : 0),
};

export const onVercel = Boolean(process.env.VERCEL);

/** Explicit token, or (on Vercel) the deployment's automatic OIDC identity. */
export const hasExplicitSandboxCreds = Boolean(
  config.vercelToken && config.vercelTeamId && config.vercelProjectId,
);
export const sandboxEnabled =
  process.env.SANDBOX_ENABLED !== "0" && (hasExplicitSandboxCreds || onVercel);
