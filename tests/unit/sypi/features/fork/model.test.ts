import { describe, expect, it } from "vitest";
import type { LibrarySession } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { SessionForkLink } from "../../../../../apps/sypi/src/runtime/fork-control.ts";
import { arrange } from "../../../../../apps/sypi/src/features/library/order.ts";
import { sessionFamily } from "../../../../../apps/sypi/src/features/fork/model.ts";

const session = (id: string, sequence: number): LibrarySession => ({
  id,
  title: id,
  pinned: false,
  archived: false,
  profileId: "p1",
  sequence: String(sequence),
  revision: "1",
});
const link = (sessionId: string, parentSessionId: string): SessionForkLink => ({
  sessionId,
  parentSessionId,
  messageId: "assistant-x",
  excerpt: "",
});
const ids = (rows: readonly { readonly session: LibrarySession }[]): string[] =>
  rows.map((row) => row.session.id);

describe("session family", () => {
  const sessions = [
    session("a", 1),
    session("b", 2),
    session("c", 3),
    session("d", 4),
    session("z", 5),
  ];
  const links = [link("b", "a"), link("c", "a"), link("d", "b")];

  it("starts at the root of the current session and orders forks oldest first", () => {
    for (const current of ["a", "b", "d"]) {
      const rows = sessionFamily(sessions, links, current);
      expect(rows.map((row) => [row.session.id, row.depth])).toEqual([
        ["a", 0],
        ["b", 1],
        ["d", 2],
        ["c", 1],
      ]);
    }
  });

  it("is the session alone when it was never forked and has no forks", () => {
    expect(ids(sessionFamily(sessions, links, "z"))).toEqual(["z"]);
  });

  it("stops at an ancestor the catalogue does not list", () => {
    expect(
      ids(
        sessionFamily(
          sessions.filter((item) => item.id !== "a"),
          links,
          "d",
        ),
      ),
    ).toEqual(["b", "d"]);
  });

  it("survives forks that point at each other", () => {
    const loop = [link("a", "b"), link("b", "a")];
    expect(ids(sessionFamily(sessions, loop, "a")).toSorted()).toEqual(["a", "b"]);
  });
});

const untitled = (item: LibrarySession): string => item.title ?? "";
const byId = (...links: SessionForkLink[]) => new Map(links.map((item) => [item.sessionId, item]));

describe("arranging the library", () => {
  const sessions = [session("a", 1), session("b", 2), session("c", 3), session("z", 4)];

  it("puts forks under their parent and counts depth", () => {
    const { rows, depth } = arrange(
      sessions,
      "recent",
      untitled,
      byId(link("b", "a"), link("c", "b")),
    );
    expect(rows.map((item) => item.id)).toEqual(["z", "a", "b", "c"]);
    expect(rows.map((item) => depth.get(item.id))).toEqual([0, 0, 1, 2]);
  });

  it("lists forks of each other with no session above them instead of losing them", () => {
    const { rows } = arrange(sessions, "recent", untitled, byId(link("a", "b"), link("b", "a")));
    expect(rows.map((item) => item.id).toSorted()).toEqual(["a", "b", "c", "z"]);
  });

  it("leaves the order alone without forks", () => {
    expect(arrange(sessions, "recent", untitled, undefined).rows.map((item) => item.id)).toEqual([
      "z",
      "c",
      "b",
      "a",
    ]);
  });
});
