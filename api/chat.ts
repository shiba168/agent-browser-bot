// Send a message to a chat and stream the agent's progress back as newline-delimited JSON.
import { isAuthorised, unauthorised, ownerTelegramId } from "../src/web.js";
import type { HubEvent } from "../src/engine.js";

export async function POST(request: Request): Promise<Response> {
  if (!isAuthorised(request)) return unauthorised();
  const body = (await request.json().catch(() => ({}))) as { chatId?: string; text?: string; mode?: string; model?: string };
  const text = String(body.text ?? "").trim().slice(0, 8000);
  if (!body.chatId || !text) return Response.json({ error: "chatId and text are required" }, { status: 400 });
  const mode = body.mode === "write" ? "write" : "read";

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: HubEvent) => {
        try {
          controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
        } catch {}
      };
      try {
        const { sendMessage } = await import("../src/hub.js");
        const t0 = Date.now();
        const res = await sendMessage({
          chatId: body.chatId!,
          text,
          mode,
          ownerId: ownerTelegramId(),
          emit: send,
          signal: request.signal,
          modelOverride: body.model || undefined,
        });
        send({
          type: "done",
          text: res.text,
          steps: res.steps,
          costUsd: res.costUsd,
          seconds: Math.round((Date.now() - t0) / 1000),
          stoppedReason: res.stoppedReason,
          messageId: res.messageId,
        });
      } catch (e) {
        send({ type: "error", message: (e as Error).message });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
