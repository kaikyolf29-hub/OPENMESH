import type {
  Budget,
  CatalogModel,
  DesktopClient,
  DesktopCommands,
  RouteRecord,
  Snapshot,
} from "./desktop-client.js";

export function previewClient(): DesktopClient {
  const now = Date.now();
  const latest: RouteRecord = {
    id: "preview-1",
    at: now - 22_000,
    model: "modal-m1.0-pro",
    effort: "balanced",
    provider: "Ignis",
    realModel: "Qwen3 4B",
    status: "ok",
    latencyMs: 684,
    costMicros: 0,
    savedMicros: 2400,
    attempts: [{ provider: "Ignis", model: "Qwen3 4B", outcome: "ok", latencyMs: 684 }],
  };
  const usage = [
    latest,
    {
      ...latest,
      id: "preview-2",
      at: now - 920_000,
      provider: "Groq",
      realModel: "openai/gpt-oss-20b",
      latencyMs: 290,
      savedMicros: 1500,
    },
    {
      ...latest,
      id: "preview-3",
      at: now - 3 * 86_400_000,
      model: "titan-t1-ultra" as const,
      provider: "OpenAI",
      realModel: "gpt-oss",
      costMicros: 3500,
      savedMicros: 0,
      latencyMs: 1100,
    },
  ];
  const state: Snapshot = {
    online: true,
    port: 11471,
    locale: "en",
    hasLocalKey: false,
    providers: [
      {
        id: "ignis",
        provider: "ignis",
        label: "Ignis",
        tier: "local",
        state: "available",
        hasSecret: false,
        training: "no",
      },
      {
        id: "groq",
        provider: "groq",
        label: "Groq",
        tier: "free",
        state: "available",
        hasSecret: true,
        requestsRemaining: 843,
        training: "depends",
      },
      {
        id: "nvidia-nim",
        provider: "nvidia-nim",
        label: "NVIDIA NIM",
        tier: "free",
        state: "limited",
        hasSecret: true,
        requestsRemaining: 0,
        training: "depends",
        prototypeOnly: true,
      },
    ],
    profiles: {
      "modal-m1.0-pro": {
        mode: "auto",
        defaultEffort: "balanced",
        candidates: [
          { credential: "ignis", model: "default", enabled: true },
          { credential: "groq", model: "openai/gpt-oss-20b", enabled: true },
        ],
      },
    },
    latest,
    engine: {
      kind: "ignis",
      phase: "ready",
      gpu: "AMD Radeon RX 580",
      vramTotalMb: 8192,
      vramFreeMb: 4420,
      cpuPercent: 17,
      loadedModel: "Qwen3 4B",
      tokensPerSecond: 30.6,
      engine: "Vulkan",
    },
    inspector: true,
    license: "inactive",
  };
  const catalog: CatalogModel[] = [
    {
      id: "qwen3-4b",
      name: "Qwen3 4B",
      source: "catalog",
      installed: true,
      license: "Apache-2.0",
      commercialUse: true,
    },
    {
      id: "qwen3-8b",
      name: "Qwen3 8B",
      source: "catalog",
      installed: false,
      license: "Apache-2.0",
      commercialUse: true,
    },
    {
      id: "omnivoice",
      name: "OmniVoice",
      source: "catalog",
      installed: false,
      license: "CC BY-NC 4.0",
      commercialUse: false,
    },
    {
      id: "Qwen/Qwen3-4B-GGUF",
      name: "Qwen3 4B GGUF",
      source: "hf",
      installed: false,
      license: "Apache-2.0",
      commercialUse: true,
    },
    { id: "ollama/qwen3:4b", name: "Qwen3 4B", source: "local", installed: false },
  ];
  let budget: Budget = {
    limitMicros: 10_000_000,
    usedMicros: 3_720_000,
    period: "month",
    action: "downgrade",
  };
  type PreviewHandlers = {
    [K in keyof DesktopCommands]: (input: DesktopCommands[K]["input"]) => DesktopCommands[K]["output"];
  };
  const actions: PreviewHandlers = {
    snapshot: () => structuredClone(state),
    server_control(input) {
      state.online = input.action !== "stop";
      state.port = input.port;
    },
    set_locale(input) {
      state.locale = input.locale;
    },
    save_provider({ secret, ...input }) {
      const old = state.providers.find((provider) => provider.id === input.id);
      state.providers = state.providers.filter((provider) => provider.id !== input.id);
      state.providers.push({ ...input, hasSecret: !!secret || old?.hasSecret === true, state: "unknown" });
    },
    remove_provider({ id }) {
      state.providers = state.providers.filter((provider) => provider.id !== id);
      for (const profile of Object.values(state.profiles)) {
        profile.candidates = profile.candidates.filter((candidate) => candidate.credential !== id);
        if (profile.lockedModel?.credential === id) {
          delete profile.lockedModel;
          profile.mode = "auto";
        }
      }
    },
    save_profile({ id, profile }) {
      state.profiles[id] = profile;
    },
    list_catalog({ source, search }) {
      return catalog.filter(
        (item) =>
          item.source === source && (item.name + item.id).toLowerCase().includes(search.toLowerCase()),
      );
    },
    install_model({ id, source }) {
      const model = catalog.find((item) => item.id === id && item.source === source);
      if (model) model.installed = true;
    },
    prepare_engine() {
      if (state.engine) {
        state.engine.phase = "ready";
        state.engine.needsPreparation = false;
      }
    },
    generate_local_key() {
      state.hasLocalKey = true;
      return { key: `om-preview-${crypto.randomUUID()}` };
    },
    revoke_local_key() {
      state.hasLocalKey = false;
    },
    usage: () => ({ records: structuredClone(usage), usdToBrl: 5 }),
    budget: () => ({ ...budget }),
    save_budget(values) {
      budget = values;
    },
    activate_license({ license }) {
      if (license.trim()) state.license = "active";
    },
    check_update: () => null,
    install_update() {},
  };
  return { preview: true, run: async (method, input) => actions[method](input) };
}
