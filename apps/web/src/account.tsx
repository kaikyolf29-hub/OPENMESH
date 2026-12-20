import {
  BadgeCheck,
  Download,
  KeyRound,
  LayoutGrid,
  LogOut,
  type LucideIcon,
  MonitorDown,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type Account,
  changePassword,
  getAccount,
  getSynced,
  hasSession,
  type Synced,
  signOut,
  startCheckout,
} from "./api.js";
import {
  Alert,
  Brand,
  CopyField,
  DOWNLOAD,
  errorKey,
  go,
  LanguageToggle,
  Link,
  LOCAL_URL,
  MODEL_KEYS,
  PasswordField,
  Submit,
  useProPrice,
} from "./parts.js";

const PAGES: { path: string; key: string; icon: LucideIcon }[] = [
  { path: "/account", key: "overview", icon: LayoutGrid },
  { path: "/account/license", key: "license", icon: BadgeCheck },
  { path: "/account/sync", key: "sync", icon: RefreshCw },
  { path: "/account/security", key: "security", icon: ShieldCheck },
];

/** The signed-in area. Signed-out visitors go to /login and come back here after. */
export function AccountApp({ path }: { path: string }) {
  const { t } = useTranslation();
  const [account, setAccount] = useState<Account | null>();
  const [synced, setSynced] = useState<Synced>();
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const paid = new URLSearchParams(location.search).get("paid") === "1";
  const load = useCallback(async () => {
    setFailed(false);
    try {
      if (!(await hasSession())) {
        setAccount(null);
        return;
      }
      const [nextAccount, nextSynced] = await Promise.all([getAccount(), getSynced().catch(() => undefined)]);
      setAccount(nextAccount);
      setSynced(nextSynced);
      setSyncFailed(!nextSynced);
    } catch (reason) {
      if (reason === "unauthorized" || reason === "http_401") setAccount(null);
      else setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (account === null) go(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, true);
  }, [account]);
  // Stripe calls the webhook a moment after the payment page returns: wait for the license.
  useEffect(() => {
    if (!paid || !account || account.license || failed || attempts >= 10) return;
    const timer = setTimeout(() => {
      void load().then(() => setAttempts((previous) => previous + 1));
    }, 3000);
    return () => clearTimeout(timer);
  }, [paid, account, load, failed, attempts]);

  if (failed)
    return (
      <main className="site-account-error">
        <Brand />
        <Alert>{t("site:accountFailed")}</Alert>
        <button type="button" className="site-button" onClick={() => void load()}>
          {t("site:retry")}
        </button>
      </main>
    );
  if (!account)
    return (
      <div className="site-loading" role="status">
        <span className="site-spinner" />
        <span className="mesh-visually-hidden">{t("ui.common.loading")}</span>
      </div>
    );
  const page = PAGES.find((item) => item.path === path) ?? PAGES[0];
  const leave = async () => {
    try {
      await signOut();
      go("/login", true);
    } catch {
      setLogoutFailed(true);
    }
  };
  return (
    <div className="site-app">
      <aside className="site-sidebar">
        <Brand />
        <nav className="site-side-nav" aria-label={t("web.dashboard.menu")}>
          {PAGES.map(({ path: href, key, icon: Icon }) => (
            <Link key={href} href={href} aria-current={href === page?.path ? "page" : undefined}>
              <Icon size={17} aria-hidden="true" />
              {t(`web.dashboard.nav.${key}`)}
            </Link>
          ))}
        </nav>
        <div className="site-side-foot">
          <a className="site-side-download" href={DOWNLOAD}>
            <MonitorDown size={17} aria-hidden="true" />
            {t("web.dashboard.getDesktop")}
          </a>
          <div className="site-user">
            <span className="site-avatar" aria-hidden="true">
              {(account.name || account.email).slice(0, 1).toUpperCase()}
            </span>
            <div className="site-user-text">
              <strong>{account.name}</strong>
              <span>{account.email}</span>
            </div>
            <button
              type="button"
              className="mesh-icon-button"
              aria-label={t("ui.account.signOut")}
              title={t("ui.account.signOut")}
              onClick={() => void leave()}
            >
              <LogOut size={16} />
            </button>
          </div>
          <LanguageToggle />
        </div>
      </aside>
      <main className="site-app-main">
        {logoutFailed && <Alert>{t("site:signOutFailed")}</Alert>}
        {syncFailed && <Alert>{t("site:syncFailed")}</Alert>}
        {paid && !account.license && attempts >= 10 && (
          <button
            type="button"
            className="site-button"
            onClick={() => {
              setAttempts(0);
              void load();
            }}
          >
            {t("site:retry")}
          </button>
        )}
        {page?.key === "license" ? (
          <LicensePage account={account} paid={paid} />
        ) : page?.key === "sync" ? (
          syncFailed ? (
            <button type="button" className="site-button" onClick={() => void load()}>
              {t("site:retry")}
            </button>
          ) : (
            <SyncPage synced={synced} />
          )
        ) : page?.key === "security" ? (
          <SecurityPage account={account} onSignOut={leave} />
        ) : (
          <Overview account={account} synced={synced} paid={paid} />
        )}
      </main>
    </div>
  );
}

function PageHead({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  return (
    <header className="site-page-head">
      <div>
        <h1>{title}</h1>
        {body && <p className="mesh-muted">{body}</p>}
      </div>
      {children}
    </header>
  );
}

function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="site-panel">
      <div className="site-panel-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function PlanBadge({ pro }: { pro: boolean }) {
  const { t } = useTranslation();
  return (
    <span className={`site-badge${pro ? " is-pro" : ""}`}>
      {t(pro ? "web.plan.pro.title" : "web.plan.core.title")}
    </span>
  );
}

function Overview({
  account,
  synced,
  paid,
}: {
  account: Account;
  synced: Synced | undefined;
  paid: boolean;
}) {
  const { t, i18n } = useTranslation();
  const pro = Boolean(account.license);
  const profiles = Object.keys(synced?.data?.profiles ?? {}).length;
  const firstName = account.name.split(" ")[0] || account.name;
  const steps = [
    {
      key: "download",
      action: (
        <a className="site-button" href={DOWNLOAD}>
          <Download size={15} aria-hidden="true" />
          {t("site:hero.download")}
        </a>
      ),
    },
    { key: "signIn", action: null },
    { key: "connect", action: <CopyField value={LOCAL_URL} /> },
  ];
  return (
    <>
      <PageHead title={t("web.dashboard.hello", { name: firstName })} body={t("web.dashboard.helloBody")} />
      {paid && !pro && <Alert tone="ok">{t("site:checking")}</Alert>}
      <div className="site-stats">
        <Link className="site-stat" href="/account/license">
          <span className="mesh-muted">{t("web.dashboard.plan")}</span>
          <PlanBadge pro={pro} />
          <span className="site-stat-note">{t(pro ? "ui.license.active" : "web.dashboard.coreNote")}</span>
        </Link>
        <Link className="site-stat" href="/account/sync">
          <span className="mesh-muted">{t("web.account.synced")}</span>
          <strong>{t("web.dashboard.profiles", { count: profiles })}</strong>
          <span className="site-stat-note">
            {synced?.updatedAt
              ? t("web.dashboard.updated", {
                  date: new Date(synced.updatedAt).toLocaleString(i18n.language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })
              : t("web.dashboard.neverSynced")}
          </span>
        </Link>
        <Link className="site-stat" href="/account/security">
          <span className="mesh-muted">{t("web.dashboard.nav.security")}</span>
          <strong>{account.email}</strong>
          <span className="site-stat-note">{t("web.dashboard.securityNote")}</span>
        </Link>
      </div>
      <Card title={t("web.dashboard.startTitle")}>
        <ol className="site-steps">
          {steps.map(({ key, action }, index) => (
            <li key={key}>
              <span className="site-step-number">{index + 1}</span>
              <div className="site-step-text">
                <strong>{t(`web.dashboard.step.${key}.title`)}</strong>
                <span className="mesh-muted">
                  {t(key === "download" ? "site:downloads.account" : `web.dashboard.step.${key}.body`)}
                </span>
              </div>
              {action && <div className="site-step-action">{action}</div>}
            </li>
          ))}
        </ol>
      </Card>
      {!pro && !paid && (
        <section className="site-upsell">
          <div>
            <h2>{t("web.dashboard.upsellTitle")}</h2>
            <p>{t("web.plan.pro.body")}</p>
          </div>
          <Link className="site-button site-button-invert" href="/account/license">
            {t("web.hero.getPro")}
          </Link>
        </section>
      )}
    </>
  );
}

function LicensePage({ account, paid }: { account: Account; paid: boolean }) {
  const { t } = useTranslation();
  const proPrice = useProPrice();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const buy = async () => {
    setBusy(true);
    setError(undefined);
    try {
      location.assign((await startCheckout()).url);
    } catch (reason) {
      setError(errorKey(reason));
      setBusy(false);
    }
  };
  const license = account.license;
  return (
    <>
      <PageHead title={t("web.dashboard.nav.license")} body={t("site:pricing.proTip")}>
        <PlanBadge pro={Boolean(license)} />
      </PageHead>
      {license ? (
        <Card
          title={t("ui.license.active")}
          action={<KeyRound size={18} className="mesh-muted" aria-hidden="true" />}
        >
          <p className="mesh-muted site-panel-text">{t("web.account.licenseHint")}</p>
          <CopyField value={license.key} />
        </Card>
      ) : paid ? (
        <Alert tone="ok">{t("site:checking")}</Alert>
      ) : (
        <section className="site-panel site-buy">
          <div className="site-buy-main">
            <h2>{t("web.account.pro")}</h2>
            <p className="site-price">{proPrice}</p>
            <p className="mesh-muted">{t("web.plan.pro.price")}</p>
            <ul className="site-buy-list">
              {(["desktop", "local", "failover", "budget", "history", "sync"] as const).map((row) => (
                <li key={row}>
                  <BadgeCheck size={16} aria-hidden="true" />
                  {t(
                    row === "desktop" || row === "local"
                      ? `site:pricing.${row}`
                      : `web.landing.pricing.row.${row}`,
                  )}
                </li>
              ))}
            </ul>
          </div>
          <div className="site-buy-side">
            {error && <Alert>{t(`web.error.${error}`)}</Alert>}
            <button
              type="button"
              className="mesh-primary site-submit"
              disabled={!account.checkout || busy}
              aria-busy={busy}
              onClick={() => void buy()}
            >
              {t(account.checkout ? "web.account.buy" : "web.error.checkoutUnavailable")}
            </button>
            <p className="site-fineprint">{t("web.landing.pricing.coupon")}</p>
            <p className="site-fineprint">{t("web.dashboard.stripeNote")}</p>
          </div>
        </section>
      )}
    </>
  );
}

function SyncPage({ synced }: { synced: Synced | undefined }) {
  const { t } = useTranslation();
  const data = synced?.data;
  const profiles = Object.entries(data?.profiles ?? {});
  return (
    <>
      <PageHead title={t("web.account.synced")} body={t("web.account.desktopHint")} />
      {!data ? (
        <section className="site-empty">
          <RefreshCw size={22} aria-hidden="true" />
          <h2>{t("web.dashboard.syncEmptyTitle")}</h2>
          <p className="mesh-muted">{t("web.account.syncEmpty")}</p>
          <a className="site-button" href={DOWNLOAD}>
            <Download size={15} aria-hidden="true" />
            {t("site:hero.download")}
          </a>
        </section>
      ) : (
        <>
          <Card title={t("ui.profile.title")}>
            <table className="site-table">
              <thead>
                <tr>
                  <th>{t("ui.overview.route")}</th>
                  <th>{t("ui.profile.mode")}</th>
                  <th>{t("ui.overview.effort")}</th>
                  <th>{t("web.dashboard.models")}</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map(([id, profile]) => (
                  <tr key={id}>
                    <td>
                      <strong>{MODEL_KEYS[id] ? t(`virtualModel.${MODEL_KEYS[id]}.name`) : id}</strong>
                    </td>
                    <td>{t(`ui.profile.${profile.mode}`)}</td>
                    <td>{t(`effort.${profile.defaultEffort}.label`)}</td>
                    <td>{profile.candidates.filter((candidate) => candidate.enabled).length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <div className="site-stats">
            <div className="site-stat">
              <span className="mesh-muted">{t("ui.nav.budget")}</span>
              <strong>{t("web.account.limits", { count: data.budgets?.length ?? 0 })}</strong>
            </div>
            <div className="site-stat">
              <span className="mesh-muted">{t("web.dashboard.privacy")}</span>
              <strong>{t(data.noTraining ? "web.account.noTraining" : "web.dashboard.anyProvider")}</strong>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function SecurityPage({ account, onSignOut }: { account: Account; onSignOut: () => Promise<void> }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const mismatch = confirm.length > 0 && confirm !== next;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (mismatch) return;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      await changePassword(String(new FormData(form).get("current") ?? ""), next);
      form.reset();
      setNext("");
      setConfirm("");
      setSaved(true);
    } catch (reason) {
      setError(errorKey(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHead title={t("web.dashboard.nav.security")} body={t("web.dashboard.securityBody")} />
      <Card title={t("web.dashboard.profile")}>
        <dl className="site-details">
          <div>
            <dt>{t("web.account.name")}</dt>
            <dd>{account.name}</dd>
          </div>
          <div>
            <dt>{t("ui.account.email")}</dt>
            <dd>{account.email}</dd>
          </div>
        </dl>
      </Card>
      <Card title={t("web.dashboard.changePassword")}>
        <form className="site-form" onSubmit={(event) => void submit(event)}>
          <PasswordField
            label={t("web.dashboard.currentPassword")}
            name="current"
            autoComplete="current-password"
            required
          />
          <PasswordField
            label={t("web.auth.newPassword")}
            name="new"
            autoComplete="new-password"
            minLength={8}
            required
            value={next}
            onChange={(event) => setNext(event.target.value)}
            hint={t("web.auth.passwordRule", { count: 8 })}
          />
          <PasswordField
            label={t("web.auth.confirmPassword")}
            name="confirm"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            aria-invalid={mismatch}
            hint={mismatch && <span className="site-rule is-bad">{t("web.error.mismatch")}</span>}
          />
          {error && <Alert>{t(`web.error.${error}`)}</Alert>}
          {saved && <Alert tone="ok">{t("web.dashboard.passwordSaved")}</Alert>}
          <div className="site-form-foot">
            <Submit busy={busy}>{t("web.auth.savePassword")}</Submit>
          </div>
        </form>
      </Card>
      <Card title={t("web.dashboard.sessionTitle")}>
        <div className="site-row">
          <p className="mesh-muted">{t("web.dashboard.sessionBody")}</p>
          <button type="button" onClick={() => void onSignOut()}>
            <LogOut size={15} aria-hidden="true" />
            {t("ui.account.signOut")}
          </button>
        </div>
      </Card>
    </>
  );
}
