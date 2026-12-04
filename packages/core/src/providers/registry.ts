import type { ProviderAdapter } from "../contracts/index.js";
import {
  ADDITIONAL_FREE_PRESETS,
  type AdditionalFreePreset,
  createAdditionalFreeProvider,
} from "./additional-free.js";
import { createAnthropicAdapter } from "./anthropic/index.js";
import { createGeminiAdapter } from "./gemini/index.js";
import { IgnisAdapter } from "./ignis/index.js";
import { OllamaAdapter } from "./ollama/index.js";
import { createOpenAIAdapter } from "./openai/index.js";
import { OpenAICompatibleAdapter } from "./openai-compatible/index.js";
import { createPaidProvider, PAID_PROVIDER_PRESETS, type PaidProviderPreset } from "./paid.js";
import { createFreeProvider, FREE_PROVIDER_PRESETS, isFreeProviderPreset } from "./presets.js";
import type { FetchLike } from "./shared/http.js";
import type { ResponseObserver } from "./shared/openai-wire-adapter.js";

export interface AdapterFactoryOptions {
  fetch?: FetchLike;
  onResponse?: ResponseObserver;
}

export type AdapterFactory = (options: AdapterFactoryOptions) => ProviderAdapter;

/**
 * Built-in adapter factories by id. Other packages register more with `registerAdapterFactory`.
 */
const factories = new Map<string, AdapterFactory>([
  ["openai", (o) => createOpenAIAdapter(o)],
  ["anthropic", (o) => createAnthropicAdapter(o)],
  ["gemini", (o) => createGeminiAdapter(o)],
  ["ignis", (o) => new IgnisAdapter(o)],
  ["ollama", (o) => new OllamaAdapter(o)],
  ["openai-compatible", (o) => new OpenAICompatibleAdapter(o)],
]);

for (const id of Object.keys(FREE_PROVIDER_PRESETS)) {
  if (isFreeProviderPreset(id)) factories.set(id, (options) => createFreeProvider(id, options));
}
for (const id of Object.keys(ADDITIONAL_FREE_PRESETS) as AdditionalFreePreset[]) {
  factories.set(id, (options) => createAdditionalFreeProvider(id, options));
}

for (const id of Object.keys(PAID_PROVIDER_PRESETS) as PaidProviderPreset[]) {
  factories.set(id, (options) => createPaidProvider(id, options));
}

export function registerAdapterFactory(id: string, factory: AdapterFactory): void {
  factories.set(id, factory);
}

export function adapterFactoryIds(): string[] {
  return [...factories.keys()];
}

/** Instantiates every registered adapter, keyed by adapter id. */
export function createAdapters(options: AdapterFactoryOptions = {}): Map<string, ProviderAdapter> {
  const out = new Map<string, ProviderAdapter>();
  for (const [id, factory] of factories) out.set(id, factory(options));
  return out;
}
