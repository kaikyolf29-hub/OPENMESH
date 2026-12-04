import { describe, expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import pt from "../locales/pt.json" with { type: "json" };
import { detectLocale, getLocale, isLocale, setLocale, t } from "../src/index.js";

function leafKeys(node: unknown, prefix = ""): string[] {
  if (typeof node === "string") return [prefix];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    leafKeys(v, prefix ? `${prefix}.${k}` : k),
  );
}

function assertSorted(node: unknown, path = "<root>"): void {
  if (typeof node !== "object" || node === null) return;
  const keys = Object.keys(node);
  expect(keys, `keys under ${path} must be sorted`).toEqual([...keys].sort());
  for (const [k, v] of Object.entries(node)) assertSorted(v, `${path}.${k}`);
}

describe("locale catalogs", () => {
  it("pt.json has exactly the same keys as en.json", () => {
    expect(leafKeys(pt).sort()).toEqual(leafKeys(en).sort());
  });

  it("no translation is empty", () => {
    for (const catalog of [en, pt]) {
      for (const key of leafKeys(catalog)) {
        const value = key.split(".").reduce<unknown>((n, p) => (n as Record<string, unknown>)[p], catalog);
        expect(String(value).trim(), key).not.toBe("");
      }
    }
  });

  it("never uses dots inside a key (they separate path segments)", () => {
    const check = (node: unknown, path: string) => {
      if (typeof node !== "object" || node === null) return;
      for (const [k, v] of Object.entries(node)) {
        expect(k.includes("."), `${path}.${k}`).toBe(false);
        check(v, `${path}.${k}`);
      }
    };
    check(en, "en");
    check(pt, "pt");
  });

  it("keeps keys in alphabetical order to reduce merge conflicts", () => {
    assertSorted(en);
    assertSorted(pt);
  });

  it("uses the same {placeholders} in both languages", () => {
    const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of leafKeys(en)) {
      const get = (c: unknown) =>
        String(key.split(".").reduce<unknown>((n, p) => (n as Record<string, unknown>)[p], c));
      expect(placeholders(get(pt)), key).toEqual(placeholders(get(en)));
    }
  });
});

describe("t()", () => {
  it("defaults to English", () => {
    expect(getLocale()).toBe("en");
    expect(t("effort.deep.label")).toBe("Deep");
  });

  it("translates effort levels to Portuguese, keeping Instant and Max in English", () => {
    expect(t("effort.deep.label", undefined, "pt")).toBe("Profundo");
    expect(t("effort.balanced.label", undefined, "pt")).toBe("Equilibrado");
    expect(t("effort.instant.label", undefined, "pt")).toBe("Instant");
    expect(t("effort.instant.tooltip", undefined, "pt")).toBe("Instantâneo");
    expect(t("effort.max.label", undefined, "pt")).toBe("Max");
  });

  it("switches the current locale", () => {
    setLocale("pt");
    try {
      expect(t("effort.deep.label")).toBe("Profundo");
    } finally {
      setLocale("en");
    }
  });

  it("interpolates parameters and leaves unknown ones visible", () => {
    expect(t("config.fileNotFound", { path: "/tmp/x.json" })).toBe("Config file not found: /tmp/x.json");
    expect(t("config.fileNotFound")).toBe("Config file not found: {path}");
  });
});

describe("locale helpers", () => {
  it("detects Portuguese system tags and falls back to English", () => {
    expect(detectLocale("pt-BR")).toBe("pt");
    expect(detectLocale("pt_PT.UTF-8")).toBe("pt");
    expect(detectLocale("en-US")).toBe("en");
    expect(detectLocale("fr-FR")).toBe("en");
    expect(detectLocale(undefined)).toBe("en");
  });

  it("validates locale values", () => {
    expect(isLocale("pt")).toBe(true);
    expect(isLocale("es")).toBe(false);
  });
});
