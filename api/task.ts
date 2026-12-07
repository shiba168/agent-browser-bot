// Dashboard: run one agent task and stream progress back as newline-delimited JSON.
import { config } from "../src/config.js";
import { isAuthorised, unauthorised, ownerTelegramId } from "../src/web.js";

type Event =
  | { type: "progress"; line: string }
  | { type: "live"; url: string }
  | { type: "screenshot"; label: string; jpegBase64: string }
  | { type: "done"; report: string; steps: number; costUsd: number; seconds: number; stoppedReason: string }
  | { type: "error"; message: string };

export async function POST(request: Request): Promise<Response> {
  if (!isAuthorised(request)) return unauthorised();
  const body = (await request.json().catch(() => ({}))) as { task?: string; mode?: string };
  const task = String(body.task ?? "").trim().slice(0, 4000);
  const mode = body.mode === "write" ? "write" : "read";
  if (!task) return Response.json({ error: "Empty task" }, { status: 400 });
  if (!config.anthropicKey) return Response.json({ error: "ANTHROPIC_API_KEY not set" }, { status: 500 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: Event) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {}
      };
      const [{ runAgent }, { AgentBrowser }, { AgentComputer }, { AgentApps }] = await Promise.all([
        import("../src/agent.js"),
        import("../src/tools/browser.js"),
        import("../src/tools/sandbox.js"),
        import("../src/tools/apps.js"),
      ]);
      const browser = new AgentBrowser();
      browser.onStart = (b) => {
        if (b.liveViewUrl) send({ type: "live", url: b.liveViewUrl });
      };
      const computer = new AgentComputer();
      const apps = new AgentApps(ownerTelegramId(), mode);
      const t0 = Date.now();
      try {
        send({ type: "progress", line: mode === "write" ? "🚀 Starting (changes allowed)" : "🚀 Starting (read-only)" });
        await apps.init().catch((e) => send({ type: "progress", line: `⚠️ Apps unavailable: ${(e as Error).message.slice(0, 160)}` }));
        const result = await runAgent({
          task,
          browser,
          computer,
          apps,
          onProgress: (line) => send({ type: "progress", line }),
          signal: request.signal,
        });
        for (const s of browser.screenshots.slice(-6))
          send({ type: "screenshot", label: s.label, jpegBase64: s.data.toString("base64") });
        send({
          type: "done",
          report: result.report,
          steps: result.steps,
          costUsd: result.costUsd,
          seconds: Math.round((Date.now() - t0) / 1000),
          stoppedReason: result.stoppedReason,
        });
      } catch (e) {
        send({ type: "error", message: (e as Error).message });
      } finally {
        await Promise.allSettled([browser.stop(), computer.stop()]);
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
}
