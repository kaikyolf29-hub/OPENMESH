const lookup = "openmesh_pro_lifetime";
const usd = 1900;
const brl = 7900;

function matchesPrice(price) {
  return (
    price?.currency === "usd" &&
    price.type === "one_time" &&
    price.unit_amount === usd &&
    price.currency_options?.brl?.unit_amount === brl
  );
}

/** Stripe amounts are immutable. Transfer the lookup key when replacing a price. */
export async function ensureProLifetimePrice(stripe) {
  const { data } = await stripe(`/prices?active=true&lookup_keys[]=${lookup}&expand[]=data.currency_options`);
  const existing = data[0];
  if (matchesPrice(existing)) return existing;

  const price = await stripe("/prices", {
    currency: "usd",
    unit_amount: String(usd),
    "currency_options[brl][unit_amount]": String(brl),
    "expand[]": "currency_options",
    lookup_key: lookup,
    transfer_lookup_key: "true",
    ...(existing ? { product: existing.product } : { "product_data[name]": "OpenMesh Pro (lifetime)" }),
  });
  if (!matchesPrice(price)) throw new Error("Stripe did not return the configured lifetime amounts");
  return price;
}
