import { expect, test } from "@playwright/test";

test("downloads, loads and benchmarks a catalog model", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("openmesh-locale", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Catalog", exact: true }).click();

  const model = page.getByRole("listitem").filter({ hasText: "Qwen3 8B" });
  await expect(model.getByText("GGUF Q4_K_M", { exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Download", exact: true }).click();
  await expect(model.getByText("Installed", { exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Load model" }).click();
  await expect(model.getByText("Loaded", { exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Test speed" }).click();
  await expect(model.getByText("Vulkan · 30.6 tokens/s")).toBeVisible();
});

test("a published model leads to its API in Connect", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("openmesh-locale", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  await page.getByRole("button", { name: "On this computer" }).click();
  const model = page.getByRole("listitem").filter({ hasText: "HY-MT1.5-1.8B" });
  await model.getByRole("button", { name: "Publish API" }).click();
  await expect(page.getByRole("checkbox", { name: /HY-MT1.5-1.8B/ })).toBeChecked();
  await page.getByRole("button", { name: "Create publication key" }).click();
  await expect(page.getByText("Your API is ready")).toBeVisible();

  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  await page.getByRole("button", { name: "On this computer" }).click();
  await expect(model.getByText("API published")).toBeVisible();
  await model.getByRole("button", { name: "View API" }).click();
  await expect(page.locator("pre").filter({ hasText: "hy-mt1.5-1.8b" })).toBeVisible();
});

test("an expert model is split and asks for a long context with two switches", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("openmesh-locale", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  await page.getByRole("button", { name: "On this computer" }).click();
  const model = page.getByRole("listitem").filter({ hasText: "Qwen4 35B-A3B" });
  const split = model.getByRole("checkbox", { name: "Split mode" });
  const context = model.getByRole("checkbox", { name: "Long context (98K tokens)" });
  await expect(context).toBeDisabled();
  await split.check();
  await expect(split).toBeChecked();
  await context.check();
  await expect(context).toBeChecked();
  // Off means off: the long context only exists in split mode.
  await split.uncheck();
  await expect(context).not.toBeChecked();
  // Models without experts have nothing to split.
  const plain = page.getByRole("listitem").filter({ hasText: "HY-MT1.5-1.8B" });
  await expect(plain.getByRole("checkbox")).toHaveCount(0);
});
