import { expect, test } from "@playwright/test";

test("only the desktop exposes the bundled Ignis dashboard", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".mesh-nav")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ignis", exact: true })).toHaveCount(0);
  await expect(page.locator('iframe[title="Ignis"]')).toHaveCount(0);
});

test("the Ignis dashboard uses the desktop bridge for its panels and actions", async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    Object.defineProperty(navigator, "userAgent", { value: "Windows NT 10.0" });
    Object.defineProperty(window, "isTauri", { value: true });
    let paused = false;
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        metadata: { currentWindow: { label: "main" } },
        invoke: async (
          command: string,
          args?: {
            input?: { operation: string; method?: string; path?: string; which?: string; url?: string };
          },
        ) => {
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
              engine: { kind: "ignis", phase: paused ? "paused" : "ready" },
            };
          }
          if (command !== "ignis_panel") return undefined;
          const { operation, method, path, which, url } = args?.input ?? {};
          if (operation === "openFolder") document.documentElement.dataset.ignisFolder = which;
          if (operation === "openLink") document.documentElement.dataset.ignisLink = url;
          if (operation !== "api") return undefined;
          if (method === "POST") {
            document.documentElement.dataset.ignisAction = path;
            if (path === "/motor/pausar") paused = true;
            if (path === "/motor/retomar") paused = false;
            return { status: 200, corpo: { ok: true } };
          }
          const audioFamily = { motores: [], falta_baixar: 0, preparado: false };
          const responses: Record<string, unknown> = {
            "/motor/estado": {
              fase: paused ? "pausado" : "pronto",
              pausado: paused,
              porta: 43180,
              detectado: true,
              placa: { nome: "RX 580 de teste", fabricante: "amd", vram_total_mb: 8192 },
              app: { versao: "0.5.1" },
              tarefas: [],
              teste: { resultados: [] },
              api: { rodando: true, endereco: "http://127.0.0.1:43180/v1" },
              avisos: [],
              requisicoes_ativas: 0,
            },
            "/motor/motores": {
              candidatos: [{ variante: "windows-vulkan", nome: "Vulkan", disponivel: true, instalado: true }],
              llama_cpp: { versao: "fixture" },
            },
            "/motor/modelos": {
              instalados: [
                { id: "local-fixture", nome: "Modelo de teste", origem: { tipo: "arquivo" }, existe: true },
              ],
              catalogo: [],
              tarefas: [],
            },
            "/motor/config": { porta: 43180, descarregar_apos_seg: 300, contexto_automatico: true },
            "/motor/hf/conta": { configurado: false },
            "/motor/audio": { voz: audioFamily, transcricao: audioFamily, vozes: [] },
          };
          return { status: 200, corpo: path ? (responses[path] ?? {}) : {} };
        },
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Ignis", exact: true }).click();

  const iframe = page.locator('iframe[title="Ignis"]');
  await expect(iframe).toHaveAttribute("src", "/ignis/index.html");
  await expect(iframe).toHaveAttribute("sandbox", /\ballow-scripts\b/);
  await expect(iframe).not.toHaveAttribute("sandbox", /\ballow-same-origin\b/);
  const ignis = page.frameLocator('iframe[title="Ignis"]');
  const menu = ignis.getByRole("navigation", { name: "Seções" });
  await expect(ignis.getByRole("heading", { name: "RX 580 de teste" })).toBeVisible();

  await menu.getByRole("button", { name: "Modelos" }).click();
  await expect(ignis.locator("#instalados")).toContainText("Modelo de teste");
  await ignis.locator("#mais-opcoes summary").click();
  await ignis.getByRole("button", { name: "Abrir a pasta de modelos" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-ignis-folder", "modelos");
  await menu.getByRole("button", { name: "Voz" }).click();
  await expect(ignis.locator("#voz-estado")).toContainText("Transcrição");
  await menu.getByRole("button", { name: "Motor" }).click();
  await expect(ignis.getByRole("radiogroup", { name: "Motor" })).toContainText("Vulkan");
  await ignis.getByRole("button", { name: "huggingface.co/settings/tokens", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-ignis-link",
    "https://huggingface.co/settings/tokens",
  );
  await menu.getByRole("button", { name: "Status" }).click();
  await ignis.getByRole("button", { name: "Pausar", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-ignis-action", "/motor/pausar");
  await expect(ignis.getByRole("heading", { name: "Pausado" })).toBeVisible();
  await ignis.getByRole("button", { name: "Retomar", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-ignis-action", "/motor/retomar");
  await expect(ignis.getByRole("button", { name: "Pausar", exact: true })).toBeVisible();
});
