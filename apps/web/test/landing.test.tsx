import type { Locale } from "@openmesh/i18n";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasSession } from "../src/api.js";
import { parseManifest } from "../src/downloads.js";
import en from "../src/en.json" with { type: "json" };
import { initializeSiteLanguage, preferredLocale, saveLocale } from "../src/language.js";
import pt from "../src/pt.json" with { type: "json" };
import { Landing } from "../src/site.js";

async function render(locale: Locale) {
  await initializeSiteLanguage(locale);
  return renderToString(<Landing />);
}

describe("landing page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { locale: "en", browserLanguage: "en-US", price: "US$ 19", runAnyway: "Run anyway" },
    { locale: "pt", browserLanguage: "pt-BR", price: "R$ 79", runAnyway: "Executar assim mesmo" },
  ] as const)(
    "renders every section in $locale with no missing keys",
    async ({ locale, browserLanguage, price, runAnyway }) => {
      vi.stubGlobal("navigator", { language: browserLanguage });
      const html = await render(locale);
      for (const id of ["downloads", "how", "tests", "features", "pricing", "faq"])
        expect(html).toContain(`id="${id}"`);
      // An untranslated key renders as its dotted path.
      expect(html).not.toMatch(/web\.landing\.|virtualModel\.|site:/);
      expect(html.match(/<details class="site-question">/g)).toHaveLength(8);
      expect(html).toContain(price);
      expect(html).not.toContain(runAnyway);
      expect(html).toContain("SHA-256");
      for (const platform of ["windows", "linux", "linux-deb"]) {
        expect(html).toContain(`href="/download/${platform}"`);
      }
      expect(html).toContain('href="#downloads"');
      expect(html).toContain("RX 580 2048SP");
      expect(html).toContain("Ryzen 5 5500");
      expect(html).toContain(locale === "pt" ? "21,49" : "21.49");
      expect(html).toContain("0.4.4");
      expect(html).toContain("11473/v1");
      expect(html).toContain("11471/v1");
      expect(html).toContain("Qwen4 35B-A3B");
    },
  );

  it.each(["en", "pt"] as const)("links the Desktop screens and API contract in %s", async (locale) => {
    const html = await render(locale);
    expect(html).toContain(`/desktop/catalog.${locale}.png`);
    expect(html).toContain('href="/openmesh-provider.json"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
  });

  it("marks Pro-only rows as not included in Core", async () => {
    const html = await render("en");
    expect(html.match(/Not included/g)).toHaveLength(6);
    expect(html.match(/>Included</g)).toHaveLength(14);
  });

  it("includes the local key in the connection examples", async () => {
    const html = await render("en");
    expect(html).toContain("ANTHROPIC_AUTH_TOKEN");
    expect(html).toContain("OPENMESH_API_KEY");
    expect(html).toContain("api_key=");
  });
});

describe("download manifest", () => {
  const windows = {
    name: "OpenMesh-0.3.3-windows-x64-setup.exe",
    size: 33750871,
    sha256: "a".repeat(64),
    key: "ignored",
  };
  it("takes metadata only from the installer matching the platform", () => {
    expect(parseManifest({ files: { windows, linux: windows } })).toEqual({
      windows: { version: "0.3.3", size: windows.size, sha256: windows.sha256 },
    });
  });
  it("drops invalid or unavailable metadata without losing the other links", () => {
    for (const entry of [
      null,
      { ...windows, size: -1 },
      { ...windows, sha256: "invalid" },
      { ...windows, name: `https://example.invalid/${windows.name}` },
    ]) {
      expect(parseManifest({ files: { windows: entry } })).toEqual({});
    }
    expect(parseManifest(null)).toEqual({});
  });
});

describe("public site and account entry", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("keeps both site catalogs complete with matching placeholders", () => {
    const keys = (value: unknown, path = ""): string[] => {
      if (typeof value === "string") {
        expect(value.trim().length).toBeGreaterThan(0);
        return [path + (value.match(/\{\w+\}/g) ?? []).sort().join(",")];
      }
      if (!value || typeof value !== "object") throw new Error(path);
      return Object.entries(value)
        .flatMap(([k, v]) => keys(v, `${path}.${k}`))
        .sort();
    };
    expect(keys(pt)).toEqual(keys(en));
  });
  it("can read the browser locale and switch languages without writable storage", () => {
    vi.stubGlobal("navigator", { language: "pt-BR" });
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    });
    expect(preferredLocale()).toBe("pt");
    expect(() => saveLocale("en")).not.toThrow();
  });
  it("uses a guest-safe session endpoint before asking for private account data", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(null))
      .mockResolvedValueOnce(Response.json({ user: {} }));
    vi.stubGlobal("fetch", fetch);
    expect(await hasSession()).toBe(false);
    expect(await hasSession()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/get-session",
      expect.objectContaining({ cache: "no-store", credentials: "same-origin" }),
    );
  });
  it("does not treat a service failure as a signed-out session", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 503 })));
    await expect(hasSession()).rejects.toBe("http_503");
  });
  it("downloads the same five b12271 profiles and all three metrics as CSV", async () => {
    const html = await render("pt");
    const csv = decodeURIComponent(html.match(/data:text\/csv;charset=utf-8,([^"]+)/)?.[1] ?? "");
    expect(csv.trim().split("\r\n")).toHaveLength(6);
    expect(csv).toContain("0.3.2,0.5.1,b12271,Qwen3 4B Instruct Q4_K_M,RX 580,187.78,164.96,21.49");
    expect(csv).toContain("Qwen3 0.6B Q4_K_M,CPU,322.53,224.85,67.57");
  });
});
