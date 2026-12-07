import { config } from "../config.js";

/**
 * The agent's apps, through Composio. Composio is the vault: it holds the OAuth tokens /
 * API keys and refreshes them. This bot only holds one COMPOSIO_API_KEY.
 *
 * Modes:
 *  - read  (default): tools tagged create/update/destructive are hidden from the agent.
 *  - write (/do or "Allow changes"): everything is available.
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
  composioPromise ??= (async () => {
    const [{ Composio }, { VercelProvider }] = await Promise.all([
      import("@composio/core"),
      import("@composio/vercel"),
    ]);
    return new Composio({ apiKey: config.composioKey, provider: new VercelProvider() });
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
    manageConnections: false, // connections are made with Connect / /connect, never by the agent
    sandbox: { enable: false }, // agents already have their own computer
    ...(mode === "read" ? { tags: { disable: ["createHint", "updateHint", "destructiveHint"] } } : {}),
  });
}

/** Per-run handle: AI SDK tools (with execute) for the connected apps. */
export class AgentApps {
  /** AI SDK ToolSet: name → tool with execute */
  tools: Record<string, any> = {};

  constructor(
    private ownerId: number,
    readonly mode: "read" | "write",
  ) {}

  async init(): Promise<void> {
    if (!appsEnabled()) return;
    const session = await createSession(this.ownerId, this.mode);
    this.tools = (await session.tools()) as Record<string, any>;
  }

  get count() {
    return Object.keys(this.tools).length;
  }
}

/** A link the user opens to sign in (or paste an API key) on Composio. */
export async function connectLink(ownerId: number, app: string): Promise<string> {
  const slug = APP_ALIASES[app.toLowerCase()] ?? app.toLowerCase();
  const session = await createSession(ownerId, "read");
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

export async function appStatusList(ownerId: number): Promise<AppState[]> {
  const session = await createSession(ownerId, "read");
  const res = await session.toolkits();
  const items = (res.items ?? []) as { slug: string; name: string; logo?: string; isNoAuth?: boolean; connection?: { isActive?: boolean } }[];
  return items.map((t) => ({ slug: t.slug, name: t.name, logo: t.logo, connected: Boolean(t.connection?.isActive || t.isNoAuth) }));
}

export async function appStatus(ownerId: number): Promise<string> {
  const apps = await appStatusList(ownerId);
  return apps.map((a) => `${a.connected ? "✅" : "⚪️"} ${a.name} (${a.slug})`).join("\n") || "No apps configured.";
}
