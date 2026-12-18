import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { type ExecutorConfig, executor } from "../src/executors.js";

afterEach(() => vi.unstubAllGlobals());
const config: ExecutorConfig = {
  id: "external/fixture",
  name: "fixture",
  kind: "3d",
  device: "remote",
  memoryMiB: 0,
  url: "https://example.invalid/model",
  keyEnv: "TEST",
};
it("requires explicit HTTPS and a server key for paid work", async () => {
  const key = randomUUID();
  const fetcher = vi.fn(async () => new Response("binary"));
  vi.stubGlobal("fetch", fetcher);
  const disabled = executor(config, {});
  expect(await disabled.available?.()).toBe(false);
  await expect(
    disabled.run({ kind: "3d", model: config.id, prompt: "test" }, new AbortController().signal),
  ).rejects.toThrow("missing_key");
  expect(fetcher).not.toHaveBeenCalled();
  for (const url of [
    "http://example.invalid",
    "https://example.invalid?key=x",
    "https://admin@example.invalid",
    "file:///x",
  ]) {
    expect(() => executor({ ...config, url }, { TEST: key })).toThrow();
  }
  const ex = executor(config, { TEST: key });
  await ex.run({ kind: "3d", model: config.id, prompt: "test" }, new AbortController().signal);
  expect(fetcher).toHaveBeenCalledWith(
    expect.objectContaining({ href: config.url }),
    expect.objectContaining({
      redirect: "error",
      headers: expect.objectContaining({ authorization: `Bearer ${key}` }),
      body: JSON.stringify({ kind: "3d", prompt: "test" }),
    }),
  );
});
it.each(["3d", "mesh", "files"])(
  "pins ComfyUI and only fetches the configured %s output from loopback",
  async (field) => {
    const url = "http://127.0.0.1:8188";
    const payloads: string[] = [];
    const workflow = { "1": { inputs: { image: "replace" } }, "2": { inputs: { text: "replace" } } };
    const ex = executor(
      {
        ...config,
        id: "local/comfy",
        url,
        comfy: { workflow, imageNode: "1", promptNode: "2", outputNode: "3" },
      },
      {},
    );
    vi.stubGlobal("fetch", async (target: string, options: RequestInit) => {
      const path = new URL(target);
      expect(path.origin).toBe(url);
      expect(options.redirect).toBe("error");
      if (path.pathname === "/upload/image")
        return Response.json({ name: ((options.body as FormData).get("image") as File).name });
      if (path.pathname === "/prompt") {
        payloads.push(String(options.body));
        return Response.json({ prompt_id: "demo" });
      }
      if (path.pathname === "/history/demo")
        return Response.json({
          demo: {
            outputs: {
              "3": {
                [field]: [{ filename: "mesh.glb", type: "output" }],
                images: [{ filename: "preview.png", type: "output" }],
              },
            },
          },
        });
      expect(path.pathname).toBe("/view");
      expect(path.searchParams.get("filename")).toBe("mesh.glb");
      return new Response("binary");
    });
    await ex.run(
      { model: ex.id, kind: "3d", prompt: "a tree", inputs: ["data:image/png;base64,iVBORw0KGgo="] },
      new AbortController().signal,
    );
    expect(JSON.parse(payloads[0] ?? "")).toMatchObject({
      prompt: {
        "1": { inputs: { image: expect.stringMatching(/\.png$/) } },
        "2": { inputs: { text: "a tree" } },
      },
    });
    expect(workflow["1"].inputs.image).toBe("replace");
  },
);
