/**
 * Google Gemini API adapter (native REST, streamed with `alt=sse`).
 * References (checked 2026-12): https://ai.google.dev/api/generate-content ,
 * https://ai.google.dev/gemini-api/docs/function-calling ,
 * https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures ,
 * https://ai.google.dev/gemini-api/docs/thinking (thinking levels; the generateContent field is
 * `thinkingConfig.thinkingLevel` with LOW/MEDIUM/HIGH values, as typed in the official @google/genai SDK),
 * https://ai.google.dev/gemini-api/docs/document-processing (inline PDFs)
 */
import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ContentPart,
  Credential,
  Effort,
  FinishReason,
  NormalizedChatRequest,
  NormalizedChunk,
  ProviderAdapter,
  ProviderFailure,
  RealModel,
} from "../../contracts/index.js";
import { documentFallbackText, isPdf, omittedContentNote } from "../shared/content.js";
import {
  classifyCommonError,
  type FetchLike,
  httpErrorFrom,
  joinUrl,
  ProviderHttpError,
  ProviderStreamError,
  safeDetail,
} from "../shared/http.js";
import type { ResponseObserver } from "../shared/openai-wire-adapter.js";
import { LruCache } from "../shared/signature-cache.js";
import { parseSse } from "../shared/sse.js";

export const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/**
 * Value the Gemini docs allow when replaying history that has no real signature (e.g. a tool
 * call that came from another provider after a failover, or after a restart).
 */
export const GEMINI_SKIP_SIGNATURE = "skip_thought_signature_validator";

// --- wire types (subset) ---------------------------------------------------

export interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType?: string; fileUri: string };
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
}

export interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

export interface GeminiRequest {
  contents: GeminiContent[];
  systemInstruction?: { parts: { text: string }[] };
  tools?: {
    functionDeclarations: { name: string; description?: string; parametersJsonSchema?: unknown }[];
  }[];
  toolConfig?: { functionCallingConfig: { mode: "AUTO" | "ANY" | "NONE"; allowedFunctionNames?: string[] } };
  generationConfig?: {
    maxOutputTokens?: number;
    temperature?: number;
    topP?: number;
    stopSequences?: string[];
    responseMimeType?: string;
    responseJsonSchema?: unknown;
    thinkingConfig?: { includeThoughts?: boolean; thinkingLevel?: GeminiThinkingLevel };
  };
}

export interface GeminiStreamChunk {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; message?: string; status?: string };
}

export type GeminiThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";

/** Gemini 3 onward take a thinking level and cannot turn thinking off; 2.5 models use budgets. */
const THINKING_LEVEL_MODEL = /(?:^|\/)gemini-(?:[3-9]|\d{2,})/;

/**
 * The thinking level for this model and OpenMesh effort, or undefined to keep the model's default.
 * Only LOW and HIGH are used: every Gemini 3 model takes them (gemini-3-pro-preview takes no other).
 */
export function geminiThinkingLevel(model: string, effort: Effort): GeminiThinkingLevel | undefined {
  if (!THINKING_LEVEL_MODEL.test(model)) return undefined;
  if (effort === "instant") return "LOW";
  if (effort === "deep" || effort === "max") return "HIGH";
  return undefined;
}

// --- conversion --------------------------------------------------------------

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s;

class UnsupportedInputError extends Error {
  override readonly name = "UnsupportedInputError";
}

function partToGemini(part: ContentPart): GeminiPart {
  if (part.type === "text") return { text: part.text };
  if (part.type === "audio") return { inlineData: { mimeType: `audio/${part.format}`, data: part.data } };
  // The request does not say the container, which Gemini needs.
  if (part.type === "video") return { text: omittedContentNote("video") };
  if (part.type === "document") {
    return isPdf(part)
      ? { inlineData: { mimeType: part.mediaType, data: part.data } }
      : { text: documentFallbackText(part) };
  }
  const match = DATA_URL.exec(part.url);
  if (match?.[1] && match[2] !== undefined) return { inlineData: { mimeType: match[1], data: match[2] } };
  // Gemini only fetches file URIs it knows (Files API, Cloud Storage); public URLs need inlining upstream.
  throw new UnsupportedInputError("remote image URL");
}

function textOf(content: ChatMessage["content"]): string {
  if (content === null) return "";
  if (typeof content === "string") return content;
  return content
    .map((p) => (p.type === "text" ? p.text : p.type === "document" ? documentFallbackText(p) : ""))
    .join("");
}

function parseArgs(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json || "{}");
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Converts a normalized request to a Gemini `generateContent` body. */
export function toGeminiRequest(req: NormalizedChatRequest, signatures?: LruCache<string>): GeminiRequest {
  const system: string[] = [];
  const contents: GeminiContent[] = [];
  const toolNames = new Map<string, string>();

  const push = (role: GeminiContent["role"], parts: GeminiPart[]): void => {
    if (parts.length === 0) return;
    const last = contents.at(-1);
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };

  for (const message of req.messages) {
    switch (message.role) {
      case "system": {
        const text = textOf(message.content);
        if (text) system.push(text);
        break;
      }
      case "user": {
        const parts =
          message.content === null
            ? []
            : typeof message.content === "string"
              ? [{ text: message.content }]
              : message.content.map(partToGemini);
        push("user", parts);
        break;
      }
      case "assistant": {
        const parts: GeminiPart[] = [];
        const text = textOf(message.content);
        if (text) parts.push({ text });
        (message.toolCalls ?? []).forEach((call, i) => {
          toolNames.set(call.id, call.name);
          const part: GeminiPart = { functionCall: { name: call.name, args: parseArgs(call.arguments) } };
          // Only the first call of a step carries a signature; it is required on Gemini 3+.
          if (i === 0) part.thoughtSignature = signatures?.get(call.id) ?? GEMINI_SKIP_SIGNATURE;
          parts.push(part);
        });
        push("model", parts);
        break;
      }
      case "tool": {
        const id = message.toolCallId ?? "";
        const name = toolNames.get(id) ?? message.name ?? "tool";
        const raw = textOf(message.content);
        let response: Record<string, unknown>;
        try {
          const parsed: unknown = JSON.parse(raw);
          response =
            parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : { result: parsed };
        } catch {
          response = { result: raw };
        }
        push("user", [{ functionResponse: { name, response } }]);
        break;
      }
    }
  }

  const body: GeminiRequest = { contents };
  if (system.length > 0) body.systemInstruction = { parts: [{ text: system.join("\n\n") }] };
  if (req.tools?.length) {
    body.tools = [
      {
        functionDeclarations: req.tools.map((tool) => {
          const decl: { name: string; description?: string; parametersJsonSchema?: unknown } = {
            name: tool.name,
            parametersJsonSchema: tool.parameters,
          };
          if (tool.description) decl.description = tool.description;
          return decl;
        }),
      },
    ];
  }
  if (req.toolChoice !== undefined) {
    body.toolConfig = {
      functionCallingConfig:
        req.toolChoice === "auto"
          ? { mode: "AUTO" }
          : req.toolChoice === "none"
            ? { mode: "NONE" }
            : req.toolChoice === "required"
              ? { mode: "ANY" }
              : { mode: "ANY", allowedFunctionNames: [req.toolChoice.name] },
    };
  }
  const gen: NonNullable<GeminiRequest["generationConfig"]> = {};
  if (req.maxTokens !== undefined) gen.maxOutputTokens = req.maxTokens;
  if (req.temperature !== undefined) gen.temperature = req.temperature;
  if (req.topP !== undefined) gen.topP = req.topP;
  if (req.stop?.length) gen.stopSequences = req.stop;
  if (req.responseFormat?.type === "json_object") gen.responseMimeType = "application/json";
  if (req.responseFormat?.type === "json_schema") {
    gen.responseMimeType = "application/json";
    gen.responseJsonSchema = req.responseFormat.schema;
  }
  const thinking: NonNullable<typeof gen.thinkingConfig> = {};
  if (req.reasoning === true) thinking.includeThoughts = true;
  const level = req.effort ? geminiThinkingLevel(req.model, req.effort) : undefined;
  if (level) thinking.thinkingLevel = level;
  if (Object.keys(thinking).length > 0) gen.thinkingConfig = thinking;
  if (Object.keys(gen).length > 0) body.generationConfig = gen;
  return body;
}

export function finishReasonFromGemini(reason: string | undefined, hadToolCalls: boolean): FinishReason {
  if (hadToolCalls) return "tool_calls";
  switch (reason) {
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
      return "content_filter";
    default:
      return "stop";
  }
}

/** Converts Gemini stream chunks to normalized chunks, minting OpenAI-style tool call ids. */
export class GeminiStreamParser {
  private toolIndex = 0;
  private finishReason: string | undefined;
  private usage: GeminiStreamChunk["usageMetadata"];
  /** Tool call id -> thought signature, to be cached by the adapter. */
  readonly signatures = new Map<string, string>();

  constructor(private readonly newId: () => string = () => `call_${randomUUID().replace(/-/g, "")}`) {}

  push(chunk: GeminiStreamChunk): NormalizedChunk[] {
    if (chunk.error) {
      throw new ProviderHttpError(
        chunk.error.code ?? 500,
        safeDetail(JSON.stringify(chunk.error)),
        new Headers(),
        chunk.error.status,
      );
    }
    const out: NormalizedChunk[] = [];
    const candidate = chunk.candidates?.[0];
    for (const part of candidate?.content?.parts ?? []) {
      if (part.functionCall) {
        const id = part.functionCall.id ?? this.newId();
        if (part.thoughtSignature) this.signatures.set(id, part.thoughtSignature);
        out.push({
          type: "tool_call",
          index: this.toolIndex++,
          id,
          name: part.functionCall.name,
          argumentsDelta: JSON.stringify(part.functionCall.args ?? {}),
        });
      } else if (part.text) {
        out.push(part.thought ? { type: "reasoning", text: part.text } : { type: "text", text: part.text });
      }
    }
    if (candidate?.finishReason) this.finishReason = candidate.finishReason;
    if (chunk.promptFeedback?.blockReason) this.finishReason = "SAFETY";
    if (chunk.usageMetadata) this.usage = chunk.usageMetadata;
    return out;
  }

  get finished(): boolean {
    return this.finishReason !== undefined;
  }

  finish(): NormalizedChunk[] {
    if (!this.finishReason) return [];
    const out: NormalizedChunk[] = [];
    if (this.usage) {
      const usage: NormalizedChunk = {
        type: "usage",
        usage: {
          inputTokens: this.usage.promptTokenCount ?? 0,
          outputTokens: (this.usage.candidatesTokenCount ?? 0) + (this.usage.thoughtsTokenCount ?? 0),
        },
      };
      if (this.usage.cachedContentTokenCount !== undefined)
        usage.usage.cachedInputTokens = this.usage.cachedContentTokenCount;
      out.push(usage);
    }
    out.push({ type: "done", finishReason: finishReasonFromGemini(this.finishReason, this.toolIndex > 0) });
    return out;
  }
}

export interface GeminiAdapterOptions {
  fetch?: FetchLike;
  onResponse?: ResponseObserver;
  signatureCache?: LruCache<string>;
}

export function createGeminiAdapter(options: GeminiAdapterOptions = {}): ProviderAdapter {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const signatures = options.signatureCache ?? new LruCache<string>();

  const headersFor = async (cred: Credential): Promise<Record<string, string>> => {
    const key = cred.getSecret ? await cred.getSecret() : undefined;
    if (!key) throw new ProviderHttpError(401, "", new Headers(), "missing_api_key");
    return { "content-type": "application/json", "x-goog-api-key": key };
  };
  const base = (cred: Credential): string => cred.baseUrl ?? GEMINI_BASE_URL;
  const modelPath = (model: string): string => (model.startsWith("models/") ? model : `models/${model}`);

  return {
    id: "gemini",
    kind: "text",
    tier: "paid",

    async listModels(cred, signal) {
      const init: RequestInit = { headers: await headersFor(cred), redirect: "error" };
      if (signal) init.signal = signal;
      const res = await doFetch(joinUrl(base(cred), "models?pageSize=1000"), init);
      if (!res.ok) throw await httpErrorFrom(res);
      const json = (await res.json()) as {
        models?: {
          name: string;
          displayName?: string;
          inputTokenLimit?: number;
          supportedGenerationMethods?: string[];
        }[];
      };
      return (json.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent") ?? true)
        .map((m): RealModel => {
          const model: RealModel = {
            id: m.name.replace(/^models\//, ""),
            provider: "gemini",
            supportsTools: true,
          };
          if (m.displayName) model.displayName = m.displayName;
          if (m.inputTokenLimit) model.contextWindow = m.inputTokenLimit;
          return model;
        });
    },

    async *chat(req, cred, signal): AsyncGenerator<NormalizedChunk> {
      const url = joinUrl(base(cred), `${modelPath(req.model)}:streamGenerateContent?alt=sse`);
      const res = await doFetch(url, {
        method: "POST",
        headers: { ...(await headersFor(cred)), accept: "text/event-stream" },
        body: JSON.stringify(toGeminiRequest(req, signatures)),
        signal,
      });
      if (!res.ok) throw await httpErrorFrom(res);
      options.onResponse?.({ credential: cred, headers: res.headers });
      if (!res.body) throw new ProviderStreamError("empty response body");
      const parser = new GeminiStreamParser();
      for await (const event of parseSse(res.body)) {
        let chunk: GeminiStreamChunk;
        try {
          chunk = JSON.parse(event.data) as GeminiStreamChunk;
        } catch {
          throw new ProviderStreamError("invalid JSON in stream");
        }
        for (const piece of parser.push(chunk)) yield piece;
      }
      if (!parser.finished) throw new ProviderStreamError("stream ended without a finish reason");
      for (const [id, signature] of parser.signatures) signatures.set(id, signature);
      for (const piece of parser.finish()) yield piece;
    },

    classifyError(err): ProviderFailure {
      if (err instanceof UnsupportedInputError)
        return { kind: "bad_request", code: "unsupported_input", detail: err.message };
      const failure = classifyCommonError(err);
      // Gemini reports exhausted free-tier/billing quota as 429 RESOURCE_EXHAUSTED; a bad key is 400 API_KEY_INVALID.
      if (failure.httpStatus === 400 && /API_KEY_INVALID|API key not valid/i.test(failure.detail ?? "")) {
        return { ...failure, kind: "auth" };
      }
      return failure;
    },
  };
}
