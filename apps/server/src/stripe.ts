import { createHmac, timingSafeEqual } from "node:crypto";

// Stripe over plain fetch (no SDK in the Worker bundle).
// Checkout: https://docs.stripe.com/api/checkout/sessions/create (checked 2026-12-04)
// Webhook signatures: https://docs.stripe.com/webhooks#verify-manually (checked 2026-12-04)

export interface CheckoutInput {
  secretKey: string;
  priceId: string;
  userId: string;
  email: string;
  /** Public origin of the site, for the return URLs. */
  origin: string;
  /** The price's currency option to charge in, matching what the site showed (see cloud.ts). */
  currency?: "usd" | "brl";
  fetch?: typeof fetch;
}

/** Creates a one-time payment Checkout Session for the Pro license and returns its URL. */
export async function createCheckout(input: CheckoutInput): Promise<string> {
  const form = new URLSearchParams({
    mode: "payment",
    "line_items[0][price]": input.priceId,
    "line_items[0][quantity]": "1",
    // Coupons from the Stripe dashboard (including 100% ones, which make a free order).
    allow_promotion_codes: "true",
    client_reference_id: input.userId,
    customer_email: input.email,
    success_url: `${input.origin}/account?paid=1`,
    cancel_url: `${input.origin}/account/license`,
    // Forces one of the price's currency_options instead of Stripe's own location guess:
    // https://docs.stripe.com/payments/checkout/localize-prices/manual-currency-prices
    ...(input.currency && { currency: input.currency }),
  });
  const response = await (input.fetch ?? fetch)("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.secretKey}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
  const data = (await response.json().catch(() => ({}))) as { url?: unknown };
  if (!response.ok || typeof data.url !== "string")
    throw new Error(`Stripe checkout failed: ${response.status}`);
  return data.url;
}

export interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

/** The event when `Stripe-Signature` is valid and recent (5 minutes), else undefined. */
export function verifyStripeEvent(
  payload: string,
  header: string | undefined,
  secret: string,
  now = Date.now(),
): StripeEvent | undefined {
  if (!header) return undefined;
  const parts = header.split(",").map((part) => part.trim().split("=", 2) as [string, string?]);
  const timestamp = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isFinite(timestamp) || Math.abs(now / 1000 - timestamp) > 300) return undefined;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest();
  const valid = parts.some(([k, v]) => {
    if (k !== "v1" || !v || !/^[0-9a-f]{64}$/.test(v)) return false;
    return timingSafeEqual(Buffer.from(v, "hex"), expected);
  });
  if (!valid) return undefined;
  try {
    return JSON.parse(payload) as StripeEvent;
  } catch {
    return undefined;
  }
}

/** The paid Checkout Session in an event, for both instant and delayed (boleto) payments. */
export function paidSession(event: StripeEvent): { id: string; userId: string } | undefined {
  const session = event.data.object;
  const paid =
    // `no_payment_required`: a 100% promotion code brought the total to zero.
    (event.type === "checkout.session.completed" &&
      (session.payment_status === "paid" || session.payment_status === "no_payment_required")) ||
    event.type === "checkout.session.async_payment_succeeded";
  if (!paid || typeof session.id !== "string" || typeof session.client_reference_id !== "string") return;
  return { id: session.id, userId: session.client_reference_id };
}
