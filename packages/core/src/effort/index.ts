import type { Effort } from "../contracts/index.js";
import { isEffort } from "../virtual-models/index.js";

/** Where the effort of a request came from, highest precedence first (docs/SPEC.md section 4). */
export type EffortSource = "header" | "reasoning_effort" | "model_suffix" | "profile";

export interface EffortInputs {
  /** Value of the `X-OpenMesh-Effort` header. */
  header?: string | null | undefined;
  /** `reasoning_effort` from the OpenAI-style request body. */
  reasoningEffort?: unknown;
  /** Effort parsed from a `model:effort` suffix. */
  modelSuffix?: Effort | undefined;
  /** Default effort of the routing profile. */
  profileDefault: Effort;
}

export interface ResolvedEffort {
  effort: Effort;
  source: EffortSource;
  /** Inputs that were present but not understood (ignored, then the next source was used). */
  ignored: { source: EffortSource; value: string }[];
}

/**
 * OpenAI `reasoning_effort` values mapped to OpenMesh efforts. low/medium/high come from the spec;
 * none/minimal and xhigh exist on newer OpenAI models and map to the ends of the scale.
 * https://platform.openai.com/docs/api-reference/chat/create#chat-create-reasoning_effort
 */
const REASONING_EFFORT_MAP: Readonly<Record<string, Effort>> = {
  none: "instant",
  minimal: "instant",
  low: "instant",
  medium: "balanced",
  high: "deep",
  xhigh: "max",
};

/** Parses one raw effort value: an OpenMesh effort (any case) or an OpenAI reasoning_effort. */
export function parseEffortValue(raw: unknown): Effort | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  if (isEffort(value)) return value;
  return REASONING_EFFORT_MAP[value];
}

/**
 * Resolves the effort with the precedence from docs/SPEC.md section 4:
 * header > reasoning_effort > model suffix > profile default.
 * Unknown values are skipped (and reported in `ignored`) instead of failing the request.
 */
export function resolveEffort(inputs: EffortInputs): ResolvedEffort {
  const ignored: ResolvedEffort["ignored"] = [];

  if (inputs.header !== undefined && inputs.header !== null && inputs.header.trim() !== "") {
    const fromHeader = parseEffortValue(inputs.header);
    if (fromHeader) return { effort: fromHeader, source: "header", ignored };
    ignored.push({ source: "header", value: inputs.header });
  }

  if (inputs.reasoningEffort !== undefined && inputs.reasoningEffort !== null) {
    const fromBody = parseEffortValue(inputs.reasoningEffort);
    if (fromBody) return { effort: fromBody, source: "reasoning_effort", ignored };
    ignored.push({ source: "reasoning_effort", value: String(inputs.reasoningEffort) });
  }

  if (inputs.modelSuffix) return { effort: inputs.modelSuffix, source: "model_suffix", ignored };

  return { effort: inputs.profileDefault, source: "profile", ignored };
}
