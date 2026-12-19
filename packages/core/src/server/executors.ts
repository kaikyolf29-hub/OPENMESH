import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type DirectJob, type MediaExecutor, readArtifact } from "./publication-jobs.js";

export interface ExecutorConfig {
  id: string;
  name: string;
  kind: DirectJob["kind"];
  url: string;
  keyEnv?: string;
  device: string;
  memoryMiB: number;
  requiresImage?: boolean;
  resolution?: 512 | 1024 | 1536;
  comfy?: {
    workflow: Record<string, { inputs: Record<string, unknown> }>;
    imageNode: string;
    promptNode?: string;
    outputNode: string;
  };
}

// https://docs.comfy.org/development/comfyui-server/comms_routes
// Only server operators can choose the graph, node ids, endpoint or output type.
async function comfyRun(
  origin: string,
  config: NonNullable<ExecutorConfig["comfy"]>,
  input: DirectJob,
  signal: AbortSignal,
) {
  const request = async (path: string, init?: RequestInit) => {
    const response = await fetch(origin + path, { ...init, signal, redirect: "error" });
    return JSON.parse((await readArtifact(response, 2_000_000)).toString("utf8"));
  };
  const reference = input.inputs?.[0];
  if (!reference) throw Error("image_required");
  const [prefix, data] = reference.split(",");
  const png = prefix === "data:image/png;base64";
  const name = randomUUID() + (png ? ".png" : ".jpg");
  const form = new FormData();
  form.set(
    "image",
    new Blob([new Uint8Array(Buffer.from(data ?? "", "base64"))], { type: png ? "image/png" : "image/jpeg" }),
    name,
  );
  const upload = await request("/upload/image", { method: "POST", body: form });
  if (upload.name !== name) throw Error("upload");
  const graph = structuredClone(config.workflow);
  const image = graph[config.imageNode];
  if (!image) throw Error("workflow");
  image.inputs.image = name;
  const prompt = config.promptNode && graph[config.promptNode];
  if (prompt && input.prompt) prompt.inputs.text = input.prompt;
  const task = await request("/prompt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: graph }),
  });
  const id = task.prompt_id;
  if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw Error("prompt");
  try {
    for (;;) {
      const result = (await request(`/history/${id}`))[id];
      if (result?.status?.status_str === "error") throw Error("executor");
      if (result?.outputs) {
        const outputs = result.outputs[config.outputNode];
        const file =
          // Native SaveGLB uses "3d". A preview in "images" must not override the requested mesh.
          (input.kind === "3d" ? (outputs?.["3d"]?.[0] ?? outputs?.mesh?.[0]) : undefined) ??
          (input.kind === "video" ? outputs?.videos?.[0] : undefined) ??
          outputs?.files?.[0] ??
          outputs?.images?.[0];
        if (
          file?.type !== "output" ||
          typeof file.filename !== "string" ||
          /[\\/]/.test(file.filename) ||
          /(\.\.|:|^[/\\])/.test(file.subfolder ?? "")
        )
          throw Error("output");
        const query = new URLSearchParams({
          type: "output",
          filename: file.filename,
          subfolder: file.subfolder ?? "",
        });
        return readArtifact(await fetch(`${origin}/view?${query}`, { signal, redirect: "error" }));
      }
      await sleep(1000, undefined, { signal });
    }
  } finally {
    if (signal.aborted) {
      // Remove only this queued graph. A global interrupt could stop another owner's work.
      await fetch(`${origin}/queue`, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(2000),
        body: JSON.stringify({ delete: [id] }),
      })
        .then((r) => r.body?.cancel())
        .catch(() => {});
    }
  }
}

export function executor(config: ExecutorConfig, env: NodeJS.ProcessEnv): MediaExecutor {
  const url = new URL(config.url);
  const external = url.protocol === "https:";
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (!external && (url.protocol !== "http:" || url.hostname !== "127.0.0.1")) ||
    (config.comfy && external) ||
    !config.id?.startsWith(external ? "external/" : "local/") ||
    !config.device ||
    !config.name?.trim() ||
    !/^(?:local|external)\/[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(config.id) ||
    !["image", "3d", "video"].includes(config.kind) ||
    !Number.isFinite(config.memoryMiB) ||
    config.memoryMiB < 0
  )
    throw Error("config");
  const key = config.keyEnv ? env[config.keyEnv] : undefined;
  const missing =
    (external || !!(config.keyEnv && !config.comfy)) &&
    (!config.keyEnv || !Object.hasOwn(env, config.keyEnv) || !key?.trim());
  return {
    id: config.id,
    name: config.name,
    kind: config.kind,
    external,
    device: config.device,
    memoryMiB: config.memoryMiB,
    ...(config.kind === "3d" &&
      config.resolution &&
      [512, 1024, 1536].includes(config.resolution) && { resolution: config.resolution }),
    requiresImage: !!(config.comfy || config.requiresImage),
    async available() {
      if (missing) return false;
      if (external) return true;
      if (config.comfy) {
        const { workflow, imageNode, outputNode, promptNode } = config.comfy;
        if (
          !workflow?.[imageNode]?.inputs ||
          !workflow[outputNode] ||
          (promptNode && !workflow[promptNode]?.inputs)
        )
          return false;
      }
      try {
        const res = await fetch(config.comfy ? `${url.origin}/system_stats` : `${url.origin}/health`, {
          signal: AbortSignal.timeout(1500),
          redirect: "error",
        });
        await res.body?.cancel();
        return res.ok;
      } catch {
        return false;
      }
    },
    ...(missing && { unavailableReason: "missing_key" }),
    async run(input, signal) {
      if (missing) throw Error("missing_key");
      if (config.comfy) return comfyRun(url.origin, config.comfy, input, signal);
      return readArtifact(
        await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...(key && { authorization: `Bearer ${key}` }) },
          body: JSON.stringify({ kind: input.kind, inputs: input.inputs, prompt: input.prompt }),
          signal,
          redirect: "error",
        }),
      );
    },
  };
}
