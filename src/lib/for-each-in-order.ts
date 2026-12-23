/** Start each operation only after the previous one has completed successfully. */
export function forEachInOrder<T>(
  items: readonly T[],
  visit: (item: T, index: number) => Promise<void>,
) {
  return items.reduce(
    (previous, item, index) => previous.then(() => visit(item, index)),
    Promise.resolve(),
  );
}

/** Prepare one item while the previous save is in flight. Saves stay ordered,
 * and a bad next item must never leave its predecessor saving in the background. */
export async function prepareOneAhead<Item, Prepared>(
  items: readonly Item[],
  prepare: (item: Item) => Promise<Prepared>,
  save: (item: Prepared) => Promise<void>,
) {
  if (!items.length) return;
  let ready = await prepare(items[0]);
  for (let i = 1; i < items.length; i++) {
    const [saved, next] = await Promise.allSettled([save(ready), prepare(items[i])]);
    if (saved.status === "rejected") throw saved.reason;
    if (next.status === "rejected") throw next.reason;
    ready = next.value;
  }
  await save(ready);
}
