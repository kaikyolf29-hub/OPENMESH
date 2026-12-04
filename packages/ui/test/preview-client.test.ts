import { describe, expect, it } from "vitest";
import { previewClient } from "../src/preview-client.js";

describe("desktop browser preview", () => {
  it("preserves app state when changing locale and only reports whether secrets exist", async () => {
    const client = previewClient();
    await client.run("save_provider", {
      id: "test",
      label: "Example",
      provider: "openai-compatible",
      tier: "free",
      secret: "example-placeholder",
    });
    const { key } = await client.run("generate_local_key", undefined);
    await client.run("set_locale", { locale: "pt" });
    const state = await client.run("snapshot", undefined);
    expect(state.locale).toBe("pt");
    expect(state.hasLocalKey).toBe(true);
    expect(state.providers.find((provider) => provider.id === "test")?.hasSecret).toBe(true);
    expect(JSON.stringify(state)).not.toContain("example-placeholder");
    expect(JSON.stringify(state)).not.toContain(key);

    await client.run("revoke_local_key", undefined);
    expect((await client.run("snapshot", undefined)).hasLocalKey).toBe(false);
  });

  it("removes unavailable credentials from every preview profile", async () => {
    const client = previewClient();
    await client.run("remove_provider", { id: "ignis" });
    const { profiles } = await client.run("snapshot", undefined);
    expect(profiles["modal-m1.0-pro"]?.candidates.map(({ credential }) => credential)).toEqual(["groq"]);
  });
});
