import { describe, expect, it } from "vitest";
import type { Credential, NormalizedChunk } from "../src/contracts/index.js";
import { DATA_POLICIES, providerCatalog } from "../src/providers/catalog.js";
import { createPaidProvider, PAID_PROVIDER_PRESETS, type PaidProviderPreset } from "../src/providers/paid.js";
import { createAdapters } from "../src/providers/registry.js";
import { buildCandidates } from "../src/router/index.js";
import { makeConfig } from "./helpers.js";
import { providerServer } from "./provider-server.js";

const ids = Object.keys(PAID_PROVIDER_PRESETS) as PaidProviderPreset[];

describe("paid presets", () => {
  it.each(ids)("%s streams through its documented endpoint and reports quota", async (id) => {
    const preset = PAID_PROVIDER_PRESETS[id];
    const model = preset.suggestedModels[0];
    let body: { model?: string; stream?: boolean } = {};
    let auth: string | undefined;
    let path = "";
    const server = await providerServer(async (request, response) => {
      auth = request.headers.authorization;
      path = request.url ?? "";
      request.setEncoding("utf8");
      let raw = "";
      for await (const part of request) raw += part;
      body = JSON.parse(raw);
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "x-ratelimit-limit-requests": "60",
        "x-ratelimit-remaining-requests": "59",
      });
      response.end(
        'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
      );
    });
    try {
      let remaining: number | undefined;
      const adapter = createPaidProvider(id, {
        fetch: (input, init) => {
          const url = new URL(String(input));
          expect(`${url.origin}${url.pathname}`).toBe(`${preset.baseUrl}/chat/completions`);
          return fetch(server.origin + url.pathname, init);
        },
        onResponse: ({ headers }) => {
          remaining = adapter.readQuota?.(headers)?.requestsRemaining;
        },
      });
      expect(adapter.tier).toBe("paid");
      const credential: Credential = { id, provider: id, tier: "paid", getSecret: async () => "fixture-key" };
      const chunks: NormalizedChunk[] = [];
      for await (const chunk of adapter.chat(
        { model, messages: [{ role: "user", content: "hi" }] },
        credential,
        AbortSignal.timeout(2000),
      ))
        chunks.push(chunk);
      expect(chunks).toContainEqual({ type: "text", text: "OK" });
      expect(body).toMatchObject({ model, stream: true });
      expect(auth).toBe("Bearer fixture-key");
      expect(path).toMatch(/\/chat\/completions$/);
      expect(remaining).toBe(59);
    } finally {
      await server.close();
    }
  });

  it("registers every paid preset as an adapter", () => {
    const adapters = createAdapters();
    for (const id of ids) expect(adapters.get(id)?.tier).toBe("paid");
  });
});

describe("data policy", () => {
  it("covers every preset in the catalog except generic and local adapters, with https terms", () => {
    for (const entry of providerCatalog()) {
      if (entry.tier === "local" || entry.id === "openai-compatible") {
        expect(entry.dataPolicy).toBeUndefined();
        continue;
      }
      expect(entry.dataPolicy, entry.id).toBeDefined();
      expect(entry.dataPolicy?.termsUrl).toMatch(/^https:\/\//);
    }
  });

  const credentials = [
    ...Object.keys(DATA_POLICIES).map((provider) => ({
      id: provider,
      provider,
      tier: (provider in PAID_PROVIDER_PRESETS || ["openai", "anthropic", "gemini"].includes(provider)
        ? "paid"
        : "free") as "paid" | "free",
    })),
    {
      id: "custom",
      provider: "openai-compatible",
      tier: "paid" as const,
      baseUrl: "https://llm.example.com/v1",
    },
    { id: "local", provider: "ignis", tier: "local" as const },
  ];
  const candidates = credentials.map((c) => ({ credential: c.id, model: "m" }));

  it.each(credentials)("privacy.noTraining keeps $id only if it does not train", (cred) => {
    const config = makeConfig({
      privacy: { noTraining: true },
      credentials,
      profiles: { "mesh-pro": { candidates } },
    });
    const planned = buildCandidates(config, { virtualModel: "mesh-pro", effort: "balanced", intent: "chat" });
    const kept = planned.some((c) => c.credentialId === cred.id);
    const expected = cred.tier === "local" || DATA_POLICIES[cred.provider]?.training === "no";
    expect(kept).toBe(expected);
  });

  it("lets a credential's own policy override the preset's", () => {
    const config = makeConfig({
      privacy: { noTraining: true },
      credentials: [
        { id: "or", provider: "openrouter", tier: "paid" },
        {
          id: "or-zdr",
          provider: "openrouter",
          tier: "paid",
          dataPolicy: { training: "no", termsUrl: "https://openrouter.ai/settings/privacy" },
        },
      ],
      profiles: {
        "mesh-pro": {
          candidates: [
            { credential: "or", model: "a" },
            { credential: "or-zdr", model: "b" },
          ],
        },
      },
    });
    const planned = buildCandidates(config, { virtualModel: "mesh-pro", effort: "balanced", intent: "chat" });
    expect(planned.map((c) => c.credentialId)).toEqual(["or-zdr"]);
  });

  it("changes nothing while the switch is off", () => {
    const config = makeConfig({ credentials, profiles: { "mesh-pro": { candidates } } });
    const planned = buildCandidates(config, { virtualModel: "mesh-pro", effort: "balanced", intent: "chat" });
    expect(planned).toHaveLength(credentials.length);
  });
});
