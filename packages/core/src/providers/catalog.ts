import type { DataPolicy, ProviderPreset, ProviderTier } from "../contracts/index.js";
import { ADDITIONAL_FREE_PRESETS } from "./additional-free.js";
import { GEMINI_BASE_URL } from "./gemini/index.js";
import { OPENAI_BASE_URL } from "./openai/index.js";
import { PAID_PROVIDER_PRESETS } from "./paid.js";
import { FREE_PROVIDER_PRESETS } from "./presets.js";

const policy = (training: DataPolicy["training"], termsUrl: string, prototypeOnly = false): DataPolicy => ({
  training,
  prototypeOnly,
  termsUrl,
});

/**
 * What each known provider does with what is sent through it, read from its official terms on
 * 2026-12-04. `depends` = per model, plan, region or account setting. Local engines have none:
 * nothing leaves the machine.
 */
export const DATA_POLICIES: Readonly<Record<string, DataPolicy>> = {
  // Paid keys (Mesh Pro).
  openai: policy("no", "https://openai.com/enterprise-privacy/"),
  anthropic: policy("no", "https://www.anthropic.com/legal/commercial-terms"),
  gemini: policy("no", "https://ai.google.dev/gemini-api/terms"),
  // "the right to opt-out of using your Personal Data for training our models"
  deepseek: policy("yes", "https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html"),
  xai: policy("no", "https://docs.x.ai/docs/faq/security"),
  qwen: policy("no", "https://www.alibabacloud.com/help/en/model-studio/privacy-notice"),
  // "including training and optimizing our artificial intelligence models"
  moonshot: policy("yes", "https://platform.kimi.ai/docs/agreement/userprivacy"),
  zai: policy("depends", "https://docs.z.ai/legal-agreement/privacy-policy"),
  // Pay-as-you-go customers can opt out of training; Free mode trains.
  mistral: policy(
    "depends",
    "https://help.mistral.ai/en/articles/347617-do-you-use-my-user-data-to-train-your-artificial-intelligence-models",
  ),
  // Each routed provider has its own policy; the account can exclude the ones that train.
  openrouter: policy("depends", "https://openrouter.ai/docs/guides/privacy/logging"),
  // "Data sharing for training other models is opt-in and not enabled by default"
  together: policy("no", "https://docs.together.ai/docs/privacy-and-security"),
  fireworks: policy("no", "https://docs.fireworks.ai/guides/security_compliance/data_handling"),
  deepinfra: policy("no", "https://deepinfra.com/docs/data"),
  // Free tiers (Mesh Go).
  groq: policy("no", "https://console.groq.com/docs/your-data"),
  // Developer Program access is "for prototyping, research, development and testing purposes only".
  "nvidia-nim": policy("depends", "https://forums.developer.nvidia.com/t/nvidia-nim-faq/300317", true),
  // Unpaid quota: Google uses prompts and responses to improve its products.
  "google-ai-studio": policy("yes", "https://ai.google.dev/gemini-api/terms"),
  "openrouter-free": policy("depends", "https://openrouter.ai/docs/guides/privacy/logging"),
  "cloudflare-workers-ai": policy("no", "https://developers.cloudflare.com/workers-ai/platform/data-usage/"),
  "zai-flash": policy("depends", "https://docs.z.ai/legal-agreement/privacy-policy"),
};

/** The data policy that applies to a credential: its own override, else its provider's. */
export function dataPolicyFor(provider: string, override?: DataPolicy): DataPolicy | undefined {
  return override ?? DATA_POLICIES[provider];
}

/** True when a credential may be used while `privacy.noTraining` is on. */
export function allowedWithoutTraining(tier: ProviderTier, policy: DataPolicy | undefined): boolean {
  return tier === "local" || policy?.training === "no";
}

const preset = (
  id: string,
  tier: ProviderTier,
  entry: { baseUrl?: string; suggestedModels: readonly string[] },
): ProviderPreset => {
  const out: ProviderPreset = { id, tier, suggestedModels: [...entry.suggestedModels] };
  if (entry.baseUrl) out.baseUrl = entry.baseUrl;
  else if (tier !== "local") out.needsBaseUrl = true;
  const dataPolicy = DATA_POLICIES[id];
  if (dataPolicy) out.dataPolicy = dataPolicy;
  return out;
};

/** Every provider the Core knows, for the catalog (`GET /openmesh/providers`). */
export function providerCatalog(): ProviderPreset[] {
  return [
    preset("openai", "paid", { baseUrl: OPENAI_BASE_URL, suggestedModels: ["gpt-6.2-sol"] }),
    preset("anthropic", "paid", {
      baseUrl: "https://api.anthropic.com",
      suggestedModels: ["claude-sonnet-5-5", "claude-haiku-5-5"],
    }),
    preset("gemini", "paid", {
      baseUrl: GEMINI_BASE_URL,
      suggestedModels: ["gemini-3.8-flash"],
    }),
    ...Object.entries(PAID_PROVIDER_PRESETS).map(([id, p]) => preset(id, "paid", p)),
    ...Object.entries(FREE_PROVIDER_PRESETS).map(([id, p]) => preset(id, "free", p)),
    ...Object.entries(ADDITIONAL_FREE_PRESETS).map(([id, p]) => preset(id, "free", p)),
    preset("ignis", "local", { suggestedModels: [] }),
    preset("ollama", "local", { suggestedModels: [] }),
    preset("openai-compatible", "paid", { suggestedModels: [] }),
  ];
}
