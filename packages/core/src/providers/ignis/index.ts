import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  Credential,
  NormalizedChatRequest,
  NormalizedChunk,
  ProviderFailure,
  RealModel,
} from "../../contracts/index.js";
import {
  OpenAICompatibleAdapter,
  type OpenAICompatibleOptions,
  ProviderRequestError,
  providerEndpoint,
  readProviderErrorCode,
} from "../openai-compatible/index.js";
import { asRecord, tokenCount } from "../openai-compatible/wire.js";
import { documentFallbackText } from "../shared/content.js";

// b12271 has no prefixItems grammar. A fixed homogeneous numeric pair has an
// equivalent representation in its supported dialect. Leave other tuples intact.
export function ignisSchema(schema: unknown, depth = 0): unknown {
  const input = asRecord(schema);
  if (!input || depth > 48) return schema;
  if (
    input.type === "array" &&
    input.minItems === 2 &&
    input.maxItems === 2 &&
    input.items === false &&
    Array.isArray(input.prefixItems) &&
    input.prefixItems.length === 2 &&
    input.prefixItems.every((item) => {
      const spec = asRecord(item);
      return spec?.type === "number" && Object.keys(spec).length === 1;
    })
  ) {
    const { prefixItems: _, ...kept } = input;
    return { ...kept, items: { type: "number" } };
  }
  const out = { ...input };
  for (const name of ["properties", "$defs", "definitions"]) {
    const dict = asRecord(input[name]);
    if (dict)
      out[name] = Object.fromEntries(Object.entries(dict).map(([k, v]) => [k, ignisSchema(v, depth + 1)]));
  }
  for (const key of ["items", "additionalProperties"])
    if (asRecord(input[key])) out[key] = ignisSchema(input[key], depth + 1);
  return out;
}

export const IGNIS_DEFAULT_PORT = 11470;

export interface IgnisConfigLocation {
  platform?: NodeJS.Platform;
  home?: string;
  env?: Readonly<NodeJS.ProcessEnv>;
}

// https://github.com/kaikydev1-jpg/Ignis/blob/main/CONTRATO_VALKODE.md
export async function discoverIgnisPort(location: IgnisConfigLocation = {}): Promise<number> {
  const platform = location.platform ?? process.platform;
  const home = location.home ?? homedir();
  const env = location.env ?? process.env;
  const candidates: string[] = [];
  if (platform === "win32") {
    candidates.push(join(env.APPDATA || join(home, "AppData", "Roaming"), "ignis", "config.json"));
  }
  if (platform === "linux") {
    candidates.push(join(env.XDG_CONFIG_HOME || join(home, ".config"), "ignis", "config.json"));
    candidates.push(
      join(home, ".var", "app", "io.github.kaikydev1jpg.Ignis", "config", "ignis", "config.json"),
    );
  }
  for (const path of candidates) {
    try {
      const contents = await readFile(path, "utf8");
      const port = tokenCount(asRecord(JSON.parse(contents.replace(/^\uFEFF/, "")))?.porta);
      if (port !== undefined && port >= 1 && port <= 65_535) return port;
    } catch {
      // An absent or invalid config does not prevent using the default port.
    }
  }
  return IGNIS_DEFAULT_PORT;
}

export interface IgnisAdapterOptions extends Pick<OpenAICompatibleOptions, "fetch"> {
  configLocation?: IgnisConfigLocation;
}

const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const failureCodes = {
  ocupado: [409, "busy"],
  motor_sem_resposta: [502, "server"],
  ignis_pausado: [503, "unavailable"],
  sem_motor: [503, "unavailable"],
  sem_modelo: [503, "unavailable"],
  model_not_found: [404, "bad_request"],
  parado: [499, "cancelled"],
} as const;

function isIgnisFailureCode(code: unknown): code is keyof typeof failureCodes {
  return typeof code === "string" && Object.hasOwn(failureCodes, code);
}

function localCredential(credential: Credential): Credential {
  // The Ignis API is keyless. Never forward a configured cloud secret to the local engine.
  const { getSecret: _, ...local } = credential;
  return local;
}

function estimatePromptTokens(req: NormalizedChatRequest): number {
  // API v1 has no tokenizer route. Estimate text and tool framing before submitting
  // the prompt. The engine still handles model-specific tokenization and media.
  const estimate = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);
  let tokens = 3;
  for (const message of req.messages) {
    tokens += 4;
    if (typeof message.content === "string") tokens += estimate(message.content);
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part.type === "text") tokens += estimate(part.text);
      if (part.type === "document") tokens += estimate(documentFallbackText(part));
    }
    if (message.name) tokens += estimate(message.name);
    if (message.reasoning) tokens += estimate(message.reasoning);
    if (message.toolCalls?.length) tokens += estimate(JSON.stringify(message.toolCalls));
  }
  if (req.tools?.length) tokens += estimate(JSON.stringify(req.tools));
  return tokens;
}

export class IgnisAdapter extends OpenAICompatibleAdapter {
  constructor(private readonly ignis: IgnisAdapterOptions = {}) {
    super({ ...ignis, id: "ignis", tier: "local" });
  }

  override readQuota = (): undefined => undefined;

  protected override async baseUrl(credential: Credential): Promise<string> {
    const { baseUrl } = credential;
    const resolved = baseUrl ?? `http://127.0.0.1:${await discoverIgnisPort(this.ignis.configLocation)}`;
    const url = providerEndpoint(resolved, "");
    if (!localHosts.has(url.hostname)) {
      throw new ProviderRequestError({ kind: "bad_request", code: "ignis_requires_loopback" });
    }
    if (!url.pathname.endsWith("/v1")) url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1`;
    return url.href;
  }

  private async motorStatus(credential: Credential, path: string, signal?: AbortSignal) {
    const url = providerEndpoint(await this.baseUrl(credential), "");
    url.pathname = url.pathname.slice(0, -3) + path;
    const timeout = AbortSignal.timeout(3000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await this.request(localCredential(credential), url, requestSignal);
    return asRecord(await response.json());
  }

  async health(credential: Credential, signal?: AbortSignal) {
    try {
      const version = await this.motorStatus(credential, "/motor/versao", signal);
      return version?.api === 1 ? { ok: true } : { ok: false, detail: "ignis_incompatible_api" };
    } catch (err) {
      return { ok: false, detail: this.classifyError(err).code ?? "ignis_unreachable" };
    }
  }

  async readState(credential: Credential, signal?: AbortSignal) {
    return this.motorStatus(credential, "/motor/estado", signal);
  }

  protected override async responseFailure(response: Response): Promise<ProviderFailure> {
    const code = await readProviderErrorCode(response);
    const failure = this.httpFailure(response, code);
    if (!isIgnisFailureCode(code) || failureCodes[code][0] !== response.status) {
      return failure;
    }
    return {
      ...failure,
      kind: failureCodes[code][1],
      code,
    };
  }

  protected override mapModel(model: Record<string, unknown>): RealModel | undefined {
    const base = super.mapModel(model);
    if (!base) return;
    const ignis = asRecord(model.ignis);
    if (!ignis) return base;
    const type = ignis.tipo;
    if (ignis.embeddings === true || ["voz", "transcricao", "imagem"].some((item) => item === type)) return;
    const loaded = ignis.carregado === true;
    const loadedContext = loaded ? tokenCount(ignis.contexto_carregado) : undefined;
    const contextWindow = loadedContext || tokenCount(ignis.contexto_max);
    return {
      ...base,
      ...(typeof ignis.nome === "string" && { displayName: ignis.nome }),
      ...(contextWindow && { contextWindow }),
      meta: { ...ignis, loaded, ...(loadedContext && { loadedContext }) },
    };
  }

  override async listModels(credential: Credential, signal?: AbortSignal): Promise<RealModel[]> {
    const models = await super.listModels(localCredential(credential), signal);
    return models.sort((a, b) => Number(b.meta?.loaded === true) - Number(a.meta?.loaded === true));
  }

  private async preferredModel(models: RealModel[], credential: Credential, signal?: AbortSignal) {
    const [first] = models;
    if (!first || first.meta?.loaded === true || models.length === 1) return first;
    const configuration = await this.motorStatus(credential, "/motor/config", signal).catch(() => undefined);
    return models.find((model) => model.id === configuration?.modelo_padrao) ?? first;
  }

  /** Resolves the same preference order as Ignis: loaded model, configured default, first chat model. */
  async resolvePreferredModel(credential: Credential, signal?: AbortSignal): Promise<RealModel | undefined> {
    return this.preferredModel(await this.listModels(credential, signal), credential, signal);
  }

  protected override requestBody(req: NormalizedChatRequest) {
    const payload = super.requestBody(
      {
        ...req,
        ...(req.tools && {
          tools: req.tools.map((t) => ({
            ...t,
            parameters: ignisSchema(t.parameters) as Record<string, unknown>,
          })),
        }),
        ...(req.responseFormat?.type === "json_schema" && {
          responseFormat: { ...req.responseFormat, schema: ignisSchema(req.responseFormat.schema) },
        }),
      },
      { video: true },
    );
    const messages = payload.messages as Record<string, unknown>[];
    for (const [index, message] of req.messages.entries()) {
      const encoded = messages[index];
      if (encoded && message.reasoning !== undefined) encoded.reasoning_content = message.reasoning;
    }
    const { effort, ...providerPayload } = payload;
    if (req.reasoning === true)
      providerPayload.chat_template_kwargs = {
        ...asRecord(payload.chat_template_kwargs),
        enable_thinking: true,
      };
    else if (req.reasoning === false || req.effort === "instant" || effort === "instant") {
      providerPayload.chat_template_kwargs = {
        ...asRecord(payload.chat_template_kwargs),
        enable_thinking: false,
      };
    }
    // Ignis streams internally even for non-streamed clients. Ask the engine for its actual counts.
    return { ...providerPayload, stream_options: { include_usage: true } };
  }

  override async *chat(
    req: NormalizedChatRequest,
    credential: Credential,
    signal: AbortSignal,
  ): AsyncGenerator<NormalizedChunk> {
    const resolvedCredential = { ...localCredential(credential), baseUrl: await this.baseUrl(credential) };
    const models = await this.listModels(resolvedCredential, signal);
    const model =
      !req.model || req.model === "default"
        ? await this.preferredModel(models, resolvedCredential, signal)
        : models.find((entry) => entry.id === req.model);
    const context = tokenCount(model?.meta?.loadedContext);
    if (context && estimatePromptTokens(req) > context) {
      throw new ProviderRequestError({ kind: "bad_request", code: "context_length_exceeded" });
    }
    yield* super.chat(model ? { ...req, model: model.id } : req, resolvedCredential, signal);
  }
}
