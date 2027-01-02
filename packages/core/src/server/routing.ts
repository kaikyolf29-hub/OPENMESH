/**
 * Pieces shared by the OpenAI-compatible and Anthropic-compatible endpoints: auth, model name
 * resolution (virtual ids and aliases) and starting a routed request.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import type { ClientKind, Effort, ProviderFailure, VirtualModelId } from "../contracts/index.js";
import type { RouteInput, Router, RouterEvent } from "../router/index.js";
import { parseModelId } from "../virtual-models/index.js";
import { routeWithTools, toolScopes } from "./model-tools.js";
import { CallLedger, checkedOutput, verifiedRequests } from "./tool-contract.js";

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * True when the client sent the expected key as `Authorization: Bearer <key>` (OpenAI SDKs,
 * `ANTHROPIC_AUTH_TOKEN`) or as `x-api-key: <key>` (Anthropic SDKs, `ANTHROPIC_API_KEY`). Either
 * header may match: Claude Code can send both, one of them holding a claude.ai login token.
 */
export function hasValidKey(c: Context, expected: string): boolean {
  const bearer = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const apiKey = (c.req.header("x-api-key") ?? "").trim();
  return [bearer, apiKey].some((key) => key !== "" && safeEqual(key, expected));
}

/**
 * Wording providers use when the input does not fit the model's context window: Anthropic
 * ("prompt is too long"), OpenAI and Groq (`context_length_exceeded`), Gemini ("exceeds the
 * maximum number of tokens"), and common OpenAI-compatible servers.
 */
const PROMPT_TOO_LONG =
  /prompt is too long|context[ _-]?length|maximum context|context window|exceeds the maximum number of tokens|too many tokens|reduce the length of the messages/i;

/** Whether a provider rejected the request because the conversation does not fit its context. */
export function isPromptTooLong(failure: ProviderFailure | undefined): boolean {
  if (!failure) return false;
  if (failure.code === "context_length_exceeded" || failure.httpStatus === 413) return true;
  return PROMPT_TOO_LONG.test(failure.detail ?? "");
}

/** `*` matches any run of characters; everything else is literal. Case-insensitive. */
export function aliasMatches(pattern: string, name: string): boolean {
  const body = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}$`, "i").test(name);
}

export interface RequestedModel {
  id: VirtualModelId;
  effort?: Effort;
  /** The name the response reports: what the client sent, or the virtual id an alias led to. */
  responseName: string;
}

/**
 * Resolves the `model` field of a request: a virtual id (optionally `:effort`) or, failing that,
 * the first alias in `server.modelAliases` whose pattern matches.
 */
export function resolveRequestedModel(
  raw: string,
  aliases: Readonly<Record<string, string>>,
  boundModel?: string,
): RequestedModel | undefined {
  if (boundModel !== undefined) return raw === boundModel ? { id: "mesh-go", responseName: raw } : undefined;
  const direct = parseModelId(raw);
  // A legacy id answers with the current name, like an alias does.
  if (direct) return { ...direct, responseName: direct.effort ? `${direct.id}:${direct.effort}` : direct.id };
  const name = raw.trim();
  for (const [pattern, target] of Object.entries(aliases)) {
    if (!aliasMatches(pattern, name)) continue;
    const resolved = parseModelId(target);
    // The config schema already rejects bad targets; this only guards hand-built configs.
    return resolved ? { ...resolved, responseName: resolved.id } : undefined;
  }
  return undefined;
}

export function clientKind(c: Context): ClientKind {
  const header = c.req.header("x-openmesh-client");
  return header === "cli" ? "cli" : header === "app" ? "app" : "api";
}

type StartEvent = Extract<RouterEvent, { type: "start" }>;

export interface StartedRoute {
  /** The remaining events, after `start`. */
  events: AsyncGenerator<RouterEvent>;
  start: StartEvent | undefined;
  requestId: string;
  abort: AbortController;
  /** Stops following the client connection. Call once the response is finished. */
  release: () => void;
}

/**
 * Starts routing and waits for the first event, so the response headers can name the real model
 * (docs/SPEC.md section 8). A RouterError thrown before the first token propagates to the caller.
 */
const calls = new CallLedger();
export async function beginRoute(
  router: Router,
  c: Context,
  input: Omit<RouteInput, "signal" | "client">,
): Promise<StartedRoute> {
  const abort = new AbortController();
  const clientSignal = c.req.raw.signal;
  const onAbort = (): void => abort.abort(clientSignal.reason);
  if (clientSignal.aborted) abort.abort(clientSignal.reason);
  else clientSignal.addEventListener("abort", onAbort, { once: true });
  const release = (): void => clientSignal.removeEventListener("abort", onAbort);

  const routed = routeWithTools(
    router,
    { ...input, client: clientKind(c), signal: abort.signal },
    toolScopes.get(c.req.raw),
  );
  let first: IteratorResult<RouterEvent>;
  try {
    first = await routed.next();
  } catch (err) {
    release();
    throw err;
  }
  const start = !first.done && first.value.type === "start" ? first.value : undefined;
  // The router always opens with `start`; anything else is replayed so no event is lost.
  const replay = !first.done && !start ? first.value : undefined;
  const events = replay
    ? (async function* () {
        yield replay;
        yield* routed;
      })()
    : routed;
  const requestId = start?.requestId ?? crypto.randomUUID();
  const identity = c.req.header("idempotency-key") ?? c.req.header("x-request-id") ?? requestId;
  const scope =
    verifiedRequests.get(c.req.raw) ??
    JSON.stringify([
      createHash("sha256")
        .update(c.req.header("authorization") ?? c.req.header("x-api-key") ?? "")
        .digest("hex"),
      c.req.header("x-session-id"),
      identity,
    ]);
  return {
    events: checkedOutput(events, input.request, abort.signal, calls, scope),
    start,
    requestId,
    abort,
    release,
  };
}
