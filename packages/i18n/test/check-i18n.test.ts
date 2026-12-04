import { describe, expect, it } from "vitest";
import { findHardcodedStrings } from "../../../tooling/check-i18n.mjs";

describe("hardcoded string checker (tooling/check-i18n.mjs)", () => {
  it("flags JSX text and user-facing attributes", () => {
    const code = `export const A = () => <button title="Save changes" className="btn">Save</button>;`;
    const hits = findHardcodedStrings(code, "a.tsx");
    expect(hits.map((h) => h.text)).toEqual(['title="Save changes"', "Save"]);
  });

  it("accepts text that comes from t()", () => {
    const code = `export const A = () => <button title={t("common.save")}>{t("common.save")}</button>;`;
    expect(findHardcodedStrings(code, "a.tsx")).toEqual([]);
  });

  it("flags literals printed to the terminal", () => {
    const code = [
      'console.log("Server started");',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source code under test
      "process.stderr.write(`Failed on port ${port}`);",
      'console.log(t("cli.started"));',
      'console.log("---");',
    ].join("\n");
    expect(findHardcodedStrings(code, "cli.ts").map((h) => h.line)).toEqual([1, 2]);
  });

  it("respects i18n-ignore on the same or previous line", () => {
    const code = [
      'console.log("debug only"); // i18n-ignore',
      "// i18n-ignore",
      'console.log("also ok");',
    ].join("\n");
    expect(findHardcodedStrings(code, "x.ts")).toEqual([]);
  });

  it("ignores non user-facing attributes and whitespace-only JSX text", () => {
    const code = `export const A = () => (\n  <div className="row" data-testid="x">\n    {value}\n  </div>\n);`;
    expect(findHardcodedStrings(code, "a.tsx")).toEqual([]);
  });
});
