import { describe, expect, it } from "vitest";
import { PRICE_SEED, PriceBook, UNKNOWN_PAID_PRICE } from "../src/pricing.js";

const book = new PriceBook(PRICE_SEED);
const DEC_10 = Date.UTC(2026, 11, 10);
const JAN_02 = Date.UTC(2027, 0, 2);

describe("price table", () => {
  it("every row cites an https source and a date", () => {
    for (const row of PRICE_SEED) {
      expect(row.sourceUrl).toMatch(/^https:\/\//);
      expect(row.effectiveFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isInteger(row.priceMicros)).toBe(true);
    }
  });

  it("prices tokens in integer micros, cached input at its own rate, rounded up", () => {
    // gpt-6.2-sol: $2 in, $10 out, $0.10 cached per 1M.
    const usage = { inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 400_000 };
    expect(book.tokenCost("openai", "gpt-6.2-sol", usage, DEC_10)).toBe(1_200_000 + 40_000 + 1_000_000);
    expect(
      book.tokenCost(
        "openai",
        "gpt-6.2-sol",
        { inputTokens: 1, cachedInputTokens: 1, outputTokens: 0 },
        DEC_10,
      ),
    ).toBe(1);
  });

  it("switches price on the effective date", () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 0 };
    expect(book.tokenCost("gemini", "gemini-3.8-flash", usage, DEC_10)).toBe(750_000);
    expect(book.tokenCost("gemini", "gemini-3.8-flash", usage, JAN_02)).toBe(1_500_000);
  });

  it("never treats an unknown paid model as free", () => {
    const p = book.tokenPrice("acme", "secret-model", DEC_10);
    expect(p.known).toBe(false);
    expect(p.outputMicros).toBe(UNKNOWN_PAID_PRICE.outputMicros);
  });

  it("prices video seconds, images and a 3D asset", () => {
    expect(book.unitCost("xai", "grok-imagine-video", "video_second", 8, DEC_10)).toBe(400_000);
    expect(book.unitCost("xai", "grok-imagine-image", "image", 3, DEC_10)).toBe(60_000);
    expect(book.unitCost("tripo", "text_to_model", "asset_3d", 1, DEC_10)).toBe(200_000);
    expect(book.unitCost("xai", "grok-imagine-video", "image", 1, DEC_10)).toBeUndefined();
  });
});
