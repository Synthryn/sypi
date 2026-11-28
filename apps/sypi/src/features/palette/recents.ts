import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Where one profile's recents live: the text of one file, or nothing yet. */
export interface RecentsStorage {
  read(): string | undefined;
  write(text: string): void;
}

/** What the recents keep per entry: how often it was chosen and when last (ms since epoch). */
interface Use {
  count: number;
  last: number;
}

/** What the recents need of the settings. */
export interface RecentsPolicy {
  readonly keep: number;
  /** Days after which a use counts half. */
  readonly halfLifeDays: number;
}

const DAY = 86_400_000;

/** `scope:id` of a palette entry. */
export const recentKey = (scope: string, id: string): string => `${scope}:${id}`;

/** Splits a key made by `recentKey`; the id may itself contain colons. */
export function splitKey(key: string): { readonly scope: string; readonly id: string } {
  const at = key.indexOf(":");
  return { scope: key.slice(0, at), id: key.slice(at + 1) };
}

function parse(text: string | undefined): Map<string, Use> {
  const uses = new Map<string, Use>();
  if (text === undefined) return uses;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null) return uses;
    for (const [key, value] of Object.entries(raw)) {
      const use = value as Partial<Use> | null;
      if (
        typeof use?.count === "number" &&
        typeof use.last === "number" &&
        Number.isFinite(use.count) &&
        Number.isFinite(use.last)
      ) {
        uses.set(key, { count: use.count, last: use.last });
      }
    }
  } catch {
    // A damaged file is a fresh start; the next choice rewrites it.
  }
  return uses;
}

/** A use's weight now: each past choice counts `0.5 ^ (age / half-life)`, so frequent and recent both rise. */
const weight = (use: Use, now: number, halfLifeDays: number): number =>
  use.count * 0.5 ** (Math.max(0, now - use.last) / (halfLifeDays * DAY));

/** The palette's memory of what was chosen, per profile, loaded once and saved on every change. */
export interface Recents {
  /** The `limit` best entries of the profile, best first. */
  top(profile: string, limit: number, policy: RecentsPolicy): readonly string[];
  record(profile: string, key: string, policy: RecentsPolicy): void;
  clear(profile: string): void;
}

export function createRecents(
  storage: (profile: string) => RecentsStorage,
  now: () => number = Date.now,
): Recents {
  const loaded = new Map<string, Map<string, Use>>();
  const usesOf = (profile: string): Map<string, Use> => {
    let uses = loaded.get(profile);
    if (uses === undefined) {
      uses = parse(storage(profile).read());
      loaded.set(profile, uses);
    }
    return uses;
  };
  const save = (profile: string, uses: Map<string, Use>): void =>
    storage(profile).write(JSON.stringify(Object.fromEntries(uses)));
  return {
    top(profile, limit, policy) {
      const at = now();
      return [...usesOf(profile)]
        .map(([key, use]) => ({ key, score: weight(use, at, policy.halfLifeDays) }))
        .toSorted((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1))
        .slice(0, limit)
        .map(({ key }) => key);
    },
    record(profile, key, policy) {
      const uses = usesOf(profile);
      const at = now();
      const before = uses.get(key);
      // Past uses decay into the count, so the stored count is the weight as of `last`.
      uses.set(key, {
        count: (before === undefined ? 0 : weight(before, at, policy.halfLifeDays)) + 1,
        last: at,
      });
      if (uses.size > policy.keep) {
        const keep = [...uses]
          .toSorted(
            ([, a], [, b]) =>
              weight(b, at, policy.halfLifeDays) - weight(a, at, policy.halfLifeDays),
          )
          .slice(0, policy.keep);
        uses.clear();
        for (const [k, use] of keep) uses.set(k, use);
      }
      save(profile, uses);
    },
    clear(profile) {
      loaded.set(profile, new Map());
      save(profile, new Map());
    },
  };
}

/** Recents held in memory only: what a client without a state folder (a fixture) uses. */
export const memoryStorage = (): ((profile: string) => RecentsStorage) => {
  const texts = new Map<string, string>();
  return (profile) => ({
    read: () => texts.get(profile),
    write: (text) => void texts.set(profile, text),
  });
};

/** One private file per profile under `directory`, replaced whole so a crash never leaves half of it. */
export const fileStorage =
  (directory: string) =>
  (profile: string): RecentsStorage => {
    const path = join(directory, `${encodeURIComponent(profile)}.json`);
    return {
      read() {
        try {
          return readFileSync(path, "utf8");
        } catch {
          return undefined;
        }
      },
      write(text) {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const staged = `${path}.${process.pid}.tmp`;
        writeFileSync(staged, text, { mode: 0o600 });
        renameSync(staged, path);
      },
    };
  };
