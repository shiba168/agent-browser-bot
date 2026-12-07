import { Bot, InputFile, InputMediaBuilder } from "grammy";
import { config, sandboxEnabled } from "./config.js";
import { runAgent } from "./agent.js";
import { AgentBrowser } from "./tools/browser.js";
import { AgentComputer } from "./tools/sandbox.js";
import { AgentApps, appsEnabled, appStatus, connectLink, APP_ALIASES } from "./tools/apps.js";

const running = new Map<number, AbortController>(); // one task per chat (per instance)

export function createBot(): Bot {
if (!config.telegramToken) throw new Error("TELEGRAM_BOT_TOKEN missing");
if (!config.anthropicKey) throw new Error("ANTHROPIC_API_KEY missing");
if (config.allowedUserIds.length === 0)
  throw new Error("TELEGRAM_ALLOWED_USER_IDS is empty — refusing to run an agent anyone can command");

const bot = new Bot(config.telegramToken);

// Only you (and IDs you list) can command the agent.
bot.use(async (ctx, next) => {
  if (ctx.from && config.allowedUserIds.includes(ctx.from.id)) return next();
  if (ctx.from) await ctx.reply(`Not authorised. Your Telegram ID is ${ctx.from.id}.`);
});

bot.command(["start", "help"], (ctx) =>
  ctx.reply(
    [
      "🤖 Agent with its own browser" + (sandboxEnabled ? " + computer" : ""),
      "",
      "Just send a task, e.g.:",
      "• Audit the on-page SEO of example.com homepage",
      "• Open example.com/promotions and screenshot the top banner",
      "• Compare title tags of site-a.com and site-b.com",
      "",
      "/do <task> — same, but allowed to make changes (send email, edit DNS, deploy…)",
      "/apps — which apps are connected",
      "/connect <app> — connect gmail, vercel, supabase, hostinger or openseo",
      "/stop — cancel the current task",
      `Limits: ${config.maxSteps} steps, $${config.maxTaskUsd.toFixed(2)} per task · model ${config.model}`,
    ].join("\n"),
  ),
);

bot.command("stop", async (ctx) => {
  const c = running.get(ctx.chat.id);
  if (!c) return ctx.reply("Nothing running.");
  c.abort();
  await ctx.reply("Stopping after the current step…");
});

bot.command("apps", async (ctx) => {
  if (!appsEnabled()) return ctx.reply("Apps are off: set COMPOSIO_API_KEY in Vercel.");
  try {
    await ctx.reply(await appStatus(ctx.from!.id));
  } catch (e) {
    await ctx.reply(`❌ ${(e as Error).message}`);
  }
});

bot.command("connect", async (ctx) => {
  if (!appsEnabled()) return ctx.reply("Apps are off: set COMPOSIO_API_KEY in Vercel.");
  const app = (ctx.match || "").trim().toLowerCase();
  if (!app) return ctx.reply(`Usage: /connect <app>\nApps: ${Object.keys(APP_ALIASES).filter((a) => !a.includes("_")).join(", ")}`);
  try {
    const url = await connectLink(ctx.from!.id, app);
    await ctx.reply(`🔐 Open this link to connect ${app} (it's stored in Composio's vault, not in this bot):\n${url}\n\nThen send /apps to check.`);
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

async function runTask(ctx: any, task: string, mode: "read" | "write") {
  const chatId = ctx.chat.id;
  if (!task) return ctx.reply("Send a task after /do, e.g. /do email the audit to client@example.com");
  if (running.has(chatId)) return ctx.reply("I'm still on the previous task. /stop to cancel it.");

  const controller = new AbortController();
  running.set(chatId, controller);
  const status = await ctx.reply(mode === "write" ? "🚀 On it (changes allowed)…" : "🚀 On it…");
  const log: string[] = [];
  let lastEdit = 0;
  const updateStatus = async (line: string, force = false) => {
    log.push(line);
    const now = Date.now();
    if (!force && now - lastEdit < 2500) return; // Telegram rate limits edits
    lastEdit = now;
    const body = ["⏳ Working…", ...log.slice(-12)].join("\n");
    await ctx.api.editMessageText(chatId, status.message_id, body).catch(() => {});
  };

  const browser = new AgentBrowser();
  browser.onStart = async (b) => {
    if (b.liveViewUrl) await ctx.reply(`👁 Watch live: ${b.liveViewUrl}`);
  };
  const computer = new AgentComputer();
  const apps = new AgentApps(ctx.from.id, mode);
  const t0 = Date.now();
  try {
    await apps.init().catch((e) => updateStatus(`⚠️ Apps unavailable: ${(e as Error).message.slice(0, 120)}`, true));
    const result = await runAgent({ task, browser, computer, apps, onProgress: (l: string) => updateStatus(l), signal: controller.signal });

    await ctx.api
      .editMessageText(chatId, status.message_id, ["✅ Finished", ...log.slice(-12)].join("\n"))
      .catch(() => {});

    // Send the last few screenshots as an album.
    const shots = browser.screenshots.slice(-6);
    if (shots.length === 1) {
      await ctx.replyWithPhoto(new InputFile(shots[0].data, "shot.jpg"), { caption: shots[0].label.slice(0, 1000) });
    } else if (shots.length > 1) {
      await ctx.replyWithMediaGroup(
        shots.map((s, i) => InputMediaBuilder.photo(new InputFile(s.data, `shot${i}.jpg`), { caption: s.label.slice(0, 1000) })),
      );
    }

    const footer = `\n\n— ${result.steps} steps · ~$${result.costUsd.toFixed(3)} · ${Math.round((Date.now() - t0) / 1000)}s${
      result.stoppedReason !== "done" ? ` · stopped: ${result.stoppedReason}` : ""
    }`;
    for (const chunk of split(result.report + footer, 4000)) await ctx.reply(chunk);
  } catch (e) {
    await ctx.reply(`❌ ${(e as Error).message}`);
  } finally {
    running.delete(chatId);
    await Promise.allSettled([browser.stop(), computer.stop()]); // always throw the machines away
  }
}

bot.catch((err) => console.error("Bot error:", err.error));
return bot;
}

function split(s: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
  return out;
}

