import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { CapacityError, DeviceQueue } from "./device-queue.js";

const reference = z
  .string()
  .max(8_000_000)
  .regex(/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/)
  .refine((value) => {
    const bytes = Buffer.from(value.slice(value.indexOf(",") + 1), "base64");
    return value.startsWith("data:image/png;")
      ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      : bytes.subarray(0, 3).toString("hex") === "ffd8ff";
  });
export const directJob = z
  .strictObject({
    model: z.string().min(1),
    kind: z.enum(["image", "video", "3d"]),
    prompt: z.string().trim().min(1).max(4000).optional(),
    inputs: z.array(reference).max(1).optional(),
  })
  .refine((v) => !!v.prompt || v.inputs?.length === 1);
export type DirectJob = z.infer<typeof directJob>;
export interface MediaExecutor {
  id: string;
  name: string;
  kind: DirectJob["kind"];
  external: boolean;
  device: string;
  memoryMiB: number;
  requiresImage?: boolean;
  resolution?: 512 | 1024 | 1536;
  unavailableReason?: string;
  available?(): Promise<boolean>;
  run(input: DirectJob, signal: AbortSignal): Promise<Uint8Array>;
}
export const formats = { image: "image/png", video: "video/mp4", "3d": "model/gltf-binary" } as const;
const maxBytes = 64 * 1024 * 1024;
export async function readArtifact(response: Response, limit = maxBytes) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw Error("bad_output");
  }
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw Error("bad_output");
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

function valid(kind: DirectJob["kind"], b: Buffer) {
  if (b.length < 20 || b.length > maxBytes) return false;
  if (kind === "image") return b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  if (kind === "video") return b.toString("ascii", 4, 8) === "ftyp";
  if (
    b.toString("ascii", 0, 4) !== "glTF" ||
    b.readUInt32LE(4) !== 2 ||
    b.readUInt32LE(8) !== b.length ||
    b.toString("ascii", 16, 20) !== "JSON"
  )
    return false;
  const end = 20 + b.readUInt32LE(12);
  if (end > b.length || end % 4) return false;
  const json = JSON.parse(b.toString("utf8", 20, end));
  if (
    json.asset?.version !== "2.0" ||
    [...(json.images ?? []), ...(json.buffers ?? [])].some((r) => "uri" in r)
  )
    return false;
  if (end === b.length) return !json.buffers?.length;
  if (end + 8 > b.length || b.readUInt32LE(end + 4) !== 0x004e4942 || json.buffers?.length !== 1)
    return false;
  const size = b.readUInt32LE(end),
    bytes = json.buffers[0].byteLength;
  if (
    size % 4 ||
    end + 8 + size !== b.length ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > size ||
    size - bytes > 3
  )
    return false;
  return (json.bufferViews ?? []).every((v: { buffer: number; byteOffset?: number; byteLength: number }) => {
    const start = v.byteOffset ?? 0;
    return (
      v.buffer === 0 &&
      Number.isSafeInteger(start) &&
      start >= 0 &&
      Number.isSafeInteger(v.byteLength) &&
      v.byteLength > 0 &&
      start + v.byteLength <= bytes
    );
  });
}
export class IdempotencyConflict extends Error {}
interface Job {
  token?: string;
  payload?: string;
  stage?: string;
  id: string;
  owner: string;
  model: string;
  kind: DirectJob["kind"];
  status: "queued" | "running" | "succeeded" | "cancelled" | "failed";
  created: number;
  began?: number;
  ended?: number;
  output?: Buffer;
  error?: string;
  stop: AbortController;
}

/** Access always requires a live grant for the original model and the original key. */
export class PublicationJobs {
  private jobs = new Map<string, Job>();
  private queues = new Map<string, DeviceQueue>();
  constructor(
    private readonly limits: Record<string, { slots?: number; depth?: number; memoryMiB?: number }> = {},
  ) {}
  device(name: string) {
    let queue = this.queues.get(name);
    if (!queue) {
      const limit = this.limits[name];
      queue = new DeviceQueue(limit?.slots, limit?.depth, limit?.memoryMiB);
      this.queues.set(name, queue);
    }
    return queue;
  }
  status() {
    return Object.fromEntries([...this.queues].map(([k, q]) => [k, q.status]));
  }
  private clean() {
    for (const job of this.jobs.values())
      if (job.ended && Date.now() - job.ended > 3600_000) this.jobs.delete(job.id);
  }
  recall(owner: string, input: DirectJob, key?: string) {
    if (!key) return;
    this.clean();
    const token = createHash("sha256").update(key).digest("hex");
    const job = [...this.jobs.values()].find((j) => j.owner === owner && j.token === token);
    if (!job) return;
    if (job.payload !== createHash("sha256").update(JSON.stringify(input)).digest("hex"))
      throw new IdempotencyConflict();
    return this.view(job);
  }
  create(owner: string, executor: MediaExecutor, input: DirectJob, key?: string) {
    const previous = this.recall(owner, input, key);
    if (previous) return previous;
    this.clean();
    if (this.jobs.size >= 256) throw new CapacityError("queue_full");
    const job: Job = {
      id: `mediajob_${randomUUID()}`,
      owner,
      ...(key && {
        token: createHash("sha256").update(key).digest("hex"),
        payload: createHash("sha256").update(JSON.stringify(input)).digest("hex"),
      }),
      model: input.model,
      kind: input.kind,
      status: "queued",
      created: Date.now(),
      stop: new AbortController(),
    };
    const queue = this.device(executor.device);
    queue.check(executor.memoryMiB);
    this.jobs.set(job.id, job);
    void this.execute(queue, job, executor, input);
    return this.view(job);
  }
  private async execute(queue: DeviceQueue, job: Job, executor: MediaExecutor, input: DirectJob) {
    const signal = AbortSignal.any([job.stop.signal, AbortSignal.timeout(30 * 60 * 1000)]);
    let release: (() => void) | undefined;
    try {
      release = await queue.acquire(signal, executor.memoryMiB);
      signal.throwIfAborted();
      job.status = "running";
      job.began = Date.now();
      job.stage = "generating";
      const data = Buffer.from(await executor.run(input, signal));
      signal.throwIfAborted();
      job.stage = "validating";
      if (!valid(job.kind, data)) throw Error("invalid_output");
      const used = [...this.jobs.values()].reduce((n, j) => n + (j.output?.length ?? 0), 0);
      if (used + data.length > 256 * 1024 * 1024) throw new CapacityError("memory_limit");
      job.output = data;
      job.status = "succeeded";
    } catch (e) {
      if (job.stop.signal.aborted) job.status = "cancelled";
      else {
        job.status = "failed";
        job.error =
          e instanceof CapacityError
            ? e.message
            : signal.aborted
              ? "executor_timeout"
              : e instanceof Error && ["invalid_output", "bad_output"].includes(e.message)
                ? "invalid_output"
                : "executor_failed";
      }
    } finally {
      job.ended = Date.now();
      release?.();
    }
  }
  find(id: string, owner: string, authorized: (model: string) => boolean) {
    this.clean();
    const job = this.jobs.get(id);
    return job?.owner === owner && authorized(job.model) ? job : undefined;
  }
  view(job: Job) {
    return {
      id: job.id,
      object: "media.job",
      model: job.model,
      kind: job.kind,
      status: job.status,
      stage: job.status === "running" ? job.stage : job.status,
      created_at: Math.floor(job.created / 1000),
      duration_ms: job.began && job.ended ? job.ended - job.began : null,
      ...(job.error && { error: { code: job.error } }),
      ...(job.output && {
        download_url: `/v1/media/jobs/${job.id}/result`,
        content_type: formats[job.kind],
      }),
    };
  }
  cancel(job: Job) {
    if (!job.ended) {
      job.stop.abort();
      job.status = "cancelled";
    }
    return this.view(job);
  }
  remove(owner?: string) {
    for (const job of this.jobs.values())
      if (!owner || job.owner === owner) {
        this.cancel(job);
        this.jobs.delete(job.id);
      }
  }
}
