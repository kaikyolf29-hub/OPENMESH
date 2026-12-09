import { t } from "@openmesh/i18n";
import { describe, expect, it, vi } from "vitest";
import { ensureProLifetimePrice } from "../scripts/stripe-price.mjs";

const current = {
  id: "price_current",
  product: "prod_lifetime",
  currency: "usd",
  type: "one_time",
  unit_amount: 1900,
  currency_options: { brl: { unit_amount: 7900 } },
};

describe("regional lifetime price", () => {
  it("replaces an existing multicurrency price using the same product", async () => {
    const old = {
      ...current,
      id: "price_old",
      unit_amount: 3900,
      currency_options: { brl: { unit_amount: 14900 } },
    };
    const stripe = vi
      .fn()
      .mockResolvedValueOnce({ data: [old] })
      .mockResolvedValueOnce(current);
    await expect(ensureProLifetimePrice(stripe)).resolves.toEqual(current);
    expect(stripe).toHaveBeenLastCalledWith(
      "/prices",
      expect.objectContaining({
        product: old.product,
        unit_amount: "1900",
        "currency_options[brl][unit_amount]": "7900",
        transfer_lookup_key: "true",
      }),
    );
  });

  it("reuses the active price and keeps the Site and Desktop displays in sync", async () => {
    const stripe = vi.fn().mockResolvedValue({ data: [current] });
    await expect(ensureProLifetimePrice(stripe)).resolves.toEqual(current);
    expect(stripe).toHaveBeenCalledTimes(1);
    const usd = `US$ ${current.unit_amount / 100}`;
    const brl = `R$ ${current.currency_options.brl.unit_amount / 100}`;
    for (const locale of ["en", "pt"]) {
      expect(t("web.landing.pricing.proPriceUsd", {}, locale)).toBe(usd);
      expect(t("web.landing.pricing.proPriceBrl", {}, locale)).toBe(brl);
      const desktop = t("ui.license.buy", { url: "https://example.test" }, locale);
      expect(desktop).toContain(usd);
      expect(desktop).toContain(brl);
    }
  });
});
