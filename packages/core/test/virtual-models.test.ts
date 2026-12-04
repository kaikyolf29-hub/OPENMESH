import { t } from "@openmesh/i18n";
import { describe, expect, it } from "vitest";
import { EFFORTS, VIRTUAL_MODEL_IDS } from "../src/contracts/index.js";
import { getVirtualModel, isEffort, parseModelId, VIRTUAL_MODELS } from "../src/virtual-models/index.js";

describe("official names (docs/SPEC.md sections 3 and 4)", () => {
  it("has exactly the three virtual model ids", () => {
    expect([...VIRTUAL_MODEL_IDS]).toEqual(["modal-m1.0-pro", "titan-t1-ultra", "studio-v1-max"]);
    expect(VIRTUAL_MODELS.map((m) => m.id)).toEqual([...VIRTUAL_MODEL_IDS]);
  });

  it("shows the official display names in every language", () => {
    const names = VIRTUAL_MODELS.map((m) => [t(m.nameKey, undefined, "en"), t(m.nameKey, undefined, "pt")]);
    expect(names).toEqual([
      ["Modal M1.0 Pro", "Modal M1.0 Pro"],
      ["Titan T1 Ultra", "Titan T1 Ultra"],
      ["Studio V1 Max", "Studio V1 Max"],
    ]);
  });

  it("maps each model to its line", () => {
    expect(getVirtualModel("modal-m1.0-pro").line).toBe("free");
    expect(getVirtualModel("titan-t1-ultra").line).toBe("frontier");
    expect(getVirtualModel("studio-v1-max").line).toBe("studio");
    expect(getVirtualModel("studio-v1-max").kind).toBe("media");
  });

  it("has exactly the four effort levels in order", () => {
    expect([...EFFORTS]).toEqual(["instant", "balanced", "deep", "max"]);
    expect(isEffort("deep")).toBe(true);
    expect(isEffort("omni")).toBe(false);
  });
});

describe("parseModelId", () => {
  it("accepts plain virtual ids", () => {
    expect(parseModelId("modal-m1.0-pro")).toEqual({ id: "modal-m1.0-pro" });
  });

  it("accepts an effort suffix", () => {
    expect(parseModelId("titan-t1-ultra:max")).toEqual({ id: "titan-t1-ultra", effort: "max" });
    expect(parseModelId(" studio-v1-max:instant ")).toEqual({ id: "studio-v1-max", effort: "instant" });
  });

  it("rejects unknown models, unknown efforts and extra segments", () => {
    expect(parseModelId("gpt-4o")).toBeUndefined();
    expect(parseModelId("titan-t1-ultra:omni")).toBeUndefined();
    expect(parseModelId("titan-t1-ultra:max:x")).toBeUndefined();
  });
});
