import { detectLocale, isLocale } from "@openmesh/i18n";
import {
  createPreviewClient,
  Dashboard,
  type DesktopClient,
  type DesktopCommands,
  initializeDashboardLanguage,
  inspectorCall,
} from "@openmesh/ui";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createRoot } from "react-dom/client";
import "@openmesh/ui/styles.css";
import { IgnisPanel } from "./ignis-panel.js";

const nativeClient: DesktopClient = {
  preview: false,
  async run<K extends keyof DesktopCommands>(method: K, input: DesktopCommands[K]["input"]) {
    // Pro screens go through the native proxy to the Core's Inspector API.
    const pro = inspectorCall(method, input);
    if (pro) return pro.unwrap(await invoke("inspector", { input: pro.call }));
    return invoke<DesktopCommands[K]["output"]>(method, { input });
  },
};

const savedLocale = localStorage.getItem("openmesh-locale");
const client = isTauri() ? nativeClient : createPreviewClient();
const hasIgnisPanel = !client.preview && /Windows|Linux/i.test(navigator.userAgent);
const locale = isLocale(savedLocale) ? savedLocale : detectLocale(navigator.language);
document.documentElement.lang = locale === "pt" ? "pt-BR" : "en";

// Keep the system frame if the host cannot grant custom window controls.
const windowControls = isTauri() && /Windows/i.test(navigator.userAgent) ? getCurrentWindow() : undefined;
const framedWindow = await windowControls?.setDecorations(false).then(
  () => windowControls,
  () => undefined,
);

await initializeDashboardLanguage(locale);
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <Dashboard
      client={client}
      windowControls={framedWindow}
      ignisPanel={hasIgnisPanel ? (theme, locale) => <IgnisPanel theme={theme} locale={locale} /> : undefined}
    />,
  );
