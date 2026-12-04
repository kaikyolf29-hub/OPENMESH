import { generateKeyPairSync } from "node:crypto";
import {
  type Credential,
  classifyCommonError,
  configSchema,
  type NormalizedChatRequest,
  type NormalizedChunk,
  type OpenMeshConfig,
  type OpenMeshConfigInput,
  type ProviderAdapter,
  ProviderHttpError,
  Router,
  type RouterEvent,
} from "@openmesh/core";
import { createPro, type Pro, type ProOptions } from "../src/index.js";
import { signLicenseToken } from "../src/license-token.js";

/** One scripted call: chunks (optionally breaking at `failAfter`) or an HTTP failure. */
export type Step = { fail: number } | { chunks: NormalizedChunk[]; failAfter?: number };

export interface MockAdapter extends ProviderAdapter {
  calls: NormalizedChatRequest[];
}

export function textChunks(
  text: string,
  usage = { inputTokens: 1000, outputTokens: 500 },
): NormalizedChunk[] {
  return [
    { type: "text", text },
    { type: "usage", usage },
    { type: "done", finishReason: "stop" },
  ];
}

/** Adapter scripted per model; the last step repeats. `usage` chunks honour `maxTokens`. */
export function mockAdapter(id: string, scripts: Record<string, Step[]>): MockAdapter {
  const cursor = new Map<string, number>();
  const calls: NormalizedChatRequest[] = [];
  return {
    id,
    kind: "text",
    tier: "free",
    calls,
    listModels: async () => Object.keys(scripts).map((m) => ({ id: m, provider: id })),
    async *chat(req: NormalizedChatRequest) {
      calls.push(structuredClone(req));
      const steps = scripts[req.model] ?? [{ fail: 404 }];
      const i = cursor.get(req.model) ?? 0;
      cursor.set(req.model, i + 1);
      const step = steps[Math.min(i, steps.length - 1)] as Step;
      if ("fail" in step) throw new ProviderHttpError(step.fail, "");
      for (const [n, chunk] of step.chunks.entries()) {
        if (n === step.failAfter) throw new ProviderHttpError(502, "connection dropped");
        await Promise.resolve();
        if (chunk.type === "usage" && req.maxTokens !== undefined)
          yield {
            ...chunk,
            usage: { ...chunk.usage, outputTokens: Math.min(chunk.usage.outputTokens, req.maxTokens) },
          };
        else yield chunk;
      }
    },
    classifyError: (err) => classifyCommonError(err),
  };
}

export const makeConfig = (input: OpenMeshConfigInput): OpenMeshConfig => configSchema.parse(input);

export function credentialsOf(config: OpenMeshConfig): Map<string, Credential> {
  return new Map(config.credentials.map((c) => [c.id, { id: c.id, provider: c.provider, tier: c.tier }]));
}

export async function collect(iter: AsyncIterable<RouterEvent>): Promise<RouterEvent[]> {
  const out: RouterEvent[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

export const DEVICE = "device-test-1";
export const keys = generateKeyPairSync("ed25519");
export const PUBLIC_PEM = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

export function tokenFor(
  over: Partial<Parameters<typeof signLicenseToken>[0]> = {},
  key = keys.privateKey,
): string {
  return signLicenseToken(
    { iss: "openmesh", sub: "lic_test", plan: "pro", dev: DEVICE, act: 1, iat: 1, ...over },
    key,
  );
}

/** A license server that answers every activation and refresh with `token()`. */
export const licenseServer =
  (token: () => string = () => tokenFor()): typeof fetch =>
  async () =>
    Response.json({ token: token() });

/** Pro with an active license, a router wired to its hooks, and the events it published. */
export async function activePro(
  config: OpenMeshConfig,
  adapters: ProviderAdapter[],
  extra: Partial<ProOptions> = {},
): Promise<{ pro: Pro; router: Router; events: unknown[] }> {
  const pro = await createPro({
    dbPath: ":memory:",
    license: { publicKey: PUBLIC_PEM, serverUrl: "https://license.test", fingerprint: () => DEVICE },
    fetcher: licenseServer(),
    ...extra,
  });
  await pro.license.activate("OM-TEST");
  const router = new Router({
    config,
    adapters: new Map(adapters.map((a) => [a.id, a])),
    credentials: credentialsOf(config),
    hooks: pro.hooks,
    sameCandidateRetries: 0,
    backoff: { baseMs: 1, maxMs: 1 },
  });
  const events: unknown[] = [];
  pro.attach?.({ router, config, publish: (e) => events.push(e) });
  return { pro, router, events };
}
