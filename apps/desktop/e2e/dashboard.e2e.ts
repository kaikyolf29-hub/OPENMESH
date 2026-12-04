import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

type Catalog = Record<string, string>;
const LOCALES = ["en", "pt"] as const;
const VIEWS = [
  "overview",
  "providers",
  "catalog",
  "history",
  "budget",
  "studio",
  "connect",
  "settings",
] as const;

function flatten(tree: Record<string, unknown>, prefix = "", out: Catalog = {}): Catalog {
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === "string") out[prefix + key] = value;
    else flatten(value as Record<string, unknown>, `${prefix}${key}.`, out);
  }
  return out;
}
const read = (locale: string): Catalog =>
  flatten(
    JSON.parse(
      readFileSync(new URL(`../../../packages/i18n/locales/${locale}.json`, import.meta.url), "utf8"),
    ),
  );
const catalogs = { en: read("en"), pt: read("pt") };
const keys = Object.keys(catalogs.en);
// English sentences that must never show on a Portuguese screen (hardcoded or untranslated text).
const englishOnly = keys
  .map((k) => catalogs.en[k] as string)
  .filter(
    (v, i) => v !== catalogs.pt[keys[i] as string] && v.length >= 12 && v.includes(" ") && !v.includes("{"),
  );

/** Every text a person can see or hear, screen-reader-only text included, plus labels and titles. */
const visibleText = (page: Page) =>
  page.evaluate(() => {
    const attrs = [...document.querySelectorAll("[aria-label],[title],[placeholder],[alt]")].flatMap((el) =>
      ["aria-label", "title", "placeholder", "alt"].map((a) => el.getAttribute(a) ?? ""),
    );
    return [document.body.textContent ?? "", ...attrs].join("\n");
  });

async function open(page: Page, locale: string): Promise<string[]> {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await page.addInitScript((l) => localStorage.setItem("openmesh-locale", l), locale);
  await page.goto("/");
  return errors;
}

for (const locale of LOCALES) {
  test(`every screen is fully translated (${locale})`, async ({ page }) => {
    const catalog = catalogs[locale];
    expect(englishOnly.length).toBeGreaterThan(50); // the English-text check has something to find
    const errors = await open(page, locale);
    await expect(page.locator("html")).toHaveAttribute("lang", locale === "pt" ? "pt-BR" : "en");
    for (const view of VIEWS) {
      const label = catalog[`ui.nav.${view}`] as string;
      await page.locator(".mesh-nav button", { hasText: label }).click();
      await expect(page.locator("h1")).toHaveText(label);
      const text = await visibleText(page);
      const rawKeys = keys.filter((k) => k.includes(".") && text.includes(k));
      expect(rawKeys, `raw i18n keys on ${view}`).toEqual([]);
      if (locale === "pt") {
        const english = englishOnly.filter((s) => text.includes(s));
        expect(english, `English text on the Portuguese ${view} screen`).toEqual([]);
      }
    }
    expect(errors).toEqual([]);
  });
}

test("switches language instantly without losing the screen", async ({ page }) => {
  await open(page, "en");
  await page.locator(".mesh-nav button", { hasText: catalogs.en["ui.nav.budget"] as string }).click();
  await page.locator(".mesh-language select").selectOption("pt");
  await expect(page.locator("h1")).toHaveText(catalogs.pt["ui.nav.budget"] as string);
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  expect(await page.evaluate(() => localStorage.getItem("openmesh-locale"))).toBe("pt");
});

test("creates and edits spending limits and shows the 80% alert", async ({ page }) => {
  const en = catalogs.en;
  await open(page, "en");
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.budget"] as string }).click();
  await expect(page.getByRole("status")).toHaveText(
    (en["ui.budget.threshold"] as string).replace("{threshold}", "80"),
  );
  await page.getByRole("button", { name: en["ui.budget.add"] as string }).click();
  const second = page.locator("section.mesh-panel").nth(1);
  await second.getByLabel(en["ui.budget.scope"] as string).selectOption("virtual_model");
  await second.getByLabel(en["ui.budget.target"] as string).selectOption("mesh-pro");
  await second.getByRole("spinbutton", { name: en["ui.budget.limit"] as string }).fill("2.5");
  await page.getByRole("button", { name: en["ui.action.save"] as string }).click();
  await expect(page.getByText(en["ui.common.saved"] as string)).toBeVisible();
  await expect(second.getByRole("spinbutton", { name: en["ui.budget.limit"] as string })).toHaveValue("2.5");
  await expect(page.locator("section.mesh-panel")).toHaveCount(2);
});

test("makes a video in the Studio and shows it when done", async ({ page }) => {
  const en = catalogs.en;
  await open(page, "en");
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.providers"] as string }).click();
  await page.locator("input[name=id]").fill("fal-main");
  await page.locator("input[name=label]").fill("fal");
  await page.locator("select[name=provider]").selectOption("fal");
  await page.locator("input[name=secret]").fill("fal-preview-key");
  await page.locator("form.mesh-form button.mesh-primary").click();
  await expect(page.getByRole("button", { name: "fal", exact: true })).toBeVisible();
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.studio"] as string }).click();
  await page.locator("textarea").fill("a red fox running in the snow");
  await page.getByRole("button", { name: en["ui.studio.generate"] as string }).click();
  await expect(page.getByText(en["ui.studio.status.succeeded"] as string)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("video")).toHaveAttribute("src", /fal\.media/);
});

test("signs in to the OpenMesh account and brings the Pro license", async ({ page }) => {
  const en = catalogs.en;
  await open(page, "en");
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.settings"] as string }).click();
  await page.locator("input[type=email]").fill("ana@example.com");
  await page.locator("input[autocomplete=current-password]").fill("correct horse");
  await page.getByRole("button", { name: en["ui.account.signIn"] as string }).click();
  await expect(page.getByText("Signed in as preview@openmesh.dev")).toBeVisible();
  await expect(page.getByText(en["ui.license.active"] as string)).toBeVisible();
});
