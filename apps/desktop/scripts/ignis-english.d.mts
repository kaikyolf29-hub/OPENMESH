export type Replacement = readonly [portuguese: string, english: string];

export const HTML_REPLACEMENTS: readonly Replacement[];
export const SCRIPT_REPLACEMENTS: readonly Replacement[];

export function englishIgnisUi(
  html: string,
  script: string,
): { html: string; script: string; missing: string[] };
