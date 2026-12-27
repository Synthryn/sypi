import { readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as privateFiles from "../../../../packages/runtime/src/storage/private-files.ts";
import type { ConversationScope } from "../../../../packages/runtime/src/storage/journal.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";
import {
  type RecordedServiceFixture,
  recordedServiceFixture,
} from "../../../helpers/recorded-service.ts";

vi.mock(import("../../../../packages/runtime/src/storage/private-files.ts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readPrivateJson: vi.fn<typeof actual.readPrivateJson>(actual.readPrivateJson),
  };
});

/** Runs after every conversation text page any journal reads, before the reader continues. */
const afterPage = vi.hoisted(() => ({ run: (_scope: ConversationScope) => {} }));
vi.mock(import("../../../../packages/runtime/src/storage/journal.ts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    openJournal: async (path) => {
      const journal = await actual.openJournal(path);
      return new Proxy(journal, {
        get: (target, key) =>
          key === "pageConversationText"
            ? async (...args: Parameters<typeof target.pageConversationText>) => {
                const page = await target.pageConversationText(...args);
                afterPage.run(args[0]);
                return page;
              }
            : Reflect.get(target, key),
      });
    },
  };
});

const clientId = "private-user";

/** Admits `count` turns in `sessionId`, each with a round text and a closing reply; saves views for those `saved` keeps. */
async function seedTurns(
  f: RecordedServiceFixture,
  sessionId: string,
  count: number,
  saved: (index: number) => boolean = () => true,
) {
  const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
  const identity = { ...f.identity, sessionId };
  await f.journal.recordSessionHome(identity, profileId);
  const views = openSessionViewStore(f);
  const turns: { submissionId: string; save: () => void }[] = [];
  for (let index = 0; index < count; index++) {
    const submissionId = `turn-${index.toString().padStart(4, "0")}`;
    const scope = { identity, clientId, submissionId, profileId };
    await f.journal.admit({ scope, payload: { text: `ask ${index}` } });
    for (const recordId of ["round", "closing"])
      await f.journal.conversation.appendRecord({
        ...scope,
        recordId,
        kind: "assistant-message",
        content: { text: `${recordId} ${index}` },
        provider: { providerId: "offline", accountBindingId: "offline" },
      });
    const submission = await f.journal.readSubmission(scope);
    if (!submission) throw new Error("missing admission");
    const save = () =>
      expect(
        views.saveSessionView({
          ...scope,
          sequence: submission.admissionSequence,
          status: "completed",
          text: `closing ${index}`,
          journal: submission,
        }),
      ).toBe("saved");
    if (saved(index)) save();
    turns.push({ submissionId, save });
  }
  return { identity, turns };
}

/** The assistant-side rows of a transcript, in order. */
function assistantRows(transcript: readonly { kind: string; content: string }[]) {
  return transcript.filter((entry) => entry.kind === "assistant").map((entry) => entry.content);
}

it("a window shows each turn's round text before its saved reply, for every visible turn", async () => {
  const f = await recordedServiceFixture("view-window-content", "client.session.open");
  try {
    await seedTurns(f, "many-turns", 40);
    const opened = await f.peer.openSession("many-turns");
    // The window keeps the last 32 rows: 16 turns, each its round text, then its closing reply once.
    const expected = Array.from({ length: 16 }, (_, offset) => offset + 24).flatMap((index) => [
      `round ${index}`,
      `closing ${index}`,
    ]);
    expect(assistantRows(opened.runtime.transcript)).toEqual(expected);
  } finally {
    await f.close();
  }
});

it("opening a session reads each saved view a bounded number of times, not once per shown turn", async () => {
  const f = await recordedServiceFixture("view-window-reads", "client.session.open");
  try {
    const views = 40;
    await seedTurns(f, "read-bound", views);
    const reads = vi.mocked(privateFiles.readPrivateJson);
    reads.mockClear();
    const opened = await f.peer.openSession("read-bound");
    expect(assistantRows(opened.runtime.transcript)).toHaveLength(32);
    const viewReads = reads.mock.calls.filter(([path]) => path.includes("session-views")).length;
    // A whole-session load reads every view once; a build makes a handful, independent of the 32 rows.
    expect(viewReads).toBeGreaterThanOrEqual(views);
    expect(viewReads).toBeLessThanOrEqual(6 * views);
  } finally {
    await f.close();
  }
});

it("a turn whose view another process saves while its rows are read shows its reply once", async () => {
  const f = await recordedServiceFixture("view-saved-midway", "client.session.open");
  try {
    const { turns } = await seedTurns(f, "saved-midway", 3, (index) => index < 2);
    const late = turns[2];
    if (!late) throw new Error("missing turn");
    // The save lands after the late turn's text page is read and before its view is checked.
    let savedLate = false;
    afterPage.run = (scope) => {
      if (savedLate || scope.submissionId !== late.submissionId) return;
      savedLate = true;
      late.save();
    };
    const opened = await f.peer.openSession("saved-midway");
    afterPage.run = () => {};
    expect(savedLate).toBe(true);
    expect(assistantRows(opened.runtime.transcript)).toEqual([
      "round 0",
      "closing 0",
      "round 1",
      "closing 1",
      "round 2",
      "closing 2",
    ]);
  } finally {
    await f.close();
  }
});

it("a corrupt or linked view file refuses both the session load and the single-view read", async () => {
  const f = await recordedServiceFixture("view-corrupt", "client.session.open");
  try {
    const { identity, turns } = await seedTurns(f, "corrupt", 2);
    const views = openSessionViewStore(f);
    const [first, second] = turns;
    if (!first || !second) throw new Error("missing turns");
    const reads = vi.mocked(privateFiles.readPrivateJson);
    reads.mockClear();
    expect(views.readSessionView(identity, clientId, first.submissionId)?.text).toBe("closing 0");
    const [file] = reads.mock.calls.map(([called]) => called);
    if (file === undefined) throw new Error("no view file read");
    // Intact names and shape, but a reply that is not text: only the decoder can tell.
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...Object(saved), text: 7 }), { mode: 0o600 });
    expect(() => views.readSessionView(identity, clientId, first.submissionId)).toThrow(
      "saved session view text is malformed",
    );
    expect(() => views.loadSessionView(identity)).toThrow("saved session view text is malformed");
    await expect(f.peer.openSession("corrupt")).rejects.toThrow(
      "private runtime workspace unavailable",
    );
    // A link in place of the file is refused the same way.
    unlinkSync(file);
    symlinkSync(join(file, "..", "elsewhere.json"), file);
    // Windows has no O_NOFOLLOW, so the link is refused by name before the open.
    expect(() => views.readSessionView(identity, clientId, first.submissionId)).toThrow(
      /ELOOP|cannot contain symlinks/u,
    );
    // The untouched turn still reads.
    expect(views.readSessionView(identity, clientId, second.submissionId)?.text).toBe("closing 1");
  } finally {
    await f.close();
  }
});
