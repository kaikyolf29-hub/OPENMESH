import { detectLocale, isLocale } from "@openmesh/i18n";
import { initializeDashboardLanguage } from "@openmesh/ui";
import { createRoot } from "react-dom/client";
import "@openmesh/ui/styles.css";
import "./site.css";
import { Site } from "./site.js";

const saved = localStorage.getItem("openmesh-locale");
const locale = isLocale(saved) ? saved : detectLocale(navigator.language);
document.documentElement.lang = locale === "pt" ? "pt-BR" : "en";
document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: light)").matches
  ? "light"
  : "dark";

await initializeDashboardLanguage(locale);
const root = document.getElementById("root");
if (root) createRoot(root).render(<Site />);
