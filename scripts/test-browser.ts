/**
 * Smoke test for the browser tools, no API keys needed.
 *   BROWSER_PROVIDER=local npm run test:browser            -> tests against a built-in demo page
 *   BROWSER_PROVIDER=local npm run test:browser https://x.com -> tests against a real URL
 */
import { createServer } from "node:http";
import { writeFileSync, mkdirSync } from "node:fs";
import { AgentBrowser } from "../src/tools/browser.js";

const DEMO = `<!doctype html><html lang="en"><head>
<title>Demo Casino – Best Online Slots Malaysia</title>
<meta name="description" content="Demo page for testing the agent browser tools.">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="canonical" href="http://localhost/">
<link rel="alternate" hreflang="en-MY" href="http://localhost/">
<meta property="og:title" content="Demo Casino">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Demo"}</script>
</head><body><h1>Welcome to Demo Casino</h1><h2>Slots</h2>
<img src="x.png"><img src="y.png" alt="logo">
<a href="/promotions">Promotions</a> <a href="https://example.com">Partner</a>
<input placeholder="Search games" name="q"><input type="password" name="pw">
<button onclick="document.body.insertAdjacentHTML('beforeend','<p id=ok>Clicked!</p>')">Play now</button>
</body></html>`;

let target = process.argv[2];
let server: ReturnType<typeof createServer> | undefined;
if (!target) {
  server = createServer((req, res) => {
    if (req.url === "/robots.txt") return res.end("User-agent: *\nAllow: /");
    if (req.url === "/" ) { res.setHeader("content-type", "text/html; charset=utf-8"); return res.end(DEMO); }
    res.statusCode = 404; res.end("nf");
  }).listen(4321);
  target = "http://localhost:4321/";
}

const b = new AgentBrowser();
try {
  await b.start();
  console.log(await b.navigate(target));
  const page = await b.readPage();
  console.log(page.slice(0, 1500));
  console.log("\nSEO AUDIT:\n" + (await b.seoAudit()));
  if (server) {
    const pw = page.match(/\[(\d+)\] <input type=password>/)?.[1];
    if (pw) console.log("\nPassword guard:", await b.type(Number(pw), "secret", false));
    const btn = page.match(/\[(\d+)\] <button> Play now/)?.[1];
    if (btn) { console.log(await b.click(Number(btn))); console.log("Click worked:", (await b.readPage()).includes("Clicked!")); }
  }
  mkdirSync("screenshots", { recursive: true });
  writeFileSync("screenshots/test.jpg", await b.screenshot("test"));
  console.log("\nScreenshot saved to screenshots/test.jpg");
} finally {
  await b.stop();
  server?.close();
}
