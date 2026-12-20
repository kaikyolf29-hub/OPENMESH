import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyField } from "./parts.js";

const manifestUrl = "/download/latest.json";
const targets = [
  { platform: "windows", format: "EXE", suffix: "windows-x64-setup.exe" },
  { platform: "linux", format: "AppImage", suffix: "linux-x86_64.AppImage" },
  { platform: "linux-deb", format: "DEB", suffix: "linux-amd64.deb" },
] as const;
type Platform = (typeof targets)[number]["platform"];
type Manifest = Partial<Record<Platform, { version: string; size: number; sha256: string }>>;

// Only display verified shapes. Links always use the Worker's fixed routes, never manifest URLs.
export function parseManifest(value: unknown): Manifest {
  const result: Manifest = {};
  if (!value || typeof value !== "object" || !("files" in value)) return result;
  const files = value.files;
  if (!files || typeof files !== "object") return result;
  for (const { platform, suffix } of targets) {
    const file: unknown = (files as Record<string, unknown>)[platform];
    if (!file || typeof file !== "object" || !("name" in file) || typeof file.name !== "string") continue;
    const version = /^OpenMesh-(\d+\.\d+\.\d+)-/.exec(file.name)?.[1];
    if (!version || file.name !== `OpenMesh-${version}-${suffix}`) continue;
    if (
      !("size" in file) ||
      typeof file.size !== "number" ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0
    )
      continue;
    if (!("sha256" in file) || typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(file.sha256))
      continue;
    result[platform] = { version, size: file.size, sha256: file.sha256 };
  }
  return result;
}

export function Downloads() {
  const { t, i18n } = useTranslation();
  const [files, setFiles] = useState<Manifest>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let active = true;
    async function refresh() {
      try {
        const response = await fetch(manifestUrl, {
          cache: "no-store",
          signal: controller.signal,
          credentials: "omit",
        });
        const next = response.ok ? parseManifest(await response.json()) : {};
        if (active) setFiles(next);
      } catch {
        if (active) setFiles({});
      } finally {
        clearTimeout(timer);
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);
  const sizeFormat = new Intl.NumberFormat(i18n.language, {
    style: "unit",
    unit: "megabyte",
    maximumFractionDigits: 1,
  });
  return (
    <section className="site-section site-downloads" id="downloads" aria-labelledby="downloads-title">
      <h2 className="site-h2" id="downloads-title">
        {t("site:downloads.title")}
      </h2>
      <p className="site-sub">{t("site:downloads.body")}</p>
      <ul className="download-list">
        {targets.map(({ platform, format }) => {
          const file = files?.[platform];
          return (
            <li key={platform}>
              <div className="download-target">
                <h3>{t(`site:downloads.${platform}`)}</h3>
                <span className="mesh-muted">
                  {file && `v${file.version} · ${sizeFormat.format(file.size / 1_000_000)}`}
                </span>
                <a className="site-button" href={`/download/${platform}`} download>
                  <Download size={16} aria-hidden="true" />
                  {t("site:downloads.action", { format })}
                </a>
              </div>
              {file && (
                <details className="download-hash">
                  <summary>{t("site:downloads.verify")}</summary>
                  <CopyField value={file.sha256} />
                </details>
              )}
            </li>
          );
        })}
      </ul>
      <div className="download-notes mesh-muted">
        <p>{t("site:downloads.safety")}</p>
        <p>{t("site:downloads.hashHelp")}</p>
        {files && targets.some(({ platform }) => !files[platform]) && (
          <p role="status">{t("site:downloads.unavailable")}</p>
        )}
        <a className="site-link" href={manifestUrl}>
          {t("site:downloads.manifest")}
        </a>
      </div>
    </section>
  );
}
