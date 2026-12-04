const UPDATER_ENDPOINT = "https://github.com/kaikyolf29-hub/OPENMESH/releases/latest/download/latest.json";
const DEFAULT_TIMESTAMP_URL = "https://timestamp.digicert.com";

/**
 * Builds the Tauri config overlay for a release build. The updater signature is always required,
 * because Tauri cannot ship updates without it. Native OS signing is optional: Windows is signed only
 * when a certificate was imported, and macOS falls back to an ad-hoc signature (Apple Silicon refuses
 * to run downloaded apps that carry no signature at all).
 * Docs: https://v2.tauri.app/plugin/updater/ and https://v2.tauri.app/distribute/sign/macos/
 */
export function releaseConfig(env, platform) {
  const pubkey = env.OPENMESH_UPDATER_PUBKEY?.trim();
  if (!pubkey) throw new Error("The Tauri updater public key is required");
  const bundle = { createUpdaterArtifacts: true };
  const config = {
    bundle,
    plugins: {
      updater: { pubkey, endpoints: [UPDATER_ENDPOINT], windows: { installMode: "passive" } },
    },
  };

  if (platform === "win32") {
    const certificateThumbprint = env.OPENMESH_WINDOWS_CERT_THUMBPRINT?.trim();
    if (certificateThumbprint) {
      const timestampUrl = env.OPENMESH_WINDOWS_TIMESTAMP_URL?.trim() || DEFAULT_TIMESTAMP_URL;
      if (!/^[a-f\d]{40}$/i.test(certificateThumbprint) || new URL(timestampUrl).protocol !== "https:") {
        throw new Error(
          "The Windows signing certificate needs a SHA-1 thumbprint and an HTTPS timestamp service",
        );
      }
      bundle.windows = { certificateThumbprint, digestAlgorithm: "sha256", timestampUrl, tsp: true };
    }
  }

  if (platform === "darwin" && env.OPENMESH_APPLE_SIGNING !== "true") {
    bundle.macOS = { signingIdentity: "-" };
  }

  return config;
}
