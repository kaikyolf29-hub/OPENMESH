import { execFileSync } from "node:child_process";
import { chmod, copyFile, cp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { prepareIgnisSource } from "../apps/desktop/scripts/ignis-source.mjs";

const folder = resolve(process.argv[2] ?? "artifacts/server");
const windows = process.platform === "win32";
const ext = windows ? ".exe" : "";
const target = resolve("apps/desktop/src-tauri/target/ignis");
const source = await prepareIgnisSource();
execFileSync("cargo", ["build", "--release", "--locked", "-p", "ignis-cli", "--target-dir", target], {
  cwd: source,
  stdio: "inherit",
});
await mkdir(folder, { recursive: true });
await copyFile("packages/cli/dist/bin.mjs", join(folder, "bin.mjs"));
await copyFile(join(target, "release", `ignis-cli${ext}`), join(folder, `ignis-cli${ext}`));
if (windows) {
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      join(source, "scripts/copiar-vcrt.ps1"),
    ],
    { stdio: "inherit" },
  );
  for (const lib of ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"])
    await copyFile(join(source, "app/src-tauri/recursos/vcrt", lib), join(folder, lib));
  await writeFile(join(folder, "om.cmd"), '@echo off\r\nnode "%~dp0bin.mjs" %*\r\n');
} else {
  await writeFile(join(folder, "om"), '#!/bin/sh\nexec node "$(dirname "$0")/bin.mjs" "$@"\n');
  await chmod(join(folder, "om"), 0o755);
  await chmod(join(folder, "ignis-cli"), 0o755);
}
await cp("tooling/server", join(folder, "support"), { recursive: true });
await copyFile("apps/web/public/openmesh-provider.json", join(folder, "openmesh-provider.json"));
await copyFile("docs/SERVER.md", join(folder, "README.md"));
