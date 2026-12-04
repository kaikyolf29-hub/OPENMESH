import {
  type MediaJobRequest,
  type PriceEntry,
  type PriceUnit,
  requestedVideoSeconds,
  type TokenUsage,
} from "@openmesh/core";

const usd = (dollars: number): number => Math.round(dollars * 1_000_000);

/** Per-1M-token rows (input, output, optional cached input) for one model. */
function tokens(
  provider: string,
  model: string,
  input: number,
  output: number,
  sourceUrl: string,
  effectiveFrom = "2026-12-04",
  cached?: number,
): PriceEntry[] {
  const rows: PriceEntry[] = [
    { provider, model, unit: "1m_in", priceMicros: usd(input), effectiveFrom, sourceUrl },
    { provider, model, unit: "1m_out", priceMicros: usd(output), effectiveFrom, sourceUrl },
  ];
  if (cached !== undefined)
    rows.push({ provider, model, unit: "1m_cached_in", priceMicros: usd(cached), effectiveFrom, sourceUrl });
  return rows;
}

const OPENAI = "https://developers.openai.com/api/docs/pricing";
const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing";
const GEMINI = "https://ai.google.dev/gemini-api/docs/pricing";
const DEEPSEEK = "https://api-docs.deepseek.com/quick_start/pricing";
const XAI = "https://docs.x.ai/developers/pricing";
const QWEN = "https://www.alibabacloud.com/help/en/model-studio/model-pricing";
const KIMI = "https://kimi.com/resources/kimi-k3-pricing";
const ZAI = "https://docs.z.ai/guides/overview/pricing";
const MISTRAL = "https://mistral.ai/pricing";

/**
 * Seed of the price table (F2-03): USD list prices read on the official pages on 2026-12-04.
 * Short-context / standard-tier rates; long-prompt surcharges and off-peak discounts are not
 * modelled, so DeepSeek uses its peak price (an upper bound). OpenRouter uses its own model ids.
 */
export const PRICE_SEED: readonly PriceEntry[] = [
  ...tokens("openai", "gpt-6.2-astra", 8, 40, OPENAI, undefined, 0.4),
  ...tokens("openai", "gpt-6.2-sol", 2, 10, OPENAI, undefined, 0.1),
  ...tokens("openai", "gpt-6.1-terra", 1, 5, OPENAI, undefined, 0.05),
  ...tokens("openai", "gpt-6-luna", 0.1, 0.5, OPENAI, undefined, 0.01),
  ...tokens("anthropic", "claude-fable-5-2", 8, 40, ANTHROPIC, undefined, 0.2),
  ...tokens("anthropic", "claude-opus-5-5", 4, 20, ANTHROPIC, undefined, 0.2),
  ...tokens("anthropic", "claude-sonnet-5-5", 2, 10, ANTHROPIC, undefined, 0.1),
  ...tokens("anthropic", "claude-haiku-5-5", 0.1, 0.5, ANTHROPIC, undefined, 0.01),
  // Gemini 3.8 Flash doubles on 2027-01-01; both rows are kept so costs switch on the day.
  ...tokens("gemini", "gemini-3.8-flash", 0.75, 3.75, GEMINI, "2026-12-04", 0.075),
  ...tokens("gemini", "gemini-3.8-flash", 1.5, 7.5, GEMINI, "2027-01-01", 0.15),
  ...tokens("gemini", "gemini-4-argon", 4, 20, GEMINI, undefined, 0.2),
  ...tokens("deepseek", "deepseek-v4-pro", 1.32, 3.96, DEEPSEEK, undefined, 0.044),
  ...tokens("deepseek", "deepseek-flash", 0.3, 1.2, DEEPSEEK, undefined, 0.006),
  ...tokens("xai", "grok-4.7", 2, 6, XAI, undefined, 0.5),
  ...tokens("xai", "grok-4.3", 1.25, 2.5, XAI, undefined, 0.2),
  ...tokens("qwen", "qwen3.8-max", 2, 6, QWEN),
  ...tokens("qwen", "qwen-plus", 0.4, 1.2, QWEN),
  ...tokens("moonshot", "kimi-k3", 3, 15, KIMI, undefined, 0.3),
  ...tokens("zai", "glm-5.4", 1.4, 4.4, ZAI, undefined, 0.26),
  ...tokens("zai", "glm-5.3-flash", 0.15, 0.5, ZAI, undefined, 0.03),
  ...tokens("mistral", "mistral-large-latest", 0.5, 1.5, MISTRAL),
  ...tokens("openrouter", "openai/gpt-oss-120b", 0.03, 0.187, "https://openrouter.ai/openai/gpt-oss-120b"),
  ...tokens(
    "openrouter",
    "deepseek/deepseek-v4-pro",
    0.8688,
    1.5217,
    "https://openrouter.ai/deepseek/deepseek-v4-pro",
  ),
  ...tokens("together", "openai/gpt-oss-120b", 0.15, 0.6, "https://www.together.ai/pricing"),
  ...tokens("fireworks", "accounts/fireworks/models/gpt-oss-120b", 0.15, 0.6, "https://fireworks.ai/pricing"),
  ...tokens("deepinfra", "openai/gpt-oss-120b", 0.037, 0.17, "https://deepinfra.com/openai/gpt-oss-120b"),
  // Media (Kanata 3.1): per second of video, per image, per 3D asset.
  {
    provider: "xai",
    model: "grok-imagine-video",
    unit: "video_second",
    priceMicros: usd(0.05),
    effectiveFrom: "2026-12-04",
    sourceUrl: XAI,
  },
  {
    provider: "xai",
    model: "grok-imagine-image",
    unit: "image",
    priceMicros: usd(0.02),
    effectiveFrom: "2026-12-04",
    sourceUrl: XAI,
  },
  // Text to 3D is $0.10 to $0.20 depending on options; the upper bound keeps the cap safe.
  {
    provider: "tripo",
    model: "text_to_model",
    unit: "asset_3d",
    priceMicros: usd(0.2),
    effectiveFrom: "2026-12-04",
    sourceUrl: "https://platform.tripo3d.ai/docs/billing",
  },
  // fal.ai, the Kanata 3.1 default: upper bounds (Kling with audio; Tripo with HD texture,
  // detailed geometry and quads), so the cap never under-reserves.
  {
    provider: "fal",
    model: "fal-ai/kling-video/v2.6/pro/text-to-video",
    unit: "video_second",
    priceMicros: usd(0.14),
    effectiveFrom: "2026-12-04",
    sourceUrl: "https://fal.ai/models/fal-ai/kling-video/v2.6/pro/text-to-video",
  },
  {
    provider: "fal",
    model: "tripo3d/h3.1/text-to-3d",
    unit: "asset_3d",
    priceMicros: usd(0.55),
    effectiveFrom: "2026-12-04",
    sourceUrl: "https://fal.ai/models/tripo3d/h3.1/text-to-3d",
  },
];

/** What a media job costs at most, from the price book. Undefined when the model is unpriced. */
export function mediaCost(
  prices: PriceBook,
  provider: string,
  model: string,
  request: MediaJobRequest,
  at: number,
): number | undefined {
  switch (request.kind) {
    case "video":
      return prices.unitCost(provider, model, "video_second", requestedVideoSeconds(request), at);
    case "3d":
      return prices.unitCost(provider, model, "asset_3d", 1, at);
    case "image":
      return prices.unitCost(provider, model, "image", Number(request.params?.num_images ?? 1) || 1, at);
    default:
      return undefined;
  }
}

/**
 * Price used for a paid model missing from the table, so the spending cap never treats an unknown
 * model as free. Set at the level of the most expensive frontier models.
 */
export const UNKNOWN_PAID_PRICE = { inputMicros: usd(10), outputMicros: usd(50) } as const;

/** Model whose price measures what free and local answers saved. */
export interface ReferenceModel {
  provider: string;
  model: string;
}

export const DEFAULT_REFERENCE_MODEL: ReferenceModel = { provider: "openai", model: "gpt-6.2-sol" };

const DAY = (at: number): string => new Date(at).toISOString().slice(0, 10);

export interface TokenPrice {
  inputMicros: number;
  outputMicros: number;
  cachedInputMicros: number;
  /** False when the table has no row and a fallback was used. */
  known: boolean;
}

/** Lookups over price rows: the latest row whose `effectiveFrom` is not after the day asked. */
export class PriceBook {
  private readonly rows = new Map<string, PriceEntry[]>();

  constructor(entries: readonly PriceEntry[]) {
    for (const entry of entries) {
      const key = `${entry.provider}\u0000${entry.model}\u0000${entry.unit}`;
      const list = this.rows.get(key) ?? [];
      list.push(entry);
      list.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
      this.rows.set(key, list);
    }
  }

  price(provider: string, model: string, unit: PriceUnit, at: number): number | undefined {
    const day = DAY(at);
    return this.rows.get(`${provider}\u0000${model}\u0000${unit}`)?.find((r) => r.effectiveFrom <= day)
      ?.priceMicros;
  }

  tokenPrice(provider: string, model: string, at: number): TokenPrice {
    const input = this.price(provider, model, "1m_in", at);
    const output = this.price(provider, model, "1m_out", at);
    if (input === undefined || output === undefined) {
      return {
        inputMicros: UNKNOWN_PAID_PRICE.inputMicros,
        outputMicros: UNKNOWN_PAID_PRICE.outputMicros,
        cachedInputMicros: UNKNOWN_PAID_PRICE.inputMicros,
        known: false,
      };
    }
    return {
      inputMicros: input,
      outputMicros: output,
      cachedInputMicros: this.price(provider, model, "1m_cached_in", at) ?? input,
      known: true,
    };
  }

  /** Cost in USD micros of the tokens, rounded up so a request never counts as cheaper than it was. */
  tokenCost(provider: string, model: string, usage: TokenUsage, at: number): number {
    const p = this.tokenPrice(provider, model, at);
    const cached = Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens);
    const total =
      (usage.inputTokens - cached) * p.inputMicros +
      cached * p.cachedInputMicros +
      usage.outputTokens * p.outputMicros;
    return Math.ceil(total / 1_000_000);
  }

  /** Cost of a media job: `quantity` units (seconds, images, assets). Undefined when unpriced. */
  unitCost(
    provider: string,
    model: string,
    unit: PriceUnit,
    quantity: number,
    at: number,
  ): number | undefined {
    const price = this.price(provider, model, unit, at);
    return price === undefined ? undefined : Math.ceil(price * quantity);
  }
}
