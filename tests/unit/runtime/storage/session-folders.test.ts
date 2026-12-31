import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  type SessionCatalogRow,
} from "../../../../packages/protocol/src/session-catalog.ts";
import {
  openJournal,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";

const collection = { runtimeId: "runtime", historyId: "history", clientId: "client" };
const A = { directory: "/work/a", unrecorded: true } as const;
const B = { directory: "/work/b", unrecorded: false } as const;

async function withJournal(run: (journal: PrivateJournal) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-folders-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    await run(journal);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function chat(journal: PrivateJournal, sessionId: string, cwd?: string, profileId = "p") {
  const identity = { runtimeId: collection.runtimeId, historyId: collection.historyId, sessionId };
  const scope = { identity, clientId: collection.clientId, submissionId: "first", profileId };
  await journal.admit({ scope, payload: { text: "turn" } });
  await journal.recordSessionHome(identity, profileId);
  await journal.writeSessionState(identity, profileId, JSON.stringify({ version: 1, cwd }));
}

async function listed(journal: PrivateJournal, folder: string): Promise<string[]> {
  const rows: SessionCatalogRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await journal.pageSessionCatalog(
      collection,
      DEFAULT_SESSION_CATALOG_QUERY,
      cursor,
      folder,
    );
    rows.push(...page.sessions);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return rows.map((row) => row.identity.sessionId).toSorted();
}

it("a folder resumes its own newest chat of a profile even when the profile's newest is elsewhere", async () => {
  await withJournal(async (journal) => {
    await chat(journal, "older-in-b", B.directory);
    await chat(journal, "unrecorded");
    await chat(journal, "newest-in-a", A.directory);
    expect(await journal.latestSessionOf(collection, "p", B)).toBe("older-in-b");
    expect(await journal.latestSessionOf(collection, "p", A)).toBe("newest-in-a");
    // A folder other than the launch folder never takes a chat that recorded no folder.
    expect(await journal.latestSessionOf(collection, "p", { ...B, directory: "/work/c" })).toBe(
      undefined,
    );
    expect(
      await journal.latestSessionOf(collection, "p", { directory: "/work/c", unrecorded: true }),
    ).toBe("unrecorded");
  });
});

it("the catalogue pages a folder's chats and those that recorded none, and a cursor works only in its folder", async () => {
  await withJournal(async (journal) => {
    const inA = Array.from({ length: 34 }, (_, index) => `a-${String(index).padStart(2, "0")}`);
    const inB = Array.from({ length: 34 }, (_, index) => `b-${String(index).padStart(2, "0")}`);
    for (const [index, id] of inA.entries()) {
      await chat(journal, id, A.directory);
      await chat(journal, inB[index] ?? "", B.directory);
    }
    await chat(journal, "unrecorded");
    expect(await listed(journal, B.directory)).toEqual([...inB, "unrecorded"].toSorted());
    expect(await listed(journal, A.directory)).toEqual([...inA, "unrecorded"].toSorted());
    const first = await journal.pageSessionCatalog(
      collection,
      DEFAULT_SESSION_CATALOG_QUERY,
      undefined,
      B.directory,
    );
    expect(first.nextCursor).toEqual(expect.any(String));
    await expect(
      journal.pageSessionCatalog(
        collection,
        DEFAULT_SESSION_CATALOG_QUERY,
        first.nextCursor ?? undefined,
        A.directory,
      ),
    ).rejects.toMatchObject({ name: "TypeError" });
  });
});

it("the catalogue marks the chats a private run started, and only those", async () => {
  await withJournal(async (journal) => {
    await chat(journal, "ordinary", A.directory);
    await chat(journal, "hidden", A.directory);
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "hidden" };
    const state = { version: 1, cwd: A.directory, private: true };
    await journal.writeSessionState(identity, "p", JSON.stringify(state));
    const page = await journal.pageSessionCatalog(collection, DEFAULT_SESSION_CATALOG_QUERY);
    expect(page.sessions.map((row) => [row.identity.sessionId, row.private])).toEqual([
      ["hidden", true],
      ["ordinary", undefined],
    ]);
  });
});

it("a private or an archived chat is never the one a folder resumes", async () => {
  await withJournal(async (journal) => {
    const idOf = (sessionId: string) => ({
      runtimeId: collection.runtimeId,
      historyId: collection.historyId,
      sessionId,
    });
    const mark = (sessionId: string, state: object) =>
      journal.writeSessionState(
        idOf(sessionId),
        "p",
        JSON.stringify({ version: 1, cwd: A.directory, ...state }),
      );
    await chat(journal, "ordinary", A.directory);
    await chat(journal, "archived", A.directory);
    await chat(journal, "private", A.directory);
    await mark("private", { private: true });
    // One that was only given a model counts as the last one touched.
    const model = { credentialReference: "c", modelReference: "m" };
    await mark("empty-private", { private: true, model });
    expect(await journal.latestSessionOf(collection, "p", A)).toBe("archived");
    await journal.updateSessionMetadata({ ...collection, clientId: null }, idOf("archived"), "0", {
      title: null,
      pinned: false,
      archived: true,
    });
    expect(await journal.latestSessionOf(collection, "p", A)).toBe("ordinary");
    expect(await journal.latestSessionOf(collection, "p")).toBe("ordinary");
  });
});

it("deleting a chat that was opened and never used drops its folder and model too", async () => {
  await withJournal(async (journal) => {
    const identity = {
      runtimeId: collection.runtimeId,
      historyId: collection.historyId,
      sessionId: "unused",
    };
    const state = JSON.stringify({ version: 1, cwd: A.directory, private: true });
    await journal.writeSessionState(identity, "p", state);
    expect(await journal.deleteSession(identity)).toEqual({ status: "not-found" });
    expect(await journal.readSessionState(identity)).toBeUndefined();
  });
});
