import { ArrowLeft, Cpu, Gauge, Search, Split } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageProps } from "./dashboard.js";
import type { CatalogModel, EngineMetrics } from "./desktop-client.js";
import { Optimizer } from "./optimizer.js";
import { formatBytes, Glyph, Segmented } from "./parts.js";

const fitLabels = {
  gpu: "ui.catalog.fit.gpu",
  partial: "ui.catalog.fit.partial",
  cpu: "ui.catalog.fit.cpu",
  none: "ui.catalog.fit.none",
  split: "ui.catalog.fit.split",
} as const;

export function CatalogPage({
  data,
  client,
  act,
  openPublication,
}: PageProps & { openPublication: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const [source, setSource] = useState<CatalogModel["source"]>("catalog");
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  /** The search to go back to after opening one Hugging Face repository. */
  const [results, setResults] = useState<string>();
  const [commercial, setCommercial] = useState(false);
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pendingUntil, setPendingUntil] = useState(0);
  const [modelAction, setModelAction] = useState<{ id: string; action: "load" | "benchmark" }>();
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
  const benchmarking = data.engine?.phase === "preparing";
  useEffect(() => {
    if (!downloading && !benchmarking && !pendingUntil) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const updated = await client.run("list_catalog", { source, search: query });
        if (active) {
          setModels(updated);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      } finally {
        if (active) {
          if (pendingUntil && Date.now() >= pendingUntil) setPendingUntil(0);
          timer = setTimeout(refresh, 2500);
        }
      }
    }
    timer = setTimeout(refresh, 2500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [benchmarking, client, downloading, pendingUntil, query, source]);
  const reload = async () => setModels(await client.run("list_catalog", { source, search: query }));
  async function runModelAction(id: string, action: "load" | "benchmark") {
    setModelAction({ id, action });
    try {
      await act(async () => {
        await client.run("catalog_action", { id, action });
        if (action === "benchmark") setPendingUntil(Date.now() + 15000);
        await reload();
      });
    } finally {
      setModelAction(undefined);
    }
  }
  /** Saves the choice; a model already in memory reloads with it. */
  async function setSplit(model: CatalogModel, enabled: boolean, highContext: boolean) {
    setModelAction({ id: model.id, action: "load" });
    try {
      await act(async () => {
        await client.run("split_model", { id: model.id, enabled, highContext });
        try {
          if (model.loaded) await client.run("catalog_action", { id: model.id, action: "load" });
        } finally {
          await reload();
        }
      });
    } finally {
      setModelAction(undefined);
    }
  }
  const search = (next: string) => {
    setTerm(next);
    setQuery(next);
  };
  const visible = models.filter((model) => !commercial || model.commercialUse === true);
  const ignis = data.engine?.kind === "ignis";
  const published = (model: CatalogModel) =>
    ignis &&
    !!data.publication?.grants.some((grant) => grant.allLocal === true || grant.models.includes(model.id));

  function actions(model: CatalogModel): ReactNode {
    if (model.installed)
      return (
        <>
          {ignis && (
            <button type="button" className="mesh-primary" onClick={() => openPublication(model.id)}>
              {t(published(model) ? "ui.publish.view" : "ui.publish.action")}
            </button>
          )}
          {model.format === "GGUF" && ignis && (
            <>
              {!model.loaded && (
                <button
                  type="button"
                  disabled={!!modelAction || benchmarking}
                  onClick={() => void runModelAction(model.id, "load")}
                >
                  {t(
                    modelAction?.id === model.id && modelAction.action === "load"
                      ? "ui.catalog.loadingModel"
                      : "ui.catalog.loadModel",
                  )}
                </button>
              )}
              {model.modality !== "embeddings" && (
                <button
                  type="button"
                  className="mesh-icon-button"
                  disabled={!!modelAction || benchmarking}
                  aria-label={t(benchmarking ? "ui.catalog.benchmarking" : "ui.catalog.benchmark")}
                  title={t(benchmarking ? "ui.catalog.benchmarking" : "ui.catalog.benchmark")}
                  onClick={() => void runModelAction(model.id, "benchmark")}
                >
                  <Gauge size={18} aria-hidden="true" />
                </button>
              )}
            </>
          )}
        </>
      );
    if (model.downloading)
      return model.download ? (
        <button
          type="button"
          onClick={() =>
            void act(async () => {
              if (!model.download) return;
              await client.run("catalog_action", { id: model.download.id, action: "cancel" });
              await reload();
            })
          }
        >
          {t("ui.catalog.cancelDownload")}
        </button>
      ) : null;
    if (source === "hf" && !model.detail)
      return (
        <button
          type="button"
          onClick={() => {
            setResults(query);
            search(model.id);
          }}
        >
          {t("ui.catalog.selectFile")}
        </button>
      );
    return (
      <button
        type="button"
        onClick={() =>
          void act(async () => {
            await client.run("install_model", {
              id: model.id,
              source,
              ...(model.detail && { detail: model.detail }),
            });
            setPendingUntil(Date.now() + 15000);
            await reload();
          })
        }
      >
        {t(source === "local" ? "ui.action.import" : "ui.action.download")}
      </button>
    );
  }

  const list = (rows: CatalogModel[]) => (
    <ul className={source === "catalog" ? "mesh-models" : "mesh-models is-list"}>
      {rows.map((model) => (
        <ModelCard
          key={`${model.id}/${model.detail ?? ""}`}
          model={model}
          engine={data.engine}
          published={model.installed && published(model)}
          splitBusy={!!modelAction || benchmarking}
          onSplit={ignis ? setSplit : undefined}
        >
          {actions(model)}
        </ModelCard>
      ))}
    </ul>
  );
  const found = source === "local" ? visible.filter((model) => !model.installed) : [];
  const main = source === "local" ? visible.filter((model) => model.installed) : visible;
  const count = Intl.NumberFormat(i18n.language === "pt" ? "pt-BR" : "en-US");
  return (
    <div className="mesh-stack">
      <div className="mesh-catalog-bar">
        <Segmented
          label={t("ui.catalog.sources")}
          value={source}
          onChange={(next) => {
            if (next === source) return;
            setModels([]);
            setSource(next);
            setResults(undefined);
            search("");
          }}
          options={[
            { id: "catalog", label: t("ui.catalog.source") },
            { id: "hf", label: t("ui.catalog.hf") },
            { id: "local", label: t("ui.catalog.local") },
          ]}
        />
        <label className="mesh-switch">
          <input
            type="checkbox"
            checked={commercial}
            onChange={(event) => setCommercial(event.target.checked)}
          />
          <span>{t("ui.catalog.commercial")}</span>
        </label>
      </div>
      <form
        className="mesh-search"
        onSubmit={(event) => {
          event.preventDefault();
          setResults(undefined);
          setQuery(term);
        }}
      >
        <Search size={18} aria-hidden="true" />
        <input
          type="search"
          aria-label={t("ui.catalog.modelSearch")}
          placeholder={t(source === "hf" ? "ui.catalog.modelSearch" : "ui.catalog.nameSearch")}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
        />
        <button type="submit">{t("ui.catalog.search")}</button>
      </form>
      <Hardware engine={data.engine} />
      <Optimizer data={data} client={client} act={act} />
      {source === "hf" && results !== undefined && (
        <button
          type="button"
          className="mesh-back"
          onClick={() => {
            search(results);
            setResults(undefined);
          }}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          {t("ui.catalog.back")}
        </button>
      )}
      {loading ? (
        <p role="status">{t("ui.common.loading")}</p>
      ) : error ? (
        <div className="mesh-empty">{t("ui.common.error")}</div>
      ) : visible.length === 0 ? (
        <div className="mesh-empty">
          {t(
            source === "hf" && query.trim().length < 2
              ? "ui.catalog.hfStart"
              : source === "local" && !query && !commercial
                ? "ui.catalog.localEmpty"
                : "ui.catalog.empty",
          )}
        </div>
      ) : (
        <>
          {main.length > 0 && list(main)}
          {found.length > 0 && (
            <>
              <h2 className="mesh-list-title">
                {t("ui.catalog.found")} <span className="mesh-muted">{count.format(found.length)}</span>
              </h2>
              {list(found)}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** What the computer has to offer, so each model's size means something. */
function Hardware({ engine }: { engine: EngineMetrics | undefined }) {
  const { t, i18n } = useTranslation();
  if (!engine?.gpu || !engine.vramTotalMb || engine.vramFreeMb === undefined) return null;
  const used = Math.max(0, engine.vramTotalMb - engine.vramFreeMb);
  const size = (mb: number) => formatBytes(mb * 1024 ** 2, i18n.language);
  return (
    <div className="mesh-hardware">
      <Cpu size={18} aria-hidden="true" />
      <strong>{engine.gpu}</strong>
      <meter aria-label={t("ui.engine.vram")} min={0} max={engine.vramTotalMb} value={used} />
      <span>
        {t("ui.catalog.vramFree", { free: size(engine.vramFreeMb), total: size(engine.vramTotalMb) })}
      </span>
    </div>
  );
}

function SplitPanel({
  model,
  split,
  engine,
  busy,
  onChange,
}: {
  model: CatalogModel;
  split: NonNullable<CatalogModel["split"]>;
  engine: EngineMetrics | undefined;
  busy: boolean;
  onChange: (model: CatalogModel, enabled: boolean, highContext: boolean) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const ram = formatBytes(split.ramMb * 1024 ** 2, i18n.language);
  // Loaded experts already count as RAM in use, so only the total says something then.
  const available = model.loaded ? engine?.ramTotalMb : engine?.ramFreeMb;
  const tight = available !== undefined && split.ramMb > available;
  return (
    <div className="mesh-split" data-on={split.enabled}>
      <label>
        <Split size={20} aria-hidden="true" />
        <span>
          <strong>{t("ui.catalog.split.title")}</strong>
          <small>{t("ui.catalog.split.hint")}</small>
        </span>
        <input
          type="checkbox"
          aria-label={t("ui.catalog.split.title")}
          checked={split.enabled}
          disabled={busy}
          onChange={(event) => void onChange(model, event.target.checked, split.highContext)}
        />
      </label>
      {split.highContextAvailable && (
        <label>
          <span>{t("ui.catalog.split.context")}</span>
          <input
            type="checkbox"
            aria-label={t("ui.catalog.split.context")}
            checked={split.enabled && split.highContext}
            disabled={busy || !split.enabled}
            onChange={(event) => void onChange(model, true, event.target.checked)}
          />
        </label>
      )}
      <p className={tight ? "is-warning" : undefined}>
        {t(tight ? "ui.catalog.split.ramTight" : "ui.catalog.split.ram", { size: ram })}
      </p>
    </div>
  );
}

function ModelCard({
  model,
  engine,
  published,
  splitBusy,
  onSplit,
  children,
}: {
  model: CatalogModel;
  engine: EngineMetrics | undefined;
  published: boolean;
  splitBusy: boolean;
  onSplit: ((model: CatalogModel, enabled: boolean, highContext: boolean) => Promise<void>) | undefined;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const size = (bytes: number) => formatBytes(bytes, i18n.language);
  const total = engine?.vramTotalMb;
  const taken = total === undefined ? 0 : Math.max(0, total - (engine?.vramFreeMb ?? total));
  // A loaded model is already part of the memory in use.
  const used = model.loaded ? Math.max(0, taken - (model.vramMb ?? 0)) : taken;
  const gauge = !!(model.fit || model.benchmark);
  const share = (mb: number) => `${Math.min(100, (100 * mb) / (total || 1))}%`;
  return (
    <li className="mesh-model" data-loaded={model.loaded === true}>
      <Glyph name={model.name} />
      <div className="mesh-model-title">
        <h3>{model.name}</h3>
        <div className="mesh-tags">
          {model.modality && <span>{t(`ui.catalog.modality.${model.modality}`)}</span>}
          {model.format && (
            <span>
              {model.format} {model.quantization}
            </span>
          )}
          <span>{model.license ?? t("ui.catalog.unknownLicense")}</span>
          {model.sizeBytes && !gauge && <span>{size(model.sizeBytes)}</span>}
          {model.commercialUse === false && (
            <span className="is-warning">{t("ui.catalog.notCommercial")}</span>
          )}
          {model.downloads !== undefined && (
            <span>{t("ui.catalog.downloads", { count: model.downloads.toLocaleString(i18n.language) })}</span>
          )}
        </div>
      </div>
      {(model.installed || published) && (
        <div className="mesh-model-state">
          <span className={model.loaded ? "mesh-badge is-hot" : "mesh-badge"}>
            {t(model.loaded ? "ui.catalog.loaded" : "ui.catalog.installed")}
          </span>
          {published && <span className="mesh-badge is-live">{t("ui.publish.active")}</span>}
        </div>
      )}
      {model.downloading && !model.installed ? (
        <div className="mesh-fit">
          <progress
            aria-label={t("ui.catalog.downloadRequested")}
            {...(model.download?.total && { max: model.download.total, value: model.download.bytes })}
          />
          <div>
            <span>{t("ui.catalog.downloadRequested")}</span>
            {model.download?.total && (
              <span>
                {t("ui.catalog.progress", {
                  done: size(model.download.bytes),
                  total: size(model.download.total),
                })}
              </span>
            )}
          </div>
        </div>
      ) : (
        gauge && (
          <div className="mesh-fit" data-fit={model.fit}>
            {model.fit && model.vramMb && total ? (
              <div className="mesh-fit-bar" aria-hidden="true">
                <i style={{ width: share(used) }} />
                <b style={{ width: share(model.vramMb) }} />
              </div>
            ) : null}
            <div>
              {model.benchmark ? (
                <strong>
                  {t("ui.catalog.benchmarkResult", {
                    engine: model.benchmark.engine,
                    rate: model.benchmark.tokensPerSecond.toFixed(1),
                  })}
                </strong>
              ) : (
                <span>{model.fit && t(model.loaded ? "ui.catalog.fit.loaded" : fitLabels[model.fit])}</span>
              )}
              {model.sizeBytes && <span>{size(model.sizeBytes)}</span>}
            </div>
          </div>
        )
      )}
      {model.installed && model.split && onSplit && (
        <SplitPanel model={model} split={model.split} engine={engine} busy={splitBusy} onChange={onSplit} />
      )}
      <div className="mesh-model-actions">{children}</div>
    </li>
  );
}
