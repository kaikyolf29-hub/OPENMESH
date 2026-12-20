import {
  ArrowRightLeft,
  ArrowUpRight,
  Code2,
  Cpu,
  Download,
  History,
  type LucideIcon,
  Menu,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccountApp } from "./account.js";
import { hasSession } from "./api.js";
import { AUTH_PATHS, AuthPage, type AuthPath } from "./auth.js";
import { Benchmarks, testedVersion } from "./benchmarks.js";
import { Downloads } from "./downloads.js";
import { Brand, CopyField, LanguageToggle, Link, LOCAL_URL, REPO, useProPrice } from "./parts.js";

export function Site() {
  const { t, i18n } = useTranslation();
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    document.documentElement.lang = i18n.language === "pt" ? "pt-BR" : "en";
    document.title = t("site:meta.title");
    document.querySelector('meta[name="description"]')?.setAttribute("content", t("site:meta.description"));
  }, [t, i18n.language]);
  useEffect(() => {
    // On a direct link, React can mount after the browser's initial fragment lookup.
    if (path === "/" && location.hash) {
      const target = document.getElementById(location.hash.slice(1));
      if (target) target.scrollIntoView({ behavior: "instant" });
    }
  }, [path]);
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
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    void hasSession().then(setSignedIn, () => setSignedIn(false));
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && !header.current?.contains(event.target)) setExpanded(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setExpanded(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [expanded]);
  return (
    <header className="site-header" ref={header}>
      <div className="site-header-inner">
        <Brand />
        <LanguageToggle />
        <button
          ref={toggle}
          type="button"
          className="site-menu-button"
          aria-controls="site-menu"
          aria-expanded={expanded}
          aria-label={t(expanded ? "site:nav.close" : "site:nav.open")}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
        </button>
        <nav className="site-nav" id="site-menu" aria-label={t("web.landing.nav.label")} data-open={expanded}>
          {SECTIONS.map((id) => (
            <a key={id} href={`#${id}`} onClick={() => setExpanded(false)}>
              {t(`site:nav.${id}`)}
            </a>
          ))}
          <div className="site-account-links">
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
        </nav>
      </div>
    </header>
  );
}

const serverGuide = `${REPO}/blob/main/docs/SERVER.md`;

function SiteFooter() {
  const { t } = useTranslation();
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-brand">
          <Brand />
          <p className="mesh-muted">{t("site:footer")}</p>
        </div>
        <nav aria-label={t("web.landing.footer.product")}>
          <strong>{t("web.landing.footer.product")}</strong>
          <a href="#downloads">{t("web.landing.footer.download")}</a>
          <a href="#tests">{t("site:nav.tests")}</a>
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
          <a href={serverGuide}>{t("site:how.guide")}</a>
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
export ANTHROPIC_AUTH_TOKEN="$OPENMESH_API_KEY"
export ANTHROPIC_MODEL=mesh-go
claude

# OpenAI SDK
import os
from openai import OpenAI

client = OpenAI(
    base_url="${LOCAL_URL}",
    api_key=os.environ["OPENMESH_API_KEY"],
)
reply = client.chat.completions.create(
    model="mesh-go",
    messages=[{"role":"user","content":"2+2?"}],
)
print(reply.choices[0].message.content)`;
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
const SECTIONS = ["downloads", "how", "tests", "features", "pricing", "faq"] as const;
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
const FAQ = ["free", "claudeCode", "keys", "lifetime", "payment", "gpu", "systems", "windows"] as const;
const DESKTOP_SCREENS = ["hardware", "providers", "publication"] as const;

function DesktopGallery() {
  const { t, i18n } = useTranslation();
  const [screen, setScreen] = useState<(typeof DESKTOP_SCREENS)[number]>("hardware");
  const locale = i18n.language.startsWith("pt") ? "pt" : "en";
  const image = `/desktop/${screen}.${locale}.png`;
  return (
    <figure className="site-gallery" id="desktop" aria-label={t("web.landing.gallery.title")}>
      <div className="site-gallery-toolbar">
        <fieldset aria-label={t("web.landing.gallery.title")} className="site-gallery-controls">
          {DESKTOP_SCREENS.map((id) => (
            <button type="button" key={id} aria-pressed={id === screen} onClick={() => setScreen(id)}>
              {t(`web.landing.gallery.${id}.label`)}
            </button>
          ))}
        </fieldset>
        <a href={image} target="_blank" rel="noreferrer">
          {t("web.landing.gallery.expand")} ↗
        </a>
      </div>
      <div className="site-gallery-image">
        <img
          width="1150"
          height="810"
          src={image}
          alt={t(screen === "publication" ? "site:demo.alt" : `web.landing.gallery.${screen}.alt`)}
        />
      </div>
      <figcaption aria-live="polite">
        <strong>{t(screen === "publication" ? "site:demo.title" : "web.landing.gallery.platform")}</strong>
        <span>
          {t(screen === "publication" ? "site:demo.caption" : `web.landing.gallery.${screen}.caption`)}
        </span>
      </figcaption>
    </figure>
  );
}

export function Landing() {
  const { t } = useTranslation();
  const proPrice = useProPrice();
  const actions = (
    <div className="site-actions">
      <a className="mesh-primary site-button site-button-lg" href="#downloads">
        <Download size={17} aria-hidden="true" />
        {t("site:hero.download")}
      </a>
      <a className="site-button site-button-lg" href="#pricing">
        {t("site:hero.plans")}
      </a>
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
        <a className="site-eyebrow" href="#release">
          {t("site:hero.release", { version: testedVersion })}
          <ArrowUpRight size={14} aria-hidden="true" />
        </a>
        <h1>{t("site:hero.title")}</h1>
        <p className="site-lead">{t("site:hero.body")}</p>
        {actions}
        <p className="site-note">{t("site:hero.note")}</p>
        <DesktopGallery />
      </section>

      <section className="site-providers">
        <p className="mesh-muted">{t("web.landing.providers")}</p>
        <ul>
          {PROVIDERS.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </section>

      <Downloads />

      <section className="site-section" id="how">
        <h2 className="site-h2">{t("site:how.title")}</h2>
        <div className="site-how">
          <ol className="site-how-steps">
            {STEPS.map((key, index) => (
              <li key={key}>
                <span className="site-step-number">{index + 1}</span>
                <div>
                  <h3>{t(`site:how.${key}.title`)}</h3>
                  <p className="mesh-muted">{t(`site:how.${key}.body`)}</p>
                </div>
              </li>
            ))}
            <li className="server-connection">
              <div>
                <h3>{t("site:how.publication")}</h3>
                <CopyField value="http://127.0.0.1:11473/v1" />
                <p className="mesh-muted">{t("site:how.server")}</p>
                <a className="site-link" href={serverGuide}>
                  {t("site:how.guide")}
                </a>
              </div>
            </li>
          </ol>
          <figure className="site-code">
            <figcaption className="mesh-muted">{t("site:how.code")}</figcaption>
            <pre dir="ltr">
              <code>{CODE_SAMPLE}</code>
            </pre>
            <div className="site-code-copy">
              <CopyField value={LOCAL_URL} />
            </div>
            <a className="site-contract" href="/openmesh-provider.json" download="openmesh-provider.json">
              {t("web.landing.gallery.contract")}
            </a>
          </figure>
        </div>
      </section>

      <Benchmarks />
      <section className="site-section">
        <h2 className="site-h2">{t("site:models.title")}</h2>
        <p className="site-sub">{t("site:models.subtitle")}</p>
        <div className="site-models">
          {LINES.map((line) => (
            <article key={line}>
              <div className="site-model-head">
                <strong className="site-model-name">{t(`virtualModel.${line}.name`)}</strong>
                <span className="site-badge">{t(`web.landing.models.${line}.tag`)}</span>
              </div>
              <code className="site-model-id">{MODEL_IDS[line]}</code>
              <p className="mesh-muted">
                {t(line === "go" ? "web.landing.models.go.body" : `site:models.${line}`)}
              </p>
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
        <h2 className="site-h2">{t("site:features.title")}</h2>
        <div className="site-features">
          {FEATURES.map(([key, Icon]) => (
            <article key={key}>
              <Icon size={20} aria-hidden="true" />
              <h3>{t(key === "local" ? "site:features.localTitle" : `web.landing.features.${key}.title`)}</h3>
              <p className="mesh-muted">
                {t(
                  key === "effort" || key === "sync"
                    ? `web.landing.features.${key}.body`
                    : `site:features.${key}`,
                )}
              </p>
            </article>
          ))}
        </div>
      </section>

      <section className="site-section" id="pricing">
        <h2 className="site-h2">{t("site:pricing.title")}</h2>
        <p className="site-sub">{t("site:pricing.subtitle")}</p>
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
                <p className="mesh-muted">{t(pro ? "web.plan.pro.price" : "site:pricing.freeNote")}</p>
                <ul className="site-checks">
                  {PLAN_ROWS.map(([row, core]) => (
                    <li key={row} className={pro || core ? "" : "is-off"}>
                      {check(pro || core)}
                      {t(
                        row === "desktop" || row === "local"
                          ? `site:pricing.${row}`
                          : `web.landing.pricing.row.${row}`,
                      )}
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
            <details className="site-question" key={key}>
              <summary>
                {t(`web.landing.faq.${key}.q`)}
                <Plus size={18} aria-hidden="true" />
              </summary>
              <p className="mesh-muted">
                {t(
                  key === "payment" || key === "lifetime" || key === "claudeCode"
                    ? `web.landing.faq.${key}.a`
                    : `site:faq.${key}`,
                )}
              </p>
            </details>
          ))}
        </div>
      </section>

      <section className="site-final">
        <h2>{t("site:cta.title")}</h2>
        <p>{t("site:cta.body")}</p>
        <div className="site-actions">
          <a className="site-button site-button-lg site-button-invert" href="#downloads">
            {t("site:hero.download")}
          </a>
          <a className="site-button site-button-lg site-button-ghost" href={serverGuide}>
            {t("site:how.guide")}
          </a>
        </div>
      </section>
    </>
  );
}
