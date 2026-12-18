import { createInterface } from "node:readline";
import type { Grant } from "@openmesh/core";
import { isLocale, setLocale } from "@openmesh/i18n";
import { startDesktopCore } from "./sidecar-runtime.js";

let server: Awaited<ReturnType<typeof startDesktopCore>> | undefined;
let closing = false;
let statusTimer: ReturnType<typeof setInterval> | undefined;
const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
const input = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });

async function shutdown() {
  clearInterval(statusTimer);
  if (!server) return;
  await server.close();
  process.exit(0);
}

input.on("close", () => {
  closing = true;
  void shutdown().catch(() => process.exit(1));
});

input.once("line", (line) => {
  void Promise.resolve()
    .then(() => startDesktopCore(JSON.parse(line), (record) => send({ openmesh: "request", record })))
    .then((running) => {
      server = running;
      if (closing) return shutdown();
      // i18n-ignore: A private machine-readable handshake consumed by the native host.
      send({
        openmesh: "ready",
        port: server.port,
        publicationUrl: server.publicationUrl,
        privateAddresses: server.privateAddresses,
      });
      const publishedStatus = () =>
        send({ openmesh: "status", credentials: running.router.status(), license: running.license() });
      publishedStatus();
      statusTimer = setInterval(publishedStatus, 2000);
    })
    .catch(() => process.exit(1));
  input.on("line", (command) => {
    try {
      const message = JSON.parse(command) as {
        locale?: unknown;
        id?: string;
        action?: string;
        grants?: Grant[];
      };
      if (isLocale(message.locale)) setLocale(message.locale);
      if (server && message.id) {
        const result =
          message.action === "inventory"
            ? server.publishableModels()
            : message.action === "grants" && Array.isArray(message.grants)
              ? server.replaceGrants(message.grants)
              : undefined;
        const reply = { openmesh: "reply", id: message.id };
        void result?.then(
          (data) => send({ ...reply, data }),
          () => send({ ...reply, error: true }),
        );
      }
    } catch {
      // Invalid private control frames leave the current locale unchanged.
    }
  });
});
