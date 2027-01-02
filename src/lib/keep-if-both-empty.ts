/**
 * The value to store when an answer arrives: `prev` when both it and `next`
 * are empty, `next` otherwise.
 *
 * AQU-2655, decision 0013 ("one user action is one state transition"): a read
 * that comes back empty builds a new empty array, map or set, and storing it
 * over the empty one already held is a state change to React. In the
 * workspace that is a render of the whole component to show the same nothing,
 * once per such read on every file open. Non-empty answers are not compared:
 * that is each caller's own rule.
 */
type Emptiable = readonly unknown[] | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>

function isEmpty(value: Emptiable): boolean {
  return Array.isArray(value) ? value.length === 0 : (value as ReadonlyMap<unknown, unknown>).size === 0
}

export function keepIfBothEmpty<T extends Emptiable>(prev: T, next: T): T {
  return prev !== next && isEmpty(prev) && isEmpty(next) ? prev : next
}
