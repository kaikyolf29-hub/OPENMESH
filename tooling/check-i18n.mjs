#!/usr/bin/env node
// Fails when user-facing text is hardcoded instead of coming from packages/i18n (AGENTS.md section 6).
//
// Flags:
//  - JSX text with letters, and JSX string attributes users read (title, placeholder, alt, aria-label...);
//  - string/template literals with letters passed straight to console.* or process.stdout/stderr.write.
// Escape hatch for a deliberate exception: put `i18n-ignore` in a comment on that line or the line above.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";

const USER_FACING_ATTRS = new Set([
  "title",
  "placeholder",
  "alt",
  "aria-label",
  "aria-description",
  "label",
  "tooltip",
  "description",
]);
const CONSOLE_METHODS = new Set(["log", "info", "warn", "error", "debug"]);
const HAS_LETTER = /\p{L}/u;

function isOutputCall(callee) {
  if (callee?.type !== "MemberExpression" || callee.property?.type !== "Identifier") return false;
  const obj = callee.object;
  if (obj.type === "Identifier" && obj.name === "console") return CONSOLE_METHODS.has(callee.property.name);
  // process.stdout.write / process.stderr.write
  return (
    callee.property.name === "write" &&
    obj.type === "MemberExpression" &&
    obj.object?.type === "Identifier" &&
    obj.object.name === "process" &&
    obj.property?.type === "Identifier" &&
    (obj.property.name === "stdout" || obj.property.name === "stderr")
  );
}

function literalHasText(node) {
  if (!node) return false;
  if (node.type === "StringLiteral") return HAS_LETTER.test(node.value);
  if (node.type === "TemplateLiteral") return node.quasis.some((q) => HAS_LETTER.test(q.value.cooked ?? ""));
  return false;
}

function walk(node, visit) {
  if (!node || typeof node.type !== "string") return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end" || key === "extra") continue;
    const value = node[key];
    if (Array.isArray(value)) for (const child of value) walk(child, visit);
    else if (value && typeof value === "object" && typeof value.type === "string") walk(value, visit);
  }
}

/** Returns `{ line, text }` for every hardcoded user-facing string in `code`. */
export function findHardcodedStrings(code, filename = "file.tsx") {
  const ast = parse(code, {
    sourceType: "module",
    plugins: ["typescript", ...(filename.endsWith(".tsx") ? ["jsx"] : [])],
    errorRecovery: true,
  });
  const ignored = new Set();
  for (const c of ast.comments ?? []) {
    if (c.value.includes("i18n-ignore")) {
      ignored.add(c.loc.start.line);
      ignored.add(c.loc.end.line + 1);
    }
  }
  const found = [];
  const report = (node, text) => {
    const line = node.loc.start.line;
    if (!ignored.has(line)) found.push({ line, text: text.trim().slice(0, 60) });
  };
  walk(ast.program, (node) => {
    if (node.type === "JSXText" && HAS_LETTER.test(node.value)) report(node, node.value);
    if (node.type === "JSXAttribute" && node.name?.type === "JSXIdentifier") {
      const name = node.name.name;
      if (
        USER_FACING_ATTRS.has(name) &&
        node.value?.type === "StringLiteral" &&
        HAS_LETTER.test(node.value.value)
      ) {
        report(node, `${name}="${node.value.value}"`);
      }
    }
    if (node.type === "CallExpression" && isOutputCall(node.callee)) {
      const arg = node.arguments[0];
      if (literalHasText(arg)) report(node, code.slice(arg.start, arg.end));
    }
  });
  return found;
}

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (
      /\.(ts|tsx|mts)$/.test(entry) &&
      !/\.(test|spec)\.tsx?$/.test(entry) &&
      !entry.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

function main() {
  const root = join(fileURLToPath(import.meta.url), "..", "..");
  const files = [];
  for (const group of ["packages", "apps"]) {
    for (const pkg of readdirSync(join(root, group))) {
      const src = join(root, group, pkg, "src");
      try {
        if (statSync(src).isDirectory()) files.push(...sourceFiles(src));
      } catch {
        // package without src/
      }
    }
  }
  let problems = 0;
  for (const file of files) {
    for (const hit of findHardcodedStrings(readFileSync(file, "utf8"), file)) {
      problems++;
      console.error(`${relative(root, file)}:${hit.line}  hardcoded user-facing text: ${hit.text}`);
    }
  }
  if (problems > 0) {
    console.error(
      `\n${problems} hardcoded string(s). Move them to packages/i18n/locales/{en,pt}.json and use t().`,
    );
    process.exit(1);
  }
  console.log(`i18n check: ${files.length} files, no hardcoded user-facing text.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
