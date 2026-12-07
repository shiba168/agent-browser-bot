import type { ModelMessage } from "ai";
import { db, must, type AgentRow, type ChatRow, type MessageRow } from "./db.js";
import { config } from "./config.js";
import { pickModel } from "./models.js";
import { runAgent, type HubEvent, type RunContext } from "./engine.js";

/* ───────────── Agents ───────────── */

export async function listAgents(): Promise<AgentRow[]> {
  const agents = must(await db().from("agents").select("*").order("created_at")) as AgentRow[];
  if (agents.length) return agents;
  await seedDefaultAgents();
  return must(await db().from("agents").select("*").order("created_at")) as AgentRow[];
}

/** First run: a small starter team. Models are picked from what the gateway offers. */
async function seedDefaultAgents() {
  const smart = await pickModel([/^anthropic\/claude-sonnet-5\.5$/, /^anthropic\/claude-sonnet/, /^openai\/gpt-5/], "anthropic/claude-sonnet-5.5");
  const cheap = await pickModel([/^google\/gemini-3\.5-flash$/, /^google\/gemini-.*flash$/, /^openai\/gpt-5.*mini/, /^anthropic\/claude-haiku/], "google/gemini-3.5-flash");
  const research = await pickModel([/^openai\/gpt-5\.5$/, /^openai\/gpt-5/, /^google\/gemini-.*pro/], "openai/gpt-5.5");
  const rows: Omit<AgentRow, "id">[] = [
    {
      name: "Ops Manager",
      emoji: "🧭",
      description: "Team lead. Plans the work, hands parts to specialists, and combines their results.",
      instructions:
        "Break the request into parts. Delegate SEO and website checks to SEO Auditor, email work to Inbox Assistant, and open-ended research to Researcher. Do small things yourself. Finish with a clear summary and next steps.",
      model: smart,
      tools: { browser: true, computer: false, apps: true },
      can_delegate: true,
      is_default: true,
    },
    {
      name: "SEO Auditor",
      emoji: "🔎",
      description: "On-page SEO, technical checks, keyword and ranking data (browser + OpenSEO).",
      instructions:
        "Audit pages with seo_audit and read_page. Use OpenSEO for keywords, backlinks and rankings when connected. Report findings with ✅/⚠️/❌ and the top 3 fixes, most impactful first.",
      model: smart,
      tools: { browser: true, computer: false, apps: true },
      can_delegate: false,
      is_default: false,
    },
    {
      name: "Inbox Assistant",
      emoji: "📧",
      description: "Reads, summarises and drafts Gmail. Sends only when changes are allowed.",
      instructions: "Summarise clearly: sender, subject, what they want, and any deadline. Draft replies in a professional, friendly tone.",
      model: cheap,
      tools: { browser: false, computer: false, apps: true },
      can_delegate: false,
      is_default: false,
    },
    {
      name: "Researcher",
      emoji: "🧪",
      description: "Web research: competitors, markets, facts. Browses and cites sources.",
      instructions: "Browse several sources, compare them, and cite the URLs you used. Say clearly when something is uncertain.",
      model: research,
      tools: { browser: true, computer: false, apps: false },
      can_delegate: false,
      is_default: false,
    },
  ];
  await db().from("agents").upsert(rows, { onConflict: "name", ignoreDuplicates: true });
}

export async function getAgent(id: string): Promise<AgentRow> {
  return must(await db().from("agents").select("*").eq("id", id).single()) as AgentRow;
}

export async function defaultAgent(): Promise<AgentRow> {
  const agents = await listAgents();
  return agents.find((a) => a.is_default) ?? agents[0];
}

export function cleanAgentInput(body: any): Partial<AgentRow> {
  const out: Partial<AgentRow> = {};
  if (typeof body.name === "string") out.name = body.name.trim().slice(0, 40);
  if (typeof body.emoji === "string") out.emoji = body.emoji.trim().slice(0, 8) || "🤖";
  if (typeof body.description === "string") out.description = body.description.slice(0, 300);
  if (typeof body.instructions === "string") out.instructions = body.instructions.slice(0, 6000);
  if (typeof body.model === "string") out.model = body.model.trim().slice(0, 100);
  if (body.tools && typeof body.tools === "object")
    out.tools = { browser: Boolean(body.tools.browser), computer: Boolean(body.tools.computer), apps: Boolean(body.tools.apps) };
  if (typeof body.can_delegate === "boolean") out.can_delegate = body.can_delegate;
  return out;
}

export async function createAgent(body: any): Promise<AgentRow> {
  const a = cleanAgentInput(body);
  if (!a.name) throw new Error("Name is required");
  if (!a.model) throw new Error("Model is required");
  return must(await db().from("agents").insert(a).select("*").single()) as AgentRow;
}

export async function updateAgent(id: string, body: any): Promise<AgentRow> {
  const a = { ...cleanAgentInput(body), updated_at: new Date().toISOString() };
  if (body.is_default === true) {
    await db().from("agents").update({ is_default: false }).eq("is_default", true);
    (a as any).is_default = true;
  }
  return must(await db().from("agents").update(a).eq("id", id).select("*").single()) as AgentRow;
}

export async function deleteAgent(id: string): Promise<void> {
  const agents = await listAgents();
  if (agents.length <= 1) throw new Error("Keep at least one agent");
  const target = agents.find((a) => a.id === id);
  must(await db().from("agents").delete().eq("id", id).select("id"));
  if (target?.is_default) {
    const next = agents.find((a) => a.id !== id)!;
    await db().from("agents").update({ is_default: true }).eq("id", next.id);
  }
}

/* ───────────── Chats & messages ───────────── */

export async function listChats(agentId?: string): Promise<(ChatRow & { agent_name?: string })[]> {
  let q = db().from("chats").select("*").order("updated_at", { ascending: false }).limit(60);
  if (agentId) q = q.eq("agent_id", agentId);
  return must(await q) as ChatRow[];
}

export async function createChat(agentId: string, source: "web" | "telegram" = "web", title = "New chat"): Promise<ChatRow> {
  return must(await db().from("chats").insert({ agent_id: agentId, source, title }).select("*").single()) as ChatRow;
}

export async function getChat(id: string): Promise<ChatRow> {
  return must(await db().from("chats").select("*").eq("id", id).single()) as ChatRow;
}

export async function deleteChat(id: string): Promise<void> {
  must(await db().from("chats").delete().eq("id", id).select("id"));
}

export async function chatMessages(chatId: string): Promise<(MessageRow & { attachments: { id: string; label: string }[] })[]> {
  const msgs = must(await db().from("messages").select("*").eq("chat_id", chatId).order("created_at")) as MessageRow[];
  if (!msgs.length) return [];
  const atts = must(
    await db().from("attachments").select("id,label,message_id,created_at").in("message_id", msgs.map((m) => m.id)).order("created_at"),
  ) as { id: string; label: string; message_id: string }[];
  return msgs.map((m) => ({ ...m, attachments: atts.filter((a) => a.message_id === m.id).map(({ id, label }) => ({ id, label })) }));
}

export async function getAttachment(id: string): Promise<{ mime: string; data: Buffer } | null> {
  const res = await db().from("attachments").select("mime,data_base64").eq("id", id).maybeSingle();
  if (res.error || !res.data) return null;
  return { mime: res.data.mime, data: Buffer.from(res.data.data_base64, "base64") };
}

/** Last N messages as model context (text only; tool details stay out to save tokens). */
async function historyFor(chatId: string, limit = 20): Promise<ModelMessage[]> {
  const rows = must(
    await db().from("messages").select("role,content").eq("chat_id", chatId).order("created_at", { ascending: false }).limit(limit),
  ) as { role: "user" | "assistant"; content: string }[];
  return rows.reverse().filter((r) => r.content).map((r) => ({ role: r.role, content: r.content.slice(0, 6000) }));
}

/* ───────────── Sending a message ───────────── */

export interface SendOptions {
  chatId: string;
  text: string;
  mode: "read" | "write";
  ownerId: number;
  emit: (e: HubEvent) => void;
  signal?: AbortSignal;
  /** Optional per-message model override (the chat's model picker). */
  modelOverride?: string;
}

export async function sendMessage(o: SendOptions): Promise<{ text: string; messageId: string; costUsd: number; steps: number; stoppedReason: string; screenshots: { label: string; data: Buffer }[] }> {
  const chat = await getChat(o.chatId);
  const agents = await listAgents();
  const base = agents.find((a) => a.id === chat.agent_id);
  if (!base) throw new Error("This chat's agent was deleted");
  const agent = o.modelOverride ? { ...base, model: o.modelOverride } : base;

  const history = await historyFor(chat.id);
  must(await db().from("messages").insert({ chat_id: chat.id, role: "user", content: o.text, meta: { mode: o.mode } }).select("id"));
  if (chat.title === "New chat")
    await db().from("chats").update({ title: o.text.replace(/\s+/g, " ").slice(0, 60) }).eq("id", chat.id);

  const [{ AgentBrowser }, { AgentComputer }, { AgentApps }] = await Promise.all([
    import("./tools/browser.js"),
    import("./tools/sandbox.js"),
    import("./tools/apps.js"),
  ]);
  const browser = new AgentBrowser();
  browser.onStart = (b) => {
    if (b.liveViewUrl) o.emit({ type: "live", url: b.liveViewUrl });
  };
  const computer = new AgentComputer();
  const needsApps = agents.some((a) => a.tools.apps);
  const apps = needsApps ? new AgentApps(o.ownerId, o.mode) : undefined;

  const log: string[] = [];
  const delegations: { from: string; to: string; task: string }[] = [];
  const emit = (e: HubEvent) => {
    if (e.type === "progress") log.push(`${e.agent}: ${e.line}`);
    if (e.type === "delegate") delegations.push({ from: e.from, to: e.to, task: e.task.slice(0, 300) });
    o.emit(e);
  };

  const ctx: RunContext = {
    emit,
    browser,
    computer,
    apps,
    mode: o.mode,
    signal: o.signal,
    deadline: Date.now() + (config.maxTaskSeconds > 0 ? config.maxTaskSeconds : 600) * 1000,
    budget: { spent: 0, max: config.maxTaskUsd },
    steps: 0,
    screenshots: [],
    agents,
  };

  const t0 = Date.now();
  let text = "";
  let stoppedReason = "done";
  try {
    if (apps) await apps.init().catch((e) => emit({ type: "progress", line: `⚠️ Apps unavailable: ${(e as Error).message.slice(0, 160)}`, agent: agent.name }));
    const res = await runAgent(agent, history, o.text, ctx);
    text = res.text;
    stoppedReason = res.stoppedReason;
  } catch (e) {
    text = `❌ ${(e as Error).message}`;
    stoppedReason = "error";
  } finally {
    await Promise.allSettled([browser.stop(), computer.stop()]);
  }

  const meta = {
    agent: agent.name,
    model: agent.model,
    mode: o.mode,
    steps: ctx.steps,
    costUsd: Number(ctx.budget.spent.toFixed(5)),
    seconds: Math.round((Date.now() - t0) / 1000),
    stoppedReason,
    log: log.slice(-60),
    delegations,
  };
  const saved = must(
    await db().from("messages").insert({ chat_id: chat.id, role: "assistant", content: text, meta }).select("id").single(),
  ) as { id: string };
  if (ctx.screenshots.length)
    await db()
      .from("attachments")
      .insert(ctx.screenshots.slice(-8).map((s) => ({ message_id: saved.id, label: `${s.agent}: ${s.label}`, mime: "image/jpeg", data_base64: s.data.toString("base64") })));
  await db().from("chats").update({ updated_at: new Date().toISOString() }).eq("id", chat.id);

  return { text, messageId: saved.id, costUsd: ctx.budget.spent, steps: ctx.steps, stoppedReason, screenshots: ctx.screenshots };
}
