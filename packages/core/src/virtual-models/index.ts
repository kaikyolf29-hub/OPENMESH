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
    id: "mesh-go",
    line: "free",
    nameKey: "virtualModel.go.name",
    descriptionKey: "virtualModel.go.description",
    kind: "chat",
    defaultEffort: "balanced",
  },
  {
    id: "mesh-pro",
    line: "frontier",
    nameKey: "virtualModel.pro.name",
    descriptionKey: "virtualModel.pro.description",
    kind: "chat",
    defaultEffort: "balanced",
  },
  {
    id: "kanata-3.1",
    line: "studio",
    nameKey: "virtualModel.kanata.name",
    descriptionKey: "virtualModel.kanata.description",
    kind: "media",
    defaultEffort: "balanced",
  },
]);

/**
 * Ids the virtual models had before they were renamed (docs/DECISIONS.md D19 and D23). They keep working
 * as aliases, in requests and in config files, so existing clients and configs do not break.
 * When a config holds a profile under two old ids of the same model, the one listed first wins.
 */
export const LEGACY_VIRTUAL_MODEL_IDS: Readonly<Record<string, VirtualModelId>> = Object.freeze({
  "modal-m1.0-pro": "mesh-go",
  "titan-t1-ultra": "mesh-pro",
  "mesh-s1": "kanata-3.1",
  "studio-v1-max": "kanata-3.1",
});

/** The current id for a virtual model id or one of its legacy ids; undefined for anything else. */
export function canonicalVirtualModelId(value: string): VirtualModelId | undefined {
  if (isVirtualModelId(value)) return value;
  return Object.hasOwn(LEGACY_VIRTUAL_MODEL_IDS, value) ? LEGACY_VIRTUAL_MODEL_IDS[value] : undefined;
}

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
 * `mesh-pro:max` -> { id: "mesh-pro", effort: "max" }.
 * Legacy ids resolve to the current one. Returns undefined when the id is not one of the official
 * virtual models.
 */
export function parseModelId(raw: string): { id: VirtualModelId; effort?: Effort } | undefined {
  const [base, suffix, ...rest] = raw.trim().split(":");
  const id = base === undefined ? undefined : canonicalVirtualModelId(base);
  if (rest.length > 0 || !id) return undefined;
  if (suffix === undefined) return { id };
  return isEffort(suffix) ? { id, effort: suffix } : undefined;
}
