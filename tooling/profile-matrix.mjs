// Exercise a dedicated lab instance only. Never discover hosts, install models or send private prompts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const [mode, ...args] = process.argv.slice(2);
const sha = async (file) => {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex");
};
const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.ceil(q * list.length) - 1];
if (mode === "device") {
  const [binary, device, model, expected, op, pattern] = args;
  assert(binary && device && model && /^[a-f0-9]{64}$/i.test(expected));
  assert.equal(await sha(model), expected.toLowerCase());
  const run = (exe, ...flags) =>
    execFileSync(resolve(exe), flags, {
      encoding: "utf8",
      timeout: 900000,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    });
  const listing = run(binary, "--list-devices");
  const info = listing.split("\n").find((l) => l.trim().startsWith(device + ":"));
  assert(info, "Requested device missing. Check a clean package of this build.");
  const help = run(binary, "--help");
  const record = {
    file: basename(binary),
    sha256: await sha(binary),
    model_sha256: expected,
    device: info.trim(),
    options: ["--moe-cache-fit", "--cache-disk", "--n-cpu-moe", "draft-mtp", "draft-dflash2"].filter((k) =>
      help.includes(k),
    ),
  };
  if (op) {
    assert(["FLASH_ATTN_EXT", "MUL_MAT", "LIGHTNING_INDEXER"].includes(pattern));
    const log = run(op, "-o", pattern, "-b", device);
    const passed = log.split("\n").filter((l) => l.includes(pattern + "(") && l.includes("OK"));
    assert(passed.length, "No supported cases");
    Object.assign(record, { operator: pattern, cases: passed.length, test_sha256: await sha(op) });
  }
  console.log(JSON.stringify(record));
  process.exit(0);
}
assert(["single", "occupied", "active", "save"].includes(mode), "single | occupied | active | save | device");
const [model, count = "5", prefix = "0"] = args;
const cycles = Number(count),
  tokens = Number(prefix);
assert(
  model &&
    Number.isInteger(cycles) &&
    cycles > 0 &&
    cycles <= 100 &&
    Number.isInteger(tokens) &&
    tokens >= 0 &&
    tokens <= 16384,
);
const root = new URL(process.env.OPENMESH_URL);
assert(
  root.protocol === "http:" &&
    ["127.0.0.1", "[::1]"].includes(root.hostname) &&
    !root.username &&
    !root.password &&
    !root.search &&
    !root.hash &&
    root.pathname === "/v1",
  "Use dedicated loopback /v1 only",
);
const keys = [process.env.OPENMESH_API_KEY, process.env.OPENMESH_SECOND_KEY];
assert(keys[0] && keys[1] && keys[0] !== keys[1], "Two different disposable lab keys required");
const post = async (path, body, index = 0) => {
  const r = await fetch(root.origin + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(240000),
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + keys[index % 2],
      "x-session-id": "lab-" + index,
      "x-request-id": randomUUID(),
    },
    body: JSON.stringify(body),
  });
  assert(r.ok, "HTTP " + r.status);
  return r;
};
const raw = mode !== "single";
const warm = async (index, slot) => {
  const body = {
    model,
    temperature: 0,
    seed: 42,
    max_tokens: 48,
    messages: [{ role: "user", content: "Return just the word OK. /no_think" }],
  };
  if (slot !== undefined) body.id_slot = slot;
  const response = await (await post("/v1/chat/completions", body, index)).json();
  assert(response.choices[0].message.content?.trim());
};
await warm(0);
const probe = await (
  await post(
    "/v1/chat/completions",
    {
      model,
      temperature: 0,
      max_tokens: 48,
      seed: 42,
      messages: [{ role: "user", content: "Use echo with n=7. /no_think" }],
      tools: [
        {
          type: "function",
          function: {
            name: "echo",
            parameters: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
          },
        },
      ],
      tool_choice: "required",
    },
    1,
  )
).json();
const call = probe.choices[0].message.tool_calls?.[0]?.function;
assert.equal(call?.name, "echo");
assert.deepEqual(JSON.parse(call.arguments), { n: 7 });
const rounds = [];
const test = async (i) => {
  const nonce = "LAB" + (i + 1) + "Z";
  const prompt =
    nonce + " " + " a".repeat(tokens) + "\nCopy exactly " + nonce + " and no other text. /no_think";
  const body = {
    model,
    messages: [{ role: "user", content: prompt }],
    stream: true,
    temperature: 0,
    seed: 42,
    max_tokens: 48,
    stream_options: { include_usage: true },
    ...(raw && { id_slot: i, cache_prompt: true }),
  };
  const start = performance.now();
  const res = await post("/v1/chat/completions", body, i);
  let ttft,
    done = false,
    reply = "",
    usage,
    buf = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buf += chunk;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        done = true;
        continue;
      }
      const event = JSON.parse(data),
        delta = event.choices?.[0]?.delta;
      if (event.usage) usage = event.usage;
      if (delta?.content) {
        ttft ??= performance.now() - start;
        reply += delta.content;
      }
    }
  }
  assert(done && ttft !== undefined && usage?.completion_tokens, "Missing complete stream or usage");
  assert.equal(reply.trim(), nonce, "Incorrect or mixed reply");
  const duration = performance.now() - start;
  return {
    slot: i,
    first_ms: ttft,
    total_ms: duration,
    generated: usage.completion_tokens,
    prompt: usage.prompt_tokens,
    tps: (usage.completion_tokens * 1000) / duration,
  };
};
if (raw) {
  const status = await fetch(root.origin + "/slots", {
    headers: { authorization: "Bearer " + keys[0] },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  assert(status.ok && (await status.json()).length === 4, "Four private llama-server slots required");
  for (const i of [1, 2, 3]) await test(i);
}
for (let r = 0; r < cycles; r++) {
  const start = performance.now();
  const save =
    mode === "save"
      ? post("/slots/1?action=save", { filename: "openmesh-lab-1.bin" }, 1).then(async (x) => {
          const j = await x.json();
          assert(j.n_saved > 0);
          return performance.now() - start;
        })
      : Promise.resolve(undefined);
  const [results, save_ms] = await Promise.all([
    Promise.all((mode === "active" ? [0, 1, 2, 3] : [0]).map(test)),
    save,
  ]);
  const seconds = (performance.now() - start) / 1000;
  rounds.push({ results, save_ms, total_tps: results.reduce((s, x) => s + x.generated, 0) / seconds });
}
const samples = rounds.flatMap((r) => r.results.map((v) => v.first_ms));
console.log(
  JSON.stringify(
    {
      mode,
      model,
      cycles,
      p95_ms: quantile(samples, 0.95),
      median_tps: quantile(
        rounds.map((r) => r.total_tps),
        0.5,
      ),
      rounds,
    },
    null,
    2,
  ),
);
