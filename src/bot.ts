import { Bot, InputFile, InputMediaBuilder } from "grammy";
import { config, sandboxEnabled } from "./config.js";
import { runAgent } from "./agent.js";
import { AgentBrowser } from "./tools/browser.js";
import { AgentComputer } from "./tools/sandbox.js";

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

bot.on("message:text", async (ctx) => {
  const chatId = ctx.chat.id;
  const task = ctx.message.text.trim();
  if (task.startsWith("/")) return;
  if (running.has(chatId)) return ctx.reply("I'm still on the previous task. /stop to cancel it.");

  const controller = new AbortController();
  running.set(chatId, controller);
  const status = await ctx.reply("🚀 Starting a fresh browser…");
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
  const computer = new AgentComputer();
  const t0 = Date.now();
  try {
    await browser.start();
    if (browser.liveViewUrl) await ctx.reply(`👁 Watch live: ${browser.liveViewUrl}`);
    const result = await runAgent({ task, browser, computer, onProgress: (l) => updateStatus(l), signal: controller.signal });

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
});

bot.catch((err) => console.error("Bot error:", err.error));
return bot;
}

function split(s: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
  return out;
}

