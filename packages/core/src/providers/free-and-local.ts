import type { Credential, ProviderAdapter } from "../contracts/index.js";
import { IgnisAdapter } from "./ignis/index.js";
import { OllamaAdapter } from "./ollama/index.js";
import { OpenAICompatibleAdapter, type OpenAICompatibleOptions } from "./openai-compatible/index.js";
import { createFreeProvider, isFreeProviderPreset } from "./presets.js";

export { IgnisAdapter } from "./ignis/index.js";
export { OllamaAdapter } from "./ollama/index.js";
export { OpenAICompatibleAdapter, ProviderRequestError } from "./openai-compatible/index.js";
export { createFreeProvider, FREE_PROVIDER_PRESETS } from "./presets.js";

/** Instantiate a configured free, local, or OpenAI-compatible provider. */
export function createConfiguredAdapter(
  credential: Credential,
  options: Pick<OpenAICompatibleOptions, "fetch" | "onQuota"> = {},
): ProviderAdapter | undefined {
  switch (credential.provider) {
    case "openai-compatible":
      return new OpenAICompatibleAdapter({ ...options, tier: credential.tier });
    case "ignis":
      return new IgnisAdapter(options);
    case "ollama":
      return new OllamaAdapter(options);
    default:
      return isFreeProviderPreset(credential.provider)
        ? createFreeProvider(credential.provider, options)
        : undefined;
  }
}
