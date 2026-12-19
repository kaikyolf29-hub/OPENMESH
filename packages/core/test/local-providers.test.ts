import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { configSchema, toCredential } from "../src/config/index.js";
import type { Credential, NormalizedChunk } from "../src/contracts/index.js";
import { discoverIgnisPort, IGNIS_DEFAULT_PORT, IgnisAdapter } from "../src/providers/ignis/index.js";
import { OllamaAdapter } from "../src/providers/ollama/index.js";
import { createAdapters } from "../src/providers/registry.js";
import { providerServer } from "./provider-server.js";

const ignisCredential: Credential = { id: "ignis", provider: "ignis", tier: "local" };

async function collect(chunks: AsyncIterable<NormalizedChunk>) {
  const result: NormalizedChunk[] = [];
  for await (const chunk of chunks) result.push(chunk);
  return result;
}

describe("Ignis API v1", () => {
  it("looks up Windows, Linux and Flatpak configuration and falls back on invalid files", async () => {
    const home = await mkdtemp(join(tmpdir(), "openmesh-ignis-"));
    const flatpak = join(
      home,
      ".var",
      "app",
      "io.github.kaikydev1jpg.Ignis",
      "config",
      "ignis",
      "config.json",
    );
    const linux = join(home, ".config", "ignis", "config.json");
    const appData = join(home, "app-data");
    const windows = join(appData, "ignis", "config.json");
    try {
      for (const file of [flatpak, linux, windows]) await mkdir(dirname(file), { recursive: true });
      await writeFile(flatpak, '{"porta":12470}');
      await writeFile(linux, '{"porta":99999}');
      expect(await discoverIgnisPort({ platform: "linux", home, env: {} })).toBe(12470);
      await writeFile(linux, '{"porta":12471}');
      expect(await discoverIgnisPort({ platform: "linux", home, env: {} })).toBe(12471);
      await writeFile(windows, '\uFEFF{"porta":12472}');
      const windowsLocation = { platform: "win32" as const, home, env: { APPDATA: appData } };
      expect(await discoverIgnisPort(windowsLocation)).toBe(12472);
      await writeFile(windows, "{");
      expect(await discoverIgnisPort(windowsLocation)).toBe(IGNIS_DEFAULT_PORT);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("checks compatibility, filters the catalog and prefers hot context for chat", async () => {
    let version = 2;
    let chatRequests = 0;
    let wire: unknown;
    const server = await providerServer(async (request, response) => {
      expect(request.headers.authorization).toBeUndefined();
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/motor/versao") {
        response.end(JSON.stringify({ nome: "Ignis", api: version }));
      } else if (request.url === "/v1/models") {
        response.end(
          JSON.stringify({
            data: [
              { id: "cold", ignis: { contexto_max: 16_384, carregado: false } },
              {
                id: "warm",
                ignis: { nome: "Hot", contexto_max: 8192, contexto_carregado: 64, carregado: true },
              },
              { id: "embed", ignis: { embeddings: true } },
              { id: "voice", ignis: { tipo: "voz" } },
              { id: "transcribe", ignis: { tipo: "transcricao" } },
              { id: "image", ignis: { tipo: "imagem" } },
            ],
          }),
        );
      } else {
        chatRequests++;
        request.setEncoding("utf8");
        let body = "";
        for await (const part of request) body += part;
        wire = JSON.parse(body);
        response.setHeader("Content-Type", "text/event-stream");
        response.end(
          'data: {"choices":[{"delta":{"reasoning_content":"thinking","content":"answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        );
      }
    });
    try {
      const adapter = new IgnisAdapter();
      const cred = { ...ignisCredential, baseUrl: server.origin, getSecret: async () => "unused-key" };
      expect(await adapter.health(cred)).toEqual({ ok: false, detail: "ignis_incompatible_api" });
      version = 1;
      expect(await adapter.health(cred)).toEqual({ ok: true });
      const models = await adapter.listModels(cred);
      expect(models.map(({ id, contextWindow }) => [id, contextWindow])).toEqual([
        ["warm", 64],
        ["cold", 16_384],
      ]);
      expect(models[0]?.meta).toMatchObject({ loaded: true, loadedContext: 64, contexto_max: 8192 });
      const signal = new AbortController().signal;
      await expect(
        collect(
          adapter.chat(
            {
              model: "default",
              messages: [{ role: "user", content: "x".repeat(512) }],
            },
            cred,
            signal,
          ),
        ),
      ).rejects.toMatchObject({ failure: { kind: "bad_request", code: "context_length_exceeded" } });
      expect(chatRequests).toBe(0);
      expect(
        await collect(
          adapter.chat(
            {
              model: "default",
              messages: [{ role: "assistant", content: "prior", reasoning: "prior reasoning" }],
              effort: "instant",
              extra: { chat_template_kwargs: { keep: true } },
            },
            cred,
            signal,
          ),
        ),
      ).toEqual([
        { type: "reasoning", text: "thinking" },
        { type: "text", text: "answer" },
        { type: "done", finishReason: "stop" },
      ]);
      expect(wire).toMatchObject({
        model: "warm",
        stream_options: { include_usage: true },
        messages: [{ role: "assistant", content: "prior", reasoning_content: "prior reasoning" }],
        chat_template_kwargs: { keep: true, enable_thinking: false },
      });
      expect(wire).not.toHaveProperty("effort");
    } finally {
      await server.close();
    }
  });

  it.each([
    [409, "ocupado", "busy"],
    [502, "motor_sem_resposta", "server"],
    [503, "ignis_pausado", "unavailable"],
    [503, "sem_motor", "unavailable"],
    [503, "sem_modelo", "unavailable"],
    [404, "model_not_found", "bad_request"],
    [499, "parado", "cancelled"],
  ])("classifies %i %s", async (status, code, kind) => {
    const server = await providerServer((request, response) => {
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/v1/models") response.end('{"data":[]}');
      else {
        response.statusCode = status;
        response.end(JSON.stringify({ error: { code, message: "upstream error" } }));
      }
    });
    try {
      const adapter = new IgnisAdapter();
      const cred = { ...ignisCredential, baseUrl: `${server.origin}/v1/` };
      await expect(
        collect(adapter.chat({ model: "example", messages: [] }, cred, new AbortController().signal)),
      ).rejects.toMatchObject({ failure: { kind, code, httpStatus: status } });
    } finally {
      await server.close();
    }
  });

  it("resolves an unloaded default to the model selected in Ignis", async () => {
    const adapter = new IgnisAdapter({
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/motor/config") return Response.json({ modelo_padrao: "selected" });
        return Response.json({ data: [{ id: "first" }, { id: "selected" }] });
      },
    });
    expect(await adapter.resolvePreferredModel(ignisCredential)).toMatchObject({ id: "selected" });
  });

  it("cancels the Ignis connection when the caller aborts", async () => {
    let notifyClose = () => {};
    const closed = new Promise<void>((resolve) => {
      notifyClose = resolve;
    });
    const server = await providerServer((request, response) => {
      if (request.url === "/v1/models") {
        response.setHeader("Content-Type", "application/json");
        response.end('{"data":[]}');
      } else {
        response.on("close", notifyClose);
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
      }
    });
    const controller = new AbortController();
    try {
      const adapter = new IgnisAdapter();
      const cred = { ...ignisCredential, baseUrl: server.origin };
      const chunks = adapter.chat({ model: "default", messages: [] }, cred, controller.signal);
      expect(await chunks.next()).toMatchObject({ value: { text: "first" } });
      controller.abort("caller stopped the request");
      await expect(chunks.next()).rejects.toMatchObject({ failure: { kind: "cancelled" } });
      await closed;
    } finally {
      await server.close();
    }
  });
});

describe("Providers from config", () => {
  it("uses the existing config schema and a lazy environment secret for any compatible endpoint", async () => {
    const server = await providerServer((request, response) => {
      expect(request.url).toBe("/proxy/openai/models");
      expect(request.headers.authorization).toBe("Bearer test-custom");
      response.setHeader("Content-Type", "application/json");
      response.end('{"data":[{"id":"example"}]}');
    });
    try {
      const config = configSchema.parse({
        credentials: [
          {
            id: "proxy",
            provider: "openai-compatible",
            tier: "free",
            baseUrl: `${server.origin}/proxy/openai`,
            apiKeyEnv: "MY_PROXY_KEY",
          },
        ],
        profiles: { "mesh-go": { candidates: [{ credential: "proxy", model: "example" }] } },
      });
      const candidate = config.profiles["mesh-go"]?.candidates[0];
      const source = config.credentials.find(({ id }) => id === candidate?.credential);
      expect(source).toBeDefined();
      if (!source) throw new Error("Missing configured credential");
      const credential = toCredential(source, { MY_PROXY_KEY: "test-custom" });
      const adapter = createAdapters().get(credential.provider);
      expect(adapter?.id).toBe("openai-compatible");
      expect(await adapter?.listModels(credential)).toEqual([
        { id: "example", provider: "openai-compatible" },
      ]);
    } finally {
      await server.close();
    }
  });

  it("uses the Ollama OpenAI API with no token and a local health probe", async () => {
    const server = await providerServer((request, response) => {
      expect(request.headers.authorization).toBeUndefined();
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/api/version") response.end('{"version":"0.18.0"}');
      else if (request.url === "/v1/models") response.end('{"data":[{"id":"qwen:small"}]}');
      else response.end('{"choices":[{"message":{"content":"ready"},"finish_reason":"stop"}]}');
    });
    try {
      const credential: Credential = {
        id: "ollama",
        provider: "ollama",
        tier: "local",
        baseUrl: server.origin,
      };
      const adapter = createAdapters().get(credential.provider);
      expect(adapter).toBeInstanceOf(OllamaAdapter);
      if (!adapter) throw new Error("Missing Ollama adapter");
      expect(await adapter.health?.(credential)).toEqual({ ok: true });
      expect(await adapter.listModels(credential)).toEqual([{ id: "qwen:small", provider: "ollama" }]);
      expect(
        await collect(
          adapter.chat({ model: "qwen:small", messages: [] }, credential, new AbortController().signal),
        ),
      ).toEqual([
        { type: "text", text: "ready" },
        { type: "done", finishReason: "stop" },
      ]);
    } finally {
      await server.close();
    }
  });
});
