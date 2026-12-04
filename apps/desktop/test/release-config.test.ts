import { describe, expect, it } from "vitest";
import { releaseConfig } from "../scripts/release-config.mjs";

const pubkey = "updater-public-key-fixture";
const thumbprint = "0123456789abcdef0123456789abcdef01234567";

describe("releaseConfig", () => {
  it("always requires the updater public key", () => {
    expect(() => releaseConfig({}, "linux")).toThrow(/updater public key/);
    expect(() => releaseConfig({ OPENMESH_UPDATER_PUBKEY: "  " }, "win32")).toThrow(/updater public key/);
  });

  it("builds unsigned Windows installers when no certificate was imported", () => {
    const config = releaseConfig({ OPENMESH_UPDATER_PUBKEY: pubkey }, "win32");
    expect(config.bundle).toEqual({ createUpdaterArtifacts: true });
    expect(config.plugins.updater.pubkey).toBe(pubkey);
  });

  it("signs Windows installers with an imported certificate", () => {
    const config = releaseConfig(
      { OPENMESH_UPDATER_PUBKEY: pubkey, OPENMESH_WINDOWS_CERT_THUMBPRINT: thumbprint },
      "win32",
    );
    expect(config.bundle.windows).toEqual({
      certificateThumbprint: thumbprint,
      digestAlgorithm: "sha256",
      timestampUrl: "https://timestamp.digicert.com",
      tsp: true,
    });
    expect(() =>
      releaseConfig(
        {
          OPENMESH_UPDATER_PUBKEY: pubkey,
          OPENMESH_WINDOWS_CERT_THUMBPRINT: thumbprint,
          OPENMESH_WINDOWS_TIMESTAMP_URL: "http://timestamp.example",
        },
        "win32",
      ),
    ).toThrow(/HTTPS timestamp/);
    expect(() =>
      releaseConfig(
        { OPENMESH_UPDATER_PUBKEY: pubkey, OPENMESH_WINDOWS_CERT_THUMBPRINT: "not-a-thumbprint" },
        "win32",
      ),
    ).toThrow(/thumbprint/);
  });

  it("signs macOS builds ad hoc unless an Apple identity is configured", () => {
    expect(releaseConfig({ OPENMESH_UPDATER_PUBKEY: pubkey }, "darwin").bundle.macOS).toEqual({
      signingIdentity: "-",
    });
    expect(
      releaseConfig({ OPENMESH_UPDATER_PUBKEY: pubkey, OPENMESH_APPLE_SIGNING: "false" }, "darwin").bundle
        .macOS,
    ).toEqual({ signingIdentity: "-" });
    expect(
      releaseConfig({ OPENMESH_UPDATER_PUBKEY: pubkey, OPENMESH_APPLE_SIGNING: "true" }, "darwin").bundle
        .macOS,
    ).toBeUndefined();
  });

  it("leaves Linux bundles to the updater signature and optional GPG step", () => {
    const config = releaseConfig(
      { OPENMESH_UPDATER_PUBKEY: pubkey, OPENMESH_WINDOWS_CERT_THUMBPRINT: thumbprint },
      "linux",
    );
    expect(config.bundle).toEqual({ createUpdaterArtifacts: true });
  });
});
