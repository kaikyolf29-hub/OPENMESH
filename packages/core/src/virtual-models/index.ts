import type { MessageKey } from "@openmesh/i18n";
import {
  EFFORTS,
  type Effort,
  type Line,
  VIRTUAL_MODEL_IDS,
  type VirtualModelId,
} from "../contracts/index.js";

export interface VirtualModel {
  id: VirtualModelId;
  line: Line;
  /** i18n key of the display name (the name itself is official and the same in every language). */
  nameKey: MessageKey;
  descriptionKey: MessageKey;
  /** Kind of work: chat models stream tokens, media models run async jobs. */
  kind: "chat" | "media";
  defaultEffort: Effort;
}

/** The three official virtual models (docs/SPEC.md section 3). Order is the display order. */
export const VIRTUAL_MODELS: readonly VirtualModel[] = Object.freeze([
  {
    id: "modal-m1.0-pro",
    line: "free",
    nameKey: "virtualModel.modal.name",
    descriptionKey: "virtualModel.modal.description",
    kind: "chat",
    defaultEffort: "balanced",
  },
  {
    id: "titan-t1-ultra",
    line: "frontier",
    nameKey: "virtualModel.titan.name",
    descriptionKey: "virtualModel.titan.description",
    kind: "chat",
    defaultEffort: "balanced",
  },
  {
    id: "studio-v1-max",
    line: "studio",
    nameKey: "virtualModel.studio.name",
    descriptionKey: "virtualModel.studio.description",
    kind: "media",
    defaultEffort: "balanced",
  },
]);

export function isVirtualModelId(value: unknown): value is VirtualModelId {
  return typeof value === "string" && (VIRTUAL_MODEL_IDS as readonly string[]).includes(value);
}

export function isEffort(value: unknown): value is Effort {
  return typeof value === "string" && (EFFORTS as readonly string[]).includes(value);
}

export function getVirtualModel(id: VirtualModelId): VirtualModel {
  const model = VIRTUAL_MODELS.find((m) => m.id === id);
  if (!model) throw new Error(`Unknown virtual model: ${id}`);
  return model;
}

/**
 * Splits a client-facing model id into the virtual model and an optional effort suffix:
 * `titan-t1-ultra:max` -> { id: "titan-t1-ultra", effort: "max" }.
 * Returns undefined when the id is not one of the official virtual models.
 */
export function parseModelId(raw: string): { id: VirtualModelId; effort?: Effort } | undefined {
  const [base, suffix, ...rest] = raw.trim().split(":");
  if (rest.length > 0 || !isVirtualModelId(base)) return undefined;
  if (suffix === undefined) return { id: base };
  return isEffort(suffix) ? { id: base, effort: suffix } : undefined;
}
