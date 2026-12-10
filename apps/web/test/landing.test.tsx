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
    { locale: "en", browserLanguage: "en-US", price: "US$ 19", runAnyway: "Run anyway" },
    { locale: "pt", browserLanguage: "pt-BR", price: "R$ 79", runAnyway: "Executar assim mesmo" },
  ] as const)(
    "renders every section in $locale with no missing keys",
    async ({ locale, browserLanguage, price, runAnyway }) => {
      vi.stubGlobal("navigator", { language: browserLanguage });
      const html = await render(locale);
      for (const id of ["how", "features", "pricing", "faq"]) expect(html).toContain(`id="${id}"`);
      // An untranslated key renders as its dotted path.
      expect(html).not.toMatch(/web\.landing\.|virtualModel\./);
      expect(html.match(/<details>/g)).toHaveLength(8);
      expect(html).toContain(price);
      // The unsigned Windows installer: the FAQ tells buyers how to get past SmartScreen.
      expect(html).toContain(runAnyway);
    },
  );

  it.each(["en", "pt"] as const)("links the native capture and API contract in %s", async (locale) => {
    const html = await render(locale);
    expect(html).toContain(`/desktop/hardware.${locale}.png`);
    expect(html).toContain('href="/openmesh-provider.json"');
    expect(html.match(/aria-pressed=/g)).toHaveLength(3);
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
