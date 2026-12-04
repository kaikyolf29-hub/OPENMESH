import { expect, it } from "vitest";
import type { Credential, NormalizedChunk } from "../src/contracts/index.js";
import {
  ADDITIONAL_FREE_PRESETS,
  type AdditionalFreePreset,
  createAdditionalFreeProvider,
} from "../src/providers/additional-free.js";
import { providerServer } from "./provider-server.js";

const ids = Object.keys(ADDITIONAL_FREE_PRESETS) as AdditionalFreePreset[];
const cloudflare = "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1";

it.each(ids)("routes %s through its upstream contract", async (id) => {
  const preset = ADDITIONAL_FREE_PRESETS[id];
  const model = preset.suggestedModels[preset.suggestedModels.length - 1] as string;
  const credential: Credential = {
    id,
    provider: id,
    tier: "free",
    baseUrl: id === "cloudflare-workers-ai" ? cloudflare : "https://ignored.invalid",
    getSecret: async () => "fixture-key",
  };
  let body: unknown;
  let headers: string | undefined;
  const server = await providerServer(async (request, response) => {
    headers = request.headers.authorization;
    if (request.method === "GET") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ data: [{ id: model }, { id: "paid/model" }] }));
      return;
    }
    request.setEncoding("utf8");
    let raw = "";
    for await (const part of request) raw += part;
    body = JSON.parse(raw);
    response.writeHead(200, { "Content-Type": "text/event-stream", "X-RateLimit-Remaining-Requests": "14" });
    response.end('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  try {
    let remaining: number | undefined;
    const allowedOrigin = "baseUrl" in preset ? preset.baseUrl : cloudflare;
    const paths: string[] = [];
    const adapter = createAdditionalFreeProvider(id, {
      fetch: (input, options) => {
        const url = new URL(String(input));
        expect(url.origin).toBe(new URL(allowedOrigin).origin);
        expect(options?.redirect).toBe("error");
        paths.push(url.pathname);
        return fetch(server.origin + url.pathname, options);
      },
      onResponse: ({ headers }) => {
        remaining = adapter.readQuota?.(headers)?.requestsRemaining;
      },
    });
    const models = await adapter.listModels(credential);
    expect(models.map((item) => item.id)).toContain(model);
    expect(models.map((item) => item.id)).not.toContain("paid/model");
    const signal = AbortSignal.timeout(2000);
    const messages = [
      {
        role: "user" as const,
        content: [
          {
            type: "document" as const,
            mediaType: "application/pdf",
            data: "Zml4dHVyZQ==",
            name: "sample.pdf",
            text: "Fixture",
          },
        ],
      },
    ];
    const chunks: NormalizedChunk[] = [];
    for await (const piece of adapter.chat({ model, effort: "instant", messages }, credential, signal))
      chunks.push(piece);
    expect(chunks).toContainEqual({ type: "text", text: "OK" });
    expect(remaining).toBe(14);
    expect(headers).toBe("Bearer fixture-key");
    expect(paths.at(-1)).toBe(`${new URL(allowedOrigin).pathname}/chat/completions`);
    expect(body).toMatchObject({ stream: true, model });
    if (id === "openrouter-free") {
      expect(body).toMatchObject({
        reasoning: { enabled: false },
        plugins: [{ id: "file-parser", pdf: { engine: "pdf-text" } }],
        messages: [{ content: [{ type: "file" }] }],
      });
    } else {
      expect(body).toMatchObject({ messages: [{ content: [{ type: "text" }] }] });
    }
    if (id === "zai-flash") expect(body).toMatchObject({ thinking: { type: "disabled" } });
    const rejected = adapter
      .chat({ model: "paid/model", messages }, credential, signal)
      [Symbol.asyncIterator]();
    await expect(rejected.next()).rejects.toMatchObject({ code: "model_outside_free_preset" });
  } finally {
    await server.close();
  }
});
