import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { prepareIgnisSource } from "../apps/desktop/scripts/ignis-source.mjs";

const [folder, variant] = process.argv.slice(2);
async function download(url, name, sha) {
  execFileSync("curl", ["--fail", "--retry", "3", "-sSL", url, "-o", name], { stdio: "inherit" });
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(name)) hash.update(chunk);
  if (hash.digest("hex") !== sha) throw Error(`SHA256 mismatch: ${name}`);
}
const manifest = JSON.parse(
  await readFile(join(await prepareIgnisSource(), "manifest/motores.json"), "utf8"),
);
const {
  arquivos: [archive],
} = manifest.variantes.find((e) => e.id === variant);
const engines = join(folder, "motors", variant);
await mkdir(engines, { recursive: true });
const archivePath = join(folder, archive.nome);
await download(manifest.url_base + archive.nome, archivePath, archive.sha256);
execFileSync("tar", ["-xf", archivePath, "-C", engines]);
const files = await readdir(engines, { recursive: true });
const exe = files.find((n) => /(^|[\\/])llama-server(\.exe)?$/.test(n));
if (!exe) throw Error("No engine");
await writeFile(
  join(engines, ".instalado.json"),
  JSON.stringify({
    versao: manifest.llama_cpp.versao,
    variante: variant,
    sha256: [archive.sha256],
    executavel: relative(engines, join(engines, exe)),
  }),
);
await download(
  "https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf",
  join(folder, "Qwen3-0.6B-Q8_0.gguf"),
  "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031",
);
