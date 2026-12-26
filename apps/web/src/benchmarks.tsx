import { Cpu, Download, Monitor, MonitorCog } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { REPO } from "./parts.js";

// Version the release notes describe. Installer metadata comes independently from the live manifest.
export const testedVersion = "0.4.4";
const metrics = ["tg128", "pp512", "pp2048"] as const;
const measurements = [
  { model: "Qwen3 4B Instruct Q4_K_M", device: "RX 580", pp512: 187.78, pp2048: 164.96, tg128: 21.49 },
  { model: "Qwen3 0.6B Q4_K_M", device: "CPU", pp512: 322.53, pp2048: 224.85, tg128: 67.57 },
  { model: "Qwen3 0.6B Q4_K_M", device: "RX 580", pp512: 1095.9, pp2048: 848.48, tg128: 38.94 },
  { model: "Qwen3 0.6B Q8_0", device: "CPU", pp512: 217.71, pp2048: 161.03, tg128: 35.82 },
  { model: "Qwen3 0.6B Q8_0", device: "RX 580", pp512: 1107.81, pp2048: 862.98, tg128: 37.4 },
] as const;
const csv = [
  "date,openmesh,ignis,engine,model,device,pp512_tokens_s,pp2048_tokens_s,tg128_tokens_s",
  ...measurements.map(({ model, device, pp512, pp2048, tg128 }) =>
    ["2026-12-19", "0.3.2", "0.5.1", "b12271", model, device, pp512, pp2048, tg128].join(","),
  ),
].join("\r\n");

function SpeedChart() {
  const { t, i18n } = useTranslation();
  const [metric, setMetric] = useState<(typeof metrics)[number]>("tg128");
  const maximum = Math.max(...measurements.map((row) => row[metric]));
  const number = new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <figure className="speed-chart" aria-label={t("site:tests.chart")}>
      <fieldset className="mesh-segmented" aria-label={t("site:tests.metric")}>
        {metrics.map((id) => (
          <button key={id} type="button" aria-pressed={metric === id} onClick={() => setMetric(id)}>
            {t(`site:tests.${id}`)}
          </button>
        ))}
      </fieldset>
      <figcaption className="mesh-muted">{t("site:tests.unit")}</figcaption>
      <ul aria-live="polite" aria-atomic="true">
        {measurements.map((row) => (
          <li key={row.model + row.device}>
            <span>
              {row.model} <span className="mesh-muted">· {row.device}</span>
            </span>
            <strong>{number.format(row[metric])}</strong>
            <div className="speed-track" aria-hidden="true">
              <div
                className={row.device === "CPU" ? "is-cpu" : ""}
                style={{ width: `${(100 * row[metric]) / maximum}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
      <a
        className="site-link"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`}
        download="openmesh-b12271-2026-12-19.csv"
      >
        <Download size={15} aria-hidden="true" />
        {t("site:tests.csv")}
      </a>
    </figure>
  );
}

export function Benchmarks() {
  const { t } = useTranslation();
  return (
    <section id="tests" className="site-section site-tests" aria-labelledby="tests-title">
      <h2 id="tests-title" className="site-h2">
        {t("site:tests.title")}
      </h2>
      <div className="test-layout">
        <div className="test-rig">
          <p className="test-observation">{t("site:tests.intro")}</p>
          <ul>
            <li>
              <Monitor aria-hidden="true" size={18} />
              {t("site:tests.machine")}
            </li>
            <li>
              <Cpu aria-hidden="true" size={18} />
              {t("site:tests.cpu")}
            </li>
            <li>
              <MonitorCog aria-hidden="true" size={18} />
              {t("site:tests.gpu")}
            </li>
          </ul>
          <p className="mesh-muted">{t("site:tests.date")}</p>
          <details>
            <summary>{t("site:tests.method")}</summary>
            <p className="mesh-muted">{t("site:tests.methodBody")}</p>
          </details>
        </div>
        <SpeedChart />
      </div>
      <div className="test-note">
        <h3>{t("site:tests.quality")}</h3>
        <p className="mesh-muted">{t("site:tests.finding")}</p>
      </div>
      <div id="release">
        <h2 className="site-h2">{t("site:results.title", { version: testedVersion })}</h2>
        <p className="site-sub">{t("site:results.suite")}</p>
        <div className="test-coverage">
          {(["large", "media", "memory", "settings"] as const).map((key) => (
            <article key={key}>
              <h3>{t(`site:results.${key}.title`)}</h3>
              <p className="mesh-muted">{t(`site:results.${key}.body`)}</p>
            </article>
          ))}
        </div>
        <div className="test-note">
          <h3>{t("site:results.limits")}</h3>
          <p className="mesh-muted">{t("site:results.pending")}</p>
        </div>
        <a className="site-link" href={`${REPO}/pull/106/checks`}>
          {t("site:results.checks", { version: testedVersion })}
        </a>
      </div>
    </section>
  );
}
