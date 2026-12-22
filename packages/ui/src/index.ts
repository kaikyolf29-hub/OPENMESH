import { getCatalog, type Locale } from "@openmesh/i18n";
import { createInstance } from "i18next";
import { initReactI18next } from "react-i18next";

export { Dashboard } from "./dashboard.js";
export {
  type BudgetRule,
  type DesktopClient,
  type DesktopCommands,
  inspectorCall,
  type RouteProfile,
} from "./desktop-client.js";
export { Glyph } from "./parts.js";
export { previewClient as createPreviewClient } from "./preview-client.js";

export async function initializeDashboardLanguage(locale: Locale) {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng: locale,
    fallbackLng: "en",
    supportedLngs: ["en", "pt"],
    resources: {
      en: { translation: getCatalog("en") },
      pt: { translation: getCatalog("pt") },
    },
    interpolation: { escapeValue: false, prefix: "{", suffix: "}" },
  });
}
