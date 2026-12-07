import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Server-only Supabase client (service role / secret key). The tables have RLS on and no
 * policies, so nothing is reachable with the public key: only this server can read or write.
 */
let client: SupabaseClient | undefined;
export function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SECRET_KEY not set");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

export interface AgentTools {
  browser: boolean;
  computer: boolean;
  apps: boolean;
}

export interface AgentRow {
  id: string;
  name: string;
  emoji: string;
  description: string;
  instructions: string;
  model: string;
  tools: AgentTools;
  can_delegate: boolean;
  is_default: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ChatRow {
  id: string;
  agent_id: string;
  title: string;
  source: "web" | "telegram";
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  chat_id: string;
  role: "user" | "assistant";
  content: string;
  meta: Record<string, unknown>;
  created_at: string;
}

/** Throw on Supabase errors so callers can just await. */
export function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}
