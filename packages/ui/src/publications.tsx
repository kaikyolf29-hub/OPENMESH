import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageProps } from "./dashboard.js";
import type { PublicationState, PublishableModel } from "./desktop-client.js";
import { CodeBlock, CopyButton, CopyField, Glyph, Segmented } from "./parts.js";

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
  const covers = (g: PublicationState["grants"][number], id: string) =>
    g.allLocal === true || g.models.includes(id);
  // A model that already has an API opens on that API; any other one comes selected for a new key.
  const [existing] = useState(() =>
    initialModel ? publication.grants.find((g) => covers(g, initialModel)) : undefined,
  );
  const [models, setModels] = useState<PublishableModel[]>([]);
  const [catalogState, setCatalogState] = useState<"loading" | "ready" | "error">("loading");
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string[]>(initialModel && !existing ? [initialModel] : []);
  const [allLocal, setAllLocal] = useState(false);
  const [secret, setSecret] = useState<{ id: string; key: string; models: string[]; allLocal: boolean }>();
  const [grantId, setGrantId] = useState(existing?.id ?? "");
  const [exampleModel, setExampleModel] = useState(initialModel ?? "");
  const [format, setFormat] = useState<ClientFormat>("openai");
  const [host, setHost] = useState(publication.host);
  const [remote, setRemote] = useState(publication.host !== "127.0.0.1");
  const [port, setPort] = useState(publication.port);
  const keyPanel = useRef<HTMLDivElement>(null);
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
  const nameOf = (id: string) => models.find((m) => m.id === id)?.name ?? id;
  const live = data.online && publication.listening;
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
  const secretId = secret?.id;
  useEffect(() => {
    // The key shows only once, so bring it into view.
    if (secretId) keyPanel.current?.scrollIntoView({ block: "center" });
  }, [secretId]);
  const publish = () =>
    act(async () => {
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
      setSelected([]);
      setAllLocal(false);
    });
  const form = (
    <div className="mesh-panel" key="form">
      <div>
        <h2>{t("ui.publish.title")}</h2>
        <p>{t("ui.publish.help")}</p>
      </div>
      {catalogState === "loading" && !models.length ? (
        <p>{t("ui.common.loading")}</p>
      ) : !models.length ? (
        <div className="mesh-empty">
          <span>{t(catalogState === "error" ? "ui.publish.unavailable" : "ui.publish.empty")}</span>
          <button type="button" onClick={() => setReload((v) => v + 1)}>
            {t("ui.publish.refresh")}
          </button>
        </div>
      ) : (
        <>
          <fieldset className="mesh-picks">
            <legend className="mesh-visually-hidden">{t("ui.publish.models")}</legend>
            {models.map((m) => {
              const included = allLocal && m.billing !== "paid";
              return (
                <label key={m.id} className="mesh-pick">
                  <input
                    type="checkbox"
                    disabled={!!m.reason || included}
                    checked={!m.reason && (included || selected.includes(m.id))}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id),
                      )
                    }
                  />
                  <Glyph name={m.name} />
                  <span className="mesh-pick-text">
                    <strong>{m.name}</strong>
                    <code>{m.id}</code>
                    {m.billing === "paid" && <small>{t("ui.publish.paid")}</small>}
                    {m.reason ? (
                      <small className="mesh-warning">
                        {t(reasons[m.reason as keyof typeof reasons] ?? "ui.publish.unavailableModel")}
                      </small>
                    ) : (
                      m.state === "loaded" && <small className="mesh-hot">{t("ui.publish.loaded")}</small>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>
          <label className="mesh-switch">
            <input type="checkbox" checked={allLocal} onChange={(e) => setAllLocal(e.target.checked)} />
            <span>{t("ui.publish.allLocal")}</span>
          </label>
        </>
      )}
      <details className="mesh-provider-advanced">
        <summary>{t("ui.publish.network")}</summary>
        <form
          className="mesh-network"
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
          <div className="mesh-toolbar">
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
            <button type="submit">{t("ui.action.apply")}</button>
          </div>
        </form>
      </details>
      {!!models.length && (
        <div className="mesh-panel-foot">
          <button type="button" onClick={() => setReload((v) => v + 1)}>
            {t("ui.publish.refresh")}
          </button>
          <button
            type="button"
            className="mesh-primary"
            disabled={!data.online || (!allLocal && !selection.length) || !!secret}
            onClick={() => void publish()}
          >
            {t("ui.publish.generate")}
          </button>
        </div>
      )}
    </div>
  );
  const result = [
    secret && (
      <div key="key" className="mesh-panel mesh-key" ref={keyPanel}>
        <div>
          <h3>{t("ui.publish.ready")}</h3>
          <p>{t("ui.connect.keyOnce")}</p>
        </div>
        <CopyField label={t("ui.publish.key")} value={secret.key} />
        <CopyField label={t("ui.publish.endpoint")} value={endpoint} />
        <div className="mesh-actions">
          <CopyButton
            label={t("ui.publish.copyConfig")}
            value={JSON.stringify(
              {
                provider: "OpenMesh",
                baseURL: endpoint,
                key: secret.key,
                models: secret.models,
                allLocal: secret.allLocal,
              },
              null,
              2,
            )}
          />
          <button type="button" onClick={() => setSecret(undefined)}>
            {t("ui.action.dismiss")}
          </button>
        </div>
      </div>
    ),
    !!publication.grants.length && (
      <div key="grants" className="mesh-panel">
        <div className="mesh-section-title">
          <h3>{t("ui.publish.grants")}</h3>
          <span className="mesh-status">
            <span className={live ? "mesh-dot is-live" : "mesh-dot"} />
            {t(live ? "ui.publish.listening" : "ui.publish.offline")} <code>{endpoint}</code>
          </span>
        </div>
        <ul className="mesh-grants">
          {publication.grants.map((g) => (
            <li key={g.id} data-current={grant?.id === g.id}>
              <span className="mesh-glyph-stack">
                {(g.models.length ? g.models : ["ignis"]).slice(0, 3).map((id) => (
                  <Glyph key={id} name={nameOf(id)} small />
                ))}
              </span>
              <span className="mesh-grant-name">
                <strong>
                  {[...(g.allLocal ? [t("ui.publish.allLocalShort")] : []), ...g.models.map(nameOf)].join(
                    ", ",
                  )}
                </strong>
                <small>{t("ui.publish.keyEnding", { end: g.id.slice(-8) })}</small>
              </span>
              <span className="mesh-actions">
                {publication.grants.length > 1 && (
                  <button type="button" aria-pressed={grant?.id === g.id} onClick={() => setGrantId(g.id)}>
                    {t("ui.publish.configure")}
                  </button>
                )}
                <button
                  type="button"
                  className="mesh-danger"
                  onClick={() =>
                    void act(async () => {
                      await client.run("revoke_publication", { id: g.id });
                      if (secret?.id === g.id) setSecret(undefined);
                    })
                  }
                >
                  {t("ui.action.revoke")}
                </button>
              </span>
            </li>
          ))}
        </ul>
        {model && example && (
          <div className="mesh-stack mesh-subhead">
            <div className="mesh-section-title">
              {model.kind === "chat" ? (
                <Segmented
                  label={t("ui.connect.client")}
                  value={format}
                  onChange={setFormat}
                  options={[
                    { id: "openai", label: t("ui.publish.clientOpenai") },
                    { id: "claude", label: t("ui.publish.clientClaude") },
                    { id: "codex", label: t("ui.publish.clientCodex") },
                  ]}
                />
              ) : (
                <h3>{model.name}</h3>
              )}
              {authorized.length > 1 && (
                <select
                  aria-label={t("ui.publish.model")}
                  value={model.id}
                  onChange={(e) => setExampleModel(e.target.value)}
                >
                  {authorized.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <p>{t("ui.publish.env", { name: example.env })}</p>
            <CodeBlock code={example.content} title={example.file}>
              <a
                download={example.file}
                href={`data:text/plain;charset=utf-8,${encodeURIComponent(example.content)}`}
              >
                {t("ui.publish.download", { name: example.file })}
              </a>
            </CodeBlock>
          </div>
        )}
      </div>
    ),
  ];
  // Published APIs come first, except when the user arrived to publish one more model.
  const publishingNew = !!initialModel && !publication.grants.some((g) => covers(g, initialModel));
  return <section className="mesh-stack">{publishingNew ? [form, ...result] : [...result, form]}</section>;
}
