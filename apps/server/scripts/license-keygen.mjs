// Prints a new Ed25519 key pair for the license server. Keep the private key in the server's
// secret store (env OPENMESH_LICENSE_PRIVATE_KEY), never in the repo; the public key ships in
// the apps (ProOptions.license.publicKey).
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
process.stdout.write(privateKey.export({ type: "pkcs8", format: "pem" }).toString()); // i18n-ignore
process.stdout.write(publicKey.export({ type: "spki", format: "pem" }).toString()); // i18n-ignore
