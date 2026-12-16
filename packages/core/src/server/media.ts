import { randomUUID } from "node:crypto";
import { type MessageKey, type MessageParams, t } from "@openmesh/i18n";
import { z } from "zod";
import type {
  Credential,
  MediaJobRequest,
  MediaJobStatus,
  MediaProviderAdapter,
  ProviderFailure,
  RequestRecord,
  RouterHooks,
} from "../contracts/index.js";
import { canonicalVirtualModelId } from "../virtual-models/index.js";

const MEDIA_MODEL = "kanata-3.1";

export const mediaJobBodySchema = z.object({
  /** `kanata-3.1` or one of its aliases; the only line that makes media. */
  model: z.string().optional(),
  kind: z.enum(["video", "3d"]),
  /** Bill this configured provider account. When omitted use the first compatible account. */
  credential_id: z.string().min(1).max(128).optional(),
  prompt: z.string().min(1).max(4000),
  /** Provider parameters, passed as they are (duration, aspect_ratio, texture...). */
  params: z
    .record(z.string(), z.unknown())
    .refine(
      (p) =>
        !Object.keys(p).some((k) =>
          /^(?:model|url|endpoint|credential_id|provider_model|provider|base_?url|authorization|api_?key|prompt|image_url|webhook_url|__proto__|constructor)$/i.test(
            k,
          ),
        ),
    )
    .optional(),
  /** Reference image as an https or data URL. */
  inputs: z.array(z.string().max(10_000_000)).max(4).optional(),
  /** A specific model at the provider (a fal endpoint id) instead of the default for the kind. */
  provider_model: z
    .string()
    .max(200)
    .regex(/^[\w.-]+(\/[\w.-]+)*$/)
    .refine((id) => id.split("/").every((part) => part !== "." && part !== ".."))
    .optional(),
});

interface Job {
  id: string;
  createdAt: number;
  request: MediaJobRequest;
  credential: Credential;
  adapter: MediaProviderAdapter;
  externalId: string;
  status: MediaJobStatus;
  recorded: boolean;
}

export type MediaResult = { status: 200 | 202 | 400 | 402 | 404 | 502; body: unknown };

const error = (key: MessageKey, code: string, params: MessageParams = {}) => ({
  error: { message: t(key, params), type: "invalid_request_error", param: null, code },
});

/**
 * Kanata 3.1 media jobs (`POST /v1/media/jobs`, `GET /v1/media/jobs/{id}`): picks the first
 * credential whose adapter makes that kind of media, runs the spending cap first, then polls
 * the provider when the client asks for the job.
 */
export class MediaJobs {
  // shortcut: jobs live in memory and are lost on restart; persist them in media_jobs if users need history.
  private readonly jobs = new Map<string, Job>();
  private readonly now: () => number;

  constructor(
    private readonly options: {
      adapters: ReadonlyMap<string, MediaProviderAdapter>;
      credentials: readonly Credential[];
      hooks?: RouterHooks;
      now?: () => number;
    },
  ) {
    this.now = options.now ?? Date.now;
  }

  async providerModels(id: string, signal: AbortSignal) {
    const credential = this.options.credentials.find((entry) => entry.id === id);
    const adapter = credential && this.options.adapters.get(credential.provider);
    if (!credential || !adapter) return undefined;
    const models = await adapter.listModels(credential, signal);
    return models.map((model) => model.id);
  }

  async create(input: unknown): Promise<MediaResult> {
    const parsed = mediaJobBodySchema.safeParse(input);
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path.join(".") ?? "";
      return { status: 400, body: error("server.error.invalidBody", "invalid_body", { path }) };
    }
    const body = parsed.data;
    if (body.model !== undefined && canonicalVirtualModelId(body.model) !== MEDIA_MODEL) {
      return {
        status: 400,
        body: error("server.error.mediaModel", "model_not_media", { model: body.model }),
      };
    }
    const target = this.options.credentials
      .map((credential) => ({ credential, adapter: this.options.adapters.get(credential.provider) }))
      .find(
        ({ credential, adapter }) =>
          (!body.credential_id || credential.id === body.credential_id) &&
          adapter?.mediaKinds.includes(body.kind),
      );
    if (!target?.adapter)
      return { status: 400, body: error("server.error.mediaUnavailable", "no_media_provider") };
    const { credential, adapter } = target;
    const models = await adapter.listModels(credential);
    const model = body.provider_model ?? models.find((m) => m.intents?.includes(body.kind))?.id;
    if (!model) return { status: 400, body: error("server.error.mediaUnavailable", "no_media_provider") };
    const request: MediaJobRequest = {
      kind: body.kind,
      prompt: body.prompt,
      model,
      ...(body.params && { params: body.params }),
      ...(body.inputs && { inputs: body.inputs }),
    };
    const id = `mediajob_${randomUUID()}`;
    const createdAt = this.now();
    const decision = await this.options.hooks?.beforeAttempt?.({
      requestId: id,
      virtualModel: MEDIA_MODEL,
      effort: "balanced",
      intent: body.kind,
      candidate: { credentialId: credential.id, provider: credential.provider, model, tier: adapter.tier },
      request,
      attempt: 1,
    });
    if (decision && decision !== "proceed") {
      // There is no free media line to fall back to, so a downgrade is a refusal too.
      await this.record(
        {
          id,
          createdAt,
          request,
          credential,
          adapter,
          externalId: "",
          status: { state: "failed" },
          recorded: false,
        },
        "blocked",
      );
      const reason = "block" in decision ? decision.block : { reasonKey: "pro.budget.blocked" };
      return {
        status: 402,
        body: error(reason.reasonKey as MessageKey, "budget_blocked", reason.params ?? {}),
      };
    }
    try {
      const { externalId } = await adapter.createJob(request, credential);
      const job: Job = {
        id,
        createdAt,
        request,
        credential,
        adapter,
        externalId,
        status: { state: "queued" },
        recorded: false,
      };
      this.jobs.set(id, job);
      return { status: 202, body: this.view(job) };
    } catch (err) {
      const failure = adapter.classifyError(err);
      const job: Job = {
        id,
        createdAt,
        request,
        credential,
        adapter,
        externalId: "",
        status: { state: "failed", failure },
        recorded: false,
      };
      await this.record(job, "failed");
      return { status: 502, body: error("server.error.mediaFailed", failure.kind) };
    }
  }

  async get(id: string): Promise<MediaResult> {
    const job = this.jobs.get(id);
    if (!job) return { status: 404, body: error("server.error.mediaNotFound", "job_not_found") };
    if (job.status.state === "queued" || job.status.state === "running") {
      try {
        job.status = await job.adapter.pollJob(job.externalId, job.credential);
      } catch (err) {
        const failure = job.adapter.classifyError(err);
        // Transport failures and rate limits can clear. The provider cannot retry a rejected job.
        if (failure.kind === "bad_request" || failure.kind === "auth" || failure.kind === "no_credit")
          job.status = { state: "failed", failure };
      }
      if (job.status.state === "succeeded") await this.record(job, "ok");
      else if (job.status.state === "failed" || job.status.state === "cancelled")
        await this.record(job, "failed");
    }
    return { status: 200, body: this.view(job) };
  }

  private view(job: Job) {
    const { status } = job;
    return {
      id: job.id,
      object: "media.job",
      model: MEDIA_MODEL,
      kind: job.request.kind,
      provider_model: job.request.model,
      credential_id: job.credential.id,
      status: status.state,
      price_micros: status.costMicros ?? (job.adapter.estimateCostMicros(job.request) || null),
      created_at: Math.floor(job.createdAt / 1000),
      ...(status.progress !== undefined && { progress: status.progress }),
      ...(status.resultUrls && { result_urls: status.resultUrls }),
      ...(status.state === "failed" && {
        error: error("server.error.mediaFailed", status.failure?.kind ?? "server").error,
      }),
    };
  }

  /** History and the spending cap see each job once, when it ends. */
  private async record(job: Job, outcome: "ok" | "failed" | "blocked") {
    if (job.recorded) return;
    job.recorded = true;
    const failure: ProviderFailure | undefined = job.status.failure;
    const ok = outcome === "ok";
    const cost = job.status.costMicros ?? (job.adapter.estimateCostMicros(job.request) || undefined);
    const record: RequestRecord = {
      requestId: job.id,
      createdAt: job.createdAt,
      client: "api",
      virtualModel: MEDIA_MODEL,
      effort: "balanced",
      intent: job.request.kind,
      status: outcome,
      finalProvider: job.credential.provider,
      finalModel: job.request.model,
      attempts:
        outcome === "blocked"
          ? []
          : [
              {
                seq: 1,
                provider: job.credential.provider,
                model: job.request.model,
                outcome: ok ? "ok" : (failure?.kind ?? "server"),
                latencyMs: this.now() - job.createdAt,
                // A finished job is billed at the adapter's estimate (the provider reports no usage).
                ...(ok &&
                  cost !== undefined && {
                    costMicros: cost,
                  }),
                reachedProvider: job.externalId !== "",
              },
            ],
      latencyMs: this.now() - job.createdAt,
      ...(outcome === "blocked" && { budgetAction: "blocked" as const }),
    };
    await this.options.hooks?.afterRequest?.(record);
  }
}
