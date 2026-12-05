import type { Locale } from "@openmesh/i18n";
import { type FormEvent, type MouseEvent, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type Account,
  getAccount,
  getSynced,
  type Synced,
  signIn,
  signOut,
  signUp,
  startCheckout,
} from "./api.js";

// The newest tested installer from R2 (apps/server /download/*); AppImage for Linux, else Windows.
const DOWNLOAD =
  typeof navigator !== "undefined" &&
  /Linux/.test(navigator.userAgent) &&
  !/Android/.test(navigator.userAgent)
    ? "/download/linux"
    : "/download/windows";
/** Server error codes (ours and Better Auth's) as keys under `web.error`. */
function errorKey(reason: unknown): string {
  if (reason === "INVALID_EMAIL_OR_PASSWORD") return "credentials";
  if (typeof reason === "string" && reason.startsWith("USER_ALREADY_EXISTS")) return "exists";
  if (reason === "already_pro") return "alreadyPro";
  if (reason === "checkout_unavailable") return "checkoutUnavailable";
  return "generic";
}

const MODEL_KEYS: Record<string, string> = { "mesh-go": "go", "mesh-pro": "pro", "kanata-3.1": "kanata" };

/** Navigates inside the single-page site without reloading. */
function go(path: string) {
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function Site() {
  const { t, i18n } = useTranslation();
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  const setLocale = (locale: Locale) => {
    void i18n.changeLanguage(locale);
    localStorage.setItem("openmesh-locale", locale);
    document.documentElement.lang = locale === "pt" ? "pt-BR" : "en";
  };
  return (
    <div className="site">
      <header className="site-header">
        <a
          className="site-brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            go("/");
          }}
        >
          {t("ui.app.title")}
        </a>
        {!path.startsWith("/account") && (
          <nav className="site-nav">
            {SECTIONS.map((id) => (
              <a key={id} href={`#${id}`}>
                {t(`web.landing.nav.${id}`)}
              </a>
            ))}
          </nav>
        )}
        <nav className="mesh-segmented" aria-label={t("ui.app.language")}>
          {(["en", "pt"] as const).map((locale) => (
            <button
              key={locale}
              type="button"
              aria-pressed={i18n.language === locale}
              onClick={() => setLocale(locale)}
            >
              {locale.toUpperCase()}
            </button>
          ))}
        </nav>
        <a
          className="mesh-primary site-button"
          href="/account"
          onClick={(event) => {
            event.preventDefault();
            go("/account");
          }}
        >
          {t("web.nav.account")}
        </a>
      </header>
      <main>{path.startsWith("/account") ? <AccountPage /> : <Landing />}</main>
      <footer className="site-footer mesh-muted">{t("web.footer")}</footer>
    </div>
  );
}

const REPO = "https://github.com/kaikyolf29-hub/OPENMESH";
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
const DEMO_MODEL = "gpt-oss-20b";
const PROBLEMS = ["limits", "keys", "bills"] as const;
const STEPS = ["step1", "step2", "step3"] as const;
const LINES = ["go", "pro", "kanata"] as const;
const FEATURES = [
  "failover",
  "budget",
  "history",
  "privacy",
  "local",
  "effort",
  "sync",
  "compatible",
] as const;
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

export function Landing() {
  const { t } = useTranslation();
  const toAccount = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    go("/account");
  };
  const actions = (
    <div className="mesh-actions site-actions">
      <a className="mesh-primary site-button site-button-lg" href={DOWNLOAD}>
        {t("web.hero.download")}
      </a>
      <a className="site-button site-button-lg" href="/account" onClick={toAccount}>
        {t("web.hero.getPro")}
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
        <div>
          <p className="site-eyebrow">{t("web.landing.hero.eyebrow")}</p>
          <h1>{t("web.hero.title")}</h1>
          <p className="site-lead">{t("web.hero.subtitle")}</p>
          {actions}
          <p className="site-note">{t("web.landing.hero.note")}</p>
        </div>
        <div className="mesh-panel site-demo" aria-hidden="true">
          <div className="site-demo-top">
            <span className="mesh-muted">{t("web.landing.demo.asked")}</span>
            <span className="mesh-preview">{t("web.landing.demo.example")}</span>
          </div>
          <div className="mesh-route-flow">
            <div className="mesh-route-node mesh-route-virtual">
              <strong>{t("virtualModel.go.name")}</strong>
            </div>
            <div className="mesh-route-link" />
            <div className="mesh-route-node mesh-route-real">
              <span>{t("web.landing.demo.answered")}</span>
              <strong>{DEMO_MODEL}</strong>
            </div>
          </div>
          <ul className="site-demo-list">
            {DEMO_ROUTE.map(({ provider, state }) => (
              <li key={provider}>
                <span className={`mesh-dot ${DOT[state]}`} />
                <span>{provider}</span>
                <span className="mesh-muted">{t(`web.landing.demo.${state}`)}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="site-section">
        <h2 className="site-h2">{t("web.landing.problem.title")}</h2>
        <div className="site-grid site-grid-3">
          {PROBLEMS.map((key) => (
            <article key={key} className="site-card">
              <h3>{t(`web.landing.problem.${key}.title`)}</h3>
              <p className="mesh-muted">{t(`web.landing.problem.${key}.body`)}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="site-section" id="how">
        <h2 className="site-h2">{t("web.landing.how.title")}</h2>
        <div className="site-grid site-grid-3">
          {STEPS.map((key, index) => (
            <article key={key} className="site-card">
              <span className="site-step">{index + 1}</span>
              <h3>{t(`web.landing.how.${key}.title`)}</h3>
              <p className="mesh-muted">{t(`web.landing.how.${key}.body`)}</p>
            </article>
          ))}
        </div>
        <figure className="site-code">
          <figcaption className="mesh-muted">{t("web.landing.how.code")}</figcaption>
          <pre>
            <code>{CODE_SAMPLE}</code>
          </pre>
        </figure>
      </section>

      <section className="site-section">
        <h2 className="site-h2">{t("web.landing.models.title")}</h2>
        <p className="site-sub">{t("web.landing.models.subtitle")}</p>
        <div className="site-grid site-grid-3">
          {LINES.map((line) => (
            <article key={line} className="mesh-panel site-model">
              <span className="mesh-chip">{t(`web.landing.models.${line}.tag`)}</span>
              <strong className="site-model-name">{t(`virtualModel.${line}.name`)}</strong>
              <p className="mesh-muted">{t(`web.landing.models.${line}.body`)}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="site-section" id="features">
        <h2 className="site-h2">{t("web.landing.features.title")}</h2>
        <div className="site-grid site-grid-4">
          {FEATURES.map((key) => (
            <article key={key} className="site-card">
              <h3>{t(`web.landing.features.${key}.title`)}</h3>
              <p className="mesh-muted">{t(`web.landing.features.${key}.body`)}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="site-section" id="pricing">
        <h2 className="site-h2">{t("web.landing.pricing.title")}</h2>
        <p className="site-sub">{t("web.landing.pricing.subtitle")}</p>
        <div className="site-grid site-plans">
          {(["core", "pro"] as const).map((plan) => {
            const pro = plan === "pro";
            return (
              <article key={plan} className={`mesh-panel site-plan${pro ? " is-pro" : ""}`}>
                <div className="site-plan-head">
                  <h3>{t(`web.plan.${plan}.title`)}</h3>
                  {pro && <span className="mesh-chip">{t("web.landing.pricing.badge")}</span>}
                </div>
                <p className="site-price">
                  {t(pro ? "web.landing.pricing.proPrice" : "web.landing.pricing.freePrice")}
                </p>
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
                  <a className="mesh-primary site-button site-button-lg" href="/account" onClick={toAccount}>
                    {t("web.hero.getPro")}
                  </a>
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
        {FAQ.map((key) => (
          <details key={key}>
            <summary>{t(`web.landing.faq.${key}.q`)}</summary>
            <p className="mesh-muted">{t(`web.landing.faq.${key}.a`)}</p>
          </details>
        ))}
      </section>

      <section className="site-section site-final">
        <h2 className="site-h2">{t("web.landing.cta.title")}</h2>
        <p className="site-sub">{t("web.landing.cta.body")}</p>
        {actions}
      </section>
    </>
  );
}

function AccountPage() {
  const { t } = useTranslation();
  const [account, setAccount] = useState<Account | null>();
  const [synced, setSynced] = useState<Synced>();
  const [error, setError] = useState<string>();
  const paid = new URLSearchParams(location.search).has("paid");
  const load = useCallback(async () => {
    try {
      setAccount(await getAccount());
      setSynced(await getSynced());
    } catch {
      setAccount(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // Stripe calls the webhook a moment after the payment page returns: wait for the license.
  useEffect(() => {
    if (!paid || !account || account.license) return;
    const timer = setTimeout(() => void load(), 3000);
    return () => clearTimeout(timer);
  }, [paid, account, load]);
  const run = async (work: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await work();
    } catch (reason) {
      setError(errorKey(reason));
    }
  };
  if (account === undefined) return <p className="site-narrow">{t("ui.common.loading")}</p>;
  if (account === null) return <AuthForm onDone={load} />;
  return (
    <div className="site-narrow mesh-stack">
      <section className="mesh-panel">
        <h1>{t("web.account.title")}</h1>
        <p>{t("ui.account.signedInAs", { email: account.email })}</p>
        <button
          type="button"
          onClick={() =>
            void run(async () => {
              await signOut();
              setAccount(null);
            })
          }
        >
          {t("ui.account.signOut")}
        </button>
      </section>
      <section className="mesh-panel">
        <h2>{t("web.account.pro")}</h2>
        {account.license ? (
          <>
            <p>{t("ui.license.active")}</p>
            <p className="mesh-muted">{t("web.account.licenseHint")}</p>
            <code className="mesh-code">{account.license.key}</code>
          </>
        ) : paid ? (
          <p>{t("web.account.paid")}</p>
        ) : (
          <>
            <p className="mesh-muted">{t("web.plan.pro.body")}</p>
            <button
              type="button"
              className="mesh-primary"
              disabled={!account.checkout}
              onClick={() => void run(async () => location.assign((await startCheckout()).url))}
            >
              {t(account.checkout ? "web.account.buy" : "web.error.checkoutUnavailable")}
            </button>
          </>
        )}
      </section>
      <SyncedPanel synced={synced} />
      {error && (
        <p className="mesh-error" role="alert">
          {t(`web.error.${error}`)}
        </p>
      )}
    </div>
  );
}

/** What the Desktop shares through the account, shown read-only. */
function SyncedPanel({ synced }: { synced: Synced | undefined }) {
  const { t } = useTranslation();
  const data = synced?.data;
  return (
    <section className="mesh-panel">
      <h2>{t("web.account.synced")}</h2>
      {!data ? (
        <p className="mesh-muted">{t("web.account.syncEmpty")}</p>
      ) : (
        <ul className="site-list">
          {Object.entries(data.profiles ?? {}).map(([id, profile]) => (
            <li key={id}>
              <strong>{MODEL_KEYS[id] ? t(`virtualModel.${MODEL_KEYS[id]}.name`) : id}</strong>{" "}
              {t("web.account.profile", {
                mode: t(`ui.profile.${profile.mode}`),
                effort: t(`effort.${profile.defaultEffort}.label`),
                count: profile.candidates.filter((candidate) => candidate.enabled).length,
              })}
            </li>
          ))}
          <li>{t("web.account.limits", { count: data.budgets?.length ?? 0 })}</li>
          {data.noTraining && <li>{t("web.account.noTraining")}</li>}
        </ul>
      )}
      <p className="mesh-hint">{t("web.account.desktopHint")}</p>
    </section>
  );
}

function AuthForm({ onDone }: { onDone: () => Promise<void> }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");
  const [error, setError] = useState<string>();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "");
    setError(undefined);
    try {
      if (mode === "signUp") await signUp(field("name"), field("email"), field("password"));
      else await signIn(field("email"), field("password"));
      await onDone();
    } catch (reason) {
      setError(errorKey(reason));
    }
  };
  return (
    <form className="site-narrow mesh-panel mesh-form" onSubmit={(event) => void submit(event)}>
      <h1>{t(mode === "signIn" ? "ui.account.signIn" : "web.account.signUp")}</h1>
      {mode === "signUp" && (
        <label>
          {t("web.account.name")}
          <input name="name" autoComplete="name" required />
        </label>
      )}
      <label>
        {t("ui.account.email")}
        <input name="email" type="email" autoComplete="email" required />
      </label>
      <label>
        {t("ui.account.password")}
        <input
          name="password"
          type="password"
          minLength={8}
          autoComplete={mode === "signIn" ? "current-password" : "new-password"}
          required
        />
      </label>
      {error && (
        <p className="mesh-error" role="alert">
          {t(`web.error.${error}`)}
        </p>
      )}
      <button type="submit" className="mesh-primary">
        {t(mode === "signIn" ? "ui.account.signIn" : "web.account.signUp")}
      </button>
      <button
        type="button"
        className="mesh-text-button"
        onClick={() => setMode(mode === "signIn" ? "signUp" : "signIn")}
      >
        {t(mode === "signIn" ? "web.account.toSignUp" : "web.account.toSignIn")}
      </button>
    </form>
  );
}
