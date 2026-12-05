import {
  ArrowRightLeft,
  Code2,
  Cpu,
  History,
  type LucideIcon,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccountApp } from "./account.js";
import { getAccount } from "./api.js";
import { AUTH_PATHS, AuthPage, type AuthPath } from "./auth.js";
import {
  Brand,
  CopyField,
  DEMO_MODEL,
  DOWNLOAD,
  LanguageToggle,
  Link,
  LOCAL_URL,
  MeshMark,
  REPO,
  useProPrice,
} from "./parts.js";

export function Site() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  if ((AUTH_PATHS as readonly string[]).includes(path)) return <AuthPage path={path as AuthPath} />;
  if (path.startsWith("/account")) return <AccountApp path={path} />;
  return (
    <div className="site">
      <SiteHeader />
      <main>
        <Landing />
      </main>
      <SiteFooter />
    </div>
  );
}

function SiteHeader() {
  const { t } = useTranslation();
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    getAccount().then(
      () => setSignedIn(true),
      () => setSignedIn(false),
    );
  }, []);
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Brand />
        <nav className="site-nav" aria-label={t("web.landing.nav.label")}>
          {SECTIONS.map((id) => (
            <a key={id} href={`#${id}`}>
              {t(`web.landing.nav.${id}`)}
            </a>
          ))}
        </nav>
        <LanguageToggle />
        {signedIn ? (
          <Link className="mesh-primary site-button" href="/account">
            {t("web.nav.dashboard")}
          </Link>
        ) : (
          <>
            <Link className="site-header-link" href="/login">
              {t("ui.account.signIn")}
            </Link>
            <Link className="mesh-primary site-button" href="/signup">
              {t("web.nav.signUp")}
            </Link>
          </>
        )}
      </div>
    </header>
  );
}

function SiteFooter() {
  const { t } = useTranslation();
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-brand">
          <Brand />
          <p className="mesh-muted">{t("web.footer")}</p>
        </div>
        <nav aria-label={t("web.landing.footer.product")}>
          <strong>{t("web.landing.footer.product")}</strong>
          <a href={DOWNLOAD}>{t("web.landing.footer.download")}</a>
          <a href="#pricing">{t("web.landing.nav.pricing")}</a>
          <a href="#faq">{t("web.landing.nav.faq")}</a>
        </nav>
        <nav aria-label={t("web.nav.account")}>
          <strong>{t("web.nav.account")}</strong>
          <Link href="/login">{t("ui.account.signIn")}</Link>
          <Link href="/signup">{t("web.account.signUp")}</Link>
          <Link href="/forgot-password">{t("web.auth.forgot")}</Link>
        </nav>
        <nav aria-label={t("web.landing.footer.project")}>
          <strong>{t("web.landing.footer.project")}</strong>
          <a href={REPO}>{t("web.landing.footer.source")}</a>
          <a href={`${REPO}/issues`}>{t("web.landing.footer.support")}</a>
        </nav>
      </div>
      <p className="site-footer-legal mesh-muted">{t("web.landing.footer.rights", { year })}</p>
    </footer>
  );
}

// Code samples and provider names are not translated.
const CODE_SAMPLE = `# Claude Code
export ANTHROPIC_BASE_URL=http://127.0.0.1:11471
export ANTHROPIC_AUTH_TOKEN="<OPENMESH_LOCAL_KEY>"
export ANTHROPIC_MODEL=mesh-pro
claude

# OpenAI SDK
client = OpenAI(base_url="http://127.0.0.1:11471/v1", api_key="<OPENMESH_LOCAL_KEY>")
client.chat.completions.create(model="mesh-go", ...)`;
const DEMO_ROUTE = [
  { provider: "NVIDIA NIM", state: "limited" },
  { provider: "Google AI Studio", state: "down" },
  { provider: "Groq", state: "ok" },
] as const;
const PROVIDERS = [
  "OpenAI",
  "Anthropic",
  "Google Gemini",
  "Groq",
  "OpenRouter",
  "NVIDIA NIM",
  "Mistral",
  "Cerebras",
];
const PREVIEW_NAV = ["overview", "providers", "catalog", "history", "budget", "connect", "settings"] as const;
const PROBLEMS = ["limits", "keys", "bills"] as const;
const STEPS = ["step1", "step2", "step3"] as const;
const LINES = ["go", "pro", "kanata"] as const;
// The ids apps send as `model`; code, not translated.
const MODEL_IDS = { go: "mesh-go", pro: "mesh-pro", kanata: "kanata-3.1" } as const;
const FEATURES: [string, LucideIcon][] = [
  ["failover", ArrowRightLeft],
  ["budget", Wallet],
  ["history", History],
  ["privacy", ShieldCheck],
  ["local", Cpu],
  ["effort", SlidersHorizontal],
  ["sync", RefreshCw],
  ["compatible", Code2],
];
const SECTIONS = ["how", "features", "pricing", "faq"] as const;
/** Plan comparison: row key and whether Core has it (Pro has every row). */
const PLAN_ROWS = [
  ["api", true],
  ["virtual", true],
  ["freeModels", true],
  ["fallback", true],
  ["desktop", false],
  ["local", false],
  ["failover", false],
  ["budget", false],
  ["history", false],
  ["sync", false],
] as const;
const FAQ = ["free", "claudeCode", "keys", "lifetime", "payment", "gpu", "systems"] as const;
const DOT: Record<string, string> = { limited: "is-limited", down: "is-offline", ok: "is-live" };

/** The Desktop overview drawn in HTML: crisp at any size, themed and translated with the page. */
function AppPreview() {
  const { t } = useTranslation();
  return (
    <div className="site-window" aria-hidden="true">
      <div className="site-window-side">
        <span className="site-window-brand">
          <MeshMark />
          {t("ui.app.title")}
        </span>
        {PREVIEW_NAV.map((key, index) => (
          <span key={key} className={index === 0 ? "is-active" : ""}>
            {t(`ui.nav.${key}`)}
          </span>
        ))}
      </div>
      <div className="site-window-main">
        <div className="site-window-head">
          <strong>{t("ui.nav.overview")}</strong>
          <span className="mesh-muted">{t("ui.overview.activeRoute")}</span>
        </div>
        <div className="site-window-route">
          <div>
            <strong className="site-window-virtual">{t("virtualModel.go.name")}</strong>
            <span className="mesh-muted">
              {t("ui.overview.effort")}: {t("effort.balanced.label")}
            </span>
          </div>
          <span className="site-window-line" />
          <div className="site-window-real">
            <span className="mesh-muted">{t("ui.overview.realModel")}</span>
            <strong>{DEMO_MODEL}</strong>
            <span className="mesh-muted">{DEMO_ROUTE[2].provider}</span>
          </div>
        </div>
        <div className="site-window-grid">
          <div className="site-window-panel">
            <strong>{t("ui.overview.health")}</strong>
            <ul>
              {DEMO_ROUTE.map(({ provider, state }, index) => (
                <li key={provider} style={{ animationDelay: `${0.5 + index * 0.45}s` }}>
                  <span className={`mesh-dot ${DOT[state]}`} />
                  <span>{provider}</span>
                  <span className="mesh-muted">{t(`web.landing.demo.${state}`)}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="site-window-panel">
            <strong>{t("ui.overview.endpoint")}</strong>
            <code>{LOCAL_URL}</code>
            <span className="site-window-status">
              <span className="mesh-dot is-live" />
              {t("ui.common.online")}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Landing() {
  const { t } = useTranslation();
  const proPrice = useProPrice();
  const actions = (
    <div className="site-actions">
      <a className="mesh-primary site-button site-button-lg" href={DOWNLOAD}>
        {t("web.hero.download")}
      </a>
      <Link className="site-button site-button-lg" href="/account/license">
        {t("web.hero.getPro")}
      </Link>
    </div>
  );
  const check = (has: boolean) => (
    <>
      <span className="site-check" aria-hidden="true">
        {has ? "✓" : "—"}
      </span>
      <span className="mesh-visually-hidden">
        {t(has ? "web.landing.pricing.included" : "web.landing.pricing.notIncluded")}
      </span>
    </>
  );
  return (
    <>
      <section className="site-hero">
        <p className="site-eyebrow">{t("web.landing.hero.eyebrow")}</p>
        <h1>{t("web.hero.title")}</h1>
        <p className="site-lead">{t("web.hero.subtitle")}</p>
        {actions}
        <p className="site-note">{t("web.landing.hero.note")}</p>
        <AppPreview />
      </section>

      <section className="site-providers">
        <p className="mesh-muted">{t("web.landing.providers")}</p>
        <ul>
          {PROVIDERS.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </section>

      <section className="site-section">
        <h2 className="site-h2">{t("web.landing.problem.title")}</h2>
        <div className="site-columns">
          {PROBLEMS.map((key) => (
            <article key={key}>
              <h3>{t(`web.landing.problem.${key}.title`)}</h3>
              <p className="mesh-muted">{t(`web.landing.problem.${key}.body`)}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="site-section" id="how">
        <h2 className="site-h2">{t("web.landing.how.title")}</h2>
        <div className="site-how">
          <ol className="site-how-steps">
            {STEPS.map((key, index) => (
              <li key={key}>
                <span className="site-step-number">{index + 1}</span>
                <div>
                  <h3>{t(`web.landing.how.${key}.title`)}</h3>
                  <p className="mesh-muted">{t(`web.landing.how.${key}.body`)}</p>
                </div>
              </li>
            ))}
          </ol>
          <figure className="site-code">
            <figcaption className="mesh-muted">{t("web.landing.how.code")}</figcaption>
            <pre>
              <code>{CODE_SAMPLE}</code>
            </pre>
            <div className="site-code-copy">
              <CopyField value={LOCAL_URL} />
            </div>
          </figure>
        </div>
      </section>

      <section className="site-section">
        <h2 className="site-h2">{t("web.landing.models.title")}</h2>
        <p className="site-sub">{t("web.landing.models.subtitle")}</p>
        <div className="site-models">
          {LINES.map((line) => (
            <article key={line}>
              <div className="site-model-head">
                <strong className="site-model-name">{t(`virtualModel.${line}.name`)}</strong>
                <span className="site-badge">{t(`web.landing.models.${line}.tag`)}</span>
              </div>
              <code className="site-model-id">{MODEL_IDS[line]}</code>
              <p className="mesh-muted">{t(`web.landing.models.${line}.body`)}</p>
              <dl className="site-model-facts">
                <div>
                  <dt>{t("web.landing.models.useLabel")}</dt>
                  <dd>{t(`web.landing.models.${line}.use`)}</dd>
                </div>
                <div>
                  <dt>{t("web.landing.models.costLabel")}</dt>
                  <dd>{t(`web.landing.models.${line}.cost`)}</dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      </section>

      <section className="site-section" id="features">
        <h2 className="site-h2">{t("web.landing.features.title")}</h2>
        <div className="site-features">
          {FEATURES.map(([key, Icon]) => (
            <article key={key}>
              <Icon size={20} aria-hidden="true" />
              <h3>{t(`web.landing.features.${key}.title`)}</h3>
              <p className="mesh-muted">{t(`web.landing.features.${key}.body`)}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="site-section" id="pricing">
        <h2 className="site-h2">{t("web.landing.pricing.title")}</h2>
        <p className="site-sub">{t("web.landing.pricing.subtitle")}</p>
        <div className="site-plans">
          {(["core", "pro"] as const).map((plan) => {
            const pro = plan === "pro";
            return (
              <article key={plan} className={`site-plan${pro ? " is-pro" : ""}`}>
                <div className="site-plan-head">
                  <h3>{t(`web.plan.${plan}.title`)}</h3>
                  {pro && <span className="site-badge is-pro">{t("web.landing.pricing.badge")}</span>}
                </div>
                <p className="site-price">{pro ? proPrice : t("web.landing.pricing.freePrice")}</p>
                <p className="mesh-muted">{t(pro ? "web.plan.pro.price" : "web.landing.pricing.freeNote")}</p>
                <ul className="site-checks">
                  {PLAN_ROWS.map(([row, core]) => (
                    <li key={row} className={pro || core ? "" : "is-off"}>
                      {check(pro || core)}
                      {t(`web.landing.pricing.row.${row}`)}
                    </li>
                  ))}
                </ul>
                {pro ? (
                  <Link className="mesh-primary site-button site-button-lg" href="/account/license">
                    {t("web.hero.getPro")}
                  </Link>
                ) : (
                  <a className="site-button site-button-lg" href={REPO}>
                    {t("web.landing.pricing.freeCta")}
                  </a>
                )}
                {pro && <p className="site-note">{t("web.landing.pricing.coupon")}</p>}
              </article>
            );
          })}
        </div>
      </section>

      <section className="site-section site-faq" id="faq">
        <h2 className="site-h2">{t("web.landing.faq.title")}</h2>
        <div>
          {FAQ.map((key) => (
            <details key={key}>
              <summary>
                {t(`web.landing.faq.${key}.q`)}
                <Plus size={18} aria-hidden="true" />
              </summary>
              <p className="mesh-muted">{t(`web.landing.faq.${key}.a`)}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="site-final">
        <h2>{t("web.landing.cta.title")}</h2>
        <p>{t("web.landing.cta.body")}</p>
        <div className="site-actions">
          <a className="site-button site-button-lg site-button-invert" href={DOWNLOAD}>
            {t("web.hero.download")}
          </a>
          <Link className="site-button site-button-lg site-button-ghost" href="/account/license">
            {t("web.hero.getPro")}
          </Link>
        </div>
      </section>
    </>
  );
}
