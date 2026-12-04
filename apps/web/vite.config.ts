import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs in `pnpm --filter @openmesh/server dev` (wrangler, port 8787).
const api = { target: "http://127.0.0.1:8787", changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5174, proxy: { "/api": api, "/v1": api } },
});
