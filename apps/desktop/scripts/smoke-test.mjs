// Launches an INSTALLED OpenMesh Desktop and checks what a user gets on first start:
// the local API answers on 127.0.0.1:11471 (401 without the key), and on Windows and Linux the
// embedded Ignis is running and answering HTTP. CI: .github/workflows/desktop-publish.yml.
// Usage: node apps/desktop/scripts/smoke-test.mjs <path to the installed app binary>
import { execFileSync, spawn } from "node:child_process";

const binary = process.argv[2];
if (!binary) throw new Error("Usage: smoke-test.mjs <app binary>");
const windows = process.platform === "win32";
const log = (line) => process.stdout.write(`${line}\n`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, check, seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    if (app.exitCode !== null) throw new Error(`OpenMesh exited with code ${app.exitCode} before: ${what}`);
    const value = await check().catch(() => undefined);
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

const status = (url) => fetch(url, { signal: AbortSignal.timeout(3000) }).then((res) => res.status);

/** Port the embedded Ignis listens on, found from its process (it binds a random port). */
function ignisPort() {
  const out = windows
    ? execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "Get-NetTCPConnection -State Listen -OwningProcess (Get-Process openmesh-ignis).Id | Select-Object -ExpandProperty LocalPort",
        ],
        { encoding: "utf8" },
      )
    : execFileSync("ss", ["-ltnpH"], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.includes('"openmesh-ignis"'))
        .map((line) => line.split(/\s+/)[3]?.split(":").pop())
        .join("\n");
  return Number(out.trim().split(/\s+/)[0]) || undefined;
}

// Detached on Unix so the whole process group (app, AppImage runtime, sidecars) can be stopped.
const app = spawn(binary, [], { stdio: "inherit", detached: !windows });
try {
  const core = await until("local API on 127.0.0.1:11471", async () => {
    const code = await status("http://127.0.0.1:11471/v1/models");
    return code === 401 ? code : undefined;
  });
  log(`Local API answered ${core} without a key (expected 401)`);
  if (process.platform !== "darwin") {
    const port = await until("embedded Ignis listening", async () => ignisPort());
    const code = await until("embedded Ignis answering HTTP", async () => {
      const value = await status(`http://127.0.0.1:${port}/motor/versao`);
      return value < 500 ? value : undefined;
    });
    log(`Embedded Ignis on port ${port} answered ${code}`);
  }
  await sleep(5000);
  if (app.exitCode !== null) throw new Error(`OpenMesh exited with code ${app.exitCode} after starting`);
  log("OpenMesh is still running after its services started");
} finally {
  if (windows) execFileSync("taskkill", ["/pid", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-app.pid, "SIGKILL");
    } catch {}
  }
  // The next install in the same job needs the port back; the sidecars watch the app's pid.
  for (let i = 0; i < 40 && (await status("http://127.0.0.1:11471/v1/models").catch(() => 0)); i++)
    await sleep(500);
}
