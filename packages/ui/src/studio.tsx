import { FAL_STUDIO_MODELS } from "@openmesh/core/fal-models";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageProps } from "./dashboard.js";
import type { DesktopClient, MediaJob, MediaJobInput } from "./desktop-client.js";
import { Glyph } from "./parts.js";

const POLL_MS = 4000;

/** Keep watching submitted jobs while the user works elsewhere in the dashboard. */
export function useStudioJobs(client: DesktopClient) {
  const [jobs, setJobs] = useState<MediaJob[]>([]);
  const [delayed, setDelayed] = useState<string[]>([]);
  const pending = jobs
    .filter((job) => job.status === "queued" || job.status === "running")
    .map((job) => job.id)
    .join(",");

  useEffect(() => {
    if (!pending) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const retries: string[] = [];
      const updates = new Map<string, Partial<MediaJob>>();
      await Promise.all(
        pending.split(",").map(async (id) => {
          try {
            updates.set(id, await client.run("media_job", { id }));
          } catch (error) {
            if (error === "mediaJobExpired") updates.set(id, { status: "expired" });
            else retries.push(id);
          }
        }),
      );
      if (stopped) return;
      setDelayed(retries);
      setJobs((all) => all.map((job) => (updates.has(job.id) ? { ...job, ...updates.get(job.id) } : job)));
      timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client, pending]);

  return { jobs, delayed, add: (job: MediaJob) => setJobs((all) => [job, ...all]) };
}

export function StudioPage({
  data,
  client,
  act,
  queue,
}: PageProps & { queue: ReturnType<typeof useStudioJobs> }) {
  const { t } = useTranslation();
  const [selectedId, setSelectedId] = useState("");
  const [modelId, setModelId] = useState<string>(FAL_STUDIO_MODELS[0].id);
  const [customKind, setCustomKind] = useState<MediaJobInput["kind"]>("video");
  const [customId, setCustomId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [key, setKey] = useState("");
  const [duration, setDuration] = useState("5");
  const [texture, setTexture] = useState(true);
  const accounts = data.providers.filter((provider) => provider.provider === "fal" && provider.hasSecret);
  const account = accounts.find((entry) => entry.id === selectedId) ?? accounts[0];
  const model = FAL_STUDIO_MODELS.find((entry) => entry.id === modelId);
  const kind = model?.kind ?? customKind;
  const providerModel = model?.id ?? customId.trim();
  const validModel =
    providerModel.length <= 200 &&
    providerModel.split("/").every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..");
  const canSubmit = account && data.online && validModel && !!prompt.trim();

  const connect = () =>
    act(async () => {
      const existing = data.providers.find((p) => p.provider === "fal" && !p.hasSecret && !p.baseUrl);
      let id = existing?.id ?? "fal";
      for (let i = 2; !existing && data.providers.some((p) => p.id === id); i++) id = `fal-${i}`;
      await client.run("save_provider", {
        id,
        provider: "fal",
        label: existing?.label ?? "fal.ai",
        tier: "paid",
        secret: key.trim(),
      });
      setKey("");
      setSelectedId(id);
    });

  return (
    <div className="mesh-stack">
      <section className="mesh-panel">
        <div className="mesh-studio-head">
          <Glyph name="kanata" />
          <div>
            <h2>{t("virtualModel.kanata.name")}</h2>
            <p>{t("ui.studio.description")}</p>
          </div>
        </div>
        {!account && (
          <form
            className="mesh-form mesh-studio-connect"
            onSubmit={(event) => {
              event.preventDefault();
              if (key.trim()) void connect();
            }}
          >
            <label>
              {t("ui.studio.key")}
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={key}
                onChange={(event) => setKey(event.target.value)}
                required
              />
            </label>
            <div className="mesh-actions">
              <button disabled={!key.trim()} className="mesh-button" type="submit">
                {t("ui.studio.connect")}
              </button>
            </div>
          </form>
        )}
        <form
          className="mesh-form mesh-studio-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!account || !canSubmit) return;
            void act(async () => {
              queue.add(
                await client.run("media_job", {
                  job: {
                    kind,
                    provider_model: providerModel,
                    credential_id: account.id,
                    prompt: prompt.trim(),
                    ...(model && { params: kind === "video" ? { duration } : { texture, pbr: texture } }),
                  },
                }),
              );
              setPrompt("");
            });
          }}
        >
          <label className="mesh-studio-wide">
            {t("ui.studio.prompt")}
            <textarea
              required
              maxLength={4000}
              rows={3}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          {account && (
            <label>
              {t("ui.studio.account")}
              <select value={account.id} onChange={(event) => setSelectedId(event.target.value)}>
                {accounts.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {t("ui.studio.model")}
            <select value={modelId} onChange={(event) => setModelId(event.target.value)}>
              {FAL_STUDIO_MODELS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({t(item.kind === "video" ? "ui.studio.video" : "ui.studio.model3d")})
                </option>
              ))}
              <option value="custom">{t("ui.studio.custom")}</option>
            </select>
          </label>
          {!model && (
            <>
              <label>
                {t("ui.studio.kind")}
                <select
                  value={customKind}
                  onChange={(event) => setCustomKind(event.target.value as MediaJobInput["kind"])}
                >
                  <option value="video">{t("ui.studio.video")}</option>
                  <option value="3d">{t("ui.studio.model3d")}</option>
                </select>
              </label>
              <label className="mesh-studio-wide">
                {t("ui.studio.customId")}
                <input
                  required
                  value={customId}
                  maxLength={200}
                  spellCheck={false}
                  onChange={(event) => setCustomId(event.target.value)}
                />
                <span>{t("ui.studio.customHint")}</span>
              </label>
            </>
          )}
          {model?.kind === "video" ? (
            <label>
              {t("ui.studio.duration")}
              <select value={duration} onChange={(event) => setDuration(event.target.value)}>
                {["5", "10"].map((value) => (
                  <option value={value} key={value}>
                    {t("ui.studio.seconds", { value })}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            model?.kind === "3d" && (
              <label className="mesh-switch">
                <input
                  type="checkbox"
                  checked={texture}
                  onChange={(event) => setTexture(event.target.checked)}
                />
                {t("ui.studio.texture")}
              </label>
            )
          )}
          <p className="mesh-muted mesh-studio-wide">{t("ui.studio.billing")}</p>
          {!data.online && <p className="mesh-muted mesh-studio-wide">{t("ui.studio.offline")}</p>}
          <div className="mesh-actions mesh-studio-wide">
            <button type="submit" className="mesh-primary" disabled={!canSubmit}>
              {t("ui.studio.generate")}
            </button>
          </div>
        </form>
      </section>
      {queue.jobs.length === 0 ? (
        <div className="mesh-empty">{t("ui.studio.empty")}</div>
      ) : (
        queue.jobs.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            delayed={queue.delayed.includes(job.id)}
            account={data.providers.find((p) => p.id === job.credential_id)?.label ?? job.credential_id}
          />
        ))
      )}
    </div>
  );
}

function JobCard({ job, delayed, account }: { job: MediaJob; delayed: boolean; account: string }) {
  const { t } = useTranslation();
  const model = FAL_STUDIO_MODELS.find((item) => item.id === job.provider_model);
  const status =
    job.error?.code === "auth"
      ? "ui.error.mediaAuth"
      : job.error?.code === "no_credit"
        ? "ui.error.mediaCredit"
        : (`ui.studio.status.${job.status}` as const);
  const urls = job.result_urls ?? [];
  return (
    <section className="mesh-panel">
      <h2>{model?.name ?? job.provider_model}</h2>
      <p className="mesh-muted">{account}</p>
      <p role="status">{t(delayed ? "ui.studio.delayed" : status)}</p>
      {urls[0] && job.kind === "video" && (
        // biome-ignore lint/a11y/useMediaCaption: generated clips have no captions to offer
        <video src={urls[0]} controls preload="none" className="mesh-studio-video" />
      )}
      {urls.map((url) => (
        <ResultLink key={url} url={url} />
      ))}
    </section>
  );
}

function ResultLink({ url }: { url: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="mesh-actions mesh-studio-result">
      <code className="mesh-code">{url}</code>
      <button
        type="button"
        className="mesh-icon-button"
        aria-label={t(copied ? "ui.studio.copied" : "ui.studio.copyLink")}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setFailed(false);
          } catch {
            setFailed(true);
          }
        }}
      >
        {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
      </button>
      {failed && <span role="status">{t("ui.studio.copyManually")}</span>}
    </div>
  );
}
