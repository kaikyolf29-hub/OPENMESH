import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { NormalizedChunk } from "../contracts/index.js";
import { type RouteRequest, RouterError, type RouterEvent } from "../router/index.js";

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): v is ObjectValue => !!v && typeof v === "object" && !Array.isArray(v);
const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const parse = (v: unknown): unknown => {
  if (typeof v !== "string" || v.length > 1_048_576) return;
  try {
    return JSON.parse(v);
  } catch {
    return;
  }
};

// Deliberately bounded. Never compile code, load schema URLs or run client regexps.
// A schema that needs one of them cannot be judged here: its calls go to the client, which validates its own tools.
const UNCHECKED = [
  "pattern",
  "patternProperties",
  "contains",
  "unevaluatedProperties",
  "unevaluatedItems",
  "dependentSchemas",
  "dependentRequired",
  "propertyNames",
  "$dynamicRef",
];
export function matches(value: unknown, schema: unknown) {
  let budget = 20000;
  let unchecked = false;
  function match(v: unknown, s: unknown, depth: number): boolean {
    if (--budget < 0 || depth > 48) return false;
    if (s === undefined || s === true) return true;
    if (!object(s)) return false;
    const sub = (x: unknown) => match(v, x, depth + 1);
    if (UNCHECKED.some((k) => Object.hasOwn(s, k))) unchecked = true;
    if (s.$ref !== undefined) {
      if (typeof s.$ref !== "string" || !s.$ref.startsWith("#/")) {
        unchecked = true;
        return true;
      }
      let ref = schema;
      for (const part of s.$ref.slice(2).split("/")) {
        const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
        if (!object(ref) || !Object.hasOwn(ref, key)) return false;
        ref = ref[key];
      }
      if (!sub(ref)) return false;
    }
    if (
      s.type !== undefined &&
      !(Array.isArray(s.type) ? s.type : [s.type]).some((t) =>
        t === "null"
          ? v === null
          : t === "integer"
            ? Number.isInteger(v)
            : t === "array"
              ? Array.isArray(v)
              : t === "object"
                ? object(v)
                : typeof v === t,
      )
    )
      return false;
    if (
      ("const" in s && !isDeepStrictEqual(v, s.const)) ||
      (s.enum && !array(s.enum).some((x) => isDeepStrictEqual(v, x)))
    )
      return false;
    if (
      (s.anyOf && !array(s.anyOf).some(sub)) ||
      (s.allOf && !array(s.allOf).every(sub)) ||
      (s.oneOf && array(s.oneOf).filter(sub).length !== 1) ||
      (s.not !== undefined && sub(s.not))
    )
      return false;
    if (s.if !== undefined && !sub(sub(s.if) ? s.then : s.else)) return false;
    if (
      typeof v === "number" &&
      (!Number.isFinite(v) ||
        v < Number(s.minimum) ||
        v > Number(s.maximum) ||
        v <= Number(s.exclusiveMinimum) ||
        v >= Number(s.exclusiveMaximum) ||
        (s.multipleOf !== undefined && !Number.isInteger(v / Number(s.multipleOf))))
    )
      return false;
    if (typeof v === "string" && ([...v].length < Number(s.minLength) || [...v].length > Number(s.maxLength)))
      return false;
    if (Array.isArray(v)) {
      if (v.length < Number(s.minItems) || v.length > Number(s.maxItems) || v.length > budget) return false;
      if (s.uniqueItems && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) return false;
      const prefix = array(s.prefixItems ?? s.items);
      return v.every((x, i) =>
        match(
          x,
          i < prefix.length ? prefix[i] : Array.isArray(s.items) ? s.additionalItems : s.items,
          depth + 1,
        ),
      );
    }
    if (object(v)) {
      const keys = Object.keys(v);
      if (
        keys.length < Number(s.minProperties) ||
        keys.length > Number(s.maxProperties) ||
        keys.length > budget
      )
        return false;
      if (array(s.required).some((k) => typeof k !== "string" || !Object.hasOwn(v, k))) return false;
      const properties = object(s.properties) ? s.properties : {};
      return keys.every((k) =>
        match(v[k], Object.hasOwn(properties, k) ? properties[k] : s.additionalProperties, depth + 1),
      );
    }
    return true;
  }
  try {
    return (match(value, schema, 0) || unchecked) && budget >= 0;
  } catch {
    return false;
  }
}

// Preserve each API's wire representation. Only Messages accepts an object on the wire.
export function invalidArguments(raw: unknown, format: "chat" | "messages" | "responses") {
  if (!object(raw)) return;
  // One answer per request. Ignoring "n" would look like a truncated success.
  if (format === "chat" && Number(raw.n) > 1) return "n";
  const schemas = new Map<string, unknown>();
  for (const t of array(raw.tools)) {
    if (!object(t)) continue;
    for (const item of t.type === "namespace" ? array(t.tools) : [t]) {
      if (!object(item)) continue;
      const fn = object(item.function) ? item.function : item;
      if (typeof fn.name === "string") schemas.set(fn.name, fn.parameters ?? fn.input_schema);
    }
  }
  const valid = (name: unknown, a: unknown) => object(a) && matches(a, schemas.get(String(name)));
  for (const [i, m] of array(format === "responses" ? raw.input : raw.messages).entries()) {
    if (!object(m)) continue;
    if (format === "responses" && m.type === "function_call" && !valid(m.name, parse(m.arguments)))
      return "input." + i + ".arguments";
    if (format === "chat")
      for (const [j, c] of array(m.tool_calls).entries()) {
        if (object(c) && object(c.function) && !valid(c.function.name, parse(c.function.arguments)))
          return "messages." + i + ".tool_calls." + j + ".function.arguments";
      }
    if (format === "messages")
      for (const [j, c] of array(m.content).entries()) {
        if (object(c) && c.type === "tool_use" && !valid(c.name, c.input))
          return "messages." + i + ".content." + j + ".input";
      }
  }
}

function invalid(): never {
  throw new RouterError(
    "stream_interrupted",
    "server.error.streamInterrupted",
    {},
    { lastFailure: { kind: "server", code: "invalid_provider_output" } },
  );
}

type Delta = Extract<NormalizedChunk, { type: "tool_call" }>;
export class CallLedger {
  private seen = new Map<string, number>();
  claim(scope: string, calls: string[]) {
    const now = Date.now();
    for (const [key, expiry] of this.seen) if (expiry <= now) this.seen.delete(key);
    const keys = calls.map((id) =>
      createHash("sha256")
        .update(JSON.stringify([scope, id]))
        .digest("hex"),
    );
    if (this.seen.size + keys.length > 8192 || keys.some((k) => this.seen.has(k))) invalid();
    for (const key of keys) this.seen.set(key, now + 3600_000);
  }
}

// Nothing executable is released until every call in this turn is complete.
export async function* checkedOutput(
  source: AsyncIterable<RouterEvent>,
  req: RouteRequest,
  signal: AbortSignal,
  ledger: CallLedger,
  scope: string,
): AsyncGenerator<RouterEvent> {
  const calls = new Map<number, Delta>();
  const parts: Delta[] = [];
  let length = 0,
    finished = false,
    content = "";
  const format = req.responseFormat;
  const structured = format?.type === "json_schema" && format.strict === true;
  const buffered: RouterEvent[] = [];
  for await (const event of source) {
    signal.throwIfAborted();
    if (event.type !== "chunk") {
      if (event.type === "end" && !finished && (parts.length || buffered.length)) invalid();
      yield event;
      continue;
    }
    const c = event.chunk;
    if (finished && c.type === "done") continue;
    if (finished && c.type !== "usage") invalid();
    if (c.type === "tool_call") {
      length += c.argumentsDelta.length;
      if (
        !Number.isSafeInteger(c.index) ||
        c.index < 0 ||
        c.index >= 128 ||
        parts.length >= 32768 ||
        length > 1_048_576
      )
        invalid();
      const prior = calls.get(c.index);
      if (
        prior &&
        ((prior.id && c.id && prior.id !== c.id) || (prior.name && c.name && prior.name !== c.name))
      )
        invalid();
      const next = { ...prior, ...c, argumentsDelta: (prior?.argumentsDelta ?? "") + c.argumentsDelta };
      if (prior?.id) next.id = prior.id;
      if (prior?.name) next.name = prior.name;
      calls.set(c.index, next);
      parts.push(c);
      continue;
    }
    if (c.type === "text" && structured) {
      content += c.text;
      if (content.length > 1_048_576 || buffered.length >= 32768) invalid();
      buffered.push(event);
      continue;
    }
    if (c.type === "done") {
      finished = true;
      const partial = c.finishReason === "length" || c.finishReason === "content_filter";
      if (!partial && structured && !calls.size) {
        const data = parse(content);
        if (data === undefined || !matches(data, format.schema)) invalid();
      }
      // The answer ran out of tokens in the middle of a call: the client gets "length", never half a call.
      if (partial) {
        calls.clear();
        parts.length = 0;
      }
      const ids = new Set<string>();
      for (const call of calls.values()) {
        if (!call.id?.trim() || !call.name?.trim() || ids.has(call.id) || req.toolChoice === "none")
          invalid();
        const def = req.tools?.find((t) => t.name === call.name);
        const data = parse(call.argumentsDelta);
        if ((req.tools?.length && !def) || !object(data) || !matches(data, def?.parameters)) invalid();
        if (typeof req.toolChoice === "object" && call.name !== req.toolChoice.name) invalid();
        ids.add(call.id);
      }
      signal.throwIfAborted();
      if (ids.size) ledger.claim(scope, [...ids]);
      yield* buffered;
      for (const chunk of parts) {
        signal.throwIfAborted();
        yield { type: "chunk", chunk };
      }
    }
    yield event;
  }
  if (!finished && (calls.size || buffered.length)) invalid();
}

// Only an in-process Request object can mark a checked publication boundary.
export const verifiedRequests = new WeakMap<Request, string>();
