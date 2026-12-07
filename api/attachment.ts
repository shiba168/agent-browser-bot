// Screenshot bytes for a message (fetched with the access-key header, shown as a blob).
import { isAuthorised, unauthorised } from "../src/web.js";
import { getAttachment } from "../src/hub.js";

export async function GET(req: Request): Promise<Response> {
  if (!isAuthorised(req)) return unauthorised();
  const id = new URL(req.url).searchParams.get("id");
  const att = id ? await getAttachment(id) : null;
  if (!att) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(att.data), { headers: { "content-type": att.mime, "cache-control": "private, max-age=86400" } });
}
