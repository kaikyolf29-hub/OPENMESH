// Local license server for testing Pro activation by hand (never for production). It makes a
// throwaway key pair, issues one license and serves the activation API, all in memory.
// Run `pnpm --filter @openmesh/server build` first. Revoke with: POST /dev/revoke on the same port.
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { serve } from "@hono/node-server";
import { migratePg, pgSchema } from "@openmesh/db";
import { drizzle } from "drizzle-orm/pglite";
import { LicenseService, licenseRoutes } from "../dist/index.js";

const port = Number(process.env.PORT ?? 8787);
const keyFile = new URL("../license-dev-public.pem", import.meta.url);
const db = drizzle(new PGlite(), { schema: pgSchema });
await migratePg(db);
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const service = new LicenseService({ db, privateKey, publicKey });
const { licenseId, key } = await service.issue({ plan: "pro", source: "dev" });
writeFileSync(keyFile, publicKey.export({ type: "spki", format: "pem" }).toString());

const app = licenseRoutes(service);
app.post("/dev/revoke", async (c) => {
  await service.revoke(licenseId);
  return c.json({ revoked: licenseId });
});
// Prints only once listening; a busy port throws instead of serving an old instance's license.
serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () =>
  // i18n-ignore: developer tool output
  process.stdout.write(
    `License server: http://127.0.0.1:${port}\nPublic key file: ${fileURLToPath(keyFile)}\nLicense code: ${key}\n`,
  ),
).once("error", (error) => {
  throw error;
});
