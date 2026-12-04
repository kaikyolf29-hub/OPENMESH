import { expect, it, vi } from "vitest";
import { embeddedFetch } from "../src/sidecar-runtime.js";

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
