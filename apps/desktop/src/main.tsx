import { detectLocale, isLocale } from "@openmesh/i18n";
import {
  createPreviewClient,
  Dashboard,
  type DesktopClient,
  type DesktopCommands,
  initializeDashboardLanguage,
} from "@openmesh/ui";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import "@openmesh/ui/styles.css";

const nativeClient: DesktopClient = {
  preview: false,
  run<K extends keyof DesktopCommands>(method: K, input: DesktopCommands[K]["input"]) {
    return invoke<DesktopCommands[K]["output"]>(method, { input });
  },
};

const savedLocale = localStorage.getItem("openmesh-locale");
const client = isTauri() ? nativeClient : createPreviewClient();
const locale = isLocale(savedLocale) ? savedLocale : detectLocale(navigator.language);
document.documentElement.lang = locale === "pt" ? "pt-BR" : "en";

await initializeDashboardLanguage(locale);
const root = document.getElementById("root");
if (root) createRoot(root).render(<Dashboard client={client} />);
