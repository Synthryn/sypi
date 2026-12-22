import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createRuntimeAdapter,
  type RuntimeEntry,
} from "../../../../../apps/sypi/src/runtime/adapter.ts";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { openSessionViewStore } from "../../../../../packages/runtime/src/storage/session-views.ts";
import {
  recordedServiceFixture,
  type RecordedServiceFixture,
} from "../../../../helpers/recorded-service.ts";
import { mountFeature } from "../testing.tsx";

const PROVIDER = { providerId: "offline-provider", accountBindingId: "offline-account" };
let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  await mounted?.view.unmount();
  mounted = undefined;
});

/** Four saved `chain` turns, each an answer, a tool call that ran, its result and a closing answer. */
async function seed(f: RecordedServiceFixture, profileId: string): Promise<void> {
  const views = openSessionViewStore(f);
  for (const n of [1, 2, 3, 4]) {
    const scope = {
      identity: f.identity,
      clientId: "private-user",
      submissionId: `s${n}`,
      profileId,
    };
    const admitted = await f.journal.admit({ scope, payload: null });
    const append = (recordId: string, kind: "user-message" | "assistant-message", text: string) =>
      f.journal.conversation.appendRecord({
        ...scope,
        recordId,
        kind,
        content: { text },
        ...(kind === "assistant-message" ? { provider: PROVIDER } : {}),
      });
    await append("user", "user-message", `chain ${n}`);
    await append("step", "assistant-message", `Step ${n} of 4.`);
    await f.journal.recordIntent(scope, `call-${n}`, { operation: "read" });
    await f.journal.recordResult(scope, `call-${n}`, n === 3 ? "failed" : "completed");
    await f.journal.conversation.appendRecord({
      ...scope,
      recordId: "result",
      kind: "tool-result",
      effectId: `call-${n}`,
      content: { operation: "read", content: `found ${n}` },
      provider: PROVIDER,
    });
    await append("done", "assistant-message", `Chain ${n} finished.`);
    await f.journal.conversation.completeSubmission(scope);
    const journal = await f.journal.readSubmission(scope);
    if (journal === undefined) throw new Error("the turn was not recorded");
    const saved = views.saveSessionView({
      ...scope,
      sequence: admitted.sequence,
      status: "completed",
      text: `Chain ${n} finished.`,
      journal,
    });
    expect(saved).toBe("saved");
  }
}

/** Packs the fixture's session and imports the pack; returns the copy's session id. */
async function roundTrip(f: RecordedServiceFixture): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), "sypi-pack-"));
  folders.push(folder);
  const path = join(folder, "chat.sypi-pack");
  await f.peer.packSession({
    sessionId: f.identity.sessionId,
    path,
    includeFiles: false,
    maxBytes: 1_000_000,
  });
  const unpacked = await f.peer.unpackSession({ path, maxBytes: 1_000_000, apply: true });
  if (unpacked.imported === undefined) throw new Error("the pack was not imported");
  return unpacked.imported.sessionId;
}

const rows = (entries: readonly RuntimeEntry[]) =>
  entries.map(({ kind, status, title, content }) => [kind, status, title, content]);

/** The session's transcript as the TUI draws it at 120x40. */
async function frameOf(entries: readonly RuntimeEntry[]): Promise<string> {
  await mounted?.view.unmount();
  const m = await mountFeature(transcriptFeature, ["transcript"], { columns: 120, rows: 40 });
  mounted = m;
  m.client.switchSession("s");
  createRuntimeAdapter(m.client).ingest({
    profile: { id: "p", label: "Default" },
    projection: { identity: { sessionId: "s" }, submissions: [], waitingApprovals: [], recent: [] },
    transcript: entries,
  } as never);
  m.client.flush();
  await m.settle();
  return m.view.frame();
}

it("reopens an unpacked session of tool turns exactly as the original draws", async () => {
  const f = await recordedServiceFixture("pack-render", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const copy = await roundTrip(f);
    const shape = async (sessionId: string) =>
      (await f.journal.readSessionPack({ ...f.identity, sessionId }, profileId)).submissions.map(
        (one) => one.records.map((record) => [record.kind, record.recordId, record.effectId]),
      );
    const source = await shape(f.identity.sessionId);
    expect(source.flat()).toHaveLength(16);
    expect(await shape(copy)).toEqual(source);

    const drawn = (await f.peer.openSession(f.identity.sessionId)).runtime.transcript;
    const reopened = (await f.peer.openSession(copy)).runtime.transcript;
    expect(rows(drawn).filter(([kind]) => kind === "tool")).toHaveLength(4);
    expect(rows(reopened)).toEqual(rows(drawn));
    const original = await frameOf(drawn);
    expect(original).toContain("Chain 4 finished.");
    expect(await frameOf(reopened)).toBe(original);
  } finally {
    await f.close();
  }
});

it("imports tool calls as finished history: nothing runs, and the copy continues as plain text", async () => {
  const f = await recordedServiceFixture("pack-inert", "client.session.fork");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    await seed(f, profileId);
    const copy = await roundTrip(f);
    const identity = { ...f.identity, sessionId: copy };
    const { submissions } = await f.journal.discoverSubmissions(identity, null);
    expect(submissions).toHaveLength(4);
    for (const submission of submissions) {
      const read = await f.journal.readSubmission(submission.scope);
      // No effect receipt is copied, so no call can be resumed, retried or replayed.
      expect(read?.effects).toEqual([]);
    }
    const stored = await f.journal.readSessionPack(identity, profileId);
    expect(stored.submissions.flatMap((one) => one.records.map((record) => record.kind))).toContain(
      "tool-result",
    );
    // A request from the copy sees each imported turn as words any provider can read.
    const scope = { identity, clientId: "private-user", submissionId: "next", profileId };
    await f.journal.admit({ scope, payload: null });
    await f.journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "next" },
    });
    const cut = await f.journal.conversation.captureRequestCut({
      ...scope,
      ...PROVIDER,
      requestId: "request-1",
    });
    expect(cut.records.map((record) => record.kind)).toEqual([
      ...[1, 2, 3, 4].flatMap(() => ["user-message", "assistant-message"]),
      "user-message",
    ]);
    const second = JSON.stringify(cut.records[3]?.content);
    for (const words of ["Step 2 of 4.", "found 2", "Chain 2 finished."])
      expect(second).toContain(words);
  } finally {
    await f.close();
  }
});
