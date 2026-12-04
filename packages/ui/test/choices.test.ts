import { describe, expect, it } from "vitest";
import { toggleChoice } from "../src/choices.js";
import { efforts, intents } from "../src/desktop-client.js";

describe("toggleChoice", () => {
  it("adds a choice and keeps the canonical order", () => {
    expect(toggleChoice(["deep"], "instant", true, efforts)).toEqual(["instant", "deep"]);
    expect(toggleChoice(undefined, "vision", true, intents)).toEqual(["vision"]);
  });

  it("removes a choice and ignores repeats", () => {
    expect(toggleChoice(["chat", "code"], "chat", false, intents)).toEqual(["code"]);
    expect(toggleChoice(["chat"], "chat", true, intents)).toEqual(["chat"]);
    expect(toggleChoice([], "max", false, efforts)).toEqual([]);
  });
});
