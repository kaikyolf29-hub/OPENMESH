import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const binaries = join(desktop, "src-tauri", "binaries");
const targets = {
  "win32:x64": "x86_64-pc-windows-msvc",
  "linux:x64": "x86_64-unknown-linux-gnu",
  "darwin:x64": "x86_64-apple-darwin",
  "darwin:arm64": "aarch64-apple-darwin",
};
const target = targets[`${process.platform}:${process.arch}`];
if (!target) throw new Error("Unsupported desktop build target");
if (Number(process.versions.node.split(".")[0]) < 26) {
  throw new Error("Building the portable Core requires Node.js 26 or newer");
}

const windows = process.platform === "win32";
const extension = windows ? ".exe" : "";
const core = join(binaries, `openmesh-core-${target}${extension}`);
const ignisTag = "v0.5.0";
const ignisReleases = {
  win32: ["ignis-cli-windows-x64.zip", "f4e5a0dc0b05158bbf76fd841583d74e9c7bb92923f042c029e003c629c15129"],
  linux: ["ignis-cli-linux-x64.tar.gz", "a5eb25b7db7fdfbb54fdfdb7266c879a9b1817a94039cae0ac004eb395d0ca73"],
};
const winRuntime = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"];

await mkdir(binaries, { recursive: true });
const work = await mkdtemp(join(binaries, ".build-"));
try {
  const main = join(work, "core.cjs");
  await build({
    entryPoints: [join(desktop, "src", "sidecar-entry.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node26",
    outfile: main,
  });
  const config = join(work, "sea.json");
  // https://nodejs.org/api/single-executable-applications.html
  await writeFile(
    config,
    JSON.stringify({ main, mainFormat: "commonjs", output: core, disableExperimentalSEAWarning: true }),
  );
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  if (!windows) await chmod(core, 0o755);
  if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", core]);

  const release = ignisReleases[process.platform];
  if (release) {
    const [name, sha] = release;
    const archive = join(work, name);
    const source = process.env.OPENMESH_IGNIS_ARCHIVE;
    let buffer;
    if (source) buffer = await readFile(source);
    else {
      const url = `https://github.com/kaikydev1-jpg/Ignis/releases/download/${ignisTag}/${name}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`Ignis archive download failed (HTTP ${response.status})`);
      buffer = Buffer.from(await response.arrayBuffer());
    }
    if (createHash("sha256").update(buffer).digest("hex") !== sha)
      throw new Error("Ignis archive checksum mismatch");
    await writeFile(archive, buffer);
    execFileSync("tar", ["-xf", archive, "-C", work]);
    const sidecar = join(binaries, `openmesh-ignis-${target}${extension}`);
    await copyFile(join(work, `ignis-cli${extension}`), sidecar);
    if (!windows) await chmod(sidecar, 0o755);
    if (windows) {
      const vcrt = join(binaries, "vcrt");
      await mkdir(vcrt, { recursive: true });
      for (const dll of winRuntime) await copyFile(join(work, "vcrt", dll), join(vcrt, dll));
    }
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
