import { setLocale } from "@openmesh/i18n";
import { beforeAll, describe, expect, it } from "vitest";
import type { RequestRecord, RouterHooks } from "../src/contracts/index.js";
import { silentLogger } from "../src/logging/index.js";
import { FalAdapter, falResultUrls } from "../src/providers/fal/index.js";
import { startServer } from "../src/server/index.js";
import { makeConfig } from "./helpers.js";

beforeAll(() => setLocale("en"));

const STATUS = "https://queue.fal.run/fal-ai/kling-video/requests/req-1/status";

/** Imitates the fal queue: queued, then in progress, then done with a video. */
function fakeFal(final: Record<string, unknown> = { status: "COMPLETED" }) {
  const calls: { url: string; method: string; auth: string | null; body?: unknown }[] = [];
  const states = [{ status: "IN_QUEUE" }, { status: "IN_PROGRESS" }, final];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url, method, auth, ...(init?.body && { body: JSON.parse(String(init.body)) }) });
    if (method === "POST") return Response.json({ request_id: "req-1", status_url: STATUS }, { status: 200 });
    if (url === STATUS) return Response.json(states.shift() ?? final);
    return Response.json({
      video: { url: "https://v3.fal.media/files/out.mp4" },
      thumbnail: { url: "https://x/t.png" },
    });
  };
  return { calls, fetcher: fetcher as typeof fetch };
}

async function server(options: {
  fetcher: typeof fetch;
  hooks?: RouterHooks;
  fal?: boolean;
  secondAccount?: boolean;
}) {
  const config = makeConfig({
    credentials:
      options.fal === false
        ? []
        : [
            { id: "fal-main", provider: "fal", tier: "paid", apiKeyEnv: "FAL_KEY" },
            ...(options.secondAccount
              ? [{ id: "fal-team", provider: "fal", tier: "free" as const, apiKeyEnv: "FAL_TEAM_KEY" }]
              : []),
          ],
    profiles: {},
  });
  return startServer({
    config,
    env: { FAL_KEY: "fal-secret-key", FAL_TEAM_KEY: "team-test-key" },
    port: 0,
    host: "127.0.0.1",
    logger: silentLogger,
    adapterOptions: { fetch: options.fetcher },
    ...(options.hooks && { hooks: options.hooks }),
  });
}

const post = (url: string, body: unknown) =>
  fetch(`${url}/v1/media/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("Kanata 3.1 media jobs through fal.ai", () => {
  it("runs a video job from queued to succeeded and records its cost once", async () => {
    const fal = fakeFal();
    const records: RequestRecord[] = [];
    const s = await server({
      fetcher: fal.fetcher,
      hooks: { afterRequest: async (r) => void records.push(r) },
    });
    try {
      const created = await post(s.url, {
        model: "mesh-s1",
        kind: "video",
        prompt: "a red fox in the snow",
        params: { duration: "5" },
      });
      expect(created.status).toBe(202);
      const job = (await created.json()) as { id: string; status: string; model: string };
      expect(job).toMatchObject({ status: "queued", model: "kanata-3.1" });
      expect(fal.calls[0]).toMatchObject({
        url: "https://queue.fal.run/fal-ai/kling-video/v2.6/pro/text-to-video",
        method: "POST",
        auth: "Key fal-secret-key",
        body: { prompt: "a red fox in the snow", duration: "5" },
      });
      const poll = async () =>
        (await (await fetch(`${s.url}/v1/media/jobs/${job.id}`)).json()) as Record<string, unknown>;
      expect((await poll()).status).toBe("queued");
      expect((await poll()).status).toBe("running");
      const done = await poll();
      expect(done).toMatchObject({
        status: "succeeded",
        result_urls: ["https://v3.fal.media/files/out.mp4"],
      });
      // Finished jobs are not polled again.
      const calls = fal.calls.length;
      expect((await poll()).status).toBe("succeeded");
      expect(fal.calls.length).toBe(calls);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ status: "ok", virtualModel: "kanata-3.1", intent: "video" });
      expect(records[0]?.attempts[0]?.costMicros).toBe(700_000);
    } finally {
      await s.close();
    }
  });

  it("bills the selected account and sends the 3D model and its settings", async () => {
    const fal = fakeFal();
    const s = await server({
      fetcher: fal.fetcher,
      secondAccount: true,
      hooks: {
        beforeAttempt: async ({ candidate }) => {
          expect(candidate).toMatchObject({ credentialId: "fal-team", tier: "paid" });
          return "proceed";
        },
      },
    });
    try {
      const input = {
        kind: "3d",
        prompt: "a wooden chair",
        params: { texture: false, pbr: false },
        provider_model: "tripo3d/h3.1/text-to-3d",
      };
      const missing = await post(s.url, { ...input, credential_id: "missing" });
      expect(missing.status).toBe(400);
      expect(fal.calls).toHaveLength(0);
      const created = await post(s.url, { ...input, credential_id: "fal-team" });
      expect(created.status).toBe(202);
      expect(await created.json()).toMatchObject({
        provider_model: input.provider_model,
        credential_id: "fal-team",
        status: "queued",
      });
      expect(fal.calls[0]).toMatchObject({
        url: `https://queue.fal.run/${input.provider_model}`,
        auth: "Key team-test-key",
        body: { prompt: input.prompt, texture: false, pbr: false },
      });
    } finally {
      await s.close();
    }
  });

  it("keeps polling after a temporary error and shows a permanent provider refusal", async () => {
    const fal = fakeFal();
    let polls = 0;
    const records: RequestRecord[] = [];
    const s = await server({
      fetcher: async (input, init) =>
        String(input) === STATUS
          ? Response.json({}, { status: ++polls === 1 ? 503 : 403 })
          : fal.fetcher(input, init),
      hooks: { afterRequest: async (r) => void records.push(r) },
    });
    try {
      const { id } = (await (await post(s.url, { kind: "3d", prompt: "a chair" })).json()) as { id: string };
      const read = async () => (await fetch(`${s.url}/v1/media/jobs/${id}`)).json();
      expect(await read()).toMatchObject({ status: "queued" });
      expect(await read()).toMatchObject({ status: "failed", error: { code: "auth" } });
      expect(await read()).toMatchObject({ status: "failed" });
      expect(records).toHaveLength(1);
      expect(polls).toBe(2);
    } finally {
      await s.close();
    }
  });

  it("refuses the job before calling the provider when the spending cap blocks it", async () => {
    const fal = fakeFal();
    const s = await server({
      fetcher: fal.fetcher,
      hooks: { beforeAttempt: async () => ({ block: { reasonKey: "server.error.cancelled" } }) },
    });
    try {
      const res = await post(s.url, { kind: "3d", prompt: "a wooden chair" });
      expect(res.status).toBe(402);
      expect(fal.calls).toHaveLength(0);
    } finally {
      await s.close();
    }
  });

  it("reports failures, missing providers and the wrong model", async () => {
    const fal = fakeFal({ status: "COMPLETED", error: "content policy", error_type: "x" });
    const s = await server({ fetcher: fal.fetcher });
    try {
      const { id } = (await (await post(s.url, { kind: "video", prompt: "x" })).json()) as { id: string };
      let body: Record<string, unknown> = {};
      for (let i = 0; i < 3; i++)
        body = (await (await fetch(`${s.url}/v1/media/jobs/${id}`)).json()) as typeof body;
      expect(body.status).toBe("failed");
      expect((await post(s.url, { model: "mesh-pro", kind: "video", prompt: "x" })).status).toBe(400);
      expect((await post(s.url, { kind: "audio", prompt: "x" })).status).toBe(400);
      expect((await fetch(`${s.url}/v1/media/jobs/nope`)).status).toBe(404);
    } finally {
      await s.close();
    }
    const none = await server({ fetcher: fal.fetcher, fal: false });
    try {
      const res = await post(none.url, { kind: "video", prompt: "x" });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("no_media_provider");
    } finally {
      await none.close();
    }
  });

  it("only follows fal queue URLs and keeps result files, not previews", async () => {
    const adapter = new FalAdapter({ fetch: fakeFal().fetcher });
    const cred = { id: "f", provider: "fal", tier: "paid" as const };
    await expect(adapter.pollJob("https://evil.example/requests/1/status", cred)).rejects.toThrow();
    expect(
      falResultUrls({
        model_glb: { url: "https://fal.media/a.glb" },
        model_urls: { glb: { url: "https://fal.media/a.glb" }, obj: { url: "https://fal.media/a.obj" } },
        rendered_image: { url: "https://fal.media/preview.png" },
      }),
    ).toEqual(["https://fal.media/a.glb", "https://fal.media/a.obj"]);
    expect(adapter.estimateCostMicros({ kind: "3d", prompt: "x", model: "tripo3d/h3.1/text-to-3d" })).toBe(
      550_000,
    );
  });
});
