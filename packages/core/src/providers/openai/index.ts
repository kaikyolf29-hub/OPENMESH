import type { ProviderAdapter } from "../../contracts/index.js";
import type { FetchLike } from "../shared/http.js";
import { createOpenAIWireAdapter, type ResponseObserver } from "../shared/openai-wire-adapter.js";

/** https://platform.openai.com/docs/api-reference/chat/create */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/** Model families that answer on /chat/completions. Embeddings, audio, image models are hidden. */
const CHAT_MODEL = /^(gpt-|o\d|chatgpt-)/;
const NON_CHAT = /(embedding|whisper|tts|dall-e|image|audio|realtime|transcribe|moderation|search)/;

export interface OpenAIAdapterOptions {
  fetch?: FetchLike;
  onResponse?: ResponseObserver;
}

/** OpenAI's own API (paid key). Uses `max_completion_tokens`, which reasoning models require. */
export function createOpenAIAdapter(options: OpenAIAdapterOptions = {}): ProviderAdapter {
  return createOpenAIWireAdapter({
    id: "openai",
    tier: "paid",
    defaultBaseUrl: OPENAI_BASE_URL,
    maxTokensField: "max_completion_tokens",
    mapModel: (entry, provider) =>
      CHAT_MODEL.test(entry.id) && !NON_CHAT.test(entry.id) ? { id: entry.id, provider } : undefined,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.onResponse ? { onResponse: options.onResponse } : {}),
  });
}
