import type { ProviderAdapter } from "../contracts/index.js";
import { createAnthropicAdapter } from "./anthropic/index.js";
import { createGeminiAdapter } from "./gemini/index.js";
import { createOpenAIAdapter } from "./openai/index.js";
import type { FetchLike } from "./shared/http.js";
import type { ResponseObserver } from "./shared/openai-wire-adapter.js";

export interface AdapterFactoryOptions {
  fetch?: FetchLike;
  onResponse?: ResponseObserver;
}

export type AdapterFactory = (options: AdapterFactoryOptions) => ProviderAdapter;

/**
 * Built-in adapter factories by id. Other packages register more with `registerAdapterFactory`
 * (e.g. the OpenAI-compatible base, free-provider presets, Ignis and Ollama from package #57).
 */
const factories = new Map<string, AdapterFactory>([
  ["openai", (o) => createOpenAIAdapter(o)],
  ["anthropic", (o) => createAnthropicAdapter(o)],
  ["gemini", (o) => createGeminiAdapter(o)],
]);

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
