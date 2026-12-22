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

test("connects a preset with a key and adds a discovered model to a routing profile", async ({ page }) => {
  const en = catalogs.en;
  await open(page, "en");
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.providers"] as string }).click();
  const form = page.locator("form").first();
  await expect(form.locator("[name=id]")).toBeHidden();
  await expect(form.locator("[name=baseUrl]")).toBeHidden();
  await form.locator("[name=secret]").fill("preview-key");
  await form.getByRole("button", { name: en["ui.provider.connect"] as string }).click();
  const connected = page.locator(".mesh-provider-list li").last();
  await expect(connected.getByRole("combobox")).toBeVisible();
  await connected.getByRole("combobox").selectOption("llama-3.3-70b-versatile");
  await connected.getByRole("button", { name: "Add to Mesh Go profile" }).click();
  const profile = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: en["ui.profile.title"] as string }) });
  await expect(profile.locator(".mesh-candidate").last().getByRole("combobox").last()).toHaveValue(
    "llama-3.3-70b-versatile",
  );
  await profile.getByRole("button", { name: en["ui.action.save"] as string }).click();
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.overview"] as string }).click();
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.providers"] as string }).click();
  await expect(page.locator(".mesh-candidate").last().getByRole("combobox").first()).toHaveValue("groq-2");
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

for (const kind of ["video", "3d"] as const) {
  test(`Studio connects fal.ai and delivers a ${kind} job across navigation`, async ({ page }) => {
    const en = catalogs.en;
    await page.clock.install();
    await open(page, "en");
    const studio = page.locator(".mesh-nav button", { hasText: en["ui.nav.studio"] as string });
    await studio.click();
    const generate = page.getByRole("button", { name: en["ui.studio.generate"] as string });
    await expect(generate).toBeDisabled();
    await page.getByLabel(en["ui.studio.key"] as string).fill("test-key");
    await page.getByRole("button", { name: en["ui.studio.connect"] as string }).click();
    await expect(page.getByLabel(en["ui.studio.account"] as string)).toHaveValue("fal");
    const model = kind === "video" ? "fal-ai/kling-video/v2.6/pro/text-to-video" : "tripo3d/h3.1/text-to-3d";
    await page.getByLabel(en["ui.studio.model"] as string).selectOption(model);
    if (kind === "video") await page.getByLabel(en["ui.studio.duration"] as string).selectOption("10");
    else await page.getByLabel(en["ui.studio.texture"] as string).uncheck();
    await page.getByLabel(en["ui.studio.prompt"] as string).fill("a red fox in the snow");
    await generate.click();
    await expect(page.getByText(en["ui.studio.status.queued"] as string)).toBeVisible();
    await page.locator(".mesh-nav button", { hasText: en["ui.nav.catalog"] as string }).click();
    // The preview queue waits across polls. Advance it while the Studio page is unmounted.
    await page.clock.runFor(13_000);
    await studio.click();
    await expect(page.getByText(en["ui.studio.status.succeeded"] as string)).toBeVisible();
    const url = kind === "video" ? /preview\.mp4/ : /preview\.glb/;
    await expect(page.locator(".mesh-studio-result code")).toHaveText(url);
    if (kind === "video") await expect(page.locator("video")).toHaveAttribute("src", url);
    await expect(page.getByRole("button", { name: en["ui.studio.copyLink"] as string })).toBeVisible();
  });
}

test("publishes an installed model, shows client settings, and revokes its key", async ({ page }) => {
  const en = catalogs.en;
  await open(page, "en");
  await page.locator(".mesh-nav button", { hasText: en["ui.nav.connect"] as string }).click();

  await page.getByRole("button", { name: en["ui.connect.apis.models.title"] as string }).click();
  const publication = page.locator("section").filter({
    has: page.getByRole("heading", { name: en["ui.publish.title"] as string }),
  });
  const create = publication.getByRole("button", { name: en["ui.publish.generate"] as string });
  await expect(create).toBeDisabled();
  await expect(publication.getByRole("checkbox", { name: /Qwen3 8B/ })).toHaveCount(0);
  await publication.getByRole("checkbox", { name: /Qwen3 4B/ }).check();
  await create.click();

  const key = publication.getByText(/^om-pub-preview-/);
  await expect(key).toBeVisible();
  await publication.getByRole("button", { name: en["ui.action.dismiss"] as string }).click();
  await expect(key).toHaveCount(0);
  const client = publication.getByRole("group", { name: en["ui.connect.client"] as string });
  const config = publication.locator("pre");
  await expect(config).toContainText("client.chat.completions.create");
  await client.getByRole("button", { name: en["ui.publish.clientClaude"] as string }).click();
  await expect(config).toContainText("ANTHROPIC_BASE_URL");
  await client.getByRole("button", { name: en["ui.publish.clientCodex"] as string }).click();
  await expect(config).toContainText('wire_api = "responses"');

  await publication.getByRole("button", { name: en["ui.action.revoke"] as string }).click();
  await expect(client).toHaveCount(0);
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
