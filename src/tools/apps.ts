import type Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";

/**
 * The agent's apps, through Composio. Composio is the vault: it holds the OAuth tokens /
 * API keys and refreshes them. This bot only holds one COMPOSIO_API_KEY.
 *
 * Modes:
 *  - read  (default): tools tagged create/update/destructive are hidden from the agent.
 *  - write (/do ...): everything is available.
 */
export const APP_ALIASES: Record<string, string> = {
  gmail: "gmail",
  vercel: "vercel",
  supabase: "supabase",
  hostinger: "hostinger",
  openseo: "openseo_mcp",
  openseo_mcp: "openseo_mcp",
};

export const appsEnabled = () => Boolean(config.composioKey);

let composioPromise: Promise<any> | undefined;
async function getComposio() {
  // Loaded lazily so the bot keeps working if Composio isn't configured.
  composioPromise ??= (async () => {
    const [{ Composio }, { AnthropicProvider }] = await Promise.all([
      import("@composio/core"),
      import("@composio/anthropic"),
    ]);
    return new Composio({ apiKey: config.composioKey, provider: new AnthropicProvider() });
  })();
  return composioPromise;
}

function userIdFor(telegramUserId: number) {
  return `tg-${telegramUserId}`;
}

async function createSession(telegramUserId: number, mode: "read" | "write") {
  const composio = await getComposio();
  return composio.create(userIdFor(telegramUserId), {
    toolkits: config.composioToolkits,
    ...(Object.keys(config.composioAuthConfigs).length ? { authConfigs: config.composioAuthConfigs } : {}),
    manageConnections: false, // connections are made with /connect, never by the agent
    sandbox: { enable: false }, // the agent already has its own computer
    ...(mode === "read" ? { tags: { disable: ["createHint", "updateHint", "destructiveHint"] } } : {}),
  });
}

/** Per-task handle: the tools to give Claude, and how to run them. */
export class AgentApps {
  private session: any;
  tools: Anthropic.Tool[] = [];
  private names = new Set<string>();

  constructor(
    private telegramUserId: number,
    readonly mode: "read" | "write",
  ) {}

  async init(): Promise<void> {
    if (!appsEnabled()) return;
    this.session = await createSession(this.telegramUserId, this.mode);
    const tools = (await this.session.tools()) as Anthropic.Tool[];
    this.tools = tools.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
    this.names = new Set(this.tools.map((t) => t.name));
  }

  has(name: string) {
    return this.names.has(name);
  }

  async run(name: string, input: Record<string, unknown>): Promise<string> {
    const res = name.startsWith("COMPOSIO_")
      ? await this.session.executeMeta(name, input)
      : await this.session.execute(name, input);
    const out =
      res.resultType === "completed"
        ? JSON.stringify(res.data)
        : `${res.resultType.toUpperCase()}: ${res.error ?? "no details"}`;
    return out.length > 8000 ? out.slice(0, 8000) + "…[truncated]" : out;
  }
}

/** /connect <app> → a link the user opens to sign in (or paste an API key) on Composio. */
export async function connectLink(telegramUserId: number, app: string): Promise<string> {
  const slug = APP_ALIASES[app.toLowerCase()] ?? app.toLowerCase();
  const session = await createSession(telegramUserId, "read");
  const req = await session.authorize(slug);
  if (!req.redirectUrl) throw new Error(`Composio returned no link for ${slug}`);
  return req.redirectUrl as string;
}

export interface AppState {
  slug: string;
  name: string;
  logo?: string;
  connected: boolean;
}

/** Connection status of each configured app. */
export async function appStatusList(telegramUserId: number): Promise<AppState[]> {
  const session = await createSession(telegramUserId, "read");
  const res = await session.toolkits();
  const items = (res.items ?? []) as { slug: string; name: string; logo?: string; isNoAuth?: boolean; connection?: { isActive?: boolean } }[];
  return items.map((t) => ({ slug: t.slug, name: t.name, logo: t.logo, connected: Boolean(t.connection?.isActive || t.isNoAuth) }));
}

/** /apps → connection status of each app, as text. */
export async function appStatus(telegramUserId: number): Promise<string> {
  const apps = await appStatusList(telegramUserId);
  return apps.map((a) => `${a.connected ? "✅" : "⚪️"} ${a.name} (${a.slug})`).join("\n") || "No apps configured.";
}
