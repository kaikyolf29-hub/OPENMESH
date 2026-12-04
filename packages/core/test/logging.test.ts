import { afterEach, describe, expect, it } from "vitest";
import {
  clearRegisteredSecrets,
  createLogger,
  isSecretFieldName,
  REDACTED,
  redact,
  registerSecret,
} from "../src/logging/index.js";
import { createOpenAIAdapter } from "../src/providers/openai/index.js";
import {
  classifyCommonError,
  httpErrorFrom,
  ProviderHttpError,
  safeDetail,
} from "../src/providers/shared/http.js";

const KEYS = [
  "sk-proj-AbCdEf0123456789xyzXYZ",
  "sk-ant-api03-AAAABBBBCCCCDDDDEEEE",
  "gsk_0123456789abcdefABCDEF",
  "nvapi-0123456789abcdefABCDEF",
  "AIzaSyA0123456789abcdefghijklmnopq",
  "ghp_0123456789abcdefABCDEF",
];

function capture() {
  const lines: string[] = [];
  return { lines, sink: (l: string) => lines.push(l) };
}

afterEach(() => clearRegisteredSecrets());

describe("secret redaction", () => {
  it("redacts secret-named fields at any depth, keeping counters like inputTokens", () => {
    const out = redact({
      headers: { Authorization: "Bearer abc", "x-api-key": "k", "content-type": "application/json" },
      nested: [{ apiKey: "v", accessToken: "t", client_secret: "s", password: "p" }],
      usage: { inputTokens: 3, outputTokens: 4, max_tokens: 10 },
      apiKeyEnv: "GROQ_API_KEY",
      reasonKey: "budget.blocked",
    }) as Record<string, unknown>;
    expect(out).toEqual({
      headers: { Authorization: REDACTED, "x-api-key": REDACTED, "content-type": "application/json" },
      nested: [{ apiKey: REDACTED, accessToken: REDACTED, client_secret: REDACTED, password: REDACTED }],
      usage: { inputTokens: 3, outputTokens: 4, max_tokens: 10 },
      apiKeyEnv: "GROQ_API_KEY",
      reasonKey: "budget.blocked",
    });
  });

  it.each(KEYS)("scrubs key-shaped text %s from free strings", (key) => {
    const text = redact(`request failed with key ${key} for user`) as string;
    expect(text).not.toContain(key);
    expect(text).toContain("request failed");
  });

  it("scrubs registered secrets that do not look like keys", () => {
    registerSecret("plain-looking-value-42");
    expect(redact("upstream said plain-looking-value-42 is invalid")).toBe(
      `upstream said ${REDACTED} is invalid`,
    );
  });

  it("knows which field names are secret", () => {
    for (const name of [
      "Authorization",
      "x-api-key",
      "apiKey",
      "api_key",
      "secretKey",
      "refresh_token",
      "Cookie",
    ]) {
      expect(isSecretFieldName(name)).toBe(true);
    }
    for (const name of ["inputTokens", "max_tokens", "model", "nameKey", "apiKeyEnv", "provider"]) {
      expect(isSecretFieldName(name)).toBe(false);
    }
  });
});

describe("logger", () => {
  it("never writes a key, in json or pretty format, even inside errors", () => {
    for (const format of ["json", "pretty"] as const) {
      const { lines, sink } = capture();
      const logger = createLogger({ level: "debug", format, sink });
      registerSecret("my-registered-secret");
      logger.error(`call failed: Bearer ${KEYS[0]}`, {
        headers: new Headers({ authorization: `Bearer ${KEYS[1]}`, "x-api-key": KEYS[2] as string }),
        err: new Error(`401 for key ${KEYS[3]} and my-registered-secret`),
        url: `https://example.com/v1?key=${KEYS[4]}`,
      });
      logger.child({ token: KEYS[5] }).info("child");
      const output = lines.join("\n");
      for (const key of [...KEYS, "my-registered-secret"]) expect(output).not.toContain(key);
      expect(output).toContain("call failed");
    }
  });

  it("filters by level", () => {
    const { lines, sink } = capture();
    const logger = createLogger({ level: "warn", format: "json", sink });
    logger.info("hidden");
    logger.warn("shown");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ level: "warn", msg: "shown" });
  });

  it("redacts provider error bodies that are forwarded", async () => {
    const res = new Response(
      JSON.stringify({
        error: { message: `Incorrect API key provided: ${KEYS[0]}`, code: "invalid_api_key" },
      }),
      {
        status: 401,
      },
    );
    const err = await httpErrorFrom(res);
    expect(err).toBeInstanceOf(ProviderHttpError);
    expect(err.body).not.toContain(KEYS[0]);
    const failure = classifyCommonError(err);
    expect(failure.kind).toBe("auth");
    expect(JSON.stringify(failure)).not.toContain(KEYS[0]);
  });

  it("redacts a registered key echoed in an in-stream provider error", async () => {
    const secret = "custompro0123456789abcdefghij";
    registerSecret(secret);
    const error = { message: `${"x".repeat(470)}${secret}`, code: "server_error" };
    const adapter = createOpenAIAdapter({
      fetch: async () =>
        new Response(`data: ${JSON.stringify({ error })}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
    });
    const err = await (async () => {
      try {
        for await (const _ of adapter.chat(
          { model: "m", messages: [] },
          { id: "c", provider: "openai", tier: "paid", getSecret: async () => "k" },
          new AbortController().signal,
        )) {
          // drain
        }
      } catch (e) {
        return e as ProviderHttpError;
      }
      throw new Error("expected failure");
    })();
    expect(err.body).not.toContain(secret.slice(0, 10));
    expect(JSON.stringify(adapter.classifyError(err))).not.toContain(secret.slice(0, 10));
  });

  it("redacts a registered key that crosses the detail length limit", () => {
    const secret = "custompro0123456789abcdefghij";
    registerSecret(secret);
    const detail = safeDetail(`${"x".repeat(490)}${secret} trailing text`);
    expect(detail).not.toContain(secret.slice(0, 10));
    expect(detail).toContain(REDACTED.slice(0, 5));
  });
});
