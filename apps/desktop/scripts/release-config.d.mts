export interface ReleaseConfig {
  bundle: {
    createUpdaterArtifacts: true;
    windows?: { certificateThumbprint: string; digestAlgorithm: "sha256"; timestampUrl: string; tsp: true };
    macOS?: { signingIdentity: "-" };
  };
  plugins: {
    updater: { pubkey: string; endpoints: string[]; windows: { installMode: "passive" } };
  };
}

export function releaseConfig(
  env: Readonly<Record<string, string | undefined>>,
  platform: string,
): ReleaseConfig;
