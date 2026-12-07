/**
 * Run one agent task from the terminal (no Telegram needed).
 *   npx tsx scripts/test-agent.ts "Audit the on-page SEO of example.com"
 * With no argument it audits a built-in demo page using a local Chrome.
 */
import { createServer } from "node:http";
import { runAgent } from "../src/agent.js";
import { AgentBrowser } from "../src/tools/browser.js";
import { AgentComputer } from "../src/tools/sandbox.js";

let task = process.argv[2];
let server: ReturnType<typeof createServer> | undefined;
if (!task) {
  server = createServer((req, res) => {
    if (req.url === "/robots.txt") return res.end("User-agent: *\nAllow: /");
    if (req.url !== "/") { res.statusCode = 404; return res.end(); }
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html><head><title>Slots</title></head><body>
      <h1>Best Slots</h1><h1>Welcome</h1><img src="a.png"><a href="/promo">Promo</a></body></html>`);
  }).listen(4322);
  task = "Audit the on-page SEO of http://localhost:4322/ and take one screenshot.";
}

const browser = new AgentBrowser();
const computer = new AgentComputer();
try {
  await browser.start();
  const r = await runAgent({ task, browser, computer, onProgress: (l) => console.log(l) });
  console.log("\n================ REPORT ================\n" + r.report);
  console.log(`\nsteps=${r.steps} cost≈$${r.costUsd.toFixed(4)} reason=${r.stoppedReason} screenshots=${browser.screenshots.length}`);
} finally {
  await browser.stop();
  await computer.stop();
  server?.close();
}
