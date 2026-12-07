// Agents: list / create / update / delete.
import { json } from "../src/web.js";
import { listAgents, createAgent, updateAgent, deleteAgent } from "../src/hub.js";

export const GET = json(async () => ({ agents: await listAgents() }));
export const POST = json(async (req) => ({ agent: await createAgent(await req.json()) }));
export const PATCH = json(async (req, url) => {
  const id = url.searchParams.get("id");
  if (!id) throw new Error("Missing id");
  return { agent: await updateAgent(id, await req.json()) };
});
export const DELETE = json(async (_req, url) => {
  const id = url.searchParams.get("id");
  if (!id) throw new Error("Missing id");
  await deleteAgent(id);
  return { ok: true };
});
