import { isKnownSlot, PROTECTED_SLOTS } from "./ids.ts";

/** The two presentations of the client: the same features, drawn differently. */
export type UiMode = "full" | "minimal" | "zen";

/** How a `ui.mode` value draws its surfaces: inline as Minimal does, Zen as Full does. */
export const drawnAs = (mode: UiMode | "inline"): UiMode =>
  mode === "inline" ? "minimal" : mode === "zen" ? "full" : mode;

/** What a contributor draws (a view, or the data a surface such as the status line reads); `props` are whatever the surface passes to `<Slot props>`. */
export type SlotRender = (props: never) => unknown;

type SlotOp =
  /** Draw in addition to the default (`before` or `after` it, default `after`). */
  | { readonly kind: "add"; readonly placement?: "before" | "after" }
  /** Draw instead of the default; the highest priority replacement wins. */
  | { readonly kind: "replace" }
  /** Hide the default of this slot, and any addition of lower priority. */
  | { readonly kind: "remove" }
  /** Draw this slot's default inside another slot. */
  | { readonly kind: "move"; readonly to: string };

interface ContributionSpec {
  readonly slot: string;
  /** Who contributes; stable across reloads. `default` is reserved for built-ins. */
  readonly owner: string;
  readonly op: SlotOp;
  /** Required by `add` and `replace`. */
  readonly render?: SlotRender;
  /** Higher wins a conflict and draws first among adds. Default 0. */
  readonly priority?: number;
  /** The presentation it applies to; both when omitted. An owner may register one per mode. */
  readonly mode?: UiMode;
}

export interface ResolvedItem {
  readonly owner: string;
  readonly kind: "default" | "add" | "replace" | "moved";
  readonly render: SlotRender;
}

/** A live contribution. Callbacks bound to it stop working once it is removed or superseded. */
export interface Registration {
  readonly slot: string;
  readonly owner: string;
  readonly generation: number;
  /** False after `dispose`, `removeOwner`, `restoreDefaultLayout` or a newer registration by the same owner. */
  readonly active: boolean;
  /** Swap what it draws; ignored (returns false) when no longer active. */
  update(render: SlotRender): boolean;
  /** Wrap an async callback: it does nothing when it fires after this registration ended. */
  guard<A extends unknown[]>(callback: (...args: A) => void): (...args: A) => void;
  dispose(): void;
}

type RegisterResult =
  | { readonly ok: true; readonly registration: Registration }
  | { readonly ok: false; readonly reason: string };

interface Entry extends Omit<ContributionSpec, "render" | "priority"> {
  render: SlotRender | undefined;
  readonly generation: number;
  readonly priority: number;
}

export interface SlotRegistry {
  /**
   * Declare the default contribution of a slot or, with a trailing `.`, of every slot under that
   * prefix. Without `mode` it serves both presentations; a default declared for one mode wins
   * there over any shared one, exact or prefix.
   */
  declare(slot: string, render: SlotRender, mode?: UiMode | readonly UiMode[]): void;
  register(spec: ContributionSpec): RegisterResult;
  removeOwner(owner: string): number;
  /** Drop every contribution: all surfaces draw their defaults again. */
  restoreDefaultLayout(): void;
  /** What the slot draws in `mode` (default `full`). */
  resolve(slot: string, mode?: UiMode): readonly ResolvedItem[];
  /** Changes whenever any registration or default changes; the `slot` argument is for future narrowing. */
  generation(slot: string): number;
  subscribe(listener: () => void): () => void;
  /** Slots under `prefix` that only contributions fill (no declared default), sorted by id. */
  contributedUnder(prefix: string): readonly string[];
  /** Contributors of a slot, winners first; for the Settings screen. */
  contributors(slot: string): readonly { owner: string; op: SlotOp; priority: number }[];
}

// Code-unit order: a locale collator loads ICU data (~8 ms) on the first frame.
const ownerOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const compare = (a: Entry, b: Entry): number =>
  b.priority - a.priority || ownerOrder(a.owner, b.owner) || a.generation - b.generation;

const key = (slot: string, owner: string, mode: UiMode | undefined) =>
  `${slot}\u0000${owner}\u0000${mode ?? ""}`;
const MODES = [undefined, "full", "minimal", "zen"] as const;
const defaultKey = (slot: string, mode: UiMode | undefined) => `${mode ?? ""}\u0000${slot}`;

const drawn = (entry: Entry): ResolvedItem[] =>
  entry.render === undefined ? [] : [{ owner: entry.owner, kind: "add", render: entry.render }];

export function createSlotRegistry(): SlotRegistry {
  const defaults = new Map<string, SlotRender>();
  /** One live record per (slot, owner): registering again supersedes the earlier one. */
  const records = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let counter = 0;
  let version = 0;

  const bump = () => {
    version = ++counter;
    for (const listener of listeners) listener();
  };
  const declaredFor = (slot: string, mode: UiMode | undefined): SlotRender | undefined => {
    const exact = defaults.get(defaultKey(slot, mode));
    if (exact !== undefined) return exact;
    const scope = defaultKey("", mode);
    let best: string | undefined;
    for (const declared of defaults.keys()) {
      if (!declared.startsWith(scope)) continue;
      const prefix = declared.slice(scope.length);
      if (prefix.endsWith(".") && slot.startsWith(prefix) && prefix.length > (best?.length ?? 0)) {
        best = prefix;
      }
    }
    return best === undefined ? undefined : defaults.get(defaultKey(best, mode));
  };
  const defaultFor = (slot: string, mode: UiMode): SlotRender | undefined =>
    declaredFor(slot, mode) ?? declaredFor(slot, undefined);

  const resolve = (slot: string, mode: UiMode): readonly ResolvedItem[] => {
    const live = [...records.values()].filter((r) => r.mode === undefined || r.mode === mode);
    const forSlot = (id: string, kind: SlotOp["kind"]): Entry[] =>
      live.filter((r) => r.slot === id && r.op.kind === kind).toSorted(compare);
    const own = defaultFor(slot, mode);
    const replacement = forSlot(slot, "replace")[0];
    const items: ResolvedItem[] = [];
    if (replacement?.render !== undefined) {
      items.push({ owner: replacement.owner, kind: "replace", render: replacement.render });
    } else if (own !== undefined && forSlot(slot, "remove").length === 0) {
      const moved = live.some((r) => r.slot === slot && r.op.kind === "move");
      if (!moved) items.push({ owner: "default", kind: "default", render: own });
    }
    // Defaults other slots handed over to this one; the strongest move per source wins.
    const sources = new Set(
      live.filter((r) => r.op.kind === "move" && r.op.to === slot).map((r) => r.slot),
    );
    for (const source of [...sources].toSorted()) {
      const winner = forSlot(source, "move")[0];
      const render = defaultFor(source, mode);
      if (winner !== undefined && winner.op.kind === "move" && winner.op.to === slot && render) {
        if (forSlot(source, "remove").length === 0 && forSlot(source, "replace").length === 0) {
          items.push({ owner: winner.owner, kind: "moved", render });
        }
      }
    }
    // A removal or replacement outranks what is added below its priority (a full-screen page hides the lot).
    const outranking = Math.max(
      ...[...forSlot(slot, "remove"), ...forSlot(slot, "replace")].map((r) => r.priority),
      -Infinity,
    );
    const adds = forSlot(slot, "add").filter((r) => r.priority >= outranking);
    const before = adds.filter((r) => r.op.kind === "add" && r.op.placement === "before");
    const after = adds.filter((r) => !before.includes(r));
    return [...before.flatMap(drawn), ...items, ...after.flatMap(drawn)];
  };

  const cache = new Map<string, { version: number; items: readonly ResolvedItem[] }>();

  return {
    declare(slot, render, mode) {
      for (const each of Array.isArray(mode) ? mode : [mode])
        defaults.set(defaultKey(slot, each), render);
      bump();
    },
    register(spec) {
      if (spec.owner === "" || spec.owner === "default") {
        return { ok: false, reason: `"${spec.owner}" is not a valid owner` };
      }
      if (!isKnownSlot(spec.slot)) return { ok: false, reason: `unknown slot ${spec.slot}` };
      if (spec.op.kind === "move" && !isKnownSlot(spec.op.to)) {
        return { ok: false, reason: `unknown slot ${spec.op.to}` };
      }
      if (
        (spec.op.kind === "remove" || spec.op.kind === "move") &&
        PROTECTED_SLOTS.includes(spec.slot)
      ) {
        return { ok: false, reason: `${spec.slot} is protected and cannot be ${spec.op.kind}d` };
      }
      if ((spec.op.kind === "add" || spec.op.kind === "replace") && spec.render === undefined) {
        return { ok: false, reason: `${spec.op.kind} needs something to draw` };
      }
      const record: Entry = {
        ...spec,
        render: spec.render,
        generation: ++counter,
        priority: spec.priority ?? 0,
      };
      const id = key(spec.slot, spec.owner, spec.mode);
      records.set(id, record);
      bump();
      const current = () => records.get(id) === record;
      const registration: Registration = {
        slot: spec.slot,
        owner: spec.owner,
        generation: record.generation,
        get active() {
          return current();
        },
        update(render) {
          if (!current()) return false;
          record.render = render;
          bump();
          return true;
        },
        guard:
          (callback) =>
          (...args) => {
            if (current()) callback(...args);
          },
        dispose() {
          if (!current()) return;
          records.delete(id);
          bump();
        },
      };
      return { ok: true, registration };
    },
    removeOwner(owner) {
      let count = 0;
      for (const [k, record] of records) {
        if (record.owner === owner) {
          records.delete(k);
          count++;
        }
      }
      if (count > 0) bump();
      return count;
    },
    restoreDefaultLayout() {
      if (records.size === 0) return;
      records.clear();
      bump();
    },
    resolve(slot, mode = "full") {
      const cached = `${mode}\u0000${slot}`;
      const hit = cache.get(cached);
      if (hit?.version === version) return hit.items;
      const items = resolve(slot, mode);
      cache.set(cached, { version, items });
      return items;
    },
    generation: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    contributedUnder: (prefix) =>
      [
        ...new Set(
          [...records.values()]
            .filter((r) => r.slot.startsWith(prefix) && r.render !== undefined)
            .map((r) => r.slot),
        ),
      ]
        .filter((slot) => !MODES.some((mode) => defaults.has(defaultKey(slot, mode))))
        .toSorted((a, b) => a.localeCompare(b)),
    contributors: (slot) =>
      [...records.values()]
        .filter((r) => r.slot === slot)
        .toSorted(compare)
        .map((r) => ({ owner: r.owner, op: r.op, priority: r.priority })),
  };
}
