/**
 * Offline engine test: mock models, real local browser. Checks tool calls, screenshots
 * (image tool output + pruning), delegation between agents, events and limits.
 *   BROWSER_PROVIDER=local npx tsx scripts/test-engine.ts
 */
import { createServer } from "node:http";
import { MockLanguageModelV4 } from "ai/test";
import { _setModelFactory, runAgent, type HubEvent, type RunContext } from "../src/engine.js";
import { AgentBrowser } from "../src/tools/browser.js";
import { AgentComputer } from "../src/tools/sandbox.js";
import type { AgentRow } from "../src/db.js";

const server = createServer((req, res) => {
  if (req.url === "/robots.txt") return res.end("User-agent: *");
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<html lang="en"><head><title>Demo Slots</title></head><body><h1>Best Slots</h1><img src="a.png"></body></html>`);
}).listen(4501);

const usage = { inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 20, text: 20, reasoning: undefined } };
const call = (toolName: string, input: object, id: string) => ({
  content: [{ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls", raw: undefined },
  usage,
  warnings: [],
});
const say = (text: string) => ({ content: [{ type: "text", text }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] });

const seenPrompts: any[] = [];
const seo = new MockLanguageModelV4({
  doGenerate: (async (opts: any) => {
    seenPrompts.push(opts.prompt);
    const n = seenPrompts.length;
    if (n === 1) return call("navigate", { url: "http://localhost:4501/" }, "s1");
    if (n === 2) return call("screenshot", { label: "Hero" }, "s2");
    if (n === 3) return call("screenshot", { label: "Hero again" }, "s3");
    if (n === 4) return call("screenshot", { label: "Third" }, "s4");
    if (n === 5) return call("seo_audit", {}, "s5");
    return say("SEO: ❌ 2 issues — no meta description, image missing alt.");
  }) as any,
});
let mgrCalls = 0;
const manager = new MockLanguageModelV4({
  doGenerate: (async () => {
    mgrCalls++;
    if (mgrCalls === 1) return call("ask_agent", { agent: "SEO Auditor", task: "Audit http://localhost:4501/" }, "m1");
    return say("Summary: the SEO Auditor found 2 issues. Next step: add a meta description.");
  }) as any,
});
_setModelFactory((id) => (id === "mock/manager" ? manager : seo));

const agents: AgentRow[] = [
  { id: "1", name: "Ops Manager", emoji: "🧭", description: "lead", instructions: "", model: "mock/manager", tools: { browser: false, computer: false, apps: false }, can_delegate: true, is_default: true },
  { id: "2", name: "SEO Auditor", emoji: "🔎", description: "seo", instructions: "", model: "mock/seo", tools: { browser: true, computer: false, apps: false }, can_delegate: false, is_default: false },
];

const events: HubEvent[] = [];
const browser = new AgentBrowser();
const ctx: RunContext = {
  emit: (e) => events.push(e),
  browser,
  computer: new AgentComputer(),
  mode: "read",
  deadline: Date.now() + 120_000,
  budget: { spent: 0, max: 1 },
  steps: 0,
  screenshots: [],
  agents,
};

try {
  const res = await runAgent(agents[0], [], "Check my demo site", ctx);
  console.log("FINAL:", res.text, "|", res.stoppedReason);
  console.log("steps:", ctx.steps, "screenshots:", ctx.screenshots.length);
  console.log("events:", events.map((e) => (e.type === "progress" ? `${e.agent}> ${e.line}` : e.type === "screenshot" ? `shot ${e.label}` : e.type === "delegate" ? `delegate ${e.from}->${e.to}` : e.type)).join(" | "));
  // Pruning: in the SEO agent's last prompt, only the newest 2 screenshots should still be images.
  const last = JSON.stringify(seenPrompts[seenPrompts.length - 1]);
  const images = (last.match(/"mediaType":"image\/jpeg"/g) || []).length;
  console.log("images in last prompt:", images, "| pruned note present:", last.includes("older screenshot removed"));
  const toolResultHasImage = JSON.stringify(seenPrompts[2]).includes("image/jpeg");
  console.log("screenshot reached model as image:", toolResultHasImage);
} finally {
  await browser.stop();
  server.close();
}
