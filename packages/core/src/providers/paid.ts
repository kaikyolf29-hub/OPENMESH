import type { ProviderAdapter } from "../contracts/index.js";
import { readOpenAIQuota } from "./openai-compatible/quota.js";
import { createOpenAIWireAdapter, type OpenAIWireAdapterOptions } from "./shared/openai-wire-adapter.js";

/**
 * Paid OpenAI-compatible providers for Mesh Pro (issue #58). Base URLs and models checked on the
 * official docs on 2026-12-04; prices live in the Pro price table with the same sources.
 */
export const PAID_PROVIDER_PRESETS = {
  // https://api-docs.deepseek.com/quick_start/pricing
  deepseek: { baseUrl: "https://api.deepseek.com", suggestedModels: ["deepseek-v4-pro", "deepseek-flash"] },
  // https://docs.x.ai/developers/pricing
  xai: { baseUrl: "https://api.x.ai/v1", suggestedModels: ["grok-4.7", "grok-4.3"] },
  // International (Singapore) endpoint: https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope
  qwen: {
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    suggestedModels: ["qwen3.8-max", "qwen-plus"],
  },
  // https://platform.kimi.ai/docs/guide/kimi-k3-quickstart
  moonshot: { baseUrl: "https://api.moonshot.ai/v1", suggestedModels: ["kimi-k3"] },
  // https://docs.z.ai/guides/overview/pricing
  zai: { baseUrl: "https://api.z.ai/api/paas/v4", suggestedModels: ["glm-5.4", "glm-5.3-flash"] },
  // https://docs.mistral.ai/getting-started/models/
  mistral: { baseUrl: "https://api.mistral.ai/v1", suggestedModels: ["mistral-large-latest"] },
  // https://openrouter.ai/docs/api_reference/overview
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    suggestedModels: ["openai/gpt-oss-120b", "deepseek/deepseek-v4-pro"],
  },
  // https://www.together.ai/pricing
  together: { baseUrl: "https://api.together.xyz/v1", suggestedModels: ["openai/gpt-oss-120b"] },
  // https://fireworks.ai/pricing
  fireworks: {
    baseUrl: "https://api.fireworks.ai/inference/v1",
    suggestedModels: ["accounts/fireworks/models/gpt-oss-120b"],
  },
  // https://deepinfra.com/openai/gpt-oss-120b
  deepinfra: { baseUrl: "https://api.deepinfra.com/v1/openai", suggestedModels: ["openai/gpt-oss-120b"] },
} as const;

export type PaidProviderPreset = keyof typeof PAID_PROVIDER_PRESETS;

export function isPaidProviderPreset(id: string): id is PaidProviderPreset {
  return Object.hasOwn(PAID_PROVIDER_PRESETS, id);
}

export function createPaidProvider(
  id: PaidProviderPreset,
  options: Pick<OpenAIWireAdapterOptions, "fetch" | "onResponse"> = {},
): ProviderAdapter {
  return {
    ...createOpenAIWireAdapter({
      ...options,
      id,
      tier: "paid",
      defaultBaseUrl: PAID_PROVIDER_PRESETS[id].baseUrl,
    }),
    readQuota: readOpenAIQuota,
  };
}
