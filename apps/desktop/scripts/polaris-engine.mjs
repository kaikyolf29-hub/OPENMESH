import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const repository = "https://github.com/ggml-org/llama.cpp.git";
const libraries = ["ggml-vulkan.dll", "llama.dll"];
const polarisCredit = `Parts of the changes follow https://github.com/hp6590728-beep/polaris-8gb-moe, under the same
MIT License as above. Copyright (c) 2026 Ember contributors (formerly polaris-8gb-moe)
`;
const cache = fileURLToPath(new URL("../.polaris-engine/", import.meta.url));
// https://vulkan.lunarg.com/sdk/home#windows
const sdk = {
  version: "1.4.370.0",
  sha256: "05b984f7279c82b5e4cee9db326ade1f759230fa07a37f5f1f486f158f3a4102",
};

async function vulkanSdk() {
  if (process.env.VULKAN_SDK && existsSync(join(process.env.VULKAN_SDK, "Bin", "glslc.exe")))
    return process.env.VULKAN_SDK;
  const root = join(cache, `vulkan-${sdk.version}`);
  if (existsSync(join(root, "Bin", "glslc.exe"))) return root;
  const installer = join(cache, "vulkan_sdk.exe");
  const url = `https://sdk.lunarg.com/sdk/download/${sdk.version}/windows/vulkan_sdk.exe`;
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Vulkan SDK download failed: ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(installer));
  const hash = createHash("sha256");
  await pipeline(createReadStream(installer), hash);
  if (hash.digest("hex") !== sdk.sha256) throw new Error("Unexpected Vulkan SDK checksum");
  // copy_only leaves the registry and the PATH alone.
  const options = ["--accept-licenses", "--default-answer", "--confirm-command", "install", "copy_only=1"];
  execFileSync(installer, ["--root", root, ...options], { stdio: "inherit" });
  // Windows can hold the file for a moment after the installer exits; rm only retries when recursive.
  await rm(installer, { recursive: true, maxRetries: 10, retryDelay: 500 });
  return root;
}

function visualStudio() {
  const vswhere = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  const args = ["-latest", "-products", "*", "-property", "installationPath"];
  const [path] = execFileSync(vswhere, args, { encoding: "utf8" }).split(/\r?\n/);
  if (!path) throw new Error("Building the Polaris engine requires the Visual Studio C++ build tools");
  return join(path, "VC", "Auxiliary", "Build", "vcvars64.bat");
}

/**
 * Builds the llama.cpp libraries that replace the official ones on AMD Polaris cards, from the same
 * version that the engine manifest pins, into `output/<version>/`.
 */
export async function buildPolarisEngine(manifest, output) {
  const { versao: version, commit } = JSON.parse(readFileSync(manifest, "utf8")).llama_cpp;
  const patch = readFileSync(new URL("./polaris-engine.patch", import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  const fingerprint = createHash("sha256").update(patch).digest("hex").slice(0, 16);
  const built = join(cache, `${version}-${fingerprint}`);
  if (!existsSync(built)) {
    await mkdir(cache, { recursive: true });
    const VULKAN_SDK = await vulkanSdk();
    const work = await mkdtemp(join(cache, "build-"));
    try {
      const source = join(work, "source");
      const clone = ["-c", "core.autocrlf=false", "clone", "--quiet", "--depth=1", "--branch", version];
      execFileSync("git", [...clone, repository, source], { stdio: "inherit" });
      const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: source, encoding: "utf8" });
      if (!head.startsWith(commit)) throw new Error(`Unexpected llama.cpp revision for ${version}: ${head}`);
      execFileSync("git", ["apply", "--whitespace=nowarn", "-"], { cwd: source, input: patch });
      const script = join(work, "build.bat");
      const flags = [
        "-DCMAKE_BUILD_TYPE=Release",
        "-DBUILD_SHARED_LIBS=ON",
        "-DGGML_NATIVE=OFF",
        "-DGGML_BACKEND_DL=ON",
        "-DGGML_CPU=OFF",
        "-DGGML_VULKAN=ON",
        "-DLLAMA_BUILD_COMMON=OFF",
        "-DLLAMA_BUILD_TESTS=OFF",
        "-DLLAMA_BUILD_EXAMPLES=OFF",
        "-DLLAMA_BUILD_TOOLS=OFF",
        "-DLLAMA_BUILD_SERVER=OFF",
      ];
      await writeFile(
        script,
        [
          "@echo off",
          `call "${visualStudio()}" || exit /b 1`,
          `set "PATH=${join(VULKAN_SDK, "Bin")};%PATH%"`,
          `cmake -S source -B out -G Ninja ${flags.join(" ")} || exit /b 1`,
          "cmake --build out --target ggml-vulkan llama || exit /b 1",
        ].join("\r\n"),
      );
      execFileSync("cmd.exe", ["/d", "/c", script], {
        cwd: work,
        stdio: "inherit",
        env: { ...process.env, VULKAN_SDK },
      });
      const ready = join(work, "ready");
      await mkdir(ready);
      for (const name of libraries) await copyFile(join(work, "out", "bin", name), join(ready, name));
      const license = await readFile(join(source, "LICENSE"), "utf8");
      await writeFile(join(ready, "LICENSE.txt"), `llama.cpp\n\n${license}\n${polarisCredit}`);
      await rename(ready, built);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  await rm(output, { recursive: true, force: true });
  await mkdir(join(output, version), { recursive: true });
  for (const name of libraries) await copyFile(join(built, name), join(output, version, name));
  // Outside the version folder: Ignis copies everything in there over the engine.
  await copyFile(join(built, "LICENSE.txt"), join(output, "LICENSE.txt"));
}
