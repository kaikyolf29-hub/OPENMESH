import type { OpenMeshConfig, ProfileConfig } from "../config/index.js";
import type { Candidate, Effort, Intent, VirtualModelId } from "../contracts/index.js";
import { allowedWithoutTraining, dataPolicyFor } from "../providers/catalog.js";

/** A candidate plus routing metadata. */
export interface PlannedCandidate extends Candidate {
  /** Appended as the offline emergency fallback (docs/SPEC.md section 3: Ignis for any text line). */
  offlineFallback?: boolean;
}

export interface CandidateContext {
  virtualModel: VirtualModelId;
  effort: Effort;
  intent: Intent;
}

const FREE_LINE_MODEL: VirtualModelId = "mesh-go";

function tierOf(config: OpenMeshConfig, credentialId: string): Candidate["tier"] | undefined {
  return config.credentials.find((c) => c.id === credentialId)?.tier;
}

function toCandidate(
  config: OpenMeshConfig,
  credential: string,
  model: string,
): PlannedCandidate | undefined {
  const cred = config.credentials.find((c) => c.id === credential);
  if (!cred) return undefined;
  // privacy.noTraining: providers that train (or might) never enter the plan.
  if (
    config.privacy.noTraining &&
    !allowedWithoutTraining(cred.tier, dataPolicyFor(cred.provider, cred.dataPolicy))
  )
    return undefined;
  return { credentialId: cred.id, provider: cred.provider, model, tier: cred.tier };
}

/**
 * Builds the ordered candidate list for one request from the routing profile
 * (docs/SPEC.md section 5, step 3). Health filtering (circuit, quota) happens in the router.
 *
 * - direct: only the locked model, no fallback.
 * - priority: profile order, filtered by intent and effort.
 * - auto: like priority, but candidates that name the intent explicitly come first.
 * Filters relax when nothing matches: first the intent filter, then the effort filter.
 * Local (Ignis) candidates from the free line are appended as the offline fallback.
 * With `privacy.noTraining`, only local providers and those whose policy is `training: "no"` stay.
 */
export function buildCandidates(config: OpenMeshConfig, ctx: CandidateContext): PlannedCandidate[] {
  const profile: ProfileConfig | undefined = config.profiles[ctx.virtualModel];
  if (!profile) return offlineFallback(config, ctx, []);

  if (profile.mode === "direct") {
    const locked =
      profile.lockedModel && toCandidate(config, profile.lockedModel.credential, profile.lockedModel.model);
    return locked ? [locked] : [];
  }

  const enabled = profile.candidates.filter((c) => c.enabled);
  const matchesIntent = (c: (typeof enabled)[number]): boolean =>
    !c.intents?.length || c.intents.includes(ctx.intent);
  const matchesEffort = (c: (typeof enabled)[number]): boolean =>
    !c.efforts?.length || c.efforts.includes(ctx.effort);

  let chosen = enabled.filter((c) => matchesIntent(c) && matchesEffort(c));
  if (chosen.length === 0) chosen = enabled.filter(matchesEffort);
  if (chosen.length === 0) chosen = enabled;

  if (profile.mode === "auto") {
    const explicit = chosen.filter((c) => c.intents?.includes(ctx.intent));
    const generic = chosen.filter((c) => !c.intents?.includes(ctx.intent));
    chosen = [...explicit, ...generic];
  }

  const list: PlannedCandidate[] = [];
  for (const c of chosen) {
    const cand = toCandidate(config, c.credential, c.model);
    if (cand) list.push(cand);
  }
  return offlineFallback(config, ctx, list);
}

function offlineFallback(
  config: OpenMeshConfig,
  ctx: CandidateContext,
  list: PlannedCandidate[],
): PlannedCandidate[] {
  const free = config.profiles[FREE_LINE_MODEL];
  if (!free || ctx.virtualModel === "kanata-3.1") return list;
  const seen = new Set(list.map((c) => `${c.credentialId}\u0000${c.model}`));
  const local = free.candidates.filter((c) => c.enabled && tierOf(config, c.credential) === "local");
  // Prefer local models that fit the effort, then the rest.
  local.sort((a, b) => Number(!!b.efforts?.includes(ctx.effort)) - Number(!!a.efforts?.includes(ctx.effort)));
  for (const c of local) {
    const key = `${c.credential}\u0000${c.model}`;
    if (seen.has(key)) continue;
    const cand = toCandidate(config, c.credential, c.model);
    if (cand) {
      seen.add(key);
      list.push({ ...cand, offlineFallback: true });
    }
  }
  return list;
}
