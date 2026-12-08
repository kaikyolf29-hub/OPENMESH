import { expect, test } from "@playwright/test";

test("downloads, loads and benchmarks a catalog model", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("openmesh-locale", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Catalog", exact: true }).click();

  const model = page.getByRole("listitem").filter({ hasText: "Qwen3 8B" });
  await expect(model.getByText("Text · GGUF", { exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Download", exact: true }).click();
  await expect(model.getByText("Installed", { exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Load model" }).click();
  await expect(model.getByText("Loaded", { exact: true })).toBeVisible();
  await model.getByRole("button", { name: "Test speed" }).click();
  await expect(model.getByText("Vulkan · 30.6 tokens/s")).toBeVisible();
});
