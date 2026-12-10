import { expect, type Page, test } from "@playwright/test";

// The Ignis dashboard asks before removing or downloading models. In the sandboxed panel the
// browser's confirm() always answers "no", so these actions must go through the panel dialog.
const NAV = { pt: ["Seções", "Modelos"], en: ["Sections", "Models"] } as const;

async function openModels(page: Page, locale: keyof typeof NAV = "pt") {
  await page.addInitScript((locale) => {
    if (window !== window.top) return;
    localStorage.setItem("openmesh-locale", locale);
    Object.defineProperty(navigator, "userAgent", { value: "Windows NT 10.0" });
    Object.defineProperty(window, "isTauri", { value: true });
    const actions: string[] = [];
    Object.defineProperty(window, "ignisActions", { value: actions });
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        metadata: { currentWindow: { label: "main" } },
        invoke: async (
          command: string,
          args?: { input?: { operation: string; method?: string; path?: string } },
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
              engine: { kind: "ignis", phase: "ready" },
            };
          }
          if (command !== "ignis_panel") return undefined;
          const { operation, method, path } = args?.input ?? {};
          if (operation !== "api") return undefined;
          if (method === "POST") {
            actions.push(path ?? "");
            return { status: 200, corpo: { ok: true, mensagem: "ok" } };
          }
          const audioFamily = { motores: [], falta_baixar: 0, preparado: false };
          const responses: Record<string, unknown> = {
            "/motor/estado": {
              fase: "pronto",
              pausado: false,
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
            "/motor/motores": { candidatos: [], llama_cpp: { versao: "fixture" } },
            "/motor/modelos": {
              instalados: [
                { id: "local-fixture", nome: "Modelo de teste", origem: { tipo: "baixado" }, existe: true },
              ],
              catalogo: [
                {
                  id: "grande-fixture",
                  nome: "Modelo grande",
                  tipo: "conversa",
                  tamanho: 20 * 1024 ** 3,
                  quantizacao: "Q4_K_M",
                  uso: "Modelo grande de teste",
                  licenca: "Apache 2.0",
                  licenca_url: "https://example.com/licenca",
                  recomendado: true,
                  encaixe: "nao-cabe",
                  aviso: "Este modelo não cabe inteiro na placa.",
                  parcial: 0,
                },
              ],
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
  const ignis = page.frameLocator('iframe[title="Ignis"]');
  const [sections, models] = NAV[locale];
  await ignis.getByRole("navigation", { name: sections }).getByRole("button", { name: models }).click();
  await expect(ignis.locator("#instalados")).toContainText("Modelo de teste");
  return ignis;
}

const actions = (page: Page) =>
  page.evaluate(() => (window as unknown as { ignisActions: string[] }).ignisActions);

test("removing a model goes ahead once the panel dialog is confirmed", async ({ page }) => {
  const ignis = await openModels(page);
  await ignis.locator('[data-acao="remover"][data-id="local-fixture"]').click();
  const dialog = ignis.getByRole("dialog");
  await expect(dialog).toContainText("Modelo de teste");
  await dialog.locator(".botao.primario").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => actions(page)).toContain("/motor/modelos/remover");
});

test("cancelling the panel dialog leaves the model alone", async ({ page }) => {
  const ignis = await openModels(page);
  await ignis.locator('[data-acao="remover"][data-id="local-fixture"]').click();
  const dialog = ignis.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.locator(".botao:not(.primario)").click();
  await expect(dialog).toHaveCount(0);
  expect(await actions(page)).not.toContain("/motor/modelos/remover");
});

test("downloading a model that does not fit asks first, then downloads", async ({ page }) => {
  const ignis = await openModels(page);
  await ignis.locator('[data-acao="baixar"][data-id="grande-fixture"]').click();
  const dialog = ignis.getByRole("dialog");
  await expect(dialog).toContainText("não cabe inteiro na placa");
  await dialog.locator(".botao.primario").click();
  await expect.poll(() => actions(page)).toContain("/motor/modelos/baixar");
});

test("the panel dialog follows the English app language", async ({ page }) => {
  const ignis = await openModels(page, "en");
  await ignis.locator('[data-acao="remover"][data-id="local-fixture"]').click();
  const dialog = ignis.getByRole("dialog");
  await expect(dialog).toContainText('Delete "Modelo de teste" from disk?');
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => actions(page)).toContain("/motor/modelos/remover");
});
