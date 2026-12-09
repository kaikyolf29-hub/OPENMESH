import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repository = "https://github.com/kaikydev1-jpg/Ignis.git";
const revision = "8dd0e1621f6eacef7631e2558ee3d66074efa6f3";
const cache = fileURLToPath(new URL("../.ignis-download/", import.meta.url));

export async function prepareIgnisSource() {
  const source = join(cache, revision);
  if (!existsSync(source)) {
    await mkdir(cache, { recursive: true });
    const checkout = await mkdtemp(join(cache, "checkout-"));
    try {
      execFileSync("git", ["init", "--quiet", checkout], { stdio: "inherit" });
      execFileSync("git", ["fetch", "--quiet", "--depth=1", "--no-tags", repository, revision], {
        cwd: checkout,
        stdio: "inherit",
      });
      execFileSync("git", ["-c", "core.autocrlf=false", "checkout", "--quiet", "--detach", revision], {
        cwd: checkout,
        stdio: "inherit",
      });
      try {
        await rename(checkout, source);
      } catch (error) {
        // A concurrent desktop build may have finished preparing the same pin first.
        if (!existsSync(source)) throw error;
      }
    } finally {
      await rm(checkout, { recursive: true, force: true });
    }
  }
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: source, encoding: "utf8" }).trim();
  if (head !== revision) throw new Error(`Unexpected Ignis revision in ${source}: ${head}`);
  return source;
}
