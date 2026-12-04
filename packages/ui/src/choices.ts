/**
 * Adds or removes one value from a multi-choice field and returns the values in the order of
 * `order`, so saved profiles do not depend on the order the user clicked the chips.
 */
export function toggleChoice<T>(
  list: readonly T[] | undefined,
  value: T,
  on: boolean,
  order: readonly T[],
): T[] {
  const next = new Set(list ?? []);
  if (on) next.add(value);
  else next.delete(value);
  return order.filter((item) => next.has(item));
}
