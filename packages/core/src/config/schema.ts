import { LOCALES, t } from "@openmesh/i18n";
import { z } from "zod";
import { EFFORTS, INTENTS, VIRTUAL_MODEL_IDS } from "../contracts/index.js";
import { canonicalVirtualModelId, LEGACY_VIRTUAL_MODEL_IDS } from "../virtual-models/index.js";

/** Default local port. Next to Ignis (11470) on purpose, so both are easy to remember. */
export const DEFAULT_PORT = 11471;

const idPattern = /^[a-z0-9][a-z0-9._-]*$/;

export const credentialSchema = z.object({
  /** Stable id used by routing candidates, e.g. `groq-main`. */
  id: z.string().regex(idPattern),
  /** Adapter id: `openai-compatible`, `groq`, `anthropic`, `ignis`... */
  provider: z.string().min(1),
  tier: z.enum(["free", "paid", "local"]),
  /** Custom endpoint (any OpenAI-compatible API, Ignis on another port...). */
  baseUrl: z.url().optional(),
  /** Name of the environment variable holding the API key. The key itself never goes in this file. */
  apiKeyEnv: z
    .string()
    .regex(/^[A-Z_][A-Z0-9_]*$/)
    .optional(),
  label: z.string().optional(),
  /**
   * Overrides the preset's data policy for this credential, e.g. for a custom endpoint or an
   * account where training was switched off (docs/INSPECTOR_API.md).
   */
  dataPolicy: z
    .object({
      training: z.enum(["yes", "no", "depends"]),
      prototypeOnly: z.boolean().default(false),
      termsUrl: z.url({ protocol: /^https$/ }),
    })
    .optional(),
});

export const candidateSchema = z.object({
  /** Credential id from `credentials`. */
  credential: z.string(),
  /** Real model id at that provider. */
  model: z.string().min(1),
  /** Restrict this candidate to some intents. Empty/absent = any intent. */
  intents: z.array(z.enum(INTENTS)).optional(),
  /** Restrict this candidate to some effort levels. Empty/absent = any effort. */
  efforts: z.array(z.enum(EFFORTS)).optional(),
  enabled: z.boolean().default(true),
});

export const profileSchema = z.object({
  defaultEffort: z.enum(EFFORTS).default("balanced"),
  /**
   * auto: router picks by intent/effort/health. priority: strict list order.
   * direct: always `lockedModel` (no automatic routing).
   */
  mode: z.enum(["auto", "priority", "direct"]).default("auto"),
  lockedModel: z.object({ credential: z.string(), model: z.string().min(1) }).optional(),
  /** Ordered list: earlier = preferred. */
  candidates: z.array(candidateSchema).default([]),
});

const profilesShape = Object.fromEntries(
  VIRTUAL_MODEL_IDS.map((id) => [id, profileSchema.optional()]),
) as Record<(typeof VIRTUAL_MODEL_IDS)[number], z.ZodOptional<typeof profileSchema>>;

export const configSchema = z
  .object({
    $schema: z.string().optional(),
    locale: z.enum(LOCALES).default("en"),
    server: z
      .object({
        host: z.string().default("127.0.0.1"),
        port: z.number().int().min(0).max(65535).default(DEFAULT_PORT),
        /** Env var with the key clients must send. Absent = no auth (local only). */
        apiKeyEnv: z
          .string()
          .regex(/^[A-Z_][A-Z0-9_]*$/)
          .optional(),
        /** Also list `mesh-go:deep`-style ids in /v1/models for clients that only pick a model. */
        exposeEffortVariants: z.boolean().default(false),
        /** Send X-OpenMesh-Provider / X-OpenMesh-Model headers with the real model used. */
        exposeRealModelHeaders: z.boolean().default(true),
        /**
         * Other model names clients may send, mapped to a virtual model (optionally `:effort`).
         * `*` matches anything; the first matching entry wins. The defaults let Claude Code work
         * with its built-in model names: Haiku-class background calls go to the free line, the rest
         * to the paid one. Clients can always send the virtual id directly.
         */
        modelAliases: z
          .record(z.string().min(1), z.string())
          .default({ "claude-*haiku*": "mesh-go", "claude-*": "mesh-pro" }),
      })
      .prefault({}),
    /** `noTraining`: route only to providers that do not train on what is sent (local ones included). */
    privacy: z.object({ noTraining: z.boolean().default(false) }).prefault({}),
    credentials: z.array(credentialSchema).default([]),
    profiles: z.object(profilesShape).prefault({}),
    logging: z
      .object({
        level: z.enum(["debug", "info", "warn", "error"]).default("info"),
        format: z.enum(["pretty", "json"]).default("pretty"),
      })
      .prefault({}),
  })
  .superRefine((cfg, ctx) => {
    for (const [alias, target] of Object.entries(cfg.server.modelAliases)) {
      const [base, suffix, ...rest] = target.split(":");
      const ok =
        rest.length === 0 &&
        (VIRTUAL_MODEL_IDS as readonly string[]).includes(base ?? "") &&
        (suffix === undefined || (EFFORTS as readonly string[]).includes(suffix));
      if (!ok) {
        ctx.addIssue({
          code: "custom",
          path: ["server", "modelAliases", alias],
          message: t("config.invalidAliasTarget", { models: VIRTUAL_MODEL_IDS.join(", ") }),
        });
      }
    }
    const ids = new Set<string>();
    cfg.credentials.forEach((c, i) => {
      if (ids.has(c.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["credentials", i, "id"],
          message: t("config.duplicateCredential", { id: c.id }),
        });
      }
      ids.add(c.id);
    });
    for (const vm of VIRTUAL_MODEL_IDS) {
      const profile = cfg.profiles[vm];
      if (!profile) continue;
      profile.candidates.forEach((cand, i) => {
        if (!ids.has(cand.credential)) {
          ctx.addIssue({
            code: "custom",
            path: ["profiles", vm, "candidates", i, "credential"],
            message: t("config.unknownCredential", { id: cand.credential }),
          });
        }
      });
      if (profile.mode === "direct" && !profile.lockedModel) {
        ctx.addIssue({
          code: "custom",
          path: ["profiles", vm, "lockedModel"],
          message: t("config.lockedModelRequired"),
        });
      }
      if (profile.lockedModel && !ids.has(profile.lockedModel.credential)) {
        ctx.addIssue({
          code: "custom",
          path: ["profiles", vm, "lockedModel", "credential"],
          message: t("config.unknownCredential", { id: profile.lockedModel.credential }),
        });
      }
    }
  });

export type OpenMeshConfig = z.output<typeof configSchema>;
export type OpenMeshConfigInput = z.input<typeof configSchema>;
export type CredentialConfig = z.output<typeof credentialSchema>;
export type ProfileConfig = z.output<typeof profileSchema>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Renames legacy virtual model ids in a raw config (profile keys and alias targets), so configs
 * written before the rename keep working (docs/DECISIONS.md D19 and D23). When a profile exists
 * under both ids, the current id wins; between two old ids, the newer one (listed first) wins.
 * Anything that is not a legacy id is left as it is.
 */
export function migrateLegacyConfig(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const out: Record<string, unknown> = { ...raw };
  const profiles = raw.profiles;
  if (isRecord(profiles)) {
    const legacyOrder = Object.keys(LEGACY_VIRTUAL_MODEL_IDS);
    const renamed: Record<string, unknown> = {};
    const rank: Record<string, number> = {};
    for (const [key, value] of Object.entries(profiles)) {
      const id = canonicalVirtualModelId(key) ?? key;
      const keyRank = id === key ? -1 : legacyOrder.indexOf(key);
      if (Object.hasOwn(rank, id) && (rank[id] ?? -1) <= keyRank) continue;
      rank[id] = keyRank;
      renamed[id] = value;
    }
    out.profiles = renamed;
  }
  const server = raw.server;
  if (isRecord(server) && isRecord(server.modelAliases)) {
    const aliases: Record<string, unknown> = {};
    for (const [pattern, target] of Object.entries(server.modelAliases)) {
      const [base = "", ...rest] = typeof target === "string" ? target.split(":") : [];
      const id = canonicalVirtualModelId(base);
      aliases[pattern] = id ? [id, ...rest].join(":") : target;
    }
    out.server = { ...server, modelAliases: aliases };
  }
  return out;
}
