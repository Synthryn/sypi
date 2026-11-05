export interface FileChange {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

/** The runtime's edit-tool summary line, e.g. `src/a.ts · +3 / -1 · collapsed diff`. */
const FILE_CHANGE = /^(.*) · \+(\d+) \/ -(\d+) · collapsed diff$/u;

/** Per-file totals from the edit summaries already in the transcript; nothing is invented. */
export function deriveFileChanges(
  transcript: readonly { readonly kind: string; readonly content: string }[],
): readonly FileChange[] {
  const totals = new Map<string, { added: number; removed: number }>();
  for (const entry of transcript) {
    if (entry.kind !== "tool") continue;
    const match = FILE_CHANGE.exec(entry.content);
    if (match?.[1] === undefined) continue;
    const total = totals.get(match[1]) ?? { added: 0, removed: 0 };
    total.added += Number(match[2]);
    total.removed += Number(match[3]);
    totals.set(match[1], total);
  }
  return [...totals].map(([path, { added, removed }]) => ({
    path,
    added,
    removed,
  }));
}
