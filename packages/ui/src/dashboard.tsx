import {
  Activity,
  Blocks,
  Cable,
  CircleGauge,
  Database,
  History,
  PanelTop,
  Settings2,
  Shield,
  SunMoon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DesktopClient, EngineMetrics, Locale, ModelId, Snapshot } from "./desktop-client.js";
import { BudgetPage, CatalogPage, ConnectPage, HistoryPage, ProvidersPage, SettingsPage } from "./screens.js";

const navigation = [
  { id: "overview", icon: PanelTop },
  { id: "providers", icon: Blocks },
  { id: "catalog", icon: Database },
  { id: "history", icon: History },
  { id: "budget", icon: Shield },
  { id: "connect", icon: Cable },
  { id: "settings", icon: Settings2 },
] as const;
type View = (typeof navigation)[number]["id"];
const modelNames: Record<ModelId, string> = {
  "modal-m1.0-pro": "virtualModel.modal.name",
  "titan-t1-ultra": "virtualModel.titan.name",
  "studio-v1-max": "virtualModel.studio.name",
};

const getSetting = (key: string) => globalThis.localStorage?.getItem(key);
const saveSetting = (key: string, value: string) => globalThis.localStorage?.setItem(key, value);

export function Dashboard({ client }: { client: DesktopClient }) {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<View>("overview");
  const [dark, setDark] = useState(() => getSetting("openmesh-theme") !== "light");
  const [data, setData] = useState<Snapshot>();
  const [transparent, setTransparent] = useState(() => getSetting("openmesh-transparent") === "true");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(false);
  const refresh = useCallback(async () => setData(await client.run("snapshot", undefined)), [client]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      try {
        if (!document.hidden) {
          const snapshot = await client.run("snapshot", undefined);
          if (active) setData(snapshot);
        }
      } catch {
        if (active) setError("ui.common.error");
      } finally {
        if (active) timer = setTimeout(update, 2500);
      }
    };
    void update();
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [client]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    saveSetting("openmesh-theme", dark ? "dark" : "light");
  }, [dark]);

  useEffect(() => {
    saveSetting("openmesh-transparent", String(transparent));
  }, [transparent]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    setNotice(false);
    try {
      await work();
      await refresh();
      setNotice(true);
      return true;
    } catch (reason) {
      setError(
        typeof reason === "string" &&
          ["credentialEndpoint", "engine", "invalid", "settings", "update", "vault"].includes(reason)
          ? `ui.error.${reason}`
          : "ui.common.error",
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const setLocale = async (locale: Locale) => {
    await i18n.changeLanguage(locale);
    saveSetting("openmesh-locale", locale);
    document.documentElement.lang = locale === "pt" ? "pt-BR" : "en";
    await act(() => client.run("set_locale", { locale }));
  };

  const items = {
    overview: data && (
      <Overview
        data={data}
        transparent={transparent}
        setTransparent={setTransparent}
        act={act}
        client={client}
      />
    ),
    providers: data && <ProvidersPage data={data} client={client} act={act} />,
    catalog: data && (
      <CatalogPage data={data} client={client} act={act} openProviders={() => setView("providers")} />
    ),
    history: data && <HistoryPage data={data} client={client} />,
    budget: data && <BudgetPage data={data} client={client} act={act} />,
    connect: data && <ConnectPage data={data} client={client} act={act} />,
    settings: data && <SettingsPage data={data} client={client} act={act} />,
  };
  return (
    <div className="mesh-shell">
      <aside className="mesh-sidebar">
        <div className="mesh-brand">
          <span className="mesh-mark" aria-hidden="true" />
          {t("ui.app.title")}
        </div>
        <nav className="mesh-nav" aria-label={t("ui.app.title")}>
          {navigation.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={view === id ? "page" : undefined}
              onClick={() => {
                setView(id);
                setError(undefined);
                setNotice(false);
              }}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{t(`ui.nav.${id}`)}</span>
            </button>
          ))}
        </nav>
        <div className="mesh-sidebar-status">
          <span className={data?.online ? "mesh-dot is-live" : "mesh-dot"} />
          {t(data?.online ? "ui.common.online" : "ui.common.offline")}
        </div>
      </aside>
      <main className="mesh-main">
        <header className="mesh-topbar">
          {client.preview && <span className="mesh-preview">{t("ui.app.preview")}</span>}
          <div className="mesh-preferences">
            <label className="mesh-language">
              <span className="mesh-visually-hidden">{t("ui.app.language")}</span>
              <select
                value={i18n.language === "pt" ? "pt" : "en"}
                onChange={(event) => void setLocale(event.target.value === "pt" ? "pt" : "en")}
              >
                <option value="en">{t("ui.app.en")}</option>
                <option value="pt">{t("ui.app.pt")}</option>
              </select>
            </label>
            <button
              type="button"
              className="mesh-icon-button"
              aria-label={t("ui.app.theme")}
              title={t(dark ? "ui.app.light" : "ui.app.dark")}
              onClick={() => setDark(!dark)}
            >
              <SunMoon size={19} aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className="mesh-content">
          <h1>{t(`ui.nav.${view}`)}</h1>
          <div className="mesh-feedback" aria-live="polite">
            {error && <p className="mesh-error">{t(error)}</p>}
            {!error && notice && <p>{t("ui.common.saved")}</p>}
          </div>
          <fieldset className="mesh-view" disabled={busy} aria-busy={busy || !data}>
            {data ? items[view] : <p>{t("ui.common.loading")}</p>}
          </fieldset>
        </div>
      </main>
    </div>
  );
}

export type Act = (work: () => Promise<unknown>) => Promise<boolean>;
export type PageProps = { data: Snapshot; client: DesktopClient; act: Act };

function Overview({
  data,
  transparent,
  setTransparent,
  client,
  act,
}: PageProps & {
  transparent: boolean;
  setTransparent: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const latest = data.latest;
  const engine = data.engine;
  const metrics = [
    { label: "ui.engine.gpu", value: engine?.gpu },
    { label: "ui.engine.runtime", value: engine?.engine },
    { label: "ui.engine.model", value: engine?.loadedModel },
    {
      label: "ui.engine.readingSpeed",
      value:
        engine?.readingTokensPerSecond === undefined ? undefined : `${engine.readingTokensPerSecond} t/s`,
    },
  ];
  return (
    <div className="mesh-stack">
      <div className="mesh-toolbar">
        <label className="mesh-switch">
          <input
            type="checkbox"
            checked={transparent}
            onChange={(event) => setTransparent(event.target.checked)}
          />
          <span>{t(transparent ? "ui.overview.inspect" : "ui.overview.unified")}</span>
        </label>
      </div>
      <section className="mesh-route">
        <div className="mesh-route-top">
          <Activity size={18} aria-hidden="true" />
          <h2>{t("ui.overview.activeRoute")}</h2>
        </div>
        <div className="mesh-route-flow">
          <div className="mesh-route-node">
            <span>{t("ui.overview.route")}</span>
            <strong>{latest ? t(modelNames[latest.model]) : t("ui.common.empty")}</strong>
          </div>
          <div className="mesh-route-node">
            <span>{t("ui.overview.effort")}</span>
            <strong>{latest ? t(`effort.${latest.effort}.label`) : t("ui.common.unknown")}</strong>
          </div>
          {transparent && latest?.realModel && (
            <div className="mesh-route-node mesh-route-real">
              <span>{t("ui.overview.realModel")}</span>
              <strong>{latest.realModel}</strong>
              <small>{latest.provider}</small>
            </div>
          )}
        </div>
      </section>
      <div className="mesh-overview-grid">
        <section className="mesh-panel">
          <h2>{t("ui.overview.health")}</h2>
          {data.providers.length === 0 && <p>{t("ui.common.empty")}</p>}
          <ul className="mesh-provider-summary">
            {data.providers.map((provider) => (
              <li key={provider.id}>
                <span>
                  <span className={`mesh-dot is-${provider.state}`} />
                  {provider.label || provider.provider}
                </span>
                <small>
                  {transparent && provider.requestsRemaining !== undefined
                    ? t("ui.provider.requests", { count: provider.requestsRemaining })
                    : t(
                        provider.state === "unknown" || provider.state === "offline"
                          ? `ui.common.${provider.state}`
                          : `ui.provider.${provider.state}`,
                      )}
                </small>
              </li>
            ))}
          </ul>
        </section>
        <section className="mesh-panel mesh-endpoint">
          <CircleGauge size={23} aria-hidden="true" />
          <h2>{t("ui.overview.endpoint")}</h2>
          <code>{`http://127.0.0.1:${data.port}/v1`}</code>
          <span className="mesh-muted">{t(data.online ? "ui.common.online" : "ui.common.offline")}</span>
        </section>
      </div>
      {engine && (transparent || engine.needsPreparation) && (
        <section className="mesh-panel">
          <div className="mesh-section-title">
            <h2>{t("ui.engine.title")}</h2>
            <span className="mesh-chip">{engine.kind === "ignis" ? "Ignis" : "Ollama"}</span>
          </div>
          <p>{t(`ui.engine.${engine.phase}`)}</p>
          {engine.needsPreparation && engine.phase !== "preparing" && (
            <button
              type="button"
              className="mesh-primary"
              onClick={() => void act(() => client.run("prepare_engine", undefined))}
            >
              {t("ui.action.prepare")}
            </button>
          )}
          {transparent && (
            <>
              <dl className="mesh-metrics">
                {metrics
                  .filter((metric) => metric.value !== undefined)
                  .map((metric) => (
                    <div key={metric.label}>
                      <dt>{t(metric.label)}</dt>
                      <dd>{metric.value}</dd>
                    </div>
                  ))}
              </dl>
              <EngineCharts engine={engine} />
            </>
          )}
        </section>
      )}
    </div>
  );
}

function EngineCharts({ engine }: { engine: EngineMetrics }) {
  const { t, i18n } = useTranslation();
  const number = Intl.NumberFormat(i18n.language === "pt" ? "pt-BR" : "en-US", { maximumFractionDigits: 1 });
  const readings = [
    {
      label: "ui.engine.vram",
      value: memoryUsed(engine.vramTotalMb, engine.vramFreeMb),
      max: engine.vramTotalMb,
      unit: "MB",
    },
    {
      label: "ui.engine.memory",
      value: memoryUsed(engine.ramTotalMb, engine.ramFreeMb),
      max: engine.ramTotalMb,
      unit: "MB",
    },
    { label: "ui.engine.cpu", value: engine.cpuPercent, max: 100, unit: "%" },
    { label: "ui.engine.speed", value: engine.tokensPerSecond, max: undefined, unit: "t/s" },
  ];
  return (
    <div className="mesh-meter-grid">
      {readings.map(({ label, value, max, unit }) =>
        value === undefined ? null : (
          <figure key={label} className="mesh-meter">
            <figcaption>
              {t(label)}{" "}
              <strong>
                {number.format(value)} {unit}
              </strong>
            </figcaption>
            <Trend value={value} max={max} stamp={engine} />
          </figure>
        ),
      )}
    </div>
  );
}

function Trend({ value, max, stamp }: { value: number; max: number | undefined; stamp: EngineMetrics }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const points = useRef<number[]>([]);
  useEffect(() => {
    if (!stamp || !canvas.current) return;
    points.current = [...points.current, value].slice(-30);
    const { width, height } = canvas.current;
    const ctx = canvas.current.getContext("2d");
    if (!ctx) return;
    const ceiling = Math.max(max ?? 0, 1, ...points.current);
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = getComputedStyle(canvas.current).getPropertyValue("--accent");
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.current.forEach((point, index) => {
      const x = width - ((points.current.length - 1 - index) * width) / 29 - 1;
      const y = height - (point / ceiling) * (height - 4) - 2;
      if (index === 0) ctx.moveTo(x - 1, y);
      ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [stamp, value, max]);
  return <canvas ref={canvas} width={200} height={44} />;
}

function memoryUsed(total?: number, free?: number) {
  if (total !== undefined && free !== undefined) return Math.max(0, total - free);
}
