import { copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withPanelConfirm } from "./ignis-confirm.mjs";
import { englishIgnisUi } from "./ignis-english.mjs";
import { prepareIgnisSource } from "./ignis-source.mjs";

const source = await prepareIgnisSource();
const ui = join(source, "app", "ui");
const overlay = fileURLToPath(new URL("../ignis/", import.meta.url));
const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const output = join(publicDir, "ignis");
const files = ["embedded.css", "bridge.js"];

let html = await readFile(join(ui, "index.html"), "utf8");
for (const [anchor, replacement] of [
  ['<html lang="pt-BR">', '<html lang="pt-BR" data-embedded="true">'],
  [
    '  <link rel="stylesheet" href="style.css">',
    '  <link rel="stylesheet" href="style.css">\n  <link rel="stylesheet" href="embedded.css">',
  ],
  ['<script src="app.js"></script>', '<script src="bridge.js"></script>\n<script src="app.js"></script>'],
]) {
  if (!html.includes(anchor))
    throw new Error(`Ignis HTML is missing the expected asset or element: ${anchor}`);
  html = html.replace(anchor, replacement);
}

// The panel answers the Ignis confirmations itself; see scripts/ignis-confirm.mjs.
const app = withPanelConfirm(await readFile(join(ui, "app.js"), "utf8"));

// The Ignis frontend is Portuguese only; the desktop serves an English copy next to it.
const english = englishIgnisUi(html, app.script);
if (english.missing.length > 0) {
  console.warn(
    `Ignis English copy: ${english.missing.length} snippet(s) not found in the pinned Ignis UI; they stay in Portuguese. Update scripts/ignis-english.mjs:\n${english.missing.map((snippet) => `  ${snippet}`).join("\n")}`,
  );
}

// Verify both tracked overlays are present before replacing the generated directory.
const overlays = await Promise.all(files.map((file) => readFile(join(overlay, file), "utf8")));
// The sandboxed panel has an opaque origin and cannot fetch fonts, so the app typeface goes inline.
const uiPackage = createRequire(new URL("../../../packages/ui/package.json", import.meta.url));
const font = await readFile(
  uiPackage.resolve("@fontsource-variable/instrument-sans/files/instrument-sans-latin-wdth-normal.woff2"),
  "base64",
);
overlays[0] = `@font-face {
  font-family: "Instrument Sans Variable";
  src: url("data:font/woff2;base64,${font}") format("woff2");
  font-weight: 400 700;
  font-stretch: 75% 100%;
}
${overlays[0]}`;
await mkdir(publicDir, { recursive: true });
await rm(output, { recursive: true, force: true });
await cp(ui, output, { recursive: true });
await copyFile(join(source, "LICENSE"), join(output, "LICENSE"));
await Promise.all([
  writeFile(join(output, "index.html"), html),
  writeFile(join(output, "app.js"), app.script),
  writeFile(join(output, "index.en.html"), english.html),
  writeFile(join(output, "app.en.js"), english.script),
  ...files.map((file, index) => writeFile(join(output, file), overlays[index])),
]);
