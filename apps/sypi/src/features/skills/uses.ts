import { join } from "node:path";
import { fileStorage, type RecentsStorage } from "../palette/recents.ts";

/** How many times each skill was invoked, per profile; loaded once and saved on every change. */
export interface SkillUses {
  /** The counts of `profile`, by skill id. */
  counts(profile: string): Readonly<Record<string, number>>;
  /** Counts one more use of each skill in `ids`. */
  record(profile: string, ids: readonly string[]): void;
}

function parse(text: string | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  if (text === undefined) return counts;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null) return counts;
    for (const [id, count] of Object.entries(raw)) {
      if (typeof count === "number" && Number.isInteger(count) && count > 0) counts.set(id, count);
    }
  } catch {
    // A damaged file is a fresh start; the next use rewrites it.
  }
  return counts;
}

export function createSkillUses(storage: (profile: string) => RecentsStorage): SkillUses {
  const loaded = new Map<string, Map<string, number>>();
  const of = (profile: string): Map<string, number> => {
    let counts = loaded.get(profile);
    if (counts === undefined) {
      counts = parse(storage(profile).read());
      loaded.set(profile, counts);
    }
    return counts;
  };
  return {
    counts: (profile) => Object.fromEntries(of(profile)),
    record(profile, ids) {
      if (ids.length === 0) return;
      const counts = of(profile);
      for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
      try {
        storage(profile).write(JSON.stringify(Object.fromEntries(counts)));
      } catch {
        // The count stays in memory; a full disk must not fail a sent message.
      }
    },
  };
}

const byHome = new Map<string, SkillUses>();

/** The counts kept under `home`; one per home, so the composer that counts and the page that shows agree. */
export function skillUsesIn(home: string): SkillUses {
  let uses = byHome.get(home);
  if (uses === undefined) {
    uses = createSkillUses(fileStorage(join(home, "skill-uses")));
    byHome.set(home, uses);
  }
  return uses;
}
