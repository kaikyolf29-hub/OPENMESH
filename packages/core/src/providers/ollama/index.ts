import type { Credential } from "../../contracts/index.js";
import {
  OpenAICompatibleAdapter,
  type OpenAICompatibleOptions,
  providerEndpoint,
} from "../openai-compatible/index.js";
import { asRecord } from "../openai-compatible/wire.js";

// https://docs.ollama.com/api/openai-compatibility
export class OllamaAdapter extends OpenAICompatibleAdapter {
  constructor(options: Pick<OpenAICompatibleOptions, "fetch"> = {}) {
    super({ ...options, id: "ollama", tier: "local", baseUrl: "http://127.0.0.1:11434/v1" });
  }

  override readQuota = (): undefined => undefined;

  protected override async baseUrl(credential: Credential): Promise<string> {
    const url = providerEndpoint(await super.baseUrl(credential), "");
    if (!url.pathname.endsWith("/v1")) url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1`;
    return url.href;
  }

  async health(credential: Credential, signal?: AbortSignal) {
    try {
      const url = providerEndpoint(await this.baseUrl(credential), "");
      url.pathname = `${url.pathname.slice(0, -3)}/api/version`;
      const timeout = AbortSignal.timeout(3000);
      const response = await this.request(
        credential,
        url,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      );
      const payload = asRecord(await response.json());
      return typeof payload?.version === "string"
        ? { ok: true }
        : { ok: false, detail: "ollama_invalid_version" };
    } catch {
      return { ok: false, detail: "ollama_unreachable" };
    }
  }
}
