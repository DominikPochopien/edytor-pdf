/** Element at `index` (negative counts from the end); throws instead of returning undefined. */
export function item<T>(list: readonly T[], index: number): T {
  const value = list.at(index);
  if (value === undefined) {
    throw new RangeError(`No element at index ${index}`);
  }
  return value;
}
