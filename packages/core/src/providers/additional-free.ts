import type { Credential, ProviderAdapter } from "../contracts/index.js";
import { ConcurrencyLimiter } from "../resilience/concurrency.js";
import { readOpenAIQuota } from "./openai-compatible/quota.js";
import { ProviderHttpError } from "./shared/http.js";
import { createOpenAIWireAdapter, type OpenAIWireAdapterOptions } from "./shared/openai-wire-adapter.js";

export const ADDITIONAL_FREE_PRESETS = {
  // https://openrouter.ai/docs/api_reference/limits
  // https://openrouter.ai/docs/guides/overview/multimodal/pdfs
  "openrouter-free": {
    baseUrl: "https://openrouter.ai/api/v1",
    suggestedModels: ["openrouter/free", "google/gemma-4-31b-it:free"],
  },
  // Requires the account-specific /accounts/<id>/ai/v1 URL and a Workers Free account.
  // https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/
  // https://developers.cloudflare.com/workers-ai/platform/pricing/
  "cloudflare-workers-ai": { suggestedModels: ["@cf/meta/llama-3.1-8b-instruct"] },
  // https://docs.z.ai/guides/llm/glm-4.7
  // https://docs.z.ai/guides/overview/pricing
  "zai-flash": { baseUrl: "https://api.z.ai/api/paas/v4", suggestedModels: ["glm-4.7-flash"] },
} as const;

// Cerebras requires a time-limited trial, and SambaNova's current plan requires prepaid credit.
// https://www.cerebras.ai/pricing
// https://cloud.sambanova.ai/plans
// Mistral's current Free mode excludes chat API requests.
// https://docs.mistral.ai/admin/billing-usage/usage-limits/

export type AdditionalFreePreset = keyof typeof ADDITIONAL_FREE_PRESETS;
type WireOptions = Pick<OpenAIWireAdapterOptions, "fetch" | "onResponse">;
const freeOpenRouterModel = (model: string) => model === "openrouter/free" || model.endsWith(":free");
const allowedCloudflareUrl =
  /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[a-f\d]{32}\/ai\/v1\/?$/i;

function checkedCredential(id: AdditionalFreePreset, credential: Credential): Credential {
  if (id === "cloudflare-workers-ai") {
    if (!credential.baseUrl || !allowedCloudflareUrl.test(credential.baseUrl)) {
      throw new ProviderHttpError(400, "", new Headers(), "invalid_workers_ai_account_url");
    }
    return credential;
  }
  // OpenRouter and Z.ai presets always use the documented origin, including for model discovery.
  return { ...credential, baseUrl: ADDITIONAL_FREE_PRESETS[id].baseUrl };
}

export function createAdditionalFreeProvider(
  id: AdditionalFreePreset,
  options: WireOptions = {},
): ProviderAdapter {
  const preset = ADDITIONAL_FREE_PRESETS[id];
  const transport = options.fetch ?? fetch;
  const common = createOpenAIWireAdapter({
    ...options,
    id,
    tier: "free",
    fetch: (input, init) => transport(input, { ...init, redirect: "error" }),
    ...(id === "openrouter-free" && {
      documents: true,
      // Gemma's provider-specific reasoning interface is supported on this pinned route.
      transformBody: (body, request) => {
        const hasPdf = request.messages.some(
          (message) =>
            message.role === "user" &&
            Array.isArray(message.content) &&
            message.content.some((part) => part.type === "document" && part.mediaType === "application/pdf"),
        );
        const thinking = request.model === "google/gemma-4-31b-it:free" && {
          reasoning: { enabled: request.reasoning !== false && request.effort !== "instant" },
        };
        return {
          ...body,
          ...thinking,
          ...(hasPdf && { plugins: [{ id: "file-parser", pdf: { engine: "pdf-text" } }] }),
        };
      },
    }),
    ...(id === "zai-flash" && {
      transformBody: (body, request) => ({
        ...body,
        thinking: {
          type: request.reasoning === false || request.effort === "instant" ? "disabled" : "enabled",
        },
      }),
    }),
  });
  const limiter = new ConcurrencyLimiter(() => 1);
  return {
    ...common,
    async listModels(credential, signal) {
      signal?.throwIfAborted();
      const checked = checkedCredential(id, credential);
      if (id !== "openrouter-free")
        return preset.suggestedModels.map((model) => ({ id: model, provider: id }));
      const models = await common.listModels(checked, signal);
      return [
        { id: "openrouter/free", provider: id },
        ...models.filter(({ id }) => id !== "openrouter/free" && freeOpenRouterModel(id)),
      ];
    },
    async *chat(request, credential, signal) {
      const allowed =
        id === "openrouter-free"
          ? freeOpenRouterModel(request.model)
          : (preset.suggestedModels as readonly string[]).includes(request.model);
      if (!allowed) throw new ProviderHttpError(400, "", new Headers(), "model_outside_free_preset");
      const checked = checkedCredential(id, credential);
      const release = id === "zai-flash" ? await limiter.acquire(id, signal) : undefined;
      try {
        yield* common.chat(request, checked, signal);
      } finally {
        release?.();
      }
    },
    readQuota: readOpenAIQuota,
  };
}
