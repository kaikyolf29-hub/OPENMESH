import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageProps } from "./dashboard.js";
import type { MediaJob, MediaJobInput } from "./desktop-client.js";

const POLL_MS = 4000;

/** Kanata 3.1: video and 3D from a prompt, through the fal.ai key in Providers. */
export function StudioPage({ data, client, act }: PageProps) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<MediaJobInput["kind"]>("video");
  const [prompt, setPrompt] = useState("");
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const hasKey = data.providers.some((provider) => provider.provider === "fal" && provider.hasSecret);
  // A string, so a re-render of the page does not restart the poll timer.
  const pending = jobs
    .filter((job) => job.status === "queued" || job.status === "running")
    .map((job) => `${job.id}:${job.status}`)
    .join(",");

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(async () => {
      const ids = pending.split(",").map((entry) => entry.split(":")[0] as string);
      const updates = await Promise.all(
        ids.map((id) => client.run("media_job", { id }).catch(() => undefined)),
      );
      setJobs((all) => all.map((job) => updates.find((next) => next?.id === job.id) ?? job));
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [pending, client]);

  return (
    <div className="mesh-stack">
      <section className="mesh-panel">
        <h2>{t("virtualModel.kanata.name")}</h2>
        <p className="mesh-muted">{t(hasKey ? "ui.studio.description" : "ui.studio.needsKey")}</p>
        <form
          className="mesh-form"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              const job = await client.run("media_job", { job: { kind, prompt } });
              setJobs((all) => [job, ...all]);
              setPrompt("");
            });
          }}
        >
          <label>
            {t("ui.studio.kind")}
            <select value={kind} onChange={(event) => setKind(event.target.value as MediaJobInput["kind"])}>
              <option value="video">{t("ui.studio.video")}</option>
              <option value="3d">{t("ui.studio.model3d")}</option>
            </select>
          </label>
          <label>
            {t("ui.studio.prompt")}
            <textarea
              required
              maxLength={4000}
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <div className="mesh-actions">
            <button type="submit" className="mesh-primary" disabled={!hasKey || !data.online}>
              {t("ui.studio.generate")}
            </button>
          </div>
        </form>
      </section>
      {jobs.length === 0 ? (
        <div className="mesh-panel">{t("ui.studio.empty")}</div>
      ) : (
        jobs.map((job) => <JobCard key={job.id} job={job} />)
      )}
    </div>
  );
}

function JobCard({ job }: { job: MediaJob }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const url = job.result_urls?.[0];
  return (
    <section className="mesh-panel">
      <h2>{t(job.kind === "video" ? "ui.studio.video" : "ui.studio.model3d")}</h2>
      <p className="mesh-muted">{t(`ui.studio.status.${job.status}`)}</p>
      {url && job.kind === "video" && (
        // biome-ignore lint/a11y/useMediaCaption: generated clips have no captions to offer
        <video src={url} controls style={{ width: "100%", borderRadius: 8 }} />
      )}
      {url && (
        <div className="mesh-actions">
          <code className="mesh-code">{url}</code>
          <button
            type="button"
            className="mesh-icon-button"
            aria-label={t("ui.studio.copyLink")}
            onClick={() =>
              void navigator.clipboard.writeText(url).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
            }
          >
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          </button>
        </div>
      )}
    </section>
  );
}
