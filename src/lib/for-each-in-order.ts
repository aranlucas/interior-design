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
