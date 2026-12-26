import { describe, expect, it } from "vitest";
import type { LibrarySession, RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import type { SavedTurn } from "../../../../apps/sypi/src/runtime/turns-control.ts";
import { savedCheckpoints } from "../../../../apps/sypi/src/shell/workspace-checkpoints.ts";

const session = (id: string, sequence: string, archived = false): LibrarySession => ({
  id,
  title: id,
  pinned: false,
  archived,
  profileId: "p",
  sequence,
  revision: "1",
});
const edit = (path: string) => ({ tool: "edit", input: JSON.stringify({ path }) });
const turn = (
  prompt: string,
  answered: boolean,
  ...tools: SavedTurn["tools"][number][]
): SavedTurn => ({
  submissionId: "submission",
  prompt,
  answered,
  tools,
});

function library(turns: Record<string, readonly SavedTurn[]>, sessions: LibrarySession[]) {
  return {
    list: async () => sessions,
    recorded: {
      turns: async (id: string) => {
        const found = turns[id];
        if (found === undefined) throw new Error("gone");
        return found;
      },
    },
  } as unknown as RuntimeControl["library"];
}

describe("savedCheckpoints", () => {
  it("lists a stored session's file-changing turns newest first, numbered among those turns", async () => {
    const items = await savedCheckpoints(
      library(
        {
          a: [
            turn("explain\nmore", true),
            turn("stopped", false),
            turn("rename it", true, edit("a.ts"), edit("a.ts"), edit("b.ts")),
            turn("fix it", true, edit("c.ts"), { tool: "read", input: "{}" }),
          ],
        },
        [session("a", "5")],
      ),
    );
    expect(items).toEqual([
      { session: "a", turn: 2, title: "fix it", files: 1 },
      { session: "a", turn: 1, title: "rename it", files: 2 },
    ]);
  });

  it("covers the newest sessions only, ignores archived and unreadable ones", async () => {
    const turns = { new: [turn("x", true, edit("x.ts"))], old: [turn("y", true, edit("y.ts"))] };
    const items = await savedCheckpoints(
      library(turns, [
        session("old", "1"),
        session("new", "9"),
        session("gone", "7"),
        session("hidden", "8", true),
      ]),
    );
    expect(items.map((item) => item.session)).toEqual(["new", "old"]);
  });
});
