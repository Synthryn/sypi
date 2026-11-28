/** What a profile's numbers count: microseconds, bytes or samples. */
export type Unit = "us" | "bytes" | "samples";

export interface Frame {
  readonly name: string;
  /** File and line, or the library, when the profile says. */
  readonly where: string;
  /** Value spent in this frame itself, then in it and everything it called. */
  self: number;
  total: number;
  readonly children: Frame[];
}

export interface Profile {
  readonly unit: Unit;
  readonly root: Frame;
  /** The whole profile's value. */
  readonly total: number;
}

/** A profile file this plugin cannot read, or one with nothing in it. */
export class ProfileError extends Error {}

export const frame = (name: string, where = ""): Frame => ({
  name,
  where,
  self: 0,
  total: 0,
  children: [],
});

/** Builds a tree from stacks (root first), merging frames that share a name and place. */
export class Tree {
  readonly root = frame("(root)");
  private readonly index = new Map<Frame, Map<string, Frame>>();

  add(stack: readonly { name: string; where: string }[], value: number): void {
    if (value <= 0) return;
    let at = this.root;
    for (const part of stack) {
      let kids = this.index.get(at);
      if (!kids) this.index.set(at, (kids = new Map()));
      const key = `${part.name}\0${part.where}`;
      let next = kids.get(key);
      if (!next) {
        next = frame(part.name, part.where);
        kids.set(key, next);
        at.children.push(next);
      }
      at = next;
    }
    at.self += value;
  }

  finish(unit: Unit): Profile {
    return finish(this.root, unit);
  }
}

/** Fills in totals bottom-up. */
function settle(node: Frame): number {
  node.total = node.self;
  for (const child of node.children) node.total += settle(child);
  return node.total;
}

/** Fills in totals; a profile without any value is an error, not an empty table. */
export function finish(root: Frame, unit: Unit): Profile {
  const total = settle(root);
  if (total <= 0) throw new ProfileError("The profile has no samples.");
  return { unit, root, total };
}

export interface Row {
  readonly name: string;
  readonly where: string;
  readonly self: number;
  readonly total: number;
}

/**
 * Self and total value per function. A function's total counts each stack once however often it
 * recurses in it.
 */
export function functions(profile: Profile): Row[] {
  const rows = new Map<string, { name: string; where: string; self: number; total: number }>();
  const open = new Map<string, number>();
  const walk = (node: Frame) => {
    const key = `${node.name}\0${node.where}`;
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { name: node.name, where: node.where, self: 0, total: 0 }));
    row.self += node.self;
    const depth = open.get(key) ?? 0;
    if (depth === 0) row.total += node.total;
    open.set(key, depth + 1);
    for (const child of node.children) walk(child);
    open.set(key, depth);
  };
  for (const child of profile.root.children) walk(child);
  return [...rows.values()]
    .filter((row) => row.total > 0)
    .toSorted((a, b) => b.self - a.self || b.total - a.total || (a.name < b.name ? -1 : 1));
}

/** A share as text with one decimal ("12.3%"), computed in whole numbers. */
export function percent(value: number, total: number): string {
  const tenths = total <= 0 ? 0 : Math.round((value * 1000) / total);
  return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

export interface TreeLimits {
  /** Depth of the tree shown. */
  readonly depth: number;
  /** Frames under this many tenths of a percent of the total are left out. */
  readonly minTenths: number;
  readonly lines: number;
}

/**
 * The call tree as indented text. A frame with one child and no time of its own joins that child on
 * one line (`a > b > c`), so long call chains cost one line.
 */
export function callTree(profile: Profile, limits: TreeLimits): string {
  const out: string[] = [];
  const shown = (node: Frame) => (node.total * 1000) / profile.total >= limits.minTenths;
  const walk = (node: Frame, level: number) => {
    if (out.length >= limits.lines || level >= limits.depth) return;
    const names = [node.name];
    let tail = node;
    while (tail.self === 0 && tail.children.length === 1 && level + names.length < limits.depth) {
      tail = tail.children[0] as Frame;
      names.push(tail.name);
    }
    out.push(
      `${"  ".repeat(level)}${names.join(" > ")}  ${percent(tail.total, profile.total)}${tail.self > 0 && tail.children.length > 0 ? ` (self ${percent(tail.self, profile.total)})` : ""}`,
    );
    const kids = tail.children.filter(shown).toSorted((a, b) => b.total - a.total);
    for (const child of kids) walk(child, level + 1);
  };
  for (const child of profile.root.children.filter(shown).toSorted((a, b) => b.total - a.total))
    walk(child, 0);
  const hidden = out.length >= limits.lines;
  return hidden ? `${out.join("\n")}\n...` : out.join("\n");
}
