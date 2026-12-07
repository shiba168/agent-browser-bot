import { gateway } from "@ai-sdk/gateway";

/** Models available through Vercel AI Gateway (one bill, no per-provider keys). */
export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  description?: string;
  /** USD per token */
  priceIn?: number;
  priceOut?: number;
  priceCacheRead?: number;
}

let cache: { at: number; models: ModelInfo[] } | undefined;

export async function listModels(): Promise<ModelInfo[]> {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.models;
  const res = await gateway.getAvailableModels();
  const models = res.models
    .filter((m: any) => !m.modelType || m.modelType === "language")
    .filter((m) => !/-batch$/.test(m.id))
    .map((m: any) => ({
      id: m.id,
      name: m.name ?? m.id,
      provider: String(m.id).split("/")[0],
      description: m.description ?? undefined,
      priceIn: m.pricing?.input ? Number(m.pricing.input) : undefined,
      priceOut: m.pricing?.output ? Number(m.pricing.output) : undefined,
      priceCacheRead: m.pricing?.input_cache_read
        ? Number(m.pricing.input_cache_read)
        : m.pricing?.cachedInputTokens
          ? Number(m.pricing.cachedInputTokens)
          : undefined,
    }));
  cache = { at: Date.now(), models };
  return models;
}

export async function modelInfo(id: string): Promise<ModelInfo | undefined> {
  try {
    return (await listModels()).find((m) => m.id === id);
  } catch {
    return undefined;
  }
}

/** First available model from a preference list (used to seed default agents). */
export async function pickModel(prefs: RegExp[], fallback: string): Promise<string> {
  try {
    const models = await listModels();
    for (const re of prefs) {
      const hit = models.find((m) => re.test(m.id));
      if (hit) return hit.id;
    }
  } catch {}
  return fallback;
}

export function costOf(
  info: ModelInfo | undefined,
  u: { inputTokens?: number; outputTokens?: number; inputTokenDetails?: { cacheReadTokens?: number; noCacheTokens?: number } },
): number {
  if (!info?.priceIn || !info?.priceOut) return 0;
  const cacheRead = u.inputTokenDetails?.cacheReadTokens ?? 0;
  const fresh = (u.inputTokens ?? 0) - cacheRead;
  return fresh * info.priceIn + cacheRead * (info.priceCacheRead ?? info.priceIn) + (u.outputTokens ?? 0) * info.priceOut;
}
