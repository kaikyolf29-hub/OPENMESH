import { Zap } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageProps } from "./dashboard.js";
import type { OpenApp } from "./desktop-client.js";
import { formatBytes, Glyph } from "./parts.js";

const kinds = ["open", "windows", "background"] as const;

/** Closes other apps to leave memory for the model. Nothing closes before the user sees the list. */
export function Optimizer({ data, client, act }: PageProps) {
  const { t, i18n } = useTranslation();
  const [apps, setApps] = useState<OpenApp[]>();
  const [closing, setClosing] = useState(false);
  if (!data.optimizer) return null;
  const { enabled, clientKnown, last } = data.optimizer;
  const size = (mb: number) => formatBytes(mb * 1024 ** 2, i18n.language);
  const names = (list: string[]) =>
    new Intl.ListFormat(i18n.language === "pt" ? "pt-BR" : "en-US").format(list);
  const { ramFreeMb, ramTotalMb } = data.engine ?? {};

  const review = () => act(async () => setApps(await client.run("list_open_apps", undefined)), false);
  async function optimize(picked: OpenApp[]) {
    setClosing(true);
    const choices = Object.fromEntries(
      picked.filter((app) => !app.connected).map((app) => [app.id, app.close]),
    );
    if (await act(() => client.run("set_optimizer", { enabled: true, choices }))) setApps(undefined);
    setClosing(false);
  }
  const picked = apps?.filter((app) => app.close) ?? [];
  return (
    <section className="mesh-stack" aria-label={t("ui.optimizer.title")}>
      <div className="mesh-split" data-on={enabled}>
        <label>
          <Zap size={20} aria-hidden="true" />
          <span>
            <strong>{t("ui.optimizer.title")}</strong>
            <small>{t("ui.optimizer.hint")}</small>
          </span>
          <input
            type="checkbox"
            aria-label={t("ui.optimizer.title")}
            checked={enabled || !!apps}
            onChange={(event) => {
              if (event.target.checked) return void review();
              setApps(undefined);
              if (enabled) void act(() => client.run("set_optimizer", { enabled: false }));
            }}
          />
        </label>
        {ramFreeMb !== undefined && ramTotalMb !== undefined && (
          <p>{t("ui.optimizer.ram", { free: size(ramFreeMb), total: size(ramTotalMb) })}</p>
        )}
        {enabled && <p>{t("ui.optimizer.on")}</p>}
        {enabled && !!last?.closed.length && (
          <p>{t("ui.optimizer.closed", { apps: names(last.closed), size: size(last.freedMb) })}</p>
        )}
        {enabled && !!last?.waiting.length && (
          <p className="is-warning">{t("ui.optimizer.waiting", { apps: names(last.waiting) })}</p>
        )}
      </div>
      {apps ? (
        <>
          {!clientKnown && apps.length > 0 && !apps.some((app) => app.client) && (
            <p className="mesh-error">{t("ui.optimizer.noClient")}</p>
          )}
          {kinds.map((kind) => {
            const rows = apps.filter((app) => app.kind === kind);
            return (
              rows.length > 0 && (
                <fieldset key={kind} className="mesh-picks">
                  <legend>{t(`ui.optimizer.${kind}`)}</legend>
                  {rows.map((app) => (
                    <label key={app.id} className="mesh-pick">
                      <input
                        type="checkbox"
                        disabled={app.connected}
                        checked={app.close}
                        onChange={(event) =>
                          setApps(
                            apps.map((item) =>
                              item.id === app.id ? { ...item, close: event.target.checked } : item,
                            ),
                          )
                        }
                      />
                      <Glyph name={app.name} />
                      <span className="mesh-pick-text">
                        <strong>{app.name}</strong>
                        {app.title && app.title !== app.name && <small>{app.title}</small>}
                        <small>{size(app.memoryMb)}</small>
                        {app.client && <span className="mesh-badge is-live">{t("ui.optimizer.client")}</span>}
                      </span>
                    </label>
                  ))}
                </fieldset>
              )
            );
          })}
          <p className="mesh-muted">
            {apps.length === 0
              ? t("ui.optimizer.empty")
              : `${t("ui.optimizer.gain", {
                  size: size(picked.reduce((total, app) => total + app.memoryMb, 0)),
                })} ${t("ui.optimizer.unsaved")}`}
          </p>
          <div className="mesh-toolbar">
            <button type="button" className="mesh-primary" onClick={() => void optimize(apps)}>
              {t(closing ? "ui.optimizer.closing" : "ui.optimizer.action")}
            </button>
            <button type="button" onClick={() => setApps(undefined)}>
              {t("ui.optimizer.cancel")}
            </button>
          </div>
        </>
      ) : (
        enabled && (
          <div className="mesh-toolbar">
            <button type="button" onClick={() => void review()}>
              {t("ui.optimizer.review")}
            </button>
          </div>
        )
      )}
    </section>
  );
}
