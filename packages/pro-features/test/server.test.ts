import { silentLogger, startServer } from "@openmesh/core";
import { describe, expect, it } from "vitest";
import { createPro } from "../src/index.js";
import { DEVICE, licenseServer, makeConfig, mockAdapter, PUBLIC_PEM, textChunks } from "./helpers.js";

const config = makeConfig({
  credentials: [{ id: "paid", provider: "openai", tier: "paid" }],
  profiles: { "mesh-pro": { mode: "priority", candidates: [{ credential: "paid", model: "gpt-6.2-sol" }] } },
});

describe("Pro inside the local server", () => {
  it("stays closed until the license is active, then records usage with costs", async () => {
    const pro = await createPro({
      dbPath: ":memory:",
      license: { publicKey: PUBLIC_PEM, serverUrl: "https://license.test", fingerprint: () => DEVICE },
      fetcher: licenseServer(),
    });
    const server = await startServer({
      config,
      env: {},
      port: 0,
      logger: silentLogger,
      adapters: [mockAdapter("openai", { "gpt-6.2-sol": [{ chunks: textChunks("hi") }] })],
      pro,
    });
    try {
      const get = (path: string) => fetch(`${server.url}/openmesh/${path}`);
      expect((await get("usage")).status).toBe(402);
      const activate = await fetch(`${server.url}/openmesh/license`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "OM-TEST" }),
      });
      expect(await activate.json()).toMatchObject({ state: "active", plan: "pro" });

      await fetch(`${server.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "mesh-pro", messages: [{ role: "user", content: "hello" }] }),
      });
      const usage = (await (await get("usage")).json()) as {
        data: { costMicros: number; finalProvider: string }[];
      };
      expect(usage.data).toMatchObject([{ finalProvider: "openai", costMicros: 7000 }]);
      expect(await (await get("status")).json()).toMatchObject({ pro: true });
    } finally {
      await server.close();
      pro.close();
    }
  });
});
