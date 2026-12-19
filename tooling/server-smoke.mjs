import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import { mediaFixture } from "./media-fixture.mjs";

const [pkg, weight, ...variants] = process.argv.slice(2);
const home = await mkdtemp(join(tmpdir(), "om-"));
const bin = resolve(pkg, "bin.mjs");
if (process.platform !== "win32") await (await import("node:fs/promises")).chmod(home, 0o700);
const env = { ...process.env, OPENMESH_HOME: home };
const probe = createServer().listen(0, "127.0.0.1");
await new Promise((done) => probe.once("listening", done));
const port = probe.address().port;
probe.close();
const fixture = await mediaFixture();
await writeFile(join(home, "server.json"), JSON.stringify({ port, executors: [fixture.config] }));
if (env.TEST_MOTORS) {
  const dest = join(home, "ignis/dados/motores/b12271");
  await mkdir(dest, { recursive: true });
  for (const v of variants) {
    // Rewriting a relative .so link to an absolute source path mixes installations.
    const folder = join(dest, v);
    await cp(join(env.TEST_MOTORS, v), folder, { recursive: true, verbatimSymlinks: true });
    if (process.platform === "linux") {
      for (const file of await readdir(folder, { recursive: true })) {
        if (!file.endsWith(".so")) continue;
        assert.equal(
          dirname(await realpath(join(folder, file))),
          await realpath(dirname(join(folder, file))),
        );
      }
    }
  }
}
const command = async (...args) => {
  const { stdout } = await promisify(execFile)(process.execPath, [bin, "server", ...args], {
    env,
    timeout: 330000,
    windowsHide: true,
    maxBuffer: 10000000,
  });
  return JSON.parse(stdout);
};
let child;
async function start() {
  child = spawn(process.execPath, [bin, "server", "start"], {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  for (let n = 0; n < 300; n++) {
    if (child.exitCode !== null) throw Error("startup");
    if (await command("grants").catch(() => null)) return;
    await sleep(200);
  }
  throw Error("timeout");
}
async function stop() {
  if (child?.exitCode !== null) return;
  await command("stop").catch(() => child.kill());
  for (let i = 0; child.exitCode === null && i < 100; i++) await sleep(100);
  if (child.exitCode === null) child.kill();
}
try {
  await start();
  const result = await command("import", resolve(weight));
  const id = result.id ?? result.modelo?.id;
  assert(id);
  const waitForEngine = async () => {
    for (let n = 0; n < 60; n++) {
      const { backends } = await command("status");
      if (backends.ordem?.length) return;
      await sleep(500);
    }
    throw Error("No installed CPU engine");
  };
  await waitForEngine();
  const first = await command("publish", id);
  const second = await command("publish", "all-local");
  assert(second.models.includes(id) && second.models.includes(fixture.config.id));
  const mixed = await command("publish", id, fixture.config.id);
  assert.deepEqual(mixed.models.sort(), [id, fixture.config.id].sort());
  await command("revoke", mixed.id);
  const get = (key) => fetch(`${first.baseURL}/models`, { headers: { authorization: `Bearer ${key}` } });
  assert.equal((await get(randomUUID())).status, 401);
  assert.equal((await get(first.key)).status, 200);
  assert(!(await readFile(join(home, "grants.json"), "utf8")).includes(first.key));
  await stop();
  await start();
  await waitForEngine();
  assert((await (await get(first.key)).json()).data.some((item) => item.id === id));
  const client = async (...args) =>
    promisify(execFile)(process.execPath, [resolve(pkg, "support/client.mjs"), ...args], {
      env: { ...env, OPENMESH_URL: second.baseURL, OPENMESH_API_KEY: second.key },
      windowsHide: true,
      timeout: 150000,
    });
  const picture = join(home, "reference.png");
  const model = join(home, "triangle.glb");
  await writeFile(picture, fixture.input);
  await client("mesh", picture, model);
  assert.deepEqual(await readFile(model), fixture.output);
  const ask = async (key) => {
    const res = await fetch(`${first.baseURL}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: id,
        messages: [{ role: "user", content: "Write the numbers 1 through 8. /no_think" }],
        max_tokens: 48,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(180000),
    });
    const reply = await res.json();
    assert.equal(res.status, 200, reply.error?.code);
    assert(reply.choices[0].message.content?.trim());
  };
  for (const variant of variants) {
    await command("unload");
    await command("engine", variant);
    const loaded = await command("load", id, "4096").catch(async (err) => {
      const last = (await command("status")).engine.ultimo_carregamento;
      const stage = last?.tentativas?.map((t) => ({
        backend: t.variante,
        ok: t.ok,
        reason: t.erro?.split(".")[0]?.slice(0, 120),
      }));
      console.error("Readiness", stage);
      throw err;
    });
    assert.match(loaded.readiness.fingerprint, /^[0-9a-f]{64}$/);
    console.log(JSON.stringify(loaded.readiness));
    assert.equal(loaded.readiness.profile.parallel, 1);
    assert.equal(loaded.readiness.profile.backend, variant);
    assert(loaded.readiness.profile.loaded_libraries.length > 0);
    const verified = (await (await get(first.key)).json()).data.find((item) => item.id === id);
    assert(verified.openmesh.ready);
    assert.equal(verified.openmesh.tools, loaded.readiness.tools);
    const invalid = await fetch(first.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + first.key, "content-type": "application/json" },
      body: JSON.stringify({
        model: id,
        messages: [
          { role: "assistant", tool_calls: [{ id: "a", function: { name: "probe", arguments: "[]" } }] },
        ],
      }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.type, "invalid_request_error");
    await Promise.all([ask(first.key), ask(second.key)]);
    const stream = await fetch(`${first.baseURL}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${first.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: id,
        messages: [{ role: "user", content: "Reply with OK. /no_think" }],
        max_tokens: 48,
        temperature: 0,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: AbortSignal.timeout(180000),
    });
    assert.equal(stream.status, 200);
    const frames = (await stream.text())
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    assert.equal(frames.pop(), "[DONE]");
    const events = frames.map((line) => JSON.parse(line));
    assert(events.some((event) => event.choices?.[0]?.delta?.content?.trim()));
    assert.equal(events.filter((event) => event.usage).length, 1);
    const last = events.at(-1);
    assert.deepEqual(last.choices, []);
    const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = last.usage;
    assert(Number.isInteger(input) && input > 0 && Number.isInteger(output) && output > 0);
    assert.equal(total, input + output);
    const { engine } = await command("status");
    const backend = engine.motor?.backend;
    const layers = engine.modelo?.camadas_na_placa;
    process.stdout.write(
      JSON.stringify({ variant, backend, layers, gpu: engine.vram?.placa, speed: engine.velocidade, id }) +
        "\n",
    );
    assert(variant.includes(backend));
    assert.equal((await command("list")).find((m) => m.id === id)?.backend, variant);
    if (backend === "vulkan") assert(layers > 0);
  }
  const chat = await client("chat", "Say hello. /no_think");
  assert(chat.stdout.trim());
  await command("revoke", first.id);
  assert.equal((await get(first.key)).status, 401);
  assert.equal((await get(second.key)).status, 200);
  await command("unload");
  await command("remove", id);
  assert(!(await (await get(second.key)).json()).data.some((item) => item.id === id));
} finally {
  fixture.close();
  await stop();
}
