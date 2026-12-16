import { cardKind, filePathOf, parseCall } from "../features/tool-cards/model.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import type { SavedTurn } from "../runtime/turns-control.ts";

export interface SidebarCheckpoint {
  readonly session: string;
  readonly turn: number;
  readonly title: string;
  readonly files: number;
}

/** How many of the newest stored sessions the sidebar reads checkpoints from. */
const SAVED_SESSIONS = 5;

/** The distinct files a turn's finished edits and writes changed. */
function filesOf(turn: SavedTurn): number {
  const files = new Set<string>();
  turn.tools.forEach(({ tool, input }, at) => {
    const kind = cardKind({ name: tool });
    if (kind === "edit" || kind === "write")
      files.add(filePathOf(kind, parseCall(tool, input)) || String(at));
  });
  return files.size;
}

/** Checkpoints of the newest stored sessions, newest turn first within each session. */
export async function savedCheckpoints(
  library: RuntimeControl["library"],
): Promise<readonly SidebarCheckpoint[]> {
  const recorded = library?.recorded;
  if (library === undefined || recorded === undefined) return [];
  const newest = (await library.list())
    .filter((session) => !session.archived)
    .toSorted((a, b) => (BigInt(b.sequence) > BigInt(a.sequence) ? 1 : -1))
    .slice(0, SAVED_SESSIONS);
  const found = await Promise.all(
    newest.map(async (session): Promise<SidebarCheckpoint[]> => {
      try {
        const turns = await recorded.turns(session.id);
        // Checkpoints are numbered in order: a stopped or text-only prompt earns none.
        const items = turns
          .map((turn) => ({
            session: session.id,
            turn: 0,
            title: turn.prompt.split("\n")[0]?.trim() ?? "",
            files: filesOf(turn),
          }))
          .filter((item) => item.files > 0)
          .map((item, at) => ({ ...item, turn: at + 1 }));
        return items.toReversed();
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}
