import type { ActionMeta } from "./registry.ts";

/**
 * Every action reachable by key must be reachable by pointer (a palette entry), and every pointer
 * entry must be reachable from the keyboard (a key or a slash name), unless `exceptions` carries a
 * written reason for that action id. Returns one line per violation; empty means the registry is
 * at parity.
 */
export function checkParity(
  specs: readonly ActionMeta[],
  exceptions: Readonly<Record<string, string>> = {},
): string[] {
  const problems: string[] = [];
  const ids = new Set(specs.map((spec) => spec.id));
  for (const spec of specs) {
    if (exceptions[spec.id] !== undefined) continue;
    const keyed = (spec.keys?.length ?? 0) > 0;
    const typed = (spec.slash?.length ?? 0) > 0;
    const pointer = spec.palette ?? true;
    if (keyed && !pointer)
      problems.push(`${spec.id} has keys but no pointer route (palette entry)`);
    if (pointer && !keyed && !typed) {
      problems.push(`${spec.id} has a palette entry but no key or slash name`);
    }
  }
  for (const [id, reason] of Object.entries(exceptions)) {
    if (!ids.has(id)) problems.push(`parity exception for unknown action ${id}`);
    else if (reason.trim().length === 0) problems.push(`parity exception for ${id} needs a reason`);
  }
  return problems;
}
