import type { SypiConfig } from "../../config/schema.ts";
import type { IconId } from "../../theme/tokens.ts";

/**
 * Something a menu can be opened on: a message, a tool card, a code block, a path, a link, or a
 * kind a plugin invents. `payload` is whatever that kind's entries need to do their work.
 */
export interface TargetRef<P = unknown> {
  readonly kind: string;
  readonly payload: P;
}

/** What an entry gets when the menu is built or an item is chosen. */
export interface MenuServices {
  readonly config: SypiConfig;
  /** Puts text on the terminal's clipboard. */
  readonly copy: (text: string) => void;
  /** Reads the terminal's clipboard as text; absent where nothing can be read. */
  readonly readText?: () => Promise<string>;
}

/** One item the menu may offer. `id` is what the "hidden items" setting names. */
export interface MenuEntry<P = never> {
  /** `<area>.<item>`; unique. */
  readonly id: string;
  /** The kind of target the item applies to. */
  readonly target: string;
  /** The text of the item. An empty label leaves the item out. */
  readonly label: (target: TargetRef<P>, services: MenuServices) => string;
  /** The icon before the item's text; none leaves the column out unless another item has one. */
  readonly icon?: IconId;
  /** Semantic tone; `"danger"` styles destructive items (Delete, Remove, Stop) in `text-danger`. */
  readonly tone?: "default" | "danger";
  /** Items of one group sit together; a rule separates groups. Default `"main"`. */
  readonly group?: string;
  /** Smaller first within the target. Default 0. */
  readonly order?: number;
  /** A caption drawn above the first item of the group (a package's name); empty or absent draws none. */
  readonly heading?: (target: TargetRef<P>, services: MenuServices) => string;
  /** False leaves the item out. */
  readonly when?: (target: TargetRef<P>, services: MenuServices) => boolean;
  /** Does the work; a returned promise that rejects is reported in the transcript. */
  readonly run: (target: TargetRef<P>, services: MenuServices) => void | Promise<void>;
}

/** Further targets that always come with one: a tool card comes with its message. */
type Deriver<P = never> = (target: TargetRef<P>) => readonly TargetRef[];

/** One item as the menu draws it. */
export interface ResolvedItem {
  /** Unique within the menu: the entry id plus the position of its target. */
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly icon?: IconId;
  readonly tone?: "default" | "danger";
  readonly group: string;
  /** The caption of the item's group, when it has one. */
  readonly heading?: string;
  readonly run: () => void | Promise<void>;
}

export interface ContextMenuRegistry {
  /** Adds an item; the returned function removes it. A duplicate id throws. */
  register<P>(entry: MenuEntry<P>): () => void;
  /** Adds targets that come with every target of `kind`; the returned function removes it. */
  derive<P>(kind: string, deriver: Deriver<P>): () => void;
  /** The target and everything derived from it, the target first. */
  expand(target: TargetRef, seen?: ReadonlySet<string>): readonly TargetRef[];
  /** The items for a chain of targets, in drawing order, with hidden and empty ones left out. */
  resolve(targets: readonly TargetRef[], services: MenuServices): readonly ResolvedItem[];
}

/** The ids the "hidden items" setting names. */
function hiddenIds(setting: string): ReadonlySet<string> {
  return new Set(
    setting
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== ""),
  );
}

const keyOf = (target: TargetRef): string => `${target.kind}:${JSON.stringify(target.payload)}`;

export function createRegistry(): ContextMenuRegistry {
  const entries = new Map<string, MenuEntry<unknown>>();
  const derivers = new Map<string, Set<Deriver<unknown>>>();

  const registry: ContextMenuRegistry = {
    register<P>(entry: MenuEntry<P>) {
      if (entries.has(entry.id))
        throw new Error(`context menu item already registered: ${entry.id}`);
      const stored = entry as unknown as MenuEntry<unknown>;
      entries.set(entry.id, stored);
      return () => void (entries.get(entry.id) === stored && entries.delete(entry.id));
    },
    derive<P>(kind: string, deriver: Deriver<P>) {
      const stored = deriver as unknown as Deriver<unknown>;
      const set = derivers.get(kind) ?? new Set<Deriver<unknown>>();
      set.add(stored);
      derivers.set(kind, set);
      return () => void set.delete(stored);
    },
    expand(target, seen = new Set()) {
      const key = keyOf(target);
      if (seen.has(key)) return [];
      const visited = new Set(seen).add(key);
      const out: TargetRef[] = [target];
      for (const deriver of derivers.get(target.kind) ?? []) {
        for (const next of deriver(target)) {
          for (const found of registry.expand(next, visited)) {
            if (!out.some((have) => keyOf(have) === keyOf(found))) out.push(found);
          }
        }
      }
      return out;
    },
    resolve(targets, services) {
      const hidden = hiddenIds(services.config.contextMenu.hiddenItems);
      const items: ResolvedItem[] = [];
      targets.forEach((target, at) => {
        const own = [...entries.values()]
          .filter((entry) => entry.target === target.kind && !hidden.has(entry.id))
          .toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
        for (const entry of own) {
          if (entry.when !== undefined && !entry.when(target, services)) continue;
          const label = entry.label(target, services);
          if (label === "") continue;
          const heading = entry.heading?.(target, services) ?? "";
          items.push({
            key: `${entry.id}#${at}`,
            id: entry.id,
            label,
            ...(entry.icon === undefined ? {} : { icon: entry.icon }),
            ...(entry.tone === undefined ? {} : { tone: entry.tone }),
            group: `${at}:${entry.group ?? "main"}`,
            ...(heading === "" ? {} : { heading }),
            run: () => entry.run(target, services),
          });
        }
      });
      return items;
    },
  };
  return registry;
}
