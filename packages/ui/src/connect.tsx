import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { PageProps } from "./dashboard.js";
import { CodeBlock, CopyField, Segmented } from "./parts.js";
import { Publications } from "./publications.js";

type Api = "router" | "models";

export function ConnectPage({
  data,
  client,
  act,
  initialModel,
  initialApi = "router",
}: PageProps & { initialModel?: string | undefined; initialApi?: Api | undefined }) {
  const { t } = useTranslation();
  const publication = data.engine?.kind === "ignis" ? data.publication : undefined;
  const [api, setApi] = useState<Api>(initialApi);
  // Both stay mounted: a key shows only once, so switching APIs must not lose it.
  const router = !publication || api === "router";
  const choices = publication && [
    { id: "router" as const, live: data.online, address: `127.0.0.1:${data.port}` },
    {
      id: "models" as const,
      live: data.online && publication.listening,
      address: `${publication.host}:${publication.port}`,
    },
  ];
  return (
    <div className="mesh-stack">
      {choices && (
        <fieldset className="mesh-choices">
          <legend className="mesh-visually-hidden">{t("ui.connect.api")}</legend>
          {choices.map(({ id, live, address }) => (
            <button key={id} type="button" aria-pressed={api === id} onClick={() => setApi(id)}>
              <strong>{t(`ui.connect.apis.${id}.title`)}</strong>
              <span>{t(`ui.connect.apis.${id}.body`)}</span>
              <span className="mesh-status">
                <span className={live ? "mesh-dot is-live" : "mesh-dot"} />
                <code>{address}</code>
              </span>
            </button>
          ))}
        </fieldset>
      )}
      <div hidden={!router}>
        <RouterApi data={data} client={client} act={act} />
      </div>
      {publication && (
        <div hidden={router}>
          <Publications
            data={data}
            client={client}
            act={act}
            initialModel={initialModel}
            publication={publication}
          />
        </div>
      )}
    </div>
  );
}

/** The OpenMesh router: one local key, the virtual models, and settings for each client. */
function RouterApi({ data, client, act }: PageProps) {
  const { t } = useTranslation();
  const [key, setKey] = useState("");
  const [selected, setSelected] = useState("openai");
  const base = `http://127.0.0.1:${data.port}`;
  const token = key || "<OPENMESH_LOCAL_KEY>";
  const messages = [{ role: "user", content: t("ui.connect.samplePrompt") }];
  const curlBody = JSON.stringify({ model: "mesh-go", messages }).replaceAll("'", "'\\''");
  const snippets: Record<string, string> = {
    openai: `from openai import OpenAI\n\nclient = OpenAI(base_url="${base}/v1", api_key="${token}")\nclient.chat.completions.create(model="mesh-go", messages=${JSON.stringify(messages)})`,
    anthropic: `from anthropic import Anthropic\n\nclient = Anthropic(base_url="${base}", auth_token="${token}")\nclient.messages.create(model="mesh-pro", max_tokens=256, messages=${JSON.stringify(messages)})`,
    claude:
      "export ANTHROPIC_BASE_URL=" +
      base +
      '\nexport ANTHROPIC_AUTH_TOKEN="' +
      token +
      '"\nexport ANTHROPIC_MODEL=mesh-pro\nexport ANTHROPIC_DEFAULT_HAIKU_MODEL=mesh-go\nclaude',
    cursor: t("ui.connect.cursorConfig", { url: `${base}/v1`, key: token, model: "mesh-go" }),
    editorContinue:
      "models:\n  - name: Mesh Go\n    provider: openai\n    model: mesh-go\n    apiBase: " +
      base +
      "/v1\n    apiKey: " +
      token,
    curl: `curl ${base}/v1/chat/completions -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '${curlBody}'`,
  };
  return (
    <ol className="mesh-panel mesh-steps">
      <li>
        <h2>{t("ui.connect.stepAddress")}</h2>
        <div className="mesh-fields">
          <CopyField label={t("ui.connect.openaiUrl")} value={`${base}/v1`} />
          <CopyField label={t("ui.connect.anthropicUrl")} value={base} />
        </div>
      </li>
      <li>
        <h2>{t("ui.connect.stepKey")}</h2>
        {key ? (
          <div className="mesh-key">
            <CopyField label={t("ui.connect.keyOnce")} value={key} />
            <button type="button" onClick={() => setKey("")}>
              {t("ui.action.dismiss")}
            </button>
          </div>
        ) : (
          <>
            <p>{t(`ui.connect.${data.hasLocalKey ? "keyActive" : "keyNone"}`)}</p>
            <div className="mesh-actions">
              <button
                type="button"
                className={data.hasLocalKey ? undefined : "mesh-primary"}
                onClick={() =>
                  void act(async () => {
                    const result = await client.run("generate_local_key", undefined);
                    setKey(result.key);
                  })
                }
              >
                {t("ui.action.generate")}
              </button>
              {data.hasLocalKey && (
                <button
                  type="button"
                  className="mesh-danger"
                  onClick={() => void act(() => client.run("revoke_local_key", undefined))}
                >
                  {t("ui.action.revoke")}
                </button>
              )}
            </div>
          </>
        )}
      </li>
      <li>
        <h2>{t("ui.connect.stepApp")}</h2>
        <Segmented
          label={t("ui.connect.client")}
          value={selected}
          onChange={setSelected}
          options={Object.keys(snippets).map((name) => ({ id: name, label: t(`ui.connect.${name}`) }))}
        />
        <CodeBlock code={snippets[selected] ?? ""} title={t(`ui.connect.${selected}`)} />
      </li>
    </ol>
  );
}
