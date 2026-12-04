import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLocale } from "@openmesh/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_PORT, loadConfig, toCredential } from "../src/config/index.js";

const exampleDir = join(import.meta.dirname, "..", "..", "..");

function dir(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "openmesh-config-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(d, name), content);
  return d;
}

const minimal = {
  credentials: [{ id: "groq", provider: "groq", tier: "free", apiKeyEnv: "GROQ_API_KEY" }],
  profiles: { "mesh-go": { candidates: [{ credential: "groq", model: "some-model" }] } },
};

afterEach(() => setLocale("en"));

describe("loadConfig", () => {
  it("runs on defaults when there is no config file", () => {
    const { config, source } = loadConfig({ cwd: dir({}), env: {} });
    expect(source).toBeUndefined();
    expect(config.server.port).toBe(DEFAULT_PORT);
    expect(config.server.host).toBe("127.0.0.1");
    expect(config.locale).toBe("en");
    expect(config.credentials).toEqual([]);
    expect(config.privacy.noTraining).toBe(false);
  });

  it("reads the privacy switch and per-credential data policies, https terms only", () => {
    const withPolicy = {
      ...minimal,
      privacy: { noTraining: true },
      credentials: [
        { ...minimal.credentials[0], dataPolicy: { training: "no", termsUrl: "https://example.com/terms" } },
      ],
    };
    const { config } = loadConfig({
      cwd: dir({ "openmesh.config.json": JSON.stringify(withPolicy) }),
      env: {},
    });
    expect(config.privacy.noTraining).toBe(true);
    expect(config.credentials[0]?.dataPolicy).toEqual({
      training: "no",
      prototypeOnly: false,
      termsUrl: "https://example.com/terms",
    });
    const insecure = structuredClone(withPolicy);
    (insecure.credentials[0] as { dataPolicy: { termsUrl: string } }).dataPolicy.termsUrl = "http://x.com";
    expect(() =>
      loadConfig({ cwd: dir({ "openmesh.config.json": JSON.stringify(insecure) }), env: {} }),
    ).toThrow(ConfigError);
  });

  it("loads JSON and fills defaults", () => {
    const { config, source } = loadConfig({
      cwd: dir({ "openmesh.config.json": JSON.stringify(minimal) }),
      env: {},
    });
    expect(source).toMatch(/openmesh\.config\.json$/);
    const profile = config.profiles["mesh-go"];
    expect(profile?.mode).toBe("auto");
    expect(profile?.defaultEffort).toBe("balanced");
    expect(profile?.candidates[0]?.enabled).toBe(true);
  });

  it("moves profiles and alias targets written with the old model ids to the new ids", () => {
    const legacy = {
      credentials: minimal.credentials,
      server: { modelAliases: { "claude-*": "titan-t1-ultra:deep", "gpt-*": "mesh-go" } },
      profiles: {
        "modal-m1.0-pro": { defaultEffort: "deep", candidates: [{ credential: "groq", model: "old" }] },
        "titan-t1-ultra": { mode: "priority" },
        "mesh-pro": { mode: "auto" },
      },
    };
    const { config } = loadConfig({ cwd: dir({ "openmesh.config.json": JSON.stringify(legacy) }), env: {} });
    expect(config.profiles["mesh-go"]?.defaultEffort).toBe("deep");
    expect(config.profiles["mesh-go"]?.candidates[0]?.model).toBe("old");
    // When both ids are present, the new one wins.
    expect(config.profiles["mesh-pro"]?.mode).toBe("auto");
    expect(config.server.modelAliases).toEqual({ "claude-*": "mesh-pro:deep", "gpt-*": "mesh-go" });
  });

  it("moves both old media ids to Kanata 3.1, keeping the newer one and then the current one", () => {
    const load = (profiles: Record<string, unknown>) =>
      loadConfig({
        cwd: dir({ "openmesh.config.json": JSON.stringify({ credentials: minimal.credentials, profiles }) }),
        env: {},
      }).config.profiles["kanata-3.1"]?.defaultEffort;
    expect(load({ "studio-v1-max": { defaultEffort: "deep" }, "mesh-s1": { defaultEffort: "max" } })).toBe(
      "max",
    );
    expect(load({ "mesh-s1": { defaultEffort: "max" }, "studio-v1-max": { defaultEffort: "deep" } })).toBe(
      "max",
    );
    expect(
      load({
        "mesh-s1": { defaultEffort: "max" },
        "kanata-3.1": { defaultEffort: "instant" },
        "studio-v1-max": { defaultEffort: "deep" },
      }),
    ).toBe("instant");
  });

  it("loads YAML", () => {
    const yaml = "locale: pt\ncredentials:\n  - id: ignis\n    provider: ignis\n    tier: local\n";
    const { config } = loadConfig({ cwd: dir({ "openmesh.config.yaml": yaml }), env: {} });
    expect(config.locale).toBe("pt");
    expect(config.credentials[0]?.provider).toBe("ignis");
  });

  it("lets environment variables override the file and .env", () => {
    const d = dir({
      "openmesh.config.json": JSON.stringify({ server: { port: 1000 } }),
      ".env": "OPENMESH_PORT=2000\nOPENMESH_LOCALE=pt\n",
    });
    expect(loadConfig({ cwd: d, env: {} }).config.server.port).toBe(2000);
    const withEnv = loadConfig({ cwd: d, env: { OPENMESH_PORT: "3000" } });
    expect(withEnv.config.server.port).toBe(3000);
    expect(withEnv.config.locale).toBe("pt");
  });

  it("fails with the field path when the config is invalid", () => {
    const bad = { credentials: [{ id: "x", provider: "groq", tier: "gratis" }] };
    try {
      loadConfig({ cwd: dir({ "openmesh.config.json": JSON.stringify(bad) }), env: {} });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).issues.map((i) => i.path)).toContain("credentials.0.tier");
      expect((err as ConfigError).message).toMatch(/^Invalid configuration:/);
    }
  });

  it("rejects candidates pointing to unknown credentials, in the UI language", () => {
    setLocale("pt");
    const bad = { profiles: { "mesh-pro": { candidates: [{ credential: "nope", model: "m" }] } } };
    try {
      loadConfig({ cwd: dir({ "openmesh.config.json": JSON.stringify(bad) }), env: {} });
      expect.unreachable();
    } catch (err) {
      const e = err as ConfigError;
      expect(e.message).toMatch(/^Configuração inválida:/);
      expect(e.issues[0]).toEqual({
        path: "profiles.mesh-pro.candidates.0.credential",
        message: 'credencial desconhecida "nope"',
      });
    }
  });

  it("requires lockedModel in direct mode and rejects duplicate credential ids", () => {
    const bad = {
      credentials: [
        { id: "a", provider: "groq", tier: "free" },
        { id: "a", provider: "groq", tier: "free" },
      ],
      profiles: { "mesh-go": { mode: "direct" } },
    };
    try {
      loadConfig({ cwd: dir({ "openmesh.config.json": JSON.stringify(bad) }), env: {} });
      expect.unreachable();
    } catch (err) {
      const paths = (err as ConfigError).issues.map((i) => i.path);
      expect(paths).toContain("credentials.1.id");
      expect(paths).toContain("profiles.mesh-go.lockedModel");
    }
  });

  it.each([
    ["a non-object root", "false", "<root>"],
    ["an array root", "[]", "<root>"],
    ["a non-object server", '{"server":"localhost"}', "server"],
  ])("rejects %s instead of falling back to defaults", (_label, content, path) => {
    const d = dir({ "openmesh.config.json": content });
    for (const env of [{}, { OPENMESH_PORT: "3000" }]) {
      try {
        loadConfig({ cwd: d, env });
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigError);
        expect((err as ConfigError).issues.map((i) => i.path)).toContain(path);
      }
    }
  });

  it("treats an empty YAML file as an empty config", () => {
    const { config } = loadConfig({ cwd: dir({ "openmesh.config.yaml": "" }), env: {} });
    expect(config.credentials).toEqual([]);
  });

  it("fails clearly for a missing explicit file or unsupported format", () => {
    const d = dir({ "openmesh.config.toml": "" });
    expect(() => loadConfig({ cwd: d, path: "nope.json", env: {} })).toThrow(/Config file not found/);
    expect(() => loadConfig({ cwd: d, path: "openmesh.config.toml", env: {} })).toThrow(/Unsupported/);
  });

  it("loads the example config shipped in the repo", () => {
    const { config } = loadConfig({ cwd: exampleDir, path: "openmesh.config.example.json", env: {} });
    expect(config.credentials.length).toBeGreaterThan(3);
    expect(config.profiles["mesh-pro"]?.mode).toBe("priority");
  });
});

describe("toCredential", () => {
  it("reads the secret lazily from the environment and never stores it", async () => {
    const { config, env } = loadConfig({
      cwd: dir({ "openmesh.config.json": JSON.stringify(minimal) }),
      env: { GROQ_API_KEY: "gsk-test" },
    });
    const cfg = config.credentials[0];
    if (!cfg) throw new Error("missing credential");
    const cred = toCredential(cfg, env);
    expect(JSON.stringify(cred)).not.toContain("gsk-test");
    await expect(cred.getSecret?.()).resolves.toBe("gsk-test");
  });

  it("explains which environment variable is missing", async () => {
    const cred = toCredential({ id: "groq", provider: "groq", tier: "free", apiKeyEnv: "GROQ_API_KEY" }, {});
    await expect(cred.getSecret?.()).rejects.toThrow(/GROQ_API_KEY/);
  });
});
