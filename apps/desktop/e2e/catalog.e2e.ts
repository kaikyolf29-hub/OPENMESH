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

test("the optimizer shows what it will close and never offers the app that uses OpenMesh", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("openmesh-locale", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Catalog", exact: true }).click();
  const optimizer = page.getByRole("region", { name: "Optimize this PC" });
  const toggle = optimizer.getByRole("checkbox", { name: "Optimize this PC" });
  const app = (name: string) => optimizer.getByRole("checkbox", { name });
  await expect(toggle).not.toBeChecked();

  await toggle.click();
  await expect(app("Google Chrome")).toBeChecked();
  // Opening the list saves nothing.
  await expect(page.getByText("Changes saved")).toHaveCount(0);
  await expect(app("Radeon Software")).not.toBeChecked();
  // Named by its window: the program itself only says Electron.
  await expect(app("Valkode")).toBeDisabled();
  await expect(app("Valkode")).not.toBeChecked();
  await app("ChatGPT").uncheck();
  await expect(optimizer.getByText("The ticked apps use 2.8 GB of RAM.")).toBeVisible();
  await optimizer.getByRole("button", { name: "Close the ticked apps" }).click();
  await expect(page.getByText("Changes saved")).toBeVisible();
  await expect(
    optimizer.getByText("Closed Google Chrome, Microsoft Edge, and Windows Widgets and freed about 2.8 GB."),
  ).toBeVisible();
  await expect(toggle).toBeChecked();

  // What was kept stays kept the next time.
  await optimizer.getByRole("button", { name: "Choose apps" }).click();
  await expect(app("ChatGPT")).not.toBeChecked();
  await optimizer.getByRole("button", { name: "Cancel" }).click();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(optimizer.getByRole("button", { name: "Choose apps" })).toHaveCount(0);
});
