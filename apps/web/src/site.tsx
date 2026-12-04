import type { Locale } from "@openmesh/i18n";
import { type FormEvent, useCallback, useEffect, useState } from "react";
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

const RELEASES = "https://github.com/kaikyolf29-hub/OPENMESH/releases/latest";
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

function Landing() {
  const { t } = useTranslation();
  const lines = ["go", "pro", "kanata"] as const;
  return (
    <>
      <section className="site-hero">
        <h1>{t("web.hero.title")}</h1>
        <p>{t("web.hero.subtitle")}</p>
        <div className="mesh-actions">
          <a className="mesh-primary site-button" href={RELEASES}>
            {t("web.hero.download")}
          </a>
          <a
            className="site-button"
            href="/account"
            onClick={(event) => {
              event.preventDefault();
              go("/account");
            }}
          >
            {t("web.hero.getPro")}
          </a>
        </div>
      </section>
      <section className="site-grid">
        {lines.map((line) => (
          <article key={line} className="mesh-panel">
            <h2>{t(`virtualModel.${line}.name`)}</h2>
            <p className="mesh-muted">{t(`virtualModel.${line}.description`)}</p>
          </article>
        ))}
      </section>
      <section className="site-grid site-plans">
        {(["core", "pro"] as const).map((plan) => (
          <article key={plan} className="mesh-panel">
            <h2>{t(`web.plan.${plan}.title`)}</h2>
            <p className="site-price">{t(`web.plan.${plan}.price`)}</p>
            <p className="mesh-muted">{t(`web.plan.${plan}.body`)}</p>
          </article>
        ))}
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
