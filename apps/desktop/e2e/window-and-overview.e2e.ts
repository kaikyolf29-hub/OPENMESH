import { expect, test } from "@playwright/test";

test("Windows caption uses native window commands and engine readings can be paused", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Windows NT 10.0" });
    localStorage.setItem("openmesh-locale", "pt");
    let maximized = false;
    Object.defineProperty(window, "isTauri", { value: true });
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        metadata: { currentWindow: { label: "main" } },
        invoke: async (command: string) => {
          if (command === "snapshot") {
            return {
              online: true,
              port: 11471,
              hasLocalKey: false,
              locale: "pt",
              inspector: false,
              license: "unavailable",
              providers: [],
              profiles: {},
              engine: {
                kind: "ignis",
                phase: "ready",
                gpu: "AMD Radeon",
                engine: "Vulkan",
                cpuPercent: Number(document.documentElement.dataset.cpu ?? 12),
              },
            };
          }
          if (command === "plugin:window|is_maximized") return maximized;
          if (command === "plugin:window|toggle_maximize") {
            maximized = !maximized;
            window.dispatchEvent(new Event("resize"));
          }
          document.documentElement.dataset.windowAction = command;
        },
      },
    });
  });
  await page.goto("/");
  await expect(page.getByText("Nenhuma requisição ainda.")).toBeVisible();
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-window-action", "plugin:window|set_decorations");
  await page.getByRole("button", { name: "Maximizar" }).press("Enter");
  await page.getByRole("button", { name: "Restaurar" }).click();
  await expect(page.getByRole("button", { name: "Maximizar" })).toBeVisible();
  await page.getByRole("button", { name: "Minimizar" }).click();
  await expect(html).toHaveAttribute("data-window-action", "plugin:window|minimize");
  await page.getByRole("button", { name: "Fechar" }).click();
  await expect(html).toHaveAttribute("data-window-action", "plugin:window|close");

  const live = page.getByRole("switch", { name: "Ao vivo" });
  await live.uncheck();
  await expect(page.getByText("AMD Radeon")).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.cpu = "45";
  });
  // Changing the language requests a fresh snapshot while readings are paused.
  await page.locator(".mesh-language select").selectOption("en");
  await expect(page.getByText("12 %")).toBeVisible();
  await expect(page.getByText("45 %")).toHaveCount(0);
  await page.getByRole("switch", { name: "Live" }).check();
  await expect(page.getByText("45 %")).toBeVisible();
  await page.setViewportSize({ width: 400, height: 650 });
  await expect(page.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
});

test("browser preview keeps its own frame and shows the complete last route", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".mesh-titlebar")).toHaveCount(0);
  const lastRoute = page.locator(".mesh-route");
  await expect(lastRoute.getByText("Mesh Go")).toBeVisible();
  await expect(lastRoute.getByText("Qwen3 4B")).toBeVisible();
  await expect(lastRoute.getByText("Ignis")).toBeVisible();
  await page.getByRole("switch", { name: "Live" }).uncheck();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Live" })).not.toBeChecked();
  await expect(lastRoute.getByText("Qwen3 4B")).toBeVisible();
});
