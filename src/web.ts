import { timingSafeEqual } from "node:crypto";
import { config } from "./config.js";

/** Dashboard password: WEB_PASSWORD, or the webhook secret if no password is set. */
export function webPassword(): string {
  return process.env.WEB_PASSWORD || config.webhookSecret;
}

export function isAuthorised(request: Request): boolean {
  const expected = webPassword();
  const given = request.headers.get("x-access-key") ?? "";
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const unauthorised = () => Response.json({ error: "Wrong password" }, { status: 401 });

/** The dashboard shares app connections with your Telegram account (first allowed ID). */
export function ownerTelegramId(): number {
  return config.allowedUserIds[0] ?? 0;
}

/** Wrap a JSON handler: auth + error → JSON. */
export function json(handler: (req: Request, url: URL) => Promise<unknown>) {
  return async (req: Request): Promise<Response> => {
    if (!isAuthorised(req)) return unauthorised();
    try {
      const out = await handler(req, new URL(req.url));
      return out instanceof Response ? out : Response.json(out ?? { ok: true });
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: 400 });
    }
  };
}
