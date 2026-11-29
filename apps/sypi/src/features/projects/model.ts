import type { ActivityBook } from "../home/activity.ts";

/** A folder the runtime has been opened in. */
export interface Project {
  readonly path: string;
  /** Milliseconds since the epoch of the latest time a session moved here. */
  readonly at: number;
  readonly pinned: boolean;
}

/** What is read from the folder itself, on demand. */
export interface FolderInfo {
  readonly exists: boolean;
  /** The checked-out git branch; `undefined` outside a repository. */
  readonly branch: string | undefined;
}

/** A project as a row shows it. */
export interface ProjectRow extends Project {
  readonly name: string;
  readonly current: boolean;
  readonly sessions: number;
  readonly info: FolderInfo | undefined;
}

/** The last path segment: the name a project goes by. */
export function nameOf(path: string): string {
  return (
    path
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? path
  );
}

export function parseProjects(text: string | undefined): Project[] {
  if (text === undefined) return [];
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry): Project[] => {
      const { path, at, pinned } = (entry ?? {}) as Record<string, unknown>;
      return typeof path === "string" && path !== "" && typeof at === "number"
        ? [{ path, at, pinned: pinned === true }]
        : [];
    });
  } catch {
    return [];
  }
}

/** Pinned first, then the most recently used. */
export const ordered = (list: readonly Project[]): Project[] =>
  list.toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);

/** Keeps every pinned project and the newest others, `size` in all (pinned ones never count out). */
function trim(list: readonly Project[], size: number): Project[] {
  const kept = ordered(list);
  const pinned = kept.filter((project) => project.pinned).length;
  return kept.slice(0, Math.max(size, pinned));
}

/** `path` used at `at`: moved to the top of the others, its pin kept. */
export function remember(
  list: readonly Project[],
  path: string,
  at: number,
  size: number,
): Project[] {
  const pinned = list.find((project) => project.path === path)?.pinned ?? false;
  return trim([{ path, at, pinned }, ...list.filter((project) => project.path !== path)], size);
}

export const togglePin = (list: readonly Project[], path: string): Project[] =>
  list.map((project) =>
    project.path === path ? { ...project, pinned: !project.pinned } : project,
  );

export const forget = (list: readonly Project[], path: string): Project[] =>
  list.filter((project) => project.path !== path);

/** The first list: where the sessions this client remembers ran. */
export function seed(book: ActivityBook, size: number): Project[] {
  const latest = new Map<string, number>();
  for (const { workspace, at } of Object.values(book)) {
    if (workspace !== undefined) latest.set(workspace, Math.max(at, latest.get(workspace) ?? 0));
  }
  return trim(
    [...latest].map(([path, at]) => ({ path, at, pinned: false })),
    size,
  );
}

/** How many remembered sessions ran in each folder. */
export function sessionCounts(book: ActivityBook): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { workspace } of Object.values(book)) {
    if (workspace !== undefined) counts.set(workspace, (counts.get(workspace) ?? 0) + 1);
  }
  return counts;
}

/** Rows for `list`, the ones matching every word of `query` in name, path or branch. */
export function rowsOf(
  list: readonly Project[],
  state: {
    readonly current: string | undefined;
    readonly info: Readonly<Record<string, FolderInfo>>;
    readonly counts: ReadonlyMap<string, number>;
  },
  query: string,
  limit: number,
): ProjectRow[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  return ordered(list)
    .map(
      (project): ProjectRow => ({
        ...project,
        name: nameOf(project.path),
        current: project.path === state.current,
        sessions: state.counts.get(project.path) ?? 0,
        info: state.info[project.path],
      }),
    )
    .filter((row) => {
      const hay = `${row.name} ${row.path} ${row.info?.branch ?? ""}`.toLowerCase();
      return words.every((word) => hay.includes(word));
    })
    .slice(0, limit);
}
