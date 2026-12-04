import { describe, expect, it } from "vitest";
import { type EffortInputs, parseEffortValue, resolveEffort } from "../src/effort/index.js";

describe("resolveEffort precedence", () => {
  const cases: [string, EffortInputs, string, string][] = [
    ["profile default only", { profileDefault: "balanced" }, "balanced", "profile"],
    ["suffix beats profile", { modelSuffix: "deep", profileDefault: "balanced" }, "deep", "model_suffix"],
    [
      "reasoning_effort beats suffix",
      { reasoningEffort: "high", modelSuffix: "instant", profileDefault: "balanced" },
      "deep",
      "reasoning_effort",
    ],
    [
      "header beats everything",
      { header: "max", reasoningEffort: "low", modelSuffix: "deep", profileDefault: "balanced" },
      "max",
      "header",
    ],
    [
      "low maps to instant",
      { reasoningEffort: "low", profileDefault: "deep" },
      "instant",
      "reasoning_effort",
    ],
    [
      "medium maps to balanced",
      { reasoningEffort: "medium", profileDefault: "deep" },
      "balanced",
      "reasoning_effort",
    ],
    [
      "minimal maps to instant",
      { reasoningEffort: "minimal", profileDefault: "deep" },
      "instant",
      "reasoning_effort",
    ],
    ["xhigh maps to max", { reasoningEffort: "xhigh", profileDefault: "instant" }, "max", "reasoning_effort"],
    [
      "OpenMesh values accepted in the body",
      { reasoningEffort: "deep", profileDefault: "instant" },
      "deep",
      "reasoning_effort",
    ],
    ["header is case-insensitive", { header: " Deep ", profileDefault: "instant" }, "deep", "header"],
    ["header accepts OpenAI words", { header: "high", profileDefault: "instant" }, "deep", "header"],
    [
      "invalid header falls through to body",
      { header: "turbo", reasoningEffort: "medium", profileDefault: "max" },
      "balanced",
      "reasoning_effort",
    ],
    [
      "invalid body falls through to suffix",
      { reasoningEffort: 7, modelSuffix: "max", profileDefault: "instant" },
      "max",
      "model_suffix",
    ],
    ["empty header is ignored", { header: "", profileDefault: "deep" }, "deep", "profile"],
    [
      "null reasoning_effort is ignored",
      { reasoningEffort: null, profileDefault: "deep" },
      "deep",
      "profile",
    ],
  ];

  it.each(cases)("%s", (_name, inputs, effort, source) => {
    const out = resolveEffort(inputs);
    expect(out.effort).toBe(effort);
    expect(out.source).toBe(source);
  });

  it("reports ignored inputs", () => {
    const out = resolveEffort({ header: "turbo", reasoningEffort: "ultra", profileDefault: "balanced" });
    expect(out.ignored).toEqual([
      { source: "header", value: "turbo" },
      { source: "reasoning_effort", value: "ultra" },
    ]);
  });

  it("parses single values", () => {
    expect(parseEffortValue("INSTANT")).toBe("instant");
    expect(parseEffortValue("none")).toBe("instant");
    expect(parseEffortValue("nope")).toBeUndefined();
    expect(parseEffortValue(undefined)).toBeUndefined();
  });
});
