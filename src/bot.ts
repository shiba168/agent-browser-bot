import { Bot, InputFile, InputMediaBuilder, type Context } from "grammy";
import { config } from "./config.js";
import { db, must } from "./db.js";
import { listAgents, defaultAgent, createChat, sendMessage } from "./hub.js";
import { appsEnabled, appStatus, connectLink, APP_ALIASES } from "./tools/apps.js";

const running = new Map<number, AbortController>(); // one task per chat (per instance)

/** Which agent + chat a Telegram user is talking to. */
async function stateFor(userId: number) {
  const row = (await db().from("telegram_state").select("*").eq("telegram_user_id", userId).maybeSingle()).data as
    | { agent_id: string | null; chat_id: string | null }
    | null;
  const agents = await listAgents();
  let agent = agents.find((a) => a.id === row?.agent_id) ?? (await defaultAgent());
  let chatId = row?.chat_id ?? null;
  if (!chatId) {
    chatId = (await createChat(agent.id, "telegram", "Telegram")).id;
    await saveState(userId, agent.id, chatId);
  }
  return { agent, chatId, agents };
}

async function saveState(userId: number, agentId: string, chatId: string) {
  must(
    await db()
      .from("telegram_state")
      .upsert({ telegram_user_id: userId, agent_id: agentId, chat_id: chatId, updated_at: new Date().toISOString() })
      .select("telegram_user_id"),
  );
}

export function createBot(): Bot {
  if (!config.telegramToken) throw new Error("TELEGRAM_BOT_TOKEN missing");
  if (config.allowedUserIds.length === 0)
    throw new Error("TELEGRAM_ALLOWED_USER_IDS is empty — refusing to run an agent anyone can command");

  const bot = new Bot(config.telegramToken);

  // Only you (and IDs you list) can command the agents.
  bot.use(async (ctx, next) => {
    if (ctx.from && config.allowedUserIds.includes(ctx.from.id)) return next();
    if (ctx.from) await ctx.reply(`Not authorised. Your Telegram ID is ${ctx.from.id}.`);
  });

  bot.command(["start", "help"], async (ctx) => {
    const { agent } = await stateFor(ctx.from!.id);
    await ctx.reply(
      [
        `🤖 You're talking to ${agent.emoji} ${agent.name} (${agent.model})`,
        "",
        "Just send a message. Commands:",
        "/agents — list your agents",
        "/agent <name> — switch agent (starts a new chat)",
        "/new — fresh chat with the current agent",
        "/do <task> — allow changes (send email, edit DNS, deploy…)",
        "/apps — connected apps · /connect <app>",
        "/stop — cancel the current task",
        "",
        "Create and edit agents in the web console.",
      ].join("\n"),
    );
  });

  bot.command("agents", async (ctx) => {
    const { agent, agents } = await stateFor(ctx.from!.id);
    await ctx.reply(
      agents
        .map((a) => `${a.id === agent.id ? "👉" : "   "} ${a.emoji} ${a.name} — ${a.model}${a.can_delegate ? " · can delegate" : ""}\n      ${a.description}`)
        .join("\n") + "\n\nSwitch with /agent <name>",
    );
  });

  bot.command("agent", async (ctx) => {
    const q = (ctx.match || "").trim().toLowerCase();
    const agents = await listAgents();
    const hit = agents.find((a) => a.name.toLowerCase() === q) ?? agents.find((a) => a.name.toLowerCase().includes(q));
    if (!q || !hit) return ctx.reply(`Which agent? ${agents.map((a) => a.name).join(", ")}`);
    const chat = await createChat(hit.id, "telegram", "Telegram");
    await saveState(ctx.from!.id, hit.id, chat.id);
    await ctx.reply(`Now talking to ${hit.emoji} ${hit.name} (${hit.model}).`);
  });

  bot.command("new", async (ctx) => {
    const { agent } = await stateFor(ctx.from!.id);
    const chat = await createChat(agent.id, "telegram", "Telegram");
    await saveState(ctx.from!.id, agent.id, chat.id);
    await ctx.reply(`Fresh chat with ${agent.emoji} ${agent.name}.`);
  });

  bot.command("stop", async (ctx) => {
    const c = running.get(ctx.chat.id);
    if (!c) return ctx.reply("Nothing running.");
    c.abort();
    await ctx.reply("Stopping…");
  });

  bot.command("apps", async (ctx) => {
    if (!appsEnabled()) return ctx.reply("Apps are off: set COMPOSIO_API_KEY in Vercel.");
    try {
      await ctx.reply(await appStatus(config.allowedUserIds[0]));
    } catch (e) {
      await ctx.reply(`❌ ${(e as Error).message}`);
    }
  });

  bot.command("connect", async (ctx) => {
    if (!appsEnabled()) return ctx.reply("Apps are off: set COMPOSIO_API_KEY in Vercel.");
    const app = (ctx.match || "").trim().toLowerCase();
    if (!app) return ctx.reply(`Usage: /connect <app>\nApps: ${Object.keys(APP_ALIASES).filter((a) => !a.includes("_")).join(", ")}`);
    try {
      const url = await connectLink(config.allowedUserIds[0], app);
      await ctx.reply(`🔐 Open this link to connect ${app} (stored in Composio's vault, not in this bot):\n${url}\n\nThen send /apps to check.`);
    } catch (e) {
      await ctx.reply(
        `❌ Couldn't start the ${app} connection: ${(e as Error).message}\n\nFor apps Composio doesn't manage (Hostinger, OpenSEO), first create an auth config in the Composio dashboard and add its id to COMPOSIO_AUTH_CONFIGS in Vercel.`,
      );
    }
  });

  bot.command("do", (ctx) => runTask(ctx, (ctx.match || "").trim(), "write"));

  bot.on("message:text", (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith("/")) return;
    return runTask(ctx, text, "read");
  });

  async function runTask(ctx: Context, text: string, mode: "read" | "write") {
    const chatId = ctx.chat!.id;
    if (!text) return ctx.reply("Send a task after /do, e.g. /do email the audit to client@example.com");
    if (running.has(chatId)) return ctx.reply("Still working on the previous message. /stop to cancel it.");
    const controller = new AbortController();
    running.set(chatId, controller);

    const { agent, chatId: hubChatId } = await stateFor(ctx.from!.id);
    const status = await ctx.reply(`${agent.emoji} ${agent.name} is on it${mode === "write" ? " (changes allowed)" : ""}…`);
    const log: string[] = [];
    let lastEdit = 0;
    const update = async (line: string) => {
      log.push(line);
      if (Date.now() - lastEdit < 2500) return; // Telegram rate-limits edits
      lastEdit = Date.now();
      await ctx.api.editMessageText(chatId, status.message_id, ["⏳ Working…", ...log.slice(-12)].join("\n")).catch(() => {});
    };

    try {
      const res = await sendMessage({
        chatId: hubChatId,
        text,
        mode,
        ownerId: ctx.from!.id,
        signal: controller.signal,
        emit: (e) => {
          if (e.type === "progress") void update(e.agent === agent.name ? e.line : `${e.agent}: ${e.line}`);
          else if (e.type === "delegate") void update(`🤝 ${e.from} → ${e.to}`);
          else if (e.type === "live") void ctx.reply(`👁 Watch live: ${e.url}`).catch(() => {});
        },
      });
      await ctx.api.editMessageText(chatId, status.message_id, ["✅ Done", ...log.slice(-12)].join("\n")).catch(() => {});
      const shots = res.screenshots.slice(-6);
      if (shots.length === 1)
        await ctx.replyWithPhoto(new InputFile(shots[0].data, "shot.jpg"), { caption: shots[0].label.slice(0, 1000) });
      else if (shots.length > 1)
        await ctx.replyWithMediaGroup(
          shots.map((s, i) => InputMediaBuilder.photo(new InputFile(s.data, `shot${i}.jpg`), { caption: s.label.slice(0, 1000) })),
        );
      const footer = `\n\n— ${agent.emoji} ${agent.name} · ${res.steps} steps · ~$${res.costUsd.toFixed(3)}${
        res.stoppedReason !== "done" ? ` · stopped: ${res.stoppedReason}` : ""
      }`;
      const full = res.text + footer;
      for (let i = 0; i < full.length; i += 4000) await ctx.reply(full.slice(i, i + 4000));
    } catch (e) {
      await ctx.reply(`❌ ${(e as Error).message}`);
    } finally {
      running.delete(chatId);
    }
  }

  bot.catch((err) => console.error("Bot error:", err.error));
  return bot;
}
