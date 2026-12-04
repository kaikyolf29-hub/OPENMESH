import { type CloudEnv, createCloudApp } from "./cloud.js";

// Cloudflare Worker entry: the API answers /api/* and /v1/*; the site is served from static assets.
const app = createCloudApp();
export default { fetch: (request: Request, env: CloudEnv) => app.fetch(request, env) };
