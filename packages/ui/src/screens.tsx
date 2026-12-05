import { ArrowDown, ArrowUp, Check, Copy, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { syncAccount } from "./account-sync.js";
import { toggleChoice } from "./choices.js";
import type { PageProps } from "./dashboard.js";
import {
  type AccountInfo,
  type BudgetState,
  type CatalogModel,
  type DesktopClient,
  efforts,
  intents,
  type ModelId,
  modelIds,
  type ProviderEntry,
  type RouteCandidate,
  type RouteProfile,
  type RouteRecord,
  type Snapshot,
  type Tier,
  toRouteRecord,
  type UsageReport,
} from "./desktop-client.js";

const tiers = ["free", "paid", "local"] as const;
const providerNames = [
  "openai-compatible",
  "ignis",
  "ollama",
  "groq",
  "nvidia-nim",
  "google-ai-studio",
  "openrouter-free",
  "cloudflare-workers-ai",
  "zai-flash",
  "openai",
  "anthropic",
  "gemini",
  "fal",
];
const modelNames: Record<ModelId, string> = {
  "mesh-go": "virtualModel.go.name",
  "mesh-pro": "virtualModel.pro.name",
  "kanata-3.1": "virtualModel.kanata.name",
};
const emptyProfile: RouteProfile = { mode: "auto", defaultEffort: "balanced", candidates: [] };
const get = (data: FormData, field: string) => String(data.get(field) ?? "").trim();
const editableProfile = (profile: RouteProfile) => ({
  ...profile,
  candidates: profile.candidates.map((candidate) => ({ ...candidate, key: crypto.randomUUID() })),
});

export function ProvidersPage({ data, client, act }: PageProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<ProviderEntry>();
  const [selected, setSelected] = useState("openai-compatible");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const label = get(values, "label");
    const provider = get(values, "provider");
    const id = editing?.id ?? get(values, "id").toLowerCase();
    const tier = get(values, "tier") as Tier;
    const baseUrl = get(values, "baseUrl");
    const secret = get(values, "secret");
    if (
      await act(async () => {
        await client.run("save_provider", {
          id,
          label,
          provider,
          tier,
          ...(baseUrl && { baseUrl }),
          ...(secret && { secret }),
        });
        const keyField = form.elements.namedItem("secret");
        if (keyField instanceof HTMLInputElement) keyField.value = "";
      })
    ) {
      form.reset();
      setEditing(undefined);
      setSelected("openai-compatible");
    }
  }
  return (
    <div className="mesh-stack">
      <section className="mesh-panel">
        <h2 className="mesh-visually-hidden">{t("ui.nav.providers")}</h2>
        {!data.inspector && data.providers.some((provider) => provider.tier === "paid") && (
          <p>{t("ui.common.paidUnavailable")}</p>
        )}
        <ul className="mesh-record-list">
          {data.providers.map((row) => (
            <li key={row.id}>
              {row.managed ? (
                <span>{row.label || row.id}</span>
              ) : (
                <button
                  type="button"
                  className="mesh-text-button"
                  onClick={() => {
                    setEditing(row);
                    setSelected(row.provider);
                  }}
                >
                  {row.label || row.id}
                </button>
              )}
              <small>{row.hasSecret ? t("ui.provider.keySaved") : t(`ui.provider.${row.tier}`)}</small>
              {!row.managed && (
                <button
                  type="button"
                  className="mesh-icon-button"
                  aria-label={t("ui.action.remove")}
                  onClick={() => void act(() => client.run("remove_provider", { id: row.id }))}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
        <h3 className="mesh-subhead">{editing ? editing.label || editing.id : t("ui.action.add")}</h3>
        <form className="mesh-form" key={editing?.id ?? "new"} onSubmit={(event) => void save(event)}>
          <label>
            {t("ui.provider.id")}
            <input
              name="id"
              required
              pattern="[a-z0-9][a-z0-9._-]*"
              defaultValue={editing?.id}
              readOnly={!!editing}
            />
          </label>
          <label>
            {t("ui.provider.label")}
            <input name="label" required defaultValue={editing?.label} />
          </label>
          <label>
            {t("ui.provider.preset")}
            <select
              name="provider"
              value={selected}
              onChange={(event) => {
                setSelected(event.target.value);
                const tier = event.currentTarget.form?.elements.namedItem("tier");
                if (
                  tier instanceof HTMLSelectElement &&
                  ["openai", "anthropic", "gemini", "fal"].includes(event.target.value)
                )
                  tier.value = "paid";
              }}
            >
              {providerNames.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("ui.provider.tier")}
            <select name="tier" defaultValue={editing?.tier ?? "free"}>
              {tiers.map((tier) => (
                <option key={tier} value={tier}>
                  {t(`ui.provider.${tier}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("ui.provider.baseUrl")}
            <input
              type="url"
              name="baseUrl"
              required={selected === "cloudflare-workers-ai" || selected === "openai-compatible"}
              defaultValue={editing?.baseUrl}
            />
            {selected === "cloudflare-workers-ai" && <span>{t("ui.provider.workersFree")}</span>}
          </label>
          <label>
            {t("ui.provider.key")}
            <input type="password" name="secret" autoComplete="new-password" />
          </label>
          <div className="mesh-actions">
            <button type="submit" className="mesh-primary">
              {t(editing ? "ui.action.save" : "ui.action.add")}
            </button>
            {editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(undefined);
                  setSelected("openai-compatible");
                }}
              >
                {t("ui.action.add")}
              </button>
            )}
          </div>
        </form>
      </section>
      <ProfileEditor {...{ data, client, act }} />
    </div>
  );
}

function ProfileEditor({ data, client, act }: PageProps) {
  const { t } = useTranslation();
  const [id, setId] = useState<ModelId>(modelIds[0]);
  const [profile, setProfile] = useState(() => editableProfile(data.profiles[id] ?? emptyProfile));
  useEffect(() => {
    const knownCredentials = new Set(data.providers.map((provider) => provider.id));
    setProfile((draft) => {
      const candidates = draft.candidates.filter(
        (candidate) => !candidate.credential || knownCredentials.has(candidate.credential),
      );
      const lockedCredential = draft.lockedModel?.credential;
      if (lockedCredential && !knownCredentials.has(lockedCredential)) {
        const { lockedModel: _, ...remaining } = draft;
        return { ...remaining, candidates, mode: draft.mode === "direct" ? "auto" : draft.mode };
      }
      return candidates.length === draft.candidates.length ? draft : { ...draft, candidates };
    });
  }, [data.providers]);
  const change = (index: number, patch: Partial<RouteCandidate>) =>
    setProfile({
      ...profile,
      candidates: profile.candidates.map((candidate, position) =>
        position === index ? { ...candidate, ...patch } : candidate,
      ),
    });
  const move = (from: number, to: number) => {
    const candidates = [...profile.candidates];
    const [item] = candidates.splice(from, 1);
    if (item) candidates.splice(to, 0, item);
    setProfile({ ...profile, candidates });
  };
  const providers = data.providers
    .filter((provider) => id !== "mesh-go" || provider.tier !== "paid")
    .map(({ id, label }) => (
      <option key={id} value={id}>
        {label || id}
      </option>
    ));
  const canSave =
    profile.candidates.every((item) => item.credential && item.model.trim()) &&
    (profile.mode !== "direct" || (!!profile.lockedModel?.credential && !!profile.lockedModel?.model.trim()));
  return (
    <section className="mesh-panel">
      <h2>{t("ui.profile.title")}</h2>
      <div className="mesh-form">
        <label>
          {t("ui.overview.route")}
          <select
            value={id}
            onChange={(event) => {
              const next = event.target.value as ModelId;
              setId(next);
              setProfile(editableProfile(data.profiles[next] ?? emptyProfile));
            }}
          >
            {modelIds.map((model) => (
              <option key={model} value={model}>
                {t(modelNames[model])}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("ui.profile.mode")}
          <select
            value={profile.mode}
            onChange={(event) => {
              const mode = event.target.value as RouteProfile["mode"];
              if (mode === "direct") setProfile({ ...profile, mode });
              else {
                const { lockedModel: _, ...next } = profile;
                setProfile({ ...next, mode });
              }
            }}
          >
            {(["auto", "priority", "direct"] as const).map((mode) => (
              <option key={mode} value={mode}>
                {t(`ui.profile.${mode}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("ui.overview.effort")}
          <select
            value={profile.defaultEffort}
            onChange={(event) =>
              setProfile({ ...profile, defaultEffort: event.target.value as RouteProfile["defaultEffort"] })
            }
          >
            {efforts.map((effort) => (
              <option key={effort} value={effort}>
                {t(`effort.${effort}.label`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {profile.mode === "direct" ? (
        <div className="mesh-form">
          <label>
            {t("ui.overview.provider")}
            <select
              value={profile.lockedModel?.credential ?? ""}
              onChange={(event) =>
                setProfile({
                  ...profile,
                  lockedModel: { credential: event.target.value, model: profile.lockedModel?.model ?? "" },
                })
              }
            >
              <option value="">{t("ui.profile.selectProvider")}</option>
              {providers}
            </select>
          </label>
          <label>
            {t("ui.profile.candidate")}
            <input
              value={profile.lockedModel?.model ?? ""}
              onChange={(event) =>
                setProfile({
                  ...profile,
                  lockedModel: {
                    credential: profile.lockedModel?.credential ?? "",
                    model: event.target.value,
                  },
                })
              }
            />
          </label>
        </div>
      ) : (
        <div className="mesh-stack">
          <ol className="mesh-candidates">
            {profile.candidates.map((candidate, index) => (
              <li
                className={candidate.enabled ? "mesh-candidate" : "mesh-candidate is-off"}
                key={candidate.key}
              >
                <span className="mesh-candidate-rank" aria-hidden="true">
                  {index + 1}
                </span>
                <div className="mesh-candidate-main">
                  <div className="mesh-candidate-fields">
                    <select
                      aria-label={t("ui.overview.provider")}
                      value={candidate.credential}
                      onChange={(event) => change(index, { credential: event.target.value })}
                    >
                      <option value="">{t("ui.profile.selectProvider")}</option>
                      {providers}
                    </select>
                    <input
                      aria-label={t("ui.profile.candidate")}
                      placeholder={t("ui.profile.candidate")}
                      value={candidate.model}
                      onChange={(event) => change(index, { model: event.target.value })}
                    />
                  </div>
                  <fieldset className="mesh-chips">
                    <legend>{t("ui.profile.intent")}</legend>
                    {intents.map((intent) => (
                      <label key={intent} className="mesh-chip-toggle">
                        <input
                          type="checkbox"
                          checked={candidate.intents?.includes(intent) ?? false}
                          onChange={(event) =>
                            change(index, {
                              intents: toggleChoice(candidate.intents, intent, event.target.checked, intents),
                            })
                          }
                        />
                        {t(`ui.intent.${intent === "long_context" ? "longContext" : intent}`)}
                      </label>
                    ))}
                  </fieldset>
                  <fieldset className="mesh-chips">
                    <legend>{t("ui.overview.effort")}</legend>
                    {efforts.map((effort) => (
                      <label key={effort} className="mesh-chip-toggle">
                        <input
                          type="checkbox"
                          checked={candidate.efforts?.includes(effort) ?? false}
                          onChange={(event) =>
                            change(index, {
                              efforts: toggleChoice(candidate.efforts, effort, event.target.checked, efforts),
                            })
                          }
                        />
                        {t(`effort.${effort}.label`)}
                      </label>
                    ))}
                  </fieldset>
                </div>
                <div className="mesh-candidate-side">
                  <label className="mesh-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-checked={candidate.enabled}
                      checked={candidate.enabled}
                      onChange={(event) => change(index, { enabled: event.target.checked })}
                    />
                    <span>{t("ui.profile.enabled")}</span>
                  </label>
                  <div className="mesh-actions">
                    <button
                      type="button"
                      aria-label={t("ui.action.moveUp")}
                      className="mesh-icon-button"
                      disabled={index === 0}
                      onClick={() => move(index, index - 1)}
                    >
                      <ArrowUp size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("ui.action.moveDown")}
                      className="mesh-icon-button"
                      disabled={index + 1 === profile.candidates.length}
                      onClick={() => move(index, index + 1)}
                    >
                      <ArrowDown size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("ui.action.remove")}
                      className="mesh-icon-button"
                      onClick={() =>
                        setProfile({
                          ...profile,
                          candidates: profile.candidates.filter((_, position) => position !== index),
                        })
                      }
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="mesh-add"
            onClick={() =>
              setProfile({
                ...profile,
                candidates: [
                  ...profile.candidates,
                  { credential: "", model: "", enabled: true, key: crypto.randomUUID() },
                ],
              })
            }
          >
            <Plus size={16} aria-hidden="true" />
            {t("ui.profile.add")}
          </button>
        </div>
      )}
      <div className="mesh-panel-foot">
        <button
          type="button"
          className="mesh-primary"
          disabled={!canSave}
          onClick={() =>
            void act(() =>
              client.run("save_profile", {
                id,
                profile: {
                  ...profile,
                  candidates: profile.candidates.map(({ key: _, ...candidate }) => candidate),
                },
              }),
            )
          }
        >
          {t("ui.action.save")}
        </button>
      </div>
    </section>
  );
}

export function CatalogPage({ data, client, act, openProviders }: PageProps & { openProviders: () => void }) {
  const { t } = useTranslation();
  const [source, setSource] = useState<CatalogModel["source"]>("catalog");
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [commercial, setCommercial] = useState(false);
  const noTraining = data.noTraining === true;
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    void client
      .run("list_catalog", { source, search: query })
      .then((newModels) => {
        if (active) setModels(newModels);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, source, query]);
  const downloading = models.some((model) => model.downloading === true && !model.installed);
  useEffect(() => {
    if (!downloading) return;
    let active = true;
    const timer = setInterval(() => {
      void client
        .run("list_catalog", { source, search: query })
        .then((updated) => {
          if (active) setModels(updated);
        })
        .catch(() => {
          if (active) setError(true);
        });
    }, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [client, downloading, query, source]);
  const visible = models.filter((model) => !commercial || model.commercialUse === true);
  return (
    <div className="mesh-stack">
      <section className="mesh-panel">
        <h2 className="mesh-visually-hidden">{t("ui.nav.catalog")}</h2>
        <form
          className="mesh-toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(term);
          }}
        >
          <select
            aria-label={t("ui.catalog.source")}
            value={source}
            onChange={(event) => setSource(event.target.value as CatalogModel["source"])}
          >
            <option value="catalog">{t("ui.catalog.source")}</option>
            <option value="hf">{t("ui.catalog.hf")}</option>
            <option value="local">{t("ui.catalog.local")}</option>
          </select>
          <input
            aria-label={t("ui.catalog.modelSearch")}
            placeholder={t("ui.catalog.modelSearch")}
            value={term}
            onChange={(event) => setTerm(event.target.value)}
          />
          <button type="submit">{t("ui.action.apply")}</button>
        </form>
        <label className="mesh-switch">
          <input
            type="checkbox"
            checked={commercial}
            onChange={(event) => setCommercial(event.target.checked)}
          />
          <span>{t("ui.catalog.commercial")}</span>
        </label>
        {loading ? (
          <p>{t("ui.common.loading")}</p>
        ) : error ? (
          <p>{t("ui.common.error")}</p>
        ) : visible.length === 0 ? (
          <p>{t("ui.catalog.empty")}</p>
        ) : (
          <ul className="mesh-record-list">
            {visible.map((model) => (
              <li key={`${model.id}/${model.detail ?? ""}`}>
                <span>{model.name}</span>
                <small>{model.license ?? t("ui.catalog.unknownLicense")}</small>
                {model.commercialUse === false && <small>{t("ui.catalog.notCommercial")}</small>}
                {model.installed || model.downloading ? (
                  <span className="mesh-chip">
                    {t(model.installed ? "ui.catalog.installed" : "ui.catalog.downloadRequested")}
                  </span>
                ) : source === "hf" && !model.detail ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTerm(model.id);
                      setQuery(model.id);
                    }}
                  >
                    {t("ui.catalog.selectFile")}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void act(async () => {
                        await client.run("install_model", {
                          id: model.id,
                          source,
                          ...(model.detail && { detail: model.detail }),
                        });
                        setModels(await client.run("list_catalog", { source, search: query }));
                      })
                    }
                  >
                    {t(source === "local" ? "ui.action.import" : "ui.action.download")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="mesh-panel">
        <div className="mesh-section-title">
          <h2>{t("ui.nav.providers")}</h2>
          <button type="button" onClick={openProviders}>
            {t("ui.action.addProvider")}
          </button>
        </div>
        <label className="mesh-switch">
          <input
            type="checkbox"
            checked={noTraining}
            onChange={(event) => {
              const next = event.target.checked;
              void act(() => client.run("set_privacy", { noTraining: next }));
            }}
          />
          <span>{t("ui.catalog.noTraining")}</span>
        </label>
        <p className="mesh-hint">{t("ui.catalog.noTrainingHint")}</p>
        <ul className="mesh-record-list">
          {data.providers
            .filter((provider) => !noTraining || provider.training === "no")
            .map((provider) => (
              <li key={provider.id}>
                <span>{provider.label || provider.id}</span>
                <small>
                  {t(
                    provider.training === "no"
                      ? "ui.provider.trainingNo"
                      : provider.training === "yes"
                        ? "ui.provider.trainingYes"
                        : provider.training === "depends"
                          ? "ui.provider.depends"
                          : "ui.common.unknown",
                  )}
                </small>
                {provider.prototypeOnly && <small>{t("ui.provider.prototype")}</small>}
                {provider.termsUrl?.startsWith("https://") && (
                  <a href={provider.termsUrl} target="_blank" rel="noreferrer">
                    {t("ui.catalog.terms")}
                  </a>
                )}
              </li>
            ))}
        </ul>
      </section>
    </div>
  );
}

/** History and the spending cap need the Core online and an active Pro license. */
function ProRequired({ data }: { data: Snapshot }) {
  const { t } = useTranslation();
  const key = !data.inspector
    ? "ui.common.unavailable"
    : data.license === "unavailable"
      ? "ui.license.unavailable"
      : "ui.license.required";
  return <div className="mesh-panel">{t(key)}</div>;
}
const proReady = (data: Snapshot) => data.inspector && data.license === "active";

async function loadUsage(client: DesktopClient): Promise<UsageReport> {
  const from = Date.now() - 30 * 86_400_000;
  const records: RouteRecord[] = [];
  let cursor: string | undefined;
  // shortcut: shows at most the latest 1,000 requests of 30 days; page on demand if people pass that.
  do {
    const page = await client.run("usage", { from, limit: 200, ...(cursor && { cursor }) });
    records.push(...page.data.map(toRouteRecord));
    cursor = page.nextCursor;
  } while (cursor && records.length < 1000);
  const summary = await client.run("usage_summary", { groupBy: "month", from });
  return { records, ...(summary.fx && { usdToBrl: summary.fx.usdToBrl }) };
}

export function HistoryPage({ data, client }: Omit<PageProps, "act">) {
  const { t, i18n } = useTranslation();
  const [report, setReport] = useState<UsageReport>();
  const [period, setPeriod] = useState("30");
  const [provider, setProvider] = useState("");
  const [failure, setFailure] = useState(false);
  const ready = proReady(data);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void loadUsage(client)
      .then((usage) => {
        if (active) setReport(usage);
      })
      .catch(() => {
        if (active) setFailure(true);
      });
    return () => {
      active = false;
    };
  }, [client, ready]);
  if (!ready) return <ProRequired data={data} />;
  if (failure) return <div className="mesh-panel">{t("ui.common.unavailable")}</div>;
  if (!report) return <p>{t("ui.common.loading")}</p>;
  const isPt = i18n.language === "pt";
  const locale = isPt ? "pt-BR" : "en-US";
  const multiplier = isPt && report.usdToBrl ? report.usdToBrl : 1;
  const currency = Intl.NumberFormat(locale, {
    style: "currency",
    currency: isPt && report.usdToBrl ? "BRL" : "USD",
    maximumFractionDigits: 4,
  });
  const money = (micros?: number) =>
    micros === undefined ? t("ui.common.unknown") : currency.format((micros * multiplier) / 1_000_000);
  const rows = report.records.filter(
    (row) => row.at >= Date.now() - Number(period) * 86_400_000 && (!provider || row.provider === provider),
  );
  const sum = (key: "costMicros" | "savedMicros") => rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  const total = Math.max(sum("costMicros"), sum("savedMicros"), 1);
  const grouping = Intl.DateTimeFormat(
    locale,
    period === "1" ? { hour: "numeric" } : { month: "short", day: "numeric" },
  );
  const intervals = new Map<string, { spent: number; saved: number }>();
  for (const row of rows) {
    const label = grouping.format(row.at);
    const interval = intervals.get(label) ?? { spent: 0, saved: 0 };
    interval.spent += row.costMicros ?? 0;
    interval.saved += row.savedMicros ?? 0;
    intervals.set(label, interval);
  }
  return (
    <section className="mesh-panel">
      <div className="mesh-toolbar">
        <label>
          {t("ui.usage.period")}
          <select value={period} onChange={(event) => setPeriod(event.target.value)}>
            <option value="1">{t("ui.usage.lastDay")}</option>
            <option value="30">{t("ui.usage.lastMonth")}</option>
          </select>
        </label>
        <label>
          {t("ui.overview.provider")}
          <select value={provider} onChange={(event) => setProvider(event.target.value)}>
            <option value="">{t("ui.usage.all")}</option>
            {[...new Set(report.records.flatMap((row) => (row.provider ? [row.provider] : [])))].map(
              (item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ),
            )}
          </select>
        </label>
      </div>
      <div className="mesh-cost-chart">
        {(["costMicros", "savedMicros"] as const).map((key) => (
          <div key={key}>
            <strong>{t(key === "costMicros" ? "ui.usage.cost" : "ui.usage.saved")}</strong>
            <span>{money(sum(key))}</span>
            <meter
              min={0}
              max={total}
              value={sum(key)}
              aria-label={t(key === "costMicros" ? "ui.usage.cost" : "ui.usage.saved")}
            />
          </div>
        ))}
      </div>
      {intervals.size > 0 && (
        <ul className="mesh-record-list">
          {[...intervals].map(([label, amounts]) => (
            <li key={label} className="mesh-cost-interval">
              <strong>{label}</strong>
              <div>
                <span>
                  {t("ui.usage.cost")} {money(amounts.spent)}
                </span>
                <meter min={0} max={total} value={amounts.spent} aria-label={t("ui.usage.cost")} />
              </div>
              <div>
                <span>
                  {t("ui.usage.saved")} {money(amounts.saved)}
                </span>
                <meter min={0} max={total} value={amounts.saved} aria-label={t("ui.usage.saved")} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.length === 0 ? (
        <p>{t("ui.common.empty")}</p>
      ) : (
        <ul className="mesh-record-list">
          {rows.map((row) => (
            <li key={row.id}>
              <details>
                <summary>
                  <time dateTime={new Date(row.at).toISOString()}>
                    {new Date(row.at).toLocaleString(locale)}
                  </time>
                  <span>{row.provider}</span>
                  <span>{row.realModel}</span>
                  <span>{money(row.costMicros)}</span>
                </summary>
                <dl className="mesh-metrics">
                  <div>
                    <dt>{t("ui.overview.route")}</dt>
                    <dd>{row.model}</dd>
                  </div>
                  <div>
                    <dt>{t("ui.overview.effort")}</dt>
                    <dd>{t(`effort.${row.effort}.label`)}</dd>
                  </div>
                  <div>
                    <dt>{t("ui.overview.latency")}</dt>
                    <dd>{`${String(row.latencyMs)} ms`}</dd>
                  </div>
                  <div>
                    <dt>{t("ui.common.status")}</dt>
                    <dd>
                      {t(row.status === "cancelled" ? "ui.common.cancelled" : `ui.usage.${row.status}`)}
                    </dd>
                  </div>
                </dl>
                {!!row.attempts?.length && (
                  <ul>
                    {row.attempts.map((attempt, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: Attempts form an immutable, ordered log with possible repeats.
                      <li key={index}>
                        {attempt.provider +
                          " / " +
                          attempt.model +
                          " · " +
                          attempt.outcome +
                          " · " +
                          attempt.latencyMs +
                          " ms"}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const budgetScopes = ["global", "provider", "virtual_model", "request"] as const;
const scopeLabels = {
  global: "ui.budget.scopeGlobal",
  provider: "ui.budget.scopeProvider",
  virtual_model: "ui.budget.scopeVirtualModel",
  request: "ui.budget.scopeRequest",
} as const;
const newBudget = (): BudgetState => ({
  id: `limit-${crypto.randomUUID().slice(0, 8)}`,
  scope: "global",
  period: "month",
  limitMicros: 10_000_000,
  currency: "USD",
  action: "downgrade",
  alertThresholds: [50, 80, 100],
  enabled: true,
  spentMicros: 0,
  reservedMicros: 0,
  alerted: [],
});

export function BudgetPage({ data, client, act }: PageProps) {
  const { t, i18n } = useTranslation();
  const [budgets, setBudgets] = useState<BudgetState[]>();
  const [failed, setFailed] = useState(false);
  const ready = proReady(data);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void client
      .run("budgets", undefined)
      .then((next) => {
        if (active) setBudgets(next);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [client, ready]);
  if (!ready) return <ProRequired data={data} />;
  if (failed) return <div className="mesh-panel">{t("ui.common.unavailable")}</div>;
  if (!budgets) return <p>{t("ui.common.loading")}</p>;
  const locale = i18n.language === "pt" ? "pt-BR" : "en-US";
  const money = (micros: number, currency: string) =>
    Intl.NumberFormat(locale, { style: "currency", currency }).format(micros / 1_000_000);
  const paidProviders = [...new Set(data.providers.filter((p) => p.tier === "paid").map((p) => p.provider))];
  const update = (index: number, change: Partial<BudgetState>) =>
    setBudgets(budgets.map((budget, i) => (i === index ? { ...budget, ...change } : budget)));
  const save = (event: FormEvent) => {
    event.preventDefault();
    const rules = budgets.map(
      ({ periodStart: _start, spentMicros: _spent, reservedMicros: _reserved, alerted: _alerted, ...rule }) =>
        rule,
    );
    void act(async () => setBudgets(await client.run("save_budgets", rules)));
  };
  return (
    <form className="mesh-stack" onSubmit={save}>
      {budgets.length === 0 && <div className="mesh-panel">{t("ui.budget.empty")}</div>}
      {budgets.map((budget, index) => {
        const level = Math.max(0, ...budget.alerted);
        const targets =
          budget.scope === "provider" ? paidProviders : budget.scope === "virtual_model" ? modelIds : [];
        return (
          <section key={budget.id} className="mesh-panel mesh-stack">
            <div className="mesh-section-title">
              <strong className="mesh-budget-total">
                {budget.period === "request"
                  ? money(budget.limitMicros, budget.currency)
                  : t("ui.budget.usedOf", {
                      amount: money(budget.spentMicros + budget.reservedMicros, budget.currency),
                      limit: money(budget.limitMicros, budget.currency),
                    })}
              </strong>
              <button
                type="button"
                aria-label={t("ui.action.remove")}
                title={t("ui.action.remove")}
                onClick={() => setBudgets(budgets.filter((_, i) => i !== index))}
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </div>
            {budget.period !== "request" && (
              <meter
                aria-label={t("ui.budget.limit")}
                min={0}
                max={Math.max(budget.limitMicros, 1)}
                high={budget.limitMicros * 0.8}
                value={Math.min(budget.spentMicros + budget.reservedMicros, budget.limitMicros)}
              />
            )}
            {level > 0 && (
              <p className="mesh-budget-alert" role="status">
                {t("ui.budget.threshold", { threshold: level })}
              </p>
            )}
            <div className="mesh-form">
              <label>
                {t("ui.budget.scope")}
                <select
                  value={budget.scope}
                  onChange={(event) => {
                    const scope = budgetScopes.find((item) => item === event.target.value) ?? "global";
                    const { scopeRef: _ref, ...rest } = budget;
                    const next = {
                      ...rest,
                      scope,
                      period: scope === "request" ? "request" : "month",
                    } as const;
                    setBudgets(budgets.map((item, i) => (i === index ? next : item)));
                  }}
                >
                  {budgetScopes.map((scope) => (
                    <option key={scope} value={scope}>
                      {t(scopeLabels[scope])}
                    </option>
                  ))}
                </select>
              </label>
              {targets.length > 0 && (
                <label>
                  {t("ui.budget.target")}
                  <select
                    required
                    value={budget.scopeRef ?? ""}
                    onChange={(event) => update(index, { scopeRef: event.target.value })}
                  >
                    <option value="" disabled>
                      {t("ui.budget.target")}
                    </option>
                    {targets.map((target) => (
                      <option key={target} value={target}>
                        {target}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {t("ui.budget.limit")}
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={budget.limitMicros / 1_000_000}
                  onChange={(event) =>
                    update(index, { limitMicros: Math.round(Number(event.target.value) * 1_000_000) })
                  }
                />
              </label>
              <label>
                {t("ui.budget.currency")}
                <select
                  value={budget.currency}
                  onChange={(event) =>
                    update(index, { currency: event.target.value === "BRL" ? "BRL" : "USD" })
                  }
                >
                  {(["USD", "BRL"] as const).map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </label>
              {budget.scope !== "request" && (
                <label>
                  {t("ui.budget.period")}
                  <select
                    value={budget.period}
                    onChange={(event) =>
                      update(index, { period: event.target.value === "day" ? "day" : "month" })
                    }
                  >
                    <option value="day">{t("ui.budget.daily")}</option>
                    <option value="month">{t("ui.budget.monthly")}</option>
                  </select>
                </label>
              )}
              <label>
                {t("ui.budget.action")}
                <select
                  value={budget.action}
                  onChange={(event) =>
                    update(index, { action: event.target.value === "hard_stop" ? "hard_stop" : "downgrade" })
                  }
                >
                  <option value="hard_stop">{t("ui.budget.stop")}</option>
                  <option value="downgrade">{t("ui.budget.downgrade")}</option>
                </select>
              </label>
              <label className="mesh-switch">
                <input
                  type="checkbox"
                  checked={budget.enabled}
                  onChange={(event) => update(index, { enabled: event.target.checked })}
                />
                <span>{t("ui.budget.enabled")}</span>
              </label>
            </div>
          </section>
        );
      })}
      <div className="mesh-actions">
        <button type="button" onClick={() => setBudgets([...budgets, newBudget()])}>
          <Plus size={15} aria-hidden="true" />
          {t("ui.budget.add")}
        </button>
        <button type="submit" className="mesh-primary">
          {t("ui.action.save")}
        </button>
      </div>
    </form>
  );
}

export function ConnectPage({ data, client, act }: PageProps) {
  const { t } = useTranslation();
  const [key, setKey] = useState("");
  const [selected, setSelected] = useState("openai");
  const [copied, setCopied] = useState(false);
  const base = `http://127.0.0.1:${data.port}`;
  const token = key || "<OPENMESH_LOCAL_KEY>";
  const messages = [{ role: "user", content: t("ui.connect.samplePrompt") }];
  const curlBody = JSON.stringify({ model: "mesh-go", messages }).replaceAll("'", "'\\''");
  const snippets: Record<string, string> = {
    openai: `from openai import OpenAI\n\nclient = OpenAI(base_url="${base}/v1", api_key="${token}")\nclient.chat.completions.create(model="mesh-go", messages=${JSON.stringify(messages)})`,
    anthropic: `from anthropic import Anthropic\n\nclient = Anthropic(base_url="${base}", auth_token="${token}")\nclient.messages.create(model="mesh-pro", max_tokens=256, messages=${JSON.stringify(messages)})`,
    claude:
      "export ANTHROPIC_BASE_URL=" +
      base +
      '\nexport ANTHROPIC_AUTH_TOKEN="' +
      token +
      '"\nexport ANTHROPIC_MODEL=mesh-pro\nexport ANTHROPIC_DEFAULT_HAIKU_MODEL=mesh-go\nclaude',
    cursor: t("ui.connect.cursorConfig", { url: `${base}/v1`, key: token, model: "mesh-go" }),
    editorContinue:
      "models:\n  - name: Mesh Go\n    provider: openai\n    model: mesh-go\n    apiBase: " +
      base +
      "/v1\n    apiKey: " +
      token,
    curl: `curl ${base}/v1/chat/completions -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '${curlBody}'`,
  };
  const copy = (text: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  };
  return (
    <div className="mesh-stack">
      <section className="mesh-panel">
        <h2>{t(`ui.connect.${data.hasLocalKey ? "keyActive" : "keyNone"}`)}</h2>
        {!key && (
          <div className="mesh-actions">
            <button
              type="button"
              className="mesh-primary"
              onClick={() =>
                void act(async () => {
                  const result = await client.run("generate_local_key", undefined);
                  setKey(result.key);
                })
              }
            >
              {t("ui.action.generate")}
            </button>
            {data.hasLocalKey && (
              <button type="button" onClick={() => void act(() => client.run("revoke_local_key", undefined))}>
                {t("ui.action.revoke")}
              </button>
            )}
          </div>
        )}
        {!!key && (
          <div className="mesh-key">
            <p>{t("ui.connect.keyOnce")}</p>
            <code>{key}</code>
            <div className="mesh-actions">
              <button type="button" onClick={() => copy(key)}>
                {t("ui.action.copy")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setKey("");
                  setCopied(false);
                }}
              >
                {t("ui.action.dismiss")}
              </button>
            </div>
          </div>
        )}
      </section>
      <section className="mesh-panel mesh-stack">
        <p>{t("ui.connect.instructions")}</p>
        <dl className="mesh-metrics">
          <div>
            <dt>{t("ui.connect.openaiUrl")}</dt>
            <dd>
              <code>{`${base}/v1`}</code>
            </dd>
          </div>
          <div>
            <dt>{t("ui.connect.anthropicUrl")}</dt>
            <dd>
              <code>{base}</code>
            </dd>
          </div>
        </dl>
        <fieldset className="mesh-segmented">
          <legend className="mesh-visually-hidden">{t("ui.connect.client")}</legend>
          {Object.keys(snippets).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={selected === name}
              onClick={() => {
                setSelected(name);
                setCopied(false);
              }}
            >
              {t(`ui.connect.${name}`)}
            </button>
          ))}
        </fieldset>
        <div className="mesh-codeblock">
          <button type="button" className="mesh-copy" onClick={() => copy(snippets[selected] ?? "")}>
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            {t(copied ? "ui.connect.copied" : "ui.action.copy")}
          </button>
          <pre className="mesh-code">
            <code>{snippets[selected]}</code>
          </pre>
        </div>
      </section>
    </div>
  );
}

export function SettingsPage({ data, client, act }: PageProps) {
  const { t } = useTranslation();
  const [port, setPort] = useState(data.port);
  const [license, setLicense] = useState("");
  const [updateChecked, setUpdateChecked] = useState(false);
  const action = data.online ? "restart" : "start";
  return (
    <div className="mesh-stack">
      <section className="mesh-panel">
        <h2>{t("ui.overview.endpoint")}</h2>
        <form
          className="mesh-toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            void act(() => client.run("server_control", { action, port }));
          }}
        >
          <label>
            {t("ui.overview.port")}
            <input
              type="number"
              min="1"
              max="65535"
              required
              value={port}
              onChange={(event) => setPort(Number(event.target.value))}
            />
          </label>
          <button type="submit" className="mesh-primary">
            {t(`ui.action.${action}`)}
          </button>
          {data.online && (
            <button
              type="button"
              onClick={() =>
                void act(() => client.run("server_control", { action: "stop", port: data.port }))
              }
            >
              {t("ui.action.stop")}
            </button>
          )}
        </form>
      </section>
      {data.updateConfigured && (
        <section className="mesh-panel">
          <h2>{t("ui.update.title")}</h2>
          <p>
            {t(
              data.availableUpdate
                ? "ui.update.available"
                : updateChecked
                  ? "ui.update.current"
                  : "ui.update.checkDescription",
              { version: data.availableUpdate ?? "" },
            )}
          </p>
          <div className="mesh-actions">
            <button
              type="button"
              onClick={() =>
                void act(async () => {
                  await client.run("check_update", undefined);
                  setUpdateChecked(true);
                })
              }
            >
              {t("ui.update.check")}
            </button>
            {data.availableUpdate && (
              <button
                type="button"
                className="mesh-primary"
                onClick={() => {
                  const version = data.availableUpdate;
                  if (version) void act(() => client.run("install_update", { version }));
                }}
              >
                {t("ui.update.install")}
              </button>
            )}
          </div>
        </section>
      )}
      {data.cloudUrl && <AccountPanel data={data} client={client} act={act} />}
      <section className="mesh-panel">
        <h2>{t("ui.license.activation")}</h2>
        <p>{t(`ui.license.${data.license}`)}</p>
        {data.cloudUrl && data.license !== "active" && (
          <p className="mesh-hint">{t("ui.license.buy", { url: data.cloudUrl })}</p>
        )}
        {data.license !== "unavailable" && data.license !== "active" && (
          <form
            className="mesh-toolbar"
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                await client.run("activate_license", { license });
                setLicense("");
              });
            }}
          >
            <label>
              {t("ui.license.code")}
              <input
                type="password"
                required
                value={license}
                onChange={(event) => setLicense(event.target.value)}
              />
            </label>
            <button type="submit">{t("ui.action.activate")}</button>
          </form>
        )}
      </section>
    </div>
  );
}

/** Sign-in to the OpenMesh account, which brings the Pro license and syncs profiles and limits. */
function AccountPanel({ data, client, act }: PageProps) {
  const { t } = useTranslation();
  const [account, setAccount] = useState<AccountInfo>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  useEffect(() => {
    if (!data.signedIn) return setAccount(undefined);
    let active = true;
    client.run("account", undefined).then(
      (value) => active && setAccount(value),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [data.signedIn, client]);
  return (
    <section className="mesh-panel">
      <h2>{t("ui.account.title")}</h2>
      {data.signedIn ? (
        <>
          <p>{account ? t("ui.account.signedInAs", { email: account.email }) : t("ui.common.loading")}</p>
          <p className="mesh-muted">
            {t(account?.license ? "ui.account.proFromAccount" : "ui.account.description")}
          </p>
          <div className="mesh-actions">
            <button type="button" onClick={() => void act(() => syncAccount(client))}>
              {t("ui.account.syncNow")}
            </button>
            <button type="button" onClick={() => void act(() => client.run("account_sign_out", undefined))}>
              {t("ui.account.signOut")}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="mesh-muted">{t("ui.account.description")}</p>
          <form
            className="mesh-toolbar"
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                await client.run("account_sign_in", { email, password });
                setPassword("");
              });
            }}
          >
            <label>
              {t("ui.account.email")}
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label>
              {t("ui.account.password")}
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <button type="submit" className="mesh-primary">
              {t("ui.account.signIn")}
            </button>
          </form>
          <p className="mesh-hint">{t("ui.account.create", { url: data.cloudUrl })}</p>
        </>
      )}
    </section>
  );
}
