import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { prepareIgnisSource } from "./ignis-source.mjs";
import { buildPolarisEngine } from "./polaris-engine.mjs";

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

  if (process.platform !== "darwin") {
    const source = await prepareIgnisSource();
    const targetDir = join(desktop, "src-tauri", "target", "ignis");
    execFileSync("cargo", ["build", "--locked", "--release", "-p", "ignis-cli", "--target-dir", targetDir], {
      cwd: source,
      stdio: "inherit",
    });
    const sidecar = join(binaries, `openmesh-ignis-${target}${extension}`);
    await copyFile(join(targetDir, "release", `ignis-cli${extension}`), sidecar);
    if (!windows) await chmod(sidecar, 0o755);
    if (windows) {
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          join(source, "scripts", "copiar-vcrt.ps1"),
        ],
        { stdio: "inherit" },
      );
      const vcrt = join(binaries, "vcrt");
      await mkdir(vcrt, { recursive: true });
      for (const dll of winRuntime) {
        await copyFile(join(source, "app", "src-tauri", "recursos", "vcrt", dll), join(vcrt, dll));
      }
      await buildPolarisEngine(join(source, "manifest", "motores.json"), join(binaries, "motor-polaris"));
    }
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
