import { Check, Copy } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

/** Hues for well-known model families and providers; any other name gets a stable one of its own. */
const HUES: Record<string, number> = {
  qwen: 285,
  gemma: 250,
  gemini: 250,
  phi: 210,
  gpt: 165,
  openai: 165,
  llama: 262,
  mistral: 55,
  deepseek: 268,
  whisper: 185,
  ignis: 48,
  groq: 35,
  nvidia: 130,
  anthropic: 40,
  claude: 40,
};
const DOTS = [
  [6, 6],
  [12, 5],
  [18, 7],
  [5, 12],
  [12, 12],
  [19, 13],
  [7, 18],
  [13, 19],
  [18, 18],
] as const;

/** The family is the first word of the last path segment: `openai/gpt-oss-20b` is `gpt`. */
export function glyphFamily(name: string) {
  const last = name.split("/").pop() ?? name;
  return /[a-z]+/i.exec(last)?.[0].toLowerCase() ?? "model";
}

/** A small mesh drawn from the name, so a model or provider is recognizable at a glance. */
export function Glyph({ name, small }: { name: string; small?: boolean }) {
  const family = glyphFamily(name);
  let hash = 2166136261;
  for (const letter of family) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619) >>> 0;
  const rest = [...DOTS];
  const points = Array.from({ length: 5 }, (_, index) => {
    const [point] = rest.splice((hash >>> (index * 5)) % rest.length, 1);
    return point ?? DOTS[4];
  });
  const [hub, ...nodes] = points;
  return (
    <span
      className={small ? "mesh-glyph is-small" : "mesh-glyph"}
      style={{ "--hue": HUES[family] ?? hash % 360 } as CSSProperties}
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d={`M${points.map((point) => point.join(" ")).join("L")}Z`} />
        {nodes.map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="1.7" />
        ))}
        {hub && <circle cx={hub[0]} cy={hub[1]} r="2.9" />}
      </svg>
    </span>
  );
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const { t } = useTranslation();
  // Remember what was copied: a changed value needs a new copy.
  const [copied, setCopied] = useState<string>();
  const done = copied === value;
  return (
    <button
      type="button"
      className="mesh-copy"
      onClick={() =>
        void navigator.clipboard.writeText(value).then(
          () => setCopied(value),
          () => setCopied(undefined),
        )
      }
    >
      {done ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
      {done ? t("ui.connect.copied") : (label ?? t("ui.action.copy"))}
    </button>
  );
}

export function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="mesh-copy-field">
      <span>{label}</span>
      <div>
        <code>{value}</code>
        <CopyButton value={value} />
      </div>
    </div>
  );
}

export function CodeBlock({ code, title, children }: { code: string; title?: string; children?: ReactNode }) {
  return (
    <div className="mesh-codeblock">
      <div className="mesh-codeblock-bar">
        <span>{title}</span>
        {children}
        <CopyButton value={code} />
      </div>
      <pre className="mesh-code">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** One choice out of a few, always visible. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <fieldset className="mesh-segmented">
      <legend className="mesh-visually-hidden">{label}</legend>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

const MB = 1024 ** 2;
export function formatBytes(bytes: number, language: string) {
  const large = bytes >= 1024 * MB;
  return Intl.NumberFormat(language === "pt" ? "pt-BR" : "en-US", {
    style: "unit",
    unit: large ? "gigabyte" : "megabyte",
    maximumFractionDigits: large ? 1 : 0,
  }).format(bytes / (large ? 1024 * MB : MB));
}
