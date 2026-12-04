import en from "../locales/en.json" with { type: "json" };
import pt from "../locales/pt.json" with { type: "json" };

/** Supported UI languages. English is the factory default. */
export const LOCALES = ["en", "pt"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

export type Messages = typeof en;

/** Every dotted path in `en.json` that ends in a string, e.g. `"effort.deep.label"`. */
export type MessageKey = LeafPaths<Messages>;

type LeafPaths<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : LeafPaths<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type MessageParams = Record<string, string | number>;

const catalogs: Record<Locale, Messages> = { en, pt };

let currentLocale: Locale = DEFAULT_LOCALE;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function setLocale(locale: Locale): void {
  currentLocale = locale;
}

export function getLocale(): Locale {
  return currentLocale;
}

/**
 * Maps a system language tag (`pt-BR`, `pt_PT.UTF-8`, `en-US`...) to a supported locale.
 * Anything that is not Portuguese falls back to English.
 */
export function detectLocale(tag: string | undefined | null): Locale {
  if (!tag) return DEFAULT_LOCALE;
  return tag.toLowerCase().startsWith("pt") ? "pt" : "en";
}

function lookup(catalog: Messages, key: string): string | undefined {
  let node: unknown = catalog;
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : undefined;
}

function interpolate(template: string, params: MessageParams | undefined): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Translates `key` into the current (or given) locale, falling back to English and then to the
 * key itself so a missing translation is visible instead of crashing.
 */
export function t(key: MessageKey, params?: MessageParams, locale: Locale = currentLocale): string {
  const template = lookup(catalogs[locale], key) ?? lookup(catalogs.en, key) ?? key;
  return interpolate(template, params);
}

/** Raw catalogs, for UIs that load them into another i18n runtime (e.g. i18next). */
export function getCatalog(locale: Locale): Messages {
  return catalogs[locale];
}
