import { cardKind, filePathOf, parseCall } from "../features/tool-cards/model.ts";
import type { RuntimeControl } from "../runtime/control.ts";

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
        // A prompt stopped before any reply is not a turn: the next prompt takes its number.
        let number = 0;
        let answered = true;
        const items = turns.map((turn) => {
          number += answered ? 1 : 0;
          answered = turn.answered;
          return {
            session: session.id,
            turn: number,
            title: turn.prompt.split("\n")[0]?.trim() ?? "",
            files: filesOf(turn),
          };
        });
        return items.filter((item) => item.files > 0).toReversed();
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}
