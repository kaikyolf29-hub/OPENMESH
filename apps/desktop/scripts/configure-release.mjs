import { writeFile } from "node:fs/promises";
import { releaseConfig } from "./release-config.mjs";

await writeFile(
  new URL("../src-tauri/.release-config.json", import.meta.url),
  JSON.stringify(releaseConfig(process.env, process.platform), null, 2),
);
