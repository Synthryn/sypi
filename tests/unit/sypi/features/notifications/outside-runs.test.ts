import { describe, expect, it } from "vitest";
import type { SypiConfig } from "../../../../../apps/sypi/src/config/schema.ts";
import { createAppStore } from "../../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import type { Notice } from "../../../../../apps/sypi/src/features/notifications/notifier.ts";
import { watchEvents } from "../../../../../apps/sypi/src/features/notifications/watch.ts";
import { createQueueSource } from "../../../../../apps/sypi/src/runtime/queue.ts";
import { peerQueue } from "../../../../../apps/sypi/src/runtime/queue-peer.ts";
import { createSubagentSource } from "../../../../../apps/sypi/src/runtime/subagents.ts";
import { queueOf, queuedRow, type TestQueue } from "../../testing/queue.ts";

type Row = TestQueue["rows"][number];
type Peer = Parameters<typeof peerQueue>[0];

const SHOWN = "shown";
const OTHER = "other";

/** Message `index` in session `sessionId`, sent by window `clientId`. */
const row = (index: number, state: Row["state"], sessionId = OTHER, clientId = "me"): Row => {
  const base = queuedRow(index, state);
  return {
    ...base,
    scope: { ...base.scope, clientId, identity: { ...base.scope.identity, sessionId } },
  };
};

/** One window: it shows session `shown`, follows the runtime queue and notifies through the watcher. */
function watching(settings: Record<string, Record<string, unknown>> = {}) {
  let clock = 0;
  let cursor = 0;
  const now = () => clock;
  const config = createStore<SypiConfig>(testConfig(settings));
  const client = createClientStore({ schedule: () => () => undefined });
  const app = createAppStore({ themeId: "x", runtime: undefined });
  const queue = createQueueSource(undefined, undefined, undefined, { clientId: "me", now });
  const sent: Notice[] = [];
  client.push({ type: "session.opened", title: "t", sessionId: SHOWN, seq: 1 });
  client.flush();
  client.switchSession(SHOWN);
  watchEvents({ client, app, config, outside: queue.outside, send: (n) => void sent.push(n), now });
  return {
    client,
    queue,
    sent,
    advance: (ms: number) => void (clock += ms),
    /** The runtime's next readback holding `rows`. */
    read: (rows: readonly Row[], waiting: TestQueue["waitingApprovals"] = []) =>
      queue.follow({ ...queueOf(rows, ++cursor), waitingApprovals: waiting }),
  };
}

const said = (sent: readonly Notice[]) => sent.map((n) => [n.event, n.title, n.body, n.sessionId]);

describe("a run this window sent ending in a session it does not show", () => {
  it("notifies once that it finished, naming its session, however often the runtime repeats it", () => {
    const w = watching();
    w.read([row(0, "queued")]);
    w.read([row(0, "running")]);
    w.advance(20_000);
    w.read([row(0, "completed")]);
    w.read([row(0, "completed")]);
    w.read([row(0, "completed")], [{ approvalId: "a", target: null }]);
    expect(said(w.sent)).toEqual([
      ["runFinished", "SyPi: run finished", "The agent's run finished.", OTHER],
    ]);
  });

  it("says nothing for another window's run, or for one in the session it shows", () => {
    const w = watching();
    w.read([row(0, "running", OTHER, "someone else"), row(1, "running", SHOWN)]);
    w.advance(20_000);
    w.read([row(0, "completed", OTHER, "someone else"), row(1, "completed", SHOWN)]);
    expect(w.sent).toEqual([]);
    // Control: the same run sent from this window, in a session it does not show.
    w.read([row(2, "running")]);
    w.advance(20_000);
    w.read([row(2, "completed")]);
    expect(said(w.sent)).toEqual([
      ["runFinished", "SyPi: run finished", "The agent's run finished.", OTHER],
    ]);
  });

  it("keeps quiet about a run shorter than the minimum, counted from when it started running", () => {
    const w = watching();
    w.read([row(0, "queued")]);
    w.advance(60_000);
    w.read([row(0, "running")]);
    w.advance(2_000);
    w.read([row(0, "completed")]);
    expect(w.sent).toEqual([]);
    const lower = watching({ notifications: { minRunSeconds: 1 } });
    lower.read([row(0, "running")]);
    lower.advance(2_000);
    lower.read([row(0, "completed")]);
    expect(said(lower.sent)).toEqual([
      ["runFinished", "SyPi: run finished", "The agent's run finished.", OTHER],
    ]);
  });

  it("reports a failed run as an error at once", () => {
    const w = watching();
    w.read([row(0, "running")]);
    w.read([row(0, "failed")]);
    expect(said(w.sent)).toEqual([
      ["error", "SyPi: run failed", "The run ended with an error.", OTHER],
    ]);
  });

  it("says a run stopped by something else stopped, never that it finished", () => {
    const w = watching();
    w.read([row(0, "running")]);
    w.read([row(0, "cancelled")]);
    expect(said(w.sent)).toEqual([
      ["runFinished", "SyPi: run stopped", "The agent's run stopped.", OTHER],
    ]);
  });

  it("says nothing about a run this window stopped, and still reports the next one stopped elsewhere", () => {
    const w = watching();
    w.read([row(0, "running"), row(1, "queued")]);
    w.queue.stopping(OTHER, "message-0");
    w.read([row(0, "cancelled"), row(1, "running")]);
    expect(w.sent).toEqual([]);
    w.read([row(0, "cancelled"), row(1, "cancelled")]);
    expect(said(w.sent)).toEqual([
      ["runFinished", "SyPi: run stopped", "The agent's run stopped.", OTHER],
    ]);
  });

  it("counts a stop-and-continue on the runtime's running run as this window's stop", async () => {
    let queue = queueOf([row(0, "running")], 1);
    const stops: string[] = [];
    const peer = {
      openWorkspace: () =>
        Promise.resolve({
          activeStop: { identity: row(0, "running").scope.identity, submissionId: "message-0" },
        }),
      stopAndContinue: (_identity: unknown, submissionId: string) => {
        stops.push(submissionId);
        queue = queueOf([row(0, "cancelled")], 2);
        return Promise.resolve();
      },
    } as unknown as Peer;
    const source = peerQueue(peer, createSubagentSource(), () => undefined, { clientId: "me" });
    source.follow(queue);
    expect(await source.stopAndContinue()).toEqual({ ok: true });
    source.follow(queue);
    expect(stops).toEqual(["message-0"]);
    expect(source.outside.get().ended).toEqual([]);
  });
});

describe("returning to a session whose run ended while it was not shown", () => {
  it("leaves the ending to the queue's one notice, while a run ending in the shown session still tells", () => {
    const w = watching();
    // Its runs arrive before the session is shown, as a switch brings them.
    const client = createClientStore({ schedule: () => () => undefined });
    const sent: Notice[] = [];
    watchEvents({
      client,
      app: createAppStore({ themeId: "x", runtime: undefined }),
      config: createStore<SypiConfig>(testConfig({})),
      outside: w.queue.outside,
      send: (n) => void sent.push(n),
    });
    client.push({ type: "session.opened", title: "t", sessionId: SHOWN, seq: 1 });
    client.flush();
    client.switchSession(SHOWN);
    client.push(
      { type: "session.opened", title: "t", sessionId: OTHER, seq: 2 },
      { type: "run.started", runId: "r0", sessionId: OTHER, seq: 3 },
      { type: "run.finished", runId: "r0", status: "failed", sessionId: OTHER, seq: 4 },
    );
    client.flush();
    client.switchSession(OTHER);
    // Control: a run that fails in the session now shown.
    client.push(
      { type: "run.started", runId: "r1", sessionId: OTHER, seq: 5 },
      { type: "run.finished", runId: "r1", status: "failed", sessionId: OTHER, seq: 6 },
    );
    client.flush();
    expect(sent.map((n) => [n.event, n.sessionId])).toEqual([["error", OTHER]]);
  });

  it("tells once of a run that ended while shown, when the queue's word comes after the window left", () => {
    const w = watching();
    w.read([row(0, "running")]);
    w.client.switchSession(OTHER);
    w.client.push(
      { type: "session.opened", title: "t", sessionId: OTHER, seq: 2 },
      { type: "run.started", runId: "message-0", sessionId: OTHER, seq: 3 },
      { type: "run.finished", runId: "message-0", status: "failed", sessionId: OTHER, seq: 4 },
    );
    w.client.flush();
    w.client.switchSession(SHOWN);
    w.read([row(0, "failed")]);
    // Control: a run of this window's that started while shown and fails after the window left.
    w.read([row(1, "running")]);
    w.client.switchSession(OTHER);
    w.client.push({ type: "run.started", runId: "message-1", sessionId: OTHER, seq: 5 });
    w.client.flush();
    w.client.switchSession(SHOWN);
    w.read([row(1, "failed")]);
    expect(w.sent.map((n) => [n.event, n.sessionId])).toEqual([
      ["error", OTHER],
      ["error", OTHER],
    ]);
  });

  it("stays quiet when the ending lands only after the window is back", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const sent: Notice[] = [];
    watchEvents({
      client,
      app: createAppStore({ themeId: "x", runtime: undefined }),
      config: createStore<SypiConfig>(testConfig({})),
      send: (n) => void sent.push(n),
    });
    client.push(
      { type: "session.opened", title: "t", sessionId: OTHER, seq: 1 },
      { type: "run.started", runId: "r0", sessionId: OTHER, seq: 2 },
    );
    client.flush();
    client.switchSession(OTHER);
    client.switchSession(SHOWN);
    client.switchSession(OTHER);
    client.push({ type: "run.finished", runId: "r0", status: "failed", sessionId: OTHER, seq: 3 });
    client.flush();
    expect(sent).toEqual([]);
    // Control: a run that starts and fails while the window stays.
    client.push(
      { type: "run.started", runId: "r1", sessionId: OTHER, seq: 4 },
      { type: "run.finished", runId: "r1", status: "failed", sessionId: OTHER, seq: 5 },
    );
    client.flush();
    expect(sent.map((n) => [n.event, n.sessionId])).toEqual([["error", OTHER]]);
  });
});

describe("an approval waiting in a session this window does not show", () => {
  it("names the session it waits in, so the notice opens that session", () => {
    const w = watching();
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: OTHER };
    w.read([], [{ approvalId: "a1", target: null, identity }]);
    const client = createClientStore({ schedule: () => () => undefined });
    const sent: Notice[] = [];
    watchEvents({
      client,
      app: createAppStore({ themeId: "x", runtime: undefined }),
      config: createStore<SypiConfig>(testConfig({})),
      outside: w.queue.outside,
      send: (n) => void sent.push(n),
    });
    client.push(
      { type: "session.opened", title: "t", sessionId: SHOWN, seq: 1 },
      { type: "approval.requested", approvalId: "a1", prompt: "p", sessionId: SHOWN, seq: 2 },
      { type: "approval.requested", approvalId: "a2", prompt: "p", sessionId: SHOWN, seq: 3 },
    );
    client.flush();
    expect(sent.map((n) => [n.event, n.sessionId])).toEqual([
      ["approval", OTHER],
      ["approval", SHOWN],
    ]);
  });
});
