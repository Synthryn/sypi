import type { ClientState } from "../../state/client-store.ts";
import { selectToolCall } from "../../state/selectors.ts";

const NONE: readonly string[] = [];

/** The call a nested call id belongs to: `<parentCallId>::<n>` names child `n` of `<parentCallId>`. */
export function parentOf(id: string): string | undefined {
  const at = id.lastIndexOf("::");
  return at > 0 && /^\d+$/u.test(id.slice(at + 2)) ? id.slice(0, at) : undefined;
}

/** True when `id` is a nested call whose parent is known: it is drawn under the parent, not on its own. */
export function isNested(state: ClientState, id: string): boolean {
  const parent = parentOf(id);
  return parent !== undefined && selectToolCall(state, parent) !== undefined;
}

type Index = ReadonlyMap<string, readonly string[]>;
// One pass per revision of the calls table, shared by every card.
const indexes = new WeakMap<object, Index>();

function indexOf(calls: Readonly<Record<string, unknown>>): Index {
  const held = indexes.get(calls);
  if (held !== undefined) return held;
  const found = new Map<string, string[]>();
  for (const id in calls) {
    const parent = id.includes("::") ? parentOf(id) : undefined;
    if (parent === undefined) continue;
    const kids = found.get(parent);
    if (kids === undefined) found.set(parent, [id]);
    else kids.push(id);
  }
  for (const kids of found.values()) kids.sort((a, b) => position(a) - position(b));
  indexes.set(calls, found);
  return found;
}

const position = (id: string): number => Number(id.slice(id.lastIndexOf("::") + 2));

/** The nested calls of `id`, in call order; pair with `shallowEqualArray`. Each call is its own message. */
export function selectNested(state: ClientState, id: string): readonly string[] {
  return indexOf(state.entities.toolCalls).get(id) ?? NONE;
}
