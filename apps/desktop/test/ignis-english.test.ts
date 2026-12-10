import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Script } from "node:vm";
import { parse } from "@babel/parser";
import { beforeAll, describe, expect, it } from "vitest";
import { englishIgnisUi, HTML_REPLACEMENTS, SCRIPT_REPLACEMENTS } from "../scripts/ignis-english.mjs";
import { prepareIgnisSource } from "../scripts/ignis-source.mjs";

// Letters that only show up in Portuguese text here. Names that keep them on purpose are allowed.
const PORTUGUESE_LETTERS = /[ãõçáéíóúâêôà]/i;
const ALLOWED = ["Azúria"];

function hasPortuguese(text: string) {
  return PORTUGUESE_LETTERS.test(ALLOWED.reduce((out, name) => out.split(name).join(""), text));
}

/** Every string literal and template-literal chunk in a script, comments excluded. */
function scriptStrings(code: string) {
  const found: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.type === "StringLiteral") found.push(String(record.value));
    if (record.type === "TemplateElement") found.push(String((record.value as { cooked: string }).cooked));
    for (const [key, value] of Object.entries(record)) {
      if (key === "loc" || key.endsWith("Comments")) continue;
      if (Array.isArray(value)) for (const child of value) walk(child);
      else walk(value);
    }
  };
  walk(parse(code, { sourceType: "script" }).program);
  return found;
}

describe("English copy of the bundled Ignis dashboard", () => {
  let source: { html: string; script: string };
  let english: ReturnType<typeof englishIgnisUi>;

  beforeAll(async () => {
    // Same pinned checkout the desktop build uses (already cached after `pnpm build`).
    const ui = join(await prepareIgnisSource(), "app", "ui");
    source = {
      html: (await readFile(join(ui, "index.html"), "utf8")).replace(
        '<script src="app.js"></script>',
        '<script src="bridge.js"></script>\n<script src="app.js"></script>',
      ),
      script: await readFile(join(ui, "app.js"), "utf8"),
    };
    english = englishIgnisUi(source.html, source.script);
  }, 120_000);

  it("matches every snippet in the pinned Ignis frontend", () => {
    expect(english.missing).toEqual([]);
    expect(HTML_REPLACEMENTS.length + SCRIPT_REPLACEMENTS.length).toBeGreaterThan(300);
  });

  it("keeps the dashboard script valid JavaScript", () => {
    expect(() => new Script(english.script)).not.toThrow();
  });

  it("serves an English page that loads the bridge and the English script", () => {
    expect(english.html).toContain('<html lang="en">');
    expect(english.html).toContain('<script src="bridge.js"></script>\n<script src="app.en.js"></script>');
    expect(english.html).not.toContain('src="app.js"');
  });

  it("leaves no Portuguese in the page text or in the script's strings", () => {
    const html = english.html.replace(/<!--[\s\S]*?-->/g, "");
    const pageText = [...html.matchAll(/>([^<]+)</g)].map((match) => match[1] ?? "");
    const attributes = [...html.matchAll(/(?:title|placeholder|aria-label|alt|value)="([^"]*)"/g)].map(
      (match) => match[1] ?? "",
    );
    const leftovers = [...pageText, ...attributes, ...scriptStrings(english.script)].filter(hasPortuguese);
    expect(leftovers).toEqual([]);
    // The check itself finds Portuguese in the original frontend.
    expect(scriptStrings(source.script).some(hasPortuguese)).toBe(true);
  });

  it("formats numbers and dates the English way", () => {
    expect(english.script).not.toContain('"pt-BR"');
    expect(english.script).toContain('toLocaleString("en-US"');
    expect(english.html).toContain(">8,192 tokens<");
  });
});
