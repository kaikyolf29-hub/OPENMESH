import type { UsageRow } from "@openmesh/core";
import type {
  BudgetRule,
  BudgetState,
  CatalogModel,
  DesktopClient,
  DesktopCommands,
  MediaJob,
  OpenApp,
  RouteRecord,
  Snapshot,
  SyncState,
} from "./desktop-client.js";

export function previewClient(): DesktopClient {
  const now = Date.now();
  const latest: RouteRecord = {
    id: "preview-1",
    at: now - 22_000,
    model: "mesh-go",
    effort: "balanced",
    provider: "Ignis",
    realModel: "Qwen3 4B",
    status: "ok",
    latencyMs: 684,
    costMicros: 0,
    savedMicros: 2400,
    attempts: [{ provider: "Ignis", model: "Qwen3 4B", outcome: "ok", latencyMs: 684 }],
  };
  const toRow = (record: RouteRecord): UsageRow => ({
    requestId: record.id,
    createdAt: record.at,
    client: "api",
    virtualModel: record.model,
    effort: record.effort,
    intent: "chat",
    status: record.status,
    ...(record.provider && { finalProvider: record.provider }),
    ...(record.realModel && { finalModel: record.realModel }),
    tokensIn: 900,
    tokensOut: 300,
    latencyMs: record.latencyMs,
    attemptsCount: 1,
    costMicros: record.costMicros ?? 0,
    savedMicros: record.savedMicros ?? 0,
    attempts: [
      {
        seq: 1,
        provider: record.provider ?? "",
        model: record.realModel ?? "",
        outcome: "ok",
        latencyMs: record.latencyMs,
        tokensIn: 900,
        tokensOut: 300,
        costMicros: record.costMicros ?? 0,
      },
    ],
  });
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
      model: "mesh-pro" as const,
      provider: "OpenAI",
      realModel: "gpt-oss",
      costMicros: 3500,
      savedMicros: 0,
      latencyMs: 1100,
    },
  ];
  const state: Snapshot = {
    online: true,
    cloudUrl: "https://openmesh.example",
    signedIn: false,
    port: 11471,
    locale: "en",
    hasLocalKey: false,
    publication: { host: "127.0.0.1", port: 11473, listening: false, grants: [] },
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
      "mesh-go": {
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
      ramTotalMb: 16_304,
      ramFreeMb: 2350,
      cpuPercent: 17,
      loadedModel: "Qwen3 4B",
      tokensPerSecond: 30.6,
      engine: "Vulkan",
    },
    inspector: true,
    license: "active",
    noTraining: false,
    optimizer: { enabled: false, clientKnown: true },
  };
  const app = (
    name: string,
    kind: OpenApp["kind"],
    memoryMb: number,
    rest: Partial<OpenApp> = {},
  ): OpenApp => ({
    id: name.toLowerCase(),
    name,
    kind,
    memoryMb,
    client: false,
    connected: false,
    close: kind !== "background",
    ...rest,
  });
  let openApps = [
    app("Google Chrome", "open", 2140),
    app("Electron", "open", 820, { title: "Valkode", client: true, connected: true, close: false }),
    app("ChatGPT", "open", 610),
    app("Microsoft Edge", "windows", 540),
    app("Windows Widgets", "windows", 210),
    app("Radeon Software", "background", 160),
  ];
  // Sizes and fit follow the Ignis catalog on an 8 GB GPU.
  const text = (
    id: string,
    name: string,
    sizeBytes: number,
    vramMb: number,
    rest: Partial<CatalogModel> = {},
  ): CatalogModel => ({
    id,
    name,
    source: "catalog",
    installed: false,
    modality: "text",
    format: "GGUF",
    quantization: "Q4_K_M",
    license: "Apache 2.0",
    commercialUse: true,
    sizeBytes,
    vramMb,
    fit: "gpu",
    ...rest,
  });
  const catalog: CatalogModel[] = [
    text("qwen3-4b", "Qwen3 4B", 2_497_280_256, 3400, { installed: true, loaded: true }),
    text("qwen3-8b", "Qwen3 8B", 5_027_783_488, 5900, { fit: "partial" }),
    text("gemma3-4b", "Gemma 3 4B", 2_489_757_856, 3300, { license: "Gemma" }),
    text("phi4-mini", "Phi-4 mini", 2_491_874_272, 3500, { license: "MIT" }),
    text("qwen2.5-coder-1.5b", "Qwen2.5 Coder 1.5B", 1_646_573_056, 2100, { quantization: "Q8_0" }),
    text("gpt-oss-20b", "gpt-oss 20B", 12_109_566_624, 13_200, { quantization: "MXFP4", fit: "none" }),
    text("qwen3-vl-4b", "Qwen3-VL 4B", 2_497_281_664, 3900, { modality: "vision" }),
    {
      id: "omnivoice",
      name: "OmniVoice",
      source: "catalog",
      installed: false,
      modality: "speech",
      detail: "ignis-media",
      license: "CC BY-NC 4.0",
      commercialUse: false,
    },
    {
      id: "Qwen/Qwen3-4B-GGUF",
      name: "Qwen/Qwen3-4B-GGUF",
      source: "hf",
      installed: false,
      license: "Apache-2.0",
      commercialUse: true,
      downloads: 184_220,
    },
    text("hf/unsloth/Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-UD-IQ4_XS", "Qwen4 35B-A3B", 32_040_000_000, 6900, {
      source: "local",
      installed: true,
      quantization: "UD-IQ4_XS",
      fit: "none",
      split: { enabled: false, highContext: false, highContextAvailable: true, ramMb: 16_022 },
    }),
    text("hy-mt1.5-1.8b", "HY-MT1.5-1.8B", 1_133_080_512, 1700, {
      source: "local",
      installed: true,
      benchmark: { engine: "Vulkan", tokensPerSecond: 61.2 },
    }),
    {
      id: "ollama/llama3.2:3b",
      name: "llama3.2:3b",
      source: "local",
      installed: false,
      sizeBytes: 2_019_393_189,
    },
  ];
  let budgets: BudgetState[] = [
    {
      id: "monthly-total",
      scope: "global",
      period: "month",
      limitMicros: 10_000_000,
      currency: "USD",
      action: "downgrade",
      alertThresholds: [50, 80, 100],
      enabled: true,
      periodStart: now - 3 * 86_400_000,
      spentMicros: 8_420_000,
      reservedMicros: 0,
      alerted: [50, 80],
    },
  ];
  const saveBudgets = (rules: BudgetRule[]) => {
    if (rules.some((rule) => rule.limitMicros <= 0)) throw "invalid";
    budgets = rules.map((rule) => {
      const old = budgets.find((item) => item.id === rule.id);
      return { ...rule, spentMicros: old?.spentMicros ?? 0, reservedMicros: 0, alerted: old?.alerted ?? [] };
    });
    return structuredClone(budgets);
  };
  const mediaJobs = new Map<string, MediaJob>();
  let remote: SyncState = { data: null, updatedAt: null };
  const rows = () => usage.map(toRow);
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
    provider_models({ id }) {
      const entry = state.providers.find((row) => row.id === id);
      if (!entry || !state.online) throw "service";
      if (entry.provider === "ignis") return ["qwen3-4b"];
      if (entry.provider === "groq") return ["openai/gpt-oss-20b", "llama-3.3-70b-versatile"];
      return [];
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
          (item.source === source || (source === "local" && item.installed)) &&
          (item.name + item.id).toLowerCase().includes(search.toLowerCase()),
      );
    },
    install_model({ id, source }) {
      const model = catalog.find((item) => item.id === id && item.source === source);
      if (model) model.installed = true;
    },
    catalog_action({ id, action }) {
      const model = catalog.find((item) => item.id === id && item.installed);
      if (action === "load" && model && state.engine) {
        for (const item of catalog) item.loaded = item.id === id;
        state.engine.loadedModel = model.name;
      }
      if (action === "benchmark" && model) {
        model.benchmark = { engine: "Vulkan", tokensPerSecond: 30.6 };
      }
    },
    split_model({ id, enabled, highContext }) {
      const model = catalog.find((item) => item.id === id && item.split);
      if (!model?.split) throw "invalid";
      model.split = { ...model.split, enabled, highContext: enabled && highContext };
      model.fit = enabled ? "partial" : "none";
    },
    prepare_engine() {
      if (state.engine) {
        state.engine.phase = "ready";
        state.engine.needsPreparation = false;
      }
    },
    list_open_apps: () => structuredClone(openApps),
    set_optimizer({ enabled, choices = {} }) {
      const closing = openApps.filter((item) => enabled && choices[item.id] && !item.connected);
      const freedMb = closing.reduce((total, item) => total + item.memoryMb, 0);
      openApps = openApps
        .filter((item) => !closing.includes(item))
        .map((item) => ({ ...item, close: choices[item.id] ?? item.close }));
      if (state.engine?.ramFreeMb) state.engine.ramFreeMb += freedMb;
      state.optimizer = {
        enabled,
        clientKnown: true,
        ...(enabled && {
          last: { at: Date.now(), freedMb, closed: closing.map(({ name }) => name), waiting: [] },
        }),
      };
    },
    list_publishable_models() {
      return catalog
        .filter((item) => item.installed)
        .map((item) => ({
          id: item.id,
          name: item.name,
          kind: item.modality === "speech" ? "speech" : "chat",
          ...(item.loaded && { state: "loaded" as const }),
        }));
    },
    publish_models({ models, allLocal }) {
      const publication = state.publication;
      if (!publication || !state.online || (!allLocal && !models.length)) throw "invalid";
      const id = crypto.randomUUID();
      publication.grants.push({ id, models: [...models], allLocal: allLocal === true });
      publication.listening = true;
      return { id, key: `om-pub-preview-${crypto.randomUUID()}` };
    },
    revoke_publication({ id }) {
      if (!state.publication) return;
      state.publication.grants = state.publication.grants.filter((grant) => grant.id !== id);
      state.publication.listening = !!state.publication.grants.length;
    },
    set_publication_address({ host, port }) {
      if (state.publication) Object.assign(state.publication, { host, port });
    },
    generate_local_key() {
      state.hasLocalKey = true;
      return { key: `om-preview-${crypto.randomUUID()}` };
    },
    revoke_local_key() {
      state.hasLocalKey = false;
    },
    usage: ({ from = 0 }) => ({ data: rows().filter((row) => row.createdAt >= from) }),
    usage_summary({ groupBy, from = 0 }) {
      const data = rows().filter((row) => row.createdAt >= from);
      const sum = (key: "tokensIn" | "tokensOut" | "costMicros" | "savedMicros") =>
        data.reduce((total, row) => total + row[key], 0);
      return {
        groupBy,
        totals: {
          requests: data.length,
          failed: data.filter((row) => row.status !== "ok").length,
          tokensIn: sum("tokensIn"),
          tokensOut: sum("tokensOut"),
          costMicros: sum("costMicros"),
          savedMicros: sum("savedMicros"),
        },
        groups: [],
        fx: { usdToBrl: 5, fetchedAt: now },
      };
    },
    budgets: () => structuredClone(budgets),
    save_budgets: saveBudgets,
    activate_license({ license }) {
      if (!license.trim()) throw "licenseInvalid";
      state.license = "active";
      return { state: "active", plan: "pro" };
    },
    set_privacy({ noTraining }) {
      state.noTraining = noTraining;
    },
    media_job(input) {
      if ("job" in input) {
        if (
          !state.providers.some(
            (p) => p.provider === "fal" && p.id === input.job.credential_id && p.hasSecret,
          )
        )
          throw "mediaUnavailable";
        const job: MediaJob = {
          id: `mediajob_${crypto.randomUUID()}`,
          kind: input.job.kind,
          provider_model: input.job.provider_model,
          credential_id: input.job.credential_id,
          status: "queued",
          created_at: Math.floor(Date.now() / 1000),
        };
        mediaJobs.set(job.id, job);
        return structuredClone(job);
      }
      const job = mediaJobs.get(input.id);
      if (!job) throw "mediaJobExpired";
      // The queue may report the same state across multiple checks.
      if (job.status === "queued" && Date.now() / 1000 - job.created_at < 6) return structuredClone(job);
      if (job.status === "queued") job.status = "running";
      else if (job.status === "running") {
        job.status = "succeeded";
        job.result_urls = [
          job.kind === "video"
            ? "https://v3.fal.media/files/preview.mp4"
            : "https://v3.fal.media/files/preview.glb",
        ];
      }
      return structuredClone(job);
    },
    account_sign_in({ email, password }) {
      if (!email.includes("@") || password.length < 8) throw "accountCredentials";
      state.signedIn = true;
    },
    account_sign_out() {
      state.signedIn = false;
    },
    account() {
      if (!state.signedIn) throw "signedOut";
      return {
        email: "preview@openmesh.dev",
        name: "Preview",
        license: { plan: "pro", key: "OM-PREVW-PREVW-PREVW-PREVW" },
        checkout: false,
      };
    },
    account_sync({ data }) {
      if (!state.signedIn) throw "signedOut";
      if (!data) return structuredClone(remote);
      remote = { data: structuredClone(data), updatedAt: Date.now() };
      return { updatedAt: remote.updatedAt };
    },
    check_update: () => null,
    install_update() {},
  };
  return { preview: true, run: async (method, input) => actions[method](input) };
}
