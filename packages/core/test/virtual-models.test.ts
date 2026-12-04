import { t } from "@openmesh/i18n";
import { describe, expect, it } from "vitest";
import { EFFORTS, VIRTUAL_MODEL_IDS } from "../src/contracts/index.js";
import {
  canonicalVirtualModelId,
  getVirtualModel,
  isEffort,
  parseModelId,
  VIRTUAL_MODELS,
} from "../src/virtual-models/index.js";

describe("official names (docs/SPEC.md sections 3 and 4)", () => {
  it("has exactly the three virtual model ids", () => {
    expect([...VIRTUAL_MODEL_IDS]).toEqual(["mesh-go", "mesh-pro", "mesh-s1"]);
    expect(VIRTUAL_MODELS.map((m) => m.id)).toEqual([...VIRTUAL_MODEL_IDS]);
  });

  it("shows the official display names in every language", () => {
    const names = VIRTUAL_MODELS.map((m) => [t(m.nameKey, undefined, "en"), t(m.nameKey, undefined, "pt")]);
    expect(names).toEqual([
      ["Mesh Go", "Mesh Go"],
      ["Mesh Pro", "Mesh Pro"],
      ["Mesh S1", "Mesh S1"],
    ]);
  });

  it("maps each model to its line", () => {
    expect(getVirtualModel("mesh-go").line).toBe("free");
    expect(getVirtualModel("mesh-pro").line).toBe("frontier");
    expect(getVirtualModel("mesh-s1").line).toBe("studio");
    expect(getVirtualModel("mesh-s1").kind).toBe("media");
  });

  it("has exactly the four effort levels in order", () => {
    expect([...EFFORTS]).toEqual(["instant", "balanced", "deep", "max"]);
    expect(isEffort("deep")).toBe(true);
    expect(isEffort("omni")).toBe(false);
  });
});

describe("parseModelId", () => {
  it("accepts plain virtual ids", () => {
    expect(parseModelId("mesh-go")).toEqual({ id: "mesh-go" });
  });

  it("accepts an effort suffix", () => {
    expect(parseModelId("mesh-pro:max")).toEqual({ id: "mesh-pro", effort: "max" });
    expect(parseModelId(" mesh-s1:instant ")).toEqual({ id: "mesh-s1", effort: "instant" });
  });

  it("keeps the ids used before the rename working as aliases", () => {
    expect(parseModelId("modal-m1.0-pro")).toEqual({ id: "mesh-go" });
    expect(parseModelId("titan-t1-ultra:deep")).toEqual({ id: "mesh-pro", effort: "deep" });
    expect(parseModelId("studio-v1-max")).toEqual({ id: "mesh-s1" });
    expect(canonicalVirtualModelId("mesh-pro")).toBe("mesh-pro");
    expect(canonicalVirtualModelId("toString")).toBeUndefined();
    expect(canonicalVirtualModelId("__proto__")).toBeUndefined();
  });

  it("rejects unknown models, unknown efforts and extra segments", () => {
    expect(parseModelId("gpt-4o")).toBeUndefined();
    expect(parseModelId("mesh-pro:omni")).toBeUndefined();
    expect(parseModelId("mesh-pro:max:x")).toBeUndefined();
  });
});
