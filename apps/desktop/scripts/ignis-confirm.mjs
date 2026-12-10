import { Script } from "node:vm";

// A bare call to the browser's confirm(), not a method such as dialog.confirm() or a name
// such as reconfirm().
const BARE_CONFIRM = /(?<![\w$.])confirm\s*\(/g;
const NEGATED_CONFIRM = /!\s*confirm\s*\(/g;

/**
 * The Ignis frontend asks before risky actions with `if (!confirm(...)) return;`. The embedded
 * panel never gets a yes from that call: its sandbox leaves out allow-modals, and the macOS
 * webview has no confirm dialog at all. Point each call at the panel's own dialog from
 * bridge.js instead. Every call already sits in an async click handler, so it can await it.
 */
export function withPanelConfirm(script) {
  const total = script.match(BARE_CONFIRM)?.length ?? 0;
  const negated = script.match(NEGATED_CONFIRM)?.length ?? 0;
  if (negated !== total) {
    throw new Error(
      `Ignis app.js calls confirm() in ${total - negated} way(s) the panel does not handle; update scripts/ignis-confirm.mjs.`,
    );
  }
  const rewritten = script.replace(NEGATED_CONFIRM, "!await window.openmeshConfirm(");
  try {
    // Fails if a call ended up outside an async function, where await is not allowed.
    new Script(rewritten, { filename: "ignis/app.js" });
  } catch (error) {
    throw new Error(
      `Ignis app.js no longer compiles after routing confirm() to the panel dialog: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { script: rewritten, calls: total };
}
