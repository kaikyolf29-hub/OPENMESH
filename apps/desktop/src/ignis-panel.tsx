import { type Locale, t } from "@openmesh/i18n";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";

type Theme = "light" | "dark";
type Request = {
  id: number;
  input:
    | { operation: "api"; method: string; path: string; body: unknown }
    | { operation: "openLink"; url: string }
    | { operation: "openFolder"; which: string }
    | { operation: "copy"; text: string };
};

// The Ignis frontend is Portuguese only; the build adds an English copy (scripts/ignis-english.mjs).
const PAGES: Record<Locale, string> = { en: "/ignis/index.en.html", pt: "/ignis/index.html" };

export function IgnisPanel({ theme, locale }: { theme: Theme; locale: Locale }) {
  const channel = useRef<MessagePort | null>(null);

  useEffect(() => () => channel.current?.close(), []);
  useEffect(() => channel.current?.postMessage({ theme }), [theme]);

  return (
    <iframe
      className="mesh-ignis-panel"
      src={PAGES[locale]}
      title={t("ui.nav.ignis")}
      sandbox="allow-scripts"
      onLoad={(event) => {
        const frame = event.currentTarget.contentWindow;
        if (!frame) return;
        channel.current?.close();
        const { port1, port2 } = new MessageChannel();
        channel.current = port1;
        port1.onmessage = async ({ data }: MessageEvent<Request>) => {
          if (!Number.isSafeInteger(data?.id) || !data.input) return;
          const { id, input } = data;
          try {
            const result =
              input.operation === "copy"
                ? await navigator.clipboard.writeText(input.text)
                : await invoke("ignis_panel", { input });
            port1.postMessage({ id, result });
          } catch (error) {
            port1.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
          }
        };
        // The sandbox gives the packaged document an opaque origin. Only the iframe receives this port.
        frame.postMessage({ type: "openmesh:ignis", theme }, "*", [port2]);
      }}
    />
  );
}
