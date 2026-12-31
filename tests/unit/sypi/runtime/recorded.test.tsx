import { afterEach, describe, expect, it } from "vitest";
import type { RemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { RecordedMessagePage } from "../../../../packages/runtime/src/sessions/recorded-messages.ts";
import type { ConversationTextPart } from "../../../../packages/runtime/src/storage/conversation-text.ts";
import type { Feature } from "../../../../apps/sypi/src/features/feature.ts";
import { LIBRARY_OPEN } from "../../../../apps/sypi/src/features/library/ids.ts";
import { libraryFeature } from "../../../../apps/sypi/src/features/library/index.tsx";
import { mountFeature } from "../features/testing.tsx";
import { transcriptFeature } from "../../../../apps/sypi/src/features/transcript/index.ts";
import type {
  LibrarySession,
  RuntimeControl,
  SessionSwitch,
} from "../../../../apps/sypi/src/runtime/control.ts";
import { loadRecordedSession } from "../../../../apps/sypi/src/runtime/recorded.ts";

const LIVE: EventHistoryIdentity = { runtimeId: "rt", historyId: "h", sessionId: "live" };
const OLD: LibrarySession = {
  id: "old",
  title: "Old chat",
  pinned: false,
  archived: false,
  profileId: "p1",
  sequence: "1",
  revision: "1",
};

const part = (
  sequence: string,
  kind: ConversationTextPart["kind"],
  text: string,
  offset: number,
  final: boolean,
): ConversationTextPart => ({ sequence, kind, text, offset, final });

const page = (
  submissionId: string,
  messages: readonly ConversationTextPart[],
  cursor: string | null,
  nextCursor: string | null,
): RecordedMessagePage => ({
  identity: { ...LIVE, sessionId: "old" },
  status: "available",
  submissionId,
  profileId: "p",
  admissionSequence: "1",
  messages,
  cursor,
  nextCursor,
});

const UNAVAILABLE: RecordedMessagePage = {
  identity: { ...LIVE, sessionId: "old" },
  status: "unavailable",
  submissionId: null,
  profileId: null,
  admissionSequence: null,
  messages: [],
  cursor: null,
  nextCursor: null,
};

/**
 * A runtime that holds one stored conversation of two turns: the older turn's reply spans two
 * pages, and both turns number their messages from 1, as admissions do.
 */
function storedPeer(stored: boolean) {
  const calls: { submissionId: string | undefined; cursor: string | undefined }[] = [];
  const first = "A monad is a monoid in the ";
  const peer = {
    pageRecordedAdmissions: () =>
      Promise.resolve({
        admissions: stored ? [{ submissionId: "sub2" }, { submissionId: "sub1" }] : [],
        nextCursor: null,
      }),
    pageRecordedMessages: (
      _identity: EventHistoryIdentity,
      selection?: { submissionId: string; cursor?: string },
    ): Promise<RecordedMessagePage> => {
      calls.push({ submissionId: selection?.submissionId, cursor: selection?.cursor });
      if (!stored) return Promise.resolve(UNAVAILABLE);
      if (selection?.submissionId === "sub2") {
        return Promise.resolve(
          page(
            "sub2",
            [
              part("1", "user-message", "Show an example", 0, true),
              part("2", "assistant-message", "Here is one.", 0, true),
            ],
            null,
            null,
          ),
        );
      }
      return Promise.resolve(
        selection?.cursor === undefined
          ? page(
              "sub1",
              [
                part("1", "user-message", "What is a monad?", 0, true),
                part("2", "assistant-message", first, 0, false),
              ],
              null,
              "c2",
            )
          : page(
              "sub1",
              [part("2", "assistant-message", "category of endofunctors.", first.length, true)],
              "c2",
              null,
            ),
      );
    },
  } as unknown as RemoteProfilePeer;
  return { peer, calls };
}

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const NOT_MOUNTED = (): Promise<SessionSwitch> =>
  Promise.resolve({ ok: false, reason: "not mounted" });

async function openFromLibrary(stored: boolean) {
  const { peer, calls } = storedPeer(stored);
  let load: (session: LibrarySession) => Promise<SessionSwitch> = NOT_MOUNTED;
  const control = {
    library: {
      list: () => Promise.resolve([OLD]),
      update: () => Promise.reject(new Error("unused")),
      resume: (session: LibrarySession) => load(session),
    },
  } as unknown as RuntimeControl;
  const library = libraryFeature({ control });
  const both: Feature = {
    id: "both",
    install(context) {
      const undo = [transcriptFeature.install(context), library.install(context)];
      return () => undo.forEach((stop) => stop());
    },
  };
  const m = await mountFeature(both, ["transcript"]);
  unmounts.push(() => m.view.unmount());
  load = async (session) => {
    const result = await loadRecordedSession(peer, m.client, LIVE, session);
    return result.ok ? { ok: true, sessionId: session.id } : result;
  };
  await m.actions.run(LIBRARY_OPEN);
  await m.settle();
  await m.view.user.keyboard("{Enter}");
  await m.settle();
  return { ...m, calls, peer };
}

describe("opening a stored session from the library", () => {
  it("shows the whole conversation, earlier turns and a reply that spans pages included", async () => {
    const m = await openFromLibrary(true);
    expect(m.client.get().activeSessionId).toBe("old");
    const frame = m.view.frame();
    expect(frame).toContain("What is a monad?");
    expect(frame).toContain("A monad is a monoid in the category of endofunctors.");
    expect(frame).toContain("Show an example");
    expect(frame).toContain("Here is one.");
    expect(m.calls).toEqual([
      { submissionId: "sub2", cursor: undefined },
      { submissionId: "sub1", cursor: undefined },
      { submissionId: "sub1", cursor: "c2" },
    ]);
  });

  it("reads a session once; opening it again does not reload it", async () => {
    const m = await openFromLibrary(true);
    expect(await loadRecordedSession(m.peer, m.client, LIVE, OLD)).toEqual({ ok: true });
    expect(m.calls).toHaveLength(3);
  });

  it("stays in the library and says why when the runtime kept no messages", async () => {
    const m = await openFromLibrary(false);
    expect(m.client.get().activeSessionId).toBeUndefined();
    expect(m.view.frame()).toContain("that session has no stored messages");
  });
});
