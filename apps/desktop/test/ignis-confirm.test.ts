import { describe, expect, it } from "vitest";
import { withPanelConfirm } from "../scripts/ignis-confirm.mjs";

describe("withPanelConfirm", () => {
  it("routes every Ignis confirmation to the panel dialog", () => {
    const script = [
      'document.addEventListener("click", async (e) => {',
      '  if (big && !confirm("Baixar mesmo assim?")) return;',
      '  if (!confirm("Apagar " + nome + " do disco?")) return;',
      "});",
      'button.addEventListener("click", (e) => acao(e.target, async () => {',
      '  if (!confirm("Baixar e preparar?")) return;',
      "}));",
      "dialog.confirm(); reconfirm();",
    ].join("\n");
    const result = withPanelConfirm(script);
    expect(result.calls).toBe(3);
    expect(result.script).not.toMatch(/!confirm\(/);
    expect(result.script.match(/!await window\.openmeshConfirm\(/g)).toHaveLength(3);
    expect(result.script).toContain('"Baixar mesmo assim?"');
    expect(result.script).toContain("dialog.confirm(); reconfirm();");
  });

  it("leaves a script without confirmations untouched", () => {
    expect(withPanelConfirm("const a = 1;")).toEqual({ script: "const a = 1;", calls: 0 });
  });

  it("refuses a confirmation it cannot turn into an awaited call", () => {
    expect(() => withPanelConfirm('const ok = confirm("Sair?");')).toThrow(/does not handle/);
    expect(() => withPanelConfirm('function f() { if (!confirm("Sair?")) return; }')).toThrow(
      /no longer compiles/,
    );
  });
});
