// Dashboard: app connection status (GET) and connect links (POST {app}).
import { isAuthorised, unauthorised, ownerTelegramId } from "../src/web.js";
import { config } from "../src/config.js";

export async function GET(request: Request): Promise<Response> {
  if (!isAuthorised(request)) return unauthorised();
  if (!config.composioKey) return Response.json({ enabled: false, apps: [] });
  try {
    const { appStatusList } = await import("../src/tools/apps.js");
    return Response.json({ enabled: true, apps: await appStatusList(ownerTelegramId()) });
  } catch (e) {
    return Response.json({ enabled: true, apps: [], error: (e as Error).message }, { status: 502 });
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!isAuthorised(request)) return unauthorised();
  const { app } = (await request.json().catch(() => ({}))) as { app?: string };
  if (!app) return Response.json({ error: "Missing app" }, { status: 400 });
  try {
    const { connectLink } = await import("../src/tools/apps.js");
    return Response.json({ url: await connectLink(ownerTelegramId(), app) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 502 });
  }
}
