import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

const { env } = process;
const base = new URL(env.OPENMESH_URL ?? "http://127.0.0.1:11473/v1");
const key = env.OPENMESH_API_KEY;
if (
  !key ||
  base.username ||
  base.password ||
  base.search ||
  base.hash ||
  !["http:", "https:"].includes(base.protocol)
)
  throw Error("OPENMESH_URL / OPENMESH_API_KEY");
const [op = "list", arg, file] = process.argv.slice(2);
const stop = new AbortController();
process.once("SIGINT", () => stop.abort());
async function api(path, body, method = body ? "POST" : "GET") {
  const result = await fetch(base.href.replace(/\/$/, "") + path, {
    signal: stop.signal,
    redirect: "error",
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!result.ok) throw Error(`HTTP ${result.status}`);
  return result;
}
const { data } = await (await api("/models")).json();
function choose(kind) {
  const candidates = data.filter((m) => {
    const meta = m.openmesh;
    if (!meta) return kind === "chat" && ["mesh-go", "mesh-pro"].includes(m.id);
    if (meta.kind !== kind || meta.state === "unavailable") return false;
    if (meta.billing === "paid" && env.OPENMESH_MODEL !== m.id) return false;
    if (
      meta.endpoints &&
      !meta.endpoints.includes(kind === "chat" ? "/v1/chat/completions" : "/v1/media/jobs")
    )
      return false;
    return !meta.capabilities || meta.capabilities.includes(kind === "chat" ? "chat" : "jobs");
  });
  const choice = env.OPENMESH_MODEL
    ? candidates.find((m) => m.id === env.OPENMESH_MODEL)
    : candidates.length === 1
      ? candidates[0]
      : undefined;
  if (!choice) throw Error("OPENMESH_MODEL");
  return choice.id;
}
if (op === "list") process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
else if (op === "chat" || op === "tool") {
  const request = {
    model: choose("chat"),
    stream: true,
    messages: [
      {
        role: "user",
        content: arg ?? (op === "tool" ? "Call lookup with city Recife." : "Hello! /no_think"),
      },
    ],
  };
  if (op === "tool")
    request.tools = [
      {
        type: "function",
        function: {
          name: "lookup",
          description: "Look up a city",
          parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
        },
      },
    ];
  const stream = (await api("/chat/completions", request)).body.pipeThrough(new TextDecoderStream());
  let buffer = "";
  const calls = new Map();
  for await (const chunk of stream) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:") || line.endsWith("[DONE]") || line.endsWith("[DONE]\r")) continue;
      const delta = JSON.parse(line.slice(5)).choices?.[0]?.delta;
      if (delta?.reasoning_summary) process.stderr.write(delta.reasoning_summary);
      if (delta?.content) process.stdout.write(delta.content);
      for (const part of delta?.tool_calls ?? []) {
        const call = calls.get(part.index) ?? { arguments: "" };
        if (part.function?.name) call.name = part.function.name;
        call.arguments += part.function?.arguments ?? "";
        calls.set(part.index, call);
      }
    }
  }
  for (const call of calls.values()) process.stdout.write(`${JSON.stringify(call)}\n`);
} else if (op === "cancel") {
  process.stdout.write(
    JSON.stringify(await (await api(`/media/jobs/${encodeURIComponent(arg)}`, undefined, "DELETE")).json()),
  );
} else if (op === "mesh" || op === "resume") {
  let id = arg;
  if (op === "mesh") {
    const source = await readFile(arg);
    const mime = source[0] === 137 ? "image/png" : "image/jpeg";
    const body = {
      model: choose("3d"),
      kind: "3d",
      inputs: [`data:${mime};base64,${source.toString("base64")}`],
    };
    id = (await (await api("/media/jobs", body)).json()).id;
    process.stdout.write(`${id}\n`);
  }
  const path = `/media/jobs/${encodeURIComponent(id)}`;
  for (;;) {
    const job = await (await api(path)).json();
    if (job.status === "succeeded") break;
    if (!["queued", "running"].includes(job.status)) throw Error(job.status);
    await wait(1000, undefined, { signal: stop.signal });
  }
  const res = await api(`${path}/result`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (
    res.headers.get("content-type") !== "model/gltf-binary" ||
    bytes.toString("ascii", 0, 4) !== "glTF" ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length
  )
    throw Error("GLB");
  await writeFile(file ?? "result.glb", bytes, { flag: "wx" });
} else throw Error("list | chat | tool | mesh | resume | cancel");
