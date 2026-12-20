import { ArrowLeft, Check, MailCheck } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { requestPasswordReset, resetPassword, signIn, signUp } from "./api.js";
import {
  Alert,
  Brand,
  DEMO_MODEL,
  errorKey,
  Field,
  go,
  LanguageToggle,
  Link,
  PasswordField,
  Submit,
} from "./parts.js";

export const AUTH_PATHS = ["/login", "/signup", "/forgot-password", "/reset-password"] as const;
export type AuthPath = (typeof AUTH_PATHS)[number];

const MIN_PASSWORD = 8;
const POINTS = ["failover", "budget", "sync"] as const;

/** Where to go after signing in: a same-site `?next=` path, else the dashboard. */
function nextPath() {
  const next = new URLSearchParams(location.search).get("next");
  return next?.startsWith("/") && !next.startsWith("//") ? next : "/account";
}

/** Runs a form submit with a busy flag and a translated error. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (event: FormEvent<HTMLFormElement>, work: (form: FormData) => Promise<void>) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await work(new FormData(event.currentTarget));
    } catch (reason) {
      setError(errorKey(reason));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

export function AuthPage({ path }: { path: AuthPath }) {
  const page = {
    "/login": <SignIn />,
    "/signup": <SignUp />,
    "/forgot-password": <Forgot />,
    "/reset-password": <Reset />,
  }[path];
  return (
    <div className="site-auth">
      <div className="site-auth-main">
        <header className="site-auth-head">
          <Brand />
          <LanguageToggle />
        </header>
        <main className="site-auth-body">{page}</main>
      </div>
      <AuthAside />
    </div>
  );
}

/** The side panel: the product's one idea, drawn the way the Desktop draws it. */
function AuthAside() {
  const { t } = useTranslation();
  return (
    <aside className="site-auth-aside" aria-hidden="true">
      <div className="site-auth-route">
        <span className="mesh-muted">{t("web.landing.demo.asked")}</span>
        <strong>{t("virtualModel.go.name")}</strong>
        <div className="site-auth-line" />
        <span className="mesh-muted">{t("web.landing.demo.answered")}</span>
        <strong className="site-auth-real">{DEMO_MODEL}</strong>
      </div>
      <ul className="site-auth-points">
        {POINTS.map((key) => (
          <li key={key}>
            <Check size={16} />
            <div>
              <strong>{t(`web.landing.features.${key}.title`)}</strong>
              <span>{t(key === "sync" ? "web.landing.features.sync.body" : `site:features.${key}`)}</span>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function Heading({ title, body }: { title: string; body?: ReactNode }) {
  return (
    <div className="site-auth-title">
      <h1>{title}</h1>
      {body && <p className="mesh-muted">{body}</p>}
    </div>
  );
}

function SignIn() {
  const { t } = useTranslation();
  const { busy, error, run } = useSubmit();
  const submit = (event: FormEvent<HTMLFormElement>) =>
    run(event, async (form) => {
      await signIn(text(form, "email"), text(form, "password"));
      go(nextPath(), true);
    });
  return (
    <form className="site-auth-form" onSubmit={(event) => void submit(event)}>
      <Heading title={t("web.auth.signInTitle")} body={t("web.auth.signInBody")} />
      <Field
        label={t("ui.account.email")}
        name="email"
        type="email"
        autoComplete="email"
        required
        autoFocus
      />
      <PasswordField
        label={t("ui.account.password")}
        name="password"
        autoComplete="current-password"
        required
        aside={
          <Link className="site-link" href="/forgot-password">
            {t("web.auth.forgot")}
          </Link>
        }
      />
      {error && <Alert>{t(`web.error.${error}`)}</Alert>}
      <Submit busy={busy}>{t(busy ? "web.auth.signingIn" : "ui.account.signIn")}</Submit>
      <p className="site-auth-switch">
        {t("web.auth.noAccount")}{" "}
        <Link className="site-link" href={`/signup${location.search}`}>
          {t("web.account.signUp")}
        </Link>
      </p>
    </form>
  );
}

function SignUp() {
  const { t } = useTranslation();
  const { busy, error, run } = useSubmit();
  const [password, setPassword] = useState("");
  const long = password.length >= MIN_PASSWORD;
  const submit = (event: FormEvent<HTMLFormElement>) =>
    run(event, async (form) => {
      await signUp(text(form, "name"), text(form, "email"), text(form, "password"));
      go(nextPath(), true);
    });
  return (
    <form className="site-auth-form" onSubmit={(event) => void submit(event)}>
      <Heading title={t("web.auth.signUpTitle")} body={t("web.auth.signUpBody")} />
      <Field label={t("web.account.name")} name="name" autoComplete="name" required autoFocus />
      <Field label={t("ui.account.email")} name="email" type="email" autoComplete="email" required />
      <PasswordField
        label={t("ui.account.password")}
        name="password"
        autoComplete="new-password"
        minLength={MIN_PASSWORD}
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        hint={
          <span className={`site-rule${long ? " is-met" : ""}`}>
            <Check size={14} aria-hidden="true" />
            {t("web.auth.passwordRule", { count: MIN_PASSWORD })}
          </span>
        }
      />
      {error && <Alert>{t(`web.error.${error}`)}</Alert>}
      <Submit busy={busy}>{t(busy ? "web.auth.creating" : "web.account.signUp")}</Submit>
      <p className="site-fineprint">{t("web.auth.keysNote")}</p>
      <p className="site-auth-switch">
        {t("web.auth.haveAccount")}{" "}
        <Link className="site-link" href={`/login${location.search}`}>
          {t("ui.account.signIn")}
        </Link>
      </p>
    </form>
  );
}

function BackToSignIn() {
  const { t } = useTranslation();
  return (
    <Link className="site-link site-back" href="/login">
      <ArrowLeft size={15} aria-hidden="true" />
      {t("web.auth.back")}
    </Link>
  );
}

function Forgot() {
  const { t } = useTranslation();
  const { busy, error, run } = useSubmit();
  const [sentTo, setSentTo] = useState<string>();
  const submit = (event: FormEvent<HTMLFormElement>) =>
    run(event, async (form) => {
      const email = text(form, "email");
      await requestPasswordReset(email);
      setSentTo(email);
    });
  if (sentTo)
    return (
      <div className="site-auth-form">
        <span className="site-auth-icon">
          <MailCheck size={22} aria-hidden="true" />
        </span>
        <Heading title={t("web.auth.sentTitle")} body={t("web.auth.sentBody", { email: sentTo })} />
        <button type="button" onClick={() => setSentTo(undefined)}>
          {t("web.auth.otherEmail")}
        </button>
        <BackToSignIn />
      </div>
    );
  return (
    <form className="site-auth-form" onSubmit={(event) => void submit(event)}>
      <Heading title={t("web.auth.forgotTitle")} body={t("web.auth.forgotBody")} />
      <Field
        label={t("ui.account.email")}
        name="email"
        type="email"
        autoComplete="email"
        required
        autoFocus
      />
      {error && <Alert>{t(`web.error.${error}`)}</Alert>}
      <Submit busy={busy}>{t("web.auth.sendLink")}</Submit>
      <BackToSignIn />
    </form>
  );
}

function Reset() {
  const { t } = useTranslation();
  const { busy, error, run } = useSubmit();
  const [done, setDone] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const query = new URLSearchParams(location.search);
  const token = query.get("token");
  const mismatch = confirm.length > 0 && confirm !== password;
  const submit = (event: FormEvent<HTMLFormElement>) =>
    run(event, async () => {
      if (!token || mismatch) return;
      await resetPassword(token, password);
      setDone(true);
    });
  if (done)
    return (
      <div className="site-auth-form">
        <span className="site-auth-icon">
          <Check size={22} aria-hidden="true" />
        </span>
        <Heading title={t("web.auth.resetDoneTitle")} body={t("web.auth.resetDoneBody")} />
        <Link className="mesh-primary site-button site-submit" href="/login">
          {t("ui.account.signIn")}
        </Link>
      </div>
    );
  if (!token || query.has("error"))
    return (
      <div className="site-auth-form">
        <Heading title={t("web.auth.linkExpiredTitle")} body={t("web.auth.linkExpiredBody")} />
        <Link className="mesh-primary site-button site-submit" href="/forgot-password">
          {t("web.auth.newLink")}
        </Link>
        <BackToSignIn />
      </div>
    );
  return (
    <form className="site-auth-form" onSubmit={(event) => void submit(event)}>
      <Heading title={t("web.auth.resetTitle")} body={t("web.auth.resetBody")} />
      <PasswordField
        label={t("web.auth.newPassword")}
        name="password"
        autoComplete="new-password"
        minLength={MIN_PASSWORD}
        required
        autoFocus
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        hint={
          <span className={`site-rule${password.length >= MIN_PASSWORD ? " is-met" : ""}`}>
            <Check size={14} aria-hidden="true" />
            {t("web.auth.passwordRule", { count: MIN_PASSWORD })}
          </span>
        }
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
      <Submit busy={busy}>{t("web.auth.savePassword")}</Submit>
    </form>
  );
}
