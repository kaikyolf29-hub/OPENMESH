import type {
  Credential,
  MediaJobRequest,
  MediaJobStatus,
  MediaKind,
  MediaProviderAdapter,
  ProviderFailure,
  RealModel,
} from "../../contracts/index.js";
import { type FetchLike, ProviderHttpError } from "../shared/http.js";

import { FAL_STUDIO_MODELS } from "./models.js";

// fal.ai queue API, one aggregator for video and 3D (Kanata 3.1):
// https://fal.ai/docs/documentation/model-apis/inference/queue.md (checked 2026-12-04)

export const FAL_QUEUE_URL = "https://queue.fal.run";

/** Default model per media kind; any fal endpoint id works as `model`. */
export const FAL_DEFAULT_MODELS: Partial<Record<MediaKind, string>> = {
  // $0.07/s, $0.14/s with audio: https://fal.ai/models/fal-ai/kling-video/v2.6/pro/text-to-video
  video: FAL_STUDIO_MODELS[0].id,
  // $0.10 to $0.55 per model with options: https://fal.ai/models/tripo3d/h3.1/text-to-3d
  "3d": FAL_STUDIO_MODELS[1].id,
};

/** Seconds a video job asks for (`duration`, default 10, the longest Kling clip, so the cap never under-reserves). */
export function requestedVideoSeconds(req: MediaJobRequest): number {
  const seconds = Number(req.params?.duration ?? 10);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 10;
}

/** Output fields that are previews, not the result. */
const PREVIEW_FIELDS = new Set(["thumbnail", "rendered_image"]);

/** Every result file URL in a fal output (`video.url`, `model_glb.url`, `model_urls.*.url`...). */
export function falResultUrls(output: unknown): string[] {
  const urls = new Set<string>();
  const walk = (value: unknown, key?: string) => {
    if (!value || typeof value !== "object" || (key && PREVIEW_FIELDS.has(key))) return;
    for (const [field, inner] of Object.entries(value)) {
      if (field === "url" && typeof inner === "string" && inner.startsWith("https://")) urls.add(inner);
      else walk(inner, field);
    }
  };
  walk(output);
  return [...urls];
}

/** fal queue URLs are only ever ours to call: anything else in a job id is refused. */
function queueUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.origin !== FAL_QUEUE_URL ||
    !url.pathname.endsWith("/status")
  )
    throw new Error("Invalid fal job id");
  return url;
}

export class FalAdapter implements MediaProviderAdapter {
  readonly id = "fal";
  readonly kind = "media";
  readonly tier = "paid";
  readonly mediaKinds: readonly MediaKind[] = ["video", "3d"];
  // The default models take a plain-language prompt as it is.
  readonly understandsNaturalLanguage = true;
  private readonly fetch: FetchLike;

  constructor(options: { fetch?: FetchLike } = {}) {
    this.fetch = options.fetch ?? fetch;
  }

  async listModels(): Promise<RealModel[]> {
    return Object.entries(FAL_DEFAULT_MODELS).map(([kind, id]) => ({
      id,
      provider: this.id,
      intents: [kind as MediaKind],
    }));
  }

  private async call(url: string, cred: Credential, init: RequestInit = {}, signal?: AbortSignal) {
    const key = await cred.getSecret?.();
    const response = await this.fetch(url, {
      ...init,
      redirect: "error",
      headers: { ...(key && { authorization: `Key ${key}` }), "content-type": "application/json" },
      ...(signal && { signal }),
    });
    if (!response.ok && response.status !== 202) {
      const body = (await response.text().catch(() => "")).slice(0, 500);
      throw new ProviderHttpError(response.status, body, response.headers);
    }
    return (await response.json()) as Record<string, unknown>;
  }

  /** The job id is the queue's `status_url`: subpath models need that exact URL. */
  async createJob(req: MediaJobRequest, cred: Credential, signal?: AbortSignal) {
    const input: Record<string, unknown> = { prompt: req.prompt, ...req.params };
    if (req.inputs?.[0]) input.image_url = req.inputs[0];
    const base = (cred.baseUrl ?? FAL_QUEUE_URL).replace(/\/$/, "");
    const data = await this.call(
      `${base}/${req.model}`,
      cred,
      { method: "POST", body: JSON.stringify(input) },
      signal,
    );
    if (typeof data.status_url !== "string") throw new ProviderHttpError(502, "missing status_url");
    return { externalId: queueUrl(data.status_url).href };
  }

  async pollJob(externalId: string, cred: Credential, signal?: AbortSignal): Promise<MediaJobStatus> {
    const status = queueUrl(externalId);
    const data = await this.call(status.href, cred, {}, signal);
    if (data.status === "IN_QUEUE") return { state: "queued" };
    if (data.status === "IN_PROGRESS") return { state: "running" };
    // A failed or cancelled request is COMPLETED too, with `error` set.
    if (data.status !== "COMPLETED" || data.error)
      return {
        state: "failed",
        failure: { kind: "server", ...(typeof data.error === "string" && { code: "fal_error" }) },
      };
    const result = await this.call(status.href.replace(/\/status$/, ""), cred, {}, signal);
    const resultUrls = falResultUrls(result);
    return resultUrls.length
      ? { state: "succeeded", resultUrls }
      : { state: "failed", failure: { kind: "server" } };
  }

  /** Upper bound of the default models (same numbers as the Pro price book). Others count as 0. */
  estimateCostMicros(req: MediaJobRequest): number {
    if (req.model === FAL_DEFAULT_MODELS.video) return 140_000 * requestedVideoSeconds(req);
    if (req.model === FAL_DEFAULT_MODELS["3d"]) return 550_000;
    return 0;
  }

  classifyError(err: unknown): ProviderFailure {
    if (err instanceof ProviderHttpError) {
      const status = err.status;
      if (status === 401 || status === 403) return { kind: "auth", httpStatus: status };
      if (status === 402) return { kind: "no_credit", httpStatus: status };
      if (status === 429) return { kind: "rate_limit", httpStatus: status };
      if (status === 400 || status === 404 || status === 422)
        return { kind: "bad_request", httpStatus: status };
      return { kind: "server", httpStatus: status };
    }
    if (err instanceof DOMException && err.name === "AbortError") return { kind: "cancelled" };
    return { kind: "unavailable" };
  }
}
