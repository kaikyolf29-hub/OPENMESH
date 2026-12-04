import { expect, it, vi } from "vitest";
import { embeddedFetch, startDesktopCore } from "../src/sidecar-runtime.js";

it("sends the embedded token only to the assigned Ignis origin, with redirects disabled", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  const fetchWithIgnis = embeddedFetch({ origin: "http://127.0.0.1:43521", token: "fixture" }, fetcher);
  await fetchWithIgnis(new URL("http://127.0.0.1:43521/motor/versao"), { headers: { accept: "json" } });
  const headers = fetcher.mock.calls[0]?.[1]?.headers;
  expect(new Headers(headers).get("authorization")).toBe("Bearer fixture");
  expect(new Headers(headers).get("accept")).toBe("json");
  expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("error");

  for (const url of ["http://127.0.0.1:43522", "https://example.com"]) await fetchWithIgnis(url);
  expect(fetcher.mock.calls.slice(1).map(([, options]) => options)).toEqual([undefined, undefined]);
});

it("fails closed for paid routing until the spending-cap implementation is connected", async () => {
  const server = await startDesktopCore(
    {
      config: {
        server: { apiKeyEnv: "TEST_LOCAL", port: 0 },
        credentials: [
          { id: "paid", provider: "openai-compatible", tier: "paid", baseUrl: "http://127.0.0.1:1/v1" },
        ],
        profiles: {
          "titan-t1-ultra": { mode: "direct", lockedModel: { credential: "paid", model: "any-model" } },
        },
      },
      env: { TEST_LOCAL: "local-auth-fixture" },
    },
    () => {},
  );

  try {
    const response = await fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer local-auth-fixture" },
      body: JSON.stringify({ model: "titan-t1-ultra", messages: [{ role: "user", content: "Hi" }] }),
    });
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: { code: "budget_blocked" } });
  } finally {
    await server.close();
  }
});
