import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

describe("native Windows caption", () => {
  it("enables the frame only for the local Windows main window", () => {
    const shared = config("../src-tauri/tauri.conf.json");
    const windows = config("../src-tauri/tauri.windows.conf.json");
    const frame = config("../src-tauri/capabilities/window-frame.json");
    expect(shared.app.security.capabilities).not.toContain(frame.identifier);
    expect(windows.app.security.capabilities).toEqual(
      expect.arrayContaining([...shared.app.security.capabilities, frame.identifier]),
    );
    expect(frame.platforms).toEqual(["windows"]);
    expect(frame.windows).toEqual(["main"]);
    expect(frame.remote).toBeUndefined();
    expect(frame.permissions).toEqual(
      expect.arrayContaining([
        "core:window:allow-internal-toggle-maximize",
        "core:window:allow-start-dragging",
        "core:window:allow-set-decorations",
        "core:window:allow-is-maximized",
        "core:window:allow-toggle-maximize",
        "core:window:allow-minimize",
        "core:window:allow-close",
      ]),
    );
  });
});
