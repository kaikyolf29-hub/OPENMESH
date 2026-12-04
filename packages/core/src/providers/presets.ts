import { OpenAICompatibleAdapter, type OpenAICompatibleOptions } from "./openai-compatible/index.js";

export const FREE_PROVIDER_PRESETS = {
  // Developer plan for this model: 30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD.
  // https://console.groq.com/docs/openai
  // https://console.groq.com/docs/rate-limits
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    suggestedModels: ["openai/gpt-oss-20b"],
  },
  // NVIDIA's hosted NIM catalog offers trial access. Availability and limits depend on the
  // account and endpoint. The quickstart does not guarantee a fixed free request allowance.
  // https://docs.api.nvidia.com/nim/docs/api-quickstart
  // https://docs.api.nvidia.com/nim/reference/llm-apis
  "nvidia-nim": {
    baseUrl: "https://integrate.api.nvidia.com/v1",
    suggestedModels: ["nvidia/nemotron-3-nano-30b-a3b"],
  },
  // Free tier where available. RPM, TPM and RPD vary by model and project.
  // https://ai.google.dev/gemini-api/docs/openai
  // https://ai.google.dev/gemini-api/docs/pricing
  // https://ai.google.dev/gemini-api/docs/rate-limits
  "google-ai-studio": {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    suggestedModels: ["gemini-3.8-flash"],
  },
} as const;

// GitHub Models' inference API was retired on 2026-07-30: https://docs.github.com/en/github-models
// OpenCode's free chat models require the OpenCode client: https://opencode.ai/docs/console/models/

export type FreeProviderPreset = keyof typeof FREE_PROVIDER_PRESETS;

export function isFreeProviderPreset(id: string): id is FreeProviderPreset {
  return Object.hasOwn(FREE_PROVIDER_PRESETS, id);
}

export function createFreeProvider(
  id: FreeProviderPreset,
  options: Pick<OpenAICompatibleOptions, "fetch" | "onResponse"> = {},
): OpenAICompatibleAdapter {
  return new OpenAICompatibleAdapter({ ...options, ...FREE_PROVIDER_PRESETS[id], id, tier: "free" });
}
