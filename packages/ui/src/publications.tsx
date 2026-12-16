import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageProps } from "./dashboard.js";
import type { PublicationState, PublishableModel } from "./desktop-client.js";

type ClientFormat = "openai" | "claude" | "codex";
const reasons = {
  license_restricted: "ui.publish.license_restricted",
  engine_paused: "ui.publish.engine_paused",
  engine_unavailable: "ui.publish.engine_unavailable",
  accelerator_unavailable: "ui.publish.accelerator_unavailable",
  file_unavailable: "ui.publish.file_unavailable",
  memory_limit: "ui.publish.memory_limit",
  missing_key: "ui.publish.missing_key",
  dependency_unavailable: "ui.publish.dependency_unavailable",
  format_unsupported: "ui.publish.format_unsupported",
} as const;
const examples = {
  chat: 'client.chat.completions.create(model=model, messages=[{"role": "user", "content": "Hello"}])',
  embedding: 'client.embeddings.create(model=model, input="Hello")',
  speech:
    'client.audio.speech.create(model=model, input="Hello", voice="default").write_to_file("speech.wav")',
  image: 'client.images.generate(model=model, prompt="Mountain landscape")',
  transcription: 'client.audio.transcriptions.create(model=model, file=Path("audio.wav"))',
};

export function publicationExample(model: PublishableModel, base: string, format: ClientFormat) {
  const apiBase = JSON.stringify(`${base}/v1`);
  if (model.jobs || model.kind === "3d" || model.kind === "video")
    return {
      file: "client.py",
      env: "OPENMESH_API_KEY",
      content: [
        "import base64, os, pathlib, requests, time",
        `url = ${apiBase} + '/media/jobs'`,
        'headers = {"Authorization": "Bearer " + os.environ["OPENMESH_API_KEY"]}',
        'image = base64.b64encode(pathlib.Path("reference.png").read_bytes()).decode()',
        'job = requests.post(url, headers=headers, json={"model": ' +
          JSON.stringify(model.id) +
          ', "kind": ' +
          JSON.stringify(model.kind) +
          ', "inputs": ["data:image/png;base64," + image]}, timeout=30, allow_redirects=False)',
        "job.raise_for_status()",
        'url += "/" + job.json()["id"]',
        "while True:",
        "    status = requests.get(url, headers=headers, timeout=30, allow_redirects=False)",
        "    status.raise_for_status()",
        '    if status.json()["status"] not in ("queued", "running"): break',
        "    time.sleep(1)",
        'if status.json()["status"] != "succeeded": raise RuntimeError(status.json()["status"])',
        'result = requests.get(url + "/result", headers=headers, timeout=120, allow_redirects=False)',
        "result.raise_for_status()",
        'pathlib.Path("result.' +
          ({ image: "png", video: "mp4", "3d": "glb" }[model.kind as "image" | "video" | "3d"] ?? "bin") +
          '").write_bytes(result.content)',
      ].join("\n"),
    };
  if (format === "codex")
    return {
      file: "config.toml",
      env: "OPENMESH_API_KEY",
      content: [
        `model = ${JSON.stringify(model.id)}`,
        'model_provider = "openmesh"',
        'web_search = "disabled"',
        "",
        "[model_providers.openmesh]",
        'name = "OpenMesh"',
        `base_url = ${apiBase}`,
        'env_key = "OPENMESH_API_KEY"',
        'wire_api = "responses"',
        "",
      ].join("\n"),
    };
  if (format === "claude")
    return {
      file: "settings.json",
      env: "ANTHROPIC_AUTH_TOKEN",
      content: `${JSON.stringify(
        {
          env: {
            ANTHROPIC_BASE_URL: base,
            ANTHROPIC_MODEL: model.id,
            ANTHROPIC_DEFAULT_HAIKU_MODEL: model.id,
            ANTHROPIC_DEFAULT_SONNET_MODEL: model.id,
            ANTHROPIC_DEFAULT_OPUS_MODEL: model.id,
          },
        },
        null,
        2,
      )}\n`,
    };
  return {
    file: "openmesh_client.py",
    env: "OPENMESH_API_KEY",
    content: [
      "import os",
      ...(model.kind === "transcription" ? ["from pathlib import Path"] : []),
      "from openai import OpenAI",
      "",
      `client = OpenAI(base_url=${apiBase}, api_key=os.environ["OPENMESH_API_KEY"])`,
      `model = ${JSON.stringify(model.id)}`,
      `result = ${examples[model.kind]}`,
      "print(result)",
      "",
    ].join("\n"),
  };
}

type Props = PageProps & { initialModel?: string | undefined; publication: PublicationState };

export function Publications({ data, client, act, initialModel, publication }: Props) {
  const { t } = useTranslation();
  const [models, setModels] = useState<PublishableModel[]>([]);
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | "error">("loading");
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string[]>(initialModel ? [initialModel] : []);
  const [allLocal, setAllLocal] = useState(false);
  const [secret, setSecret] = useState<{ id: string; key: string; models: string[]; allLocal: boolean }>();
  const [grantId, setGrantId] = useState("");
  const [exampleModel, setExampleModel] = useState("");
  const [format, setFormat] = useState<ClientFormat>("openai");
  const [host, setHost] = useState(publication.host);
  const [remote, setRemote] = useState(publication.host !== "127.0.0.1");
  const [port, setPort] = useState(publication.port);
  const [copied, setCopied] = useState(false);
  const base = `http://${publication.host}:${publication.port}`;
  const endpoint = `${base}/v1`;
  const grant = publication.grants.find((g) => g.id === grantId) ?? publication.grants[0];
  const authorized = models.filter(
    (m) => !m.reason && ((grant?.allLocal && m.billing !== "paid") || grant?.models.includes(m.id)),
  );
  const model = authorized.find((m) => m.id === exampleModel) ?? authorized[0];
  const example = model && publicationExample(model, base, model.kind === "chat" ? format : "openai");
  const selection = selected.filter((id) =>
    models.some((m) => m.id === id && !m.reason && (!allLocal || m.billing === "paid")),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload the catalog on reconnect or explicit refresh
  useEffect(() => {
    let active = true;
    setCatalogState("loading");
    void client.run("list_publishable_models", undefined).then(
      (list) => {
        if (active) {
          setModels(list);
          setCatalogState("ready");
        }
      },
      () => {
        if (active) {
          setModels([]);
          setCatalogState("error");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [client, data.online, reload]);
  const copy = (value: string) => {
    void navigator.clipboard.writeText(value).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  return (
    <section className="mesh-panel mesh-stack">
      <h2>{t("ui.publish.title")}</h2>
      <p>{t("ui.publish.help")}</p>
      {catalogState === "loading" ? (
        <p>{t("ui.common.loading")}</p>
      ) : !models.length ? (
        <div className="mesh-actions">
          <span>{t(catalogState === "error" ? "ui.publish.unavailable" : "ui.publish.empty")}</span>
          <button type="button" onClick={() => setReload((v) => v + 1)}>
            {t("ui.publish.refresh")}
          </button>
        </div>
      ) : (
        <fieldset className="mesh-publish-selection">
          <legend>{t("ui.publish.models")}</legend>
          <label>
            <input type="checkbox" checked={allLocal} onChange={(e) => setAllLocal(e.target.checked)} />
            <span>{t("ui.publish.allLocal")}</span>
          </label>
          {models.map((m) => (
            <label key={m.id}>
              <input
                type="checkbox"
                disabled={!!m.reason || (allLocal && m.billing !== "paid")}
                checked={!m.reason && ((allLocal && m.billing !== "paid") || selected.includes(m.id))}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id))
                }
              />
              <span>
                {m.name} <code>{m.id}</code> {m.billing === "paid" && <strong>{t("ui.publish.paid")}</strong>}{" "}
                {m.reason ? (
                  <small>
                    {t(reasons[m.reason as keyof typeof reasons] ?? "ui.publish.unavailableModel")}
                  </small>
                ) : (
                  m.state === "loaded" && <small>{t("ui.publish.loaded")}</small>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {!!models.length && (
        <div className="mesh-actions">
          <button
            type="button"
            className="mesh-primary"
            disabled={!data.online || (!allLocal && !selection.length) || !!secret}
            onClick={() =>
              void act(async () => {
                const result = await client.run(
                  "publish_models",
                  allLocal ? { models: selection, allLocal: true } : { models: selection },
                );
                setGrantId(result.id);
                setSecret({
                  ...result,
                  models: allLocal
                    ? models
                        .filter((m) => !m.reason && (m.billing !== "paid" || selection.includes(m.id)))
                        .map((m) => m.id)
                    : selection,
                  allLocal,
                });
                setCopied(false);
              })
            }
          >
            {t("ui.publish.generate")}
          </button>
          <button type="button" onClick={() => setReload((v) => v + 1)}>
            {t("ui.publish.refresh")}
          </button>
        </div>
      )}
      {secret && (
        <div className="mesh-key">
          <p>{t("ui.connect.keyOnce")}</p>
          <code>{secret.key}</code>
          <div className="mesh-actions">
            <button type="button" onClick={() => copy(secret.key)}>
              {t(copied ? "ui.publish.copied" : "ui.action.copy")}
            </button>
            <button
              type="button"
              onClick={() =>
                copy(
                  JSON.stringify(
                    {
                      provider: "OpenMesh",
                      baseURL: endpoint,
                      key: secret.key,
                      models: secret.models,
                      allLocal: secret.allLocal,
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              {t("ui.publish.copyConfig")}
            </button>
            <button type="button" onClick={() => setSecret(undefined)}>
              {t("ui.action.dismiss")}
            </button>
          </div>
        </div>
      )}
      <details>
        <summary>{t("ui.publish.network")}</summary>
        <form
          className="mesh-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() =>
              client.run("set_publication_address", { host: remote ? host.trim() : "127.0.0.1", port }),
            );
          }}
        >
          <label className="mesh-switch">
            <input
              type="checkbox"
              checked={remote}
              onChange={(e) => {
                setRemote(e.target.checked);
                if (e.target.checked && host === "127.0.0.1") setHost(publication.addresses?.[0] ?? "");
              }}
            />
            <span>{t("ui.publish.remote")}</span>
          </label>
          {remote && (
            <label>
              {t("ui.publish.address")}
              <input
                required
                list="mesh-private-interfaces"
                value={host}
                placeholder="192.168.1.20"
                onChange={(e) => setHost(e.target.value)}
              />
            </label>
          )}
          <datalist id="mesh-private-interfaces">
            {publication.addresses?.map((ip) => (
              <option key={ip} value={ip} />
            ))}
          </datalist>
          <label>
            {t("ui.publish.port")}
            <input
              type="number"
              required
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(e.target.valueAsNumber)}
            />
          </label>
          <div>
            <button type="submit">{t("ui.action.apply")}</button>
          </div>
        </form>
      </details>
      {!!publication.grants.length && (
        <>
          <h3>{t("ui.publish.grants")}</h3>
          <span>
            {t(data.online && publication.listening ? "ui.publish.listening" : "ui.publish.offline")}{" "}
            <code>{endpoint}</code>
          </span>
          <ul className="mesh-record-list">
            {publication.grants.map((g) => (
              <li key={g.id}>
                <span>
                  <strong>
                    {g.allLocal ? [t("ui.publish.allLocal"), ...g.models].join(", ") : g.models.join(", ")}
                  </strong>
                  <small>{g.id.slice(-8)}</small>
                </span>
                <button
                  type="button"
                  aria-pressed={grant?.id === g.id}
                  onClick={() => {
                    setGrantId(g.id);
                    setCopied(false);
                  }}
                >
                  {t("ui.publish.configure")}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void act(async () => {
                      await client.run("revoke_publication", { id: g.id });
                      if (secret?.id === g.id) setSecret(undefined);
                    })
                  }
                >
                  {t("ui.action.revoke")}
                </button>
              </li>
            ))}
          </ul>
          {model && example && (
            <div className="mesh-stack">
              <div className="mesh-toolbar">
                <label>
                  {t("ui.publish.model")}
                  <select value={model.id} onChange={(e) => setExampleModel(e.target.value)}>
                    {authorized.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                </label>
                {model.kind === "chat" && (
                  <label>
                    {t("ui.connect.client")}
                    <select value={format} onChange={(e) => setFormat(e.target.value as ClientFormat)}>
                      <option value="openai">{t("ui.publish.clientOpenai")}</option>
                      <option value="claude">{t("ui.publish.clientClaude")}</option>
                      <option value="codex">{t("ui.publish.clientCodex")}</option>
                    </select>
                  </label>
                )}
              </div>
              <p>{t("ui.publish.env", { name: example.env })}</p>
              <pre className="mesh-code">
                <code>{example.content}</code>
              </pre>
              <div className="mesh-actions">
                <button type="button" onClick={() => copy(example.content)}>
                  {t("ui.action.copy")}
                </button>
                <a
                  download={example.file}
                  href={`data:text/plain;charset=utf-8,${encodeURIComponent(example.content)}`}
                >
                  {t("ui.publish.download", { name: example.file })}
                </a>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
