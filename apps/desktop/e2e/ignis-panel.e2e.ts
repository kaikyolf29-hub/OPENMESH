import { expect, type Page, test } from "@playwright/test";

test("only the desktop exposes the bundled Ignis dashboard", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".mesh-nav")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ignis", exact: true })).toHaveCount(0);
  await expect(page.locator('iframe[title="Ignis"]')).toHaveCount(0);
});

type Labels = (typeof LABELS)[keyof typeof LABELS];

// Text of the bundled Ignis dashboard in each app language (the English copy is built by
// scripts/ignis-english.mjs). Data from the mocked engine stays as the engine sends it.
const LABELS = {
  pt: {
    page: "/ignis/index.html",
    sections: "Seções",
    models: "Modelos",
    openModelsFolder: "Abrir a pasta de modelos",
    voice: "Voz",
    transcription: "Transcrição",
    engine: "Motor",
    pause: "Pausar",
    paused: "Pausado",
    resume: "Retomar",
  },
  en: {
    page: "/ignis/index.en.html",
    sections: "Sections",
    models: "Models",
    openModelsFolder: "Open the models folder",
    voice: "Voice",
    transcription: "Transcription",
    engine: "Engine",
    pause: "Pause",
    paused: "Paused",
    resume: "Resume",
  },
} as const;

async function openIgnis(page: Page, locale: keyof typeof LABELS) {
  await page.addInitScript((locale) => {
    if (window !== window.top) return;
    localStorage.setItem("openmesh-locale", locale);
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
              locale,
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
  }, locale);
  await page.goto("/");
  await page.getByRole("button", { name: "Ignis", exact: true }).click();
}

async function useBridge(page: Page, text: Labels) {
  const iframe = page.locator('iframe[title="Ignis"]');
  await expect(iframe).toHaveAttribute("src", text.page);
  await expect(iframe).toHaveAttribute("sandbox", /\ballow-scripts\b/);
  await expect(iframe).not.toHaveAttribute("sandbox", /\ballow-same-origin\b/);
  const ignis = page.frameLocator('iframe[title="Ignis"]');
  const menu = ignis.getByRole("navigation", { name: text.sections });
  await expect(ignis.getByRole("heading", { name: "RX 580 de teste" })).toBeVisible();

  await menu.getByRole("button", { name: text.models }).click();
  await expect(ignis.locator("#instalados")).toContainText("Modelo de teste");
  await ignis.locator("#mais-opcoes summary").click();
  await ignis.getByRole("button", { name: text.openModelsFolder }).click();
  await expect(page.locator("html")).toHaveAttribute("data-ignis-folder", "modelos");
  await menu.getByRole("button", { name: text.voice }).click();
  await expect(ignis.locator("#voz-estado")).toContainText(text.transcription);
  await menu.getByRole("button", { name: text.engine }).click();
  await expect(ignis.getByRole("radiogroup", { name: text.engine })).toContainText("Vulkan");
  await ignis.getByRole("button", { name: "huggingface.co/settings/tokens", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-ignis-link",
    "https://huggingface.co/settings/tokens",
  );
  await menu.getByRole("button", { name: "Status" }).click();
  await ignis.getByRole("button", { name: text.pause, exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-ignis-action", "/motor/pausar");
  await expect(ignis.getByRole("heading", { name: text.paused })).toBeVisible();
  await ignis.getByRole("button", { name: text.resume, exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-ignis-action", "/motor/retomar");
  await expect(ignis.getByRole("button", { name: text.pause, exact: true })).toBeVisible();
}

for (const locale of ["pt", "en"] as const) {
  test(`the Ignis dashboard uses the desktop bridge for its panels and actions (${locale})`, async ({
    page,
  }) => {
    await openIgnis(page, locale);
    await useBridge(page, LABELS[locale]);
  });
}

test("the Ignis dashboard follows the app language", async ({ page }) => {
  await openIgnis(page, "en");
  const ignis = page.frameLocator('iframe[title="Ignis"]');
  await expect(ignis.getByRole("navigation", { name: "Sections" })).toContainText("Models");
  await expect(ignis.locator("html")).toHaveAttribute("lang", "en");
  await page.locator(".mesh-language select").selectOption("pt");
  await expect(page.locator('iframe[title="Ignis"]')).toHaveAttribute("src", "/ignis/index.html");
  await expect(ignis.getByRole("navigation", { name: "Seções" })).toContainText("Modelos");
});
