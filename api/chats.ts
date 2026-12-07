// Chats: list (?agentId), messages (?id), create, delete.
import { json } from "../src/web.js";
import { listChats, chatMessages, createChat, deleteChat, getChat } from "../src/hub.js";

export const GET = json(async (_req, url) => {
  const id = url.searchParams.get("id");
  if (id) return { chat: await getChat(id), messages: await chatMessages(id) };
  return { chats: await listChats(url.searchParams.get("agentId") ?? undefined) };
});
export const POST = json(async (req) => {
  const { agentId } = (await req.json()) as { agentId?: string };
  if (!agentId) throw new Error("Missing agentId");
  return { chat: await createChat(agentId) };
});
export const DELETE = json(async (_req, url) => {
  const id = url.searchParams.get("id");
  if (!id) throw new Error("Missing id");
  await deleteChat(id);
  return { ok: true };
});
