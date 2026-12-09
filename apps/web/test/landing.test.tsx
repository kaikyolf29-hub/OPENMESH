import type { Locale } from "@openmesh/i18n";
import { initializeDashboardLanguage } from "@openmesh/ui";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Landing } from "../src/site.js";

async function render(locale: Locale) {
  await initializeDashboardLanguage(locale);
  return renderToString(<Landing />);
}

describe("landing page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { locale: "en", browserLanguage: "en-US", price: "US$ 39" },
    { locale: "pt", browserLanguage: "pt-BR", price: "R$ 149" },
  ] as const)(
    "renders every section in $locale with no missing keys",
    async ({ locale, browserLanguage, price }) => {
      vi.stubGlobal("navigator", { language: browserLanguage });
      const html = await render(locale);
      for (const id of ["how", "features", "pricing", "faq"]) expect(html).toContain(`id="${id}"`);
      // An untranslated key renders as its dotted path.
      expect(html).not.toMatch(/web\.landing\.|virtualModel\./);
      expect(html.match(/<details>/g)).toHaveLength(7);
      expect(html).toContain(price);
    },
  );

  it("never names the embedded local engine", async () => {
    for (const locale of ["en", "pt"] as const) expect(await render(locale)).not.toMatch(/ignis/i);
  });

  it("marks Pro-only rows as not included in Core", async () => {
    const html = await render("en");
    expect(html.match(/Not included/g)).toHaveLength(6);
    expect(html.match(/>Included</g)).toHaveLength(14);
  });

  it("includes the local key in the connection examples", async () => {
    const html = await render("en");
    expect(html).toContain("ANTHROPIC_AUTH_TOKEN");
    expect(html).toContain("api_key=");
  });
});
