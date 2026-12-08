import type { ProviderEntry, Tier } from "./desktop-client.js";

type Preset = { id: string; label: string; tier: Tier };

const groups: Record<Tier, Record<string, string>> = {
  free: {
    groq: "Groq",
    "nvidia-nim": "NVIDIA NIM",
    "google-ai-studio": "Google AI Studio",
    "openrouter-free": "OpenRouter Free",
    "cloudflare-workers-ai": "Cloudflare Workers AI",
    "zai-flash": "Z.ai Flash",
  },
  paid: {
    openai: "OpenAI",
    anthropic: "Anthropic",
    gemini: "Google Gemini",
    deepseek: "DeepSeek",
    xai: "xAI",
    qwen: "Alibaba Cloud (Qwen)",
    moonshot: "Moonshot AI",
    zai: "Z.ai",
    mistral: "Mistral AI",
    openrouter: "OpenRouter",
    together: "Together AI",
    fireworks: "Fireworks AI",
    deepinfra: "DeepInfra",
    fal: "fal.ai",
  },
  local: { ignis: "Ignis", ollama: "Ollama" },
};

export const providerPresets: Preset[] = Object.entries(groups).flatMap(([tier, entries]) =>
  Object.entries(entries).map(([id, label]) => ({ id, label, tier: tier as Tier })),
);

export function nextProviderId(provider: string, entries: ProviderEntry[]): string {
  const ids = new Set(entries.map((entry) => entry.id));
  let id = provider;
  for (let suffix = 2; ids.has(id); suffix++) id = `${provider}-${suffix}`;
  return id;
}
