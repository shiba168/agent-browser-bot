import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { existsSync } from "node:fs";
import { config } from "../config.js";

/**
 * The agent's own browser. One instance per task, thrown away afterwards.
 * Providers:
 *  - steel:       cloud browser at steel.dev (cheap, free credits to start)
 *  - browserbase: cloud browser at browserbase.com
 *  - local:       Chrome on the machine running the bot (for testing)
 */
export class AgentBrowser {
  private browser?: Browser;
  private context?: BrowserContext;
  page?: Page;
  private sessionId?: string;
  liveViewUrl?: string;
  private starting?: Promise<void>;
  /** Called once the browser is up (e.g. to send the live-view link). */
  onStart?: (b: AgentBrowser) => void | Promise<void>;
  /** Screenshots taken during the task, newest last (JPEG buffers). */
  screenshots: { label: string; data: Buffer }[] = [];

  async start(): Promise<void> {
    const p = config.browserProvider;
    if (p === "steel") {
      if (!config.steelKey) throw new Error("STEEL_API_KEY is missing");
      const res = await fetch("https://api.steel.dev/v1/sessions", {
        method: "POST",
        headers: { "steel-api-key": config.steelKey, "content-type": "application/json" },
        body: JSON.stringify({ timeout: 15 * 60 * 1000, blockAds: true }),
      });
      if (!res.ok) throw new Error(`Steel session failed: ${res.status} ${await res.text()}`);
      const s = (await res.json()) as { id: string; sessionViewerUrl?: string };
      this.sessionId = s.id;
      this.liveViewUrl = s.sessionViewerUrl;
      this.browser = await chromium.connectOverCDP(
        `wss://connect.steel.dev?apiKey=${config.steelKey}&sessionId=${s.id}`,
      );
    } else if (p === "browserbase") {
      if (!config.browserbaseKey || !config.browserbaseProjectId)
        throw new Error("BROWSERBASE_API_KEY / BROWSERBASE_PROJECT_ID missing");
      const res = await fetch("https://api.browserbase.com/v1/sessions", {
        method: "POST",
        headers: { "X-BB-API-Key": config.browserbaseKey, "content-type": "application/json" },
        body: JSON.stringify({ projectId: config.browserbaseProjectId }),
      });
      if (!res.ok) throw new Error(`Browserbase session failed: ${res.status} ${await res.text()}`);
      const s = (await res.json()) as { id: string; connectUrl: string };
      this.sessionId = s.id;
      this.browser = await chromium.connectOverCDP(s.connectUrl);
    } else {
      const candidates = [
        config.localChromePath,
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      ].filter(Boolean);
      const executablePath = candidates.find((c) => existsSync(c));
      if (!executablePath) throw new Error("No local Chrome found; set LOCAL_CHROME_PATH");
      this.browser = await chromium.launch({ executablePath, headless: true });
    }

    this.context = this.browser.contexts()[0] ?? (await this.browser.newContext());
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
    await this.page.setViewportSize({ width: 1280, height: 800 });
  }

  /** Start on first use, so tasks that only use apps never pay for a browser. */
  async ensure(): Promise<void> {
    this.starting ??= this.start().then(() => this.onStart?.(this));
    return this.starting;
  }

  async stop(): Promise<void> {
    if (!this.browser && !this.sessionId) return; // never started
    try {
      await this.browser?.close();
    } catch {}
    if (config.browserProvider === "steel" && this.sessionId) {
      await fetch(`https://api.steel.dev/v1/sessions/${this.sessionId}/release`, {
        method: "POST",
        headers: { "steel-api-key": config.steelKey },
      }).catch(() => {});
    }
  }

  private get p(): Page {
    if (!this.page) throw new Error("Browser not started");
    return this.page;
  }

  async navigate(url: string): Promise<string> {
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    const t0 = Date.now();
    const res = await this.p.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await this.p.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    return `Opened ${this.p.url()} — HTTP ${res?.status() ?? "?"} in ${Date.now() - t0} ms. Title: "${await this.p.title()}"`;
  }

  /**
   * Visible text plus a numbered list of clickable/typeable elements.
   * The agent refers to elements by number in click/type.
   */
  async readPage(): Promise<string> {
    const data = (await this.p.evaluate(READ_PAGE_JS)) as {
      text: string;
      elements: { id: number; tag: string; label: string }[];
    };
    const text = data.text.length > 6000 ? data.text.slice(0, 6000) + "\n…[truncated]" : data.text;
    const els = data.elements.map((e) => `[${e.id}] <${e.tag}> ${e.label}`).join("\n");
    return `URL: ${this.p.url()}\nTITLE: ${await this.p.title()}\n\nTEXT:\n${text}\n\nINTERACTIVE ELEMENTS:\n${els || "(none)"}`;
  }

  async click(id: number): Promise<string> {
    const loc = this.p.locator(`[data-agent-id="${id}"]`);
    if ((await loc.count()) === 0) return `No element [${id}] — call read_page again first.`;
    await loc.first().click({ timeout: 10_000 });
    await this.p.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
    return `Clicked [${id}]. Now at ${this.p.url()}`;
  }

  async type(id: number, text: string, pressEnter: boolean): Promise<string> {
    const loc = this.p.locator(`[data-agent-id="${id}"]`).first();
    const type = ((await loc.getAttribute("type").catch(() => "")) || "").toLowerCase();
    const autocomplete = ((await loc.getAttribute("autocomplete").catch(() => "")) || "").toLowerCase();
    // Safety: the agent never types into password or payment fields.
    if (type === "password" || /cc-|card|password/.test(autocomplete))
      return "Refused: typing into password/payment fields is not allowed. Ask the human.";
    await loc.fill(text, { timeout: 10_000 });
    if (pressEnter) await loc.press("Enter");
    return `Typed into [${id}]${pressEnter ? " and pressed Enter" : ""}.`;
  }

  async scroll(direction: "down" | "up"): Promise<string> {
    await this.p.mouse.wheel(0, direction === "down" ? 700 : -700);
    await this.p.waitForTimeout(400);
    return `Scrolled ${direction}.`;
  }

  async screenshot(label: string, fullPage = false): Promise<Buffer> {
    const data = await this.p.screenshot({ type: "jpeg", quality: 60, fullPage });
    this.screenshots.push({ label, data });
    return data;
  }

  /** Structured on-page SEO check of the current page + robots.txt/sitemap. */
  async seoAudit(): Promise<string> {
    const onPage = (await this.p.evaluate(SEO_AUDIT_JS)) as Record<string, unknown>;
    const origin = new URL(this.p.url()).origin;
    const check = async (path: string) => {
      try {
        const r = await this.p.request.get(origin + path, { timeout: 10_000 });
        return r.status();
      } catch {
        return "error";
      }
    };
    const [robots, sitemap] = await Promise.all([check("/robots.txt"), check("/sitemap.xml")]);
    return JSON.stringify({ url: this.p.url(), ...onPage, robotsTxtStatus: robots, sitemapXmlStatus: sitemap }, null, 2);
  }
}

// Plain-JS strings so bundlers can't inject helpers into browser-side code.
const READ_PAGE_JS = `(() => {
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [onclick]';
  const out = [];
  let i = 0;
  document.querySelectorAll('[data-agent-id]').forEach(e => e.removeAttribute('data-agent-id'));
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none') continue;
    i++;
    el.setAttribute('data-agent-id', String(i));
    const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') ||
      el.getAttribute('title') || el.getAttribute('name') || el.getAttribute('href') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    const extra = el.tagName === 'INPUT' ? ' type=' + (el.getAttribute('type') || 'text') : '';
    out.push({ id: i, tag: el.tagName.toLowerCase() + extra, label });
    if (i >= 80) break;
  }
  return { text: (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n'), elements: out };
})()`;

const SEO_AUDIT_JS = `(() => {
  const q = s => document.querySelector(s);
  const qa = s => Array.from(document.querySelectorAll(s));
  const meta = n => q('meta[name="' + n + '"]')?.getAttribute('content') ?? null;
  const prop = n => q('meta[property="' + n + '"]')?.getAttribute('content') ?? null;
  const title = document.title || null;
  const desc = meta('description');
  const links = qa('a[href]').map(a => a.href).filter(h => h.startsWith('http'));
  const internal = links.filter(h => new URL(h).host === location.host).length;
  const imgs = qa('img');
  const schemaTypes = [];
  for (const s of qa('script[type="application/ld+json"]')) {
    try {
      const j = JSON.parse(s.textContent || '');
      const walk = o => { if (!o || typeof o !== 'object') return; if (Array.isArray(o)) return o.forEach(walk);
        if (o['@type']) schemaTypes.push(o['@type']); if (o['@graph']) walk(o['@graph']); };
      walk(j);
    } catch { schemaTypes.push('INVALID_JSON'); }
  }
  const nav = performance.getEntriesByType('navigation')[0];
  return {
    title, titleLength: title?.length ?? 0,
    metaDescription: desc, metaDescriptionLength: desc?.length ?? 0,
    h1: qa('h1').map(h => h.innerText.trim()).slice(0, 5), h1Count: qa('h1').length,
    h2Count: qa('h2').length,
    canonical: q('link[rel="canonical"]')?.href ?? null,
    robotsMeta: meta('robots'),
    htmlLang: document.documentElement.lang || null,
    viewport: meta('viewport'),
    hreflang: qa('link[rel="alternate"][hreflang]').map(l => l.getAttribute('hreflang') + ' -> ' + l.href).slice(0, 20),
    openGraph: { title: prop('og:title'), description: prop('og:description'), image: prop('og:image'), url: prop('og:url') },
    twitterCard: meta('twitter:card'),
    schemaTypes: schemaTypes.flat(),
    images: imgs.length, imagesMissingAlt: imgs.filter(i => !i.getAttribute('alt')?.trim()).length,
    links: { total: links.length, internal, external: links.length - internal },
    wordCount: (document.body?.innerText || '').split(/\\s+/).filter(Boolean).length,
    loadMs: nav ? Math.round(nav.loadEventEnd || nav.domContentLoadedEventEnd) : null,
  };
})()`;
