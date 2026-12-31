import { expect, it } from "vitest";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { withFolders, type Window } from "./folder-runs.fixture.ts";

// A client that attaches after a restart draws the newest turns from the snapshot and the older ones
// from the history pages: a saved call must read the same in both.

type Row = Record<string, unknown>;

const FIELDS = ["id", "status", "title", "tool", "input", "content", "noResult", "exitCode"];
const shownOf = (row: Row): Row =>
  Object.fromEntries(FIELDS.flatMap((key) => (row[key] === undefined ? [] : [[key, row[key]]])));

/** The calls on the newest history page of the only session of the window's folder. */
async function historyCalls(window: Window): Promise<Row[]> {
  const listed = await window.rpc("client.session.catalog.page", {
    query: { ...DEFAULT_SESSION_CATALOG_QUERY },
  });
  const [session] = listed["sessions"] as ControlObject[];
  const page = await window.rpc("client.session.history.page", {
    ...(session?.["identity"] as ControlObject),
    profileId: session?.["profileId"] ?? null,
    limit: 8,
  });
  return (page["entries"] as Row[]).flatMap((part) =>
    ((part["tools"] ?? []) as Row[]).map(shownOf),
  );
}

it.each(["a", "b"] as const)(
  "a window opened in folder %s after a restart in folder a is sent its saved calls as the history pages send them",
  async (name) => {
    await withFolders(async ({ folders, window, restart }) => {
      const before = await window("window-before", folders[name]);
      await expect(before.run("read:f.txt")).resolves.toBe("completed");
      await expect(before.run(`edit:${name}`)).resolves.toBe("completed");
      await restart(folders.a);
      const after = await window("window-after", folders[name]);
      const calls = (after.opened["transcript"] as Row[])
        .filter((row) => row["kind"] === "tool")
        .map(shownOf);
      expect(calls).toMatchObject([
        { tool: "read", status: "completed", content: `text of folder ${name}\n` },
        { tool: "edit", status: "completed", content: "f.txt · +1 / -1 · collapsed diff" },
      ]);
      expect(JSON.parse(calls[1]?.["input"] as string)).toMatchObject({
        path: "f.txt",
        diff: expect.stringContaining("+edited"),
      });
      expect(calls).toEqual(await historyCalls(after));
    });
  },
);
