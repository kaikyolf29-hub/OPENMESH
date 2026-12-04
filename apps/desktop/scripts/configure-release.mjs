import { writeFile } from "node:fs/promises";

const pubkey = process.env.OPENMESH_UPDATER_PUBKEY?.trim();
if (!pubkey) throw new Error("The Tauri updater public key is required");
const config = {
  bundle: { createUpdaterArtifacts: true },
  plugins: {
    updater: {
      pubkey,
      endpoints: ["https://github.com/kaikyolf29-hub/OPENMESH/releases/latest/download/latest.json"],
      windows: { installMode: "passive" },
    },
  },
};

if (process.platform === "win32") {
  const certificateThumbprint = process.env.OPENMESH_WINDOWS_CERT_THUMBPRINT;
  const timestampUrl = process.env.OPENMESH_WINDOWS_TIMESTAMP_URL || "https://timestamp.digicert.com";
  if (
    !certificateThumbprint ||
    !/^[a-f\d]{40}$/i.test(certificateThumbprint) ||
    new URL(timestampUrl).protocol !== "https:"
  ) {
    throw new Error("A Windows signing certificate and HTTPS timestamp service are required");
  }
  config.bundle.windows = { certificateThumbprint, digestAlgorithm: "sha256", timestampUrl, tsp: true };
}

await writeFile(
  new URL("../src-tauri/.release-config.json", import.meta.url),
  JSON.stringify(config, null, 2),
);
