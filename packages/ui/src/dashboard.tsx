import {
  Blocks,
  Cable,
  Clapperboard,
  Copy,
  Cpu,
  Database,
  Flame,
  History,
  Minus,
  PanelTop,
  Settings2,
  Shield,
  Square,
  SunMoon,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { syncAccount, syncingClient } from "./account-sync.js";
import { CatalogPage } from "./catalog.js";
import { ConnectPage } from "./connect.js";
import type { DesktopClient, EngineMetrics, Locale, ModelId, Snapshot } from "./desktop-client.js";
import { CopyField, Glyph } from "./parts.js";
import { BudgetPage, HistoryPage, ProvidersPage, SettingsPage } from "./screens.js";
import { StudioPage, useStudioJobs } from "./studio.js";

/** Grouped by task: run models, route requests, watch the spending. */
const navigation = [
  { id: "overview", icon: PanelTop },
  { id: "catalog", icon: Database, starts: true },
  { id: "ignis", icon: Flame },
  { id: "studio", icon: Clapperboard },
  { id: "providers", icon: Blocks, starts: true },
  { id: "connect", icon: Cable },
  { id: "history", icon: History, starts: true },
  { id: "budget", icon: Shield },
  { id: "settings", icon: Settings2, starts: true },
] as const;
type View = (typeof navigation)[number]["id"];
const modelNames: Record<ModelId, string> = {
  "mesh-go": "virtualModel.go.name",
  "mesh-pro": "virtualModel.pro.name",
  "kanata-3.1": "virtualModel.kanata.name",
};

const getSetting = (key: string) => {
  try {
    return globalThis.localStorage?.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
};
const saveSetting = (key: string, value: string) => {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode); the setting then lasts for this session only.
  }
};
/** Follows the system theme until the user picks one. */
const prefersDark = () => {
  const saved = getSetting("openmesh-theme");
  if (saved) return saved !== "light";
  return !globalThis.matchMedia?.("(prefers-color-scheme: light)").matches;
};

interface WindowControls {
  isMaximized(): Promise<boolean>;
  toggleMaximize(): Promise<void>;
  minimize(): Promise<void>;
  close(): Promise<void>;
}

export function Dashboard({
  client: native,
  ignisPanel,
  windowControls,
}: {
  client: DesktopClient;
  ignisPanel?: ((theme: "light" | "dark", locale: Locale) => ReactNode) | undefined;
  windowControls?: WindowControls | undefined;
}) {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<View>("overview");
  /** Set when a screen sends the user to publish local models, with the model it came from. */
  const [publishing, setPublishing] = useState<{ model?: string }>();
  const [dark, setDark] = useState(prefersDark);
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(false);
  const signedIn = useRef(false);
  signedIn.current = data?.signedIn === true;
  // Saved profiles, limits and privacy go to the OpenMesh account when signed in.
  const client = useMemo(() => syncingClient(native, () => signedIn.current), [native]);
  const studioJobs = useStudioJobs(client);
  const refresh = useCallback(async () => setData(await client.run("snapshot", undefined)), [client]);

  useEffect(() => {
    if (data?.signedIn) void syncAccount(native).then(refresh, () => undefined);
  }, [data?.signedIn, native, refresh]);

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
        if (active) timer = setTimeout(update, view === "ignis" ? 7000 : 2500);
      }
    };
    void update();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, view]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(false), 2600);
    return () => clearTimeout(timer);
  }, [notice]);

  const act: Act = async (work, saves = true) => {
    setBusy(true);
    setError(undefined);
    setNotice(false);
    try {
      await work();
      await refresh();
      setNotice(saves);
      return true;
    } catch (reason) {
      setError(
        typeof reason === "string" &&
          [
            "accountCredentials",
            "accountUnavailable",
            "accountUnreachable",
            "activationLimit",
            "budgetBlocked",
            "credentialEndpoint",
            "engine",
            "invalid",
            "licenseInvalid",
            "licenseRevoked",
            "licenseUnreachable",
            "mediaFailed",
            "mediaAuth",
            "mediaCredit",
            "mediaUnavailable",
            "proRequired",
            "publicationBind",
            "proUnavailable",
            "settings",
            "signedOut",
            "update",
            "vault",
          ].includes(reason)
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
    overview: data && <Overview data={data} client={client} act={act} open={setView} />,
    providers: data && <ProvidersPage data={data} client={client} act={act} />,
    catalog: data && (
      <CatalogPage
        data={data}
        client={client}
        act={act}
        openPublication={(id) => {
          setPublishing({ model: id });
          setView("connect");
        }}
      />
    ),
    history: data && <HistoryPage data={data} client={client} />,
    ignis: view === "ignis" && ignisPanel?.(dark ? "dark" : "light", i18n.language === "pt" ? "pt" : "en"),
    budget: data && <BudgetPage data={data} client={client} act={act} />,
    studio: data && <StudioPage data={data} client={client} act={act} queue={studioJobs} />,
    connect: data && (
      <ConnectPage
        data={data}
        client={client}
        act={act}
        initialApi={publishing && "models"}
        initialModel={publishing?.model}
      />
    ),
    settings: data && <SettingsPage data={data} client={client} act={act} />,
  };
  return (
    <div className={windowControls ? "mesh-shell mesh-framed" : "mesh-shell"}>
      {windowControls && <TitleBar controls={windowControls} onError={() => setError("ui.common.error")} />}
      <aside className="mesh-sidebar">
        <div className="mesh-brand">
          <MeshMark />
          {t("ui.app.title")}
        </div>
        <nav className="mesh-nav" aria-label={t("ui.app.title")}>
          {navigation
            .filter(({ id }) => id !== "ignis" || ignisPanel)
            .map(({ id, icon: Icon, ...item }) => (
              <button
                key={id}
                type="button"
                data-starts={"starts" in item}
                aria-current={view === id ? "page" : undefined}
                onClick={() => {
                  setPublishing(undefined);
                  setView(id);
                  setError(undefined);
                  setNotice(false);
                }}
              >
                <Icon size={17} aria-hidden="true" />
                <span>{t(`ui.nav.${id}`)}</span>
              </button>
            ))}
        </nav>
        <div className="mesh-sidebar-foot">
          <div className="mesh-status">
            <span className={data?.online ? "mesh-dot is-live" : "mesh-dot"} />
            {t(data?.online ? "ui.common.online" : "ui.common.offline")}
          </div>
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
              onClick={() => {
                saveSetting("openmesh-theme", dark ? "light" : "dark");
                setDark(!dark);
              }}
            >
              <SunMoon size={17} aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>
      <main className="mesh-main">
        <div className={view === "ignis" ? "mesh-content is-full" : "mesh-content"}>
          <header className="mesh-page-head">
            <h1>{t(`ui.nav.${view}`)}</h1>
            {view === "ignis" && data?.publication && (
              <button
                type="button"
                className="mesh-primary"
                onClick={() => {
                  setPublishing({});
                  setView("connect");
                }}
              >
                {t("ui.publish.action")}
              </button>
            )}
            {client.preview && <span className="mesh-preview">{t("ui.app.preview")}</span>}
          </header>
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

function TitleBar({ controls, onError }: { controls: WindowControls; onError: () => void }) {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void controls.isMaximized().then(
        (value) => {
          if (active) setMaximized(value);
        },
        () => undefined,
      );
    };
    refresh();
    window.addEventListener("resize", refresh);
    return () => {
      active = false;
      window.removeEventListener("resize", refresh);
    };
  }, [controls]);
  const buttons = [
    { id: "minimize", label: "ui.window.minimize", Icon: Minus, run: () => controls.minimize() },
    {
      id: "size",
      label: maximized ? "ui.window.restore" : "ui.window.maximize",
      Icon: maximized ? Copy : Square,
      run: () => controls.toggleMaximize(),
    },
    { id: "close", label: "ui.window.close", Icon: X, run: () => controls.close() },
  ];
  return (
    <header className="mesh-titlebar" data-tauri-drag-region="deep">
      <div className="mesh-titlebar-brand">
        <MeshMark />
        {t("ui.app.title")}
      </div>
      <div className="mesh-caption-buttons" data-tauri-drag-region="false">
        {buttons.map(({ id, label, Icon, run }) => (
          <button
            type="button"
            key={id}
            aria-label={t(label)}
            title={t(label)}
            onClick={() => void run().catch(onError)}
          >
            <Icon size={15} aria-hidden="true" />
          </button>
        ))}
      </div>
    </header>
  );
}

/** Three linked nodes: the mesh that routes one request to a real model. */
function MeshMark() {
  return (
    <svg className="mesh-mark" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5 18 12 5.5 19 18Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        opacity="0.55"
      />
      <circle cx="12" cy="5.5" r="2.6" fill="currentColor" />
      <circle cx="5" cy="18" r="2.6" fill="currentColor" />
      <circle cx="19" cy="18" r="2.6" fill="var(--canvas)" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/** `saves`: false for work that only reads, so no "saved" notice appears. */
export type Act = (work: () => Promise<unknown>, saves?: boolean) => Promise<boolean>;
export type PageProps = { data: Snapshot; client: DesktopClient; act: Act };

function Overview({ data, client, act, open }: PageProps & { open: (view: View) => void }) {
  const { t, i18n } = useTranslation();
  const latest = data.latest;
  return (
    <div className="mesh-stack">
      <section className={latest ? "mesh-route" : "mesh-route mesh-route-empty"}>
        <h2 className="mesh-route-label">{t("ui.overview.activeRoute")}</h2>
        {latest ? (
          <div className="mesh-route-flow" key={`${latest.model}/${latest.realModel ?? ""}`}>
            <div className="mesh-route-node mesh-route-virtual">
              <span className="mesh-visually-hidden">{t("ui.overview.route")}</span>
              <strong>{t(modelNames[latest.model])}</strong>
              <span>
                {t("ui.overview.effort")}: {t(`effort.${latest.effort}.label`)}
              </span>
            </div>
            {(latest.realModel || latest.provider) && (
              <>
                <div className="mesh-route-link" aria-hidden="true" />
                <div className="mesh-route-node mesh-route-real">
                  <span>{t(latest.realModel ? "ui.overview.realModel" : "ui.overview.provider")}</span>
                  <strong>
                    <Glyph name={latest.realModel || latest.provider || ""} />
                    <span>{latest.realModel || latest.provider}</span>
                  </strong>
                  {latest.realModel && latest.provider && (
                    <div className="mesh-tags">
                      <span>{latest.provider}</span>
                      <span>{`${latest.latencyMs.toLocaleString(i18n.language)} ms`}</span>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            <p>{t("ui.overview.empty")}</p>
            <div className="mesh-choices">
              {(["catalog", "providers", "connect"] as const).map((id) => (
                <button key={id} type="button" onClick={() => open(id)}>
                  <strong>{t(`ui.overview.start.${id}.title`)}</strong>
                  <span>{t(`ui.overview.start.${id}.body`)}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </section>
      {data.engine && <EnginePanel key={data.engine.kind} engine={data.engine} client={client} act={act} />}
      <div className="mesh-overview-grid">
        <section className="mesh-panel">
          <h2>{t("ui.overview.health")}</h2>
          {data.providers.length === 0 && <p>{t("ui.common.empty")}</p>}
          <ul className="mesh-provider-summary">
            {data.providers.map((provider) => (
              <li key={provider.id}>
                <span>
                  <Glyph name={provider.label || provider.provider} small />
                  {provider.label || provider.provider}
                </span>
                <small className="mesh-status">
                  <span className={`mesh-dot is-${provider.state}`} />
                  {t(
                    provider.state === "unknown" || provider.state === "offline"
                      ? `ui.common.${provider.state}`
                      : `ui.provider.${provider.state}`,
                  )}
                  {provider.requestsRemaining !== undefined && (
                    <span>({t("ui.provider.requests", { count: provider.requestsRemaining })})</span>
                  )}
                </small>
              </li>
            ))}
          </ul>
        </section>
        <section className="mesh-panel mesh-endpoint">
          <h2>{t("ui.overview.endpoint")}</h2>
          <CopyField label={t("ui.connect.openaiUrl")} value={`http://127.0.0.1:${data.port}/v1`} />
          <span className="mesh-status">
            <span className={data.online ? "mesh-dot is-live" : "mesh-dot"} />
            {t(data.online ? "ui.common.online" : "ui.common.offline")}
          </span>
        </section>
      </div>
    </div>
  );
}

function EnginePanel({ engine, client, act }: Omit<PageProps, "data"> & { engine: EngineMetrics }) {
  const { t, i18n } = useTranslation();
  const [live, setLive] = useState(() => getSetting("openmesh-engine-live") !== "false");
  const [paused, setPaused] = useState(engine);
  const reading = live ? engine : paused;
  const speed = reading.readingTokensPerSecond;
  const metrics = [
    { label: "ui.engine.gpu", value: reading.gpu },
    { label: "ui.engine.runtime", value: reading.engine },
    { label: "ui.engine.model", value: reading.loadedModel },
    {
      label: "ui.engine.readingSpeed",
      value:
        speed === undefined
          ? undefined
          : t("ui.engine.tokensPerSecond", { value: speed.toLocaleString(i18n.language) }),
    },
  ].filter((metric) => metric.value !== undefined);
  return (
    <section className="mesh-panel mesh-engine-panel">
      <div className="mesh-engine-head">
        <span className="mesh-engine-icon">
          <Cpu size={22} aria-hidden="true" />
        </span>
        <div>
          <h2>
            {t("ui.engine.title")}{" "}
            <span className="mesh-chip">{engine.kind === "ignis" ? "Ignis" : "Ollama"}</span>
          </h2>
          <p>{t(`ui.engine.${engine.phase}`)}</p>
        </div>
        <label className="mesh-switch">
          <input
            type="checkbox"
            role="switch"
            aria-checked={live}
            checked={live}
            onChange={(event) => {
              const enabled = event.target.checked;
              if (!enabled) setPaused(engine);
              setLive(enabled);
              saveSetting("openmesh-engine-live", String(enabled));
            }}
          />
          <span>{t("ui.engine.live")}</span>
        </label>
      </div>
      {metrics.length > 0 && (
        <dl className="mesh-metrics">
          {metrics.map((metric) => (
            <div key={metric.label}>
              <dt>{t(metric.label)}</dt>
              <dd>{metric.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <EngineCharts engine={reading} />
      {engine.needsPreparation && engine.phase !== "preparing" && (
        <button
          type="button"
          className="mesh-primary"
          onClick={() => void act(() => client.run("prepare_engine", undefined))}
        >
          {t("ui.action.prepare")}
        </button>
      )}
    </section>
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
                {number.format(value)}
                {unit === "MB" && max !== undefined ? ` / ${number.format(max)}` : ""} {unit}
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
    const style = getComputedStyle(canvas.current);
    // A faint baseline keeps the chart readable before the first readings arrive.
    ctx.strokeStyle = style.getPropertyValue("--line");
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height - 1.5);
    ctx.lineTo(width, height - 1.5);
    ctx.stroke();
    ctx.strokeStyle = style.getPropertyValue("--chart");
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    points.current.forEach((point, index) => {
      const x = width - ((points.current.length - 1 - index) * width) / 29 - 1;
      const y = height - (point / ceiling) * (height - 4) - 2;
      if (index === 0) ctx.moveTo(x - 1, y);
      ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.lineTo(width - 1, height);
    ctx.lineTo(width - 1 - ((points.current.length - 1) * width) / 29, height);
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = style.getPropertyValue("--chart");
    ctx.fill();
    ctx.globalAlpha = 1;
  }, [stamp, value, max]);
  return <canvas ref={canvas} width={200} height={44} />;
}

function memoryUsed(total?: number, free?: number) {
  if (total !== undefined && free !== undefined) return Math.max(0, total - free);
}
