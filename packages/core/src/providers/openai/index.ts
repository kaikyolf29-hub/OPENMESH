import type { Effort, ProviderAdapter } from "../../contracts/index.js";
import type { FetchLike } from "../shared/http.js";
import { createOpenAIWireAdapter, type ResponseObserver } from "../shared/openai-wire-adapter.js";

/** https://platform.openai.com/docs/api-reference/chat/create */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/** Model families that answer on /chat/completions. Embeddings, audio, image models are hidden. */
const CHAT_MODEL = /^(gpt-|o\d|chatgpt-)/;
const NON_CHAT = /(embedding|whisper|tts|dall-e|image|audio|realtime|transcribe|moderation|search)/;

/**
 * Models that take `reasoning_effort` (o-series and GPT-5 onward). The values each model accepts
 * differ (some reject `none` or `xhigh`), so only low/medium/high are sent, which all of them take.
 * o1-mini/o1-preview and the `-chat` variants have no such control.
 * https://developers.openai.com/api/docs/guides/reasoning
 */
const REASONING_MODEL = /^(?:o\d|gpt-(?:[5-9]|\d{2,}))/;
const NO_REASONING_EFFORT = /^o1-(?:mini|preview)|-chat/;

const OPENAI_REASONING_EFFORT: Readonly<Record<Effort, string>> = {
  instant: "low",
  balanced: "medium",
  deep: "high",
  max: "high",
};

export function openAIReasoningEffort(model: string, effort: Effort): string | undefined {
  if (!REASONING_MODEL.test(model) || NO_REASONING_EFFORT.test(model)) return undefined;
  return OPENAI_REASONING_EFFORT[effort];
}

/**
 * Models that read PDFs: OpenAI parses PDF pages as images, so only vision models take `file`
 * parts. Text-only models (gpt-3.5, the original gpt-4, o1-mini/o1-preview, o3-mini) get the note.
 * https://developers.openai.com/api/docs/guides/file-inputs
 */
const PDF_MODEL =
  /^(?:chatgpt-4o|gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-turbo(?!-preview)|gpt-(?:[5-9]|\d{2,})|o1(?!-mini|-preview)|o3(?!-mini)|o[4-9])/;

export function openAIReadsPdf(model: string): boolean {
  return PDF_MODEL.test(model);
}

export interface OpenAIAdapterOptions {
  fetch?: FetchLike;
  onResponse?: ResponseObserver;
}

/**
 * OpenAI's own API (paid key). Uses `max_completion_tokens`, which reasoning models require, sends
 * the effort as `reasoning_effort` and PDFs as `file` parts to models that read them.
 */
export function createOpenAIAdapter(options: OpenAIAdapterOptions = {}): ProviderAdapter {
  return createOpenAIWireAdapter({
    id: "openai",
    tier: "paid",
    defaultBaseUrl: OPENAI_BASE_URL,
    maxTokensField: "max_completion_tokens",
    documents: openAIReadsPdf,
    reasoningEffort: openAIReasoningEffort,
    mapModel: (entry, provider) =>
      CHAT_MODEL.test(entry.id) && !NON_CHAT.test(entry.id) ? { id: entry.id, provider } : undefined,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.onResponse ? { onResponse: options.onResponse } : {}),
  });
}
