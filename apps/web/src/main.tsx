import { createRoot } from "react-dom/client";
import "@openmesh/ui/styles.css";
import "./site.css";
import "./release.css";
import { initializeSiteLanguage, preferredLocale } from "./language.js";
import { Site } from "./site.js";

const scheme = matchMedia("(prefers-color-scheme: light)");
function syncTheme() {
  document.documentElement.dataset.theme = scheme.matches ? "light" : "dark";
}
syncTheme();
scheme.addEventListener("change", syncTheme);

await initializeSiteLanguage(preferredLocale());
const root = document.getElementById("root");
if (root) createRoot(root).render(<Site />);
