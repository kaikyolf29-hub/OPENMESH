import type { Locale } from "@openmesh/i18n";
import { Check, Copy, Eye, EyeOff, Loader2 } from "lucide-react";
import {
  type AnchorHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { type Currency, getCurrency } from "./api.js";
import { saveLocale } from "./language.js";

/** Navigates inside the single-page site without reloading. */
export function go(path: string, replace = false) {
  if (replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
  scrollTo({ top: 0, left: 0, behavior: "instant" });
}

/** An in-site link: a real href (new tab, copy link) that navigates without reloading. */
export function Link({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        go(href);
      }}
    />
  );
}

/** Server error codes (ours and Better Auth's) as keys under `web.error`. */
export function errorKey(reason: unknown): string {
  const codes: Record<string, string> = {
    INVALID_EMAIL_OR_PASSWORD: "credentials",
    INVALID_PASSWORD: "currentPassword",
    INVALID_EMAIL: "email",
    PASSWORD_TOO_SHORT: "short",
    INVALID_TOKEN: "token",
    RESET_PASSWORD_DISABLED: "resetUnavailable",
    already_pro: "alreadyPro",
    checkout_unavailable: "checkoutUnavailable",
    http_429: "tooMany",
  };
  if (typeof reason !== "string") return "generic";
  if (reason.startsWith("USER_ALREADY_EXISTS")) return "exists";
  return codes[reason] ?? "generic";
}

/** The Desktop's mark: a virtual model (top) routed to one of the real ones below. */
export function MeshMark({ className = "site-mark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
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

export function Brand() {
  const { t } = useTranslation();
  return (
    <Link className="site-brand" href="/">
      <MeshMark />
      {t("ui.app.title")}
    </Link>
  );
}

export function LanguageToggle() {
  const { t, i18n } = useTranslation();
  const setLocale = (locale: Locale) => {
    void i18n.changeLanguage(locale);
    saveLocale(locale);
  };
  return (
    <nav className="mesh-segmented site-lang" aria-label={t("ui.app.language")}>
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
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: ReactNode;
  aside?: ReactNode;
};

export function Field({ label, hint, aside, ...input }: FieldProps) {
  const id = useId();
  return (
    <div className="site-field">
      <div className="site-field-label">
        <label htmlFor={id}>{label}</label>
        {aside}
      </div>
      <input id={id} {...input} />
      {hint && <div className="site-field-hint">{hint}</div>}
    </div>
  );
}

/** A password input with a show/hide button that keeps focus and the caret in place. */
export function PasswordField({ label, hint, aside, ...input }: FieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="site-field">
      <div className="site-field-label">
        <label htmlFor={id}>{label}</label>
        {aside}
      </div>
      <div className="site-password">
        <input id={id} {...input} type={visible ? "text" : "password"} />
        <button
          type="button"
          className="site-reveal"
          aria-label={t(visible ? "web.auth.hidePassword" : "web.auth.showPassword")}
          aria-pressed={visible}
          aria-controls={id}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setVisible(!visible)}
        >
          {visible ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </div>
      {hint && <div className="site-field-hint">{hint}</div>}
    </div>
  );
}

export function Submit({
  busy,
  children,
  className = "",
}: {
  busy: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="submit"
      className={`mesh-primary site-submit ${className}`}
      disabled={busy}
      aria-busy={busy}
    >
      {busy && <Loader2 size={16} className="site-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function Alert({ children, tone = "error" }: { children: ReactNode; tone?: "error" | "ok" }) {
  return (
    <p className={`site-alert is-${tone}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </p>
  );
}

/** Read-only value with a copy button (license key, local URL). */
export function CopyField({ value }: { value: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
      timer.current = setTimeout(() => setStatus("idle"), 1600);
    } catch {
      setStatus("failed");
    }
  };
  const copied = status === "copied";
  return (
    <>
      <div className="site-copy">
        <code>{value}</code>
        <button
          type="button"
          className="mesh-icon-button"
          aria-label={t(copied ? "web.common.copied" : "web.common.copy")}
          onClick={() => void copy()}
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
        </button>
      </div>
      {status === "failed" && (
        <span className="mesh-muted" role="status">
          {t("site:copyFailed")}
        </span>
      )}
    </>
  );
}

// Always let the visitor choose an installer, including on mobile and from the dashboard.
export const DOWNLOAD = "/#downloads";
export const LOCAL_URL = "http://127.0.0.1:11471/v1";
export const DEMO_MODEL = "gpt-oss-20b";
export const REPO = "https://github.com/kaikyolf29-hub/OPENMESH";
export const MODEL_KEYS: Record<string, string> = {
  "mesh-go": "go",
  "mesh-pro": "pro",
  "kanata-3.1": "kanata",
};

/** Pro's price in the visitor's currency: R$ in Brazil, US$ elsewhere (same as checkout charges). */
export function useProPrice() {
  const { t } = useTranslation();
  const [currency, setCurrency] = useState<Currency>(() =>
    typeof navigator !== "undefined" && navigator.language?.toLowerCase() === "pt-br" ? "brl" : "usd",
  );
  useEffect(() => {
    void getCurrency().then(setCurrency);
  }, []);
  return t(currency === "brl" ? "web.landing.pricing.proPriceBrl" : "web.landing.pricing.proPriceUsd");
}
