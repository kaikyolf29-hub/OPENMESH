// Uploads the tested Desktop installers to the R2 bucket that the Worker serves at /download/*.
// Usage (CI: .github/workflows/desktop-publish.yml): node scripts/publish-downloads.mjs <dir>
// <dir> holds the installers as the workflow names them; all three platforms must be there.
// Each upload goes to desktop/<version>/<commit>/ and desktop/latest.json is written last, so the
// site never points at a half-uploaded release. Needs CLOUDFLARE_API_TOKEN with R2 edit access.
// Docs (checked 2026-12-05): https://developers.cloudflare.com/r2/reference/wrangler-commands/
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = process.env;
const log = (line) => process.stdout.write(`${line}\n`);
const dir = process.argv[2];
const { VERSION: version, GITHUB_SHA: sha, CLOUDFLARE_API_TOKEN: token } = env;
if (!dir || !version || !sha || !token)
  throw new Error("Usage: VERSION, GITHUB_SHA, CLOUDFLARE_API_TOKEN, <dir>");

const PLATFORMS = {
  windows: "-windows-x64-setup.exe",
  linux: "-linux-x86_64.AppImage",
  "linux-deb": "-linux-amd64.deb",
};
const names = readdirSync(dir);
const files = {};
for (const [platform, suffix] of Object.entries(PLATFORMS)) {
  const matches = names.filter((name) => name.endsWith(suffix));
  if (matches.length !== 1) throw new Error(`Expected one ${platform} installer, found ${matches.length}`);
  const [name] = matches;
  const path = join(dir, name);
  files[platform] = {
    key: `desktop/${version}/${sha.slice(0, 12)}/${name}`,
    name,
    path,
    size: statSync(path).size,
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
  };
}

async function cf(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  const body = await res.json();
  return { ok: res.ok && body.success, result: body.result, errors: body.errors };
}
// Same account choice as deploy-cloud.mjs, so the Worker and the bucket live together.
const accounts = (await cf("/accounts")).result ?? [];
const account = accounts.find((a) => a.id === env.CLOUDFLARE_ACCOUNT_ID) ?? accounts[0];
if (!account) throw new Error("The Cloudflare token cannot see any account");
const bucket = "openmesh-downloads";
const hasBucket =
  (await cf(`/accounts/${account.id}/r2/buckets/${bucket}`)).ok ||
  (await cf(`/accounts/${account.id}/r2/buckets`, { method: "POST", body: JSON.stringify({ name: bucket }) }))
    .ok;
if (!hasBucket) throw new Error(`No R2 access: give the token "Workers R2 Storage: Edit"`);

const put = (key, file, type) =>
  execFileSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "r2",
      "object",
      "put",
      `${bucket}/${key}`,
      "--file",
      file,
      "--content-type",
      type,
      "--remote",
    ],
    { env: { ...env, CLOUDFLARE_ACCOUNT_ID: account.id }, stdio: "inherit" },
  );
for (const file of Object.values(files)) put(file.key, file.path, "application/octet-stream");

const manifest = {
  version,
  commit: sha,
  publishedAt: new Date().toISOString(),
  files: Object.fromEntries(Object.entries(files).map(([platform, { path, ...file }]) => [platform, file])),
};
const work = mkdtempSync(join(tmpdir(), "openmesh-"));
try {
  const path = join(work, "latest.json");
  writeFileSync(path, JSON.stringify(manifest, null, 2));
  put("desktop/latest.json", path, "application/json");
} finally {
  rmSync(work, { recursive: true, force: true });
}
log(JSON.stringify(manifest, null, 2));
