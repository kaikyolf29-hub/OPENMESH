import { detectLocale, isLocale, type Locale } from "@openmesh/i18n";
import { initializeDashboardLanguage } from "@openmesh/ui";
import { getI18n } from "react-i18next";
import en from "./en.json" with { type: "json" };
import pt from "./pt.json" with { type: "json" };

// Extend the shared catalog for the website without shipping release notes in Desktop.
export async function initializeSiteLanguage(locale: Locale) {
  await initializeDashboardLanguage(locale);
  const resources: Record<Locale, typeof en> = { en, pt };
  for (const code of ["en", "pt"] as const) {
    getI18n().addResourceBundle(code, "site", resources[code]);
  }
}

const preference = "openmesh-locale";

export function preferredLocale(): Locale {
  try {
    const saved = localStorage.getItem(preference);
    if (isLocale(saved)) return saved;
  } catch {
    // Storage may be disabled in a private browser context.
  }
  return detectLocale(navigator.language);
}

export function saveLocale(locale: Locale) {
  try {
    localStorage.setItem(preference, locale);
  } catch {
    // Language switching still works for the current visit.
  }
}
